// Pure helpers for the grid edit mode: the draft the keys and buttons move, the diff against the
// stored scene, the key table and the hold-to-repeat timer. Nothing here touches the DOM or a
// document, so the controller, the keybindings and the options panel share one definition.
import { boundsForPicture, type SceneDimensions } from "@shadowcat/core";

/** The values the grid edit mode changes before they are kept: the cell size, the map picture's
 * offset under the fixed grid, and its scale. */
export interface GridDraft {
  /** Cell size in scene units (the scene's `Grid.size`). */
  size: number;
  /** The map picture's horizontal offset, in scene units. */
  offsetX: number;
  /** The map picture's vertical offset, in scene units. */
  offsetY: number;
  /** The map picture's scale factor (1 is 100%). */
  scale: number;
}

/** One step the grid edit mode takes: move the map, resize the cells or scale the map. */
export type GridEditKey = "left" | "right" | "up" | "down" | "sizeUp" | "sizeDown" | "scaleUp" | "scaleDown";

/** Every `GridEditKey`, in the order the controls list them. */
export const GRID_EDIT_KEYS: readonly GridEditKey[] = ["left", "right", "up", "down", "sizeUp", "sizeDown", "scaleUp", "scaleDown"];

/** The smallest cell size: the stored `Grid.size` is a positive length and the scene settings'
 * cell-size input starts at 1. */
export const GRID_SIZE_MIN = 1;
/** The smallest map scale; the server's `MIN_BACKGROUND_SCALE` rejects anything lower. */
export const GRID_SCALE_MIN = 0.1;
/** The largest map scale; the server's `MAX_BACKGROUND_SCALE` rejects anything higher. */
export const GRID_SCALE_MAX = 10;

/** The step of one key press: `small` plain, `big` with Shift (or the Coarse toggle). */
interface Step {
  /** The plain step. */
  small: number;
  /** The Shift step. */
  big: number;
}
/** Offset step, in scene units. */
const OFFSET_STEP: Step = { small: 1, big: 10 };
/** Cell size step, in scene units. */
const SIZE_STEP: Step = { small: 1, big: 5 };
/** Scale step: 1% plain, 5% with Shift. */
const SCALE_STEP: Step = { small: 0.01, big: 0.05 };

/** Rounds a scale to four decimals so repeated 0.01 steps never accumulate float residue.
 * @param value The scale to round.
 * @returns The rounded scale.
 * @example
 * ```
 * roundScale(1.0700000000000001); // 1.07
 * ```
 */
