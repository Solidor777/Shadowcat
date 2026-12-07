# Observations: gm-session-table on ipad

Both profiles are emulated (Playwright WebKit touch emulation), not real iPads. Role: gm. Label: before. All timings are emulated-browser timings. Screenshots viewed: all 19 portrait steps and steps 5, 8, 10, 12, 15, 16, 17, 18, 19 plus the login and worlds screens by index in landscape (steps 1-4 and 6-7, 9, 11, 13-14 landscape were not opened; their portrait equivalents were). No *-keyboard.png was opened because no step has keyboard.covered true. Video not watched.

## Run facts

| | ipad-portrait (834x1194) | ipad-landscape (1194x834) |
|---|---|---|
| Engine | webkit, emulated: true | webkit, emulated: true |
| Outcome | complete | complete |
| floorMs | 6.08 | 6.74 |
| Steps | 19 (14 ok, 2 skipped, 2 blocked... see below) | 19 (same pattern) |

Both profiles: steps 11 (drag-hero-a) and 13 (clear-vision-view) skipped; step 12 (view-as-hero-a) and step 15 (ping-stage) blocked. Counting from run.json: 15 ok, 2 skipped, 2 blocked per profile.
- Step 11 note: "touch-drag not available on webkit" (tool limit, not a UI problem).
- Step 12 notes: "native picker emulated", "no-option: the select offers no option \"\"" (see Harness issues).
- Step 13 note: "depends on step \"view-as-hero-a\", which was blocked".
- Step 15 coveredBy: portrait "div.sc-dockview-panel-content", landscape "span.badge" (notes: "covered: cell (10,7) is covered by ...").
- Run notes (both): "move-with-keys: no such control; no arrow-key handler moves a token, so the step is left out"; "the chat:panel panel was already open; the launcher was not used"; "open-roll-details: no such control; the roll card has no details button, it shows the dice and the GM's recalculation buttons inline".
- scrolled false on every step; layoutShift 0 on every step (WebKit: layoutShift is Chromium-only, so 0 here means not measured, not proven stable); keyboard.covered false for all four type steps in both profiles (keyboard is an estimate; portrait keyboardTop 835.8, landscape 483.7).
- Responsiveness, feedbackMs minus floorMs: no step reaches 1 s. Largest: portrait enter-world 631 ms (step 5), type-chat-message 775 ms (step 16), type-roll 588 ms (step 18); landscape enter-world 646 ms (step 5), type-chat-message 577 ms (step 16), type-roll 421 ms (step 18). The type steps include the typing itself, so they are not UI lag. Enter-world at ~0.63 s is past instant but under the 1 s progress-indicator line. Scene activation 315 ms portrait / 250 ms landscape (step 8), tool taps 132-249 ms: fine. No loading state could be seen in the single screenshot per step.

## Strengths

- S1. Scene activation gives clear, immediate state change: the row badge flips "Viewing" to "Active", the map appears with a red scene border, and the Activate button greys out. Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/07-open-scene-browser.png (step 07) vs docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/08-activate-keep.png (step 08); timing 315 ms (landscape 250 ms, docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/08-activate-keep.png step 08).
- S2. Scene Browser row is well structured: thumbnail, name, status badge, and a plain hint "Viewing a scene other than the active one." with a "Follow active" recovery button. Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/07-open-scene-browser.png (step 07).
- S3. Active tool and selection are shown clearly: the chosen tool is filled blue ("Select / Move", "Ping") and the selected token turns olive with a yellow ring and a name label "Mock Hero A". Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/09-choose-select-tool.png (step 09), docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/10-select-hero-a.png (step 10), docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/14-choose-ping.png (step 14). Feedback 232-394 ms.
- S4. Launcher menu lists every panel with icon and label, single column, rows about 36 px tall. Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/06-open-launcher.png (step 06).
- S5. Focus is visible: blue ring on login fields and chat textarea, white ring on the "See all" select. Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/02-type-username.png (step 02), docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/12-view-as-hero-a.png (step 12), docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/16-type-chat-message.png (step 16).
- S6. Chat and dice round-trip is fast and legible: message and roll appear with author, time and channel chip; roll shows formula in monospace, large total, die chip. Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/19-send-roll.png (step 19); feedback 175-223 ms (send-message) and 158-183 ms (send-roll).
- S7. Landscape gives the composer a usable wide single-line field with Send state change (disabled grey to blue once text typed). Evidence: docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/15-ping-stage.png (step 15 shows grey Send) vs docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/16-type-chat-message.png (step 16 blue Send).
- S8. Login and worlds screens are clean, low-density and have large (about 40 px) fields and buttons. Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/02-type-username.png (step 02), docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/04-log-in.png (step 04).

