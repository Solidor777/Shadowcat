/** Priority bands for {@link EscapeCoordinator.register}. A higher number wins; the bands are a
 * convention, not a closed set, so a surface may register at any number. */
export const ESCAPE_PRIORITY = {
  /** Scene-tool cancel (a tool rail's active editor); loses to every dismissible surface. */
  TOOL: 50,
  /** Closing a whole window (a floating, popped-out or compact panel, a sheet), so that everything
   * open inside it closes first. */
  PANEL: 60,
  /** A side pane inside a panel, which closes before its panel. */
  PANE: 70,
  /** Menu popups driven by `createMenuKeyboard`. */
  MENU: 100,
  /** Hover/focus tooltips. */
  TOOLTIP: 150,
  /** Inline overlays: asset picker, folder-tree dialogs, preview confirms. */
  OVERLAY: 200,
  /** Blocking modals: confirm/prompt dialogs, the merge-conflict modal. */
  MODAL: 300,
  /** A popover opened from any surface, above the panel or modal that holds its trigger. */
  POPOVER: 350,
} as const;

/** The `input` types a person types into; every other type is operated rather than edited, so
 * Escape on it goes straight to the window that holds it. */
const TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  "date", "datetime-local", "email", "month", "number", "password", "search", "tel", "text", "time", "url", "week",
]);

/** What Escape does on a field that does not save by losing focus; see {@link escapeSave}. */
const escapeSaves = new WeakMap<EventTarget, () => void>();

/**
 * Svelte action giving a field its Escape save: the coordinator runs it as it leaves the field.
 * Only for an edit that losing focus does not save (an inline rename, an editor with its own Save
 * button); a field that saves on blur or `change` needs nothing.
 * @param node The field itself, or a wrapper around it.
 * @param save Commits the edit and ends it.
 * @returns The action's update and destroy hooks.
 * @example `<input use:escapeSave={commitRename} />`
 */
export function escapeSave(node: HTMLElement, save: () => void): {
  /** Takes the newest save callback.
   * @param next The callback.
   * @example
   * escapeSave(document.createElement("input"), () => {}).update(() => {});
   */
  update(next: () => void): void;
  /** Forgets the field.
   * @example
   * escapeSave(document.createElement("input"), () => {}).destroy();
   */
  destroy(): void;
} {
  escapeSaves.set(node, save);
  return {
    update(next: () => void): void {
      escapeSaves.set(node, next);
    },
    destroy(): void {
      escapeSaves.delete(node);
    },
  };
}

/** An `appliesTo` filter for a surface that closes only from inside itself: it accepts a keystroke
 * from within `scope`, or from an element that holds it (WebKit does not focus a tapped button, so
 * focus stays on the window around it). The document body and root hold every surface and are
 * refused.
 * @param scope Reads the surface's element, or `null` while it is not shown.
 * @returns The filter.
 * @example escapeCoordinator.register(ESCAPE_PRIORITY.OVERLAY, () => {}, escapeWithin(() => null));
 */
export function escapeWithin(scope: () => Element | null): (event: KeyboardEvent) => boolean {
  return (event) => {
    const el = scope();
    const target = event.target;
    if (!el || !(target instanceof Node)) return false;
    if (el.contains(target)) return true;
    return target !== el.ownerDocument.body && target !== el.ownerDocument.documentElement && target.contains(el);
  };
}

/** The field a keystroke is editing: a text input, a text area or editable content that takes typing.
 * Reads the tag name, not the class, so an element of a popped-out window's document qualifies.
 * @param target The keystroke's target.
 * @returns The field, or `null` when the keystroke edits nothing.
 * @example
 * editedField(document.createElement("textarea")); // the textarea
 */
function editedField(target: EventTarget | null): HTMLElement | null {
  if (target === null || !("tagName" in target)) return null;
  const el = target as HTMLInputElement;
  if (el.isContentEditable) return el;
  const text = el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && TEXT_INPUT_TYPES.has(el.type));
  return text && !el.readOnly && !el.disabled ? el : null;
}

/** Ends the editing of `field`: runs its save, then moves focus to the window holding it (the
 * nearest `data-escape-home` element, which must be focusable), so a blur or `change` save fires
 * and the next Escape is still aimed at that window. With no such window the field just blurs.
 * @param field The field being edited, and any wrapper carrying its {@link escapeSave}.
 * @example
 * leaveField(document.createElement("input"));
 */
function leaveField(field: HTMLElement): void {
  const home = field.closest<HTMLElement>("[data-escape-home]");
  for (let el: Element | null = field; el !== null && el !== home; el = el.parentElement) {
    const save = escapeSaves.get(el);
    if (save === undefined) continue;
    save();
    break;
  }
  if (home) home.focus({ preventScroll: true });
  else field.blur();
}

