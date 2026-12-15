<script lang="ts">
  import { tick } from "svelte";
  import {
    getAppContext,
    confirmDialog,
    EmptyState,
    LiveRegion,
    Select,
    TextBox,
    copyText,
  } from "@shadowcat/ui-kit";
  import {
    createWorldInvite,
    listWorldInvites,
    revokeWorldInvite,
    listWorldMembers,
    listUsers,
    setWorldMemberRole,
    removeWorldMember,
    type InviteEntry,
    type ServerUser,
    type WorldMember,
  } from "@shadowcat/core";

  /** The world tier's closed role set, mirroring the server's `WorldRole`.
   * Structurally assignable to it — a server-tier value is not expressible. */
  type WorldRole = "player" | "spectator" | "gm";

  // GM surface: mint a single-use invite, hand the code to the player out of
  // band, revoke it if it goes astray. A GM who is not a server admin never names
  // an account — the server does not tell a GM which accounts exist, and naming
  // one would make the membership route a username-existence oracle — so the
  // invited user redeems the code from their own session. A server admin already
  // sees every account (`listUsers`), so only an admin is offered adding an
  // existing account to the world directly. Any GM may change a member's role or
  // remove a member; the server refuses to demote or remove the last GM.
  const { t, role, serverRole, world, notify } = getAppContext();

  const ROLES: WorldRole[] = ["player", "spectator", "gm"];

  let worldRole = $state<WorldRole>("player");
  let busy = $state(false);
  let error = $state<string | null>(null);
  let invites = $state<InviteEntry[]>([]);
  let members = $state<WorldMember[]>([]);
  // Every server account, read only for a server admin; feeds the add-member picker.
  let accounts = $state<ServerUser[]>([]);
  let addUser = $state("");
  let addRole = $state<WorldRole>("player");
  // The accounts that are not yet members, in the order the server lists them.
  const nonMembers = $derived(accounts.filter((u) => !members.some((m) => m.user === u.id)));
  // The account the admin picked; empty until they pick one and again once the pick is no longer a non-member.
  const addTarget = $derived(nonMembers.some((u) => u.id === addUser) ? addUser : "");
  // True while an add is in flight, so a repeated click cannot send a second request.
  let adding = $state(false);
  // The role choices as translated names, shared by every role field.
  const roleOptions = $derived(ROLES.map((r) => ({ value: r, label: t(`role.${r}`) })));
  // The code is shown exactly once: the server stores only a hash of it, so it
  // is unrecoverable after this render.
  let minted = $state<string | null>(null);
  // The minted-result block; scrolled into view when a code appears so the
  // one-time code is not left below the fold.
  let resultEl = $state<HTMLElement | null>(null);
  // The code's read-only field; selected when the clipboard write fails so a manual copy is one gesture.
  let codeEl = $state<HTMLTextAreaElement | undefined>(undefined);
  // True after a failed copy; shows the manual-copy line.
  let copyFailed = $state(false);
  // The text the live region announces; written when a result arrives so assistive technology
  // reads it once (the visible status lines carry no live-region attributes).
  let announcement = $state("");

  $effect(() => {
    if (minted && resultEl) resultEl.scrollIntoView({ block: "nearest" });
  });

  /**
   * Shows an error and announces its text through the live region.
   * @param reason The caught value; an `Error`'s message is used, anything else is stringified.
   * @returns Nothing.
   * @example
   * ```
   * // private function; not part of the public API — called from each catch below
   * fail(new Error("offline"));
   * ```
   */
  function fail(reason: unknown): void {
    error = reason instanceof Error ? reason.message : String(reason);
    announcement = t("settings.invites.error", { message: error });
  }

  /**
   * Re-reads this GM's invite list and the world roster from the server. Not
   * `Promise.all`: `listWorldInvites`/`listWorldMembers` are independent
   * reads, and letting a failed roster read reject the pair would blank the
   * invite list along with it — losing the revoke buttons (an AFFORDANCE, not
   * just data) because an unrelated request failed. `Promise.allSettled`
   * applies each result independently — `invites`/`members` update only for
   * whichever read actually succeeded — and still reports the first
   * rejection via `error`, so a partial failure neither hides the surviving
   * half nor goes unreported.
   *
   * The roster must come from here, not from `AppContext.members`
   * (`ctx.members`): that `SvelteMap` is refreshed only on a WS (re)connect
   * Welcome (`WorldSession`'s `#onWelcome`), not
   * on each individual join — a seat added while this session's connection
   * stays open does not reach it until the next reconnect, and minting or
   * redeeming an invite does not itself trigger one. This surface needs the
   * live count on demand, not the last-reconnect snapshot.
   * @returns Resolves once `invites`/`members`/`error` reflect the outcome;
   *   never rejects.
   * @example
   * ```
   * // private function; not part of the public API — invoked after mint/revoke
   * // and from the manual "refresh" button
   * await refresh();
   * ```
   */
  async function refresh(): Promise<void> {
    const [gotInvites, gotMembers] = await Promise.allSettled([
      listWorldInvites(world),
      listWorldMembers(world),
    ]);
    if (gotInvites.status === "fulfilled") invites = gotInvites.value;
    if (gotMembers.status === "fulfilled") members = gotMembers.value;
    const failed = [gotInvites, gotMembers].find((r) => r.status === "rejected");
    if (failed) {
      const reason = (failed as PromiseRejectedResult).reason;
      fail(reason);
    }
  }
  if (role === "gm") void refresh();

  /**
   * Reads every account for the add-member picker. A failure shows the error and leaves the picker empty.
   * @returns Resolves once `accounts` reflects the outcome; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — invoked at mount for a server admin
   * await loadAccounts();
   * ```
   */
  async function loadAccounts(): Promise<void> {
    try {
      accounts = await listUsers();
    } catch (err) {
      fail(err);
    }
  }
  if (role === "gm" && serverRole === "admin") void loadAccounts();

  /**
   * Sets a member's world role, then re-reads the roster so a refused change leaves the true role
   * on screen. A refusal (the last GM demoting themselves) shows the server's text.
   * @param user The member's account id.
   * @param next The role to set.
   * @returns Resolves once the roster and `error` reflect the outcome; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to each member row's role select
   * await changeRole("u-2", "spectator");
   * ```
   */
  async function changeRole(user: string, next: WorldRole): Promise<void> {
    error = null;
    // Flush the cleared text first so a repeated failure re-announces.
    announcement = "";
    await tick();
    try {
      await setWorldMemberRole(world, user, next);
    } catch (err) {
      fail(err);
    }
    await refresh();
  }

  /**
   * Adds the picked account to this world at the picked role, then re-reads the roster.
   * @returns Resolves once the roster and `error` reflect the outcome; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to the Add member button
   * await addMember();
   * ```
   */
  async function addMember(): Promise<void> {
    if (addTarget === "" || adding) return;
    adding = true;
    const target = addTarget;
    // The pick is spent: the picker holds no account until the admin chooses another.
    addUser = "";
    try {
      await changeRole(target, addRole);
    } finally {
      adding = false;
    }
  }

  /**
   * Removes a member after a confirm dialog, then re-reads the roster. A refusal (the last GM)
   * shows the server's text and the row stays.
   * @param member The roster row to remove; only `user`/`username` are read.
   * @returns Resolves once the roster and `error` reflect the outcome; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to each member row's Remove button
   * declare const member: WorldMember;
   * await removeMember(member);
   * ```
   */
  async function removeMember(member: WorldMember): Promise<void> {
    const confirmed = await confirmDialog(
      { t },
      {
        titleKey: "settings.invites.removeTitle",
        messageKey: "settings.invites.removeConfirm",
        messageParams: { name: member.username },
        confirmLabelKey: "settings.invites.remove",
        cancelLabelKey: "settings.invites.cancel",
        danger: true,
      },
    );
    if (!confirmed) return;
    error = null;
    // Flush the cleared text first so a repeated failure re-announces.
    announcement = "";
    await tick();
    try {
      await removeWorldMember(world, member.user);
    } catch (err) {
      fail(err);
    }
    await refresh();
  }

  /**
   * Mints a single-use invite for `worldRole`, then refreshes the invite
   * list. `minted` is set from the response's `code` — the only point in
   * this component's life the plaintext code exists (see the `minted`
   * declaration above: only its hash is persisted).
   * @param e The form's submit event; only `preventDefault` is used. Omitted when the empty
   *   state's button calls it.
   * @returns Resolves once `minted`/`error`/`invites` reflect the outcome;
   *   never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to the mint form's onsubmit
   * declare const submitEvent: SubmitEvent;
   * await mint(submitEvent);
   * ```
   */
  async function mint(e?: SubmitEvent): Promise<void> {
    e?.preventDefault();
    busy = true;
    error = null;
    // The cleared text is flushed to the region before the result is written, so an identical
    // result is a change and is announced again.
    announcement = "";
    await tick();
    minted = null;
    copyFailed = false;
    try {
      minted = (await createWorldInvite(world, worldRole)).code;
      announcement = t("settings.invites.minted");
      await refresh();
    } catch (err) {
      fail(err);
    } finally {
      busy = false;
    }
  }

  /**
   * Copies the minted code with the shared `copyText` helper, which also works on plain-HTTP LAN
   * pages. Success is announced through the notification host; failure shows the manual-copy line
   * and selects the code field.
   * @returns Resolves once the outcome is shown; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to the Copy button
   * await copyCode();
   * ```
   */
  async function copyCode(): Promise<void> {
    if (minted === null) return;
    copyFailed = false;
    // Flush the cleared text first so a repeated copy failure re-announces.
    announcement = "";
    await tick();
    if (await copyText(minted)) {
      notify(t("settings.invites.copied"));
      return;
    }
    copyFailed = true;
    announcement = t("settings.invites.copyFailed");
    codeEl?.focus();
    codeEl?.select();
  }

  /**
   * Revokes invite `id`, then refreshes the invite list so its revoke button
   * disappears (`spent()` becomes `true` for it).
   * @param id The invite's `id` — not its code, which is never sent back to
   *   the server after minting.
   * @returns Resolves once `invites`/`error` reflect the outcome; never
   *   rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to each invite row's revoke button
   * declare const inviteId: string;
   * await revoke(inviteId);
   * ```
   */
  async function revoke(id: string): Promise<void> {
    error = null;
    // Flush the cleared text first so a repeated failure re-announces.
    announcement = "";
    await tick();
    try {
      await revokeWorldInvite(world, id);
      await refresh();
    } catch (err) {
      fail(err);
    }
  }

  /**
   * This invite's display status. Precedence — consumed, then revoked, then
   * expired, then active — matches the only order a real invite's fields can
   * be set in (a consumed or revoked row cannot un-consume/un-revoke).
   * Expiry here is a CLIENT-CLOCK GUESS (`Date.now()` against `expires_at`):
   * the server is the actual authority at redemption time, checking
   * `expires_at` against its OWN clock in one guarded UPDATE
   * (`SqliteRepository::consume_invite`), so a clock-skewed client can
   * label a row "active" moments before the server would refuse it, or
   * "expired" moments before the server would still accept it.
   *
   * Deliberately disagrees with `spent()` about what "expired" means: an
   * expired-but-unspent row is `"expired"` here yet `spent(i) === false`, so
   * its revoke button still renders in the template below
   * (`{#if !spent(invite)}`) — revoking an already-unusable code is harmless
   * and lets the GM prune it rather than wait on the server's own clock.
   * @param i The invite entry to describe.
   * @returns An i18n key naming this invite's current status.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the invite list's status span
   * declare const invite: InviteEntry;
   * status(invite);
   * ```
   */
  function status(i: InviteEntry): string {
    if (i.consumed_at !== null) return t("settings.invites.consumed");
    if (i.revoked_at !== null) return t("settings.invites.revoked");
    if (i.expires_at <= Date.now()) return t("settings.invites.expired");
    return t("settings.invites.active");
  }

  /**
   * Whether invite `i` can no longer be redeemed BY DESIGN — consumed or
   * revoked. Deliberately does NOT count expiry (see `status()`): the
   * template still renders a revoke button for an expired-but-unspent row,
   * letting a GM explicitly clear it instead of waiting on a redemption
   * attempt the server would reject anyway.
   * @param i The invite entry to check.
   * @returns `true` once consumed or revoked; `false` otherwise, including
   *   when merely expired.
   * @example
   * ```
   * // private function; not part of the public API — gates the revoke button in the invite list
   * declare const invite: InviteEntry;
   * spent(invite);
   * ```
   */
  function spent(i: InviteEntry): boolean {
    return i.consumed_at !== null || i.revoked_at !== null;
  }
