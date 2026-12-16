//! Integration proof of `handle_send_message`'s roll stage.
//!
//! The stage actually executes dice notation at ingest, authors a `MessageKind::System` whisper
//! notice on failure instead of the intended message, interleaves inline rolls/buttons with
//! sanitized text, and never re-executes a roll on edit. The test drives
//! `handle_send_message`/`handle_edit_message` directly, mirroring `chat_content`'s fixture shape.

use shadowcat::chat::{
    build_link_preview_client, handle_edit_message, handle_send_message, Audience,
    LinkPreviewCache, LinkPreviewDeps, MessageEngine, MessageKind, MessageRequestCtx,
    PreviewRateLimiter, Segment, SendMessageError,
};
use shadowcat::data::command::{Command, Operation, WriteOrigin};
use shadowcat::data::document::{Document, PermissionSet, Scope, WorldRole};
use shadowcat::data::membership::PermissionContext;
use shadowcat::data::permission::{cap, resolve_access};
use shadowcat::data::repository::Repository;
use shadowcat::data::sqlite::SqliteRepository;
use shadowcat::ws::room::{Room, RoomRegistry};
use shadowcat::ws::PingRateLimiter;
use std::sync::Arc;
use uuid::Uuid;

use shadowcat::auth::role::ServerRole;

struct Fixture {
    repo: SqliteRepository,
    room: Arc<Room>,
    rate: PingRateLimiter,
    // Link-preview deps: no test built through `Fixture` enables `hyperlinks`, so
    // `previews_enabled()` is always false and `enrich` never fetches — a
    // production (non-loopback) client is safe here, it's simply never
    // dialed.
    preview_client: reqwest::Client,
    preview_cache: LinkPreviewCache,
    preview_rate: PreviewRateLimiter,
    alice: PermissionContext,
    alice_id: Uuid,
    bob_id: Uuid,
}

