use std::path::Path;

use serde_json::{json, Value};

use super::*;
use crate::ws::protocol::wire_samples::CLIENT_FRAMES;
use crate::ws::protocol::ClientMsg;

/// Each message's entry is called what the frame's `type` tag says.
#[test]
fn entry_names_are_the_wire_tags() {
    for sample in CLIENT_FRAMES {
        let msg: ClientMsg = serde_json::from_str(sample).expect(sample);
        let frame: Value = serde_json::from_str(sample).unwrap();
        assert_eq!(frame["type"], message_name(&msg));
        assert!(entry(message_name(&msg)).is_some());
    }
}

/// A caller is not asked for the ids the server fills in, and may ask for a dry run.
#[test]
fn tool_shapes_hide_the_correlation_ids() {
    let shape = tool_input_schema(entry("toggle_door").unwrap());
    assert!(shape["properties"].get("request_id").is_none());
    assert!(!shape["required"]
        .as_array()
        .unwrap()
        .contains(&json!("request_id")));
    assert_eq!(shape["properties"]["wall_id"]["format"], "uuid");
    assert_eq!(shape["properties"]["dry_run"]["type"], "boolean");
    let read = tool_input_schema(entry("search").unwrap());
    assert!(read["properties"].get("dry_run").is_none());
}

/// The nested types keep their documentation, without the Rust examples in it.
#[test]
fn shapes_describe_their_types_without_rust_examples() {
    let shape = tool_input_schema(entry("intent").unwrap());
    let text = shape["$defs"]["Operation"]["description"].as_str().unwrap();
    assert!(text.starts_with("A single operation"), "{text}");
    assert!(!shape.to_string().contains("# Examples"));
}

/// Writes the list beside the generated TypeScript types, where a stale copy shows as a change.
#[test]
fn export_command_list() {
    let mut list: Vec<Value> = entries()
        .iter()
        .map(|e| {
            json!({
                "name": e.name,
                "about": e.about,
                "input": tool_input_schema(e),
                "result": e.result.map(|shape| described_shape(shape())),
                "changes": e.changes,
                "runs_on": e.runs_on,
                "dry_run": e.dry_run,
                "kind": e.kind,
            })
        })
        .collect();
    list.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("types")
        .join("generated")
        .join("commands.json");
    let text = serde_json::to_string_pretty(&list).unwrap() + "\n";
    std::fs::write(path, text).unwrap();
}
