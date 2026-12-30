//! The open browser tabs that offer tools: each registers on its socket, is called over it, and is
//! gone when it closes. A tab's commands stand in the run-time part of the command list.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

use crate::commands::runtime::{
    CommandProvider, Provided, RuntimeAnswer, RuntimeCall, RuntimeCommands, RuntimeEntry,
};
use crate::commands::{entry, DryRun, Refusal, RunsOn};
use crate::ws::protocol::{
    CallCommandInput, Failed, ServerMsg, Succeeded, TabToolDecl, TabToolResult,
};
use crate::ws::time::now_millis;

/// How long a tab has to answer a call.
const CALL_LIMIT: Duration = Duration::from_secs(10);

/// The most tools of one tab; every program's tool list carries them.
const MAX_TOOLS: usize = 200;

/// The most bytes of one tab's declarations together, as JSON, for the same reason.
const MAX_DECLARED_BYTES: usize = 64 * 1024;

/// The last focus time that was given out, so that no two tabs have the same.
static LAST_FOCUS: AtomicI64 = AtomicI64::new(0);

/// The time now in ms, later than every time this returned before.
fn focus_time() -> i64 {
    let now = now_millis();
    let next = |last: i64| now.max(last + 1);
    next(LAST_FOCUS.update(Ordering::AcqRel, Ordering::Acquire, next))
}

/// Carries the frames of calls to the tab's socket.
pub(crate) type Outbox = mpsc::Sender<ServerMsg>;

/// Who waits for the answers of one tab; `None` once the tab is closed.
type Waiting = Option<HashMap<Uuid, oneshot::Sender<TabToolResult>>>;

/// One tab that registered.
pub(crate) struct Tab {
    /// The id the server gave it.
    pub(crate) id: Uuid,
    /// The user of its socket.
    user: Uuid,
    /// The world of its socket.
    world: Uuid,
    /// When it last had focus; 0 until it had one.
    focused: AtomicI64,
    /// Where its frames go.
    outbox: Outbox,
    /// The calls it has not answered.
    waiting: Mutex<Waiting>,
}

impl Tab {
    /// A tab of `user` in `world` whose frames go to `outbox`.
    pub(crate) fn new(user: Uuid, world: Uuid, outbox: Outbox) -> Arc<Self> {
        Arc::new(Self {
            id: Uuid::new_v4(),
            user,
            world,
            focused: AtomicI64::new(0),
            outbox,
            waiting: Mutex::new(Some(HashMap::new())),
        })
    }

    /// Notes that the tab gained focus.
    pub(crate) fn focus(&self) {
        self.focused.store(focus_time(), Ordering::Release);
    }

    /// Notes that the tab last had focus `ago_ms` ms ago, 0 for a tab that has it.
    pub(crate) fn focus_was(&self, ago_ms: u64) {
        if ago_ms == 0 {
            return self.focus();
        }
        let ago = i64::try_from(ago_ms).unwrap_or(i64::MAX);
        let at = now_millis().saturating_sub(ago).max(1);
        self.focused.store(at, Ordering::Release);
    }

    /// Gives the answer of the call `call_id` to who waits for it. An answer nobody waits for,
    /// such as one that comes too late, is dropped.
    pub(crate) fn answer(&self, call_id: Uuid, result: TabToolResult) {
        let waiter = self.waiting().as_mut().and_then(|w| w.remove(&call_id));
        if let Some(waiter) = waiter {
            // An error means the caller stopped waiting.
            let _ = waiter.send(result);
        }
    }

    /// Ends every call that waits for this tab, at once, and every later one.
    pub(crate) fn close(&self) {
        *self.waiting() = None;
    }

    /// The calls that wait.
    fn waiting(&self) -> MutexGuard<'_, Waiting> {
        self.waiting.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Sends the call to the tab and waits for its answer.
    async fn relay(&self, call: RuntimeCall) -> Result<RuntimeAnswer, Refusal> {
        let closed = || {
            refused(
                "tab_closed",
                "The tab closed before it answered. The work may have been done.",
            )
        };
        let (answer, answered) = oneshot::channel();
        self.waiting()
            .as_mut()
            .ok_or_else(closed)?
            .insert(call.call_id, answer);
        let frame = ServerMsg::TabCall {
            call_id: call.call_id,
            tool: call.name,
            input: call.input,
        };
        let relayed = async {
            self.outbox.send(frame).await.map_err(|_| closed())?;
            answered.await.map_err(|_| closed())
        };
        let result = tokio::time::timeout(CALL_LIMIT, relayed).await;
        if let Some(waiting) = self.waiting().as_mut() {
            waiting.remove(&call.call_id);
        }
        let late = || {
            refused(
                "tab_timeout",
                "The tab did not answer in 10 seconds. The work may have been done.",
            )
        };
        match result.map_err(|_| late())?? {
            TabToolResult::Done { value, image, .. } => Ok(RuntimeAnswer { value, image }),
            TabToolResult::Refused { reason, detail, .. } => Err(Refusal { reason, detail }),
        }
    }
}

impl CommandProvider for Tab {
    fn serves(&self, user: Uuid, world: Uuid) -> bool {
        self.user == user && self.world == world
    }

    fn call(
        &self,
        call: RuntimeCall,
    ) -> Pin<Box<dyn Future<Output = Result<RuntimeAnswer, Refusal>> + Send + '_>> {
        Box::pin(self.relay(call))
    }

    fn focused_at(&self) -> Option<i64> {
        Some(self.focused.load(Ordering::Acquire))
    }
}

