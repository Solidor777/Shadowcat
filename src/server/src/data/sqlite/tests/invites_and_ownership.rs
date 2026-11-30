//! These tests cover world invites and token ownership in the SQLite repository.

use super::*;

// --- World invites ---

/// A world with a GM and two redeemers, plus one live invite.
async fn invite_fixture(role: WorldRole) -> (SqliteRepository, Uuid, Uuid, Uuid, Uuid) {
    use crate::auth::role::ServerRole;
    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let a = r.create_user("a", None, ServerRole::User, 0).await.unwrap();
    let b = r.create_user("b", None, ServerRole::User, 0).await.unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let id = Uuid::new_v4();
    assert!(r
        .create_invite(
            NewInvite {
                id,
                world: w.id,
                secret_hash: "phc",
                role,
                created_by: gm,
                now: 10,
                expires_at: 1_000_000,
            },
            64
        )
        .await
        .unwrap());
    (r, w.id, id, a, b)
}

#[tokio::test]
async fn consume_invite_seats_exactly_one_redeemer() {
    let (r, world, invite, a, b) = invite_fixture(WorldRole::Player).await;

    let first = r.consume_invite(invite, a, 20).await.unwrap().unwrap();
    assert_eq!(
        first,
        SeatedByInvite {
            world,
            world_name: "W".into(),
            role: WorldRole::Player,
        }
    );
    // The guarded UPDATE is the whole gate: a second redemption of the same
    // row cannot observe it as available, so b is never seated.
    assert_eq!(r.consume_invite(invite, b, 21).await.unwrap(), None);
    assert_eq!(
        r.member_role(world, a).await.unwrap(),
        Some(WorldRole::Player)
    );
    assert_eq!(r.member_role(world, b).await.unwrap(), None);
}

#[tokio::test]
async fn consume_invite_refuses_expired_and_revoked_rows() {
    let (r, world, invite, a, _) = invite_fixture(WorldRole::Player).await;
    // `now` past the row's expiry.
    assert_eq!(r.consume_invite(invite, a, 2_000_000).await.unwrap(), None);
    assert_eq!(r.member_role(world, a).await.unwrap(), None);
    // The row was still live at a valid `now` — expiry is the only reason
    // it failed above. Revoked, it fails for a second, distinct reason.
    assert!(r.revoke_invite(world, invite, 30).await.unwrap());
    assert_eq!(r.consume_invite(invite, a, 40).await.unwrap(), None);
    assert_eq!(r.member_role(world, a).await.unwrap(), None);
    // Revoking a revoked row is not a second success.
    assert!(!r.revoke_invite(world, invite, 50).await.unwrap());
}

#[tokio::test]
async fn revoke_invite_is_scoped_to_its_world() {
    use crate::auth::role::ServerRole;
    let (r, world, invite, a, _) = invite_fixture(WorldRole::Player).await;
    let other_gm = r
        .create_user("other", None, ServerRole::User, 0)
        .await
        .unwrap();
    let other = r.create_world_owned("Other", other_gm, 0).await.unwrap();

    // Another world's id does not unlock this invite.
    assert!(!r.revoke_invite(other.id, invite, 30).await.unwrap());
    let seated = r.consume_invite(invite, a, 40).await.unwrap().unwrap();
    assert_eq!((seated.world, seated.role), (world, WorldRole::Player));
}

#[tokio::test]
async fn consume_invite_never_changes_a_role_already_held() {
    let (r, world, invite, _, _) = invite_fixture(WorldRole::Spectator).await;
    let gm = r.list_members(world).await.unwrap()[0].user;
    assert_eq!(r.member_role(world, gm).await.unwrap(), Some(WorldRole::Gm));

    let seated = r.consume_invite(invite, gm, 20).await.unwrap().unwrap();
    assert_eq!(
        (seated.world, seated.role),
        (world, WorldRole::Gm),
        "the returned role is the membership actually held"
    );
    assert_eq!(r.member_role(world, gm).await.unwrap(), Some(WorldRole::Gm));
}

#[tokio::test]
async fn list_invites_never_returns_the_stored_hash() {
    let (r, world, invite, _, _) = invite_fixture(WorldRole::Player).await;
    let listed = r.list_invites(world).await.unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, invite);
    assert_eq!(listed[0].secret_hash, "");
    // The by-id lookup, redemption's only reader, still sees it.
    assert_eq!(
        r.invite_by_id(invite).await.unwrap().unwrap().secret_hash,
        "phc"
    );
}

#[tokio::test]
async fn create_invite_caps_live_invites_and_a_spent_one_frees_a_slot() {
    let (r, world, first, a, _) = invite_fixture(WorldRole::Player).await;
    // Cap of 1: the world already holds one live invite.
    assert!(!r
        .create_invite(
            NewInvite {
                id: Uuid::new_v4(),
                world,
                secret_hash: "phc",
                role: WorldRole::Player,
                created_by: a,
                now: 10,
                expires_at: 1_000_000,
            },
            1
        )
        .await
        .unwrap());
    r.consume_invite(first, a, 20).await.unwrap().unwrap();
    assert!(r
        .create_invite(
            NewInvite {
                id: Uuid::new_v4(),
                world,
                secret_hash: "phc",
                role: WorldRole::Player,
                created_by: a,
                now: 20,
                expires_at: 1_000_000,
            },
            1
        )
        .await
        .unwrap());
}

// ---- Token ownership: actor-inherited with a per-token override ----
//
// effective_owner(token) = the token's own `owner` override, else the LINKED
// actor's owner, resolved SERVER-SIDE at authz time against live actor state.
// Every reject leg below is paired with an accept leg that differs ONLY in the
// resolution input (which user, which override, which actor owner), so a rule
// inverted or defaulted-open flips the pair rather than passing both.

/// Attempt `/engine/x` + `/engine/y` as `user` (a Player) on `token`.
async fn try_move(
    r: &SqliteRepository,
    world: Uuid,
    user: Uuid,
    token: Uuid,
    from: (f64, f64),
    to: (f64, f64),
    ts: i64,
) -> Result<Command, DataError> {
    use crate::data::command::FieldChange;
    use crate::data::membership::PermissionContext;
    r.apply_intent(
        &PermissionContext {
            user_id: user,
            world_role: WorldRole::Player,
        },
        world,
        vec![Operation::Update {
            doc_id: token,
            changes: vec![
                FieldChange {
                    remove: false,
                    path: "/engine/x".into(),
                    old: serde_json::json!(from.0),
                    new: serde_json::json!(to.0),
                },
                FieldChange {
                    remove: false,
                    path: "/engine/y".into(),
                    old: serde_json::json!(from.1),
                    new: serde_json::json!(to.1),
                },
            ],
        }],
        ts,
        WriteOrigin::Client,
    )
    .await
    .map(|stored| stored.command)
}

