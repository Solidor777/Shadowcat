# UX audit findings: rest flows

Source: observation files rest-*-desktop-ipad.md (desktop-1920 and ipad-landscape, role gm). Evidence paths are relative to docs/ux-audit/. The iPad profile is emulated WebKit touch, not a real device; keyboard figures are estimates. Rules applied: a panel with a control blocked as "offscreen" is treated as an observed non-scrolling panel; iPad-only scroll questions are not counted.

## rest-notes-tables: Notes and rollable tables

### Strengths

- The launcher lists all 12 panels with an icon and a plain label; Notes and Tables are one tap each (63 and 51 ms desktop, 214 and 171 ms iPad). Evidence: media/before/rest-notes-tables/desktop-1920/gm/06-open-launcher.png
- Creating a note is a short loop: type a name, Create turns solid blue, the field clears, the row appears and its sheet opens (78 ms desktop). Evidence: media/before/rest-notes-tables/ipad-landscape/gm/08-type-note-title.png
- Keyboard focus is visible on the note-name field and the selected table folder row. Evidence: media/before/rest-notes-tables/ipad-landscape/gm/08-type-note-title.png
- Drawing from a table is one tap: Count and a blue Draw button share a line near the top, and the result reaches chat 77 ms later (floor 4.3 ms). Evidence: media/before/rest-notes-tables/desktop-1920/gm/16-draw-from-table.png
- Note sheet access control is explicit: a default-access select plus a per-user checklist with clear checked state. Evidence: media/before/rest-notes-tables/desktop-1920/gm/09-create-note.png
- Rows in the notes and tables panels share one pattern (drag handle, name, Delete, action), so the modules read as siblings. Evidence: media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png

### Findings

#### rest-notes-tables-01 [Blocker] [small] Note sheet clips its body; the Edit button cannot be reached
- Profiles: desktop-1920, ipad-landscape
- Observed: The sheet window ends at about y=685 in the middle of the "ux-gm" permission select. The note body and the Edit button below it cannot be seen, and the window does not scroll (the script reports the button outside the visible area, step 10 blocked, steps 11-12 skipped). A user cannot edit a new note's text from this sheet. On iPad the tool cannot scroll, but the screenshot shows the same clipping.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/10-edit-note-body.png
- Cause (inferred from source): NoteSheet.svelte:378 renders the Edit button after the access controls; the floating window (about 520 px) clips its body of about 1,000 px (measured directly).
- Fix: Make the floating-window body a scroll container; put the note body and Edit action above the access settings, or collapse access settings by default.
- Status: open
- Same as player-play-02 and player-character-01 (floating sheet clips, no scroll).
- Ruling note: Severity raised from Major to Blocker: a control blocked as offscreen proves the panel does not scroll, so editing a note body is unreachable, as for player-play-02. Fix size kept small (scroll container); moving the access block is not required.

#### rest-notes-tables-02 [Blocker] [small] Docked Notes and Tables panels push their create controls and lists off-screen
- Profiles: desktop-1920, ipad-landscape
- Observed: With Chat, Notes and Tables docked together, iPad Tables shows only search, "All tables" and "New folder..." so the Mock Weather row cannot be tapped (step 15 blocked). On desktop the table row shows but the new-table name field and button are cut at the bottom edge (a sliver at y~1040), so a table cannot be named or created (step 17 blocked). Opening Tables also shrinks Notes so its "Note name"/Create row disappears on iPad.
- Evidence: media/before/rest-notes-tables/ipad-landscape/gm/14-open-tables.png
- Cause (inferred from source): Docked panel content never becomes a scroll container (measured directly); the Tables name field is at TablesPanel.svelte:385, after the list.
- Fix: Make panel content scroll; move the "new table" input above the list so it is always visible.
- Status: open
- Same as gm-scene-prep-01 (docked panels clip without scrolling).
- Ruling note: Severity raised from Major to Blocker: a control blocked as offscreen proves the missing scroll, and creating or opening a table is unreachable (steps 15 and 17 blocked). Fix size set to small: the observation also offered a big option (change default arrangement), which is filed separately as the dock-split finding below.

#### rest-notes-tables-03 [Major] [small] Table sheet hides the rows, the main content of a table
- Profiles: desktop-1920 (iPad not reached; same window size, inferred to match)
- Observed: The Mock Weather sheet shows Table, Count, Description, Draw rule, Notation, then the "Rows" heading at the very bottom edge with no rows visible. The user cannot see or edit what a draw can return.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png
- Cause (inferred from source): Same non-scrolling floating window as the note sheet finding.
- Fix: Scrollable window body; put Rows directly under the name, with draw rule and notation below.
- Status: open
- Same as player-play-02 (floating sheet clips, no scroll).

#### rest-notes-tables-04 [Minor] [big] Empty Chat holds half the column while Notes and Tables are squeezed
- Profiles: desktop-1920, ipad-landscape
- Observed: Chat keeps about 500 px of mostly empty space (desktop) while Notes below gets 500 px with one or two rows, and Tables is squeezed when added. Space is divided evenly, not by content.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png
- Fix: Size docked groups by content, or give new panels the space of the largest empty one.
- Status: proposed
- Same as gm-first-run-04 (default dock split).

#### rest-notes-tables-05 [Minor] [small] Two sheets stack with the same generic "Sheet" tab and hide each other
- Profiles: desktop-1920 (iPad not reached)
- Observed: Opening the table sheet puts a second window offset about 56 px over the note sheet. Both tabs read "Sheet" with the same icon; the name appears only in the large heading. The earlier window is partly visible ("Synt", "Default") and its fields look interactive.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png
- Fix: Title the tab or window with the document name and type ("Note: Synthetic Lore"); stack with a visible offset titlebar.
- Status: open
- Cross-reference: Related to player-play-20 (window title says only "Sheet").

#### rest-notes-tables-06 [Minor] [small] Draw result in chat is bare and duplicated
- Profiles: desktop-1920 (iPad not reached)
- Observed: The chat card shows a boxed "2", then "Rain", then "Rain" again, with no table name and no roll notation (1d4). A player cannot tell which table was drawn or what the 2 means.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/16-draw-from-table.png
- Cause (inferred from source): Not read; not determined.
- Fix: Header "Mock Weather - 1d4 = 2", then the row text once.
- Status: open

#### rest-notes-tables-07 [Minor] [small] Row actions: Delete looks like every other button, no confirmation seen, "Move to" and the drag handle are unclear
- Profiles: desktop-1920, ipad-landscape
- Observed: Name, Delete and Move to are three equal-weight dark buttons side by side; Delete has no destructive styling. The grip glyph has no label. "Move to" does not say what it moves to. Whether Delete asks for confirmation or offers undo was not exercised (unverified).
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/09-create-note.png
- Fix: Style Delete as destructive and separate it from the name; ask for confirmation or offer undo; "Move to folder..." with a tooltip or label on the handle.
- Status: open
- Cross-reference: Related to player-play-23 (Notes rows put Delete beside the name).

#### rest-notes-tables-08 [Minor] [small] Touch targets on iPad are under 44 px in the lists and launcher
- Profiles: ipad-landscape
- Observed: Delete and Move to are about 36 px tall and 46-76 px wide with 4 px gaps (measured from the screenshot at assumed 1:1 scale). Launcher rows are about 36 px high; Create is about 44 px. Delete next to Move to risks a wrong tap on the destructive action. Emulated touch, not a real device.
- Evidence: media/before/rest-notes-tables/ipad-landscape/gm/09-create-note.png
- Fix: Increase touch height to 44 px and add a gap before Delete.
- Status: open
- Cross-reference: Related to player-play-22 (touch targets on tablets).

