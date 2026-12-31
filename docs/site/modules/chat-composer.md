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
| `chat-composer.emoteOverToken` | `shadowcat.settings-section` | toggle via `registerSetting` | label "Emotes"; on by default; per device |
| `chat-composer:tour` | `shadowcat.tour` | none | tour `chat-composer.dice`, first use (anchors `chat-composer.input`, `chat-composer.roll-mode`, `chat-composer.doc-link`) |

## Components

- `Composer.svelte` — input, send-as (actor attribution), audience selection,
  command entry (`/roll ...`, see [Dice notation](/guides/dice-notation)), document-link insertion (the Link button), and image
  insertion via the asset picker (`ctx.pickAsset({ kind: "image" })`, hidden
  when the world's `chat-settings.images` toggle is off).

## Layout and pickers

The composer is two groups. The picker group holds Speak as, the roll picker, Link, Image (when the world allows inline images)
and the layout button, in that order. The input group holds the emoji button, the input and Send, in that order; when
the row is too narrow for all three, the input and Send wrap to a second line below the emoji button. Speak as lists the current user's username first, then the actors they may speak as. The roll picker offers
Everyone (default), Blind and Self; it keeps its value across sends. On send, a message that starts with
`/roll` or `/r` and no audience command of its own gets `/blindroll` or `/selfroll` in place of that
command; a typed `/blindroll`, `/selfroll` or other audience command wins over the picker.

The layout button at the end of the picker group opens a menu for the `chat-composer.layout` setting
(per device, stored in `localStorage` under `shadowcat.chatComposerLayout`). The menu and the setting row share one
list of choices and one set of label keys (`COMPOSER_LAYOUT_LABEL_KEYS`). Auto draws the picker group and the input group in one
row when the composer is at least `COMPOSER_HORIZONTAL_MIN_PX` (560) wide, and stacks the picker group above the input group
when it is narrower. Vertical and Horizontal force a shape.

## Emoji

The smiley button at the start of the input group, left of the input, opens a flyout of about 120 emoji in a scrolling grid
(44px cells; the row length follows the flyout width; arrow keys move between emoji). Picking an emoji
with text in the box inserts it at the caret. With an empty box it sends the emoji as a message of its own.

A message of one to three emoji and nothing else is "emoji-only": `SegmentList` draws it at
`var(--font-size-figure)`, and when the `chat-composer.emoteOverToken` setting is on and the message is public, the composer also calls
`ctx.sendEmote` so the emoji rises over the sender's token for about 2 seconds. It calls it only after the server
has accepted the message: an accepted send has no reply frame, so the composer waits for the stored message
document (the sender's own, whose `source` equals the emoji) to arrive in the store, and emotes once per stored
message. A rejected send, or one whose message never arrives within the send's silence window, never emotes. The token is the one-shot
speak-as token if one is pending, otherwise `effectiveTokenFor(ctx)`; it must be on the viewed scene and one the
sender may act as (a GM, or its effective owner). An emote longer than 16 UTF-8 bytes is not sent.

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

## Public API

- `@shadowcat/module-chat-composer` exports `EmoteOverTokenPreference` and `EMOTE_OVER_TOKEN_STORAGE_KEY`
  (the per-device toggle, in `localStorage`), `ComposerLayoutPreference` (its choice is read from `.value`),
  `COMPOSER_LAYOUT_STORAGE_KEY`, `COMPOSER_LAYOUT_LABEL_KEYS`, `COMPOSER_HORIZONTAL_MIN_PX` and `resolveComposerLayout`.
- `@shadowcat/ui-kit` exports `StoredPreference`, `choiceCodec` and `flagCodec` (a per-device preference kept in
  `localStorage`), and `LAYOUT_CHOICES` with the `LayoutChoice` type (`"auto"`, `"vertical"`, `"horizontal"`), which the
  composer and the asset browser share.
- `@shadowcat/ui-kit` exports `isEmojiOnly(text)`: `true` when the trimmed text is one to three emoji grapheme
  clusters and nothing else. `ICONS.smiley` is the new smiley icon.

## Pointers

- Source: `src/modules/chat-composer/`
- API: [`@shadowcat/module-chat-composer`](/api/ts/modules/_shadowcat_module-chat-composer.html)
