/** Types for `cpu-budget.mjs`, so the TypeScript test configs can import it. */

/**
 * The worker budget for a machine of `cores` logical cores of which `idle` is free.
 * @param cores - Logical cores.
 * @param idle - Idle fraction of the whole machine, 0 to 1.
 * @returns Workers, at least 1.
 */
export function budgetFor(cores: number, idle: number): number;

/** Idle share of the whole machine the timed tests wait for. */
export const TIMED_IDLE_FRACTION: number;

/** How long the machine must stay that idle, milliseconds. */
export const TIMED_IDLE_HOLD_MS: number;

/** How long to wait for that before giving up, milliseconds. */
export const TIMED_IDLE_GIVE_UP_MS: number;

/**
 * Idle fraction of the whole machine between two CPU counter readings.
 * @param before - Counters at the start of the window.
 * @param after - Counters at the end of the window.
 * @returns Idle fraction, 0 to 1.
 */
export function idleBetween(
  before: { idle: number; total: number },
  after: { idle: number; total: number },
): number;

/** Overrides for `waitForIdle`; the defaults are the timed-test rule. */
export interface WaitForIdleOptions {
  /** Idle share needed, 0 to 1. */
  fraction?: number;
  /** How long it must hold, milliseconds. */
  holdMs?: number;
  /** When to stop waiting, milliseconds. */
  giveUpMs?: number;
  /** Gap between readings, milliseconds. */
  pollMs?: number;
  /** CPU counters source. */
  read?: () => { idle: number; total: number };
  /** Waits the given milliseconds. */
  sleep?: (ms: number) => Promise<void>;
  /** Called with each reading. */
  onTick?: (reading: { idle: number; waitedMs: number }) => void;
}

/**
 * Waits until the machine has stayed idle enough for long enough, or the limit passes.
 * @param options - Overrides.
 * @returns Whether it became idle, the wait, and the last idle reading.
 */
export function waitForIdle(
  options?: WaitForIdleOptions,
): Promise<{ idle: boolean; waitedMs: number; lastIdle: number }>;

/**
 * The number of workers a check may start now, from the current CPU load.
 * @returns Workers, at least 1.
 */
export function cpuBudget(): number;

/**
 * The worker count for one workspace package's test run.
 * @returns Workers, at least 1.
 */
export function packageTestWorkers(): number;
