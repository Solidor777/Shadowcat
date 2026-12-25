//! `CheckpointStore`: makes, lists, reads, names and deletes the backups and checkpoints of every
//! world.
//!
//! The folder of one world holds `backups/` (each single backup's document and facts) and
//! `checkpoints/` (each checkpoint's documents, list and own file). Checkpoints share nothing, with
//! each other or with the single backups. There is no index: a list of what is saved reads the
//! small files. A deletion moves files into one `removed-<id>` folder and sends that folder to the
//! trash as one entry.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use dashmap::DashMap;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, OwnedMutexGuard};
use uuid::Uuid;

use super::files::{
    document_text, file_len, pack, read_content, read_facts, read_lines, read_list, write_facts,
    write_file, BackupFacts, CheckpointFacts, CheckpointList, WorldDir, BACKUP_FORMAT,
};
use super::names::known_names;
use super::{
    AutomaticReason, BackupFault, BackupFilter, BackupId, BackupScope, BackupView, CheckpointEntry,
    CheckpointRef, CheckpointView, Made, SavedId, SavedPage, SavedRow, AUTOMATIC_KEPT,
};
use crate::data::asset::tags::normalize_tags;
use crate::data::repository::{Repository, SavedDocument, SavedDocuments};
use crate::data::world_seed::is_document_to_back_up;
use crate::trash::Trash;

/// The start of the name of the folder a deletion moves its files into.
const REMOVED_PREFIX: &str = "removed-";

/// The longest name of a backup or a checkpoint, in characters.
const MAX_NAME_CHARS: usize = 255;

/// Why a scope that names a setting is refused.
const SETTINGS_APART: &str = "settings are backed up on their own";

/// What to save, and under what name.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::{BackupScope, MakeBackup};
///
/// let request = MakeBackup {
///     world: uuid::Uuid::nil(),
///     scope: BackupScope::World,
///     name: None,
///     tags: vec![],
///     made_by: uuid::Uuid::nil(),
///     automatic: None,
///     server: None,
///     port_forwarding: None,
///     now: 0,
/// };
/// assert_eq!(request.scope, BackupScope::World);
/// ```
#[derive(Debug, Clone)]
pub struct MakeBackup {
    /// The world.
    pub world: Uuid,
    /// What to save.
    pub scope: BackupScope,
    /// Its name; `None` takes one from the scope.
    pub name: Option<String>,
    /// Its tags.
    pub tags: Vec<String>,
    /// Who asks.
    pub made_by: Uuid,
    /// Why the server asks by itself.
    pub automatic: Option<AutomaticReason>,
    /// The server backup this checkpoint is part of.
    pub server: Option<Uuid>,
    /// Whether port forwarding is on, to save with the settings; `None` when who asks may not see
    /// it.
    pub port_forwarding: Option<bool>,
    /// The time, Unix epoch milliseconds.
    pub now: i64,
}

/// What a checkpoint of the settings holds besides their documents.
///
/// # Examples
///
/// ```
/// use shadowcat::checkpoint::SavedSettings;
///
/// assert!(SavedSettings::default().rows.is_empty());
/// ```
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedSettings {
    /// The world's settings rows, by key.
    pub rows: BTreeMap<String, String>,
    /// Whether port forwarding was on; `None` when who made the checkpoint was no admin.
    pub port_forwarding: Option<bool>,
}

/// A backup that is read and checked, and not written yet.
pub(crate) struct PreparedBackup {
    /// What was asked for.
    request: MakeBackup,
    /// The documents and settings as they were read.
    saved: SavedDocuments,
    /// Whether it is one document, which becomes a backup and not a checkpoint.
    single: bool,
    /// Its name when the request gives none.
    default_name: String,
    /// The name a GM knows each document by, for those that have one.
    names: HashMap<Uuid, String>,
}

/// The backups and checkpoints of every world, as files under one folder.
///
/// # Examples
///
/// ```no_run
/// use std::sync::Arc;
/// use shadowcat::checkpoint::CheckpointStore;
/// use shadowcat::trash::Trash;
///
/// let config = shadowcat::config::Config::default();
/// let trash = Arc::new(Trash::from_config(&config));
/// let store = CheckpointStore::new(config.world_backups_path(), trash);
/// ```
#[derive(Debug)]
pub struct CheckpointStore {
    /// The folder that holds one folder per world.
    root: PathBuf,
    /// Where deleted files go.
    trash: Arc<Trash>,
    /// One lock per world, held while its files are written or deleted, so that no deletion takes
    /// a file that a new checkpoint found already there.
    locks: DashMap<Uuid, Arc<Mutex<()>>>,
}

impl CheckpointStore {
    /// A store over `root`, which need not exist yet.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// use std::sync::Arc;
    /// use shadowcat::checkpoint::CheckpointStore;
    /// use shadowcat::trash::{Trash, TrashRetention};
    ///
    /// let trash = Arc::new(Trash::new("trash".into(), TrashRetention::Disabled));
    /// let store = CheckpointStore::new("backups/worlds".into(), trash);
    /// ```
    pub fn new(root: PathBuf, trash: Arc<Trash>) -> Self {
        Self {
            root,
            trash,
            locks: DashMap::new(),
        }
    }