/// GM, world, and two ordinary player accounts (`owner_id` is a FK, so every
/// owner must be a real user row).
async fn ownership_fixture() -> (SqliteRepository, Uuid, Uuid, Uuid, Uuid) {
    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let p1 = r
        .create_user("player-one", None, ServerRole::User, 0)
        .await
        .unwrap();
    let p2 = r
        .create_user("player-two", None, ServerRole::User, 0)
        .await
        .unwrap();
    (r, gm, w.id, p1, p2)
}

async fn gm_create(r: &SqliteRepository, gm: Uuid, world: Uuid, docs: Vec<Document>, ts: i64) {
    use crate::data::membership::PermissionContext;
    r.apply_intent(
        &PermissionContext {
            user_id: gm,
            world_role: WorldRole::Gm,
        },
        world,
        docs.into_iter()
            .map(|doc| Operation::Create { doc })
            .collect(),
        ts,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn linked_token_inherits_actor_owner_for_writes() {
    let (r, gm, w, p1, p2) = ownership_fixture().await;
    let actor = actor_doc_owned_by(w, Some(p1));
    let token = owned_token_doc(w, Some(actor.id));
    gm_create(&r, gm, w, vec![actor, token.clone()], 1).await;

    // The actor's owner may move the linked token — with NO per-token `owner`
    // and NO per-token permissions entry: authority is inherited, live.
    try_move(&r, w, p1, token.id, (0.0, 0.0), (5.0, 7.0), 2)
        .await
        .expect("the linked actor's owner may move the token");

    // Non-vacuity: the SAME token, the SAME path, the SAME pre-image — only the
    // user differs. A rule defaulted open (or inverted) would let this pass too.
    let denied = try_move(&r, w, p2, token.id, (5.0, 7.0), (9.0, 9.0), 3).await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "a player who owns neither the token nor its actor must not move it, got {denied:?}"
    );
}

#[tokio::test]
async fn per_token_owner_override_beats_the_linked_actors_owner() {
    let (r, gm, w, p1, p2) = ownership_fixture().await;
    let actor = actor_doc_owned_by(w, Some(p1));
    let mut token = owned_token_doc(w, Some(actor.id));
    token.owner = Some(p2); // GM override on the individual token
    gm_create(&r, gm, w, vec![actor, token.clone()], 1).await;

    // The override holder writes...
    try_move(&r, w, p2, token.id, (0.0, 0.0), (2.0, 3.0), 2)
        .await
        .expect("the per-token owner override may move the token");

    // ...and the actor's owner, who WOULD inherit but for the override, cannot.
    // Paired with the accept leg above, this pins precedence in both directions:
    // inverting it (actor owner beats override) flips both assertions.
    let denied = try_move(&r, w, p1, token.id, (2.0, 3.0), (4.0, 4.0), 3).await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "the token's own override must supersede the actor's owner, got {denied:?}"
    );
}

#[tokio::test]
async fn reassigning_the_actors_owner_moves_token_authority_with_no_restamp() {
    use crate::data::command::FieldChange;
    use crate::data::membership::PermissionContext;
    let (r, gm, w, p1, p2) = ownership_fixture().await;
    let actor = actor_doc_owned_by(w, Some(p1));
    let token = owned_token_doc(w, Some(actor.id));
    gm_create(&r, gm, w, vec![actor.clone(), token.clone()], 1).await;

    try_move(&r, w, p1, token.id, (0.0, 0.0), (1.0, 1.0), 2)
        .await
        .expect("the original actor owner may move the token");

    // The GM re-assigns the ACTOR's owner. The token document is never touched.
    r.apply_intent(
        &PermissionContext {
            user_id: gm,
            world_role: WorldRole::Gm,
        },
        w,
        vec![Operation::Update {
            doc_id: actor.id,
            changes: vec![FieldChange {
                remove: false,
                path: "/owner".into(),
                old: serde_json::json!(p1.to_string()),
                new: serde_json::json!(p2.to_string()),
            }],
        }],
        3,
        WriteOrigin::Client,
    )
    .await
    .expect("a GM may re-assign an actor's owner");

    // Authority followed the actor, with no write to the token: the token's own
    // `owner` is STILL unset — proving resolution, not a stamped copy.
    let stored = r.get_document(token.id).await.unwrap().unwrap();
    assert_eq!(
        stored.owner, None,
        "the token must carry no stamped owner — ownership is resolved, not copied"
    );

    try_move(&r, w, p2, token.id, (1.0, 1.0), (6.0, 6.0), 4)
        .await
        .expect("the actor's NEW owner may move the token");
    let denied = try_move(&r, w, p1, token.id, (6.0, 6.0), (8.0, 8.0), 5).await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "the actor's ORIGINAL owner must lose the token, got {denied:?}"
    );
}

#[tokio::test]
async fn ownership_fails_closed_on_every_degenerate_link() {
    let (r, gm, w, p1, _p2) = ownership_fixture().await;

    // (a) No link at all, no override: nobody inherits.
    let unlinked = owned_token_doc(w, None);
    // (b) Dangling link: `actor_id` names a document that does not exist.
    let dangling = owned_token_doc(w, Some(Uuid::new_v4()));
    // (c) Linked to an actor with NO owner.
    let unowned_actor = actor_doc_owned_by(w, None);
    let linked_unowned = owned_token_doc(w, Some(unowned_actor.id));
    // (d) Control: identical shape, but the actor IS owned by p1.
    let owned_actor = actor_doc_owned_by(w, Some(p1));
    let linked_owned = owned_token_doc(w, Some(owned_actor.id));
    gm_create(
        &r,
        gm,
        w,
        vec![
            unlinked.clone(),
            dangling.clone(),
            unowned_actor,
            linked_unowned.clone(),
            owned_actor,
            linked_owned.clone(),
        ],
        1,
    )
    .await;

    for (label, id) in [
        ("no link", unlinked.id),
        ("dangling link", dangling.id),
        ("actor with no owner", linked_unowned.id),
    ] {
        let denied = try_move(&r, w, p1, id, (0.0, 0.0), (3.0, 3.0), 2).await;
        assert!(
            matches!(denied, Err(DataError::Forbidden)),
            "{label} must fail closed (no owner => no write), got {denied:?}"
        );
    }

    // Non-vacuity for the whole loop: the same player, the same move, on a token
    // whose only difference is a RESOLVABLE owned actor — this one succeeds, so
    // the three rejections above are the ownership rule, not a blanket denial.
    try_move(&r, w, p1, linked_owned.id, (0.0, 0.0), (3.0, 3.0), 3)
        .await
        .expect("the control leg (resolvable owned actor) must succeed");
}

