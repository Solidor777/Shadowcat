import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { test, expect, vi, afterEach } from "vitest";
import type { TlsStatus } from "@shadowcat/types";
import Entry from "./Entry.svelte";
import * as entryApi from "./entryApi";

afterEach(() => vi.restoreAllMocks());

const TLS: TlsStatus = {
  enabled: true,
  source: "self-signed",
  https_origins: [],
  alpn: ["h2", "http/1.1"],
};

const props = { onAuthenticated: () => true, onEnterWorld: () => {} };

async function submitLogin() {
  await waitFor(() => expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy());
  await fireEvent.input(screen.getByLabelText("Username"), { target: { value: "a" } });
  await fireEvent.input(screen.getByLabelText("Password"), { target: { value: "b" } });
  await fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

/** Submits the Setup form against a stubbed `setup` that succeeds. */
async function submitSetup() {
  vi.spyOn(entryApi, "setup").mockResolvedValue({ ok: true, status: 200 });
  await fireEvent.input(await screen.findByLabelText("Username"), { target: { value: "a" } });
  await fireEvent.input(screen.getByLabelText("Password"), { target: { value: "twelve-chars" } });
  await fireEvent.input(screen.getByLabelText("Confirm password"), { target: { value: "twelve-chars" } });
  await fireEvent.click(screen.getByRole("button", { name: "Create admin" }));
}

test("a finished Setup shows the welcome screen, and Continue leads to Login", async () => {
  vi.spyOn(entryApi, "getConfig").mockResolvedValue({ initialized: false, tls: TLS, onboardingEnabled: true });
  vi.spyOn(entryApi, "getMe").mockResolvedValue(null);
  render(Entry, props);
  await submitSetup();
  expect(await screen.findByText("Your server is ready")).toBeTruthy();
  const guide = screen.getByRole("link", { name: "Read the hosting guide" });
  expect(guide.getAttribute("href")).toContain("hosting.md");
  await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy());
});

test("a finished Setup goes straight to Login when the server switched tours off", async () => {
  vi.spyOn(entryApi, "getConfig").mockResolvedValue({ initialized: false, tls: TLS, onboardingEnabled: false });
  vi.spyOn(entryApi, "getMe").mockResolvedValue(null);
  render(Entry, props);
  await submitSetup();
  await waitFor(() => expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy());
  expect(screen.queryByText("Your server is ready")).toBeNull();
});

test("an initialized server never shows the welcome screen", async () => {
  vi.spyOn(entryApi, "getConfig").mockResolvedValue({ initialized: true, tls: TLS, onboardingEnabled: true });
  vi.spyOn(entryApi, "getMe").mockResolvedValue(null);
  render(Entry, props);
  await waitFor(() => expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy());
  expect(screen.queryByText("Your server is ready")).toBeNull();
});

test("the entry screen shows the mark and the tagline above the login form", async () => {
  vi.spyOn(entryApi, "getConfig").mockResolvedValue({ initialized: true, tls: TLS, onboardingEnabled: true });
  vi.spyOn(entryApi, "getMe").mockResolvedValue(null);
  render(Entry, props);
  const mark = await waitFor(() => {
    const el = document.querySelector("img.brand-mark") as HTMLImageElement | null;
    expect(el).toBeTruthy();
    return el as HTMLImageElement;
  });
  expect(mark.getAttribute("alt")).toBe("");
  expect(mark.getAttribute("src")?.endsWith("/icon-192.png")).toBe(true);
  const tagline = screen.getByText("A virtual tabletop you host yourself.");
  const form = await screen.findByRole("button", { name: "Sign in" });
  const before = Node.DOCUMENT_POSITION_FOLLOWING;
  expect(mark.compareDocumentPosition(tagline) & before).toBeTruthy();
  expect(tagline.compareDocumentPosition(form) & before).toBeTruthy();
});

