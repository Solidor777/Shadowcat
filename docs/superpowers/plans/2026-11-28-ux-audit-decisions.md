# UX Audit Decisions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Execution method: subagent-driven-development (one task at a time; the machine runs one heavy build or browser job at once), dispatched through `dispatching-sdd-agents`.

Branch: `ux-audit` (already checked out). Commit with `git commit -m "<message>" -- <paths>`. No push until Task 60, and Task 60 runs `gate:push` only; it does not push.

**Goal:** Build every UX audit decision the owner made (items 1 to 46 and their follow-ups), so the re-audit that follows finds them done.

**Architecture:** Shared pieces land first in `@shadowcat/ui-kit` (one context-menu pattern with a "…" button, one popover and overflow bar, one app-styled dropdown, one empty-state block, one copy helper, one live region, one settings row with a reset arrow, one disabled-reason hint, one long-press label, one arrow-key group) and in the panel manager (header action slot, collapse-to-icon tabs, panel titles, sheet sizes, named layouts). Then each item uses them, module by module. Three things wait for the owner as checkpoint tasks: the grid design walkthrough and auto-detect proposal (item 8), the shortened setting labels (item 25), and the upstream dockview report text (item 6).

**Tech Stack:** Rust (axum, sqlx, ts-rs), Svelte 5 runes, SCSS, TypeScript, PixiJS 8, dockview-core 7.0.2, Vitest with @testing-library/svelte, Playwright, pnpm 9 workspace.

**Spec:** `C:/Dev/Shadowcat/.superpowers/sdd/2026-11-25-ux-audit/owner-decisions-log.md` (the decisions; a later line for an item overrides an earlier one), with `owner-decision-batch.md` in the same folder (what each item is and how it was checked). The owner's words: `C:/Dev/Shadowcat/.superpowers/sdd/2026-11-25-ux-audit/task-decisions-users-words.md`. Owner reference pictures: `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/owner-references/` (README.md lists them).

## Global Constraints

The dispatcher pastes this whole section into every brief, under the heading "Rules for this task", above the task text. The implementer does not read the rest of the plan.

