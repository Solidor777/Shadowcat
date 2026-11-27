# Observations: rest-panels on desktop-ipad

Scope: flow rest-panels (panel layout and arrangement), profiles desktop-1920 and ipad-landscape, role gm (the only role folder). Paths are relative to docs/ux-audit/. All steps were viewed; no step has keyboard.covered true, so no *-keyboard.png was needed (iPad steps 2 and 3 keyboard.covered is false, fieldBottom 259.9 and 335.9 vs keyboardTop 483.7). The iPad run is Playwright WebKit with touch emulation, not a real device, and the keyboard figure is an estimate. I did not read UI source; every "Cause" is therefore either taken from the controller's measured facts (labelled) or absent.

## Run facts
- desktop-1920: chromium, emulated false, outcome complete, floorMs 5.14. Notes: "the chat:panel panel was already open; the launcher was not used"; "reset-layout: no such control; no panel or settings control restores the default arrangement, so the step is left out". Step 10 move-floating-panel outcome blocked (coveredBy div.dv-resize-handle-top; "div.dv-floating-titlebar is covered by div.dv-resize-handle-top"). All other steps ok. feedbackMs: open-app 189, enter-world 419, launcher 62, open-notes 76, drag-tab 414, pop-out 105, resize-split 444, dock-back 163, close 111. layoutShift 0.033 on step 1, 0 elsewhere.
- ipad-landscape: webkit, emulated true, outcome complete, floorMs 10.89. Same two run notes. Steps 8 (drag-tab-to-other-dock), 10 (move-floating-panel) and 11 (resize-split) skipped with "touch-drag not available on webkit" (tool limit). feedbackMs: enter-world 618, launcher 139, open-notes 178, pop-out 394, dock-back 482, close 389. layoutShift 0 throughout, but layoutShift is Chromium only so it means nothing for WebKit.
- Both profiles: 13 steps; login (steps 1-4) is incidental to this flow, the flow proper is steps 6-13.

## Strengths
- S1: The launcher menu lists every panel in one short list with an icon and a plain label, and opens at the top left under its trigger. Evidence: media/before/rest-panels/desktop-1920/gm/06-open-launcher.png (step 06); media/before/rest-panels/ipad-landscape/gm/06-open-launcher.png (step 06).
- S2: Panel operations answer fast on desktop: launcher 62 ms, open-notes 76 ms, pop-out 105 ms, close 111 ms against a 5 ms floor. Evidence: run.json desktop-1920 steps 6, 7, 9, 13.
- S3: Opening Notes gives clear, immediate arrangement feedback, and the active tab is distinguishable (brighter label, raised background; the inactive Chat label dims). Evidence: media/before/rest-panels/desktop-1920/gm/07-open-notes.png (step 07).
- S4: Dragging the Notes tab produced a coherent split: Chat stays on top with its composer, Notes below with its own tab strip, nothing clipped. Evidence: media/before/rest-panels/desktop-1920/gm/08-drag-tab-to-other-dock.png (step 08).
- S5: Resizing the stage/dock sash reflows the chat composer live; the message field absorbs the width and no control is cut off. Evidence: media/before/rest-panels/desktop-1920/gm/11-resize-split.png (step 11).
- S6: Pop-out keeps the panel content intact in a bordered floating window, and docking back and closing restore a clean Chat-only layout with no leftover gap. Evidence: media/before/rest-panels/desktop-1920/gm/09-pop-out-panel.png (step 09); media/before/rest-panels/desktop-1920/gm/12-dock-panel-back.png (step 12); media/before/rest-panels/desktop-1920/gm/13-close-panel.png (step 13).
- S7: Layout stability: layoutShift is 0 for every step after the first on desktop. Evidence: run.json desktop-1920 steps 2-13.
- S8: The disabled Send and empty-name Create buttons are visibly dimmed compared with the active blue buttons. Evidence: media/before/rest-panels/desktop-1920/gm/07-open-notes.png (step 07, Create); media/before/rest-panels/desktop-1920/gm/05-enter-world.png (step 05, Send).

## Problems

