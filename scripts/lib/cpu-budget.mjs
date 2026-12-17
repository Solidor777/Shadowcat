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
import { setTimeout } from "node:timers";

/** Share of the idle cores a check takes; the rest stays free for the person at the machine. */
const IDLE_SHARE = 0.5;

/** How long the load is sampled, milliseconds. Several scheduler ticks on every OS, and short
 * enough to pay once per test package. */
const SAMPLE_MS = 250;

/** Idle share of the whole machine the timed tests wait for. */
export const TIMED_IDLE_FRACTION = 0.8;

/** How long the machine must stay at or above `TIMED_IDLE_FRACTION` idle, milliseconds. */
export const TIMED_IDLE_HOLD_MS = 10_000;

/** How long to wait for that before giving up, milliseconds. */
export const TIMED_IDLE_GIVE_UP_MS = 10 * 60_000;

/** Gap between two idle readings while waiting, milliseconds. */
const IDLE_POLL_MS = 1000;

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
 * Idle fraction of the whole machine over the last `windowMs`, read from the CPU time counters.
 * A platform that reports no CPU times reads as fully idle, as in `cpuBudget`.
 *
 * @param {{ idle: number, total: number }} before - Counters at the start of the window.
 * @param {{ idle: number, total: number }} after - Counters at the end of the window.
 * @returns {number} Idle fraction, 0 to 1.
 * @example
 * idleBetween({ idle: 0, total: 0 }, { idle: 90, total: 100 }); // 0.9
 */
export function idleBetween(before, after) {
  const total = after.total - before.total;
  return total > 0 ? (after.idle - before.idle) / total : 1;
}

/**
 * Waits until the machine has been at least `fraction` idle for `holdMs` without a break, or
 * `giveUpMs` has passed. Idle is read once per `pollMs` from the CPU time counters; one reading
 * below `fraction` restarts the hold. A hosted CI runner (`CI` set) competes with nothing and
 * does not wait.
 *
 * @param {object} [options] - Overrides; the defaults are the timed-test rule.
 * @param {number} [options.fraction] - Idle share needed, 0 to 1.
 * @param {number} [options.holdMs] - How long it must hold, milliseconds.
 * @param {number} [options.giveUpMs] - When to stop waiting, milliseconds.
 * @param {number} [options.pollMs] - Gap between readings, milliseconds.
 * @param {() => { idle: number, total: number }} [options.read] - CPU counters source.
 * @param {(ms: number) => Promise<void>} [options.sleep] - Waits `ms` milliseconds.
 * @param {(reading: { idle: number, waitedMs: number }) => void} [options.onTick] - Called per reading.
 * @returns {Promise<{ idle: boolean, waitedMs: number, lastIdle: number }>} Whether the machine
 *   became idle, how long the wait took, and the last idle reading.
 * @example
 * const { idle } = await waitForIdle({ holdMs: 2000, giveUpMs: 30000 });
 */
export async function waitForIdle({
  fraction = TIMED_IDLE_FRACTION,
  holdMs = TIMED_IDLE_HOLD_MS,
  giveUpMs = TIMED_IDLE_GIVE_UP_MS,
  pollMs = IDLE_POLL_MS,
  read = cpuTimes,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onTick = () => {},
} = {}) {
  if (process.env.CI !== undefined) return { idle: true, waitedMs: 0, lastIdle: 1 };
  let waitedMs = 0;
  let heldMs = 0;
  let lastIdle = 1;
  let before = read();
  while (waitedMs < giveUpMs) {
    await sleep(pollMs);
    waitedMs += pollMs;
    const after = read();
    lastIdle = idleBetween(before, after);
    before = after;
    heldMs = lastIdle >= fraction ? heldMs + pollMs : 0;
    onTick({ idle: lastIdle, waitedMs });
    if (heldMs >= holdMs) return { idle: true, waitedMs, lastIdle };
  }
  return { idle: false, waitedMs, lastIdle };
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
  // A platform that reports no CPU times (some containers) reads as fully idle, which still leaves
  // half the machine free.
  return budgetFor(cores, idleBetween(before, after));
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
