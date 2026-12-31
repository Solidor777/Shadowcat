# Creating a module

This tutorial builds a complete external Shadowcat module — an initiative-tracker
panel — from scaffold to a world where it runs. Every code sample on this page is
imported directly from `examples/module-initiative-tracker/` in the Shadowcat
repository, which CI builds and tests on every push: the code you read here is the
code that runs.

## What a module is

A Shadowcat module is a **client-only contribution package**: a JavaScript library
the browser loads into the running client, which registers UI and behavior through
contribution contracts. The server never runs this client code — it only stores,
serves, and gates it. The one third-party code the server can run is a module's
optional sandboxed validators, described below.

Two consequences to internalize before you start:

- **Modules are admin-trusted.** There is no sandbox. An installed module is
  client code at the same trust tier as the Shadowcat binary itself. Install
  modules you trust; ship modules worthy of that trust.
- **A module's client code is still fully trusted — this has not changed.** A module MAY
  additionally declare sandboxed, opt-in, SERVER-SIDE validators (a completely separate
  mechanism, `wasm32-unknown-unknown` code judging only the `system` band of one document
  type) — see [Creating a validator](creating-a-validator).
- **The server stays authoritative.** Your module *requests* changes (optimistic
  intents); the server validates, applies, and broadcasts. Nothing your module
  draws or writes locally bypasses server permissions.

## Scaffold

Copy `examples/module-initiative-tracker/` from the Shadowcat repository as your
starting layout:

| File | Role |
|---|---|
| `module.json` | The manifest: identity, engine-compat gate, contract declarations |
| `package.json` | npm package: deps on `@shadowcat/*`, build/test/typecheck scripts |
| `vite.config.ts` | Library build — one ES entry, engine packages external |
| `tsconfig.json` | Extends the repo base config; includes `.svelte` sources |
| `svelte.config.js` | `vitePreprocess()` — standard Svelte 5 preprocessing |
| `vitest.config.ts` / `vitest.setup.ts` | Unit tests in jsdom |
| `src/index.ts` | Module entry: manifest + `register(ctx)` |
| `src/InitiativePanel.svelte` | The contributed panel component |

## The manifest

One `module.json` sits at your module's install-folder root. The server serves it
byte-for-byte at `GET /api/modules`; the client validates it with its own Zod
schema.

<<< @/../../examples/module-initiative-tracker/module.json

Field by field:

- **`id`** — your module's declared identity. The client cross-checks it against
  the loaded entry's manifest, but the **install-folder name is the real key**:
  the server keys each world's enabled-module set on the folder name it controls,
  never on your declared `id`. Keep folder name and `id` identical.
- **`version`** — semver of your module.
- **`engines.shadowcat`** — a semver range checked against the running server's
  version at **enable time** (a GM toggles the module on) *and* **load time** (a
  client imports it). A community module without this field can never be enabled.
- **`dependencies`** — other module ids this module needs, with semver ranges.
- **`conflicts`** *(optional)* — install-folder names of modules that must not be
  enabled in the same world as yours. The server rejects an enable set holding a
  declared pair, naming both modules, and the module manager shows the same problem
  inline and disables Save before the request is sent. Declaring a conflict on
  one side is enough; the check covers either listing order.
- **`provides` / `requires`** — UI contract declarations. This module requires
  the panel-manager's `shadowcat.panel` contract and provides nothing of its own.
- **`requirements`** — declarative path-prefix → capability rules, unioned into
  the world's broadcast `capability_requirements` wherever the module is enabled.
  **Advisory to the client only**: the server never enforces third-party-declared
  requirements; real authority stays with the GM's world capability rules.
- **`entry`** *(optional, default `"index.js"`)* — overrides the built entry file
  name the server serves at `/modules/<folder-id>/<entry>`. Only declare it when
  your build emits something other than `index.js`.
