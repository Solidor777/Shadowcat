//! This module is the chat domain: the server-authoritative message model and ingest.
//!
//! Messages are ordinary sequenced `Document`s with a typed, ingress-validated `engine` body (this
//! module's `MessageEngine`); `system` is an opaque, module-owned payload a `SendMessage` may carry
//! (`{}` when absent). The server alone authors and revises them; a client never builds or mutates
//! one directly.
//!
//! `handle_send_message` Creates a `message` doc. `handle_edit_message`, `handle_delete_message`
//! (a soft tombstone), `handle_recalc_roll`, `handle_revise_audience` and the post-publish
//! enrichment each Update one.
//! Three guards reject a client's attempt to author or mutate a message doc. The ingress guard
//! (`ops_target_message`) rejects a client-authored `message` Create or Delete op at the WS/HTTP
//! boundary. `apply_intent`'s `Update` branch (`authorize_update_access`) and its `Move` branch
//! each reject an op targeting a stored `message` doc unless its origin is
//! `WriteOrigin::ServerMessageRevision`. Updates and Moves carry no `doc_type`, so
//! `ops_target_message` cannot classify them; those two branches classify against the
//! authoritative stored document instead.
//!
//! `is_baseline_message` in `authorize_create_intent` is an exemption, not a guard: it admits a
//! Player's Create of a message doc without the world's create capability when the doc's owner
//! is the authenticated user. That exemption is sound because the ingress guard keeps a
//! client-authored message Create from reaching `apply_intent`.
//!
//! `WriteOrigin::ServerMessageRevision` is a marker no wire frame can set. It has five producers:
//! `handle_edit_message` and `handle_delete_message`, each after its own owner-or-GM check;
//! `handle_recalc_roll` and `handle_revise_audience`, each after its own GM-only check (never
//! owner-or-GM; see `RecalcRollError::Forbidden`); and the post-publish enrichment republish
//! (`chat::post_publish::run_pending_enrichments`), after its own tombstone/OCC checks. The origin
//! is granted a scoped `Access` (`READ`+`WRITE_FIELDS` only), plus an exact-path admission in
//! `data::sqlite::apply_intent` for four `/permissions` paths on a message doc:
//! `/permissions/property_overrides` (`handle_recalc_roll`) and `/permissions/default`,
//! `/permissions/gm_role`, `/permissions/users` (`handle_revise_audience`). No other
//! `/permissions` subpath and no `/embedded` path is admitted.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

mod body;
mod commands;
pub mod fx;
mod host;
mod link_preview;
mod oembed;
mod post_publish;
mod preview_cache;
pub(crate) mod rolls;
mod sanitize;
mod search_text;
mod settings;
mod shortcodes;
pub use commands::{parse_command, AudienceIntent, ParsedCommand};
pub use link_preview::{
    build_client as build_link_preview_client, enrich as enrich_link_previews, fetch_preview,
    EnrichDeps, LinkPreview, LinkPreviewDeps, PreviewError, MAX_PREVIEWS_PER_MESSAGE,
};
pub use oembed::{
    match_provider as match_oembed_provider, OEmbedProvider, OEmbedResponse, OEmbedSegment,
};
pub use post_publish::{
    run_pending_enrichments, PendingEnrichment, PostPublishDeps, PreviewFetchLocks,
};
pub(crate) use preview_cache::sweep_expired_link_previews;
pub use preview_cache::{
    LinkPreviewCache, PreviewRateLimiter, MAX_CACHE_ENTRIES, NEGATIVE_TTL, POSITIVE_TTL,
    PREVIEW_FETCH_PER_MIN,
};
pub use sanitize::{sanitize, ImageSource, Sanitized};
pub use search_text::segments_search_text;
pub use settings::{
    channel_registered, resolve_content_policy, resolve_dice_context, ChatContentPolicy,
    CHAT_SETTINGS_DOC_TYPE, DICE_SETTINGS_DOC_TYPE, NOTE_CONTENT_POLICY,
};

pub(crate) use body::compose_static;

use crate::commands::call::note_difference;
use crate::data::command::{Command, FieldChange, Operation, WriteOrigin};
use crate::data::document::{DocRole, Document, PermissionSet, Scope, Visibility, WorldRole};
use crate::data::membership::PermissionContext;
use crate::data::repository::Repository;
use crate::data::DataError;
use crate::dice::rng::NoiseRng;
use crate::dice::{RawRoll, RecalcOp, RollOutcome, RollSpec};
use crate::ws::room::Room;
use crate::ws::PingRateLimiter;

/// Top-level doc_type for chat messages.
pub const MESSAGE_DOC_TYPE: &str = "message";

/// True if any op authors a `message` doc via the generic document path.
/// Clients must NOT author messages; the server's own handlers create them. The WS
/// `Intent` and HTTP write paths reject ops for which this is true, keeping
/// message ingest server-authoritative.
///
/// `Operation::Update` carries no `doc_type` (just `doc_id` + field changes),
/// so it cannot be classified here; every `Update` targeting a stored
/// `message` doc is instead rejected by `authorize_update_access` (reached from
/// `apply_intent`'s `Update` branch, which classifies against the authoritative
/// stored `doc_type`) unless its origin is `WriteOrigin::ServerMessageRevision`,
/// the origin of the server's own message revisions, which no client transport
/// can set.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::ops_target_message;
/// use shadowcat::data::command::Operation;
/// use shadowcat::data::document::Document;
///
/// let doc: Document = serde_json::from_value(serde_json::json!({
///     "id": "00000000-0000-0000-0000-000000000001",
///     "scope": { "kind": "world", "world_id": "00000000-0000-0000-0000-0000000000aa" },
///     "doc_type": "message",
///     "schema_version": 1,
///     "system": {},
///     "created_at": 0,
///     "updated_at": 0
/// })).unwrap();
///
/// assert!(ops_target_message(&[Operation::Create { doc: doc.clone() }]));
///
/// let item = Document { doc_type: "item".to_string(), ..doc };
/// assert!(!ops_target_message(&[Operation::Create { doc: item }]));
/// ```
pub fn ops_target_message(ops: &[Operation]) -> bool {
    ops.iter().any(|op| match op {
        Operation::Create { doc } | Operation::Delete { doc } => doc.doc_type == MESSAGE_DOC_TYPE,
        // Like Update: the op carries only an id, so a Move targeting a stored
        // `message` doc is classified (and rejected) in `apply_intent`'s Move
        // branch against the authoritative stored `doc_type`.
        Operation::Update { .. } | Operation::Move { .. } => false,
    })
}

/// Attribution of a message to an actor: a linked canonical `Actor` document,
/// or an instanced actor resolved through its token. Carried on the
/// `SendMessage` frame and stored in `MessageEngine`. No ID newtypes exist —
/// identifiers are bare `Uuid` (rendered `string` in TS).
///
/// # Examples
///
/// ```
/// use shadowcat::chat::ActorOwnerRef;
///
/// let owner = ActorOwnerRef::Actor { actor_id: uuid::Uuid::nil() };
/// let json = serde_json::to_value(&owner).unwrap();
/// assert_eq!(json["kind"], "actor");
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ActorOwnerRef {
    /// A canonical world-scoped actor document.
    Actor {
        /// The actor document id (world-pinned in `handle_send_message`).
        actor_id: Uuid,
    },
    /// An instanced actor addressed through its token.
    TokenInstance {
        /// The token document id the instanced actor lives on.
        token_id: Uuid,
    },
}

/// The intended readership of a message, beyond the ordinary world-readable
/// default. Carried on the `SendMessage` frame and stored verbatim in
/// `MessageEngine`; drives the document's `PermissionSet` in
/// `build_message_doc` (see that function for the exact mapping). `channel`
/// stays a purely client-chosen label — the server never validates it or
/// derives audience from it; a client module choosing to post into a "GM"
/// channel is what sets `Audience::GmOnly`, not the channel string itself.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::Audience;
///
/// let audience = Audience::Whisper { recipients: vec![uuid::Uuid::nil()] };
/// let json = serde_json::to_value(&audience).unwrap();
/// assert_eq!(json["kind"], "whisper");
/// assert_eq!(Audience::default(), Audience::Public);
/// ```
#[derive(
    Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema,
)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Audience {
    /// Every world member may read — the unrestricted shape.
    #[default]
    Public,
    /// Only `recipients` (plus the sender) may read. The GM reads it ONLY if
    /// their own uuid is among `recipients` — not automatically.
    Whisper {
        /// User ids allowed to read (sender implicitly included).
        recipients: Vec<Uuid>,
    },
    /// Only whoever currently holds `WorldRole::Gm` (plus the sender) may
    /// read — resolved dynamically, not a frozen roster at send time.
    GmOnly,
    /// Each roll in the message carries its formula and result only for the GM:
    /// `roll_property_overrides` registers them under the GM-only tier, so the roller sees a
    /// card saying a blind roll was made and nothing else. Who holds the message at all is
    /// the world's blind-roll settings (`BlindReaders`): the roller and the GM always;
    /// other players only when a player rolled and `blind_visible_to_players` is on, and
    /// the owner of a GM roll's actor when `blind_visible_to_actor_owner` is on. Valid only on a message that
    /// holds a roll (`SendMessageError::BlindNeedsRoll` otherwise). The sender stays `Owner`
    /// of the document and may delete it.
    Blind,
}

/// Client-facing mirror of `dice::RecalcOp`, carried on the `RecalcRoll` wire
/// frame. `dice` is a pure library with no ts-rs bindings by design (see
/// `dice`'s crate doc) -- this type exists solely so a `RecalcOp` can ride
/// `ClientMsg`, converted via `into_recalc_op` before it ever reaches
/// `dice::recalc::recalculate`.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::WireRecalcOp;
///
/// let op = WireRecalcOp::ReplaceDie { id: 0, natural: 6 };
/// let json = serde_json::to_value(&op).unwrap();
/// assert_eq!(json["kind"], "replace_die");
/// assert_eq!(json["natural"], 6);
/// ```
#[derive(Debug, Clone, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WireRecalcOp {
    /// Draw a fresh natural for each targeted die.
    RerollDice {
        /// Targeted die ids.
        ids: Vec<u32>,
    },
    /// Force a specific natural onto one die.
    ReplaceDie {
        /// The targeted die.
        id: u32,
        /// The natural face to force.
        natural: i32,
    },
    /// Drop targeted dice from their group's base naturals entirely.
    RemoveDice {
        /// Targeted die ids.
        ids: Vec<u32>,
    },
}

impl WireRecalcOp {
    /// Converts the wire shape into the dice engine's own `RecalcOp`.
    pub(crate) fn into_recalc_op(self) -> RecalcOp {
        match self {
            WireRecalcOp::RerollDice { ids } => RecalcOp::RerollDice(ids),
            WireRecalcOp::ReplaceDie { id, natural } => RecalcOp::ReplaceDie { id, natural },
            WireRecalcOp::RemoveDice { ids } => RecalcOp::RemoveDice(ids),
        }
    }
}

/// Message subtype, orthogonal to channel. Rides the opaque body (no ts-rs).
/// `Emote`/`Roll`/`Ooc` are set by `parse_command`, `System` by server-authored
/// notices; a message carrying no command prefix stays `Normal`.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::MessageKind;
///
/// assert_eq!(MessageKind::default(), MessageKind::Normal);
/// let json = serde_json::to_value(MessageKind::Emote).unwrap();
/// assert_eq!(json, "emote");
/// ```
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum MessageKind {
    /// Ordinary chat message.
    #[default]
    Normal,
    /// `/em`-style emote (rendered third-person).
    Emote,
    /// A message whose content came from the roll pipeline.
    Roll,
    /// `/ooc` out-of-character text: a display distinction only, with no effect on
    /// the audience.
    Ooc,
    /// Server-authored notice (never client-set).
    System,
}

