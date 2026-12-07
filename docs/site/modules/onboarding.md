# onboarding

## Purpose

First-run guided tours. Any module contributes a tour as plain data; this module
is the engine that offers the eligible one, draws it as a spotlight plus a step
card, remembers which tours each account finished, and lists every tour in a
"Replay tours" settings section. A tour is always optional: the offer is a
dismissible toast, never a modal, and the user can skip a running tour, turn off
tours, or replay a tour later.

To ship a tour from your own module, see
[Contributing a guided tour](/guides/creating-a-module#contributing-a-guided-tour).

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `onboarding:host` | `shadowcat.surface:overlay` | `OnboardingHost` | (none — draws the offer toast and the tour overlay) |
| `onboarding:replay` | `shadowcat.settings-section` | `ReplaySection` | labelKey `onboarding.replay.title` |

The module **provides** `shadowcat.tour` (multi), the contract other modules
contribute their tours under. It **requires** `shadowcat.settings-section` and
`shadowcat.surface:overlay`.

## Shipped tours

Eight first-party tours ship, each declared by the module that owns the screen it
points at. Every tour is version 1 and scope `global`. Seven are audience `any`;
the scene browser's is audience `gm`.

| Tour id | Module | Trigger | Steps (anchor ids) |
|---|---|---|---|
| `stage.intro` | `stage` | first use | `stage.canvas`, `stage.gm-view` (the GM's vision picker; skipped for a player) |
| `scene-tools.intro` | `scene-tools` | first use | `scene-tools.rail`, then the `select`, `place`, `measure` and `ping` tool buttons (`scene-tools.select` and so on; the place button is GM-only, so a player skips it) |
| `chat.intro` | `chat` | first use | `chat.panel`, `chat.channels`, `chat.messages` |
| `chat-composer.dice` | `chat-composer` | first use | `chat-composer.input`, `chat-composer.roll-mode`, `chat-composer.doc-link` |
| `actors.intro` | `actors` | **replay only** | `actors.panel`, `actors.search`, `actors.list`, `actors.quick-edit` (skipped until exactly one token is selected) |
| `notes.intro` | `notes` | **replay only** | `notes.panel`, `notes.search` |
| `settings.intro` | `settings` | **replay only** | `settings.panel`, `settings.language` |
| `scene-browser.intro` | `scene-browser` | **replay only**, GM only | `scene-browser.panel`, `scene-browser.create`, `scene-browser.list`, `scene-browser.actions` (the first scene row's action buttons; skipped while the world has no scene) |

The actors, notes, settings and scene browser panels start closed, so their anchors
are not on screen at first run and an automatic offer would have nothing to point
at. Those four tours run only from **Replay tours**, which opens the panel named by the
tour's `panel` (`actors:panel`, `notes:panel`, `settings:panel`, `scene-browser:panel`).
The chat and dice tours name `chat:panel`; the stage and scene-tools tours name none. The scene
browser tour is listed only for a GM.

## When a tour is offered

The offer is decided once the UI has mounted, and again whenever a module
contributes or removes a tour. A tour is offered when all of these hold:

- Its trigger is `first-use`.
- Its audience includes the viewer: `gm` and `player` match that world role
  exactly, `admin` matches a server admin, `any` matches everyone.
- The viewer has not finished its current version.
- At least one of its steps has a mounted anchor.
- The user has not chosen "Turn off tours", and the server has not switched
  tours off (see below).

At most **one** tour is offered per session, the first eligible in module
registration order. Tours not offered wait for a later session or the replay
list. The toast has three buttons, each 44 px tall so they work on a phone:

| Button | Effect |
|---|---|
| Take the tour | Runs the tour. |
| Not now | Closes the toast and records the offered tour as done, so that tour is not offered again until its `version` is raised. The replay list still runs it. Other tours can still be offered in later sessions. |
| Turn off tours | Stops all automatic offers for this account and records every registered tour as done. Replay still works. |

The toast's own text says where tours live (Settings, Replay tours), so Not now opens no
second card, and neither does Turn off tours (a quiet text button, so it is not pressed by mistake). When a tour started with Take the tour ends, a
second toast repeats how to take a tour later; its Got it button closes it.

First-run cards show one at a time: the offer, then (when one is due) that second toast,
then the top bar's "Invite your players" card, which sits below the stage's Open Scenes button (at the screen's centre when that button is absent). The
invite card waits while `ctx.tours.busy()` is true.

A step whose anchor is not mounted is skipped, and the "Step n of m" counter
counts only the steps that can be shown. Skip, Done and Escape all end the tour
and record its current `version` as finished; raising a tour's `version` offers
it again to everyone who finished an older one.

## Replay

**Settings → Replay tours** lists every tour whose audience includes the viewer,
with a Replay button on each. When the tour sets `TourMeta.panel`, Replay opens that
panel first (on every layout), so a tour of a panel that starts closed has its targets
on screen. Replay then starts the tour at its first step that can be shown. If no step of the tour is on screen (for example, the tour is for a
panel that is closed), it shows "This tour has nothing to show on the current
screen." Replay is not blocked by "Turn off tours" or by the server switch.

## Progress storage

Done-state lives in the account's UI state, under the module's own slice
(`ui_state.modules.onboarding`), written through `ModuleContext.settings.setUser`.
It follows the account across devices and worlds. Keys are flat, one per tour:

| Key | Value |
|---|---|
| `g:<tour id>` | The finished version, for a `global`-scoped tour. |
| `w:<world id>:<tour id>` | The finished version, for a `world`-scoped tour. |
| `disabled` | `true` once the user chose "Turn off tours". |

One key per tour means two sessions of one account finishing different tours do
not overwrite each other. The module keeps this session's own writes in memory
so a tour finished a moment ago is never offered again while its write is in
flight.

## Server switch

The server config boolean `onboarding_enabled` (default `true`; see the
[hosting guide](/guides/hosting)) is published in `GET /api/config`. Only an
explicit `false` suppresses automatic offers: a failed request or a body that
does not parse counts as "allowed". The route needs no sign-in. The switch
affects automatic offers only; Replay is unaffected.

## Entry welcome screen

The [entry](/modules/entry) package shows a one-screen welcome after the first
administrator account is created: "Your server is ready", with a link to the
hosting guide and a Continue button leading to login. It is skipped when
`onboarding_enabled` is `false`. The link points at the guide in the project's
online repository, because no world (and so no served guide) exists at that point.

## Touch, keyboard and motion

- The step card is placed by its step's placement (its `compact` placement on the phone layout, when it gives one), with 44 px buttons; on a
  compact viewport a downward touch drag on the card ends the tour.
- Escape ends the tour, through the shared Escape coordinator at modal priority.
- Focus is trapped inside the card, moves to the Next button on each step, and
  returns to the previously focused element when the tour ends.
- The spotlight animates only when the user has no `prefers-reduced-motion`
  preference.
- The overlay is plain DOM and uses no secure-context-only browser API, so it
  works on a plain-HTTP LAN origin.

## Components

- `OnboardingHost.svelte` — attaches the controller to the running app and
  evaluates the offer; renders the toast and the overlay.
- `TourOffer.svelte` — the offer toast.
- `TourHint.svelte` — the toast that says how to take a tour later.
- `TourOverlay.svelte` — the spotlight, step card, Next/Back/Skip.
- `ReplaySection.svelte` — the "Replay tours" settings section.
- `controller.svelte.ts` (`TourController`) — offer, start, step, end.
- `eligibility.ts` (`offerableTours`, `resolvableSteps`, `matchesAudience`) —
  who is offered what.
- `progress.ts` (`TourProgress`, `doneKey`) — done-state.
- `serverFlag.ts` (`fetchOnboardingEnabled`) — the server switch.

## Contracts & seams

- Tours are read through `ContributionRegistry.contributionsFor(TOUR_CONTRACT)`.
  Each contribution has `component: null` and a `tour` (`TourMeta`), validated
  when contributed.
- A step's `target` is a `data-tour` anchor id (`TOUR_ANCHOR_ATTR`), looked up
  with `findTourAnchor` from `@shadowcat/ui-kit`. It is never a CSS selector.
- A step's `placement` (`TourPlacement`) places its card in the shared card placement model; see
  [Placing floating cards](/guides/creating-a-module#placing-floating-cards).
- A `<Surface>` host wraps a contribution that sets `Contribution.tourAnchor` in
  a `display: contents` element carrying the attribute.
- The host reports the engine's activity through `ctx.tours.report(busy)` (`ToursBridge`
  in `@shadowcat/ui-kit`). `ctx.tours.busy()` is true while an offer is showing, a tour
  is running, the how-to toast is up, or the first offer decision is still open, and `ctx.tours.subscribe(cb)`
  runs `cb` on each change. Other modules read it to hold back prompts that would
  compete with a tour; the top bar's invite card does. Without this module it stays
  false.
- Removing the module removes every offer and replay entry; contributed tours
  stay registered and inert.

## Pointers

- Source: `src/modules/onboarding/`; tour contract in `src/client/core/src/tour.ts`
- Guide: [Contributing a guided tour](/guides/creating-a-module#contributing-a-guided-tour)
- API: [`@shadowcat/module-onboarding`](/api/ts/modules/_shadowcat_module-onboarding.html)
