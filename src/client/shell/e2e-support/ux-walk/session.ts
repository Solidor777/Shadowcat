import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { keyboardOverlap } from "./geometry";
import type { Box, KeyboardEstimate } from "./geometry";
import { GestureUnavailableError, UnreachableControlError, createWalkInput } from "./input";
import type { AimResult, WalkInput } from "./input";
import type { WalkProfile } from "./profiles";
import { LAYOUT_SHIFT_GLOBAL, mediaDir, medianMs, stepFileName } from "./records";
import type { InputKind, RunRecord, StepRecord } from "./records";

/** The observer's page global: whether the engine reports layout shifts and the sum so far. */
interface LayoutShiftSlot {
  /** Whether the engine reports layout-shift entries. */
  supported: boolean;
  /** The summed `value` of entries without recent input since the last read. */
  sum: number;
}

/** How long a step waits for its feedback, in milliseconds. */
const FEEDBACK_TIMEOUT_MS = 15_000;

/** How many no-op waits are timed to estimate the machine's floor. */
const FLOOR_SAMPLES = 5;

/** Longest a screenshot waits for an entrance animation to finish, in milliseconds. */
const ENTRANCE_SETTLE_TIMEOUT_MS = 1_000;

/** The options of one walk session. */
export interface WalkSessionOptions {
  /** The page the walk drives. */
  page: Page;
  /** The device profile the page runs under. */
  profile: WalkProfile;
  /** The flow's identifier. */
  flowId: string;
  /** The role the walk plays. */
  role: string;
  /** The label folder the media is written under. */
  label: string;
  /** The media root. */
  mediaRoot: string;
  /** The epoch milliseconds at which the video started recording. */
  videoStartMs: number;
}

/** Optional settings of one step. */
export interface StepOptions {
  /** Names of earlier steps this step needs; when any of them was blocked or skipped, this step is
   * recorded skipped without running. */
  dependsOn?: readonly string[];
}

/**
 * Reads and resets the summed layout shift the page's observer collected.
 * @param page The page.
 * @returns The sum, or `null` when the engine reports no layout-shift entries.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const shift = await takeLayoutShift(page);
 * ```
 */
async function takeLayoutShift(page: Page): Promise<number | null> {
  return page.evaluate((name) => {
    const slot = (window as unknown as Record<string, LayoutShiftSlot | undefined>)[name];
    if (slot === undefined || !slot.supported) return null;
    const sum = slot.sum;
    slot.sum = 0;
    return sum;
  }, LAYOUT_SHIFT_GLOBAL);
}

/** One walk of one flow: it owns the step counter, the screenshots and the `run.json`. */
export class WalkSession {
  /** The page the walk drives. */
  readonly page: Page;
  /** The device profile the page runs under. */
  readonly profile: WalkProfile;
  /** The role the walk plays. */
  readonly role: string;
  /** The folder the walk's files are written into. */
  readonly dir: string;
  /** The options the session was built from. */
  private readonly options: WalkSessionOptions;
  /** The steps recorded so far. */
  private readonly steps: StepRecord[] = [];
  /** Observations about the whole walk. */
  private readonly notes: string[] = [];
  /** How many steps have started. */
  private counter = 0;
  /** When the walk started, as an ISO timestamp. */
  private startedAt = "";
  /** The median cost of a no-op wait, in milliseconds. */
  private floorMs = 0;

  /**
   * Builds a session; it does nothing until `start`.
   * @param options The session options.
   * @example
   * ```ts
   * declare const options: import("./session").WalkSessionOptions;
   * const session = new WalkSession(options);
   * ```
   */
  constructor(options: WalkSessionOptions) {
    this.options = options;
    this.page = options.page;
    this.profile = options.profile;
    this.role = options.role;
    this.dir = mediaDir(options.mediaRoot, options.label, options.flowId, options.profile.id, options.role);
  }

  /**
   * Creates the output folder and measures the machine's floor: the median of five no-op waits.
   * @example
   * ```ts
   * declare const session: import("./session").WalkSession;
   * await session.start();
   * ```
   */
  async start(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    this.startedAt = new Date().toISOString();
    const samples: number[] = [];
    for (let i = 0; i < FLOOR_SAMPLES; i += 1) {
      const began = performance.now();
      await this.page.locator("body").waitFor();
      samples.push(performance.now() - began);
    }
    this.floorMs = medianMs(samples);
  }