## Problems

### O1. Chat message field collapses to a ~30 px column in portrait
- Profiles: ipad-portrait. Severity: Major. Dimension: rendered / tablet.
- Observed: In the composer the textarea is squeezed between the Myself, Roll mode selects and the @doc, Send buttons to about 30 px wide. The placeholder wraps as "Me / ssa", and the typed text "Synthetic session message." wraps to about 6 lines of 3-4 characters, stretching the row to ~140 px. "/roll 1d20+3" wraps to 3 lines. The user cannot read what they type.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/05-enter-world.png (step 05, placeholder), docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/16-type-chat-message.png (step 16), docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/18-type-roll.png (step 18).
- Timing: none relevant (775 ms at step 16 includes typing).
- Cause (inferred from source): the composer lays selects, field and buttons in one flex row with no wrapping or min-width for the textarea (not opened; unverified, see chat-composer module).
- Fix size: small (spacing/size inside one component; wrap the controls to a second row or give the field a min width).
- Suggested change: put the text field on its own full-width row above the audience, roll mode, @doc and Send controls whenever the panel is narrower than ~600 px.

### O2. Composer drifts down the panel and is clipped by the Scenes panel as chat history grows
- Profiles: ipad-portrait, ipad-landscape. Severity: Major. Dimension: flow / rendered.
- Observed: With an empty chat the composer sits directly under the tabs (y~160). After each message it moves below the messages. After the roll, in portrait the composer row is cut at the Scenes panel edge (selects and Send half visible at y~580-600); in landscape the composer has vanished and the roll card is cut mid-row (action buttons cut at y~420). Roll-card action buttons and the composer are not reachable without scrolling the panel, and nothing indicates there is more below. After about three messages the GM cannot send again. (iPad WebKit cannot scroll in this tool, so whether the chat list scrolls was not tested.)
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/19-send-roll.png (step 19), docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/19-send-roll.png (step 19) vs docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/17-send-message.png (step 17).
- Cause (inferred from source): the composer is placed after the message list in normal flow instead of pinned to the panel bottom with the list scrolling above it (chat panel not opened; unverified).
- Fix size: small (layout inside the chat component, same structure; pin composer to bottom, list scrolls).
- Suggested change: pin the composer at the panel bottom and make only the message list scroll, scrolling to the newest message after send.

### O3. Portrait default arrangement gives the stage about 47 percent of the width and clips the map
- Profiles: ipad-portrait (also partly ipad-landscape). Severity: Major. Dimension: tablet / rendered.
- Observed: Portrait: stage is ~390 px wide and the grid is cut at the right edge (6 columns visible); chat and scenes take the other 390 px, with a vertical split that leaves ~470 px of empty chat space above while the stage is tall. Landscape: the stage is ~570 of 1194 px and also cut. The clipped map has no scroll, pan or fit-to-view hint, so far cells (e.g. column 10) are unreachable by touch; that is why the ping step was blocked.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/08-activate-keep.png (step 08), docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/08-activate-keep.png (step 08); docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/15-ping-stage.png (step 15, coveredBy div.sc-dockview-panel-content).
- Cause (inferred from source): the default dockview layout is a fixed horizontal split regardless of viewport (stage and panel modules not opened; unverified).
- Fix size: big (changes the default panel arrangement).
- Suggested change: in portrait stack panels under the stage by default or let the panel side collapse, and fit the scene to the stage on activation.

### O4. Portrait top bar text is clipped and wrapped
- Profiles: ipad-portrait. Severity: Minor. Dimension: rendered.
- Observed: "Pause game" wraps to two lines and is cut at the top and bottom of the 40 px bar; "Also pause audio" and the three user chips are cropped at the right ("U", "U", "U" half hidden); the world title is truncated with an ellipsis and shows a raw id ("world fab5b8aa-94f0-45dc-b00d-0d4..."). Landscape fits (the same text is full width but still shows a raw uuid).
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/05-enter-world.png (step 05), docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/05-enter-world.png (step 05).
- Fix size: small (text, spacing; show the world name not the id, no-wrap with an icon, hide the label under a width).
- Suggested change: show the world name, keep Pause game on one line.

