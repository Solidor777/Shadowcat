# actors

## Purpose

The actor panel: a compact one-line list (portrait, name button that opens the
sheet, and a row menu), live search, and create. Also the pick source for the
place tool (what gets stamped onto a scene), and the home of the token controls
shown in the inspector.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `actors:panel` | `shadowcat.panel` | `ActorsPanel` | order 2, icon `actors`, labelKey `actors.tab`, launcher-closed |
| `actors:inspector-token` | `shadowcat.inspector-section` | `TokenInspectorSection` | appliesTo `token`, labelKey `actors.tokenInspectorLabel` |
| `actors:sheet-section` | `shadowcat.actor-sheet-section` | `ActorSheetSection` | order 0; GM-only token-option editors (facing vision, nameplate, bars, visual) for the sheet's actor |
| `actors:tour` | `shadowcat.tour` | none | tour `actors.intro`, manual (replay only; anchors `actors.panel`, `actors.search`, `actors.list`, `actors.quick-edit`) |

## Components

- `ActorsPanel.svelte` — list + live search + create.
- `ActorSheetSection.svelte` — the actors module's section of the actor sheet; `ActorOptionsEditor.svelte` holds the editors and their writes, shared with `TokenActorEditor.svelte` (the inspector's copy for a linked token's actor).
- `ActorRow.svelte` — one list row; the portrait selects the actor for
  placement, the name opens the sheet, and the "…" button, right-click and long
  press open the same menu (Locate on scene, Hide name for a GM, Default for a
  player who owns the actor, Delete where `ctx.canDelete` allows it). Exports `ActorSummary`.
  Deleting an actor also deletes the tokens linked to it, on every scene; a token that carries its
  own copy of the actor stays. The question before the delete says how many tokens go, and one undo
  brings the actor and its tokens back.
- `TokenInspectorSection.svelte` — the selected token's controls, speak-as, the
  actor's facing vision, nameplate, bars and visual (GM), and a GM-only Delete
  that asks for confirmation.
- `TokenOwnerControl.svelte` — per-token ownership control.
- `VisualKindEditor.svelte` — token-visual union editing (static/generated
  kinds).
- `FaceSwapPalette.svelte` — face selection for multi-face token visuals.

## Contracts & seams

- **Requires** `shadowcat.panel` and `shadowcat.inspector-section`; depends on `core-ui ^0.1.0`.
- Uses `ctx.searchDocuments` (live FTS, filtered to actors server-side via
  `docTypes: ["actor"]` — no client-side re-filter), `ctx.openDocument` (sheet
  panels), `ctx.actorSelection` (hand-off to the place tool) and `ctx.defaultActor`
  (the player's default actor for the world, stored in the account's UI state
  under `worlds[world].defaultActor`).
- The create `<form>` is gated by `ctx.canCreate(ACTOR_DOC_TYPE)` (the
  server's `core:create` mirror) — a restriction the form previously lacked;
  hiding it there hides exactly what the server would refuse. Carried-light,
  hide-name, and ownership controls stay role-gated (`ctx.role === "gm"`),
  since those are Update-path GM affordances, not the Create gate.

## Pointers

- Source: `src/modules/actors/`
- API: [`@shadowcat/module-actors`](/api/ts/modules/_shadowcat_module-actors.html)
