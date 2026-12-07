<script lang="ts">
  import { getAppContext } from "@shadowcat/ui-kit";
  import {
    listInstalledModules,
    getEnabledModules,
    setEnabledModules,
    checkSatisfiability,
    type InstalledModuleInfo,
    type ModuleManifest,
    type SatisfiabilityIssue,
  } from "@shadowcat/core";

  const { world, t, reconcileInstalledModules, moduleStatus, activeModuleManifests } =
    getAppContext();

  let installed = $state<InstalledModuleInfo[]>([]);
  let enabled = $state<Map<string, boolean>>(new Map());
  let loaded = $state(false);
  let saving = $state(false);
  let error = $state<string | null>(null);

  /** Problems with the currently checked set, recomputed on every toggle and after every load.
   * Advisory: the server re-checks `conflicts` on save and stays the authority. */
  const issues = $derived<SatisfiabilityIssue[]>(
    checkSatisfiability(
      [...enabled.keys()],
      installed.map((info) => ({ id: info.id, manifest: info.manifest as unknown as ModuleManifest })),
      activeModuleManifests(),
    ),
  );

  /**
   * The inline message for one satisfiability issue, naming both modules where there are two.
   * @param issue The problem to describe.
   * @returns The translated message.
   * @example
   * ```
   * // private function; not part of the public API — used for the issue list below
   * declare const issue: SatisfiabilityIssue;
   * issueMessage(issue);
   * ```
   */
  function issueMessage(issue: SatisfiabilityIssue): string {
    const label = (id: string): string => {
      const info = installed.find((i) => i.id === id);
      return info ? displayName(info) : id;
    };
    const key =
      issue.kind === "conflict"
        ? "settings.modules.conflict"
        : issue.kind === "dependency-unmet"
          ? "settings.modules.dependencyUnmet"
          : "settings.modules.contractUnmet";
    return t(key, { id: label(issue.moduleId), target: label(issue.target) });
  }

  /**
   * Display-only label: the manifest's author-declared `id`, falling back to
   * the install-folder id if the manifest omits one. Never used as a
   * toggle/save key — every call site (`checked`/`onchange`
   * below, and `save()`'s `[...enabled]`) keys on `info.id` (the install
   * folder id, server-guaranteed present) instead, because the server's
   * enabled-module set is keyed on THAT id, which the manifest's own
   * declared id may legitimately differ from or collide with another
   * module's.
   * @param info The installed module to label.
   * @returns The manifest's declared id if it is a string, else `info.id`.
   * @example
   * ```
   * // private function; not part of the public API — used for the checkbox's
   * // label/aria-label below
   * declare const info: InstalledModuleInfo;
   * displayName(info);
   * ```
   */
  function displayName(info: InstalledModuleInfo): string {
    const id = (info.manifest as {
      /** The manifest's own author-declared module id, read structurally since
       * `InstalledModuleInfo.manifest` is untyped JSON — see the function doc above for
       * why this is display-only and never a toggle/save key. */
      id?: unknown;
    }).id;
    return typeof id === "string" ? id : info.id;
  }

  /**
   * The engine range the manifest declares it needs (`engines.shadowcat`), for display next to
   * the server's `engine_compat_ok` verdict. The verdict itself is never recomputed here: the
   * server owns the semver match, and a second implementation could disagree on a range edge.
   * @param info The installed module.
   * @returns The declared range, or `null` when the manifest declares none.
   * @example
   * ```
   * // private function; not part of the public API — used for the incompatibility line below
   * declare const info: InstalledModuleInfo;
   * requiredEngineRange(info);
   * ```
   */
  function requiredEngineRange(info: InstalledModuleInfo): string | null {
    const range = (info.manifest as {
      /** The manifest's `engines` block, read structurally since `InstalledModuleInfo.manifest`
       * is untyped JSON. */
      engines?: {
        /** The semver range of server versions the module supports. */
        shadowcat?: unknown;
      };
    }).engines?.shadowcat;
    return typeof range === "string" ? range : null;
  }

  /**
   * Maps a module problem class to the i18n key of its status line.
   * @param status The problem class from `AppContext.moduleStatus`.
   * @returns The `settings.modules.*` key naming that problem.
   * @example
   * ```
   * // private function; not part of the public API — used for the status line below
   * statusKey("load-failed");
   * ```
   */
  function statusKey(status: "skipped-deps-unmet" | "failed" | "load-failed"): string {
    if (status === "load-failed") return "settings.modules.loadFailed";
    if (status === "skipped-deps-unmet") return "settings.modules.skippedDepsUnmet";
    return "settings.modules.activationFailed";
  }

  /**
   * Loads the installed-module catalog and this world's enabled set.
   * `listInstalledModules()` and `getEnabledModules(world)` are two
   * independent reads — like `InviteManager.refresh`'s pair — but this uses
   * `Promise.all`, not `allSettled`: if EITHER rejects, the destructuring
   * below never runs, so `installed` AND `enabled` both keep their empty
   * initial values even when the other read would have succeeded. `error`
   * is still set (the `catch`) and `loaded` still becomes `true` (the
   * `finally`), so the template's error paragraph renders below regardless —
   * this is a visible failure, not a silent one — but the checkbox list and
   * Save button fall back to the same "no modules installed" empty state
   * (`installed.length === 0` in the markup below) a genuinely empty world
   * would show, distinguished only by that separate error line.
   *
   * `Promise.all` is deliberate here, and must NOT be "harmonized" to
   * `InviteManager.refresh`'s `Promise.allSettled`. The two reads are
   * independent network calls but NOT independent state: `enabled` is the
   * payload `save()` sends as a whole-set replace
   * (`setEnabledModules(world, entries)`, below). Applying a successful
   * `listInstalledModules()` while `getEnabledModules(world)` failed would
   * render every checkbox UNCHECKED beside a live Save button — and one click
   * would persist that empty set, disabling every module in the world. Failing
   * both together is what keeps a half-known state off the screen; losing the
   * affordance is the cheaper half of that trade.
   *
   * `allSettled` is right in `InviteManager` for the opposite reason: its two
   * reads feed two INDEPENDENT displays, so a surviving half is honestly
   * renderable on its own. The difference is whether a partial result can be
   * shown without asserting something false.
   * @returns Resolves once `installed`/`enabled`/`error`/`loaded` reflect
   *   the outcome; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — invoked once at mount
   * await load();
   * ```
   */
  async function load(): Promise<void> {
    error = null;
    try {
      const [inst, en] = await Promise.all([listInstalledModules(), getEnabledModules(world)]);
      installed = inst;
      enabled = new Map(en.map((e) => [e.id, e.validators_enabled]));
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loaded = true;
    }
  }
  load();

  /**
   * Flips `id`'s LOCAL membership in `enabled` (not yet persisted — `save()`
   * sends the whole set). Assigns a new `Map` rather than mutating in place
   * so the `$state` reassignment is what triggers reactivity. A newly-enabled
   * module starts with `validators_enabled: false` — opting into sandboxed
   * validators is a separate, explicit act (`toggleValidators`).
   * @param id The module's install-folder id (`info.id`) — the same key
   *   space `save()` and the server's enabled-module set use.
   * @returns Nothing; reassigns `enabled` as a side effect.
   * @example
   * ```
   * // private function; not part of the public API — wired to each checkbox's onchange
   * declare const info: InstalledModuleInfo;
   * toggle(info.id);
   * ```
   */
  function toggle(id: string): void {
    const next = new Map(enabled);
    if (next.has(id)) next.delete(id);
    else next.set(id, false);
    enabled = next;
  }

  /**
   * Flips `id`'s locally-held `validators_enabled` bit (not yet persisted). A module not
   * currently enabled has no entry to flip — the checkbox rendering below only shows this
   * control for an enabled, validator-declaring module, so this is unreachable otherwise.
   * @param id The module's install-folder id.
   * @example
   * ```
   * // private function; not part of the public API — wired to the validators checkbox
   * toggleValidators("example-module");
   * ```
   */
  function toggleValidators(id: string): void {
    const next = new Map(enabled);
    const current = next.get(id);
    if (current === undefined) return;
    next.set(id, !current);
    enabled = next;
  }

  /**
   * Persists the local `enabled` map as this world's ENTIRE enabled-module
   * set (`setEnabledModules(world, entries)` — a whole-set replace, not
   * a diff). There is no optimistic-concurrency pre-image and no merge: the
   * server-side write is a plain settings overwrite
   * (`SqliteRepository::set_world_enabled_modules`,
   * calls `set_setting` with no read-then-check-then-write guard). Two GMs
   * saving concurrently is last-write-wins — the second save silently
   * clobbers whatever the first enabled, including modules the second GM
   * never saw toggled off. A successful save also live-reconciles the running
   * session (`ctx.reconcileInstalledModules()`) so the toggle takes effect immediately,
   * without requiring the user to leave and re-enter the world.
   * @returns Resolves once `saving`/`error` reflect the outcome; never
   *   rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to the Save button
   * await save();
   * ```
   */
  async function save(): Promise<void> {
    saving = true;
    error = null;
    try {
      const entries = [...enabled].map(([id, validators_enabled]) => ({ id, validators_enabled }));
      await setEnabledModules(world, entries);
      await reconcileInstalledModules();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      saving = false;
    }
  }