#### rest-notes-tables-09 [Minor] [small] On-screen keyboard estimate covers the note-name field
- Profiles: ipad-landscape
- Observed: run.json estimates the keyboard top at y 483.7 while the field bottom is 674.5, so the name field in the lower-right panel would be hidden while typing. Estimate only; no keyboard screenshot was listed for this step.
- Evidence: media/before/rest-notes-tables/ipad-landscape/gm/08-type-note-title.png
- Fix: Move Note name and Create above the list.
- Status: open
- Cross-reference: Related to player-character-14 (keyboard estimate covers a field).

#### rest-notes-tables-10 [Minor] [small] Canvas backdrop changes from dark to tan when the sheet opens
- Profiles: desktop-1920, ipad-landscape
- Observed: In steps 06-08 the scene area is dark (black on iPad) with a faint grid; in step 09 it becomes tan with a heavy grid as the sheet opens, reading as a flicker unrelated to the action. Cause not determined (scene loading or emulation). Desktop layoutShift 0 at step 09.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/09-create-note.png
- Fix: Show a loading state for the scene until the map is drawn.
- Status: open
- Same as gm-scene-prep-08 (blank stage, no loading state).

#### rest-notes-tables-11 [Minor] [big] Notes have no folders while tables do
- Profiles: desktop-1920, ipad-landscape
- Observed: The Tables panel offers "New folder..." and "All tables"; the Notes panel has none, and the script reports nesting only under another note. Organising notes differs from tables.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png
- Fix: Treat as backlog; at minimum explain nesting.
- Status: proposed

#### rest-notes-tables-12 [Minor] [small] Tool rail labels are truncated
- Profiles: desktop-1920, ipad-landscape
- Observed: Left rail labels are cut ("Select", "Meas", "Regio", "Cente on my token") and wrap over three lines in a 52 px column. Outside this flow but present in every screenshot.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/07-open-notes.png
- Fix: Icons with tooltips, or a wider rail.
- Status: open
- Same as gm-scene-prep-04 and gm-first-run-03 (tool rail labels).

#### rest-notes-tables-13 [Minor] [small] Typing echo is slow on the emulated iPad
- Profiles: ipad-landscape
- Observed: type-note-title 469 ms and type-password 365 ms against floorMs 30.4 (about 440 and 335 ms over); desktop 88 and 43 ms. Emulated WebKit; may be a tool cost rather than the app. Under 1 s, so no progress indicator is called for.
- Evidence: media/before/rest-notes-tables/ipad-landscape/gm/08-type-note-title.png
- Fix: If real, reduce input latency; verify on a device first.
- Status: open

#### rest-notes-tables-14 [Polish] [small] Redundant headings and raw ids
- Profiles: desktop-1920, ipad-landscape
- Observed: Each panel repeats its title ("Notes" tab and "Notes" heading); the note sheet repeats the title as heading and "Note" field; the top bar shows a raw world UUID; FX and Conditions share the same sparkle icon in the launcher.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/07-open-notes.png
- Fix: Drop the duplicate headings, show the world name, give Conditions its own icon.
- Status: open
- Same as gm-first-run-06 (raw world id) and player-character-20 (shared sparkle icon).

#### rest-notes-tables-15 [Polish] [small] Native selects look different from text inputs
- Profiles: desktop-1920, ipad-landscape
- Observed: "No access", "Full control" and "Formula" are set in a much smaller type than the inputs and have a lighter system-style fill; the Notation field beside it is full size.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/09-create-note.png
- Fix: Use the same font size and field styling as the inputs.
- Status: open
- Same as gm-scene-prep-16 (native selects).

#### rest-notes-tables-16 [Polish] [small] Placeholder text is dim
- Profiles: desktop-1920, ipad-landscape
- Observed: "Search notes", "Note name" and the disabled Create label are low-contrast grey on dark navy. Judged by eye, not measured.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/07-open-notes.png
- Fix: Raise placeholder contrast with theme tokens.
- Status: open
- Same as gm-scene-prep-18 (low-contrast text).

## rest-assets: Assets

### Strengths

- The launcher lists every panel with an icon and a plain name; the asset browser is found in 2 taps (53 and 98 ms). Evidence: media/before/rest-assets/desktop-1920/gm/06-open-launcher.png
- The browser layout is coherent: folder tree left, filter row (search, tag filter, kind, sort, favorites, grid/list) above the thumbnail grid; "All assets" shows a selected outline. Evidence: media/before/rest-assets/desktop-1920/gm/07-open-asset-browser.png
- Upload gives a visible result: the new thumbnail appears and a "synthetic-upload.png" row with a green check shows completion (341 ms). Evidence: media/before/rest-assets/desktop-1920/gm/08-upload-image.png
- The preview pane is informative: large image, name with rename pencil, dimensions, type, size, original format, tag chips and an "Add tag..." field. Evidence: media/before/rest-assets/desktop-1920/gm/12-open-asset-preview.png
- Tag add and search respond visibly: a "synthetic" chip with a remove x (133 ms), and a search field with a clear x and focus ring. Evidence: media/before/rest-assets/desktop-1920/gm/14-search-assets.png
- Opened folder state is clear: the folder gets a focus outline and the grid narrows to its contents. Evidence: media/before/rest-assets/desktop-1920/gm/11-open-folder.png
- Focus ring is visible and consistent (blue outline) on inputs. Evidence: media/before/rest-assets/ipad-landscape/gm/02-type-username-keyboard.png

### Findings

#### rest-assets-01 [Blocker] [small] Asset panel content is clipped and does not scroll, so the preview's delete control cannot be reached
- Profiles: desktop-1920, ipad-landscape
- Observed: With the preview open, the pane runs past the bottom of the panel. The "Add tag..." field and a further row are cut at the panel edge with no scrollbar. The walk could not reach Delete (step 15 blocked, step 16 skipped). On iPad the grid is cut after one row and no tile could be reached (step 12 blocked).
- Evidence: media/before/rest-assets/desktop-1920/gm/15-delete-asset.png
- Cause (inferred from source): PreviewPane.svelte has no overflow rule (a grep of overflow found none in that file), unlike AssetGrid.svelte:210 and AssetList.svelte:205 which scroll. Measured directly: docked panels do not scroll.
- Fix: Give the preview pane its own scroll container, or pin its actions in a footer.
- Status: open
- Same as gm-scene-prep-01 (docked panels clip without scrolling).
- Ruling note: Severity raised from Major to Blocker: the observation held back because a resize workaround was "unverified"; a control blocked as offscreen shows the panel offers no working scroll (observed), and deleting an asset is unreachable in the default layout, as for gm-scene-prep-01.

#### rest-assets-02 [Major] [big] Default arrangement gives half the right dock to an empty chat while Assets is cramped
- Profiles: desktop-1920, ipad-landscape
- Observed: Chat fills the upper ~500 px with no messages while Assets gets about 500 px (iPad: starts at y 420 of 834) with folders, filters, upload, grid and preview all squeezed. A large empty region sits above clipped content. No reset-layout control exists (measured directly).
- Evidence: media/before/rest-assets/desktop-1920/gm/07-open-asset-browser.png
- Fix: Open Assets with more height or as a floating window, and add a reset-layout control.
- Status: proposed
- Same as gm-first-run-04 (default dock split).

