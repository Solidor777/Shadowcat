//! The documents of one write, held in memory while its transaction is open.
//!
//! A write reads a document several times (to authorize it, to compare what the sender saw, to
//! merge) and stores it once. Each statement is a trip to the database's own thread and back, so a
//! change to many documents would spend most of its time on those trips. `TxDocuments` reads the
//! documents a command names with one statement, answers every later read from memory, and stores
//! what the command writes in groups.
//!
//! The order the database sees is the order of the command: a group holds only writes or only
//! deletes, and every other statement of the transaction goes through `TxDocuments::conn`, which
//! stores what is still waiting first.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use sqlx::{Row, SqliteConnection};
use uuid::Uuid;

use super::{merge_update_document, SqliteRepository};
use crate::data::command::Operation;
use crate::data::document::Document;
use crate::data::permission::{effective_owner, token_actor_link};
use crate::data::DataError;

/// How many documents one statement writes or deletes at most. More saves little, since a
/// statement's trip is by then a small part of its cost, and holds more text in memory.
pub(super) const WRITE_GROUP: usize = 128;

/// A document as the transaction has it.
#[derive(Clone)]
struct StoredRow {
    /// The document.
    document: Arc<Document>,
    /// The number of the command that created its row.
    created_seq: i64,
}

/// The documents one transaction has read and written.
pub(super) struct TxDocuments<'t> {
    /// The transaction's connection. Every statement outside this type takes it from `conn`.
    conn: &'t mut SqliteConnection,
    /// What is known of each document; `None` is one that is not there.
    rows: HashMap<Uuid, Option<StoredRow>>,
    /// The known documents by parent. It may hold a child that has moved since.
    children: HashMap<Uuid, Vec<Uuid>>,
    /// What waits to be written, each document once, with the number of the command.
    written: Vec<(Arc<Document>, i64)>,
    /// The ids in `written`.
    written_ids: HashSet<Uuid>,
    /// What waits to be deleted. Empty while `written` is not.
    deleted: Vec<Uuid>,
}

impl<'t> TxDocuments<'t> {
    /// Starts with nothing read, on the connection of an open transaction.
    pub(super) fn new(conn: &'t mut SqliteConnection) -> Self {
        Self {
            conn,
            rows: HashMap::new(),
            children: HashMap::new(),
            written: Vec::new(),
            written_ids: HashSet::new(),
            deleted: Vec::new(),
        }
    }

    /// The connection, for a statement of another kind. What waits is stored first, so the
    /// statement sees every write before it.
    pub(super) async fn conn(&mut self) -> Result<&mut SqliteConnection, DataError> {
        self.flush().await?;
        Ok(&mut *self.conn)
    }

    /// Reads the documents of `ids` that are not known yet, and the actors that tokens among them
    /// link to, since the owner of a linked token is its actor's.
    pub(super) async fn read(
        &mut self,
        ids: impl IntoIterator<Item = Uuid>,
    ) -> Result<(), DataError> {
        let ids: HashSet<Uuid> = ids.into_iter().collect();
        let mut wanted = self.unknown(ids);
        while !wanted.is_empty() {
            self.flush().await?;
            let rows = sqlx::query(
                "SELECT json, created_seq FROM documents \
                 WHERE id IN (SELECT value FROM json_each(?))",
            )
            .bind(serde_json::to_string(&wanted)?)
            .fetch_all(&mut *self.conn)
            .await?;
            self.rows.extend(wanted.into_iter().map(|id| (id, None)));
            let mut actors = HashSet::new();
            for row in rows {
                let document: Document =
                    serde_json::from_str(row.get::<String, _>("json").as_str())?;
                actors.extend(token_actor_link(&document));
                self.keep(StoredRow {
                    document: Arc::new(document),
                    created_seq: row.get("created_seq"),
                });
            }
            wanted = self.unknown(actors);
        }
        Ok(())
    }

    /// Reads every document that the operations of a command name.
    pub(super) async fn read_named(&mut self, ops: &[Operation]) -> Result<(), DataError> {
        let mut ids = HashSet::new();
        for op in ops {
            match op {
                Operation::Create { doc } => {
                    ids.insert(doc.id);
                    ids.extend(doc.parent_id);
                    ids.extend(doc.source.as_ref().map(|source| source.id));
                    ids.extend(token_actor_link(doc));
                }
                Operation::Update { doc_id, .. } => {
                    ids.insert(*doc_id);
                }
                Operation::Move {
                    doc_id, parent_id, ..
                } => {
                    ids.insert(*doc_id);
                    ids.extend(*parent_id);
                }
                Operation::Delete { doc } => {
                    ids.insert(doc.id);
                }
            }
        }
        self.read(ids).await
    }