#[tokio::test]
async fn an_effective_owner_cannot_reassign_or_widen_ownership() {
    use crate::data::command::FieldChange;
    use crate::data::membership::PermissionContext;
    let (r, gm, w, p1, p2) = ownership_fixture().await;
    let actor = actor_doc_owned_by(w, Some(p1));
    let token = owned_token_doc(w, Some(actor.id));
    gm_create(&r, gm, w, vec![actor, token.clone()], 1).await;

    let as_p1 = PermissionContext {
        user_id: p1,
        world_role: WorldRole::Player,
    };
    // The effective owner holds the `DocRole::Owner` floor (READ + WRITE_FIELDS)
    // and nothing more: `/owner` and `/permissions` need EDIT_PERMISSIONS, which
    // that floor does not include. Without this, an inheriting owner could pin
    // the token to themselves or hand it to anyone.
    for change in [
        FieldChange {
            remove: false,
            path: "/owner".into(),
            old: serde_json::Value::Null,
            new: serde_json::json!(p2.to_string()),
        },
        FieldChange {
            remove: false,
            path: "/permissions/default".into(),
            old: serde_json::json!("observer"),
            new: serde_json::json!("owner"),
        },
    ] {
        let path = change.path.clone();
        let denied = r
            .apply_intent(
                &as_p1,
                w,
                vec![Operation::Update {
                    doc_id: token.id,
                    changes: vec![change],
                }],
                2,
                WriteOrigin::Client,
            )
            .await;
        assert!(
            matches!(denied, Err(DataError::Forbidden)),
            "an effective owner must not write {path}, got {denied:?}"
        );
    }

    // Non-vacuity: the same user, same doc, same call shape — a WRITE_FIELDS path
    // succeeds, so the two rejections are the capability split, not a dead player.
    try_move(&r, w, p1, token.id, (0.0, 0.0), (1.0, 2.0), 3)
        .await
        .expect("the effective owner still holds WRITE_FIELDS");
}

#[tokio::test]
async fn effective_owner_of_joins_the_linked_actor_on_the_pool() {
    let (r, gm, w, p1, _p2) = ownership_fixture().await;
    let actor = actor_doc_owned_by(w, Some(p1));
    let actor_id = actor.id;
    let token = owned_token_doc(w, Some(actor_id));
    let token_id = token.id;
    gm_create(&r, gm, w, vec![actor, token], 1).await;

    let token = r.get_document(token_id).await.unwrap().unwrap();
    assert_eq!(r.effective_owner_of(&token).await.unwrap(), Some(p1));

    // Dangling link fails closed.
    let mut dangling = token.clone();
    dangling.engine = Some(serde_json::json!({
        "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0, "rotation": 0.0,
        "actor_id": crate::test_ids::test_uuid(999999).to_string()
    }));
    assert_eq!(r.effective_owner_of(&dangling).await.unwrap(), None);

    // A non-token resolves to its literal owner without any join.
    let actor = r.get_document(actor_id).await.unwrap().unwrap();
    assert_eq!(r.effective_owner_of(&actor).await.unwrap(), Some(p1));
}

#[tokio::test]
async fn the_owner_capability_floor_is_scoped_to_tokens() {
    use crate::data::command::FieldChange;
    use crate::data::membership::PermissionContext;
    let (r, gm, w, p1, _p2) = ownership_fixture().await;
    // An `actor` the player owns. `owner` carries a provenance-only
    // meaning on every non-`token` doc_type: it admits the
    // OwnerOrGm redaction tier but grants NO capability, so the player cannot
    // write the actor's body. Widening this is a separate design decision.
    let mut actor = actor_doc_owned_by(w, Some(p1));
    actor.system = serde_json::json!({ "hp": 10 });
    gm_create(&r, gm, w, vec![actor.clone()], 1).await;

    let denied = r
        .apply_intent(
            &PermissionContext {
                user_id: p1,
                world_role: WorldRole::Player,
            },
            w,
            vec![Operation::Update {
                doc_id: actor.id,
                changes: vec![FieldChange {
                    remove: false,
                    path: "/system/hp".into(),
                    old: serde_json::json!(10),
                    new: serde_json::json!(1),
                }],
            }],
            2,
            WriteOrigin::Client,
        )
        .await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "the owner floor must not leak to non-token doc_types, got {denied:?}"
    );
}

/// A player-context `Delete` of `doc` through `apply_intent`.
async fn try_delete(
    r: &SqliteRepository,
    world: Uuid,
    user: Uuid,
    doc: Document,
    ts: i64,
) -> Result<crate::data::snapshot::StoredCommand, DataError> {
    use crate::data::membership::PermissionContext;
    r.apply_intent(
        &PermissionContext {
            user_id: user,
            world_role: WorldRole::Player,
        },
        world,
        vec![Operation::Delete { doc }],
        ts,
        WriteOrigin::Client,
    )
    .await
}

#[tokio::test]
async fn a_tokens_effective_owner_may_delete_it_and_nothing_else() {
    let (r, gm, w, p1, p2) = ownership_fixture().await;
    // Owner through the linked actor.
    let actor = actor_doc_owned_by(w, Some(p1));
    let linked = owned_token_doc(w, Some(actor.id));
    // Owner through the per-token `owner` override, no actor link.
    let mut direct = owned_token_doc(w, None);
    direct.id = crate::test_ids::test_uuid(7001);
    direct.owner = Some(p1);
    // A wall whose `owner` is p1: provenance only, no capability.
    let mut wall = world_doc(7002, w, serde_json::json!({}));
    wall.doc_type = "wall".into();
    wall.engine = crate::data::document::tests::default_test_engine("wall");
    wall.owner = Some(p1);
    wall.permissions.default = crate::data::document::DocRole::Observer;
    gm_create(
        &r,
        gm,
        w,
        vec![actor.clone(), linked.clone(), direct.clone(), wall.clone()],
        1,
    )
    .await;

    // A non-owner player is refused, and the token survives.
    let denied = try_delete(&r, w, p2, linked.clone(), 2).await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "a non-owner must not delete a token, got {denied:?}"
    );
    assert!(r.get_document(linked.id).await.unwrap().is_some());

    // The owner still cannot delete their actor or a wall they own.
    for (doc, what) in [(actor.clone(), "actor"), (wall.clone(), "wall")] {
        let denied = try_delete(&r, w, p1, doc.clone(), 3).await;
        assert!(
            matches!(denied, Err(DataError::Forbidden)),
            "an owner must not delete their {what}, got {denied:?}"
        );
        assert!(r.get_document(doc.id).await.unwrap().is_some());
    }

    // The owner deletes the token they own through the actor link, and the
    // one they own by override.
    try_delete(&r, w, p1, linked.clone(), 4)
        .await
        .expect("the actor's owner may delete the linked token");
    assert!(r.get_document(linked.id).await.unwrap().is_none());
    try_delete(&r, w, p1, direct.clone(), 5)
        .await
        .expect("the per-token owner may delete that token");
    assert!(r.get_document(direct.id).await.unwrap().is_none());
}

