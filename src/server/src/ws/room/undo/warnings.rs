//! What a person is told about an undo: which links of what was written lead nowhere, and of every
//! note only those about something the person may read.
//!
//! A warning holds an id, a type, a kind and a field, never a name or a value.

use std::collections::HashSet;

use uuid::Uuid;

use super::assets::ASSET_NOTE_TYPE;
use super::Room;
use crate::combat::transition::find_embedded;
use crate::data::command::{pointer_tokens, Command, Operation};
use crate::data::document::{world_of, Document, Scope, Visibility, WorldCapDefaults, WorldRole};
use crate::data::links::{links_of, LinkTarget};
use crate::data::membership::PermissionContext;
use crate::data::permission::{
    cap, collect_overrides, effective_owner_via, filter_properties, paths_overlap,
    resolve_access_world, Access,
};
use crate::data::repository::Repository;
use crate::data::snapshot::StoredCommand;
use crate::data::validation::escape_token;
use crate::data::DataError;
use crate::ws::protocol::{UndoWarning, UndoWarningKind};

/// A gone document, its owner and what it hid.
type Stored = (Document, Option<Uuid>, Vec<(String, Visibility)>);

/// The person who is told, and what it takes to judge what they may read.
struct Reader<'a> {
    /// The room of the change.
    room: &'a Room,
    /// Where documents, files and users are read from.
    repo: &'a dyn Repository,
    /// The person.
    ctx: &'a PermissionContext,
    /// The world's grants, on top of each document's own rights.
    grants: WorldCapDefaults,
    /// Every document of the world, read once and only for a link to an embedded document that is
    /// not where it is first looked for.
    all: Option<Vec<Document>>,
}

impl Reader<'_> {
    /// What the person may do with `doc`, whose owner for a linked token is its actor's.
    async fn access(&self, doc: &Document, owner: Option<Uuid>) -> Access {
        let owner = match owner {
            Some(owner) => Some(owner),
            None => {
                let scene = self.room.scene().read().await;
                effective_owner_via(doc, &|id| scene.actor(id))
            }
        };
        let grants = self.grants.grants_for(&doc.doc_type);
        resolve_access_world(self.ctx.user_id, self.ctx.world_role, doc, &grants, owner)
    }

    /// `doc` as the person sees it, or `None` when they may not read it.
    async fn view(&self, doc: &Document) -> Option<Document> {
        let access = self.access(doc, None).await;
        if !access.has(cap::READ) {
            return None;
        }
        match filter_properties(doc, &access) {
            Ok(view) => Some(view),
            Err(error) => {
                tracing::warn!(doc_id = %doc.id, %error, "redaction failed; no warning about it");
                None
            }
        }
    }

    /// Whether the person can open what a link of `holder` points at.
    async fn opens(&mut self, holder: &Document, to: LinkTarget) -> Result<bool, DataError> {
        let world = self.room.world_id;
        Ok(match to {
            LinkTarget::User(user) => self.repo.member_role(world, user).await?.is_some(),
            LinkTarget::Asset(id) => self
                .repo
                .get_asset(id)
                .await?
                .is_some_and(|asset| asset.world_id == world),
            LinkTarget::Document(id) => {
                if find_embedded(holder, id).is_some() {
                    return Ok(true);
                }
                if let Some(doc) = self.repo.get_document(id).await? {
                    let elsewhere = world_of(&doc).is_some_and(|other| other != world);
                    return Ok(!elsewhere && self.view(&doc).await.is_some());
                }
                if self.all.is_none() {
                    self.all = Some(self.repo.query_all_documents(world).await?);
                }
                let all = self.all.as_deref().unwrap_or_default();
                let Some(outer) = all.iter().find(|doc| find_embedded(doc, id).is_some()) else {
                    return Ok(false);
                };
                let view = self.view(outer).await;
                view.is_some_and(|view| find_embedded(&view, id).is_some())
            }
        })
    }

    /// Whether the person may read the document of `note` and its field: judged on the document as
    /// it is, or for one that is gone on the rights that `change` stored.
    async fn may_read(
        &self,
        note: &UndoWarning,
        change: &StoredCommand,
    ) -> Result<bool, DataError> {
        // An asset is no document, and only a GM's undo writes one.
        if note.doc_type == ASSET_NOTE_TYPE {
            return Ok(self.ctx.world_role == WorldRole::Gm);
        }
        let (doc, access, hidden) = match self.repo.get_document(note.document).await? {
            Some(doc) => {
                let access = self.access(&doc, None).await;
                let mut hidden = Vec::new();
                if collect_overrides(&doc, "", &mut hidden).is_err() {
                    return Ok(false);
                }
                (doc, access, hidden)
            }
            None => {
                let Some((doc, owner, hidden)) = stored(change, note.document) else {
                    return Ok(false);
                };
                let access = self.access(&doc, owner).await;
                (doc, access, hidden)
            }
        };
        if !access.has(cap::READ) {
            return Ok(false);
        }
        let Some(field) = &note.field else {
            return Ok(true);
        };
        let field = positional(&doc, field);
        Ok(!hidden
            .iter()
            .any(|(path, tier)| !access.can_see(tier) && paths_overlap(&field, path)))
    }
}

