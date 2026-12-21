//! The table of agent keys.

use super::*;
use crate::auth::role::ServerRole;
use crate::auth::session::SqlxSqliteStore;
use tower_sessions::cookie::time::{Duration, OffsetDateTime};
use tower_sessions::session::{Id, Record};
use tower_sessions::session_store::SessionStore;

/// A user who can own keys.
async fn owner(r: &SqliteRepository) -> Uuid {
    r.create_user("mock_gm", None, ServerRole::User, 0)
        .await
        .unwrap()
}

/// A login the server still knows.
async fn login(r: &SqliteRepository) -> Id {
    let store = SqlxSqliteStore::new(r.pool().clone(), r.pool().clone());
    store.migrate().await.unwrap();
    let mut record = Record {
        id: Id::default(),
        data: Default::default(),
        expiry_date: OffsetDateTime::now_utc() + Duration::days(1),
    };
    store.create(&mut record).await.unwrap();
    record.id
}

/// A key of `user` called "laptop".
async fn key(r: &SqliteRepository, user: Uuid) -> crate::agent::keys::MintedAgentKey {
    let session = login(r).await;
    let made = r.create_agent_key(user, session, "laptop", 5).await;
    made.unwrap().expect("the login is live")
}

#[tokio::test]
async fn a_database_without_the_key_table_gains_it_at_connect() {
    let dir = tempfile::tempdir().unwrap();
    let url = format!("sqlite:{}?mode=rwc", dir.path().join("old.db").display());
    let (user, world) = {
        let r = SqliteRepository::connect(&url).await.unwrap();
        sqlx::query("DROP TABLE agent_keys")
            .execute(r.pool())
            .await
            .unwrap();
        let user = owner(&r).await;
        let world = r.create_world_owned("MOCK_WORLD", user, 0).await.unwrap();
        r.pool().close().await;
        (user, world.id)
    };

    let r = SqliteRepository::connect(&url).await.unwrap();
    assert!(r.get_world(world).await.unwrap().is_some());
    let made = key(&r, user).await;
    assert_eq!(r.list_agent_keys(user).await.unwrap()[0].id, made.id);
    r.pool().close().await;

    let r = SqliteRepository::connect(&url).await.unwrap();
    assert_eq!(
        r.list_agent_keys(user).await.unwrap().len(),
        1,
        "another start keeps the keys"
    );
    r.pool().close().await;
}

#[tokio::test]
async fn the_secret_is_never_stored() {
    let r = repo().await;
    let user = owner(&r).await;
    let made = key(&r, user).await;
    let secret = made.key.rsplit('_').next().unwrap();
    let stored: String = sqlx::query_scalar(
        "SELECT id || user_id || label || secret_hash || created_at FROM agent_keys",
    )
    .fetch_one(r.pool())
    .await
    .unwrap();
    assert!(stored.contains(&made.id.to_string()));
    assert!(!stored.contains(secret));
}

#[tokio::test]
async fn deleting_a_user_deletes_their_keys() {
    let r = repo().await;
    let user = owner(&r).await;
    let made = key(&r, user).await;
    r.delete_user(user).await.unwrap();
    assert!(r.agent_key_by_id(made.id).await.unwrap().is_none());
}