- G1. **Scope.** The owner asked for these decisions to be built. Build only what your task says. Add no dependency, script, tool, test mode or override switch unless your task names it. The plan names these and no others: pnpm's built-in `patchedDependencies` (Task 10); one seam file in the secure-context gate (Task 4b, after the owner's yes on Question 4); `@fontsource/lato` and `@fontsource/open-sans` in `@shadowcat/shell` (Task 9 Step 4, after the owner's yes on Question 3); the workspace dependency `"@shadowcat/module-settings": "workspace:*"` in `@shadowcat/module-scene-tools` (Task 28), `@shadowcat/module-chat-composer` (Task 42) and `@shadowcat/module-asset-browser` (Task 48). If the task seems to need more, stop and report BLOCKED with what and why.
- G2. **Ownership.** Start only after the tasks your Interfaces block consumes are committed. Before editing, run `git status --short -- <your files>`. If a file shows changes your task did not make, stop and report BLOCKED with the list: other work owns them.
- G3. **Skills.** Invoke `shadowcat-codebase:shadowcat-codebase-core` first, then the subsystem skill your task names. Use `graphify query "<question>"` from `C:/Dev/Shadowcat` to find code before reading whole files.
- G4. **Theme.** Use theme tokens (`var(--name)`) only. Add no raw colour literal (hex, `rgb()`, `hsl()`, a named colour other than `transparent`) to a stylesheet, Svelte style block or Pixi draw call, except a value your task states. Add theme tokens; never rename or remove one (`THEME_TOKEN_NAMES` and `SHARED_SCALE` in `src/client/ui-kit/src/theme.ts` are read by mods).
- G5. **Touch first.** On a coarse pointer every interactive target keeps at least a 44px hit area (`var(--input-height-coarse)`). No hover-only interaction: a hover rule only restyles, inside `@media (hover: hover) and (pointer: fine)`. Overlays (menus, popovers, dialogs) draw on `--z-popover`, because dockview stacks floating windows at 999 + 2n.
- G6. **Copy.** User-facing text goes through `src/client/ui-kit/src/locales/en.ts` only. The owner's naming rule: one word is best, two is fine, three or more needs a reason. Sentence case. Write the ellipsis as "…". `pnpm lint:aria-labels` fails when an attribute carries an i18n key instead of translated text.
- G7. **Mods are first class.** Every new field on a contribution, a contract or a wire type is optional and additive, so existing mods keep working. A task that changes a public surface (anything exported from `@shadowcat/core` or `@shadowcat/ui-kit`, a module's `index.ts` exports, a contribution, Surface or contract type, a server wire or engine type) lists it under **Public API** and updates the matching page under `docs/site/`.
- G8. **Test first.** Write the failing test, run it and see it fail, then implement. Vitest tests sit beside the component; Rust tests go in the module's existing tests file (never an inline `mod tests { }` body); Playwright specs go under `src/client/shell/e2e/` with `test`, `expect` and `login` from `./fixtures` where that area already has e2e. In module Vitest tests `t()` may return the key instead of English: assert the form the package's existing tests use.
- G9. **Gates.** For every package you touched run `pnpm --filter <package> test` and `pnpm --filter <package> typecheck` (expected: all pass, svelte-check 0 errors and 0 warnings). For Rust run `cargo test -p shadowcat <filter>`; ts-rs rewrites `src/types/generated/` during `cargo test`, so commit the regenerated files with the Rust change. The commit hook runs `pnpm gate:commit` on every commit; there is no bypass. To run an e2e spec: `pnpm --filter @shadowcat/shell e2e:build` (once per code change), then `pnpm --filter @shadowcat/shell exec playwright test e2e/<spec>.spec.ts`; a step that says "after `e2e:build`" means this pair.
- G10. **Commits.** `git add -- <paths>` then `git commit -m "<message>" -- <paths>`, ending the message with the attribution lines your session gives. One logical unit per commit. No push.
- G11. **Code rules** (enforced by `pnpm gate:commit`): every function, method and class has a doc comment with a description, params and an `@example` that compiles; every property, type, enum member and named arrow has a doc comment; every Rust item, public or private, has a doc; a Rust `mod` item carries no outer doc. Comments say what the code does or why, in the present tense; they name no task, item, audit, plan, date or history, and they cite symbols, never file names or line numbers. No lint suppression of any kind (no `eslint-disable`, `@ts-ignore`, `@ts-nocheck`, `svelte-ignore`, `#[allow]`, `#[expect]`). No file over 5,000 lines. Client code builds same-origin URLs through `apiPath` or `wsUrl`. Svelte imports come only from `svelte`, `svelte/internal/client`, `svelte/internal/disclose-version` and `svelte/reactivity`. No debug output (`console.log`, `debugger`, `dbg!`); use the project logger or `tracing`.
- G12. **Files.** Delete with `trash <path>` and run `git status` after it; never `rm`, `del` or `Remove-Item`. Build paths with `path.join` or `std::path`. Debug output goes in `debug/dumps/` and is trashed when done.
- G13. **Licensed art.** The owner's maps under `E:/Tabletop/Generic Assets/Maps` are local test input only. Never copy them into the repo or send them anywhere. Seed data stays synthetic (`Mock` names, `example.com`).
- G14. **Live check** (UI tasks). After the task's tests pass:
  1. Run `pnpm --filter @shadowcat/shell e2e:build:release` (expected: exit 0).
  2. Write `check.spec.ts` and `pw.config.ts` in `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/task-<N>/`. Copy `pw.config.ts` from `runs/owner-pictures/item-20/pw.config.ts` and set `testMatch: ["check.spec.ts"]`. The spec imports `test, boot, newPage, loginEnter, dismiss, openPanel, SEED_ACCOUNTS` from `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/verify-a/lib`, as `runs/owner-pictures/item-20/pause.spec.ts` does, and saves PNGs beside itself.
  3. Take each named screenshot at desktop `{ w: 1280, h: 800 }` and at iPad `{ w: 834, h: 1194, touch: true, dpr: 2 }`.
  4. Run `node C:/Dev/Shadowcat/node_modules/.pnpm/@playwright+test@1.61.0/node_modules/@playwright/test/cli.js test -c <dir>/pw.config.ts` (expected: 1 passed).
  5. Open every PNG with the Read tool and say in one sentence each what it shows against the task's stated expectation.
  6. On the WebKit (iPad) profile, a screenshot taken after a viewport resize is no evidence about the stage: Playwright's WebKit captures a resized WebGL canvas as blank though the app drew it. Check the stage after a fresh page load at the target size instead.
  The release build, the e2e suite and a probe never run at the same time.
- G15. **Security-flagged tasks** (marked **Security** in the task) touch authentication, permissions or what the server sends. The dispatcher sends their review to `sdd-reviewer-opus` with the trigger "security-sensitive".

## Review Focus

1. **A long press on a row that is also a drag source** (actor rows, combatant rows, scene rows). Expected: the hold opens the context menu only when no drag has started, and a drag never also opens a menu. Pinned by the `canOpen` tests in Tasks 26 and 47.
2. **A player with no token, one token, several tokens, or a default actor whose token is not in the viewed scene.** Expected: the implied selection is the one token, or the default actor's token in this scene, and otherwise nothing. Pinned in Task 32.
3. **The map background or a token texture fails to load, or never arrives.** Expected: the stage reveals after its timeout with an error notice and never stays hidden. Pinned in Task 34.
4. **The GM turns "Walls" visibility off while players are connected.** Expected: player vision does not change (the server computes it), no wall documents reach the player, and the GM sees wall lines only while the wall tool is active. Pinned in Task 33.
5. **A container too narrow even for icons** (the top bar at 768px wide with a long world name; a dock group with eight tabs). Expected: the items that do not fit move into the flyout, and every action stays reachable by touch and by keyboard. Pinned in Tasks 2, 13 and 40.

## Coverage

Every decided item and follow-up, mapped to the task(s) that build it. "Checkpoint" tasks produce a proposal and stop.

| Item | What was decided | Task(s) |
|---|---|---|
| 1 | Admin passwords at least 12 characters everywhere; confirm box, rule line, per-field messages; non-admin stays 8 | 53 |
| 2 | Tool options in a dockable panel (top right); selected-object options in an inspector panel (bottom right); rail keeps icons only | 24 |
| 3 | GMs also start with Select/Move | 25 |
| 4 | Token controls move to the inspector; Actors panel becomes the list; compact rows, name opens sheet, context menu (right-click, long press, "…"); condition names; delete GM-only with confirm dialog | 1, 26 |
| 4 f-up 2 | Owners keep vision, movement, disposition and aura/sound/VFX controls, each switchable per world by the GM | 27 |
| 4 f-up 3 | Inspector starts closed for everyone; named layouts save/load (last layout already persists) | 24, 17 |
| 5 | Combat tracker per the owner's labelled reference: two header rows, compact rows, bottom bar, combatant context menu, confirm on remove and delete | 1, 5, 46, 47 |
| 6 | Patch dockview-core so floating windows carry no aria-level, re-applied on upgrade; upstream report text shown to the owner first | 10, 11 |
| 7 | Panel menu and close buttons move to the group header action slot; right-click on a tab opens the same menu | 12 |
| 8 | Auto-detect held for the owner; grid offset, cell size and map scale in map settings; grid opacity slider (0 = hidden); keyboard grid edit mode | 37 (checkpoint), 29a (turn on a tool by id), 38, 39 |
| 9 | Table draw card: table name title, roll chip, result main line | 45 |
| 10 | Fit the visible map on load (player: unfogged part; GM: whole map), Fit button, edge arrows (players: their own tokens; GM: selected tokens; Question 18), min and max zoom | 31 |
| 11 | Bigger default sheets per device class declared in SheetMeta; last size remembered; resizable | 15 |
| 12 | 44px hit area on touch for every control, drawn box small; crowding check per panel | 7 (shared rule), 59 (crowding check on the finished panels) |
| 13 | "Also pause audio" becomes a world setting; one Pause/Unpause toggle; top-bar icons, collapse to icons, flyout; tab headers collapse to icons then use the tabs-overflow list | 2, 13, 40 |
| 14 | Asset browser: one compact row with Filters; Upload and New folder as icon buttons; folder drop-down when narrow; vertical/horizontal/auto layout setting inside the browser | 2, 48 |
| 15 | Drawer: visible drag handle with bigger grab area, collapse button | 16 |
| 16 | Composer: input and Send on one line, pickers on a thin row above with short names; speak-as shows the username; roll picker is a real choice, Public by default; layout setting, Auto default | 42 |
| 17 | User setting: names under icons on touch (default) or long-press bubble | 5, 28 |
| 18 | Tapping a disabled control shows its reason; aria-disabled instead of disabled | 5, 28 |
| 19 | "Mine" ring per token, on by default; implied selection for players; thicker ping with dark outline; Phosphor default image shared with hidden-identity tokens | 32 |
| 20 | Stage banner "Game paused by the GM" with the note, faint tint | 35 |
| 21 | Tour offer first, invite card after; tour stage step wording fixed for touch | 41 |
| 22 | Grouped launcher (Play, Content); Settings becomes User Settings, World Settings and Modules | 18, 21 |
| 23 | Panels may supply their own title; sheets show the document name | 14 |
| 24 | Compact scene rows; click views, double-click activates; context menu; Levels becomes a rail tool; level editor cut-off and the blue square checked | 29, 29a, 30 |
| 25 | Settings layout (categories, two searches, collapsible sections, two-column grid) for User and World Settings; shortened labels drafted for approval | 19, 20, 21, 23 (checkpoint), 57 |
| 26 | One row pattern; no "Engine default" lines; reset arrow when a value differs from its default | 5, 20, 21 |
| 27 | Brighter field edge token (about 3:1 against the field fill) in all built-in themes and the theme editor | 8 |
| 28 | Distinct wall colour; per-map "Walls visible" setting, default off; server stops sending walls to players when off, if their client needs none | 33 |
| 29 | Scene thumbnail: icon tile with spinner while loading, error tile with retry | 29 |
| 30 | Stage spinner; nothing drawn until background and tokens load, then reveal; error path | 34 |
| 31 | Edit, Delete, Change audience in the message context menu; no reserved gaps; Delete icon on chat cards | 1, 44 |
| 32 | Shared copy helper (clipboard API on secure pages, fallback on plain HTTP) for the invite code | 4b, 51 |
| 33 | Shared empty block with a line, one action and a Phosphor icon | 4a, 50 |
| 34 | "Original: PNG, 29.6 KiB", "Reimport", "Reimport from…", "Sprites" | 49 |
| 35 | In-panel heading only when the tab has collapsed to its icon; one heading level | 13 |
| 36 | "GM" or "Player" in the status bar and Settings | 18 |
| 37 | Smiley button and emoji flyout in the chat box; emoji-only message larger; it also pops over the sender's token for 2 s; user setting to turn that off; emote column leaves the rail | 2, 43, 57 |
| 38 | Arrow keys within groups (one Tab stop each); skip links shown on keyboard focus only | 6, 54 |
| 39 | Shared bold weight, code font, 2px and 6px spacing; heading weight for the 600s; one pass with the Lato/Open Sans change | 9 |
| 40 | Keep passing the sheet close hook | none: no change. `SheetHost` keeps passing `close`; Task 15 states it in its Interfaces block and its tests keep the existing close-prop test green |
| 41 | `I18n.addMessages` refuses an unparseable code with a console warning naming it; language list updates live | 22 |
| 42 | Lighter slate-dark accent-hover (`#7fa8f1`) so links pass 4.5:1 | 8 |
| 43 | Act on the live re-check of the two tablet stage bugs: close the one not seen; record the resize blank as a test-browser fault; one real-iPad check for the owner | 58 |
| 44 | App-styled "See as" menu, names sorted | 3, 36 |
| 45 | App-styled dropdown for short lists, native select for long lists | 3, 55, 56 |
| 46 | One empty live region per panel (invites, users), filled when the result arrives | 4a, 52 |
| Tracking | Tracking files, skill update gate, `graphify update .`, `CARGO_BUILD_JOBS=6 pnpm gate:push` | 60 |

Every item 1 to 46 is mapped. Item 40 is a decision to change nothing.

## Owner checkpoints

- **Task 11** drafts the upstream dockview report (item 6). It goes out under the owner's account, so the owner reads it before anything is posted.
- **Task 23** drafts the full list of shortened setting labels (item 25). Task 57 applies the list only after the owner approves it.
- **Task 37** writes the grid proposal (item 8): detection options with evidence, and the design questions the owner's grid walkthrough needs. Tasks 38 and 39 start only after the owner answers it.

## Questions for the owner

Each one is a place where the decisions leave a real choice, or where building the decision needs something the decisions do not cover. The plan builds the recommendation unless marked "waits".

1. **Item 8 needs a walkthrough first (waits).** The decisions log says: "Grid feature needs a design walkthrough before a plan." The dispatch called the non-detect parts decided. So the plan holds Tasks 38 and 39 behind Task 37's proposal. The proposal also asks one design choice that touches the server: shift the map picture under a fixed grid (recommended: every cell index the server and client compute stays the same, so movement, vision and pathfinding need no change), or shift the grid itself (every cell computation on both sides must apply the offset).
2. **Item 7 note.** You asked to maybe keep the tab buttons inside tabs for keyboard and mouse users. The plan moves them for everyone (decision A). Recommended: keep A for all. Mouse users get right-click and the header buttons; two layouts per input type would need two accessibility checks.
3. **Item 39 and the fonts (waits).** Item 39 says "one pass, together with the Lato/Open Sans change". `docs/TODO.md` still lists the fonts under "Awaiting an owner decision". Recommended: do both in Task 9. The fonts come from two open-source packages added to the app: `@fontsource/lato` and `@fontsource/open-sans` (SIL Open Font License 1.1). The app serves the font files itself and never loads them from another site. A yes covers adding both packages. If you say "fonts later", Task 9 does only the shared values.
4. **Item 32 needs a gate change (waits).** The clipboard call (`navigator.clipboard`) is banned everywhere by `pnpm lint:secure-context`, because plain-HTTP LAN pages do not have it. Recommended: allow it in one seam file, `src/client/ui-kit/src/clipboard.ts`, which checks for a secure page first, the same way the gate already allows one seam for random ids. Task 4b makes that change, together with the copy helper. The empty block and the live region (Task 4a) do not wait for this answer.
5. **Item 19 "default token".** No "default actor" exists today. The plan stores each player's default actor per world in their own account state and sets it from a "Default" entry in the actor's context menu (only on actors the player owns). Say if it should be set somewhere else.
6. **Item 19 icon.** The plan uses Phosphor's "user" icon (a person outline) as the default token image. Easy to swap.
7. **Item 5 details.** (a) "Update combatant": the plan opens the combatant's actor sheet. (b) "Tracked resource value": the plan shows the first entry of the world's combat resource list. (c) "Previous round" and "Next round" are two new server combat commands, GM only. A round step owned by the server is the right base: a client that sends many single-turn steps can race another client's step mid-loop. The plan builds them.
8. **Item 11 "each sheet's last size".** The plan remembers the size per kind of sheet (actor, note, item…) and per device class, in your account. The other reading is per document.
9. **Named layouts.** The plan keeps them per account (usable in every world) and puts Save, Load and Delete in a "Layouts" group of the panel launcher. The other reading is per world.
10. **Item 2 and 4 inspector.** Token controls (actors module) and selected wall, light, region, drawing and template options (scene-tools module) share one inspector panel. Modules cannot import each other, so the panel hosts a new mod-facing contribution point, `shadowcat.inspector-section`. The other choice is two separate panels.
11. **Item 13 "arrows at the sides".** Items overflow only at the end of the bar, so the plan uses one "More" arrow at the end. Say if you want one at each side.
12. **Phone layout (not in this plan).** Item 10's picture at 412x915 showed the chat panel over the map and broken top-bar words. It was to be verified and brought as a new item, and phones are outside this audit. Do you want it checked and brought to you?
13. **Item 28 condition.** The decision says the server stops sending walls to players "if the client needs none". If Task 33's check finds a player-side use (door clicks, a route preview), the plan keeps sending walls, only hides the lines, and reports which use it found.
14. **Layout settings (items 14 and 16).** The composer's Auto/Vertical/Horizontal choice sits behind a small layout button at the end of its picker row; the asset browser's sits in its Filters popover. Auto picks horizontal when the panel is wide enough (composer 560px; asset browser at least 600px wide and 1.25 times wider than tall).
15. **Item 1 on existing servers (waits).** A config-file admin password under 12 characters stops the server at startup with a clear message, the same way a bad configured username does today. The e2e suite's config password changes from `pw-boot` to a 12-character one. Say if you prefer a warning instead.

16. Removed in Revision 1 (the resize blank is a test-browser capture fault, not an app fault; Task 58 records it).
17. **Item 24: where the Levels editor lives (waits).** Levels becomes a rail tool, so the plan moves the editor from the scene browser module to the scene-tools module (modules cannot share code). This is a file-layout change, so it needs your yes. Only the editor move waits: the way one module turns on a scene tool (Task 29a) does not depend on this answer, so the grid edit button (Task 39) does not wait for it.
18. **Item 10 edge arrows: whose tokens.** The log says "edge arrows pointing to off-screen tokens". The plan reads it as: a player gets arrows for their own tokens; the GM gets arrows for the tokens they have selected (the GM owns every token, so an arrow for each would crowd the edges). With this reading, a GM with nothing selected sees no arrows. Task 31 builds this reading unless you say otherwise; it does not wait. The other reading: an arrow for every off-screen token the viewer can see.

## Decisions made while planning

- Item 6: the patch renames the attribute in both places dockview writes and reads it (to `data-sc-overlay-level`), so the read-back path keeps working if the renderer option ever changes. Rejected: deleting the write only.
- Item 6: the patch mechanism is pnpm's built-in `pnpm patch` / `patchedDependencies` (the repo uses pnpm 9). A Vitest test fails if the installed dockview ever writes `aria-level` again, so a lost patch shows up.
- Item 45: the app dropdown is used for 12 options or fewer; longer lists stay native (`SELECT_MENU_MAX_OPTIONS = 12`).
- Item 10: fit never goes below 0.25 or above 2.0 scale (`FIT_MIN_SCALE`, `FIT_MAX_SCALE`), inside the camera's own 0.1 to 10 clamp.
- Item 11: device classes are phone (viewport under 768px wide), tablet (768px or wider on a coarse pointer) and pc (everything else).
- Item 5: the row carries only "Set hidden" and "Mark defeated" under the name. The owner's correction lists those two; the earlier "ping" toggle is not in it.
- Item 19: the default image replaces the earlier "initial letter" idea, since the follow-up answers that question with a picture.
- Item 4 follow-up 2: the four per-world owner switches default to on, which keeps today's behaviour until the GM turns one off.
- Item 28: "Walls visible" defaults to off, per the decision. This changes today's behaviour: players stop seeing wall lines on existing maps.
- Item 13: the pause-audio world setting defaults to off, matching today's default checkbox state (Task 40 reads today's default and keeps it).

- Item 2: the tool rail keeps the pan-to-owned button and the moves-frozen chip beside the tool icons; they are not tool options. Rejected: moving them into the Options panel, where they would be hidden while another tool is active.
- Item 11: built-in sheets default to 760x820 on a PC, 700x900 on a tablet, 400x720 on a phone, clamped to the screen. Easy to change.
- Item 16: the roll picker's choice now stays until changed, instead of resetting after each send, because the decision makes it a real setting with Public as the default.
- Item 5: rows drag from anywhere with a mouse, but only from the grip on touch, because a long press on the row opens its menu.
- Item 13: "Pause audio" keeps its stored place in the session pause state, so the server's audio-pause path is unchanged; only its control moves to World Settings.
- Item 21: if the top bar cannot read whether a tour is running through an existing seam, Task 41 adds a small read-only `AppContext.tours` seam (public API, listed in the index).
- Items 24 and 8: one module turns on another module's scene tool through two new members of the `ctx.scene` bridge, `SceneInteraction.requestTool(id)` and `onToolRequest(handler)` (Task 29a); scene-tools answers the request. Modules cannot import each other, and `ctx.scene` is the seam every module already holds. This is public API for mods. Rejected: a new contribution point, which is more surface for two callers.
- Item 24: the list of GM-only scene tools moves from the rail's own button table into the scene-tools controller (`GM_ONLY_TOOLS`, `toolAllowed`; Task 29a), so the rail and a tool request read one list. Rejected: a second copy of the list in the controller.
- Item 5: the Tracker configuration button opens World Settings on its Combat category through a new `AppContext.settingsNav` (`SettingsNav` with `open(panelId, categoryId)`, `pending`, `consume`; Task 21). Modules cannot import each other, so the request goes through the app context. This is public API for mods. Rejected: opening World Settings on its first category and leaving the GM to find Combat.
- Item 10: the edge arrows read the camera from `ctx.stageView`, the seam stage overlays already use (chat bubbles do the same), and the token positions from the token documents; only `fitToVisible` is new on `SceneToolHost`. An arrow points at the token's stored position, so during a move animation it points where the token is going, as a chat bubble does. Rejected: two more host members (`offscreenTokens`, `onViewChange`) that would repeat what `stageView` carries.
- Item 19: the render package holds the default token image as a string copy of Phosphor's `user` icon (MIT licence, named in its comment), and a ui-kit test checks the copy equals the installed Phosphor file. The render package has no Vite types and no Phosphor dependency today. Rejected: adding `@phosphor-icons/core` and the Vite types to the render package for one icon.

## Public API and security index

For reviewers. Each change is optional and additive unless stated.

| Task | Change | Kind |
|---|---|---|
| 1 | `ContextMenuItem.icon?`, `ContextMenuItem.danger?`; new `RowMenuButton` | ui-kit public API |
| 2, 3, 4a, 4b, 5, 6 | New ui-kit exports (`Popover`, `OverflowBar`, `overflowLayout`, `Select`, `SELECT_MENU_MAX_OPTIONS`, `EmptyState` and `LiveRegion` (4a), `copyText` (4b), `SettingsRow`, `disabledReason`, `longPressLabel`, `createArrowGroup`) | ui-kit public API |
| 4b | Secure-context gate: one allowed seam file for `navigator.clipboard` | gate change (Question 4) |
| 8 | New theme token `border-field` | theme contract (mods and saved themes) |
| 9 | New `SHARED_SCALE` keys (`font-weight-bold`, `font-mono`, `space-0-5`, `space-1-5`; with fonts `font-display`) | theme contract |
| 10 | `pnpm.patchedDependencies` patch of dockview-core | dependency/tooling choice |
| 13 | Tab collapse attribute `data-sc-tabs-icons` on a group | CSS hook mods may read |
| 14 | `PanelMeta.title?` (`PanelTitle`) | contribution contract |
| 15 | `SheetMeta.defaultSize?`; `DefaultPlacement` floating `size?`; `PanelsApi.onResized`; `deviceClass()`; `UiState.global.sheetSizes?` | contribution contract (owner-approved), ui-kit, account state |
| 17 | `PanelsApi.layouts`; `UiState.global.panelLayouts?` | app context, account state |
| 18 | `PanelMeta.group?` | contribution contract |
| 19 | `SettingsSectionMeta.category?`, `scope?`, `description?`; the same on `registerSetting` | contribution contract |
| 21 | Module world settings render in World Settings; `AppContext.settingsNav` (`SettingsNav`: open a settings panel on a category); `SettingsLayout` props `requestedCategory?`, `onCategoryShown?` | module settings contract, app context, ui-kit public API |
| 22 | `I18n.addMessages` refuses an unparseable locale code; `isParseableLocale` | behaviour change for mods |
| 24 | `DefaultPlacement` docked `group?` and `startClosed?`; new `INSPECTOR_SECTION_CONTRACT` with `InspectorSectionMeta` | contribution contract |
| 26 | `AppContext.defaultActor`; `UiState.worlds[world].defaultActor?`; the exported `ConditionTogglePalette` shows each condition's name beside its icon | app context, account state, ui-kit component |
| 28, 42, 48 | `"@shadowcat/module-settings": "workspace:*"` in scene-tools, chat-composer and asset-browser; each manifest `requires: [SETTINGS_SECTION_CONTRACT]` | workspace dependency (named in G1) |
| 27 | `WorldSettingsEngine.owner_token_controls`; server refuses switched-off owner edits | **Security**, engine type |
| 29a | `SceneInteraction.requestTool(id)`, `SceneInteraction.onToolRequest(handler)` (turn on a scene tool by id) | ui-kit public API (the `ctx.scene` seam) |
| 30 | `ToolId` gains `"levels"` | scene-tools internal type |
| 31 | `SceneToolHost.fitToVisible`; `fitTransform`, `FIT_MIN_SCALE`, `FIT_MAX_SCALE`, `FIT_MARGIN_PX`; `ownedTokenIds` | render host contract (every test host implements it), ui-kit public API |
| 32 | `TokenEngine.show_owner_ring?`; `effectiveTokenId`, `effectiveTokenFor` (the implied selection); `DEFAULT_TOKEN_ART_SVG` from `@shadowcat/render` | engine type, ui-kit public API, render public API |
| 33 | `SceneEngine.walls_visible?`; wall egress filter for players | **Security**, engine type |
| 38 | `Grid.opacity?`, `SceneEngine.background_offset?`, `background_scale?` (after Task 37) | engine type |
| 41 | `AppContext.tours` only if no existing seam carries the tour state | app context |
| 46 | `ClientMsg::CombatAdvanceRound`, `ClientMsg::CombatRewindRound` (GM only); `CombatApi.advanceRound`, `rewindRound`, `clearInitiative` | **Security** (new GM-only authorisation paths), wire type, core API |
| 53 | Admin password floor of 12; field-named setup errors | **Security** |


## File map

New files (the tasks that create them say what each holds):

- `src/client/ui-kit/src/`: `RowMenuButton.svelte`, `Popover.svelte`, `OverflowBar.svelte`, `overflowLayout.ts`, `Select.svelte`, `EmptyState.svelte`, `clipboard.ts`, `LiveRegion.svelte`, `SettingsRow.svelte`, `disabledReason.ts`, `longPressLabel.ts`, `arrowGroup.ts`, `deviceClass.svelte.ts`, `SettingsLayout.svelte`, `settingsCategories.ts`, `settingsNav.svelte.ts`, `ownedTokens.ts`, `effectiveToken.ts`, each with a test beside it.
- `patches/dockview-core@7.0.2.patch` (written by `pnpm patch-commit`).
- `src/modules/panels/src/engine/headerActions.ts`, `src/modules/panels/src/layout/namedLayouts.ts`.
- `src/modules/scene-tools/src/`: `ToolOptionsPanel.svelte`, `InspectorPanel.svelte`, `SelectionInspector.svelte`, `EdgeArrows.svelte`, `edgeArrows.ts`, `gridEdit.ts` (and `LevelsEditor.svelte` moved from scene-browser).
- `src/modules/actors/src/ActorRow.svelte`, `TokenInspectorSection.svelte`.
- `src/modules/game-settings/src/`: `MovementSettings.svelte`, `TokenSettings.svelte`, `VisionSettings.svelte`, `LightingSettings.svelte`, `DiceSettings.svelte`, `ChatSettings.svelte`, `AudioSettings.svelte`, `SceneSettings.svelte`; `src/modules/settings/src/ModulesPanel.svelte`.
- `src/modules/chat-composer/src/EmojiPicker.svelte`, `emoji.ts`.
- `src/modules/combat-tracker/src/CombatBottomBar.svelte`, `combatMenu.ts`.
- `src/client/render/src/default-token-art.ts`, `src/client/render/src/fit.ts`.

Large files the plan touches stay under 5,000 lines: `DockviewEngine`'s file (2,823), `ToolRail.svelte` (1,618, shrinks in Task 24), the scene-tools controller (2,623), `GameSettingsPanel.svelte` (1,511, split in Tasks 20 and 21).

---

## Phase A: Shared pieces

### Task 1: Context menu icons and the "…" row button

The owner asked that every per-row action list (actors, combatants, scenes, chat messages) open the same context menu by right-click, long press and a "…" button (items 4, 5, 24, 31). This task extends the existing ui-kit menu. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/client/ui-kit/src/contextMenu.ts`, `src/client/ui-kit/src/ContextMenu.svelte`, `src/client/ui-kit/src/index.ts`
- Create: `src/client/ui-kit/src/RowMenuButton.svelte`, `src/client/ui-kit/src/RowMenuButton.test.ts`
- Modify: `src/client/ui-kit/src/ContextMenuComponent.test.ts`

**Reuse:** `createContextMenuTrigger` (right-click and 500 ms long press) and `ContextMenu` (rendering, `createMenuKeyboard` arrow keys, Escape) already exist; `TablesPanel.svelte` shows the caller pattern (one `ContextMenuRequest | null` state, `<ContextMenu>` rendered from it).

**Public API:** `ContextMenuItem.icon?: string` (a name in the ui-kit `ICONS` set, drawn before the label), `ContextMenuItem.danger?: boolean` (danger text colour), new `RowMenuButton`.

**Interfaces:**
- Produces: `RowMenuButton` props `{ getItems: () => ContextMenuItem[]; label: string; onOpen: (request: ContextMenuRequest) => void; disabled?: boolean }`. A click opens `onOpen({ x: rect.left, y: rect.bottom, items })` from the button's `getBoundingClientRect()`; an empty item list opens nothing. The button shows the `ICONS.more` glyph (add a `more` entry to `icons.ts`: Phosphor `dots-three` regular), carries `aria-haspopup="menu"` and `aria-label={label}`.

- [ ] **Step 1: Failing tests.** In `ContextMenuComponent.test.ts`: `it("draws an item's icon before its label", ...)` renders `ContextMenu` with `{ id: "a", labelKey: "k", icon: "close", action }` and expects `menuitem.querySelector("svg")` to exist and to come before the label text node; `it("marks a danger item", ...)` expects the class `danger` on the item. In `RowMenuButton.test.ts`: `it("opens the menu below the button with the current items", ...)` clicks the button and expects `onOpen` called once with `expect.objectContaining({ x: 10, y: 40, items })` after stubbing `getBoundingClientRect` to `{ left: 10, bottom: 40 }`; `it("opens nothing for an empty list", ...)` expects `onOpen` not called.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test -- ContextMenuComponent RowMenuButton`. Expected: the four new tests FAIL.
- [ ] **Step 3: Implement** the two optional fields, the icon rendering through the existing `Icon` component, the `.danger` style (colour `var(--danger)`), and `RowMenuButton.svelte`; export `RowMenuButton` from `index.ts`.
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS. Then G9 for `@shadowcat/ui-kit`.
- [ ] **Step 5: Docs.** Add a "Row menus" paragraph to `docs/site/guides/creating-a-module.md`: one item list, opened by `createContextMenuTrigger` on the row and by `RowMenuButton`.
- [ ] **Step 6: Commit** `feat(ui-kit): add menu item icons and a row menu button`.

### Task 2: Popover and overflow bar

Shared by the top bar (item 13), the emoji flyout (item 37), the asset browser's Filters (item 14) and the composer's layout menu (item 16). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Create: `src/client/ui-kit/src/Popover.svelte`, `Popover.test.ts`, `OverflowBar.svelte`, `OverflowBar.test.ts`, `overflowLayout.ts`, `overflowLayout.test.ts`
- Modify: `src/client/ui-kit/src/index.ts`, `src/client/ui-kit/src/locales/en.ts`

**Reuse:** `escapeCoordinator` for Escape (`ESCAPE_PRIORITY`; register, never listen), `createMenuKeyboard` for arrow keys inside the overflow list, `--z-popover` for stacking, the existing `Icon` and `ICONS`.

**Public API:** new `Popover`, `OverflowBar`, `overflowLayout`.

**Interfaces:**
- Produces: `Popover` props `{ anchor: HTMLElement | null; open: boolean; onClose: () => void; placement?: "below" | "above"; label: string; children: Snippet }`; closes on Escape, on an outside pointer press and on Tab out; renders `role="dialog"` with `aria-label={label}`; keeps itself inside the viewport with a 4px margin.
- Produces: `overflowLayout(available: number, full: number[], icons: number[], moreWidth: number): { mode: "full" | "icons" | "overflow"; visible: number }`. `full` and `icons` are each item's width with and without its label. "full" when `sum(full) <= available`; else "icons" when `sum(icons) <= available`; else "overflow" with `visible` the largest prefix whose icon widths plus `moreWidth` fit (at least 0).
- Produces: `OverflowBar` props `{ items: OverflowBarItem[]; label: string }`, with `OverflowBarItem = { id: string; icon: string; label: string; onclick: () => void; pressed?: boolean; disabled?: boolean; reason?: string }`. It measures its own width with a `ResizeObserver`, applies `overflowLayout`, hides labels in "icons" and "overflow" modes (the label stays as `aria-label` and `title`), and in "overflow" mode renders a trailing "More" button (`ICONS.more`, label `ui.more` = "More") that opens a `Popover` listing the hidden items as menu items with icon and label.

- [ ] **Step 1: Failing tests.** `overflowLayout.test.ts` (node environment): `expect(overflowLayout(300, [100, 100], [40, 40], 40)).toEqual({ mode: "full", visible: 2 })`; `expect(overflowLayout(150, [100, 100], [40, 40], 40)).toEqual({ mode: "icons", visible: 2 })`; `expect(overflowLayout(100, [100, 100, 100], [40, 40, 40], 40)).toEqual({ mode: "overflow", visible: 1 })`; `expect(overflowLayout(30, [100], [40], 40)).toEqual({ mode: "overflow", visible: 0 })`. `Popover.test.ts`: Escape calls `onClose`; a pointerdown outside calls it; a pointerdown inside does not. `OverflowBar.test.ts`: with a stubbed `ResizeObserver` reporting 100px and three items, the bar renders one item button and a "More" button; clicking "More" then the second hidden item calls that item's `onclick`.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test -- overflowLayout Popover OverflowBar`. Expected: FAIL.
- [ ] **Step 3: Implement** the three files to the interfaces above; export them.
- [ ] **Step 4: Run** Step 2's command, then G9. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ui-kit): add a popover and an overflow bar`.

### Task 3: App-styled dropdown

Item 45 (app dropdown for short lists, native select for long ones) and item 44 (the "See as" list). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Create: `src/client/ui-kit/src/Select.svelte`, `src/client/ui-kit/src/Select.test.ts`
- Modify: `src/client/ui-kit/src/index.ts`, `src/client/shell/e2e/base-controls.spec.ts`

**Reuse:** `Popover` (Task 2), the global select look from `global.scss` for the native branch.

**Public API:** new `Select` and `SELECT_MENU_MAX_OPTIONS`.

**Interfaces:**
- Consumes: `Popover` from Task 2.
- Produces: `export const SELECT_MENU_MAX_OPTIONS = 12` and `Select` props `{ options: SelectOption[]; value: string; onchange: (value: string) => void; label: string; disabled?: boolean; id?: string; testid?: string }` with `SelectOption = { value: string; label: string }`. With 12 options or fewer it renders a `button` (`aria-haspopup="listbox"`, `aria-expanded`, shows the chosen label and a chevron) that opens a `Popover` holding a `role="listbox"` of `role="option"` entries with `aria-selected`: Up/Down move, Home/End jump, a typed letter jumps to the next label starting with it, Enter or Space picks, Escape closes and returns focus. With more than 12 it renders the native `<select>` with the same props.

- [ ] **Step 1: Failing tests** in `Select.test.ts`: `it("renders a listbox button for a short list")` (3 options: a `button` with `aria-haspopup="listbox"`, no `select`); `it("renders a native select for a long list")` (13 options: a `select`); `it("picks with the keyboard")` (open with Enter, ArrowDown twice, Enter: `onchange` called with the third value); `it("type-ahead jumps by first letter")`; `it("Escape closes and focuses the button")`. In `base-controls.spec.ts` add `test("the app dropdown opens as a listbox at desktop and touch sizes")` only if that spec already mounts ui-kit components in a page; otherwise skip the e2e step and say so in the report.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test -- Select`. Expected: FAIL.
- [ ] **Step 3: Implement** `Select.svelte` to the interface. On a coarse pointer each option is at least `var(--input-height-coarse)` tall (G5).
- [ ] **Step 4: Run** Step 2 and G9. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ui-kit): add an app-styled dropdown for short lists`.

### Task 4a: Empty block and live region

Items 33 (empty block with icon, line and one action) and 46 (live region). This task waits for no owner answer; the copy helper is Task 4b. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Create: `src/client/ui-kit/src/EmptyState.svelte`, `src/client/ui-kit/src/EmptyState.test.ts`, `src/client/ui-kit/src/LiveRegion.svelte`, `src/client/ui-kit/src/LiveRegion.test.ts`
- Modify: `src/client/ui-kit/src/index.ts`

**Public API:** new `EmptyState`, `LiveRegion`.

**Interfaces:**
- Produces: `EmptyState` props `{ icon: string; message: string; actionLabel?: string; onaction?: () => void }`: an icon (`ICONS[icon]`), the line, and at most one button. It holds no text of its own; callers pass translated strings.
- Produces: `LiveRegion` props `{ message: string; politeness?: "polite" | "assertive" }`. The region element is in the page from mount with no text; the text is set after mount when `message` changes (Svelte `$effect` writing `textContent`), so a screen reader hears it.

- [ ] **Step 1: Failing tests.** `EmptyState.test.ts`: renders the icon svg, the message, and the action button only when `actionLabel` is given; clicking it calls `onaction`. `LiveRegion.test.ts`: the region exists empty at mount (`textContent === ""`) and carries `aria-live="polite"`; after `rerender({ message: "Invite created" })` its text is "Invite created"; with `politeness: "assertive"` it carries `aria-live="assertive"`.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test -- EmptyState LiveRegion`. Expected: FAIL.
- [ ] **Step 3: Implement** the two components and export them from `index.ts`.
- [ ] **Step 4: Run** Step 2. Expected: PASS. Then G9 for `@shadowcat/ui-kit`.
- [ ] **Step 5: Commit** `feat(ui-kit): add an empty block and a live region`.

### Task 4b: Copy helper and its secure-context seam (waits for Question 4)

Item 32 (one shared copy helper: the clipboard API on secure pages, a fallback on plain HTTP). **Dispatch only after the owner's yes on Question 4.** `pnpm lint:secure-context` bans `navigator.clipboard` in every file today (`allowedFiles: []` in `scripts/check-secure-context-apis.mjs`), and that gate runs in the commit tier (`scripts/gates.toml`, `tier = "commit"`), so the helper and the gate seam land in one commit. If the owner says no, this task and Task 51 stop and the dispatcher brings the plan back for revision. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Create: `src/client/ui-kit/src/clipboard.ts`, `src/client/ui-kit/src/clipboard.test.ts`
- Modify: `src/client/ui-kit/src/index.ts`, `scripts/check-secure-context-apis.mjs`, `scripts/check-secure-context-apis.test.mjs`

**Public API:** new `copyText`; the secure-context gate allows `navigator.clipboard` in one seam file.

**Interfaces:**
- Produces: `copyText(text: string): Promise<boolean>` in `clipboard.ts`. On a secure page (`globalThis.isSecureContext === true`) it calls `navigator.clipboard.writeText(text)`; otherwise, or when that rejects, it puts the text in an off-screen `textarea`, selects it, calls `document.execCommand("copy")`, removes the textarea and returns that call's result. Resolves `false` on any failure; never throws.
- Produces (gate seam): the `navigator.clipboard` rule's `allowedFiles` becomes `["src/client/ui-kit/src/clipboard.ts", "src/client/ui-kit/src/clipboard.test.ts"]`; the file's header comment gains one sentence naming `copyText` as that member's one seam, the way it names the random-id seam.

- [ ] **Step 1: Failing tests.** `clipboard.test.ts`: secure path calls `writeText` with the text and resolves `true`; insecure path (`isSecureContext` false) calls `document.execCommand("copy")` and never touches `navigator.clipboard`; a `writeText` rejection falls back to `execCommand`; an `execCommand` that throws resolves `false`. `check-secure-context-apis.test.mjs`: a `navigator.clipboard` read in `src/client/ui-kit/src/clipboard.ts` passes; the same read in any other file still fails.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test -- clipboard` and `pnpm run test:scripts -- check-secure-context-apis`. Expected: FAIL.
- [ ] **Step 3: Implement** `clipboard.ts`, export `copyText` from `index.ts`, and make the gate seam change.
- [ ] **Step 4: Run** Step 2, then `pnpm lint:secure-context`. Expected: all pass. Then G9 for `@shadowcat/ui-kit`.
- [ ] **Step 5: Commit** all five files together: `feat(ui-kit): add a copy helper that works on plain-HTTP pages`.

### Task 5: Settings row, disabled-reason hint and long-press label

Items 26 (one row pattern with a reset arrow), 18 (tap a disabled control to see why), 17 and 5 (press and hold to see an icon's name). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Create: `src/client/ui-kit/src/SettingsRow.svelte`, `SettingsRow.test.ts`, `disabledReason.ts`, `disabledReason.test.ts`, `longPressLabel.ts`, `longPressLabel.test.ts`
- Modify: `src/client/ui-kit/src/index.ts`, `src/client/ui-kit/src/icons.ts`, `src/client/ui-kit/src/locales/en.ts`

**Reuse:** `DEFAULT_CONTEXT_MENU_LONG_PRESS_MS` (500) and `CONTEXT_MENU_SLOP_PX` (10) from `contextMenu.ts` for the hold, so a hold means the same thing everywhere.

**Public API:** new `SettingsRow`, `disabledReason`, `longPressLabel`.

**Interfaces:**
- Produces: `SettingsRow` props `{ label: string; description?: string; changed?: boolean; onreset?: () => void; children: Snippet; controlId?: string }`. A two-column grid row: label (a `<label for={controlId}>` when given) left, the control snippet right. When `changed` is true and `onreset` is given, a reset button sits beside the control: icon `ICONS.reset` (add: Phosphor `arrow-counter-clockwise`), `aria-label` = `t("ui.resetSetting", { setting: label })` ("Reset {setting}"), `title` "Reset".
- Produces: `disabledReason(node: HTMLElement, params: { disabled: boolean; reason: string })`, a Svelte action. While `disabled`: sets `aria-disabled="true"` (never the `disabled` property, so taps still arrive), cancels the click (`preventDefault` and `stopImmediatePropagation` in the capture phase), and on a tap or click shows `reason` as a short line in a small bubble below the control for 3000 ms (`DISABLED_REASON_MS = 3000`) with `role="status"`. Its `update` and `destroy` follow the Svelte action contract.
- Produces: `longPressLabel(node: HTMLElement, params: { label: string })`, a Svelte action: a touch held still for `DEFAULT_CONTEXT_MENU_LONG_PRESS_MS` shows `label` in a bubble above the node until the finger lifts, then 1500 ms more; moving past `CONTEXT_MENU_SLOP_PX` cancels; mouse and pen never arm it.

- [ ] **Step 1: Failing tests.** `SettingsRow.test.ts`: no reset button when `changed` is false; a button named "Reset Rotation" when `changed` is true, and clicking it calls `onreset`. `disabledReason.test.ts`: the node has `aria-disabled="true"` and no `disabled` attribute; a click does not reach a listener on the node and shows the reason text; after `vi.advanceTimersByTime(3000)` the text is gone; `update({ disabled: false, reason })` removes `aria-disabled` and lets clicks through. `longPressLabel.test.ts`: a touch `pointerdown` then `vi.advanceTimersByTime(500)` shows the label; a mouse `pointerdown` never does; a 20px move before 500 ms cancels.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test -- SettingsRow disabledReason longPressLabel`. Expected: FAIL.
- [ ] **Step 3: Implement** to the interfaces; export.
- [ ] **Step 4: Run** Step 2 and G9. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ui-kit): add a settings row, a disabled-reason hint and a long-press label`.

### Task 6: Arrow-key groups and skip links

Item 38: each group of controls is one Tab stop and arrow keys move inside it; skip links appear only on keyboard focus. This task builds the helper and the skip links; Task 54 applies the helper to every group. Skills: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Create: `src/client/ui-kit/src/arrowGroup.ts`, `src/client/ui-kit/src/arrowGroup.test.ts`
- Modify: `src/client/ui-kit/src/index.ts`, `src/modules/core-ui/src/Layout.svelte`, `src/modules/core-ui/src/Layout.test.ts`, `src/client/ui-kit/src/locales/en.ts`
- Modify (skip-link targets, each in the module that owns the region): `src/modules/stage/src/Stage.svelte` (`id="sc-stage"` on the `stage-host` element), `src/modules/chat/src/ChatPanel.svelte` (`id="sc-chat"` on its root `section.chat`); the panel host target `id="sc-panels"` goes on `Layout.svelte`'s own `.main` cell
- Test: `src/modules/stage/src/Stage.test.ts`, `src/modules/chat/src/ChatPanel.test.ts`, `src/client/shell/e2e/base-controls.spec.ts`

**Reuse:** `createMenuKeyboard` already does arrow-key focus for flat menus; `arrowGroup` is its roving counterpart for toolbars, tab lists and lists (WAI-ARIA APG "roving tabindex"). Keep `createMenuKeyboard` for menus.

**Public API:** new `createArrowGroup`.

**Interfaces:**
- Produces: `createArrowGroup(opts: { getItems: () => HTMLElement[]; orientation: "horizontal" | "vertical" | "both"; wrap?: boolean; onMove?: (index: number) => void }): { attach(container: HTMLElement): () => void; setActive(index: number): void }`. Exactly one item has `tabindex="0"`, the rest `-1`. Arrow keys along the orientation move focus (and the 0 tab stop); Home/End jump; disabled items (`aria-disabled="true"` or `disabled`) are skipped; `wrap` defaults to `true`. The items list is read fresh on each key.
- Produces: in `Layout.svelte`, up to three skip links as the first focusable elements, in this order: "Skip to map" (`href="#sc-stage"`), "Skip to panels" (`href="#sc-panels"`), "Skip to chat" (`href="#sc-chat"`). A link renders only while its target id exists in the document, so no link ever points at nothing: `Layout.svelte` re-reads `document.getElementById` for the three ids on mount and from a `MutationObserver` on `document.body` (`childList: true, subtree: true`), at most once per animation frame, and disconnects it on destroy. `sc-panels` is Layout's own cell, so "Skip to panels" is always present. Style: off-screen until `:focus-visible`; shown only on keyboard focus (`:focus-visible` never matches a mouse or touch press in current browsers).

- [ ] **Step 1: Failing tests.** `arrowGroup.test.ts`: three buttons; after `attach`, only the first has `tabindex="0"`; ArrowRight moves focus to the second and makes it the only tab stop; End goes to the third; ArrowRight on the third wraps to the first; a middle item with `aria-disabled="true"` is skipped. `Layout.test.ts` (Layout alone, so only its own target exists): the first focusable element is the link "Skip to panels" with `href="#sc-panels"`, and the `.main` cell has `id="sc-panels"`; no "Skip to map" or "Skip to chat" link exists; after the test appends `<div id="sc-chat">` to `document.body` and waits one animation frame, a "Skip to chat" link appears after "Skip to panels"; after it removes that element and waits one frame, the link is gone. `Stage.test.ts`: the `stage-host` element has `id="sc-stage"`. `ChatPanel.test.ts`: the root `section.chat` has `id="sc-chat"`. `base-controls.spec.ts`: `test("skip links reach the map, the panels and chat")` logs in as the GM with chat open and expects the first three Tab stops to be the links "Skip to map", "Skip to panels" and "Skip to chat", each `href` naming an element that exists.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test -- arrowGroup`, `pnpm --filter @shadowcat/module-core-ui test -- Layout`, `pnpm --filter @shadowcat/module-stage test -- Stage` and `pnpm --filter @shadowcat/module-chat test -- ChatPanel`. Expected: FAIL.
- [ ] **Step 3: Implement** the helper, the links and the three ids.
- [ ] **Step 4: Run** Step 2, G9 for `@shadowcat/ui-kit`, `@shadowcat/module-core-ui`, `@shadowcat/module-stage` and `@shadowcat/module-chat`, and `e2e/base-controls.spec.ts` (after `e2e:build`). Expected: PASS.
- [ ] **Step 5: Live check** (G14): desktop only, press Tab once after load; screenshot `skip-link.png`. Expected: "Skip to map" visible at the top left. A second screenshot after a mouse click on the page shows no skip link.
- [ ] **Step 6: Commit** `feat(ui-kit): add arrow-key groups and keyboard skip links`.

### Task 7: 44px touch hit areas everywhere

Item 12: one shared rule gives every control a 44px hit area on touch screens while the drawn box stays small. The per-panel crowding check runs later, in Task 59, once the panels this plan rebuilds are finished. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell` (read its `references/buttons-motion-and-touch-styling.md` first).

**Files:**
- Modify: `src/client/shell/src/styles/global.scss`
- Modify (remove the copied coarse-pointer 44px blocks the shared rule replaces): `src/modules/actors/src/*.svelte`, `src/modules/conditions/src/ConditionsPanel.svelte`, `src/modules/factions/src/FactionsPanel.svelte`, and any other `@media (pointer: coarse)` block that only sets a 44px `min-height` or `min-width` on a control the shared rule now covers
- Test: `src/client/shell/e2e/base-controls.spec.ts`
- Modify: `docs/TODO.md` (drop the "Replace the coarse-pointer 44px override block…" entry)

**Interfaces:**
- Produces: inside `@media (pointer: coarse)` in `global.scss`:
  - `:where(button, [role="button"], [role="tab"], [role="menuitem"], [role="option"], a[href], summary, label:has(> input[type="checkbox"]), label:has(> input[type="radio"]))` gets `position: relative` through `:where()` (specificity 0, so a component's own `position` rule still wins and still anchors the pseudo-element) and a `::after` with `content: ""; position: absolute; left: 50%; top: 50%; width: max(100%, var(--input-height-coarse)); height: max(100%, var(--input-height-coarse)); transform: translate(-50%, -50%);`.
  - `input[type="range"]`: `min-height: var(--input-height-coarse)` (the track stays thin).
  - `input[type="color"]`: transparent padding so the box reaches 44px while the swatch keeps its drawn size.
  - A component that already draws its own `::after` on one of these selectors keeps it; list each such component in the report and give it the hit area another way (a wrapper) only if it is under 44px.

- [ ] **Step 1: Failing e2e test** in `base-controls.spec.ts`, in the existing coarse-pointer `test.describe`: `test("a 24px icon button has a 44px hit area while drawn at 24px")` appends `<button style="width:24px;height:24px;padding:0">x</button>` at a known position, expects its `getBoundingClientRect()` to stay 24x24, and expects `document.elementFromPoint(centerX + 20, centerY)` to be that button (`closest("button")`). Add the same check for a range input (an `elementFromPoint` 18px above the track centre hits the input).
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/shell e2e:build` then `pnpm --filter @shadowcat/shell exec playwright test e2e/base-controls.spec.ts`. Expected: the two new tests FAIL, every older test in the file passes.
- [ ] **Step 3: Implement** the rule. Remove the copied per-component 44px blocks the rule now covers.
- [ ] **Step 4: Run** Step 2's command. Expected: PASS.
- [ ] **Step 5:** G9 for `@shadowcat/shell` and every module touched. **Commit** `feat(shell): give every control a 44px touch hit area`.

### Task 8: Field edge token and link colour

Items 27 (a brighter edge for fields, about 3:1 against the field's own fill, in all built-in themes and the theme editor) and 42 (lighter slate-dark link colour). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/client/ui-kit/src/theme.ts` (the tokens and `CONTRAST_PAIRINGS`), `src/client/shell/src/styles/_semantic.scss`, `src/client/shell/src/styles/global.scss`, `src/client/ui-kit/src/Select.svelte`
- Test: `src/client/ui-kit/src/themeContrast.test.ts`, `src/client/ui-kit/src/theme.test.ts`

**Public API:** new theme token `border-field` (appended to `THEME_TOKEN_NAMES`; custom themes without it fall back to their base theme's value through the existing resolution).

**Interfaces:**
- Produces: `border-field` in `SLATE_DARK`, the light theme and the high-contrast theme, and the matching default in `_semantic.scss`. Each value gives a WCAG contrast of at least 3.0 against that theme's `surface-overlay` (the field fill). The high-contrast theme may reuse its existing `border` value if that already passes.
- Produces: `slate-dark` `accent-hover` = `#7fa8f1` in both `theme.ts` and `_semantic.scss`.
- Produces: a `CONTRAST_PAIRINGS` entry `{ fg: "border-field", bg: "surface-overlay", min: 3 }`, and `{ fg: "accent-hover", bg: "surface-raised", min: 4.5 }` and `{ fg: "accent-hover", bg: "surface-overlay", min: 4.5 }` beside the existing `accent-hover` on `surface-base` entry. `CONTRAST_PAIRINGS` is the one list both the built-in theme audit and the theme editor's warnings read, so the editor warns on a custom theme whose field edge is too faint (the editor already lists `border-field` as an editable colour, because it derives its colour list from the built-in theme data).
- `global.scss`: text-like inputs, `select`, `textarea`, checkboxes and radios, and `Select`'s button use `var(--border-field)`; `--border` stays for dividers and cards.

- [ ] **Step 1: Failing tests.** Add the three pairings to `CONTRAST_PAIRINGS`: the existing built-in audit (the `CONTRAST_PAIRINGS` describe in `theme.test.ts`, which loops over every built-in theme) then fails until the values land; the `themeContrast.test.ts` check that each documented pairing is listed in `CONTRAST_PAIRINGS` stays green. In `theme.test.ts` add `it("border-field is a colour the theme editor can edit")`: `colorThemeTokenNames()` (the list `ThemeEditor.svelte` takes its editable colours from) contains `border-field`. In `theme.test.ts` also extend the existing parity test so `border-field` must be declared in `_semantic.scss` too (it already compares the declared token set to `THEME_TOKEN_NAMES`; confirm the new name fails it before Step 3).
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test -- themeContrast theme`. Expected: FAIL.
- [ ] **Step 3: Implement** the values and the field rules.
- [ ] **Step 4: Run** Step 2 and G9 for `@shadowcat/ui-kit` and `@shadowcat/shell`. Expected: PASS.
- [ ] **Step 5: Live check** (G14): the GM's World Settings (game settings panel) at both sizes in slate-dark, `fields.png`; the first-run welcome card's hosting-guide link, `link.png` (boot with onboarding). Expected: field edges clearly visible; the link reads lighter blue.
- [ ] **Step 6: Commit** `feat(theme): add a field edge token and lighten the dark link colour`.

### Task 9: Shared style values and the owner's fonts

Item 39: shared values for the bold weight, the code font and the 2px and 6px spacing, the heading weight for every hand-typed 600, in one pass with the Lato and Open Sans change. Only the font steps wait: Steps 1 to 3 and 6 to 8 (the shared values) run now, so later tasks can use the new tokens; Steps 4 and 5 (the fonts) and the font assertions in Step 1 wait for the owner's answer to Question 3. If the answer has not come when this task starts, do the shared values, commit, and report the font steps as waiting; the dispatcher sends them as a follow-up once the owner answers. If the owner says "fonts later", skip Steps 4 and 5 and keep `font-weight-heading` at 600. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/client/ui-kit/src/theme.ts` (`SHARED_SCALE`), `src/client/shell/src/styles/_semantic.scss`, `src/client/shell/src/styles/global.scss`, every `.svelte` and `.scss` file under `src/` that hand-types `font-weight: 700`, `font-weight: 600`, a monospace font list, `0.125rem`/`2px` or `0.375rem`/`6px` spacing
- Modify (fonts): `src/client/shell/package.json` (add `@fontsource/lato` and `@fontsource/open-sans`, SIL Open Font License 1.1; Question 3 names both, so the owner's yes covers them), `src/client/shell/src/main.ts` (it imports `global.scss`), `docs/site/guides/creating-a-module.md`, `docs/TODO.md` (drop the fonts entry)
- Test: `src/client/ui-kit/src/theme.test.ts`

**Interfaces:**
- Produces in `SHARED_SCALE`: `"font-weight-bold": "700"`, `"font-mono"` (the more complete of the two monospace lists in the code today; name both in the report), `"space-0-5": "0.125rem"`, `"space-1-5": "0.375rem"`.
- Fonts: `"font-sans"` becomes `'"Open Sans", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'`; new `"font-display": '"Lato", "Open Sans", system-ui, sans-serif'` used by headings, the product name, toasts and the app's own chat notices; `"font-weight-heading"` becomes `"700"` (Lato has no 600). Bundle only the weights used (400, 500 if used, 700) and the Latin subset; never load from a third party.

- [ ] **Step 1: Failing test** in `theme.test.ts`: the four new scale keys exist with those values; with fonts, `font-display` exists and `font-weight-heading` is `"700"`.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test -- theme`. Expected: FAIL.
- [ ] **Step 3: Replace** every hand-typed value with its token: `700` → `var(--font-weight-bold)`; `600` → `var(--font-weight-heading)`; monospace lists → `var(--font-mono)`; `0.125rem`/`2px` spacing → `var(--space-0-5)`; `0.375rem`/`6px` spacing → `var(--space-1-5)`. Spacing means margin, padding, gap and inset only; leave borders, outlines and radii. Search with the Grep tool for each literal under `src/` (`*.svelte`, `*.scss`) and list every site changed in the report.
- [ ] **Step 4 (fonts): Add** the two packages, import the chosen weight files once in the shell entry, add `--font-display` to `_semantic.scss`, and set headings, the brand line, toasts and app chat notices to it.
- [ ] **Step 5 (fonts): Binary size.** Run `pnpm build` then `pnpm lint:binary-size`. Expected: pass (under 60 MiB). Record the size change.
- [ ] **Step 6: Run** Step 2 and G9 for every touched package. Expected: PASS.
- [ ] **Step 7: Live check** (G14): login card and the Settings panel at both sizes, `type.png`. Expected: headings in Lato, body in Open Sans (or unchanged faces when fonts were skipped), no layout breakage.
- [ ] **Step 8: Commit** `feat(style): share bold, mono and fine spacing values and bundle the owner's fonts`.

---

## Phase B: Panels

### Task 10: Patch dockview so floating windows carry no aria-level

Item 6 A. dockview-core 7.0.2's `AriaLevelTracker` writes `aria-level` on each floating window (`role="dialog"`), which axe rates critical; `overlayRenderContainer` reads it back. Evidence: `C:/Dev/Shadowcat/.superpowers/sdd/2026-11-25-ux-audit/task-item6-dockview-arialevel.md`. Skill: `shadowcat-codebase:shadowcat-codebase-panels`.

**Files:**
- Create: `patches/dockview-core@7.0.2.patch` (written by `pnpm patch-commit`)
- Modify: `package.json` (root; `pnpm.patchedDependencies` is written by `pnpm patch-commit`), `pnpm-lock.yaml`
- Test: `src/modules/panels/src/engine/dockview.test.ts`
- Modify: `docs/OPEN_BUGS.md`, `docs/CLOSED_BUGS.md` (move "Floating panels — dockview writes `aria-level` onto panels to order them")

**Dependency/tooling choice (flagged):** pnpm's built-in patch support, no new package. `pnpm install` re-applies the patch on every install; when dockview-core's version changes, the `dockview-core@7.0.2` key no longer matches and the Step 1 test fails, which is the signal to re-make the patch for the new version.

- [ ] **Step 1: Failing test** in `dockview.test.ts`: `it("a floating window carries no aria-level", ...)` floats a panel through the engine the way the existing floating tests do, then expects `host.querySelector('.dv-resize-container[role="dialog"]')!.hasAttribute("aria-level")` to be `false` and the same element to carry `data-sc-overlay-level`. A second test floats two panels, brings the first to front, and expects its `data-sc-overlay-level` to be `"1"` and the other's `"0"`.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-panels test -- dockview`. Expected: the two tests FAIL.
- [ ] **Step 3: Make the patch.** Run `pnpm patch dockview-core@7.0.2`; in the printed folder, in every built copy that contains them (`dist/esm/overlay/overlay.js`, `dist/esm/overlay/overlayRenderContainer.js`, their `dist/cjs` twins, and the bundled `dist/package/*.mjs`/`*.js` files that contain `aria-level`), rename the attribute `aria-level` to `data-sc-overlay-level` in the `setAttribute` write, the `getAttribute` read and the `MutationObserver` `attributeFilter`. Then `pnpm patch-commit <folder>`. Use the Grep tool on the patch folder for `aria-level`: expected no match left.
- [ ] **Step 4: Run** `pnpm install --frozen-lockfile` (expected: exit 0, patch applied) and Step 2. Expected: PASS.
- [ ] **Step 5: Run** the floating-panel e2e: `pnpm --filter @shadowcat/shell exec playwright test e2e/panels-floating.spec.ts` (after `e2e:build`). Expected: PASS (stacking still correct).
- [ ] **Step 6: Tracking.** Move the aria-level entry from `OPEN_BUGS.md` to `CLOSED_BUGS.md` with one line on the fix and the re-apply-on-upgrade rule.
- [ ] **Step 7: Commit** `fix(panels): patch dockview so floating windows carry no aria-level`.

### Task 11: OWNER CHECKPOINT — upstream dockview report text

Item 6: report the bug upstream with the fix, but the owner reads the text first, because it goes out under their account. This task writes a draft and stops. Nothing is posted.

**Files:**
- Create: `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/dockview-upstream-report.md`

- [ ] **Step 1:** Read `C:/Dev/Shadowcat/.superpowers/sdd/2026-11-25-ux-audit/task-item6-dockview-arialevel.md` and the committed patch `C:/Dev/Shadowcat/patches/dockview-core@7.0.2.patch`. Check the current upstream source (`https://raw.githubusercontent.com/dockview/dockview/master/packages/dockview-core/src/overlay/overlay.ts`) still writes `aria-level`; label the result Read or Unverified.
- [ ] **Step 2: Draft** under 250 words: title; what happens (a floating group's `role="dialog"` element gets `aria-level="<n>"`, starting at 0); why it is wrong (`aria-level` is not allowed on `dialog` and must be a positive integer; axe rules `aria-allowed-attr` and `aria-valid-attr-value`); steps to reproduce (float one panel, run axe); the suggested fix (store the stacking index in a `data-` attribute in the writer and the reader); versions (7.0.2 seen; master checked on the date). It names no product of the owner's beyond "an app using dockview-core", carries no user data, and has no links to private repos.
- [ ] **Step 3: Stop** and report the file path to the dispatcher with the line "Owner review needed before posting." Do not open an issue.

### Task 12: Panel menu and close buttons move to the group header

Item 7 A: the per-tab menu and close buttons leave the tab and sit in dockview's group header action slot, acting on the active tab; right-click (and long press) on a tab opens the same menu. Skill: `shadowcat-codebase:shadowcat-codebase-panels`.

**Files:**
- Create: `src/modules/panels/src/engine/headerActions.ts`, `src/modules/panels/src/engine/headerActions.test.ts`
- Modify: `src/modules/panels/src/engine/dockview.ts` (`PanelTabRenderer` and the `createDockview` options), `src/modules/panels/src/panels.scss`, `src/modules/panels/src/engine/dockview.test.ts`
- Modify e2e that click `.sc-tab-menu-btn`: `src/client/shell/e2e/panels-floating.spec.ts`, `src/client/shell/e2e/lan-plain-http.spec.ts`, and any other spec or walk support file the Grep tool finds for `sc-tab-menu-btn` or `sc-tab-close-btn`

**Reuse:** dockview-core's `createRightHeaderActionComponent` option (`IHeaderActionsRenderer`); the existing `PanelMenu` popover and `MenuCommand` handling (`onCommand(id, cmd, invoker)`); `createContextMenuTrigger` for the tab's right-click and long press (with `canOpen` returning `false` while dockview reports a tab drag).

**Interfaces:**
- Produces: `class GroupHeaderActions implements IHeaderActionsRenderer` in `headerActions.ts`, constructed with `(group: DockviewGroupPanel, onCommand: (id: string, cmd: MenuCommand, invoker: HTMLElement) => void)`. It renders two buttons: menu (`aria-haspopup="menu"`, `aria-label` "Panel options") and close (`aria-label` "Close"), both acting on `group.activePanel?.id`, hidden when the group has no active panel or the active panel is `STAGE_ID`. It updates on `group.api.onDidActivePanelChange` and disposes its subscriptions.
- Changes: `PanelTabRenderer` no longer creates `#menuBtn` or `#closeBtn`; the tab element holds only icon, label and badge, so it contains no nested interactive control. The tab element gets the right-click/long-press handlers, which open `PanelMenu` at the pointer for that tab's panel.
- Keyboard: on a focused tab, Shift+F10 and the ContextMenu key open the same menu.

- [ ] **Step 1: Failing tests.** `headerActions.test.ts`: the two buttons exist with their names; clicking close calls `onCommand(activeId, "close", button)`; after an active-panel change the buttons act on the new id; with `STAGE_ID` active both are hidden. In `dockview.test.ts`: `it("a tab holds no button", ...)` expects `tabEl.querySelector("button")` to be `null`; `it("right-click on a tab opens its panel menu", ...)` dispatches `contextmenu` on a tab and expects the panel menu (`role="menu"`) for that panel id. Update the existing tests that look up `.sc-tab-menu-btn` to use the header button.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-panels test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Pass `createRightHeaderActionComponent: (group) => new GroupHeaderActions(group, onCommand)` in `createDockview` options. Move the button styles in `panels.scss` from `.sc-tab-*-btn` to the header actions; keep the 44px touch rule (G5).
- [ ] **Step 4: Run** Step 2. Expected: PASS. Update the e2e specs to click the header buttons; run `pnpm --filter @shadowcat/shell exec playwright test e2e/panels.spec.ts e2e/panels-floating.spec.ts e2e/lan-plain-http.spec.ts`. Expected: PASS.
- [ ] **Step 5: Live check** (G14): the default layout at both sizes, `dock-header.png`, and the right-click menu on the chat tab (desktop), `tab-menu.png`. Expected: tabs show icon and name only; the two buttons sit at the right end of the group header.
- [ ] **Step 6: Commit** `feat(panels): move the panel menu and close buttons into the group header`.

### Task 13: Tabs collapse to icons; panel headings only when collapsed

Item 13 (tab headers collapse to their icons from `PanelMeta.icon`, then overflow into dockview's tabs-overflow list) and item 35 C (the in-panel heading shows only while its tab is collapsed to an icon; one heading level everywhere). Skill: `shadowcat-codebase:shadowcat-codebase-panels`.

**Files:**
- Modify: `src/modules/panels/src/engine/dockview.ts`, `src/modules/panels/src/panels.scss`, `src/modules/panels/src/engine/dockview.test.ts`, `src/client/shell/src/styles/global.scss`
- Modify: every panel component whose title uses `class="panel-title"` on an `h3` (the Grep tool lists them; today a mix of `h2` and `h3`): make each `h2 class="panel-title"`
- Test: `src/client/shell/e2e/panels.spec.ts`

**Reuse:** dockview's own tabs-overflow dropdown stays on (Shadowcat does not set `disableTabsOverflowList`); keep it that way. `overflowLayout` from Task 2 decides full vs icons.

**Public API:** the group element carries `data-sc-tabs-icons="true"` while its tabs show icons only (a CSS hook mods may style against).

**Interfaces:**
- Consumes: `overflowLayout` (Task 2).
- Produces: per dockview group, a `ResizeObserver` on the tab strip; each `PanelTabRenderer` reports its full width and icon width; when `overflowLayout(...)` returns anything other than "full", the group gets `data-sc-tabs-icons="true"` and every tab label is visually hidden (still the tab's accessible name). When the icons still do not fit, dockview's overflow list shows the rest.
- `global.scss`: `.panel-title` is `display: none` unless inside `[data-sc-tabs-icons="true"]`, because the tab already names the panel. Floating windows follow the same rule. In the compact (narrow-viewport) switcher, headings stay hidden.

- [ ] **Step 1: Failing tests.** `dockview.test.ts`: with the tab strip measured at 120px and three tabs whose labels need 300px but icons 120px, the group gets `data-sc-tabs-icons="true"` and each label is hidden; widened to 400px the attribute goes. `panels.spec.ts`: `test("panel titles show only when the tabs are icons")` at 1280x800 expects the chat panel's `.panel-title` (if present) hidden, then narrows the dock to 200px and expects the heading of the active panel visible.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-panels test -- dockview`. Expected: FAIL.
- [ ] **Step 3: Implement.** Change every `h3.panel-title` to `h2.panel-title` (one heading level) and update tests that query `heading level 3` for a panel title.
- [ ] **Step 4: Run** Step 2, the e2e test (after `e2e:build`), and G9 for every touched package. Expected: PASS.
- [ ] **Step 5: Live check** (G14): iPad with five panels open in the bottom drawer, `tabs-icons.png`; desktop default, `tabs-full.png`. Expected: icons only on iPad with the active panel's heading shown; full names and no heading on desktop.
- [ ] **Step 6: Commit** `feat(panels): collapse tabs to icons and show panel headings only then`.

### Task 14: Panels may supply their own title; sheets show the document name

Item 23 A. Skill: `shadowcat-codebase:shadowcat-codebase-panels`, then `shadowcat-codebase:shadowcat-codebase-sheets`.

**Files:**
- Modify: `src/client/core/src/contributions.ts` (`PanelMeta`), `src/modules/panels/src/engine/dockview.ts` (`PanelTabRenderer#renderLabels`), `src/client/ui-kit/src/sheetsController.svelte.ts`
- Test: `src/modules/panels/src/engine/dockview.test.ts`, `src/client/ui-kit/src/sheetsController.test.ts`
- Docs: `docs/site/modules/panels.md`

**Public API:** `PanelMeta.title?: PanelTitle` with `interface PanelTitle { get(): string | null; subscribe(cb: () => void): () => void }` (same shape idea as `PanelBadge`: a live value). When `get()` returns a string, the host shows it instead of `t(labelKey)`; `null` falls back to `labelKey`.

**Interfaces:**
- Produces: `PanelTitle` exported from `@shadowcat/core`.
- Produces: `SheetsController#register` passes `title` reading the document's envelope `name` through `documents.get(docId)?.name ?? null` and subscribing to `documents.subscribe`. A secret-identity token's sheet shows what the viewer receives, nothing more: the name the store holds for that viewer.

- [ ] **Step 1: Failing tests.** `dockview.test.ts`: a panel whose meta has `title: { get: () => "Mock Goblin", subscribe }` shows "Mock Goblin" in its tab; after the source changes to "Mock Orc" and calls the subscriber, the tab reads "Mock Orc"; with `get: () => null` it shows the `labelKey` text. `sheetsController.test.ts`: opening a document named "Mock Actor" registers a panel whose `panel.title.get()` is "Mock Actor"; renaming the document in the store updates it.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-panels test -- dockview` and `pnpm --filter @shadowcat/ui-kit test -- sheetsController`. Expected: FAIL.
- [ ] **Step 3: Implement**; subscribe once per tab like `#unsubBadge` and unsubscribe in `dispose`.
- [ ] **Step 4: Run** Step 2 and G9 (`@shadowcat/core`, `@shadowcat/ui-kit`, `@shadowcat/module-panels`). Expected: PASS.
- [ ] **Step 5: Docs:** describe `PanelMeta.title` in `docs/site/modules/panels.md`.
- [ ] **Step 6: Live check** (G14): open two actor sheets as a GM at desktop, `sheet-titles.png`. Expected: each window title shows its actor's name, not "Sheet".
- [ ] **Step 7: Commit** `feat(panels): let a panel supply its own title and show document names on sheets`.

### Task 15: Bigger sheets per device class, remembered size

Item 11 A plus the owner-approved `SheetMeta` change: a sheet contribution declares its default size per device class (phone, tablet, pc); the built-in sheets declare bigger defaults; each sheet kind's last size is remembered; sheets stay resizable. Item 40 (keep the `close` hook) is unchanged: `SheetHost` keeps passing `close`. Skills: `shadowcat-codebase:shadowcat-codebase-sheets`, `shadowcat-codebase:shadowcat-codebase-panels`.

Note: `src/types/generated/SheetMeta.ts` is the asset sprite-sheet type, unrelated. This task changes the contribution `SheetMeta` in `src/client/core/src/contributions.ts`.

**Files:**
- Create: `src/client/ui-kit/src/deviceClass.svelte.ts`, `src/client/ui-kit/src/deviceClass.test.ts`
- Modify: `src/client/core/src/contributions.ts` (`SheetMeta`, `DefaultPlacement` floating variant), `src/client/core/src/user-rest.ts` (`UiState.global.sheetSizes?`), `src/modules/panels/src/layout/tree.ts` (floating placement uses the given size), `src/modules/panels/src/controller.svelte.ts` (resize notification), `src/client/ui-kit/src/panelsBridge.svelte.ts`, `src/client/ui-kit/src/sheetsController.svelte.ts`, `src/client/shell/src/lib/sessionState.svelte.ts` (dirty key `"sheetSizes"`), the `index.ts` of `sheet-actor`, `sheet-item`, `sheet-note`, `sheet-table`, `sheet-playlist`, `sheet-fallback`
- Test: `src/modules/panels/src/layout/tree.test.ts`, `src/client/ui-kit/src/sheetsController.test.ts`, `src/client/shell/e2e/panels-floating.spec.ts`
- Docs: `docs/site/modules/sheet-actor.md` (the sheet contract page) and `docs/site/modules/panels.md`

**Public API:** `SheetMeta.defaultSize?: Partial<Record<DeviceClass, PanelSize>>`; `DefaultPlacement` `{ kind: "floating"; size?: PanelSize }`; `PanelSize = { w: number; h: number }` (CSS pixels); `PanelsApi.onResized(cb: (panelId: string, size: PanelSize) => void): () => void`; `deviceClass()`.

**Interfaces:**
- Produces: `type DeviceClass = "phone" | "tablet" | "pc"` and `deviceClass(): DeviceClass` (reactive like `sizeClass`): "phone" when `isCompactViewport()`; else "tablet" when `matchMedia("(pointer: coarse)").matches`; else "pc". Under jsdom (no `matchMedia`) it returns "pc".
- Produces: the tree's float placement uses `placement.size` when given, clamped to the container minus 16px on each side, instead of `SHEET_CASCADE_BASE`'s 420x520 (the cascade offset stays).
- Produces: `PanelsController` calls every `onResized` listener after it applies a `resizeFloating` op, with the new `w` and `h`.
- Produces: `SheetsController` opens a sheet with `size` = the remembered size for `"<contributionId>|<deviceClass>"` from `UiState.global.sheetSizes`, else the picked contribution's `sheet.defaultSize[deviceClass()]`, else today's 420x520. It records a `sheet:` panel's `onResized` size under the same key.
- Built-in defaults (all six sheets): `{ pc: { w: 760, h: 820 }, tablet: { w: 700, h: 900 }, phone: { w: 400, h: 720 } }`.

- [ ] **Step 1: Failing tests.** `deviceClass.test.ts`: stub `matchMedia` for each of the three cases. `tree.test.ts`: an `open` with `{ kind: "floating", size: { w: 760, h: 820 } }` in a 1280x800 container yields a rect of `w: 760` and `h: 768` (800 minus 2 x 16). `sheetsController.test.ts`: with no remembered size, a GM opening an actor at pc class requests `size { w: 760, h: 820 }`; after the panel reports `onResized("sheet:<id>", { w: 500, h: 600 })`, the next actor sheet opens at 500x600; a note sheet still opens at its own default.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-panels test -- tree` and `pnpm --filter @shadowcat/ui-kit test -- deviceClass sheetsController`. Expected: FAIL.
- [ ] **Step 3: Implement** to the interfaces. Keep `SheetHost`'s `close` prop as it is.
- [ ] **Step 4: Run** Step 2; add `test("a sheet opens at its bigger default and reopens at the size it was resized to")` to `panels-floating.spec.ts` and run it (after `e2e:build`). Expected: PASS. Then G9 for every touched package.
- [ ] **Step 5: Docs:** `defaultSize` on the sheet contract page; `size` and `onResized` in `panels.md`.
- [ ] **Step 6: Live check** (G14): open an actor sheet at both sizes, `sheet-size.png`. Expected: the window fills most of the dock height on both.
- [ ] **Step 7: Commit** `feat(sheets): declare default sheet sizes per device class and remember the last size`.

### Task 16: Drawer grab handle and collapse button

Item 15 A: on portrait tablets the bottom drawer gets a visible drag handle with a bigger touch area, and a collapse button. Skill: `shadowcat-codebase:shadowcat-codebase-panels`.

**Files:**
- Modify: `src/modules/panels/src/layout/tree.ts` (`ZoneNode.collapsed?`, op `collapseZone`), `src/modules/panels/src/layout/persist.ts` (accept `collapsed`), `src/modules/panels/src/engine/dockview.ts`, `src/modules/panels/src/engine/headerActions.ts` (Task 12), `src/modules/panels/src/panels.scss`, `src/client/ui-kit/src/icons.ts`, `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/panels/src/layout/tree.test.ts`, `src/modules/panels/src/layout/persist.test.ts`, `src/modules/panels/src/engine/headerActions.test.ts`

**Interfaces:**
- Consumes: `GroupHeaderActions` (Task 12).
- Produces: `LayoutOp` `{ op: "collapseZone"; zone: ZoneId; collapsed: boolean }`; `ZoneNode.collapsed?: boolean`. A collapsed zone renders at its tab-strip height and keeps its `size` for when it expands; the same-reference no-op rule holds (collapsing a collapsed zone returns the input).
- Produces: on the bottom zone's first group, `GroupHeaderActions` shows a third button, "Collapse" (`ICONS.caretDown`, Phosphor `caret-down`) or "Expand" (`ICONS.caretUp`, Phosphor `caret-up`), dispatching `collapseZone`.
- Produces: the sash between the stage and the bottom zone draws a visible grip (a 40x4 rounded bar in `var(--text-muted)`, centred) and its pointer hit area is 24px tall (12px each side of the line); the drawn line stays 4px.

- [ ] **Step 1: Failing tests.** `tree.test.ts`: `collapseZone` sets and clears `collapsed` and keeps `size`; collapsing twice returns the same reference. `persist.test.ts`: a layout with `collapsed: true` round-trips; a non-boolean `collapsed` fails the guard. `headerActions.test.ts`: the bottom zone's group shows "Collapse"; clicking it emits `{ op: "collapseZone", zone: "bottom", collapsed: true }`; a right-zone group shows no such button.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-panels test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2 and G9. Expected: PASS.
- [ ] **Step 5: Live check** (G14, iPad): `drawer.png` (grip visible), `drawer-collapsed.png` after tapping Collapse (drawer shows only its tab strip, map taller), and a touch drag started 10px from the line resizes the drawer (record the before and after heights in the report).
- [ ] **Step 6: Commit** `feat(panels): add a drawer grip and a collapse button`.

### Task 17: Named panel layouts

Item 4 follow-up 3: users save and load named panel layouts; the last layout is already remembered per world (no change there). Per account, in a "Layouts" group of the panel launcher (Question 9). Skills: `shadowcat-codebase:shadowcat-codebase-panels`, `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Create: `src/modules/panels/src/layout/namedLayouts.ts`, `src/modules/panels/src/layout/namedLayouts.test.ts`
- Modify: `src/client/core/src/user-rest.ts` (`UiState.global.panelLayouts?`), `src/modules/panels/src/controller.svelte.ts`, `src/client/ui-kit/src/panelsBridge.svelte.ts`, `src/client/shell/src/lib/sessionState.svelte.ts` (dirty key `"panelLayouts"`), the shell code that builds `PanelsControllerDeps`, `src/modules/topbar/src/LauncherMenu.svelte`, `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/panels/src/controller.test.ts`, `src/modules/topbar/src/LauncherMenu.test.ts`

**Reuse:** `encodeLayout`, `decodeLayout` and `prune` (a loaded layout drops panels that are not registered now, the same way a stale per-world layout is pruned); `promptDialog` for the name; `RowMenuButton` (Task 1) for each saved layout's Delete; `confirmDialog` for Delete.

**Public API:** `PanelsApi.layouts: { list(): string[]; save(name: string): void; load(name: string): void; remove(name: string): void; subscribe(cb: () => void): () => void }` on `AppContext.panels`.

**Interfaces:**
- Produces: in `namedLayouts.ts`, `MAX_NAMED_LAYOUTS = 20`, `MAX_LAYOUT_NAME_CHARS = 40`, and pure helpers `saveNamed(store: Record<string, unknown>, name: string, layout: PanelLayoutV1): Record<string, unknown>`, `removeNamed(store, name)`, `listNamed(store): string[]` (sorted with the shared locale compare). Saving an existing name replaces it; saving past 20 names refuses (returns the input) and the caller shows a warning notice.
- Produces: `PanelsController.loadNamed(name)` decodes, prunes against the current registrations, and replaces the live layout through one reducer op (add `{ op: "replace"; layout: PanelLayoutV1 }` if no such op exists), which then persists as the world's last layout like any change.
- Launcher: a "Layouts" group after the panel groups with "Save layout…" (prompt for a name, 1 to 40 characters) and one entry per saved name (click loads; its "…" menu has Delete, with confirm).

- [ ] **Step 1: Failing tests.** `namedLayouts.test.ts` for the three helpers and both limits. `controller.test.ts`: save "Mock layout", change the layout, load "Mock layout": the layout equals the saved one minus panels no longer registered. `LauncherMenu.test.ts`: the Layouts group lists saved names; choosing one calls `layouts.load`.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-panels test` and `pnpm --filter @shadowcat/module-topbar test -- LauncherMenu`. Expected: FAIL.
- [ ] **Step 3: Implement**; wire `getNamedLayouts`/`setNamedLayouts` through the shell's session state.
- [ ] **Step 4: Run** Step 2 and G9. Expected: PASS.
- [ ] **Step 5: Live check** (G14, desktop): save a layout, move chat to the left zone, load the saved layout: `layout-saved.png` (launcher open on the Layouts group) and `layout-loaded.png`. Expected: chat back on the right after load.
- [ ] **Step 6: Commit** `feat(panels): save and load named layouts`.

---

## Phase C: Settings

### Task 18: Grouped launcher, three settings panels, role label

Items 22 (launcher grouped Play / Content, and the Settings group becomes "User Settings", "World Settings" and "Modules") and 36 ("GM" or "Player" in the status bar and Settings). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/client/core/src/contributions.ts` (`PanelMeta.group?`), `src/modules/topbar/src/LauncherMenu.svelte`, the `index.ts` of every module that contributes a panel (`chat`, `combat-tracker`, `scene-browser`, `actors`, `factions`, `conditions`, `notes`, `tables`, `asset-browser`, `audio`, `vfx`, `settings`, `game-settings`), `src/modules/settings/src/index.ts`, `src/modules/settings/src/Settings.svelte`, `src/modules/statusbar/src/StatusBar.svelte`, `src/client/ui-kit/src/locales/en.ts`
- Create: `src/modules/settings/src/ModulesPanel.svelte` (hosts the existing `ModuleManager`)
- Test: `src/modules/topbar/src/LauncherMenu.test.ts`, `src/modules/settings/src/index.test.ts`, `src/modules/settings/src/Settings.test.ts`, `src/modules/statusbar/src/StatusBar.test.ts`, `src/client/shell/src/lib/defaultModuleOrder.test.ts`

**Public API:** `PanelMeta.group?: string`. Built-in ids `"play"`, `"content"`, `"settings"` have headings "Play", "Content", "Settings"; a panel with an unknown or absent group (a mod panel, an open sheet) is listed after the groups, as today. Task 17's "Layouts" group (saved layouts, not panels) stays last, after the ungrouped panels.

**Interfaces:**
- Consumes: Task 17's "Layouts" group in `LauncherMenu.svelte`; keep it and its tests as they are.
- Groups: play = chat, combat tracker, scene browser; content = actors, factions, conditions, notes, tables, asset browser, audio, FX; settings = User Settings (`settings:panel`, label "User Settings"), World Settings (`game-settings:panel`, label "World Settings", GM only), Modules (new `settings:modules`, label "Modules", GM only, `icon: "modules"`; add `ICONS.modules`, Phosphor `puzzle-piece`). Within a group, the existing `order` sorts.
- `Settings.svelte` no longer renders `ModuleManager`; `ModulesPanel.svelte` does.
- Role label: `role.gm` = "GM", `role.player` = "Player"; `StatusBar.svelte` and `Settings.svelte` show `t("role." + role)` instead of the raw value.

- [ ] **Step 1: Failing tests.** `LauncherMenu.test.ts`: headings Play, Content, Settings in that order with the panels above under each; an ungrouped mod panel listed after them; the "Layouts" heading last, after the ungrouped panel; Task 17's Layouts tests still pass unchanged. `index.test.ts` (settings): the module contributes `settings:modules` with `gmOnly: true` and `group: "settings"`. `Settings.test.ts`: no module manager inside; role text "GM" for a GM. `StatusBar.test.ts`: "GM" / "Player", never "gm".
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-topbar test -- LauncherMenu`, `pnpm --filter @shadowcat/module-settings test`, `pnpm --filter @shadowcat/module-statusbar test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Rename the game-settings tab label to "World Settings".
- [ ] **Step 4: Run** Step 2, `pnpm --filter @shadowcat/shell test -- defaultModuleOrder`, and G9 for every touched package. Update e2e specs that open "Game settings" or find the module manager in Settings (the Grep tool: `launcher-item-game-settings`, `gameSettings.tab`, `Game settings`); run those specs. Expected: PASS.
- [ ] **Step 5: Live check** (G14): the launcher open as GM at both sizes, `launcher.png`; the status bar, `statusbar.png`. Expected: three headed groups; the list fits or scrolls; "GM" in the status bar.
- [ ] **Step 6: Commit** `feat(launcher): group panels and split settings into user, world and modules`.

### Task 19: Settings layout with categories; User Settings uses it

Item 25 A, modelled on the owner's reference picture `owner-references/item25-settings-window-categories.png` (look at it first): categories under group headings in a left list on desktop and as tabs on tablets; "All settings" is the default category; one search filters the category list, another filters the settings in the active category (across everything in "All settings"); each category page has a title, a one-line description, collapsible sections and a two-column grid (label left, control right). Not taken from the picture: Export/Import buttons and a "saved in file" notice. This task builds the layout and applies it to User Settings. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Create: `src/client/ui-kit/src/SettingsLayout.svelte`, `src/client/ui-kit/src/SettingsLayout.test.ts`, `src/client/ui-kit/src/settingsCategories.ts`, `src/client/ui-kit/src/settingsCategories.test.ts`
- Modify: `src/client/ui-kit/src/SettingsRow.svelte` (Task 5: reads the filter), `src/client/ui-kit/src/index.ts`, `src/client/core/src/contributions.ts` (`SettingsSectionMeta`), `src/modules/settings/src/Settings.svelte`, `src/modules/settings/src/registerSetting.ts`, `src/modules/settings/src/SettingRow.svelte` (renders through `SettingsRow`), `src/modules/settings/src/index.ts`, `src/modules/chat-bubbles/src/index.ts`, `src/modules/ducking/src/index.ts`, `src/modules/onboarding/src/index.ts`, `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/settings/src/Settings.test.ts`, `src/modules/settings/src/registerSetting.test.ts`
- Docs: `docs/site/modules/settings.md`, `docs/site/guides/creating-a-module.md`

**Reuse:** the existing `SETTINGS_SECTION_CONTRACT` seam and `registerSetting`; `SettingsRow` (Task 5); `createArrowGroup` (Task 6) for the tablet tab list; the `sizeClass`/`deviceClass` readers for desktop vs tablet.

**Public API:** `SettingsSectionMeta.category?: string` (a built-in category id or a module's own), `SettingsSectionMeta.scope?: "user" | "world"` (default `"user"`; World Settings renders the `"world"` ones in Task 21), `SettingsSectionMeta.description?: string` (i18n key of a one-line description); `RegisterSettingOptions` gains the same three optional fields.

**Interfaces:**
- Produces: `interface SettingsCategory { id: string; label: string; description: string; group: string; sections: SettingsCategorySection[] }`, `interface SettingsCategorySection { id: string; label: string; render: Snippet }`, and `SettingsLayout` props `{ title: string; groups: { id: string; label: string }[]; categories: SettingsCategory[] }`. The layout adds the "All settings" category first (every section of every category, in order). Category search: case-insensitive substring of the category label. Settings search: `setContext(SETTINGS_FILTER_KEY, filter)` with a `$state` object `{ query: string }` read by `SettingsRow`, which renders `hidden` when neither its label nor its description contains the query; a section whose rows are all hidden is hidden (CSS `:has()`). Sections are `<details open>` with the section label as `<summary>`. Desktop (`deviceClass() === "pc"`): left list with group headings; tablet and phone: a `role="tablist"` row of categories.
- Produces: `groupSections(sections: Contribution[], builtins: SettingsCategory[], moduleName: (moduleId: string) => string): SettingsCategory[]` in `settingsCategories.ts`: a section whose `category` matches a built-in id joins it; any other section joins a category named after its module under the "Modules" group, one category per module.
- User Settings categories (group "Core"): `general` (role, language, leave world, log out), `appearance` (theme and custom themes), `performance`, `account` (profile, password), `keys` (keybindings), `invites` (GM), `server` (server admin: users, trash, backups, port forwarding). Each built-in section and each first-party `registerSetting` call passes its `category`: chat bubbles and ducking → `appearance` and `performance` respectively only if that is where they read best; otherwise their module's own category. Record each choice in the report.

- [ ] **Step 1: Failing tests.** `settingsCategories.test.ts`: a built-in-category section joins it; two sections from module `mock-mod` form one "Modules" category. `SettingsLayout.test.ts`: "All settings" is first and active; typing "lang" in the category search leaves only matching categories; typing "theme" in the settings search hides rows without it and hides a section left empty; on a stubbed coarse pointer the categories render as tabs with arrow-key movement. `Settings.test.ts`: the panel renders through `SettingsLayout` with the seven Core categories; a `registerSetting` with `scope: "world"` is not shown in User Settings.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test -- SettingsLayout settingsCategories` and `pnpm --filter @shadowcat/module-settings test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Move today's controls into `SettingsRow` rows inside their categories; existing managers (`InviteManager`, `UserManager`, `TrashManager`, `ProfileEditor`, `ChangePasswordForm`, `ThemeEditor`, `PerformanceEditor`, `KeybindingsSection`, `BackupManager`, `PortForwardSection`) render as sections whole.
- [ ] **Step 4: Run** Step 2 and G9 for every touched package. Update e2e specs that scroll Settings to find a section (the Grep tool over `src/client/shell/e2e` and `src/client/shell/ux-walk` for `settings` selectors) so they pick its category first; run them. Expected: PASS.
- [ ] **Step 5: Live check** (G14): User Settings at both sizes, `user-settings.png`, and with "theme" typed in the settings search, `user-settings-search.png`. Expected: category list left on desktop, tabs on iPad, two-column rows.
- [ ] **Step 6: Commit** `feat(settings): add the category settings layout and use it for user settings`.

### Task 20: World Settings in categories, part 1

Items 25 and 26 for World Settings (today's game settings): the same layout; one row pattern; no "Engine default" source lines; a reset arrow beside a value that differs from its default. Part 1 moves the world defaults (movement, tokens, vision, lighting, fog). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell` (its `references/ui-module-packages.md` game-settings notes).

**Files:**
- Create in `src/modules/game-settings/src/`: `MovementSettings.svelte`, `TokenSettings.svelte`, `VisionSettings.svelte`, `LightingSettings.svelte`, each with a test
- Modify: `src/modules/game-settings/src/GameSettingsPanel.svelte` (becomes the `SettingsLayout` host), `src/client/ui-kit/src/locales/en.ts` (drop the `gameSettings.source.*` keys when no code reads them)
- Test: `src/modules/game-settings/src/world-defaults.test.ts`, `provenance.test.ts`, `vision-gradation-editors.test.ts`, `GameSettingsPanel.labels.test.ts`, `GameSettingsPanel.touch.test.ts`, `src/client/shell/e2e/combat-settings.spec.ts` (it asserts "Engine default")

**Reuse:** the panel's existing `prov(path)` provenance reader and `resetToSystem(path, old)`; `SettingsRow` (`changed` and `onreset`); `SettingsLayout` (Task 19).

**Interfaces:**
- Consumes: `SettingsLayout`, `SettingsCategory` (Task 19); `SettingsRow` (Task 5).
- Produces: each category component takes the props the panel passes today (`ws`, `wsys`, `set`, `prov`, `resetToSystem`, `scene` as each needs) and renders one `SettingsRow` per control with `changed = prov(path).source === "world" && !valuesEqual(prov(path).value, fallbackValue(path))`, where `fallbackValue` is the system or engine value the reset restores, and `onreset = () => resetToSystem(path, old)`. The hint lines (`data-testid="provenance:<path>"`) are removed; tests that read them assert the reset arrow instead.
- Categories (group "Core"): `movement` (movement restriction, movement model, diagonal rule, animation speed, animation easing), `tokens` (auto-rotate, facing vision, facing turn rule; Task 27 adds owner controls here), `vision` (fog pooling, gradation bands, vision modes), `lighting` (lighting on, light mode, fog).

- [ ] **Step 1: Failing tests.** `world-defaults.test.ts`: no element with text "Engine default"; a world value equal to the default shows no reset arrow; a differing world value shows "Reset <label>", and clicking it dispatches the same Update `resetToSystem` does today (assert the op). Category tests: each component renders its rows in a two-column `SettingsRow` grid.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-game-settings test`. Expected: FAIL.
- [ ] **Step 3: Implement.** `GameSettingsPanel.svelte` keeps the categories Task 21 has not moved yet as one interim "More" category, so nothing disappears between the two commits.
- [ ] **Step 4: Run** Step 2, G9, and `pnpm --filter @shadowcat/shell exec playwright test e2e/combat-settings.spec.ts` (after `e2e:build`) with its "Engine default" assertions changed to the reset arrow. Expected: PASS.
- [ ] **Step 5: Live check** (G14): World Settings, Movement category, both sizes, `world-movement.png`. Expected: aligned rows, no source lines, a reset arrow only on a changed value.
- [ ] **Step 6: Commit** `feat(world-settings): show world defaults in categories with reset arrows`.

### Task 21: World Settings in categories, part 2, and module world settings

Items 25, 26 and 22 (World Settings holds the world's defaults, the game system's settings, and each module's own settings). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Create in `src/modules/game-settings/src/`: `DiceSettings.svelte`, `ChatSettings.svelte`, `AudioSettings.svelte`, `SceneSettings.svelte`, each with a test
- Modify: `GameSettingsPanel.svelte`, `CombatSettings.svelte`, `CombatSceneOverrides.svelte`, `ResourceRegistryEditor.svelte` (rows through `SettingsRow`), `src/modules/game-settings/src/index.ts` (`requires` the settings-section contract it now reads), `src/modules/settings/src/registerSetting.ts` (world-scope rows read and write through `ModuleContext.settings` world storage)
- Create (category deep link): `src/client/ui-kit/src/settingsNav.svelte.ts`, `src/client/ui-kit/src/settingsNav.test.ts`
- Modify (category deep link): `src/client/ui-kit/src/SettingsLayout.svelte`, `src/client/ui-kit/src/SettingsLayout.test.ts`, `src/client/ui-kit/src/appContext.ts` (`settingsNav`), `src/client/ui-kit/src/index.ts`, `src/client/ui-kit/src/__fixtures__/appContextTest.ts` (a fresh `SettingsNav` per test context), `src/client/shell/src/lib/worldSession.svelte.ts` (holds the one stable `SettingsNav` instance, as it holds `tokenSelection`)
- Test: `dice-settings.test.ts`, `chat-settings.test.ts`, `audio-settings.test.ts`, `combat-settings.test.ts`, `combat-scene-overrides.test.ts`, `scene-overrides.test.ts`, `scene-ambience.test.ts`, `resource-registry.test.ts`
- Docs: `docs/site/modules/game-settings.md`, `docs/site/guides/creating-a-module.md` (world-scope settings)

**Public API:** module world settings: a `SETTINGS_SECTION_CONTRACT` contribution with `scope: "world"` renders in World Settings (GM only) and not in User Settings. `AppContext.settingsNav: SettingsNav`, `SettingsNav` exported from `@shadowcat/ui-kit`, and `SettingsLayout`'s new props (below).

**Interfaces:**
- Consumes: Tasks 19 and 20.
- Categories: Core group: `combat` (combat settings and the resource registry), `dice`, `chat`, `audio` (Task 40 adds pause audio here), `scene` (per-scene overrides, combat scene overrides, ambience). "Game system" group: the `scope: "world"` sections contributed by the active system module (`ModuleRegistry.systemModule()`). "Modules" group: every other module's `scope: "world"` sections, one category per module (`groupSections`). The interim "More" category from Task 20 goes away.
- Produces (category deep link, so another module can open a settings panel on one category; modules cannot import each other): `class SettingsNav` in `settingsNav.svelte.ts` with `open(panelId: string, categoryId: string): void` (records `categoryId` as pending for `panelId`, replacing an earlier pending one), `pending(panelId: string): string | null` (reactive: reads a `$state` record) and `consume(panelId: string): void` (clears it). `open` does not open the panel; the caller follows it with `ctx.panels.open(panelId)`. `SettingsLayout` gains `requestedCategory?: string | null` and `onCategoryShown?: () => void`: when `requestedCategory` names one of its categories, that category becomes active and `onCategoryShown` is called; an unknown id changes nothing and still calls `onCategoryShown`. `GameSettingsPanel.svelte` passes `ctx.settingsNav.pending("game-settings:panel")` and `() => ctx.settingsNav.consume("game-settings:panel")`. Its one consumer in this plan is Task 46's Tracker configuration button. Built-in category ids are the ids above (`combat`, `dice`, `chat`, `audio`, `scene`, and Task 20's `movement`, `tokens`, `vision`, `lighting`).

- [ ] **Step 1: Failing tests** per new component (rows, reset arrows, no source lines) and `GameSettingsPanel`: a `scope: "world"` section from `mock-mod` appears under the "Modules" group as its own category; the system module's appears under "Game system"; with `ctx.settingsNav.open("game-settings:panel", "combat")` called before mount, the panel opens on the Combat category and `pending("game-settings:panel")` is `null` afterwards. `settingsNav.test.ts`: `open` then `pending` returns the id; a second `open` replaces it; `consume` clears it; a pending id for one panel is not seen by another. `SettingsLayout.test.ts`: `requestedCategory: "b"` makes category `b` active and calls `onCategoryShown` once; `requestedCategory: "nope"` keeps "All settings" active and calls it once.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-game-settings test` and `pnpm --filter @shadowcat/ui-kit test -- settingsNav SettingsLayout`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2 and G9 for every touched package (`@shadowcat/ui-kit`, `@shadowcat/shell`, `@shadowcat/module-settings`, `@shadowcat/module-game-settings`); run `e2e/combat-settings.spec.ts`, `e2e/ducking.spec.ts` and `e2e/scene-padding.spec.ts` (after `e2e:build`). Expected: PASS. Describe `settingsNav` in `docs/site/guides/creating-a-module.md` beside the world-scope settings text.
- [ ] **Step 5: Live check** (G14): World Settings "All settings" at both sizes, `world-all.png`; Scene category, `world-scene.png`.
- [ ] **Step 6: Commit** `feat(world-settings): finish categories and host module world settings`.

### Task 22: A bad language code from a mod is refused; the language list updates live

Item 41 C. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell` (its `references/appcontext-i18n-and-session-seams.md`).

**Files:**
- Modify: `src/client/core/src/i18n.ts` (`I18n.addMessages`), `src/client/ui-kit/src/i18n.svelte.ts` (a reactive locale list), the language row in `src/modules/settings/src/Settings.svelte` (now inside the "General" category)
- Test: `src/client/core/src/i18n.test.ts`, `src/client/ui-kit/src/i18n.test.ts`, `src/modules/settings/src/Settings.test.ts`
- Modify: `docs/OPEN_BUGS.md`, `docs/CLOSED_BUGS.md` ("Settings — a mod's languages are not listed, and a bad language code crashes the panel")
- Docs: `docs/site/guides/creating-a-module.md` (the refusal)

**Public API:** `I18n.addMessages` refuses (adds nothing, returns as before) a locale code for which `Intl.getCanonicalLocales(code)` throws, and logs one warning through the instance's logger naming the code and the module id: `Refused messages for unparseable language code "<code>" from module "<id>"`.

**Interfaces:**
- Produces: `isParseableLocale(code: string): boolean` exported from `@shadowcat/core`'s i18n module (true when `Intl.getCanonicalLocales` accepts it).
- Produces: the ui-kit adapter exposes `locales()` that re-reads `i18n.locales` on every `subscribe` notification; `addMessages` for a new locale notifies subscribers.
- The Settings language list reads `locales()`, so a mod-added `fr` appears without remounting.

- [ ] **Step 1: Failing tests.** `i18n.test.ts` (core): `addMessages("en_@@", {...}, { module: "mock-mod" })` leaves `locales` unchanged and the logger's `warn` got the message above; `addMessages("fr", ...)` adds `fr` and notifies a subscriber. `Settings.test.ts`: mount, then add `fr` messages: the language options include "français" without a remount; adding `en_@@` leaves the panel rendered.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/core test -- i18n`, `pnpm --filter @shadowcat/ui-kit test -- i18n`, `pnpm --filter @shadowcat/module-settings test -- Settings`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2 and G9. Expected: PASS. Move the bug entry to `CLOSED_BUGS.md`.
- [ ] **Step 5: Commit** `fix(i18n): refuse unparseable language codes and list mod languages live`.

### Task 23: OWNER CHECKPOINT — the shortened setting labels

Item 25 follow-up: every setting's label and options rewritten short and grouped into categories, under the naming rule (one word best, two fine, three or more needs a reason). The owner approves the whole list before any rename lands (Task 57 applies it). This task drafts and stops.

**Files:**
- Create: `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/setting-labels.md`

- [ ] **Step 1:** List every label and option text shown in User Settings and World Settings after Tasks 19 to 21 (read `src/client/ui-kit/src/locales/en.ts` for each key the settings components use; the Grep tool over `src/modules/settings`, `src/modules/game-settings` and every `registerSetting` call).
- [ ] **Step 2: Draft** a table: category, i18n key, current text, proposed text, word count, and a reason for any three-word or longer proposal. Category names are in it too. Pre-filled from the owner's own rulings: Tokens > "Rotation": "Any time" (default) / "On own turn" for `gameSettings.facingTurnRule`; chat bubbles' `chatBubbles.setting` → "Chat bubbles". Use the plain language of the existing option where it already reads well; the list changes words only, never what a setting does.
- [ ] **Step 3:** Add an empty section "Added after this draft" at the end. Later tasks that add a setting (28, 40, 42, 43, 48) append their labels there.
- [ ] **Step 4: Stop** and report the file path with the line "Owner approval needed before Task 57."

---

## Phase D: Tools, inspector and tokens

### Task 24: Tool options panel, inspector panel and the inspector contract

Item 2 D (the active tool's options in a dockable panel docked top right; the selected object's options in a dockable panel docked bottom right; the tool rail keeps only the tool icons) and item 4 follow-up 3 (the inspector starts closed for everyone). Pictures: `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/owner-pictures/item-02/`. Skills: `shadowcat-codebase:shadowcat-codebase-panels`, then `shadowcat-codebase:shadowcat-codebase-scene-rendering` (scene-tools part).

**Files:**
- Modify: `src/client/core/src/contributions.ts` (`DefaultPlacement`; new `INSPECTOR_SECTION_CONTRACT` and `InspectorSectionMeta`), `src/client/core/src/index.ts`
- Modify: `src/modules/panels/src/layout/tree.ts` (group-aware docked placement; closed-at-start), `src/modules/panels/src/controller.svelte.ts` (`#openPlacementFor`, default layout build)
- Create: `src/modules/scene-tools/src/ToolOptionsPanel.svelte`, `ToolOptionsPanel.test.ts`, `InspectorPanel.svelte`, `InspectorPanel.test.ts`, `SelectionInspector.svelte`, `SelectionInspector.test.ts`
- Modify: `src/modules/scene-tools/src/ToolRail.svelte` (the active-tool options block and the selected-entity editing block move out), `src/modules/scene-tools/src/index.ts` (two panel contributions; `provides` the inspector contract), `src/modules/scene-tools/src/ToolRail.test.ts`, `ToolRailCompact.test.ts`, `src/client/ui-kit/src/locales/en.ts`, `src/client/ui-kit/src/icons.ts`
- Modify: e2e and walk specs that reach tool options or entity editing through the rail (the Grep tool over `src/client/shell/e2e` and `src/client/shell/ux-walk` for the test ids inside the moved blocks)
- Test: `src/modules/panels/src/layout/tree.test.ts`, `src/modules/panels/src/controller.test.ts`, `src/client/shell/e2e/default-layout.spec.ts`
- Docs: `docs/site/modules/panels.md`, `docs/site/modules/scene-tools.md`

**Public API:** `DefaultPlacement` docked variant gains `group?: string` and `startClosed?: boolean`. New `INSPECTOR_SECTION_CONTRACT = "shadowcat.inspector-section"` with `interface InspectorSectionMeta { labelKey: string; order?: number; appliesTo: "token" | "wall" | "light" | "region" | "drawing" | "template" }`; the contribution's component receives `{ id: string }` (the selected object's document id).

**Interfaces:**
- Produces: docked placement with `group`: panels sharing a `group` id in a zone share one dockview group; different groups in one zone stack top to bottom, ordered by the lowest `order` among each group's panels; a panel with no `group` joins the zone's group `"main"` (today's behaviour). A panel with `startClosed: true` is registered and listed in the launcher but is not in the default layout; `panels.open(id)` then places it at its default placement.
- Produces: panel `scene-tools:options` (label "Options", `icon: "toolOptions"` = Phosphor `sliders-horizontal`, `defaultPlacement: { kind: "docked", zone: "right", group: "tool-options", order: -10 }`). It renders the options of `controller.active` (the block that sits after the tool buttons in `ToolRail.svelte` today, moved whole), or the empty line "No options" when the active tool has none.
- Produces: panel `scene-tools:inspector` (label "Inspector", `icon: "inspector"` = Phosphor `info`, `defaultPlacement: { kind: "docked", zone: "right", group: "inspector", order: 100, startClosed: true }`). It shows, for the one selected object, every `INSPECTOR_SECTION_CONTRACT` contribution whose `appliesTo` matches its type, sorted by `order`; with nothing selected, the line "Nothing selected". `SelectionInspector.svelte` is scene-tools' own section set for `wall`, `light`, `region`, `drawing` and `template` (the selected-entity editing block of `ToolRail.svelte` today, moved whole).
- `ToolRail.svelte` keeps the tool buttons, the pan-to-owned button and the moves-frozen chip; it loses both moved blocks. The emote palette and speak-as stay until Tasks 43 and 26 move them.

- [ ] **Step 1: Failing tests.** `tree.test.ts`: two right-zone panels with groups `tool-options` (order -10) and `main` (order 0) form two groups, tool-options first; a `startClosed` panel is absent from the built default layout and present after `open`. `ToolOptionsPanel.test.ts`: with `active = "wall"` the wall options render; with `active = "ping"` the "No options" line. `InspectorPanel.test.ts`: a stub `INSPECTOR_SECTION_CONTRACT` section with `appliesTo: "token"` renders when one token is selected and not when a wall is. `default-layout.spec.ts`: the Options tab is in the right dock above chat and no Inspector tab is open at first load, for a GM and for a player.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-panels test` and `pnpm --filter @shadowcat/module-scene-tools test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Move the two blocks with their state and helpers; keep every existing `data-testid` so moved tests only change where they mount. Move the rail tests for those blocks into the new components' test files.
- [ ] **Step 4: Run** Step 2, G9 for `@shadowcat/core`, `@shadowcat/module-panels`, `@shadowcat/module-scene-tools`, and the updated e2e specs (after `e2e:build`). Expected: PASS. Confirm `ToolRail.svelte` shrank and record its new line count.
- [ ] **Step 5: Docs:** the two placement fields in `panels.md`; the inspector contract in `scene-tools.md` with a minimal section example.
- [ ] **Step 6: Live check** (G14): GM with the wall tool active, then a wall selected and the Inspector opened from the launcher, both sizes: `options.png`, `inspector.png`. Expected: options top right, inspector bottom right, the rail a single column of icons.
- [ ] **Step 7: Commit** `feat(scene-tools): move tool options and the selection inspector into dockable panels`.

### Task 25: Everyone starts with the Select tool

Item 3 A: GMs also start with Select/Move. Today `SceneToolsController.active` starts `null` for everyone. Skill: `shadowcat-codebase:shadowcat-codebase-scene-rendering`.

**Files:**
- Modify: `src/modules/scene-tools/src/controller.svelte.ts` (`active` initial value and the `ctx.scene.setActiveTool` call at start)
- Test: `src/modules/scene-tools/src/controller.svelte.test.ts`, `src/client/shell/e2e/stage.spec.ts`

- [ ] **Step 1: Failing tests.** `controller.svelte.test.ts`: `it.each(["gm", "player"])("%s starts with the select tool")` expects `controller.active === "select"` after construction and `setActiveTool` called once with `"select"`. Add to `stage.spec.ts`: after GM login with no click, the Select tool button has `aria-pressed="true"`.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-scene-tools test -- controller`. Expected: FAIL.
- [ ] **Step 3: Implement.** Start `active` at `"select"`. A `toggle("select")` while select is active keeps today's behaviour (deactivates to `null`).
- [ ] **Step 4: Run** Step 2, G9, and the e2e spec (after `e2e:build`). Fix tests that assumed no active tool at start by asserting the new start state. Expected: PASS.
- [ ] **Step 5: Commit** `feat(scene-tools): start every user on the select tool`.

### Task 26: Actors panel becomes a list; token controls move to the inspector

Item 4 (compact one-line actor rows; clicking the name opens the sheet; the row's other actions are a context menu by right-click, long press and "…"; GM per-actor selects and number boxes leave the row; condition buttons show names; Delete token is GM-only, at the bottom, behind a confirm dialog), item 4 follow-up 1 (only the GM can delete tokens; players do not see the button) and item 19's default actor (Question 5). Pictures: `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/owner-pictures/item-04/`. Skill: `shadowcat-codebase:shadowcat-codebase-actors-tokens`.

**Files:**
- Create: `src/modules/actors/src/ActorRow.svelte`, `ActorRow.test.ts`, `TokenInspectorSection.svelte`, `TokenInspectorSection.test.ts`
- Modify: `src/modules/actors/src/ActorsPanel.svelte` (the list only; the token controls block leaves), `src/modules/actors/src/TokenQuickEdit.svelte` (delete: GM only, confirm, at the bottom), `src/modules/actors/src/index.ts` (contributes `INSPECTOR_SECTION_CONTRACT` with `appliesTo: "token"`), `src/client/ui-kit/src/ConditionTogglePalette.svelte` (a ui-kit component exported from `@shadowcat/ui-kit`; condition names beside icons), `src/client/core/src/user-rest.ts` (`UiState.worlds[world].defaultActor?: string`), `src/client/ui-kit/src/appContext.ts` (`defaultActor` reader and setter), `src/client/shell/src/lib/sessionState.svelte.ts`, `src/modules/scene-tools/src/ToolRail.svelte` (the speak-as block moves to the token section), `src/client/ui-kit/src/locales/en.ts`
- Test: `src/client/ui-kit/src/ConditionTogglePalette.test.ts` (create it if absent), `src/modules/actors/src/ActorsPanel.test.ts`, `ActorsPanel.bars.test.ts`, `TokenQuickEdit.test.ts`, `src/client/shell/e2e/token-delete.spec.ts`, `src/client/shell/e2e/token-quick-edit.spec.ts`, `src/client/shell/e2e/pan-to-owned.spec.ts`

**Reuse:** `createContextMenuTrigger` with `canOpen` returning `false` while a row drag is in progress (rows are drag sources for placing tokens; Review Focus 1); `RowMenuButton` (Task 1); `ContextMenu`; `confirmDialog`; `ctx.canDelete`; the existing locate-on-scene and hide-name actions (move them into the menu, do not rewrite them).

**Public API:** `AppContext.defaultActor: { get(): string | null; set(actorId: string | null): void }` (per world, in the account's UI state).

**Interfaces:**
- Consumes: `INSPECTOR_SECTION_CONTRACT` (Task 24), `RowMenuButton` and `ContextMenuItem.icon`/`danger` (Task 1).
- Produces: `ActorRow` props `{ actor: ActorSummary; onOpen: (id: string) => void; getMenuItems: () => ContextMenuItem[]; onMenu: (request: ContextMenuRequest) => void }` (`ActorSummary` is the row data type the panel already derives; name it in the report). One line: portrait, name as a button that calls `onOpen`, then `RowMenuButton`. Everything else a row shows today (GM selects, number boxes) moves to the actor sheet or the token section; list where each went in the report.
- Menu items: Locate on scene (`icon: "locate"`), Hide name (GM, toggles), Default (player, only on an actor the player owns; sets `defaultActor`; checked state shown), and any other per-row action the row has today.
- Produces: `TokenInspectorSection` (props `{ id: string }`): the controls the Actors panel shows for the selected token today, in the same order, plus the speak-as control from the rail. Condition toggles show their names beside their icons.
- Delete token: last item of the section, rendered only for a GM (`ctx.role === "gm"` and `ctx.canDelete`), styled danger, opens `confirmDialog({ title: "Delete token", body: <token name>, confirmLabel: "Delete" })`.

- [ ] **Step 1: Failing tests.** `ActorRow.test.ts`: clicking the name calls `onOpen(id)`; right-click and the "…" button both call `onMenu` with the same items; a long press after a drag started opens nothing (`canOpen` false). `TokenInspectorSection.test.ts`: renders the token controls for a selected token; no Delete for a player; for a GM, Delete opens a confirm dialog and only confirming sends the delete. `ConditionTogglePalette.test.ts`: each toggle shows its condition's name as text beside its icon. `ActorsPanel.test.ts`: no token controls in the panel any more; the Default item sets `defaultActor` for an owned actor and is absent for an unowned one.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-actors test` and `pnpm --filter @shadowcat/ui-kit test -- ConditionTogglePalette`. Expected: FAIL.
- [ ] **Step 3: Implement.** Move the controls; keep their `data-testid`s.
- [ ] **Step 4: Run** Step 2, G9 for every touched package, and the three e2e specs updated to open the Inspector first (after `e2e:build`). Expected: PASS.
- [ ] **Step 5: Live check** (G14): GM Actors panel at both sizes, `actors-list.png`; a token selected with the Inspector open, `token-inspector.png`; the row menu open on iPad by long press, `actor-menu.png`.
- [ ] **Step 6: Commit** `feat(actors): turn the actors panel into a list and move token controls into the inspector`.

### Task 27: Owner token controls, switchable per world (Security)

Item 4 follow-up 2 C: players who own a token keep the vision override, movement override, disposition and aura/sound/VFX controls, and the GM turns each of the four on or off per world in World Settings. The server enforces it. Default: all on (today's behaviour). Skills: `shadowcat-codebase:shadowcat-codebase-documents-permissions`, `shadowcat-codebase:shadowcat-codebase-actors-tokens`.

**Files:**
- Modify: `src/server/src/data/engine/scene.rs` (`WorldSettingsEngine`), `src/server/src/data/permission.rs` (a world-aware owner-edit check beside `gm_only_field_touched`), the server call site that applies `gm_only_field_touched` to a non-GM token update and create (find it with the Grep tool; it must also read the world-settings document), `src/types/generated/` (regenerated)
- Test: the existing tests file for `permission.rs` (`src/server/src/data/permission/tests` or the file the module declares) and the token ingress tests that cover `gm_only_field_touched`
- Modify (client): `src/modules/game-settings/src/TokenSettings.svelte` (Task 20: four rows), `src/modules/actors/src/TokenInspectorSection.svelte` (Task 26: hide a switched-off control for a non-GM), `src/client/ui-kit/src/locales/en.ts`
- Test (client): `src/modules/game-settings/src/TokenSettings.test.ts`, `src/modules/actors/src/TokenInspectorSection.test.ts`

**Security:** a player could send the update without the UI. The server check is the gate; the hidden control is only display. G15 applies.

**Interfaces:**
- Produces: `pub struct OwnerTokenControls { pub vision: Option<bool>, pub movement: Option<bool>, pub disposition: Option<bool>, pub effects: Option<bool> }` (absent = on), and `WorldSettingsEngine.owner_token_controls: Option<OwnerTokenControls>` (`#[ts(optional = nullable)]`, wire name `ownerTokenControls` by the struct's existing serde rename rule).
- Produces: `pub fn owner_control_refused(doc_type: &str, path: &str, remove: bool, whole: &serde_json::Value, new: &serde_json::Value, controls: &OwnerTokenControls) -> bool` and its Create-arm twin `owner_control_in_body_refused(doc_type: &str, doc_json: &serde_json::Value, controls: &OwnerTokenControls) -> bool`. For `doc_type == "token"`, a switched-off control refuses a write that changes its override field: vision → the token override `vision`; movement → `movement`; disposition → `disposition`; effects → `aura`, `sound` and `vfx`. Read the `TokenOverrides` serde names and the JSON pointer shape `gm_only_field_touched`'s helpers match on, and match the same way (a whole-object replace of the overrides counts when the switched-off field differs). The GM is never refused.
- The refusal uses the same rejection path and error the GM-only fields use today.

- [ ] **Step 1: Failing Rust tests.** `owner_control_refused`: refuses a player's vision override write when `vision: Some(false)`; allows it when `None` or `Some(true)`; refuses an `aura` write when `effects: Some(false)`; a whole-overrides replace that changes `movement` is refused when movement is off; a replace that leaves movement equal is allowed. An ingress test: a player owner's token update touching `disposition` with `disposition: Some(false)` in the world settings is rejected and the stored token is unchanged; the GM's same update succeeds.
- [ ] **Step 2: Run** `cargo test -p shadowcat owner_control` and the ingress test's filter. Expected: FAIL (not compiled or failing).
- [ ] **Step 3: Implement** the type, the two functions and the call-site wiring.
- [ ] **Step 4: Run** Step 2, then `cargo test -p shadowcat permission`. Expected: PASS; `src/types/generated/WorldSettingsEngine.ts` and `OwnerTokenControls.ts` regenerated.
- [ ] **Step 5: Client tests and code.** `TokenSettings.test.ts`: four rows ("Vision", "Movement", "Disposition", "Effects"; the owner's label review may rename them later) write `/engine/ownerTokenControls/<key>`. `TokenInspectorSection.test.ts`: with `vision: false` a player sees no vision control; the GM still does. Run, see FAIL, implement, run, see PASS. G9 for both packages.
- [ ] **Step 6: Commit** `feat(permissions): let the GM switch owner token controls per world` (Rust, generated types and client together).

### Task 28: Tool names on touch, and reasons for disabled controls

Item 17 (a user setting: a small name under each tool icon on touch screens, the default; or press and hold to show the name) and item 18 (tapping a disabled control shows its reason; such controls use `aria-disabled`). Skill: `shadowcat-codebase:shadowcat-codebase-scene-rendering` (scene-tools), `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/modules/scene-tools/src/ToolRail.svelte`, `src/modules/scene-tools/src/index.ts` (registers the setting; the manifest gains `requires: [SETTINGS_SECTION_CONTRACT]`, as `chat-bubbles`' manifest declares it), `src/modules/scene-tools/package.json` (dependency `"@shadowcat/module-settings": "workspace:*"`, named in G1; `registerSetting` is exported only from that package), `pnpm-lock.yaml` (run `pnpm install` after the package.json change), `src/client/ui-kit/src/locales/en.ts`
- Modify: every component that renders a control with `disabled` and a reason (a `title` or a nearby hint explaining why): find them with the Grep tool for `disabled={` under `src/modules` and `src/client/ui-kit/src`, and keep only those that show or have a reason
- Test: `src/modules/scene-tools/src/ToolRail.test.ts`, `ToolRailCompact.test.ts`, and each touched component's test

**Reuse:** `longPressLabel` and `disabledReason` (Task 5); `registerSetting` with `scope: "user"` and `category: "appearance"` (Task 19).

**Interfaces:**
- Consumes: Task 5's actions; Task 19's `registerSetting` fields.
- Produces: user setting `scene-tools.toolLabels` with options `"names"` (default; label "Names") and `"hold"` (label "Hold"); row label "Tool names". On a coarse pointer, `"names"` renders each tool's short name under its icon (font `var(--font-size-caption)`); `"hold"` hides the names and applies `longPressLabel`. On a fine pointer neither applies (the `title` tooltip stays).
- Each disabled-with-reason control renders `use:disabledReason={{ disabled, reason }}` instead of the `disabled` attribute; its click handler still checks the same condition, so nothing runs while disabled.

- [ ] **Step 1: Failing tests.** `ToolRail.test.ts` (coarse pointer stubbed): with the default setting each tool button shows its name text; with `"hold"` no name text, and a 500 ms touch hold shows it. For each converted control, its test asserts `aria-disabled="true"`, no `disabled` attribute, and a tap shows the reason.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-scene-tools test -- ToolRail` and each touched package's tests. Expected: FAIL.
- [ ] **Step 3: Implement.** List every converted control with its reason text in the report. Add the new setting's label to the "Added after this draft" section of `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/setting-labels.md`.
- [ ] **Step 4: Run** Step 2, G9, and `pnpm --filter @shadowcat/shell test -- defaultModuleOrder` (the default module set still resolves its `requires` order). Expected: PASS.
- [ ] **Step 5: Live check** (G14, iPad): `rail-names.png`; the setting at `"hold"` with a hold on one tool, `rail-hold.png`; a disabled control tapped, `disabled-reason.png`.
- [ ] **Step 6: Commit** `feat(scene-tools): name tools on touch screens and explain disabled controls`.

---

## Phase E: Scenes and the stage

### Task 29: Compact scene rows with a context menu; thumbnail loading and error tiles

Item 24 (a compact scene row with no buttons; click views the scene when it is not the viewed one; double-click activates; Activate, View and Configure in the context menu by right-click, long press and "…") and item 29 (icon tile with a spinner while the thumbnail loads; an error tile with a retry on failure). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell` (scene-browser).

**Files:**
- Modify: `src/modules/scene-browser/src/SceneBrowserPanel.svelte`, `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/scene-browser/src/SceneBrowserPanel.test.ts`, `src/client/shell/e2e/scene-browser-tour.spec.ts` and any spec clicking `sceneBrowser.activate`, `.view` or `.configure` buttons (the Grep tool)

**Reuse:** the panel's `activate`, `view` and `configure` helpers (called from the menu instead of buttons); the background picker and Levels entries move into the menu too ("Background…", "Levels…"); `RowMenuButton`, `createContextMenuTrigger`, `ContextMenu`.

**Interfaces:**
- Row: thumbnail tile, scene name, viewed/active badges, `RowMenuButton`. Click on the row: `view(id)` unless it is the viewed scene. Double-click: `activate(id)` (GM only). Menu: Activate (disabled with reason "Already active" via the item's `disabled` when active), View, Configure, Background…, Levels… (opens today's levels editor exactly as the row's Levels button does now; Task 30 later changes this entry to `ctx.scene.requestTool("levels")`).
- Thumbnail states: `loading` (the `ICONS.image` glyph with a small spinner, `aria-busy="true"`), `loaded` (the picture), `error` (the `ICONS.warning` glyph with a "Retry" button that reloads by bumping a cache key), `none` (scene has no background: the icon only).

- [ ] **Step 1: Failing tests.** Click views; double-click activates for a GM and does nothing for a player; the menu lists Activate, View, Configure; an `img` `error` event shows the error tile and "Retry" sets a new `src`; before `load` the tile is `aria-busy="true"`.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-scene-browser test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2, G9 and the updated e2e specs (after `e2e:build`). Expected: PASS.
- [ ] **Step 5: Live check** (G14): Scenes panel with three scenes at both sizes, `scenes.png`; menu open, `scene-menu.png`.
- [ ] **Step 6: Commit** `feat(scenes): use compact scene rows with a context menu and thumbnail states`.

### Task 29a: Turn on a scene tool by id

Items 24 and 8 (c) need another module to turn on a scene tool: the scene browser's "Levels…" entry (Task 30) and the map settings' "Edit grid" button (Task 39). Modules cannot import each other, so the request goes through the `ctx.scene` bridge every module already holds, and scene-tools answers it. This task builds only that path, for today's tools; it waits for no owner answer. Nothing visible changes. Skill: `shadowcat-codebase:shadowcat-codebase-scene-rendering`.

**Files:**
- Modify: `src/client/ui-kit/src/sceneInteraction.ts` (`requestTool`, `onToolRequest`), `src/modules/scene-tools/src/controller.svelte.ts` (`GM_ONLY_TOOLS`, `toolAllowed`, `ToolController#requestTool`), `src/modules/scene-tools/src/ToolRail.svelte` (the tool table reads `toolAllowed`; registers the request handler)
- Test: `src/client/ui-kit/src/sceneInteraction.test.ts`, `src/modules/scene-tools/src/controller.svelte.test.ts`, `src/modules/scene-tools/src/ToolRail.test.ts`
- Docs: `docs/site/modules/scene-tools.md` (turning on a tool by id)

**Public API:** on `SceneInteraction` (the `ctx.scene` bridge): `requestTool(id: string): boolean` and `onToolRequest(handler: (id: string) => boolean): () => void`. They are bridge members, not `SceneToolHost` members: the engine knows tool objects, and only scene-tools knows tool ids.

**Interfaces:**
- Consumes: the `scene-tools:options` panel (Task 24).
- Produces: `SceneInteractionBridge#onToolRequest(handler)` stores one handler; a later call replaces it; the returned remove clears the handler only if it is still the current one (the same rule `attach` follows). `requestTool(id)` returns the handler's result, or `false` when no handler is set. Neither touches the attached host, so both work before the Stage mounts.
- Produces in `controller.svelte.ts`: `export const GM_ONLY_TOOLS: ReadonlySet<ToolId>` holding `place`, `draw`, `template`, `wall`, `region` and `light` (the rows marked `gmOnly: true` in `ToolRail.svelte`'s tool table today), and `export function toolAllowed(id: ToolId, role: WorldRole): boolean` (`true` for `"gm"`; otherwise `!GM_ONLY_TOOLS.has(id)`). The doc comment above the rail's tool table that explains each tool's gate (including why `place` must stay GM only) moves onto `GM_ONLY_TOOLS`. The rail's table drops its `gmOnly` field, and `visibleTools` becomes `tools.filter((tool) => toolAllowed(tool.id, ctx.role))`. This set is the one definition of GM-only tools: a later GM-only tool is added to it and nowhere else.
- Produces: `ToolController#requestTool(id: string): boolean`: returns `false` when `id` is not a key of the controller's tool table, or when `toolAllowed(id, this.ctx.role)` is `false`; otherwise makes that tool active the way `toggle` does (the outgoing tool's `onDeactivate`, `activeContributedId` and `editingEntity` cleared, `ctx.scene.setActiveTool`), except that a request for the already active tool leaves it active; returns `true`.
- Produces: the component that builds the `ToolController` (today `ToolRail.svelte`, which constructs it with `new ToolController({ … })`; follow it if Task 24 moved it) registers, in an `$effect` whose cleanup is the returned remove function, `ctx.scene.onToolRequest((id) => { const ok = controller.requestTool(id); if (ok) ctx.panels.open("scene-tools:options"); return ok; })`, so the requested tool's options show.

- [ ] **Step 1: Failing tests.** `sceneInteraction.test.ts`: `requestTool("x")` with no handler returns `false`; with a handler returning `true` it returns `true` and the handler saw `"x"`; a stale remove from a replaced handler leaves the new one in place; a request works with no host attached. `controller.svelte.test.ts`: `toolAllowed` is `true` for every `ToolId` with role `"gm"`, and for a player `false` for exactly the ids in `GM_ONLY_TOOLS`; for a GM, `controller.requestTool("wall")` returns `true` and makes `wall` active, and a second request leaves it active; for a player, `requestTool(id)` returns `false` and leaves the active tool unchanged for every id in `GM_ONLY_TOOLS` (loop over the set), and `requestTool("measure")` returns `true`; `requestTool("nope")` returns `false`. `ToolRail.test.ts`: with the rail mounted for a GM, `ctx.scene.requestTool("wall")` returns `true`, the wall button shows as active the way the rail marks the active tool today, and `ctx.panels.open` was called with `"scene-tools:options"`; after unmount, `ctx.scene.requestTool("wall")` returns `false`; the existing per-role button tests stay green unchanged.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test -- sceneInteraction` and `pnpm --filter @shadowcat/module-scene-tools test -- controller ToolRail`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2 and G9 (`@shadowcat/ui-kit`, `@shadowcat/module-scene-tools`). Expected: PASS. Describe `requestTool` and `onToolRequest` in `docs/site/modules/scene-tools.md`, with a one-line example of a module turning on a tool.
- [ ] **Step 5: Commit** `feat(scene-tools): let any module turn on a scene tool by id`.

### Task 30: Levels becomes a rail tool; editor cut-off and the blue square

Item 24 (Levels is its own tool on the left rail, its options in the Options panel from Task 24; the level editor is cut off at the panel's right edge; a small dark-blue square appears at the map's top left after adding a level — find out what it is). **Waits for the owner's answer to Question 17** (the editor's move from the scene-browser module to scene-tools is a file-layout change). If the owner says no, this task stops and the dispatcher brings the plan back for revision. Skills: `shadowcat-codebase:shadowcat-codebase-scene-rendering`.

**Files:**
- Modify: `src/modules/scene-tools/src/controller.svelte.ts` (`ToolId` gains `"levels"`; `"levels"` joins `GM_ONLY_TOOLS`), `src/modules/scene-tools/src/ToolRail.svelte` (the Levels button), `src/modules/scene-tools/src/ToolOptionsPanel.svelte` (Task 24), `src/modules/scene-browser/src/SceneBrowserPanel.svelte`, `src/client/ui-kit/src/icons.ts` (Phosphor `stack`), `src/client/ui-kit/src/locales/en.ts`
- Move: `src/modules/scene-browser/src/LevelsEditor.svelte` and its test to `src/modules/scene-tools/src/LevelsEditor.svelte` (`git mv`)
- Test: `src/modules/scene-tools/src/controller.svelte.test.ts`, `src/modules/scene-tools/src/ToolRail.test.ts`, `src/modules/scene-tools/src/ToolOptionsPanel.test.ts`, the moved `LevelsEditor.test.ts`, `src/modules/scene-browser/src/SceneBrowserPanel.test.ts`, `src/client/shell/e2e/levels.spec.ts`

**Public API:** none new. `ToolId` (internal to scene-tools) gains `"levels"`.

**Interfaces:**
- Consumes: `SceneInteraction.requestTool`, `ToolController#requestTool`, `GM_ONLY_TOOLS` and `toolAllowed` (Task 29a); the Options panel (Task 24).
- `LevelsEditor` moves from `scene-browser` to `scene-tools` (modules cannot import each other, and the tool now owns it); the scene browser's "Levels…" menu entry calls `ctx.scene.requestTool("levels")`. The editor edits the viewed scene (`ctx.viewedSceneId`).
- The levels tool is GM only (it joins `GM_ONLY_TOOLS`, so the rail and `requestTool` both gate it) and has no canvas gesture. Its rail button uses `ICONS.levels` (Phosphor `stack`).
- The editor fits its container: no fixed widths; inputs shrink (`min-width: 0`) and rows wrap below 320px.

- [ ] **Step 1: Investigate the blue square.** Run the GM flow live (G14 probe: add a level in a scene with a background, screenshot the stage's top-left 200x200 at both sizes, `blue-square.png`). Identify the element or Pixi node that draws it (DOM: `document.elementFromPoint`; canvas: toggle the render layers one by one through the engine's existing debug-free layer visibility, or read `LevelsEditor` and the level-add code path). Record the cause in the report as Measured or Read. If it is a bug, it is in this task's scope only if the fix is in the levels code; otherwise add it to `docs/OPEN_BUGS.md` with the evidence and stop that sub-part.
- [ ] **Step 2: Failing tests.** `controller.svelte.test.ts`: for a GM, `controller.requestTool("levels")` returns `true` and makes `levels` active; for a player it returns `false` and the active tool is unchanged (the existing loop over `GM_ONLY_TOOLS` now covers `levels` too). `ToolRail.test.ts`: with the rail mounted for a GM, `ctx.scene.requestTool("levels")` returns `true`, the levels tool is active and `ctx.panels.open` was called with `"scene-tools:options"`; a player's rail has no Levels button. `SceneBrowserPanel.test.ts`: the "Levels…" menu entry calls `requestTool("levels")`. `ToolOptionsPanel.test.ts`: with `active = "levels"` the levels editor renders for the viewed scene. `LevelsEditor.test.ts` (moved): at a 280px container width no element's right edge passes the container's (jsdom: assert the root has no fixed `width` style and inputs carry the shrink class). `levels.spec.ts`: the Levels tool button exists for a GM and not for a player.
- [ ] **Step 3: Run** `pnpm --filter @shadowcat/module-scene-tools test` and `pnpm --filter @shadowcat/module-scene-browser test`. Expected: FAIL.
- [ ] **Step 4: Implement**; fix the blue square if Step 1 put it in scope, with a test that pins the fix.
- [ ] **Step 5: Run** Step 3, G9 (`@shadowcat/ui-kit`, `@shadowcat/module-scene-tools`, `@shadowcat/module-scene-browser`) and the e2e spec (after `e2e:build`). Expected: PASS.
- [ ] **Step 6: Live check** (G14): Levels tool active with the Options panel at 320px wide, both sizes, `levels.png`. Expected: nothing cut off.
- [ ] **Step 7: Commit** `feat(scene-tools): make levels a rail tool and fit its editor`.

### Task 31: Fit the visible map, a Fit button and edge arrows

Item 10 (confirmed): on load, fit the visible map to the screen — for a player the part they can see now (not fogged), for the GM the whole map — never past a minimum or maximum zoom; a "Fit" button; edge arrows pointing to off-screen tokens (whose tokens: Question 18, which this task builds as recommended; it does not wait). Skill: `shadowcat-codebase:shadowcat-codebase-scene-rendering`.

**Files:**
- Create: `src/client/render/src/fit.ts`, `src/client/render/src/fit.test.ts`, `src/modules/scene-tools/src/edgeArrows.ts`, `src/modules/scene-tools/src/edgeArrows.test.ts`, `src/modules/scene-tools/src/EdgeArrows.svelte`, `src/modules/scene-tools/src/EdgeArrows.test.ts`, `src/client/ui-kit/src/ownedTokens.ts`, `src/client/ui-kit/src/ownedTokens.test.ts`
- Modify: `src/client/render/src/types.ts` (`SceneToolHost.fitToVisible`), `src/client/render/src/engine.ts` (implements it; fit once per scene load), `src/client/render/src/index.ts`, `src/client/render/src/camera.ts` (a `fit(rect, viewport)` helper if `panTo`/`zoomAt` cannot express it), `src/client/ui-kit/src/sceneInteraction.ts` (the bridge forwards `fitToVisible`), `src/client/ui-kit/src/__fixtures__/fakeSceneHost.ts` (its default), `src/client/ui-kit/src/index.ts` (`ownedTokenIds`), `src/modules/scene-tools/src/ToolRail.svelte` (Fit button; its `ownedTokens` derivation calls `ownedTokenIds`), `src/modules/scene-tools/src/index.ts` (contributes `scene-tools:edge-arrows` to `STAGE_OVERLAY_CONTRACT`, declared in its manifest the way `chat-bubbles` declares its overlay), `src/client/ui-kit/src/locales/en.ts`, `src/client/ui-kit/src/icons.ts` (Phosphor `corners-out` for Fit, `caret-right` for arrows)
- Modify (every other literal `SceneToolHost` in tests; find them with the Grep tool for `animateSamples:` under `src/`): today `fakeMoveHost` in `src/client/shell/src/lib/worldSession.test.ts` and the host literals in `src/client/ui-kit/src/sceneInteraction.test.ts`. Add `fitToVisible: () => {}` to each. The Grep also hits `src/client/render/src/token-animator.test.ts`, where the text is a test title, not a host: leave it.
- Test: `src/client/render/src/engine.test.ts`, `src/client/ui-kit/src/sceneInteraction.test.ts`, `src/modules/scene-tools/src/ToolRail.test.ts` (it builds its host with `fakeSceneHost`, so it needs no host edit), `src/client/shell/src/lib/defaultModuleOrder.test.ts` (the stage-overlay contribution count, if it asserts one), `src/client/shell/e2e/stage.spec.ts`
- Docs: `docs/site/` page that documents `SceneToolHost` or the `ctx.scene` bridge (the Grep tool for `SceneToolHost` under `docs/site`)

**Public API:** `SceneToolHost.fitToVisible(): void` (a mod that implements `SceneToolHost` in its own tests must add it); `fitTransform` and the `FIT_*` constants from `@shadowcat/render`; `ownedTokenIds` from `@shadowcat/ui-kit`. `edgeArrows` and `EdgeArrow` stay inside scene-tools (not exported from its `index.ts`).

**Reuse:** `ctx.stageView` for the camera: `Stage` mirrors every applied camera transform into it (`onTransformApplied`), and its `transform` is reactive. `resolveTokenBox(token, ctx.documents, ctx.footprints)` (from `@shadowcat/core`; the token's centre `x`/`y` and its `w`/`h` in scene units) and the `createSubscriber` document subscription, both as `BubbleOverlay` in chat-bubbles uses them. `ctx.scene.panToToken` for a tapped arrow.

**Interfaces:**
- Produces: `export const FIT_MIN_SCALE = 0.25`, `export const FIT_MAX_SCALE = 2.0`, `export const FIT_MARGIN_PX = 24`, and `fitTransform(rect: { x: number; y: number; w: number; h: number }, viewport: { w: number; h: number }): { scale: number; x: number; y: number }`: the scale that fits `rect` inside the viewport minus `FIT_MARGIN_PX` on each side, clamped to `[FIT_MIN_SCALE, FIT_MAX_SCALE]`, with `rect` centred.
- Produces: `RenderEngine.fitToVisible(): void`. The rect is: for a GM, the scene's bounds (background plus padding as `bounds` defines); for a player, the bounding box of the currently revealed (unfogged) cells in the engine's visibility input, or the player's tokens' boxes when nothing is revealed yet, or the scene bounds when neither exists. It runs once after the first frame that has both the scene and (for a player) a visibility input, per scene the client views; never again on the same scene unless called.
- Produces on `SceneToolHost` (render types; `RenderEngine` implements it; tools reach it through `ctx.scene`): `fitToVisible(): void`, the `RenderEngine.fitToVisible()` above. `SceneInteractionBridge#fitToVisible` forwards to the attached host and is a no-op when detached. `fakeSceneHost` default: `fitToVisible: () => {}`.
- Produces: `ownedTokenIds(documents: ReadableDocuments, selfId: string, sceneId: string | null): string[]` in `ownedTokens.ts`: the ids of the scene's tokens this user effectively owns, the same test `ToolRail.svelte`'s `ownedTokens` derivation applies today (`tok.parent_id === sceneId && ownerFloorApplies(tok, selfId, documents)`); `[]` when `sceneId` is `null`. The rail's `ownedTokens` derivation becomes `ownedTokenIds(ctx.documents, ctx.selfId, ctx.viewedSceneId)` mapped back to documents with `ctx.documents.get(id)`, dropping any `undefined`, because pan-to-owned averages the documents' `engine.x`/`engine.y`. One definition of "my tokens" serves the rail and the arrows.
- Produces in `edgeArrows.ts`: `interface EdgeArrow { id: string; angle: number; x: number; y: number }` and `edgeArrows(boxes: readonly { id: string; x: number; y: number; w: number; h: number }[], transform: CameraTransform, viewport: { w: number; h: number }): EdgeArrow[]`. Each box is a token's centre and size in scene units. Its screen box uses the camera mapping `screen = scene * scale + offset` (`StageView.sceneToScreen`); one entry for each box whose screen box lies wholly outside `[0, viewport.w] x [0, viewport.h]`. `angle` is the direction in radians from the viewport centre to the screen box's centre (0 = right, clockwise positive, screen axes with y down); `x`/`y` is where that line meets the viewport edge, moved 22px inward. A partly visible box gets no entry.
- Fit button on the rail (label "Fit", `ICONS.fit`) calls `ctx.scene.fitToVisible()`.
- `EdgeArrows.svelte` (a `STAGE_OVERLAY_CONTRACT` contribution, `scene-tools:edge-arrows`): a root with `position: absolute; inset: 0; pointer-events: none` whose size is the viewport (`bind:clientWidth` and `bind:clientHeight`, as `TourOverlay` measures its card; the overlay layer shares the canvas origin, as `StageView` documents). The tracked ids are, for a player, `ownedTokenIds(ctx.documents, ctx.selfId, ctx.viewedSceneId)`; for a GM, the ids in `ctx.tokenSelection.ids` (Question 18). One `$derived` reads the document subscription, `ctx.stageView.transform`, the tracked ids and the root size, builds each tracked token's box with `resolveTokenBox` (skipping an id with no document), and calls `edgeArrows`. It draws one arrow per entry at (`x`, `y`), rotated by `angle`, each with `pointer-events: auto` and a 44px tap area; tapping one calls `ctx.scene.panToToken(id)`. An arrow follows the token document's stored position, so during a move animation it points where the token is going (the same rule `BubbleOverlay` states).

- [ ] **Step 1: Failing tests.** `fit.test.ts`: a 1000x500 rect in a 1048x548 viewport gives `scale 1`; a 10000x10000 rect in 1280x800 clamps to `0.25`; a 10x10 rect clamps to `2.0`; centring puts the rect's centre at the viewport centre. `engine.test.ts`: a GM's first frame calls the camera with the scene-bounds fit; a player's uses the revealed cells' box; a second frame does not refit; calling `fitToVisible()` refits. `sceneInteraction.test.ts`: detached, `fitToVisible` does not throw; attached, it calls the host's `fitToVisible` once. `ownedTokens.test.ts`: a token the user owns directly and one owned through its linked actor are listed; a token in another scene and an unowned one are not; `null` scene gives `[]`. `edgeArrows.test.ts` (identity transform `{ x: 0, y: 0, scale: 1 }`, viewport 800x600): a 50x50 box centred at (400, 300) gives `[]`; one centred at (1000, 300) gives one entry with `angle` 0, `x` 778, `y` 300; one centred at (400, 1000) gives `angle` π/2; a box that straddles the right edge gives `[]`; with `{ x: -600, y: 0, scale: 1 }` the box at (400, 300) is off the left edge (`angle` π). `EdgeArrows.test.ts` (`setAppContextForTest` with a `StageView` and a `fakeSceneHost`; jsdom reports a 0x0 root, so every tracked token is off-screen and this test pins which ids are tracked; `edgeArrows.test.ts` pins the geometry): a player with one owned token in the viewed scene sees one arrow; tapping it calls `panToToken` with that id; a token the player does not own gets no arrow; a GM with no selection sees no arrow; a GM with one selected token sees one. `ToolRail.test.ts`: the Fit button calls `fitToVisible` once; the existing pan-to-owned test stays green.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/render test -- fit engine`, `pnpm --filter @shadowcat/ui-kit test -- sceneInteraction ownedTokens` and `pnpm --filter @shadowcat/module-scene-tools test -- edgeArrows EdgeArrows ToolRail`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2, G9 for `@shadowcat/render`, `@shadowcat/ui-kit`, `@shadowcat/module-scene-tools` and `@shadowcat/shell` (its `worldSession.test.ts` host stub and `defaultModuleOrder` test), and a new `stage.spec.ts` test "the map fits the screen on load" (the camera scale after load is within the clamp and the scene centre is within 32px of the stage centre for a GM). Expected: PASS.
- [ ] **Step 5: Live check** (G14): GM and player at both sizes on the seeded scene, `fit-gm.png`, `fit-player.png`; player with the camera panned away from their token, `edge-arrow.png`. Expected: the arrow sits at the screen edge on the side of the token, and tapping it brings the token into view.
- [ ] **Step 6: Commit** `feat(stage): fit the visible map on load, add a Fit button and edge arrows`.

### Task 32: The "mine" ring, a default token image, implied selection, a thicker ping

Item 19: a coloured "mine" ring is an option per token, on by default; for a player with nothing selected, act as if their token is selected when they have exactly one token in the scene, or when their default actor (Task 26) has a token in the scene; a thicker ping with a dark outline; tokens with no picture show a Phosphor default image, the same one a hidden-identity token shows (a different look would tell players the token is hidden). Skills: `shadowcat-codebase:shadowcat-codebase-scene-rendering`, `shadowcat-codebase:shadowcat-codebase-actors-tokens`.

**Files:**
- Create: `src/client/render/src/default-token-art.ts`, `src/client/render/src/default-token-art.test.ts`, `src/client/ui-kit/src/defaultTokenArt.test.ts`
- Modify: `src/client/render/src/index.ts` (exports `DEFAULT_TOKEN_ART_SVG`), `src/client/render/src/token-view.ts` (`GENERIC_HIDDEN_TOKEN_VISUAL` draws the default image; the mine ring), `src/client/render/src/pixi-backend.ts` (ring and ping drawing), `src/client/render/src/ping-view.ts`, `src/server/src/data/engine/token.rs` (`TokenEngine.show_owner_ring: Option<bool>`, absent = on), `src/types/generated/`, `src/modules/actors/src/TokenInspectorSection.svelte` (a "Mine ring" toggle; its speak-as control defaults to the implied token), `src/modules/scene-tools/src/InspectorPanel.svelte` (shows the implied token when nothing is selected), `src/client/ui-kit/src/index.ts`, `src/client/ui-kit/src/locales/en.ts`
- Create: `src/client/ui-kit/src/effectiveToken.ts`, `src/client/ui-kit/src/effectiveToken.test.ts`
- Test: `src/client/render/src/token-view.test.ts`, `ping-view.test.ts`, `pixi-backend.test.ts`, `src/client/ui-kit/src/effectiveToken.test.ts`, `src/modules/actors/src/TokenInspectorSection.test.ts`, `src/modules/scene-tools/src/InspectorPanel.test.ts`, the server token engine tests

**Reuse:** `GENERIC_HIDDEN_TOKEN_VISUAL` stays the single fallback for both cases; only what it draws changes. The render package cannot import a Phosphor SVG the way the ui-kit's `icons.ts` does: it has no `@phosphor-icons/core` dependency and its tsconfig loads no Vite types, so a `?raw` import would fail `tsc --noEmit`. So it holds the icon as a string constant, and the ui-kit (which has both) pins that constant to the installed Phosphor file in a test. Add no dependency and change no tsconfig.

**Public API:** `TokenEngine.show_owner_ring?` (wire `showOwnerRing`); `effectiveTokenId` and `effectiveTokenFor` from `@shadowcat/ui-kit` (the selected token, or the implied one). `TokenSelection` itself does not change: it is a bare id set built with no inputs, so the implied selection is a pure function over the inputs instead.

**Interfaces:**
- Produces: `export const DEFAULT_TOKEN_ART_SVG: string` in `default-token-art.ts`: the exact text of Phosphor's regular-weight `user` icon, copied from `src/client/ui-kit/node_modules/@phosphor-icons/core/assets/regular/user.svg` (one line starting `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor">`). The doc comment above it says it is the Phosphor Icons `user` icon, regular weight, under the MIT licence, and that a ui-kit test keeps it equal to the package file; it names no year (`pnpm lint:comments` bans dates in comments). It is drawn filled with `var(--text-muted)`'s resolved colour at draw time through the theme colours the engine already receives) and `defaultTokenTextureKey = "sc-default-token"`. The hidden-identity and no-picture paths both draw it centred on the disc at 60% of the token's box; the grey disc and ring stay behind it.
- Mine ring: drawn for a token the viewer owns (non-GM) when `showOwnerRing !== false`, 3px in the viewer's user colour, outside the faction border; the GM sees no mine ring (they own everything).
- Ping: ring width 4px (from today's value in `pixi-backend.ts`) with a 2px dark outline (`0x000000` at alpha 0.6, a stated value under G4) drawn under it.
- Consumes: `AppContext.defaultActor` (Task 26), `ownedTokenIds` (Task 31).
- Produces in `effectiveToken.ts`: `interface EffectiveTokenInput { selected: ReadonlySet<string>; role: WorldRole; selfId: string; viewedSceneId: string | null; defaultActorId: string | null; documents: ReadableDocuments }`, `effectiveTokenId(input: EffectiveTokenInput): string | null`, and `effectiveTokenFor(ctx: AppContext): string | null`, which builds the input from `ctx.tokenSelection.ids`, `ctx.role`, `ctx.selfId`, `ctx.viewedSceneId`, `ctx.defaultActor.get()` (Task 26) and `ctx.documents`. Rule: the single selected id when exactly one is selected; when two or more are selected, `null`; with nothing selected, for a GM `null`; for a player, the default actor's token in the viewed scene when exactly one of the ids in `ownedTokenIds(documents, selfId, viewedSceneId)` (Task 31) is a token whose `engine.actor_id` equals `defaultActorId` (a linked token; an instanced token embeds its actor and has no `actor_id`); else the only id in `ownedTokenIds(...)` when it has exactly one; else `null`.
- Consumers read `effectiveTokenFor(ctx)` inside the `documents.subscribe`-driven read each already uses (so a document change recomputes it): the inspector (`InspectorPanel.svelte` shows the implied token's sections when nothing is selected), speak-as (`TokenInspectorSection.svelte` defaults to the implied token) and the emote over the sender's token (Task 43). Pan-to-owned is not a consumer: it pans to all owned tokens and does not read the selection.

- [ ] **Step 1: Failing tests.** `default-token-art.test.ts`: `DEFAULT_TOKEN_ART_SVG` starts with `<svg` and carries `viewBox="0 0 256 256"`. `defaultTokenArt.test.ts` (ui-kit): `import user from "@phosphor-icons/core/assets/regular/user.svg?raw"`, then `expect(DEFAULT_TOKEN_ART_SVG).toBe(user)` with the constant imported from `@shadowcat/render`. `token-view.test.ts`: a no-picture token and a hidden-identity token produce identical visual specs (deep equal), both including the default art key. Ring: an owned token with `showOwnerRing` absent has a ring spec; with `false` none; for a GM viewer none. `ping-view.test.ts`/`pixi-backend.test.ts`: the ping stroke widths are 4 and an outline of 6 under it. `effectiveTokenId` test (`effectiveToken.test.ts`, synthetic documents), one case per Review Focus 2 row: no token → `null`; one owned token → its id; two owned and no default → `null`; two owned with the default actor's token in the scene → that id; default actor's token in another scene and two owned here → `null`; GM with nothing selected → `null`; one selected id (GM or player) → that id; two selected → `null`. `InspectorPanel.test.ts`: a player with one owned token and nothing selected sees that token's sections. Rust: a token body with `show_owner_ring: false` round-trips.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/render test`, `pnpm --filter @shadowcat/ui-kit test -- defaultTokenArt effectiveToken`, `pnpm --filter @shadowcat/module-scene-tools test -- InspectorPanel`, `pnpm --filter @shadowcat/module-actors test -- TokenInspectorSection`, `cargo test -p shadowcat token`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2, G9 for every touched package, `e2e/pan-to-owned.spec.ts` (after `e2e:build`). Expected: PASS.
- [ ] **Step 5: Live check** (G14): player view with one owned token and one picture-less token, both sizes, `tokens.png`; a ping, `ping.png`.
- [ ] **Step 6: Commit** `feat(tokens): add the mine ring, a default token image, implied selection and a bolder ping`.

### Task 33: Wall colour, "Walls visible" per map, and what players are sent (Security)

Item 28: a distinct wall colour (not danger red); a per-map setting "Walls visible", default off. Off: players never see wall lines, and the GM sees them only while the wall tool is active. On: walls are drawn for everyone. The server stops sending wall geometry to players when off, if the player client needs none. Skills: `shadowcat-codebase:shadowcat-codebase-scene-rendering`, `shadowcat-codebase:shadowcat-codebase-documents-permissions`.

**Files:**
- Modify: `src/client/render/src/wall-view.ts` (`WALL_COLOR`, an edge stroke, visibility), `src/client/render/src/engine.ts` (wall layer visibility input), `src/server/src/data/engine/scene.rs` (`SceneEngine.walls_visible: Option<bool>`), `src/types/generated/`, `src/modules/game-settings/src/SceneSettings.svelte` (Task 21: the row), `src/modules/scene-tools/src/controller.svelte.ts` (tells the engine when the wall tool is active), `src/client/ui-kit/src/locales/en.ts`
- Modify only if Step 1 finds no player-side use: the server egress path that filters documents per recipient (find it with the Grep tool for where `gm_only` visibility is applied to outgoing documents and resync snapshots)
- Test: `src/client/render/src/wall-view.test.ts`, `engine.test.ts`, the server egress tests for that path, `src/client/shell/e2e/stage.spec.ts`

**Security:** what a player's client receives. G15 applies.

**Interfaces:**
- `WALL_COLOR = 0xe0a23b` (the theme's warning amber value, stated here under G4) with a 1px `0x16161f` edge stroke under it (slate-950); proximity walls keep their dash.
- `SceneEngine.walls_visible: Option<bool>` (`#[ts(optional = nullable)]`; wire `wallsVisible`; absent = off).
- Client: the wall layer is visible when `wallsVisible === true`, or when the viewer is a GM and `controller.active === "wall"`.
- Server (if Step 1 finds none): when the wall document's parent scene has `walls_visible` not `true`, a non-GM recipient is sent no `wall` documents in live broadcasts, in the initial snapshot, or in a resync; turning it on sends them (as an Upsert/Create per wall, the way a visibility change already re-sends other documents; follow the existing pattern and name it); turning it off sends their removal to non-GMs. Vision, lighting, movement and audibility on the server read walls directly and do not change.

- [ ] **Step 1: Check what the player client needs walls for.** Read each client consumer of wall documents: `wall-view.ts`, `scene-scope.ts`, `reconciler.ts`, `engine.ts`, `light-view.ts`, `template-view.ts`, `drawing-view.ts`, `vfx-view.ts`, `dirty-backend.ts` in `src/client/render/src`; `scene-docs.ts` in core; `hit-test.ts`, `controller.svelte.ts` and `ToolRail.svelte` in scene-tools; `Stage.svelte`. For each, record: does a non-GM code path read wall documents, and for what (door clicks, route preview, template clipping, light clipping, sound)? Label each Read. If any non-GM use exists, the server change is out: keep sending walls, hide the lines only, and put the uses in the report (Question 13). Otherwise do the server change.
- [ ] **Step 2: Failing tests.** `wall-view.test.ts`: the stroke colour is `0xe0a23b` with an edge stroke; hidden when `wallsVisible` is absent for a player; shown for a GM only while the wall tool is active; shown for all when true. Server (if in scope): a player connected to a scene with `walls_visible` absent receives no wall document in the snapshot or after a GM creates a wall, and the GM does; after the GM sets `walls_visible: true` the player receives the walls; after setting it back, the player receives their removal; a player's vision result is unchanged across the three states.
- [ ] **Step 3: Run** `pnpm --filter @shadowcat/render test -- wall-view engine` and `cargo test -p shadowcat <the egress test filter>`. Expected: FAIL.
- [ ] **Step 4: Implement**, plus the "Walls" row in the Scene category of World Settings (and the scene's own settings if per-scene overrides render there; name where).
- [ ] **Step 5: Run** Step 3, G9, `cargo test -p shadowcat` for the scene and permission filters, and `e2e/stage.spec.ts` (after `e2e:build`). Expected: PASS.
- [ ] **Step 6: Live check** (G14): GM select tool, GM wall tool, and player, each at both sizes, `walls-gm-select.png`, `walls-gm-tool.png`, `walls-player.png`. Expected: lines only in the second.
- [ ] **Step 7: Commit** `feat(walls): add a distinct wall colour and a per-map walls visible setting`.

### Task 34: Hold the map until it has loaded, with a spinner and an error path

Item 30 A: a subtle spinner on the stage while loading, and nothing of the map (no grid, walls, regions, tokens) until the background and the token pictures have loaded; then reveal it at once as the spinner fades. The plan settles the error path: a failed or slow load never keeps the stage hidden. Skill: `shadowcat-codebase:shadowcat-codebase-scene-rendering`.

**Files:**
- Modify: `src/client/render/src/engine.ts`, `src/client/render/src/texture-cache.ts` (a per-load settled signal if none exists), `src/client/render/src/pixi-backend.ts` (the scene container's visibility), `src/modules/stage/src/Stage.svelte` (spinner overlay), `src/client/ui-kit/src/locales/en.ts`
- Test: `src/client/render/src/engine.test.ts`, `texture-cache.test.ts`, `src/modules/stage/src/Stage.test.ts`, `src/client/shell/e2e/stage.spec.ts`

**Interfaces:**
- Produces: `export const STAGE_REVEAL_TIMEOUT_MS = 8000` and `RenderEngine.onReveal(cb: (outcome: "loaded" | "failed" | "timeout") => void): () => void`. On each scene load the engine hides the scene content container and waits until the background texture and every token texture visible in the first frame have settled (loaded or failed). It then shows the container: `"loaded"` when all loaded, `"failed"` when any failed (failed parts draw their fallback: no background, the default token art), `"timeout"` when 8000 ms pass first (whatever loaded is shown; the rest appears as it arrives). A scene with no background and no tokens reveals at once.
- `Stage.svelte`: a centred 24px spinner (`role="status"`, `aria-label` "Loading map") while hidden, fading out over `var(--motion-out)` on reveal. On `"failed"` or `"timeout"` a warning notice: "Some map images did not load." through the existing notification host.

- [ ] **Step 1: Failing tests** (one per Review Focus 3 case). `engine.test.ts` with the mock backend: content hidden after `setScene`; background and two token loads resolve → content shown, outcome `"loaded"`; background rejects → shown, `"failed"`; one load never resolves → shown at `vi.advanceTimersByTime(8000)`, `"timeout"`; empty scene → shown at once. `Stage.test.ts`: spinner present until `onReveal` fires; `"failed"` shows the notice.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/render test -- engine texture-cache` and `pnpm --filter @shadowcat/module-stage test -- Stage`. Expected: FAIL.
- [ ] **Step 3: Implement.** Keep the redraw-on-texture-load behaviour that `setContentChangedListener` provides.
- [ ] **Step 4: Run** Step 2, G9, and the full `e2e/stage.spec.ts` plus `e2e/levels.spec.ts` (after `e2e:build`), since they wait on drawn stage content. Expected: PASS.
- [ ] **Step 5: Live check** (G14): a probe that slows the background request by 2 s with `page.route`: screenshot at 0.5 s (`loading.png`: spinner, no grid or tokens) and after load (`loaded.png`); a probe that fails the background request (`failed.png`: tokens and grid shown, warning notice).
- [ ] **Step 6: Commit** `feat(stage): reveal the map once its pictures load, with a spinner and a fallback`.

### Task 35: "Game paused" banner and tint on the stage

Item 20 A: a banner across the top of the stage ("Game paused by the GM", with the GM's note) and a faint tint over the map. Pictures: `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/owner-pictures/item-20/` (the note is cut off in the top bar at 768 wide today). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/modules/topbar/src/SessionPauseBanner.svelte` (reads the same `/engine/session` state; read it first and extend it if it is the existing banner, rather than adding a second), `src/modules/topbar/src/index.ts` (contributes the banner to `STAGE_OVERLAY_CONTRACT` if it does not already render over the stage), `src/modules/topbar/src/TopBar.svelte` (the pause note leaves the top bar), `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/topbar/src/SessionPause.test.ts`, `src/client/shell/e2e/session-pause.spec.ts`

**Interfaces:**
- Banner: full stage width at the top, `role="status"`, text "Game paused by the GM" then the note on its own line, wrapping (never cut off); background `var(--surface-overlay)`, text `var(--text-primary)`. Tint: a layer over the whole stage filled with `var(--scrim)`, with `pointer-events: none`, so a GM can still work.
- Shown to everyone while `session.paused`; the GM sees it too.

- [ ] **Step 1: Failing tests.** `SessionPause.test.ts`: paused with note "Back in five minutes" renders both lines in a `role="status"` region over the stage; not paused renders nothing; the top bar no longer renders the note. `session-pause.spec.ts`: at 768x1024 the full note is visible (its box's right edge inside the viewport).
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-topbar test -- SessionPause`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2, G9, and the e2e spec (after `e2e:build`). Expected: PASS.
- [ ] **Step 5: Live check** (G14): the probe from `runs/owner-pictures/item-20/pause.spec.ts` adapted, player at both sizes and at 768x1024, `paused.png`.
- [ ] **Step 6: Commit** `feat(stage): show a paused banner and tint over the stage`.

### Task 36: An app-styled "See as" menu, names sorted

Item 44 A: the GM's "See as" list uses the app's own menu style, players sorted alphabetically. Skill: `shadowcat-codebase:shadowcat-codebase-scene-rendering` (stage).

**Files:**
- Modify: `src/modules/stage/src/Stage.svelte` (the GM view `<select>`)
- Test: `src/modules/stage/src/Stage.test.ts`

**Reuse:** `Select` (Task 3). The option list stays the one built today (GM view first, then `as:<userId>` per owner); only its order and widget change. With more than 12 entries `Select` falls back to the native list by design.

- [ ] **Step 1: Failing test.** Three player members "Mock Cleo", "Mock Abe", "Mock Bea": the listbox options after the GM entry read "See as Mock Abe", "See as Mock Bea", "See as Mock Cleo"; picking one calls `setViewAsUser` with that user's id. Sort with `localeCompare` under the active locale, by display name, ties by id.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-stage test -- Stage`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2 and G9. Expected: PASS.
- [ ] **Step 5: Live check** (G14): GM with the menu open at both sizes, `see-as.png`.
- [ ] **Step 6: Commit** `feat(stage): use the app dropdown for the see as list and sort it`.

### Task 37: OWNER CHECKPOINT — grid walkthrough and auto-detect proposal

Item 8. The decisions log says "Grid feature needs a design walkthrough before a plan." This task writes the material for that walkthrough and stops. Tasks 38 and 39 start only after the owner answers it (Question 1).

**Files:**
- Create: `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/grid-proposal.md`
- Read: `C:/Users/emper/.claude/corpora/map-markup/design-evidence.md` (section 1, Grid), `src/server/src/data/engine/scene.rs` (`Grid`, `SceneEngine`), `src/client/render/src/grid.ts`, the background drawing in `src/client/render/src/engine.ts`

**Rules for the measurements:** the owner's maps under `E:/Tabletop/Generic Assets/Maps` are read in place for local measurement only (G13). Nothing from them is copied, committed or sent anywhere, including into the proposal file: name maps by their path only, and quote no pixels.

- [ ] **Step 1: Detection options.** From the harvest's section 1, list each approach it found (the brightness-profile check, the vision-model approach, anything else), with what it detects (cell size, offset), what it needs (a paid AI call or none), and the harvest's evidence. Label each Read.
- [ ] **Step 2: Measure one free option.** Write a probe script under `runs/decisions/task-37/` (Node, reading images with the `sharp` package already in the workspace only if it is; otherwise state that no image decoder is available and skip this step) that applies the brightness-profile check (row and column mean brightness, autocorrelation peak) to 20 maps from the library whose names carry an `NxN` grid count and say "grid", plus the owner's sample `Map Doctor (03_03_2024)/Suburban/140dpi_village_ruins_25x25_fey_grid.webp`. Expected cell size = image width / N (the owner's rule; never the dpi label). Record per map: expected, detected, error in px. Treat Morvold Press maps separately, as the owner warned. Label the results Measured with the command.
- [ ] **Step 3: Write the proposal** in plain words (short sentences): (a) what auto-detect can and cannot do, with Step 2's hit rate, and whether to run it on map create; (b) the design choice: shift and scale the map picture under a fixed grid (recommended: every cell index the server computes for movement, vision and pathfinding stays the same) or shift the grid (every cell computation on server and client must apply the offset); (c) the fields: cell size (exists, `Grid.size`), map offset x and y, map scale, grid opacity (0 to 1, 0 = hidden); (d) grid edit mode keys, proposed: arrow keys move the map 1px (Shift: 10px), `+` and `-` change cell size by 1px (Shift: 5px), `,` and `.` change map scale by 1% (Shift: 5%), Enter keeps, Escape cancels; (e) the touch equivalent: on-screen buttons for the same steps.
- [ ] **Step 4: Stop.** Report the file path with the line "Owner walkthrough needed before Tasks 38 and 39."

### Task 38: Grid and map fields in the map's settings (waits for Task 37's answer)

Item 8 (b) and (3): grid offset and scale as options in the map's settings, and a grid opacity slider (0 = hidden). Written for the recommended answer (shift and scale the picture under a fixed grid). If the owner picks the other option, stop and report: the field list and the server work change. Skills: `shadowcat-codebase:shadowcat-codebase-scene-rendering`.

**Files:**
- Modify: `src/server/src/data/engine/scene.rs` (`Grid.opacity`; the background placement fields), `src/types/generated/`, `src/client/render/src/engine.ts` and `src/client/render/src/pixi-backend.ts` (background placement, grid alpha), `src/modules/game-settings/src/SceneSettings.svelte` (rows), `src/client/ui-kit/src/locales/en.ts`
- Test: the scene engine Rust tests (`validate`), `src/client/render/src/engine.test.ts`, `pixi-backend.test.ts`, `src/modules/game-settings/src/scene-overrides.test.ts`

**Public API:** `Grid.opacity: Option<f32>` (wire `opacity`; absent = today's 0.5 alpha; valid 0.0 to 1.0); `SceneEngine.background_offset: Option<Vec2>` (wire `backgroundOffset`, scene pixels; absent = 0,0) and `SceneEngine.background_scale: Option<f32>` (wire `backgroundScale`; absent = 1.0; valid 0.1 to 10.0), using the existing point type the scene module already has for x/y pairs (name it).

**Interfaces:**
- The background sprite draws at `(offset.x, offset.y)` scaled by `background_scale`; the grid, bounds and every cell index stay where they are. `validate` refuses an opacity outside 0 to 1 and a scale outside 0.1 to 10, with the existing error style.
- The grid layer's alpha is `opacity`; at 0 the grid layer is not drawn at all.
- Map settings rows: cell size (exists), offset X, offset Y, map scale, grid opacity (a range input, step 0.05), each a `SettingsRow` with reset arrow.

- [ ] **Step 1: Failing tests.** Rust: `validate` refuses `opacity: 1.5` and `background_scale: 0.0`; accepts absent and in-range values; JSON round-trip with the three fields. `engine.test.ts`: the background node's position and scale follow the fields; grid alpha follows opacity; opacity 0 draws no grid lines. `scene-overrides.test.ts`: the opacity slider writes `/engine/grid/opacity`.
- [ ] **Step 2: Run** `cargo test -p shadowcat scene` and `pnpm --filter @shadowcat/render test -- engine pixi-backend`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2, `pnpm --filter @shadowcat/module-game-settings test`, G9. Expected: PASS; generated types regenerated.
- [ ] **Step 5: Live check** (G14): a seeded scene with offset 20,10, scale 1.1 and opacity 0.3, both sizes, `grid-fields.png`; opacity 0, `grid-hidden.png`.
- [ ] **Step 6: Commit** `feat(scenes): add map offset, map scale and grid opacity`.

### Task 39: Grid edit mode (waits for Task 37's answer)

Item 8 (c). This task waits only for the owner's answer to Task 37's grid proposal; it does not wait for Question 17, since the way to turn on a tool by id is Task 29a. A button in the map's options enters a grid edit mode where keys move and scale the grid against the map (built from behaviour only: no other product's names in source). Keys, unless the owner's answer in `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/grid-proposal.md` changed them (then use the answered set): arrow keys move the map 1px (Shift: 10px); `+` and `-` change cell size by 1px (Shift: 5px); `,` and `.` change map scale by 1% (Shift: 5%); Enter keeps; Escape cancels. Touch: on-screen buttons for the same steps in the Options panel. Skills: `shadowcat-codebase:shadowcat-codebase-scene-rendering`.

**Files:**
- Modify: `src/modules/scene-tools/src/controller.svelte.ts` (`ToolId` gains `"grid"`; `"grid"` joins `GM_ONLY_TOOLS`; no canvas gesture), `src/modules/scene-tools/src/ToolOptionsPanel.svelte` (the edit controls and a live readout), `src/modules/game-settings/src/SceneSettings.svelte` ("Edit grid" button that calls `ctx.scene.requestTool("grid")`), `src/client/ui-kit/src/locales/en.ts`
- Create: `src/modules/scene-tools/src/gridEdit.ts`, `src/modules/scene-tools/src/gridEdit.test.ts`
- Test: `src/modules/scene-tools/src/ToolOptionsPanel.test.ts`, `src/modules/scene-tools/src/controller.svelte.test.ts`, `src/modules/game-settings/src/scene-settings.test.ts` (create it if Task 21 put the `SceneSettings` tests elsewhere), `src/client/shell/e2e/stage.spec.ts`

**Reuse:** `ctx.scene.requestTool` (Task 29a) for the "Edit grid" button; `KeybindingsController` for the keys (so they show in the keybindings list and can be rebound), `escapeCoordinator` for Escape.

**Interfaces:**
- Consumes: Task 38's fields; `SceneInteraction.requestTool`, `ToolController#requestTool`, `GM_ONLY_TOOLS` and `toolAllowed` (Task 29a).
- Produces: `ToolController#requestTool("grid")` activates the grid tool for a GM and refuses for a player, because `"grid"` is in `GM_ONLY_TOOLS`, the one list the rail and `requestTool` both read.
- Produces: `interface GridDraft { size: number; offsetX: number; offsetY: number; scale: number }` and `applyGridKey(draft: GridDraft, key: GridEditKey, big: boolean): GridDraft` with `type GridEditKey = "left" | "right" | "up" | "down" | "sizeUp" | "sizeDown" | "scaleUp" | "scaleDown"`; `big` (Shift held) selects the larger step. Size clamps to the server's `Grid.size` range; scale to 0.1 to 10.
- While the tool is active the draft draws live (local only); Enter or "Keep" writes one Update with all changed fields; Escape or "Cancel" restores the stored values.

- [ ] **Step 1: Failing tests.** `gridEdit.test.ts`: each key changes the right field by the right step, Shift steps, both clamps. `ToolOptionsPanel.test.ts`: Keep dispatches one Update with the changed fields only; Cancel dispatches none. `controller.svelte.test.ts`: `requestTool("grid")` returns `true` for a GM and `false` for a player. The `SceneSettings` test: clicking "Edit grid" calls `ctx.scene.requestTool("grid")` once.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-scene-tools test -- gridEdit ToolOptionsPanel controller` and `pnpm --filter @shadowcat/module-game-settings test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2, G9, and a `stage.spec.ts` test (enter the mode, press ArrowRight 5 times, Enter: the scene's `backgroundOffset.x` is 5). Expected: PASS.
- [ ] **Step 5: Live check** (G14): edit mode open at both sizes, `grid-edit.png`.
- [ ] **Step 6: Commit** `feat(scene-tools): add a keyboard grid edit mode`.

---

## Phase F: Top bar, onboarding and chat

### Task 40: Top bar with icons, collapse and flyout; one Pause toggle; pause audio as a world setting

Item 13: "Also pause audio" leaves the top bar and becomes a world setting; "Pause game" becomes one toggle button (Pause / Unpause); every top-bar button has an icon; when the bar is too narrow, buttons collapse to icons, then the ones that still do not fit move into a flyout. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/modules/topbar/src/TopBar.svelte`, `src/modules/topbar/src/PauseControls.svelte`, `src/modules/game-settings/src/AudioSettings.svelte` (Task 21: the row), `src/client/ui-kit/src/icons.ts`, `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/topbar/src/TopBar.test.ts`, `TopBar.compact.test.ts`, `SessionPause.test.ts`, `src/modules/game-settings/src/audio-settings.test.ts`, `src/client/shell/e2e/session-pause.spec.ts`, `src/client/shell/e2e/topbar-phone.spec.ts`

**Reuse:** `OverflowBar` (Task 2) for the buttons; the existing `writeSession` in `PauseControls.svelte`.

**Interfaces:**
- Consumes: `OverflowBar` (Task 2).
- Pause audio stays the field `SessionState.pause_audio` (wire `pauseAudio`) inside `/engine/session`, so the server's audio pause path does not change; only the control moves. The World Settings Audio row ("Pause audio"; the owner's label review may rename it later) writes the whole `/engine/session` block, as `PauseControls.svelte`'s `writeSession` does: `{ paused, pauseAudio: on, message? }` built from the current block, or `{ paused: false, pauseAudio: on }` when the world has no session block yet (a path write to `/engine/session/pauseAudio` fails then, because `session` is optional). Its default stays what `SessionState` gives today (absent = off).
- Pause toggle: one button, `aria-pressed` = paused, label "Pause" when running and "Unpause" when paused, icon `ICONS.pause` / `ICONS.play` (Phosphor `pause` and `play`). Pressing it when running opens today's note dialog, then pauses; pressing it when paused unpauses at once.
- Top-bar items for `OverflowBar`: Pause (GM), Invite (GM; `ICONS.userPlus`), Settings (`ICONS.settings`), and any other button the bar has today, each with an icon. The world title and presence stay outside the bar's overflow.

- [ ] **Step 1: Failing tests.** `TopBar.test.ts`: no pause-audio checkbox; one pause button with `aria-pressed="false"` and text "Pause"; after pausing, "Unpause" with `aria-pressed="true"`. `TopBar.compact.test.ts` (stubbed `ResizeObserver` at 300px): icons only; at 120px, a "More" button whose flyout holds the rest. `audio-settings.test.ts`: the row dispatches one Update of `/engine/session` whose value has the new `pauseAudio` and keeps `paused` and `message` as they are; with no session block in the world settings, turning it on dispatches `/engine/session` = `{ paused: false, pauseAudio: true }`.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-topbar test` and `pnpm --filter @shadowcat/module-game-settings test -- audio-settings`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add the new row label to the "Added after this draft" section of `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/setting-labels.md`.
- [ ] **Step 4: Run** Step 2, G9, the two e2e specs (after `e2e:build`; `session-pause.spec.ts` moves its pause-audio steps to World Settings). Expected: PASS.
- [ ] **Step 5: Live check** (G14): GM top bar at 1280, at 834 (iPad), and at 768x1024 with a long world name ("Mock World With A Very Long Name"), `topbar-1280.png`, `topbar-834.png`, `topbar-768.png`; the flyout open at 768, `topbar-flyout.png`. Expected: Review Focus 5 holds.
- [ ] **Step 6: Commit** `feat(topbar): add icons, collapse and a flyout, and a single pause toggle`.

### Task 41: Tour offer first, then the invite card; touch wording in the tour

Item 21 A: the tour offer comes first; the invite card appears after the tour ends or is skipped. Plus the small fix: the tour's stage step says "use the mouse wheel to zoom", wrong on touch. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell` (onboarding, topbar).

**Files:**
- Modify: `src/modules/topbar/src/InvitePrompt.svelte` or the code that decides when it shows (the Grep tool for `InvitePrompt` in `src/modules/topbar/src/TopBar.svelte`), `src/modules/onboarding/src/controller.svelte.ts` (expose whether an offer or tour is pending), `src/client/core/src/contributions.ts` or the tour contract only if the topbar cannot read the onboarding state through an existing seam, `src/client/ui-kit/src/locales/en.ts` (`stage.tour.canvas.body`)
- Test: `src/modules/topbar/src/InvitePrompt.test.ts`, `src/modules/onboarding/src/controller.test.ts`, `src/client/shell/e2e/onboarding.spec.ts`

**Interfaces:**
- The invite card shows only when no tour offer is showing and no tour is running, and at least one tour has been finished or skipped in this session or none is offerable. Modules cannot import each other: read the state through the app context or the tour contract's existing surface; if neither carries it, add `AppContext.tours: { busy(): boolean; subscribe(cb: () => void): () => void }` (Public API) fed by the onboarding module, and list it under **Public API** in the report.
- `stage.tour.canvas.body`: "Drag to pan. Pinch or use the mouse wheel to zoom." (one string for both input types).

- [ ] **Step 1: Failing tests.** `InvitePrompt.test.ts`: with `busy() === true` no card; after `busy` turns false the card shows. `onboarding.spec.ts`: on a fresh GM world the tour offer shows and the invite card does not; after "Skip" the invite card shows.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-topbar test -- InvitePrompt` and `pnpm --filter @shadowcat/module-onboarding test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2, G9 and `onboarding.spec.ts` (after `e2e:build`). Expected: PASS.
- [ ] **Step 5: Live check** (G14, boot with `onboarding: true`): first load at both sizes, `tour-first.png`; after skip, `invite-after.png`.
- [ ] **Step 6: Commit** `feat(onboarding): offer the tour before the invite card and fix the zoom wording`.

### Task 42: The chat composer: one line, short pickers, Public by default, a layout setting

Item 16 B: the message box and Send on one line; the pickers on a thin row above with short visible names; "Myself" in speak-as shows the current user's username; the roll picker becomes a real choice with "Public" selected by default; a vertical/horizontal layout setting, default Auto (picked from the panel's shape). Skill: `shadowcat-codebase:shadowcat-codebase-chat`.

**Files:**
- Modify: `src/modules/chat-composer/src/Composer.svelte`, `src/modules/chat-composer/src/index.ts` (registers the layout setting; the manifest gains `requires: [SETTINGS_SECTION_CONTRACT]`, as `chat-bubbles`' manifest declares it), `src/modules/chat-composer/package.json` (dependency `"@shadowcat/module-settings": "workspace:*"`, named in G1; `registerSetting` is exported only from that package), `pnpm-lock.yaml` (run `pnpm install` after the package.json change), `src/modules/chat-composer/src/tour.ts` (roll step text), `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/chat-composer/src/Composer.test.ts`, `tour.test.ts`, `src/client/shell/e2e/chat-composer.spec.ts` (or the spec that covers roll modes: the Grep tool for `roll-mode`)

**Reuse:** `Select` (Task 3) for the two pickers; `Popover` (Task 2) for the layout menu; `REPLACEABLE_ROLL_COMMANDS` and the existing `/blindroll` and `/selfroll` handling, which the send path now applies from the picker's value.

**Interfaces:**
- Roll picker: options Public (default, label "Public"), Blind ("Blind"), Self ("Self"). The value persists until changed (it no longer resets after one send). On send, a message that starts with a roll command and has no explicit mode command gets the picker's mode applied by prefixing `/blindroll ` or `/selfroll ` exactly as the old insert did; Public sends unchanged. A typed `/blindroll` or `/selfroll` wins over the picker.
- Speak-as: the "Myself" option's label is the current user's username (`ctx.user.username` or the field the context exposes; name it).
- Layout: setting `chat-composer.layout` with `"auto"` (default), `"vertical"`, `"horizontal"`, behind a small layout button (`ICONS.layout`, Phosphor `layout`) at the end of the picker row. Auto is horizontal when the composer's width is at least 560px (`COMPOSER_HORIZONTAL_MIN_PX = 560`, measured with a `ResizeObserver`): horizontal = pickers, input and Send in one row; vertical = pickers row above the input-and-Send row.

- [ ] **Step 1: Failing tests.** Composer: input and Send share one row (same `offsetTop` in a stubbed layout, or both inside the `.composer-line` element); the roll picker shows "Public" at mount; choosing Blind then sending `/r 1d20` sends `/blindroll /r 1d20` in the form the server expects (read the existing test for the old insert's exact output and keep it); the picker still reads Blind after the send; a typed `/selfroll /r 1d20` with the picker at Blind sends the typed one; the speak-as first option reads the username; with the width stubbed at 600 and Auto, the composer has the horizontal class, at 400 the vertical one.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-chat-composer test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add the layout setting's labels to the "Added after this draft" section of `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/setting-labels.md`.
- [ ] **Step 4: Run** Step 2, G9, `pnpm --filter @shadowcat/shell test -- defaultModuleOrder` and the e2e spec (after `e2e:build`). Expected: PASS.
- [ ] **Step 5: Live check** (G14): the chat panel docked right at 1280 (narrow: vertical), the chat panel floated wide (horizontal), and iPad, `composer-narrow.png`, `composer-wide.png`, `composer-ipad.png`.
- [ ] **Step 6: Commit** `feat(chat): put the message line on one row and make the roll picker a real choice`.

### Task 43: Emoji button and picker; emoji-only messages; emotes from chat

Item 37: one smiley button in the chat box opens a scrollable emoji flyout whose row length follows the width; picking an emoji while text is typed inserts it; with an empty box it sends a message of just that emoji, shown larger; an emoji-only message also pops up over the sender's token on the map (if they have one in the scene) and fades out after 2 s; a user setting turns that off; the emote column leaves the tool rail. References: `owner-references/item37-emoji-button-in-message-bar.png` and `item37-emoji-only-message-larger.png` (look at both). Skill: `shadowcat-codebase:shadowcat-codebase-chat`, `shadowcat-codebase:shadowcat-codebase-scene-rendering`.

**Files:**
- Create: `src/modules/chat-composer/src/EmojiPicker.svelte`, `EmojiPicker.test.ts`, `src/modules/chat-composer/src/emoji.ts`, `emoji.test.ts`
- Modify: `src/modules/chat-composer/src/Composer.svelte`, `src/modules/chat-composer/src/index.ts` (registers the setting; the `@shadowcat/module-settings` dependency and the manifest's `requires` came with Task 42), `src/client/ui-kit/src/SegmentList.svelte` (larger emoji-only body), `src/modules/scene-tools/src/ToolRail.svelte` (remove the emote palette and free-input emote), the code that sends chat messages from the composer (emote over token on send), `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/chat-composer/src/Composer.test.ts`, `src/client/ui-kit/src/SegmentList.test.ts`, `src/modules/scene-tools/src/ToolRail.test.ts`, `src/client/shell/e2e/chat-bubbles.spec.ts` or a new `src/client/shell/e2e/emoji.spec.ts`

**Reuse:** `Popover` (Task 2); `ctx.sendEmote(token, emote)` and the existing server emote relay and `EmoteView` (2 s rise and fade, `EMOTE_MS`; the owner confirmed 2 s); the ToolRail's existing 16-byte emote bound (`emoteByteLength`: move it to `emoji.ts`); `effectiveTokenFor(ctx)` (Task 32) for "the sender's token".

**Interfaces:**
- Produces: `EMOJI_SET: readonly string[]` in `emoji.ts`: the ten glyphs the rail offers today first, then a fixed list of common emoji (smileys, hands, hearts, objects; about 120, each a single Unicode emoji sequence; no images, so no licence question), and `isEmojiOnly(text: string): boolean`: true when the trimmed text is 1 to 3 emoji grapheme clusters (`Intl.Segmenter` with `granularity: "grapheme"` and the `\p{Extended_Pictographic}` property) and nothing else.
- `EmojiPicker` props `{ onPick: (emoji: string) => void; label: string }`: a smiley button (`ICONS.smiley`, Phosphor `smiley`) at the end of the input row, opening a `Popover` with a CSS grid of 44px buttons (`grid-template-columns: repeat(auto-fill, minmax(44px, 1fr))`), max height 240px, scrolling, arrow-key movement (`createArrowGroup` with `orientation: "both"`).
- Composer: picking with text in the box inserts the emoji at the caret; with an empty box sends it as a message.
- Emote from chat: after an emoji-only message the user sent is accepted, when the setting `chat-composer.emoteOverToken` (default on; label "Emotes"; the owner's label review may rename it later) is on and `effectiveTokenFor(ctx)` or the speak-as token is an owned token in the viewed scene, the client calls `ctx.sendEmote(tokenId, text)` (only if within the 16-byte bound).
- `SegmentList`: a message body for which `isEmojiOnly` is true renders with class `emoji-only` at `var(--font-size-figure)` (1.5rem) or larger; emoji inside text stay text size.

- [ ] **Step 1: Failing tests.** `emoji.test.ts`: `isEmojiOnly("😀")` true, `("😀😀")` true, `("hi 😀")` false, `("👍🏽")` true (one cluster), `("")` false. `EmojiPicker.test.ts`: opens on click, picking calls `onPick` and closes. `Composer.test.ts`: text "hi" plus a pick inserts at the caret; an empty box plus a pick sends "😀"; with the setting on and an owned token selected, `sendEmote` is called once with that token; with the setting off it is not. `SegmentList.test.ts`: "😀" renders with `emoji-only`; "hi 😀" does not. `ToolRail.test.ts`: no emote palette.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-chat-composer test`, `pnpm --filter @shadowcat/ui-kit test -- SegmentList`, `pnpm --filter @shadowcat/module-scene-tools test -- ToolRail`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add the setting's label to the "Added after this draft" section of `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/setting-labels.md`.
- [ ] **Step 4: Run** Step 2, G9, and the e2e test (a player with one token sends "😀" from the picker: the chat shows a large emoji and the stage shows an emote over the token). Expected: PASS.
- [ ] **Step 5: Live check** (G14): picker open at both sizes, `emoji-picker.png`; an emoji-only message in chat with the emote over the token, `emoji-message.png`.
- [ ] **Step 6: Commit** `feat(chat): add an emoji picker, larger emoji-only messages and emotes from chat`.

### Task 44: Message actions in a context menu; a Delete icon on chat cards

Item 31 A: Edit, Delete and Change audience go in the message's context menu (right-click, long press, "…"); the reserved empty gaps under messages go away; a Delete icon button at the top right of each chat card for whoever may delete it. Pictures: `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/owner-pictures/item-31/`. Skill: `shadowcat-codebase:shadowcat-codebase-chat`.

**Files:**
- Modify: `src/modules/chat-card/src/MessageCard.svelte`, `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/chat-card/src/MessageCard.test.ts`, the e2e specs that click the hover action buttons (the Grep tool over `src/client/shell/e2e` for their test ids)

**Reuse:** the card's existing edit, delete and audience handlers and their permission checks; `createContextMenuTrigger`, `RowMenuButton`, `ContextMenu`; `confirmDialog` only if delete confirms today (keep today's confirm behaviour either way).

**Interfaces:**
- The hover-revealed action row is removed (so no reserved space). `RowMenuButton` sits in the card header, right side, shown only when at least one item is allowed. A Delete icon button (`ICONS.trash`, `aria-label` "Delete", danger colour) sits beside it when delete is allowed. Menu: Edit (`ICONS.pencil`), Change audience (`ICONS.users`), Delete (`danger`), each only when allowed.
- Long press uses `canOpen` that returns `false` while text is selected in the card, so selecting text on touch still works.

- [ ] **Step 1: Failing tests.** An own message: menu has Edit, Change audience, Delete; the Delete icon exists; right-click opens the same menu. Another player's message for a player: no menu button and no Delete icon. No element with the old action-row class exists; the card's height with and without allowed actions is the same (jsdom: the old placeholder element is absent).
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-chat-card test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2, G9 and the updated e2e specs (after `e2e:build`). Expected: PASS.
- [ ] **Step 5: Live check** (G14): a chat with five messages at both sizes, `chat-cards.png`; a menu open by long press on iPad, `chat-menu.png`.
- [ ] **Step 6: Commit** `feat(chat): move message actions into a context menu and add a delete icon`.

### Task 45: The table draw card

Item 9 A: the card shows the table name as its title, the roll in a chip, and the result as the main line. Measured before: the table name is never shown today. Pictures: `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/owner-pictures/item-09/`. Skill: `shadowcat-codebase:shadowcat-codebase-tables-notes`.

**Files:**
- Modify: `src/client/ui-kit/src/SegmentList.svelte` (the `table_draw` branch), `src/client/ui-kit/src/locales/en.ts`
- Test: `src/client/ui-kit/src/SegmentList.test.ts`

**Interfaces:**
- For a `table_draw` segment: title = its `table_name` (a plain string the segment always carries; read `TableDrawSegment` in `src/client/core/src/chat-docs.ts`, the client mirror of the server's `chat::TableDrawSegment`); a chip with the roll formula and total; the drawn row's text as the main line in `var(--font-size-section)`; nested draws keep their recursive rendering below. When `table_name` is the empty string (the server sends `""` for a table with no name), the title is "Table" and nothing else changes; the GM-only spec redaction rules stay as they are.

- [ ] **Step 1: Failing tests.** A segment with `table_name: "Mock Loot"`, roll `1d6` total 4, row "Mock gem": the title "Mock Loot", a chip "1d6: 4" (use the formula form the existing roll chip uses), main line "Mock gem"; a segment with `table_name: ""` shows the title "Table".
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/ui-kit test -- SegmentList`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2, G9, `e2e/tables.spec.ts` if it exists (after `e2e:build`). Expected: PASS.
- [ ] **Step 5: Live check** (G14): a table draw in chat at both sizes, `table-card.png`.
- [ ] **Step 6: Commit** `feat(chat): show the table name, roll and result on table draw cards`.

---

## Phase G: Combat, assets and small fixes

### Task 46: Combat tracker header rows and bottom bar; round steps (Security)

Item 5 (the owner's labelled reference, which replaces the earlier wording): header row 1 — Reset initiative (left), "Encounter n / m" (centre, with previous/next to switch combats), Tracker configuration (right); header row 2 — Create new encounter, Roll all NPCs, "Combat Round N", Roll all combatants, Delete encounter (asks to confirm); bottom bar — Previous round, Previous turn, End combat (Start combat before it begins), Next turn, Next round. Icons have 44px tap areas and a long press shows an icon's name; players see what they see today. Look at `owner-references/item05-combat-tracker-labelled.png` and `item05-combat-tracker-compact-rows.png` first. Skill: `shadowcat-codebase:shadowcat-codebase-combat`.

**Files:**
- Create: `src/modules/combat-tracker/src/CombatBottomBar.svelte`, `CombatBottomBar.test.ts`
- Modify: `src/modules/combat-tracker/src/CombatHeader.svelte`, `src/modules/combat-tracker/src/CombatTrackerPanel.svelte` (the combat `<select>` becomes the "Encounter n / m" switcher; the create button moves to the header), `src/client/core/src/combat.ts` (`CombatApi.advanceRound`, `rewindRound`, `clearInitiative`), `src/client/core/src/ws-client.ts`, `src/server/src/ws/protocol.rs` (`ClientMsg::CombatAdvanceRound`, `ClientMsg::CombatRewindRound`), `src/server/src/ws/conn.rs` (the two variants join the combat-intent routing match beside `ClientMsg::CombatAdvance`), `src/server/src/combat/mod.rs` and `src/server/src/combat/transition.rs`, `src/types/generated/`, `src/client/ui-kit/src/icons.ts`, `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/combat-tracker/src/CombatHeader.test.ts`, `CombatTrackerPanel.test.ts`, `CombatTrackerPanel.touch.test.ts`, `src/server/src/ws/conn/tests/combat_intents.rs`, the transition tests file, `src/client/shell/e2e/combat-tracker.spec.ts`

**Security:** two new server commands, each with a GM-only authorisation path. G15 applies.

**Reuse:** `ctx.combat.start`, `pause`, `end`, `advance`, `rewind`, `sort`, `roll`, `deleteCombat` and the header's `rollAll` (Roll all combatants); `confirmDialog` for Delete encounter and End combat (replacing today's two-click confirm); `longPressLabel` (Task 5) on every icon button; the server's existing `advance` and `rewind` transitions, which the round steps repeat inside one transaction.

**Public API:** wire: `ClientMsg::CombatAdvanceRound { request_id, combat }` and `ClientMsg::CombatRewindRound { request_id, combat }` (same field shape as `CombatAdvance`/`CombatRewind`; read them and match); client `CombatApi.advanceRound(combatId)`, `rewindRound(combatId)`, `clearInitiative(combatId, combatantIds: string[])`.

**Interfaces:**
- Server: `CombatAdvanceRound` moves to the first turn of the next round (advancing turn by turn until `round` increases, skipping defeated as `advance` does), committed once, with one history record per crossed boundary as `advance` writes them. `CombatRewindRound` rewinds to the first turn of the current round, or of the previous round when already on the first turn, through the history `rewind` reads; refused with `RewindUnreachable` like `rewind` when the history does not reach. Both are added to the `request_id` match list in `combat`, and to the match in `ws/conn.rs` that routes `CombatStart` … `CombatResource` to `combat::handle_combat_intent`. Authorisation: both are GM-only in `combat::authorize`, in the same arm as `CombatStart`/`CombatPause`/`CombatEnd`/`CombatRewind`/`CombatSort`. Unlike `CombatAdvance`, they never take the `turn_control = "owner_may_end"` owner path: a combatant's owner may end their own turn but may not skip or rewind a round. A refused command commits nothing and writes no history.
- Roll all NPCs: `roll` for every combatant whose actor no player owns (the ownership read the tracker already uses to decide whose turn notice to show; name it). Roll all combatants: today's `rollAll`.
- Reset initiative: `clearInitiative(combat, all ids)`, GM only, with a confirm. Clear sets each `engine.initiative` to `null` through the same Update path the row's initiative input writes.
- Consumes: `AppContext.settingsNav` (Task 21).
- Tracker configuration: opens World Settings on the Combat category: `ctx.settingsNav.open("game-settings:panel", "combat")`, then `ctx.panels.open("game-settings:panel")`.
- Encounter switcher: `"Encounter {n} / {m}"` with previous/next icon buttons, over `combatsFor(sceneId)`'s order; hidden when `m <= 1` except the label.
- Players: only "Combat Round N", the encounter label, and their own end-turn button (today's `endMyTurn`, placed in the bottom bar's Next turn slot) show.

- [ ] **Step 1: Failing Rust tests.** `combat_intents.rs`: a GM `CombatAdvanceRound` on round 1 turn 2 of 3 lands on round 2 turn 1 with two history records; a player's `CombatAdvanceRound` and a player's `CombatRewindRound` are each refused, leave round and turn unchanged and add no history record; the owner of the current turn's combatant, in a combat with `turn_control = "owner_may_end"`, is refused for both too; `CombatRewindRound` from round 2 turn 2 lands on round 2 turn 1, and from round 2 turn 1 on round 1 turn 1; past retained history it returns `RewindUnreachable`.
- [ ] **Step 2: Run** `cargo test -p shadowcat combat_intents`. Expected: FAIL.
- [ ] **Step 3: Implement** the server side. Run Step 2: PASS; generated types regenerated.
- [ ] **Step 4: Failing client tests.** `CombatHeader.test.ts`: GM row 1 has Reset initiative, the encounter label, Tracker configuration; row 2 has Create, Roll NPCs, "Round 2" text, Roll all, Delete; Delete opens a confirm and only confirming calls `deleteCombat`; Roll NPCs calls `roll` with only unowned combatants. `CombatBottomBar.test.ts`: before start, the middle button is Start; after start, End, which confirms; Next round calls `advanceRound` and Previous round calls `rewindRound`; a player sees only the end-turn button. `CombatHeader.test.ts` also: Tracker configuration calls `ctx.settingsNav.open("game-settings:panel", "combat")` and then `ctx.panels.open("game-settings:panel")`. `CombatTrackerPanel.touch.test.ts`: every icon button has an accessible name and the long-press label action.
- [ ] **Step 5: Run** `pnpm --filter @shadowcat/module-combat-tracker test` and `pnpm --filter @shadowcat/core test -- combat`. Expected: FAIL. Implement. Run again: PASS. G9 for every touched package.
- [ ] **Step 6: Run** `e2e/combat-tracker.spec.ts` (after `e2e:build`) with its selectors updated. Expected: PASS.
- [ ] **Step 7: Live check** (G14): GM tracker with three combatants mid-round and a player tracker, both sizes, `combat-gm.png`, `combat-player.png`. Compare with the owner's labelled reference and list any visible difference in the report.
- [ ] **Step 8: Commit** `feat(combat): rebuild the tracker header and bottom bar and add round steps` (server, generated types and client together).

### Task 47: Compact combatant rows with a context menu

Item 5: per-combatant row — token picture with friend/foe ring (current turn highlighted), name, "Set hidden" and "Mark defeated" icon toggles under the name, the tracked resource value, the initiative score (a dice icon when empty); hidden fighters greyed; drag the row to reorder; a context menu (right-click, long press, "…") with an icon per entry: Update combatant, Clear initiative, Re-roll initiative, Remove combatant (asks to confirm). Look at `owner-references/item05-combat-tracker-compact-rows.png` and `item05-combat-context-menu.png` first. Skill: `shadowcat-codebase:shadowcat-codebase-combat`.

**Files:**
- Create: `src/modules/combat-tracker/src/combatMenu.ts`, `combatMenu.test.ts`
- Modify: `src/modules/combat-tracker/src/CombatantRow.svelte`, `src/modules/combat-tracker/src/CombatTrackerPanel.svelte` (one `ContextMenu` for all rows; row drag), `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/combat-tracker/src/CombatantRow.test.ts`, `CombatTrackerPanel.test.ts`, `src/client/shell/e2e/combat-tracker.spec.ts`

**Reuse:** the row's existing `openSheet`, `toggleHidden`, `toggleDefeated`, `rollOne`, `remove` and its drag start `onDragStart`. With a mouse or pen the whole row starts the drag (a press that moves past `CONTEXT_MENU_SLOP_PX`); on touch the drag starts from the grip only, because a long press on the row opens the menu; `createContextMenuTrigger` with `canOpen` returning `false` while a drag is active (Review Focus 1); `clearInitiative` (Task 46); the token art resolution the render package exposes for portraits, or the actor's image URL the sheet uses (name it); `confirmDialog` for Remove.

**Interfaces:**
- Consumes: `CombatApi.clearInitiative` (Task 46), `RowMenuButton` and menu icons (Task 1).
- Produces: `combatMenuItems(row: CombatRowModel, can: { gm: boolean; owner: boolean; isTurn: boolean }, act: CombatRowActions): ContextMenuItem[]` in `combatMenu.ts` (`CombatRowModel` is the row type in `model.ts`; `CombatRowActions` = `{ update(): void; clear(): void; reroll(): void; remove(): void }`). Items: Update combatant (`icon: "pencil"`, opens the actor sheet: Question 7a), Clear initiative (`icon: "eraser"`), Re-roll initiative (`icon: "dice"`), Remove combatant (`icon: "trash"`, `danger`, disabled during its own turn as today). GM gets all four; an owner gets Update and Re-roll; others get none (no menu button shown).
- Row: portrait 32px with a 2px ring in the disposition colour the token view uses (friendly, neutral, hostile tokens); current turn: row background `var(--surface-raised)` and `aria-current="true"` (kept); hidden: `opacity: 0.55`; the resource slot shows the first entry of the world's combat resource list (Question 7b) as a number box (GM and owner editable as today); initiative box shows the number or, when empty, a dice icon button that rolls.
- The text buttons "Visible/Hidden", "Defeated/Revive", "Roll", "Remove" leave the row (now icons or menu entries).

- [ ] **Step 1: Failing tests.** `combatMenu.test.ts`: the item sets for GM, owner and other; Remove disabled on the current turn. `CombatantRow.test.ts`: a portrait with the ring class for the disposition; hide and defeated icon buttons with `aria-pressed`; an empty initiative shows the dice button; a hidden combatant has the greyed class; right-click and "…" open the same items; a long press during a drag opens nothing. `CombatTrackerPanel.test.ts`: Remove asks to confirm; Clear initiative sets that combatant's initiative to null.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-combat-tracker test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2, G9, `e2e/combat-tracker.spec.ts` (after `e2e:build`). Expected: PASS.
- [ ] **Step 5: Live check** (G14): a GM tracker with three combatants mid-round (one hidden, one without initiative) and a player tracker, both sizes, plus a row menu open on iPad by long press, `combat-rows.png`, `combat-menu.png`. Compare with the owner's two pictures and list visible differences.
- [ ] **Step 6: Commit** `feat(combat): use compact combatant rows with a context menu`.

### Task 48: Asset browser: one compact row and a layout setting

Item 14 A (confirmed reading): one compact row — search plus a "Filters" button holding tags, kind, sort, favourites and view; Upload and New folder as icon buttons; folders as a drop-down when narrow — plus a vertical layout (controls, folders and grid stacked) and a horizontal layout (folders and controls in a side column beside the grid), chosen by a setting inside the browser, default Auto (picked from the panel's shape). Pictures: verify-b `r6f-1194.png` and `r6f-834.png` under `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/verify-b/shots/` (the seven stacked rows today). Skill: `shadowcat-codebase:shadowcat-codebase-assets`.

**Files:**
- Modify: `src/modules/asset-browser/src/AssetBrowser.svelte`, `FilterBar.svelte`, `FolderTree.svelte` (a drop-down form), `src/modules/asset-browser/src/index.ts` (registers the setting; the manifest gains `requires: [SETTINGS_SECTION_CONTRACT]`, as `chat-bubbles`' manifest declares it), `src/modules/asset-browser/package.json` (dependency `"@shadowcat/module-settings": "workspace:*"`, named in G1; `registerSetting` is exported only from that package), `pnpm-lock.yaml` (run `pnpm install` after the package.json change), `src/client/ui-kit/src/icons.ts`, `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/asset-browser/src/AssetBrowser.test.ts`, `AssetBrowser.compact.test.ts`, `FilterBar.test.ts`, `FolderTree.test.ts`, `src/client/shell/e2e/asset-browser.spec.ts`

**Reuse:** `Popover` (Task 2) for Filters; the existing filter state (`filterState.ts`) and handlers unchanged; `FolderTree`'s data and actions, rendered as a `Select` (Task 3, which falls back to native beyond 12 folders) in the narrow form.

**Interfaces:**
- Row: search input (with its regex toggle inside the field's end), Filters button (shows a count badge when any filter differs from its default), Upload icon button (`ICONS.upload`), New folder icon button (`ICONS.folderPlus`; opens `promptDialog` instead of today's inline box).
- Filters popover: tags, kind, sort, favourites, view (grid/list), VFX filter, and the layout setting (Question 14).
- Layout setting `asset-browser.layout`: `"auto"` (default), `"vertical"`, `"horizontal"`. Auto is horizontal when the browser is at least 600px wide and its width is at least 1.25 times its height (`ASSET_HORIZONTAL_MIN_PX = 600`, `ASSET_HORIZONTAL_MIN_RATIO = 1.25`). Folders render as the tree in the horizontal layout's side column, and as the drop-down in the vertical layout.

- [ ] **Step 1: Failing tests.** `AssetBrowser.test.ts`: one control row; the Filters popover holds the five filter groups; changing kind inside it filters the grid as before; Upload and New folder are icon buttons with names. `AssetBrowser.compact.test.ts`: at 834x1194 stubbed size with Auto, vertical class and the folder drop-down; at 1200x700, horizontal with the tree. `FolderTree.test.ts`: the drop-down form lists folders and choosing one navigates.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-asset-browser test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add the setting's labels to the "Added after this draft" section of `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/setting-labels.md`.
- [ ] **Step 4: Run** Step 2, G9, `pnpm --filter @shadowcat/shell test -- defaultModuleOrder`, and `e2e/asset-browser.spec.ts` (after `e2e:build`) with selectors updated. Expected: PASS.
- [ ] **Step 5: Live check** (G14): assets panel at both sizes, `assets.png`; Filters open, `assets-filters.png`; the panel floated wide on desktop, `assets-horizontal.png`.
- [ ] **Step 6: Commit** `feat(assets): fold the asset browser controls into one row and add a layout setting`.

### Task 49: Short asset action words

Item 34 (confirmed): "Original image/png 29.6 KiB" → "Original: PNG, 29.6 KiB"; "Reconvert" → "Reimport" (re-runs the conversion from the saved original); "Replace bytes…" → "Reimport from…" (pick a new file to upload); "Attach sprite sheet data…" → "Sprites". Skill: `shadowcat-codebase:shadowcat-codebase-assets`.

**Files:**
- Modify: `src/client/ui-kit/src/locales/en.ts` (`assetBrowser.reconvert`, `assetBrowser.reconverting`, `assetBrowser.replace`, the sprite-sheet key, the original-format line), `src/modules/asset-browser/src/PreviewPane.svelte` (the format line: the MIME subtype upper-cased, e.g. `image/png` → `PNG`, `image/webp` → `WEBP`, `image/jpeg` → `JPEG`)
- Test: `src/modules/asset-browser/src/PreviewPane.test.ts`, any e2e that clicks these by name (the Grep tool for "Reconvert", "Replace bytes", "sprite sheet")

- [ ] **Step 1: Failing tests.** `PreviewPane.test.ts`: an asset with original `image/png` of 30,310 bytes shows "Original: PNG, 29.6 KiB"; the buttons read "Reimport", "Reimport from…" and "Sprites"; "Reimporting {name}" is the busy text.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-asset-browser test -- PreviewPane`. Expected: FAIL.
- [ ] **Step 3: Implement**; update e2e names.
- [ ] **Step 4: Run** Step 2, G9, the touched e2e (after `e2e:build`). Expected: PASS.
- [ ] **Step 5: Commit** `feat(assets): shorten the asset action words`.

### Task 50: Empty blocks with one next step

Item 33 B: one shared empty block with a Phosphor icon, the line and one action: invites ("Create invite"), backups ("Back up now"), assets ("Clear search"). Chat's "No messages yet" needs no action and is left alone. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/modules/settings/src/InviteManager.svelte`, `src/modules/settings/src/BackupManager.svelte` (the Grep tool for "No backups yet" if the name differs), `src/modules/asset-browser/src/AssetBrowser.svelte` (or `AssetGrid.svelte`/`AssetList.svelte`, wherever "No assets match" renders), `src/client/ui-kit/src/locales/en.ts`
- Test: each component's existing test file

**Reuse:** `EmptyState` (Task 4a); each panel's existing create-invite, back-up and search-clear handlers.

**Interfaces:**
- Invites: `icon: "ticket"` (Phosphor `ticket`), line "No invites yet.", action "Create invite" → the existing create handler.
- Backups: `icon: "archive"` (Phosphor `archive`), "No backups yet.", "Back up now" → the existing backup handler.
- Assets (only when a search or filter is active and nothing matches): `icon: "magnifyingGlass"` (Phosphor `magnifying-glass`), "No assets match.", "Clear search" → clears the search text and resets every filter to its default. An empty library with no search or filter keeps today's empty text unchanged (item 33 names only the three actions above).

- [ ] **Step 1: Failing tests.** Each empty state renders the icon svg, the line and one button; clicking it calls the handler (assets: the search box empties and the grid shows all assets).
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-settings test -- InviteManager BackupManager` and `pnpm --filter @shadowcat/module-asset-browser test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2 and G9. Expected: PASS.
- [ ] **Step 5: Live check** (G14): each empty state at both sizes, `empty-invites.png`, `empty-backups.png`, `empty-assets.png`.
- [ ] **Step 6: Commit** `feat(ui): give empty panels an icon and one next step`.

### Task 51: Copy the invite code with the shared helper

Item 32 A: the invite code (and other copy targets) use `copyText`, which works on plain-HTTP LAN pages too. Waits with Task 4b: start only after Task 4b is committed (it waits for the owner's yes on Question 4). Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/modules/settings/src/InviteManager.svelte`, every other component with a copy button or copy action (the Grep tool under `src/` for `execCommand`, "copy" handlers and `copy` i18n keys), `src/client/ui-kit/src/locales/en.ts`
- Test: `src/modules/settings/src/InviteManager.test.ts` and each touched component's test, `src/client/shell/e2e/lan-plain-http.spec.ts`

**Interfaces:**
- Consumes: `copyText` (Task 4b).
- A copy button calls `await copyText(text)` and then shows "Copied" through the panel's live region (Task 52 when present, else the notification host) on `true`, or "Copy failed. Select the code and copy it." on `false`, with the code shown in a read-only, pre-selected field.

- [ ] **Step 1: Failing tests.** `InviteManager.test.ts`: clicking Copy calls `copyText` with the code (mock the ui-kit export) and shows "Copied"; a `false` result shows the fallback line and a read-only field holding the code. `lan-plain-http.spec.ts`: on the plain-HTTP LAN origin, Copy on a new invite puts the code on the clipboard (read it back with `page.evaluate` through a paste into a textarea, since the clipboard read API is absent there) or, if the browser blocks `execCommand` in headless mode, shows the fallback field; record which in the report.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-settings test -- InviteManager`. Expected: FAIL.
- [ ] **Step 3: Implement**; list every converted copy site in the report.
- [ ] **Step 4: Run** Step 2, G9, `pnpm lint:secure-context`, and `e2e/lan-plain-http.spec.ts` (after `e2e:build`). Expected: PASS.
- [ ] **Step 5: Commit** `feat(invites): copy invite codes with the shared copy helper`.

### Task 52: Announce invite and account results

Item 46 A: one empty live region per panel (invites, users), filled when the result arrives. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/modules/settings/src/InviteManager.svelte`, `src/modules/settings/src/UserManager.svelte`
- Test: `src/modules/settings/src/InviteManager.test.ts`, `src/modules/settings/src/UserManager.test.ts`

**Interfaces:**
- Consumes: `LiveRegion` (Task 4a).
- Each panel renders one `LiveRegion` at mount, outside every `{#if}` block, and sets its `message` to today's status text ("Invite created", "Account created", their error texts) when the result arrives. The visible status paragraph may stay for sighted users but must not carry `role="status"` or `aria-live` (one announcement only).

- [ ] **Step 1: Failing tests.** At mount the region exists and is empty; after a mocked create resolves, its text is "Invite created" (and "Account created" for users); the visible paragraph has no live-region attributes.
- [ ] **Step 2: Run** `pnpm --filter @shadowcat/module-settings test -- InviteManager UserManager`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2 and G9. Expected: PASS.
- [ ] **Step 5: Commit** `feat(settings): announce invite and account results through live regions`.

### Task 53: Admin passwords of at least 12 characters (Security)

Item 1 B: every admin password is at least 12 characters at all times — first-run setup, the config-file admin, and any change or reset of an admin's password; the first-run form gets a confirm box (enter twice, must match), a visible rule line and per-field messages. Non-admin passwords keep the 8-character rule. **Waits for the owner's answer to Question 15** (a too-short config-file admin password: stop at startup, or warn). This task starts after the answer. Answer "stop" (recommended): build as written. Answer "warning": the dispatcher rewrites the config-file lines of this task (the startup row in Interfaces, the startup test in Step 1 and the `pw-boot` fixture change) before dispatch. Skills: `shadowcat-codebase:shadowcat-codebase-realtime-sync` (accounts and auth), `shadowcat-codebase:shadowcat-codebase-server-ops` (config admin).

**Files:**
- Modify: `src/server/src/http/routes.rs` (`validate_password_policy`, `MIN_PASSWORD_LEN`, the create-user, reset-password and change-own-password handlers), `src/server/src/auth/setup.rs` (`create_admin` and the config bootstrap), `src/modules/entry/src/views/Setup.svelte`, `src/modules/settings/src/ChangePasswordForm.svelte`, `src/modules/settings/src/UserManager.svelte` (create with an admin role; reset of an admin), `src/client/ui-kit/src/locales/en.ts`
- Modify (test fixtures): `src/client/shell/e2e-support/server-process.ts`, `src/client/shell/e2e/fixtures.ts`, `src/client/shell/e2e/https-support.ts`, `src/client/shell/e2e/route-prefix.spec.ts`, `src/client/shell/e2e/backups-restore.spec.ts`, `src/client/shell/e2e-support/ux-walk/seed-world.ts`, `src/client/shell/e2e-support/ux-walk/steps.ts`, and every other file the Grep tool finds holding `pw-boot` or `pw-bootstrap` (server tests in `src/server/src/auth/setup/tests.rs` and `src/server/src/http/tests.rs`): the admin password becomes `pw-boot-admin-1` (15 characters)
- Modify (owner-local walk harness, outside the repo): `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/verify-a/lib.ts` (or its `index.ts`) if it hard-codes the 7-character password; otherwise leave it
- Test: `src/server/src/http/tests.rs`, `src/server/src/auth/setup/tests.rs`, `src/modules/entry/src/views/Setup.test.ts`, `src/modules/settings/src/ChangePasswordForm.test.ts`, `src/modules/settings/src/UserManager.test.ts`, `src/client/shell/e2e/onboarding.spec.ts`
- Docs: the hosting guide page under `docs/site/guides/` that documents the config-file admin (the Grep tool for `admin_password` or the config key name)

**Security:** authentication. G15 applies.

**Interfaces:**
- Produces: `const MIN_ADMIN_PASSWORD_LEN: usize = 12` and `fn validate_password_policy(password: &str, admin: bool) -> Result<(), AppError>` (12 when `admin`, else `MIN_PASSWORD_LEN` 8), with the message "password must be at least {n} characters". Every caller passes whether the account is (or is being made) a server admin: create-user with an admin `server_role`; reset of an admin's password; change-own-password by an admin; `create_admin`.
- Config-file admin shorter than 12: the server stops at startup with "the configured admin password must be at least 12 characters", through the same error path a bad configured username uses today (Question 15).
- The setup endpoint's 422 body names the field (`{ "field": "password" | "confirm" | "username", "message": ... }` or the existing error body shape extended with `field`; read `AppError` and extend, do not fork).
- `Setup.svelte`: fields Username, Password, Confirm password; the rule line "At least 12 characters." under Password; per-field messages ("Too short", "Does not match", the server's username message) shown under their field with `aria-describedby`; Submit disabled-with-reason (Task 5) until both match and are at least 12. The show/hide toggle already exists; keep it on both fields.

- [ ] **Step 1: Failing Rust tests.** `validate_password_policy("elevenchars", true)` is an error and `("twelve-chars", true)` is ok; `("eightchr", false)` ok. HTTP tests: setup with an 11-character password returns 422 with `field: "password"`; a GM creating a user with an admin role and an 11-character password is refused, with a player role accepted; an admin's change-own-password to 11 characters is refused; a reset of an admin's password to 11 is refused. Startup test: a config admin password of 11 characters returns the startup error.
- [ ] **Step 2: Run** `cargo test -p shadowcat password` and `cargo test -p shadowcat setup`. Expected: FAIL.
- [ ] **Step 3: Implement** the server side and change every `pw-boot`/`pw-bootstrap` fixture. Run Step 2: PASS. Then `cargo test -p shadowcat` for the `http` and `auth` filters: PASS.
- [ ] **Step 4: Failing client tests.** `Setup.test.ts`: the confirm field exists; mismatched values show "Does not match" under Confirm and keep Submit disabled; an 11-character password shows "Too short"; a 422 with `field: "username"` shows its message under Username. `ChangePasswordForm.test.ts` and `UserManager.test.ts`: an admin account's rule line reads 12; a player's reads 8.
- [ ] **Step 5: Run** `pnpm --filter @shadowcat/module-entry test -- Setup` and `pnpm --filter @shadowcat/module-settings test -- ChangePasswordForm UserManager`. Expected: FAIL. Implement. Run: PASS. G9.
- [ ] **Step 6: Run** `e2e/onboarding.spec.ts`, `e2e/account.spec.ts` and `e2e/route-prefix.spec.ts` (after `e2e:build`). Expected: PASS.
- [ ] **Step 7: Live check** (G14, boot with onboarding on a fresh data directory): the setup form empty, with a mismatch, and with a short password, both sizes, `setup.png`, `setup-mismatch.png`, `setup-short.png`.
- [ ] **Step 8: Commit** `feat(auth): require 12-character admin passwords and confirm the first-run password`.

### Task 54: Arrow keys inside every control group

Item 38: each group of controls is one Tab stop and arrow keys move inside it. Covers the open bug "chat tabs have no arrow-key movement". Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify (each applies `createArrowGroup`): `src/modules/scene-tools/src/ToolRail.svelte` (vertical; horizontal in the compact strip), `src/client/ui-kit/src/OverflowBar.svelte` (horizontal; this covers the top bar), `src/modules/chat/src/ChatPanel.svelte` (the channel filter tabs, horizontal, `role="tablist"`), `src/modules/actors/src/ActorsPanel.svelte`, `src/modules/scene-browser/src/SceneBrowserPanel.svelte`, `src/modules/combat-tracker/src/CombatTrackerPanel.svelte` (the row lists, vertical; each row's name button is the row's stop), `src/client/ui-kit/src/SettingsLayout.svelte` (the category list or tabs)
- Modify: `docs/OPEN_BUGS.md`, `docs/CLOSED_BUGS.md` (the chat-tabs entry)
- Test: each component's test file, `src/client/shell/e2e/base-controls.spec.ts`

**Reuse:** `createArrowGroup` (Task 6); context menus keep `createMenuKeyboard`; dockview's own tab strip keeps its built-in keyboard handling (check it with a quick probe and report whether arrow keys move between tabs; if not, add `createArrowGroup` to the tab container through `DockviewEngine` and say so).

- [ ] **Step 1: Failing tests.** For each group: only one element has `tabindex="0"`; ArrowDown (or ArrowRight) moves focus to the next item; Tab from the group leaves it. Chat: ArrowRight on a channel tab focuses the next tab. `base-controls.spec.ts`: `test("Tab moves group to group")` logs in as the GM in the seeded world with chat open, presses Tab from page load until focus leaves the page, and expects at most 15 stops. Baseline: 31 stops, measured that same way before this work (`C:/Dev/Shadowcat/.superpowers/sdd/2026-11-25-ux-audit/owner-decision-batch.md`, item 38), so 15 is fewer than half; the three skip links count as stops. Record the new count in the report.
- [ ] **Step 2: Run** each touched package's tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2, G9, and the e2e test (after `e2e:build`). Expected: PASS. Move the chat-tabs bug to `CLOSED_BUGS.md`.
- [ ] **Step 5: Commit** `feat(a11y): make each control group one tab stop with arrow-key movement`.

### Task 55: Short native lists become app dropdowns, part 1

Item 45 A: short lists use the app dropdown (Task 3); long lists stay native. This part covers `src/client/ui-kit/src`, `src/modules/settings`, `src/modules/actors`, `src/modules/scene-tools` and `src/modules/stage`. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: every `.svelte` file under those folders holding a `<select` (the Grep tool lists them; today: `VisionAssignmentsEditor`, `LightEmissionEditor`, `EmissionEditor`, `PermissionsEditor`, `Settings.svelte`, `SettingRow.svelte`, `PerformanceEditor`, `ThemeEditor`, `InviteManager`, the actors `Token*Control` files, `BarModeSelect`, `VisualKindEditor`, `ActorsPanel`, `ToolRail`, `Stage`), plus their tests

**Interfaces:**
- Consumes: `Select` (Task 3).
- Replace each `<select>` with `<Select options value onchange label>` carrying the same options, value, change handler, accessible label and `data-testid`. Where a select uses `bind:value`, pass `value` and an `onchange` that assigns. `Select` itself picks native for more than 12 options, so a list whose length varies (members, actors, assets) is converted too.
- A `<select>` that relies on `<optgroup>` stays native; list each such site in the report.

- [ ] **Step 1: Tests.** For each converted component, its existing tests that drive the select through `fireEvent.change` are changed to open the listbox and pick the option (a helper in each test file is fine); add one assertion per component that the control renders as a listbox button for its usual option count.
- [ ] **Step 2: Run** each touched package's tests before the code change. Expected: the changed tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2, G9, and every e2e spec that selects an option in these components (the Grep tool over `src/client/shell/e2e` for `selectOption` and the touched test ids; switch them to clicking the listbox) after `e2e:build`. Expected: PASS.
- [ ] **Step 5: Live check** (G14): User Settings language and theme pickers open at both sizes, `select-settings.png`; a token control's dropdown open in the inspector, `select-token.png`.
- [ ] **Step 6: Commit** `feat(ui): use the app dropdown for short lists in settings, tokens and tools`.

### Task 56: Short native lists become app dropdowns, part 2

Item 45 A, the remaining folders: `src/modules/game-settings`, `src/modules/combat-tracker`, `src/modules/asset-browser`, `src/modules/chat-card`, `src/modules/chat-composer` (if any are left after Task 42), `src/modules/sheet-*`, `src/modules/notes`, `src/modules/audio`, and any other `src/modules` folder the Grep tool finds with a `<select`. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: every `.svelte` file in those folders holding a `<select` (today including the World Settings category components from Tasks 20 and 21, `CombatSettings`, `CombatSceneOverrides`, `ResourceRegistryEditor`, `CombatTrackerPanel`, `AddCombatants`, `FilterBar`, `AssetBrowser`, `MessageCard`, `TableSheet`, `EntryEditor`, `ActorSheet`, `PlaylistSheet`, `NoteTree`, `AudioPanel`), plus their tests

**Interfaces:**
- Consumes: `Select` from `@shadowcat/ui-kit` (props `{ options: { value: string; label: string }[]; value: string; onchange: (value: string) => void; label: string; disabled?: boolean; id?: string; testid?: string }`; it renders a listbox button for 12 options or fewer and a native `<select>` above that).
- Replace each `<select>` with `<Select options value onchange label>` carrying the same options, value, change handler, accessible label and `data-testid`. Where a select uses `bind:value`, pass `value` and an `onchange` that assigns. A list whose length varies is converted too, since `Select` picks native for long lists itself.
- A `<select>` that relies on `<optgroup>` stays native; list each such site in the report.

- [ ] **Step 1: Tests.** For each converted component, change its existing tests that drive the select through `fireEvent.change` to open the listbox and pick the option (a small helper in each test file is fine); add one assertion per component that the control renders as a listbox button for its usual option count.
- [ ] **Step 2: Run** each touched package's tests before the code change. Expected: the changed tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2, G9, and every e2e spec that selects an option in these components (the Grep tool over `src/client/shell/e2e` for `selectOption` and the touched test ids; switch them to clicking the listbox) after `pnpm --filter @shadowcat/shell e2e:build`. Expected: PASS.
- [ ] **Step 5: Check none is left.** The Grep tool over `src/` for `<select` in `.svelte` files: every remaining hit is inside `Select.svelte` (its native branch) or an `<optgroup>` site; list each `<optgroup>` site in the report.
- [ ] **Step 6: Live check** (G14): World Settings Combat category with a dropdown open, both sizes, `select-world.png`; an actor sheet dropdown open, `select-sheet.png`.
- [ ] **Step 7: Commit** `feat(ui): use the app dropdown for short lists in world settings, combat, assets and sheets`.

### Task 57: Apply the approved setting labels (waits for Task 23's approval)

Item 25 follow-up: apply the owner-approved list of short labels and options. Starts only after the owner has approved `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/setting-labels.md`, including its "Added after this draft" section. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell`.

**Files:**
- Modify: `src/client/ui-kit/src/locales/en.ts` (the values only; keys stay, so mods and other locales keep working), and the settings components only where the approved list changes an option set's order or the category a setting sits in
- Modify (crowding re-check, Step 5 only): the style block of a settings component the re-check names (spacing tokens only)
- Test: every test and e2e spec that asserts an old label text (the Grep tool over `src/` for each old text)

- [ ] **Step 1:** For each approved row, change the `en.ts` value. Where the owner changed a row in the file, use the owner's text exactly.
- [ ] **Step 2:** Update each test that asserts an old text to the new one; this change is the test change (G8: assert the form the package's tests use).
- [ ] **Step 3: Run** `pnpm -r test` and `pnpm -r typecheck`, then `pnpm lint:aria-labels`, then the e2e specs whose files changed (after `e2e:build`). Expected: all pass.
- [ ] **Step 4: Live check** (G14): User Settings and World Settings "All settings" at both sizes, `labels-user.png`, `labels-world.png`. Expected: every visible label matches the approved list.
- [ ] **Step 5: Crowding re-check** (only if Task 59 is already committed; if it is not, skip this step, because Task 59 will probe the new labels). New label lengths can crowd the panels Task 59 cleared. Copy `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/task-59/check.spec.ts` and its `pw.config.ts` into `runs/decisions/task-57/`, keep only User Settings, World Settings and any other panel whose text the approved list changed, and run it (G14 step 4, iPad profile). Expected: its `crowding.json` lists no pair of hit rectangles overlapping by more than 8px in both directions. For each pair it lists, raise the gap between the two controls in that component's own style block (spacing tokens only) and re-run until none is listed; then re-run Step 3's `pnpm -r test` for the touched packages.
- [ ] **Step 6: Commit** `feat(settings): apply the shortened setting labels`.

### Task 58: Act on verify run E (the two tablet stage bugs)

Item 43 A: re-run both bugs in the test browsers on the current build first; only if still seen, the owner tests on a real device with a checklist. The re-run and a diagnosis are done; read both first: `C:/Dev/Shadowcat/.superpowers/sdd/2026-11-25-ux-audit/task-ov-verify-run-e-findings.md` and `C:/Dev/Shadowcat/.superpowers/sdd/2026-11-25-ux-audit/task-item43-resize-diagnosis.md`. Results, Read from those files: "stage undrawn until the first tool click" NOT SEEN (drawn at load in 9 of 9 runs: 3 each on Chromium 1920x1080, WebKit Android tablet 800x1280 and WebKit iPad 834x1194). "Stage blank after a 10px resize on iPad WebKit" is a Playwright-WebKit screenshot fault, not an app fault: a 15-line page with no Shadowcat code reproduces it; the WebGL context is not lost; the redraw happens; `readPixels` shows the map while the screenshot is blank; Chromium shows it 0 of 6. "Rolled 3D die stays on screen" NOT SEEN (already in `CLOSED_BUGS.md`). So no app change is made and no new open bug is recorded. Skills: `shadowcat-codebase:shadowcat-codebase-core`, `shadowcat-codebase:shadowcat-codebase-scene-rendering`.

**Files:**
- Modify: `docs/OPEN_BUGS.md`, `docs/CLOSED_BUGS.md`
- Modify (e2e and walk guidance, in the plugin checkout, a separate repository): `C:/Users/emper/.claude/skills/shadowcat-codebase/skills/shadowcat-codebase-scene-rendering/references/client-render-engine.md`
- Create: `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/ipad-resize-check.md`

- [ ] **Step 1: Close the first bug.** Move "Stage — the map and tokens stay undrawn until the first tool click" from `OPEN_BUGS.md` to `CLOSED_BUGS.md`, with its resolution: fixed by the redraw-on-texture-load change in `RenderEngine` (commit `5eaed073`, "Redraw the stage when a texture finishes loading after the first frame"; name the commit in the tracking file only), confirmed by run E drawn at load in 9 of 9 runs on the three profiles above (spec `runs/verify-e/ve.spec.ts`, Measured). Add one line for the resize blank the old entry also named: a Playwright-WebKit screenshot fault, not a product bug (Measured: the diagnosis file above, with its standalone repro); not checked on a real iPad. Record no new open bug for it.
- [ ] **Step 2: Write the owner's one-item check** in `ipad-resize-check.md`, in plain words, under 120 words: on a real iPad in Safari, join the world over the LAN and wait until the map shows; rotate the iPad to landscape and back (or open Split View and close it); write "drawn" or "blank"; if blank, take a photo of the screen. Say in one line why: the test browser loses the picture after a resize, and only a real iPad shows whether real users would see it.
- [ ] **Step 3: Add the e2e and walk note.** In `client-render-engine.md`, under its existing gotchas (or at the end if it has no such list), add one bullet: on the Playwright WebKit profile, never use a viewport resize followed by a screenshot as a "stage is drawn" check; that build captures a WebGL canvas as blank after its bitmap size changes, though the app drew it (`readPixels` shows the content). Use Chromium, or a fresh page load at the new size, or read pixels from the canvas. The bullet names no task, date or plan. Run `node scripts/check-skill-symbol-refs-cli.mjs` from `C:/Dev/Shadowcat`. Expected: 0 broken. Commit inside the plugin checkout (`git -C C:/Users/emper/.claude/skills/shadowcat-codebase commit -m "Note that WebKit test screenshots blank a resized WebGL canvas" -- skills/shadowcat-codebase-scene-rendering/references/client-render-engine.md`, ending the message with the attribution lines your session gives); do not push. Task 60's skill-diff review covers this edit.
- [ ] **Step 4: Commit** `docs: close the stale stage bug and record the WebKit resize blank as a test-browser fault` (the two docs files only).
- [ ] **Step 5: Report** the check file's path with the line "Owner real-iPad check: one item."

### Task 59: Crowding check on the finished panels

Item 12's second half: check each panel for crowding and overlap on touch screens. It runs here, after every task that rebuilds a panel (Tasks 18 to 21, 24, 26, 29, 42 to 48) and after Task 7's shared 44px rule, so the check sees the final layouts. Task 57 (the approved setting labels) also changes text on the settings panels: run this task after Task 57 when Task 57 is committed; if Task 57 is still waiting for the owner, run this task now, and Task 57's Step 5 re-runs this probe on the panels it changes. Skill: `shadowcat-codebase:shadowcat-codebase-client-shell` (read its `references/buttons-motion-and-touch-styling.md` first).

**Files:**
- Modify: the style block of each component the probe names (spacing tokens only)
- Create (live-check files, outside the repo): `check.spec.ts` and `pw.config.ts` in `C:/Users/emper/.claude/projects/C--Dev-Shadowcat/campaign/ux-audit/runs/decisions/task-59/` (G14)

**Interfaces:**
- Consumes: Task 7's shared hit-area rule; the panels as the earlier tasks left them.
- Hit rectangle of a control: its bounding box grown to at least 44x44 CSS px around its centre (the area Task 7's rule makes tappable).

- [ ] **Step 1: Probe** (G14, iPad profile only). The probe opens, one after another, User Settings, World Settings, Modules, Actors, Combat, Chat, Assets, Scenes, Notes, Tables, the Options panel and the Inspector, and for every visible control computes its hit rectangle. Save `crowding.json` listing each pair of hit rectangles that overlap by more than 8px in both directions, with each control's accessible name and its panel. Screenshot each panel, `<panel>.png`.
- [ ] **Step 2: Fix crowding.** For each overlapping pair, raise the gap between the two controls in that component's own style block (spacing tokens only) until the pair leaves the list. Re-run Step 1. Expected: `crowding.json` lists no pair; the screenshots show no control drawn larger than before.
- [ ] **Step 3: Run** G9 for every package touched and `e2e/base-controls.spec.ts` (after `e2e:build`). Expected: PASS.
- [ ] **Step 4: Commit** `fix(ui): space crowded controls so touch hit areas do not overlap`. Record the final clean `crowding.json` result (pair count 0) in the report.

### Task 60: Finish: tracking files, skills, graph and the full gate

The last step before the re-audit. Skill: `shadowcat-codebase:shadowcat-codebase-core`.

**Files:**
- Modify: `docs/OPEN_BUGS.md`, `docs/CLOSED_BUGS.md`, `docs/TODO.md`, `docs/HISTORY.md`, `docs/PLAN.md`, `docs/POST_WORK_FINDINGS.md`
- Modify: the codebase skills under `C:/Users/emper/.claude/skills/shadowcat-codebase/skills/` that the work changed (at least `shadowcat-codebase-client-shell`, `-panels`, `-scene-rendering`, `-actors-tokens`, `-combat`, `-chat`, `-assets`, `-documents-permissions`, `-sheets`, `-realtime-sync`, `-server-ops`; each one only where a seam, invariant or gotcha changed)

- [ ] **Step 1: Tracking files.** `OPEN_BUGS.md`: every bug this plan fixed is moved to `CLOSED_BUGS.md` with its resolution (the tasks' reports name them); any new bug a task found and did not fix is added. `TODO.md`: drop the entries the plan finished (the 44px override block, fonts if Task 9 did them), add each deferral a task logged. `HISTORY.md`: one entry for this work (what shipped, by area). `PLAN.md`: move finished items to Completed. `POST_WORK_FINDINGS.md`: anomalies the tasks reported.
- [ ] **Step 2: Skill update gate.** For each skill above, edit its Key files, Hard invariants and Gotchas where this work changed them (for example: the inspector contract and placement `group`/`startClosed`; tabs collapsing to icons and the header action slot; the dockview patch and its re-apply rule; `SheetMeta.defaultSize`; owner token controls; walls visible and the wall egress rule; the reveal timeout; the round-step intents and their GM-only rule; the admin password floor; `SceneInteraction.requestTool` and the one GM-only tool list `GM_ONLY_TOOLS`; `SceneToolHost.fitToVisible` and the edge arrows reading `ctx.stageView`; `effectiveTokenId`; `AppContext.settingsNav`). Say for each skill whether it needed a change. Dispatch `shadowcat-codebase:shadowcat-spec-reviewer` on the skill diff (the dispatcher does this). Run `node scripts/check-skill-symbol-refs-cli.mjs` and `node scripts/check-skill-api-refs-cli.mjs` from `C:/Dev/Shadowcat`. Expected: 0 broken. Commit the skill edits inside the plugin checkout (a separate repository); do not push it.
- [ ] **Step 3: Graph.** Run `graphify update .` from `C:/Dev/Shadowcat`. Expected: exit 0.
- [ ] **Step 4: Full gate.** Run `pnpm gate:commit`, then `CARGO_BUILD_JOBS=6 pnpm gate:push` (it needs ffmpeg with libvorbis and ffprobe, Python, NumPy and SciPy installed). Expected: both exit 0. A failure is fixed at its cause and the gate re-run.
- [ ] **Step 5: Commit** the tracking files: `docs: record the UX audit decisions work`. No push.

---

## Revision 1

Changes made after the plan review (`.superpowers/sdd/2026-11-25-ux-audit/task-decisions-plan-review.md`, verdict FAIL) and the dispatcher's rulings on it.

- I1 (no seam to activate a tool from another module): Task 30 adds `SceneInteraction.requestTool(id)` and `onToolRequest(handler)` on the `ctx.scene` bridge, answered by `ToolController#requestTool`; the scene browser's "Levels…" entry and Task 39's "Edit grid" button use it; listed in Public API, Files and the index.
- I2 (Fit and edge arrows need host methods): Task 31 adds `SceneToolHost.fitToVisible`, `offscreenTokens` and `onViewChange`, the bridge forwarding, the `fakeSceneHost` defaults and every literal test host; arrows track a player's own tokens and the GM's selected tokens, asked as new Question 18 and built that way unless the owner says otherwise.
- I3 (skip-link test contradicted the files): the ids live in the modules that own the regions (`Stage.svelte`, `ChatPanel.svelte`; `sc-panels` on Layout's own cell); a link renders only while its target exists; the Layout test covers only its own target, and an e2e test covers all three.
- I4 (`TokenSelection.effective` had no inputs): replaced by pure `effectiveTokenId(input)` and `effectiveTokenFor(ctx)` in ui-kit, over `ownedTokenIds` (Task 31, moved from the rail's own derivation); consumers and files named; pan-to-owned is no longer listed as a consumer, since it does not read the selection.
- I5 (unnamed workspace dependency; G1 count wrong): Tasks 28, 42 and 48 add `@shadowcat/module-settings` to package.json, the manifest `requires`, the lockfile and the `defaultModuleOrder` test; Task 43 reuses Task 42's; G1 now lists every dependency the plan adds, including Task 9's fonts. Task 40 needs none (its row is a game-settings component, not `registerSetting`).
- I6 (round commands, Security, deep link): the two server round commands stay (a server-owned round step cannot race another client); Task 46 is marked Security, states the GM-only rule in `combat::authorize` (no owner path, even with owner-may-end turns) and tests the refusal for a player and for the turn's owner on both commands; Question 7c is reworded; Task 21 adds the category deep link (`AppContext.settingsNav`, `SettingsLayout.requestedCategory`), which Task 46 consumes.
- I7 (Layouts group dropped by Task 18): Task 18 consumes Task 17's "Layouts" group and keeps it last, after the ungrouped panels, with a test.
- I8 (crowding checked before the panels are rebuilt): Task 7 keeps only the shared 44px rule; the probe and fixes move to new Task 59, after every panel task; the old Task 59 is now Task 60.
- M1: covered by I2 and Question 18.
- M2: Task 26 names `src/client/ui-kit/src/ConditionTogglePalette.svelte`, its ui-kit test command, and the ui-kit component change in the index.
- M3: Task 45 reads `TableDrawSegment` in `src/client/core/src/chat-docs.ts` and treats an empty `table_name` as "Table".
- M4: Task 40's audio row writes the whole `/engine/session` block, as `writeSession` does, with a test for a world that has no session block.
- M5: Task 50 drops the "No assets yet." / Upload state the log does not ask for.
- M6: Task 8 adds `CONTRAST_PAIRINGS` entries (the list the theme editor's warnings and the built-in audit share) instead of a parallel assertion, and pins `border-field` in `colorThemeTokenNames()`.
- M7: Task 9 states that only its font steps wait for Question 3.
- M8: Task 14 drops the launcher change the log does not ask for.
- M9: Task 54 names the baseline's source (31 stops, `owner-decision-batch.md` item 38), measures the same way, and asserts at most 15.
- M10: Task 48's picture path is `runs/verify-b/shots/`.
- M11 and Question 16: Task 58 closes the "undrawn until first tool click" bug (drawn at load 9 of 9), records the resize blank as a Playwright-WebKit screenshot fault with no new open bug, writes a one-item real-iPad check, and adds the WebKit resize-screenshot note to the scene-rendering skill and to G14. Question 16 is removed; its number stays empty so other numbers do not shift.
- Still waiting for the owner: Questions 1 (grid: Tasks 37 to 39), 3 (fonts: Task 9 Steps 4 and 5), 4 (clipboard gate seam: Task 4 Step 5, Task 51), 15 (short config admin password: Task 53) and 17 (Levels editor move: Task 30, and Task 39 through its seam). Each is marked "waits" in the Questions list and in its task.

## Revision 2

Changes made after the re-review (`.superpowers/sdd/2026-11-25-ux-audit/task-decisions-plan-rereview-1.md`, verdict FAIL) and the dispatcher's rulings on it. Task numbers stay; new tasks carry letters.

- N1 (Task 4's ungated parts were held behind Question 4): Task 4 is split. Task 4a (`EmptyState`, `LiveRegion`) runs now; Tasks 50 and 52 consume it. Task 4b (`copyText` and the secure-context gate seam, one commit, because `lint:secure-context` is in the commit tier per `scripts/gates.toml`) waits for Question 4; Task 51 consumes it. G1, Question 4, the Coverage rows for items 32, 33 and 46, and the index name 4a or 4b.
- N2 (render cannot `?raw`-import a Phosphor SVG): Read: `src/client/render/tsconfig.json` loads no types, its package.json has no Phosphor or Vite dependency, and `@phosphor-icons/core` is installed only under `src/client/ui-kit/node_modules` (`vite` is a root dev dependency, so `vite/client` types would resolve, but the Phosphor package would not). Task 32 now holds the icon as the string constant `DEFAULT_TOKEN_ART_SVG` with its MIT licence named in the comment, exported from `@shadowcat/render`, and a new ui-kit test (`defaultTokenArt.test.ts`) pins it to the installed `user.svg`. No dependency or tsconfig change; `@phosphor-icons/core` in render is removed from G1 and the index.
- N3 (Task 39 hung on Question 17 through Task 30's seam): the seam moves into new ungated Task 29a (bridge `requestTool`/`onToolRequest`, `ToolController#requestTool`, the rail's handler registration, tests and docs, built and tested with today's `wall` tool). Task 30 consumes it and adds only `levels`; Task 39 consumes it and states that it does not wait for Question 17; Question 17 says the same.
- M1 (two GM-only definitions): Task 29a lifts the rail's `gmOnly` flags into `GM_ONLY_TOOLS` and `toolAllowed(id, role)` in the scene-tools controller; the rail's `visibleTools` and `requestTool` both read it; Tasks 30 and 39 add `levels` and `grid` to it only. The controller test loops over every id in the set for a player.
- M2: Task 46 lists `src/server/src/ws/conn.rs` and says the two variants join its combat-intent routing match.
- M3: Task 59 runs after Task 57 when Task 57 has landed; otherwise Task 57's new Step 5 re-runs Task 59's probe on the settings panels whose text it changed.
- M4: Question 18 says it does not wait and that a GM with nothing selected sees no arrows; Task 31 says it builds the recommendation.
- M5: "Decisions made while planning" now lists `SceneInteraction.requestTool`/`onToolRequest`, `GM_ONLY_TOOLS`, `AppContext.settingsNav`, the `stageView` reuse for arrows and the render icon constant.
- M6: Task 31 reuses `ctx.stageView` (camera) with `resolveTokenBox` and the token documents, as `BubbleOverlay` does. `SceneToolHost` gains only `fitToVisible`; `offscreenTokens`, `onViewChange` and `OffscreenToken` are dropped. The arrow geometry is a pure scene-tools function, `edgeArrows`, with its own tests.
- M7: Task 31's literal-host list drops `ToolRail.test.ts` (it uses `fakeSceneHost`) and says the `token-animator.test.ts` hit is a test title.
- M8: Task 31 says the rail maps `ownedTokenIds` back to documents with `ctx.documents.get` for pan-to-owned.
- M9: Question 3 names `@fontsource/lato` and `@fontsource/open-sans` and says a yes covers both; Task 9 no longer claims a standing approval.
- M10: Task 40's Files no longer list `scene.rs`.
- Still waiting for the owner (this list replaces Revision 1's): Questions 1 (grid: Tasks 37 to 39), 3 (fonts: Task 9 Steps 4 and 5), 4 (clipboard: Tasks 4b and 51), 15 (short config admin password: Task 53) and 17 (Levels editor move: Task 30 only). Question 18 does not wait.

## Owner answers (2026-11-28)

Answered after Revision 2; these override the "waits" markers on the matching tasks:
- Question 3 (fonts): yes — switch to Lato and Open Sans now (@fontsource/lato, @fontsource/open-sans). Task 9 runs whole.
- Question 4 (clipboard seam): yes — Task 4b and Task 51 run.
- Question 15 (short config-file admin password): A — the server refuses to start with a clear message. Task 53 runs as written.
- Question 17 (Levels editor moves to scene-tools): yes — Task 30 runs.
- Question 1 (grid): the owner will do the design walkthrough when Task 37's material is ready. Tasks 38 and 39 still wait for that walkthrough.
- Questions 2, 5-14, 18: not objected to; built as recommended.

## Model/Effort directives

Loop owner: sdd-dispatcher (parallel-subagent-development, owner request 2026-11-29). Builders and reviewers are the project's own agents (shadowcat-codebase:shadowcat-coder, the spec-reviewer + code-reviewer pair); never pass model or effort.

## Buddy-check directives

No buddy checks (owner, 2026-11-29). Standing rule: the security tasks — Task 53 (admin password rules), Task 46 (GM-only round commands), Task 33 (wall geometry not sent to players) — are each reviewed alone on landing by shadowcat-codebase:shadowcat-code-reviewer-opus and shadowcat-codebase:shadowcat-spec-reviewer-opus, instead of a group review. Any other task showing high-risk signals gets the same.

## Shared resources (parallel run)

One holder at a time for "heavy job": any cargo build or test, pnpm build, typecheck across many packages, vitest suite runs, e2e runs and browser probes (owner rule: one heavy job at a time; full builds have run out of memory). Builders do all edits first, then queue for the heavy job. Up to 4 builder lanes at once.
