//! The table of agent keys.

use super::*;
use crate::auth::role::ServerRole;

/// A user who can own keys.
async fn owner(r: &SqliteRepository) -> Uuid {
    r.create_user("mock_gm", None, ServerRole::User, 0)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_database_without_the_key_table_gains_it_at_connect() {
    let dir = tempfile::tempdir().unwrap();
    let url = format!("sqlite:{}?mode=rwc", dir.path().join("old.db").display());
    let user = {
        let r = SqliteRepository::connect(&url).await.unwrap();
        sqlx::query("DROP TABLE agent_keys")
            .execute(r.pool())
            .await
            .unwrap();
        let user = owner(&r).await;
        r.pool().close().await;
        user
    };

    let r = SqliteRepository::connect(&url).await.unwrap();
    let made = r.create_agent_key(user, "laptop", 5).await.unwrap();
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
    let made = r.create_agent_key(user, "laptop", 5).await.unwrap();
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
    crate::auth::session::SqlxSqliteStore::new(r.pool().clone(), r.pool().clone())
        .migrate()
        .await
        .unwrap();
    let user = owner(&r).await;
    let made = r.create_agent_key(user, "laptop", 5).await.unwrap();
    r.delete_user(user).await.unwrap();
    assert!(r.agent_key_by_id(made.id).await.unwrap().is_none());
}