### O1 Floating window cannot be moved by its titlebar
- Profiles: desktop-1920 (observed), ipad-landscape (not observable; from controller measurement)
- Severity: Major. Dimension: flow (tablet on iPad).
- Observed: after pop-out the Notes window sits at the same position in the "move" step as before it; the script's drag at the titlebar centre was blocked because the titlebar is covered by the top resize handle. The titlebar is a thin empty strip above the tab strip.
- Evidence: media/before/rest-panels/desktop-1920/gm/10-move-floating-panel.png (step 10, outcome blocked, coveredBy div.dv-resize-handle-top, no feedbackMs); window unchanged vs media/before/rest-panels/desktop-1920/gm/09-pop-out-panel.png (step 09). iPad: media/before/rest-panels/ipad-landscape/gm/10-move-floating-panel.png (step 10) skipped by the tool, so only the controller's measurement supports it.
- Timing: none (feedbackMs null).
- Cause (inferred from source, controller measurement): the 24 px top resize handle (44 px on touch) overlaps the 22 px titlebar; about 10 px stay grabbable on desktop, none on touch.
- Fix size: small. Rule: spacing/size inside one component (handle height or stacking), no structure change.
- Suggested change: put the resize handle outside the titlebar (or shrink it and raise the titlebar above it) so the whole titlebar drags; on touch keep a 44 px handle only on edges that do not overlap the titlebar.

### O2 Tool rail labels are clipped
- Profiles: both
- Severity: Minor. Dimension: rendered.
- Observed: left rail buttons show cut-off words: "Select / Move" wraps over three lines and the right edge cuts the "t", "Regio", "Meas", "Temp", "Cente on my token", "Snap: cell cente". Wrapped labels make buttons uneven in height.
- Evidence: media/before/rest-panels/desktop-1920/gm/05-enter-world.png (step 05); media/before/rest-panels/ipad-landscape/gm/05-enter-world.png (step 05).
- Fix size: small (text, width, wrapping). Rule: text and spacing change in one component. Cause not read in source.
- Suggested change: widen the rail to fit the longest label or use icons with short labels/tooltips, and stop wrapping inside the button.

### O3 Tool rail overflows the viewport on iPad
- Profiles: ipad-landscape (desktop fits almost to the status bar)
- Severity: Major. Dimension: tablet.
- Observed: the rail is cut at "Cente / on" at the bottom edge of the 834 px viewport. The emote buttons and the rest of "Center on my token" are not visible. Whether the rail scrolls is not verifiable here (iPad WebKit cannot scroll in this tool).
- Evidence: media/before/rest-panels/ipad-landscape/gm/05-enter-world.png (step 05) and every later iPad screenshot; desktop for comparison media/before/rest-panels/desktop-1920/gm/05-enter-world.png (step 05) shows the rail ending at the fourth emote, touching the status bar.
- Fix size: small if it only needs a scroll container; big if the tools must be regrouped. Rule: missing scroll/overflow behaviour inside one component.
- Suggested change: make the rail a scroll container with a visible fade, or collapse the snap settings and emotes into a menu on short viewports.

### O4 No way to reset the panel layout
- Profiles: both
- Severity: Minor. Dimension: flow (recoverability).
- Observed: after dragging, popping out and resizing, nothing offers to restore the default arrangement. The Panels menu lists only panels.
- Evidence: run.json both profiles, run note "reset-layout: no such control"; media/before/rest-panels/desktop-1920/gm/06-open-launcher.png (step 06) shows no reset item.
- Fix size: big (new control). Rule: new component or interaction pattern.
- Suggested change: add "Reset layout" at the bottom of the Panels menu with a confirmation or an undo toast.

### O5 Launcher shows no open state; items toggle
- Profiles: both
- Severity: Minor. Dimension: flow.
- Observed: Chat is open but its menu item looks identical to closed panels (no check, dot or highlight). Per controller measurement, tapping an open panel's item minimizes it, which the menu does not signal.
- Evidence: media/before/rest-panels/desktop-1920/gm/06-open-launcher.png (step 06); media/before/rest-panels/ipad-landscape/gm/06-open-launcher.png (step 06).
- Fix size: small (state indicator in the menu). Rule: missing state in one component.
- Suggested change: mark open panels with a check or highlight and label the action (hide vs open).

### O6 Launcher icons and labels are ambiguous
- Profiles: both
- Severity: Polish. Dimension: rendered.
- Observed: FX and Conditions share the same sparkle icon; "Game settings" and "Settings" sit side by side with different gear/wrench icons but similar names; the trigger reads "Panels" with a hamburger.
- Evidence: media/before/rest-panels/desktop-1920/gm/06-open-launcher.png (step 06).
- Fix size: small (icons, labels). Rule: text/labels.
- Suggested change: give Conditions a distinct icon and rename one settings item (for example "World settings").

