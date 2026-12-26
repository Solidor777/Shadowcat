//! The world -> room map.

use std::sync::atomic::Ordering;
use std::sync::{Arc, OnceLock};

use dashmap::{DashMap, DashSet};
use uuid::Uuid;

use super::{Room, RoomStatsSnapshot, BROADCAST_CAPACITY};
use crate::auth::role::ServerRole;
use crate::checkpoint::CheckpointStore;
use crate::data::document::Document;
use crate::data::repository::Repository;
use crate::data::sqlite::SqliteRepository;
use crate::data::DataError;
use crate::scene::SceneEcs;
use crate::ws::protocol::{EvictionReason, ServerMsg};
use crate::ws::PingRateLimiter;

/// World -> room map. The stable abstraction boundary: the broadcast internals
/// can later be swapped for an actor or an external broker without touching
/// callers or connections.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::room::RoomRegistry;
///
/// let registry = RoomRegistry::default();
/// assert!(registry.get(uuid::Uuid::nil()).is_none()); // no room until a join hydrates one
/// ```
pub struct RoomRegistry {
    /// Live rooms by world id.
    pub(super) rooms: DashMap<Uuid, Arc<Room>>,
    /// Worlds mid-deletion. `get_or_create` refuses these so an evicted
    /// client's reconnect (or a racing HTTP document write) cannot re-hydrate
    /// a room between the eviction broadcast and the DB commit that removes
    /// the world row. Lifted by `finish_delete` on success AND failure.
    deleting: DashSet<Uuid>,
    /// Broadcast ring capacity for rooms created by this registry. Production uses
    /// `BROADCAST_CAPACITY`; test harnesses shrink it to force the lag path.
    broadcast_capacity: usize,
    /// Whether rooms created by this registry enforce the resync floor against an
    /// explicit `ResyncRequest` (`Room::resync_floor_enforced`). `true` for every
    /// production constructor: the client unconditionally sends a cold-start `Hello`
    /// as the first frame on every socket open, so enforcement is always safe.
    resync_floor_enforced: bool,
    /// Per-user VFX one-shot budget shared by every room this registry creates. `WsState::new`
    /// clones this SAME instance into `WsState.vfx_rate` (via `RoomRegistry::vfx_rate`), so the
    /// raw `ClientMsg::PlayVfx` frame, `/fx`, and any `Room`-internal trigger-fired VFX draw from
    /// one bucket rather than three independent ones.
    vfx_rate: Arc<PingRateLimiter>,
    /// The store every room makes its checkpoints in; unset in a server or harness without one.
    checkpoints: OnceLock<Arc<CheckpointStore>>,
}

impl RoomRegistry {
    /// A registry with the production broadcast capacity, whose rooms enforce the
    /// resync floor against an explicit `ResyncRequest` (see `Room`'s
    /// `resync_floor_enforced_flag` doc for why this is safe unconditionally).
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RoomRegistry;
    ///
    /// let reg = RoomRegistry::new();
    /// assert!(reg.get(uuid::Uuid::nil()).is_none()); // no room until a join hydrates one
    /// ```
    pub fn new() -> Self {
        Self {
            rooms: DashMap::new(),
            deleting: DashSet::new(),
            broadcast_capacity: BROADCAST_CAPACITY,
            resync_floor_enforced: true,
            vfx_rate: Arc::new(PingRateLimiter::new()),
            checkpoints: OnceLock::new(),
        }
    }

    /// A registry whose rooms use a custom broadcast ring capacity. Test-only: a
    /// tiny capacity lets a non-reading client deterministically overflow the ring
    /// and exercise the `Lagged` → resync path.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RoomRegistry;
    ///
    /// let registry = RoomRegistry::with_capacity(4);
    /// assert!(registry.get(uuid::Uuid::nil()).is_none());
    /// ```
    #[cfg(feature = "test-support")]
    pub fn with_capacity(broadcast_capacity: usize) -> Self {
        Self {
            rooms: DashMap::new(),
            deleting: DashSet::new(),
            broadcast_capacity,
            resync_floor_enforced: true,
            vfx_rate: Arc::new(PingRateLimiter::new()),
            checkpoints: OnceLock::new(),
        }
    }

