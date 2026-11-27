# GM flows: UX audit findings

Merged from the per-device observation files in docs/ux-audit/findings/observations/ (12 files, 4 flows x desktop, iPad, android). Profiles: desktop-1920, desktop-1366 (real Chromium), ipad-portrait, ipad-landscape (emulated WebKit touch), android-tablet (emulated Chromium touch, 1024x640 landscape). Evidence paths are relative to C:\Dev\Shadowcat\; the iPad and android files wrote them with abbreviations (P/, L/, M/, <dir>), which are expanded here to the full path.

## gm-first-run: First login, onboarding, world creation, invite and seat players

### Strengths

- Entry forms are minimal: one heading, labelled fields, one full-width primary button, centred card; focus ring is visible on touch. Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/01-open-app.png
- "Your server is ready" names the whole path (sign in, create a world, invite players) and links the hosting guide. Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/04-create-admin.png
- Feedback is fast on every profile: taps 9-276 ms; only create-world (424-910 ms) and first load (up to 305 ms) are slower, all under 1 s. Evidence: run.json steps 2-17 (all profiles).
- The empty "Your worlds" screen says "No worlds yet." with create and join inputs beside it, so there is no dead end. Evidence: docs/ux-audit/media/before/gm-first-run/ipad-portrait/gm/08-log-in.png
- The tour offer is non-blocking with three choices (Take Tour / Not Now / Disable Tutorials), shows "Step 1 of 2" with Skip/Back/Next, and a closing hint says where to replay it. Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/11-see-tour-offer.png; docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/14-finish-tour.png
- The Panels launcher is a labelled, icon-led list with generous rows, so panel names are readable. Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/16-open-launcher.png
- Layout shift is small (Chromium: 0.033-0.061 on first load, 0 elsewhere); entry cards re-centre in both iPad orientations. Evidence: run.json step 1 (desktop-1920, desktop-1366, android-tablet); docs/ux-audit/media/before/gm-first-run/ipad-landscape/gm/01-open-app.png

### Findings

#### gm-first-run-01 [Blocker] [small] Settings panel is clipped and does not scroll, so account, Members and invite controls are unreachable
- Profiles: desktop-1920, desktop-1366, android-tablet, ipad-portrait, ipad-landscape
- Observed: Settings opens in the lower part of the right dock (about 280 px high on android, starting y=388 of 768 at 1366, y=600 portrait / y=420 landscape on iPad). It shows Role, Language, Theme, New custom theme and the top of Performance, cut by the status bar, with no scrollbar or scroll cue. The account-name input (steps 18, 19) and the Members heading (step 22) were blocked as offscreen, steps 20, 21, 23, 24 were skipped, and the screenshots of steps 18 and 22 are identical to step 17. Per controller ruling the harness wheels inside a scrollable ancestor when one exists, so offscreen means the panel offered no working scroll (measured directly on the settings panel: content about 4,478 px in a 308 px container, a wheel changed no scrollTop). The panel not scrolling is therefore observed on the Chromium profiles; the iPad profiles show the same clipped layout (WebKit cannot scroll in this tool, so iPad scroll behaviour is not counted).
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/17-open-settings.png
- Cause (inferred from source): no overflow rule found on the settings panel; src/modules/core-ui/src/Layout.svelte:60 sets overflow-y auto on one region only, and Layout.svelte:67, 82 set region cells to overflow hidden; src/modules/settings has only two overflow-wrap lines (BackupManager.svelte:403, TrashManager.svelte:243); PanelHost.svelte:495-515 sets no overflow on .panel-host or .engine-host. Unverified at runtime beyond the wheel measurement.
- Fix: give the Settings panel body overflow-y auto with a visible scrollbar (and a scroll cue), and verify Members and Invite are reachable at 1366x768 and on the tablet viewports.
- Status: open
- Note: Severity: desktop file rated Blocker unless a wheel test showed scrolling; android Blocker; iPad conditional Blocker. Kept Blocker and dropped the hedges because the controller ruling states the Chromium wheel test showed no scrolling.

#### gm-first-run-02 [Major] [big] Inviting and seating players is not discoverable from the first-run path
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The ready screen promises "create a world and invite your players" but names no place. After world creation the tour covers only the stage and vision mode (2 steps), and the hint points at Settings only for "Replay tours". The invite and member controls are in Settings under Role, Language, Theme and Performance, behind Panels then Settings then a scroll that does not work (see the Blocker). The launcher lists both "Game settings" and "Settings" with different icons and no hint which holds players. The world list offers only "Join with an invite code" (for players). Run note: "seat-existing-account: no such control; the settings panel seats a player only through an invite code the player redeems from their own login". Login to first invite is at least: create world, tour (4 taps or Skip), Panels, Settings, scroll, Members, Create invite.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/17-open-settings.png
- Cause (inferred from source): the tour definitions cover only the stage and vision mode and have no invite step; the invite control lives in the settings panel (InviteManager.svelte header found by grep, not read further).
- Fix: add an "Invite players" entry point after world creation (a topbar button or prompt), add a third tour step pointing at it, name the location in the ready screen copy ("Panels > Settings > Members"), and rename "Settings" and "Game settings" so the difference is clear.
- Status: proposed
- Note: Fix size: the desktop and iPad files rated the copy and tour-step part small and the new entry point big; the android file rated it big. Kept big because the fix includes a new entry point.

#### gm-first-run-03 [Major] [small] Left tool rail truncates its labels and clips the last tools
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The rail is about 48-52 px wide. "Select / Move" wraps over three lines and clips, and "Regio", "Temp", "Meas", "Place token", "Snap: cell cente" and "Cente on my token" are cut at the right edge ("Snap / to / grid" wraps over four lines). The rail runs past the bottom: at 1366 only down to "Snap: cell cente" (no emotes), on iPad landscape it ends at "Cen" behind the status bar, and on android "Snap" is cut by the status bar; no scroll cue. "Center on my token" is greyed with no reason given.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1366/gm/10-create-world.png
- Cause (inferred from source): fixed narrow strip width with text-only buttons (inferred; android file). The rail components were not opened.
- Fix: use icons with accessible names and tooltips (or short labels), let the rail scroll with a fade at its end, and give the disabled 'Center on my token' a reason (for example 'No token in this scene').
- Status: open
- Note: Severity: desktop file rated Minor; iPad and android files rated Major. Raised to Major because the clip hides tools on three of the profile groups. The iPad and android files noted a big fix if the rail is restructured into a collapsible palette; kept small for the label and scroll fix.

#### gm-first-run-04 [Major] [big] Default dock arrangement gives an empty Chat half the dock and squeezes the working panel
- Profiles: desktop-1920, desktop-1366, android-tablet
- Observed: After Settings opens, the right dock splits evenly between Chat (empty message area) and Settings. The Chat half is empty while Settings is cut off (Settings header at y 344 on android, visible content ends at 608; at 1366 Settings starts at y=388 of 768 and shows about 350 px). Opening a panel does not replace or enlarge the existing one. At 1366 the Chat panel (about 650 px wide) is wider than the stage's visible work area share.
- Evidence: docs/ux-audit/media/before/gm-first-run/android-tablet/gm/17-open-settings.png
- Fix: change the default arrangement: open a new panel as a tab in the same group or at full dock height when the viewport is under about 700 px high, or collapse an empty Chat.
- Status: proposed
- Note: Severity: desktop file rated Minor, android Major. Kept Major (highest; it is the cause of the clipped Settings panel on the smaller viewports).

#### gm-first-run-05 [Minor] [small] Empty stage and empty Chat give no guidance on the next task
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape
- Observed: After creating the world the stage is a black or empty grid with only two overlay controls ("Ghost other levels", "See all"), and the Chat panel is blank. Nothing says to add a scene or token; the tour card says "The scene is drawn here" over a black box.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/10-create-world.png
- Fix: add empty states to Stage and Chat that point at the next GM task ("No scene yet. Open Panels > Scenes") with one primary action.
- Status: open

#### gm-first-run-06 [Minor] [small] The world is shown by its id in the top bar, and Pause game wraps in portrait
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The top bar reads "shadowcat world <uuid>" (for example "world 6c712c8f-c0c4-4499-84db-32f4c3e9fdbd" at 1920); the name typed at step 09 ("First Run World" on iPad and android) appears nowhere. In ipad-portrait the id is truncated with an ellipsis and "Pause game" wraps to two lines with its first line touching the top edge.
- Evidence: docs/ux-audit/media/before/gm-first-run/ipad-portrait/gm/10-create-world.png
- Cause (inferred from source): src/modules/topbar/src/TopBar.svelte:89 has a .world element (not read further).
- Fix: show the world name with the id as a tooltip or secondary text; keep 'Pause game' on one line (nowrap, shorter label or icon at narrow width).
- Status: open
- Note: Severity: desktop and iPad files rated Minor, android Polish. Kept Minor (highest).

#### gm-first-run-07 [Minor] [small] Tour copy assumes a mouse and the step 2 spotlight misses the vision control
- Profiles: ipad-portrait, ipad-landscape, android-tablet
- Observed: Tour step 1 says "Drag the empty background to pan and use the mouse wheel to zoom", which does not apply on touch (pinch). In step 2 ("Vision mode") the spotlight does not frame the vision control: in portrait it still outlines the whole stage and in landscape it outlines an unlabelled box (x 396 to 623, y 40 to 150) overlapping "Ghost other levels" and only partly including "See all". On android the "Done" button looks lighter than Next in step 13.
- Evidence: docs/ux-audit/media/before/gm-first-run/ipad-portrait/gm/13-tour-next-1.png
- Cause (inferred from source): the string stage.tour.canvas.body in src/client/ui-kit/src/locales/en.ts:1326 is fixed text, not input-aware; the spotlight target for step 2 was not traced.
- Fix: input-aware wording ("Drag to pan, pinch or use the wheel to zoom"); frame the "See all" select in step 2; make Done as prominent as Next.
- Status: open

#### gm-first-run-08 [Minor] [small] Form controls look unstyled and inconsistent: native serif selects, large white radios, tiny composer field
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Selects ("Myself", "Roll mode", "See all", "Language en", "Theme Slate (dark)", "Frame-rate cap Uncapped") use a small serif browser font beside sans buttons; the language shows as the code "en"; label+control rows align raggedly. On touch the Language and Theme selects are about 18 px tall on android, the Performance radios (Auto, Mobile, Balanced, Quality) render as 44 px white circles wrapping onto two lines in portrait, and the message field is squeezed (about 68 px wide in iPad portrait, a narrow 44 px field on android) with a faint "Message #General" placeholder; the disabled Send is low contrast. Entry screens use full-width styled inputs, so Settings is inconsistent.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/17-open-settings.png
- Cause (inferred from source): native form controls without a shared font/appearance rule (inferred; not traced).
- Fix: inherit font-family on form controls, style selects and radios with the theme tokens, show language names, align the label column, minimum 44 px height on touch, give the composer more width.
- Status: open
- Note: Severity: desktop rated Polish, iPad and android Minor. Kept Minor (highest).

