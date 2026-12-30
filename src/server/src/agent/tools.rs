//! The tools the door offers, and one call of a tool.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::borrow::Cow;
use std::collections::HashSet;
use std::sync::{Arc, LazyLock};

use rmcp::model::{Tool, ToolAnnotations};
use serde_json::{json, Map, Value};
use uuid::Uuid;

use crate::agent::auth::{gm_of, Caller};
use crate::agent::describe::describe;
use crate::agent::events;
use crate::agent::result::{answer_text, parse, read_rest, refusal, CallResult, DryRunReport};
use crate::agent::route_tools::call_route_tool;
use crate::agent::session::AgentSession;
use crate::auth::session::AuthUser;
use crate::commands::call::{in_call, CallMode, CallReport, CallScope};
use crate::commands::runtime::RuntimeCall;
use crate::commands::{
    add_dry_run, dispatch, entries, entry, tool_input_schema, CallCtx, CommandEntry, DryRun,
    EntryKind, Outcome, Refusal, RunsOn, CORRELATION_IDS,
};
use crate::data::command::Command;
use crate::data::membership::PermissionContext;
use crate::data::permission::filter_for_caller;
use crate::data::DataError;
use crate::http::error::AppError;
use crate::http::AppState;
use crate::ws::conn::client_frame::parse_client_msg;
use crate::ws::handlers::{data_detail, data_reason};
use crate::ws::protocol::{ServerMsg, TabImage};
use crate::ws::tabs::{self, TabListInput};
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

/// The tools a program is told about: the server's, and those of the tabs its GM has open in its
/// world. Of two tabs with a tool of one name, the one that had focus last describes it.
pub(crate) fn list(state: &AppState, session: &AgentSession) -> Vec<Tool> {
    let mut tools: Vec<Tool> = OFFERED.iter().map(|o| o.tool.clone()).collect();
    let serving = state.ws.runtime.serving(session.user, session.world);
    if serving.iter().any(|p| p.by.focused_at().is_some()) {
        for entry in entries().filter(|e| e.runs_on == RunsOn::Tab) {
            let shape = tool_input_schema(entry);
            tools.push(tab_tool(entry.name, entry.about, shape, entry.changes));
        }
    }
    let mut named = HashSet::new();
    for declared in serving.iter().flat_map(|p| p.entries.iter()) {
        if !named.insert(&declared.name) {
            continue;
        }
        let mut shape = declared.input.clone();
        if declared.changes {
            add_dry_run(&mut shape, declared.dry_run);
        }
        let (name, about) = (declared.name.clone(), declared.about.clone());
        tools.push(tab_tool(name, about, shape, declared.changes));
    }
    tools
}

/// The tool of a command that a browser tab carries out: `shape` with a `tab` field to choose one.
fn tab_tool(
    name: impl Into<Cow<'static, str>>,
    about: impl Into<Cow<'static, str>>,
    mut shape: Value,
    changes: bool,
) -> Tool {
    shape["properties"]["tab"] = json!({
        "type": "string",
        "description": "The tab_id of the tab to use, from tab_list. Without it, the tab that had \
                        focus last."
    });
    let shape = match shape {
        Value::Object(shape) => shape,
        _ => Map::new(),
    };
    let hints = ToolAnnotations::new().read_only(!changes).open_world(false);
    Tool::new(name, about, Arc::new(shape)).with_annotations(hints)
}

/// Calls the tool `name` and writes its answer as the program is sent it: the text, and the
/// picture when the tool made one.
pub(crate) async fn answer(
    state: &AppState,
    session: &Arc<AgentSession>,
    name: &str,
    input: Value,
) -> Result<(String, Option<TabImage>), Refusal> {
    // Its answer is a piece of another call's text, so it is no `CallResult`.
    if name == "read_rest" {
        still_open(session)?;
        return Ok((read_rest(session, input)?, None));
    }
    let result = call_tool(state, session, name, input).await?;
    let text = answer_text(session, &result)?;
    Ok((text, result.image))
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
        return call_in_tab(state, session, name, input).await;
    };
    let (input, mode) = fields_of(offered, input)?;
    let scope = Arc::new(CallScope::new(session.clone(), mode));
    let work = run(state.clone(), scope.clone(), offered, input);
    let done = tokio::spawn(in_call(scope.clone(), work)).await;
    // The rights were read when the call began. They or the key can be gone since, and then the
    // answer is not for this program any more.
    still_open(session)?;
    done.unwrap_or_else(|error| {
        tracing::error!(%error, tool = name, "a tool call failed");
        Err(refusal("internal", None))
    })
}

