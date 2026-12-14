use super::*;
use crate::auth::role::ServerRole;
use crate::chat::rolls::RollError;
use crate::chat::DocLinkTarget;
use crate::data::asset::{Asset, AssetMeta};
use crate::data::sqlite::SqliteRepository;
use uuid::Uuid;

async fn seed_world() -> (SqliteRepository, Uuid) {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let gm = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = repo.create_world_owned("W", gm, 0).await.unwrap();
    (repo, w.id)
}

/// Seeds a minimal in-world asset row and returns its id.
async fn seed_asset(repo: &SqliteRepository, world_id: Uuid) -> Uuid {
    let id = Uuid::new_v4();
    let asset = Asset {
        id,
        world_id,
        storage_key: format!("{world_id}/{id}"),
        original_name: "map.png".to_string(),
        content_type: "image/png".to_string(),
        byte_size: 10,
        created_by: None,
        modified_at: 0,
        version: 1,
        folder_id: None,
        tags: Vec::new(),
        derived_tags: Vec::new(),
        meta: AssetMeta::unprocessed("image/png", 10),
    };
    repo.insert_asset(&asset).await.unwrap();
    id
}

#[tokio::test]
async fn text_only_body_matches_sanitize_byte_identically() {
    let (repo, world_id) = seed_world().await;
    let policy = ChatContentPolicy::default();
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let (got, _image_urls, _) = compose_message("hello world", deps, ScanMode::Execute)
        .await
        .unwrap();
    assert_eq!(got, sanitize::sanitize("hello world", &policy).segments);
}

#[tokio::test]
async fn inline_roll_executes_under_execute_mode() {
    let (repo, world_id) = seed_world().await;
    let policy = ChatContentPolicy::default();
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let (got, _image_urls, _) = compose_message("roll [[1d6]] now", deps, ScanMode::Execute)
        .await
        .unwrap();
    assert!(
        got.iter().any(|s| matches!(s, Segment::RollEmbed { .. })),
        "expected a RollEmbed segment, got {got:?}"
    );
}

#[tokio::test]
async fn inline_roll_refused_under_no_execute_mode() {
    let (repo, world_id) = seed_world().await;
    let policy = ChatContentPolicy::default();
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let err = compose_message("roll [[1d6]] now", deps, ScanMode::NoExecute)
        .await
        .unwrap_err();
    assert!(matches!(err, ComposeError::Inline));
}

#[tokio::test]
async fn button_span_validates_without_rolling() {
    let (repo, world_id) = seed_world().await;
    let policy = ChatContentPolicy::default();
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let (got, _image_urls, _) = compose_message("[[roll:1d20|Attack]]", deps, ScanMode::NoExecute)
        .await
        .unwrap();
    assert_eq!(
        got,
        vec![Segment::RollButton {
            formula: "1d20".to_string(),
            label: Some("Attack".to_string()),
            flavor: None,
        }]
    );
}

#[tokio::test]
async fn doc_link_span_stores_target_and_label() {
    let (repo, world_id) = seed_world().await;
    let policy = ChatContentPolicy::default();
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let id = "00000000-0000-0000-0000-000000000001";
    let (got, _image_urls, _) =
        compose_message(&format!("[[doc:{id}|My Doc]]"), deps, ScanMode::NoExecute)
            .await
            .unwrap();
    assert_eq!(
        got,
        vec![Segment::DocLink {
            target: DocLinkTarget::Doc {
                doc_id: id.parse().unwrap(),
                embedded_path: None,
            },
            label: Some("My Doc".to_string()),
        }]
    );
}

#[tokio::test]
async fn a_scan_error_surfaces_as_compose_error_roll() {
    let (repo, world_id) = seed_world().await;
    let policy = ChatContentPolicy::default();
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let err = compose_message("[[unterminated", deps, ScanMode::NoExecute)
        .await
        .unwrap_err();
    assert!(matches!(err, ComposeError::Roll(RollError::Unterminated)));
}

fn images_on_policy() -> ChatContentPolicy {
    ChatContentPolicy {
        images: Some(true),
        ..Default::default()
    }
}

#[tokio::test]
async fn asset_span_stores_an_image_segment_when_images_are_enabled() {
    let (repo, world_id) = seed_world().await;
    let asset_id = seed_asset(&repo, world_id).await;
    let policy = images_on_policy();
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let (got, _image_urls, _) = compose_message(
        &format!("[[asset:{asset_id}|a map]]"),
        deps,
        ScanMode::NoExecute,
    )
    .await
    .unwrap();
    assert_eq!(
        got,
        vec![Segment::Image {
            asset_id,
            alt: "a map".to_string(),
        }]
    );
}