    /// The registry's shared VFX-budget limiter — the same instance every `Room` it creates
    /// charges against for a trigger-fired one-shot. `WsState::new` clones this into
    /// `WsState.vfx_rate` so the raw `PlayVfx` frame and `/fx` share the identical bucket.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RoomRegistry;
    ///
    /// let reg = RoomRegistry::new();
    /// assert!(reg.vfx_rate().check(uuid::Uuid::nil(), 0, 30));
    /// ```
    pub fn vfx_rate(&self) -> Arc<PingRateLimiter> {
        self.vfx_rate.clone()
    }

    /// The store the rooms make their checkpoints in.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RoomRegistry;
    ///
    /// assert!(RoomRegistry::new().checkpoints().is_none());
    /// ```
    pub fn checkpoints(&self) -> Option<&Arc<CheckpointStore>> {
        self.checkpoints.get()
    }

    /// Sets the store, once, before the first room is made (`WsState::with_checkpoints`).
    pub(in crate::ws) fn set_checkpoints(&self, store: Arc<CheckpointStore>) {
        // A second store is not taken: rooms already made keep the first.
        let _ = self.checkpoints.set(store);
    }

    /// Get the room for an existing world, creating it (seeded from the world's
    /// current seq) on first join. `None` when the world does not exist or is
    /// mid-deletion (tombstoned).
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
    /// let registry = RoomRegistry::new();
    ///
    /// assert!(registry.get_or_create(&repo, world.id).await.unwrap().is_some());
    /// // An absent world hydrates nothing.
    /// assert!(registry.get_or_create(&repo, Uuid::new_v4()).await.unwrap().is_none());
    /// # }
    /// ```
    pub async fn get_or_create(
        &self,
        repo: &dyn Repository,
        world_id: Uuid,
    ) -> Result<Option<Arc<Room>>, DataError> {
        if self.deleting.contains(&world_id) {
            // Mid-deletion: refuse exactly like an absent world row.
            return Ok(None);
        }
        if let Some(r) = self.rooms.get(&world_id) {
            return Ok(Some(r.clone()));
        }
        let Some(world) = repo.get_world(world_id).await? else {
            return Ok(None);
        };
        // Hydrate the derived ECS from persisted scene entities using the
        // same definition as the live path (`is_scene_entity`), so the loader and
        // the predicate cannot drift. Stamp it with the world's current seq.
        let docs = repo.query_scene_entities(world_id).await?;
        let mut scene_ecs = SceneEcs::from_documents(docs, world.seq);
        // Hydrate the lighting-aware vision inputs that are NOT scene entities — the three
        // world config singletons + actors — so the mask computation is pure/synchronous under the
        // scene read-lock. Kept live thereafter by `apply_op`.
        //
        // Safety of the race window between these queries and the `entry()` insert below:
        // a concurrent publish that lands AFTER any of these queries but BEFORE the entry insert
        // is safe — `apply_op` keeps the side-tables current once the room is live, so the
        // built-but-discarded `scene_ecs` from a racing first-joiner is harmless (the winner's
        // `or_insert_with` closure reflects the DB state it queried; the loser's closure is
        // simply never called). There is no window where the live room's side-tables are stale.
        //
        let docs = repo
            .query_documents_by_types(
                world_id,
                &[
                    "world-settings",
                    "light-gradation",
                    "vision-modes",
                    "actor",
                    "system-defaults",
                    "resource-registry",
                    "combat",
                    "faction-registry",
                ],
            )
            .await?;
        let world_settings = docs
            .iter()
            .find(|d| d.doc_type == "world-settings")
            .cloned();
        let gradation = docs
            .iter()
            .find(|d| d.doc_type == "light-gradation")
            .cloned();
        let vision_modes = docs.iter().find(|d| d.doc_type == "vision-modes").cloned();
        let system_defaults = docs
            .iter()
            .find(|d| d.doc_type == "system-defaults")
            .cloned();
        let resource_registry = docs
            .iter()
            .find(|d| d.doc_type == "resource-registry")
            .cloned();
        let faction_registry = docs
            .iter()
            .find(|d| d.doc_type == "faction-registry")
            .cloned();
        let actors: Vec<Document> = docs
            .iter()
            .filter(|d| d.doc_type == "actor")
            .cloned()
            .collect();
        let combats: Vec<Document> = docs
            .into_iter()
            .filter(|d| d.doc_type == "combat")
            .collect();
        scene_ecs.set_world_config(
            world_settings,
            gradation,
            vision_modes,
            system_defaults,
            resource_registry,
            faction_registry,
        );
        scene_ecs.set_actors(actors);
        scene_ecs.set_combats(combats);
        let room = self
            .rooms
            .entry(world_id)
            .or_insert_with(|| {
                Arc::new(Room::new(
                    world_id,
                    world.seq,
                    scene_ecs,
                    self.broadcast_capacity,
                    self.resync_floor_enforced,
                    self.vfx_rate.clone(),
                    self.checkpoints.get().cloned(),
                ))
            })
            .clone();
        // TOCTOU closure, two layers. First, a `begin_delete` still in flight
        // between the tombstone check above and this insert has already
        // removed-and-evicted whatever room it saw — which may not include the
        // one just inserted; the tombstone re-check catches it. Second, a delete
        // that COMPLETED entirely inside that window (begin → commit →
        // finish_delete) has already lifted the tombstone, so the flag proves
        // nothing — re-verify the world ROW. That read is serialized after any
        // committed delete on the single-writer pool, so a vanished row is
        // always observed here. Cold-create cost only; the fast path returned
        // above. Residual: a delete that STARTS after this point removes the
        // just-inserted room via `begin_delete`'s own `rooms.remove` and
        // broadcasts the eviction on it.
        if self.deleting.contains(&world_id) || repo.get_world(world_id).await?.is_none() {
            self.rooms.remove(&world_id);
            return Ok(None);
        }
        Ok(Some(room))
    }