    /// The folder of `world`.
    fn world(&self, world: Uuid) -> WorldDir {
        WorldDir(self.root.join(world.to_string()))
    }

    /// The lock of `world`.
    async fn lock(&self, world: Uuid) -> OwnedMutexGuard<()> {
        let lock = self.locks.entry(world).or_default().clone();
        lock.lock_owned().await
    }

    /// Saves what `request` names: one document as a backup; more than one, the whole world or the
    /// settings as a checkpoint. The documents are read in one transaction. A checkpoint the
    /// server makes before a large change holds the named documents and nothing under them.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(
    /// #     store: &shadowcat::checkpoint::CheckpointStore,
    /// #     repo: &dyn shadowcat::data::repository::Repository,
    /// #     request: shadowcat::checkpoint::MakeBackup,
    /// # ) -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// let made = store.make(repo, request).await?;
    /// # Ok(()) }
    /// ```
    pub async fn make(
        &self,
        repo: &dyn Repository,
        request: MakeBackup,
    ) -> Result<Made, BackupFault> {
        self.write(Self::prepare(repo, request).await?).await
    }

    /// The first half of `make`: checks `request` and reads its documents, and writes no file.
    ///
    /// # Examples
    ///
    /// ```text
    /// let prepared = CheckpointStore::prepare(repo, request).await?;
    /// ```
    pub(crate) async fn prepare(
        repo: &dyn Repository,
        mut request: MakeBackup,
    ) -> Result<PreparedBackup, BackupFault> {
        checked_name(request.name.as_deref())?;
        request.tags = normalize_tags(request.tags).map_err(BackupFault::Invalid)?;
        if matches!(&request.scope, BackupScope::Type { doc_type } if !is_document_to_back_up(doc_type))
        {
            return Err(BackupFault::Invalid(SETTINGS_APART.into()));
        }
        let mut saved = repo.read_saved(request.world, &request.scope).await?;
        // The server's own checkpoint holds exactly the documents it was asked for.
        let exact = request.automatic.is_some();
        if request.scope != BackupScope::Settings {
            let named_setting = saved
                .documents
                .iter()
                .any(|d| d.named && !is_document_to_back_up(&d.document.doc_type));
            if named_setting && !exact && matches!(request.scope, BackupScope::Documents { .. }) {
                return Err(BackupFault::Invalid(SETTINGS_APART.into()));
            }
            saved
                .documents
                .retain(|d| (d.named || !exact) && is_document_to_back_up(&d.document.doc_type));
        }
        let whole = matches!(request.scope, BackupScope::World | BackupScope::Settings);
        if !whole && saved.documents.is_empty() {
            return Err(BackupFault::Invalid("there is nothing to back up".into()));
        }
        let single = !whole && saved.documents.len() == 1;
        let names = known_names(repo, &saved.documents).await?;
        let default_name = match (request.automatic, &request.scope) {
            (Some(AutomaticReason::LargeChange), _) => "Before a large change".to_string(),
            (Some(AutomaticReason::BeforeRestore), _) => "Before a restore".to_string(),
            (None, BackupScope::World) => {
                repo.get_world(request.world)
                    .await?
                    .ok_or(BackupFault::NotFound)?
                    .name
            }
            (None, BackupScope::Settings) => "Settings".to_string(),
            (None, scope) => default_name(scope, &saved.documents, &names),
        };
        Ok(PreparedBackup {
            request,
            saved,
            single,
            default_name,
            names,
        })
    }

    /// The second half of `make`: writes the files.
    ///
    /// # Examples
    ///
    /// ```text
    /// let made = store.write(prepared).await?;
    /// ```
    pub(crate) async fn write(&self, prepared: PreparedBackup) -> Result<Made, BackupFault> {
        let PreparedBackup {
            request,
            saved,
            single,
            default_name,
            names,
        } = prepared;
        let world = self.world(request.world);
        let _lock = self.lock(request.world).await;
        blocking(move || match saved.documents.first() {
            Some(document) if single => {
                let known = names.get(&document.document.id).cloned();
                make_backup(&world, document, request, default_name, known)
            }
            _ => make_checkpoint(&world, &saved, request, default_name, &names),
        })
        .await
    }

    /// One page of what `world` has saved, newest first. With `filter.document`, the saved
    /// versions of that document, each with the checkpoints that hold it. Without
    /// `filter.scope`, settings checkpoints are left out.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(store: &shadowcat::checkpoint::CheckpointStore)
    /// # -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// let filter = shadowcat::checkpoint::BackupFilter { limit: 50, ..Default::default() };
    /// let page = store.list(uuid::Uuid::nil(), &filter).await?;
    /// # Ok(()) }
    /// ```
    pub async fn list(&self, world: Uuid, filter: &BackupFilter) -> Result<SavedPage, BackupFault> {
        let world = self.world(world);
        let filter = filter.clone();
        blocking(move || {
            let mut rows = match filter.document {
                Some(document) => versions(&world, document)?,
                None => all_rows(&world)?,
            };
            rows.retain(|row| matches(&filter, row));
            rows.sort_by_cached_key(row_order);
            let end = filter.offset.saturating_add(filter.limit);
            let next_offset = (rows.len() > end as usize).then_some(end);
            let rows = rows
                .into_iter()
                .skip(filter.offset as usize)
                .take(filter.limit as usize)
                .collect();
            Ok(SavedPage { rows, next_offset })
        })
        .await
    }

