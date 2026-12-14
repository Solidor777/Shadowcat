//! This module is the recursive-descent parser that turns dice notation into a `RollSpec`.
//!
//! `parse` lexes its input and then parses the tokens.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use crate::dice::notation::lexer::{describe_token, lex, Token};
use crate::dice::notation::{
    ModeKind, ParseContext, ParseError, MAX_EXPR_JSON_DEPTH, MAX_NESTING_DEPTH,
};
use crate::dice::spec::{
    BinOp, Comparator, ConstTerm, CritFail, CritSuccess, CritTrigger, DiceGroup, DieKind,
    Direction, ExplodeKind, Expr, FnName, GroupModifier, Mode, Parity, RollSpec, SuccessConfig,
    SuccessRule, Tier, TotalConfig,
};

/// Parser state for one `parse` call: the token stream, the cursor and the roll-level scratch
/// fields. `factor` counts its recursion depth and refuses past `MAX_NESTING_DEPTH`.
struct P {
    /// The full token stream.
    toks: Vec<Token>,
    /// Cursor into `toks`.
    pos: usize,
    /// Success rule set by a `cs` (or `cf`-implied) modifier; forces
    /// SuccessCount mode once seen.
    success: Option<SuccessRule>,
    /// Mode-agnostic `t<N>` target: resolves to
    /// `TotalConfig::difficulty` in Total mode, or a direction-derived
    /// `SuccessRule` in SuccessCount mode.
    t_target: Option<i32>,
    /// Roll-level expertise budget from an `e<N>` token. Shared state,
    /// not per-`DiceGroup`; applied only when the resolved mode is SuccessCount.
    expertise: Option<u32>,
    /// Roll-level required-successes target from an `rs<N>` token — the number of net
    /// successes a `SuccessCount` roll needs to pass overall
    /// (`SuccessConfig.required_successes`, gating `evaluate_success`'s
    /// pass/margin/tier classification). Shared state, not per-`DiceGroup`; consumed
    /// only when the resolved mode is `SuccessCount`, mirroring `expertise`'s
    /// drop under `Total` (reported by `ignored_in_total`) — `TotalConfig` has no equivalent
    /// field, `t<N>` already fills that role via `TotalConfig.difficulty`.
    required_successes: Option<i32>,
    /// Tier-ladder rungs accumulated from `tr<offset>[:<value>][<label>]` modifiers, in
    /// occurrence order. Threaded into whichever `TotalConfig.tiers`/`SuccessConfig.tiers` the
    /// resolved mode builds; empty means the default 2-rung pass/fail ladder
    /// (`eval::classify::classify`). Repeatable — unlike `success`/`t_target`/`expertise`, a
    /// second `tr` is not an error; `chat::rolls::validate_tiers` rejects a duplicate
    /// `margin_offset` at the wire boundary, not this parser.
    tiers: Vec<Tier>,
    /// Crit-success trigger from an `xs<N>[:<extra>[:<counter>]]` modifier. Shared roll-level
    /// state (a second `xs` errors via `ParseError::DuplicateCritSuccess` rather than silently
    /// overwriting); consumed into `SuccessConfig.crit_success` only when the resolved mode is
    /// `SuccessCount`, mirroring `expertise`'s drop under `Total` (reported by `ignored_in_total`).
    crit_success: Option<CritSuccess>,
    /// Crit-fail trigger from an `xf<N>[:<lost>[:<counter>]][!]`. Same sharing/mode-gating as
    /// `crit_success`.
    crit_fail: Option<CritFail>,
    /// Current `factor` recursion depth, checked against `MAX_NESTING_DEPTH`.
    depth: usize,
}

