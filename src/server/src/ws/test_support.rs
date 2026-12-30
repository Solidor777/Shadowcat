//! Shared `#[cfg(test)]` fixture helpers for `ws::room`'s and `ws::conn`'s test modules.
//!
//! `token_engine` fills the `w`/`h`/`rotation` fields `TokenEngine` requires that a bare
//! `(x, y)` fixture value never carries. `ws_engine` fills `scene.movementModel`, a field
//! `WorldSceneDefaults` requires that a hand-authored world-settings fixture body never
//! carries. Every fixture position/geometry doc (token/wall/region/scene/light) is
//! constructed with `engine` set directly — `system` stays whatever `world_scoped_doc`
//! defaults it to (opaque game-system data, never read by movement/vision/region code).

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two deny attributes below.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use crate::config::Config;
use crate::data::sqlite::SqliteRepository;
use crate::http::AppState;

/// The program's shared state over `repo`, with the default settings and no TLS, port forwarding
/// or trash.
pub(crate) fn app_state(repo: Arc<SqliteRepository>) -> AppState {
    let config = Arc::new(Config {
        trash_retention: crate::trash::TrashRetention::Disabled,
        ..Config::default()
    });
    AppState {
        repo,
        trash: Arc::new(crate::trash::Trash::from_config(&config)),
        config,
        setup_token: None,
        initialized: Arc::new(AtomicBool::new(true)),
        ws: crate::ws::WsState::new(),
        upload_rate: Arc::new(crate::http::assets::UploadRateLimiter::new()),
        uploads: Arc::new(crate::http::assets::uploads::UploadSessions::new()),
        auth_throttle: Arc::new(crate::http::throttle::AuthThrottle::new()),
        write_barrier: Arc::new(tokio::sync::RwLock::new(())),
        preview_fetch_locks: Arc::new(dashmap::DashMap::new()),
        file_permits: Arc::new(crate::http::assets::permits::StreamedFilePermits::production()),
        tls: crate::tls::TlsRuntime::disabled(),
        portmap: crate::portmap::PortMapRuntime::disabled(),
    }
}

pub(crate) fn ws_engine(mut system: serde_json::Value) -> serde_json::Value {
    if let Some(scene) = system.get_mut("scene").and_then(|s| s.as_object_mut()) {
        scene
            .entry("movementModel")
            .or_insert(serde_json::json!("grid-stepped"));
    }
    system
}

pub(crate) fn token_engine(x: f64, y: f64) -> serde_json::Value {
    serde_json::json!({ "x": x, "y": y, "w": 1.0, "h": 1.0, "rotation": 0.0 })
}

/// The asset store a test without asset files hands to an undo.
pub(crate) fn no_assets() -> crate::data::asset::removal::AssetStore<'static> {
    static TRASH: std::sync::LazyLock<crate::trash::Trash> = std::sync::LazyLock::new(|| {
        crate::trash::Trash::new(std::env::temp_dir(), crate::trash::TrashRetention::Disabled)
    });
    crate::data::asset::removal::AssetStore {
        root: std::path::Path::new("no-assets"),
        trash: &TRASH,
    }
}