#### gm-first-run-09 [Minor] [small] Admin password field and Create admin button are covered by the estimated keyboard
- Profiles: android-tablet
- Observed: At step 3 the keyboard estimate starts at y 371 and the focused password field (bottom 383.9) is partly under it; the Setup token field and Create admin button are fully under it. The page did not scroll (scrolled false). The keyboard is an estimate, not a real keyboard. iPad profiles reported covered=false.
- Evidence: docs/ux-audit/media/before/gm-first-run/android-tablet/gm/03-type-admin-password-keyboard.png
- Fix: scrollIntoView the focused field; reduce top padding of the card (it starts at y 65 with a two-line heading).
- Status: open

#### gm-first-run-10 [Polish] [small] The worlds screen breaks the card layout and gives Create and Join equal weight
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Admin setup, welcome and login are a centred card (x 785-1135 at 1920, 352 px on android) but "Your worlds" is a bare left-aligned column (x=720 at 1920, x=272 on android) with no card and a large gap before "No worlds yet.". The two rows (create, join with code) have unequal button widths, both solid blue, and the inputs use placeholders as labels. On iPad the lower 55 percent of the screen is empty.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/08-log-in.png
- Fix: reuse the card, make Create world the primary button and Join with an invite code secondary, align button widths, add real labels.
- Status: open

#### gm-first-run-11 [Polish] [small] Admin card heading wraps with large leading, and the setup token field is unexplained
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: "Create the admin account" wraps to two lines with a line height of about 48 px and about 70 px between heading and first label while labels sit 8 px above fields. "Setup token (if required)" is shown to every admin with no hint where a token comes from. The login heading is the lowercase product name "shadowcat" with no hint that this is the admin account just made. Label text and placeholders are low-contrast grey on dark. The welcome Continue step adds a click without extra information.
- Evidence: docs/ux-audit/media/before/gm-first-run/android-tablet/gm/01-open-app.png
- Fix: tighten heading leading, add a helper line for the token, raise label contrast.
- Status: open

#### gm-first-run-12 [Polish] [small] Tour offer and hint cards cover the tool rail
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The "Take a quick tour?" card sits at the lower left over the tool rail (hides "Snap to grid", "Snap: cell center", emotes); the hint "You can take a tour any time" does the same, and the step-1 tour card overlaps the stage border with the dim overlay darkening the chat controls. The page behind is not dimmed on iPad.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/11-see-tour-offer.png
- Fix: anchor the offer and hint to the bottom centre or right, clear of the rail.
- Status: open

#### gm-first-run-13 [Polish] [small] Chat controls use the primary blue for every control, weakening hierarchy
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape
- Observed: All, General and GM tabs, the gear and @doc share the same filled blue as primary buttons; the active tab All is distinguished only by bolder text, and the disabled Send is dim and low contrast, competing with the blue filters.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/10-create-world.png
- Fix: use a neutral fill for inactive filter chips and the accent only for the selected one.
- Status: open

#### gm-first-run-14 [Polish] [small] Create world gives no visible wait state
- Profiles: desktop-1920, desktop-1366, android-tablet
- Observed: run.json records 424 ms (1920), 623 ms (1366) and 441 ms (android) between the tap and the shell appearing: above 0.1 s, below 1 s. No intermediate screenshot shows a busy state.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1366/gm/10-create-world.png
- Fix: disable the button and show "Creating..." while waiting.
- Status: open

#### gm-first-run-15 [Polish] [small] Touch targets sit near the lower bound
- Profiles: ipad-portrait, ipad-landscape
- Observed: Text fields measure about 39 px high (Username y 269 to 308), buttons about 42 px and launcher rows about 36 px apart: above the WCAG 2.2 minimum of 24 px, below the 44 pt Apple guidance.
- Evidence: docs/ux-audit/media/before/gm-first-run/ipad-portrait/gm/02-type-admin-name.png
- Fix: raise control height to 44 px on coarse pointers.
- Status: open

## gm-scene-prep: Create a scene, set map and grid, draw walls, regions and lights, place tokens

### Strengths

- The Panels launcher opens panels almost instantly (62-124 ms against a floor of about 7 ms) and lists them with icon plus plain label in generous rows. Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/06-open-launcher.png; run.json steps 6-10 (desktop-1920, desktop-1366, android-tablet).
- The Scenes panel states status plainly: thumbnail, name, Active and Viewing badges, four labelled actions, a highlighted selected row, and the banner "Viewing a scene other than the active one." with a "Follow active" escape. Evidence: docs/ux-audit/media/before/gm-scene-prep/desktop-1920/gm/09-view-scene.png; docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/10-open-scene-config.png
- The selected tool gets a strong filled accent (Wall, Region, Light, Place token), so the active tool is obvious and tool buttons are tall enough for touch. Evidence: docs/ux-audit/media/before/gm-scene-prep/desktop-1920/gm/14-choose-wall-tool.png; docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/20-choose-light-tool.png
- Wall drawing gives a live red preview and light placement a radius ring and marker at once; placed token art shows on the grid with a white ring and the picked asset is outlined in blue. Evidence: docs/ux-audit/media/before/gm-scene-prep/desktop-1920/gm/15-draw-wall-1.png; docs/ux-audit/media/before/gm-scene-prep/desktop-1920/gm/21-place-light.png; docs/ux-audit/media/before/gm-scene-prep/desktop-1920/gm/31-place-token-art.png; docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/30-pick-token-art.png
- The asset picker states the next step: "Pick an asset, then click the map to place a token." Evidence: docs/ux-audit/media/before/gm-scene-prep/desktop-1920/gm/29-open-asset-browser.png
- The login card is clean (labelled fields, full-width primary Log in); layout shift is nil after the first load (login CLS 0.033-0.061, world entry about 0.0003-0.0008, others 0) and tap feedback is steady (76-474 ms). Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/01-open-app.png; run.json steps 1 and 5.
- In iPad landscape chat, scenes and stage sit side by side with the composer fully legible. Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-landscape/gm/05-enter-world.png

### Findings

#### gm-scene-prep-01 [Blocker] [small] Docked panels stack in squeezed slots, clip their content without scrolling, and hide the background picker, grid size and actor list
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Each newly opened panel (Scenes, Game settings, Actors, Assets) is placed under or over the one above and cuts it mid-row: the Scene 2 row is half hidden behind the Game settings header; by step 29 on android Scenes, Game settings and Actors show only their heading with zero body; Actors shows one row; Assets shows only the folder column and first filter row; Movement model is cut at "Engine default". No scrollbar or fade shows more content. Steps 11 (pick-background, covered by div.dv-sash on ipad-landscape; hidden at 1366 and android), 12 (choose-crypt-map, covered by div.dv-sash on ipad-portrait), 13 (set-grid-size, offscreen on every profile) and 25 (select-actor, offscreen on every profile) were blocked, so the map background, grid size and token selection cannot be done from the screen as rendered. Controller ruling applied: the harness wheels inside a scrollable ancestor when one exists, so these Chromium offscreen blocks mean the panel offered no working scroll; this is observed, and the earlier "if it scrolls, downgrade" hedges are dropped (on iPad the overlap by dv-sash is visible without scrolling, and iPad scroll questions are not counted).
- Evidence: docs/ux-audit/media/before/gm-scene-prep/desktop-1366/gm/11-pick-background.png
- Cause (inferred from source): not traced into the panel manager; dockview sash class dv-sash suggests splitters sit over the clipped content (iPad file); no overflow rule on the panels (see gm-first-run Settings panel cause).
- Fix: give each docked panel a minimum body height and an overflow-y auto body with a visible scrollbar (or let the dock column scroll), so a panel opened from the launcher is usable at 640 px height.
- Status: open
- Note: Severity: desktop file rated Blocker at 1366 (background picker) and Major elsewhere; android and iPad Major (android because closing other panels was untested). Merged as Blocker because the no-scroll ruling makes the blocked steps 11, 13, 25 observed on every profile. Fix size: iPad and android files rated big for a layout change; that change is gm-scene-prep finding for the default arrangement, so this finding is the small scroll/min-height fix.

#### gm-scene-prep-02 [Major] [small] "Configure" opens a "Game settings" panel that does not name the scene and hides its per-scene fields
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Tapping Configure on Scene 2 opens a panel titled "Game settings" with "Movement restriction", "Movement model", "Explored-fog pooling" and a bare "Engine default" line under each setting. The panel does not say which scene it edits; the per-scene section (background, grid size) sits further down. Settings write on change with no saved indicator. The "Engine default" caption has no visual link to its control and the "Game settings" and "Scenes" headings repeat their tab titles.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/10-open-scene-config.png
- Cause (inferred from source): SceneBrowserPanel.svelte:165-180 configure() selects the scene and opens the game-settings panel for its per-scene section.
- Fix: title the opened section "Scene 2 settings" with the scene name, scroll to and highlight the per-scene section, put the "Engine default" note inline as helper text, drop the repeated headings, and add a saved indicator.
- Status: open
- Note: Severity: desktop file Minor, iPad and android Major; kept Major (highest). Fix size: android rated big if split into a separate scene panel; kept small for the scroll, title and label fix.

#### gm-scene-prep-03 [Major] [big] Default arrangement gives Chat half the screen, leaving a small stage and the right dock squeezed
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: At 1920 the stage gets about 935 px and Chat the full right half with a large empty body; at 1366 the stage is about 660 px wide; on android (1024x640) the map area is x 53-540 (about 485 px, under five cells at the 100 px grid) while Chat fills the rest; in ipad-portrait the stage is about 390 px in an 834 px screen, the map is cropped at the right edge, and an empty Chat takes the top half of the right column with Scenes and Game settings squeezed below. Walls, regions, lights and token targets therefore fall under a panel or outside the visible stage; no pan or zoom control is visible in the screenshots. The wall, light and token work happens in this small area while the tool rail scrolls.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/05-enter-world.png
- Fix: default scene-prep layout with the stage larger and Chat narrower or collapsed; on touch tablets stage-first with panels as a collapsible drawer; in portrait stack the stage above the panels.
- Status: proposed
- Note: Severity: desktop file Minor, android and iPad-portrait Major; kept Major (highest). Per controller ruling the stage-cell blocks themselves are harness limits (see Harness issues); this finding is only the small stage area.