    /// The documents that `checkpoint` holds.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(store: &shadowcat::checkpoint::CheckpointStore)
    /// # -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// let entries = store.entries(uuid::Uuid::nil(), uuid::Uuid::nil()).await?;
    /// # Ok(()) }
    /// ```
    pub async fn entries(
        &self,
        world: Uuid,
        checkpoint: Uuid,
    ) -> Result<Vec<CheckpointEntry>, BackupFault> {
        Ok(self.listed(world, checkpoint).await?.entries)
    }

    /// What `checkpoint` saved of the settings besides their documents; `None` unless its scope is
    /// the settings.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(store: &shadowcat::checkpoint::CheckpointStore)
    /// # -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// let settings = store.settings(uuid::Uuid::nil(), uuid::Uuid::nil()).await?;
    /// # Ok(()) }
    /// ```
    pub async fn settings(
        &self,
        world: Uuid,
        checkpoint: Uuid,
    ) -> Result<Option<SavedSettings>, BackupFault> {
        let world = self.world(world);
        blocking(move || {
            let facts: CheckpointFacts = read_facts(&world, &world.checkpoint(checkpoint))?;
            if facts.scope != BackupScope::Settings {
                return Ok(None);
            }
            Ok(Some(read_list(&world, checkpoint)?.settings))
        })
        .await
    }

    /// The checkpoints of every world that are part of a server backup, each with its world. A
    /// checkpoint whose own file cannot be read says of no server backup and is left out.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(store: &shadowcat::checkpoint::CheckpointStore)
    /// # -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// let parts = store.server_checkpoints().await?;
    /// # Ok(()) }
    /// ```
    pub async fn server_checkpoints(&self) -> Result<Vec<(Uuid, CheckpointView)>, BackupFault> {
        let root = self.root.clone();
        blocking(move || {
            let mut found = Vec::new();
            for folder in folders(&root)? {
                let name = folder.file_name().and_then(|name| name.to_str());
                let Some(world) = name.and_then(|name| Uuid::parse_str(name).ok()) else {
                    continue;
                };
                let dir = WorldDir(folder);
                for id in dir.checkpoint_ids()? {
                    let path = dir.checkpoint(id);
                    let Ok(facts) = read_facts::<CheckpointFacts>(&dir, &path) else {
                        continue;
                    };
                    if facts.server.is_some() {
                        found.push((world, checkpoint_view(id, facts)));
                    }
                }
            }
            Ok(found)
        })
        .await
    }

    /// The server backup that `checkpoint` of `world` is part of; `None` when it is part of
    /// none, is not there or cannot be read.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(store: &shadowcat::checkpoint::CheckpointStore)
    /// # -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// let server = store.server_of(uuid::Uuid::nil(), uuid::Uuid::nil()).await?;
    /// # Ok(()) }
    /// ```
    pub async fn server_of(
        &self,
        world: Uuid,
        checkpoint: Uuid,
    ) -> Result<Option<Uuid>, BackupFault> {
        let world = self.world(world);
        blocking(move || {
            let path = world.checkpoint(checkpoint);
            let facts = read_facts::<CheckpointFacts>(&world, &path).ok();
            Ok(facts.and_then(|facts| facts.server))
        })
        .await
    }

    /// What `backup` holds, as a checkpoint's list says it, with the hash of its document
    /// checked.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(
    /// #     store: &shadowcat::checkpoint::CheckpointStore,
    /// #     backup: shadowcat::checkpoint::BackupId,
    /// # ) -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// let entry = store.entry(uuid::Uuid::nil(), backup).await?;
    /// # Ok(()) }
    /// ```
    pub async fn entry(
        &self,
        world: Uuid,
        backup: BackupId,
    ) -> Result<CheckpointEntry, BackupFault> {
        let world = self.world(world);
        blocking(move || {
            if file_len(&world.backup(&backup)).is_none() {
                return Ok(in_checkpoint(&world, backup)?.1);
            }
            let facts: BackupFacts = read_facts(&world, &world.backup(&backup))?;
            let document = read_content(&world, &backup)?;
            Ok(CheckpointEntry {
                backup,
                document: backup.document,
                doc_type: document.doc_type,
                name: facts.document_name,
                parent_id: document.parent_id,
                named: true,
            })
        })
        .await
    }

