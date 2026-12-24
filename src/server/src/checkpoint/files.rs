//! The files of one world's backups: where they are, what they hold, and how they are read and
//! written.
//!
//! Every file name is made of ids and a hash, so it is legal on every system and no caller's text
//! becomes part of a path. A file is written under a temporary name, flushed to disk and renamed,
//! so a file under its final name is whole. A link in place of a file is not followed.

use std::collections::BTreeMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::str::FromStr;

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    AutomaticReason, BackupFault, BackupId, BackupScope, CheckpointEntry, SavedSettings, HASH_BYTES,
};
use crate::data::document::Document;

/// The most a list, a backup or one line of a checkpoint's documents is unpacked to.
const MAX_UNPACKED: u64 = 64 * 1024 * 1024;

/// Why a file that unpacks to more than `MAX_UNPACKED` is damaged.
const TOO_LARGE: &str = "it unpacks to more than 64 MiB";

/// The end of the name of a backup's content file.
const CONTENT_SUFFIX: &str = ".json.gz";

/// The end of the name of the file of a checkpoint's or a backup's facts.
const FACTS_SUFFIX: &str = ".json";

/// The end of the name of a checkpoint's list.
const LIST_SUFFIX: &str = ".list.json.gz";

/// The end of the name of the file of a checkpoint's documents.
const DOCUMENTS_SUFFIX: &str = ".documents.json.gz";

/// The version of the form of a backup's files.
pub(super) const BACKUP_FORMAT: u32 = 1;

/// The facts of a single backup. Without this file there is no backup.
#[derive(Debug, Serialize, Deserialize)]
pub(super) struct BackupFacts {
    /// `BACKUP_FORMAT` of the files.
    pub format: u32,
    /// The document's type.
    pub doc_type: String,
    /// The document's name.
    pub document_name: Option<String>,
    /// The backup's name.
    pub name: String,
    /// Its tags.
    pub tags: Vec<String>,
    /// When it was made.
    pub made_at: i64,
    /// Who made it.
    pub made_by: Option<Uuid>,
    /// Why the server made it.
    pub automatic: Option<AutomaticReason>,
}

/// A checkpoint's own file. Without it there is no checkpoint.
#[derive(Debug, Serialize, Deserialize)]
pub(super) struct CheckpointFacts {
    /// Its name.
    pub name: String,
    /// Its tags.
    pub tags: Vec<String>,
    /// What it was asked to hold.
    pub scope: BackupScope,
    /// When it was made.
    pub made_at: i64,
    /// Who made it.
    pub made_by: Option<Uuid>,
    /// Why the server made it.
    pub automatic: Option<AutomaticReason>,
    /// How many documents of each type it holds.
    pub types: BTreeMap<String, u32>,
    /// The size of its documents file and of its list.
    pub bytes: u64,
    /// The size of its list file. With `bytes`, a cut file shows in a list of checkpoints.
    pub list_bytes: u64,
    /// The server backup it is part of.
    pub server: Option<Uuid>,
}

/// What a checkpoint lists.
#[derive(Debug, Serialize, Deserialize)]
pub(super) struct CheckpointList {
    /// The documents, in the order of the lines of its documents file.
    pub entries: Vec<CheckpointEntry>,
    /// The world's settings; empty unless the scope is the settings.
    pub settings: SavedSettings,
}

/// The folder of one world.
#[derive(Debug, Clone)]
pub(super) struct WorldDir(pub PathBuf);

impl WorldDir {
    /// The content file of a single backup.
    pub fn content(&self, id: &BackupId) -> PathBuf {
        self.0.join("backups").join(format!("{id}{CONTENT_SUFFIX}"))
    }

    /// The facts file of a single backup.
    pub fn backup(&self, id: &BackupId) -> PathBuf {
        self.0.join("backups").join(format!("{id}{FACTS_SUFFIX}"))
    }

    /// The own file of a checkpoint.
    pub fn checkpoint(&self, id: Uuid) -> PathBuf {
        self.0
            .join("checkpoints")
            .join(format!("{id}{FACTS_SUFFIX}"))
    }

    /// The list of a checkpoint.
    pub fn list(&self, id: Uuid) -> PathBuf {
        self.0
            .join("checkpoints")
            .join(format!("{id}{LIST_SUFFIX}"))
    }

