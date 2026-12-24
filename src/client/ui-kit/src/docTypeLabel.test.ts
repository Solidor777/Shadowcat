// @vitest-environment node
import { expect, test } from "vitest";
import { docTypeLabel } from "./docTypeLabel";
import { en } from "./locales/en";

/** Translates through the built-in catalog plus one module's messages, echoing a missing key. */
const catalog: Record<string, unknown> = { ...en, "docType.vehicle": "vehicle", "docTypes.vehicle": "vehicles" };
const t = (key: string): string => (typeof catalog[key] === "string" ? (catalog[key] as string) : key);

test("names a built-in type, a module's type with a message, and one without by its type name", () => {
  expect([docTypeLabel(t, "wall"), docTypeLabel(t, "wall", true)]).toEqual(["wall", "walls"]);
  expect(docTypeLabel(t, "vehicle", true)).toBe("vehicles");
  expect(docTypeLabel(t, "starship", true)).toBe("starship");
});