  /**
   * Runs one step: performs the input, waits for its feedback, and writes the evidence. A control
   * that cannot be reached, or a gesture the engine cannot perform, is recorded and the walk goes on.
   * @param name The step name, as it appears in the screenshot file name.
   * @param act The step's inputs.
   * @param feedback What proves the UI answered: a locator that becomes visible, or a function that resolves.
   * @param options Optional step settings.
   * @throws When the feedback does not appear in time, or the inputs fail for another reason.
   * @example
   * ```ts
   * declare const session: import("./session").WalkSession;
   * declare const page: import("@playwright/test").Page;
   * await session.step("open-menu", async (io) => io.tap(page.getByRole("button")), page.getByRole("menu"));
   * ```
   */
  async step(
    name: string,
    act: (io: WalkInput) => Promise<void>,
    feedback: Locator | (() => Promise<void>),
    options: StepOptions = {},
  ): Promise<void> {
    const earlier = new Map<string, StepRecord>();
    for (const prior of this.steps) earlier.set(prior.name, prior);
    const dependencies = (options.dependsOn ?? []).map((dep) => {
      const found = earlier.get(dep);
      if (found === undefined) throw new Error(`step "${name}" depends on "${dep}", which has not run`);
      return found;
    });
    this.counter += 1;
    const index = this.counter;
    const file = stepFileName(index, name);
    const began = Date.now();
    const record: StepRecord = {
      index,
      name,
      file,
      extraFiles: [],
      input: "none",
      target: null,
      videoOffsetMs: began - this.options.videoStartMs,
      feedbackMs: null,
      scrolled: false,
      coveredBy: null,
      keyboard: null,
      layoutShift: null,
      notes: [],
      outcome: "ok",
    };
    this.steps.push(record);
    let typed = false;
    const io = createWalkInput(this.page, this.profile, {
      input: (kind: InputKind) => {
        record.input = kind;
      },
      aim: (aim: AimResult) => {
        record.target ??= aim.target;
        record.scrolled = record.scrolled || aim.scrolled;
      },
      note: (text) => record.notes.push(text),
      typed: () => {
        typed = true;
      },
    });

    const blocker = dependencies.find((s) => s.outcome === "blocked" || s.outcome === "skipped");
    if (blocker !== undefined) {
      record.outcome = "skipped";
      record.notes.push(`depends on step "${blocker.name}", which was ${blocker.outcome}`);
      await this.capture(record);
      return;
    }

    try {
      await act(io);
    } catch (error) {
      if (error instanceof UnreachableControlError) {
        record.outcome = "blocked";
        record.coveredBy = error.coveredBy;
        record.notes.push(`${error.reason}: ${error.message}`);
        await this.capture(record);
        return;
      }
      if (error instanceof GestureUnavailableError) {
        record.outcome = "skipped";
        record.notes.push(`${error.gesture} not available on ${this.profile.browserName}`);
        await this.capture(record);
        return;
      }
      record.outcome = "blocked";
      record.notes.push(`error: ${error instanceof Error ? error.message : String(error)}`);
      await this.captureBestEffort(record);
      throw error;
    }

    try {
      if (typeof feedback === "function") await feedback();
      else await feedback.waitFor({ state: "visible", timeout: FEEDBACK_TIMEOUT_MS });
    } catch (error) {
      record.outcome = "no-feedback";
      record.notes.push(`no feedback within ${FEEDBACK_TIMEOUT_MS} ms`);
      await this.capture(record);
      throw error;
    }
    record.feedbackMs = Date.now() - began;
    await this.capture(record);
    if (typed && this.profile.input === "touch") await this.shootKeyboard(record);
  }

  /**
   * The outcome of the most recent step, or `null` before any step has run.
   * @returns The last step's outcome.
   * @example
   * ```ts
   * declare const session: import("./session").WalkSession;
   * const last = session.lastOutcome;
   * ```
   */
  get lastOutcome(): StepRecord["outcome"] | null {
    return this.steps.at(-1)?.outcome ?? null;
  }

  /**
   * Adds an observation about the whole walk.
   * @param text The observation.
   * @example
   * ```ts
   * declare const session: import("./session").WalkSession;
   * session.note("the world list was empty");
   * ```
   */
  note(text: string): void {
    this.notes.push(text);
  }

