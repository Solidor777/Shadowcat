import { expect, test } from "vitest";
import { sceneDisplayName } from "./sceneDisplayName";

const translate = (key: string, params?: Record<string, string | number>): string => key + ":" + (params?.n ?? "");

test("a named scene shows its own name", () => {
  expect(sceneDisplayName("Crypt", 1, translate)).toBe("Crypt");
});

test("an unnamed scene shows its one-based place in the list", () => {
  expect(sceneDisplayName(undefined, 1, translate)).toBe("sceneBrowser.sceneLabel:2");
  expect(sceneDisplayName(null, 0, translate)).toBe("sceneBrowser.sceneLabel:1");
});