    /// The list of a checkpoint that exists.
    async fn listed(&self, world: Uuid, checkpoint: Uuid) -> Result<CheckpointList, BackupFault> {
        let world = self.world(world);
        blocking(move || {
            read_facts::<CheckpointFacts>(&world, &world.checkpoint(checkpoint))?;
            read_list(&world, checkpoint)
        })
        .await
    }

    /// The document that `backup` holds, with its hash checked. A version with no single backup
    /// is read from a checkpoint that lists it.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(
    /// #     store: &shadowcat::checkpoint::CheckpointStore,
    /// #     backup: shadowcat::checkpoint::BackupId,
    /// # ) -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// let saved = store.read(uuid::Uuid::nil(), backup).await?;
    /// # Ok(()) }
    /// ```
    pub async fn read(&self, world: Uuid, backup: BackupId) -> Result<SavedDocument, BackupFault> {
        let world = self.world(world);
        blocking(move || {
            if file_len(&world.backup(&backup)).is_some() {
                let document = read_content(&world, &backup)?;
                return Ok(SavedDocument {
                    document,
                    named: true,
                });
            }
            Ok(in_checkpoint(&world, backup)?.0)
        })
        .await
    }

    /// The scope of `checkpoint` and the documents it holds, each with its hash checked, in the
    /// order of its list: all of them, or those of `documents`, with `children` also with what
    /// sat under them in it. The documents file is read once.
    ///
    /// # Errors
    ///
    /// `BackupFault::NotFound` when the checkpoint does not hold a named document.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(store: &shadowcat::checkpoint::CheckpointStore)
    /// # -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// let (world, checkpoint) = (uuid::Uuid::nil(), uuid::Uuid::nil());
    /// let (scope, saved) = store.read_checkpoint(world, checkpoint, None, true).await?;
    /// # Ok(()) }
    /// ```
    pub async fn read_checkpoint(
        &self,
        world: Uuid,
        checkpoint: Uuid,
        documents: Option<Vec<Uuid>>,
        children: bool,
    ) -> Result<(BackupScope, Vec<SavedDocument>), BackupFault> {
        let world = self.world(world);
        blocking(move || {
            let facts: CheckpointFacts = read_facts(&world, &world.checkpoint(checkpoint))?;
            let entries = read_list(&world, checkpoint)?.entries;
            let chosen = chosen(&entries, documents, children)?;
            let listed = entries.iter().enumerate();
            let wanted: Vec<_> = listed
                .filter(|(_, e)| chosen.as_ref().is_none_or(|ids| ids.contains(&e.document)))
                .map(|(index, e)| (index, e.backup))
                .collect();
            let read = read_lines(&world, checkpoint, &wanted)?;
            let saved = read.into_iter().zip(&wanted);
            let saved = saved.map(|(document, (index, _))| SavedDocument {
                document,
                named: entries[*index].named,
            });
            Ok((facts.scope, saved.collect()))
        })
        .await
    }

    /// Gives a single backup or a checkpoint a new name, new tags, or both. It then counts as a
    /// person's, also when the server made it, so it is not dropped with the server's old ones.
    /// A version that lies only in a checkpoint becomes a single backup as well, so that it has
    /// them and stays when the checkpoint goes.
    ///
    /// # Errors
    ///
    /// `BackupFault::Invalid` for a version of a settings document in a checkpoint, since
    /// settings are put back only as a whole.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(
    /// #     store: &shadowcat::checkpoint::CheckpointStore,
    /// #     item: shadowcat::checkpoint::SavedId,
    /// # ) -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// let row = store.update(uuid::Uuid::nil(), item, Some("Friday".into()), None).await?;
    /// # Ok(()) }
    /// ```
    pub async fn update(
        &self,
        world: Uuid,
        item: SavedId,
        name: Option<String>,
        tags: Option<Vec<String>>,
    ) -> Result<SavedRow, BackupFault> {
        checked_name(name.as_deref())?;
        let tags = tags
            .map(normalize_tags)
            .transpose()
            .map_err(BackupFault::Invalid)?;
        // What a person names or tags is kept for them.
        let persons = name.is_some() || tags.is_some();
        let _lock = self.lock(world).await;
        let world = self.world(world);
        blocking(move || match item {
            SavedId::Checkpoint(id) => {
                let path = world.checkpoint(id);
                let mut facts: CheckpointFacts = read_facts(&world, &path)?;
                facts.name = name.unwrap_or(facts.name);
                facts.tags = tags.unwrap_or(facts.tags);
                facts.automatic = facts.automatic.filter(|_| !persons);
                write_facts(&path, &facts)?;
                Ok(SavedRow::Checkpoint(checkpoint_view(id, facts)))
            }
            SavedId::Backup(id) => {
                let path = world.backup(&id);
                let mut facts = match file_len(&path) {
                    Some(_) => read_facts(&world, &path)?,
                    None => keep_alone(&world, id)?,
                };
                facts.name = name.unwrap_or(facts.name);
                facts.tags = tags.unwrap_or(facts.tags);
                facts.automatic = facts.automatic.filter(|_| !persons);
                write_facts(&path, &facts)?;
                Ok(SavedRow::Backup(backup_view(&world, id, facts)))
            }
        })
        .await
    }

