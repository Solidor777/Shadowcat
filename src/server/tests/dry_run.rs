//! Dry runs at the agent door: a call that is only checked answers what the real call then does, and
//! leaves the world, its members and the server's own state as they were.

use std::future::Future;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use shadowcat::commands::{entries, DryRun};
use shadowcat::data::repository::Repository;
use shadowcat_test_support::agent::{ask, call, key_of, refusal};
use shadowcat_test_support::{self as common, test_doc_id, Harness, Ws, PNG_1X1};
use sqlx::Row;
use tokio_tungstenite::tungstenite::Message;

/// The scene every test world has.
const SCENE: u128 = 1;

/// A world with a scene, and a key of its GM.
async fn world() -> (Harness, String) {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    create(&h, &key, vec![doc(&h, SCENE, "scene")]).await;
    (h, key)
}

/// A document with the smallest body its type allows.
fn doc(h: &Harness, id: u128, doc_type: &str) -> Value {
    common::create_doc_op(h.world, id, None, doc_type)["doc"].take()
}

/// `doc` as a child of `parent`.
fn child(h: &Harness, id: u128, doc_type: &str, parent: u128) -> Value {
    common::create_doc_op(h.world, id, Some(parent), doc_type)["doc"].take()
}

/// A document whose engine part is `engine`.
fn with_engine(h: &Harness, id: u128, doc_type: &str, engine: Value) -> Value {
    let mut made = doc(h, id, doc_type);
    made["engine"] = engine;
    made
}

/// Saves `docs`.
async fn create(h: &Harness, key: &str, docs: Vec<Value>) -> Value {
    let ops: Vec<Value> = docs
        .into_iter()
        .map(|doc| json!({ "op": "create", "doc": doc }))
        .collect();
    call(h, key, "intent", json!({ "ops": ops })).await
}

/// The operation that changes one value of a document.
fn update(id: u128, path: &str, old: Value, new: Value) -> Value {
    let change = json!({ "path": path, "old": old, "new": new, "remove": false });
    json!({ "op": "update", "doc_id": test_doc_id(id), "changes": [change] })
}

/// Sets `field` in the world's own document of a type that every world has once.
async fn configure(h: &Harness, key: &str, doc_type: &str, field: &str, new: Value) {
    let found = h.repo.query_documents(h.world, doc_type).await.unwrap();
    let old = &found[0].engine.as_ref().unwrap()[field];
    let change = json!({ "path": format!("/engine/{field}"), "old": old, "new": new });
    let op = json!({ "op": "update", "doc_id": found[0].id, "changes": [change] });
    call(h, key, "intent", json!({ "ops": [op] })).await;
}

/// Everything the database holds that a call can change, one line per row.
async fn rows(h: &Harness) -> Vec<String> {
    let mut all = Vec::new();
    for table in [
        "documents",
        "world_events",
        "assets",
        "explored_fog",
        "link_preview_cache",
    ] {
        let columns = sqlx::query("SELECT name FROM pragma_table_info(?)").bind(table);
        let columns = columns.fetch_all(h.repo.pool()).await.unwrap();
        let quoted: Vec<String> = columns
            .iter()
            .map(|c| format!("quote(\"{}\")", c.get::<String, _>(0)))
            .collect();
        assert!(!quoted.is_empty(), "there is no table {table}");
        let line = quoted.join(" || ' ' || ");
        let read = format!("SELECT {line} FROM {table} ORDER BY 1");
        let read = sqlx::query(sqlx::AssertSqlSafe(read));
        for row in read.fetch_all(h.repo.pool()).await.unwrap() {
            all.push(format!("{table}: {}", row.get::<String, _>(0)));
        }
    }
    all
}

/// The next message on `tab` that is not about who is online.
async fn next_frame(tab: &mut Ws) -> Value {
    loop {
        let frame = tab.next().await.unwrap().unwrap();
        let frame: Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
        if frame["type"] != "presence" {
            return frame;
        }
    }
}

/// Runs `dry` and checks that nothing is stored, that the world's number stands still and that
/// another tab of the GM is sent nothing.
async fn assert_untouched<F: Future>(h: &Harness, key: &str, dry: F) -> F::Output {
    let mut tab = h.connect().await;
    let clock = json!({ "type": "time_ping", "client_t0": 0 });
    tab.send(Message::Text(clock.to_string())).await.unwrap();
    while next_frame(&mut tab).await["type"] != "time_pong" {}
    let room = h.ws.rooms.get(h.world).unwrap();
    let before = (room.current_seq(), rows(h).await);

    let answer = dry.await;

    assert_eq!((room.current_seq(), rows(h).await), before);
    let mark = json!({ "scene": test_doc_id(SCENE), "x": 1.0, "y": 1.0 });
    call(h, key, "scene_ping", mark).await;
    let first = next_frame(&mut tab).await;
    assert_eq!(first["type"], "scene_ping", "{first}");
    answer
}

