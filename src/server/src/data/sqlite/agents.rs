//! The stored agent keys.

use sqlx::Row;
use uuid::Uuid;

use super::SqliteRepository;
use crate::agent::keys::{mint, AgentKeyRow, AgentKeyView, MintedAgentKey};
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

    /// Makes a key for `user`. The answer is the only place the key itself appears.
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
    /// let made = repo.create_agent_key(gm, "laptop", 0).await?;
    /// assert!(made.key.starts_with("sck_"));
    /// # Ok(())
    /// # }
    /// ```
    pub async fn create_agent_key(
        &self,
        user: Uuid,
        label: &str,
        now: i64,
    ) -> Result<MintedAgentKey, DataError> {
        let new = mint();
        sqlx::query(
            "INSERT INTO agent_keys (id, user_id, label, secret_hash, created_at) \
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(new.id.to_string())
        .bind(user.to_string())
        .bind(label)
        .bind(new.secret_hash)
        .bind(now)
        .execute(&self.pool)
        .await?;
        Ok(MintedAgentKey {
            id: new.id,
            label: label.to_string(),
            key: new.key,
        })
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
    /// repo.create_agent_key(gm, "laptop", 0).await?;
    /// assert_eq!(repo.list_agent_keys(gm).await?[0].label, "laptop");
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
    /// let made = repo.create_agent_key(gm, "laptop", 0).await?;
    /// assert!(repo.revoke_agent_key(gm, made.id).await?);
    /// assert!(!repo.revoke_agent_key(gm, made.id).await?);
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
    /// use shadowcat::auth::role::ServerRole;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let gm = repo.create_user("mock_gm", None, ServerRole::User, 0).await?;
    /// let made = repo.create_agent_key(gm, "laptop", 0).await?;
    /// repo.touch_agent_key(made.id, 7).await?;
    /// assert_eq!(repo.list_agent_keys(gm).await?[0].last_used_at, Some(7));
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
}
