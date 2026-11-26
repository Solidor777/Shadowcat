import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, expect } from "@playwright/test";
import type { BrowserContext, Page, PlaywrightTestArgs, PlaywrightTestOptions, TestType } from "@playwright/test";
import { newE2EContext } from "../../e2e/fixtures";
import { E2E_OUTPUT_DIR, FIRST_RUN_OMIT_ENV, startServer } from "../server-process";
import type { RunningServer } from "../server-process";
import { walkProfile as buildWalkProfile } from "./profiles";
import type { WalkProfile, WalkProfileId } from "./profiles";
import { LAYOUT_SHIFT_GLOBAL, UX_AUDIT_MEDIA_ROOT, resolveWalkLabel } from "./records";
import { WalkSession } from "./session";

/** The repository root: the server's working directory and where its binary is found. */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");

/** Which server a walk runs against: an empty one with the first-use tour offers on, a seeded one
 * with the tour offers off, or a seeded one with the offers on. */
export type WalkServerKind = "empty-with-tours" | "seeded" | "seeded-with-tours";

/** The options of `openWalk`. */
export interface OpenWalkOptions {
  /** The media root the session writes under; the repository's walk media folder when omitted. */
  mediaRoot?: string;
}

/** One walk session the fixture opened, with what its teardown closes. */
interface OpenedWalk {
  /** The session. */
  session: WalkSession;
  /** The browser context whose video the session recorded. */
  context: BrowserContext;
  /** The page the session drives. */
  page: Page;
}

/** The fixtures the walk specs receive. */
interface WalkFixtures {
  /** Which server `walkServer` starts. */
  walkServerKind: WalkServerKind;
  /** The server started for this test. */
  walkServer: RunningServer;
  /** The device profile of the project the test runs in. */
  profile: WalkProfile;
  /** Opens a session for one role: a fresh context, page and recorded video. */
  openWalk: (role: string, options?: OpenWalkOptions) => Promise<WalkSession>;
}

/** A `layout-shift` performance entry, which the DOM typings do not declare. */
interface LayoutShiftEntry extends PerformanceEntry {
  /** The shift's score. */
  value: number;
  /** Whether a user input happened just before the shift. */
  hadRecentInput: boolean;
}

/**
 * The environment keys the server leaves out for a kind.
 * @param kind The server kind.
 * @returns The keys to omit; empty for the seeded kind.
 * @example
 * ```ts
 * omitEnvFor("seeded"); // []
 * ```
 */
function omitEnvFor(kind: WalkServerKind): readonly string[] {
  switch (kind) {
    case "empty-with-tours":
      return FIRST_RUN_OMIT_ENV;
    case "seeded-with-tours":
      return ["SHADOWCAT_ONBOARDING_ENABLED"];
    case "seeded":
      return [];
  }
}

/**
 * Installs the layout-shift observer: it keeps `{ supported, sum }` on the page global the session
 * reads and resets.
 * @param context The context whose pages get the observer.
 * @example
 * ```ts
 * declare const context: import("@playwright/test").BrowserContext;
 * await installLayoutShiftObserver(context);
 * ```
 */
async function installLayoutShiftObserver(context: BrowserContext): Promise<void> {
  await context.addInitScript((name: string) => {
    const slot = { supported: false, sum: 0 };
    (window as unknown as Record<string, unknown>)[name] = slot;
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as LayoutShiftEntry;
          if (!shift.hadRecentInput) slot.sum += shift.value;
        }
      });
      observer.observe({ type: "layout-shift", buffered: true });
      slot.supported = true;
    } catch {
      // The engine reports no layout-shift entries; `supported` stays false.
    }
  }, LAYOUT_SHIFT_GLOBAL);
}

/** The walk suite's `test`: a server per test, the project's device profile, and `openWalk`. */
export const test: TestType<
  PlaywrightTestArgs & PlaywrightTestOptions & WalkFixtures,
  Record<string, never>
