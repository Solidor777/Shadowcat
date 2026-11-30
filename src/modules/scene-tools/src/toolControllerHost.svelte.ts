import type { ToolController } from "./controller.svelte";

/** Hands the tool rail's `ToolController` to the dockable panels that render its state (the tool
 * options and the selection inspector). The rail owns the controller because it builds it from
 * the app context and the rail's own reactive state; a panel mounts elsewhere in the tree and
 * cannot reach it through component context. */
export class ToolControllerHost {
  /** The mounted rail's controller, or `null` while no rail is mounted. */
  current = $state<ToolController | null>(null);

  /** The mounted rail's controller, for a component that only renders while one exists.
   * @returns The current controller.
   * @throws When no rail is mounted.
   * @example
   * ```
   * toolControllerHost.require().active;
   * ```
   */
  require(): ToolController {
    if (this.current === null) throw new Error("scene-tools: no tool rail is mounted");
    return this.current;
  }
}

/** The one host the rail publishes its controller to. */
export const toolControllerHost = new ToolControllerHost();
