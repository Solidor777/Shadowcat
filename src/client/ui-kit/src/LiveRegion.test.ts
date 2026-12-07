import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/svelte";
import { tick } from "svelte";
import LiveRegion from "./LiveRegion.svelte";

afterEach(cleanup);

/** @returns The live region element of the rendered component. */
function region(container: HTMLElement): HTMLElement {
  return container.querySelector("[aria-live]") as HTMLElement;
}

describe("LiveRegion", () => {
  it("is in the page empty at mount and polite by default", () => {
    const { container } = render(LiveRegion, { props: { message: "" } });
    expect(region(container).textContent).toBe("");
    expect(region(container).getAttribute("aria-live")).toBe("polite");
  });

  it("writes the text after mount when the message changes", async () => {
    const { container, rerender } = render(LiveRegion, { props: { message: "" } });
    await rerender({ message: "Invite created" });
    await tick();
    expect(region(container).textContent).toBe("Invite created");
  });

  it("carries assertive politeness when asked", () => {
    const { container } = render(LiveRegion, { props: { message: "", politeness: "assertive" } });
    expect(region(container).getAttribute("aria-live")).toBe("assertive");
  });
});
