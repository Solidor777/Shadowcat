# UI Polish From the Outside Audit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Execution method: one at a time (subagent-driven-development with dispatching-sdd-agents)

**Goal:** Address the outside-view audit: close every NEW finding and the root cause of every OVERLAP finding, starting from one shared style layer (tokens, type, spacing, motion, base controls) and then moving module by module.

**Architecture:** New type, motion and rhythm tokens join the ui-kit's shared scale, so every theme carries them and mods can read them. `src/client/shell/src/styles/global.scss` then restyles the bare elements: a bare `button` becomes quiet, and four global classes give the variants (primary, danger outline, filled danger and ghost). `select`, `textarea`, checkboxes and fieldsets get base rules. Headings get weights, and two title classes give panel and section titles. Motion lives in one gated layer. Then the module sweeps remove local button fills and literal font sizes and mark the one primary action in each view. The last tasks cover copy, the entry brand, the token nameplate, dice sharpness and a single header for floating windows.

**Tech Stack:** Svelte 5 (runes), SCSS, TypeScript, Vitest with @testing-library/svelte, Playwright, PixiJS 8, three.js.

**Spec:** `C:/Dev/Shadowcat/.superpowers/sdd/2026-11-25-ux-audit/taste-skill-audit.md` (findings taste-01 to taste-15), with the owner's words in `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/memory/campaign/ux-audit/users-words.md` (2026-11-27 entry). Each OVERLAP finding's ids refer to findings in `C:/Dev/Shadowcat/docs/ux-audit/ux-audit.md`.

**Second opinion:** The owner is asleep and asked that decisions go to a second opinion. The plan review (`C:/Dev/Shadowcat/.superpowers/sdd/2026-11-25-ux-audit/polish-plan-review.md`) is that second opinion, and the dispatcher's rulings on it are folded in:
- Task 2 (the quiet bare button) runs as written, with the review's hover and press fix. It lands as one commit, so the owner can undo it with one `git revert`.
- Deliberately unboxed buttons (menu items, link-styled buttons, the star over an asset thumbnail) stay unboxed through a `.btn-ghost` class (G7 and the Ghost table).
- The nameplate size is one definition in `@shadowcat/render`, used by the renderer and imported by the chat bubbles (Task 17).
- Slate-light's success green darkens, same hue, so success text meets 4.5:1 (Task 8).
- The floating window's drag strip merges into its tab row (Task 19).
- "Held for the owner" lists what still waits for the owner.

## Global Constraints

Every task's brief includes this whole section. The dispatcher pastes it, under the heading "Rules for this task", above the task text.

- G1. Theme tokens are declared in `THEME_TOKEN_NAMES` and `SHARED_SCALE` in `src/client/ui-kit/src/theme.ts`, and mods depend on them. Add tokens. Never rename or remove one.
- G2. Use theme tokens only (`var(--name)`). Add no raw color literal (hex, `rgb()`, `hsl()`, a named color other than `transparent`) to any stylesheet, Svelte style block or Pixi draw call. The PixiJS nameplate in Task 17 is the one exception: it reuses the existing bar-track backdrop value through a named constant, so no new color appears. Task 8 changes one existing built-in theme value: slate-light's `green-500` and `success` become `#146b4c` (same hue, darker), so success text meets 4.5:1. No other theme value changes.
- G3. Order and ownership. A task starts only after the tasks its Interfaces line consumes have committed; the dispatcher keeps that order. Before editing, run `git status --short -- <the task's files>`. If a file shows changes this task did not make, stop and report BLOCKED with the list, because other work owns them.
- G4. Motion rules:
  - Durations come from `--motion-*`.
  - Entrances use opacity and transform only.
  - Every transition or animation rule sits inside `@media (prefers-reduced-motion: no-preference)` and under `:where(:root:not([data-reduced-motion]))`. The OS setting and the in-app "Reduce motion" setting must both stop it.
  - No element waits for an animation before it accepts input. No `pointer-events: none` during an animation, and no code awaits an animation end.
- G5. On a coarse pointer (touch), every interactive target stays at least `var(--input-height-coarse)` (44px) tall. Never remove an existing `@media (pointer: coarse)` min-size rule.
- G6. Layouts keep working at the walk profiles `desktop-1920`, `desktop-1366`, `ipad-portrait`, `ipad-landscape` and `android-tablet`. No hover-only interaction: a hover rule only restyles, and it sits inside `@media (hover: hover) and (pointer: fine)`.
- G7. Buttons in modules: a module or ui-kit component style block may set layout and size on a button (margin, padding, width, height, min sizes, gap, border-radius, font-size through a token). It never sets background, color or border-color. The look comes from the global rules and the classes `.btn-primary`, `.btn-danger`, `.btn-danger-filled` and `.btn-ghost`. Why: a scoped selector like `button.svelte-abc123` has specificity (0,1,1). That beats a global class at (0,1,0), so any local fill hides the variant.
  - One exception: a button the task names as ghost (a menu item, a link-styled button, an icon over an image) takes `.btn-ghost` and keeps its local `color` declarations (a link's accent, a muted icon, a toggle's on-state color). It still sets no background, border or border-color: the class sets them.
- G8. Each view has exactly one filled primary button (`.btn-primary`). A view is one panel, one dialog, one popover or one entry screen. Every other button is quiet, or ghost where the task names it (G7). A destructive action is `.btn-danger` (outline). `.btn-danger-filled` is only for the confirm button of a destructive confirm dialog.
- G9. Copy changes go through `src/client/ui-kit/src/locales/en.ts` only. User-facing text is plain, uses sentence case, shows no engine identifiers and writes the ellipsis as "…".
- G10. Write the failing test first wherever the behavior is testable:
  - a Vitest test next to the component, or
  - Playwright under `src/client/shell/e2e` (fixtures `test`, `expect`, `login` and type `WorkerAccount` come from `./fixtures`, and the worker fixture is `account`).
  In module Vitest tests, `t()` may return the i18n key instead of English. Assert whichever form the existing tests in that package use.
- G11. Before committing, run `pnpm --filter <package> test` and `pnpm --filter <package> typecheck` for every package the task touched. Expected: every test passes and svelte-check reports 0 errors and 0 warnings.
- G12. Visual check. Run it after the task's tests pass:
  1. Run `pnpm --filter @shadowcat/shell e2e:build:release` (expected: exit 0).
  2. Run `UX_WALK_LABEL=polish pnpm --filter @shadowcat/shell ux:walk:run <flow> --project <profile>` (expected: every test in the flow passes).
  3. Open each named screenshot with the Read tool at `C:/Dev/Shadowcat/docs/ux-audit/media/polish/<flow>/<profile>/<role>/<NN>-<step>.png`.
  4. In the report, say in one sentence per screenshot what it shows, measured against the task's stated expectation.
  The walk is one-at-a-time: it builds the release binary and starts a server. Never run two walks at once.
- G13. Project rules, enforced by `pnpm gate:commit` (the commit hook runs it on every commit):
  - Comments are in the present tense and name no task, audit, plan, finding id or history.
  - No lint suppression of any kind.
  - Every function, method and class has a doc comment with a description, params and an `@example`. Every property, type, enum member and named arrow has a doc comment.
  - Comments cite symbols, never file names or line numbers.
  - Every file stays under 5,000 lines.
  - Client code builds same-origin URLs through `apiPath` or `basePath` from `@shadowcat/core`.
  - Import from Svelte only `svelte`, `svelte/internal/client`, `svelte/internal/disclose-version` or `svelte/reactivity`. `svelte/transition` is not available.
  - No debug logging.
  - Delete with `trash`, never `rm`.
  - Commit by path: `git commit -m "<message>" -- <paths>`. Never use `--no-verify`.
- G14. Scope: build only what the task says. Add no dependency, script, tool, test mode or override switch. Open-source dependencies have the owner's standing approval, but this plan needs none: the display font and icon set that would bring one are held for the owner's call on their look. Change no exported TypeScript surface, except the one export Task 17 adds to `@shadowcat/render` (`nameplateClearance`). If a task seems to need more, stop and report BLOCKED with what is needed and why.

## Review Focus

1. A light or high-contrast theme makes a quiet button or the selected state unreadable. Expected: the selected border keeps at least 3:1 against `--surface-raised`, and the danger text and fill keep at least 4.5:1, in every built-in theme. Pinned by Task 2's contrast test. Measured on the current built-ins: accent on surface-raised is 3.19, 5.75 and 7.51; danger on surface-raised is 5.36, 6.08 and 8.08; on-danger on danger is 6.48, 6.74 and 9.43.
2. The pointer rests on or presses the filled confirm button of a destructive dialog. Expected: the fill stays `--danger` and the text stays `--on-danger`. Pinned by Task 2's hover and press test. The generic hover and press rules sit at (0,0,1) inside `:where()`, so no class-level fill loses to them.
3. A deliberately unboxed button (a menu item, the star over an asset thumbnail). Expected: no fill, border or selected bar at rest. Pinned by Task 2's ghost test.
4. A user turns on "Reduce motion" in Settings while the OS setting is off. Expected: motion stops at once. Pinned by Task 2's Settings e2e test.
5. A popped-out panel window. Expected: it follows the reduced-motion attribute and stops following after it closes. Pinned by Task 2's dockview test.
6. A keyboard user tabs onto a quiet button. Expected: the accent focus ring still shows. Pinned by Task 2's focus test, a guard that passes before the change.
7. A touch device with a select. Expected: selects and text fields stay 44px tall. Pinned by Task 3's coarse-pointer test.
8. Success text in slate-light. Expected: at least 4.5:1 on `surface-base` and `surface-raised`. Pinned by Task 8's contrast test. Computed for the new value `#146b4c`: 5.21 and 5.86.
9. A floating window dragged by its tab row, then reloaded. Expected: it moves, keeps its size, and comes back at the dragged position. Pinned by Task 19's e2e test.

## File Structure

| File | Role | Tasks |
|---|---|---|
| `src/client/ui-kit/src/theme.ts` | adds 18 scale tokens to `THEME_TOKEN_NAMES` and `SHARED_SCALE`; darkens slate-light's `green-500` and `success` | 1, 8 |
| `src/client/shell/src/styles/_primitives.scss` | declares the 18 tokens' defaults | 1 |
| `src/client/ui-kit/src/theme.test.ts` | scale and contrast tests | 1, 2, 8 |
| `src/client/shell/src/styles/global.scss` | base button, variant and ghost classes, selected state, motion layer, keyframes, form controls, fieldset, headings, title classes | 2, 3 |
| `src/client/shell/src/main.ts` | mirrors reduced motion onto the main document | 2 |
| `src/modules/panels/src/engine/dockview.ts` and `dockview.test.ts` | mirror reduced motion onto pop-out documents; ghost tab menu button; tab-row drag handle for floating windows | 2, 13, 19 |
| `src/client/shell/e2e/base-controls.spec.ts` (new) | computed-style e2e for the shared layer; created by whichever of Tasks 2 and 3 runs first | 2, 3 |
| `src/client/shell/e2e/panel-padding.spec.ts` (new) | panel host padding e2e | 6 |
| `src/client/shell/e2e/panels-floating.spec.ts`, `src/client/shell/ux-walk/flows/rest-panels.spec.ts` | floating window drag by its tab row | 19 |
| `docs/site/guides/creating-a-module.md` | documents tokens, classes and padding for mod authors | 1, 2, 3, 6, 15 |
| `src/client/ui-kit/src/*.svelte` (dialogs, menus, chips, editors) | adopt the variants, entrance motion, type tokens and rhythm tokens | 4, 5 |
| `src/modules/panels/src/panels.scss` | panel host padding, tab badge, ghost tab menu button, floating titlebar variables removed | 6, 13, 19 |
| `src/modules/<module>/src/*.svelte` | per-module sweeps | 4, 6 to 14 |
| `src/client/ui-kit/src/locales/en.ts` | copy | 15, 16 |
| `src/modules/entry/src/EntryBrand.svelte` (new) | entry mark and tagline | 16 |
| `src/client/render/src/nameplate.ts` (new) and `index.ts` | the one nameplate size definition and the exported clearance above it | 17 |
| `src/client/render/src/pixi-backend.ts` | nameplate pill | 17 |
| `src/modules/chat-bubbles/src/BubbleOverlay.svelte` | bubble anchor above the nameplate | 17 |
| `src/modules/dice-3d/src/DiceEngine.ts`, `DiceOverlay.svelte`, `performanceSeam.ts` | dice pixel ratio, size cap and label resolution | 18 |
| `docs/ux-audit/ux-audit.md`, `docs/TODO.md` | status updates and held items | 20 |

## Shared values (defined in Task 1, used everywhere)

| Token | Value | Use |
|---|---|---|
| `font-size-label` | `0.8125rem` | control labels, hints, chips, legends (13px, the smallest text) |
| `font-size-section` | `0.9375rem` | `.section-title` |
| `font-size-title` | `1.125rem` | `.panel-title`, dialog titles |
| `font-size-icon` | `1.25rem` | glyph-only buttons |
| `font-size-figure` | `1.5rem` | roll results, `h1` |
| `line-height-body` | `1.5` | body text |
| `line-height-tight` | `1.25` | headings and buttons |
| `font-weight-label` | `500` | buttons, legends |
| `font-weight-heading` | `600` | headings and title classes |
| `motion-in` | `150ms` | hover, focus and entrance |
| `motion-out` | `120ms` | reserved for exits (none ship: no runtime transition entry point) |
| `motion-press` | `90ms` | press feedback |
| `motion-panel` | `200ms` | tour spotlight and card moves |
| `motion-ease` | `cubic-bezier(0.2, 0.8, 0.2, 1)` | every motion |
| `gap-group` | `0.5rem` | between controls in one group |
| `gap-row` | `0.75rem` | between rows of a form or list |
| `gap-section` | `1.5rem` | between sections of a panel |
| `panel-padding` | `1rem` | the panel host's inner padding |

Literal font-size mapping, used by every sweep task:

| Current literal | Replace with |
|---|---|
| a count or glyph-only badge at `0.7rem` to `0.75rem` (`.order-badge`, `.sc-tab-badge`, Presence badge) | `var(--font-size-caption)` |
| any other text at `0.7rem` to `0.85rem` or `0.75em` to `0.85em` | `var(--font-size-label)` |
| `0.875rem` to `0.95rem`, `0.9em` | `var(--font-size-sm)` |
| `1rem`, `1em` | `var(--font-size-md)` |
| a glyph-only control at `1.1em` to `1.25rem` | `var(--font-size-icon)` |
| a roll result (`.roll-result`, `1.4em`) | `var(--font-size-figure)` |

The root `font-size: 16px` in `global.scss` stays.

Primary and danger table, used by the sweep tasks. The key is the i18n key on the button's label.

| View | Primary (`.btn-primary`) | Danger (`.btn-danger`) |
|---|---|---|
| Login (`entry/src/views/Login.svelte`) | `login.submit` | none |
| Setup (`entry/src/views/Setup.svelte`) | `setup.submit` | none |
| Welcome (`entry/src/views/Welcome.svelte`) | `entry.welcome.continue` | none |
| World select (`entry/src/views/WorldSelect.svelte`) | `worlds.create` | `worlds.delete` |
| Composer (`chat-composer/src/Composer.svelte`) | `chat.composer.send` | none |
| Invites (`settings/src/InviteManager.svelte`) | `settings.invites.mint` | `settings.invites.revoke` |
| Invite prompt (`topbar/src/InvitePrompt.svelte`) | `topbar.invitePrompt.create` | none |
| Profile (`settings/src/ProfileEditor.svelte`) | `settings.profile.save` | none |
| Password (`settings/src/ChangePasswordForm.svelte`) | `settings.account.submit` | none |
| Backups (`settings/src/BackupManager.svelte`) | `settings.backups.backupNow` | `settings.backups.delete` |
| Trash (`settings/src/TrashManager.svelte`) | none | `settings.trash.deleteOne`, `settings.trash.emptyAll` |
| Users (`settings/src/UserManager.svelte`) | none | `settings.users.delete` |
| Theme editor (`settings/src/Settings.svelte`) | none | `settings.theme.editor.delete` |
| Actors panel (`actors/src/ActorsPanel.svelte`) | `actors.create` | none |
| Token quick edit (`actors/src/TokenQuickEdit.svelte`, `TokenVisualControl.svelte`) | none (`actors.applyVisual` stays quiet: the section sits inside the actors panel, which has its own primary) | `actors.deleteToken` |
| Combat header (`combat-tracker/src/CombatHeader.svelte`) | `combatTracker.start` when no combat runs, `combatTracker.advance` while one runs | `combatTracker.delete` |
| Scene browser (`scene-browser/src/SceneBrowserPanel.svelte`) | `sceneBrowser.create` | none |
| Notes (`notes/src/NotesPanel.svelte`) | `notes.newNote` | none |
| Tables (`tables/src/TablesPanel.svelte`) | `tables.newTable` | none |
| Audio (`audio/src/AudioPanel.svelte`) | `audio.create` | none |
| Asset browser (`asset-browser/src/AssetBrowser.svelte`) | `assetBrowser.upload` | `assetBrowser.delete` in `PreviewPane.svelte` and `BulkBar.svelte` |
| Tour offer (`onboarding/src/TourOffer.svelte`) | `onboarding.offer.start` | none |
| Tour card (`onboarding/src/TourOverlay.svelte`) | `onboarding.next`, or `onboarding.done` on the last step | none |
| Note sheet (`sheet-note/src/NoteSheet.svelte`) | `sheetNote.save` | none |
| Scene tools (`scene-tools/src/ToolRail.svelte`, `DormantRegionList.svelte`) | none | `tools.delete` |
| Confirm and prompt dialogs (ui-kit) | the confirm button | the confirm button of a `danger` dialog uses `.btn-danger-filled` |
| Template merge dialog (`ui-kit/src/MergeConflictModal.svelte`) | `templates.conflict.apply` | none |

