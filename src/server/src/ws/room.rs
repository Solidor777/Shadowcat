//! Per-world rooms, ring buffer, registry, and telemetry counters.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two deny attributes below.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::Arc;

use futures_util::future::BoxFuture;
use serde::Serialize;
use tokio::sync::{broadcast, Mutex, RwLock};
use ts_rs::TS;
use uuid::Uuid;

use crate::agent::session::AgentSession;
use crate::checkpoint::{
    AutomaticReason, BackupFault, BackupScope, CheckpointStore, Made, MakeBackup,
    AUTOMATIC_CHECKPOINT_OVER,
};
use crate::commands::call::{current_call, dry_run, note_difference, note_follow_on};
use crate::data::command::{Command, Operation, WriteOrigin};
use crate::data::membership::PermissionContext;
use crate::data::repository::{IntentWrite, Repository};
use crate::data::snapshot::{StoredCommand, WriteTag};
use crate::data::undo_record::UndoKind;
use crate::data::DataError;
use crate::scene::SceneEcs;
use crate::ws::protocol::{EvictionReason, ServerMsg};
use crate::ws::PingRateLimiter;

mod agents;
mod audio_idle;
mod background_audio;
mod follow_ups;
pub(crate) use audio_idle::AudioIdle;
pub use audio_idle::{spawn_audio_sweep, AUDIO_SWEEP_PERIOD};
mod movement;
#[cfg(test)]
pub(crate) use movement::MoveExecution;
#[cfg(test)]
pub(crate) use movement::MovesExecution;
#[cfg(test)]
pub(crate) use movement::SingleMove;
pub(crate) use movement::{
    budget_gate_for_token, door_toggle_wire_message, resolve_budget, BudgetResolution,
    DoorToggleError, MoveRequestInputs, ToggleDoorInputs,
};
mod placement;
pub(crate) use placement::{
    place_effect_wire_message, spawn_placement_expiry_sweep, PlaceEffectError, PlaceEffectInputs,
    PLACEMENT_EXPIRY_PERIOD,
};
mod portal;
pub(crate) use portal::{portal_choice_wire_message, PortalChoiceError};
mod registry;
pub use registry::RoomRegistry;
mod triggers;
pub(crate) use triggers::CombatTriggerTail;
use triggers::{TriggerEffectPlan, TriggerReport, TurnRoundDedup};
mod restore;
pub mod undo;
pub use restore::{ForwardingChange, LeftOut, RestoreOf, RestoreReport, RESTORE_COMMAND_BYTES};

/// What a dry run says of a call that makes a checkpoint.
const CHECKPOINT_FIRST: &str = "the real call makes a checkpoint first";

/// An in-flight token move retained for the duration of its client-side animation.
/// Serves two consumers: the per-token moving lock (`end_ms`) and the egress clip, which
/// reads `frame.mover_vision` as the mover's vision TIMELINE so concurrent moves can be
/// clipped against the recipient's vision at each sample's instant (`ws::move_clip`).
/// INVARIANT: `frame` is the full in-process `ServerMsg::MoveStream` — never a clipped copy.
pub(crate) struct ActiveStream {
    /// The user whose move this is (`MoveStream.mover`).
    pub mover: Uuid,
    /// The scene the token lives in (`MoveStream.scene`).
    pub scene: Uuid,
    /// Server epoch-ms the animation ends; the entry is expired when `now >= end_ms`.
    pub end_ms: i64,
    /// The full unclipped frame.
    pub frame: Arc<ServerMsg>,
}

/// Ring-buffer event cap (hot-resync depth).
const MAX_EVENTS: usize = 1024;
/// Ring-buffer age cap, ms, relative to the newest buffered event.
const MAX_AGE_MS: i64 = 5 * 60 * 1000;
/// Tokio broadcast channel capacity; a receiver farther behind than this lags
/// out and resyncs from the ring/log tiers.
const BROADCAST_CAPACITY: usize = 256;

/// Recent `Event` frames for hot resync, bounded by count and age. Age is
/// measured relative to the newest buffered event's `ts`.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::room::RingBuffer;
///
/// // `push`/`range_from` are crate-internal (`Room` is the sole owner, behind
/// // `Mutex<RingBuffer>`); externally only construction is observable.
/// let _ring = RingBuffer::default();
/// ```
pub struct RingBuffer {
    /// Buffered frames, ascending seq; every entry is a `RoomEvent::Event`.
    events: VecDeque<RoomEvent>,
}

impl RingBuffer {
    /// An empty buffer.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RingBuffer;
    ///
    /// // `push`/`range_from` are crate-internal; externally only construction
    /// // is observable (see `Room`, the sole owner, for the buffer in use).
    /// let _ring = RingBuffer::new();
    /// ```
    pub fn new() -> Self {
        Self {
            events: VecDeque::new(),
        }
    }

    /// Append an `Event` frame and prune by count then age.
    pub(crate) fn push(&mut self, msg: RoomEvent) {
        debug_assert!(msg.event_seq().is_some(), "only Event frames are buffered");
        self.events.push_back(msg);
        while self.events.len() > MAX_EVENTS {
            self.events.pop_front();
        }
        if let Some(newest) = self.events.back().and_then(|m| m.event_ts()) {
            while let Some(oldest) = self.events.front().and_then(|m| m.event_ts()) {
                if newest - oldest > MAX_AGE_MS {
                    self.events.pop_front();
                } else {
                    break;
                }
            }
        }
    }

    /// Events with `seq >= from_seq`, but only when the whole requested range is
    /// still resident (oldest buffered seq <= from_seq). Otherwise `None` so the
    /// caller falls back to the durable `events_since` cold tier. An empty buffer
    /// returns `None` (cannot prove residency).
    pub(crate) fn range_from(&self, from_seq: i64) -> Option<Vec<RoomEvent>> {
        match self.events.front().and_then(|m| m.event_seq()) {
            Some(oldest) if oldest <= from_seq => Some(
                self.events
                    .iter()
                    .filter(|m| m.event_seq().map(|s| s >= from_seq).unwrap_or(false))
                    .cloned()
                    .collect(),
            ),
            _ => None,
        }
    }
}

impl Default for RingBuffer {
    fn default() -> Self {
        Self::new()
    }
}

/// Internal broadcast/ring element `Room` fans out on `Room.tx` and buffers in `RingBuffer`.
/// Never serialized to the wire — the client-facing `ServerMsg` (including its own `Event`
/// variant) is untouched by this type's existence. Distinguishes a `StoredCommand`-carrying
/// broadcast (the only case needing the commit-time redaction snapshot) from every OTHER
/// `ServerMsg` variant `Room` broadcasts (pings, presence, `MoveStream`, ...), which pass
/// through unchanged.
#[derive(Debug, Clone)]
pub(crate) enum RoomEvent {
    /// A committed command awaiting per-recipient redaction and reduction to a plain wire
    /// `ServerMsg::Event` at send time.
    Event(Arc<StoredCommand>),
    /// Any other broadcast `ServerMsg`, forwarded unchanged.
    Other(Arc<ServerMsg>),
}

impl RoomEvent {
    /// seq of an `Event` variant, else `None`. Mirrors `ServerMsg::event_seq`.
    pub(crate) fn event_seq(&self) -> Option<i64> {
        match self {
            RoomEvent::Event(stored) => Some(stored.command.seq),
            RoomEvent::Other(msg) => msg.event_seq(),
        }
    }

    /// server-stamped ts of an `Event` variant, else `None`. Mirrors `ServerMsg::event_ts`.
    pub(crate) fn event_ts(&self) -> Option<i64> {
        match self {
            RoomEvent::Event(stored) => Some(stored.command.ts),
            RoomEvent::Other(msg) => msg.event_ts(),
        }
    }
}

/// Per-room telemetry counters (lock-free).
///
/// # Examples
///
/// ```
/// use shadowcat::ws::room::RoomStats;
/// use std::sync::atomic::Ordering;
///
/// let stats = RoomStats::default();
/// assert_eq!(stats.connections.load(Ordering::Relaxed), 0);
/// stats.connections.fetch_add(1, Ordering::Relaxed);
/// assert_eq!(stats.connections.load(Ordering::Relaxed), 1);
/// ```
#[derive(Default)]
pub struct RoomStats {
    /// Live connection count.
    pub connections: AtomicI64,
    /// Sequenced events published since room creation.
    pub events_published: AtomicU64,
    /// Client-reported sequence gaps.
    pub gaps_detected: AtomicU64,
    /// Resyncs served from the ring buffer.
    pub resyncs_hot: AtomicU64,
    /// Resyncs served from the persisted log.
    pub resyncs_cold: AtomicU64,
    /// Frames dropped on lagging receivers (they resync afterward).
    pub lagged_drops: AtomicU64,
}

