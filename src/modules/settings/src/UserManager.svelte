<script lang="ts">
  import { tick } from "svelte";
  import { getAppContext, confirmDialog, LiveRegion, PasswordField, escapeCoordinator, escapeWithin, ESCAPE_PRIORITY } from "@shadowcat/ui-kit";
  import { listUsers, createUser, deleteUser, resetUserPassword, type ServerUser } from "@shadowcat/core";

  // Server-administration surface: creating accounts and listing them are both
  // gated on ServerRole::Admin server-side. Rendering is gated on `serverRole`
  // (never `role` — a world GM is not a server admin), which is advisory only.
  const { t, serverRole, selfId } = getAppContext();

  let users = $state<ServerUser[]>([]);
  let loaded = $state(false);
  let username = $state("");
  let password = $state("");
  let makeAdmin = $state(false);
  // The floor the form shows beside the password field; the server enforces the real one.
  const minLength = $derived(makeAdmin ? 12 : 8);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let created = $state<string | null>(null);
  let deleteError = $state<string | null>(null);
  // The account whose reset field is open, if any; one at a time.
  let resetting = $state<ServerUser | null>(null);
  let resetPassword = $state("");
  /** The open reset form. */
  let resetFormEl = $state<HTMLElement | null>(null);

  // The reset form closes on Escape from inside it or from the window that holds it, before the
  // window itself does.
  $effect(() => {
    if (!resetting) return;
    return escapeCoordinator.register(
      ESCAPE_PRIORITY.OVERLAY,
      () => {
        if (resetting) toggleReset(resetting);
      },
      escapeWithin(() => resetFormEl),
    );
  });
  let resetError = $state<string | null>(null);
  // The username of the account whose password was just changed.
  let resetDone = $state<string | null>(null);
  // The floor shown beside the reset field; the server enforces the real one for the target's tier.
  const resetMinLength = $derived(resetting?.server_role === "admin" ? 12 : 8);
  // The text the live region announces; written when a result arrives so assistive technology
  // reads it once (the visible status lines carry no live-region attributes).
  let announcement = $state("");
  // The created-account notice; scrolled into view so the result is not left
  // below the fold of a long user list.
  let createdEl = $state<HTMLElement | null>(null);

  $effect(() => {
    if (created && createdEl) createdEl.scrollIntoView({ block: "nearest" });
  });

  /**
   * Deletes user `u` after an explicit confirm dialog, then reloads the user list.
   * Reports failure on its OWN channel, `deleteError` — kept separate from
   * `load()`'s and `submit()`'s shared `error`, so a failed delete never
   * gets papered over by (or itself clears) an unrelated create/load
   * failure still worth showing. Declining the confirm is a true no-op:
   * every state field is left untouched.
   * @param u The user row to delete; only `id`/`username` are read.
   * @returns Resolves once `deleteError`/`users` (via `load()`) reflect the
   *   outcome; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to each row's delete button
   * declare const user: ServerUser;
   * await removeUser(user);
   * ```
   */
  async function removeUser(u: ServerUser): Promise<void> {
    const confirmed = await confirmDialog(
      { t },
      {
        titleKey: "settings.users.deleteTitle",
        messageKey: "settings.users.deleteConfirm",
        messageParams: { username: u.username },
        confirmLabelKey: "settings.users.delete",
        cancelLabelKey: "settings.users.cancel",
        danger: true,
      },
    );
    if (!confirmed) return;
    busy = true;
    deleteError = null;
    // Flush the cleared text first so a repeated failure re-announces.
    announcement = "";
    await tick();
    try {
      await deleteUser(u.id);
      if (resetting?.id === u.id) toggleReset(u);
      await load();
    } catch (e) {
      deleteError = e instanceof Error ? e.message : String(e);
      announcement = t("settings.users.deleteError", { message: deleteError });
    } finally {
      busy = false;
    }
  }

  /**
   * Opens the reset field for `u`, or closes it when it is already open for `u`. Switching rows
   * drops the typed text and any earlier outcome.
   * @param u The account row whose button was pressed.
   * @example
   * ```
   * // private function; not part of the public API — wired to each row's Reset password button
   * declare const user: ServerUser;
   * toggleReset(user);
   * ```
   */
  function toggleReset(u: ServerUser): void {
    resetting = resetting?.id === u.id ? null : u;
    resetPassword = "";
    resetError = null;
    resetDone = null;
  }

  /**
   * Sets the open account's password. On refusal the server's rule text shows and the typed value
   * stays; on success the field is emptied and the notice says the account must sign in again.
   * The password is only ever held in `resetPassword` and sent once.
   * @param e The form's submit event; only `preventDefault` is used.
   * @returns Resolves once `resetError`/`resetDone` reflect the outcome; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to the reset form's onsubmit
   * declare const submitEvent: SubmitEvent;
   * await submitReset(submitEvent);
   * ```
   */
  async function submitReset(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    if (!resetting) return;
    const target = resetting;
    busy = true;
    resetError = null;
    resetDone = null;
    // Flush the cleared text first so a repeated result re-announces.
    announcement = "";
    await tick();
    try {
      await resetUserPassword(target.id, resetPassword);
      resetPassword = "";
      resetDone = target.username;
      announcement = t("settings.users.passwordChanged", { username: target.username });
    } catch (err) {
      resetError = err instanceof Error ? err.message : String(err);
      announcement = t("settings.users.resetError", { message: resetError });
    } finally {
      busy = false;
    }
  }

  /**
   * Loads the full user list. A single read, unlike `InviteManager.refresh`
   * and `ModuleManager.load`'s independent pairs — there is no
   * partial-result question here: the one call either replaces `users`
   * wholesale or leaves it at its prior value while `error` reports why.
   * @returns Resolves once `users`/`error`/`loaded` reflect the outcome;
   *   never rejects.
   * @example
   * ```
   * // private function; not part of the public API — invoked at mount (admin only)
   * // and after create/delete
   * await load();
   * ```
   */
  async function load(): Promise<void> {
    error = null;
    try {
      users = await listUsers();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      announcement = t("settings.users.error", { message: error });
    } finally {
      loaded = true;
    }
  }
  if (serverRole === "admin") void load();

  /**
   * Creates a user account, then reloads the user list. On SUCCESS, clears
   * `username`/`password`/`makeAdmin` from component state immediately after
   * the request resolves — none is needed again client-side. On FAILURE
   * (the `catch`), none of the three is cleared: the form keeps whatever the
   * admin typed, including the plaintext password, so a rejected submit
   * (e.g. a duplicate username) doesn't force retyping it. Clearing a
   * `$state` field only drops THIS component's own reference to the string;
   * it does not guarantee the value is unrecoverable from the JS runtime's
   * memory (strings are immutable, and the prior value may live until GC) —
   * treat this as removing it from the rendered/bound surface, not as a
   * secure-erase guarantee.
   * @param e The form's submit event; only `preventDefault` is used.
   * @returns Resolves once `created`/`error`/`users` (via `load()`) reflect
   *   the outcome; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to the create-user form's onsubmit;
   * // reads username/password/makeAdmin from component state, not from this event
   * declare const submitEvent: SubmitEvent;
   * await submit(submitEvent);
   * ```
   */
  async function submit(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    busy = true;
    error = null;
    created = null;
    // The cleared text is flushed to the region before the result is written, so an identical
    // result is a change and is announced again.
    announcement = "";
    await tick();
    try {
      const user = await createUser({
        username,
        password,
        serverRole: makeAdmin ? "admin" : "user",
      });
      created = user.username;
      announcement = t("settings.users.created", { username: created });
      // Success path only — see this function's JSDoc for what a rejected
      // submit leaves in place.
      username = "";
      password = "";
      makeAdmin = false;
      await load();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      announcement = t("settings.users.error", { message: error });
    } finally {
      busy = false;
    }
  }
