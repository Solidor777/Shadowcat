use super::*;
use axum::http::header;
use uuid::Uuid;

#[test]
fn detects_supported_image_signatures_and_rejects_others() {
    assert_eq!(
        detect_image_type(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
        Some("image/png")
    );
    assert_eq!(
        detect_image_type(&[0xFF, 0xD8, 0xFF, 0x00]),
        Some("image/jpeg")
    );
    assert_eq!(detect_image_type(b"GIF89a..."), Some("image/gif"));
    assert_eq!(
        detect_image_type(b"RIFF\0\0\0\0WEBPxxxx"),
        Some("image/webp")
    );
    assert_eq!(detect_image_type(b"%PDF-1.7"), None);
    assert_eq!(detect_image_type(b"<svg xmlns="), Some("image/svg+xml"));
    assert_eq!(
        detect_image_type(b"\xEF\xBB\xBF  <?xml versio"),
        Some("image/svg+xml")
    );
    assert_eq!(detect_image_type(b"<html><body>"), None);
    assert_eq!(detect_image_type(b"BM\x36\x00\x00\x00"), Some("image/bmp"));
    assert_eq!(detect_image_type(b"II*\x00\x08\x00"), Some("image/tiff"));
    assert_eq!(detect_image_type(b"MM\x00*\x00\x00"), Some("image/tiff"));
    assert_eq!(detect_image_type(&[0x89]), None); // too short to decide
}

#[test]
fn rate_limiter_trips_after_per_min_then_window_slides() {
    let rl = UploadRateLimiter::new();
    let u = crate::test_ids::test_uuid(1);
    assert!(rl.check(u, 1_000, 2));
    assert!(rl.check(u, 1_500, 2));
    assert!(!rl.check(u, 1_800, 2)); // 3rd within the window → rejected
                                     // 61s later the earlier hits have aged out.
    assert!(rl.check(u, 62_001, 2));
}

#[test]
fn detects_audio_signatures_and_rejects_others() {
    assert_eq!(
        detect_audio_type(b"RIFF\0\0\0\0WAVEfmt "),
        Some("audio/wav")
    );
    assert_eq!(detect_audio_type(b"fLaC\0\0"), Some("audio/flac"));
    assert_eq!(detect_audio_type(b"ID3\x04\0"), Some("audio/mpeg"));
    assert_eq!(
        detect_audio_type(&[0xFF, 0xFB, 0x90, 0x00]),
        Some("audio/mpeg")
    );
    assert_eq!(detect_audio_type(b"OggS\0"), Some("audio/ogg"));
    assert_eq!(
        detect_audio_type(b"FORM\0\0\0\0AIFFCOMM"),
        Some("audio/aiff")
    );
    assert_eq!(detect_audio_type(b"not audio"), None);
    // A JPEG's leading 0xFF must never read as MP3 frame sync (0xD8 & 0xE0 != 0xE0).
    assert_eq!(detect_audio_type(&[0xFF, 0xD8, 0xFF, 0x00]), None);
}

#[test]
fn a_mislabeled_audio_upload_is_classified_by_its_bytes() {
    // `application/octet-stream` on a real WAV: the bytes decide — the audio sniff wins over
    // the declared label and the upload reaches the transcode arm.
    assert_eq!(
        label_content_type(
            None,
            detect_audio_type(b"RIFF\0\0\0\0WAVEfmt "),
            Some("application/octet-stream")
        ),
        "audio/wav"
    );
    // An image sniff still outranks everything; a disproved image claim stays octet-stream.
    assert_eq!(
        label_content_type(Some("image/png"), Some("audio/wav"), Some("audio/wav")),
        "image/png"
    );
    assert_eq!(
        label_content_type(None, None, Some("image/png")),
        "application/octet-stream"
    );
}

/// A live `AppState` (in-memory repo, temp assets dir) with a GM-seated world and one asset
/// whose canonical and grid-sheet sibling are on disk, for exercising `serve`'s
/// `?variant=sheet` arm directly.
struct SheetFixture {
    /// Keeps the temp assets dir alive for the fixture's lifetime.
    _dir: tempfile::TempDir,
    /// The constructed app state.
    state: AppState,
    /// The seeded asset's id.
    asset: Uuid,
    /// The seeded world's id.
    world: Uuid,
    /// The GM user's id (also the world's creator).
    gm: Uuid,
}

impl SheetFixture {
    /// Builds the state, seats a GM, creates the world, and seeds one asset row plus its
    /// canonical and `.sheet.webp` sibling bytes.
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let config = crate::config::Config {
            assets_dir: Some(dir.path().to_string_lossy().into_owned()),
            ..Default::default()
        };
        let repo = std::sync::Arc::new(
            crate::data::sqlite::SqliteRepository::connect("sqlite::memory:")
                .await
                .unwrap(),
        );
        let gm = repo
            .create_user("gm", None, crate::auth::role::ServerRole::User, 0)
            .await
            .unwrap();
        let world = repo.create_world_owned("w", gm, 0).await.unwrap();
        let asset = Uuid::new_v4();
        let mut meta = crate::data::asset::AssetMeta::unprocessed("image/webp", 10);
        meta.sheet = Some(crate::data::asset::process::SheetMeta {
            rows: 1,
            cols: 2,
            count: 2,
            frame_ms: vec![100, 100],
            width: 8,
            height: 8,
        });
        repo.insert_asset(&crate::data::asset::Asset {
            id: asset,
            world_id: world.id,
            storage_key: format!("{}/{asset}", world.id),
            original_name: "fx.webp".into(),
            content_type: "image/webp".into(),
            byte_size: 10,
            created_by: Some(gm),
            modified_at: 0,
            version: 1,
            folder_id: None,
            tags: vec![],
            derived_tags: vec![],
            meta,
        })
        .await
        .unwrap();
        let dir_path = dir.path().join(world.id.to_string());
        std::fs::create_dir_all(&dir_path).unwrap();
        std::fs::write(dir_path.join(asset.to_string()), b"canonical").unwrap();
        std::fs::write(
            crate::data::asset::process::sheet_path(&dir_path.join(asset.to_string())),
            b"sheet-bytes",
        )
        .unwrap();
        let state = AppState {
            repo,
            config: std::sync::Arc::new(config),
            setup_token: None,
            initialized: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
            ws: crate::ws::WsState::new(),
            upload_rate: std::sync::Arc::new(UploadRateLimiter::new()),
            uploads: std::sync::Arc::new(crate::http::assets::uploads::UploadSessions::new()),
            auth_throttle: std::sync::Arc::new(crate::http::throttle::AuthThrottle::new()),
            write_barrier: std::sync::Arc::new(tokio::sync::RwLock::new(())),
            preview_fetch_locks: std::sync::Arc::new(dashmap::DashMap::new()),
            file_permits: std::sync::Arc::new(
                crate::http::assets::permits::StreamedFilePermits::production(),
            ),
            tls: crate::tls::TlsRuntime::disabled(),
            portmap: crate::portmap::PortMapRuntime::disabled(),
            trash: std::sync::Arc::new(crate::trash::Trash::new(
                std::env::temp_dir(),
                crate::trash::TrashRetention::Disabled,
            )),
        };
        SheetFixture {
            _dir: dir,
            state,
            asset,
            world: world.id,
            gm,
        }
    }

    /// Calls `serve` for asset `id` with `?variant=sheet`, as the fixture GM.
    async fn serve_sheet(&self, id: Uuid) -> Result<Response, AppError> {
        let user = crate::auth::session::AuthUser {
            id: self.gm,
            username: "gm".into(),
            role: crate::auth::role::ServerRole::User,
        };
        let caller = crate::agent::auth::Caller { user, agent: None };
        serve(
            State(self.state.clone()),
            caller,
            Path(id),
            Query(ServeQuery {
                variant: Some("sheet".into()),
            }),
            Method::GET,
            HeaderMap::new(),
        )
        .await
    }
}

