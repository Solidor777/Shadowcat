# Observations: rest-backups on desktop-ipad

Paths are relative to docs/ux-audit/. Reviewed as GM only (one role folder per profile). Skills loaded: ux-foundation, web-ux-design, ui-design-craft.

## Run facts
- desktop-1920: Chromium, not emulated, outcome complete, floorMs 4.55. Steps 1-7 ok; step 8 create-backup blocked ("offscreen: button.svelte-180kttk is outside the visible area"); steps 9-12 skipped as dependents. Run note: "open-backups: no such control; the backups section is always shown inside the settings panel". Source: media/before/rest-backups/desktop-1920/gm/run.json
- ipad-landscape: WebKit, EMULATED (touch emulation, not a real iPad), outcome complete, floorMs 11.93. Same step outcomes and same notes. Keyboard estimate covered=false on steps 2 and 3. Source: media/before/rest-backups/ipad-landscape/gm/run.json
- Timings (feedbackMs minus floor), desktop / iPad: open-app 293 / 286; enter-world 569 / 700; open-launcher 51 / 212; open-settings 81 / 170. No step exceeds 1 s. Only steps 1-7 were exercised; the backup create, restore and delete actions were never reached, so no backup action has any timing evidence.
- Screenshots viewed: step 05, 07, 08, 12 on both profiles (08 and 12 are visually identical to 07 on both). Steps 01-04, 06, 09-11 and the keyboard images were not opened (see UNREACHED).

## Strengths
- S1. The settings panel opens in 81 ms on desktop and 170 ms on iPad (about 0.1-0.2 s above floor), which feels instant. Evidence: media/before/rest-backups/desktop-1920/gm/run.json step 07 feedbackMs 81; media/before/rest-backups/ipad-landscape/gm/run.json step 07 feedbackMs 170.
- S2. The Settings panel docks beside chat without covering the map; the heading, role line and Language/Theme labels are legible with good contrast on the dark theme. Evidence: media/before/rest-backups/desktop-1920/gm/07-open-settings.png (step 07).
- S3. The iPad layout keeps the same arrangement as desktop, with controls at tablet-friendly sizes (blue "New custom theme" button about 44 px tall, larger radios and selects than on desktop). Evidence: media/before/rest-backups/ipad-landscape/gm/07-open-settings.png (step 07).
- S4. The login and enter-world steps give feedback within 0.1-0.7 s with no layout shift on iPad (layoutShift 0). Evidence: media/before/rest-backups/ipad-landscape/gm/run.json steps 02-05.

## Problems

