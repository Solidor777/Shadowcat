//! Per-connection counts of the client frames a connection has read and handled, so a new
//! connection of the same user can wait for what the user's other connections had already read.
//!
//! Each connection's reader counts a frame when it takes it off the socket; the frame's
//! `QueuedHold` counts it as done when the receive loop has handled it or dropped it. Frames are
//! handled in the order read, so "the first N frames are done" is `done >= N`.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::{Notify, OwnedSemaphorePermit};
use uuid::Uuid;

/// The frame counts of one connection.
pub(crate) struct ConnInbound {
    /// Frames the reader has taken off the socket.
    read: AtomicU64,
    /// Frames the receive loop has handled or dropped.
    done: AtomicU64,
    /// Set when the connection's task has ended; frames still unhandled are then gone.
    ended: AtomicBool,
    /// Woken whenever `done` or `ended` changes.
    changed: Arc<Notify>,
}

impl ConnInbound {
    /// Counts one frame taken off the socket.
    ///
    /// # Examples
    ///
    /// ```text
    /// inbound.note_read();
    /// ```
    pub(crate) fn note_read(&self) {
        self.read.fetch_add(1, Ordering::AcqRel);
    }

    /// Wraps a queued frame's budget permit so that dropping it counts the frame as done.
    ///
    /// # Examples
    ///
    /// ```text
    /// let hold = inbound.hold(permit);
    /// ```
    pub(crate) fn hold(self: &Arc<Self>, permit: OwnedSemaphorePermit) -> QueuedHold {
        QueuedHold {
            _permit: permit,
            conn: self.clone(),
        }
    }
}

/// A queued frame's hold on the inbound queue limit. Dropping it, after the frame was handled or
/// when the queue is dropped with the frame still in it, counts the frame as done.
pub(crate) struct QueuedHold {
    /// The frame's share of the queue limit, returned when this drops.
    _permit: OwnedSemaphorePermit,
    /// The connection the frame belongs to.
    conn: Arc<ConnInbound>,
}

impl Drop for QueuedHold {
    /// Counts the frame as done and wakes the connections that wait for it.
    fn drop(&mut self) {
        self.conn.done.fetch_add(1, Ordering::AcqRel);
        self.conn.changed.notify_waiters();
    }
}

/// The frame counts of every live connection to one room, by user.
#[derive(Default)]
pub(crate) struct InboundBacklogs {
    /// The live connections of each user.
    conns: Mutex<HashMap<Uuid, Vec<Arc<ConnInbound>>>>,
    /// Woken whenever any connection's `done` or `ended` changes.
    changed: Arc<Notify>,
}

/// A connection's entry in `InboundBacklogs`; dropping it, on any exit of the connection's task,
/// marks the connection ended and removes it.
pub(crate) struct InboundRegistration {
    /// The room's counts.
    owner: Arc<InboundBacklogs>,
    /// The user the connection belongs to.
    user: Uuid,
    /// The connection's counts.
    pub(crate) conn: Arc<ConnInbound>,
}

impl Drop for InboundRegistration {
    /// Marks the connection ended, removes it and wakes the connections that wait for it.
    fn drop(&mut self) {
        self.conn.ended.store(true, Ordering::Release);
        let mut conns = self.owner.conns.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(list) = conns.get_mut(&self.user) {
            list.retain(|c| !Arc::ptr_eq(c, &self.conn));
            if list.is_empty() {
                conns.remove(&self.user);
            }
        }
        drop(conns);
        self.owner.changed.notify_waiters();
    }
}

impl InboundBacklogs {
    /// Enters a new connection of `user`.
    ///
    /// # Examples
    ///
    /// ```text
    /// let inbound = room.inbound.register(user_id);
    /// ```
    pub(crate) fn register(self: &Arc<Self>, user: Uuid) -> InboundRegistration {
        let conn = Arc::new(ConnInbound {
            read: AtomicU64::new(0),
            done: AtomicU64::new(0),
            ended: AtomicBool::new(false),
            changed: self.changed.clone(),
        });
        self.conns
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(user)
            .or_default()
            .push(conn.clone());
        InboundRegistration {
            owner: self.clone(),
            user,
            conn,
        }
    }

    /// Waits until every frame that `user`'s other connections had read when this is called has
    /// been handled or dropped. A connection that ends counts as settled, so the wait ends when
    /// the old connection ends for any reason (eviction, a deleted world, a failed handler). It
    /// also ends once `shutdown` is set. Frames the other connections read later are not waited
    /// for, and nothing is waited for when nothing is queued.
    ///
    /// # Examples
    ///
    /// ```text
    /// room.inbound.settle(user_id, &inbound, &mut shutdown).await;
    /// ```
    pub(crate) async fn settle(
        &self,
        user: Uuid,
        me: &InboundRegistration,
        shutdown: &mut tokio::sync::watch::Receiver<bool>,
    ) {
        let targets: Vec<(Arc<ConnInbound>, u64)> = self
            .conns
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&user)
            .into_iter()
            .flatten()
            .filter(|c| !Arc::ptr_eq(c, &me.conn))
            .map(|c| (c.clone(), c.read.load(Ordering::Acquire)))
            .collect();
        loop {
            // Registered before the check, so a wake between the check and the await is not lost.
            let woken = self.changed.notified();
            tokio::pin!(woken);
            woken.as_mut().enable();
            let settled = targets.iter().all(|(c, read)| {
                c.ended.load(Ordering::Acquire) || c.done.load(Ordering::Acquire) >= *read
            });
            if settled || *shutdown.borrow() {
                return;
            }
            tokio::select! {
                _ = woken => {}
                changed = shutdown.changed() => {
                    if changed.is_err() {
                        return;
                    }
                }
            }
        }
    }
}
