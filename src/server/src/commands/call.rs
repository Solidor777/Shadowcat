//! The scope of one call of a program.
//!
//! What a call writes passes through many functions, and all of them end in `Room::commit_ops_locked`
//! and `Room::broadcast_aux_shared`. The scope is a value of the running task, so those two can add to
//! the call's report without every function between passing it on. A task started with `tokio::spawn`
//! does not inherit it.

use std::future::Future;
use std::sync::{Arc, Mutex};

use uuid::Uuid;

use crate::agent::session::AgentSession;
use crate::data::command::Command;
use crate::ws::protocol::ServerMsg;

/// What a call has caused so far.
///
/// # Examples
///
/// ```
/// assert!(shadowcat::commands::call::CallReport::default().commands.is_empty());
/// ```
#[derive(Default)]
pub struct CallReport {
    /// Every change the call made, in the order of their numbers: its own, then what followed from it,
    /// such as the effects of a region.
    pub commands: Vec<Command>,
    /// Every frame the call sent to the room that is no stored change.
    pub frames: Vec<Arc<ServerMsg>>,
    /// What the server would do after the changes of a dry run, each in a few words.
    pub follow_on: Vec<String>,
    /// In what the real call can differ from its dry run.
    pub notes: Vec<String>,
}

/// Whether a call is carried out.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::call::CallMode;
///
/// assert_ne!(CallMode::Commit, CallMode::DryRun);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallMode {
    /// It is.
    Commit,
    /// Every check runs and the result is worked out, but nothing is saved, sent or started.
    DryRun,
}

/// One call of a program.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::call::CallScope;
///
/// /// The user a call acts for.
/// fn acts_for(call: &CallScope) -> uuid::Uuid {
///     call.session.user
/// }
/// ```
pub struct CallScope {
    /// The call's own id.
    pub call_id: Uuid,
    /// The session of the program that calls. Holding it keeps the session from ending as idle while
    /// a long call runs.
    pub session: Arc<AgentSession>,
    /// Whether it is carried out.
    pub mode: CallMode,
    /// What the call has caused. The guard is never held across an `.await`.
    report: Mutex<CallReport>,
}

impl CallScope {
    /// A new call of `session`.
    pub(crate) fn new(session: Arc<AgentSession>, mode: CallMode) -> Self {
        Self {
            call_id: Uuid::new_v4(),
            session,
            mode,
            report: Mutex::default(),
        }
    }

    /// Takes the report out, once the work of the call is done.
    pub(crate) fn take_report(&self) -> CallReport {
        std::mem::take(&mut self.report.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// Changes the report.
    pub(crate) fn note(&self, change: impl FnOnce(&mut CallReport)) {
        change(&mut self.report.lock().unwrap_or_else(|e| e.into_inner()));
    }
}

tokio::task_local! {
    /// The call the running task works for.
    static CALL: Arc<CallScope>;
}

/// Runs `work` as part of the call `scope`.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::call::{current_call, in_call, CallScope};
/// use std::sync::Arc;
///
/// async fn run(scope: Arc<CallScope>) {
///     in_call(scope, async { assert!(current_call().is_some()) }).await;
/// }
/// ```
pub async fn in_call<F: Future>(scope: Arc<CallScope>, work: F) -> F::Output {
    CALL.scope(scope, work).await
}

/// The call the running task works for, or `None` for a person's action and the server's own work.
///
/// # Examples
///
/// ```
/// assert!(shadowcat::commands::call::current_call().is_none());
/// ```
pub fn current_call() -> Option<Arc<CallScope>> {
    CALL.try_with(Arc::clone).ok()
}

/// Whether the running task works for a dry run. Code that saves, sends or starts something outside
/// `Room::commit_ops_locked` and `Room::broadcast_aux_shared` asks this first.
///
/// # Examples
///
/// ```
/// assert!(!shadowcat::commands::call::dry_run());
/// ```
pub fn dry_run() -> bool {
    current_call().is_some_and(|call| call.mode == CallMode::DryRun)
}

/// Names, in the report of the dry run, work the real call would start. The caller does not start it.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::call::{dry_run, note_follow_on};
///
/// fn tell_the_others() {
///     if dry_run() {
///         return note_follow_on("tell the others");
///     }
///     // ...
/// }
/// tell_the_others();
/// ```
pub fn note_follow_on(what: &str) {
    if let Some(call) = current_call() {
        call.note(|report| add_once(&mut report.follow_on, what));
    }
}

/// Says, in the report of a dry run, in what the real call can differ.
pub(crate) fn note_difference(what: &str) {
    if dry_run() {
        if let Some(call) = current_call() {
            call.note(|report| add_once(&mut report.notes, what));
        }
    }
}

/// The id that names a change in the history of who makes it: `given`, or inside a program's call a
/// new one, because a program's own changes are always recorded.
///
/// # Examples
///
/// ```
/// // A person's change without an id is in no history.
/// assert_eq!(shadowcat::commands::call::change_id(None), None);
/// ```
pub fn change_id(given: Option<Uuid>) -> Option<Uuid> {
    given.or_else(|| current_call().map(|_| Uuid::new_v4()))
}

/// Adds `line` unless it is there.
fn add_once(lines: &mut Vec<String>, line: &str) {
    if !lines.iter().any(|l| l == line) {
        lines.push(line.into());
    }
}

/// Whose rate budget an action of `user` spends: the key's inside a call, so that a program and the
/// person who made its key do not use up each other's budget.
pub(crate) fn budget_owner(user: Uuid) -> Uuid {
    current_call().map_or(user, |call| call.session.key_id)
}

#[cfg(test)]
mod tests;
