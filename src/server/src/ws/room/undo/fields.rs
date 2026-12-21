//! Puts single values of a document back, as the traces of a change name them.

use serde_json::{Map, Value};

use super::lists::merge_list;
use crate::data::command::{pointer_tokens, remove_pointer, set_pointer};
use crate::data::undo_record::{same, FieldTrace};
use crate::data::validation::escape_token;

/// What was at a value's place.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Found {
    /// What the change left there, or already what is to be there.
    AsLeft,
    /// Something else: the value was changed since.
    Changed,
    /// The part of the document that held the value is not there any more. Nothing was written.
    Gone,
    /// An embedded document that the change had removed is there again. Nothing was written.
    AlreadyThere,
}

/// Where a trace's path leads in the document as it is now.
enum Place {
    /// To a value, under this pointer.
    Value(String),
    /// To an embedded document: the pointer of its collection, and its position when it is there.
    Child(String, Option<usize>),
    /// Into an embedded document that is not there.
    Nowhere,
}

/// What the next part of a path names.
enum Next {
    /// A key of a document.
    DocumentKey,
    /// A collection's name.
    Collection,
    /// The id of an embedded document.
    ChildId,
    /// A key inside a plain value.
    ValueKey,
}

/// Follows a trace's path, in which an embedded document is named by its id.
///
/// # Examples
///
/// ```text
/// let place = locate(&doc, "/embedded/items/<id>/name"); // Value("/embedded/items/0/name")
/// ```
fn locate(doc: &Value, path: &str) -> Place {
    let Ok(tokens) = pointer_tokens(path) else {
        return Place::Nowhere;
    };
    let mut pointer = String::new();
    let mut next = Next::DocumentKey;
    for (index, token) in tokens.iter().enumerate() {
        next = match next {
            Next::DocumentKey if token == "embedded" => Next::Collection,
            Next::DocumentKey | Next::ValueKey => Next::ValueKey,
            Next::Collection => Next::ChildId,
            Next::ChildId => {
                let position =
                    doc.pointer(&pointer)
                        .and_then(Value::as_array)
                        .and_then(|children| {
                            children.iter().position(|child| {
                                child.get("id").and_then(Value::as_str) == Some(token)
                            })
                        });
                if index + 1 == tokens.len() {
                    return Place::Child(pointer, position);
                }
                let Some(position) = position else {
                    return Place::Nowhere;
                };
                pointer.push_str(&format!("/{position}"));
                next = Next::DocumentKey;
                continue;
            }
        };
        pointer.push('/');
        pointer.push_str(&escape_token(token));
    }
    Place::Value(pointer)
}

/// The entries of a value that is a list or not there. `None` for any other value.
///
/// # Examples
///
/// ```text
/// assert_eq!(entries(None), Some(&[][..]));
/// ```
fn entries(value: Option<&Value>) -> Option<&[Value]> {
    match value {
        None | Some(Value::Null) => Some(&[]),
        Some(Value::Array(list)) => Some(list),
        Some(_) => None,
    }
}

/// `present` without the keys that a change had filled when it made the object `made`, and whether
/// one of them had another value by now. A key that `made` holds as `null` was not filled.
///
/// # Examples
///
/// ```text
/// let (rest, changed) = without(&present, &made);
/// ```
fn without(present: &Map<String, Value>, made: &Map<String, Value>) -> (Map<String, Value>, bool) {
    let mut rest = present.clone();
    let mut changed = false;
    for (key, filled) in made.iter().filter(|(_, filled)| !filled.is_null()) {
        let Some(now) = present.get(key) else {
            continue;
        };
        if let (false, Value::Object(now), Value::Object(filled)) =
            (same(Some(now), Some(filled)), now, filled)
        {
            let (inner, inner_changed) = without(now, filled);
            changed |= inner_changed;
            if inner.values().any(|value| !value.is_null()) {
                rest.insert(key.clone(), Value::Object(inner));
                continue;
            }
        } else {
            changed |= !same(Some(now), Some(filled));
        }
        rest.remove(key);
    }
    (rest, changed)
}