#### rest-assets-03 [Major] [small] Keyboard estimate covers the folder-name field on iPad
- Profiles: ipad-landscape
- Observed: Field bottom 653 vs keyboard top 483.7, so the field sits under the on-screen keyboard; the estimate image dims the lower 350 px including the whole Assets panel. Emulated; the keyboard is an estimate.
- Evidence: media/before/rest-assets/ipad-landscape/gm/09-create-folder-keyboard.png
- Cause (inferred from source): Assets is docked in the lower half, so its inputs sit low in the viewport.
- Fix: scrollIntoView on focus, or place the new-folder input at the top of the tree.
- Status: open
- Cross-reference: Related to player-character-14 (keyboard estimate covers a field).
- Ruling note: Fix size kept small; the observation's big alternative (moving the panel) is covered by the dock-split finding.

#### rest-assets-04 [Minor] [small] Preview pane has no close control
- Profiles: desktop-1920, ipad-landscape
- Observed: Once an asset is selected the pane stays open and takes about 250 px from the grid; no x or close is visible.
- Evidence: media/before/rest-assets/desktop-1920/gm/12-open-asset-preview.png
- Fix: Add a close button at the pane top and Escape to close.
- Status: open

#### rest-assets-05 [Minor] [small] Drag-to-folder gives no visible confirmation, and no non-drag way to move was seen
- Profiles: desktop-1920 (observed); ipad-landscape (not observable)
- Observed: After the drag the grid under "All assets" is unchanged and no toast says the asset moved; only opening the folder (step 11) shows it (461 ms vs floor 7 ms). The folder row has a tiny drag-handle glyph and pencil. Whether a Move-to alternative exists on touch is unverified.
- Evidence: media/before/rest-assets/desktop-1920/gm/10-move-asset-to-folder.png
- Fix: Show "Moved to Synthetic Assets" as a toast or status line.
- Status: open
- Ruling note: Fix size set to small (the observation gave small for a toast, big for a "Move to..." menu); the menu is left out as unverified need.

#### rest-assets-06 [Minor] [small] Broken thumbnails for audio assets show the file name beside a broken-image icon
- Profiles: desktop-1920 (visible); ipad-landscape (sibling tiles clipped)
- Observed: The two .wav tiles show a broken-image glyph and wrapped alt text ("mock-ambience-1.wav") instead of an audio icon.
- Evidence: media/before/rest-assets/desktop-1920/gm/07-open-asset-browser.png
- Cause (inferred from source): AssetGrid.svelte:185 renders an img with alt=original_name for every asset. The audio files may be mock data (unverified).
- Fix: Kind-based icon fallback on image error.
- Status: open

#### rest-assets-07 [Minor] [small] Folder creation field has no visible submit and no success message
- Profiles: desktop-1920, ipad-landscape
- Observed: "New folder..." is a bare input with no button or hint; the folder just appears in the tree and the field keeps its focus outline (204 ms desktop, 815 ms iPad).
- Evidence: media/before/rest-assets/desktop-1920/gm/09-create-folder.png
- Fix: Add "Press Enter to create" placeholder or an explicit Add button.
- Status: open

#### rest-assets-08 [Minor] [small] Slow, silent feedback for folder creation on iPad and for entering the world
- Profiles: desktop-1920, ipad-landscape
- Observed: iPad create-folder 815 ms and enter-world 698 ms, desktop enter-world 496 ms: all under 1 s but several times the 0.1 s threshold, with no spinner or pending state in the screenshot taken after.
- Evidence: media/before/rest-assets/ipad-landscape/gm/05-enter-world.png
- Fix: Add a short pending indicator on the field or button.
- Status: open
- Same as gm-scene-prep-09 (Enter world takes 0.5 to 1 s with no pending state).

#### rest-assets-09 [Minor] [small] Map canvas loads blank, then the scene pops in
- Profiles: desktop-1920, ipad-landscape
- Observed: On iPad the canvas is solid black at step 5, an empty grid at step 7, and at step 8 the beige map and two tokens have appeared. Desktop likewise: step 7 empty, step 8 populated, with no loading or placeholder state. Whether the upload caused the background to appear is not shown (inferred unlikely). Desktop layoutShift 0.033 at step 1.
- Evidence: media/before/rest-assets/desktop-1920/gm/08-upload-image.png
- Fix: Show a loading overlay until the scene is ready.
- Status: open
- Same as gm-scene-prep-08 (blank stage, no loading state).

#### rest-assets-10 [Minor] [small] Small controls and chips for touch
- Profiles: desktop-1920, ipad-landscape
- Observed: Kind/sort selects, grid/list toggles and Favorites are about 28-32 px tall; tag chips and their x are about 11-12 px type; the folder drag handle and pencil are ~12 px glyphs; the favourite star overlay is faint and tiny. Tiles have min-height 44px in AssetGrid.css (source), so tiles are fine.
- Evidence: media/before/rest-assets/ipad-landscape/gm/07-open-asset-browser.png
- Fix: 44 px minimum targets on coarse pointers.
- Status: open
- Cross-reference: Related to player-play-22 (touch targets on tablets).

#### rest-assets-11 [Minor] [small] Upload control is the native file input and its result row sits below the grid
- Profiles: desktop-1920, ipad-landscape
- Observed: The native "Choose Files / No file chosen" input sits mid-panel with no drop-zone cue (wording differs between Chromium and WebKit). The completion row appears under the grid, at the panel edge on desktop and not visible on iPad (no new tile or row visible there).
- Evidence: media/before/rest-assets/desktop-1920/gm/08-upload-image.png
- Fix: Put the status row directly under the upload control.
- Status: open
- Ruling note: Fix size set to small: the observation gave small for restyling the row and big for a drag-and-drop zone; the drop zone is left out as a new feature, not a defect.

#### rest-assets-12 [Polish] [small] Low-contrast placeholders, favourite stars and cryptic filter controls
- Profiles: desktop-1920, ipad-landscape
- Observed: Grey placeholders ("Add tag filter", "New folder...") on dark inputs are faint; stars over thumbnails are nearly invisible. The circular "VFX" chip and the blue ".*" regex button have no visible label and ".*" looks like a primary action. "All assets" loses its button look when a folder is selected.
- Evidence: media/before/rest-assets/desktop-1920/gm/07-open-asset-browser.png
- Fix: Raise placeholder contrast, label or tooltip VFX and the regex toggle.
- Status: open
- Same as gm-scene-prep-18 (low-contrast text).

#### rest-assets-13 [Polish] [small] Tool rail labels are truncated
- Profiles: desktop-1920, ipad-landscape
- Observed: "Select", "Regio(n)", "Meas(ure)", "Temp(late)", "cente(r)" are cut at the 48 px rail in every screen of the flow (outside the asset browser).
- Evidence: media/before/rest-assets/desktop-1920/gm/05-enter-world.png
- Fix: Widen the rail or use icons with tooltips.
- Status: open
- Same as gm-scene-prep-04 and gm-first-run-03 (tool rail labels).

## rest-settings-keys: Settings and keybindings

### Strengths

