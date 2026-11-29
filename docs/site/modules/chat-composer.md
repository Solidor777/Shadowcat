# chat-composer

## Purpose

The default message composer filling chat's singleton `chat.composer` surface:
an auto-growing textarea that sends via `ctx.chat.send`, with client-side
pre-validation of the cheap rejects. A game-system module may replace it by
claiming the same singleton contract.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `chat-composer:main` | `shadowcat.surface:chat.composer` | `Composer` | — |
| `chat-composer.layout` | `shadowcat.settings-section` | select via `registerSetting` | `auto`, `vertical`, `horizontal` |
| `chat-composer:tour` | `shadowcat.tour` | none | tour `chat-composer.dice`, first use (anchors `chat-composer.input`, `chat-composer.roll-mode`, `chat-composer.doc-link`) |

## Components

- `Composer.svelte` — input, send-as (actor attribution), audience selection,
  command entry (`/roll ...`), document-link insertion (the Link button), and image
  insertion via the asset picker (`ctx.pickAsset({ kind: "image" })`, hidden
  when the world's `chat-settings.images` toggle is off).

## Layout and pickers

The pickers (speak as, roll visibility, link, image) sit in a thin row. The input and Send share one line.
Speak as lists the current user's username first, then the actors they may speak as. The roll picker offers
Public (default), Blind and Self; it keeps its value across sends. On send, a message that starts with
`/roll` or `/r` and no audience command of its own gets `/blindroll` or `/selfroll` in place of that
command; a typed `/blindroll`, `/selfroll` or other audience command wins over the picker.

The layout button at the end of the picker row opens a menu for the `chat-composer.layout` setting
(per device, stored in `localStorage`). Auto draws the pickers, the input and Send in one row when the
composer is at least `COMPOSER_HORIZONTAL_MIN_PX` (560) wide, and stacks the pickers above the input row
when it is narrower. Vertical and Horizontal force a shape.

## Contracts & seams

- **Requires** `shadowcat.surface:chat.composer` (declared by chat) and the settings-section contract.
- Uses `ctx.chat.send` and actor-attribution types (`WireActorOwnerRef`,
  `WireAudience`).
- Inserts a `[[asset:<id>|<label>]]` span at the cursor on a resolved pick
  (`label` is always the id's first 8 characters — no asset-name lookup
  surface exists on `AppContext`); a cancelled pick is a no-op.

## Roll flavor and link labels

Text typed after the first `|` of a roll command is the roll's flavor, a plain caption shown
beside the result and searchable: `/roll 1d20+5 | Attack roll`. A roll button takes the same
form with a label and a flavor: `[[roll:1d20|Attack|Swing the axe]]`; the click re-sends the
flavor. A document or token link may omit its label (`[[doc:<id>]]`, `[[token:<id>]]`); the
card then shows the target's current name, or "Unknown document" / "Unknown token" when the
viewer cannot see it. An explicit label (`[[doc:<id>|Label]]`) is kept as written.

## Pointers

- Source: `src/modules/chat-composer/`
- API: [`@shadowcat/module-chat-composer`](/api/ts/modules/_shadowcat_module-chat-composer.html)
