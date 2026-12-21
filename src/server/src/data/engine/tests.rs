use super::*;
use serde_json::json;
use std::collections::BTreeMap;

// --- (a) minimal valid bodies deserialize for every doc_type ---

#[test]
fn token_minimal_body_is_valid() {
    let v = json!({ "x": 1.0, "y": 2.0, "w": 100.0, "h": 100.0, "rotation": 0.0 });
    assert!(validate_engine("token", Some(&v)).is_ok());
}

#[test]
fn scene_minimal_body_is_valid() {
    let v = json!({ "grid": { "kind": "square", "size": 100.0 }, "background": null });
    assert!(validate_engine("scene", Some(&v)).is_ok());
}

#[test]
fn wall_minimal_body_is_valid() {
    let v = json!({ "seg": { "x1": 0.0, "y1": 0.0, "x2": 1.0, "y2": 1.0 } });
    assert!(validate_engine("wall", Some(&v)).is_ok());
}

#[test]
fn region_minimal_body_is_valid() {
    let v = json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
        "behavior": "terrain", "cost": 1.0, "enabled": true
    });
    assert!(validate_engine("region", Some(&v)).is_ok());
}

#[test]
fn light_minimal_body_is_valid() {
    let v = json!({
        "x": 0.0, "y": 0.0, "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 5.0, "dimRadius": 10.0, "enabled": true }
    });
    assert!(validate_engine("light", Some(&v)).is_ok());
}

#[test]
fn drawing_minimal_body_is_valid() {
    let v = json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
        "stroke": null, "fill": null
    });
    assert!(validate_engine("drawing", Some(&v)).is_ok());
}

#[test]
fn template_minimal_body_is_valid() {
    let v = json!({
        "shape": { "kind": "cone", "x": 0.0, "y": 0.0, "size": 5.0, "direction": 0.0 },
        "color": "#ff0000"
    });
    assert!(validate_engine("template", Some(&v)).is_ok());
}

#[test]
fn actor_minimal_body_is_valid() {
    let v = json!({
        "displayName": "Goblin", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "faction": null, "conditions": [], "prototype": true
    });
    assert!(validate_engine("actor", Some(&v)).is_ok());
}

#[test]
fn actor_with_emissions_is_valid() {
    let v = json!({
        "displayName": "Goblin", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "faction": null, "conditions": [], "prototype": true,
        "aura": { "color": "#ffcc66", "opacity": 0.4, "radius": 2.0, "enabled": true },
        "sound": { "asset": "44444444-4444-4444-4444-444444444444", "radius": 5.0, "volume": 0.8, "loop": true, "enabled": true },
        "vfx": { "asset": "55555555-5555-5555-5555-555555555555", "anchor": "above", "loop": false, "enabled": true }
    });
    assert!(validate_engine("actor", Some(&v)).is_ok());
}

#[test]
fn actor_with_malformed_emission_is_rejected() {
    let base = json!({
        "displayName": "Goblin", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "faction": null, "conditions": [], "prototype": true
    });
    let mut bad_color = base.clone();
    bad_color["aura"] =
        json!({ "color": "orange", "opacity": 0.4, "radius": 2.0, "enabled": true });
    assert!(validate_engine("actor", Some(&bad_color)).is_err());
    let mut bad_radius = base.clone();
    bad_radius["sound"] = json!({ "asset": "44444444-4444-4444-4444-444444444444", "radius": -1.0, "volume": 0.8, "loop": true, "enabled": true });
    assert!(validate_engine("actor", Some(&bad_radius)).is_err());
    let mut bad_asset = base.clone();
    bad_asset["vfx"] = json!({ "asset": "", "anchor": "token", "loop": true, "enabled": true });
    assert!(validate_engine("actor", Some(&bad_asset)).is_err());
}

#[test]
fn token_with_malformed_override_emission_is_rejected() {
    let mut v = json!({ "x": 0.0, "y": 0.0, "w": 100.0, "h": 100.0, "rotation": 0.0 });
    v["overrides"] = json!({
        "aura": { "color": "#ffcc66", "opacity": 0.4, "radius": 1.0e12, "enabled": true }
    });
    assert!(validate_engine("token", Some(&v)).is_err());
    v["overrides"] = json!({
        "aura": { "color": "#ffcc66", "opacity": 0.4, "radius": 2.0, "enabled": true }
    });
    assert!(validate_engine("token", Some(&v)).is_ok());
}

#[test]
fn message_minimal_body_is_valid() {
    let v = json!({
        "channel": "ic", "user_owner": "00000000-0000-0000-0000-000000000000",
        "kind": "normal", "content": []
    });
    assert!(validate_engine("message", Some(&v)).is_ok());
}

#[test]
fn world_settings_minimal_body_is_valid() {
    let v = serde_json::to_value(WorldSettingsEngine::default()).unwrap();
    assert!(validate_engine("world-settings", Some(&v)).is_ok());
}

#[test]
fn world_settings_partial_overlay_body_is_valid() {
    // The world layer is an optional overlay: a single authored leaf is a
    // complete, valid body — absent leaves fall through the resolution chain.
    let v = json!({ "scene": { "fog": false } });
    assert!(validate_engine("world-settings", Some(&v)).is_ok());
    // A body with every leaf present is valid too (full ⊃ optional).
    let full = json!({
        "scene": {
            "losRestriction": true, "fog": true, "lightingEnabled": true,
            "lightMode": "environmentLight",
            "environment": { "color": "#0a0e1a", "intensity": 0.0 },
            "observerVision": false, "movementRestriction": "visible",
            "movementModel": "grid-stepped", "partialCellLeniency": true
        },
        "pathfinding": { "diagonalRule": "chebyshev" },
        "animation": { "speedCellsPerSec": 6.0, "easing": "easeInOut" }
    });
    assert!(validate_engine("world-settings", Some(&full)).is_ok());
}

#[test]
fn vision_modes_minimal_body_is_valid() {
    let v = json!({ "modes": {} });
    assert!(validate_engine("vision-modes", Some(&v)).is_ok());
}

#[test]
fn light_gradation_minimal_body_is_valid() {
    let v = json!({ "bands": [] });
    assert!(validate_engine("light-gradation", Some(&v)).is_ok());
}

#[test]
fn chat_settings_minimal_body_is_valid() {
    assert!(validate_engine("chat-settings", Some(&json!({}))).is_ok());
}

#[test]
fn dice_settings_minimal_body_is_valid() {
    assert!(validate_engine("dice-settings", Some(&json!({}))).is_ok());
}

#[test]
fn channel_registry_minimal_body_is_valid() {
    // The smallest body `ChannelRegistryEngine::validate` admits: one channel.
    let v = json!({ "channels": { "general": { "name": "General" } } });
    assert!(validate_engine("channel-registry", Some(&v)).is_ok());
}

#[test]
fn channel_registry_rejects_an_empty_channels_map_but_the_seed_validates() {
    // An empty registry wedges all chat (message ingest validates
    // `MessageEngine.channel` against membership), so it is refused.
    assert!(validate_engine("channel-registry", Some(&json!({ "channels": {} }))).is_err());
    assert!(crate::data::engine::ChannelRegistryEngine::seed()
        .validate()
        .is_ok());
}

#[test]
fn channel_registry_rejects_an_empty_name_and_an_overlong_key() {
    let empty_name = json!({ "channels": { "general": { "name": "  " } } });
    assert!(validate_engine("channel-registry", Some(&empty_name)).is_err());
    // A key one past the cap could never be posted to (the ingest cap would
    // refuse the channel string first), so it is rejected here.
    let long_key: String = "x".repeat(crate::data::engine::MAX_CHANNEL_CHARS + 1);
    let overlong = json!({ "channels": { long_key: { "name": "X" } } });
    assert!(validate_engine("channel-registry", Some(&overlong)).is_err());
}

#[test]
fn faction_registry_minimal_body_is_valid() {
    assert!(validate_engine("faction-registry", Some(&json!({ "factions": {} }))).is_ok());
}

#[test]
fn condition_registry_minimal_body_is_valid() {
    assert!(validate_engine("condition-registry", Some(&json!({ "conditions": {} }))).is_ok());
}

// --- (b) unknown fields rejected (struct-level; skip tagged-enum-only bodies) ---

#[test]
fn token_unknown_field_is_rejected() {
    let v = json!({ "x": 1.0, "y": 2.0, "w": 1.0, "h": 1.0, "rotation": 0.0, "bogus": 1 });
    assert!(validate_engine("token", Some(&v)).is_err());
}

#[test]
fn scene_unknown_field_is_rejected() {
    let v = json!({ "grid": { "kind": "square", "size": 100.0 }, "background": null, "bogus": 1 });
    assert!(validate_engine("scene", Some(&v)).is_err());
}

#[test]
fn wall_unknown_field_is_rejected() {
    let v = json!({ "seg": { "x1": 0.0, "y1": 0.0, "x2": 1.0, "y2": 1.0 }, "bogus": 1 });
    assert!(validate_engine("wall", Some(&v)).is_err());
}

#[test]
fn wall_elevation_absent_defaults_to_none() {
    // No `elevation` key: the wall occludes every elevation (see `WallEngine::elevation`).
    let v = json!({ "seg": { "x1": 0.0, "y1": 0.0, "x2": 1.0, "y2": 1.0 } });
    let w: WallEngine = serde_json::from_value(v).unwrap();
    assert_eq!(w.elevation, None);
}

#[test]
fn wall_elevation_partial_band_parses_with_open_end() {
    // An absent end is unbounded: `{"bottom": 2}` occludes elevation >= 2 only.
    let v = json!({
        "seg": { "x1": 0.0, "y1": 0.0, "x2": 1.0, "y2": 1.0 },
        "elevation": { "bottom": 2.0 }
    });
    let w: WallEngine = serde_json::from_value(v).unwrap();
    assert_eq!(
        w.elevation,
        Some(ElevationBand {
            bottom: Some(2.0),
            top: None
        })
    );
}

#[test]
fn wall_elevation_unknown_field_is_rejected() {
    let v = json!({
        "seg": { "x1": 0.0, "y1": 0.0, "x2": 1.0, "y2": 1.0 },
        "elevation": { "bottom": 2.0, "bogus": 1 }
    });
    assert!(serde_json::from_value::<WallEngine>(v).is_err());
}

#[test]
fn token_and_light_elevation_absent_default_to_none() {
    // No `elevation` key reads as grounded (None = 0) on both carriers.
    let t: TokenEngine = serde_json::from_value(json!({
        "x": 1.0, "y": 2.0, "w": 100.0, "h": 100.0, "rotation": 0.0
    }))
    .unwrap();
    assert_eq!(t.elevation, None);
    let l: LightEngine = serde_json::from_value(json!({
        "x": 0.0, "y": 0.0,
        "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 5.0, "dimRadius": 10.0, "enabled": true }
    }))
    .unwrap();
    assert_eq!(l.elevation, None);
}

#[test]
fn region_unknown_field_is_rejected() {
    // A structurally-valid shape, so the ONLY defect is the smuggled top-level key —
    // the rejection must key on the unknown field, not the shape.
    let v = json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
        "behavior": "terrain", "cost": 1.0, "enabled": true, "bogus": 1
    });
    assert!(validate_engine("region", Some(&v)).is_err());
}

#[test]
fn region_legacy_shape_unknown_key_is_rejected() {
    // The same unknown-key discipline INSIDE the legacy singular `shape` object: a key
    // `RegionShape` does not declare must reject at ingress, not deserialize-and-strip.
    let v = region_engine_json(json!({
        "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0], "bogus": 1
    }));
    assert!(validate_engine("region", Some(&v)).is_err());
}