### O7 Close, dock and pop-out live only behind a tiny tab menu
- Profiles: both
- Severity: Minor. Dimension: flow, tablet.
- Observed: panel tabs show only a name and a three-dot glyph; there is no close control on the tab or on the floating window. The script uses button.sc-tab-menu-btn for pop-out, dock back and close, and the menu itself was never captured. The glyph is about 4 px wide on screen; the touch target size is an estimate from the screenshot, not measured.
- Evidence: media/before/rest-panels/desktop-1920/gm/09-pop-out-panel.png (step 09, tab "Notes ⋮"); media/before/rest-panels/ipad-landscape/gm/09-pop-out-panel.png (step 09); run.json steps 9, 12, 13 target button.sc-tab-menu-btn.
- Fix size: small for target size and a hover-independent label; big if a visible close button is added to every tab. Rule: touch target size is small; new control is big.
- Suggested change: enlarge the menu button's hit area to at least 44 px on touch and add an accessible tooltip.

### O8 Floating window shows a blank titlebar above the tab strip
- Profiles: both
- Severity: Polish. Dimension: rendered.
- Observed: the popped-out Notes window has an empty ~22 px bar, then a second bar with the tab; the title is not in the titlebar. On iPad a "v 1" tab-list badge also shows in the right of the strip.
- Evidence: media/before/rest-panels/desktop-1920/gm/09-pop-out-panel.png (step 09); media/before/rest-panels/ipad-landscape/gm/09-pop-out-panel.png (step 09).
- Fix size: small. Rule: spacing/structure inside one component.
- Suggested change: put the panel name in the titlebar or merge the two bars; hide the single-tab badge.

### O9 Stage renders late, with no loading state
- Profiles: desktop-1920 (observed); ipad-landscape (stage stays black)
- Severity: Minor. Dimension: responsiveness.
- Observed: on desktop the stage shows an empty dark grid with a single dot in steps 5-9. By step 11 a beige map and two blue tokens appear in the same area with no indicator in between. On iPad the stage is solid black in every step after entering the world.
- Evidence: media/before/rest-panels/desktop-1920/gm/05-enter-world.png (step 05) vs media/before/rest-panels/desktop-1920/gm/11-resize-split.png (step 11); media/before/rest-panels/ipad-landscape/gm/05-enter-world.png (step 05) through media/before/rest-panels/ipad-landscape/gm/13-close-panel.png (step 13).
- Timing: enter-world feedbackMs 419 (desktop, floor 5) and 618 (iPad, floor 11), under 1 s, yet the visible stage content arrives later.
- Fix size: small (loading state). Rule: missing loading state.
- Suggested change: show a "Loading scene" placeholder until the scene art is drawn. The iPad black stage may be an emulation limit (WebGL in emulated WebKit), unverified; see Harness issues.

### O10 Notes opens in different places on the two profiles
- Profiles: both
- Severity: Minor. Dimension: flow.
- Observed: on desktop, opening Notes adds a tab behind Chat, which hides the chat composer and message area; on iPad it opens as a split under Chat.
- Evidence: media/before/rest-panels/desktop-1920/gm/07-open-notes.png (step 07); media/before/rest-panels/ipad-landscape/gm/07-open-notes.png (step 07).
- Fix size: big (default arrangement). Rule: changing panel layout or default arrangement.
- Suggested change: choose one default placement rule and show a highlight on the new panel. (Withdrawn later: the screenshots show the same split on both profiles.)

### O11 Chat panel is a large empty area with no empty state
- Profiles: both
- Severity: Minor. Dimension: rendered.
- Observed: Chat takes about half of the width and nearly the full height; below the composer is a blank region with no "No messages yet" text. The composer sits at the top. Per controller measurement the tab header and composer are pushed off the top once messages arrive; no messages arrived in this flow, so that is not visible here.
- Evidence: media/before/rest-panels/desktop-1920/gm/05-enter-world.png (step 05); media/before/rest-panels/ipad-landscape/gm/05-enter-world.png (step 05).
- Fix size: small for an empty-state line; big for changing the default split. Rule: missing empty state.
- Suggested change: add an empty-state line and keep the composer pinned at the bottom.

### O12 Chat composer controls are visually inconsistent
- Profiles: both (worse on iPad)
- Severity: Minor. Dimension: rendered.
- Observed: the "Message #General" placeholder is a small dim monospace; the Notes search placeholder is sans. On iPad the "Myself" and "Roll mode" selects and the placeholder render in a serif font (browser default), unlike the surrounding UI. Placeholder grey on dark looks low in contrast (judged by eye, not measured).
- Evidence: media/before/rest-panels/desktop-1920/gm/05-enter-world.png (step 05); media/before/rest-panels/ipad-landscape/gm/05-enter-world.png (step 05); compare media/before/rest-panels/desktop-1920/gm/07-open-notes.png (step 07, "Search notes").
- Fix size: small (typography tokens). Rule: color/size with existing tokens.
- Suggested change: make form controls inherit the UI font and use a placeholder colour that meets 4.5:1.