#### gm-scene-prep-04 [Major] [small] Tool rail labels are clipped, wrapped and cut at the bottom
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The rail is about 48-52 px wide. "Select / Move" wraps over three lines and loses its top and bottom; "Place token", "Temp", "Meas", "Regio", "Snap: cell cente" and "Center on my token" are cut at the edge, so a user cannot tell Template from "Temp" or Measure from "Meas". The rail runs past the bottom of the viewport (portrait: the thumbs-up emote is cut by the status bar; landscape stops at "Center on").
- Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-landscape/gm/14-choose-wall-tool.png
- Cause (inferred from source): ToolRail.svelte .tool sets min-width/max-width: 100% against a column width derived from --input-height-coarse with no text overflow handling (ToolRail.svelte ~1456-1470); ToolRail.svelte:1541 comments that the vertical rail is narrower than 8rem and fits text rather than overflowing; ToolRail.svelte:1506 sets overflow-wrap: anywhere.
- Fix: short labels with icons (accessible name and tooltip or label on press), or a wider rail; never clip.
- Status: open
- Note: Severity: desktop file Major (with the options problem), iPad and android Minor; kept Major (highest) because tool names are unreadable.

#### gm-scene-prep-05 [Major] [small] Per-tool options (region behaviour, light radius, asset picker) are crammed into the narrow tool rail
- Profiles: desktop-1920, desktop-1366, android-tablet
- Observed: Per-tool options render inside the same 50 px column. The region behaviour select shows "impas" or "impass" clipped, its open list is wider than the strip, and it lists raw identifiers (terrain, impassable, arrest, ambient_light). Light fields "Enabled / Intensity / Bright radius (cells) / Dim" wrap one word per line. The asset picker hint "Pick an asset, then click the map to place a token." is a 10-line ragged column, the primary button reads "Brow", thumbnails are about 40 px with no names, and the text says "click" on a touch device. The rail scrolls internally (step 18 scrolled true), so the options push the tool buttons off the top and the behaviour select sits at the far end.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/desktop-1920/gm/22-set-light-radius.png
- Cause (inferred from source): ToolRail.svelte:975 renders the region behavior select inside the rail; the rail width appears fixed. AssetPicker.svelte is the likely picker component (not opened).
- Fix: give each option a full label and fixed input width, show human labels ("Ambient light"), widen the select, use "tap" wording on touch; at minimum stop clipping labels. Moving the options to a separate panel would be a big change and is not proposed here.
- Status: open
- Note: Severity: desktop Major, android Minor; kept Major. The desktop file's single O1 was split into this finding and the label finding above.

#### gm-scene-prep-06 [Minor] [big] The rail is one undifferentiated list of tools, snap toggles, a disabled action and emotes
- Profiles: ipad-portrait, ipad-landscape, android-tablet
- Observed: Select, Place token, Draw, Template, Measure, Ping, Wall, Region, Light, FX, Snap to grid, Snap: cell center, Center on my token (greyed) and then emote faces, "Custom" and "Send emote" form one list that runs past the viewport. At 640 px only the first ten show, so Light needs scrolling (step 20) and earlier tools disappear above the fold. Snap toggles look identical to tools, so on/off state is not legible.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/05-enter-world.png
- Fix: group tools, snapping toggles and emotes into separate sections with separators or headings (or a secondary panel), and show toggle state.
- Status: proposed

#### gm-scene-prep-07 [Minor] [big] A scene cannot be named; it stays Scene N
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The new scene appears as "Scene 2" with a generic map icon and there is no rename control in the visible UI. Run note: "name-scene: no such control; a scene shows as Scene N".
- Evidence: docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/08-create-scene.png
- Fix: add an inline rename in the scene row.
- Status: proposed

#### gm-scene-prep-08 [Minor] [small] A newly viewed scene or a newly entered world is a blank black stage with no empty state
- Profiles: ipad-portrait, ipad-landscape, android-tablet
- Observed: After entering the world or viewing the new scene the stage is black with a faint grid and no message ("No map yet", "Open Scenes", a Configure shortcut). The only explanation is the small "Viewing a scene other than the active one" line in the list.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/09-view-scene.png
- Fix: centred empty-state hint ("No scene in view. Open Scenes.") with a Configure shortcut.
- Status: open

#### gm-scene-prep-09 [Minor] [small] Enter world and tool switches take 0.5 s to 1 s with no progress or pressed state
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: feedbackMs minus floor (about 6-8 ms): enter-world 609 / 552 ms (desktop), 541 (android), 1024 (ipad-portrait) and 1047 (ipad-landscape), the last two at or above the 1 s guide; configure-region 538 / 549 (desktop), 713 (android); choose-place-tool 551 / 752 (desktop), 346 (android); pick-token-art 505 / 814 (desktop), 757 (android); Light tool 489 ms (android); wall drags 958 and 891 ms at 1920 (drag duration may be counted). The screenshots show only the final state, so whether a progress indicator existed during the iPad wait is unverified; nothing visible shows progress after Enter world or on the rail.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-landscape/gm/05-enter-world.png ; Video: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/video.webm @ 00:02 (offset 2532 ms) and docs/ux-audit/media/before/gm-scene-prep/ipad-landscape/gm/video.webm @ 00:02 (offset 2610 ms)
- Fix: add an instant pressed state on the tapped control and a loading indicator after Enter world; investigate the cost of switching tools and opening the asset picker.
- Status: open
- Note: Severity: desktop Minor, iPad Minor, android Polish; kept Minor.

#### gm-scene-prep-10 [Minor] [small] Portrait top bar is cropped and shows a raw world UUID
- Profiles: ipad-portrait, android-tablet
- Observed: In ipad-portrait "Pause game" wraps to two lines and is cut at the bar's top edge, the presence avatars ("U", "U", "U") are cut at the right edge, and the world id is truncated with an ellipsis; landscape shows all of it. On android the bar shows "world 00f777a5-1bba-4036-b700-f07e9c19f6a5" and three identical "U" avatars.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/05-enter-world.png
- Fix: no-wrap labels, show the world name instead of the id, collapse avatars into a count or distinct initials.
- Status: open
- Note: Severity: iPad Minor, android Polish; kept Minor.

#### gm-scene-prep-11 [Minor] [small] Portrait chat composer is crushed to a sliver
- Profiles: ipad-portrait
- Observed: The message field is about 30 px wide with the placeholder wrapping as "Me ssa"; two selects and "@doc" take the room. Landscape shows a full field.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/05-enter-world.png
- Fix: give the field flex-grow priority or wrap the selects to a second row.
- Status: open

#### gm-scene-prep-12 [Minor] [small] Scene row actions wrap raggedly and the scene name breaks in portrait
- Profiles: ipad-portrait
- Observed: Activate, View, Configure and Levels break across two lines with "Levels" alone on line 2; Scene 2 wraps as "Scene / 2" beside the actions; the inline background chooser makes the row taller than its slot. Landscape fits on one line.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/10-open-scene-config.png
- Fix: name on its own line; actions in a fixed 2x2 grid or a single row.
- Status: open

#### gm-scene-prep-13 [Minor] [small] Creating a scene gives little confirmation
- Profiles: desktop-1920, ipad-portrait, ipad-landscape, android-tablet
- Observed: After "New scene" the new row appears at the bottom (partly at the panel edge on android) with no highlight or toast, the stage keeps showing Scene 1 (with its tokens and walls) and the Scene 2 row has a generic icon and no hint that it is empty; the user must work out that View is the next step. create-scene took 298 ms (iPad portrait).
- Evidence: docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/08-create-scene.png
- Fix: scroll to and briefly highlight the new row and offer "View it now".
- Status: open
- Note: Severity: iPad and desktop Minor, android Polish; kept Minor.

#### gm-scene-prep-14 [Minor] [small] After placing a light there is no visible way to set its radius
- Profiles: ipad-landscape, desktop-1920, desktop-1366
- Observed: The default light ring (about 4 cells) is wider than the visible stage and cut at the edge or panel; no handle, inspector or hint shows; the radius field is off-screen in the rail (step 22) so the radius cannot be seen being edited and step 22 is identical to step 21 on iPad landscape. The run note says the stage host exposes no light-radius attribute.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-landscape/gm/21-place-light.png
- Fix: show a radius readout and handle after placing, or keep the radius field visible beside the light.
- Status: open
- Note: Severity: iPad Minor, desktop Polish; kept Minor. iPad file noted a big fix if a new inspector is needed; kept small for the readout.

#### gm-scene-prep-15 [Minor] [small] A destructive Delete button sits a finger-width from the world entry button
- Profiles: android-tablet
- Observed: On the worlds page a red-outlined "Delete" button is about 8 px from the "Synthetic Test World (gm)" button that enters the world. The run did not tap Delete, so any confirmation is unverified.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/04-log-in.png
- Fix: more separation and a confirmation step.
- Status: open

#### gm-scene-prep-16 [Polish] [small] Native selects use a serif font and differ from the themed controls
- Profiles: ipad-portrait, ipad-landscape, android-tablet
- Observed: "Myself", "Roll mode", "See all", "visible", "grid-stepped" and the composer placeholder render in a small serif face; the chat selects are light grey native-looking, "Movement restriction" is a small white select, "See all" a dark variant; the Game settings heading and text start at x=539 flush with the panel edge while Scenes content is inset at x=543.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/05-enter-world.png
- Fix: font-family: inherit on form controls, one select style, one panel inset.
- Status: open

#### gm-scene-prep-17 [Polish] [small] Disabled "Center on my token" gives no reason
- Profiles: ipad-portrait, ipad-landscape
- Observed: The button is faded to low contrast with no explanation of why it cannot apply.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/05-enter-world.png
- Fix: add a tooltip or inline reason ("You have no token in this scene").
- Status: open

#### gm-scene-prep-18 [Polish] [small] Low-contrast text on dark
- Profiles: android-tablet
- Observed: The chat "Message #General" placeholder, the greyed "Center on my token" button and the "(gm)" suffix on the world row look dim. These are visual estimates, not measured ratios.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/05-enter-world.png
- Fix: measure against 4.5:1 and lift the greys with existing tokens.
- Status: open

#### gm-scene-prep-19 [Polish] [small] Scene row buttons are slightly under 44 px tall
- Profiles: android-tablet
- Observed: Activate, View, Configure and Levels measure about 42 px tall (estimated by eye, not measured); rail buttons are about 44 px wide. They pass the WCAG 2.2 AA 24 px minimum.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/08-create-scene.png
- Fix: raise to 44 px on coarse pointers.
- Status: open

## gm-session-table: Run the table: activate a scene, move tokens, ping, chat and roll

### Strengths

