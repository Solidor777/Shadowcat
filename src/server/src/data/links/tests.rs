//! Tests of the table of links.

use serde_json::{json, Value};
use uuid::Uuid;

use super::{links_of, Link, LinkTarget, LINK_TABLE};
use crate::data::document::Document;
use crate::data::engine::ENGINE_DOC_TYPES;
use crate::test_ids::test_uuid;

/// A document of `doc_type` with this engine body and these embedded documents.
fn doc(doc_type: &str, engine: Value, embedded: Value) -> Document {
    serde_json::from_value(json!({
        "id": test_uuid(1),
        "scope": { "kind": "world", "world_id": test_uuid(2) },
        "doc_type": doc_type,
        "schema_version": 1,
        "engine": engine,
        "embedded": embedded,
        "system": { "actor_id": test_uuid(99) },
        "created_at": 0,
        "updated_at": 0
    }))
    .unwrap()
}

/// A link to a document at `field` below `engine`.
fn to_doc(field: &str, id: Uuid) -> Link {
    Link {
        field: format!("/engine/{field}"),
        to: LinkTarget::Document(id),
    }
}

/// A link to a file at `field` below `engine`.
fn to_file(field: &str, id: Uuid) -> Link {
    Link {
        field: format!("/engine/{field}"),
        to: LinkTarget::Asset(id),
    }
}

#[test]
fn every_engine_type_is_listed() {
    let listed: Vec<&str> = LINK_TABLE.iter().map(|(name, _)| *name).collect();
    for doc_type in ENGINE_DOC_TYPES {
        assert!(listed.contains(doc_type), "{doc_type} has no row");
    }
    assert_eq!(listed.len(), ENGINE_DOC_TYPES.len());
}

#[test]
fn the_links_of_each_type() {
    let (a, b, c) = (test_uuid(10), test_uuid(11), test_uuid(12));
    let pictures = json!({ "kind": "image", "asset": a });
    let frames = json!({ "kind": "animated", "source": { "type": "frames", "frames": [b] } });
    let faces = json!({ "kind": "faces", "faces": { "up": { "kind": "image", "asset": a } } });
    let cases: Vec<(&str, Value, Vec<Link>)> = vec![
        (
            "token",
            json!({ "actor_id": c, "visual": pictures, "overrides": {
                "visual": frames, "sound": { "asset": b }, "vfx": { "asset": c } } }),
            vec![
                to_doc("actor_id", c),
                to_file("visual/asset", a),
                to_file("overrides/sound/asset", b),
                to_file("overrides/vfx/asset", c),
                to_file("overrides/visual/source/frames/0", b),
            ],
        ),
        (
            "actor",
            json!({ "visual": faces, "sound": { "asset": b }, "vfx": { "asset": "a-built-in" } }),
            vec![
                to_file("visual/faces/up/asset", a),
                to_file("sound/asset", b),
            ],
        ),
        (
            "scene",
            json!({ "background": a, "levels": [{ "background": b }], "backgroundAudio": [
                { "kind": "sound", "asset": a }, { "kind": "playlist", "playlist": c }] }),
            vec![
                to_file("background", a),
                to_file("levels/0/background", b),
                to_file("backgroundAudio/0/asset", a),
                to_doc("backgroundAudio/1/playlist", c),
            ],
        ),
        (
            "region",
            json!({ "anchor": { "token": a }, "triggers": [
                { "effect": { "target": { "scene": b } } },
                { "effect": { "options": [{ "target": { "scene": c } }] } }] }),
            vec![
                to_doc("anchor/token", a),
                to_doc("triggers/0/effect/target/scene", b),
                to_doc("triggers/1/effect/options/0/target/scene", c),
            ],
        ),
        (
            "combat",
            json!({ "scene_id": a, "turn": b, "order": [c] }),
            vec![
                to_doc("scene_id", a),
                to_doc("turn", b),
                to_doc("order/0", c),
            ],
        ),
        (
            "combatant",
            json!({ "kind": { "token_id": a, "actor_id": b }, "group": c }),
            vec![
                to_doc("kind/token_id", a),
                to_doc("kind/actor_id", b),
                to_doc("group", c),
            ],
        ),
        (
            "effect",
            json!({ "origin": { "source": a } }),
            vec![to_doc("origin/source", a)],
        ),
        (
            "world-settings",
            json!({ "activeScene": a }),
            vec![to_doc("activeScene", a)],
        ),
        (
            "playlist",
            json!({ "tracks": [{ "asset": a }] }),
            vec![to_file("tracks/0/asset", a)],
        ),
        (
            "dice-settings",
            json!({ "sound": a }),
            vec![to_file("sound", a)],
        ),
        (
            "note",
            json!({ "kind": { "kind": "image", "asset_id": a }, "body": [
                { "kind": "secret", "content": [
                    { "kind": "doc_link", "target": { "kind": "token", "token_id": b } }] },
                { "kind": "link_preview", "image_asset_id": c }] }),
            vec![
                to_file("kind/asset_id", a),
                to_file("body/1/image_asset_id", c),
                to_doc("body/0/content/0/target/token_id", b),
            ],
        ),
        (
            "table",
            json!({ "rows": [{ "results": [
                { "kind": "doc", "target": { "kind": "doc", "doc_id": a } },
                { "kind": "draw", "table_id": b },
                { "kind": "image", "asset_id": c }] }] }),
            vec![
                to_file("rows/0/results/2/asset_id", c),
                to_doc("rows/0/results/0/target/doc_id", a),
                to_doc("rows/0/results/1/table_id", b),
            ],
        ),
        ("wall", json!({ "actor_id": a }), vec![]),
    ];
    for (doc_type, engine, wanted) in cases {
        let found = links_of(&doc(doc_type, engine, json!({})));
        assert_eq!(found, wanted, "{doc_type}");
    }

    // The owner of every document, and what an embedded document holds, under its id.
    let child = doc(
        "actor",
        json!({ "visual": { "kind": "image", "asset": a } }),
        json!({}),
    );
    let mut child = serde_json::to_value(child).unwrap();
    child["id"] = json!(b);
    let mut token = doc("token", json!({}), json!({ "actor": [child] }));
    token.owner = Some(c);
    assert_eq!(
        links_of(&token),
        vec![
            Link {
                field: "/owner".to_string(),
                to: LinkTarget::User(c),
            },
            Link {
                field: format!("/embedded/actor/{b}/engine/visual/asset"),
                to: LinkTarget::Asset(a),
            },
        ]
    );
}