</script>

{#if serverRole === "admin"}
  <section class="user-manager">
    <h3 class="section-title">{t("settings.users.title")}</h3>
    <LiveRegion message={announcement} />
    <form onsubmit={submit}>
      <label>
        {t("settings.users.username")}
        <input bind:value={username} autocomplete="off" required />
      </label>
      <PasswordField
        bind:value={password}
        label={t("settings.users.password")}
        autocomplete="new-password"
        required
        describedBy="user-manager-password-rule"
      />
      <p class="rule" id="user-manager-password-rule">{t("common.passwordRule", { min: minLength })}</p>
      <label class="inline">
        <input type="checkbox" bind:checked={makeAdmin} />
        {t("settings.users.makeAdmin")}
      </label>
      <button type="submit" class="btn-primary" disabled={busy}>{t("settings.users.create")}</button>
    </form>
    {#if created}
      <p class="ok" data-private bind:this={createdEl}>{t("settings.users.created", { username: created })}</p>
    {/if}
    {#if error}
      <p class="error">{t("settings.users.error", { message: error })}</p>
    {/if}
    {#if deleteError}
      <p class="error">{t("settings.users.deleteError", { message: deleteError })}</p>
    {/if}
    {#if !loaded}
      <p>{t("settings.users.loading")}</p>
    {:else}
      <ul data-private>
        {#each users as u (u.id)}
          <li>
            <span>{u.username} <span class="tier">{u.server_role}</span></span>
            {#if u.id !== selfId}
              <span class="actions">
                <button onclick={() => toggleReset(u)} disabled={busy}>
                  {t("settings.users.resetPassword")}
                </button>
                <button class="btn-danger" onclick={() => removeUser(u)} disabled={busy}>
                  {t("settings.users.delete")}
                </button>
              </span>
            {/if}
            {#if resetting?.id === u.id}
              <form onsubmit={submitReset} bind:this={resetFormEl}>
                <PasswordField
                  bind:value={resetPassword}
                  label={t("settings.users.newPasswordFor", { username: u.username })}
                  autocomplete="new-password"
                  required
                  describedBy="user-manager-reset-rule"
                />
                <p class="rule" id="user-manager-reset-rule">{t("common.passwordRule", { min: resetMinLength })}</p>
                <button type="submit" class="btn-primary" disabled={busy}>{t("settings.users.savePassword")}</button>
              </form>
              {#if resetError}
                <p class="error">{t("settings.users.resetError", { message: resetError })}</p>
              {/if}
              {#if resetDone}
                <p class="ok">{t("settings.users.passwordChanged", { username: resetDone })}</p>
              {/if}
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}

<style lang="scss">
  .user-manager {
    display: grid;
    gap: var(--gap-row);
  }
  p {
    margin: 0;
  }
  form {
    display: grid;
    gap: var(--gap-row);
  }
  li form {
    flex-basis: 100%;
  }
  .inline {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
  }
  .error {
    color: var(--danger);
  }
  .rule {
    color: var(--text-muted);
    font-size: var(--font-size-sm);
  }
  .tier {
    color: var(--text-muted);
  }
  .actions {
    display: flex;
    gap: var(--gap-group);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--gap-row);
  }
  li {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
    align-items: center;
    justify-content: space-between;
  }
  @media (pointer: fine) {
    input:where(:not([type="checkbox"], [type="radio"])),
    button {
      min-height: 32px;
    }
  }
  input[type="checkbox"] {
    min-width: 36px;
    min-height: 36px;
  }
  @media (pointer: coarse) {
    button {
      min-height: var(--input-height-coarse);
    }
    input[type="checkbox"] {
      min-width: var(--input-height-coarse);
      min-height: var(--input-height-coarse);
    }
  }
</style>
