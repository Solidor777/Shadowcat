# Observations: rest-notes-tables on desktop-ipad

Scope: flow rest-notes-tables (notes and rollable tables), role gm, profiles desktop-1920 and ipad-landscape. Paths are relative to docs/ux-audit/. Source read only to explain problems. The iPad profile is emulated (Playwright WebKit touch emulation), not a real device; the keyboard figure is an estimate. No video was watched.

## Run facts

- desktop-1920: chromium, emulated=false, outcome "complete", floorMs 4.30. Of 22 steps: 12 ok, 3 blocked/skipped chain starts (step 10 blocked, step 17 blocked), 8 skipped as dependents. Feedback: open-app 346 ms (layoutShift 0.033), enter-world 493 ms, all others 41-123 ms. Source: media/before/rest-notes-tables/desktop-1920/gm/run.json
- ipad-landscape: webkit, emulated=true, outcome "complete", floorMs 30.42. Steps 10, 15, 17 blocked (offscreen), the rest of the notes/table steps skipped. Feedback: enter-world 705 ms, type-note-title 469 ms (keyboard.covered=true, fieldBottom 674.5 vs keyboardTop 483.7), type-password 365 ms, create-note 305 ms, others 171-287 ms. layoutShift 0 on every step (not measured on WebKit per the brief, so unverified). Source: media/before/rest-notes-tables/ipad-landscape/gm/run.json
- Notes recorded by the script (both profiles): no formatting toolbar in the note editor (format-bold left out); notes panel has no folders (create-folder, move-note-to-folder left out); chat panel already open.
- Steps never exercised on either profile: edit/save note body, name/create table, add row, row text, close table sheet. Table draw ran on desktop only.

## Strengths

- S1. The launcher lists all 12 panels with an icon and a plain-language label, in one short menu; Notes and Tables are found in one tap each (63 ms and 51 ms on desktop, 214/171 ms on iPad). Evidence: media/before/rest-notes-tables/desktop-1920/gm/06-open-launcher.png (step 06); media/before/rest-notes-tables/ipad-landscape/gm/06-open-launcher.png (step 06); run.json timing entries open-launcher / open-notes.
- S2. Creating a note is a short loop: type a name, press Create, and the Create button turns from dim to solid blue once there is text, the name field clears, the new row appears in the list and its sheet opens at once. Feedback 78 ms on desktop. Evidence: media/before/rest-notes-tables/ipad-landscape/gm/08-type-note-title.png (step 08, active Create button and blue focus ring on the field); media/before/rest-notes-tables/desktop-1920/gm/09-create-note.png (step 09, new row "Synthetic Lore" plus sheet open).
- S3. Keyboard focus is visible on the note-name field (blue ring) and the selected table folder row. Evidence: media/before/rest-notes-tables/ipad-landscape/gm/08-type-note-title.png (step 08); media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png (step 15, "All tables").
- S4. Drawing from a table is one tap with a clearly placed primary button: the table sheet puts Count and a blue Draw button on one line near the top, and the result lands in chat 77 ms after the tap. Evidence: media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png (step 15); media/before/rest-notes-tables/desktop-1920/gm/16-draw-from-table.png (step 16); run.json step 16 feedbackMs 77 vs floorMs 4.3.
- S5. Note sheet access control is explicit and readable: a default-access select plus a per-user checklist with checked state clearly visible. Evidence: media/before/rest-notes-tables/desktop-1920/gm/09-create-note.png (step 09).
- S6. Rows in the notes and tables panels use one consistent pattern (drag handle, name, Delete, action), so the two modules read as siblings. Evidence: media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png (step 15, notes rows and table row).

## Problems