`CombatHeader` shows `start` and `advance` in different states, so either way the view has one primary. When both keys of the Tour card row can show together, only the one that ends the step is primary.

Ghost table, used by Tasks 5, 8, 11, 12 and 13. Each listed button gets `class="btn-ghost"` (merged into its existing `class`), keeps its local `color` declarations, and loses its local `background`, `border` and `border-color` declarations and its local hover and press backgrounds (G7).

| Task | File | Button rule |
|---|---|---|
| 5 | `ui-kit/src/ContextMenu.svelte` | `.sc-context-item` (menu items) |
| 5 | `ui-kit/src/MovementTagsEditor.svelte` | `.chip button` (a chip's remove control) |
| 5 | `ui-kit/src/NotificationHost.svelte` | `.sc-notify-body-button`, `.sc-notify-action`, `.sc-notify-dismiss` |
| 5 | `ui-kit/src/RollTooltip.svelte` | `.roll-tooltip-trigger` |
| 5 | `ui-kit/src/SegmentList.svelte` | `.doc-link` (link-styled) |
| 5 | `ui-kit/src/TagChips.svelte` | the chip's `button` (remove control) |
| 8 | `chat-card/src/MessageCard.svelte` | `.actor-name.link` (link-styled) |
| 11 | `topbar/src/LauncherMenu.svelte` | `.sc-launcher-item` (menu items) |
| 12 | `scene-browser/src/SceneBrowserPanel.svelte` | `.picker button` |
| 13 | `asset-browser/src/AssetGrid.svelte`, `AssetList.svelte` | `.star` (drawn over a thumbnail; its on state keeps its accent color) |
| 13 | `asset-browser/src/PreviewPane.svelte` | the tag chip's `button` and `.mini` |
| 13 | `panels/src/CompactSwitcher.svelte` | `.switcher-btn` |
| 13 | `panels/src/PanelMenu.svelte` | `.sc-panel-menu-item` (menu items) |
| 13 | `panels/src/panels.scss` and `panels/src/engine/dockview.ts` | `.sc-tab-menu-btn` (`dockview.ts` sets its `className`, which becomes `"sc-tab-menu-btn btn-ghost"`) |

Two transparent buttons in swept files are not ghost: `SegmentList`'s `.table-draw-button` (it draws a border, so it becomes quiet) and `FilterBar`'s `button.chip.quick` (a toggle chip: quiet, with `aria-pressed`). Transparent buttons in files no task touches (`DocFolderTree`'s `.node` and `.mini`, the dice dismiss layer `.dice3d-dismiss`) keep their look, because their class-level rules outrank the generic hover and press rules.

## Brief preamble

Every task brief starts with these lines, then the Global Constraints, then the task text:

> The owner asked for the outside-view design audit of Shadowcat (`C:/Dev/Shadowcat/.superpowers/sdd/2026-11-25-ux-audit/taste-skill-audit.md`) to be addressed. This task delivers the part named in its first line. Before editing, invoke `shadowcat-codebase:shadowcat-codebase-core` and the subsystem skill the task names. Work in `C:/Dev/Shadowcat/` and use absolute paths. Report the commit hash, the test and typecheck output lines, and one sentence per screenshot from the visual check.

## Task order

The dispatcher runs one task at a time. A task may start once every task in its "Needs" cell has committed (G3).

| Task | Needs | Why |
|---|---|---|
| 1 | nothing | |
| 2 | 1 | reads the motion and type tokens |
| 3 | 1 | reads the type and rhythm tokens; independent of 2 (it creates `base-controls.spec.ts` if 2 has not) |
| 4 | 3 | removes `CombatTrackerPanel`'s select height in favor of Task 3's select rule |
| 5 | 1, 2, 3 | adds the variant classes and relies on the quiet default and the field look |
| 6 | 1 | reads `--panel-padding` |
| 7 to 14 | 1, 2, 3, 5 | each sweep deletes local fills on the assumption of a quiet default and the global field look, and the ui-kit renders inside every module |
| 15 | nothing | copy and labels only |
| 16 | 1 | reads `--gap-section` |
| 17 | nothing | |
| 18 | the dice right-click work: `6f326763` and its follow-up round | edits `DiceOverlay.svelte` and `DiceOverlay.test.ts`, which that work also edits; start only after the dispatcher confirms the follow-up round has committed and `git status --short -- src/modules/dice-3d` prints nothing |
| 19 | 13 | both edit `panels.scss` and `dockview.ts` |
| 20 | every other task | close out |

Recommended order: 1, 2, 3, 4, 5, 6, 7 to 14, 19, 15, 16, 17, 18, 20. Tasks 3, 4, 6, 15, 16 and 17 may run before Task 2 if it is ever held. Task 18 runs last before Task 20 because its gate depends on other work; if that gate is still closed when Task 17 ends, report it rather than skip it.

---

### Task 1: Shared type, motion and rhythm tokens

This task delivers the shared tokens that the type, motion and spacing findings rest on (taste-01, taste-03, taste-15). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/client/ui-kit/src/theme.ts` (`THEME_TOKEN_NAMES`, `SHARED_SCALE`)
- Modify: `src/client/shell/src/styles/_primitives.scss` (the `:root` block)
- Test: `src/client/ui-kit/src/theme.test.ts`
- Modify: `docs/site/guides/creating-a-module.md` (section "Styling and theming")

**Interfaces:**
- Consumes: nothing.
- Produces: the 18 tokens in the "Shared values" table. Each name is in `THEME_TOKEN_NAMES`, each value is in `SHARED_SCALE` (so all three built-in themes carry it), and each is declared in `_primitives.scss` with the same value.

- [ ] **Step 1: Write the failing tests** in `theme.test.ts`:

```ts
const SCALE_ADDITIONS: Record<string, string> = {
  "font-size-label": "0.8125rem", "font-size-section": "0.9375rem", "font-size-title": "1.125rem",
  "font-size-icon": "1.25rem", "font-size-figure": "1.5rem", "line-height-body": "1.5",
  "line-height-tight": "1.25", "font-weight-label": "500", "font-weight-heading": "600",
  "motion-in": "150ms", "motion-out": "120ms", "motion-press": "90ms", "motion-panel": "200ms",
  "motion-ease": "cubic-bezier(0.2, 0.8, 0.2, 1)", "gap-group": "0.5rem", "gap-row": "0.75rem",
  "gap-section": "1.5rem", "panel-padding": "1rem",
};

it("every built-in theme carries the shared type, motion and rhythm scale", () => {
  for (const def of BUILTIN_THEMES) {
    for (const [name, value] of Object.entries(SCALE_ADDITIONS)) {
      expect(def.tokens[name as ThemeTokenName]).toBe(value);
    }
  }
});

it("the theme editor offers none of the scale tokens as a color", () => {
  const colors = colorThemeTokenNames();
  for (const name of Object.keys(SCALE_ADDITIONS)) expect(colors).not.toContain(name);
});
```

`SCALE_ADDITIONS` needs a doc comment (G13).

- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test -- theme.test`. Expected: the first new test FAILS (the tokens are undefined). The second may pass already. It guards the editor list.
- [ ] **Step 3: Add the names** to `THEME_TOKEN_NAMES` right after `"statusbar-height"` and before the "Semantic aliases" comment, in the table order. Add the values to `SHARED_SCALE` in the same order.
- [ ] **Step 4: Declare the defaults** in `_primitives.scss`'s `:root` block, after `--statusbar-height`, in three groups:
  - type scale, with the comment `// Type scale additions: nothing renders under --font-size-label (13px) except count badges.`
  - motion, with the comment `// Motion durations and easing. Every rule that consumes them is gated on reduced motion in global.scss.`
  - rhythm, with the comment `// Spacing rhythm: inside a group, between rows, between sections, and the panel host's padding.`
- [ ] **Step 5: Verify.** Run `pnpm --filter @shadowcat/ui-kit test -- theme.test`, then `pnpm --filter @shadowcat/shell test -- tokenParity`, then both packages' `typecheck`. Expected: every test passes. `tokenParity.test.ts` passes, which shows the scss names and values match `THEME_TOKEN_NAMES` and the slate-dark map.
- [ ] **Step 6: Guide.** In `creating-a-module.md` "Styling and theming", list the 18 tokens. Give each one a one-line meaning taken from the "Use" column of the plan's Shared values table, which the dispatcher pastes into this brief.
- [ ] **Step 7: Visual check** (G12), flow `gm-first-run`, profile `desktop-1920`, screenshot `gm/17-open-settings.png`. Expected: the theme editor lists the same color rows as before and no motion, type or rhythm row.
- [ ] **Step 8: Commit** `git commit -m "Add shared type, motion and rhythm tokens to every theme" -- src/client/ui-kit/src/theme.ts src/client/ui-kit/src/theme.test.ts src/client/shell/src/styles/_primitives.scss docs/site/guides/creating-a-module.md`

### Task 2: Quiet base button, variant classes, selected state and the motion layer

This task delivers the root cause of taste-02 (every button is filled, and selected looks like unselected) and the motion layer of taste-01. Skills: `shadowcat-codebase:shadowcat-codebase-client-shell` and `shadowcat-codebase:shadowcat-codebase-panels`.

This task changes the default look of every `<button>`, including buttons in third-party mods, from filled to quiet. It runs on a second opinion: the owner is asleep and asked that decisions go to one, and the plan review recommended running it as written. It lands as one commit (Step 10), so one `git revert` undoes it.

**Files:**
- Modify: `src/client/shell/src/styles/global.scss`
- Modify: `src/client/shell/src/main.ts`
- Modify: `src/modules/panels/src/engine/dockview.ts` (pop-out registration in the method that calls `theme.registerDocument(popoutDocument)`)
- Test: `src/modules/panels/src/engine/dockview.test.ts`, `src/client/ui-kit/src/theme.test.ts`
- Create or extend: `src/client/shell/e2e/base-controls.spec.ts` (Task 3 creates it, with `tokenColor` and `probeElement`, if Task 3 runs first)
- Modify: `docs/site/guides/creating-a-module.md`

**Interfaces:**
- Consumes: Task 1's tokens.
- Produces:
  - the global classes `.btn-primary`, `.btn-danger`, `.btn-danger-filled`, `.btn-ghost`, `.sc-enter` and `.sc-enter-drop`
  - the keyframes `sc-enter-fade` and `sc-enter-drop`
  - the root attribute `data-reduced-motion` (present, with value `""`, while reduced motion is on)
  - the selected look for `button[aria-pressed="true"]` and `button[aria-selected="true"]`

- [ ] **Step 1: Write the failing e2e tests** in `base-controls.spec.ts`. Helpers, each with a doc comment and an `@example`:
  - `tokenColor(page: Page, token: string): Promise<string>` appends a `div` whose `style.color` is `"var(--" + token + ")"`, reads `getComputedStyle(div).color`, removes the div and returns the value. If Task 3 already created the file with it, reuse it.
  - `readProbe(page: Page): Promise<{ background: string; color: string; border: string; boxShadow: string; transitionDuration: string; outlineStyle: string; outlineColor: string }>` reads the current `#probe` element's computed `backgroundColor`, `color`, `borderTopColor`, `boxShadow`, `transitionDuration`, `outlineStyle` and `outlineColor`.
  - `probeButton(page: Page, attrs: Record<string, string>)` removes any earlier `#probe`, appends `<button id="probe">Probe</button>` with `attrs` to `document.body`, and returns `readProbe(page)`.
  - `probeAnimation(page: Page, className: string): Promise<string>` appends a `div` with that class and returns its computed `animationName`.

  Every test starts with `await page.goto("/")` (the entry screen, which loads `global.scss`), unless it says otherwise. A test that hovers or presses emulates reduced motion first, so no transition is half-way when it reads a color.

```ts
test("a bare button is quiet and each variant class carries its own fill", async ({ page }) => {
  const bare = await probeButton(page, {});
  expect(bare.background).toBe(await tokenColor(page, "surface-raised"));
  expect(bare.color).toBe(await tokenColor(page, "text-primary"));
  expect(bare.border).toBe(await tokenColor(page, "border"));
  const primary = await probeButton(page, { class: "btn-primary" });
  expect(primary.background).toBe(await tokenColor(page, "accent"));
  expect(primary.color).toBe(await tokenColor(page, "on-accent"));
  const danger = await probeButton(page, { class: "btn-danger" });
  expect(danger.background).toBe(await tokenColor(page, "surface-raised"));
  expect(danger.color).toBe(await tokenColor(page, "danger"));
  expect(danger.border).toBe(await tokenColor(page, "danger"));
  const filled = await probeButton(page, { class: "btn-danger-filled" });
  expect(filled.background).toBe(await tokenColor(page, "danger"));
  expect(filled.color).toBe(await tokenColor(page, "on-danger"));
});

test("a pressed or selected button shows the accent border and an inset accent bar", async ({ page }) => {
  for (const attrs of [{ "aria-pressed": "true" }, { role: "tab", "aria-selected": "true" }]) {
    const s = await probeButton(page, attrs);
    expect(s.border).toBe(await tokenColor(page, "accent"));
    expect(s.boxShadow).toContain("inset");
  }
  expect((await probeButton(page, { "aria-pressed": "false" })).boxShadow).toBe("none");
});

test("a filled danger button keeps its fill and its text on hover and press", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await probeButton(page, { class: "btn-danger-filled" });
  const fill = await tokenColor(page, "danger");
  const text = await tokenColor(page, "on-danger");
  await page.hover("#probe");
  expect((await readProbe(page)).background).toBe(fill);
  expect((await readProbe(page)).color).toBe(text);
  await page.mouse.down();
  expect((await readProbe(page)).background).toBe(fill);
  expect((await readProbe(page)).color).toBe(text);
  await page.mouse.up();
});

test("a class-level fill on a button survives hover", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.addStyleTag({ content: ".probe-fill { background: var(--warning); }" });
  await probeButton(page, { class: "probe-fill" });
  await page.hover("#probe");
  expect((await readProbe(page)).background).toBe(await tokenColor(page, "warning"));
});

test("a ghost button has no fill, border or selected bar, and takes the overlay on hover", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const s = await probeButton(page, { class: "btn-ghost", "aria-pressed": "true" });
  expect(s.background).toBe("rgba(0, 0, 0, 0)");
  expect(s.border).toBe("rgba(0, 0, 0, 0)");
  expect(s.boxShadow).toBe("none");
  await page.hover("#probe");
  expect((await readProbe(page)).background).toBe(await tokenColor(page, "surface-overlay"));
});

test("a keyboard-focused quiet button shows the accent focus ring", async ({ page }) => {
  await probeButton(page, {});
  // Press Tab until document.activeElement is #probe; at most 20 presses.
  const s = await readProbe(page);
  expect(s.outlineStyle).toBe("solid");
  expect(s.outlineColor).toBe(await tokenColor(page, "accent"));
});

test("with motion allowed, buttons transition and entrances animate", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await expect(page.locator("html")).not.toHaveAttribute("data-reduced-motion");
  expect((await probeButton(page, {})).transitionDuration).toContain("0.15s");
  expect(await probeAnimation(page, "sc-enter-drop")).toBe("sc-enter-drop");
  expect(await probeAnimation(page, "sc-enter")).toBe("sc-enter-fade");
});

test("the OS reduced-motion signal sets data-reduced-motion and stops every transition and entrance", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "");
  expect((await probeButton(page, {})).transitionDuration).toBe("0s");
  expect(await probeAnimation(page, "sc-enter-drop")).toBe("none");
});

test("turning on Reduce motion in Settings stops motion at once", async ({ page, account }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // Log in with account, create a world named "Motion World", wait for .stage-host data-render-ready="true"
  // (the enterFreshWorld sequence of theme.spec.ts), then open Settings with getByTestId("topbar-settings").
  await page.getByLabel("Reduce motion").check();
  await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "");
  expect((await probeButton(page, {})).transitionDuration).toBe("0s");
});
```

  The focus test gets focus with real `Tab` presses, so that `:focus-visible` applies, and reads the styles with `readProbe` after the probe has focus. The "Motion World" test spells the world-entry sequence inline, as `theme.spec.ts` does.
- [ ] **Step 2: Write the failing unit tests.**
  - In `theme.test.ts`:

```ts
it("the selected border and the danger variants keep their contrast in every built-in theme", () => {
  for (const def of BUILTIN_THEMES) {
    expect(wcagContrast(def.tokens.accent, def.tokens["surface-raised"])).toBeGreaterThanOrEqual(3);
    expect(wcagContrast(def.tokens.danger, def.tokens["surface-raised"])).toBeGreaterThanOrEqual(4.5);
    expect(wcagContrast(def.tokens["on-danger"], def.tokens.danger)).toBeGreaterThanOrEqual(4.5);
  }
});
```

  - In `dockview.test.ts`, next to the tests that spy on `theme.registerDocument`, add a test named `"a pop-out document mirrors reduced motion while open and stops after it closes"`. Open a pop-out with that harness. Then:
    1. `performanceController.set({ reducedMotion: true })`, then assert `popoutDocument.documentElement.hasAttribute("data-reduced-motion")` is `true`.
    2. `performanceController.set({ reducedMotion: false })`, then assert it is `false`.
    3. Close the pop-out, set `reducedMotion: true` again, and assert the closed document's attribute is still `false`.
    Restore the controller in `afterEach` with `performanceController.setPreset("auto")`, or with the preset the file's other tests reset to if they use another one.
- [ ] **Step 3: Run** `pnpm --filter @shadowcat/shell exec playwright test e2e/base-controls.spec.ts` after `pnpm --filter @shadowcat/shell e2e:build`, then the ui-kit and panels unit tests. Expected:
  - The variant, danger hover and press, class-level fill, ghost, selected, motion and dockview tests FAIL.
  - The focus test and the contrast test pass already. `button:focus-visible` already draws the accent ring, and the current theme values meet the floors (accent on surface-raised 3.19 / 5.75 / 7.51; danger on surface-raised 5.36 / 6.08 / 8.08; on-danger on danger 6.48 / 6.74 / 9.43). Both are guards for later edits. Do not change code to make them fail first.
- [ ] **Step 4: Global rules** in `global.scss`. Replace the current `button`, `button:hover` and `button:active` rules with these exact declarations:
  - `button`: `font: inherit; font-weight: var(--font-weight-label); line-height: var(--line-height-tight); cursor: pointer; background: var(--surface-raised); color: var(--text-primary); border: 1px solid var(--border); border-radius: var(--radius-1); padding: var(--space-2) var(--space-3);`
  - `button:where(:active:not(:disabled))`: `background: var(--surface-overlay);`
  - Keep the `button:disabled` and `button:focus-visible` rules as they are.
  - `.btn-primary`: `background: var(--accent); color: var(--on-accent); border-color: transparent;`. `.btn-primary:active:not(:disabled)`: `background: var(--accent-active);`
  - `.btn-danger`: `background: var(--surface-raised); color: var(--danger); border-color: var(--danger);`
  - `.btn-danger-filled`: `background: var(--danger); color: var(--on-danger); border-color: transparent;`. It gets no hover or press rule: the generic hover and press rules sit at (0,0,1), so its fill and text stay under the pointer.
  - `.btn-ghost`: `background: transparent; border-color: transparent; box-shadow: none;`. `.btn-ghost:active:not(:disabled)`: `background: var(--surface-overlay);`
  - `button:where([aria-pressed="true"], [aria-selected="true"])`: `border-color: var(--accent); box-shadow: inset 0 -2px 0 var(--accent);`. The `:where()` keeps specificity at (0,0,1), so a component's own layout rules still win.
  - Inside `@media (hover: hover) and (pointer: fine)`:
    - `button:where(:hover:not(:disabled))`: `background: var(--surface-overlay);`
    - `.btn-primary:hover:not(:disabled)`: `background: var(--accent-hover);`
    - `.btn-danger:hover:not(:disabled)`: `background: var(--surface-overlay);`
    - `.btn-ghost:hover:not(:disabled)`: `background: var(--surface-overlay);`
  - Above the generic hover and press rules, add one comment: `:where()` keeps them at (0,0,1), so a variant class or a component's own class-level fill keeps its colors under the pointer.
  - Inside `@media (prefers-reduced-motion: no-preference)`, each selector prefixed with `:where(:root:not([data-reduced-motion]))`:
    - `button`: `transition: background-color var(--motion-in) var(--motion-ease), border-color var(--motion-in) var(--motion-ease), box-shadow var(--motion-in) var(--motion-ease), transform var(--motion-press) var(--motion-ease);`
    - `button:active:not(:disabled)`: `transform: translateY(1px) scale(0.985);`
    - `.sc-enter`: `animation: sc-enter-fade var(--motion-in) var(--motion-ease);`
    - `.sc-enter-drop`: `animation: sc-enter-drop var(--motion-in) var(--motion-ease);`
  - `@keyframes sc-enter-fade` goes from `opacity: 0` to `opacity: 1`. `@keyframes sc-enter-drop` goes from `opacity: 0; transform: translateY(-6px)` to `opacity: 1; transform: none`.
  - Above the motion block, add one comment saying the attribute and the media query both gate it, and why. Theme tokens are written inline on the root element, so CSS cannot zero a duration token. Gating the rules is the only way.
- [ ] **Step 5: Mirror reduced motion** onto the main document. In `main.ts`, add `function mirrorReducedMotion(doc: Document): () => void`:
  - It calls `doc.documentElement.toggleAttribute("data-reduced-motion", performanceController.current.reducedMotion)` now and on every `performanceController.subscribe` notification.
  - It returns the unsubscribe.
  - Call it once with `document` right after `performanceController.load`.
  - Doc comment with `@example` (G13).
- [ ] **Step 6: Mirror on pop-outs.** In `dockview.ts`, add the private method `#mirrorReducedMotion(doc: Document): () => void` with the same behavior, importing `performanceController` from `@shadowcat/ui-kit`.
  - At the pop-out registration, store one unsubscribe in `#popoutDocumentUnsubs` that calls both `theme.registerDocument(popoutDocument)`'s unsubscribe and `#mirrorReducedMotion`'s unsubscribe.
  - Its doc comment names the hidden coupling: "Mirrors `mirrorReducedMotion` in the shell entry. The global stylesheet gates every motion rule on this attribute."
- [ ] **Step 7: Run** the Step 3 commands again. Expected: every test passes.
- [ ] **Step 8: Guide.** In "Styling and theming", add a "Buttons and motion" paragraph:
  - A bare `<button>` is quiet.
  - Add `btn-primary` to the one main action of a view, `btn-danger` to a destructive action, and `btn-danger-filled` only to the confirm button of a destructive confirm.
  - Add `btn-ghost` to a deliberately unboxed button (a menu item, a link-styled button, an icon over an image). It may keep its own text color.
  - Show a toggle's state with `aria-pressed` or `aria-selected`.
  - Never set a button's background, color or border-color in a scoped style (the reason in G7).
  - `sc-enter` and `sc-enter-drop` give a gated entrance.
  - `data-reduced-motion` on the root marks reduced motion.
- [ ] **Step 9: Visual check** (G12), flow `gm-first-run`, profile `desktop-1920`, screenshots `gm/05-continue-from-welcome.png`, `gm/11-see-tour-offer.png`, `gm/16-open-launcher.png` and `gm/17-open-settings.png`. Expected: every button is quiet (raised surface, thin border), including the ones later tasks make primary. Text stays readable.
- [ ] **Step 10: Commit** `git commit -m "Make the bare button quiet, add button variants, a selected state and a reduced-motion gated motion layer" -- src/client/shell/src/styles/global.scss src/client/shell/src/main.ts src/modules/panels/src/engine/dockview.ts src/modules/panels/src/engine/dockview.test.ts src/client/ui-kit/src/theme.test.ts src/client/shell/e2e/base-controls.spec.ts docs/site/guides/creating-a-module.md`

### Task 3: Base form controls, fieldset, headings and title classes

This task delivers the root cause of taste-05 (native selects, checkboxes, sliders and file buttons) and the shared part of taste-03 (heading weights and title sizes) and taste-10 (fieldset borders). It closes `rest-notes-tables-15`, and together with Task 6 it closes `gm-scene-prep-16`. It partly addresses `gm-first-run-08`, `gm-session-table-17`, `player-character-12`, `rest-backups-04`, `rest-assets-11` and `player-character-16`. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/client/shell/src/styles/global.scss`
- Create or extend: `src/client/shell/e2e/base-controls.spec.ts`
- Modify: `docs/site/guides/creating-a-module.md`

**Interfaces:**
- Consumes: Task 1's tokens. It does not need Task 2. If `base-controls.spec.ts` already exists, reuse its `tokenColor`. If not, create the file with `tokenColor(page: Page, token: string): Promise<string>`, which appends a `div` whose `style.color` is `"var(--" + token + ")"`, reads `getComputedStyle(div).color`, removes the div and returns the value, with a doc comment and an `@example` (G13).
- Produces: the global classes `.panel-title` and `.section-title`, and the base look of `select`, `textarea`, text-like `input`, `legend` and `fieldset`.

- [ ] **Step 1: Write the failing e2e tests** in `base-controls.spec.ts`. Add `probeElement(page: Page, html: string): Promise<Record<string, string>>`, which appends the html, reads the computed properties a test names from the first element, and removes it:

```ts
test("selects and text fields share the field look and a select draws its own chevron", async ({ page }) => {
  const sel = await probeElement(page, "<select><option>a</option></select>");
  const inp = await probeElement(page, '<input type="text">');
  expect(sel.backgroundColor).toBe(await tokenColor(page, "surface-overlay"));
  expect(sel.backgroundColor).toBe(inp.backgroundColor);
  expect(sel.borderTopColor).toBe(inp.borderTopColor);
  expect(sel.fontSize).toBe(inp.fontSize);
  expect(sel.appearance).toBe("none");
  expect(sel.backgroundImage).toContain("linear-gradient");
});

test("checkboxes, radios and sliders take the accent color and no field padding", async ({ page }) => {
  for (const type of ["checkbox", "radio", "range"]) {
    const s = await probeElement(page, '<input type="' + type + '">');
    expect(s.accentColor).toBe(await tokenColor(page, "accent"));
    expect(s.paddingTop).toBe("0px");
  }
});

test("a fieldset draws no border and its legend reads as a section label", async ({ page }) => {
  const fs = await probeElement(page, "<fieldset><legend>L</legend></fieldset>");
  expect(fs.borderTopWidth).toBe("0px");
  const lg = await probeElement(page, "<legend>L</legend>");
  expect(lg.fontSize).toBe("13px");
  expect(lg.color).toBe(await tokenColor(page, "text-muted"));
});

test("panel and section titles take the title sizes with no margin", async ({ page }) => {
  const pt = await probeElement(page, '<h3 class="panel-title">T</h3>');
  expect(pt.fontSize).toBe("18px");
  expect(pt.marginTop).toBe("0px");
  expect(pt.fontWeight).toBe("600");
  const st = await probeElement(page, '<h4 class="section-title">S</h4>');
  expect(st.fontSize).toBe("15px");
});

test.describe("on a coarse pointer", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 820, height: 1180 } });
  test("selects and text fields are at least 44px tall", async ({ page }) => {
    await page.goto("/");
    for (const html of ["<select><option>a</option></select>", '<input type="text">']) {
      const box = await probeElement(page, html);
      expect(parseFloat(box.height)).toBeGreaterThanOrEqual(44);
    }
  });
});
```

  `probeElement` reads `getComputedStyle` for the named properties. For `height` it reads `getBoundingClientRect().height`, as a string.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/shell exec playwright test e2e/base-controls.spec.ts` (after `e2e:build`). Expected: the five new tests FAIL, and every test already in the file passes.
