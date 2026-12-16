//! Runs every request that changes state to its end on a task of its own.
//!
//! A server operation must not depend on an open tab. hyper drops a handler's future when its
//! connection closes, so a handler that awaits twice (save a row, then tell the room) can stop
//! between the two. [`run_mutations_to_completion`] wraps the whole router: for a method that
//! may change state the inner service runs in `tokio::spawn`, and the connection only waits for
//! that task's answer. A route added later is covered without anyone remembering to do it.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use axum::body::Body;
use axum::extract::Request;
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use futures_util::FutureExt;
use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tracing::Instrument;

/// Largest error body copied into the log when a request fails after its client went away.
const LOGGED_REASON_BYTES: usize = 8192;

/// Sets its flag when dropped while armed: the connection dropped the waiting request.
struct Abandoned {
    /// Read by the detached task when it ends.
    flag: Arc<AtomicBool>,
    /// False once the task's answer has been received.
    armed: bool,
}

impl Drop for Abandoned {
    fn drop(&mut self) {
        if self.armed {
            self.flag.store(true, Ordering::Release);
        }
    }
}

/// Middleware: a request with a method that may change state (anything but GET, HEAD, OPTIONS
/// and CONNECT) runs the rest of the stack on its own task and completes whether or not the
/// client is still connected. Reading routes and the WebSocket upgrade (a GET over HTTP/1, a
/// CONNECT over HTTP/2) run inline.
///
/// A panic in the task is re-raised on the connection's task, as it would have been without the
/// wrapper. A failure or panic that happens after the client went away has nobody to answer, so
/// it goes to the server log. The task keeps the request's tracing span, so its log lines still
/// name the request.
///
/// Place the layer inside the compression layer: the logged error body is read before any
/// compression, so it stays readable. It stays outside the session layer, whose save is part of
/// the detached work.
///
/// # Examples
///
/// ```
/// use axum::{middleware::from_fn, routing::post, Router};
/// use shadowcat::http::detach::run_mutations_to_completion;
///
/// async fn save() {}
/// let app: Router = Router::new()
///     .route("/save", post(save))
///     .layer(from_fn(run_mutations_to_completion));
/// # let _ = app;
/// ```
pub async fn run_mutations_to_completion(req: Request, next: Next) -> Response {
    if matches!(
        *req.method(),
        Method::GET | Method::HEAD | Method::OPTIONS | Method::CONNECT
    ) {
        return next.run(req).await;
    }
    let method = req.method().clone();
    let path = req.uri().path().to_owned();
    let flag = Arc::new(AtomicBool::new(false));
    let abandoned = flag.clone();
    let task = tokio::spawn(
        async move {
        let response = match AssertUnwindSafe(next.run(req)).catch_unwind().await {
            Ok(response) => response,
            Err(payload) => {
                if abandoned.load(Ordering::Acquire) {
                    tracing::error!(%method, %path, reason = %panic_text(payload.as_ref()), "a request panicked after its client went away");
                }
                std::panic::resume_unwind(payload)
            }
        };
        let status = response.status();
        if !abandoned.load(Ordering::Acquire)
            || !(status.is_client_error() || status.is_server_error())
        {
            return response;
        }
        let (parts, body) = response.into_parts();
        let reason = axum::body::to_bytes(body, LOGGED_REASON_BYTES)
            .await
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .unwrap_or_default();
        tracing::warn!(%method, %path, %status, %reason, "a request failed after its client went away");
        Response::from_parts(parts, Body::empty())
        }
        .instrument(tracing::Span::current()),
    );
    let mut waiting = Abandoned { flag, armed: true };
    let joined = task.await;
    waiting.armed = false;
    match joined {
        Ok(response) => response,
        Err(e) if e.is_panic() => std::panic::resume_unwind(e.into_panic()),
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

/// The message a panic carried, or a fixed text when it carried something else.
fn panic_text(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(text) = payload.downcast_ref::<&str>() {
        (*text).to_owned()
    } else if let Some(text) = payload.downcast_ref::<String>() {
        text.clone()
    } else {
        "a panic with no text".to_owned()
    }
}

#[cfg(test)]
mod tests;
