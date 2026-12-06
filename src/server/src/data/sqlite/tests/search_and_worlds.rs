//! These tests cover search, worlds and accounts in the SQLite repository.
//!
//! They check FTS index sync and search-result redaction/pagination, world capability requirements
//! and enabled-module sets, admin/user-account setup, world creation/membership/permission-context
//! resolution, and world export/import, including a round trip through a tar bundle.

use super::*;

#[tokio::test]
async fn fts_sync_reflects_create_update_delete() {
    use crate::auth::role::ServerRole;
    use crate::data::command::{FieldChange, Operation};
    use crate::data::document::{DocRole, PermissionSet, Scope};
    use crate::data::membership::PermissionContext;

    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };

    let mut perms = PermissionSet::default();
    perms.users.insert(gm, DocRole::Owner);
    let mut d = tests_doc(perms, serde_json::json!({ "name": "Goblin" }));
    d.scope = Scope::World { world_id: w.id };

    // Create → indexed.
    r.apply_intent(
        &ctx,
        w.id,
        vec![Operation::Create { doc: d.clone() }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let n: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM documents_fts_public WHERE documents_fts_public MATCH 'Goblin' AND world_id = ?",
    )
    .bind(w.id.to_string())
    .fetch_one(r.pool())
    .await
    .unwrap();
    assert_eq!(n, 1);

    // Update → re-indexed (old term gone, new term present).
    r.apply_intent(
        &ctx,
        w.id,
        vec![Operation::Update {
            doc_id: d.id,
            changes: vec![FieldChange {
                remove: false,
                path: "/system/name".into(),
                old: serde_json::json!("Goblin"),
                new: serde_json::json!("Orc"),
            }],
        }],
        2,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let goblin: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM documents_fts_public WHERE documents_fts_public MATCH 'Goblin'",
    )
    .fetch_one(r.pool())
    .await
    .unwrap();
    let orc: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM documents_fts_public WHERE documents_fts_public MATCH 'Orc'",
    )
    .fetch_one(r.pool())
    .await
    .unwrap();
    assert_eq!((goblin, orc), (0, 1));

    // Delete → removed from both visibility-tier tables.
    r.apply_intent(
        &ctx,
        w.id,
        vec![Operation::Delete { doc: d.clone() }],
        3,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let after_public: i64 =
        sqlx::query_scalar("SELECT count(*) FROM documents_fts_public WHERE doc_id = ?")
            .bind(d.id.to_string())
            .fetch_one(r.pool())
            .await
            .unwrap();
    let after_gm: i64 =
        sqlx::query_scalar("SELECT count(*) FROM documents_fts_gm WHERE doc_id = ?")
            .bind(d.id.to_string())
            .fetch_one(r.pool())
            .await
            .unwrap();
    assert_eq!((after_public, after_gm), (0, 0));
}

#[tokio::test]
async fn search_ranks_and_filters_by_read_access() {
    use crate::auth::role::ServerRole;
    use crate::data::command::Operation;
    use crate::data::document::{DocRole, PermissionSet, Scope, Visibility};
    use crate::data::membership::PermissionContext;

    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let player = r
        .create_user("pl", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let pl_ctx = PermissionContext {
        user_id: player,
        world_role: WorldRole::Player,
    };

    // A readable doc (default Observer → player can read) and a GM-only doc
    // (default None → player cannot read), both matching "dragon".
    let mut readable = tests_doc(
        PermissionSet {
            default: DocRole::Observer,
            ..Default::default()
        },
        serde_json::json!({ "name": "Red Dragon" }),
    );
    readable.scope = Scope::World { world_id: w.id };
    let mut secret = tests_doc(
        PermissionSet {
            default: DocRole::None,
            ..Default::default()
        },
        serde_json::json!({ "name": "Secret Dragon" }),
    );
    secret.scope = Scope::World { world_id: w.id };
    r.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Create {
            doc: readable.clone(),
        }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    r.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Create {
            doc: secret.clone(),
        }],
        2,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // GM sees both.
    let gm_page = r
        .search(&gm_ctx, w.id, "dragon", 10, None, &[])
        .await
        .unwrap();
    assert_eq!(gm_page.hits.len(), 2);

    // Player sees only the readable one — the GM-only doc is never leaked.
    let pl_page = r
        .search(&pl_ctx, w.id, "dragon", 10, None, &[])
        .await
        .unwrap();
    assert_eq!(pl_page.hits.len(), 1);
    assert_eq!(pl_page.hits[0].document.id, readable.id);
    assert!(pl_page.hits[0].snippet.to_lowercase().contains("dragon"));

    // GM-only property is redacted from a readable hit for the player.
    let mut sheet = tests_doc(
        PermissionSet {
            default: DocRole::Observer,
            ..Default::default()
        },
        serde_json::json!({ "name": "Knight", "secret": "weakness" }),
    );
    sheet.scope = Scope::World { world_id: w.id };
    sheet
        .permissions
        .property_overrides
        .insert("/system/secret".into(), Visibility::GmOnly);
    r.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Create { doc: sheet.clone() }],
        3,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let knight = r
        .search(&pl_ctx, w.id, "knight", 10, None, &[])
        .await
        .unwrap();
    assert_eq!(knight.hits.len(), 1);
    assert!(
        knight.hits[0].document.system.get("secret").is_none(),
        "GM-only field leaked in search document"
    );
    // The snippet must not quote GM-only text either.
    assert!(
        !knight.hits[0].snippet.to_lowercase().contains("weakness"),
        "GM-only field leaked in search snippet"
    );

    // Oracle closed: a non-GM searching the GM-only term gets no hit (the
    // term is only in the GM-only `content_all` column).
    let probe = r
        .search(&pl_ctx, w.id, "weakness", 10, None, &[])
        .await
        .unwrap();
    assert_eq!(probe.hits.len(), 0, "GM-only term matchable by non-GM");

    // A GM can still search their own GM-only field text.
    let gm_probe = r
        .search(&gm_ctx, w.id, "weakness", 10, None, &[])
        .await
        .unwrap();
    assert_eq!(gm_probe.hits.len(), 1);
    assert_eq!(gm_probe.hits[0].document.id, sheet.id);
}

#[tokio::test]
async fn search_admits_the_inheriting_owner_of_a_default_none_linked_token() {
    use crate::auth::role::ServerRole;
    use crate::data::command::Operation;
    use crate::data::document::{DocRole, PermissionSet};
    use crate::data::membership::PermissionContext;

    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let owner = r
        .create_user("pl", None, ServerRole::User, 0)
        .await
        .unwrap();
    let stranger = r
        .create_user("st", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let owner_ctx = PermissionContext {
        user_id: owner,
        world_role: WorldRole::Player,
    };
    let stranger_ctx = PermissionContext {
        user_id: stranger,
        world_role: WorldRole::Player,
    };

    // Actor owned by `owner`.
    let actor = actor_doc_owned_by(w.id, Some(owner));
    r.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Create { doc: actor.clone() }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Linked token, no literal owner, `default: None` — the literal-owner
    // egress path would deny both the owner and the stranger; only the
    // effective (linked-actor) owner may read it.
    let mut token = owned_token_doc(w.id, Some(actor.id));
    token.permissions = PermissionSet {
        default: DocRole::None,
        ..Default::default()
    };
    token.system = serde_json::json!({ "label": "Wizard" });
    r.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Create { doc: token.clone() }],
        2,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let owner_page = r
        .search(&owner_ctx, w.id, "wizard", 10, None, &[])
        .await
        .unwrap();
    assert_eq!(
        owner_page.hits.len(),
        1,
        "inheriting owner must see the default-none linked token in search"
    );
    assert_eq!(owner_page.hits[0].document.id, token.id);

    let stranger_page = r
        .search(&stranger_ctx, w.id, "wizard", 10, None, &[])
        .await
        .unwrap();
    assert_eq!(
        stranger_page.hits.len(),
        0,
        "a non-owner must never see a default-none token in search"
    );
}

#[tokio::test]
async fn search_score_unaffected_by_gm_only_match_non_gm() {
    // Regression: bm25() without explicit per-column weights sums score
    // over BOTH `content` and `content_all`, so a non-GM searcher's
    // ranking would shift when the query term ALSO appears in GM-only
    // text they can never see — leaking the existence of a hidden match
    // through score/rank even though row selection and snippets are
    // already correctly redacted. `content_all` carries name/engine
    // content in addition to system content, widening the surface this
    // affects.
    use crate::auth::role::ServerRole;
    use crate::data::command::Operation;
    use crate::data::document::{DocRole, PermissionSet, Scope, Visibility};
    use crate::data::membership::PermissionContext;

    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let player = r
        .create_user("pl", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let pl_ctx = PermissionContext {
        user_id: player,
        world_role: WorldRole::Player,
    };

    // Two otherwise-identical readable docs, both matching "wolf" in
    // publicly visible content. Only `hidden_extra` ALSO repeats "wolf"
    // in a GM-only-redacted property — text the player can never see.
    let mut plain = tests_doc(
        PermissionSet {
            default: DocRole::Observer,
            ..Default::default()
        },
        serde_json::json!({ "name": "Wolf Pack" }),
    );
    plain.scope = Scope::World { world_id: w.id };
    let mut hidden_extra = tests_doc(
        PermissionSet {
            default: DocRole::Observer,
            ..Default::default()
        },
        serde_json::json!({ "name": "Wolf Pack", "secret": "wolf lair" }),
    );
    hidden_extra.scope = Scope::World { world_id: w.id };
    hidden_extra
        .permissions
        .property_overrides
        .insert("/system/secret".into(), Visibility::GmOnly);

    r.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Create { doc: plain.clone() }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    r.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Create {
            doc: hidden_extra.clone(),
        }],
        2,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let page = r
        .search(&pl_ctx, w.id, "wolf", 10, None, &[])
        .await
        .unwrap();
    assert_eq!(page.hits.len(), 2);
    let plain_hit = page
        .hits
        .iter()
        .find(|h| h.document.id == plain.id)
        .expect("plain doc present");
    let hidden_hit = page
        .hits
        .iter()
        .find(|h| h.document.id == hidden_extra.id)
        .expect("hidden_extra doc present");
    assert_eq!(
        plain_hit.score, hidden_hit.score,
        "GM-only text repeating the query term shifted a non-GM searcher's score"
    );
}

