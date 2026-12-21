//! The door for programs: keys that let a program act for the GM who made them, and the tools it
//! works with.

pub mod auth;
pub(crate) mod describe;
pub(crate) mod door;
pub mod events;
pub mod keys;
pub mod result;
pub(crate) mod route_tools;
pub mod session;
pub mod tools;
pub(crate) mod world_of;

#[cfg(test)]
mod tests;
