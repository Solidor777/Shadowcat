//! Asset modified date, sort direction and keyset paging in both directions over the live HTTP
//! surface.
//!
//! The tests cover the `sort=modified|name|size` values, the `dir=asc|desc` parameter, descending
//! cursor chains that neither skip nor repeat a row, and the `modified_at` field on the listing and
//! on single-shot and chunked upload responses.

use common::{spawn, Harness};
use shadowcat_test_support as common;
use std::time::{SystemTime, UNIX_EPOCH};

/// Milliseconds since the Unix epoch, the unit the server stamps an asset's date in.
fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

/// A JSON array of exactly `size` bytes, at least 2.
fn json(size: usize) -> Vec<u8> {
    let mut bytes = vec![b' '; size];
    bytes[0] = b'[';
    bytes[size - 1] = b']';
    bytes
}

/// Uploads `size` bytes as `name` (a pass-through type, so the stored size is `size`) and
/// returns the new asset's id.
async fn upload_sized(h: &Harness, name: &str, size: usize) -> String {
    let res = h.upload(name, "application/octet-stream", json(size)).await;
    assert_eq!(res.status(), 200, "upload {name}");
    let asset: serde_json::Value = res.json().await.unwrap();
    asset["id"].as_str().unwrap().to_string()
}

/// GETs the asset query and returns the status and the response text.
async fn raw(h: &Harness, query: &str) -> (u16, String) {
    let res = h
        .client
        .get(format!(
            "http://{}/api/worlds/{}/assets?{}",
            h.addr, h.world, query
        ))
        .send()
        .await
        .unwrap();
    (res.status().as_u16(), res.text().await.unwrap())
}

/// GETs one page of the asset query, asserting a 200.
async fn page(h: &Harness, query: &str) -> serde_json::Value {
    let (status, body) = raw(h, query).await;
    assert_eq!(status, 200, "{query}: {body}");
    serde_json::from_str(&body).unwrap()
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

/// The `original_name` of every item on `page`, in listed order.
fn names(page: &serde_json::Value) -> Vec<String> {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["original_name"].as_str().unwrap().to_string())
        .collect()
}

/// Follows `next_cursor` from the first page of `query` (two rows per page) to the end and
/// returns every visited id in visit order.
async fn walk_ids(h: &Harness, query: &str) -> Vec<String> {
    let mut visited = Vec::new();
    let mut next = format!("{query}&limit=2");
    for _ in 0..20 {
        let p = page(h, &next).await;
        visited.extend(ids(&p));
        match p["next_cursor"].as_str() {
            Some(c) => next = format!("{query}&limit=2&cursor={c}"),
            None => return visited,
        }
    }
    panic!("cursor chain did not end: {visited:?}");
}

