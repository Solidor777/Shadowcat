//! This module defines the canonical roll-parameter types.
//!
//! They are the `Expr` AST and its dice groups, `Mode` with its `TotalConfig` and `SuccessConfig`,
//! and the crit and tier configuration.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use serde::{Deserialize, Serialize};

/// Stable identity of a rolled die within one roll; lets `recalculate` target a subset.
pub type DieId = u32;

/// A single face of a `DieKind::Faces` die. `value` is `Some` for a face that
/// participates numerically (ordering, totals); `None` for a face whose only
/// payload is `symbols`. A `Faces` die is "ordered" (see `eval::classify` /
/// `is_ordered`) iff EVERY face has `value: Some`.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::Face;
/// let numeric = Face { value: Some(3), symbols: vec![] };
/// assert_eq!(numeric.value, Some(3));
/// let symbolic = Face { value: None, symbols: vec!["triumph".to_string()] };
/// assert_eq!(symbolic.value, None);
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct Face {
    /// Numeric worth, or `None` for a symbols-only face (makes the die
    /// unordered — see `DieKind::is_ordered`).
    #[serde(default)]
    pub value: Option<i32>,
    /// Opaque tags this face contributes (system-defined meaning).
    pub symbols: Vec<Symbol>,
}

/// An opaque tag on a `Face`; the system assigns meaning (e.g. Genesys "triumph").
pub type Symbol = String;

/// A die's face space. `Numeric`: an ordered inclusive range. `Faces`: an
/// explicit, possibly-unordered, possibly-symbolic list.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::{DieKind, Face};
/// let d6 = DieKind::Numeric { min: 1, max: 6 };
/// assert!(d6.is_ordered());
/// let coin = DieKind::Faces {
///     faces: vec![
///         Face { value: Some(1), symbols: vec![] },
///         Face { value: Some(0), symbols: vec![] },
///     ],
/// };
/// assert!(coin.validate().is_ok());
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub enum DieKind {
    /// An ordered inclusive integer range.
    Numeric {
        /// Lowest face value.
        min: i32,
        /// Highest face value (inclusive).
        max: i32,
    },
    /// An explicit face list (possibly unordered/symbolic).
    Faces {
        /// The faces, uniformly sampled; must be non-empty (`validate`).
        faces: Vec<Face>,
    },
}

/// Construction-time validation error for a `DieKind`. `Numeric` has no
/// invalid state representable by this type (`sides >= 1` is enforced by the notation parser,
/// which returns `ParseError::InvalidDieSides` before it builds `Numeric { min: 1, max: sides }`).
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::{DieKind, DieKindError};
/// let err = DieKind::Faces { faces: vec![] }.validate().unwrap_err();
/// assert_eq!(err, DieKindError::EmptyFaces);
/// ```
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DieKindError {
    /// `Faces { faces: [] }` — `roll_uniform(0, faces.len() - 1)` requires a
    /// non-degenerate range; `roll_uniform` only `debug_assert!`s this (a
    /// no-op in release). The notation parser does not construct `Faces`;
    /// `chat::rolls::validate_pre_roll` calls
    /// `DieKind::validate()` on every parsed group before rolling, so this is
    /// the enforcement point at the untrusted-wire boundary.
    EmptyFaces,
}

impl DieKind {
    /// Construction-time check: rejects an empty `Faces` list (see
    /// `DieKindError::EmptyFaces`); `Numeric` always passes.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::dice::spec::DieKind;
    /// assert!(DieKind::Numeric { min: 1, max: 6 }.validate().is_ok());
    /// assert!(DieKind::Faces { faces: vec![] }.validate().is_err());
    /// ```
    pub fn validate(&self) -> Result<(), DieKindError> {
        match self {
            DieKind::Numeric { .. } => Ok(()),
            DieKind::Faces { faces } => {
                if faces.is_empty() {
                    Err(DieKindError::EmptyFaces)
                } else {
                    Ok(())
                }
            }
        }
    }