/// One piece of a message's sanitized content model. Serialized into the
/// message's `engine` body (no ts-rs — the client declares its own Zod
/// mirror). Extensible: a new content type is added as a new `Segment`
/// variant.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::Segment;
///
/// let seg = Segment::Text { text: "hello".to_string() };
/// let json = serde_json::to_value(&seg).unwrap();
/// assert_eq!(json["kind"], "text");
/// assert_eq!(json["text"], "hello");
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Segment {
    /// Literal text. Rendered as a DOM text node by the client (never innerHTML),
    /// so any markup it contains is inert.
    Text {
        /// The literal text (inert; rendered as a DOM text node).
        text: String,
    },
    /// A run of ammonia-sanitized HTML (safe by construction; the client renders
    /// it via innerHTML). Produced only by `chat::sanitize::sanitize`.
    Html {
        /// The ammonia-sanitized run (safe for innerHTML by construction).
        sanitized_html: String,
    },
    /// A completed roll: the formula plus its full deterministic outcome.
    /// `outcome` embeds the evaluated `RollOutcome` (records included -- the
    /// natural faces make the roll reproducible/auditable from the stored
    /// segment alone). `spec`/`raw` are kept (not discarded) so a GM can later
    /// recalculate this roll via `handle_recalc_roll`; `recalc_history` records
    /// every such recalculation. Produced only by `chat::rolls::execute_roll`,
    /// called from `handle_send_message`'s roll stage; a fresh embed is never
    /// produced on edit (rolls are immutable, see `handle_edit_message`) --
    /// `handle_recalc_roll` is the only path that ever mutates an existing one.
    RollEmbed {
        /// The formula as the author wrote it. Absent from a copy of a blind roll's message
        /// that a non-GM reader receives (`#[serde(default)]` reads it as empty).
        #[serde(default)]
        formula: String,
        /// The full deterministic outcome, natural faces included. Overwritten by
        /// `handle_recalc_roll` on each recalculation; the PRE-recalc value is
        /// preserved as the newest `recalc_history` entry's `previous_outcome`. Absent from
        /// a blind roll's copy for a non-GM reader (`#[serde(default)]` reads it as the
        /// zero outcome).
        #[serde(default)]
        outcome: RollOutcome,
        /// Stable identity for this roll, independent of its position in `content`
        /// -- a recalc targets a roll by this id, never by array index, so it
        /// survives any future reordering (e.g. link-preview enrichment appending
        /// later segments). Defaults to a fresh id on deserialize when the key is absent.
        #[serde(default = "Uuid::new_v4")]
        roll_id: Uuid,
        /// The parsed formula this roll was scored from, kept so a GM can later
        /// recalculate it. `None` when the roll carries no stored spec
        /// -- `handle_recalc_roll` refuses `NoStoredState` on `None`, never
        /// guesses a spec back from `outcome`. GM-visible only (see
        /// `roll_property_overrides`). Boxed: `RollSpec` is large enough
        /// that an unboxed `Option<RollSpec>` here would make `RollEmbed` the
        /// dominant variant of `Segment` by a wide margin
        /// (`clippy::large_enum_variant`); `Box` keeps the wire shape identical
        /// (serde serializes/deserializes `Box<T>` transparently as `T`) while
        /// moving the payload off every `Segment` value's own stack footprint.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        spec: Option<Box<RollSpec>>,
        /// The natural-face roll log `outcome` was evaluated from, kept for the
        /// same recalculation purpose as `spec` (same boxing rationale). GM-visible only.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        raw: Option<Box<RawRoll>>,
        /// Present iff this roll has been recalculated at least once: an ordered,
        /// append-only audit log, each entry retaining the PRE-recalc
        /// `raw`/`outcome` it replaced -- the roll's original result is never
        /// silently discarded. Visible to every recipient (unlike `spec`/`raw`);
        /// each entry's OWN `previous_raw` is separately GM-gated.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        recalc_history: Option<Vec<RecalcEntry>>,
        /// Author-written caption describing the roll (the text after the first `|` of a
        /// `/roll <formula> | <flavor>` body). Plain text, never markup; `None` for a roll sent
        /// without one. Visible to every
        /// recipient. A recalculation never touches it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        flavor: Option<String>,
    },
    /// An unexecuted, parse-and-cap-validated formula the card renders as a
    /// button; clicking it sends a fresh `/roll <formula>` `SendMessage`
    /// (a new, independently-attributed roll). `label` is plain data (never
    /// rendered as markup).
    RollButton {
        /// The validated-but-unexecuted formula the button re-sends.
        formula: String,
        /// Optional display label (plain data, never markup).
        label: Option<String>,
        /// Optional caption the button re-sends as the flavor of the roll it makes (the text after
        /// the second `|` of a `[[roll:<formula>|<label>|<flavor>]]` span). Plain data, never
        /// markup; `None` when the author wrote none.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        flavor: Option<String>,
    },
    /// A server-fetched, SSRF-guarded preview of a link in the message.
    /// Rendered by the client from STORED data only — the client never
    /// fetches `url` or any remote resource (that would leak the viewer's
    /// IP). Appended at the END of `content` by `link_preview::enrich`,
    /// after every other segment the send/edit pipeline produced (`enrich`
    /// never reorders or removes an existing segment).
    LinkPreview {
        /// The address the fetch ended on (normalized, and post-redirect when it redirected)
        /// when a fetch built the preview, or the link's address in the message when a persisted
        /// row built it.
        url: String,
        /// Server-extracted title.
        title: String,
        /// Server-extracted description (may be empty).
        description: String,
        /// The asset-ified `og:image`/canonical-image. `enrich` appends `Some` when the preview
        /// carries an asset id read from its candidate's persisted `link_preview_cache` row, or
        /// the one a preview of another candidate ending on the same address carries, and `None`
        /// otherwise. A `None` segment gets its id when the post-publish pipeline
        /// (`chat::post_publish`) resolves the `PendingEnrichment::PreviewImage` job `enrich`
        /// queued or joined for its address, through a
        /// `WriteOrigin::ServerMessageRevision` republish (`run_pending_enrichments`). A preview
        /// with no image candidate queues no job, and a job that fails leaves `None`.
        /// `#[serde(default)]`: a stored segment may omit the key, which reads as `None`.
        #[serde(default)]
        image_asset_id: Option<Uuid>,
    },
    /// A provider-native embed from an ALLOWLISTED host (see `chat::oembed`'s
    /// module doc — no autodiscovery ever runs). STRUCTURED FIELDS ONLY: the
    /// provider's own `html` field never reaches this segment (see
    /// `OEmbedSegment`'s doc for the structural guarantee). A message whose
    /// posted URL matches the oEmbed allowlist gets exactly one `OEmbed`
    /// segment for that URL and no accompanying generic `LinkPreview` — the
    /// two are mutually exclusive per URL (`link_preview::enrich`).
    OEmbed(OEmbedSegment),
    /// A free-form, author-inserted link to a document or placed token. An explicit `label`
    /// captured at authoring time always wins and is never re-resolved; a link authored without
    /// one (`label: None`) takes its text from the target's current name, resolved by the
    /// client at render. Distinct from the
    /// actor-name header link, which is driven by `actor_owner` attribution, not body content.
    /// Produced by `chat::rolls::scan_body_capped`'s `doc:`/`token:` prefix branch — reuses the
    /// SAME balanced `[[...]]` span mechanism as `RollEmbed`/`RollButton`, not a new one. No
    /// existence/visibility check runs against `target` at ingest: the CLIENT fails closed at
    /// render by checking `ctx.documents` presence for the target id (already redacted
    /// per-recipient by the normal document pipeline), the exact precedent the actor-name
    /// header link established.
    DocLink {
        /// What the link points at.
        target: DocLinkTarget,
        /// Display text captured at authoring time (the composer's `|<label>` span suffix), or
        /// `None` when the span carried no `|`. `Some` text is never empty and never re-resolved
        /// at render. `#[serde(default)]`: a stored segment may omit the key, which reads as
        /// `None`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// An image served exclusively through THIS server's own asset endpoint —
    /// the sanitizer never emits an `<img>` carrying a raw `src` (see
    /// `chat::sanitize`'s module doc), so this is the only way an image ever
    /// reaches chat: authored via a `[[asset:<uuid>|alt]]` span (this
    /// variant, `chat::rolls::parse_ref_span`'s `asset:` arm), or fetched
    /// server-side from an external URL and asset-ified post-publish
    /// (`chat::post_publish::resolve_inline_image`, which appends a fresh
    /// one of these). Produced ONLY by `chat::body::compose_message`'s
    /// `Image` arm and `resolve_inline_image` — never by the sanitizer.
    Image {
        /// The asset this segment renders, world-pinned at authoring time
        /// (`asset_id`'s `Asset.world_id` must equal the sending room's
        /// world -- `RollError::UnknownAsset` otherwise).
        asset_id: Uuid,
        /// Alt text captured at authoring time (plain data, never markup).
        /// Empty when the span carried no `|alt` suffix.
        alt: String,
    },
    /// One executed table draw, recursive through any nested draws it fanned
    /// out. Produced ONLY by `crate::tables::draw::draw_table`. `spec`/`raw`
    /// are GM-only at every depth (see `roll_property_overrides`'s
    /// `push_draw_overrides`), mirroring `RollEmbed`'s own GM-only fields.
    TableDraw(TableDrawSegment),
    /// A span only some readers may see, authored as `[[secret:<spec>|<inner>]]`. Produced by
    /// `chat::body::compose_message` and `chat::body::compose_static`. `content` is removed from
    /// every reader the `visibility` excludes: `segment_property_overrides` registers
    /// `{path}/content` under `visibility`, so egress redaction drops the key itself and the text
    /// never crosses the wire to an excluded reader. `visibility` is registered under the same
    /// tier, because a `Recipients` value names the users the secret is for and an excluded
    /// reader must not learn them. A redacted copy therefore deserializes with an empty `content`
    /// and a `GmOnly` `visibility` (`#[serde(default)]`), the fail-closed reading of a value the
    /// reader was never given.
    Secret {
        /// Who may read `content`: `GmOnly` for `[[secret:gm|...]]`, `Recipients` (the named
        /// users plus the author) for `[[secret:@name|...]]`. Absent from a copy the tier
        /// excludes.
        #[serde(default = "withheld_secret_visibility")]
        visibility: Visibility,
        /// The hidden segments, nested secrets included.
        #[serde(default)]
        content: Vec<Segment>,
    },
}

/// One executed table draw. See `Segment::TableDraw`'s doc for the recursion
/// and visibility rules.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::TableDrawSegment;
/// use shadowcat::dice::eval::{evaluate, roll};
/// use shadowcat::dice::notation::{parse, ParseContext};
/// use shadowcat::dice::rng::NoiseRng;
///
/// let spec = parse("1d6", ParseContext::default()).unwrap();
/// let mut rng = NoiseRng::from_seed(1);
/// let raws = roll(&spec, &mut rng);
/// let outcome = evaluate(&spec, &raws);
///
/// let spec = None; // field-init shorthand below
/// let draw = TableDrawSegment {
///     table_id: uuid::Uuid::nil(),
///     table_name: "Loot".to_string(),
///     roll_id: uuid::Uuid::new_v4(),
///     formula: "1d6".to_string(),
///     outcome,
///     spec,
///     raw: None,
///     row: None,
/// };
/// assert_eq!(draw.table_name, "Loot");
/// assert!(draw.row.is_none()); // no matching row
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct TableDrawSegment {
    /// The table drawn from.
    pub table_id: Uuid,
    /// The table's envelope `name` at draw time (`""` when the table has
    /// none); never re-resolved after the draw.
    pub table_name: String,
    /// Stable identity for this draw, mirroring `RollEmbed.roll_id`'s role --
    /// NOT a `handle_recalc_roll` target (a table draw is not recalculable).
    pub roll_id: Uuid,
    /// The notation actually rolled: `1d<sum>` for `DrawRule::Weighted`, or
    /// the table's own notation for `DrawRule::Formula`.
    #[serde(default)]
    pub formula: String,
    /// The full deterministic outcome of the roll that selected a row.
    #[serde(default)]
    pub outcome: RollOutcome,
    /// The parsed spec the row-selecting roll was scored from. GM-visible only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spec: Option<Box<RollSpec>>,
    /// The natural-face roll log the row-selecting roll was evaluated from.
    /// GM-visible only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<Box<RawRoll>>,
    /// The matched row, or `None` when a `DrawRule::Formula` total matched no
    /// row's range (rendered "no matching row").
    pub row: Option<DrawnRow>,
}

/// The row a table draw matched, and everything it yielded.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::{DrawnRow, Segment};
///
/// let row = DrawnRow {
///     index: 2,
///     label: "Gold coin".to_string(),
///     content: vec![Segment::Text { text: "Gold coin".to_string() }],
///     nested: Vec::new(),
/// };
/// assert_eq!(row.index, 2);
/// assert!(row.nested.is_empty());
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct DrawnRow {
    /// The matched row's index into `TableEngine.rows` at draw time.
    pub index: usize,
    /// The matched row's `label` at draw time.
    pub label: String,
    /// The row's `results` rendered to segments (`TableEntry::Text` ->
    /// sanitized under the world's chat policy, `Doc` -> `Segment::DocLink`,
    /// `Image` -> `Segment::Image`; a `Draw` entry contributes its fan-out to
    /// `nested` below rather than to `content`).
    pub content: Vec<Segment>,
    /// One entry per nested draw this row's `TableEntry::Draw` results
    /// triggered, in `results` order then `count` order.
    pub nested: Vec<TableDrawSegment>,
}

/// Max characters accepted for a `Segment::Image.alt` string -- an
/// over-length span is REFUSED (`RollError::AltTooLong`), never silently
/// truncated (a truncated alt would misrepresent what the author wrote).
pub const MAX_IMAGE_ALT_CHARS: usize = 200;

/// What a `Segment::DocLink` points at — mirrors the client's `SheetRef` shape (the
/// established "one anonymous cross-file-shared shape gets one name" precedent), given a
/// server-side equivalent since `SheetRef` itself is client-only TS. Carried inside
/// `Segment::DocLink`; parsed in full by `chat::rolls::scan_body_capped`'s `doc:`/`token:` prefix
/// branch — `handle_send_message`'s ingest arm does no further parsing. Also reused, unmodified,
/// as `data::engine::table::TableEntry::Doc`'s target — the ts-rs export lives here (this type
/// itself, not `Segment`/`MessageEngine`, which stay opaque and unexported) since the table
/// engine body crosses the wire boundary and needs a generated mirror.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::DocLinkTarget;
///
/// let target = DocLinkTarget::Token { token_id: uuid::Uuid::nil() };
/// let json = serde_json::to_value(&target).unwrap();
/// assert_eq!(json["kind"], "token");
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DocLinkTarget {
    /// A top-level document, optionally one level into an embedded child.
    Doc {
        /// The top-level document's id.
        doc_id: Uuid,
        /// A `/embedded/<collection>/<index>` pointer, one level deep, or `None` for the
        /// top-level document itself. Opaque to the server — never validated against the
        /// referenced document's actual `embedded` shape at ingest (the client's own
        /// `resolveDocRef` fails closed on a malformed/dangling pointer at open time).
        embedded_path: Option<String>,
    },
    /// A placed token, resolved client-side via its linked/embedded actor — the same
    /// resolution `ctx.openDocument` already performs for a `{tokenId}` `SheetRef`.
    Token {
        /// The placed token's document id.
        token_id: Uuid,
    },
}

/// One applied recalculation of a `RollEmbed`, appended to its `recalc_history`.
/// `previous_raw`/`previous_outcome` are the PRE-recalc state this entry
/// replaced -- the roll's live `raw`/`outcome` after the Nth entry is the Nth
/// entry's OUTPUT, which is either the (N+1)th entry's
/// `previous_raw`/`previous_outcome` or, for the last entry, the current
/// `RollEmbed.raw`/`RollEmbed.outcome`.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::RecalcEntry;
/// use shadowcat::dice::eval::{evaluate, roll};
/// use shadowcat::dice::notation::{parse, ParseContext};
/// use shadowcat::dice::rng::NoiseRng;
/// use shadowcat::dice::RecalcOp;
///
/// let spec = parse("1d6", ParseContext::default()).unwrap();
/// let mut rng = NoiseRng::from_seed(1);
/// let raws = roll(&spec, &mut rng);
/// let outcome = evaluate(&spec, &raws);
///
/// let entry = RecalcEntry {
///     ops: vec![RecalcOp::RerollDice(vec![])],
///     previous_raw: raws,
///     previous_outcome: outcome,
///     recalculated_by: uuid::Uuid::nil(),
///     recalculated_at: 0,
/// };
/// assert_eq!(entry.recalculated_at, 0);
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct RecalcEntry {
    /// The targeted mutation(s) applied this recalculation.
    pub ops: Vec<RecalcOp>,
    /// The roll's natural-face log immediately BEFORE this recalculation.
    /// GM-visible only, same as `Segment::RollEmbed`'s `raw` field. `#[serde(default)]` reads a
    /// copy the GM-only tier stripped as the empty log.
    #[serde(default)]
    pub previous_raw: RawRoll,
    /// The roll's outcome immediately BEFORE this recalculation. Visible to
    /// every recipient (not GM-gated) -- same visibility as `RollEmbed::outcome`, so GM-only
    /// on a blind roll like it.
    #[serde(default)]
    pub previous_outcome: RollOutcome,
    /// The GM who performed this recalculation.
    pub recalculated_by: Uuid,
    /// Epoch milliseconds this recalculation was applied -- this codebase's
    /// timestamp convention throughout `MessageEngine` (`edited_at`/`deleted_at`)
    /// and `Document` (`created_at`/`updated_at`) is an epoch-millisecond `i64`,
    /// never `chrono`, which is not a dependency anywhere in this crate; this
    /// field follows that established sibling-field convention rather than
    /// introducing a new dependency for one field.
    pub recalculated_at: i64,
}

/// Computes the `gm_only` `permissions.property_overrides` entries a
/// message's roll content requires: `spec`/`raw` on every `RollEmbed`, plus
/// `previous_raw` on every one of its `recalc_history` entries; and, walking
/// every `TableDraw` RECURSIVELY through nested draws, `spec`/`raw` at every
/// depth (a table draw carries no recalc history — it is not recalculable).
/// Applied uniformly to every `RollSpec`/`RawRoll`-shaped value under a
/// `RollEmbed`/`TableDraw` -- `outcome`/`previous_outcome`/`recalc_history`/
/// `row` themselves stay visible to every recipient, except under `Audience::Blind`, where
/// every roll's `formula` and `outcome` (and each recalc entry's `previous_outcome`, and a table
/// draw's matched `row`) are GM-only as well. Recomputed from scratch
/// against the CURRENT `content` (never incrementally patched), so a
/// message's override set always matches what it actually carries; called
/// from `build_message_doc` at Create time and from `handle_recalc_roll`
/// after every recalculation.
pub(crate) fn roll_property_overrides(
    content: &[Segment],
    audience: &Audience,
) -> BTreeMap<String, Visibility> {
    let mut out = BTreeMap::new();
    push_segment_overrides(
        "/engine/content",
        content,
        matches!(audience, Audience::Blind),
        &mut out,
    );
    out
}

/// The override set for a segment list stored at `root` (`/engine/content` for a message,
/// `/engine/body` for a note): `RollEmbed`/`TableDraw` internals GM-only as
/// `roll_property_overrides` documents, and every `Segment::Secret`'s `content` under the
/// secret's own `visibility` (the `content` key and the `visibility` key alike, so the recipient
/// ids go only where the content goes). Recurses into a secret's content, so a roll or a nested secret
/// inside a secret is classified at its full path. One walk serves both document types so the
/// two cannot disagree on which segment hides what.
pub(crate) fn segment_property_overrides(
    root: &str,
    content: &[Segment],
) -> BTreeMap<String, Visibility> {
    let mut out = BTreeMap::new();
    push_segment_overrides(root, content, false, &mut out);
    out
}

/// Recursive worker for `segment_property_overrides` and `roll_property_overrides`: emits the
/// override entries for `content[i]` at `{root}/{i}` for every `i`. `blind` additionally
/// registers each roll's `formula`, `outcome` and every recalc entry's `previous_outcome` (and
/// a table draw's `formula`, `outcome` and matched `row`) under the GM-only tier; it is the one
/// switch by which a blind message hides its results, shared by message creation, recalculation
/// and audience revision.
fn push_segment_overrides(
    root: &str,
    content: &[Segment],
    blind: bool,
    out: &mut BTreeMap<String, Visibility>,
) {
    for (i, seg) in content.iter().enumerate() {
        let prefix = format!("{root}/{i}");
        match seg {
            Segment::RollEmbed {
                spec,
                raw,
                recalc_history,
                ..
            } => {
                if spec.is_some() {
                    out.insert(format!("{prefix}/spec"), Visibility::GmOnly);
                }
                if raw.is_some() {
                    out.insert(format!("{prefix}/raw"), Visibility::GmOnly);
                }
                if blind {
                    out.insert(format!("{prefix}/formula"), Visibility::GmOnly);
                    out.insert(format!("{prefix}/outcome"), Visibility::GmOnly);
                }
                if let Some(history) = recalc_history {
                    for j in 0..history.len() {
                        out.insert(
                            format!("{prefix}/recalc_history/{j}/previous_raw"),
                            Visibility::GmOnly,
                        );
                        if blind {
                            out.insert(
                                format!("{prefix}/recalc_history/{j}/previous_outcome"),
                                Visibility::GmOnly,
                            );
                        }
                    }
                }
            }
            Segment::TableDraw(draw) => {
                push_draw_overrides(&prefix, draw, blind, out);
            }
            Segment::Secret {
                visibility,
                content,
            } => {
                out.insert(format!("{prefix}/content"), visibility.clone());
                out.insert(format!("{prefix}/visibility"), visibility.clone());
                push_segment_overrides(&format!("{prefix}/content"), content, blind, out);
            }
            _ => {}
        }
    }
}

/// Whether any segment of `content`, a secret's nested segments included, satisfies `pred`.
/// The one walk every "does this message hold X" question shares, so two checks about the same
/// content cannot disagree on whether a secret hides a segment from them.
fn any_segment(content: &[Segment], pred: &dyn Fn(&Segment) -> bool) -> bool {
    content.iter().any(|seg| match seg {
        Segment::Secret { content, .. } => pred(seg) || any_segment(content, pred),
        _ => pred(seg),
    })
}

/// The `RollEmbed` carrying `roll_id`, found at the top level or inside any secret.
fn find_roll_mut(content: &mut [Segment], roll_id: Uuid) -> Option<&mut Segment> {
    for seg in content {
        match seg {
            Segment::RollEmbed { roll_id: rid, .. } if *rid == roll_id => return Some(seg),
            Segment::Secret { content, .. } => {
                if let Some(found) = find_roll_mut(content, roll_id) {
                    return Some(found);
                }
            }
            _ => {}
        }
    }
    None
}

/// Whether `content` holds a roll (`RollEmbed` or `TableDraw`) anywhere, including inside a
/// secret. A blind message with none has nothing to hide.
fn holds_roll(content: &[Segment]) -> bool {
    any_segment(content, &|seg| {
        matches!(seg, Segment::RollEmbed { .. } | Segment::TableDraw(_))
    })
}

/// Refuses an `Audience::Blind` over content with no roll to hide. The one check shared by
/// `handle_send_message` and `handle_revise_audience`; every other audience passes.
pub(crate) fn validate_blind_content(
    audience: &Audience,
    content: &[Segment],
) -> Result<(), SendMessageError> {
    if matches!(audience, Audience::Blind) && !holds_roll(content) {
        return Err(SendMessageError::BlindNeedsRoll);
    }
    Ok(())
}

/// The `visibility` a `Segment::Secret` deserializes to when egress removed the key: `GmOnly`,
/// the most restrictive tier, so a copy that lost its recipient list never reads as broader.
fn withheld_secret_visibility() -> Visibility {
    Visibility::GmOnly
}

/// Whether `content` holds a top-level `Segment::Secret`. A nested secret sits inside a
/// top-level one, so the top level decides.
pub(crate) fn has_secret(content: &[Segment]) -> bool {
    content
        .iter()
        .any(|seg| matches!(seg, Segment::Secret { .. }))
}

/// The complete override set of a stored message: `roll_property_overrides` plus, when the
/// content carries a secret, `/engine/source` restricted to the author. `source` is the raw
/// input the secret spans were parsed from, so leaving it readable would hand every reader the
/// text the secret hides; the author keeps it for edit prefill. Used by every site that writes
/// a message's `permissions.property_overrides`, so the set always matches the content it
/// protects. A blind message's `source` also goes GM-only, since it holds the formula the
/// roller typed; the message's own `audience` selects the blind rule, so a revision must store
/// the new audience before calling this.
pub(crate) fn message_property_overrides(engine: &MessageEngine) -> BTreeMap<String, Visibility> {
    let mut out = roll_property_overrides(&engine.content, &engine.audience);
    if has_secret(&engine.content) {
        out.insert(
            "/engine/source".to_string(),
            Visibility::Recipients {
                recipients: vec![engine.user_owner],
            },
        );
    }
    if matches!(engine.audience, Audience::Blind) && holds_roll(&engine.content) {
        out.insert("/engine/source".to_string(), Visibility::GmOnly);
    }
    out
}

/// Recursive helper for `roll_property_overrides`'s `TableDraw` arm: emits
/// `{prefix}/spec`/`{prefix}/raw` for this draw, then recurses into every
/// nested draw its matched row fanned out (`{prefix}/row/nested/{j}`),
/// mirroring the draw's own recursive shape (`Segment::TableDraw`'s doc). A `blind` draw
/// registers its `formula`, `outcome` and matched `row` GM-only and stops there: the nested
/// draws sit inside the hidden `row`, so a reader never reaches them.
fn push_draw_overrides(
    prefix: &str,
    seg: &TableDrawSegment,
    blind: bool,
    out: &mut BTreeMap<String, Visibility>,
) {
    if seg.spec.is_some() {
        out.insert(format!("{prefix}/spec"), Visibility::GmOnly);
    }
    if seg.raw.is_some() {
        out.insert(format!("{prefix}/raw"), Visibility::GmOnly);
    }
    if blind {
        out.insert(format!("{prefix}/formula"), Visibility::GmOnly);
        out.insert(format!("{prefix}/outcome"), Visibility::GmOnly);
        out.insert(format!("{prefix}/row"), Visibility::GmOnly);
        return;
    }
    if let Some(row) = &seg.row {
        for (j, nested) in row.nested.iter().enumerate() {
            push_draw_overrides(&format!("{prefix}/row/nested/{j}"), nested, false, out);
        }
    }
}

/// The plain-text producer: wraps raw input as a single literal-text segment.
/// A richer producer (markdown/HTML) feeds this same content model. Test-only: production
/// composes message bodies through `body::compose_message`.
#[cfg(test)]
pub(crate) fn plain_text_content(raw: &str) -> Vec<Segment> {
    vec![Segment::Text {
        text: raw.to_string(),
    }]
}

/// The message document's `engine` body. Opaque on the WIRE (no ts-rs — the
/// client declares its own Zod mirror, `ChatMessageEngine`/`parseMessageEngine`),
/// but ingress-validated server-side same as every other engine-defined
/// doc_type: `deny_unknown_fields` rejects any unknown key on this body.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::{Audience, MessageEngine, MessageKind, Segment};
///
/// let engine = MessageEngine {
///     channel: "general".to_string(),
///     user_owner: uuid::Uuid::nil(),
///     actor_owner: None,
///     kind: MessageKind::Normal,
///     audience: Audience::Public,
///     content: vec![Segment::Text { text: "hi".to_string() }],
///     source: Some("hi".to_string()),
///     edited_at: None,
///     deleted_at: None,
/// };
/// let json = serde_json::to_value(&engine).unwrap();
/// assert!(json.get("edited_at").is_none()); // absent, not null, when unedited
/// let round_tripped: MessageEngine = serde_json::from_value(json).unwrap();
/// assert_eq!(round_tripped, engine);
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct MessageEngine {
    /// Client-chosen channel label (never validated; audience never derives
    /// from it — see `Audience`).
    pub channel: String,
    /// The owning user; server-set to the authenticated poster (== `Document.owner`).
    pub user_owner: Uuid,
    /// Actor attribution, if the sender spoke as an actor (world-pinned and
    /// ownership-checked at send).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor_owner: Option<ActorOwnerRef>,
    /// Message subtype (normal/emote/roll/system).
    pub kind: MessageKind,
    /// Readership beyond world-readable; drives the doc's `PermissionSet`.
    #[serde(default)]
    pub audience: Audience,
    /// The sanitized segment list the client renders.
    pub content: Vec<Segment>,
    /// The author's raw input (post-`/w`-strip), kept for client edit-prefill —
    /// sanitized `Segment::Html` cannot be reversed to author input. Data only,
    /// never rendered as markup. MUST be cleared by the delete tombstone with
    /// `content` (a retained source would leak deleted content).
    ///
    /// A WHISPER's `source` is stored post-`/w`-strip (the literal body, not
    /// the raw "/w @user ..." prefix) precisely so an unmodified prefill
    /// resubmit round-trips: `handle_edit_message` skips command parsing
    /// entirely for a whisper (mirroring `handle_send_message`'s own
    /// literal-body treatment of a whisper's content), so nested command-like
    /// text in a whisper body is never parsed on send OR on edit.
    ///
    /// EXPOSURE NOTE: like everything `index_content` sweeps — the `doc_type`,
    /// the envelope `name`, and every string and number leaf of `engine` and
    /// `system` — this pre-sanitize text is swept into the content-agnostic
    /// FTS index and can surface in `SearchHit.snippet`/`.document`. Any
    /// search-UI consumer must treat message-doc snippet/`source` strings as
    /// inert text (never innerHTML) — this field is the highest-volume
    /// raw-text instance of that pattern.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    /// Set by `handle_edit_message`. Absent (not `null`) on the wire for an
    /// unedited message, so a stored message carrying no marker still
    /// round-trips unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edited_at: Option<i64>,
    /// Set by `handle_delete_message`'s soft tombstone. Absent (not `null`) on
    /// the wire for a live message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<i64>,
}

/// A message's own fields, grouped apart from the writer identity
/// (`world_id`/`user`) and the moment (`now`) that `build_message_doc` takes
/// as separate parameters.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::{Audience, MessageDraft, MessageKind, Segment};
///
/// let draft = MessageDraft {
///     channel: "general".to_string(),
///     actor_owner: None,
///     audience: Audience::Public,
///     kind: MessageKind::Normal,
///     content: vec![Segment::Text { text: "hi".to_string() }],
///     source: Some("hi".to_string()),
///     system: None,
/// };
/// assert_eq!(draft.channel, "general");
/// ```
pub struct MessageDraft {
    /// Client-chosen display label; the server never validates or branches
    /// on it (see `Audience`'s doc for how a "GM" channel is actually
    /// enforced).
    pub channel: String,
    /// Attribution ref, ingest-validated by `handle_send_message` before
    /// this draft is built.
    pub actor_owner: Option<ActorOwnerRef>,
    /// Intended readership; drives the document's `PermissionSet` (see
    /// `build_message_doc`'s doc for the exact mapping).
    pub audience: Audience,
    /// Message subtype (`Normal`/`Emote`/`Roll`/`System`).
    pub kind: MessageKind,
    /// Sanitized/executed content segments.
    pub content: Vec<Segment>,
    /// Raw author input kept for client edit-prefill (see `MessageEngine::source`).
    pub source: Option<String>,
    /// Opaque module-owned payload stored verbatim as the document's `system` band; `None`
    /// stores `{}`. Never inspected or branched on by the server.
    pub system: Option<serde_json::Value>,
}

/// The ONE decider mapping an `Audience` onto a message's `PermissionSet`
/// readership fields `(default, gm_role, users)`; `build_message_doc` (create)
/// and `handle_revise_audience` (revise) both call it, so the two can never
/// disagree about who reads a message.
///
/// `user` is the message's author (`MessageEngine::user_owner`). It is
/// inserted into `users` as `Owner` LAST, so a `Whisper` that names the author
/// as their own recipient can never downgrade them to `Observer`, and a
/// revise can never demote the author below `Owner`.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::{permissions_for_audience, Audience, BlindReaders};
/// use shadowcat::data::document::DocRole;
///
/// let author = uuid::Uuid::new_v4();
/// let (default, gm_role, users) =
///     permissions_for_audience(author, &Audience::GmOnly, &BlindReaders::default());
/// assert_eq!(default, DocRole::None);
/// assert_eq!(gm_role, Some(DocRole::Observer));
/// assert_eq!(users.get(&author), Some(&DocRole::Owner));
/// ```
pub fn permissions_for_audience(
    user: Uuid,
    audience: &Audience,
    blind: &BlindReaders,
) -> (DocRole, Option<DocRole>, BTreeMap<Uuid, DocRole>) {
    let (default, gm_role, mut users) = match audience {
        Audience::Public => (DocRole::Observer, None, BTreeMap::new()),
        // The GM's unconditional read needs no entry; `blind.everyone` opens the default
        // tier, otherwise only the roller and the named `blind.also` readers hold it.
        Audience::Blind => (
            if blind.everyone {
                DocRole::Observer
            } else {
                DocRole::None
            },
            None,
            blind
                .also
                .iter()
                .map(|&reader| (reader, DocRole::Observer))
                .collect(),
        ),
        Audience::Whisper { recipients } => {
            let mut users = BTreeMap::new();
            for &r in recipients {
                if r != user {
                    users.insert(r, DocRole::Observer);
                }
            }
            (DocRole::None, Some(DocRole::None), users)
        }
        Audience::GmOnly => (DocRole::None, Some(DocRole::Observer), BTreeMap::new()),
    };
    users.insert(user, DocRole::Owner);
    (default, gm_role, users)
}

/// Server-construct a message `Document`. INVARIANT: only the server calls
/// this (via `handle_send_message`); clients never build message docs.
/// `draft.audience` drives the document's `PermissionSet`:
/// - `Public` — `default: Observer`, `gm_role: None` (the world-readable
///   shape; the GM's unconditional access is unaffected).
/// - `Whisper { recipients }` — `default: None`, `gm_role: Some(None)` (the
///   GM reads only if individually listed), `users` holds `owner: Owner` plus
///   each recipient as `Observer`.
/// - `GmOnly` — `default: None`, `gm_role: Some(Observer)` (ANY current GM
///   reads, resolved dynamically — not a frozen roster), `users` holds only
///   `owner: Owner`.
/// - `Blind` — the shape `BlindReaders` selects (`permissions_for_audience`); the GM-only
///   hiding of each roll's formula and result is a property override
///   (`roll_property_overrides`). `build_message_doc` passes no readers, so a blind draft
///   built there reads only for its author and the GM; `build_message_doc_with_readers`
///   takes the `resolve_blind_readers` result.
///
/// In every case `owner` is inserted into `users` LAST, so a `Whisper` that
/// redundantly names the sender as their own recipient can never downgrade
/// them from `Owner` to `Observer` via map-insertion order.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::{Audience, MessageDraft, MessageKind, Segment, build_message_doc};
///
/// let user = uuid::Uuid::new_v4();
/// let doc = build_message_doc(
///     uuid::Uuid::new_v4(),
///     user,
///     MessageDraft {
///         channel: "general".to_string(),
///         actor_owner: None,
///         audience: Audience::Public,
///         kind: MessageKind::Normal,
///         content: vec![Segment::Text { text: "hi".to_string() }],
///         source: Some("hi".to_string()),
///         system: None,
///     },
///     0,
/// );
/// assert_eq!(doc.doc_type, "message");
/// assert_eq!(doc.owner, Some(user));
/// ```
pub fn build_message_doc(world_id: Uuid, user: Uuid, draft: MessageDraft, now: i64) -> Document {
    build_message_doc_with_readers(world_id, user, draft, &BlindReaders::default(), now)
}

/// `build_message_doc` with the readership a blind message's world settings grant. A caller
/// that may author an `Audience::Blind` message passes the `resolve_blind_readers` result;
/// `build_message_doc` passes the empty default, so an `Audience::Blind` draft built there is
/// readable only by its author and the GM.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::{
///     build_message_doc_with_readers, Audience, BlindReaders, MessageDraft, MessageKind, Segment,
/// };
/// use shadowcat::data::document::DocRole;
///
/// let doc = build_message_doc_with_readers(
///     uuid::Uuid::new_v4(),
///     uuid::Uuid::new_v4(),
///     MessageDraft {
///         channel: "general".to_string(),
///         actor_owner: None,
///         audience: Audience::Blind,
///         kind: MessageKind::Roll,
///         content: vec![Segment::Text { text: "x".to_string() }],
///         source: None,
///         system: None,
///     },
///     &BlindReaders { everyone: true, also: vec![] },
///     0,
/// );
/// assert_eq!(doc.permissions.default, DocRole::Observer);
/// ```
pub fn build_message_doc_with_readers(
    world_id: Uuid,
    user: Uuid,
    draft: MessageDraft,
    blind: &BlindReaders,
    now: i64,
) -> Document {
    let MessageDraft {
        channel,
        actor_owner,
        audience,
        kind,
        content,
        source,
        system,
    } = draft;
    let (default, gm_role, users) = permissions_for_audience(user, &audience, blind);
    let engine = MessageEngine {
        channel,
        user_owner: user,
        actor_owner,
        kind,
        audience,
        content,
        source,
        edited_at: None,
        deleted_at: None,
    };
    let engine_json = serde_json::to_value(&engine).expect("MessageEngine serializes");
    Document {
        id: Uuid::new_v4(),
        scope: Scope::World { world_id },
        doc_type: MESSAGE_DOC_TYPE.to_string(),
        schema_version: 1,
        // Messages have no envelope display name — `name` is `None` for the
        // entire doc lifetime (never set on edit/delete either).
        name: None,
        source: None,
        base: None,
        owner: Some(user),
        permissions: PermissionSet {
            default,
            users,
            gm_role,
            property_overrides: message_property_overrides(&engine),
            ..Default::default()
        },
        embedded: BTreeMap::new(),
        parent_id: None,
        // `message` is engine-defined (`data::engine::is_engine_doc_type`):
        // the real content lives in `engine`; `system` is an opaque,
        // module-owned, unvalidated payload (`{}` when the send carried none),
        // size-capped by the same `validate_system_size` every document's
        // `system` band passes, and readable by exactly the audience that reads
        // `engine` (it rides the message's own `PermissionSet`).
        engine: Some(engine_json),
        system: system.unwrap_or_else(|| serde_json::json!({})),
        created_at: now,
        updated_at: now,
    }
}

/// Author a `MessageKind::System` error notice: whispered to the sender only
/// (same channel), owned by the sender (so they may delete it), one `Text`
/// segment with the given player-presentable text. This is
/// `MessageKind::System`'s authoring path — deliberately NOT `parse_command`
/// (which can never emit `System`, proven by its own exhaustive test).
fn build_system_error_notice(
    world_id: Uuid,
    sender: Uuid,
    channel: String,
    text: &str,
    now: i64,
) -> Document {
    build_message_doc(
        world_id,
        sender,
        MessageDraft {
            channel,
            actor_owner: None,
            audience: Audience::Whisper {
                recipients: vec![sender],
            },
            kind: MessageKind::System,
            content: vec![Segment::Text {
                text: text.to_string(),
            }],
            source: None,
            system: None,
        },
        now,
    )
}

/// Author the `MessageKind::System` notice that names the parts the rolls of a message dropped
/// (`names`, as `rolls::merge_ignored` orders them), through the shared
/// `build_system_error_notice`. The success-only tokens of a Total-mode roll
/// (`rolls::IGNORED_TOKENS`) get one sentence and the arithmetic of a success roll another;
/// a message holding both kinds of roll gets both sentences in the one notice.
fn build_ignored_tokens_notice(
    world_id: Uuid,
    sender: Uuid,
    channel: String,
    names: &[&str],
    now: i64,
) -> Document {
    let (tokens, arithmetic): (Vec<&str>, Vec<&str>) = names
        .iter()
        .partition(|name| rolls::IGNORED_TOKENS.contains(name));
    let mut sentences = Vec::new();
    if !tokens.is_empty() {
        sentences.push(format!(
            "This roll adds up its dice, so these parts were ignored: {}. They only count when a roll counts successes.",
            tokens.join(", ")
        ));
    }
    if !arithmetic.is_empty() {
        sentences.push(format!(
            "This roll counts successes, so these parts were ignored: {}.",
            arithmetic.join(", ")
        ));
    }
    let text = sentences.join(" ");
    build_system_error_notice(world_id, sender, channel, &text, now)
}

/// Author a `MessageKind::System` error notice for a failed roll attempt, via
/// the shared `build_system_error_notice` with the error's player-presentable
/// `Display` text.
fn build_roll_error_notice(
    world_id: Uuid,
    sender: Uuid,
    channel: String,
    err: &rolls::RollError,
    now: i64,
) -> Document {
    build_system_error_notice(world_id, sender, channel, &err.to_string(), now)
}

/// Max characters accepted for a single message's raw content (pre-producer).
pub const MAX_MESSAGE_CHARS: usize = 4096;

/// Max characters accepted for a message's `channel` name. The one
/// declaration lives in `data::engine`
/// (`crate::data::engine::MAX_CHANNEL_CHARS`) so the channel registry's own
/// validation can read it without a layering inversion; re-exported here
/// where the ingest check uses it.
pub use crate::data::engine::MAX_CHANNEL_CHARS;

/// Max recipients accepted on an `Audience::Whisper`. A world's realistic
/// member count is small; this is generous but bounded — without it, a single
/// cheap `SendMessage` frame could force `handle_send_message` to run one
/// sequential `repo.member_role` DB round-trip PER recipient before the
/// message is even constructed, a resource-amplification availability risk.
pub const MAX_WHISPER_RECIPIENTS: usize = 128;

/// Why `handle_send_message` refused to ingest a `SendMessage` frame.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::SendMessageError;
///
/// // NotFound and Forbidden are deliberately identical (no existence oracle).
/// assert_eq!(SendMessageError::NotFound.to_string(), SendMessageError::Forbidden.to_string());
/// assert_eq!(SendMessageError::Empty.to_string(), "Message cannot be empty.");
/// ```
#[derive(Debug)]
pub enum SendMessageError {
    /// Content is empty after trimming whitespace, or `channel` is empty
    /// after trimming whitespace.
    Empty,
    /// Content exceeds `MAX_MESSAGE_CHARS`, `channel` exceeds
    /// `MAX_CHANNEL_CHARS`, or an `Audience::Whisper`'s `recipients` exceeds
    /// `MAX_WHISPER_RECIPIENTS`. Reused for all three — the surface stays
    /// minimal since neither the caller nor the wire protocol distinguishes
    /// which field/limit was exceeded.
    TooLong,
    /// The user's per-minute flood budget is exhausted.
    RateLimited,
    /// An `Audience::Whisper` recipient uuid does not belong to this world.
    /// Fail-closed: the whole send is rejected, nothing is persisted.
    UnknownRecipient,
    /// The `channel` is not a key of the world's channel registry — refuse the send
    /// rather than file a message under (and select dice settings by) a
    /// channel that does not exist.
    UnknownChannel,
    /// The authoritative write (`Room::publish`) failed.
    Data(DataError),
    /// The target message does not exist (edit/delete).
    NotFound,
    /// The requester is neither the message owner nor a GM (edit/delete).
    Forbidden,
    /// An edit attempted to change audience (a `/w` inside an edit). Frozen.
    AudienceLocked,
    /// A roll formula failed to parse, exceeded a wire-boundary cap, a
    /// message body's inline-roll scan failed, or an image span was refused
    /// (`ImagesDisabled`/`UnknownAsset`/`AltTooLong`/`MalformedAssetSpan`).
    /// The two call sites diverge on how this surfaces: `handle_send_message`
    /// catches it and authors a whispered `MessageKind::System` notice instead
    /// (see `build_roll_error_notice`) — a send is never rejected as a hard
    /// error — while `handle_edit_message` returns it DIRECTLY as this
    /// `SendMessageError` variant, since an edit's rejected-intent path is
    /// already the caller-visible `ChatError` frame and has no notice-authoring
    /// step to route through.
    Roll(rolls::RollError),
    /// A roll's outcome is immutable once sent: editing a message whose
    /// STORED `kind == Roll`, or editing content that itself parses to
    /// `kind == Roll`, are both rejected outright (no re-rolling by edit).
    RollImmutable,
    /// The requested `actor_owner` cannot be attributed by this sender: for an `Actor` ref,
    /// the referenced doc does not exist, is not an `actor` doc_type, is outside the sending
    /// room's world, or is owned by someone else and the sender is not a GM; for a
    /// `TokenInstance` ref, the referenced doc does not exist, is not a `token` doc_type, is
    /// outside the sending room's world, or its effective owner (own override, else linked
    /// actor's owner) is someone else and the sender is not a GM.
    ActorNotSpeakable,
    /// `/reply` found no whisper addressed to the sender from another member.
    NoReplyTarget,
    /// An `Audience::Blind` message holds no roll, so there is nothing to hide.
    BlindNeedsRoll,
}

/// Player-presentable text for the sender's failure notice (correlated `ChatError`
/// wire frame). Classified per `[sec]`: only the SENDER'S OWN input / an immutable
/// product rule may be surfaced verbatim; every authorization-, existence-, or
/// internal-error-class variant collapses to a fixed generic string so a sender
/// cannot probe permission/ownership/existence structure through error text.
///
/// INVARIANT (no-leak): `Data`, `Forbidden`, `NotFound`, and `ActorNotSpeakable`
/// MUST ignore any inner value. `NotFound` and `Forbidden` are deliberately
/// IDENTICAL — distinguishing them is a message existence+ownership oracle.
impl std::fmt::Display for SendMessageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            // Validation-class: reveals only the sender's own input or a product rule.
            SendMessageError::Empty => f.write_str("Message cannot be empty."),
            SendMessageError::TooLong => f.write_str("Message is too long."),
            SendMessageError::RateLimited => {
                f.write_str("You are sending messages too quickly. Please wait a moment.")
            }
            SendMessageError::UnknownRecipient => {
                // Safe: the world roster is already member-visible (`list_members`),
                // so this discloses nothing a sender cannot already enumerate; the
                // offending id is never echoed.
                f.write_str("One or more whisper recipients are not members of this world.")
            }
            SendMessageError::UnknownChannel => {
                // Safe: the sender supplied the channel string, and the
                // registry's keys are already visible to every member through
                // the channel views.
                f.write_str("That channel does not exist.")
            }
            SendMessageError::AudienceLocked => {
                f.write_str("You cannot change who can see a message after it is sent.")
            }
            SendMessageError::RollImmutable => {
                f.write_str("A roll cannot be edited once it has been sent.")
            }
            SendMessageError::NoReplyTarget => {
                // Safe: reveals only that the sender has received no whisper, which
                // the sender can already see in their own chat log.
                f.write_str("There is no whisper to reply to.")
            }
            SendMessageError::BlindNeedsRoll => {
                // Safe: reflects only the sender's own message having no roll.
                f.write_str("A blind message needs a roll to hide.")
            }
            // Authorization-class: generic only. The inner value is deliberately unused.
            SendMessageError::ActorNotSpeakable => {
                f.write_str("You are not permitted to send this message.")
            }
            SendMessageError::Forbidden | SendMessageError::NotFound => {
                f.write_str("You are not permitted to modify this message.")
            }
            // Internal error: generic; never leaks the inner DataError (SQL/constraint/path text).
            SendMessageError::Data(_) => {
                f.write_str("The message could not be delivered. Please try again.")
            }
            // From `handle_send_message`, caught upstream and authored as a System notice
            // instead; from `handle_edit_message`, returned directly as this `ChatError`'s
            // message — either way player-safe via `RollError`'s own presentable Display.
            SendMessageError::Roll(e) => write!(f, "{e}"),
        }
    }
}

