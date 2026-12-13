/** Types for `cpu-budget.mjs`, so the TypeScript test configs can import it. */

/**
 * The worker budget for a machine of `cores` logical cores of which `idle` is free.
 * @param cores - Logical cores.
 * @param idle - Idle fraction of the whole machine, 0 to 1.
 * @returns Workers, at least 1.
 */
export function budgetFor(cores: number, idle: number): number;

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