    /// A die participates in value-based operations (fold-into-total, keep/drop,
    /// comparator explode/reroll) iff its faces have a defined ordering.
    /// `Numeric` is always ordered. `Faces` is ordered iff EVERY face has
    /// `value: Some` — a single unordered face makes the whole die unrankable
    /// against a valued sibling.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::dice::spec::{DieKind, Face};
    /// assert!(DieKind::Numeric { min: 1, max: 20 }.is_ordered());
    /// let symbolic = DieKind::Faces {
    ///     faces: vec![Face { value: None, symbols: vec!["success".to_string()] }],
    /// };
    /// assert!(!symbolic.is_ordered());
    /// ```
    pub fn is_ordered(&self) -> bool {
        match self {
            DieKind::Numeric { .. } => true,
            DieKind::Faces { faces } => faces.iter().all(|f| f.value.is_some()),
        }
    }
}

/// A binary comparison operator used by explode/reroll triggers and success
/// rules. Defaults to `Gte` (the common "meets or beats" reading).
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::Comparator;
/// assert_eq!(Comparator::default(), Comparator::Gte);
/// assert!(Comparator::Gt.test(10, 5));
/// assert!(!Comparator::Lt.test(10, 5));
/// ```
#[derive(
    Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, schemars::JsonSchema,
)]
pub enum Comparator {
    /// `value == target`.
    Eq,
    /// `value != target`.
    Ne,
    /// `value > target`.
    Gt,
    /// `value < target`.
    Lt,
    /// `value >= target` (the default).
    #[default]
    Gte,
    /// `value <= target`.
    Lte,
}

impl Comparator {
    /// Apply the comparison: `value <op> target`.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::dice::spec::Comparator;
    /// assert!(Comparator::Gte.test(7, 7));
    /// assert!(!Comparator::Lt.test(7, 7));
    /// ```
    pub fn test(self, value: i32, target: i32) -> bool {
        match self {
            Comparator::Eq => value == target,
            Comparator::Ne => value != target,
            Comparator::Gt => value > target,
            Comparator::Lt => value < target,
            Comparator::Gte => value >= target,
            Comparator::Lte => value <= target,
        }
    }
}

/// Which parity of a die's derived value counts as a success (`SuccessRule::Parity`).
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::Parity;
/// assert!(Parity::Even.test(4));
/// assert!(!Parity::Even.test(3));
/// assert!(Parity::Odd.test(3));
/// ```
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub enum Parity {
    /// The value is even.
    Even,
    /// The value is odd.
    Odd,
}

impl Parity {
    /// Whether `value` has this parity. Uses `rem_euclid`, which always returns a result in
    /// `0..2`; the `%` operator keeps the dividend's sign (`-3 % 2 == -1`), so a negative odd
    /// value would match neither `== 0` nor `== 1` and be scored as no parity at all.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::dice::spec::Parity;
    /// assert!(Parity::Odd.test(-3));
    /// assert!(Parity::Even.test(-4));
    /// assert!(Parity::Even.test(0));
    /// ```
    pub fn test(self, value: i32) -> bool {
        let remainder = value.rem_euclid(2);
        match self {
            Parity::Even => remainder == 0,
            Parity::Odd => remainder == 1,
        }
    }
}

/// How an explode trigger spawns/merges extra rolls.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::ExplodeKind;
/// let kind = ExplodeKind::Penetrate;
/// assert_eq!(kind, ExplodeKind::Penetrate);
/// assert_ne!(kind, ExplodeKind::Standard);
/// ```
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub enum ExplodeKind {
    /// Roll an extra die per trigger; each extra can itself trigger.
    Standard,
    /// Add the extra roll into the same die's value (one combined result).
    Compound,
    /// Standard, but each successive extra die is reduced by 1.
    Penetrate,
}

/// One dice-group modifier. Applied in `DiceGroup.modifiers` vec order:
/// reroll/explode alter the die set, keep/drop select from it.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::GroupModifier;
/// let modifier = GroupModifier::KeepHighest(3);
/// assert!(matches!(modifier, GroupModifier::KeepHighest(n) if n == 3));
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub enum GroupModifier {
    /// Keep only the N highest dice.
    KeepHighest(u32),
    /// Keep only the N lowest dice.
    KeepLowest(u32),
    /// Drop the N highest dice.
    DropHighest(u32),
    /// Drop the N lowest dice.
    DropLowest(u32),
    /// Roll extra dice while the trigger fires.
    Explode {
        /// Standard/compound/penetrating behavior.
        kind: ExplodeKind,
        /// Trigger comparison operator.
        comp: Comparator,
        /// Trigger threshold the die value is compared against.
        target: i32,
    },
    /// Re-roll dice matching the trigger.
    Reroll {
        /// Trigger comparison operator.
        comp: Comparator,
        /// Trigger threshold.
        target: i32,
        /// Re-roll at most once per die (`ro`) instead of repeatedly (`r`).
        once: bool,
    },
    /// Clamp every kept die's derived `value` (never its `natural`) into `min..=max`. Either
    /// bound may be absent; a floor and a ceiling are one joint constraint, so notation folds
    /// `mn<N>` and `mx<N>` into a single modifier. Both bounds `None` is a no-op, and when
    /// `min > max` the ceiling wins (`chat::rolls` refuses that pair from untrusted notation
    /// with `RollError::InvalidClamp`).
    Clamp {
        /// Lowest value a die may keep, when set.
        min: Option<i32>,
        /// Highest value a die may keep, when set.
        max: Option<i32>,
    },
}