    /// The documents file of a checkpoint.
    pub fn documents(&self, id: Uuid) -> PathBuf {
        self.0
            .join("checkpoints")
            .join(format!("{id}{DOCUMENTS_SUFFIX}"))
    }

    /// The single backups.
    pub fn backup_ids(&self) -> io::Result<Vec<BackupId>> {
        ids_in(&self.0.join("backups"), FACTS_SUFFIX)
    }

    /// The checkpoints.
    pub fn checkpoint_ids(&self) -> io::Result<Vec<Uuid>> {
        ids_in(&self.0.join("checkpoints"), FACTS_SUFFIX)
    }

    /// `path`, under this folder, as a damaged file is named to people.
    pub fn name_of(&self, path: &Path) -> String {
        let inside = path.strip_prefix(&self.0).unwrap_or(path);
        let parts: Vec<_> = inside.iter().map(|p| p.to_string_lossy()).collect();
        parts.join("/")
    }

    /// The fault for the file at `path`.
    pub fn damaged(&self, path: &Path, reason: impl ToString) -> BackupFault {
        BackupFault::Damaged {
            file: self.name_of(path),
            reason: reason.to_string(),
        }
    }
}

/// The ids that name a file of `dir` ending in `suffix`. A file with any other name is ignored,
/// and a folder that is not there holds none.
///
/// # Examples
///
/// ```text
/// let checkpoints: Vec<Uuid> = ids_in(&dir, ".json")?;
/// ```
fn ids_in<T: FromStr>(dir: &Path, suffix: &str) -> io::Result<Vec<T>> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut ids = Vec::new();
    for entry in entries {
        let name = entry?.file_name();
        let stem = name.to_str().and_then(|name| name.strip_suffix(suffix));
        ids.extend(stem.and_then(|stem| stem.parse().ok()));
    }
    Ok(ids)
}

/// The size of the file at `path`; `None` when no plain file is there.
///
/// # Examples
///
/// ```text
/// let present = file_len(&path).is_some();
/// ```
pub(super) fn file_len(path: &Path) -> Option<u64> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    meta.is_file().then_some(meta.len())
}

/// Writes `bytes` to `path` under a temporary name, flushes them to disk and renames the file.
///
/// # Examples
///
/// ```text
/// write_file(&world.checkpoint(id), &bytes)?;
/// ```
pub(super) fn write_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension(format!("{}.tmp", Uuid::new_v4()));
    let mut file = std::fs::File::create_new(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&tmp, path)
}

/// The bytes of the file at `path`: `NotFound` when there is none, `Damaged` when something
/// else than a plain file is there.
///
/// # Examples
///
/// ```text
/// let bytes = read_file(&world, &world.checkpoint(id))?;
/// ```
fn read_file(world: &WorldDir, path: &Path) -> Result<Vec<u8>, BackupFault> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => Ok(std::fs::read(path)?),
        Ok(_) => Err(world.damaged(path, "it is not a file")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Err(BackupFault::NotFound),
        Err(error) => Err(error.into()),
    }
}

/// `bytes`, packed.
///
/// # Examples
///
/// ```text
/// let packed = pack(text.as_bytes())?;
/// ```
pub(super) fn pack(bytes: &[u8]) -> io::Result<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(bytes)?;
    encoder.finish()
}

/// The unpacked text of the packed file at `path`, at most `MAX_UNPACKED` bytes.
///
/// # Examples
///
/// ```text
/// let text = unpack(&world, &world.list(id))?;
/// ```
fn unpack(world: &WorldDir, path: &Path) -> Result<Vec<u8>, BackupFault> {
    let packed = read_file(world, path)?;
    let mut text = Vec::new();
    GzDecoder::new(packed.as_slice())
        .take(MAX_UNPACKED + 1)
        .read_to_end(&mut text)
        .map_err(|error| world.damaged(path, error))?;
    if text.len() as u64 > MAX_UNPACKED {
        return Err(world.damaged(path, TOO_LARGE));
    }
    Ok(text)
}

/// The facts file at `path`.
///
/// # Examples
///
/// ```text
/// let facts: BackupFacts = read_facts(&world, &world.backup(&id))?;
/// ```
pub(super) fn read_facts<T: DeserializeOwned>(
    world: &WorldDir,
    path: &Path,
) -> Result<T, BackupFault> {
    let bytes = read_file(world, path)?;
    serde_json::from_slice(&bytes).map_err(|error| world.damaged(path, error))
}