#[tokio::test]
async fn a_removal_carrying_a_new_value_is_rejected_at_ingress() {
    // `remove: true` deletes the key; `new` is unused. The pairing has no
    // legitimate meaning, and `new` is checked by neither the OCC comparison
    // (which reads `old`) nor `required_cap_for_path` — so any consumer that
    // mirrors a change by unconditionally setting `new` lands an attacker-chosen
    // value where the store lands absence. Denied at ingress.
    use crate::data::command::FieldChange;
    let (r, gm, w, p1, p2) = ownership_fixture().await;
    let actor = actor_doc_owned_by(w, Some(p1));
    let token = owned_token_doc(w, Some(actor.id));
    gm_create(&r, gm, w, vec![actor, token.clone()], 1).await;

    let attempt = |remove: bool, new: serde_json::Value, ts: i64| {
        let r = &r;
        let path = "/engine/actor_id".to_string();
        async move {
            r.apply_intent(
                &crate::data::membership::PermissionContext {
                    user_id: p1,
                    world_role: WorldRole::Player,
                },
                w,
                vec![Operation::Update {
                    doc_id: token.id,
                    changes: vec![FieldChange {
                        remove,
                        path,
                        old: serde_json::json!(null),
                        new,
                    }],
                }],
                ts,
                WriteOrigin::Client,
            )
            .await
        }
    };

    // Rejected: a removal carrying a value.
    let denied = attempt(true, serde_json::json!(p2.to_string()), 2).await;
    assert!(
        matches!(denied, Err(DataError::OpFailed(_))),
        "a removal must not carry a `new` value, got {denied:?}"
    );

    // Non-vacuity: the SAME change with `new: null` clears ingress and is judged
    // on its merits (it fails the OCC pre-image check, not the shape gate) — so
    // the rejection above is the shape rule, not a blanket denial of removals.
    let occ = attempt(true, serde_json::Value::Null, 3).await;
    assert!(
        matches!(occ, Err(DataError::Conflict(_))),
        "a well-shaped removal reaches the OCC check, got {occ:?}"
    );
}

#[tokio::test]
async fn the_actor_join_does_not_cross_world_scope() {
    // `load_document` is keyed on id alone. An `actor_id` naming an actor in
    // ANOTHER world must not resolve an owner: it breaks world isolation, and
    // room hydration loads actors `WHERE world_id = ?`, so the derived vision
    // path structurally cannot see such an actor — resolving one here would be a
    // second ECS/DB ownership fork.
    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let p1 = r
        .create_user("player-one", None, ServerRole::User, 0)
        .await
        .unwrap();
    let token_world = r.create_world_owned("token-world", gm, 0).await.unwrap();
    let actor_world = r.create_world_owned("actor-world", gm, 0).await.unwrap();

    // The actor is owned by p1 but lives in a different world from the token it is linked to.
    let foreign_actor = actor_doc_owned_by(actor_world.id, Some(p1));
    gm_create(&r, gm, actor_world.id, vec![foreign_actor.clone()], 1).await;
    let token = owned_token_doc(token_world.id, Some(foreign_actor.id));
    gm_create(&r, gm, token_world.id, vec![token.clone()], 2).await;

    // p1 is a member of the token's world too, so only the scope check can deny this.
    r.add_member(token_world.id, p1, WorldRole::Player)
        .await
        .unwrap();
    let denied = try_move(&r, token_world.id, p1, token.id, (0.0, 0.0), (3.0, 3.0), 3).await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "a cross-world actor link must not confer ownership, got {denied:?}"
    );

    // Non-vacuity: the identical setup with the actor in the TOKEN's own world
    // succeeds — proving the denial is the scope check, not the membership or
    // the link machinery.
    let local_actor = actor_doc_owned_by(token_world.id, Some(p1));
    let local_token = owned_token_doc(token_world.id, Some(local_actor.id));
    gm_create(
        &r,
        gm,
        token_world.id,
        vec![local_actor, local_token.clone()],
        4,
    )
    .await;
    try_move(
        &r,
        token_world.id,
        p1,
        local_token.id,
        (0.0, 0.0),
        (3.0, 3.0),
        5,
    )
    .await
    .expect("a same-world actor link confers ownership");
}