### O13 Channel filters all look selected
- Profiles: both
- Severity: Minor. Dimension: rendered (hierarchy).
- Observed: All, General, GM and the gear and @doc buttons share the same bright blue fill; only the bold "All" hints at selection.
- Evidence: media/before/rest-panels/desktop-1920/gm/05-enter-world.png (step 05); media/before/rest-panels/ipad-landscape/gm/05-enter-world.png (step 05).
- Fix size: small. Rule: colour with existing tokens.
- Suggested change: use a filled style for the active channel and an outlined or neutral style for the others.

### O14 Notes panel rows are ambiguous and stretched
- Profiles: both
- Severity: Minor. Dimension: rendered, flow.
- Observed: the "Notes" heading repeats the tab name; the single note "Mock Briefing" is followed by "Delete" and "Move to" buttons that read like three sibling items, a grip glyph has no label, and the search field spans the full 930 px width while controls cluster at the left. No confirmation for Delete is visible (not exercised).
- Evidence: media/before/rest-panels/desktop-1920/gm/07-open-notes.png (step 07); media/before/rest-panels/ipad-landscape/gm/12-dock-panel-back.png (step 12).
- Fix size: small. Rule: labels, spacing in one panel.
- Suggested change: drop the duplicate heading, put row actions in a row-level group, and cap the content width.

### O15 Top bar details are cryptic
- Profiles: both
- Severity: Polish. Dimension: rendered.
- Observed: the header shows the raw world UUID, and three identical "U" avatar circles with only a coloured dot to tell them apart.
- Evidence: media/before/rest-panels/desktop-1920/gm/05-enter-world.png (step 05); media/before/rest-panels/ipad-landscape/gm/05-enter-world.png (step 05).
- Fix size: small. Rule: text.
- Suggested change: show the world name and use distinct initials or names in tooltips.

### O16 The dock sash has no visible affordance
- Profiles: desktop-1920 (touch not observable)
- Severity: Minor. Dimension: flow (discoverability).
- Observed: the boundary between stage and chat dock is a barely visible line; nothing suggests it can be dragged. The drag worked (dock widened from x~988 to x~836).
- Evidence: media/before/rest-panels/desktop-1920/gm/05-enter-world.png (step 05); media/before/rest-panels/desktop-1920/gm/11-resize-split.png (step 11). iPad step 11 skipped by the tool.
- Fix size: small (hover/focus colour, grab-handle). Rule: color/size on existing element.
- Suggested change: add a hover and focus highlight and a larger hit area on touch.

### O17 iPad panel operations take about 0.4-0.5 s
- Profiles: ipad-landscape
- Severity: Polish. Dimension: responsiveness (emulated, so absolute values may be inflated).
- Observed: pop-out 394 ms, dock back 482 ms, close 389 ms, versus 105, 163 and 111 ms on desktop; no transition is visible between screenshots.
- Evidence: run.json ipad-landscape steps 9, 12, 13 (floor 10.9 ms).
- Timing: feedbackMs minus floorMs is about 383, 471 and 378 ms; over 0.1 s, under 1 s, so no progress indicator is needed.
- Fix size: small if a short transition is added. Rule: feedback.
- Suggested change: add a brief transition or pressed state so the tap registers.

## Functional bugs
None observed. Not verified: whether the stage stays black on a real iPad (see Harness issues).

## Harness issues
- ipad-landscape steps 8, 10, 11: skipped, "touch-drag not available on webkit". Tool limit, not a UI problem. The tab-drag, window-move and sash-resize flows have no iPad evidence at all.
- ipad-landscape step 8 and step 11 screenshots are identical to their predecessors (7 and 10), because nothing was done.
- ipad-landscape stage is black from step 5 on. Likely emulated WebKit without a working scene renderer; unverified. Treat the stage on iPad as not evaluated.
- desktop-1920 step 10: blocked. A UI cause is shown (O1), so it is not a harness fault.
- The "other dock" in step 8 lands Notes in a split below Chat; the script cannot show drop-zone previews mid-drag because only the end state is captured.
- The tab menu opened in steps 9, 12, 13 is never captured, so its labels cannot be judged.
- Chat was already open, so the launcher was only used for Notes.
- Step 8 on desktop and iPad step 7 differ in where Notes opens (O10); the script assumes both start from the same layout.

## Decisions
- Treated login steps 1-4 as incidental and judged only the flow proper (6-13) plus the world screen.
- Rated O3 Major although the iPad scroll behaviour is unverified, because controller facts say docked panels do not scroll; flagged the uncertainty in the entry.
- Counted O1 for iPad from the controller measurement alone.
- Did not read source, so no Cause is claimed beyond the controller's facts.
