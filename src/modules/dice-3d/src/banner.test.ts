import { describe, it, expect } from "vitest";
import type { RollOutcome } from "@shadowcat/core";
import { bannerFor, bannerHeightPx, BANNER_MARGIN_PX, ROW_GAP_PX, type BannerData } from "./banner";

/** A minimal outcome with the given extra fields. */
function outcome(extra: Partial<RollOutcome> = {}): RollOutcome {
  return {
    total: 21, records: [], crit_successes: 0, crit_fails: 0, positive_counter: 0, negative_counter: 0,
    symbol_counts: {}, labeled_consts: [], ...extra,
  };
}

describe("bannerFor", () => {
  it("shows the total of a plain roll, with no target and no verdict", () => {
    const data = bannerFor({ rollId: "r1", outcome: outcome() }, null);
    expect(data).toEqual({ rollId: "r1", total: 21, target: null, verdict: null, caption: null, roller: null });
  });

  it("shows the successes of a success-counting roll in place of the total", () => {
    expect(bannerFor({ rollId: "r1", outcome: outcome({ successes: 3 }) }, null).total).toBe(3);
  });

  it("shows zero successes as zero, not as the total", () => {
    expect(bannerFor({ rollId: "r1", outcome: outcome({ successes: 0 }) }, null).total).toBe(0);
  });

  it("reads success and failure from the outcome's pass flag", () => {
    expect(bannerFor({ rollId: "r1", outcome: outcome({ pass: true }) }, null).verdict).toBe("success");
    expect(bannerFor({ rollId: "r1", outcome: outcome({ pass: false }) }, null).verdict).toBe("failure");
  });

  it("works out a success-counting roll's target from successes and margin", () => {
    const data = bannerFor({ rollId: "r1", outcome: outcome({ successes: 5, margin: 2, pass: true }) }, null);
    expect(data.target).toBe(3);
  });

  it("reads a total roll's target from the roll spec when the reader was sent it", () => {
    const spec = { expr: "1d20", direction: "HighWins", mode: { Total: { difficulty: 15, tiers: [] } } };
    const data = bannerFor({ rollId: "r1", outcome: outcome({ margin: 6, pass: true }), spec }, null);
    expect(data.target).toBe(15);
  });

  it("shows no target for a total roll whose reader was not sent the roll spec", () => {
    expect(bannerFor({ rollId: "r1", outcome: outcome({ margin: 6, pass: true }) }, null).target).toBeNull();
  });

  it("shows no target for a roll that had none, even when the roll spec is present", () => {
    const spec = { mode: { Total: { difficulty: null, tiers: [] } } };
    expect(bannerFor({ rollId: "r1", outcome: outcome(), spec }, null).target).toBeNull();
  });

  it("prefers the caption to the formula and falls back to the formula", () => {
    expect(bannerFor({ rollId: "r1", outcome: outcome(), flavor: "Stealth", formula: "1d20" }, null).caption).toBe("Stealth");
    expect(bannerFor({ rollId: "r1", outcome: outcome(), flavor: "", formula: "1d20" }, null).caption).toBe("1d20");
  });

  it("carries the roller's name", () => {
    expect(bannerFor({ rollId: "r1", outcome: outcome() }, "Ada").roller).toBe("Ada");
  });
});

describe("bannerHeightPx", () => {
  const base: BannerData = { rollId: "r1", total: 1, target: null, verdict: null, caption: null, roller: null };

  it("grows with each row the banner shows", () => {
    const bare = bannerHeightPx(base);
    const ribbon = bannerHeightPx({ ...base, caption: "x" });
    const target = bannerHeightPx({ ...base, target: 5 });
    const roller = bannerHeightPx({ ...base, roller: "Ada" });
    expect(ribbon).toBeGreaterThan(bare);
    expect(target).toBeGreaterThan(bare);
    expect(roller).toBeGreaterThan(bare);
  });

  it("counts a ribbon for a verdict alone, and one ribbon for a caption with a verdict", () => {
    expect(bannerHeightPx({ ...base, verdict: "success" })).toBe(bannerHeightPx({ ...base, caption: "x" }));
    expect(bannerHeightPx({ ...base, verdict: "success", caption: "x" })).toBe(bannerHeightPx({ ...base, caption: "x" }));
  });

  it("includes the margin above the banner and the gap between rows", () => {
    const one = bannerHeightPx(base);
    const two = bannerHeightPx({ ...base, roller: "Ada" });
    // The second row adds its own height (16) plus one gap.
    expect(two - one).toBe(16 + ROW_GAP_PX);
    expect(one).toBeGreaterThan(BANNER_MARGIN_PX);
  });
});