/// Serializable snapshot of a room's telemetry for the admin debug endpoint.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::room::RoomStatsSnapshot;
///
/// let snap = RoomStatsSnapshot {
///     world_id: uuid::Uuid::nil(),
///     connections: 1,
///     current_seq: 5,
///     events_published: 5,
///     gaps_detected: 0,
///     resyncs_hot: 0,
///     resyncs_cold: 0,
///     lagged_drops: 0,
/// };
/// assert_eq!(snap.current_seq, 5);
/// ```
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct RoomStatsSnapshot {
    /// The room's world.
    pub world_id: Uuid,
    /// Live connection count at snapshot time.
    pub connections: i64,
    /// The room's committed seq at snapshot time.
    pub current_seq: i64,
    /// Sequenced events published since room creation.
    pub events_published: u64,
    /// Client-reported sequence gaps.
    pub gaps_detected: u64,
    /// Resyncs served from the ring buffer.
    pub resyncs_hot: u64,
    /// Resyncs served from the persisted log.
    pub resyncs_cold: u64,
    /// Frames dropped on lagging receivers.
    pub lagged_drops: u64,
}

/// A per-world fan-out room. The `broadcast` channel is intentionally lossy —
/// a lagging receiver gets `Lagged(n)` and resyncs from the ring/log tiers.
///
/// # Examples
///
/// ```
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::ws::room::RoomRegistry;
///
/// # #[tokio::main]
/// # async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
/// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
///
/// // `Room::new` is private; `RoomRegistry::get_or_create` is the sole public
/// // constructor, hydrating the room from persisted world/scene state.
/// let room = RoomRegistry::new()
///     .get_or_create(&repo, world.id)
///     .await
///     .unwrap()
///     .unwrap();
/// assert_eq!(room.world_id, world.id);
/// # }
/// ```
pub struct Room {
    /// The world this room fans out for.
    pub world_id: Uuid,
    /// The lossy broadcast sender every connection subscribes to.
    tx: broadcast::Sender<RoomEvent>,
    /// Hot-resync tier (recent events, count/age bounded).
    ring: Mutex<RingBuffer>,
    /// Serializes publishes so seq order equals broadcast order.
    publish_guard: Mutex<()>,
    /// The room's committed sequence watermark.
    current_seq: AtomicI64,
    /// The derived, in-memory scene read-model (vision/movement source).
    scene: RwLock<SceneEcs>,
    /// Telemetry counters.
    pub stats: RoomStats,
    /// Per-token in-flight registry doubling as the moving lock: token → `ActiveStream`.
    /// Expired when `now_millis() >= end_ms` (lazy expiry, no timer); expired/absent entries
    /// are treated as available. Updated by `execute_move` after a successful commit. Also
    /// serves `mover_streams`/`concurrent_streams`, which read `ActiveStream.frame` as the
    /// mover's vision timeline for the egress clip.
    moving: Mutex<HashMap<Uuid, ActiveStream>>,
    /// Per-user resync floor: user_id → this room's `current_seq` at their most recent
    /// cold-start `ClientMsg::Hello(HelloInput { last_seq: None })`. When `resync_floor_enforced`,
    /// an explicit `ResyncRequest.from_seq` is clamped to never go below `floor + 1` for
    /// that user — this is what bounds "any member can request the entire world history
    /// unvalidated". In-memory only: a server restart or room eviction resets it, which
    /// only ever WIDENS the bound back toward the fully-open behavior (never narrows it
    /// below a value a client legitimately established), and self-heals as clients send a
    /// fresh `Hello` on reconnect. Never persisted to the database — deliberately out of
    /// scope: the floor only needs to survive for the lifetime of the room, exactly like
    /// `moving`.
    session_floors: Mutex<HashMap<Uuid, i64>>,
    /// Per-user live connection count in this room, driving the 0<->1 presence-transition
    /// broadcast (`ServerMsg::Presence`). Derived, in-memory only, cleared with the room: there
    /// is no separate online list: `presence_online` reads this map for the `Welcome` snapshot.
    /// A `std::sync::Mutex` because the guard is never held across an
    /// `.await` and `presence_connect`/`presence_disconnect` are synchronous. Parallels
    /// `RoomStats::connections` without replacing it: `reap_if_empty` still reads that
    /// aggregate.
    presence: std::sync::Mutex<HashMap<Uuid, u32>>,
    /// The programs at work in this room, one session per key. The guard is never held across an
    /// `.await`. Cleared with the room, which stays open while there is one (`reap_if_empty`).
    agents: std::sync::Mutex<Vec<Arc<AgentSession>>>,
    /// Whether the world is playing sound for somebody (`audio_idle`'s `AudioIdle`), which drives
    /// the stop after the world sits empty and the restart on the next entry. In-memory only.
    audio_idle: std::sync::Mutex<AudioIdle>,
    /// Per-user count of evictions (`revoke`) this room has issued. A connection reads its user's
    /// count before it resolves its role and ends once the count differs, so an eviction takes
    /// effect without the connection reading the `ServerMsg::Evicted` frame, which a stalled or
    /// lagging egress task can miss and a connection that has not yet subscribed never receives.
    /// A `std::sync::Mutex` because the guard is never held across an `.await`.
    eviction_epochs: std::sync::Mutex<HashMap<Uuid, u64>>,
    /// Count of evictions of every connection to this room at once (`evict_all`). `eviction_epoch`
    /// adds it to the user's own count, so every connection that joined earlier ends at its next
    /// count check.
    all_evictions: AtomicU64,
    /// Client frames the connections' readers have taken off their sockets. Read only by the
    /// tab-close tests, which close a client once the server process holds every frame it sent.
    #[cfg(test)]
    pub(crate) frames_read: AtomicU64,
    /// Whether an explicit `ClientMsg::ResyncRequest` is clamped against `resync_floor`
    /// (`ws::conn`'s `Egress::Resync` handler reads this via `Room::resync_floor_enforced`
    /// — the internal `Lagged`-driven auto-resync deliberately does NOT consult it, since
    /// that path replays from a connection's own live-tracked watermark, not an untrusted
    /// client-supplied `from_seq`). `true` for every production `RoomRegistry` constructor:
    /// the client unconditionally sends a cold-start `Hello { last_seq: None }` as the first
    /// frame on every socket open (`WsClient`'s `open()`), so every connection this room ever
    /// sees establishes its floor before it could plausibly send a `ResyncRequest`.
    resync_floor_enforced_flag: bool,
    /// Per-user VFX one-shot budget for trigger-fired plays (`fire_region_triggers`'s Teleport
    /// arm) — the SAME `Arc<PingRateLimiter>` instance `RoomRegistry::vfx_rate` hands to
    /// `WsState::vfx_rate`, so a portal's carried VFX draws from the identical bucket the raw
    /// `ClientMsg::PlayVfx` frame and `/fx` already share, rather than a parallel unthrottled
    /// path (never-fork: one validation+authz/budget source per one-shot family).
    vfx_rate: Arc<PingRateLimiter>,
    /// Ephemeral per-combat once-per-turn/round region-trigger dedup —
    /// `fire_turn_round_triggers`'s seen-set, the SAME seen-set shape
    /// `combat::transition`'s per-sweep recovery dedup keeps, living
    /// room-side because the (combatant, region, trigger) identity it keys
    /// on only exists at the firing pass (the pure transition never sees
    /// regions). Never persisted: a restart clears it, which can only
    /// re-permit a fire — the same accepted ephemeral-table residual class
    /// as `SceneEcs::region_membership` and `Room::moving`. `Mutex`, never
    /// locked across an `.await`... the firing pass holds `publish_guard`,
    /// which serializes every updater anyway.
    turn_round_dedup: Mutex<HashMap<Uuid, TurnRoundDedup>>,
    /// Pending portal offers, one per token (`ws::room::portal`): token id → its live offer. Held
    /// in memory only, because an offer is a moment: a restart drops it and `OpenPortal` recovers
    /// it. A `std::sync::Mutex` never held across an `.await`; every writer also holds
    /// `publish_guard`, which makes an answer's validate-then-consume atomic.
    portal_offers: std::sync::Mutex<HashMap<Uuid, portal::PortalOffer>>,
    /// Where the checkpoint before a large change is made; without it none is made.
    checkpoints: Option<Arc<CheckpointStore>>,
}