</script>

<section class="module-manager">
  <h3 class="section-title">{t("settings.modules.title")}</h3>
  {#if !loaded}
    <p>{t("settings.modules.loading")}</p>
  {:else if installed.length === 0}
    <p>{t("settings.modules.empty")}</p>
  {:else}
    <ul>
      {#each installed as info (info.id)}
        <li>
          <label>
            <input
              type="checkbox"
              aria-label={displayName(info)}
              checked={enabled.has(info.id)}
              disabled={!info.engine_compat_ok && !enabled.has(info.id)}
              onchange={() => toggle(info.id)}
            />
            {displayName(info)}
          </label>
          {#if !info.engine_compat_ok}
            <p class="error" data-testid="module-incompatible">
              {requiredEngineRange(info) === null
                ? t("settings.modules.incompatibleNoRange")
                : t("settings.modules.incompatible", { required: requiredEngineRange(info) ?? "" })}
            </p>
          {/if}
          {#if moduleStatus.get(info.id)}
            <p class="error" data-testid="module-status-error">
              {t(statusKey(moduleStatus.get(info.id)!.status), {
                id: displayName(info),
                detail: moduleStatus.get(info.id)!.error ?? "",
              })}
            </p>
          {/if}
          {#if info.has_validators && enabled.has(info.id)}
            <label>
              <input
                type="checkbox"
                aria-label={t("settings.modules.runValidators", { name: displayName(info) })}
                checked={enabled.get(info.id) ?? false}
                onchange={() => toggleValidators(info.id)}
              />
              {t("settings.modules.runValidators", { name: displayName(info) })}
            </label>
            {#if info.validator_load_error}
              <p class="error">
                {t("settings.modules.validatorLoadError", { message: info.validator_load_error })}
              </p>
            {/if}
          {/if}
        </li>
      {/each}
    </ul>
    {#each issues as issue (`${issue.kind}:${issue.moduleId}:${issue.target}`)}
      <p class="error" data-testid="module-satisfiability-issue">{issueMessage(issue)}</p>
    {/each}
    <button onclick={save} disabled={saving || issues.length > 0}>{t("settings.modules.save")}</button>
  {/if}
  {#if error}
    <p class="error">{t("settings.modules.error", { message: error })}</p>
  {/if}
</section>

<style lang="scss">
  .module-manager {
    display: grid;
    gap: var(--gap-row);
  }
  .module-manager p {
    margin: 0;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--gap-row);
  }
  li {
    display: grid;
    gap: var(--gap-group);
  }
  .error {
    color: var(--danger);
  }
  input[type="checkbox"] {
    min-width: 36px;
    min-height: 36px;
  }
  @media (pointer: coarse) {
    input[type="checkbox"] {
      min-width: var(--input-height-coarse);
      min-height: var(--input-height-coarse);
    }
  }
  @media (pointer: fine) {
    button {
      min-height: 32px;
    }
  }
</style>
