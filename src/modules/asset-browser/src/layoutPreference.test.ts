import { test, expect } from "vitest";
import {
  AssetLayoutPreference,
  ASSET_LAYOUT_STORAGE_KEY,
  ASSET_HORIZONTAL_MIN_PX,
  ASSET_HORIZONTAL_MIN_RATIO,
  resolveLayout,
} from "./layoutPreference.svelte";

/** An in-memory stand-in for `localStorage`. */
function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

test("auto resolves horizontal only when the box is wide enough and wide against its height", () => {
  expect(resolveLayout("auto", 1200, 700)).toBe("horizontal");
  expect(resolveLayout("auto", 834, 1194)).toBe("vertical");
  expect(resolveLayout("auto", ASSET_HORIZONTAL_MIN_PX - 1, 100)).toBe("vertical");
  expect(resolveLayout("auto", ASSET_HORIZONTAL_MIN_PX, ASSET_HORIZONTAL_MIN_PX / ASSET_HORIZONTAL_MIN_RATIO)).toBe("horizontal");
  expect(resolveLayout("auto", 800, 800 / ASSET_HORIZONTAL_MIN_RATIO + 1)).toBe("vertical");
});

test("an explicit choice ignores the size", () => {
  expect(resolveLayout("vertical", 2000, 100)).toBe("vertical");
  expect(resolveLayout("horizontal", 100, 2000)).toBe("horizontal");
});

test("the preference defaults to auto, persists a choice, and rejects a stored non-choice", () => {
  const storage = memoryStore({ [ASSET_LAYOUT_STORAGE_KEY]: "sideways" });
  const pref = new AssetLayoutPreference(storage);
  expect(pref.value).toBe("auto");
  pref.set("horizontal");
  expect(pref.value).toBe("horizontal");
  expect(new AssetLayoutPreference(storage).value).toBe("horizontal");
});
