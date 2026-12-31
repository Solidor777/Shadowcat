import { test as base, expect } from "@playwright/test";
import type { APIRequestContext, Page, Browser, BrowserContext, Request, Locator } from "@playwright/test";
import { PERFORMANCE_STORAGE_KEY } from "@shadowcat/core";
import { resolveAliasedUrl } from "../e2e-support/host-alias";
import { connectAgent } from "../../core/src/e2e/tools/support";
import type { Agent } from "../../core/src/e2e/tools/support";
import type { Asset } from "@shadowcat/types";

/** The full-fidelity mirror seed every e2e session boots with. The shell's boot-time auto
 * resolution reads the runner's hardware (a 4-vCPU CI runner resolves the mobile budget,
 * whose static-lighting/reduced-fidelity defaults break visual assertions written against
 * full fidelity), so the harness pins the per-device mirror — the same `localStorage` blob
 * the app's own persistence writes — before any page script runs. Product behavior is
 * untouched; this only makes the test environment deterministic. */
const PERFORMANCE_MIRROR_SEED = JSON.stringify({ preset: "quality", overrides: {} });

/** Registers `PERFORMANCE_MIRROR_SEED` (see its doc) on `context` for every page it hosts.
 * @param context The browser context to seed.
 * @example
 * ```
 * declare const context: import("@playwright/test").BrowserContext;
 * await seedPerformanceMirror(context);
 * ```
 */
export async function seedPerformanceMirror(context: BrowserContext): Promise<void> {
  await context.addInitScript(
    ([key, value]) => { window.localStorage.setItem(key, value); },
    [PERFORMANCE_STORAGE_KEY, PERFORMANCE_MIRROR_SEED],
  );
}

/** The suite's ONE context factory for sessions a spec creates beyond its default page
 * (invited players, observers): a plain `browser.newContext` plus the same
 * `seedPerformanceMirror` pin the auto fixture applies to the default context, so a
 * dual-session spec's second client runs the same deterministic budget as the first.
 * @param browser The Playwright browser to mint the context from.
 * @param options Forwarded verbatim to `browser.newContext`.
 * @returns The new context, already seeded.
 * @example
 * ```
 * declare const browser: import("@playwright/test").Browser;
 * const playerCtx = await newE2EContext(browser, { viewport: { width: 1600, height: 1000 } });
 * ```
 */
export async function newE2EContext(
  browser: Browser,
  options?: Parameters<Browser["newContext"]>[0],
): Promise<BrowserContext> {
  const context = await browser.newContext(options);
  await seedPerformanceMirror(context);
  return context;
}

/** Logs `page` in as `username`/`password` via the real login form. Shared by every spec (in
 * place of each file's own duplicated inline sequence) and by the worker `account` fixture below.
 *
 * INVARIANT: a failed same-origin `/assets/` fetch while the login page loads fails this call at
 * once, naming the request and its network error. The client is a module graph, so one failed
 * module fetch (measured: `net::ERR_NO_BUFFER_SPACE`, an OS socket-buffer error on the Windows
 * loopback) means the form can never mount, and without this the only symptom is a 120 s test
 * timeout reading "waiting for Username" that points at nothing.
 * @param page - The page to log in.
 * @param username - The account's username.
 * @param password - The account's password.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await login(page, "ops", "pw-boot-admin-1");
 * ```
 */