    /// The document `id` as the writes so far leave it, or `None` when it is not there.
    pub(super) async fn get(&mut self, id: Uuid) -> Result<Option<Arc<Document>>, DataError> {
        Ok(self.row(id).await?.map(|row| row.document))
    }

    /// `documents.created_seq` of `id`, or `None` when it is not there. The number is set at the
    /// row's first insert and stays through every update, so it tells an id that is used again
    /// after a delete from the document that had it before
    /// (`OpSnapshot::created_seq_at_commit`).
    pub(super) async fn created_seq(&mut self, id: Uuid) -> Result<Option<i64>, DataError> {
        Ok(self.row(id).await?.map(|row| row.created_seq))
    }

    /// `SqliteRepository::load_effective_owner` for the documents of this transaction.
    pub(super) async fn effective_owner(
        &mut self,
        doc: &Document,
    ) -> Result<Option<Uuid>, DataError> {
        let actor = match token_actor_link(doc) {
            Some(actor) => self.get(actor).await?,
            None => None,
        };
        Ok(effective_owner(doc, actor.as_deref()))
    }

    /// Stores `doc` as command `seq` leaves it (`SqliteRepository::upsert_documents`).
    ///
    /// The database checks a foreign key at the end of a statement, so a group could store a
    /// document before its parent, or two that are each other's parent. A document whose new
    /// parent is not there yet is therefore stored at once, and the database refuses it.
    pub(super) async fn write(&mut self, doc: Document, seq: i64) -> Result<(), DataError> {
        let earlier = self.row(doc.id).await?;
        let new_parent = doc.parent_id.filter(|parent| {
            *parent != doc.id
                && earlier
                    .as_ref()
                    .is_none_or(|row| row.document.parent_id != Some(*parent))
        });
        let refused = match new_parent {
            Some(parent) => self.row(parent).await?.is_none(),
            None => false,
        };
        if !self.deleted.is_empty() || self.written_ids.contains(&doc.id) {
            self.flush().await?;
        }
        let document = Arc::new(doc);
        self.written_ids.insert(document.id);
        self.written.push((document.clone(), seq));
        self.keep(StoredRow {
            document,
            created_seq: earlier.map_or(seq, |row| row.created_seq),
        });
        if refused || self.written.len() >= WRITE_GROUP {
            self.flush().await?;
        }
        Ok(())
    }

    /// Deletes the row of `id`, and with it what the database deletes along with it: the rows
    /// still under it and its search entries.
    pub(super) async fn delete(&mut self, id: Uuid) -> Result<(), DataError> {
        if !self.written.is_empty() || self.deleted.len() >= WRITE_GROUP {
            self.flush().await?;
        }
        self.deleted.push(id);
        // What was under it is read again if the command names it later.
        let mut gone = vec![id];
        while let Some(parent) = gone.pop() {
            for child in self.children.remove(&parent).unwrap_or_default() {
                let under = |row: &StoredRow| row.document.parent_id == Some(parent);
                if self
                    .rows
                    .get(&child)
                    .and_then(Option::as_ref)
                    .is_some_and(under)
                {
                    self.rows.remove(&child);
                    gone.push(child);
                }
            }
        }
        self.rows.insert(id, None);
        Ok(())
    }

    /// Stores what waits.
    pub(super) async fn flush(&mut self) -> Result<(), DataError> {
        if !self.written.is_empty() {
            let written = std::mem::take(&mut self.written);
            self.written_ids.clear();
            SqliteRepository::upsert_documents(self.conn, &written).await?;
        }
        if !self.deleted.is_empty() {
            let deleted = std::mem::take(&mut self.deleted);
            sqlx::query("DELETE FROM documents WHERE id IN (SELECT value FROM json_each(?))")
                .bind(serde_json::to_string(&deleted)?)
                .execute(&mut *self.conn)
                .await?;
        }
        Ok(())
    }

    /// What is known of `id`, read when nothing is.
    async fn row(&mut self, id: Uuid) -> Result<Option<StoredRow>, DataError> {
        if !self.rows.contains_key(&id) {
            self.read([id]).await?;
        }
        Ok(self.rows.get(&id).cloned().flatten())
    }

    /// The ids nothing is known of.
    fn unknown(&self, ids: HashSet<Uuid>) -> Vec<Uuid> {
        ids.into_iter()
            .filter(|id| !self.rows.contains_key(id))
            .collect()
    }

    /// Remembers a row that is there.
    fn keep(&mut self, row: StoredRow) {
        let id = row.document.id;
        if let Some(parent) = row.document.parent_id {
            self.children.entry(parent).or_default().push(id);
        }
        self.rows.insert(id, Some(row));
    }
}