- Every step's feedback is well under 1 s on both profiles; in-flow steps are 44 to 157 ms on desktop and 122 to 226 ms on iPad, so no progress indicator is needed. Evidence: media/before/rest-settings-keys/desktop-1920/gm/07-open-settings.png
- Theme change applies live: panels, chat and top bar flip from dark to light on selection with zero layout shift (230 ms). Evidence: media/before/rest-settings-keys/desktop-1920/gm/09-change-theme.png
- The Settings panel opens in a clear order: heading, role, language, theme, an accent-coloured primary action ("New custom theme"), then a grouped Performance fieldset with a legend. Evidence: media/before/rest-settings-keys/desktop-1920/gm/07-open-settings.png
- Game settings rows show each control with an "Engine default" caption, so the user can see where a value comes from. Evidence: media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png
- The iPad login field shows a clear blue focus ring, and the keyboard estimate does not cover the username or password field (an estimate, not a real keyboard). Evidence: media/before/rest-settings-keys/ipad-landscape/gm/02-type-username-keyboard.png
- Top bar, tool strip and panel tabs are identical on both profiles and keep their place when the theme changes. Evidence: media/before/rest-settings-keys/ipad-landscape/gm/07-open-settings.png

### Findings

#### rest-settings-keys-01 [Blocker] [small] Settings and Game settings content is clipped with no scroll, so Save profile, game settings and keybindings are unreachable
- Profiles: desktop-1920, ipad-landscape
- Observed: The Settings panel cuts off mid-row ("Antialiasing" half visible at the 1048 px edge on desktop). After Game settings opens, Settings shrinks to a sliver ending at the "Performance" legend and Game settings is cut at the next "Engine default". No scrollbar or hint. Keybindings and Save profile never appear; steps 08, 12 and 13 are blocked on both profiles. The panel does not scroll (observed: a wheel changed no scrollTop; content about 4,478 px inside a 308 px container).
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/13-rebind-action.png
- Cause (inferred from source): Measured directly: docked panel content is not a scroll container and the dock group is overflow hidden; not confirmed in panel source by the reviewer. The keybinding UI is in src/modules/settings/src/KeybindingsSection.svelte (lines 113 to 124), below the clipped area.
- Fix: Make each panel body its own vertical scroll container (overflow-y auto, min-height 0).
- Status: open
- Same as gm-first-run-01 (Settings panel clipped, does not scroll).
- Ruling note: Fix size changed from big to small: the identical fix is already filed small as gm-first-run-01 and rest-backups, and the observation itself named the per-panel overflow:auto mitigation as small. Severity unchanged. The hedge about iPad scrolling is dropped: the clipping shows in the screenshot.

#### rest-settings-keys-02 [Major] [big] Opening Game settings docks it under Settings and squeezes Settings to about 40 px of content
- Profiles: desktop-1920, ipad-landscape
- Observed: Step 11 adds Game settings as a third stacked panel in the right column. Chat keeps a large empty area (about 190 px blank above the Settings tab on desktop) while Settings loses its content and Game settings gets a short strip. The Settings panel jumped from y 545 (step 07) to y 377 (step 11) on desktop, unannounced.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png
- Fix: Open settings-type panels as tabs in the same dock group, or give a new panel the whole column height.
- Status: proposed
- Same as gm-first-run-04 (default dock split) and gm-session-combat-audio-05 (second panel squeezes the dock).

#### rest-settings-keys-03 [Major] [big] No section navigation or saved/undo feedback in Settings
- Profiles: desktop-1920, ipad-landscape
- Observed: Across all screenshots no Keybindings heading, Rebind or Reset control, and no "Saved" toast appears after the theme change; it applies instantly with no sign it is saved and no undo. Keybinding discoverability depends on scrolling that the panel does not offer.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/09-change-theme.png
- Cause (inferred from source): src/modules/settings/src/KeybindingsSection.svelte exists with rebind and clear buttons (lines 113 to 124), but sits below the clipped area.
- Fix: Add a section navigation (Profile, Appearance, Performance, Keybindings) at the top of Settings, and a saved indicator.
- Status: proposed
- Ruling note: Title narrowed to what is not caused by clipping; reach of Keybindings is already the Blocker above. Severity (Major, inferred from absence in view) and size (big, counted as big because navigation is added) are as the observation.

#### rest-settings-keys-04 [Minor] [small] Game settings body has no inner padding; text sits flush against the panel edge
- Profiles: desktop-1920, ipad-landscape
- Observed: In Game settings the heading and labels start at x=988, the panel edge, while Settings text starts at x=1003 (15 px inset). On iPad 624 vs 640.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png
- Cause (inferred from source): A search of GameSettingsPanel.svelte for "padding" found no padding rule in its style block; Settings.svelte line 164 has padding: var(--space-4). Not confirmed for the whole stylesheet.
- Fix: Use the same padding token as Settings on the Game settings root.
- Status: open

#### rest-settings-keys-05 [Minor] [small] Game settings rows read as unlabeled: the "Engine default" caption sits on its own line, detached from its control
- Profiles: desktop-1920, ipad-landscape
- Observed: Each setting takes two equal-weight lines (label+select, then "Engine default") at the same size and colour with no extra space between pairs, so it is hard to see which caption belongs to which setting. A reset button (reset-to-system in source) is not visible in any screenshot.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png
- Fix: Make the provenance caption smaller and muted, indent it under the control, and add more space between groups than within them.
- Status: open

#### rest-settings-keys-06 [Minor] [small] In the light theme, icons and tab titles in panel headers and top bar are very faint
- Profiles: desktop-1920, ipad-landscape
- Observed: After switching to Slate (light), the top-bar wrench icon and the Chat, Settings and Game settings tab icons and titles render in pale lavender/grey on a near-white bar and look disabled. Judged by eye, not pixel-sampled; likely below 3:1.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/09-change-theme.png
- Fix: Use the primary or secondary text token for tab titles and icons in light mode; verify 4.5:1 for text and 3:1 for icons.
- Status: open

#### rest-settings-keys-07 [Minor] [small] Settings controls are small for touch, and the Performance radios render at very different sizes
- Profiles: ipad-landscape
- Observed: Language and Theme selects are about 24-25 px tall and "New custom theme" about 40 px. The Performance radios appear as large 44 px circles with their labels not visible, where desktop shows small radios with labels beside them. Emulated WebKit; real device sizing could differ.
- Evidence: media/before/rest-settings-keys/ipad-landscape/gm/07-open-settings.png
- Fix: Set a 44 px minimum height on selects, radios and their labels for coarse pointers.
- Status: open
- Cross-reference: Related to player-play-22 (touch targets on tablets).

#### rest-settings-keys-08 [Minor] [small] The map behind the panels is blank or black on iPad while the panel opens
- Profiles: ipad-landscape
- Observed: At step 07 the iPad stage is solid black with no grid or tokens (desktop shows a dark grid). By step 09 it is dark navy with a grid and no tokens, while desktop shows a tan grid with two blue tokens. No loading indicator on the stage. iPad step 09 feedback 474 ms vs desktop 230 ms. Unclear whether slow or failed to render (WebGL in emulated WebKit may be the cause); unverified.
- Evidence: media/before/rest-settings-keys/ipad-landscape/gm/07-open-settings.png
- Fix: Show a loading placeholder on the stage until the first frame is drawn.
- Status: open
- Same as gm-scene-prep-08 (blank stage, no loading state).

#### rest-settings-keys-09 [Polish] [small] The Theme select list opens over, and hides, the Role and Language rows
- Profiles: desktop-1920
- Observed: The native option list opens upward over the Role line ("Role: gr" is cut) and the Language label, in a small OS-style font. This is the browser's native picker in a screenshot and may differ elsewhere.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/09-change-theme.png
- Fix: None required; optionally style selects to the theme.
- Status: open
- Cross-reference: Related to gm-scene-prep-16 (native selects).

