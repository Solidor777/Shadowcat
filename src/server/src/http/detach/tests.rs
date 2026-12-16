//! Tests for [`super::run_mutations_to_completion`] over real connections.

use super::*;
use axum::extract::State;
use axum::middleware::from_fn;
use axum::routing::post;
use axum::Router;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Notify;

/// What a test handler reports back to the test.
#[derive(Default)]
struct Probe {
    /// Notified when the handler has started.
    started: Notify,
    /// The handler waits for this before it finishes.
    release: Notify,
    /// Set when the handler ran to its end.
    done: AtomicBool,
}

/// A handler that starts, waits for the test, then finishes.
async fn slow(State(probe): State<Arc<Probe>>) -> StatusCode {
    probe.started.notify_one();
    probe.release.notified().await;
    probe.done.store(true, Ordering::Release);
    StatusCode::NO_CONTENT
}

/// Serves `app` on a real loopback socket and returns its address.
async fn serve(app: Router) -> std::net::SocketAddr {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    addr
}

/// Waits up to five seconds for `flag` to be set.
async fn wait_for(flag: &AtomicBool) -> bool {
    for _ in 0..100 {
        if flag.load(Ordering::Acquire) {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    false
}

/// A request that changes something finishes after its connection closes. Fails if the layer
/// is removed: hyper then drops the handler's future when the socket closes.
#[tokio::test]
async fn a_changing_request_finishes_after_its_connection_closes() {
    let probe = Arc::new(Probe::default());
    let app = Router::new()
        .route("/save", post(slow))
        .with_state(probe.clone())
        .layer(from_fn(run_mutations_to_completion));
    let addr = serve(app).await;

    let mut conn = tokio::net::TcpStream::connect(addr).await.unwrap();
    conn.write_all(b"POST /save HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n")
        .await
        .unwrap();
    probe.started.notified().await;
    drop(conn);
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    probe.release.notify_one();

    assert!(
        wait_for(&probe.done).await,
        "the handler was dropped with its connection"
    );
}

/// A connected client sees the handler's own answer.
#[tokio::test]
async fn a_connected_client_gets_the_handlers_answer() {
    let probe = Arc::new(Probe::default());
    let app = Router::new()
        .route("/save", post(slow))
        .with_state(probe.clone())
        .layer(from_fn(run_mutations_to_completion));
    let addr = serve(app).await;
    probe.release.notify_one();

    let mut conn = tokio::net::TcpStream::connect(addr).await.unwrap();
    conn.write_all(
        b"POST /save HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
    )
    .await
    .unwrap();
    let mut answer = String::new();
    conn.read_to_string(&mut answer).await.unwrap();
    assert!(answer.starts_with("HTTP/1.1 204"), "answer: {answer}");
}

/// A body that stops arriving half way ends the request through the handler's ordinary error
/// path: the extractor refuses it, the handler body never runs, and the task ends.
#[tokio::test]
async fn a_body_cut_half_way_ends_the_request_with_an_error() {
    let ended = Arc::new(AtomicBool::new(false));
    let seen = ended.clone();
    let app = Router::new()
        .route(
            "/upload",
            post(|_body: axum::body::Bytes| async { StatusCode::NO_CONTENT }),
        )
        .layer(from_fn(move |req: Request, next: Next| {
            let seen = seen.clone();
            async move {
                let response = next.run(req).await;
                seen.store(true, Ordering::Release);
                response
            }
        }))
        .layer(from_fn(run_mutations_to_completion));
    let addr = serve(app).await;

    let mut conn = tokio::net::TcpStream::connect(addr).await.unwrap();
    conn.write_all(b"POST /upload HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n0123456789")
        .await
        .unwrap();
    drop(conn);

    assert!(wait_for(&ended).await, "the cut request never ended");
}

/// A handler that panics.
async fn boom() -> StatusCode {
    panic!("boom")
}

/// A panic in a changing request's handler still panics the connection's task, as without the
/// layer.
#[tokio::test]
async fn a_handler_panic_reaches_the_connection_task() {
    use tower::ServiceExt;
    let app = Router::new()
        .route("/boom", post(boom))
        .layer(from_fn(run_mutations_to_completion));
    let request = Request::builder()
        .method(Method::POST)
        .uri("/boom")
        .body(Body::empty())
        .unwrap();
    let joined = tokio::spawn(async move { app.oneshot(request).await }).await;
    assert!(joined.unwrap_err().is_panic());
}
