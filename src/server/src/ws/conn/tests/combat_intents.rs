//! These tests exercise `combat::handle_combat_intent`'s wire-dispatch layer.
//!
//! They cover authz per variant, dice-context resolution for `CombatRoll`, and the
//! one-server-authored-command commit via `Room::commit_combat`.
//!
//! The fixture pattern mirrors the harness construction of
//! `timed_handle_move_request_broadcasts_move_stream_no_etx_on_success`.

use super::*;
use crate::auth::role::ServerRole;
use crate::data::document::{DocRole, WorldRole};
use crate::data::engine::combat::{
    CombatEngine, CombatantEngine, CombatantKind, CombatantResource, EffectLifecycleDefaults,
    Enforcement, Formula, Interpretation, MovementRules, Recovery, Resource, ResourceBinding,
    ResourceRegistryEngine, TurnControl,
};
use crate::data::membership::PermissionContext;
use crate::ws::protocol::{
    CombatInput, CombatResourceInput, CombatResultReply, CombatRollEntry, CombatRollInput,
    CombatSetOrderInput, CombatSetTurnInput, ResourceOp,
};
use crate::ws::room::{Room, RoomRegistry};

/// A GM + player, a scene, a player-owned actor-linked token, a `resource-registry` defining
/// `movement`, and a combat with two combatants in order `[player_combatant, hidden_npc]`: the
/// player's own (visible) and the GM's NPC (`permissions.default: none`). Neither combatant is
/// started/active — tests that need a running combat call `CombatStart` themselves.
struct Harness {
    /// The backing repository.
    repo: Arc<SqliteRepository>,
    /// The combat's room.
    room: Arc<Room>,
    /// GM permission context.
    gm: PermissionContext,
    /// Player permission context.
    player: PermissionContext,
    /// The world the fixture lives in.
    world_id: Uuid,
    /// The combat document.
    combat: Uuid,
    /// The player's own combatant.
    player_combatant: Uuid,
    /// The GM's hidden NPC combatant.
    hidden_npc: Uuid,
    /// The scene the combat runs on (and the player's token stands on).
    scene: Uuid,
    /// The player's actor-linked token, bound to `player_combatant`.
    token: Uuid,
    /// Cached `WorldCapDefaults`, for `filter_command`.
    world_defaults: crate::data::document::WorldCapDefaults,
    /// A fresh per-test combat-intent flood budget — every `handle_combat_intent`
    /// call in a test shares this one instance, same as a real connection's
    /// `message_rate`.
    rate: crate::ws::PingRateLimiter,
}

impl Harness {
    /// Reads the combat document's current parsed engine.
    async fn combat_engine(&self) -> CombatEngine {
        let doc = self.repo.get_document(self.combat).await.unwrap().unwrap();
        serde_json::from_value(doc.engine.unwrap()).unwrap()
    }