- Scene activation gives a clear, immediate state change: the badge flips from "Viewing" to "Active", the map appears (red scene border on iPad) and Activate greys out; feedback 61-71 ms on desktop and android, 250-315 ms on iPad. Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/08-activate-keep.png; docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/08-activate-keep.png
- The Scenes panel explains the state ("Viewing a scene other than the active one.") and offers "Follow active" next to it. Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/07-open-scene-browser.png
- Moving a token is direct (select, drag) and the result is unambiguous: a yellow selection ring, the name label "Mock Hero A" and the token moved 3 cells. Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/11-drag-hero-a.png; docs/ux-audit/media/before/gm-session-table/android-tablet/gm/10-select-hero-a.png
- The active tool is a filled blue button (Select / Move, then Ping). Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/10-select-hero-a.png; docs/ux-audit/media/before/gm-session-table/android-tablet/gm/14-choose-ping.png
- Chat and dice are fast (41-223 ms) and legible: the roll card shows formula, large total and die chip, and the composer keeps a strong focus ring with Send dimmed while empty. Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/19-send-roll.png; docs/ux-audit/media/before/gm-session-table/android-tablet/gm/17-send-message.png
- Ping gives visible stage feedback: a dot that grows into a ring. Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/15-ping-stage.png
- Grid, walls and tokens are high contrast against the tan map and the dark chrome stays out of the way. Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1366/gm/08-activate-keep.png
- The launcher is a single-column icon plus label list and the login and worlds screens are clean with a visible focus ring. Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/06-open-launcher.png; docs/ux-audit/media/before/gm-session-table/android-tablet/gm/04-log-in.png

### Findings

#### gm-session-table-01 [Major] [small] The chat composer drifts down the panel and is clipped by the Scenes panel once messages arrive
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: With an empty chat the composer sits directly under the tabs (y 136 at step 5 on desktop, about 160 on iPad); after each message it moves below the messages (y 276 at step 17). After the roll the roll card ends at the Scenes panel edge and the composer (selects, input, Send) is cut in half or gone: desktop-1366 step 19 and desktop-1920 step 19 (Myself / Roll mode half visible, Send cut), ipad-portrait (composer cut at y 580-600), ipad-landscape (composer vanished, roll card cut mid-row) and android (roll header half visible, composer gone). The GM cannot read the roll or send again without a scroll gesture and nothing shows there is more below. layoutShift reports 0 for step 17, so the metric does not capture the move. (iPad WebKit cannot scroll in this tool, so chat-list scrolling there is not counted.)
- Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1366/gm/19-send-roll.png
- Cause (inferred from source): ChatPanel.svelte:515-527 sets the message list flex 1 1 auto with overflow-y auto and min-height 0 and the composer flex 0 0 auto, so it should scroll; the clipping suggests the chat panel body is taller than its dock cell (about 500 px at 1920, 350 px at 1366). The composer follows the list in normal flow. Not confirmed.
- Fix: pin the composer to the bottom of the chat panel, make only the message list scroll with a visible scrollbar, and scroll to the newest message after send; give the default Chat panel a larger share of the right column than the Scenes panel.
- Status: open
- Note: Severity: Major on desktop (1366 evidence), iPad and android; android's separate composer-instability finding was Minor and is merged here. Fix size: desktop and android files noted it becomes big only if the cause is panel sizing; kept small.

#### gm-session-table-02 [Major] [small] In portrait and on the tablet the message field collapses to a sliver between the selects and buttons
- Profiles: ipad-portrait, android-tablet
- Observed: The textarea is squeezed between the Myself and Roll mode selects and the @doc and Send buttons to about 30 px wide on ipad-portrait (about 125 px on android, in a 52 px box). The placeholder wraps as "Me / ssa", "Synthetic session message." wraps to about 6 lines of 3-4 characters on iPad (3 lines on android) and "/roll 1d20+3" to 3 lines, stretching the row to about 140 px. The user cannot read what they type. The selects have no label saying what "Myself" or "Roll mode" mean.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/16-type-chat-message.png
- Cause (inferred from source): the composer lays selects, field and buttons in one flex row with no wrapping or minimum width for the textarea (chat-composer not opened; unverified).
- Fix: put the text field on its own full-width row above the audience, roll mode, @doc and Send controls whenever the panel is narrower than about 600 px; give the field the remaining width; label the selects.
- Status: open
- Note: Severity: iPad Major, android Minor (as part of composer position); kept Major (highest).

#### gm-session-table-03 [Major] [big] The default arrangement gives the stage under half the width, clips the map and leaves the right column mostly empty
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: At 1920 the stage spans x 55-987 and the right column is 930 px wide, mostly empty dark space below the chat inputs (y 190-540) and the scenes list; at 1366 the stage is about 655-710 px wide; on ipad-portrait the stage is about 390 px (47 percent) with the grid cut at the right edge (6 columns visible) and about 470 px of empty chat above the Scenes panel; on ipad-landscape the stage is about 570 of 1194 px and also cut; on android it is about 485 px, about 7 columns, with the second token cut off by the bottom edge and the label "Mock Hero A" clipped at the right after the drag. The clipped map has no visible scroll, pan or fit-to-view hint, so far cells (for example column 10) are unreachable by touch. Per controller ruling the blocked ping step is a harness limit; this finding is only the small stage area.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/08-activate-keep.png
- Cause (inferred from source): the default dockview layout is a fixed horizontal split regardless of viewport (stage and panel modules not opened; unverified).
- Fix: default to a larger stage share and a narrower chat column; in portrait stack panels under the stage or let the panel side collapse; fit the scene to the stage on activation.
- Status: proposed
- Note: Severity: desktop and android Minor, iPad Major; kept Major (highest).

#### gm-session-table-04 [Major] [big] The GM cannot pick a player's view: the See as list offers only See all and Preview fog
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Step 12 (view-as-hero-a) was blocked on every profile because the select offers no player: desktop-1920 reports no option "See as ux-player-a", desktop-1366, android and both iPad profiles report 'the select offers no option ""'; the open dropdown shows only "See all" and "Preview fog". Per controller ruling this is a product finding, not a harness issue: the "See as" options list token-level owners, and tokens placed through the UI have no owner, so a GM cannot pick a player's view. As a result clear-vision-view (step 13) was skipped and fog and vision were not exercised on any profile.
- Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/12-view-as-hero-a.png
- Fix: list seated players (not only token owners) as See as options, and/or give a token placed through the UI an owner or an assign-owner control, so a GM can preview any player's vision.
- Status: proposed
- Note: Severity and size assigned by this merge: the observation files treated it as a harness issue and gave none; Major because the GM's preview of player vision and fog is core to running a table and the flow could not exercise it; big because the option list derives from token ownership data rather than a label.

#### gm-session-table-05 [Minor] [small] The stage is blank with no loading or empty state on entering the world, and Chat has no empty text
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape
- Observed: After "Enter world" the stage is solid black (1366: a dark grid and one dot; iPad: black) while the toolbar and chat look live, with no spinner, "loading scene" text or "no active scene, open Scenes" hint; the map and tokens appear later (by step 8). The Chat panel shows an empty region with no "No messages yet". When Scenes opens showing Scene 1 as "Viewing" the stage is still black and the row text ("Viewing a scene other than the active one") is jargon. enter-world feedback was 375 / 453 ms desktop and 631 / 646 ms iPad, under 1 s, so a progress indicator is optional; the empty text matters more.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/05-enter-world.png
- Fix: show a loading line on the stage and an empty-state message with an "Open scenes" button for the GM; add an empty hint in the chat.
- Status: open

#### gm-session-table-06 [Minor] [small] Tool rail labels are truncated and the rail overflows the viewport
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The rail is about 44-48 px wide; labels are clipped or wrap to three lines: "Select / Move" (clipped to "Select"), "Place token", "Regio", "Temp", "Meas", "Snap: cell cente", "Cente on my token". Items run off the bottom without a scroll cue: at 1366 the rail is cut at "Snap: cell cente", at 1920 the emote buttons are cut, on android "Snap" is cut by the status bar (the fog and vision tool is not visible at all), on iPad landscape "Center on" is cut at y 800 and portrait cuts the emote column. Buttons are about 44 x 40-48 px, at the edge of the touch minimum; row heights are uneven.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/05-enter-world.png
- Cause (inferred from source): ToolRail.svelte:1453-1506 uses a column with min-width and overflow-wrap anywhere; ToolRail.svelte:1461-1463 sets min-width var(--input-height-coarse) and max-width 100% on buttons, so labels wrap or clip in a narrow column.
- Fix: icons with accessible names and tooltips, or a wider rail; make the rail scroll with an edge fade so hidden tools are reachable.
- Status: open
- Note: iPad file noted a big fix if replaced by an icon toolbar overflow pattern; kept small.

#### gm-session-table-07 [Minor] [small] All chat actions share one filled blue and the destructive Delete is not distinguished
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The channel tabs (All, General, GM), the gear, @doc, Edit, Delete, Change audience and the roll-card buttons all use the same filled blue; the selected tab differs only by bold text. Delete sits about 4 px from Edit under every message with the same colour (a mistouch is easy). Confirmation or undo was not exercised.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/19-send-roll.png
- Fix: secondary style for message actions (hover or focus reveal with a keyboard path), a danger style and a confirm or undo toast for Delete, a clear selected state for tabs (underline or filled pill), and a segmented control for filters.
- Status: open
- Note: Severity: Minor on desktop, iPad and android; android's separate styling finding was Polish and is merged.

#### gm-session-table-08 [Minor] [big] The roll card puts GM recalculation controls inline and they dominate the result
- Profiles: desktop-1920, ipad-portrait, ipad-landscape
- Observed: A 1d20+3 roll shows the formula, "6" large, a boxed "3", then "3" again beside "Reroll this die", "Remove this die", a number spinner or empty dark box (no label) and "Replace this die's face", then three more message buttons; the result takes about 190 px and the controls dominate. The total 6 does not visibly equal 3 + 3, so the relation between the numbers is unclear. Run note: "open-roll-details: no such control; the roll card has no details button". In landscape the card is cut off.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/19-send-roll.png
- Fix: collapse the recalculation controls behind an "Adjust" disclosure or menu, fix the unlabeled slot, and show the breakdown ("3 + 3 = 6").
- Status: proposed
- Note: Fix size: desktop file small (labels, empty slot), iPad file big (moving controls into a disclosure); kept big because the disclosure moves controls.

#### gm-session-table-09 [Minor] [small] Activating a scene changes it for every player in one tap with no confirmation or undo
- Profiles: ipad-portrait, ipad-landscape, android-tablet
- Observed: One tap on Activate (Active badge after 71 ms on android, 250-315 ms on iPad) changes the scene all players render, with only the badge as feedback: no confirmation, toast or undo, and the GM cannot see what changed for players.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/08-activate-keep.png
- Cause (inferred from source): SceneBrowserPanel.svelte:248 calls activate directly; the doc comment (lines 112-123) says Activate sets the scene every player renders.
- Fix: show a toast "Scene 1 is now active for everyone" with Undo.
- Status: open

