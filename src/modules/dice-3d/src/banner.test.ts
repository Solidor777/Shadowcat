import { describe, it, expect } from "vitest";
import type { RollOutcome } from "@shadowcat/core";
import { bannerFor, bannerHeightPx, BANNER_MARGIN_PX, EMBLEM_OVERHANG_PX, ROW_GAP_PX, type BannerData } from "./banner";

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

  it("shows the target the outcome carries, in either mode", () => {
    expect(bannerFor({ rollId: "r1", outcome: outcome({ target: 15, margin: 6, pass: true }) }, null).target).toBe(15);
    expect(bannerFor({ rollId: "r1", outcome: outcome({ successes: 5, target: 3, margin: 2, pass: true }) }, null).target).toBe(3);
  });

  it("shows no target for a roll whose outcome carries none", () => {
    expect(bannerFor({ rollId: "r1", outcome: outcome() }, null).target).toBeNull();
    expect(bannerFor({ rollId: "r1", outcome: outcome({ target: null }) }, null).target).toBeNull();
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

  it("adds the emblem's overhang and inset when there is a target", () => {
    expect(bannerHeightPx({ ...base, target: 5 }) - bannerHeightPx(base)).toBe(EMBLEM_OVERHANG_PX + 18);
  });

  it("includes the margin above the banner and the gap between rows", () => {
    const one = bannerHeightPx(base);
    const two = bannerHeightPx({ ...base, roller: "Ada" });
    // The second row adds its own height (16) plus one gap.
    expect(two - one).toBe(16 + ROW_GAP_PX);
    expect(one).toBeGreaterThan(BANNER_MARGIN_PX);
  });
});
