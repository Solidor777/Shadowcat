import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { test, expect, vi, afterEach } from "vitest";
import WorldSelect from "./WorldSelect.svelte";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as api from "../entryApi";

afterEach(() => vi.restoreAllMocks());

/**
 * Read the `max-width` the `.entry` rule declares in a view's stylesheet. jsdom does not apply
 * component styles, so the declared source value is the observable.
 * @param view The view's file name inside this directory.
 * @returns The declared value, e.g. `22rem`.
 * @example
 * ```
 * entryMaxWidth("Login.svelte"); // "22rem"
 * ```
 */
function entryMaxWidth(view: string): string | undefined {
  const source = readFileSync(join(import.meta.dirname, view), "utf8");
  return /\.entry\s*\{[^}]*?max-width:\s*([^;]+);/.exec(source)?.[1];
}

test("renders inside the shared entry card at the shared column width", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([]);
  const { container } = render(WorldSelect, { props: { onEnter: vi.fn() } });
  await waitFor(() => expect(screen.getByText("No worlds yet.")).toBeTruthy());
  expect(container.querySelector("main.entry")).toBeTruthy();
  expect(entryMaxWidth("WorldSelect.svelte")).toBe(entryMaxWidth("Login.svelte"));
  expect(entryMaxWidth("WorldSelect.svelte")).toBe(entryMaxWidth("Setup.svelte"));
});

test("lists worlds and enters the chosen one", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([
    { id: "w1", name: "Alpha", role: "gm" },
    { id: "w2", name: "Beta", role: "player" },
  ]);
  const onEnter = vi.fn();
  render(WorldSelect, { props: { onEnter } });

  await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());
  await fireEvent.click(screen.getByRole("button", { name: /Alpha/ }));
  expect(onEnter).toHaveBeenCalledWith("w1");
});

test("delete affordance is gm-only and arms on exact name", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([
    { id: "w1", name: "Alpha", role: "gm" },
    { id: "w2", name: "Beta", role: "player" },
  ]);
  const del = vi.spyOn(api, "deleteWorld").mockResolvedValue(undefined);
  render(WorldSelect, { props: { onEnter: vi.fn() } });

  expect(await screen.findAllByRole("button", { name: "Delete" })).toHaveLength(1);
  await fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  const confirm = screen.getByRole("button", { name: "Delete forever" }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  await fireEvent.input(screen.getByLabelText(/Type the world name/), {
    target: { value: "Alph" },
  });
  expect(confirm.disabled).toBe(true);
  await fireEvent.input(screen.getByLabelText(/Type the world name/), {
    target: { value: "Alpha" },
  });
  expect(confirm.disabled).toBe(false);
  await fireEvent.click(confirm);
  expect(del).toHaveBeenCalledWith("w1");
});

test("delete failure shows the delete error", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([
    { id: "w1", name: "Alpha", role: "gm" },
  ]);
  vi.spyOn(api, "deleteWorld").mockRejectedValue(new Error("403"));
  render(WorldSelect, { props: { onEnter: vi.fn() } });

  await fireEvent.click(
    await screen.findByRole("button", { name: "Delete" }),
  );
  await fireEvent.input(screen.getByLabelText(/Type the world name/), {
    target: { value: "Alpha" },
  });
  await fireEvent.click(screen.getByRole("button", { name: "Delete forever" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("Could not delete the world."),
  );
});

test("redeeming an invite enters the world it seats the caller in", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([]);
  const accept = vi
    .spyOn(api, "acceptInvite")
    .mockResolvedValue({ id: "w9", name: "Invited", role: "player" });
  const onEnter = vi.fn();
  render(WorldSelect, { props: { onEnter } });

  await fireEvent.input(screen.getByLabelText("Invite code"), {
    target: { value: "  code-abc  " },
  });
  await fireEvent.click(screen.getByText("Join with an invite code"));

  await waitFor(() => expect(accept).toHaveBeenCalledWith("code-abc"));
  await waitFor(() => expect(onEnter).toHaveBeenCalledWith("w9"));
});

test("an unusable invite reports one generic failure and enters nothing", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([]);
  // The server answers unknown / expired / revoked / already-used identically;
  // the view must not try to explain which.
  vi.spyOn(api, "acceptInvite").mockResolvedValue(null);
  const onEnter = vi.fn();
  render(WorldSelect, { props: { onEnter } });

  await fireEvent.input(screen.getByLabelText("Invite code"), {
    target: { value: "no-such-code" },
  });
  await fireEvent.click(screen.getByText("Join with an invite code"));

  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That invite code is not usable."));
  expect(onEnter).not.toHaveBeenCalled();
});

test("World select has exactly one primary button", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([{ id: "w1", name: "Alpha", role: "gm" }]);
  const { container } = render(WorldSelect, { props: { onEnter: vi.fn() } });
  await screen.findByText("Alpha");
  const primary = container.querySelectorAll(".btn-primary");
  expect(primary).toHaveLength(1);
  expect(primary[0].textContent?.trim()).toBe("Create world");
});

test("World select's Delete button is the danger outline", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([{ id: "w1", name: "Alpha", role: "gm" }]);
  render(WorldSelect, { props: { onEnter: vi.fn() } });
  const del = await screen.findByRole("button", { name: "Delete" });
  expect(del.classList.contains("btn-danger")).toBe(true);
});

test("World select's delete confirm button is the filled danger", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([{ id: "w1", name: "Alpha", role: "gm" }]);
  render(WorldSelect, { props: { onEnter: vi.fn() } });
  await fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  const confirm = screen.getByRole("button", { name: "Delete forever" });
  expect(confirm.classList.contains("btn-danger-filled")).toBe(true);
});

test("the create and invite fields carry visible labels instead of placeholders", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([]);
  render(WorldSelect, { props: { onEnter: vi.fn() } });
  for (const text of ["New world name", "Invite code"]) {
    const input = screen.getByLabelText(text) as HTMLInputElement;
    expect(input.labels).toHaveLength(1);
    expect(input.labels?.[0].textContent?.trim()).toBe(text);
    expect(input.placeholder).toBe("");
  }
});
