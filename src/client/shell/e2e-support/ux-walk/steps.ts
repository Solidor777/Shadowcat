import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import type { WalkInput } from "./input";
import type { WalkSession } from "./session";

/** An account a walk logs in with. */
export interface Credentials {
  /** The account name. */
  username: string;
  /** The account password. */
  password: string;
}

/** How long the stage may take to become ready, in milliseconds. */
export const STAGE_READY_TIMEOUT_MS = 30_000;

/**
 * The stage's host element.
 * @param page The page.
 * @returns The locator of the stage host.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const host = stageHost(page);
 * ```
 */
export function stageHost(page: Page): Locator {
  return page.locator(".stage-host");
}

/**
 * Logs in through the login form: open the app, type both fields, tap "Sign in".
 * @param session The walk session.
 * @param credentials The account to log in as.
 * @example
 * ```ts
 * declare const session: import("./session").WalkSession;
 * await loginSteps(session, { username: "ops", password: "pw-boot-admin-1" });
 * ```
 */
export async function loginSteps(session: WalkSession, credentials: Credentials): Promise<void> {
  const page = session.page;
  const username = page.getByLabel("Username");
  const password = page.getByLabel("Password", { exact: true });
  await session.step("open-app", async () => { await page.goto("/"); }, username);
  await session.step("type-username", (io) => io.typeInto(username, credentials.username), async () => {
    await expect(username).toHaveValue(credentials.username);
  });
  await session.step("type-password", (io) => io.typeInto(password, credentials.password), async () => {
    await expect(password).toHaveValue(credentials.password);
  });
  await session.step(
    "log-in",
    (io) => io.tap(page.getByRole("button", { name: "Sign in" })),
    page.getByLabel("Name", { exact: true }).or(stageHost(page)).first(),
  );
}

/**
 * Logs in and enters a world from the world list; the tap is skipped, with a note, when the stage
 * is already shown.
 * @param session The walk session.
 * @param credentials The account to log in as.
 * @param worldName The world's name.
 * @example
 * ```ts
 * declare const session: import("./session").WalkSession;
 * await enterWorldSteps(session, { username: "ops", password: "pw-boot-admin-1" }, "Mock World");
 * ```
 */
export async function enterWorldSteps(session: WalkSession, credentials: Credentials, worldName: string): Promise<void> {
  await loginSteps(session, credentials);
  const page = session.page;
  const entry = page.getByRole("button", { name: worldName });
  await session.step(
    "enter-world",
    async (io) => {
      if (await stageHost(page).isVisible()) {
        session.note("the stage was already shown; the world entry was not tapped");
        return;
      }
      await io.tap(entry);
    },
    async () => {
      await expect(stageHost(page)).toHaveAttribute("data-render-ready", "true", { timeout: STAGE_READY_TIMEOUT_MS });
    },
  );
}

/**
 * Opens a panel from the launcher: tap the launcher, then its item. Both steps are skipped, with a
 * note, when the panel is already open.
 * @param session The walk session.
 * @param contributionId The panel contribution's id, such as `notes:panel`.
 * @param stepName The name of the step that taps the launcher item.
 * @param panel The panel's root, visible once it is open.
 * @example
 * ```ts
 * declare const session: import("./session").WalkSession;
 * declare const panel: import("@playwright/test").Locator;
 * await openPanelSteps(session, "notes:panel", "open-notes", panel);
 * ```
 */
export async function openPanelSteps(
  session: WalkSession,
  contributionId: string,
  stepName: string,
  panel: Locator,
): Promise<void> {
  if (await panel.isVisible()) {
    session.note(`the ${contributionId} panel was already open; the launcher was not used`);
    return;
  }
  await chooseFromLauncher(session, contributionId, "open-launcher", stepName, panel);
}

/**
 * Brings a panel that an earlier step opened back to the front. Docked panels share tab groups, so
 * a panel opened earlier can sit behind a later one; the launcher item brings a background tab
 * forward the way a user would. Both steps are skipped, without a note, when the panel is already
 * visible, because choosing the item of a visible panel minimizes it.
 * @param session The walk session.
 * @param contributionId The panel contribution's id, such as `scene-browser:panel`.
 * @param stepName The name of the step that taps the launcher item; its launcher step is named
 * `<stepName>-launcher`.
 * @param panel The panel's root, visible once it is in front.
 * @returns The names of the steps that ran, for a later step's `dependsOn`: empty when the panel
 * was already in front.
 * @example
 * ```ts
 * declare const session: import("./session").WalkSession;
 * declare const panel: import("@playwright/test").Locator;
 * const deps = await showPanelSteps(session, "notes:panel", "show-notes", panel);
 * ```
 */