### O1. The Backups section cannot be reached: the Settings panel does not scroll
- Profiles: desktop-1920, ipad-landscape
- Severity: Blocker (a GM cannot create, restore or delete a backup through the panel as laid out; per the controller's measured facts docked panels do not scroll)
- Dimension: flow
- Observed: the Settings panel shows Role, Language, Theme, New custom theme and Performance, then is cut off at the panel bottom edge (desktop: the "Antialiasing" row is sliced at the status bar; iPad: the Performance radios are cut mid-circle). Nothing in the visible area indicates more content or a scrollbar. The create-backup target was reported offscreen and the step was blocked. Steps 08-12 are identical to step 07, so nothing about backups ever appears.
- Evidence: media/before/rest-backups/desktop-1920/gm/07-open-settings.png (step 07), media/before/rest-backups/desktop-1920/gm/08-create-backup.png (step 08), media/before/rest-backups/desktop-1920/gm/12-confirm-delete-backup.png (step 12), media/before/rest-backups/desktop-1920/gm/run.json step 08 notes; media/before/rest-backups/ipad-landscape/gm/07-open-settings.png (step 07), media/before/rest-backups/ipad-landscape/gm/08-create-backup.png (step 08), media/before/rest-backups/ipad-landscape/gm/run.json step 08 notes.
- Cause (inferred from source): the dock group clips with overflow hidden and the panel content is not a scroll container (controller probe: wheel changed no scrollTop at 1920 and 1366). The backups UI lives in src/modules/settings/src/BackupManager.svelte, a section inside the settings panel (per run note).
- Fix size: small if the panel body becomes a scroll container (stays inside one component, structure kept: "a missing ... state"); the broader dock-clip behaviour is shared with Actors and Audio panels. Rule matched: small, scroll container inside one panel.
- Suggested change: make the settings panel body scroll (overflow auto, min-height 0 in the dock content) with a visible scrollbar. Consider a sticky in-panel section nav (Display, Performance, Backups) so a deep section is reachable without long scrolling.

### O2. Settings panel is squeezed into the lower half of the right column under an empty chat
- Profiles: desktop-1920, ipad-landscape
- Severity: Major
- Dimension: rendered
- Observed: opening Settings splits the right column; the Chat panel keeps about 500 px of empty space (no messages) while Settings gets about 500 px (desktop, 545-1048) or about 380 px (iPad, 422-802) of a very long form. The empty chat gets as much height as the form that needs more.
- Evidence: media/before/rest-backups/desktop-1920/gm/07-open-settings.png (step 07); media/before/rest-backups/ipad-landscape/gm/07-open-settings.png (step 07).
- Cause (inferred from source): default dock arrangement places new panels in the existing right-hand group, splitting it.
- Fix size: Big (changing default panel arrangement). Rule matched: "changing panel layout or default arrangement".
- Suggested change: give new panels the larger share, or open Settings as a floating or full-height panel; or allow the splitter to be dragged (not verified here whether it is).

### O3. No cue that the settings content continues below the fold
- Profiles: desktop-1920, ipad-landscape
- Severity: Major
- Dimension: rendered
- Observed: the last visible row is clipped mid-line ("Antialiasing" on desktop, radio circles on iPad) with no scrollbar, fade or "more" cue. A user cannot know a Backups section exists (hurts discoverability).
- Evidence: media/before/rest-backups/desktop-1920/gm/07-open-settings.png (step 07); media/before/rest-backups/ipad-landscape/gm/07-open-settings.png (step 07).
- Fix size: small (a scroll shadow or scrollbar, one component). Rule matched: small, inside one component.
- Suggested change: visible scrollbar plus a section index at the top of Settings.

### O4. Settings form has weak hierarchy and unstyled native controls on desktop
- Profiles: desktop-1920
- Severity: Minor
- Dimension: rendered
- Observed: Language and Theme render as small native selects (about 20 px high) next to their labels, versus the large blue "New custom theme" button; the render-scale slider shows its value "1.00" detached to the right. Heading "Settings" repeats the tab title "Settings" directly above it.
- Evidence: media/before/rest-backups/desktop-1920/gm/07-open-settings.png (step 07).
- Fix size: small (spacing, size, existing theme tokens). Rule matched: small, spacing/size inside one screen.
- Suggested change: use one control height for selects and buttons, drop the duplicate heading, group rows in labelled sections with consistent spacing.

### O5. Small touch targets on iPad in the left tool rail and selects
- Profiles: ipad-landscape
- Severity: Minor
- Dimension: tablet
- Observed: the Language select (about 40 x 24 px) and the panel kebab "⋮" menu glyphs are small; the Settings tab strip is about 40 px tall. Tablet result is from emulated touch, not a real device.
- Evidence: media/before/rest-backups/ipad-landscape/gm/07-open-settings.png (step 07).
- Fix size: small (touch target size). Rule matched: small, touch target size.
- Suggested change: raise tap area to at least 44 px for selects and the panel menu on coarse pointers.

### O6. Left tool rail truncates labels
- Profiles: desktop-1920
- Severity: Polish
- Dimension: rendered
- Observed: "Select / Move", "Meas", "Temp", "Regio", "Cente on my token" are cut or wrapped inside a rail only about 50 px wide. Not specific to backups but visible on this flow's screens.
- Evidence: media/before/rest-backups/desktop-1920/gm/05-enter-world.png (step 05), media/before/rest-backups/desktop-1920/gm/07-open-settings.png (step 07).
- Fix size: small (text, size). Rule matched: small, labels/size.
- Suggested change: icons with tooltips, or a wider rail.

### O7. Layout shift at app open on desktop
- Profiles: desktop-1920
- Severity: Polish
- Dimension: responsiveness
- Observed: layoutShift 0.033 at step 1 (under the 0.1 "good" threshold). Not visible in the opened screenshots.
- Evidence: media/before/rest-backups/desktop-1920/gm/run.json step 01 layoutShift.
- Fix size: small.
- Suggested change: none required; monitor.

### O8. Backup action feedback, confirmation and empty states could not be judged
- Profiles: both
- Severity: not rated (no evidence)
- Dimension: flow
- Observed: because of O1 no screenshot shows the backup list, the create progress notification, the restore confirmation or the delete confirmation. Source suggests a progress toast, a restore confirmation with "Restore and stop" and a cancel button (BackupManager.svelte lines 86 and 121-125, read via grep only). These are unverified on screen.
- Evidence: media/before/rest-backups/desktop-1920/gm/12-confirm-delete-backup.png (step 12, identical to step 07), media/before/rest-backups/ipad-landscape/gm/12-confirm-delete-backup.png (step 12).
- Suggested change: re-run after O1 is fixed or after the harness scrolls.

## Functional bugs
None observed.

## Harness issues
- Step 08 create-backup, both profiles: the script targeted button.svelte-180kttk, which was offscreen; this is a UI cause (O1), not a script error. The scripted selector is a generated Svelte class hash, which is brittle; a data-testid would be sturdier.
- Steps 09-12, both profiles: skipped as dependents of step 08; screenshots are repeats of step 07 and carry no new information.
- Run note on both: "open-backups: no such control" is correct, there is no separate backups entry point; this is not a harness fault but it means the flow has no discoverable path to backups (see O3).
- iPad: WebKit cannot scroll in this tool, so even if the panel scrolled, a scroll step could not be exercised there.

## UNREACHED
- Screenshots 01-04, 06, 09-11 on both profiles and the three keyboard images (02 and 03 keyboard, covered=false so not required) were not opened. video.webm not watched.
- Source read only via a grep of BackupManager.svelte; settings panel markup and styles were not read.

## Decisions
- Rated O1 Blocker because the flow's core actions cannot be reached, relying on the controller's measured no-scroll fact.
- Did not attribute the blocked step to the harness since the screenshots show the clipped panel.
- Left O8 unrated rather than guessing.
- Included O6 though not backups-specific, because it appears on this flow's screens.