/// One rolled dice group (`NdX` plus modifiers).
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::{DiceGroup, DieKind, GroupModifier};
/// let group = DiceGroup {
///     count: 4,
///     kind: DieKind::Numeric { min: 1, max: 6 },
///     modifiers: vec![GroupModifier::KeepHighest(3)],
///     label: Some("attack".to_string()),
/// };
/// assert_eq!(group.count, 4);
/// assert_eq!(group.modifiers.len(), 1);
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct DiceGroup {
    /// Number of base dice rolled.
    pub count: u32,
    /// The face space every die in the group shares.
    pub kind: DieKind,
    /// Applied in vec order: reroll/explode alter the die set, keep/drop select from it.
    pub modifiers: Vec<GroupModifier>,
    /// Optional tag propagated onto every `DieRecord` this group produces
    /// (including exploded/penetrated children). Orthogonal to mode.
    /// `RollOutcome::by_label`/`compare_labels` read this. `None` = unlabeled.
    #[serde(default)]
    pub label: Option<String>,
}

/// Arithmetic operator of an `Expr::Bin` node (Sum mode only).
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::BinOp;
/// let op = BinOp::Add;
/// assert_eq!(op, BinOp::Add);
/// assert_ne!(BinOp::Add, BinOp::Sub);
/// ```
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub enum BinOp {
    /// `lhs + rhs`.
    Add,
    /// `lhs - rhs`.
    Sub,
    /// `lhs * rhs`.
    Mul,
    /// `lhs / rhs` — integer division (the remainder is dropped) except inside
    /// `floor`/`ceil`/`round`, where the fraction is kept; a zero divisor evaluates to 0
    /// (`eval::sum`'s `Div` arm — the parser does NOT reject `/0`).
    Div,
}

/// A math function name recognized by the `factor := ... | fn_call` grammar production.
/// `Floor`/`Ceil`/`Round`/`Abs` take EXACTLY 1 argument; `Min`/`Max` are variadic and take AT
/// LEAST 2 — checked at parse time (`dice::notation::parser::P::fn_call` via
/// `FnName::accepts_arg_count`), never at evaluation.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::FnName;
/// assert_eq!(FnName::Abs.arity(), 1);
/// assert_eq!(FnName::Max.arity(), 2);
/// assert!(FnName::Max.accepts_arg_count(4));
/// ```
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub enum FnName {
    /// Round toward negative infinity.
    Floor,
    /// Round toward positive infinity.
    Ceil,
    /// Round to nearest, a half going away from zero. `/` keeps its fraction inside
    /// `floor`/`ceil`/`round` (and is exact, not a float). `crate::formula` takes a half
    /// away from zero too; the two implementations share no code.
    Round,
    /// Absolute value.
    Abs,
    /// The lesser of two arguments.
    Min,
    /// The greater of two arguments.
    Max,
}

impl FnName {
    /// The MINIMUM argument count this function requires. For `Floor`/`Ceil`/`Round`/`Abs`
    /// this is also the maximum (exact arity); for `Min`/`Max` it is a floor only — see
    /// `accepts_arg_count` for the full admissibility rule
    /// `dice::notation::parser` checks against at parse time. `Expr::Call` itself carries no
    /// arity guarantee once constructed.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::dice::spec::FnName;
    /// assert_eq!(FnName::Floor.arity(), 1);
    /// assert_eq!(FnName::Min.arity(), 2);
    /// ```
    pub fn arity(self) -> usize {
        match self {
            FnName::Floor | FnName::Ceil | FnName::Round | FnName::Abs => 1,
            FnName::Min | FnName::Max => 2,
        }
    }

