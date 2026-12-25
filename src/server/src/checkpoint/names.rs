//! The name a GM knows a saved document by, as a backup lists it. A token and a chat message
//! have none of their own to show as a rule, so theirs is read from what the backup and the world
//! hold; every other document is known by its saved name.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::hash_map::{Entry, HashMap};

use serde_json::Value;
use uuid::Uuid;

use crate::chat::{segments_search_text, Segment, MESSAGE_DOC_TYPE};
use crate::data::document::Document;
use crate::data::permission::{token_actor_link, TOKEN_DOC_TYPE};
use crate::data::repository::{Repository, SavedDocument};
use crate::data::DataError;

/// The most words of a chat message that name it.
const MESSAGE_WORDS: usize = 8;
/// The most characters of those words, for text that has few spaces.
const MESSAGE_CHARS: usize = 80;

/// The name of each document of `saved` that has one. A linked token's actor is taken from
/// `saved`, else from the world.
pub(super) async fn known_names(
    repo: &dyn Repository,
    saved: &[SavedDocument],
) -> Result<HashMap<Uuid, String>, DataError> {
    let held: HashMap<Uuid, &Document> = saved
        .iter()
        .map(|saved| (saved.document.id, &saved.document))
        .collect();
    // The actors read from the world: a scene has many tokens of one actor.
    let mut read: HashMap<Uuid, Option<Document>> = HashMap::new();
    let mut names = HashMap::new();
    for document in saved.iter().map(|saved| &saved.document) {
        let name = match document.doc_type.as_str() {
            TOKEN_DOC_TYPE => {
                let linked = token_actor_link(document);
                if let Some(id) = linked.filter(|id| !held.contains_key(id)) {
                    if let Entry::Vacant(unread) = read.entry(id) {
                        unread.insert(repo.get_document(id).await?);
                    }
                }
                let actor = match linked {
                    Some(id) => held
                        .get(&id)
                        .copied()
                        .or_else(|| read.get(&id).and_then(Option::as_ref))
                        // A link counts within one world only.
                        .filter(|actor| actor.scope == document.scope),
                    None => document
                        .embedded
                        .get("actor")
                        .and_then(|copies| copies.first()),
                };
                actor
                    .and_then(|actor| token_name(document, actor, linked.is_some()))
                    .or_else(|| document.name.clone())
            }
            MESSAGE_DOC_TYPE => first_words(document)?.or_else(|| document.name.clone()),
            _ => document.name.clone(),
        };
        if let Some(name) = name {
            names.insert(document.id, name);
        }
    }
    Ok(names)
}

/// What the client calls a token of `actor`: the token's override of the name (a linked token
/// only), else the actor's name, else its display name.
fn token_name(token: &Document, actor: &Document, linked: bool) -> Option<String> {
    let text = |doc: &Document, pointer: &str| {
        let engine = doc.engine.as_ref()?;
        engine
            .pointer(pointer)
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    let own = linked.then(|| text(token, "/overrides/name")).flatten();
    own.or_else(|| actor.name.clone())
        .filter(|name| !name.is_empty())
        .or_else(|| text(actor, "/displayName"))
        .filter(|name| !name.is_empty())
}

/// The first words of a chat message, with an ellipsis when there are more; `None` for one with
/// no text, such as a deleted one.
fn first_words(message: &Document) -> Result<Option<String>, DataError> {
    let Some(content) = message
        .engine
        .as_ref()
        .and_then(|engine| engine.get("content"))
    else {
        return Ok(None);
    };
    let segments: Vec<Segment> = serde_json::from_value(content.clone())?;
    let text = segments_search_text(&segments);
    let mut words = text.split_whitespace();
    let first: Vec<&str> = words.by_ref().take(MESSAGE_WORDS).collect();
    let joined = first.join(" ");
    let mut name: String = joined.chars().take(MESSAGE_CHARS).collect();
    if name.is_empty() {
        return Ok(None);
    }
    if words.next().is_some() || name.len() < joined.len() {
        name.push('\u{2026}');
    }
    Ok(Some(name))
}