/// The report of a call that is only checked.
async fn dry(h: &Harness, key: &str, name: &str, input: &Value) -> Value {
    let mut input = input.clone();
    input["dry_run"] = json!(true);
    let mut answer = assert_untouched(h, key, call(h, key, name, input)).await;
    assert_eq!(answer["commands"], json!([]), "{name}");
    assert_eq!(answer["dry_run"]["applies"], true, "{name}");
    answer["dry_run"].take()
}

/// `changes` without what the clock decides.
fn timeless(mut changes: Value) -> Value {
    fn strip(value: &mut Value) {
        match value {
            Value::Object(fields) => {
                fields.retain(|name, _| name != "created_at" && name != "updated_at");
                fields.values_mut().for_each(strip);
            }
            Value::Array(items) => items.iter_mut().for_each(strip),
            _ => {}
        }
    }
    strip(&mut changes);
    changes
}

/// What `ops` do, without the values, which can hold dice and new ids.
fn outline(ops: &Value) -> Vec<String> {
    let line = |op: &Value| match op["op"].as_str().unwrap() {
        "update" => {
            let changes = op["changes"].as_array().unwrap();
            let paths: Vec<&str> = changes
                .iter()
                .map(|change| change["path"].as_str().unwrap())
                .collect();
            format!("update {} {paths:?}", op["doc_id"])
        }
        other => format!("{other} {}", op["doc"]["doc_type"]),
    };
    ops.as_array().unwrap().iter().map(line).collect()
}

/// Checks a call, makes it, and compares the two: every change the check named is what the call then
/// saved, in the same order. The call can save more, which is what `follow_on` is for.
async fn tried(h: &Harness, key: &str, name: &str, input: Value) -> (Value, Value) {
    let report = dry(h, key, name, &input).await;
    let made = call(h, key, name, input).await;
    let would = report["would_change"].as_array().unwrap();
    assert!(!would.is_empty(), "{name}");
    for (n, ops) in would.iter().enumerate() {
        let saved = outline(&made["commands"][n]["ops"]);
        assert_eq!(outline(ops), saved, "{name}");
    }
    (report, made)
}

/// Whether the list `field` of `report` has a line with `words`.
fn says(report: &Value, field: &str, words: &str) -> bool {
    let lines = report[field].as_array().into_iter().flatten();
    lines
        .filter_map(Value::as_str)
        .any(|line| line.contains(words))
}