export async function showPanelSteps(
  session: WalkSession,
  contributionId: string,
  stepName: string,
  panel: Locator,
): Promise<string[]> {
  if (await panel.isVisible()) return [];
  await chooseFromLauncher(session, contributionId, `${stepName}-launcher`, stepName, panel);
  return [stepName];
}

/**
 * Opens the launcher and taps a panel's item: a closed panel opens and a background tab comes forward.
 * @param session The walk session.
 * @param contributionId The panel contribution's id.
 * @param launcherStep The name of the step that taps the launcher button.
 * @param itemStep The name of the step that taps the launcher item.
 * @param panel The panel's root, visible once it is in front.
 * @example
 * ```ts
 * declare const session: import("./session").WalkSession;
 * declare const panel: import("@playwright/test").Locator;
 * await chooseFromLauncher(session, "notes:panel", "open-launcher", "open-notes", panel);
 * ```
 */
async function chooseFromLauncher(
  session: WalkSession,
  contributionId: string,
  launcherStep: string,
  itemStep: string,
  panel: Locator,
): Promise<void> {
  const page = session.page;
  const item = page.getByTestId(`launcher-item-${contributionId}`);
  const dismiss = page.locator(".sc-notify-dismiss");
  await session.step(
    launcherStep,
    async (io) => {
      // A notice from an earlier action sits where the open launcher's items are; a user closes it first.
      while (await dismiss.first().isVisible()) {
        session.note("a notice stood on screen; it was dismissed before the launcher was opened");
        await io.tap(dismiss.first());
        await expect(dismiss).toHaveCount(0);
      }
      await io.tap(page.getByTestId("launcher-trigger"));
    },
    item,
  );
  await session.step(itemStep, (io) => io.tap(item), panel, { dependsOn: [launcherStep] });
}

/**
 * Opens one page of an open settings window, as a user does: a wide window lists its pages beside
 * the settings, and a narrow one lists them behind its section button, which takes a tap of its own.
 * @param session The walk session.
 * @param panel The settings panel's root.
 * @param pageId The page's `data-category` value, such as `backups`.
 * @param title The page's heading, which shows once the page is open.
 * @param stepName The name of the step that taps the page; the narrow window's first step is named
 * `<stepName>-list`.
 * @param after The steps that brought the window up; the page's steps are skipped when one of them
 * did not happen.
 * @returns `after` and the names of the steps that ran, for a later step's `dependsOn`.
 * @example
 * ```ts
 * declare const session: import("./session").WalkSession;
 * declare const panel: import("@playwright/test").Locator;
 * const deps = await openSettingsPageSteps(session, panel, "backups", "Backups", "open-backups", []);
 * ```
 */
export async function openSettingsPageSteps(
  session: WalkSession,
  panel: Locator,
  pageId: string,
  title: string,
  stepName: string,
  after: string[],
): Promise<string[]> {
  const page = session.page;
  const sectionButton = panel.getByTestId("settings-section-button");
  const narrow = await sectionButton.isVisible();
  const list = narrow ? page.getByTestId("settings-section-popover") : panel;
  const category = list.locator(`[data-category="${pageId}"]`);
  const listStep = `${stepName}-list`;
  if (narrow) await session.step(listStep, (io) => io.tap(sectionButton), category, { dependsOn: after });
  const before = narrow ? [...after, listStep] : after;
  await session.step(
    stepName,
    (io) => io.tap(category),
    async () => {
      await expect(panel.locator(".sc-settings-page-title")).toHaveText(title);
    },
    { dependsOn: before },
  );
  return [...before, stepName];
}

/**
 * Taps a list row's actions button, then the named item of the menu it opens, as a user picks a
 * row action.
 * @param io The step's input.
 * @param row The list row that holds the actions button.
 * @param actionsLabel The accessible name of the row's actions button.
 * @param item The name of the menu item.
 * @returns Resolves when the item is tapped.
 * @example
 * ```ts
 * declare const io: import("./input").WalkInput;
 * declare const row: import("@playwright/test").Locator;
 * await tapRowAction(io, row, "Scene actions", "View");
 * ```
 */
export async function tapRowAction(io: WalkInput, row: Locator, actionsLabel: string, item: string): Promise<void> {
  await io.tap(row.getByRole("button", { name: actionsLabel, exact: true }));
  await io.tap(row.page().getByRole("menuitem", { name: item, exact: true }));
}