- [ ] **Step 3: Global rules** in `global.scss`. Replace the current `input` rule. Keep specificity at (0,0,1) with `:where()`, so a component's scoped field rules still win:
  - `input:where(:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"])), select, textarea`: `font: inherit; background: var(--surface-overlay); color: var(--text-primary); border: 1px solid var(--border); border-radius: var(--radius-1); padding: var(--space-2);`
  - `select` (after that rule): `appearance: none; padding-right: var(--space-6); background-image: linear-gradient(45deg, transparent 50%, var(--text-muted) 50%), linear-gradient(135deg, var(--text-muted) 50%, transparent 50%); background-position: calc(100% - 14px) 50%, calc(100% - 9px) 50%; background-size: 5px 5px; background-repeat: no-repeat;`
  - The focus-visible rule covers `input`, `select` and `textarea`, with the same outline as now.
  - `input:where([type="checkbox"], [type="radio"], [type="range"])`: `accent-color: var(--accent);`
  - `::file-selector-button`: `font: inherit; cursor: pointer; background: var(--surface-raised); color: var(--text-primary); border: 1px solid var(--border); border-radius: var(--radius-1); padding: var(--space-1) var(--space-3); margin-inline-end: var(--space-2);`
  - `@media (pointer: coarse)`: `select, input:where(:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"]))` get `min-height: var(--input-height-coarse);`
  - `fieldset`: `border: 0; padding: 0; margin: 0; min-width: 0;`
  - `legend`: `padding: 0; margin-bottom: var(--gap-group); font-size: var(--font-size-label); font-weight: var(--font-weight-label); color: var(--text-muted);`
  - Replace `h1, h2 { font-weight: 600 }` with `h1, h2, h3, h4 { font-weight: var(--font-weight-heading); line-height: var(--line-height-tight); }`, and add `h1 { font-size: var(--font-size-figure); }`.
  - `.panel-title`: `margin: 0; font-size: var(--font-size-title); font-weight: var(--font-weight-heading); line-height: var(--line-height-tight);`
  - `.section-title`: the same, with `font-size: var(--font-size-section)`.
  - The `html, body` `line-height` becomes `var(--line-height-body)`.
- [ ] **Step 4: Run** Step 2's command. Expected: every test in the file passes.
- [ ] **Step 5: Guide.** Add a "Form controls and titles" paragraph:
  - Fields, selects, checkboxes, fieldsets and legends are styled globally.
  - Use `panel-title` on a panel's heading and `section-title` on a section heading.
  - Bare headings keep the browser's margins.
- [ ] **Step 6: Visual check** (G12):
  - flow `gm-scene-prep`, profile `desktop-1920`, `gm/10-open-scene-config.png`. Expected: the selects match the text fields, with a drawn chevron.
  - flow `rest-notes-tables`, profile `desktop-1920`, `gm/12-save-note-body.png`. Expected: no fieldset border boxes.
  - flow `gm-first-run`, profile `desktop-1920`, `gm/17-open-settings.png`. Expected: radios, checkboxes and sliders in the accent color.
- [ ] **Step 7: Commit** `git commit -m "Style selects, fields, choice controls, fieldsets and headings in the shared layer" -- src/client/shell/src/styles/global.scss src/client/shell/e2e/base-controls.spec.ts docs/site/guides/creating-a-module.md`

### Task 4: Replace undefined theme tokens

This task delivers taste-04. Some component rules read tokens that no theme defines, so their text falls back to the inherited color or to a raw `#444`. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

