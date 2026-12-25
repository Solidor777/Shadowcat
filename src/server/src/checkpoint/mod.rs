//! Backups and checkpoints of a world, kept by the server as files.
//!
//! A backup is one document as it was; a checkpoint is a list of backups, and a checkpoint of the
//! settings also holds the world's settings rows. `CheckpointStore` makes, lists, reads and
//! deletes them.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::fmt;
use std::str::FromStr;

use schemars::{json_schema, JsonSchema, Schema, SchemaGenerator};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use ts_rs::TS;
use uuid::Uuid;

use crate::http::world_backups::SavedSettingsView;

mod files;
mod names;
mod store;

pub use store::{CheckpointStore, MakeBackup, SavedSettings};

/// The folder of the backups root that holds the folders of the worlds.
pub const WORLD_BACKUPS_DIR: &str = "worlds";

/// One call that changes more documents than this gets a checkpoint of the world first.
pub const AUTOMATIC_CHECKPOINT_OVER: usize = 100;

/// How many checkpoints the server made are kept, and how many single backups it made.
pub const AUTOMATIC_KEPT: usize = 20;

/// The number of bytes of the SHA-256 of a document's text that name its content.
const HASH_BYTES: usize = 16;

/// Which backup: a document and the hash of its content. As text,
/// `<document>.<32 hex digits>`.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::BackupId;
///
/// let id = BackupId { document: uuid::Uuid::nil(), hash: [0xab; 16] };
/// assert_eq!(id.to_string().parse::<BackupId>().unwrap(), id);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, TS)]
#[ts(export, export_to = "../../types/generated/", type = "string")]
pub struct BackupId {
    /// The document.
    pub document: Uuid,
    /// The first 16 bytes of the SHA-256 of the document's text.
    pub hash: [u8; HASH_BYTES],
}

/// A checkpoint or a backup, as a caller names it. The two text forms differ.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::SavedId;
///
/// let id: SavedId = uuid::Uuid::nil().to_string().parse().unwrap();
/// assert_eq!(id, SavedId::Checkpoint(uuid::Uuid::nil()));
/// assert!("..".parse::<SavedId>().is_err());
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, TS)]
#[ts(export, export_to = "../../types/generated/", type = "string")]
pub enum SavedId {
    /// A checkpoint, by its id.
    Checkpoint(Uuid),
    /// One backup.
    Backup(BackupId),
}

/// The text is not the id of a backup or of a checkpoint.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::BackupId;
///
/// assert!("a/b".parse::<BackupId>().is_err());
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("not the id of a backup or a checkpoint")]
pub struct NotAnId;

impl fmt::Display for BackupId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.", self.document)?;
        self.hash
            .iter()
            .try_for_each(|byte| write!(f, "{byte:02x}"))
    }
}

impl FromStr for BackupId {
    type Err = NotAnId;

    fn from_str(text: &str) -> Result<Self, NotAnId> {
        let (document, hex) = text.split_once('.').ok_or(NotAnId)?;
        if hex.len() != 2 * HASH_BYTES || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(NotAnId);
        }
        let mut hash = [0u8; HASH_BYTES];
        for (index, byte) in hash.iter_mut().enumerate() {
            let pair = &hex[2 * index..2 * index + 2];
            *byte = u8::from_str_radix(pair, 16).map_err(|_| NotAnId)?;
        }
        let document = Uuid::parse_str(document).map_err(|_| NotAnId)?;
        Ok(Self { document, hash })
    }
}

impl fmt::Display for SavedId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SavedId::Checkpoint(id) => id.fmt(f),
            SavedId::Backup(id) => id.fmt(f),
        }
    }
}

impl FromStr for SavedId {
    type Err = NotAnId;

    fn from_str(text: &str) -> Result<Self, NotAnId> {
        if text.contains('.') {
            return text.parse().map(SavedId::Backup);
        }
        Uuid::parse_str(text)
            .map(SavedId::Checkpoint)
            .map_err(|_| NotAnId)
    }
}

impl Serialize for BackupId {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for BackupId {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        text.parse().map_err(serde::de::Error::custom)
    }
}

impl Serialize for SavedId {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for SavedId {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        text.parse().map_err(serde::de::Error::custom)
    }
}

impl JsonSchema for BackupId {
    fn schema_name() -> Cow<'static, str> {
        "BackupId".into()
    }

    fn json_schema(_: &mut SchemaGenerator) -> Schema {
        json_schema!({ "type": "string" })
    }
}

impl JsonSchema for SavedId {
    fn schema_name() -> Cow<'static, str> {
        "SavedId".into()
    }

    fn json_schema(_: &mut SchemaGenerator) -> Schema {
        json_schema!({ "type": "string" })
    }
}