/// Recursive-descent parser: `expr := term (('+'|'-') term)*`;
/// `term := factor (('*'|'/') factor)*`; `factor := '(' expr ')' | '-' factor | fn_call | dice
/// | int`; a dice factor is `int 'd' int modifier*`; `fn_call` is `ident '(' expr (',' expr)*
/// ')'` (see `fn_call`). `ctx` supplies the ambient mode/
/// direction the notation string itself does not encode; an explicit `cs`/`cf`
/// forces `SuccessCount` regardless of `ctx.mode`.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::notation::{parse, ParseContext};
/// use shadowcat::dice::spec::{Expr, Mode};
///
/// let spec = parse("4d6kh3", ParseContext::default()).unwrap();
/// let Expr::Dice(group) = &spec.expr else { unreachable!() };
/// assert_eq!(group.count, 4);
/// assert!(matches!(spec.mode, Mode::Total(_)));
///
/// // A malformed expression is rejected with a player-presentable message.
/// assert!(parse("2d", ParseContext::default()).is_err());
/// ```
pub fn parse(input: &str, ctx: ParseContext) -> Result<RollSpec, ParseError> {
    parse_noting_ignored(input, ctx).map(|(spec, _)| spec)
}

/// The parts of `input` that the roll's mode drops. A total-mode roll drops the roll-level
/// tokens `e`, `rs`, `xs` and `xf` (in that order, each at most once): they configure success
/// counting only, so `parse` accepts them under Total and builds a spec without them. A roll
/// that counts successes (an explicit `cs`/`cf` or a success-counting `ctx`) uses every token
/// but pools its dice and ignores the arithmetic: the result then names each operator (`+`,
/// `-`, `*`, `/`) and function (`min`, `max`, `best`, ...) the expression holds, once each, in
/// the order they appear. `RollSpec` carries no record of the dropped parts, so a caller that
/// wants to tell the roller asks here.
///
/// # Examples
///
/// ```
/// use shadowcat::dice::notation::{ignored_in_total, ParseContext};
///
/// let ctx = ParseContext::default();
/// assert_eq!(ignored_in_total("4d6e2rs3", ctx).unwrap(), vec!["e", "rs"]);
/// // `cs` makes the roll count successes, so the tokens are used.
/// assert!(ignored_in_total("4d6cs>=5e2", ctx).unwrap().is_empty());
/// // A success roll ignores arithmetic.
/// assert_eq!(ignored_in_total("4d6cs>=5+3", ctx).unwrap(), vec!["+"]);
/// ```
pub fn ignored_in_total(input: &str, ctx: ParseContext) -> Result<Vec<&'static str>, ParseError> {
    parse_noting_ignored(input, ctx).map(|(_, ignored)| ignored)
}

/// `parse`'s body: the parsed roll plus the names `ignored_in_total` reports.
fn parse_noting_ignored(
    input: &str,
    ctx: ParseContext,
) -> Result<(RollSpec, Vec<&'static str>), ParseError> {
    let toks = lex(input)?;
    if toks.is_empty() {
        return Err(ParseError::Empty);
    }
    let mut p = P {
        toks,
        pos: 0,
        success: None,
        t_target: None,
        expertise: None,
        required_successes: None,
        tiers: Vec::new(),
        crit_success: None,
        crit_fail: None,
        depth: 0,
    };
    let expr = p.expr()?;
    if p.pos != p.toks.len() {
        return Err(ParseError::Trailing(p.toks[p.pos].to_string()));
    }
    if !fits_json_depth(&expr, MAX_EXPR_JSON_DEPTH) {
        return Err(ParseError::TooDeeplyNested);
    }

    // Explicit cs/cf forces SuccessCount; otherwise the ambient mode governs.
    let success_count = p.success.is_some() || ctx.mode == ModeKind::SuccessCount;
    let mut ignored = Vec::new();
    let mode = if success_count {
        ignored_arithmetic(&expr, &mut ignored);
        // Resolve the per-die success rule: cs/cf rule, else a t<N> target with a
        // direction-derived comparator. Both present => collision.
        let rule = match (p.success, p.t_target) {
            (Some(_), Some(_)) => return Err(ParseError::DuplicateSuccessRule),
            (Some(r), None) => r,
            (None, Some(t)) => SuccessRule::Numeric {
                comp: match ctx.direction {
                    Direction::HighWins => Comparator::Gte,
                    Direction::LowWins => Comparator::Lte,
                },
                target: t,
            },
            (None, None) => {
                return Err(ParseError::Unexpected(
                    "SuccessCount mode requires a per-die target (t<N> or cs)".into(),
                ))
            }
        };
        Mode::SuccessCount(SuccessConfig {
            success: rule,
            required_successes: p.required_successes,
            tiers: p.tiers,
            crit_success: p.crit_success,
            crit_fail: p.crit_fail,
            expertise: p.expertise.unwrap_or(0),
        })
    } else {
        // TotalConfig has no field for these; `t<N>` already fills the difficulty role.
        for (name, present) in [
            ("e", p.expertise.is_some()),
            ("rs", p.required_successes.is_some()),
            ("xs", p.crit_success.is_some()),
            ("xf", p.crit_fail.is_some()),
        ] {
            if present {
                ignored.push(name);
            }
        }
        Mode::Total(TotalConfig {
            difficulty: p.t_target,
            tiers: p.tiers,
        })
    };
    Ok((
        RollSpec {
            expr,
            direction: ctx.direction,
            mode,
        },
        ignored,
    ))
}

