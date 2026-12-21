//! The tools the door offers, and one call of a tool.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::sync::{Arc, LazyLock};

use rmcp::model::{Tool, ToolAnnotations};
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::agent::auth::gm_of;
use crate::agent::events;
use crate::agent::result::{answer_text, parse, read_rest, refusal, CallResult};
use crate::agent::session::AgentSession;
use crate::commands::call::{in_call, CallReport, CallScope};
use crate::commands::{
    dispatch, entries, tool_input_schema, CallCtx, CommandEntry, EntryKind, Outcome, Refusal,
    RunsOn, CORRELATION_IDS,
};
use crate::data::permission::filter_for_caller;
use crate::data::DataError;
use crate::http::error::AppError;
use crate::http::AppState;
use crate::ws::conn::client_frame::parse_client_msg;
use crate::ws::handlers::{data_detail, data_reason};
use crate::ws::protocol::ServerMsg;
use crate::ws::time::now_millis;

/// A command the door offers.
struct Offered {
    /// Its entry in the list.
    entry: &'static CommandEntry,
    /// How the door describes it.
    tool: Tool,
    /// The field of its message that matches an answer to its call; the call's id goes there.
    id_field: Option<&'static str>,
}

/// Every command the door offers. Describing them walks every message type, so it is done once.
static OFFERED: LazyLock<Vec<Offered>> = LazyLock::new(|| {
    entries()
        .filter(|e| e.kind != EntryKind::Plumbing && e.runs_on == RunsOn::Server)
        .map(offer)
        .collect()
});

/// Describes `entry` for the door.
fn offer(entry: &'static CommandEntry) -> Offered {
    let shape = match tool_input_schema(entry) {
        Value::Object(shape) => shape,
        _ => Map::new(),
    };
    let own = (entry.input)();
    let fields = own.get("properties").and_then(Value::as_object);
    let hints = ToolAnnotations::new()
        .read_only(!entry.changes)
        .open_world(false);
    Offered {
        entry,
        tool: Tool::new(entry.name, entry.about, Arc::new(shape)).with_annotations(hints),
        id_field: CORRELATION_IDS
            .into_iter()
            .find(|id| fields.is_some_and(|f| f.contains_key(*id))),
    }
}

/// The tools a program is told about.
pub(crate) fn list() -> Vec<Tool> {
    OFFERED.iter().map(|o| o.tool.clone()).collect()
}

/// Calls the tool `name` and writes its answer as the text the program is sent.
pub(crate) async fn answer(
    state: &AppState,
    session: &Arc<AgentSession>,
    name: &str,
    input: Value,
) -> Result<String, Refusal> {
    // Its answer is a piece of another call's text, so it is no `CallResult`.
    if name == "read_rest" {
        return read_rest(session, input);
    }
    let result = call_tool(state, session, name, input).await?;
    answer_text(session, &result)
}

/// Calls the tool `name` for the program of `session`, with the rights its GM has now.
///
/// The work runs as a task of its own: a program that hangs up does not stop a change half way, when
/// it is stored and the room has not been told.
///
/// # Errors
///
/// The refusal, when the tool does not exist, the input does not fit, the command refuses, or the
/// session ended before the answer. A change that was made stays made.
///
/// # Examples
///
/// ```no_run
/// use std::sync::Arc;
/// use shadowcat::agent::session::AgentSession;
/// use shadowcat::agent::tools::call_tool;
/// use shadowcat::http::AppState;
///
/// async fn find(state: &AppState, session: &Arc<AgentSession>) {
///     let input = serde_json::json!({ "query": "lantern", "limit": 5 });
///     let found = call_tool(state, session, "search", input).await.unwrap();
///     assert!(found.reply.is_some());
/// }
/// ```
pub async fn call_tool(
    state: &AppState,
    session: &Arc<AgentSession>,
    name: &str,
    input: Value,
) -> Result<CallResult, Refusal> {
    let Some(offered) = OFFERED.iter().find(|o| o.entry.name == name) else {
        let why = format!("There is no tool called {name}.");
        return Err(refusal("unknown_tool", Some(why)));
    };
    let scope = Arc::new(CallScope::new(session.clone()));
    let work = run(state.clone(), scope.clone(), offered, input);
    let done = tokio::spawn(in_call(scope, work)).await;
    // The rights were read when the call began. They or the key can be gone since, and then the
    // answer is not for this program any more.
    if session.has_ended() {
        let why = "The key was revoked or its owner is no longer a GM here. \
                   A change this call began may have been saved.";
        return Err(refusal("forbidden", Some(why.into())));
    }
    done.unwrap_or_else(|error| {
        tracing::error!(%error, tool = name, "a tool call failed");
        Err(refusal("internal", None))
    })
}