    /// Whether `count` arguments are admissible for this function. `Floor`/`Ceil`/`Round`/
    /// `Abs` require EXACTLY `arity()`; `Min`/`Max` are variadic and require AT LEAST
    /// `arity()` — the sole admissibility check `dice::notation::parser::P::fn_call` applies,
    /// so a fixed-arity/variadic decision made here is never re-decided at the call site.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::dice::spec::FnName;
    /// assert!(!FnName::Floor.accepts_arg_count(2));
    /// assert!(FnName::Min.accepts_arg_count(2));
    /// assert!(FnName::Min.accepts_arg_count(5));
    /// assert!(!FnName::Min.accepts_arg_count(1));
    /// ```
    pub fn accepts_arg_count(self, count: usize) -> bool {
        match self {
            FnName::Floor | FnName::Ceil | FnName::Round | FnName::Abs => count == self.arity(),
            FnName::Min | FnName::Max => count >= self.arity(),
        }
    }
}

/// A constant term. Mirrors `DiceGroup.label` exactly: an optional tag for
/// chat-embed display only. A bare constant has no dice pool, so `label` is
/// NEVER threaded into `RollOutcome::by_label`/`compare_labels` — those are
/// SuccessCount-mode dice-pool comparison features; a labeled `Const` is purely
/// a Sum-mode display/provenance decoration (see `RollOutcome::labeled_consts`).
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::ConstTerm;
/// let term = ConstTerm { value: 3, label: Some("dex".to_string()) };
/// assert_eq!(term.value, 3);
/// assert_eq!(term.label.as_deref(), Some("dex"));
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct ConstTerm {
    /// The constant's numeric value.
    pub value: i32,
    /// Display-only tag (see the struct doc — never a pool-comparison label).
    #[serde(default)]
    pub label: Option<String>,
}

/// Roll expression AST. Sum mode folds this to a total; SuccessCount mode ignores
/// the arithmetic and pools the dice reachable from `Dice` nodes.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::notation::{parse, ParseContext};
/// use shadowcat::dice::spec::Expr;
/// let spec = parse("1d6+2", ParseContext::default()).unwrap();
/// assert!(matches!(spec.expr, Expr::Bin { .. }));
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub enum Expr {
    /// A rolled dice group.
    Dice(DiceGroup),
    /// A constant term.
    Const(ConstTerm),
    /// A binary arithmetic node.
    Bin {
        /// The operator.
        op: BinOp,
        /// Left operand.
        lhs: Box<Expr>,
        /// Right operand.
        rhs: Box<Expr>,
    },
    /// Unary negation.
    Neg(Box<Expr>),
    /// A math function call (`floor`/`ceil`/`round`/`abs`/`min`/`max`), reached only via the
    /// `factor := ... | fn_call` grammar production. `eval::sum::fold` and
    /// `eval::roll_expr` both recurse through `args` in left-to-right order, threading the
    /// SAME group-index cursor sequentially through each argument — the same mechanism
    /// `Bin{lhs, rhs}` already uses for two children, generalized to N. A `Call` node itself
    /// introduces no new dice groups and consumes no group-index slots beyond what its
    /// arguments consume.
    Call {
        /// Which function.
        name: FnName,
        /// Evaluated argument expressions, left-to-right; length is checked against
        /// `name.accepts_arg_count()` at parse time.
        args: Vec<Expr>,
    },
    /// `best(a, b, ...)`: every branch rolls, and the branch whose own total is best under
    /// `RollSpec::direction` (greatest for `HighWins`, smallest for `LowWins`; a tie goes to the
    /// leftmost) supplies this node's value. Every die of a losing branch is marked
    /// `kept: false` with `DieRecord::best_of_branch` set at `evaluate` time, never at `roll`
    /// time, so `evaluate` stays pure over the stored `RawRoll`. Total mode only (a
    /// `SuccessCount` roll pools dice ignoring the arithmetic, so a best total has no meaning
    /// there). Branches consume group-index slots left to right exactly like `Call`'s arguments.
    /// At least two branches; the parser enforces it.
    BestOf(Vec<Expr>),
}

