use super::*;

#[test]
fn compile_regex_rejects_oversize_and_invalid_patterns() {
    assert!(compile_regex("^cr.pt$").is_ok());
    let long = "a".repeat(MAX_REGEX_BYTES + 1);
    assert!(matches!(compile_regex(&long), Err(AppError::BadRequest(_))));
    assert!(matches!(compile_regex("("), Err(AppError::BadRequest(_))));
    // A pattern whose compiled program would blow the size cap is refused,
    // not compiled.
    assert!(matches!(
        compile_regex("(a{1000}){1000}"),
        Err(AppError::BadRequest(_))
    ));
}

#[test]
fn cursor_round_trips_and_rejects_garbage() {
    let c = AssetCursor {
        sort_key: "map of crypt.png".into(),
        id: crate::test_ids::test_uuid(7),
    };
    let text = encode_cursor(&c);
    assert!(!text.contains(CURSOR_SEP));
    assert_eq!(decode_cursor(&text).unwrap(), c);
    // A sort key containing the separator still round-trips: the id is
    // split off from the RIGHT.
    let tricky = AssetCursor {
        sort_key: format!("a{CURSOR_SEP}b"),
        id: crate::test_ids::test_uuid(8),
    };
    assert_eq!(decode_cursor(&encode_cursor(&tricky)).unwrap(), tricky);
    assert!(matches!(decode_cursor("!!"), Err(AppError::BadRequest(_))));
    assert!(matches!(
        decode_cursor(&base64::engine::general_purpose::URL_SAFE_NO_PAD.encode("no-sep")),
        Err(AppError::BadRequest(_))
    ));
}

#[test]
fn parse_validates_every_parameter() {
    let bare = AssetQuery::default();
    assert!(bare.is_bare());
    let q = AssetQuery {
        folder: Some("root".into()),
        tags: Some(" hero, ,image".into()),
        kind: Some("other".into()),
        sort: Some("size".into()),
        limit: Some(2),
        q: Some("".into()),
        ..AssetQuery::default()
    };
    assert!(!q.is_bare());
    let p = parse(q).unwrap();
    assert_eq!(p.filter.folder, Some(FolderFilter::Root));
    assert_eq!(p.filter.tags, vec!["hero".to_string(), "image".to_string()]);
    assert_eq!(p.filter.kind, Some(AssetKind::Other));
    assert_eq!(p.filter.query, None, "empty query is no filter");
    assert_eq!(p.sort, AssetSort::Size);
    assert_eq!(p.limit, 2);

    let audio = parse(AssetQuery {
        kind: Some("audio".into()),
        ..AssetQuery::default()
    })
    .unwrap();
    assert_eq!(audio.filter.kind, Some(AssetKind::Audio));

    for (name, want) in [("pdf", AssetKind::Pdf), ("video", AssetKind::Video)] {
        let parsed = parse(AssetQuery {
            kind: Some(name.into()),
            ..AssetQuery::default()
        })
        .unwrap();
        assert_eq!(parsed.filter.kind, Some(want));
    }

    for bad in [
        AssetQuery {
            folder: Some("not-a-uuid".into()),
            ..AssetQuery::default()
        },
        AssetQuery {
            kind: Some("document".into()),
            ..AssetQuery::default()
        },
        AssetQuery {
            sort: Some("random".into()),
            ..AssetQuery::default()
        },
        AssetQuery {
            limit: Some(0),
            ..AssetQuery::default()
        },
        AssetQuery {
            limit: Some(MAX_LIMIT + 1),
            ..AssetQuery::default()
        },
        AssetQuery {
            cursor: Some("!!".into()),
            ..AssetQuery::default()
        },
    ] {
        assert!(matches!(parse(bad), Err(AppError::BadRequest(_))));
    }
}

#[test]
fn q_reaches_the_filter() {
    // `AssetQuery` has no `name` field at all (the LIKE substring parameter
    // is gone, not merely renamed) — `AssetQuery::default()` below, with
    // only `q` set, is itself the compile-time proof.
    let parsed = parse(AssetQuery {
        q: Some("dragon".into()),
        ..AssetQuery::default()
    })
    .unwrap();
    assert_eq!(parsed.filter.query.as_deref(), Some("dragon"));
}

#[test]
fn ids_parse_into_the_filter_and_are_capped() {
    let a = crate::test_ids::test_uuid(1);
    let b = crate::test_ids::test_uuid(2);
    let parsed = parse(AssetQuery {
        ids: Some(format!(" {a}, ,{b}")),
        ..AssetQuery::default()
    })
    .unwrap();
    assert_eq!(parsed.filter.ids, Some(vec![a, b]));
    assert!(!AssetQuery {
        ids: Some(String::new()),
        ..AssetQuery::default()
    }
    .is_bare());
    let empty = parse(AssetQuery {
        ids: Some(String::new()),
        ..AssetQuery::default()
    })
    .unwrap();
    assert_eq!(
        empty.filter.ids,
        Some(vec![]),
        "present but empty is an empty set"
    );

    let at_cap = vec![a.to_string(); MAX_IDS].join(",");
    assert!(parse(AssetQuery {
        ids: Some(at_cap),
        ..AssetQuery::default()
    })
    .is_ok());
    let over = vec![a.to_string(); MAX_IDS + 1].join(",");
    assert!(matches!(
        parse(AssetQuery {
            ids: Some(over),
            ..AssetQuery::default()
        }),
        Err(AppError::BadRequest(_))
    ));
    assert!(matches!(
        parse(AssetQuery {
            ids: Some("not-a-uuid".into()),
            ..AssetQuery::default()
        }),
        Err(AppError::BadRequest(_))
    ));
}
