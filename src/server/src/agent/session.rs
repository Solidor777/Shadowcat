//! One key at work in one world.
//!
//! A program has no connection that shows it is there: each call stands alone. So the first call of a
//! key in a world starts a session, which the world's `Room` holds, and it ends when the key is
//! revoked, when its user is evicted, or after a time without a call. It lives in memory only.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::VecDeque;
use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use tokio::sync::{watch, OnceCell};
use uuid::Uuid;

use crate::data::sqlite::SqliteRepository;
use crate::ws::conn::reseed_world_config;
use crate::ws::room::{Room, RoomRegistry};

/// How long a session lasts after its last call, in ms.
pub(crate) const IDLE_MS: i64 = 10 * 60_000;

/// How many answers that were too long to send whole a session keeps for `read_rest`.
const KEPT_ANSWERS: usize = 4;

/// The most bytes of those answers together. The newest one is kept whatever its size.
const KEPT_BYTES: usize = 16 * 1024 * 1024;

/// How often idle sessions are looked for.
const SWEEP_PERIOD: std::time::Duration = std::time::Duration::from_secs(60);

/// One key at work in one world.
///
/// # Examples
///
/// ```
/// use shadowcat::agent::session::AgentSession;
///
/// fn by_the_same_key(a: &AgentSession, b: &AgentSession) -> bool {
///     a.key_id == b.key_id
/// }
/// ```
pub struct AgentSession {
    /// The key.
    pub key_id: Uuid,
    /// The user the key acts for.
    pub user: Uuid,
    /// The world.
    pub world: Uuid,
    /// When its last call began, in ms.
    last_call: AtomicI64,
    /// `true` once the session has ended.
    ended: watch::Sender<bool>,
    /// The last answers that were cut, oldest first: the call and the whole text.
    cut_answers: Mutex<VecDeque<(Uuid, Arc<str>)>>,
    /// Held by the call that is at work; see `turn`.
    working: tokio::sync::Mutex<()>,
    /// Held while a page of changes is read; see `reading`.
    reading: tokio::sync::Mutex<()>,
    /// Set once the settings of the world are complete; see `complete_settings`.
    settings: OnceCell<()>,
}

impl AgentSession {
    /// A session that begins with a call at `now`.
    pub(crate) fn new(key_id: Uuid, user: Uuid, world: Uuid, now: i64) -> Self {
        Self {
            key_id,
            user,
            world,
            last_call: AtomicI64::new(now),
            ended: watch::Sender::new(false),
            cut_answers: Mutex::default(),
            working: tokio::sync::Mutex::default(),
            reading: tokio::sync::Mutex::default(),
            settings: OnceCell::new(),
        }
    }

    /// Notes a call at `now`.
    pub(crate) fn touch(&self, now: i64) {
        self.last_call.store(now, Ordering::Release);
    }

    /// Whether the last call began `IDLE_MS` or more before `now`.
    pub(crate) fn idle_at(&self, now: i64) -> bool {
        now - self.last_call.load(Ordering::Acquire) >= IDLE_MS
    }

    /// Marks the session as ended.
    pub(crate) fn end(&self) {
        self.ended.send_replace(true);
    }

    /// Waits until the earlier calls of this key are done, and holds the next one back until the guard
    /// is dropped. A browser's connection handles one message after another as well: a program that
    /// sends many calls at once must not take the server from the people at the table.
    pub(crate) async fn turn(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.working.lock().await
    }

    /// Waits until no other `events_wait` of this key reads changes, and holds the next read back until
    /// the guard is dropped. A page takes many reads of the store, which the writes of the people at the
    /// table wait for. It is apart from `turn`, so that a program can read the news while its own long
    /// call runs.
    pub(crate) async fn reading(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.reading.lock().await
    }

    /// Makes the settings documents that the world lacks, once in a session, as a browser's join does: a
    /// world last opened by an older server can lack some that the commands read. A failure is logged,
    /// and the next call tries again.
    pub(crate) async fn complete_settings(
        &self,
        room: &Room,
        repo: &SqliteRepository,
        modules: &Path,
    ) {
        let made = || reseed_world_config(room, repo, modules);
        if let Err(error) = self.settings.get_or_try_init(made).await {
            tracing::warn!(world = %self.world, %error, "the settings of a world were not completed");
        }
    }

    /// Whether the session has ended.
    pub(crate) fn has_ended(&self) -> bool {
        *self.ended.borrow()
    }

    /// Keeps the whole `text` that the call `call_id` answered. The oldest ones make room for it.
    pub(crate) fn keep_answer(&self, call_id: Uuid, text: Arc<str>) {
        let mut kept = self.kept();
        kept.push_back((call_id, text));
        let mut bytes: usize = kept.iter().map(|(_, text)| text.len()).sum();
        while kept.len() > KEPT_ANSWERS || (bytes > KEPT_BYTES && kept.len() > 1) {
            bytes -= kept.pop_front().map_or(0, |(_, text)| text.len());
        }
    }

    /// The whole text that the call `call_id` answered, while it is kept.
    pub(crate) fn kept_answer(&self, call_id: Uuid) -> Option<Arc<str>> {
        let kept = self.kept();
        let (_, text) = kept.iter().find(|(id, _)| *id == call_id)?;
        Some(text.clone())
    }

    /// The kept answers.
    fn kept(&self) -> MutexGuard<'_, VecDeque<(Uuid, Arc<str>)>> {
        self.cut_answers.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Waits until the session ends.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::agent::session::AgentSession;
    ///
    /// /// Does `work` unless the session ends first.
    /// async fn while_it_lasts(session: &AgentSession, work: impl std::future::Future<Output = ()>) {
    ///     tokio::select! {
    ///         _ = session.ended() => {}
    ///         _ = work => {}
    ///     }
    /// }
    /// ```
    pub async fn ended(&self) {
        // An error means the sender is gone, and `self` holds it.
        let _ = self.ended.subscribe().wait_for(|ended| *ended).await;
    }
}

/// Starts the background task that ends idle sessions. It stops when `shutdown` reports a requested
/// shutdown or its sender is gone.
///
/// # Examples
///
/// ```text
/// spawn_session_sweep(ws.rooms.clone(), ws.shutdown.clone());
/// ```
pub(crate) fn spawn_session_sweep(rooms: Arc<RoomRegistry>, mut shutdown: watch::Receiver<bool>) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(SWEEP_PERIOD);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                _ = tick.tick() => {}
                _ = shutdown.wait_for(|requested| *requested) => return,
            }
            rooms.end_idle_agents(crate::ws::time::now_millis());
        }
    });
}

#[cfg(test)]
mod tests;