/// Why `handle_recalc_roll` refused a `RecalcRoll` frame.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::RecalcRollError;
///
/// // Forbidden/NotFound/RollNotFound are deliberately identical (no existence oracle).
/// assert_eq!(RecalcRollError::Forbidden.to_string(), RecalcRollError::NotFound.to_string());
/// assert_eq!(
///     RecalcRollError::NoStoredState.to_string(),
///     "This roll has no stored state to recalculate."
/// );
/// ```
#[derive(Debug)]
pub enum RecalcRollError {
    /// The requester holds no GM role in this world. Recalc is GM-only,
    /// audience-independent -- never owner-or-GM (see the module's design
    /// note on why there is no player self-service tier).
    Forbidden,
    /// The target message does not exist, or is not a `message` doc.
    NotFound,
    /// No `RollEmbed` in the message's content carries the given `roll_id`.
    RollNotFound,
    /// The targeted `RollEmbed` has no stored `spec`/`raw` -- it was embedded
    /// before this feature shipped and cannot be recalculated.
    NoStoredState,
    /// The user's per-minute flood budget is exhausted.
    RateLimited,
    /// The authoritative write failed.
    Data(DataError),
}

/// Player-presentable text for a `RecalcRoll` rejection (correlated
/// `ChatError`). `[sec]`-classified like `SendMessageError::Display`:
/// `Forbidden`/`NotFound`/`RollNotFound` collapse to one generic string (no
/// existence oracle); `NoStoredState` is safe to state exactly (recalc is
/// GM-only, so only an already-authorized GM ever sees it); `Data` never
/// leaks its inner detail.
impl std::fmt::Display for RecalcRollError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RecalcRollError::Forbidden
            | RecalcRollError::NotFound
            | RecalcRollError::RollNotFound => {
                f.write_str("You are not permitted to modify this message.")
            }
            RecalcRollError::NoStoredState => {
                f.write_str("This roll has no stored state to recalculate.")
            }
            RecalcRollError::RateLimited => {
                f.write_str("You are sending messages too quickly. Please wait a moment.")
            }
            RecalcRollError::Data(_) => {
                f.write_str("The message could not be delivered. Please try again.")
            }
        }
    }
}

