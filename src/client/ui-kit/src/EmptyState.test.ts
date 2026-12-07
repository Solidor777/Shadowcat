import { describe, it, expect, afterEach, vi } from "vitest";
import { render, fireEvent, cleanup, screen } from "@testing-library/svelte";
import EmptyState from "./EmptyState.svelte";

afterEach(cleanup);

describe("EmptyState", () => {
  it("shows the icon and the message with no button when no action is given", () => {
    const { container } = render(EmptyState, { props: { icon: "more", message: "Nothing here" } });
    expect(container.querySelector("svg")).not.toBeNull();
    expect(screen.getByText("Nothing here")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows one action button that calls onaction", async () => {
    const onaction = vi.fn();
    render(EmptyState, { props: { icon: "more", message: "Nothing here", actionLabel: "Add", onaction } });
    await fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(onaction).toHaveBeenCalledOnce();
  });
});
