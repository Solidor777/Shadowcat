//! `events_wait`: how a program follows a world without an open connection.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast::Receiver;
use tokio::time::Instant;

use crate::agent::result::refusal;
use crate::agent::session::AgentSession;
use crate::commands::{CallCtx, Refusal};
use crate::data::command::Command;
use crate::data::permission::filter_for_caller;
use crate::data::DataError;
use crate::ws::handlers::{data_detail, data_reason};
use crate::ws::room::RoomEvent;

/// The longest wait of one call, in ms. Proxies in front of a server end a request that is silent for
/// about a minute.
const MAX_WAIT_MS: u64 = 30_000;

/// The most events of one answer.
const MAX_EVENTS: u32 = 200;

/// The most bytes of stored changes in one answer, unless a single change is larger. A change can hold
/// megabytes, and a page of them would be read, written and kept whole. Changes of this size fit in an
/// answer that is sent in one part.
const PAGE_BYTES: usize = 60_000;

/// The input of `events_wait`.
///
/// # Examples
///
/// ```
/// use shadowcat::agent::events::EventsWaitInput;
///
/// let input = serde_json::json!({ "after_seq": 12 });
/// let input: EventsWaitInput = serde_json::from_value(input).unwrap();
/// assert_eq!((input.wait_ms, input.limit), (0, 200));
/// ```
#[derive(Debug, Deserialize, JsonSchema)]
pub struct EventsWaitInput {
    /// The number of the last change you know; 0 for all of them.
    pub after_seq: i64,
    /// How long to wait for a change when there is none yet, in ms: up to 30000.
    #[serde(default)]
    pub wait_ms: u64,
    /// The most changes to return: up to 200. Large ones end the answer earlier.
    #[serde(default = "most_events")]
    pub limit: u32,
}

/// The limit of a call that names none.
fn most_events() -> u32 {
    MAX_EVENTS
}

/// The answer of `events_wait`.
///
/// # Examples
///
/// ```
/// use shadowcat::agent::events::EventsPage;
///
/// let page = EventsPage { events: vec![], current_seq: 12, gap: false };
/// assert_eq!(serde_json::to_value(page).unwrap()["current_seq"], 12);
/// ```
#[derive(Debug, Serialize, JsonSchema)]
pub struct EventsPage {
    /// The changes after `after_seq`, oldest first, as the caller may see them. More may follow: ask
    /// again with the number of the last one.
    pub events: Vec<Command>,
    /// The number of the world's newest change.
    pub current_seq: i64,
    /// Whether the changes do not follow on from `after_seq`, for example after the world was put back
    /// to an older state. What you know is then out of date: read the documents again.
    pub gap: bool,
}

/// Returns the changes after a number, or waits for the next one.
///
/// Each change is shown by the rights its documents had when it was made, as on the live stream. The
/// rights they have today could show what was hidden then.
pub(crate) async fn wait(
    call: &CallCtx<'_>,
    session: &AgentSession,
    input: EventsWaitInput,
) -> Result<EventsPage, Refusal> {
    let limit = input.limit.clamp(1, MAX_EVENTS);
    let deadline = Instant::now() + Duration::from_millis(input.wait_ms.min(MAX_WAIT_MS));
    let mut shutdown = call.state.ws.shutdown.clone();
    // Subscribed before the read, so a change made between the two wakes the wait.
    let (mut news, _) = call.room.subscribe();
    loop {
        let page = read(call, input.after_seq, limit).await.map_err(|e| {
            tracing::warn!(error = %e, "events_wait could not read the changes");
            refusal(data_reason(&e), data_detail(&e))
        })?;
        if page.gap || !page.events.is_empty() {
            return Ok(page);
        }
        tokio::select! {
            _ = next_change(&mut news) => {}
            _ = tokio::time::sleep_until(deadline) => return Ok(page),
            _ = shutdown.wait_for(|requested| *requested) => return Ok(page),
            _ = session.ended() => return Err(refusal("forbidden", None)),
        }
    }
}

/// Waits until a change is made in the room, or until some were missed.
async fn next_change(news: &mut Receiver<RoomEvent>) {
    while let Ok(RoomEvent::Other(_)) = news.recv().await {}
}

/// Reads up to `limit` changes after `after_seq`.
async fn read(call: &CallCtx<'_>, after_seq: i64, limit: u32) -> Result<EventsPage, DataError> {
    let CallCtx {
        state, room, ctx, ..
    } = *call;
    // Read before the log: a change is stored first and counted by the room afterwards.
    let counted = room.current_seq();
    let repo = &state.repo;
    let stored = repo.events_after(room.world_id, after_seq, limit, PAGE_BYTES);
    let stored = stored.await?;
    let newest = match stored.last() {
        Some(event) => event.command.seq.max(counted),
        // The caller can know a change that the room has not counted yet.
        None if after_seq > counted => repo.newest_event(room.world_id).await?.max(counted),
        None => counted,
    };
    let next = stored.first().map_or(newest + 1, |e| e.command.seq);
    let mut events = Vec::with_capacity(stored.len());
    for event in &stored {
        let then = Some(&event.snapshot);
        let repo = state.repo.as_ref();
        events.push(filter_for_caller(repo, room, ctx, &event.command, then).await?);
    }
    Ok(EventsPage {
        events,
        current_seq: newest,
        gap: next != after_seq.saturating_add(1),
    })
}
