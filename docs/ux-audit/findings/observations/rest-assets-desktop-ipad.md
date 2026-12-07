# Observations: rest-assets on desktop-ipad

Paths are relative to docs/ux-audit/. Skills consulted: ux-foundation, web-ux-design, ui-design-craft. The iPad profile is Playwright WebKit touch emulation, not a real device; its keyboard figure is an estimate.

## Run facts
- desktop-1920: chromium, emulated=false, outcome complete, floorMs 7.3. Steps 1-14 ok; step 15 delete-asset blocked ("offscreen: button[data-testid=\"preview-delete\"] is outside the visible area"); step 16 skipped (depends on 15). No scrolled/coveredBy. layoutShift 0.033 at step 1, else 0. Video: media/before/rest-assets/desktop-1920/gm/video.webm.
- ipad-landscape: webkit, emulated=true, outcome complete, floorMs 8.0. Steps 1-9 ok; step 10 skipped ("touch-drag not available on webkit"); 11 skipped (depends on 10); 12 blocked ("offscreen: button[data-testid=\"asset-tile\"] is outside the visible area"); 13-16 skipped (dependents). Keyboard estimate covered=true at step 9 (fieldBottom 653, keyboardTop 483.7); false at steps 2-3. Viewport about 1194x834 (from screenshots). layoutShift 0 throughout.
- Feedback minus floor (desktop): open-app 266, enter-world 496, upload 341, create-folder 204, move 461, search 453, others under 135 ms. iPad: enter-world 698, upload 451, create-folder 815, others 181-398. Nothing reaches 1 s; no step has a progress indicator it would need.

## Strengths
- S1. The launcher lists every panel with an icon and a plain name ("Assets"), so the asset browser is found in 2 taps. Evidence: media/before/rest-assets/desktop-1920/gm/06-open-launcher.png (step 06); timing 53 ms and 98 ms (steps 6-7).
- S2. The browser is a coherent layout: folder tree left, filter row (search, tag filter, kind, sort, favorites, grid/list) above the thumbnail grid. Hierarchy is clear and the "All assets" row shows a selected outline. Evidence: media/before/rest-assets/desktop-1920/gm/07-open-asset-browser.png (step 07).
- S3. Upload gives a visible result: the new thumbnail appears and a "synthetic-upload.png" row with a green check shows completion. 341 ms vs floor 7 ms, within the 1 s limit. Evidence: media/before/rest-assets/desktop-1920/gm/08-upload-image.png (step 08).
- S4. Preview pane is informative: large image, name with rename pencil, dimensions, type, size, original format and tags as chips, plus an "Add tag..." field. Evidence: media/before/rest-assets/desktop-1920/gm/12-open-asset-preview.png (step 12).
- S5. Tag add and search both respond visibly: new "synthetic" chip with remove x (133 ms), search field shows a clear x and focus ring. Evidence: media/before/rest-assets/desktop-1920/gm/13-add-tag.png (step 13), media/before/rest-assets/desktop-1920/gm/14-search-assets.png (step 14).
- S6. Opened folder state is clear: the folder gets a focus outline and the grid narrows to its contents. Evidence: media/before/rest-assets/desktop-1920/gm/11-open-folder.png (step 11).
- S7. Focus ring is visible and consistent (blue outline) on inputs. Evidence: media/before/rest-assets/ipad-landscape/gm/02-type-username-keyboard.png (step 02), media/before/rest-assets/desktop-1920/gm/14-search-assets.png (step 14).

## Problems

### O1. Asset panel content is clipped and does not scroll, so the preview's delete control cannot be reached
- Profiles: desktop-1920, ipad-landscape. Severity: Major (delete cannot be reached in the default layout; a resize workaround is unverified, so not rated Blocker). Dimension: flow (rendered). 
- Observed: With the preview open, the pane runs past the bottom of the panel. The "Add tag..." field and a further row are cut at the panel edge, with no scrollbar. The walk could not reach Delete. On iPad the asset grid is cut after one row and the harness could not reach any tile.
- Evidence: media/before/rest-assets/desktop-1920/gm/13-add-tag.png (step 13), media/before/rest-assets/desktop-1920/gm/15-delete-asset.png (step 15, outcome blocked); media/before/rest-assets/ipad-landscape/gm/07-open-asset-browser.png (step 07), media/before/rest-assets/ipad-landscape/gm/12-open-asset-preview.png (step 12, blocked).
- Timing: none (no feedback possible).
- Cause (inferred from source): PreviewPane.svelte has no overflow rule (a grep of overflow found none in that file), unlike AssetGrid.svelte:210 and AssetList.svelte:205 which scroll. Controller measurement: docked panels do not scroll.
- Fix size: small for giving the preview pane its own scroll container or pinning actions in a footer (inside one component). Rule: missing state inside one component.
- Suggested change: make the preview pane scrollable and keep Delete in a pinned action footer.

