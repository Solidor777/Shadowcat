# Observations: rest-settings-keys on desktop-ipad

All evidence paths are relative to docs/ux-audit/. Only the gm role exists for this flow. Skills ux-foundation, web-ux-design and ui-design-craft were invoked. Screenshots viewed: desktop steps 01, 07, 08, 09, 11, 12, 13; iPad steps 02 (keyboard), 07, 09, 11, 13. Other steps were judged from run.json only.

## Run facts
- desktop-1920: Chromium, real (not emulated), role gm, outcome complete, floorMs 5.75. 14 steps: 11 ok, 3 blocked (08 save-profile, 12 toggle-a-setting, 13 rebind-action), 1 skipped (14 reset-keybinding, depends on blocked 13). Slowest feedback: 05 enter-world 594 ms, 01 open-app 507 ms, 09 change-theme 230 ms. Every other step is 157 ms or under. layoutShift 0.033 at step 01, 0.0003 at step 05, 0 elsewhere. Blocked notes: "offscreen: button.svelte-snej7z is outside the visible area" (08), "offscreen: select is outside the visible area" (12), "offscreen: button.svelte-8dbhub is outside the visible area" (13).
- ipad-landscape (viewport about 1194x834 per screenshot): WebKit, EMULATED (not a real device), role gm, outcome complete, floorMs 7.62. 13 steps (no rebind step): 10 ok, 3 blocked (08 save-profile, 12 toggle-a-setting, 13 reset-keybinding). Slowest: 05 enter-world 690 ms, 09 change-theme 474 ms; others 322 ms or under. layoutShift 0 (WebKit does not report it, so unmeasured). Keyboard estimate: steps 02 and 03 covered=false (field bottom 259.9 / 335.9 vs keyboard top 483.7). Same three offscreen notes.
- Measured by the controller, used here as given: docked panels do not scroll (overflow hidden, no scroll container).

## Strengths
- S1. Every step's feedback is well under 1 s on both profiles. In-flow steps (launcher, open panels) are 44 to 157 ms on desktop and 122 to 226 ms on iPad, so no progress indicator is needed. Evidence: media/before/rest-settings-keys/desktop-1920/gm/run.json (steps 06, 07, 10, 11); media/before/rest-settings-keys/ipad-landscape/gm/run.json (steps 06, 07, 10, 11).
- S2. Theme change applies live and is visible at once: panels, chat and top bar flip from dark to light on selection, with zero layout shift on desktop. Evidence: media/before/rest-settings-keys/desktop-1920/gm/09-change-theme.png (step 09); run.json step 09 feedbackMs 230, layoutShift 0.
- S3. The Settings panel opens with a clear order: heading, role, language, theme, an accent-coloured primary action ("New custom theme"), then a grouped Performance fieldset with a legend. Evidence: media/before/rest-settings-keys/desktop-1920/gm/07-open-settings.png (step 07).
- S4. Game settings rows show each control with an "Engine default" caption, so the user can see where a value comes from. Evidence: media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png (step 11).
- S5. The iPad login field shows a clear blue focus ring, and the keyboard estimate does not cover the username or password field. Evidence: media/before/rest-settings-keys/ipad-landscape/gm/02-type-username-keyboard.png (step 02); run.json keyboard.covered false (steps 02, 03). This is an estimate, not a real keyboard.
- S6. Top bar, tool strip and panel tabs are identical on both profiles and keep their place when the theme changes. Evidence: media/before/rest-settings-keys/desktop-1920/gm/07-open-settings.png, media/before/rest-settings-keys/ipad-landscape/gm/07-open-settings.png (step 07).

## Problems

