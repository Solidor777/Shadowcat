import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { budgetFor, cpuBudget } from "./cpu-budget.mjs";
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