impl Room {
    /// A room seeded at `seed_seq` with a hydrated scene read-model.
    ///
    /// # Examples
    ///
    /// ```text
    /// RoomRegistry::get_or_create hydrates and constructs rooms; never build one directly.
    /// ```
    fn new(
        world_id: Uuid,
        seed_seq: i64,
        scene: SceneEcs,
        broadcast_capacity: usize,
        resync_floor_enforced: bool,
        vfx_rate: Arc<PingRateLimiter>,
        checkpoints: Option<Arc<CheckpointStore>>,
    ) -> Self {
        let (tx, _rx) = broadcast::channel(broadcast_capacity);
        Self {
            world_id,
            tx,
            ring: Mutex::new(RingBuffer::new()),
            publish_guard: Mutex::new(()),
            current_seq: AtomicI64::new(seed_seq),
            scene: RwLock::new(scene),
            stats: RoomStats::default(),
            moving: Mutex::new(HashMap::new()),
            session_floors: Mutex::new(HashMap::new()),
            presence: std::sync::Mutex::new(HashMap::new()),
            agents: std::sync::Mutex::default(),
            audio_idle: std::sync::Mutex::new(AudioIdle::Stopped),
            eviction_epochs: std::sync::Mutex::new(HashMap::new()),
            all_evictions: AtomicU64::new(0),
            #[cfg(test)]
            frames_read: AtomicU64::new(0),
            resync_floor_enforced_flag: resync_floor_enforced,
            vfx_rate,
            turn_round_dedup: Mutex::new(HashMap::new()),
            portal_offers: std::sync::Mutex::new(HashMap::new()),
            checkpoints,
        }
    }

    /// Read access to the derived scene ECS for the per-connection derived
    /// recompute. Writes happen only in `publish` under `publish_guard`.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::ws::room::RoomRegistry;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let room = RoomRegistry::new()
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// // A freshly hydrated world has no scene documents yet.
    /// assert!(room.scene().read().await.scene_grid_sizes().is_empty());
    /// # }
    /// ```
    pub fn scene(&self) -> &RwLock<SceneEcs> {
        &self.scene
    }

    /// Subscribe to live frames; also returns the room's current seq so a joiner
    /// knows whether it needs to resync.
    pub(crate) fn subscribe(&self) -> (broadcast::Receiver<RoomEvent>, i64) {
        (
            self.tx.subscribe(),
            self.current_seq.load(Ordering::Acquire),
        )
    }

    /// The room's committed sequence watermark.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::ws::room::RoomRegistry;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let room = RoomRegistry::new()
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// // Seeded from the freshly created world's own seq.
    /// assert_eq!(room.current_seq(), 0);
    /// # }
    /// ```
    pub fn current_seq(&self) -> i64 {
        self.current_seq.load(Ordering::Acquire)
    }

    /// Broadcast a non-sequenced, out-of-band frame (e.g. AssetChanged). Unlike
    /// `publish`, it does NOT push to the ring or bump `current_seq`, so a
    /// lagging receiver that resyncs from the ring/log never replays it, and it
    /// also drops when there are no receivers. DELIVERY IS NOT GUARANTEED — a
    /// dropped `AssetChanged` frame is reconciled opportunistically instead: the
    /// frame carries the asset's authoritative `version`, and `AssetResolver.reconcile`
    /// re-syncs any uuid still stale the next time a listing (e.g. `Assets`'s
    /// own `reload`) fetches the true value.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::ws::protocol::ServerMsg;
    /// use shadowcat::ws::room::RoomRegistry;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let room = RoomRegistry::new()
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// // Out-of-band: never bumps `current_seq`, unlike `publish`.
    /// room.broadcast_aux(ServerMsg::Ping);
    /// assert_eq!(room.current_seq(), 0);
    /// # }
    /// ```
    pub fn broadcast_aux(&self, msg: ServerMsg) {
        self.broadcast_aux_shared(std::sync::Arc::new(msg));
    }

    /// Broadcast an already-shared out-of-band frame (see `broadcast_aux`). A dry run only records it.
    pub(crate) fn broadcast_aux_shared(&self, msg: Arc<ServerMsg>) {
        if let Some(call) = current_call() {
            call.note(|report| report.frames.push(msg.clone()));
        }
        if dry_run() {
            return;
        }
        let _ = self.tx.send(RoomEvent::Other(msg));
    }

    /// The one authoritative write path: authorize/validate/sequence `ops`
    /// through `apply_intent`, append to the ring, and broadcast — serialized
    /// per world by `publish_guard` so broadcast order equals seq order. The
    /// committed command carries no intent id (see `publish_intent` for one that does). A rejected intent returns its
    /// `DataError` without consuming a seq or broadcasting. `origin` is
    /// forwarded to `apply_intent` to gate the message-Update exemption; every
    /// caller other than the server's own edit/delete revision path passes
    /// `WriteOrigin::Client`.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::command::{Operation, WriteOrigin};
    /// use shadowcat::data::document::{Document, PermissionSet, Scope, WorldRole};
    /// use shadowcat::data::membership::PermissionContext;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::ws::room::RoomRegistry;
    /// use uuid::Uuid;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let ctx = PermissionContext {
    ///     user_id: gm,
    ///     world_role: WorldRole::Gm,
    /// };
    /// let room = RoomRegistry::new()
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// let doc = Document {
    ///     id: Uuid::new_v4(),
    ///     scope: Scope::World { world_id: world.id },
    ///     // A client-only doc_type (opaque `system` band, no `engine` body required).
    ///     doc_type: "item".into(),
    ///     schema_version: 1,
    ///     name: Some("example".into()),
    ///     source: None,
    ///     base: None,
    ///     owner: None,
    ///     permissions: PermissionSet::default(),
    ///     embedded: Default::default(),
    ///     parent_id: None,
    ///     engine: None,
    ///     system: serde_json::json!({}),
    ///     created_at: 0,
    ///     updated_at: 0,
    /// };
    /// let cmd = room
    ///     .publish(&repo, &ctx, vec![Operation::Create { doc }], 0, WriteOrigin::Client)
    ///     .await
    ///     .unwrap();
    /// assert_eq!(cmd.seq, 1);
    /// assert_eq!(room.current_seq(), 1);
    /// # }
    /// ```
    pub async fn publish(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        ops: Vec<Operation>,
        ts: i64,
        origin: WriteOrigin,
    ) -> Result<Command, DataError> {
        self.publish_correlated(repo, ctx, ops, ts, origin, WriteTag::default())
            .await
    }

    /// `publish` for a client intent: the committed event reaches its author carrying
    /// `intent_id`, so the author's client confirms exactly the prediction that caused it. Every
    /// other behavior is `publish`'s.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::command::{Operation, WriteOrigin};
    /// use shadowcat::data::document::{Document, PermissionSet, Scope, WorldRole};
    /// use shadowcat::data::membership::PermissionContext;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::ws::room::RoomRegistry;
    /// use uuid::Uuid;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let ctx = PermissionContext {
    ///     user_id: gm,
    ///     world_role: WorldRole::Gm,
    /// };
    /// let room = RoomRegistry::new()
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    /// let doc = Document {
    ///     id: Uuid::new_v4(),
    ///     scope: Scope::World { world_id: world.id },
    ///     doc_type: "item".into(),
    ///     schema_version: 1,
    ///     name: Some("example".into()),
    ///     source: None,
    ///     base: None,
    ///     owner: None,
    ///     permissions: PermissionSet::default(),
    ///     embedded: Default::default(),
    ///     parent_id: None,
    ///     engine: None,
    ///     system: serde_json::json!({}),
    ///     created_at: 0,
    ///     updated_at: 0,
    /// };
    /// let cmd = room
    ///     .publish_intent(&repo, &ctx, Uuid::new_v4(), vec![Operation::Create { doc }], 0, WriteOrigin::Client)
    ///     .await
    ///     .unwrap();
    /// assert_eq!(cmd.seq, 1);
    /// # }
    /// ```
    pub async fn publish_intent(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        intent_id: Uuid,
        ops: Vec<Operation>,
        ts: i64,
        origin: WriteOrigin,
    ) -> Result<Command, DataError> {
        let tag = WriteTag {
            intent_id: Some(intent_id),
            undo: Some(UndoKind::Own),
            ..WriteTag::default()
        };
        self.publish_correlated(repo, ctx, ops, ts, origin, tag)
            .await
    }