/// What a value is to be, given what it was before a change, what the change made of it and what it
/// is now, and whether someone had changed the same thing since.
///
/// # Examples
///
/// ```text
/// let (value, changed) = value_back(field.before.as_ref(), field.after.as_ref(), now.as_ref());
/// ```
fn value_back(
    before: Option<&Value>,
    after: Option<&Value>,
    now: Option<&Value>,
) -> (Option<Value>, bool) {
    if same(now, before) || same(now, after) {
        return (before.cloned(), false);
    }
    if let (Some(Value::Array(present)), Some(old), Some(new)) =
        (now, entries(before), entries(after))
    {
        if let Some(merged) = merge_list(old, new, present) {
            let gone = merged.list.is_empty() && !matches!(before, Some(Value::Array(_)));
            let value = if gone {
                before.cloned()
            } else {
                Some(Value::Array(merged.list))
            };
            return (value, merged.changed_since);
        }
    }
    let made_whole = matches!(before, None | Some(Value::Null));
    if let (true, Some(Value::Object(made)), Some(Value::Object(present))) =
        (made_whole, after, now)
    {
        let (rest, changed) = without(present, made);
        if rest.values().any(|value| !value.is_null()) {
            return (Some(Value::Object(rest)), changed);
        }
        return (before.cloned(), changed);
    }
    (before.cloned(), true)
}

/// Puts one traced value back into `doc`, a serialized document, and says what was there.
///
/// Take the traces of added parts before those of removed ones: the position of a removed embedded
/// document counts the others as they were.
///
/// # Examples
///
/// ```text
/// let found = put_back(&mut wanted, &trace);
/// ```
pub(super) fn put_back(doc: &mut Value, trace: &FieldTrace) -> Found {
    let (before, after) = (trace.before.as_ref(), trace.after.as_ref());
    let pointer = match locate(doc, &trace.path) {
        Place::Nowhere => return Found::Gone,
        Place::Value(pointer) => pointer,
        Place::Child(collection, position) => {
            return child_back(doc, trace, &collection, position);
        }
    };
    let now = doc.pointer(&pointer).cloned();
    let (value, changed) = value_back(before, after, now.as_ref());
    let written = match value {
        Some(value) => set_pointer(doc, &pointer, value),
        None => remove_pointer(doc, &pointer),
    };
    match written {
        Err(_) => Found::Gone,
        Ok(()) if changed => Found::Changed,
        Ok(()) => Found::AsLeft,
    }
}

/// `put_back` for an embedded document that the change added or removed.
///
/// # Examples
///
/// ```text
/// let found = child_back(doc, trace, "/embedded/items", Some(2));
/// ```
fn child_back(
    doc: &mut Value,
    trace: &FieldTrace,
    collection: &str,
    position: Option<usize>,
) -> Found {
    let Some(child) = &trace.before else {
        let children = doc.pointer_mut(collection).and_then(Value::as_array_mut);
        let (Some(children), Some(position)) = (children, position) else {
            return Found::Gone;
        };
        let removed = children.remove(position);
        return if same(Some(&removed), trace.after.as_ref()) {
            Found::AsLeft
        } else {
            Found::Changed
        };
    };
    if position.is_some() {
        return Found::AlreadyThere;
    }
    if !doc.pointer(collection).is_some_and(Value::is_array)
        && set_pointer(doc, collection, Value::Array(Vec::new())).is_err()
    {
        return Found::Gone;
    }
    if let Some(children) = doc.pointer_mut(collection).and_then(Value::as_array_mut) {
        let at = trace.index.unwrap_or(u32::MAX) as usize;
        children.insert(at.min(children.len()), child.clone());
    }
    Found::AsLeft
}

#[cfg(test)]
mod tests;