### O1. Note sheet clips its body; the Edit button is off-screen
- Profiles: desktop-1920, ipad-landscape
- Severity: Major
- Dimension: flow
- Observed: The sheet window ends at about y=685 in the middle of the "ux-gm" permission select. Everything below, including the note body and the Edit button, cannot be seen or scrolled to. The script reports the button as outside the visible area, so a user cannot edit a new note's text from this sheet.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/10-edit-note-body.png (step 10); media/before/rest-notes-tables/ipad-landscape/gm/10-edit-note-body.png (step 10; same clipping, tool cannot scroll but the controller measured that the window body does not scroll either); run.json step 10 outcome "blocked", note "offscreen: button[data-testid=\"note-edit\"] is outside the visible area". Steps 11 and 12 skipped as dependents.
- Cause (inferred from source): NoteSheet.svelte:378 renders the Edit button after the access controls; the floating window (~520 px) clips its ~1,000 px body (controller measurement).
- Fix size: small. Rule: change inside one component that keeps its structure (make the window body a scroll container). Moving the access block below the body would be big (moving controls).
- Suggested change: Make the floating-window body scroll; put the note body and Edit action above the access settings, or collapse access settings by default.

### O2. Table sheet hides the rows, the main content of a table
- Profiles: desktop-1920 (iPad not reached; same window size, inferred to match)
- Severity: Major
- Dimension: rendered
- Observed: The Mock Weather sheet shows Table, Count, Description, Draw rule, Notation, and then the "Rows" heading at the very bottom edge with no rows visible. The user cannot see or edit what a draw can return.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png (step 15); media/before/rest-notes-tables/desktop-1920/gm/16-draw-from-table.png (step 16).
- Cause (inferred from source): same non-scrolling floating window as O1.
- Fix size: small (scroll container; also size the window to its content up to the viewport).
- Suggested change: Scrollable window body; put Rows directly under the name, since rows are the content, and the draw rule/notation below.

### O3. Docked Notes and Tables panels push their create controls and lists off-screen
- Profiles: desktop-1920, ipad-landscape
- Severity: Major
- Dimension: flow
- Observed: With Chat, Notes and Tables docked together, Tables shows only search, "All tables" and "New folder..." on iPad, so the Mock Weather row cannot be tapped (step 15 blocked). On desktop the table row appears but the new-table name field and its button are cut at the bottom edge (a sliver at y~1040), so a table cannot be named or created (step 17 blocked). Opening Tables also shrinks Notes so its "Note name"/Create row disappears on iPad.
- Evidence: media/before/rest-notes-tables/ipad-landscape/gm/14-open-tables.png (step 14); media/before/rest-notes-tables/ipad-landscape/gm/15-open-weather-table.png (step 15, blocked); media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png (step 15, cut field at bottom); run.json desktop step 17 and iPad steps 15 and 17 "blocked".
- Cause (inferred from source): docked panel content never becomes a scroll container (controller measurement); the Tables name field is at TablesPanel.svelte:385, after the list.
- Fix size: small for scrolling inside the panel; big for changing the default arrangement or closing/minimising other panels automatically. Rule: changing default panel arrangement is big.
- Suggested change: Make panel content scroll; move the "new table" input above the list so it is always visible.

### O4. Empty Chat holds half the column while Notes and Tables are squeezed
- Profiles: desktop-1920, ipad-landscape
- Severity: Minor
- Dimension: rendered
- Observed: The Chat panel keeps about 500 px of mostly empty space (desktop) while the Notes panel below gets 500 px with only one or two rows and large empty space, and then Tables gets squeezed when added. Space is divided evenly, not by content.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/07-open-notes.png (step 07); media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png (step 15); media/before/rest-notes-tables/ipad-landscape/gm/14-open-tables.png (step 14).
- Fix size: big (panel layout and default arrangement).
- Suggested change: Size docked groups by content, or give new panels the space of the largest empty one.

### O5. Two sheets stack with the same generic "Sheet" tab and hide each other
- Profiles: desktop-1920 (iPad not reached)
- Severity: Minor
- Dimension: flow
- Observed: Opening the table sheet puts a second window offset about 56 px on top of the note sheet. Both tabs read "Sheet" with the same document icon; the name appears only in the large heading. The earlier window is only partly visible ("Synt", "Default"), and its fields remain half-visible and look interactive.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png (step 15).
- Fix size: small (label text).
- Suggested change: Title the tab or window with the document name and type ("Note: Synthetic Lore"). Stack with a visible offset titlebar.

### O6. Draw result in chat is bare and duplicated
- Profiles: desktop-1920 (iPad not reached)
- Severity: Minor
- Dimension: rendered
- Observed: The chat card shows a boxed "2", then "Rain", then "Rain" again, with no table name and no roll notation (1d4). A player reading chat cannot tell which table was drawn or what the 2 means.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/16-draw-from-table.png (step 16).
- Cause (inferred from source): not read; not determined.
- Fix size: small (text and labels in the card).
- Suggested change: Header "Mock Weather - 1d4 = 2", then the row text once.

