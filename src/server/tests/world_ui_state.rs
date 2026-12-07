//! Deleting a world prunes its entry from every account's stored UI state.
//!
//! The tests drive the repository directly: `delete_world` must remove `worlds.<id>` from each
//! `users.ui_state` blob in the same transaction, and must leave an account with no stored state,
//! a state with no `worlds` key and the other worlds' entries exactly as they were.

use shadowcat::auth::role::ServerRole;
use shadowcat::data::sqlite::SqliteRepository;
use shadowcat_test_support::spawn;
use uuid::Uuid;

/// The byte cap handed to `merge_ui_state`; far above any state these tests build.
const CAP: usize = 64 * 1024;

/// Parses a user's stored UI state for structural assertions.
async fn ui_state_of(repo: &SqliteRepository, user: Uuid) -> serde_json::Value {
    serde_json::from_str(&repo.get_ui_state(user).await.unwrap().unwrap()).unwrap()
}

/// The stored UI-state string of `user`, exactly as persisted.
async fn raw_state_of(repo: &SqliteRepository, user: Uuid) -> Option<String> {
    repo.get_ui_state(user).await.unwrap()
}

/// Creates a plain user named `name`.
async fn new_user(repo: &SqliteRepository, name: &str) -> Uuid {
    repo.create_user(name, Some("hash"), ServerRole::User, 0)
        .await
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn delete_world_removes_its_entry_from_every_users_ui_state() {
    let h = spawn().await;
    let repo = &h.repo;
    let (u1, u2) = (new_user(repo, "ui-a").await, new_user(repo, "ui-b").await);
    let w1 = repo.create_world("MOCK_WORLD_A", 0).await.unwrap().id;
    let w2 = repo.create_world("MOCK_WORLD_B", 0).await.unwrap().id;
    for u in [u1, u2] {
        repo.merge_ui_state(
            u,
            &serde_json::json!({ "worlds": {
                w1.to_string(): { "chatRead": { "general": 1 } },
                w2.to_string(): { "chatRead": { "general": 2 } },
            } }),
            CAP,
        )
        .await
        .unwrap();
    }
    repo.delete_world(w1).await.unwrap();
    for u in [u1, u2] {
        let v = ui_state_of(repo, u).await;
        assert!(v["worlds"].get(w1.to_string()).is_none(), "{v}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn delete_world_keeps_the_other_worlds_entries() {
    let h = spawn().await;
    let repo = &h.repo;
    let u = new_user(repo, "ui-a").await;
    let w1 = repo.create_world("MOCK_WORLD_A", 0).await.unwrap().id;
    let w2 = repo.create_world("MOCK_WORLD_B", 0).await.unwrap().id;
    repo.merge_ui_state(
        u,
        &serde_json::json!({
            "global": { "locale": "en" },
            "worlds": {
                w1.to_string(): { "chatRead": { "general": 1 } },
                w2.to_string(): { "chatRead": { "general": 2 }, "panelLayout": { "v": 1 } },
            },
        }),
        CAP,
    )
    .await
    .unwrap();
    repo.delete_world(w1).await.unwrap();
    let v = ui_state_of(repo, u).await;
    assert_eq!(v["global"]["locale"], "en");
    assert_eq!(v["worlds"][w2.to_string()]["chatRead"]["general"], 2);
    assert_eq!(v["worlds"][w2.to_string()]["panelLayout"]["v"], 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn delete_world_leaves_an_account_with_no_stored_state_untouched() {
    let h = spawn().await;
    let repo = &h.repo;
    let u = new_user(repo, "ui-a").await;
    let w = repo.create_world("MOCK_WORLD_A", 0).await.unwrap().id;
    repo.delete_world(w).await.unwrap();
    assert_eq!(repo.get_ui_state(u).await.unwrap(), None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn delete_world_leaves_a_state_with_no_worlds_key_untouched() {
    let h = spawn().await;
    let repo = &h.repo;
    let u = new_user(repo, "ui-a").await;
    let w = repo.create_world("MOCK_WORLD_A", 0).await.unwrap().id;
    repo.merge_ui_state(
        u,
        &serde_json::json!({ "global": { "locale": "en", "lastWorld": "x" } }),
        CAP,
    )
    .await
    .unwrap();
    let before = raw_state_of(repo, u).await;
    repo.delete_world(w).await.unwrap();
    assert_eq!(raw_state_of(repo, u).await, before);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn delete_world_gives_the_state_a_null_patch_of_its_entry_gives() {
    // Each starting state is built twice, once per repository: one repository deletes the
    // world, the twin applies the null patch for the same entry; the stored states must match.
    let starts = [
        // A state holding the world and a sibling world.
        serde_json::json!({ "global": { "locale": "en" }, "worlds": {
            "@W": { "chatRead": { "general": 1 } }, "other": { "chatRead": { "general": 2 } } } }),
        // A state whose only world is the deleted one.
        serde_json::json!({ "worlds": { "@W": { "panelLayout": { "v": 1 } } } }),
        // A state with a modules slice beside the world.
        serde_json::json!({ "modules": { "m": { "k": 1 } }, "worlds": {
            "@W": { "chatRead": { "general": 1 } } } }),
    ];
    for start in starts {
        let deleted = spawn().await;
        let twin = spawn().await;
        let mut seeded = Vec::new();
        for h in [&deleted, &twin] {
            let repo = &h.repo;
            let u = new_user(repo, "ui-a").await;
            let w = repo.create_world("MOCK_WORLD_A", 0).await.unwrap().id;
            let text = start.to_string().replace("@W", &w.to_string());
            let patch: serde_json::Value = serde_json::from_str(&text).unwrap();
            repo.merge_ui_state(u, &patch, CAP).await.unwrap();
            seeded.push((u, w));
        }
        let (u_del, w_del) = seeded[0];
        let (u_twin, w_twin) = seeded[1];
        deleted.repo.delete_world(w_del).await.unwrap();
        twin.repo
            .merge_ui_state(
                u_twin,
                &serde_json::json!({ "worlds": { w_twin.to_string(): null } }),
                CAP,
            )
            .await
            .unwrap();
        // The two worlds have different ids, so compare with each id replaced by a marker.
        let normalise = |s: Option<String>, w: Uuid| s.map(|s| s.replace(&w.to_string(), "@W"));
        assert_eq!(
            normalise(raw_state_of(&deleted.repo, u_del).await, w_del),
            normalise(raw_state_of(&twin.repo, u_twin).await, w_twin),
            "start {start}"
        );
    }
}