    /// The write rules a non-GM's own document change meets beyond the store's rights: a token's
    /// position never changes (a move is a request, `execute_move`), a token turns only under its
    /// lock and the scene's turn rule (`rotation_refusal`), and a token is made only in a cell the
    /// person sees or has seen as the scene's movement rule says. `publish_correlated` runs it on
    /// every intent, and an undo of a person's own change runs it on what it writes. A GM passes.
    ///
    /// # Examples
    ///
    /// ```text
    /// room.player_write_gate(repo, ctx, &ops).await?; // Err(DataError::Forbidden) on a refusal
    /// ```
    pub(crate) async fn player_write_gate(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        ops: &[Operation],
    ) -> Result<(), DataError> {
        if ctx.world_role != crate::data::document::WorldRole::Gm {
            // Pending Revealed-mode checks deferred past the ECS read borrow: (scene_id,
            // cells, visible_set). Revealed mode requires an async get_explored call which
            // cannot occur while holding the scene read lock.
            type CellSet = std::collections::BTreeSet<(i32, i32)>;
            let mut revealed_pending: Vec<(
                uuid::Uuid,
                String,
                CellSet,
                CellSet,
                crate::scene::GridKind,
                uuid::Uuid,
            )> = Vec::new();
            // The Create placement gate's mask (`visible_cells_cached`) resolves observer-vision
            // source admission through `resolve_access_world`, which reads the world's capability
            // grants — an await, which must not run under the scene read guard below. Fetched
            // once, ahead of the guard, and only when this batch contains a token Create (which
            // reads the mask) or a token rotation write under the `OwnTurn` rule (which resolves
            // the caller's standing on the token's combatant); every other batch skips the fetch.
            let needs_world_defaults = self.batch_needs_world_defaults(ops).await;
            let world_defaults = if needs_world_defaults {
                Some(repo.world_cap_defaults(self.world_id).await?)
            } else {
                None
            };
            {
                let scene = self.scene.read().await;
                // Memoize the visible mask per (scene, leniency, mover level) within this publish
                // so a batch of same-floor Creates in the same scene does not recompute the mask
                // per token — level is part of the key because the mask is now level-scoped to
                // each placed token's own floor.
                let mut visible_cache: std::collections::HashMap<
                    (uuid::Uuid, bool, String),
                    std::collections::BTreeSet<(i32, i32)>,
                > = std::collections::HashMap::new();
                for op in ops {
                    if let Operation::Update { doc_id, changes } = op {
                        // A non-GM may not CHANGE a token's position. Gated movement is request-only and
                        // server-executed (`ClientMsg::MoveRequest` → `execute_move`), the only path that can
                        // gate each step, arrest a token partway, and stream the authoritative trajectory. A
                        // client-authored position write can do none of those, so it is refused rather than
                        // validated — strictly stricter than the traversal gate this replaces, leaving
                        // `execute_move` the SOLE implementation of the per-cell traversal decision.
                        //
                        // `token_move` yields (scene, committed_start, post_image_end) over the whole /engine
                        // band with all changes applied in array order, so a wholesale `/engine` write or
                        // duplicate `/engine/x` entries cannot present a safe target while committing a moved
                        // one. It does NOT itself test whether the position changed, so the comparison is here:
                        // a write that re-states the same coordinates is not a move. Bitwise inequality, not an
                        // epsilon window — an epsilon would grant a free sub-threshold teleport per op.
                        //
                        // GMs are exempt: a GM places a token where they choose, walls included.
                        if let Some((_, a0, a1)) = scene.token_move(*doc_id, changes) {
                            if a0 != a1 {
                                return Err(DataError::Forbidden);
                            }
                        }
                        // A non-GM rotation write is refused by the one rotation predicate
                        // (`rotation_refusal`): the token's `lock_rotation`, then the scene's
                        // turn rule. The auto-rotate `FieldChange` of `execute_move` never
                        // passes through here (it commits through `commit_ops_locked`).
                        if let Some(w) = scene.token_rotation_write(*doc_id, changes) {
                            if w.rotation_changed {
                                let rule = scene.resolve_scene(w.scene).facing_turn_rule;
                                let standing =
                                    if rule == crate::data::engine::FacingTurnRule::OwnTurn {
                                        // Fail closed: the defaults were fetched for every batch
                                        // holding an `OwnTurn` rotation write, so `None` cannot occur.
                                        let Some(wd) = world_defaults.as_ref() else {
                                            return Err(DataError::Forbidden);
                                        };
                                        scene.token_turn_standing(w.scene, *doc_id, ctx, wd)
                                    } else {
                                        crate::scene::rotation_gate::TurnStanding::Unconstrained
                                    };
                                if crate::scene::rotation_gate::rotation_refusal(
                                    w.locked, rule, standing,
                                )
                                .is_some()
                                {
                                    return Err(DataError::Forbidden);
                                }
                            }
                        }
                    }
                    if let Operation::Create { doc } = op {
                        // A created token's position is authorized against the SAME mask
                        // accessor the movement gate used. Placement was ungated on the
                        // reasoning that `core:create` is privileged, but a world can grant
                        // it to Player via `WorldCapDefaults::role_has`, and placing a token in an
                        // unseen cell reveals that area through the new token's own vision —
                        // a strictly larger capability than the movement refused above.
                        // Center-cell only: a placement is a point, not a traversal.
                        if doc.doc_type != "token" {
                            continue;
                        }
                        let Some(scene_id) = doc.parent_id else {
                            continue;
                        };
                        let Some(eng) = doc.engine.as_ref().and_then(|v| {
                            serde_json::from_value::<crate::data::engine::TokenEngine>(v.clone())
                                .ok()
                        }) else {
                            return Err(DataError::Forbidden); // unparseable engine ⇒ fail closed
                        };
                        if !eng.x.is_finite() || !eng.y.is_finite() {
                            return Err(DataError::Forbidden);
                        }
                        // Scene-existence refusal (parity axis 6): an absent entry means no
                        // scene document, so no authored cell size exists to index the mask
                        // against.
                        let Some(cell) = scene.scene_grid_sizes().get(&scene_id).copied() else {
                            return Err(DataError::Forbidden);
                        };
                        let settings = scene.resolve_scene(scene_id);
                        let lenient = settings.partial_cell_leniency;
                        let target = scene
                            .resolve_grid_shape(scene_id, cell)
                            .cell_of((eng.x, eng.y));
                        // The placed token's OWN elevation decides which level's mask/explored
                        // memory the placement gate consults — a mask/explored source on another
                        // floor of the same scene must not admit or reveal a cell on this one.
                        let placed_elevation =
                            crate::scene::elevation::elevation_or_ground(eng.elevation);
                        let level = crate::scene::elevation::level_of(
                            &scene.scene_levels(scene_id),
                            placed_elevation,
                        )
                        .map(|l| l.id.clone())
                        .unwrap_or_default();
                        // Guaranteed `Some`: reaching this point means this op is a token Create
                        // with a parent, which is exactly what `needs_world_defaults` scanned for.
                        // Fail closed rather than defaulting an authority input.
                        let Some(wd) = world_defaults.as_ref() else {
                            return Err(DataError::Forbidden);
                        };
                        match settings.movement_restriction {
                            crate::scene::MovementRestriction::Unrestricted => {}
                            crate::scene::MovementRestriction::Visible => {
                                let mask = visible_cache
                                    .entry((scene_id, lenient, level.clone()))
                                    .or_insert_with(|| {
                                        scene.visible_cells_cached(
                                            ctx.user_id,
                                            ctx.world_role,
                                            wd,
                                            scene_id,
                                            lenient,
                                            placed_elevation,
                                        )
                                    });
                                if !mask.contains(&target) {
                                    return Err(DataError::Forbidden);
                                }
                            }
                            crate::scene::MovementRestriction::Revealed => {
                                let mask = visible_cache
                                    .entry((scene_id, lenient, level.clone()))
                                    .or_insert_with(|| {
                                        scene.visible_cells_cached(
                                            ctx.user_id,
                                            ctx.world_role,
                                            wd,
                                            scene_id,
                                            lenient,
                                            placed_elevation,
                                        )
                                    })
                                    .clone();
                                // Explored needs an async fetch, which must not run under the
                                // scene read guard — defer exactly as the movement gate did. The
                                // grid kind is captured here, under the same guard `settings` was
                                // resolved in, since decoding runs after the guard is dropped.
                                // The placed token's OWN level decides which level's explored
                                // memory unions in: explored is keyed per level, and the cell
                                // being admitted sits on the new token's floor.
                                revealed_pending.push((
                                    scene_id,
                                    level,
                                    [target].into_iter().collect(),
                                    mask,
                                    settings.grid_kind,
                                    crate::scene::explored::explored_fog_key(
                                        settings.fog_pooling,
                                        ctx.user_id,
                                    ),
                                ));
                            }
                        }
                    }
                }
            } // scene read guard dropped here — safe to await

            // Memoize the explored blob per (scene, level): a batch of Revealed moves in the same
            // scene (e.g. multi-waypoint) must not issue N DB round-trips. Pattern mirrors
            // visible_cache above. Fail closed: error or missing blob → empty set (visible-only).
            let mut explored_cache: std::collections::HashMap<
                (uuid::Uuid, String),
                crate::scene::explored::ExploredSet,
            > = std::collections::HashMap::new();
            for (scene_id, level, move_cells, visible, grid_kind, explored_key) in revealed_pending
            {
                let explored = match explored_cache.entry((scene_id, level.clone())) {
                    std::collections::hash_map::Entry::Occupied(e) => e.into_mut(),
                    std::collections::hash_map::Entry::Vacant(e) => {
                        let set = match repo.get_explored(scene_id, &level, explored_key).await {
                            Ok(Some(blob)) => {
                                crate::scene::explored::ExploredSet::from_bytes(&blob, grid_kind)
                            }
                            _ => crate::scene::explored::ExploredSet::new(),
                        };
                        e.insert(set)
                    }
                };
                // Invariant: `visible` may be corner-sampled (lenient) while `explored` is
                // center-sampled by construction (`ExploredSet::mark_cells` holds the lit mask's own cells). The asymmetry only ever ENLARGES
                // `visible ∪ explored`, so it is fail-safe — it never over-permits beyond cells
                // the player currently sees or has genuinely explored.
                if !move_cells
                    .iter()
                    .all(|c| visible.contains(c) || explored.contains(*c))
                {
                    return Err(DataError::Forbidden);
                }
            }
        }
        Ok(())
    }

