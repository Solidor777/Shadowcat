import type { Logger } from "@shadowcat/core";
import { createDockviewState, DockviewEngine, type DockviewState } from "./dockview";

/** Builds a `DockviewEngine` and keeps hold of its state, for a test to drive and inspect.
 * @param args The engine's `logger` and `popoutDriver` constructor arguments.
 * @returns The engine and the state object it works on.
 * @example
 * ```ts
 * const { engine, state } = probedEngine();
 * ```
 */
export function probedEngine(...args: [logger?: Logger, popoutDriver?: ConstructorParameters<typeof DockviewEngine>[1]]): {
  /** The engine under test. */
  engine: DockviewEngine;
  /** The state `engine` reads and writes. */
  state: DockviewState;
} {
  const state = createDockviewState();
  return { engine: new DockviewEngine(args[0], args[1], state), state };
}
