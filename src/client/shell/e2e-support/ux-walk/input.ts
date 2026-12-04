import type { CDPSession, Locator, Page } from "@playwright/test";
import { centerOf, describeElement, insideBox, insideViewport, wheelDeltaToward } from "./geometry";
import type { Box, ElementParts, Size, ViewportPoint } from "./geometry";
import type { WalkProfile } from "./profiles";
import type { InputKind } from "./records";

/** The most wheel steps aiming spends bringing one control into view; at 400 px a step it reaches 4000 px down a scroller; a control further down is recorded as a usability finding, not worked around. */
const MAX_AIM_WHEELS = 10;

/** How long a long press holds, in milliseconds. */
const LONG_PRESS_MS = 800;

/** How long a touch drag holds before it moves, in milliseconds; it clears the drag controller's touch arm. */
const DEFAULT_TOUCH_HOLD_MS = 450;

/** The number of pointer or touch moves a drag or swipe is split into. */
const GESTURE_STEPS = 12;

/** How long a dragging touch rests at its end point before it lifts, in milliseconds. A touch that lifts
 * while still moving may start a fling; a tap right after a touch drag is dropped unless the touch first rests.
 * The likely cause is that the browser spends that tap stopping the fling. */
const DRAG_SETTLE_MS = 150;

/** How long a select may take to offer the requested option, in milliseconds. */
const CHOOSE_TIMEOUT_MS = 3_000;

/** The pause between the two taps of a touch double tap, in milliseconds. */
const DOUBLE_TAP_GAP_MS = 80;

/** How far inside a field's right edge a caret-placing tap lands, in CSS pixels. */
const FIELD_EDGE_INSET_PX = 6;

/** The pause that lets a wheel scroll settle before the next read, in milliseconds. */
const SCROLL_SETTLE_MS = 120;

/** How many animation frames in a row a control's box must hold still before it is pressed. */
const REST_FRAMES = 3;

/** The most animation frames `waitForRest` waits; a control that never rests is probed as it is. */
const MAX_REST_FRAMES = 90;

/** Thrown when a control cannot be reached by a coordinate input. */
export class UnreachableControlError extends Error {
  /** Why the control is unreachable: another element covers its centre, its centre lies outside the
   * visible area, it has no box, or it is a select that lacks the requested option. */
  readonly reason: "covered" | "offscreen" | "no-box" | "no-option";
  /** A description of the covering element, or `null` unless the reason is `covered`. */
  readonly coveredBy: string | null;

  /**
   * Builds the error.
   * @param reason Why the control is unreachable.
   * @param coveredBy The covering element's description, or `null`.
   * @param message The error message.
   * @example
   * ```ts
   * const error = new UnreachableControlError("covered", "div.toast", "covered by div.toast");
   * ```
   */
  constructor(reason: "covered" | "offscreen" | "no-box" | "no-option", coveredBy: string | null, message: string) {
    super(message);
    this.name = "UnreachableControlError";
    this.reason = reason;
    this.coveredBy = coveredBy;
  }
}

/** Thrown when the profile's engine cannot perform a touch gesture. */
export class GestureUnavailableError extends Error {
  /** The gesture that is unavailable. */
  readonly gesture: "touch-drag" | "long-press" | "swipe";

  /**
   * Builds the error.
   * @param gesture The gesture that is unavailable.
   * @example
   * ```ts
   * const error = new GestureUnavailableError("long-press");
   * ```
   */
  constructor(gesture: "touch-drag" | "long-press" | "swipe") {
    super(`${gesture} is not available on this engine`);
    this.name = "GestureUnavailableError";
    this.gesture = gesture;
  }
}

/** Where aiming at a control ended up. */
export interface AimResult {
  /** The point the input is sent to. */
  point: ViewportPoint;
  /** Whether aiming wheeled a scroll container. */
  scrolled: boolean;
  /** A description of the target element. */
  target: string;
}

/** What the session reads back from a step's inputs. */
export interface StepSink {
  /**
   * Records the kind of input the step used.
   * @param kind The input kind.
   */
  input(kind: InputKind): void;
  /**
   * Records where aiming ended up.
   * @param result The aim.
   */
  aim(result: AimResult): void;
  /**
   * Adds a note to the step.
   * @param text The note.
   */
  note(text: string): void;
  /** Marks that the step typed into a field. */
  typed(): void;
}

/** Options of a drag. */
export interface DragOptions {
  /** How long a touch drag holds before it moves, in milliseconds. */
  holdMs?: number;
}