/** One registered dismissible surface. */
interface EscapeRegistration {
  /** The surface's priority; a higher value wins. */
  priority: number;
  /** Registration order; the larger value is the more recent registration. */
  order: number;
  /** Closes the surface. */
  onEscape: () => void;
  /** When present, the registration competes only for Escape events it accepts. */
  appliesTo?: (event: KeyboardEvent) => boolean;
}

/**
 * The single decider for what an Escape keystroke does. One capture-phase `window` keydown
 * listener is installed at construction (and one per further window through `attach`); every
 * dismissible surface registers a close callback with a numeric priority instead of listening
 * itself, so two open surfaces never both react to one keystroke.
 *
 * A keystroke on a text field only ends the editing: the field is saved and left for its window,
 * and no surface closes. Fields need no handler of their own.
 *
 * Otherwise the highest priority wins; equal priorities resolve most-recently-registered first. The
 * coordinator calls `preventDefault` and `stopPropagation` on the native event before invoking the
 * winner, so a callback receives no event and no downstream handler sees a consumed Escape. With
 * no registration the event is left untouched.
 *
 * Priority bands live in {@link ESCAPE_PRIORITY}. A registered callback owns what "close" means to
 * its surface (focus return, cancel versus commit); the coordinator only picks which one runs.
 * @example
 * const dispose = escapeCoordinator.register(ESCAPE_PRIORITY.OVERLAY, () => closeOverlay());
 * dispose();
 */
export class EscapeCoordinator {
  /** Live registrations, in registration order. */
  #registrations: EscapeRegistration[] = [];
  /** Monotonic registration counter backing the most-recent-wins tie-break. */
  #counter = 0;

  /**
   * Installs the capture-phase Escape listener on `target` for the coordinator's lifetime.
   * @param target - The event target to listen on; defaults to the global `window` and installs
   * nothing when no window exists (a node-environment import).
   * @example
   * const coordinator = new EscapeCoordinator(window);
   */
  constructor(target: EventTarget | undefined = typeof window === "undefined" ? undefined : window) {
    if (target) this.attach(target);
  }

  /**
   * Also decides the Escape keystrokes of another window, such as a popped-out one.
   * @param target - That window's document.
   * @returns A disposer that stops listening there.
   * @example
   * const detach = escapeCoordinator.attach(document.implementation.createHTMLDocument());
   * detach();
   */
  attach(target: EventTarget): () => void {
    const listener = (event: Event): void => this.#onKeydown(event as KeyboardEvent);
    target.addEventListener("keydown", listener, true);
    return () => target.removeEventListener("keydown", listener, true);
  }

  /**
   * Registers a surface's close callback.
   * @param priority - Higher wins; see {@link ESCAPE_PRIORITY}.
   * @param onEscape - Closes the surface; runs only when this registration is the winner.
   * @param appliesTo - Optional filter on the native event. A registration whose filter returns
   * false is skipped for that keystroke, so a surface scoped to part of the page (a floating
   * panel's own dialog, the canvas) never consumes an Escape aimed elsewhere.
   * @returns A disposer that removes the registration; calling it again is a no-op.
   * @example
   * const dispose = escapeCoordinator.register(ESCAPE_PRIORITY.MENU, () => close());
   */
  register(priority: number, onEscape: () => void, appliesTo?: (event: KeyboardEvent) => boolean): () => void {
    const entry: EscapeRegistration = { priority, order: this.#counter++, onEscape, appliesTo };
    this.#registrations.push(entry);
    return () => {
      const at = this.#registrations.indexOf(entry);
      if (at >= 0) this.#registrations.splice(at, 1);
    };
  }

  /**
   * Handles one keydown: ignores everything but Escape; on a text field ends the editing;
   * elsewhere runs the winning registration. Either way the native event is consumed.
   * @param event - The native keydown event.
   * @example
   * // private; installed as the capture-phase listener by attach
   */
  #onKeydown(event: KeyboardEvent): void {
    // Escape during an IME composition cancels the composition, not the surface; the IME owns it.
    if (event.key !== "Escape" || event.isComposing) return;
    const field = editedField(event.target);
    if (field) {
      event.preventDefault();
      event.stopPropagation();
      leaveField(field);
      return;
    }
    let winner: EscapeRegistration | undefined;
    for (const r of this.#registrations) {
      if (r.appliesTo !== undefined && !r.appliesTo(event)) continue;
      if (winner === undefined || r.priority > winner.priority || (r.priority === winner.priority && r.order > winner.order)) {
        winner = r;
      }
    }
    if (winner === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    winner.onEscape();
  }
}

/** The shell-wide coordinator; every dismissible surface registers here. */
export const escapeCoordinator = new EscapeCoordinator();
