//! Tests of the key form.

use super::keys::{matches, mint, parse};

#[test]
fn a_minted_key_parses_back_to_its_id_and_matches_its_hash() {
    let new = mint();
    let (id, secret) = parse(&new.key).expect("a minted key parses");
    assert_eq!(id, new.id);
    assert!(matches(secret, &new.secret_hash));
    assert!(!matches(&"0".repeat(64), &new.secret_hash));
}

#[test]
fn only_the_minted_form_parses() {
    let key = mint().key;
    let longer = format!("{key}0");
    let bare = key.trim_start_matches("sck_");
    let upper = key.to_uppercase();
    let wrong = [
        "",
        "sck_",
        "sck__",
        bare,
        &longer,
        &key[..key.len() - 1],
        &upper,
    ];
    for text in wrong {
        assert!(parse(text).is_none(), "{text} is not a key");
    }
}