    /// The live room for `world_id`, or `None` if nobody has joined it.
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
    /// let registry = RoomRegistry::new();
    ///
    /// assert!(registry.get(world.id).is_none()); // nobody has joined yet
    /// registry.get_or_create(&repo, world.id).await.unwrap();
    /// assert!(registry.get(world.id).is_some());
    /// # }
    /// ```
    pub fn get(&self, world_id: Uuid) -> Option<Arc<Room>> {
        self.rooms.get(&world_id).map(|r| r.clone())
    }

    /// Every live room, cloned out of the registry so a caller can `.await` on each without
    /// holding a map guard.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RoomRegistry;
    ///
    /// assert!(RoomRegistry::new().live_rooms().is_empty());
    /// ```
    pub fn live_rooms(&self) -> Vec<Arc<Room>> {
        self.rooms.iter().map(|r| r.value().clone()).collect()
    }

    /// Broadcasts `user`'s current profile (`ServerMsg::MemberProfile`) into every live room of
    /// a world the user is seated in. A world with no live room has no connection to tell, and
    /// its next `Welcome` roster read carries the stored profile. Seating comes from
    /// `worlds_for_user` with `ServerRole::User`, so a server admin is addressed only where
    /// seated, the same boundary `list_members` applies. A user with no account is a no-op.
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
    /// registry.get_or_create(&repo, world.id).await.unwrap().unwrap();
    ///
    /// repo.set_profile(gm, Some("#336699"), None).await.unwrap();
    /// registry.broadcast_member_profile(&repo, gm).await.unwrap();
    /// // An account that does not exist has nothing to broadcast.
    /// registry
    ///     .broadcast_member_profile(&repo, uuid::Uuid::new_v4())
    ///     .await
    ///     .unwrap();
    /// # }
    /// ```
    pub async fn broadcast_member_profile(
        &self,
        repo: &SqliteRepository,
        user: Uuid,
    ) -> Result<(), DataError> {
        let Some(frame) = Self::member_profile_frame(repo, user).await? else {
            return Ok(());
        };
        for (world, _) in repo.worlds_for_user(user, ServerRole::User).await? {
            if let Some(room) = self.get(world.id) {
                room.broadcast_aux_shared(frame.clone());
            }
        }
        Ok(())
    }