</script>

{#if role === "gm"}
  <section class="invite-manager" data-tour="settings.invites">
    <h3 class="section-title">{t("settings.invites.title")}</h3>
    <LiveRegion message={announcement} />
    <form onsubmit={mint}>
      <div>
        {t("settings.invites.role")}
        <Select
          label={t("settings.invites.role")}
          options={roleOptions}
          value={worldRole}
          onchange={(next) => (worldRole = next as WorldRole)}
        />
      </div>
      <button type="submit" class="btn-primary" disabled={busy}>{t("settings.invites.mint")}</button>
    </form>
    {#if minted}
      <div class="result" bind:this={resultEl}>
        <p class="ok">{t("settings.invites.minted")}</p>
        <!-- A textarea wraps the 65-character code instead of clipping it;
             focusing selects it so the GM can copy without a clipboard API
             (plain-HTTP LAN has none). -->
        <TextBox
          class="code"
          readonly
          rows={3}
          aria-label={t("settings.invites.code")}
          value={minted}
          bind:element={codeEl}
          onfocus={(e) => e.currentTarget.select()}
        />
        <button type="button" onclick={copyCode}>{t("settings.invites.copy")}</button>
        {#if copyFailed}
          <p class="error">{t("settings.invites.copyFailed")}</p>
        {/if}
      </div>
    {/if}
    {#if error}
      <p class="error">{t("settings.invites.error", { message: error })}</p>
    {/if}
    <ul>
      {#each invites as invite (invite.id)}
        <li>
          <span>{invite.role} — {status(invite)}</span>
          {#if !spent(invite)}
            <button type="button" class="btn-danger" onclick={() => revoke(invite.id)}>
              {t("settings.invites.revoke")}
            </button>
          {/if}
        </li>
      {/each}
      {#if invites.length === 0}
        <li class="empty">
          <EmptyState
            icon="ticket"
            message={t("settings.invites.empty")}
            actionLabel={t("settings.invites.emptyAction")}
            onaction={() => {
              if (!busy) void mint();
            }}
          />
        </li>
      {/if}
    </ul>
    <h3 class="section-title">{t("settings.invites.members")}</h3>
    <!-- A redemption happens in the invitee's session, so nothing here can
         observe it: the GM re-reads on demand. -->
    <button type="button" onclick={async () => {
      // Flush the cleared text first so a repeated failure re-announces.
      announcement = "";
      await tick();
      await refresh();
    }}>{t("settings.invites.refresh")}</button>
    <ul>
      {#each members as member (member.user)}
        <li>
          <span>{member.username}</span>
          <Select
            label={t("settings.invites.memberRole", { name: member.username })}
            options={roleOptions}
            value={member.role}
            onchange={(next) => void changeRole(member.user, next as WorldRole)}
          />
          <button type="button" class="btn-danger" onclick={() => removeMember(member)}>
            {t("settings.invites.remove")}
          </button>
        </li>
      {/each}
    </ul>
    {#if serverRole === "admin"}
      <h3 class="section-title">{t("settings.invites.addMember")}</h3>
      <div class="add-member">
        <Select
          label={t("settings.invites.account")}
          options={nonMembers.map((u) => ({ value: u.id, label: u.username }))}
          value={addTarget}
          onchange={(next) => (addUser = next)}
        />
        <Select
          label={t("settings.invites.addRole")}
          options={roleOptions}
          value={addRole}
          onchange={(next) => (addRole = next as WorldRole)}
        />
        <button type="button" class="btn-primary" disabled={addTarget === "" || adding} onclick={addMember}>
          {t("settings.invites.addMember")}
        </button>
      </div>
    {/if}
  </section>
{/if}

<style lang="scss">
  .invite-manager {
    display: grid;
    gap: var(--gap-row);
    justify-items: start;
  }
  form {
    display: grid;
    gap: var(--gap-group);
    justify-items: start;
  }
  p {
    margin: 0;
  }
  .error {
    color: var(--danger);
  }
  .result {
    display: grid;
    gap: var(--gap-row);
    justify-self: stretch;
  }
  .result :global(.sc-textbox.code) {
    justify-self: stretch;
  }
  .result :global(.sc-textbox.code textarea) {
    font-family: var(--font-mono);
    overflow-wrap: anywhere;
  }
  .empty {
    justify-content: center;
  }
  .add-member {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
    align-items: center;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    justify-self: stretch;
    display: grid;
    gap: var(--gap-row);
  }
  li {
    display: flex;
    gap: var(--gap-group);
    align-items: center;
    justify-content: space-between;
  }
  @media (pointer: fine) {
    .result :global(.sc-textbox textarea),
    button {
      min-height: 32px;
    }
  }
</style>