/** Options of typing into a field. */
export interface TypeOptions {
  /** Whether to empty the field before typing. */
  replace?: boolean;
}

/** One file a walk supplies to a file chooser. */
export interface UploadFile {
  /** The file name. */
  name: string;
  /** The media type. */
  mimeType: string;
  /** The file's bytes. */
  buffer: Buffer;
}

/** The inputs a walk step performs, all through coordinate pointer or touch events. */
export interface WalkInput {
  /**
   * Taps or clicks a control at its centre.
   * @param target The control.
   * @returns Resolves when the input is sent.
   */
  tap(target: Locator): Promise<void>;
  /**
   * Taps or clicks a viewport point that is not a control, such as a stage cell. No hit test runs
   * before the input: the caller proves the point is reachable.
   * @param point The viewport point.
   * @param name What the point stands for, recorded as the step's target.
   * @returns Resolves when the input is sent.
   */
  tapAt(point: ViewportPoint, name: string): Promise<void>;
  /**
   * Double-taps or double-clicks a control at its centre.
   * @param target The control.
   * @returns Resolves when the input is sent.
   */
  doubleTap(target: Locator): Promise<void>;
  /**
   * Opens the context menu: a right click, or a long press on a touch profile.
   * @param target The control.
   * @returns Resolves when the input is sent.
   */
  contextPress(target: Locator): Promise<void>;
  /**
   * Drags from one control or point to another.
   * @param from The start: a control or a viewport point.
   * @param to The end: a control or a viewport point.
   * @param opts Drag options.
   * @returns Resolves when the drag ends.
   */
  drag(from: Locator | ViewportPoint, to: Locator | ViewportPoint, opts?: DragOptions): Promise<void>;
  /**
   * Taps a field, optionally clears it, then types.
   * @param target The field.
   * @param text The text to type.
   * @param opts Typing options.
   * @returns Resolves when the text is typed.
   */
  typeInto(target: Locator, text: string, opts?: TypeOptions): Promise<void>;
  /**
   * Presses one key; a touch profile accepts only Enter and Backspace.
   * @param key The key name.
   * @returns Resolves when the key is pressed.
   */
  press(key: string): Promise<void>;
  /**
   * Taps a select, then picks the option with the given label: a native select takes the option
   * through the emulated picker, a popover select has its listbox option tapped. When no such
   * option becomes selectable within the choose timeout (it is missing, disabled or not stable),
   * the step is recorded blocked with reason `no-option`.
   * @param select The select control.
   * @param optionLabel The option's label.
   * @returns Resolves when the option is chosen.
   * @throws UnreachableControlError With reason `no-option` when the option is not selectable in time.
   */
  choose(select: Locator, optionLabel: string): Promise<void>;
  /**
   * Taps a control that opens a file chooser, then supplies files.
   * @param trigger The control.
   * @param files The files to supply.
   * @returns Resolves when the files are set.
   */
  upload(trigger: Locator, files: UploadFile[]): Promise<void>;
  /**
   * Scrolls a container by wheel or swipe.
   * @param container The container.
   * @param deltaY The vertical distance; positive scrolls down.
   * @returns Resolves when the scroll input is sent.
   */
  scrollWithin(container: Locator, deltaY: number): Promise<void>;
}

/** The rest condition `waitForRest` waits for, and its bound. */
interface RestLimits {
  /** The number of still frames in a row that count as rest. */
  frames: number;
  /** The most frames to wait. */
  max: number;
}

/**
 * Waits, inside the page, until an element's box has not changed for `frames` animation frames, or
 * `max` frames have passed. A control that is still sliding in or reflowing (a panel finishing its
 * first layout) has a centre that is stale by the time the press arrives, so the aim reads only after it.
 * @param element The element to watch.
 * @param limits The rest condition and its bound.
 * @returns Resolves when the box is at rest or the wait is spent.
 * @example
 * ```ts
 * declare const locator: import("@playwright/test").Locator;
 * await locator.evaluate(waitForRest, { frames: 3, max: 90 });
 * ```
 */
