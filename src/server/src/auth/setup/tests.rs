use super::*;

#[tokio::test]
async fn bootstrap_seeds_admin_once_then_is_idempotent() {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let cfg = Config {
        admin_user: Some("ops".into()),
        admin_password: Some("pw-boot-admin-1".into()),
        ..Config::default()
    };

    assert!(bootstrap_admin(&repo, &cfg).await.unwrap());
    assert!(repo.admin_exists().await.unwrap());
    // Second call: admin already exists → no-op.
    assert!(!bootstrap_admin(&repo, &cfg).await.unwrap());
}

#[tokio::test]
async fn bootstrap_noop_without_config_creds() {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let cfg = Config::default();
    assert!(!bootstrap_admin(&repo, &cfg).await.unwrap());
    assert!(!repo.admin_exists().await.unwrap());
}

#[tokio::test]
async fn bootstrap_refuses_a_configured_admin_password_under_twelve_characters() {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let cfg = Config {
        admin_user: Some("ops".into()),
        admin_password: Some("elevenchars".into()),
        ..Config::default()
    };
    let err = bootstrap_admin(&repo, &cfg).await.unwrap_err();
    assert_eq!(
        err.to_string(),
        "the configured admin password must be at least 12 characters"
    );
    assert!(!repo.admin_exists().await.unwrap());
}
