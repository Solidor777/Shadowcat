//! Exact rational values for the arguments of `floor`, `ceil` and `round`.
//!
//! `/` in a total-mode roll drops the remainder, so a function that rounds would have
//! nothing left to round. Inside those functions the fold keeps each value as a fraction
//! (`Q`) so `ceil(7/2)` sees 3.5. A fraction is held as an integer numerator and denominator,
//! never as an `f64`: an `i64` above 2^53 would lose digits in a float.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::cmp::Ordering;

use crate::dice::spec::FnName;

/// A rational number `n / d` in lowest terms with `d >= 1`. A whole number has `d == 1`.
///
/// Both parts stay within `i64`, so any product of two parts fits `i128`. An operation whose
/// exact result needs more than that is scaled down (a fraction loses its trailing precision)
/// or, when the value itself passes the `i64` range, saturates to the nearest bound.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Q {
    /// Numerator; carries the sign.
    n: i64,
    /// Denominator, at least 1.
    d: i64,
}

/// Greatest common divisor of two non-negative values (`gcd(0, x) == x`).
fn gcd(mut a: i128, mut b: i128) -> i128 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

impl Q {
    /// The whole number `n`, stored as is (no scaling), so the integer fold keeps its exact
    /// saturating behavior.
    pub(super) fn int(n: i64) -> Q {
        Q { n, d: 1 }
    }

    /// Whether this is a whole number.
    pub(super) fn is_int(self) -> bool {
        self.d == 1
    }

    /// The numerator; the whole value when `is_int`.
    pub(super) fn numer(self) -> i64 {
        self.n
    }

    /// Whether the value is zero.
    pub(super) fn is_zero(self) -> bool {
        self.n == 0
    }

    /// The fraction `n / d` (`d > 0`) reduced to lowest terms and brought back within `i64`
    /// parts. A value past the `i64` range saturates to the bound of its sign.
    fn reduced(n: i128, d: i128) -> Q {
        let g = gcd(n.abs(), d).max(1);
        let (n, d) = (n / g, d / g);
        let limit = i128::from(i64::MAX);
        let widest = n.abs().max(d);
        if widest <= limit {
            return Q {
                n: n as i64,
                d: d as i64,
            };
        }
        let scale = widest / limit + 1;
        let d = d / scale;
        if d == 0 {
            let bound = if n < 0 { i64::MIN } else { i64::MAX };
            return Q::int(bound);
        }
        // A nonzero value that scales to zero keeps its sign, so `floor` and `ceil` still see a
        // value just below or above zero.
        let scaled = match n / scale {
            0 => n.signum(),
            other => other,
        };
        Q {
            n: scaled as i64,
            d: d as i64,
        }
    }

    /// `-self`, saturating at `i64::MAX` for the one value whose negation does not fit.
    pub(super) fn neg(self) -> Q {
        Q {
            n: self.n.checked_neg().unwrap_or(i64::MAX),
            d: self.d,
        }
    }

    /// `|self|`.
    fn abs(self) -> Q {
        if self.n < 0 {
            self.neg()
        } else {
            self
        }
    }

    /// `self + rhs`.
    pub(super) fn add(self, rhs: Q) -> Q {
        let (a, b) = (i128::from(self.n), i128::from(rhs.n));
        let (c, d) = (i128::from(self.d), i128::from(rhs.d));
        match (a * d).checked_add(b * c) {
            Some(n) => Q::reduced(n, c * d),
            None => Q::int(if a < 0 { i64::MIN } else { i64::MAX }),
        }
    }

    /// `self - rhs`.
    pub(super) fn sub(self, rhs: Q) -> Q {
        self.add(rhs.neg())
    }

    /// `self * rhs`.
    pub(super) fn mul(self, rhs: Q) -> Q {
        Q::reduced(
            i128::from(self.n) * i128::from(rhs.n),
            i128::from(self.d) * i128::from(rhs.d),
        )
    }

    /// `self / rhs` for a non-zero `rhs`; the caller handles a zero divisor.
    pub(super) fn div(self, rhs: Q) -> Q {
        let n = i128::from(self.n) * i128::from(rhs.d);
        let d = i128::from(self.d) * i128::from(rhs.n);
        if d < 0 {
            Q::reduced(-n, -d)
        } else {
            Q::reduced(n, d)
        }
    }

    /// Compares two values exactly by cross-multiplication.
    pub(super) fn cmp(self, rhs: Q) -> Ordering {
        (i128::from(self.n) * i128::from(rhs.d)).cmp(&(i128::from(rhs.n) * i128::from(self.d)))
    }

    /// The greatest whole number not above the value.
    fn floor(self) -> i64 {
        self.n.div_euclid(self.d)
    }

    /// The least whole number not below the value.
    fn ceil(self) -> i64 {
        self.n.div_euclid(self.d) + i64::from(self.n.rem_euclid(self.d) != 0)
    }

    /// The nearest whole number, a half going away from zero.
    fn round(self) -> i64 {
        let (n, d) = (i128::from(self.n), i128::from(self.d));
        let magnitude = (n.abs() * 2 + d).div_euclid(d * 2) as i64;
        if self.n < 0 {
            -magnitude
        } else {
            magnitude
        }
    }
}

/// Applies `name` to arguments of which at least one is a fraction. `floor`, `ceil` and
/// `round` give a whole number; `abs`, `min` and `max` keep the fraction so an enclosing
/// rounding function still sees it. An empty slice yields 0.
pub(super) fn apply_fn_exact(name: FnName, args: &[Q]) -> Q {
    let first = args.first().copied().unwrap_or(Q::int(0));
    match name {
        FnName::Floor => Q::int(first.floor()),
        FnName::Ceil => Q::int(first.ceil()),
        FnName::Round => Q::int(first.round()),
        FnName::Abs => first.abs(),
        FnName::Min => args
            .iter()
            .copied()
            .reduce(|a, b| if b.cmp(a) == Ordering::Less { b } else { a })
            .unwrap_or(Q::int(0)),
        FnName::Max => args
            .iter()
            .copied()
            .reduce(|a, b| if b.cmp(a) == Ordering::Greater { b } else { a })
            .unwrap_or(Q::int(0)),
    }
}