#### rest-settings-keys-10 [Polish] [small] Settings and Game settings are two panels with near-identical titles, and each repeats its tab title as a heading
- Profiles: desktop-1920, ipad-landscape
- Observed: Two panels titled "Settings" and "Game settings" are launched separately, each with a heading repeating the tab title, wasting about 60 px of the tight panel height. Icons are wrench versus gear.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png
- Fix: Drop the duplicated in-panel heading or rename to "My settings" and "World settings". Merging is not proposed.
- Status: open

## rest-backups: Backups

### Strengths

- The Settings panel opens in 81 ms on desktop and 170 ms on iPad, which feels instant. Evidence: media/before/rest-backups/desktop-1920/gm/07-open-settings.png
- Settings docks beside chat without covering the map; the heading, role line and Language/Theme labels are legible with good contrast on the dark theme. Evidence: media/before/rest-backups/desktop-1920/gm/07-open-settings.png
- The iPad layout keeps the same arrangement as desktop with tablet-friendly sizes (blue "New custom theme" about 44 px tall, larger radios and selects). Evidence: media/before/rest-backups/ipad-landscape/gm/07-open-settings.png
- Login and enter-world give feedback within 0.1-0.7 s with no layout shift on iPad. Evidence: media/before/rest-backups/ipad-landscape/gm/05-enter-world.png

### Findings

#### rest-backups-01 [Blocker] [small] The Backups section cannot be reached: the Settings panel does not scroll
- Profiles: desktop-1920, ipad-landscape
- Observed: The Settings panel shows Role, Language, Theme, New custom theme and Performance, then is cut off at the panel bottom (desktop: "Antialiasing" row sliced at the status bar; iPad: Performance radios cut mid-circle). The create-backup target was offscreen and the step blocked; steps 08-12 look identical to step 07, so nothing about backups ever appears. The panel does not scroll (observed: a wheel changed no scrollTop at 1920 and 1366).
- Evidence: media/before/rest-backups/desktop-1920/gm/08-create-backup.png
- Cause (inferred from source): The dock group clips with overflow hidden and the panel content is not a scroll container (measured directly). The backups UI is src/modules/settings/src/BackupManager.svelte, a section inside the settings panel (per run note). The dock-clip behaviour is shared with Actors and Audio panels.
- Fix: Make the settings panel body scroll (overflow auto, min-height 0 in the dock content) with a visible scrollbar.
- Status: open
- Same as gm-first-run-01 (Settings panel clipped, does not scroll).

#### rest-backups-02 [Major] [big] Settings panel is squeezed into the lower half of the right column under an empty chat
- Profiles: desktop-1920, ipad-landscape
- Observed: Opening Settings splits the right column; Chat keeps about 500 px of empty space while Settings gets about 500 px (desktop, 545-1048) or about 380 px (iPad, 422-802) of a very long form.
- Evidence: media/before/rest-backups/desktop-1920/gm/07-open-settings.png
- Cause (inferred from source): Default dock arrangement places new panels in the existing right-hand group, splitting it (inferred).
- Fix: Give new panels the larger share, or open Settings as a floating or full-height panel; or allow the splitter to be dragged (not verified here).
- Status: proposed
- Same as gm-first-run-04 (default dock split).

#### rest-backups-03 [Major] [small] No cue that the settings content continues below the fold
- Profiles: desktop-1920, ipad-landscape
- Observed: The last visible row is clipped mid-line ("Antialiasing" on desktop, radio circles on iPad) with no scrollbar, fade or "more" cue. A user cannot know a Backups section exists.
- Evidence: media/before/rest-backups/ipad-landscape/gm/07-open-settings.png
- Fix: Visible scrollbar plus a section index at the top of Settings.
- Status: open

#### rest-backups-04 [Minor] [small] Settings form has weak hierarchy and unstyled native controls on desktop
- Profiles: desktop-1920
- Observed: Language and Theme render as small native selects (about 20 px high) beside the large blue "New custom theme" button; the render-scale slider shows its value "1.00" detached to the right. The heading "Settings" repeats the tab title directly above it.
- Evidence: media/before/rest-backups/desktop-1920/gm/07-open-settings.png
- Fix: Use one control height for selects and buttons, drop the duplicate heading, group rows in labelled sections with consistent spacing.
- Status: open
- Cross-reference: Related to gm-scene-prep-16 (native selects).

#### rest-backups-05 [Minor] [small] Small touch targets on iPad in selects and the panel menu
- Profiles: ipad-landscape
- Observed: The Language select (about 40 x 24 px) and the panel kebab glyph are small; the Settings tab strip is about 40 px tall. Emulated touch, not a real device.
- Evidence: media/before/rest-backups/ipad-landscape/gm/07-open-settings.png
- Fix: Raise tap area to at least 44 px for selects and the panel menu on coarse pointers.
- Status: open
- Cross-reference: Related to player-play-22 (touch targets on tablets).

#### rest-backups-06 [Polish] [small] Left tool rail truncates labels
- Profiles: desktop-1920
- Observed: "Select / Move", "Meas", "Temp", "Regio", "Cente on my token" are cut or wrapped inside a rail about 50 px wide. Not specific to backups but visible on this flow's screens.
- Evidence: media/before/rest-backups/desktop-1920/gm/05-enter-world.png
- Fix: Icons with tooltips, or a wider rail.
- Status: open
- Same as gm-scene-prep-04 and gm-first-run-03 (tool rail labels).

#### rest-backups-07 [Polish] [small] Layout shift at app open on desktop
- Profiles: desktop-1920
- Observed: layoutShift 0.033 at step 1 (under the 0.1 "good" threshold). Not visible in the opened screenshots.
- Evidence: media/before/rest-backups/desktop-1920/gm/05-enter-world.png
- Fix: None required; monitor.
- Status: open
- Same as gm-first-run-15 / gm-session-table-22 (small layout shift on first paint).
- Ruling note: Evidence is run.json step 01 (no screenshot shows the shift); the enter-world screenshot is the nearest frame.

Not judged (no finding): backup action feedback, create progress, restore and delete confirmations and empty states could not be judged because no screenshot reaches the Backups section. Source suggests a progress toast and a restore confirmation with "Restore and stop" (BackupManager.svelte lines 86 and 121-125, read via grep only); unverified. Re-run after the scroll fix.

## rest-panels: Panel layout and arrangement

### Strengths

- The launcher lists every panel in one short list with an icon and a plain label, opening at the top left under its trigger. Evidence: media/before/rest-panels/desktop-1920/gm/06-open-launcher.png
- Panel operations answer fast on desktop: launcher 62 ms, open-notes 76 ms, pop-out 105 ms, close 111 ms against a 5 ms floor. Evidence: media/before/rest-panels/desktop-1920/gm/09-pop-out-panel.png
- Opening Notes gives clear, immediate arrangement feedback; the active tab is distinguishable (brighter label, raised background). Evidence: media/before/rest-panels/desktop-1920/gm/07-open-notes.png
- Dragging the Notes tab produced a coherent split: Chat on top with its composer, Notes below with its own tab strip, nothing clipped. Evidence: media/before/rest-panels/desktop-1920/gm/08-drag-tab-to-other-dock.png
- Resizing the stage/dock sash reflows the chat composer live; no control is cut off. Evidence: media/before/rest-panels/desktop-1920/gm/11-resize-split.png
- Pop-out keeps the panel content intact in a bordered floating window; docking back and closing restore a clean Chat-only layout with no gap. Evidence: media/before/rest-panels/desktop-1920/gm/12-dock-panel-back.png
- Layout stability: layoutShift is 0 for every step after the first on desktop. Evidence: media/before/rest-panels/desktop-1920/gm/13-close-panel.png
- Disabled Send and empty-name Create buttons are visibly dimmed compared with active blue buttons. Evidence: media/before/rest-panels/desktop-1920/gm/07-open-notes.png