  /**
   * Writes `run.json`, which lists only the files this run wrote.
   * @param outcome How the walk ended.
   * @param video The video file name, or `null` when none was recorded.
   * @returns The run record.
   * @example
   * ```ts
   * declare const session: import("./session").WalkSession;
   * const run = await session.finish("complete", null);
   * ```
   */
  async finish(outcome: "complete" | "blocked" | "error", video: string | null): Promise<RunRecord> {
    const run: RunRecord = {
      flowId: this.options.flowId,
      profileId: this.profile.id,
      role: this.role,
      label: this.options.label,
      browserName: this.profile.browserName,
      emulated: this.profile.emulated,
      startedAt: this.startedAt,
      floorMs: this.floorMs,
      video,
      steps: this.steps,
      outcome,
      notes: this.notes,
    };
    await writeFile(path.join(this.dir, "run.json"), `${JSON.stringify(run, null, 2)}\n`);
    return run;
  }

  /**
   * Reads and resets the layout shift, then writes the step's screenshot. Every path that takes a
   * screenshot goes through here, so one step's shift is never counted in the next.
   * @param record The step's record.
   * @example
   * ```ts
   * declare const record: import("./records").StepRecord;
   * await this.capture(record);
   * ```
   */
  private async capture(record: StepRecord): Promise<void> {
    record.layoutShift = await takeLayoutShift(this.page);
    await this.shoot(record.file);
  }

  /**
   * Captures after an unexpected failure without hiding that failure: when the page cannot be read
   * or photographed, the record names no file, so `run.json` lists only files that exist.
   * @param record The step's record.
   * @example
   * ```ts
   * declare const record: import("./records").StepRecord;
   * await this.captureBestEffort(record);
   * ```
   */
  private async captureBestEffort(record: StepRecord): Promise<void> {
    try {
      await this.capture(record);
    } catch {
      record.notes.push("screenshot not written");
      record.file = "";
    }
  }

  /**
   * Writes a viewport screenshot at CSS pixel scale into the session folder. A dialog, menu or toast
   * still in its `sc-enter` or `sc-enter-drop` entrance animation is translucent, so the shot waits,
   * bounded by `ENTRANCE_SETTLE_TIMEOUT_MS`, until every such element's computed opacity reaches 1. The wait
   * reads the page and sends no input.
   * @param file The file name.
   * @example
   * ```ts
   * await this.shoot("01-open-menu.png");
   * ```
   */
  private async shoot(file: string): Promise<void> {
    await this.page
      .waitForFunction(
        () => Array.from(document.querySelectorAll(".sc-enter, .sc-enter-drop")).every((el) => getComputedStyle(el).opacity === "1"),
        undefined,
        { timeout: ENTRANCE_SETTLE_TIMEOUT_MS },
      )
      .catch(() => undefined);
    await this.page.screenshot({ path: path.join(this.dir, file), scale: "css" });
  }

  /**
   * Writes a second screenshot with the estimated keyboard area shaded, after a step that typed into
   * a field on a touch profile, and records the estimate.
   * @param record The step's record.
   * @example
   * ```ts
   * declare const record: import("./records").StepRecord;
   * await this.shootKeyboard(record);
   * ```
   */
  private async shootKeyboard(record: StepRecord): Promise<void> {
    const field = await this.page.evaluate((): Box | null => {
      const active = document.activeElement;
      if (active === null || active === document.body) return null;
      const rect = active.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    });
    if (field === null) return;
    const estimate: KeyboardEstimate = keyboardOverlap(field, this.profile.viewport, this.profile.keyboardFraction);
    record.keyboard = estimate;
    const file = record.file.replace(/\.png$/, "-keyboard.png");
    await this.page.evaluate((top) => {
      const overlay = document.createElement("div");
      overlay.id = "ux-walk-keyboard-overlay";
      overlay.style.cssText = `position:fixed;left:0;right:0;bottom:0;top:${top}px;background:rgba(0,0,0,0.35);pointer-events:none;z-index:2147483647`;
      document.body.append(overlay);
    }, estimate.keyboardTop);
    try {
      await this.shoot(file);
    } finally {
      await this.page.evaluate(() => document.getElementById("ux-walk-keyboard-overlay")?.remove());
    }
    record.extraFiles.push(file);
  }
}
