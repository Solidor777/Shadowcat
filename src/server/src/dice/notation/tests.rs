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

/// The dice notation guide page, compiled in so its examples are the ones tested.
const GUIDE_PAGE: &str = include_str!("../../../../../docs/site/guides/dice-notation.md");

/// Every example in the last column of the guide's forms table.
fn guide_examples() -> Vec<&'static str> {
    GUIDE_PAGE
        .lines()
        .filter(|line| line.starts_with("| "))
        .filter_map(|line| {
            let cell = line
                .trim_end()
                .trim_end_matches('|')
                .rsplit('|')
                .next()?
                .trim();
            cell.strip_prefix('`')?.strip_suffix('`')
        })
        .collect()
}

#[test]
fn every_guide_example_parses() {
    let examples = guide_examples();
    assert!(examples.len() > 20, "the table's examples were not found");
    for example in examples {
        parse(example, total_ctx()).unwrap_or_else(|e| panic!("{example:?}: {e}"));
    }
    // `t<N>` as a per-die target needs success counting.
    let success_ctx = ParseContext {
        mode: ModeKind::SuccessCount,
        direction: total_ctx().direction,
    };
    parse("5d10t7", success_ctx).unwrap();
}

/// Rolls and evaluates `input` on seed 1 under the total-mode context.
fn evaluate_on_seed(input: &str, ctx: ParseContext) -> crate::dice::outcome::RollOutcome {
    let spec = parse(input, ctx).unwrap();
    let mut rng = crate::dice::rng::NoiseRng::from_seed(1);
    let raws = crate::dice::eval::roll(&spec, &mut rng);
    crate::dice::eval::evaluate(&spec, &raws)
}

#[test]
fn the_guide_states_what_division_and_the_rounding_functions_do() {
    assert!(guide_examples().contains(&"ceil(7/2)"));
    // Inside a rounding function `/` keeps its fraction; outside one it drops the remainder.
    for (input, total) in [
        ("ceil(7/2)", 4),
        ("floor(7/2)", 3),
        ("round(7/2)", 4),
        ("round(10/3)", 3),
        ("floor(max(7/2,1))", 3),
        ("floor(-7/2)", -4),
        ("round(-7/2)", -4),
        ("ceil(1d1/2)+1", 2),
        ("7/2", 3),
        ("7/0", 0),
    ] {
        assert_eq!(evaluate_on_seed(input, total_ctx()).total, total, "{input}");
    }
}

#[test]
fn a_success_counting_roll_names_the_arithmetic_it_ignores() {
    let success_ctx = ParseContext {
        mode: ModeKind::SuccessCount,
        direction: total_ctx().direction,
    };
    assert_eq!(
        ignored_in_total("5d10cs>=7+3", total_ctx()).unwrap(),
        vec!["+"]
    );
    assert_eq!(
        ignored_in_total("max(5d10t7*2, 1d6)", success_ctx).unwrap(),
        vec!["max", "*"]
    );
    assert!(ignored_in_total("5d10cs>=7", total_ctx())
        .unwrap()
        .is_empty());
}

#[test]
fn a_success_counting_roll_ignores_arithmetic_and_functions() {
    let plain = evaluate_on_seed("6d10cs>=7", total_ctx()).successes;
    assert!(plain.is_some());
    for input in ["6d10cs>=7+3", "6d10cs>=7*0", "max(6d10cs>=7, 1d6)"] {
        assert_eq!(
            evaluate_on_seed(input, total_ctx()).successes,
            plain,
            "{input}"
        );
    }
}