/// Appends to `names` each operator and function `expr` holds that is not already there, in
/// the order they appear. A success-counting roll pools its dice and drops all of them.
fn ignored_arithmetic(expr: &Expr, names: &mut Vec<&'static str>) {
    let note = |name: &'static str, names: &mut Vec<&'static str>| {
        if !names.contains(&name) {
            names.push(name);
        }
    };
    match expr {
        Expr::Dice(_) | Expr::Const(_) => {}
        Expr::Neg(inner) => {
            note("-", names);
            ignored_arithmetic(inner, names);
        }
        Expr::Bin { op, lhs, rhs } => {
            note(
                match op {
                    BinOp::Add => "+",
                    BinOp::Sub => "-",
                    BinOp::Mul => "*",
                    BinOp::Div => "/",
                },
                names,
            );
            ignored_arithmetic(lhs, names);
            ignored_arithmetic(rhs, names);
        }
        Expr::Call { name, args } => {
            note(
                match name {
                    FnName::Floor => "floor",
                    FnName::Ceil => "ceil",
                    FnName::Round => "round",
                    FnName::Abs => "abs",
                    FnName::Min => "min",
                    FnName::Max => "max",
                },
                names,
            );
            for arg in args {
                ignored_arithmetic(arg, names);
            }
        }
        Expr::BestOf(args) => {
            note("best", names);
            for arg in args {
                ignored_arithmetic(arg, names);
            }
        }
    }
}

/// Whether `expr` serializes to at most `budget` JSON levels (object and array nesting, as
/// `serde_json` counts for its read limit).
///
/// A leaf is measured by serializing it, so its dice modifiers are counted exactly. A composite
/// node adds the levels its externally tagged variant takes: `Neg` one, `Bin` and `BestOf` two,
/// `Call` three. The recursion stops at `budget` levels, so a chain of thousands of terms costs
/// no more stack than one at the limit.
fn fits_json_depth(expr: &Expr, budget: usize) -> bool {
    match expr {
        Expr::Dice(_) | Expr::Const(_) => {
            serde_json::to_value(expr).is_ok_and(|v| value_depth(&v) <= budget)
        }
        Expr::Neg(inner) => budget > 1 && fits_json_depth(inner, budget - 1),
        Expr::Bin { lhs, rhs, .. } => {
            budget > 2 && fits_json_depth(lhs, budget - 2) && fits_json_depth(rhs, budget - 2)
        }
        Expr::Call { args, .. } => {
            budget > 3 && args.iter().all(|a| fits_json_depth(a, budget - 3))
        }
        Expr::BestOf(args) => budget > 2 && args.iter().all(|a| fits_json_depth(a, budget - 2)),
    }
}

/// The object and array nesting depth of `value`: a scalar is 0, `{"a": 1}` is 1.
fn value_depth(value: &serde_json::Value) -> usize {
    match value {
        serde_json::Value::Array(items) => 1 + items.iter().map(value_depth).max().unwrap_or(0),
        serde_json::Value::Object(map) => 1 + map.values().map(value_depth).max().unwrap_or(0),
        _ => 0,
    }
}