#### gm-session-table-10 [Minor] [small] Scene row buttons wrap raggedly in portrait and the row height changes between states
- Profiles: ipad-portrait
- Observed: The four buttons break into 2 + 2 (Activate, View / Configure, Levels) and once active into 3 + 1 with Levels alone; the row height changes between steps 07 and 08. Landscape fits on one line.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/08-activate-keep.png
- Fix: equal-width buttons in a fixed grid or a single row.
- Status: open

#### gm-session-table-11 [Minor] [small] The worlds list puts a red Delete button a finger-width from the world entry
- Profiles: ipad-portrait, ipad-landscape, android-tablet
- Observed: The red-outlined "Delete" sits about 8 px from the world button, so a miss-tap on a finger could delete; a confirmation was not shown in the flow and not tested.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/04-log-in.png
- Fix: move Delete into a per-row menu, add space and ensure a confirmation.
- Status: open
- Note: Severity: iPad Minor, android Polish; kept Minor.

#### gm-session-table-12 [Minor] [small] The top bar shows a raw world UUID, unexplained presence chips and clips in portrait
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The bar reads "world <uuid>" (for example "world c74be99b-48f6-4804-ae99-4686b27b3a66") instead of a name. Three "U" avatar chips with differently coloured dots cannot be told apart and online state is carried by dot colour alone; "Pause game" and "Also pause audio" have no label on what pausing does. In ipad-portrait "Pause game" wraps to two lines and is cut at the top and bottom of the 40 px bar, the chips are cropped at the right and the title is truncated with an ellipsis.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/05-enter-world.png
- Fix: show the world name (id in a details view), a tooltip or initials per user, a text or shape cue for presence, no-wrap Pause game.
- Status: open
- Note: Severity: iPad portrait Minor, desktop and android Polish; kept Minor.

#### gm-session-table-13 [Minor] [small] Drag and select take 0.2 to 1.2 s with no visible in-progress feedback
- Profiles: desktop-1920, desktop-1366, android-tablet
- Observed: Selecting a token takes 225 ms and a drag 637 ms (1920), 631 ms (1366) and 1206 ms (android, floor 4.7 ms, 5 to 10 times the next slowest tool step). The screenshots show only the end state; no path, distance or ghost is visible, and stills cannot show whether the token follows the pointer. The android figure may include the script's CDP drag duration, so it may not be pure UI latency; cause unknown.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/11-drag-hero-a.png ; Video: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/video.webm @ 00:02.346 (videoOffsetMs 2346); desktop-1920 video.webm @ 00:02 (offset 2006 ms)
- Fix: show an immediate selection ring and a ghost token at the drop cell while the move is confirmed; verify in video whether the token tracks the pointer.
- Status: open
- Note: Severity: android file Major (low confidence), desktop Polish; set to Minor because the desktop profiles show about 630 ms and the android figure may include the CDP drag duration (iPad drag was not available).

#### gm-session-table-14 [Minor] [small] Ping has no hint and the initial ping marker is a tiny dot
- Profiles: desktop-1920, desktop-1366
- Observed: With Ping selected nothing says how to ping ("click the map"); at 1920 the marker is a 6 px dot at 280 ms (step 15) that is easy to miss.
- Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/15-ping-stage.png
- Fix: a tool hint line and a larger initial ping marker.
- Status: open

#### gm-session-table-15 [Minor] [small] The "See all" view selector is an unlabeled native select about 36 px tall
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: A dropdown reading "See all" (options "See all" and "Preview fog") floats in the stage corner next to "Ghost other levels" with no label saying it is a view-as control; height is about 36 px, under the 44 px used by the rail and chat buttons; the "Ghost other levels" checkbox is about 13 px with its label beside it.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/12-view-as-hero-a.png
- Cause (inferred from source): Stage.svelte line 704 gm-view-select (not read further).
- Fix: add a visible label ("View as"), raise the control to the coarse height and make the checkbox row a 44 px target.
- Status: open
- Note: Severity: iPad and android Minor, desktop Polish; kept Minor.

#### gm-session-table-16 [Polish] [small] Selecting a token inserts a rail item and pushes the emotes down
- Profiles: desktop-1920, desktop-1366, ipad-portrait
- Observed: Selecting Mock Hero A adds "Speak as this token" above the emote buttons and pushes them down about 100-110 px, so a user aiming at an emote can hit the wrong one. layoutShift reports 0 (desktop: the metric does not see it; iPad: not measured on WebKit).
- Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/10-select-hero-a.png
- Fix: reserve the slot disabled when no token is selected, or place the button in a context bar.
- Status: open

#### gm-session-table-17 [Polish] [small] Form controls render in a serif or monospace face with a low-contrast placeholder
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: "Message #General" is tiny grey monospace (desktop) or serif (iPad) text on a grey field; the selects "Myself", "Roll mode" and "See all" and the textarea use a different look from the buttons beside them (grey native controls). Only the composer input shows a visible focus ring in the desktop stills.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-landscape/gm/15-ping-stage.png
- Fix: font inherit on form controls, an AA-contrast placeholder, visible labels on Myself (audience) and Roll mode.
- Status: open

#### gm-session-table-18 [Polish] [small] Disabled controls are almost invisible and give no reason
- Profiles: ipad-portrait, ipad-landscape
- Observed: "Center on my token" and "Activate" (after activation) are dark grey on dark, below readable contrast; Send is dim blue when empty.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/08-activate-keep.png
- Fix: raise disabled contrast slightly and add a tooltip reason.
- Status: open

#### gm-session-table-19 [Polish] [small] Login labels are small and low contrast
- Profiles: ipad-portrait, ipad-landscape
- Observed: "Username" and "Password" are about 13 px mid-grey on the dark card; the card is top-left aligned inside an empty page.
- Evidence: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/01-open-app.png
- Fix: use the primary text token for labels.
- Status: open

#### gm-session-table-20 [Polish] [small] The Scenes panel repeats its title and its menu button is small
- Profiles: desktop-1920, desktop-1366, android-tablet
- Observed: The tab reads "Scenes" and the body repeats an h2 "Scenes" a few px below; the panel's kebab (vertical dots) is about 20 px wide.
- Evidence: docs/ux-audit/media/before/gm-session-table/android-tablet/gm/07-open-scene-browser.png
- Fix: remove the h2 and enlarge the kebab to 44 px.
- Status: open

#### gm-session-table-21 [Polish] [big] Opening a scene needs a launcher detour because Scenes is not open by default
- Profiles: desktop-1920, desktop-1366
- Observed: Activating a scene took open launcher, open Scenes, then Activate (steps 6-8); the Scenes panel is not open by default for a GM, so the main task has no visible entry. The launcher menu works.
- Evidence: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/07-open-scene-browser.png
- Fix: open Scenes by default for a GM with no active scene.
- Status: proposed

#### gm-session-table-22 [Polish] [small] A small layout shift on the first paint of the login screen
- Profiles: android-tablet
- Observed: layoutShift 0.0613 at step 1 (under the usual 0.1 bound); the screenshot does not show what moved. The observation file cites no screenshot for this finding.
- Evidence: run.json step 1 (layoutShift 0.061328125, feedbackMs 216); no screenshot cited by the observation file
- Fix: reserve space for the login card.
- Status: open

## gm-session-combat-audio: Run combat, then audio and pausing the session

### Strengths

- Starting combat is instant and readable: Create combat, Add selected tokens, Roll all and Advance answer in 58-207 ms on desktop (up to about 700 ms on iPad, 57-219 ms on android). Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/16-roll-initiative.png; run.json steps 8-19.
- "Add selected token (0)" is visibly dimmed until a token is selected and the count shows the state, so the select-then-add rule is discoverable. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/10-select-hero-a.png; docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/13-add-hero-b.png
- End combat is guarded by an inline two-stage confirm (End becomes "Really end?") and the result is a clear empty state, "No combat running on this scene." with one full-width Create combat button. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/20-end-combat.png; docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/20-end-combat.png; docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/07-open-combat-tracker.png
- The pause dialog says what players lose and keep ("Chat, dice, doors and sheets keep working"), offers an optional note, a Cancel / Pause pair and focus in the field; afterwards a "The game is paused" chip appears, the toggle reads "Resume game" and resume is one tap. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/30-confirm-pause.png; docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/29-pause-session.png
- Roll results show in chat, in the initiative field and as number badges on the tokens, linking initiative to the map. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/16-roll-initiative.png
- Audio unlock is signalled: the status-bar item changes from "Enable audio" to a speaker icon and the Audio panel shows Master / Music / Ambience / SFX channels. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/24-unlock-audio.png
- In iPad landscape the combatant rows lay out whole (handle, name, initiative, Roll, Defeated, Hide) with no clipping and the buttons fit on two rows; the Panels launcher is a labelled list with touch-sized rows. Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/13-add-hero-b.png; docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/06-open-launcher.png

### Findings

#### gm-session-combat-audio-01 [Blocker] [small] The Audio panel does not show or scroll to the playlist search, playlists, or the lower volume sliders
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Opening Audio shows only "Duck gain: 1.00" and the Channels sliders: all four channels at 1920 (SFX clipped at the bottom edge), only Master and half of Music at 1366 and on iPad landscape, Master only on android, Master to SFX on iPad portrait. The playlists search field (step 25: input[data-testid="playlists-search"]) and playlist list lie below the visible panel, so the GM cannot start a playlist; the Ambience slider is unreachable at 1366, on iPad landscape (step 27) and on android. Steps 26 and 28 (play, stop) were skipped. There is no scrollbar or cue that more exists. Controller ruling applied: the harness wheels inside a scrollable ancestor when one exists, so these Chromium offscreen blocks (desktop, android) mean the panel offered no working scroll; this is observed and the "cannot prove scrolling" hedges are dropped. On iPad the clipped layout is visible in the screenshots (iPad scroll behaviour is not counted).
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/23-open-audio.png
- Cause (inferred from source): audio panel content taller than the panel with no scroll container (inferred; the audio panel markup was not read).
- Fix: make the Audio panel body scroll with a visible scrollbar and a minimum height (or allow panels to be maximised), and put the playlist list first.
- Status: open
- Note: Severity: android Blocker, desktop and iPad Major; kept Blocker (the GM cannot start any audio) with hedges dropped per the controller ruling. Fix size: android file big if the container is absent, desktop big with small parts, iPad small if overflow only; kept small because the arrangement change is the separate squeeze finding.

#### gm-session-combat-audio-02 [Major] [small] The tracker never shows whose turn it is: "Round 1 Current turn" has no name and no row is highlighted
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: After Start and Advance the header reads "Round 1 Current turn" (then "Round 2", "Round 3") with the combatant name missing, no row is highlighted as active and the rows look identical before and after Advance (steps 17, 18, 19); only the round number changes. On android the header wraps to three rows (buttons, notation, Delete) and the combatant list starts at the bottom edge, so order is not visible at all. Advance took 1028 ms (portrait) and 1005 ms (landscape) on iPad with only a lighter pressed tint as progress.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/18-next-turn.png
- Cause (inferred from source): CombatHeader.svelte:127 uses flex-wrap: wrap, so at the narrow width the header grows to three rows and pushes the list down (android file).
- Fix: show the active combatant name in the header ("Round 1, current: Mock Hero A"), highlight its row, add a pending state on Advance, and compact the header so the list stays visible.
- Status: open
- Note: Fix size: android file rated big for the real fix (panel layout); that part is the squeezed-stack finding, so this stays small.