function waitForRest(element: Element, limits: RestLimits): Promise<void> {
  return new Promise((resolve) => {
    let still = 0;
    let waited = 0;
    let last = "";
    const look = (): void => {
      const r = element.getBoundingClientRect();
      const now = `${r.x},${r.y},${r.width},${r.height}`;
      still = now === last ? still + 1 : 0;
      last = now;
      waited += 1;
      if (still >= limits.frames || waited >= limits.max) resolve();
      else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

/** What the in-page probe reports about one element. */
interface Probe {
  /** The element's box, or `null` when it has none. */
  box: Box | null;
  /** Whether the element, or one of its descendants, is what is on top at the element's centre. */
  reachable: boolean;
  /** The viewport size. */
  viewport: Size;
  /** The area of the viewport that no ancestor able to clip the element clips. */
  clip: Box;
  /** The visible area of the nearest scrollable clipping ancestor, or `null` when nothing scrolls. */
  scroller: Box | null;
  /** The element on top at the centre when it is not the target, or `null`. */
  hit: ElementParts | null;
  /** The element itself. */
  target: ElementParts;
}

/**
 * Reads, inside the page, where an element is and what is on top of it. It reads only: geometry,
 * computed position and overflow, and `elementFromPoint`. An ancestor's overflow clips the element
 * only when the element's containing-block chain passes through it: a fixed element is clipped by
 * no ancestor, and an absolute element only by its positioned ancestors and above.
 * @param element The element to probe.
 * @returns The probe.
 * @example
 * ```ts
 * declare const locator: import("@playwright/test").Locator;
 * const probe = await locator.evaluate(probeElement);
 * ```
 */
function probeElement(element: Element): Probe {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const parts = (e: Element): ElementParts => ({
    tag: e.tagName,
    testId: e.getAttribute("data-testid"),
    className: e.getAttribute("class"),
  });
  const toBox = (left: number, top: number, right: number, bottom: number): Box => ({
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  });
  const placement = (style: CSSStyleDeclaration): "fixed" | "absolute" | "flow" =>
    style.position === "fixed" ? "fixed" : style.position === "absolute" ? "absolute" : "flow";
  let left = 0;
  let top = 0;
  let right = vw;
  let bottom = vh;
  let scrollRect: DOMRect | null = null;
  let tracked = placement(getComputedStyle(element));
  for (let a = element.parentElement; a !== null; a = a.parentElement) {
    if (tracked === "fixed") break;
    const style = getComputedStyle(a);
    const positioned = style.position !== "static" || style.transform !== "none";
    if (tracked === "absolute" && !positioned) continue;
    tracked = placement(style);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const rect = a.getBoundingClientRect();
    left = Math.max(left, rect.left);
    top = Math.max(top, rect.top);
    right = Math.min(right, rect.right);
    bottom = Math.min(bottom, rect.bottom);
    const scrolls = (style.overflowY === "auto" || style.overflowY === "scroll") && a.scrollHeight > a.clientHeight;
    if (scrollRect === null && scrolls) scrollRect = rect;
  }
  const clip = toBox(left, top, right, bottom);
  let scroller: Box | null = null;
  if (scrollRect !== null) {
    scroller = toBox(Math.max(0, scrollRect.left), Math.max(0, scrollRect.top), Math.min(vw, scrollRect.right), Math.min(vh, scrollRect.bottom));
  } else if (document.scrollingElement !== null && document.scrollingElement.scrollHeight > document.scrollingElement.clientHeight) {
    scroller = toBox(0, 0, vw, vh);
  }
  const rect = element.getBoundingClientRect();
  const box = rect.width <= 0 || rect.height <= 0 ? null : { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  let reachable = false;
  let hit: ElementParts | null = null;
  if (box !== null) {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    if (cx >= 0 && cx < vw && cy >= 0 && cy < vh) {
      const onTop = document.elementFromPoint(cx, cy);
      reachable = onTop !== null && (onTop === element || element.contains(onTop));
      hit = reachable || onTop === null ? null : parts(onTop);
    }
  }
  return { box, reachable, viewport: { width: vw, height: vh }, clip, scroller, hit, target: parts(element) };
}

/** The CDP session of each page, created on first use. */
const cdpSessions = new WeakMap<Page, Promise<CDPSession>>();

/**
 * Gets the page's DevTools session, creating it once.
 * @param page The page.
 * @returns The session.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const cdp = await cdpOf(page);
 * ```
 */
function cdpOf(page: Page): Promise<CDPSession> {
  let session = cdpSessions.get(page);
  if (session === undefined) {
    session = page.context().newCDPSession(page);
    cdpSessions.set(page, session);
  }
  return session;
}

/**
 * Detaches the page's DevTools session and forgets it, so the next use opens a fresh one.
 * @param page The page.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await detachCdp(page);
 * ```
 */
async function detachCdp(page: Page): Promise<void> {
  const session = cdpSessions.get(page);
  cdpSessions.delete(page);
  if (session !== undefined) await (await session).detach().catch(() => undefined);
}

/**
 * Wheels the page at the pointer. Mobile WebKit has no wheel input, and a tablet there would scroll
 * by swiping, which that engine cannot perform either, so the swipe is reported unavailable.
 * @param page The page.
 * @param canWheel Whether the profile's engine has wheel input.
 * @param deltaY The vertical distance; positive scrolls down.
 * @throws GestureUnavailableError When the engine has no wheel input.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await wheelBy(page, true, 120);
 * ```
 */
async function wheelBy(page: Page, canWheel: boolean, deltaY: number): Promise<void> {
  if (!canWheel) throw new GestureUnavailableError("swipe");
  await page.mouse.wheel(0, deltaY);
}

/**
 * Tells whether a profile's engine has wheel input: mobile WebKit does not.
 * @param profile The device profile.
 * @returns `true` when wheel input exists.
 * @example
 * ```ts
 * declare const profile: import("./profiles").WalkProfile;
 * const can = hasWheel(profile);
 * ```
 */
function hasWheel(profile: WalkProfile): boolean {
  return !(profile.browserName === "webkit" && profile.isMobile);
}

/**
 * Brings a control to a point a coordinate input can reach. The hit test comes first: when the
 * control is what is on top at its centre, that centre is the aim. Otherwise a centre inside the
 * clipped-in viewport means another element covers the control; any other centre is out of view, so
 * the nearest scrollable ancestor is wheeled toward it.
 * @param page The page.
 * @param canWheel Whether the profile's engine has wheel input.
 * @param target The control.
 * @returns Where the input should go.
 * @throws UnreachableControlError When the control has no box, stays out of view, or is covered.
 * @throws GestureUnavailableError When the control needs a scroll and the engine has no wheel input.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const aim = await aimAt(page, true, page.getByRole("button", { name: "Save" }));
 * ```
 */
export async function aimAt(page: Page, canWheel: boolean, target: Locator): Promise<AimResult> {
  await target.waitFor({ state: "attached" });
  let wheels = 0;
  let previous: Box | null = null;
  for (;;) {
    await target.evaluate(waitForRest, { frames: REST_FRAMES, max: MAX_REST_FRAMES });
    const probe = await target.evaluate(probeElement);
    const name = describeElement(probe.target);
    if (probe.box === null) throw new UnreachableControlError("no-box", null, `${name} has no box`);
    const point = centerOf(probe.box);
    if (probe.reachable) return { point, scrolled: wheels > 0, target: name };
    if (insideViewport(point, probe.viewport) && insideBox(point, probe.clip)) {
      const coveredBy = probe.hit === null ? "nothing" : describeElement(probe.hit);
      throw new UnreachableControlError("covered", coveredBy, `${name} is covered by ${coveredBy}`);
    }
    const scroller = probe.scroller;
    const moved = previous === null || previous.x !== probe.box.x || previous.y !== probe.box.y;
    const delta =
      scroller === null
        ? 0
        : wheelDeltaToward({ x: point.x - scroller.x, y: point.y - scroller.y }, { width: scroller.width, height: scroller.height });
    if (scroller === null || delta === 0 || wheels >= MAX_AIM_WHEELS || !moved) {
      throw new UnreachableControlError("offscreen", null, `${name} is outside the visible area`);
    }
    const at = centerOf(scroller);
    await page.mouse.move(at.x, at.y);
    await wheelBy(page, canWheel, delta);
    await page.waitForTimeout(SCROLL_SETTLE_MS);
    previous = probe.box;
    wheels += 1;
  }
}

/**
 * Aims at a control and reports the aim to the step.
 * @param page The page.
 * @param sink Receives the aim.
 * @param canWheel Whether the profile's engine has wheel input.
 * @param target The control.
 * @returns The aim.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * declare const sink: StepSink;
 * const aim = await aimRecorded(page, sink, true, page.getByRole("button"));
 * ```
 */
async function aimRecorded(page: Page, sink: StepSink, canWheel: boolean, target: Locator): Promise<AimResult> {
  const result = await aimAt(page, canWheel, target);
  sink.aim(result);
  return result;
}

/**
 * Sends one tap or click to a point.
 * @param page The page.
 * @param touch Whether the profile uses touch input.
 * @param point The point.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await tapAt(page, true, { x: 10, y: 10 });
 * ```
 */
async function tapAt(page: Page, touch: boolean, point: ViewportPoint): Promise<void> {
  if (touch) await page.touchscreen.tap(point.x, point.y);
  else await page.mouse.click(point.x, point.y);
}

/**
 * Resolves a drag endpoint: a point is used as is, a control is aimed at.
 * @param page The page.
 * @param sink Receives the aim of a control.
 * @param canWheel Whether the profile's engine has wheel input.
 * @param end The control or point.
 * @returns The point.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * declare const sink: StepSink;
 * const point = await endpoint(page, sink, true, { x: 1, y: 2 });
 * ```
 */
async function endpoint(page: Page, sink: StepSink, canWheel: boolean, end: Locator | ViewportPoint): Promise<ViewportPoint> {
  if ("x" in end && "y" in end) return end;
  return (await aimRecorded(page, sink, canWheel, end)).point;
}

/**
 * Sends a touch event through the DevTools protocol.
 * @param page The page.
 * @param type The touch event type.
 * @param at The touch point, or `null` for none.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await touchEvent(page, "touchEnd", null);
 * ```
 */
async function touchEvent(page: Page, type: "touchStart" | "touchMove" | "touchEnd", at: ViewportPoint | null): Promise<void> {
  const cdp = await cdpOf(page);
  await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at === null ? [] : [at] });
}

/**
 * Moves a touch from one point to another in even steps.
 * @param page The page.
 * @param from The start.
 * @param to The end.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await touchTravel(page, { x: 0, y: 0 }, { x: 0, y: 100 });
 * ```
 */
async function touchTravel(page: Page, from: ViewportPoint, to: ViewportPoint): Promise<void> {
  for (let step = 1; step <= GESTURE_STEPS; step += 1) {
    const f = step / GESTURE_STEPS;
    await touchEvent(page, "touchMove", { x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f });
  }
}

/**
 * Runs the body of a touch gesture and ends the touch afterwards. When the body fails, the touch is
 * released and the DevTools session is detached so no touch stays active on the page.
 * @param page The page.
 * @param body The gesture: a touch start, any holds and any moves.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await touchGesture(page, async () => touchEvent(page, "touchStart", { x: 5, y: 5 }));
 * ```
 */
async function touchGesture(page: Page, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (error) {
    await touchEvent(page, "touchEnd", null).catch(() => undefined);
    await detachCdp(page);
    throw error;
  }
  await touchEvent(page, "touchEnd", null);
}

/**
 * Builds the input object a step's script drives.
 * @param page The page.
 * @param profile The device profile; it decides pointer or touch events.
 * @param sink Receives what each input did.
 * @returns The input object.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * declare const profile: import("./profiles").WalkProfile;
 * const io = createWalkInput(page, profile, { input() {}, aim() {}, note() {}, typed() {} });
 * ```
 */
export function createWalkInput(page: Page, profile: WalkProfile, sink: StepSink): WalkInput {
  const touch = profile.input === "touch";
  const canWheel = hasWheel(profile);
  return {
    async tap(target) {
      sink.input("tap");
      await tapAt(page, touch, (await aimRecorded(page, sink, canWheel, target)).point);
    },
    async tapAt(point, name) {
      sink.input("tap");
      sink.aim({ point, scrolled: false, target: name });
      await tapAt(page, touch, point);
    },
    async doubleTap(target) {
      sink.input("double-tap");
      const { point } = await aimRecorded(page, sink, canWheel, target);
      if (touch) {
        await tapAt(page, touch, point);
        await page.waitForTimeout(DOUBLE_TAP_GAP_MS);
        await tapAt(page, touch, point);
      } else {
        await page.mouse.dblclick(point.x, point.y);
      }
    },
    async contextPress(target) {
      sink.input("context-press");
      if (touch && !profile.touchGestures) throw new GestureUnavailableError("long-press");
      const { point } = await aimRecorded(page, sink, canWheel, target);
      if (!touch) {
        await page.mouse.click(point.x, point.y, { button: "right" });
        return;
      }
      await touchGesture(page, async () => {
        await touchEvent(page, "touchStart", point);
        await page.waitForTimeout(LONG_PRESS_MS);
      });
    },
    async drag(from, to, opts) {
      sink.input("drag");
      if (touch && !profile.touchGestures) throw new GestureUnavailableError("touch-drag");
      await endpoint(page, sink, canWheel, from);
      const end = await endpoint(page, sink, canWheel, to);
      // Aiming the end can wheel a scroller, so the start is read again after it.
      const start = await endpoint(page, sink, canWheel, from);
      if (!touch) {
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        for (let step = 1; step <= GESTURE_STEPS; step += 1) {
          const f = step / GESTURE_STEPS;
          await page.mouse.move(start.x + (end.x - start.x) * f, start.y + (end.y - start.y) * f);
        }
        await page.mouse.up();
        return;
      }
      await touchGesture(page, async () => {
        await touchEvent(page, "touchStart", start);
        await page.waitForTimeout(opts?.holdMs ?? DEFAULT_TOUCH_HOLD_MS);
        await touchTravel(page, start, end);
        await page.waitForTimeout(DRAG_SETTLE_MS);
      });
    },
    async typeInto(target, text, opts) {
      sink.input("type");
      sink.typed();
      const { point } = await aimRecorded(page, sink, canWheel, target);
      const replace = opts?.replace === true;
      if (replace && touch) {
        // A tablet has no shortcut keys: a tap near the right inner edge puts the caret at the end
        // of the text, and the field is emptied with Backspace presses, as a user empties it.
        const box = await target.boundingBox();
        const inset = box === null ? 0 : Math.min(FIELD_EDGE_INSET_PX, box.width / 2);
        await tapAt(page, touch, box === null ? point : { x: box.x + box.width - inset, y: point.y });
        const length = await target.evaluate((el) =>
          el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value.length : (el.textContent ?? "").length,
        );
        for (let i = 0; i < length; i += 1) await page.keyboard.press("Backspace");
      } else {
        await tapAt(page, touch, point);
        if (replace) await page.keyboard.press("ControlOrMeta+A");
      }
      await page.keyboard.type(text);
    },
    async press(key) {
      sink.input("key");
      if (touch && key !== "Enter" && key !== "Backspace") {
        throw new Error(`a touch profile has no shortcut keys; only Enter and Backspace are accepted, got "${key}"`);
      }
      await page.keyboard.press(key);
    },
    async choose(select, optionLabel) {
      sink.input("choose");
      // The tag is read before the tap: a popover select adds a listbox that shares the control's label.
      const native = (await select.evaluate((el) => el.tagName)) === "SELECT";
      await tapAt(page, touch, (await aimRecorded(page, sink, canWheel, select)).point);
      if (!native) {
        // A popover select opens a listbox on the tap; the option is tapped like any other control.
        const option = page.getByRole("option", { name: optionLabel, exact: true });
        try {
          await option.waitFor({ timeout: CHOOSE_TIMEOUT_MS });
        } catch (error) {
          if (error instanceof Error && error.name === "TimeoutError") {
            throw new UnreachableControlError(
              "no-option",
              null,
              `the select offers no option "${optionLabel}" within ${CHOOSE_TIMEOUT_MS} ms`,
            );
          }
          throw error;
        }
        await tapAt(page, touch, (await aimRecorded(page, sink, canWheel, option)).point);
        return;
      }
      sink.note("native picker emulated");
      try {
        await select.selectOption({ label: optionLabel }, { timeout: CHOOSE_TIMEOUT_MS });
      } catch (error) {
        if (error instanceof Error && error.name === "TimeoutError") {
          throw new UnreachableControlError(
            "no-option",
            null,
            `the select offers no usable option "${optionLabel}" within ${CHOOSE_TIMEOUT_MS} ms: the option is missing, disabled or not stable`,
          );
        }
        throw error;
      }
    },
    async upload(trigger, files) {
      sink.input("upload");
      const { point } = await aimRecorded(page, sink, canWheel, trigger);
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), tapAt(page, touch, point)]);
      await chooser.setFiles(files);
    },
    async scrollWithin(container, deltaY) {
      sink.input("scroll");
      const { point } = await aimRecorded(page, sink, canWheel, container);
      if (touch && profile.touchGestures) {
        await touchGesture(page, async () => {
          await touchEvent(page, "touchStart", point);
          await touchTravel(page, point, { x: point.x, y: point.y - deltaY });
          // Rest before lifting, as a drag does: a swipe that lifts while moving starts a fling,
          // and the browser spends the next tap stopping it.
          await page.waitForTimeout(DRAG_SETTLE_MS);
        });
        return;
      }
      await page.mouse.move(point.x, point.y);
      await wheelBy(page, canWheel, deltaY);
      if (touch) sink.note("wheel stood in for a swipe");
    },
  };
}
