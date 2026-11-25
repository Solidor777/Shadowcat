# UX audit and fix-up: design

Date: 2026-11-25. Status: approved by the owner 2026-11-25.

## Intent

The owner wants Shadowcat to feel smooth, quick to respond, and easy to use. UX designer agents examine two things: the user flows (steps, dead ends, feedback, recovery) and the rendered output (what each screen actually looks like). They report what is good and what should improve. Small problems are then fixed directly, and big ones go to the owner as proposals.

## Who it serves

- **GMs and players on desktop.** This is the first priority and gets the full audit: every flow, with mouse and keyboard.
- **GMs and players on tablets.** High priority, but second. The tablet audit covers touch targets, touch-only input (no hover, no right-click, no keyboard shortcuts), both orientations, and the on-screen keyboard covering inputs.
- **Phones are not audited.** Phone use is not expected. Fixes must still keep the phone basics the project rules require (a responsive viewport, layouts that reflow). The audit does no other phone work.

## Goals

1. Every flow listed under "Flows" is walked by a script and captured on video and in screenshots, on desktop and tablet.
2. Each flow gets a findings section: what is good, what is wrong, a severity for each problem, and a screenshot or video timestamp as evidence for every finding.
3. Small fixes are made, and big fixes are proposed to the owner (rules below).
4. The scripts are re-run after the fixes, and the report shows each fixed finding before and after.
5. The scripts stay in the repo and can be re-run on demand.

## Non-goals