#[test]
fn region_compound_part_unknown_key_is_rejected() {
    // A misspelled `hole` key is authored-intent-destroying if silently ignored (the part
    // would read as additive): an unknown key inside a compound part must reject at
    // ingress, never deserialize to `hole: false` by default.
    let v = region_engine_json(json!([
        { "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] }, "hloe": true }
    ]));
    assert!(validate_engine("region", Some(&v)).is_err());
    // Positive control: the correctly-spelled part list is admitted.
    let ok = region_engine_json(json!([
        { "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] }, "hole": true }
    ]));
    assert!(validate_engine("region", Some(&ok)).is_ok());
}

#[test]
fn light_unknown_field_is_rejected() {
    let v = json!({
        "x": 0.0, "y": 0.0, "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 5.0, "dimRadius": 10.0, "enabled": true }, "bogus": 1
    });
    assert!(validate_engine("light", Some(&v)).is_err());
}

#[test]
fn drawing_unknown_field_is_rejected() {
    let v = json!({
        "shape": { "kind": "rect", "points": [] }, "stroke": null, "fill": null, "bogus": 1
    });
    assert!(validate_engine("drawing", Some(&v)).is_err());
}

#[test]
fn template_unknown_field_is_rejected() {
    let v = json!({
        "shape": { "kind": "cone", "x": 0.0, "y": 0.0, "size": 5.0, "direction": 0.0 },
        "color": "#ff0000", "bogus": 1
    });
    assert!(validate_engine("template", Some(&v)).is_err());
}

#[test]
fn actor_unknown_field_is_rejected() {
    let v = json!({
        "displayName": "Goblin", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "faction": null, "conditions": [], "prototype": true, "bogus": 1
    });
    assert!(validate_engine("actor", Some(&v)).is_err());
}

#[test]
fn actor_missing_display_name_is_rejected() {
    let v = json!({
        "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "faction": null, "conditions": [], "prototype": true
    });
    assert!(validate_engine("actor", Some(&v)).is_err());
}

#[test]
fn actor_missing_conditions_is_rejected() {
    let v = json!({
        "displayName": "Goblin", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "faction": null, "prototype": true
    });
    assert!(validate_engine("actor", Some(&v)).is_err());
}

#[test]
fn actor_missing_faction_key_accepted_as_none() {
    // INVARIANT: `Option<T>` accepts an absent key as `None` regardless
    // of `#[serde(default)]` — pins the true ingress contract on
    // `ActorEngine.faction` (see its doc comment).
    let v = json!({
        "displayName": "Goblin", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "conditions": [], "prototype": true
    });
    assert!(validate_engine("actor", Some(&v)).is_ok());
    let engine: ActorEngine = serde_json::from_value(v).unwrap();
    assert_eq!(engine.faction, None);
}

#[test]
fn actor_movement_absent_defaults_to_empty_and_round_trips() {
    // `movement` is `#[serde(default)]`: a body written before the key existed still decodes.
    let absent = json!({
        "displayName": "Goblin", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "faction": null, "conditions": [], "prototype": true
    });
    let engine: ActorEngine = serde_json::from_value(absent).unwrap();
    assert_eq!(engine.movement, Vec::<String>::new());

    // Tags (reserved and unknown alike) are carried verbatim as inert vocabulary.
    let tagged = json!({
        "displayName": "Wraith", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "faction": null, "conditions": [], "prototype": true,
        "movement": ["incorporeal", "ethereal-step"]
    });
    assert!(validate_engine("actor", Some(&tagged)).is_ok());
    let engine: ActorEngine = serde_json::from_value(tagged).unwrap();
    assert_eq!(engine.movement, vec!["incorporeal", "ethereal-step"]);
    // A non-string tag is malformed input — fail closed at ingress.
    let garbled = json!({
        "displayName": "Wraith", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "faction": null, "conditions": [], "prototype": true,
        "movement": [7]
    });
    assert!(validate_engine("actor", Some(&garbled)).is_err());
}

#[test]
fn token_overrides_movement_absent_is_none_present_replaces() {
    // Absent key ⇒ `None` (inherit the actor's resolved set); a present array — even an
    // EMPTY one — is `Some`, i.e. a wholesale replacement that strips every inherited tag.
    let plain: TokenEngine = serde_json::from_value(json!({
        "x": 0.0, "y": 0.0, "w": 100.0, "h": 100.0, "rotation": 0.0
    }))
    .unwrap();
    assert_eq!(plain.overrides, None);

    let replaced: TokenEngine = serde_json::from_value(json!({
        "x": 0.0, "y": 0.0, "w": 100.0, "h": 100.0, "rotation": 0.0,
        "overrides": { "movement": ["flying"] }
    }))
    .unwrap();
    assert_eq!(
        replaced.overrides.and_then(|o| o.movement),
        Some(vec!["flying".to_string()])
    );
}

#[test]
fn faction_movement_absent_defaults_to_empty() {
    // A faction body written before `movement` existed still decodes; the seed
    // factions carry no tags.
    let f: Faction = serde_json::from_value(json!({
        "name": "Skyborn", "color": "#8888cc", "stance": "neutral"
    }))
    .unwrap();
    assert_eq!(f.movement, Vec::<String>::new());
    assert!(FactionRegistryEngine::seed()
        .factions
        .values()
        .all(|f| f.movement.is_empty()));
}

#[test]
fn world_settings_unknown_field_is_rejected() {
    let mut v = serde_json::to_value(WorldSettingsEngine::default()).unwrap();
    v.as_object_mut().unwrap().insert("bogus".into(), json!(1));
    assert!(validate_engine("world-settings", Some(&v)).is_err());
}

#[test]
fn vision_modes_unknown_field_is_rejected() {
    assert!(validate_engine("vision-modes", Some(&json!({ "modes": {}, "bogus": 1 }))).is_err());
}

#[test]
fn light_gradation_unknown_field_is_rejected() {
    assert!(validate_engine("light-gradation", Some(&json!({ "bands": [], "bogus": 1 }))).is_err());
}

#[test]
fn chat_settings_unknown_field_is_rejected() {
    assert!(validate_engine("chat-settings", Some(&json!({ "bogus": 1 }))).is_err());
}

#[test]
fn dice_settings_unknown_field_is_rejected() {
    assert!(validate_engine("dice-settings", Some(&json!({ "bogus": 1 }))).is_err());
}

#[test]
fn channel_registry_unknown_field_is_rejected() {
    assert!(validate_engine(
        "channel-registry",
        Some(&json!({ "channels": {}, "bogus": 1 }))
    )
    .is_err());
}

#[test]
fn faction_registry_unknown_field_is_rejected() {
    assert!(validate_engine(
        "faction-registry",
        Some(&json!({ "factions": {}, "bogus": 1 }))
    )
    .is_err());
}

#[test]
fn condition_registry_unknown_field_is_rejected() {
    assert!(validate_engine(
        "condition-registry",
        Some(&json!({ "conditions": {}, "bogus": 1 }))
    )
    .is_err());
}

#[test]
fn message_unknown_field_is_rejected() {
    assert!(validate_engine(
        "message",
        Some(&json!({
            "channel": "ic", "user_owner": "00000000-0000-0000-0000-000000000000",
            "kind": "normal", "content": [], "bogus": 1
        }))
    )
    .is_err());
}

// --- (c) wrong-typed field rejected (all 23 registered doc_types) ---

#[test]
fn token_wrong_typed_field_is_rejected() {
    let v = json!({ "x": "12", "y": 2.0, "w": 1.0, "h": 1.0, "rotation": 0.0 });
    assert!(validate_engine("token", Some(&v)).is_err());
}

#[test]
fn scene_wrong_typed_grid_size_is_rejected() {
    let v = json!({ "grid": { "kind": "square", "size": "100" }, "background": null });
    assert!(validate_engine("scene", Some(&v)).is_err());
}

#[test]
fn wall_wrong_typed_field_is_rejected() {
    let v = json!({ "seg": { "x1": "0", "y1": 0.0, "x2": 1.0, "y2": 1.0 } });
    assert!(validate_engine("wall", Some(&v)).is_err());
}

#[test]
fn region_wrong_typed_field_is_rejected() {
    let v = json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
        "behavior": "terrain", "cost": "1.0", "enabled": true
    });
    assert!(validate_engine("region", Some(&v)).is_err());
}

#[test]
fn light_wrong_typed_intensity_is_rejected() {
    let v = json!({
        "x": 0.0, "y": 0.0, "emission": { "color": "#ffffff", "intensity": "1", "brightRadius": 5.0, "dimRadius": 10.0, "enabled": true }
    });
    assert!(validate_engine("light", Some(&v)).is_err());
}

#[test]
fn light_emission_radii_are_finite_non_negative_and_capped_at_every_carrier() {
    // The ONE emission payload is validated wherever it enters: a standalone light, an actor's
    // carried emission, and a token override — radii in cells, bounded by the shared cell cap
    // `MAX_FOOTPRINT_CELLS`; a negative radius is refused; the cap itself is admitted.
    let cap = crate::scene::pathfinding::MAX_FOOTPRINT_CELLS;
    let emission = |bright: f64, dim: f64| json!({ "color": "#ffffff", "intensity": 1.0, "brightRadius": bright, "dimRadius": dim, "enabled": true });
    let light = |e: serde_json::Value| json!({ "x": 0.0, "y": 0.0, "emission": e });
    let actor = |e: serde_json::Value| {
        json!({
            "displayName": "A", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
            "size": { "w": 1.0, "h": 1.0 }, "shape": "square", "conditions": [],
            "prototype": true, "light": e
        })
    };
    let token = |e: serde_json::Value| json!({ "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0, "rotation": 0.0, "overrides": { "light": e } });
    assert!(validate_engine("light", Some(&light(emission(cap / 2.0, cap)))).is_ok());
    assert!(validate_engine("light", Some(&light(emission(1.0, cap + 1.0)))).is_err());
    assert!(validate_engine("light", Some(&light(emission(-1.0, 2.0)))).is_err());
    assert!(validate_engine("actor", Some(&actor(emission(1.0, 2.0)))).is_ok());
    assert!(validate_engine("actor", Some(&actor(emission(1.0, cap + 1.0)))).is_err());
    assert!(validate_engine("actor", Some(&actor(emission(-1.0, 2.0)))).is_err());
    assert!(validate_engine("token", Some(&token(emission(1.0, 2.0)))).is_ok());
    assert!(validate_engine("token", Some(&token(emission(1.0, cap + 1.0)))).is_err());
    assert!(validate_engine("token", Some(&token(emission(-1.0, 2.0)))).is_err());
}

#[test]
fn light_position_and_elevation_must_be_finite() {
    // JSON cannot carry a non-finite number, so the finiteness guard is exercised through the
    // struct directly — the same path `normalize_engine`'s "light" arm runs.
    let ok = LightEngine {
        x: 0.0,
        y: 0.0,
        elevation: Some(1.0),
        emission: LightEmission {
            color: "#ffffff".into(),
            intensity: 1.0,
            bright_radius: 1.0,
            dim_radius: 2.0,
            falloff: None,
            enabled: true,
            active_below_env: None,
            angle: None,
            rotation: 0.0,
            follow_token_rotation: false,
        },
    };
    assert!(ok.validate().is_ok());
    let mut bad = ok.clone();
    bad.x = f64::NAN;
    assert!(bad.validate().is_err());
    let mut bad = ok.clone();
    bad.elevation = Some(f64::INFINITY);
    assert!(bad.validate().is_err());
    let mut bad = ok.clone();
    bad.emission.intensity = f64::NAN;
    assert!(bad.validate().is_err());
    let mut bad = ok;
    bad.emission.dim_radius = f64::INFINITY;
    assert!(bad.validate().is_err());
}

#[test]
fn light_emission_rejects_a_malformed_color() {
    let mut bad = LightEngine {
        x: 0.0,
        y: 0.0,
        elevation: None,
        emission: LightEmission {
            color: "not-a-color".into(),
            intensity: 1.0,
            bright_radius: 1.0,
            dim_radius: 2.0,
            falloff: None,
            enabled: true,
            active_below_env: None,
            angle: None,
            rotation: 0.0,
            follow_token_rotation: false,
        },
    };
    assert!(bad.validate().is_err());
    bad.emission.color = "#ffffff".into();
    assert!(bad.validate().is_ok());
}

/// A valid light body with the three new optional fields supplied, for the validate cases below.
fn light_body(extra: serde_json::Value) -> serde_json::Value {
    let mut emission = json!({
        "color": "#ffffff", "intensity": 1.0, "brightRadius": 5.0, "dimRadius": 10.0,
        "enabled": true
    });
    for (k, v) in extra.as_object().expect("extra is an object") {
        emission[k] = v.clone();
    }
    json!({ "x": 0.0, "y": 0.0, "emission": emission })
}

#[test]
fn light_emission_validate_rejects_out_of_range_active_below_env() {
    for ok in [0.0, 0.5, 1.0] {
        let v = light_body(json!({ "activeBelowEnv": ok }));
        assert!(validate_engine("light", Some(&v)).is_ok(), "{ok}");
    }
    for bad in [-0.01, 1.01] {
        let v = light_body(json!({ "activeBelowEnv": bad }));
        assert!(validate_engine("light", Some(&v)).is_err(), "{bad}");
    }
}

#[test]
fn light_emission_validate_rejects_zero_angle_and_angle_over_360() {
    for ok in [0.1, 90.0, 360.0] {
        let v = light_body(json!({ "angle": ok }));
        assert!(validate_engine("light", Some(&v)).is_ok(), "{ok}");
    }
    for bad in [0.0, -10.0, 360.5] {
        let v = light_body(json!({ "angle": bad }));
        assert!(validate_engine("light", Some(&v)).is_err(), "{bad}");
    }
}

#[test]
fn light_emission_validate_rejects_non_finite_rotation() {
    let ok = LightEmission {
        color: "#ffffff".into(),
        intensity: 1.0,
        bright_radius: 1.0,
        dim_radius: 2.0,
        falloff: None,
        enabled: true,
        active_below_env: None,
        angle: Some(90.0),
        rotation: -720.0,
        follow_token_rotation: false,
    };
    assert!(ok.validate().is_ok(), "any finite rotation is legal");
    let mut bad = ok.clone();
    bad.rotation = f64::NAN;
    assert!(bad.validate().is_err());
    let mut bad = ok;
    bad.active_below_env = Some(f64::NAN);
    assert!(bad.validate().is_err());
}

#[test]
fn light_emission_without_the_new_fields_deserializes_as_a_radial_always_on_light() {
    let v = light_body(json!({}));
    let l: LightEngine = serde_json::from_value(v).expect("old shape parses");
    assert_eq!(l.emission.active_below_env, None);
    assert_eq!(l.emission.angle, None);
    assert_eq!(l.emission.rotation, 0.0);
    assert!(!l.emission.follow_token_rotation);
}

#[test]
fn light_falloff_curve_is_a_closed_enum() {
    for curve in ["linear", "quadratic", "none"] {
        let v = json!({
            "x": 0.0, "y": 0.0,
            "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 5.0, "dimRadius": 10.0,
                "falloff": { "curve": curve }, "enabled": true }
        });
        assert!(validate_engine("light", Some(&v)).is_ok(), "curve {curve}");
    }
    let v = json!({
        "x": 0.0, "y": 0.0,
        "emission": { "color": "#ffffff", "intensity": 1.0, "brightRadius": 5.0, "dimRadius": 10.0,
            "falloff": { "curve": "cubic" }, "enabled": true }
    });
    assert!(validate_engine("light", Some(&v)).is_err());
}

#[test]
fn actor_and_token_override_carried_light_bodies_are_valid() {
    let emission = json!({
        "color": "#ffeeaa", "intensity": 0.8, "brightRadius": 2.0, "dimRadius": 6.0,
        "enabled": true
    });
    let actor = json!({
        "displayName": "Torchbearer", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "faction": null, "conditions": [], "prototype": true,
        "light": emission
    });
    assert!(validate_engine("actor", Some(&actor)).is_ok());
    let token = json!({
        "x": 0.0, "y": 0.0, "w": 100.0, "h": 100.0, "rotation": 0.0,
        "overrides": { "light": { "color": "#ffeeaa", "intensity": 0.0, "brightRadius": 0.0,
            "dimRadius": 0.0, "enabled": false } }
    });
    assert!(validate_engine("token", Some(&token)).is_ok());
}

#[test]
fn drawing_wrong_typed_field_is_rejected() {
    let v = json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
        "stroke": null, "fill": { "color": 1, "alpha": null }
    });
    assert!(validate_engine("drawing", Some(&v)).is_err());
}