    /// Announces a newly seated member to `world`'s live room: the same `MemberProfile` frame
    /// a profile change sends, so connected clients add the member to their roster without a
    /// reconnect. Only `world`'s room is addressed, since the member's other worlds already
    /// list them. A world with no live room has no connection to tell, and its next `Welcome`
    /// roster read lists the member. A user with no account is a no-op. Called after every
    /// successful seating: `http::routes::add_member` and `http::routes::accept_invite`.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RoomRegistry;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::document::WorldRole;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let player = repo.create_user("pl", None, ServerRole::User, 0).await.unwrap();
    /// repo.add_member(world.id, player, WorldRole::Player).await.unwrap();
    /// let registry = RoomRegistry::new();
    /// registry.get_or_create(&repo, world.id).await.unwrap().unwrap();
    ///
    /// registry.announce_member_seated(&repo, world.id, player).await.unwrap();
    /// # }
    /// ```
    pub async fn announce_member_seated(
        &self,
        repo: &SqliteRepository,
        world: Uuid,
        user: Uuid,
    ) -> Result<(), DataError> {
        let Some(room) = self.get(world) else {
            return Ok(());
        };
        if let Some(frame) = Self::member_profile_frame(repo, user).await? {
            room.broadcast_aux_shared(frame);
        }
        Ok(())
    }

    /// The `MemberProfile` frame for `user`'s stored roster row, or `None` when no such account
    /// exists. The one builder behind `broadcast_member_profile` and `announce_member_seated`.
    async fn member_profile_frame(
        repo: &SqliteRepository,
        user: Uuid,
    ) -> Result<Option<Arc<ServerMsg>>, DataError> {
        Ok(repo.member_profile(user).await?.map(|p| {
            Arc::new(ServerMsg::MemberProfile {
                user,
                username: p.username,
                colour: p.colour,
                pronouns: p.pronouns,
                has_avatar: p.has_avatar,
            })
        }))
    }

    /// Telemetry snapshots for every live room (admin debug endpoint).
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
    /// let registry = RoomRegistry::new();
    /// registry.get_or_create(&repo, world.id).await.unwrap();
    ///
    /// let snaps = registry.snapshot();
    /// assert_eq!(snaps.len(), 1);
    /// assert_eq!(snaps[0].world_id, world.id);
    /// # }
    /// ```
    pub fn snapshot(&self) -> Vec<RoomStatsSnapshot> {
        self.rooms.iter().map(|r| r.snapshot()).collect()
    }

    /// Best-effort removal of a room whose last subscriber has left, unless the room is inside its
    /// audio grace period (`Room::audio_holds`): the sweep stops its sounds first and then drops
    /// it. A program at work in the room (`Room::agents_online`) keeps it too, as it has no
    /// connection between two calls. A racing
    /// re-join re-creates the room seeded from the world's current seq, so a
    /// reaped buffer only forces the rejoining client onto the cold tier.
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
    /// let registry = RoomRegistry::new();
    /// registry.get_or_create(&repo, world.id).await.unwrap();
    ///
    /// // `RoomStats::connections` is 0 by default (no live connection tracked here).
    /// registry.reap_if_empty(world.id);
    /// assert!(registry.get(world.id).is_none());
    /// # }
    /// ```
    pub fn reap_if_empty(&self, world_id: Uuid) {
        self.rooms.remove_if(&world_id, |_, r| {
            r.stats.connections.load(Ordering::Acquire) <= 0
                && !r.audio_holds()
                && r.agents_online().is_empty()
        });
    }

