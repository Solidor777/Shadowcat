//! The form of an agent key and the rows the server keeps of it.
//!
//! A key reads `sck_<id>_<secret>`: the id of its row in 32 hex digits, which is no secret and is what
//! the row is looked up by, and 32 random bytes in 64 hex digits. The row holds only the SHA-256 of
//! the secret. A slow password hash protects a short, guessable password; 32 random bytes cannot be
//! guessed, and the check runs on every request.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use argon2::password_hash::rand_core::{OsRng, RngCore};
use serde::Serialize;
use subtle::ConstantTimeEq;
use ts_rs::TS;
use uuid::Uuid;

use crate::auth::invite::hex;

/// What every key starts with, so that a person or a secret scanner knows one on sight.
const PREFIX: &str = "sck_";

/// Random bytes in a secret.
const SECRET_BYTES: usize = 32;

/// The longest label of a key, in characters.
pub const MAX_LABEL_CHARS: usize = 64;

/// A new key: what its owner gets once, and the hash the server keeps.
pub(crate) struct NewKey {
    /// The id of the key's row.
    pub(crate) id: Uuid,
    /// The whole key.
    pub(crate) key: String,
    /// The hash of its secret.
    pub(crate) secret_hash: String,
}

/// Makes a key from the operating system's random source.
pub(crate) fn mint() -> NewKey {
    let id = Uuid::new_v4();
    let mut bytes = [0u8; SECRET_BYTES];
    OsRng.fill_bytes(&mut bytes);
    let secret = hex(&bytes);
    NewKey {
        id,
        key: format!("{PREFIX}{}_{secret}", id.simple()),
        secret_hash: hash(&secret),
    }
}

/// Splits a key into its id and its secret. `None` for anything that is not in the form `mint`
/// writes.
pub(crate) fn parse(key: &str) -> Option<(Uuid, &str)> {
    let (id, secret) = key.strip_prefix(PREFIX)?.split_once('_')?;
    let is_hex = |s: &str, len: usize| {
        s.len() == len && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    };
    if !is_hex(id, 32) || !is_hex(secret, SECRET_BYTES * 2) {
        return None;
    }
    Some((Uuid::try_parse(id).ok()?, secret))
}

/// The SHA-256 of a secret's hex text, in hex.
fn hash(secret: &str) -> String {
    hex(ring::digest::digest(&ring::digest::SHA256, secret.as_bytes()).as_ref())
}

/// Whether `secret` is the one `secret_hash` was made from. The comparison takes the same time
/// wherever the two differ.
pub(crate) fn matches(secret: &str, secret_hash: &str) -> bool {
    hash(secret).as_bytes().ct_eq(secret_hash.as_bytes()).into()
}

/// The stored row of a key.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() -> Result<(), shadowcat::data::DataError> {
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::data::sqlite::SqliteRepository;
///
/// let repo = SqliteRepository::connect("sqlite::memory:").await?;
/// let gm = repo.create_user("mock_gm", None, ServerRole::User, 0).await?;
/// let made = repo.create_agent_key(gm, "laptop", 0).await?;
/// let row = repo.agent_key_by_id(made.id).await?.unwrap();
/// assert_eq!(row.user, gm);
/// assert!(!made.key.contains(&row.secret_hash));
/// # Ok(())
/// # }
/// ```
pub struct AgentKeyRow {
    /// The key's id.
    pub id: Uuid,
    /// The user the key acts for.
    pub user: Uuid,
    /// The name its owner gave it.
    pub label: String,
    /// The hash of its secret.
    pub secret_hash: String,
    /// When it last opened a request, in ms.
    pub last_used_at: Option<i64>,
}

/// A key as its owner sees it in a list. The secret cannot be shown again.
///
/// # Examples
///
/// ```
/// use shadowcat::agent::keys::AgentKeyView;
///
/// let view = AgentKeyView {
///     id: uuid::Uuid::nil(),
///     label: "laptop".into(),
///     created_at: 5,
///     last_used_at: None,
/// };
/// assert_eq!(serde_json::to_value(view).unwrap()["last_used_at"], serde_json::Value::Null);
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct AgentKeyView {
    /// The key's id.
    pub id: Uuid,
    /// The name its owner gave it.
    pub label: String,
    /// When it was made, in ms.
    #[ts(type = "number")]
    pub created_at: i64,
    /// When it last opened a request, in ms, to the minute.
    #[ts(type = "number | null")]
    pub last_used_at: Option<i64>,
}

/// The answer to making a key, and the only time the key itself is shown. It has no `Debug`, so that
/// it cannot reach a log.
///
/// # Examples
///
/// ```
/// use shadowcat::agent::keys::MintedAgentKey;
///
/// let made = MintedAgentKey {
///     id: uuid::Uuid::nil(),
///     label: "laptop".into(),
///     key: "sck_...".into(),
/// };
/// assert_eq!(serde_json::to_value(made).unwrap()["label"], "laptop");
/// ```
#[derive(Serialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct MintedAgentKey {
    /// The key's id.
    pub id: Uuid,
    /// The name its owner gave it.
    pub label: String,
    /// The whole key.
    pub key: String,
}