### Findings

#### rest-panels-01 [Major] [small] Floating window cannot be moved by its titlebar
- Profiles: desktop-1920 (observed); ipad-landscape not observable (touch-drag unavailable)
- Observed: After pop-out the Notes window sits at the same position after the "move" step; the drag at the titlebar centre was blocked because the titlebar is covered by the top resize handle (coveredBy div.dv-resize-handle-top). The titlebar is a thin empty strip above the tab strip. On iPad the step was skipped by the tool; only the direct measurement supports the problem there.
- Evidence: media/before/rest-panels/desktop-1920/gm/10-move-floating-panel.png
- Cause (inferred from source): Measured directly: the 24 px top resize handle (44 px on touch) overlaps the 22 px titlebar; about 10 px stay grabbable on desktop, none on touch.
- Fix: Put the resize handle outside the titlebar (or shrink it and raise the titlebar above it) so the whole titlebar drags; on touch keep a 44 px handle only on edges that do not overlap the titlebar.
- Status: open

#### rest-panels-02 [Major] [small] Tool rail overflows the viewport on iPad
- Profiles: ipad-landscape (desktop fits almost to the status bar)
- Observed: The rail is cut at "Cente / on" at the bottom edge of the 834 px viewport; the emote buttons and the rest of "Center on my token" are not visible. On desktop the rail ends at the fourth emote, touching the status bar.
- Evidence: media/before/rest-panels/ipad-landscape/gm/05-enter-world.png
- Fix: Collapse the snap settings and emotes into a menu on short viewports, or make the rail a scroll container.
- Status: open
- Same as gm-session-table-06 and player-join-01 (tool rail runs off the bottom).
- Ruling note: Severity kept Major. The observation's hedge about whether the rail scrolls on iPad is dropped: iPad WebKit cannot scroll in this tool, so that question is not counted; the visible cut-off at the viewport edge is the finding. Fix size small (the big option, regrouping tools, is not required).

#### rest-panels-03 [Minor] [small] Tool rail labels are clipped
- Profiles: desktop-1920, ipad-landscape
- Observed: Rail buttons show cut-off words: "Select / Move" wraps over three lines and the right edge cuts the "t", "Regio", "Meas", "Temp", "Cente on my token", "Snap: cell cente". Wrapped labels make buttons uneven in height.
- Evidence: media/before/rest-panels/desktop-1920/gm/05-enter-world.png
- Fix: Widen the rail to fit the longest label or use icons with short labels/tooltips, and stop wrapping inside the button.
- Status: open
- Same as gm-scene-prep-04 and gm-first-run-03 (tool rail labels).

#### rest-panels-04 [Minor] [big] No way to reset the panel layout
- Profiles: desktop-1920, ipad-landscape
- Observed: After dragging, popping out and resizing, nothing offers to restore the default arrangement. The Panels menu lists only panels (run note "reset-layout: no such control").
- Evidence: media/before/rest-panels/desktop-1920/gm/06-open-launcher.png
- Fix: Add "Reset layout" at the bottom of the Panels menu with a confirmation or an undo toast.
- Status: proposed

#### rest-panels-05 [Minor] [small] Launcher shows no open state; items toggle
- Profiles: desktop-1920, ipad-landscape
- Observed: Chat is open but its menu item looks identical to closed panels (no check, dot or highlight). Measured directly, tapping an open panel's item minimizes it, which the menu does not signal.
- Evidence: media/before/rest-panels/desktop-1920/gm/06-open-launcher.png
- Fix: Mark open panels with a check or highlight and label the action (hide vs open).
- Status: open

#### rest-panels-06 [Minor] [small] Close, dock and pop-out live only behind a tiny tab menu
- Profiles: desktop-1920, ipad-landscape
- Observed: Panel tabs show only a name and a three-dot glyph (about 4 px wide on screen); there is no close control on the tab or floating window. The script uses button.sc-tab-menu-btn for pop-out, dock back and close, and the menu itself was never captured. Touch target size is an estimate from the screenshot.
- Evidence: media/before/rest-panels/desktop-1920/gm/09-pop-out-panel.png
- Fix: Enlarge the menu button's hit area to at least 44 px on touch and add an accessible tooltip.
- Status: open
- Ruling note: Fix size set to small: the observation gave small for target size and tooltip, big for a visible close button on every tab; the close button is not included here.

#### rest-panels-07 [Minor] [small] Stage renders late, with no loading state
- Profiles: desktop-1920, ipad-landscape
- Observed: On desktop the stage shows an empty dark grid with a single dot in steps 5-9; by step 11 a beige map and two blue tokens appear with no indicator in between. On iPad the stage is solid black in every step after entering the world (may be an emulation limit, unverified). Enter-world 419 ms desktop, 618 ms iPad.
- Evidence: media/before/rest-panels/desktop-1920/gm/11-resize-split.png
- Fix: Show a "Loading scene" placeholder until the scene art is drawn.
- Status: open
- Same as gm-scene-prep-08 (blank stage, no loading state).

#### rest-panels-08 [Minor] [big] Notes opens in different places on the two profiles
- Profiles: desktop-1920, ipad-landscape
- Observed: Notes opens as a split under Chat on both desktop-1920 and ipad-landscape, and the chat composer stays visible.
- Withdrawn: the two profiles place Notes the same way; the earlier observation was wrong.
- Evidence: media/before/rest-panels/desktop-1920/gm/07-open-notes.png; media/before/rest-panels/ipad-landscape/gm/07-open-notes.png
- Fix: Choose one default placement rule and show a highlight on the new panel.
- Status: skipped
- Cross-reference: Related to gm-first-run-04 (default dock arrangement).

#### rest-panels-09 [Minor] [small] Chat panel is a large empty area with no empty state
- Profiles: desktop-1920, ipad-landscape
- Observed: Chat takes about half the width and nearly the full height; below the composer is a blank region with no "No messages yet" text. The composer sits at the top. Measured directly, the composer is pushed off the top once messages arrive; not visible here.
- Evidence: media/before/rest-panels/desktop-1920/gm/05-enter-world.png
- Fix: Add an empty-state line and keep the composer pinned at the bottom.
- Status: open
- Same as gm-session-table-05 (empty chat text) and gm-first-run-04 (default dock split).
- Ruling note: Fix size set to small: the observation gave small for the empty-state line, big for changing the default split; the split is covered by gm-first-run-04 and the placement finding above.

#### rest-panels-10 [Minor] [small] Chat composer controls are visually inconsistent
- Profiles: desktop-1920, ipad-landscape (worse on iPad)
- Observed: The "Message #General" placeholder is a small dim monospace; the Notes search placeholder is sans. On iPad the "Myself" and "Roll mode" selects and the placeholder render in a serif font. Placeholder grey on dark looks low in contrast (judged by eye).
- Evidence: media/before/rest-panels/ipad-landscape/gm/05-enter-world.png
- Fix: Make form controls inherit the UI font and use a placeholder colour that meets 4.5:1.
- Status: open
- Same as gm-first-run-08 (unstyled, serif form controls).