#[tokio::test(flavor = "multi_thread")]
async fn intent_reports_the_change() {
    let (h, key) = world().await;
    let camp = vec![doc(&h, 5, "scene"), child(&h, 6, "token", 5)];
    create(&h, &key, camp).await;
    for op in [
        json!({ "op": "create", "doc": child(&h, 2, "token", SCENE) }),
        update(2, "/name", Value::Null, json!("Harbour")),
        // Takes its token with it.
        json!({ "op": "delete", "doc": doc(&h, 5, "scene") }),
    ] {
        let (report, call) = tried(&h, &key, "intent", json!({ "ops": [op] })).await;
        let saved = json!([call["commands"][0]["ops"]]);
        assert_eq!(timeless(report["would_change"].clone()), timeless(saved));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_drawn_picture_is_noted() {
    let (h, key) = world().await;
    let picture = h.upload("a.png", "image/png", PNG_1X1.to_vec()).await;
    let picture: Value = picture.json().await.unwrap();
    let fixed = json!({ "kind": "image", "asset": picture["id"] });
    let pool = json!({
        "kind": "randomVariant",
        "filter": { "folder": null, "tags": [] },
        "fallback": fixed,
    });
    let mut from_pool = child(&h, 2, "token", SCENE);
    from_pool["engine"]["visual"] = pool.clone();
    let mut actor = doc(&h, 3, "actor");
    actor["engine"]["visual"] = fixed.clone();
    let mut linked = child(&h, 4, "token", SCENE);
    linked["engine"]["actor_id"] = json!(test_doc_id(3));
    create(&h, &key, vec![actor, linked]).await;

    for (op, drawn) in [
        (json!({ "op": "create", "doc": from_pool }), true),
        (update(3, "/engine/visual", fixed, pool), true),
        (update(3, "/name", Value::Null, json!("Tobin")), false),
    ] {
        let (report, _) = tried(&h, &key, "intent", json!({ "ops": [op] })).await;
        assert_eq!(says(&report, "notes", "draws again"), drawn, "{report}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_dry_run_reports_the_same_refusal() {
    let (h, key) = world().await;
    let wrong = update(SCENE, "/name", json!("Harbour"), json!("Keep"));
    let real = json!({ "ops": [wrong] });
    let mut checked = real.clone();
    checked["dry_run"] = json!(true);
    let checked = refusal(&h, &key, "intent", checked);
    let mut checked = assert_untouched(&h, &key, checked).await;
    let mut real = refusal(&h, &key, "intent", real).await;
    for refused in [&mut checked, &mut real] {
        refused.as_object_mut().unwrap().remove("call_id");
    }
    assert_eq!(checked["reason"], "conflict");
    assert_eq!(checked, real);
}

/// The commands about messages. The link of the first one points at this computer, which the server
/// refuses to fetch from, but it keeps the failed attempt in its cache: the row that `send` leaves,
/// and that its dry run must not leave.
#[tokio::test(flavor = "multi_thread")]
async fn chat_messages() {
    let (h, key) = world().await;
    let table = json!({
        "draw": { "kind": "weighted" },
        "rows": [{ "weight": 1, "range": null, "label": "a gem", "results": [] }],
        "description": "",
    });
    create(&h, &key, vec![with_engine(&h, 3, "table", table)]).await;
    for field in ["markdown", "hyperlinks"] {
        configure(&h, &key, "chat-settings", field, json!(true)).await;
    }
    let say = |content: &str| json!({ "channel": "general", "content": content });
    let fetched = async || {
        let count = sqlx::query_scalar("SELECT COUNT(*) FROM link_preview_cache");
        let count: i64 = count.fetch_one(h.repo.pool()).await.unwrap();
        count
    };

    let link = say("The [map](http://127.0.0.1:9/map)");
    let (report, sent) = tried(&h, &key, "send_message", link).await;
    assert!(says(&report, "follow_on", "link previews"), "{report}");
    assert_eq!(fetched().await, 1);
    let message = sent["commands"][0]["ops"][0]["doc"]["id"].clone();
    let recalc = async |notation: &str, kind: &str| {
        let rolled = call(&h, &key, "send_message", say(notation)).await;
        let rolled = &rolled["commands"][0]["ops"][0]["doc"];
        let parts = rolled["engine"]["content"].as_array().unwrap();
        let roll = parts.iter().find(|part| part["kind"] == "roll_embed");
        let roll = roll.unwrap();
        let die = &roll["raw"]["records"][0]["id"];
        let op = match kind {
            "reroll_dice" => json!({ "kind": kind, "ids": [die] }),
            _ => json!({ "kind": kind, "id": die, "natural": 6 }),
        };
        json!({ "message_id": rolled["id"], "roll_id": roll["roll_id"], "ops": [op] })
    };

    for (name, input, dice) in [
        ("send_message", say("/roll 1d6"), true),
        ("send_message", say("No link and no dice."), false),
        (
            "edit_message",
            json!({ "message_id": message, "content": "Read this" }),
            false,
        ),
        (
            "revise_audience",
            json!({ "message_id": message, "audience": { "kind": "gm_only" } }),
            false,
        ),
        ("delete_message", json!({ "message_id": message }), false),
        (
            "recalc_roll",
            recalc("/roll 1d6", "reroll_dice").await,
            true,
        ),
        (
            "recalc_roll",
            recalc("/roll 1d6", "replace_die").await,
            false,
        ),
        // A six explodes, so the server rolls once more.
        (
            "recalc_roll",
            recalc("/roll 1d6!", "replace_die").await,
            true,
        ),
        (
            "draw_table",
            json!({ "table_id": test_doc_id(3), "channel": "general" }),
            true,
        ),
    ] {
        let (report, _) = tried(&h, &key, name, input).await;
        assert_eq!(
            says(&report, "notes", "rolls again"),
            dice,
            "{name}: {report}"
        );
        assert_eq!(report["follow_on"], Value::Null, "{name}");
    }
}

/// The ten combat commands in an order in which each one has something to do. A region under both
/// tokens has a rule for the start of a turn, so a turn that starts is told in the chat.
#[tokio::test(flavor = "multi_thread")]
async fn combat() {
    let (h, key) = world().await;
    let movement = json!({ "movement": { "name": "Movement", "order": 0, "binding": {
        "kind": "tracked", "max": 30,
        "recover": { "turn_start": 0, "turn_end": 0, "round_start": 0, "round_end": 0 },
     } } });
    configure(&h, &key, "resource-registry", "resources", movement).await;
    let burns = json!({ "type": "chat_notice", "text": "The ground burns", "audience": "public" });
    let mut region = child(&h, 2, "region", SCENE);
    region["engine"]["shape"]["points"] = json!([0.0, 0.0, 500.0, 500.0]);
    region["engine"]["triggers"] = json!([{ "on": "turn_start", "effect": burns }]);
    let (first, second) = (test_doc_id(11), test_doc_id(12));
    let fight = json!({
        "scene_id": test_doc_id(SCENE),
        "active": false, "round": 0, "turn": null, "turn_control": "owner_may_end",
        "order": [second, first],
        "movement": { "resource": "movement", "interpretation": "spaces", "enforcement": "none" },
        "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
        "effect_lifecycle": {},
    });
    let fighter = |id: u128, token: u128, initiative: f64| {
        let mut made = child(&h, id, "combatant", 10);
        made["engine"] = json!({
            "kind": { "type": "actor", "token_id": test_doc_id(token), "actor_id": null },
            "initiative": initiative, "tiebreak": 0.0,
            "resources": { "movement": { "current": 30.0 } },
        });
        // A combatant the players cannot see gets no turn of its own.
        made["permissions"] =
            json!({ "default": "observer", "users": {}, "property_overrides": {} });
        made
    };
    let docs = vec![
        region,
        child(&h, 4, "token", SCENE),
        child(&h, 5, "token", SCENE),
        with_engine(&h, 10, "combat", fight),
        fighter(11, 4, 10.0),
        fighter(12, 5, 5.0),
    ];
    create(&h, &key, docs).await;

    let op = json!({ "kind": "delta", "amount": -10.0 });
    let rolls = json!([{ "combatant_id": first, "notation": "1d4+50" }]);
    for (name, more, starts_a_turn) in [
        ("combat_sort", json!({}), false),
        (
            "combat_roll",
            json!({ "channel": "general", "rolls": rolls }),
            false,
        ),
        (
            "combat_resource",
            json!({ "combatant_id": first, "resource": "movement", "op": op }),
            false,
        ),
        ("combat_start", json!({}), true),
        ("combat_advance", json!({}), true),
        ("combat_advance_round", json!({}), true),
        ("combat_rewind", json!({}), false),
        ("combat_rewind_round", json!({}), false),
        ("combat_pause", json!({}), false),
        ("combat_end", json!({}), false),
    ] {
        let mut input = json!({ "combat_id": test_doc_id(10) });
        let more = more.as_object().unwrap().clone();
        input.as_object_mut().unwrap().extend(more);
        let (report, made) = tried(&h, &key, name, input).await;
        let told = made["commands"].to_string().contains("The ground burns");
        assert_eq!(told, starts_a_turn, "{name}: {made}");
        let line = format!("chat_notice of region {}", test_doc_id(2));
        assert_eq!(says(&report, "follow_on", &line), told, "{name}: {report}");
        assert_eq!(says(&report, "notes", "rolls again"), name == "combat_roll");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn merges() {
    let (h, key) = world().await;
    let lantern = |id: u128| {
        let mut made = doc(&h, id, "item");
        made["system"] = json!({ "weight": 1 });
        made
    };
    let source = json!({ "id": test_doc_id(2), "pack": null, "version": 1 });
    let mut copy = lantern(3);
    copy["source"] = source;
    create(&h, &key, vec![lantern(2), copy]).await;
    let change = async |id: u128, old: i32, new: i32| {
        let op = update(id, "/system/weight", json!(old), json!(new));
        call(&h, &key, "intent", json!({ "ops": [op] })).await;
    };
    let of_copy = json!({ "child_id": test_doc_id(3) });

    change(2, 1, 2).await;
    tried(&h, &key, "merge_pull", of_copy.clone()).await;
    change(2, 2, 3).await;
    let of_all = json!({ "template_id": test_doc_id(2) });
    tried(&h, &key, "merge_push", of_all).await;
    change(3, 3, 9).await;
    tried(&h, &key, "merge_revert", of_copy).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn commands_that_change_no_document_say_so() {
    let (h, key) = world().await;
    let offered = ask(&h, &key, "tools/list", json!({})).await;
    let offered: Vec<&str> = offered["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    let without = entries()
        .filter(|entry| entry.changes && entry.dry_run == DryRun::NotApplicable)
        .filter(|entry| offered.contains(&entry.name));
    let mut tried = 0;
    let all = async {
        for entry in without {
            let answer = call(&h, &key, entry.name, json!({ "dry_run": true })).await;
            assert_eq!(answer["dry_run"], json!({ "applies": false }), "{answer}");
            tried += 1;
        }
    };
    assert_untouched(&h, &key, all).await;
    assert!(tried > 20, "{tried}");
}

/// A world last opened by an older server can lack settings that a command reads. The first call of a
/// program makes them, also when that call is a dry run, so both are answered alike.
#[tokio::test(flavor = "multi_thread")]
async fn a_first_dry_run_finds_the_settings_of_the_world() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    // The world of a test is made without them.
    let kept = h.repo.query_documents(h.world, "channel-registry").await;
    assert!(kept.unwrap().is_empty());
    let say = json!({ "channel": "general", "content": "Hello", "dry_run": true });
    let answer = call(&h, &key, "send_message", say).await;
    assert_eq!(answer["dry_run"]["applies"], true);
    assert_eq!(
        answer["dry_run"]["would_change"].as_array().unwrap().len(),
        1
    );
}