    /// The shared body of `publish` and `publish_intent`: the move gate, the guarded commit and
    /// the post-commit hooks, with `tag` forwarded to `commit_ops_locked`. A merge calls it with a
    /// tag of its own.
    pub(crate) async fn publish_correlated(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        ops: Vec<Operation>,
        ts: i64,
        origin: WriteOrigin,
        tag: WriteTag,
    ) -> Result<Command, DataError> {
        let _guard = self.publish_guard.lock().await;
        self.player_write_gate(repo, ctx, &ops).await?;
        // Placement/teleport trigger candidates: a token Create always candidates; a token
        // Update only when its applied post-image position differs from the committed one —
        // the SAME comparison the move gate above makes, evaluated through `token_move` so a
        // wholesale `/engine` write is seen on its post-image. Non-GM position writes never
        // reach here (refused above); GM teleports do. Effects fire AFTER the commit, as
        // their own server-authored commit (`fire_placement_triggers`).
        let mut placement_tokens: Vec<Uuid> = Vec::new();
        {
            let scene = self.scene.read().await;
            for op in &ops {
                match op {
                    Operation::Create { doc }
                        if doc.doc_type == "token" && doc.parent_id.is_some() =>
                    {
                        placement_tokens.push(doc.id);
                    }
                    Operation::Update { doc_id, changes } => {
                        if let Some((_, a0, a1)) = scene.token_move(*doc_id, changes) {
                            if a0 != a1 {
                                placement_tokens.push(*doc_id);
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        let before = self.before_write(repo, &ops).await;
        let command = self
            .commit_ops_locked(repo, ctx, ops, ts, origin, tag)
            .await?;
        self.after_write(repo, ctx, before, ts).await;
        if dry_run() {
            if !placement_tokens.is_empty() {
                let count = placement_tokens.len();
                note_follow_on(&format!(
                    "fire the effects of the regions that the new places of {count} token(s) are in"
                ));
            }
            return Ok(command);
        }
        if !placement_tokens.is_empty() {
            self.fire_placement_triggers(repo, ctx, placement_tokens, command.seq, ts)
                .await;
        }
        Ok(command)
    }

    /// Disables the validator whose fault `error` is, once its faults in a row reach
    /// `VALIDATOR_FAULT_LIMIT`. The ONE auto-disable funnel: every guarded write path reaches it
    /// through `commit_ops_locked`'s error arm, and an undo's trial writes call it directly, so
    /// the `VALIDATOR_FAULT_LIMIT` check exists here and nowhere else (never beside a single
    /// ingress call site). The caller holds `publish_guard`, so the disable runs through the
    /// `_locked` form inline — no re-acquisition, no deadlock. Room-less paths (`import_world`,
    /// `create_world`) never reach here: they record fault streaks only and never auto-disable, a
    /// deliberate policy — a bulk import must not flip a world's settings as a side effect of
    /// being read in.
    pub(crate) async fn disable_at_fault_limit(&self, repo: &dyn Repository, error: &DataError) {
        if let DataError::Validator(fault) = error {
            if fault.consecutive >= crate::sandbox::VALIDATOR_FAULT_LIMIT {
                self.disable_faulting_validator_locked(repo, &fault.module)
                    .await;
            }
        }
    }

    /// What the write of the command `ops` does last, before it is kept: when the command changes
    /// more than `AUTOMATIC_CHECKPOINT_OVER` documents, it makes a checkpoint of them. They are read
    /// here, as they are before the write; the files are made only once every check of the write has
    /// passed, so a refused call makes nothing. A dry run only says that the real call would make
    /// one. The caller holds `publish_guard`, so nothing changes between the read and the write.
    async fn checkpoint_step<'a>(
        &'a self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        ops: &[Operation],
        ts: i64,
        origin: WriteOrigin,
    ) -> Result<Option<BoxFuture<'a, Result<(), DataError>>>, DataError> {
        let Some(store) = &self.checkpoints else {
            return Ok(None);
        };
        // A restore makes a checkpoint of its own.
        if origin == WriteOrigin::BackupRestore {
            return Ok(None);
        }
        let documents = repo.documents_changed_by(ops).await?;
        if documents.len() <= AUTOMATIC_CHECKPOINT_OVER {
            return Ok(None);
        }
        if dry_run() {
            note_difference(CHECKPOINT_FIRST);
            return Ok(None);
        }
        // A read that fails refuses the call only after the write's own checks, which say better
        // what is wrong with it.
        let request = self.large_change(ctx, &documents, ts);
        let prepared = CheckpointStore::prepare(repo, request).await;
        Ok(Some(Box::pin(async move {
            let made = match prepared {
                Ok(prepared) => store.write(prepared).await,
                Err(error) => Err(error),
            };
            self.backup_saved(store, made).map(drop)
        })))
    }

    /// The checkpoint of `documents` that the server makes before a large change.
    fn large_change(&self, ctx: &PermissionContext, documents: &[Uuid], ts: i64) -> MakeBackup {
        MakeBackup {
            world: self.world_id,
            scope: BackupScope::Documents {
                ids: documents.to_vec(),
            },
            name: None,
            tags: Vec::new(),
            made_by: ctx.user_id,
            automatic: Some(AutomaticReason::LargeChange),
            server: None,
            port_forwarding: None,
            now: ts,
        }
    }

    /// Ends the making of a checkpoint before a large change or a restore: without it the write is
    /// refused. The old checkpoints of the server are dropped beside the write, which does not wait
    /// for it.
    fn backup_saved(
        &self,
        store: &Arc<CheckpointStore>,
        made: Result<Made, BackupFault>,
    ) -> Result<Made, DataError> {
        let made = match made {
            Ok(made) => made,
            Err(error) => {
                tracing::warn!(%error, world = %self.world_id, "no checkpoint before a write");
                return Err(DataError::NoBackup);
            }
        };
        let (store, world) = (store.clone(), self.world_id);
        tokio::spawn(async move {
            if let Err(error) = store.drop_old(world).await {
                tracing::warn!(%error, %world, "old checkpoints were not dropped");
            }
        });
        Ok(made)
    }

    /// Makes a checkpoint of `documents`, as they are now, when a call is about to change more
    /// than `AUTOMATIC_CHECKPOINT_OVER` of them; a dry run only says that the real call would. For
    /// a caller that does not hold `publish_guard`.
    ///
    /// # Errors
    ///
    /// `DataError::NoBackup` when the checkpoint cannot be made: the call is then refused.
    ///
    /// # Examples
    ///
    /// ```text
    /// room.checkpoint_before(repo, ctx, &copies, now).await?;
    /// ```
    pub(crate) async fn checkpoint_before(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        documents: &[Uuid],
        ts: i64,
    ) -> Result<(), DataError> {
        let Some(store) = &self.checkpoints else {
            return Ok(());
        };
        if documents.len() <= AUTOMATIC_CHECKPOINT_OVER {
            return Ok(());
        }
        if dry_run() {
            note_difference(CHECKPOINT_FIRST);
            return Ok(());
        }
        let _guard = self.publish_guard.lock().await;
        let made = store
            .make(repo, self.large_change(ctx, documents, ts))
            .await;
        self.backup_saved(store, made).map(drop)
    }

    /// Gate-free authoritative write tail: apply_intent → ECS-hydrate → ring/seq →
    /// broadcast Event → stats. No move gate runs here; `publish` runs the gate and
    /// delegates here; the server-authoritative move executor calls here directly.
    ///
    /// PRECONDITION (load-bearing): caller MUST hold `self.publish_guard` for the full
    /// duration of this call. tokio Mutex is not reentrant — re-acquiring inside would
    /// deadlock. Single-acquisition per logical write ensures broadcast order equals seq order.
    ///
    /// Implicit coupling: every caller acquires `publish_guard` once, optionally runs a gate,
    /// then calls this method — no callers may skip the guard or hold it across unrelated awaits.
    ///
    /// A write inside a program's call keeps no undo record: a person's own changes are what they
    /// can take back, and a program with their key does not use up their list.
    ///
    /// In a dry run (`dry_run`) the store rolls the write back, and the change it returns is only added
    /// to the call's report: the scene, the ring, the number and the members are left alone.
    pub(crate) async fn commit_ops_locked(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        ops: Vec<Operation>,
        ts: i64,
        origin: WriteOrigin,
        tag: WriteTag,
    ) -> Result<Command, DataError> {
        let tag = WriteTag {
            preview: dry_run(),
            undo: tag.undo.filter(|_| current_call().is_none()),
            ..tag
        };
        let write = IntentWrite {
            ctx,
            world_id: self.world_id,
            before_commit: self.checkpoint_step(repo, ctx, &ops, ts, origin).await?,
            ops,
            ts,
            origin,
            tag,
        };
        self.commit_write_locked(repo, write).await
    }

    /// The part of `commit_ops_locked` that writes: `Repository::apply_intent_write`, then the
    /// scene, the ring, the number, the broadcast and the call's report. The caller holds
    /// `publish_guard`.
    async fn commit_write_locked(
        &self,
        repo: &dyn Repository,
        write: IntentWrite<'_>,
    ) -> Result<Command, DataError> {
        let (preview, ctx, ts) = (write.tag.preview, write.ctx, write.ts);
        let (stored, turns_passed) = match repo.apply_intent_write(write).await {
            Ok(applied) => {
                if applied.drew_picture {
                    note_difference(
                        "the real call draws again, so a token may get another picture",
                    );
                }
                (applied.stored, applied.turns_passed)
            }
            Err(e) => {
                self.disable_at_fault_limit(repo, &e).await;
                return Err(e);
            }
        };
        if preview {
            if let Some(call) = current_call() {
                call.note(|report| report.commands.push(stored.command.clone()));
            }
            self.fire_passed_turns(repo, ctx, turns_passed, ts).await;
            return Ok(stored.command);
        }
        // Hydrate the derived ECS from the committed command while still holding
        // publish_guard (enforced by the caller), so the ECS is consistent with the seq
        // before the Event (and any derived recompute keyed to that seq) is observable.
        {
            let mut scene = self.scene.write().await;
            for op in &stored.command.ops {
                scene.apply_op(op);
            }
            // Stamp the seq the ECS now reflects under the same lock, so a
            // derived reader sees a consistent (entities, seq) pair.
            scene.set_committed_seq(stored.command.seq);
        }
        let stored = Arc::new(stored);
        let ev = RoomEvent::Event(stored.clone());
        self.ring.lock().await.push(ev.clone());
        self.current_seq
            .store(stored.command.seq, Ordering::Release);
        let _ = self.tx.send(ev); // Err only when there are no receivers
        self.stats.events_published.fetch_add(1, Ordering::Relaxed);
        if let Some(call) = current_call() {
            call.note(|report| report.commands.push(stored.command.clone()));
        }
        self.fire_passed_turns(repo, ctx, turns_passed, ts).await;
        Ok(stored.command.clone())
    }

    /// Commits a server-authored combat-clock command: acquires `publish_guard` FRESH here (the
    /// `CombatSnapshot` backing `ops` was loaded by the caller OUTSIDE any guard), then delegates
    /// to `commit_ops_locked` under `WriteOrigin::CombatTransition`. Because every op the pure
    /// `combat::transition` functions
    /// produce carries an OCC pre-image (`FieldChange.old`), a write racing a concurrent change to
    /// the same document surfaces as a clean `DataError::Conflict` here rather than a lost or
    /// corrupted update — the snapshot-outside/guard-only-at-commit split is what makes that hold.
    ///
    /// The combat-INTENT pipeline (`combat::run_intent`) does NOT use this — it commits through
    /// `commit_combat_and_fire`, whose single guard acquisition spans the transition commit AND
    /// the turn/round region-trigger fire, so no queued write can interleave between them. This
    /// self-contained acquire-commit-release form remains as the TEST SEAM for direct callers
    /// that carry no boundary record to fire (the `sight_walls`/`light_walls` test-seam
    /// precedent), hence `#[cfg(test)]`.
    #[cfg(test)]
    pub(crate) async fn commit_combat(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        ops: Vec<Operation>,
        ts: i64,
    ) -> Result<Command, DataError> {
        let _guard = self.publish_guard.lock().await;
        self.commit_ops_locked(
            repo,
            ctx,
            ops,
            ts,
            WriteOrigin::CombatTransition,
            WriteTag::default(),
        )
        .await
    }

    /// THE one commit+fire tail for a combat intent (`combat::run_intent`'s
    /// only commit path): commits the transition's ops under
    /// `WriteOrigin::CombatTransition`, then fires its turn/round
    /// region-trigger plan — under ONE `publish_guard` acquisition spanning
    /// both, so a queued write from another connection can never interleave
    /// between the clock commit and the fire (mutating a boundary token's
    /// region membership, shifting a region's authored trigger list, or
    /// deleting the token mid-pass). The split COMMIT (`Trigger`-origin
    /// effect batch after the `CombatTransition`-origin clock batch) is
    /// unchanged — the guard, not the batch, is what spans.
    ///
    /// `tail.rewind` clears the combat's `turn_round_dedup` entry: a
    /// committed `CombatRewind` re-runs recovery when the clock re-crosses
    /// those boundaries, so the region triggers riding them must re-arm too
    /// (absence is the seen-set's ground state; the parked-turn suppression
    /// it serves rebuilds from the next advance's own inserts).
    pub(crate) async fn commit_combat_and_fire(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        ops: Vec<Operation>,
        ts: i64,
        tail: CombatTriggerTail<'_>,
    ) -> Result<Command, DataError> {
        let _guard = self.publish_guard.lock().await;
        let cmd = self
            .commit_ops_locked(
                repo,
                ctx,
                ops,
                ts,
                WriteOrigin::CombatTransition,
                WriteTag::default(),
            )
            .await?;
        if tail.rewind && !dry_run() {
            self.turn_round_dedup
                .lock()
                .await
                .remove(&tail.snap.combat.id);
        }
        let set_turn_round = tail.set_turn.then_some(tail.snap.engine.round);
        self.fire_turn_round_triggers(repo, ctx, tail.snap, tail.plan, set_turn_round, ts)
            .await;
        Ok(cmd)
    }

    /// The audio-transport counterpart of `commit_combat`'s guard discipline: the
    /// read→apply→commit section (`audio::transport::handle_transport_locked`) runs INSIDE a
    /// freshly-acquired `publish_guard`, so two transports can never interleave a stale
    /// `audio-state` read with the other's commit. `audio::background::on_background_change` must NOT route through
    /// here: `publish` already holds the guard and a tokio Mutex is non-reentrant.
    pub(crate) async fn commit_audio_transport(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        op: crate::ws::protocol::AudioOp,
        ts: i64,
    ) -> Result<(), crate::audio::transport::TransportError> {
        let _guard = self.publish_guard.lock().await;
        crate::audio::transport::handle_transport_locked(repo, ctx, self, self.world_id, op, ts)
            .await
    }

    /// `Box::pin` wrapper around `commit_ops_locked`, existing solely so
    /// `disable_faulting_validator_locked`'s notice commit can call back into it
    /// without tripping the async-recursion check (see that call site's comment).
    fn commit_ops_locked_boxed<'a>(
        &'a self,
        repo: &'a dyn Repository,
        ctx: &'a PermissionContext,
        ops: Vec<Operation>,
        ts: i64,
        origin: WriteOrigin,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Command, DataError>> + Send + 'a>>
    {
        Box::pin(self.commit_ops_locked(repo, ctx, ops, ts, origin, WriteTag::default()))
    }

    /// The guard-held form of the validator auto-disable, called by
    /// `commit_ops_locked`'s error arm — the ONE funnel every guarded write path
    /// (intent ingress, HTTP writes, chat sends, merge intents, combat transitions,
    /// config reseeds) shares, so the auto-disable check exists at exactly one site.
    /// PRECONDITION (load-bearing): the caller MUST hold `publish_guard` (the notice
    /// commit goes through `commit_ops_locked`, whose own precondition that is).
    /// Idempotent: a module whose flag is already `false` (or no longer enabled at
    /// all) is a no-op beyond the streak reset — a streak of 6, 7, ... must not
    /// duplicate the GM notice the 5th fault already posted. A world with no GM
    /// member gets no notice (`seed_author`'s own rule), but is still disabled and
    /// reset.
    async fn disable_faulting_validator_locked(&self, repo: &dyn Repository, module: &str) {
        match repo.world_enabled_modules(self.world_id).await {
            Ok(mut entries) => {
                let Some(entry) = entries.iter_mut().find(|e| e.id == module) else {
                    // No longer enabled at all — nothing to disable, nothing to notice.
                    repo.reset_validator_fault_streak(self.world_id, module)
                        .await;
                    return;
                };
                if !entry.validators_enabled {
                    repo.reset_validator_fault_streak(self.world_id, module)
                        .await;
                    return;
                }
                entry.validators_enabled = false;
                if let Err(e) = repo
                    .set_world_enabled_modules(self.world_id, &entries)
                    .await
                {
                    tracing::warn!(world = %self.world_id, module, error = %e, "validator auto-disable write failed");
                }
            }
            Err(e) => {
                tracing::warn!(world = %self.world_id, module, error = %e, "validator auto-disable could not read the enabled set");
            }
        }
        match crate::data::world_seed::seed_author(repo, self.world_id).await {
            Some(seed_ctx) => {
                let doc = crate::chat::build_message_doc(
                    self.world_id,
                    seed_ctx.user_id,
                    crate::chat::MessageDraft {
                        channel: "sandbox".to_string(),
                        actor_owner: None,
                        audience: crate::chat::Audience::GmOnly,
                        kind: crate::chat::MessageKind::System,
                        content: vec![crate::chat::Segment::Text {
                            text: format!(
                                "Sandboxed validator '{module}' faulted {} times in a row and has been disabled for this world.",
                                crate::sandbox::VALIDATOR_FAULT_LIMIT
                            ),
                        }],
                        source: None,
                        system: None,
                    },
                    crate::ws::time::now_millis(),
                );
                if let Err(e) = self
                    // Boxed: `commit_ops_locked`'s error arm can reach this notice
                    // commit, which is itself a `commit_ops_locked` call — async
                    // recursion requires `Box::pin` (bounded in practice: each
                    // level disables a distinct module).
                    .commit_ops_locked_boxed(
                        repo,
                        &seed_ctx,
                        vec![Operation::Create { doc }],
                        crate::ws::time::now_millis(),
                        WriteOrigin::ConfigSeed,
                    )
                    .await
                {
                    tracing::warn!(world = %self.world_id, module, error = %e, "validator auto-disable notice failed");
                }
            }
            None => {
                tracing::warn!(world = %self.world_id, module, "validator auto-disable: no GM member to attribute the notice to; notice skipped");
            }
        }
        repo.reset_validator_fault_streak(self.world_id, module)
            .await;
    }

    /// Whether `Room::publish` must fetch the world's capability defaults for `ops`: a token
    /// Create (its placement gate reads the visible mask) or a token rotation write under the
    /// scene's `OwnTurn` rule (it resolves the caller's standing on the token's combatant). Every
    /// other batch, including a rotation under any other rule, skips the settings read.
    ///
    /// # Examples
    ///
    /// ```text
    /// let needs = room.batch_needs_world_defaults(&ops).await;
    /// ```
    async fn batch_needs_world_defaults(&self, ops: &[Operation]) -> bool {
        let scene = self.scene.read().await;
        ops.iter().any(|op| match op {
            Operation::Create { doc } => doc.doc_type == "token" && doc.parent_id.is_some(),
            Operation::Update { doc_id, changes } => scene
                .token_rotation_write(*doc_id, changes)
                .is_some_and(|w| {
                    w.rotation_changed
                        && scene.resolve_scene(w.scene).facing_turn_rule
                            == crate::data::engine::FacingTurnRule::OwnTurn
                }),
            _ => false,
        })
    }

    /// Every unexpired in-flight frame in `scene`, keyed by its moving token — the timelines
    /// (the movers' viewpoints and carried lights per instant) the egress clip composes a
    /// recipient's sight from (`ws::move_clip::ClipInputs`). Mutates `moving`:
    /// opportunistically prunes entries expired as of `now` before reading (see the pruning
    /// comment in the body).
    pub(crate) async fn scene_streams(&self, scene: Uuid, now: i64) -> Vec<(Uuid, Arc<ServerMsg>)> {
        let mut moving = self.moving.lock().await;
        // Opportunistic prune alongside the read: reclaims an expired entry as soon as any
        // further move triggers a read here, rather than waiting for that entry's OWN next
        // move to hit `execute_move`'s post-commit `retain`. Does not bound registry size on
        // its own — a room with no further moves at all is never read here and its last
        // frames stay resident regardless (mutable only because this call mutates `moving`,
        // not because callers here need a snapshot).
        moving.retain(|_, st| now < st.end_ms);
        moving
            .iter()
            .filter(|(_, st)| st.scene == scene)
            .map(|(token, st)| (*token, st.frame.clone()))
            .collect()
    }

    /// Unexpired in-flight frames in `scene` moved by anyone other than `exclude_mover` —
    /// re-clipped and re-emitted to a recipient whose own move just started. Excludes by
    /// MOVER so a recipient's other in-flight token is never re-sent to them. Mutates `moving`:
    /// opportunistically prunes entries expired as of `now` before reading (see the pruning
    /// comment in the body).
    pub(crate) async fn concurrent_streams(
        &self,
        scene: Uuid,
        exclude_mover: Uuid,
        now: i64,
    ) -> Vec<Arc<ServerMsg>> {
        let mut moving = self.moving.lock().await;
        // Opportunistic prune alongside the read: reclaims an expired entry as soon as any
        // further move triggers a read here, rather than waiting for that entry's OWN next
        // move to hit `execute_move`'s post-commit `retain`. Does not bound registry size on
        // its own — a room with no further moves at all is never read here and its last
        // frames stay resident regardless (mutable only because this call mutates `moving`,
        // not because callers here need a snapshot).
        moving.retain(|_, st| now < st.end_ms);
        moving
            .values()
            .filter(|st| st.mover != exclude_mover && st.scene == scene)
            .map(|st| st.frame.clone())
            .collect()
    }

    /// Test-only direct registration (bypasses `execute_move`'s gate) for clip/egress tests.
    #[cfg(test)]
    pub(crate) async fn register_stream_for_test(&self, token: Uuid, stream: ActiveStream) {
        self.moving.lock().await.insert(token, stream);
    }

    /// Resolve a resync range: hot ring tier when fully resident, else the cold
    /// `events_since` tier. Increments the matching telemetry counter.
    pub(crate) async fn resync_range(
        &self,
        repo: &dyn Repository,
        from_seq: i64,
    ) -> Result<Vec<RoomEvent>, DataError> {
        if let Some(hot) = self.ring.lock().await.range_from(from_seq) {
            self.stats.resyncs_hot.fetch_add(1, Ordering::Relaxed);
            return Ok(hot);
        }
        let cmds = repo.events_since(self.world_id, from_seq - 1).await?;
        self.stats.resyncs_cold.fetch_add(1, Ordering::Relaxed);
        let frames = cmds
            .into_iter()
            .map(|stored| RoomEvent::Event(Arc::new(stored)))
            .collect();
        Ok(frames)
    }

    /// Records `user_id`'s resync floor at this room's CURRENT `current_seq` — called on a
    /// cold-start `ClientMsg::Hello(HelloInput { last_seq: None })`. Idempotent-safe to call repeatedly:
    /// each call simply advances the floor to whatever `current_seq` is at that moment, which
    /// can only move forward over time (a later cold start never legitimately needs an
    /// EARLIER floor than one already established).
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::ws::room::RoomRegistry;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let room = RoomRegistry::new()
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// room.establish_resync_floor(gm).await;
    /// // Inclusive floor = current_seq + 1, matching `ResyncRequest.from_seq`.
    /// assert_eq!(room.resync_floor(gm).await, room.current_seq() + 1);
    /// # }
    /// ```
    pub async fn establish_resync_floor(&self, user_id: Uuid) {
        let seq = self.current_seq();
        self.session_floors.lock().await.insert(user_id, seq);
    }

    /// The lowest `from_seq` `user_id` may currently resync from (INCLUSIVE — matches
    /// `ClientMsg::ResyncRequest.from_seq`'s own inclusive semantics). A `user_id` with no
    /// recorded floor (never sent a cold-start `Hello` this room's lifetime) fails closed to
    /// `current_seq() + 1` — an EMPTY resync, not an unbounded one.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::ws::room::RoomRegistry;
    /// use uuid::Uuid;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let room = RoomRegistry::new()
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// // No cold-start `Hello` recorded for this user yet: fails closed to an
    /// // empty resync rather than an unbounded one.
    /// assert_eq!(room.resync_floor(Uuid::new_v4()).await, room.current_seq() + 1);
    /// # }
    /// ```
    pub async fn resync_floor(&self, user_id: Uuid) -> i64 {
        match self.session_floors.lock().await.get(&user_id) {
            Some(&floor) => floor + 1,
            None => self.current_seq() + 1,
        }
    }

    /// Records one more live connection for `user`; `true` iff it is the user's first in this
    /// room (the 0->1 transition). The caller broadcasts `ServerMsg::Presence { online: true }`
    /// only on `true`, so a second tab never re-announces an already-online user.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RoomRegistry;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::auth::role::ServerRole;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let room = RoomRegistry::new()
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// assert!(room.presence_connect(gm));
    /// assert!(!room.presence_connect(gm));
    /// # }
    /// ```
    pub fn presence_connect(&self, user: Uuid) -> bool {
        let mut counts = self.presence.lock().unwrap_or_else(|e| e.into_inner());
        let count = counts.entry(user).or_insert(0);
        *count += 1;
        *count == 1
    }

    /// The number of evictions this room has issued for `user`. A connection reads it before it
    /// resolves its role and keeps it; a later difference means the role it holds is stale.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RoomRegistry;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::auth::role::ServerRole;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let registry = RoomRegistry::new();
    /// let room = registry
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// let before = room.eviction_epoch(gm);
    /// assert_eq!(before, 0);
    /// # }
    /// ```
    pub fn eviction_epoch(&self, user: Uuid) -> u64 {
        let epochs = self
            .eviction_epochs
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        epochs.get(&user).copied().unwrap_or(0) + self.all_evictions.load(Ordering::Acquire)
    }

    /// Raises `user`'s eviction count by one and sends no frame: every connection of the user that
    /// read its role earlier ends at its next count check. `revoke` is this plus the frame.
    ///
    /// # Examples
    ///
    /// ```text
    /// room.raise_eviction_epoch(user);
    /// assert_eq!(room.eviction_epoch(user), 1);
    /// ```
    pub(crate) fn raise_eviction_epoch(&self, user: Uuid) {
        let mut epochs = self
            .eviction_epochs
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *epochs.entry(user).or_insert(0) += 1;
    }

    /// Ends every connection of `user` to this room that read its role before now, and sends them
    /// the targeted `ServerMsg::Evicted` frame (carrying `reason`) so an idle connection closes at
    /// once. The count alone ends a connection that never reads the frame. The one eviction
    /// decision behind `RoomRegistry::evict_user` and `RoomRegistry::evict_member`.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RoomRegistry;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::auth::role::ServerRole;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let registry = RoomRegistry::new();
    /// let room = registry
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// room.revoke(gm, None);
    /// assert_eq!(room.eviction_epoch(gm), 1);
    /// # }
    /// ```
    pub fn revoke(&self, user: Uuid, reason: Option<EvictionReason>) {
        self.raise_eviction_epoch(user);
        self.broadcast_aux(ServerMsg::Evicted {
            user: Some(user),
            reason,
        });
    }

    /// Ends every connection to this room that joined before now and every session of a program,
    /// whoever the user is, and sends the connections the `ServerMsg::Evicted` frame with no user. Used when the world is deleted. Like
    /// `revoke`, the count alone ends a connection that never reads the frame.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RoomRegistry;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::auth::role::ServerRole;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let registry = RoomRegistry::new();
    /// let room = registry
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// room.evict_all();
    /// assert_eq!(room.eviction_epoch(gm), 1);
    /// # }
    /// ```
    pub fn evict_all(&self) {
        self.all_evictions.fetch_add(1, Ordering::AcqRel);
        self.broadcast_aux(ServerMsg::Evicted {
            user: None,
            reason: None,
        });
        self.end_agents(|_| true);
    }

    /// Drops one live connection for `user`; `true` iff the count reached zero (the 1->0
    /// transition). A user with no recorded connection is a no-op returning `false`; the count
    /// never underflows and a zero count leaves no map entry.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RoomRegistry;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::auth::role::ServerRole;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let room = RoomRegistry::new()
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// room.presence_connect(gm);
    /// room.presence_connect(gm);
    /// assert!(!room.presence_disconnect(gm));
    /// assert!(room.presence_disconnect(gm));
    /// assert!(!room.presence_disconnect(gm));
    /// # }
    /// ```
    pub fn presence_disconnect(&self, user: Uuid) -> bool {
        let mut counts = self.presence.lock().unwrap_or_else(|e| e.into_inner());
        match counts.get_mut(&user) {
            Some(count) if *count > 1 => {
                *count -= 1;
                false
            }
            Some(_) => {
                counts.remove(&user);
                true
            }
            None => false,
        }
    }

    /// The members with at least one live connection in this room, sorted for a stable wire
    /// order. Reads the same map `presence_connect`/`presence_disconnect` maintain, so the
    /// `Welcome` snapshot and the `Presence` transitions cannot disagree.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RoomRegistry;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::auth::role::ServerRole;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let room = RoomRegistry::new()
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// assert!(room.presence_online().is_empty());
    /// room.presence_connect(gm);
    /// assert_eq!(room.presence_online(), vec![gm]);
    /// room.presence_disconnect(gm);
    /// assert!(room.presence_online().is_empty());
    /// # }
    /// ```
    pub fn presence_online(&self) -> Vec<Uuid> {
        let counts = self.presence.lock().unwrap_or_else(|e| e.into_inner());
        let mut users: Vec<Uuid> = counts.keys().copied().collect();
        users.sort_unstable();
        users
    }

    /// Whether an explicit `ClientMsg::ResyncRequest` should be clamped against
    /// `resync_floor`. See the `resync_floor_enforced_flag` field doc for why this is `true`
    /// for every production constructor.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::ws::room::RoomRegistry;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let room = RoomRegistry::new()
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// // Always true for a production `RoomRegistry` constructor.
    /// assert!(room.resync_floor_enforced());
    /// # }
    /// ```
    pub fn resync_floor_enforced(&self) -> bool {
        self.resync_floor_enforced_flag
    }

    /// One consistent-enough telemetry snapshot (relaxed loads; counters may
    /// skew by in-flight increments).
    ///
    /// # Examples
    ///
    /// ```text
    /// let stats = room.snapshot(); // admin debug endpoint payload
    /// ```
    fn snapshot(&self) -> RoomStatsSnapshot {
        RoomStatsSnapshot {
            world_id: self.world_id,
            connections: self.stats.connections.load(Ordering::Acquire),
            current_seq: self.current_seq(),
            events_published: self.stats.events_published.load(Ordering::Relaxed),
            gaps_detected: self.stats.gaps_detected.load(Ordering::Relaxed),
            resyncs_hot: self.stats.resyncs_hot.load(Ordering::Relaxed),
            resyncs_cold: self.stats.resyncs_cold.load(Ordering::Relaxed),
            lagged_drops: self.stats.lagged_drops.load(Ordering::Relaxed),
        }
    }
}

#[cfg(test)]
mod ring_tests;

#[cfg(test)]
mod tests;