### O7. Row actions: Delete looks like every other button, no confirmation seen, "Move to" and the drag handle are unclear
- Profiles: desktop-1920, ipad-landscape
- Severity: Minor
- Dimension: flow
- Observed: Name, Delete and Move to are three equal-weight dark buttons side by side; Delete has no destructive styling. The grip glyph has no label. "Move to" does not say what it moves to. Whether Delete asks for confirmation or offers undo was not exercised, so it is unverified.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/09-create-note.png (step 09); media/before/rest-notes-tables/ipad-landscape/gm/09-create-note.png (step 09).
- Fix size: small (labels, styling, confirmation state).
- Suggested change: Style Delete as destructive and separate it from the name; ask for confirmation or offer undo; "Move to folder..." with a tooltip or label on the handle.

### O8. Touch targets on iPad are under 44 px in the lists and launcher
- Profiles: ipad-landscape
- Severity: Minor
- Dimension: tablet
- Observed: Delete and Move to buttons are about 36 px tall and 46-76 px wide, adjacent with 4 px gaps (measured from the screenshot at assumed 1:1 scale). Launcher rows are about 36 px high. Create is about 44 px. Delete next to Move to risks a wrong tap with the destructive action. Emulated touch; not a real device.
- Evidence: media/before/rest-notes-tables/ipad-landscape/gm/09-create-note.png (step 09); media/before/rest-notes-tables/ipad-landscape/gm/06-open-launcher.png (step 06).
- Fix size: small (size, spacing).
- Suggested change: Increase touch height to 44 px and add a gap before Delete.

### O9. On-screen keyboard estimate covers the note-name field
- Profiles: ipad-landscape
- Severity: Minor
- Dimension: tablet
- Observed: run.json estimates the keyboard top at y 483.7 while the field bottom is 674.5, so the name field in the lower-right panel would be hidden while typing. Estimate only, not a real keyboard.
- Evidence: run.json step 08 keyboard {"covered":true,"fieldBottom":674.515625,"keyboardTop":483.7200000000001}; media/before/rest-notes-tables/ipad-landscape/gm/08-type-note-title.png (step 08, field at y~654); keyboard screenshot not listed as a file in run.json.
- Fix size: small (layout: put the create field at the top of the panel, above the list).
- Suggested change: Move Note name and Create above the list.

### O10. Canvas backdrop changes from dark to tan when the sheet opens
- Profiles: desktop-1920, ipad-landscape
- Severity: Minor
- Dimension: responsiveness
- Observed: In steps 06-08 the scene area is dark (black on iPad) with a faint grid; in step 09 it becomes tan with a heavy grid at the moment the sheet opens. It reads as a flicker that is unrelated to the action. Cause not determined; could be scene loading, or emulation.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/08-type-note-title.png vs media/before/rest-notes-tables/desktop-1920/gm/09-create-note.png (steps 08, 09); media/before/rest-notes-tables/ipad-landscape/gm/08-type-note-title.png vs media/before/rest-notes-tables/ipad-landscape/gm/09-create-note.png (steps 08, 09). Desktop layoutShift 0 at step 09.
- Fix size: small (missing loading state for the scene).
- Suggested change: Show a loading state for the scene until the map is drawn.

### O11. Notes have no folders while tables do
- Profiles: desktop-1920, ipad-landscape
- Severity: Minor
- Dimension: flow
- Observed: The Tables panel offers "New folder..." and "All tables"; the Notes panel has none, and the script reports nesting only under another note. Organising notes differs from tables.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png (step 15, both panels); run.json notes "create-folder: no such control".
- Fix size: big (new component or interaction pattern).
- Suggested change: Treat as backlog; at minimum explain nesting.