#[tokio::test]
async fn created_seq_is_set_once_and_survives_updates() {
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
    let mut d = tests_doc(perms, serde_json::json!({ "hp": 1 }));
    d.scope = Scope::World { world_id: w.id };
    let doc_id = d.id;

    let stored = r
        .apply_intent(
            &ctx,
            w.id,
            vec![Operation::Create { doc: d }],
            1,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    let first_seq = stored.command.seq;

    let mut tx = r.pool.begin().await.unwrap();
    let created_after_create = SqliteRepository::document_created_seq(&mut *tx, doc_id)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(created_after_create, Some(first_seq));

    r.apply_intent(
        &ctx,
        w.id,
        vec![Operation::Update {
            doc_id,
            changes: vec![FieldChange {
                remove: false,
                path: "/system/hp".into(),
                old: serde_json::json!(1),
                new: serde_json::json!(2),
            }],
        }],
        2,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let mut tx = r.pool.begin().await.unwrap();
    let created_after_update = SqliteRepository::document_created_seq(&mut *tx, doc_id)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(
        created_after_update, created_after_create,
        "created_seq must not change across an update to a still-live row"
    );
}

#[tokio::test]
async fn created_seq_is_absent_for_a_missing_document() {
    let r = repo().await;
    let mut tx = r.pool.begin().await.unwrap();
    let missing = SqliteRepository::document_created_seq(&mut *tx, Uuid::new_v4())
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(missing, None);
}

#[tokio::test]
async fn world_member_roles_reflects_every_current_member() {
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
    r.add_member(w.id, player, WorldRole::Player).await.unwrap();

    let mut tx = r.pool.begin().await.unwrap();
    let roles = SqliteRepository::world_member_roles(&mut *tx, w.id)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(roles.get(&gm), Some(&WorldRole::Gm));
    assert_eq!(roles.get(&player), Some(&WorldRole::Player));
}

#[tokio::test]
async fn get_document_with_created_seq_matches_a_separate_created_seq_read() {
    use crate::data::command::Operation;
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
    let mut d = tests_doc(perms, serde_json::json!({ "hp": 1 }));
    d.scope = Scope::World { world_id: w.id };
    let doc_id = d.id;
    r.apply_intent(
        &ctx,
        w.id,
        vec![Operation::Create { doc: d }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let (doc, created_seq) = r
        .get_document_with_created_seq(doc_id)
        .await
        .unwrap()
        .expect("document must exist");
    assert_eq!(doc.id, doc_id);
    let mut tx = r.pool.begin().await.unwrap();
    let separate = SqliteRepository::document_created_seq(&mut *tx, doc_id)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(Some(created_seq), separate);
}

#[tokio::test]
async fn carried_light_authoring_is_gm_only() {
    use crate::data::command::FieldChange;
    use crate::data::membership::PermissionContext;
    let (r, gm, w, p1, _p2) = ownership_fixture().await;
    let actor = actor_doc_owned_by(w, Some(p1));
    let token = owned_token_doc(w, Some(actor.id));
    gm_create(&r, gm, w, vec![actor, token.clone()], 1).await;
    let player = PermissionContext {
        user_id: p1,
        world_role: WorldRole::Player,
    };
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let emission = serde_json::json!({
        "color": "#ffcc66", "intensity": 1.0, "brightRadius": 1.0, "dimRadius": 2.0,
        "enabled": true
    });
    let write = |ctx: PermissionContext,
                 path: String,
                 old: serde_json::Value,
                 new: serde_json::Value,
                 ts: i64| {
        let r = &r;
        let token = &token;
        async move {
            r.apply_intent(
                &ctx,
                w,
                vec![Operation::Update {
                    doc_id: token.id,
                    changes: vec![FieldChange {
                        remove: false,
                        path,
                        old,
                        new,
                    }],
                }],
                ts,
                WriteOrigin::Client,
            )
            .await
        }
    };

    // The token's owner holds WRITE_FIELDS on it (the Owner floor), but a carried emission
    // joins the SHARED illumination field every viewer's mask reads — GM-only.
    let denied = write(
        player,
        "/engine/overrides/light".into(),
        serde_json::json!(null),
        emission.clone(),
        2,
    )
    .await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "a player's light override must be refused, got {denied:?}"
    );

    // Non-vacuity: the same owner CAN write the sibling override fields (vision is
    // self-scoped), so the refusal above is the light rule, not a blanket override ban.
    let vision = serde_json::json!([{ "mode": "darkvision", "range": 6 }]);
    write(
        player,
        "/engine/overrides/vision".into(),
        serde_json::json!(null),
        vision.clone(),
        3,
    )
    .await
    .expect("a player's vision override stays legal");

    // Ancestor writes are value-aware: a whole-overrides write that leaves `light` absent/null
    // is legal; one that introduces an emission is refused. The stored pre-image is the
    // NORMALIZED round-tripped object (every whitelist key materialized), read back raw.
    let stored = r
        .get_document(token.id)
        .await
        .unwrap()
        .expect("the token exists");
    let stored_overrides = stored
        .engine
        .as_ref()
        .unwrap()
        .pointer("/overrides")
        .cloned()
        .unwrap();
    write(
        player,
        "/engine/overrides".into(),
        stored_overrides.clone(),
        serde_json::json!({ "vision": vision, "light": null }),
        4,
    )
    .await
    .expect("an ancestor write not touching the emission stays legal");
    let stored = r
        .get_document(token.id)
        .await
        .unwrap()
        .expect("the token exists");
    let stored_overrides = stored
        .engine
        .as_ref()
        .unwrap()
        .pointer("/overrides")
        .cloned()
        .unwrap();
    let mut with_light = stored_overrides.clone();
    with_light["light"] = emission.clone();
    let denied_ancestor = write(
        player,
        "/engine/overrides".into(),
        stored_overrides,
        with_light,
        5,
    )
    .await;
    assert!(
        matches!(denied_ancestor, Err(DataError::Forbidden)),
        "an ancestor write introducing an emission must be refused, got {denied_ancestor:?}"
    );

    // The GM authors the emission.
    write(
        gm_ctx,
        "/engine/overrides/light".into(),
        serde_json::json!(null),
        emission.clone(),
        6,
    )
    .await
    .expect("the GM may author a carried light");

    // Removing the GM-authored override also changes the effective emission (restores
    // inheritance), so it is gated too.
    let denied_remove = r
        .apply_intent(
            &player,
            w,
            vec![Operation::Update {
                doc_id: token.id,
                changes: vec![FieldChange {
                    remove: true,
                    path: "/engine/overrides/light".into(),
                    old: emission.clone(),
                    new: serde_json::Value::Null,
                }],
            }],
            7,
            WriteOrigin::Client,
        )
        .await;
    assert!(
        matches!(denied_remove, Err(DataError::Forbidden)),
        "a player removing the override must be refused, got {denied_remove:?}"
    );

    // An actor's own `/engine/light` is the same shared-field rule. Give the player an explicit
    // WRITE_FIELDS grant on the actor first, so ONLY the light rule can refuse the write.
    let mut lit_actor = actor_doc_owned_by(w, Some(p1));
    lit_actor.engine = Some(serde_json::json!({
        "displayName": "Torch", "visual": { "kind": "image", "asset": "11111111-1111-1111-1111-111111111111" },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "faction": null, "conditions": [], "prototype": true
    }));
    // An explicit per-user Owner grant (the only way a player holds WRITE_FIELDS on an actor
    // doc — the `owner` field itself is provenance-only there), so ONLY the light rule can
    // refuse the write below.
    lit_actor
        .permissions
        .users
        .insert(p1, crate::data::document::DocRole::Owner);
    gm_create(&r, gm, w, vec![lit_actor.clone()], 8).await;
    let denied_actor = r
        .apply_intent(
            &player,
            w,
            vec![Operation::Update {
                doc_id: lit_actor.id,
                changes: vec![FieldChange {
                    remove: false,
                    path: "/engine/light".into(),
                    old: serde_json::json!(null),
                    new: emission,
                }],
            }],
            9,
            WriteOrigin::Client,
        )
        .await;
    assert!(
        matches!(denied_actor, Err(DataError::Forbidden)),
        "a granted player's actor light write must still be refused, got {denied_actor:?}"
    );
}

#[tokio::test]
async fn identity_hidden_authoring_is_gm_only() {
    use crate::data::command::FieldChange;
    use crate::data::document::{DocRole, WorldCapDefaults};
    use crate::data::membership::PermissionContext;
    let (r, gm, w, p1, _p2) = ownership_fixture().await;
    r.add_member(w, p1, WorldRole::Player).await.unwrap();
    let actor = actor_doc_owned_by(w, Some(p1));
    let token = owned_token_doc(w, Some(actor.id));
    gm_create(&r, gm, w, vec![actor, token.clone()], 1).await;
    let player = PermissionContext {
        user_id: p1,
        world_role: WorldRole::Player,
    };
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let write = |ctx: PermissionContext,
                 path: &'static str,
                 old: serde_json::Value,
                 new: serde_json::Value,
                 ts: i64| {
        let r = &r;
        let id = token.id;
        async move {
            r.apply_intent(
                &ctx,
                w,
                vec![Operation::Update {
                    doc_id: id,
                    changes: vec![FieldChange {
                        remove: false,
                        path: path.into(),
                        old,
                        new,
                    }],
                }],
                ts,
                WriteOrigin::Client,
            )
            .await
        }
    };

    // The owner holds WRITE_FIELDS on the token, yet the flag decides what every other viewer
    // perceives, so the direct write is refused.
    let denied = write(
        player,
        "/engine/identity_hidden",
        serde_json::json!(false),
        serde_json::json!(true),
        2,
    )
    .await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "a player's identity_hidden write must be refused, got {denied:?}"
    );

    // Non-vacuity: the same owner may write the sibling disposition override.
    write(
        player,
        "/engine/overrides/disposition",
        serde_json::json!(null),
        serde_json::json!("friendly"),
        3,
    )
    .await
    .expect("a player's disposition override stays legal");

    // An ancestor write is value-aware: echoing the stored `/engine` is legal, flipping the
    // flag through it is not.
    let engine = r
        .get_document(token.id)
        .await
        .unwrap()
        .unwrap()
        .engine
        .unwrap();
    write(player, "/engine", engine.clone(), engine.clone(), 4)
        .await
        .expect("an ancestor write that leaves the flag alone stays legal");
    let engine = r
        .get_document(token.id)
        .await
        .unwrap()
        .unwrap()
        .engine
        .unwrap();
    let mut flipped = engine.clone();
    flipped["identity_hidden"] = serde_json::json!(true);
    let denied_ancestor = write(player, "/engine", engine, flipped, 5).await;
    assert!(
        matches!(denied_ancestor, Err(DataError::Forbidden)),
        "an ancestor write flipping the flag must be refused, got {denied_ancestor:?}"
    );

    // A player who may create tokens can create an ordinary one but not one already hidden.
    let mut wd = WorldCapDefaults::default();
    wd.role_caps
        .by_type
        .entry("token".into())
        .or_default()
        .entry(WorldRole::Player)
        .or_default()
        .insert("core:create".into());
    r.set_world_cap_defaults(w, &wd).await.unwrap();
    let mut plain = owned_token_doc(w, None);
    plain.id = crate::test_ids::test_uuid(7001);
    plain.permissions.users.insert(p1, DocRole::Owner);
    r.apply_intent(
        &player,
        w,
        vec![Operation::Create { doc: plain }],
        6,
        WriteOrigin::Client,
    )
    .await
    .expect("a player may create an ordinary token");
    let mut hidden = owned_token_doc(w, None);
    hidden.id = crate::test_ids::test_uuid(7002);
    hidden.permissions.users.insert(p1, DocRole::Owner);
    hidden.engine.as_mut().unwrap()["identity_hidden"] = serde_json::json!(true);
    let denied_create = r
        .apply_intent(
            &player,
            w,
            vec![Operation::Create {
                doc: hidden.clone(),
            }],
            7,
            WriteOrigin::Client,
        )
        .await;
    assert!(
        matches!(denied_create, Err(DataError::Forbidden)),
        "a player may not create a secret-identity token, got {denied_create:?}"
    );

    // The GM may set the flag on an existing token and create a hidden one.
    write(
        gm_ctx,
        "/engine/identity_hidden",
        serde_json::json!(false),
        serde_json::json!(true),
        8,
    )
    .await
    .expect("the GM may enable secret identity");
    let stored = r.get_document(token.id).await.unwrap().unwrap();
    assert_eq!(
        stored.engine.unwrap()["identity_hidden"],
        serde_json::json!(true)
    );
    gm_create(&r, gm, w, vec![hidden], 9).await;
}

/// The rotation lock is the GM's to set and clear: an owner who could clear it would not be bound
/// by it. Covers a direct write, a wholesale `/engine` write, a Create, a restated value and the GM.
#[tokio::test]
async fn rotation_lock_authoring_is_gm_only() {
    use crate::data::command::FieldChange;
    use crate::data::document::{DocRole, WorldCapDefaults};
    use crate::data::membership::PermissionContext;
    let (r, gm, w, p1, _p2) = ownership_fixture().await;
    r.add_member(w, p1, WorldRole::Player).await.unwrap();
    let actor = actor_doc_owned_by(w, Some(p1));
    let token = owned_token_doc(w, Some(actor.id));
    gm_create(&r, gm, w, vec![actor, token.clone()], 1).await;
    let player = PermissionContext {
        user_id: p1,
        world_role: WorldRole::Player,
    };
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let write = |ctx: PermissionContext,
                 path: &'static str,
                 old: serde_json::Value,
                 new: serde_json::Value,
                 ts: i64| {
        let r = &r;
        let id = token.id;
        async move {
            r.apply_intent(
                &ctx,
                w,
                vec![Operation::Update {
                    doc_id: id,
                    changes: vec![FieldChange {
                        remove: false,
                        path: path.into(),
                        old,
                        new,
                    }],
                }],
                ts,
                WriteOrigin::Client,
            )
            .await
        }
    };
    let stored_engine = || async {
        r.get_document(token.id)
            .await
            .unwrap()
            .unwrap()
            .engine
            .unwrap()
    };

    // A player may not lock their own token, and the GM may.
    let denied_lock = write(
        player,
        "/engine/lock_rotation",
        serde_json::json!(false),
        serde_json::json!(true),
        2,
    )
    .await;
    assert!(
        matches!(denied_lock, Err(DataError::Forbidden)),
        "a player's lock write must be refused, got {denied_lock:?}"
    );
    write(
        gm_ctx,
        "/engine/lock_rotation",
        serde_json::json!(false),
        serde_json::json!(true),
        3,
    )
    .await
    .expect("the GM may lock a token's rotation");
    assert_eq!(
        stored_engine().await["lock_rotation"],
        serde_json::json!(true)
    );

    // A player cannot clear the lock, directly or through a wholesale `/engine` write.
    let denied_unlock = write(
        player,
        "/engine/lock_rotation",
        serde_json::json!(true),
        serde_json::json!(false),
        4,
    )
    .await;
    assert!(
        matches!(denied_unlock, Err(DataError::Forbidden)),
        "a player may not unlock their own token, got {denied_unlock:?}"
    );
    let engine = stored_engine().await;
    let mut unlocked = engine.clone();
    unlocked["lock_rotation"] = serde_json::json!(false);
    let denied_ancestor = write(player, "/engine", engine.clone(), unlocked, 5).await;
    assert!(
        matches!(denied_ancestor, Err(DataError::Forbidden)),
        "a wholesale /engine write that clears the lock must be refused, got {denied_ancestor:?}"
    );
    let mut omitted = engine.clone();
    omitted.as_object_mut().unwrap().remove("lock_rotation");
    let denied_omitted = write(player, "/engine", engine.clone(), omitted, 6).await;
    assert!(
        matches!(denied_omitted, Err(DataError::Forbidden)),
        "a wholesale /engine write that drops the lock must be refused, got {denied_omitted:?}"
    );

    // Restating the lock is not a change: directly and through `/engine`.
    write(
        player,
        "/engine/lock_rotation",
        serde_json::json!(true),
        serde_json::json!(true),
        7,
    )
    .await
    .expect("restating the lock directly stays legal");
    let engine = stored_engine().await;
    write(player, "/engine", engine.clone(), engine, 8)
        .await
        .expect("a wholesale write that leaves the lock alone stays legal");

    // A player who may create tokens can create an unlocked one but not one already locked.
    let mut wd = WorldCapDefaults::default();
    wd.role_caps
        .by_type
        .entry("token".into())
        .or_default()
        .entry(WorldRole::Player)
        .or_default()
        .insert("core:create".into());
    r.set_world_cap_defaults(w, &wd).await.unwrap();
    let mut plain = owned_token_doc(w, None);
    plain.id = crate::test_ids::test_uuid(7101);
    plain.permissions.users.insert(p1, DocRole::Owner);
    r.apply_intent(
        &player,
        w,
        vec![Operation::Create { doc: plain }],
        9,
        WriteOrigin::Client,
    )
    .await
    .expect("a player may create an unlocked token");
    let mut locked = owned_token_doc(w, None);
    locked.id = crate::test_ids::test_uuid(7102);
    locked.permissions.users.insert(p1, DocRole::Owner);
    locked.engine.as_mut().unwrap()["lock_rotation"] = serde_json::json!(true);
    let denied_create = r
        .apply_intent(
            &player,
            w,
            vec![Operation::Create {
                doc: locked.clone(),
            }],
            10,
            WriteOrigin::Client,
        )
        .await;
    assert!(
        matches!(denied_create, Err(DataError::Forbidden)),
        "a player may not create an already-locked token, got {denied_create:?}"
    );

    // The GM clears the lock and creates a locked token.
    write(
        gm_ctx,
        "/engine/lock_rotation",
        serde_json::json!(true),
        serde_json::json!(false),
        11,
    )
    .await
    .expect("the GM may unlock a token's rotation");
    assert_eq!(
        stored_engine().await["lock_rotation"],
        serde_json::json!(false)
    );
    gm_create(&r, gm, w, vec![locked], 12).await;
}

/// A facing arc bounds what a token sees, so it is the GM's to set: an owner who could widen it
/// to 360 degrees would defeat the restriction. Covers the token's own field, its `overrides`
/// field, a wholesale `/engine` or `/engine/overrides` write, the owned actor's field and Create.
#[tokio::test]
async fn facing_vision_authoring_is_gm_only() {
    use crate::data::command::FieldChange;
    use crate::data::document::{DocRole, WorldCapDefaults};
    use crate::data::membership::PermissionContext;
    let (r, gm, w, p1, _p2) = ownership_fixture().await;
    r.add_member(w, p1, WorldRole::Player).await.unwrap();
    let mut actor = actor_doc_owned_by(w, Some(p1));
    actor.permissions.users.insert(p1, DocRole::Owner);
    let token = owned_token_doc(w, Some(actor.id));
    gm_create(&r, gm, w, vec![actor.clone(), token.clone()], 1).await;
    let player = PermissionContext {
        user_id: p1,
        world_role: WorldRole::Player,
    };
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let write = |ctx: PermissionContext,
                 id: Uuid,
                 path: &'static str,
                 old: serde_json::Value,
                 new: serde_json::Value,
                 ts: i64| {
        let r = &r;
        async move {
            r.apply_intent(
                &ctx,
                w,
                vec![Operation::Update {
                    doc_id: id,
                    changes: vec![FieldChange {
                        remove: false,
                        path: path.into(),
                        old,
                        new,
                    }],
                }],
                ts,
                WriteOrigin::Client,
            )
            .await
        }
    };
    let engine_of = |id: Uuid| {
        let r = &r;
        async move { r.get_document(id).await.unwrap().unwrap().engine.unwrap() }
    };
    let narrow = serde_json::json!({ "arc": 90.0, "near": 0.0 });
    let wide = serde_json::json!({ "arc": 360.0, "near": 0.0 });
    let null = serde_json::Value::Null;
    let mut ts = 1;
    let mut tick = || {
        ts += 1;
        ts
    };

    // The token's own field: refused for the owner, allowed for the GM.
    let denied = write(
        player,
        token.id,
        "/engine/facing_vision",
        null.clone(),
        narrow.clone(),
        tick(),
    )
    .await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "a player's token facing write must be refused, got {denied:?}"
    );
    write(
        gm_ctx,
        token.id,
        "/engine/facing_vision",
        null.clone(),
        narrow.clone(),
        tick(),
    )
    .await
    .expect("the GM may set a token's facing arc");

    // Widening is refused directly and through a wholesale `/engine` write; restating is legal.
    let denied = write(
        player,
        token.id,
        "/engine/facing_vision",
        narrow.clone(),
        wide.clone(),
        tick(),
    )
    .await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "widening the arc directly must be refused, got {denied:?}"
    );
    let engine = engine_of(token.id).await;
    let mut widened = engine.clone();
    widened["facing_vision"] = wide.clone();
    let denied = write(player, token.id, "/engine", engine.clone(), widened, tick()).await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "widening the arc through /engine must be refused, got {denied:?}"
    );
    let mut dropped = engine.clone();
    dropped.as_object_mut().unwrap().remove("facing_vision");
    let denied = write(player, token.id, "/engine", engine.clone(), dropped, tick()).await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "dropping the arc through /engine must be refused, got {denied:?}"
    );
    write(
        player,
        token.id,
        "/engine/facing_vision",
        narrow.clone(),
        narrow.clone(),
        tick(),
    )
    .await
    .expect("restating the arc directly stays legal");
    let engine = engine_of(token.id).await;
    write(player, token.id, "/engine", engine.clone(), engine, tick())
        .await
        .expect("a wholesale write that leaves the arc alone stays legal");

    // The override field inside `/engine/overrides`, directly and through the whole object.
    let denied = write(
        player,
        token.id,
        "/engine/overrides/facing_vision",
        null.clone(),
        wide.clone(),
        tick(),
    )
    .await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "a player's override facing write must be refused, got {denied:?}"
    );
    let denied = write(
        player,
        token.id,
        "/engine/overrides",
        null.clone(),
        serde_json::json!({ "facing_vision": wide }),
        tick(),
    )
    .await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "an /engine/overrides write carrying an arc must be refused, got {denied:?}"
    );
    write(
        gm_ctx,
        token.id,
        "/engine/overrides/facing_vision",
        null.clone(),
        narrow.clone(),
        tick(),
    )
    .await
    .expect("the GM may set a token's override arc");
    write(
        player,
        token.id,
        "/engine/overrides/facing_vision",
        narrow.clone(),
        narrow.clone(),
        tick(),
    )
    .await
    .expect("restating the override arc stays legal");
    // Non-vacuity: a sibling override field stays writable by the owner.
    write(
        player,
        token.id,
        "/engine/overrides/disposition",
        null.clone(),
        serde_json::json!("friendly"),
        tick(),
    )
    .await
    .expect("a sibling override write stays legal");

    // The owned actor's field. Non-vacuity: the owner may write the actor's engine at all.
    write(
        player,
        actor.id,
        "/engine/vision",
        null.clone(),
        serde_json::json!([]),
        tick(),
    )
    .await
    .expect("an actor's owner may write its other engine fields");
    let denied = write(
        player,
        actor.id,
        "/engine/facing_vision",
        null.clone(),
        narrow.clone(),
        tick(),
    )
    .await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "a player's actor facing write must be refused, got {denied:?}"
    );
    write(
        gm_ctx,
        actor.id,
        "/engine/facing_vision",
        null.clone(),
        narrow.clone(),
        tick(),
    )
    .await
    .expect("the GM may set an actor's facing arc");
    write(
        player,
        actor.id,
        "/engine/facing_vision",
        narrow.clone(),
        narrow.clone(),
        tick(),
    )
    .await
    .expect("restating the actor's arc stays legal");

    // Create: a player may create an ordinary token but not one already carrying an arc.
    let mut wd = WorldCapDefaults::default();
    wd.role_caps
        .by_type
        .entry("token".into())
        .or_default()
        .entry(WorldRole::Player)
        .or_default()
        .insert("core:create".into());
    r.set_world_cap_defaults(w, &wd).await.unwrap();
    let mut plain = owned_token_doc(w, None);
    plain.id = crate::test_ids::test_uuid(7201);
    plain.permissions.users.insert(p1, DocRole::Owner);
    r.apply_intent(
        &player,
        w,
        vec![Operation::Create { doc: plain }],
        tick(),
        WriteOrigin::Client,
    )
    .await
    .expect("a player may create a token with no arc");
    for (id, band) in [(7202_u128, "own"), (7203, "override")] {
        let mut with_arc = owned_token_doc(w, None);
        with_arc.id = crate::test_ids::test_uuid(id);
        with_arc.permissions.users.insert(p1, DocRole::Owner);
        let engine = with_arc.engine.as_mut().unwrap();
        if band == "own" {
            engine["facing_vision"] = narrow.clone();
        } else {
            engine["overrides"] = serde_json::json!({ "facing_vision": narrow });
        }
        let denied = r
            .apply_intent(
                &player,
                w,
                vec![Operation::Create {
                    doc: with_arc.clone(),
                }],
                tick(),
                WriteOrigin::Client,
            )
            .await;
        assert!(
            matches!(denied, Err(DataError::Forbidden)),
            "a player may not create a token with a {band} arc, got {denied:?}"
        );
        gm_create(&r, gm, w, vec![with_arc], tick()).await;
    }
}