/// What to back up. The documents under a named one always go with it. The documents of
/// `SETTINGS_DOC_TYPES` are in the scope `Settings` and in no other.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::BackupScope;
///
/// let scope = BackupScope::Type { doc_type: "scene".into() };
/// assert_eq!(serde_json::to_value(&scope).unwrap()["kind"], "type");
/// ```
#[derive(JsonSchema, Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BackupScope {
    /// Every document of the world.
    World,
    /// Every document of one type.
    Type {
        /// The type.
        doc_type: String,
    },
    /// These documents.
    Documents {
        /// Their ids.
        ids: Vec<Uuid>,
    },
    /// The world's settings: their documents and their rows.
    Settings,
}

/// Why the server made a backup or a checkpoint by itself.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::AutomaticReason;
///
/// let text = serde_json::to_value(AutomaticReason::LargeChange).unwrap();
/// assert_eq!(text, "large_change");
/// ```
#[derive(JsonSchema, Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(rename_all = "snake_case")]
pub enum AutomaticReason {
    /// One call was about to change many documents.
    LargeChange,
    /// A restore was about to write over documents.
    BeforeRestore,
}

/// A checkpoint that holds a backup.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::CheckpointRef;
///
/// let held = CheckpointRef { id: uuid::Uuid::nil(), name: "Before the fight".into() };
/// assert_eq!(held.name, "Before the fight");
/// ```
#[derive(JsonSchema, Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct CheckpointRef {
    /// The checkpoint.
    pub id: Uuid,
    /// Its name.
    pub name: String,
}

/// One backup as a list shows it.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::{BackupId, BackupView};
///
/// let view = BackupView {
///     id: BackupId { document: uuid::Uuid::nil(), hash: [0; 16] },
///     doc_type: "actor".into(),
///     document_name: None,
///     name: "actor".into(),
///     tags: vec![],
///     made_at: 0,
///     made_by: None,
///     automatic: None,
///     bytes: 1,
///     alone: true,
///     checkpoints: vec![],
/// };
/// assert_eq!(view.doc_type, "actor");
/// ```
#[derive(JsonSchema, Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct BackupView {
    /// The backup.
    pub id: BackupId,
    /// The document's type.
    pub doc_type: String,
    /// The document's name when it was saved.
    pub document_name: Option<String>,
    /// The backup's name.
    pub name: String,
    /// The backup's tags.
    pub tags: Vec<String>,
    /// When it was made, Unix epoch milliseconds.
    #[ts(type = "number")]
    pub made_at: i64,
    /// Who made it.
    pub made_by: Option<Uuid>,
    /// Why the server made it; `None` when a person asked for it.
    pub automatic: Option<AutomaticReason>,
    /// The size of its file.
    #[ts(type = "number")]
    pub bytes: u64,
    /// Whether it has files of its own, and so can be tagged and deleted. A version that lies
    /// only in a checkpoint has none.
    pub alone: bool,
    /// The checkpoints that hold it; filled only in the list of one document's versions.
    pub checkpoints: Vec<CheckpointRef>,
}

/// One checkpoint as a list shows it.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::{BackupScope, CheckpointView};
///
/// let view = CheckpointView {
///     id: uuid::Uuid::nil(),
///     name: "Scenes".into(),
///     tags: vec![],
///     scope: BackupScope::World,
///     made_at: 0,
///     made_by: None,
///     automatic: None,
///     types: Default::default(),
///     bytes: 0,
///     server: None,
/// };
/// assert_eq!(view.scope, BackupScope::World);
/// ```
#[derive(JsonSchema, Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct CheckpointView {
    /// The checkpoint.
    pub id: Uuid,
    /// Its name.
    pub name: String,
    /// Its tags.
    pub tags: Vec<String>,
    /// What it was asked to hold.
    pub scope: BackupScope,
    /// When it was made, Unix epoch milliseconds.
    #[ts(type = "number")]
    pub made_at: i64,
    /// Who made it.
    pub made_by: Option<Uuid>,
    /// Why the server made it; `None` when a person asked for it.
    pub automatic: Option<AutomaticReason>,
    /// How many documents of each type it holds.
    pub types: BTreeMap<String, u32>,
    /// The size of its documents file and of its list.
    #[ts(type = "number")]
    pub bytes: u64,
    /// The server backup it is part of.
    pub server: Option<Uuid>,
}

/// One document that a checkpoint holds.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::{BackupId, CheckpointEntry};
///
/// let entry = CheckpointEntry {
///     backup: BackupId { document: uuid::Uuid::nil(), hash: [0; 16] },
///     document: uuid::Uuid::nil(),
///     doc_type: "scene".into(),
///     name: None,
///     parent_id: None,
///     named: true,
/// };
/// assert!(entry.named);
/// ```
#[derive(JsonSchema, Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct CheckpointEntry {
    /// The backup.
    pub backup: BackupId,
    /// The document.
    pub document: Uuid,
    /// Its type.
    pub doc_type: String,
    /// Its name.
    pub name: Option<String>,
    /// The document it was under.
    pub parent_id: Option<Uuid>,
    /// Whether the scope named it, and not only a document above it.
    pub named: bool,
}