    /// Deletes a single backup or a checkpoint; neither touches the other. A version that lies
    /// only in a checkpoint has nothing of its own to delete and is `NotFound`.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(
    /// #     store: &shadowcat::checkpoint::CheckpointStore,
    /// #     item: shadowcat::checkpoint::SavedId,
    /// # ) -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// store.delete(uuid::Uuid::nil(), item).await?;
    /// # Ok(()) }
    /// ```
    pub async fn delete(&self, world: Uuid, item: SavedId) -> Result<(), BackupFault> {
        let _lock = self.lock(world).await;
        let world = self.world(world);
        let removed = blocking(move || match item {
            SavedId::Checkpoint(id) => {
                let own = world.checkpoint(id);
                let files = vec![own, world.documents(id), world.list(id)];
                set_aside(&world, files)
            }
            SavedId::Backup(id) => {
                let files = vec![world.backup(&id), world.content(&id)];
                set_aside(&world, files)
            }
        })
        .await?;
        self.trash.discard(&removed).await?;
        Ok(())
    }

    /// Keeps the newest `AUTOMATIC_KEPT` of each kind that the server made (settings checkpoints,
    /// other checkpoints and single backups) and deletes the older ones. What a person asked for
    /// stays.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(store: &shadowcat::checkpoint::CheckpointStore)
    /// # -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// store.drop_old(uuid::Uuid::nil()).await?;
    /// # Ok(()) }
    /// ```
    pub async fn drop_old(&self, world: Uuid) -> Result<(), BackupFault> {
        let dir = self.world(world);
        let mut rows = blocking(move || all_rows(&dir)).await?;
        rows.sort_by_cached_key(row_order);
        let (mut settings, mut checkpoints, mut backups) = (0, 0, 0);
        for row in rows {
            let (item, count) = match row {
                SavedRow::Checkpoint(v) if v.automatic.is_some() => {
                    let kind = match v.scope {
                        BackupScope::Settings => &mut settings,
                        _ => &mut checkpoints,
                    };
                    (SavedId::Checkpoint(v.id), kind)
                }
                SavedRow::Backup(v) if v.automatic.is_some() => {
                    (SavedId::Backup(v.id), &mut backups)
                }
                _ => continue,
            };
            *count += 1;
            if *count > AUTOMATIC_KEPT {
                match self.delete(world, item).await {
                    Ok(()) | Err(BackupFault::NotFound) => {}
                    Err(fault) => return Err(fault),
                }
            }
        }
        Ok(())
    }

    /// Sends everything saved of `world` to the trash.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(store: &shadowcat::checkpoint::CheckpointStore)
    /// # -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// store.discard_world(uuid::Uuid::nil()).await?;
    /// # Ok(()) }
    /// ```
    pub async fn discard_world(&self, world: Uuid) -> Result<(), BackupFault> {
        let _lock = self.lock(world).await;
        self.trash.discard(&self.world(world).0).await?;
        Ok(())
    }

    /// Sends to the trash what a stop in the middle of a deletion left behind. Run at startup,
    /// before anything else uses the store.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # async fn demo(store: &shadowcat::checkpoint::CheckpointStore)
    /// # -> Result<(), shadowcat::checkpoint::BackupFault> {
    /// store.discard_leftovers().await?;
    /// # Ok(()) }
    /// ```
    pub async fn discard_leftovers(&self) -> Result<(), BackupFault> {
        let root = self.root.clone();
        let leftovers = blocking(move || {
            let mut found = Vec::new();
            for world in folders(&root)? {
                for folder in folders(&world)? {
                    let name = folder.file_name().and_then(|name| name.to_str());
                    if name.is_some_and(|name| name.starts_with(REMOVED_PREFIX)) {
                        found.push(folder);
                    }
                }
            }
            Ok(found)
        })
        .await?;
        for folder in leftovers {
            self.trash.discard(&folder).await?;
        }
        Ok(())
    }
}

/// Runs file work on a blocking thread.
///
/// # Examples
///
/// ```text
/// let rows = blocking(move || all_rows(&world)).await?;
/// ```
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, BackupFault> + Send + 'static,
) -> Result<T, BackupFault> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(io::Error::other)?
}

/// The folders directly under `dir`; none when `dir` is not there.
fn folders(dir: &Path) -> Result<Vec<PathBuf>, BackupFault> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    let mut found = Vec::new();
    for entry in entries {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            found.push(entry.path());
        }
    }
    Ok(found)
}

/// A version as a checkpoint holds it: the document, and what that checkpoint's list says of it.
/// A checkpoint whose list cannot be read is passed over.
fn in_checkpoint(
    world: &WorldDir,
    backup: BackupId,
) -> Result<(SavedDocument, CheckpointEntry), BackupFault> {
    for id in world.checkpoint_ids()? {
        let Ok(list) = read_list(world, id) else {
            continue;
        };
        let found = list.entries.iter().enumerate();
        if let Some((index, entry)) = { found }.find(|(_, e)| e.backup == backup) {
            let mut read = read_lines(world, id, &[(index, backup)])?;
            let document = read.pop().ok_or(BackupFault::NotFound)?;
            let named = entry.named;
            return Ok((SavedDocument { document, named }, entry.clone()));
        }
    }
    Err(BackupFault::NotFound)
}

