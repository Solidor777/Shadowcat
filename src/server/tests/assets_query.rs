//! The asset query endpoint over the live HTTP surface.
//!
//! The tests cover folder scope (root / direct / recursive), all-of tags, kind, the
//! trigger-maintained `assets_fts` full-text `q` filter, size-capped regex, sorting, keyset
//! pagination followed to the end — and the bare listing contract (no parameters ⇒ a plain array).

use common::{spawn, Harness};
use shadowcat::data::asset::{Asset, AssetMeta};
use shadowcat_test_support as common;
use uuid::Uuid;

/// Creates an `asset_folder` document named `name` under `parent`.
async fn create_folder(h: &Harness, name: &str, parent: Option<Uuid>) -> Uuid {
    let id = Uuid::new_v4();
    let res = h
        .client
        .post(format!(
            "http://{}/api/worlds/{}/documents",
            h.addr, h.world
        ))
        .json(&serde_json::json!({
            "id": id,
            "scope": { "kind": "world", "world_id": h.world },
            "doc_type": "asset_folder",
            "schema_version": 1,
            "name": name,
            "parent_id": parent,
            "engine": { "sort": 0 },
            "system": {},
            "permissions": { "default": "observer", "users": {}, "property_overrides": {} },
            "created_at": 0,
            "updated_at": 0,
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 200, "folder create: {:?}", res.text().await);
    id
}

/// One seeded asset row (no bytes on disk — the query never reads them).
struct Seed<'a> {
    name: &'a str,
    content_type: &'a str,
    size: i64,
    modified_at: i64,
    folder: Option<Uuid>,
    explicit: &'a [&'a str],
    derived: &'a [&'a str],
}

async fn seed(h: &Harness, s: Seed<'_>) -> Uuid {
    let id = Uuid::new_v4();
    h.repo
        .insert_asset(&Asset {
            id,
            world_id: h.world,
            storage_key: format!("{}/{}", h.world, id),
            original_name: s.name.into(),
            content_type: s.content_type.into(),
            byte_size: s.size,
            created_by: Some(h.user),
            modified_at: s.modified_at,
            version: 1,
            folder_id: s.folder,
            tags: vec![],
            derived_tags: vec![],
            meta: AssetMeta::unprocessed(s.content_type, s.size),
        })
        .await
        .unwrap();
    let explicit: Vec<String> = s.explicit.iter().map(|t| t.to_string()).collect();
    let derived: Vec<String> = s.derived.iter().map(|t| t.to_string()).collect();
    h.repo
        .set_asset_tags(id, &explicit, &derived)
        .await
        .unwrap();
    id
}

async fn page(h: &Harness, query: &str) -> serde_json::Value {
    let res = h
        .client
        .get(format!(
            "http://{}/api/worlds/{}/assets?{}",
            h.addr, h.world, query
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 200, "{query}: {:?}", res.text().await);
    res.json().await.unwrap()
}

fn names(page: &serde_json::Value) -> Vec<String> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["original_name"].as_str().unwrap().to_string())
        .collect()
}

/// Five assets: two at root, two in folder A, one in A/B.
struct Seeded {
    a: Uuid,
    b: Uuid,
}