/// Re-validates an EFFECTIVE `Audience` (whisper cap + membership) — the
/// single chokepoint covering BOTH the `SendMessage` frame's own `audience`
/// field and a content-level `/w` command, so neither front-door can bypass
/// `MAX_WHISPER_RECIPIENTS` or the fail-closed unknown-recipient rejection.
/// `_sender` is not read; a `Public`/`GmOnly` audience is a no-op.
pub(crate) async fn validate_audience(
    repo: &dyn Repository,
    world_id: Uuid,
    _sender: Uuid,
    audience: &Audience,
) -> Result<(), SendMessageError> {
    if let Audience::Whisper { recipients } = audience {
        if recipients.len() > MAX_WHISPER_RECIPIENTS {
            return Err(SendMessageError::TooLong);
        }
        for &r in recipients {
            let is_member = repo
                .member_role(world_id, r)
                .await
                .map_err(SendMessageError::Data)?
                .is_some();
            if !is_member {
                return Err(SendMessageError::UnknownRecipient);
            }
        }
    }
    Ok(())
}

/// Resolves a command's `AudienceIntent` into a concrete `Audience`: the one decider for
/// every content-level audience shortcut. `Whisper` resolves each `@username` to a member
/// uuid (unknown name fails the whole send); `GmOnly`, `Public` and `Blind` map directly;
/// `SelfOnly` maps to a whisper with no recipients, which the sender alone reads (the sender is
/// always `Owner` and a whisper excludes the GM unless listed); `Players`
/// snapshots every current non-GM member except the sender into a whisper roster;
/// `ReplyToLastWhisper` targets the author of the sender's most recent received whisper
/// (`Repository::last_whisper_to`). The caller still runs `validate_audience` on the result.
pub(crate) async fn resolve_audience_intent(
    repo: &dyn Repository,
    world_id: Uuid,
    sender: Uuid,
    intent: AudienceIntent,
) -> Result<Audience, SendMessageError> {
    match intent {
        AudienceIntent::Whisper(names) => {
            let mut recipients = Vec::with_capacity(names.len());
            for name in &names {
                match repo
                    .member_id_by_username(world_id, name)
                    .await
                    .map_err(SendMessageError::Data)?
                {
                    Some(uid) => recipients.push(uid),
                    None => return Err(SendMessageError::UnknownRecipient),
                }
            }
            Ok(Audience::Whisper { recipients })
        }
        AudienceIntent::GmOnly => Ok(Audience::GmOnly),
        AudienceIntent::Public => Ok(Audience::Public),
        AudienceIntent::Blind => Ok(Audience::Blind),
        AudienceIntent::SelfOnly => Ok(Audience::Whisper {
            recipients: Vec::new(),
        }),
        AudienceIntent::Players => {
            let recipients = repo
                .list_members(world_id)
                .await
                .map_err(SendMessageError::Data)?
                .into_iter()
                .filter(|m| m.user != sender && m.role != crate::data::document::WorldRole::Gm)
                .map(|m| m.user)
                .collect();
            Ok(Audience::Whisper { recipients })
        }
        AudienceIntent::ReplyToLastWhisper => {
            match repo
                .last_whisper_to(world_id, sender)
                .await
                .map_err(SendMessageError::Data)?
            {
                Some(target) => Ok(Audience::Whisper {
                    recipients: vec![target],
                }),
                None => Err(SendMessageError::NoReplyTarget),
            }
        }
    }
}