#[test]
fn template_wrong_typed_field_is_rejected() {
    let v = json!({
        "shape": { "kind": "cone", "x": 0.0, "y": 0.0, "size": 5.0, "direction": 0.0 },
        "color": 1
    });
    assert!(validate_engine("template", Some(&v)).is_err());
}

#[test]
fn actor_wrong_typed_field_is_rejected() {
    let v = json!({
        "displayName": "Goblin", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "faction": null, "conditions": [], "prototype": "true"
    });
    assert!(validate_engine("actor", Some(&v)).is_err());
}

#[test]
fn message_wrong_typed_field_is_rejected() {
    let v = json!({
        "channel": 1, "user_owner": "00000000-0000-0000-0000-000000000000",
        "kind": "normal", "content": []
    });
    assert!(validate_engine("message", Some(&v)).is_err());
}

#[test]
fn world_settings_wrong_typed_field_is_rejected() {
    let mut v = serde_json::to_value(WorldSettingsEngine::default()).unwrap();
    v["animation"]["speedCellsPerSec"] = json!("6");
    assert!(validate_engine("world-settings", Some(&v)).is_err());
}

#[test]
fn vision_modes_wrong_typed_field_is_rejected() {
    let v = json!({
        "modes": {
            "darkvision": {
                "id": "darkvision", "name": "Darkvision",
                "illuminationFloor": "dark", "defaultRange": "60"
            }
        }
    });
    assert!(validate_engine("vision-modes", Some(&v)).is_err());
}

#[test]
fn light_gradation_wrong_typed_field_is_rejected() {
    let v = json!({ "bands": [{ "name": "dim", "minIllumination": "0.5" }] });
    assert!(validate_engine("light-gradation", Some(&v)).is_err());
}

#[test]
fn chat_settings_wrong_typed_field_is_rejected() {
    let v = json!({ "markdown": "true" });
    assert!(validate_engine("chat-settings", Some(&v)).is_err());
}

#[test]
fn dice_settings_wrong_typed_field_is_rejected() {
    let v = json!({ "mode": 1 });
    assert!(validate_engine("dice-settings", Some(&v)).is_err());
}

#[test]
fn channel_registry_wrong_typed_field_is_rejected() {
    let v = json!({ "channels": { "ic": { "name": 1 } } });
    assert!(validate_engine("channel-registry", Some(&v)).is_err());
}

#[test]
fn faction_registry_wrong_typed_field_is_rejected() {
    let v = json!({
        "factions": {
            "goblins": { "name": "Goblins", "color": "#fff", "stance": 1 }
        }
    });
    assert!(validate_engine("faction-registry", Some(&v)).is_err());
}

#[test]
fn condition_registry_wrong_typed_field_is_rejected() {
    let v = json!({ "conditions": { "prone": { "name": "Prone", "icon": 1 } } });
    assert!(validate_engine("condition-registry", Some(&v)).is_err());
}

// --- (d)/(e)/(f): registry membership + None handling ---

#[test]
fn non_engine_doc_type_with_engine_body_is_rejected() {
    assert!(validate_engine("item", Some(&json!({}))).is_err());
    assert!(validate_engine("custom-thing", Some(&json!({}))).is_err());
}

#[test]
fn non_engine_doc_type_without_engine_is_ok() {
    assert!(validate_engine("item", None).is_ok());
    assert!(validate_engine("custom-thing", None).is_ok());
}

#[test]
fn engine_doc_type_missing_engine_is_rejected() {
    assert!(validate_engine("token", None).is_err());
}

// --- token/actor visual union round-trips ---

#[test]
fn token_visual_image_round_trips() {
    let v: TokenVisual = serde_json::from_value(
        json!({ "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" }),
    )
    .unwrap();
    assert!(matches!(v, TokenVisual::Image { .. }));
    assert_eq!(serde_json::to_value(&v).unwrap()["kind"], "image");
}

#[test]
fn token_visual_animated_round_trips() {
    let src = json!({ "kind": "animated", "source": { "type": "frames", "frames": ["a"] }, "fps": 12.0, "loop": true });
    let v: TokenVisual = serde_json::from_value(src.clone()).unwrap();
    assert!(matches!(v, TokenVisual::Animated { .. }));
    assert_eq!(serde_json::to_value(&v).unwrap(), src);
}

const TRANSFORM_ASSET: &str = "11111111-1111-1111-1111-111111111111";

/// An image visual whose `transform` is the given JSON, deserialized through serde.
fn image_with_transform(transform: serde_json::Value) -> TokenVisual {
    serde_json::from_value(
        json!({ "kind": "image", "asset": TRANSFORM_ASSET, "transform": transform }),
    )
    .unwrap()
}

#[test]
fn image_visual_with_no_transform_round_trips() {
    let src = json!({ "kind": "image", "asset": TRANSFORM_ASSET });
    let v: TokenVisual = serde_json::from_value(src.clone()).unwrap();
    assert!(matches!(
        v,
        TokenVisual::Image {
            transform: None,
            ..
        }
    ));
    // An absent transform stays absent on the wire (no `transform: null` key).
    assert_eq!(serde_json::to_value(&v).unwrap(), src);
    assert!(v.validate().is_ok());
}

#[test]
fn image_and_animated_visual_with_transform_round_trip() {
    let transform = json!({ "anchor": { "x": 0.5, "y": 0.75 }, "scale": 1.5, "tint": "#ffcc88" });
    let image = json!({ "kind": "image", "asset": TRANSFORM_ASSET, "transform": transform });
    let v: TokenVisual = serde_json::from_value(image.clone()).unwrap();
    assert_eq!(serde_json::to_value(&v).unwrap(), image);
    assert!(v.validate().is_ok());

    let animated = json!({
        "kind": "animated",
        "source": { "type": "frames", "frames": [TRANSFORM_ASSET] },
        "fps": 8.0,
        "loop": true,
        "transform": transform,
    });
    let a: RenderVisual = serde_json::from_value(animated.clone()).unwrap();
    assert_eq!(serde_json::to_value(&a).unwrap(), animated);
    assert!(a.validate().is_ok());
}

#[test]
fn visual_transform_tint_is_optional_and_anchor_is_not_clamped() {
    let v = image_with_transform(json!({ "anchor": { "x": -0.5, "y": 2.0 }, "scale": 3.0 }));
    assert!(v.validate().is_ok());
}

#[test]
fn visual_transform_validate_rejects_non_positive_scale() {
    for scale in [0.0, -1.0] {
        let v = image_with_transform(json!({ "anchor": { "x": 0.5, "y": 0.5 }, "scale": scale }));
        assert!(v.validate().is_err(), "scale {scale} must be refused");
    }
}

#[test]
fn visual_transform_validate_rejects_bad_tint_hex() {
    for tint in ["ffcc88", "#ffcc8", "#gg0000", ""] {
        let v = image_with_transform(
            json!({ "anchor": { "x": 0.5, "y": 0.5 }, "scale": 1.0, "tint": tint }),
        );
        assert!(v.validate().is_err(), "tint {tint:?} must be refused");
    }
}

#[test]
fn visual_transform_validate_rejects_non_finite_values() {
    // JSON cannot carry NaN or infinity, so the check is exercised on the typed struct.
    let transform = |x: f64, scale: f64| VisualTransform {
        anchor: TransformAnchor { x, y: 0.5 },
        scale,
        tint: None,
        facing: None,
    };
    assert!(transform(f64::NAN, 1.0).validate().is_err());
    assert!(transform(f64::INFINITY, 1.0).validate().is_err());
    assert!(transform(0.5, f64::NAN).validate().is_err());
    assert!(transform(0.5, f64::INFINITY).validate().is_err());
    assert!(transform(0.5, 1.0).validate().is_ok());
}

#[test]
fn visual_transform_facing_round_trips_and_is_optional() {
    let with = json!({ "kind": "image", "asset": TRANSFORM_ASSET,
        "transform": { "anchor": { "x": 0.5, "y": 0.5 }, "scale": 1.0, "tint": null, "facing": 270.0 } });
    let v: TokenVisual = serde_json::from_value(with.clone()).unwrap();
    assert_eq!(serde_json::to_value(&v).unwrap(), with);
    assert!(v.validate().is_ok());

    // An absent facing stays absent on the wire (no `facing: null` key).
    let without = json!({ "kind": "image", "asset": TRANSFORM_ASSET,
        "transform": { "anchor": { "x": 0.5, "y": 0.5 }, "scale": 1.0 } });
    let v: TokenVisual = serde_json::from_value(without).unwrap();
    assert!(serde_json::to_value(&v).unwrap()["transform"]
        .get("facing")
        .is_none());
}

#[test]
fn visual_transform_validate_rejects_out_of_range_facing() {
    for facing in [-0.5, 360.0, 720.0] {
        let v = image_with_transform(
            json!({ "anchor": { "x": 0.5, "y": 0.5 }, "scale": 1.0, "facing": facing }),
        );
        assert!(v.validate().is_err(), "facing {facing} must be refused");
    }
    for facing in [0.0, 90.0, 359.9] {
        let v = image_with_transform(
            json!({ "anchor": { "x": 0.5, "y": 0.5 }, "scale": 1.0, "facing": facing }),
        );
        assert!(v.validate().is_ok(), "facing {facing} must be accepted");
    }
    // JSON cannot carry NaN or infinity, so the check runs on the typed struct.
    for facing in [f64::NAN, f64::INFINITY] {
        let t = VisualTransform {
            anchor: TransformAnchor { x: 0.5, y: 0.5 },
            scale: 1.0,
            tint: None,
            facing: Some(facing),
        };
        assert!(t.validate().is_err());
    }
}

#[test]
fn visual_transform_rejects_unknown_fields() {
    let bad = json!({ "kind": "image", "asset": TRANSFORM_ASSET,
        "transform": { "anchor": { "x": 0.5, "y": 0.5 }, "scale": 1.0, "skew": 1.0 } });
    assert!(serde_json::from_value::<TokenVisual>(bad).is_err());
}

#[test]
fn generated_visual_transform_validates_through_its_art() {
    let bad: RenderVisual = serde_json::from_value(json!({
        "kind": "generated",
        "art": { "kind": "image", "asset": TRANSFORM_ASSET,
            "transform": { "anchor": { "x": 0.5, "y": 0.5 }, "scale": 0.0 } },
        "crop": "circle",
    }))
    .unwrap();
    assert!(bad.validate().is_err());
}

#[test]
fn token_visual_faces_round_trips() {
    let mut faces = BTreeMap::new();
    faces.insert(
        "default".to_string(),
        RenderVisual::Image {
            asset: "a.png".into(),
            transform: None,
        },
    );
    let v = TokenVisual::Faces {
        faces,
        default: "default".into(),
        face_map: None,
    };
    let json = serde_json::to_value(&v).unwrap();
    let back: TokenVisual = serde_json::from_value(json).unwrap();
    assert_eq!(v, back);
}

#[test]
fn animated_source_frames_round_trips() {
    let src: AnimatedSource =
        serde_json::from_value(json!({ "type": "frames", "frames": ["a", "b"] })).unwrap();
    assert!(matches!(src, AnimatedSource::Frames { .. }));
}

#[test]
fn animated_source_sheet_round_trips() {
    let src: AnimatedSource =
        serde_json::from_value(json!({ "type": "sheet", "asset": "33333333-3333-3333-3333-333333333333", "rows": 2, "cols": 3 }))
            .unwrap();
    assert!(matches!(src, AnimatedSource::Sheet { .. }));
}