This task runs after Task 3: its `CombatTrackerPanel` row removes a select height in favor of Task 3's global select rule.

There is no failing test for this task. The check that would catch an undefined token is a new scanning tool, and it is held for the owner. The verification is a search that must come back empty.

**Files and exact replacements** (each site was found by a scan of `var(--x)` against the declared token names):

| File | Rule | From | To |
|---|---|---|---|
| `src/modules/actors/src/BarsEditor.svelte` | `.hint` | `var(--text-secondary)` | `var(--text-muted)` |
| `src/modules/actors/src/TokenEmissionControl.svelte` | `.hint` | `var(--text-secondary)` | `var(--text-muted)` |
| `src/modules/actors/src/TokenMovementControl.svelte` | `.inherited .chip` | `var(--text-secondary)` | `var(--text-muted)` |
| `src/modules/actors/src/TokenVisualControl.svelte` | `.hint` | `var(--text-secondary)` | `var(--text-muted)` |
| `src/modules/conditions/src/ConditionsPanel.svelte` | `.overlay` | `var(--text-secondary)` | `var(--text-muted)` |
| `src/modules/scene-tools/src/DormantRegionList.svelte` | `.hint` | `var(--text-secondary)` | `var(--text-muted)` |
| `src/modules/scene-tools/src/ToolRail.svelte` | `.hint` | `var(--text-secondary)` | `var(--text-muted)` |
| `src/modules/asset-browser/src/AssetList.svelte` | `.row` | `var(--text)` | `var(--text-primary)` |
| `src/modules/asset-browser/src/FilterBar.svelte` | `button.chip.quick` | `color: var(--text)` | delete the declaration (G7: the global button sets the color) |
| `src/modules/combat-tracker/src/CombatTrackerPanel.svelte` | `.combat-tracker` | `var(--text)` | `var(--text-primary)` |
| `src/modules/combat-tracker/src/CombatTrackerPanel.svelte` | `select` | `min-height: var(--input-height, 32px)` | delete the declaration (Task 3's global select rule sizes it, and its coarse rule gives 44px) |
| `src/modules/combat-tracker/src/CombatantRow.svelte` | `&.grouped` | `var(--group-color, var(--text))` | `var(--group-color, var(--text-primary))` |
| `src/client/ui-kit/src/SegmentList.svelte` | `.oembed-card`, `.table-draw-button`, `.table-draw`, `.table-draw-nested` | `var(--border-color, #444)` | `var(--border)` |

- [ ] **Step 1: Make the 13 replacements** in the table.
- [ ] **Step 2: Verify the search is empty.** Run the Grep tool with pattern `var\(--text-secondary\)|var\(--text\)|--border-color|var\(--input-height[,)]` over `C:/Dev/Shadowcat/src`. Expected: no matches. (`--input-height-coarse` does not match, because the pattern needs `,` or `)` right after `height`.)
- [ ] **Step 3: Run** `test` and `typecheck` for `@shadowcat/module-actors`, `@shadowcat/module-conditions`, `@shadowcat/module-scene-tools`, `@shadowcat/module-asset-browser`, `@shadowcat/module-combat-tracker` and `@shadowcat/ui-kit`. Expected: all pass.
- [ ] **Step 4: Visual check** (G12):
  - flow `player-play`, profile `desktop-1920`, `player-a/11-open-own-sheet.png`. Expected: hint text is muted, not bright.
  - flow `gm-session-combat-audio`, profile `desktop-1920`, `gm/17-begin-combat.png`. Expected: the tracker text matches the rest of the UI.
- [ ] **Step 5: Commit** `git commit -m "Read only defined theme tokens in hints, rows, chips and segment borders" -- <the 12 files in the table>`

### Task 5: ui-kit shared components adopt the shared layer

This task delivers the ui-kit part of taste-02, taste-01 (dialog, menu and toast entrances), taste-03 (literal sizes) and taste-15 (spacing rhythm). Because the ui-kit renders in every module, it goes before the module sweeps. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files** (all under `src/client/ui-kit/src/`): `ConfirmDialog.svelte`, `PromptDialog.svelte`, `MergeConflictModal.svelte`, `PortalChooser.svelte`, `NotificationHost.svelte`, `ContextMenu.svelte`, `TemplateControls.svelte`, `TagChips.svelte`, `MovementTagsEditor.svelte`, `ConditionTogglePalette.svelte`, `SegmentList.svelte`, `EffectsList.svelte` and `RollTooltip.svelte`. Rhythm only (Sweep step 7, which the dispatcher pastes into this brief): `EmissionEditor.svelte`, `LightEmissionEditor.svelte`, `PermissionsEditor.svelte`, `SystemTreeEditor.svelte`, `UserMultiSelect.svelte` and `VisionAssignmentsEditor.svelte`. The dispatcher also pastes the Ghost table's Task 5 rows. Tests: create `ConfirmDialog.test.ts` and `PromptDialog.test.ts`, and extend `MergeConflictModal.test.ts`, `NotificationHost.test.ts` and `ContextMenuComponent.test.ts`.

**Interfaces:** Consumes Task 2's classes and Task 1's tokens. Produces no new symbol.

- [ ] **Step 1: Write the failing tests.**

```ts
// ConfirmDialog.test.ts
test("the confirm button is the primary variant and the cancel button is quiet", () => {
  render(ConfirmDialog, { props: { title: "T", message: "M", confirmLabel: "Go", cancelLabel: "Back", onConfirm: () => {}, onCancel: () => {} } });
  expect(screen.getByRole("button", { name: "Go" }).classList.contains("btn-primary")).toBe(true);
  expect(screen.getByTestId("confirm-dialog-cancel").className).not.toMatch(/btn-/);
});
test("a danger dialog's confirm button is the filled danger variant", () => {
  render(ConfirmDialog, { props: { title: "T", message: "M", confirmLabel: "Delete", cancelLabel: "Back", danger: true, onConfirm: () => {}, onCancel: () => {} } });
  const confirm = screen.getByRole("button", { name: "Delete" });
  expect(confirm.classList.contains("btn-danger-filled")).toBe(true);
  expect(confirm.classList.contains("btn-primary")).toBe(false);
});
test("the dialog enters with the shared fade", () => {
  render(ConfirmDialog, { props: { title: "T", message: "M", confirmLabel: "Go", cancelLabel: "Back", onConfirm: () => {}, onCancel: () => {} } });
  expect(screen.getByRole("dialog").classList.contains("sc-enter")).toBe(true);
});
// PromptDialog.test.ts: the same three tests against PromptDialog's own props, with
// the cancel button found by getByTestId("prompt-dialog-cancel").
// MergeConflictModal.test.ts
test("apply is the primary button and cancel is quiet", () => {
  // render as the file's existing tests do
  expect(screen.getByRole("button", { name: /templates\.conflict\.apply|Apply/ }).classList.contains("btn-primary")).toBe(true);
});
test("the merge dialog enters with the shared fade", () => {
  // render as the file's existing tests do
  expect(screen.getByRole("dialog").classList.contains("sc-enter")).toBe(true);
});
// NotificationHost.test.ts
test("a toast enters with the shared drop entrance", () => {
  // push one notification as the file's existing tests do
  expect(toastElement.classList.contains("sc-enter-drop")).toBe(true);
});
// ContextMenuComponent.test.ts
test("the open menu enters with the shared drop entrance", () => {
  // open the menu as the file's existing tests do
  expect(menuElement.classList.contains("sc-enter-drop")).toBe(true);
});
```

  If `ConfirmDialog` or `PromptDialog` takes a required prop not listed here, read it from the component's `$props()` type and pass a synthetic value.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test`. Expected: the new tests FAIL.
- [ ] **Step 3: Change the components.**
  - `ConfirmDialog` and `PromptDialog`: the confirm button's class is `danger ? "btn-danger-filled" : "btn-primary"`. Delete the local `.confirm` and `.confirm.danger` fills and every local button background, color and border-color. This also fixes the danger confirm's text color, which used `--on-accent` on a danger fill (2.77:1 in slate-dark). The title takes `class="panel-title"`, and the local `h2` rule (margin and font size) goes: a scoped `h2` rule (0,1,1) beats `.panel-title` (0,1,0). The `.sc-dialog` element gets `sc-enter`.
  - `MergeConflictModal`: `.apply` gets `btn-primary`. Delete the local fills. The `.modal` element (`role="dialog"`) gets `sc-enter`.
  - `PortalChooser`: delete the local button fills. The destination buttons and decline stay quiet: the view offers several equal choices, so it has no primary. Its `role="dialog"` element gets `sc-enter`.
  - `NotificationHost`: each toast root element (`.sc-notify`) gets `sc-enter-drop`. The indeterminate progress bar's `sc-notify-slide` animation moves inside `@media (prefers-reduced-motion: no-preference)`, with its selector under `:global(:root:not([data-reduced-motion]))`, and the `@media (prefers-reduced-motion: reduce)` block that stops it goes. Then both the OS setting and the in-app setting stop it (G4).
  - Ghost buttons: the Ghost table's Task 5 rows. Each gets `btn-ghost`, keeps its `color`, and loses its local background, border and border-color declarations.
  - `ContextMenu`: the menu root element gets `sc-enter-drop`.
  - `TemplateControls`, `TagChips`, `MovementTagsEditor`, `ConditionTogglePalette` and `SegmentList`: delete every button background, color and border-color (G7), except on the ghost buttons above. `SegmentList`'s `.table-draw-button` becomes a quiet button. A chip or toggle that shows an on state through a local class instead gets `aria-pressed={on}`, where `on` is the state that class binds. Keep the class if layout uses it.
  - Replace every literal font size in these files with the mapping in "Shared values". The current literals are:
    - `ConditionTogglePalette`: 0.85em, 1.1em
    - `EffectsList`: 0.85em
    - `NotificationHost`: 0.9rem ×2
    - `SegmentList`: 0.75em, 0.85em ×2, 0.8em
    - `RollTooltip`: 0.85em ×3, 0.9em
    - `TagChips`: 0.8rem
  - Apply Sweep step 7 (Rhythm) to every file of this task, including the rhythm-only files.
- [ ] **Step 4: Run** `pnpm --filter @shadowcat/ui-kit test` and `typecheck`. Expected: all pass. Then use the Grep tool with pattern `font-size:\s*[0-9.]+(rem|em|px)` over `src/client/ui-kit/src`. Expected: no matches in the files of this task. Then use the Grep tool with pattern `(gap|row-gap|column-gap):\s*var\(--space-[12]\)` over the same files. Expected: only the sites the report lists as spacing inside one control.
- [ ] **Step 5: Visual check** (G12):
  - flow `gm-session-table`, profile `desktop-1920`, `gm/08-activate-keep.png`. Expected: dialog buttons quiet with one primary.
  - flow `rest-backups`, profile `desktop-1920`, `gm/09-open-restore.png`. Expected: the restore confirm dialog has exactly one filled confirm button with readable text: the filled danger variant if the dialog is opened with `danger`, the primary variant if not.
- [ ] **Step 6: Commit** `git commit -m "Use the shared button variants, entrances, type and rhythm tokens in ui-kit dialogs, menus, chips and editors" -- <the files of this task>`

### Task 6: Panel host padding

This task delivers taste-14 (panel content sits flush against the panel edge, with each panel using its own inset). It closes `rest-settings-keys-04` and the inset part of `gm-scene-prep-16`, and partly addresses `gm-session-combat-audio-10` (its alignment and readout parts stay open). Skill: `shadowcat-codebase:shadowcat-codebase-panels`.

**Files:**
- Modify: `src/modules/panels/src/panels.scss` (`.panel-slot`)
- Modify, removing the root `padding` declaration: `src/modules/settings/src/Settings.svelte` (`.panel`), `src/modules/scene-browser/src/SceneBrowserPanel.svelte`, `src/modules/notes/src/NotesPanel.svelte`, `src/modules/tables/src/TablesPanel.svelte`, `src/modules/actors/src/ActorsPanel.svelte`, `src/modules/chat/src/ChatPanel.svelte`, `src/modules/conditions/src/ConditionsPanel.svelte`, `src/modules/factions/src/FactionsPanel.svelte`, `src/modules/vfx/src/FxToolPanel.svelte` (`.fx-panel`)
- Modify, removing `padding: var(--space-1);` from the one-line `.sheet` rule: `src/modules/sheet-fallback/src/FallbackSheet.svelte`, `src/modules/sheet-item/src/ItemSheet.svelte`, `src/modules/sheet-table/src/TableSheet.svelte`, `src/modules/sheet-actor/src/ActorSheet.svelte`, `src/modules/sheet-note/src/NoteSheet.svelte`
- Create: `src/client/shell/e2e/panel-padding.spec.ts`
- Modify: `docs/site/guides/creating-a-module.md`

**Interfaces:** Consumes `--panel-padding` from Task 1. Produces the rule that every panel slot except the stage has `var(--panel-padding)` inner padding.

- [ ] **Step 1: Write the failing e2e test** in `panel-padding.spec.ts`:

```ts
test("every panel slot but the stage is padded by the panel host", async ({ page, account }) => {
  // log in, create a world named "Padding World", wait for .stage-host data-render-ready="true",
  // then open Settings with getByTestId("topbar-settings")
  const settings = page.locator('.panel-slot[data-panel="settings:panel"]');
  await expect(settings).toBeVisible();
  expect(await settings.evaluate((el) => getComputedStyle(el).paddingTop)).toBe("16px");
  const stage = page.locator('.panel-slot[data-panel="stage"]');
  expect(await stage.evaluate((el) => getComputedStyle(el).paddingTop)).toBe("0px");
  const root = settings.locator(":scope > *").first();
  expect(await root.evaluate((el) => getComputedStyle(el).paddingTop)).toBe("0px");
});
```

- [ ] **Step 2: Run** `pnpm --filter @shadowcat/shell exec playwright test e2e/panel-padding.spec.ts` (after `e2e:build`). Expected: FAIL (the slot padding is `0px`).
- [ ] **Step 3: Change the rules.**
  - `.panel-slot` gets `padding: var(--panel-padding);`.
  - Add `.panel-slot[data-panel="stage"] { padding: 0; }`, with a comment saying the stage fills its well edge to edge. The attribute value equals `STAGE_ID`, and changing one breaks the other.
  - Delete the root `padding` declaration in each of the 9 panel files and the 5 sheet files listed, so content is not inset twice. Sheets open as panels too, so they sit in a padded slot.
  - Keep each panel's internal gaps.
- [ ] **Step 4: Run** Step 2's command, then `test` and `typecheck` for the panels, settings, scene-browser, notes, tables, actors, chat, conditions, factions, vfx, sheet-fallback, sheet-item, sheet-table, sheet-actor and sheet-note packages (`@shadowcat/module-<name>`, and `@shadowcat/module-panels`). Expected: all pass.
- [ ] **Step 5: Guide.** Add one sentence: the panel host pads every panel by `--panel-padding`, so a panel's root element sets no outer padding.

  Third-party mod panels gain this inset too. That is the same kind of change as Task 2's quiet button, and it ships on the same second opinion.
- [ ] **Step 6: Visual check** (G12):
  - flow `gm-session-combat-audio`, profile `desktop-1920`, `gm/17-begin-combat.png`. Expected: the combat tracker is inset like the other panels.
  - flow `gm-first-run`, profile `desktop-1920`, `gm/17-open-settings.png`. Expected: Settings has the same inset as other panels, not double.
  - flow `gm-scene-prep`, profile `ipad-portrait`, `gm/10-open-scene-config.png`. Expected: the inset holds on the tablet layout.
- [ ] **Step 7: Commit** `git commit -m "Pad every panel from the panel host and drop per-panel root padding" -- <the files of this task>`

### Sweep procedure (pasted into Tasks 7 to 14; step 7 also into Tasks 5 and 12)

Each sweep task lists its files and the rows of the Primary and danger table it owns. The dispatcher pastes this procedure, the Shared values tables and the task's own rows of the Primary and danger table and the Ghost table into the brief. For every listed file:

1. **Buttons (G7).** Delete every `background`, `background-color`, `color` and `border-color` declaration, and the color part of a `border` shorthand (keep its width only if layout needs it), in any rule that targets a `<button>`. That includes local classes like `.danger`, `.danger-outline`, `.primary`, `.confirm` and `.active`. Keep layout and size. Delete a local class rule left with no declarations, together with its `class=` use. A button in this task's Ghost table rows instead gets `btn-ghost`, keeps its `color` declarations, and loses its background, border and border-color declarations (G7).
2. **Variants.** Add `btn-primary` or `btn-danger` to the buttons named in this task's table rows. Merge with an existing `class` attribute rather than adding a second one.
3. **State.** A button that shows on or off through a local class gets `aria-pressed={on}` instead. Inside a `role="tablist"`, it gets `role="tab"` and `aria-selected={on}`.
4. **Fields (taste-05).** On `select`, `textarea` and text-like `input` rules, delete `background`, `color`, `border`, `font`, `font-size` and `padding` declarations, so the global field look applies. Keep width, min sizes and flex or grid placement.
5. **Titles.** The heading at the top of a panel or dialog gets `class="panel-title"`. A heading that opens a section inside it gets `class="section-title"`. Do not change any heading's level. Tests find headings by level, and the level carries the outline. Delete local heading margin, size and weight rules that the class now sets.
6. **Type.** Replace every literal `font-size` with the token from the mapping table.
7. **Rhythm (taste-15).** Every `gap`, `row-gap`, `column-gap`, and vertical margin between siblings, written as a literal length, `var(--space-1)` (4px) or `var(--space-2)` (8px), becomes one rhythm token by its role:
   - `var(--gap-group)` between controls of one group (a label and its field, the buttons of one action row, the chips of one list);
   - `var(--gap-row)` between rows of a form or list (stacked setting rows, list items, message rows);
   - `var(--gap-section)` between sections of a panel (blocks that each start with a heading or a legend).
   Keep the old value only for spacing inside one control (an icon and its label inside one button, chip, tab or badge), and list each kept site in the report with that reason. Padding is not a gap: leave padding values as they are.
8. **Tests.** For each table row this task owns, add a test to the view's existing test file named `"<view> has exactly one primary button"`:
   - It asserts `container.querySelectorAll(".btn-primary")` has length 1 and that its text is the row's label (the key or the English, as the file's other tests assert copy).
   - A "none" row asserts length 0.
   - A danger row adds `"<view>'s <label> button is the danger outline"`, asserting `classList.contains("btn-danger")`.
   Run them before step 2 to see them fail.
