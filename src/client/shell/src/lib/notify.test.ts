import { describe, it, expect } from "vitest";
import { notifyWith } from "./notify";

/** The push function `notifyWith` takes. */
type Push = Parameters<typeof notifyWith>[0];

/** One recorded `push` call. */
interface Pushed {
  /** The level the notice was posted at. */
  level: Parameters<Push>[0];
  /** The notice text. */
  message: string;
  /** The action the notice carries, if any. */
  action: Parameters<Push>[2];
  /** The placement the notice asked for, if any. */
  placement: Parameters<Push>[4];
}

/** Builds a `notifyWith` over a recording `push` (ids `n1`, `n2`, ...) and a recording `dismiss`.
 * @returns The notify function plus the recorded pushes, issued ids and dismissed ids.
 * @example
 * ```ts
 * const { notify, pushed } = harness();
 * notify("saved");
 * pushed[0].level; // "info"
 * ```
 */
function harness() {
  const pushed: Pushed[] = [];
  const pushedIds: string[] = [];
  const dismissed: string[] = [];
  const push: Push = (level, message, action, _progress, placement) => {
    pushed.push({ level, message, action, placement });
    const id = `n${pushed.length}`;
    pushedIds.push(id);
    return id;
  };
  const notify = notifyWith(push, (id) => dismissed.push(id));
  return { notify, pushed, pushedIds, dismissed };
}

describe("notifyWith", () => {
  it("posts at the info level when no level is named", () => {
    const { notify, pushed } = harness();
    notify("saved");
    expect(pushed[0].level).toBe("info");
    expect(pushed[0].message).toBe("saved");
  });

  it("posts a named level unchanged", () => {
    const { notify, pushed } = harness();
    notify("failed", "error");
    expect(pushed[0].level).toBe("error");
  });

  it("returns a handle whose dismiss closes that notice", () => {
    const { notify, pushedIds, dismissed } = harness();
    const handle = notify("x");
    handle.dismiss();
    expect(dismissed).toEqual([pushedIds[0]]);
  });

  it("passes the placement and the action through", () => {
    const { notify, pushed } = harness();
    const placement = { screen: "top-left" } as unknown as Parameters<Push>[4];
    const action = { key: "undo", label: "Undo", run: () => {} } as unknown as Parameters<Push>[2];
    notify("moved", "info", placement, action);
    expect(pushed[0].placement).toBe(placement);
    expect(pushed[0].action).toBe(action);
  });
});