#[test]
fn render_visual_generated_round_trips() {
    let src = json!({
        "kind": "generated",
        "art": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "crop": "circle",
        "border": { "color": "#ff8800", "width": 0.06 },
        "background": { "color": "#102030" }
    });
    let v: RenderVisual = serde_json::from_value(src.clone()).unwrap();
    assert!(matches!(
        v,
        RenderVisual::Generated {
            crop: GeneratedCrop::Circle,
            ..
        }
    ));
    assert_eq!(serde_json::to_value(&v).unwrap(), src);
}

#[test]
fn render_visual_generated_omitted_border_and_background_serialize_as_null() {
    // `Option` fields re-serialize as explicit `null` (the client's `T | null`
    // contract), never as an omitted key.
    let src = json!({
        "kind": "generated",
        "art": { "kind": "animated", "source": { "type": "frames", "frames": ["a"] }, "fps": 4.0, "loop": true },
        "crop": "square"
    });
    let v: RenderVisual = serde_json::from_value(src).unwrap();
    let stored = serde_json::to_value(&v).unwrap();
    assert_eq!(stored["border"], serde_json::Value::Null);
    assert_eq!(stored["background"], serde_json::Value::Null);
    let back: RenderVisual = serde_json::from_value(stored).unwrap();
    assert_eq!(v, back);
}

#[test]
fn token_visual_generated_round_trips() {
    // An actor's whole visual can be a generated composition (the same payload
    // shape `RenderVisual::Generated` carries per-face).
    let src = json!({
        "kind": "generated",
        "art": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "crop": "circle",
        "border": null,
        "background": { "color": "#102030" }
    });
    let v: TokenVisual = serde_json::from_value(src.clone()).unwrap();
    assert!(matches!(v, TokenVisual::Generated { .. }));
    assert_eq!(serde_json::to_value(&v).unwrap(), src);
}

#[test]
fn generated_crop_literal_set_deserializes() {
    for (literal, expected) in [
        ("circle", GeneratedCrop::Circle),
        ("square", GeneratedCrop::Square),
    ] {
        let v: GeneratedCrop = serde_json::from_value(json!(literal)).unwrap();
        assert_eq!(v, expected);
    }
    assert!(serde_json::from_value::<GeneratedCrop>(json!("hex")).is_err());
}

// --- literal-set assertions: each accepted spelling validates ---

#[test]
fn shape_literal_set_deserializes() {
    for shape in ["square", "circle"] {
        let v = json!({
            "displayName": "Goblin", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
            "size": { "w": 1.0, "h": 1.0 }, "shape": shape,
            "faction": null, "conditions": [], "prototype": true
        });
        assert!(
            validate_engine("actor", Some(&v)).is_ok(),
            "shape '{shape}' must be accepted"
        );
    }
}

#[test]
fn region_shape_kind_literal_set_deserializes() {
    for (kind, points) in [
        ("rect", json!([0.0, 0.0, 1.0, 1.0])),
        ("circle", json!([0.0, 0.0, 1.0])),
        ("polygon", json!([0.0, 0.0, 1.0, 0.0, 1.0, 1.0])),
    ] {
        let v = json!({
            "shape": { "kind": kind, "points": points },
            "behavior": "terrain", "cost": 1.0, "enabled": true
        });
        assert!(
            validate_engine("region", Some(&v)).is_ok(),
            "region shape kind '{kind}' must be accepted"
        );
    }
}

#[test]
fn region_behavior_literal_set_deserializes() {
    for behavior in ["terrain", "impassable", "arrest", "ambient_light"] {
        let v = json!({
            "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
            "behavior": behavior, "cost": 1.0, "enabled": true
        });
        assert!(
            validate_engine("region", Some(&v)).is_ok(),
            "region behavior '{behavior}' must be accepted"
        );
    }
}

/// Drift guard: the engine-literal fallbacks (`WorldSceneDefaults::default`,
/// `Pathfinding::default`, `AnimationSettings::default`) must serialize to
/// the SAME values as the client's `DEFAULT_WORLD_SETTINGS`, field-by-field.
/// `WorldSettingsEngine::default()` itself is the EMPTY overlay (what the
/// world-config seed authors) — every member serializes as null.
#[test]
fn engine_literal_defaults_match_client_default() {
    assert_eq!(
        serde_json::to_value(WorldSceneDefaults::default()).unwrap(),
        json!({
            "losRestriction": true,
            "fog": true,
            "lightingEnabled": true,
            "lightMode": "environmentLight",
            "environment": { "color": "#0a0e1a", "intensity": 0.0 },
            "observerVision": false,
            "autoRotateTokens": false,
            "facingVision": false,
            "facingTurnRule": "free",
            "movementRestriction": "visible",
            "movementModel": "grid-stepped",
            "partialCellLeniency": true,
            "fogPooling": "individual",
        })
    );
    assert_eq!(
        serde_json::to_value(Pathfinding::default()).unwrap(),
        json!({ "diagonalRule": "chebyshev" })
    );
    assert_eq!(
        serde_json::to_value(AnimationSettings::default()).unwrap(),
        json!({ "speedCellsPerSec": 6.0, "easing": "easeInOut" })
    );
    assert_eq!(
        serde_json::to_value(WorldSettingsEngine::default()).unwrap(),
        json!({
            "scene": null,
            "pathfinding": null,
            "animation": null,
            "activeScene": null,
            "combat": null,
            "audio": null,
            "session": null,
            "ownerTokenControls": null,
        })
    );
}

#[test]
fn the_session_state_defaults_to_running_and_bounds_its_message() {
    let running = SessionState::default();
    assert!(!running.paused && !running.pause_audio && running.message.is_none());
    assert!(running.validate().is_ok());

    let at_limit = SessionState {
        message: Some("x".repeat(MAX_SESSION_MESSAGE_CHARS)),
        ..Default::default()
    };
    assert!(at_limit.validate().is_ok());
    for bad in [
        "x".repeat(MAX_SESSION_MESSAGE_CHARS + 1),
        "a\u{7}b".to_string(),
    ] {
        let s = SessionState {
            message: Some(bad),
            ..Default::default()
        };
        assert!(s.validate().is_err());
    }
}

#[test]
fn scene_and_world_settings_accept_combat_overrides() {
    let scene = json!({
        "grid": { "kind": "square", "size": 100.0 }, "background": null,
        "combat": { "movementResource": "ship", "enforcement": "hard" }
    });
    let n = normalize_engine_opt("scene", Some(&scene))
        .unwrap()
        .unwrap();
    assert_eq!(n["combat"]["movementResource"], json!("ship"));
    assert_eq!(n["combat"]["enforcement"], json!("hard"));
    assert!(n["combat"]
        .get("interpretation")
        .is_some_and(|v| v.is_null()));

    let mut ws = serde_json::to_value(WorldSettingsEngine::default()).unwrap();
    ws["combat"] = json!({ "turnControl": "gm_only" });
    let n = normalize_engine_opt("world-settings", Some(&ws))
        .unwrap()
        .unwrap();
    assert_eq!(n["combat"]["turnControl"], json!("gm_only"));
}

#[test]
fn scene_combat_override_can_clear_the_movement_resource() {
    let scene = json!({
        "grid": { "kind": "square", "size": 100.0 }, "background": null,
        "combat": { "movementResource": null }
    });
    let n = normalize_engine_opt("scene", Some(&scene))
        .unwrap()
        .unwrap();
    // An explicit null survives re-serialization (it means CLEAR, not unset).
    assert!(n["combat"]
        .as_object()
        .unwrap()
        .contains_key("movementResource"));
    assert!(n["combat"]["movementResource"].is_null());
    let typed: SceneEngine = serde_json::from_value(n).unwrap();
    assert_eq!(typed.combat.unwrap().movement_resource, Some(None));
}

#[test]
fn scene_without_combat_key_reads_as_unset() {
    let scene = json!({ "grid": { "kind": "square", "size": 100.0 }, "background": null });
    let typed: SceneEngine = serde_json::from_value(scene).unwrap();
    assert_eq!(typed.combat, None);
}

#[test]
fn engine_of_defaults_on_absent_or_malformed() {
    let doc = crate::data::document::tests::world_scoped_doc(
        crate::test_ids::test_uuid(1),
        crate::test_ids::test_uuid(2),
        "world-settings",
    );
    let ws: WorldSettingsEngine = engine_of(&doc);
    assert_eq!(ws, WorldSettingsEngine::default());
}

// --- combat / combatant / resource-registry / effect ---

#[test]
fn combat_minimal_body_is_valid() {
    let v = json!({
        "scene_id": "00000000-0000-0000-0000-000000000001",
        "active": false, "round": 0, "turn": null,
        "turn_control": "owner_may_end", "order": [],
        "movement": { "resource": null, "interpretation": "per_cell", "enforcement": "none" },
        "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
        "effect_lifecycle": { "onCombatEnd": null, "onTurnEnd": null, "onAdvance": null }
    });
    assert!(validate_engine("combat", Some(&v)).is_ok());
}

#[test]
fn combatant_actor_minimal_body_is_valid() {
    let v = json!({
        "kind": { "type": "actor", "token_id": "00000000-0000-0000-0000-000000000002", "actor_id": null },
        "initiative": null, "tiebreak": 0.0, "resources": {}
    });
    assert!(validate_engine("combatant", Some(&v)).is_ok());
}

#[test]
fn combatant_event_minimal_body_is_valid() {
    let v = json!({
        "kind": { "type": "event", "lifespan": null, "message": "The lair action triggers" },
        "initiative": 20.0, "tiebreak": 0.0, "resources": {}
    });
    assert!(validate_engine("combatant", Some(&v)).is_ok());
}

#[test]
fn resource_registry_minimal_body_is_valid() {
    assert!(validate_engine("resource-registry", Some(&json!({ "resources": {} }))).is_ok());
}

#[test]
fn resource_registry_tracked_and_mirror_bindings_are_valid() {
    let v = json!({ "resources": {
        "movement": { "name": "Movement", "order": 0, "binding": { "kind": "tracked",
            "max": "speed", "recover": { "turn_start": "speed", "turn_end": 0, "round_start": 0, "round_end": 0 } } },
        "hp": { "name": "HP", "order": 1, "binding": { "kind": "mirror", "value": "hp" } }
    }});
    assert!(validate_engine("resource-registry", Some(&v)).is_ok());
}

#[test]
fn effect_minimal_body_is_valid() {
    assert!(validate_engine(
        "effect",
        Some(&json!({ "active": true, "transfer": false, "duration": null }))
    )
    .is_ok());
}

#[test]
fn effect_with_formula_duration_and_lifecycle_is_valid() {
    let v = json!({ "active": true, "transfer": false,
        "duration": { "amount": "rounds + 1", "remaining": 3, "unit": "rounds", "anchor": null, "expires": "turn_end" },
        "lifecycle": { "on_combat_end": 1, "on_turn_end": null, "on_advance": "1 - persistent" } });
    assert!(validate_engine("effect", Some(&v)).is_ok());
}

#[test]
fn effect_duration_amount_formula_is_bounded_and_remaining_optional() {
    let long = "x".repeat(crate::formula::MAX_FORMULA_LENGTH + 1);
    let v = json!({ "active": true, "duration": { "amount": long, "unit": "rounds", "anchor": null, "expires": "turn_end" } });
    assert!(validate_engine("effect", Some(&v)).is_err());
    let v = json!({ "active": true, "duration": { "amount": 2, "unit": "turns", "anchor": null, "expires": "turn_start" } });
    let n = normalize_engine_opt("effect", Some(&v)).unwrap().unwrap();
    assert_eq!(n["duration"]["remaining"], json!(null));
    assert_eq!(n["lifecycle"], json!(null));
}

#[test]
fn combat_snapshot_carries_cleanup_and_restore_flags() {
    let v = json!({
        "scene_id": "00000000-0000-0000-0000-000000000001",
        "active": false, "round": 0, "turn": null, "turn_control": "owner_may_end", "order": [],
        "movement": { "resource": null, "interpretation": "per_cell", "enforcement": "none" },
        "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
        "effect_lifecycle": { "onCombatEnd": null, "onTurnEnd": null, "onAdvance": null }
    });
    assert!(validate_engine("combat", Some(&v)).is_ok());
    let missing = json!({ "scene_id": "00000000-0000-0000-0000-000000000001", "active": false, "round": 0, "turn": null,
        "turn_control": "owner_may_end", "order": [], "movement": { "resource": null, "interpretation": "per_cell", "enforcement": "none" } });
    assert!(
        validate_engine("combat", Some(&missing)).is_err(),
        "snapshot flags are required"
    );
}

#[test]
fn combat_history_minimal_body_is_valid_and_cursor_is_bounded() {
    assert!(validate_engine(
        "combat-history",
        Some(&json!({ "records": [], "cursor": 0 }))
    )
    .is_ok());
    assert!(validate_engine(
        "combat-history",
        Some(&json!({ "records": [], "cursor": 1 }))
    )
    .is_err());
}