### O1. Settings and Game settings content is clipped with no scroll, so the Save profile, game-setting and keybinding controls are unreachable
- Profiles: desktop-1920, ipad-landscape
- Severity: Blocker (keybindings and the rest of both panels cannot be reached; the walk could not rebind or reset a key)
- Dimension: flow
- Observed: The Settings panel cuts off mid-row at the panel bottom ("Antialiasing" is half visible at the 1048 px edge on desktop). After Game settings opens, Settings shrinks to a sliver that ends at the "Performance" legend, and Game settings is cut at the next "Engine default". No scrollbar or scroll hint is visible. Keybindings and Save profile never appear. The three blocked steps point at controls outside the visible area.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/07-open-settings.png (step 07); media/before/rest-settings-keys/desktop-1920/gm/08-save-profile.png (step 08, blocked); media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png (step 11); media/before/rest-settings-keys/desktop-1920/gm/12-toggle-a-setting.png (step 12, blocked); media/before/rest-settings-keys/desktop-1920/gm/13-rebind-action.png (step 13, blocked); media/before/rest-settings-keys/ipad-landscape/gm/07-open-settings.png (step 07); media/before/rest-settings-keys/ipad-landscape/gm/11-open-game-settings.png (step 11); media/before/rest-settings-keys/ipad-landscape/gm/12-toggle-a-setting.png (step 12, blocked); media/before/rest-settings-keys/ipad-landscape/gm/13-reset-keybinding.png (step 13, blocked).
- Timing: none. Blocked steps have feedbackMs null.
- Cause (inferred from source): the controller measured that docked panel content is not a scroll container and the dock group is overflow hidden. Not confirmed in the panel source by me. On iPad, WebKit cannot scroll in this tool, but the same clipping shows in the screenshot with no scroll affordance, so this is a UI problem, not a tool limit.
- Fix size: Big. It touches the dock/panel host so panel content scrolls, which is a structural change to panel layout. The rule matched: "changing panel layout". A small mitigation (per-panel overflow:auto on the Settings root) is possible but outside the screen-only rule if done in the dock host.
- Suggested change: make each panel body its own vertical scroll container (overflow-y auto, min-height 0) and give the Settings panel a sticky or visible section index so Keybindings is findable.

### O2. Opening Game settings docks it under Settings and squeezes Settings to about 40 px of content
- Profiles: desktop-1920, ipad-landscape
- Severity: Major
- Dimension: flow
- Observed: Step 11 adds Game settings as a third stacked panel in the right column. Chat keeps its large empty area (about 190 px of blank above the Settings tab on desktop), while Settings loses its content and Game settings gets a short strip. The user cannot see both settings panels or all of either. The Settings panel jumped from y 545 (step 07) to y 377 (step 11) on desktop, a shift of the dock layout that was not announced.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png (step 11) compared with media/before/rest-settings-keys/desktop-1920/gm/07-open-settings.png (step 07); media/before/rest-settings-keys/ipad-landscape/gm/11-open-game-settings.png (step 11) compared with media/before/rest-settings-keys/ipad-landscape/gm/07-open-settings.png (step 07).
- Fix size: Big (default panel arrangement, moving panels).
- Suggested change: open settings-type panels as tabs in the same dock group, or give a new panel the whole column height, rather than splitting the column equally.

### O3. Game settings body has no inner padding; text sits flush against the panel's left edge and differs from Settings
- Profiles: desktop-1920, ipad-landscape
- Severity: Minor
- Dimension: rendered
- Observed: In Game settings the heading and labels start at x=988, the panel edge, while the Settings panel text starts at x=1003 (15 px inset). On iPad the same: 624 vs 640. This is inconsistent across two sibling panels.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png (step 11); media/before/rest-settings-keys/ipad-landscape/gm/11-open-game-settings.png (step 11).
- Cause (inferred from source): a search of GameSettingsPanel.svelte for "padding" found no padding rule in its style block (the only matches are the scene.padding label). Settings.svelte line 164 has padding: var(--space-4). Not confirmed for the whole stylesheet.
- Fix size: small (spacing with an existing theme token, inside one component). Rule: spacing.
- Suggested change: use the same padding token as Settings on the Game settings root.