#### gm-session-combat-audio-03 [Major] [small] Combatants are listed as "Unnamed" and the initiative field has no label
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Both combatants appear as "Unnamed" while the map labels the tokens "Mock Hero A" and "Mock Hero B", so the GM cannot tell which row is which token; the per-row initiative field has no label. It may be a test-data effect (iPad file); unverified.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/13-add-hero-b.png
- Fix: fall back to the token or actor name when the combatant has none; label the initiative field.
- Status: open
- Note: Severity: desktop and iPad Major, android Minor; kept Major (highest).

#### gm-session-combat-audio-04 [Major] [small] Combatant rows and the toolbar overflow the panel horizontally in portrait
- Profiles: ipad-portrait
- Observed: The row's Roll button is cut at the right panel edge ("Ro"), Defeated and Hide are not visible, and the Notation field runs past the edge; the toolbar wraps unevenly (Start/Pause/Advance, then Sort/End/Notation, then Roll all/Settings/Delete). Nothing shows the panel scrolls sideways, so a GM cannot reach Defeated or Hide for a combatant.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/13-add-hero-b.png
- Cause (inferred from source): likely a non-wrapping flex row in the combat tracker with no overflow handling (inferred; unverified).
- Fix: let the row wrap or shrink the name and initiative fields so Roll, Defeated and Hide stay inside the panel at the portrait panel width.
- Status: open

#### gm-session-combat-audio-05 [Major] [big] Opening a second or third panel squeezes the right dock into clipped slivers
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Opening Combat then Audio shrinks Chat to a sliver (the "Reroll this die" buttons and the second message are cut mid-row) and Combat to its heading plus "No combat running on this scene." (the Create combat button is sliced by the Audio panel header at y of about 410 on android; in landscape iPad the combat panel shrinks to "No combat" with Audio taking the rest). Three panels share a 570 px column; at 1366 the dock is 48 percent of the width split in three so each shows about a third of its content (chat clipped to one card in steps 20-30, audio 1.5 channels). Panels do not rebalance relative to 1920, and the empty "No combat running" block keeps about 200 px.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/23-open-audio.png
- Fix: tabs for the right column on narrow screens, or collapse the other panels when one is opened; give each docked panel a minimum height.
- Status: proposed
- Note: Severity: android Major, desktop and iPad Minor; kept Major (highest). Same root as gm-scene-prep and gm-first-run arrangement findings.

#### gm-session-combat-audio-06 [Minor] [small] Tool rail truncates its labels, runs off the bottom and has narrow buttons
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: Tool buttons are about 40-48 px wide and clip text: "Select / Move" (cut to "Select"), "Meas", "Regio", "Temp", "Cente on my token" (greyed, with no reason shown), "Snap: cell cente", "Speak as this token". The rail runs off the bottom of the viewport with an unreachable tail (emoji, FX, Snap) and no scroll cue; some buttons are narrower than the 44 pt guidance. Same on both desktop widths.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/08-create-combat.png
- Fix: widen the rail or use icons with accessible names and tooltips; give the greyed button a reason.
- Status: open

#### gm-session-combat-audio-07 [Minor] [small] The combat toolbar has no action hierarchy, run-together status text and controls enabled out of order
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: "Combat tracker" sits flush to the panel's left edge; status text "Not started No turn" runs into the buttons with no separator; Start, Pause, Advance, Rewind, Sort, End, Roll all, Settings, Delete (and per row Roll, Defeated, Hide, Remove) are the same blue so Advance is not primary and destructive Delete, End and Remove look like Roll. Before combat starts Pause, Advance, Sort and End are already enabled; after Start the Start button stays enabled. The toolbar wraps at different points (1920 step 8 leaves Delete orphaned; 1366 step 14). The combat "Pause" sits next to the unrelated session "Pause game" in the top bar. The per-row initiative field has no label and Remove is dimmed for the active row only (step 17) with no explanation.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/17-begin-combat.png
- Fix: pad the panel, separate status from actions, make Advance primary and give End, Delete and Remove a danger style, disable Start once started and Advance before start, rename the combat Pause (for example "Hold turns") or clarify.
- Status: open

#### gm-session-combat-audio-08 [Minor] [small] Chat roll cards are cut off by the Combat panel and carry always-visible developer-style buttons
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The second roll card is clipped mid-button by the Combat panel header (1920 step 16, "Reroll this die" row cut; 1366 step 17 the second card is a sliver at y about 390); no scrolling cue; the message field scrolls out in steps 16 and 17. The cards show "Reroll this die / Remove this die / blank box / Replace this die's face" as full-size blue buttons with an unlabeled empty input between them, which dominates the result of a simple initiative roll. Native selects "Myself" and "Roll mode" look grey-brown against the blue buttons and the disabled Send is low contrast (android).
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/16-roll-initiative.png
- Fix: fix the clipping and label the empty slot; keep the composer pinned; the disclosure for the die controls is the gm-session-table roll card proposal.
- Status: open
- Note: Severity: desktop Minor, android Polish; kept Minor. Fix size: desktop file small to big; kept small (the larger change is already proposed under gm-session-table).

#### gm-session-combat-audio-09 [Minor] [small] "Enable audio" is a tiny status-bar chip, and the result is a bare speaker icon
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The browser autoplay unlock is a small "Enable audio" chip in the status bar (about 80-90 x 20-22 px); the GM must find it to hear anything. Opening the Audio panel does not say that audio is locked and shows controls as if working; the only confirmation is the icon swap at step 24, which is a bare speaker icon with no text, so enabled versus muted is unclear. Feedback 434-474 ms on iPad.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/23-open-audio.png
- Fix: show "Audio is locked - click to enable" inside the Audio panel, enlarge the chip to 44 px and label the unlocked state.
- Status: open

#### gm-session-combat-audio-10 [Minor] [small] Channel mixer rows are misaligned and give no volume value or mute state
- Profiles: desktop-1920, desktop-1366
- Observed: Channel labels (Master, Music, Ambience, SFX) are flush against the panel edge; the sliders start at different x positions (1920: Master 1043, Music 1036, Ambience 1065, SFX 1020) so the controls do not form columns; there is no numeric volume (only "Duck gain: 1.00" has one); the mute buttons show an identical icon on every channel with no pressed or muted state; after the Ambience slider moved at step 27 nothing else confirms it.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/24-unlock-audio.png
- Fix: align the rows in a grid, pad the labels, add a value readout and a muted state.
- Status: open

#### gm-session-combat-audio-11 [Minor] [small] On narrow widths the top bar clips: Pause game wraps, the paused chip is truncated and the pause is easy to miss
- Profiles: ipad-portrait, android-tablet
- Observed: "Pause game" wraps to two lines and is clipped at the top of the bar; the world name is cut ("world ee4116e0-00a8-40b3-b93d-6c8..." on iPad, "9050..." on android); the "U" presence avatars are clipped at the right; when paused the chip reads "The game i..." (iPad) or "The game is pa..." (android) and "Resume game" wraps and is clipped at the top. The only paused cue in portrait is that truncated chip and a relabelled toggle; the pause note typed in the dialog is not shown anywhere in the bar. Landscape iPad shows full labels.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/31-resume-session.png
- Fix: keep the pause label on one line, give the paused chip priority over the world id (shorten or hide the id), use a shorter "Paused" text, and show the pause note.
- Status: open

#### gm-session-combat-audio-12 [Minor] [small] Begin combat, Advance and Enter world take 0.5 to 1.5 s with no pending state
- Profiles: desktop-1920, desktop-1366, ipad-portrait, ipad-landscape
- Observed: begin-combat (step 17) 981 ms at 1920 and 522 ms at 1366 (floor 11 / 8 ms), the only desktop step near 1 s with no spinner or pending state on the Start button (possibly caused by the dice rolls; inferred); Advance 322 ms (1366 step 18), 1028 ms (iPad portrait) and 1005 ms (landscape); enter-world 1464 ms in iPad portrait (floor 42.4) and 860 ms in landscape (561 / 515 desktop). Whether a loader shows during the iPad wait is unverified because only the final frame was viewed.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/18-next-turn.png
- Fix: disable the button and show a busy state while the combat or turn change is confirmed; show a loader after Enter world.
- Status: open
- Note: Severity: desktop Minor; iPad enter-world part Polish; kept Minor.

#### gm-session-combat-audio-13 [Minor] [small] The stage is small beside the dock and the status bar covers the bottom row of the canvas
- Profiles: desktop-1366, ipad-portrait, ipad-landscape, android-tablet
- Observed: The map pane is about 480 x 570 px on android (the second hero token is half hidden at the bottom edge under the status bar, the foe is off screen), about 390 px wide on iPad portrait with cells cut at the panel edge, and about 10 grid columns at 1366. The GM has no visible pan hint. Per controller ruling the blocked select-hero-b and select-foe steps are harness limits (the script does not pan); this finding is only the small stage and the status bar over the canvas edge.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/12-select-hero-b.png
- Fix: reserve the status bar height at the bottom of the canvas; the larger default arrangement is the stage finding in the other flows (and a tracker 'Add all tokens on scene' action is optional).
- Status: open
- Note: Severity: android file Major, iPad Minor; set to Minor because the android Major rating rested on the blocked add steps, which the ruling classes as harness limits.

#### gm-session-combat-audio-14 [Minor] [small] Several controls in the thin top and bottom bars are below a comfortable touch size
- Profiles: android-tablet
- Observed: The "Also pause audio" checkbox is about 14 px, the presence avatars about 22 px (all labelled "U", indistinguishable) and the speaker toggle after unlock is small; estimated by eye from 1024x640 screenshots.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/05-enter-world.png
- Fix: minimum 44 px hit area with padding; distinguish avatars by initials.
- Status: open

#### gm-session-combat-audio-15 [Polish] [small] Combat toolbar buttons re-flow when state changes (Really end?, Start appears)
- Profiles: ipad-landscape, android-tablet
- Observed: In landscape iPad End moves to a new row as "Really end?", Notation / Roll all / Settings shift right and Delete vanishes, so the confirm control is not where the finger just was; on android Start appears at the left once a combatant exists and the other buttons shift right and re-wrap. run.json reports layoutShift 0 for these (input-driven shifts are ignored).
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/20-end-combat.png
- Fix: reserve the slot and disable instead of hiding.
- Status: open