#[tokio::test]
async fn serve_variant_sheet_serves_the_grid_sheet_sibling() {
    let f = SheetFixture::new().await;
    let res = f.serve_sheet(f.asset).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers().get(header::CONTENT_TYPE).unwrap(),
        crate::data::asset::process::WEBP_CONTENT_TYPE
    );
    let body = axum::body::to_bytes(res.into_body(), 1024).await.unwrap();
    assert_eq!(&body[..], b"sheet-bytes");
}

#[tokio::test]
async fn serve_variant_sheet_is_not_found_without_the_sibling() {
    let f = SheetFixture::new().await;
    // A second asset whose row exists but whose sheet sibling was never written: 404,
    // never the canonical standing in (the canonical is the animated source, not a sheet).
    let other = Uuid::new_v4();
    let world = f.world;
    f.state
        .repo
        .insert_asset(&crate::data::asset::Asset {
            id: other,
            world_id: world,
            storage_key: format!("{world}/{other}"),
            original_name: "fx2.webp".into(),
            content_type: "image/webp".into(),
            byte_size: 10,
            created_by: None,
            modified_at: 0,
            version: 1,
            folder_id: None,
            tags: vec![],
            derived_tags: vec![],
            meta: crate::data::asset::AssetMeta::unprocessed("image/webp", 10),
        })
        .await
        .unwrap();
    let res = f.serve_sheet(other).await;
    assert!(matches!(res, Err(AppError::NotFound)), "{res:?}");
    // And an unknown variant name is still a bad request, not a sheet lookup.
    let user = crate::auth::session::AuthUser {
        id: Uuid::new_v4(),
        username: "gm".into(),
        role: crate::auth::role::ServerRole::User,
    };
    let caller = crate::agent::auth::Caller { user, agent: None };
    let bad = serve(
        State(f.state.clone()),
        caller,
        Path(f.asset),
        Query(ServeQuery {
            variant: Some("bogus".into()),
        }),
        Method::GET,
        HeaderMap::new(),
    )
    .await;
    assert!(matches!(bad, Err(AppError::BadRequest(_))), "{bad:?}");
}