9. **Verify.**
   - Run the Grep tool with pattern `font-size:\s*[0-9.]+(rem|em|px)` over each module directory of the task. Expected: no matches.
   - Run the Grep tool with pattern `(gap|row-gap|column-gap):\s*var\(--space-[12]\)` over the task's files. Expected: only the sites the report lists as spacing inside one control.
   - Then run `test` and `typecheck` for each package. Expected: all pass.

### Task 7: Sweep actors, conditions and factions

This task delivers the actors, conditions and factions part of taste-02, taste-03, taste-05 and taste-15. Skill: `shadowcat-codebase:shadowcat-codebase-actors-tokens`.

**Files:**
- `src/modules/actors/src/`: `ActorsPanel.svelte`, `FaceSwapPalette.svelte`, `TokenMovementControl.svelte`, `BarsEditor.svelte`, `TokenEmissionControl.svelte`, `TokenOwnerControl.svelte`, `TokenVisualControl.svelte`, `VisualKindEditor.svelte`, `TokenQuickEdit.svelte`
- Rhythm only (Sweep step 7) in `src/modules/actors/src/`: `FacingVisionControl.svelte`, `TokenBarsControl.svelte`, `TokenElevationControl.svelte`, `TokenFacingVisionControl.svelte`, `TokenIdentityHiddenControl.svelte`, `TokenLightControl.svelte`, `TokenRotationControl.svelte`, `TokenRotationLockControl.svelte`, `TokenVisionControl.svelte`
- `src/modules/conditions/src/ConditionsPanel.svelte`
- `src/modules/factions/src/FactionsPanel.svelte`
- Tests: `ActorsPanel.test.ts`, `TokenQuickEdit.test.ts`, and the conditions and factions panels' existing test files.

**Rows owned:**
- Actors panel: primary `actors.create`.
- Token quick edit: primary none, danger `actors.deleteToken`. `actors.applyVisual` stays quiet. The quick-edit section sits inside the actors panel, so a second primary would break G8.
- The conditions and factions panels: primary none.

**Titles:**
- `ActorsPanel`, `ConditionsPanel` and `FactionsPanel`: their `h3` gets `panel-title`.
- `TokenQuickEdit`: its `h4` gets `section-title`.

- [ ] **Steps 1 to 9:** the Sweep procedure.
- [ ] **Step 10: Visual check** (G12):
  - flow `player-play`, profile `desktop-1920`, `player-a/11-open-own-sheet.png`. Expected: Delete token is a red outline, not filled. Apply visual is quiet.
  - flow `player-play`, profile `ipad-portrait`, `player-a/11-open-own-sheet.png`. Expected: the same, with touch-sized buttons.
- [ ] **Step 11: Commit** `git commit -m "Use shared button, field, title and type styles in the actors, conditions and factions panels" -- <the files of this task>`

### Task 8: Sweep chat, chat card, composer, audio, ducking and combat tracker

This task delivers the session-table part of taste-02, taste-03 and taste-05. It also delivers the roll-card part of taste-10 (boxes inside boxes) and fixes the chat filters, which all look selected. Together with Task 2 that closes `rest-panels-11`; it partly addresses `gm-session-table-07` and `player-play-09`. Skills: `shadowcat-codebase:shadowcat-codebase-chat` and `shadowcat-codebase:shadowcat-codebase-combat`.

**Files:**
- `src/modules/chat/src/ChatPanel.svelte`
- `src/modules/chat-composer/src/Composer.svelte`
- `src/modules/chat-card/src/MessageCard.svelte`
- `src/modules/audio/src/AudioPanel.svelte`
- `src/modules/ducking/src/DuckingSettings.svelte`
- `src/modules/combat-tracker/src/CombatTrackerPanel.svelte`, `CombatHeader.svelte`, `CombatantRow.svelte`
- `src/client/ui-kit/src/theme.ts` (the slate-light definition)
- Tests: `ChatPanel.test.ts`, `Composer.test.ts`, `AudioPanel.test.ts`, `CombatHeader.test.ts`, and `src/client/ui-kit/src/theme.test.ts`

**Ghost:** the Ghost table's Task 8 row (`MessageCard`'s `.actor-name.link`).

**Rows owned:**
- Composer: primary `chat.composer.send`.
- Audio: primary `audio.create`.
- Combat header: primary `combatTracker.start` or `combatTracker.advance`, danger `combatTracker.delete`.
- Chat panel: primary none.

**Titles:** `CombatTrackerPanel`'s `h2` gets `panel-title`.

