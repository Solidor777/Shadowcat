//! The command list: one entry per operation, with its name, a description for a program that calls
//! it, the shape of its input and result, and what it needs to run. Everything that offers the
//! operations to people or programs reads this list, so none of them keeps a list of its own.

pub mod call;
mod list;
pub mod runtime;
mod shape;

#[cfg(test)]
mod tests;

use std::sync::Arc;

use serde::Serialize;

use crate::data::membership::PermissionContext;
use crate::http::AppState;
use crate::ws::protocol::ServerMsg;
use crate::ws::room::Room;

pub use list::{dispatch, entries, entry, message_name};
pub(crate) use shape::{add_dry_run, CORRELATION_IDS};
pub use shape::{described_shape, tool_input_schema};

/// Where a command is carried out.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::RunsOn;
///
/// assert_eq!(serde_json::to_value(RunsOn::Tab).unwrap(), "tab");
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RunsOn {
    /// The server carries it out, whether or not a browser tab is open.
    Server,
    /// An open browser tab carries it out.
    Tab,
}

/// Whether a command can be tried without saving anything.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::DryRun;
///
/// let word = serde_json::to_value(DryRun::NotApplicable).unwrap();
/// assert_eq!(word, "not_applicable");
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DryRun {
    /// Every check of the real call runs and nothing is kept.
    Supported,
    /// The command saves no document, so there is nothing to try.
    NotApplicable,
}

/// What kind of operation an entry stands for.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::EntryKind;
///
/// assert_eq!(serde_json::to_value(EntryKind::Route).unwrap(), "route");
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    /// A `ClientMsg` that a program may call.
    Message,
    /// A `ClientMsg` that only keeps a connection going; it is not offered.
    Plumbing,
    /// An operation of the web routes.
    Route,
    /// An operation that only the agent door has.
    Agent,
}

/// One command: what a caller has to know, and what the server has to know about it.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::CommandEntry;
///
/// /// Whether a program has to be careful with it.
/// fn saves(entry: &CommandEntry) -> bool {
///     entry.changes
/// }
/// ```
#[derive(Debug, Clone, Copy)]
pub struct CommandEntry {
    /// The name a caller uses. For a message it is the frame's `type` tag.
    pub name: &'static str,
    /// What the command does, who may call it, what comes back and the usual refusals.
    pub about: &'static str,
    /// Makes the shape of the input.
    pub input: fn() -> schemars::Schema,
    /// Makes the shape of the result; `None` when the call answers only with the changes it
    /// caused.
    pub result: Option<fn() -> schemars::Schema>,
    /// Whether the command changes or shows something. A read changes nothing.
    pub changes: bool,
    /// Where the command is carried out.
    pub runs_on: RunsOn,
    /// Whether the command can be tried without saving.
    pub dry_run: DryRun,
    /// What kind of operation this is.
    pub kind: EntryKind,
    /// The method and path of each web route the entry stands for; empty for the other kinds.
    pub routes: &'static [(&'static str, &'static str)],
}

/// What a handler works with: the program's shared state, the world's room and who is calling. It is
/// the same for a message from a browser and for a call through the agent door.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::CallCtx;
/// use shadowcat::data::document::WorldRole;
///
/// fn by_a_gm(call: &CallCtx<'_>) -> bool {
///     call.ctx.world_role == WorldRole::Gm
/// }
/// ```
#[derive(Clone, Copy)]
pub struct CallCtx<'a> {
    /// The program's shared state: the store in `repo`, the budgets in `ws`.
    pub state: &'a AppState,
    /// The room of the world the call is for.
    pub room: &'a Arc<Room>,
    /// The caller and their role in that world.
    pub ctx: &'a PermissionContext,
    /// The server's time when the call came, in ms.
    pub now: i64,
}

/// Why a call was refused, for a caller that is a program. The words can name what a player must not
/// learn, such as a hidden wall, so a refusal is only ever given to a program that acts as a GM.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::Refusal;
///
/// let refusal = Refusal {
///     reason: "rate_limited".into(),
///     detail: Some("Too many rolls; try again in a minute.".into()),
/// };
/// assert_eq!(refusal.reason, "rate_limited");
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Refusal {
    /// A short fixed word, such as `forbidden`, `invalid` or `rate_limited`.
    pub reason: String,
    /// The sentence that explains it, when there is one.
    pub detail: Option<String>,
}

/// How a call ended.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::Outcome;
///
/// fn went_through(outcome: &Outcome) -> bool {
///     matches!(outcome, Outcome::Done(_))
/// }
/// assert!(went_through(&Outcome::Done(None)));
/// ```
#[derive(Debug)]
pub enum Outcome {
    /// It was carried out. Holds the reply, when the kind has one; changes to documents reach
    /// everyone as events.
    Done(Option<Box<ServerMsg>>),
    /// It was refused and nothing changed.
    Refused {
        /// The reason, for a program.
        refusal: Refusal,
        /// What a browser is sent. `None` when a browser is told nothing, so that its user cannot
        /// find out whether something hidden exists.
        frame: Option<Box<ServerMsg>>,
    },
}

impl Outcome {
    /// A refusal that a browser is told with `frame`.
    pub(crate) fn refused(reason: &str, detail: Option<String>, frame: ServerMsg) -> Self {
        Self::Refused {
            refusal: Refusal {
                reason: reason.into(),
                detail,
            },
            frame: Some(Box::new(frame)),
        }
    }

    /// A refusal that a browser is not told about.
    pub(crate) fn dropped(reason: &str) -> Self {
        Self::Refused {
            refusal: Refusal {
                reason: reason.into(),
                detail: None,
            },
            frame: None,
        }
    }

    /// The frame a browser is sent, if any.
    pub(crate) fn into_frame(self) -> Option<Box<ServerMsg>> {
        match self {
            Self::Done(frame) | Self::Refused { frame, .. } => frame,
        }
    }
}
