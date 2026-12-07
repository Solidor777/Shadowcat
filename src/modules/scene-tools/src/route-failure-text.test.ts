// @vitest-environment node
// Pure data under test: no DOM is touched.
import { test, expect } from "vitest";
import { en } from "../../../client/ui-kit/src/locales/en";

test("the no-route notice names the likely causes", () => {
  const text = en["tools.moveNoRoute"];
  expect(text).toMatch(/wall/i);
  expect(text).toMatch(/door/i);
  expect(text).toMatch(/enter/i);
  expect(text).toMatch(/movement/i);
});