/// One row of a list of what is saved.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::SavedRow;
///
/// let row = SavedRow::Damaged { id: None, file: "x.json".into(), reason: "cut".into() };
/// assert_eq!(serde_json::to_value(&row).unwrap()["kind"], "damaged");
/// ```
#[derive(JsonSchema, Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SavedRow {
    /// A checkpoint.
    Checkpoint(CheckpointView),
    /// A backup.
    Backup(BackupView),
    /// A file that cannot be read.
    Damaged {
        /// What it holds, as far as its name says.
        id: Option<SavedId>,
        /// The file, under the world's folder.
        file: String,
        /// What is wrong with it.
        reason: String,
    },
}

/// One page of a list of what is saved.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::SavedPage;
///
/// let page = SavedPage { rows: vec![], next_offset: None };
/// assert!(page.rows.is_empty());
/// ```
#[derive(JsonSchema, Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct SavedPage {
    /// The rows: damaged files, then checkpoints, then backups, each newest first.
    pub rows: Vec<SavedRow>,
    /// Where the next page starts; `None` on the last one.
    pub next_offset: Option<u32>,
}

/// Which rows of a list to show.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::BackupFilter;
///
/// let filter = BackupFilter { limit: 50, ..Default::default() };
/// assert!(filter.document.is_none());
/// ```
#[derive(Debug, Clone, Default, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct BackupFilter {
    /// Part of a name, in any case.
    pub q: Option<String>,
    /// Tags a row must all have.
    pub tags: Vec<String>,
    /// A backup of this type, or a checkpoint that holds one.
    pub doc_type: Option<String>,
    /// `world`, `type`, `documents`, `settings` (checkpoints) or `single` (backups). Without it,
    /// no settings checkpoint is listed.
    pub scope: Option<String>,
    /// Only what the server made, or only what a person asked for.
    pub automatic: Option<bool>,
    /// The saved versions of this document, instead of the whole list.
    pub document: Option<Uuid>,
    /// Rows to skip.
    pub offset: u32,
    /// Rows to return.
    pub limit: u32,
}

/// One page of the documents of a checkpoint or of a backup.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::CheckpointPage;
///
/// let page = CheckpointPage { entries: vec![], next_offset: None, settings: None };
/// assert!(page.entries.is_empty());
/// ```
#[derive(JsonSchema, Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct CheckpointPage {
    /// The documents, in the order of the list.
    pub entries: Vec<CheckpointEntry>,
    /// Where the next page starts; `None` on the last one.
    pub next_offset: Option<u32>,
    /// What a checkpoint of the settings holds besides its documents; `None` for every other item.
    pub settings: Option<SavedSettingsView>,
}

/// What a request to make a backup gave.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::{Made, SavedRow};
///
/// let made = Made {
///     row: SavedRow::Damaged { id: None, file: "x".into(), reason: "cut".into() },
///     unchanged: true,
/// };
/// assert!(made.unchanged);
/// ```
#[derive(JsonSchema, Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct Made {
    /// The backup or checkpoint.
    pub row: SavedRow,
    /// Nothing changed since this backup was asked for before, so no new one was made.
    pub unchanged: bool,
}

/// How many documents of one type the world holds.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::BackupTypeCount;
///
/// let count = BackupTypeCount { doc_type: "scene".into(), count: 2, standalone: true };
/// assert_eq!(count.count, 2);
/// ```
#[derive(JsonSchema, Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct BackupTypeCount {
    /// The type.
    pub doc_type: String,
    /// How many documents have it.
    pub count: u32,
    /// Whether one of them stands alone: it has no parent, or sits in a folder or under its own
    /// type.
    pub standalone: bool,
}

/// Why a request about backups failed.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::BackupFault;
///
/// let fault = BackupFault::Damaged { file: "x.json".into(), reason: "cut".into() };
/// assert_eq!(fault.to_string(), "x.json is damaged: cut");
/// ```
#[derive(Debug, thiserror::Error)]
pub enum BackupFault {
    /// There is no such document, backup or checkpoint.
    #[error("not found")]
    NotFound,
    /// A file cannot be read.
    #[error("{file} is damaged: {reason}")]
    Damaged {
        /// The file, under the world's folder.
        file: String,
        /// What is wrong with it.
        reason: String,
    },
    /// The request says something that cannot be.
    #[error("{0}")]
    Invalid(String),
    /// The files could not be read or written.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    /// The database could not be read.
    #[error("{0}")]
    Data(crate::data::DataError),
}

impl From<crate::data::DataError> for BackupFault {
    fn from(error: crate::data::DataError) -> Self {
        match error {
            crate::data::DataError::NotFound => BackupFault::NotFound,
            crate::data::DataError::OpFailed(reason) => BackupFault::Invalid(reason),
            error => BackupFault::Data(error),
        }
    }
}

#[cfg(test)]
mod tests;