impl Fixture {
    /// GM + `alice` (Player) + `bob` (Player), no `chat-settings`/`dice-settings`
    /// docs (default Total/HighWins context, plain-text content policy).
    async fn new() -> Self {
        let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
        let gm = repo
            .create_user("gm", None, ServerRole::User, 0)
            .await
            .unwrap();
        let alice_id = repo
            .create_user("alice", None, ServerRole::User, 0)
            .await
            .unwrap();
        let bob_id = repo
            .create_user("bob", None, ServerRole::User, 0)
            .await
            .unwrap();
        let w = repo.create_world_owned("W", gm, 0).await.unwrap();
        // The send path refuses an unregistered channel; worlds built
        // directly here never pass through create/join seeding, so the
        // channel-registry singleton is seeded explicitly.
        let channel_registry = Document {
            id: Uuid::new_v4(),
            scope: Scope::World { world_id: w.id },
            doc_type: shadowcat::data::engine::CHANNEL_REGISTRY_DOC_TYPE.to_string(),
            schema_version: 1,
            name: None,
            source: None,
            base: None,
            owner: Some(gm),
            permissions: PermissionSet::default(),
            embedded: std::collections::BTreeMap::new(),
            parent_id: None,
            engine: Some(
                serde_json::to_value(shadowcat::data::engine::ChannelRegistryEngine::seed())
                    .unwrap(),
            ),
            system: serde_json::json!({}),
            created_at: 0,
            updated_at: 0,
        };
        repo.apply_intent(
            &PermissionContext {
                user_id: gm,
                world_role: WorldRole::Gm,
            },
            w.id,
            vec![Operation::Create {
                doc: channel_registry,
            }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
        repo.add_member(w.id, alice_id, WorldRole::Player)
            .await
            .unwrap();
        repo.add_member(w.id, bob_id, WorldRole::Player)
            .await
            .unwrap();
        let reg = RoomRegistry::new();
        let room = reg.get_or_create(&repo, w.id).await.unwrap().unwrap();
        let alice = PermissionContext {
            user_id: alice_id,
            world_role: WorldRole::Player,
        };
        Fixture {
            repo,
            room,
            rate: PingRateLimiter::new(),
            preview_client: build_link_preview_client(),
            preview_cache: LinkPreviewCache::new(),
            preview_rate: PreviewRateLimiter::new(),
            alice,
            alice_id,
            bob_id,
        }
    }

    async fn send(&self, content: &str) -> Result<Command, SendMessageError> {
        handle_send_message(
            MessageRequestCtx {
                room: &self.room,
                repo: &self.repo,
                ctx: &self.alice,
                rate: &self.rate,
                vfx_rate: &self.rate,

                preview: LinkPreviewDeps {
                    client: &self.preview_client,
                    cache: &self.preview_cache,
                    rate: &self.preview_rate,
                },
                now: 1,
                budget_per_min: 60,
            },
            "general".into(),
            content.into(),
            None,
            Audience::Public,
            None,
        )
        .await
        .map(|opt| opt.expect("a plain message is not a /fx command"))
        .map(|(cmd, _pending)| cmd)
    }

    async fn stored_message_doc(&self, cmd: &Command) -> Document {
        let doc_id = match &cmd.ops[0] {
            Operation::Create { doc } => doc.id,
            Operation::Update { doc_id, .. } => *doc_id,
            Operation::Move { doc_id, .. } => *doc_id,
            Operation::Delete { doc } => doc.id,
        };
        self.repo
            .get_document(doc_id)
            .await
            .unwrap()
            .expect("message doc persisted")
    }

    async fn stored_message_system(&self, cmd: &Command) -> MessageEngine {
        let doc = self.stored_message_doc(cmd).await;
        serde_json::from_value(doc.engine.unwrap()).unwrap()
    }
}

/// (a) `/roll 2d6+3` end-to-end: one message, `kind: Roll`, content is
/// exactly one `RollEmbed`, `outcome.total` in `[5,15]`, two dice records,
/// and `source` keeps the raw command text verbatim (as every other kind).
#[tokio::test]
async fn roll_result_message_end_to_end() {
    let f = Fixture::new().await;
    let cmd = f.send("/roll 2d6+3").await.unwrap();
    let sys = f.stored_message_system(&cmd).await;
    assert_eq!(sys.kind, MessageKind::Roll);
    assert_eq!(sys.source, Some("/roll 2d6+3".into()));
    match sys.content.as_slice() {
        [Segment::RollEmbed {
            formula, outcome, ..
        }] => {
            assert_eq!(formula, "2d6+3");
            assert!(
                (5..=15).contains(&outcome.total),
                "total out of range: {}",
                outcome.total
            );
            assert_eq!(outcome.records.len(), 2, "2d6 rolls exactly two dice");
        }
        other => panic!("expected one RollEmbed segment, got {other:?}"),
    }
}

/// `/roll <formula> | <flavor>` stores the trimmed flavor beside the formula; a
/// roll without a `|` stores `flavor: None`. The stored `source` keeps the whole
/// command text.
#[tokio::test]
async fn roll_flavor_is_split_from_the_formula_at_the_first_pipe() {
    let f = Fixture::new().await;
    let cmd = f.send("/roll 1d20+5 | Attack roll").await.unwrap();
    let sys = f.stored_message_system(&cmd).await;
    assert_eq!(sys.source, Some("/roll 1d20+5 | Attack roll".into()));
    match sys.content.as_slice() {
        [Segment::RollEmbed {
            formula, flavor, ..
        }] => {
            assert_eq!(formula, "1d20+5");
            assert_eq!(flavor.as_deref(), Some("Attack roll"));
        }
        other => panic!("expected one RollEmbed segment, got {other:?}"),
    }

    let cmd = f.send("/roll 1d20+5").await.unwrap();
    let sys = f.stored_message_system(&cmd).await;
    assert!(matches!(
        sys.content.as_slice(),
        [Segment::RollEmbed { flavor: None, .. }]
    ));
}

/// A `[[doc:<uuid>]]` span with no `|` stores `label: None` for the client to
/// resolve live; an explicit label is stored verbatim.
#[tokio::test]
async fn doc_link_without_a_label_stores_none() {
    let f = Fixture::new().await;
    let id = "00000000-0000-0000-0000-000000000001";
    let cmd = f.send(&format!("[[doc:{id}]]")).await.unwrap();
    let sys = f.stored_message_system(&cmd).await;
    assert!(matches!(
        sys.content.as_slice(),
        [Segment::DocLink { label: None, .. }]
    ));
    let cmd = f.send(&format!("[[doc:{id}|Named]]")).await.unwrap();
    let sys = f.stored_message_system(&cmd).await;
    assert!(matches!(
        sys.content.as_slice(),
        [Segment::DocLink { label: Some(l), .. }] if l == "Named"
    ));
}

/// (b) An inline `[[1d6]]` span inside a `Normal` body interleaves with the
/// surrounding text in scan order: Text, RollEmbed, Text.
#[tokio::test]
async fn inline_roll_interleaves_with_surrounding_text() {
    let f = Fixture::new().await;
    let cmd = f.send("attack! [[1d6]] done").await.unwrap();
    let sys = f.stored_message_system(&cmd).await;
    assert_eq!(sys.kind, MessageKind::Normal);
    match sys.content.as_slice() {
        [Segment::Text { text: t1 }, Segment::RollEmbed {
            formula, outcome, ..
        }, Segment::Text { text: t2 }] => {
            assert_eq!(t1, "attack! ");
            assert_eq!(formula, "1d6");
            assert!((1..=6).contains(&outcome.total));
            assert_eq!(t2, " done");
        }
        other => panic!("expected [Text, RollEmbed, Text], got {other:?}"),
    }
}

/// (c) A `[[roll:1d20|Attack]]` span stores a `RollButton` WITHOUT executing
/// — trimmed formula, label preserved.
#[tokio::test]
async fn roll_button_stored_unexecuted_with_trimmed_formula() {
    let f = Fixture::new().await;
    let cmd = f.send("[[roll:1d20|Attack]]").await.unwrap();
    let sys = f.stored_message_system(&cmd).await;
    assert_eq!(sys.kind, MessageKind::Normal);
    assert_eq!(
        sys.content,
        vec![Segment::RollButton {
            formula: "1d20".into(),
            label: Some("Attack".into()),
            flavor: None,
        }]
    );
}

/// (d) `/roll garbage` fails to parse: NO roll message is created; instead
/// exactly one `MessageKind::System` message is authored, whispered to the
/// sender only, on the same channel, owned by the sender, with a readable
/// error as its sole content segment.
#[tokio::test]
async fn failed_roll_authors_system_notice_not_a_message() {
    let f = Fixture::new().await;
    // Baseline the event log (the fixture's config seed is an event) so the
    // post-send check can prove exactly one message total was persisted for
    // this attempt — no separate Roll-kind message exists alongside the
    // notice.
    let before = f.repo.events_since(f.room.world_id, 0).await.unwrap().len();
    let cmd = f.send("/roll garbage").await.unwrap();
    let sys = f.stored_message_system(&cmd).await;
    assert_eq!(sys.kind, MessageKind::System);
    assert_eq!(sys.channel, "general");
    assert_eq!(sys.user_owner, f.alice_id);
    assert_eq!(
        sys.audience,
        Audience::Whisper {
            recipients: vec![f.alice_id]
        }
    );
    match sys.content.as_slice() {
        [Segment::Text { text }] => assert!(!text.is_empty(), "error text must be non-empty"),
        other => panic!("expected one Text segment, got {other:?}"),
    }
    let events = f.repo.events_since(f.room.world_id, 0).await.unwrap();
    assert_eq!(
        events.len(),
        before + 1,
        "one message per send attempt: {events:?}"
    );
}

/// (e) A whisper body's `kind` is `Normal` (whisper bodies are never parsed
/// as commands), so `scan_body` still applies inside it and an inline roll
/// executes — the whisper's own audience machinery then governs visibility:
/// bob (the recipient) can read the doc; a non-recipient cannot.
#[tokio::test]
async fn inline_roll_executes_inside_whisper_body_and_stays_recipient_only() {
    let f = Fixture::new().await;
    let carol = f
        .repo
        .create_user("carol", None, ServerRole::User, 0)
        .await
        .unwrap();
    f.repo
        .add_member(f.room.world_id, carol, WorldRole::Player)
        .await
        .unwrap();

    let cmd = f.send("/w @bob [[1d6]]").await.unwrap();
    let sys = f.stored_message_system(&cmd).await;
    assert_eq!(sys.kind, MessageKind::Normal);
    assert!(
        matches!(sys.content.as_slice(), [Segment::RollEmbed { .. }]),
        "inline roll must execute inside a whisper body: {:?}",
        sys.content
    );
    assert_eq!(
        sys.audience,
        Audience::Whisper {
            recipients: vec![f.bob_id]
        }
    );

    let doc = f.stored_message_doc(&cmd).await;
    let bob_access = resolve_access(f.bob_id, WorldRole::Player, &doc, doc.owner);
    assert!(
        bob_access.has(cap::READ),
        "the addressed recipient reads it"
    );
    let carol_access = resolve_access(carol, WorldRole::Player, &doc, doc.owner);
    assert!(
        !carol_access.has(cap::READ),
        "a non-recipient must not read the embedded roll"
    );
}

/// Editing a message whose STORED `kind == Roll` is rejected outright.
#[tokio::test]
async fn edit_of_roll_message_is_immutable() {
    let f = Fixture::new().await;
    let sent = f.send("/roll 1d6").await.unwrap();
    let id = f.stored_message_doc(&sent).await.id;
    let r = handle_edit_message(
        MessageRequestCtx {
            room: &f.room,
            repo: &f.repo,
            ctx: &f.alice,
            rate: &f.rate,
            vfx_rate: &f.rate,

            preview: LinkPreviewDeps {
                client: &f.preview_client,
                cache: &f.preview_cache,
                rate: &f.preview_rate,
            },
            now: 2,
            budget_per_min: 60,
        },
        id,
        "/roll 1d20".into(),
    )
    .await
    .map(|(cmd, _pending)| cmd);
    assert!(matches!(r, Err(SendMessageError::RollImmutable)), "{r:?}");
}

/// Editing a PLAIN public message's content INTO `/roll ...` is
/// rejected the same way — no editing a message into becoming a roll.
#[tokio::test]
async fn edit_into_roll_is_rejected() {
    let f = Fixture::new().await;
    let sent = f.send("hello").await.unwrap();
    let id = f.stored_message_doc(&sent).await.id;
    let r = handle_edit_message(
        MessageRequestCtx {
            room: &f.room,
            repo: &f.repo,
            ctx: &f.alice,
            rate: &f.rate,
            vfx_rate: &f.rate,

            preview: LinkPreviewDeps {
                client: &f.preview_client,
                cache: &f.preview_cache,
                rate: &f.preview_rate,
            },
            now: 2,
            budget_per_min: 60,
        },
        id,
        "/roll 1d6".into(),
    )
    .await
    .map(|(cmd, _pending)| cmd);
    assert!(matches!(r, Err(SendMessageError::RollImmutable)), "{r:?}");
    // The stored message must be untouched by the rejected edit attempt.
    let doc = f.repo.get_document(id).await.unwrap().unwrap();
    let sys: MessageEngine = serde_json::from_value(doc.engine.unwrap()).unwrap();
    assert_eq!(sys.kind, MessageKind::Normal);
    assert_eq!(
        sys.content,
        vec![Segment::Text {
            text: "hello".into()
        }]
    );
}

/// An edit whose content carries an inline `[[Ndm]]` roll span is refused
/// outright (`RollImmutable`) — `chat::body::compose_message` under
/// `ScanMode::NoExecute` returns `ComposeError::Inline` for any `Inline`
/// chunk, which `handle_edit_message` maps to `RollImmutable`. The
/// protected invariant is "an edit can never mint a new rolled outcome," not
/// "an edit treats `[[…]]` as inert text" — an inline span is refused, never
/// silently degraded to literal text.
#[tokio::test]
async fn edit_content_with_inline_span_is_refused_as_roll_immutable() {
    let f = Fixture::new().await;
    let sent = f.send("hello").await.unwrap();
    let id = f.stored_message_doc(&sent).await.id;
    let r = handle_edit_message(
        MessageRequestCtx {
            room: &f.room,
            repo: &f.repo,
            ctx: &f.alice,
            rate: &f.rate,
            vfx_rate: &f.rate,

            preview: LinkPreviewDeps {
                client: &f.preview_client,
                cache: &f.preview_cache,
                rate: &f.preview_rate,
            },
            now: 2,
            budget_per_min: 60,
        },
        id,
        "[[1d6]]".into(),
    )
    .await;
    assert!(matches!(r, Err(SendMessageError::RollImmutable)), "{r:?}");
}

/// (g) A stored `MessageEngine` JSON with no roll segments still
/// round-trips — the roll `Segment` variants are additive. RollOutcome
/// missing-key back-compat is pinned separately in `dice::outcome`'s
/// `roll_outcome_missing_defaulted_keys_deserializes`.
#[test]
fn stored_message_without_roll_segments_still_deserializes() {
    let j = serde_json::json!({
        "channel": "general",
        "user_owner": Uuid::from_u128(1),
        "kind": "normal",
        "audience": { "kind": "public" },
        "content": [{ "kind": "text", "text": "hi" }],
    });
    let sys: MessageEngine = serde_json::from_value(j).unwrap();
    assert_eq!(sys.kind, MessageKind::Normal);
    assert_eq!(sys.content, vec![Segment::Text { text: "hi".into() }]);
}

/// (h) A body with more than `MAX_INLINE_ROLLS` (8) non-text spans fails
/// `scan_body`'s cap check: no message is created, a System notice is
/// authored instead — same one-message-per-attempt budget as any other roll
/// failure.
#[tokio::test]
async fn over_max_inline_rolls_authors_system_notice_not_a_message() {
    let f = Fixture::new().await;
    // Baseline the event log (the fixture's config seed is an event) so the
    // post-send check can prove exactly one message was persisted.
    let before = f.repo.events_since(f.room.world_id, 0).await.unwrap().len();
    let body = "[[1d6]]".repeat(9); // MAX_INLINE_ROLLS = 8, one past the cap
    let cmd = f.send(&body).await.unwrap();
    let sys = f.stored_message_system(&cmd).await;
    assert_eq!(sys.kind, MessageKind::System);
    match sys.content.as_slice() {
        [Segment::Text { text }] => assert!(!text.is_empty()),
        other => panic!("expected one Text segment, got {other:?}"),
    }
    let events = f.repo.events_since(f.room.world_id, 0).await.unwrap();
    assert_eq!(
        events.len(),
        before + 1,
        "one message per send attempt: {events:?}"
    );
}

/// The message documents the events after `before` created, oldest first.
async fn messages_since(f: &Fixture, before: usize) -> Vec<Document> {
    let events = f.repo.events_since(f.room.world_id, 0).await.unwrap();
    let mut docs = Vec::new();
    for stored in &events[before..] {
        for op in &stored.command.ops {
            if let Operation::Create { doc } = op {
                docs.push(f.repo.get_document(doc.id).await.unwrap().unwrap());
            }
        }
    }
    docs
}

/// A roll that counts totals drops `e`, `rs`, `xs` and `xf`; the sender gets the roll plus ONE
/// `System` message only they can read, whether the roll is a `/roll` command, sits in a
/// sentence, or is one of several in the message. A roll that drops nothing gets no notice.
#[tokio::test]
async fn a_total_roll_with_ignored_tokens_also_sends_a_private_notice() {
    let f = Fixture::new().await;
    let count = || async { f.repo.events_since(f.room.world_id, 0).await.unwrap().len() };

    for (content, names) in [
        ("/roll 4d6e2", "e"),
        ("I hit for [[4d6e2]] damage", "e"),
        ("[[4d6e2]] then [[3d6xs6rs1e1]]", "e, rs, xs"),
    ] {
        let before = count().await;
        f.send(content).await.unwrap();
        let docs = messages_since(&f, before).await;
        assert_eq!(docs.len(), 2, "the roll and one notice for {content:?}");
        let roll: MessageEngine = serde_json::from_value(docs[0].engine.clone().unwrap()).unwrap();
        assert_ne!(roll.kind, MessageKind::System);
        let notice: MessageEngine =
            serde_json::from_value(docs[1].engine.clone().unwrap()).unwrap();
        assert_eq!(notice.kind, MessageKind::System);
        match notice.content.as_slice() {
            [Segment::Text { text }] => assert!(
                text.contains(&format!("were ignored: {names}.")),
                "unexpected notice {text:?} for {content:?}"
            ),
            other => panic!("expected one Text segment, got {other:?}"),
        }
        let alice = resolve_access(f.alice_id, WorldRole::Player, &docs[1], docs[1].owner);
        assert!(alice.has(cap::READ), "the sender reads the notice");
        let bob = resolve_access(f.bob_id, WorldRole::Player, &docs[1], docs[1].owner);
        assert!(
            !bob.has(cap::READ),
            "a second player never receives the notice"
        );
        let bob_roll = resolve_access(f.bob_id, WorldRole::Player, &docs[0], docs[0].owner);
        assert!(bob_roll.has(cap::READ), "a second player receives the roll");
    }

    let before = count().await;
    f.send("/roll 4d6kh3").await.unwrap();
    assert_eq!(
        messages_since(&f, before).await.len(),
        1,
        "no notice without a dropped token"
    );
}

/// A roll that counts successes ignores arithmetic; the sender gets the roll plus ONE private
/// notice naming the ignored part, and a plain success roll gets none.
#[tokio::test]
async fn a_success_roll_with_arithmetic_also_sends_a_private_notice() {
    let f = Fixture::new().await;
    let count = || async { f.repo.events_since(f.room.world_id, 0).await.unwrap().len() };

    let before = count().await;
    f.send("/roll 5d10cs>=7+3").await.unwrap();
    let docs = messages_since(&f, before).await;
    assert_eq!(docs.len(), 2, "the roll and one notice");
    let notice: MessageEngine = serde_json::from_value(docs[1].engine.clone().unwrap()).unwrap();
    assert_eq!(notice.kind, MessageKind::System);
    match notice.content.as_slice() {
        [Segment::Text { text }] => assert_eq!(
            text,
            "This roll counts successes, so these parts were ignored: +."
        ),
        other => panic!("expected one Text segment, got {other:?}"),
    }
    let bob = resolve_access(f.bob_id, WorldRole::Player, &docs[1], docs[1].owner);
    assert!(
        !bob.has(cap::READ),
        "a second player never receives the notice"
    );

    let before = count().await;
    f.send("/roll 5d10cs>=7").await.unwrap();
    assert_eq!(
        messages_since(&f, before).await.len(),
        1,
        "no notice for a plain success roll"
    );
}

/// One message holding a total roll that drops `e` and a success roll that drops `+` gets ONE
/// notice with both sentences.
#[tokio::test]
async fn a_message_with_both_kinds_of_roll_gets_both_notice_sentences() {
    let f = Fixture::new().await;
    let before = f.repo.events_since(f.room.world_id, 0).await.unwrap().len();
    f.send("[[4d6e2]] then [[5d10cs>=7+3]]").await.unwrap();
    let docs = messages_since(&f, before).await;
    assert_eq!(docs.len(), 2, "the roll message and one notice");
    let notice: MessageEngine = serde_json::from_value(docs[1].engine.clone().unwrap()).unwrap();
    assert_eq!(notice.kind, MessageKind::System);
    match notice.content.as_slice() {
        [Segment::Text { text }] => {
            assert!(
                text.contains("so these parts were ignored: e. They only count"),
                "{text:?}"
            );
            assert!(
                text.ends_with("This roll counts successes, so these parts were ignored: +."),
                "{text:?}"
            );
        }
        other => panic!("expected one Text segment, got {other:?}"),
    }
}
