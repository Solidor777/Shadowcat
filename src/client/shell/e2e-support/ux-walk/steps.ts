import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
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
 * Logs in through the login form: open the app, type both fields, tap "Log in".
 * @param session The walk session.
 * @param credentials The account to log in as.
 * @example
 * ```ts
 * declare const session: import("./session").WalkSession;
 * await loginSteps(session, { username: "ops", password: "pw-boot" });
 * ```
 */
export async function loginSteps(session: WalkSession, credentials: Credentials): Promise<void> {
  const page = session.page;
  const username = page.getByLabel("Username");
  const password = page.getByLabel("Password");
  await session.step("open-app", async () => { await page.goto("/"); }, username);
  await session.step("type-username", (io) => io.typeInto(username, credentials.username), async () => {
    await expect(username).toHaveValue(credentials.username);
  });
  await session.step("type-password", (io) => io.typeInto(password, credentials.password), async () => {
    await expect(password).toHaveValue(credentials.password);
  });
  await session.step(
    "log-in",
    (io) => io.tap(page.getByRole("button", { name: "Log in" })),
    page.getByLabel("New world name").or(stageHost(page)).first(),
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
 * await enterWorldSteps(session, { username: "ops", password: "pw-boot" }, "Mock World");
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
  const page = session.page;
  const item = page.getByTestId(`launcher-item-${contributionId}`);
  await session.step("open-launcher", (io) => io.tap(page.getByTestId("launcher-trigger")), item);
  await session.step(stepName, (io) => io.tap(item), panel, { dependsOn: ["open-launcher"] });
}