/// SuccessCount dimension 1: the per-die predicate a die must satisfy to score
/// a success. Defaults to `Numeric` (comp: Gte, target: 0) so any `Default`- or
/// serde-defaulted `SuccessConfig` never silently becomes symbol-driven.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::{Comparator, SuccessRule};
/// assert_eq!(SuccessRule::default(), SuccessRule::Numeric { comp: Comparator::Gte, target: 0 });
/// let symbolic = SuccessRule::HasSymbol("success".to_string());
/// assert_ne!(symbolic, SuccessRule::default());
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub enum SuccessRule {
    /// A die succeeds when its value passes the comparison.
    Numeric {
        /// Comparison operator.
        comp: Comparator,
        /// Threshold the die value is compared against.
        target: i32,
    },
    /// A die succeeds when any kept face carries this symbol.
    HasSymbol(Symbol),
    /// A die succeeds when its derived value has this parity.
    Parity(Parity),
}

impl Default for SuccessRule {
    // `#[derive(Default)]`'s `#[default]` attribute only supports a unit
    // (fieldless) enum variant; `Numeric` carries fields, so this is hand-written.
    fn default() -> Self {
        SuccessRule::Numeric {
            comp: Comparator::default(),
            target: 0,
        }
    }
}

/// Which end of a margin/comparison is "better". `HighWins` (default): a higher
/// total/success-count beats a lower one. `LowWins`: the inverse (e.g. roll-under
/// systems). Global to `RollSpec` — orients every margin/tier/crit computation.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::eval::classify::oriented_margin;
/// use shadowcat::dice::spec::Direction;
/// assert_eq!(Direction::default(), Direction::HighWins);
/// assert_eq!(oriented_margin(Direction::LowWins, 3, 10), 7);
/// ```
#[derive(
    Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, schemars::JsonSchema,
)]
pub enum Direction {
    /// Higher totals/success counts are better (the default).
    #[default]
    HighWins,
    /// Lower is better (roll-under systems).
    LowWins,
}

/// One rung of a classification ladder, evaluated on an oriented margin
/// (higher = better). `margin_offset` is the threshold the margin must reach.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::eval::classify::classify;
/// use shadowcat::dice::spec::Tier;
/// let tiers = vec![Tier { margin_offset: 0, label: Some("hit".to_string()), tier_value: Some(1) }];
/// let c = classify(2, &tiers);
/// assert_eq!(c.tier_label.as_deref(), Some("hit"));
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct Tier {
    /// Oriented-margin threshold this rung requires. Unique per ladder
    /// (`validate_tiers` refuses duplicates — a tie would be nondeterministic).
    pub margin_offset: i32,
    /// Display label for the rung.
    #[serde(default)]
    pub label: Option<String>,
    /// System-defined numeric payload for the rung.
    #[serde(default)]
    pub tier_value: Option<i32>,
}

/// What makes a die's crit event fire. `AtLeast` is direction-aware: it flips
/// under `LowWins`. `HasSymbol` is direction-INSENSITIVE — a symbol is present
/// or absent, there is no "better end" to flip.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::CritTrigger;
/// let trigger = CritTrigger::AtLeast(6);
/// assert_eq!(trigger, CritTrigger::AtLeast(6));
/// let symbol_trigger = CritTrigger::HasSymbol("triumph".to_string());
/// assert_ne!(symbol_trigger, trigger);
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub enum CritTrigger {
    /// Fires at-or-past this die value (orientation-flipped under `LowWins`).
    AtLeast(i32),
    /// Fires when the kept face carries this symbol (direction-insensitive).
    HasSymbol(Symbol),
}

/// A crit-success event (SuccessCount mode). Fires when a kept die's value or
/// symbols satisfy `trigger`. Adds `extra_successes` beyond the die's base
/// success and `positive_counter` to the positive tally.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::eval::crit::score_die;
/// use shadowcat::dice::spec::{CritSuccess, CritTrigger, Direction, SuccessConfig, SuccessRule, Comparator};
/// let cfg = SuccessConfig {
///     success: SuccessRule::Numeric { comp: Comparator::Gte, target: 4 },
///     required_successes: None,
///     tiers: vec![],
///     crit_success: Some(CritSuccess {
///         trigger: CritTrigger::AtLeast(6),
///         extra_successes: 1,
///         positive_counter: 1,
///     }),
///     crit_fail: None,
///     expertise: 0,
/// };
/// assert!(score_die(Direction::HighWins, 6, &[], &cfg).is_success);
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct CritSuccess {
    /// What fires the event.
    pub trigger: CritTrigger,
    /// Successes added beyond the die's base success.
    pub extra_successes: i32,
    /// Amount added to the positive counter tally.
    pub positive_counter: i32,
}