- **`style`** *(optional)* — a single CSS file relative to your install folder
  (conventionally `"style.css"`). The server serves it from the module's static
  route and each client injects it as a `<link>` while your module is active,
  removing it again when the module is disabled or the world is left. Declare
  it whenever your build emits a stylesheet — an undeclared stylesheet is never
  loaded. See [Styling and theming](#styling-and-theming).

## The build

A module builds as an ES library with every engine package left **external** —
the host shell supplies exactly one runtime instance of each:

<<< @/../../examples/module-initiative-tracker/vite.config.ts

Output is `dist/index.js` (plus any chunks/assets your module splits), shipped
alongside your authored `module.json`.

::: warning The import map is a fixed set
`external` only tells Rollup not to bundle those specifiers — at runtime the
browser resolves them through the host's import map, which serves exactly these:

`svelte`, `svelte/internal/client`, `svelte/internal/disclose-version`,
`svelte/reactivity`, `@shadowcat/core`, `@shadowcat/ui-kit`,
`@shadowcat/formula`, `@shadowcat/types`.

Two failure modes to know:

1. **Unserved `svelte/*` subpath.** The `/^svelte\//` external keeps every svelte
   subpath out of your bundle, but if you import one the host does not serve —
   `svelte/store`, `svelte/transition`, `svelte/motion` — your module hard-fails
   at load with a runtime `SyntaxError`, not a build error. Adding a subpath to
   the runtime set is a host change; open an issue against Shadowcat.
2. **Package roots only.** The import map has exact-match entries for package
   roots. `@shadowcat/core/anything` is an unresolvable bare specifier and fails
   to load.
:::

## Registering a contribution

Your entry default-exports a `Module`: a manifest (mirroring `module.json`) plus
`register(ctx)`, called once at load. Registration means *contributing* a
component to a contract the host renders:

<<< @/../../examples/module-initiative-tracker/src/index.ts#manifest

<<< @/../../examples/module-initiative-tracker/src/index.ts#register

The `panel` metadata drives the panel-manager host: `icon` and `labelKey` render
the tab. `icon` is either a name from the ui-kit icon set (such as `"audio"`) or any
text, such as an emoji; a name is resolved first, and any other string is drawn as
plain text, never as markup. `gmOnly: true` hides the panel from non-GM users (a UI filter — the
server still enforces real permissions on everything the panel does), and an
absent `defaultPlacement` means the panel starts launcher-only (closed). The optional
`group` (`"play"`, `"content"` or `"settings"`) lists the panel under that heading in the
launcher; a panel with no group, or an unknown one, is listed after the groups.

`labelKey` is resolved against the host's i18n catalog. Register your module's own
messages via `ctx.i18n.addMessages(locale, messages)` before contributing the panel
(see `register` above, which registers `example-initiative-tracker.panelLabel`
before contributing it) — a later call for the same `(locale, key)` overwrites an
earlier one, including a built-in key, so prefix your keys with your module's id
by convention to avoid colliding with another module's or the host's own keys (this
is a convention, not an enforced uniqueness constraint). A key with no registered
message renders as its literal string.

`ctx.i18n.addMessages` refuses a `locale` that `Intl.getCanonicalLocales` cannot parse (for
example `en_@@`; use a BCP 47 tag such as `fr` or `pt-BR`): it adds nothing, returns normally
and logs one warning naming the code and your module id. A new, valid locale appears in the
Settings language list as soon as it is registered.

## Contributing a scene tool

The panel is not the only surface a module can extend. `SCENE_TOOL_CONTRACT`
(`shadowcat.scene-tool`) is the multi-cardinality contract the scene-tools
rail renders contributed canvas tools from — any number of modules may each
add one. A contribution carries `SceneToolMeta` only: an `id`, an `icon`, a
`labelKey` (resolved against the host catalog like a panel's), and
`onSceneClick(x, y)`, called with the scene point of each click while the
tool is active:

<<< @/../../examples/module-initiative-tracker/src/index.ts#scene-tool

The rail activates a contributed tool through `ToolController`'s parallel
`activeContributedId` field (the built-in `active` union stays closed),
mutually exclusive with the built-in tools in both directions. A contributed
tool has no drag or preview behavior of its own — `SceneToolMeta` carries
exactly one click handler. A tool that needs configuration (an asset pick, a
scale) keeps it in module-scoped reactive state its own panel edits, and the
click handler reads through `getAppContext()` — note the registration above
needs only `ModuleContext` (the hook bus), so it can live in `register()`
itself; a tool whose click needs `AppContext`-only seams (`ctx.vfx.play`,
`ctx.viewedSceneId`) must instead register from inside a mounted component's
`$effect`, where `getAppContext()` is available (the `@shadowcat/module-vfx`
package's `FxToolPanel` is the worked example of that second shape).

## Contributing a guided tour

A module can ship a short guided tour of its own UI. A tour is plain data: you
contribute it under `TOUR_CONTRACT` (`shadowcat.tour`) and mark the elements it
points at with `data-tour` anchors. The [onboarding](/modules/onboarding) module
is the engine that offers, draws and records tours; your module never imports
it. If onboarding is not enabled in the world, your tour stays inert and costs
nothing.

A tour is a `TourMeta`:

```ts
import { TOUR_CONTRACT, type Module, type TourMeta } from "@shadowcat/core";

const tour: TourMeta = {
  id: "example-tours.intro",
  labelKey: "example-tours.tour.name",
  version: 1,
  audience: "any",
  scope: "global",
  trigger: "first-use",
  steps: [
    {
      target: "example-tours.panel",
      titleKey: "example-tours.tour.panel.title",
      bodyKey: "example-tours.tour.panel.body",
      placement: { spot: "middle-left" },
    },
    {
      target: "example-tours.roll-button",
      titleKey: "example-tours.tour.roll.title",
      bodyKey: "example-tours.tour.roll.body",
      placement: { spot: "bottom-middle" },
    },
  ],
};

export const exampleTours: Module = {
  manifest: {
    id: "example-tours",
    version: "0.1.0",
    dependencies: {},
    requires: [],
    provides: [],
  },
  register(ctx) {
    ctx.i18n.addMessages("en", {
      "example-tours.tour.name": "Example tour",
      "example-tours.tour.panel.title": "The example panel",
      "example-tours.tour.panel.body": "This panel holds everything the module does.",
      "example-tours.tour.roll.title": "Roll",
      "example-tours.tour.roll.body": "Press this to make a roll.",
    });
    ctx.contributions.contribute({
      id: "example-tours:tour",
      contract: TOUR_CONTRACT,
      component: null,
      tour,
    });
  },
};
```

The registry validates the tour when you contribute it, and `contribute` throws on
a malformed one (an unknown key, no steps, a bad enum value, an empty id or key).
Every field is required:

| Field | Meaning |
|---|---|
| `id` | Namespaced tour id. It is the key the user's done-state is stored under, so keep it stable. |
| `labelKey` | i18n key for the tour's name, shown in the "Replay tours" list. |
| `version` | Positive integer. Raise it to offer the tour again to users who finished an older version. |
| `audience` | `"gm"` and `"player"` match that world role exactly (a spectator matches neither). `"admin"` matches a server admin. `"any"` matches everyone. |
| `scope` | `"global"` records done-state once per account. `"world"` records it once per world, for a tour that differs between worlds. |
| `trigger` | `"first-use"` offers the tour automatically. `"manual"` runs it only from the replay list. |
| `panel` | Optional. The contribution id of the panel the tour belongs to (for example `"scene-browser:panel"`). **Replay tours** opens that panel before it starts the tour, so a tour of a panel that starts closed has its targets on screen. Leave it out for a tour of the stage or another surface that is always open. |
| `steps` | At least one step: `target`, `titleKey`, `bodyKey` and `placement` (see [Placing floating cards](#placing-floating-cards)). |

Choose `"manual"` for a tour of a panel that starts closed, and set `panel` to that panel's
contribution id. The tour needs its target on screen, and a closed panel has none, so an
automatic offer would have nothing to point at; Replay opens the panel first.

### Anchors

A step's `target` is an **anchor id**, never a CSS selector. The id is the value
of a `data-tour` attribute, so a tour cannot reach into another module's markup.
An id may use letters, digits and `.`, `_`, `:`, `-` only; any other character
fails validation. Namespace ids with your module id.

Put the attribute on an element your own component renders. Anchor ids are
matched by their first match in document order:

```svelte
<section class="example-panel" data-tour="example-tours.panel">
  <button type="button" data-tour="example-tours.roll-button">Roll</button>
</section>
```

A contribution rendered through a `<Surface>` host can also set
`tourAnchor: "example-tours.panel"` on the contribution itself. The surface then
wraps the component in a `display: contents` element carrying the attribute, and
the engine measures that wrapper's first element child. A panel or scene tool is
not rendered through `<Surface>`, so for those put `data-tour` on the component's
own root.

A step whose anchor is not mounted is **skipped**, not failed. That makes a tour
safe when a module is disabled or the user cannot see a control. A GM-only step
simply disappears for a player, because the element is never rendered for them.
A tour with no mountable step is never offered, and "Replay" tells the user that
the tour has nothing to show on the current screen.

### What the engine does with your tour

- It offers at most **one** automatic tour per session, in module registration
  order, as a toast with Start tour, Not now and Disable tours. Tours that were not
  offered wait for a later session or the replay list.
- A finished or skipped tour (Skip, Done or Escape) records its `version` as done
  and is not offered again until you raise the version. Not now records the offered tour as done too; Disable tours records every registered tour as done and stops all offers.
- A server operator can switch off all automatic offers with `onboarding_enabled`
  (see the [hosting guide](/guides/hosting)). Replay still works.

## Styling and theming

The host UI is themed by CSS custom properties ("tokens") on the document root.
Users pick among built-in themes and can author their own, so **your module must
not hardcode colors** — a hex literal that looks right today goes dark-on-dark
under a different theme.

- **Consume the semantic tokens.** Reference the host's semantic tokens with plain
  `var(--*)` in your component styles: `--surface-base` / `--surface-raised` /
  `--surface-overlay` (backgrounds), `--text-primary` / `--text-muted`,
  `--accent` / `--accent-hover` / `--accent-active` / `--on-accent`, `--border` (dividers and cards), `--border-field` (the edge of a
  text field, select or textarea; a custom theme without it takes its base theme's value),
  `--danger` / `--on-danger`, `--success`, `--warning`, plus the spacing
  (`--space-*`), radius (`--radius-*`), and font-size (`--font-size-*`) scales.
  Your components then follow every built-in and user theme for free — including
  inside popped-out panel windows, which the host re-themes automatically.
- **Use the shared type, motion and rhythm tokens.** Every built-in theme carries
  these scale tokens, and they are not editable colors:
  - `--font-size-label`: control labels, hints, chips and legends (14px, the smallest running text; badges and readouts may use the smaller `--font-size-caption`).
  - `--font-size-section`: section titles.
  - `--font-size-title`: panel and dialog titles.
  - `--font-size-icon`: glyph-only buttons.
  - `--font-size-figure`: roll results and top-level headings.
  - `--line-height-body`: body text.
  - `--line-height-tight`: headings and buttons.
  - `--font-weight-label`: buttons and legends.
  - `--font-weight-heading`: headings and title classes (700).
  - `--font-weight-bold`: bold running text such as a term or a total (700).
  - `--font-sans`: body text (Open Sans, bundled with the shell).
  - `--font-display`: the product name, toasts and the app's own chat notices (Lato, bundled with the shell; headings use it through `h1` to `h4`, `.panel-title` and `.section-title`).
  - `--font-mono`: code, ids and tabular figures.
  - `--space-0-5` (2px) and `--space-1-5` (6px): the fine spacing steps between `--space-1` and `--space-2`.
  - `--motion-in`: hover, focus and entrance.
  - `--motion-out`: the duration for an exit transition. The host has no runtime exit-transition entry point, so nothing in the host uses it; a module that animates its own exit may.
  - `--motion-press`: press feedback.
  - `--motion-panel`: tour spotlight and card moves.
  - `--motion-ease`: the easing curve for every motion.
  - `--gap-group`: between controls in one group.
  - `--gap-row`: between rows of a form or list.
  - `--gap-section`: between sections of a panel.
  - `--panel-padding`: the panel host's inner padding. The host pads every panel by `--panel-padding`, so a panel's root element sets no outer padding.
- **Buttons and motion.** A bare `<button>` is quiet (raised surface, thin border).
  Add `btn-primary` to the one main action of a view, `btn-danger` to a destructive
  action, and `btn-danger-filled` only to the confirm button of a destructive confirm.
  Add `btn-ghost` to a deliberately unboxed button (a menu item, a link-styled button,
  an icon over an image); it may keep its own text color. A ghost button's hover and press
  fill is `var(--ghost-hover-fill, var(--surface-overlay))`: a menu or toast painted with
  `--surface-overlay` sets `--ghost-hover-fill: var(--surface-base)` on its container so the
  hover stays visible, and never sets a button background itself. Show a toggle's state with
  `aria-pressed` or `aria-selected`. Never set a button's background, color or
  border-color in a scoped style: a scoped selector like `button.svelte-abc123` outranks
  a global class and hides the variant. `sc-enter` and `sc-enter-drop` give a gated
  entrance. The root element carries `data-reduced-motion` while reduced motion is on,
  and the host's shared motion layer (button transitions and the `sc-enter` entrances) is gated on it and on the OS setting.
- **Form controls and titles.** The host styles fields, selects, text areas, checkboxes,
  radios, sliders, file buttons, fieldsets and legends globally, so a bare control already
  matches the theme; a select draws its own chevron, and a fieldset draws no border. Put
  `panel-title` on a panel's heading and `section-title` on a section heading. Bare
  headings keep the browser's margins.
- **Declare your stylesheet.** Svelte scoped `<style>` blocks compile to a CSS
  file your build emits separately from `index.js`; the host only loads it when
  the manifest's `style` field names it (see [The manifest](#the-manifest)).
  Pin the emitted name in your `vite.config.ts` (`build.lib.cssFileName`) so the
  manifest value is stable.
- **Opt out only deliberately.** A contribution may set `styling: "isolated"`
  to render inside the theme-isolation class, which re-declares every token at
  its engine-default value for that subtree — your module then re-implements
  surface/text/accent itself and ignores the user's theme entirely. The default
  (`"host"`) is what modules should almost always choose.

## Row menus

A row that offers actions builds one list of `ContextMenuItem` entries (each may carry an `icon` name from the ui-kit `ICONS` set and a `danger` flag, and a `reason`: the translated line that explains a `disabled` entry. An entry with a reason stays focusable, shows the line as its title on hover and in a bubble on a tap or Enter, and does not close the menu). The same list opens from three gestures: right-click and long press through `createContextMenuTrigger` spread on the row, and a click on `RowMenuButton`, the "…" button placed in the row. Both report a `ContextMenuRequest` to one `onOpen` callback that stores it, and the row renders `ContextMenu` from that state.

## Placing floating cards

Every floating card is placed by one model: the tour step card, the "Take a tour?"
offer and its hint, notices, the "Invite players" card, and a card your module
adds. Only code and module authors set a placement; users do not drag cards.

A placement is anchored in one of two ways:

- **Screen anchor.** One of nine spots: `"top-left"`, `"top-middle"`, `"top-right"`,
  `"middle-left"`, `"centre"`, `"middle-right"`, `"bottom-left"`, `"bottom-middle"`,
  `"bottom-right"`. The card is kept fully on screen.
- **Element anchor.** The `data-tour` anchor id of an element (see Anchors above) and
  one of eight spots around it (the same names without `"centre"`).
  `"middle-left"` puts the card just left of the element, centred on it;
  `"top-left"` puts it above and left of the element's top-left corner. When the card
  does not fit on that side of the element it goes to the opposite side, then is kept on
  screen. When the element is not on screen the card uses its screen anchor. Automatic
  positioning avoids the screen's edges only; it does not avoid other controls or cards.
  With `inside: true` on the element anchor the card sits inside the element's box at that
  spot instead of outside it: `"bottom-right"` puts the card's corner the edge offset away from
  the element's bottom-right corner. The stack offset pushes later cards toward the element's
  centre, so a bottom spot's stack grows upward.

An optional `offset` has an `x` and a `y`, each a number of pixels, `"<n>px"` or
`"<n>em"` (one em is the page's root font size). On an axis where the spot sits at an
edge, the offset is the gap between the card's edge and the screen's or element's edge.
Screen anchor `"bottom-middle"` with `y: "1em"` leaves 1em between the card's bottom and
the screen's bottom; element anchor `"bottom-middle"` with `y: "1em"` leaves 1em between
the card's top and the element's bottom. On an axis where the spot is centred
(`"middle"`, or `"centre"`) the offset shifts the card right (`x`) or down (`y`) from the
centred position; a negative value shifts left or up. An omitted axis defaults to
`0.75em` at an edge and `0` when centred.

### In a tour step

A step's `target` is the element anchor. `placement` has `spot` (the spot around the
target), `screen` (the screen spot used with no `spot`, or when the target is not on
screen; default `"centre"`) and `offset`:

```ts
steps: [
  // Just left of the panel, centred on it, 1em away.
  { target: "example-tours.panel", titleKey: "t.a", bodyKey: "b.a", placement: { spot: "middle-left", offset: { x: "1em" } } },
  // Below the button; at the screen's bottom-middle if the button is not on screen.
  { target: "example-tours.roll-button", titleKey: "t.b", bodyKey: "b.b", placement: { spot: "bottom-middle", screen: "bottom-middle" } },
  // Ignores the target's position: centred on the screen.
  { target: "example-tours.panel", titleKey: "t.c", bodyKey: "b.c", placement: { screen: "centre" } },
],
```

A placement may give a second one for the phone layout (a viewport under 48rem) under `compact`. On the phone layout
the card uses it instead of the placement it sits in; elsewhere `compact` is ignored. Use it where the layout moves
the target: the tool rail is a column at the left on wide screens, so its step cards sit right of the target
(`spot: "middle-right"`), and a bottom bar on phones, so `compact` puts them above it:

```ts
{
  target: "example-tours.toolbar",
  titleKey: "t.d",
  bodyKey: "b.d",
  placement: { spot: "middle-right", compact: { spot: "top-middle" } },
},
```

`compact` takes the same fields as the placement (`screen`, `spot`, `offset`) and has no `compact` of its own.
It works on any card, not only tour steps: a notice or `use:placedCard` placement takes `compact` beside
`screen`, `element` and `offset`.

Replace a built-in tutorial by contributing a tour with the same purpose and the
placements you want; a manifest that fails validation throws when contributed.

### Notices

`ctx.notify(message, level, placement, action)` takes the placement as its third argument and an optional action as its fourth.
A call with no `level` is an `"info"` notice, which closes by itself after 5 seconds. Notices with equal
placements stack together as one list. With no placement a notice shows at the shell's default spot: inside the
stage's bottom-right corner, newest above the older ones (the element anchor `stage.canvas` with `inside: true`).
On the phone layout the default spot is the top left, below the top bar. The tour offer card and the tour hint share
this default stack.

`notify` returns a `NoticeHandle`. Its `dismiss()` closes the notice if it is still showing, so a module can take
back a notice that no longer applies:

```ts
const handle = ctx.notify("It is your turn.");
// Later, when the turn passes:
handle.dismiss();
```

A failure notice passes `"error"` as its level.

```ts
ctx.notify("Saved.", "info", { screen: "bottom-middle", offset: { y: "1em" } });
```

To place a card inside an element, give the element anchor `inside`:

```ts
ctx.notify("Pinned to the corner.", "info", {
  screen: "bottom-right",
  element: { id: "stage.canvas", spot: "bottom-right", inside: true },
});
```

An action adds one button to the notice: `{ label, run, key? }`, with `label` already translated. Pressing the
button runs `run` and closes the notice. A notice with an action stays until the user presses the button or its dismiss
button, so the user can answer at their own pace. A `key` names the kind of offer: a newer notice whose
action has the same key and placement replaces the older one, so only the latest offer of that kind can be
pressed, and a keyed notice also closes by itself after 15 seconds, long enough to read it and reach the
button. The button is touch-sized and
reachable with the keyboard. Pass `undefined` for the placement to use the default spot.

```ts
ctx.notify("Scene 2 is now active for everyone.", "info", undefined, {
  label: ctx.t("sceneBrowser.undo"),
  run: () => restorePreviousScene(),
});
```

### Your own card

Put `use:placedCard` from `@shadowcat/ui-kit` on a `position: fixed` element. The action
owns its `left` and `top` and keeps them current: on window resizes, on the card's own size changes and, for an
element anchor, whenever the element's box changes (it mounts after the card, scrolls, or its panel is docked
elsewhere). Cards with equal placements stack, the
first to appear nearest the anchor; with no placement the card joins the default stack
the notices and the tour cards use.

```svelte
<script lang="ts">
  import { placedCard } from "@shadowcat/ui-kit";
</script>

<section class="card" use:placedCard={{ placement: { screen: "top-right", offset: { x: "1em", y: "1em" } } }}>
  Hello
</section>
```

`placeCard` in `@shadowcat/core` is the pure function behind it: anchor, card size,
viewport size and the em size in, the card's top-left corner out.

## Scroll areas fade at the edges

A scroll area shows that more content lies beyond an edge by fading that edge. Put `use:scrollFade` from `@shadowcat/ui-kit` on every element your module styles with `overflow`, `overflow-x` or `overflow-y` set to `auto` or `scroll`:

```svelte
<script lang="ts">
  import { scrollFade } from "@shadowcat/ui-kit";
</script>

<ul class="rows" use:scrollFade>...</ul>
```

The action sets `data-fade-top`, `data-fade-bottom`, `data-fade-left` and `data-fade-right` to `"true"` on each edge that has more content (1 px tolerance) and masks exactly those edges over `var(--sc-scroll-fade-size, 1.5rem)`. It re-reads on scroll, on resizes and on content changes. An element that fits has no attributes and no mask. Because the fade is a mask on the scroller, a control that must stay fully visible while the content scrolls (a search box, a toolbar) sits outside the scroller, above or beside it.

`pnpm lint:scroll-fade` fails when a rule that makes an element scroll has no `use:scrollFade` on the element it styles, or when the selector has no class to find the element by. Native `<textarea>` and `<select>` controls are not scroll areas of this rule.

## Popovers and overflow bars

`Popover` is a small dialog attached to an anchor element: pass `anchor`, `open`, `onClose`, a translated `label` and the content snippet, with `placement` of `"below"` (default) or `"above"`. It closes on Escape, on a press outside it and when focus tabs out, and it keeps itself inside the viewport. `OverflowBar` lays out a row of actions (`id`, `icon`, `label`, `onclick`, and optional `pressed`, `disabled`, `reason`, `attrs`: extra attributes such as `data-testid` set on the item's button): it shows labels while they fit, then icons alone, then as many icons as fit beside a "More" button that opens the rest in a `Popover`. Set `reserve` when a neighbor in the same row may be wide, such as a long title: the bar then asks for the width of every icon, and the neighbor gives way first. `overflowLayout` is the pure width calculation behind it.

`Select` is the dropdown for a choice from a list: pass `options` (`{ value, label }` entries), the chosen `value`, `onchange`, a translated `label`, and optionally `disabled`, `id` and `testid`. A list of `SELECT_MENU_MAX_OPTIONS` (12) entries or fewer opens an app-styled listbox in a `Popover` (arrow keys, Home, End, type-ahead, Enter or Space to pick, Escape to close); a longer list renders the native `<select>`.

## Arrow-key groups

A toolbar, tab list or list of controls is one Tab stop, and the arrow keys move inside it.
Call `createArrowGroup({ getItems, orientation })` from `@shadowcat/ui-kit` and pass its
`attach(container)` the element that holds the items. Exactly one item has `tabindex="0"`, the
rest `-1`; arrow keys along `orientation` (`"horizontal"`, `"vertical"` or `"both"`) move focus
and the tab stop, Home and End jump to the ends, and items with `aria-disabled="true"` or
`disabled` are skipped. `wrap` defaults to `true`, `onMove` receives the new index, and
`setActive(index)` moves the tab stop without moving focus. `getItems` is read on every key,
so the list may change. Menus keep `createMenuKeyboard`.

## Empty blocks and live regions

`EmptyState` fills a panel that has nothing to show: pass an `icon` (an `ICONS` key), a translated `message`, and optionally an `actionLabel` with `onaction` for one button. It holds no text of its own. `LiveRegion` announces a change to screen readers: pass `message` and optionally `politeness` (`"polite"` or `"assertive"`). The region is in the page from mount with no text, and the text is written when `message` changes.

`SettingsRow` lays out one setting: pass `label`, an optional `description`, the control as the child snippet, and `controlId` (the control's id) so the label targets it. When `changed` is true and `onreset` is given, a reset arrow sits beside the control. `disabledReason` is an action for a control that is unavailable: `use:disabledReason={{ disabled, reason }}` sets `aria-disabled` instead of `disabled`, so a tap still arrives and shows `reason` in a short bubble for three seconds. `longPressLabel` is an action that shows an icon's name above it when a finger rests on it: `use:longPressLabel={{ label }}`. Mouse and pen never trigger it.

`SettingsLayout` draws a whole settings window: pass `title`, `groups` (`{ id, label }` headings) and `categories` (`{ id, label, description, group, sections }`, each section `{ id, label, description?, render }`). The layout fills its host panel and does not scroll as a whole. On a wide window (640 px and wider, `SETTINGS_NARROW_WIDTH`) a left column holds a pinned section search above its own scroller, which lists the categories and, under the open category, its sections; choosing a section scrolls the content to it. The right column holds the pinned settings search and the page head above a second scroller with the open category's sections. On a narrow window there is no side column: a pinned section button (the open category and section) opens a popover with the same search and list. An "All settings" page comes first. A `SettingsRow` inside it hides while the settings search matches neither its label nor its description, unless the search matches its section's heading or description, in which case the whole section stays visible. `groupSections(entries, builtins, moduleName, translate?)` sorts contributed settings sections into the built-in categories, or into one category per module.

The optional `transfer` prop (a `SettingsTransfer`) adds Export, Import, Reset all and Reset section buttons in a row above the list. Export downloads `transfer.fileName()` (`shadowcat-user-settings.json` or `shadowcat-world-settings.json`) as JSON. The file is `{ "format": "shadowcat-settings", "formatVersion": 1, "scope": "user" | "world", "core": { ... }, "modules": { "<moduleId>": { "version": "<manifest version or null>", "values": { ... } } } }`; `core` holds the keys the engine owns and `modules` holds one entry per module. Import asks for confirmation, replaces only the settings the file holds, and shows a summary of what was applied, what was kept unused (a module that is not installed or not enabled here) and what was skipped (a value an enabled module of a different version no longer accepts). A file of the other scope, or one that is not a settings file, shows an error notice and changes nothing. Reset all and Reset section ask for confirmation and apply live; Reset section appears only for a category that has something to reset.

- The user file (Settings panel) holds the language, the theme and custom themes, the shortcut overrides, the performance preset and the panel layouts (the current world's layout and the saved named layouts), plus one value per settings row and section the modules contribute. After an import the page reloads. Reset all returns the current layout to the default and keeps the saved named layouts and the custom themes.
- The world file (World settings window) holds every setting that window shows (movement, tokens, vision, lighting, combat, dice, chat, audio and scene values, the registries, and each module's world slice). Scene values match by scene id; a scene that does not exist in the target world is listed as unused. Reset all and Reset section leave authored content (the three registries, the dice mode and direction, the grid kind and size) alone.

A `registerSetting` row that sets `default` returns to that value on Reset all and Reset section; a row with no `default` is left alone by a reset. A section that draws its own controls and keeps its values in the module's own storage sets `settingsSection.transfer`, a `SettingsSectionTransfer` with four methods: `read()` returns a JSON-safe snapshot, `accepts(value)` says whether `write` would take it, `write(value)` stores it and applies it live, and `reset()` restores the defaults and applies them live. Export, Import and the resets then cover that section like a row:

```ts
const transfer: SettingsSectionTransfer = {
  read: () => ({ volume: store.volume }),
  accepts: (value) =>
    typeof value === "object" && value !== null && typeof (value as { volume?: unknown }).volume === "number",
  write: (value) => store.setVolume((value as { volume: number }).volume),
  reset: () => store.setVolume(DEFAULT_VOLUME),
};
```

## Reading documents

Inside a contributed component, `getAppContext()` hands you the world session:
the document stores, your role, i18n, and every seam a module may touch.

<<< @/../../examples/module-initiative-tracker/src/InitiativePanel.svelte#read-actors

`ctx.documents` is the **optimistic** view (predictions included — what the user
should see *now*); `ctx.store` is the confirmed-only rollback base. Query by
document type, get by id.

::: warning The subscribe bridge is not optional
`ctx.documents` is a plain-callback store, not a Svelte rune. A `$derived` that
reads it without subscribing freezes at its first value and never updates —
worse, any edit built from that frozen read carries a stale concurrency
pre-image. Bridge it once with `createSubscriber` (as above) and call
`subscribe()` inside every `$derived.by` that reads the store.
:::

## Writing documents

Writes are **optimistic intents**: the client predicts the change locally and
transmits it; the server validates, applies, broadcasts — or rejects, rolling the
prediction back. The module-facing write helper is `setField`:

<<< @/../../examples/module-initiative-tracker/src/InitiativePanel.svelte#write-initiative

Three things this snippet does right — copy all three:

1. **JSON-pointer paths.** Fields are addressed as `/system/initiative`-style
   pointers. `/system` is the opaque, game-system-owned band of every document —
   modules may store their own data there.
2. **The OCC pre-image.** `setField`'s `old` argument must be the *raw current
   stored value* (`getPointer(actor, path)`) — the server uses it for optimistic
   concurrency control. Sending a fabricated `old` gets your write rejected on
   conflict.
3. **`ctx.canEdit` is advisory.** It mirrors the server's write check so you can
   hide dead controls; the server re-checks every write regardless.

## Persisting module settings

`ctx.settings` stores a module's own settings in two scopes. The module never
passes its id; every call is scoped to the module that received the context.

- **World scope** — `getWorld()` / `setWorld(patch)`. The data lives in the world's
  `module-settings` document (the module's slice of its `system` band) and is shared
  by every player in the world. `setWorld` merges the patch as one Update with one
  field change per top-level key, so keys the patch does not name are untouched. It
  is an ordinary optimistic write: only a user with write access to that document
  (the GM by default) succeeds, and a write the server refuses rolls back like any
  other rejected intent. The returned promise settles when the intent is sent, not
  when the server replies.
- **Account scope** — `getUser()` / `setUser(patch)`. The data lives in the signed-in
  user's account-wide UI state and follows them across worlds and devices.
  `setUser` merges the patch (a `null` value removes that key) and resolves once the
  server accepts it. `getUser()` is a snapshot read when the session started, updated
  by this module's own `setUser` calls.

Values are opaque JSON; the engine never interprets them.

### Contributing a settings section

A module adds a section to the settings windows by contributing to `SETTINGS_SECTION_CONTRACT` (list it in `requires`). The section's `settingsSection.scope` picks the window: omit it, or use `"user"`, for the user settings; use `"world"` for World settings. In World settings a world section appears under "Modules" as one category per module, or under "Game system" when the module provides the system. `registerSetting` builds a section from one field; with `scope: "world"` it reads and writes through `ctx.settings` world storage, under the field's `key` (the setting's id when `key` is omitted).

To open a settings panel on one category from another module, call `ctx.settingsNav.open(panelId, categoryId)` and then `ctx.panels.open(panelId)`. `SettingsNav` records the request; the panel shows that category and clears the request. World settings is the panel `game-settings:panel`; its built-in categories are `movement`, `tokens`, `vision`, `lighting`, `combat`, `dice`, `chat`, `audio` and `scene`. An unknown id leaves the panel on "All settings".

## Offering tools to an agent

A game master can let a program work in their world with a key. Such a program can also use the
game master's open browser tab: a module offers it tools with `ctx.tabTools.register`, and the
handler runs in the tab, with the signed-in person's own session.

```ts
register(ctx: ModuleContext) {
  ctx.tabTools.register({
    name: "count_scenes",
    description: "Counts the scenes of the world.",
    input: { type: "object", properties: {}, additionalProperties: false },
    changes: false,
    handler: () => ctx.client.query("scene").length,
  });
}
```

The tool is called `<module id>__<name>`, here `my-module__count_scenes`. That whole name may hold
`a-z`, `0-9`, `_` and `-` only, at most 64 characters; the server refuses any other name and the
tab's browser console says which and why. A module that offers tools needs an id of the same
characters. `input` is a plain JSON Schema of an
object; the handler checks what it is given. The tool list adds fields of its own, `tab` and `dry_run`:
a tool whose input has a field of either name, or whose `properties` is not an object, is refused. It returns a JSON value or nothing, directly or as a
promise, within 10 seconds, and what it throws is reported to the caller. To answer with a
picture, return a `TabToolImage` from `@shadowcat/core`: its type, its base64 bytes and the
value that goes with it, at most 880,000 characters of base64 so the frame stays in bounds. Set `changes` to `true`
when the tool changes or shows something. A write the handler makes is the person's own change and
goes on their undo history. The tool goes when the module is disabled.

## Placing effects on a player's behalf

A module can let a player place an area that carries effects, for example a spell whose
area the player chooses. The effects are never the player's to choose: the module
declares them in its manifest, and the **server** authorises each placement against that
declaration. No module code runs on the server for this.

Declare each placeable effect under `placements` in `module.json`:

```json
"placements": [
  {
    "id": "fireball",
    "label": "Fireball",
    "who": "caster_owner",
    "shapes": ["circle"],
    "maxExtent": 12,
    "durationSecs": 60,
    "maxRangeCells": 6,
    "behavior": "terrain",
    "cost": 1,
    "triggers": [
      { "on": "enter", "effect": { "type": "condition_add", "condition": "burning" } }
    ]
  }
]
```

- `id` names the declaration within your module.
- `who` says who may place it: `gm`, `player` (any player in the world) or
  `caster_owner` (the request must name a caster token on the scene that the sender
  effectively owns). A GM may always place.
- `shapes` lists the allowed area kinds (`circle`, `rect`, `polygon`) and `maxExtent` is
  the largest bounding-box side of the area, in scene units.
- `durationSecs` (optional) is how long the placed area lasts, from the moment the server
  commits it, in whole seconds (1 to 2,592,000, which is 30 days). The server then deletes the
  region; the stamp is stored in the region document, so a restart does not extend it. Left
  out, the area lasts until a GM deletes it.
- `maxRangeCells` (optional) is the farthest the area's centre may be from the caster token,
  in grid cells. The server measures the straight-line span between the caster's position and
  the centre of the area's bounding box, divided by the scene's cell size. When it is set, a
  player's request must name a caster token the player effectively owns on the scene, whatever
  `who` says. A GM who names a caster is held to the range too; a GM who names none is not.
- `behavior`, `cost`, `triggers` and `elevation` are the region's effect set, exactly as
  the region document defines them. The server builds the region from these and
  validates it before creating it.

A declaration that does not parse or validate is dropped with a warning in the server
log; the rest of the module still loads.

From the client, send only the area through `ctx.placeEffect`:

```ts
await ctx.placeEffect("my-module", "fireball", sceneId, { kind: "circle", points: [x, y, 3] }, casterTokenId);
```

The promise rejects with the server's reason when the placement is refused. A player
sees the single wording "placement rejected" for every refusal; a GM sees the specific
reason, and an area outside `maxRangeCells` is refused the same way. A placed region lasts
for its `durationSecs`, or until a GM deletes it when none is declared. If your module also declares a
validator, it still judges the created region and can refuse it.

## Install, enable, dev loop

**Install** (production): build, then copy `dist/index.js` + `module.json` (plus
your stylesheet if the manifest declares one) into the server's modules folder —

```
<data-dir>/modules/<folder-id>/
├── module.json
├── index.js
└── style.css   (when `"style"` is declared)
```

**Enable**: log in as GM → Settings → Installed modules → toggle your module on
for a world → reload. Enablement is per-world and takes effect on each client's
next load of that world (no hot enable/disable).

**Dev loop** (against a Shadowcat checkout):

1. Clone a Shadowcat checkout. Clone your module's repo into
   `src/modules/<your-id>/` inside it — the pnpm workspace glob resolves your
   `@shadowcat/*` deps and TS config with zero extra setup. Add
   `src/modules/<your-id>/` to the checkout's `.git/info/exclude` (git cannot
   pattern-match a directory that is its own nested repo).
2. Run a watch build whose output lands in `<data-dir>/modules/<your-id>/`
   (point it there via a `SHADOWCAT_MODULES_DIR` env var your `vite.config.ts`
   reads).
3. Run the Shadowcat dev server, enable your module in a dev world, reload.
   Your module always loads through the real modules-folder → server →
   import-map path — never a static import — matching production exactly.

## Plain-HTTP LAN play

A server bound beyond loopback and reached over plain HTTP at a LAN address is
not a secure context, so the browser withholds every `[SecureContext]` API there:
`crypto.randomUUID`, `crypto.subtle`, the clipboard, service workers,
`navigator.mediaDevices` and `AudioContext.audioWorklet`, `navigator.storage`,
`navigator.locks`, `navigator.credentials`, `navigator.share`, `navigator.gpu`
and `caches`. The withheld member reads as `undefined`, so reading it is silent
but calling it, or reaching through it, throws a `TypeError`:
`crypto.randomUUID()`, `navigator.share(...)` and
`navigator.clipboard.writeText(...)` all throw on such a client. Your unit tests
(Node) and a loopback browser session never see it. A member the client only
reads as a property, such as `navigator.deviceMemory`, yields `undefined` without
throwing and is not banned.
Build ids with `randomUuid` from `@shadowcat/core`, which falls back to
`crypto.getRandomValues` (available everywhere). To copy text to the clipboard, call
`copyText` from `@shadowcat/ui-kit`: it uses the clipboard API on a secure page and a
select-and-copy fallback on plain HTTP, and resolves `false` instead of throwing. The
gate allows `navigator.clipboard` only in that helper's file, so a direct call anywhere
else fails it. For any other member, feature-detect
it and degrade rather than assuming it exists. The engine's own modules are held to
this by a lint gate that also rejects destructured, optional-chained and
string-keyed spellings.

## Testing

- **Unit tests** run in your module's own package with vitest against
  workspace-resolved `@shadowcat/*` packages (available once nested into a
  checkout, per the dev loop above). See `src/InitiativePanel.test.ts` in the
  example — plain logic exported from `index.ts` is the easiest surface to test.
- **End-to-end**: a Node script can drive the real Shadowcat `test_server`
  binary through the whole install → discover → enable → serve pipeline without
  a browser: build your module, stage its output as an installed module, spawn
  `test_server --modules-dir <staged-dir>`, log in, and assert the HTTP surface
  (`GET /api/modules`, the enable route, and the static entry serve).
- **Browser end-to-end specs inside a Shadowcat checkout**: the Playwright
  loopback server starts with `SHADOWCAT_MODULES_DIR` pointing at
  `src/client/shell/e2e-support/fixture-modules/`. Each folder there is a
  test-only installed module (`module.json` plus a plain `index.js`) that a spec
  enables through the module manager. The folder is outside `dist/` and the
  release binary, and no world enables a fixture unless a spec does. The
  `vision-kind-fixture` module there registers a custom vision treatment on
  `VISION_TREATMENT_CONTRACT`. A reused loopback server keeps the environment it
  started with, so restart it when you add a fixture folder.

## Reference

Generated API documentation for every symbol used above:

- [`Module`](/api/ts/interfaces/_shadowcat_core.Module.html) ·
  [`ModuleManifest`](/api/ts/interfaces/_shadowcat_core.ModuleManifest.html) ·
  [`PANEL_CONTRACT`](/api/ts/variables/_shadowcat_core.PANEL_CONTRACT.html) ·
  [`PanelMeta`](/api/ts/interfaces/_shadowcat_core.PanelMeta.html) ·
  [`SCENE_TOOL_CONTRACT`](/api/ts/variables/_shadowcat_core.SCENE_TOOL_CONTRACT.html) ·
  [`SceneToolMeta`](/api/ts/interfaces/_shadowcat_core.SceneToolMeta.html)
- [`getAppContext`](/api/ts/functions/_shadowcat_ui-kit.getAppContext.html) ·
  [`AppContext`](/api/ts/interfaces/_shadowcat_ui-kit.AppContext.html) ·
  [`setField`](/api/ts/functions/_shadowcat_ui-kit.setField.html)
- [`getPointer`](/api/ts/functions/_shadowcat_core.getPointer.html) ·
  [`ReadableDocuments`](/api/ts/interfaces/_shadowcat_core.ReadableDocuments.html) ·
  [`WireDocument`](/api/ts/types/_shadowcat_core.WireDocument.html)

Building a game system (custom sheets, rules, templates)? Continue with
[Creating a system](/guides/creating-a-system).