/// Writes a facts file.
///
/// # Examples
///
/// ```text
/// write_facts(&world.backup(&id), &facts)?;
/// ```
pub(super) fn write_facts<T: Serialize>(path: &Path, facts: &T) -> io::Result<()> {
    write_file(path, &serde_json::to_vec(facts).map_err(io::Error::other)?)
}

/// The list of checkpoint `id`. A list that is not there is damage, since the checkpoint's own
/// file is written after it.
///
/// # Examples
///
/// ```text
/// let list = read_list(&world, id)?;
/// ```
pub(super) fn read_list(world: &WorldDir, id: Uuid) -> Result<CheckpointList, BackupFault> {
    let path = world.list(id);
    let text = unpack(world, &path).map_err(|fault| match fault {
        BackupFault::NotFound => world.damaged(&path, "it is missing"),
        fault => fault,
    })?;
    serde_json::from_slice(&text).map_err(|error| world.damaged(&path, error))
}

/// The first 16 bytes of the SHA-256 of `text`.
///
/// # Examples
///
/// ```text
/// let hash = content_hash(&document_text);
/// ```
fn content_hash(text: &[u8]) -> [u8; HASH_BYTES] {
    let digest = ring::digest::digest(&ring::digest::SHA256, text);
    let mut hash = [0u8; HASH_BYTES];
    hash.copy_from_slice(&digest.as_ref()[..HASH_BYTES]);
    hash
}

/// The text of `document` as it is saved, on one line, and which backup that text is.
///
/// # Examples
///
/// ```text
/// let (id, text) = document_text(&document)?;
/// ```
pub(super) fn document_text(document: &Document) -> io::Result<(BackupId, Vec<u8>)> {
    let text = serde_json::to_vec(document).map_err(io::Error::other)?;
    let id = BackupId {
        document: document.id,
        hash: content_hash(&text),
    };
    Ok((id, text))
}

/// The document in `text`, which the file at `path` holds as backup `id`.
fn parse_document(
    world: &WorldDir,
    path: &Path,
    id: &BackupId,
    text: &[u8],
) -> Result<Document, BackupFault> {
    let wrong = || world.damaged(path, "it does not hold what its name says");
    if content_hash(text) != id.hash {
        return Err(wrong());
    }
    let document: Document =
        serde_json::from_slice(text).map_err(|error| world.damaged(path, error))?;
    if document.id != id.document {
        return Err(wrong());
    }
    Ok(document)
}

/// The document of the single backup `id`, with its hash checked.
///
/// # Examples
///
/// ```text
/// let document = read_content(&world, &id)?;
/// ```
pub(super) fn read_content(world: &WorldDir, id: &BackupId) -> Result<Document, BackupFault> {
    let path = world.content(id);
    let text = unpack(world, &path)?;
    parse_document(world, &path, id, &text)
}

/// The documents on the lines `wanted` of checkpoint `checkpoint`, which are in rising order and
/// each with the backup its list names it as, with their hashes checked. The documents file is
/// unpacked once, whatever their number; the lines between them are passed over.
///
/// # Examples
///
/// ```text
/// let documents = read_lines(&world, checkpoint, &[(index, entry.backup)])?;
/// ```
pub(super) fn read_lines(
    world: &WorldDir,
    checkpoint: Uuid,
    wanted: &[(usize, BackupId)],
) -> Result<Vec<Document>, BackupFault> {
    let path = world.documents(checkpoint);
    let packed = read_file(world, &path).map_err(|fault| match fault {
        BackupFault::NotFound => world.damaged(&path, "it is missing"),
        fault => fault,
    })?;
    let mut lines = BufReader::new(GzDecoder::new(packed.as_slice()));
    let mut line = Vec::new();
    let mut documents = Vec::with_capacity(wanted.len());
    let mut next = 0;
    for (index, id) in wanted {
        while next <= *index {
            line.clear();
            (&mut lines)
                .take(MAX_UNPACKED + 1)
                .read_until(b'\n', &mut line)
                .map_err(|error| world.damaged(&path, error))?;
            if line.len() as u64 > MAX_UNPACKED {
                return Err(world.damaged(&path, TOO_LARGE));
            }
            next += 1;
        }
        let text = line.strip_suffix(b"\n");
        let text = text.ok_or_else(|| world.damaged(&path, "it is cut"))?;
        documents.push(parse_document(world, &path, id, text)?);
    }
    Ok(documents)
}
