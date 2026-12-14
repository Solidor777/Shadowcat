//! These tests cover scene-settings resolution, lighting and the movement-gate visibility mask.
//!
//! Their subjects are diagonal rule, movement restriction/model and bounds resolution, lighting and
//! environment-light occlusion, carried lights, wall and light elevation bands, the movement-gate
//! visibility mask, region fields and ambient region overrides, move-wall selection, and the
//! navmesh cache's invalidation and memoization.

use super::*;
use crate::data::engine::RenderHint;

#[test]
fn diagonal_rule_defaults_to_chebyshev_without_world_settings() {
    let ecs = SceneEcs::new();
    assert_eq!(
        ecs.resolved_diagonal_rule(),
        crate::scene::pathfinding::DiagonalRule::Chebyshev
    );
}

#[test]
fn partial_world_doc_authored_rule_applies_and_absent_leaf_falls_back() {
    // Overlay semantics: a partial world-settings body contributes exactly its
    // authored leaves — there is no structural completeness requirement.
    use serde_json::json;
    let mut ecs = SceneEcs::new();

    // Authored pathfinding leaf, no scene/animation keys: the leaf applies.
    ecs.set_world_settings_for_test(json!({
        "pathfinding": { "diagonalRule": "alternating" }
    }));
    assert_eq!(
        ecs.resolved_diagonal_rule(),
        crate::scene::pathfinding::DiagonalRule::Alternating,
        "a partial doc's authored leaf applies"
    );

    // No pathfinding leaf at all: the engine literal.
    ecs.set_world_settings_for_test(json!({
        "scene": { "movementRestriction": "visible" }
    }));
    assert_eq!(
        ecs.resolved_diagonal_rule(),
        crate::scene::pathfinding::DiagonalRule::Chebyshev,
        "an unauthored leaf falls back to the engine literal"
    );
}

#[test]
fn diagonal_rule_reads_world_settings_and_unknown_falls_back() {
    use serde_json::json;
    let mut ecs = SceneEcs::new();
    ecs.set_world_settings_for_test(ws_body(&[(
        "/pathfinding/diagonalRule",
        json!("alternating"),
    )]));
    assert_eq!(
        ecs.resolved_diagonal_rule(),
        crate::scene::pathfinding::DiagonalRule::Alternating
    );

    ecs.set_world_settings_for_test(json!({
        "scene": {}, "pathfinding": { "diagonalRule": "bogus" }, "animation": {}
    }));
    assert_eq!(
        ecs.resolved_diagonal_rule(),
        crate::scene::pathfinding::DiagonalRule::Chebyshev,
        "unknown rule fails to chebyshev (the engine literal the client mirrors)"
    );
}

#[test]
fn every_wire_rule_string_resolves_through_conv_diagonal_rule() {
    // The whole `eng::DiagonalRule` → `pathfinding::DiagonalRule` bridge, one arm per wire
    // string: a spelling drift on either enum (e.g. "approximate" vs "approximation") fails
    // here, and `conv_diagonal_rule`'s exhaustive match is what makes a future variant
    // un-forgettable at compile time.
    use serde_json::json;
    for (wire, expect) in [
        (
            "chebyshev",
            crate::scene::pathfinding::DiagonalRule::Chebyshev,
        ),
        (
            "alternating",
            crate::scene::pathfinding::DiagonalRule::Alternating,
        ),
        (
            "euclidean",
            crate::scene::pathfinding::DiagonalRule::Euclidean,
        ),
        (
            "manhattan",
            crate::scene::pathfinding::DiagonalRule::Manhattan,
        ),
        (
            "approximate",
            crate::scene::pathfinding::DiagonalRule::Approximate,
        ),
        (
            "orthogonal",
            crate::scene::pathfinding::DiagonalRule::Orthogonal,
        ),
    ] {
        let mut ecs = SceneEcs::new();
        ecs.set_world_settings_for_test(ws_body(&[("/pathfinding/diagonalRule", json!(wire))]));
        assert_eq!(
            ecs.resolved_diagonal_rule(),
            expect,
            "wire string {wire:?} resolves"
        );
    }
}

#[test]
fn resolve_scene_movement_restriction_defaults_to_visible_and_lenient() {
    // No world-settings doc, no scene override → built-in defaults.
    let ecs = SceneEcs::new();
    let r = ecs.resolve_scene(crate::test_ids::test_uuid(1));
    assert_eq!(r.movement_restriction, MovementRestriction::Visible);
    assert!(r.partial_cell_leniency);
}

#[test]
fn resolve_scene_movement_restriction_world_override_and_leniency_off() {
    use serde_json::json;
    let mut ecs = SceneEcs::new();
    ecs.set_world_settings_for_test(ws_body(&[
        ("/scene/movementRestriction", json!("revealed")),
        ("/scene/partialCellLeniency", json!(false)),
    ]));
    let r = ecs.resolve_scene(crate::test_ids::test_uuid(1));
    assert_eq!(r.movement_restriction, MovementRestriction::Revealed);
    assert!(
        !r.partial_cell_leniency,
        "partialCellLeniency is world-only and was set false"
    );
}

#[test]
fn resolve_scene_movement_restriction_scene_override_beats_world() {
    use serde_json::json;
    let mut ecs = SceneEcs::new();
    let scene_id = crate::test_ids::test_uuid(7);
    ecs.set_world_settings_for_test(ws_body(&[("/scene/movementRestriction", json!("visible"))]));
    // Scene overrides vision.movementRestriction to "unrestricted".
    ecs.insert_scene_for_test(
        scene_id,
        json!({
            "grid": { "kind": "square", "size": 100 },
            "background": null,
            "vision": { "movementRestriction": "unrestricted" }
        }),
    );
    let r = ecs.resolve_scene(scene_id);
    assert_eq!(r.movement_restriction, MovementRestriction::Unrestricted);
    // partialCellLeniency has NO scene override → still the world default (true here).
    assert!(r.partial_cell_leniency);
}

#[test]
fn resolve_scene_movement_restriction_null_override_inherits_world() {
    use serde_json::json;
    let mut ecs = SceneEcs::new();
    let scene_id = crate::test_ids::test_uuid(8);
    ecs.set_world_settings_for_test(ws_body(&[(
        "/scene/movementRestriction",
        json!("revealed"),
    )]));
    // null clears the override → inherit world "revealed" (mirrors `?? d.scene.movementRestriction`).
    ecs.insert_scene_for_test(
        scene_id,
        json!({
            "grid": { "kind": "square", "size": 100 },
            "background": null,
            "vision": { "movementRestriction": null }
        }),
    );
    let r = ecs.resolve_scene(scene_id);
    assert_eq!(r.movement_restriction, MovementRestriction::Revealed);
}

#[test]
fn resolve_scene_movement_model_defaults_to_grid_stepped() {
    let ecs = SceneEcs::from_documents(vec![doc(10, None, "scene")], 0);
    let r = ecs.resolve_scene(crate::test_ids::test_uuid(10));
    assert_eq!(r.movement_model, MovementModel::GridStepped);
}

