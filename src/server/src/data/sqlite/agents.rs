//! The stored agent keys, and the read of past changes that programs use.

use futures_util::TryStreamExt;
use sqlx::Row;
use tower_sessions::session::Id;
use uuid::Uuid;

use super::SqliteRepository;
use crate::agent::keys::{mint, AgentKeyRow, AgentKeyView, MintedAgentKey};
use crate::data::snapshot::StoredCommand;
use crate::data::DataError;

/// Reads an id column.
fn id_of(text: &str) -> Result<Uuid, DataError> {
    Uuid::parse_str(text).map_err(|e| DataError::OpFailed(e.to_string()))
}

impl SqliteRepository {
    /// Makes the table of agent keys when the database has none. `connect` runs it at every start, as
    /// the session store does for its table: the server compares the checksum of the schema file at
    /// start, so a database made without this table gains it only here.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// repo.ensure_agent_key_table().await?; // a second run changes nothing
    /// # Ok(())
    /// # }
    /// ```
    pub async fn ensure_agent_key_table(&self) -> Result<(), DataError> {
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS agent_keys (\
             id TEXT PRIMARY KEY, \
             user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, \
             label TEXT NOT NULL, secret_hash TEXT NOT NULL, \
             created_at INTEGER NOT NULL, last_used_at INTEGER)",
        )
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Makes a key for `user`, who asks for it from the login `session`. The answer is the only place
    /// the key itself appears. `None` when that login has ended.
    ///
    /// The insert itself looks for the login. A request can check its login, wait for the rest of its
    /// body and get here after a password change, which ends every login and deletes every key; a key
    /// made then would outlive the change.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::auth::session::SqlxSqliteStore;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// SqlxSqliteStore::new(repo.pool().clone(), repo.pool().clone())
    ///     .migrate()
    ///     .await
    ///     .unwrap();
    /// let gm = repo.create_user("mock_gm", None, ServerRole::User, 0).await?;
    /// let ended = tower_sessions::session::Id::default();
    /// assert!(repo.create_agent_key(gm, ended, "laptop", 0).await?.is_none());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn create_agent_key(
        &self,
        user: Uuid,
        session: Id,
        label: &str,
        now: i64,
    ) -> Result<Option<MintedAgentKey>, DataError> {
        let new = mint();
        let res = sqlx::query(
            "INSERT INTO agent_keys (id, user_id, label, secret_hash, created_at) \
             SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM tower_sessions WHERE id = ?)",
        )
        .bind(new.id.to_string())
        .bind(user.to_string())
        .bind(label)
        .bind(new.secret_hash)
        .bind(now)
        .bind(session.to_string())
        .execute(&self.pool)
        .await?;
        Ok((res.rows_affected() == 1).then(|| MintedAgentKey {
            id: new.id,
            label: label.to_string(),
            key: new.key,
        }))
    }

    /// The row of a key, or `None` when it was revoked or never made.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.agent_key_by_id(uuid::Uuid::nil()).await?.is_none());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn agent_key_by_id(&self, id: Uuid) -> Result<Option<AgentKeyRow>, DataError> {
        let row = sqlx::query(
            "SELECT user_id, label, secret_hash, last_used_at FROM agent_keys WHERE id = ?",
        )
        .bind(id.to_string())
        .fetch_optional(&self.pool)
        .await?;
        row.map(|r| {
            Ok(AgentKeyRow {
                id,
                user: id_of(r.get("user_id"))?,
                label: r.get("label"),
                secret_hash: r.get("secret_hash"),
                last_used_at: r.get("last_used_at"),
            })
        })
        .transpose()
    }

    /// The keys of `user`, newest first, without their secrets.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let gm = repo.create_user("mock_gm", None, ServerRole::User, 0).await?;
    /// assert!(repo.list_agent_keys(gm).await?.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn list_agent_keys(&self, user: Uuid) -> Result<Vec<AgentKeyView>, DataError> {
        let rows = sqlx::query(
            "SELECT id, label, created_at, last_used_at FROM agent_keys \
             WHERE user_id = ? ORDER BY created_at DESC, id",
        )
        .bind(user.to_string())
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|r| {
                Ok(AgentKeyView {
                    id: id_of(r.get("id"))?,
                    label: r.get("label"),
                    created_at: r.get("created_at"),
                    last_used_at: r.get("last_used_at"),
                })
            })
            .collect()
    }

    /// Deletes a key of `user`. `false` for a key that does not exist and for the key of someone else,
    /// so that a caller cannot learn which ids exist.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let gm = repo.create_user("mock_gm", None, ServerRole::User, 0).await?;
    /// assert!(!repo.revoke_agent_key(gm, uuid::Uuid::nil()).await?);
    /// # Ok(())
    /// # }
    /// ```
    pub async fn revoke_agent_key(&self, user: Uuid, id: Uuid) -> Result<bool, DataError> {
        let res = sqlx::query("DELETE FROM agent_keys WHERE id = ? AND user_id = ?")
            .bind(id.to_string())
            .bind(user.to_string())
            .execute(&self.pool)
            .await?;
        Ok(res.rows_affected() == 1)
    }

    /// Stores when a key was last used.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// repo.touch_agent_key(uuid::Uuid::nil(), 7).await?; // a revoked key: nothing to store
    /// # Ok(())
    /// # }
    /// ```
    pub async fn touch_agent_key(&self, id: Uuid, now: i64) -> Result<(), DataError> {
        sqlx::query("UPDATE agent_keys SET last_used_at = ? WHERE id = ?")
            .bind(now)
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Deletes every key of `user` on the caller's transaction, so that a new password and the end of
    /// the old keys are one step. Whoever knew the old password could have made a key.
    pub(super) async fn delete_agent_keys_of(
        tx: &mut sqlx::SqliteConnection,
        user: Uuid,
    ) -> Result<(), DataError> {
        sqlx::query("DELETE FROM agent_keys WHERE user_id = ?")
            .bind(user.to_string())
            .execute(&mut *tx)
            .await?;
        Ok(())
    }

    /// The world's commands with a number above `seq`, in order: up to `limit`, and up to `bytes` of
    /// stored text, but always one when there is one. `events_since` reads all of them, which for a world with a
    /// long past is more than one answer can hold.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.events_after(uuid::Uuid::nil(), 0, 200, 60_000).await?.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn events_after(
        &self,
        world: Uuid,
        seq: i64,
        limit: u32,
        bytes: usize,
    ) -> Result<Vec<StoredCommand>, DataError> {
        let mut rows = sqlx::query_scalar::<_, String>(
            "SELECT command_json FROM world_events \
             WHERE world_id = ? AND seq > ? ORDER BY seq LIMIT ?",
        )
        .bind(world.to_string())
        .bind(seq)
        .bind(limit)
        .fetch(&self.pool);
        let mut events = Vec::new();
        let mut read = 0;
        while let Some(json) = rows.try_next().await? {
            read += json.len();
            if read > bytes && !events.is_empty() {
                break;
            }
            events.push(StoredCommand::from_stored_json(&json)?);
        }
        Ok(events)
    }

    /// The number of the world's newest stored command; 0 when it has none.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert_eq!(repo.newest_event(uuid::Uuid::nil()).await?, 0);
    /// # Ok(())
    /// # }
    /// ```
    pub async fn newest_event(&self, world: Uuid) -> Result<i64, DataError> {
        let newest = "SELECT COALESCE(MAX(seq), 0) FROM world_events WHERE world_id = ?";
        let newest = sqlx::query_scalar(newest).bind(world.to_string());
        Ok(newest.fetch_one(&self.pool).await?)
    }
}
