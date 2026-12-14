import { describe, it, expect, vi } from "vitest";
import { HookBus, silentLogger, type Contribution, type ModuleContext } from "@shadowcat/core";
import initiativeTracker from "./index";

describe("initiativeTracker.register", () => {
  it("the example defines the hook it emits", async () => {
    const bus = new HookBus(silentLogger);
    const contributions: Contribution[] = [];
    const ctx: Pick<ModuleContext, "hooks" | "i18n" | "contributions"> = {
      hooks: {
        defineHook: (name, def) => bus.defineHook(name, def),
        on: (name, handler, opts) => bus.on(name, handler, opts),
        emitInfo: (name, payload) => bus.emitInfo(name, payload),
        emitMutate: (_name, payload) => Promise.resolve(payload),
        emitCancel: () => Promise.resolve({ cancelled: false }),
      },
      i18n: { addMessages: () => {} },
      contributions: {
        contribute: (c) => {
          contributions.push(c);
          return () => {};
        },
      },
    };
    initiativeTracker.register(ctx as ModuleContext);

    const listener = vi.fn();
    bus.on("example-initiative-tracker:scene-click", listener);
    const tool = contributions.find((c) => c.sceneTool)?.sceneTool;
    tool?.onSceneClick?.(3, 4);
    await vi.waitFor(() => expect(listener).toHaveBeenCalledWith({ x: 3, y: 4 }));
  });
});
