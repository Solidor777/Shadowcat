<script lang="ts" module>
  /** An event raised by the textarea, with `currentTarget` typed as the textarea. */
  type TextareaEvent<E extends Event> = E & {
    /** The textarea the handler is attached to. */
    currentTarget: EventTarget & HTMLTextAreaElement;
  };

  /** The props a text box takes: the textarea attributes and events its callers pass, plus the frame class and the element binding. */
  interface TextBoxProps {
    /** The textarea's text. */
    value?: string;
    /** The textarea element, for a parent that needs its caret, selection or measured height. */
    element?: HTMLTextAreaElement;
    /** Class on the frame; the textarea inside takes none. */
    class?: string;
    /** DOM id of the textarea. */
    id?: string;
    /** Marker the onboarding tour targets. */
    "data-tour"?: string;
    /** Test hook on the textarea. */
    "data-testid"?: string;
    /** Accessible name of the textarea. */
    "aria-label"?: string;
    /** Marks the content as failing validation. */
    "aria-invalid"?: "true" | "false";
    /** Hint shown while the textarea is empty. */
    placeholder?: string;
    /** Whether the text is shown but not editable. */
    readonly?: boolean;
    /** Whether the textarea refuses input and focus. */
    disabled?: boolean;
    /** Visible line count. */
    rows?: number;
    /** Runs when a key goes down in the textarea. */
    onkeydown?: (event: TextareaEvent<KeyboardEvent>) => void;
    /** Runs on every edit to the text. */
    oninput?: (event: TextareaEvent<Event>) => void;
    /** Runs when an edit is committed on blur. */
    onchange?: (event: TextareaEvent<Event>) => void;
    /** Runs when the textarea takes focus. */
    onfocus?: (event: TextareaEvent<FocusEvent>) => void;
  }
</script>

<script lang="ts">
  import { scrollFade } from "./scrollFade";

  let {
    value = $bindable(),
    element = $bindable(),
    class: frameClass,
    ...rest
  }: TextBoxProps = $props();
</script>

<!-- The frame draws the border, fill and focus ring and never scrolls; the textarea inside scrolls and
     carries the fade mask, so a fade at a scrolled edge dims the text and leaves the frame solid. -->
<div class={["sc-textbox", frameClass]}>
  <textarea bind:this={element} bind:value use:scrollFade {...rest}></textarea>
</div>

<style lang="scss">
  .sc-textbox {
    display: flex;
    box-sizing: border-box;
    min-width: 0;
    border: 1px solid var(--border-field);
    border-radius: var(--radius-1);
    background: var(--surface-overlay);
  }
  // The frame shows the keyboard focus ring the bare field rule would draw on the textarea.
  .sc-textbox:has(textarea:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  // Same disabled look as the bare field rule.
  .sc-textbox:has(textarea:disabled) {
    opacity: 0.5;
  }
  .sc-textbox textarea {
    flex: 1 1 auto;
    min-width: 0;
    // Height is the only axis a user resizes: the frame is as wide as its container.
    resize: vertical;
    border: none;
    border-radius: inherit;
    background: transparent;
  }
  .sc-textbox textarea:focus-visible {
    outline: none;
  }
</style>
