# settings

## Purpose

The User Settings panel: a category layout (`SettingsLayout` from
`@shadowcat/ui-kit`) that fills the panel. A window 640 px wide or wider has a left
column: a pinned section search over a scrolling list of categories and, under the
open category, its sections. The right column has the pinned settings search and the
page head over the scrolling page. A narrower window has no side column: a pinned
button naming the open category and section opens a popover with the same search and
list. "All settings" is the default category. One search filters the category list
and sections; a second filters the settings of the open category (across everything
in "All settings"). Each category page has a title
and collapsible sections of label and control rows. A category's one-line explanation is the
tooltip of its button in the list (hover, or hold by touch); Agents shows its line under the
page title instead.
Installed-module enablement lives in the separate GM-only Modules panel.

The built-in categories, listed under the "Core" heading: General (language,
role, leave world, sign out), Appearance (theme and custom themes), Performance,
Account (profile, password), Shortcuts (keybindings), Invites (GM only), Agents (GM only),
Backups (GM, or server admin) and
Server (accounts, trash, world transfer, port forwarding; server admin only). A
category with no section for the viewer is not listed. Sections contributed
without a built-in `category` join one category per module under the "Modules"
heading.

## Export, import and reset

A row above the layout has **Export**, **Import**, **Reset all** and **Reset section** (shown only for a category that has something to reset). They cover the settings this panel shows, plus panel layouts, and nothing the panel does not show.

