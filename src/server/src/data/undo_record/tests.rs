use super::*;
use serde_json::json;

/// An entry of a trace.
fn entry(
    path: &str,
    before: Option<Value>,
    after: Option<Value>,
    index: Option<u32>,
) -> FieldTrace {
    FieldTrace {
        path: path.into(),
        before,
        after,
        index,
    }
}

#[test]
fn an_absent_key_and_a_null_key_differ() {
    let after = json!({ "a": { "b": 1 } });
    for (before, held) in [
        (json!({ "a": {} }), None),
        (json!({ "a": { "b": null } }), Some(Value::Null)),
    ] {
        let fields = trace(&before, &after);
        assert_eq!(fields.len(), 1);
        assert_eq!(
            (fields[0].path.as_str(), &fields[0].before),
            ("/a/b", &held)
        );
        // The event log holds the record as JSON, where both could read as `null`.
        let stored = serde_json::to_string(&fields).unwrap();
        let read: Vec<FieldTrace> = serde_json::from_str(&stored).unwrap();
        assert_eq!(read, fields);
    }
}

#[test]
fn an_object_made_on_the_way_is_one_entry() {
    let made = json!({ "light": 1 });
    let after = json!({ "overrides": made });
    assert_eq!(
        trace(&json!({ "overrides": null }), &after),
        [entry("/overrides", Some(Value::Null), Some(made), None)]
    );
}

#[test]
fn an_embedded_child_is_named_by_its_id() {
    let item = |id: &str, hp: i32| json!({ "id": id, "doc_type": "item", "system": { "hp": hp } });
    let list = |items: &[Value]| json!({ "embedded": { "items": items } });
    let before = list(&[item("a", 1), item("b", 1), item("c", 1)]);
    let after = list(&[item("b", 2), item("c", 1), item("d", 1)]);
    assert_eq!(
        trace(&before, &after),
        [
            entry("/embedded/items/a", Some(item("a", 1)), None, Some(0)),
            entry(
                "/embedded/items/b/system/hp",
                Some(json!(1)),
                Some(json!(2)),
                None
            ),
            entry("/embedded/items/d", None, Some(item("d", 1)), Some(2)),
        ]
    );

    // The first child of a collection that was not there, and a new order of the same children.
    assert_eq!(
        trace(&json!({ "embedded": {} }), &list(&[item("a", 1)])),
        [entry(
            "/embedded/items/a",
            None,
            Some(item("a", 1)),
            Some(0)
        )]
    );
    let turned = list(&[item("c", 1), item("b", 1), item("a", 1)]);
    let whole = trace(&before, &turned);
    assert_eq!(whole.len(), 1);
    assert_eq!(whole[0].path, "/embedded/items");
}

#[test]
fn a_value_worked_out_from_others_is_left_out() {
    let note = |source: &str, at: i64| {
        json!({
            "doc_type": "note", "updated_at": at, "parent_id": null,
            "engine": { "source": source, "body": [source] },
        })
    };
    let source = entry(
        "/engine/source",
        Some(json!("old")),
        Some(json!("new")),
        None,
    );
    assert_eq!(trace(&note("old", 1), &note("new", 2)), [source]);
}

#[test]
fn changes_between_turns_one_into_the_other() {
    let item = |id: &str, hp: i32| json!({ "id": id, "updated_at": hp, "system": { "hp": hp } });
    let doc = |system: Value, items: &[Value]| json!({ "updated_at": items.len(), "system": system, "embedded": { "items": items } });
    let from = doc(
        json!({ "a/b": 1, "gone": 2, "list": [1] }),
        &[item("a", 1), item("b", 1)],
    );
    let same_children = doc(
        json!({ "a/b": 5, "null": null, "list": [] }),
        &[item("a", 1), item("b", 2)],
    );
    let other_children = doc(json!({ "a/b": 1, "gone": 2, "list": [1] }), &[item("b", 1)]);
    let cases = [
        (
            same_children,
            vec![
                "/system/a~1b",
                "/system/gone",
                "/system/list",
                "/system/null",
                "/embedded/items/1/system/hp",
            ],
        ),
        (other_children, vec!["/embedded/items"]),
        (from.clone(), vec![]),
    ];
    for (target, paths) in cases {
        let changes = changes_between(&from, &target);
        let mut written: Vec<&str> = changes.iter().map(|change| change.path.as_str()).collect();
        let mut wanted = paths;
        written.sort_unstable();
        wanted.sort_unstable();
        assert_eq!(written, wanted);
        let mut result = from.clone();
        for change in &changes {
            crate::data::command::apply_field_change(&mut result, change).unwrap();
        }
        assert_eq!(changes_between(&result, &target), []);
    }
}
