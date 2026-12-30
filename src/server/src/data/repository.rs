//! This module defines `Repository`, the storage trait the HTTP and WebSocket layers use, and
//! the row types `LinkPreviewCacheRow` and `WorldMemberRow`.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two deny attributes below.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use async_trait::async_trait;
use futures_util::future::BoxFuture;
use uuid::Uuid;

use crate::data::asset::removal::AssetWrite;
use crate::data::command::{Command, FieldChange, Operation, UnsequencedCommand, WriteOrigin};
use crate::data::document::{
    CapabilityRequirement, ContractDeclaration, Document, SchemaDeclaration, World,
    WorldCapDefaults, WorldRole,
};
use crate::data::membership::PermissionContext;
use crate::data::snapshot::{StoredCommand, WriteTag};
use crate::data::undo_record::MovedFiles;
use crate::data::DataError;

/// A change to a world for `Repository::apply_intent_write`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::command::{Operation, WriteOrigin};
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::repository::IntentWrite;
///
/// fn plain<'a>(
///     ctx: &'a PermissionContext,
///     world_id: uuid::Uuid,
///     ops: Vec<Operation>,
/// ) -> IntentWrite<'a> {
///     IntentWrite {
///         ctx,
///         world_id,
///         ops,
///         ts: 0,
///         origin: WriteOrigin::Client,
///         tag: Default::default(),
///         assets: None,
///         before_commit: None,
///     }
/// }
/// ```
pub struct IntentWrite<'a> {
    /// Who makes the change.
    pub ctx: &'a PermissionContext,
    /// The world it is for.
    pub world_id: Uuid,
    /// What it does.
    pub ops: Vec<Operation>,
    /// When it is made, in milliseconds since the Unix epoch.
    pub ts: i64,
    /// Which path it comes from.
    pub origin: WriteOrigin,
    /// How it is stored (`Repository::apply_correlated_intent`).
    pub tag: WriteTag,
    /// The assets the change deletes and brings back, which only a GM may do.
    pub assets: Option<AssetWrite<'a>>,
    /// What must succeed for the change to be kept. The store holds its one writing connection
    /// while the step runs, so a step that writes to the store, or reads through that connection,
    /// waits for ever.
    pub before_commit: Option<BoxFuture<'a, Result<(), DataError>>>,
}

/// One row from the persisted `link_preview_cache` table
/// (`Repository::get_link_preview_cache`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::repository::LinkPreviewCacheRow;
///
/// let row = LinkPreviewCacheRow {
///     title: Some("MOCK_TITLE".into()),
///     description: None,
///     image_asset_id: None,
///     fetched_at_ms: 0,
/// };
/// assert_eq!(row.title.as_deref(), Some("MOCK_TITLE"));
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkPreviewCacheRow {
    /// Server-extracted title, or `None` for a cached negative-outcome row
    /// (both `title` and `description` `None` together).
    pub title: Option<String>,
    /// Server-extracted description, or `None` for a cached negative-outcome row.
    pub description: Option<String>,
    /// The asset-ified `og:image`/oEmbed-thumbnail, once the post-publish
    /// background pipeline resolves one for this URL.
    pub image_asset_id: Option<Uuid>,
    /// When this row was last (re-)fetched, Unix epoch milliseconds.
    pub fetched_at_ms: i64,
}

/// One row of `Repository::list_members`: the repository-layer projection the roster route's
/// wire shape is built from.
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::repository::WorldMemberRow;
///
/// let row = WorldMemberRow {
///     user: uuid::Uuid::nil(),
///     username: "MOCK_USER".into(),
///     role: WorldRole::Player,
///     colour: Some("#336699".into()),
///     pronouns: None,
///     has_avatar: false,
/// };
/// assert_eq!(row.colour.as_deref(), Some("#336699"));
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorldMemberRow {
    /// Member's user id.
    pub user: Uuid,
    /// Member's username.
    pub username: String,
    /// Member's world role.
    pub role: WorldRole,
    /// Account colour accent as `#rrggbb`, or `None` when unset.
    pub colour: Option<String>,
    /// Account pronouns, or `None` when unset.
    pub pronouns: Option<String>,
    /// Whether the account has an avatar. The bytes are fetched separately by the avatar route,
    /// never carried in a roster listing.
    pub has_avatar: bool,
}

/// A right to look up before a write whose origin skips the capability gates
/// (`Repository::check_rights`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::repository::RightToCheck;
///
/// let right = RightToCheck::Reparent(uuid::Uuid::nil());
/// assert!(matches!(right, RightToCheck::Reparent(_)));
/// ```
#[derive(Debug, Clone)]
pub enum RightToCheck {
    /// To create this document.
    Create(Document),
    /// To delete this document. It need not be there: a logged copy is judged as it is.
    Delete(Document),
    /// To make these changes to a stored document.
    Update {
        /// The document.
        doc: Uuid,
        /// The changes.
        changes: Vec<FieldChange>,
    },
    /// To give this stored document another parent.
    Reparent(Uuid),
}

