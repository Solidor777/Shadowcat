use super::*;

fn no_debug_artifacts(s: &str) -> bool {
    !s.contains('{') && !s.contains("Some(") && !s.contains("None")
}

#[test]
fn every_parse_error_variant_displays_without_debug_artifacts() {
    // Iterate every variant explicitly (including realistic `Unexpected`/
    // `Trailing` payloads, since those two wrap free text built at their
    // construction sites via `Token`'s Display, not this impl).
    let variants: Vec<ParseError> = vec![
        ParseError::Empty,
        ParseError::Unexpected("expected a number, found the number 5".to_string()),
        ParseError::Trailing("the number 5".to_string()),
        ParseError::InvalidDieSides(0),
        ParseError::DuplicateSuccessRule,
        ParseError::DuplicateExpertise,
        ParseError::DuplicateRequiredSuccesses,
        ParseError::EmptyLabel,
        ParseError::UnterminatedLabel,
        ParseError::InvalidLabelChar,
        ParseError::DuplicateCritSuccess,
        ParseError::DuplicateCritFail,
        ParseError::TooDeeplyNested,
        ParseError::DuplicateClamp,
        ParseError::BestOfRequiresTwoArgs,
    ];
    assert_eq!(
        variants.len(),
        15,
        "update this test if a ParseError variant is added or removed"
    );
    for v in variants {
        let rendered = v.to_string();
        assert!(
            no_debug_artifacts(&rendered),
            "variant {v:?} rendered debug artifacts: {rendered:?}"
        );
    }
}

#[test]
fn real_parse_failures_render_without_debug_artifacts() {
    let inputs = [
        "4d6 @ 2",                  // lexer: unexpected character
        "2d6 2d6",                  // trailing input
        "4d",                       // expect_int: missing sides
        "(1d4+1",                   // expect ')'
        "4d6xyz",                   // unknown modifier
        "6d6r",                     // cmp_target_required
        "café",                     // non-ASCII
        "999999999999999999999999", // invalid number literal
        "min(3)",                   // fn_call: wrong arity
        "foo(3)",                   // fn_call: unknown function name
        "4d6cs>=4rs2rs3",           // duplicate rs
        "4d6cs>=4xs5xs6",           // duplicate xs
        "4d6mn1mn2",                // duplicate clamp
        "4d6cse cso",               // duplicate success rule
    ];
    for input in inputs {
        let err = parse(input, ParseContext::default())
            .expect_err("expected a parse error for malformed input");
        let rendered = err.to_string();
        assert!(
            no_debug_artifacts(&rendered),
            "input {input:?} produced debug artifacts: {rendered:?}"
        );
    }
}

/// A total-mode context: the default one.
fn total_ctx() -> ParseContext {
    ParseContext::default()
}

#[test]
fn total_mode_reports_the_success_only_tokens_it_drops() {
    assert_eq!(
        ignored_in_total("4d6e2rs3", total_ctx()).unwrap(),
        vec!["e", "rs"]
    );
    assert_eq!(
        ignored_in_total("4d6xf1xs6e1rs2", total_ctx()).unwrap(),
        vec!["e", "rs", "xs", "xf"]
    );
}

#[test]
fn a_success_counting_roll_ignores_nothing() {
    assert!(ignored_in_total("4d6cs>=5e2", total_ctx())
        .unwrap()
        .is_empty());
    let success_ctx = ParseContext {
        mode: ModeKind::SuccessCount,
        direction: total_ctx().direction,
    };
    assert!(ignored_in_total("4d6t5rs2", success_ctx)
        .unwrap()
        .is_empty());
}

#[test]
fn a_total_roll_without_those_tokens_ignores_nothing() {
    assert!(ignored_in_total("4d6kh3", total_ctx()).unwrap().is_empty());
}

#[test]
fn a_malformed_roll_reports_its_parse_error() {
    assert_eq!(
        ignored_in_total("4d", total_ctx()),
        parse("4d", total_ctx()).map(|_| vec![])
    );
}

/// Every example on the dice notation guide page, with the ambient mode it needs.
const GUIDE_EXAMPLES: [&str; 27] = [
    "3d8",
    "(1d8+2)*2",
    "4d6kh3",
    "5d6dl1",
    "4d6r<=1",
    "4d6ro<=2",
    "3d6!",
    "3d6!!",
    "3d10!p>=9",
    "4d6mn2mx5",
    "6d10cs>=7",
    "6d10cf<=1",
    "6d10cse",
    "1d20t15",
    "6d10cs>=7e2",
    "6d10cs>=7rs3",
    "6d10cs>=7xs10",
    "6d10cs>=7xf1",
    "1d20t15tr5[Great]",
    "2d6[fire]+3[bonus]",
    "floor(7/2)",
    "max(1d6, 1d8)",
    "best(1d20, 1d20)",
    "2d6+3",
    "4d6dh1",
    "6d10cso",
    "ceil(7/2)+round(7/2)+abs(1d6-1d8)+min(1d6, 1d8)",
];

#[test]
fn every_guide_example_parses() {
    for example in GUIDE_EXAMPLES {
        parse(example, total_ctx()).unwrap_or_else(|e| panic!("{example:?}: {e}"));
    }
    // `t<N>` as a per-die target needs success counting.
    let success_ctx = ParseContext {
        mode: ModeKind::SuccessCount,
        direction: total_ctx().direction,
    };
    parse("5d10t7", success_ctx).unwrap();
}
