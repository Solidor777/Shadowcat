//! This module scores a roll in `Mode::SuccessCount`.
//!
//! `evaluate_success` is the entry point.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::BTreeMap;

use crate::dice::eval::classify;
use crate::dice::eval::crit;
use crate::dice::eval::expertise;
use crate::dice::outcome::{RawRoll, RollOutcome};
use crate::dice::spec::{RollSpec, SuccessConfig};

/// Pool aggregation: count kept dice satisfying `cfg.success`, then fold each kept
/// die's crit event (`cfg.crit_success`/`cfg.crit_fail`) into net successes and the
/// positive/negative counters. Pools ALL kept records across every group —
/// SuccessCount mode ignores the AST arithmetic. Net successes and the counters sum exactly in
/// `i64` and clamp to the `i32` range once; net successes also clamp at 0 unless
/// `cfg.crit_fail.allow_negative` opts out of that clamp.
///
/// `required_successes`/`tiers` classify over `net - req` via the shared
/// `eval::classify`. Unlike Total mode, this margin is NOT run through
/// `oriented_margin`/direction: more successes is always better, and `direction`
/// was already applied per-die inside `crit::score_die`.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::eval::success::evaluate_success;
/// use shadowcat::dice::eval::roll;
/// use shadowcat::dice::notation::{parse, ModeKind, ParseContext};
/// use shadowcat::dice::rng::NoiseRng;
/// use shadowcat::dice::spec::{Direction, Mode};
///
/// let ctx = ParseContext { mode: ModeKind::SuccessCount, direction: Direction::HighWins };
/// let spec = parse("5d10cs>=7", ctx).unwrap();
/// let mut rng = NoiseRng::from_seed(42);
/// let raws = roll(&spec, &mut rng);
/// let Mode::SuccessCount(cfg) = &spec.mode else { unreachable!() };
/// let outcome = evaluate_success(&spec, cfg, &raws);
/// // Net successes never go negative without an explicit crit_fail::allow_negative.
/// assert!(outcome.successes.unwrap() >= 0);
/// assert_eq!(outcome.records.len(), 5);
/// ```
pub fn evaluate_success(spec: &RollSpec, cfg: &SuccessConfig, raws: &RawRoll) -> RollOutcome {
    let mut records = raws.records.clone();
    if cfg.expertise > 0 {
        expertise::allocate(spec.direction, cfg, raws, &mut records);
    }
    // Pool sums accumulate in i64 and clamp to i32 once at the end, so the result does not depend
    // on die order.
    let mut raw_net = 0i64;
    let (mut pos, mut neg) = (0i64, 0i64);
    let (mut crit_s, mut crit_f) = (0i32, 0i32);
    let mut symbol_counts: BTreeMap<crate::dice::spec::Symbol, i32> = BTreeMap::new();
    for r in records.iter_mut().filter(|r| r.kept) {
        for s in &r.symbols {
            *symbol_counts.entry(s.clone()).or_insert(0) += 1;
        }
        let scored = crit::score_die_net(spec.direction, cfg, r.value, &r.symbols);
        raw_net += scored.net();
        let dc = scored.crit;
        r.crit_success = dc.is_success;
        r.crit_fail = dc.is_fail;
        if dc.is_success {
            crit_s += 1;
        }
        if dc.is_fail {
            crit_f += 1;
        }
        pos += i64::from(dc.positive_counter);
        neg += i64::from(dc.negative_counter);
    }
    let allow_neg = cfg
        .crit_fail
        .as_ref()
        .map(|c| c.allow_negative)
        .unwrap_or(false);
    let net = clamp_i32(if allow_neg { raw_net } else { raw_net.max(0) });
    let total: i64 = records
        .iter()
        .filter(|r| r.kept)
        .map(|r| r.value as i64)
        .sum();
    let (pass, margin, tier_label, tier_value) = match cfg.required_successes {
        None => (None, None, None, None),
        Some(req) => {
            // Direction is NOT applied here: more successes is always better.
            let m = i64::from(net) - i64::from(req);
            let c = classify::classify(m, &cfg.tiers);
            (c.pass, Some(m), c.tier_label, c.tier_value)
        }
    };
    RollOutcome {
        total,
        records,
        successes: Some(net),
        pass,
        margin,
        target: cfg.required_successes.map(i64::from),
        tier_label,
        tier_value,
        crit_successes: crit_s,
        crit_fails: crit_f,
        positive_counter: clamp_i32(pos),
        negative_counter: clamp_i32(neg),
        symbol_counts,
        // SuccessCount ignores the AST arithmetic entirely (pools dice by
        // group membership, not by expression structure), so there is no
        // notion of a "labeled Const term" here — always empty, mirroring
        // how this mode never threads a Const's label into by_label either.
        labeled_consts: Vec::new(),
    }
}

/// Clamps an exact pool sum to the `i32` range of `RollOutcome`'s counters and successes.
fn clamp_i32(v: i64) -> i32 {
    v.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
}

#[cfg(test)]
mod tests;