/// A crit-fail event (SuccessCount mode). Fires when a kept die's value or
/// symbols satisfy `trigger`. Subtracts `lost` from net successes (clamped at
/// 0 unless `allow_negative`) and adds `negative_counter`.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::eval::crit::score_die;
/// use shadowcat::dice::spec::{CritFail, CritTrigger, Direction, SuccessConfig, SuccessRule, Comparator};
/// let cfg = SuccessConfig {
///     success: SuccessRule::Numeric { comp: Comparator::Gte, target: 4 },
///     required_successes: None,
///     tiers: vec![],
///     crit_success: None,
///     crit_fail: Some(CritFail {
///         trigger: CritTrigger::AtLeast(1),
///         lost: 1,
///         negative_counter: 1,
///         allow_negative: false,
///     }),
///     expertise: 0,
/// };
/// assert!(score_die(Direction::HighWins, 1, &[], &cfg).is_fail);
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct CritFail {
    /// What fires the event.
    pub trigger: CritTrigger,
    /// Successes subtracted from the net count.
    pub lost: i32,
    /// Amount added to the negative counter tally.
    pub negative_counter: i32,
    /// Permit the net count to go below zero (else clamped at 0).
    pub allow_negative: bool,
}

/// Total-mode config: fold the expression to a total, optionally classify it.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::TotalConfig;
/// let cfg = TotalConfig { difficulty: Some(15), tiers: vec![] };
/// assert_eq!(cfg.difficulty, Some(15));
/// assert!(cfg.tiers.is_empty()); // empty tiers => default 2-rung pass/fail
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct TotalConfig {
    /// Margin reference; `None` => report the bare total, no classification.
    #[serde(default)]
    pub difficulty: Option<i32>,
    /// Ladder over `margin = oriented(total, difficulty)`. Empty => default 2-rung pass/fail.
    pub tiers: Vec<Tier>,
}

/// SuccessCount-mode config: count net successes across the pooled kept dice.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::spec::{Comparator, SuccessConfig, SuccessRule};
/// let cfg = SuccessConfig {
///     success: SuccessRule::Numeric { comp: Comparator::Gte, target: 7 },
///     required_successes: Some(2),
///     tiers: vec![],
///     crit_success: None,
///     crit_fail: None,
///     expertise: 0,
/// };
/// assert_eq!(cfg.required_successes, Some(2));
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct SuccessConfig {
    /// Per-die target (comparator + threshold) — REQUIRED in this mode.
    pub success: SuccessRule,
    /// Margin reference; `None` => report the bare success count.
    #[serde(default)]
    pub required_successes: Option<i32>,
    /// Ladder over `margin = net_successes - required_successes`. Empty => default 2-rung.
    pub tiers: Vec<Tier>,
    /// Optional crit-success event (see `CritSuccess`).
    #[serde(default)]
    pub crit_success: Option<CritSuccess>,
    /// Optional crit-fail event (see `CritFail`).
    #[serde(default)]
    pub crit_fail: Option<CritFail>,
    /// Expertise budget: points distributed across the pooled kept dice
    /// to maximize net successes (tie-break net counters). 0 = off.
    #[serde(default)]
    pub expertise: u32,
}

/// The roll's scoring mode.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::notation::{parse, ParseContext};
/// use shadowcat::dice::spec::Mode;
/// let spec = parse("1d20", ParseContext::default()).unwrap();
/// assert!(matches!(spec.mode, Mode::Total(_)));
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub enum Mode {
    /// Fold the expression arithmetic to a total.
    Total(TotalConfig),
    /// Count net successes across the pooled kept dice.
    SuccessCount(SuccessConfig),
}

/// Canonical roll parameters. Notation parses INTO this; recalculation re-runs it.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::notation::{parse, ParseContext};
/// use shadowcat::dice::spec::Direction;
/// let spec = parse("1d20+5", ParseContext::default()).unwrap();
/// assert_eq!(spec.direction, Direction::HighWins);
/// ```
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct RollSpec {
    /// The roll expression AST.
    pub expr: Expr,
    /// Which end of every margin/comparison is "better".
    pub direction: Direction,
    /// Total vs SuccessCount scoring.
    pub mode: Mode,
}

#[cfg(test)]
mod tests;
