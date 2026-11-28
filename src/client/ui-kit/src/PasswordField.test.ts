import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import PasswordField from "./PasswordField.svelte";

describe("PasswordField", () => {
  it("labels the input and starts masked", () => {
    render(PasswordField, { props: { value: "", label: "Password", autocomplete: "new-password" } });
    const input = screen.getByLabelText("Password") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.getAttribute("autocomplete")).toBe("new-password");
  });

  it("toggles the input type and aria-pressed", async () => {
    render(PasswordField, { props: { value: "", label: "Password", autocomplete: "new-password" } });
    const input = screen.getByLabelText("Password") as HTMLInputElement;
    const toggle = screen.getByRole("button", { name: "Show password" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await fireEvent.click(toggle);
    expect(input.type).toBe("text");
    const hide = screen.getByRole("button", { name: "Hide password" });
    expect(hide.getAttribute("aria-pressed")).toBe("true");
    await fireEvent.click(hide);
    expect(input.type).toBe("password");
  });

  it("does not submit a form when the toggle is pressed", () => {
    render(PasswordField, { props: { value: "", label: "Password", autocomplete: "new-password" } });
    expect(screen.getByRole("button", { name: "Show password" }).getAttribute("type")).toBe("button");
  });
});
