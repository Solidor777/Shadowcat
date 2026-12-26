/** The UX walk suite is optional and is never a gate: it is absent from the gate manifest and the
 * CI workflow. It walks user flows at each device profile and captures screenshots and video. The
 * config has no `webServer`. */
import { defineConfig } from "@playwright/test";
import type { PlaywrightTestConfig } from "@playwright/test";
import path from "node:path";
import { CHROMIUM_LAUNCH } from "../e2e-support/launch-args";
import { E2E_OUTPUT_DIR } from "../e2e-support/server-process";
import { REST_MATRIX, WALK_PROFILE_IDS, walkProfile } from "../e2e-support/ux-walk/profiles";
import type { WalkProfileId } from "../e2e-support/ux-walk/profiles";

/** One Playwright project definition. */
type Project = NonNullable<PlaywrightTestConfig["projects"]>[number];

/** Rest-state flow files, which only the profiles of `REST_MATRIX` run. */
const REST_FLOW = /flows[\\/]rest-[^\\/]*\.spec\.ts$/;

/**
 * Builds the project of one device profile: the project name is the profile id, and the profile id
 * travels in the project's metadata.
 * @param id The profile identifier.
 * @returns The project.
 * @example
 * ```ts
 * const project = walkProject("desktop-1920");
 * ```
 */
function walkProject(id: WalkProfileId): Project {
  const profile = walkProfile(id, process.env);
  return {
    name: id,
    metadata: { profileId: id },
    use: { browserName: profile.browserName, ...(profile.browserName === "chromium" ? CHROMIUM_LAUNCH : {}) },
    ...(REST_MATRIX.includes(id) ? {} : { testIgnore: [REST_FLOW] }),
  };
}

export default defineConfig({
  testDir: ".",
  testMatch: ["flows/**/*.spec.ts", "checks/**/*.spec.ts"],
  outputDir: path.join(E2E_OUTPUT_DIR, "ux-walk"),
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 900_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  projects: WALK_PROFILE_IDS.map(walkProject),
  // `actionTimeout` bounds the wait for a control that is not on the page, so a flow that no longer
  // matches the interface fails in seconds and not at the flow's own timeout.
  use: { trace: "retain-on-failure", actionTimeout: 30_000 },
});