/// The world-pinned `Actor`/`TokenInstance` attribution gate: `actor_owner`
/// is client-supplied and otherwise stored verbatim — without this check any
/// world member could attribute a message to ANY actor doc, spoofing its
/// display name to every recipient who can read the message. A GM may
/// attribute as any actor/token doc IN THIS WORLD; a Player only as one they
/// own (a token's ownership resolves through `Repository::effective_owner_of`).
/// A cross-world ref is refused, same as any other invalid ref — an actor
/// doc's ownership grant does not cross world scope.
pub(crate) async fn validate_actor_owner(
    repo: &dyn Repository,
    room: &Room,
    ctx: &PermissionContext,
    owner: &ActorOwnerRef,
) -> Result<(), SendMessageError> {
    let Some(doc) = world_actor_doc(repo, room.world_id, owner)
        .await
        .map_err(SendMessageError::Data)?
    else {
        return Err(SendMessageError::ActorNotSpeakable);
    };
    let allowed = ctx.world_role == WorldRole::Gm
        || actor_doc_owner(repo, owner, &doc)
            .await
            .map_err(SendMessageError::Data)?
            == Some(ctx.user_id);
    if allowed {
        Ok(())
    } else {
        Err(SendMessageError::ActorNotSpeakable)
    }
}

/// The document `owner` names, when it exists, has the type the reference kind requires
/// (`actor` for `Actor`, a token for `TokenInstance`) and lives in `world_id`; `None` otherwise.
/// The one lookup `validate_actor_owner` and `resolve_blind_readers` both start from, so they
/// agree on which references name a speakable document.
async fn world_actor_doc(
    repo: &dyn Repository,
    world_id: Uuid,
    owner: &ActorOwnerRef,
) -> Result<Option<Document>, DataError> {
    let (id, doc_type) = match owner {
        ActorOwnerRef::Actor { actor_id } => (*actor_id, "actor"),
        ActorOwnerRef::TokenInstance { token_id } => {
            (*token_id, crate::data::permission::TOKEN_DOC_TYPE)
        }
    };
    Ok(repo
        .get_document(id)
        .await?
        .filter(|d| d.doc_type == doc_type && crate::data::document::world_of(d) == Some(world_id)))
}

/// The user who owns the document `owner` names: an actor's own `owner`, a token's
/// `Repository::effective_owner_of` (which resolves through the token's actor).
async fn actor_doc_owner(
    repo: &dyn Repository,
    owner: &ActorOwnerRef,
    doc: &Document,
) -> Result<Option<Uuid>, DataError> {
    match owner {
        ActorOwnerRef::Actor { .. } => Ok(doc.owner),
        ActorOwnerRef::TokenInstance { .. } => repo.effective_owner_of(doc).await,
    }
}

/// Who can read an `Audience::Blind` message beyond its roller and the GM: the readership the
/// world's blind-roll settings grant. Computed by `resolve_blind_readers` and consumed by
/// `permissions_for_audience`, the single place a message's readership is decided. The default
/// grants no one (fail-closed). Ignored by every other audience.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::BlindReaders;
///
/// let readers = BlindReaders::default();
/// assert!(!readers.everyone);
/// assert!(readers.also.is_empty());
/// ```
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BlindReaders {
    /// Every world member holds the message (a player rolled it and the
    /// `blind_visible_to_players` setting is on).
    pub everyone: bool,
    /// Individual users who hold the message though `everyone` is false.
    pub also: Vec<Uuid>,
}

/// Resolves the `BlindReaders` of a blind message by `roller` in `world_id`, attributed to
/// `actor_owner`, from the world's chat settings. The two settings never overlap: when the
/// roller is a player, every player sees the message if `blind_visible_to_players` is on; when
/// the roller is the GM, only the owner of the actor the roll is attributed to reads it, and
/// only if `blind_visible_to_actor_owner` is on. Every site that builds or revises a blind message calls this with the stored
/// roller and attribution, so creation, revision and the later read paths (resync, list,
/// search) all see one decision; the result is stored in the message's `PermissionSet`.
pub(crate) async fn resolve_blind_readers(
    repo: &dyn Repository,
    world_id: Uuid,
    roller: Uuid,
    actor_owner: Option<&ActorOwnerRef>,
) -> Result<BlindReaders, SendMessageError> {
    let policy = resolve_content_policy(repo, world_id).await;
    let players = policy.blind_visible_to_players();
    let owner_reads = policy.blind_visible_to_actor_owner();
    if !players && !owner_reads {
        return Ok(BlindReaders::default());
    }
    let roller_is_gm = repo
        .member_role(world_id, roller)
        .await
        .map_err(SendMessageError::Data)?
        == Some(WorldRole::Gm);
    let mut readers = BlindReaders {
        everyone: players && !roller_is_gm,
        also: Vec::new(),
    };
    if let (true, true, Some(owner_ref)) = (owner_reads, roller_is_gm, actor_owner) {
        if let Some(doc) = world_actor_doc(repo, world_id, owner_ref)
            .await
            .map_err(SendMessageError::Data)?
        {
            if let Some(owner) = actor_doc_owner(repo, owner_ref, &doc)
                .await
                .map_err(SendMessageError::Data)?
            {
                readers.also.push(owner);
            }
        }
    }
    Ok(readers)
}

/// The `BlindReaders` for a message: `resolve_blind_readers` for `Audience::Blind`, the empty
/// default for every other audience (which never reads it).
pub(crate) async fn readers_for_audience(
    repo: &dyn Repository,
    world_id: Uuid,
    roller: Uuid,
    actor_owner: Option<&ActorOwnerRef>,
    audience: &Audience,
) -> Result<BlindReaders, SendMessageError> {
    if matches!(audience, Audience::Blind) {
        resolve_blind_readers(repo, world_id, roller, actor_owner).await
    } else {
        Ok(BlindReaders::default())
    }
}

/// Shared request-scoped dependencies for `handle_send_message`/
/// `handle_edit_message`: what the two entry points hold in common, grouped
/// the same way `LinkPreviewDeps` groups its own bundle of borrowed deps.
///
/// # Examples
///
/// ```
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::chat::{LinkPreviewCache, LinkPreviewDeps, MessageRequestCtx, PreviewRateLimiter};
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::ws::room::RoomRegistry;
/// use shadowcat::ws::PingRateLimiter;
///
/// # #[tokio::main] async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("W", gm, 0).await.unwrap();
/// let ctx = PermissionContext { user_id: gm, world_role: WorldRole::Gm };
/// let registry = RoomRegistry::new();
/// let room = registry.get_or_create(&repo, world.id).await.unwrap().unwrap();
/// let rate = PingRateLimiter::new();
/// let client = shadowcat::chat::build_link_preview_client();
///
/// let req = MessageRequestCtx {
///     room: &room,
///     repo: &repo,
///     ctx: &ctx,
///     rate: &rate,
///     vfx_rate: &rate,
///     preview: LinkPreviewDeps {
///         client: &client,
///         cache: &LinkPreviewCache::new(),
///         rate: &PreviewRateLimiter::new(),
///     },
///     now: 0,
///     budget_per_min: 30,
/// };
/// assert_eq!(req.budget_per_min, 30);
/// # }
/// ```
pub struct MessageRequestCtx<'a> {
    /// The world's room — the authoritative publish path.
    pub room: &'a Room,
    /// The document repository.
    pub repo: &'a dyn Repository,
    /// The caller's authenticated identity and world role.
    pub ctx: &'a PermissionContext,
    /// The per-user chat flood-budget limiter.
    pub rate: &'a PingRateLimiter,
    /// The per-user VFX one-shot budget — a SEPARATE bucket from `rate`, charged when the
    /// content turns out to be a `/fx` command, so a VFX burst cannot starve chat and a chat
    /// burst cannot starve VFX (one rate decision per VFX play, whichever front door the play
    /// arrived through).
    pub vfx_rate: &'a PingRateLimiter,
    /// Link-preview fetch dependencies.
    pub preview: LinkPreviewDeps<'a>,
    /// The moment of this request (used for `created_at`/`edited_at`/rate accounting).
    pub now: i64,
    /// The per-user-per-minute flood budget.
    pub budget_per_min: usize,
}