#[tokio::test]
async fn asset_span_with_no_alt_stores_empty_alt() {
    let (repo, world_id) = seed_world().await;
    let asset_id = seed_asset(&repo, world_id).await;
    let policy = images_on_policy();
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let (got, _image_urls, _) =
        compose_message(&format!("[[asset:{asset_id}]]"), deps, ScanMode::NoExecute)
            .await
            .unwrap();
    assert_eq!(
        got,
        vec![Segment::Image {
            asset_id,
            alt: String::new(),
        }]
    );
}

#[tokio::test]
async fn asset_span_is_refused_when_images_are_disabled() {
    let (repo, world_id) = seed_world().await;
    let asset_id = seed_asset(&repo, world_id).await;
    let policy = ChatContentPolicy::default();
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let err = compose_message(
        &format!("[[asset:{asset_id}|a map]]"),
        deps,
        ScanMode::NoExecute,
    )
    .await
    .unwrap_err();
    assert!(matches!(err, ComposeError::Roll(RollError::ImagesDisabled)));
}

#[tokio::test]
async fn asset_span_referencing_a_foreign_world_asset_is_unknown() {
    let (repo, world_id) = seed_world().await;
    let other_gm = repo
        .create_user("other-gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let other_world = repo.create_world_owned("Other", other_gm, 0).await.unwrap();
    let asset_id = seed_asset(&repo, other_world.id).await;
    let policy = images_on_policy();
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let err = compose_message(
        &format!("[[asset:{asset_id}|a map]]"),
        deps,
        ScanMode::NoExecute,
    )
    .await
    .unwrap_err();
    assert!(matches!(err, ComposeError::Roll(RollError::UnknownAsset)));
}

#[tokio::test]
async fn asset_span_referencing_a_nonexistent_asset_is_unknown() {
    let (repo, world_id) = seed_world().await;
    let policy = images_on_policy();
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let err = compose_message(
        &format!("[[asset:{}|a map]]", Uuid::new_v4()),
        deps,
        ScanMode::NoExecute,
    )
    .await
    .unwrap_err();
    assert!(matches!(err, ComposeError::Roll(RollError::UnknownAsset)));
}

#[tokio::test]
async fn asset_span_with_a_malformed_id_is_malformed() {
    let (repo, world_id) = seed_world().await;
    let policy = images_on_policy();
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let err = compose_message("[[asset:not-a-uuid|a map]]", deps, ScanMode::NoExecute)
        .await
        .unwrap_err();
    assert!(matches!(
        err,
        ComposeError::Roll(RollError::MalformedAssetSpan)
    ));
}

#[tokio::test]
async fn asset_span_with_over_long_alt_is_refused() {
    let (repo, world_id) = seed_world().await;
    let asset_id = seed_asset(&repo, world_id).await;
    let policy = images_on_policy();
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let long_alt = "a".repeat(crate::chat::MAX_IMAGE_ALT_CHARS + 1);
    let err = compose_message(
        &format!("[[asset:{asset_id}|{long_alt}]]"),
        deps,
        ScanMode::NoExecute,
    )
    .await
    .unwrap_err();
    assert!(matches!(err, ComposeError::Roll(RollError::AltTooLong)));
}

fn rich_text_policy() -> ChatContentPolicy {
    ChatContentPolicy {
        markdown: Some(true),
        hyperlinks: Some(true),
        images: Some(false),
        ..Default::default()
    }
}

#[test]
fn compose_static_sanitizes_text_under_the_passed_policy() {
    let policy = rich_text_policy();
    let got = compose_static(
        "**bold** <b>raw</b> [a link](https://x.example)",
        &policy,
        8,
    )
    .unwrap();
    let html = match got.as_slice() {
        [Segment::Html { sanitized_html }] => sanitized_html,
        other => panic!("expected one Html segment, got {other:?}"),
    };
    assert!(html.contains("<a href"), "hyperlinks stay live: {html}");
    assert!(!html.contains("<img"), "images policy is off: {html}");
    assert!(
        html.contains("&lt;b&gt;") || !html.contains("<b>raw</b>"),
        "a raw <b> tag is escaped when html is off: {html}"
    );
}

#[test]
fn compose_static_inline_span_becomes_a_button_never_a_roll_embed() {
    let policy = ChatContentPolicy::default();
    let got = compose_static("roll [[1d6]] now", &policy, 8).unwrap();
    assert_eq!(
        got.iter()
            .filter(|s| matches!(s, Segment::RollButton { .. }))
            .count(),
        1,
        "expected exactly one RollButton, got {got:?}"
    );
    assert!(
        !got.iter().any(|s| matches!(s, Segment::RollEmbed { .. })),
        "a static body never executes a roll: {got:?}"
    );
    assert!(matches!(
        got.iter()
            .find(|s| matches!(s, Segment::RollButton { .. }))
            .unwrap(),
        Segment::RollButton { label: None, .. }
    ));
}

#[test]
fn compose_static_button_span_becomes_a_labeled_button() {
    let policy = ChatContentPolicy::default();
    let got = compose_static("[[roll:1d20|Luck]]", &policy, 8).unwrap();
    assert_eq!(
        got,
        vec![Segment::RollButton {
            formula: "1d20".to_string(),
            label: Some("Luck".to_string()),
            flavor: None,
        }]
    );
}

#[test]
fn compose_static_a_formula_with_a_target_validates_under_the_default_context() {
    let policy = ChatContentPolicy::default();
    let got = compose_static("[[4d6t15]]", &policy, 8).unwrap();
    assert!(matches!(got.as_slice(), [Segment::RollButton { .. }]));
}

#[test]
fn compose_static_doc_link_span_passes_through() {
    let policy = ChatContentPolicy::default();
    let id = "00000000-0000-0000-0000-000000000001";
    let got = compose_static(&format!("[[doc:{id}|My Doc]]"), &policy, 8).unwrap();
    assert_eq!(
        got,
        vec![Segment::DocLink {
            target: DocLinkTarget::Doc {
                doc_id: id.parse().unwrap(),
                embedded_path: None,
            },
            label: Some("My Doc".to_string()),
        }]
    );
}

#[test]
fn compose_static_asset_span_becomes_an_image_with_no_existence_check() {
    let policy = ChatContentPolicy::default();
    let asset_id = Uuid::new_v4();
    let got = compose_static(&format!("[[asset:{asset_id}|a map]]"), &policy, 8).unwrap();
    assert_eq!(
        got,
        vec![Segment::Image {
            asset_id,
            alt: "a map".to_string(),
        }]
    );
}

#[test]
fn compose_static_over_long_alt_is_refused() {
    let policy = ChatContentPolicy::default();
    let asset_id = Uuid::new_v4();
    let long_alt = "a".repeat(crate::chat::MAX_IMAGE_ALT_CHARS + 1);
    let err = compose_static(&format!("[[asset:{asset_id}|{long_alt}]]"), &policy, 8).unwrap_err();
    assert!(matches!(err, RollError::AltTooLong));
}

#[test]
fn compose_static_malformed_span_propagates_the_scan_error() {
    let policy = ChatContentPolicy::default();
    let err = compose_static("[[doc:not-a-uuid|x]]", &policy, 8).unwrap_err();
    assert!(matches!(err, RollError::MalformedDocLink));
}

#[test]
fn compose_static_unterminated_span_propagates_the_scan_error() {
    let policy = ChatContentPolicy::default();
    let err = compose_static("[[unterminated", &policy, 8).unwrap_err();
    assert!(matches!(err, RollError::Unterminated));
}

#[test]
fn compose_static_over_cap_spans_are_refused_as_too_many_inline() {
    let policy = ChatContentPolicy::default();
    let body = "[[1d6]] ".repeat(65);
    let err = compose_static(&body, &policy, 64).unwrap_err();
    assert!(matches!(err, RollError::TooManyInline(65)));
}

#[tokio::test]
async fn markdown_image_urls_are_collected_from_a_text_chunk_alongside_a_doc_link() {
    let (repo, world_id) = seed_world().await;
    let policy = ChatContentPolicy {
        markdown: Some(true),
        images: Some(true),
        ..Default::default()
    };
    let deps = ComposeDeps {
        repo: &repo,
        world_id,
        channel: "general",
        actor_owner: None,
        policy: &policy,
        author: Uuid::nil(),
    };
    let id = "00000000-0000-0000-0000-000000000001";
    let (_got, image_urls, _) = compose_message(
        &format!("![a map](https://x.example/a.png) [[doc:{id}|My Doc]]"),
        deps,
        ScanMode::NoExecute,
    )
    .await
    .unwrap();
    assert_eq!(
        image_urls,
        vec![sanitize::ImageSource {
            url: "https://x.example/a.png".to_string(),
            alt: "a map".to_string(),
        }]
    );
}