    /// Rewrites the player's own combatant's `permissions` to `default` plus, when `user_entry` is
    /// `Some`, exactly one `users` entry for the player. `owner` is left as the player throughout —
    /// these cases exist to separate the OWNERSHIP half of `combat::authorize`'s check from the
    /// READABILITY half, so the owner must stay constant while readability varies.
    async fn set_player_combatant_access(&self, default: DocRole, user_entry: Option<DocRole>) {
        let doc = self
            .repo
            .get_document(self.player_combatant)
            .await
            .unwrap()
            .expect("player combatant");
        let mut perms = doc.permissions.clone();
        perms.default = default;
        perms.users.clear();
        if let Some(role) = user_entry {
            perms.users.insert(self.player.user_id, role);
        }
        self.room
            .publish(
                self.repo.as_ref(),
                &self.gm,
                vec![crate::data::command::Operation::Update {
                    doc_id: self.player_combatant,
                    changes: vec![crate::data::command::FieldChange {
                        remove: false,
                        path: "/permissions".into(),
                        old: serde_json::to_value(&doc.permissions).unwrap(),
                        new: serde_json::to_value(&perms).unwrap(),
                    }],
                }],
                0,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
    }

    /// Rewrites the player's own combatant's `/owner`, leaving `permissions` untouched — the
    /// mirror of `set_player_combatant_access`, for the cases that must vary the OWNERSHIP half
    /// of `combat::authorize`'s check while readability and write capability stay constant.
    async fn set_player_combatant_owner(&self, owner: Uuid) {
        let doc = self
            .repo
            .get_document(self.player_combatant)
            .await
            .unwrap()
            .expect("player combatant");
        self.room
            .publish(
                self.repo.as_ref(),
                &self.gm,
                vec![crate::data::command::Operation::Update {
                    doc_id: self.player_combatant,
                    changes: vec![crate::data::command::FieldChange {
                        remove: false,
                        path: "/owner".into(),
                        old: serde_json::to_value(doc.owner).unwrap(),
                        new: serde_json::to_value(Some(owner)).unwrap(),
                    }],
                }],
                0,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
    }

    /// The player's combatant's current parsed engine.
    async fn player_combatant_engine(&self) -> CombatantEngine {
        let doc = self
            .repo
            .get_document(self.player_combatant)
            .await
            .unwrap()
            .unwrap();
        serde_json::from_value(doc.engine.unwrap()).unwrap()
    }

    /// The player's combatant's current `movement` resource value.
    async fn player_movement(&self) -> f64 {
        self.player_combatant_engine().await.resources["movement"].current
    }

    /// Overwrites the combat document's whole `/engine` band with `engine`, via an ordinary
    /// GM-authored `Operation::Update` (`combat::ops::whole_engine_replace` — the same helper
    /// every real transition uses — so this reads the SAME OCC pre-image convention as
    /// production writes).
    async fn set_combat_engine(&self, engine: CombatEngine) {
        let doc = self.repo.get_document(self.combat).await.unwrap().unwrap();
        let change =
            crate::combat::ops::whole_engine_replace(&doc, serde_json::to_value(&engine).unwrap());
        self.room
            .publish(
                self.repo.as_ref(),
                &self.gm,
                vec![crate::data::command::Operation::Update {
                    doc_id: self.combat,
                    changes: vec![change],
                }],
                0,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
    }
}

/// Builds a `Harness` with an inactive combat (`round == 0`, `turn == None`).
async fn combat_harness() -> Harness {
    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let gm_id = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", gm_id, 0).await.unwrap();
    let gm = PermissionContext {
        user_id: gm_id,
        world_role: WorldRole::Gm,
    };

    let player_id = repo
        .create_user("player", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world.id, player_id, WorldRole::Player)
        .await
        .unwrap();
    let player = PermissionContext {
        user_id: player_id,
        world_role: WorldRole::Player,
    };

    let reg = RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let wdoc = crate::data::document::tests::world_scoped_doc;

    let (scene_id, actor_id, token_id, registry_id, combat_id, pc_id, npc_id, npc_actor_id) = (
        crate::test_ids::test_uuid(0xCA01),
        crate::test_ids::test_uuid(0xCA02),
        crate::test_ids::test_uuid(0xCA03),
        crate::test_ids::test_uuid(0xCA04),
        crate::test_ids::test_uuid(0xCA05),
        crate::test_ids::test_uuid(0xCA06),
        crate::test_ids::test_uuid(0xCA07),
        crate::test_ids::test_uuid(0xCA08),
    );

    // Scene the combat runs on.
    let mut scene = wdoc(world.id, scene_id, "scene");
    scene.owner = Some(gm_id);
    scene.system = json!({ "grid": { "kind": "square", "size": 100 } });
    room.publish(
        repo.as_ref(),
        &gm,
        vec![crate::data::command::Operation::Create { doc: scene }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Player-owned actor + token.
    let mut actor = wdoc(world.id, actor_id, "actor");
    actor.owner = Some(player_id);
    actor.engine = Some(json!({
        "displayName": "Player Fixture",
        "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 100.0, "h": 100.0 },
        "shape": "square",
        "conditions": [],
        "prototype": false,
    }));
    room.publish(
        repo.as_ref(),
        &gm,
        vec![crate::data::command::Operation::Create { doc: actor }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let mut token = wdoc(world.id, token_id, "token");
    token.parent_id = Some(scene_id);
    token.owner = Some(player_id);
    token.permissions.users.insert(player_id, DocRole::Owner);
    token.engine = Some(token_engine(50.0, 50.0));
    room.publish(
        repo.as_ref(),
        &gm,
        vec![crate::data::command::Operation::Create { doc: token }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Resource registry: both combatants track a `movement` resource.
    let mut registry = wdoc(world.id, registry_id, "resource-registry");
    registry.owner = Some(gm_id);
    let registry_engine = ResourceRegistryEngine {
        resources: [(
            "movement".to_string(),
            Resource {
                name: "Movement".into(),
                order: 0,
                binding: ResourceBinding::Tracked {
                    max: Formula::Number(10.0),
                    recover: Recovery::default(),
                },
            },
        )]
        .into_iter()
        .collect(),
    };
    registry.engine = Some(serde_json::to_value(&registry_engine).unwrap());
    room.publish(
        repo.as_ref(),
        &gm,
        vec![crate::data::command::Operation::Create { doc: registry }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Channel registry: `CombatRoll`'s channel gate refuses unregistered
    // channels; "table" is the combat roll channel these tests exercise
    // alongside the seeded "general".
    let mut channels = wdoc(
        world.id,
        crate::test_ids::test_uuid(0xCA09),
        "channel-registry",
    );
    channels.owner = Some(gm_id);
    let mut channel_registry = crate::data::engine::ChannelRegistryEngine::seed();
    channel_registry.channels.insert(
        "table".to_string(),
        crate::data::engine::Channel {
            name: "Table".into(),
        },
    );
    channels.engine = Some(serde_json::to_value(&channel_registry).unwrap());
    room.publish(
        repo.as_ref(),
        &gm,
        vec![crate::data::command::Operation::Create { doc: channels }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // The combat itself: inactive, order = [player_combatant, hidden_npc].
    let mut combat = wdoc(world.id, combat_id, "combat");
    combat.owner = Some(gm_id);
    let combat_engine = CombatEngine {
        scene_id,
        active: false,
        round: 0,
        turn: None,
        turn_control: TurnControl::OwnerMayEnd,
        order: vec![pc_id, npc_id],
        movement: MovementRules {
            resource: None,
            interpretation: Interpretation::PerCell,
            enforcement: Enforcement::None,
        },
        effect_cleanup: true,
        rewind_restore: true,
        forward_restore: false,
        turns_taken: 0,
        effect_link: Default::default(),
        effect_lifecycle: EffectLifecycleDefaults::default(),
    };
    combat.engine = Some(serde_json::to_value(&combat_engine).unwrap());
    room.publish(
        repo.as_ref(),
        &gm,
        vec![crate::data::command::Operation::Create { doc: combat }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Player's own (visible) combatant.
    let mut pc = wdoc(world.id, pc_id, "combatant");
    pc.parent_id = Some(combat_id);
    pc.owner = Some(player_id);
    // Visible (not `is_hidden`) — `default: none` is what marks a combatant hidden; the
    // player's own combatant is readable by everyone, writable via `owner`.
    pc.permissions.default = DocRole::Observer;
    pc.permissions.users.insert(player_id, DocRole::Owner);
    let pc_engine = CombatantEngine {
        kind: CombatantKind::Actor {
            token_id: Some(token_id),
            actor_id: Some(actor_id),
        },
        initiative: None,
        tiebreak: 0.0,
        defeated: false,
        group: None,
        resources: [("movement".to_string(), CombatantResource { current: 5.0 })]
            .into_iter()
            .collect(),
    };
    pc.engine = Some(serde_json::to_value(&pc_engine).unwrap());
    room.publish(
        repo.as_ref(),
        &gm,
        vec![crate::data::command::Operation::Create { doc: pc }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // GM's hidden NPC combatant — `permissions.default: none`; no `users` entry for the player.
    let mut npc = wdoc(world.id, npc_id, "combatant");
    npc.parent_id = Some(combat_id);
    npc.owner = Some(gm_id);
    npc.permissions.default = DocRole::None;
    let npc_engine = CombatantEngine {
        kind: CombatantKind::Actor {
            token_id: None,
            actor_id: Some(npc_actor_id),
        },
        initiative: None,
        tiebreak: 0.0,
        defeated: false,
        group: None,
        resources: [("movement".to_string(), CombatantResource { current: 5.0 })]
            .into_iter()
            .collect(),
    };
    npc.engine = Some(serde_json::to_value(&npc_engine).unwrap());
    room.publish(
        repo.as_ref(),
        &gm,
        vec![crate::data::command::Operation::Create { doc: npc }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let world_defaults = repo.world_cap_defaults(world.id).await.unwrap();

    Harness {
        repo,
        room,
        gm,
        player,
        world_id: world.id,
        combat: combat_id,
        player_combatant: pc_id,
        hidden_npc: npc_id,
        scene: scene_id,
        token: token_id,
        world_defaults,
        rate: crate::ws::PingRateLimiter::new(),
    }
}

/// Whether a `handle_combat_intent` reply is the correlated success frame
/// `ServerMsg::CombatResult`, in place of the pre-`CombatResult` `is_none()`
/// success check this module used before a combat intent answered its
/// originator on success.
trait CombatIntentSucceeded {
    /// `true` iff `self` is `Some(ServerMsg::CombatResult(_))`.
    fn succeeded(&self) -> bool;
}

impl CombatIntentSucceeded for Option<ServerMsg> {
    fn succeeded(&self) -> bool {
        matches!(self, Some(ServerMsg::CombatResult(_)))
    }
}

/// Drains `rx` until the next `RoomEvent::Event`, returning its `StoredCommand`. Skips any
/// `RoomEvent::Other` (out-of-band aux frames) in between.
async fn next_event(
    rx: &mut tokio::sync::broadcast::Receiver<crate::ws::room::RoomEvent>,
) -> crate::data::snapshot::StoredCommand {
    loop {
        match rx.recv().await.unwrap() {
            crate::ws::room::RoomEvent::Event(ev) => return (*ev).clone(),
            crate::ws::room::RoomEvent::Other(_) => continue,
        }
    }
}

/// `load_current_docs` against `h`'s repository, for a `filter_command` call under test.
async fn current_docs(
    h: &Harness,
    cmd: &crate::data::command::Command,
) -> std::collections::HashMap<Uuid, crate::data::permission::CurrentDoc> {
    crate::data::permission::load_current_docs(h.repo.as_ref(), cmd).await
}

/// Places a world-readable region carrying a public `chat_notice` trigger for each of the four
/// turn/round boundary events on the player's token's cell, then nudges the token (a genuine
/// position Update) so the placement funnel records the token's region membership — a
/// region-doc create alone never fires, so the region must exist before the placement.
async fn place_boundary_trigger_region(h: &Harness, id: u128) {
    let wdoc = crate::data::document::tests::world_scoped_doc;
    let mut region = wdoc(h.world_id, crate::test_ids::test_uuid(id), "region");
    region.parent_id = Some(h.scene);
    region.owner = Some(h.gm.user_id);
    region.permissions.default = DocRole::Observer;
    region.engine = Some(json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 100.0, 100.0] },
        "behavior": "terrain",
        "cost": 1.0,
        "enabled": true,
        "triggers": [
            { "on": "turn_start", "effect": { "type": "chat_notice", "text": "turn-start", "audience": "public" } },
            { "on": "turn_end", "effect": { "type": "chat_notice", "text": "turn-end", "audience": "public" } },
            { "on": "round_start", "effect": { "type": "chat_notice", "text": "round-start", "audience": "public" } },
            { "on": "round_end", "effect": { "type": "chat_notice", "text": "round-end", "audience": "public" } },
        ],
    }));
    h.room
        .publish(
            h.repo.as_ref(),
            &h.gm,
            vec![crate::data::command::Operation::Create { doc: region }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    h.room
        .publish(
            h.repo.as_ref(),
            &h.gm,
            vec![crate::data::command::Operation::Update {
                doc_id: h.token,
                changes: vec![crate::data::command::FieldChange {
                    remove: false,
                    path: "/engine/x".into(),
                    old: json!(50.0),
                    new: json!(60.0),
                }],
            }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
}

/// The committed `message` docs on the region channel, as a text→count map
/// (order-independent; the pure plan tests pin the ordering).
async fn region_notice_counts(h: &Harness) -> std::collections::HashMap<String, usize> {
    let mut out: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for doc in h.repo.query_documents(h.world_id, "message").await.unwrap() {
        let Ok(engine) =
            serde_json::from_value::<crate::chat::MessageEngine>(doc.engine.clone().unwrap())
        else {
            continue;
        };
        if engine.channel != "region" {
            continue;
        }
        if let crate::chat::Segment::Text { text } = &engine.content[0] {
            *out.entry(text.clone()).or_insert(0) += 1;
        }
    }
    out
}

/// Full GM round trip (`CombatStart` → `CombatAdvance` → `CombatPause` → `CombatEnd`), each call
/// confirmed by a correlated `ServerMsg::CombatResult`. `CombatStart` creates a
/// GM-only `combat-history` record; a player's filtered view of that same broadcast carries no
/// `combat-history` op, the first WS-layer exercise of the document-level secrecy the combat
/// history engine enforces. `CombatEnd` deletes the combat; its children cascade.
/// The combat also rides a turn/round-scoped region trigger end to end: a
/// region on the player's token's cell carries a notice for each of the four
/// boundary events, and every phase the round trip crosses fires it for the
/// token standing inside (CombatStart's `round_start` sweep + `turn_start`
/// settle; CombatAdvance's `turn_end`, the hidden NPC's auto-resolve wrap,
/// and the round-2 `round_end`/`round_start`/`turn_start` that follow).
#[tokio::test]
async fn gm_start_advance_pause_end_round_trip_and_players_get_no_history() {
    let h = combat_harness().await;

    // A trigger-bearing region covering the player's token's cell, placed
    // BEFORE the room subscription below so these setup commands never shift
    // the event stream the history-secrecy assertion drains.
    place_boundary_trigger_region(&h, 0xCA0A).await;

    let (mut gm_rx, _) = h.room.subscribe();

    assert!(handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatStart(CombatInput {
            request_id: crate::test_ids::test_uuid(1),
            combat_id: h.combat,
        }),
        0,
        &h.rate,
    )
    .await
    .succeeded());

    let combat = h.repo.get_document(h.combat).await.unwrap().unwrap();
    let e: CombatEngine = serde_json::from_value(combat.engine.unwrap()).unwrap();
    assert!(e.active && e.round == 1);

    // CombatStart crossed the round-1 `round_start` sweep and settled the
    // player's combatant's `turn_start`: both fire for the token standing in
    // the region (the hidden NPC names no token, so it fires nothing).
    let notices = region_notice_counts(&h).await;
    assert_eq!(
        (notices.get("round-start"), notices.get("turn-start")),
        (Some(&1), Some(&1)),
        "round_start + turn_start fired once each at start: {notices:?}"
    );

    let history = h
        .repo
        .query_children(h.combat)
        .await
        .unwrap()
        .into_iter()
        .find(|d| d.doc_type == "combat-history")
        .unwrap();
    assert_eq!(history.permissions.default, DocRole::None);

    // The player's filtered view of the CombatStart broadcast carries no combat-history op.
    let ev = next_event(&mut gm_rx).await;
    let current = current_docs(&h, &ev.command).await;
    let filtered = crate::data::permission::filter_command(
        &ev.command,
        &ev.snapshot,
        &h.player,
        &h.world_defaults,
        &current,
        |_| None,
    );
    assert!(!filtered.ops.iter().any(|o| matches!(
        o,
        crate::data::command::Operation::Create { doc } if doc.doc_type == "combat-history"
    )));

    assert!(handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatAdvance(CombatInput {
            request_id: crate::test_ids::test_uuid(2),
            combat_id: h.combat,
        }),
        0,
        &h.rate,
    )
    .await
    .succeeded());

    // CombatAdvance ends the player's turn (`turn_end`), auto-resolves the
    // hidden NPC (no token — nothing fires for it), wraps the round
    // (`round_end` + `round_start`), and starts the player's turn again —
    // every one of the four boundary events has now fired exactly once per
    // boundary for the member token.
    let notices = region_notice_counts(&h).await;
    assert_eq!(
        (
            notices.get("turn-end"),
            notices.get("round-end"),
            notices.get("round-start"),
            notices.get("turn-start"),
        ),
        (Some(&1), Some(&1), Some(&2), Some(&2)),
        "all four boundary events fired, each once per boundary crossed: {notices:?}"
    );

    assert!(handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatPause(CombatInput {
            request_id: crate::test_ids::test_uuid(3),
            combat_id: h.combat,
        }),
        0,
        &h.rate,
    )
    .await
    .succeeded());
    assert!(handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatEnd(CombatInput {
            request_id: crate::test_ids::test_uuid(4),
            combat_id: h.combat,
        }),
        0,
        &h.rate,
    )
    .await
    .succeeded());
    assert!(h.repo.get_document(h.combat).await.unwrap().is_none());
    assert!(
        h.repo.query_children(h.combat).await.unwrap().is_empty(),
        "cascade"
    );
    // Pause and End cross no clock boundary, so they fire nothing further.
    assert_eq!(
        region_notice_counts(&h).await.values().sum::<usize>(),
        6,
        "no boundary, no fire"
    );
}

/// `CombatSort`/`CombatRoll`/`CombatResource` cross no clock boundary, so they fire no
/// turn/round region triggers — pinned at the observable level (their transition functions
/// carry no boundary-record channel at all; this test exists so a future change can't grow
/// firing behavior on them silently).
#[tokio::test]
async fn non_boundary_combat_intents_fire_no_region_triggers() {
    let h = combat_harness().await;
    place_boundary_trigger_region(&h, 0xCA0B).await;

    assert!(handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatStart(CombatInput {
            request_id: crate::test_ids::test_uuid(1),
            combat_id: h.combat,
        }),
        0,
        &h.rate,
    )
    .await
    .succeeded());
    let baseline: usize = region_notice_counts(&h).await.values().sum();
    assert_eq!(
        baseline, 2,
        "start's round_start sweep + turn_start settle fired once each"
    );

    for (i, msg) in [
        ClientMsg::CombatResource(CombatResourceInput {
            request_id: crate::test_ids::test_uuid(2),
            combat_id: h.combat,
            combatant_id: h.player_combatant,
            resource: "movement".to_string(),
            op: ResourceOp::Delta { amount: -1.0 },
        }),
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: crate::test_ids::test_uuid(3),
            combat_id: h.combat,
            channel: "general".to_string(),
            rolls: vec![
                CombatRollEntry {
                    combatant_id: h.player_combatant,
                    notation: "1d20".to_string(),
                },
                CombatRollEntry {
                    combatant_id: h.hidden_npc,
                    notation: "1d20".to_string(),
                },
            ],
        }),
        ClientMsg::CombatSort(CombatInput {
            request_id: crate::test_ids::test_uuid(4),
            combat_id: h.combat,
        }),
    ]
    .into_iter()
    .enumerate()
    {
        assert!(
            handle_combat_intent(&h.room, h.repo.as_ref(), &h.gm, msg, i as i64 + 1, &h.rate)
                .await
                .succeeded(),
            "non-boundary intent {i} succeeded"
        );
    }

    assert_eq!(
        region_notice_counts(&h).await.values().sum::<usize>(),
        baseline,
        "sort/roll/resource crossed no boundary and fired nothing"
    );
}

/// A non-GM may `CombatAdvance` only their own current turn under
/// `TurnControl::OwnerMayEnd`; once `GmOnly` holds a hidden turn, the same player is refused with
/// the SAME wording an unknown `combat_id` produces — the information-leak-prevention property
/// `CombatError`'s `Display` exists for.
#[tokio::test]
async fn owner_may_end_only_their_own_turn_and_errors_share_one_wording() {
    let h = combat_harness().await; // order: [player's combatant, hidden NPC]
    handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatStart(CombatInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
        }),
        0,
        &h.rate,
    )
    .await;

    let ok = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::CombatAdvance(CombatInput {
            request_id: crate::test_ids::test_uuid(7),
            combat_id: h.combat,
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(ok.succeeded(), "own turn");

    // The hidden NPC auto-resolved (OwnerMayEnd) and it's the player's turn again; switch to
    // GmOnly and let the GM park the turn on the hidden NPC to hold it.
    let mut gm_only = h.combat_engine().await;
    gm_only.turn_control = TurnControl::GmOnly;
    h.set_combat_engine(gm_only).await;
    handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatAdvance(CombatInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
        }),
        0,
        &h.rate,
    )
    .await;

    let denied = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::CombatAdvance(CombatInput {
            request_id: crate::test_ids::test_uuid(8),
            combat_id: h.combat,
        }),
        0,
        &h.rate,
    )
    .await;
    let unknown = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::CombatAdvance(CombatInput {
            request_id: crate::test_ids::test_uuid(9),
            combat_id: crate::test_ids::test_uuid(0xDEAD),
        }),
        0,
        &h.rate,
    )
    .await;
    let (
        Some(ServerMsg::CombatError { message: m1, .. }),
        Some(ServerMsg::CombatError { message: m2, .. }),
    ) = (denied, unknown)
    else {
        panic!("expected two CombatError replies");
    };
    assert_eq!(
        m1, m2,
        "hidden-turn refusal and unknown-combat refusal are indistinguishable"
    );
}

/// `CombatRoll` resolves the channel's dice context, posts a `GmOnly` message for a hidden
/// combatant, propagates a roll-cap failure as a `CombatError`, and refuses a non-owner rolling
/// for a combatant they don't own.
#[tokio::test]
async fn roll_uses_the_channel_dice_context_and_posts_a_gm_only_message_for_hidden() {
    let h = combat_harness().await;

    let ok = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
            channel: "table".into(),
            rolls: vec![CombatRollEntry {
                combatant_id: h.hidden_npc,
                notation: "1d20".into(),
            }],
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(ok.succeeded());

    let msgs = h.repo.query_documents(h.world_id, "message").await.unwrap();
    assert_eq!(msgs.len(), 1);
    assert_eq!(msgs[0].permissions.default, DocRole::None);

    let bad = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
            channel: "table".into(),
            rolls: vec![CombatRollEntry {
                combatant_id: h.hidden_npc,
                notation: "101d6".into(),
            }],
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(
        matches!(bad, Some(ServerMsg::CombatError { .. })),
        "caps apply"
    );

    let player_on_npc = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
            channel: "table".into(),
            rolls: vec![CombatRollEntry {
                combatant_id: h.hidden_npc,
                notation: "1d20".into(),
            }],
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(matches!(player_on_npc, Some(ServerMsg::CombatError { .. })));
}

/// A `CombatRoll` naming a channel the world's channel-registry does not
/// declare is refused with the unknown-channel `CombatError` wording — the
/// caller supplied the channel string and the registry's keys are
/// member-visible, so the distinct wording discloses nothing.
#[tokio::test]
async fn combat_roll_to_an_unregistered_channel_is_refused() {
    let h = combat_harness().await;
    let refused = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
            channel: "nowhere".into(),
            rolls: vec![CombatRollEntry {
                combatant_id: h.player_combatant,
                notation: "1d20".into(),
            }],
        }),
        0,
        &h.rate,
    )
    .await;
    let Some(ServerMsg::CombatError { message, .. }) = refused else {
        panic!("expected a CombatError refusal");
    };
    assert_eq!(message, "unknown channel");
}

/// A non-GM sending `CombatRoll` with an EMPTY `rolls` list gets refused, not a committed write —
/// an empty list has no entry for `authorize` to check ownership against, so the loop over
/// `rolls` would otherwise vacuously succeed for ANY non-GM world member regardless of any
/// relationship to this combat, and `transition::roll` unconditionally rewrites `/engine/order`
/// even when nothing changed (unlike `sort`, which no-ops a genuine non-change).
#[tokio::test]
async fn combat_roll_with_empty_rolls_is_refused_not_a_vacuous_success() {
    let h = combat_harness().await;
    let order_before = h.combat_engine().await.order;

    let refused = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
            channel: "table".into(),
            rolls: vec![],
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(matches!(refused, Some(ServerMsg::CombatError { .. })));
    assert_eq!(
        h.combat_engine().await.order,
        order_before,
        "no write committed for an empty-rolls request"
    );
}

/// `CombatResource` admits the GM or the combatant's own owner; a player naming a combatant they
/// don't own (the hidden NPC) is refused.
#[tokio::test]
async fn resource_authz_is_gm_or_owner() {
    let h = combat_harness().await;

    let own = ClientMsg::CombatResource(CombatResourceInput {
        request_id: Uuid::nil(),
        combat_id: h.combat,
        combatant_id: h.player_combatant,
        resource: "movement".into(),
        op: ResourceOp::Set { value: 3.0 },
    });
    assert!(
        handle_combat_intent(&h.room, h.repo.as_ref(), &h.player, own, 0, &h.rate)
            .await
            .succeeded()
    );

    let other = ClientMsg::CombatResource(CombatResourceInput {
        request_id: Uuid::nil(),
        combat_id: h.combat,
        combatant_id: h.hidden_npc,
        resource: "movement".into(),
        op: ResourceOp::Set { value: 3.0 },
    });
    assert!(matches!(
        handle_combat_intent(&h.room, h.repo.as_ref(), &h.player, other, 0, &h.rate).await,
        Some(ServerMsg::CombatError { .. })
    ));
}

/// A caller over the per-minute combat-intent flood budget is refused before any doc access —
/// exhausting the budget with cheap GM `CombatSort` calls, the NEXT call is refused with a
/// `CombatError` and never reaches the repository (the combat's `order` is untouched).
#[tokio::test]
async fn combat_dispatch_is_rate_limited() {
    let h = combat_harness().await;
    let rate = crate::ws::PingRateLimiter::new();
    // Exhausts the budget (mirrors `combat::handle_combat_intent`'s 30/min figure) with
    // pre-authorized GM calls so the LAST call below is the one under test.
    for i in 0u128..30 {
        let _ = handle_combat_intent(
            &h.room,
            h.repo.as_ref(),
            &h.gm,
            ClientMsg::CombatSort(CombatInput {
                request_id: crate::test_ids::test_uuid(i),
                combat_id: h.combat,
            }),
            0,
            &rate,
        )
        .await;
    }
    let order_before = h.combat_engine().await.order;
    let refused = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatSort(CombatInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
        }),
        0,
        &rate,
    )
    .await;
    assert!(
        matches!(refused, Some(ServerMsg::CombatError { .. })),
        "over budget"
    );
    assert_eq!(
        h.combat_engine().await.order,
        order_before,
        "no doc access after budget refusal"
    );
}

/// Every `Combat*` `ClientMsg` variant parses from its wire tag, round-tripping
/// through `serde_json`. This proves the WIRE TAG round-trip only — it says nothing about
/// which handler runs. The compiler guarantees that a kind has a row: `commands::dispatch` matches
/// every `ClientMsg` variant with no catch-all, so a `Combat*` variant without one fails the build
/// rather than silently dropping the frame.
#[test]
fn all_combat_frames_round_trip_their_wire_tag() {
    for v in [
        json!({ "type": "combat_start", "request_id": Uuid::nil(), "combat_id": Uuid::nil() }),
        json!({ "type": "combat_pause", "request_id": Uuid::nil(), "combat_id": Uuid::nil() }),
        json!({ "type": "combat_end", "request_id": Uuid::nil(), "combat_id": Uuid::nil() }),
        json!({ "type": "combat_advance", "request_id": Uuid::nil(), "combat_id": Uuid::nil() }),
        json!({ "type": "combat_rewind", "request_id": Uuid::nil(), "combat_id": Uuid::nil() }),
        json!({ "type": "combat_advance_round", "request_id": Uuid::nil(), "combat_id": Uuid::nil() }),
        json!({ "type": "combat_rewind_round", "request_id": Uuid::nil(), "combat_id": Uuid::nil() }),
        json!({ "type": "combat_sort", "request_id": Uuid::nil(), "combat_id": Uuid::nil() }),
        json!({
            "type": "combat_set_turn",
            "request_id": Uuid::nil(),
            "combat_id": Uuid::nil(),
            "combatant_id": Uuid::nil(),
        }),
        json!({
            "type": "combat_set_order",
            "request_id": Uuid::nil(),
            "combat_id": Uuid::nil(),
            "order": [Uuid::nil()],
        }),
        json!({
            "type": "combat_roll",
            "request_id": Uuid::nil(),
            "combat_id": Uuid::nil(),
            "channel": "table",
            "rolls": [{ "combatant_id": Uuid::nil(), "notation": "1d20" }],
        }),
        json!({
            "type": "combat_resource",
            "request_id": Uuid::nil(),
            "combat_id": Uuid::nil(),
            "combatant_id": Uuid::nil(),
            "resource": "movement",
            "op": { "kind": "set", "value": 3.0 },
        }),
    ] {
        let ty = v["type"].as_str().unwrap().to_string();
        assert!(serde_json::from_value::<ClientMsg>(v).is_ok(), "{ty}");
    }
}

/// A concurrent write to a combat racing `Room::commit_combat` surfaces as a clean
/// `DataError::Conflict`, never a lost update: two `CombatResource` ops are built from the SAME
/// snapshot (simulating two clients racing off one stale read); the first commit succeeds, and the
/// second — still carrying the pre-race OCC pre-image — is refused rather than silently
/// overwriting the first commit's write.
#[tokio::test]
async fn concurrent_combat_resource_writes_produce_a_clean_conflict_not_a_lost_update() {
    let h = combat_harness().await;

    let snap = crate::combat::load_snapshot(h.repo.as_ref(), h.world_id, h.combat)
        .await
        .unwrap();
    let ops_a = crate::combat::resource(
        &snap,
        h.player_combatant,
        "movement",
        crate::combat::ResourceOp::Set { value: 1.0 },
    )
    .unwrap();
    let ops_b = crate::combat::resource(
        &snap,
        h.player_combatant,
        "movement",
        crate::combat::ResourceOp::Set { value: 2.0 },
    )
    .unwrap();

    h.room
        .commit_combat(h.repo.as_ref(), &h.player, ops_a, 0)
        .await
        .expect("first commit off the shared snapshot succeeds");

    let second = h
        .room
        .commit_combat(h.repo.as_ref(), &h.player, ops_b, 0)
        .await;
    assert!(
        matches!(second, Err(crate::data::DataError::Conflict(_))),
        "a second write off the SAME stale snapshot must conflict cleanly, not silently overwrite \
         the first: got {second:?}"
    );

    // The first write's value survived; the second never applied.
    let combatant = h
        .repo
        .get_document(h.player_combatant)
        .await
        .unwrap()
        .unwrap();
    let engine: CombatantEngine = serde_json::from_value(combatant.engine.unwrap()).unwrap();
    assert_eq!(engine.resources["movement"].current, 1.0);
}

/// `CombatRewind` end to end through the WS handler — the only intent whose ops include an
/// `Operation::Create` under `WriteOrigin::CombatTransition` (the server re-`Create`ing a
/// combatant an earlier auto-resolution deleted). Also exercises the per-boundary history
/// records: the walk crosses the event's own boundary, so a rewind can land on it.
#[tokio::test]
async fn gm_rewind_recreates_a_deleted_event_combatant_and_rebuilds_the_order() {
    let h = combat_harness().await;
    let wdoc = crate::data::document::tests::world_scoped_doc;
    let event_id = crate::test_ids::test_uuid(0xCA10);

    // A one-shot Event between the player's combatant and the hidden NPC: it resolves and
    // deletes itself on the advance that reaches it.
    let mut ev = wdoc(h.world_id, event_id, "combatant");
    ev.parent_id = Some(h.combat);
    ev.owner = Some(h.gm.user_id);
    ev.name = Some("Lair action".to_string());
    ev.permissions.default = DocRole::Observer;
    ev.engine = Some(
        serde_json::to_value(&CombatantEngine {
            kind: CombatantKind::Event {
                lifespan: Some(1),
                message: None,
            },
            initiative: None,
            tiebreak: 0.0,
            defeated: false,
            group: None,
            resources: Default::default(),
        })
        .unwrap(),
    );
    h.room
        .publish(
            h.repo.as_ref(),
            &h.gm,
            vec![crate::data::command::Operation::Create { doc: ev }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    let mut engine = h.combat_engine().await;
    engine.order = vec![h.player_combatant, event_id, h.hidden_npc];
    h.set_combat_engine(engine).await;

    for (i, msg) in [
        ClientMsg::CombatStart(CombatInput {
            request_id: crate::test_ids::test_uuid(1),
            combat_id: h.combat,
        }),
        ClientMsg::CombatAdvance(CombatInput {
            request_id: crate::test_ids::test_uuid(2),
            combat_id: h.combat,
        }),
    ]
    .into_iter()
    .enumerate()
    {
        assert!(
            handle_combat_intent(&h.room, h.repo.as_ref(), &h.gm, msg, 0, &h.rate)
                .await
                .succeeded(),
            "step {i} refused"
        );
    }
    assert!(
        h.repo.get_document(event_id).await.unwrap().is_none(),
        "the advance resolved and deleted the one-shot event"
    );

    // Two rewinds: the first lands on the hidden NPC's own boundary, the second on the event's
    // — the one captured while it was still alive, so restoring it re-`Create`s the document.
    for i in 0..2u32 {
        assert!(
            handle_combat_intent(
                &h.room,
                h.repo.as_ref(),
                &h.gm,
                ClientMsg::CombatRewind(CombatInput {
                    request_id: crate::test_ids::test_uuid(10 + u128::from(i)),
                    combat_id: h.combat,
                }),
                0,
                &h.rate,
            )
            .await
            .succeeded(),
            "rewind {i} refused"
        );
    }

    let restored = h
        .repo
        .get_document(event_id)
        .await
        .unwrap()
        .expect("the rewind re-Created the deleted event combatant");
    assert_eq!(restored.doc_type, "combatant");
    assert_eq!(restored.parent_id, Some(h.combat));
    assert_eq!(restored.name.as_deref(), Some("Lair action"));
    let e: CombatantEngine = serde_json::from_value(restored.engine.unwrap()).unwrap();
    assert!(matches!(
        e.kind,
        CombatantKind::Event {
            lifespan: Some(1),
            ..
        }
    ));

    let engine = h.combat_engine().await;
    assert!(
        engine.order.contains(&event_id),
        "/engine/order was rebuilt so the re-Created event is reachable by a future walk"
    );
    assert_eq!(
        engine.turn,
        Some(event_id),
        "the clock sits on the boundary the record described"
    );
}

/// `CombatSort` end to end through the WS handler: GM-only, and it rewrites `/engine/order` from
/// the combatants' current initiatives.
#[tokio::test]
async fn gm_sort_rewrites_the_order_from_current_initiatives_and_players_are_refused() {
    let h = combat_harness().await;
    // The hidden NPC out-rolls the player's combatant, so a correct sort must swap the pair.
    for (id, initiative) in [(h.player_combatant, 3.0f64), (h.hidden_npc, 19.0f64)] {
        let doc = h.repo.get_document(id).await.unwrap().unwrap();
        h.room
            .publish(
                h.repo.as_ref(),
                &h.gm,
                vec![crate::data::command::Operation::Update {
                    doc_id: id,
                    changes: vec![crate::combat::ops::set_engine(
                        &doc,
                        "/engine/initiative",
                        json!(initiative),
                    )
                    .unwrap()],
                }],
                0,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
    }

    let refusal = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::CombatSort(CombatInput {
            request_id: crate::test_ids::test_uuid(1),
            combat_id: h.combat,
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(
        matches!(refusal, Some(ServerMsg::CombatError { .. })),
        "CombatSort is GM-only"
    );
    assert_eq!(
        h.combat_engine().await.order,
        vec![h.player_combatant, h.hidden_npc],
        "the refused player intent left the order untouched"
    );

    assert!(handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatSort(CombatInput {
            request_id: crate::test_ids::test_uuid(2),
            combat_id: h.combat,
        }),
        0,
        &h.rate,
    )
    .await
    .succeeded());
    assert_eq!(
        h.combat_engine().await.order,
        vec![h.hidden_npc, h.player_combatant],
        "sorted by initiative descending"
    );
}

/// `combat::authorize`'s readability half is whole-document `cap::READ`, not a
/// `permissions.default` test, so a per-user `permissions.users` entry decides it — direction
/// one: a `default: observer` combatant carrying `permissions.users[player] = None` is NOT
/// readable by that player (the per-user entry wins over the default in `effective_role`), even
/// though they remain its `owner`. Every combatant-gated intent must refuse them.
///
/// This is an AUTHORIZATION hole, not merely a disclosure one: these ops commit under
/// `WriteOrigin::CombatTransition`, which waives `apply_intent`'s own per-op ownership check, so
/// `authorize` is the only gate standing between the frame and the write.
#[tokio::test]
async fn a_per_user_override_refuses_the_owner_of_an_unreadable_combatant() {
    let h = combat_harness().await;
    h.set_player_combatant_access(DocRole::Observer, Some(DocRole::None))
        .await;
    let before = h.player_movement().await;

    // Park the turn on the player's own combatant under `OwnerMayEnd`, so the ONLY thing standing
    // between the player and a successful `CombatAdvance` is the readability half.
    let mut running = h.combat_engine().await;
    running.active = true;
    running.round = 1;
    running.turn = Some(h.player_combatant);
    running.turn_control = TurnControl::OwnerMayEnd;
    h.set_combat_engine(running).await;

    for msg in [
        ClientMsg::CombatResource(CombatResourceInput {
            request_id: crate::test_ids::test_uuid(1),
            combat_id: h.combat,
            combatant_id: h.player_combatant,
            resource: "movement".into(),
            op: ResourceOp::Set { value: 1.0 },
        }),
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: crate::test_ids::test_uuid(2),
            combat_id: h.combat,
            channel: "table".into(),
            rolls: vec![CombatRollEntry {
                combatant_id: h.player_combatant,
                notation: "1d20".into(),
            }],
        }),
        ClientMsg::CombatAdvance(CombatInput {
            request_id: crate::test_ids::test_uuid(3),
            combat_id: h.combat,
        }),
    ] {
        assert!(
            matches!(
                handle_combat_intent(&h.room, h.repo.as_ref(), &h.player, msg, 0, &h.rate).await,
                Some(ServerMsg::CombatError { .. })
            ),
            "a combatant this caller cannot READ must not admit their combat writes, whatever \
             `permissions.default` says"
        );
    }
    assert_eq!(
        h.player_movement().await,
        before,
        "no refused intent committed a write"
    );
    assert_eq!(
        h.combat_engine().await.turn,
        Some(h.player_combatant),
        "the refused advance left the clock where it was"
    );
}

/// The other direction of the same rule: a `default: none` combatant carrying
/// `permissions.users[player] = Owner` IS readable by that player — they genuinely receive that
/// document at egress — so its owner may act on it. Refusing them here would be a fail-closed
/// over-refusal, silently substituting `settle_turn`'s auto-resolve for a turn its owner is
/// entitled to take. Same shape as
/// `a_per_user_override_refuses_the_owner_of_an_unreadable_combatant`, reached through the
/// per-user grant instead of the override.
#[tokio::test]
async fn a_per_user_grant_admits_the_owner_of_a_default_hidden_combatant() {
    let h = combat_harness().await;
    h.set_player_combatant_access(DocRole::None, Some(DocRole::Owner))
        .await;

    assert!(
        handle_combat_intent(
            &h.room,
            h.repo.as_ref(),
            &h.player,
            ClientMsg::CombatResource(CombatResourceInput {
                request_id: crate::test_ids::test_uuid(1),
                combat_id: h.combat,
                combatant_id: h.player_combatant,
                resource: "movement".into(),
                op: ResourceOp::Set { value: 1.0 },
            }),
            0,
            &h.rate,
        )
        .await
        .succeeded(),
        "the owner of a readable combatant may spend its resources"
    );
    assert_eq!(
        h.player_movement().await,
        1.0,
        "the admitted intent actually committed its write"
    );

    assert!(
        handle_combat_intent(
            &h.room,
            h.repo.as_ref(),
            &h.player,
            ClientMsg::CombatRoll(CombatRollInput {
                request_id: crate::test_ids::test_uuid(2),
                combat_id: h.combat,
                channel: "table".into(),
                rolls: vec![CombatRollEntry {
                    combatant_id: h.player_combatant,
                    notation: "1d20".into(),
                }],
            }),
            0,
            &h.rate,
        )
        .await
        .succeeded(),
        "the owner of a readable combatant may roll its initiative"
    );

    // Park the turn on that same combatant under `OwnerMayEnd` and let its owner end it.
    let mut running = h.combat_engine().await;
    running.active = true;
    running.round = 1;
    running.turn = Some(h.player_combatant);
    running.turn_control = TurnControl::OwnerMayEnd;
    h.set_combat_engine(running).await;
    assert!(
        handle_combat_intent(
            &h.room,
            h.repo.as_ref(),
            &h.player,
            ClientMsg::CombatAdvance(CombatInput {
                request_id: crate::test_ids::test_uuid(3),
                combat_id: h.combat,
            }),
            0,
            &h.rate,
        )
        .await
        .succeeded(),
        "the owner of a readable combatant may end its own turn"
    );
}

/// Ownership is NOT a proxy for write capability on a combatant: `effective_role`'s ownership
/// floor is scoped to `TOKEN_DOC_TYPE`, so a combatant's `owner` with no `permissions.users`
/// entry resolves through `permissions.default` alone. At `DocRole::Observer` that yields
/// `cap::READ` WITHOUT `cap::WRITE_FIELDS` — readable, not writable — and the two intents that
/// write the combatant's own `engine` band (`CombatResource` via `transition::resource`,
/// `CombatRoll` via `transition::roll`) must refuse them, because
/// `WriteOrigin::CombatTransition` waives `apply_intent`'s own capability check and leaves
/// `combat::authorize` as the only gate.
///
/// `CombatAdvance` is the discriminator in the same permission shape: it authors no content on
/// the combatant (the writes `transition::advance` produces are server-computed clock
/// consequences — see `CombatantAct::EndsTurn`), so "owns the current turn" stays a pure
/// ownership-plus-readability rule and must still be ADMITTED. A fix that demanded write
/// capability uniformly would refuse it and silently substitute `settle_turn`'s auto-resolve for
/// a turn its owner may take.
#[tokio::test]
async fn a_combatant_owner_without_write_capability_may_end_its_turn_but_not_write_it() {
    let h = combat_harness().await;
    // Owner throughout, readable throughout, and no `users` entry — so the ONLY thing varying
    // from `a_per_user_grant_admits_the_owner_of_a_default_hidden_combatant` is that the
    // resolved `DocRole` is `Observer` (READ) instead of `Owner` (READ + WRITE_FIELDS).
    h.set_player_combatant_access(DocRole::Observer, None).await;
    let before = h.player_movement().await;

    for msg in [
        ClientMsg::CombatResource(CombatResourceInput {
            request_id: crate::test_ids::test_uuid(1),
            combat_id: h.combat,
            combatant_id: h.player_combatant,
            resource: "movement".into(),
            op: ResourceOp::Set { value: 1.0 },
        }),
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: crate::test_ids::test_uuid(2),
            combat_id: h.combat,
            channel: "table".into(),
            rolls: vec![CombatRollEntry {
                combatant_id: h.player_combatant,
                notation: "1d20".into(),
            }],
        }),
    ] {
        assert!(
            matches!(
                handle_combat_intent(&h.room, h.repo.as_ref(), &h.player, msg, 0, &h.rate).await,
                Some(ServerMsg::CombatError { .. })
            ),
            "an owner holding READ but not the capability the write requires must be refused"
        );
    }
    assert_eq!(
        h.player_movement().await,
        before,
        "no refused intent committed a write"
    );
    assert_eq!(
        h.player_combatant_engine().await.initiative,
        None,
        "the refused roll wrote no initiative"
    );

    // Same document, same permissions, the one intent that writes nothing on it.
    let mut running = h.combat_engine().await;
    running.active = true;
    running.round = 1;
    running.turn = Some(h.player_combatant);
    running.turn_control = TurnControl::OwnerMayEnd;
    h.set_combat_engine(running).await;
    assert!(
        handle_combat_intent(
            &h.room,
            h.repo.as_ref(),
            &h.player,
            ClientMsg::CombatAdvance(CombatInput {
                request_id: crate::test_ids::test_uuid(3),
                combat_id: h.combat,
            }),
            0,
            &h.rate,
        )
        .await
        .succeeded(),
        "ending your own turn needs ownership and readability, never write capability"
    );
    // `hidden_npc` is hidden and `turn_control` is `OwnerMayEnd`, so `settle_turn` auto-resolves
    // it and walks on, wrapping the order back to the player's own combatant a round later.
    let after = h.combat_engine().await;
    assert_eq!(
        (after.round, after.turn),
        (2, Some(h.player_combatant)),
        "the admitted advance actually moved the clock"
    );
}

/// The capability is demanded ALONGSIDE ownership, never instead of it: a caller holding
/// `permissions.users[player] = Owner` (hence `cap::READ` and `cap::WRITE_FIELDS`) on a
/// combatant whose `/owner` is someone else is still refused every combatant-gated intent. A
/// combat intent is an act BY a combatant's owner — such a caller may write that document
/// through an ordinary `Intent`, but may not drive the clock with it.
#[tokio::test]
async fn write_capability_without_ownership_does_not_admit_a_combat_intent() {
    let h = combat_harness().await;
    h.set_player_combatant_owner(h.gm.user_id).await;
    let before = h.player_movement().await;

    let mut running = h.combat_engine().await;
    running.active = true;
    running.round = 1;
    running.turn = Some(h.player_combatant);
    running.turn_control = TurnControl::OwnerMayEnd;
    h.set_combat_engine(running).await;

    for msg in [
        ClientMsg::CombatResource(CombatResourceInput {
            request_id: crate::test_ids::test_uuid(1),
            combat_id: h.combat,
            combatant_id: h.player_combatant,
            resource: "movement".into(),
            op: ResourceOp::Set { value: 1.0 },
        }),
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: crate::test_ids::test_uuid(2),
            combat_id: h.combat,
            channel: "table".into(),
            rolls: vec![CombatRollEntry {
                combatant_id: h.player_combatant,
                notation: "1d20".into(),
            }],
        }),
        ClientMsg::CombatAdvance(CombatInput {
            request_id: crate::test_ids::test_uuid(3),
            combat_id: h.combat,
        }),
    ] {
        assert!(
            matches!(
                handle_combat_intent(&h.room, h.repo.as_ref(), &h.player, msg, 0, &h.rate).await,
                Some(ServerMsg::CombatError { .. })
            ),
            "holding the write capability on someone else's combatant admits no combat intent"
        );
    }
    assert_eq!(
        h.player_movement().await,
        before,
        "no refused intent committed a write"
    );
    assert_eq!(
        h.combat_engine().await.turn,
        Some(h.player_combatant),
        "the refused advance left the clock where it was"
    );
}

/// `CombatRoll` notation is a TEMPLATE: each entry's references resolve server-side against
/// that combatant's formula host (here the player's linked actor, whose `system.init` is 4);
/// the stored roll keeps the author's template text with the value as a labeled chip. A roll
/// for a combatant with no resolvable host fails with the unknown-reference error.
#[tokio::test]
async fn roll_notation_references_resolve_against_each_combatants_host() {
    let h = combat_harness().await;

    // Give the player's actor an `init` leaf.
    let actor = h
        .repo
        .query_documents(h.world_id, "actor")
        .await
        .unwrap()
        .into_iter()
        .next()
        .unwrap();
    h.room
        .publish(
            h.repo.as_ref(),
            &h.gm,
            vec![crate::data::command::Operation::Update {
                doc_id: actor.id,
                changes: vec![crate::data::command::FieldChange {
                    remove: false,
                    path: "/system".into(),
                    old: actor.system.clone(),
                    new: serde_json::json!({ "init": 4 }),
                }],
            }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();

    let ok = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
            channel: "general".into(),
            rolls: vec![CombatRollEntry {
                combatant_id: h.player_combatant,
                notation: "1d1+init".into(),
            }],
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(
        ok.succeeded(),
        "the player's roll for their own combatant commits"
    );

    let pc = h
        .repo
        .get_document(h.player_combatant)
        .await
        .unwrap()
        .unwrap();
    let pc_engine: CombatantEngine = serde_json::from_value(pc.engine.unwrap()).unwrap();
    assert_eq!(pc_engine.initiative, Some(1.0 + 4.0));

    let msgs = h.repo.query_documents(h.world_id, "message").await.unwrap();
    assert_eq!(msgs.len(), 1);
    let content = &msgs[0].engine.as_ref().unwrap()["content"];
    assert_eq!(content[0]["formula"], "1d1+init");
    assert_eq!(content[0]["outcome"]["labeled_consts"][0]["label"], "init");
    assert_eq!(content[0]["outcome"]["labeled_consts"][0]["value"], 4);

    // The hidden NPC's actor document was never created: no host, so the
    // reference cannot resolve and the intent refuses.
    let refused = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
            channel: "general".into(),
            rolls: vec![CombatRollEntry {
                combatant_id: h.hidden_npc,
                notation: "1d1+init".into(),
            }],
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(matches!(refused, Some(ServerMsg::CombatError { .. })));
}

/// The embedded-copy case of the `CombatRoll` host rule: when the combatant's token embeds an
/// actor copy, the roll's references read the COPY — never the linked actor — exactly the
/// precedence `combat::eval::formula_host` declares (here: copy's `init` 9 beats the linked
/// actor's 1).
#[tokio::test]
async fn roll_notation_resolves_against_the_token_embedded_actor_copy() {
    let h = combat_harness().await;
    let wdoc = crate::data::document::tests::world_scoped_doc;

    let actor_engine = serde_json::json!({
        "displayName": "Emb Fixture",
        "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 100.0, "h": 100.0 },
        "shape": "square",
        "conditions": [],
        "prototype": false,
    });
    // The linked actor: `init` 1 — must NOT be read.
    let linked_id = crate::test_ids::test_uuid(0xCA10);
    let mut linked = wdoc(h.world_id, linked_id, "actor");
    linked.owner = Some(h.gm.user_id);
    linked.engine = Some(actor_engine.clone());
    linked.system = serde_json::json!({ "init": 1 });
    // The embedded copy: `init` 9 — the host the roll must resolve against.
    let mut copy = wdoc(h.world_id, crate::test_ids::test_uuid(0xCA11), "actor");
    copy.engine = Some(actor_engine);
    copy.system = serde_json::json!({ "init": 9 });
    let token_id = crate::test_ids::test_uuid(0xCA12);
    let mut token = wdoc(h.world_id, token_id, "token");
    token.owner = Some(h.gm.user_id);
    token.engine = Some(token_engine(50.0, 50.0));
    token.embedded.insert("actor".to_string(), vec![copy]);
    // The combatant naming that token (and the linked actor, for the precedence test).
    let combatant_id = crate::test_ids::test_uuid(0xCA13);
    let mut combatant = wdoc(h.world_id, combatant_id, "combatant");
    combatant.parent_id = Some(h.combat);
    combatant.owner = Some(h.gm.user_id);
    combatant.engine = Some(
        serde_json::to_value(CombatantEngine {
            kind: CombatantKind::Actor {
                token_id: Some(token_id),
                actor_id: Some(linked_id),
            },
            initiative: None,
            tiebreak: 0.0,
            defeated: false,
            group: None,
            resources: Default::default(),
        })
        .unwrap(),
    );
    h.room
        .publish(
            h.repo.as_ref(),
            &h.gm,
            vec![
                crate::data::command::Operation::Create { doc: linked },
                crate::data::command::Operation::Create { doc: token },
                crate::data::command::Operation::Create { doc: combatant },
            ],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();

    let ok = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
            channel: "general".into(),
            rolls: vec![CombatRollEntry {
                combatant_id,
                notation: "1d1+init".into(),
            }],
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(ok.succeeded(), "the roll commits");

    let doc = h.repo.get_document(combatant_id).await.unwrap().unwrap();
    let engine: CombatantEngine = serde_json::from_value(doc.engine.unwrap()).unwrap();
    assert_eq!(
        engine.initiative,
        Some(1.0 + 9.0),
        "the embedded copy's init won over the linked actor's"
    );
    let msgs = h.repo.query_documents(h.world_id, "message").await.unwrap();
    let content = &msgs[0].engine.as_ref().unwrap()["content"];
    assert_eq!(content[0]["outcome"]["labeled_consts"][0]["value"], 9);
}

/// A GM `CombatStart` yields exactly one `CombatResult` to the originator, whose `seq` equals the
/// broadcast `Event`'s `seq` — the correlation `WsClient.combat()` resolves on. A second
/// connected player's subscription to the same room only ever observes the broadcast `Event`,
/// never a `CombatResult` (which is never broadcast — `handle_combat_intent` returns it only to
/// the connection that dispatches it).
#[tokio::test]
async fn combat_result_reaches_only_the_originator_and_matches_the_broadcast_seq() {
    let h = combat_harness().await;
    let (mut gm_rx, _) = h.room.subscribe();
    let (mut player_rx, _) = h.room.subscribe();

    let reply = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatStart(CombatInput {
            request_id: crate::test_ids::test_uuid(1),
            combat_id: h.combat,
        }),
        0,
        &h.rate,
    )
    .await;
    let Some(ServerMsg::CombatResult(CombatResultReply { request_id, seq })) = reply else {
        panic!("expected a CombatResult, got {reply:?}");
    };
    assert_eq!(request_id, crate::test_ids::test_uuid(1));

    let gm_event = next_event(&mut gm_rx).await;
    assert_eq!(
        gm_event.command.seq, seq,
        "the CombatResult's seq matches the broadcast Event's seq"
    );
    let player_event = next_event(&mut player_rx).await;
    assert_eq!(
        player_event.command.seq, seq,
        "the second connection observes the same committed Event"
    );
    // Neither connection's channel carries anything but the one `RoomEvent::Event` above —
    // `CombatResult` is returned to the caller directly and never reaches `Room.tx` at all, so
    // there is no second frame for either subscriber to drain.
}

/// A rejected combat intent yields `CombatError` and never a `CombatResult`.
#[tokio::test]
async fn a_rejected_combat_intent_never_yields_a_combat_result() {
    let h = combat_harness().await;
    let refused = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::CombatStart(CombatInput {
            request_id: crate::test_ids::test_uuid(1),
            combat_id: h.combat,
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(
        matches!(refused, Some(ServerMsg::CombatError { .. })),
        "CombatStart is GM-only"
    );
    assert!(
        !refused.succeeded(),
        "a rejection must never be mistaken for a CombatResult"
    );
}

/// Creates a `combatant-group` child of the harness combat and points each of `members` at it,
/// through ordinary GM writes, returning the group id.
async fn make_group(h: &Harness, members: &[Uuid]) -> Uuid {
    let group_id = crate::test_ids::test_uuid(0x77);
    let mut group =
        crate::data::document::tests::world_scoped_doc(h.world_id, group_id, "combatant-group");
    group.parent_id = Some(h.combat);
    group.owner = Some(h.gm.user_id);
    group.engine = Some(serde_json::json!({ "name": "Swarm", "color": null }));
    h.room
        .publish(
            h.repo.as_ref(),
            &h.gm,
            vec![crate::data::command::Operation::Create { doc: group }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    for member in members {
        h.room
            .publish(
                h.repo.as_ref(),
                &h.gm,
                vec![crate::data::command::Operation::Update {
                    doc_id: *member,
                    changes: vec![crate::data::command::FieldChange {
                        remove: false,
                        path: "/engine/group".into(),
                        old: serde_json::Value::Null,
                        new: serde_json::json!(group_id),
                    }],
                }],
                0,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
    }
    group_id
}

/// The `initiative` currently stored on combatant `id`.
async fn stored_initiative(h: &Harness, id: Uuid) -> Option<f64> {
    let doc = h.repo.get_document(id).await.unwrap().unwrap();
    serde_json::from_value::<CombatantEngine>(doc.engine.unwrap())
        .unwrap()
        .initiative
}

/// The stored `/engine/group` of a combatant: its group id, or null when ungrouped.
async fn stored_group(h: &Harness, id: Uuid) -> serde_json::Value {
    let doc = h.repo.get_document(id).await.unwrap().unwrap();
    doc.engine.unwrap()["group"].clone()
}

/// A GM rolling a group id stamps one result on every member and posts one message.
#[tokio::test]
async fn a_gm_group_roll_stamps_every_member_and_posts_one_message() {
    let h = combat_harness().await;
    let group = make_group(&h, &[h.player_combatant, h.hidden_npc]).await;
    let ok = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
            channel: "table".into(),
            rolls: vec![CombatRollEntry {
                combatant_id: group,
                notation: "1d20".into(),
            }],
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(ok.succeeded());
    let a = stored_initiative(&h, h.player_combatant).await;
    assert!(a.is_some());
    assert_eq!(a, stored_initiative(&h, h.hidden_npc).await);
    let msgs = h.repo.query_documents(h.world_id, "message").await.unwrap();
    assert_eq!(
        msgs.len(),
        1,
        "one message for the group, not one per member"
    );
    assert_eq!(
        msgs[0].permissions.default,
        DocRole::None,
        "a hidden member makes the group's message GM-only"
    );
}

/// Deleting a group in one batch (members' `/engine/group` set to null, then the group delete)
/// is accepted, and the former members then roll as individuals, each with its own result.
#[tokio::test]
async fn a_deleted_group_leaves_its_members_rollable() {
    let h = combat_harness().await;
    let group = make_group(&h, &[h.player_combatant, h.hidden_npc]).await;
    let group_doc = h.repo.get_document(group).await.unwrap().unwrap();
    let hidden_permissions = serde_json::to_value(
        h.repo
            .get_document(h.hidden_npc)
            .await
            .unwrap()
            .unwrap()
            .permissions,
    )
    .unwrap();
    for member in [h.player_combatant, h.hidden_npc] {
        assert_eq!(stored_group(&h, member).await, serde_json::json!(group));
    }
    let mut ops: Vec<crate::data::command::Operation> = [h.player_combatant, h.hidden_npc]
        .iter()
        .map(|member| crate::data::command::Operation::Update {
            doc_id: *member,
            changes: vec![crate::data::command::FieldChange {
                remove: false,
                path: "/engine/group".into(),
                old: serde_json::json!(group),
                new: serde_json::Value::Null,
            }],
        })
        .collect();
    ops.push(crate::data::command::Operation::Delete { doc: group_doc });
    h.room
        .publish(h.repo.as_ref(), &h.gm, ops, 0, WriteOrigin::Client)
        .await
        .expect("the server accepts a group deletion intent");
    assert!(h.repo.get_document(group).await.unwrap().is_none());
    for member in [h.player_combatant, h.hidden_npc] {
        assert_eq!(stored_group(&h, member).await, serde_json::Value::Null);
    }
    let hidden_after = h.repo.get_document(h.hidden_npc).await.unwrap().unwrap();
    assert_eq!(
        serde_json::to_value(hidden_after.permissions).unwrap(),
        hidden_permissions,
        "deleting the group leaves the hidden member's permissions unchanged"
    );
    let ok = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
            channel: "table".into(),
            rolls: vec![
                CombatRollEntry {
                    combatant_id: h.player_combatant,
                    notation: "1d20".into(),
                },
                CombatRollEntry {
                    combatant_id: h.hidden_npc,
                    notation: "1d20".into(),
                },
            ],
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(ok.succeeded());
    assert!(stored_initiative(&h, h.player_combatant).await.is_some());
    assert!(stored_initiative(&h, h.hidden_npc).await.is_some());
}

/// A player may not roll a group holding a combatant they do not own: the refusal is whole, so
/// the player's own member is not rolled either.
#[tokio::test]
async fn a_player_cannot_roll_a_group_holding_a_combatant_they_do_not_own() {
    let h = combat_harness().await;
    let group = make_group(&h, &[h.player_combatant, h.hidden_npc]).await;
    let refused = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
            channel: "table".into(),
            rolls: vec![CombatRollEntry {
                combatant_id: group,
                notation: "1d20".into(),
            }],
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(matches!(refused, Some(ServerMsg::CombatError { .. })));
    assert_eq!(stored_initiative(&h, h.player_combatant).await, None);
}

/// A player may roll a group whose every member they own.
#[tokio::test]
async fn a_player_may_roll_a_group_of_only_their_own_combatants() {
    let h = combat_harness().await;
    let group = make_group(&h, &[h.player_combatant]).await;
    let ok = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
            channel: "table".into(),
            rolls: vec![CombatRollEntry {
                combatant_id: group,
                notation: "1d20".into(),
            }],
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(ok.succeeded());
    assert!(stored_initiative(&h, h.player_combatant).await.is_some());
}

/// Naming a group and one of its members in one roll writes that member twice, so it is refused.
#[tokio::test]
async fn naming_a_group_and_its_member_in_one_roll_is_a_duplicate() {
    let h = combat_harness().await;
    let group = make_group(&h, &[h.player_combatant]).await;
    let refused = handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::CombatRoll(CombatRollInput {
            request_id: Uuid::nil(),
            combat_id: h.combat,
            channel: "table".into(),
            rolls: vec![
                CombatRollEntry {
                    combatant_id: group,
                    notation: "1d20".into(),
                },
                CombatRollEntry {
                    combatant_id: h.player_combatant,
                    notation: "1d20".into(),
                },
            ],
        }),
        0,
        &h.rate,
    )
    .await;
    assert!(matches!(refused, Some(ServerMsg::CombatError { .. })));
    assert_eq!(stored_initiative(&h, h.player_combatant).await, None);
}

/// Two more visible, GM-owned combatants joined to the harness's combat and the hidden NPC removed,
/// so the order is `[player_combatant, a, b]`: three turns, every one a real stop. The player's
/// combatant is first, owned by the player, under `TurnControl::OwnerMayEnd`.
async fn three_turn_harness() -> Harness {
    let h = combat_harness().await;
    let wdoc = crate::data::document::tests::world_scoped_doc;
    let (a, b) = (
        crate::test_ids::test_uuid(0xCB01),
        crate::test_ids::test_uuid(0xCB02),
    );
    let mut ops = Vec::new();
    for id in [a, b] {
        let mut doc = wdoc(h.world_id, id, "combatant");
        doc.parent_id = Some(h.combat);
        doc.owner = Some(h.gm.user_id);
        doc.permissions.default = DocRole::Observer;
        doc.engine = Some(
            serde_json::to_value(&CombatantEngine {
                kind: CombatantKind::Actor {
                    token_id: None,
                    actor_id: Some(crate::test_ids::test_uuid(0xCB10)),
                },
                initiative: None,
                tiebreak: 0.0,
                defeated: false,
                group: None,
                resources: Default::default(),
            })
            .unwrap(),
        );
        ops.push(crate::data::command::Operation::Create { doc });
    }
    h.room
        .publish(h.repo.as_ref(), &h.gm, ops, 0, WriteOrigin::Client)
        .await
        .unwrap();
    let mut engine = h.combat_engine().await;
    engine.order = vec![h.player_combatant, a, b];
    h.set_combat_engine(engine).await;
    let npc = h.repo.get_document(h.hidden_npc).await.unwrap().unwrap();
    h.room
        .publish(
            h.repo.as_ref(),
            &h.gm,
            vec![crate::data::command::Operation::Delete { doc: npc }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    h
}

/// Sends the combat intent `build(request_id, combat_id)` as `ctx` and returns the reply.
async fn send_combat(
    h: &Harness,
    ctx: &PermissionContext,
    n: u128,
    build: fn(Uuid, Uuid) -> ClientMsg,
) -> Option<ServerMsg> {
    handle_combat_intent(
        &h.room,
        h.repo.as_ref(),
        ctx,
        build(crate::test_ids::test_uuid(0x5000 + n), h.combat),
        0,
        &h.rate,
    )
    .await
}

/// `CombatStart` message builder for `send_combat`.
fn start_msg(request_id: Uuid, combat_id: Uuid) -> ClientMsg {
    ClientMsg::CombatStart(CombatInput {
        request_id,
        combat_id,
    })
}

/// `CombatAdvance` message builder for `send_combat`.
fn advance_msg(request_id: Uuid, combat_id: Uuid) -> ClientMsg {
    ClientMsg::CombatAdvance(CombatInput {
        request_id,
        combat_id,
    })
}

/// `CombatAdvanceRound` message builder for `send_combat`.
fn advance_round_msg(request_id: Uuid, combat_id: Uuid) -> ClientMsg {
    ClientMsg::CombatAdvanceRound(CombatInput {
        request_id,
        combat_id,
    })
}

/// `CombatRewindRound` message builder for `send_combat`.
fn rewind_round_msg(request_id: Uuid, combat_id: Uuid) -> ClientMsg {
    ClientMsg::CombatRewindRound(CombatInput {
        request_id,
        combat_id,
    })
}

/// The combat's `combat-history` document and its parsed engine.
async fn history_of(
    h: &Harness,
) -> (
    crate::data::document::Document,
    crate::data::engine::combat::CombatHistoryEngine,
) {
    let doc = h
        .repo
        .query_children(h.combat)
        .await
        .unwrap()
        .into_iter()
        .find(|d| d.doc_type == "combat-history")
        .expect("a started combat has a history document");
    let engine = serde_json::from_value(doc.engine.clone().unwrap()).unwrap();
    (doc, engine)
}

/// The combat's current `(round, turn)`.
async fn clock(h: &Harness) -> (u32, Option<Uuid>) {
    let e = h.combat_engine().await;
    (e.round, e.turn)
}

/// A GM `CombatAdvanceRound` from round 1 turn 2 of 3 lands on round 2 turn 1 as one command,
/// writing one history record per turn entered (turn 3 of round 1, then turn 1 of round 2).
#[tokio::test]
async fn gm_advance_round_lands_on_the_next_rounds_first_turn_with_a_record_per_boundary() {
    let h = three_turn_harness().await;
    let order = h.combat_engine().await.order;
    assert!(send_combat(&h, &h.gm, 1, start_msg).await.succeeded());
    assert!(send_combat(&h, &h.gm, 2, advance_msg).await.succeeded());
    assert_eq!(clock(&h).await, (1, Some(order[1])), "round 1 turn 2 of 3");
    let before = history_of(&h).await.1.records.len();

    assert!(send_combat(&h, &h.gm, 3, advance_round_msg)
        .await
        .succeeded());

    assert_eq!(clock(&h).await, (2, Some(order[0])), "round 2 turn 1");
    let (_, after) = history_of(&h).await;
    assert_eq!(
        after.records.len(),
        before + 2,
        "one record per crossed boundary"
    );
    assert_eq!(
        after.records.last().map(|r| (r.round, r.turn)),
        Some((2, order[0]))
    );
}

/// Neither round step is reachable by a player, nor by the owner of the current turn's combatant
/// under `TurnControl::OwnerMayEnd` (who CAN end their own single turn): a refused command
/// leaves round and turn untouched and adds no history record.
#[tokio::test]
async fn round_steps_are_gm_only_even_for_the_current_turns_owner() {
    let h = three_turn_harness().await;
    let order = h.combat_engine().await.order;
    assert!(send_combat(&h, &h.gm, 1, start_msg).await.succeeded());
    // Give the history a previous round so the rewind has somewhere to go if it were allowed.
    for n in 2..=4 {
        assert!(send_combat(&h, &h.gm, n, advance_msg).await.succeeded());
    }
    assert_eq!(
        clock(&h).await,
        (2, Some(order[0])),
        "the player's own turn"
    );
    assert_eq!(
        h.combat_engine().await.turn_control,
        TurnControl::OwnerMayEnd
    );
    let records = history_of(&h).await.1;

    for (n, build) in [
        (10, advance_round_msg as fn(Uuid, Uuid) -> ClientMsg),
        (11, rewind_round_msg),
    ] {
        let reply = send_combat(&h, &h.player, n, build).await;
        assert!(
            matches!(reply, Some(ServerMsg::CombatError { .. })),
            "the turn's owner is refused a round step: {reply:?}"
        );
        assert_eq!(clock(&h).await, (2, Some(order[0])));
        assert_eq!(history_of(&h).await.1.records.len(), records.records.len());
    }

    // A player who is not the turn's owner is refused the same way.
    assert!(send_combat(&h, &h.gm, 12, advance_msg).await.succeeded());
    let moved = clock(&h).await;
    let len = history_of(&h).await.1.records.len();
    for (n, build) in [
        (13, advance_round_msg as fn(Uuid, Uuid) -> ClientMsg),
        (14, rewind_round_msg),
    ] {
        let reply = send_combat(&h, &h.player, n, build).await;
        assert!(
            matches!(reply, Some(ServerMsg::CombatError { .. })),
            "{reply:?}"
        );
        assert_eq!(clock(&h).await, moved);
        assert_eq!(history_of(&h).await.1.records.len(), len);
    }
}

/// `CombatRewindRound` from round 2 turn 2 lands on round 2 turn 1; from round 2 turn 1 on round 1
/// turn 1; from round 1 turn 1 there is nowhere to go.
#[tokio::test]
async fn gm_rewind_round_goes_to_the_rounds_first_turn_then_the_previous_rounds() {
    let h = three_turn_harness().await;
    let order = h.combat_engine().await.order;
    assert!(send_combat(&h, &h.gm, 1, start_msg).await.succeeded());
    for n in 2..=5 {
        assert!(send_combat(&h, &h.gm, n, advance_msg).await.succeeded());
    }
    assert_eq!(clock(&h).await, (2, Some(order[1])), "round 2 turn 2");

    assert!(send_combat(&h, &h.gm, 6, rewind_round_msg)
        .await
        .succeeded());
    assert_eq!(clock(&h).await, (2, Some(order[0])), "round 2 turn 1");

    assert!(send_combat(&h, &h.gm, 7, rewind_round_msg)
        .await
        .succeeded());
    assert_eq!(clock(&h).await, (1, Some(order[0])), "round 1 turn 1");

    let Some(ServerMsg::CombatError { message, .. }) =
        send_combat(&h, &h.gm, 8, rewind_round_msg).await
    else {
        panic!("rewinding past the first turn of round 1 is refused");
    };
    assert_eq!(message, "cannot rewind further");
}

/// Replaces the combat's stored history with its records after `drop` oldest ones, as retention
/// does once it has evicted them, keeping the cursor on the same record.
async fn drop_oldest_records(h: &Harness, drop: usize) {
    let (doc, mut engine) = history_of(h).await;
    engine.records.drain(..drop);
    engine.cursor -= drop as u32;
    engine.dropped += drop as u32;
    let change =
        crate::combat::ops::whole_engine_replace(&doc, serde_json::to_value(&engine).unwrap());
    h.room
        .publish(
            h.repo.as_ref(),
            &h.gm,
            vec![crate::data::command::Operation::Update {
                doc_id: doc.id,
                changes: vec![change],
            }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
}

/// Clears every record's round-start mark, as a record with no mark reads.
async fn clear_round_start_marks(h: &Harness) {
    let (doc, mut engine) = history_of(h).await;
    for record in &mut engine.records {
        record.round_start = false;
    }
    let change =
        crate::combat::ops::whole_engine_replace(&doc, serde_json::to_value(&engine).unwrap());
    h.room
        .publish(
            h.repo.as_ref(),
            &h.gm,
            vec![crate::data::command::Operation::Update {
                doc_id: doc.id,
                changes: vec![change],
            }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
}

/// When retention has dropped the record that opened the current round (the oldest retained record
/// sits mid-way into the round), `CombatRewindRound` is refused with `RewindUnreachable` and the
/// clock stays put.
#[tokio::test]
async fn rewind_round_past_retained_history_is_unreachable() {
    let h = three_turn_harness().await;
    let order = h.combat_engine().await.order;
    assert!(send_combat(&h, &h.gm, 1, start_msg).await.succeeded());
    for n in 2..=5 {
        assert!(send_combat(&h, &h.gm, n, advance_msg).await.succeeded());
    }
    // Drop the three round-1 records and round 2's first: the oldest retained record is now
    // round 2 turn 2, so round 2's first turn is gone.
    drop_oldest_records(&h, 4).await;
    assert_eq!(clock(&h).await, (2, Some(order[1])));

    let Some(ServerMsg::CombatError { message, .. }) =
        send_combat(&h, &h.gm, 6, rewind_round_msg).await
    else {
        panic!("a rewind the history does not reach is refused");
    };
    assert_eq!(message, "cannot rewind to that boundary");
    assert_eq!(clock(&h).await, (2, Some(order[1])));
}

/// When retention has dropped the oldest records of round 1 itself, round 1's first turn is gone:
/// `CombatRewindRound` is refused with `RewindUnreachable` instead of landing mid-round, and the
/// clock stays put.
#[tokio::test]
async fn rewind_round_into_round_one_after_its_oldest_records_were_dropped_is_unreachable() {
    let h = three_turn_harness().await;
    let order = h.combat_engine().await.order;
    assert!(send_combat(&h, &h.gm, 1, start_msg).await.succeeded());
    for n in 2..=3 {
        assert!(send_combat(&h, &h.gm, n, advance_msg).await.succeeded());
    }
    // Round 1's first record is dropped: the oldest retained record is round 1 turn 2.
    drop_oldest_records(&h, 1).await;
    assert_eq!(clock(&h).await, (1, Some(order[2])));

    let Some(ServerMsg::CombatError { message, .. }) =
        send_combat(&h, &h.gm, 4, rewind_round_msg).await
    else {
        panic!("round 1's first turn is no longer retained");
    };
    assert_eq!(message, "cannot rewind to that boundary");
    assert_eq!(clock(&h).await, (1, Some(order[2])));
}

/// A re-sorted order after Start leaves round 1's records complete (nothing was dropped), so
/// `CombatRewindRound` still reaches round 1's first turn, from round 2's first turn and from
/// mid-round 1.
#[tokio::test]
async fn rewind_round_into_round_one_survives_a_reorder_after_start() {
    let h = three_turn_harness().await;
    let order = h.combat_engine().await.order;
    assert!(send_combat(&h, &h.gm, 1, start_msg).await.succeeded());
    // Roll all and Sort rewrite `/engine/order` mid-round; moving the third combatant to the front stands in for either.
    let mut engine = h.combat_engine().await;
    engine.order = vec![order[2], order[0], order[1]];
    h.set_combat_engine(engine).await;
    for n in 2..=5 {
        assert!(send_combat(&h, &h.gm, n, advance_msg).await.succeeded());
    }
    assert_eq!(clock(&h).await, (2, Some(order[1])));

    assert!(send_combat(&h, &h.gm, 6, rewind_round_msg)
        .await
        .succeeded());
    assert_eq!(clock(&h).await, (2, Some(order[2])), "round 2 turn 1");
    assert!(send_combat(&h, &h.gm, 7, rewind_round_msg)
        .await
        .succeeded());
    assert_eq!(clock(&h).await, (1, Some(order[0])), "round 1 turn 1");
    assert_eq!(history_of(&h).await.1.dropped, 0);
}

/// Retention keeps each round's start mark, so the oldest retained record opens its round and
/// `CombatRewindRound` reaches it after earlier records were dropped; from there the previous
/// round is gone and the rewind is refused with `RewindUnreachable`.
#[tokio::test]
async fn rewind_round_reaches_the_oldest_kept_round_after_drops() {
    let h = three_turn_harness().await;
    let order = h.combat_engine().await.order;
    assert!(send_combat(&h, &h.gm, 1, start_msg).await.succeeded());
    for n in 2..=5 {
        assert!(send_combat(&h, &h.gm, n, advance_msg).await.succeeded());
    }
    // Round 1's three records are dropped; round 2's first turn is the oldest record kept.
    drop_oldest_records(&h, 3).await;
    assert_eq!(clock(&h).await, (2, Some(order[1])));

    assert!(send_combat(&h, &h.gm, 6, rewind_round_msg)
        .await
        .succeeded());
    assert_eq!(clock(&h).await, (2, Some(order[0])), "round 2 turn 1");

    let Some(ServerMsg::CombatError { message, .. }) =
        send_combat(&h, &h.gm, 7, rewind_round_msg).await
    else {
        panic!("round 1's start was dropped");
    };
    assert_eq!(message, "cannot rewind to that boundary");
    assert_eq!(clock(&h).await, (2, Some(order[0])));
}

/// Records stored without a round-start mark and already trimmed prove no run start at the oldest
/// retained record, so `CombatRewindRound` is refused with `RewindUnreachable` and the clock
/// stays put.
#[tokio::test]
async fn rewind_round_refuses_the_oldest_record_when_no_mark_was_stored_and_records_were_dropped() {
    let h = three_turn_harness().await;
    let order = h.combat_engine().await.order;
    assert!(send_combat(&h, &h.gm, 1, start_msg).await.succeeded());
    for n in 2..=5 {
        assert!(send_combat(&h, &h.gm, n, advance_msg).await.succeeded());
    }
    // Round 1's three records are dropped; round 2's first turn is the oldest record kept.
    drop_oldest_records(&h, 3).await;
    clear_round_start_marks(&h).await;
    assert_eq!(clock(&h).await, (2, Some(order[1])));

    let Some(ServerMsg::CombatError { message, .. }) =
        send_combat(&h, &h.gm, 6, rewind_round_msg).await
    else {
        panic!("a run opening at the oldest retained record is unproven without a stored mark");
    };
    assert_eq!(message, "cannot rewind to that boundary");
    assert_eq!(clock(&h).await, (2, Some(order[1])));
}

/// With the first combatant defeated, every round opens with an auto-resolved entry: Previous
/// round never lands on it, and Next round and Previous round are inverses.
#[tokio::test]
async fn rewind_round_skips_a_defeated_first_combatant_as_advance_round_does() {
    let h = three_turn_harness().await;
    let order = h.combat_engine().await.order;
    let first = h.repo.get_document(order[0]).await.unwrap().unwrap();
    let mut engine: crate::data::engine::combat::CombatantEngine =
        serde_json::from_value(first.engine.clone().unwrap()).unwrap();
    engine.defeated = true;
    let change =
        crate::combat::ops::whole_engine_replace(&first, serde_json::to_value(&engine).unwrap());
    h.room
        .publish(
            h.repo.as_ref(),
            &h.gm,
            vec![crate::data::command::Operation::Update {
                doc_id: first.id,
                changes: vec![change],
            }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();

    assert!(send_combat(&h, &h.gm, 1, start_msg).await.succeeded());
    assert_eq!(
        clock(&h).await,
        (1, Some(order[1])),
        "the defeated entry is skipped"
    );
    assert!(send_combat(&h, &h.gm, 2, advance_round_msg)
        .await
        .succeeded());
    assert_eq!(
        clock(&h).await,
        (2, Some(order[1])),
        "round 2 opens past the defeated entry"
    );

    assert!(send_combat(&h, &h.gm, 3, rewind_round_msg)
        .await
        .succeeded());
    assert_eq!(
        clock(&h).await,
        (1, Some(order[1])),
        "Previous round lands on round 1's first real turn, not on the defeated entry"
    );
}

/// Sends the combat intent `msg` as the GM and checks that it was taken.
async fn gm_sends(h: &Harness, msg: ClientMsg) {
    let reply = handle_combat_intent(&h.room, h.repo.as_ref(), &h.gm, msg, 0, &h.rate).await;
    assert!(reply.succeeded());
}

/// Gives `combatant_id` the turn, as the GM.
async fn gm_sets_turn(h: &Harness, n: u128, combatant_id: Uuid) {
    let msg = ClientMsg::CombatSetTurn(CombatSetTurnInput {
        request_id: crate::test_ids::test_uuid(0x6000 + n),
        combat_id: h.combat,
        combatant_id,
    });
    gm_sends(h, msg).await;
}

/// How often the region's turn-start, turn-end and round-start notices have been posted.
async fn turn_notices(h: &Harness) -> (usize, usize, usize) {
    let notices = region_notice_counts(h).await;
    let count = |text: &str| notices.get(text).copied().unwrap_or(0);
    (count("turn-start"), count("turn-end"), count("round-start"))
}

#[tokio::test]
async fn a_player_cannot_set_the_turn_or_the_order() {
    let h = combat_harness().await;
    let before = h.combat_engine().await;
    let request_id = crate::test_ids::test_uuid(1);
    let turn = ClientMsg::CombatSetTurn(CombatSetTurnInput {
        request_id,
        combat_id: h.combat,
        combatant_id: h.player_combatant,
    });
    let order = ClientMsg::CombatSetOrder(CombatSetOrderInput {
        request_id,
        combat_id: h.combat,
        order: vec![h.hidden_npc, h.player_combatant],
    });
    for msg in [turn, order] {
        let reply =
            handle_combat_intent(&h.room, h.repo.as_ref(), &h.player, msg, 0, &h.rate).await;
        assert!(matches!(reply, Some(ServerMsg::CombatError { .. })));
    }
    assert_eq!(h.combat_engine().await.order, before.order);
}

#[tokio::test]
async fn a_second_turn_in_one_round_fires_its_triggers_again() {
    let h = three_turn_harness().await;
    place_boundary_trigger_region(&h, 0xCA0C).await;
    let other = crate::test_ids::test_uuid(0xCB01);
    gm_sends(&h, start_msg(crate::test_ids::test_uuid(1), h.combat)).await;
    assert_eq!(turn_notices(&h).await, (1, 0, 1));

    gm_sets_turn(&h, 1, other).await;
    assert_eq!(turn_notices(&h).await, (1, 1, 1));
    gm_sets_turn(&h, 2, h.player_combatant).await;
    assert_eq!(turn_notices(&h).await, (2, 1, 1));
    gm_sends(&h, advance_msg(crate::test_ids::test_uuid(2), h.combat)).await;
    assert_eq!(turn_notices(&h).await, (2, 2, 1));
}

#[tokio::test]
async fn a_second_turn_by_an_advance_fires_its_end_again() {
    let h = three_turn_harness().await;
    place_boundary_trigger_region(&h, 0xCA0D).await;
    let (first, last) = (
        crate::test_ids::test_uuid(0xCB01),
        crate::test_ids::test_uuid(0xCB02),
    );
    let mut engine = h.combat_engine().await;
    engine.order = vec![first, h.player_combatant, last];
    h.set_combat_engine(engine).await;
    gm_sends(&h, start_msg(crate::test_ids::test_uuid(1), h.combat)).await;
    let advance = |n: u128| advance_msg(crate::test_ids::test_uuid(n), h.combat);

    gm_sends(&h, advance(2)).await;
    gm_sets_turn(&h, 1, first).await;
    gm_sends(&h, advance(3)).await;
    gm_sends(&h, advance(4)).await;
    assert_eq!(turn_notices(&h).await, (2, 2, 1));
}