> = base.extend<WalkFixtures>({
  /** The server kind; a spec overrides it with `test.use`. */
  walkServerKind: ["seeded", { option: true }],
  /**
   * Builds the project's profile and checks its engine is the one the project runs.
   * @param fixtures The fixtures this one reads.
   * @param fixtures.browserName The engine the project runs.
   * @param use Playwright's fixture-provider callback.
   * @param testInfo The running test.
   * @example
   * ```ts
   * declare const profile: [(fx: { browserName: string }, use: (v: unknown) => Promise<void>, info: import("@playwright/test").TestInfo) => Promise<void>];
   * ```
   */
  profile: async ({ browserName }, use, testInfo) => {
    const built = buildWalkProfile(testInfo.project.metadata.profileId as WalkProfileId, process.env);
    if (built.browserName !== browserName) {
      throw new Error(`profile ${built.id} needs ${built.browserName}, the project runs ${browserName}`);
    }
    await use(built);
  },
  /**
   * Starts the server of the test's kind on its own data folder and stops it afterwards.
   * @param fixtures The fixtures this one reads.
   * @param fixtures.walkServerKind The server kind.
   * @param fixtures.profile The device profile.
   * @param use Playwright's fixture-provider callback.
   * @param testInfo The running test.
   * @example
   * ```ts
   * declare const walkServer: [(fx: { walkServerKind: string }, use: (v: unknown) => Promise<void>, info: import("@playwright/test").TestInfo) => Promise<void>];
   * ```
   */
  walkServer: async ({ walkServerKind, profile }, use, testInfo) => {
    const flowId = path.basename(testInfo.file, ".spec.ts");
    const dataDir = path.join(E2E_OUTPUT_DIR, "ux-walk", "server-data", `${flowId}-${profile.id}`);
    await mkdir(dataDir, { recursive: true });
    const server = await startServer({
      repoRoot: REPO_ROOT,
      dataDir,
      profile: "release",
      omitEnv: omitEnvFor(walkServerKind),
    });
    try {
      await use(server);
    } finally {
      await server.stop();
    }
  },
  /**
   * Provides `openWalk` and, at teardown, closes every context, saves its video and writes each `run.json`.
   * @param fixtures The fixtures this one reads.
   * @param fixtures.browser The Playwright browser.
   * @param fixtures.walkServer The running server.
   * @param fixtures.profile The device profile.
   * @param use Playwright's fixture-provider callback.
   * @param testInfo The running test.
   * @example
   * ```ts
   * declare const openWalk: [(fx: { profile: unknown }, use: (v: unknown) => Promise<void>, info: import("@playwright/test").TestInfo) => Promise<void>];
   * ```
   */
  openWalk: async ({ browser, walkServer, profile }, use, testInfo) => {
    const opened: OpenedWalk[] = [];
    await use(async (role, options = {}) => {
      const videoDir = path.join(testInfo.outputDir, `video-${role}`);
      const context = await newE2EContext(browser, {
        baseURL: walkServer.url,
        viewport: profile.viewport,
        deviceScaleFactor: profile.deviceScaleFactor,
        isMobile: profile.isMobile,
        hasTouch: profile.hasTouch,
        userAgent: profile.userAgent,
        recordVideo: { dir: videoDir, size: profile.viewport },
      });
      const videoStartMs = Date.now();
      await installLayoutShiftObserver(context);
      const page = await context.newPage();
      const session = new WalkSession({
        page,
        profile,
        flowId: path.basename(testInfo.file, ".spec.ts"),
        role,
        label: resolveWalkLabel(process.env),
        mediaRoot: options.mediaRoot ?? UX_AUDIT_MEDIA_ROOT,
        videoStartMs,
      });
      await session.start();
      opened.push({ session, context, page });
      return session;
    });
    for (const { session, context, page } of opened) {
      const last = session.lastOutcome;
      const outcome =
        testInfo.status === "passed" ? "complete" : last === "blocked" || last === "no-feedback" ? "blocked" : "error";
      const video = page.video();
      await context.close();
      if (video !== null) await video.saveAs(path.join(session.dir, "video.webm"));
      await session.finish(outcome, video === null ? null : "video.webm");
    }
  },
});

export { expect };
