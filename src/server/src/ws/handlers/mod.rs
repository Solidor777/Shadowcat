//! One function per message kind that is an operation. The socket loop and the agent door both call
//! them, so a rule in a handler holds for every caller. A handler returns an `Outcome` and never
//! writes to a connection.

pub(crate) mod query;
pub(crate) mod relay;

#[cfg(test)]
mod tests;
