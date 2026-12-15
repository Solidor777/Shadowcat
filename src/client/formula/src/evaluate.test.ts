import { describe, expect, it } from "vitest";
import { parseFormula, type Expr } from "./parser";
import { evaluate } from "./evaluate";
import type { FormulaValue } from "./types";

const ast = (src: string) => parseFormula(src) as Expr;
const env = (vals: Record<string, FormulaValue>) => (path: string[]): FormulaValue =>
  vals[path.join(".")] ?? { error: "unknown-ref", detail: `unknown reference '${path.join(".")}'` };

describe("evaluate", () => {
  it("computes arithmetic with resolver-supplied refs", () => {
    expect(evaluate(ast("floor(parent.str / 2) + dex"), env({ "parent.str": 15, dex: 3 }))).toBe(10);
  });
  it("float division, explicit rounding only", () => {
    expect(evaluate(ast("7 / 2"), env({}))).toBe(3.5);
    expect(evaluate(ast("round(7 / 2)"), env({}))).toBe(4);
  });
  it("division and mod by zero are error values", () => {
    expect(evaluate(ast("1 / dex"), env({ dex: 0 }))).toMatchObject({ error: "div-zero" });
    expect(evaluate(ast("1 % 0"), env({}))).toMatchObject({ error: "div-zero" });
  });
  it("propagates resolver errors unchanged", () => {
    const cyc: FormulaValue = { error: "cycle", detail: "dex -> str -> dex" };
    expect(evaluate(ast("dex + 1"), env({ dex: cyc }))).toEqual(cyc);
  });
  it("unknown refs are error values", () => {
    expect(evaluate(ast("ghost + 1"), env({}))).toMatchObject({ error: "unknown-ref" });
  });
  it("non-finite results are error values", () => {
    // "1e308" is not exponent notation in this lexer (see the parser's 1e999
    // regression) — it lexes as num(1) + word("e308"), a parse error, so it
    // cannot exercise evaluator overflow. Two digit-only literals near the
    // f64 max (1e160 each, well within MAX_FORMULA_LENGTH) whose product
    // overflows to Infinity exercise the same non-finite-result path.
    const big = "1" + "0".repeat(160);
    expect(evaluate(ast(`${big} * ${big}`), env({}))).toMatchObject({ error: "non-finite" });
  });
  it("min/max n-ary", () => {
    expect(evaluate(ast("max(1, dex, 2)"), env({ dex: 9 }))).toBe(9);
  });

  it("a hand-built non-finite literal is gated to a non-finite error", () => {
    expect(evaluate({ kind: "num", value: Infinity }, env({}))).toEqual({
      error: "non-finite",
      detail: "arithmetic result is not finite (Infinity)",
    });
    expect(evaluate({ kind: "num", value: NaN }, env({}))).toMatchObject({ error: "non-finite" });
  });
  it("round takes a half away from zero", () => {
    expect(evaluate(ast("round(-2.5)"), env({}))).toBe(-3);
    expect(evaluate(ast("round(-3.5)"), env({}))).toBe(-4);
  });

  it("both operands erroring short-circuits on the left, never evaluating the right", () => {
    let rightCalls = 0;
    const resolve = (path: string[]): FormulaValue => {
      if (path.join(".") === "dex") {
        return { error: "unknown-ref", detail: "unknown reference 'dex'" };
      }
      rightCalls++;
      return { error: "unknown-ref", detail: "unknown reference 'str'" };
    };
    const result = evaluate(ast("dex + str"), resolve);
    expect(result).toMatchObject({ error: "unknown-ref", detail: "unknown reference 'dex'" });
    expect(rightCalls).toBe(0);
  });

  describe("resolver boundary hardening", () => {
    it("a resolver returning Infinity is gated through the same finite() check", () => {
      const resolve = (): FormulaValue => Infinity as unknown as FormulaValue;
      expect(evaluate(ast("dex"), resolve)).toMatchObject({ error: "non-finite" });
    });

    it("a resolver throwing becomes a resolver-error FormulaError", () => {
      const resolve = (): FormulaValue => {
        throw new Error("boom");
      };
      expect(evaluate(ast("dex"), resolve)).toMatchObject({ error: "resolver-error" });
    });

    it("a resolver's thrown exception message never leaks into detail (player-presentable field)", () => {
      const resolve = (): FormulaValue => {
        throw new Error("SECRET_INTERNAL_DETAIL");
      };
      const result = evaluate(ast("dex"), resolve);
      expect(result).toMatchObject({ error: "resolver-error" });
      expect((result as { detail: string }).detail).not.toContain("SECRET_INTERNAL_DETAIL");
    });

    it("a resolver returning undefined becomes a resolver-error FormulaError", () => {
      const resolve = (): FormulaValue => undefined as unknown as FormulaValue;
      expect(evaluate(ast("dex"), resolve)).toMatchObject({ error: "resolver-error" });
    });

    it("a resolver returning a raw string becomes a resolver-error FormulaError", () => {
      const resolve = (): FormulaValue => "not a formula value" as unknown as FormulaValue;
      expect(evaluate(ast("dex"), resolve)).toMatchObject({ error: "resolver-error" });
    });

    it("a resolver returning a well-formed FormulaError still propagates unchanged", () => {
      const err: FormulaValue = { error: "cycle", detail: "dex -> str -> dex" };
      const resolve = (): FormulaValue => err;
      expect(evaluate(ast("dex"), resolve)).toEqual(err);
    });
  });
});
