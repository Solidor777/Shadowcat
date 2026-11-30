//! A switched-off owner token control refuses writes to its override field; a switched-on or
//! absent one allows them.

use super::*;
use crate::data::engine::OwnerTokenControls;

/// A token whose overrides hold a vision list, a movement list and a disposition.
fn token_json() -> serde_json::Value {
    serde_json::json!({
        "engine": { "overrides": { "vision": [], "movement": ["flying"], "disposition": "friendly" } }
    })
}

/// Controls with only vision switched off.
fn vision_off() -> OwnerTokenControls {
    OwnerTokenControls {
        vision: Some(false),
        ..OwnerTokenControls::default()
    }
}

#[test]
fn a_vision_override_write_is_refused_only_when_vision_is_off() {
    let whole = token_json();
    let new = serde_json::json!([{ "kind": "darkvision" }]);
    let path = "/engine/overrides/vision";
    assert!(owner_control_refused(
        "token",
        path,
        false,
        &whole,
        &new,
        &vision_off()
    ));
    for allowed in [
        OwnerTokenControls::default(),
        OwnerTokenControls {
            vision: Some(true),
            ..OwnerTokenControls::default()
        },
    ] {
        assert!(!owner_control_refused(
            "token", path, false, &whole, &new, &allowed
        ));
    }
}

#[test]
fn effects_off_refuses_aura_sound_and_vfx_writes() {
    let whole = token_json();
    let off = OwnerTokenControls {
        effects: Some(false),
        ..OwnerTokenControls::default()
    };
    let new = serde_json::json!({ "radius": 2.0 });
    for field in ["aura", "sound", "vfx"] {
        let path = format!("/engine/overrides/{field}");
        assert!(owner_control_refused(
            "token", &path, false, &whole, &new, &off
        ));
        assert!(!owner_control_refused(
            "token",
            &path,
            false,
            &whole,
            &new,
            &vision_off()
        ));
    }
}

#[test]
fn a_whole_overrides_replace_is_refused_only_when_the_off_field_differs() {
    let whole = token_json();
    let off = OwnerTokenControls {
        movement: Some(false),
        ..OwnerTokenControls::default()
    };
    let mut changed = whole["engine"]["overrides"].clone();
    changed["movement"] = serde_json::json!(["incorporeal"]);
    assert!(owner_control_refused(
        "token",
        "/engine/overrides",
        false,
        &whole,
        &changed,
        &off
    ));
    let mut same = whole["engine"]["overrides"].clone();
    same["vision"] = serde_json::json!([{ "kind": "darkvision" }]);
    assert!(!owner_control_refused(
        "token",
        "/engine/overrides",
        false,
        &whole,
        &same,
        &off
    ));
    // A wholesale `/engine` write that drops the overrides changes movement too.
    let engine = serde_json::json!({});
    assert!(owner_control_refused(
        "token", "/engine", false, &whole, &engine, &off
    ));
}

#[test]
fn other_doc_types_and_untouched_fields_are_never_refused() {
    let whole = token_json();
    let new = serde_json::json!("hostile");
    let all_off = OwnerTokenControls {
        vision: Some(false),
        movement: Some(false),
        disposition: Some(false),
        effects: Some(false),
    };
    assert!(!owner_control_refused(
        "actor",
        "/engine/overrides/disposition",
        false,
        &whole,
        &new,
        &all_off
    ));
    assert!(!owner_control_refused(
        "token",
        "/engine/x",
        false,
        &whole,
        &serde_json::json!(5.0),
        &all_off
    ));
}

#[test]
fn a_created_body_carrying_an_off_control_is_refused() {
    let with = serde_json::json!({ "engine": { "overrides": { "disposition": "hostile" } } });
    let without = serde_json::json!({ "engine": { "overrides": { "disposition": null } } });
    let off = OwnerTokenControls {
        disposition: Some(false),
        ..OwnerTokenControls::default()
    };
    assert!(owner_control_in_body_refused("token", &with, &off));
    assert!(!owner_control_in_body_refused("token", &without, &off));
    assert!(!owner_control_in_body_refused(
        "token",
        &with,
        &OwnerTokenControls::default()
    ));
}