### O2. Preview pane has no close control
- Profiles: both. Severity: Minor. Dimension: flow.
- Observed: once an asset is selected the pane stays open and takes about 250 px from the grid; no x or close is visible, only selecting elsewhere or other means.
- Evidence: media/before/rest-assets/desktop-1920/gm/12-open-asset-preview.png (step 12); media/before/rest-assets/desktop-1920/gm/14-search-assets.png (step 14, pane still open).
- Fix size: small (a control inside the component). Rule: missing control state, keeps structure.
- Suggested change: add a close button at the pane top and Escape to close.

### O3. Default arrangement gives half the right dock to an empty chat while Assets is cramped
- Profiles: both. Severity: Major. Dimension: rendered / flow.
- Observed: chat fills the upper ~500 px with no messages while Assets gets about 500 px, with folders, filters, upload, grid and preview all squeezed. Large empty region above, clipped content below.
- Evidence: media/before/rest-assets/desktop-1920/gm/07-open-asset-browser.png (step 07); media/before/rest-assets/ipad-landscape/gm/07-open-asset-browser.png (step 07, Assets starts at y 420 of 834).
- Fix size: big (changes default panel layout; no reset-layout control exists, measured by controller). Rule: changing panel layout or default arrangement.
- Suggested change: open Assets with more height or as a floating window, and add a reset-layout control.

### O4. Drag-to-folder gives no visible confirmation, and there is no non-drag way to move
- Profiles: desktop-1920 (observed); ipad-landscape (not observable, see Harness issues). Severity: Minor on desktop; tablet risk unverified. Dimension: flow.
- Observed: after the drag, the grid under "All assets" is unchanged and no toast or message says the asset moved; only opening the folder (step 11) shows it. The folder row also has a tiny drag-handle glyph and pencil icon.
- Evidence: media/before/rest-assets/desktop-1920/gm/10-move-asset-to-folder.png (step 10, 461 ms vs floor 7 ms); media/before/rest-assets/desktop-1920/gm/11-open-folder.png (step 11).
- Fix size: small for a toast or short status line; big for a "Move to..." menu (new interaction). Rule: missing confirmation state.
- Suggested change: show "Moved to Synthetic Assets" with Undo. Unverified: whether a Move-to alternative exists on touch.

### O5. Broken thumbnails for audio assets show the file name beside a broken-image icon
- Profiles: desktop-1920 (visible), ipad-landscape (sibling tiles clipped). Severity: Minor. Dimension: rendered.
- Observed: the two .wav tiles show a broken-image glyph and wrapped alt text ("mock-ambience-1.wav") instead of an audio icon.
- Evidence: media/before/rest-assets/desktop-1920/gm/07-open-asset-browser.png (step 07).
- Cause (inferred from source): AssetGrid.svelte:185 renders an img with alt=original_name for every asset. The audio files may be mock data (unverified).
- Fix size: small (placeholder icon on load error). Rule: missing empty/error state.
- Suggested change: kind-based icon fallback on image error.

### O6. Folder creation field has no visible submit and no success message
- Profiles: both. Severity: Minor. Dimension: flow.
- Observed: "New folder..." is a bare input with no button or hint; the folder just appears in the tree. After creation the field keeps its focus outline.
- Evidence: media/before/rest-assets/desktop-1920/gm/09-create-folder.png (step 09, 204 ms); media/before/rest-assets/ipad-landscape/gm/09-create-folder.png (step 09, 815 ms).
- Fix size: small (add helper text or a "+" button inside the component).
- Suggested change: add "Press Enter to create" placeholder or an explicit Add button.

### O7. Keyboard estimate covers the folder-name field on iPad
- Profile: ipad-landscape. Severity: Major. Dimension: tablet. Emulated; keyboard is an estimate.
- Observed: field bottom 653 vs keyboard top 483.7, so the field sits under the on-screen keyboard; the estimate image dims the lower 350 px including the whole Assets panel.
- Evidence: media/before/rest-assets/ipad-landscape/gm/09-create-folder-keyboard.png (step 09); run.json step 9 keyboard.covered=true; feedbackMs 815 vs floor 8.
- Cause (inferred from source): Assets is docked in the lower half, so its inputs sit low in the viewport.
- Fix size: small to scroll the focused field into view; big if the panel moves (see O3). Rule: focus order/scroll within component.
- Suggested change: scrollIntoView on focus, or place the new-folder input at the top of the tree.

### O8. Slow, silent feedback for folder creation on iPad and for entering the world
- Profiles: ipad-landscape (create-folder 815 ms, enter-world 698 ms), desktop (enter-world 496 ms). Severity: Minor. Dimension: responsiveness.
- Observed: all under 1 s but several times the 0.1 s feel threshold, with no spinner or pending state in the screenshot taken after.
- Evidence: run.json steps 5 and 9 (both profiles); media/before/rest-assets/ipad-landscape/gm/05-enter-world.png (step 05).
- Fix size: small (pending state). 
- Suggested change: add a short pending indicator on the field/button.

