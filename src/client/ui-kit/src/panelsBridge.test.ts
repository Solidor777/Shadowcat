import { test, expect, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/svelte";
import type { Logger, PanelMeta, PanelSize } from "@shadowcat/core";
import { PanelsBridge, type PanelsApi, type PanelsChipsView } from "./panelsBridge.svelte";
import PanelsBridgeProbe from "./__fixtures__/PanelsBridgeProbe.svelte";

afterEach(() => cleanup());

function fakeImpl(): PanelsApi & PanelsChipsView & { calls: string[]; emitResized: (id: string, size: PanelSize) => void; emitLayouts: () => void } {
  const calls: string[] = [];
  const layoutListeners = new Set<() => void>();
  const resized = new Set<(id: string, size: PanelSize) => void>();
  const meta = new Map<string, PanelMeta>([["a", { icon: "a", labelKey: "a.tab" }]]);
  return {
    calls,
    onResized: (cb) => {
      resized.add(cb);
      return () => resized.delete(cb);
    },
    emitResized: (id, size) => {
      for (const cb of resized) cb(id, size);
    },
    emitLayouts: () => {
      for (const cb of layoutListeners) cb();
    },
    layouts: {
      list: () => ["Mock layout"],
      save: (name) => calls.push(`layouts.save:${name}`),
      load: (name) => calls.push(`layouts.load:${name}`),
      remove: (name) => calls.push(`layouts.remove:${name}`),
      subscribe: (cb) => {
        layoutListeners.add(cb);
        return () => layoutListeners.delete(cb);
      },
    },
    open: (id) => calls.push(`open:${id}`),
    close: (id) => calls.push(`close:${id}`),
    focus: (id) => calls.push(`focus:${id}`),
    toggle: (id) => calls.push(`toggle:${id}`),
    isOpen: (id) => {
      calls.push(`isOpen:${id}`);
      return false;
    },
    minimized: ["a"],
    metaMap: meta,
    restore: (id) => calls.push(`restore:${id}`),
    place: () => {}, position: () => ({ state: "closed" as const }),
    resetLayout: () => calls.push("resetLayout"),
    revealAnchor: (anchor) => {
      calls.push(`revealAnchor:${anchor}`);
      return true;
    },
  };
}

function capturingLogger(): Logger & { warnings: string[] } {
  const warnings: string[] = [];
  return {
    warnings,
    debug: () => {},
    warn: (msg) => warnings.push(msg),
    error: () => {},
  };
}

test("PanelsBridge.open before bind warns once through the injected logger, not console", () => {
  const logger = capturingLogger();
  const bridge = new PanelsBridge(logger);

  expect(() => bridge.open("a")).not.toThrow();
  expect(() => bridge.close("a")).not.toThrow();
  expect(() => bridge.focus("a")).not.toThrow();
  expect(() => bridge.toggle("a")).not.toThrow();
  expect(() => bridge.restore("a")).not.toThrow();
  expect(() => bridge.resetLayout()).not.toThrow();

  expect(logger.warnings).toHaveLength(1); // warns once, not per call
});

test("PanelsBridge.revealAnchor is false and silent before bind, and delegates once bound", () => {
  const logger = capturingLogger();
  const bridge = new PanelsBridge(logger);
  expect(bridge.revealAnchor("example.a")).toBe(false);
  expect(logger.warnings).toHaveLength(0);

  const impl = fakeImpl();
  bridge.bind(impl);
  expect(bridge.revealAnchor("example.a")).toBe(true);
  expect(impl.calls).toEqual(["revealAnchor:example.a"]);
});

test("PanelsBridge.minimized/metaMap are empty before bind", () => {
  const bridge = new PanelsBridge(capturingLogger());
  expect(bridge.minimized).toEqual([]);
  expect(bridge.metaMap.size).toBe(0);
});

test("PanelsBridge delegates to the bound implementation", () => {
  const logger = capturingLogger();
  const bridge = new PanelsBridge(logger);
  const impl = fakeImpl();

  bridge.bind(impl);
  bridge.open("a");
  bridge.close("b");
  bridge.focus("c");
  bridge.toggle("d");
  bridge.restore("e");
  bridge.resetLayout();

  expect(impl.calls).toEqual(["open:a", "close:b", "focus:c", "toggle:d", "restore:e", "resetLayout"]);
  expect(logger.warnings).toHaveLength(0);
});

test("PanelsBridge.minimized/metaMap read through to the bound implementation", () => {
  const bridge = new PanelsBridge(capturingLogger());
  const impl = fakeImpl();
  bridge.bind(impl);

  expect(bridge.minimized).toEqual(["a"]);
  expect(bridge.metaMap.get("a")).toEqual({ icon: "a", labelKey: "a.tab" });
});

// The panel host mounts (and calls `bind()`) LATER
// than other AppContext readers, so a `$derived` over `bridge.minimized` can
// evaluate first, while `#impl` is still null. A plain field would freeze
// that derived at `[]` forever; `#impl` must be reactive so a later `bind()`
// still reaches an already-evaluated reader.
test("a reader that evaluates BEFORE bind() sees the update once bind() runs", async () => {
  const bridge = new PanelsBridge(capturingLogger());
  render(PanelsBridgeProbe, { props: { bridge } });

  expect(screen.getByTestId("minimized").textContent).toBe("");

  bridge.bind(fakeImpl());

  await waitFor(() => expect(screen.getByTestId("minimized").textContent).toBe("a"));
});

test("onClosed listeners hear every notifyClosed until they unsubscribe, bound or not", () => {
  const bridge = new PanelsBridge(capturingLogger());
  const heard: string[] = [];
  const off = bridge.onClosed((id) => heard.push(id));
  bridge.notifyClosed("sheet:a");
  bridge.bind(fakeImpl());
  bridge.notifyClosed("chat");
  off();
  bridge.notifyClosed("sheet:b");
  expect(heard).toEqual(["sheet:a", "chat"]);
});

test("onResized listeners added before bind() hear the bound host's resizes until they unsubscribe", () => {
  const bridge = new PanelsBridge(capturingLogger());
  const heard: string[] = [];
  const off = bridge.onResized((id, size) => heard.push(`${id}:${size.w}x${size.h}`));
  const impl = fakeImpl();
  bridge.bind(impl);
  impl.emitResized("sheet:a", { w: 500, h: 600 });
  off();
  impl.emitResized("sheet:a", { w: 1, h: 1 });
  expect(heard).toEqual(["sheet:a:500x600"]);
});

test("PanelsBridge.layouts reads empty and warns once before bind, then forwards to the host", () => {
  const logger = capturingLogger();
  const bridge = new PanelsBridge(logger);
  expect(bridge.layouts.list()).toEqual([]);
  bridge.layouts.save("Mock layout");
  bridge.layouts.load("Mock layout");
  bridge.layouts.remove("Mock layout");
  expect(logger.warnings).toHaveLength(1);

  const impl = fakeImpl();
  bridge.bind(impl);
  expect(bridge.layouts.list()).toEqual(["Mock layout"]);
  bridge.layouts.save("a");
  bridge.layouts.load("b");
  bridge.layouts.remove("c");
  expect(impl.calls).toEqual(["layouts.save:a", "layouts.load:b", "layouts.remove:c"]);
});

test("a layouts listener added before bind hears the host's changes after it", () => {
  const bridge = new PanelsBridge(capturingLogger());
  let heard = 0;
  const off = bridge.layouts.subscribe(() => heard++);
  const impl = fakeImpl();
  bridge.bind(impl);
  impl.emitLayouts();
  expect(heard).toBe(1);
  off();
  impl.emitLayouts();
  expect(heard).toBe(1);
});
