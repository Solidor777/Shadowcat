//! Puts the entries of a list back that one change had added, removed or altered, and leaves what
//! other changes did to the same list since.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::data::command::values_semantically_eq;

/// A list after `merge_list`.
#[derive(Debug, PartialEq)]
pub(crate) struct Merged {
    /// The entries.
    pub(crate) list: Vec<Value>,
    /// Whether an entry the change had altered or added was altered again since.
    pub(crate) changed_since: bool,
}

/// The largest whole number up to which every integer has an exact `f64`.
const EXACT_IN_F64: f64 = 9_007_199_254_740_992.0;

/// Writes `value` to `out` so that two values give the same text exactly when
/// `values_semantically_eq` finds them equal: keys in order, and a whole number without a fraction
/// however it is stored.
///
/// # Examples
///
/// ```text
/// canonical(&json!({ "b": 1, "a": 1.0 }), &mut out); // {"a":1,"b":1}
/// ```
fn canonical(value: &Value, out: &mut String) {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            out.push('{');
            for key in keys {
                out.push_str(&Value::from(key.as_str()).to_string());
                out.push(':');
                canonical(&map[key], out);
                out.push(',');
            }
            out.push('}');
        }
        Value::Array(list) => {
            out.push('[');
            for entry in list {
                canonical(entry, out);
                out.push(',');
            }
            out.push(']');
        }
        Value::Number(number) => match number.as_f64() {
            Some(float)
                if number.is_f64() && float.fract() == 0.0 && float.abs() <= EXACT_IN_F64 =>
            {
                out.push_str(&(float as i64).to_string());
            }
            _ => out.push_str(&number.to_string()),
        },
        other => out.push_str(&other.to_string()),
    }
}

/// What makes an entry the same entry in two lists: its `id` for an object that has one, else its
/// whole value.
///
/// # Examples
///
/// ```text
/// assert_eq!(name_of(&json!({ "id": "a", "hp": 1 })), name_of(&json!({ "id": "a", "hp": 2 })));
/// ```
fn name_of(entry: &Value) -> String {
    let mut out = String::new();
    match entry.as_object().and_then(|object| object.get("id")) {
        Some(id) => {
            out.push_str("id ");
            canonical(id, &mut out);
        }
        None => canonical(entry, &mut out),
    }
    out
}

/// The names of a list's entries, in order. `None` when an entry is in it twice.
///
/// # Examples
///
/// ```text
/// assert!(names_of(&[json!(1), json!(1)]).is_none());
/// ```
fn names_of(list: &[Value]) -> Option<Vec<String>> {
    let names: Vec<String> = list.iter().map(name_of).collect();
    let different: HashSet<&String> = names.iter().collect();
    (different.len() == names.len()).then_some(names)
}

/// The `present` list with one change to it taken back, which had turned `before` into `after`.
///
/// When every entry of the three lists is an object with an `id`, or every entry is a string,
/// entries are matched by that id or that string:
///
/// - an entry the change added goes out;
/// - an entry it removed goes in again, right after the nearest entry that stood before it and is
///   still there, else first;
/// - an entry it altered gets its old value;
/// - every other entry stays as it is and where it is.
///
/// Any other list, of numbers say, means something by the places of its entries: a point list, a
/// set of scores. It is merged place by place, and only when the change replaced entries in their
/// places and the list still has its length.
///
/// `None` when the lists cannot be matched entry by entry: the change only changed the order, a
/// list holds an entry twice, or an entry the change replaced was replaced again since.
///
/// # Examples
///
/// ```text
/// // The change added "b"; someone else added "c" since.
/// let merged = merge_list(&[json!("a")], &[json!("a"), json!("b")], &present)?;
/// ```
pub(crate) fn merge_list(before: &[Value], after: &[Value], present: &[Value]) -> Option<Merged> {
    let lists = [before, after, present];
    let all = |test: fn(&Value) -> bool| lists.iter().all(|list| list.iter().all(test));
    let has_id = |entry: &Value| {
        entry
            .as_object()
            .is_some_and(|object| object.contains_key("id"))
    };
    if !all(has_id) && !all(Value::is_string) {
        return merge_in_place(before, after, present);
    }
    let (old_names, new_names, now_names) =
        (names_of(before)?, names_of(after)?, names_of(present)?);
    let old: HashMap<&String, &Value> = old_names.iter().zip(before).collect();
    let new: HashMap<&String, &Value> = new_names.iter().zip(after).collect();

    let mut changed_since = false;
    let mut touched = old_names.iter().any(|name| !new.contains_key(name));
    let mut names: Vec<&String> = Vec::with_capacity(present.len());
    let mut list: Vec<Value> = Vec::with_capacity(present.len());
    for (name, made) in &new {
        let altered = match old.get(name) {
            Some(was) => !values_semantically_eq(was, made),
            None => true,
        };
        touched |= altered;
        changed_since |= altered && old.contains_key(name) && !now_names.contains(name);
    }
    if !touched && !before.is_empty() {
        return None;
    }
    // The entries the change kept, in its order and in the old one: the change turned the order
    // round too, and the merge keeps the order of now.
    let kept_old = old_names.iter().filter(|name| new.contains_key(name));
    let kept_new = new_names.iter().filter(|name| old.contains_key(name));
    changed_since |= !kept_old.eq(kept_new);
    for (name, entry) in now_names.iter().zip(present) {
        let value = match (old.get(name), new.get(name)) {
            (was, Some(made)) => {
                let altered = was.is_none_or(|was| !values_semantically_eq(was, made));
                changed_since |= altered && !values_semantically_eq(entry, made);
                match was {
                    None => continue,
                    Some(was) if altered => (*was).clone(),
                    Some(_) => entry.clone(),
                }
            }
            _ => entry.clone(),
        };
        names.push(name);
        list.push(value);
    }
    for (index, (name, entry)) in old_names.iter().zip(before).enumerate() {
        if new.contains_key(name) {
            continue;
        }
        // Someone put the entry back since: theirs stays.
        if let Some(at) = names.iter().position(|there| *there == name) {
            changed_since |= !values_semantically_eq(&list[at], entry);
            continue;
        }
        let at = old_names[..index]
            .iter()
            .rev()
            .find_map(|earlier| names.iter().position(|there| *there == earlier))
            .map_or(0, |position| position + 1);
        names.insert(at, name);
        list.insert(at, entry.clone());
    }
    Some(Merged {
        list,
        changed_since,
    })
}

/// `merge_list` for a list whose entries mean something by their places: each entry the change
/// replaced gets its old value, and the others stay as they are now. `None` when the lengths differ
/// or an entry the change replaced holds something else now.
///
/// # Examples
///
/// ```text
/// // Scores: the change made the second 13; someone made the first 11 since.
/// let merged = merge_in_place(&[json!(10), json!(12)], &[json!(10), json!(13)], &present)?;
/// ```
fn merge_in_place(before: &[Value], after: &[Value], present: &[Value]) -> Option<Merged> {
    if before.len() != after.len() || present.len() != after.len() {
        return None;
    }
    let mut list = present.to_vec();
    for (index, (was, made)) in before.iter().zip(after).enumerate() {
        if values_semantically_eq(was, made) {
            continue;
        }
        if !values_semantically_eq(&present[index], made) {
            return None;
        }
        list[index] = was.clone();
    }
    Some(Merged {
        list,
        changed_since: false,
    })
}

#[cfg(test)]
mod tests;
