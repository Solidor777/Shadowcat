//! Dry runs at the agent door: a call that is only checked answers what the real call then does, and
//! leaves the world, its members and the server's own state as they were.

use std::future::Future;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use shadowcat::commands::{entries, DryRun};
use shadowcat::data::document::CapabilityRequirement;
use shadowcat::data::repository::Repository;
use shadowcat::modules::WorldModuleEntry;
use shadowcat_test_support::agent::{ask, call, call_text, key_of, refusal};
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

/// A token whose middle is at a point of the scene.
fn token(h: &Harness, id: u128, x: f64, y: f64) -> Value {
    let mut made = child(h, id, "token", SCENE);
    made["engine"]["x"] = json!(x);
    made["engine"]["y"] = json!(y);
    made
}

/// A region that says `text` in the chat when `on` happens in it.
fn region(h: &Harness, id: u128, corners: [f64; 4], on: &str, text: &str) -> Value {
    let effect = json!({ "type": "chat_notice", "text": text, "audience": "public" });
    let mut made = child(h, id, "region", SCENE);
    made["engine"]["shape"]["points"] = json!(corners);
    made["engine"]["triggers"] = json!([{ "on": on, "effect": effect }]);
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
        "settings",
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

/// The files of the backup folder, by their paths under it.
fn saved_files(h: &Harness) -> Vec<std::path::PathBuf> {
    let mut folders = vec![h.assets_dir.join("world-backups")];
    let mut files = Vec::new();
    while let Some(folder) = folders.pop() {
        let Ok(entries) = std::fs::read_dir(folder) else {
            continue;
        };
        for entry in entries {
            let path = entry.unwrap().path();
            if path.is_dir() {
                folders.push(path);
            } else {
                files.push(path);
            }
        }
    }
    files.sort();
    files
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
    let before = (room.current_seq(), rows(h).await, saved_files(h));

    let answer = dry.await;

    assert_eq!((room.current_seq(), rows(h).await, saved_files(h)), before);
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

/// Saves a fight that has not begun, between the tokens 4 and 5, along with `more`. The combat is
/// document 10 and the two fighters are 11 and 12. A region under both tokens has a rule for the start
/// of a turn, so a turn that starts is told in the chat.
async fn fight(h: &Harness, key: &str, more: Vec<Value>) {
    let movement = json!({ "movement": { "name": "Movement", "order": 0, "binding": {
        "kind": "tracked", "max": 30,
        "recover": { "turn_start": 0, "turn_end": 0, "round_start": 0, "round_end": 0 },
     } } });
    configure(h, key, "resource-registry", "resources", movement).await;
    let ground = region(
        h,
        2,
        [0.0, 0.0, 500.0, 500.0],
        "turn_start",
        "The ground burns",
    );
    let combat = json!({
        "scene_id": test_doc_id(SCENE),
        "active": false, "round": 0, "turn": null, "turn_control": "owner_may_end",
        "order": [test_doc_id(12), test_doc_id(11)],
        "movement": { "resource": null, "interpretation": "per_cell", "enforcement": "none" },
        "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
        "effect_lifecycle": {},
    });
    let fighter = |id: u128, token: u128, initiative: f64| {
        let mut made = child(h, id, "combatant", 10);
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
    let mut docs = vec![
        ground,
        token(h, 4, 50.0, 50.0),
        token(h, 5, 50.0, 250.0),
        with_engine(h, 10, "combat", combat),
        fighter(11, 4, 10.0),
        fighter(12, 5, 5.0),
    ];
    docs.extend(more);
    create(h, key, docs).await;
}

/// The combat commands in an order in which each one has something to do.
#[tokio::test(flavor = "multi_thread")]
async fn combat() {
    let (h, key) = world().await;
    fight(&h, &key, vec![]).await;
    let first = test_doc_id(11);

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
        ("combat_set_turn", json!({ "combatant_id": first }), true),
        (
            "combat_set_order",
            json!({ "order": [test_doc_id(12), first] }),
            false,
        ),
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
async fn a_large_push_says_that_it_makes_a_checkpoint() {
    let (h, key) = world().await;
    let mut docs = vec![doc(&h, 2, "item")];
    docs[0]["system"] = json!({ "weight": 1 });
    let source = json!({ "id": test_doc_id(2), "pack": null, "version": 1 });
    for id in 1000..1101 {
        let mut copy = doc(&h, id, "item");
        copy["system"] = json!({ "weight": 1 });
        copy["source"] = source.clone();
        docs.push(copy);
    }
    // One call takes no more than 16 operations.
    for some in docs.chunks(16) {
        create(&h, &key, some.to_vec()).await;
    }
    let change = update(2, "/system/weight", json!(1), json!(2));
    call(&h, &key, "intent", json!({ "ops": [change] })).await;
    let of_all = json!({ "template_id": test_doc_id(2) });
    // The report of so many copies is too long to send whole, so its parts are joined.
    let mut checked = of_all;
    checked["dry_run"] = json!(true);
    let (refused, mut part) = call_text(&h, &key, "merge_push", checked).await;
    assert!(!refused, "{part}");
    let mut whole = String::new();
    // The answer is JSON on one line, so a second line says where the rest begins.
    while let Some((piece, rest)) = part.split_once('\n') {
        whole.push_str(piece);
        let next = &rest[rest.find('{').unwrap()..=rest.rfind('}').unwrap()];
        let next = serde_json::from_str(next).unwrap();
        part = call_text(&h, &key, "read_rest", next).await.1;
    }
    whole.push_str(&part);
    assert!(
        whole.contains("the real call makes a checkpoint first"),
        "{whole}"
    );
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

/// A move takes its token out of one region, through a second one and into the last, and a third
/// region goes with it.
#[tokio::test(flavor = "multi_thread")]
async fn a_move_reports_its_route_and_stop() {
    let (h, key) = world().await;
    let mut carried = region(&h, 22, [-50.0, -50.0, 50.0, 50.0], "enter", "It glows");
    carried["engine"]["anchor"] = json!({ "token": test_doc_id(4) });
    let regions = vec![
        region(&h, 20, [0.0, 0.0, 100.0, 100.0], "exit", "The door shuts"),
        region(
            &h,
            21,
            [100.0, 0.0, 200.0, 100.0],
            "enter",
            "The floor creaks",
        ),
        carried,
    ];
    fight(&h, &key, regions).await;
    call(
        &h,
        &key,
        "combat_start",
        json!({ "combat_id": test_doc_id(10) }),
    )
    .await;

    // A fight takes its rules for movement from the world when it starts.
    let rules = |resource: Value, interpretation: &str| json!({ "resource": resource, "interpretation": interpretation, "enforcement": "none" });
    let set = rules(json!("movement"), "spaces");
    let set = update(10, "/engine/movement", rules(Value::Null, "per_cell"), set);
    call(&h, &key, "intent", json!({ "ops": [set] })).await;

    let path = json!([[50.0, 50.0], [150.0, 50.0], [250.0, 50.0]]);
    let moves = json!([{ "token_id": test_doc_id(4), "path": path }]);
    let walk = json!({ "scene": test_doc_id(SCENE), "moves": moves });
    let mut checked = walk.clone();
    checked["dry_run"] = json!(true);
    let checked = assert_untouched(&h, &key, call(&h, &key, "move_request", checked)).await;
    let report = &checked["dry_run"];
    // The new place, and what the walk costs the fighter.
    assert_eq!(report["would_change"].as_array().unwrap().len(), 2);
    for (region, tells) in [(20, true), (21, true), (2, false)] {
        let line = format!("chat_notice of region {} on", test_doc_id(region));
        assert_eq!(says(report, "follow_on", &line), tells, "{report}");
    }
    assert!(says(report, "follow_on", "that the token carries"));

    let (_, made) = tried(&h, &key, "move_request", walk).await;
    assert_eq!(checked["reply"]["type"], "move_stream");
    for field in ["stop", "cost", "truncated"] {
        assert_eq!(checked["reply"][field], made["reply"][field], "{field}");
    }
    assert_eq!(made["reply"]["stop"], json!([250.0, 50.0]));
    let made = made["commands"].to_string();
    assert!(made.contains("The door shuts") && made.contains("The floor creaks"));
}

/// A GM's tab, a token that stands in a portal and the answer to its offer: the second destination,
/// which plays an effect at both ends.
#[tokio::test(flavor = "multi_thread")]
async fn a_portal_choice_leaves_the_offer_open() {
    let (h, key) = world().await;
    let mut portal = region(&h, 2, [0.0, 0.0, 100.0, 100.0], "enter", "");
    portal["engine"]["triggers"][0]["effect"] = json!({
        "type": "portal_choice", "prompt": "Where to?",
        "options": [
            { "label": "Back room", "target": { "x": 450.0, "y": 450.0 } },
            { "label": "Attic", "target": { "x": 550.0, "y": 450.0, "vfx": test_doc_id(9) } },
        ],
    });
    create(&h, &key, vec![portal, token(&h, 3, 50.0, 50.0)]).await;

    let ask_again = json!({ "token": test_doc_id(3) });
    let report = dry(&h, &key, "open_portal", &ask_again).await;
    assert_eq!(report["would_send"], json!(["portal_offer"]));
    assert_eq!(report["would_change"], Value::Null);
    let mut tab = h.connect().await;
    call(&h, &key, "open_portal", ask_again.clone()).await;
    let offer = loop {
        let frame = next_frame(&mut tab).await;
        if frame["type"] == "portal_offer" {
            break frame["offer_id"].clone();
        }
    };

    // Neither a second offer nor a choice that is only checked takes the place of the first offer.
    dry(&h, &key, "open_portal", &ask_again).await;
    let choice = json!({ "offer_id": offer, "choice": 1 });
    let (report, made) = tried(&h, &key, "choose_portal", choice).await;
    assert!(says(&report, "follow_on", "close the offer"));
    assert!(says(&report, "follow_on", "regions at the new place"));
    assert_eq!(report["would_send"], json!(["vfx", "vfx"]));
    assert!(made["commands"].to_string().contains("550.0"), "{made}");
}

#[tokio::test(flavor = "multi_thread")]
async fn doors_effects_and_sound() {
    let modules = tempfile::tempdir().unwrap();
    let offers = json!({
        "id": "spells", "version": "1.0.0",
        "engines": { "shadowcat": format!("^{}", env!("CARGO_PKG_VERSION")) },
        "placements": [{ "id": "web", "who": "gm", "shapes": ["circle"], "maxExtent": 500 }],
    });
    std::fs::create_dir(modules.path().join("spells")).unwrap();
    let manifest = modules.path().join("spells").join("module.json");
    std::fs::write(manifest, offers.to_string()).unwrap();
    let folder = modules.path().to_string_lossy().into_owned();
    let h = common::spawn_with(|config| config.modules_dir = Some(folder)).await;
    let key = key_of(&h, &h.cookie).await;
    let enabled = format!("http://{}/api/worlds/{}/enabled-modules", h.addr, h.world);
    let enabled = h.client.put(enabled);
    let enabled = enabled.json(&json!([{ "id": "spells", "validators_enabled": false }]));
    assert_eq!(enabled.send().await.unwrap().status(), 204);

    let mut door = child(&h, 2, "wall", SCENE);
    door["engine"]["door"] = json!("closed");
    let track = json!({ "asset": test_doc_id(9), "gain": 1.0, "loop": false, "synced": false });
    let list = json!({ "tracks": [track], "mode": "sequential", "channel": "music" });
    let list = with_engine(&h, 3, "playlist", list);
    create(&h, &key, vec![doc(&h, SCENE, "scene"), door, list]).await;

    let circle = json!({ "kind": "circle", "points": [500.0, 500.0, 100.0] });
    let scene = test_doc_id(SCENE);
    for (name, input) in [
        (
            "toggle_door",
            json!({ "scene_id": scene, "wall_id": test_doc_id(2), "to": "open" }),
        ),
        (
            "place_effect",
            json!({ "module": "spells", "placement": "web", "scene_id": scene, "shape": circle }),
        ),
        (
            "audio_transport",
            json!({ "op": { "type": "play", "playlist": test_doc_id(3) } }),
        ),
        ("audio_transport", json!({ "op": { "type": "stop_all" } })),
    ] {
        tried(&h, &key, name, input).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_folder_delete_keeps_its_files() {
    let (h, key) = world().await;
    let folder = |id: u128| with_engine(&h, id, "asset_folder", json!({ "sort": 0 }));
    let mut inner = folder(3);
    inner["parent_id"] = json!(test_doc_id(2));
    create(&h, &key, vec![folder(2), inner]).await;
    for (name, folder) in [("a.png", 2), ("b.png", 3)] {
        let picture = h.upload(name, "image/png", PNG_1X1.to_vec()).await;
        let picture: Value = picture.json().await.unwrap();
        let id = picture["id"].as_str().unwrap();
        let place = h.client.patch(format!("http://{}/api/assets/{id}", h.addr));
        let place = place.json(&json!({ "folder_id": test_doc_id(folder) }));
        assert!(place.send().await.unwrap().status().is_success());
    }
    let kept = || {
        let files = std::fs::read_dir(h.assets_dir.join(h.world.to_string())).unwrap();
        let mut names: Vec<_> = files.map(|file| file.unwrap().file_name()).collect();
        names.sort();
        names
    };
    let before = kept();
    assert!(before.len() >= 2, "{before:?}");

    let input = json!({ "id": test_doc_id(2), "assets": "delete" });
    let report = dry(&h, &key, "asset_folder_delete", &input).await;
    assert_eq!(report["follow_on"], json!(["delete 2 files"]));
    assert_eq!(kept(), before);
    tried(&h, &key, "asset_folder_delete", input).await;
    assert!(kept().is_empty(), "{:?}", kept());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_restore_of_documents_and_of_the_world() {
    let (h, key) = world().await;
    create(&h, &key, vec![doc(&h, 2, "item")]).await;
    let scope = json!({ "scope": { "kind": "world" } });
    let made = call(&h, &key, "backup_create", scope).await;
    let item = made["data"]["row"]["id"].clone();
    let rename = |old: Value, new: &str| update(2, "/name", old, json!(new));

    call(
        &h,
        &key,
        "intent",
        json!({ "ops": [rename(Value::Null, "Bent")] }),
    )
    .await;
    let named = json!({ "item": item, "documents": [test_doc_id(2)] });
    tried(&h, &key, "backup_restore", named).await;

    call(
        &h,
        &key,
        "intent",
        json!({ "ops": [rename(Value::Null, "Bent")] }),
    )
    .await;
    create(&h, &key, vec![doc(&h, 3, "item")]).await;
    let whole = json!({ "item": item });
    let (report, _) = tried(&h, &key, "backup_restore", whole).await;
    let ops = report["would_change"].to_string();
    assert!(ops.contains("\"delete\""), "{ops}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_restore_of_the_settings() {
    let (h, key) = world().await;
    let ghost = json!([{ "id": "ghost", "validators_enabled": false }]);
    let ghost: Vec<WorldModuleEntry> = serde_json::from_value(ghost).unwrap();
    let saved = h.repo.set_world_enabled_modules(h.world, &ghost);
    saved.await.unwrap();
    let scope = json!({ "scope": { "kind": "settings" } });
    let made = call(&h, &key, "backup_create", scope).await;
    let item = made["data"]["row"]["id"].clone();
    let none = h.repo.set_world_enabled_modules(h.world, &[]);
    none.await.unwrap();
    let later = json!([{ "path_prefix": "/system/later", "caps": [] }]);
    let later: Vec<CapabilityRequirement> = serde_json::from_value(later).unwrap();
    let saved = h.repo.set_world_cap_requirements(h.world, &later);
    saved.await.unwrap();
    configure(&h, &key, "dice-settings", "mode", json!("success_count")).await;

    let input = json!({ "item": item });
    let (report, _) = tried(&h, &key, "backup_restore", input).await;
    let notes = report["notes"].to_string();
    assert!(notes.contains("left out: module 'ghost'"), "{notes}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_step_through_the_history() {
    let (h, key) = world().await;
    create(&h, &key, vec![doc(&h, 2, "item")]).await;
    tried(&h, &key, "change_undo", json!({})).await;
    tried(&h, &key, "change_redo", json!({})).await;
}

/// A command that is offered with a dry run and is not tried in this file fails here.
#[test]
fn every_changing_command_was_tried() {
    let this_file = include_str!("dry_run.rs");
    let with_dry_run = entries().filter(|entry| entry.dry_run == DryRun::Supported);
    let untried: Vec<&str> = with_dry_run
        .map(|entry| entry.name)
        .filter(|name| !this_file.contains(&format!("\"{name}\"")))
        .collect();
    assert_eq!(untried, [""; 0]);
}
