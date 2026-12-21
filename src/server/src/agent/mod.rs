//! The door for programs: keys that let a program act for the GM who made them, and the tools it
//! works with.

pub mod auth;
pub(crate) mod door;
pub mod events;
pub mod keys;
pub mod result;
pub mod session;
pub mod tools;

#[cfg(test)]
mod tests;
