/** Chromium launch flags shared by the Chromium projects (Firefox and WebKit projects never
 * receive them). `--use-gl=angle` selects the platform's real GL backend instead of the CPU
 * rasterizer, and ANGLE falls back to SwiftShader by itself where no device exists, so the flag is safe on a GPU-less runner rather than something to gate per
 * environment. `--autoplay-policy=no-user-gesture-required`: the audio engine's `AudioContext`
 * is constructed before any click, and Chromium's default gesture requirement would otherwise
 * keep it suspended for the rest of the test no matter what gets clicked afterward. */
export const BASE_LAUNCH_ARGS: readonly string[] = ["--use-gl=angle", "--autoplay-policy=no-user-gesture-required"];

/** The launch options of a Chromium project. */
export interface ChromiumLaunchOptions {
  /** The command-line switches. */
  args: string[];
}

/** The `use` fragment of a Chromium project. */
export interface ChromiumLaunch {
  /** The browser launch options. */
  launchOptions: ChromiumLaunchOptions;
}

/** The `use` fragment that gives a Chromium project `BASE_LAUNCH_ARGS`. It is applied per project,
 * never in the top-level `use`: Firefox and WebKit receive the same `args` array as command-line
 * switches, and WebKit exits on an unknown one (`Unknown option --use-gl=angle`). */
export const CHROMIUM_LAUNCH: ChromiumLaunch = { launchOptions: { args: [...BASE_LAUNCH_ARGS] } };