#### rest-panels-11 [Minor] [small] Channel filters all look selected
- Profiles: desktop-1920, ipad-landscape
- Observed: All, General, GM and the gear and @doc buttons share the same bright blue fill; only the bold "All" hints at selection.
- Evidence: media/before/rest-panels/desktop-1920/gm/05-enter-world.png
- Fix: Use a filled style for the active channel and an outlined or neutral style for the others.
- Status: open
- Same as player-join-11 (chat tabs do not show which is active).

#### rest-panels-12 [Minor] [small] Notes panel rows are ambiguous and stretched
- Profiles: desktop-1920, ipad-landscape
- Observed: The "Notes" heading repeats the tab name; the single note "Mock Briefing" is followed by "Delete" and "Move to" buttons that read like three sibling items; a grip glyph has no label; the search field spans the full 930 px width while controls cluster at the left. No Delete confirmation visible (not exercised).
- Evidence: media/before/rest-panels/desktop-1920/gm/07-open-notes.png
- Fix: Drop the duplicate heading, put row actions in a row-level group, and cap the content width.
- Status: open
- Cross-reference: Related to player-play-23 (Notes rows put Delete beside the note name).

#### rest-panels-13 [Minor] [small] The dock sash has no visible affordance
- Profiles: desktop-1920 (touch not observable)
- Observed: The boundary between stage and chat dock is a barely visible line; nothing suggests it can be dragged (the drag worked: dock widened from x~988 to x~836). iPad step 11 skipped by the tool.
- Evidence: media/before/rest-panels/desktop-1920/gm/11-resize-split.png
- Fix: Add a hover and focus highlight and a larger hit area on touch.
- Status: open

#### rest-panels-14 [Polish] [small] Launcher icons and labels are ambiguous
- Profiles: desktop-1920, ipad-landscape
- Observed: FX and Conditions share the same sparkle icon; "Game settings" and "Settings" sit side by side with different gear/wrench icons but similar names; the trigger reads "Panels" with a hamburger.
- Evidence: media/before/rest-panels/desktop-1920/gm/06-open-launcher.png
- Fix: Give Conditions a distinct icon and rename one settings item (for example "World settings").
- Status: open
- Same as player-character-20 (shared sparkle icon).

#### rest-panels-15 [Polish] [small] Floating window shows a blank titlebar above the tab strip
- Profiles: desktop-1920, ipad-landscape
- Observed: The popped-out Notes window has an empty ~22 px bar, then a second bar with the tab; the title is not in the titlebar. On iPad a "v 1" tab-list badge also shows in the right of the strip.
- Evidence: media/before/rest-panels/desktop-1920/gm/09-pop-out-panel.png
- Fix: Put the panel name in the titlebar or merge the two bars; hide the single-tab badge.
- Status: open
- Same as player-character-16 (sheet window has an empty title strip).

#### rest-panels-16 [Polish] [small] Top bar details are cryptic
- Profiles: desktop-1920, ipad-landscape
- Observed: The header shows the raw world UUID, and three identical "U" avatar circles told apart only by a coloured dot.
- Evidence: media/before/rest-panels/desktop-1920/gm/05-enter-world.png
- Fix: Show the world name and use distinct initials or names in tooltips.
- Status: open
- Same as gm-first-run-06 and player-join-12 (raw world id, identical "U" badges).

#### rest-panels-17 [Polish] [small] iPad panel operations take about 0.4-0.5 s
- Profiles: ipad-landscape
- Observed: Pop-out 394 ms, dock back 482 ms, close 389 ms against 105, 163 and 111 ms on desktop (floor 10.9 ms); over 0.1 s, under 1 s, no transition visible between screenshots. Emulated, so absolute values may be inflated.
- Evidence: media/before/rest-panels/ipad-landscape/gm/09-pop-out-panel.png
- Fix: Add a brief transition or pressed state so the tap registers.
- Status: open
- Cross-reference: Related to player-play-18 (taps take 0.4 to 0.9 s with no pressed state).

## Functional bugs

None confirmed in any of the five flows. Items the observation files raised as questions, not bugs: rest-assets (map background and two tokens appear after upload; cause not shown), rest-notes-tables (script note about row-text saving, step skipped), rest-panels (iPad stage black, possibly emulation). The black-hexagon suspected bug from the combat flows does not appear in these observation files and is not added here.

## Proposals

<a id="p-rest-notes-tables-04"></a>

### P-rest-notes-tables-04: Empty Chat holds half the column while Notes and Tables are squeezed
- Problem: Chat takes about half the dock height while empty; Notes and Tables share what is left and clip.
- Screenshots: media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png
- Proposed change:

```
Dock (right column)
  now:  [ Chat 50% | empty ] [ Notes 25% ] [ Tables 25% ]
  new:  [ Chat min height, grows with messages ] [ Notes | Tables as tabs, rest of column ]
```
- What it affects: Default panel arrangement and PanelsController placement rules; every flow that opens a panel. Overlaps gm-first-run-04.
- Recommendation: Do once, in one dock-split change shared with the other flows.

<a id="p-rest-notes-tables-11"></a>

### P-rest-notes-tables-11: Notes have no folders while tables do
- Problem: Notes cannot be grouped in folders while tables can.
- Screenshots: media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png
- Proposed change:

```
Notes panel
  now:  [search] [name][Create]  note rows
  new:  [search] [name][Create] [New folder...]
        > Folder  (nested note rows)
        note rows
```
- What it affects: Notes module, note document parent rules, drag and Move to; server note placement already allows parent nesting.
- Recommendation: Backlog; low urgency, Minor. Match the Tables folder pattern.

<a id="p-rest-assets-02"></a>

### P-rest-assets-02: Default arrangement gives half the right dock to an empty chat while Assets is cramped
- Problem: Assets shares the right dock with an empty Chat; folders, filters, grid and preview are squeezed and clipped.
- Screenshots: media/before/rest-assets/desktop-1920/gm/07-open-asset-browser.png
- Proposed change:

```
Right dock
  now:  [ Chat ~500px empty ] [ Assets ~500px ]
  new:  [ Chat collapsed to composer ] [ Assets fills column ]  + "Reset layout" in Panels menu
```
- What it affects: Default dock arrangement and Panels menu; all docked panels. Overlaps gm-first-run-04.
- Recommendation: Fix with the shared dock-split change; add Reset layout (see rest-panels).

<a id="p-rest-settings-keys-02"></a>

### P-rest-settings-keys-02: Opening Game settings docks it under Settings and squeezes Settings to about 40 px of content
- Problem: Opening Game settings splits the right column three ways; Settings is squeezed to a sliver and Chat keeps blank space.
- Screenshots: media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png
- Proposed change:

```
Right dock
  now:  [ Chat ] [ Settings (sliver) ] [ Game settings (strip) ]
  new:  [ Chat ] [ Settings | Game settings  (tabs, full height) ]
```
- What it affects: Panel placement rules for new panels; the Panels menu. Overlaps gm-first-run-04.
- Recommendation: Fold into the shared dock-split change; tabs in the same group is the cheaper variant.

<a id="p-rest-settings-keys-03"></a>

### P-rest-settings-keys-03: No section navigation or saved/undo feedback in Settings
- Problem: Settings has no way to jump to its sections and gives no sign that a change was saved.
- Screenshots: media/before/rest-settings-keys/desktop-1920/gm/09-change-theme.png
- Proposed change:

```
Settings panel
  now:  Role / Language / Theme / Performance ... (long form)
  new:  [Profile] [Appearance] [Performance] [Keybindings] [Backups]   (sticky nav)
        section content below; "Saved" note beside each changed control
```
- What it affects: Settings module layout, KeybindingsSection and BackupManager entry points.
- Recommendation: Do after the scroll fix; the nav also solves backups discoverability (rest-backups).

<a id="p-rest-backups-02"></a>

### P-rest-backups-02: Settings panel is squeezed into the lower half of the right column under an empty chat
- Problem: Settings, a long form, gets half the right column while an empty Chat holds the other half.
- Screenshots: media/before/rest-backups/desktop-1920/gm/07-open-settings.png
- Proposed change:

```
Right dock
  now:  [ Chat ~500px empty ] [ Settings ~500px ]
  new:  [ Chat collapsed to composer ] [ Settings full height, sections nav on top ]
```
- What it affects: Default dock arrangement; all docked panels. Overlaps gm-first-run-04.
- Recommendation: Fold into the shared dock-split change.

<a id="p-rest-panels-04"></a>

### P-rest-panels-04: No way to reset the panel layout
- Problem: After dragging, popping out and resizing, the user cannot return to the default arrangement.
- Screenshots: media/before/rest-panels/desktop-1920/gm/06-open-launcher.png
- Proposed change:

```
Panels menu
  now:  Chat / Notes / ... (panels only)
  new:  Chat / Notes / ...
        ----------
        Reset layout   (confirm or undo toast)
```
- What it affects: Panels menu, PanelsController layout reset, per-world panelLayout persistence.
- Recommendation: Do it; cheap, and it makes every dock experiment safe.

<a id="p-rest-panels-08"></a>

### P-rest-panels-08: Notes opens in different places on the two profiles
- Withdrawn: the two profiles place Notes the same way; the earlier observation was wrong.
- Problem: Notes lands as a hidden tab on desktop but as a split on iPad, so placement is unpredictable.
- Screenshots: media/before/rest-panels/desktop-1920/gm/07-open-notes.png
- Proposed change:

```
Open new panel
  now:  desktop = tab behind Chat; iPad = split under Chat
  new:  one rule on all profiles (new panel visible beside or below, highlighted for 1 s)
```
- What it affects: Default placement logic in module-panels; compact versus wide behaviour. Overlaps gm-first-run-04.
- Recommendation: Decide the rule together with the shared dock-split change.

## Harness issues

- rest-notes-tables (desktop-1920, ipad-landscape): Step 10 edit-note-body aimed at a button the UI clips (UI cause, see rest-notes-tables-01); not a script fault, but dependent steps 11-12 are skipped.
- rest-notes-tables (desktop-1920, ipad-landscape): Step 17 name-table aimed at a field below the panel fold (UI cause, rest-notes-tables-02). Steps 18-21 skipped as dependents, so create-table, add-row and row text are untested.
- rest-notes-tables (ipad-landscape): Step 15 open-weather-table blocked (UI cause, rest-notes-tables-02); step 16 draw skipped on iPad, so the draw is unchecked there.
- rest-notes-tables (desktop-1920, ipad-landscape): Step 22 close-table-sheet skipped because it depends on create-table, although the Mock Weather sheet opened at step 15 was open and closable. The dependency is wrong; the note sheet from step 09 was never closed either.
- rest-notes-tables (desktop-1920, ipad-landscape): run.json notes say "type-row-text ... the sheet shows no visible sign that the row text was saved" though the step was skipped; the note is stale or inconsistent.
- rest-notes-tables (ipad-landscape): The keyboard estimate covers only the single typed field; no *-keyboard.png was listed for step 08.
- rest-assets (ipad-landscape): Step 10 move-asset-to-folder skipped, "touch-drag not available on webkit" (tool limit). Steps 11, 13, 14, 15, 16 skipped as dependents.
- rest-assets (ipad-landscape): Step 12 open-asset-preview blocked. The UI cause is the clipped panel (rest-assets-01), but the script also targeted the first asset-tile after the drag step was skipped, a tile below the fold; the preview, tag, search and delete flow has no iPad evidence.
- rest-assets (desktop-1920): Step 15 delete-asset blocked on a UI cause (rest-assets-01); step 16 skipped. The delete confirmation (PreviewPane.svelte:252-272, source) was never seen on screen.
- rest-assets (desktop-1920): Step 10 drag shows no intermediate drag frame; only the end state is available.
- rest-assets (desktop-1920, ipad-landscape): The walk never scrolls inside the panel (scrolled=false everywhere), so clipped content could not be reached even where a scroll container exists.
- rest-settings-keys (desktop-1920, ipad-landscape): Steps 08 save-profile, 12 toggle-a-setting and 13 (rebind on desktop, reset-keybinding on iPad) blocked as offscreen; the cause is a non-scrolling panel (rest-settings-keys-01), not a script fault. No scroll was tried (scrolled false).
- rest-settings-keys (desktop-1920, ipad-landscape): Blocked-step selectors are generated Svelte class hashes (button.svelte-snej7z, button.svelte-8dbhub); brittle, a data-testid would be sturdier.
- rest-settings-keys (desktop-1920): Step 14 reset-keybinding skipped because step 13 was blocked; not a UI problem by itself.
- rest-settings-keys (ipad-landscape): The iPad script has no rebind step and goes from toggle-a-setting to reset-keybinding, so the profiles do not compare step for step; the reset step has no precondition that a binding was changed.
- rest-settings-keys (desktop-1920, ipad-landscape): Step 09 change-theme: "native picker emulated"; the script sets the select value, so the touch select flow on iPad was not exercised.
- rest-settings-keys (desktop-1920, ipad-landscape): Only the gm role exists, so user-versus-game settings permission differences were not walked.
- rest-backups (desktop-1920, ipad-landscape): Step 08 create-backup targeted button.svelte-180kttk, offscreen (UI cause, rest-backups-01); the selector is a generated Svelte class hash, brittle.
- rest-backups (desktop-1920, ipad-landscape): Steps 09-12 skipped as dependents; their screenshots are repeats of step 07 and carry no new information.
- rest-backups (desktop-1920, ipad-landscape): Run note "open-backups: no such control" is correct: there is no separate backups entry point (see rest-backups-03); not a harness fault.
- rest-backups (ipad-landscape): WebKit cannot scroll in this tool, so a scroll step could not be exercised there even if the panel scrolled.
- rest-panels (ipad-landscape): Steps 8, 10, 11 skipped, "touch-drag not available on webkit" (tool limit). Tab-drag, window-move and sash-resize have no iPad evidence.
- rest-panels (ipad-landscape): Step 8 and step 11 screenshots are identical to their predecessors (7 and 10) because nothing was done.
- rest-panels (ipad-landscape): The stage is black from step 5 on, likely emulated WebKit without a working scene renderer (unverified); the iPad stage is not evaluated.
- rest-panels (desktop-1920): Step 10 blocked with a UI cause (rest-panels-01), not a harness fault.
- rest-panels (desktop-1920, ipad-landscape): The mid-drag state (drop-zone previews) is not captured, only the end state; the tab menu opened in steps 9, 12, 13 is never captured, so its labels cannot be judged.
- rest-panels (desktop-1920, ipad-landscape): Chat was already open, so the launcher was used only for Notes. The script assumes both profiles start from the same layout, and Notes opens the same way on both (rest-panels-08 was withdrawn).
