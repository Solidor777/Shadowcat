import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { budgetFor, cpuBudget, idleBetween, waitForIdle } from "./cpu-budget.mjs";
import { repoFiles } from "./gate-corpus.mjs";

const REPO = resolve(fileURLToPath(import.meta.url), "..", "..", "..");

test("the budget follows the machine's size and its load, and never reaches zero", () => {
  expect(budgetFor(24, 1)).toBe(12);
  expect(budgetFor(24, 0.5)).toBe(6);
  expect(budgetFor(8, 1)).toBe(4);
  expect(budgetFor(24, 0)).toBe(1);
  expect(budgetFor(1, 1)).toBe(1);
});

test("a shared machine never gives a check more than half its cores; CI gives it all of them", () => {
  const ci = process.env.CI;
  try {
    delete process.env.CI;
    expect(cpuBudget()).toBeLessThanOrEqual(Math.max(1, availableParallelism() / 2));
    process.env.CI = "true";
    expect(cpuBudget()).toBe(availableParallelism());
  } finally {
    if (ci === undefined) delete process.env.CI;
    else process.env.CI = ci;
  }
});

// Vitest's own default is one worker per core, times the packages `pnpm -r test` runs at once.
test("every vitest config bounds its workers", () => {
  const configs = [
    "vitest.config.mjs",
    ...repoFiles({ cwd: REPO, roots: ["src", "examples"], exts: [".ts", ".mjs"], log: () => {} }).filter((p) =>
      /\/vitest(\.\w+)?\.config\.(ts|mjs)$/.test(p),
    ),
  ];
  expect(configs.length).toBeGreaterThan(30);
  const unbounded = configs.filter(
    (p) => !/maxWorkers: (packageTestWorkers\(\)|cpuBudget\(\)|"25%")|fileParallelism: false/.test(readFileSync(join(REPO, p), "utf8")),
  );
  expect(unbounded).toEqual([]);
});

/**
 * A scripted CPU counter and a clock that moves only when `sleep` is called, so a wait over many
 * minutes runs instantly. Reading `n` returns the idle fraction `idles[n]` (the last one repeats).
 *
 * @param {number[]} idles - Idle fraction of each one-second window.
 * @returns {{ read: () => { idle: number, total: number }, sleep: () => Promise<void> }} Fakes.
 * @example
 * const fake = scripted([0.5, 0.9]);
 */
function scripted(idles) {
  let n = 0;
  let idle = 0;
  let total = 0;
  return {
    read: () => ({ idle, total }),
    sleep: async () => {
      const f = idles[Math.min(n, idles.length - 1)];
      n += 1;
      total += 1000;
      idle += 1000 * f;
    },
  };
}

/**
 * Runs `waitForIdle` with CI unset, restoring it after.
 *
 * @param {object} options - Options for `waitForIdle`.
 * @returns {Promise<{ idle: boolean, waitedMs: number, lastIdle: number }>} Its result.
 * @example
 * await outsideCi({ giveUpMs: 1000 });
 */
async function outsideCi(options) {
  const ci = process.env.CI;
  try {
    delete process.env.CI;
    return await waitForIdle(options);
  } finally {
    if (ci !== undefined) process.env.CI = ci;
  }
}

test("idle is the idle share of the window between two readings, and a silent platform reads as idle", () => {
  expect(idleBetween({ idle: 10, total: 100 }, { idle: 100, total: 200 })).toBe(0.9);
  expect(idleBetween({ idle: 5, total: 5 }, { idle: 5, total: 5 })).toBe(1);
});

test("the wait ends once the machine has held 80% idle for 10 seconds", async () => {
  const { read, sleep } = scripted([0.5, 0.5, 0.9]);
  const r = await outsideCi({ read, sleep });
  expect(r.idle).toBe(true);
  // Two busy seconds, then ten idle ones.
  expect(r.waitedMs).toBe(12_000);
});

test("one busy second restarts the hold", async () => {
  const { read, sleep } = scripted([0.9, 0.9, 0.9, 0.9, 0.9, 0.5, 0.9]);
  const r = await outsideCi({ read, sleep });
  expect(r.idle).toBe(true);
  // Five idle seconds are discarded by the busy sixth; the hold then needs ten more.
  expect(r.waitedMs).toBe(16_000);
});

test("a machine that never reaches the idle share gives up after 10 minutes", async () => {
  const { read, sleep } = scripted([0.79]);
  const r = await outsideCi({ read, sleep });
  expect(r.idle).toBe(false);
  expect(r.waitedMs).toBe(600_000);
  expect(r.lastIdle).toBeCloseTo(0.79);
});

test("a hosted CI runner does not wait", async () => {
  const ci = process.env.CI;
  try {
    process.env.CI = "1";
    expect(await waitForIdle({ read: () => ({ idle: 0, total: 1 }) })).toEqual({
      idle: true,
      waitedMs: 0,
      lastIdle: 1,
    });
  } finally {
    if (ci === undefined) delete process.env.CI;
    else process.env.CI = ci;
  }
});
