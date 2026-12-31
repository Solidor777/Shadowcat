# panels

## Purpose

The panel manager (`@shadowcat/module-panels`): hosts the dockable panel
surface, renders minimized-panel chips, and provides the `shadowcat.panel`
contract that every panel module (chat, assets, actors, settings, ...)
contributes into. Internally: a pure layout tree with a `LayoutOp` reducer, an
`EngineAdapter` seam (production `DockviewEngine`, test `FakeEngine`), and a
`PanelsController` that owns persisted per-world layout state.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `panels:host` | `shadowcat.surface:panel-host` | `PanelHost` | props: a per-world-session `DockviewEngine` instance |
| `panels:chips` | `shadowcat.surface:panel-dock` | `DockChipsContribution` | — |

## Components

- `PanelHost.svelte` — the docking surface; builds its `PanelsController`
  lazily at mount (register runs in the framework-neutral `ModuleContext`,
  which has no AppContext) and binds it into the shell's shared `PanelsBridge`.
- `DockChipsContribution.svelte` / `DockChips.svelte` — minimized-chip strip,
  reading the same bridge reactively.
- `CompactSwitcher.svelte` — narrow-viewport panel switcher.
- `PanelMenu.svelte` — per-panel menu (float, minimize, pop out).

## Default right dock

In the default layout, when the right zone has a group of panels with no named `group` (chat, actors, combat) beside other groups, that main group takes two thirds of the zone's height (`MAIN_GROUP_SHARE`) and the other groups share the remaining third equally. The portrait shape and every saved layout are unchanged.

## Stacking

A modal dialog always sits above every floating window, however many are open.
Floating windows stack in order of opening, each one a step above the last
(the docking library starts at 999 and adds 2 per window). The shared
`--z-popover` layer, 50000, is above that whole range, and it is where the
confirm, prompt, merge-conflict, portal-chooser and asset-pick dialogs, context
menus and notifications draw. Only a drag in progress draws higher, at 99999. A
dialog or overlay a module adds belongs on `var(--z-popover)`; a fixed number
near 1000 would hide behind floating windows once a few are open.

## Tabs and panel headings

A group's tab labels collapse to their `PanelMeta.icon` when they no longer fit the tab strip; when the
icons still do not fit, the docking library's own tab overflow list shows the rest. While the tabs show
icons only, the group element carries `data-sc-tabs-icons="true"`, a hook a module's CSS can select on.
A tab's label stays in the page as its accessible name.

A panel's heading (an `h2` with class `panel-title`) repeats the tab's name, so inside a panel it is
hidden unless the group carries `data-sc-tabs-icons="true"`. Use `h2` for a panel's heading.

## Escape

Escape in a text field saves it and leaves the field. It sends no chat message and creates nothing
from a half-filled form. The next press closes the window the field is in, as its close button does:
a dialog, a floating or popped-out panel, a sheet, or the panel shown on a phone. A docked panel such
as chat stays open. A module's field needs nothing for this; an edit that losing focus does not save
adds the `escapeSave` action from `@shadowcat/ui-kit`, and a module's own dismissible surface
registers with `escapeCoordinator`.

## Contracts & seams

- **Requires** `shadowcat.surface:panel-host` + `shadowcat.surface:panel-dock`;
  depends on `core-ui ^0.1.0`.
- **Provides** `shadowcat.panel` (multi) — the contract panels contribute into,
  with `PanelMeta` (icon, labelKey, gmOnly, group, defaultPlacement, badge, title). `icon` is a name
  from the ui-kit icon set or any text (such as an emoji); a name is resolved first, and
  any other string is drawn as plain text, never as markup.
- `PanelMeta.title` is an optional live `PanelTitle` (`get(): string | null` plus
  `subscribe(cb)`, the same shape as `badge`). While `get()` returns a string the tab, window
  heading, window label, minimized chip, phone switcher and launcher row show it instead of the translated `labelKey`; `null` falls back to `labelKey`. Sheets use
  it to show the document's name. `@shadowcat/ui-kit` exports the resolver every surface shares:
  `panelName(meta, t)` and `createPanelNames(getMeta, t)`, the reactive reader a module without a
  dependency on the panel manager (the launcher) uses.
- `DefaultPlacement` `{ kind: "floating"; size?: PanelSize }`: a floating panel opens at `size`
  (`PanelSize` is `{ w, h }` in CSS pixels), clamped to the panel area minus a 16px margin on
  every side; without `size` it opens at a built-in default. The cascade offset still applies.
- `DefaultPlacement` `{ kind: "docked"; zone; group?; order?; startClosed? }`: a docked panel opens in
  `zone` (`"right"`, `"bottom"` or `"left"`). Panels that name the same `group` in a zone share one tab
  strip; a panel with no `group` joins the zone's `"main"` group. Different groups in a zone stack from
  top to bottom, ordered by the lowest `order` among each group's panels (default 0, ties keep
  registration order). `startClosed: true` registers the panel and lists it in the launcher but leaves it
  out of the default layout; opening it (`PanelsApi.open`) places it at this placement. In a portrait
  viewport every docked panel is redirected to the bottom zone and keeps its `group`, `order` and
  `startClosed`.
- `PanelsApi.onResized(listener)` calls `listener(panelId, size)` after a floating window is
  resized (a pure move that keeps the size does not call it), and returns a function that removes the listener. Sheets use it to remember each
  sheet kind's last size.
- `PanelsApi.layouts` is the account's named layouts (`list()`, `save(name)`, `load(name)`,
  `remove(name)`, `subscribe(cb)`). `save` stores the current arrangement under a name of 1 to 40
  characters (`MAX_LAYOUT_NAME_CHARS`) and replaces an existing layout of that name; it is refused
  once the account keeps 20 names (`MAX_NAMED_LAYOUTS`). `load` replaces the live arrangement,
  leaves out panels that are not registered now, and persists the result as the world's last
  layout. `list()` is sorted and reactive inside a rune context. The saved layouts are stored per
  account under `UiState.global.panelLayouts`, and the launcher lists them in its Layouts group.
  `AppContext.uiState.getNamedLayouts/setNamedLayouts` is the storage seam.
- `ctx.panels` (`PanelsApi` + chips view) is the imperative seam other modules
  use; `ctx.uiState.get/setPanelLayout` persists the layout blob per world.
- The stage well has special veto rules (`STAGE_ID` in `engine/policy`).

## Pointers

- Source: `src/modules/panels/`
- API: [`@shadowcat/module-panels`](/api/ts/modules/_shadowcat_module-panels.html)