/// Writes the content of a version that lies only in a checkpoint as a single backup's, and
/// returns the facts for the caller to write. It counts as made when and by whom the list of
/// versions says, and is a person's, so it is not dropped with the server's old ones.
fn keep_alone(world: &WorldDir, backup: BackupId) -> Result<BackupFacts, BackupFault> {
    let document = in_checkpoint(world, backup)?.0.document;
    if !is_document_to_back_up(&document.doc_type) {
        return Err(BackupFault::Invalid(SETTINGS_APART.into()));
    }
    let version = held_versions(world, backup.document)?.remove(&backup);
    let version = version.ok_or(BackupFault::NotFound)?;
    let (_, text) = document_text(&document)?;
    write_file(&world.content(&backup), &pack(&text)?)?;
    Ok(BackupFacts {
        format: BACKUP_FORMAT,
        doc_type: version.doc_type,
        document_name: version.document_name,
        name: version.name,
        tags: Vec::new(),
        made_at: version.made_at,
        made_by: version.made_by,
        automatic: None,
    })
}

/// Refuses a given name that is empty or too long.
fn checked_name(name: Option<&str>) -> Result<(), BackupFault> {
    match name {
        Some(name) if !(1..=MAX_NAME_CHARS).contains(&name.chars().count()) => Err(
            BackupFault::Invalid("a name has 1 to 255 characters".into()),
        ),
        _ => Ok(()),
    }
}

/// The name of what a person saved without naming it.
fn default_name(
    scope: &BackupScope,
    documents: &[SavedDocument],
    names: &HashMap<Uuid, String>,
) -> String {
    if let BackupScope::Type { doc_type } = scope {
        return doc_type.clone();
    }
    let named: Vec<_> = documents.iter().filter(|saved| saved.named).collect();
    let name = match named.as_slice() {
        [one] => names
            .get(&one.document.id)
            .unwrap_or(&one.document.doc_type)
            .clone(),
        many => format!("{} documents", many.len()),
    };
    name.chars().take(MAX_NAME_CHARS).collect()
}

/// Saves one document as a backup asked for alone. When a person's backup of the same content is
/// there, that one is given the name and tags of the request and returned.
fn make_backup(
    world: &WorldDir,
    saved: &SavedDocument,
    request: MakeBackup,
    default_name: String,
    document_name: Option<String>,
) -> Result<Made, BackupFault> {
    let (id, text) = document_text(&saved.document)?;
    let path = world.backup(&id);
    let earlier = read_facts::<BackupFacts>(world, &path).ok();
    // What the server made becomes a person's when a person asks for the same content, so that it
    // is not dropped with the old ones.
    let kept = earlier.filter(|facts| facts.automatic.is_none() || request.automatic.is_some());
    let unchanged = kept.is_some();
    let facts = match kept {
        Some(mut facts) => {
            // A token's actor can have been renamed while the token stayed as it was.
            facts.document_name = document_name;
            facts.name = request.name.unwrap_or(facts.name);
            if !request.tags.is_empty() {
                facts.tags = request.tags;
            }
            facts
        }
        None => BackupFacts {
            format: BACKUP_FORMAT,
            doc_type: saved.document.doc_type.clone(),
            document_name,
            name: request.name.unwrap_or(default_name),
            tags: request.tags,
            made_at: request.now,
            made_by: Some(request.made_by),
            automatic: request.automatic,
        },
    };
    // The content goes first: without its facts file there is no backup. It is written again for
    // a backup that is there, which mends a damaged one.
    write_file(&world.content(&id), &pack(&text)?)?;
    write_facts(&path, &facts)?;
    Ok(Made {
        row: SavedRow::Backup(backup_view(world, id, facts)),
        unchanged,
    })
}