impl P {
    /// The current token without consuming it.
    fn peek(&self) -> Option<&Token> {
        self.toks.get(self.pos)
    }

    /// Consume and return the current token.
    fn bump(&mut self) -> Option<Token> {
        let t = self.toks.get(self.pos).cloned();
        if t.is_some() {
            self.pos += 1;
        }
        t
    }

    /// Consumes an optional trailing `Token::Label`, shared by any atomic factor
    /// that can carry one (a `DiceGroup` after its modifiers, or a bare `Const`).
    fn take_label(&mut self) -> Option<String> {
        if let Some(Token::Label(_)) = self.peek() {
            match self.bump() {
                Some(Token::Label(l)) => Some(l),
                _ => unreachable!(),
            }
        } else {
            None
        }
    }

    /// Consume an `Int` or fail with a player-presentable message.
    fn expect_int(&mut self) -> Result<i32, ParseError> {
        match self.bump() {
            Some(Token::Int(n)) => Ok(n),
            other => Err(ParseError::Unexpected(format!(
                "expected a number, found {}",
                describe_token(other.as_ref())
            ))),
        }
    }

    /// `expr := term (('+' | '-') term)*` — left-associative.
    fn expr(&mut self) -> Result<Expr, ParseError> {
        let mut lhs = self.term()?;
        while let Some(op) = match self.peek() {
            Some(Token::Plus) => Some(BinOp::Add),
            Some(Token::Minus) => Some(BinOp::Sub),
            _ => None,
        } {
            self.bump();
            let rhs = self.term()?;
            lhs = Expr::Bin {
                op,
                lhs: Box::new(lhs),
                rhs: Box::new(rhs),
            };
        }
        Ok(lhs)
    }

    /// `term := factor (('*' | '/') factor)*` — binds tighter than +/-.
    fn term(&mut self) -> Result<Expr, ParseError> {
        let mut lhs = self.factor()?;
        while let Some(op) = match self.peek() {
            Some(Token::Star) => Some(BinOp::Mul),
            Some(Token::Slash) => Some(BinOp::Div),
            _ => None,
        } {
            self.bump();
            let rhs = self.factor()?;
            lhs = Expr::Bin {
                op,
                lhs: Box::new(lhs),
                rhs: Box::new(rhs),
            };
        }
        Ok(lhs)
    }

    /// `factor := '-' factor | '(' expr ')' | fn_call | dice | int` — the leaf level;
    /// dice factors continue into `modifiers`; `fn_call` is `ident '(' expr (',' expr)*
    /// ')'` (see `fn_call`).
    fn factor(&mut self) -> Result<Expr, ParseError> {
        // Every recursion (`-`, `(`, function arguments) re-enters through here, so one counter
        // bounds them all. A failed parse is abandoned, so the early return needs no decrement.
        self.depth += 1;
        if self.depth > MAX_NESTING_DEPTH {
            return Err(ParseError::TooDeeplyNested);
        }
        let factor = self.factor_unbounded();
        self.depth -= 1;
        factor
    }