/// Calls the tool `name`, which is none of the server's, in a tab that the program's GM has open.
async fn call_in_tab(
    state: &AppState,
    session: &Arc<AgentSession>,
    name: &str,
    input: Value,
) -> Result<CallResult, Refusal> {
    let built_in = entry(name);
    if built_in.is_some_and(|e| e.runs_on != RunsOn::Tab) {
        let why = format!("There is no tool called {name}.");
        return Err(refusal("unknown_tool", Some(why)));
    }
    let _turn = session.turn().await;
    rights_now(state, session).await?;
    let (mut input, mode) = mode_of(input)?;
    if built_in.is_some() {
        // The same limits and field types as the frame of a browser.
        let mut frame = input.clone();
        frame.remove("tab");
        frame.insert("type".into(), name.into());
        parse_client_msg(&Value::Object(frame).to_string())
            .map_err(|e| refusal("invalid", Some(e.to_string())))?;
    }
    let mut call = RuntimeCall {
        call_id: Uuid::new_v4(),
        user: session.user,
        world: session.world,
        name: name.into(),
        input: Value::Object(std::mem::take(&mut input)),
    };
    let mut answer = CallResult {
        call_id: call.call_id,
        commands: Vec::new(),
        reply: None,
        data: None,
        image: None,
        dry_run: None,
    };
    if mode == CallMode::DryRun {
        state.ws.runtime.find(&mut call)?;
        answer.dry_run = Some(DryRunReport::default());
        return Ok(answer);
    }
    let answered = state.ws.runtime.call(call).await?;
    answer.data = Some(answered.value);
    answer.image = answered.image;
    still_open(session)?;
    Ok(answer)
}

/// The rights the GM of `session` has now, refused when the session has ended.
async fn rights_now(
    state: &AppState,
    session: &AgentSession,
) -> Result<(AuthUser, PermissionContext), Refusal> {
    let rights = gm_of(state, session.user, Some(session.world)).await;
    let rights = rights.map_err(|e| match e {
        AppError::Unauthorized | AppError::Forbidden => refusal("forbidden", None),
        _ => refusal("internal", None),
    })?;
    // The key was checked when the request began. Its body can come much later, and so can its turn.
    still_open(session)?;
    Ok(rights)
}

/// Refuses when the session has ended: the key was revoked, or its owner is no longer a GM here.
fn still_open(session: &AgentSession) -> Result<(), Refusal> {
    if !session.has_ended() {
        return Ok(());
    }
    let why = "The key was revoked or its owner is no longer a GM here. \
               A change that a call had begun may have been saved.";
    Err(refusal("forbidden", Some(why.into())))
}

/// `refused`, with the numbers of the changes `saved` in the same call. Some commands save several
/// changes one after another, and a program that reads only "refused" would make the first ones again.
/// A change can also be the server's own: the notice that a faulty check was switched off.
fn naming_saved(mut refused: Refusal, saved: &[Command]) -> Refusal {
    if saved.is_empty() {
        return refused;
    }
    let numbers: Vec<String> = saved.iter().map(|c| c.seq.to_string()).collect();
    let numbers = numbers.join(", ");
    let note = format!(
        "This call also caused change {numbers}, which stays. \
         Read it with events_wait before you try again."
    );
    refused.detail = Some(match refused.detail {
        Some(why) => format!("{why} {note}"),
        None => note,
    });
    refused
}