async fn seed_world(h: &Harness) -> Seeded {
    let a = create_folder(h, "A", None).await;
    let b = create_folder(h, "B", Some(a)).await;
    seed(
        h,
        Seed {
            name: "Map of Crypt.png",
            content_type: "image/webp",
            size: 10,
            modified_at: 1,
            folder: None,
            explicit: &["hero"],
            derived: &["image", "webp"],
        },
    )
    .await;
    seed(
        h,
        Seed {
            name: "notes.pdf",
            content_type: "application/pdf",
            size: 40,
            modified_at: 2,
            folder: None,
            explicit: &["hero"],
            derived: &["other"],
        },
    )
    .await;
    seed(
        h,
        Seed {
            name: "crypt",
            content_type: "image/webp",
            size: 30,
            modified_at: 3,
            folder: Some(a),
            explicit: &[],
            derived: &["image", "webp", "A"],
        },
    )
    .await;
    seed(
        h,
        Seed {
            name: "big map.jpg",
            content_type: "image/jpeg",
            size: 50,
            modified_at: 4,
            folder: Some(a),
            explicit: &[],
            derived: &["image", "jpeg", "A"],
        },
    )
    .await;
    seed(
        h,
        Seed {
            name: "goblin.png",
            content_type: "image/png",
            size: 20,
            modified_at: 5,
            folder: Some(b),
            explicit: &["hero"],
            derived: &["image", "png", "A", "B"],
        },
    )
    .await;
    Seeded { a, b }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn bare_listing_is_still_a_plain_array() {
    let h = spawn().await;
    seed_world(&h).await;
    let res = h
        .client
        .get(format!("http://{}/api/worlds/{}/assets", h.addr, h.world))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
    let body: serde_json::Value = res.json().await.unwrap();
    let arr = body
        .as_array()
        .expect("bare listing is an array, not a page");
    assert_eq!(arr.len(), 5);
    assert!(arr.iter().all(|a| a["derived_tags"].is_array()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn folder_tag_kind_and_query_filters() {
    let h = spawn().await;
    let s = seed_world(&h).await;

    assert_eq!(
        names(&page(&h, "folder=root").await),
        vec!["Map of Crypt.png", "notes.pdf"]
    );
    assert_eq!(
        names(&page(&h, &format!("folder={}", s.a)).await),
        vec!["crypt", "big map.jpg"]
    );
    assert_eq!(
        names(&page(&h, &format!("folder={}&recursive=true", s.a)).await),
        vec!["crypt", "big map.jpg", "goblin.png"]
    );
    assert_eq!(
        names(&page(&h, &format!("folder={}", s.b)).await),
        vec!["goblin.png"]
    );
    // All-of tags: explicit + derived mixed.
    assert_eq!(
        names(&page(&h, "tags=hero,image").await),
        vec!["Map of Crypt.png", "goblin.png"]
    );
    assert_eq!(names(&page(&h, "kind=other").await), vec!["notes.pdf"]);
    assert_eq!(
        names(&page(&h, "kind=image&folder=root").await),
        vec!["Map of Crypt.png"]
    );
    // Full-text query over name (and tags — see the dedicated test below);
    // case-insensitive, tokenized (word match, not a substring).
    assert_eq!(
        names(&page(&h, "q=MAP").await),
        vec!["Map of Crypt.png", "big map.jpg"]
    );
    // Punctuation-only reduces to no terms, mirroring `Repository::search`.
    assert!(names(&page(&h, "q=%25").await).is_empty());
    // Regex, over the SQL-narrowed rows.
    assert_eq!(
        names(&page(&h, "name_regex=%5Ecr.pt%24").await),
        vec!["crypt"]
    );
    assert_eq!(
        names(&page(&h, "name_regex=(%3Fi)crypt&kind=image").await),
        vec!["Map of Crypt.png", "crypt"]
    );
    // A malformed regex is a 400, never a 500.
    let res = h
        .client
        .get(format!(
            "http://{}/api/worlds/{}/assets?name_regex=(",
            h.addr, h.world
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 400);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn query_matches_an_explicit_and_a_derived_tag_not_just_the_name() {
    let h = spawn().await;
    seed_world(&h).await;

    // "hero" is an explicit tag on three assets sharing no name word.
    assert_eq!(
        names(&page(&h, "q=hero").await),
        vec!["Map of Crypt.png", "notes.pdf", "goblin.png"]
    );
    // "webp" is a derived tag, never present in either matching asset's name.
    assert_eq!(
        names(&page(&h, "q=webp").await),
        vec!["Map of Crypt.png", "crypt"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sort_and_keyset_pagination_walk_to_the_end() {
    let h = spawn().await;
    seed_world(&h).await;

    let mut seen = Vec::new();
    let mut query = "sort=size&limit=2".to_string();
    let mut pages = 0;
    loop {
        let p = page(&h, &query).await;
        let items = names(&p);
        assert!(items.len() <= 2);
        seen.extend(items);
        pages += 1;
        match p["next_cursor"].as_str() {
            Some(c) => query = format!("sort=size&limit=2&cursor={c}"),
            None => break,
        }
    }
    assert_eq!(pages, 3);
    assert_eq!(
        seen,
        vec![
            "Map of Crypt.png",
            "goblin.png",
            "crypt",
            "notes.pdf",
            "big map.jpg"
        ]
    );

    // Name sort is case-insensitive; a regex page still carries a cursor
    // at the last row tested, so nothing is skipped when it is followed.
    assert_eq!(
        names(&page(&h, "sort=name").await),
        vec![
            "big map.jpg",
            "crypt",
            "goblin.png",
            "Map of Crypt.png",
            "notes.pdf"
        ]
    );
    let first = page(&h, "sort=name&limit=1&name_regex=p").await;
    assert_eq!(names(&first), vec!["big map.jpg"]);
    let cursor = first["next_cursor"].as_str().unwrap().to_string();
    let second = page(
        &h,
        &format!("sort=name&limit=1&name_regex=p&cursor={cursor}"),
    )
    .await;
    assert_eq!(names(&second), vec!["crypt"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn query_is_membership_gated() {
    let h = spawn().await;
    seed_world(&h).await;
    let other = h.repo.create_world("elsewhere", 0).await.unwrap();
    let res = h
        .client
        .get(format!(
            "http://{}/api/worlds/{}/assets?folder=root",
            h.addr, other.id
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 403);
}

/// Seeds one image per `(name, modified_at)` pair, oldest first.
async fn seed_named(h: &Harness, names: &[&str]) {
    for (i, name) in names.iter().enumerate() {
        seed(
            h,
            Seed {
                name,
                content_type: "image/webp",
                size: 1,
                modified_at: i as i64 + 1,
                folder: None,
                explicit: &[],
                derived: &[],
            },
        )
        .await;
    }
}

/// Follows `next_cursor` from the first page of `query` to the end, returning every visited
/// item name in visit order.
async fn walk_cursor_chain(h: &Harness, query: &str) -> Vec<String> {
    let mut visited = Vec::new();
    let mut next = query.to_string();
    for _ in 0..20 {
        let p = page(h, &next).await;
        visited.extend(names(&p));
        match p["next_cursor"].as_str() {
            Some(c) => next = format!("{query}&cursor={c}"),
            None => return visited,
        }
    }
    panic!("cursor chain did not end: {visited:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn regex_page_filling_mid_sql_page_resumes_at_the_next_untested_row() {
    let h = spawn().await;
    // A page of three fills after hit-5 while hit-6 is still untested and an SQL row follows.
    seed_named(
        &h,
        &[
            "hit-1", "miss-2", "miss-3", "hit-4", "hit-5", "hit-6", "miss-7", "hit-8",
        ],
    )
    .await;
    let visited = walk_cursor_chain(&h, "limit=3&name_regex=hit").await;
    assert_eq!(visited, vec!["hit-1", "hit-4", "hit-5", "hit-6", "hit-8"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn regex_page_filling_on_the_last_sql_page_still_returns_a_cursor() {
    let h = spawn().await;
    // The final SQL page has no extra row, yet its last match is untested when the page fills.
    seed_named(
        &h,
        &["hit-1", "miss-2", "miss-3", "hit-4", "hit-5", "hit-6"],
    )
    .await;
    let visited = walk_cursor_chain(&h, "limit=3&name_regex=hit").await;
    assert_eq!(visited, vec!["hit-1", "hit-4", "hit-5", "hit-6"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn name_sort_cursor_chain_visits_every_non_ascii_uppercase_name_once() {
    let h = spawn().await;
    seed_named(&h, &["Éclair", "Élan", "Zed", "Álamo", "apple"]).await;
    let mut visited = walk_cursor_chain(&h, "sort=name&limit=1").await;
    visited.sort();
    let mut want = vec!["Éclair", "Élan", "Zed", "Álamo", "apple"];
    want.sort();
    assert_eq!(visited, want);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn regex_page_that_exactly_fills_with_no_row_after_it_has_no_cursor() {
    let h = spawn().await;
    seed_named(&h, &["hit-1", "hit-2", "hit-3"]).await;
    let p = page(&h, "limit=3&name_regex=hit").await;
    assert_eq!(names(&p), vec!["hit-1", "hit-2", "hit-3"]);
    assert!(
        p["next_cursor"].is_null(),
        "no row follows, so no cursor: {p}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn regex_page_that_fills_with_a_non_matching_row_after_it_ends_on_an_empty_page() {
    let h = spawn().await;
    seed_named(&h, &["hit-1", "hit-2", "hit-3", "miss-4"]).await;
    let first = page(&h, "limit=3&name_regex=hit").await;
    assert_eq!(names(&first), vec!["hit-1", "hit-2", "hit-3"]);
    let cursor = first["next_cursor"]
        .as_str()
        .expect("a row follows")
        .to_string();
    let second = page(&h, &format!("limit=3&name_regex=hit&cursor={cursor}")).await;
    assert!(names(&second).is_empty());
    assert!(second["next_cursor"].is_null(), "{second}");
}

/// The id of the asset named `name` in `h`'s world, via the bare listing.
async fn id_of(h: &Harness, name: &str) -> Uuid {
    let all: serde_json::Value = h
        .client
        .get(format!("http://{}/api/worlds/{}/assets", h.addr, h.world))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let found = all
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["original_name"] == name)
        .unwrap_or_else(|| panic!("no asset named {name}"));
    found["id"].as_str().unwrap().parse().unwrap()
}

/// GETs the query and returns the status alone.
async fn status_of(h: &Harness, world: Uuid, query: &str) -> u16 {
    h.client
        .get(format!(
            "http://{}/api/worlds/{}/assets?{}",
            h.addr, world, query
        ))
        .send()
        .await
        .unwrap()
        .status()
        .as_u16()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ids_filter_returns_only_the_named_assets_and_combines_with_other_filters() {
    let h = spawn().await;
    seed_world(&h).await;
    let crypt = id_of(&h, "crypt").await;
    let notes = id_of(&h, "notes.pdf").await;
    let goblin = id_of(&h, "goblin.png").await;

    assert_eq!(
        names(&page(&h, &format!("ids={crypt},{notes}")).await),
        vec!["notes.pdf", "crypt"],
        "default order is creation time"
    );
    // AND-combined with the other filters: notes.pdf is not an image.
    assert_eq!(
        names(
            &page(
                &h,
                &format!("ids={crypt},{notes},{goblin}&kind=image&sort=name")
            )
            .await
        ),
        vec!["crypt", "goblin.png"]
    );
    // An id naming no asset matches nothing; present-but-empty is an empty set, never the library.
    assert!(names(&page(&h, &format!("ids={}", Uuid::new_v4())).await).is_empty());
    assert!(names(&page(&h, "ids=").await).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ids_filter_never_reaches_another_worlds_asset() {
    let h = spawn().await;
    seed_world(&h).await;
    let other = h.repo.create_world("elsewhere", 0).await.unwrap();
    let foreign = Uuid::new_v4();
    h.repo
        .insert_asset(&Asset {
            id: foreign,
            world_id: other.id,
            storage_key: format!("{}/{}", other.id, foreign),
            original_name: "foreign.png".into(),
            content_type: "image/webp".into(),
            byte_size: 1,
            created_by: Some(h.user),
            modified_at: 1,
            version: 1,
            folder_id: None,
            tags: vec![],
            derived_tags: vec![],
            meta: AssetMeta::unprocessed("image/webp", 1),
        })
        .await
        .unwrap();
    let own = id_of(&h, "crypt").await;

    // Naming a foreign id through the caller's own world yields nothing of it.
    assert_eq!(
        names(&page(&h, &format!("ids={foreign},{own}")).await),
        vec!["crypt"]
    );
    // And the membership gate still refuses a world the caller is not in.
    assert_eq!(
        status_of(&h, other.id, &format!("ids={foreign}")).await,
        403
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ids_filter_is_capped_and_validated() {
    let h = spawn().await;
    seed_world(&h).await;
    let cap = shadowcat::http::assets::query::MAX_IDS;
    let at_cap = vec![Uuid::new_v4().to_string(); cap].join(",");
    assert_eq!(status_of(&h, h.world, &format!("ids={at_cap}")).await, 200);
    let over = vec![Uuid::new_v4().to_string(); cap + 1].join(",");
    assert_eq!(status_of(&h, h.world, &format!("ids={over}")).await, 400);
    assert_eq!(status_of(&h, h.world, "ids=not-a-uuid").await, 400);
}

/// The `id` of every item on `page`, in listed order.
fn ids(page: &serde_json::Value) -> Vec<String> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["id"].as_str().unwrap().to_string())
        .collect()
}

/// Seeds one pass-through asset named `name` stamped `modified_at`.
async fn seed_dated(h: &Harness, name: &str, modified_at: i64) -> Uuid {
    seed(
        h,
        Seed {
            name,
            content_type: "image/webp",
            size: 1,
            modified_at,
            folder: None,
            explicit: &[],
            derived: &[],
        },
    )
    .await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn modified_ascending_and_descending_follow_the_stored_date() {
    let h = spawn().await;
    for (name, date) in [("c", 30), ("a", 10), ("e", 50), ("b", 20), ("d", 40)] {
        seed_dated(&h, name, date).await;
    }
    let asc = page(&h, "sort=modified&dir=asc&limit=10").await;
    assert_eq!(names(&asc), vec!["a", "b", "c", "d", "e"]);
    let dates: Vec<i64> = asc["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["modified_at"].as_i64().unwrap())
        .collect();
    assert_eq!(dates, vec![10, 20, 30, 40, 50]);
    let desc = page(&h, "sort=modified&dir=desc&limit=10").await;
    assert_eq!(names(&desc), vec!["e", "d", "c", "b", "a"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn descending_modified_pages_neither_skip_nor_repeat() {
    let h = spawn().await;
    // Equal dates must be ordered by id in the same direction as the date.
    for (name, date) in [("a", 7), ("b", 7), ("c", 7), ("d", 9), ("e", 9)] {
        seed_dated(&h, name, date).await;
    }
    let single = page(&h, "sort=modified&dir=desc&limit=50").await;
    let single_ids = ids(&single);
    assert_eq!(single_ids.len(), 5);
    let rows: Vec<(i64, String)> = single["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| {
            (
                a["modified_at"].as_i64().unwrap(),
                a["id"].as_str().unwrap().to_string(),
            )
        })
        .collect();
    assert!(
        rows.windows(2).all(|w| w[0] >= w[1]),
        "date then id, both descending: {rows:?}"
    );

    let mut chain = Vec::new();
    let mut query = "sort=modified&dir=desc&limit=2".to_string();
    for _ in 0..10 {
        let p = page(&h, &query).await;
        chain.extend(ids(&p));
        match p["next_cursor"].as_str() {
            Some(c) => query = format!("sort=modified&dir=desc&limit=2&cursor={c}"),
            None => break,
        }
    }
    assert_eq!(chain, single_ids);
}