    /// The body of `factor`, without the nesting-depth accounting.
    fn factor_unbounded(&mut self) -> Result<Expr, ParseError> {
        match self.peek() {
            Some(Token::Minus) => {
                self.bump();
                Ok(Expr::Neg(Box::new(self.factor()?)))
            }
            Some(Token::LParen) => {
                self.bump();
                let e = self.expr()?;
                match self.bump() {
                    Some(Token::RParen) => Ok(e),
                    other => Err(ParseError::Unexpected(format!(
                        "expected ')', found {}",
                        describe_token(other.as_ref())
                    ))),
                }
            }
            Some(Token::Int(_)) => {
                let n = self.expect_int()?;
                if matches!(self.peek(), Some(Token::D)) {
                    self.bump();
                    let sides = self.expect_int()?;
                    // Reject a non-positive sides count at parse time.
                    // `DieKind::Numeric { min, max }` with `min > max` (or a
                    // non-positive span) is only `debug_assert!`-guarded deep in
                    // `rng::roll_uniform`, a no-op in release builds. Never construct
                    // that variant here for an invalid range.
                    if sides < 1 {
                        return Err(ParseError::InvalidDieSides(sides));
                    }
                    let modifiers = self.modifiers(sides)?;
                    let label = self.take_label();
                    Ok(Expr::Dice(DiceGroup {
                        label,
                        count: n as u32,
                        kind: DieKind::Numeric { min: 1, max: sides },
                        modifiers,
                    }))
                } else {
                    // Generalized (was dice-only): a bare constant can carry the
                    // same trailing `[label]` a `DiceGroup` can. Root-cause fix —
                    // the grammar's own intent is that labels decorate ANY atomic
                    // factor, not just dice groups (see `ConstTerm` doc comment).
                    let label = self.take_label();
                    Ok(Expr::Const(ConstTerm { value: n, label }))
                }
            }
            Some(Token::Ident(name)) => {
                let name = name.clone();
                if matches!(self.toks.get(self.pos + 1), Some(Token::LParen)) {
                    self.fn_call(name)
                } else {
                    Err(ParseError::Unexpected(format!(
                        "expected a number or dice expression, found {}",
                        describe_token(self.peek())
                    )))
                }
            }
            other => Err(ParseError::Unexpected(format!(
                "expected a number or dice expression, found {}",
                describe_token(other)
            ))),
        }
    }

    /// Parses `fn_call := ident '(' expr (',' expr)* ')'`. Called from `factor` after peeking
    /// (not yet consuming) the leading `Ident` and confirming it is immediately followed by `(`
    /// — the only place an `Ident` is recognized as a function name rather than a dice-group
    /// modifier keyword. `name` is the already-lowercased identifier text (the lexer lowercases
    /// every `Ident` it emits). Checks the parsed argument count against
    /// `FnName::accepts_arg_count` before returning, so an `Expr::Call` this parser produces
    /// always carries an argument count its `name` accepts (exact for a fixed-arity function,
    /// at least the minimum for a variadic one such as `min`/`max`).
    fn fn_call(&mut self, name: String) -> Result<Expr, ParseError> {
        // `None` is `best`, whose arity is variable and which is an `Expr::BestOf` node rather
        // than an `FnName`, so `FnName::arity` stays fixed per variant.
        let fn_name = match name.as_str() {
            "floor" => Some(FnName::Floor),
            "ceil" => Some(FnName::Ceil),
            "round" => Some(FnName::Round),
            "abs" => Some(FnName::Abs),
            "min" => Some(FnName::Min),
            "max" => Some(FnName::Max),
            "best" => None,
            other => {
                return Err(ParseError::Unexpected(format!(
                    "unknown function '{other}'"
                )))
            }
        };
        self.bump(); // the Ident
        match self.bump() {
            Some(Token::LParen) => {}
            other => {
                return Err(ParseError::Unexpected(format!(
                    "expected '(', found {}",
                    describe_token(other.as_ref())
                )))
            }
        }
        let mut args = vec![self.expr()?];
        while matches!(self.peek(), Some(Token::Comma)) {
            self.bump();
            args.push(self.expr()?);
        }
        match self.bump() {
            Some(Token::RParen) => {}
            other => {
                return Err(ParseError::Unexpected(format!(
                    "expected ')', found {}",
                    describe_token(other.as_ref())
                )))
            }
        }
        let Some(fn_name) = fn_name else {
            if args.len() < 2 {
                return Err(ParseError::BestOfRequiresTwoArgs);
            }
            return Ok(Expr::BestOf(args));
        };
        let required = fn_name.arity();
        if !fn_name.accepts_arg_count(args.len()) {
            let qualifier = if matches!(fn_name, FnName::Min | FnName::Max) {
                "at least "
            } else {
                ""
            };
            return Err(ParseError::Unexpected(format!(
                "function '{name}' expects {qualifier}{required} argument(s), found {}",
                args.len()
            )));
        }
        Ok(Expr::Call {
            name: fn_name,
            args,
        })
    }

