# sheet-actor

## Purpose

The generic actor sheet: engine-known fields (display name, faction, shape,
size) as real controls, aura/sound/VFX emission editing (`EmissionEditor`,
owner-writable — no GM gate, unlike the shared carried-light field), the
opaque `system` band as a tree editor, and the embedded-items inventory.
Registered for the `actor` doc_type at priority 0 — a game-system module
takes over by registering higher (see
[Creating a system](/guides/creating-a-system)).

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `sheet-actor:sheet` | `shadowcat.sheet:actor` | `ActorSheet` | sheet priority 0 |

## Default size

A sheet contribution declares its window's starting size per device class in
`SheetMeta.defaultSize`, a `Partial<Record<DeviceClass, PanelSize>>` of CSS
pixels (`{ w, h }`). The device classes are `"phone"` (a compact viewport),
`"tablet"` (a wide viewport with a coarse pointer) and `"pc"` (a wide viewport
with a fine pointer); `deviceClass()` in `@shadowcat/ui-kit` reads the current
one. A class left out opens at the panel manager's own default. The built-in
sheets declare `pc` 760x820, `tablet` 700x900 and `phone` 400x720. A sheet stays
resizable, and the size a user last gave one sheet kind on one device class
replaces its declared default (stored per account under
`UiState.global.sheetSizes`, keyed `"<contributionId>|<deviceClass>"`).
`SheetMeta.defaultSize` is optional, so an existing sheet provider needs no change.

```ts
ctx.contributions.contribute({
  id: "my-sheet:sheet",
  contract: sheetContract("actor"),
  component: MySheet,
  sheet: { priority: 10, defaultSize: { pc: { w: 900, h: 700 }, tablet: { w: 700, h: 900 } } },
});
```

## Components

- `ActorSheet.svelte` — the reference implementation of the sheet prop
  contract (`docId` / `systemPrefix` / `close`), the `createSubscriber`
  reactivity bridge, and OCC-correct `setField` writes.

## Contracts & seams

- **Provides** `shadowcat.sheet:actor` (multi).
- Reads the **optimistic** store; `systemPrefix` handles both top-level actors
  (`/system`) and instanced-token embedded copies
  (`/embedded/actor/0/system`); inventory opens embedded items via
  `ctx.openDocument`.

## Pointers

- Source: `src/modules/sheet-actor/`
- API: [`@shadowcat/module-sheet-actor`](/api/ts/modules/_shadowcat_module-sheet-actor.html)