#[test]
fn resolve_scene_movement_model_world_override_to_continuous() {
    let mut ecs = SceneEcs::from_documents(vec![doc(10, None, "scene")], 0);
    ecs.set_world_settings_for_test(json!({
        "scene": {
            "losRestriction": true, "fog": true,
            "lightingEnabled": true, "lightMode": "environmentLight",
            "environment": { "color": "#0a0e1a", "intensity": 0.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "movementModel": "continuous",
            "partialCellLeniency": true
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    }));
    let r = ecs.resolve_scene(crate::test_ids::test_uuid(10));
    assert_eq!(r.movement_model, MovementModel::Continuous);
}

#[test]
fn resolve_scene_movement_model_scene_override_beats_world() {
    let mut ecs = SceneEcs::from_documents(
        vec![entity_doc_top_eng(
            10,
            "scene",
            json!({ "grid": { "kind": "square", "size": 100 }, "background": null,
                    "vision": { "movementModel": "continuous" } }),
        )],
        0,
    );
    ecs.set_world_settings_for_test(json!({
        "scene": {
            "losRestriction": true, "fog": true,
            "lightingEnabled": true, "lightMode": "environmentLight",
            "environment": { "color": "#0a0e1a", "intensity": 0.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "movementModel": "grid-stepped",
            "partialCellLeniency": true
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    }));
    let r = ecs.resolve_scene(crate::test_ids::test_uuid(10));
    assert_eq!(r.movement_model, MovementModel::Continuous);
}

#[test]
fn resolve_scene_movement_model_null_scene_override_inherits_world() {
    let mut ecs = SceneEcs::from_documents(
        vec![entity_doc_top_eng(
            10,
            "scene",
            json!({ "grid": { "kind": "square", "size": 100 }, "background": null,
                    "vision": { "movementModel": null } }),
        )],
        0,
    );
    ecs.set_world_settings_for_test(json!({
        "scene": {
            "losRestriction": true, "fog": true,
            "lightingEnabled": true, "lightMode": "environmentLight",
            "environment": { "color": "#0a0e1a", "intensity": 0.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "movementModel": "continuous",
            "partialCellLeniency": true
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    }));
    let r = ecs.resolve_scene(crate::test_ids::test_uuid(10));
    assert_eq!(r.movement_model, MovementModel::Continuous);
}

#[test]
fn resolve_scene_bounds_defaults_when_absent() {
    let ecs = SceneEcs::new();
    let r = ecs.resolve_scene(crate::test_ids::test_uuid(1));
    assert_eq!(r.bounds.cells, (100.0, 100.0));
    assert_eq!(r.bounds.padding_cells, 0.0);
}

#[test]
fn resolve_scene_bounds_reads_authored_value() {
    use serde_json::json;
    let mut ecs = SceneEcs::new();
    let scene_id = crate::test_ids::test_uuid(2);
    ecs.insert_scene_for_test(
        scene_id,
        json!({
            "grid": { "kind": "square", "size": 100 },
            "bounds": { "width": 40.0, "height": 25.0 }
        }),
    );
    let r = ecs.resolve_scene(scene_id);
    assert_eq!(r.bounds.cells, (40.0, 25.0));
}

#[test]
fn resolve_scene_padding_reads_authored_value_and_defaults_to_zero() {
    use serde_json::json;
    let mut ecs = SceneEcs::new();
    let padded = crate::test_ids::test_uuid(20);
    let bare = crate::test_ids::test_uuid(21);
    ecs.insert_scene_for_test(
        padded,
        json!({
            "grid": { "kind": "square", "size": 100 },
            "bounds": { "width": 10.0, "height": 8.0 },
            "padding": 3.0
        }),
    );
    ecs.insert_scene_for_test(bare, json!({ "grid": { "kind": "square", "size": 100 } }));
    // Discrimination: fails if the resolver drops `padding` (reads 0) or invents a default margin
    // for a scene that authors none.
    assert_eq!(ecs.resolve_scene(padded).bounds.padding_cells, 3.0);
    assert_eq!(ecs.resolve_scene(bare).bounds.padding_cells, 0.0);
}

#[test]
fn resolve_scene_padding_fails_closed_to_no_margin_on_a_negative_value() {
    use serde_json::json;
    let mut ecs = SceneEcs::new();
    let scene_id = crate::test_ids::test_uuid(22);
    ecs.insert_scene_for_test(
        scene_id,
        json!({
            "grid": { "kind": "square", "size": 100 },
            "padding": -4.0
        }),
    );
    // Discrimination: fails if a negative margin reaches the envelope (shrinking it below the
    // authored rectangle) instead of resolving to no margin.
    assert_eq!(ecs.resolve_scene(scene_id).bounds.padding_cells, 0.0);
}

#[test]
fn resolve_scene_bounds_fail_closed_on_degenerate() {
    use serde_json::json;
    let mut ecs = SceneEcs::new();
    let scene_id = crate::test_ids::test_uuid(3);
    // Zero width + negative height are degenerate for a navmesh rectangle → default.
    ecs.insert_scene_for_test(
        scene_id,
        json!({
            "grid": { "kind": "square", "size": 100 },
            "bounds": { "width": 0.0, "height": -5.0 }
        }),
    );
    let r = ecs.resolve_scene(scene_id);
    assert_eq!(r.bounds.cells, (100.0, 100.0));
}

#[test]
fn the_resolved_shape_reports_the_resolved_kind() {
    // The three readers of the same decision — the shape a scene resolves to, the kind its
    // settings carry, and the ECS resolver — must not be able to disagree.
    // Discrimination: fails if `resolve_grid_shape_with_rule` stops constructing its shape
    // from `resolve_grid_kind`, or if `resolve_scene` stops reading the same pure helper,
    // which are the only ways the three can diverge. The unrecognised spelling pins the
    // fail-closed default in the same loop.
    for (engine, expect) in [
        (
            json!({ "grid": { "kind": "hex", "size": 50 }, "background": null }),
            GridKind::Hex,
        ),
        (
            json!({ "grid": { "kind": "square", "size": 50 }, "background": null }),
            GridKind::Square,
        ),
        (
            json!({ "grid": { "kind": "wobbly", "size": 50 }, "background": null }),
            GridKind::Square,
        ),
    ] {
        let ecs = SceneEcs::from_documents(vec![entity_doc_top_eng(10, "scene", engine)], 0);
        let scene = crate::test_ids::test_uuid(10);
        assert_eq!(ecs.resolve_grid_kind(scene), expect);
        assert_eq!(ecs.resolve_scene(scene).grid_kind, expect);
        let declared = *ecs
            .scene_grid_sizes()
            .get(&scene)
            .expect("the fixture's scene declares a grid size");
        assert_eq!(ecs.resolve_grid_shape(scene, declared).kind(), expect);
    }
}

#[test]
fn changing_a_scenes_grid_kind_invalidates_the_cached_visibility_mask() {
    // The cache is value-comparison based, so any input the mask depends on must appear in
    // the snapshot. The grid kind decides every cell index in the mask.
    // Discrimination: fails if `ResolvedScene` carries no kind or the snapshot omits it,
    // because the snapshot then compares equal across the mutation and the stale mask is
    // returned. It cannot pass vacuously: the fixture asserts the two masks differ, so a
    // scene whose kind change produced no geometric difference fails the guard.
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let scene = entity_doc_top_eng(
        10,
        "scene",
        json!({ "grid": { "kind": "square", "size": 20 }, "background": null }),
    );
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 10, "y": 10, "w": 20.0, "h": 20.0, "rotation": 0.0 }),
    );
    tok.owner = Some(user);
    let light = entity_doc_eng(
        20,
        10,
        "light",
        json!({
            "x": 10.0, "y": 10.0, "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 5.0, "dimRadius": 8.0, "enabled": true }
        }),
    );
    let mut ecs = SceneEcs::from_documents(vec![scene, tok, light], 0);
    ecs.set_world_settings_for_test(json!({
        "scene": {
            "losRestriction": true, "fog": true,
            "lightingEnabled": true, "lightMode": "environmentLight",
            "environment": { "color": "#000000", "intensity": 0.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    }));

    let before = ecs.visible_cells_cached(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene_id,
        false,
        0.0,
    );

    // Mutate the scene document's grid kind through apply_op, matching how a real write
    // would reach the ECS.
    ecs.apply_op(&Operation::Update {
        doc_id: scene_id,
        changes: vec![FieldChange {
            path: "/engine/grid/kind".to_string(),
            old: json!("square"),
            new: json!("hex"),
            remove: false,
        }],
    });

    let after = ecs.visible_cells_cached(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene_id,
        false,
        0.0,
    );
    assert_ne!(
        before, after,
        "a grid-kind change must produce a different mask"
    );
}

#[test]
fn lit_mask_suppresses_hint_when_normal_floor_wins_in_bright_cell() {
    use serde_json::json;
    // Combined-token suppression: an owned token whose embedded actor has
    // BOTH normal (floor=dim 0.34) AND darkvision (floor=dark 0.0).  Standing in a brightly-lit
    // cell (light placed at the token), normal's floor (0.34) is higher than darkvision's (0.0),
    // so normal is the highest-admitting mode → its hint (None) wins → lit cells carry no hint.
    let player = crate::test_ids::test_uuid(42);
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50, "y": 50, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    tok.owner = Some(player);
    tok.embedded.insert(
        "actor".into(),
        vec![{
            let mut a = doc(99, None, "actor");
            a.engine = Some(actor_body(json!([
                { "mode": "normal",     "range": 0 },
                { "mode": "darkvision", "range": 6 }
            ])));
            a
        }],
    );
    // A bright light at the token location illuminates the cell at (0,0) past the dim threshold.
    let light = entity_doc_eng(
        20,
        10,
        "light",
        json!({
            "x": 50.0, "y": 50.0, "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 3.0, "dimRadius": 6.0, "enabled": true }
        }),
    );
    let scene_id = crate::test_ids::test_uuid(10);
    let ecs = SceneEcs::from_documents(vec![doc(10, None, "scene"), tok, light], 0);
    let mask = ecs.player_lit_mask(
        player,
        WorldRole::Player,
        &no_world_grants(),
        &ecs.resolved_bands(),
    );
    let lit_cells: Vec<_> = mask.iter().flat_map(|s| s.cells.iter()).collect();
    assert!(
        !lit_cells.is_empty(),
        "token with normal+darkvision under bright light must see at least one cell"
    );
    // Which cells are BRIGHT is read from the data, not restated: the light sits at the
    // token's own position, so that cell's own illumination band names the brightest band
    // present, and every cell sharing it is a brightly-lit cell.
    let cell = *ecs
        .scene_grid_sizes()
        .get(&scene_id)
        .expect("the fixture's scene has a grid size");
    let token_cell = ecs.resolve_grid_shape(scene_id, cell).cell_of((50.0, 50.0));
    let bright_band = lit_cells
        .iter()
        .find(|(i, j, _, _, _)| (*i, *j) == token_cell)
        .map(|(_, _, b, _, _)| *b)
        .expect("the cell holding both the token and the light is lit");
    // Derived, not merely read back: bands are ordered brightest-first and the fixture's light
    // sits on the token, so the brightest band is index 0. Without this the hint comparison
    // would be output-against-output and a uniform band shift would stay green.
    assert_eq!(
        bright_band, 0,
        "the cell holding the light must resolve to the brightest band"
    );
    // Every brightly-lit cell must carry None: normal's floor (0.34) > darkvision's floor
    // (0.0), so normal is the highest-admitting mode there and its None hint suppresses
    // desaturate.
    assert!(
        lit_cells
            .iter()
            .filter(|(_, _, b, _, _)| *b == bright_band)
            .all(|(_, _, _, _, h)| h.is_none()),
        "normal-floor wins in bright cell: desaturate hint must be suppressed (None)"
    );
    // Hint suppression is a per-cell DECISION, not an inert hint field: the same mask's
    // darker cells — which only darkvision admits, since normal's floor excludes them — do
    // carry the hint. Without this the assertion would hold just as well if hints were never
    // emitted at all.
    assert!(
        lit_cells
            .iter()
            .any(|(_, _, b, _, h)| *b != bright_band && h.is_some()),
        "a darker cell admitted only by darkvision must carry its hint, so the bright cell's \
         None is a suppression rather than an absence"
    );
}

#[test]
fn cell_visible_predicate_honors_floor_and_range() {
    // floors: (floor_min_value, range_cells, render_hint). A normal mode (floor "dim" ~0.34),
    // range 0 = unbounded. Lit level 1.0 ≥ 0.34 → visible; 0.1 < 0.34 → not.
    let normal = vec![(0.34_f64, 0.0_f64, None)];
    assert!(cell_visible(&normal, 1.0, 5.0));
    assert!(!cell_visible(&normal, 0.1, 5.0));
    // Darkvision floor 0.0 within range 6 admits an unlit cell; beyond range it does not.
    let dark = vec![(
        0.0_f64,
        6.0_f64,
        Some(std::sync::Arc::new(RenderHint::Desaturate)),
    )];
    assert!(
        cell_visible(&dark, 0.0, 3.0),
        "unlit but within darkvision range"
    );
    assert!(
        !cell_visible(&dark, 0.0, 9.0),
        "beyond darkvision range, unlit → not visible"
    );
    // No in-range mode → not visible (fail closed).
    assert!(!cell_visible(&[], 1.0, 1.0));
}

/// Builds a SceneEcs whose light boundary crosses through cell (1,1), guaranteeing a
/// lenient-only cell. Cell (1,1) has center at (150, 150), distance ≈ 141.4 from the light
/// at (50, 50) — just beyond `dimRadius = 140` (1.4 cells × 100 units/cell), so
/// `cell_illumination_from` returns 0 for the center and strict rejects it. Corner (100, 100) is
/// at distance ≈ 70.7 < 140 → illuminated → lenient admits it. No sight walls + los_restriction
/// defaults false → the bound-box polygon covers all cells, so the LOS test never rejects a
/// corner. Returns `(ecs, user, scene_id)`.
fn scene_with_boundary_crossing_light() -> (SceneEcs, Uuid, Uuid) {
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50, "y": 50, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    tok.owner = Some(user);
    // dimRadius = 1.4 cells (140 scene units): center of (1,1) at distance ≈141.4 > 140 (strict miss);
    // corner (100,100) at distance ≈70.7 < 140 (lenient hit).
    let light = entity_doc_eng(
        20,
        10,
        "light",
        json!({
            "x": 50.0, "y": 50.0, "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 0.5, "dimRadius": 1.4, "enabled": true }
        }),
    );
    let ecs = SceneEcs::from_documents(vec![doc(10, None, "scene"), tok, light], 0);
    (ecs, user, scene_id)
}

#[test]
fn visible_cells_strict_equals_player_lit_mask_cells() {
    // Parity: under strict (center-only) sampling, the movement gate mask must equal the
    // egress secrecy mask for the scene. Both paths use the same cell_visible predicate and
    // lighting_inputs, so any divergence is a sampling or illumination bug.
    let (ecs, user, scene) = scene_with_lit_player_token();
    let strict: std::collections::BTreeSet<(i32, i32)> = ecs.visible_cells(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    let egress: std::collections::BTreeSet<(i32, i32)> = ecs
        .player_lit_mask(
            user,
            WorldRole::Player,
            &no_world_grants(),
            &ecs.resolved_bands(),
        )
        .into_iter()
        .filter(|s| s.scene == scene)
        .flat_map(|s| s.cells.into_iter().map(|(i, j, _b, _t, _h)| (i, j)))
        .collect();
    assert_eq!(
        strict, egress,
        "strict gate mask must equal the egress secrecy mask"
    );
    assert!(!strict.is_empty());
}

#[test]
fn a_square_light_reaches_its_authored_bright_radius_past_the_bound_margin() {
    // `scene_with_lit_player_token` authors a 3-cell bright radius at cell size 100 (300
    // world units), with no wall anywhere near the lamp. Cell (2,0), center (250,50), is 200
    // world units from the lamp at (50,50) — inside the bright radius and full intensity, but
    // past the lamp's occlusion-polygon bound margin (100 world units) if that bound never
    // grows past it. A cap at the margin leaves this cell dark regardless of the authored
    // radius; the authored radius, not the margin, must decide it.
    let (ecs, user, scene) = scene_with_lit_player_token();
    let cells = mask_cells(&ecs, user, scene);
    assert!(
        cells.contains(&(2, 0)),
        "a cell 200 world units from a 300-world-unit bright radius must be lit, got {cells:?}"
    );
    let mask = ecs.visible_cells(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    assert!(
        mask.contains(&(2, 0)),
        "the movement-gate mask agrees with the egress mask"
    );
}

/// `scene_with_lit_player_token`'s lamp/token scene, plus one `blocksLight` wall standing
/// between the lamp at (50,50) and cell (2,0) (center (250,50)) — the same cell
/// `a_square_light_reaches_its_authored_bright_radius_past_the_bound_margin` proves is lit
/// with no wall present. The wall runs the full y-span the light's grown occlusion bound could
/// reach, so a bound that grows to cover the reach but stops respecting occlusion (e.g. degrades
/// to an unoccluded disc) cannot be distinguished from a correctly-occluded one by any other
/// test — this fixture is what catches it.
fn scene_with_lit_player_token_and_occluding_wall() -> (SceneEcs, Uuid, Uuid) {
    let (ecs, user, scene_id) = scene_with_lit_player_token();
    let mut docs: Vec<crate::data::document::Document> = ecs
        .world
        .query::<&SceneEntity>()
        .iter()
        .map(|e| e.doc.clone())
        .collect();
    docs.push(entity_doc_eng(
        30,
        10,
        "wall",
        json!({ "seg": {"x1": 150.0, "y1": -600.0, "x2": 150.0, "y2": 600.0},
                "blocksSight": false, "blocksMove": false, "blocksLight": true }),
    ));
    (SceneEcs::from_documents(docs, 0), user, scene_id)
}

#[test]
fn a_square_light_occludes_behind_a_wall_within_its_grown_reach() {
    // The occlusion polygon's bound must be able to grow to the light's authored reach
    // (proven by the sibling test above) while remaining an occlusion polygon: a
    // `blocksLight` wall between the lamp and a cell inside the authored radius must leave
    // that cell unlit.
    let (ecs, user, scene) = scene_with_lit_player_token_and_occluding_wall();
    let cells = mask_cells(&ecs, user, scene);
    assert!(
        !cells.contains(&(2, 0)),
        "a blocksLight wall between the lamp and cell (2,0) must occlude it, got {cells:?}"
    );
    let mask = ecs.visible_cells(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    assert!(
        !mask.contains(&(2, 0)),
        "the movement-gate mask agrees with the occluded egress mask"
    );
    // Positive control: the near side of the wall is lit, so the absence of (2,0) above is
    // the wall occluding it, not the light failing to reach anything at all.
    assert!(
        cells.contains(&(0, 0)),
        "the lamp's own cell, on the near side of the wall, must stay lit, got {cells:?}"
    );
}

/// An `environmentLight` scene at env intensity 1.0 with a player-owned normal-vision token
/// at cell (0,0) and a 4-wall box sealing cell (3,3) (center (350,350)). The walls are
/// `blocksSight` (so `bound_for` grows the scan to include the room) but LOS is OFF (so the
/// LOS polygon is the plain bound rectangle — no LOS occlusion, isolating the env-occlusion
/// effect). `blocks_light` toggles whether the box occludes the boundary-projected environment
/// light: `true` seals the interior (env cannot reach), `false` is the no-occlusion baseline.
fn env_lit_scene_with_room(blocks_light: bool) -> (SceneEcs, Uuid, Uuid) {
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50, "y": 50, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    tok.owner = Some(user);
    let wall = |id: u128, x1: f64, y1: f64, x2: f64, y2: f64| {
        entity_doc_eng(
            id,
            10,
            "wall",
            json!({ "seg": {"x1":x1,"y1":y1,"x2":x2,"y2":y2},
                    "blocksSight": true, "blocksMove": false, "blocksLight": blocks_light }),
        )
    };
    let scene = entity_doc_top_eng(
        10,
        "scene",
        json!({ "grid": { "kind": "square", "size": 100 }, "background": null,
                "bounds": { "width": 6.0, "height": 6.0 } }),
    );
    let mut ecs = SceneEcs::from_documents(
        vec![
            scene,
            tok,
            wall(31, 300.0, 300.0, 400.0, 300.0),
            wall(32, 400.0, 300.0, 400.0, 400.0),
            wall(33, 400.0, 400.0, 300.0, 400.0),
            wall(34, 300.0, 400.0, 300.0, 300.0),
        ],
        0,
    );
    ecs.set_world_settings_for_test(json!({
        "scene": {
            "losRestriction": false, "fog": true,
            "lightingEnabled": true, "lightMode": "environmentLight",
            "environment": { "color": "#ffffff", "intensity": 1.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "movementModel": "grid-stepped",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    }));
    (ecs, user, scene_id)
}

#[test]
fn env_light_occlusion_narrows_the_mask_and_seals_the_interior() {
    // Option B: env light is a genuine (fail-closed) visibility input. A blocksLight-sealed
    // interior stops being visible to a normal-vision player; occlusion only REMOVES cells.
    let (ecs_after, user, scene) = env_lit_scene_with_room(true); // sealed
    let (ecs_before, _, _) = env_lit_scene_with_room(false); // no occlusion baseline
    let after = mask_cells(&ecs_after, user, scene);
    let before = mask_cells(&ecs_before, user, scene);
    let interior = (3, 3); // center (350,350), inside the sealed box
    assert!(
        before.contains(&interior),
        "baseline (blocksLight:false) lights the interior"
    );
    assert!(
        !after.contains(&interior),
        "a blocksLight-sealed interior must drop out of a normal-vision player's mask"
    );
    assert!(
        after.is_subset(&before),
        "env occlusion is strictly narrowing: it only removes cells, never adds any"
    );
    assert!(
        after.contains(&(0, 0)),
        "the open exterior (the token's own cell) stays lit and visible"
    );
}

/// The hex analogue of `env_lit_scene_with_room`: an `environmentLight` scene on a pointy-top
/// hex grid, with a player-owned normal-vision token at hex `(0,0)` and the six edges of hex
/// `HEX_SEALED_CELL` walled off. The seal's segments are derived from `HexGrid::cell_vertices`
/// rather than restated, so the box is exactly that hex's own boundary on both toggles.
///
/// This is the only fixture that reaches `lighting::env_light_polys` on a hex scene: the
/// remaining hex fixtures either disable lighting or route as an unrestricted GM, so no mask
/// is built and the environment-light path never runs on hex without it. The extent that path
/// walks the perimeter of is grid-kind-dependent, and grid kind and movement model are
/// independent axes that combine.
fn hex_env_lit_scene_with_room(blocks_light: bool) -> (SceneEcs, Uuid, Uuid) {
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let g = grid_shape::HexGrid {
        size: HEX_FIXTURE_SIZE,
    };
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 0.0, "y": 0.0, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    tok.owner = Some(user);
    let verts = grid_shape::GridShape::cell_vertices(&g, HEX_SEALED_CELL, g.size);
    let mut docs = vec![
        entity_doc_top_eng(
            10,
            "scene",
            json!({ "grid": { "kind": "hex", "size": g.size }, "background": null,
                    "bounds": { "width": 6.0, "height": 4.0 } }),
        ),
        tok,
    ];
    for (k, a) in verts.iter().enumerate() {
        let b = verts[(k + 1) % verts.len()];
        docs.push(entity_doc_eng(
            31 + k as u128,
            10,
            "wall",
            json!({ "seg": {"x1": a.0, "y1": a.1, "x2": b.0, "y2": b.1},
                    "blocksSight": true, "blocksMove": false, "blocksLight": blocks_light }),
        ));
    }
    let mut ecs = SceneEcs::from_documents(docs, 0);
    ecs.set_world_settings_for_test(json!({
        "scene": {
            "losRestriction": false, "fog": true,
            "lightingEnabled": true, "lightMode": "environmentLight",
            "environment": { "color": "#ffffff", "intensity": 1.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "movementModel": "grid-stepped",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    }));
    (ecs, user, scene_id)
}

/// The hex whose six edges `hex_env_lit_scene_with_room` seals, and whose drop-out the test
/// asserts. Named once so the fixture and its assertion cannot name different cells.
const HEX_SEALED_CELL: (i32, i32) = (3, 1);

#[test]
fn hex_env_light_occlusion_seals_the_interior_like_the_square_path() {
    // The hex arm of the environment-occlusion property, which no other fixture reaches. It
    // depends on the hex extent: `env_light_polys` walks the perimeter of the rectangle
    // `world_extent` produces, so a wrong hex extent moves every boundary sample and changes
    // which cells the environment reaches.
    // Discrimination: the baseline assertion fails if the sealed hex is never lit in the first
    // place (a vacuous seal), the sealed assertion fails if `blocksLight` stops occluding, and
    // the subset assertion fails if occlusion ever ADDS a cell. Under a mutation of the hex
    // extent formula the perimeter walk changes and this test moves.
    let (ecs_after, user, scene) = hex_env_lit_scene_with_room(true);
    let (ecs_before, _, _) = hex_env_lit_scene_with_room(false);
    let after = mask_cells(&ecs_after, user, scene);
    let before = mask_cells(&ecs_before, user, scene);
    assert!(
        before.contains(&HEX_SEALED_CELL),
        "baseline (blocksLight:false) lights hex {HEX_SEALED_CELL:?}"
    );
    assert!(
        !after.contains(&HEX_SEALED_CELL),
        "a blocksLight-sealed hex must drop out of a normal-vision player's mask"
    );
    assert!(
        after.is_subset(&before),
        "env occlusion is strictly narrowing on hex too: it only removes cells"
    );
    assert!(
        after.contains(&(0, 0)),
        "the open exterior (the token's own hex) stays lit and visible"
    );
}

#[test]
fn hex_env_light_walks_the_blocks_real_origin_side_edges() {
    // What the envelope buys the environment-light perimeter walk: it starts at the block's
    // real boundary — half the flats left of the origin hex's centre and one circumradius
    // below it — rather than at the origin, so the origin side gets boundary samples of its
    // own and the hexes just outside the block there fall inside the raycast bound those
    // samples terminate on. Square has that one-cell margin (its own origin cell's
    // corner IS the origin); this is hex reaching the same behaviour.
    //
    // Discrimination: both probes are hexes the ORIGIN-ANCHORED walk cannot reach — their
    // centres sit outside a bound anchored at the origin and expanded by the same margin —
    // and each names a different edge of the block, so a minimum that moved back to the origin
    // on either axis alone fails one of them. The in-block control fails if the walk stops
    // lighting the authored area at all, which would make both probes vacuous.
    let (ecs, user, scene) = hex_env_lit_scene_with_room(true);
    let lit = mask_cells(&ecs, user, scene);
    // The fixture's own geometry, read rather than restated: the margin the raycast bound adds
    // past the envelope is the scene's indexing scale.
    let envelope = ecs.scene_world_extent(scene);
    let g = grid_shape::HexGrid {
        size: HEX_FIXTURE_SIZE,
    };
    for (probe, edge) in [((-1, 0), "left"), ((0, -1), "bottom")] {
        let c = grid_shape::GridShape::cell_center(&g, probe);
        assert!(
            c.0 < 0.0 || c.1 < 0.0,
            "fixture: hex {probe:?}'s centre {c:?} must sit on the block's origin side"
        );
        assert!(
            c.0 < -HEX_FIXTURE_SIZE || c.1 < -HEX_FIXTURE_SIZE,
            "fixture: hex {probe:?}'s centre {c:?} must lie outside a bound anchored at the \
             origin and grown by the {HEX_FIXTURE_SIZE} margin"
        );
        assert!(
            c.0 >= envelope.min.0 - HEX_FIXTURE_SIZE && c.1 >= envelope.min.1 - HEX_FIXTURE_SIZE,
            "fixture: hex {probe:?}'s centre {c:?} must lie inside the envelope \
             {envelope:?} grown by that same margin"
        );
        assert!(
            lit.contains(&probe),
            "hex {probe:?}, across the block's real {edge} edge, must be environment-lit"
        );
    }
    assert!(
        lit.contains(&(1, 1)),
        "the authored block's own interior stays lit"
    );
}

/// A wall-less `environmentLight`/`globalIllumination` scene (env 1.0) with a player-owned
/// normal-vision token, used to prove open-scene equivalence: with nothing to occlude, the
/// edge-projected env light reaches every LOS cell exactly as the flat all-bright fill does.
fn open_env_lit_scene(mode: &str) -> (SceneEcs, Uuid, Uuid) {
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50, "y": 50, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    tok.owner = Some(user);
    let scene = entity_doc_top_eng(
        10,
        "scene",
        json!({ "grid": { "kind": "square", "size": 100 }, "background": null,
                "bounds": { "width": 6.0, "height": 6.0 } }),
    );
    let mut ecs = SceneEcs::from_documents(vec![scene, tok], 0);
    ecs.set_world_settings_for_test(json!({
        "scene": {
            "losRestriction": false, "fog": true,
            "lightingEnabled": true, "lightMode": mode,
            "environment": { "color": "#ffffff", "intensity": 1.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "movementModel": "grid-stepped",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    }));
    (ecs, user, scene_id)
}

#[test]
fn env_light_open_scene_equals_global_illumination_no_holes() {
    // Open-scene equivalence: where there is nothing to occlude, edge-projected env at
    // intensity 1.0 must reach every LOS cell — identical to globalIllumination's all-bright
    // fill. A spurious occlusion hole (e.g. too-sparse boundary sampling) would drop a cell
    // here and break the equality.
    let (env_ecs, user, scene) = open_env_lit_scene("environmentLight");
    let (gi_ecs, _, _) = open_env_lit_scene("globalIllumination");
    let env_mask = mask_cells(&env_ecs, user, scene);
    let gi_mask = mask_cells(&gi_ecs, user, scene);
    assert!(!env_mask.is_empty(), "open env-lit scene is non-empty");
    assert_eq!(
        env_mask, gi_mask,
        "wall-less env=1.0 mask equals the flat all-bright mask (no occlusion holes)"
    );
}

#[test]
fn strict_parity_holds_with_env_light_occlusion() {
    // Gate-vs-egress anti-drift with env occlusion active: the movement gate (visible_cells strict) must
    // still equal the egress secrecy mask (player_lit_mask cells) when a blocksLight-sealed
    // interior narrows both. Both consume the SAME env_polys via the same cell_illumination_from.
    let (ecs, user, scene) = env_lit_scene_with_room(true);
    assert_strict_parity(&ecs, user, scene);
}

#[test]
fn visible_cells_strict_parity_global_illumination() {
    // Parity under globalIllumination: all LOS cells are all_bright. With no placed lights
    // the all_bright arm fires for both paths, so any divergence would be in the all_bright
    // branch — this guards it.
    use serde_json::json;
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50, "y": 50, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    tok.owner = Some(user);
    // lightMode = globalIllumination: lighting_enabled true, all cells bright, env tint applied.
    // No placed lights — confirms the all_bright short-circuit path in both player_lit_mask
    // and visible_cells fires identically.
    let mut ecs = SceneEcs::from_documents(vec![doc(10, None, "scene"), tok], 0);
    ecs.set_world_settings_for_test(json!({
        "scene": {
            "losRestriction": false, "fog": true,
            "lightingEnabled": true, "lightMode": "globalIllumination",
            "environment": { "color": "#ffffff", "intensity": 1.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "movementModel": "grid-stepped",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    }));
    assert_strict_parity(&ecs, user, scene_id);
}

#[test]
fn visible_cells_strict_parity_darkvision() {
    // Parity for a darkvision token in a dark scene (no placed lights, env intensity=0).
    // The darkvision floor (0.0) admits unlit-but-in-range cells; normal vision would see
    // nothing. Both paths must agree on exactly those cells.
    use serde_json::json;
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50, "y": 50, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    tok.owner = Some(user);
    // Embedded actor granting darkvision range 6 (mirrors lit_mask_gates_los test pattern).
    tok.embedded.insert(
        "actor".into(),
        vec![{
            let mut a = doc(99, None, "actor");
            a.engine = Some(actor_body(json!([{ "mode": "darkvision", "range": 6 }])));
            a
        }],
    );
    // Dark scene: lighting on, environmentLight, env intensity=0, no lights → only darkvision
    // cells are visible. losRestriction=false keeps the LOS polygon as the full bound box so
    // every in-range unlit cell is admitted — the test is purely about the floor/range gate.
    let mut ecs = SceneEcs::from_documents(vec![doc(10, None, "scene"), tok], 0);
    ecs.set_world_settings_for_test(json!({
        "scene": {
            "losRestriction": false, "fog": true,
            "lightingEnabled": true, "lightMode": "environmentLight",
            "environment": { "color": "#000000", "intensity": 0.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    }));
    assert_strict_parity(&ecs, user, scene_id);
}

#[test]
fn visible_cells_strict_parity_los_restriction_with_occluding_wall() {
    // Parity with losRestriction=true and a blocksSight wall that occludes some cells.
    // Both paths use source_los_poly (the shared raycast), so any divergence would be in
    // per-cell sampling AFTER the LOS polygon is built — this guards the occluded-scene path.
    use serde_json::json;
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50, "y": 50, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    tok.owner = Some(user);
    // A blocksSight wall at x=200 (column 2) cuts off the right half of the scene from
    // the token at (50,50). Combined with a bright light at the token, cells to the left of
    // the wall are lit+visible; cells beyond the wall are occluded by LOS.
    let wall = entity_doc_eng(
        30,
        10,
        "wall",
        json!({ "seg": { "x1": 200, "y1": -200, "x2": 200, "y2": 400 }, "blocksSight": true }),
    );
    let light = entity_doc_eng(
        20,
        10,
        "light",
        json!({
            "x": 50.0, "y": 50.0, "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 5.0, "dimRadius": 8.0, "enabled": true }
        }),
    );
    let mut ecs = SceneEcs::from_documents(vec![doc(10, None, "scene"), tok, wall, light], 0);
    ecs.set_world_settings_for_test(json!({
        "scene": {
            "losRestriction": true, "fog": true,
            "lightingEnabled": true, "lightMode": "environmentLight",
            "environment": { "color": "#000000", "intensity": 0.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    }));
    assert_strict_parity(&ecs, user, scene_id);
}

#[test]
fn visible_cells_lenient_is_a_superset_of_strict() {
    // Uses scene_with_boundary_crossing_light: the light boundary (dimRadius 1.4 cells =
    // 140 scene units) cuts through cell (1,1). Center (150,150) is ~141.4 units away →
    // outside dim radius → strict rejects it. Corner (100,100) is ~70.7 units away → inside
    // dim radius → lenient admits it. This guarantees at least one lenient-only cell, so the
    // corner-sampling path is live and proven, not vacuously skipped.
    let (ecs, user, scene) = scene_with_boundary_crossing_light();
    let strict = ecs.visible_cells(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    let lenient = ecs.visible_cells(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        true,
        0.0,
    );
    // Subset invariant: every strict cell is also in lenient.
    assert!(
        strict.iter().all(|c| lenient.contains(c)),
        "lenient ⊇ strict"
    );
    // Strict superset: lenient must contain at least one cell strict does not.
    assert!(
        lenient.len() > strict.len(),
        "lenient must admit at least one corner-only cell not in strict"
    );
    // Non-empty difference set: the corner path is proven live.
    assert!(
        lenient.difference(&strict).next().is_some(),
        "difference(lenient, strict) must be non-empty"
    );
}

#[test]
fn visible_cells_empty_when_user_has_no_source_in_scene() {
    let (ecs, _user, scene) = scene_with_lit_player_token();
    let stranger = crate::test_ids::test_uuid(999);
    assert!(
        ecs.visible_cells(
            stranger,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            true,
            0.0
        )
        .is_empty(),
        "no sources → empty (fail closed)"
    );
}

#[test]
fn movement_gate_mask_cache_invalidates_on_wall_mutation() {
    // `visible_cells_cached` must never serve a cell an occluding wall has since removed from
    // view: a stale cache must fail toward recompute, never toward a wider mask.
    use serde_json::json;
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    // Grid size 20 (not the usual 100) so the target cell sits comfortably inside the
    // no-walls-yet `bound_for` margin box (±100 around the token) rather than on its edge.
    let scene = entity_doc_top_eng(
        10,
        "scene",
        json!({ "grid": { "kind": "square", "size": 20 }, "background": null }),
    );
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 10, "y": 10, "w": 20.0, "h": 20.0, "rotation": 0.0 }),
    );
    tok.owner = Some(user);
    let light = entity_doc_eng(
        20,
        10,
        "light",
        json!({
            "x": 10.0, "y": 10.0, "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 5.0, "dimRadius": 8.0, "enabled": true }
        }),
    );
    let mut ecs = SceneEcs::from_documents(vec![scene, tok, light], 0);
    ecs.set_world_settings_for_test(json!({
        "scene": {
            "losRestriction": true, "fog": true,
            "lightingEnabled": true, "lightMode": "environmentLight",
            "environment": { "color": "#000000", "intensity": 0.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    }));

    // Cell (2,0), center (50,10): 40 scene units (2 cells) from the token at (10,10), well
    // within the 160-unit (8-cell) dim radius, and on the token's LOS with no wall present.
    let target_cell = (2, 0);
    let mask1 = ecs.visible_cells_cached(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene_id,
        false,
        0.0,
    );
    assert!(
        mask1.contains(&target_cell),
        "cell visible before a blocksSight wall is added: {mask1:?}"
    );

    // A vertical blocksSight wall at x=30, between the token (x=10) and target_cell's center
    // (x=50) — an ordinary `apply_op` Create, the same path a real `Room::publish` Create op
    // takes.
    let wall = entity_doc_eng(
        30,
        10,
        "wall",
        json!({ "seg": { "x1": 30, "y1": -400, "x2": 30, "y2": 400 }, "blocksSight": true }),
    );
    ecs.apply_op(&Operation::Create { doc: wall });

    let mask2 = ecs.visible_cells_cached(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene_id,
        false,
        0.0,
    );
    assert!(
        !mask2.contains(&target_cell),
        "cache must invalidate on wall mutation, never serve a stale wider mask: {mask2:?}"
    );
}

#[test]
fn movement_gate_mask_cache_invalidates_on_a_proximity_edit() {
    // The viewer stands 20 units (one cell) from a sight-blocking wall. A one-cell sight tier
    // opens it, so the cell behind is visible; editing the tier down to half a cell closes it,
    // and the cached mask must follow the edit rather than serve the wider one.
    use serde_json::json;
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let scene = entity_doc_top_eng(
        10,
        "scene",
        json!({ "grid": { "kind": "square", "size": 20 }, "background": null }),
    );
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 10, "y": 10, "w": 20.0, "h": 20.0, "rotation": 0.0 }),
    );
    tok.owner = Some(user);
    let light = entity_doc_eng(
        20,
        10,
        "light",
        json!({
            "x": 10.0, "y": 10.0, "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 5.0, "dimRadius": 8.0, "enabled": true }
        }),
    );
    let wall = entity_doc_eng(
        30,
        10,
        "wall",
        json!({
            "seg": { "x1": 30, "y1": -400, "x2": 30, "y2": 400 },
            "blocksSight": true,
            "proximity": { "within": 1.0, "senses": ["sight"] }
        }),
    );
    let wall_id = wall.id;
    let mut ecs = SceneEcs::from_documents(vec![scene, tok, light, wall], 0);
    ecs.set_world_settings_for_test(json!({
        "scene": {
            "losRestriction": true, "fog": true,
            "lightingEnabled": true, "lightMode": "environmentLight",
            "environment": { "color": "#000000", "intensity": 0.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    }));
    let target_cell = (2, 0);
    let mask = |ecs: &SceneEcs| {
        ecs.visible_cells_cached(
            user,
            WorldRole::Player,
            &no_world_grants(),
            scene_id,
            false,
            0.0,
        )
    };
    assert!(
        mask(&ecs).contains(&target_cell),
        "the viewer within the tier distance sees through the wall"
    );
    ecs.apply_op(&Operation::Update {
        doc_id: wall_id,
        changes: vec![fc(
            "/engine/proximity",
            json!({ "within": 0.5, "senses": ["sight"] }),
        )],
    });
    assert!(
        !mask(&ecs).contains(&target_cell),
        "a narrower tier closes the wall and the cached mask must follow"
    );
}

#[test]
fn lighting_inputs_are_raycast_once_per_scene_and_exclude_set_and_shared_by_mask_and_clip() {
    let (mut ecs, user, scene) = scene_with_lit_player_token();
    let ctx = PermissionContext {
        user_id: user,
        world_role: WorldRole::Player,
    };
    let sight = |ecs: &SceneEcs, exclude: &[Uuid]| {
        ecs.recipient_sight(&ctx, &no_world_grants(), scene, exclude, Uuid::nil())
    };
    sight(&ecs, &[]);
    assert_eq!(
        ecs.lighting_inputs_recompute_count(),
        1,
        "cold: one raycast"
    );
    sight(&ecs, &[]);
    sight(&ecs, &[]);
    assert_eq!(
        ecs.lighting_inputs_recompute_count(),
        1,
        "every further recipient of the same frame shares the first raycast"
    );
    // The lit mask and the movement gate read the same memo.
    ecs.player_lit_mask(
        user,
        WorldRole::Player,
        &no_world_grants(),
        &ecs.resolved_bands(),
    );
    ecs.visible_cells_cached(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    assert_eq!(ecs.lighting_inputs_recompute_count(), 1);
    // A different exclude set is a different field: one more raycast, then shared again.
    let mover = crate::test_ids::test_uuid(11);
    sight(&ecs, &[mover]);
    sight(&ecs, &[mover]);
    assert_eq!(ecs.lighting_inputs_recompute_count(), 2);
    // A new light changes the snapshot: the stale entry is never served.
    ecs.apply_op(&Operation::Create {
        doc: entity_doc_eng(
            21,
            10,
            "light",
            json!({
                "x": 350.0, "y": 50.0, "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 1.0, "dimRadius": 2.0, "enabled": true }
            }),
        ),
    });
    sight(&ecs, &[]);
    assert_eq!(ecs.lighting_inputs_recompute_count(), 3);
    assert!(
        sight(&ecs, &[]).at(&[]).sees((350.0, 50.0), &[]),
        "the recomputed field carries the new light"
    );
}

#[test]
fn environment_polygons_are_not_raycast_at_zero_environment_intensity() {
    // The engine default lights the environment at 0.0: `cell_illumination_from` admits no
    // environment then, so the boundary projection is skipped outright (zero raycasts) and
    // the field is identical. A positive intensity projects it.
    let (mut ecs, _, scene) = scene_with_lit_player_token();
    let settings = ecs.resolve_scene(scene);
    assert_eq!(settings.env_intensity, 0.0);
    assert!(ecs
        .lighting_inputs(scene, "", &settings, 100.0)
        .env_polys
        .is_empty());
    ecs.set_world_settings_for_test(json!({
        "scene": { "environment": { "color": "#ffffff", "intensity": 0.5 } }
    }));
    let settings = ecs.resolve_scene(scene);
    assert_eq!(settings.env_intensity, 0.5);
    assert!(!ecs
        .lighting_inputs(scene, "", &settings, 100.0)
        .env_polys
        .is_empty());
}

#[test]
fn movement_gate_mask_cache_reused_across_repeated_moves_with_no_scene_change() {
    let (ecs, user, scene) = scene_with_lit_player_token();

    let mask1 = ecs.visible_cells_cached(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    assert_eq!(
        ecs.visible_cells_recompute_count(),
        1,
        "first call is always a recompute (cold cache)"
    );

    let mask2 = ecs.visible_cells_cached(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    assert_eq!(mask1, mask2);
    assert_eq!(
        ecs.visible_cells_recompute_count(),
        1,
        "a repeated call with no input change must be served from the cache, not recomputed"
    );

    // Sanity: `visible_cells` (the uncached primitive `visible_cells_cached` wraps) agrees.
    assert_eq!(
        mask1,
        ecs.visible_cells(
            user,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            false,
            0.0
        )
    );
}

/// Build an ECS with one `blocksMove` wall and one non-blocking wall in the same scene.
/// The blocking wall runs from (100,0) to (100,200); the non-blocking wall runs elsewhere.
fn scene_with_two_walls_one_blocking() -> (SceneEcs, Uuid) {
    let scene = crate::test_ids::test_uuid(10);
    let blocking = json!({ "seg": {"x1": 100, "y1": 0, "x2": 100, "y2": 200}, "blocksMove": true });
    let non_blocking =
        json!({ "seg": {"x1": 0, "y1": 0, "x2": 50, "y2": 50}, "blocksMove": false });
    let ecs = SceneEcs::from_documents(
        vec![
            doc(10, None, "scene"),
            entity_doc_eng(11, 10, "wall", blocking),
            entity_doc_eng(12, 10, "wall", non_blocking),
        ],
        0,
    );
    (ecs, scene)
}

#[test]
fn region_field_authoritative_includes_secret_regions_visible_excludes_them() {
    use crate::data::document::Visibility;
    let scene_id = crate::test_ids::test_uuid(10);
    let owner = crate::test_ids::test_uuid(1);
    let player = crate::test_ids::test_uuid(2);

    let mut secret = crate::data::document::tests::world_scoped_doc(
        crate::test_ids::test_uuid(9),
        crate::test_ids::test_uuid(20),
        "region",
    );
    secret.parent_id = Some(scene_id);
    secret.owner = Some(owner);
    secret.engine = Some(serde_json::json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 100.0, 100.0] },
        "behavior": "impassable",
        "cost": 1.0,
        "enabled": true,
    }));
    secret
        .permissions
        .property_overrides
        .insert("/engine".into(), Visibility::GmOnly);

    let mut visible = crate::data::document::tests::world_scoped_doc(
        crate::test_ids::test_uuid(9),
        crate::test_ids::test_uuid(21),
        "region",
    );
    visible.parent_id = Some(scene_id);
    visible.engine = Some(serde_json::json!({
        "shape": { "kind": "rect", "points": [200.0, 0.0, 300.0, 100.0] },
        "behavior": "terrain",
        "cost": 2.0,
        "enabled": true,
    }));

    let ecs = SceneEcs::from_documents(
        vec![
            crate::data::document::tests::world_scoped_doc(
                crate::test_ids::test_uuid(9),
                scene_id,
                "scene",
            ),
            secret,
            visible,
        ],
        0,
    );

    let authoritative = ecs
        .region_field(scene_id, None, elevation::GROUND, None)
        .expect("scene exists");
    assert!(
        authoritative.is_impassable((0, 0)),
        "authoritative field includes the secret region"
    );
    assert_eq!(authoritative.terrain_multiplier((2, 0)), 2.0);

    let player_field = ecs
        .region_field(scene_id, Some(player), elevation::GROUND, None)
        .expect("scene exists");
    assert!(
        !player_field.is_impassable((0, 0)),
        "secret region absent from a non-owner player's field"
    );
    assert_eq!(
        player_field.terrain_multiplier((2, 0)),
        2.0,
        "the region whose tier this player can see weights their field"
    );
}

#[test]
fn region_field_ignores_disabled_regions() {
    let scene_id = crate::test_ids::test_uuid(10);
    let mut disabled = crate::data::document::tests::world_scoped_doc(
        crate::test_ids::test_uuid(9),
        crate::test_ids::test_uuid(20),
        "region",
    );
    disabled.parent_id = Some(scene_id);
    disabled.engine = Some(serde_json::json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 100.0, 100.0] },
        "behavior": "impassable",
        "cost": 1.0,
        "enabled": false,
    }));
    let ecs = SceneEcs::from_documents(
        vec![
            crate::data::document::tests::world_scoped_doc(
                crate::test_ids::test_uuid(9),
                scene_id,
                "scene",
            ),
            disabled,
        ],
        0,
    );
    assert!(!ecs
        .region_field(scene_id, None, elevation::GROUND, None)
        .expect("scene exists")
        .is_impassable((0, 0)));
}

#[test]
fn trigger_region_identity_rows_and_the_composed_field_share_one_rasterization() {
    // Anti-drift: `SceneEcs::trigger_regions`'s identity rows and the composed
    // `region_field` must cover the same cells for the same region, because one
    // rasterizer feeds both. A divergence would let a move spring a region's
    // movement behavior without firing its triggers (or the reverse).
    let scene_id = crate::test_ids::test_uuid(10);
    let region = |id: u128, x0: f64, behavior: &str, enabled: bool, triggers: serde_json::Value| {
        let mut d = crate::data::document::tests::world_scoped_doc(
            crate::test_ids::test_uuid(9),
            crate::test_ids::test_uuid(id),
            "region",
        );
        d.parent_id = Some(scene_id);
        d.engine = Some(serde_json::json!({
            "shape": { "kind": "rect", "points": [x0, 0.0, x0 + 100.0, 100.0] },
            "behavior": behavior,
            "cost": 1.0,
            "enabled": enabled,
            "triggers": triggers,
        }));
        d
    };
    let enter_notice = serde_json::json!([
        { "on": "enter", "effect": { "type": "chat_notice", "text": "hi", "audience": "gm_only" } }
    ]);
    let ecs = SceneEcs::from_documents(
        vec![
            crate::data::document::tests::world_scoped_doc(
                crate::test_ids::test_uuid(9),
                scene_id,
                "scene",
            ),
            region(20, 0.0, "terrain", true, enter_notice.clone()),
            region(21, 200.0, "arrest", true, enter_notice.clone()),
            region(22, 400.0, "impassable", true, serde_json::json!([])),
            region(23, 600.0, "terrain", false, enter_notice),
        ],
        0,
    );

    let field = ecs
        .region_field(scene_id, None, elevation::GROUND, None)
        .expect("scene exists");
    let field_cells: std::collections::BTreeSet<_> = field.iter_cells().map(|(c, _)| c).collect();
    let rows = ecs
        .trigger_regions(scene_id, elevation::GROUND, None)
        .expect("scene exists");
    assert_eq!(
        rows.len(),
        2,
        "only enabled, trigger-bearing regions get identity rows"
    );
    for row in &rows {
        assert!(!row.cells.is_empty());
        for cell in &row.cells {
            assert!(
                field_cells.contains(cell),
                "identity row for region {} covers {cell:?} but the composed field does not",
                row.region_id,
            );
        }
    }
    // The trigger-less region is in the field without an identity row; the
    // disabled region is in neither.
    assert!(field_cells.contains(&(4, 0)));
    assert!(!field_cells.contains(&(6, 0)));
    assert!(!rows.iter().any(|r| r.cells.contains(&(4, 0))));
}

/// A compound-region doc fixture: additive bar `[0,0]-[300,100]` with its middle cell
/// `[100,0]-[200,100]` holed out, behavior `behavior`, carrying `triggers`.
fn compound_region_doc(
    id: u128,
    scene_id: uuid::Uuid,
    behavior: &str,
    triggers: serde_json::Value,
) -> crate::data::document::Document {
    let mut d = crate::data::document::tests::world_scoped_doc(
        crate::test_ids::test_uuid(9),
        crate::test_ids::test_uuid(id),
        "region",
    );
    d.parent_id = Some(scene_id);
    d.engine = Some(serde_json::json!({
        "shape": [
            { "shape": { "kind": "rect", "points": [0.0, 0.0, 300.0, 100.0] }, "hole": false },
            { "shape": { "kind": "rect", "points": [100.0, 0.0, 200.0, 100.0] }, "hole": true }
        ],
        "behavior": behavior,
        "cost": 1.0,
        "enabled": true,
        "triggers": triggers,
    }));
    d
}

#[test]
fn region_field_composes_compound_parts_additive_minus_holes() {
    // The composed field reads the POST-HOLE cell set: the additive bar's flanking cells are
    // impassable, the holed-out middle cell is passable again.
    let scene_id = crate::test_ids::test_uuid(10);
    let ecs = SceneEcs::from_documents(
        vec![
            crate::data::document::tests::world_scoped_doc(
                crate::test_ids::test_uuid(9),
                scene_id,
                "scene",
            ),
            compound_region_doc(20, scene_id, "impassable", serde_json::json!([])),
        ],
        0,
    );
    let field = ecs
        .region_field(scene_id, None, elevation::GROUND, None)
        .expect("scene exists");
    assert!(field.is_impassable((0, 0)));
    assert!(field.is_impassable((2, 0)));
    assert!(
        !field.is_impassable((1, 0)),
        "the holed cell subtracts out of the impassable region"
    );
}

#[test]
fn a_token_standing_in_a_hole_does_not_count_as_entered() {
    // The trigger identity rows are built from the SAME composed (post-hole) cell set the
    // movement field reads: a token whose entered cells are exactly a region's hole is NOT
    // "in the region" for trigger purposes, and never fires its Enter trigger.
    let scene_id = crate::test_ids::test_uuid(10);
    let enter = serde_json::json!([
        { "on": "enter", "effect": { "type": "condition_add", "condition": "x" } }
    ]);
    let ecs = SceneEcs::from_documents(
        vec![
            crate::data::document::tests::world_scoped_doc(
                crate::test_ids::test_uuid(9),
                scene_id,
                "scene",
            ),
            compound_region_doc(20, scene_id, "terrain", enter),
        ],
        0,
    );
    let rows = ecs
        .trigger_regions(scene_id, elevation::GROUND, None)
        .expect("scene exists");
    assert_eq!(rows.len(), 1);
    let row = &rows[0];
    assert!(row.cells.contains(&(0, 0)) && row.cells.contains(&(2, 0)));
    assert!(
        !row.cells.contains(&(1, 0)),
        "the trigger row's cells are the composed set, holes excluded"
    );
    assert!(
        crate::scene::regions::fired_triggers(&rows, &[(1, 0)], None, &[]).is_empty(),
        "a token standing in the hole is not standing in the region"
    );
    assert_eq!(
        crate::scene::regions::fired_triggers(&rows, &[(0, 0)], None, &[]).len(),
        1,
        "positive control: the additive flank still fires the Enter trigger"
    );
}

#[test]
fn move_walls_returns_only_blocks_move_segments_for_the_scene() {
    // A scene with one blocksMove wall and one non-blocksMove wall yields exactly the blocking segment.
    let (ecs, scene) = scene_with_two_walls_one_blocking();
    let walls = ecs.move_walls(scene, None, elevation::GROUND);
    assert_eq!(walls.len(), 1, "only the blocksMove wall is returned");
    let w = walls[0];
    assert_eq!((w.a, w.b), ((100.0, 0.0), (100.0, 200.0)));
}

/// A scene with grid size `cell` and no walls.
fn scene_with_grid(cell: f64) -> (SceneEcs, Uuid) {
    let scene_id = crate::test_ids::test_uuid(10);
    let ecs = SceneEcs::from_documents(
        vec![entity_doc_top_eng(
            10,
            "scene",
            json!({ "grid": { "kind": "square", "size": cell }, "background": null }),
        )],
        0,
    );
    (ecs, scene_id)
}

/// One public blocksMove wall at x=100 and one `gm_only` blocksMove wall at x=150.
/// Both also carry blocksSight+blocksLight so
/// `vision_and_lighting_keep_a_gm_only_wall_that_routing_drops` can observe them in the
/// vision sets.
fn scene_with_public_and_secret_move_walls() -> (SceneEcs, Uuid, Uuid) {
    let (mut ecs, scene) = scene_with_grid(100.0);
    let player = Uuid::new_v4();
    let public = wall_doc_eng(scene, (100.0, 0.0), (100.0, 200.0));
    let mut secret = wall_doc_eng(scene, (150.0, 0.0), (150.0, 200.0));
    secret
        .permissions
        .property_overrides
        .insert("/engine".into(), crate::data::document::Visibility::GmOnly);
    ecs.apply_op(&Operation::Create { doc: public });
    ecs.apply_op(&Operation::Create { doc: secret });
    (ecs, scene, player)
}

/// One wall with blocksSight:false, blocksMove:true, default permissions.
fn scene_with_invisible_barrier_wall() -> (SceneEcs, Uuid, Uuid) {
    let (mut ecs, scene) = scene_with_grid(100.0);
    let player = Uuid::new_v4();
    let mut barrier = wall_doc_eng(scene, (100.0, 0.0), (100.0, 200.0));
    barrier.engine = Some(json!({
        "seg": { "x1": 100.0, "y1": 0.0, "x2": 100.0, "y2": 200.0 },
        "blocksMove": true,
        "blocksSight": false,
        "blocksLight": true,
    }));
    ecs.apply_op(&Operation::Create { doc: barrier });
    (ecs, scene, player)
}

#[test]
fn move_walls_omits_a_gm_only_wall_for_a_player_viewer() {
    let (ecs, scene, player) = scene_with_public_and_secret_move_walls();
    assert_eq!(
        ecs.move_walls(scene, None, elevation::GROUND).len(),
        2,
        "authoritative view carries every blocksMove wall"
    );
    let visible = ecs.move_walls(scene, Some(player), elevation::GROUND);
    assert_eq!(
        visible.len(),
        1,
        "a gm_only wall is omitted from a player's routing set"
    );
    assert_eq!(
        (visible[0].a, visible[0].b),
        ((100.0, 0.0), (100.0, 200.0)),
        "the surviving wall is the public one"
    );
}

#[test]
fn move_walls_keeps_a_blocks_sight_false_wall_for_a_player() {
    // An invisible BARRIER (blocksSight:false, blocksMove:true) is a PUBLIC document: the router
    // must honor it. Only document-level secrecy filters — the two kinds are not the same axis.
    let (ecs, scene, player) = scene_with_invisible_barrier_wall();
    assert_eq!(
        ecs.move_walls(scene, Some(player), elevation::GROUND).len(),
        1,
        "a blocksSight:false wall is public geometry and stays in the player's routing set"
    );
}

#[test]
fn move_wall_entries_excludes_an_open_door() {
    // Three walls, every authored flag true: an OPEN door drops out of the
    // routing set (the resolver makes it a hole); a CLOSED door and a doorless
    // wall stay.
    let (mut ecs, scene) = scene_with_grid(100.0);
    let door_wall = |door: Option<eng::DoorState>| {
        let mut w = wall_doc_eng(scene, (100.0, 0.0), (100.0, 200.0));
        w.engine = Some(
            serde_json::to_value(eng::WallEngine {
                seg: eng::Seg {
                    x1: 100.0,
                    y1: 0.0,
                    x2: 100.0,
                    y2: 200.0,
                },
                blocks_sight: Some(true),
                blocks_light: Some(true),
                blocks_move: Some(true),
                blocks_sound: None,
                elevation: None,
                door,
                direction: None,
                sight_tier: None,
                proximity: None,
            })
            .unwrap(),
        );
        w
    };
    ecs.apply_op(&Operation::Create {
        doc: door_wall(Some(eng::DoorState::Open)),
    });
    ecs.apply_op(&Operation::Create {
        doc: door_wall(Some(eng::DoorState::Closed)),
    });
    ecs.apply_op(&Operation::Create {
        doc: door_wall(None),
    });
    assert_eq!(
        ecs.move_wall_entries(scene, None).len(),
        2,
        "an open door resolves blocks_move to false and leaves the routing set"
    );
}

/// Anti-drift: vision and lighting keep the FULL wall set; only routing filters. This is a
/// must-NOT-converge constraint, so it gets a test rather than only a doc comment.
#[test]
fn vision_and_lighting_keep_a_gm_only_wall_that_routing_drops() {
    let (ecs, scene, player) = scene_with_public_and_secret_move_walls();
    assert_eq!(
        ecs.sight_walls(scene).len(),
        2,
        "sight_walls keeps the gm_only wall"
    );
    assert_eq!(
        ecs.light_walls(scene).len(),
        2,
        "light_walls keeps the gm_only wall"
    );
    assert_eq!(
        ecs.move_walls(scene, Some(player), elevation::GROUND).len(),
        1,
        "only the ROUTING set filters per requester"
    );
}

/// Anti-drift pin for `engine_tier_visible`, the single symbol `move_walls` and
/// `region_field` both call for the `/engine`-tier per-requester decision. A re-inline at
/// either call site, or a semantic change to the predicate itself, fails this test.
#[test]
fn engine_tier_visible_admits_authoritative_and_rejects_a_non_owner_player_on_gm_only() {
    let mut doc = crate::data::document::tests::world_scoped_doc(
        crate::test_ids::test_uuid(9),
        crate::test_ids::test_uuid(50),
        "wall",
    );
    doc.permissions
        .property_overrides
        .insert("/engine".into(), crate::data::document::Visibility::GmOnly);
    let player = crate::test_ids::test_uuid(99);
    assert!(
        engine_tier_visible(&doc, None),
        "the authoritative (None) viewer sees a gm_only doc"
    );
    assert!(
        !engine_tier_visible(&doc, Some(player)),
        "a non-owner player is rejected from a gm_only doc"
    );
}

#[test]
fn absent_scene_yields_empty_visible_cells_not_a_synthesized_grid() {
    let (ecs, user, _scene) = scene_with_lit_player_token();
    let ghost_scene = crate::test_ids::test_uuid(0xDEAD);
    assert!(ecs
        .visible_cells(
            user,
            WorldRole::Player,
            &no_world_grants(),
            ghost_scene,
            false,
            0.0
        )
        .is_empty());
    assert!(ecs
        .visible_cells(
            user,
            WorldRole::Player,
            &no_world_grants(),
            ghost_scene,
            true,
            0.0
        )
        .is_empty());
    assert!(ecs
        .visible_cells_cached(
            user,
            WorldRole::Player,
            &no_world_grants(),
            ghost_scene,
            false,
            0.0
        )
        .is_empty());
}

#[test]
fn absent_scene_region_field_is_none() {
    let (ecs, _user, _scene) = scene_with_lit_player_token();
    assert!(ecs
        .region_field(
            crate::test_ids::test_uuid(0xDEAD),
            None,
            elevation::GROUND,
            None
        )
        .is_none());
}

#[test]
fn absent_scene_navmesh_for_is_none() {
    let (ecs, _user, _scene) = scene_with_lit_player_token();
    assert!(ecs
        .navmesh_for(crate::test_ids::test_uuid(0xDEAD), 0.5, "", &[])
        .is_none());
}

#[test]
fn navmesh_for_is_memoized_across_calls() {
    let ecs = SceneEcs::from_documents(vec![doc(10, None, "scene")], 0);
    let scene = crate::test_ids::test_uuid(10);
    let a = ecs
        .navmesh_for(scene, 0.4, "", &[])
        .expect("navmesh builds");
    let b = ecs
        .navmesh_for(scene, 0.4, "", &[])
        .expect("navmesh builds");
    assert!(
        std::sync::Arc::ptr_eq(&a, &b),
        "same (scene, radius, walls) must return the SAME cached Arc, not rebuild"
    );
}

#[test]
fn navmesh_for_distinguishes_footprint_radii() {
    let ecs = SceneEcs::from_documents(vec![doc(10, None, "scene")], 0);
    let scene = crate::test_ids::test_uuid(10);
    let a = ecs
        .navmesh_for(scene, 0.4, "", &[])
        .expect("navmesh builds");
    let b = ecs
        .navmesh_for(scene, 0.9, "", &[])
        .expect("navmesh builds");
    assert!(
        !std::sync::Arc::ptr_eq(&a, &b),
        "distinct footprint radii must get distinct cached meshes"
    );
}

#[test]
fn navmesh_for_rejects_degenerate_radius_even_after_cache_primed_at_zero() {
    let ecs = SceneEcs::from_documents(vec![doc(10, None, "scene")], 0);
    let scene = crate::test_ids::test_uuid(10);
    // Prime the cache at footprint_radius_cells == 0.0: quantized key (scene, 0, []).
    let primed = ecs.navmesh_for(scene, 0.0, "", &[]);
    assert!(
        primed.is_some(),
        "radius 0.0 must build and cache successfully"
    );

    // f64 as i64 saturates NaN to 0, colliding with the radius-0.0 key primed by this
    // test's first call. Without an
    // upfront validation guard this would return the CACHED radius-0.0 mesh instead of
    // failing closed.
    assert!(
        ecs.navmesh_for(scene, f64::NAN, "", &[]).is_none(),
        "NaN footprint radius must fail closed, not reuse the cached radius-0.0 mesh"
    );

    // A small negative rounds to -0 under `(x * 1000.0).round() as i64`, which also casts
    // to the same colliding key.
    assert!(
        ecs.navmesh_for(scene, -0.0001, "", &[]).is_none(),
        "negative footprint radius must fail closed, not reuse the cached radius-0.0 mesh"
    );
}

#[test]
fn navmesh_for_does_not_share_a_mesh_across_differing_wall_sets() {
    let (ecs, scene, player) = scene_with_public_and_secret_move_walls();
    let gm_walls = ecs.move_walls(scene, None, elevation::GROUND);
    let player_walls = ecs.move_walls(scene, Some(player), elevation::GROUND);
    let gm_mesh = ecs
        .navmesh_for(scene, 0.4, "", &gm_walls)
        .expect("gm mesh builds");
    let player_mesh = ecs
        .navmesh_for(scene, 0.4, "", &player_walls)
        .expect("player mesh builds");
    assert!(
        !std::sync::Arc::ptr_eq(&gm_mesh, &player_mesh),
        "a differing wall set must not be served a mesh built from another set"
    );
}

#[test]
fn navmesh_for_shares_a_mesh_across_identical_wall_sets() {
    let (ecs, scene, _player) = scene_with_public_and_secret_move_walls();
    let walls = ecs.move_walls(scene, None, elevation::GROUND);
    let a = ecs
        .navmesh_for(scene, 0.4, "", &walls)
        .expect("first build");
    let b = ecs
        .navmesh_for(scene, 0.4, "", &walls)
        .expect("second build");
    assert!(
        std::sync::Arc::ptr_eq(&a, &b),
        "an identical wall set reuses the memoized mesh"
    );
}

#[test]
fn navmesh_for_does_not_share_a_mesh_across_levels() {
    // The IDENTICAL wall slice under two level ids: the level is part of the cache key, so the
    // second call builds its own mesh rather than being served the first's — mirroring
    // `navmesh_for_does_not_share_a_mesh_across_differing_wall_sets`, varying `level` instead of
    // `walls`.
    let (ecs, scene, _player) = scene_with_public_and_secret_move_walls();
    let walls = ecs.move_walls(scene, None, elevation::GROUND);
    let l1 = ecs
        .navmesh_for(scene, 0.4, "l1", &walls)
        .expect("l1 mesh builds");
    let l2 = ecs
        .navmesh_for(scene, 0.4, "l2", &walls)
        .expect("l2 mesh builds");
    assert!(
        !std::sync::Arc::ptr_eq(&l1, &l2),
        "two levels never share a navmesh cache entry, even over identical wall geometry"
    );
    let l1_again = ecs
        .navmesh_for(scene, 0.4, "l1", &walls)
        .expect("l1 mesh re-fetches");
    assert!(
        std::sync::Arc::ptr_eq(&l1, &l1_again),
        "the same level reuses its own memoized mesh"
    );
}

#[test]
fn navmesh_for_wall_key_is_order_independent() {
    // `hecs` iteration order is not stable, so the same set produced in a different order must
    // still hit the cache.
    let (ecs, scene, _player) = scene_with_public_and_secret_move_walls();
    let walls = ecs.move_walls(scene, None, elevation::GROUND);
    let mut reversed = walls.clone();
    reversed.reverse();
    let a = ecs
        .navmesh_for(scene, 0.4, "", &walls)
        .expect("first build");
    let b = ecs
        .navmesh_for(scene, 0.4, "", &reversed)
        .expect("reordered lookup");
    assert!(
        std::sync::Arc::ptr_eq(&a, &b),
        "wall-set key is order-independent"
    );
}

#[test]
fn wall_mutation_invalidates_the_navmesh_cache() {
    let mut ecs = SceneEcs::from_documents(vec![doc(10, None, "scene")], 0);
    let scene = crate::test_ids::test_uuid(10);
    let walls = ecs.move_walls(scene, None, elevation::GROUND);
    let a = ecs
        .navmesh_for(scene, 0.4, "", &walls)
        .expect("navmesh builds");
    ecs.apply_op(&Operation::Create {
        doc: entity_doc_eng(
            20,
            10,
            "wall",
            json!({ "seg": { "x1": 10.0, "y1": 0.0, "x2": 10.0, "y2": 50.0 },
                    "blocksMove": true, "blocksSight": false, "blocksLight": false }),
        ),
    });
    let walls = ecs.move_walls(scene, None, elevation::GROUND);
    let b = ecs
        .navmesh_for(scene, 0.4, "", &walls)
        .expect("navmesh rebuilds");
    assert!(
        !std::sync::Arc::ptr_eq(&a, &b),
        "adding a blocksMove wall must invalidate the cached navmesh"
    );
}

#[test]
fn bounds_mutation_invalidates_the_navmesh_cache() {
    let mut ecs = SceneEcs::from_documents(
        vec![entity_doc_top_eng(
            10,
            "scene",
            json!({ "grid": { "kind": "square", "size": 100 }, "background": null }),
        )],
        0,
    );
    let scene = crate::test_ids::test_uuid(10);
    let a = ecs
        .navmesh_for(scene, 0.4, "", &[])
        .expect("navmesh builds");
    ecs.apply_op(&Operation::Update {
        doc_id: scene,
        changes: vec![crate::data::command::FieldChange {
            remove: false,
            path: "/engine/bounds".into(),
            old: json!(null),
            new: json!({ "width": 40, "height": 40 }),
        }],
    });
    let b = ecs
        .navmesh_for(scene, 0.4, "", &[])
        .expect("navmesh rebuilds");
    assert!(
        !std::sync::Arc::ptr_eq(&a, &b),
        "changing scene bounds must invalidate the cached navmesh"
    );
}

// --- Carried light emissions (`scene::emitters`) ---

/// A torch emission body (`eng::LightEmission` wire shape) for the carried-light fixtures.
fn torch() -> serde_json::Value {
    json!({ "color": "#ffcc66", "intensity": 1.0, "brightRadius": 2.0, "dimRadius": 4.0,
            "enabled": true })
}

/// An actor body carrying the given emission (or none), built on the shared actor fixture.
fn actor_with_light(light: serde_json::Value) -> serde_json::Value {
    let mut body = actor_body(json!([]));
    body["light"] = light;
    body
}

/// A linked-token fixture at `(x, y)` referencing actor `crate::test_ids::test_uuid(actor_id)`.
fn linked_token(id: u128, actor_id: u128, x: f64, y: f64) -> Document {
    entity_doc_eng(
        id,
        10,
        "token",
        json!({ "x": x, "y": y, "w": 100.0, "h": 100.0, "rotation": 0.0,
                "actor_id": crate::test_ids::test_uuid(actor_id).to_string() }),
    )
}

#[test]
fn carried_light_joins_the_emitter_set_and_moves_with_the_token() {
    let scene = crate::test_ids::test_uuid(10);
    let mut ecs = SceneEcs::from_documents(
        vec![doc(10, None, "scene"), linked_token(11, 200, 50.0, 50.0)],
        0,
    );
    ecs.set_actors(vec![entity_doc_top_eng(
        200,
        "actor",
        actor_with_light(torch()),
    )]);

    let lights = ecs.scene_lights(scene);
    assert_eq!(lights.len(), 1, "the linked actor's emission is carried");
    assert_eq!(lights[0].pos, (50.0, 50.0));
    assert_eq!(lights[0].color, 0xFFCC66);
    assert_eq!(lights[0].dim_radius, 4.0);

    // The emission is resolved at the token's LIVE position: a position write moves the light.
    ecs.apply_op(&Operation::Update {
        doc_id: crate::test_ids::test_uuid(11),
        changes: vec![FieldChange {
            path: "/engine/x".to_string(),
            old: json!(50.0),
            new: json!(450.0),
            remove: false,
        }],
    });
    let lights = ecs.scene_lights(scene);
    assert_eq!(lights.len(), 1);
    assert_eq!(lights[0].pos, (450.0, 50.0), "the carried light moved");
}

#[test]
fn carried_light_override_replaces_and_suppresses() {
    let scene = crate::test_ids::test_uuid(10);
    let mut tok = linked_token(11, 200, 50.0, 50.0);
    // A per-token override REPLACES the actor's emission wholesale (same precedence as vision).
    tok.engine.as_mut().unwrap()["overrides"] = json!({ "light": { "color": "#0000ff", "intensity": 0.5, "brightRadius": 1.0,
                "dimRadius": 3.0, "enabled": true } });
    let mut ecs = SceneEcs::from_documents(vec![doc(10, None, "scene"), tok], 0);
    ecs.set_actors(vec![entity_doc_top_eng(
        200,
        "actor",
        actor_with_light(torch()),
    )]);
    let lights = ecs.scene_lights(scene);
    assert_eq!(lights.len(), 1);
    assert_eq!(
        lights[0].color, 0x0000FF,
        "the override replaces, not merges"
    );
    assert_eq!(lights[0].dim_radius, 3.0);

    // `enabled: false` on the override is the suppress path: no contribution at all.
    ecs.apply_op(&Operation::Update {
        doc_id: crate::test_ids::test_uuid(11),
        changes: vec![FieldChange {
            path: "/engine/overrides/light/enabled".to_string(),
            old: json!(true),
            new: json!(false),
            remove: false,
        }],
    });
    assert!(
        ecs.scene_lights(scene).is_empty(),
        "a disabled override suppresses the actor's emission"
    );
}

#[test]
fn carried_light_dangling_link_and_raw_token_emit_nothing() {
    let scene = crate::test_ids::test_uuid(10);
    let dangling = linked_token(11, 200, 50.0, 50.0); // no such actor in the side table
    let raw = entity_doc_eng(
        12,
        10,
        "token",
        json!({ "x": 150.0, "y": 150.0, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    let ecs = SceneEcs::from_documents(vec![doc(10, None, "scene"), dangling, raw], 0);
    assert!(
        ecs.scene_lights(scene).is_empty(),
        "a dangling link emits nothing (overrides ignored), a raw token carries no emission"
    );
}

#[test]
fn instanced_token_reads_its_embedded_actor_uncached() {
    let scene = crate::test_ids::test_uuid(10);
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50.0, "y": 50.0, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    tok.embedded.insert(
        "actor".into(),
        vec![{
            let mut a = doc(99, None, "actor");
            a.engine = Some(actor_with_light(torch()));
            a
        }],
    );
    let mut ecs = SceneEcs::from_documents(vec![doc(10, None, "scene"), tok], 0);
    assert_eq!(
        ecs.scene_lights(scene).len(),
        1,
        "an instanced token emits its embedded actor's light"
    );

    // The embedded read is deliberately UNCACHED: an `/embedded/actor/0/...` write must be
    // visible on the very next read (caching under the embedded doc's own id would go stale —
    // `apply_op` invalidates the token's id, not the child's).
    ecs.apply_op(&Operation::Update {
        doc_id: crate::test_ids::test_uuid(11),
        changes: vec![FieldChange {
            path: "/embedded/actor/0/engine/light/enabled".to_string(),
            old: json!(true),
            new: json!(false),
            remove: false,
        }],
    });
    assert!(
        ecs.scene_lights(scene).is_empty(),
        "an embedded-actor emission write takes effect immediately"
    );
}

#[test]
fn carried_light_participates_in_the_lit_mask() {
    // A fully dark scene (env intensity 0, lighting on): with no carried light the owned token
    // sees nothing; the actor's torch lights the cells around the token's live position.
    let player = crate::test_ids::test_uuid(42);
    let mut tok = linked_token(11, 200, 50.0, 50.0);
    tok.owner = Some(player);
    let mut ecs = SceneEcs::from_documents(
        vec![
            entity_doc_top_eng(
                10,
                "scene",
                json!({ "grid": { "kind": "square", "size": 100 }, "background": null }),
            ),
            tok,
        ],
        0,
    );
    // No world config: the engine default is lighting on, environmentLight, ambient 0 (dark).
    let scene = crate::test_ids::test_uuid(10);
    assert!(
        ecs.visible_cells(
            player,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            false,
            0.0
        )
        .is_empty(),
        "a dark scene with no emitter admits no cells"
    );

    ecs.set_actors(vec![entity_doc_top_eng(
        200,
        "actor",
        actor_with_light(torch()),
    )]);
    assert!(
        !ecs.visible_cells(
            player,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            false,
            0.0
        )
        .is_empty(),
        "the carried torch lights the token's surroundings"
    );
}

#[test]
fn carried_light_move_invalidates_the_cached_visibility_mask() {
    // A carried emission flows through `scene_lights`, which IS a member of the cache's
    // `VisibilityInputsSnapshot` — so a token move must recompute the mask, not serve the
    // stale one. The light carrier here is NOT the viewer's vision source (a GM's torchbearer
    // walking away from the player's token), so `sources` is unchanged across the move and only
    // the `lights` snapshot member can force the recompute — this pins that membership against a
    // future snapshot edit dropping it.
    let player = crate::test_ids::test_uuid(42);
    let mut viewer = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50.0, "y": 50.0, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    viewer.owner = Some(player);
    let mut carrier = linked_token(12, 200, 150.0, 50.0); // the GM's torchbearer, one cell over
    carrier.owner = Some(crate::test_ids::test_uuid(7)); // not the player: not the player's vision source
    let mut ecs = SceneEcs::from_documents(
        vec![
            entity_doc_top_eng(
                10,
                "scene",
                json!({ "grid": { "kind": "square", "size": 100 }, "background": null }),
            ),
            viewer,
            carrier,
        ],
        0,
    );
    ecs.set_actors(vec![entity_doc_top_eng(
        200,
        "actor",
        actor_with_light(torch()),
    )]);
    let scene = crate::test_ids::test_uuid(10);

    // The torch (bright 2 / dim 4 cells) covers the viewer's cell while the carrier stands by.
    let mask1 = ecs.visible_cells_cached(
        player,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    assert!(
        mask1.contains(&(0, 0)),
        "the nearby torch lights the viewer's cell"
    );
    let recomputes = ecs.visible_cells_recompute_count();

    // The carrier walks to the far side of the scene: the viewer's cell goes dark.
    ecs.apply_op(&Operation::Update {
        doc_id: crate::test_ids::test_uuid(12),
        changes: vec![FieldChange {
            path: "/engine/x".to_string(),
            old: json!(150.0),
            new: json!(9050.0),
            remove: false,
        }],
    });
    let mask2 = ecs.visible_cells_cached(
        player,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    assert!(
        ecs.visible_cells_recompute_count() > recomputes,
        "a non-source carrier's move must recompute the mask (its light is a snapshot input)"
    );
    assert!(
        !mask2.contains(&(0, 0)),
        "the viewer's cell is dark once the torch leaves"
    );
}

#[test]
fn carried_light_value_change_invalidates_the_cached_visibility_mask() {
    // Companion to `carried_light_move_invalidates_the_cached_visibility_mask` (which moves the
    // carrier): here nothing moves — the actor's emission itself is edited — so only the
    // `lights` snapshot member's value comparison can force the recompute.
    let player = crate::test_ids::test_uuid(42);
    let mut viewer = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50.0, "y": 50.0, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    viewer.owner = Some(player);
    let mut carrier = linked_token(12, 200, 150.0, 50.0);
    carrier.owner = Some(crate::test_ids::test_uuid(7));
    let mut ecs = SceneEcs::from_documents(
        vec![
            entity_doc_top_eng(
                10,
                "scene",
                json!({ "grid": { "kind": "square", "size": 100 }, "background": null }),
            ),
            viewer,
            carrier,
        ],
        0,
    );
    ecs.set_actors(vec![entity_doc_top_eng(
        200,
        "actor",
        actor_with_light(torch()),
    )]);
    let scene = crate::test_ids::test_uuid(10);
    assert!(ecs
        .visible_cells_cached(
            player,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            false,
            0.0
        )
        .contains(&(0, 0)));
    let recomputes = ecs.visible_cells_recompute_count();

    // Toggling the actor's emission off (a set_actors write, deliberately NOT apply_op — the
    // value-comparison cache contract covers this mutation path) darkens the viewer's cell.
    ecs.set_actors(vec![entity_doc_top_eng(
        200,
        "actor",
        actor_with_light(
            json!({ "color": "#ffcc66", "intensity": 1.0, "brightRadius": 2.0,
                "dimRadius": 4.0, "enabled": false }),
        ),
    )]);
    let mask2 = ecs.visible_cells_cached(
        player,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    assert!(
        ecs.visible_cells_recompute_count() > recomputes,
        "an emission value change must recompute the mask"
    );
    assert!(
        !mask2.contains(&(0, 0)),
        "the suppressed torch no longer lights the viewer's cell"
    );
}

// --- Elevation-aware occlusion (the wall band test) ---

/// LOS-only scene (lighting off ⇒ all-bright, so only the sight-wall raycast gates cells):
/// grid size 20, the user's token at (10,10), and a vertical blocksSight wall at x=30 whose
/// elevation band is `band`. The target cell is (2,0) (center (50,10)), straight past the wall.
fn elevation_los_fixture(
    band: serde_json::Value,
    token_elevation: serde_json::Value,
) -> (SceneEcs, Uuid, Uuid) {
    use serde_json::json;
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let scene = entity_doc_top_eng(
        10,
        "scene",
        json!({ "grid": { "kind": "square", "size": 20 }, "background": null }),
    );
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 10, "y": 10, "w": 20.0, "h": 20.0, "rotation": 0.0, "elevation": token_elevation }),
    );
    tok.owner = Some(user);
    let wall = entity_doc_eng(
        30,
        10,
        "wall",
        json!({ "seg": { "x1": 30, "y1": -400, "x2": 30, "y2": 400 }, "blocksSight": true, "elevation": band }),
    );
    let mut ecs = SceneEcs::from_documents(vec![scene, tok, wall], 0);
    ecs.set_world_settings_for_test(json!({
        "scene": {
            "losRestriction": true, "fog": true,
            "lightingEnabled": false, "lightMode": "environmentLight",
            "environment": { "color": "#000000", "intensity": 0.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    }));
    (ecs, user, scene_id)
}

#[test]
fn wall_elevation_band_gates_sight_by_source_elevation() {
    use serde_json::json;
    let band = json!({ "bottom": 0, "top": 3 });
    let target = (2, 0);

    // Grounded viewer against a {0,3} wall: blocked (the pre-elevation behavior).
    let (ecs, user, scene) = elevation_los_fixture(band.clone(), json!(null));
    assert!(
        !ecs.visible_cells(
            user,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            false,
            0.0
        )
        .contains(&target),
        "a grounded viewer must not see past a wall whose band covers elevation 0"
    );

    // Above the band: sees over.
    let (ecs, user, scene) = elevation_los_fixture(band.clone(), json!(5.0));
    assert!(
        ecs.visible_cells(
            user,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            false,
            0.0
        )
        .contains(&target),
        "a viewer above the wall's top must see over it"
    );

    // Below the band: sees under (the bridge-overhead case).
    let (ecs, user, scene) = elevation_los_fixture(band.clone(), json!(-1.0));
    assert!(
        ecs.visible_cells(
            user,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            false,
            0.0
        )
        .contains(&target),
        "a viewer below the wall's bottom must see under it"
    );

    // Malformed interval (bottom > top) fails CLOSED: occludes at every elevation.
    let (ecs, user, scene) = elevation_los_fixture(json!({ "bottom": 5, "top": 1 }), json!(7.0));
    assert!(
        !ecs.visible_cells(
            user,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            false,
            0.0
        )
        .contains(&target),
        "a malformed wall band must block everything, never open a sightline"
    );

    // An absent band occludes every elevation (unchanged behavior for unmarked walls).
    let (ecs, user, scene) = elevation_los_fixture(json!(null), json!(50.0));
    assert!(
        !ecs.visible_cells(
            user,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            false,
            0.0
        )
        .contains(&target),
        "a wall with no elevation band must occlude at any elevation"
    );
}

#[test]
fn light_elevation_band_gates_occlusion_per_light() {
    use serde_json::json;
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let scene = entity_doc_top_eng(
        10,
        "scene",
        json!({ "grid": { "kind": "square", "size": 20 }, "background": null }),
    );
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50, "y": 10, "w": 20.0, "h": 20.0, "rotation": 0.0 }),
    );
    tok.owner = Some(user);
    let band = json!({ "bottom": 0, "top": 3 });
    // blocksLight only: LOS is unobstructed, so the target cell's visibility is decided
    // purely by whether the light reaches it.
    let wall = entity_doc_eng(
        30,
        10,
        "wall",
        json!({ "seg": { "x1": 30, "y1": -400, "x2": 30, "y2": 400 }, "blocksLight": true, "elevation": band }),
    );
    // Light at (10,10), bright 5 / dim 8 cells: the target at (50,10) is 2 cells out — full
    // intensity whenever the wall does not occlude.
    let light_at = |elevation: serde_json::Value| {
        entity_doc_eng(
            20,
            10,
            "light",
            json!({
                "x": 10.0, "y": 10.0, "elevation": elevation,
                "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 5.0, "dimRadius": 8.0, "enabled": true }
            }),
        )
    };
    let target = (2, 0);

    // Grounded light against a {0,3} wall: occluded — the target cell stays dark.
    let ecs = SceneEcs::from_documents(
        vec![
            scene.clone(),
            tok.clone(),
            wall.clone(),
            light_at(json!(null)),
        ],
        0,
    );
    assert!(
        !ecs.visible_cells(
            user,
            WorldRole::Player,
            &no_world_grants(),
            scene_id,
            false,
            0.0
        )
        .contains(&target),
        "a grounded light must not reach past a wall whose band covers elevation 0"
    );

    // The same light above the band shines over the wall.
    let ecs = SceneEcs::from_documents(vec![scene, tok, wall, light_at(json!(5.0))], 0);
    assert!(
        ecs.visible_cells(
            user,
            WorldRole::Player,
            &no_world_grants(),
            scene_id,
            false,
            0.0
        )
        .contains(&target),
        "a light above the wall's band must shine over it"
    );
}

#[test]
fn env_light_stays_occluded_by_walls_at_any_elevation_band() {
    use serde_json::json;
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let scene = entity_doc_top_eng(
        10,
        "scene",
        json!({ "grid": { "kind": "square", "size": 20 }, "background": null }),
    );
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 10, "y": 10, "w": 20.0, "h": 20.0, "rotation": 0.0 }),
    );
    tok.owner = Some(user);
    // A high-only band {5,10}: no grounded/raised source inside it would be blocked, but
    // environment ambient is sky-light and must be shadowed by the FULL wall set regardless.
    // Four walls enclose the target cell (2,2) (center (50,50)) — env light is projected from
    // the whole scene perimeter, so only an enclosure fully INSIDE the scene bounds keeps a
    // cell dark under daylight.
    let banded_wall = |id: u128, x1: i32, y1: i32, x2: i32, y2: i32| {
        entity_doc_eng(
            id,
            10,
            "wall",
            json!({ "seg": { "x1": x1, "y1": y1, "x2": x2, "y2": y2 }, "blocksLight": true, "elevation": { "bottom": 5, "top": 10 } }),
        )
    };
    let room = vec![
        banded_wall(30, 30, 30, 30, 70),
        banded_wall(31, 70, 30, 70, 70),
        banded_wall(32, 30, 30, 70, 30),
        banded_wall(33, 30, 70, 70, 70),
    ];
    let world = json!({
        "scene": {
            "losRestriction": false, "fog": true,
            "lightingEnabled": true, "lightMode": "environmentLight",
            "environment": { "color": "#ffffff", "intensity": 1.0 },
            "observerVision": false,
            "movementRestriction": "visible",
            "partialCellLeniency": false
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
    });
    let target = (2, 2);

    // Anchor: with no wall, bright environment light admits the target cell.
    let mut ecs = SceneEcs::from_documents(vec![scene.clone(), tok.clone()], 0);
    ecs.set_world_settings_for_test(world.clone());
    assert!(
        ecs.visible_cells(
            user,
            WorldRole::Player,
            &no_world_grants(),
            scene_id,
            false,
            0.0
        )
        .contains(&target),
        "anchor: bright environment light must reach the target cell with no wall"
    );

    // The high-banded walls still shadow sky-light: the enclosed target cell stays dark.
    let mut docs = vec![scene, tok];
    docs.extend(room);
    let mut ecs = SceneEcs::from_documents(docs, 0);
    ecs.set_world_settings_for_test(world);
    assert!(
        !ecs.visible_cells(
            user,
            WorldRole::Player,
            &no_world_grants(),
            scene_id,
            false,
            0.0
        )
        .contains(&target),
        "environment ambient must stay occluded by the full wall set at any elevation band"
    );
}

#[test]
fn visible_cells_cached_invalidates_on_source_elevation_change() {
    use serde_json::json;
    let band = json!({ "bottom": 0, "top": 3 });
    let (mut ecs, user, scene) = elevation_los_fixture(band, json!(null));
    let target = (2, 0);

    let mask1 = ecs.visible_cells_cached(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    assert!(
        !mask1.contains(&target),
        "grounded: the wall occludes the target cell"
    );
    assert_eq!(ecs.visible_cells_recompute_count(), 1, "cold cache");
    let again = ecs.visible_cells_cached(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    assert_eq!(mask1, again);
    assert_eq!(
        ecs.visible_cells_recompute_count(),
        1,
        "an unchanged call must be served from the cache"
    );

    // Raise the token above the wall's band: the same walls at a new elevation are a
    // different mask — the snapshot must disagree and force a recompute.
    ecs.apply_op(&Operation::Update {
        doc_id: crate::test_ids::test_uuid(11),
        changes: vec![fc("/engine/elevation", json!(5.0))],
    });
    let mask2 = ecs.visible_cells_cached(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    assert_eq!(
        ecs.visible_cells_recompute_count(),
        2,
        "an elevation change must invalidate the cached mask"
    );
    assert!(
        mask2.contains(&target),
        "above the band, the same walls no longer occlude the target cell"
    );
}

#[test]
fn observer_vision_source_admission_is_the_shared_read_resolution_at_both_sites() {
    // Anti-drift: `player_lit_mask` (egress mask) and `visible_cells` (movement-gate mask) gather
    // vision sources through the ONE `gather_vision_sources_in_scene`, whose non-owned admission
    // under `observerVision` is whole-document `cap::READ` via `user_access`
    // (`resolve_access_world`, the same resolution document egress applies) — never a hand-rolled
    // `permissions.users`/`permissions.default` role read, which would admit a
    // `default: DocRole::None` token (None ≤ Observer) to ANY user. This test fails on either
    // side of a mutation: reverting the predicate to the hand-rolled role read breaks (a);
    // dropping the `observer_vision` conjunct or the READ requirement breaks (b)/(c).
    let owner = crate::test_ids::test_uuid(8);
    let stranger = crate::test_ids::test_uuid(999);
    let scene = crate::test_ids::test_uuid(10);
    // The token's own cell: (50, 50) on the fixture's 100-unit square grid.
    let token_cell = (0, 0);

    // observerVision on, lighting off (every LOS cell bright), no LOS restriction — an admitted
    // source makes the whole scene visible, so source admission alone decides the masks.
    let build = |tok: Document| {
        let mut ecs = SceneEcs::from_documents(vec![doc(10, None, "scene"), tok], 0);
        ecs.set_world_settings_for_test(json!({
            "scene": {
                "losRestriction": false, "fog": true,
                "lightingEnabled": false, "lightMode": "environmentLight",
                "environment": { "color": "#ffffff", "intensity": 1.0 },
                "observerVision": true,
                "movementRestriction": "visible",
                "partialCellLeniency": false
            },
            "pathfinding": { "diagonalRule": "chebyshev" },
            "animation": { "speedCellsPerSec": 6, "easing": "easeInOut" }
        }));
        ecs
    };
    let mut base_tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50, "y": 50, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    base_tok.owner = Some(owner);
    assert_eq!(
        base_tok.permissions.default,
        crate::data::document::DocRole::None,
        "fixture must sit at the diverging input: default role None"
    );
    let lit_has_cell = |ecs: &SceneEcs, defaults: &WorldCapDefaults| {
        ecs.player_lit_mask(stranger, WorldRole::Player, defaults, &ecs.resolved_bands())
            .into_iter()
            .filter(|s| s.scene == scene)
            .flat_map(|s| s.cells)
            .any(|(i, j, _b, _t, _h)| (i, j) == token_cell)
    };

    // (a) No grant anywhere: the token is NOT a source for the stranger at either site.
    let ecs = build(base_tok.clone());
    assert!(
        ecs.visible_cells(
            stranger,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            false,
            0.0
        )
        .is_empty(),
        "default: None must not admit the stranger's movement-gate mask"
    );
    assert!(
        !lit_has_cell(&ecs, &no_world_grants()),
        "default: None must not admit the stranger's egress lit mask"
    );

    // (b) A `permissions.users` Observer entry grants READ → the token IS a source at both
    // sites (non-vacuous: the token's own cell becomes visible).
    let mut granted_tok = base_tok.clone();
    granted_tok
        .permissions
        .users
        .insert(stranger, crate::data::document::DocRole::Observer);
    let ecs = build(granted_tok);
    assert!(
        ecs.visible_cells(
            stranger,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            false,
            0.0
        )
        .contains(&token_cell),
        "an Observer grant must admit the stranger's movement-gate mask"
    );
    assert!(
        lit_has_cell(&ecs, &no_world_grants()),
        "an Observer grant must admit the stranger's egress lit mask"
    );

    // (c) A world-level capability grant of `cap::READ` — invisible to a hand-rolled role read —
    // admits the token at both sites.
    let base_tok_polys = base_tok.clone();
    let ecs = build(base_tok);
    let mut defaults = no_world_grants();
    defaults
        .by_type
        .entry("token".into())
        .or_default()
        .by_user
        .insert(
            stranger,
            [crate::data::permission::cap::READ.to_string()]
                .into_iter()
                .collect(),
        );
    assert!(
        ecs.visible_cells(stranger, WorldRole::Player, &defaults, scene, false, 0.0)
            .contains(&token_cell),
        "a world-level READ grant must admit the stranger's movement-gate mask"
    );
    assert!(
        lit_has_cell(&ecs, &defaults),
        "a world-level READ grant must admit the stranger's egress lit mask"
    );

    // (d) `player_vision_polygons` (the fog's LOS half) reads the same admission through
    // `sight_sources`: no polygon without the grant, one with it.
    let ecs = build(base_tok_polys);
    assert!(
        ecs.player_vision_polygons(stranger, WorldRole::Player, &no_world_grants())
            .is_empty(),
        "default: None must not admit the stranger's fog polygons"
    );
    assert_eq!(
        ecs.player_vision_polygons(stranger, WorldRole::Player, &defaults)
            .len(),
        1,
        "a world-level READ grant must admit the stranger's fog polygons"
    );
}

/// `wire_falloff` is the exact inverse of `field_falloff` over every authored curve, and an
/// unauthored curve reads as linear — the in-flight carried-light sample tapers by the rule
/// the authored emission would.
#[test]
fn wire_falloff_round_trips_field_falloff() {
    use crate::data::engine::FalloffCurve;
    use crate::scene::emitters::{field_falloff, wire_falloff};
    use crate::scene::lighting::Falloff;
    for curve in [
        FalloffCurve::Linear,
        FalloffCurve::Quadratic,
        FalloffCurve::None,
    ] {
        assert_eq!(wire_falloff(field_falloff(Some(curve))), curve);
    }
    assert_eq!(field_falloff(None), Falloff::Linear);
    for falloff in [Falloff::Linear, Falloff::Quadratic, Falloff::None] {
        assert_eq!(field_falloff(Some(wire_falloff(falloff))), falloff);
    }
}

/// Anti-fork: the egress clip's per-instant predicate (`RecipientSight` → `InstantSight::sees`)
/// agrees cell for cell with `player_lit_mask` on a dark scene lit by one placed light —
/// both are `point_qualifies` behind one LOS polygon, so a cell the mask lights is one the clip
/// admits a sample in, and a cell the mask leaves dark is one the clip drops.
#[test]
fn recipient_sight_agrees_with_player_lit_mask_cell_for_cell() {
    let (ecs, user, scene) = scene_with_lit_player_token();
    let mask = mask_cells(&ecs, user, scene);
    let sight = ecs.recipient_sight(
        &PermissionContext {
            user_id: user,
            world_role: WorldRole::Player,
        },
        &no_world_grants(),
        scene,
        &[],
        Uuid::nil(),
    );
    let instant = sight.at(&[]);
    let (mut lit, mut dark) = (0, 0);
    for i in -4..=12 {
        for j in -4..=12 {
            let center = (f64::from(i) * 100.0 + 50.0, f64::from(j) * 100.0 + 50.0);
            let sees = instant.sees(center, &[]);
            assert_eq!(
                sees,
                mask.contains(&(i, j)),
                "cell ({i},{j}): clip predicate and lit mask disagree"
            );
            if sees {
                lit += 1;
            } else {
                dark += 1;
            }
        }
    }
    assert!(
        lit > 0 && dark > 0,
        "non-vacuous: the light reaches some cells, not all"
    );
}

#[test]
fn region_field_and_trigger_regions_select_by_the_movers_elevation_band() {
    // Two enabled, trigger-bearing, impassable regions: one banded to a floor-2 band [10,20]
    // over cell (0,0), one unbanded over cell (2,0). The band is the only difference.
    let scene_id = crate::test_ids::test_uuid(10);
    let enter_notice = serde_json::json!([
        { "on": "enter", "effect": { "type": "chat_notice", "text": "hi", "audience": "gm_only" } }
    ]);
    let region = |id: u128, x0: f64, band: serde_json::Value| {
        let mut d = crate::data::document::tests::world_scoped_doc(
            crate::test_ids::test_uuid(9),
            crate::test_ids::test_uuid(id),
            "region",
        );
        d.parent_id = Some(scene_id);
        d.engine = Some(serde_json::json!({
            "shape": { "kind": "rect", "points": [x0, 0.0, x0 + 100.0, 100.0] },
            "behavior": "impassable",
            "cost": 1.0,
            "enabled": true,
            "triggers": enter_notice,
            "elevation": band,
        }));
        d
    };
    let ecs = SceneEcs::from_documents(
        vec![
            crate::data::document::tests::world_scoped_doc(
                crate::test_ids::test_uuid(9),
                scene_id,
                "scene",
            ),
            region(20, 0.0, serde_json::json!({ "bottom": 10.0, "top": 20.0 })),
            region(21, 200.0, serde_json::Value::Null),
        ],
        0,
    );

    // A floor-0 mover: the floor-2 region is absent from BOTH the composed field and the
    // trigger table; the unbanded region is present in both.
    let field = ecs
        .region_field(scene_id, None, elevation::GROUND, None)
        .expect("scene exists");
    assert!(
        !field.is_impassable((0, 0)),
        "a floor-2 region is absent from a floor-0 mover's field"
    );
    assert!(
        field.is_impassable((2, 0)),
        "an unbanded region applies at every elevation"
    );
    let rows = ecs
        .trigger_regions(scene_id, elevation::GROUND, None)
        .expect("scene exists");
    assert!(
        rows.iter()
            .all(|r| r.region_id != crate::test_ids::test_uuid(20)),
        "a floor-2 region never fires on a floor-0 token"
    );
    assert!(
        rows.iter()
            .any(|r| r.region_id == crate::test_ids::test_uuid(21)),
        "an unbanded region fires at every elevation"
    );

    // A mover inside the band: both regions apply, to the field and to the trigger table.
    let field = ecs
        .region_field(scene_id, None, 15.0, None)
        .expect("scene exists");
    assert!(field.is_impassable((0, 0)));
    assert!(field.is_impassable((2, 0)));
    let rows = ecs
        .trigger_regions(scene_id, 15.0, None)
        .expect("scene exists");
    assert!(rows
        .iter()
        .any(|r| r.region_id == crate::test_ids::test_uuid(20)));
    assert!(rows
        .iter()
        .any(|r| r.region_id == crate::test_ids::test_uuid(21)));
}

/// A two-level scene (`l1` [0,10), `l2` [10,20)) with a player-owned token on EACH floor — both
/// at (50,50), so the floor-1 lamp WOULD light the floor-2 token's cell if light leaked across
/// levels — and a single enabled white light on floor 1 (elevation 0) at that same point.
fn scene_with_two_levels_and_a_floor_one_light() -> (SceneEcs, Uuid, Uuid) {
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let scene = entity_doc_top_eng(
        10,
        "scene",
        json!({ "grid": { "kind": "square", "size": 100 }, "background": null,
                "levels": [
                    { "id": "l1", "name": "Floor 1", "bottom": 0.0, "top": 10.0 },
                    { "id": "l2", "name": "Floor 2", "bottom": 10.0, "top": 20.0 }
                ] }),
    );
    let mut ground_tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50, "y": 50, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    ground_tok.owner = Some(user);
    let mut upper_tok = entity_doc_eng(
        12,
        10,
        "token",
        json!({ "x": 50, "y": 50, "w": 100.0, "h": 100.0, "rotation": 0.0, "elevation": 15.0 }),
    );
    upper_tok.owner = Some(user);
    let light = entity_doc_eng(
        20,
        10,
        "light",
        json!({ "x": 50.0, "y": 50.0, "elevation": 0.0,
                "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 3.0,
                              "dimRadius": 6.0, "enabled": true } }),
    );
    (
        SceneEcs::from_documents(vec![scene, ground_tok, upper_tok, light], 0),
        user,
        scene_id,
    )
}

#[test]
fn player_lit_mask_accumulates_per_level_and_a_light_never_leaks_across_levels() {
    let (ecs, user, scene) = scene_with_two_levels_and_a_floor_one_light();
    let mask = ecs.player_lit_mask(
        user,
        WorldRole::Player,
        &no_world_grants(),
        &ecs.resolved_bands(),
    );
    let l1 = mask
        .iter()
        .find(|s| s.scene == scene && s.level == "l1")
        .expect("a floor-1 entry for the ground token's cells");
    let l2 = mask
        .iter()
        .find(|s| s.scene == scene && s.level == "l2")
        .expect("a floor-2 entry for the upper token's (empty) cells");
    assert!(
        l1.cells.iter().any(|(i, j, ..)| (*i, *j) == (0, 0)),
        "the floor-1 lamp lights its own cell on floor 1"
    );
    assert!(
        l2.cells.is_empty(),
        "the floor-1 lamp contributes zero illumination to floor 2: the cell it would light if \
         it leaked is absent from the floor-2 mask, got {:?}",
        l2.cells
    );
    // Gate/egress parity survives per-level accumulation: the gate mask (a union over the
    // user's sources, each judged against its own level's field) equals the union of the
    // per-level egress entries.
    assert_strict_parity(&ecs, user, scene);
}

/// Regression: the movement/placement gate mask (`visible_cells`) is level-scoped exactly like
/// `player_lit_mask` — a mover on one level must never admit a cell lit only by a source on
/// another level of the same scene, even though the two levels share cell coordinates. Before
/// this fix `visible_cells` merged every source's cells across ALL levels into one flat mask,
/// so a player with tokens on two floors could walk (or place a new token) into a floor-2 cell
/// the floor-2 token's own lighting could never see, purely because the identical `(i,j)` was
/// lit on floor 1.
#[test]
fn visible_cells_is_level_scoped_a_mover_on_one_level_ignores_a_same_cell_source_on_another() {
    let (ecs, user, scene) = scene_with_two_levels_and_a_floor_one_light();
    // Floor 1 (mover_elevation=0): the ground token is a same-level source and the lamp lights
    // its own cell.
    let l1_mask = ecs.visible_cells(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    assert!(
        l1_mask.contains(&(0, 0)),
        "floor 1's own source lights its own cell, got {l1_mask:?}"
    );
    // Floor 2 (mover_elevation=15): only the upper token is a same-level source, and it carries
    // no light of its own — the floor-1 lamp must not leak into this mover's mask even though
    // the cell coordinates coincide.
    let l2_mask = ecs.visible_cells(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        15.0,
    );
    assert!(
        !l2_mask.contains(&(0, 0)),
        "a floor-2 mover's mask must not admit a cell lit only by a floor-1 source, got {l2_mask:?}"
    );
    // The cached variant must agree exactly with the uncached one at both elevations.
    let l1_cached = ecs.visible_cells_cached(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    let l2_cached = ecs.visible_cells_cached(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        15.0,
    );
    assert_eq!(
        l1_cached, l1_mask,
        "cached floor-1 mask must equal the uncached one"
    );
    assert_eq!(
        l2_cached, l2_mask,
        "cached floor-2 mask must equal the uncached one"
    );
}

// -----------------------------------------------------------------------
// Region ambient-light overrides (`behavior: "ambient_light"` + `ambient_override`)
// -----------------------------------------------------------------------

/// A global-illumination scene fixture: one player-owned token at (50, 50) plus `extra` docs,
/// with world-settings setting `lightingEnabled` + `lightMode: "globalIllumination"` (the
/// `all_bright` arm). Cell size 100, default bounds.
fn global_illumination_scene(extra: Vec<Document>) -> (SceneEcs, Uuid, Uuid) {
    let user = crate::test_ids::test_uuid(7);
    let scene_id = crate::test_ids::test_uuid(10);
    let mut tok = entity_doc_eng(
        11,
        10,
        "token",
        json!({ "x": 50, "y": 50, "w": 100.0, "h": 100.0, "rotation": 0.0 }),
    );
    tok.owner = Some(user);
    let mut docs = vec![doc(10, None, "scene"), tok];
    docs.extend(extra);
    let mut ecs = SceneEcs::from_documents(docs, 0);
    ecs.set_world_settings_for_test(json!({
        "scene": { "lightingEnabled": true, "lightMode": "globalIllumination" }
    }));
    (ecs, user, scene_id)
}

#[test]
fn ambient_region_override_applies_under_global_illumination() {
    // THE design-point pin: the override applies even under `LightMode::GlobalIllumination` —
    // the `all_bright` short-circuit skips gathering placed lights and light walls, never the
    // per-cell ambient adjustment.
    let (ecs, _user, scene) = global_illumination_scene(vec![ambient_region_doc(
        20,
        10,
        "override",
        0.2,
        (0.0, 0.0, 200.0, 200.0),
    )]);
    let settings = ecs.resolve_scene(scene);
    assert!(settings.all_bright(), "the fixture is the all-bright arm");
    let li = ecs.lighting_inputs(scene, "", &settings, 100.0);
    assert_eq!(
        li.cell_light((50.0, 50.0), &settings, 100.0, &[]).level,
        0.2,
        "the override replaces the flat all-bright baseline inside the region"
    );

    // A Darken region darkens the flat baseline by its delta, never below 0.
    let (ecs, _user, scene) = global_illumination_scene(vec![ambient_region_doc(
        20,
        10,
        "darken",
        0.3,
        (0.0, 0.0, 200.0, 200.0),
    )]);
    let settings = ecs.resolve_scene(scene);
    let li = ecs.lighting_inputs(scene, "", &settings, 100.0);
    assert_eq!(
        li.cell_light((50.0, 50.0), &settings, 100.0, &[]).level,
        0.7,
        "a darken subtracts from the all-bright baseline"
    );
}

#[test]
fn ambient_region_override_does_not_disable_all_bright_elsewhere_in_the_scene() {
    // The exception is surgical: a cell OUTSIDE the region still reads the flat all-bright
    // maximum, and a scene with no ambient-light region at all is byte-identical (the
    // fast path is structural — an empty adjustment map).
    let (ecs, _user, scene) = global_illumination_scene(vec![ambient_region_doc(
        20,
        10,
        "override",
        0.2,
        (0.0, 0.0, 200.0, 200.0),
    )]);
    let settings = ecs.resolve_scene(scene);
    let li = ecs.lighting_inputs(scene, "", &settings, 100.0);
    assert_eq!(
        li.cell_light((550.0, 550.0), &settings, 100.0, &[]).level,
        1.0,
        "a cell outside the region keeps the flat all-bright maximum"
    );
    assert_eq!(
        li.cell_light((50.0, 50.0), &settings, 100.0, &[]).level,
        0.2,
        "the covered cell is overridden"
    );

    let (ecs, _user, scene) = global_illumination_scene(vec![]);
    let settings = ecs.resolve_scene(scene);
    let li = ecs.lighting_inputs(scene, "", &settings, 100.0);
    assert!(
        li.ambient.is_empty(),
        "no ambient-light region: the cell_light fast path stays structural"
    );
    assert_eq!(
        li.cell_light((50.0, 50.0), &settings, 100.0, &[]).level,
        1.0,
        "the untouched scene reads the flat maximum exactly as before"
    );
}

#[test]
fn a_gm_only_ambient_region_still_darkens_a_non_gms_movement_gate() {
    // Secrecy pin: the override VALUE reads the AUTHORITATIVE field (a hidden darkness region
    // still darkens), while the region's GEOMETRY follows the ordinary per-requester rule (a
    // non-GM's own region field omits it entirely).
    use crate::data::document::Visibility;
    let mut region = ambient_region_doc(20, 10, "override", 0.0, (200.0, 200.0, 400.0, 400.0));
    region
        .permissions
        .property_overrides
        .insert("/engine".into(), Visibility::GmOnly);
    let (ecs, user, scene) = global_illumination_scene(vec![region]);

    let player_field = ecs
        .region_field(scene, Some(user), elevation::GROUND, None)
        .expect("scene exists");
    assert_eq!(
        player_field.ambient_at((2, 2)),
        None,
        "a non-GM's per-requester field omits the secret region's geometry"
    );
    let authoritative = ecs
        .region_field(scene, None, elevation::GROUND, None)
        .expect("scene exists");
    assert_eq!(
        authoritative.ambient_at((2, 2)),
        Some(regions::AmbientAdjustment::Override(0.0)),
        "the authoritative field carries the secret region's value"
    );

    let mask = ecs.visible_cells(
        user,
        WorldRole::Player,
        &no_world_grants(),
        scene,
        false,
        0.0,
    );
    assert!(
        mask.contains(&(0, 0)),
        "unaffected cells stay visible under global illumination, got {mask:?}"
    );
    assert!(
        !mask.contains(&(2, 2)),
        "the hidden override-0 region drops its cells from the non-GM's mask, got {mask:?}"
    );
}

#[test]
fn lighting_inputs_cache_invalidates_when_an_ambient_region_is_added_or_edited() {
    // The fingerprint pin: `LightingInputsSnapshot::ambient` must make an ambient-region
    // add/edit miss the cache — without it the computed field is served stale.
    let (mut ecs, _user, scene) = scene_with_lit_player_token();
    let settings = ecs.resolve_scene(scene);
    assert!(
        !settings.all_bright(),
        "the fixture is the composed field, not the short-circuit"
    );
    let before = ecs.lighting_inputs(scene, "", &settings, 100.0);
    assert_eq!(ecs.lighting_inputs_recompute_count(), 1, "cold: one build");
    // The light sits at (50, 50): the composed field there is bright before the region exists.
    assert!(
        before.cell_light((50.0, 50.0), &settings, 100.0, &[]).level > 0.0,
        "the lit fixture cell starts bright"
    );
    ecs.lighting_inputs(scene, "", &settings, 100.0);
    assert_eq!(
        ecs.lighting_inputs_recompute_count(),
        1,
        "an unchanged snapshot is served from the cache"
    );

    ecs.apply_op(&Operation::Create {
        doc: ambient_region_doc(20, 10, "override", 0.0, (0.0, 0.0, 100.0, 100.0)),
    });
    let after = ecs.lighting_inputs(scene, "", &settings, 100.0);
    assert_eq!(
        ecs.lighting_inputs_recompute_count(),
        2,
        "adding an ambient region must miss the cache"
    );
    assert_eq!(
        after.cell_light((50.0, 50.0), &settings, 100.0, &[]).level,
        0.0,
        "the recomputed field carries the override"
    );

    ecs.apply_op(&Operation::Update {
        doc_id: crate::test_ids::test_uuid(20),
        changes: vec![fc("/engine/ambient_override/level", json!(0.6))],
    });
    let edited = ecs.lighting_inputs(scene, "", &settings, 100.0);
    assert_eq!(
        ecs.lighting_inputs_recompute_count(),
        3,
        "editing an ambient region's level must miss the cache"
    );
    assert_eq!(
        edited.cell_light((50.0, 50.0), &settings, 100.0, &[]).level,
        0.6,
        "the recomputed field carries the edited level"
    );
}

#[test]
fn visible_cells_cache_invalidates_when_an_ambient_region_is_added() {
    // The movement-gate mask cache fingerprints the same ambient layer (the mask reads it
    // through `cell_light`), so a region add must miss it too — otherwise a stale, wider mask
    // is served until some unrelated input changes.
    let (mut ecs, user, scene) = scene_with_lit_player_token();
    let read = |ecs: &SceneEcs| {
        ecs.visible_cells_cached(
            user,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            false,
            0.0,
        )
    };
    let before = read(&ecs);
    assert_eq!(ecs.visible_cells_recompute_count(), 1, "cold cache");
    let again = read(&ecs);
    assert_eq!(before, again);
    assert_eq!(
        ecs.visible_cells_recompute_count(),
        1,
        "an unchanged snapshot is served from the cache"
    );
    assert!(
        before.contains(&(0, 0)),
        "the token's own lit cell starts visible"
    );

    ecs.apply_op(&Operation::Create {
        doc: ambient_region_doc(20, 10, "override", 0.0, (0.0, 0.0, 100.0, 100.0)),
    });
    let after = read(&ecs);
    assert_eq!(
        ecs.visible_cells_recompute_count(),
        2,
        "adding an ambient region must miss the movement-gate cache"
    );
    assert!(
        !after.contains(&(0, 0)),
        "the override-0 region's cell drops out of the recomputed mask"
    );
    // The recomputed mask must equal the uncached primitive's answer for the same inputs —
    // the cached path can never diverge from `visible_cells`.
    assert_eq!(
        after,
        ecs.visible_cells(
            user,
            WorldRole::Player,
            &no_world_grants(),
            scene,
            false,
            0.0
        ),
        "cached and uncached masks agree after the region add"
    );
}

#[test]
fn ambient_fingerprint_ignores_non_ambient_regions_and_tracks_ambient_ones() {
    // The lighting caches fingerprint `SceneEcs::ambient_light_map`, which reads only
    // `ambient_light` regions. A terrain, impassable or arrest region contributes no ambient
    // cell, so adding or editing one must hit the cache; an ambient region must miss it. Fails if
    // the map (or the snapshot beside it) starts carrying a non-ambient region again.
    let (mut ecs, _user, scene) = scene_with_lit_player_token();
    let settings = ecs.resolve_scene(scene);
    ecs.lighting_inputs(scene, "", &settings, 100.0);
    assert_eq!(ecs.lighting_inputs_recompute_count(), 1, "cold: one build");

    for (id, behavior) in [(21, "terrain"), (22, "impassable"), (23, "arrest")] {
        ecs.apply_op(&Operation::Create {
            doc: region_doc(id, 10, behavior, 3.0, (0.0, 0.0, 300.0, 300.0)),
        });
        assert!(
            ecs.ambient_light_map(scene, &[], "").is_empty(),
            "a {behavior} region adds no ambient cell"
        );
        ecs.lighting_inputs(scene, "", &settings, 100.0);
        assert_eq!(
            ecs.lighting_inputs_recompute_count(),
            1,
            "adding a {behavior} region must not miss the lighting cache"
        );
    }
    ecs.apply_op(&Operation::Update {
        doc_id: crate::test_ids::test_uuid(21),
        changes: vec![fc("/engine/cost", json!(5.0))],
    });
    ecs.lighting_inputs(scene, "", &settings, 100.0);
    assert_eq!(
        ecs.lighting_inputs_recompute_count(),
        1,
        "editing a non-ambient region must not miss the lighting cache"
    );

    ecs.apply_op(&Operation::Create {
        doc: ambient_region_doc(20, 10, "override", 0.0, (0.0, 0.0, 100.0, 100.0)),
    });
    assert!(
        !ecs.ambient_light_map(scene, &[], "").is_empty(),
        "the ambient region is read"
    );
    ecs.lighting_inputs(scene, "", &settings, 100.0);
    assert_eq!(
        ecs.lighting_inputs_recompute_count(),
        2,
        "adding an ambient region must miss the lighting cache"
    );
}
