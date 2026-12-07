import { render } from "@testing-library/svelte";
import { test, expect } from "vitest";
import Icon from "./Icon.svelte";
import { ICONS } from "./icons";

/** A minimal stand-in for a bundled icon file. */
const SAMPLE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor"><path d="m0 0h256v256H0z"/></svg>';

test("an Icon with a label is an image with that accessible name", () => {
  const { container } = render(Icon, { svg: SAMPLE_SVG, label: "Measure" });
  const host = container.querySelector(".icon") as HTMLElement;
  expect(host.getAttribute("role")).toBe("img");
  expect(host.getAttribute("aria-label")).toBe("Measure");
  expect(host.getAttribute("aria-hidden")).toBeNull();
  expect(host.querySelector("svg")).not.toBeNull();
});

test("an Icon without a label is hidden from assistive technology", () => {
  const { container } = render(Icon, { svg: SAMPLE_SVG });
  const host = container.querySelector(".icon") as HTMLElement;
  expect(host.getAttribute("aria-hidden")).toBe("true");
  expect(host.getAttribute("role")).toBeNull();
  expect(host.getAttribute("aria-label")).toBeNull();
});

test("an Icon is 1em square by default and takes an explicit size", () => {
  const { container, rerender } = render(Icon, { svg: SAMPLE_SVG });
  const host = container.querySelector(".icon") as HTMLElement;
  expect(host.style.width).toBe("1em");
  expect(host.style.height).toBe("1em");
  rerender({ svg: SAMPLE_SVG, size: "2rem" });
  expect(host.style.width).toBe("2rem");
});

test("every curated icon is one plain svg file that inherits currentColor", () => {
  for (const [name, svg] of Object.entries(ICONS)) {
    expect(svg.startsWith("<svg"), name).toBe(true);
    expect(svg, name).toContain('fill="currentColor"');
    expect(svg, name).not.toContain("<script");
  }
});

test("the plain pause icon is its own key, distinct from the circled pause", () => {
  expect(ICONS.pausePlain).toBeTruthy();
  expect(ICONS.pausePlain).not.toBe(ICONS.pause);
});