### O12. Redundant headings and raw ids
- Profiles: both
- Severity: Polish
- Dimension: rendered
- Observed: Each panel repeats its title ("Notes" tab and "Notes" heading); the note sheet repeats the title as heading and "Note" field; the top bar shows a raw world UUID; FX and Conditions share the same sparkle icon in the launcher.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/07-open-notes.png (step 07); media/before/rest-notes-tables/desktop-1920/gm/09-create-note.png (step 09); media/before/rest-notes-tables/desktop-1920/gm/06-open-launcher.png (step 06).
- Fix size: small.
- Suggested change: Drop the duplicate headings, show the world name, give Conditions its own icon.

### O13. Tool rail labels are truncated
- Profiles: both
- Severity: Minor
- Dimension: rendered
- Observed: Left rail labels are cut ("Select", "Meas", "Regio", "Cente on my token") and wrap over three lines in a 52 px column. Outside this flow but present in every screenshot.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/07-open-notes.png (step 07); media/before/rest-notes-tables/ipad-landscape/gm/07-open-notes.png (step 07).
- Fix size: small (text, size).
- Suggested change: Icons with tooltips, or a wider rail.

### O14. Native selects look different from text inputs
- Profiles: both
- Severity: Polish
- Dimension: rendered
- Observed: "No access", "Full control" and "Formula" are set in a much smaller type than the inputs and have a lighter system-style fill; the Notation field right beside it is full size. Inconsistent control styling.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/09-create-note.png (step 09); media/before/rest-notes-tables/desktop-1920/gm/15-open-weather-table.png (step 15).
- Fix size: small (existing theme tokens).
- Suggested change: Use the same font size and field styling as the inputs.

### O15. Typing echo is slow on the emulated iPad
- Profiles: ipad-landscape
- Severity: Minor
- Dimension: responsiveness
- Observed: type-note-title 469 ms and type-password 365 ms against floorMs 30.4 (about 440 and 335 ms over), well past the 0.1 s feel of instant. Desktop 88 and 43 ms. Emulated WebKit; may be a tool cost rather than the app. Under 1 s, so no progress indicator is called for.
- Evidence: run.json ipad-landscape steps 03 and 08; media/before/rest-notes-tables/ipad-landscape/gm/08-type-note-title.png (step 08).
- Fix size: small if real; verify on a device first.

### O16. Placeholder text is dim
- Profiles: both
- Severity: Polish
- Dimension: rendered
- Observed: "Search notes", "Note name" and the disabled Create label are low-contrast grey on dark navy. Judged by eye, not measured.
- Evidence: media/before/rest-notes-tables/desktop-1920/gm/07-open-notes.png (step 07); media/before/rest-notes-tables/ipad-landscape/gm/07-open-notes.png (step 07).
- Fix size: small (theme tokens).

## Functional bugs

None confirmed from screenshots. The script's own note says the table sheet "shows no visible sign that the row text was saved", but the step was skipped, so it is not evidenced here.

## Harness issues

- Step 10 edit-note-body, both profiles: aimed at a button the UI clips (a UI problem, O1); not a script fault, but the dependent steps 11-12 are skipped.
- Step 17 name-table, both profiles: aimed at a field below the panel fold (UI cause, O3). Steps 18-21 skipped as dependents, so create-table, add-row and row text are untested.
- Step 15 open-weather-table, ipad-landscape: blocked, UI cause O3; step 16 draw skipped on iPad, so the draw is unchecked there.
- Step 22 close-table-sheet, both profiles: skipped because it depends on create-table, although the Mock Weather sheet opened at step 15 was open and closable. The dependency is wrong; the note sheet from step 09 was never closed either.
- run.json notes list "type-row-text ... the sheet shows no visible sign that the row text was saved" for both profiles though the step was skipped; the note is stale or inconsistent.
- The keyboard estimate covers only the single typed field; no *-keyboard.png file was listed for step 08, so none was viewed.
- Not viewed: screenshots of steps 01-05, 11-13, 18-22 (skipped steps, login steps outside this flow); the steps 13 and 14 desktop screenshots were not opened individually.

## Decisions (judgment calls the brief did not settle)

- Treated O1, O2 and O3 as Major rather than Blocker because closing other panels or using the quick-draw path is a workaround, though not discoverable.
- Judged iPad O2 and O6 as unreached rather than assuming they hold.
- Counted the stale run.json note as a harness issue.
- Estimated touch target sizes from screenshots at assumed 1:1 CSS scale.