### O9. Map canvas loads blank, then the scene pops in
- Profiles: both. Severity: Minor. Dimension: responsiveness (rendered).
- Observed: on iPad the canvas is solid black at steps 5; at step 7 it shows an empty grid; at step 8 the beige map and two tokens have appeared. Desktop likewise: step 7 empty, step 8 populated, with no loading or placeholder state. Whether the upload caused the background to appear is not shown (inferred unlikely).
- Evidence: media/before/rest-assets/ipad-landscape/gm/05-enter-world.png (step 05), media/before/rest-assets/ipad-landscape/gm/08-upload-image.png (step 08), media/before/rest-assets/desktop-1920/gm/07-open-asset-browser.png (07) vs media/before/rest-assets/desktop-1920/gm/08-upload-image.png (08); layoutShift 0.033 at desktop step 1.
- Fix size: small (loading state). 
- Suggested change: show a loading overlay until the scene is ready.

### O10. Small controls and chips for touch
- Profile: ipad-landscape (also desktop). Severity: Minor. Dimension: tablet.
- Observed: kind/sort selects, grid/list toggles and Favorites are about 28-32 px tall; tag chips and their x are about 11-12 px type; folder drag handle and pencil are ~12 px glyphs; the star favourite overlay on thumbnails is faint and tiny. AssetGrid.css has min-height 44px on tiles (source), so tiles are fine; the controls are not.
- Evidence: media/before/rest-assets/ipad-landscape/gm/07-open-asset-browser.png (step 07), media/before/rest-assets/desktop-1920/gm/13-add-tag.png (step 13).
- Fix size: small (size, spacing). Rule: touch target size.
- Suggested change: 44 px minimum targets on coarse pointers.

### O11. Low-contrast placeholders, favourite stars and cryptic filter controls
- Profiles: both. Severity: Polish. Dimension: rendered.
- Observed: grey placeholders ("Add tag filter", "New folder...") on dark inputs are faint; stars over thumbnails are nearly invisible (over the blue circle). The circular "VFX" chip and the blue ".*" regex button have no visible label or explanation and the ".*" looks like a primary action. "All assets" loses its button look when a folder is selected.
- Evidence: media/before/rest-assets/desktop-1920/gm/07-open-asset-browser.png (step 07), media/before/rest-assets/desktop-1920/gm/11-open-folder.png (step 11).
- Fix size: small (tokens/labels).
- Suggested change: raise placeholder contrast, label or tooltip VFX and regex toggle.

### O12. Upload control is the native file input and its result row sits below the grid
- Profiles: both. Severity: Minor. Dimension: flow / rendered.
- Observed: native "Choose Files / No file chosen" (wording differs between Chromium and WebKit: "no files selected") sits in the middle of the panel with no drop zone cue. The completion row appears under the grid, at the panel edge on desktop and not visible on iPad.
- Evidence: media/before/rest-assets/desktop-1920/gm/08-upload-image.png (step 08); media/before/rest-assets/ipad-landscape/gm/08-upload-image.png (step 08, no new tile or row visible).
- Fix size: small to restyle/move the row; big for a drag-and-drop zone (new interaction).
- Suggested change: put the status row directly under the upload control.

### O13. Tool rail labels are truncated
- Profiles: both. Severity: Polish. Dimension: rendered (outside the asset browser).
- Observed: "Select", "Regio(n)", "Meas(ure)", "Temp(late)", "cente(r)" are cut at the 48 px rail in every screen of the flow.
- Evidence: media/before/rest-assets/desktop-1920/gm/05-enter-world.png (step 05); media/before/rest-assets/ipad-landscape/gm/05-enter-world.png (step 05).
- Fix size: small (width/labels).

## Functional bugs
None confirmed. Unverified: on desktop step 8 the map background and two blue tokens appear after the upload; the walk does not place tokens, so I could not tell whether the upload caused this (media/before/rest-assets/desktop-1920/gm/08-upload-image.png, step 08). Treat as a question, not a bug.

## Harness issues
- ipad-landscape step 10 (move-asset-to-folder): skipped, "touch-drag not available on webkit"; tool limit, not a UI problem. Steps 11, 13, 14, 15, 16 skipped as dependents.
- ipad-landscape step 12 (open-asset-preview): blocked. The UI cause is the clipped panel (O1), but the script also targeted the first asset-tile after the drag step was skipped, a tile below the fold; the preview, tag, search and delete flow therefore has no iPad evidence.
- desktop-1920 step 15 (delete-asset): blocked on a UI cause (O1); step 16 skipped as a result. The delete confirmation (PreviewPane.svelte:252-272, source) was never seen on screen.
- Step 10 desktop drag shows no intermediate drag frame; only the end state is available.
- Walk never scrolls inside the panel (scrolled=false everywhere), so the clipped content could not be reached even where a scroll container exists.