/// Saves documents as a checkpoint: the documents first, then the list, then the checkpoint's own
/// file, without which there is no checkpoint.
fn make_checkpoint(
    world: &WorldDir,
    saved: &SavedDocuments,
    request: MakeBackup,
    default_name: String,
    names: &HashMap<Uuid, String>,
) -> Result<Made, BackupFault> {
    let settings = match request.scope {
        BackupScope::Settings => SavedSettings {
            rows: saved.settings.clone(),
            port_forwarding: request.port_forwarding,
        },
        _ => SavedSettings::default(),
    };
    let mut list = CheckpointList {
        entries: Vec::with_capacity(saved.documents.len()),
        settings,
    };
    let mut types = BTreeMap::new();
    let mut documents = GzEncoder::new(Vec::new(), Compression::fast());
    for entry in &saved.documents {
        let document = &entry.document;
        let (backup, text) = document_text(document)?;
        documents.write_all(&text)?;
        documents.write_all(b"\n")?;
        *types.entry(document.doc_type.clone()).or_insert(0) += 1;
        list.entries.push(CheckpointEntry {
            backup,
            document: document.id,
            doc_type: document.doc_type.clone(),
            name: names.get(&document.id).cloned(),
            parent_id: document.parent_id,
            named: entry.named,
        });
    }
    let id = Uuid::new_v4();
    let documents = documents.finish()?;
    write_file(&world.documents(id), &documents)?;
    let packed = pack(&serde_json::to_vec(&list).map_err(io::Error::other)?)?;
    write_file(&world.list(id), &packed)?;
    let list_bytes = packed.len() as u64;
    let facts = CheckpointFacts {
        name: request.name.unwrap_or(default_name),
        tags: request.tags,
        scope: request.scope,
        made_at: request.now,
        made_by: Some(request.made_by),
        automatic: request.automatic,
        types,
        bytes: documents.len() as u64 + list_bytes,
        list_bytes,
        server: request.server,
    };
    write_facts(&world.checkpoint(id), &facts)?;
    Ok(Made {
        row: SavedRow::Checkpoint(checkpoint_view(id, facts)),
        unchanged: false,
    })
}

/// A checkpoint as a list shows it.
fn checkpoint_view(id: Uuid, facts: CheckpointFacts) -> CheckpointView {
    CheckpointView {
        id,
        name: facts.name,
        tags: facts.tags,
        scope: facts.scope,
        made_at: facts.made_at,
        made_by: facts.made_by,
        automatic: facts.automatic,
        types: facts.types,
        bytes: facts.bytes,
        server: facts.server,
    }
}

/// A backup as a list shows it.
fn backup_view(world: &WorldDir, id: BackupId, facts: BackupFacts) -> BackupView {
    BackupView {
        id,
        doc_type: facts.doc_type,
        document_name: facts.document_name,
        name: facts.name,
        tags: facts.tags,
        made_at: facts.made_at,
        made_by: facts.made_by,
        automatic: facts.automatic,
        bytes: file_len(&world.content(&id)).unwrap_or(0),
        alone: true,
        checkpoints: Vec::new(),
    }
}

/// The row for a file that cannot be read.
fn damaged_row(id: SavedId, fault: BackupFault) -> Result<SavedRow, BackupFault> {
    match fault {
        BackupFault::Damaged { file, reason } => Ok(SavedRow::Damaged {
            id: Some(id),
            file,
            reason,
        }),
        fault => Err(fault),
    }
}

/// The row of one checkpoint. A file of another size than the checkpoint wrote is damaged.
fn checkpoint_row(world: &WorldDir, id: Uuid) -> Result<SavedRow, BackupFault> {
    let facts: CheckpointFacts = read_facts(world, &world.checkpoint(id))?;
    let files = [
        (world.list(id), facts.list_bytes),
        (
            world.documents(id),
            facts.bytes.saturating_sub(facts.list_bytes),
        ),
    ];
    for (file, bytes) in files {
        if file_len(&file) != Some(bytes) {
            return Err(world.damaged(&file, "it is missing or cut"));
        }
    }
    Ok(SavedRow::Checkpoint(checkpoint_view(id, facts)))
}

/// The row of one single backup.
fn backup_row(world: &WorldDir, id: BackupId) -> Result<SavedRow, BackupFault> {
    let facts: BackupFacts = read_facts(world, &world.backup(&id))?;
    let content = world.content(&id);
    if file_len(&content).is_none() {
        return Err(world.damaged(&content, "it is missing"));
    }
    Ok(SavedRow::Backup(backup_view(world, id, facts)))
}

/// Every checkpoint and every backup asked for alone, from their small files.
fn all_rows(world: &WorldDir) -> Result<Vec<SavedRow>, BackupFault> {
    let mut rows = Vec::new();
    for id in world.checkpoint_ids()? {
        rows.push(
            checkpoint_row(world, id)
                .or_else(|fault| damaged_row(SavedId::Checkpoint(id), fault))?,
        );
    }
    for id in world.backup_ids()? {
        rows.push(backup_row(world, id).or_else(|fault| damaged_row(SavedId::Backup(id), fault))?);
    }
    Ok(rows)
}

/// The order of a list: damaged files, then checkpoints, then backups, each newest first.
fn row_order(row: &SavedRow) -> (u8, i64, String) {
    match row {
        SavedRow::Damaged { file, .. } => (0, 0, file.clone()),
        SavedRow::Checkpoint(v) => (1, -v.made_at, v.id.to_string()),
        SavedRow::Backup(v) => (2, -v.made_at, v.id.to_string()),
    }
}