    /// Zero or more trailing group modifiers (`!`/`!!`/`!p`, keep/drop,
    /// reroll, comparator targets); `sides` feeds default explode targets.
    fn modifiers(&mut self, sides: i32) -> Result<Vec<GroupModifier>, ParseError> {
        let mut mods = Vec::new();
        // Index in `mods` of this group's single `Clamp`, once an `mn`/`mx` token has created it.
        let mut clamp_slot: Option<usize> = None;
        loop {
            match self.peek() {
                Some(Token::Bang) => {
                    self.bump();
                    mods.push(self.explode(ExplodeKind::Standard, sides)?);
                }
                Some(Token::BangBang) => {
                    self.bump();
                    mods.push(self.explode(ExplodeKind::Compound, sides)?);
                }
                Some(Token::BangP) => {
                    self.bump();
                    mods.push(self.explode(ExplodeKind::Penetrate, sides)?);
                }
                Some(Token::Ident(id)) => {
                    let id = id.clone();
                    self.bump();
                    match id.as_str() {
                        "kh" => mods.push(GroupModifier::KeepHighest(self.expect_int()? as u32)),
                        "kl" => mods.push(GroupModifier::KeepLowest(self.expect_int()? as u32)),
                        "dh" => mods.push(GroupModifier::DropHighest(self.expect_int()? as u32)),
                        "dl" => mods.push(GroupModifier::DropLowest(self.expect_int()? as u32)),
                        "r" | "ro" => {
                            let (comp, target) = self.cmp_target_required()?;
                            mods.push(GroupModifier::Reroll {
                                comp,
                                target,
                                once: id == "ro",
                            });
                        }
                        "cs" => {
                            let (comp, target) = self.cmp_target_required()?;
                            if self.success.is_some() {
                                return Err(ParseError::DuplicateSuccessRule);
                            }
                            self.success = Some(SuccessRule::Numeric { comp, target });
                        }
                        "cse" | "cso" => {
                            if self.success.is_some() {
                                return Err(ParseError::DuplicateSuccessRule);
                            }
                            let parity = if id == "cse" {
                                Parity::Even
                            } else {
                                Parity::Odd
                            };
                            self.success = Some(SuccessRule::Parity(parity));
                        }
                        "mn" | "mx" => {
                            let n = self.expect_int()?;
                            // One `Clamp` per group, placed where its first token appeared, so
                            // `mn1mx5` and `mx5mn1` build the same modifier in the same slot.
                            let slot = match clamp_slot {
                                Some(slot) => slot,
                                None => {
                                    mods.push(GroupModifier::Clamp {
                                        min: None,
                                        max: None,
                                    });
                                    let slot = mods.len() - 1;
                                    clamp_slot = Some(slot);
                                    slot
                                }
                            };
                            let GroupModifier::Clamp { min, max } = &mut mods[slot] else {
                                unreachable!("clamp_slot always indexes the Clamp modifier")
                            };
                            let bound = if id == "mn" { min } else { max };
                            if bound.is_some() {
                                return Err(ParseError::DuplicateClamp);
                            }
                            *bound = Some(n);
                        }
                        "t" => {
                            let n = self.expect_int()?;
                            if self.t_target.is_some() {
                                return Err(ParseError::DuplicateSuccessRule);
                            }
                            self.t_target = Some(n);
                        }
                        "e" => {
                            let n = self.expect_int()?;
                            if self.expertise.is_some() {
                                return Err(ParseError::DuplicateExpertise);
                            }
                            self.expertise = Some(n as u32);
                        }
                        "rs" => {
                            let n = self.expect_int()?;
                            if self.required_successes.is_some() {
                                return Err(ParseError::DuplicateRequiredSuccesses);
                            }
                            self.required_successes = Some(n);
                        }
                        "cf" => {
                            // Failure-counting is parsed as success on the inverted
                            // comparator — the grammar has no separate fail-count
                            // representation.
                            let (comp, target) = self.cmp_target_required()?;
                            if self.success.is_some() {
                                return Err(ParseError::DuplicateSuccessRule);
                            }
                            self.success = Some(SuccessRule::Numeric {
                                comp: invert(comp),
                                target,
                            });
                        }
                        "tr" => {
                            let margin_offset = self.expect_int()?;
                            let tier_value = if matches!(self.peek(), Some(Token::Colon)) {
                                self.bump();
                                Some(self.expect_int()?)
                            } else {
                                None
                            };
                            let label = self.take_label();
                            self.tiers.push(Tier {
                                margin_offset,
                                label,
                                tier_value,
                            });
                        }
                        "xs" => {
                            if self.crit_success.is_some() {
                                return Err(ParseError::DuplicateCritSuccess);
                            }
                            let threshold = self.expect_int()?;
                            let extra_successes = self.optional_colon_int(1)?;
                            let positive_counter = self.optional_colon_int(1)?;
                            self.crit_success = Some(CritSuccess {
                                trigger: CritTrigger::AtLeast(threshold),
                                extra_successes,
                                positive_counter,
                            });
                        }
                        "xf" => {
                            if self.crit_fail.is_some() {
                                return Err(ParseError::DuplicateCritFail);
                            }
                            let threshold = self.expect_int()?;
                            let lost = self.optional_colon_int(1)?;
                            let negative_counter = self.optional_colon_int(1)?;
                            let allow_negative = matches!(self.peek(), Some(Token::Bang));
                            if allow_negative {
                                self.bump();
                            }
                            self.crit_fail = Some(CritFail {
                                trigger: CritTrigger::AtLeast(threshold),
                                lost,
                                negative_counter,
                                allow_negative,
                            });
                        }
                        other => {
                            return Err(ParseError::Unexpected(format!(
                                "unknown dice modifier '{other}'"
                            )))
                        }
                    }
                }
                _ => break,
            }
        }
        Ok(mods)
    }