#[test]
fn combatant_group_body_needs_a_name_and_a_hex_color() {
    assert!(validate_engine(
        "combatant-group",
        Some(&json!({ "name": "Rats", "color": "#3fb950" }))
    )
    .is_ok());
    assert!(validate_engine(
        "combatant-group",
        Some(&json!({ "name": "Rats", "color": null }))
    )
    .is_ok());
    assert!(validate_engine(
        "combatant-group",
        Some(&json!({ "name": "  ", "color": null }))
    )
    .is_err());
    assert!(validate_engine(
        "combatant-group",
        Some(&json!({ "name": "Rats", "color": "green" }))
    )
    .is_err());
    assert!(validate_engine(
        "combatant-group",
        Some(&json!({ "name": "Rats", "color": null, "extra": 1 }))
    )
    .is_err());
}

#[test]
fn combatant_group_name_is_searchable() {
    let v = json!({ "name": "Rat swarm", "color": null });
    assert_eq!(search_text("combatant-group", &v).unwrap(), "Rat swarm");
}

#[test]
fn combat_defaults_accept_cleanup_and_restore_overrides() {
    let v = json!({ "effectCleanup": false, "rewindRestore": false, "forwardRestore": true,
        "effectLifecycle": { "onCombatEnd": 0, "onTurnEnd": "fleeting", "onAdvance": null } });
    let d: CombatDefaults = serde_json::from_value(v).unwrap();
    assert_eq!(d.effect_cleanup, Some(false));
    assert_eq!(d.forward_restore, Some(true));
}

/// A `combat` body whose snapshotted lifecycle carries `formula` in `on_advance`.
fn combat_with_on_advance(formula: serde_json::Value) -> serde_json::Value {
    json!({
        "scene_id": "00000000-0000-0000-0000-000000000001",
        "active": false, "round": 0, "turn": null, "turn_control": "owner_may_end", "order": [],
        "movement": { "resource": null, "interpretation": "per_cell", "enforcement": "none" },
        "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
        "effect_lifecycle": { "onCombatEnd": null, "onTurnEnd": null, "onAdvance": formula }
    })
}

#[test]
fn combat_snapshot_lifecycle_formula_must_parse() {
    assert!(validate_engine(
        "combat",
        Some(&combat_with_on_advance(json!("persistent - 1")))
    )
    .is_ok());
    let err = validate_engine("combat", Some(&combat_with_on_advance(json!("1 +")))).unwrap_err();
    assert!(
        err.to_string().contains("effect_lifecycle.on_advance"),
        "{err}"
    );
}

#[test]
fn combat_defaults_lifecycle_formula_must_parse_under_every_container() {
    let bad =
        json!({ "effectLifecycle": { "onCombatEnd": null, "onTurnEnd": "(", "onAdvance": null } });
    let good = json!({ "effectLifecycle": { "onCombatEnd": null, "onTurnEnd": "fleeting", "onAdvance": null } });

    let sd = |c: &serde_json::Value| json!({ "combat": c });
    assert!(validate_engine("system-defaults", Some(&sd(&good))).is_ok());
    assert!(validate_engine("system-defaults", Some(&sd(&bad))).is_err());

    let ws = |c: &serde_json::Value| {
        let mut v = serde_json::to_value(WorldSettingsEngine::default()).unwrap();
        v["combat"] = c.clone();
        v
    };
    assert!(validate_engine("world-settings", Some(&ws(&good))).is_ok());
    assert!(validate_engine("world-settings", Some(&ws(&bad))).is_err());

    let sc = |c: &serde_json::Value| json!({ "grid": { "kind": "square", "size": 100.0 }, "background": null, "combat": c });
    assert!(validate_engine("scene", Some(&sc(&good))).is_ok());
    assert!(validate_engine("scene", Some(&sc(&bad))).is_err());
}

#[test]
fn combat_unknown_field_is_rejected() {
    let v = json!({
        "scene_id": "00000000-0000-0000-0000-000000000001",
        "active": false, "round": 0, "turn": null, "turn_control": "owner_may_end", "order": [],
        "movement": { "resource": null, "interpretation": "per_cell", "enforcement": "none" },
        "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
        "effect_lifecycle": { "onCombatEnd": null, "onTurnEnd": null, "onAdvance": null },
        "bogus": 1
    });
    assert!(validate_engine("combat", Some(&v)).is_err());
}

#[test]
fn combatant_unknown_field_is_rejected() {
    let v = json!({
        "kind": { "type": "event", "lifespan": null, "message": null },
        "initiative": null, "tiebreak": 0.0, "resources": {}, "bogus": 1
    });
    assert!(validate_engine("combatant", Some(&v)).is_err());
}

#[test]
fn resource_registry_unknown_field_is_rejected() {
    assert!(validate_engine(
        "resource-registry",
        Some(&json!({ "resources": {}, "bogus": 1 }))
    )
    .is_err());
}

#[test]
fn effect_unknown_field_is_rejected() {
    assert!(validate_engine(
        "effect",
        Some(&json!({ "active": true, "transfer": false, "bogus": 1 }))
    )
    .is_err());
}

#[test]
fn combat_wrong_typed_round_is_rejected() {
    let v = json!({
        "scene_id": "00000000-0000-0000-0000-000000000001",
        "active": false, "round": "1", "turn": null, "turn_control": "owner_may_end", "order": [],
        "movement": { "resource": null, "interpretation": "per_cell", "enforcement": "none" },
        "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
        "effect_lifecycle": { "onCombatEnd": null, "onTurnEnd": null, "onAdvance": null }
    });
    assert!(validate_engine("combat", Some(&v)).is_err());
}

#[test]
fn combatant_wrong_typed_tiebreak_is_rejected() {
    let v = json!({
        "kind": { "type": "event", "lifespan": null, "message": null },
        "initiative": null, "tiebreak": "0", "resources": {}
    });
    assert!(validate_engine("combatant", Some(&v)).is_err());
}

#[test]
fn resource_registry_wrong_typed_order_is_rejected() {
    let v = json!({ "resources": { "x": { "name": "X", "order": "0", "binding": { "kind": "mirror", "value": 1 } } } });
    assert!(validate_engine("resource-registry", Some(&v)).is_err());
}

#[test]
fn effect_wrong_typed_active_is_rejected() {
    assert!(validate_engine(
        "effect",
        Some(&json!({ "active": "yes", "transfer": false }))
    )
    .is_err());
}

#[test]
fn effect_absent_transfer_defaults_false_and_reserializes_explicitly() {
    let n = normalize_engine_opt("effect", Some(&json!({ "active": true })))
        .unwrap()
        .unwrap();
    assert_eq!(n["transfer"], json!(false));
    assert!(n.get("duration").is_some_and(|d| d.is_null()));
}

// --- system-defaults ---

#[test]
fn system_defaults_empty_body_is_valid() {
    assert!(validate_engine("system-defaults", Some(&json!({}))).is_ok());
}

#[test]
fn system_defaults_partial_overlay_is_valid_and_reserializes_absent_as_null() {
    let v = json!({
        "scene": { "fog": false },
        "pathfinding": { "diagonalRule": "euclidean" },
        "combat": { "enforcement": "hard" }
    });
    let n = normalize_engine_opt("system-defaults", Some(&v))
        .unwrap()
        .unwrap();
    assert_eq!(n["scene"]["fog"], json!(false));
    assert_eq!(n["scene"]["losRestriction"], json!(null));
    assert_eq!(n["animation"], json!(null));
    assert_eq!(n["combat"]["enforcement"], json!("hard"));
}

#[test]
fn system_defaults_unknown_field_is_rejected() {
    assert!(validate_engine("system-defaults", Some(&json!({ "activeScene": null }))).is_err());
    assert!(validate_engine("system-defaults", Some(&json!({ "scene": { "bogus": 1 } }))).is_err());
}

#[test]
fn system_defaults_wrong_type_is_rejected() {
    assert!(validate_engine(
        "system-defaults",
        Some(&json!({ "scene": { "fog": "yes" } }))
    )
    .is_err());
    assert!(validate_engine(
        "system-defaults",
        Some(&json!({ "animation": { "speedCellsPerSec": -1.0 } }))
    )
    .is_err());
}

// --- world-config seed bodies (the engine definition; client constants mirror these) ---

#[test]
fn faction_registry_seed_content() {
    let s = FactionRegistryEngine::seed();
    assert_eq!(s.factions.len(), 3);
    let f = &s.factions["friendly"];
    assert_eq!(
        (f.name.as_str(), f.color.as_str(), f.stance),
        ("Friendly", "#3fb950", FactionStance::Friendly)
    );
    let n = &s.factions["neutral"];
    assert_eq!(
        (n.name.as_str(), n.color.as_str(), n.stance),
        ("Neutral", "#9e9e9e", FactionStance::Neutral)
    );
    let h = &s.factions["hostile"];
    assert_eq!(
        (h.name.as_str(), h.color.as_str(), h.stance),
        ("Hostile", "#f85149", FactionStance::Hostile)
    );
    let v = serde_json::to_value(&s).unwrap();
    assert!(validate_engine("faction-registry", Some(&v)).is_ok());
}

#[test]
fn condition_registry_seed_content() {
    let s = ConditionRegistryEngine::seed();
    let expect: &[(&str, &str, &str)] = &[
        ("dead", "Dead", "💀"),
        ("unconscious", "Unconscious", "😵"),
        ("prone", "Prone", "🛌"),
        ("stunned", "Stunned", "💫"),
        ("poisoned", "Poisoned", "🤢"),
        ("blinded", "Blinded", "🙈"),
        ("invisible", "Invisible", "👻"),
        ("hasted", "Hasted", "⚡"),
        ("slowed", "Slowed", "🐌"),
    ];
    assert_eq!(s.conditions.len(), expect.len());
    for (id, name, icon) in expect {
        let c = &s.conditions[*id];
        assert_eq!((c.name.as_str(), c.icon.as_str()), (*name, *icon));
        // Only the two incapacitation conditions draw as a token overlay.
        assert_eq!(c.overlay, matches!(*id, "dead" | "unconscious"), "{id}");
    }
    let v = serde_json::to_value(&s).unwrap();
    assert!(validate_engine("condition-registry", Some(&v)).is_ok());
}

#[test]
fn condition_registry_fx_round_trips() {
    let v = json!({ "conditions": { "poisoned": {
        "name": "Poisoned", "icon": "🤢",
        "fx": { "tint": "#66ff66", "desaturate": true, "highlight": "#ffffff" }
    } } });
    assert!(validate_engine("condition-registry", Some(&v)).is_ok());
    let typed: ConditionRegistryEngine = serde_json::from_value(v).unwrap();
    let fx = typed.conditions["poisoned"].fx.as_ref().unwrap();
    assert_eq!(fx.tint.as_deref(), Some("#66ff66"));
    assert_eq!(fx.desaturate, Some(true));
    assert_eq!(fx.highlight.as_deref(), Some("#ffffff"));
}

#[test]
fn condition_without_fx_deserializes_with_none() {
    // Registry entries authored before the fx field existed carry no `fx` key
    // at all; serde's default must absorb that.
    let typed: ConditionRegistryEngine = serde_json::from_value(
        json!({ "conditions": { "dead": { "name": "Dead", "icon": "💀" } } }),
    )
    .unwrap();
    assert_eq!(typed.conditions["dead"].fx, None);
}

#[test]
fn condition_overlay_defaults_false_and_round_trips() {
    // An entry with no `overlay` key reads as `false`; an authored `true` survives a round trip.
    let typed: ConditionRegistryEngine = serde_json::from_value(json!({ "conditions": {
        "dead": { "name": "Dead", "icon": "💀" },
        "stunned": { "name": "Stunned", "icon": "💫", "overlay": true }
    } }))
    .unwrap();
    assert!(!typed.conditions["dead"].overlay);
    assert!(typed.conditions["stunned"].overlay);
    let v = serde_json::to_value(&typed).unwrap();
    assert!(validate_engine("condition-registry", Some(&v)).is_ok());
    assert_eq!(v["conditions"]["stunned"]["overlay"], json!(true));
}

#[test]
fn condition_overlay_wrong_type_is_rejected() {
    let v = json!({ "conditions": { "dead": { "name": "Dead", "icon": "💀", "overlay": "yes" } } });
    assert!(validate_engine("condition-registry", Some(&v)).is_err());
}

#[test]
fn condition_fx_unknown_field_is_rejected() {
    let v = json!({ "conditions": { "dead": {
        "name": "Dead", "icon": "💀", "fx": { "bogus": 1 }
    } } });
    assert!(validate_engine("condition-registry", Some(&v)).is_err());
}

#[test]
fn condition_fx_malformed_color_is_rejected() {
    for fx in [
        json!({ "tint": "green" }),
        json!({ "tint": "#fff" }),
        json!({ "highlight": "#ff8800ff" }),
    ] {
        let v = json!({ "conditions": { "dead": { "name": "Dead", "icon": "💀", "fx": fx } } });
        assert!(validate_engine("condition-registry", Some(&v)).is_err());
    }
}

#[test]
fn channel_registry_seed_content() {
    let s = ChannelRegistryEngine::seed();
    assert_eq!(s.channels.len(), 1);
    assert_eq!(s.channels["general"].name, "General");
    let v = serde_json::to_value(&s).unwrap();
    assert!(validate_engine("channel-registry", Some(&v)).is_ok());
}

