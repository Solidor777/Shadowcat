import { render } from "@testing-library/svelte";
import { test, expect } from "vitest";
import PanelIcon from "./PanelIcon.svelte";
import { ICONS } from "./icons";
import { resolvePanelIcon } from "./panelIcon";

test("a PanelIcon naming a curated icon renders that icon's svg and no text", () => {
  const { container } = render(PanelIcon, { icon: "audio" });
  const host = container.querySelector(".icon") as HTMLElement;
  const expected = new DOMParser().parseFromString(ICONS.audio, "image/svg+xml").querySelector("path")!;
  expect(host.querySelector("svg path")!.getAttribute("d")).toBe(expected.getAttribute("d"));
  expect(host.getAttribute("aria-hidden")).toBe("true");
  expect(container.textContent?.trim()).toBe("");
});

test("a PanelIcon with any other string renders it as text and no svg", () => {
  const { container } = render(PanelIcon, { icon: "👥" });
  expect(container.querySelector("svg")).toBeNull();
  expect(container.textContent).toBe("👥");
});

test("a markup string passed as an icon renders as text and creates no element", () => {
  const markup = "<img src=x onerror=1>";
  const { container } = render(PanelIcon, { icon: markup });
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("svg")).toBeNull();
  expect(container.textContent).toBe(markup);
});

test("a string naming an inherited object member is text, not an icon", () => {
  expect(resolvePanelIcon("toString")).toEqual({ text: "toString" });
  expect(resolvePanelIcon("constructor")).toEqual({ text: "constructor" });
});

test("resolvePanelIcon returns the svg for a curated name and the text otherwise", () => {
  expect(resolvePanelIcon("audio")).toEqual({ svg: ICONS.audio });
  expect(resolvePanelIcon("C")).toEqual({ text: "C" });
});
