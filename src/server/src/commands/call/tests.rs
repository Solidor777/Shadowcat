use super::*;
use crate::auth::role::ServerRole;
use crate::data::command::{Operation, WriteOrigin};
use crate::data::document::WorldRole;
use crate::data::membership::PermissionContext;
use crate::data::sqlite::SqliteRepository;
use crate::http::assets::UploadRateLimiter;
use crate::ws::room::RoomRegistry;
use crate::ws::PingRateLimiter;

/// A call of a program of `user`.
fn call_of(user: Uuid) -> Arc<CallScope> {
    let session = AgentSession::new(Uuid::new_v4(), user, Uuid::nil(), 0);
    Arc::new(CallScope::new(Arc::new(session), CallMode::Commit))
}

#[tokio::test]
async fn a_write_outside_a_call_is_in_no_report() {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let role = ServerRole::User;
    let gm = repo.create_user("gm", None, role, 0).await.unwrap();
    let world = repo.create_world_owned("w", gm, 0).await.unwrap().id;
    let rooms = RoomRegistry::new();
    let room = rooms.get_or_create(&repo, world).await.unwrap().unwrap();
    let ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let write = |n: u128| {
        let id = crate::test_ids::test_uuid(n);
        let mut doc = crate::data::document::tests::world_scoped_doc(world, id, "actor");
        doc.owner = Some(gm);
        let ops = vec![Operation::Create { doc }];
        room.publish(&repo, &ctx, ops, 0, WriteOrigin::Client)
    };

    let scope = call_of(gm);
    let inside = in_call(scope.clone(), async {
        write(1).await.unwrap();
        room.broadcast_aux(ServerMsg::Ping);
        tokio::task::yield_now().await;
        write(2).await.unwrap();
    });
    let outside = async {
        write(3).await.unwrap();
        room.broadcast_aux(ServerMsg::ModulesChanged);
    };
    tokio::join!(inside, outside);

    let mut report = CallReport::default();
    scope.note(|r| report = std::mem::take(r));
    let made: Vec<Uuid> = report
        .commands
        .iter()
        .flat_map(|command| &command.ops)
        .map(|op| match op {
            Operation::Create { doc } => doc.id,
            other => panic!("unexpected operation: {other:?}"),
        })
        .collect();
    assert_eq!(made, [1, 2].map(crate::test_ids::test_uuid));
    assert!(matches!(report.frames[..], [ref f] if matches!(**f, ServerMsg::Ping)));
}

#[tokio::test]
async fn an_agent_has_its_own_message_budget() {
    let user = Uuid::new_v4();
    let messages = PingRateLimiter::new();
    let uploads = UploadRateLimiter::new();
    let spend = || (messages.check(user, 0, 1), uploads.check(user, 0, 1));
    assert_eq!(spend(), (true, true));
    assert_eq!(spend(), (false, false));

    in_call(call_of(user), async {
        assert_eq!(spend(), (true, true));
        assert_eq!(spend(), (false, false));
        uploads.refund(user, 0);
        assert_eq!(spend(), (false, true), "the refund goes to the agent");
    })
    .await;
    assert_eq!(spend(), (false, false));
}