/// Does the work of one call.
async fn run(
    state: AppState,
    scope: Arc<CallScope>,
    offered: &'static Offered,
    input: Value,
) -> Result<CallResult, Refusal> {
    let session = &scope.session;
    let rooms = &state.ws.rooms;
    let room = rooms.get_or_create(state.repo.as_ref(), session.world);
    let room = room.await.map_err(of_the_store)?;
    let room = room.ok_or_else(|| refusal("forbidden", None))?;
    let rights = gm_of(&state, session.user, Some(session.world)).await;
    let (_, ctx) = rights.map_err(|e| match e {
        AppError::Unauthorized | AppError::Forbidden => refusal("forbidden", None),
        _ => refusal("internal", None),
    })?;
    let call = CallCtx {
        state: &state,
        room: &room,
        ctx: &ctx,
        now: now_millis(),
    };

    let mut answer = CallResult {
        call_id: scope.call_id,
        commands: Vec::new(),
        reply: None,
        data: None,
    };
    if offered.entry.name == "events_wait" {
        let page = events::wait(&call, session, parse(input)?).await?;
        answer.data = serde_json::to_value(page).ok();
        return Ok(answer);
    }
    let frame = frame_of(offered, scope.call_id, input)?;
    let msg = parse_client_msg(&frame).map_err(|e| refusal("invalid", Some(e.to_string())))?;
    let reply = match dispatch(&call, msg).await {
        Outcome::Done(reply) => reply,
        Outcome::Refused { refusal, .. } => return Err(refusal),
    };
    let CallReport { commands, frames } = scope.take_report();
    for command in &commands {
        let seen = filter_for_caller(state.repo.as_ref(), &room, &ctx, command, None).await;
        answer.commands.push(seen.map_err(of_the_store)?);
    }
    let shown = || frames.into_iter().find(|f| answers(f, scope.call_id));
    answer.reply = reply.or_else(|| shown().map(|f| Box::new(Arc::unwrap_or_clone(f))));
    Ok(answer)
}

/// Writes the message of a call as the frame a browser would send. It goes through the same parser,
/// so the same limits on its size and depth hold.
fn frame_of(offered: &Offered, call_id: Uuid, input: Value) -> Result<String, Refusal> {
    let Value::Object(mut frame) = input else {
        let why = "The input must be an object.";
        return Err(refusal("invalid", Some(why.into())));
    };
    match frame.remove("dry_run") {
        None | Some(Value::Bool(false)) => {}
        Some(Value::Bool(true)) => {
            let why = "This command cannot be tried without saving. Nothing was changed.";
            return Err(refusal("dry_run_unsupported", Some(why.into())));
        }
        Some(_) => {
            let why = "dry_run must be true or false.";
            return Err(refusal("invalid", Some(why.into())));
        }
    }
    frame.insert("type".into(), offered.entry.name.into());
    if let Some(id) = offered.id_field {
        frame.insert(id.into(), call_id.to_string().into());
    }
    Ok(Value::Object(frame).to_string())
}

/// Whether `frame`, which was sent to the whole room, answers the call `call_id`.
fn answers(frame: &ServerMsg, call_id: Uuid) -> bool {
    let frame = serde_json::to_value(frame).unwrap_or_default();
    let id = frame.get("request_id").and_then(Value::as_str);
    id.is_some_and(|id| Uuid::try_parse(id) == Ok(call_id))
}

/// The refusal for an error of the store.
fn of_the_store(error: DataError) -> Refusal {
    tracing::warn!(%error, "a tool call failed in the store");
    refusal(data_reason(&error), data_detail(&error))
}
