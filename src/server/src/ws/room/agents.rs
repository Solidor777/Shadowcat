//! The programs at work in a room.
//!
//! The room holds one `AgentSession` per key. A session counts as somebody being there: a room with
//! one stays open. It is no presence, so the user of the key does not show as online.

use std::sync::Arc;

use uuid::Uuid;

use super::{Room, RoomRegistry};
use crate::agent::session::AgentSession;
use crate::data::repository::Repository;
use crate::data::DataError;
use crate::ws::protocol::{AgentPresenceMsg, ServerMsg};

impl Room {
    /// Notes a call of the key `key_id` of `user` at `now`. Gives its session and whether this call
    /// started it. The first session of a user puts the mark on the roster.
    ///
    /// # Examples
    ///
    /// ```text
    /// let (session, started) = room.touch_agent(key_id, user, now_millis());
    /// ```
    pub(crate) fn touch_agent(
        &self,
        key_id: Uuid,
        user: Uuid,
        now: i64,
    ) -> (Arc<AgentSession>, bool) {
        let mut sessions = self.agents.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(session) = sessions.iter().find(|s| s.key_id == key_id) {
            session.touch(now);
            return (session.clone(), false);
        }
        let first = !sessions.iter().any(|s| s.user == user);
        let session = Arc::new(AgentSession::new(key_id, user, self.world_id, now));
        sessions.push(session.clone());
        if first {
            self.agent_presence(user, true);
        }
        (session, true)
    }

    /// Ends every session `which` picks. Gives whether there was one. The last session of a user to
    /// end takes the mark off the roster.
    ///
    /// # Examples
    ///
    /// ```text
    /// room.end_agents(|s| s.user == user);
    /// ```
    pub(super) fn end_agents(&self, which: impl Fn(&Arc<AgentSession>) -> bool) -> bool {
        let mut sessions = self.agents.lock().unwrap_or_else(|e| e.into_inner());
        let (ended, left): (Vec<_>, Vec<_>) = sessions.drain(..).partition(which);
        *sessions = left;
        let mut gone: Vec<Uuid> = Vec::new();
        for session in &ended {
            session.end();
            let user = session.user;
            if !gone.contains(&user) && !sessions.iter().any(|s| s.user == user) {
                gone.push(user);
                self.agent_presence(user, false);
            }
        }
        !ended.is_empty()
    }

    /// Tells every connection that a program of `user` came or that the last one went. Called with the
    /// session list locked, so that the frames go out in the order of the changes.
    fn agent_presence(&self, user: Uuid, connected: bool) {
        self.broadcast_aux(ServerMsg::AgentPresence(AgentPresenceMsg {
            user,
            connected,
        }));
    }

    /// The users with a program at work in this room, sorted for a stable order on the wire.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use shadowcat::ws::room::RoomRegistry;
    ///
    /// # #[tokio::main]
    /// # async fn main() {
    /// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    /// let gm = repo.create_user("gm", None, ServerRole::User, 0).await.unwrap();
    /// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
    /// let rooms = RoomRegistry::new();
    /// let room = rooms.get_or_create(&repo, world.id).await.unwrap().unwrap();
    /// assert!(room.agents_online().is_empty());
    /// # }
    /// ```
    pub fn agents_online(&self) -> Vec<Uuid> {
        let sessions = self.agents.lock().unwrap_or_else(|e| e.into_inner());
        let mut users: Vec<Uuid> = sessions.iter().map(|s| s.user).collect();
        users.sort_unstable();
        users.dedup();
        users
    }
}

impl RoomRegistry {
    /// Notes a call of a key in `world`, opening its room when it is closed. Gives the room, the
    /// session and whether this call started it, or `None` for a world that does not exist.
    ///
    /// The session is noted while the registry entry is held, so the room cannot close between the
    /// two: `reap_if_empty` needs the entry for itself.
    ///
    /// # Examples
    ///
    /// ```text
    /// let entered = rooms.enter_agent(repo, world, key_id, user, now_millis()).await?;
    /// ```
    pub(crate) async fn enter_agent(
        &self,
        repo: &dyn Repository,
        world: Uuid,
        key_id: Uuid,
        user: Uuid,
        now: i64,
    ) -> Result<Option<(Arc<Room>, Arc<AgentSession>, bool)>, DataError> {
        while self.get_or_create(repo, world).await?.is_some() {
            // Absent when the room closed again since the line above; the next turn reopens it.
            if let Some(room) = self.rooms.get(&world) {
                let (session, started) = room.touch_agent(key_id, user, now);
                return Ok(Some((room.clone(), session, started)));
            }
        }
        Ok(None)
    }

    /// Ends the sessions of the key `key_id` in every room.
    ///
    /// # Examples
    ///
    /// ```
    /// // A key with no session: nothing happens.
    /// shadowcat::ws::room::RoomRegistry::new().end_agent_key(uuid::Uuid::nil());
    /// ```
    pub fn end_agent_key(&self, key_id: Uuid) {
        self.end_agents(|s| s.key_id == key_id);
    }

    /// Ends the sessions that were idle for too long at `now`. A session somebody still holds, such as
    /// a call that is running, is in use and counts as called now.
    ///
    /// # Examples
    ///
    /// ```text
    /// rooms.end_idle_agents(now_millis());
    /// ```
    pub(crate) fn end_idle_agents(&self, now: i64) {
        self.end_agents(|s| {
            // The room's list holds one; every other holder got its own from that list.
            if Arc::strong_count(s) > 1 {
                s.touch(now);
            }
            s.idle_at(now)
        });
    }

    /// Ends the sessions `which` picks and closes each room that leaves empty.
    pub(super) fn end_agents(&self, which: impl Fn(&Arc<AgentSession>) -> bool) {
        for room in self.live_rooms() {
            if room.end_agents(&which) {
                self.reap_if_empty(room.world_id);
            }
        }
    }
}