- [ ] **Step 1: Write the failing tests** (in addition to the Sweep procedure's tests):

```ts
// ChatPanel.test.ts
test("the channel filters are tabs and only the chosen one is selected", async () => {
  // render as the file's other tests do, with at least one channel
  const tabs = screen.getAllByRole("tab");
  expect(tabs.filter((tab) => tab.getAttribute("aria-selected") === "true")).toHaveLength(1);
  await fireEvent.click(tabs[1]);
  expect(tabs[1].getAttribute("aria-selected")).toBe("true");
  expect(tabs[0].getAttribute("aria-selected")).toBe("false");
});
test("the channel edit toggle sits outside the tab list", () => {
  // render as GM, as the file's channel-editing tests do
  const toggle = screen.getByRole("button", { name: EDIT_LABEL });
  expect(screen.getByRole("tablist").contains(toggle)).toBe(false);
});
// theme.test.ts
test("success and danger text stay readable on the chat card's surfaces in every built-in theme", () => {
  for (const def of BUILTIN_THEMES) {
    for (const surface of CARD_SURFACES) {
      expect(wcagContrast(def.tokens.success, def.tokens[surface])).toBeGreaterThanOrEqual(4.5);
      expect(wcagContrast(def.tokens.danger, def.tokens[surface])).toBeGreaterThanOrEqual(4.5);
    }
  }
});
```

  - `EDIT_LABEL` is the `chat.channels.edit` key or its English, per this file's copy convention, with a doc comment.
  - `CARD_SURFACES` is `["surface-base", "surface-raised"] as const satisfies readonly ThemeTokenName[]`, with a doc comment: `MessageCard`'s `.card` sets no background, so a card shows its panel's surface, which is `surface-base` (dockview's group background) or `surface-raised`.
  - Expected first run: the contrast test FAILS for slate-light. Computed: `success` `#1a7f5c` measures 3.99 on `surface-base` and 4.48 on `surface-raised`.
  - Fix by value, never by loosening the test: in `theme.ts`'s slate-light definition, change both `"green-500"` and `success` from `#1a7f5c` to `#146b4c`. `success` aliases `green-500` (`_semantic.scss` maps `--success` to `--green-500`), so both change together. Computed for `#146b4c` (WCAG formula): 4.66 on `surface-sunken`, 5.21 on `surface-base`, 5.86 on `surface-raised`, 6.49 on `surface-overlay`. The hue stays about 159°, so this is not the held hue change. Slate-dark and contrast-dark already pass (Computed: 5.52 and 9.82 on `surface-raised`).
- [ ] **Steps 2 to 9:** the Sweep procedure, plus:
  - The slate-light value change from Step 1.
  - `ChatPanel`: `role="tablist"` and `aria-label` move from `.strip` to a new `<div class="tabs">` inside it that wraps the filter buttons; `.tabs` gets `display: flex; flex-wrap: wrap; gap: var(--gap-group);`. `.strip` keeps `data-tour="chat.channels"` and its flex layout, and the `⚙` edit toggle stays in `.strip`, after `.tabs`, with its `aria-pressed`. Each filter button gets `role="tab"` and `aria-selected={<the same condition its class:active uses>}`, and `class:active` and the `.strip button.active` rule go (the global selected look replaces them).
  - `MessageCard` (roll card):
    - delete the `border` of `.roll-block` and `.die-chip`
    - `.die-chip.crit-success` and `.die-chip.crit-fail` set `color: var(--success)` and `color: var(--danger)` instead of `border-color`
    - `.roll-result` and `.die-chip` get `font-variant-numeric: tabular-nums`
    - `.roll-result` becomes `var(--font-size-figure)`
    - keep `.chip.recalculated`'s dashed top rule (it marks a recalculated total)
  - `CombatantRow` keeps its group-color edge. It is data, not decoration.
  - The roll card's approved "Adjust" menu is not built yet. This task changes only the card's borders, numerals and crit colors, and adds no menu.
- [ ] **Step 10: Visual check** (G12):
  - flow `gm-session-table`, profile `desktop-1920`, `gm/19-send-roll.png`. Expected: one selected chat tab; the roll card shows the result large, with no nested boxes; crit dice are colored text.
  - flow `gm-session-combat-audio`, profile `desktop-1920`, `gm/17-begin-combat.png` and `gm/26-play-playlist.png`. Expected: one primary in the tracker header and in the audio panel.
  - flow `gm-session-combat-audio`, profile `android-tablet`, `gm/26-play-playlist.png`. Expected: the same on the tablet layout.
- [ ] **Step 11: Commit** `git commit -m "Use shared styles in chat, roll cards, audio and the combat tracker, mark the chosen chat filter as selected, and darken the light theme's success green" -- <the files of this task>`

### Task 9: Sweep settings

This task delivers the Settings part of taste-02, taste-03, taste-05 and taste-15 (including the gap under each module heading). It partly addresses `gm-first-run-08`, `gm-first-run-13` and `rest-backups-04`. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files** (all under `src/modules/settings/src/`): `Settings.svelte`, `InviteManager.svelte`, `ProfileEditor.svelte`, `ChangePasswordForm.svelte`, `BackupManager.svelte`, `TrashManager.svelte`, `UserManager.svelte`, `ModuleManager.svelte`, `ThemeEditor.svelte`, `KeybindingsSection.svelte`, `PortForwardSection.svelte`, `PerformanceEditor.svelte` and `SettingRow.svelte`, with their existing test files.

**Rows owned:** Invites, Profile, Password, Backups, Trash, Users and Theme editor. Each section is its own view for G8, because Settings shows them as separate sections.

**Titles:** the Settings `h2` gets `panel-title`. Each section heading gets `section-title`.

- [ ] **Steps 1 to 9:** the Sweep procedure, plus:
  - Replace the local `.danger` and `.danger-outline` classes in `BackupManager`, `Settings`, `TrashManager` and `UserManager` with `btn-danger`.
  - `ModuleManager`: each module's `h3` gets `section-title`, the description `p` that follows it gets `margin: 0`, and the grid `gap` becomes `var(--gap-row)`. The default heading and paragraph margins inside a gapped grid make the gap of about 70px.
  - Add to `ModuleManager.test.ts`: `"a module heading and its description carry no default margins"`. It asserts the heading has class `section-title`.
- [ ] **Step 10: Visual check** (G12): flow `gm-first-run`, profile `desktop-1920`, `gm/17-open-settings.png` and `gm/24-view-member-list.png`; flow `rest-backups`, profile `desktop-1920`, `gm/09-open-restore.png`. Expected: one primary per section, destructive actions as red outlines, and module rows evenly spaced.
- [ ] **Step 11: Commit** `git commit -m "Use shared button, field, title and spacing styles across Settings" -- <the files of this task>`

### Task 10: Sweep the entry screens and the guided tour

This task delivers the entry and tour part of taste-02, taste-03 and taste-01 (the tour card's entrance and its moves on motion tokens). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- `src/modules/entry/src/views/`: `Login.svelte`, `Setup.svelte`, `Welcome.svelte`, `WorldSelect.svelte`, `HttpsNotice.svelte`
- `src/modules/onboarding/src/`: `TourOffer.svelte`, `TourHint.svelte`, `TourOverlay.svelte`, `ReplaySection.svelte`
- Tests: `Login.test.ts`, `WorldSelect.test.ts`, `src/modules/entry/src/Entry.test.ts` (Setup and Welcome render through `Entry`; they have no test file of their own), `TourOffer.test.ts`, `TourOverlay.test.ts`

**Rows owned:** Login, Setup, Welcome, World select, Tour offer and Tour card.

- [ ] **Steps 1 to 9:** the Sweep procedure, plus:
  - `WorldSelect`'s `button.danger-outline` becomes `btn-danger` (keep its coarse min-height).
  - `TourOverlay`: delete the `.next` fill. In the reduced-motion block, write the selector as `:global(:root:not([data-reduced-motion])) .spotlight`, and the same for `.card:not(.sheet)`. Its durations become `var(--motion-panel) var(--motion-ease)`. The card root gets `sc-enter-drop`.
  - Add to `TourOverlay.test.ts`: `"the tour card enters with the shared drop entrance"`, asserting the card element has class `sc-enter-drop`.
- [ ] **Step 10: Visual check** (G12): flow `gm-first-run`, profile `desktop-1920`, `gm/01-open-app.png`, `gm/05-continue-from-welcome.png`, `gm/10-create-world.png` and `gm/11-see-tour-offer.png`. Expected: one filled primary per screen, and the tour offer with one primary and two quiet choices.
- [ ] **Step 11: Commit** `git commit -m "Use shared styles on the entry screens and the guided tour" -- <the files of this task>`

### Task 11: Sweep the top bar, status bar and layout chrome

This task delivers the chrome part of taste-02 and taste-03 and the launcher entrance of taste-01. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- `src/modules/topbar/src/`: `TopBar.svelte`, `LauncherMenu.svelte`, `InvitePrompt.svelte`, `PauseControls.svelte`, `Presence.svelte`
- `src/modules/statusbar/src/StatusBar.svelte`
- `src/modules/core-ui/src/Layout.svelte`
- Tests: `TopBar.test.ts`, `LauncherMenu.test.ts`, and a new `src/modules/topbar/src/InvitePrompt.test.ts`. It renders with `setAppContextForTest` from `@shadowcat/ui-kit`, as `TopBar.test.ts` does.

**Rows owned:** Invite prompt (primary `topbar.invitePrompt.create`).

**Ghost:** the Ghost table's Task 11 row (`LauncherMenu`'s `.sc-launcher-item`).

**Other changes:**
- `InvitePrompt`'s `.primary` becomes `btn-primary`.
- Its `h2` (`1rem`) gets `panel-title`, and the local size goes.
- `Presence`'s badge and `PauseControls`' `.pause-audio`: the badge (a count) maps to `--font-size-caption`; `.pause-audio` is text, so it maps to `--font-size-label`.

- [ ] **Steps 1 to 9:** the Sweep procedure, plus:
  - `LauncherMenu`'s menu root gets `sc-enter-drop`.
  - Add to `LauncherMenu.test.ts`: `"the open launcher enters with the shared drop entrance"`.
  - Leave the launcher's emoji glyphs as they are. Replacing them is the held icon-set item.
- [ ] **Step 10: Visual check** (G12): flow `gm-first-run`, profile `desktop-1920`, `gm/16-open-launcher.png`; flow `player-play`, profile `ipad-portrait`, `player-a/15-send-roll.png`. Expected: quiet chrome buttons, a launcher that opens with no layout jump, and the top bar fitting the portrait tablet.
- [ ] **Step 11: Commit** `git commit -m "Use shared styles in the top bar, status bar and layout chrome" -- <the files of this task>`

### Task 12: Sweep game settings, scene browser, scene tools and the stage controls

This task delivers the scene-prep part of taste-02, taste-03 and taste-05. It partly addresses `gm-session-table-17`. Skill: `shadowcat-codebase:shadowcat-codebase-scene-rendering`.

**Files:**
- `src/modules/game-settings/src/GameSettingsPanel.svelte`
- `src/modules/scene-browser/src/SceneBrowserPanel.svelte`, `LevelsEditor.svelte`
- `src/modules/scene-tools/src/`: `ToolRail.svelte`, `AssetPicker.svelte`, `DormantRegionList.svelte`, `PortalTargetFields.svelte`, `RegionTriggerTeleportEditor.svelte`
- `src/modules/stage/src/LevelSwitcher.svelte`, `Stage.svelte`
- Rhythm only (Sweep step 7): `src/modules/vfx/src/FxToolPanel.svelte`
- Tests: `SceneBrowserPanel.test.ts`, `ToolRail.test.ts`, `DormantRegionList.test.ts`, `GameSettingsPanel.touch.test.ts`

**Rows owned:**
- Scene browser: primary `sceneBrowser.create`.
- Scene tools: danger `tools.delete` in `ToolRail` and `DormantRegionList`.
- Game settings: primary none.

**Ghost:** the Ghost table's Task 12 row (`SceneBrowserPanel`'s `.picker button`).

**Titles:**
- `GameSettingsPanel`'s `h2` gets `panel-title`, and its ambience `h4` gets `section-title`.
- `SceneBrowserPanel`'s `h3` gets `panel-title`.

**Type:** `ToolRail`'s `.tool.emote` (`1.25rem`) maps to `--font-size-icon`, and `SceneBrowserPanel`'s `.badge` (`0.75em`) maps to `--font-size-caption`.

- [ ] **Steps 1 to 9:** the Sweep procedure. The raw option labels in `GameSettingsPanel` belong to Task 15. Leave them.
- [ ] **Step 10: Visual check** (G12): flow `gm-scene-prep`, profiles `desktop-1920` and `ipad-landscape`, `gm/10-open-scene-config.png`. Expected: selects matching the fields, one heading style, and the tool rail's active tool shown by the accent border.
- [ ] **Step 11: Commit** `git commit -m "Use shared styles in game settings, the scene browser, scene tools and stage controls" -- <the files of this task>`

### Task 13: Sweep the asset browser and the panel manager chrome

This task delivers the asset-browser and panel-chrome part of taste-02, taste-03 and taste-05, and the panel-menu entrance of taste-01. It partly addresses `rest-assets-11`. The floating window's drag strip is Task 19. Skills: `shadowcat-codebase:shadowcat-codebase-assets` and `shadowcat-codebase:shadowcat-codebase-panels`.

**Files:**
- `src/modules/asset-browser/src/`: `AssetBrowser.svelte`, `PreviewPane.svelte`, `BulkBar.svelte`, `AssetList.svelte`, `AssetGrid.svelte`, `FilterBar.svelte`, `UploadQueue.svelte`, `PickConfirmBar.svelte`
- `src/modules/panels/src/`: `DockChips.svelte`, `CompactSwitcher.svelte`, `PanelMenu.svelte`, `panels.scss`, and `engine/dockview.ts` (only the tab menu button's `className`)
- Tests: `AssetBrowser.test.ts`, `PreviewPane.test.ts`, `BulkBar.test.ts`, `PanelMenu.test.ts`

**Rows owned:** Asset browser (primary `assetBrowser.upload`, danger `assetBrowser.delete` in `PreviewPane` and `BulkBar`).

**Ghost:** the Ghost table's Task 13 rows: the asset stars, `PreviewPane`'s tag chip button and `.mini`, `CompactSwitcher`'s `.switcher-btn`, `PanelMenu`'s `.sc-panel-menu-item` and the tab menu button `.sc-tab-menu-btn`. The star's on state keeps its accent color and gains `aria-pressed` (Sweep step 3); `.btn-ghost` draws no selected bar, so the color alone shows it.

**Type:**
- The `.order-badge` in `AssetList` and `AssetGrid`, and `.sc-tab-badge` in `panels.scss`, map to `--font-size-caption`.
- The `1.1rem` stars map to `--font-size-icon`.
- `CompactSwitcher`'s `.switcher-btn` maps to `--font-size-icon`.
- `PanelMenu`'s hint maps to `--font-size-label`.

- [ ] **Steps 1 to 9:** the Sweep procedure, plus:
  - `PreviewPane`'s local `.danger` becomes `btn-danger`.
  - `PanelMenu`'s popover root gets `sc-enter-drop`. Add to `PanelMenu.test.ts`: `"the panel menu enters with the shared drop entrance"`.
  - Leave the `--dv-floating-titlebar-*` variables in `panels.scss` alone. Task 19 removes them with the strip.
- [ ] **Step 10: Visual check** (G12): flow `rest-assets`, profile `desktop-1920`, `gm/12-open-asset-preview.png`; flow `rest-notes-tables`, profile `desktop-1920`, `gm/12-save-note-body.png`. Expected: one filled Upload button, a red-outline Delete in the preview, stars with no box at rest, quiet panel chips and tab menu buttons with no box.
- [ ] **Step 11: Commit** `git commit -m "Use shared styles in the asset browser and panel chrome" -- <the files of this task>`

### Task 14: Sweep notes, tables and the sheets

This task delivers the notes, tables and sheets part of taste-02, taste-03 and taste-05. It partly addresses `rest-notes-tables-07`, `player-character-12` and `player-play-15`. Skills: `shadowcat-codebase:shadowcat-codebase-tables-notes` and `shadowcat-codebase:shadowcat-codebase-sheets`.

**Files:**
- `src/modules/notes/src/NotesPanel.svelte`, `NoteTree.svelte`
- `src/modules/tables/src/TablesPanel.svelte`
- `src/modules/sheet-actor/src/ActorSheet.svelte`
- `src/modules/sheet-item/src/ItemSheet.svelte`
- `src/modules/sheet-note/src/NoteSheet.svelte`
- `src/modules/sheet-fallback/src/FallbackSheet.svelte`
- every `.svelte` file under `src/modules/sheet-table/src/` and `src/modules/sheet-playlist/src/` that styles a button, heading or field
- Tests: `NotesPanel.test.ts`, `TablesPanel.test.ts`, `NoteSheet.test.ts`

**Rows owned:**
- Notes: primary `notes.newNote`.
- Tables: primary `tables.newTable`.
- Note sheet: primary `sheetNote.save`.
- Actor, item, table, playlist and fallback sheets: primary none.

**Titles:**
- The `h3` of `NotesPanel` and `TablesPanel`, and each sheet's title `h2`, get `panel-title`.
- Sheet `h3` section headings, the `PlaylistSheet` `h4` and the sheet-table `RowEditor` `h4` get `section-title`.

- [ ] **Steps 1 to 9:** the Sweep procedure.
- [ ] **Step 10: Visual check** (G12): flow `rest-notes-tables`, profile `desktop-1920`, `gm/12-save-note-body.png` and `gm/15-open-weather-table.png`; flow `player-play`, profile `desktop-1920`, `player-a/16-read-presented-note.png`. Expected: one primary per panel or sheet, and section headings in one style.
- [ ] **Step 11: Commit** `git commit -m "Use shared styles in notes, tables and the document sheets" -- <the files of this task>`

### Task 15: Plain copy for settings choices, audio and the composer, and sentence case

This task delivers taste-07 (engine identifiers and internal jargon shown to users) and taste-08 (Title Case labels). Skills: `shadowcat-codebase:shadowcat-codebase-client-shell` and `shadowcat-codebase:shadowcat-codebase-chat`.

**Files:**
- Modify: `src/client/ui-kit/src/locales/en.ts`
- Modify: `src/modules/game-settings/src/GameSettingsPanel.svelte`
- Modify: `src/modules/audio/src/AudioPanel.svelte`
- Create: `src/modules/audio/src/duckPercent.ts` and `duckPercent.test.ts`
- Modify: `src/modules/chat-composer/src/Composer.svelte`
- Modify: `src/modules/sheet-table/src/EntryEditor.svelte` (comment only)
- Create: `src/modules/game-settings/src/GameSettingsPanel.labels.test.ts`
- Update tests that assert old copy: `src/client/shell/e2e/onboarding.spec.ts`, `src/client/shell/e2e/light-midwalk.spec.ts`, `src/modules/onboarding/src/OnboardingHost.test.ts`, `TourOffer.test.ts`, `controller.svelte.test.ts`, `src/modules/chat-composer/src/Composer.test.ts`, `AudioPanel.test.ts`
- Comments naming old labels: `src/modules/onboarding/src/controller.svelte.ts`, `progress.ts`
- Modify: `docs/site/guides/creating-a-module.md` (the tours section that names the three offer buttons)

**Copy changes in `en.ts`** (exact values):

| Key | New value |
|---|---|
| `onboarding.offer.start` | `Take the tour` |
| `onboarding.offer.later` | `Not now` |
| `onboarding.offer.never` | `Turn off tours` |
| `assetBrowser.title` | `Asset browser` |
| `tools.select` | `Select / move` |
| `levels.ghostOtherLevels` | `Show other levels faintly` |
| `audio.duckGain` | `Music volume now: {percent}%` (the placeholder changes from `{gain}` to `{percent}`) |
| `chat.composer.rollMode` | `Who sees the roll` |
| `chat-composer.tour.rollMode.title` | `Who sees the roll` |
| `chat.composer.docLinkButton` (new) | `Link` |
| `audio.untitledTrack` (new) | `Untitled track` |
| `gameSettings.option.movementRestriction.visible` (new) | `Only where it can see now` |
| `gameSettings.option.movementRestriction.revealed` (new) | `Anywhere already explored` |
| `gameSettings.option.movementRestriction.unrestricted` (new) | `Anywhere (walls still block)` |
| `gameSettings.option.movementModel.gridStepped` (new) | `Cell by cell` |
| `gameSettings.option.movementModel.continuous` (new) | `Free movement` |
| `gameSettings.option.gridKind.square` (new) | `Square` |
| `gameSettings.option.gridKind.hex` (new) | `Hex` |
| `gameSettings.option.lightMode.globalIllumination` (new) | `Everything lit` |
| `gameSettings.option.lightMode.environmentLight` (new) | `Scene light and placed lights` |
| `gameSettings.option.diagonal.chebyshev` (new) | `Every diagonal costs 1` |
| `gameSettings.option.diagonal.alternating` (new) | `Diagonals alternate 1 and 2` |
| `gameSettings.option.diagonal.euclidean` (new) | `Diagonals cost about 1.4` |
| `gameSettings.option.diagonal.manhattan` (new) | `Every diagonal costs 2` |
| `gameSettings.option.diagonal.approximate` (new) | `Every diagonal costs 1.5` |
| `gameSettings.option.diagonal.orthogonal` (new) | `No diagonal moves` |
| `gameSettings.option.easing.easeInOut` (new) | `Smooth` |
| `gameSettings.option.easing.linear` (new) | `Even speed` |

The meanings come from the server's definitions:
- Visible: only cells the mover sees now. Revealed: anywhere already explored. Unrestricted: no sight gate, but walls still apply.
- GlobalIllumination lights everything. EnvironmentLight is ambient light plus placed lights.
- Diagonal costs: chebyshev 1, alternating 1 then 2, euclidean √2, manhattan 2, approximate 1.5, orthogonal no diagonals.

**Interfaces:**
- Produces `duckPercent(gain: number): number` in `duckPercent.ts`. It returns `Math.round(gain * 100)`: the music's current level as a percentage of full volume. `ctx.audio.duck.gain` is the live gain (`DuckController` in `@shadowcat/core`), so the readout is 100 while no one speaks and drops while ducking pulls the music down. The label therefore says "now" and claims nothing about speech. Doc comment with `@example`.
- In `GameSettingsPanel`, one label map per choice constant, for example `const MOVEMENT_LABEL: Record<(typeof MOVEMENT)[number], string>`, mapping each value to its key above. Likewise `MOVEMENT_MODEL_LABEL`, `GRID_KIND_LABEL`, `LIGHTMODE_LABEL`, `DIAGONAL_LABEL` and `EASING_LABEL`, each with a doc comment.

- [ ] **Step 1: Write the failing tests.**

```ts
// GameSettingsPanel.labels.test.ts — render as GameSettingsPanel.touch.test.ts does, as GM, with a scene selected
const RAW = ["visible", "revealed", "unrestricted", "square", "hex", "grid-stepped", "continuous",
  "environmentLight", "globalIllumination", "chebyshev", "alternating", "euclidean", "manhattan",
  "approximate", "orthogonal", "easeInOut", "linear"];
test("every movement, grid, light, diagonal and easing choice shows a plain label, never its stored value", () => {
  const options = [...document.querySelectorAll("option")];
  const shown = options.filter((o) => RAW.includes(o.value));
  expect(shown.length).toBeGreaterThanOrEqual(RAW.length);
  for (const o of shown) expect(RAW).not.toContain(o.textContent?.trim());
});
// duckPercent.test.ts
test("duckPercent turns a 0 to 1 gain into a whole percentage", () => {
  expect(duckPercent(1)).toBe(100);
  expect(duckPercent(0.35)).toBe(35);
  expect(duckPercent(0.333)).toBe(33);
  expect(duckPercent(0)).toBe(0);
});
// AudioPanel.test.ts
test("a playing track shows its playlist track name, then the asset's file name, never the asset id", async () => {
  // one track from a playlist whose track has name "Rain loop"; one bare asset whose original_name is "harbor.ogg"
  expect(await screen.findByText("Rain loop")).toBeTruthy();
  expect(await screen.findByText("harbor.ogg")).toBeTruthy();
  expect(screen.queryByText(ASSET_ID)).toBeNull();
});
// Composer.test.ts
test("the document-link button reads Link and keeps its descriptive title", () => {
  const button = screen.getByTestId("doc-link-trigger");
  expect(button.textContent?.trim()).toBe(LINK_LABEL); // "chat.composer.docLinkButton" or "Link", per this file's copy convention
  expect(button.getAttribute("title")).toBe(INSERT_TITLE); // the chat.composer.insertDocLink key or its English
});
```

  `RAW`, `ASSET_ID`, `LINK_LABEL` and `INSERT_TITLE` each get a doc comment. In `AudioPanel.test.ts`, `ASSET_ID` is the id the test's playing track uses.
- [ ] **Step 2: Run** the four packages' tests. Expected: the new tests FAIL.
- [ ] **Step 3: Change the code.**
  - Add the keys to `en.ts`.
  - In `GameSettingsPanel`, each `{#each <CONST> as v}<option value={v}>{v}</option>{/each}` (nine sites, over `MOVEMENT`, `MOVEMENT_MODEL`, `LIGHTMODE`, `DIAGONAL`, `EASING` and `GRID_KIND`) renders `{t(<CONST>_LABEL[v])}`. The `value` attribute stays the stored value.
  - In `AudioPanel`, the duck readout passes `{ percent: duckPercent(ctx.audio.duck.gain) }`.
  - `displayName` returns, in order:
    1. the playing playlist track's `name`, when `playlist` and `trackIndex` resolve to a `PlaylistTrack` with a non-empty name
    2. the asset's `original_name`, read by the effect that already calls `getAssetMeta` for `duration_ms` (store it beside the duration)
    3. `t("audio.untitledTrack")`
    It never returns the asset id.
  - In `Composer`, the visible text `@doc` becomes `{t("chat.composer.docLinkButton")}`. The `title` stays.
  - In `EntryEditor`, the comment that names the composer's `@doc` picker names "the composer's document-link picker" instead.
- [ ] **Step 4: Update the old-copy tests and comments.**
  - Run the Grep tool for each old string over `C:/Dev/Shadowcat/src` and `C:/Dev/Shadowcat/docs`: `Take Tour`, `Not Now`, `Disable Tutorials`, `Asset Browser`, `Select / Move`, `Ghost other levels`, `Duck gain`, `Roll mode`.
  - Update each test assertion, e2e locator and test name to the new copy, and each comment that names the label. This also covers the three offer buttons named in the module guide's tours section.
  - Skip `docs/ux-audit/` and `.superpowers/`: they quote the copy as it was.
  - Expected afterwards: the Grep tool finds each old string only in those two folders.
- [ ] **Step 5: Run** `test` and `typecheck` for `@shadowcat/ui-kit`, `@shadowcat/module-game-settings`, `@shadowcat/module-audio`, `@shadowcat/module-chat-composer`, `@shadowcat/module-onboarding`, `@shadowcat/module-sheet-table` and `@shadowcat/module-scene-tools`. Then run `pnpm --filter @shadowcat/shell exec playwright test e2e/onboarding.spec.ts e2e/light-midwalk.spec.ts` after `e2e:build`. Expected: all pass.
- [ ] **Step 6: Visual check** (G12):
  - flow `gm-scene-prep`, profile `desktop-1920`, `gm/10-open-scene-config.png`. Expected: plain choice labels.
  - flow `gm-session-combat-audio`, profile `desktop-1920`, `gm/26-play-playlist.png`. Expected: a track name, and "Music volume now:" with a percentage.
  - flow `gm-first-run`, profile `desktop-1920`, `gm/11-see-tour-offer.png`. Expected: "Take the tour", "Not now" and "Turn off tours".
- [ ] **Step 7: Commit** `git commit -m "Show plain labels for scene choices, ducking and tracks, and use sentence case on tour and tool labels" -- <the files of this task>`

### Task 16: Entry brand

This task delivers taste-06 (the entry screens have no identity, and the login card is pinned to the top). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Create: `src/modules/entry/src/EntryBrand.svelte`
- Modify: `src/modules/entry/src/Entry.svelte`
- Modify: `src/modules/entry/src/views/Login.svelte`, `Setup.svelte`, `Welcome.svelte`, `WorldSelect.svelte` (the `.entry` margin)
- Modify: `src/modules/topbar/src/TopBar.svelte`
- Modify: `src/client/ui-kit/src/locales/en.ts`
- Modify: `src/client/shell/index.html` (the `<title>`)
- Tests: `src/modules/entry/src/Entry.test.ts`, `src/modules/topbar/src/TopBar.test.ts`

**Pinned values:**
- `app.name` becomes `Shadowcat`, and the index.html `<title>` becomes `Shadowcat`.
- New key `app.tagline`: `A virtual tabletop you host yourself.`
- The mark is `basePath() + "/icon-192.png"` (`basePath` from `@shadowcat/core`; the file is `src/client/shell/public/icon-192.png`). It renders at 64×64 on the entry screens and 24×24 in the top bar, with `alt=""`, because the product name is in text beside it.

**Interfaces:** `EntryBrand` takes no props. It renders `<img class="brand-mark">` and `<p class="brand-tagline">` with `t("app.tagline")`. It has a doc comment.

- [ ] **Step 1: Write the failing tests.**

```ts
// Entry.test.ts
test("the entry screen shows the mark and the tagline above the login form", async () => {
  // render Entry as the file's login tests do
  const mark = await waitFor(() => document.querySelector("img.brand-mark") as HTMLImageElement);
  expect(mark.getAttribute("alt")).toBe("");
  expect(mark.getAttribute("src")?.endsWith("/icon-192.png")).toBe(true);
  expect(screen.getByText("A virtual tabletop you host yourself.")).toBeTruthy();
});
// TopBar.test.ts
test("the top bar shows the small mark before the product name", () => {
  // render as the file's other tests do
  const mark = document.querySelector("img.app-mark");
  expect(mark?.getAttribute("width")).toBe("24");
  expect(mark?.getAttribute("alt")).toBe("");
});
```

- [ ] **Step 2: Run** the entry and topbar tests. Expected: FAIL.
- [ ] **Step 3: Build it.**
  - `Entry.svelte` wraps every view in `<div class="entry-shell">`: `min-height: 100dvh; display: grid; place-content: center; justify-items: center; gap: var(--gap-section); padding: var(--space-6) var(--space-4);`.
  - `<EntryBrand />` comes first, then the current view. Its hard-coded `Loading…` goes through a new key `entry.loading`: `Loading…`.
  - In `Login`, `Setup`, `Welcome` and `WorldSelect`, the `.entry` `margin: 4rem auto` becomes `margin: 0`, so the shell centers the card on both axes. Keep each file's `max-width`.
  - `TopBar` puts `<img class="app-mark" width="24" height="24" alt="">` before `<strong class="app">`.
  - Update any test that asserts the lowercase `shadowcat` product name. Use the Grep tool with the pattern `"shadowcat"` over `src/**/*.test.ts` and `src/client/shell/e2e`.
- [ ] **Step 4: Run** `test` and `typecheck` for `@shadowcat/module-entry`, `@shadowcat/module-topbar`, `@shadowcat/ui-kit` and `@shadowcat/shell`. Expected: all pass.
- [ ] **Step 5: Visual check** (G12):
  - flow `gm-first-run`, profile `desktop-1920`, `gm/01-open-app.png`, `gm/05-continue-from-welcome.png` and `gm/10-create-world.png`. Expected: the mark and tagline above a card centered on the page.
  - flow `gm-first-run`, profile `ipad-portrait`, `gm/01-open-app.png`. Expected: the same, fitting the portrait tablet with no scroll.
- [ ] **Step 6: Commit** `git commit -m "Give the entry screens a centered layout with the product mark and tagline" -- <the files of this task>`

### Task 17: Token nameplate pill and bubble clearance

This task delivers the kept parts of taste-12: the stroked nameplate becomes a dark pill, and a chat bubble no longer covers it. The pill's size is defined once, in `@shadowcat/render`; the renderer draws from it and the chat bubbles import it. Skills: `shadowcat-codebase:shadowcat-codebase-scene-rendering` and `shadowcat-codebase:shadowcat-codebase-chat`.

**Files:**
- Create: `src/client/render/src/nameplate.ts` and `src/client/render/src/nameplate.test.ts`
- Modify: `src/client/render/src/index.ts` (one export line)
- Modify: `src/client/render/src/pixi-backend.ts` (`updateTokenPlate`)
- Test: `src/client/render/src/pixi-backend.test.ts` (describe `"PixiBackend.updateTokenPlate"`)
- Modify: `src/modules/chat-bubbles/src/BubbleOverlay.svelte`, test `BubbleOverlay.test.ts`

**Interfaces:**
- Produces, in `nameplate.ts`, each with a doc comment and an `@example`:
  - `interface NameplateMetrics { barHeight: number; fontSize: number; padX: number; padY: number; pillHeight: number }`, every member documented, in scene units.
  - `const NAMEPLATE_GAP = 2`: the scene-unit gap between the token's top edge and the pill's bottom.
  - `nameplateMetrics(w: number, h: number): NameplateMetrics` with `barHeight = Math.max(6, Math.min(w, h) * 0.12)`, `fontSize = Math.max(12, barHeight * 1.6)` (both as now), `padY = fontSize * 0.15`, `padX = fontSize * 0.4` and `pillHeight = fontSize + 2 * padY`.
  - `nameplateClearance(w: number, h: number): number`, returning `nameplateMetrics(w, h).pillHeight + NAMEPLATE_GAP`: how far above a token's top edge a bubble must sit to clear the pill.
- `index.ts` adds `export { nameplateClearance } from "./nameplate";` and nothing else. This is the one exported surface the plan adds (G14). `nameplateMetrics`, `NameplateMetrics` and `NAMEPLATE_GAP` stay file exports. Their `@example`s call the symbol with no import line: the example checker compiles each example beside its host module, so file-level symbols are in scope. `nameplateClearance`'s `@example` imports it from `@shadowcat/render`.
- Consumes, in `BubbleOverlay`: `nameplateClearance` from `@shadowcat/render`, which `@shadowcat/module-chat-bubbles` already depends on.

**Pinned values in `updateTokenPlate`:**
- `const PLATE_BACKDROP = { color: 0x000000, alpha: 0.6 }` is a module constant in `pixi-backend.ts` with a doc comment. The bar track and the new pill both use it, so no new color appears.
- `updateTokenPlate` reads `barHeight`, `fontSize`, `padX`, `padY` and `pillHeight` from `nameplateMetrics(w, h)` and computes none of them itself.
- The pill is a `Graphics` `roundRect` of width `text.width + 2 * padX` and height `pillHeight`, with radius `pillHeight / 2`. It is centered on x = 0, and its bottom sits at `-h / 2 - NAMEPLATE_GAP`.
- The text drops its `stroke` and sits anchored `(0.5, 1)` at `y = -h / 2 - NAMEPLATE_GAP - padY`.
- The pill is added to `plate` before the text.

- [ ] **Step 1: Write the failing tests.**

```ts
// nameplate.test.ts
test("nameplateClearance is the nameplate pill's height plus its gap", () => {
  expect(nameplateClearance(40, 40)).toBeCloseTo(17.6);
  expect(nameplateClearance(100, 100)).toBeCloseTo(26.96);
});
test("nameplateMetrics keeps the current font size formula", () => {
  expect(nameplateMetrics(40, 40).fontSize).toBe(12);
  expect(nameplateMetrics(100, 100).fontSize).toBeCloseTo(19.2);
});
// pixi-backend.test.ts — update the existing first test of the describe
test("a spec with a nameplate and two bars draws a backdrop pill, the text, and a track plus label per bar", () => {
  // same setup as now
  expect(plate.children).toHaveLength(6);
  expect(pathActions(plate.children[0] as unknown as GraphicsInstructionLog)).toContain("roundRect");
  expect((plate.children[1] as Text).text).toBe("Goblin");
  expect((plate.children[1] as Text).anchor.y).toBeCloseTo(1);
  expect(pathActions(plate.children[2] as unknown as GraphicsInstructionLog).filter((a) => a === "rect")).toHaveLength(2);
  expect(pathActions(plate.children[4] as unknown as GraphicsInstructionLog).filter((a) => a === "rect")).toHaveLength(1);
});
test("the drawn pill and the exported clearance agree", () => {
  // same setup as the test above, with the token's w and h as W and H
  const [, y, , height] = roundRectData(plate.children[0] as unknown as GraphicsInstructionLog);
  expect(height + NAMEPLATE_GAP).toBeCloseTo(nameplateClearance(W, H));
  expect(y + height).toBeCloseTo(-H / 2 - NAMEPLATE_GAP);
});
// BubbleOverlay.test.ts
it("a bubble sits above the token's nameplate, not on it", async () => {
  // place a token as "a new message from a placed token raises one bubble above the token" does
  // expected y = the token's top edge minus nameplateClearance(box.w, box.h), through stageView.sceneToScreen
  expect(parseFloat(bubbleEl.style.top)).toBeCloseTo(expectedTop);
});
```

  - `roundRectData(g: GraphicsInstructionLog): number[]` is a new test helper beside `pathActions`, with a doc comment and an `@example`. It returns the `data` array of the first path instruction whose `action` is `"roundRect"`. Pixi records `roundRect(x, y, w, h, radius)` in that argument order, so index 1 is y and index 3 is the height.
  - `W` and `H` are the width and height the existing test's token spec uses.
  - If `BubbleOverlay` places a bubble with something other than `style.top`, assert the property it does write.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/render test` and `pnpm --filter @shadowcat/module-chat-bubbles test`. Expected: the new and updated tests FAIL.
- [ ] **Step 3: Build it.** Create `nameplate.ts` and its export, then draw the pill in `updateTokenPlate` with the pinned values. In `BubbleOverlay`, the anchor becomes `sceneToScreen({ x: box.x, y: box.y - box.h / 2 - nameplateClearance(box.w, box.h) })`.
- [ ] **Step 4: Run** `test` and `typecheck` for `@shadowcat/render` and `@shadowcat/module-chat-bubbles`, then `pnpm docs:check-examples`. Expected: all pass, and the examples check reports no failure for `nameplate.ts`.
- [ ] **Step 5: Visual check** (G12): flow `gm-session-combat-audio`, profile `desktop-1920`, `gm/17-begin-combat.png`; flow `player-play`, profile `ipad-portrait`, `player-a/15-send-roll.png`. Expected: names in a dark pill, and the roll bubble fully above the name.
- [ ] **Step 6: Commit** `git commit -m "Draw token names on a backdrop pill and lift chat bubbles above them, from one nameplate size definition" -- <the files of this task>`

### Task 18: Sharp, right-sized 3D dice

This task delivers taste-11 (the dice are blurry and too large on big screens). Skill: `shadowcat-codebase:shadowcat-codebase-dice-3d`.

Start only after the dispatcher confirms that the dice click work (commit `6f326763`, which takes only primary presses on the dice layer so right and middle clicks reach the stage, and its follow-up round) has committed, and `git status --short -- src/modules/dice-3d` prints nothing. That work edits `DiceOverlay.svelte` and `DiceOverlay.test.ts` too. This task must not change how the dice layer handles pointer presses.

**Files:**
- Modify: `src/modules/dice-3d/src/DiceEngine.ts`, test `DiceEngine.test.ts`
- Modify: `src/modules/dice-3d/src/DiceOverlay.svelte`, test `DiceOverlay.test.ts`
- Modify: `src/modules/dice-3d/src/performanceSeam.ts`

**Pinned values:**
- `LABEL_TEXTURE_SIZE` becomes `256`.
- `MAX_PIXEL_RATIO = 2`, `MAX_DIE_SCREEN_PX = 200` and `DIE_HEIGHT_FRACTION = 0.5` (the share of the overlay height one die spans at the base camera distance) are module constants with doc comments. The base camera position stays `(0, 12, 6)`.

**Interfaces (all in `DiceEngine.ts`, exported from the file only, not from the package `index.ts`):**
- `dicePixelRatio(devicePixelRatio: number, renderScale: number): number` returns `Math.min(devicePixelRatio || 1, MAX_PIXEL_RATIO) * renderScale`.
- `cameraDistanceScale(heightPx: number): number` returns `Math.max(1, heightPx * DIE_HEIGHT_FRACTION / MAX_DIE_SCREEN_PX)`.
- `DiceEngineOpts` gains `pixelRatio: number`, with a doc comment. The engine calls `renderer.setPixelRatio(opts.pixelRatio)` right after it creates the renderer.
- `resize(width, height)` also sets the camera position to the base position times `cameraDistanceScale(height)`, then points it at the origin as now.
- `performanceSeam.ts` gains `renderScalePreferred(ctx: PerformanceReader): number`, returning `ctx.performance.current.renderScale`, beside `antialiasPreferred`. Do not add it to the package `index.ts`.
- The `@example`s of `dicePixelRatio`, `cameraDistanceScale` and `renderScalePreferred` call the function with no import line. They are not exported from the package root, and the example checker compiles each example beside its host module, so file-level symbols are in scope.
- `DiceOverlay` passes `pixelRatio: dicePixelRatio(globalThis.devicePixelRatio, renderScalePreferred(ctx))`.

- [ ] **Step 1: Write the failing tests** in `DiceEngine.test.ts`. Add `setPixelRatio` to the mocked renderer, and give the mocked camera's `position` what `resize` uses.

```ts
it("dicePixelRatio follows the device up to 2 and applies the render scale", () => {
  expect(dicePixelRatio(3, 1)).toBe(2);
  expect(dicePixelRatio(1.5, 1)).toBe(1.5);
  expect(dicePixelRatio(2, 0.5)).toBe(1);
  expect(dicePixelRatio(0, 1)).toBe(1);
});
it("cameraDistanceScale keeps one die at most 200px tall", () => {
  expect(cameraDistanceScale(400)).toBe(1);
  expect(cameraDistanceScale(1080)).toBeCloseTo(2.7);
  expect(cameraDistanceScale(0)).toBe(1);
});
it("the renderer draws at the pixel ratio it is given", async () => {
  // construct and init the engine as the file's other tests do, with pixelRatio: 2
  expect(renderers[0].setPixelRatio).toHaveBeenCalledWith(2);
});
it("resize moves the camera back on a tall overlay", async () => {
  // after init, engine.resize(800, 1080)
  expect(cameraPosition.y).toBeCloseTo(12 * 2.7);
  expect(cameraPosition.z).toBeCloseTo(6 * 2.7);
});
```

- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-dice-3d test`. Expected: FAIL.
- [ ] **Step 3: Build it** with the pinned values. Update `DiceOverlay.test.ts` if it asserts the exact engine options.
- [ ] **Step 4: Run** `test` and `typecheck` for `@shadowcat/module-dice-3d`. Expected: all pass.
- [ ] **Step 5: Visual check** (G12):
  - flow `gm-session-table`, profile `desktop-1920`, `gm/19-send-roll.png`, and flow `gm-session-combat-audio`, profile `desktop-1920`, `gm/17-begin-combat.png`. Expected: sharp die faces and labels, with a die no more than about 200px tall.
  - flow `player-play`, profile `ipad-portrait`, `player-a/15-send-roll.png`. Expected: the same on the tablet.
  - The desktop profiles render at `deviceScaleFactor: 1` (`profiles.ts`), so on them only the label texture and the size cap can show; the pixel-ratio change shows only on the tablet profiles, which use their device's scale factor. Inferred: soft numerals at a scale factor of 1 come from the label texture size and the lack of antialiasing. Not excluded: the capture's software WebGL.
  - If a die still spans more than about 200px, report the measured height. Do not tune the constant without the controller: `DIE_HEIGHT_FRACTION` is an estimate from one screenshot.
- [ ] **Step 6: Commit** `git commit -m "Render dice at the device pixel ratio with sharper labels and a size cap on tall screens" -- <the files of this task>`

### Task 19: One header for floating windows

This task delivers the floating-window part of taste-10: a floating window stacks an empty 22px drag strip above its tab row, so the window reads as boxes inside boxes. It partly addresses `rest-panels-15`. Skill: `shadowcat-codebase:shadowcat-codebase-panels`.

Read (dockview-core 7.0.2, installed under `node_modules/.pnpm/dockview-core@7.0.2`): the strip is dockview's `FloatingTitleBar`, drawn when the option `floatingGroupDragHandle` is `'titlebar'` (its default). With `'tabbar'`, no strip is drawn, and the empty space of the tab row (dockview's `VoidContainer`, class `dv-void-container`) moves the window instead. `Overlay.headerHeight` is the strip's height, or 0 with no strip. `DockviewEngine` reads and writes each floating window's outer box, so its saved rect stays right with either handle.

**Files:**
- Modify: `src/modules/panels/src/engine/dockview.ts` (the `createDockview` options in `DockviewEngine.init`, and the comments that describe the titlebar)
- Modify: `src/modules/panels/src/panels.scss` (the floating-group variables)
- Test: `src/modules/panels/src/engine/dockview.test.ts`, `src/client/shell/e2e/panels-floating.spec.ts`
- Modify: `src/client/shell/ux-walk/flows/rest-panels.spec.ts` (the `move-floating-panel` step's drag handle)

**Interfaces:** Consumes nothing from other tasks. Produces: a floating window has no `.dv-floating-titlebar`, and its move handle is its tab row's `.dv-void-container`.

- [ ] **Step 1: Write the failing tests.**

```ts
// dockview.test.ts, beside the floating rect tests (use floatingEntryOf as they do)
test("a floating window draws no separate drag strip and moves by its tab row", () => {
  // mount an engine with "chat" floating, as the floating rect tests do
  const frame = floatingEntryOf(engine.debugApi!, "chat").overlay.element;
  expect(frame.querySelector(".dv-floating-titlebar")).toBeNull();
  expect(frame.querySelector(".dv-void-container")).not.toBeNull();
});
// panels-floating.spec.ts
test("dragging a floating window by its tab row moves it, keeps its size, and survives a reload", async ({ page, account }) => {
  // log in and float Chat as the file's first test does
  const dialog = page.locator('[role="dialog"]');
  const before = (await dialog.boundingBox())!;
  const handle = (await dialog.locator(".dv-void-container").boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + 120, handle.y + handle.height / 2 + 80, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await dialog.boundingBox())!.x).toBeCloseTo(before.x + 120, 0);
  const after = (await dialog.boundingBox())!;
  expect(after.y).toBeCloseTo(before.y + 80, 0);
  expect(after.width).toBeCloseTo(before.width, 0);
  expect(after.height).toBeCloseTo(before.height, 0);
  // reload and re-enter the world as the file's keyboard-move test does
  const restored = (await page.locator('[role="dialog"]').boundingBox())!;
  expect(restored.x).toBeCloseTo(after.x, 0);
  expect(restored.y).toBeCloseTo(after.y, 0);
});
```

  `toBeCloseTo(v, 0)` allows a difference under 0.5px.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-panels test`, then `pnpm --filter @shadowcat/shell exec playwright test e2e/panels-floating.spec.ts` after `pnpm --filter @shadowcat/shell e2e:build`. Expected: both FAIL. The unit test finds the strip. In the e2e test, while the strip exists a plain drag on the tab row's empty space redocks the group instead of moving the window (Read: `VoidContainer`'s `isFloatingMoveHandle` is false inside `.dv-resize-container-with-titlebar`), so the window does not land 120px to the right.
- [ ] **Step 3: Change the engine and the skin.**
  - In `createDockview`'s options, add `floatingGroupDragHandle: "tabbar"` with the comment: "Dockview's `tabbar` handle: the tab row's empty space moves a floating window, so no separate drag strip sits above the tabs."
  - In `panels.scss`, delete `--dv-floating-titlebar-background-color` and `--dv-floating-titlebar-border-bottom`, and make the "Floating groups" comment describe the frame only (border and elevated shadow).
  - Use the Grep tool with pattern `titlebar` over `dockview.ts`. Rewrite each comment it finds so it states what is true with the `tabbar` handle: the outer box is the frame plus the tab row, `Overlay.headerHeight` is 0, and a whole-group transfer comes from a shift-drag of the tab row's empty space. Change no code these comments sit on: the outer-box reads stay correct with either handle.
  - In `rest-panels.spec.ts`, the `move-floating-panel` step drags `floating.locator(".dv-void-container")` instead of `page.locator(".dv-floating-titlebar")`.
- [ ] **Step 4: Run** Step 2's commands again. Expected: both tests pass, and every other test in `dockview.test.ts` and `panels-floating.spec.ts` passes. Then `typecheck` for `@shadowcat/module-panels` and `@shadowcat/shell`. Expected: 0 errors and 0 warnings. Then use the Grep tool with pattern `dv-floating-titlebar` over `C:/Dev/Shadowcat/src`. Expected: no matches.
- [ ] **Step 5: Visual check** (G12): flow `rest-panels`, profiles `desktop-1920` and `ipad-landscape`, `gm/11-move-floating-panel.png`. Expected: the floating window's tabs sit at its top edge with no blank strip above them, and the walk step itself passes, which shows the window moved (on the tablet profile, by touch).
- [ ] **Step 6: Commit** `git commit -m "Move floating windows by their tab row and drop the separate drag strip" -- src/modules/panels/src/engine/dockview.ts src/modules/panels/src/engine/dockview.test.ts src/modules/panels/src/panels.scss src/client/shell/e2e/panels-floating.spec.ts src/client/shell/ux-walk/flows/rest-panels.spec.ts`

### Task 20: Close out

This task delivers the tracking updates, the skill update gate and the final gates. The controller runs it after Tasks 1 to 19.

**Files:**
- Modify: `docs/ux-audit/ux-audit.md`, `docs/TODO.md`
- In the plugin checkout `C:/Users/emper/.claude/skills/shadowcat-codebase/skills/`, the skills `shadowcat-codebase-client-shell`, `shadowcat-codebase-panels`, `shadowcat-codebase-scene-rendering`, `shadowcat-codebase-chat` and `shadowcat-codebase-dice-3d`

- [ ] **Step 1: ux-audit.md.**
  - Set Status to `fixed` for `rest-panels-11`, `rest-notes-tables-15`, `gm-scene-prep-16` and `rest-settings-keys-04`, each with one line "Fixed: <what changed, in one plain sentence>."
  - For each partly addressed id, add one line "Partly fixed: <the part the shared styles fixed>. Still open: <the rest>." and leave Status `open`. The ids are `gm-first-run-08`, `gm-first-run-13`, `gm-session-table-07`, `gm-session-table-17`, `player-character-12`, `player-character-16`, `player-play-09`, `player-play-15`, `rest-assets-11`, `rest-backups-04`, `rest-notes-tables-07`, `rest-panels-15` and `gm-session-combat-audio-10`.
  - Recount the Summary table from the Status cells.
- [ ] **Step 2: TODO.md.** Add one entry per item in "Held for the owner". The heading is "Awaiting an owner decision", and each line names the item, the reason and the cost from this plan.
- [ ] **Step 3: Skill update gate.** Add the new seams, invariants and gotchas:
  - client-shell: a bare button is quiet; the variant classes and `.btn-ghost` (which may keep a local text color); modules never set a button's fill; the generic hover and press rules sit inside `:where()` at (0,0,1), so class-level fills win; `data-reduced-motion` and the gated motion layer; the title classes; the panel host padding; the new tokens; slate-light's `success` value and the success contrast test.
  - panels: the pop-out reduced-motion mirror; the `.panel-slot` padding and the stage exception tied to `STAGE_ID`; floating windows use dockview's `tabbar` drag handle, so there is no `.dv-floating-titlebar`, `Overlay.headerHeight` is 0, and walks and e2e tests drag `.dv-void-container`.
  - scene-rendering: the nameplate pill, `PLATE_BACKDROP`, and `nameplateMetrics` / `nameplateClearance` in `@shadowcat/render` as the one nameplate size definition.
  - chat: `BubbleOverlay` anchors bubbles with `nameplateClearance` from `@shadowcat/render`.
  - dice-3d: `dicePixelRatio`, `cameraDistanceScale` and `renderScalePreferred`.
  Then the controller dispatches `shadowcat-codebase:shadowcat-spec-reviewer` on the skill diff. Run `node scripts/check-skill-symbol-refs-cli.mjs` and `node scripts/check-skill-api-refs-cli.mjs` from `C:/Dev/Shadowcat`. Expected: 0 broken references. Commit and push inside the plugin checkout.
- [ ] **Step 4: Graph.** Run `graphify update .` from `C:/Dev/Shadowcat`. Expected: exit 0.
- [ ] **Step 5: Gates.** Run `pnpm gate:push`. Expected: exit 0. Do not push this repository: the campaign pushes once at its end.
- [ ] **Step 6: Commit** `git commit -m "Record the outside-audit fixes in the audit report and log the held items" -- docs/ux-audit/ux-audit.md docs/TODO.md`

## Finding coverage

| Finding | Kind | Tasks | Closes in ux-audit.md | Partly addresses |
|---|---|---|---|---|
| taste-01 motion | NEW | 1, 2, 5, 10, 11, 13 | none | none |
| taste-02 button hierarchy and selected state | OVERLAP | 2, 5, 7 to 14 | `rest-panels-11` | `gm-first-run-13`, `gm-session-table-07`, `player-play-15`, `rest-notes-tables-07` |
| taste-03 type scale and headings | NEW | 1, 3, 5, 7 to 14 | none | none |
| taste-04 undefined tokens | NEW | 4 | none | none |
| taste-05 native form controls | OVERLAP | 3, 6, 7 to 14 | `gm-scene-prep-16`, `rest-notes-tables-15` | `gm-first-run-08`, `gm-session-table-17`, `player-character-12`, `rest-backups-04`, `rest-assets-11` |
| taste-06 entry identity | NEW | 16 | none | none |
| taste-07 engine identifiers and jargon in copy | NEW | 15 | none | none |
| taste-08 Title Case | NEW | 15 | none | none |
| taste-09 emoji icons | NEW | held | none | none |
| taste-10 boxes inside boxes | OVERLAP | 3, 8, 19 | none | `player-character-16`, `rest-panels-15`, `player-play-09` |
| taste-11 blurry dice | NEW | 18 | none | none |
| taste-12 stage look | NEW | 17 (part dropped) | none | none |
| taste-13 neutral hue | NEW | held | none | none |
| taste-14 panel inset | OVERLAP | 6 | `rest-settings-keys-04` | `gm-session-combat-audio-10` |
| taste-15 spacing rhythm | NEW | 1, 5, 7 to 14 (Sweep step 7: literal, `--space-1` and `--space-2` gaps), 9 | none | none |

## Departures from the audit

- **"Apply visual" stays quiet.** The audit names it as a primary. It sits inside the actors panel, which already has its primary (`actors.create`), so G8 keeps it quiet.
- **The tour spotlight still moves by layout properties.** Task 10 puts its `left`, `top`, `width` and `height` transitions on the motion tokens and the reduced-motion gate, but does not rewrite them as transforms. The audit's motion rule is transform and opacity only. Rewriting the spotlight's positioning as a transform is a layout change to the tour, larger than this plan's styling pass.
- **Taste-15's 4px gaps change by role, not wholesale.** Sweep step 7 keeps `--space-1` for spacing inside one control and lists each kept site in the task report.

## Dropped

- **taste-08, the ellipsis part.** Premise false. Every ellipsis in `src/client/ui-kit/src/locales/en.ts` is already "…". The Title Case part is kept in Task 15.
- **taste-12, "the token is a flat blue disc".** Premise false for the product. The blue disc with a light ring is the walk's own synthetic token art (`src/client/shell/e2e-support/ux-walk/synthetic-art.ts`, `#3a6ea5`). A token with no art draws the engine's neutral grey disc.
- **taste-12, "the grid is too heavy".** Premise false for the product. The heavy 2px lines in the screenshot are painted into the walk's synthetic map image, not drawn by the grid layer.
- **taste-12, "the initiative badge collides with the nameplate".** The element is a chat bubble showing the initiative roll (`BubbleOverlay`), not a badge. The collision is real, so the fix is kept in Task 17 under the correct cause.

## Held for the owner

Open-source dependencies have the owner's standing approval (2026-09-29). This plan still adds none, and the dependency is not why the font and the icon set wait: they wait for the owner's call on their look.

- **An icon set (taste-09).**
  - What: replace the emoji glyphs in the launcher, the tool rail, the audio mute button and the chips with one line-icon set.
  - Why held: the look of the set is an owner call, and the set needs a small `Icon` component in the ui-kit, which would be new exported surface that mods build against.
  - Cost: one icon package or about 40 vendored SVG files with a licence check, the `Icon` component, and a change at every glyph site (about 30 components).
- **A display font (taste-03, taste-06).**
  - What: a second typeface for the product name and the largest headings.
  - Why held: the choice of face is a brand call.
  - Cost: one font file per weight (Inferred: about 30 to 60 KB each for a Latin subset in WOFF2), an `@font-face` rule, a new `--font-display` token and a licence check. The binary size gate (60 MiB) has room, but the release grows.
- **An undefined-CSS-token check (taste-04).**
  - What: a gate that fails when a stylesheet reads a `var(--x)` that no theme declares.
  - Why held: it is a new script and a new gate, which is tooling the owner has not approved.
  - Cost: one script under `scripts/`, a test, an entry in `scripts/gates.toml` and `ci.yml`, and an allowlist for tokens that components declare on purpose (like `--group-color`).
- **The neutral hue (taste-13).**
  - What: move the slate ramp from blue-violet (OKLCH hue 277 to 285) toward a truer neutral.
  - Why held: it is a brand call, and it adds new raw colors to the three built-in themes. It also changes every theme's default values, which mods and saved custom themes layer on. Task 8's darker slate-light green keeps its hue and is not this item.
  - Cost: new values for about 12 ramp tokens in three themes, a fresh contrast check, and a new screenshot baseline for every flow.
- **Exit animations (taste-01).**
  - What: fade and drop menus, toasts and dialogs out as well as in.
  - Why held: Svelte's transition entry point (`svelte/transition`) is not one of the runtime's enumerated entry points, so using it changes the module runtime surface. A hand-written exit would need delayed unmounts in every component.
  - Cost: add `svelte/transition` to the runtime enumeration (a change to an exported surface mods build against), then one `out:` directive per component.
