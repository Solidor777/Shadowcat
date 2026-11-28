<script lang="ts">
  import { setup } from "../entryApi";
  import { t, PasswordField } from "@shadowcat/ui-kit";

  let {
    onDone,
  }: {
    /** Invoked once the first admin account is bootstrapped; `Entry` advances to `login`. */
    onDone: () => void;
  } = $props();
  let username = $state("");
  let password = $state("");
  let token = $state("");
  let error = $state("");
  let busy = $state(false);
  /** The submit button, scrolled into view when a field gains focus. */
  let submitButton: HTMLButtonElement | undefined = $state();

  /**
   * Scroll the submit button into view after a field gains focus, because an on-screen keyboard
   * can leave it below the visible area and focusing a field alone does not scroll to it. Runs
   * on the next animation frame so the keyboard has resized the viewport first.
   * @example
   * ```
   * // module-private; bound to the form's focusin event
   * revealSubmit();
   * ```
   */
  function revealSubmit(): void {
    requestAnimationFrame(() => submitButton?.scrollIntoView({ block: "nearest" }));
  }

  /**
   * Handle the setup form submit: bootstrap the first admin account, then
   * advance on success or show an inline error on failure — a 403 (bad or
   * missing setup token) gets a distinct message from any other failure.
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
    error = "";
    const { ok, status } = await setup(username, password, token || undefined);
    busy = false;
    if (ok) onDone();
    else error = status === 403 ? t("setup.errorToken") : t("setup.errorGeneric", { status });
  }
</script>

<main class="entry">
  <h1>{t("setup.title")}</h1>
  <form onsubmit={submit} onfocusin={revealSubmit}>
    <label>{t("common.username")} <input bind:value={username} autocomplete="username" /></label>
    <PasswordField bind:value={password} label={t("common.password")} autocomplete="new-password" />
    <label>{t("setup.token")} <input bind:value={token} /></label>
    {#if error}<p role="alert">{error}</p>{/if}
    <button type="submit" class="btn-primary" disabled={busy} bind:this={submitButton}>{t("setup.submit")}</button>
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
    padding-bottom: calc(var(--space-6) + env(keyboard-inset-height, 0px));
    background: var(--surface-raised);
    border: 1px solid var(--border);
    border-radius: var(--radius-2);
  }
  form {
    display: grid;
    gap: var(--gap-row);
  }
  label {
    display: grid;
    gap: var(--gap-group);
    color: var(--text-muted);
    font-size: var(--font-size-sm);
  }
</style>