- Phone layouts beyond what the project rules already require.
- New features. A finding that needs a missing feature is a big-fix proposal, not a build.
- A full accessibility (WCAG) audit with screen-reader testing. Contrast, keyboard reachability and focus visibility are in scope, because they decide whether a screen is easy to use. *(Builder's call; the owner may widen this.)*
- Making the walk-through scripts a required gate. They are not added to `scripts/gates.toml`, `ci.yml`, `gate:commit` or `gate:push`.

## Anti-goals (failure even if the work technically completes)

- A finding "fixed" by changing the script instead of the UI.
- A big change (layout, flow, panel arrangement) landing without owner approval.
- A finding with no screenshot or video behind it, or a finding from code reading alone that is stated as if it were observed on screen.
- A fix that breaks the module and contribution surface mods depend on.

## Approaches considered

1. **Scripted walk-throughs (chosen).** Playwright scripts play each flow like a user, with clicks and taps at screen coordinates. They record video and take a screenshot at each step. UX agents review the captures together with the source. These runs can be repeated, so before-and-after comparison comes for free, and a control a script cannot reach is a finding in itself. The cost: the scripts are new tooling, and a script only follows paths its author knew about.
2. **Live exploration.** Agents drive a real browser and explore freely. This is closest to a first-time user, but runs cannot be repeated, video is awkward to capture, and most agent types have no browser access. Not chosen. The owner also declined a live pass ahead of each script.
3. **Code reading plus existing e2e screenshots.** Dropped, because it cannot show what actually renders.

## Decided by the owner

- Scripted walk-throughs (approach 1), with no live exploration pass.
- Desktop first, tablet second, no phone audit.
- Fix policy: agents make small fixes directly. Each big fix goes to the owner as a short proposal with screenshots, and the owner approves, changes or skips it.
- The report includes screenshots or videos.
- The scripts are kept in the repo as an optional suite: never deleted, and never a required step.

## Design

### Capture setup *(builder's calls unless stated)*

- **Location.** Scripts go in `src/client/shell/ux-walk/`, with their own Playwright config, so the default `playwright test` (`testDir: ./e2e`) never picks them up. They run with one command, for example `pnpm --filter @shadowcat/shell ux:walk`, plus an option to run a single flow.
- **Gates still apply.** The files live under `src/`, so every tree-wide lint gate applies to them (docs, comments, file size, typecheck, ESLint). Only *running* them is optional.
- **Server and world.** Reuse the e2e harness: the `e2e:build` bundle and binary, the `fixtures.ts` login and account helpers, and the existing server start-up. A deterministic, obviously synthetic seed world: one GM, two players, at least one scene with a map, tokens, actors with sheets, a note, a rollable table and a playlist. All art and audio must be synthetic or generated (IP rule). Reuse `e2e-fixtures/` where it fits; the audio playlist fixtures there already exist for the `audio` and `sheet-playlist` modules. Flow 1 (first run) needs a fresh, empty server for each run, the way the existing `onboarding` Playwright project starts its own server. Flows 2 to 7 start from the seeded world, built through the server API before the flow begins, so any single flow can run on its own. *(Builder's call.)*
- **Viewports.**
  - Desktop: Chromium at 1920×1080 and 1366×768.
  - Tablet: an iPad profile on WebKit (iPad Safari is the main tablet browser), portrait and landscape, with touch on. Also an Android tablet profile on Chromium.
- **Input.** Clicks and taps go through the browser's pointer pipeline at screen coordinates (`page.mouse`, `page.touchscreen`). No `force: true`, no `dispatchEvent`, and no `element.click()` in `evaluate` (owner rule). Unverified: Playwright may not offer touch *drags* on WebKit. If it can't, the builder drives touch drags on the Chromium tablet profile, and the report marks drags not exercised on iPad.
- **Capture.** Video for each run. A named screenshot after each step. A timing log of input-to-feedback for each step.
- **WebKit on Windows.** Playwright's WebKit build is not real iPad Safari. The report labels tablet results as emulated. If WebKit is unavailable or unreliable on the machine running the suite, the run falls back to Chromium touch emulation and says so in the report. *(Builder's call.)*
- **Matrix.** Flows 1 to 6 run on every profile: both desktop sizes, iPad portrait and landscape, and the Android tablet. Flow 7 runs at desktop 1920×1080 and iPad landscape only. *(Builder's call.)*
- **Unreachable controls.** When a coordinate click or tap misses, the script records what element sits at that point. If another part of the UI covers the control, or it is off-screen with no way to scroll to it, that is a finding. If the script aimed badly (wrong coordinate, a wait that was too short), fix the script. A script change is legitimate only when it leaves the user's path unchanged, with the same steps and the same controls. *(Builder's call.)*
- **Media location (owner's decision).** One compressed screenshot (WebP) per finding is committed under `docs/ux-audit/screenshots/`, including the before and after pairs, so the report reads correctly from any checkout. The before screenshots cannot be recreated once a fix lands. Videos and the full per-step screenshots go in `docs/ux-audit/media/`, which is gitignored and regenerated by the scripts.

### Flows (audit order)

GM flows first, then player flows, then the rest.

1. **GM: first run and world setup.** First login, onboarding, creating a world, inviting or seating players.
2. **GM: scene prep.** Creating a scene, setting the map, grid, walls, regions and lights, placing actors as tokens from the actor and asset browsers.
3. **GM: running a session.** Activating a scene, moving tokens, fog and vision, pinging, chat and dice, the combat tracker (start, turn order, next turn, end), audio playlists, pausing the session.
4. **Player: joining.** Accepting an invite or logging in, and landing in the world.
5. **Player: finding their character.** Locating and opening their actor sheet and finding their token on the scene.
6. **Player: acting in play.** Moving their token, rolling from the sheet and from chat, taking a combat turn, reading notes the GM presents.
7. **The rest.** Notes, rollable tables, asset management, game and user settings, panel layout and arrangement, keybindings, backups.

The builder may split or merge flows to fit the scripts, as long as everything above is covered.

### What reviewers judge

For every flow and screen, on each viewport:

- **Flow.** Step count, dead ends, unclear labels, missing confirmation or undo, error messages and recovery, discoverability.
- **Rendered output.** Layout and alignment, spacing, hierarchy, contrast, truncation and overflow, consistency across modules, focus visibility.
- **Responsiveness.** Time from input to visible feedback, measured from the timing log. Reference thresholds: about 0.1 s feels instant, and about 1 s is the most a wait can take before it needs a progress indicator (Nielsen, *Usability Engineering*, 1993, ch. 5). Also flicker, layout shift, and missing loading or empty states.
- **Tablet.** Touch target size, hover-only or right-click-only controls, gestures, both orientations, and the on-screen keyboard covering inputs.
- **What is good.** Strengths are recorded too, so fixes don't erase them.

The reviewers load the project's UX skills (`ui-core:ux-foundation`, `web-ui:web-ux-design`, and `ui-core:ui-design-craft` for visual judgment) before judging.

### Severity

- **Blocker:** a user cannot finish the flow.
- **Major:** the user can finish, but with confusion, a wrong turn, or noticeable lag.
- **Minor:** friction that slows the user or looks off, with no wrong outcome.
- **Polish:** small visual or wording improvements.

### Small fix vs. big fix *(builder's call, the owner may adjust)*

- **Small (fixed directly):** changes within one screen or component that keep its structure. That means text and labels, spacing, size, color and contrast using existing theme tokens, focus order, touch target size, and adding a missing loading, empty, error or confirmation state.
- **Big (proposal to the owner first):** any of the following:
  - moving controls between screens or panels
  - adding or removing steps in a flow
  - changing the panel layout or the default arrangement
  - a new component or a new interaction pattern
  - changing behavior beyond feedback
  - touching a public module or contribution API
  - a theme-wide visual change
- **Functional bugs** found during the audit (crashes, wrong results) are logged in `docs/OPEN_BUGS.md` and go to the owner with the big-fix proposals. They are not fixed without asking.

Each big-fix proposal is short: the problem, its screenshots, the proposed change (with a text sketch or mockup), what it affects, and a recommendation. Proposals go to the owner in batches, one batch per flow group (GM, player, the rest).

### Report

- `docs/ux-audit/REPORT.md`, committed. One section per flow covering strengths, then findings sorted by severity. Each finding embeds its committed screenshot from `screenshots/` and links any video in `media/`, a small or big label, and a status (fixed, proposed, approved, skipped).
- A summary at the top: counts by severity and status, and the top issues.
- After the fixes, each fixed finding links its before and after screenshots.
- Big fixes the owner approves but defers go in `docs/TODO.md`.

### Work order *(builder's call)*

The work runs in three cycles: GM flows, then player flows, then the rest. Each cycle goes:

1. Audit the flows.
2. Make the small fixes.
3. Send the batch of big-fix proposals.

Work does not stop for owner answers. The next cycle's audit starts while the owner reviews the last batch. Approved big fixes land as they are approved. The after-fix re-run and the final report come last, once every approved fix has landed.

### Timing

Start after the current fix campaign (`options-batch-next`) merges, and branch from that merged result, so the audit runs on the code that will ship.

## Left to the builder

- Script structure, helper layout, the seed-world builder, and the exact device profiles.
- How flows are split across scripts and agents, and in what order fixes land.
- The report's exact table format.
- Agent routing follows the project instructions: `shadowcat-codebase:shadowcat-coder` writes scripts and fixes, the `shadowcat-spec-reviewer` and `shadowcat-code-reviewer` pair reviews fixes, and a read-only research agent writes each flow's findings from the captures.
