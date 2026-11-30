<script lang="ts">
  // Labelled password input with a button that reveals the typed text, so a user on a touch
  // keyboard can check what they entered. The toggle is outside the <label> so pressing it
  // never counts as a label click, and it is type="button" so it never submits the form.
  import { t } from "./i18n.svelte";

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
  /** The toggle's text, which is also its accessible name: the action it performs. */
  const toggleText = $derived(revealed ? t("common.hidePassword") : t("common.showPassword"));
</script>

<div class="password-field">
  <label for={inputId}>{label}</label>
  <div class="row">
    <input
      id={inputId}
      type={revealed ? "text" : "password"}
      bind:value
      {autocomplete}
      {required}
      aria-describedby={describedBy}
    />
    <button
      type="button"
      class="btn-ghost toggle"
      onclick={() => (revealed = !revealed)}
    >{toggleText}</button>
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
  .row {
    display: flex;
    gap: var(--gap-group);
    align-items: stretch;
  }
  input {
    flex: 1;
    min-width: 0;
  }
  @media (pointer: fine) {
    input,
    .toggle {
      min-height: 32px;
    }
  }
  @media (pointer: coarse) {
    input,
    .toggle {
      min-height: var(--input-height-coarse);
    }
    .toggle {
      min-width: var(--input-height-coarse);
    }
  }
</style>
