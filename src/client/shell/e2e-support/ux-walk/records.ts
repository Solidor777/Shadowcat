import path from "node:path";
import { fileURLToPath } from "node:url";
import type { KeyboardEstimate } from "./geometry";

/** The environment variable that names the folder a run's media is written under. */
export const WALK_LABEL_ENV = "UX_WALK_LABEL";

/** The page global the layout-shift observer writes to: `{ supported: boolean; sum: number }`, where
 * `sum` adds the `value` of every layout-shift entry without recent input. */
export const LAYOUT_SHIFT_GLOBAL = "__uxWalkLayoutShift";

/** The folder every walk's media is written under: the repository's `docs` media folder for walk captures. */
export const UX_AUDIT_MEDIA_ROOT: string = path.join(
  fileURLToPath(new URL("../../../../../", import.meta.url)),
  "docs",
  "ux-audit",
  "media",
);

/** The kind of input a step used. */
export type InputKind = "tap" | "double-tap" | "context-press" | "drag" | "type" | "key" | "choose" | "upload" | "scroll" | "none";

/** How a step ended. */
export type StepOutcome = "ok" | "skipped" | "blocked" | "no-feedback";

/** The evidence one step leaves. */
export interface StepRecord {
  /** The step's 1-based position in its session. */
  index: number;
  /** The step's name, as it appears in the screenshot file name. */
  name: string;
  /** The step's screenshot file name; empty when the screenshot could not be written. */
  file: string;
  /** Further files the step wrote, such as the keyboard-overlay screenshot. */
  extraFiles: string[];
  /** The input the step used. */
  input: InputKind;
  /** A description of the control the input aimed at, or `null` when none. */
  target: string | null;
  /** Milliseconds from the start of the video to the start of the step. */
  videoOffsetMs: number;
  /** Milliseconds from the start of the step until its feedback appeared, or `null` when it never did. */
  feedbackMs: number | null;
  /** Whether aiming wheeled a scroll container to reach the control. */
  scrolled: boolean;
  /** A description of the element that covered the control, or `null`. */
  coveredBy: string | null;
  /** The on-screen keyboard estimate after typing, or `null`. */
  keyboard: KeyboardEstimate | null;
  /** The summed layout shift during the step, or `null` when the engine reports none. */
  layoutShift: number | null;
  /** Observations about the step. */
  notes: string[];
  /** How the step ended. */
  outcome: StepOutcome;
}

/** Everything one walk of one flow leaves, written as `run.json`. */
export interface RunRecord {
  /** The flow's identifier. */
  flowId: string;
  /** The device profile's identifier. */
  profileId: string;
  /** The role the walk played. */
  role: string;
  /** The label folder the media was written under. */
  label: string;
  /** The engine that drove the walk. */
  browserName: string;
  /** Whether the profile emulates a device. */
  emulated: boolean;
  /** When the walk started, as an ISO timestamp. */
  startedAt: string;
  /** The median milliseconds a no-op wait costs on this machine; subtract it from feedback times. */
  floorMs: number;
  /** The video file name, or `null` when none was recorded. */
  video: string | null;
  /** The steps, in order. */
  steps: StepRecord[];
  /** How the walk ended. */
  outcome: "complete" | "blocked" | "error";
  /** Observations about the whole walk. */
  notes: string[];
}

/**
 * Reads the media label from the environment.
 * @param env The environment to read `UX_WALK_LABEL` from.
 * @returns `"latest"` when the variable is unset or empty, otherwise the label.
 * @throws When the label holds anything but lowercase letters, digits and hyphens.
 * @example
 * ```ts
 * resolveWalkLabel({ UX_WALK_LABEL: "before" }); // "before"
 * ```
 */
export function resolveWalkLabel(env: Record<string, string | undefined>): string {
  const value = env[WALK_LABEL_ENV];
  if (value === undefined || value === "") return "latest";
  if (!/^[a-z0-9-]+$/.test(value)) throw new Error(`${WALK_LABEL_ENV} must match [a-z0-9-]+, got "${value}"`);
  return value;
}

/**
 * Builds the folder one walk writes into.
 * @param root The media root.
 * @param label The label folder.
 * @param flowId The flow identifier.
 * @param profileId The profile identifier.
 * @param role The role the walk plays.
 * @returns The folder path.
 * @example
 * ```ts
 * mediaDir("/m", "latest", "gm-first-run", "desktop-1920", "gm");
 * ```
 */
export function mediaDir(root: string, label: string, flowId: string, profileId: string, role: string): string {
  return path.join(root, label, flowId, profileId, role);
}

/**
 * Builds a step's screenshot file name.
 * @param index The step's 1-based position.
 * @param name The step name.
 * @returns `<NN>-<name>.png`.
 * @throws When the name holds anything but lowercase letters, digits and hyphens.
 * @example
 * ```ts
 * stepFileName(7, "open-scene-browser"); // "07-open-scene-browser.png"
 * ```
 */
export function stepFileName(index: number, name: string): string {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`step name must match [a-z0-9-]+, got "${name}"`);
  return `${String(index).padStart(2, "0")}-${name}.png`;
}

/**
 * Takes the median of a set of samples.
 * @param samples The samples; at least one.
 * @returns The middle sample, or the mean of the two middle ones.
 * @example
 * ```ts
 * medianMs([5, 1, 3, 9, 7]); // 5
 * ```
 */
export function medianMs(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
