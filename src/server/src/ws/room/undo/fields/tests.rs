//! `put_back`: single values of a serialized document.

use serde_json::{json, Value};

use super::{put_back, Found};
use crate::data::undo_record::FieldTrace;

/// Puts `/system/value` back, which had gone from `before` to `after`, in a document whose
/// `system` is now `present`. Returns the `system` and what was found.
fn system_back(before: Option<Value>, after: Option<Value>, present: Value) -> (Value, Found) {
    let trace = FieldTrace {
        path: "/system/value".into(),
        before,
        after,
        index: None,
    };
    let mut doc = json!({ "system": present });
    let found = put_back(&mut doc, &trace);
    (doc["system"].take(), found)
}

#[test]
fn put_back_cases() {
    let cases = [
        // Absent and null are two things.
        (
            None,
            Some(json!(5)),
            json!({ "value": 5 }),
            json!({}),
            Found::AsLeft,
        ),
        (
            Some(json!(null)),
            Some(json!(5)),
            json!({ "value": 5 }),
            json!({ "value": null }),
            Found::AsLeft,
        ),
        (
            Some(json!(1)),
            None,
            json!({}),
            json!({ "value": 1 }),
            Found::AsLeft,
        ),
        // Changed since, and back already.
        (
            Some(json!(1)),
            Some(json!(2)),
            json!({ "value": 3 }),
            json!({ "value": 1 }),
            Found::Changed,
        ),
        (
            Some(json!(1)),
            Some(json!(2)),
            json!({ "value": 1 }),
            json!({ "value": 1 }),
            Found::AsLeft,
        ),
        // A list the change began: what others added stays, and it goes when nothing is left.
        (
            None,
            Some(json!(["a"])),
            json!({ "value": ["a", "z"] }),
            json!({ "value": ["z"] }),
            Found::AsLeft,
        ),
        (
            None,
            Some(json!([])),
            json!({ "value": ["z"] }),
            json!({ "value": ["z"] }),
            Found::AsLeft,
        ),
        // An object the change made: what others put into it stays.
        (
            None,
            Some(json!({ "x": 1, "in": { "a": 1 }, "n": null })),
            json!({ "value": { "x": 1, "in": { "a": 1, "z": 1 }, "n": 7 } }),
            json!({ "value": { "in": { "z": 1 }, "n": 7 } }),
            Found::AsLeft,
        ),
        (
            Some(json!(null)),
            Some(json!({ "x": 1 })),
            json!({ "value": { "x": 2, "n": null } }),
            json!({ "value": null }),
            Found::Changed,
        ),
        // What held the value is gone.
        (
            Some(json!(1)),
            Some(json!(2)),
            json!(5),
            json!(5),
            Found::Gone,
        ),
    ];
    for (before, after, present, wanted, found) in cases {
        let case = format!("{before:?} -> {after:?}, now {present}");
        assert_eq!(
            system_back(before, after, present),
            (wanted, found),
            "{case}"
        );
    }
}

#[test]
fn an_embedded_child_goes_and_returns_by_its_id() {
    let child = |id: &str| json!({ "id": id, "name": id });
    let trace = |id: &str, before: Option<Value>, after: Option<Value>, index| FieldTrace {
        path: format!("/embedded/items/{id}"),
        before,
        after,
        index,
    };
    let mut doc = json!({ "embedded": { "items": [child("z"), child("new")] } });
    let added = trace("new", None, Some(child("new")), None);
    let removed = trace("old", Some(child("old")), None, Some(0));
    assert_eq!(put_back(&mut doc, &added), Found::AsLeft);
    assert_eq!(put_back(&mut doc, &removed), Found::AsLeft);
    assert_eq!(doc["embedded"]["items"], json!([child("old"), child("z")]));
    assert_eq!(put_back(&mut doc, &added), Found::Gone);
    assert_eq!(put_back(&mut doc, &removed), Found::AlreadyThere);

    // A value inside a child is found by the child's id, wherever it is now.
    let renamed = FieldTrace {
        path: "/embedded/items/z/name".into(),
        before: Some(json!("before")),
        after: Some(json!("z")),
        index: None,
    };
    assert_eq!(put_back(&mut doc, &renamed), Found::AsLeft);
    assert_eq!(doc["embedded"]["items"][1]["name"], "before");
}
