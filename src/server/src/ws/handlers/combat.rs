//! The ten combat controls, which share one path from the check of the budget to the saved change.

use crate::combat::handle_combat_intent;
use crate::commands::{CallCtx, Outcome};
use crate::ws::protocol::ClientMsg;

/// Runs one combat control. The answer holds the number of the saved change.
pub(crate) async fn combat_control(call: &CallCtx<'_>, msg: ClientMsg) -> Outcome {
    let repo = call.state.repo.as_ref();
    let rate = &call.state.ws.message_rate;
    handle_combat_intent(call.room, repo, call.ctx, msg, call.now, rate).await
}