/** The brand's product-name text; every entry screen shows it, with the mark before it. */
function brandName(): HTMLElement {
  const name = document.querySelector(".brand-name") as HTMLElement | null;
  expect(name?.textContent).toBe("Shadowcat");
  const mark = document.querySelector("img.brand-mark") as HTMLElement;
  expect(mark.compareDocumentPosition(name as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  return name as HTMLElement;
}

test("every entry screen names the product beside the mark", async () => {
  vi.spyOn(entryApi, "getConfig").mockResolvedValue({ initialized: false, tls: TLS, onboardingEnabled: true });
  vi.spyOn(entryApi, "getMe").mockResolvedValue(null);
  vi.spyOn(entryApi, "listWorlds").mockResolvedValue([]);
  vi.spyOn(entryApi, "login").mockResolvedValue(true);
  const { unmount } = render(Entry, props);
  await screen.findByText("Create the admin account");
  brandName();
  await submitSetup();
  await screen.findByText("Your server is ready");
  brandName();
  await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy());
  brandName();
  await fireEvent.input(screen.getByLabelText("Username"), { target: { value: "a" } });
  await fireEvent.input(screen.getByLabelText("Password"), { target: { value: "b" } });
  await fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByText("Your worlds");
  brandName();
  unmount();
});

test("the loading step shows the entry.loading text under the brand", () => {
  vi.spyOn(entryApi, "getConfig").mockReturnValue(new Promise(() => {}));
  render(Entry, props);
  const loading = screen.getByText("Loading…");
  const mark = document.querySelector("img.brand-mark") as HTMLElement;
  expect(mark.compareDocumentPosition(loading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("the loading step is a card-shaped box with the same recipe the login card uses", () => {
  vi.spyOn(entryApi, "getConfig").mockReturnValue(new Promise(() => {}));
  render(Entry, props);
  const box = screen.getByText("Loading…").closest("main.entry");
  expect(box).toBeTruthy();
  expect(box?.getAttribute("aria-busy")).toBe("true");
});

test("uninitialized server shows Setup", async () => {
  vi.spyOn(entryApi, "getConfig").mockResolvedValue({ initialized: false, tls: TLS, onboardingEnabled: true });
  vi.spyOn(entryApi, "getMe").mockResolvedValue(null);
  render(Entry, props);
  expect(await screen.findByText("Create the admin account")).toBeTruthy();
});

test("initialized + unauthenticated shows Login", async () => {
  vi.spyOn(entryApi, "getConfig").mockResolvedValue({ initialized: true, tls: TLS, onboardingEnabled: true });
  vi.spyOn(entryApi, "getMe").mockResolvedValue(null);
  render(Entry, props);
  await waitFor(() => expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy());
});

test("authenticated shows WorldSelect", async () => {
  vi.spyOn(entryApi, "getConfig").mockResolvedValue({ initialized: true, tls: TLS, onboardingEnabled: true });
  vi.spyOn(entryApi, "getMe").mockResolvedValue({ id: "u1" });
  vi.spyOn(entryApi, "listWorlds").mockResolvedValue([]);
  render(Entry, props);
  expect(await screen.findByText("Your worlds")).toBeTruthy();
});

test("advances to world-select when onAuthenticated reports success", async () => {
  vi.spyOn(entryApi, "getConfig").mockResolvedValue({ initialized: true, tls: TLS, onboardingEnabled: true });
  vi.spyOn(entryApi, "getMe").mockResolvedValue(null); // unauth → starts at login
  vi.spyOn(entryApi, "login").mockResolvedValue(true);
  vi.spyOn(entryApi, "listWorlds").mockResolvedValue([]);
  render(Entry, { onAuthenticated: () => true, onEnterWorld: () => {} });
  await submitLogin();
  expect(await screen.findByText("Your worlds")).toBeTruthy();
});

test("returns to login when the post-login identity fetch fails", async () => {
  vi.spyOn(entryApi, "getConfig").mockResolvedValue({ initialized: true, tls: TLS, onboardingEnabled: true });
  vi.spyOn(entryApi, "getMe").mockResolvedValue(null);
  vi.spyOn(entryApi, "login").mockResolvedValue(true); // login POST succeeds...
  render(Entry, { onAuthenticated: () => false, onEnterWorld: () => {} }); // ...but identity fetch failed
  await submitLogin();
  // No recovery-into-worlds: the user is returned to login, never stranded on world-select.
  await waitFor(() => expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy());
  expect(screen.queryByText("Your worlds")).toBeNull();
});

test("Setup has exactly one primary button", async () => {
  vi.spyOn(entryApi, "getConfig").mockResolvedValue({ initialized: false, tls: TLS, onboardingEnabled: true });
  vi.spyOn(entryApi, "getMe").mockResolvedValue(null);
  const { container } = render(Entry, props);
  await screen.findByText("Create the admin account");
  const primary = container.querySelectorAll(".btn-primary");
  expect(primary).toHaveLength(1);
  expect(primary[0].textContent?.trim()).toBe("Create admin");
});

test("Welcome has exactly one primary button", async () => {
  vi.spyOn(entryApi, "getConfig").mockResolvedValue({ initialized: false, tls: TLS, onboardingEnabled: true });
  vi.spyOn(entryApi, "getMe").mockResolvedValue(null);
  const { container } = render(Entry, props);
  await submitSetup();
  await screen.findByText("Your server is ready");
  const primary = container.querySelectorAll(".btn-primary");
  expect(primary).toHaveLength(1);
  expect(primary[0].textContent?.trim()).toBe("Continue");
});

test("the login screen prints the product name once", async () => {
  vi.spyOn(entryApi, "getConfig").mockResolvedValue({ initialized: true, tls: TLS, onboardingEnabled: true });
  vi.spyOn(entryApi, "getMe").mockResolvedValue(null);
  render(Entry, props);
  await screen.findByRole("button", { name: "Sign in" });
  expect(screen.getAllByText("Shadowcat")).toHaveLength(1);
});