#[tokio::test]
async fn search_never_matches_recipients_tiered_text_for_anyone() {
    // The public partition is built once per document from a viewer-less
    // `Access`, so text under a `Visibility::Recipients` tier is absent from
    // it for every searcher, including a listed recipient and the GM.
    use crate::auth::role::ServerRole;
    use crate::data::command::Operation;
    use crate::data::document::{DocRole, PermissionSet, Scope, Visibility};
    use crate::data::membership::PermissionContext;

    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let alice = r
        .create_user("alice", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let alice_ctx = PermissionContext {
        user_id: alice,
        world_role: WorldRole::Player,
    };

    let mut d = tests_doc(
        PermissionSet {
            default: DocRole::Observer,
            ..Default::default()
        },
        serde_json::json!({ "name": "Wolf Pack", "whisper": "zzquux" }),
    );
    d.scope = Scope::World { world_id: w.id };
    d.permissions.property_overrides.insert(
        "/system/whisper".into(),
        Visibility::Recipients {
            recipients: vec![alice],
        },
    );
    r.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Create { doc: d.clone() }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    for (who, ctx) in [("alice", &alice_ctx), ("gm", &gm_ctx)] {
        let page = r.search(ctx, w.id, "zzquux", 10, None, &[]).await.unwrap();
        assert!(
            page.hits.is_empty(),
            "{who} matched recipient-only text through search"
        );
    }
    let control = r
        .search(&alice_ctx, w.id, "wolf", 10, None, &[])
        .await
        .unwrap();
    assert_eq!(control.hits.len(), 1, "the document itself must be found");
}

#[tokio::test]
async fn search_paginates_without_underfill() {
    use crate::auth::role::ServerRole;
    use crate::data::command::Operation;
    use crate::data::document::{DocRole, PermissionSet, Scope};
    use crate::data::membership::PermissionContext;

    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let player = r
        .create_user("pl", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let pl_ctx = PermissionContext {
        user_id: player,
        world_role: WorldRole::Player,
    };

    // 6 matching docs; alternating readable/secret. Player can read 3.
    for i in 0..6 {
        let role = if i % 2 == 0 {
            DocRole::Observer
        } else {
            DocRole::None
        };
        let mut d = tests_doc(
            PermissionSet {
                default: role,
                ..Default::default()
            },
            serde_json::json!({ "name": format!("dragon {i}") }),
        );
        d.scope = Scope::World { world_id: w.id };
        r.apply_intent(
            &gm_ctx,
            w.id,
            vec![Operation::Create { doc: d }],
            i + 1,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    }

    // Page size 2: first page returns 2 readable hits despite interleaved secrets.
    let p1 = r
        .search(&pl_ctx, w.id, "dragon", 2, None, &[])
        .await
        .unwrap();
    assert_eq!(p1.hits.len(), 2);
    assert!(p1.next_cursor.is_some());
    let p2 = r
        .search(&pl_ctx, w.id, "dragon", 2, p1.next_cursor, &[])
        .await
        .unwrap();
    assert_eq!(p2.hits.len(), 1); // only 3 readable total
    assert!(p2.next_cursor.is_none());
}

/// A minimal valid `NoteEngine` body whose rendered `body` contains `text`.
fn note_engine(text: &str) -> serde_json::Value {
    serde_json::json!({
        "source": text,
        "body": [ { "kind": "text", "text": text } ],
        "sort": 0,
    })
}

/// A minimal valid `TableEngine` body whose `description` contains `text`.
fn table_engine(text: &str) -> serde_json::Value {
    serde_json::json!({
        "draw": { "kind": "weighted" },
        "description": text,
        "rows": [],
    })
}

#[tokio::test]
async fn search_filters_by_doc_types() {
    use crate::auth::role::ServerRole;
    use crate::data::command::Operation;
    use crate::data::document::{DocRole, PermissionSet, Scope};
    use crate::data::membership::PermissionContext;

    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };

    let mut actor = tests_doc(
        PermissionSet {
            default: DocRole::Observer,
            ..Default::default()
        },
        serde_json::json!({ "name": "Ancient Dragon" }),
    );
    actor.scope = Scope::World { world_id: w.id };

    let mut note = tests_engine_doc(
        PermissionSet {
            default: DocRole::Observer,
            ..Default::default()
        },
        "note",
        note_engine("a dragon sleeps here"),
    );
    note.scope = Scope::World { world_id: w.id };

    let mut table = tests_engine_doc(
        PermissionSet {
            default: DocRole::Observer,
            ..Default::default()
        },
        "table",
        table_engine("dragon hoard"),
    );
    table.scope = Scope::World { world_id: w.id };

    for (i, doc) in [actor.clone(), note.clone(), table.clone()]
        .into_iter()
        .enumerate()
    {
        r.apply_intent(
            &gm_ctx,
            w.id,
            vec![Operation::Create { doc }],
            i as i64 + 1,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    }

    let notes_only = r
        .search(&gm_ctx, w.id, "dragon", 10, None, &["note".to_string()])
        .await
        .unwrap();
    assert_eq!(notes_only.hits.len(), 1);
    assert_eq!(notes_only.hits[0].document.id, note.id);

    let notes_and_tables = r
        .search(
            &gm_ctx,
            w.id,
            "dragon",
            10,
            None,
            &["note".to_string(), "table".to_string()],
        )
        .await
        .unwrap();
    assert_eq!(notes_and_tables.hits.len(), 2);

    let every_type = r
        .search(&gm_ctx, w.id, "dragon", 10, None, &[])
        .await
        .unwrap();
    assert_eq!(every_type.hits.len(), 3);
}

#[tokio::test]
async fn search_doc_types_over_cap_is_refused() {
    use crate::auth::role::ServerRole;
    use crate::data::membership::PermissionContext;

    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };

    let too_many: Vec<String> = (0..17).map(|i| format!("type{i}")).collect();
    let err = r
        .search(&gm_ctx, w.id, "dragon", 10, None, &too_many)
        .await
        .unwrap_err();
    assert!(matches!(err, DataError::OpFailed(_)));
}

#[tokio::test]
async fn search_doc_types_composes_with_visibility() {
    use crate::auth::role::ServerRole;
    use crate::data::command::Operation;
    use crate::data::document::{DocRole, PermissionSet, Scope};
    use crate::data::membership::PermissionContext;

    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let player = r
        .create_user("pl", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let pl_ctx = PermissionContext {
        user_id: player,
        world_role: WorldRole::Player,
    };

    let mut secret_note = tests_engine_doc(
        PermissionSet {
            default: DocRole::None,
            ..Default::default()
        },
        "note",
        note_engine("a dragon's secret hoard"),
    );
    secret_note.scope = Scope::World { world_id: w.id };
    r.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Create { doc: secret_note }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let player_search = r
        .search(&pl_ctx, w.id, "dragon", 10, None, &["note".to_string()])
        .await
        .unwrap();
    assert_eq!(
        player_search.hits.len(),
        0,
        "a default:none note leaked through a doc_types filter"
    );

    let gm_search = r
        .search(&gm_ctx, w.id, "dragon", 10, None, &["note".to_string()])
        .await
        .unwrap();
    assert_eq!(gm_search.hits.len(), 1);
}

#[tokio::test]
async fn search_paginates_under_a_doc_types_filter() {
    use crate::auth::role::ServerRole;
    use crate::data::command::Operation;
    use crate::data::document::{DocRole, PermissionSet, Scope};
    use crate::data::membership::PermissionContext;

    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let player = r
        .create_user("pl", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let pl_ctx = PermissionContext {
        user_id: player,
        world_role: WorldRole::Player,
    };

    // 3 matching actors and 3 matching notes, all readable; a doc_types
    // filter of ["actor"] must page over the actors alone without
    // skipping any (the cursor is a raw-rank offset into the FILTERED
    // SQL, not a post-filter Rust-side skip). An odd actor count means the
    // final page is genuinely exhausted (fewer rows than the fetch batch),
    // the same shape `search_paginates_without_underfill` pins.
    for i in 0..3 {
        let mut d = tests_doc(
            PermissionSet {
                default: DocRole::Observer,
                ..Default::default()
            },
            serde_json::json!({ "name": format!("griffin {i}") }),
        );
        d.scope = Scope::World { world_id: w.id };
        r.apply_intent(
            &gm_ctx,
            w.id,
            vec![Operation::Create { doc: d }],
            i + 1,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
        let mut n = tests_engine_doc(
            PermissionSet {
                default: DocRole::Observer,
                ..Default::default()
            },
            "note",
            note_engine(&format!("griffin {i} lore")),
        );
        n.scope = Scope::World { world_id: w.id };
        r.apply_intent(
            &gm_ctx,
            w.id,
            vec![Operation::Create { doc: n }],
            i + 4,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    }

    let p1 = r
        .search(&pl_ctx, w.id, "griffin", 2, None, &["actor".to_string()])
        .await
        .unwrap();
    assert_eq!(p1.hits.len(), 2);
    assert!(p1.hits.iter().all(|h| h.document.doc_type == "actor"));
    assert!(p1.next_cursor.is_some());

    let p2 = r
        .search(
            &pl_ctx,
            w.id,
            "griffin",
            2,
            p1.next_cursor,
            &["actor".to_string()],
        )
        .await
        .unwrap();
    assert_eq!(p2.hits.len(), 1); // only 3 actors total under the filter
    assert!(p2.hits.iter().all(|h| h.document.doc_type == "actor"));
    assert!(p2.next_cursor.is_none());
}

#[tokio::test]
async fn world_cap_requirements_round_trip() {
    use crate::auth::role::ServerRole;
    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    // Default is empty.
    assert!(r.world_cap_requirements(w.id).await.unwrap().is_empty());
    let reqs = vec![CapabilityRequirement {
        path_prefix: "/system/vision".into(),
        caps: ["dnd5e:gm_vision".to_string()].into_iter().collect(),
    }];
    r.set_world_cap_requirements(w.id, &reqs).await.unwrap();
    assert_eq!(r.world_cap_requirements(w.id).await.unwrap(), reqs);
}

#[tokio::test]
async fn world_enabled_modules_round_trip() {
    let r = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let author = r.create_user("a", None, ServerRole::User, 0).await.unwrap();
    let w = r.create_world_owned("W", author, 0).await.unwrap();

    assert!(r.world_enabled_modules(w.id).await.unwrap().is_empty());

    let entries = vec![
        crate::modules::WorldModuleEntry {
            id: "actors-plus".into(),
            validators_enabled: false,
        },
        crate::modules::WorldModuleEntry {
            id: "example-system".into(),
            validators_enabled: true,
        },
    ];
    r.set_world_enabled_modules(w.id, &entries).await.unwrap();
    assert_eq!(r.world_enabled_modules(w.id).await.unwrap(), entries);

    // A subsequent set fully replaces, not appends.
    r.set_world_enabled_modules(
        w.id,
        &[crate::modules::WorldModuleEntry {
            id: "example-system".into(),
            validators_enabled: false,
        }],
    )
    .await
    .unwrap();
    assert_eq!(
        r.world_enabled_modules(w.id).await.unwrap(),
        vec![crate::modules::WorldModuleEntry {
            id: "example-system".into(),
            validators_enabled: false,
        }]
    );
}

#[tokio::test]
async fn world_enabled_modules_reads_a_legacy_string_array_as_validators_disabled() {
    let r = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let author = r.create_user("a", None, ServerRole::User, 0).await.unwrap();
    let w = r.create_world_owned("W", author, 0).await.unwrap();

    // A settings row written before the enablement record gained the
    // `validators_enabled` flag: a bare JSON string array. It must read back
    // as every id with the flag OFF — an existing world never silently
    // starts running validators.
    r.set_setting(
        &crate::data::sqlite::world_modules_key(w.id),
        &serde_json::json!(["mock-module"]).to_string(),
    )
    .await
    .unwrap();
    assert_eq!(
        r.world_enabled_modules(w.id).await.unwrap(),
        vec![crate::modules::WorldModuleEntry {
            id: "mock-module".into(),
            validators_enabled: false,
        }]
    );
}

#[tokio::test]
async fn user_by_username_and_admin_exists() {
    use crate::auth::role::ServerRole;
    let r = repo().await;
    assert!(!r.admin_exists().await.unwrap());
    let id = r
        .create_user("admin1", Some("phc-hash"), ServerRole::Admin, 100)
        .await
        .unwrap();
    assert!(r.admin_exists().await.unwrap());
    let rec = r.user_by_username("admin1").await.unwrap().unwrap();
    assert_eq!(rec.id, id);
    assert_eq!(rec.server_role, ServerRole::Admin);
    assert_eq!(rec.password_hash.as_deref(), Some("phc-hash"));
    assert!(r.user_by_username("nope").await.unwrap().is_none());
}

#[tokio::test]
async fn user_by_id_matches_user_by_username_and_misses_unknown_ids() {
    use crate::auth::role::ServerRole;
    let r = repo().await;
    let id = r
        .create_user("user-one", Some("phc-hash"), ServerRole::User, 100)
        .await
        .unwrap();
    let by_id = r.user_by_id(id).await.unwrap().unwrap();
    let by_name = r.user_by_username("user-one").await.unwrap().unwrap();
    assert_eq!(by_id.id, by_name.id);
    assert_eq!(by_id.username, by_name.username);
    assert_eq!(by_id.password_hash, by_name.password_hash);
    assert_eq!(by_id.server_role, ServerRole::User);
    assert!(r.user_by_id(Uuid::new_v4()).await.unwrap().is_none());
}

#[tokio::test]
async fn settings_get_set_round_trip() {
    let r = repo().await;
    assert!(r.get_setting("k").await.unwrap().is_none());
    r.set_setting("k", "v1").await.unwrap();
    assert_eq!(r.get_setting("k").await.unwrap().as_deref(), Some("v1"));
    r.set_setting("k", "v2").await.unwrap();
    assert_eq!(r.get_setting("k").await.unwrap().as_deref(), Some("v2"));
}

#[tokio::test]
async fn create_admin_if_none_refuses_a_case_insensitive_username_collision() {
    use crate::auth::role::ServerRole;
    let r = repo().await;
    r.create_user("alice", Some("phc"), ServerRole::User, 0)
        .await
        .unwrap();
    // No admin exists, so the admin guard passes — the NOCASE guard is what
    // must reject this. Without it `Alice` (admin) and `alice` (user) would
    // coexist and be indistinguishable in a roster.
    assert!(r
        .create_admin_if_none("Alice", "phc", 0)
        .await
        .unwrap()
        .is_none());
    assert!(!r.admin_exists().await.unwrap());
    // A free name still works.
    assert!(r
        .create_admin_if_none("root", "phc", 0)
        .await
        .unwrap()
        .is_some());
}

#[tokio::test]
async fn create_admin_if_none_guards_against_a_second_admin() {
    let r = repo().await;
    assert!(r
        .create_admin_if_none("admin", "phc", 0)
        .await
        .unwrap()
        .is_some());
    // A second attempt — even with a different username — creates nothing.
    assert!(r
        .create_admin_if_none("other", "phc", 0)
        .await
        .unwrap()
        .is_none());
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE server_role = 'admin'")
        .fetch_one(r.pool())
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn create_then_get_world() {
    let r = repo().await;
    let w = r.create_world("Test", 100).await.unwrap();
    let got = r.get_world(w.id).await.unwrap().unwrap();
    assert_eq!(got, w);
    assert_eq!(got.seq, 0);
}

#[tokio::test]
async fn members_carry_world_role() {
    let r = repo().await;
    let w = r.create_world("Test", 100).await.unwrap();
    let u = r
        .create_user("gm", None, ServerRole::Admin, 100)
        .await
        .unwrap();
    r.add_member(w.id, u, WorldRole::Gm).await.unwrap();
    assert_eq!(r.member_role(w.id, u).await.unwrap(), Some(WorldRole::Gm));
    assert_eq!(
        r.member_role(w.id, crate::test_ids::test_uuid(123))
            .await
            .unwrap(),
        None
    );
}

#[tokio::test]
async fn world_owned_seats_creator_as_gm() {
    let r = repo().await;
    let creator = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", creator, 0).await.unwrap();
    assert_eq!(
        r.member_role(w.id, creator).await.unwrap(),
        Some(WorldRole::Gm)
    );
    assert_eq!(
        r.member_role(w.id, crate::test_ids::test_uuid(123))
            .await
            .unwrap(),
        None
    );
}

#[tokio::test]
async fn permission_context_resolves_role_or_forbids() {
    use crate::data::membership::PermissionContext;
    let r = repo().await;
    let gm = r
        .create_user("gmx", None, ServerRole::User, 0)
        .await
        .unwrap();
    let admin = r
        .create_user("adx", None, ServerRole::Admin, 0)
        .await
        .unwrap();
    let stranger = r
        .create_user("sx", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();

    let c: PermissionContext = r
        .permission_context(w.id, gm, ServerRole::User)
        .await
        .unwrap();
    assert_eq!(c.world_role, WorldRole::Gm);
    let ac = r
        .permission_context(w.id, admin, ServerRole::Admin)
        .await
        .unwrap();
    assert_eq!(ac.world_role, WorldRole::Gm);
    assert!(matches!(
        r.permission_context(w.id, stranger, ServerRole::User).await,
        Err(DataError::Forbidden)
    ));
}

#[tokio::test]
async fn set_remove_and_list_members() {
    let r = repo().await;
    let gm = r
        .create_user("gm2", None, ServerRole::User, 0)
        .await
        .unwrap();
    let p = r
        .create_user("p2", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    r.add_member(w.id, p, WorldRole::Player).await.unwrap();
    r.set_role(w.id, p, WorldRole::Spectator).await.unwrap();
    assert_eq!(
        r.member_role(w.id, p).await.unwrap(),
        Some(WorldRole::Spectator)
    );
    assert_eq!(r.list_members(w.id).await.unwrap().len(), 2);
    r.remove_member(w.id, p).await.unwrap();
    assert_eq!(r.member_role(w.id, p).await.unwrap(), None);
}

#[tokio::test]
async fn export_world_rows_resolves_owner_username_and_nulls_owner_in_json() {
    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let owner = r
        .create_user("owner-user", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let mut doc = world_doc(1, w.id, serde_json::json!({}));
    doc.owner = Some(owner);
    let mut conn = r.pool().acquire().await.unwrap();
    SqliteRepository::upsert_document(&mut conn, &doc, 1)
        .await
        .unwrap();
    drop(conn);

    let data = r.export_world_rows(w.id).await.unwrap();
    assert_eq!(data.documents.len(), 1);
    let exported = &data.documents[0];
    assert_eq!(exported.owner_username.as_deref(), Some("owner-user"));
    assert_eq!(exported.document.owner, None);
    assert_eq!(exported.seq, 1);
    assert_eq!(exported.created_seq, 1);
}

#[tokio::test]
async fn export_world_rows_carries_manifest_watermark_and_row_counts() {
    let r = repo().await;
    let gm = r
        .create_user("gm2", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r
        .create_world_owned("Watermark World", gm, 0)
        .await
        .unwrap();
    let doc = world_doc(2, w.id, serde_json::json!({}));
    let mut conn = r.pool().acquire().await.unwrap();
    SqliteRepository::upsert_document(&mut conn, &doc, 1)
        .await
        .unwrap();
    drop(conn);

    let data = r.export_world_rows(w.id).await.unwrap();
    assert_eq!(data.manifest.world_id, w.id);
    assert_eq!(data.manifest.world_name, "Watermark World");
    assert_eq!(data.manifest.world_seq, w.seq);
    assert_eq!(data.manifest.world_created_at, w.created_at);
    assert_eq!(data.manifest.row_counts.get("documents"), Some(&1));
    // world_members always has at least the creating GM.
    assert_eq!(data.members.len(), 1);
    assert_eq!(data.members[0].username, "gm2");
}

#[tokio::test]
async fn export_world_rows_not_found_for_unknown_world() {
    let r = repo().await;
    let err = r
        .export_world_rows(crate::test_ids::test_uuid(999))
        .await
        .unwrap_err();
    assert!(matches!(err, DataError::NotFound));
}

#[tokio::test]
async fn import_world_round_trips_every_table_through_a_real_tar_bundle() {
    let src = repo().await;
    let gm = src
        .create_user("gm3", None, ServerRole::User, 0)
        .await
        .unwrap();
    let owner = src
        .create_user("actor-owner", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = src
        .create_world_owned("Round Trip World", gm, 0)
        .await
        .unwrap();

    let mut doc = world_doc(10, w.id, serde_json::json!({"hp": 5}));
    doc.owner = Some(owner);
    let mut conn = src.pool().acquire().await.unwrap();
    SqliteRepository::upsert_document(&mut conn, &doc, 1)
        .await
        .unwrap();
    drop(conn);

    sqlx::query(
        "INSERT INTO world_events (world_id, seq, author_id, ts, command_json) \
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(w.id.to_string())
    .bind(2i64)
    .bind(gm.to_string())
    .bind(0i64)
    .bind(r#"{"kind":"Noop","payload":{"embedded_ref":"deadbeef"}}"#)
    .execute(src.pool())
    .await
    .unwrap();

    let export_tmp = tempfile::tempdir().unwrap();
    let asset_id = Uuid::new_v4();
    let asset_dir = export_tmp.path().join(w.id.to_string());
    tokio::fs::create_dir_all(&asset_dir).await.unwrap();
    tokio::fs::write(asset_dir.join(asset_id.to_string()), b"ASSETBYTES")
        .await
        .unwrap();
    src.insert_asset(&crate::data::asset::Asset {
        id: asset_id,
        world_id: w.id,
        storage_key: format!("{}/{asset_id}", w.id),
        original_name: "token.png".to_string(),
        content_type: "image/png".to_string(),
        byte_size: 10,
        created_by: Some(owner),
        modified_at: 0,
        version: 1,
        folder_id: None,
        tags: vec![],
        derived_tags: vec![],
        meta: crate::data::asset::AssetMeta::unprocessed("image/png", 1),
    })
    .await
    .unwrap();
    src.set_asset_tags(asset_id, &["hero-token".to_string()], &[])
        .await
        .unwrap();
    src.set_explored(w.id, doc.id, "", owner, &[1, 2, 3])
        .await
        .unwrap();
    // A genuine `settings` row (world capability defaults, same storage
    // shape as the schema-declarations registry `world_schemas_key`
    // keys) — exercises the `data.settings` insert loop below.
    src.set_setting(&world_caps_key(w.id), r#"{"marker":"settings-round-trip"}"#)
        .await
        .unwrap();

    let export_data = src.export_world_rows(w.id).await.unwrap();
    let bytes =
        crate::world_bundle::write_bundle(&export_data, export_tmp.path(), Vec::new()).unwrap();
    let tar_path = export_tmp.path().join("bundle.tar");
    tokio::fs::write(&tar_path, &bytes).await.unwrap();

    // Target server: same usernames, different underlying ids.
    let target = repo().await;
    let target_gm = target
        .create_user("gm3", None, ServerRole::User, 0)
        .await
        .unwrap();
    let target_owner = target
        .create_user("actor-owner", None, ServerRole::User, 0)
        .await
        .unwrap();
    assert_ne!(target_gm, gm);
    assert_ne!(target_owner, owner);

    let import_tmp = tempfile::tempdir().unwrap();
    let import_data =
        crate::world_bundle::read_bundle(&tar_path, import_tmp.path(), &test_trash()).unwrap();
    let summary = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap();

    assert_eq!(summary.world_id, w.id);
    assert_eq!(summary.skipped_members, 0);
    assert_eq!(summary.skipped_fog, 0);

    // worlds row: id preserved, seq/created_at/updated_at preserved.
    let target_world: (String, i64, i64, i64) =
        sqlx::query_as("SELECT id, seq, created_at, updated_at FROM worlds WHERE id = ?")
            .bind(w.id.to_string())
            .fetch_one(target.pool())
            .await
            .unwrap();
    assert_eq!(target_world.0, w.id.to_string());
    assert_eq!(target_world.1, w.seq);

    // documents: owner re-resolved to the TARGET user's id, both column
    // and JSON body in lockstep.
    let row: (Option<String>, String) =
        sqlx::query_as("SELECT owner_id, json FROM documents WHERE id = ?")
            .bind(doc.id.to_string())
            .fetch_one(target.pool())
            .await
            .unwrap();
    assert_eq!(row.0, Some(target_owner.to_string()));
    let json_doc: serde_json::Value = serde_json::from_str(&row.1).unwrap();
    assert_eq!(
        json_doc.get("owner").and_then(|v| v.as_str()),
        Some(target_owner.to_string().as_str())
    );

    // world_events: command_json byte-identical, author re-resolved.
    let event: (String, Option<String>) =
        sqlx::query_as("SELECT command_json, author_id FROM world_events WHERE world_id = ?")
            .bind(w.id.to_string())
            .fetch_one(target.pool())
            .await
            .unwrap();
    assert_eq!(
        event.0,
        r#"{"kind":"Noop","payload":{"embedded_ref":"deadbeef"}}"#
    );
    assert_eq!(event.1, Some(target_gm.to_string()));

    // assets: storage_key recomputed under the standard scheme, bytes
    // byte-identical after finalize.
    let asset_row = target.get_asset(asset_id).await.unwrap().unwrap();
    assert_eq!(asset_row.storage_key, format!("{}/{asset_id}", w.id));
    let final_path = import_tmp
        .path()
        .join(w.id.to_string())
        .join(asset_id.to_string());
    assert_eq!(tokio::fs::read(&final_path).await.unwrap(), b"ASSETBYTES");

    // explored_fog: user re-resolved.
    let fog_user: String =
        sqlx::query_scalar("SELECT user_id FROM explored_fog WHERE scene_id = ?")
            .bind(doc.id.to_string())
            .fetch_one(target.pool())
            .await
            .unwrap();
    assert_eq!(fog_user, target_owner.to_string());

    // settings: the row lands verbatim on the target under the same key.
    let target_setting = target.get_setting(&world_caps_key(w.id)).await.unwrap();
    assert_eq!(
        target_setting.as_deref(),
        Some(r#"{"marker":"settings-round-trip"}"#)
    );

    // assets_fts: import inserts through ordinary INSERTs, so the
    // trigger-maintained index is rebuilt on the target and the imported
    // asset is findable by name and by tag.
    let by_name = target
        .query_assets(
            w.id,
            &crate::data::asset::query::AssetFilter {
                query: Some("token".to_string()),
                ..Default::default()
            },
            Default::default(),
            Default::default(),
            None,
            10,
        )
        .await
        .unwrap();
    assert_eq!(by_name.len(), 1);
    assert_eq!(by_name[0].id, asset_id);
    let by_tag = target
        .query_assets(
            w.id,
            &crate::data::asset::query::AssetFilter {
                query: Some("hero-token".to_string()),
                ..Default::default()
            },
            Default::default(),
            Default::default(),
            None,
            10,
        )
        .await
        .unwrap();
    assert_eq!(by_tag.len(), 1);
    assert_eq!(by_tag[0].id, asset_id);
}

#[tokio::test]
async fn import_world_nulls_owner_when_username_unresolvable() {
    let src = repo().await;
    let gm = src
        .create_user("gm4", None, ServerRole::User, 0)
        .await
        .unwrap();
    let owner = src
        .create_user("owner-not-on-target", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = src.create_world_owned("W4", gm, 0).await.unwrap();
    let mut doc = world_doc(11, w.id, serde_json::json!({}));
    doc.owner = Some(owner);
    let mut conn = src.pool().acquire().await.unwrap();
    SqliteRepository::upsert_document(&mut conn, &doc, 1)
        .await
        .unwrap();
    drop(conn);

    let export_data = src.export_world_rows(w.id).await.unwrap();

    // Target has neither `gm4` nor `owner-not-on-target` — but DOES have
    // a distinct user seated as the sole GM via `worlds` insert directly
    // (import_world does not require any pre-existing user).
    let target = repo().await;
    let import_data = crate::data::world_bundle::WorldImportData {
        manifest: export_data.manifest.clone(),
        documents: export_data.documents.clone(),
        events: export_data.events.clone(),
        members: export_data.members.clone(),
        invites: export_data.invites.clone(),
        assets: export_data.assets.clone(),
        fog: export_data.fog.clone(),
        settings: export_data.settings.clone(),
        staged_assets: Vec::new(),
        staged_siblings: vec![],
    };
    let summary = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap();
    // `gm4` (the sole world_members row) also doesn't exist on target.
    assert_eq!(summary.skipped_members, 1);

    let row: (Option<String>, String) =
        sqlx::query_as("SELECT owner_id, json FROM documents WHERE id = ?")
            .bind(doc.id.to_string())
            .fetch_one(target.pool())
            .await
            .unwrap();
    assert_eq!(row.0, None);
    let json_doc: serde_json::Value = serde_json::from_str(&row.1).unwrap();
    assert!(json_doc.get("owner").unwrap().is_null());
}

#[tokio::test]
async fn import_world_rejects_world_id_collision_before_writing_any_row() {
    let r = repo().await;
    let gm = r
        .create_user("gm5", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("Collider", gm, 0).await.unwrap();
    let doc = world_doc(12, w.id, serde_json::json!({}));
    let mut conn = r.pool().acquire().await.unwrap();
    SqliteRepository::upsert_document(&mut conn, &doc, 1)
        .await
        .unwrap();
    drop(conn);

    let export_data = r.export_world_rows(w.id).await.unwrap();
    let import_data = crate::data::world_bundle::WorldImportData {
        manifest: export_data.manifest.clone(),
        documents: export_data.documents.clone(),
        events: export_data.events.clone(),
        members: export_data.members.clone(),
        invites: export_data.invites.clone(),
        assets: export_data.assets.clone(),
        fog: export_data.fog.clone(),
        settings: export_data.settings.clone(),
        staged_assets: Vec::new(),
        staged_siblings: vec![],
    };

    let err = r
        .import_world(import_data, &test_trash())
        .await
        .unwrap_err();
    assert!(matches!(err, DataError::Conflict(_)));

    // Zero partial state: still exactly the one original document, not two.
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM documents WHERE world_id = ?")
        .bind(w.id.to_string())
        .fetch_one(r.pool())
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn import_world_rejects_duplicate_singleton_document_before_writing_any_row() {
    use crate::data::membership::PermissionContext;
    let src = repo().await;
    let gm = src
        .create_user("gm-singleton-import", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = src
        .create_world_owned("SingletonImport", gm, 0)
        .await
        .unwrap();
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    src.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Create {
            doc: singleton_test_doc(30, w.id, "world-settings"),
        }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let mut export_data = src.export_world_rows(w.id).await.unwrap();
    // A second `world-settings` document under a fresh id, the shape a
    // hand-assembled or corrupted bundle could carry — nothing in
    // `read_bundle` rejects this, so `import_world` itself must.
    let mut dup = export_data.documents[0].clone();
    dup.document.id = crate::test_ids::test_uuid(31);
    export_data.documents.push(dup);
    export_data
        .manifest
        .row_counts
        .insert("documents".to_string(), 2);

    let target = repo().await;
    let import_data = crate::data::world_bundle::WorldImportData {
        manifest: export_data.manifest.clone(),
        documents: export_data.documents.clone(),
        events: export_data.events.clone(),
        members: export_data.members.clone(),
        invites: export_data.invites.clone(),
        assets: export_data.assets.clone(),
        fog: export_data.fog.clone(),
        settings: export_data.settings.clone(),
        staged_assets: Vec::new(),
        staged_siblings: vec![],
    };

    let err = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap_err();
    assert!(matches!(err, DataError::Conflict(_)));

    // Zero partial state: the whole transaction (including the `worlds`
    // row insert that precedes the document loop) rolls back, not just
    // the second document.
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM worlds WHERE id = ?")
        .bind(w.id.to_string())
        .fetch_one(target.pool())
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn import_world_drops_fog_row_when_username_unresolvable() {
    let src = repo().await;
    let gm = src
        .create_user("gm6", None, ServerRole::User, 0)
        .await
        .unwrap();
    let rememberer = src
        .create_user("rememberer-not-on-target", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = src.create_world_owned("W6", gm, 0).await.unwrap();
    let scene = world_doc(13, w.id, serde_json::json!({}));
    let mut conn = src.pool().acquire().await.unwrap();
    SqliteRepository::upsert_document(&mut conn, &scene, 1)
        .await
        .unwrap();
    drop(conn);
    src.set_explored(w.id, scene.id, "", rememberer, &[9, 9, 9])
        .await
        .unwrap();

    let export_data = src.export_world_rows(w.id).await.unwrap();
    assert_eq!(export_data.fog.len(), 1);

    // Target has neither `gm6` nor `rememberer-not-on-target`.
    let target = repo().await;
    let import_data = crate::data::world_bundle::WorldImportData {
        manifest: export_data.manifest.clone(),
        documents: export_data.documents.clone(),
        events: export_data.events.clone(),
        members: export_data.members.clone(),
        invites: export_data.invites.clone(),
        assets: export_data.assets.clone(),
        fog: export_data.fog.clone(),
        settings: export_data.settings.clone(),
        staged_assets: Vec::new(),
        staged_siblings: vec![],
    };
    let summary = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap();
    assert_eq!(summary.skipped_fog, 1);

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM explored_fog WHERE world_id = ?")
        .bind(w.id.to_string())
        .fetch_one(target.pool())
        .await
        .unwrap();
    assert_eq!(count, 0);
}

/// The shared/pooled fog mode's entire migration-freedom mechanism: `set_explored`/
/// `get_explored` need zero code change to serve the reserved `Uuid::nil()` sentinel key — they
/// already accept a bare `Uuid`, and `explored_fog`'s primary key is unchanged.
#[tokio::test]
async fn set_and_get_explored_under_the_nil_sentinel_key_round_trips() {
    let r = repo().await;
    let world = uuid::Uuid::new_v4();
    let scene = uuid::Uuid::new_v4();
    r.set_explored(world, scene, "", uuid::Uuid::nil(), &[7, 8, 9])
        .await
        .unwrap();
    assert_eq!(
        r.get_explored(scene, "", uuid::Uuid::nil()).await.unwrap(),
        Some(vec![7, 8, 9])
    );
    // A real user id stored alongside the sentinel is a distinct row -- confirms the sentinel
    // does not collide with, or shadow, any real user's own explored memory.
    let real_user = uuid::Uuid::new_v4();
    r.set_explored(world, scene, "", real_user, &[1, 2, 3])
        .await
        .unwrap();
    assert_eq!(
        r.get_explored(scene, "", uuid::Uuid::nil()).await.unwrap(),
        Some(vec![7, 8, 9]),
        "the sentinel row is unaffected by a real user's own row"
    );
    assert_eq!(
        r.get_explored(scene, "", real_user).await.unwrap(),
        Some(vec![1, 2, 3])
    );
}

#[tokio::test]
async fn import_world_inserts_world_invites_row() {
    let src = repo().await;
    let gm = src
        .create_user("gm7", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = src.create_world_owned("W7", gm, 0).await.unwrap();
    let invite_id = Uuid::new_v4();
    assert!(src
        .create_invite(
            NewInvite {
                id: invite_id,
                world: w.id,
                secret_hash: "PHC$fake-hash-for-test",
                role: WorldRole::Player,
                created_by: gm,
                now: 0,
                expires_at: 1_000,
            },
            10,
        )
        .await
        .unwrap());

    let export_data = src.export_world_rows(w.id).await.unwrap();
    assert_eq!(export_data.invites.len(), 1);
    assert_eq!(
        export_data.invites[0].created_by_username.as_deref(),
        Some("gm7")
    );
    assert_eq!(export_data.invites[0].consumed_by_username, None);

    let target = repo().await;
    let target_gm = target
        .create_user("gm7", None, ServerRole::User, 0)
        .await
        .unwrap();
    let import_data = crate::data::world_bundle::WorldImportData {
        manifest: export_data.manifest.clone(),
        documents: export_data.documents.clone(),
        events: export_data.events.clone(),
        members: export_data.members.clone(),
        invites: export_data.invites.clone(),
        assets: export_data.assets.clone(),
        fog: export_data.fog.clone(),
        settings: export_data.settings.clone(),
        staged_assets: Vec::new(),
        staged_siblings: vec![],
    };
    target
        .import_world(import_data, &test_trash())
        .await
        .unwrap();

    let row: (String, String, Option<String>, Option<String>) = sqlx::query_as(
        "SELECT secret_hash, role, created_by, consumed_by FROM world_invites WHERE id = ?",
    )
    .bind(invite_id.to_string())
    .fetch_one(target.pool())
    .await
    .unwrap();
    assert_eq!(row.0, "PHC$fake-hash-for-test");
    assert_eq!(row.1, "player");
    assert_eq!(row.2, Some(target_gm.to_string()));
    assert_eq!(row.3, None);
}

#[tokio::test]
async fn import_world_rejects_document_with_unclassifiable_property_override() {
    let src = repo().await;
    let gm = src
        .create_user("gm8", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = src.create_world_owned("W8", gm, 0).await.unwrap();
    let mut doc = world_doc(14, w.id, serde_json::json!({}));
    // `/owner` is a structural envelope field, not one of the four
    // content bands `redaction_target` classifies — the same pointer
    // `redaction_target_refuses_every_structural_envelope_field` pins in
    // the `permission` module.
    doc.permissions.property_overrides.insert(
        "/owner".to_string(),
        crate::data::document::Visibility::GmOnly,
    );

    let export_data = WorldExportData {
        manifest: BundleManifest {
            schema_version: BUNDLE_SCHEMA_VERSION,
            world_id: w.id,
            world_name: "W8".to_string(),
            world_seq: w.seq,
            world_created_at: w.created_at,
            world_updated_at: w.updated_at,
            exported_at_unix_ms: 0,
            row_counts: std::collections::BTreeMap::new(),
        },
        documents: vec![ExportedDocumentRow {
            document: doc,
            owner_username: None,
            seq: 1,
            created_seq: 1,
        }],
        events: vec![],
        members: vec![],
        invites: vec![],
        assets: vec![],
        fog: vec![],
        settings: vec![],
    };

    let target = repo().await;
    let import_data = crate::data::world_bundle::WorldImportData {
        manifest: export_data.manifest.clone(),
        documents: export_data.documents.clone(),
        events: export_data.events.clone(),
        members: export_data.members.clone(),
        invites: export_data.invites.clone(),
        assets: export_data.assets.clone(),
        fog: export_data.fog.clone(),
        settings: export_data.settings.clone(),
        staged_assets: Vec::new(),
        staged_siblings: vec![],
    };

    let err = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap_err();
    assert!(matches!(err, DataError::BadPath(_)));

    // Transaction did not commit: neither the world nor its document exist.
    let world_exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM worlds WHERE id = ?")
        .bind(w.id.to_string())
        .fetch_optional(target.pool())
        .await
        .unwrap();
    assert_eq!(world_exists, None);
    let doc_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM documents WHERE world_id = ?")
        .bind(w.id.to_string())
        .fetch_one(target.pool())
        .await
        .unwrap();
    assert_eq!(doc_count, 0);
}

/// `import_world` runs `validate_document_id_tree` over every row (a bundle is untrusted
/// input, same posture as a live Create/Update) -- a row whose document carries a v1-shaped
/// (time-based) id is rejected before anything is written, mirroring the wire-level Create
/// rejection the document id and name ingress tests pin for a live connection.
#[tokio::test]
async fn import_world_rejects_a_document_with_a_non_v4_v7_id() {
    let src = repo().await;
    let gm = src
        .create_user("gm9", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = src.create_world_owned("W9", gm, 0).await.unwrap();
    let mut doc = world_doc(15, w.id, serde_json::json!({}));
    // v1 (time-based, MAC-embedding): version nibble 0x1, RFC4122 variant.
    doc.id = Uuid::from_bytes([
        0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x81, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11,
        0x11,
    ]);

    let export_data = WorldExportData {
        manifest: BundleManifest {
            schema_version: BUNDLE_SCHEMA_VERSION,
            world_id: w.id,
            world_name: "W9".to_string(),
            world_seq: w.seq,
            world_created_at: w.created_at,
            world_updated_at: w.updated_at,
            exported_at_unix_ms: 0,
            row_counts: std::collections::BTreeMap::new(),
        },
        documents: vec![ExportedDocumentRow {
            document: doc,
            owner_username: None,
            seq: 1,
            created_seq: 1,
        }],
        events: vec![],
        members: vec![],
        invites: vec![],
        assets: vec![],
        fog: vec![],
        settings: vec![],
    };

    let target = repo().await;
    let import_data = crate::data::world_bundle::WorldImportData {
        manifest: export_data.manifest.clone(),
        documents: export_data.documents.clone(),
        events: export_data.events.clone(),
        members: export_data.members.clone(),
        invites: export_data.invites.clone(),
        assets: export_data.assets.clone(),
        fog: export_data.fog.clone(),
        settings: export_data.settings.clone(),
        staged_assets: Vec::new(),
        staged_siblings: vec![],
    };

    let err = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap_err();
    assert!(
        matches!(err, DataError::OpFailed(ref m) if m.contains("v4 or v7")),
        "a bundle row with a non-v4/v7 id must be rejected, got {err:?}"
    );

    let doc_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM documents WHERE world_id = ?")
        .bind(w.id.to_string())
        .fetch_one(target.pool())
        .await
        .unwrap();
    assert_eq!(doc_count, 0, "a rejected import writes nothing");
}

#[tokio::test]
async fn import_keeps_folder_tags_and_meta_but_clears_original_retained_without_orig() {
    let src = repo().await;
    let gm = src
        .create_user("gm9", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = src.create_world_owned("W", gm, 0).await.unwrap();
    let ctx = crate::data::membership::PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let mut folder = world_doc(41, w.id, serde_json::json!({}));
    folder.doc_type = "asset_folder".into();
    folder.name = Some("Maps".into());
    folder.engine = Some(serde_json::json!({ "sort": 0 }));
    src.apply_intent(
        &ctx,
        w.id,
        vec![Operation::Create {
            doc: folder.clone(),
        }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let export_tmp = tempfile::tempdir().unwrap();
    let asset_id = Uuid::new_v4();
    let asset_dir = export_tmp.path().join(w.id.to_string());
    tokio::fs::create_dir_all(&asset_dir).await.unwrap();
    // Canonical + thumb on disk, but NO `.orig` — the row still claims one.
    tokio::fs::write(asset_dir.join(asset_id.to_string()), b"WEBPBYTES")
        .await
        .unwrap();
    tokio::fs::write(asset_dir.join(format!("{asset_id}.thumb.webp")), b"THUMB")
        .await
        .unwrap();
    src.insert_asset(&crate::data::asset::Asset {
        id: asset_id,
        world_id: w.id,
        storage_key: format!("{}/{asset_id}", w.id),
        original_name: "crypt.png".to_string(),
        content_type: "image/webp".to_string(),
        byte_size: 9,
        created_by: Some(gm),
        modified_at: 0,
        version: 3,
        folder_id: Some(folder.id),
        tags: vec![],
        derived_tags: vec![],
        meta: crate::data::asset::AssetMeta {
            width: Some(64),
            height: Some(32),
            has_alpha: true,
            animated: false,
            original_content_type: "image/png".into(),
            original_byte_size: 20,
            original_retained: true,
            conversion_note: None,
            duration_ms: None,
            sample_rate: None,
            sheet: Some(crate::data::asset::process::SheetMeta {
                rows: 2,
                cols: 2,
                count: 3,
                frame_ms: vec![100, 200, 300],
                width: 8,
                height: 8,
            }),
        },
    })
    .await
    .unwrap();
    src.set_asset_tags(
        asset_id,
        &["hero".into()],
        &[
            "Maps".into(),
            "image".into(),
            "transparent".into(),
            "webp".into(),
        ],
    )
    .await
    .unwrap();

    let export_data = src.export_world_rows(w.id).await.unwrap();
    assert_eq!(export_data.assets[0].tags, vec!["hero".to_string()]);
    assert_eq!(export_data.assets[0].folder_id, Some(folder.id));
    assert!(export_data.assets[0].meta.original_retained);
    let bytes =
        crate::world_bundle::write_bundle(&export_data, export_tmp.path(), Vec::new()).unwrap();
    let tar_path = export_tmp.path().join("bundle.tar");
    tokio::fs::write(&tar_path, &bytes).await.unwrap();

    let target = repo().await;
    target
        .create_user("gm9", None, ServerRole::User, 0)
        .await
        .unwrap();
    let import_tmp = tempfile::tempdir().unwrap();
    let import_data =
        crate::world_bundle::read_bundle(&tar_path, import_tmp.path(), &test_trash()).unwrap();
    assert_eq!(
        import_data.staged_siblings.len(),
        1,
        "only the thumb travelled"
    );
    target
        .import_world(import_data, &test_trash())
        .await
        .unwrap();

    let got = target.get_asset(asset_id).await.unwrap().unwrap();
    assert_eq!(got.folder_id, Some(folder.id));
    assert_eq!(got.tags, vec!["hero".to_string()]);
    assert_eq!(
        got.derived_tags,
        vec![
            "Maps".to_string(),
            "image".to_string(),
            "transparent".to_string(),
            "webp".to_string()
        ]
    );
    assert_eq!(got.version, 3);
    assert_eq!((got.meta.width, got.meta.height), (Some(64), Some(32)));
    assert_eq!(
        got.meta.sheet,
        Some(crate::data::asset::process::SheetMeta {
            rows: 2,
            cols: 2,
            count: 3,
            frame_ms: vec![100, 200, 300],
            width: 8,
            height: 8,
        }),
        "the sheet's flat columns survive export → import"
    );
    assert!(got.meta.has_alpha);
    assert_eq!(got.meta.original_content_type, "image/png");
    assert!(
        !got.meta.original_retained,
        "no .orig in the bundle ⇒ the flag is cleared"
    );
    let dir = import_tmp.path().join(w.id.to_string());
    assert_eq!(
        tokio::fs::read(dir.join(asset_id.to_string()))
            .await
            .unwrap(),
        b"WEBPBYTES"
    );
    assert_eq!(
        tokio::fs::read(dir.join(format!("{asset_id}.thumb.webp")))
            .await
            .unwrap(),
        b"THUMB"
    );
    assert!(!dir.join(format!("{asset_id}.orig")).exists());
    assert!(!dir.join(format!("{asset_id}.preview.webp")).exists());
    // No staging residue.
    let residue = std::fs::read_dir(&dir)
        .unwrap()
        .filter(|e| {
            e.as_ref()
                .unwrap()
                .file_name()
                .to_string_lossy()
                .contains("import-tmp")
        })
        .count();
    assert_eq!(residue, 0);
}

/// A minimal `WorldImportData` carrying `docs` and nothing else, world
/// metadata taken from `world_id`/`gm`. Shared by the post-loop
/// placement-check tests below.
fn placement_import_data(
    world_id: Uuid,
    gm_username: &str,
    docs: Vec<Document>,
) -> WorldImportData {
    WorldImportData {
        manifest: BundleManifest {
            schema_version: BUNDLE_SCHEMA_VERSION,
            world_id,
            world_name: "Placement World".to_string(),
            world_seq: 0,
            world_created_at: 0,
            world_updated_at: 0,
            exported_at_unix_ms: 0,
            row_counts: std::collections::BTreeMap::new(),
        },
        documents: docs
            .into_iter()
            .enumerate()
            .map(|(i, document)| ExportedDocumentRow {
                document,
                owner_username: None,
                seq: i as i64 + 1,
                created_seq: i as i64 + 1,
            })
            .collect(),
        events: vec![],
        members: vec![ExportedMemberRow {
            username: gm_username.to_string(),
            role: WorldRole::Gm,
        }],
        invites: vec![],
        assets: vec![],
        fog: vec![],
        settings: vec![],
        staged_assets: Vec::new(),
        staged_siblings: vec![],
    }
}

/// A 2-note mutual cycle fails at the FIRST insert (`a`'s parent `b` does not
/// exist yet), before the post-loop placement pass ever runs — this pins the
/// immediate (non-`DEFERRABLE`) `documents.parent_id` foreign key as the
/// mechanism, not an assumption. Rolled back: the world never commits.
#[tokio::test]
async fn import_world_rejects_a_two_note_mutual_cycle_via_the_immediate_fk() {
    let world_id = Uuid::new_v4();
    let a_id = crate::test_ids::test_uuid(101);
    let b_id = crate::test_ids::test_uuid(102);
    let a = note_doc(101, world_id, "a", Some(b_id));
    let b = note_doc(102, world_id, "b", Some(a_id));

    let target = repo().await;
    target
        .create_user("gm-cycle", None, ServerRole::User, 0)
        .await
        .unwrap();
    let import_data = placement_import_data(world_id, "gm-cycle", vec![a, b]);
    let err = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap_err();
    assert!(matches!(err, DataError::Sqlx(_)));

    let world_exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM worlds WHERE id = ?")
        .bind(world_id.to_string())
        .fetch_optional(target.pool())
        .await
        .unwrap();
    assert_eq!(world_exists, None);
}

/// Two parentless notes sharing an `id`, plus a third note parented to that
/// id, is rejected by the up-front duplicate-id check — before the Kahn
/// reorder ever runs a `children` decrement against the shared id twice.
#[tokio::test]
async fn import_world_rejects_a_bundle_with_duplicate_document_ids() {
    let world_id = Uuid::new_v4();
    let dup_id = crate::test_ids::test_uuid(108);
    let first = note_doc(108, world_id, "first", None);
    let second = note_doc(108, world_id, "second", None);
    let child = note_doc(109, world_id, "child", Some(dup_id));
    assert_eq!(first.id, dup_id);
    assert_eq!(second.id, dup_id);

    let target = repo().await;
    target
        .create_user("gm-dup-id", None, ServerRole::User, 0)
        .await
        .unwrap();
    let import_data = placement_import_data(world_id, "gm-dup-id", vec![first, second, child]);
    let err = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap_err();
    match &err {
        DataError::OpFailed(m) => assert!(
            m.contains(&dup_id.to_string()),
            "error message must name the duplicate id: {m}"
        ),
        other => panic!("expected DataError::OpFailed, got {other:?}"),
    }

    let world_exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM worlds WHERE id = ?")
        .bind(world_id.to_string())
        .fetch_optional(target.pool())
        .await
        .unwrap();
    assert_eq!(world_exists, None);
}

/// A self-parented note is rejected by the post-loop pass's explicit
/// `doc.parent_id == Some(doc.id)` check (both notes already inserted, so
/// the FK alone would not catch this — the row satisfies its own FK).
#[tokio::test]
async fn import_world_rejects_a_self_parented_note() {
    let world_id = Uuid::new_v4();
    let note_id = crate::test_ids::test_uuid(103);
    let note = note_doc(103, world_id, "self", Some(note_id));

    let target = repo().await;
    target
        .create_user("gm-self", None, ServerRole::User, 0)
        .await
        .unwrap();
    let import_data = placement_import_data(world_id, "gm-self", vec![note]);
    let err = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap_err();
    assert!(matches!(err, DataError::OpFailed(m) if m == "document cannot be its own parent"));

    let world_exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM worlds WHERE id = ?")
        .bind(world_id.to_string())
        .fetch_optional(target.pool())
        .await
        .unwrap();
    assert_eq!(world_exists, None);
}

/// A note whose parent is an actor (wrong type) is rejected by the post-loop
/// pass's `check_parent_placement` call (`check_note_parent`'s doc_type
/// rule), even though both documents insert successfully on their own.
#[tokio::test]
async fn import_world_rejects_a_note_parented_to_an_actor() {
    let world_id = Uuid::new_v4();
    let actor = world_doc(104, world_id, serde_json::json!({}));
    let note = note_doc(105, world_id, "child", Some(actor.id));

    let target = repo().await;
    target
        .create_user("gm-wrong-type", None, ServerRole::User, 0)
        .await
        .unwrap();
    let import_data = placement_import_data(world_id, "gm-wrong-type", vec![actor, note]);
    let err = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap_err();
    assert!(
        matches!(&err, DataError::OpFailed(m) if m == "note parent must be a note in the same world")
    );

    let world_exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM worlds WHERE id = ?")
        .bind(world_id.to_string())
        .fetch_optional(target.pool())
        .await
        .unwrap();
    assert_eq!(world_exists, None);
}

/// A `combat` document carrying a `parent_id` is rejected by the post-loop
/// pass's `validate_containment` call — a combat is never parented.
#[tokio::test]
async fn import_world_rejects_a_parented_combat_document() {
    let world_id = Uuid::new_v4();
    let scene = Uuid::new_v4();
    let parent = world_doc(106, world_id, serde_json::json!({}));
    let mut combat = combat_doc(107, world_id, scene, false);
    combat.parent_id = Some(parent.id);

    let target = repo().await;
    target
        .create_user("gm-combat", None, ServerRole::User, 0)
        .await
        .unwrap();
    let import_data = placement_import_data(world_id, "gm-combat", vec![parent, combat]);
    let err = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap_err();
    assert!(
        matches!(&err, DataError::OpFailed(m) if m == "a combat document cannot have a parent")
    );

    let world_exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM worlds WHERE id = ?")
        .bind(world_id.to_string())
        .fetch_optional(target.pool())
        .await
        .unwrap();
    assert_eq!(world_exists, None);
}

/// A valid bundle where a child note's id sorts BEFORE its parent's id still
/// imports successfully — the case a per-row placement check inside the
/// insert loop would spuriously reject, since `export_world_rows` orders
/// documents by id and a lower-id child would then be checked before its
/// higher-id parent exists.
#[tokio::test]
async fn import_world_accepts_a_child_note_sorting_before_its_parent() {
    let world_id = Uuid::new_v4();
    // `test_uuid` preserves `from_u128`'s ordering by value for small n, so the child
    // (lower id) is placed FIRST in the `documents` list below — exactly
    // the ordering `export_world_rows`'s `ORDER BY documents.id` produces
    // for a real export where the child happened to receive a lower id.
    let child_id = crate::test_ids::test_uuid(1);
    let parent_id = crate::test_ids::test_uuid(2);
    let parent = note_doc(2, world_id, "parent", None);
    let child = note_doc(1, world_id, "child", Some(parent_id));
    assert!(child.id < parent.id, "child must sort before its parent");

    let target = repo().await;
    target
        .create_user("gm-order", None, ServerRole::User, 0)
        .await
        .unwrap();
    let import_data = placement_import_data(world_id, "gm-order", vec![child.clone(), parent]);
    let summary = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap();
    assert_eq!(summary.world_id, world_id);

    let stored_parent: Option<String> =
        sqlx::query_scalar("SELECT parent_id FROM documents WHERE id = ?")
            .bind(child_id.to_string())
            .fetch_one(target.pool())
            .await
            .unwrap();
    assert_eq!(stored_parent, Some(parent_id.to_string()));
}

/// A valid `asset_folder` tree (parent created after its child in the
/// documents list) round-trips through import.
#[tokio::test]
async fn import_world_accepts_a_valid_asset_folder_tree() {
    let world_id = Uuid::new_v4();
    let root_id = crate::test_ids::test_uuid(3);
    let root = folder_doc(3, world_id, "Root", None);
    let child = folder_doc(4, world_id, "Child", Some(root_id));
    let child_id = child.id;

    let target = repo().await;
    target
        .create_user("gm-folders", None, ServerRole::User, 0)
        .await
        .unwrap();
    // Child listed before its parent, same ordering hazard as the note test
    // above, over the OTHER doc_type `check_parent_placement` covers.
    let import_data = placement_import_data(world_id, "gm-folders", vec![child, root]);
    let summary = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap();
    assert_eq!(summary.world_id, world_id);

    let stored_parent: Option<String> =
        sqlx::query_scalar("SELECT parent_id FROM documents WHERE id = ?")
            .bind(child_id.to_string())
            .fetch_one(target.pool())
            .await
            .unwrap();
    assert_eq!(stored_parent, Some(root_id.to_string()));
}

/// A bundle whose only document — a parentless note — carries a `scope`
/// naming a different, already-existing world is rejected outright: nothing
/// in `document_row_columns` or `check_parent_placement` ever checks a
/// document's OWN scope against the bundle's target world, only a document's
/// PARENT's scope. Neither the new world nor a stray row under the other
/// world is left behind.
#[tokio::test]
async fn import_world_rejects_a_document_whose_own_scope_names_a_different_world() {
    use crate::data::document::Scope;

    let target = repo().await;
    let gm = target
        .create_user("gm-scope-orphan", None, ServerRole::User, 0)
        .await
        .unwrap();
    let other_world = target.create_world_owned("Other", gm, 0).await.unwrap();

    let world_id = Uuid::new_v4();
    let mut note = note_doc(200, world_id, "orphan", None);
    note.scope = Scope::World {
        world_id: other_world.id,
    };

    let import_data = placement_import_data(world_id, "gm-scope-orphan", vec![note]);
    let err = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap_err();
    assert!(
        matches!(&err, DataError::OpFailed(m) if m == "document scope does not match the command's world")
    );

    let world_exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM worlds WHERE id = ?")
        .bind(world_id.to_string())
        .fetch_optional(target.pool())
        .await
        .unwrap();
    assert_eq!(world_exists, None);
    let other_world_doc_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM documents WHERE world_id = ?")
            .bind(other_world.id.to_string())
            .fetch_one(target.pool())
            .await
            .unwrap();
    assert_eq!(other_world_doc_count, 0);
}

/// A bundle whose PARENT note carries a foreign `scope` while its child is
/// correctly scoped to the bundle's target world is rejected on the parent's
/// own scope, at the same per-row check the orphan-document case above
/// exercises — the child being valid does not let the parent's mismatch
/// through.
#[tokio::test]
async fn import_world_rejects_when_only_the_parent_document_has_a_foreign_scope() {
    use crate::data::document::Scope;

    let target = repo().await;
    let gm = target
        .create_user("gm-scope-parent", None, ServerRole::User, 0)
        .await
        .unwrap();
    let other_world = target.create_world_owned("Other2", gm, 0).await.unwrap();

    let world_id = Uuid::new_v4();
    let mut parent = note_doc(201, world_id, "parent", None);
    parent.scope = Scope::World {
        world_id: other_world.id,
    };
    let child = note_doc(202, world_id, "child", Some(parent.id));

    let import_data = placement_import_data(world_id, "gm-scope-parent", vec![parent, child]);
    let err = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap_err();
    assert!(
        matches!(&err, DataError::OpFailed(m) if m == "document scope does not match the command's world")
    );

    let world_exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM worlds WHERE id = ?")
        .bind(world_id.to_string())
        .fetch_optional(target.pool())
        .await
        .unwrap();
    assert_eq!(world_exists, None);
}

// ---------- sandboxed validators over import_world's bulk writes ----------

/// Writes one installed-module folder under `dir/<id>/` declaring a validator
/// for `doc_type`, compiled from `wat_src` at test time — the import-side twin
/// of the same small fixture the intent-chokepoint tests use (kept private to
/// each sibling test module).
fn write_import_validator_module(dir: &std::path::Path, id: &str, doc_type: &str, wat_src: &str) {
    let module_dir = dir.join(id);
    std::fs::create_dir_all(&module_dir).unwrap();
    std::fs::write(
        module_dir.join("module.json"),
        serde_json::json!({
            "id": id,
            "version": "1.0.0",
            "engines": { "shadowcat": "*" },
            "validators": [{ "docType": doc_type, "wasm": "v.wasm" }],
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        module_dir.join("v.wasm"),
        wat::parse_str(wat_src).expect("valid WAT fixture"),
    )
    .unwrap();
}

/// No `validate` export at all — every call faults with `FaultKind::BadAbi`, the
/// cheapest deterministic fault.
const IMPORT_FAULTING_WAT: &str = r#"
  (module
    (memory (export "memory") 1)
    (func (export "alloc") (param i32) (result i32) (i32.const 0)))
"#;

/// Always accepts.
const IMPORT_ACCEPTING_WAT: &str = r#"
  (module
    (memory (export "memory") 1)
    (func (export "alloc") (param i32) (result i32) (i32.const 0))
    (func (export "validate") (param i32 i32) (result i32) (i32.const 0)))
"#;

/// Always refuses with `reason` stored at a static offset.
fn import_refusing_wat(reason: &str) -> String {
    format!(
        r#"
  (module
    (memory (export "memory") 1)
    (data (i32.const 2048) "{reason}")
    (func (export "alloc") (param i32) (result i32) (i32.const 1024))
    (func (export "validate") (param i32 i32) (result i32) (i32.const 1))
    (func (export "reason_ptr") (result i32) (i32.const 2048))
    (func (export "reason_len") (result i32) (i32.const {len})))
"#,
        len = reason.len()
    )
}

/// Rebuilds the `WorldImportData` shape `read_bundle` would produce, from an
/// in-memory export plus caller-chosen `settings` rows.
fn import_data_with_settings(
    export_data: &crate::data::world_bundle::WorldExportData,
    settings: Vec<crate::data::world_bundle::ExportedSettingRow>,
) -> crate::data::world_bundle::WorldImportData {
    crate::data::world_bundle::WorldImportData {
        manifest: export_data.manifest.clone(),
        documents: export_data.documents.clone(),
        events: export_data.events.clone(),
        members: export_data.members.clone(),
        invites: export_data.invites.clone(),
        assets: export_data.assets.clone(),
        fog: export_data.fog.clone(),
        settings,
        staged_assets: Vec::new(),
        staged_siblings: vec![],
    }
}

/// A source repo holding one world with one `item` document carrying `system`,
/// exported in-memory. `item` is a client-side doc_type (no engine body), so
/// the bundle exercises the `system` band only.
async fn exported_item_world(
    id: u128,
    system: serde_json::Value,
) -> (SqliteRepository, crate::data::document::World) {
    let src = repo().await;
    let gm = src
        .create_user("gm-import-sandbox", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = src
        .create_world_owned("ImportSandbox", gm, 0)
        .await
        .unwrap();
    let mut doc = world_doc(id, w.id, system);
    doc.doc_type = "item".into();
    doc.engine = None;
    let mut conn = src.pool().acquire().await.unwrap();
    SqliteRepository::upsert_document(&mut conn, &doc, 1)
        .await
        .unwrap();
    drop(conn);
    (src, w)
}

#[tokio::test]
async fn import_world_refuses_a_bundle_document_a_validator_rejects() {
    let dir = tempfile::tempdir().unwrap();
    write_import_validator_module(
        dir.path(),
        "mod-x",
        "item",
        &import_refusing_wat("hp must stay positive"),
    );
    let (src, w) = exported_item_world(31, serde_json::json!({ "hp": -1 })).await;
    let export_data = src.export_world_rows(w.id).await.unwrap();

    // The bundle's own settings record the world having opted into mod-x's
    // validators — the same per-world enablement record a live world stores.
    let mut settings = export_data.settings.clone();
    settings.push(crate::data::world_bundle::ExportedSettingRow {
        key: world_modules_key(w.id),
        value: serde_json::json!([{ "id": "mod-x", "validators_enabled": true }]).to_string(),
    });

    let target = SqliteRepository::connect("sqlite::memory:")
        .await
        .unwrap()
        .with_modules_dir(dir.path());
    let err = target
        .import_world(
            import_data_with_settings(&export_data, settings),
            &test_trash(),
        )
        .await
        .unwrap_err();
    let DataError::OpFailed(msg) = err else {
        panic!("expected OpFailed, got {err:?}");
    };
    assert!(
        msg.contains("validator ") && msg.contains("hp must stay positive"),
        "the import refusal must carry the validator's reason: {msg}"
    );
    // Zero partial state: nothing from the refused bundle landed.
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM documents WHERE world_id = ?")
        .bind(w.id.to_string())
        .fetch_one(target.pool())
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn import_world_rejects_a_schema_violating_bundle_before_any_validator_runs() {
    let dir = tempfile::tempdir().unwrap();
    // An ALWAYS-FAULTING validator: if the structural pre-pass did not run
    // first, the import would fail with `DataError::Validator` instead.
    write_import_validator_module(dir.path(), "mod-x", "item", IMPORT_FAULTING_WAT);
    let (src, w) = exported_item_world(32, serde_json::json!({ "hp": "not-a-number" })).await;
    let export_data = src.export_world_rows(w.id).await.unwrap();

    let mut settings = export_data.settings.clone();
    settings.push(crate::data::world_bundle::ExportedSettingRow {
        key: world_modules_key(w.id),
        value: serde_json::json!([{ "id": "mod-x", "validators_enabled": true }]).to_string(),
    });
    settings.push(crate::data::world_bundle::ExportedSettingRow {
        key: world_schemas_key(w.id),
        value: serde_json::json!([{
            "module_id": "example-system",
            "version": "1",
            "schema_format": 1,
            "doc_type": "item",
            "subtree_pointer": "/system/hp",
            "schema": { "type": "number" },
        }])
        .to_string(),
    });

    let target = SqliteRepository::connect("sqlite::memory:")
        .await
        .unwrap()
        .with_modules_dir(dir.path());
    let err = target
        .import_world(
            import_data_with_settings(&export_data, settings),
            &test_trash(),
        )
        .await
        .unwrap_err();
    assert!(
        matches!(err, DataError::SchemaViolation { .. }),
        "a structural-schema violation must surface as the structural error, never DataError::Validator: {err:?}"
    );
}

#[tokio::test]
async fn import_world_judges_with_bundle_validators_but_persists_opted_out() {
    let dir = tempfile::tempdir().unwrap();
    // An accepting validator for "item": the bundle's documents pass their
    // declared validators and import cleanly (the judgment half — that a
    // bundle's declared validators DO run over the import — is pinned by
    // `import_world_refuses_a_bundle_document_a_validator_rejects` above)…
    write_import_validator_module(dir.path(), "mod-x", "item", IMPORT_ACCEPTING_WAT);
    let (src, w) = exported_item_world(33, serde_json::json!({ "hp": 3 })).await;
    let export_data = src.export_world_rows(w.id).await.unwrap();

    // …while its settings record the source world opted INTO that validator.
    let mut settings = export_data.settings.clone();
    settings.push(crate::data::world_bundle::ExportedSettingRow {
        key: world_modules_key(w.id),
        value: serde_json::json!([{ "id": "mod-x", "validators_enabled": true }]).to_string(),
    });

    let target = SqliteRepository::connect("sqlite::memory:")
        .await
        .unwrap()
        .with_modules_dir(dir.path());
    target
        .import_world(
            import_data_with_settings(&export_data, settings),
            &test_trash(),
        )
        .await
        .expect("a bundle whose documents pass their declared validators imports cleanly");

    // …but the persisted enablement record arrives with validators_enabled
    // forced OFF — opting a world into third-party code is the GM's own act,
    // never something a bundle may carry in.
    let entries = target.world_enabled_modules(w.id).await.unwrap();
    assert_eq!(
        entries,
        vec![crate::modules::WorldModuleEntry {
            id: "mod-x".into(),
            validators_enabled: false,
        }]
    );
    // And the imported document is live (the import itself was not blocked).
    assert!(target
        .get_document(crate::test_ids::test_uuid(33))
        .await
        .unwrap()
        .is_some());
}

/// A scene with fog on two levels for one user must round-trip with BOTH levels intact.
/// INVARIANT: `level_id` is part of `explored_fog`'s primary key, so the bundle row must carry it.
/// A bundle row without it gives two levels of one scene the same identity, and the import's
/// second insert then violates that key (SQLite code 1555, "UNIQUE constraint failed") — which
/// aborts the whole import transaction rather than collapsing to one level.
#[tokio::test]
async fn fog_on_two_levels_of_one_scene_round_trips_with_both_levels_intact() {
    let src = repo().await;
    let gm = src
        .create_user("gm-two-level", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = src
        .create_world_owned("Two Level World", gm, 0)
        .await
        .unwrap();
    let scene = crate::test_ids::test_uuid(50);
    src.set_explored(w.id, scene, "l1", gm, &[1, 1, 1])
        .await
        .unwrap();
    src.set_explored(w.id, scene, "l2", gm, &[2, 2, 2])
        .await
        .unwrap();

    let export_data = src.export_world_rows(w.id).await.unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let bytes = crate::world_bundle::write_bundle(&export_data, tmp.path(), Vec::new()).unwrap();
    let tar_path = tmp.path().join("bundle.tar");
    tokio::fs::write(&tar_path, &bytes).await.unwrap();

    let target = repo().await;
    target
        .create_user("gm-two-level", None, ServerRole::User, 0)
        .await
        .unwrap();
    let import_tmp = tempfile::tempdir().unwrap();
    let import_data =
        crate::world_bundle::read_bundle(&tar_path, import_tmp.path(), &test_trash()).unwrap();
    let summary = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap();
    assert_eq!(summary.skipped_fog, 0);

    let target_gm = sqlx::query_scalar::<_, String>("SELECT id FROM users WHERE username = ?")
        .bind("gm-two-level")
        .fetch_one(target.pool())
        .await
        .unwrap();
    let l1 = target
        .get_explored(scene, "l1", Uuid::parse_str(&target_gm).unwrap())
        .await
        .unwrap()
        .unwrap();
    let l2 = target
        .get_explored(scene, "l2", Uuid::parse_str(&target_gm).unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(l1, vec![1, 1, 1]);
    assert_eq!(l2, vec![2, 2, 2]);
}

/// A Shared-mode scene's pool row (keyed by the reserved `Uuid::nil()` sentinel) must round-trip
/// through export/import WITHOUT a username, never dropped by an inner join against `users` and
/// never counted as a skipped/unresolvable row.
#[tokio::test]
async fn shared_pool_fog_row_round_trips_without_a_username() {
    let src = repo().await;
    let gm = src
        .create_user("gm-pool", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = src.create_world_owned("Pool World", gm, 0).await.unwrap();
    let scene = crate::test_ids::test_uuid(51);
    src.set_explored(w.id, scene, "", Uuid::nil(), &[9, 9, 9])
        .await
        .unwrap();

    let export_data = src.export_world_rows(w.id).await.unwrap();
    let pool_row = export_data
        .fog
        .iter()
        .find(|r| r.scene_id == scene)
        .expect("the pool row must be present in the export, not dropped");
    assert!(
        pool_row.pool,
        "the row's user_id is nil, so pool must be true"
    );
    assert_eq!(
        pool_row.username, None,
        "a pool row carries no username to export"
    );

    let tmp = tempfile::tempdir().unwrap();
    let bytes = crate::world_bundle::write_bundle(&export_data, tmp.path(), Vec::new()).unwrap();
    let tar_path = tmp.path().join("bundle.tar");
    tokio::fs::write(&tar_path, &bytes).await.unwrap();

    let target = repo().await;
    target
        .create_user("gm-pool", None, ServerRole::User, 0)
        .await
        .unwrap();
    let import_tmp = tempfile::tempdir().unwrap();
    let import_data =
        crate::world_bundle::read_bundle(&tar_path, import_tmp.path(), &test_trash()).unwrap();
    let summary = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap();
    assert_eq!(
        summary.skipped_fog, 0,
        "a pool row must never be counted as skipped"
    );
    let pooled = target.get_explored(scene, "", Uuid::nil()).await.unwrap();
    assert_eq!(pooled, Some(vec![9, 9, 9]));
}

/// An orphan `explored_fog` row (a real, non-nil `user_id` with no matching `users` row —
/// theoretically reachable since the table carries no FK) is classified `pool: false` at export
/// (never merged into the pool because its username happens to be absent too) and is
/// skipped-and-counted at import, exactly like an unresolvable `world_members` row — never
/// silently absorbed.
#[tokio::test]
async fn orphan_fog_row_is_classified_apart_from_the_pool_and_skipped_and_counted() {
    let src = repo().await;
    let gm = src
        .create_user("gm-orphan", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = src.create_world_owned("Orphan World", gm, 0).await.unwrap();
    let scene = crate::test_ids::test_uuid(52);
    // A real, non-nil, non-existent user id — simulates a dangling row this FK-less table
    // permits in principle, without relying on `delete_user`'s own purge behavior.
    let ghost = crate::test_ids::test_uuid(0xFEED);
    src.set_explored(w.id, scene, "", ghost, &[3, 3, 3])
        .await
        .unwrap();

    let export_data = src.export_world_rows(w.id).await.unwrap();
    let orphan_row = export_data
        .fog
        .iter()
        .find(|r| r.scene_id == scene)
        .expect("the orphan row must still be present in the export, not silently dropped");
    assert!(
        !orphan_row.pool,
        "a non-nil user_id must NEVER classify as the pool, even with no resolved username"
    );
    assert_eq!(orphan_row.username, None);

    let tmp = tempfile::tempdir().unwrap();
    let bytes = crate::world_bundle::write_bundle(&export_data, tmp.path(), Vec::new()).unwrap();
    let tar_path = tmp.path().join("bundle.tar");
    tokio::fs::write(&tar_path, &bytes).await.unwrap();

    let target = repo().await;
    let import_tmp = tempfile::tempdir().unwrap();
    let import_data =
        crate::world_bundle::read_bundle(&tar_path, import_tmp.path(), &test_trash()).unwrap();
    let summary = target
        .import_world(import_data, &test_trash())
        .await
        .unwrap();
    assert_eq!(
        summary.skipped_fog, 1,
        "the orphan row is skipped-and-counted, not silently absorbed"
    );
    assert!(
        target
            .get_explored(scene, "", Uuid::nil())
            .await
            .unwrap()
            .is_none(),
        "an orphan row must never be merged into the pool bucket"
    );
}

/// A failed asset-file finalize trashes both the files already renamed to their final names and
/// the staged files still waiting. Replacing either discard with an outright removal leaves its
/// entry out of the trash; dropping the first leaves the finalized file in the asset directory;
/// dropping the second leaves the staged file there.
#[tokio::test]
async fn import_world_trashes_finalized_and_staged_files_when_a_rename_fails() {
    let src = repo().await;
    let gm = src
        .create_user("gm-rename-fail", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = src
        .create_world_owned("W-rename-fail", gm, 0)
        .await
        .unwrap();
    let export_data = src.export_world_rows(w.id).await.unwrap();

    let dir = tempfile::tempdir().unwrap();
    let first_id = crate::test_ids::test_uuid(701);
    let missing_id = crate::test_ids::test_uuid(702);
    let last_id = crate::test_ids::test_uuid(703);
    let first_staged = dir.path().join(format!("{first_id}.a.import-tmp"));
    let missing_staged = dir.path().join(format!("{missing_id}.b.import-tmp"));
    let last_staged = dir.path().join(format!("{last_id}.c.import-tmp"));
    std::fs::write(&first_staged, b"first").unwrap();
    std::fs::write(&last_staged, b"last").unwrap();

    let import_data = crate::data::world_bundle::WorldImportData {
        manifest: export_data.manifest.clone(),
        documents: export_data.documents.clone(),
        events: export_data.events.clone(),
        members: export_data.members.clone(),
        invites: export_data.invites.clone(),
        assets: export_data.assets.clone(),
        fog: export_data.fog.clone(),
        settings: export_data.settings.clone(),
        // The middle file does not exist, so its rename fails after the first one succeeded.
        staged_assets: vec![
            (first_id, first_staged),
            (missing_id, missing_staged),
            (last_id, last_staged.clone()),
        ],
        staged_siblings: vec![],
    };
    let trash_dir = tempfile::tempdir().unwrap();
    let trash = crate::trash::Trash::new(
        trash_dir.path().join("trash"),
        crate::trash::TrashRetention::default(),
    );
    let target = repo().await;
    let err = target.import_world(import_data, &trash).await.unwrap_err();
    assert!(
        err.to_string()
            .contains("failed to finalize imported asset file"),
        "unexpected error: {err}"
    );

    let mut names: Vec<String> = trash
        .list()
        .unwrap()
        .iter()
        .map(|e| {
            e.manifest
                .original_path
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    names.sort();
    let mut expected = vec![
        first_id.to_string(),
        last_staged
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned(),
    ];
    expected.sort();
    assert_eq!(names, expected);
    assert!(!dir.path().join(first_id.to_string()).exists());
    assert!(!last_staged.exists());
}

/// A trash that removes outright: these tests never inspect trashed files.
fn test_trash() -> crate::trash::Trash {
    crate::trash::Trash::new(
        std::env::temp_dir().join("shadowcat-test-trash"),
        crate::trash::TrashRetention::Disabled,
    )
}
