//! What a tool call answers, and how a long answer is handed over in parts.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::sync::Arc;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::agent::session::AgentSession;
use crate::commands::Refusal;
use crate::data::command::{Command, Operation};
use crate::ws::protocol::ServerMsg;
use crate::ws::protocol::TabImage;

/// The most bytes of an answer that are sent at once. A program that is a language model reads
/// everything it is sent, so a very long answer would push the rest of its work out of view.
const PART_BYTES: usize = 60_000;

/// The answer of a call that was carried out.
///
/// # Examples
///
/// ```
/// use shadowcat::agent::result::CallResult;
///
/// let answer = CallResult {
///     call_id: uuid::Uuid::nil(),
///     commands: vec![],
///     reply: None,
///     data: None,
///     image: None,
///     dry_run: None,
/// };
/// assert_eq!(serde_json::to_value(answer).unwrap()["commands"], serde_json::json!([]));
/// ```
#[derive(Debug, Serialize)]
pub struct CallResult {
    /// The call's own id.
    pub call_id: Uuid,
    /// Every change the call made, as its GM may see it: its own, then what followed from it.
    pub commands: Vec<Command>,
    /// The frame that answers this call, when the command has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<Box<ServerMsg>>,
    /// What an operation that only the door has read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    /// The picture a tab's tool made. It is sent beside the answer's text, not in it.
    #[serde(skip)]
    pub image: Option<TabImage>,
    /// What the call would do, when it was a dry run.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dry_run: Option<DryRunReport>,
}

/// What a call would do, found out without doing it.
///
/// # Examples
///
/// ```
/// use shadowcat::agent::result::DryRunReport;
///
/// let none = serde_json::to_value(DryRunReport::default()).unwrap();
/// assert_eq!(none, serde_json::json!({ "applies": false }));
/// ```
#[derive(Debug, Default, Serialize)]
pub struct DryRunReport {
    /// Whether the command can be tried this way. False means that nothing was checked either.
    pub applies: bool,
    /// The operations of each change the call would save, in order.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub would_change: Vec<Vec<Operation>>,
    /// The kinds of message the members would be sent that are no saved change.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub would_send: Vec<String>,
    /// What the server would do after that.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub follow_on: Vec<String>,
    /// In what the real call can differ.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
}

/// The input of `read_rest`.
///
/// # Examples
///
/// ```
/// use shadowcat::agent::result::ReadRestInput;
///
/// let input = serde_json::json!({ "call_id": uuid::Uuid::nil(), "offset": 60000 });
/// let input: ReadRestInput = serde_json::from_value(input).unwrap();
/// assert_eq!(input.offset, 60_000);
/// ```
#[derive(Debug, Deserialize, JsonSchema)]
pub struct ReadRestInput {
    /// The call whose answer was cut.
    pub call_id: Uuid,
    /// Where to read on, in bytes. The last line of the part before names it.
    pub offset: usize,
}

/// The text a program is sent for `answer`. A long one is cut, and `session` keeps the whole for
/// `read_rest`.
pub(crate) fn answer_text(session: &AgentSession, answer: &CallResult) -> Result<String, Refusal> {
    let whole = serde_json::to_string(answer).map_err(|error| {
        tracing::error!(%error, "the answer of a tool call could not be written");
        refusal("internal", None)
    })?;
    if whole.len() <= PART_BYTES {
        return Ok(whole);
    }
    let first = part(&whole, answer.call_id, 0)?;
    session.keep_answer(answer.call_id, Arc::from(whole));
    Ok(first)
}

/// The next part of an answer that was cut.
pub(crate) fn read_rest(session: &AgentSession, input: Value) -> Result<String, Refusal> {
    let ReadRestInput { call_id, offset } = parse(input)?;
    let whole = session.kept_answer(call_id).ok_or_else(|| {
        let why =
            "No cut answer of this call is kept. At most the last four are, and fewer when they \
             are very large; call the tool again.";
        refusal("not_found", Some(why.into()))
    })?;
    part(&whole, call_id, offset)
}

/// The part of `whole` that starts at `offset`. When more follows, a last line says how to get it;
/// the answer itself is JSON on one line, so that line is easy to tell apart.
fn part(whole: &str, call_id: Uuid, offset: usize) -> Result<String, Refusal> {
    let Some(rest) = whole.get(offset..) else {
        let why = format!("There is no part that starts at byte {offset}.");
        return Err(refusal("invalid", Some(why)));
    };
    if rest.len() <= PART_BYTES {
        return Ok(rest.into());
    }
    let mut length = PART_BYTES;
    while !rest.is_char_boundary(length) {
        length -= 1;
    }
    let end = offset + length;
    let next = json!({ "call_id": call_id, "offset": end });
    Ok(format!(
        "{}\n[Cut at byte {end} of {}. For the rest, call read_rest with {next}]",
        &rest[..length],
        whole.len(),
    ))
}

/// Reads the input of an operation that only the door has.
pub(crate) fn parse<T: serde::de::DeserializeOwned>(input: Value) -> Result<T, Refusal> {
    serde_json::from_value(input).map_err(|e| refusal("invalid", Some(e.to_string())))
}

/// A refusal for `reason`.
pub(crate) fn refusal(reason: &str, detail: Option<String>) -> Refusal {
    Refusal {
        reason: reason.into(),
        detail,
    }
}