/// Asserts that the two-row cursor chain of `query` visits exactly the ids of its one-page
/// listing, in the same order, with no id twice and none missing.
async fn assert_chain_matches_single_page(h: &Harness, query: &str) {
    let single = ids(&page(h, &format!("{query}&limit=50")).await);
    let chain = walk_ids(h, query).await;
    let mut unique = chain.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(
        unique.len(),
        chain.len(),
        "{query}: a row repeated: {chain:?}"
    );
    assert_eq!(chain, single, "{query}: the chain differs from one page");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sort_modified_is_accepted_and_created_is_refused() {
    let h = spawn().await;
    let (modified, body) = raw(&h, "sort=modified&limit=5").await;
    assert_eq!(modified, 200, "{body}");
    let (created, _) = raw(&h, "sort=created&limit=5").await;
    assert_eq!(created, 400);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn unknown_direction_is_refused() {
    let h = spawn().await;
    let (status, body) = raw(&h, "dir=sideways&limit=5").await;
    assert_eq!(status, 400, "{body}");
    assert!(body.contains("unknown direction"), "{body}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn name_descending_lists_z_to_a() {
    let h = spawn().await;
    for (name, size) in [("b.bin", 2), ("c.bin", 3), ("a.bin", 4)] {
        upload_sized(&h, name, size).await;
    }
    assert_eq!(
        names(&page(&h, "sort=name&dir=asc&limit=10").await),
        vec!["a.bin", "b.bin", "c.bin"]
    );
    assert_eq!(
        names(&page(&h, "sort=name&dir=desc&limit=10").await),
        vec!["c.bin", "b.bin", "a.bin"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn size_descending_lists_largest_first() {
    let h = spawn().await;
    // Two assets share a size so the id tie-break is exercised.
    for (name, size) in [("x.bin", 5), ("y.bin", 5), ("z.bin", 2), ("w.bin", 9)] {
        upload_sized(&h, name, size).await;
    }
    let asc = ids(&page(&h, "sort=size&dir=asc&limit=10").await);
    let desc_page = page(&h, "sort=size&dir=desc&limit=10").await;
    let desc = ids(&desc_page);
    let mut reversed = asc.clone();
    reversed.reverse();
    assert_eq!(desc, reversed, "dir=desc reverses dir=asc");
    assert_eq!(names(&desc_page)[0], "w.bin");
    assert_eq!(names(&desc_page)[3], "z.bin");
    // The two equal-size rows sit in the middle, ordered by id descending.
    assert!(
        desc[1] > desc[2],
        "ties are ordered by id descending: {desc:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn descending_pages_neither_skip_nor_repeat() {
    let h = spawn().await;
    for (name, size) in [
        ("e.bin", 3),
        ("b.bin", 3),
        ("d.bin", 3),
        ("a.bin", 7),
        ("c.bin", 9),
    ] {
        upload_sized(&h, name, size).await;
    }
    assert_chain_matches_single_page(&h, "sort=name&dir=desc").await;
    assert_eq!(
        names(&page(&h, "sort=name&dir=desc&limit=50").await),
        vec!["e.bin", "d.bin", "c.bin", "b.bin", "a.bin"]
    );
    assert_chain_matches_single_page(&h, "sort=size&dir=asc").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_listing_reports_modified_at_and_no_created_at() {
    let h = spawn().await;
    let before = now_ms();
    upload_sized(&h, "listed.bin", 4).await;
    let first = page(&h, "limit=5").await["items"][0].clone();
    assert!(first.get("modified_at").is_some(), "{first}");
    assert!(first.get("created_at").is_none(), "{first}");
    let modified = first["modified_at"].as_i64().unwrap();
    assert!(modified >= before && modified <= now_ms(), "{modified}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_single_shot_upload_response_carries_modified_at() {
    let h = spawn().await;
    let before = now_ms();
    let res = h
        .upload("one.bin", "application/octet-stream", json(4))
        .await;
    let after = now_ms();
    assert_eq!(res.status(), 200);
    let asset: serde_json::Value = res.json().await.unwrap();
    let modified = asset["modified_at"].as_i64().expect("modified_at");
    assert!(modified >= before && modified <= after, "{modified}");
    assert!(asset.get("created_at").is_none(), "{asset}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_completed_chunked_upload_response_carries_modified_at() {
    let h = spawn().await;
    let res = h
        .client
        .post(format!(
            "http://{}/api/worlds/{}/assets/uploads",
            h.addr, h.world
        ))
        .json(&serde_json::json!({
            "name": "chunked.bin",
            "content_type": "application/octet-stream",
            "byte_size": 4,
            "folder_id": null,
            "tags": [],
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 201);
    let body: serde_json::Value = res.json().await.unwrap();
    let id = body["upload_id"].as_str().unwrap().to_string();
    let put = h
        .client
        .put(format!("http://{}/api/assets/uploads/{}/0", h.addr, id))
        .body(json(4))
        .send()
        .await
        .unwrap();
    assert_eq!(put.status(), 204);
    let before = now_ms();
    let done = h
        .client
        .post(format!(
            "http://{}/api/assets/uploads/{}/complete",
            h.addr, id
        ))
        .send()
        .await
        .unwrap();
    let after = now_ms();
    assert_eq!(done.status(), 200);
    let asset: serde_json::Value = done.json().await.unwrap();
    let modified = asset["modified_at"].as_i64().expect("modified_at");
    assert!(modified >= before && modified <= after, "{modified}");
    assert!(asset.get("created_at").is_none(), "{asset}");
}
