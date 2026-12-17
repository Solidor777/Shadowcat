//! E2E: the SceneDerived channel — initial push, coalesced re-eval on scene
//! change, and unknown-channel error — over the real WS server.

use shadowcat_test_support as common;

use common::*;
use futures_util::{SinkExt, StreamExt};

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_identity_channel_pushes_on_scene_change() {
    let h = spawn().await;
    let mut ws = h.connect().await;
    let _ = ws.next().await; // Welcome

    // Subscribe to the debug identity channel → initial SceneDerived (count 0).
    ws.send(scene_subscribe(1, "identity")).await.unwrap();
    let first = drain_until_type(&mut ws, "scene_derived").await;
    assert_eq!(first["payload"]["entity_count"], 0);

    // Create a scene + child; after coalescing, expect a SceneDerived with the
    // new count and a computed_at_seq at or past the create's seq.
    ws.send(create_scene_with_children(h.world, 10, &[11]))
        .await
        .unwrap();
    let upd = drain_until_type(&mut ws, "scene_derived").await;
    assert_eq!(upd["payload"]["entity_count"], 2); // scene + child
    assert!(upd["computed_at_seq"].as_i64().unwrap() >= 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_vision_channel_works_over_the_wire_for_gm() {
    // The `vision` channel (unlike the debug `identity` one) is a real release-build channel.
    // The seeded user owns the world (GM) → mode "all" (no fog). Per-recipient masking + the
    // empty-fog path are covered by the `compute_derived` unit tests; the egress recompute-on-
    // change trigger is the same path the identity test exercises.
    let h = spawn().await;
    let mut ws = h.connect().await;
    let _ = ws.next().await; // Welcome

    ws.send(scene_subscribe(3, "vision")).await.unwrap();
    let first = drain_until_type(&mut ws, "scene_derived").await;
    assert_eq!(first["channel"], "vision");
    assert_eq!(first["payload"]["mode"], "all");
    // The GM has no fog → the dispatch-layer explored accumulation is a no-op (no `explored`).
    assert!(first["payload"].get("explored").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_vision_emits_persistent_explored_for_a_player_across_reconnect() {
    // The player path: a token-owning player's masked vision payload carries a non-empty,
    // scene-tagged `explored` set that persists across a reconnect. Exercises the egress dispatch
    // wiring (enrich_vision_explored at the real socket sites with the recipient's own user/world).
    let h = spawn().await;
    let (player, cookie) = h.add_player("player1").await;

    // The GM creates a scene + a token owned by the player at the origin, lit by a placed light
    // (the seeded scene is pitch dark; an unlit cell is not visible and so never explored).
    let mut gm = h.connect().await;
    let _ = gm.next().await; // Welcome
    gm.send(intent_msg(
        1,
        serde_json::json!([
            create_doc_op(h.world, 10, None, "scene"),
            create_owned_token_op(h.world, 11, 10, player, 0.0, 0.0),
            create_light_op(h.world, 20, 10, 0.0, 0.0),
        ]),
    ))
    .await
    .unwrap();
    let _ = drain_until_event(&mut gm).await; // the create committed (ECS hydrated before the event)

    // The player subscribes → a masked payload with a non-empty explored set for the scene.
    let mut pws = h.connect_as(&cookie).await;
    let _ = pws.next().await; // Welcome
    pws.send(scene_subscribe(5, "vision")).await.unwrap();
    let first = drain_until_type(&mut pws, "scene_derived").await;
    assert_eq!(first["payload"]["mode"], "masked");
    let explored = first["payload"]["explored"].as_array().unwrap();
    assert_eq!(explored.len(), 1);
    assert_eq!(explored[0]["scene"], json_uuid(10));
    assert!(
        !explored[0]["cells"].as_array().unwrap().is_empty(),
        "the player's vision marked explored cells"
    );

    // Reconnect → the persisted explored is re-emitted (cross-device/-reconnect persistence).
    drop(pws);
    let mut again = h.connect_as(&cookie).await;
    let _ = again.next().await; // Welcome
    again.send(scene_subscribe(6, "vision")).await.unwrap();
    let second = drain_until_type(&mut again, "scene_derived").await;
    assert!(
        !second["payload"]["explored"][0]["cells"]
            .as_array()
            .unwrap()
            .is_empty(),
        "explored persisted across reconnect"
    );
}

fn json_uuid(n: u128) -> serde_json::Value {
    serde_json::Value::String(shadowcat_test_support::test_doc_id(n).to_string())
}

/// A `create` op for a bright placed light at `(x, y)` in `scene` (brightRadius 3 cells, dim 6).
/// The seeded scene is pitch dark (lighting on, environment intensity 0) and a player's visible —
/// and therefore explored — cells are line of sight ∩ illumination, so a fixture that expects a
/// token-owning player to see anything must light the token's cell.
fn create_light_op(world: uuid::Uuid, id: u128, scene: u128, x: f64, y: f64) -> serde_json::Value {
    let body = serde_json::json!({
        "x": x, "y": y,
        "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 3.0, "dimRadius": 6.0, "enabled": true }
    });
    serde_json::json!({
        "op": "create",
        "doc": {
            "id": json_uuid(id),
            "scope": { "kind": "world", "world_id": world },
            "doc_type": "light",
            "schema_version": 1,
            "parent_id": json_uuid(scene),
            // "light" is engine-defined: the typed body rides `engine`; `system` mirrors it as
            // opaque data.
            "engine": body,
            "system": body,
            "created_at": 0,
            "updated_at": 0,
        }
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_vision_frame_includes_lit_mask_after_room_hydration() {
    // Exercises the apply_op LIVE-UPDATE path: the GM connects first (creating the room via
    // get_or_create; the join's config seed authors world-settings with the default values
    // this test relies on), then publishes scene + player token + bright light through a
    // single intent — those ops flow through apply_op, which keeps the room's
    // side-tables current. The player then subscribes and receives a SceneDerived frame.
    //
    // What this test proves: the lit mask flows end-to-end through the SceneDerived WS frame
    // (apply_op → SceneEcs side-tables → compute_derived → wire payload). It does NOT prove
    // get_or_create cold-start hydration — the room already exists when the GM publishes,
    // so the config-docs arrive via apply_op, not via the DB query_documents path.
    // Cold-start hydration (get_or_create reading from a pre-populated DB) is covered by
    // the `get_or_create_hydrates_config_and_actors_from_db` unit test in `ws::room`.
    let h = spawn().await;
    let (player, player_cookie) = h.add_player("litplayer").await;

    // The GM publishes: a scene, a player-owned token at (50,50) — cell (0,0) with the
    // default 100-unit grid — and a bright light at (50,50) covering that cell. The
    // world-settings singleton already exists (the GM join's config seed authored it;
    // lightingEnabled true, lightMode environmentLight, env intensity 0.0 — the exact
    // values this lighting setup needs), so authoring one here would hit the singleton
    // create-gate.
    let mut gm = h.connect().await;
    let _ = gm.next().await; // Welcome

    gm.send(intent_msg(
        1,
        serde_json::json!([
            create_doc_op(h.world, 10, None, "scene"),
            create_owned_token_op(h.world, 11, 10, player, 50.0, 50.0),
            // Bright light at the token's cell: brightRadius 3 covers cell (0,0) fully.
            create_light_op(h.world, 20, 10, 50.0, 50.0),
        ]),
    ))
    .await
    .unwrap();
    let _ = drain_until_event(&mut gm).await; // wait for the commit (ECS hydrated before the event)

    // The player opens a `vision` scene subscription. The room was created when the GM
    // connected; the config docs arrived through apply_op (the join's config seed and
    // the intent above), so the first frame already carries a non-empty lit mask.
    let mut pws = h.connect_as(&player_cookie).await;
    let _ = pws.next().await; // Welcome
    pws.send(scene_subscribe(5, "vision")).await.unwrap();
    let first = drain_until_type(&mut pws, "scene_derived").await;

    assert_eq!(
        first["payload"]["mode"], "masked",
        "player gets the masked payload"
    );
    let lit = first["payload"]["lit"]
        .as_array()
        .expect("lit array present in masked payload");
    assert!(
        !lit.is_empty(),
        "lit mask is non-empty — at least one scene has lit cells"
    );
    // cells is a flat integer array packed 5 ints/cell (i, j, band_index, tint, hint_idx);
    // len >= 5 means >= 1 cell; len % 5 == 0 proves the packing invariant is intact.
    let cells = lit[0]["cells"].as_array().unwrap();
    assert!(
        cells.len() >= 5,
        "at least one lit cell in the first scene entry"
    );
    assert_eq!(
        cells.len() % 5,
        0,
        "cells is a flat array packed 5 ints/cell (i,j,band,tint,hint_idx)"
    );
    assert!(
        first["payload"]["renderHints"].is_array(),
        "renderHints table present at top level of masked payload"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_gm_can_see_as_player_but_a_player_cannot_see_as_another() {
    // See-as-player: a GM subscribing `vision` with `as_user = player` receives EXACTLY that
    // player's masked view (their polygons + explored). A non-GM `as_user` is rejected — the
    // player-to-player access boundary.
    let h = spawn().await;
    let (player, player_cookie) = h.add_player("seen").await;
    let (_other, other_cookie) = h.add_player("snoop").await;

    // The GM creates a scene + a token owned by `player`, lit by a placed light so the player's
    // view has visible (explored) cells.
    let mut gm = h.connect().await;
    let _ = gm.next().await; // Welcome
    gm.send(intent_msg(
        1,
        serde_json::json!([
            create_doc_op(h.world, 10, None, "scene"),
            create_owned_token_op(h.world, 11, 10, player, 0.0, 0.0),
            create_light_op(h.world, 20, 10, 0.0, 0.0),
        ]),
    ))
    .await
    .unwrap();
    let _ = drain_until_event(&mut gm).await;

    // The player connects + subscribes first, accumulating their own explored memory.
    let mut pre = h.connect_as(&player_cookie).await;
    let _ = pre.next().await; // Welcome
    pre.send(scene_subscribe(6, "vision")).await.unwrap();
    let _ = drain_until_type(&mut pre, "scene_derived").await; // persisted the player's explored
    drop(pre);

    // GM sees-as `player` → masked payload reflecting the player's view (their live polygons + the
    // explored memory they accumulated), NOT the GM's own mode:"all".
    gm.send(scene_subscribe_as(7, "vision", player))
        .await
        .unwrap();
    let seen = drain_until_type(&mut gm, "scene_derived").await;
    assert_eq!(seen["payload"]["mode"], "masked");
    assert!(
        !seen["payload"]["polygons"].as_array().unwrap().is_empty(),
        "the GM sees the target player's live vision polygons"
    );
    assert!(
        !seen["payload"]["explored"][0]["cells"]
            .as_array()
            .unwrap()
            .is_empty(),
        "the GM sees the target player's accumulated explored memory"
    );

    // A non-GM player attempting `as_user` (the other player) is REJECTED.
    let mut snoop = h.connect_as(&other_cookie).await;
    let _ = snoop.next().await; // Welcome
    snoop
        .send(scene_subscribe_as(8, "vision", player))
        .await
        .unwrap();
    let err = drain_until_type(&mut snoop, "scene_error").await;
    assert!(err["message"]
        .as_str()
        .unwrap()
        .contains("not authorized to view as another user"));

    // The same player subscribing normally (their own vision) still works.
    let mut p = h.connect_as(&player_cookie).await;
    let _ = p.next().await; // Welcome
    p.send(scene_subscribe(9, "vision")).await.unwrap();
    let own = drain_until_type(&mut p, "scene_derived").await;
    assert_eq!(own["payload"]["mode"], "masked");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_see_as_a_non_member_is_rejected() {
    // A GM may only see-as an actual member; a stranger UUID is rejected (not silently honored).
    let h = spawn().await;
    let mut gm = h.connect().await;
    let _ = gm.next().await; // Welcome
    gm.send(scene_subscribe_as(7, "vision", uuid::Uuid::from_u128(999)))
        .await
        .unwrap();
    let err = drain_until_type(&mut gm, "scene_error").await;
    assert!(err["message"].as_str().unwrap().contains("not a member"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_duplicate_scene_subscribe_id_is_rejected() {
    // A reused request_id would silently orphan the prior scene sub (mirrors the search path guard).
    let h = spawn().await;
    let mut ws = h.connect().await;
    let _ = ws.next().await; // Welcome
    ws.send(scene_subscribe(5, "vision")).await.unwrap();
    let _ = drain_until_type(&mut ws, "scene_derived").await; // the first registers
    ws.send(scene_subscribe(5, "vision")).await.unwrap(); // same request_id
    let err = drain_until_type(&mut ws, "scene_error").await;
    assert!(err["message"]
        .as_str()
        .unwrap()
        .contains("duplicate subscription id"));
}

/// A `reset_explored_fog` frame, scoped exactly as the caller states.
fn reset_explored_fog_msg(
    scene: u128,
    user: Option<uuid::Uuid>,
    level: Option<&str>,
) -> tokio_tungstenite::tungstenite::Message {
    tokio_tungstenite::tungstenite::Message::Text(
        serde_json::json!({
            "type": "reset_explored_fog",
            "scene": shadowcat_test_support::test_doc_id(scene),
            "user": user,
            "level": level,
        })
        .to_string(),
    )
}

/// The `explored` entry for `scene` in a masked `scene_derived` payload's cells, or `None`
/// when the scene has no entry at all.
fn explored_cells_for<'a>(
    payload: &'a serde_json::Value,
    scene: &serde_json::Value,
) -> Option<&'a [serde_json::Value]> {
    payload["payload"]["explored"]
        .as_array()?
        .iter()
        .find(|e| &e["scene"] == scene)?["cells"]
        .as_array()
        .map(Vec::as_slice)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_reset_explored_fog_broadcast_arms_every_connections_reeval_and_the_next_vision_push_is_empty(
) {
    // The genuinely novel piece of the reset-fog design: a GM's reset on ONE connection must
    // arm the debounced scene-channel re-eval on a DIFFERENT connection (the player's), so the
    // player's next "vision" push reflects the purged `explored_fog` rows without the player
    // sending anything themselves.
    let h = spawn().await;
    let (player, cookie) = h.add_player("fogplayer").await;
    let scene = json_uuid(10);

    // GM: scene + a player-owned token at (50,50), lit by a bright light at the same point.
    let mut gm = h.connect().await;
    let _ = gm.next().await; // Welcome
    gm.send(intent_msg(
        1,
        serde_json::json!([
            create_doc_op(h.world, 10, None, "scene"),
            create_owned_token_op(h.world, 11, 10, player, 50.0, 50.0),
            create_light_op(h.world, 20, 10, 50.0, 50.0),
        ]),
    ))
    .await
    .unwrap();
    let _ = drain_until_event(&mut gm).await;

    // Player subscribes to "vision" → the token's cell is lit, so it gets marked explored.
    let mut pws = h.connect_as(&cookie).await;
    let _ = pws.next().await; // Welcome
    pws.send(scene_subscribe(5, "vision")).await.unwrap();
    let first = drain_until_type(&mut pws, "scene_derived").await;
    let baseline = explored_cells_for(&first, &scene)
        .expect("the lit token's scene has an explored entry")
        .to_vec();
    assert!(
        !baseline.is_empty(),
        "the player's currently-lit cell was marked explored"
    );

    // GM disables the light (`/engine/emission/enabled` → false). The scene goes dark: the
    // player's next masked payload has NOTHING currently lit, but `explored` still echoes the
    // PERSISTED memory (proving it survives a loss of current visibility, on the baseline path
    // this test isolates the reset from).
    gm.send(intent_msg(
        2,
        serde_json::json!([{
            "op": "update",
            "doc_id": shadowcat_test_support::test_doc_id(20),
            "changes": [{
                "path": "/engine/emission/enabled",
                "old": true,
                "new": false,
                "remove": false,
            }]
        }]),
    ))
    .await
    .unwrap();
    let _ = drain_until_event(&mut gm).await;
    let dark = drain_until_type(&mut pws, "scene_derived").await;
    let lit = dark["payload"]["lit"][0]["cells"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    assert!(
        lit.is_empty(),
        "nothing is currently lit once the light is disabled"
    );
    let remembered = explored_cells_for(&dark, &scene)
        .expect("explored memory is still echoed while nothing is currently visible")
        .to_vec();
    assert_eq!(
        remembered, baseline,
        "persisted explored memory is unchanged by a loss of current visibility"
    );

    // GM resets the scene's explored fog. No `user`/`level` scope: every user's memory for the
    // whole scene is cleared. The player never sends anything — the reset must reach them via
    // the room-wide `ExploredFogReset` aux broadcast arming their OWN `reeval_deadline`.
    gm.send(reset_explored_fog_msg(10, None, None))
        .await
        .unwrap();

    let after_reset = drain_until_type(&mut pws, "scene_derived").await;
    let post = explored_cells_for(&after_reset, &scene);
    assert!(
        post.is_none_or(|c| c.is_empty()),
        "explored_fog rows were purged and nothing is currently visible to re-mark them; \
         got {post:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_unknown_channel_errors() {
    let h = spawn().await;
    let mut ws = h.connect().await;
    let _ = ws.next().await; // Welcome

    ws.send(scene_subscribe(2, "no_such_channel"))
        .await
        .unwrap();
    let err = drain_until_type(&mut ws, "scene_error").await;
    assert!(err["message"].as_str().unwrap().contains("unknown channel"));
}