#### gm-session-combat-audio-16 [Polish] [small] "Really end?" does not say what is lost and there is no undo
- Profiles: android-tablet
- Observed: After confirming, the combat and its list disappear with no notice.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/21-confirm-end-combat.png
- Fix: wording ("End combat and discard round history?"); a toast with Undo is a larger change.
- Status: open

#### gm-session-combat-audio-17 [Polish] [small] Pause dialog is off-centre and the Pause game button reads like a label
- Profiles: desktop-1920, desktop-1366
- Observed: The dialog sits between the map and the right panels (about 740-1180 px at 1920) rather than centred on the viewport; "Pause game" has no button outline beside the "Also pause audio" checkbox; the checkbox state is not reflected after pausing; the paused badge wraps the title and shifts the title bar (1366 step 30 vs 31).
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/30-confirm-pause.png
- Fix: centre the dialog, give Pause game a button style, reflect the audio-pause choice in the badge.
- Status: open

#### gm-session-combat-audio-18 [Polish] [small] The Pause button stays highlighted after Resume
- Profiles: android-tablet
- Observed: Step 31 shows "Pause game" in the teal active tint while the game is running again (a sticky touch hover or focus state, inferred).
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/31-resume-session.png
- Fix: clear the active state on resume; scope hover styles to fine pointers.
- Status: open

#### gm-session-combat-audio-19 [Polish] [small] The pause note field has only a placeholder
- Profiles: android-tablet
- Observed: "Back in 5 minutes" is placeholder text with no visible label. On a real tablet the keyboard would cover the lower half of the 640 px viewport; no keyboard estimate exists for this tap step, so that is unverified.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/29-pause-session.png
- Fix: add a visible label.
- Status: open

#### gm-session-combat-audio-20 [Polish] [small] A small layout shift on first paint
- Profiles: desktop-1920, desktop-1366, android-tablet
- Observed: open-app layoutShift 0.033 (1920), 0.046 (1366) and 0.06 (android); enter-world 0.0003 on 1920: below the common 0.1 bound. The observation files cite only run.json, no screenshot.
- Evidence: run.json step 1 (desktop-1920 0.033, desktop-1366 0.046, android-tablet 0.06); no screenshot cited by the observation files
- Fix: reserve space for the login card.
- Status: open

## Functional bugs

### gm-first-run-BUG-01: The Settings panel does not scroll, so account, Members and invite controls cannot be reached
- Observed: Settings content is about 4,478 px inside a 308 px container and a wheel changed no scrollTop (measured directly, per controller ruling); steps 18, 19 and 22 are blocked as offscreen on desktop-1920, desktop-1366 and android-tablet. The same defect underlies gm-first-run-01, the panel clipping finding in gm-scene-prep and the Audio finding in gm-session-combat-audio.
- Evidence: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/17-open-settings.png
- Steps to reproduce: Complete the flow to step 17 at 1366x768 or 1920x1080, open Panels > Settings, and try to reach Members (wheel over the panel).

### gm-scene-prep-BUG-01: The map background disappears between set-grid-size and choose-wall-tool (suspected, unverified)
- Observed: In steps 09-13 the viewed scene shows tan tiles; at step 14 (wall tool) the tiles are gone and only a dark empty grid remains, on ipad-portrait and ipad-landscape. The two preceding actions were blocked (step 12 or 11; step 13), so no successful tap should have cleared it. Possible causes (unverified): a 'No background' tap that fell through, or the stage re-rendered on scene view. Major if confirmed. Comparison shots: ipad-portrait 13-set-grid-size.png vs 14-choose-wall-tool.png and the ipad-landscape pair.
- Evidence: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/14-choose-wall-tool.png
- Steps to reproduce: Log in as gm, enter the world, open Scenes, tap New scene, tap View on Scene 2, tap Configure, then tap the Wall tool. Observe the stage.

### gm-session-combat-audio-BUG-01: A large black hexagon appears on the map after Roll all and stays after combat ends (suspected)
- Observed: Seen on all three device families. Desktop: after Roll all a solid black hexagon (a die shape) covers tokens and grid and remains through combat end, audio and pause/resume (docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/17-begin-combat.png; docs/ux-audit/media/before/gm-session-combat-audio/desktop-1366/gm/17-begin-combat.png). iPad: from step 17 a black hexagon or diamond sits next to the tokens, hides Mock Hero A and stays to step 31, with a small die chip ("12"/"1") beside Hero B (docs/ux-audit/media/before/gm-session-combat-audio/ipad-portrait/gm/17-begin-combat.png; docs/ux-audit/media/before/gm-session-combat-audio/ipad-landscape/gm/17-begin-combat.png). Android: first appears at step 17 (absent at step 16), covers about 190 x 250 px next to the hero and remains through step 31 (docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/17-begin-combat.png). Possibly a 3D dice overlay that fails to render or is never dismissed, or a headless-GPU (WebGL) artefact of the test browsers (inferred; verify on a real GPU before treating it as a product defect). Major if confirmed.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/17-begin-combat.png
- Steps to reproduce: Log in as GM, enter the world, Panels > Combat > Create combat, select a token and Add selected tokens (two tokens), tap Roll all, Start; watch the map; then End > Really end?.

### gm-session-combat-audio-BUG-02: The tracker status text "Current turn" ends without a name (suspected)
- Observed: After Start the summary reads "Round 1 Current turn" with the name missing on all profiles (desktop file: 'state text ends without a name'); may be missing data for the test tokens (combatants are also "Unnamed"). Related to gm-session-combat-audio findings on turn and Unnamed.
- Evidence: docs/ux-audit/media/before/gm-session-combat-audio/desktop-1920/gm/17-begin-combat.png
- Steps to reproduce: Create combat, add a token, Start, read the summary line above the rows.

Not listed as bugs: unreachable controls caused by a non-scrolling panel (tracked as findings; the same defect as gm-first-run-BUG-01), the grid size not taking effect in gm-scene-prep (an unreachable control, not a confirmed product bug), and the observers' "no wrong result seen" notes for gm-session-table.

## Proposals

<a id="p-gm-first-run-02"></a>

### P-gm-first-run-02: Inviting and seating players is not discoverable from the first-run path
- Problem: The ready screen promises that the GM can invite players but nothing after world creation says where; the controls sit in Settings below a fold that does not scroll.
- Screenshots: docs/ux-audit/media/before/gm-first-run/desktop-1920/gm/17-open-settings.png
- Proposed change:

```
Top bar:  [shadowcat] [World name]   [Invite players] [Pause game] ...
After create world -> prompt card: "Invite your players" [Create invite] [Later]
Tour: step 1 Stage, step 2 Vision, step 3 "Invite players" (spotlight on the top-bar button)
Launcher: "My settings" / "World settings" (renamed)
```

- What it affects: Topbar module, tour definitions, onboarding copy, settings panel (Members section), launcher labels and locale strings.
- Recommendation: Do it: add the top-bar entry and the tour step first (the copy-only part can ship alone), then move the Members section.

<a id="p-gm-first-run-04"></a>

### P-gm-first-run-04: Default dock arrangement gives an empty Chat half the dock and squeezes the working panel
- Problem: The right dock splits evenly between an empty Chat and the newly opened panel, so the working panel is cut off on 768 px and tablet heights.
- Screenshots: docs/ux-audit/media/before/gm-first-run/android-tablet/gm/17-open-settings.png
- Proposed change:

```
Before:  dock = [Chat (empty)  ~50%]      After:  dock = [Chat | Settings] tabs, full height
                  [Settings   ~50%]                   or Settings 70% / Chat 30% when Chat is empty
```

- What it affects: Default panel layout and PanelHost placement rules; every panel opened from the launcher.
- Recommendation: Open launcher panels as a tab in the focused group on viewports under about 700 px high; keep the split on tall desktops.

<a id="p-gm-scene-prep-03"></a>

### P-gm-scene-prep-03: Default arrangement gives Chat half the screen, leaving a small stage and the right dock squeezed
- Problem: The default layout gives Chat half the screen, so the stage is 390-935 px wide and the panels opened for scene prep are squeezed into the right dock.
- Screenshots: docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/05-enter-world.png
- Proposed change:

```
Before (landscape): [rail][ Stage ~485 px ][ Chat 50% empty ]
After:              [rail][ Stage ~65% ][ dock: Scenes | Settings | Assets tabs ]
Portrait:           Stage on top, tabbed panel drawer below, Chat collapsed
```

- What it affects: Default panel layout, PanelHost placement, tablet and portrait breakpoints; every flow that opens panels.
- Recommendation: Do it together with the first-run arrangement proposal; one default-layout change fixes both.

<a id="p-gm-scene-prep-06"></a>

### P-gm-scene-prep-06: The rail is one undifferentiated list of tools, snap toggles, a disabled action and emotes
- Problem: Tools, snap toggles, a disabled action and six emotes share one overflowing column; toggle state is unreadable.
- Screenshots: docs/ux-audit/media/before/gm-scene-prep/ipad-portrait/gm/05-enter-world.png
- Proposed change:

```
Rail:  [Select] [Place] [Draw] ...   <- Tools
       ---------------------------
       [Snap: grid] [Snap: centre]   <- Toggles (show on/off)
       ---------------------------
       [Emotes v]                     <- one button opening a popover
```

- What it affects: ToolRail.svelte and the scene-tools contributions; the rail width and its tour spotlights.
- Recommendation: Do it after the label fix; collapse emotes into a popover to free vertical space.

<a id="p-gm-scene-prep-07"></a>

### P-gm-scene-prep-07: A scene cannot be named; it stays Scene N
- Problem: Scenes appear as Scene 1, Scene 2 and cannot be renamed, so a GM with several scenes cannot tell them apart.
- Screenshots: docs/ux-audit/media/before/gm-scene-prep/android-tablet/gm/08-create-scene.png
- Proposed change:

```
Scene row:  [thumb] Scene 2  (double-click or pencil to rename)
            [Activate] [View] [Configure] [Levels]
```

- What it affects: Scene browser panel, the scene document's name field, the Game settings panel title.
- Recommendation: Do it; it is small in UI terms but a new control and a document field check.

<a id="p-gm-session-table-03"></a>

### P-gm-session-table-03: The default arrangement gives the stage under half the width, clips the map and leaves the right column mostly empty
- Problem: The stage gets under half the width and the map is clipped while Chat and Scenes fill the other half with empty space; far cells cannot be reached.
- Screenshots: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/08-activate-keep.png
- Proposed change:

```
Before: [rail][ Stage ~45% ][ Chat 55%: tabs, empty, composer ]
                                [ Scenes row                  ]
After:  [rail][ Stage ~70%, fit-to-view on activate ][ Chat + Scenes tabs ~30% ]
Portrait: Stage on top; Chat / Scenes in a tabbed drawer below
```

