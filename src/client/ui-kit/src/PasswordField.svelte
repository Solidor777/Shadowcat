<script lang="ts">
  // Labelled password input with an icon button inside the input's box that reveals the typed
  // text, so a user on a touch keyboard can check what they entered. The toggle is outside the
  // <label> so pressing it never counts as a label click, and it is type="button" so it never
  // submits the form.
  import { t } from "./i18n.svelte";
  import Icon from "./Icon.svelte";
  import { ICONS } from "./icons";

  let {
    value = $bindable(""),
    label,
    autocomplete,
    id,
    required = false,
    describedBy,
  }: {
    /** The typed password; bindable. */
    value?: string;
    /** Visible label text, already translated. */
    label: string;
    /** The HTML autocomplete token (`current-password` or `new-password`). */
    autocomplete: "current-password" | "new-password";
    /** Optional input id; a unique id is generated when omitted. */
    id?: string;
    /** Whether the browser requires a value before submit. */
    required?: boolean;
    /** Ids of the elements that describe the input (a rule line, a field message), space-separated. */
    describedBy?: string;
  } = $props();

  /** Generated fallback id, unique per component instance. */
  const uid = $props.id();
  /** The id the label and input share. */
  const inputId = $derived(id ?? `password-${uid}`);
  /** True while the text is revealed. */
  let revealed = $state(false);
  /** The toggle's accessible name: the action it performs. */
  const toggleText = $derived(revealed ? t("common.hidePassword") : t("common.showPassword"));
</script>

<div class="password-field">
  <label for={inputId}>{label}</label>
  <div class="box">
    <input
      id={inputId}
      type={revealed ? "text" : "password"}
      data-private
      bind:value
      {autocomplete}
      {required}
      aria-describedby={describedBy}
    />
    <button
      type="button"
      class="btn-ghost toggle"
      aria-label={toggleText}
      aria-pressed={revealed}
      onclick={() => (revealed = !revealed)}
    ><Icon svg={revealed ? ICONS.eyeSlash : ICONS.eye} /></button>
  </div>
</div>

<style lang="scss">
  .password-field {
    display: grid;
    gap: var(--gap-group);
  }
  label {
    color: var(--text-muted);
    font-size: var(--font-size-sm);
  }
  /* The input fills the box; its end padding reserves the room the overlaid toggle occupies. */
  .box {
    position: relative;
    display: block;
  }
  input {
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    padding-inline-end: var(--input-height-coarse);
  }
  .toggle {
    position: absolute;
    inset-block: 0;
    inset-inline-end: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 32px;
    color: var(--text-muted);
  }
  @media (pointer: fine) {
    input:where(:not([type="checkbox"], [type="radio"])),
    .toggle {
      min-height: 32px;
    }
  }
  @media (pointer: coarse) {
    input:where(:not([type="checkbox"], [type="radio"])),
    .toggle {
      min-height: var(--input-height-coarse);
    }
    .toggle {
      min-width: var(--input-height-coarse);
    }
  }
</style>
