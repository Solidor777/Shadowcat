<script lang="ts">
  import { getConfig, getMe } from "./entryApi";
  import type { TlsStatus } from "@shadowcat/types";
  import HttpsNotice from "./views/HttpsNotice.svelte";
  import Setup from "./views/Setup.svelte";
  import Login from "./views/Login.svelte";
  import Welcome from "./views/Welcome.svelte";
  import WorldSelect from "./views/WorldSelect.svelte";
  import EntryBrand from "./EntryBrand.svelte";
  import { t } from "@shadowcat/ui-kit";

  // The pre-world flow is a self-contained package: the shell hands us callbacks
  // and we own the setup -> login -> world-select progression. Step is local state
  // (not the shell route), so a replacement entry package is a drop-in swap.
  let { onAuthenticated, onEnterWorld }: {
    /** Resolves true once the shell has the authenticated identity, false if the
     *  post-login identity fetch failed (entry then returns to login, not worlds). */
    onAuthenticated: () => boolean | Promise<boolean>;
    /** Invoked once `WorldSelect` (or a redeemed invite) picks a world; the shell owns
     * entering it and never returns control to this package for that world session. */
    onEnterWorld: (worldId: string) => void;
  } = $props();

  /** The pre-world flow's local progression, entirely internal to this package — never the
   * shell's hash route (see the module-level comment above `onAuthenticated`/`onEnterWorld`). */
  type Step = "loading" | "setup" | "welcome" | "login" | "worlds";
  let step = $state<Step>("loading");
  /** The server's tour switch; the welcome screen after Setup shows only while it is on. */
  let onboardingEnabled = $state(true);
  /** The server's published TLS status; `null` until `getConfig` resolves (or when it fails). */
  let tls = $state<TlsStatus | null>(null);

  /**
   * Decide which entry step to render on load: `setup` when the server has
   * no admin yet, `worlds` when an identity probe finds an authenticated
   * session, else `login`. A transient probe failure (network error, or a
   * non-2xx other than 401) falls to `login` rather than leaving the view on
   * `loading`.
   * @example
   * ```
   * // module-private; not part of the public API — invoked once at mount
   * decideStart();
   * ```
   */
  async function decideStart() {
    try {
      const cfg = await getConfig();
      tls = cfg.tls;
      onboardingEnabled = cfg.onboardingEnabled;
      if (!cfg.initialized) {
        step = "setup";
        return;
      }
      const me = await getMe();
      step = me ? "worlds" : "login";
    } catch {
      // A transient backend failure must not wedge entry on "loading"; fall to login.
      step = "login";
    }
  }
  decideStart();

  /**
   * Advance out of `login` once the shell has confirmed the session: `worlds`
   * on success, back to `login` on a failed identity fetch — a transient
   * failure must not strand the caller on a world-select it can't use.
   * @example
   * ```
   * // module-private; not part of the public API — passed to <Login onAuthed>
   * afterLogin();
   * ```
   */
  async function afterLogin() {
    // Awaiting onAuthenticated lets the shell fetch identity and apply saved
    // session state (locale) before world-select renders.
    step = (await onAuthenticated()) ? "worlds" : "login";
  }
</script>

<div class="entry-shell">
  <EntryBrand />
  {#if step === "setup"}
    <Setup onDone={() => (step = onboardingEnabled ? "welcome" : "login")} />
    {#if tls}<HttpsNotice {tls} />{/if}
  {:else if step === "welcome"}
    <Welcome onContinue={() => (step = "login")} />
  {:else if step === "login"}
    <Login onAuthed={afterLogin} />
    {#if tls}<HttpsNotice {tls} />{/if}
  {:else if step === "worlds"}
    <WorldSelect onEnter={onEnterWorld} />
  {:else}
    <main class="entry loading" aria-busy="true">
      <p class="connecting" role="status">{t("entry.loading")}</p>
    </main>
  {/if}
</div>

<style lang="scss">
  .entry-shell {
    min-height: 100dvh;
    display: grid;
    /* One track that may shrink below its content, so a view's width: 100% fills up to its max-width. */
    grid-template-columns: minmax(0, 1fr);
    align-content: center;
    justify-items: center;
    gap: var(--gap-section);
    padding: var(--space-6) var(--space-4);
  }
  /* Reserves the login card's box while the start step is decided, so the card replacing it does not
   * move the brand block above it (the shell centres its stack, so a height difference moves the
   * brand block by half of it). The recipe matches Login's `.entry`; the min-height equals the
   * login card's content height (title, two fields, error slot, button) as rendered. A coarse
   * pointer lifts the fields and the button to the touch-target height, so the card is taller
   * there. */
  .entry.loading {
    max-width: 22rem;
    width: 100%;
    margin: 0;
    box-sizing: border-box;
    min-height: 22.825rem;
    padding: var(--space-6);
    background: var(--surface-raised);
    border: 1px solid var(--border);
    border-radius: var(--radius-2);
    @media (pointer: coarse) {
      min-height: 23.64rem;
    }
  }
  .connecting {
    margin: 0;
    color: var(--text-muted);
  }
</style>