### O5. Tool rail labels wrap or are cut and the rail overflows the panel
- Profiles: both. Severity: Minor. Dimension: rendered / tablet.
- Observed: Rail is ~44 px wide with labels crammed: "Select / Move" wraps and is clipped ("Selec"), "Meas", "Regio", "Temp", "Snap: cell cente" cut. The last items ("Center on my token", emotes) are cut off at the bottom of the viewport: landscape shows "Center on" cut at y~800; portrait cuts the emote column. Buttons are ~44 x 40-48 px, at the edge of the usual touch minimum.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/09-choose-select-tool.png (step 09), docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/09-choose-select-tool.png (step 09: not opened, same rail; evidence from docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/08-activate-keep.png step 08).
- Cause (inferred from source): fixed-width toolbar with text labels and no overflow control (scene-tools not opened; unverified).
- Fix size: small (widths, truncation) for labels; big if replaced by icons with a toolbar overflow pattern.
- Suggested change: icons plus tooltips or a wider rail; make hidden tools reachable.

### O6. Black stage with no empty state before a scene is active
- Profiles: both. Severity: Minor. Dimension: flow.
- Observed: After entering the world the stage is solid black while the toolbar and chat look live; nothing says "no active scene, open Scenes". The user must discover the launcher then Scenes. Also when Scenes opens showing Scene 1 as "Viewing", the stage is still black with no hint (the row text says "Viewing a scene other than the active one", which is jargon).
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/05-enter-world.png (step 05), docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/07-open-scene-browser.png (step 07), docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/05-enter-world.png (step 05).
- Fix size: small (missing empty state).
- Suggested change: an empty-state message in the stage with an "Open scenes" button for the GM.

### O7. All chat actions are the same filled blue; destructive Delete is not distinguished
- Profiles: both. Severity: Minor. Dimension: rendered / flow.
- Observed: channel tabs (All, General, GM), settings gear, @doc, Edit, Delete, Change audience and roll-card buttons all use the same blue fill, so the selected tab (only bold text differs), primary action and destructive action have equal weight. Delete sits 4 px from Edit under every message. No confirmation or undo could be seen (not tested).
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/19-send-roll.png (step 19), docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/17-send-message.png (step 17).
- Fix size: small (color with existing theme tokens, spacing) for styling; confirmation behavior unverified.
- Suggested change: secondary style for message actions, a danger style for Delete, a clear selected state for tabs, and a small gap or a menu for per-message actions.

### O8. Roll card shows GM recalculation controls inline
- Profiles: both. Severity: Minor. Dimension: rendered / flow.
- Observed: the card shows "Reroll this die", "Remove this die", a number spinner and "Replace this die's face" as a block of four big blue buttons under every die, plus Edit, Delete, Change audience: the 1d20+3 result takes ~190 px and the controls dominate the result. The run notes also record that there is no roll details button.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/19-send-roll.png (step 19); in landscape the card is cut off, docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/19-send-roll.png (step 19).
- Fix size: big (moving controls into a details or menu pattern).
- Suggested change: collapse recalculation controls behind a "Adjust" disclosure.

### O9. Scene row buttons wrap raggedly; Activate has no confirmation
- Profiles: ipad-portrait (wrap); both (no confirm). Severity: Minor. Dimension: rendered / flow.
- Observed: In portrait the four buttons break into 2 + 2 (Activate, View / Configure, Levels) and, once active, 3 + 1 with "Levels" alone; row height changes between states (step 07 to 08). Activating changes what every player sees in one tap with no confirmation or undo message (the only feedback is the badge).
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/07-open-scene-browser.png (step 07), docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/08-activate-keep.png (step 08), docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/08-activate-keep.png (step 08, single row).
- Fix size: small (spacing and a confirmation state).
- Suggested change: equal-width buttons, a toast "Scene 1 is now active for everyone" with Undo.

### O10. "See all" view selector is unlabeled and far from its meaning
- Profiles: both. Severity: Minor. Dimension: flow (discoverability).
- Observed: A dropdown reading "See all" floats in the stage corner next to "Ghost other levels"; nothing says it is a "view as" control for the GM's vision. The script expected an option for the hero and found none labelled "" (see Harness issues), so whether the options are understandable is not shown.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/12-view-as-hero-a.png (step 12), docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/12-view-as-hero-a.png step 12 not opened; see docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/16-type-chat-message.png (step 16) for the control.
- Cause (inferred from source): Stage.svelte line 704 gm-view-select (not read further).
- Fix size: small (label text).
- Suggested change: add a visible label "View as:" and a short title.

