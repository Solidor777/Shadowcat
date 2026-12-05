<script lang="ts">
  import { login } from "../entryApi";
  import { onMount } from "svelte";
  import { t, PasswordField, deviceClass } from "@shadowcat/ui-kit";

  let {
    onAuthed,
  }: {
    /** Invoked after a successful login; `Entry.afterLogin` awaits the shell's own identity
     * confirmation before advancing past this view, not this callback's return value. */
    onAuthed: () => void;
  } = $props();
  let username = $state("");
  let password = $state("");
  let error = $state(false);
  let busy = $state(false);
  /** The username input, focused on arrival so a keyboard user can type at once. */
  let usernameEl = $state<HTMLInputElement | null>(null);

  // A touch device would open its on-screen keyboard over the card, so only a mouse-and-keyboard
  // device (`deviceClass() === "pc"`) gets the initial focus.
  onMount(() => {
    if (deviceClass() === "pc") usernameEl?.focus();
  });

  /**
   * Handle the login form submit: authenticate, then notify the parent on
   * success or show an inline error on failure.
   * @param e The form's submit event.
   * @example
   * ```
   * // module-private; not part of the public API — bound to <form onsubmit>
   * declare const event: SubmitEvent;
   * submit(event);
   * ```
   */
  async function submit(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    error = false;
    const ok = await login(username, password);
    busy = false;
    if (ok) onAuthed();
    else error = true;
  }
</script>

<main class="entry">
  <h1>{t("login.title")}</h1>
  <form onsubmit={submit}>
    <label>{t("common.username")} <input bind:this={usernameEl} bind:value={username} autocomplete="username" /></label>
    <PasswordField bind:value={password} label={t("common.password")} autocomplete="current-password" />
    <div class="error-slot">
      {#if error}<p role="alert">{t("login.error")}</p>{/if}
    </div>
    <button type="submit" class="btn-primary" disabled={busy}>{t("login.submit")}</button>
  </form>
</main>

<style lang="scss">
  .entry {
    max-width: 22rem;
    width: 100%;
    margin: 0;
    display: grid;
    gap: var(--space-4);
    padding: var(--space-6);
    background: var(--surface-raised);
    border: 1px solid var(--border);
    border-radius: var(--radius-2);
  }
  form {
    display: grid;
    gap: var(--gap-row);
  }
  /* Reserves one text line so showing the error does not shift the submit button. */
  .error-slot {
    min-height: 1lh;
    p {
      margin: 0;
    }
  }
  label {
    display: grid;
    gap: var(--gap-group);
    color: var(--text-muted);
    font-size: var(--font-size-sm);
  }
</style>
