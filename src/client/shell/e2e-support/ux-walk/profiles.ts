import { devices } from "@playwright/test";

/** The identifier of one device profile a walk runs at; it is also the Playwright project name. */
export type WalkProfileId = "desktop-1920" | "desktop-1366" | "ipad-portrait" | "ipad-landscape" | "android-tablet";

/** A viewport size in CSS pixels. */
export interface WalkViewport {
  /** The width. */
  width: number;
  /** The height. */
  height: number;
}

/** One device profile of the walk suite: the browser, screen and input model a flow runs under. */
export interface WalkProfile {
  /** The profile's identifier. */
  id: WalkProfileId;
  /** The engine that drives the profile. */
  browserName: "chromium" | "webkit";
  /** The viewport in CSS pixels. */
  viewport: WalkViewport;
  /** Device pixels per CSS pixel. */
  deviceScaleFactor: number;
  /** Whether the browser emulates a mobile device. */
  isMobile: boolean;
  /** Whether the browser emulates a touch screen. */
  hasTouch: boolean;
  /** The emulated user agent, or `undefined` for the engine's own. */
  userAgent: string | undefined;
  /** The input model the walk uses on this profile. */
  input: "pointer" | "touch";
  /** The screen orientation. */
  orientation: "landscape" | "portrait";
  /** Whether the profile is an emulation of a device rather than a real desktop browser window. */
  emulated: boolean;
  /** Whether touch drags and long presses can be performed: they go through the Chromium DevTools
   * protocol, which a WebKit page does not offer. */
  touchGestures: boolean;
  /** The fraction of the viewport height an on-screen keyboard covers, 0 when there is none. */
  keyboardFraction: number;
}

/** Every profile id, in the order the suite runs them. */
export const WALK_PROFILE_IDS: readonly WalkProfileId[] = [
  "desktop-1920",
  "desktop-1366",
  "ipad-portrait",
  "ipad-landscape",
  "android-tablet",
];

/** The profiles the rest-state flows run at; every other profile skips them. */
export const REST_MATRIX: readonly WalkProfileId[] = ["desktop-1920", "ipad-landscape"];

/** The environment variable that picks the engine of the iPad profiles: `webkit` (the default) or `chromium`. */
export const IPAD_ENGINE_ENV = "UX_WALK_IPAD_ENGINE";

/**
 * Reads the engine of the iPad profiles from the environment.
 * @param env The environment to read `UX_WALK_IPAD_ENGINE` from.
 * @returns `"webkit"` when the variable is unset or empty, otherwise the engine it names.
 * @throws When the variable names anything but `webkit` or `chromium`.
 * @example
 * ```ts
 * resolveIpadEngine({ UX_WALK_IPAD_ENGINE: "chromium" }); // "chromium"
 * ```
 */
export function resolveIpadEngine(env: Record<string, string | undefined>): "webkit" | "chromium" {
  const value = env[IPAD_ENGINE_ENV];
  if (value === undefined || value === "" || value === "webkit") return "webkit";
  if (value === "chromium") return "chromium";
  throw new Error(`${IPAD_ENGINE_ENV} must be "webkit" or "chromium", got "${value}"`);
}

/**
 * Builds the profile `id` names.
 * @param id The profile identifier.
 * @param env The environment, read for the iPad engine.
 * @returns The profile.
 * @example
 * ```ts
 * walkProfile("desktop-1366", {}).viewport; // { width: 1366, height: 768 }
 * ```
 */
export function walkProfile(id: WalkProfileId, env: Record<string, string | undefined>): WalkProfile {
  switch (id) {
    case "desktop-1920":
      return desktop(id, 1920, 1080);
    case "desktop-1366":
      return desktop(id, 1366, 768);
    case "ipad-portrait":
      return tablet(id, devices["iPad Pro 11"], resolveIpadEngine(env), "portrait");
    case "ipad-landscape":
      return tablet(id, devices["iPad Pro 11 landscape"], resolveIpadEngine(env), "landscape");
    case "android-tablet":
      return tablet(id, devices["Galaxy Tab S9 landscape"], "chromium", "landscape");
  }
}

/**
 * Builds a desktop profile: pointer input, a real browser window, no on-screen keyboard.
 * @param id The profile identifier.
 * @param width The viewport width in CSS pixels.
 * @param height The viewport height in CSS pixels.
 * @returns The profile.
 * @example
 * ```ts
 * const profile = desktop("desktop-1920", 1920, 1080);
 * ```
 */
function desktop(id: WalkProfileId, width: number, height: number): WalkProfile {
  return {
    id,
    browserName: "chromium",
    viewport: { width, height },
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    userAgent: undefined,
    input: "pointer",
    orientation: "landscape",
    emulated: false,
    touchGestures: false,
    keyboardFraction: 0,
  };
}

/** The emulation fields a Playwright device descriptor carries that a profile reads. */
type DeviceDescriptor = (typeof devices)[string];

/**
 * Builds a tablet profile from a Playwright device descriptor: touch input, emulated, with the
 * on-screen keyboard share of its orientation.
 * @param id The profile identifier.
 * @param device The Playwright device descriptor.
 * @param browserName The engine that drives the profile.
 * @param orientation The screen orientation.
 * @returns The profile.
 * @example
 * ```ts
 * const profile = tablet("android-tablet", devices["Galaxy Tab S9 landscape"], "chromium", "landscape");
 * ```
 */
function tablet(
  id: WalkProfileId,
  device: DeviceDescriptor,
  browserName: "chromium" | "webkit",
  orientation: "landscape" | "portrait",
): WalkProfile {
  return {
    id,
    browserName,
    viewport: { width: device.viewport.width, height: device.viewport.height },
    deviceScaleFactor: device.deviceScaleFactor,
    isMobile: device.isMobile,
    hasTouch: device.hasTouch,
    userAgent: device.userAgent,
    input: "touch",
    orientation,
    emulated: true,
    touchGestures: device.hasTouch && browserName === "chromium",
    keyboardFraction: orientation === "portrait" ? 0.3 : 0.42,
  };
}