- What it affects: Default dockview layout, stage fit-to-view on scene activation, tablet and portrait breakpoints; the same change as the first-run and scene-prep arrangement proposals.
- Recommendation: Do it as one default-layout change shared with the other flows.

<a id="p-gm-session-table-04"></a>

### P-gm-session-table-04: The GM cannot pick a player's view: the See as list offers only See all and Preview fog
- Problem: The GM's See as select lists only token owners; tokens placed through the UI have no owner, so no player's view can be previewed and fog and vision cannot be checked.
- Screenshots: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/12-view-as-hero-a.png
- Proposed change:

```
View as: [ See all        v]
         [ See all            ]
         [ Preview fog        ]
         [ Player: ux-player-a ]   <- seated players, owner or not
         [ Token: Mock Hero A  ]
```

- What it affects: Stage view-as select (Stage.svelte gm-view-select), token ownership on placement, player seat list, fog and vision preview.
- Recommendation: Do it: list seated players as options; separately decide whether placed tokens should get an owner.

<a id="p-gm-session-table-08"></a>

### P-gm-session-table-08: The roll card puts GM recalculation controls inline and they dominate the result
- Problem: Per-die recalculation buttons and message actions sit inline under every roll and dominate the 1d20+3 result.
- Screenshots: docs/ux-audit/media/before/gm-session-table/ipad-portrait/gm/19-send-roll.png
- Proposed change:

```
Roll card:  1d20+3 = 6   [3] + 3
            [Adjust v]  [Edit] [...]
(Adjust opens: Reroll die | Remove die | Replace face [__])
```

- What it affects: Chat card rendering (roll segment), SegmentList roll component, GM-only controls.
- Recommendation: Do it; keep the result first and the GM tools behind a disclosure.

<a id="p-gm-session-table-21"></a>

### P-gm-session-table-21: Opening a scene needs a launcher detour because Scenes is not open by default
- Problem: A GM entering a world with no active scene has to find the launcher and then Scenes before anything can be activated.
- Screenshots: docs/ux-audit/media/before/gm-session-table/desktop-1920/gm/07-open-scene-browser.png
- Proposed change:

```
Empty stage:  "No active scene."  [Open Scenes]
Or: dock opens with Scenes tab selected when no scene is active
```

- What it affects: Default panel set for the GM role, empty-state content on the stage.
- Recommendation: Do it with the stage empty-state finding; low cost.

<a id="p-gm-session-combat-audio-05"></a>

### P-gm-session-combat-audio-05: Opening a second or third panel squeezes the right dock into clipped slivers
- Problem: Each panel opened from the launcher splits the right dock further, so Chat, Combat and Audio are each cut to a sliver and the working panel cannot be used on a 640-768 px high screen.
- Screenshots: docs/ux-audit/media/before/gm-session-combat-audio/android-tablet/gm/23-open-audio.png
- Proposed change:

```
Before: dock = [Chat sliver][Combat sliver][Audio  cut off]
After:  dock = tabs [Chat | Combat | Audio] one panel at full height,
        plus a pinned strip for the composer; wide desktops may keep a 2-panel split
```

- What it affects: Default panel layout, PanelHost placement and launcher behaviour for all GM panels; shares its fix with the first-run, scene-prep and session-table arrangement proposals.
- Recommendation: Do it once for all flows: tabs in the right dock under about 800 px height, split only on tall screens.

## Harness issues

- gm-first-run, all profiles: seat-existing-account has no matching control; the run note says seating happens only through an invite code the player redeems. This is a flow-definition limit, not a UI cause.
- gm-first-run, all profiles: steps 20, 21, 23, 24 skipped as dependents of the blocked steps, so the second account, invite creation and member list have no evidence.
- gm-first-run, desktop-1920, desktop-1366, ipad-portrait, ipad-landscape: screenshots of blocked steps 18 and 22 (iPad: 18 to 24) are identical to step 17.
- gm-first-run, ipad-portrait, ipad-landscape: WebKit cannot scroll in this tool, so scroll behaviour of Settings on iPad is not measured; layoutShift is 0 on WebKit because it is not measured (unknown, not 'no shift').
- gm-first-run, ipad-portrait, ipad-landscape: step 11 screenshot is identical to step 10 (the tour offer was already visible); android-tablet shows the same duplication (step 10 shows the world page with the offer, as step 11).
- gm-first-run, android-tablet: tour screenshots lag one state behind the step names (step 12 already shows stage step 1 of 2; step 14 shows the vision step; step 15 shows the hint).
- gm-first-run, android-tablet: step 5 target recorded as the generated class button.svelte-18qulo5 (works but fragile); blocked steps 18, 19 name input.svelte-sve2b5 (hashed class selector).
- gm-first-run, android-tablet, ipad-portrait, ipad-landscape: keyboard is an estimate, not a real keyboard; the *-keyboard.png files for steps 2, 6, 7, 9 were not opened.
- gm-scene-prep, desktop-1366: steps 15, 16 (draw-wall) target cell (8,2) covered by div.dv-void-container; the script aimed at a cell outside the stage and does not pan the map (controller ruling: harness limit). Same on android-tablet (covered by section.scene-browser).
- gm-scene-prep, desktop-1920, desktop-1366, android-tablet: step 19 (draw-region) target cell (10,3) lies in the right-hand panel area or outside the visible stage; script aim, not panned. android-tablet step 21 (place-light) cell (5,5) covered by the Game settings provenance paragraph; ipad-portrait step 21 cell (5,5) behind the right-hand panels; desktop-1366 and android-tablet step 31 cell (6,8) outside the visible area.
- gm-scene-prep, ipad-portrait, ipad-landscape: touch-drag not available on WebKit (steps 15, 16, 19) and swipe not available (steps 18, 30; step 22 in landscape); tool limits. WebKit cannot scroll in this tool; layoutShift 0 on WebKit is not measured. Wall, region and light drawing by drag, token placement and selection are therefore not judged on iPad.
- gm-scene-prep, all profiles: steps 22, 25 and 33 give only a canvas repaint as feedback (the stage host exposes no light-radius or selection attribute), so no real outcome check exists.
- gm-scene-prep, all profiles: steps 27, 32, 33 (iPad also 12, 15, 16, 18, 19, 22, 30, 31; android also 12, 22) were skipped as dependents of earlier blocked steps, so wall, region, token placement and selection have no evidence on those profiles.
- gm-scene-prep, all profiles: run notes record no name-scene control, no save-scene-config control (settings write on change), no drag-actor-to-stage or drag-asset-to-stage gesture (tap-select then tap-stage stands in), and asset tiles drag only onto folders; the script cannot exercise those gestures.
- gm-scene-prep, android-tablet: steps 9, 10 target the hashed class button.svelte-vjjs47, which matches several buttons, so which row was tapped for Configure cannot be confirmed; ipad-portrait step 21 reports button.svelte-vjjs47 too. Step 18 native picker is emulated.
- gm-scene-prep, all profiles: no step reported keyboard.covered true except estimates (android steps 2, 3 false); android was captured in landscape only (1024x640), portrait not captured. Desktop file's run facts say blocked 5 for desktop-1920 but list 4 steps (13, 19, 22, 25).
- gm-session-table, all profiles: step 13 (clear-vision-view) skipped because step 12 was blocked; the blocked step 12 itself is a product finding (the See as list offers no player), not a harness issue, per controller ruling.
- gm-session-table, android-tablet: step 12 left the native picker open (it is still shown in 13-clear-vision-view.png) and the video offset jumps from 3648 to 7811 ms; ipad-portrait and ipad-landscape: the gap before step 13 in the video offsets (portrait 4663 to 9113 ms; landscape 5333 to 9794 ms) is the script wait.
- gm-session-table, desktop-1366: step 15 ping-stage cell (10,7) covered by button.create at about x 760, right of the 710 px stage; ipad-portrait (div.sc-dockview-panel-content), ipad-landscape (span.badge) and android-tablet (div.sc-dockview-panel-content): the same cell (10,7) lies beyond the visible stage. The script does not pan the map, so these are harness limits and ping feedback was not evaluated on 1366, iPad or android.
- gm-session-table, ipad-portrait, ipad-landscape: step 11 (drag-hero-a) skipped, touch-drag not available on WebKit; token dragging and pinging on iPad are not evaluated. layoutShift 0 on WebKit is not measured; keyboard.covered is an estimate (no keyboard png opened on any profile).
- gm-session-table, desktop-1366: the screenshots of steps 17 and 19 cannot show the typed text or sent state because the composer is scrolled out of view (see the composer finding); the feedback timing is still recorded. android-tablet step 11 timing (1206 ms) may include the CDP drag duration.
- gm-session-table, all profiles: run notes record move-with-keys (no arrow-key handler moves a token, step left out), 'the chat:panel panel was already open; the launcher was not used', and open-roll-details (no such control); these steps are not exercised. Only one screenshot is taken per step, so loading states cannot be seen (iPad file).
- gm-session-combat-audio, desktop-1920, desktop-1366, ipad-portrait, ipad-landscape, android-tablet: step 14 select-foe aims at cell (15,7), outside the visible canvas or covered (div.dv-void-container at 1920, button.svelte-1729roq at 1366, header.svelte-1729roq on iPad landscape); android step 12 select-hero-b cell (4,8) covered by footer.statusbar. The script does not pan the map (controller ruling: harness limit), so the foe was never added, steps 14-15 (android 12, 13, 15) are blocked or skipped and combat ran with one or two combatants; turn order across several combatants was not exercised.
- gm-session-combat-audio, desktop-1920, desktop-1366: steps 17 and 21 use the hashed class button.svelte-1729roq (brittle; use a testid or text); step 21 reuses the selector of step 20 and does not verify the label 'Really end?'.
- gm-session-combat-audio, all profiles: steps 26 and 28 (play-playlist, stop-playlist) were skipped as dependents of the blocked step 25; step 27 change-volume was blocked on desktop-1366, ipad-landscape and android-tablet (worked on desktop-1920). The Audio panel not scrolling is a UI finding, not a harness issue.
- gm-session-combat-audio, all profiles: run note 'add-combatants: one select and one add step per token; a tap on the token selects it, then Add selected adds it'.
- gm-session-combat-audio, desktop-1920, desktop-1366: no keyboard estimate was used (keyboard null on all steps), so focus visibility on the combat controls was not assessed (a focus ring appears only in the pause-dialog input at 1920 step 29). No video was watched on any profile.
- gm-session-combat-audio, ipad-portrait, ipad-landscape: WebKit cannot scroll in this tool; layoutShift 0 on WebKit is not measured; the step-to-state offset for the paused-bar screenshot may be one off (the shot named step 30 shows the dialog and the next shows the paused chip), so paused-state evidence is 'step 30/31'; portrait floorMs is 42.4 against 9.7 in landscape.