/// The versions of `document` that lie in checkpoints, each with the checkpoints that hold it,
/// as the oldest of them saved it. A checkpoint that cannot be read holds none.
fn held_versions(
    world: &WorldDir,
    document: Uuid,
) -> Result<HashMap<BackupId, BackupView>, BackupFault> {
    let mut held: HashMap<BackupId, BackupView> = HashMap::new();
    for id in world.checkpoint_ids()? {
        let Ok(list) = read_list(world, id) else {
            continue;
        };
        let Some(entry) = list.entries.into_iter().find(|e| e.document == document) else {
            continue;
        };
        let Ok(facts) = read_facts::<CheckpointFacts>(world, &world.checkpoint(id)) else {
            continue;
        };
        let view = held.entry(entry.backup).or_insert_with(|| BackupView {
            id: entry.backup,
            doc_type: entry.doc_type.clone(),
            document_name: entry.name.clone(),
            name: entry.name.unwrap_or(entry.doc_type),
            tags: Vec::new(),
            made_at: facts.made_at,
            made_by: facts.made_by,
            automatic: facts.automatic,
            // It has no file of its own.
            bytes: 0,
            alone: false,
            checkpoints: Vec::new(),
        });
        if facts.made_at < view.made_at {
            view.made_at = facts.made_at;
            view.made_by = facts.made_by;
            view.automatic = facts.automatic;
        }
        view.checkpoints.push(CheckpointRef {
            id,
            name: facts.name,
        });
    }
    Ok(held)
}

/// The saved versions of one document: its single backups, and the versions its checkpoints hold.
/// One content that lies in several places is one version.
fn versions(world: &WorldDir, document: Uuid) -> Result<Vec<SavedRow>, BackupFault> {
    let mut held = held_versions(world, document)?;
    let mut rows = Vec::new();
    for id in world.backup_ids()? {
        if id.document != document {
            continue;
        }
        let row = match backup_row(world, id) {
            Ok(SavedRow::Backup(mut view)) => {
                if let Some(version) = held.remove(&id) {
                    view.checkpoints = version.checkpoints;
                }
                SavedRow::Backup(view)
            }
            Ok(row) => row,
            Err(fault) => damaged_row(SavedId::Backup(id), fault)?,
        };
        rows.push(row);
    }
    rows.extend(held.into_values().map(SavedRow::Backup));
    Ok(rows)
}

/// The documents of `entries` that `documents` asks for, or `None` for all of them.
fn chosen(
    entries: &[CheckpointEntry],
    documents: Option<Vec<Uuid>>,
    children: bool,
) -> Result<Option<HashSet<Uuid>>, BackupFault> {
    let Some(documents) = documents else {
        return Ok(None);
    };
    let held: HashSet<Uuid> = entries.iter().map(|e| e.document).collect();
    if !documents.iter().all(|id| held.contains(id)) {
        return Err(BackupFault::NotFound);
    }
    let mut under: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for entry in entries {
        if let Some(parent) = entry.parent_id.filter(|_| children) {
            under.entry(parent).or_default().push(entry.document);
        }
    }
    let mut chosen = HashSet::new();
    let mut next = documents;
    while let Some(id) = next.pop() {
        if chosen.insert(id) {
            next.extend(under.get(&id).into_iter().flatten());
        }
    }
    Ok(Some(chosen))
}

/// Whether a row passes `filter`. A damaged file always does, so that no filter hides it.
fn matches(filter: &BackupFilter, row: &SavedRow) -> bool {
    let (name, tags, automatic, of_type, scope) = match row {
        SavedRow::Checkpoint(v) => (
            &v.name,
            &v.tags,
            v.automatic,
            filter
                .doc_type
                .as_ref()
                .is_none_or(|t| v.types.contains_key(t)),
            match v.scope {
                BackupScope::World => "world",
                BackupScope::Type { .. } => "type",
                BackupScope::Documents { .. } => "documents",
                BackupScope::Settings => "settings",
            },
        ),
        SavedRow::Backup(v) => (
            &v.name,
            &v.tags,
            v.automatic,
            filter.doc_type.as_ref().is_none_or(|t| *t == v.doc_type),
            "single",
        ),
        SavedRow::Damaged { .. } => return true,
    };
    of_type
        && filter
            .q
            .as_ref()
            .is_none_or(|q| name.to_lowercase().contains(&q.to_lowercase()))
        && filter.tags.iter().all(|tag| tags.contains(tag))
        && filter
            .scope
            .as_ref()
            .map_or(scope != "settings", |s| s == scope)
        && filter.automatic.is_none_or(|a| a == automatic.is_some())
}

/// Moves the files of one deletion into a new folder of their own, in the order given, keeping
/// their places under the world's folder. The first is the file with the facts: without it there
/// is nothing to delete, which is `NotFound`. Another file that is not there is passed over.
fn set_aside(world: &WorldDir, paths: Vec<PathBuf>) -> Result<PathBuf, BackupFault> {
    if paths.first().and_then(|path| file_len(path)).is_none() {
        return Err(BackupFault::NotFound);
    }
    let removed = world.0.join(format!("{REMOVED_PREFIX}{}", Uuid::new_v4()));
    for path in paths {
        let Ok(inside) = path.strip_prefix(&world.0) else {
            continue;
        };
        let to = removed.join(inside);
        if let Some(dir) = to.parent() {
            std::fs::create_dir_all(dir)?;
        }
        match std::fs::rename(&path, &to) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(removed)
}