#[tokio::test]
async fn serve_canonical_sets_no_cache_control_on_200_and_304() {
    // The request URL carries no asset version (`/api/assets/{uuid}` is unversioned), so
    // `serve` must emit `Cache-Control: no-cache` rather than an `immutable` cap — every use
    // revalidates through the existing `If-None-Match` path instead of trusting heuristic
    // freshness to bypass the ETag.
    let f = SheetFixture::new().await;
    let user = crate::auth::session::AuthUser {
        id: f.gm,
        username: "gm".into(),
        role: crate::auth::role::ServerRole::User,
    };
    let caller = crate::agent::auth::Caller { user, agent: None };
    let res = serve(
        State(f.state.clone()),
        caller.clone(),
        Path(f.asset),
        Query(ServeQuery { variant: None }),
        Method::GET,
        HeaderMap::new(),
    )
    .await
    .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers().get(header::CACHE_CONTROL).unwrap(),
        "no-cache"
    );
    let etag = res.headers().get(header::ETAG).unwrap().clone();

    let mut revalidate = HeaderMap::new();
    revalidate.insert(header::IF_NONE_MATCH, etag);
    let res = serve(
        State(f.state.clone()),
        caller,
        Path(f.asset),
        Query(ServeQuery { variant: None }),
        Method::GET,
        revalidate,
    )
    .await
    .unwrap();
    assert_eq!(res.status(), StatusCode::NOT_MODIFIED);
    assert_eq!(
        res.headers().get(header::CACHE_CONTROL).unwrap(),
        "no-cache"
    );
}

#[tokio::test]
async fn serve_attachment_branch_reuses_attachment_disposition_for_filename() {
    // `serve`'s non-inline branch must build its `Content-Disposition` through the same
    // `attachment_disposition` helper `mutate::original` uses, including its quote/backslash/
    // CRLF sanitization — never a bare "attachment" with no filename.
    let f = SheetFixture::new().await;
    let pdf = Uuid::new_v4();
    f.state
        .repo
        .insert_asset(&crate::data::asset::Asset {
            id: pdf,
            world_id: f.world,
            storage_key: format!("{}/{pdf}", f.world),
            original_name: "notes\".pdf".into(),
            content_type: "application/pdf".into(),
            byte_size: 3,
            created_by: Some(f.gm),
            modified_at: 0,
            version: 1,
            folder_id: None,
            tags: vec![],
            derived_tags: vec![],
            meta: crate::data::asset::AssetMeta::unprocessed("application/pdf", 3),
        })
        .await
        .unwrap();
    let dir_path = f.state.config.assets_path().join(f.world.to_string());
    std::fs::write(dir_path.join(pdf.to_string()), b"pdf").unwrap();
    let user = crate::auth::session::AuthUser {
        id: f.gm,
        username: "gm".into(),
        role: crate::auth::role::ServerRole::User,
    };
    let caller = crate::agent::auth::Caller { user, agent: None };
    let res = serve(
        State(f.state.clone()),
        caller,
        Path(pdf),
        Query(ServeQuery { variant: None }),
        Method::GET,
        HeaderMap::new(),
    )
    .await
    .unwrap();
    assert_eq!(
        res.headers().get(header::CONTENT_DISPOSITION).unwrap(),
        &attachment_disposition("notes\".pdf")
    );
}

#[tokio::test]
async fn serve_variant_sheet_404s_when_metadata_says_none_even_with_a_file_on_disk() {
    let f = SheetFixture::new().await;
    // A stale sibling file (e.g. left behind by a replace that produced no new sheet) must
    // not be served once the row's metadata says `sheet: None`.
    let world = f.world;
    let mut meta = crate::data::asset::AssetMeta::unprocessed("image/webp", 10);
    meta.sheet = None;
    let stale = Uuid::new_v4();
    f.state
        .repo
        .insert_asset(&crate::data::asset::Asset {
            id: stale,
            world_id: world,
            storage_key: format!("{world}/{stale}"),
            original_name: "old-fx.webp".into(),
            content_type: "image/webp".into(),
            byte_size: 10,
            created_by: None,
            modified_at: 0,
            version: 1,
            folder_id: None,
            tags: vec![],
            derived_tags: vec![],
            meta,
        })
        .await
        .unwrap();
    std::fs::write(
        crate::data::asset::process::sheet_path(
            &f.state
                .config
                .assets_path()
                .join(format!("{world}/{stale}")),
        ),
        b"stale-sheet",
    )
    .unwrap();
    let res = f.serve_sheet(stale).await;
    assert!(matches!(res, Err(AppError::NotFound)), "{res:?}");
}