### O11. Worlds list puts Delete beside the world entry
- Profiles: both. Severity: Minor. Dimension: tablet.
- Observed: the red outlined "Delete" sits 8 px from the world button, so a miss-tap on a finger could delete (a confirmation is not shown in the flow; not tested).
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/04-log-in.png (step 04).
- Fix size: small.
- Suggested change: move Delete into a per-row menu or confirm.

### O12. Form controls render in a serif font, unlike the rest of the UI
- Profiles: both. Severity: Polish. Dimension: rendered.
- Observed: the selects "Myself", "Roll mode", "See all", and the message textarea and its placeholder "Message #General" render in a serif face; labels elsewhere are sans.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/15-ping-stage.png (step 15), docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/05-enter-world.png (step 05).
- Fix size: small (font-family inherit).
- Suggested change: set font: inherit on form controls.

### O13. Disabled controls are almost invisible and give no reason
- Profiles: both. Severity: Polish. Dimension: rendered.
- Observed: "Center on my token" and "Activate" (after activation) are dark grey on dark, below readable contrast; Send is dim blue when empty.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/08-activate-keep.png (step 08), docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/15-ping-stage.png (step 15).
- Fix size: small (theme tokens, title attribute).
- Suggested change: raise disabled contrast slightly and add a tooltip reason.

### O14. Selecting a token inserts a button into the tool rail and shifts the rail
- Profiles: ipad-portrait (visible in both). Severity: Polish. Dimension: rendered / responsiveness.
- Observed: "Speak as this token" appears between "Center on my token" and the emotes, pushing the emote column down about 100 px; layoutShift shows 0 but is not measured on WebKit.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/09-choose-select-tool.png (step 09) vs docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/10-select-hero-a.png (step 10).
- Fix size: small (reserve the slot).
- Suggested change: reserve space or place the button in a context bar.

### O15. Login labels are low contrast and small
- Profiles: both. Severity: Polish. Dimension: rendered.
- Observed: "Username" and "Password" labels are ~13 px mid-grey on the dark card; the card is top-left aligned inside an empty page.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/01-open-app.png (step 01).
- Fix size: small.
- Suggested change: use the primary text token for labels.

## Functional bugs

None confirmed from the screenshots. Candidate, unverified: O2 (composer unreachable after several messages) may be a layout defect rather than design; steps to reproduce: log in as gm, enter world, open chat, send "Synthetic session message." then "/roll 1d20+3" on landscape, and look for the composer.

## Harness issues

- Step 11 drag-hero-a (both): skipped, "touch-drag not available on webkit"; token move on tablet not evaluated (tool limit).
- Step 12 view-as-hero-a (both): the script looked for an option with an empty name (`no-option: the select offers no option ""`), so the select was never chosen; the 4.4 s gap before step 13 in the video offsets (portrait 4663 ms to 9113 ms; landscape 5333 to 9794) is the script wait. Fix the option name.
- Step 13 clear-vision-view (both): skipped because step 12 was blocked.
- Step 15 ping-stage (both): the script aimed at cell (10,7), which lies outside the visible stage because the stage is clipped by the dock (portrait: div.sc-dockview-panel-content, landscape: span.badge). The script should aim at a visible cell. Ping feedback was therefore not evaluated (the Ping tool selection at step 14 is the only evidence).
- Step 18 type-roll and 19 send-roll: not a defect but the script sends again with the composer partly off screen in landscape; it worked.

## UNREACHED

- Landscape screenshots steps 1-4, 6, 7, 9, 11, 13, 14 not opened (equivalent portrait steps and neighbouring landscape steps were). Keyboard screenshots not opened (no step covered). Source modules (scene-browser, stage, scene-tools, chat, chat-composer, chat-card) were only searched, not read; all "Cause" lines are therefore unverified. Video not watched. Token dragging and pinging on iPad not evaluated.

## Decisions

- Counted skipped or blocked steps as harness issues, since the screenshots show no UI cause except O3 for the clipped map.
- Treated type-step feedbackMs as including typing time.
- Merged duplicated visual findings across profiles into one entry with Profiles listed.
- Labelled disabled and inline GM controls as Minor/Polish since no wrong outcome was seen.