/// One connection's tab, taken out of the list and closed when dropped.
pub(crate) struct Connected {
    /// The list its tools are in.
    commands: Arc<RuntimeCommands>,
    /// The tab.
    tab: Arc<Tab>,
}

impl Connected {
    /// A tab of `user` in `world` that has registered no tools yet.
    pub(crate) fn new(
        commands: Arc<RuntimeCommands>,
        user: Uuid,
        world: Uuid,
        outbox: Outbox,
    ) -> Self {
        let tab = Tab::new(user, world, outbox);
        Self { commands, tab }
    }

    /// The tab.
    pub(crate) fn tab(&self) -> &Tab {
        &self.tab
    }

    /// Puts `tools` in the list as the tab's tools; see `register`.
    pub(crate) fn register(&self, tools: Vec<TabToolDecl>) -> Result<(), String> {
        register(&self.commands, &self.tab, tools)
    }
}

impl Drop for Connected {
    fn drop(&mut self) {
        self.commands.remove(self.tab.id);
        self.tab.close();
    }
}

/// Answers a browser's `call_command`: a command of the sender's own tabs.
pub(crate) async fn call_command(
    commands: &RuntimeCommands,
    user: Uuid,
    world: Uuid,
    input: CallCommandInput,
) -> TabToolResult {
    let result = if entry(&input.name).is_some() {
        let why = "A built-in command has a message of its own.";
        Err(refused("invalid", why))
    } else {
        let call = RuntimeCall {
            call_id: Uuid::new_v4(),
            user,
            world,
            name: input.name,
            input: input.input,
        };
        commands.call(call).await
    };
    match result {
        Ok(RuntimeAnswer { value, image }) => TabToolResult::Done {
            ok: Succeeded,
            value,
            image,
        },
        Err(Refusal { reason, detail }) => TabToolResult::Refused {
            ok: Failed,
            reason,
            detail,
        },
    }
}

/// The input of `tab_list`.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct TabListInput {}

/// One open tab, as `tab_list` tells it.
#[derive(Debug, Serialize, JsonSchema)]
pub(crate) struct TabView {
    /// The id that the `tab` field of a tab's tool takes.
    tab_id: Uuid,
    /// When it last had focus, in ms; 0 if it never had it.
    focused_at: i64,
    /// The tools it offers.
    tools: Vec<TabToolDecl>,
}

/// The open tabs of `user` in `world`, the one that had focus last first.
pub(crate) fn list(commands: &RuntimeCommands, user: Uuid, world: Uuid) -> Vec<TabView> {
    let declared = |e: &RuntimeEntry| TabToolDecl {
        name: e.name.clone(),
        description: e.about.clone(),
        input: e.input.clone(),
        changes: e.changes,
    };
    let tab = |p: Provided| {
        Some(TabView {
            tab_id: p.provider,
            focused_at: p.by.focused_at()?,
            tools: p.entries.iter().map(declared).collect(),
        })
    };
    commands
        .serving(user, world)
        .into_iter()
        .filter_map(tab)
        .collect()
}

/// Puts `tools` in the list as the tools of `tab`.
///
/// # Errors
///
/// The sentence that names every tool that was refused; the others are registered.
pub(crate) fn register(
    commands: &RuntimeCommands,
    tab: &Arc<Tab>,
    tools: Vec<TabToolDecl>,
) -> Result<(), String> {
    let mut entries = Vec::new();
    let mut refused_tools = Vec::new();
    let mut bytes = 0;
    for tool in tools {
        let size = serde_json::to_vec(&tool).map_or(usize::MAX, |json| json.len());
        let name: String = tool.name.chars().take(64).collect();
        let why = match object_shape(tool.input) {
            _ if entries.len() >= MAX_TOOLS => Err("is past the 200 tools of a tab"),
            _ if size > MAX_DECLARED_BYTES - bytes => Err("is past the 64 KiB of a tab's tools"),
            None => Err(
                "has an input that is no schema of an object without a field `tab` or `dry_run`",
            ),
            Some(input) => Ok(input),
        };
        match why {
            Err(why) => refused_tools.push(format!("`{name}` {why}")),
            Ok(input) => {
                bytes += size;
                entries.push(RuntimeEntry {
                    name: tool.name,
                    about: tool.description,
                    input: Value::Object(input),
                    result: None,
                    changes: tool.changes,
                    dry_run: DryRun::NotApplicable,
                    runs_on: RunsOn::Tab,
                });
            }
        }
    }
    if let Err(refusal) = commands.register(tab.id, tab.clone(), entries) {
        refused_tools.extend(refusal.detail);
    }
    if refused_tools.is_empty() {
        return Ok(());
    }
    Err(format!("Tools refused: {}.", refused_tools.join("; ")))
}

/// `schema` as the schema of an object, which a tool list needs. `None` when it is something else,
/// its `properties` are no object, or it has a field `tab` or `dry_run`, which the list adds.
fn object_shape(schema: Value) -> Option<Map<String, Value>> {
    let Value::Object(mut schema) = schema else {
        return None;
    };
    let kind = schema.entry("type").or_insert_with(|| "object".into());
    let free = |p: &Value| {
        p.as_object()
            .is_some_and(|p| !p.contains_key("tab") && !p.contains_key("dry_run"))
    };
    let fits = *kind == "object" && schema.get("properties").is_none_or(free);
    fits.then_some(schema)
}

/// A refusal for `reason` with the sentence `why`.
fn refused(reason: &str, why: &str) -> Refusal {
    Refusal {
        reason: reason.into(),
        detail: Some(why.into()),
    }
}