- **Export** downloads `shadowcat-user-settings.json`: the language, the theme and custom themes, the shortcut overrides, the performance preset, the current world's panel layout and the saved named layouts, and one value per module settings row or section that keeps its own values (`SettingsSectionMeta.transfer`, such as Ducking).
- **Import** asks for confirmation, replaces only what the file holds, and lists what was applied, what was kept unused (values of a module that is not installed or not enabled here, held under that module's `ui_state` slice as `unusedSettings`) and what was skipped. A file of the world scope or one that is not a settings file shows an error and changes nothing. The page reloads when the summary is closed.
- **Reset all** and **Reset section** ask for confirmation and apply live. Reset all returns the language to English, the theme to the default (custom themes stay), the shortcuts to their defaults, the performance preset to `auto` and the current layout to the default (saved named layouts stay), and sets every `registerSetting` row that has a `default` to it. A row with no `default` is left alone.

The transfer adapter is `createUserSettingsTransfer`, which implements `SettingsTransfer`.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `settings:panel` | `shadowcat.panel` | `Settings` | order 6, group `settings`, icon `settings`, labelKey `settings.userTab` ("User Settings"), launcher-closed |
| `settings:modules` | `shadowcat.panel` | `ModulesPanel` | order 8, group `settings`, icon `modules`, labelKey `settings.modulesTab`, **gmOnly**, launcher-closed |
| `settings:keybindings` | `shadowcat.settings-section` | `KeybindingsSection` | labelKey `settings.keybindings.title`, category `keys`; a row whose key another shortcut also holds shows an "Also used by" line naming it (information only, nothing is blocked) |
| `settings:world-transfer` | `shadowcat.settings-section` | `WorldTransfer` | labelKey `settings.worldTransfer.title`, `serverAdminOnly`, category `server` |
| `settings:port-forward` | `shadowcat.settings-section` | `PortForwardSection` | labelKey `settings.portForward.title`, `serverAdminOnly`, category `server` |
| `settings:tour` | `shadowcat.tour` | none | tour `settings.intro`, manual (replay only; anchors `settings.panel`, `settings.language`) |

## Components

- `Settings.svelte` — the panel shell: builds the built-in categories and hands them, with the contributed sections, to `SettingsLayout`.
- `SettingRow.svelte` — the row `registerSetting` renders (a toggle, select or text input) through the ui-kit `SettingsRow`. A `SettingField` may carry a `default`, the value Reset all and Reset section write through the field's own `set`.
- `ModulesPanel.svelte` — hosts `ModuleManager.svelte` in the GM-only Modules panel.
- `UserManager.svelte` — admin account management. Each row but your own has **Reset password**: it opens one password field in that row, labelled with the account's name, and **Save**. Deleting the account closes its open field. The server checks the password against its rule (a refusal shows the rule text and keeps what you typed), signs the account out everywhere, and the screen says "Password changed. {name} must sign in again."
- `WorldBackupSection.svelte`, `SettingsBackupSection.svelte`, `ServerBackupSection.svelte` — the three parts of the Backups category. See below.
- `InviteManager.svelte` — world invite codes and the world's members. Each member row has a role select and **Remove** (which asks "Remove {name} from this world?" first). The server closes a member's open connections to the world when they are removed or their role changes; saving the role they already have closes nothing. The server refuses to demote or remove the last GM; the message shows and the list shows the true role again. **Add member** (an account picker of non-members plus a role; nothing is picked until the admin picks, and one click adds one account) shows only to a server admin, because the server does not tell a GM which accounts exist. A GM who is not an admin adds people with an invite code.
- `AgentKeys.svelte` — the GM's keys for programs that work through a world's
  agent door. A key belongs to the person, not to one world: it works in every
  world where they are GM, and the list shows all of their keys. **Create** (after a name) shows the new key once, with **Copy**,
  and a line that adds this world to Claude Code from a terminal. The key cannot be
  shown again. Each key lists its name and last use, with **Revoke** (asks first;
  a program using the key is cut off). On a page open over https with the
  server's own certificate, the line uses http when the address is the server
  computer's own (`localhost`, with a port), because the key then never leaves
  the machine; at any other address the line stays https and the screen says
  that the program must trust the server's certificate first. The roster in the top bar marks a member
  whose program is at work with a robot icon.
- `ModuleManager.svelte` — installed community modules: discovery list +
  per-world enable toggles (engine-compat gate surfaced here), plus a second
  "Run sandboxed validators" toggle for any enabled module that declares
  `validators` in its manifest (the per-world `validators_enabled` opt-in,
  persisted as `WorldModuleEntry`). A module whose declared validator fails to
  compile shows its load error inline beside the toggle
  (`InstalledModuleInfo.validator_load_error`, from the server's registry
  scan). See [Creating a validator](/guides/creating-a-validator).
- `PerformanceEditor.svelte` — the built-in per-device render-budget section
  (see below).

## Performance

`PerformanceEditor.svelte` is a built-in section of the Settings panel (not a
contribution — the theme editor is the precedent), the one section of the
Performance category. It drives `AppContext.performance` (a
`PerformanceController`, per-device only, persisted in `localStorage` — never
the server `ui_state`). Its controls: a preset radio (`auto` / `mobile` /
`balanced` / `quality`, with a `custom` badge once any field diverges), a
frame-rate-cap select, a render-scale range (0.5–1), a lighting-quality
select, boolean toggles for antialiasing, token effects, visual effects, 3D
dice, spatial audio, idle redraw-skipping and reduced motion, a "Show frame
stats" toggle (surfaced by the statusbar's `PerfStats`), and a "Reset to auto"
button. See the [Performance guide](/guides/performance) for what each knob
costs.

## Backups

The Backups category has up to three parts, each with one line saying what its
backups hold and what they leave alone. "Back up" shows a progress notice until
the server answers; the name is optional.

- **World** (GM): a choice of what to back up, the whole world or the documents
  of one type, each type with its count (the types are read from the server when
  the panel is built and again when focus moves to the choice). **Restore** opens
  the backup browser on world backups, or on type backups when a type is chosen.
- **Settings** (GM): the world's settings, and for a server admin the server's
  port forwarding. **Restore** opens the backup browser on settings backups.
- **Server** (server admin): the documents of every world. The list under the
  button shows each server backup's name, time, number of worlds and size.
  **Restore** asks first: the documents of each named world go back to that time,
  each world's present state is saved first, worlds deleted since do not come
  back, and accounts, members, settings, agent keys and files stay. A world the
  server refuses is then listed with its reason. **Delete** asks first.

## World transfer

`WorldTransfer.svelte` is a server-admin-only section titled **World transfer**. **Export** downloads `world-<id>.tar` for the open world through a temporary link and releases the link's object URL after a minute. **Import** takes a world file; while one runs the file field is disabled, and on success the section says "World imported." and, when they are not zero, how many member and fog rows were skipped because the username has no account here. A failure (a file that is too large, not a world archive, a world that already exists, a signed-out session) shows the server's text and leaves the page open; the same file can be chosen again. A note beside Export says the file holds everything in the world, hidden notes and secrets included. See [Moving a world](/guides/hosting#moving-a-world).

## Port forwarding

`PortForwardSection.svelte` is a server-admin-only section titled **Port
forwarding**. Its toggle asks the server to open the game port on the home
router; the toggle is disabled, with a note, when the server configuration
fixes the setting (`port_forward`). The section shows the current state, the
protocol that worked, the external address and the lease, and has a Refresh
button. When a mapping fails, a line under the state gives the reason in plain words (no router address found, no answer, refused, and so on); a reason the client has no text for shows the server's own sentence, and the loopback and non-public states show no extra line because the state line already says it. A standing note beside the toggle warns that turning it on opens the
server's port to the whole internet. See [Automatic port forwarding](/guides/hosting#automatic-port-forwarding).

## Contracts & seams

- **Requires** `shadowcat.panel` (from panels); depends on `core-ui ^0.1.0`.
- **Provides** `shadowcat.settings-section`; `SettingsSectionMeta.serverAdminOnly`
  hides a section and its heading from everyone but a server admin (advisory:
  the section's own routes are admin-gated server-side).
- `SettingsSectionMeta.category` (optional) names the page a section joins: a
  built-in id (`general`, `appearance`, `performance`, `account`, `keys`,
  `invites`, `agents`, `backups`, `server`); any other value or none puts it in a category named after
  its module (the manifest `name`, or the module id when the manifest has none). `SettingsSectionMeta.scope` (optional, `"user"` by default) picks
  the settings window: User Settings shows only `"user"` sections.
  `SettingsSectionMeta.description` (optional) is an i18n key of a one-line
  description shown under the section heading. `registerSetting` takes the same
  three optional fields. A row drawn with `SettingsRow` inside the layout hides
  while the settings search matches none of its label, description and tooltip. A
  section whose heading or description matches the search stays visible with all
  of its content, so a section made of one component (no `SettingsRow`) is found
  by its heading; any other section is hidden once all its rows are hidden.
- Talks to the account, invite, module and backup HTTP routes; module enablement
  drives the server's per-world enabled-module set.

## Pointers

- Source: `src/modules/settings/`
- API: [`@shadowcat/module-settings`](/api/ts/modules/_shadowcat_module-settings.html)