export async function login(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  let onFailed: (request: Request) => void = () => {};
  const appLoadFailure = new Promise<never>((_, reject) => {
    onFailed = (request) => {
      const errorText = request.failure()?.errorText ?? "";
      if (errorText === "net::ERR_ABORTED" || !request.url().includes("/assets/")) return;
      reject(new Error(`login page never loaded: ${request.url()} failed with ${errorText}`));
    };
  });
  appLoadFailure.catch(() => {});
  page.on("requestfailed", onFailed);
  try {
    await page.goto("/");
    const usernameField = page.getByLabel("Username");
    await Promise.race([usernameField.waitFor({ state: "visible" }), appLoadFailure]);
    await usernameField.fill(username);
  } finally {
    page.off("requestfailed", onFailed);
  }
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** This worker's programs at the agent door, one per server and world name. */
const agents = new Map<string, Promise<Agent>>();

/** The program at the agent door of a world, for setting it up and reading it back through the
 * tools. The first call of a worker for a world makes an agent key with the page's login, finds the
 * world by name and connects; later calls answer with the same program.
 *
 * INVARIANT: the page is signed in as a GM of the world.
 * @param page - A page of the server, signed in as the GM.
 * @param worldName - The world's name.
 * @returns The connected program.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * const agent = await agentFor(page, "World");
 * await agent.call("search", { query: "dragon", limit: 5 });
 * ```
 */
export function agentFor(page: Page, worldName: string): Promise<Agent> {
  // The program runs in Node, which does not accept the self-signed certificate; the HTTPS test
  // servers answer plain HTTP on the same port.
  const baseUrl = new URL(page.url()).origin.replace(/^https:/, "http:");
  const id = `${baseUrl} ${worldName}`;
  let agent = agents.get(id);
  if (!agent) {
    agent = (async () => {
      const made = await page.request.post("/api/me/agent-keys", { data: { label: "browser tests" } });
      expect(made.ok(), await made.text()).toBe(true);
      const { key } = (await made.json()) as { /** The key. */ key: string };
      const listed = await page.request.get("/api/worlds");
      const worlds = (await listed.json()) as { /** The world's id. */ id: string; /** The world's name. */ name: string }[];
      const world = worlds.find((w) => w.name === worldName);
      if (!world) throw new Error(`world ${worldName} not listed`);
      return connectAgent({ baseUrl, fixture: { world: world.id } }, key);
    })();
    agents.set(id, agent);
  }
  return agent;
}

/** The largest file `asset_upload` takes; a larger one is sent in parts. */
const WHOLE_UPLOAD_LIMIT = 2 * 1024 * 1024;

/** Stores a file in a world through the tools: at once when `asset_upload` takes its size, and
 * through an upload session when it does not.
 * @param page - A page of the server, signed in as the GM.
 * @param worldName - The world's name.
 * @param file - The file.
 * @param file.name - The file's name.
 * @param file.mimeType - What kind of file it is.
 * @param file.buffer - Its bytes.
 * @returns What the server knows of the stored file.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * const asset = await uploadFile(page, "World", { name: "a.wav", mimeType: "audio/wav", buffer: Buffer.alloc(44) });
 * ```
 */
export async function uploadFile(
  page: Page,
  worldName: string,
  file: {
    /** The file's name. */
    name: string;
    /** What kind of file it is. */
    mimeType: string;
    /** Its bytes. */
    buffer: Buffer;
  },
): Promise<Asset> {
  const agent = await agentFor(page, worldName);
  const { name, mimeType, buffer } = file;
  if (buffer.length <= WHOLE_UPLOAD_LIMIT) {
    const input = { name, content_type: mimeType, base64: buffer.toString("base64") };
    return (await agent.call("asset_upload", input)).data as unknown as Asset;
  }
  const started = await agent.call("asset_upload_start", { name, content_type: mimeType, byte_size: buffer.length });
  const session = started.data as unknown as {
    /** The id to finish the upload with. */
    upload_id: string;
    /** The most bytes a part may have. */
    chunk_size: number;
    /** Where the parts go, with `{offset}` for the position of a part's first byte. */
    chunk_address: string;
  };
  for (let offset = 0; offset < buffer.length; offset += session.chunk_size) {
    const sent = await page.request.put(session.chunk_address.replace("{offset}", String(offset)), {
      headers: { "content-type": "application/octet-stream" },
      data: buffer.subarray(offset, offset + session.chunk_size),
    });
    expect(sent.ok(), await sent.text()).toBe(true);
  }
  return (await agent.call("asset_upload_finish", { id: session.upload_id })).data as unknown as Asset;
}

/** How long `openPanel` waits for an open panel's slot to appear before treating the panel as a
 * background tab. Covers the layout settling after a panel opens, not a product wait. */
const OPEN_PANEL_SETTLE_MS = 1_500;

/** Idempotently shows a launcher panel by its contribution id: opens the launcher, then clicks the
 * panel's item only when the panel's slot is not visible on screen. A panel that is minimized,
 * closed, or docked as a background tab is not visible, and the launcher item brings it to the
 * front. A panel already visible is left alone: clicking its launcher item would minimize it
 * (`LauncherMenu`'s `activate` calls `ctx.panels.toggle`). Shared by every spec that reaches a
 * launcher panel (in place of each file's own duplicated copy — see `combat-settings.spec.ts`'s
 * `activateTool` for the same check-before-click idiom applied to a tool-rail button).
 * @param page - The page to drive.
 * @param contributionId - The panel contribution's id (e.g. `"notes:panel"`).
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await openPanel(page, "notes:panel");
 * ```
 */
export async function openPanel(page: Page, contributionId: string): Promise<void> {
  await page.getByTestId("launcher-trigger").click();
  const item = page.getByTestId(`launcher-item-${contributionId}`);
  const slot = page.locator(`[data-panel="${contributionId}"]`);
  // The item's aria-checked reads the layout, which a just-opened panel updates before its slot
  // is on screen. An open panel is given the layout's settling time to appear; one that stays
  // hidden is a background tab, which the item brings forward. Clicking the item of an open panel
  // that is about to appear would minimize it.
  const open = (await item.getAttribute("aria-checked")) === "true";
  const visible = open
    ? await slot.waitFor({ state: "visible", timeout: OPEN_PANEL_SETTLE_MS }).then(
        () => true,
        () => false,
      )
    : false;
  if (!visible) {
    await item.click();
  } else {
    // Already visible: dismiss the menu we just opened via Escape rather than re-clicking the
    // trigger — the full-viewport `sc-launcher-backdrop` (`onpointerdown` dismissal) sits above
    // the trigger while the menu is open and intercepts a second trigger click, hanging the
    // action on actionability retries forever. The open menu's `MenuKeyboard` registration with
    // `escapeCoordinator` closes it on Escape wherever focus sits.
    await page.keyboard.press("Escape");
  }
}

/** Opens one settings category in an open settings panel. A wide panel lists its categories beside the
 * settings and a narrow one (under 640 px) lists them in the section button's popover; either way the
 * category button is clicked.
 * @param page - The page to drive.
 * @param contributionId - The settings panel's contribution id (e.g. `"game-settings:panel"`), already open.
 * @param category - The category id (the `data-category` value, e.g. `"chat"`).
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await openSettingsCategory(page, "game-settings:panel", "chat");
 * ```
 */
export async function openSettingsCategory(page: Page, contributionId: string, category: string): Promise<void> {
  const slot = page.locator(`[data-panel="${contributionId}"]`);
  const button = slot.getByTestId("settings-section-button");
  const target = slot.getByTestId("settings-section-list").or(button);
  await target.waitFor({ state: "visible" });
  if (await button.isVisible()) {
    await button.click();
    await page.getByTestId("settings-section-popover").locator(`[data-category='${category}']`).click();
  } else {
    await slot.locator(`[data-category='${category}']`).click();
  }
}

/** Budget for a spec that drives TWO browser contexts (a GM plus an invited player) through a
 * full end-to-end scenario: world creation, account, invite, join, then the behaviour under test.
 * Sized for the slowest supported CI runner, which executes this suite at roughly four times a
 * developer machine's wall-clock — a scenario finishing in ~50s locally lands near three minutes
 * there, so a budget cut close to the local figure fails on hardware rather than on behaviour.
 *
 * INVARIANT: every dual-session spec reads this constant. Spelling the number inline splits it
 * across sites, and the split only shows up on the slowest machine that runs the suite, which is
 * never the one the number was chosen on.
 */
export const DUAL_SESSION_TIMEOUT_MS = 360_000;

/** Budget for the account-creation confirmation, sized for the contended full-suite run rather
 * than the config's `expect.timeout`: creating an account hashes the password (Argon2), and under
 * the full suite every worker mints accounts at once, so this one step contends
 * worker-count-wide — the config's own timeout comment sizes that envelope at up to ~53s per
 * test. It is a SETUP step, not an assertion about product behaviour, so covering that envelope
 * costs no coverage, while the global `expect.timeout` stays sized for genuine behavioural
 * failures.
 */
const ACCOUNT_CREATED_TIMEOUT_MS = 60_000;

/** Fills the settings panel's account form and waits for its confirmation notice.
 *
 * INVARIANT: every account-creating step in the suite routes through here, so
 * `ACCOUNT_CREATED_TIMEOUT_MS` has ONE definition. Spelling the sequence inline again splits the
 * budget across sites, which is how a contended run fails at some of them and not others.
 *
 * The caller opens the settings panel first; specs differ in when they do that.
 * @param page - The page showing the account form.
 * @param username - The account name to create.
 * @param password - The new account's password.
 * @param opts - Creation options.
 * @param opts.admin - Whether to tick "Administrator".
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await createAccount(page, "player-0-abc", "pw-player-e2e");
 * ```
 */
export async function createAccount(
  page: Page,
  username: string,
  password: string,
  opts: {
    /** Whether to tick "Administrator" on the creation form. */
    admin?: boolean;
  } = {},
): Promise<void> {
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  if (opts.admin === true) await page.getByLabel("Administrator", { exact: true }).check();
  await page.getByRole("button", { name: "Create account" }).click();
  // The result shows in the form and again, visually hidden, in the live region; the form line is the one a user sees.
  await expect(page.getByText(`Created account ${username}.`).and(page.locator(":not([aria-live])"))).toBeVisible({
    timeout: ACCOUNT_CREATED_TIMEOUT_MS,
  });
}

/**
 * Finds the main button of that name inside `scope`, leaving out the empty-state shortcut that
 * repeats its label, so the locator matches the one button a form or header carries.
 * @param scope - The page or panel holding the button.
 * @param name - The button's accessible name.
 * @returns A locator for the button.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await mainButton(page, "Create invite").click();
 * ```
 */
export function mainButton(scope: Page | Locator, name: string): Locator {
  return scope.getByRole("button", { name }).and(scope.locator(":not(.sc-empty-state-action)"));
}

/**
 * Closes a floating sheet through its group's Close button, as a user does to reach the panel the
 * sheet opened over.
 * @param sheet - The sheet's dialog.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await closeSheet(page.getByRole("dialog", { name: "Sheet" }));
 * ```
 */
export async function closeSheet(sheet: Locator): Promise<void> {
  await sheet
    .locator("xpath=ancestor::*[contains(@class,'dv-groupview')][1]")
    .locator(".sc-group-actions")
    .getByRole("button", { name: "Close" })
    .click();
  await expect(sheet).toHaveCount(0);
}

/** One Playwright worker's dedicated server-admin account. */
export interface WorkerAccount {
  /** The account's username. */
  username: string;
  /** The account's password. */
  password: string;
}

/** Forgets the per-world and per-module slices of `account`'s stored UI state, through the account's own session.
 *
 * INVARIANT: the server caps one account's whole stored UI state (`MAX_UI_STATE_BYTES`), and every
 * world a test creates adds a `worlds.<id>` slice (its panel layout) to the creating account. A
 * worker account that outlives its tests therefore fills the cap after enough worlds, and from then
 * on every UI-state save is refused, so a test waiting on a save times out. Clearing the slices after
 * each test keeps the stored size independent of how many tests a worker runs.
 * A module's slice (the asset browser's grid or list view) applies in every world of the account, so
 * one a test leaves behind changes what the next test sees.
 * @param request - The API request context to sign in through (its own cookie jar).
 * @param account - The account whose slices are cleared.
 * @example
 * ```
 * declare const request: import("@playwright/test").APIRequestContext;
 * await clearStoredUiState(request, { username: "e2e-worker-0", password: "pw-e2e-worker" });
 * ```
 */
async function clearStoredUiState(request: APIRequestContext, account: WorkerAccount): Promise<void> {
  const signIn = await request.post("api/login", { data: { username: account.username, password: account.password } });
  expect(signIn.ok()).toBe(true);
  const stored = (await (await request.get("api/me/ui-state")).json()) as { /** The stored per-world slices, keyed by world id. */ worlds?: Record<string, unknown>; /** The stored per-module slices, keyed by module id. */ modules?: Record<string, unknown> };
  const cleared = (slices: Record<string, unknown> = {}) => Object.fromEntries(Object.keys(slices).map((id) => [id, null]));
  const patch = { worlds: cleared(stored.worlds), modules: cleared(stored.modules) };
  if (Object.keys(patch.worlds).length + Object.keys(patch.modules).length === 0) return;
  expect((await request.put("api/me/ui-state", { data: patch })).ok()).toBe(true);
}

/** Custom `test`, extended with an `account` fixture backed by a worker-scoped account: a fresh server-admin account
 * created once per Playwright worker (not once per test, and never the shared seeded `ops`
 * account) so parallel workers stop contending on `ops`'s own `ui_state.global.lastWorld` — the
 * deeper hygiene fix behind flaky reload assertions under a full parallel run. Admin (not a plain
 * user), since some specs need admin-gated actions (creating a further throwaway account, as
 * `hex-movement.spec.ts` already does). Created via the real UI (log in as the seeded `ops`,
 * create a throwaway world to reach the Settings panel — Settings is unreachable pre-world — then
 * use the real admin-gated account-creation form), matching this suite's existing convention of
 * never bypassing the UI even for setup.
 */
export const test = base.extend<
  {
    /** The auto performance-budget pin's marker type — the fixture yields no value. */
    performanceBudgetPin: void;
    /** The worker's account, handed to each test that asks for it; its stored world and module slices are
     * cleared when the test ends (see `clearStoredUiState`).
     * @example
     * ```
     * declare const account: { username: string; password: string };
     * account.username;
     * ```
     */
    account: WorkerAccount;
  },
  {
    /** The worker-scoped account the per-test `account` fixture hands out — see the class doc above.
     * @example
     * ```
     * declare const workerAccount: { username: string; password: string };
     * workerAccount.username;
     * ```
     */
    workerAccount: WorkerAccount;
  }
>({
  /** Auto fixture: seeds the per-device performance mirror with the full-fidelity budget on
   * every test's default context BEFORE any page script runs (see
   * `PERFORMANCE_MIRROR_SEED`'s doc for why the runner's hardware must not decide this).
   * Contexts a spec creates itself go through `newE2EContext`, the same pin.
   * @param root0 The fixtures this setup function depends on.
   * @param root0.context The test's default browser context (covers every page it hosts).
   * @param use Playwright's fixture-provider callback.
   * @example
   * ```
   * declare const performanceBudgetPin: [
   *   (fx: { context: import("@playwright/test").BrowserContext }, use: (v: unknown) => Promise<void>) => Promise<void>,
   *   { auto: true },
   * ];
   * ```
   */
  performanceBudgetPin: [
    async ({ context }, use) => {
      await seedPerformanceMirror(context);
      await use();
    },
    { auto: true },
  ],
  /** Hands the worker's account to a test, then clears the world and module slices the test left in its stored UI state.
   * @param root0 The fixtures this setup function depends on.
   * @param root0.workerAccount The worker-scoped account.
   * @param root0.playwright The Playwright instance, used to open the request context that clears the slices.
   * @param root0.baseURL The project's base URL.
   * @param root0.launchOptions The project's browser launch options, which carry its host alias.
   * @param root0.ignoreHTTPSErrors Whether the project accepts the self-signed certificate.
   * @param use Playwright's fixture-provider callback; invoked once with the account.
   * @example
   * ```
   * declare const account: (
   *   fx: {
   *     workerAccount: { username: string; password: string };
   *     playwright: typeof import("@playwright/test");
   *     baseURL: string | undefined;
   *     launchOptions: { args?: string[] };
   *     ignoreHTTPSErrors: boolean | undefined;
   *   },
   *   use: (v: unknown) => Promise<void>,
   * ) => Promise<void>;
   * ```
   */
  account: async ({ workerAccount, playwright, baseURL, launchOptions, ignoreHTTPSErrors }, use) => {
    await use(workerAccount);
    // The test's own `request` fixture resolves names in Node, which does not see the browser's
    // host-resolver alias, so the clear dials the aliased host's address; it keeps the project's
    // certificate policy.
    const request = await playwright.request.newContext({
      baseURL: baseURL === undefined ? undefined : resolveAliasedUrl(baseURL, launchOptions.args ?? []),
      ignoreHTTPSErrors,
    });
    try {
      await clearStoredUiState(request, workerAccount);
    } finally {
      await request.dispose();
    }
  },
  /** The worker-scoped fixture value: a `[setup, options]` tuple per Playwright's
   * fixture-registration shape, `options` selecting `scope: "worker"` (see the class doc above).
   * The setup function itself mints the worker's admin account (see the class doc above) and
   * hands it to `use`.
   * @param root0 The fixtures this setup function depends on.
   * @param root0.browser The Playwright-managed browser instance, used to open a throwaway
   * context/page for the one-time account-creation flow (closed before `use` resolves).
   * @param use Playwright's fixture-provider callback; invoked once with the minted account.
   * @param workerInfo Identifies this worker (`parallelIndex`), used to make the minted
   * account's username unique per worker.
   * @returns Nothing; resolves once `use`'s callback (every test in this worker, run in
   * sequence) has completed.
   * @example
   * ```
   * declare const account: [
   *   (fx: { browser: import("@playwright/test").Browser }, use: (v: unknown) => Promise<void>, info: { parallelIndex: number }) => Promise<void>,
   *   { scope: "worker" },
   * ];
   * ```
   */
  workerAccount: [
    async ({ browser }, use, workerInfo) => {
      const suffix = `${workerInfo.parallelIndex}-${Date.now().toString(36)}`;
      const username = `e2e-worker-${suffix}`;
      const password = "pw-e2e-worker";
      const context = await newE2EContext(browser);
      const page = await context.newPage();
      await login(page, "ops", "pw-boot-admin-1");
      await page.getByLabel("Name", { exact: true }).fill(`Worker Setup ${suffix}`);
      await page.getByRole("button", { name: "Create world" }).click();
      await page.getByTestId("launcher-trigger").click();
      await page.getByTestId("launcher-item-settings:panel").click();
      await createAccount(page, username, password, { admin: true });
      await context.close();
      await use({ username, password });
    },
    { scope: "worker" },
  ],
});

export { expect };