/// Server-authoritative message ingest: flood-limit, validate, CONSTRUCT the
/// message doc, and publish it via the authoritative path. The sole message-
/// authoring entry point (see module-level INVARIANT comment) — a client can
/// only ever reach a stored `message` doc through this function.
///
/// Returns `Ok(None)` when the content was a successful `/fx` command — that
/// command authors no message document at all (see `chat::fx`); every other
/// success resolves `Ok(Some((command, pending-enrichments)))`.
///
/// # Examples
///
/// ```
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::chat::{
///     build_link_preview_client, handle_send_message, Audience, LinkPreviewCache,
///     LinkPreviewDeps, MessageRequestCtx, PreviewRateLimiter,
/// };
/// use shadowcat::data::command::WriteOrigin;
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::data::world_seed::missing_config_ops;
/// use shadowcat::ws::room::RoomRegistry;
/// use shadowcat::ws::PingRateLimiter;
///
/// # #[tokio::main] async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("W", gm, 0).await.unwrap();
/// let ctx = PermissionContext { user_id: gm, world_role: WorldRole::Gm };
///
/// let registry = RoomRegistry::new();
/// let room = registry.get_or_create(&repo, world.id).await.unwrap().unwrap();
/// // Seed the world's config singletons, including the "general" channel.
/// room.publish(
///     &repo,
///     &ctx,
///     missing_config_ops(&[], world.id, None, 0),
///     0,
///     WriteOrigin::ConfigSeed,
/// )
/// .await
/// .unwrap();
///
/// let rate = PingRateLimiter::new();
/// let client = build_link_preview_client();
/// let (cmd, pending) = handle_send_message(
///     MessageRequestCtx {
///         room: &room,
///         repo: &repo,
///         ctx: &ctx,
///         rate: &rate,
///         vfx_rate: &rate,
///         preview: LinkPreviewDeps {
///             client: &client,
///             cache: &LinkPreviewCache::new(),
///             rate: &PreviewRateLimiter::new(),
///         },
///         now: 0,
///         budget_per_min: 30,
///     },
///     "general".to_string(),
///     "hello world".to_string(),
///     None,
///     Audience::Public,
///     None,
/// )
/// .await
/// .unwrap()
/// .expect("a plain message is not a /fx command");
/// assert!(pending.is_empty());
/// assert_eq!(cmd.ops.len(), 1);
/// # }
/// ```
pub async fn handle_send_message(
    req: MessageRequestCtx<'_>,
    channel: String,
    content: String,
    actor_owner: Option<ActorOwnerRef>,
    audience: Audience,
    system: Option<serde_json::Value>,
) -> Result<Option<(Command, Vec<PendingEnrichment>)>, SendMessageError> {
    let MessageRequestCtx {
        room,
        repo,
        ctx,
        rate,
        vfx_rate,
        preview,
        now,
        budget_per_min,
    } = req;
    if content.trim().is_empty() {
        return Err(SendMessageError::Empty);
    }
    if content.chars().count() > MAX_MESSAGE_CHARS {
        return Err(SendMessageError::TooLong);
    }
    if channel.trim().is_empty() {
        return Err(SendMessageError::Empty);
    }
    if channel.chars().count() > MAX_CHANNEL_CHARS {
        return Err(SendMessageError::TooLong);
    }
    if !rate.check(ctx.user_id, now, budget_per_min) {
        return Err(SendMessageError::RateLimited);
    }
    // Channel membership gate: `channel` selects the per-channel dice
    // `ParseContext` and labels the clients' channel views, so an
    // unregistered channel is refused, not filed. Placed after the flood
    // check so the cheap guard stays ahead of the registry read.
    if !channel_registered(repo, room.world_id, &channel)
        .await
        .map_err(SendMessageError::Data)?
    {
        return Err(SendMessageError::UnknownChannel);
    }
    // Attribution ownership gate: see `validate_actor_owner`'s doc comment.
    // Fail-closed, whole-send: an invalid ref rejects BEFORE any content
    // parsing/sanitization/roll execution runs, exactly like the
    // whisper-recipient validation below. `handle_edit_message` copies
    // `actor_owner` verbatim from the STORED doc, never from the edit
    // request, so this ingest-time gate is the ONLY place attribution is
    // ever chosen — no separate edit-time check is needed.
    if let Some(owner_ref) = &actor_owner {
        validate_actor_owner(repo, room, ctx, owner_ref).await?;
    }
    // `/fx` interception BEFORE `parse_command`: a successful play authors no
    // message document at all; a failure authors the whispered System notice
    // (the same shape `build_roll_error_notice` establishes for `/roll`). Runs
    // after the channel-registered check above so the failure notice files
    // under a valid channel.
    if let Some(result) =
        fx::try_handle_fx(repo, room, ctx, room.world_id, &content, vfx_rate, now).await
    {
        return match result {
            Ok(()) => Ok(None),
            Err(e) => {
                let notice = build_system_error_notice(
                    room.world_id,
                    ctx.user_id,
                    channel,
                    &e.to_string(),
                    now,
                );
                let cmd = room
                    .publish(
                        repo,
                        ctx,
                        vec![Operation::Create { doc: notice }],
                        now,
                        WriteOrigin::Client,
                    )
                    .await
                    .map_err(SendMessageError::Data)?;
                Ok(Some((cmd, Vec::new())))
            }
        };
    }
    // Parse leading command (server-authoritative kind; /w whisper targets).
    let parsed = parse_command(&content);
    // Cap the RAW /w name list BEFORE resolving a single username — resolving
    // first would run one sequential `member_id_by_username` DB round-trip per
    // `@name` token ahead of the cap check, reproducing the exact unbounded
    // per-recipient resource-amplification risk `MAX_WHISPER_RECIPIENTS` exists
    // to prevent (see that constant's doc comment).
    if let Some(AudienceIntent::Whisper(names)) = &parsed.audience_intent {
        if names.len() > MAX_WHISPER_RECIPIENTS {
            return Err(SendMessageError::TooLong);
        }
    }
    // Captured BEFORE `parsed.audience_intent` is consumed below — drives the
    // command-prefix strip on `source` (see build_message_doc call).
    let had_intent = parsed.audience_intent.is_some();
    // Effective audience: an explicit command intent wins; otherwise the
    // `SendMessage` frame's own `audience` field.
    let audience = match parsed.audience_intent {
        Some(intent) => resolve_audience_intent(repo, room.world_id, ctx.user_id, intent).await?,
        None => audience,
    };
    // Re-validate the EFFECTIVE audience (whisper cap + membership) — see
    // `validate_audience`'s doc comment. The cap is ALSO checked above
    // (pre-resolution) for the content-`/w` path specifically; this second
    // check is what actually guards the frame's `audience` argument (which
    // never runs the pre-check above) and stays authoritative for both.
    validate_audience(repo, room.world_id, ctx.user_id, &audience).await?;
    // A command that leaves no message body (e.g. `/w @alice` with no
    // trailing text) must be rejected the same way empty raw content is —
    // the top-level `content.trim().is_empty()` check above only guards the
    // PRE-parse raw string, not the post-parse body.
    if parsed.body.trim().is_empty() {
        return Err(SendMessageError::Empty);
    }
    // Roll stage: `parsed.kind`/an inline `[[...]]`/`[[roll:...]]` span in the
    // body determines whether (part of) the body executes as dice notation
    // before sanitize runs. INVARIANT: exactly ONE message is authored per
    // send attempt — a roll/scan failure authors a `MessageKind::System`
    // notice INSTEAD of the intended message (never in addition), so the
    // flood budget already consumed above stays 1:1 with the attempt.
    // `handle_edit_message` never reaches this stage: a roll's outcome is
    // immutable once sent, and an edit's `[[...]]` spans stay literal text.
    //
    // Resolved ONCE here (not per-branch below) so the link-preview enrich
    // stage below can reuse the same resolution for `previews_enabled()`
    // without a second query. The `kind == Roll` branch below never reads
    // `policy` (a roll's body is executed, not sanitized) — it is resolved
    // and ignored on that path; the hoist is for the shared Normal/Emote
    // sanitize call and the enrich gate, both of which run regardless of
    // whether this attempt turns out to be a roll.
    let policy = resolve_content_policy(repo, room.world_id).await;
    let (mut content_segments, image_urls, ignored_tokens) = if parsed.kind == MessageKind::Roll {
        let dice_ctx = resolve_dice_context(repo, room.world_id, &channel).await;
        // The roll's actor binding: the send's validated `actor_owner` —
        // references resolve against that document's `system` band, or fail
        // `unknown-ref` when nothing is bound.
        let host = match &actor_owner {
            Some(owner_ref) => host::host_for_actor_owner(repo, owner_ref)
                .await
                .map_err(SendMessageError::Data)?,
            None => None,
        };
        let (roll_body, flavor) = rolls::split_roll_flavor(&parsed.body);
        match rolls::execute_roll(roll_body, dice_ctx, host.as_ref()).and_then(|rolled| {
            rolls::ignored_tokens(roll_body, dice_ctx, host.as_ref()).map(|d| (rolled, d))
        }) {
            Ok(((formula, outcome, spec, raw), dropped)) => (
                vec![Segment::RollEmbed {
                    formula,
                    outcome,
                    roll_id: Uuid::new_v4(),
                    spec: Some(Box::new(spec)),
                    raw: Some(Box::new(raw)),
                    recalc_history: None,
                    flavor: flavor.map(str::to_string),
                }],
                Vec::new(),
                dropped,
            ),
            Err(e) => {
                let notice = build_roll_error_notice(room.world_id, ctx.user_id, channel, &e, now);
                return room
                    .publish(
                        repo,
                        ctx,
                        vec![Operation::Create { doc: notice }],
                        now,
                        WriteOrigin::Client,
                    )
                    .await
                    .map(|cmd| Some((cmd, Vec::new())))
                    .map_err(SendMessageError::Data);
            }
        }
    } else {
        // Normal/Emote: delegate to the shared chunk->segment composer. A
        // roll/scan failure authors a whispered System notice instead of the
        // intended message (see the enclosing match's `kind == Roll` arm for
        // the identical pattern); `ComposeError::Inline` cannot occur here
        // (`ScanMode::Execute`).
        let compose_deps = body::ComposeDeps {
            repo,
            world_id: room.world_id,
            channel: &channel,
            actor_owner: actor_owner.as_ref(),
            policy: &policy,
            author: ctx.user_id,
        };
        match body::compose_message(&parsed.body, compose_deps, body::ScanMode::Execute).await {
            Ok((segments, image_urls, dropped)) => (segments, image_urls, dropped),
            Err(body::ComposeError::Data(e)) => return Err(SendMessageError::Data(e)),
            Err(body::ComposeError::Inline) => {
                unreachable!("ComposeError::Inline cannot occur under ScanMode::Execute")
            }
            Err(body::ComposeError::Roll(e)) => {
                let notice = build_roll_error_notice(room.world_id, ctx.user_id, channel, &e, now);
                return room
                    .publish(
                        repo,
                        ctx,
                        vec![Operation::Create { doc: notice }],
                        now,
                        WriteOrigin::Client,
                    )
                    .await
                    .map(|cmd| Some((cmd, Vec::new())))
                    .map_err(SendMessageError::Data);
            }
        }
    };
    // Before the enrich stage, so a refused blind message makes no outbound fetch.
    validate_blind_content(&audience, &content_segments)?;
    let mut pending: Vec<PendingEnrichment> = Vec::new();
    // Link-preview / inline-image enrich stage, for non-Roll bodies only. A successful roll
    // falls through here with `content_segments == [RollEmbed]` (a roll-execution failure
    // returns early with a System notice), so without the `kind != Roll` guard a `/roll` on a
    // preview/image-enabled world would enter `enrich`. A roll body holds only the `RollEmbed`
    // segment and an empty `image_urls`, so `enrich` has nothing to scan there; the guard
    // keeps outbound-fetched content off a roll message whatever the body's shape.
    //
    // The stage runs when href-preview scanning is enabled (`previews_enabled`, which requires
    // `hyperlinks`) or the composer already collected inline image sources (`image_urls`,
    // gated independently on `policy.images()` inside `sanitize`, so a world can enable images
    // without hyperlinks). Otherwise a body with hyperlinks off but images on would collect
    // `image_urls` in vain, since only `enrich` turns them into `PendingEnrichment::InlineImage`
    // jobs. The stage joins its preview fetches before publish, so the message is published with
    // its `LinkPreview` segments appended; the `PendingEnrichment` jobs it returns run after
    // publish.
    if parsed.kind != MessageKind::Roll && (policy.previews_enabled() || !image_urls.is_empty()) {
        pending = link_preview::enrich(
            &mut content_segments,
            link_preview::EnrichDeps {
                world_id: room.world_id,
                repo,
                fetch: preview,
            },
            ctx.user_id,
            now,
            std::time::Instant::now(),
            &image_urls,
            policy.previews_enabled(),
        )
        .await;
    }
    // `source` = raw author input for client edit-prefill, with a parsed audience
    // command prefix STRIPPED — an unmodified resubmit of the prefill must not trip
    // handle_edit_message's AudienceLocked rejection (edit rejects any audience command).
    let source = Some(if had_intent {
        parsed.body.clone()
    } else {
        content.clone()
    });
    let blind = readers_for_audience(
        repo,
        room.world_id,
        ctx.user_id,
        actor_owner.as_ref(),
        &audience,
    )
    .await?;
    let notice_channel = channel.clone();
    let doc = build_message_doc_with_readers(
        room.world_id,
        ctx.user_id,
        MessageDraft {
            channel,
            actor_owner,
            audience,
            kind: parsed.kind,
            content: content_segments,
            source,
            system,
        },
        &blind,
        now,
    );
    let cmd = room
        .publish(
            repo,
            ctx,
            vec![Operation::Create { doc }],
            now,
            WriteOrigin::Client,
        )
        .await
        .map_err(SendMessageError::Data)?;
    // The roll is already published, so a notice that fails to publish is logged and the send
    // still succeeds. `now + 1` sorts the notice after the roll it explains.
    if !ignored_tokens.is_empty() {
        let notice = build_ignored_tokens_notice(
            room.world_id,
            ctx.user_id,
            notice_channel,
            &ignored_tokens,
            now + 1,
        );
        if let Err(e) = room
            .publish(
                repo,
                ctx,
                vec![Operation::Create { doc: notice }],
                now + 1,
                WriteOrigin::Client,
            )
            .await
        {
            tracing::warn!(?e, "ignored-notation notice publish failed");
        }
    }
    Ok(Some((cmd, pending)))
}

/// Server-authoritative message edit: owner-or-GM only, and rewrites ONLY
/// `content`/`kind`/`edited_at` on the stored `/engine` body —
/// `channel`/`user_owner`/`actor_owner`/`audience`/`deleted_at` are copied
/// verbatim from the stored document, never re-derived from the edit
/// request.
///
/// For a NON-WHISPER message, this re-runs the same command-parse + sanitize
/// pipeline `handle_send_message` uses; a `/w` (or any whisper-targeting
/// content) in the edit is rejected as `AudienceLocked` rather than silently
/// retargeting the audience.
///
/// For a WHISPER message, command parsing is skipped entirely — the edit
/// content is treated as the literal body (mirroring `handle_send_message`'s
/// own literal-body treatment of whisper content) and `kind` is left as
/// stored. Without this, re-running `parse_command` on an unmodified prefill
/// resubmit of a stored whisper body could silently mutate `kind` (e.g. a
/// stored "/me waves" body reparsing to `Emote`) or spuriously trip
/// `AudienceLocked` on a literal "/w ..." body — the exact idempotency
/// failure the `source`-strip mechanism exists to prevent, one token deeper.
/// `AudienceLocked` therefore only ever fires for a non-whisper message; a
/// whisper's literal body may legitimately contain "/w ..." text.
///
/// The sole place this function may reach `Room::publish` uses
/// `WriteOrigin::ServerMessageRevision`, the ONLY origin that re-opens the
/// `apply_intent` Update blanket-rejection for a stored `message` doc.
///
/// # Examples
///
/// ```
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::chat::{
///     build_link_preview_client, handle_edit_message, handle_send_message, Audience,
///     LinkPreviewCache, LinkPreviewDeps, MessageRequestCtx, PreviewRateLimiter,
/// };
/// use shadowcat::data::command::{Operation, WriteOrigin};
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::data::world_seed::missing_config_ops;
/// use shadowcat::ws::room::RoomRegistry;
/// use shadowcat::ws::PingRateLimiter;
///
/// # #[tokio::main] async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("W", gm, 0).await.unwrap();
/// let ctx = PermissionContext { user_id: gm, world_role: WorldRole::Gm };
///
/// let registry = RoomRegistry::new();
/// let room = registry.get_or_create(&repo, world.id).await.unwrap().unwrap();
/// room.publish(
///     &repo,
///     &ctx,
///     missing_config_ops(&[], world.id, None, 0),
///     0,
///     WriteOrigin::ConfigSeed,
/// )
/// .await
/// .unwrap();
///
/// let rate = PingRateLimiter::new();
/// let client = build_link_preview_client();
/// let cache = LinkPreviewCache::new();
/// let preview_rate = PreviewRateLimiter::new();
/// let make_req = || MessageRequestCtx {
///     room: &room,
///     repo: &repo,
///     ctx: &ctx,
///     rate: &rate,
///     vfx_rate: &rate,
///     preview: LinkPreviewDeps {
///         client: &client,
///         cache: &cache,
///         rate: &preview_rate,
///     },
///     now: 0,
///     budget_per_min: 30,
/// };
///
/// let (sent, _) = handle_send_message(
///     make_req(),
///     "general".to_string(),
///     "hello world".to_string(),
///     None,
///     Audience::Public,
///     None,
/// )
/// .await
/// .unwrap()
/// .expect("a plain message is not a /fx command");
/// let Operation::Create { doc } = &sent.ops[0] else { unreachable!() };
/// let message_id = doc.id;
///
/// let (edited, _) = handle_edit_message(make_req(), message_id, "goodbye world".to_string())
///     .await
///     .unwrap();
/// assert_eq!(edited.ops.len(), 1);
/// # }
/// ```
pub async fn handle_edit_message(
    req: MessageRequestCtx<'_>,
    message_id: Uuid,
    content: String,
) -> Result<(Command, Vec<PendingEnrichment>), SendMessageError> {
    let MessageRequestCtx {
        room,
        repo,
        ctx,
        rate,
        preview,
        now,
        budget_per_min,
        // An edit never reaches the `/fx` interception, so the VFX bucket goes unread here.
        vfx_rate: _,
    } = req;
    if content.trim().is_empty() {
        return Err(SendMessageError::Empty);
    }
    if content.chars().count() > MAX_MESSAGE_CHARS {
        return Err(SendMessageError::TooLong);
    }
    if !rate.check(ctx.user_id, now, budget_per_min) {
        return Err(SendMessageError::RateLimited);
    }

    let cur = repo
        .get_document(message_id)
        .await
        .map_err(SendMessageError::Data)?
        .ok_or(SendMessageError::NotFound)?;
    if cur.doc_type != MESSAGE_DOC_TYPE {
        return Err(SendMessageError::NotFound);
    }
    // Authorize: message owner OR a GM.
    let is_gm = ctx.world_role == WorldRole::Gm;
    if cur.owner != Some(ctx.user_id) && !is_gm {
        return Err(SendMessageError::Forbidden);
    }

    // A tombstoned message is, from the edit path's perspective, gone: reuse
    // NotFound rather than adding a new variant. Without this, an owner/GM
    // could resurrect `content` (re-indexed into FTS) on a doc whose
    // `deleted_at` marker stays set — simultaneously "deleted" and
    // content-bearing, defeating the soft-delete's content-clearing intent.
    let mut sys: MessageEngine = serde_json::from_value(cur.engine.clone().unwrap_or_default())
        .map_err(|e| SendMessageError::Data(DataError::OpFailed(e.to_string())))?;
    if sys.deleted_at.is_some() {
        return Err(SendMessageError::NotFound);
    }
    // Roll immutability (anti-cheat): a roll's outcome is fixed at send time.
    // This check is UNCONDITIONAL (not gated on audience) because
    // `kind == Roll` + `audience == Whisper` IS reachable: `handle_send_message`
    // always runs `parse_command` on the raw content regardless of which
    // front-door set the audience (the `SendMessage` frame's own `audience`
    // field, or a content `/w`) — a
    // frame `SendMessage{content: "/roll 2d6", audience: Whisper{..}}` parses
    // to `kind: Roll` with no `/w` in the content, so the frame's `Whisper`
    // audience is used verbatim alongside `kind: Roll`. Without this
    // unconditional placement, a whispered roll's audit record could be
    // edited away.
    //
    // A message carrying ANY roll segment is edit-immutable, not just one
    // whose STORED `kind` is `Roll`: a Normal/Emote message's body can embed
    // an inline `[[...]]` roll or a `[[roll:...]]` button mid-text (e.g.
    // "attack! [[1d20]] done"), producing `Segment::RollEmbed`/
    // `Segment::RollButton` entries inside an otherwise-Normal message's
    // `content`. Editing that message's text would otherwise silently erase
    // the executed roll's audit record even though the top-level `kind`
    // check never fires. Delete remains available for any message.
    let has_roll_segment = any_segment(&sys.content, &|seg| {
        matches!(seg, Segment::RollEmbed { .. } | Segment::RollButton { .. })
    });
    if sys.kind == MessageKind::Roll || has_roll_segment {
        return Err(SendMessageError::RollImmutable);
    }

    // A stored WHISPER's literal body may legitimately contain "/w ..." or any
    // other leading command token — `handle_send_message` never parses a
    // whisper's body as a command either (see `source`'s doc comment: a send's
    // `source` for a whisper is the POST-parse body, so an unmodified prefill
    // resubmit is exactly this literal text). Re-parsing it here would silently
    // mutate `kind` (e.g. a stored "/me waves" whisper body re-parsing to
    // `Emote`) or re-trip `AudienceLocked` on a stored "/w ..." literal — the
    // exact failure the `source`/prefill mechanism exists to prevent, one
    // token deeper. Skip parsing entirely for a whisper edit and keep the
    // stored `kind`; the `AudienceLocked` rejection below applies only to
    // non-whisper messages, where a literal "/w ..." body is unexpected.
    let is_whisper = matches!(sys.audience, Audience::Whisper { .. });
    let (kind, body) = if is_whisper {
        (sys.kind, content.clone())
    } else {
        let parsed = parse_command(&content);
        // Audience is frozen on edit — any audience command in an edit is rejected,
        // not applied.
        if parsed.audience_intent.is_some() {
            return Err(SendMessageError::AudienceLocked);
        }
        // Roll immutability: editing content INTO a roll (e.g. a plain message
        // edited to "/roll 1d6") is rejected the same as editing a message
        // that already IS one — no editing-in-to a roll either. An edit's
        // body IS scanned below (`body::compose_message`, `ScanMode::NoExecute`)
        // for `[[...]]` spans -- `[[doc:...]]`/`[[asset:...]]`/`[[roll:...]]`
        // resolve exactly like a send, but an inline `[[formula]]` roll span
        // is refused rather than executed (`ComposeError::Inline`).
        if parsed.kind == MessageKind::Roll {
            return Err(SendMessageError::RollImmutable);
        }
        (parsed.kind, parsed.body)
    };
    if body.trim().is_empty() {
        return Err(SendMessageError::Empty);
    }

    let policy = resolve_content_policy(repo, room.world_id).await;
    // Routed through the SAME chunk->segment composer `handle_send_message`
    // uses, under `ScanMode::NoExecute` -- an edit's `[[...]]`/`[[roll:...]]`
    // spans are recognized (so a `[[doc:...]]`/`[[asset:...]]` link/image span
    // authored in an edit resolves exactly like one authored at send time),
    // but an inline `[[formula]]` roll span is REFUSED (`ComposeError::Inline`
    // -> `RollImmutable` below) rather than executed: a roll's outcome is
    // immutable once sent, and this is the one difference from the send
    // path's `ScanMode::Execute`.
    let compose_deps = body::ComposeDeps {
        repo,
        world_id: room.world_id,
        channel: &sys.channel,
        actor_owner: sys.actor_owner.as_ref(),
        policy: &policy,
        author: sys.user_owner,
    };
    let (mut segments, image_urls) =
        match body::compose_message(&body, compose_deps, body::ScanMode::NoExecute).await {
            // A `NoExecute` compose runs no roll, so it has nothing to report as ignored.
            Ok((segments, image_urls, _)) => (segments, image_urls),
            Err(body::ComposeError::Data(e)) => return Err(SendMessageError::Data(e)),
            Err(body::ComposeError::Inline) => return Err(SendMessageError::RollImmutable),
            // Edits never author a whispered System error notice the way
            // `handle_send_message` does on a scan/roll failure -- an edit's
            // malformed span is reported to the editor directly as a
            // rejected request, not published as a new message.
            Err(body::ComposeError::Roll(e)) => return Err(SendMessageError::Roll(e)),
        };
    // A preview/inline-image is derived, not authored — re-derive on every
    // edit so the card always reflects the CURRENT edited content (never a
    // stale link preview or inline image from before the edit). The
    // roll-immutability checks above already guarantee `kind != Roll` here.
    // See `handle_send_message`'s identical gate for why `image_urls` alone
    // (independent of `previews_enabled`) also triggers this stage.
    let mut pending: Vec<PendingEnrichment> = Vec::new();
    if policy.previews_enabled() || !image_urls.is_empty() {
        pending = link_preview::enrich(
            &mut segments,
            link_preview::EnrichDeps {
                world_id: room.world_id,
                repo,
                fetch: preview,
            },
            ctx.user_id,
            now,
            std::time::Instant::now(),
            &image_urls,
            policy.previews_enabled(),
        )
        .await;
    }

    // Build the revised engine band: new content + kind, edited_at=now;
    // preserve channel/user_owner/actor_owner/audience/deleted_at from the
    // stored doc.
    sys.content = segments;
    sys.kind = kind;
    // Whisper edits skip parsing (body IS the literal content above); non-
    // whisper edits always reject a /w (AudienceLocked, checked above) — either
    // way the full raw content is the correct source here, no strip needed.
    sys.source = Some(content.clone());
    sys.edited_at = Some(now);
    let new_engine = serde_json::to_value(&sys)
        .map_err(|e| SendMessageError::Data(DataError::OpFailed(e.to_string())))?;
    // The edited content may add or drop a secret, so the override set is recomputed from it
    // exactly as `handle_recalc_roll` does.
    let op_failed =
        |e: serde_json::Error| SendMessageError::Data(DataError::OpFailed(e.to_string()));
    let new_overrides =
        serde_json::to_value(message_property_overrides(&sys)).map_err(op_failed)?;
    let old_overrides =
        serde_json::to_value(&cur.permissions.property_overrides).map_err(op_failed)?;

    let op = Operation::Update {
        doc_id: message_id,
        changes: vec![
            FieldChange {
                remove: false,
                path: "/engine".into(),
                old: cur.engine.unwrap_or_default(),
                new: new_engine,
            },
            FieldChange {
                remove: false,
                path: "/permissions/property_overrides".into(),
                old: old_overrides,
                new: new_overrides,
            },
        ],
    };
    room.publish(repo, ctx, vec![op], now, WriteOrigin::ServerMessageRevision)
        .await
        .map(|cmd| (cmd, pending))
        .map_err(SendMessageError::Data)
}

/// Extracts the message doc id a `Command` from `handle_send_message` (a
/// `Create`) or `handle_edit_message` (an `Update`) targeted — the id the
/// post-publish background pipeline republishes against.
///
/// # Examples
///
/// ```
/// use shadowcat::chat::{
///     build_message_doc, command_message_id, Audience, MessageDraft, MessageKind, Segment,
/// };
/// use shadowcat::data::command::{Command, Operation};
///
/// let doc = build_message_doc(
///     uuid::Uuid::new_v4(),
///     uuid::Uuid::new_v4(),
///     MessageDraft {
///         channel: "general".to_string(),
///         actor_owner: None,
///         audience: Audience::Public,
///         kind: MessageKind::Normal,
///         content: vec![Segment::Text { text: "hi".to_string() }],
///         source: None,
///         system: None,
///     },
///     0,
/// );
/// let expected_id = doc.id;
/// let cmd = Command {
///     seq: 1,
///     world_id: uuid::Uuid::new_v4(),
///     author: uuid::Uuid::new_v4(),
///     ts: 0,
///     ops: vec![Operation::Create { doc }],
/// };
/// assert_eq!(command_message_id(&cmd), Some(expected_id));
/// ```
pub fn command_message_id(cmd: &Command) -> Option<Uuid> {
    match cmd.ops.first()? {
        Operation::Create { doc } => Some(doc.id),
        Operation::Update { doc_id, .. } => Some(*doc_id),
        Operation::Delete { .. } | Operation::Move { .. } => None,
    }
}

/// Server-authoritative message soft-delete: owner-or-GM only, a pure
/// tombstone — no command parsing or sanitization runs. Clears `content` and
/// sets `deleted_at`; `channel`/`user_owner`/`actor_owner`/`audience`/`kind`/
/// `edited_at` are left untouched. A non-empty `system` payload is reset to
/// `{}` in the same `Operation::Update`. Like `handle_edit_message`, the write is
/// an `Operation::Update` on `/engine` under `WriteOrigin::ServerMessageRevision`
/// (not a hard `Operation::Delete`) — the doc stays in the sequenced log, so
/// resync and per-recipient redaction both continue to apply to it unchanged.
///
/// Rate-limited like `handle_send_message`/`handle_edit_message`: the OCC
/// pre-image is re-read fresh from the current stored doc on every call
/// (always matches) and `deleted_at` is re-stamped with a fresh `now` each
/// time, so without a flood budget a single owner/GM could repeatedly
/// `DeleteMessage` the same message — each call consuming a real seq number,
/// broadcasting to every world member, and re-writing the FTS index — an
/// unbounded write/broadcast amplification from one cheap authenticated frame.
///
/// # Examples
///
/// ```
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::chat::{
///     build_link_preview_client, handle_delete_message, handle_send_message, Audience,
///     LinkPreviewCache, LinkPreviewDeps, MessageRequestCtx, PreviewRateLimiter,
/// };
/// use shadowcat::data::command::{Operation, WriteOrigin};
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::data::world_seed::missing_config_ops;
/// use shadowcat::ws::room::RoomRegistry;
/// use shadowcat::ws::PingRateLimiter;
///
/// # #[tokio::main] async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("W", gm, 0).await.unwrap();
/// let ctx = PermissionContext { user_id: gm, world_role: WorldRole::Gm };
///
/// let registry = RoomRegistry::new();
/// let room = registry.get_or_create(&repo, world.id).await.unwrap().unwrap();
/// room.publish(
///     &repo,
///     &ctx,
///     missing_config_ops(&[], world.id, None, 0),
///     0,
///     WriteOrigin::ConfigSeed,
/// )
/// .await
/// .unwrap();
///
/// let rate = PingRateLimiter::new();
/// let client = build_link_preview_client();
/// let (sent, _) = handle_send_message(
///     MessageRequestCtx {
///         room: &room,
///         repo: &repo,
///         ctx: &ctx,
///         rate: &rate,
///         vfx_rate: &rate,
///         preview: LinkPreviewDeps {
///             client: &client,
///             cache: &LinkPreviewCache::new(),
///             rate: &PreviewRateLimiter::new(),
///         },
///         now: 0,
///         budget_per_min: 30,
///     },
///     "general".to_string(),
///     "hello world".to_string(),
///     None,
///     Audience::Public,
///     None,
/// )
/// .await
/// .unwrap()
/// .expect("a plain message is not a /fx command");
/// let Operation::Create { doc } = &sent.ops[0] else { unreachable!() };
/// let message_id = doc.id;
///
/// let deleted = handle_delete_message(&room, &repo, &ctx, &rate, message_id, 0, 30)
///     .await
///     .unwrap();
/// assert_eq!(deleted.ops.len(), 1);
/// # }
/// ```
pub async fn handle_delete_message(
    room: &Room,
    repo: &dyn Repository,
    ctx: &PermissionContext,
    rate: &PingRateLimiter,
    message_id: Uuid,
    now: i64,
    budget_per_min: usize,
) -> Result<Command, SendMessageError> {
    if !rate.check(ctx.user_id, now, budget_per_min) {
        return Err(SendMessageError::RateLimited);
    }
    let cur = repo
        .get_document(message_id)
        .await
        .map_err(SendMessageError::Data)?
        .ok_or(SendMessageError::NotFound)?;
    if cur.doc_type != MESSAGE_DOC_TYPE {
        return Err(SendMessageError::NotFound);
    }
    // Authorize: message owner OR a GM (same rule as edit).
    let is_gm = ctx.world_role == WorldRole::Gm;
    if cur.owner != Some(ctx.user_id) && !is_gm {
        return Err(SendMessageError::Forbidden);
    }

    let mut sys: MessageEngine = serde_json::from_value(cur.engine.clone().unwrap_or_default())
        .map_err(|e| SendMessageError::Data(DataError::OpFailed(e.to_string())))?;
    sys.content = Vec::new();
    // Clear alongside content — a retained source would leak deleted content
    // through the envelope (edit-prefill data is otherwise unredacted).
    sys.source = None;
    sys.deleted_at = Some(now);
    let new_engine = serde_json::to_value(&sys)
        .map_err(|e| SendMessageError::Data(DataError::OpFailed(e.to_string())))?;

    let mut changes = vec![FieldChange {
        remove: false,
        path: "/engine".into(),
        old: cur.engine.unwrap_or_default(),
        new: new_engine,
    }];
    // A module payload retained on a deleted message leaks through the envelope exactly as a
    // retained `source` would, so the tombstone clears it with the same Update.
    if cur.system != serde_json::json!({}) {
        changes.push(FieldChange {
            remove: false,
            path: "/system".into(),
            old: cur.system,
            new: serde_json::json!({}),
        });
    }
    let op = Operation::Update {
        doc_id: message_id,
        changes,
    };
    room.publish(repo, ctx, vec![op], now, WriteOrigin::ServerMessageRevision)
        .await
        .map_err(SendMessageError::Data)
}

/// Shared request-scoped dependencies for the GM moderation handlers
/// `handle_recalc_roll` and `handle_revise_audience`: the same
/// room/repo/ctx/rate/now/budget grouping `MessageRequestCtx` uses for
/// `handle_send_message`/`handle_edit_message`, minus `preview` (recalc never
/// touches link-preview enrichment) -- kept as its own struct rather than
/// reusing `MessageRequestCtx` so this call site never threads an unused
/// field. Grouped (instead of nine positional parameters) to stay under
/// `clippy::too_many_arguments` by restructuring the signature, never by
/// suppressing the lint.
///
/// # Examples
///
/// ```
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::chat::RecalcRollRequestCtx;
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::ws::room::RoomRegistry;
/// use shadowcat::ws::PingRateLimiter;
///
/// # #[tokio::main] async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("W", gm, 0).await.unwrap();
/// let ctx = PermissionContext { user_id: gm, world_role: WorldRole::Gm };
/// let registry = RoomRegistry::new();
/// let room = registry.get_or_create(&repo, world.id).await.unwrap().unwrap();
/// let rate = PingRateLimiter::new();
///
/// let req = RecalcRollRequestCtx {
///     room: &room,
///     repo: &repo,
///     ctx: &ctx,
///     rate: &rate,
///     now: 0,
///     budget_per_min: 30,
/// };
/// assert_eq!(req.budget_per_min, 30);
/// # }
/// ```
pub struct RecalcRollRequestCtx<'a> {
    /// The world's room -- the authoritative publish path.
    pub room: &'a Room,
    /// The document repository.
    pub repo: &'a dyn Repository,
    /// The caller's authenticated identity and world role.
    pub ctx: &'a PermissionContext,
    /// The per-user chat flood-budget limiter.
    pub rate: &'a PingRateLimiter,
    /// The moment of this request (used for `recalculated_at`/rate accounting).
    pub now: i64,
    /// The per-user-per-minute flood budget.
    pub budget_per_min: usize,
}

/// Server-authoritative roll correction: GM-only (never owner-or-GM -- see
/// `RecalcRollError::Forbidden`), locates the targeted `RollEmbed` by
/// `roll_id` (never by array index), re-derives it via `dice::recalculate`,
/// and appends an auditable `RecalcEntry` capturing the PRE-recalc
/// `raw`/`outcome` before overwriting them. Reuses
/// `WriteOrigin::ServerMessageRevision` -- the SAME chokepoint
/// `handle_edit_message`/`handle_delete_message` use -- as its third caller.
/// Also writes `/permissions/property_overrides` in the SAME
/// `Operation::Update`, which `apply_intent`'s `ServerMessageRevision` branch
/// admits ONLY at that exact path (see `data::sqlite::apply_intent`'s
/// exact-path admission) -- needed because a freshly-appended
/// `RecalcEntry.previous_raw` pointer must be added to the GM-only override
/// set on every recalc.
///
/// # Examples
///
/// ```
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::chat::{
///     build_link_preview_client, handle_recalc_roll, handle_send_message, Audience,
///     LinkPreviewCache, LinkPreviewDeps, MessageRequestCtx, PreviewRateLimiter,
///     RecalcRollRequestCtx, Segment,
/// };
/// use shadowcat::data::command::{Operation, WriteOrigin};
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::data::world_seed::missing_config_ops;
/// use shadowcat::ws::room::RoomRegistry;
/// use shadowcat::ws::PingRateLimiter;
///
/// # #[tokio::main] async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("W", gm, 0).await.unwrap();
/// let ctx = PermissionContext { user_id: gm, world_role: WorldRole::Gm };
///
/// let registry = RoomRegistry::new();
/// let room = registry.get_or_create(&repo, world.id).await.unwrap().unwrap();
/// room.publish(
///     &repo,
///     &ctx,
///     missing_config_ops(&[], world.id, None, 0),
///     0,
///     WriteOrigin::ConfigSeed,
/// )
/// .await
/// .unwrap();
///
/// let rate = PingRateLimiter::new();
/// let client = build_link_preview_client();
/// let (sent, _) = handle_send_message(
///     MessageRequestCtx {
///         room: &room,
///         repo: &repo,
///         ctx: &ctx,
///         rate: &rate,
///         vfx_rate: &rate,
///         preview: LinkPreviewDeps {
///             client: &client,
///             cache: &LinkPreviewCache::new(),
///             rate: &PreviewRateLimiter::new(),
///         },
///         now: 0,
///         budget_per_min: 30,
///     },
///     "general".to_string(),
///     "/roll 1d6".to_string(),
///     None,
///     Audience::Public,
///     None,
/// )
/// .await
/// .unwrap()
/// .expect("a plain message is not a /fx command");
/// let Operation::Create { doc } = &sent.ops[0] else { unreachable!() };
/// let message_id = doc.id;
/// let engine = doc.engine.clone().unwrap();
/// let content: Vec<Segment> = serde_json::from_value(engine["content"].clone()).unwrap();
/// let Segment::RollEmbed { roll_id, .. } = &content[0] else { unreachable!() };
///
/// let recalc_rate = PingRateLimiter::new();
/// let recalced = handle_recalc_roll(
///     RecalcRollRequestCtx {
///         room: &room,
///         repo: &repo,
///         ctx: &ctx,
///         rate: &recalc_rate,
///         now: 1,
///         budget_per_min: 30,
///     },
///     message_id,
///     *roll_id,
///     vec![shadowcat::dice::RecalcOp::RerollDice(vec![])],
/// )
/// .await
/// .unwrap();
/// let Operation::Update { changes, .. } = &recalced.ops[0] else { unreachable!() };
/// assert_eq!(changes.len(), 2); // /engine and /permissions/property_overrides
/// # }
/// ```
pub async fn handle_recalc_roll(
    req: RecalcRollRequestCtx<'_>,
    message_id: Uuid,
    roll_id: Uuid,
    ops: Vec<RecalcOp>,
) -> Result<Command, RecalcRollError> {
    let RecalcRollRequestCtx {
        room,
        repo,
        ctx,
        rate,
        now,
        budget_per_min,
    } = req;
    if ctx.world_role != WorldRole::Gm {
        return Err(RecalcRollError::Forbidden);
    }
    if !rate.check(ctx.user_id, now, budget_per_min) {
        return Err(RecalcRollError::RateLimited);
    }
    let cur = repo
        .get_document(message_id)
        .await
        .map_err(RecalcRollError::Data)?
        .ok_or(RecalcRollError::NotFound)?;
    if cur.doc_type != MESSAGE_DOC_TYPE {
        return Err(RecalcRollError::NotFound);
    }
    let mut sys: MessageEngine = serde_json::from_value(cur.engine.clone().unwrap_or_default())
        .map_err(|e| RecalcRollError::Data(DataError::OpFailed(e.to_string())))?;

    let target = find_roll_mut(&mut sys.content, roll_id).ok_or(RecalcRollError::RollNotFound)?;

    // Read immutably and clone what's needed, so the mutation
    // below never overlaps a live borrow.
    let (spec_val, raw_val, prev_outcome) = match &*target {
        Segment::RollEmbed {
            spec: Some(s),
            raw: Some(r),
            outcome,
            ..
        } => (s.clone(), r.clone(), outcome.clone()),
        Segment::RollEmbed { .. } => return Err(RecalcRollError::NoStoredState),
        _ => unreachable!("find_roll_mut returns only a Segment::RollEmbed"),
    };

    let seed = rolls::entropy_seed();
    let mut rng = NoiseRng::from_seed(seed);
    let (new_raw, new_outcome) = crate::dice::recalculate(&spec_val, &raw_val, &ops, &mut rng);
    // Setting or removing a die draws as well when the roll has dice that explode or roll again.
    if rng.has_drawn() {
        note_difference(rolls::ROLLS_AGAIN);
    }

    let entry = RecalcEntry {
        ops,
        previous_raw: *raw_val,
        previous_outcome: prev_outcome,
        recalculated_by: ctx.user_id,
        recalculated_at: now,
    };
    if let Segment::RollEmbed {
        raw,
        outcome,
        recalc_history,
        ..
    } = target
    {
        recalc_history.get_or_insert_with(Vec::new).push(entry);
        *raw = Some(Box::new(new_raw));
        *outcome = new_outcome;
    }

    let overrides = message_property_overrides(&sys);
    let new_engine = serde_json::to_value(&sys)
        .map_err(|e| RecalcRollError::Data(DataError::OpFailed(e.to_string())))?;
    let new_overrides_json = serde_json::to_value(&overrides)
        .map_err(|e| RecalcRollError::Data(DataError::OpFailed(e.to_string())))?;
    let old_overrides_json = serde_json::to_value(&cur.permissions.property_overrides)
        .map_err(|e| RecalcRollError::Data(DataError::OpFailed(e.to_string())))?;

    let op = Operation::Update {
        doc_id: message_id,
        changes: vec![
            FieldChange {
                remove: false,
                path: "/engine".into(),
                old: cur.engine.clone().unwrap_or_default(),
                new: new_engine,
            },
            FieldChange {
                remove: false,
                path: "/permissions/property_overrides".into(),
                old: old_overrides_json,
                new: new_overrides_json,
            },
        ],
    };
    room.publish(repo, ctx, vec![op], now, WriteOrigin::ServerMessageRevision)
        .await
        .map_err(RecalcRollError::Data)
}

/// GM-only audience revision of a stored message (reveal or conceal): rewrites
/// `MessageEngine::audience` and the readership fields of the message's
/// `PermissionSet` in ONE `Operation::Update`, so the room's per-recipient
/// egress re-filters the change and a newly admitted recipient receives the
/// whole message as a synthesized Create while an excluded one receives a
/// stub Delete.
///
/// Not owner-or-GM (unlike edit/delete): changing who may read a message is
/// moderation authority, the same GM-only rule `handle_recalc_roll` applies.
/// `handle_edit_message` still freezes `audience`; this is the one deliberate
/// door that changes it.
///
/// The readership fields come from `permissions_for_audience` (the decider
/// `build_message_doc` also calls) keyed on the STORED `MessageEngine::user_owner`,
/// so the author keeps `Owner` through any revision. `roll_property_overrides`
/// is recomputed from the stored content, as recalc does.
///
/// Writes `/engine`, `/permissions/default`, `/permissions/gm_role`,
/// `/permissions/users` and `/permissions/property_overrides` under
/// `WriteOrigin::ServerMessageRevision`; `data::sqlite`'s
/// `authorize_update_change` admits exactly those four `/permissions` paths for
/// that origin on a message doc and nothing else under `/permissions`.
///
/// # Examples
///
/// ```
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::chat::{
///     build_link_preview_client, handle_revise_audience, handle_send_message, Audience,
///     LinkPreviewCache, LinkPreviewDeps, MessageRequestCtx, PreviewRateLimiter,
///     RecalcRollRequestCtx,
/// };
/// use shadowcat::data::command::{Operation, WriteOrigin};
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::data::world_seed::missing_config_ops;
/// use shadowcat::ws::room::RoomRegistry;
/// use shadowcat::ws::PingRateLimiter;
///
/// # #[tokio::main] async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("W", gm, 0).await.unwrap();
/// let ctx = PermissionContext { user_id: gm, world_role: WorldRole::Gm };
///
/// let registry = RoomRegistry::new();
/// let room = registry.get_or_create(&repo, world.id).await.unwrap().unwrap();
/// room.publish(
///     &repo,
///     &ctx,
///     missing_config_ops(&[], world.id, None, 0),
///     0,
///     WriteOrigin::ConfigSeed,
/// )
/// .await
/// .unwrap();
///
/// let rate = PingRateLimiter::new();
/// let client = build_link_preview_client();
/// let (sent, _) = handle_send_message(
///     MessageRequestCtx {
///         room: &room,
///         repo: &repo,
///         ctx: &ctx,
///         rate: &rate,
///         vfx_rate: &rate,
///         preview: LinkPreviewDeps {
///             client: &client,
///             cache: &LinkPreviewCache::new(),
///             rate: &PreviewRateLimiter::new(),
///         },
///         now: 0,
///         budget_per_min: 30,
///     },
///     "general".to_string(),
///     "psst".to_string(),
///     None,
///     Audience::GmOnly,
///     None,
/// )
/// .await
/// .unwrap()
/// .expect("a plain message is not a /fx command");
/// let Operation::Create { doc } = &sent.ops[0] else { unreachable!() };
///
/// let revise_rate = PingRateLimiter::new();
/// let revised = handle_revise_audience(
///     RecalcRollRequestCtx {
///         room: &room,
///         repo: &repo,
///         ctx: &ctx,
///         rate: &revise_rate,
///         now: 1,
///         budget_per_min: 30,
///     },
///     doc.id,
///     Audience::Public,
/// )
/// .await
/// .unwrap();
/// let Operation::Update { changes, .. } = &revised.ops[0] else { unreachable!() };
/// assert_eq!(changes.len(), 5);
/// # }
/// ```
pub async fn handle_revise_audience(
    req: RecalcRollRequestCtx<'_>,
    message_id: Uuid,
    audience: Audience,
) -> Result<Command, SendMessageError> {
    let RecalcRollRequestCtx {
        room,
        repo,
        ctx,
        rate,
        now,
        budget_per_min,
    } = req;
    if ctx.world_role != WorldRole::Gm {
        return Err(SendMessageError::Forbidden);
    }
    if !rate.check(ctx.user_id, now, budget_per_min) {
        return Err(SendMessageError::RateLimited);
    }
    let cur = repo
        .get_document(message_id)
        .await
        .map_err(SendMessageError::Data)?
        .ok_or(SendMessageError::NotFound)?;
    if cur.doc_type != MESSAGE_DOC_TYPE {
        return Err(SendMessageError::NotFound);
    }
    let world_id = match cur.scope {
        Scope::World { world_id } => world_id,
        _ => return Err(SendMessageError::NotFound),
    };
    let mut sys: MessageEngine = serde_json::from_value(cur.engine.clone().unwrap_or_default())
        .map_err(|e| SendMessageError::Data(DataError::OpFailed(e.to_string())))?;
    // A tombstone's corpse is not revivable: same NotFound the edit path uses.
    if sys.deleted_at.is_some() {
        return Err(SendMessageError::NotFound);
    }
    validate_audience(repo, world_id, ctx.user_id, &audience).await?;

    let blind = readers_for_audience(
        repo,
        world_id,
        sys.user_owner,
        sys.actor_owner.as_ref(),
        &audience,
    )
    .await?;
    let (default, gm_role, users) = permissions_for_audience(sys.user_owner, &audience, &blind);
    validate_blind_content(&audience, &sys.content)?;
    sys.audience = audience;
    // After the audience is stored: `message_property_overrides` reads it to decide whether the
    // rolls hide their results.
    let overrides = message_property_overrides(&sys);

    let op_failed =
        |e: serde_json::Error| SendMessageError::Data(DataError::OpFailed(e.to_string()));
    let change = |path: &str, old: serde_json::Value, new: serde_json::Value| FieldChange {
        remove: false,
        path: path.into(),
        old,
        new,
    };
    let perms = &cur.permissions;
    let op = Operation::Update {
        doc_id: message_id,
        changes: vec![
            change(
                "/engine",
                cur.engine.clone().unwrap_or_default(),
                serde_json::to_value(&sys).map_err(op_failed)?,
            ),
            change(
                "/permissions/default",
                serde_json::to_value(perms.default).map_err(op_failed)?,
                serde_json::to_value(default).map_err(op_failed)?,
            ),
            change(
                "/permissions/gm_role",
                serde_json::to_value(perms.gm_role).map_err(op_failed)?,
                serde_json::to_value(gm_role).map_err(op_failed)?,
            ),
            change(
                "/permissions/users",
                serde_json::to_value(&perms.users).map_err(op_failed)?,
                serde_json::to_value(&users).map_err(op_failed)?,
            ),
            change(
                "/permissions/property_overrides",
                serde_json::to_value(&perms.property_overrides).map_err(op_failed)?,
                serde_json::to_value(&overrides).map_err(op_failed)?,
            ),
        ],
    };
    room.publish(repo, ctx, vec![op], now, WriteOrigin::ServerMessageRevision)
        .await
        .map_err(SendMessageError::Data)
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod audience_command_tests;

#[cfg(test)]
mod revise_audience_tests;

#[cfg(test)]
mod secret_tests;

#[cfg(test)]
mod blind_tests;

#[cfg(test)]
mod blind_settings_tests;

#[cfg(test)]
mod link_preview_ingest_tests;

#[cfg(test)]
mod system_payload_tests;

#[cfg(test)]
mod nested_roll_tests;
