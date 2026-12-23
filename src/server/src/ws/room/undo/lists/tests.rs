//! `merge_list`: one change to a list taken back while the changes of others stay.

use serde_json::{json, Value};

use super::{merge_list, Merged};

/// `merge_list` for JSON lists.
fn merged(before: Value, after: Value, present: Value) -> Option<Merged> {
    let list = |value: Value| value.as_array().unwrap().clone();
    merge_list(&list(before), &list(after), &list(present))
}

#[test]
fn merge_list_cases() {
    let id = |id: &str, hp: i64| json!({ "id": id, "hp": hp });
    // What the change made of what, what it is now, and what it must be; then whether someone
    // altered the same entry since.
    let cases = [
        // Plain values. "z" is a stranger's, added since.
        (
            json!(["a"]),
            json!(["a", "b"]),
            json!(["a", "b", "z"]),
            json!(["a", "z"]),
            false,
        ),
        (
            json!(["a", "b"]),
            json!(["a"]),
            json!(["a", "z"]),
            json!(["a", "b", "z"]),
            false,
        ),
        (
            json!(["a", "b"]),
            json!(["b"]),
            json!(["z", "b"]),
            json!(["a", "z", "b"]),
            false,
        ),
        (
            json!(["a"]),
            json!(["b"]),
            json!(["z", "b"]),
            json!(["a", "z"]),
            false,
        ),
        // An entry the change added and someone took out since: there is nothing to do.
        (json!([]), json!(["b"]), json!(["z"]), json!(["z"]), false),
        // Numbers stand in their places. Whole numbers are the same however they are stored.
        (
            json!([10, 12, 14]),
            json!([10, 13, 14]),
            json!([11.0, 13.0, 14]),
            json!([11.0, 12, 14]),
            false,
        ),
        // Entries with an id: added, removed, altered.
        (
            json!([id("a", 1)]),
            json!([id("a", 1), id("b", 1)]),
            json!([id("z", 1), id("a", 5), id("b", 1)]),
            json!([id("z", 1), id("a", 5)]),
            false,
        ),
        (
            json!([id("a", 1), id("b", 1)]),
            json!([id("a", 1)]),
            json!([id("z", 1), id("a", 5)]),
            json!([id("z", 1), id("a", 5), id("b", 1)]),
            false,
        ),
        (
            json!([id("a", 1), id("b", 1)]),
            json!([id("a", 1), id("b", 2)]),
            json!([id("b", 2), id("z", 1), id("a", 1)]),
            json!([id("b", 1), id("z", 1), id("a", 1)]),
            false,
        ),
        // The altered entry was altered again, and the added one too.
        (
            json!([id("b", 1)]),
            json!([id("b", 2)]),
            json!([id("b", 3), id("z", 1)]),
            json!([id("b", 1), id("z", 1)]),
            true,
        ),
        (
            json!([]),
            json!([id("b", 2)]),
            json!([id("b", 3)]),
            json!([]),
            true,
        ),
        // The entry the change removed is back with other values.
        (
            json!([id("a", 1), id("b", 1)]),
            json!([id("a", 1)]),
            json!([id("a", 1), id("b", 7)]),
            json!([id("a", 1), id("b", 7)]),
            true,
        ),
        // The change also turned the order round; the order of now stays, with a note.
        (
            json!(["a", "b", "c"]),
            json!(["c", "b", "a", "d"]),
            json!(["c", "b", "a", "d", "e"]),
            json!(["c", "b", "a", "e"]),
            true,
        ),
    ];
    for (before, after, present, wanted, changed_since) in cases {
        let case = format!("{before} -> {after}, now {present}");
        let merged = merged(before, after, present).expect(&case);
        assert_eq!(Value::Array(merged.list), wanted, "{case}");
        assert_eq!(merged.changed_since, changed_since, "{case}");
    }
}

#[test]
fn a_changed_order_a_repeated_entry_and_moved_numbers_cannot_be_merged() {
    let cases = [
        (json!(["a", "b"]), json!(["b", "a"]), json!(["b", "a", "z"])),
        (json!(["a", "a"]), json!(["a"]), json!(["a", "z"])),
        (json!(["a"]), json!(["a", "b", "b"]), json!(["a", "z"])),
        (json!(["a"]), json!(["a", "b"]), json!(["a", "z", "z"])),
        // Numbers whose places changed: a point list moved as a whole since, or one that grew.
        (
            json!([1, 2, 3, 4, 5, 6]),
            json!([1, 2, 9, 10, 5, 6]),
            json!([2, 3, 10, 11, 6, 7]),
        ),
        (json!([1]), json!([1, 2]), json!([1, 2, 3])),
    ];
    for (before, after, present) in cases {
        assert_eq!(merged(before.clone(), after, present), None, "{before}");
    }
}
