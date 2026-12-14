use super::*;

#[test]
fn now_millis_is_positive_and_monotone_enough() {
    let a = now_millis();
    let b = now_millis();
    assert!(a > 0 && b >= a);
}