/// Does the work of one call.
async fn run(
    state: AppState,
    scope: Arc<CallScope>,
    offered: &'static Offered,
    input: Map<String, Value>,
) -> Result<CallResult, Refusal> {
    let session = &scope.session;
    // Waiting for news can take long, so it holds up no other call.
    let waits = offered.entry.name == "events_wait";
    let _turn = match waits {
        true => None,
        false => Some(session.turn().await),
    };
    let rooms = &state.ws.rooms;
    let room = rooms.get_or_create(state.repo.as_ref(), session.world);
    let room = room.await.map_err(of_the_store)?;
    let room = room.ok_or_else(|| refusal("forbidden", None))?;
    let (user, ctx) = rights_now(&state, session).await?;
    let dry_run = scope.mode == CallMode::DryRun;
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
        image: None,
        dry_run: None,
    };
    if dry_run && offered.entry.dry_run == DryRun::NotApplicable {
        answer.dry_run = Some(DryRunReport::default());
        return Ok(answer);
    }
    if !waits {
        let modules = state.config.modules_path();
        let made = session.complete_settings(&room, state.repo.as_ref(), &modules);
        // The program did not ask for these changes: they are in no answer, and a dry run makes them
        // too, as a read does. Without them it could be refused where the real call is not.
        let own = CallScope::new(session.clone(), CallMode::Commit);
        in_call(Arc::new(own), made).await;
    }
    if waits {
        let page = events::wait(&call, session, parse(input.into())?).await?;
        let page = serde_json::to_value(page).map_err(|error| {
            tracing::error!(%error, "a page of changes could not be written");
            refusal("internal", None)
        })?;
        answer.data = Some(page);
        return Ok(answer);
    }
    if offered.entry.name == "tab_list" {
        parse::<TabListInput>(input.into())?;
        let open = tabs::list(&state.ws.runtime, session.user, session.world);
        answer.data = Some(json!(open));
        return Ok(answer);
    }
    if offered.entry.name == "describe_shapes" {
        answer.data = Some(describe(&call, input.into()).await?);
        return Ok(answer);
    }
    let done = if offered.entry.kind == EntryKind::Route {
        let caller = Caller { user, agent: None };
        let data = call_route_tool(
            &state,
            caller,
            session.world,
            offered.entry.name,
            input.into(),
        )
        .await;
        data.map(|data| (None, data))
    } else {
        let frame = frame_of(offered, scope.call_id, input);
        let msg = parse_client_msg(&frame).map_err(|e| refusal("invalid", Some(e.to_string())))?;
        match dispatch(&call, msg).await {
            Outcome::Done(reply) => Ok((reply, None)),
            Outcome::Refused { refusal, .. } => Err(refusal),
        }
    };
    let CallReport {
        commands,
        frames,
        follow_on,
        notes,
    } = scope.take_report();
    let saved = if dry_run { &[] } else { &commands[..] };
    let (reply, data) = done.map_err(|refused| naming_saved(refused, saved))?;
    answer.data = data;
    for command in &commands {
        let seen = filter_for_caller(state.repo.as_ref(), &room, &ctx, command, None).await;
        let seen = seen.map_err(|e| naming_saved(of_the_store(e), saved))?;
        answer.commands.push(seen);
    }
    let (shown, sent): (Vec<_>, Vec<_>) =
        frames.into_iter().partition(|f| answers(f, scope.call_id));
    let mut shown = shown.into_iter();
    answer.reply = reply.or_else(|| shown.next().map(|f| Box::new(Arc::unwrap_or_clone(f))));
    if dry_run {
        let changes = std::mem::take(&mut answer.commands).into_iter();
        answer.dry_run = Some(DryRunReport {
            applies: true,
            would_change: changes.map(|c| c.ops).collect(),
            would_send: sent.iter().map(|f| kind_of(f)).collect(),
            follow_on,
            notes,
        });
    }
    Ok(answer)
}

/// The fields of a tool's input without `dry_run`, and what that one asks for.
fn mode_of(input: Value) -> Result<(Map<String, Value>, CallMode), Refusal> {
    let Value::Object(mut fields) = input else {
        let why = "The input must be an object.";
        return Err(refusal("invalid", Some(why.into())));
    };
    let mode = match fields.remove("dry_run") {
        None | Some(Value::Bool(false)) => CallMode::Commit,
        Some(Value::Bool(true)) => CallMode::DryRun,
        Some(_) => {
            let why = "dry_run must be true or false.";
            return Err(refusal("invalid", Some(why.into())));
        }
    };
    Ok((fields, mode))
}

/// What `mode_of` reads of the input of a server's tool. The tools that are web
/// requests refuse a field they do not have, since their input types would pass over a misspelt one.
fn fields_of(offered: &Offered, input: Value) -> Result<(Map<String, Value>, CallMode), Refusal> {
    let (fields, mode) = mode_of(input)?;
    if offered.entry.kind == EntryKind::Route {
        let known = offered.tool.input_schema.get("properties");
        let known = known.and_then(Value::as_object);
        let unknown = |name: &&String| known.is_none_or(|known| !known.contains_key(*name));
        if let Some(name) = fields.keys().find(unknown) {
            let why = format!("There is no field called {name}.");
            return Err(refusal("invalid", Some(why)));
        }
    }
    Ok((fields, mode))
}

/// The frame a browser would send for this call, with the call's own id where the message has one. It
/// goes through the same parser, so the same limits on its size and depth hold.
fn frame_of(offered: &Offered, call_id: Uuid, mut frame: Map<String, Value>) -> String {
    frame.insert("type".into(), offered.entry.name.into());
    if let Some(id) = offered.id_field {
        frame.insert(id.into(), call_id.to_string().into());
    }
    Value::Object(frame).to_string()
}

/// Whether `frame`, which was sent to the whole room, answers the call `call_id`.
fn answers(frame: &ServerMsg, call_id: Uuid) -> bool {
    let frame = serde_json::to_value(frame).unwrap_or_default();
    let id = frame.get("request_id").and_then(Value::as_str);
    id.is_some_and(|id| Uuid::try_parse(id) == Ok(call_id))
}

/// The kind of message `frame` is.
fn kind_of(frame: &ServerMsg) -> String {
    let frame = serde_json::to_value(frame).unwrap_or_default();
    frame["type"].as_str().unwrap_or_default().into()
}

/// The refusal for an error of the store.
fn of_the_store(error: DataError) -> Refusal {
    tracing::warn!(%error, "a tool call failed in the store");
    refusal(data_reason(&error), data_detail(&error))
}