### O4. Game settings rows read as unlabeled: the "Engine default" caption sits on its own line, detached from the control it describes
- Profiles: desktop-1920, ipad-landscape
- Severity: Minor
- Dimension: rendered
- Observed: Each setting takes two equal-weight lines, a label+select line and an "Engine default" line, at the same type size and colour as the label, with no spacing difference between pairs. It is hard to see which "Engine default" belongs to which setting, and the provenance looks like another setting. A reset button (reset-to-system in source) is not visible in any screenshot.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png (step 11); media/before/rest-settings-keys/ipad-landscape/gm/11-open-game-settings.png (step 11).
- Fix size: small (text size, colour with theme tokens, spacing inside one component). Rule: hierarchy and spacing.
- Suggested change: make the provenance caption smaller and muted, indent it under the control, and add more space between setting groups than within them.

### O5. In the light theme, icons and tab titles in the panel headers and top bar are very faint
- Profiles: desktop-1920, ipad-landscape
- Severity: Minor
- Dimension: rendered
- Observed: After switching to Slate (light), the top-bar wrench icon, and the Chat, Settings and Game settings tab icons and titles, render in a pale lavender/grey on a near-white bar. They look disabled. The wrench is almost invisible. Unmeasured by pixel sampling, judged by eye; likely below 3:1.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/09-change-theme.png (step 09); media/before/rest-settings-keys/ipad-landscape/gm/09-change-theme.png (step 09); media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png (step 11).
- Fix size: small (colour/contrast with existing theme tokens). Rule: contrast.
- Suggested change: use the primary or secondary text token for tab titles and icons in light mode and verify 4.5:1 for text, 3:1 for icons.

### O6. The Theme select list opens over, and hides, the Role and Language rows
- Profiles: desktop-1920
- Severity: Polish
- Dimension: rendered
- Observed: The native option list opens upward over the Role line ("Role: gr" is cut) and Language label. The list looks like an OS widget, with a small font that differs from the rest of the panel. This is the browser's native picker in a screenshot, so it may differ elsewhere.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/09-change-theme.png (step 09).
- Fix size: small (visual, no flow change). Rule: native control styling.
- Suggested change: none required; optionally style selects to the theme.

### O7. The Settings controls are small for touch, and the Performance radios render at very different sizes
- Profiles: ipad-landscape
- Severity: Minor
- Dimension: tablet
- Observed: The Language and Theme selects, and the "New custom theme" button, are about 24 px tall (Language select) and 40 px (button). Language select around 25 px in height. The Performance radios appear as large 44 px circles with their labels not visible, where desktop shows small radios with labels beside them. The iPad layout looks inconsistent with desktop and the labels fall below the clipped edge. This is emulated WebKit, so real device sizing could differ.
- Evidence: media/before/rest-settings-keys/ipad-landscape/gm/07-open-settings.png (step 07); media/before/rest-settings-keys/ipad-landscape/gm/11-open-game-settings.png (step 11, select height about 24 px); compare media/before/rest-settings-keys/desktop-1920/gm/07-open-settings.png.
- Fix size: small (touch target size). Rule: touch target size.
- Suggested change: set a 44 px minimum height on selects, radios and their labels for coarse pointers.

### O8. The 3D map behind the panels is blank or black on iPad while the panel opens, and does not follow the theme change the same way as desktop
- Profiles: ipad-landscape
- Severity: Minor
- Dimension: responsiveness
- Observed: At step 07 on iPad the whole stage is solid black with no grid or tokens (desktop step 07 shows a dark grid). By step 09 and later the iPad stage is dark navy with a grid and no tokens, while desktop after step 09 shows a tan grid with two blue tokens. So between profiles the scene is in different states at the same step, with no loading indicator on the stage.
- Evidence: media/before/rest-settings-keys/ipad-landscape/gm/07-open-settings.png (step 07); media/before/rest-settings-keys/ipad-landscape/gm/09-change-theme.png (step 09); media/before/rest-settings-keys/desktop-1920/gm/09-change-theme.png (step 09).
- Timing: iPad step 09 feedbackMs 474 vs desktop 230 (floorMs 7.6 and 5.8).
- Fix size: small if it is a missing loading state on the stage (a missing loading state). Unclear from the screenshots whether the iPad stage is slow or failed to render (WebGL in emulated WebKit may be the cause); labelled unverified.
- Suggested change: show a loading placeholder on the stage until the first frame is drawn.