    /// Explode: optional `[cmp] int`; when omitted, default to `Gte` the die max.
    fn explode(&mut self, kind: ExplodeKind, sides: i32) -> Result<GroupModifier, ParseError> {
        let (comp, target) = match self.peek() {
            Some(Token::Cmp(c)) => {
                let c = *c;
                self.bump();
                (c, self.expect_int()?)
            }
            Some(Token::Int(_)) => (Comparator::Gte, self.expect_int()?),
            _ => (Comparator::Gte, sides),
        };
        Ok(GroupModifier::Explode { kind, comp, target })
    }

    /// Require `cmp int` or a bare `int` (defaults comparator to `Gte`).
    fn cmp_target_required(&mut self) -> Result<(Comparator, i32), ParseError> {
        match self.bump() {
            Some(Token::Cmp(c)) => Ok((c, self.expect_int()?)),
            Some(Token::Int(n)) => Ok((Comparator::Gte, n)),
            other => Err(ParseError::Unexpected(format!(
                "expected a comparator or number, found {}",
                describe_token(other.as_ref())
            ))),
        }
    }

    /// Reads an optional `:<int>` suffix, defaulting to `default` when no `Colon` token is
    /// present. Shared by `xs`/`xf`'s repeated `:<value>[:<value>]` shape: calling this twice in
    /// a row correctly reads zero, one, or two colon-prefixed values in sequence.
    fn optional_colon_int(&mut self, default: i32) -> Result<i32, ParseError> {
        if matches!(self.peek(), Some(Token::Colon)) {
            self.bump();
            self.expect_int()
        } else {
            Ok(default)
        }
    }
}

/// Logical complement of a comparator (`>=` <-> `<`, `=` <-> `!=`).
fn invert(c: Comparator) -> Comparator {
    match c {
        Comparator::Gte => Comparator::Lt,
        Comparator::Gt => Comparator::Lte,
        Comparator::Lte => Comparator::Gt,
        Comparator::Lt => Comparator::Gte,
        Comparator::Eq => Comparator::Ne,
        Comparator::Ne => Comparator::Eq,
    }
}

#[cfg(test)]
mod tests;
