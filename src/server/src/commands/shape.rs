//! The shapes (JSON Schema) a caller sees for a command's input and result.

use serde_json::{json, Value};

use super::{CommandEntry, DryRun};

/// The ids a frame carries to match its answer. The server fills them with the call's own id, so a
/// caller never sees them.
pub(crate) const CORRELATION_IDS: [&str; 2] = ["request_id", "intent_id"];

/// The heading that starts the Rust examples in a type's documentation.
const EXAMPLES_HEADING: &str = "# Examples";

/// The shape of a message without fields.
pub(super) fn no_input() -> schemars::Schema {
    schemars::json_schema!({ "type": "object", "properties": {} })
}

/// Cuts every description in `shape` at its examples, which are Rust code and tell a caller
/// nothing. A property that is itself called `description` is an object and is left alone.
fn cut_examples(shape: &mut Value) {
    match shape {
        Value::Object(map) => {
            if let Some(Value::String(text)) = map.get_mut("description") {
                if let Some(at) = text.find(EXAMPLES_HEADING) {
                    text.truncate(at);
                    text.truncate(text.trim_end().len());
                }
            }
            map.values_mut().for_each(cut_examples);
        }
        Value::Array(items) => items.iter_mut().for_each(cut_examples),
        _ => {}
    }
}

/// A generated shape as JSON, with the Rust examples cut out of its descriptions.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::described_shape;
/// use shadowcat::data::command::Operation;
///
/// let shape = described_shape(schemars::schema_for!(Operation));
/// assert!(!shape.to_string().contains("# Examples"));
/// ```
pub fn described_shape(shape: schemars::Schema) -> Value {
    let mut shape = shape.to_value();
    cut_examples(&mut shape);
    shape
}

/// The input shape a program is given for `entry`: the ids that match a frame to its answer are
/// taken out, and a command that changes something gains an optional `dry_run`.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::{entry, tool_input_schema};
///
/// let shape = tool_input_schema(entry("toggle_door").unwrap());
/// assert!(shape["properties"].get("request_id").is_none());
/// assert_eq!(shape["properties"]["dry_run"]["type"], "boolean");
/// ```
pub fn tool_input_schema(entry: &CommandEntry) -> Value {
    let mut shape = described_shape((entry.input)());
    if let Some(properties) = shape.get_mut("properties").and_then(Value::as_object_mut) {
        for id in CORRELATION_IDS {
            properties.remove(id);
        }
        if entry.changes {
            let about = match entry.dry_run {
                DryRun::Supported => {
                    "Run every check and answer what would happen, and save nothing."
                }
                DryRun::NotApplicable => {
                    "This command cannot be tried first. With true it does nothing and says so."
                }
            };
            properties.insert(
                "dry_run".into(),
                json!({
                    "type": "boolean",
                    "default": false,
                    "description": about
                }),
            );
        }
    }
    if let Some(required) = shape.get_mut("required").and_then(Value::as_array_mut) {
        required.retain(|name| !CORRELATION_IDS.iter().any(|id| name == id));
    }
    shape
}