### O9. No visible keybinding section or any confirmation or undo for settings changes within the viewed area
- Profiles: desktop-1920, ipad-landscape
- Severity: Major (inferred from reach: the user cannot discover keybindings; see O1)
- Dimension: flow
- Observed: Across all screenshots no Keybindings heading, Rebind or Reset control, and no "Saved" toast or note appears after the theme change. The theme change is applied instantly with no sign it is saved and no undo. Discoverability of keybindings depends on scrolling that does not exist.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/07-open-settings.png (step 07); media/before/rest-settings-keys/desktop-1920/gm/09-change-theme.png (step 09); media/before/rest-settings-keys/desktop-1920/gm/13-rebind-action.png (step 13, blocked).
- Cause (inferred from source): src/modules/settings/src/KeybindingsSection.svelte exists with rebind and clear buttons (lines 113 to 124), but it sits below the clipped area.
- Fix size: Big if a settings index or tabs are added; small if only a saved indicator is added. Counted as Big, since the discoverability fix adds navigation.
- Suggested change: add a section navigation (Profile, Appearance, Performance, Keybindings) at the top of Settings.

### O10. Settings and Game settings are two separate panels with near-identical titles and a wrench versus gear icon
- Profiles: desktop-1920, ipad-landscape
- Severity: Polish
- Dimension: flow
- Observed: Two panels titled "Settings" and "Game settings" are launched separately (steps 07 and 11), each with its own heading repeating the tab title ("Settings" under the "Settings" tab). The repeat wastes about 60 px of the tight panel height.
- Evidence: media/before/rest-settings-keys/desktop-1920/gm/11-open-game-settings.png (step 11); media/before/rest-settings-keys/ipad-landscape/gm/11-open-game-settings.png (step 11).
- Fix size: small (labels and text). Rule: labels. Merging is Big and not proposed here.
- Suggested change: drop the duplicated in-panel heading or rename to "My settings" and "World settings" to say user vs game.

## Functional bugs
None found. The blocked steps are a clipping UI problem (O1), not a crash or wrong result.

## Harness issues
- Step 08 save-profile (both profiles), step 12 toggle-a-setting (both profiles), step 13 rebind-action (desktop) and step 13 reset-keybinding (iPad): marked blocked because the target is outside the visible area. The screenshots show a UI cause (O1), so these are problems, not harness faults. No scroll was tried (scrolled false), which is consistent with the panel not scrolling.
- Step 14 reset-keybinding (desktop): skipped because step 13 was blocked. Not a UI problem by itself.
- iPad has no rebind step; the iPad script goes straight from toggle-a-setting to reset-keybinding, so the two profiles do not compare step for step. The reset step has no precondition that a binding was changed.
- Step 09 change-theme: "native picker emulated" on both profiles. The script sets the select value, so the touch select flow on iPad was not exercised.
- Only one role (gm) exists, so the user-versus-game settings permission differences were not walked.

## Decisions
- Classified the missing-keybindings steps under O1 and O9 rather than only as harness issues, since the screenshot shows clipping.
- Counted O9 as Major by inference, since its observation rests on absence in the view.
- Did not pixel-measure contrast in O5; judged by eye, labelled as such.
- Treated enter-world 594/690 ms as acceptable (under 1 s, no shot of a wait state) and did not raise a problem.
- Did not view video; no video citations used.
