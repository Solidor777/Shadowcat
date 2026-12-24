//! Every web route has an entry in the command list, or a reason why it has none.

use std::collections::BTreeSet;

use crate::commands::entries;

/// The functions that declare a method of a route, and the method each stands for.
const METHODS: [(&str, &str); 7] = [
    ("get", "GET"),
    ("post", "POST"),
    ("put", "PUT"),
    ("patch", "PATCH"),
    ("delete", "DELETE"),
    ("connect", "CONNECT"),
    ("any_service", "ANY"),
];

/// Why the routes about the server as a whole have no entry.
const SERVER: &str = "It is about the whole server, and a key opens one world.";
/// Why the routes of a server backup have no entry.
const ADMIN_WORK: &str = "Server administration, signed in with a password only.";
/// Why the routes about a login or an account have no entry.
const ACCOUNT: &str = "It is about a person's own login or account.";
/// Why the routes that make or remove whole worlds have no entry.
const WORLDS: &str = "It makes, lists, removes or moves whole worlds, and a key opens one.";
/// Why the routes that write a document have no entry.
const INTENT: &str = "The command intent does this.";

/// The routes with no entry on purpose: method, path, reason.
const LEFT_OUT: &[(&str, &str, &str)] = &[
    ("GET", "{prefix}/", "It is the page itself."),
    (
        "GET",
        "/modules/{id}/{*path}",
        "A browser loads the code of a module here.",
    ),
    ("GET", "/health", "It says that the server runs."),
    ("GET", "/api/config", SERVER),
    ("GET", "/ws", "It is the socket the messages come through."),
    (
        "CONNECT",
        "/ws",
        "It is the socket the messages come through.",
    ),
    (
        "ANY",
        "/api/worlds/{id}/mcp",
        "It is the door the tools are called through.",
    ),
    ("GET", "/api/debug/rooms", SERVER),
    ("GET", "/api/admin/tls", SERVER),
    ("GET", "/api/admin/portmap", SERVER),
    ("PUT", "/api/admin/portmap", SERVER),
    ("GET", "/api/admin/trash", SERVER),
    ("POST", "/api/admin/trash/empty", SERVER),
    ("DELETE", "/api/admin/trash/{entry_id}", SERVER),
    ("POST", "/api/users", SERVER),
    ("GET", "/api/users", SERVER),
    ("DELETE", "/api/users/{id}", SERVER),
    ("POST", "/api/users/{id}/password", SERVER),
    ("GET", "/api/admin/backups", ADMIN_WORK),
    ("POST", "/api/admin/backups", ADMIN_WORK),
    ("POST", "/api/admin/backups/{id}/restore", ADMIN_WORK),
    ("DELETE", "/api/admin/backups/{id}", ADMIN_WORK),
    ("GET", "/api/me", ACCOUNT),
    ("GET", "/api/me/ui-state", ACCOUNT),
    ("PUT", "/api/me/ui-state", ACCOUNT),
    ("GET", "/api/me/agent-keys", ACCOUNT),
    ("POST", "/api/me/agent-keys", ACCOUNT),
    ("DELETE", "/api/me/agent-keys/{id}", ACCOUNT),
    ("POST", "/api/account/password", ACCOUNT),
    ("PUT", "/api/account/profile", ACCOUNT),
    ("PUT", "/api/account/avatar", ACCOUNT),
    ("DELETE", "/api/account/avatar", ACCOUNT),
    ("POST", "/api/login", ACCOUNT),
    ("POST", "/api/logout", ACCOUNT),
    ("POST", "/api/setup", ACCOUNT),
    ("POST", "/api/invites/accept", ACCOUNT),
    ("POST", "/api/worlds", WORLDS),
    ("GET", "/api/worlds", WORLDS),
    ("DELETE", "/api/worlds/{id}", WORLDS),
    ("POST", "/api/worlds/{id}/export", WORLDS),
    ("POST", "/api/worlds/import", WORLDS),
    ("POST", "/api/worlds/{id}/documents", INTENT),
    ("PATCH", "/api/documents/{id}", INTENT),
    ("DELETE", "/api/documents/{id}", INTENT),
    (
        "GET",
        "/api/worlds/{id}/members/{user}/avatar",
        "It is the picture beside a member's name.",
    ),
    (
        "PUT",
        "/api/assets/uploads/{id}/{offset}",
        "A program sends the parts of a large file here with plain requests.",
    ),
];

/// The method and path of every `.route(` call in the source text of a router.
fn routes_in(source: &str) -> Vec<(String, String)> {
    let code: String = source
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .flat_map(|line| [line, "\n"])
        .collect();
    let mut found = Vec::new();
    for call in code.split(".route(").skip(1) {
        let mut depth = 1;
        let end = call.find(|c| {
            depth += match c {
                '(' => 1,
                ')' => -1,
                _ => 0,
            };
            depth == 0
        });
        let call = &call[..end.expect("a call has an end")];
        let path = call.split('"').nth(1).expect("a route has a path");
        for (function, method) in METHODS {
            let declares = call.match_indices(&format!("{function}(")).any(|(at, _)| {
                let before = call[..at].chars().next_back();
                !before.is_some_and(|c| c.is_alphanumeric() || c == '_' || c == ':')
            });
            if declares {
                found.push((method.to_string(), path.to_string()));
            }
        }
    }
    found
}

#[test]
fn the_reader_sees_every_kind_of_declaration() {
    let source = r#"
        Router::new()
            .route("/one", get(home))
            // .route("/none", get(home))
            .route("/two", post(things::create).get(things::list))
            .route(
                "/lines/{id}",
                delete(things::delete).layer(agents_in(WorldFrom::PathId)),
            )
            .route("/layer", put(store).layer(DefaultBodyLimit::max(get_limit())))
    "#;
    let expected = [
        ("GET", "/one"),
        ("GET", "/two"),
        ("POST", "/two"),
        ("DELETE", "/lines/{id}"),
        ("PUT", "/layer"),
    ];
    assert_eq!(
        routes_in(source),
        expected.map(|(method, path)| (method.to_string(), path.to_string()))
    );
}

#[test]
fn every_route_has_an_entry_or_a_reason() {
    let exist: BTreeSet<_> = routes_in(include_str!("../../http/mod.rs"))
        .into_iter()
        .collect();
    let owned = |(method, path): (&str, &str)| (method.to_string(), path.to_string());
    let offered: Vec<_> = entries()
        .flat_map(|e| e.routes)
        .map(|r| owned(*r))
        .collect();
    let left_out: Vec<_> = LEFT_OUT.iter().map(|(m, p, _)| owned((m, p))).collect();
    let named: Vec<_> = offered.into_iter().chain(left_out).collect();
    let once: BTreeSet<_> = named.iter().cloned().collect();
    assert_eq!(once.len(), named.len(), "a route is named twice: {named:?}");

    let missing: Vec<_> = exist.difference(&once).collect();
    assert!(missing.is_empty(), "no entry and no reason: {missing:?}");
    let gone: Vec<_> = once.difference(&exist).collect();
    assert!(
        gone.is_empty(),
        "named, and there is no such route: {gone:?}"
    );
}