#[tokio::test]
async fn a_player_cannot_store_an_embedded_pointer_override_that_only_a_gm_can() {
    use crate::data::command::FieldChange;
    use crate::data::membership::PermissionContext;
    let (r, gm, w, p1, _p2) = ownership_fixture().await;
    r.add_member(w, p1, WorldRole::Player).await.unwrap();
    let actor = actor_doc_owned_by(w, Some(p1));
    let token = owned_token_doc(w, Some(actor.id));
    gm_create(&r, gm, w, vec![actor, token.clone()], 1).await;
    let write = |ctx: PermissionContext, ts: i64| {
        let r = &r;
        let id = token.id;
        async move {
            r.apply_intent(
                &ctx,
                w,
                vec![Operation::Update {
                    doc_id: id,
                    changes: vec![FieldChange {
                        remove: false,
                        path: "/permissions/property_overrides".into(),
                        old: serde_json::json!({}),
                        new: serde_json::json!({ "/embedded/actor/0/name": "gm_only" }),
                    }],
                }],
                ts,
                WriteOrigin::Client,
            )
            .await
        }
    };
    // The token's owner holds WRITE_FIELDS but not EDIT_PERMISSIONS, so the pointer the widened
    // classifier now accepts is still not theirs to store.
    let denied = write(
        PermissionContext {
            user_id: p1,
            world_role: WorldRole::Player,
        },
        2,
    )
    .await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "a player's embedded-pointer override write must be refused, got {denied:?}"
    );
    write(
        PermissionContext {
            user_id: gm,
            world_role: WorldRole::Gm,
        },
        3,
    )
    .await
    .expect("the GM may store an embedded-pointer override");
}