#[test]
fn light_gradation_seed_content() {
    let s = LightGradationEngine::seed();
    let bands: Vec<(&str, f64)> = s
        .bands
        .iter()
        .map(|b| (b.name.as_str(), b.min_illumination))
        .collect();
    assert_eq!(bands, vec![("bright", 0.67), ("dim", 0.34), ("dark", 0.0)]);
    let v = serde_json::to_value(&s).unwrap();
    assert!(validate_engine("light-gradation", Some(&v)).is_ok());
}

#[test]
fn vision_modes_seed_content() {
    let s = VisionModesEngine::seed();
    assert_eq!(s.modes.len(), 3);
    let n = &s.modes["normal"];
    assert_eq!(
        (
            n.id.as_str(),
            n.name.as_str(),
            n.illumination_floor.as_str(),
            n.default_range,
            n.render_hint.as_ref(),
            n.perceives,
            n.requires_los,
        ),
        (
            "normal",
            "Normal",
            "dim",
            0.0,
            None,
            Perception::Terrain,
            true
        )
    );
    let d = &s.modes["darkvision"];
    assert_eq!(
        (
            d.id.as_str(),
            d.name.as_str(),
            d.illumination_floor.as_str(),
            d.default_range,
            d.render_hint.as_ref(),
            d.perceives,
            d.requires_los,
        ),
        (
            "darkvision",
            "Darkvision",
            "dark",
            12.0,
            Some(&RenderHint::Desaturate),
            Perception::Terrain,
            true
        )
    );
    let t = &s.modes["tremorsense"];
    assert_eq!(
        (
            t.id.as_str(),
            t.name.as_str(),
            t.default_range,
            t.render_hint.as_ref(),
            t.perceives,
            t.requires_los,
        ),
        (
            "tremorsense",
            "Tremorsense",
            12.0,
            None,
            Perception::Creatures,
            false
        )
    );
    let v = serde_json::to_value(&s).unwrap();
    assert!(validate_engine("vision-modes", Some(&v)).is_ok());
}

#[test]
fn vision_mode_absent_sense_fields_default_to_terrain_los() {
    // A mode authored before `perceives`/`requiresLos` existed (no keys at all)
    // must deserialize unchanged: terrain perception, LOS-gated.
    let v = json!({
        "id": "normal", "name": "Normal",
        "illuminationFloor": "dim", "defaultRange": 0.0
    });
    let m: VisionMode = serde_json::from_value(v).unwrap();
    assert_eq!(m.perceives, Perception::Terrain);
    assert!(m.requires_los);
    // Serde wire shape: camelCase field names, lowercase perception values.
    let w = serde_json::to_value(&m).unwrap();
    assert_eq!(w["perceives"], json!("terrain"));
    assert_eq!(w["requiresLos"], json!(true));
}

#[test]
fn vision_mode_unknown_field_is_rejected() {
    let v = json!({
        "id": "normal", "name": "Normal",
        "illuminationFloor": "dim", "defaultRange": 0.0, "bogus": 1
    });
    assert!(serde_json::from_value::<VisionMode>(v).is_err());
}

/// A `vision-modes` body holding one mode whose `renderHint` is `hint`.
fn vision_modes_with_hint(hint: serde_json::Value) -> serde_json::Value {
    json!({ "modes": { "m": {
        "id": "m", "name": "M", "illuminationFloor": "dim", "defaultRange": 0.0,
        "renderHint": hint
    } } })
}

#[test]
fn render_hint_color_wash_rejects_bad_hex() {
    let bad =
        vision_modes_with_hint(json!({ "kind": "colorWash", "color": "green", "opacity": 0.5 }));
    assert!(validate_engine("vision-modes", Some(&bad)).is_err());
    let ok =
        vision_modes_with_hint(json!({ "kind": "colorWash", "color": "#00aa00", "opacity": 0.5 }));
    assert!(validate_engine("vision-modes", Some(&ok)).is_ok());
}

#[test]
fn render_hint_color_wash_rejects_opacity_out_of_range() {
    for opacity in [-0.01, 1.01, 7.0] {
        let bad = vision_modes_with_hint(
            json!({ "kind": "colorWash", "color": "#00aa00", "opacity": opacity }),
        );
        assert!(
            validate_engine("vision-modes", Some(&bad)).is_err(),
            "opacity {opacity}"
        );
    }
    assert!(RenderHint::ColorWash {
        color: "#00aa00".to_string(),
        opacity: f64::NAN,
    }
    .validate()
    .is_err());
    for opacity in [0.0, 1.0] {
        let ok = vision_modes_with_hint(
            json!({ "kind": "colorWash", "color": "#00aa00", "opacity": opacity }),
        );
        assert!(validate_engine("vision-modes", Some(&ok)).is_ok());
    }
}

#[test]
fn render_hint_outline_rejects_bad_hex() {
    let bad = vision_modes_with_hint(json!({ "kind": "outline", "color": "#12" }));
    assert!(validate_engine("vision-modes", Some(&bad)).is_err());
}

#[test]
fn render_hint_round_trips_every_arm_under_its_tag() {
    let arms = [
        (RenderHint::Desaturate, json!({ "kind": "desaturate" })),
        (RenderHint::None, json!({ "kind": "none" })),
        (
            RenderHint::ColorWash {
                color: "#00aa00".to_string(),
                opacity: 0.25,
            },
            json!({ "kind": "colorWash", "color": "#00aa00", "opacity": 0.25 }),
        ),
        (
            RenderHint::Outline {
                color: "#ffffff".to_string(),
            },
            json!({ "kind": "outline", "color": "#ffffff" }),
        ),
        (
            RenderHint::Custom {
                treatment: "blood-sense".to_string(),
                params: json!({ "pulse": 2 }),
            },
            json!({ "kind": "custom", "treatment": "blood-sense", "params": { "pulse": 2 } }),
        ),
    ];
    for (hint, wire) in arms {
        assert_eq!(serde_json::to_value(&hint).unwrap(), wire);
        assert_eq!(serde_json::from_value::<RenderHint>(wire).unwrap(), hint);
    }
}

#[test]
fn render_hint_legacy_string_form_is_rejected() {
    let bad = vision_modes_with_hint(json!("desaturate"));
    assert!(validate_engine("vision-modes", Some(&bad)).is_err());
}

#[test]
fn render_hint_custom_rejects_empty_or_overlong_treatment() {
    for treatment in [String::new(), "x".repeat(MAX_RENDER_TREATMENT_CHARS + 1)] {
        let bad = vision_modes_with_hint(
            json!({ "kind": "custom", "treatment": treatment, "params": {} }),
        );
        assert!(validate_engine("vision-modes", Some(&bad)).is_err());
    }
    let longest = "x".repeat(MAX_RENDER_TREATMENT_CHARS);
    let ok =
        vision_modes_with_hint(json!({ "kind": "custom", "treatment": longest, "params": {} }));
    assert!(validate_engine("vision-modes", Some(&ok)).is_ok());
}

#[test]
fn render_hint_custom_params_bounded_by_document_size_ceiling() {
    let blob = "x".repeat(crate::data::validation::MAX_SYSTEM_BYTES);
    let hint = RenderHint::Custom {
        treatment: "big".to_string(),
        params: json!({ "blob": blob }),
    };
    assert!(hint.validate().is_err());
    let small = RenderHint::Custom {
        treatment: "small".to_string(),
        params: json!({ "blob": "x" }),
    };
    assert!(small.validate().is_ok());
}

#[test]
fn empty_default_config_bodies_are_valid() {
    let chat = serde_json::to_value(ChatSettingsEngine::default()).unwrap();
    assert!(validate_engine("chat-settings", Some(&chat)).is_ok());
    let dice_default = DiceSettingsEngine::default();
    assert_eq!(
        (
            dice_default.mode,
            dice_default.direction,
            dice_default.channel_overrides.len()
        ),
        (DiceModeSetting::Total, DiceDirectionSetting::HighWins, 0)
    );
    let dice = serde_json::to_value(&dice_default).unwrap();
    assert!(validate_engine("dice-settings", Some(&dice)).is_ok());
    let resources = serde_json::to_value(ResourceRegistryEngine::default()).unwrap();
    assert!(validate_engine("resource-registry", Some(&resources)).is_ok());
    let sd = serde_json::to_value(SystemDefaultsEngine::default()).unwrap();
    assert!(validate_engine("system-defaults", Some(&sd)).is_ok());
}

#[test]
fn table_folder_is_engine_type_with_sort_only() {
    assert!(is_engine_doc_type("table_folder"));
    assert!(validate_engine("table_folder", Some(&json!({ "sort": 3 }))).is_ok());
    assert!(validate_engine("table_folder", Some(&json!({ "sort": 3, "name": "x" }))).is_err());
    assert!(validate_engine("table_folder", None).is_err());
}

#[test]
fn asset_folder_is_engine_type_with_sort_only() {
    assert!(is_engine_doc_type("asset_folder"));
    assert!(validate_engine("asset_folder", Some(&json!({ "sort": 3 }))).is_ok());
    assert!(validate_engine("asset_folder", Some(&json!({ "sort": 3, "name": "x" }))).is_err());
    assert!(validate_engine("asset_folder", None).is_err());
}

#[test]
fn region_without_triggers_loads_and_normalizes_with_an_empty_list() {
    // A document written before triggers existed carries no `triggers` key: serde's default
    // admits it, and normalization re-serializes the key back as an explicit empty list.
    let v = json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
        "behavior": "terrain", "cost": 1.0, "enabled": true
    });
    assert!(validate_engine("region", Some(&v)).is_ok());
    let n = normalize_engine_opt("region", Some(&v)).unwrap().unwrap();
    assert_eq!(n.get("triggers"), Some(&json!([])));
}

#[test]
fn region_trigger_payload_round_trips_all_effect_kinds() {
    let v = json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
        "behavior": "terrain", "cost": 1.0, "enabled": true,
        "triggers": [
            { "on": "enter", "effect": { "type": "condition_add", "condition": "prone" } },
            { "on": "arrest", "effect": { "type": "condition_remove", "condition": "prone" } },
            { "on": "enter", "effect": { "type": "resource_delta", "resource": "hp", "amount": -3.0 } },
            { "on": "enter", "effect": { "type": "resource_delta", "resource": "hp", "amount": "con + 1" } },
            { "on": "arrest", "effect": { "type": "chat_notice", "text": "It snaps shut.", "audience": "owner" } }
        ]
    });
    let n = normalize_engine_opt("region", Some(&v)).unwrap().unwrap();
    // Normalization re-serializes the absent `elevation` key back as an
    // explicit null, the same way an absent `triggers` key re-serializes as an
    // explicit empty list (see
    // `region_without_triggers_loads_and_normalizes_with_an_empty_list`) — and
    // the absent `ambient_override` key re-serializes as an explicit null and
    // the absent `cost_by_tag` key re-serializes as an explicit empty object,
    // both the same way.
    let mut expected = v.as_object().unwrap().clone();
    expected.insert("elevation".to_string(), serde_json::Value::Null);
    expected.insert("ambient_override".to_string(), serde_json::Value::Null);
    expected.insert("occludes".to_string(), serde_json::Value::Null);
    expected.insert("anchor".to_string(), serde_json::Value::Null);
    expected.insert(
        "cost_by_tag".to_string(),
        serde_json::Value::Object(serde_json::Map::new()),
    );
    assert_eq!(
        n,
        serde_json::Value::Object(expected),
        "a valid trigger payload must round-trip byte-identically modulo normalized defaults"
    );
}

#[test]
fn region_trigger_validation_rejects_malformed_payloads() {
    let base = |effect: serde_json::Value| {
        json!({
            "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
            "behavior": "terrain", "cost": 1.0, "enabled": true,
            "triggers": [ { "on": "enter", "effect": effect } ]
        })
    };
    // An empty condition/resource id.
    assert!(validate_engine(
        "region",
        Some(&base(json!({ "type": "condition_add", "condition": "" })))
    )
    .is_err());
    assert!(validate_engine(
        "region",
        Some(&base(
            json!({ "type": "resource_delta", "resource": "", "amount": 1.0 })
        ))
    )
    .is_err());
    // An over-cap id (`MAX_TRIGGER_ID_CHARS`).
    let long_id = "x".repeat(MAX_TRIGGER_ID_CHARS + 1);
    assert!(validate_engine(
        "region",
        Some(&base(
            json!({ "type": "condition_add", "condition": long_id })
        ))
    )
    .is_err());
    // An amount that is not formula source.
    assert!(validate_engine(
        "region",
        Some(&base(
            json!({ "type": "resource_delta", "resource": "hp", "amount": "1 +" })
        ))
    )
    .is_err());
    // An over-cap notice text (`chat::MAX_MESSAGE_CHARS`).
    let long_text = "x".repeat(crate::chat::MAX_MESSAGE_CHARS + 1);
    assert!(validate_engine(
        "region",
        Some(&base(
            json!({ "type": "chat_notice", "text": long_text, "audience": "public" })
        ))
    )
    .is_err());
    // An unknown effect type, event, audience, or trigger field — serde closes these.
    assert!(validate_engine("region", Some(&base(json!({ "type": "explode" })))).is_err());
    assert!(validate_engine("region", Some(&json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
        "behavior": "terrain", "cost": 1.0, "enabled": true,
        "triggers": [ { "on": "leave", "effect": { "type": "condition_add", "condition": "x" } } ]
    }))).is_err());
    assert!(validate_engine(
        "region",
        Some(&base(
            json!({ "type": "chat_notice", "text": "t", "audience": "everyone" })
        ))
    )
    .is_err());
    assert!(validate_engine("region", Some(&json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
        "behavior": "terrain", "cost": 1.0, "enabled": true,
        "triggers": [ { "on": "enter", "effect": { "type": "condition_add", "condition": "x" }, "extra": 1 } ]
    }))).is_err());
    // The same payloads at exactly the cap are admitted.
    let cap_id = "x".repeat(MAX_TRIGGER_ID_CHARS);
    assert!(validate_engine(
        "region",
        Some(&base(
            json!({ "type": "condition_add", "condition": cap_id })
        ))
    )
    .is_ok());
}

