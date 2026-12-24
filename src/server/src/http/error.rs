//! This module defines `AppError` and its status-code mapping.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;

/// Handler error mapped to a clean status code. 5xx detail is logged, never
/// returned in the body.
///
/// # Examples
///
/// ```
/// use axum::response::IntoResponse;
/// use shadowcat::http::error::AppError;
///
/// let resp = AppError::NotFound.into_response();
/// assert_eq!(resp.status(), axum::http::StatusCode::NOT_FOUND);
/// ```
#[derive(Debug)]
pub enum AppError {
    /// 401: no valid session.
    Unauthorized,
    /// 403: authenticated but not allowed.
    Forbidden,
    /// 404: absent — also used to HIDE existence where READ is refused.
    NotFound,
    /// 409: OCC mismatch / duplicate singleton / last-GM removal / a write refused while the session
    /// is paused.
    Conflict(String),
    /// 400: malformed request.
    BadRequest(String),
    /// 422: well-formed but semantically rejected payload.
    Unprocessable(String),
    /// 422 naming the request field at fault; the body carries `field` beside `error` so a
    /// form can show the message under that input.
    UnprocessableField {
        /// The request field the message is about (`username` or `password`).
        field: &'static str,
        /// Player-presentable message.
        message: String,
    },
    /// 413: body over the configured cap.
    PayloadTooLarge(String),
    /// 429: a throttle budget was exceeded.
    TooManyRequests(String),
    /// 503: a bounded resource stayed exhausted for the whole wait; the response carries
    /// `Retry-After` with the given seconds.
    Unavailable {
        /// Seconds a client should wait before retrying.
        retry_after_secs: u64,
    },
    /// 500: server fault — detail logged, never echoed to the client.
    Internal,
}

/// Map a data-layer error to its client-facing status. `Sqlx`/`Serde` are
/// server faults (500, detail logged, not echoed); the rest are client-actionable.
impl From<crate::data::DataError> for AppError {
    fn from(e: crate::data::DataError) -> Self {
        use crate::data::DataError::*;
        match e {
            Forbidden => AppError::Forbidden,
            Conflict(m) => AppError::Conflict(m),
            NotFound => AppError::NotFound,
            BadPath(m) => AppError::Unprocessable(format!("invalid field path: {m}")),
            TooLarge(n) => AppError::Unprocessable(format!("payload too large: {n} bytes")),
            BadEngine(m) => AppError::Unprocessable(format!("invalid engine body: {m}")),
            SchemaViolation { pointer, reason } => {
                AppError::Unprocessable(format!("schema violation at {pointer}: {reason}"))
            }
            OpFailed(m) => AppError::BadRequest(m),
            NoBackup => AppError::Conflict(NoBackup.to_string()),
            Validator(fault) => {
                AppError::BadRequest(format!("validator '{}' faulted", fault.module))
            }
            Sqlx(e) => {
                tracing::error!(?e, "database error");
                AppError::Internal
            }
            Serde(e) => {
                tracing::error!(?e, "serialization error");
                AppError::Internal
            }
        }
    }
}

/// Maps the asset-commit path's failure surface onto the same status codes
/// `DataError`'s conversion already uses for the `Data` arm; an I/O failure
/// (rename/write) is a 500 like `DataError::Sqlx`/`Serde` — detail logged,
/// never echoed.
impl From<crate::data::asset::AssetError> for AppError {
    fn from(e: crate::data::asset::AssetError) -> Self {
        match e {
            crate::data::asset::AssetError::Io(e) => {
                tracing::error!(?e, "asset file commit failed");
                AppError::Internal
            }
            crate::data::asset::AssetError::Data(e) => e.into(),
            crate::data::asset::AssetError::Rejected(message) => AppError::Unprocessable(message),
        }
    }
}

/// The uniform JSON error payload: `{ "error": "..." }`.
#[derive(Serialize)]
struct ErrorBody {
    /// Player-presentable message.
    error: String,
    /// The request field at fault, present only for `AppError::UnprocessableField`.
    #[serde(skip_serializing_if = "Option::is_none")]
    field: Option<&'static str>,
}

impl AppError {
    /// The status and the text a caller is told; a server fault's detail is not in it.
    pub(crate) fn told(&self) -> (StatusCode, String) {
        match self {
            AppError::Unauthorized => (StatusCode::UNAUTHORIZED, "unauthorized".to_string()),
            AppError::Forbidden => (StatusCode::FORBIDDEN, "forbidden".to_string()),
            AppError::NotFound => (StatusCode::NOT_FOUND, "not found".to_string()),
            AppError::Conflict(m) => (StatusCode::CONFLICT, m.clone()),
            AppError::BadRequest(m) => (StatusCode::BAD_REQUEST, m.clone()),
            AppError::Unprocessable(m) => (StatusCode::UNPROCESSABLE_ENTITY, m.clone()),
            AppError::UnprocessableField { message, .. } => {
                (StatusCode::UNPROCESSABLE_ENTITY, message.clone())
            }
            AppError::PayloadTooLarge(m) => (StatusCode::PAYLOAD_TOO_LARGE, m.clone()),
            AppError::TooManyRequests(m) => (StatusCode::TOO_MANY_REQUESTS, m.clone()),
            AppError::Unavailable { .. } => (
                StatusCode::SERVICE_UNAVAILABLE,
                "service unavailable".to_string(),
            ),
            AppError::Internal => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal error".to_string(),
            ),
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, msg) = self.told();
        let (field, retry_after) = match self {
            AppError::UnprocessableField { field, .. } => (Some(field), None),
            AppError::Unavailable { retry_after_secs } => (None, Some(retry_after_secs)),
            _ => (None, None),
        };
        let mut response = (status, Json(ErrorBody { error: msg, field })).into_response();
        if let Some(seconds) = retry_after {
            response
                .headers_mut()
                .insert(RETRY_AFTER, HeaderValue::from(seconds));
        }
        response
    }
}
