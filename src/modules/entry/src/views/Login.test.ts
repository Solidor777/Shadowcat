import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { test, expect, vi, afterEach } from "vitest";
import Login from "./Login.svelte";
import * as api from "../entryApi";

afterEach(() => vi.restoreAllMocks());

test("calls onAuthed after a successful login", async () => {
  vi.spyOn(api, "login").mockResolvedValue(true);
  const onAuthed = vi.fn();
  render(Login, { props: { onAuthed } });

  await fireEvent.input(screen.getByLabelText("Username"), { target: { value: "gm" } });
  await fireEvent.input(screen.getByLabelText("Password"), { target: { value: "pw" } });
  await fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

  await waitFor(() => expect(onAuthed).toHaveBeenCalledOnce());
});

test("shows an error and does not call onAuthed on failure", async () => {
  vi.spyOn(api, "login").mockResolvedValue(false);
  const onAuthed = vi.fn();
  render(Login, { props: { onAuthed } });

  await fireEvent.input(screen.getByLabelText("Username"), { target: { value: "gm" } });
  await fireEvent.input(screen.getByLabelText("Password"), { target: { value: "x" } });
  await fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(onAuthed).not.toHaveBeenCalled();
});

test("the password field has a working show/hide toggle", async () => {
  render(Login, { props: { onAuthed: vi.fn() } });
  const input = screen.getByLabelText("Password") as HTMLInputElement;
  expect(input.type).toBe("password");
  expect(input.autocomplete).toBe("current-password");
  await fireEvent.click(screen.getByRole("button", { name: "Show password" }));
  expect(input.type).toBe("text");
  await fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
  expect(input.type).toBe("password");
});

test("shows the password toggle inside the password box", () => {
  render(Login, { props: { onAuthed: vi.fn() } });
  const box = screen.getByRole("button", { name: "Show password" }).closest(".box");
  expect(box).not.toBeNull();
  expect(box?.contains(screen.getByLabelText("Password"))).toBe(true);
});

test("Login has exactly one primary button", () => {
  const { container } = render(Login, { props: { onAuthed: vi.fn() } });
  const primary = container.querySelectorAll(".btn-primary");
  expect(primary).toHaveLength(1);
  expect(primary[0].textContent?.trim()).toBe("Sign in");
});

test("the card title is the task heading and the product name is not repeated", () => {
  render(Login, { props: { onAuthed: vi.fn() } });
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sign in");
  expect(screen.queryByText("Shadowcat")).toBeNull();
});

test("the error container exists before an error is set", () => {
  const { container } = render(Login, { props: { onAuthed: vi.fn() } });
  expect(container.querySelector(".error-slot")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});
