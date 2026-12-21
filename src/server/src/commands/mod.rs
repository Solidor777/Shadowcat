//! The command list: one entry per operation, with its name, a description for a program that calls
//! it, the shape of its input and result, and what it needs to run. Everything that offers the
//! operations to people or programs reads this list, so none of them keeps a list of its own.

mod list;
mod shape;

#[cfg(test)]
mod tests;

use serde::Serialize;

pub use list::{entries, entry, message_name};
pub use shape::{described_shape, tool_input_schema};

/// Where a command is carried out.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RunsOn {
    /// The server carries it out, whether or not a browser tab is open.
    Server,
    /// An open browser tab carries it out.
    Tab,
}

/// Whether a command can be tried without saving anything.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DryRun {
    /// Every check of the real call runs and nothing is kept.
    Supported,
    /// The command saves no document, so there is nothing to try.
    NotApplicable,
}

/// What kind of operation an entry stands for.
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