/// A document that is gone, as `change` stored it: its rights, its owner and what it hid. `None`
/// when the change did not touch it.
fn stored(change: &StoredCommand, id: Uuid) -> Option<Stored> {
    let ops = change.command.ops.iter().zip(&change.snapshot.per_op);
    for (op, kept) in ops.rev() {
        match op {
            Operation::Create { doc } | Operation::Delete { doc } if doc.id == id => {
                let mut hidden = Vec::new();
                collect_overrides(doc, "", &mut hidden).ok()?;
                let owner = kept.as_ref().and_then(|kept| kept.owner_at_commit);
                return Some((doc.clone(), owner, hidden));
            }
            Operation::Update { doc_id, .. } | Operation::Move { doc_id, .. } if *doc_id == id => {
                let kept = kept.as_ref()?;
                let doc = Document {
                    id,
                    scope: Scope::World {
                        world_id: change.command.world_id,
                    },
                    doc_type: kept.doc_type.clone(),
                    schema_version: 0,
                    name: None,
                    source: None,
                    base: None,
                    owner: kept.owner_at_commit,
                    permissions: kept.permissions_at_commit.clone()?,
                    embedded: Default::default(),
                    parent_id: None,
                    engine: None,
                    system: serde_json::Value::Null,
                    created_at: 0,
                    updated_at: 0,
                };
                return Some((doc, kept.owner_at_commit, kept.overrides_at_commit.clone()));
            }
            _ => {}
        }
    }
    None
}

/// `field`, in which an embedded document is named by its id, with its position in `doc` instead.
/// Where the document is not there, the pointer ends at its collection, so that anything hidden in
/// the collection counts for it.
fn positional(doc: &Document, field: &str) -> String {
    let Ok(parts) = pointer_tokens(field) else {
        return field.to_string();
    };
    let mut pointer = String::new();
    let mut at = doc;
    let mut rest = parts.as_slice();
    while let [band, collection, child, tail @ ..] = rest {
        if band != "embedded" {
            break;
        }
        pointer.push_str("/embedded/");
        pointer.push_str(&escape_token(collection));
        let children = at.embedded.get(collection).map(Vec::as_slice);
        let found = children.unwrap_or_default().iter().enumerate();
        let Some((position, inner)) = found
            .into_iter()
            .find(|(_, inner)| inner.id.to_string() == *child)
        else {
            return pointer;
        };
        pointer.push_str(&format!("/{position}"));
        at = inner;
        rest = tail;
    }
    for part in rest {
        pointer.push('/');
        pointer.push_str(&escape_token(part));
    }
    pointer
}

/// The documents that `command` changed or made, each once.
fn written_ids(command: &Command) -> Vec<Uuid> {
    let mut seen = HashSet::new();
    command
        .ops
        .iter()
        .filter_map(|op| match op {
            Operation::Create { doc } => Some(doc.id),
            Operation::Update { doc_id, .. } | Operation::Move { doc_id, .. } => Some(*doc_id),
            Operation::Delete { .. } => None,
        })
        .filter(|id| seen.insert(*id))
        .collect()
}

impl Room {
    /// The warnings to send the person: those of `notes` about something they may read, then one
    /// `LinkGone` for each link of a written document that they cannot open. A link to something
    /// hidden reads the same as a link to something deleted.
    pub(super) async fn warnings(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        change: &StoredCommand,
        written: Option<&Command>,
        notes: Vec<UndoWarning>,
    ) -> Result<Vec<UndoWarning>, DataError> {
        let mut reader = Reader {
            room: self,
            repo,
            ctx,
            grants: repo.world_cap_defaults(self.world_id).await?,
            all: None,
        };
        let mut told = Vec::new();
        for note in notes {
            if reader.may_read(&note, change).await? {
                told.push(note);
            }
        }
        for id in written.map(written_ids).unwrap_or_default() {
            let Some(doc) = repo.get_document(id).await? else {
                continue;
            };
            let Some(view) = reader.view(&doc).await else {
                continue;
            };
            for link in links_of(&view) {
                if !reader.opens(&view, link.to).await? {
                    told.push(UndoWarning {
                        kind: UndoWarningKind::LinkGone,
                        document: id,
                        doc_type: view.doc_type.clone(),
                        field: Some(link.field),
                    });
                }
            }
        }
        Ok(told)
    }
}
