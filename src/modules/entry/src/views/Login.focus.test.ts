import { render, screen } from "@testing-library/svelte";
import { test, expect, vi } from "vitest";

/** The device class the mocked `deviceClass` reports. */
const device = vi.hoisted(() => ({ cls: "pc" as "pc" | "tablet" | "phone" }));

vi.mock("@shadowcat/ui-kit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@shadowcat/ui-kit")>()),
  deviceClass: () => device.cls,
}));

import Login from "./Login.svelte";

test.each(["pc", "tablet", "phone"] as const)("the username field has focus on arrival on a %s", (cls) => {
  device.cls = cls;
  render(Login, { props: { onAuthed: vi.fn() } });
  expect(document.activeElement).toBe(screen.getByLabelText("Username"));
});