/// The GM switches an owner token control off per world (`world-settings`
/// `ownerTokenControls`): the owner's override write is then refused and the stored token is
/// unchanged, the GM's identical write lands, and a write that leaves the switched-off field
/// equal stays legal.
#[tokio::test]
async fn a_switched_off_owner_token_control_refuses_the_owner_but_not_the_gm() {
    use crate::data::command::FieldChange;
    use crate::data::document::DocRole;
    use crate::data::membership::PermissionContext;
    let (r, gm, w, p1, _p2) = ownership_fixture().await;
    r.add_member(w, p1, WorldRole::Player).await.unwrap();
    let mut actor = actor_doc_owned_by(w, Some(p1));
    actor.permissions.users.insert(p1, DocRole::Owner);
    let token = owned_token_doc(w, Some(actor.id));
    let mut settings = singleton_test_doc(77, w, "world-settings");
    settings.engine = Some(serde_json::json!({ "ownerTokenControls": { "disposition": false } }));
    gm_create(&r, gm, w, vec![actor.clone(), token.clone(), settings], 1).await;
    let player = PermissionContext {
        user_id: p1,
        world_role: WorldRole::Player,
    };
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let overrides_of = |id: Uuid| {
        let r = &r;
        async move {
            let engine = r.get_document(id).await.unwrap().unwrap().engine.unwrap();
            engine["overrides"].clone()
        }
    };
    let set_overrides =
        |ctx: PermissionContext, old: serde_json::Value, new: serde_json::Value, ts: i64| {
            let r = &r;
            let id = token.id;
            async move {
                r.apply_intent(
                    &ctx,
                    w,
                    vec![Operation::Update {
                        doc_id: id,
                        changes: vec![FieldChange {
                            remove: false,
                            path: "/engine/overrides".into(),
                            old,
                            new,
                        }],
                    }],
                    ts,
                    WriteOrigin::Client,
                )
                .await
            }
        };
    let before = overrides_of(token.id).await;
    let hostile = serde_json::json!({ "disposition": "hostile" });
    let denied = set_overrides(player, before.clone(), hostile.clone(), 2).await;
    assert!(
        matches!(denied, Err(DataError::Forbidden)),
        "an owner's disposition write must be refused, got {denied:?}"
    );
    assert_eq!(
        overrides_of(token.id).await,
        before,
        "the stored token must be unchanged"
    );
    set_overrides(gm_ctx, before.clone(), hostile.clone(), 3)
        .await
        .expect("the GM is never refused");
    let stored = overrides_of(token.id).await;
    assert_eq!(stored["disposition"], serde_json::json!("hostile"));
    // Disposition stays equal, so a write that changes only another control is legal.
    let mut with_vision = stored.clone();
    with_vision["vision"] = serde_json::json!([]);
    set_overrides(player, stored, with_vision, 4)
        .await
        .expect("an owner may change a control that is still switched on");
}
