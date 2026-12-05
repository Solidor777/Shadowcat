import { render, screen } from "@testing-library/svelte";
import { test, expect, vi } from "vitest";

/** The device class the mocked `deviceClass` reports. */
const device = vi.hoisted(() => ({ cls: "pc" as "pc" | "tablet" | "phone" }));

vi.mock("@shadowcat/ui-kit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@shadowcat/ui-kit")>()),
  deviceClass: () => device.cls,
}));

import Login from "./Login.svelte";

test("the username field has focus on arrival with a mouse-and-keyboard device", () => {
  device.cls = "pc";
  render(Login, { props: { onAuthed: vi.fn() } });
  expect(document.activeElement).toBe(screen.getByLabelText("Username"));
});

test("no field takes focus on a touch device, so the keyboard does not cover the card", () => {
  device.cls = "tablet";
  render(Login, { props: { onAuthed: vi.fn() } });
  expect(document.activeElement).toBe(document.body);
});
