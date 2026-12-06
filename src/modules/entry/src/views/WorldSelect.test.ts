import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { test, expect, vi, afterEach } from "vitest";
import WorldSelect from "./WorldSelect.svelte";
import worldSelectSource from "./WorldSelect.svelte?raw";
import loginSource from "./Login.svelte?raw";
import setupSource from "./Setup.svelte?raw";
import * as api from "../entryApi";

afterEach(() => vi.restoreAllMocks());

/**
 * Open the row menu of the first world and choose its Delete item, which arms the typed-name confirmation.
 * @example
 * ```
 * await armFirstWorldDelete();
 * ```
 */
async function armFirstWorldDelete(): Promise<void> {
  await fireEvent.click(await screen.findByRole("button", { name: "Actions" }));
  await fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
}

/**
 * Read the `max-width` the `.entry` rule declares in a view's stylesheet. jsdom does not apply
 * component styles, so the declared source value is the observable.
 * @param source The view's source text, from a `?raw` import.
 * @returns The declared value, e.g. `22rem`.
 * @example
 * ```
 * entryMaxWidth(loginSource); // "22rem"
 * ```
 */
function entryMaxWidth(source: string): string | undefined {
  return /\.entry\s*\{[^}]*?max-width:\s*([^;]+);/.exec(source)?.[1];
}

test("renders inside the shared entry card at the shared column width", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([]);
  const { container } = render(WorldSelect, { props: { onEnter: vi.fn() } });
  await waitFor(() => expect(screen.getByText(/^No worlds yet\./)).toBeTruthy());
  expect(container.querySelector("main.entry")).toBeTruthy();
  expect(entryMaxWidth(worldSelectSource)).toBe(entryMaxWidth(loginSource));
  expect(entryMaxWidth(worldSelectSource)).toBe(entryMaxWidth(setupSource));
});

/**
 * Read the declaration block of the first rule whose selector matches `selector`.
 * @param selector The exact selector text, e.g. `li .row .enter`.
 * @returns The text between the rule's braces, or an empty string.
 * @example
 * ```
 * ruleBody("li .row .enter"); // "flex: 1; ..."
 * ```
 */
function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(worldSelectSource)?.[1] ?? "";
}

test("a long unbroken world name wraps inside the row instead of pushing the buttons out", () => {
  const enter = ruleBody("li .row .enter");
  expect(enter).toMatch(/min-width:\s*0;/);
  expect(enter).toMatch(/overflow-wrap:\s*anywhere;/);
});

test("the delete-confirm, create and invite rows wrap and their inputs stay inside their labels", () => {
  expect(ruleBody(".confirm-delete")).toMatch(/flex-wrap:\s*wrap;/);
  expect(ruleBody("form")).toMatch(/flex-wrap:\s*wrap;/);
  const label = ruleBody(".confirm-delete label");
  expect(label).toMatch(/display:\s*grid;/);
  expect(label).toMatch(/gap:\s*var\(--gap-group\);/);
  expect(label).toMatch(/min-width:\s*0;/);
  const input = ruleBody("label input");
  expect(input).toMatch(/width:\s*100%;/);
  expect(input).toMatch(/min-width:\s*0;/);
  expect(ruleBody("input")).toBe("");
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

  expect(await screen.findAllByRole("button", { name: "Actions" })).toHaveLength(1);
  await armFirstWorldDelete();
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

  await armFirstWorldDelete();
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

test("World select with worlds: each world row and Create world are the primary buttons", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([{ id: "w1", name: "Alpha", role: "gm" }]);
  const { container } = render(WorldSelect, { props: { onEnter: vi.fn() } });
  await screen.findByText("Alpha");
  const primary = container.querySelectorAll(".btn-primary");
  expect([...primary].map((b) => b.textContent?.replace(/\s+/g, " ").trim())).toEqual(["Alpha (gm) ›", "Create world"]);
});

test("World select shows no standing Delete button: Delete is a danger item in the row menu", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([{ id: "w1", name: "Alpha", role: "gm" }]);
  render(WorldSelect, { props: { onEnter: vi.fn() } });
  await screen.findByRole("button", { name: "Actions" });
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  await fireEvent.click(screen.getByRole("button", { name: "Actions" }));
  expect(screen.getByRole("menuitem", { name: "Delete" }).classList.contains("danger")).toBe(true);
});

test("choosing Delete from the row menu deletes nothing until the typed name is confirmed", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([{ id: "w1", name: "Alpha", role: "gm" }]);
  const del = vi.spyOn(api, "deleteWorld").mockResolvedValue(undefined);
  render(WorldSelect, { props: { onEnter: vi.fn() } });
  await armFirstWorldDelete();
  expect(del).not.toHaveBeenCalled();
  expect((screen.getByRole("button", { name: "Delete forever" }) as HTMLButtonElement).disabled).toBe(true);
});

test("World select's delete confirm button is the filled danger", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([{ id: "w1", name: "Alpha", role: "gm" }]);
  render(WorldSelect, { props: { onEnter: vi.fn() } });
  await armFirstWorldDelete();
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

test("the empty list points at the invite field", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([]);
  render(WorldSelect, { props: { onEnter: vi.fn() } });
  expect(
    await screen.findByText("No worlds yet. Paste the invite code from your GM below to join one."),
  ).toBeTruthy();
});

