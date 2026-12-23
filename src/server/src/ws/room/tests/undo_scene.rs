//! `Room::put_back` of a door, a placed effect and a chosen portal, each under its own rule.

use std::sync::Arc;

use serde_json::json;

use super::door_toggle::{place_door_wall, stored_door, toggle_req, NEAR_SEG};
use super::portal_choice::{choice_triggers, offers, place_named_scene};
use super::region_triggers::{committed_events, place_region};
use super::undo_moves::{ask, ask_with, back, change_of, drag, place, set};
use super::*;
use crate::data::document::DocRole;
use crate::data::engine::DoorState;
use crate::modules::{ModuleScanCache, WorldModuleEntry};
use crate::ws::protocol::{ChangeRef, UndoWarningKind};
use crate::ws::room::undo::{ModuleSource, UndoRefusal};

/// Opens the door as `who`. Returns the change.
async fn open(h: &MovementHandle, who: &PermissionContext, wall: Uuid) -> ChangeRef {
    let request_id = Uuid::new_v4();
    let request = crate::ws::room::ToggleDoorInputs {
        request_id,
        ..toggle_req(h, wall, DoorState::Open)
    };
    h.room.toggle_door(&h.repo, who, request).await.unwrap();
    change_of(h, request_id).await
}

#[tokio::test]
async fn a_door_goes_back_under_the_rule_for_doors() {
    let far = (2050.0, 2050.0);
    let h = movement_scene("visible", true).await;
    let wall = place_door_wall(&h, 0xD201, NEAR_SEG, Some("closed"), false).await;
    let opened = open(&h, &h.player, wall).await;
    let closed = back(&h, &h.player, opened).await;
    assert_eq!(stored_door(&h, wall).await.as_deref(), Some("closed"));
    let opened = back(&h, &h.player, closed).await;
    assert_eq!(stored_door(&h, wall).await.as_deref(), Some("open"));

    drag(&h, far).await;
    let refused = ask(&h, &h.player, opened).await.unwrap_err();
    assert!(matches!(refused, UndoRefusal::Forbidden(_)), "{refused:?}");
    assert_eq!(stored_door(&h, wall).await.as_deref(), Some("open"));

    drag(&h, h.start).await;
    set(&h, &h.gm, wall, &[("/engine/door", json!("locked"))]).await;
    let refused = ask(&h, &h.player, opened).await.unwrap_err();
    assert!(matches!(refused, UndoRefusal::Forbidden(_)), "{refused:?}");
    assert_eq!(stored_door(&h, wall).await.as_deref(), Some("locked"));

    let h = movement_scene("visible", true).await;
    let wall = place_door_wall(&h, 0xD201, NEAR_SEG, Some("closed"), false).await;
    let opened = open(&h, &h.gm, wall).await;
    drag(&h, far).await;
    back(&h, &h.gm, opened).await;
    assert_eq!(stored_door(&h, wall).await.as_deref(), Some("closed"));
}

#[tokio::test]
async fn a_placed_effect_is_taken_back_and_placed_again() {
    let h = movement_scene("unrestricted", false).await;
    let readable = [("/permissions/default", json!(DocRole::Observer))];
    set(&h, &h.gm, h.scene_id, &readable).await;
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("spells")).unwrap();
    let manifest = json!({
        "id": "spells", "version": "1.0.0",
        "engines": { "shadowcat": format!("^{}", env!("CARGO_PKG_VERSION")) },
        "placements": [{ "id": "zone", "who": "player", "shapes": ["circle"], "maxExtent": 10.0,
            "triggers": [{ "on": "enter",
                "effect": { "type": "condition_add", "condition": "burning" } }] }],
    });
    let path = dir.path().join("spells").join("module.json");
    std::fs::write(path, manifest.to_string()).unwrap();
    let on = WorldModuleEntry {
        id: "spells".into(),
        validators_enabled: false,
    };
    let world = h.world_id;
    h.repo
        .set_world_enabled_modules(world, &[on])
        .await
        .unwrap();
    let cache = Arc::new(ModuleScanCache::new());
    let modules = ModuleSource {
        dir: dir.path(),
        cache: &cache,
    };
    let regions = || async {
        let docs = h.repo.query_children(h.scene_id).await.unwrap();
        let found = docs.into_iter().filter(|doc| doc.doc_type == "region");
        found.map(|doc| doc.id).collect::<Vec<_>>()
    };
    let request_id = Uuid::new_v4();
    let request = crate::ws::room::PlaceEffectInputs {
        request_id,
        module: "spells".into(),
        placement: "zone".into(),
        scene_id: h.scene_id,
        shape: crate::data::engine::RegionShape {
            kind: "circle".into(),
            points: vec![0.0, 0.0, 3.0],
        },
        caster: None,
        ts: 1,
    };
    h.room
        .place_effect(&h.repo, &h.player, dir.path(), &cache, request)
        .await
        .unwrap();
    let placed = regions().await;
    assert_eq!(placed.len(), 1);

    let mut next = change_of(&h, request_id).await;
    for expected in [&[][..], &placed[..], &[][..]] {
        let done = ask_with(&h, &h.player, modules, next).await.unwrap();
        next = done.now.unwrap();
        assert_eq!(regions().await, expected);
    }
    h.repo.set_world_enabled_modules(world, &[]).await.unwrap();
    let refused = ask_with(&h, &h.player, modules, next).await.unwrap_err();
    assert!(matches!(refused, UndoRefusal::Forbidden(_)), "{refused:?}");
    assert!(regions().await.is_empty());

    let on = WorldModuleEntry {
        id: "spells".into(),
        validators_enabled: false,
    };
    h.repo
        .set_world_enabled_modules(world, &[on])
        .await
        .unwrap();
    let again = ask_with(&h, &h.player, modules, next).await.unwrap();
    set(&h, &h.gm, placed[0], &[("/name", json!("Fire"))]).await;
    let done = ask_with(&h, &h.player, modules, again.now.unwrap())
        .await
        .unwrap();
    let notes: Vec<_> = done.notes.iter().map(|n| (n.kind, n.document)).collect();
    assert_eq!(notes, [(UndoWarningKind::Kept, placed[0])]);
    assert_eq!(regions().await, placed);
}

#[tokio::test]
async fn a_chosen_portal_is_taken_back() {
    for choice in [Some(0), None] {
        let h = movement_scene("unrestricted", false).await;
        let cellar = place_named_scene(&h, 0x8B0, "Cellar").await;
        let options = json!([{ "label": "Down",
            "target": { "scene": cellar, "x": 450.0, "y": 650.0 } }]);
        place_region(&h, 0x8B1, (1, 0), "terrain", choice_triggers(options)).await;
        let (mut rx, _) = h.room.subscribe();
        let path = vec![h.start, h.adj];
        super::region_triggers::move_token(&h, path).await;
        let offer = offers(&mut rx).remove(0).offer_id;
        let before = committed_events(&h).await.len();
        let request = Uuid::new_v4();
        h.room
            .handle_choose_portal(&h.repo, &h.player, offer, choice, now_millis(), request)
            .await
            .unwrap();
        if choice.is_none() {
            assert_eq!(committed_events(&h).await.len(), before);
            continue;
        }
        assert_eq!(place(&h).await, (Some(cellar), (450.0, 650.0)));
        let undone = back(&h, &h.player, change_of(&h, request).await).await;
        assert_eq!(place(&h).await, (Some(h.scene_id), h.adj));
        assert!(offers(&mut rx).is_empty(), "no new offer comes");
        back(&h, &h.player, undone).await;
        assert_eq!(place(&h).await, (Some(cellar), (450.0, 650.0)));
    }
}
