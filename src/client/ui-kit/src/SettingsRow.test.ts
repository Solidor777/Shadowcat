import { describe, it, expect, afterEach, vi } from "vitest";
import { render, fireEvent, cleanup, screen } from "@testing-library/svelte";
import { createRawSnippet } from "svelte";
import SettingsRow from "./SettingsRow.svelte";

afterEach(cleanup);

const control = createRawSnippet(() => ({ render: () => '<input id="rot" />' }));

describe("SettingsRow", () => {
  it("shows the label tied to the control and no reset button when unchanged", () => {
    render(SettingsRow, { props: { label: "Rotation", controlId: "rot", children: control, onreset: vi.fn() } });
    expect(screen.getByLabelText("Rotation")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows a named reset button when changed and calls onreset", async () => {
    const onreset = vi.fn();
    render(SettingsRow, { props: { label: "Rotation", changed: true, onreset, children: control } });
    const button = screen.getByRole("button", { name: "Reset Rotation" });
    expect(button.getAttribute("title")).toBe("Reset");
    await fireEvent.click(button);
    expect(onreset).toHaveBeenCalledOnce();
  });

  it("shows the description when given", () => {
    render(SettingsRow, { props: { label: "Rotation", description: "Degrees", children: control } });
    expect(screen.getByText("Degrees")).toBeTruthy();
  });
});