    /// Begin a world deletion: tombstone the world (blocking room re-creation)
    /// and unconditionally remove its live room, returning it so the caller can
    /// broadcast the eviction frame. Every cache the world holds (navmesh,
    /// engine, visible-cells, hecs world, ring) is Room-owned, so dropping the
    /// last Arc frees them all. Pair with `finish_delete` on ALL exit paths.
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
    /// let registry = RoomRegistry::new();
    /// registry.get_or_create(&repo, world.id).await.unwrap();
    ///
    /// let room = registry.begin_delete(world.id);
    /// assert!(room.is_some(), "the live room, for the caller's eviction broadcast");
    /// // Tombstoned: re-creation is refused even though the world row still exists.
    /// assert!(registry.get_or_create(&repo, world.id).await.unwrap().is_none());
    /// # }
    /// ```
    pub fn begin_delete(&self, world_id: Uuid) -> Option<Arc<Room>> {
        self.deleting.insert(world_id);
        self.rooms.remove(&world_id).map(|(_, room)| room)
    }

    /// End a world deletion (success or failure), lifting the tombstone. After
    /// a committed delete, re-creation is refused by the missing world row;
    /// after a failure the world is live again and re-creation is legitimate.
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
    /// let registry = RoomRegistry::new();
    /// registry.get_or_create(&repo, world.id).await.unwrap();
    ///
    /// registry.begin_delete(world.id); // failed delete: the world row survives
    /// registry.finish_delete(world.id);
    /// assert!(registry.get_or_create(&repo, world.id).await.unwrap().is_some());
    /// # }
    /// ```
    pub fn finish_delete(&self, world_id: Uuid) {
        self.deleting.remove(&world_id);
    }

    /// Address every connection of `user` across all live rooms with a terminal
    /// eviction frame (account deletion). Rooms without that user's connections
    /// skip the frame in their egress loops.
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
    /// let registry = RoomRegistry::new();
    /// let room = registry
    ///     .get_or_create(&repo, world.id)
    ///     .await
    ///     .unwrap()
    ///     .unwrap();
    ///
    /// // Out-of-band, like `broadcast_aux`: never bumps `current_seq`.
    /// registry.evict_user(gm);
    /// assert_eq!(room.current_seq(), 0);
    /// # }
    /// ```
    pub fn evict_user(&self, user: Uuid) {
        for entry in self.rooms.iter() {
            entry.value().revoke(user, None);
        }
        self.end_agents(|s| s.user == user);
    }

    /// Closes `user`'s live connections to `world` only, and ends the sessions of their programs there, with the same targeted `Evicted` frame
    /// `evict_user` sends, carrying `reason` so the client can say why. Called when the user's membership or role in that world changes, so no
    /// open connection keeps acting on the role it connected with; their connections to other
    /// worlds are untouched. A world with no live room is a no-op.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::room::RoomRegistry;
    /// use shadowcat::ws::protocol::EvictionReason;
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
    /// // Out-of-band, like `broadcast_aux`: never bumps `current_seq`.
    /// registry.evict_member(world.id, gm, EvictionReason::RoleChanged);
    /// assert_eq!(room.current_seq(), 0);
    /// # }
    /// ```
    pub fn evict_member(&self, world: Uuid, user: Uuid, reason: EvictionReason) {
        if let Some(room) = self.get(world) {
            room.revoke(user, Some(reason));
            room.end_agents(|s| s.user == user);
            self.reap_if_empty(world);
        }
    }
}

impl Default for RoomRegistry {
    fn default() -> Self {
        Self::new()
    }
}
