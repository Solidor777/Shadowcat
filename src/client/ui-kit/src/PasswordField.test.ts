import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import PasswordField from "./PasswordField.svelte";
import { ICONS } from "./icons";

/**
 * The markup a raw icon string becomes once the browser parses it, so a rendered icon compares
 * equal to its source regardless of attribute normalisation.
 * @param raw The raw SVG text from `ICONS`.
 * @returns The parsed `svg` element's inner markup.
 * @example
 * ```ts
 * parsedIcon(ICONS.eyeSlash);
 * ```
 */
function parsedIcon(raw: string): string {
  const holder = document.createElement("div");
  holder.innerHTML = raw;
  return holder.querySelector("svg")?.innerHTML ?? "";
}

describe("PasswordField", () => {
  it("labels the input and starts masked", () => {
    render(PasswordField, { props: { value: "", label: "Password", autocomplete: "new-password" } });
    const input = screen.getByLabelText("Password") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.getAttribute("autocomplete")).toBe("new-password");
  });

  it("toggles the input type and flips the button name", async () => {
    render(PasswordField, { props: { value: "", label: "Password", autocomplete: "new-password" } });
    const input = screen.getByLabelText("Password") as HTMLInputElement;
    const toggle = screen.getByRole("button", { name: "Show password" });
    await fireEvent.click(toggle);
    expect(input.type).toBe("text");
    const hide = screen.getByRole("button", { name: "Hide password" });
    await fireEvent.click(hide);
    expect(input.type).toBe("password");
  });

  it("passes the id prop to the input", () => {
    render(PasswordField, {
      props: { value: "", label: "Password", autocomplete: "new-password", id: "pw-custom" },
    });
    expect(screen.getByLabelText("Password").id).toBe("pw-custom");
  });

  it("writes typed text back through the bindable value", async () => {
    let bound = "seed";
    render(PasswordField, {
      props: {
        get value() {
          return bound;
        },
        set value(v: string) {
          bound = v;
        },
        label: "Password",
        autocomplete: "new-password",
      },
    });
    const input = screen.getByLabelText("Password") as HTMLInputElement;
    expect(input.value).toBe("seed");
    await fireEvent.input(input, { target: { value: "typed" } });
    expect(bound).toBe("typed");
  });

  it("marks the input required when asked", () => {
    render(PasswordField, {
      props: { value: "", label: "Password", autocomplete: "new-password", required: true },
    });
    expect((screen.getByLabelText("Password") as HTMLInputElement).required).toBe(true);
  });

  it("does not submit a form when the toggle is pressed", async () => {
    const onSubmit = vi.fn((e: Event) => e.preventDefault());
    const form = document.createElement("form");
    form.addEventListener("submit", onSubmit);
    document.body.appendChild(form);
    try {
      render(PasswordField, {
        target: form,
        props: { value: "", label: "Password", autocomplete: "new-password" },
      });
      await fireEvent.click(screen.getByRole("button", { name: "Show password" }));
      expect(onSubmit).not.toHaveBeenCalled();
    } finally {
      form.remove();
    }
  });

  it("draws the toggle inside the input's box", () => {
    render(PasswordField, { props: { value: "", label: "Password", autocomplete: "new-password" } });
    const input = screen.getByLabelText("Password");
    const toggle = screen.getByRole("button", { name: "Show password" });
    const box = toggle.closest(".box");
    expect(box).not.toBeNull();
    expect(input.closest(".box")).toBe(box);
  });

  it("labels the toggle with the action it performs and reports its state", async () => {
    render(PasswordField, { props: { value: "", label: "Password", autocomplete: "new-password" } });
    const show = screen.getByRole("button", { name: "Show password" });
    expect(show.getAttribute("aria-pressed")).toBe("false");
    await fireEvent.click(show);
    const hide = screen.getByRole("button", { name: "Hide password" });
    expect(hide.getAttribute("aria-pressed")).toBe("true");
  });

  it("shows the eye icon hidden and the slashed eye when revealed", async () => {
    render(PasswordField, { props: { value: "", label: "Password", autocomplete: "new-password" } });
    const toggle = screen.getByRole("button", { name: "Show password" });
    expect(toggle.querySelector("svg")?.innerHTML).toBe(parsedIcon(ICONS.eye));
    await fireEvent.click(toggle);
    expect(toggle.querySelector("svg")?.innerHTML).toBe(parsedIcon(ICONS.eyeSlash));
  });
});