test("Create world disables and reads Creating... while the request runs", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([]);
  let finish: (w: { id: string; name: string; role: "gm" }) => void = () => {};
  vi.spyOn(api, "createWorld").mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const onEnter = vi.fn();
  render(WorldSelect, { props: { onEnter } });
  await fireEvent.input(screen.getByLabelText("New world name"), { target: { value: "Gamma" } });
  await fireEvent.click(screen.getByRole("button", { name: "Create world" }));

  const pending = await screen.findByRole("button", { name: "Creating..." });
  expect((pending as HTMLButtonElement).disabled).toBe(true);
  finish({ id: "w3", name: "Gamma", role: "gm" });
  await waitFor(() => expect(onEnter).toHaveBeenCalledWith("w3"));
});

test("Join disables and reads Joining... while the request runs, then names the world and role", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([]);
  let finish: (w: { id: string; name: string; role: "player" }) => void = () => {};
  vi.spyOn(api, "acceptInvite").mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const onEnter = vi.fn();
  render(WorldSelect, { props: { onEnter } });
  await fireEvent.input(screen.getByLabelText("Invite code"), { target: { value: "code-abc" } });
  await fireEvent.click(screen.getByText("Join with an invite code"));

  const pending = await screen.findByRole("button", { name: "Joining..." });
  expect((pending as HTMLButtonElement).disabled).toBe(true);
  finish({ id: "w9", name: "Invited", role: "player" });
  await waitFor(() => expect(onEnter).toHaveBeenCalledWith("w9"));
  expect(screen.getByRole("status").textContent).toBe("Joined Invited as player.");
});

test("a failed invite restores the Join button", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([]);
  vi.spyOn(api, "acceptInvite").mockResolvedValue(null);
  render(WorldSelect, { props: { onEnter: vi.fn() } });
  await fireEvent.input(screen.getByLabelText("Invite code"), { target: { value: "bad" } });
  await fireEvent.click(screen.getByText("Join with an invite code"));
  await screen.findByRole("alert");
  expect(screen.getByRole("button", { name: "Join with an invite code" })).toBeTruthy();
});

test("entering a world shows a status line naming the world and role and disables the enter buttons", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([
    { id: "w1", name: "Alpha", role: "gm" },
    { id: "w2", name: "Beta", role: "player" },
  ]);
  render(WorldSelect, { props: { onEnter: vi.fn() } });
  await fireEvent.click(await screen.findByRole("button", { name: /Beta/ }));
  expect(screen.getByRole("status").textContent).toBe("Entering Beta as player...");
  expect((screen.getByRole("button", { name: /Alpha/ }) as HTMLButtonElement).disabled).toBe(true);
});

test("each world row carries a decorative chevron that leaves the accessible name unchanged", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([{ id: "w2", name: "Beta", role: "player" }]);
  render(WorldSelect, { props: { onEnter: vi.fn() } });
  const row = await screen.findByRole("button", { name: "Beta (player)" });
  const chevron = row.querySelector(".chevron");
  expect(chevron?.getAttribute("aria-hidden")).toBe("true");
});

test("draws each world row's menu button outlined", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([
    { id: "w1", name: "Alpha", role: "gm" },
    { id: "w2", name: "Beta", role: "gm" },
  ]);
  render(WorldSelect, { props: { onEnter: vi.fn() } });
  const triggers = await screen.findAllByRole("button", { name: "Actions" });
  expect(triggers).toHaveLength(2);
  for (const trigger of triggers) expect(trigger.classList.contains("outlined")).toBe(true);
});

test("the row menu button sits a full spacing step away from the enter button", () => {
  expect(ruleBody("li .row")).toMatch(/gap:\s*var\(--space-4\);/);
});

/**
 * The two form buttons' accessible names, in document order.
 * @returns The names of the Create world and Join buttons as they appear in the DOM.
 * @example
 * ```
 * formButtonOrder(); // ["Join with an invite code", "Create world"]
 * ```
 */
function formButtonOrder(): string[] {
  return screen
    .getAllByRole("button")
    .map((b) => b.textContent?.trim() ?? "")
    .filter((n) => n === "Create world" || n === "Join with an invite code");
}

test("with no worlds the invite form comes first and Create is the quiet button, each form under a heading", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([]);
  render(WorldSelect, { props: { onEnter: vi.fn() } });
  await waitFor(() => expect(formButtonOrder()).toEqual(["Join with an invite code", "Create world"]));
  expect(screen.getByRole("heading", { name: "New world" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Invitation" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Create world" }).classList.contains("btn-primary")).toBe(false);
  expect(screen.getByRole("button", { name: "Join with an invite code" }).classList.contains("btn-primary")).toBe(true);
});

test("with worlds the Create form stays first and primary, and each world row is a primary button", async () => {
  vi.spyOn(api, "listWorlds").mockResolvedValue([{ id: "w1", name: "Alpha", role: "player" }]);
  render(WorldSelect, { props: { onEnter: vi.fn() } });
  const row = await screen.findByRole("button", { name: "Alpha (player)" });
  expect(row.classList.contains("btn-primary")).toBe(true);
  expect(formButtonOrder()).toEqual(["Create world", "Join with an invite code"]);
  expect(screen.getByRole("button", { name: "Create world" }).classList.contains("btn-primary")).toBe(true);
  expect(screen.getByRole("button", { name: "Join with an invite code" }).classList.contains("btn-primary")).toBe(false);
});