/// What the database holds under the documents that a command deletes.
pub(super) struct StoredTree {
    /// The children of each document, in the order of their ids.
    children: HashMap<Uuid, Vec<Uuid>>,
}

impl StoredTree {
    /// Reads everything under `roots` with one statement. `UNION` drops a row already seen, so a
    /// document that is its own ancestor ends the walk.
    ///
    /// A token linked to an actor (`token_actor_link`) is under that actor too, so it goes when
    /// the actor goes, and an encounter is under the scene it is fought on. Both links count
    /// within one world only, as the actor link does in `effective_owner`.
    pub(super) async fn under(
        conn: &mut SqliteConnection,
        roots: &HashSet<Uuid>,
    ) -> Result<Self, DataError> {
        let mut children: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
        if roots.is_empty() {
            return Ok(Self { children });
        }
        let rows = sqlx::query(
            "WITH RECURSIVE tree(id, parent_id) AS (\
             SELECT value, NULL FROM json_each(?) \
             UNION SELECT d.id, d.parent_id FROM documents d JOIN tree t ON d.parent_id = t.id \
             UNION SELECT d.id, a.id FROM tree t \
             CROSS JOIN documents a ON a.id = t.id AND a.doc_type = 'actor' \
             CROSS JOIN documents d ON d.world_id = a.world_id AND d.doc_type = 'token' \
             AND json_extract(d.json, '$.engine.actor_id') = a.id \
             UNION SELECT d.id, s.id FROM tree t \
             CROSS JOIN documents s ON s.id = t.id AND s.doc_type = 'scene' \
             CROSS JOIN documents d ON d.world_id = s.world_id AND d.doc_type = 'combat' \
             AND json_extract(d.json, '$.engine.scene_id') = s.id) \
             SELECT id, parent_id FROM tree WHERE parent_id IS NOT NULL ORDER BY id",
        )
        .bind(serde_json::to_string(roots)?)
        .fetch_all(conn)
        .await?;
        for row in rows {
            let id = |column: &str| {
                Uuid::parse_str(row.get::<String, _>(column).as_str())
                    .map_err(|e| DataError::OpFailed(e.to_string()))
            };
            children
                .entry(id("parent_id")?)
                .or_default()
                .push(id("id")?);
        }
        Ok(Self { children })
    }

    /// Takes from under a deleted actor each token that an `Update` of `ops` links to something
    /// the command does not delete (`doomed` holds every id it names for deletion): the tree is
    /// read as stored, and such a token no longer goes with that actor.
    pub(super) async fn follow_relinks(
        &mut self,
        docs: &mut TxDocuments<'_>,
        ops: &[Operation],
        doomed: &HashSet<Uuid>,
    ) -> Result<(), DataError> {
        if self.children.is_empty() {
            return Ok(());
        }
        for op in ops {
            let Operation::Update { doc_id, changes } = op else {
                continue;
            };
            let Some(token) = docs.get(*doc_id).await? else {
                continue;
            };
            let Some(actor) = token_actor_link(&token).filter(|actor| doomed.contains(actor))
            else {
                continue;
            };
            let after = token_actor_link(&merge_update_document(&token, changes)?);
            if after.is_none_or(|after| !doomed.contains(&after)) {
                if let Some(under) = self.children.get_mut(&actor) {
                    under.retain(|child| child != doc_id);
                }
            }
        }
        Ok(())
    }

    /// Depth-first descendant ids of `root`, children before parents, without `root` itself. Used
    /// to expand the delete of a parent into one reversible Delete op per descendant.
    ///
    /// The `seen` set (seeded with `root`) makes the walk end on any self-reference or cycle: a
    /// single `INSERT` whose `parent_id` equals its own `id` satisfies the self-FK and commits.
    ///
    /// `kept` holds ids that survive the delete (the tables a table-folder delete moves out): the
    /// walk neither reports nor descends into them, since their own subtree travels with them.
    pub(super) fn descendants_first(&self, root: Uuid, kept: &HashSet<Uuid>) -> Vec<Uuid> {
        let children = |id: Uuid| self.children.get(&id).into_iter().flatten();
        let mut seen = HashSet::from([root]);
        let mut out = Vec::new();
        // The documents from `root` down to the current one, each with its children still to visit.
        let mut path = vec![(root, children(root))];
        while let Some((id, rest)) = path.last_mut() {
            match rest.next() {
                Some(child) => {
                    if !kept.contains(child) && seen.insert(*child) {
                        path.push((*child, children(*child)));
                    }
                }
                None => {
                    out.push(*id);
                    path.pop();
                }
            }
        }
        // The walk ends with `root`.
        out.pop();
        out
    }
}