/// One document as a backup holds it.
///
/// # Examples
///
/// ```
/// use shadowcat::data::repository::SavedDocument;
///
/// fn doc_type(saved: &SavedDocument) -> &str {
///     &saved.document.doc_type
/// }
/// ```
#[derive(Debug, Clone)]
pub struct SavedDocument {
    /// The document as stored.
    pub document: Document,
    /// Whether the scope named it, and not only a document above it.
    pub named: bool,
}

/// What a backup of one scope reads (`Repository::read_saved`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::repository::SavedDocuments;
///
/// let saved = SavedDocuments { documents: vec![], settings: Default::default() };
/// assert!(saved.documents.is_empty());
/// ```
#[derive(Debug, Clone)]
pub struct SavedDocuments {
    /// The documents of the scope and everything under them, oldest row first.
    pub documents: Vec<SavedDocument>,
    /// The world's settings rows by key; empty unless the scope is the settings.
    pub settings: std::collections::BTreeMap<String, String>,
}

/// Storage contract. `SqliteRepository` is the production implementation.
///
/// # Examples
///
/// ```
/// # #[tokio::main]
/// # async fn main() -> Result<(), shadowcat::data::DataError> {
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
///
/// // `SqliteRepository` is the production implementor.
/// let repo: Box<dyn Repository> = Box::new(SqliteRepository::connect("sqlite::memory:").await?);
/// assert!(repo.get_document(uuid::Uuid::nil()).await?.is_none());
/// # Ok(())
/// # }
/// ```
#[async_trait]
pub trait Repository: Send + Sync {
    /// Reads the documents of `scope` and everything under them, and for the settings also the
    /// world's settings rows, in one transaction.
    ///
    /// # Errors
    ///
    /// `DataError::NotFound` when a named document is not in the world.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::checkpoint::BackupScope;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let saved = repo.read_saved(uuid::Uuid::nil(), &BackupScope::World).await?;
    /// assert!(saved.documents.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn read_saved(
        &self,
        world: Uuid,
        scope: &crate::checkpoint::BackupScope,
    ) -> Result<SavedDocuments, DataError>;

    /// The documents that are there now and that one command of `ops` changes or deletes, those
    /// the server writes by itself among them.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.documents_changed_by(&[]).await?.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn documents_changed_by(&self, ops: &[Operation]) -> Result<Vec<Uuid>, DataError>;

    /// Allocate the next per-world seq, append the command to the log, and
    /// apply every operation to the document store — all in one transaction.
    /// This is the trusted substrate (undo/replay): unlike `apply_intent`,
    /// it runs no capability/schema/size checks. It DOES run the same
    /// `/engine` ingress gate as `apply_intent` on Create and Update
    /// (`validate_engine_tree`, re-deriving normalized `FieldChange` values
    /// for `/engine`(/*)) — normalize-then-store is data integrity, not
    /// authz, so it applies regardless of caller trust level. A malformed
    /// or absent engine body on an engine-defined `doc_type` is rejected
    /// with `DataError::BadEngine`. It does NOT run the wall-visibility rule
    /// (`wall_default_role`): only `apply_intent` realigns a wall's `permissions.default`
    /// to its scene's `wallsVisible` flag and its own door state, so a wall written here
    /// keeps the permissions the command carries. Returns the commit-time redaction snapshot
    /// alongside the command — see StoredCommand.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::command::{Operation, UnsequencedCommand};
    /// use shadowcat::data::document::{Document, PermissionSet, Scope};
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let author = repo.create_user("mock_author", None, ServerRole::User, 0).await?;
    /// let world = repo.create_world_owned("MOCK_WORLD", author, 0).await?;
    /// let doc = Document {
    ///     id: uuid::Uuid::new_v4(),
    ///     scope: Scope::World { world_id: world.id },
    ///     doc_type: "item".into(),
    ///     schema_version: 1,
    ///     name: Some("MOCK_ITEM".into()),
    ///     source: None,
    ///     base: None,
    ///     owner: Some(author),
    ///     permissions: PermissionSet::default(),
    ///     embedded: Default::default(),
    ///     parent_id: None,
    ///     engine: None,
    ///     system: serde_json::json!({}),
    ///     created_at: 0,
    ///     updated_at: 0,
    /// };
    /// let cmd = UnsequencedCommand {
    ///     world_id: world.id,
    ///     author,
    ///     ts: 0,
    ///     ops: vec![Operation::Create { doc }],
    /// };
    /// let stored = repo.apply_command(cmd).await?;
    /// assert_eq!(stored.command.ops.len(), 1);
    /// # Ok(())
    /// # }
    /// ```
    async fn apply_command(
        &self,
        cmd: UnsequencedCommand,
    ) -> Result<crate::data::snapshot::StoredCommand, DataError>;

    /// Authorize (per `ctx`), structurally validate, and check per-op
    /// pre-images, then sequence + apply + log — all in one transaction.
    /// Field-level optimistic concurrency: an `Update` whose `FieldChange.old`
    /// does not match the current stored value yields `Conflict`. A failure in
    /// the validation pass consumes no seq (the transaction rolls back whole).
    /// `origin` gates the message-Update exemption: a stored `message` doc's
    /// `Update` is blanket-rejected for `WriteOrigin::Client` regardless of the
    /// requester's own `DocRole`; only `WriteOrigin::ServerMessageRevision` —
    /// set exclusively by the server edit/delete handlers — re-opens it, and
    /// only for that call's sanitized authoritative revision.
    /// Returns the commit-time redaction snapshot alongside the command — see StoredCommand.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::command::{Operation, WriteOrigin};
    /// use shadowcat::data::document::{Document, PermissionSet, Scope, WorldRole};
    /// use shadowcat::data::membership::PermissionContext;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let gm = repo.create_user("mock_gm", None, ServerRole::User, 0).await?;
    /// let world = repo.create_world_owned("MOCK_WORLD", gm, 0).await?;
    /// let doc = Document {
    ///     id: uuid::Uuid::new_v4(),
    ///     scope: Scope::World { world_id: world.id },
    ///     doc_type: "item".into(),
    ///     schema_version: 1,
    ///     name: Some("MOCK_ITEM".into()),
    ///     source: None,
    ///     base: None,
    ///     owner: Some(gm),
    ///     permissions: PermissionSet::default(),
    ///     embedded: Default::default(),
    ///     parent_id: None,
    ///     engine: None,
    ///     system: serde_json::json!({}),
    ///     created_at: 0,
    ///     updated_at: 0,
    /// };
    /// let ctx = PermissionContext { user_id: gm, world_role: WorldRole::Gm };
    /// let stored = repo
    ///     .apply_intent(&ctx, world.id, vec![Operation::Create { doc }], 0, WriteOrigin::Client)
    ///     .await?;
    /// assert_eq!(stored.command.seq, 1);
    /// # Ok(())
    /// # }
    /// ```
    async fn apply_intent(
        &self,
        ctx: &crate::data::membership::PermissionContext,
        world_id: Uuid,
        ops: Vec<crate::data::command::Operation>,
        ts: i64,
        origin: crate::data::command::WriteOrigin,
    ) -> Result<crate::data::snapshot::StoredCommand, DataError> {
        let tag = Default::default();
        let applied = self.apply_correlated_intent(ctx, world_id, ops, ts, origin, tag);
        Ok(applied.await?.stored)
    }

    /// `apply_intent` done as `tag` says. The client intent id that caused the write goes on the
    /// returned `StoredCommand` (and in the event log row), so the author's own event frame can
    /// echo it. A preview runs every check and returns the change it would store, with the number it
    /// would have had, and leaves the database as it was. Every other behavior is
    /// `apply_intent`'s; implementors implement this method and inherit `apply_intent`.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::command::{Operation, WriteOrigin};
    /// use shadowcat::data::document::{Document, PermissionSet, Scope, WorldRole};
    /// use shadowcat::data::membership::PermissionContext;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::snapshot::WriteTag;
    /// use shadowcat::data::sqlite::SqliteRepository;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let gm = repo.create_user("mock_gm", None, ServerRole::User, 0).await?;
    /// let world = repo.create_world_owned("MOCK_WORLD", gm, 0).await?;
    /// let doc = Document {
    ///     id: uuid::Uuid::new_v4(),
    ///     scope: Scope::World { world_id: world.id },
    ///     doc_type: "item".into(),
    ///     schema_version: 1,
    ///     name: Some("MOCK_ITEM".into()),
    ///     source: None,
    ///     base: None,
    ///     owner: Some(gm),
    ///     permissions: PermissionSet::default(),
    ///     embedded: Default::default(),
    ///     parent_id: None,
    ///     engine: None,
    ///     system: serde_json::json!({}),
    ///     created_at: 0,
    ///     updated_at: 0,
    /// };
    /// let ctx = PermissionContext { user_id: gm, world_role: WorldRole::Gm };
    /// let intent = uuid::Uuid::new_v4();
    /// let applied = repo
    ///     .apply_correlated_intent(
    ///         &ctx,
    ///         world.id,
    ///         vec![Operation::Create { doc }],
    ///         0,
    ///         WriteOrigin::Client,
    ///         WriteTag { intent_id: Some(intent), ..Default::default() },
    ///     )
    ///     .await?;
    /// assert_eq!(applied.stored.intent_id, Some(intent));
    /// # Ok(())
    /// # }
    /// ```
    async fn apply_correlated_intent(
        &self,
        ctx: &crate::data::membership::PermissionContext,
        world_id: Uuid,
        ops: Vec<crate::data::command::Operation>,
        ts: i64,
        origin: crate::data::command::WriteOrigin,
        tag: crate::data::snapshot::WriteTag,
    ) -> Result<crate::data::snapshot::Applied, DataError>;

    /// `apply_correlated_intent` with a step that runs last: when every check has passed and the
    /// change is about to be kept. A step that fails takes the whole change back, and the step of a
    /// refused change or of a preview never runs. This default is for a store that cannot hold a
    /// change open: it runs the step first.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::membership::PermissionContext;
    /// use shadowcat::data::command::{Operation, WriteOrigin};
    /// use shadowcat::data::repository::{IntentWrite, Repository};
    /// use shadowcat::data::DataError;
    ///
    /// async fn refuse_at_the_end(
    ///     repo: &dyn Repository,
    ///     ctx: &PermissionContext,
    ///     world_id: uuid::Uuid,
    ///     ops: Vec<Operation>,
    /// ) {
    ///     let write = IntentWrite {
    ///         ctx,
    ///         world_id,
    ///         ops,
    ///         ts: 0,
    ///         origin: WriteOrigin::Client,
    ///         tag: Default::default(),
    ///         assets: None,
    ///         before_commit: Some(Box::pin(async { Err(DataError::NoBackup) })),
    ///     };
    ///     assert!(repo.apply_intent_write(write).await.is_err());
    /// }
    /// ```
    async fn apply_intent_write(
        &self,
        write: IntentWrite<'_>,
    ) -> Result<crate::data::snapshot::Applied, DataError> {
        if write.assets.is_some() {
            return Err(DataError::OpFailed("this store keeps no assets".into()));
        }
        if let Some(step) = write.before_commit {
            step.await?;
        }
        self.apply_correlated_intent(
            write.ctx,
            write.world_id,
            write.ops,
            write.ts,
            write.origin,
            write.tag,
        )
        .await
    }

    /// Fetch one document by id, or `None` if it does not exist. Unredacted —
    /// callers gate egress via `resolve_access` + `filter_properties`.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.get_document(uuid::Uuid::nil()).await?.is_none());
    /// # Ok(())
    /// # }
    /// ```
    async fn get_document(&self, id: Uuid) -> Result<Option<Document>, DataError>;

    /// A document by id together with its `documents.created_seq` generation marker, or `None`
    /// if it does not exist. One round trip, not two: this is the redaction hot path's own read
    /// (`permission::load_current_docs`, called once per recipient per event), where a second
    /// separate `created_seq` query would double an already-hot per-recipient cost. Unredacted,
    /// like `get_document` — callers gate egress themselves.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.get_document_with_created_seq(uuid::Uuid::nil()).await?.is_none());
    /// # Ok(())
    /// # }
    /// ```
    async fn get_document_with_created_seq(
        &self,
        id: Uuid,
    ) -> Result<Option<(Document, i64)>, DataError>;

    /// Resolve `doc`'s effective owner against LIVE actor state — the same
    /// `permission::effective_owner` rule the write path enforces, joining the
    /// linked actor with one pool read when `doc` is a linked token. For egress
    /// read routes and search; the ws broadcast hot path joins through the room's
    /// in-memory actor table instead (zero pool reads per recipient).
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::document::{Document, PermissionSet, Scope};
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let owner = uuid::Uuid::new_v4();
    /// let doc = Document {
    ///     id: uuid::Uuid::new_v4(),
    ///     scope: Scope::World { world_id: uuid::Uuid::nil() },
    ///     doc_type: "item".into(),
    ///     schema_version: 1,
    ///     name: None,
    ///     source: None,
    ///     base: None,
    ///     owner: Some(owner),
    ///     permissions: PermissionSet::default(),
    ///     embedded: Default::default(),
    ///     parent_id: None,
    ///     engine: None,
    ///     system: serde_json::json!({}),
    ///     created_at: 0,
    ///     updated_at: 0,
    /// };
    /// // "item" is not the linked-token doc_type, so ownership is just `doc.owner`.
    /// assert_eq!(repo.effective_owner_of(&doc).await?, Some(owner));
    /// # Ok(())
    /// # }
    /// ```
    async fn effective_owner_of(&self, doc: &Document) -> Result<Option<Uuid>, DataError>;

    /// All documents of one `doc_type` in `world_id` (unredacted; egress-gated
    /// by callers).
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let actors = repo.query_documents(uuid::Uuid::nil(), "actor").await?;
    /// assert!(actors.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn query_documents(
        &self,
        world_id: Uuid,
        doc_type: &str,
    ) -> Result<Vec<Document>, DataError>;

    /// All documents in `world` whose `doc_type` is any of `doc_types`, in one
    /// query. Equivalent to unioning `query_documents` per type, but halves DB
    /// round-trips when a caller needs several independent doc_type singletons
    /// at once (e.g. room cold-hydration's four config/actor doc_types).
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let docs = repo.query_documents_by_types(uuid::Uuid::nil(), &["actor", "scene"]).await?;
    /// assert!(docs.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn query_documents_by_types(
        &self,
        world_id: Uuid,
        doc_types: &[&str],
    ) -> Result<Vec<Document>, DataError>;

    /// Every document in `world`, regardless of `doc_type`. Used by the current-state
    /// snapshot endpoint (`http::routes::world_snapshot`) — unlike `query_documents`/
    /// `query_documents_by_types`, which require the caller to already know which
    /// type(s) it wants, a snapshot needs every document a recipient might have
    /// access to, including arbitrary community-module-defined `system`-band doc_types
    /// this server has no fixed enum of.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let docs = repo.query_all_documents(uuid::Uuid::nil()).await?;
    /// assert!(docs.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn query_all_documents(&self, world_id: Uuid) -> Result<Vec<Document>, DataError>;

    /// All documents whose `parent_id` equals `parent` (a scene's direct
    /// children). Ordered by id for determinism.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let children = repo.query_children(uuid::Uuid::nil()).await?;
    /// assert!(children.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn query_children(&self, parent: Uuid) -> Result<Vec<Document>, DataError>;

    /// All scene-entity documents in `world` — scenes plus anything with a
    /// parent. Mirrors `scene::is_scene_entity` so initial ECS hydration and the
    /// live `apply_op` path share one definition of "scene entity".
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let entities = repo.query_scene_entities(uuid::Uuid::nil()).await?;
    /// assert!(entities.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn query_scene_entities(&self, world: Uuid) -> Result<Vec<Document>, DataError>;

    /// All instances OF A WORLD TEMPLATE in one world: documents in `world_id`
    /// whose `source` names `template_id` with no compendium pack. The
    /// `ClientMsg::MergePush` audience query — same-world and pack-less by design
    /// (compendium/cross-world push is out of scope), so a template id that
    /// resolves here is one the caller's world genuinely stamped from. Ordered by
    /// id for determinism.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let instances = repo.instances_of(uuid::Uuid::nil(), uuid::Uuid::nil()).await?;
    /// assert!(instances.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn instances_of(
        &self,
        world_id: Uuid,
        template_id: Uuid,
    ) -> Result<Vec<Document>, DataError>;

    /// The world's committed commands with sequence strictly greater than
    /// `seq`, in order — the reconnect/resync replay source.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let replay = repo.events_since(uuid::Uuid::nil(), 0).await?;
    /// assert!(replay.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    /// Each row's StoredCommand back-compat-parses a bare-Command row (no `command`/`snapshot`
    /// keys) via StoredCommand::from_stored_json, carrying an all-None snapshot.
    async fn events_since(
        &self,
        world_id: Uuid,
        seq: i64,
    ) -> Result<Vec<crate::data::snapshot::StoredCommand>, DataError>;

    /// Fetch a world row by id, or `None` if it does not exist.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.get_world(uuid::Uuid::nil()).await?.is_none());
    /// # Ok(())
    /// # }
    /// ```
    async fn get_world(&self, id: Uuid) -> Result<Option<World>, DataError>;

    /// A user's role within `world`, or `None` if they are not a member.
    /// Lets a `dyn Repository` caller (e.g. `chat::handle_send_message`)
    /// validate candidate uuids — a whisper's recipients — actually belong to
    /// the world before trusting them.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.member_role(uuid::Uuid::nil(), uuid::Uuid::nil()).await?.is_none());
    /// # Ok(())
    /// # }
    /// ```
    async fn member_role(&self, world: Uuid, user: Uuid) -> Result<Option<WorldRole>, DataError>;

    /// The UUID of a member of `world` whose username matches exactly, or
    /// `None`. Used to resolve a `/w @name` whisper target server-side.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let found = repo.member_id_by_username(uuid::Uuid::nil(), "no-such-member").await?;
    /// assert!(found.is_none());
    /// # Ok(())
    /// # }
    /// ```
    async fn member_id_by_username(
        &self,
        world: Uuid,
        username: &str,
    ) -> Result<Option<Uuid>, DataError>;

    /// The author of the most recent live whisper in `world` that lists `user` among its
    /// recipients and was written by someone else, or `None`. Resolves a `/reply` target
    /// server-side. Recency is `created_at`, ties broken by the document's `seq`; a
    /// soft-deleted message and a whisper the user wrote themselves are skipped.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let found = repo.last_whisper_to(uuid::Uuid::nil(), uuid::Uuid::nil()).await?;
    /// assert!(found.is_none());
    /// # Ok(())
    /// # }
    /// ```
    async fn last_whisper_to(&self, world: Uuid, user: Uuid) -> Result<Option<Uuid>, DataError>;

    /// The first asset in `world` whose `original_name` case-insensitively equals `name`, or
    /// `None`. Ties (two assets sharing a name) resolve to the earliest-created — an
    /// under-specified but stable pick; asset names are not enforced unique.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let found = repo.asset_id_by_name(uuid::Uuid::nil(), "no-such-asset").await?;
    /// assert!(found.is_none());
    /// # Ok(())
    /// # }
    /// ```
    async fn asset_id_by_name(&self, world: Uuid, name: &str) -> Result<Option<Uuid>, DataError>;

    /// A world's default capability grants (additive over the per-document
    /// `DocRole` floor). Empty when unset.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let defaults = repo.world_cap_defaults(uuid::Uuid::nil()).await?;
    /// assert!(defaults.all.by_role.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn world_cap_defaults(&self, world: Uuid) -> Result<WorldCapDefaults, DataError>;

    /// A world's declarative capability requirements (additive over the
    /// structural base capability for each field path). Empty when unset.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let reqs = repo.world_cap_requirements(uuid::Uuid::nil()).await?;
    /// assert!(reqs.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn world_cap_requirements(
        &self,
        world: Uuid,
    ) -> Result<Vec<CapabilityRequirement>, DataError>;

    /// A world's UI contract declarations (GM-published). Empty when unset.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let decls = repo.world_contract_declarations(uuid::Uuid::nil()).await?;
    /// assert!(decls.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn world_contract_declarations(
        &self,
        world: Uuid,
    ) -> Result<Vec<ContractDeclaration>, DataError>;

    /// A world's declarative structural schema declarations (GM-committed on
    /// module enable). Empty when unset.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let decls = repo.world_schema_declarations(uuid::Uuid::nil()).await?;
    /// assert!(decls.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn world_schema_declarations(
        &self,
        world: Uuid,
    ) -> Result<Vec<SchemaDeclaration>, DataError>;

    /// A world's enabled installed-module entries (GM-set), id + per-world
    /// `validators_enabled` flag. Empty when unset. A stored legacy bare-string-array
    /// setting reads back as every id with `validators_enabled: false`
    /// (`WorldModuleEntry::parse_legacy_tolerant`).
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let entries = repo.world_enabled_modules(uuid::Uuid::nil()).await?;
    /// assert!(entries.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn world_enabled_modules(
        &self,
        world: Uuid,
    ) -> Result<Vec<crate::modules::WorldModuleEntry>, DataError>;

    /// Replace a world's enabled installed-module set (GM/admin-authorized by the caller — this
    /// trait method itself performs no authorization). Stored as JSON in `settings`, beside
    /// `world_cap_requirements`/`world_contract_declarations` — enable/disable never mutates
    /// either of those.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::modules::WorldModuleEntry;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let world = repo.create_world("MOCK_WORLD", 0).await?;
    /// let entries = vec![WorldModuleEntry {
    ///     id: "mock-module".into(),
    ///     validators_enabled: false,
    /// }];
    /// repo.set_world_enabled_modules(world.id, &entries).await?;
    /// assert_eq!(repo.world_enabled_modules(world.id).await?, entries);
    /// # Ok(())
    /// # }
    /// ```
    async fn set_world_enabled_modules(
        &self,
        world: Uuid,
        entries: &[crate::modules::WorldModuleEntry],
    ) -> Result<(), DataError>;

    /// A world's member list as `WorldMemberRow`s, ordered by username
    /// (case-insensitive) — the membership read `world_seed::seed_author` and the
    /// member-listing route share.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let members = repo.list_members(uuid::Uuid::nil()).await?;
    /// assert!(members.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn list_members(&self, world: Uuid) -> Result<Vec<WorldMemberRow>, DataError>;

    /// Resets `module`'s consecutive sandbox-validator fault counter for `world` to zero —
    /// called by `Room::disable_faulting_validator_locked` once it finishes disabling a
    /// persistently faulting module, so a future re-enable starts the streak at zero. A cheap,
    /// synchronous, in-memory operation: a repository never wired to a `modules_dir` has no
    /// counter to reset, so this is a no-op for it.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// repo.reset_validator_fault_streak(uuid::Uuid::nil(), "mock-module").await;
    /// # Ok(())
    /// # }
    /// ```
    async fn reset_validator_fault_streak(&self, world: Uuid, module: &str);

    /// Full-text search over a world's documents, ranked by relevance and
    /// filtered to what `ctx` may read. `doc_types` narrows the ranked
    /// candidates to the listed doc_types (empty = every type); a list over
    /// `data::search::MAX_SEARCH_DOC_TYPES` entries is refused. Returns up to
    /// `limit` readable hits.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::document::WorldRole;
    /// use shadowcat::data::membership::PermissionContext;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let ctx = PermissionContext { user_id: uuid::Uuid::nil(), world_role: WorldRole::Gm };
    /// let hits = repo.search(&ctx, uuid::Uuid::nil(), "dragon", 10, &[]).await?;
    /// assert!(hits.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn search(
        &self,
        ctx: &crate::data::membership::PermissionContext,
        world_id: Uuid,
        query: &str,
        limit: u32,
        doc_types: &[String],
    ) -> Result<Vec<crate::data::search::SearchHit>, DataError>;

    /// The player's serialized explored-cell blob for a scene's LEVEL, or `None` when
    /// unexplored.
    /// Per-(scene, level, user) secret memory — never broadcast; used by the movement gate's
    /// `Revealed` mode to union the explored set with the live visibility mask. `level` is the
    /// level id (`""` = ground/a level-less scene) `scene::elevation::level_of` resolves.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.get_explored(uuid::Uuid::nil(), "", uuid::Uuid::nil()).await?.is_none());
    /// # Ok(())
    /// # }
    /// ```
    async fn get_explored(
        &self,
        scene: Uuid,
        level: &str,
        user: Uuid,
    ) -> Result<Option<Vec<u8>>, DataError>;

    /// A persisted `link_preview_cache` row for `url` in `world_id`, or `None` if absent. Rows
    /// are world-scoped: a row of another world is never returned. The DB-backed tier BEHIND
    /// `chat::LinkPreviewCache`'s in-memory fast path, consulted on an in-memory miss so a
    /// cold-started process can reuse a still-fresh row rather than re-fetching every URL seen
    /// since the process last started (see `chat::link_preview::cached_or_fetch`).
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let world = repo.create_world("w", 0).await?;
    /// let other = repo.create_world("other", 0).await?;
    /// repo.upsert_link_preview_cache(world.id, "https://example.com", Some("MOCK_TITLE"), None, 0)
    ///     .await?;
    /// assert!(repo.get_link_preview_cache(world.id, "https://example.com").await?.is_some());
    /// assert!(repo.get_link_preview_cache(other.id, "https://example.com").await?.is_none());
    /// # Ok(())
    /// # }
    /// ```
    async fn get_link_preview_cache(
        &self,
        world_id: Uuid,
        url: &str,
    ) -> Result<Option<LinkPreviewCacheRow>, DataError>;

    /// Upserts `title`/`description`/`fetched_at` for `url` in `world_id`. Leaves any existing
    /// `image_asset_id` untouched on conflict — an already asset-ified image (set by
    /// `set_link_preview_cache_image`) must survive a later title/description refresh of the same
    /// URL.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let world = repo.create_world("w", 0).await?;
    /// repo.upsert_link_preview_cache(
    ///     world.id,
    ///     "https://example.com",
    ///     Some("MOCK_TITLE"),
    ///     None,
    ///     0,
    /// ).await?;
    /// let row = repo.get_link_preview_cache(world.id, "https://example.com").await?.unwrap();
    /// assert_eq!(row.title.as_deref(), Some("MOCK_TITLE"));
    /// # Ok(())
    /// # }
    /// ```
    async fn upsert_link_preview_cache(
        &self,
        world_id: Uuid,
        url: &str,
        title: Option<&str>,
        description: Option<&str>,
        fetched_at_ms: i64,
    ) -> Result<(), DataError>;

    /// Inserts a `url` row in `world_id` only when none exists; an existing row is left exactly
    /// as it is, including its `title`, `description`, `fetched_at` and `image_asset_id`.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let world = repo.create_world("w", 0).await?;
    /// let url = "https://example.com";
    /// repo.upsert_link_preview_cache(world.id, url, Some("MOCK_TITLE"), None, 7).await?;
    /// repo.insert_link_preview_cache_if_absent(world.id, url, None, None, 9).await?;
    /// let row = repo.get_link_preview_cache(world.id, url).await?.unwrap();
    /// assert_eq!(row.title.as_deref(), Some("MOCK_TITLE"));
    /// assert_eq!(row.fetched_at_ms, 7);
    /// # Ok(())
    /// # }
    /// ```
    async fn insert_link_preview_cache_if_absent(
        &self,
        world_id: Uuid,
        url: &str,
        title: Option<&str>,
        description: Option<&str>,
        fetched_at_ms: i64,
    ) -> Result<(), DataError>;

    /// Sets `image_asset_id` on the `url` row of `world_id`. It does nothing when the row is
    /// absent, when the row already holds an id (concurrent writers leave the first id in place),
    /// or when the asset does not exist in `world_id`.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::asset::{Asset, AssetMeta};
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let world = repo.create_world("w", 0).await?;
    /// let asset = uuid::Uuid::new_v4();
    /// let rival = uuid::Uuid::new_v4();
    /// for id in [asset, rival] {
    ///     repo.insert_asset(&Asset {
    ///         id,
    ///         world_id: world.id,
    ///         storage_key: format!("{}/{id}", world.id),
    ///         original_name: "preview.png".into(),
    ///         content_type: "image/webp".into(),
    ///         byte_size: 10,
    ///         created_by: None,
    ///         modified_at: 0,
    ///         version: 1,
    ///         folder_id: None,
    ///         tags: vec![],
    ///         derived_tags: vec![],
    ///         meta: AssetMeta::unprocessed("image/png", 10),
    ///     })
    ///     .await?;
    /// }
    /// let url = "https://example.com";
    /// repo.upsert_link_preview_cache(world.id, url, None, None, 0).await?;
    /// repo.set_link_preview_cache_image(world.id, url, asset).await?;
    /// repo.set_link_preview_cache_image(world.id, url, rival).await?;
    /// let row = repo.get_link_preview_cache(world.id, url).await?.unwrap();
    /// assert_eq!(row.image_asset_id, Some(asset));
    /// # Ok(())
    /// # }
    /// ```
    async fn set_link_preview_cache_image(
        &self,
        world_id: Uuid,
        url: &str,
        image_asset_id: Uuid,
    ) -> Result<(), DataError>;

    /// Fetch one asset row by id, or `None` if it does not exist. Unredacted:
    /// assets carry no per-recipient permission set of their own (mutation
    /// routes are GM-only; reads are member-visible with no finer-grained
    /// redaction), so a caller resolving a chat `[[asset:...]]` span must
    /// independently check `Asset.world_id` against the sending room's world.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.get_asset(uuid::Uuid::nil()).await?.is_none());
    /// # Ok(())
    /// # }
    /// ```
    async fn get_asset(&self, id: Uuid) -> Result<Option<crate::data::asset::Asset>, DataError>;

    /// The logged change with this number, or `None` when the world has none.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.stored_command(uuid::Uuid::nil(), 1).await?.is_none());
    /// # Ok(())
    /// # }
    /// ```
    async fn stored_command(
        &self,
        world: Uuid,
        seq: i64,
    ) -> Result<Option<StoredCommand>, DataError>;

    /// The changes of `author` after number `seq` that keep an undo record, oldest first: those the
    /// program with `key` made, or for `None` the person's own. It stops after as many first changes
    /// (neither a `UndoKind::Reversal` nor a `UndoKind::SpentFor`) as can be taken back.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let nil = uuid::Uuid::nil();
    /// assert!(repo.own_changes_after(nil, nil, None, 0).await?.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn own_changes_after(
        &self,
        world: Uuid,
        author: Uuid,
        key: Option<Uuid>,
        seq: i64,
    ) -> Result<Vec<StoredCommand>, DataError>;

    /// The changes of `own_changes_after`, newest first from the newest of all.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let nil = uuid::Uuid::nil();
    /// assert!(repo.newest_own_changes(nil, nil, None).await?.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn newest_own_changes(
        &self,
        world: Uuid,
        author: Uuid,
        key: Option<Uuid>,
    ) -> Result<Vec<StoredCommand>, DataError>;

    /// The changes after number `after`, by anyone, that change, move, delete or make one of
    /// `documents`, or put a document into one of them; oldest first.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let nil = uuid::Uuid::nil();
    /// assert!(repo.changes_touching(nil, 0, &[nil]).await?.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn changes_touching(
        &self,
        world: Uuid,
        after: i64,
        documents: &[Uuid],
    ) -> Result<Vec<Command>, DataError>;

    /// Whether a file lies in this asset folder itself.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(!repo.folder_has_files(uuid::Uuid::nil()).await?);
    /// # Ok(())
    /// # }
    /// ```
    async fn folder_has_files(&self, folder: Uuid) -> Result<bool, DataError>;

    /// Puts files back into the folders they left when those were deleted. A file goes back only
    /// from where the deletion had put it, so one that was moved since stays. `moved` is in the
    /// order of the deletion, and every folder it names is there again. Returns the files that went
    /// back, as they are now.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.return_files(uuid::Uuid::nil(), &[]).await?.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    async fn return_files(
        &self,
        world: Uuid,
        moved: &[MovedFiles],
    ) -> Result<Vec<crate::data::asset::Asset>, DataError>;

    /// Whether `ctx` has every one of these rights in `world` now, judged by the functions that
    /// judge a sent change.
    ///
    /// # Errors
    ///
    /// `DataError::Forbidden` for the first right that is missing; `DataError::NotFound` when a
    /// document that is to be changed is not there.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::document::WorldRole;
    /// use shadowcat::data::membership::PermissionContext;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let nil = uuid::Uuid::nil();
    /// let ctx = PermissionContext { user_id: nil, world_role: WorldRole::Player };
    /// repo.check_rights(&ctx, nil, &[]).await?; // nothing is wanted
    /// # Ok(())
    /// # }
    /// ```
    async fn check_rights(
        &self,
        ctx: &PermissionContext,
        world: Uuid,
        wanted: &[RightToCheck],
    ) -> Result<(), DataError>;
}
