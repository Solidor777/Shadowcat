// @vitest-environment node
// Stubs `matchMedia` per case; `deviceClass` reads its queries at module load, so each case
// re-imports the module under a fresh stub.
import { afterEach, expect, test, vi } from "vitest";

// Compiles the Svelte module during collection: the first dynamic import inside a test body
// queues behind the other test files' transforms and can outlast the per-test timeout.
await import("./deviceClass.svelte");

/** Stubs `matchMedia` so the compact query (`min-width: 48rem`) and the coarse-pointer query answer as given.
 * @param wide Whether the viewport is at or above the compact breakpoint.
 * @param coarse Whether the primary pointer is coarse.
 * @example stubMedia(true, false);
 */
function stubMedia(wide: boolean, coarse: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width") ? wide : coarse,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

test("a compact viewport is a phone, whatever the pointer", async () => {
  vi.resetModules();
  stubMedia(false, true);
  const { deviceClass } = await import("./deviceClass.svelte");
  expect(deviceClass()).toBe("phone");
});

test("a wide viewport with a coarse pointer is a tablet", async () => {
  vi.resetModules();
  stubMedia(true, true);
  const { deviceClass } = await import("./deviceClass.svelte");
  expect(deviceClass()).toBe("tablet");
});

test("a wide viewport with a fine pointer is a pc", async () => {
  vi.resetModules();
  stubMedia(true, false);
  const { deviceClass } = await import("./deviceClass.svelte");
  expect(deviceClass()).toBe("pc");
});

test("without matchMedia the class is pc", async () => {
  vi.resetModules();
  const { deviceClass } = await import("./deviceClass.svelte");
  expect(deviceClass()).toBe("pc");
});
