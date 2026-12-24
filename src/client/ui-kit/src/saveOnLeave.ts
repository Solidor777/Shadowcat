/** What `saveOnLeave` needs to know about one field. */
export interface SaveOnLeave {
  /** The id of the document the field shows. */
  target: string;
  /** The stored value, as the field's text. */
  value: string;
  /** Saves the typed text to the document the edit began on, which may no longer be on screen.
   * @param target The document id.
   * @param typed The field's text.
   * @returns `false` to show the stored value again, when the text was not taken as typed.
   * @example
   * ```
   * const options: SaveOnLeave = { target: "doc-1", value: "Cellar", save: () => undefined };
   * options.save("doc-1", "Attic");
   * ```
   */
  save(target: string, typed: string): false | void;
  /** Also saves on the field's change event, for a colour picker or a slider. */
  onChange?: boolean;
}

/** An edit that is not saved yet. */
interface Typing {
  /** The document shown when the edit began. */
  target: string;
  /** The field's text when the edit began. */
  before: string;
  /** The field's text now. */
  typed: string;
  /** The save callback in force when the edit began. */
  save: SaveOnLeave["save"];
}

/**
 * Svelte action that saves a field once, when the person leaves it: on blur, on Enter, when the
 * field is handed another document, and when it is removed. The action owns the field's text, so
 * the field takes no `value` attribute, and a new value of the same document does not replace
 * what is being typed.
 * @param node The input.
 * @param options The document, its stored value and the save callback.
 * @returns The action's update and destroy hooks.
 * @example `<input use:saveOnLeave={{ target: doc.id, value: doc.name, save: rename }} />`
 */
export function saveOnLeave(node: HTMLInputElement, options: SaveOnLeave): {
  /** Takes the field's new options, saving an edit of another document first.
   * @param next The new options.
   * @example
   * ```
   * const hooks = saveOnLeave(document.createElement("input"), { target: "doc-1", value: "Cellar", save: () => undefined });
   * hooks.update({ target: "doc-2", value: "Roof", save: () => undefined });
   * ```
   */
  update(next: SaveOnLeave): void;
  /** Saves an unfinished edit and detaches from the field.
   * @example
   * ```
   * saveOnLeave(document.createElement("input"), { target: "doc-1", value: "Cellar", save: () => undefined }).destroy();
   * ```
   */
  destroy(): void;
} {
  let current = options;
  let typing: Typing | null = null;
  /** The field's text outside an edit, as the browser normalizes it. */
  let shown = "";

  /** Writes the stored value into the field.
   * @example
   * ```
   * // Runs at setup, so the field shows "Cellar".
   * saveOnLeave(document.createElement("input"), { target: "doc-1", value: "Cellar", save: () => undefined });
   * ```
   */
  function show(): void {
    node.value = current.value;
    shown = node.value;
  }

  /** Notes where an edit began and keeps what is typed.
   * @example
   * ```
   * // Runs on the field's input event.
   * const field = document.createElement("input");
   * saveOnLeave(field, { target: "doc-1", value: "Cellar", save: () => undefined });
   * field.dispatchEvent(new Event("input"));
   * ```
   */
  function type(): void {
    typing ??= { target: current.target, before: shown, typed: shown, save: current.save };
    typing.typed = node.value;
  }

  /** Ends the edit, saving it when the text differs from where it began.
   * @example
   * ```
   * // Runs on the field's blur event.
   * const field = document.createElement("input");
   * saveOnLeave(field, { target: "doc-1", value: "Cellar", save: () => undefined });
   * field.dispatchEvent(new Event("blur"));
   * ```
   */
  function leave(): void {
    const edit = typing;
    if (!edit) return;
    typing = null;
    if (edit.typed === edit.before) {
      show();
      return;
    }
    shown = edit.typed;
    if (edit.save(edit.target, edit.typed) === false) show();
  }

  /** Leaves on a change event, for the fields that ask for it.
   * @example
   * ```
   * // Runs on the field's change event.
   * const field = document.createElement("input");
   * saveOnLeave(field, { target: "doc-1", value: "Cellar", save: () => undefined });
   * field.dispatchEvent(new Event("change"));
   * ```
   */
  function change(): void {
    if (current.onChange) leave();
  }

  /** Leaves on Enter, which also runs before a form's own submission.
   * @param event The key press.
   * @example
   * ```
   * // Runs on each key press.
   * const field = document.createElement("input");
   * saveOnLeave(field, { target: "doc-1", value: "Cellar", save: () => undefined });
   * field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
   * ```
   */
  function press(event: KeyboardEvent): void {
    if (event.key === "Enter") leave();
  }

  show();
  node.addEventListener("input", type);
  node.addEventListener("change", change);
  node.addEventListener("blur", leave);
  node.addEventListener("keydown", press);

  return {
    update(next: SaveOnLeave): void {
      const moved = next.target !== current.target;
      if (moved) leave();
      current = next;
      if (moved || (!typing && next.value !== shown)) show();
    },
    destroy(): void {
      leave();
      node.removeEventListener("input", type);
      node.removeEventListener("change", change);
      node.removeEventListener("blur", leave);
      node.removeEventListener("keydown", press);
    },
  };
}