#[test]
fn region_engine_validate_bounds_scrolling_text_length() {
    let base = |text: &str| {
        json!({
            "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
            "behavior": "terrain", "cost": 1.0, "enabled": true,
            "triggers": [
                { "on": "enter", "effect": { "type": "scrolling_text", "text": text } }
            ]
        })
    };
    // Exactly at the cap is admitted — the SAME `chat::MAX_MESSAGE_CHARS` bound `ChatNotice`
    // uses (one constant, one precedent); the client display-truncates further, see
    // `EmoteView`'s own doc for that separate, tighter limit.
    let cap_text = "x".repeat(crate::chat::MAX_MESSAGE_CHARS);
    assert!(validate_engine("region", Some(&base(&cap_text))).is_ok());
    // One over the cap is refused — mutation: raising `TriggerEffect::ScrollingText`'s
    // `RegionEngine::validate` bound (or dropping the arm) flips this from Err to Ok.
    let long_text = "x".repeat(crate::chat::MAX_MESSAGE_CHARS + 1);
    assert!(validate_engine("region", Some(&base(&long_text))).is_err());
}

#[test]
fn every_engine_type_has_a_shape() {
    for t in ENGINE_DOC_TYPES {
        assert!(engine_shape(t).is_some(), "{t}");
    }
}

#[test]
fn a_shape_states_the_limits_the_server_checks() {
    let table = engine_shape("table").unwrap().to_value();
    assert_eq!(
        table["properties"]["rows"]["maxItems"],
        table::MAX_TABLE_ROWS
    );
    let origin = engine_shape("effect").unwrap().to_value()["$defs"]["EffectOrigin"].clone();
    assert_eq!(
        origin["properties"]["label"]["maxLength"],
        combat::MAX_ORIGIN_LABEL_CHARS
    );
}

// --- search_text: the engine-aware index projection ---

#[test]
fn search_text_is_none_for_a_non_engine_doc_type() {
    assert_eq!(search_text("item", &json!({})), None);
}

#[test]
fn search_text_is_registered_for_every_engine_doc_type() {
    for doc_type in ENGINE_DOC_TYPES {
        assert!(
            search_text(doc_type, &json!({})).is_some(),
            "search_text returned None for registered doc_type '{doc_type}'"
        );
    }
}

#[test]
fn search_text_actor_contributes_display_name_not_visual_kind() {
    let v = json!({
        "displayName": "Gandalf the Grey",
        "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 },
        "shape": "circle",
        "faction": null,
        "conditions": [],
        "prototype": true,
    });
    let text = search_text("actor", &v).unwrap();
    assert!(text.contains("Gandalf the Grey"));
    assert!(!text.contains("image"));
}

#[test]
fn search_text_note_contributes_rendered_body_not_source() {
    let v = json!({
        "source": "look at [[doc:11111111-1111-1111-1111-111111111111|the map]]",
        "body": [ { "kind": "text", "text": "look at the map" } ],
        "sort": 0,
    });
    let text = search_text("note", &v).unwrap();
    assert!(text.contains("the map"));
    assert!(!text.contains("111111111111"));
}

#[test]
fn search_text_table_contributes_description_labels_text_and_alt_not_kinds_or_ids() {
    let v = json!({
        "draw": { "kind": "weighted" },
        "description": "A pile of loot",
        "rows": [
            {
                "weight": 1,
                "label": "Treasure Chest",
                "results": [
                    { "kind": "text", "text": "gold coins" },
                    { "kind": "image", "asset_id": "22222222-2222-2222-2222-222222222222", "alt": "a chest" },
                    { "kind": "draw", "table_id": "33333333-3333-3333-3333-333333333333", "count": 1 },
                ],
            }
        ],
    });
    let text = search_text("table", &v).unwrap();
    assert!(text.contains("A pile of loot"));
    assert!(text.contains("Treasure Chest"));
    assert!(text.contains("gold coins"));
    assert!(text.contains("a chest"));
    assert!(!text.contains("weighted"));
    assert!(!text.contains("222222222222"));
    assert!(!text.contains("333333333333"));
}

#[test]
fn search_text_message_contributes_content_not_kinds() {
    let v = json!({
        "channel": "general",
        "user_owner": "44444444-4444-4444-4444-444444444444",
        "kind": "normal",
        "content": [ { "kind": "text", "text": "hail and well met" } ],
        "source": "/w @x hail and well met",
    });
    let text = search_text("message", &v).unwrap();
    assert!(text.contains("hail and well met"));
    assert!(!text.contains("normal"));
    assert!(!text.contains("/w"));
    assert!(!text.contains("general"));
    assert!(!text.contains("44444444-4444-4444-4444-444444444444"));
}

#[test]
fn search_text_light_gradation_contributes_band_names() {
    let v = json!({
        "bands": [
            { "name": "bright", "minIllumination": 0.67 },
            { "name": "dim", "minIllumination": 0.34 },
        ]
    });
    let text = search_text("light-gradation", &v).unwrap();
    assert!(text.contains("bright"));
    assert!(text.contains("dim"));
    assert!(!text.contains("0.67"));
}

#[test]
fn search_text_token_contributes_override_name_not_other_fields() {
    let v = json!({
        "x": 1.0, "y": 2.0, "w": 100.0, "h": 100.0, "rotation": 0.0,
        "overrides": {
            "name": "Renamed Goblin",
            "shape": "circle",
        },
    });
    let text = search_text("token", &v).unwrap();
    assert!(text.contains("Renamed Goblin"));
    assert!(!text.contains("circle"));
}

#[test]
fn search_text_combat_history_contributes_combatant_names_not_ids_or_permissions() {
    let combatant_id = "55555555-5555-5555-5555-555555555555";
    let v = json!({
        "records": [
            {
                "round": 1,
                "turn": "66666666-6666-6666-6666-666666666666",
                "combatants": [
                    {
                        "id": combatant_id,
                        "name": "Captured Goblin",
                        "permissions": { "default": "none", "users": {}, "property_overrides": {} },
                        "owner": null,
                        "engine": {
                            "kind": { "type": "event", "lifespan": null, "message": null },
                            "initiative": null,
                            "tiebreak": 0.0,
                            "resources": {},
                        },
                        "system": {},
                    }
                ],
                "effects": [],
            }
        ],
        "cursor": 0,
    });
    let text = search_text("combat-history", &v).unwrap();
    assert!(text.contains("Captured Goblin"));
    assert!(!text.contains(combatant_id));
    assert!(!text.contains("none"));
}

#[test]
fn search_text_channel_registry_contributes_display_names() {
    let v = json!({ "channels": { "general": { "name": "General Chat" } } });
    let text = search_text("channel-registry", &v).unwrap();
    assert!(text.contains("General Chat"));
    assert!(!text.contains("general"));
}

#[test]
fn search_text_faction_registry_contributes_display_names_not_colors() {
    let v = json!({
        "factions": { "hostile": { "name": "The Empire", "color": "#ff0000", "stance": "hostile" } }
    });
    let text = search_text("faction-registry", &v).unwrap();
    assert!(text.contains("The Empire"));
    assert!(!text.contains("ff0000"));
}

#[test]
fn search_text_condition_registry_contributes_display_names_not_icons() {
    let v = json!({
        "conditions": { "prone": { "name": "Prone", "icon": "🛌" } }
    });
    let text = search_text("condition-registry", &v).unwrap();
    assert!(text.contains("Prone"));
    assert!(!text.contains('🛌'));
}

#[test]
fn search_text_resource_registry_contributes_display_names() {
    let v = json!({
        "resources": {
            "hp": { "name": "Hit Points", "order": 0, "binding": { "kind": "mirror", "value": "1" } }
        }
    });
    let text = search_text("resource-registry", &v).unwrap();
    assert!(text.contains("Hit Points"));
    assert!(!text.contains("mirror"));
}

#[test]
fn search_text_vision_modes_contributes_display_names_not_ids() {
    let v = json!({
        "modes": {
            "darkvision": {
                "id": "darkvision",
                "name": "Darkvision",
                "illuminationFloor": "dark",
                "defaultRange": 12.0,
            }
        }
    });
    let text = search_text("vision-modes", &v).unwrap();
    assert!(text.contains("Darkvision"));
    assert!(!text.contains("darkvision"));
    assert!(!text.contains("dark"));
}

#[test]
fn search_text_token_without_overrides_is_empty() {
    assert_eq!(
        search_text(
            "token",
            &json!({ "x": 1.0, "y": 2.0, "w": 100.0, "h": 100.0, "rotation": 0.0 })
        ),
        Some(String::new())
    );
}

#[test]
fn search_text_malformed_body_contributes_nothing_rather_than_failing() {
    assert_eq!(
        search_text("actor", &json!("not an object")),
        Some(String::new())
    );
}

#[test]
fn derived_engine_paths_names_are_registered_engine_doc_types() {
    // Every doc_type this registry names a non-empty derivation set for must
    // itself be an engine doc_type -- a derivation on a doc_type with no
    // typed engine band is a contradiction. `note` is the only such doc_type;
    // a further registration extends this assertion (not a loop -- clippy flags a
    // single-entry one).
    assert!(ENGINE_DOC_TYPES.contains(&"note"));
    assert!(!derived_engine_paths("note").is_empty());
}

#[test]
fn note_registers_its_derived_body_path() {
    assert_eq!(derived_engine_paths("note"), &["/engine/body"]);
}

#[test]
fn token_registers_no_derived_paths() {
    assert!(derived_engine_paths("token").is_empty());
}

#[test]
fn dice_settings_sound_field_round_trips() {
    let mut dice = DiceSettingsEngine::default();
    let sound_id = uuid::Uuid::new_v4();
    dice.sound = Some(sound_id);
    let v = serde_json::to_value(&dice).unwrap();
    let normalized = normalize_engine_opt("dice-settings", Some(&v))
        .unwrap()
        .unwrap();
    let round_tripped: DiceSettingsEngine = serde_json::from_value(normalized).unwrap();
    assert_eq!(round_tripped.sound, Some(sound_id));
}

#[test]
fn dice_settings_validate_is_wired_into_normalize_engine() {
    // DiceSettingsEngine::validate has no failing case; this pins that
    // normalize_engine's "dice-settings" arm actually calls it (not just a bare
    // round_trip), so the next field to need a check has a home.
    assert!(DiceSettingsEngine::default().validate().is_ok());
    let v = serde_json::to_value(DiceSettingsEngine::default()).unwrap();
    assert!(normalize_engine_opt("dice-settings", Some(&v))
        .unwrap()
        .is_some());
}

#[test]
fn scene_levels_minimal_body_is_valid() {
    let v = json!({
        "grid": { "kind": "square", "size": 100.0 }, "background": null,
        "levels": [
            { "id": "ground", "name": "Ground Floor", "bottom": 0.0, "top": 10.0 },
            { "id": "upper", "name": "Upper Floor", "bottom": 10.0, "top": 20.0, "background": "11111111-1111-1111-1111-111111111111" }
        ]
    });
    assert!(validate_engine("scene", Some(&v)).is_ok());
}

/// A `SceneLevel` test fixture with the given band; `id` is the caller's.
fn test_level(id: &str, bottom: f64, top: f64) -> SceneLevel {
    SceneLevel {
        id: id.to_string(),
        name: id.to_string(),
        bottom,
        top,
        background: None,
    }
}

/// A `SceneEngine` carrying `levels` and nothing else notable.
fn scene_with_levels(levels: Vec<SceneLevel>) -> SceneEngine {
    SceneEngine {
        grid: Grid {
            kind: "square".to_string(),
            size: 100.0,
            distance: None,
            opacity: None,
        },
        background: None,
        bounds: None,
        padding: None,
        snap_to_grid: None,
        vision: None,
        lighting: None,
        combat: None,
        levels,
        background_audio: Vec::new(),
        walls_visible: None,
        background_offset: None,
        background_scale: None,
    }
}

#[test]
fn scene_levels_validate_accepts_disjoint_bands() {
    let scene = scene_with_levels(vec![
        test_level("ground", 0.0, 10.0),
        test_level("upper", 10.0, 20.0),
    ]);
    assert!(scene.validate().is_ok());
}

#[test]
fn scene_levels_validate_rejects_overlapping_bands() {
    let scene = scene_with_levels(vec![
        test_level("ground", 0.0, 15.0),
        test_level("upper", 10.0, 20.0),
    ]);
    assert_eq!(scene.validate(), Err("levels overlap".to_string()));
}

