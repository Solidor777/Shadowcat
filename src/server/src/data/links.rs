//! The links a document holds to other documents, to files and to users.
//!
//! Only the parts the server knows are read: the envelope's owner and the typed `engine` body. The
//! `system` body declares no links.

use serde_json::Value;
use uuid::Uuid;

use super::document::Document;
use super::validation::escape_token;

/// What a link points at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LinkTarget {
    /// A document, standing alone or embedded in another.
    Document(Uuid),
    /// An uploaded file.
    Asset(Uuid),
    /// A user.
    User(Uuid),
}

/// One link a document holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Link {
    /// The JSON pointer of the value, in which an embedded document is named by its id.
    pub(crate) field: String,
    /// What it points at.
    pub(crate) to: LinkTarget,
}

/// The kind of target a place in an `engine` body names.
#[derive(Debug, Clone, Copy)]
enum Names {
    /// A document's id.
    Document,
    /// A file's id.
    Asset,
}

/// Where the links of one type are: a path below `engine`, in which `*` stands for any one key or
/// position and `**` for any number of them.
type Places = &'static [(&'static str, Names)];

/// The pictures and sounds of a token or an actor.
const PICTURES: [(&str, Names); 6] = [
    ("visual/**/asset", Names::Asset),
    ("visual/**/frames/*", Names::Asset),
    ("overrides/**/asset", Names::Asset),
    ("overrides/**/frames/*", Names::Asset),
    ("sound/asset", Names::Asset),
    ("vfx/asset", Names::Asset),
];

/// A token's places: the actor it stands for, then `PICTURES`.
const TOKEN: [(&str, Names); 7] = [
    ("actor_id", Names::Document),
    PICTURES[0],
    PICTURES[1],
    PICTURES[2],
    PICTURES[3],
    PICTURES[4],
    PICTURES[5],
];

/// What a written page names: the body of a note, or the rows of a table.
const WRITTEN: Places = &[
    ("**/asset_id", Names::Asset),
    ("**/image_asset_id", Names::Asset),
    ("**/doc_id", Names::Document),
    ("**/token_id", Names::Document),
    ("**/table_id", Names::Document),
];

/// The places of each engine type's links, with a row for a type that has none.
const LINK_TABLE: &[(&str, Places)] = &[
    ("token", &TOKEN),
    ("actor", &PICTURES),
    (
        "scene",
        &[
            ("background", Names::Asset),
            ("levels/*/background", Names::Asset),
            ("backgroundAudio/*/asset", Names::Asset),
            ("backgroundAudio/*/playlist", Names::Document),
        ],
    ),
    (
        "region",
        &[
            ("anchor/token", Names::Document),
            ("triggers/*/effect/target/scene", Names::Document),
            ("triggers/*/effect/options/*/target/scene", Names::Document),
        ],
    ),
    (
        "combat",
        &[
            ("scene_id", Names::Document),
            ("turn", Names::Document),
            ("order/*", Names::Document),
        ],
    ),
    (
        "combatant",
        &[
            ("kind/token_id", Names::Document),
            ("kind/actor_id", Names::Document),
            ("group", Names::Document),
        ],
    ),
    ("effect", &[("origin/source", Names::Document)]),
    ("world-settings", &[("activeScene", Names::Document)]),
    ("playlist", &[("tracks/*/asset", Names::Asset)]),
    ("dice-settings", &[("sound", Names::Asset)]),
    ("note", WRITTEN),
    ("table", WRITTEN),
    ("wall", &[]),
    ("light", &[]),
    ("drawing", &[]),
    ("template", &[]),
    ("message", &[]),
    ("vision-modes", &[]),
    ("light-gradation", &[]),
    ("chat-settings", &[]),
    ("channel-registry", &[]),
    ("faction-registry", &[]),
    ("condition-registry", &[]),
    ("resource-registry", &[]),
    ("system-defaults", &[]),
    ("combat-history", &[]),
    ("combatant-group", &[]),
    ("asset_folder", &[]),
    ("table_folder", &[]),
    ("audio-state", &[]),
    ("module-settings", &[]),
];

/// Every link of `doc` and of the documents embedded in it. A value that is not an id is no link.
///
/// # Examples
///
/// ```text
/// let links = links_of(&token); // [Link { field: "/engine/actor_id", to: Document(..) }]
/// ```
pub(crate) fn links_of(doc: &Document) -> Vec<Link> {
    let mut links = Vec::new();
    collect(doc, "", &mut links);
    links
}

/// Adds the links of `doc`, whose pointers start with `prefix`.
fn collect(doc: &Document, prefix: &str, out: &mut Vec<Link>) {
    if let Some(owner) = doc.owner {
        out.push(Link {
            field: format!("{prefix}/owner"),
            to: LinkTarget::User(owner),
        });
    }
    let places = LINK_TABLE.iter().find(|(name, _)| *name == doc.doc_type);
    if let (Some((_, places)), Some(engine)) = (places, &doc.engine) {
        let at = format!("{prefix}/engine");
        for (path, names) in places.iter() {
            let path: Vec<&str> = path.split('/').collect();
            walk(engine, &path, &at, *names, out);
        }
    }
    for (collection, children) in &doc.embedded {
        let collection = escape_token(collection);
        for child in children {
            collect(
                child,
                &format!("{prefix}/embedded/{collection}/{}", child.id),
                out,
            );
        }
    }
}

/// Follows `path` from `value`, which is at the pointer `at`, and adds the ids found at its end.
fn walk(value: &Value, path: &[&str], at: &str, names: Names, out: &mut Vec<Link>) {
    let Some((&part, rest)) = path.split_first() else {
        if let Some(id) = value.as_str().and_then(|text| Uuid::parse_str(text).ok()) {
            out.push(Link {
                field: at.to_string(),
                to: match names {
                    Names::Document => LinkTarget::Document(id),
                    Names::Asset => LinkTarget::Asset(id),
                },
            });
        }
        return;
    };
    if part == "**" {
        walk(value, rest, at, names, out);
    }
    let onward = if part == "**" { path } else { rest };
    let any = part == "*" || part == "**";
    match value {
        Value::Object(map) => {
            for (key, child) in map.iter().filter(|(key, _)| any || *key == part) {
                let at = format!("{at}/{}", escape_token(key));
                walk(child, onward, &at, names, out);
            }
        }
        Value::Array(list) if any => {
            for (position, child) in list.iter().enumerate() {
                walk(child, onward, &format!("{at}/{position}"), names, out);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests;
