//! One function per message kind that is an operation. The socket loop and the agent door both call
//! them, so a rule in a handler holds for every caller. A handler returns an `Outcome` and never
//! writes to a connection.

use crate::data::DataError;

pub(crate) mod chat;
pub(crate) mod combat;
pub(crate) mod documents;
pub(crate) mod query;
pub(crate) mod relay;
pub(crate) mod scene;

#[cfg(test)]
mod tests;

/// The word a `Refusal` carries for an error of the store.
pub(crate) fn data_reason(e: &DataError) -> &'static str {
    match e {
        DataError::NotFound => "not_found",
        DataError::Forbidden => "forbidden",
        DataError::Conflict(_) => "conflict",
        DataError::BadPath(_)
        | DataError::TooLarge(_)
        | DataError::OpFailed(_)
        | DataError::BadEngine(_)
        | DataError::SchemaViolation { .. }
        | DataError::Validator(_) => "invalid",
        DataError::Sqlx(_) | DataError::Serde(_) | DataError::NoBackup => "internal",
    }
}

/// The sentence a `Refusal` carries for an error of the store. `None` for a fault of the server,
/// whose text names tables and columns.
pub(crate) fn data_detail(e: &DataError) -> Option<String> {
    let tells = matches!(e, DataError::NoBackup) || data_reason(e) != "internal";
    tells.then(|| e.to_string())
}
