<script lang="ts">
  import { setup } from "../entryApi";
  import { t, PasswordField, disabledReason, longPressLabel } from "@shadowcat/ui-kit";

  /** Shortest admin password the server accepts; the server stays the authority and this only drives the form's own messages.
   * Same value as the server's `MIN_ADMIN_PASSWORD_LEN`; change them together. */
  const MIN_ADMIN_PASSWORD_LENGTH = 12;

  let {
    onDone,
  }: {
    /** Invoked once the first admin account is bootstrapped; `Entry` advances to `login`. */
    onDone: () => void;
  } = $props();
  let username = $state("");
  let password = $state("");
  let confirm = $state("");
  let token = $state("");
  let error = $state("");
  /** The server's username message from the last refused submit, and the username it was refused for. */
  let usernameError = $state({ message: "", forValue: "" });
  /** Whether the password is long enough for an admin account. */
  const longEnough = $derived(password.length >= MIN_ADMIN_PASSWORD_LENGTH);
  /** The message under Password: "Too short" once something is typed and it is under the floor. */
  const passwordMessage = $derived(password.length > 0 && !longEnough ? t("common.passwordTooShort") : "");
  /** The message under Confirm password: shown once something is typed and it differs. */
  const confirmMessage = $derived(confirm.length > 0 && confirm !== password ? t("common.passwordMismatch") : "");
  /** The message under Username: the server's, while the refused name is still the one typed. */
  const usernameMessage = $derived(usernameError.forValue === username ? usernameError.message : "");
  /** The reason Create admin is unavailable, or an empty string when it is available. */
  const submitReason = $derived(
    !longEnough
      ? t("setup.reasonShort", { min: MIN_ADMIN_PASSWORD_LENGTH })
      : confirm !== password
        ? t("setup.reasonMismatch")
        : "",
  );
  /** Element id of the rule line under Password. */
  const ruleId = "setup-password-rule";
  /** Element id of the message under Username. */
  const usernameMessageId = "setup-username-message";
  /** Element id of the message under Password. */
  const passwordMessageId = "setup-password-message";
  /** Element id of the message under Confirm password. */
  const confirmMessageId = "setup-confirm-message";
  let busy = $state(false);
  /** Whether a field of the form has had focus; the on-screen keyboard is then assumed to have been up. It never resets: collapsing the trailing room on blur would move the submit button during the press that blurs the field. */
  let typing = $state(false);

  /**
   * Scroll a field that gained focus to the top of the view, so it sits above an on-screen
   * keyboard, which covers the lower part of the screen and does not move a focused field up by
   * itself. Runs on the next animation frame so the keyboard has resized the viewport first.
   * The submit button, a short way below the last field, stays inside the same band. Only text
   * inputs scroll; a button that takes focus on press must not move under the tap.
   * @param event The form's focusin event.
   * @example
   * ```
   * // module-private; bound to the form's focusin event
   * declare const event: FocusEvent;
   * revealField(event);
   * ```
   */
  function revealField(event: FocusEvent): void {
    const field = event.target;
    // A button takes focus on press; scrolling then would move it out from under the tap.
    if (!(field instanceof HTMLInputElement)) return;
    typing = true;
    requestAnimationFrame(() => field.scrollIntoView({ block: "start" }));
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
    if (submitReason) return;
    busy = true;
    error = "";
    const { ok, status, field, message } = await setup(username, password, token || undefined);
    busy = false;
    if (ok) onDone();
    else if (field === "username" && message) usernameError = { message, forValue: username };
    else if (field === "password" && message) error = message;
    else error = status === 403 ? t("setup.errorToken") : t("setup.errorGeneric", { status });
  }
</script>

<main class="entry" class:typing>
  <h1>{t("setup.title")}</h1>
  <form onsubmit={submit} onfocusin={revealField}>
    <label
      >{t("common.username")}
      <input
        bind:value={username}
        autocomplete="username"
        aria-describedby={usernameMessage ? usernameMessageId : undefined}
      /></label
    >
    {#if usernameMessage}<p class="field-message" id={usernameMessageId}>{usernameMessage}</p>{/if}
    <PasswordField
      bind:value={password}
      label={t("common.password")}
      autocomplete="new-password"
      describedBy={passwordMessage ? `${ruleId} ${passwordMessageId}` : ruleId}
    />
    <p class="rule" id={ruleId}>{t("common.passwordRule", { min: MIN_ADMIN_PASSWORD_LENGTH })}</p>
    {#if passwordMessage}<p class="field-message" id={passwordMessageId}>{passwordMessage}</p>{/if}
    <PasswordField
      bind:value={confirm}
      label={t("setup.confirm")}
      autocomplete="new-password"
      describedBy={confirmMessage ? confirmMessageId : undefined}
    />
    {#if confirmMessage}<p class="field-message" id={confirmMessageId}>{confirmMessage}</p>{/if}
    <label>
      <span title={t("setup.tokenHint")} use:longPressLabel={{ label: t("setup.tokenHint") }}>{t("setup.token")}</span>
      <input bind:value={token} />
    </label>
    {#if error}<p role="alert">{error}</p>{/if}
    <button
      type="submit"
      class="btn-primary"
      disabled={busy}
      use:disabledReason={{ disabled: submitReason !== "", reason: submitReason }}
    >{t("setup.submit")}</button>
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
  /* Once a field has had focus on a touch screen the page gains a keyboard-height of trailing room, so
   * revealField can scroll the focused field to the top even when the card is shorter than the
   * view plus the keyboard. */
  @media (pointer: coarse) {
    .entry.typing {
      margin-bottom: 50dvh;
    }
  }
  form {
    display: grid;
    gap: var(--gap-row);
  }
  .rule,
  .field-message {
    margin: 0;
    font-size: var(--font-size-sm);
  }
  .rule {
    color: var(--text-muted);
  }
  .field-message {
    color: var(--danger);
  }
  label {
    display: grid;
    gap: var(--gap-group);
    color: var(--text-muted);
    font-size: var(--font-size-sm);
  }
</style>