function roundScale(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Applies one key to a draft, returning a new draft. The cell size is held at `GRID_SIZE_MIN`
 * or above and the scale between `GRID_SCALE_MIN` and `GRID_SCALE_MAX`; the offset is unbounded.
 * @param draft The draft to step.
 * @param key Which step to take.
 * @param big `true` for the larger step (Shift held, or the Coarse toggle on).
 * @returns The stepped draft; `draft` itself is not changed.
 * @example
 * ```
 * applyGridKey({ size: 100, offsetX: 0, offsetY: 0, scale: 1 }, "right", true); // offsetX 10
 * ```
 */
export function applyGridKey(draft: GridDraft, key: GridEditKey, big: boolean): GridDraft {
  const pick = (step: Step): number => (big ? step.big : step.small);
  switch (key) {
    case "left": return { ...draft, offsetX: draft.offsetX - pick(OFFSET_STEP) };
    case "right": return { ...draft, offsetX: draft.offsetX + pick(OFFSET_STEP) };
    case "up": return { ...draft, offsetY: draft.offsetY - pick(OFFSET_STEP) };
    case "down": return { ...draft, offsetY: draft.offsetY + pick(OFFSET_STEP) };
    case "sizeUp": return { ...draft, size: draft.size + pick(SIZE_STEP) };
    case "sizeDown": return { ...draft, size: Math.max(GRID_SIZE_MIN, draft.size - pick(SIZE_STEP)) };
    case "scaleUp": return { ...draft, scale: Math.min(GRID_SCALE_MAX, roundScale(draft.scale + pick(SCALE_STEP))) };
    case "scaleDown": return { ...draft, scale: Math.max(GRID_SCALE_MIN, roundScale(draft.scale - pick(SCALE_STEP))) };
  }
}

/** A map offset in pixels. */
export interface GridOffset {
  /** Horizontal offset. */
  x: number;
  /** Vertical offset. */
  y: number;
}

/** The stored scene values the draft starts from, in their stored form (absent stays `null`). */
export interface GridStored {
  /** The stored `Grid.size`. */
  size: number;
  /** The stored `backgroundOffset`, or `null`/`undefined` when the scene has none. */
  backgroundOffset?: GridOffset | null;
  /** The stored `backgroundScale`, or `null`/`undefined` when the scene has none. */
  backgroundScale?: number | null;
  /** The stored grid kind; absent reads as square. */
  kind?: string;
  /** The stored scene bounds in cells, or `null`/`undefined` when the scene has none. */
  bounds?: SceneDimensions | null;
}

/** The pixel size of the scene's background picture. */
export interface GridPicture {
  /** Width in pixels. */
  width: number;
  /** Height in pixels. */
  height: number;
}

/** One field write of a kept draft. */
export interface GridChange {
  /** The JSON pointer of the field inside the scene document. */
  path: string;
  /** The stored value, the OCC pre-image (`null` when the field is absent). */
  old: unknown;
  /** The value to write. */
  value: unknown;
}

/** The draft a scene starts at: its stored values, with an absent offset as 0,0 and an absent
 * scale as 1.
 * @param stored The scene's stored values.
 * @returns The starting draft.
 * @example
 * ```
 * gridDraftFrom({ size: 100 }); // { size: 100, offsetX: 0, offsetY: 0, scale: 1 }
 * ```
 */
export function gridDraftFrom(stored: GridStored): GridDraft {
  return {
    size: stored.size,
    offsetX: stored.backgroundOffset?.x ?? 0,
    offsetY: stored.backgroundOffset?.y ?? 0,
    scale: stored.backgroundScale ?? 1,
  };
}

/** The field writes that turn the stored values into the draft: only the fields that differ. The
 * offset is written as one whole `{ x, y }` because the server cannot create a missing parent
 * from a sub-path. When the scene has a background picture of known size and any field changes, the
 * bounds are rewritten to cover the picture as the draft draws it (its pixel size times the draft
 * scale, from the origin to the far edge including the offset) on the draft's grid, so the map keeps
 * the picture's size; a bounds value already correct is not written again.
 * @param stored The scene's stored values.
 * @param draft The kept draft.
 * @param picture The background picture's pixel size, or `null` when the scene has none or its
 * size is unknown (the bounds are then left alone).
 * @returns The changes, empty when nothing differs.
 * @example
 * ```
 * gridDraftChanges({ size: 100 }, { size: 105, offsetX: 0, offsetY: 0, scale: 1 });
 * gridDraftChanges({ size: 100 }, { size: 70, offsetX: 0, offsetY: 0, scale: 1 }, { width: 1400, height: 1050 });
 * ```
 */
export function gridDraftChanges(stored: GridStored, draft: GridDraft, picture: GridPicture | null = null): GridChange[] {
  const start = gridDraftFrom(stored);
  const changes: GridChange[] = [];
  if (draft.size !== start.size) changes.push({ path: "/engine/grid/size", old: stored.size, value: draft.size });
  if (draft.offsetX !== start.offsetX || draft.offsetY !== start.offsetY) {
    changes.push({ path: "/engine/backgroundOffset", old: stored.backgroundOffset ?? null, value: { x: draft.offsetX, y: draft.offsetY } });
  }
  if (draft.scale !== start.scale) changes.push({ path: "/engine/backgroundScale", old: stored.backgroundScale ?? null, value: draft.scale });
  if (picture && changes.length > 0) {
    const reachX = draft.offsetX + picture.width * draft.scale;
    const reachY = draft.offsetY + picture.height * draft.scale;
    if (reachX > 0 && reachY > 0) {
      const bounds = boundsForPicture(reachX, reachY, { kind: stored.kind ?? "square", size: draft.size });
      if (bounds.width !== stored.bounds?.width || bounds.height !== stored.bounds?.height) {
        changes.push({ path: "/engine/bounds", old: stored.bounds ?? null, value: bounds });
      }
    }
  }
  return changes;
}

/** One keybinding of the grid edit mode. */
export interface GridKeyBinding {
  /** The binding id, unique within the module. */
  id: string;
  /** The default combo; Shift variants carry the large step. */
  combo: string;
  /** The i18n key of the binding's name in the shortcut list. */
  labelKey: string;
  /** The step the binding takes. */
  key: GridEditKey;
  /** `true` when the binding takes the large step. */
  big: boolean;
}

/** The physical key each step is bound to (`KeyboardEvent.code`; the combo is layout independent,
 * so `+` is the `Equal` key and the Shift variant takes the large step). */
const GRID_KEY_CODES: Record<GridEditKey, string> = {
  left: "ArrowLeft",
  right: "ArrowRight",
  up: "ArrowUp",
  down: "ArrowDown",
  sizeUp: "Equal",
  sizeDown: "Minus",
  scaleUp: "Period",
  scaleDown: "Comma",
};

/** The keybindings of the grid edit mode, a plain and a Shift variant per step. The module registers
 * them so they show in the shortcut list and can be rebound. */
export const GRID_KEY_BINDINGS: readonly GridKeyBinding[] = GRID_EDIT_KEYS.flatMap((key) => [
  { id: `grid-${key}`, combo: GRID_KEY_CODES[key], labelKey: `tools.gridKey.${key}`, key, big: false },
  { id: `grid-${key}-big`, combo: `Shift+${GRID_KEY_CODES[key]}`, labelKey: `tools.gridKey.${key}Big`, key, big: true },
]);

/** Selector of the elements that act on Enter themselves: buttons, links, disclosure summaries and
 * the ARIA widget roles that activate or choose on Enter (tabs, menu items, options, list boxes,
 * combo boxes, switches, checkboxes, radios). */
const ENTER_ACTIVATED = [
  "button",
  "a[href]",
  "summary",
  '[role="button"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="listbox"]',
  '[role="combobox"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
].join(",");

/** Whether a keystroke's target is an element that handles Enter itself. The grid edit mode's Keep
 * key must not claim Enter from such an element: `preventDefault` on the keydown would suppress the
 * element's own activation. The stage, the document body and non-interactive elements are not.
 * @param target The keydown event's `target`.
 * @returns `true` when the target, or an ancestor, activates on Enter.
 * @example
 * ```ts
 * const owns = handlesEnterItself(document.activeElement);
 * ```
 */
export function handlesEnterItself(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(ENTER_ACTIVATED) !== null;
}

/** Milliseconds a step button is held before it starts repeating. */
export const HOLD_DELAY_MS = 400;
/** Milliseconds between repeats while a step button stays held. */
export const HOLD_INTERVAL_MS = 80;

/** Runs `step` repeatedly while a button is held: first after `HOLD_DELAY_MS`, then every
 * `HOLD_INTERVAL_MS`. The press itself steps once on its own, so this does not step at time zero.
 * @param step The step to repeat.
 * @returns A stop function; safe to call more than once.
 * @example
 * ```
 * const stop = startHoldRepeat(() => {});
 * stop();
 * ```
 */
export function startHoldRepeat(step: () => void): () => void {
  let interval: ReturnType<typeof setInterval> | null = null;
  const delay = setTimeout(() => {
    step();
    interval = setInterval(step, HOLD_INTERVAL_MS);
  }, HOLD_DELAY_MS);
  return () => {
    clearTimeout(delay);
    if (interval !== null) clearInterval(interval);
    interval = null;
  };
}
