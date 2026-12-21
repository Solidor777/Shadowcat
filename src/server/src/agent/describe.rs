//! The tool that tells a program what documents and commands look like.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use schemars::{schema_for, JsonSchema};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::agent::result::{parse, refusal};
use crate::commands::{described_shape, entries, tool_input_schema, CallCtx, EntryKind, Refusal};
use crate::data::document::{Document, SchemaDeclaration};
use crate::data::engine::{engine_shape, ENGINE_DOC_TYPES};
use crate::data::repository::Repository;
use crate::ws::handlers::{data_detail, data_reason};

/// The kinds of document that the browser makes and that have no `engine` part.
const WITHOUT_ENGINE: [&str; 1] = ["item"];

/// The input of `describe_shapes`.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct DescribeInput {
    /// The kind of document to describe, such as `token`.
    doc_type: Option<String>,
    /// The command to describe, such as `intent`.
    command: Option<String>,
}

/// What a kind of document looks like.
#[derive(Debug, Serialize)]
struct DocumentShape {
    /// The JSON Schema of every document.
    document: Value,
    /// The JSON Schema of its `engine` part; null when the kind has none, and then it must be left out.
    engine: Option<Value>,
    /// What the world's modules declared for its `system` part.
    system: Vec<SchemaDeclaration>,
}

/// Describes a kind of document or a command, or lists the names of both.
pub(crate) async fn describe(call: &CallCtx<'_>, input: Value) -> Result<Value, Refusal> {
    let invalid = |why: String| refusal("invalid", Some(why));
    match parse(input)? {
        DescribeInput {
            doc_type: None,
            command: None,
        } => {
            let commands = entries().filter(|e| e.kind != EntryKind::Plumbing);
            let doc_types: Vec<_> = ENGINE_DOC_TYPES.iter().chain(&WITHOUT_ENGINE).collect();
            let commands: Vec<_> = commands.map(|e| e.name).collect();
            Ok(json!({ "doc_types": doc_types, "commands": commands }))
        }
        DescribeInput {
            doc_type: Some(doc_type),
            command: None,
        } => {
            let declared = call
                .state
                .repo
                .world_schema_declarations(call.room.world_id);
            let declared = declared.await.map_err(|e| {
                tracing::warn!(error = %e, "the shapes of a world could not be read");
                refusal(data_reason(&e), data_detail(&e))
            })?;
            let shape = DocumentShape {
                document: described_shape(schema_for!(Document)),
                engine: engine_shape(&doc_type).map(described_shape),
                system: declared
                    .into_iter()
                    .filter(|d| d.doc_type == doc_type)
                    .collect(),
            };
            let known = shape.engine.is_some()
                || !shape.system.is_empty()
                || WITHOUT_ENGINE.contains(&doc_type.as_str());
            if !known {
                let why = format!("Nothing is known about documents of the kind {doc_type}.");
                return Err(invalid(why));
            }
            Ok(json!(shape))
        }
        DescribeInput {
            doc_type: None,
            command: Some(command),
        } => {
            let mut offered = entries().filter(|e| e.kind != EntryKind::Plumbing);
            let entry = offered.find(|e| e.name == command);
            let entry = entry.ok_or_else(|| invalid(format!("There is no command {command}.")))?;
            Ok(json!({
                "input": tool_input_schema(entry),
                "result": entry.result.map(|shape| described_shape(shape())),
            }))
        }
        _ => Err(invalid("Give `doc_type` or `command`, not both.".into())),
    }
}