#[test]
fn scene_levels_validate_rejects_overlap_regardless_of_declaration_order() {
    let scene = scene_with_levels(vec![
        test_level("upper", 10.0, 20.0),
        test_level("ground", 0.0, 15.0),
    ]);
    assert_eq!(scene.validate(), Err("levels overlap".to_string()));
}

#[test]
fn scene_levels_validate_rejects_too_many_levels() {
    let levels = (0..MAX_SCENE_LEVELS + 1)
        .map(|i| test_level(&format!("l{i}"), i as f64 * 10.0, i as f64 * 10.0 + 5.0))
        .collect();
    let scene = scene_with_levels(levels);
    assert!(scene.validate().is_err());
}

#[test]
fn scene_levels_validate_rejects_duplicate_and_empty_and_overlong_ids() {
    let dup = scene_with_levels(vec![
        test_level("ground", 0.0, 10.0),
        test_level("ground", 20.0, 30.0),
    ]);
    assert!(dup.validate().is_err());
    let empty = scene_with_levels(vec![test_level("", 0.0, 10.0)]);
    assert!(empty.validate().is_err());
    let overlong = test_level(&"x".repeat(MAX_LEVEL_ID_CHARS + 1), 0.0, 10.0);
    assert!(scene_with_levels(vec![overlong]).validate().is_err());
}

#[test]
fn scene_levels_validate_rejects_an_invalid_band_and_empty_background() {
    let inverted = scene_with_levels(vec![test_level("ground", 10.0, 0.0)]);
    assert!(inverted.validate().is_err());
    let nan_band = scene_with_levels(vec![test_level("ground", 0.0, f64::NAN)]);
    assert!(nan_band.validate().is_err());
    let mut blank = test_level("ground", 0.0, 10.0);
    blank.background = Some(String::new());
    assert!(scene_with_levels(vec![blank]).validate().is_err());
}

#[test]
fn scene_level_background_must_be_a_valid_asset_ref() {
    let mut level = test_level("ground", 0.0, 10.0);
    level.background = Some("not-a-uuid".into());
    assert!(scene_with_levels(vec![level.clone()]).validate().is_err());
    level.background = Some("11111111-1111-1111-1111-111111111111".into());
    assert!(scene_with_levels(vec![level]).validate().is_ok());
}

#[test]
fn scene_background_must_be_a_valid_asset_ref() {
    let mut scene = scene_with_levels(vec![]);
    scene.background = Some("not-a-uuid".into());
    assert!(scene.validate().is_err());
    scene.background = Some("11111111-1111-1111-1111-111111111111".into());
    assert!(scene.validate().is_ok());
}

// --- PortalTarget / TriggerEffect::Teleport validation ---

/// A minimal same-scene teleport target (`scene: None`); the fields are the caller's.
fn portal_target(x: f64, y: f64) -> PortalTarget {
    PortalTarget {
        scene: None,
        x,
        y,
        elevation: None,
        vfx: None,
    }
}

#[test]
fn portal_target_accepts_a_minimal_same_scene_target() {
    assert!(portal_target(10.0, -20.0).validate().is_ok());
}

#[test]
fn portal_target_rejects_non_finite_and_over_bound_coordinates() {
    assert!(portal_target(f64::NAN, 0.0).validate().is_err());
    assert!(portal_target(0.0, f64::INFINITY).validate().is_err());
    let over = crate::scene::move_exec::MAX_GATE_WALK_COORD + 1.0;
    assert!(portal_target(over, 0.0).validate().is_err());
    assert!(portal_target(0.0, -over).validate().is_err());
}

#[test]
fn portal_target_rejects_a_non_finite_elevation_and_an_empty_vfx() {
    let mut t = portal_target(0.0, 0.0);
    t.elevation = Some(f64::NAN);
    assert!(t.validate().is_err());
    let mut t = portal_target(0.0, 0.0);
    t.vfx = Some(String::new());
    assert!(t.validate().is_err());
    t.vfx = Some("11111111-1111-1111-1111-111111111111".to_string());
    assert!(t.validate().is_ok());
}

/// A `RegionEngine` carrying one `Teleport` trigger whose target is the caller's.
fn region_with_teleport(target: PortalTarget) -> RegionEngine {
    RegionEngine {
        shape: RegionGeometry::Single(RegionShape {
            kind: "rect".to_string(),
            points: vec![0.0, 0.0, 1.0, 1.0],
        }),
        behavior: "terrain".to_string(),
        cost: 1.0,
        cost_by_tag: std::collections::BTreeMap::new(),
        enabled: true,
        triggers: vec![RegionTrigger {
            on: TriggerEvent::Enter,
            effect: TriggerEffect::Teleport { target },
        }],
        elevation: None,
        ambient_override: None,
        occludes: None,
        anchor: None,
    }
}

#[test]
fn region_validate_rejects_an_invalid_teleport_target() {
    assert!(region_with_teleport(portal_target(f64::NAN, 0.0))
        .validate()
        .is_err());
    assert!(region_with_teleport(portal_target(10.0, 10.0))
        .validate()
        .is_ok());
}

#[test]
fn teleport_effect_round_trips_through_the_engine_wire_shape() {
    let v = json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
        "behavior": "terrain", "cost": 1.0, "enabled": true,
        "triggers": [
            { "on": "enter", "effect": { "type": "teleport",
                "target": { "scene": null, "x": 10.0, "y": 20.0, "elevation": 15.0, "vfx": "11111111-1111-1111-1111-111111111111" } } }
        ]
    });
    assert!(validate_engine("region", Some(&v)).is_ok());
    let n = normalize_engine_opt("region", Some(&v)).unwrap().unwrap();
    assert_eq!(n["triggers"][0]["effect"]["type"], "teleport");
    assert_eq!(n["triggers"][0]["effect"]["target"]["x"], 10.0);
    assert_eq!(n["triggers"][0]["effect"]["target"]["elevation"], 15.0);
    assert_eq!(
        n["triggers"][0]["effect"]["target"]["vfx"],
        "11111111-1111-1111-1111-111111111111"
    );
}

// --- TriggerEffect::PortalChoice validation ---

/// One valid option; `label` is the caller's.
fn portal_option(label: &str) -> PortalOption {
    PortalOption {
        label: label.to_string(),
        target: portal_target(5.0, 5.0),
        reveal_scene: false,
    }
}

/// A `RegionEngine` carrying one `PortalChoice` trigger.
fn region_with_portal_choice(prompt: Option<String>, options: Vec<PortalOption>) -> RegionEngine {
    let mut region = region_with_teleport(portal_target(0.0, 0.0));
    region.triggers = vec![RegionTrigger {
        on: TriggerEvent::Enter,
        effect: TriggerEffect::PortalChoice { prompt, options },
    }];
    region
}

#[test]
fn portal_choice_accepts_one_to_the_option_cap() {
    assert!(region_with_portal_choice(None, vec![portal_option("A")])
        .validate()
        .is_ok());
    let full = (0..MAX_PORTAL_OPTIONS)
        .map(|_| portal_option("A"))
        .collect();
    assert!(region_with_portal_choice(Some("Where?".to_string()), full)
        .validate()
        .is_ok());
}

#[test]
fn portal_choice_rejects_zero_and_over_cap_options() {
    assert!(region_with_portal_choice(None, vec![]).validate().is_err());
    let over = (0..=MAX_PORTAL_OPTIONS)
        .map(|_| portal_option("A"))
        .collect();
    assert!(region_with_portal_choice(None, over).validate().is_err());
}

#[test]
fn portal_choice_rejects_an_empty_or_over_long_label() {
    assert!(region_with_portal_choice(None, vec![portal_option("")])
        .validate()
        .is_err());
    let long = "x".repeat(MAX_PORTAL_LABEL_CHARS + 1);
    assert!(region_with_portal_choice(None, vec![portal_option(&long)])
        .validate()
        .is_err());
    let exact = "x".repeat(MAX_PORTAL_LABEL_CHARS);
    assert!(region_with_portal_choice(None, vec![portal_option(&exact)])
        .validate()
        .is_ok());
}

#[test]
fn portal_choice_rejects_an_invalid_target_and_an_over_long_prompt() {
    let mut bad = portal_option("A");
    bad.target = portal_target(f64::NAN, 0.0);
    assert!(region_with_portal_choice(None, vec![bad])
        .validate()
        .is_err());
    let over_bound = crate::scene::move_exec::MAX_GATE_WALK_COORD + 1.0;
    let mut far = portal_option("A");
    far.target = portal_target(over_bound, 0.0);
    assert!(region_with_portal_choice(None, vec![far])
        .validate()
        .is_err());
    let prompt = "p".repeat(crate::chat::MAX_MESSAGE_CHARS + 1);
    assert!(
        region_with_portal_choice(Some(prompt), vec![portal_option("A")])
            .validate()
            .is_err()
    );
}

#[test]
fn portal_choice_round_trips_and_refuses_unknown_option_keys() {
    let v = json!({
        "shape": { "kind": "rect", "points": [0.0, 0.0, 1.0, 1.0] },
        "behavior": "terrain", "cost": 1.0, "enabled": true,
        "triggers": [
            { "on": "enter", "effect": { "type": "portal_choice", "prompt": "Where to?",
                "options": [
                    { "label": "Cellar", "target": { "x": 3.0, "y": 4.0 }, "reveal_scene": true },
                    { "label": "Unknown", "target": { "x": 1.0, "y": 2.0 } }
                ] } }
        ]
    });
    assert!(validate_engine("region", Some(&v)).is_ok());
    let n = normalize_engine_opt("region", Some(&v)).unwrap().unwrap();
    let effect = &n["triggers"][0]["effect"];
    assert_eq!(effect["type"], "portal_choice");
    assert_eq!(effect["options"][0]["reveal_scene"], true);
    // An omitted flag defaults to hidden.
    assert_eq!(effect["options"][1]["reveal_scene"], false);

    let mut smuggled = v.clone();
    smuggled["triggers"][0]["effect"]["options"][0]["extra"] = json!(1);
    assert!(validate_engine("region", Some(&smuggled)).is_err());
}

/// A base region engine body in the legacy singular wire form; `shape` is replaceable.
fn region_engine_json(shape: serde_json::Value) -> serde_json::Value {
    json!({
        "shape": shape,
        "behavior": "terrain", "cost": 1.0, "enabled": true, "triggers": [],
    })
}

#[test]
fn region_geometry_round_trips_both_wire_forms_byte_identically() {
    // The untagged-union migration-freedom contract: a legacy singular `shape` object and a
    // compound `shape` array each deserialize into `RegionEngine` AND re-serialize to their
    // OWN form — `normalize_engine`'s typed round-trip can never silently rewrite a stored
    // document from one form to the other. This is the server-side half of the wire
    // round-trip the client's generated types also pin.
    let legacy = json!({ "kind": "rect", "points": [0.0, 0.0, 5.0, 5.0] });
    let n = normalize_engine_opt("region", Some(&region_engine_json(legacy.clone())))
        .unwrap()
        .unwrap();
    assert_eq!(
        n["shape"], legacy,
        "the legacy form survives ingress unchanged"
    );

    let compound = json!([
        { "shape": { "kind": "rect", "points": [0.0, 0.0, 5.0, 5.0] }, "hole": false },
        { "shape": { "kind": "circle", "points": [2.0, 2.0, 1.0] }, "hole": true }
    ]);
    let n = normalize_engine_opt("region", Some(&region_engine_json(compound.clone())))
        .unwrap()
        .unwrap();
    assert_eq!(
        n["shape"], compound,
        "the compound form survives ingress unchanged"
    );
}

#[test]
fn region_validate_shape_structure_and_part_bounds() {
    // The ONE structural shape check: an unrecognized kind is rejected at ingress for BOTH
    // wire forms (it would otherwise be stored and silently dropped read-side — the same
    // fail-closed outcome, moved to the earliest boundary).
    assert!(validate_engine(
        "region",
        Some(&region_engine_json(
            json!({ "kind": "hexagon", "points": [] })
        ))
    )
    .is_err());
    assert!(validate_engine(
        "region",
        Some(&region_engine_json(json!([
            { "shape": { "kind": "rect", "points": [0.0, 0.0, 5.0, 5.0] }, "hole": false },
            { "shape": { "kind": "hexagon", "points": [] }, "hole": true }
        ])))
    )
    .is_err());

    // A compound list must declare at least one part and at most MAX_REGION_SHAPE_PARTS.
    assert!(validate_engine("region", Some(&region_engine_json(json!([])))).is_err());
    let over: Vec<serde_json::Value> = (0..=crate::data::engine::MAX_REGION_SHAPE_PARTS)
        .map(|_| json!({ "shape": { "kind": "rect", "points": [0.0, 0.0, 5.0, 5.0] }, "hole": false }))
        .collect();
    assert!(validate_engine("region", Some(&region_engine_json(json!(over)))).is_err());
    let at_cap: Vec<serde_json::Value> = (0..crate::data::engine::MAX_REGION_SHAPE_PARTS)
        .map(|_| json!({ "shape": { "kind": "rect", "points": [0.0, 0.0, 5.0, 5.0] }, "hole": false }))
        .collect();
    assert!(validate_engine("region", Some(&region_engine_json(json!(at_cap)))).is_ok());
}
