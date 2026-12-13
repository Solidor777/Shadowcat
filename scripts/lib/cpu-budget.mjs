// How much of the machine a local check may use, shared by the gate runner, every Vitest config and
// the Playwright config.
//
// The machine is shared with the person using it, so a fixed worker count is wrong in both
// directions: too many on a small or busy machine, too few on a large idle one. The budget is half
// of the cores that are idle when a step starts. A hosted CI runner competes with nothing and gets
// its full width.
//
// Cross-platform: node:os only.
import { availableParallelism, cpus } from "node:os";
import process from "node:process";

/** Share of the idle cores a check takes; the rest stays free for the person at the machine. */
const IDLE_SHARE = 0.5;

/** How long the load is sampled, milliseconds. Several scheduler ticks on every OS, and short
 * enough to pay once per test package. */
const SAMPLE_MS = 250;

/** Packages `pnpm -r` runs at once when `workspace-concurrency` is not set: pnpm's own default. */
const PNPM_DEFAULT_PACKAGES = 4;

/**
 * The worker budget for a machine of `cores` logical cores of which `idle` is free.
 *
 * @param {number} cores - Logical cores.
 * @param {number} idle - Idle fraction of the whole machine, 0 to 1.
 * @returns {number} Workers, at least 1.
 * @example
 * budgetFor(24, 0.75); // 9
 */
export function budgetFor(cores, idle) {
  return Math.max(1, Math.floor(cores * idle * IDLE_SHARE));
}

/**
 * Total idle and elapsed CPU time over all cores since boot.
 *
 * @returns {{ idle: number, total: number }} Milliseconds, summed over cores.
 * @example
 * const { idle, total } = cpuTimes();
 */
function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

/**
 * The number of workers a check may start now. Blocks for `SAMPLE_MS` to measure the load, except
 * on CI.
 *
 * @returns {number} Workers, at least 1.
 * @example
 * const jobs = cpuBudget();
 */
export function cpuBudget() {
  const cores = availableParallelism();
  if (process.env.CI !== undefined) return cores;
  const before = cpuTimes();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SAMPLE_MS);
  const after = cpuTimes();
  const total = after.total - before.total;
  // A platform that reports no CPU times (some containers) reads as fully idle, which still leaves
  // half the machine free.
  return budgetFor(cores, total > 0 ? (after.idle - before.idle) / total : 1);
}

/**
 * The worker count for one workspace package's test run, which shares the budget with the other
 * packages `pnpm -r test` runs beside it. Read from pnpm's own setting, which the gate runner
 * passes down, so the two cannot disagree. CI keeps its full width per package.
 *
 * @returns {number} Workers, at least 1.
 * @example
 * export default defineConfig({ test: { maxWorkers: packageTestWorkers() } });
 */
export function packageTestWorkers() {
  const budget = cpuBudget();
  if (process.env.CI !== undefined) return budget;
  const packages = Number(process.env.npm_config_workspace_concurrency) || PNPM_DEFAULT_PACKAGES;
  return Math.max(1, Math.floor(budget / packages));
}
