# shadowcat — Milestone History & Work Log

Historical record of completed work, kept verbatim from the roadmap at the time each milestone
closed. It is an artifact, not a plan: nothing here is pending, and nothing here is edited except
to correct a factual error. The forward-looking roadmap is [`PLAN.md`](PLAN.md); architecture and
invariants are [`design/ARCHITECTURE.md`](design/ARCHITECTURE.md).

Milestone entries carry their delivery notes (branches, buddy-check outcomes, defects found in
flight, deviations from spec). Where an entry names a "next" item or a deferral, that pointer
described the state at the time of writing — `PLAN.md`, `TODO.md`, and `OPEN_BUGS.md` are the
current truth.

## Phase 1 — MVP (→ dogfood alpha) — COMPLETE

Phase 1 closed with M13, the Phase-1 cleanup burndown, the close-out campaign (Phases A/B/C/D-α),
Phase 1b replay redaction, and every Bucket C follow-on sub-project shipped. The dogfood-alpha
gate (backups, M12.5) is satisfied.

### M1 · Project infrastructure ✅
- Monorepo workspace under `src/` (`src/server/` Rust, `src/client/{core,ui}/`, `src/modules/`, `src/types/`); build output in `dist/`. Cargo + pnpm workspaces; Vite. Rename the empty `source/` dir to `src/`.
- CI: Rust tests, TS typecheck, lint, cargo-bloat budget.
- ts-rs type pipeline (Rust→TS), CI-enforced sync.
- SQLite-only data target. Release `opt-level="z"`.
- Excludes: Postgres, Tantivy, zstd, blake3.

### M2 · Data foundation ✅
- Document envelope + opaque `system` body + `schema_version`.
- Migration *machinery only*: the synchronous client-side `migrateData` seam exists and runs as a no-op pass-through. No actual migrations are authored in v1 (nothing ships pre-v1, so no documents exist to migrate).
- Permission schema (server / world / document roles, incl. observer / spectator; property-level overrides).
- Per-world atomic sequence counter.
- Undoable mutation representation (command/event records) — the *undoable-mutation invariant*. This reversible representation is the single shared substrate for both optimistic rollback (M5/M6) and undo; later rollback consumes it, not a parallel representation.
- Database layer + unit tests; no HTTP yet.

### M3 · Auth + server skeleton ✅
- axum boots, runs migrations; argon2 + tower-sessions; server / GM / player / spectator roles.
- Structured logging (tracing), request ids, `/health`.
- Single-binary build (client bundle embedded via `rust-embed`; stub bundle acceptable here).

### M4 · WebSocket event bus ✅
- Per-world rooms; sequenced broadcasts; time-bounded event ring buffer; client sequence guard; reconnect/resync.
- Server time source + client offset calibration (ahead of need).
- Observability + desync telemetry; spawnable test-server binary; desync-convergence test harness — the project's highest-value test.

### M5 · Document CRUD + permissions + server-side rollback ✅
- CRUD over HTTP + WS; `PermissionContext` (per-recipient filtering, property-level stripping).
- Field-path updates + field-level merge; **server-side intent/confirm + rollback-to-authoritative** (the client-side optimistic-apply + rollback UX lands in M6 with the WS client and document store).
- Compendium / world / embedded copy independence.
- Stable UUID asset references (data-model property; the upload surface itself lands in M8).

### M6 · Headless core client
Split into three sub-milestones (each brainstorm→spec→plan→execute). No UI;
integration-tested via the M4/M5 test-server. Headless core is a **Svelte-free,
framework-neutral TS module**; Module API explicitly 0.x.

#### M6a · Client core foundation ✅
- WS client (reconnect / backoff / client-side sequence guard) over the M5
  `Intent`/`Event`/`Reject` protocol.
- The **single** Zod-validated client document store (built once here).
- **Client-side optimistic-apply + rollback**, consuming the M2 reversible
  representation; resolves the M5-deferred intent correlation client-side
  (`author` + seq FIFO).

#### M6b · Modules + capabilities (declarative) ✅
> Spec: [`superpowers/specs/2026-06-18-m6b-modules-capabilities-design.md`](superpowers/specs/2026-06-18-m6b-modules-capabilities-design.md).
> Plan: [`superpowers/plans/2026-06-18-m6b-modules-capabilities.md`](superpowers/plans/2026-06-18-m6b-modules-capabilities.md).
> Server capability slice buddy-checked (two-reviewer) before merge; two Critical
> bypasses (Create-path, ancestor-write) + a `Welcome` over-share fixed.
- Versioned hook system (informational / mutating / cancellable); service
  registry + middleware.
- Module manifest + loader (topo-sort, semver, hot-unload cleanup); local
  module registry.
- **Capability Phase 2 = declarative, data-driven, field-path-scoped capability
  requirements** declared by modules/worlds + manifest capability declarations +
  client capability-awareness (`Welcome` carries world-default grants + the
  actor's role so the client replicates resolution). Server stays
  structural-only; no server-side module code.

#### M6c · Search ✅
> Decomposed into **M6c-1** (one-shot search) and **M6c-2** (live query
> subscriptions); both complete — M6c (and the **M6 milestone**) done. Spec:
> [`superpowers/specs/2026-06-18-m6c-search-design.md`](superpowers/specs/2026-06-18-m6c-search-design.md).
- **M6c-1 ✅** — FTS5 virtual table (visibility-split index: GM-only-stripped
  `content` + full `content_all`) + write-time transactional sync +
  transport-agnostic `Repository::search` (BM25 rank, per-recipient read filter,
  cursor pagination, scan cap) + WS `Search`/`SearchResult`/`SearchError`
  request/response frames on a generic correlation layer + `Core.search`.
  Search core buddy-checked (snippet/match/score confidentiality leak fixed).
  Plan: [`superpowers/plans/2026-06-18-m6c-1-search.md`](superpowers/plans/2026-06-18-m6c-1-search.md).
- **M6c-2 ✅** — live top-N search subscriptions over the M4 broadcast:
  `Search{subscribe}` registers a per-connection subscription in the egress task;
  a leading-edge 150ms-coalesced re-eval re-runs `Repository::search` (inheriting
  per-recipient filtering + the visibility-split index) and pushes `SearchUpdate`
  when an `(doc_id, score, updated_at)` fingerprint changes; 16/connection cap;
  `Unsubscribe` + disconnect cleanup; client `Core.subscribeSearch`. Egress
  engine buddy-checked (debounce-starvation fixed). Plan:
  [`superpowers/plans/2026-06-18-m6c-2-live-search.md`](superpowers/plans/2026-06-18-m6c-2-live-search.md).

> **Capability roadmap.** Phase 1 (M5 follow-up, done): core-op capabilities +
> per-document/world grants. Phase 2 (M6b): declarative, data-driven field-path
> capability requirements — server-authoritative, zero code-execution risk,
> covers the large majority of module rules. Phase 3 (separate later milestone,
> opt-in): **sandboxed** server-side validators for computed game-rule
> enforcement — its own threat model; never the default path.

### M7 · Layout-lite + theming scaffold ✅
> **DONE** (merged to local main; pushed at milestone completion). Delivered across
> M7a (server surface) · M7b (UI contribution architecture: server-mirrored
> contract declarations + client `ContributionRegistry` + Svelte `<Surface>`) · M7c
> (the SPA + `core-ui` shell + entry flow; the binary serves the embedded SPA) · M7d
> (icon-derived 3-tier SCSS theme + framework-neutral i18n seam + `ui_state`
> session-restore that returns you to your last world on reload). Specs/plans under
> `superpowers/`. Deferred within M7: multi-provider singleton conflict policy +
> capability version negotiation (`TODO.md`); `activeTab` restore + a tabbed sidebar
> (M11/M12, when there are multiple sidebar panels).
> Spec: [`superpowers/specs/2026-06-19-m7-layout-theming-design.md`](superpowers/specs/2026-06-19-m7-layout-theming-design.md).
> Decomposed into **M7a** (server surface), **M7b** (UI contribution
> architecture), **M7c** (shell + entry flow as modules + reactivity bridge),
> **M7d** (theming + i18n + session + tests) — each its own plan+execute cycle.

First Svelte 5 UI over the headless M6 core, built as a **UI-as-modules
contribution architecture**: every UI element (regions, panels, later combat
tracker / dice tray / HUDs) is a module contributing components into **surfaces**
(named string-contract mount points) declared by other modules, with
contract-based (`provides`/`requires`) dependencies resolved on the existing M6b
module system. Core owns contract resolution; the ui package hosts surfaces via a
framework-neutral `ui.surfaces` service (preserves whole-UI replacement).
- Full entry flow: first-run setup → login → world select → in-world table shell.
  Vite bundle replaces `src/server/static/`; the `embed` module's seam flips to `dist/`.
- Fixed VTT-standard region layout (top bar · tool rail · stage · sidebar ·
  status bar) provided by a first-party `core-ui` module; default panels are
  contributions. Stage is an M8 canvas placeholder.
- One dark theme (palette derived from `assets/icon`) via the 3-tier SCSS token
  system; i18n scaffold (`typesafe-i18n`, one `en` locale).
- Session state persisted in the DB: per-user opaque `ui_state` blob (server
  validates object+size-cap only; client owns structure).
- New server surface: `GET /worlds`, public `GET /api/config`, `GET/PUT
  /me/ui-state` + migration.
- The token set is proven against panel chrome and **explicitly re-audited when the first themed canvas overlays land (M8) and again when default-module sheets/browsers land (M12)** — the early set is not treated as final.
- **Pre-release framing:** no public release until ≥2 internal systems exercise
  the API (Phase 4 freeze gate), so the contribution API is built in full now and
  hardens through internal use — unfrozen, not third-party-stable. Deferred (no
  definable answer without a real second provider): multi-provider `singleton`
  conflict policy + capability version negotiation (logged in `TODO.md`;
  deterministic loud-fail placeholder until then).
- Excludes: drag-resize, pop-out / multi-window, multi-theme, user themes, module styling modes.

### M8 · ECS + scene rendering ✅
> **DONE** (merged to main, pushed). M8a (server scene foundation: parent_id + per-world
> hecs read-model + SceneDerived egress) · M8b (raw asset upload/serve + panel) · M8c
> (client render foundation: layers/camera/grid/reconciler + render-layer/compositor API +
> identity vision-mask spike) · M8d (tokens + interaction): **M8d-1** token rendering +
> tween/ticker; **M8d-2** scene lifecycle (GM auto-create) + canvas tool API + `scene-tools`
> module + place/select/move (render-from-optimistic-view); **M8d-3a** drawing/template
> entities + draw/template tools (shape backend node + pure geometry + preview overlay);
> **M8d-3b** client-local measurement + pings (out-of-band `scene_ping` server broadcast +
> transient rings). Every slice buddy-checked. Specs/plans under `superpowers/`.
- hecs hydration/mutation boundary; ECS→WS dispatch.
- Render-layer / filter abstraction spiked against the vision mask path first.
- Scene load, grid (square / hex), camera pan/zoom; basic token placement; measurement / template / drawing tools; pings.
- Minimal raw asset upload + static serving (scene backgrounds, token art), with **stable UUID asset identity from first upload** (links survive rename/move); no conversion / browsing / tagging — the full asset pipeline is Phase 2.
- **Token rendering is forward-looking** (M8d ships static images only): tokens render as scene **sprites** — Container-based visuals, not raw images — behind a token-visual *source* abstraction that admits **multi-face, animated, and procedurally-generated** visuals later; **client-side tweening** toward document-authoritative transforms (ephemeral, never persisted/ECS); **fx** via the render-layer filter seam; **emotes** as transient overlays. A per-frame render ticker (animation/tween/fx) and a generalized `DisplayBackend` node API arrive with motion. M8 implements only static-image tokens; the architecture must not preclude the rest (full token features = M10). Detailed in the M8d spec.
- Excludes: post-processing, multi-level maps, portals.

### M8.5 · UI packaging decomposition ✅
> **COMPLETE** (spec `superpowers/specs/2026-06-24-m8.5-ui-packaging-decomposition-design.md`; decomposed a→b→c, each buddy-checked, zero behavior change). **M8.5a:** new shared `@shadowcat/ui-kit` Svelte-runtime package (appContext/Surface/i18n adapter/sceneInteraction + a `/test` fixture subpath) + renamed `@shadowcat/ui` → `@shadowcat/shell`. **M8.5b:** swappable `@shadowcat/module-entry` (single `<Entry>` component, `{onAuthenticated, onEnterWorld}` contract, internal setup→login→world-select step machine, co-located `entryApi`); shell boot split renders `<Entry>` for pre-world. **M8.5c:** split `core-ui` into per-element packages (`@shadowcat/module-{topbar,statusbar,stage,settings,assets}`) + `module-core-ui` reduced to the layout (owns `Layout` + `root`/region surfaces) + module-owned layout via a singleton `root` surface + Settings logout via a new `AppContext.logout` seam + asset-CRUD REST moved to `@shadowcat/core` (shared by assets + scene-tools) + `scene-tools` relocated + `WorldSession` opts → `modules: Module[]`. Every in-game element (and the layout) is now an independently replaceable `src/modules/*` package; first-party defaults compile into the one bundle, the dynamic loader path stays for third-party modules. Realizes the **client UI packaging** in [`design/ARCHITECTURE.md`](design/ARCHITECTURE.md) §1.
- Extract the **entry flow** (setup / login / world select / world management) into its own **swappable package** a self-hoster can replace to integrate external auth/identity (today plain views inside `@shadowcat/ui`).
- Split the first-party `core-ui` module into **per-element in-game packages** under `src/modules/*` (each region / panel / tool its own module), so each is independently moddable/replaceable.
- Separate the **thin app shell** (bootstrap, routing, session, surface host) from both entry and content.
- **Includes splitting today's monolithic entry views + `core-ui`** — not just greenfield. The contract-only element-boundary discipline (and new in-game UI shipping as `src/modules/*` packages) is adopted from M8d onward, so this milestone is mechanical extraction, not a redesign.
- Excludes: changing the contract/surface model itself (already built in M6b/M7).

### M9 · Walls + vision + fog ✅
> **COMPLETE** (merged + pushed). Cross-cutting spec `superpowers/specs/2026-06-22-m9-walls-vision-fog-design.md`
> (decisions locked), decomposed **M9a → M9b → M9c**. **M9a DONE** (merged + pushed): wall
> `doc_type` + render + wall tool; **server-authoritative movement-blocking** (a non-GM token move
> crossing a `blocksMove` wall is rejected before the write — the first server-side semantic
> geometry, a new ARCHITECTURE #6 exception; buddy-checked, a Critical post-image bypass fixed).
> **M9b DONE** (merged + pushed): clean-room visibility-polygon raycaster (angular sweep over
> `blocksSight` walls), per-recipient `vision` SceneDerived channel shipping scene-tagged polygons,
> engine-owned two-state fog mask (inverse-masked white-fill union — no `geo` dep). GM → `mode:"all"`;
> a player gets only their own polygons; a token-less player gets full fog. Two blind security
> reviews reconciled: fail-closed garbled payload, cross-scene scoping, ±π seam (see the plan's
> "Implementation deviations"). **M9c-1 DONE** (merged + pushed): persistent per-(scene,player)
> explored fog (`explored_fog` table + sparse cell set + dispatch-layer accumulation), a three-state
> fog shader (unexplored = darkest / explored = dimmed / visible = clear), and a GM see-all/preview
> toggle. Two blind security reviews (no Critical/Important; isolation + fail-closed + under-reveal
> race verified) — cell-scan cap, cleanup TODO, player wire test folded in. **M9c-2 DONE** (merged +
> pushed): **GM see-as-player** via a GM-authorized `SceneSubscribe{as_user}` (Approach B, chosen on
> the user durable/secure/performant directive over the spec "all masks to GM" variant — see §10 D-V3
> + the plan's decision #5). The server resolves the target role server-side (non-GM/non-member
> rejected), computes the `vision` payload as that player, and see-as is read-only; the client adds a
> unified GM vision dropdown. Two blind security reviews: BOTH PASS, no Critical/Important (the
> player-to-player `as_user` boundary is airtight) — dup-sub-id guard + stale-picker reset folded in.
- Vector walls as ECS components; movement blocking.
- Rust raycasting; per-player visibility polygons (`geo` union); PixiJS masks; persistent fog of war.
- GM vision mode. Server-authoritative geometric vision only (exempt from the optimistic path by design).
- Excludes: photometric / illumination coupling, darkvision / tremorsense / height, Web-Worker optimistic vision.

### Pre-M10 cleanup ✅
> Triaged `POST_WORK_FINDINGS.md` + `TODO.md` and closed every fixable item not blocked on unbuilt
> infra. 12 tasks: by-id routes 404-to-non-members; embedded-child size cap + GmOnly redaction; last-GM
> guard; asset-replace rate-limit; per-user ping limiter; deterministic broadcast-`Lagged` test; a
> two-axis capability model — `WorldCapDefaults {all, by_type, role_caps}` with doc_type-scoped
> per-document grants + a GM-configured `WorldRole` `core:create` gate (GM-only by default); members
> endpoint returns usernames + see-as picker labels by username; convergent offline-intent replay
> (predict + queue while reconnecting, FIFO flush after resync). Spec/plan in `docs/superpowers/`.
> Deferred (blocked on infra): merge engine, module management, M12 multi-scene, rotation authoring,
> world/scene deletion, `tower_sessions` sweep.

### M10 · Tokens
> **COMPLETE** — the built scope shipped through M10h; the two remaining visual-polish
> checkpoints, M10i (`generated`) and M10j (`fx` + emotes), are **deferred to Phase 2** by user
> decision (their seams already exist — see the M10h block below). Cross-cutting spec `superpowers/specs/2026-06-24-m10-tokens-design.md`
> (decisions locked), decomposed into 10 checkpoints **M10a–j** across 4 phases
> (plan per checkpoint; `/clear` between). **M10a DONE** (merged --no-ff to LOCAL main,
> NOT pushed — push gate = full M10): the game `Actor` doc + **linked** (`actor_id` +
> name/visual/size override whitelist) vs **instanced** (embedded copy + `source`
> provenance) tokens; the single `resolveTokenActor → EffectiveActor` read-through;
> `TokenView` visual resolution; the `ActorSelection` seam + place-tool actor stamping
> (link/instance per `prototype`, with a user-configurable keep-after-place toggle); the
> swappable `@shadowcat/module-actors` create/list/pick package; and the user-side
> `actor_role`→`user_role` rename (the game entity now owns the name "Actor").
> Buddy-checked (1 agreed deep-clone fix + 2 one-sided minors resolved). Plan:
> `superpowers/plans/2026-06-24-m10a-actor-model.md`.
>
> **M10b DONE** (merged --no-ff to LOCAL main, NOT pushed — push gate = full M10):
> **factions** — a world-scoped singleton `faction-registry` config-document (an id→faction
> **map**, so adds are single-key field-Updates; `set_pointer` cannot grow arrays), a
> replaceable `@shadowcat/module-factions` that seeds 3 GM defaults idempotently + the GM
> editor, faction-colored token borders (`TokenNodeSpec.borderColor`), and faction
> **group-select** (a `TokenSelection` seam + multi-drag + select-all-of-faction); **name
> privacy** — a new `OwnerOrGm` visibility tier (`Access::is_owner` + a single `can_see`
> predicate, so an owner sees `OwnerOrGm` but never `GmOnly`) honored on every egress path
> (whole-doc, update-delta, embedded, search, HTTP), **retroactive redaction** that nulls a
> now-hidden field for non-authorized recipients when a GM tightens permissions (old:null —
> no pre-image leak), the fail-closed `actorDisplayName` accessor, and the GM hide control.
> Buddy-checked (two blind reviewers, converged: 1 Important embedded-coverage finding fixed).
> Plan: `superpowers/plans/2026-06-24-m10b-factions-name-privacy.md`.
>
> **M10c DONE** (merged --no-ff to LOCAL main, NOT pushed — push gate = full M10):
> **conditions (markers only)** — a world-scoped singleton `condition-registry` config-document
> (id→`{name,icon}` **map**, same single-key-Update shape as factions), a replaceable
> `@shadowcat/module-conditions` that idempotently seeds a generic emoji set (GM) + the GM editor
> + a token-selection-driven **toggle palette**; actor-data `conditions: string[]` resolved via
> `resolveConditions` and rendered as upright emoji **badge** chips (`TokenNodeSpec.badges`);
> `conditionTarget` resolves the write site (linked → actor `/system/conditions`; instanced →
> token `/embedded/actor/0/system/conditions`); the GM-or-owner toggle is gated by a new advisory
> `AppContext.canEdit(doc, path)` (mirrors the server Update-path check via the `canWritePath`
> capability mirror; server stays authoritative). No mechanical effects (deferred to combat).
> Buddy-checked. Plan: `superpowers/plans/2026-06-24-m10c-conditions.md`.
>
> **M10d DONE** (merged --no-ff to LOCAL main `77a47ba`, NOT pushed — push gate = full M10):
> **shapes + footprint** — `shape: "square" | "circle"` field in
> `ActorSystem` + per-token override in `TokenOverrides` whitelist; `resolveTokenBox(token, store,
> eff?) -> TokenBox {x,y,w,h,shape}` as the single chokepoint for scene-pixel footprint (actor-
> backed: `EffectiveActor.size × grid cell`; raw/dangling: `token.system.w/h` + `"square"`;
> fail-closed); `footprintRadius(eff) -> number` (grid-unit bounding-disc radius seam for M10e+
> pathfinder); `TokenNodeSpec.shape` reconciler + ellipse border in `@shadowcat/render`; shape/
> size-aware `topTokenAt` hit-test (point-in-ellipse vs point-in-rect) + selection ring in
> `@shadowcat/module-scene-tools`; shape + size editing (create form + per-row GM inline editor)
> in `@shadowcat/module-actors`. Plan: `superpowers/plans/2026-06-24-m10d-shapes-footprint.md`.
>
> **M10e EXPANDED (design done):** what was a single "Pathfinding — grid A*" checkpoint grew,
> on user direction, into a **vision/lighting/movement** foundation, because the user's
> requested **movement restriction** (a player may only move a token into areas they can
> **see** / have **revealed** / **unrestricted**; GM unrestricted — to stop accidental map
> reveals) redefines "what a player can see" from pure line-of-sight to **LOS ∩ (lit ∨
> darkvision)**. New cross-cutting spec `superpowers/specs/2026-06-24-m10e-vision-lighting-
> movement-design.md` (approved) decomposes M10e into **6 sub-checkpoints**: **M10e-1** vision/
> lighting data model + config · **M10e-2** server lighting-aware vision (per-(user,scene) grid
> visibility mask; the secrecy gate) · **M10e-3** client lighting render · **M10e-4** movement
> restriction at the M9 `Room::publish` gate · **M10e-5** movement animation (speed + easing) ·
> **M10e-6** grid A* pathfinder (consumes the mask). Order e-1→e-2→{e-3,e-4}→e-6; e-5 anytime.
> Scene axes (world-default + per-scene override): LOS-restriction, lighting-enabled (master),
> light-mode (global-illumination | environment-light), fog, per-actor vision modes (darkvision);
> environment light = edge-projected, occludable by a new `blocksLight` wall flag, color+intensity
> for day/night (module-automatable). **M10e-1 DONE** (vision/lighting/movement **data model V1**,
> client-only, zero Rust): config-docs `world-settings`/`light-gradation`/`vision-modes` +
> resolvers + per-scene vision/lighting overrides (`grid.distance`) + `light` doc_type + wall
> `blocksLight` + `EffectiveActor.visionModes` + new `@shadowcat/module-game-settings` (GM seed +
> world/scene/gradation/vision-mode editors, inherit = `null`) + actor darkvision authoring.
> SDD-executed (9 tasks, per-task two-reviewer gate + whole-branch buddy-check CONVERGED PASS);
> merged --no-ff to LOCAL main; full client gate green. **M10e-2 DONE** (server lighting-aware
> vision, Rust): `scene/lighting.rs` (pure illumination — gradation bands, light falloff, per-cell
> max-compose with `blocksLight` occlusion) + `SceneEcs` config-doc/actor side-tables + fail-closed
> server resolvers (mirror the `scene-docs` and `actor` modules' `resolveTokenActor`) + `player_lit_mask` (the
> per-(user,scene) `LOS ∩ (lit ∨ darkvision)` secrecy gate, fail-closed) + additive `lit` vision
> payload (`{mode, polygons, bands, lit}`; GM stays `mode:"all"`) + room cold-start hydration.
> SDD-executed (10 tasks, per-task two-reviewer gate + whole-branch buddy-check CONVERGED PASS; a
> Critical caught — `all_bright` left players blind — plus a precedence inversion vs
> `resolveTokenActor` and a cell-span overflow DoS, all fixed); merged --no-ff to LOCAL main; server
> gate green. Deviation (logged in TODO): environment light is flat ambient, not edge-projected,
> until scenes gain dimensions (placed-light occlusion IS implemented). **M10e-3 DONE** (client
> lighting render): faithful per-cell darkvision `renderHint` threaded through the server vision
> frame (`VisionMode.render_hint`, `player_lit_mask` highest-floor-wins per-cell hint resolve); wire
> `vision` payload extended to 5-int cells `[i,j,band,tint,hint_idx]` + top-level
> `renderHints:[String]` table; client `Lighting` class (
> band→darkening alpha + tint + desaturate hint + day/night interpolation) — engine-owned `lighting`
> core layer (CORE_LAYERS index 7, between `templates` and `mask`); `PixiBackend.setLighting`
> (per-cell darkening/tint + `BlurFilter` soft edges, gray-wash desaturate approximation). Lighting
> is COSMETIC — fog stays the secrecy gate; hint never widens visibility. Two deferrals logged to
> `POST_WORK_FINDINGS.md` (blur-not-gradients + desaturate overlay approximation).
> Plan: `docs/superpowers/plans/2026-06-25-m10e-3-client-lighting-render.md`.
> **M10e-4 DONE** (movement restriction): server-authoritative gate at the M9 `Room::publish`
> chokepoint. A non-GM token move whose supercover cells aren't all inside the user's visibility
> mask is rejected (`DataError::Forbidden`, before the write, no seq) — `visible` (current mask) /
> `revealed` (mask ∪ `get_explored`) / `unrestricted` (walls only); GM exempt; entire-move
> (supercover) not just endpoint; `partialCellLeniency` selects strict(center) vs lenient(corner)
> rasterization. New `movement` module's `supercover_cells` (DoS-capped, fail-closed); `visible_cells`
> gate mask reuses the egress `player_lit_mask` primitives (`cell_visible`/`lighting_inputs`/
> `source_los_poly`/`point_qualifies`) so the gate mask **equals** the egress secrecy mask (spec §13,
> parity-tested across env/global-illumination/darkvision/LOS+wall); `get_explored` lifted to the
> `Repository` trait. SDD-executed (5 tasks, per-task two-reviewer gate + whole-branch buddy-check
> CONVERGED PASS, zero Critical/Important); merged --no-ff to LOCAL main; full server suite green.
> Plan: `docs/superpowers/plans/2026-06-25-m10e-4-movement-restriction.md`.
> **M10e-6 DONE** (grid A* pathfinder): server-authoritative pure grid A* in
> the `pathfinding` module (`DiagonalRule` + `resolved_diagonal_rule` world-only resolver;
> `PathGrid`; `cell_enterable` — full geometric footprint-disc clearance vs `blocksMove` walls
> + ALL footprint cells in the non-GM mask + center-step; `astar_leg` — king-moves, 4 diagonal
> rules, 5-10-5 parity tracked in the `(cell,parity)` node and carried across waypoint legs,
> admissible+consistent heuristics, stale-pop skip, `MAX_PATH_NODES`/`MAX_WAYPOINTS`/
> `MAX_FOOTPRINT_CELLS` fail-closed bounds; `find` — validation, search window AABB+8-cell
> margin, parity carry across legs, cost sum, cell-center output). `SceneEcs::pathfind` reuses
> the SAME `visible_cells` mask as the M10e-4 movement gate (spec §13 — never fork the per-cell
> visibility decision; route ⊆ gate-allowed by construction); unions `explored`
> (`ExploredSet::iter`) for `revealed`; GM unconstrained; empty non-GM mask ⇒ Unreachable
> (fail-closed). New `move_walls(scene)` accessor (the `blocksMove` segments). `Pathfind`/
> `PathResult`/`PathError` one-shot wire frames (to the requesting connection only; `get_explored`
> fetched off the scene read lock — no lock across await). Client: `WsClient.pathfind` +
> `AppContext.pathfind` correlated-request seam (via `WorldSession` + `Table`); measure-tool
> route mode with path-preview overlay + movement-budget readout; ruler `Grid.distance()` gains
> the `alternating` (5-10-5) rule wired from `resolveSceneSettings(...).diagonalRule` into the
> `Stage GridSpec`. `cost_field` accepted but inert (uniform weight=1; activates in M10g). SDD-
> executed (11 tasks, per-task two-reviewer gate + whole-branch buddy-check CONVERGED PASS, zero
> Critical/Important); merged --no-ff to LOCAL main.
> Plan: `docs/superpowers/plans/2026-06-25-m10e-6-grid-pathfinder.md`.
> Spec: `docs/superpowers/specs/2026-06-25-m10e-6-grid-pathfinder-design.md`.
>
> **M10e-5 REDIRECTED → server-authoritative movement model.** The M10e-5 animation engine was
> built (duration/easing/interruptible `TokenAnimator`, Stage config wiring — KEPT), but its
> optimistic client-chained route-commit was DROPPED: a buddy-check exposed that optimistic
> prediction of *gated* moves rubber-bands, so the model was redirected to **server-authoritative
> gated moves** (request-only, server-executed, atomic state, moving-lock, vision-gated,
> region-arrestable). Decomposed **M1** (server move execution + mover-only render-path) → **M2**
> (observer render-path + continuous client vision) → **M3** (vision-gated pathfinder + region
> hook). Spec: `docs/superpowers/specs/2026-06-25-server-authoritative-movement-design.md`.
>
> **M1 DONE** (branch `m10e-5-movement-animation`, commits `98bf191..15076ca`, all green, NOT
> pushed/merged — push gate = full M10): `MoveRequest`/`MoveExecuted`/`MoveError` protocol; pure
> the `move_exec` module's executor (per-step walls + vision-mask + region-arrest hook; §13 per-cell
> mask-parity with the `publish` gate, no fork; stricter on path-shape via king-step adjacency;
> new `token_position` + `resolved_animation_speed`); `commit_ops_locked` (gate-free `publish`
> tail) + `Room::execute_move` (`publish_guard` held across the whole validate→commit = atomic;
> Revealed = `visible_cells ∪ explored`; `moving` lazy-expiry lock; OCC pre-image defense-in-depth;
> GM bypasses every gameplay gate (walls, mask, impassable, arrest, footprint) on `execute_move`
> exactly as it always has on `publish`, per M9 §5 — no resource guard is exempted for a GM on
> either path (Phase D-alpha `I1`)); `handle_move_request`
> (mover-only `etx` reply, generic `MoveError` — no geometry leak); client `WsClient.moveRequest` +
> `AppContext.moveRequest` + request-only measure-tool route-commit (the M10e-5 animator drives the
> returned render-path; `collinearRuns` + the `path-runs` module removed). SDD-executed (8 tasks, per-task
> two-reviewer gate + whole-branch buddy-check scoped Tasks 2,3,4 CONVERGED — 1 Critical refuted by
> ground truth, 5 Minors fixed; reviewed skill-update gate PASS).
> Plan: `docs/superpowers/plans/2026-06-25-m1-server-authoritative-move-execution.md`.
>
> **M2 DONE** (branch `m10e-5-movement-animation`, commits `f403ff1..d748219`, all green, NOT
> pushed/merged — push gate = full M10): streamed continuous vision, server-precomputed and
> strictly leak-free. `PosSample`/`VisionSample`/`ServerMsg::MoveStream` protocol (ts-rs + Zod
> mirror); the `move_stream` module's pure path sampler (`sample_path`, arc-length parameterization,
> `MAX_VISION_SAMPLES`=96 shared cap); `SceneEcs::player_vision_inputs`/`VisionMoveInputs::polygons_at`
> (mover vision trajectory — full-wall-set raycast per path sample, reusing `sight_walls` +
> `vision::visibility_polygon`, no new vision model); `egress_loop`'s dedicated `MoveStream`
> branch (`clip_move_stream`/`observer_vision_polys_for_scene`) — THE secrecy boundary: mover gets
> the full trajectory + `mover_vision`, an observer gets only the samples their OWN authoritative
> vision admits with `mover_vision` nulled, a wholly-occluded move is suppressed (zero frames, not
> an empty-`samples` frame); client `WsClient.onMoveStream` broadcast-driven playback (`MoveExecuted`
> fully retired) + `TokenAnimator.animateSamples` (time-synced tween, gap/occlusion detection,
> catch-up) + engine `visionSweeps` fog-sweep (snap, then the `fog-blend` module's `setVisibilityBlend`
> render-texture cross-fade) + `worldSession`'s active-scene filter on `onMoveStream` (cross-scene
> leak guard). SDD-executed (8 tasks, per-task two-reviewer gate; reviewed skill-update gate DONE:
> scene-rendering, realtime-sync, client-shell). Whole-branch buddy-check (2 independent blind
> opus reviewers) CONVERGED: no-leak/§13-parity/no-lock-across-await/determinism all confirmed;
> 1 Important (client-side backward-extrapolation on leading-occlusion clips) fixed + reverified.
> Known v1 limitation (by design, not a bug): live
> cross-animation concurrency deferred (`docs/TODO.md`) — a move's per-recipient clip is computed
> once at its execute time, so two simultaneous moves don't reveal each other mid-walk if a
> watcher's vision opens after the clip; reconciles at the stop + next `vision` rebroadcast.
> Follow-on (2026-08-27, spec `docs/superpowers/specs/2026-08-27-move-stream-live-clip-design.md`,
> governed by `ARCHITECTURE.md` §2 invariant 11 — user experience outranks data secrecy): closes
> the observer's-own-move half of that limitation by clipping each concurrent `MoveStream` sample
> against the recipient's own in-flight `mover_vision` timeline and re-emitting in-flight streams
> when the recipient's own move starts.
> Plan: `docs/superpowers/plans/2026-06-25-m2-streamed-continuous-vision.md`.
> Spec: `docs/superpowers/specs/2026-06-25-m2-streamed-continuous-vision-design.md`.
>
> **M3 DONE** (branch `m10e-5-movement-animation`, commits `7043419..fb8b7dd`): closes buddy-check
> P1 at the root by making the M10e-6 grid-A* router's vision-mask predicate a superset of the M1
> move executor's — `cell_enterable` now unions `movement::supercover_cells(from, to, cell)` (the
> same primitive `move_exec`/`Room::publish` use per step, including diagonal
> corner-flankers) into its mask check alongside the existing footprint-disc test, and fails closed
> on a degenerate/over-cap `None` result exactly like the gate. Restores `route ⊆ gate-allowed` for
> the sub-0.5-cell-footprint diagonal case the P1 buddy-check exposed. Also adds a same-shaped inert
> region-arrest hook (`fn region_arrests(_to: Cell) -> bool { false }`) to the router, mirroring
> `move_exec`'s M1 stub, so M10g wires real region data into one hook shape in both places
> instead of discovering the router needs one later. Plan-level buddy-check (two reviewers, PHASE
> = spec) converged after one round (1 Important + 3 Minor folded into the plan before execution).
> Task 1 (the mask-parity fix) was itself pre-authorized for a per-task buddy check (two reviewers,
> PHASE = code); one Important/Minor-disputed finding (a doc comment briefly overclaiming the
> region hook as already wired) was fixed and reverified. Task 2 (the region stub) passed a normal
> two-reviewer pass clean. A final whole-checkpoint review (opus spec-lens + code-lens over the
> full M3 diff) found zero further issues. Plan:
> `docs/superpowers/plans/2026-07-01-m3-vision-gated-pathfinder.md`.
> Spec: `docs/superpowers/specs/2026-07-01-m3-vision-gated-pathfinder-design.md`.
>
> **M10e status: e-1 through e-6 DONE; the M10e-5 server-authoritative-movement redirect (M1 + M2 +
> M3) is fully DONE.**
>
> **M10g DONE** (merged --no-ff to LOCAL main `ba1dfcf`, NOT pushed — push gate = full M10) —
> weighted/impassable/hazard-arrest regions, **grid engine only**. Spec:
> `superpowers/specs/2026-07-01-m10g-regions-design.md`. Shipped: three behaviors (`terrain`
> per-cell cost multiplier / `impassable` / `arrest` stop-on-enter); per-region secrecy via
> envelope permission tiers (secret regions absent from a player's router/budget field, sprung by
> `move_exec`; `permissions.default="none"` drops a secret region's whole Create op at egress, not
> just a `/system` field-null — a Critical caught + fixed in the final whole-branch review);
> vector-shape authoring (rect/circle/polygon, rasterized to cells); precedence+MAX overlap
> compose; honest arrest preview (`PathResult.arrested` truncation); GM region-authoring tool +
> `RegionView` render layer. Lit up the planted inert `region_arrests()` hooks in
> the `move_exec` and `pathfinding` modules as a matched pair. No new crate (cargo-bloat
> untouched). SDD-executed (13 tasks, per-task two-reviewer gate incl. 4 buddy-checked tasks +
> whole-branch review). **Three items EXPLICITLY DEFERRED from M10g and homed below so they are not
> lost:** (a) Polyanya/navmesh cost-layers → **M10f-4**; (b) per-actor/faction movement exemptions →
> **Phase 2 vision/lighting/movement completion**; (c) mechanical/trigger effects on arrest →
> **Phase 2 trigger regions**.
>
> **M10f (continuous/navmesh movement) SPEC'D (design approved 2026-07-02)** — the M10e-5
> server-authoritative movement redirect (M1/M2/M3) made M10f bigger than the original "adopt
> `vleue/polyanya`" line item: the whole movement stack (router + gated execution + streamed
> vision) is grid-cell-based end to end, so continuous movement needs its own decomposition, not a
> second router bolted on. Spec: `superpowers/specs/2026-07-02-m10f-continuous-navmesh-movement-
> design.md`. Locked: full continuous stack, decomposed not descoped; **cell-sampled gate** — the
> polyanya router's any-angle polyline is arc-length-sampled and gated against the SAME
> `visible_cells` cell mask grid movement uses (§13 never-fork preserved; continuous changes
> geometry/distance-metric only, never the secrecy decision); **one unified sampled executor** —
> `move_exec`'s king-step walk generalizes to an arc-length-sampled polyline walk so grid A* and
> polyanya share one gate/region/arrest/commit path (grid = the ≤1-cell-apart special case);
> **explicit scene bounds primitive** (a navmesh needs a bounded triangulation region; grid A* never
> did). Decomposed **M10f-0 → M10f-4**; region cost-layers (deferred from M10g above) land in
> **M10f-4**.
>
> **M10f-0 DONE** (branch `m10f-0-scene-bounds`, commits `7afd610..2401783`, all green, NOT
> merged/pushed — merge gate = full M10f) — scene bounds primitive: `scene.system.bounds
> {width,height}` (grid units), mirrored client (the `scene-docs` module's `SceneDimensions`/
> `DEFAULT_SCENE_BOUNDS`, deep-frozen) + server (`ResolvedScene.bounds`/
> `DEFAULT_SCENE_BOUNDS_UNITS`), both fail-closed to a `100×100` grid-unit default (non-finite or
> ≤0-on-either-axis never produces a degenerate rectangle); per-scene only, no world-settings layer,
> deliberately NOT content-derived (rejected at design time: edge-drag re-mesh churn, ill-defined
> for open scenes); GM width/height authoring control in `module-game-settings`. SDD-executed (3
> tasks, per-task two-reviewer gate — Task 1 had one Important fixed [`DEFAULT_SCENE_BOUNDS` not
> deep-frozen, a shared-mutation risk via the fail-closed fallback's shared reference]; Task 3 found
> + fixed an incidental Task-1-left-behind `@shadowcat/core` barrel-export gap, precedent-matched to
> the M10g region export gap). Whole-branch review: Ready to merge, zero Critical/Important.
> **Unblocks** (but does not itself implement) the M10e-2 edge-projected-environment-light
> deviation — that implementation stays homed to M12 (logged `docs/TODO.md`). Reviewed
> skill-update gate: `shadowcat-codebase-scene-rendering` updated + confirmed ACCURATE.
>
> **M10f-1 DONE** (branch `m10f-1-movement-model-dispatch`, commits `008e8e2..080de7f`, all green,
> merged --no-ff to LOCAL main — merge gate = full M10f) — `movementModel` scene axis
> (`grid-stepped` default, `continuous` opt-in; server `MovementModel`/`parse_movement_model` +
> client `MovementModel` type, world-default + per-scene override, resolved exactly like
> `movement_restriction`, fail-closed to `grid-stepped`) + a headless `polyanya`-navmesh router
> dispatched alongside the existing grid A*. New `navmesh` module: `build_navmesh` (bounds +
> `blocksMove`-wall footprint-inflated obstacles, `geo::Buffer` + `polyanya::Triangulation`),
> `navmesh_find` (any-angle multi-leg routing, Euclidean cost), `clip_to_visible_mask` (the
> security-critical fog-safe + wall-safe route-preview post-filter — arc-length-samples the route
> and truncates at the first sample that leaves the requester's `visible_cells` mask OR whose chord
> crosses a wall; reuses the SAME mask `SceneEcs::pathfind` builds once and shares across both
> engines — never forked, generalizing the M10e-6 §13 invariant to a second routing engine).
> Per-`(scene, quantized footprint radius)` memoized navmesh cache on `SceneEcs`
> (`std::sync::Mutex`+`Arc`, invalidated wholesale on any `wall`/`scene` document mutation via
> `apply_op`). New deps: `polyanya` (headless CDT-backed any-angle navmesh, default-features off),
> `geo` (pinned to polyanya's own copy), `glam` (direct dep for `Vec2`, required even though
> polyanya pulls it transitively) — binary-size delta ~0.94 MiB, well under the 60 MiB CI budget.
> **Preview-only checkpoint, by design:** continuous scenes get the router + an honest fog-safe
> route preview + Euclidean budget; committing (executing) a continuous-scene move is explicitly
> disabled client-side (`commitRoute` gate, checked via
> `resolveSceneSettings`) — no grid-snap fallback — since continuous move *execution* is a later
> checkpoint (M10f-2/3). SDD-executed (10 tasks; Tasks 4/5/6/7 buddy-checked per the plan's
> pre-authorization, Tasks 1-3/8-10 the standard two-reviewer gate). **Buddy-checking found and
> fixed 6 distinct Critical/Important defects**, all independently re-confirmed resolved: three
> separate `f64→f32` cast-saturation panics inside `spade`'s triangulation (unbounded `bounds`/
> `cell`, then unbounded `footprint_scene`, each requiring its own fix round after the prior round's
> guard proved incomplete) closed by a `MAX_NAVMESH_COORD` bound now covering every coordinate
> surface that reaches a narrowing cast in the module; a **silent fail-open** where a wall obstacle
> could vanish from the mesh entirely under ordinary-looking inputs (a `geo`/`i_overlay` fixed-point
> quantization collapse, verified by both empirical worktree reproduction and independent
> source-level derivation — arguably more severe than a panic, since it is invisible) closed by
> treating an empty Minkowski-buffer result for a well-formed wall as a hard build failure; a
> `NaN`/negative-radius navmesh-cache-key collision letting a degenerate footprint radius silently
> return an already-cached valid mesh, closed by validating before the cache lookup rather than
> after; and a grid/continuous engine-parity gap where routing to your own current position
> succeeded on grid-stepped scenes but failed as `Unreachable` on continuous ones, closed via a
> `raw_was_trivial` flag distinguishing a genuine zero-cost success from a real mask/wall rejection.
> The plan document itself was buddy-checked BEFORE execution began (PHASE=spec), catching an
> exact-f64-bits cache-key-quantization design flaw and a missing DoS-bound requirement before any
> code was written. Final whole-branch review (opus, two-reviewer): clean integration, no
> cross-task regressions, all per-task fixes intact in the assembled tree; one Minor (a
> system-level test gap on the non-GM continuous secrecy path — closed with a dedicated
> `pathfind`-level test proving the real `visible_cells` mask reaches `clip_to_visible_mask` through
> the full dispatch chain, not just a hand-built mask in a unit test). Reviewed skill-update gate:
> `shadowcat-codebase-scene-rendering` updated + confirmed ACCURATE (one round of Minor
> corrections applied: an invariant promoted from prose to a top-level Hard Invariants entry, an
> unverifiable buddy-check round-count claim softened).
>
> **M10f-2 DONE** (branch `m10f-2-unified-movement-executor`, commits `a343fd0..53335eb`, all
> green, merged --no-ff to LOCAL main — merge gate = full M10f) — unifies the movement executor:
> `move_exec` refactored from a king-step-per-authored-cell walk onto a new pure `gate_walk`
> primitive that subdivides ANY polyline (grid A* cell-centers or any-angle continuous vertices)
> into a dense walk where consecutive samples are ≤1 cell apart, preserving already-≤1-cell input
> EXACTLY — identity on grid input, which is what makes grid-parity a property of the code shape
> rather than something proven only by testing. The per-step gate (wall → vision-mask → region)
> now runs over this dense walk instead of the raw authored path; region/cost checks are keyed on
> CELL-ENTRY TRANSITIONS (not per dense sample) to match the pre-refactor per-step accrual exactly
> on grid input. The old king-step adjacency guard (reject any >1-cell authored jump outright) is
> REMOVED — a >1-cell jump is now subdivided and gated per cell instead, exactly as if the client
> had sent the explicit intermediate waypoints (no new capability). The DoS bound moves from an
> authored-vertex-count cap (`MAX_MOVE_PATH=256`) to a gate-walk-sample-count cap
> (`MAX_GATE_WALK_SAMPLES=4096`) plus a coordinate-magnitude bound (`MAX_GATE_WALK_COORD=1e9`).
> `Room::execute_move` required **zero code changes** throughout — the caller seam is unchanged,
> proven by its full existing test suite staying green across all 6 tasks. SDD-executed (6 tasks;
> Tasks 1, 3, 4, 5 buddy-checked per the plan's pre-authorization, Task 2/6 the standard
> two-reviewer gate, plus a mandatory whole-branch buddy-check before the final task).
> **Buddy-checking found and fixed 2 distinct real defects in Task 1's `gate_walk` primitive**,
> both independently re-confirmed resolved: a zero-tolerance floating-point comparison
> (`cheby <= cell`) that spuriously subdivided a true 1-cell grid step for non-round GM-configured
> cell sizes (empirically reproduced: 1087/2000 spurious subdivisions at `cell=33.33`), closed by a
> magnitude-scaled tolerance matching `supercover_cells`'s existing 64-ULP convention; and a
> **second-order defect the first fix itself introduced** — the magnitude-scaled tolerance grew
> unbounded with coordinate magnitude and, at extreme-but-reachable magnitudes (~3.5e13+, within
> `MAX_NAVMESH_COORD=1e15`'s own legitimate-input band), could silently misclassify a
> genuinely-multi-cell segment as a single identity step — a silent gate-skip — closed by the new
> `MAX_GATE_WALK_COORD=1e9` bound (~35,000x margin below the crossover). Task 3's refactor buddy
> check found zero functional defects, only 3 doc-only Minors (one requiring a real severity
> debate that converged after both reviewers independently re-verified against ground truth). The
> mandatory whole-branch buddy-check (opus, two-reviewer) independently confirmed all 4 directed
> risks safe with real margin (grid-input identity, cell-entry-dedup re-entry correctness, the
> `render_path` reconstruction's edge cases, and the `TooLong` redefinition's DoS coverage) —
> CONVERGED PASS, zero Critical/Important. **A genuinely valuable process catch during Task 6:**
> the differential parity test's hand-derived literal for one scenario (a diagonal 3-step king
> path) was wrong — root-caused to a real, pre-existing `supercover_cells` corner-drift (a
> diagonal leg whose both endpoints sit exactly on 4-way grid intersections drives the
> Amanatides-Woo corner-crossing branch to fire repeatedly and drift away from the target cell
> before failing closed) — the implementer correctly halted rather than silently "fixing" the
> literal, and the dispatcher + both Task 6 reviewers independently re-derived the same correction
> from the actual geometry. Fail-closed, non-security, logged to `docs/TODO.md`. Reviewed
> skill-update gate: `shadowcat-codebase-scene-rendering` updated + confirmed ACCURATE.
>
> **M10f-3 DONE** (branch `m10f-3-continuous-execution-snap-toggle`, commits `eb2cea9..f6571ca`,
> all green, merge gate = full M10f) — a client-weighted checkpoint: unlocks server-authoritative
> continuous (any-angle) movement execution and adds an independent scene-level `snapToGrid`
> authoring axis. **The server needed ZERO production code changes** — `Room::execute_move`,
> `move_exec::execute_move`/`gate_walk`, `move_stream::sample_path`, and the M2 `clip_move_stream`
> egress clip have had NO `movementModel` branch anywhere since M10f-2, so the entire move-
> execution/streaming/secrecy-clip path already gated, executed, and clipped any polyline (grid or
> any-angle) correctly. The only thing blocking continuous execution was a client-side refusal:
> `commitRoute` removed its M10f-1 preview-only early-return, so committing
> a route now proceeds identically for grid-stepped and continuous scenes. M10f-3's own server work
> is therefore TEST-ONLY (Tasks 7-9): new `Room::execute_move`/`sample_path`/`clip_move_stream`
> coverage empirically proving the already-engine-agnostic path handles any-angle geometry. New
> **`snapToGrid`** scene axis (the `scene-docs` module, opaque `system`-body JSON, no ts-rs type): a
> `resolveSceneSettings`-derived default keyed off `movementModel` (`false` for continuous, `true`
> otherwise, unless explicitly overridden in either direction — nullish-coalescing, never a truthy
> check), enforced at a SINGLE chokepoint (`RenderEngine.snap`, gated by a new
> `SceneToolHost.setSnapEnabled` seam forwarded through `SceneInteractionBridge` and pushed
> unconditionally from `Stage`'s existing per-pass scene-settings effect) that every scene
> tool inherits automatically via `ctx.scene.snap`; authored via a new GM-only tool-rail toggle
> button. SDD-executed (9 tasks; Tasks 6-9 buddy-checked per the plan's pre-authorization, Tasks
> 1-5 the standard two-reviewer gate, plus a mandatory whole-branch buddy-check before merge).
> **Task 5 review caught a real Critical**: the tool-rail toggle hardcoded `old: null` in its
> dispatched scene-doc update, so the server's field-level optimistic-concurrency check
> (`Repository::apply_intent`) rejected every click after the first (the actual stored value is no
> longer `null`/absent once written once) — the toggle silently stopped working after one use per
> scene per session; fixed by reading the RAW stored value for `old` (mirroring the existing
> `sendMoves` convention), with a new regression test confirmed genuinely discriminating (would
> have failed pre-fix) by the reviewer. The SAME pre-existing bug shape was found (not introduced)
> in `GameSettingsPanel`/`FactionsPanel`/`ConditionsPanel` — logged to `docs/TODO.md` rather than
> fixed (out of scope), per this project's bug/TODO segregation discipline. **Buddy-checking on
> Tasks 6-9 was genuinely valuable, not rubber-stamped:** Task 6's reviewers independently verified
> the central safety claim (no `movementModel` branch anywhere in the execution chain) directly
> against server source rather than trusting the diff, and both independently found a distinct
> stale-doc Minor the other missed (both conceded + fixed). Task 7's brief itself assumed the
> wrong server behavior (`Err(Forbidden)` for a cell-gate rejection) — the implementer discovered
> `execute_move` actually TRUNCATES (never errors) for a wall/mask/region violation, matching the
> same class of "brief literal wrong, halt and verify against real geometry" precedent as M10f-2
> Task 6; both reviewers independently re-verified this from source and confirmed the rewritten
> test is a faithful, non-weakened proof, then jointly caught and fixed a stale "Forbidden" wording
> bug surviving in TWO approved design docs. Task 8's buddy check caught a genuinely load-bearing
> gap: the test asserted only angle-independent properties (monotonic time, trivial boundary
> positions) and never checked any INTERIOR sample's position, so it would not have caught a real
> diagonal-interpolation bug; one reviewer's specific supporting claim (a differing binary-search
> branch pattern between the new and sibling tests) was directly disproven by the other via
> simulation before the fix was scoped, then BOTH reviewers independently re-derived the fix's hand-
> computed interior-sample arithmetic from scratch and matched it bit-for-bit. Task 9's buddy check
> caught the sibling-parity gap for `duration_ms` (disagreed on severity, agreed on the fix
> regardless) plus converged 4 other Minors to no-action after real geometric re-derivation. The
> mandatory whole-branch buddy-check (opus, two-reviewer) traced all 3 directed risks against
> actual current source and confirmed clean — CONVERGED PASS, zero Critical/Important code defects
> — with one Agreed Minor (non-GM invisibility of the snap toggle untested) whose OWN proposed
> naive fix was caught as vacuous mid-debate (the existing non-GM test's fixture has no active
> scene, so a different gate already hides the button regardless of the `isGm` check) and correctly
> replaced with a genuinely isolating test before the fix was dispatched. Deviation from parent
> spec §9 recorded: §9 tied "no snap" to `movementModel`; this checkpoint supersedes that with an
> independent scene-level toggle (the derived default preserves §9's original intent). Reviewed
> skill-update gate: `shadowcat-codebase-scene-rendering` updated (the `snapToGrid` axis + the
> `RenderEngine.snap`/`setSnapEnabled` chokepoint + the raw-stored-value `old` convention) +
> confirmed ACCURATE.
>
> **M10f-4 DONE** (branch `m10f-4-regions-on-navmesh`, commits `c20cffa..47419c3`, all green —
> merge gate = full M10f) — **final checkpoint of the M10f milestone; M10f is now COMPLETE.** Wires
> the M10g region behaviors (terrain/impassable/arrest) into the continuous engine, correcting the
> original two-cost-backend assumption (M10-tokens §10.2/§10.3/§10.5, parent M10f spec §7): the
> M10g per-requester `region_field(scene, viewer)` cell field is the **single weighting authority
> for both engines** — polyanya 0.16.1 cannot bias a route by graded terrain cost
> (crate-source-verified, not README-derived; the only cost-affecting knob, `detailed-layers`'
> `Layer.scale`, is off in this build and semantically wrong as a per-unit multiplier anyway), so
> the "terrain → polyanya cost-layer (Split-Mesh)" plan is struck as infeasible, not deferred.
> `SceneEcs::pathfind`'s `Continuous` branch now computes the per-requester
> `region_field` once and dispatches on the new `RegionField::has_terrain_or_impassable()`
> predicate: **terrain/impassable present** → the existing `pathfinding::find`
> forced to `DiagonalRule::Euclidean` (continuous base metric; only cell topology + the terrain
> multiplier come from the grid), cost converted from CELLS to SCENE UNITS (`× cell`, matching the
> polyanya path's unit contract), then **cost-guarded LOS smoothing** (`navmesh::los_smooth`, new)
> restores any-angle geometry — a span straightens only when every entered cell is in-mask, not
> impassable/arrest/weighted-terrain, and crossed by no wall, with the single grid step always kept
> unconditionally so progress is guaranteed; **otherwise** the unchanged pure-polyanya route (M10f-1)
> now also passed through `navmesh::truncate_at_arrest` (new), an arrest post-filter using
> cell-ENTRY-TRANSITION detection (not raw per-sample checking — the start cell is never a trigger),
> mirroring `find`'s own arrest truncation for the walls-only path. The `GridStepped` branch is
> completely untouched (verified byte-for-byte by a dedicated regression test throughout).
> `move_exec::execute_move` required **zero production changes** — proven, not merely asserted, by
> Task 5's tests: it has cell-sampled the region field for any polyline (grid or any-angle) since
> M10f-2/3, so the weighted+smoothed continuous route feeds the same executor unchanged. Secrecy is
> fully inherited (zero new machinery, per spec §8): the per-requester `region_field` feeds BOTH the
> dispatch predicate and the weighted search/arrest-filter, so a secret region never influences a
> non-GM's route/cost; the authoritative field (`move_exec` always reads `viewer: None`) springs it
> at execution regardless of what the requester's preview showed. `MoveStream.cost` stays
> trusted-only (`Some` for mover/GM, `None` for a clipped observer) — verified engine-agnostic by
> Task 5, extending the M10g whole-move-scalar invariant to the continuous path. SDD-executed (6
> tasks: 5 code/test tasks + this docs task; no buddy-checked tasks pre-authorized at the plan level
> for this checkpoint — see the separate mandatory whole-branch buddy-check before merge). **A
> load-bearing dispatch-predicate invariant surfaced during Task 4's review:** the dispatch
> predicate `has_terrain_or_impassable()` MUST be evaluated against the PER-REQUESTER field
> (`region_field(scene, Some(user))` for a non-GM), never the authoritative field — this is the
> single mechanism preventing a secret terrain/impassable region from indirectly leaking its
> existence via route-shape or cost even when its own geometry is never disclosed; a future refactor
> that fed the authoritative field into the dispatch predicate while still correctly routing off the
> per-requester field would silently reopen this leak. Reviewed skill-update gate:
> `shadowcat-codebase-scene-rendering` updated + confirmed ACCURATE. **Push gate: full M10** — M10f
> is complete but M10 (which also includes the parallel M10g-adjacent work) is not yet pushed to
> origin; push happens at the M10 milestone boundary, not per-checkpoint.
>
> **M10f (continuous/navmesh movement) COMPLETE** — all five checkpoints (M10f-0 scene bounds,
> M10f-1 movement-model dispatch + polyanya router, M10f-2 unified executor, M10f-3 continuous
> execution + snap toggle, M10f-4 regions on the navmesh) shipped. Both routing engines (grid A*,
> continuous/polyanya) now share one region-weighting authority, one gated executor, and one
> streamed-vision secrecy clip.
>
> **M10h DONE** (branch `m10h-faces-animated`, commits `5214892..a577570`, all green) — **faces +
> animated token visuals; purely client-side, no server/ts-rs change** (the `system`-body visual
> data is opaque client-owned JSON, same convention as `movementModel`/`bounds`/`snapToGrid`).
> Spec: `docs/superpowers/specs/2026-07-03-m10h-faces-animated-design.md`. Replaces the old flat
> `ActorVisual` with a discriminated union: `RenderVisual = {kind:"image", asset} | {kind:"animated",
> source: AnimatedSource, fps, loop}` (the two kinds the render layer ever draws); `FaceVisual =
> RenderVisual` (a face is never itself nested `{kind:"faces"}` — no faces-of-faces); `TokenVisual
> = RenderVisual | {kind:"faces", faces, default, faceMap?}` (`default` is required, no `?`); new
> per-token `token.system.face?`
> active-face selector (token-local, not part of `overrides` — selects INTO the actor's faces map
> rather than overriding actor data). New render-boundary resolver `resolveTokenVisual(token,
> store, eff?)` (sibling to `resolveTokenActor`/`resolveTokenBox`/`resolveConditions`) applies
> precedence manual `token.system.face` > first `faceMap` match against the token's raw
> `conditions[]` (array order) > `default` > first key, and fails closed (`null`) on an empty
> `faces` map, a malformed `AnimatedSource`, or a resolved kind outside `image`/`animated`. New
> pure `computeAnimatedFrame` (in its own `token-animation` module, mirroring the `fog-blend`
> module's extraction precedent — the `pixi-backend` module has no jsdom GL context) drives tick-based `AnimatedSprite`
> playback via the new `DisplayBackend.tickTokenAnimations(dtMs)` seam, called from
> `TokenView.tick` alongside the existing tween ticker. `TokenNodeSpec.visual` becomes a
> discriminated union (`{kind:"image",url} | {kind:"animated",source: ResolvedAnimatedSource,fps,
> loop}`), asset ids resolved to URLs by `TokenView.toSpec`'s `resolveSource` via `AssetResolver`.
> `PixiBackend` migrated from a bare `Sprite`-per-token + three separately-tracked sibling Maps to
> a `Map<string,TokenNode>` Container structure (`container` outer/non-rotating, holds upright
> badges directly; `visualContainer` inner, rotates the art + border together). **Real bug found +
> fixed in review:** the async texture/frame-load completion guards originally checked only
> `sourceKey` string equality, unsafe once `replaceVisualChild` could recreate a token's visual
> object multiple times in rapid succession (an A→B→A visual-cycling scenario could let a stale
> promise write into an already-`.destroy()`'d Pixi object) — fixed by also requiring object
> identity (`node.visual === sprite`), now a load-bearing invariant for this async-completion
> pattern generally. Authoring UI in `ActorsPanel`: a visual-kind editor (image/faces/
> animated) in the actor-creation form with full per-face-row/name-uniqueness/`defaultFace`
> validation, plus a separate per-token face-swap palette (reading raw `token.system.face` for
> `old`, mirroring the M10f-3 `snapToGrid` raw-`old` convention). A Playwright e2e test proves an
> animated (frame-list) actor authors and places on canvas without error; `stage.spec.ts` (the
> relevant token/scene-tools e2e coverage) totals 8 tests (7 pre-existing + 1 new), all passing,
> confirming the Container migration didn't regress prior scene-tools/token behavior (the full
> e2e directory across all spec files totals 10). SDD-executed (9 code/test tasks + this docs
> task). Reviewed skill-update gate: `shadowcat-codebase-actors-tokens` +
> `shadowcat-codebase-scene-rendering` updated; `shadowcat-spec-reviewer` found and this fix
> corrected 3 real drifts (`RenderVisual`'s image variant missing its `asset` field name,
> `TokenVisual`'s `faces.default` wrongly marked optional, and this entry's premature "confirmed
> ACCURATE" claim predating the actual review) before confirming ACCURATE. **M10h merged --no-ff
> and PUSHED to origin/main (`50df79f`, 2026-07-04, by explicit user override of the standing
> full-M10 push gate).**
>
> **M10 CONCLUDED here (2026-07-04, user decision): the two remaining visual-polish checkpoints —
> M10i (`generated` parametric token visual) and M10j (`fx` + emotes) — are DEFERRED to Phase 2
> (token enrichment), not built. Their seams already exist and need no preparatory code:** the
> `RenderVisual` discriminated union is additive and fails closed on unknown kinds, so a future
> `{kind:"generated"}` is forward-compatible (`resolveTokenVisual` renders nothing rather than
> crashing on an old client); every token has been a Pixi `Container` (`node.visualContainer`)
> since M10h, so a per-token `.filters` attach point is one additive method beyond the existing
> per-layer `addLayerFilter` (`fx`); and the `broadcast_aux`/`ScenePing` aux-frame pattern is the
> direct template for a new transient `emote` frame (emotes). **Note on `generated`'s intended
> meaning** (user-clarified at deferral time): a *compositor that frames existing actor art into a
> token* — decorative border + shape-crop + background, distinct from the dynamic faction ring —
> NOT the parent spec's literal "shapes/initials for artless actors" reading.
- Actor-linked tokens; shapes; instanced / unique modes; A* pathfinding with waypoints; status conditions; factions.
- Realizes the token-visual architecture seeded in M8 on top of M8d's sprite/tween/ticker
  foundation: **multi-face + animated visuals SHIPPED** (M10h); **procedurally-generated visuals,
  per-token fx, and emotes DEFERRED to Phase 2** (seams in place).

### M11 · Dice + chat
Two subsystems (dice → chat; chat's roll integration depends on dice). Specs:
[`superpowers/specs/2026-07-03-m11-dice-engine-design.md`](superpowers/specs/2026-07-03-m11-dice-engine-design.md)
+ [`superpowers/specs/2026-07-03-m11-chat-system-design.md`](superpowers/specs/2026-07-03-m11-chat-system-design.md).
Decomposed **M11a–d**:
> **M11a DONE** (branch `m11-dice-and-chat`, 11 SDD tasks + a codebase-skill gate, all green) —
> the pure-Rust dice engine at `src/server/src/dice/`: hand-rolled seeded-noise RNG (SplitMix64,
> no `rand` dependency — user preference for determinism-by-construction), `RollSpec`/`Expr` AST,
> `roll`/`evaluate`/`recalculate`, Sum + SuccessCount modes, and a recursive-descent notation
> parser (`4d6kh3+2` style). **Purely additive, zero server/ws/data coupling** — no wire frames,
> no ts-rs bindings (M11a/b stay pure; wire integration is M11d). **3 pre-approved buddy-checks
> (Tasks 4/6/10) each found and fixed real Critical/Important bugs** — this milestone is further
> evidence that pre-authorizing buddy-check on dense pipeline/algorithmic-core code pays for
> itself: Task 4 (group pipeline) caught an outer-loop explosion double-trigger causing unbounded
> dice growth (empirically reproduced at 41GB memory) + a Penetrate retrigger-on-decremented-value
> bug that silently truncated Penetrate chains to length 1 + a `kept`-flag bypass letting a
> Drop-then-Reroll sequence mutate an already-dropped die; Task 6 (`group_index` Sum-mode fold)
> caught two test-coverage gaps on the plan's own flagged "group-boundary reconstruction is the
> correctness core" risk (a commutative-op multi-group test that couldn't detect a mis-assignment;
> missing coverage for `group_index` propagating through exploded/penetrated children); Task 10
> (`recalculate`, "the highest-consequence correctness path in M11a") confirmed the
> untouched-sibling-derived-tail-changes-across-recalc behavior was correctly designed per the
> approved plan but had ZERO test coverage, closed with 3 pinning tests. Two more Important bugs
> caught in single-reviewer passes: Task 8's lexer didn't lex uppercase `D` as the dice operator
> (case-inconsistent with the rest of the lexer) and had an unenforced (accidentally-safe)
> ASCII-only assumption; Task 9's parser silently overwrote a duplicate `cs`/`cf` success rule
> instead of erroring. **Mandatory whole-branch final review: Approved, zero Critical/Important**
> — confirmed all six fix rounds compose correctly through the single shared `resolve_group` entry
> point (used by both `roll` and `recalculate`'s `rederive`), full `dice::` suite green (51 tests),
> pure-library/determinism invariants held, and the plan's M11b deferrals (expertise DP, crit
> events, Tiered mode, labeled/custom-face dice, `direction`) are genuinely absent, not
> half-built. New `shadowcat-codebase-dice` skill created + confirmed ACCURATE by
> `shadowcat-spec-reviewer`. **M11a — Dice engine core:** server-authoritative Rust evaluator over a declarative struct-canonical `RollSpec`; seeded-noise RNG (deterministic, no `rand`); rpg-dice-roller-superset notation; Sum + SuccessCount modes; `roll`/`evaluate`/`recalculate`; pure library (tests only). Plan: [`superpowers/plans/2026-07-03-m11a-dice-engine-core.md`](superpowers/plans/2026-07-03-m11a-dice-engine-core.md).
- **M11b — System rules**, decomposed into checkpoints:
  > **M11b-1 DONE** (branch `m11-dice-and-chat`) — globals + shared classification + crit events:
  > `direction: Direction` (`HighWins`/`LowWins`) global flip on `RollSpec`; `Mode` made
  > data-carrying (`Total(TotalConfig) | SuccessCount(SuccessConfig)`, unifying Sum and Tiered into
  > one mode with an optional custom ladder); the shared `eval::classify::{classify,
  > oriented_margin}` layer used by both modes (`oriented_margin` Total-only, SuccessCount's margin
  > deliberately not direction-flipped); crit events (`eval::crit::score_die`, net-success
  > clamp-at-zero unless `allow_negative`, counters as a separate output from successes,
  > overlapping crit-success/crit-fail intentionally both-fireable); unified `t<N>` notation +
  > ambient `ParseContext` (mode/direction-derived comparator). Plan:
  > [`superpowers/plans/2026-07-04-m11b-1-globals-classification-crit.md`](superpowers/plans/2026-07-04-m11b-1-globals-classification-crit.md).
  > **M11b-2 DONE** (branch `m11b-2-expertise-dp`) — provably-optimal expertise-point DP allocator:
  > `SuccessConfig.expertise: u32` / `DieRecord.expertise: i32`; `eval::expertise::{adjust,
  > die_values, run_dp, allocate}` — a bounded lexicographic knapsack DP (`O(N·E²)`) maximizing the
  > CLAMPED (visible) net successes with a counter-max fallback in the all-failed region, tie-broken
  > deterministically (reversed-lexicographically-smallest allocation, refined during the mandatory
  > buddy-check from the original plan's forced-full-spend characterization), wired into
  > `evaluate_success` as a value-mutating pre-pass before the sealed M11b-1 counting logic;
  > `e<N>` notation (roll-level, mode-lenient — silently discarded under Total, never a parse
  > error). Mandatory brute-force differential oracle (4000-case corpus) proved DP==oracle on both
  > objective value AND exact per-die allocation — no assertion relaxed. Design:
  > [`superpowers/specs/2026-07-04-m11b-2-expertise-dp-design.md`](superpowers/specs/2026-07-04-m11b-2-expertise-dp-design.md).
  > Plan: [`superpowers/plans/2026-07-04-m11b-2-expertise-dp.md`](superpowers/plans/2026-07-04-m11b-2-expertise-dp.md).
  > **M11b-3 DONE** (branch `m11b-3-labeled-custom-face-dice`, 13 SDD tasks + a codebase-skill gate,
  > all green) — labeled dice (`DiceGroup.label`/`DieRecord.label`, propagated through
  > `resolve_group`/exploded children; `RollOutcome::by_label`/`compare_labels`; `[label]` notation,
  > case-preserving, ASCII-printable-except-`]` charset) + custom-face (symbolic) dice
  > (`DieKind::Faces{faces: Vec<Face>}`, `Face{value: Option<i32>, symbols: Vec<Symbol>}`, RNG draws
  > a face INDEX; `DieKind::is_ordered()` gates `resolve_group`'s entire modifier loop fail-closed
  > for any group with an unordered face; `Compound`/`Penetrate` explode restricted to `Numeric`
  > only, an ordered `Faces` die falls through to Standard-style push) + `SuccessRule`/`CritTrigger`
  > promoted to enums (`Numeric`/`HasSymbol` success rule; `AtLeast`/`HasSymbol` crit trigger,
  > `HasSymbol` direction-insensitive) + unconditional `symbol_counts` + expertise restricted to
  > `Numeric` dice, folding any excluded `Faces` die's fixed contribution into the two-pass
  > clamp-decision threshold. **Mandatory buddy-check (Task 9, reopening the sealed M11b-1
  > crit-scoring path for `CritTrigger`)** converged clean; two more real bugs surfaced and were
  > fixed within their own tasks: Task 6 (Explode retrigger on an ordered `Faces` die must test the
  > die's derived value, not the raw drawn index — the raw-index check would silently misfire
  > whenever face value doesn't track index order), found in the implementer's own self-review and
  > confirmed fixed by both task-scoped reviewers; and Task 11 (expertise's all-failed-region branch
  > check omitted a fixed contribution from an excluded kept `Faces` die, answering a different
  > question than `evaluate_success` would actually score), found by the single-reviewer spec pass.
  > Design:
  > [`superpowers/specs/2026-07-07-m11b-3-labeled-custom-face-dice-design.md`](superpowers/specs/2026-07-07-m11b-3-labeled-custom-face-dice-design.md).
  > Plan: [`superpowers/plans/2026-07-07-m11b-3-labeled-custom-face-dice.md`](superpowers/plans/2026-07-07-m11b-3-labeled-custom-face-dice.md).
  > **M11b is now fully DONE** (M11a + M11b-1 + M11b-2 + M11b-3). `shadowcat-codebase-dice` skill
  > updated for M11b-3, reviewed by `shadowcat-spec-reviewer` per the reviewed skill-update gate.
  Spec: [`superpowers/specs/2026-07-04-m11b-system-rules-design.md`](superpowers/specs/2026-07-04-m11b-system-rules-design.md).
- **M11c — Chat core (headless)**, decomposed into checkpoints:
  > **M11c-1 DONE** (branch `m11c-1-message-model`) — message model + server-authoritative
  > ingest + delivery: a chat message is an ordinary sequenced `Document` (`doc_type: "message"`)
  > riding the existing Event/redaction/search path with zero message-specific plumbing in any of
  > those subsystems. `MessageSystem{channel, user_owner, actor_owner, kind, content}` body;
  > `Segment` content model (`Text`-only in c-1, tagged enum, opaque JSON, deliberately NOT
  > ts-rs-exported — the client mirrors it independently in Zod later, M11d); `ActorOwnerRef`
  > (`Actor`/`TokenInstance`) is the SOLE chat type with a ts-rs binding, carried on the
  > `SendMessage` wire frame. `chat::handle_send_message` → `chat::build_message_doc` →
  > `Room::publish` is the SOLE authoring path for a stored message doc — the client never
  > constructs one, only sends `ClientMsg::SendMessage`; validates empty/`MAX_MESSAGE_CHARS=4096`/
  > a per-user-per-minute flood budget (`PingRateLimiter`) before publishing. Authz is a COUPLED
  > two-chokepoint seam: (1) a Player-baseline `core:create` exemption in `apply_intent`
  > lets a Player create a message doc only when self-owned, made sound ONLY because
  > (2) `chat::ops_target_message` rejects any client-authored `message` Create/Delete at BOTH the
  > WS `Intent` and HTTP `write_ops` ingress boundaries before that exemption is ever reached —
  > weakening either chokepoint alone reopens forgery. A third, independent chokepoint
  > blanket-rejects every client `Update` against a stored `message` doc in `apply_intent`
  > (keyed on the STORED doc_type, since `Update` carries none), even the owning Player's own
  > message — a deliberate placeholder pending c-3's validated edit path. `shadowcat-codebase-chat`
  > skill created + reviewed by `shadowcat-spec-reviewer` per the reviewed skill-update gate.
  > **M11c-2 DONE** (branch `m11c-2-restricted-audience-messaging`) — restricted-audience
  > messaging (whisper + GM-only channel), design widened from a plain whisper allowlist during
  > brainstorming: adds `PermissionSet.gm_role: Option<DocRole>` (default `None`, zero behavior
  > change elsewhere) as the single new permission primitive — `resolve_access`/
  > `resolve_access_world`'s GM short-circuit becomes conditional per-document, reusing the M10g
  > `default: DocRole::None` whole-doc-suppression precedent. A new `chat::Audience` enum
  > (`Public`/`Whisper`/`GmOnly`) maps to `PermissionSet` exactly: `Public` leaves `gm_role: None`
  > (ordinary GM-sees-everything); `Whisper` sets `default: None` + `users` listing only the
  > sender and named recipients, and — the key rule — a whisper excludes the GM by default,
  > included only if a GM is explicitly named as a recipient (no silent GM eavesdrop on a
  > player-to-player whisper); `GmOnly` sets `default: None` + `gm_role: Some(DocRole::Observer)`, which
  > dynamically includes whatever user currently holds the GM role rather than a frozen roster —
  > a GM promotion/demotion immediately grants/revokes backlog access with no re-authoring of past
  > messages. Recipient validation is fail-closed: an unknown/malformed recipient rejects the
  > whole `SendMessage` (via `Repository::member_role`), and a self-recipient cannot downgrade the
  > sender's own `Owner` role. Ten integration tests (`chat_audience.rs`) prove whisper and
  > GM-only-channel visibility on every egress path (broadcast, resync/load, search) including
  > dynamic promotion/demotion, with zero changes needed to any of the four egress call sites.
  > `shadowcat-codebase-chat` and `shadowcat-codebase-documents-permissions` skills updated +
  > reviewed by `shadowcat-spec-reviewer` per the reviewed skill-update gate.
  > **M11c-3 DONE** (branch `m11c-2-restricted-audience-messaging`) — sanitizer + command parser +
  > a validated, sanitizing edit/delete path, replacing c-1's blanket rejection of client Updates
  > to a stored message doc. A new content-sanitization boundary (`chat::sanitize`, `ammonia` +
  > `pulldown-cmark`, one `clean()` call per message) replaces c-1's raw-text-only model; CSS is
  > always stripped, images/hyperlinks/emails are independently toggleable, and a new
  > `Segment::Html` variant carries the sanitized-HTML output (inline formatting/links/images stay
  > inside it rather than getting their own typed segments, avoiding a re-parse of already-clean
  > HTML). A fail-closed per-world `chat-settings` policy doc (`chat::ChatContentPolicy`, all
  > toggles default off) gates which producers run. A pure leading-command parser
  > (`chat::parse_command`) derives `MessageKind` (`/me`/`/em`/`/emote` → Emote; `/roll`/`/r`/
  > `/NdM` → Roll, stored unexecuted; `System` is unreachable from any parse path) and a
  > content-level `/w` whisper target — a second front-door alongside the c-2 wire frame's
  > `audience` field, reconciled through one shared cap/membership validation chokepoint with
  > content taking precedence. New `ClientMsg::EditMessage`/`DeleteMessage` frames add
  > owner-or-GM-authorized editing (re-runs the full sanitize/command pipeline; `audience` is
  > frozen — a `/w` in edited content is rejected, not applied) and soft-tombstone deletion
  > (clears `content`, sets `deleted_at`, doc stays in the sequenced log). The authz seam widens
  > from two coupled chokepoints to four: a new `WriteOrigin` marker
  > (`Client`/`ServerMessageRevision`) threads through `apply_intent`/`Room::publish`; the c-1
  > Update blanket-rejection becomes conditional on `WriteOrigin`, exempting ONLY the edit/delete
  > handlers' own writes (never derivable from a wire frame), which are granted a narrowly scoped
  > `{READ, WRITE_FIELDS}` access rather than re-deriving GM authority from the message's own
  > `gm_role`/`users` fields — re-derivation would incorrectly deny a non-addressed GM moderating a
  > `Whisper`/`GmOnly` message, since GM moderation authority is deliberately audience-independent.
  > **Three mandatory buddy-checks, each finding and fixing real bugs a standard single-pass
  > review missed:** (1) the sanitizer core (Tasks 3-4) — the XSS-payload corpus proved only
  > tag-*removal*, never proved ammonia's attribute/scheme filtering on a tag that actually
  > survives, plus `ammonia_for` never denied protocol-relative URLs, letting a tracking pixel
  > (`<img src="//evil.example/pixel.gif">`) bypass the scheme allowlist entirely against
  > whispered/GM-only messages — both closed with `url_relative(Deny)` + new surviving-tag tests;
  > (2) the coupled authz seam (Tasks 5+7+8+9, reviewed "as a unit" per the seam's own coupling) —
  > `DeleteMessage` shipped with no rate-limit (unlike send/edit, an unbounded write/broadcast/FTS
  > amplification vector), an edit could resurrect a soft-deleted message's content while
  > `deleted_at` stayed set, and the exemption's initial `all: true` grant was narrowed to
  > `{READ, WRITE_FIELDS}` (denying `/permissions`/`/embedded` even for the trusted origin) — all
  > three fixed and re-verified; (3) the reviewed skill-update gate independently confirmed the
  > final skill state (not an earlier pre-fix mental model) against the real merged code. A
  > separate real bug (not buddy-check-caught, found by a task-scoped code reviewer and fixed
  > within Task 6) was a resource-amplification ordering bug in `/w` recipient-cap checking
  > (usernames were resolved via sequential DB round-trips BEFORE the recipient cap was checked).
  > A final whole-branch review additionally caught stale pre-c-1-only doc comments in
  > the `chat` module describing the old three-chokepoint invariant, corrected to the current
  > four-chokepoint state. `shadowcat-codebase-chat` skill updated + reviewed by
  > `shadowcat-spec-reviewer` per the reviewed skill-update gate.
  > Design: [`superpowers/specs/2026-07-09-m11c-3-sanitizer-commands-edit-design.md`](superpowers/specs/2026-07-09-m11c-3-sanitizer-commands-edit-design.md).
  > **M11c-1/c-2/c-3 are DONE**, merged to `main`. **M11c-4 (link-preview fetcher, per the parent
  > chat-core design's §3) has NOT been implemented.** Note: it overlaps with M11d's own listed
  > scope below ("SSRF-guarded server-side link previews") — whether it ships as a standalone c-4
  > checkpoint or folds into M11d's brainstorm is an open scoping question, not yet decided.
  > **M11d (default display modules) is next**, and should resolve that question at its own
  > brainstorm before implementation.
  Design: [`superpowers/specs/2026-07-08-m11c-chat-core-design.md`](superpowers/specs/2026-07-08-m11c-chat-core-design.md).
- **M11d — Default display modules**, decomposed at its brainstorm (2026-07-13) into three
  checkpoints — **M11d-1** (tabbed sidebar + chat display), **M11d-2** (dice→chat wire
  integration), **M11d-3** (SSRF-guarded link previews — this RESOLVES the open M11c-4
  question: the fetcher folds into the M11d cycle as its third checkpoint, not a standalone
  c-4).
  > **M11d-1 DONE** (branch `m11d-1-tabbed-sidebar-chat-display`, executed via SDD — Sonnet
  > implementers, per-task two-reviewer gates, 1 pre-authorized buddy-check on the
  > server-enabler unit) — **the tabbed sidebar + the chat display layer.**
  > Shipped, client: `Contribution.tab` metadata (`{icon, labelKey, gmOnly?}`); ui-kit
  > `TabbedSurface` (vertical icon rail, gmOnly filtering, all-panels-stay-mounted across tab
  > switches AND collapse, 44px targets); **the sidebar as a module** —
  > `@shadowcat/module-sidebar` provides the multi `sidebar` contract (moved out of core-ui)
  > behind a new singleton `sidebar-host` surface, with per-world activeTab persistence into
  > the reserved M7 `ui_state` field; tab metadata on all six panels (chat 0 = default,
  > assets 1, actors 2, factions 3, conditions 4, game-settings 5 gmOnly, settings 6 — the
  > settings module was MISSING from the design table and collided at order 0, caught in
  > review); the chat trio `@shadowcat/module-chat` (host: channel-registry config doc +
  > GM editor, All/channel/GM views, 200-render cap, stick-to-bottom + pill scroll with
  > hidden-tab safety) / `module-chat-composer` (trimmed-length cap, IME guard, no client
  > command parsing) / `module-chat-card` (fail-closed render; the single `{@html}` sink
  > proven to render only ammonia-produced html segments; per-viewer actor names via
  > `resolveTokenActor`; edit/delete affordances); client body mirror, the `chat-docs` module
  > (fail-closed Zod, unknown-segment forward-compat that REFUSES known kinds);
  > `WsClient`/`AppContext.chat` + `uiState` seams. Shipped, server:
  > `MessageSystem.source` (edit prefill; whisper-stripped; CLEARED on delete tombstone),
  > always-on `:shortcode:`→emoji pre-pass in `sanitize`, `list_members` widened to any
  > member (chat name resolution). Review takeaways: the buddy-check on the server enablers
  > converged in 3 rounds (raw `source` in the FTS index adjudicated Minor — pre-existing
  > `channel` precedent — documented at the field); per-task reviews caught and fixed 9
  > Important findings (collapse-unmount, sidebar grid growth cap, default-tab collision,
  > tombstone-vs-real-deletion, pill false-positive, hidden-tab scroll corruption,
  > trimmed-cap mismatch, IME guard, roll-formula-empty-on-enriched-worlds). Also fixed
  > pre-existing red gates found on main: the M11c-3 `edit/delete_message` ClientMsg variants
  > were never mirrored into `ClientMsg` (core typecheck red since that merge) and eslint choked
  > on a stale worktree's dist bundle. Both codebase skills updated + reviewed per the gate.
  > Spec: [`superpowers/specs/2026-07-13-m11d-1-tabbed-sidebar-chat-display-design.md`](superpowers/specs/2026-07-13-m11d-1-tabbed-sidebar-chat-display-design.md).
  > Plan: [`superpowers/plans/2026-07-13-m11d-1-tabbed-sidebar-chat-display.md`](superpowers/plans/2026-07-13-m11d-1-tabbed-sidebar-chat-display.md).
  > Deferred (TODO.md): list virtualization beyond the render cap; unread badges/tab popouts;
  > actor-name→sheet + internal doc links (need M12 sheets); speaking-as-actor composer
  > (M11d-2 with roll attribution); APG roving tabindex on the tab rail; shortcodes inside
  > code spans; send-failure surfacing (no correlation ids); collapse persistence.
  > **M11d-2 DONE** (branch `m11d-2-dice-chat-wire`, SDD — Sonnet implementers, per-task
  > two-reviewer gates, 1 pre-authorized buddy-check on the roll-execution unit) — **rolls
  > execute at chat ingest; every dice wire-boundary TODO closed.**
  > Shipped, server: the `rolls` module (the ONLY untrusted-notation execution path — caps
  > `MAX_ROLL_DICE=100`/`MAX_ROLL_RECORDS=1000`/`MAX_EXPERTISE=100`/`MAX_DIE_SIDES=10000`/
  > `MAX_INLINE_ROLLS=8`, per-roll OS-entropy seeds via `Uuid::new_v4` fold, the BALANCED
  > `[[…]]` span scanner that survives notation `[label]`s, first production
  > `DieKind::validate()` caller); dice-crate hardening (`serde(default)` on every optional
  > RollSpec-reachable field, checked id increments, saturating folds, player-presentable
  > `ParseError`/`Token` Display); the ingest roll stage (`/roll` result messages = one
  > `Segment::RollEmbed{formula, outcome}`; inline `[[…]]` embeds with independently-sanitized
  > text chunks; parse-validated `[[roll:…|label]]` buttons); roll errors as the FIRST
  > `MessageKind::System` producer (whispered server notices, one message per attempted send);
  > roll immutability (edits rejected for kind Roll, any stored roll segment, or edit-into-roll
  > — the whole re-roll-by-edit cheat class closed); attribution authz at ingest
  > (`ActorNotSpeakable`: Actor refs owner-or-GM-validated, TokenInstance rejected until
  > speak-as-token ships); the `dice-settings` ambient config doc (fail-closed Total/HighWins).
  > Shipped, client: the `chat-docs` module's roll mirrors (fail-closed, unknown-fallback refuses the new
  > kinds, i64-saturation precision documented); card roll rendering (block form, inline chips
  > + tooltips, buttons posting fresh public `/roll`s to the carrying channel, real System
  > styling — all escaped, the `{@html}` single-sink untouched); the composer "Speak as" actor
  > picker (own actors / GM all, self-pruning on deletion); a game-settings Dice section —
  > whose review fixed a REAL Critical panel-wide (every GameSettingsPanel write sent
  > `old: null` pre-images, so post-seed edits were always OCC-rejected; closes that panel's
  > TODO entry). Review takeaways: the buddy-check found 1 Critical (unguarded `Expr::Bin`
  > fold arithmetic — a 30-char zero-dice const chain deterministically overflowed i64) + 2
  > Important (inline-roll audit records erasable via edit; a false whisper-kind invariant
  > comment), all fixed + re-verified by both seats; per-task reviews added the attribution
  > ownership gate (pre-existing spoofing vector), IME/trimmed-cap composer guards carried
  > from M11d-1's precedent, and the malformed-embed card tests.
  > Spec: [`superpowers/specs/2026-07-13-m11d-2-dice-chat-wire-design.md`](superpowers/specs/2026-07-13-m11d-2-dice-chat-wire-design.md).
  > Plan: [`superpowers/plans/2026-07-13-m11d-2-dice-chat-wire.md`](superpowers/plans/2026-07-13-m11d-2-dice-chat-wire.md).
  > Deferred (TODO.md "Chat / dice wire"): recalc-from-chat (embeds store formula+outcome
  > only), rich tooltips, speak-as-token, attribution world-scope pinning, crit/tier notation,
  > per-channel dice-settings.
  > **M11d-3 DONE** (branch `m11d-3-link-previews`, SDD — Sonnet implementers, per-task
  > two-reviewer gates + a MANDATORY two-opus security buddy-check on the fetcher) — **SSRF-guarded
  > link previews; the final M11 checkpoint. M11 IS COMPLETE.**
  > Shipped: the server's FIRST outbound HTTP (`reqwest` promoted to a production dep with
  > `rustls-tls`, ~1.1 MiB binary delta, far under the 60 MiB budget) behind a full SSRF guard in
  > the `link_preview` module — `validate_url` (http/https only, no userinfo, literal-IP hosts
  > `is_blocked_ip`-checked directly), a `GuardedResolver` validating every resolved IP against a
  > clean-room RFC-cited v4+v6 blocklist (all-or-nothing → the DNS-rebind close), manual
  > per-hop-revalidated redirects (≤5), one wall-clock 5s deadline over the whole chain, a 512 KiB
  > streamed size cap, an HTML content-type gate, and a bounded title/OpenGraph extractor; an
  > in-memory URL cache + per-user fetch rate limiter, in the `preview_cache` module; synchronous
  > ingest enrichment (`enrich`, extracting hrefs from GENUINE `<a>` tags) gated on
  > `previews_enabled()` (default-ON within a hyperlink-enabled world) + an explicit `kind != Roll`
  > guard; the `Segment::LinkPreview` model + client Zod mirror + a card that renders title/
  > description/host as escaped text (no `<img>`, no `{@html}`, a `safeHref` http/https-only anchor
  > guard); and a GM tri-state toggle in `module-game-settings`. **The security buddy-check earned
  > its cost — it caught a Critical the single-reviewer pass missed: a literal-IP URL
  > (`http://169.254.169.254/`, cloud-metadata) bypassed the resolver via hyper's IP-literal DNS
  > short-circuit; both seats confirmed the fix.** Per-task reviews also caught + fixed an
  > invisible-body-text outbound-fetch gap (raw `href=` substring scan → scoped to real `<a>`
  > tags), a fold-overflow abort (`i64::MIN / -1`), and a flagged singleton-uniqueness TODO
  > checkpoint (deterministic-lowest-id resolution made explicit + tested; construction-time
  > uniqueness re-logged with reason). Deferred (TODO.md): preview images (server-fetch-as-asset),
  > async post-publish enrichment, persistent cache, oEmbed, the singleton-doctype create-gate.
  > Spec: [`superpowers/specs/2026-07-13-m11d-3-link-previews-design.md`](superpowers/specs/2026-07-13-m11d-3-link-previews-design.md).
  > Plan: [`superpowers/plans/2026-07-13-m11d-3-link-previews.md`](superpowers/plans/2026-07-13-m11d-3-link-previews.md).
  >
  > **M11 (dice engine + chat system) is COMPLETE**: M11a/b (dice engine) · M11c-1/2/3 (chat core:
  > message model, restricted audiences, sanitizer/commands/edit-delete) · M11d-1 (tabbed sidebar +
  > chat display) · M11d-2 (dice→chat wire) · M11d-3 (link previews). All merged to LOCAL main,
  > NOT pushed (the push decision for the full M11 body is the user's).

### M12 · Dockable panel system + minimal default modules
> Cross-cutting spec (approved 2026-07-13): [`superpowers/specs/2026-07-13-m12-dockable-panels-default-modules-design.md`](superpowers/specs/2026-07-13-m12-dockable-panels-default-modules-design.md).
> Scope widened by user decision from the original "minimal default modules" line: a **unified
> dockable panel system** (one `panel` primitive: docked / floating / minimized / popped-out /
> compact-view; replaces the fixed sidebar — chat-only docked by default), a layout refresh
> (topbar launcher, statusbar dock strip, real mobile tooling), sheet registry + generic sheets,
> browsers + **multi-scene** (closing the pre-M10 deferral), and **pop-out windows** (pulled
> forward from Phase 2). Engine: dockview-core behind a project-owned contract, gated on a
> source-verification spike (bespoke fallback behind the same contract). Decomposed
> **M12a** (spike gate + panel-manager core + sidebar swap) → **M12b** (layout refresh) →
> **M12c** (sheet registry + generic actor/item/fallback sheets + `openDocument` + chat doc-link
> closure) → **M12d** (actor/scene browsers + `activeScene` multi-scene) → **M12e** (pop-out).
>
> **M12a DONE** (branch `m12a-panel-core`, 10 SDD tasks — Sonnet implementers, per-task
> spec+code reviews, 2 pre-authorized buddy-checks (T2 reducer, T6 DockviewEngine), two-opus
> whole-branch final review: spec PASS + code Approved, zero Critical/Important at branch
> level) — the unified dockable panel system: `@shadowcat/module-panels` with a PURE layout
> tree (`PanelLayoutV1` + `LayoutOp` reducer `applyOp`, same-reference no-op contract) as the
> single source of truth; dockview-core@7.0.2 (EXACT pin, source-verified spike) behind the
> project-owned `EngineAdapter` seam — imports confined to the `dockview` module, now
> ESLint-enforced (`no-restricted-imports`); every engine gesture intercept-and-redispatched
> through the reducer (dockview never owns state); stage well inviolable (W1–W3 + STAGE_ID
> vetoes at policy AND handler layers, defense-in-depth verified unbreakable by the final spec
> review); keep-mounted panels via CSS-hide/slot adoption (never `{#if}`); per-world
> persistence in `ui_state.worlds[w].panelLayout` with pre-prune `source` retention so late
> registrations restore their saved spot; `PanelsBridge` (`AppContext.panels`) cross-surface
> seam feeding the statusbar chip strip; compact (<48rem) `CompactSwitcher`; `PanelMenu`
> keyboard/touch command layer + aria-live announcements; gmOnly = client-advisory filter.
> Sidebar + `TabbedSurface` deleted wholesale; 7 panel modules re-targeted to `shadowcat.panel`.
> Interim defaults: chat docked right, all else minimized to chips (M12b flips to
> launcher-closed). Review catches along the way: mobile-canvas-loss Critical, layout-wipe-
> on-reload regression, engine-never-wired plan gap, group-drag stage bypass (buddy-check),
> float-invoker teardown race. Deferred (TODO.md): whole-group drag translation, floating
> live-drag sync, 40/48rem breakpoint harmonization, minor test-coverage niceties.
> `shadowcat-codebase-panels` skill CREATED + `shadowcat-codebase-client-shell` rewritten
> (reviewed skill-update gate, adversarial pass + fix-confirmation).
> Plan: [`superpowers/plans/2026-07-13-m12a-panel-manager-core.md`](superpowers/plans/2026-07-13-m12a-panel-manager-core.md).
> **M12b DONE** (branch `m12b-layout-refresh`, 8 SDD tasks): topbar `LauncherMenu` (open/close
> any panel by id, a11y menu + focus management) + `Presence` roster replace the interim panel
> defaults; panel defaults flip from "chat docked, all else minimized to chips" to
> launcher-closed for everything but chat; the core-ui grid drives compact/expanded off the
> single `sizeClass` 48rem axis (the old 40rem toolrail media query is removed —
> `Layout` and the `sizeClass` module now share one breakpoint); statusbar row is 2rem; the
> scene-tools `ToolRail` renders as a compact bottom strip below 48rem. Token re-audit
> (bounded raw-color scan + token-existence check across the new/changed chrome): one new
> semantic token, `--z-popover`, added to close a stacking-context gap between the launcher
> menu and `PanelMenu`'s popover (applied to both); no new color token was needed — every
> other value resolved against the existing `_semantic.scss`/`_primitives.scss` tiers. e2e
> finale rewrote `panels.spec.ts` for the launcher-closed defaults (open→dock→reload survival,
> re-toggle→minimize-to-chip, compact/expanded axis) and repaired `stage.spec.ts` +
> `assets.spec.ts`'s chip-click setup steps to the launcher path.
> Plan: [`superpowers/plans/2026-07-14-m12b-layout-refresh.md`](superpowers/plans/2026-07-14-m12b-layout-refresh.md).
> **M12c DONE** (branch `m12c-sheets`, 13 SDD tasks, 4 pre-authorized buddy-checks — T2 write-site
> resolution, T5 OCC pre-image helper, T9 actor-sheet edit sites, T10 item-sheet edit sites):
> sheet registry (`shadowcat.sheet:<doc_type>` multi contract family + always-registered
> `shadowcat.sheet:*` fallback at `priority: -Infinity`, priority-desc + lowest-module-id
> tie-break via `pickSheet`); `ctx.openDocument(ref)` (`{docId, embeddedPath?}|{tokenId}` →
> write-site-resolved `SheetTarget` — linked token ⇒ shared actor `/system`, instanced token ⇒
> `/embedded/actor/0/system`, embedded child ⇒ `/embedded/<coll>/<idx>/system`; fail-closed null
> on every dangling/raw ref, never a throw); each open document is a runtime `sheet:<docId>`
> `Contribution` under the existing `shadowcat.panel` contract (dynamic-panel-id design,
> verified against the panel manager's existing arbitrary-string-id + late-registration
> machinery — no new content-swap host needed), floating by default via a new
> `{kind:"floating"}` `DefaultPlacement` + deterministic cascade in the pure layout reducer;
> generic actor sheet (engine-known fields + `SystemTreeEditor` type-aware tree body +
> embedded-items inventory), item sheet (client-only `item` doc_type — NO server change — +
> dice-notation roll-to-chat), fallback sheet (envelope metadata + tree editor); every edit a
> real-pre-image `setField` OCC dispatch; sheets read the optimistic store reactively via a
> `createSubscriber`/`subscribe()` bridge (see the Task 9 buddy-check catch below); chat actor
> names → `openDocument` links, permission-gated by per-recipient store presence (server
> redaction is the sole gate — no client-side permission check). The doc-link CHAT SEGMENT half
> of the original M11d-1 deferral stays open (no server producer exists yet); logged to TODO.md.
> Buddy-check catches: T2 an ambiguous instanced-token `panelId` (string-identical to a
> top-level docId id) that would have silently mis-resolved on layout-reload — fixed
> self-describing; a NaN-unsafe `-Infinity` priority tie-break and a throw-on-malformed-ref
> fail-open gap. T9 (systemic, highest-value catch of the checkpoint) — sheet components reading
> `ctx.documents` directly inside `$derived` freeze at mount (a plain-callback store, not a
> Svelte rune) and silently corrupt the OCC pre-image on any second edit; found, empirically
> reproduced, fixed across all three sheet components (in-task for actor/item, a merged-code
> follow-up for the already-shipped fallback sheet). T10 caught an i18n/a11y regression of the
> exact pattern T9 had just fixed in a sibling file.
> Plan: [`superpowers/plans/2026-07-15-m12c-sheets.md`](superpowers/plans/2026-07-15-m12c-sheets.md).
> **M12d DONE** (branch `m12d-browsers-multiscene`, 9 SDD tasks, 2 pre-authorized buddy-checks —
> T2 `WorldSession` viewed-scene resolution + cross-scene-leak-guard rewiring, T4 render-engine
> scene-filtering): actor browser grown with live FTS search (`ctx.searchDocuments`, the M6c
> subscription seam newly wired through `AppContext`/`WorldSession` — ephemeral, not
> reconnect-resilient by design) + an "Open sheet" button (`ctx.openDocument`, M12c); new
> `@shadowcat/module-scene-browser` (GM-only panel: scene list + background thumbnails, create,
> configure — deep-links the existing `GameSettingsPanel` per-scene section via a small
> `SceneSelection` seam, no duplicate `sheetContract("scene")` — view, activate); multi-scene
> closes the pre-M10 deferral via `world-settings.activeScene: string | null`
> (GM-writable, real-OCC-pre-image) + a SINGLE pure resolver, `resolveViewedScene` (a resolvable
> `gmViewedScene` GM-local roam → a resolvable `activeScene` players follow → the first scene,
> fail-closed), threaded through every place that independently decided "the current scene"
> before this milestone — `WorldSession`, the render engine (all five doc views + the background
> reconciler + `toVisibility`/`toLighting`), Stage's grid driver, and scene-tools.
> Buddy-check catches: **T2** — the GM-roam feature this task adds itself opened a NEW
> cross-scene ping leak (`scene_ping` forwarded unconditionally; before this milestone all
> clients rendered `activeScene` in lockstep so no divergence was possible) — closed by mirroring
> the existing `MoveStream` guard onto `onScenePing`. **T4** — the milestone's most significant
> catch: a fog-secrecy leak in the pre-existing watermark-deferral mechanism (`pendingDerived`
> cached a pre-filtered visibility snapshot baked against whatever scene was viewed when a
> deferred frame arrived; a later flush could silently paint that stale scene's fog onto a
> since-switched-to scene) — found and independently traced by BOTH reviewers on the first pass,
> fixed by caching the raw payload and re-filtering at flush time against the then-current viewed
> scene, mirroring the existing `setViewAsUser` invalidation discipline. Additional review-cycle
> catches (non-buddy-check tasks): an untested `Stage.svelte` scene-switch watcher (T5, closed
> with a live-getter-monkeypatch test technique); a stale-query race in the actor search effect
> (T7, traced against the real `WsClient.subscribeSearch` dispatch order); a wrong panel-open
> contribution id that silently no-op'd the scene browser's "Configure" button (T8). One
> pre-existing (not introduced by this milestone), non-secrecy frame-ordering monotonicity hole
> in the vision-frame watermark surfaced during T4's fix-confirmation — logged to
> `docs/OPEN_BUGS.md`. Plan:
> [`superpowers/plans/2026-07-15-m12d-browsers-multiscene.md`](superpowers/plans/2026-07-15-m12d-browsers-multiscene.md).
> **M12e DONE — M12 MILESTONE COMPLETE** (branch `m12e-popout-windows`, 7 SDD tasks, 2
> pre-authorized buddy-checks (T5 `DockviewEngine` pop-out lifecycle, T6 controller
> rehydration/host wiring/`FakeEngine` degradation) + a whole-branch buddy-check (opus twins,
> the plan's own post-execution gate): same-heap pop-out windows via dockview-core's native
> `addPopoutGroup`/`onDidRemovePopoutGroup`/`addStyles`, gesture-time imperative dispatch (never
> routed through the declarative `apply()` reconcile — a browser popup cannot open outside a
> user gesture, so persisted `poppedOut` ids rehydrate to floating on reload instead of
> re-opening); `ExpandedLayout.poppedOut: string[]` + `popOut`/`popIn` `LayoutOp`s; `/popout.html`
> same-origin loader (rust-embed exact-match, verified NOT an SPA catch-all); keep-mounted
> extends to pop-out (same mounted instance re-parented into the second window, never remounted
> — Task 7's mount-counter guard grew a pop-out leg proving it). T5 buddy-check (the deepest
> review of the whole M12 milestone, both reviewers tracing the vendored `dockview-core@7.0.2`
> CJS source directly): a double-pop-out-click race (dockview's `mutation()` wrapper doesn't span
> `addPopoutGroup`'s async gap) fixed via `#pendingPopouts`; an origin-group orphan-removal bug
> (dockview keeps a popped-out panel's origin group alive-hidden internally; the reducer's tree
> stops naming it once empty) fixed via `#poppedOutOriginGroups`, captured synchronously before
> the gesture. T6 buddy-check + fix-confirmation: a rehydration test asserted nothing about the
> persist call the brief named as the risk (fixed to a real `vi.fn()` assertion); a teardown
> regression test proved vacuous by an empirical Svelte 5 probe (detached-DOM `textContent`
> assertions can't detect a leaked listener post-unmount) — required two fix rounds, the second
> of which found and fixed a THIRD vacuousness bug in the test double itself. Whole-branch buddy
> check: both reviewers independently found the same gap (zero test coverage of
> `#handleRemovePopoutGroup`'s three reentrancy branches — the exact scenario the milestone's
> own §15 pre-authorized top-risk buddy-check surface), converged from a Minor/Important
> severity split to Important after debate, plus three agreed Minors (a stale "no popout support"
> comment, divergent rehydration-cascade base rects across two files, and a reload-restore notice
> that fired before first mount and was therefore never announced by the `aria-live` region) —
> all four fixed and the fixes independently confirmed load-bearing (not vacuous) by tracing the
> real dockview-core event plumbing. Deferred (TODO.md): dragging a panel into an already-open
> popout bypasses the reducer (`#groupWillDropSubs` not wired for popout groups — out of the
> menu-only M12e scope per spec Decision 6). `shadowcat-codebase-panels` skill updated with the
> pop-out seam (reviewed skill-update gate, `shadowcat-spec-reviewer` PASS, zero findings). Plan:
> [`superpowers/plans/2026-07-15-m12e-popout-windows.md`](superpowers/plans/2026-07-15-m12e-popout-windows.md).

### M12.5 · Backups + snapshot restore (gate precondition)
- Basic world backup (SQLite snapshot / per-world export) + restore path; minimal manual scheduling. Distinct from Phase-4 backup *automation*.
- Satisfies the dogfood-alpha gate's data-safety precondition.
> **M12.5 DONE** (branch `m12.5-backups-snapshot-restore`, 4 SDD tasks, no buddy-check
> pre-authorized — file I/O + one SQL statement, not the security/concurrency/determinism class
> of risk) — whole-server `VACUUM INTO` snapshot + ordered assets-directory copy + `manifest.json`,
> restored via `shadowcat --backup-to <dir>` / `shadowcat --restore-from <dir> [--force]`
> (CLI-only, no admin HTTP endpoint; design
> `superpowers/specs/2026-07-15-m12.5-backups-snapshot-restore-design.md`). Per-world
> export/import and stronger in-flight-replace consistency logged to `docs/TODO.md`. Plan:
> [`superpowers/plans/2026-07-15-m12.5-backups-snapshot-restore.md`](superpowers/plans/2026-07-15-m12.5-backups-snapshot-restore.md).
>
> **Phase-1 open-bugs/TODO sweep DONE** (branch `phase1-bugs-todo-sweep`, 4 fixes, no
> buddy-check pre-authorized) — closed all 3 confirmed defects in `docs/OPEN_BUGS.md`
> (`supercover_cells` lattice-corner-tie drift fixed via a per-axis remaining-step budget;
> `RenderEngine.flushPendingDerived`'s frame-ordering monotonicity hole fixed with a
> flush-time `seq > lastAppliedSeq` guard, the M12d fog-secrecy re-filter mechanism traced
> and confirmed untouched; `FakeEngine`'s zone width-containment defect fixed by reading
> `ZoneNode.size` per-reconcile into a proper row/bottom flex layout) plus one bug mis-filed
> in `docs/TODO.md` (`FactionsPanel`/`ConditionsPanel` hardcoding `old: null`, causing every
> field edit after the first per session to be silently rejected by the server's OCC check —
> fixed to read the raw stored value, matching `GameSettingsPanel`'s established pattern).
> Also removed 2 stale already-satisfied TODO entries and fixed a pre-existing
> `AssetsHarness.svelte` `AppContext` typecheck gap surfaced while re-running the full gate.
> The remainder of `docs/TODO.md`'s ~50-item backlog was deliberately left as-is — legitimate
> deferrals gated on measurement, a future milestone, or a design decision not yet made, not
> force-closable. Full Rust + JS/TS test suites, typecheck, lint, and clippy all green.

### M13 · Generic-system support — document shape, formula library, external-module toolchain
> **The reference system is an external project (D16)**: its own GitHub repository + project
> folder, consuming engine packages through the real third-party path (dependency + packaging +
> M6b dynamic-loader install) — the strongest form of the reference-implementation purpose. Engine
> work (M13-0/M13-1/M13a/M13e/M13f) stays in this repo; the system's own packages (M13b/c/d) live
> in that separate repo, filing API friction back into `POST_WORK_FINDINGS.md`.
> Decomposed **M13-0** (three-category document shape D15: envelope / `engine` / `system` —
> engine-known fields relocate from the system-body root to a typed, ts-rs-generated `engine`
> block; pre-v1 hard cutover, NO migration code; spec
> `docs/superpowers/specs/2026-07-15-m13-0-document-shape-design.md`, plan
> `docs/superpowers/plans/2026-07-15-m13-0-document-shape.md`) →
> **M13-0 DONE** (branch `m13-0-document-shape`, 11 SDD tasks, 2 pre-authorized buddy-checks —
> Task 4 redaction chokepoint, Task 6 movement gate — + a Task-10 cross-boundary gate: e2e
> re-root, ingress-rejection battery, whole-tree stale-ref sweep): envelope gains `name` +
> `engine`; `src/server/src/data/engine/` (17 typed, `deny_unknown_fields` engine structs +
> `validate_engine`/`validate_engine_tree`/`is_engine_doc_type` registry); strict ingress gate +
> per-block size caps + writable `/name`; `/engine` + `/name` redact to `null` (never strip) and
> FTS indexes `name ∪ engine ∪ system`, visibility-partitioned; scene derivations, the movement
> gate, and chat (`MessageEngine`) all re-rooted onto `engine`; client core + render + modules
> re-rooted onto the generated `*Engine` types and envelope `name`; `system` stays exactly
> `/system` (untouched, game-system-owned) throughout. A T3-review-caught fix folded in:
> `apply_intent`'s Phase-1 OCC pre-image comparison is numeric-variant-aware
> (`values_semantically_eq`), not raw equality — same-variant integers compare exactly as `i128`
> with no magnitude limit, mixed integer/Float pairs compare via `f64` only within the
> `|n| <= 2^53` exact range. →
> **M13-1** (external-module toolchain: engine-package consumption for out-of-tree modules,
> module build/packaging, world install/load via the M6b loader, dev-server + e2e-harness
> access for external repos; own spec cycle; bootstraps the reference system's repo) →
> **M13-1 DONE** (branch `m13-1-external-module-toolchain`, 21 SDD tasks, 3 pre-authorized
> security buddy-checks — Task 5 path-traversal static serve, Tasks 8+10 enable+capability-union,
> Task 14 single-instance import map — Tasks 5 and 14 each caught a Critical, Task 8+10 an
> Important): installed modules
> live at `<data-dir>/modules/<folder-id>/` (`module.json` + pre-built ESM); the server SCANS +
> serves them static (`src/server/src/modules.rs` discovery, `http/module_routes.rs` two-stage
> canonicalize + strict-containment guard) but NEVER executes module code. Per-world GM enablement
> (`PUT/GET /api/worlds/{id}/enabled-modules`, settings-JSON storage) keyed on the install FOLDER
> id (server-controlled), never the author-declared manifest id. Engine-compat gate
> (`engines.shadowcat` semver, fail-closed caret-0.x fix) enforced at BOTH enable and load. The
> client shell serves exactly one runtime instance of `svelte`/`svelte/*`/`@shadowcat/*` via a
> Rollup multi-entry `preserveEntrySignatures:"strict"` build + browser import map (Global
> Constraint 1); `worldSession` fetches the enabled set after `Welcome`, `loadModules`
> (per-module-contained, non-throwing `ModuleLoadResult`), then activates. Two design questions
> decided on merits: the running server version ships over the authenticated `ServerMsg::Welcome`
> (`server_version`), not public `/api/config` (closes a pre-auth fingerprint surface); module
> `requirements` are advisory-to-client only, unioned into the world's broadcast
> `capability_requirements` but NEVER server-enforced (ARCHITECTURE §2 invariant 6 — server runs no
> third-party logic). The reference system's repo is bootstrapped OUT-OF-TREE (own git repo,
> nested into a checkout under `src/modules/` for dev; never pushed from this session) with a
> library build, trivial hello module, standalone `test_server --modules-dir` smoke e2e, and 3-OS
> CI stub. Authoring toolchain guide: `docs/design/module-authoring.md`. →
> **M13a** (`@shadowcat/formula` shared formula library: free-form parser/evaluator,
> fail-closed error values, DoS caps, cycle guard, dice-notation-template mode; plan
> `superpowers/plans/2026-07-15-m13a-formula-library.md`) →
> **M13a DONE** (branch `m13a-formula-library`, 8 SDD tasks, 3 pre-authorized buddy-checks —
> Task 3 parser, Task 4 evaluator, Task 6 notation-template): `@shadowcat/formula` (`src/client/
> formula/`) shipped as a pure-TS, zero-runtime-dep package with no game-system concepts baked in —
> lexer → recursive-descent parser (`Expr` AST) → `evaluate` (injected `resolve` callback) →
> `resolveAll` (restart-based trampoline over a named dependency graph, O(1) JS-stack-depth by
> construction, cycle-guarded) → `resolveNotationTemplate` (dice-notation-template rewrite mode,
> reusing M11's `d`/`kh`/`kl`/`dh`/`dl`/`r`/`ro`/`cs`/`cf`/`t`/`e` keyword set). Every failure path
> is a `FormulaError` value (never a throw, never NaN/Infinity); three shared trust-boundary
> helpers in `internal.ts` (not re-exported from the public barrel) validate every
> consumer-supplied callback's return value at each injected-callback seam. Caps:
> `MAX_FORMULA_LENGTH=512`, `MAX_AST_NODES=256`, `MAX_PARSE_DEPTH=32` (true structural nesting,
> not grammar-production depth), `MAX_GRAPH_VISITS=2048`. →
> **M13b**
> (the reference system's headless rules package: the reserved `system.stats` variables
> directory + `system.mechanics` model directory (D13/D14; singleton system per world) —
> number/resource/text/boolean stats as maps, Zod tier-1 write validation,
> one-dependency-graph resolver, typed commutative modifier buckets `add → mulAdditive →
> mulCompound`, `effect` doc_type with opt-in transfer + active gating) →
> **M13b DONE** (7 tasks, executed in a nested dev clone of that repo under `src/modules/` and
> committed inside it — never pushed; that repo is the user's to push): shipped its document
> layer (fail-closed parse/validate entry points including `validateStatKey`, over
> `system.stats`/`system.mechanics`, reserved-key + dice-notation-collision + cap
> validation), `contributions.ts` (embed-tree modifier collection with active/transfer
> gating per spec §5.3, host-inert/dangling warnings), `resolve.ts` (the one-graph resolver
> over `@shadowcat/formula`'s `resolveAll`: bucket pipeline `(derived + Σadd) × (1 +
> ΣmulAdditive) × ΠmulCompound` in canonical `(carrierId, modId)` fold order, D8 self-base,
> §5.2/§5.3 scope rules, §5.4 tolerance), `permutation.test.ts` (100-seed × 4-variant exact-
> equality property battery proving D3/D12 order-independence), and the rules-engine barrel
> re-export from the M13-1 Task 18 module entry. Task 4's pre-authorized buddy-check caught
> an Important (float non-associativity across fold order → fixed by the canonical fold);
> Task 5 correctly BLOCKED on an order-dependence bug in `@shadowcat/formula` itself, fixed
> at the root per user decision rather than worked around in the consumer: `resolveAll` made a
> pure function of the key set via sorted-root traversal, cycle-error detail now names the
> lexicographically smallest cycle member, and the visiting/stack pairing invariant fails
> loudly instead of silently. Suites: the system module 136/136, `@shadowcat/formula` 85/85 (both
> counts include the fix's regression coverage), full `pnpm -r test` green. →
> **M13c**
> (the reference system's sheets package over the M12c sheet registry; plan deferred until M12c +
> M13-0 exist) →
> **M13c DONE** (12 tasks, executed in a nested dev clone of that repo under `src/modules/` and
> committed inside it — never pushed; that repo is the user's to push): shipped an i18n
> chrome-translation helper with a built-in English fallback map (since no external-module
> i18n-registration seam exists yet), `sheet-model.ts` (`sheetView` always resolves from the top-level host so
> item/effect modifier flow via the M13b resolver is correct; field-path write helpers for
> stats/modifiers/mechanics flags following the D11 map-CRUD idiom, hardened with
> pointer-injection guards on `addStat`/`addModifier`), `format.ts` (value display + live
> formula-validation + warning chips, sharing `resolve.ts`'s `isParseError`),
> `StatRow.svelte`/`StatTable.svelte`/`ModifiersEditor.svelte` (per-type stat editors,
> presentation-only drag/drop reorder via max-existing-order+1, per-instance datalist ids via
> `$props.id()`), `ActorSheet.svelte`/`ItemSheet.svelte`/`EffectSheet.svelte` (own stat/modifier
> blocks, inventory/effects lists with `openDocument`, active/transfer toggles gated on the
> DISTINCT `core:manage_embedded` capability for embedded carriers vs. `core:write_fields` for
> the sheet's own fields), module registration (`shadowcat.sheet:<doc_type>` priority 10,
> outbidding the generic sheets at 0/-Infinity; `EFFECT_DOC_TYPE` filed as an engine-home gap),
> and a full author→equip→toggle→revert integration test (spec §11). Task 7 (ActorSheet) was
> pre-authorized-buddy-checked (2 blind reviewers, both independently found the same
> Critical/Important capability-gating gap on the third check, fixed and re-confirmed); Task 8
> (ItemSheet) surfaced a `basePrefix`-vs-`systemPrefix` OCC pre-image bug (fixed during review;
> the same bug class was checked for and confirmed absent in Task 9's EffectSheet).
> Suites: the system module 215/215, typecheck clean, full `pnpm -r test`/`pnpm -r typecheck` green
> throughout. →
> **M13d**
> (per-stat roll templates → labeled M11 notation as inline `[[…]]` chat embeds; zero new wire
> frames; plan `superpowers/plans/2026-07-15-m13d-roll-wire.md`) →
> **M13d DONE** (3 tasks, Tasks 1-2 executed in a nested dev clone of the system repo under
> `src/modules/` and committed inside it — never pushed; Task 3's doc rows committed here):
> shipped
> `src/roll.ts`'s `buildStatRollContent(resolved, block, key)` — a pure builder producing chat
> content of the shape `"<template> [[<notation>]]"` via `@shadowcat/formula`'s
> `resolveNotationTemplate`; rollable stat types are `number`/`resource` only (D7), a missing
> stat/text/boolean stat/any errored reference all return a `FormulaError` instead of posting;
> the builder itself never rewrites or normalizes notation (`resolveNotationTemplate`'s sole
> job) and emits exactly ONE inline `[[…]]` embed per message, trivially satisfying the
> server's `MAX_INLINE_ROLLS=8`; `MAX_MESSAGE_CHARS=4096` is not structurally guaranteed (a
> pathological template of many large-valued short-named identifier references could exceed it —
> the server's own length check still rejects such a message, no bypass). A standalone differential
> e2e (`e2e/roll-wire.e2e.test.ts` + `vitest.e2e.config.ts`, `test:e2e:roll-wire` script)
> spawns the real Rust `test_server`, sends every built roll shape (authored dice+label
> template, default flat roll, resource bare/`.max`, negative-value parenthesized form, a
> dotted-path label referencing another stat's `.max`, a keep-modifier template) through a real
> `WsClient`, and asserts each survives the server's actual chat-ingest pipeline as an accepted
> `roll_embed` message with zero whispered `System` rejection notices — plus a sanity inversion
> proving the harness can detect a genuine server rejection (`[[1d]]`, an incomplete dice term).
> The e2e caught a real pre-existing Shadowcat-repo bug: the M11 dice notation parser (this
> repo, `src/server/src/dice/notation/parser.rs`) only ever consumed a trailing `[label]` after
> a `DiceGroup`, so `@shadowcat/formula`'s labeled-constant substitution (used on every
> stat roll the system builds, including flat-value rolls with no dice group) was rejected as unconsumed
> trailing input — fixed (`bf494c1`) by mirroring `DiceGroup.label` onto a new
> `Expr::Const(ConstTerm)` shape and generalizing label-consumption to any atomic factor via a
> shared `take_label()` helper, plus a Total-mode-only `RollOutcome.labeled_consts` field
> (never fed into `by_label`/`compare_labels`) rendered through the TS Zod mirror and
> `MessageCard.svelte`'s die-chip display. Already reviewed (spec PASS, code Approve) and its
> own reviewed skill-update gate closed (`shadowcat-codebase-dice`, `4e3cc30`); 2 non-blocking
> Minor findings logged to `POST_WORK_FINDINGS.md` (missing Rust-side legacy-deserialization
> coverage for `labeled_consts`; a labeled constant's displayed value ignores an enclosing
> `Neg`/`Mul` operator, matching `DieRecord`'s existing raw-face-display precedent). →
> **M13e** (templates: provenance stamp + on-command 3-way pull/push/revert merge engine —
> engine-level, own sub-spec; closes the deferred document-inheritance model) → **M13f**
> (declarative server-side schema registry, subtree-scoped, data-only enforcement — own
> sub-spec; invariant 6 intact).
>
> **M13e DONE** (11-task SDD plan, every task passed a two-reviewer or buddy-check gate —
> 4 buddy-checks on the server authz boundary + the merge algorithm's embedded-recursion/
> stamp/pull-revert core; whole-branch review clean): provenance-based, explicit pull/push/
> revert 3-way merge over `name`/`engine`/`system`/`embedded` document bands, client-computed
> (`@shadowcat/core`'s `merge.ts`/`templates.ts` — `structuralDiff`, `merge3Tree`, `merge3`,
> `merge3Embedded`, `restampSubtree`, `takeTemplate`, `snapshotBase`, `stampInstance`,
> `computePull`/`computeRevert`, `planToUpdate`, `applyResolutions`, `findInstances`,
> `syncState`) and applied as an ordinary batched Update — the server gains only an opaque
> `Document.base` snapshot field, `/base` `WRITE_FIELDS` authz + size cap, and a hardcoded
> `OwnerOrGm`-only egress policy (found and closed during buddy-check: `base` can echo
> GmOnly-hidden content, so it is never overridable and never sent to anyone but the doc's
> owner or a GM). `TemplatesController`/`AppContext.templates` is the seam every sheet/module
> reaches the merge engine through; the field-level `MergeConflictModal` resolves per-leaf
> mine/theirs conflicts; host-rendered `TemplateControls`/`SheetHost` chrome gives every
> doc_type's sheet pull/push/revert controls for free with no opt-in. New
> `shadowcat-codebase-templates` skill. →
>
> **M13f — Server declarative schema registry (tier-2 structural validation): DONE.**
> GM-controlled per-world SchemaDeclaration registry ((doc_type, /system/… pointer) → Schema
> type-tree), enforced read-only in apply_intent (Create P1 / Update P2) via
> validate_system_schema_tree; rejection rides the existing rejected-intent path
> (DataError::SchemaViolation, no new wire frame); broadcast in Welcome for parity.
>
> **Phase-1 cleanup burndown DONE** (branch `phase1-cleanup-burndown`, a 48-task/10-workstream SDD
> plan, ~40 fixes/refactors/tests/features landed across server + client, every mandatory
> security buddy-check and skill-update gate closed) — headline items: `FieldChange.remove`
> leaf-level deletion replacing the never-built `set_pointer`-based removal design, with a
> buddy-check finding and closing a Critical where the client silently never removed anything
> end-to-end despite correct server persistence; a construction-time singleton `doc_type`
> create-gate closing both the cross-call and intra-batch race; edge-projected,
> `blocksLight`-occludable environment light as a provably narrowing secrecy input; wall-less-scene
> full intrascene vision via a grow-only scene-bounds union, applied to both the client
> vision-polygon path and the more load-bearing `player_lit_mask`/movement-gate path, with an
> own-review follow-up closing a second, related gap; `ActorsPanel` split into
> `VisualKindEditor.svelte` + `FaceSwapPalette.svelte`; a shared `MenuKeyboard.ts` primitive
> de-duplicating `LauncherMenu`/`PanelMenu`; chat `request_id` correlation plus a single
> `ChatError{request_id,message}` reason channel for send/edit/delete failures, closing an
> id/existence oracle (found via an opus-tier buddy-check); unread badges on the chat tab via a new
> `PanelBadge` live-binding seam; an accessible `RollTooltip` replacing the native title tooltip,
> with a touch-tap affordance fix after review caught an iOS-unreachable regression. Standing
> decisions made mid-burndown: the movement-collision gate's `Operation::Update`-only scoping
> documented as intentional, not a gap; content-independent `groupIdFor` group identity legitimately
> skipped as a stretch item — a real schema migration, not a small swap; scene-background authoring
> UI held as a genuinely-unbuilt-feature deferral, with `docs/TODO.md`'s own false premise
> corrected rather than silently built or ignored. Every bug/TODO surfaced mid-burndown was fixed
> inline per the standing no-deferral directive (2026-07-21) rather than logged and left; the two
> items above are the only legitimate deferrals. Full Rust + JS/TS suites, typecheck, lint, and
> clippy green throughout. Plan:
> [`superpowers/plans/2026-07-19-phase1-cleanup-burndown.md`](superpowers/plans/2026-07-19-phase1-cleanup-burndown.md).
>
> **Remaining before Phase 1 can be declared closed**: M13 is complete, `docs/OPEN_BUGS.md` is
> empty, and `docs/TODO.md` is reduced to only genuinely-blocked items (a rewrite tracked via
> commit `3d6af3c`). What remains is the set of follow-on feature sub-projects the user chose to build
> ALL of (bucket C), each needing its own brainstorm → spec → plan cycle before it lands:
> recalc-from-chat (persisted `spec`/`raws` on `RollEmbed`), link-preview extensions
> (server-fetch-cache-as-asset image pipeline + shared preview cache + oEmbed), per-world
> export/import, dice-notation grammar growth (math functions + crit-event/tier-ladder syntax),
> per-channel/per-message dice-settings overrides, an in-body doc-link chat segment
> (`Segment::DocLink`), and speak-as-token-instance (lifting the fail-closed
> `ActorOwnerRef::TokenInstance` ingest rejection). These are the literal next items after this
> plan.
>
> **Post-plan correction pass**: a follow-up audit of the rewritten `docs/TODO.md` found 3 more
> "Blocked on X" entries carrying a stale or false premise (world/scene/user deletion conflating
> a genuinely-unbuilt path with an already-reachable one; see-as-preview claiming an unbuilt
> feature when only its `MoveStream` wiring was missing; an untrusted-bound design decision that
> had already shipped). Corrected; the see-as `clip_move_stream` wiring gap was small enough to
> build immediately (GM preview now reflects the see-as target's actual vision, narrowing-only,
> security-buddy-checked). A fourth finding — hex-grid movement — turned out to need real new
> server-side engine architecture (zero hex-aware movement infrastructure exists despite hex being
> original scope and the client already rendering it correctly); design approved and committed
> (`superpowers/specs/2026-07-22-hex-grid-server-movement-design.md`), and the implementation plan
> (`superpowers/plans/2026-07-22-hex-grid-server-movement.md`) executed on the same branch.
>
> **Hex-grid server movement DONE** (same branch). A `GridShape` trait unifies square/hex cell
> geometry behind one seam, with a frozen-fixture parity battery proving square behavior stayed
> byte-identical at every step. The execution found that the first refactor pass was incomplete —
> its grep was scoped to `scene/` and its parity gate only exercised strict-mode paths — so a
> systematic `[sec]` sweep (14e-1…14e-9) migrated every remaining site: the vision/movement mask
> enumeration, `ExploredSet`, region rasterization, the A* window and heuristic, `Room::publish`'s
> gate, and the continuous engine's three navmesh sites. Three genuine security defects surfaced,
> each buddy-checked by an opus reviewer pair: `Room::publish` and `navmesh.rs` indexed square
> cells against hex-axial masks; and `HexGrid::line_traversal` was a fixed-count cube lerp — a thin
> line, not a supercover — which omitted a geometrically crossed hex on ~55% of segments, every one
> of them a cell a non-GM could move through unchecked against the visibility mask. All three were
> instances of one rule breaking: two paths documented to agree, diverging on a property nobody had
> checked (cell indexing, then traversal completeness, then input admissibility).
>
> **Admin-provisioned accounts DONE** (same branch, unplanned — surfaced by the client e2e). The
> cross-cutting "admin-provisioned accounts (no self-registration)" item below was not actually
> implemented: no second user could exist in a shipped instance at all, so a hosted server could
> never have a player. `POST`/`GET /api/users` (admin-gated) plus a world invite/accept flow now
> close it. The first attempt seated players by username and leaked a username-existence oracle to
> any authenticated account — `create_world` requires only `AuthUser`, so anyone can become a GM —
> which contradicted the constant-time Argon2 verify `/api/login` already pays to hide exactly that.
> Replaced with mint-an-invite / redeem-it-yourself, so nothing is named and nobody is seated
> without consent.
>
> **Phase-1 close-out campaign** (design
> `superpowers/specs/2026-07-24-phase1-closeout-campaign-design.md`): a zero-deferral burndown of
> every `docs/TODO.md`/`docs/POST_WORK_FINDINGS.md` item still open after the cleanup burndown
> above, split into a security/limits/hygiene sub-phase (Phase A) followed by whatever remains.
>
> **Phase A (security/limits/hygiene) DONE** (branch `phase-a-security`, 15 SDD tasks). Closed:
> per-IP/per-identity throttling shared by `/api/login` and `POST /api/invites/accept`
> (`http/throttle.rs::AuthThrottle`, anti-enumeration-preserving); a periodic GC sweep for spent
> `world_invites` rows riding the existing session-sweep timer; `TokenEngine.x/y` finiteness +
> coordinate-magnitude ingress validation; `ScenePing`'s any-scene-id spoof (gated by
> `scene_ping_permitted` — doc exists + is a scene + belongs to this world + sender holds
> `cap::READ`, admitting a token-less spectator); the six remaining `unwrap_or(100.0)` fail-open
> cell-size defaults (now explicit-refuse at every site, not just the three movement gates fixed
> earlier); `apply_command`'s missing `/engine` normalization gate; `RecalcOp::ReplaceDie`'s
> out-of-range-`natural` panic surface onto a `Faces` die; a tier-ladder `margin_offset`
> uniqueness guard (`validate_tiers`) ahead of any untrusted ladder-construction path; and an
> in-server `POST /api/admin/backup` route (write-quiesce barrier around asset
> upload/replace) closing the backup/asset-replace race the CLI-only backup mode could not reach.
- Purpose: (1) a playable generic system (stats, derived formulas, rolls to chat, items/effects
  modifying stats, template documents); (2) the reference implementation for system builders —
  built only against public seams, every friction point logged as an API bug report; second
  internal system toward the Phase-4 freeze gate.
- Load-bearing invariant: modifier application is order-independent by construction (commutative
  buckets; permutation property test) — reordering inventory/embeds never changes stats.
- M13a/b are headless and startable before M12 completes; only M13c gates on M12c.
- Excludes: comparison/conditional grammar, `override` bucket, effect durations/triggers
  (Phase-2 combat), server-side formula evaluation (Phase-3 sandboxed validators), live
  template inheritance. *(Superseded 2026-08-30: engine-grammar evaluation is server-side as of
  M14c-1; the sandbox item now covers third-party code only.)*

**▶ Dogfood alpha gate** — backups (M12.5) must exist before real worlds accrue.

### Phase 1b · Replay redaction — commit-time visibility snapshot ✅
**COMPLETE.** Closed two confirmed defects, now recorded in `docs/CLOSED_BUGS.md`:
`filter_command`/`collect_hidden` (and the `OwnerOrGm`-tier analog under ownership reassignment)
redacted historical replay against a document's CURRENT permission set instead of the policy in
force at the historical seq; and a stale `Update` from before a document's deletion redacted
against a NEW document that later reused the same id.
- Fix shape: a commit-time redaction snapshot (`StoredCommand`/`CommandSnapshot`/`OpSnapshot`,
  `src/server/src/data/snapshot.rs`) carried alongside every `Command` through both authoritative
  write loops, `world_events`, and the room broadcast/ring/resync path — `filter_command` redacts
  against the CONJUNCTION `hidden_current ∪ hidden_commit`. A document id reused after hard delete
  is detected via `documents.created_seq` generation-marker comparison. See
  `shadowcat-codebase-documents-permissions`/`shadowcat-codebase-realtime-sync` for the full
  mechanism.
- Phase 4's "Audit-grade point-in-time replay" generalizes this phase's commit-time redaction
  context into a queryable history once this phase lands — see that entry for the forward
  reference; this phase is the prerequisite, not a duplicate of it.

### Bucket C · Link-preview extensions ✅
**COMPLETE.** Closed bucket-C sub-project 1 (`docs/TODO.md`): a server-fetched, asset-ified
`og:image` for generic link previews (`chat::post_publish`, republished via
`WriteOrigin::ServerMessageRevision` after the synchronous send/edit already returned), a
restart-surviving persisted `link_preview_cache` table behind the existing in-memory tier, and
allowlisted-provider (YouTube/Vimeo) oEmbed embeds (`chat::oembed`) — structured fields only, a
provider's raw `html` field never reaches any stored value or rendered output by construction. The
existing synchronous title/description scrape and its SSRF guard (`validate_url`/`GuardedResolver`)
are extracted into one shared `guarded_get`, reused unmodified by every new fetch (image bytes,
oEmbed JSON). `data::asset::create_asset_from_bytes`/`commit_staged_asset` is the commit path both
the GM upload route and this background pipeline now share, guarded by the same
`AppState.write_barrier` every asset writer holds. Design:
[`superpowers/specs/2026-08-21-link-preview-extensions-design.md`](superpowers/specs/2026-08-21-link-preview-extensions-design.md).
Plan:
[`superpowers/plans/2026-08-21-link-preview-extensions.md`](superpowers/plans/2026-08-21-link-preview-extensions.md).

### Bucket C · Per-channel dice-settings overrides ✅
**COMPLETE.** Closed bucket-C sub-project 5 (`docs/TODO.md`): `DiceSettingsEngine` gained
`channel_overrides: BTreeMap<String, ChannelDiceOverride>` — a full-replacement (never
partially-merged) `{mode, direction}` pair keyed by `channel-registry`'s channel ids.
`chat::settings::resolve_dice_context` gained a `channel: &str` parameter: a registered override
for the sending channel wins outright; a channel absent from the map, an absent/malformed
`dice-settings` doc, or a query error all fall back to (or stay on) the existing world-default/
fail-closed baseline, unchanged and channel-independent. `handle_send_message`'s three existing
call sites thread the request's own `channel` through with no other behavior change. Per-message
inline notation (`t<N>`/explicit `cs>=N`/`cf<N`) already forced `SuccessCount` regardless of any
ambient setting — re-pinned by a new regression test against a per-channel-resolved ambient, per
spec §1 (no new plumbing needed for that half). A new GM editor in `module-game-settings`'s Dice
section enumerates `channel-registry`'s channels with an inherit/custom tri-state per row,
matching the existing world-default controls' shape. `channel`'s server-side role stays narrowly
scoped to this one resolution decision — it still never gates document visibility, message
audience, or any capability check; `shadowcat-codebase-chat`'s prior "zero server-enforced
meaning" claim is corrected to state this one exception. Design:
[`superpowers/specs/2026-08-21-per-channel-dice-settings-design.md`](superpowers/specs/2026-08-21-per-channel-dice-settings-design.md).
Plan:
[`superpowers/plans/2026-08-21-per-channel-dice-settings.md`](superpowers/plans/2026-08-21-per-channel-dice-settings.md).

### Bucket C · In-body doc-link chat segment + speak-as-token-instance ✅
**COMPLETE.** Closed bucket-C sub-projects 1 and 2 (`docs/TODO.md`). `Segment::DocLink{target,
label}` is a new free-form `[[doc:<uuid>|<label>]]`/`[[token:<uuid>|<label>]]` chat-body span
recognized by `chat::rolls::scan_body` alongside `[[roll:...]]`, ingested with zero server-side
existence/authz check (fail-closed client render only, matching this system's "structured
reference, not inline formatting" design), rendered by `module-chat-card` as a clickable
sheet-open link when the target resolves against the viewer's own `ctx.documents`, and authored
via a `module-chat-composer` `@doc` trigger with a live document search popover. Separately,
`ActorOwnerRef::TokenInstance`'s previously fail-closed ingest stub now performs a real
ownership check reusing `Repository::effective_owner_of` (world-pinned, GM bypass, own `owner`
override else the linked actor's owner) — the same chokepoint every other ownership decision in
this codebase already goes through, never reimplemented inline. A `module-scene-tools` ToolRail
button (advisory-only; server re-authorizes regardless) and a one-shot `AppContext.speakAsToken`
seam let a GM or a token's effective owner pick "speak as this token" for the composer's next
send. Design:
[`superpowers/specs/2026-08-21-doclink-and-speak-as-token-design.md`](superpowers/specs/2026-08-21-doclink-and-speak-as-token-design.md).
Plan:
[`superpowers/plans/2026-08-21-doclink-and-speak-as-token.md`](superpowers/plans/2026-08-21-doclink-and-speak-as-token.md).


### Phase-1 close-out campaign — Phase D-β (superseded)
The close-out design (`superpowers/specs/2026-07-24-phase1-closeout-campaign-design.md`) split
Phase D into D-α (movement authority & secrecy, DONE above) and a later D-β (movement & scene
correctness: D3, D1+D2, D7, D6, D5). D-β never ran as its own spec cycle: the debt-burndown
campaign below re-enumerated every open bug, TODO and post-work finding on 2026-08-13 and carried
whatever of D-β was still open through its own ledger (hex bounds/extent/preview-cost items as
PW1–PW5, cost-unit unification as Task 6d "one route cost, one unit").

### Debt-burndown campaign ✅
**COMPLETE.** Design: `superpowers/specs/2026-08-13-debt-burndown-campaign-design.md` — a
zero-deferral sweep of every open bug, TODO and post-work finding, clustered into eight phases
(server data/permissions/wire · server scene geometry/movement/vision · server ops/performance/asset
staleness · client shell/session/boot/ui-state · client modules/UI/render · module toolchain ·
tooling/gates/test infrastructure · closeout). Executed as:
- **Phase 1** — branch `phase1-server-data-permissions-wire`, merged `90d9a7ad`: redaction operates
  on content bands via one shared classifier, never on the envelope; the self-targeting
  `/permissions` pointer bypass closed with every caller failing closed. Plan:
  `superpowers/plans/2026-08-13-phase1-server-data-permissions-wire.md`.
- **Phase 2** — branch `phase2-server-scene-geometry`, 200 commits, merged `2d91848c`: one
  grid-derived extent and step distance shared by every authored-in-cells consumer (bounds, light
  reach, measured distance, route cost, overlay placement, vision-mode default range, hex
  footprints), the over-cap candidate scan degrading to a bounded window, a config registry that
  will not decode reported rather than silently replaced, plus the repo-wide comment-class gates
  (unnamed-pointer, filename-citation) made fatal and the skill code-symbol citation checker. The final stretch closed nine consecutive rounds of false notation-template
  prose claims in `@shadowcat/formula`. Plan:
  `superpowers/plans/2026-08-14-phase2-server-scene-geometry.md`.
- **Phases 3–8** — executed item-by-item on branch `post-merge-todo-burndown` (2026-08-19/20)
  against the phase tables in the spec rather than as separate SDD plans: the session store's hot
  read path on its own pool; `AssetResolver` self-healing its cache-bust from a missed
  `AssetChanged` frame; `setGmViewedScene` scene-scoping the token selection; `sessionState`
  deferring `persist()` behind an unresolved PUT and resetting on logout; route-level `ui_state`
  patch size pre-check and null-removes-key merge semantics; `App.boot()` bounded by an overall
  deadline; the module-facing i18n registration seam; live-reconcile of external modules;
  `reconcileTopology` flagging version/provides/requires mismatches and capability version
  negotiation on contract `requires`; `EngineAdapter.focus` wired into the controller focus
  chain; popout groups receiving `onWillDrop`/panel-list sync; the conditions registry seeded
  under a deterministic id with `isActive`/`toggle` unified onto one target set;
  `listWorldMembers` unified into core; scene-background authoring UI; token rotation authoring;
  trusted-proxy `X-Forwarded-For`; a UI-visible notification/toast channel; per-worker Playwright
  admin accounts; the comment-refs gate detecting history narration by allusion; the
  suppression-allowlist gate confirmed already built. `docs/TODO.md` went from
  45 entries to the blocked-only remainder; `docs/OPEN_BUGS.md` to empty. Phase 1b (replay
  redaction, above) ran last, as the campaign ordered.

## Phase 2 — Full table

### M14 · Combat tracker

#### M14a — Combat document layer ✅
**COMPLETE.** Design:
[`superpowers/specs/2026-08-28-m14-combat-tracker-design.md`](superpowers/specs/2026-08-28-m14-combat-tracker-design.md).
Delivers the document/permission substrate the combat clock builds on, with no intents, gates or
UI yet (those land in M14b–d). Grows the engine-defined doc-type registry from 17 to 21: `combat`
(world-level, scene-bound, holding the resolved turn order and the snapshotted movement-resource
chain), `combatant` (a child document of `combat`, `parent_id`-linked rather than `embedded` — an
embedded child cannot be redacted to true absence without renumbering its siblings, and a hidden
combatant needs exactly that), `resource-registry` (a singleton config doc, engine-shipped empty —
named resources like movement are data, not built-in), and `effect` gaining a typed `engine` band
(`active`, `transfer`, an optional clock-bound `duration`) so effect state is no longer
system-only. Adds the `CombatDefaults` override chain (system → world → scene) for the movement
resource/interpretation/enforcement/turn-control defaults a combat snapshots at start, plus the
server-side resolver that folds the chain. Ingress: all four types join
`is_engine_doc_type`/`normalize_engine`, are `deny_unknown_fields`, ts-rs exported and re-exported
through `@shadowcat/types` → `@shadowcat/core`, and run through the existing
`validate_engine_tree` chokepoint. Client builders (`buildCombatDoc`, `buildCombatantDoc`,
`buildResourceRegistryDoc`, `buildEffectDoc`, `seedResourceRegistryIfAbsent`) land in
`@shadowcat/core`, matching the document shape without wiring any UI to them.

Closes a pre-existing whole-document hide/reveal gap that predates this milestone and applies to
every doc type, not just combat: a permission change (an `/owner` or `/permissions/default` write)
never propagated live before this — a recipient who newly gained or lost whole-document READ on an
`Update` got neither a synthesized appearance nor disappearance, only silently stale or missing
state, because `filter_command`'s redaction conjunction previously only ever narrowed or widened
field-level visibility within an already-visible document. `OpSnapshot` gained
`permissions_before_commit`/`owner_before_commit` (captured by both `apply_command` and
`apply_intent`'s snapshot-building loops), and `filter_command`'s `Update` arm now synthesizes a
`Create` (of the filtered current document) when a recipient's whole-document READ transitions
denied→granted within that op, and a stub `Delete` (identity/placement only, every content band
and `permissions` emptied) when it transitions granted→denied — this is what makes hidden-combatant
reveal/hide (D9 in the design) live rather than requiring a resync. A buddy-check on this change
caught and fixed an unsound `owner_at_commit`-vs-`owner_before_commit` approximation (the
token-ownership-floor case) and a duplicate-synthesis bug on multiple same-`doc_id` Updates in one
command; both are closed and test-pinned.

**Effect ingress rule (external consumers):** now that `effect` is engine-defined, an `effect`
document without an `engine` body is rejected at ingress — a breaking change for any out-of-tree
system module that embeds effects. A consumer must move `active`/`transfer` from
`system.mechanics` to the engine band and send that band on every effect `Create` before running
against a server carrying M14a — pre-customers, so there is no migration path or compatibility
shim.

#### M14b — Combat clock ✅
**COMPLETE.** Design:
[`superpowers/specs/2026-08-28-m14-combat-tracker-design.md`](superpowers/specs/2026-08-28-m14-combat-tracker-design.md).
Builds the combat clock's server-owned transition layer and per-turn movement-budget gate on top
of M14a's document substrate. Excludes client seams/hooks and any tracker UI (`M14c`).

Adds a fourth settings tier ahead of the existing world→scene chain: `system-defaults` (a
world-scoped singleton the active `SYSTEM_CONTRACT`-winning module's `Module.systemDefaults`
upserts on GM join, via `systemDefaultsUpsertOps`) sits between the engine-shipped fallback and
`world-settings`, so the full precedence for every world setting — scene defaults, pathfinding,
animation, and the new combat defaults — is engine → system-defaults → world → scene.
`resolve_combat_rules(system, world, scene)` is the sole server-side resolver of this chain for
combat; `resolveSettingProvenance` is its client-side, per-setting-path mirror.

Effect lifecycle policy and formula durations: `EffectEngine` gains `lifecycle`/`resolved`
lifecycle flags (`on_advance`/`on_combat_end`/`on_turn_end`) and `Duration` gains a client-resolved
`remaining` count read back from the formula the client's own library evaluated — the server never
evaluates `Formula::Text` and skips any effect whose lifecycle or remaining count is still
unresolved, on both the per-boundary tick (`combat::effects::tick`) and lifecycle-policy expiry
(`combat::effects::expire_by_policy`). *(Superseded by M14c-1: the server evaluates
`Formula::Text`; the client-resolution model described here is retired and M14c-2 rewires these
transitions.)*

An effect's HOST (the document embedding it) and its `Duration.anchor` (the combatant whose clock
moves it) are independent axes: `combat::effects::collect_effects` walks the collecting combatant's
own hosts for unanchored or self-anchored effects AND every other host in the combat for effects
explicitly anchored to it, deduplicated by `(host, path)`. An effect living on one combatant's actor
but anchored to another therefore ticks, expires and is captured on the anchor's clock, and is
claimed by neither combatant twice.

Turn history: `combat-history` (`permissions.default: none`, GM-only egress) records/rewinds/
fast-forwards a combat's turn boundaries — `combat::history::append_record`/`restore`/
`fast_forward`. A record is captured at EVERY boundary a transition crosses, including the
auto-resolved intermediate steps (an `Event`'s turn, a hidden combatant's turn under
`TurnControl::OwnerMayEnd`), so a rewind can land on one of those and replay it; every such capture
within one transition folds into the single history write that transition emits, never a second
`Update` against the same document. Each record narrows its combatants to a `CapturedCombatant`
(id, name, permissions, owner, engine, system) rather than a whole `Document` — `scope`, `doc_type`
and `parent_id` are all DERIVED from the combat by `combat::history::rebuild_document` rather than
stored per entry, since a combatant is always a `combatant`-typed child of its own combat — and
retention holds TWO independent bounds: `MAX_TURN_HISTORY` (200) records, and a serialized-byte
ceiling at 90% of `MAX_SYSTEM_BYTES` — a count cap does not bound serialized size, which is the only
thing `validate_system_size` refuses on, and that refusal would roll the whole transition back and
wedge the clock. Both evict oldest-first, with redo-branch truncation on a new record past the
current cursor. A history push always replaces the
document's whole `/engine` band (`whole_engine_replace`) rather than writing into `records` by
index — `data::command::set_pointer` can only replace an in-bounds array element, never grow one, so
an append is structurally a whole-array replace, not a per-index write. A rewind refuses up front
with `CombatError::RewindUnreachable` when the clock state the target boundary describes would not
be a valid `CombatEngine` — checked by running the prospective post-image through
`CombatEngine::validate` itself, so the two never restate the same rule. The reachable case is
`rewind_restore` off with a boundary whose `turn` names a combatant since deleted and dropped from
`/engine/order` (an exhausted `Event`): nothing restores it, so the write would leave `turn` naming
an id absent from `order`. Distinct wording is safe there — `CombatRewind` is GM-only.

Eight combat intents (`CombatStart`/`CombatPause`/`CombatEnd`/`CombatAdvance`/`CombatRewind`/
`CombatSort`/`CombatRoll`/`CombatResource`) dispatch through `combat::handle_combat_intent`: loads
a `CombatSnapshot` (one combat, its combatants, hosts, history, registry, sibling active combats,
and the resolved chain, gathered in one read), authorizes (GM-unconditional; a non-GM only as a
named combatant's effective owner holding whole-document `cap::READ` — resolved through the same
`effective_owner`/`resolve_access_world` authority document egress uses, never a predicate
re-derived from `permissions.default` alone — for `CombatAdvance` under `TurnControl::OwnerMayEnd`
as the current turn's owner, or for `CombatRoll`/`CombatResource` as the owner of every named
combatant AND additionally holding the write capability `required_cap_for_path` maps `/engine` to;
`CombatAdvance` demands no such write capability, since its combatant writes are server-computed
clock consequences rather than caller-authored content), resolves the
matching pure `transition` function into one command's ops, and commits them as a single
server-authored write via `Room::commit_combat` under `WriteOrigin::CombatTransition`. That origin
has no wire representation a client can construct, and its effect is an EXEMPTION rather than a
requirement: a batch carrying it skips `apply_intent`'s ordinary per-op capability floor (so one
combatant's owner-authorized `CombatAdvance` may write every other combatant's recoveries and their
hosts' embedded effects), while every other check — scope, size, engine, containment, singleton,
one-active-per-scene, immutable-envelope paths, OCC — still runs regardless of origin. No
combat-document write is refused merely for lacking the origin: a GM's ordinary
`WriteOrigin::Client` `Intent` writes combat documents freely, because `resolve_access_world`
already grants it.
Every refusal renders through `CombatError`'s own `Display`, collapsing every case that could
disclose a hidden combatant (`NotFound`/`Forbidden`/`NotRunning`/`Data`) to one identical wording.

Unified movement cost and the per-turn movement-budget gate: `scene::grid_shape`'s private
`step_cost` stays the sole diagonal-rule pricing function — both `pathfinding::astar_leg` and
`move_exec::execute_move` reach it only through `GridShape::neighbors_with_cost`, never a
duplicated cost table, so a router preview and the executor can never price a diagonal step
differently. `Room::execute_move` resolves the scene's active combat and the moving token's
combatant (`SceneEcs::active_combat_for_scene`/`SceneEcs::combatant_for_token`) under the same ECS
read guard as every other gate input. The gate reads `MovementRules` only — `TurnControl` governs
who may send `CombatAdvance`, never this gate — and decides on two independent axes: under
`Enforcement::Hard` a non-turn-owner is REFUSED outright (`MoveReject::NotYourTurn`, surfacing as
the generic `DataError::Forbidden`, never a truncation to zero), while an unresolvable budget (the
combatant carries no entry for the combat's movement resource, or `Interpretation::PerCell` with no
scene `grid.distance.per_cell`) refuses independently of enforcement mode
(`MoveReject::BudgetUnresolvable`), since even `Warn`/`None` still need the number to decrement.
Under `Hard` an affordable-prefix truncation applies to the turn owner's own move. A GM is exempt
from all three (refusals and truncation) exactly as on every other gameplay gate, and so is a mover
who lacks whole-document `cap::READ` on the resolved combatant — a refusal or truncation there
would disclose both the combatant's existence and its exact budget. That readability is the SAME
decision document egress makes (`SceneEcs::combatant_for_token` returns the `Access`
`SceneEcs::ctx_access` resolves through `effective_owner_via` + `resolve_access_world`), never a
predicate re-derived from `permissions.default` alone: a per-user `permissions.users` grant on an
otherwise-hidden combatant makes the gate apply, and a per-user override on an otherwise-readable
one makes it stand down, each moving in lockstep with what that mover receives on the wire. That
lockstep is scoped to PER-DOCUMENT permissions; the world-capability-default half is deliberately
not, since `Room::execute_move` reads `world_cap_defaults` fresh per move while WS egress reads it
once per connection (a defaults change takes effect on the next reconnect). That window has TWO
shapes, in opposite directions. A world-level READ GRANT reaches the gate before it reaches
egress: the mover is bound by a grant already authoritative, and delivery follows on reconnect —
narrow, admitting nothing egress would not eventually deliver. A world-level READ REVOCATION is
the inverse and fails OPEN, because `set_world_capability_defaults` REPLACES the whole
`WorldCapDefaults` rather than extending it: a mover whose `cap::READ` on the combatant came only
from a world grant loses it from `Room::execute_move`'s fresh read at once, the gate stands down
entirely, and they move UNBUDGETED while their still-connected session's cached defaults keep
delivering the document. `resolve_access_world` being additive does not bound this — the defaults
value it reads is what shrank. Accepted as a documented residual (a gameplay-budget laxity with no
disclosure component, closing on the mover's next reconnect), and specific to this gate:
`combat::authorize` reads the same world defaults fresh per intent and fails CLOSED on the same
revocation, briefly refusing a legitimate owner instead. The gate
commits the move in TWO separate commands
rather than one: the token's
`/engine/x,y` position write lands unconditionally under `WriteOrigin::Client`, and the combatant's
resource decrement lands as a SEPARATE `WriteOrigin::CombatTransition` commit only after the
position commit succeeds. This split is itself a fix: an earlier single-commit design that bundled
the position write and the decrement under one `CombatTransition`-tagged batch let the decrement's
origin waive `apply_intent`'s ownership check for every op in that same batch, including the
position write — any authenticated non-GM could move any other player's token during combat by
naming their `token_id`. Splitting the commit closes that bypass; a decrement-commit failure
(e.g. a genuine concurrent write) is logged and never rolled back into the already-committed
position move.

Closes the three `docs/TODO.md` deferrals this milestone unblocked: the two grid-parity tests
(`router_preview_cost_equals_executor_cost_per_diagonal_rule`,
`continuous_smoothed_preview_cost_equals_executor_cost`) pin the unified-cost invariant, and
`a_swap_batch_deactivating_then_activating_on_one_scene_passes_in_either_order` closes the
one-active-combat-per-scene batch-ordering gap the M14a delivery note left open.

**Not built here:** `AppContext.combat`/client hooks, the tracker module/UI, and the client-side
resolved-number writes an effect's formula library performs against `Duration.remaining` and
`CombatantResource.current`/`.max` — all land in M14c–d. *(Superseded by M14c-1: those writes are
never built; the server evaluates the formulas itself — see the M14c-1 entry.)*

#### M14c-1 — Server formula engine + invariant 6 ✅
**COMPLETE.** Design:
[`superpowers/specs/2026-08-30-m14c-1-server-formula-engine-design.md`](superpowers/specs/2026-08-30-m14c-1-server-formula-engine-design.md)
(its §1 is the six-sub-project decomposition of M14c; its Appendix A is the whole-codebase audit
that found the "client resolves, server skips" misreading in five subsystems). First of six.

The server gains `crate::formula`, an exact behavioural twin of `@shadowcat/formula`: `types`
(the nine `FormulaErrorKind`s with the client's kebab-case tags, `FormulaValue`, the four caps),
`lexer::tokenize` (UTF-16 positions and length, so an astral character counts as two on both
sides), `parser::parse` (the same grammar, arity table, node and depth caps, and `detail`
wording), `evaluate` (left-to-right first-error-wins, float `/`, truncated `%`, `js_round` ties
toward +∞ with JavaScript's `-0` sign — never `f64::round`), `graph::resolve_all` (memoized,
sorted roots, canonical smallest-member cycle detail, visit cap, an explicit heap stack with a
restart placeholder the driver always discards), and `resolver::SystemLeafResolver` — the
engine's one reference-semantics decision: a dotted path reads literally from a document's
`system` band, a number leaf is the value, absent is `unknown-ref`, anything else is `type`. The
library never panics (`formula::proptests`) and never returns a non-finite `Ok`.

One conformance corpus (`src/client/formula/src/__fixtures__/conformance.json`, 55 expression +
7 graph cases) is read by `conformance.test.ts` and by `formula::tests::conformance`; every case
asserts the value or the error kind AND `detail`. Sabotage evidence: flipping "float division"
to 3.6 failed `expression: float division` (vitest) and `every_expression_case_matches` (cargo);
restored byte-identical. The corpus pins `round(0.49999999999999994) = 0` because the buddy check
CONVERGED on the opposite — both reviewers derived `1` from a `floor(x + 0.5)` model of
`Math.round`; Node returns `0` and the Rust floor-difference form was right — so the runtime, not
reasoning, now arbitrates that case. A graph node cannot hand `resolveAll`'s `get` straight to
`evaluate` (its `callResolver` try/catch swallows the restart signal); both harnesses collect refs,
fetch each, then evaluate.

`Formula::validate` runs the parser at ingress, so a stored `Formula::Text` always parses;
`MAX_FORMULA_CHARS` is gone (the parser's `MAX_FORMULA_LENGTH` is the cap). The Task 9 buddy
check found that lifecycle formulas under `CombatEngine.effect_lifecycle` and the three
`CombatDefaults` containers (`system-defaults`, `world-settings`, `scene`) reached storage
unvalidated — `EffectLifecycleDefaults::validate`/`CombatDefaults::validate` now run from
`CombatEngine::validate`, `SystemDefaultsEngine::validate` and the new
`WorldSettingsEngine::validate`/`SceneEngine::validate` (the `scene` and `world-settings`
`normalize_engine` arms validate instead of only round-tripping) — and that a GM `Update` on a
`combat-history` record could store a captured formula `combat::history::restore` would later
fail to write back; `CombatHistoryEngine::validate` now recurses into every captured combatant
and effect band.

ARCHITECTURE §2 invariant 6 is rewritten to what it means: the server never decides what a
`system` value MEANS and runs no third-party code, DOES evaluate the engine's own grammars over
`system` leaves a formula names, and by default computation runs on the server — the client
requests. §4's sandbox row, §5's Deno rationale, §6's "derived values are computed, never stored"
and the four-tier-chain sentence, PLAN's Phase-3 parking line, the M13 exclusions line, the M14b
paragraphs, the M14/M14b spec rows (D4, B5, §4.2) and `creating-a-system.md` carry the
correction or a superseding pointer. Skills updated in the plugin checkout (core,
documents-permissions, formula, combat) through the reviewed skill-update gate.

**Not built here:** consumer wiring of the evaluator — `transition::recover` still applies only
`Formula::Number` and `combat::effects::tick`/`expire_by_policy` still skip an unresolved effect
(M14c-2); world-config authority (M14c-3); notation references and the chat channel (M14c-4);
the templates merge (M14c-5); the combat client seams (M14c-6).

#### M14c-2 — Combat resolution server-side ✅
**COMPLETE.** Branch `m14c-2-combat-resolution`, executed mainline (Fable) from
[`superpowers/specs/2026-08-30-m14c-2-combat-resolution-server-side-design.md`](superpowers/specs/2026-08-30-m14c-2-combat-resolution-server-side-design.md)
and its plan; two buddy-check checkpoints (both converged) plus the final two-reviewer branch
review. Second of six.

The combat clock now evaluates every formula it acts on. `combat::eval` owns the contracts:
`formula_host` (the token-embedded actor copy, else the linked actor — the ONE host-precedence
rule), `eval_formula`, `resolved_resource` (Mirror = pure derivation; a Tracked `max` is
evaluated, a negative result clamps to 0), `lifecycle_flags` (authored formula →
`CombatEngine.effect_lifecycle` → engine fallbacks), `duration_amount` (floor; below 1 refused).
One stored home per value: `CombatantResource.max`, `EffectLifecycle.resolved` and
`ResolvedLifecycle` are gone; an absent `Tracked` entry or an untouched countdown reads as FULL
and materializes on first change (lazy-full — no join-time seeding, uniform across combatant
kinds). An evaluation failure skips its one write and surfaces as ONE GM-only
`MessageKind::System` notice per transition (`eval_notice`, deduped, each detail prefixed with
the combatant's name or id); the clock never stops on a bad formula. `CombatResource` refuses
Mirror-bound keys and clamps against the evaluated max.

Egress: a combatant `Create` carrying no explicit `/engine/resources` property override is
stamped `Visibility::OwnerOrGm` at `apply_intent` ingress (an explicit entry, `all` included, is
respected; `buildCombatantDoc` mirrors the stamp) — stored resource scalars default to the
trusted tier, closing the whole-move-scalar class for combat numbers.

Movement: the ECS caches the `resource-registry` singleton beside the other config docs;
`budget_gate_for_token` + `resolve_budget` — ONE resolution shared by `Room::execute_move` and
`handle_pathfind` — derive the budget through `combat::eval::resolved_resource` over
`SceneEcs::combatant_formula_host`'s document. Absent entries read as a full budget (the
decrement materializes them with a Null OCC pre-image); a Mirror binding or evaluation failure
is unresolvable (refusal for enforced callers, free-move-no-decrement for exempt ones).
`SceneEcs::pathfind` gains `budget_cells`: the grid engine cuts by per-step replay, the
walls-only continuous engine by `navmesh::truncate_at_budget`'s span cut, and EVERY
budget-boundary comparison — both cuts and the executor's own stop — runs through the one
predicate `pathfinding::budget_admits_step`. `PathOutcome`/`PathResult` gain `truncated`;
refusals reuse the generic wording and the clamp binds only enforced `Hard` callers, so a hidden
combatant discloses nothing through previews. Parity pinned by
`budget_clamped_preview_last_point_equals_executor_stop` (sabotage-verified with a whole-cell
perturbation; a half-cell one is absorbed by integer step costs — recorded, not kept).

Review fold-ins beyond the above: combatant/host identity in failure details (the notice dedup
cannot collapse distinct combatants), the Event exemption removed from `recover` (spec-true
uniform recovery), stale `effect_cleanup`/skill prose corrected. Client: `ResolvedLifecycle`
removed end to end; scene-tools test doubles carry `truncated`. Accepted residual: documents can
change between a preview and the move, so a preview is advisory — the executor re-resolves at
move time.

#### M14c-3 — World-config authority ✅
**COMPLETE.** Branch `m14c-3-world-config`, executed mainline (Fable) from
[`superpowers/specs/2026-08-30-m14c-3-world-config-authority-design.md`](superpowers/specs/2026-08-30-m14c-3-world-config-authority-design.md)
and its plan; one buddy-check checkpoint (the `ConfigSeed` ingress gate, converged) plus the
final two-reviewer branch review. Third of six.

Every world-config singleton is now server-authored. A new server-only
`WriteOrigin::ConfigSeed` commits seed ops built by `data::world_seed::missing_config_ops` —
ONE ops-builder deciding what is absent or drifted, with callers differing only in commit
transport: `create_world` seeds all ten config singletons at creation (author = the creator);
the WS world-join path lazily reseeds whatever is missing (`ws::conn::reseed_world_config`,
attributed to the world's first GM by sorted user id; a lost seed race is swallowed, a world
with no GM is skipped); and `set_world_enabled_modules` runs the same pass to refresh
`system-defaults`. The engine seed bodies moved to Rust (`FactionRegistryEngine::seed` and
siblings; `SINGLETON_DOC_TYPES` now gates all ten config types). A system package declares its
defaults in `module.json` `systemDefaults` (validated against `SystemDefaultsEngine` at scan,
warn-and-ignore on invalid; at most one enabled `shadowcat.system` provider per world; client
writes to the `system-defaults` singleton are rejected outright — `ConfigSeed` is the only
origin that may author it). `WorldSettingsEngine` became an `Option`-lifted overlay sharing
`SystemDefaultsEngine`'s member shapes: the engine literals live once on
`WorldSceneDefaults::default`/`Pathfinding::default`/`AnimationSettings::default` (the
client's `DEFAULT_WORLD_SETTINGS` is the asserted mirror), `resolve_scene` folds per leaf, and
the settings UI's reset CLEARS the leaf (writes null) instead of writing a client-resolved
literal — provenance is structural (a present world leaf IS the override). Client seed paths
(the game-settings five-singleton seed, the chat/faction/condition registry seeds,
`systemDefaultsUpsertOps`, `Module.systemDefaults`, `seedResourceRegistryIfAbsent`) are
deleted. Integration suites moved to the production-shaped world: the first join's seed
command occupies seq 1, and absolute event-count assertions became post-seed baselines.

#### M14c-4 — Dice references + chat channel ✅
**COMPLETE.** Branch `m14c-4-dice-references`, executed mainline (Kimi) from
[`superpowers/specs/2026-08-31-m14c-4-dice-references-chat-channel-design.md`](superpowers/specs/2026-08-31-m14c-4-dice-references-chat-channel-design.md)
and its plan; two buddy-check checkpoints (both converged, one debate round each, nothing unresolved) plus the
final two-reviewer branch review. Fourth of six.

The server resolves dice-notation references itself. `formula::template` is the Rust behavioural twin of the
TS template rewrite (recognizer chain + `claimNotationFunction`, `1d` synthesis, labeled substitution, UTF-16
positions), pinned by a new `templates` section of the shared conformance corpus (31 cases both suites read;
sabotage/mutation evidence recorded per commit). One design change the campaign found in flight:
the template grammar learned the notation `fn_call` vocabulary — every roll now runs through the
scan, so `floor(101d6/2)` would otherwise read `floor` as a stat reference and regress;
both twins, the corpus, and the parity gate (now three declarations for modifiers AND for
the function list) moved in one commit, and the final review caught that the reservation must
tolerate spaces/tabs before the paren (`floor (2d6)`), matching the dice parser's token-level rule. `chat::rolls::execute_roll`/`validate_formula`
substitute references pre-parse: chat rolls bind to the send's already-validated
`actor_owner` (a token's embedded actor copy, else its linked actor — one shared
`embedded_actor_copy` extraction, the combat precedence rule), `CombatRoll` binds per-entry
through `combat::eval::formula_host`; unbound ⇒ `unknown-ref` refusal; buttons validate
structurally with a placeholder zero and store the raw template, resolving per clicker at
click (the composer's sticky speak-as lifted to ui-kit session state `SpeakAs` so the card
resolves the clicker's binding). The stored `RollEmbed.formula` keeps the author's template;
recalc re-derives from the stored `spec`/`raw`, never re-resolves. `MessageEngine.channel`
is validated against the world's channel registry at ingest (chat + `CombatRoll`;
`ChannelRegistryEngine::validate` wired into `normalize_engine`; ~105 re-fixtured tests
re-anchored, one e2e caught at review). Two review fold-ins: `js_number` normalizes `-0`
(JS parity, corpus-pinned — serde_json preserves `-0.0`); the spec was amended in-range to
the as-built shapes. Client: `resolveNotationTemplate` re-scoped to preview/authoring docs;
GM pseudo-channel targets the registry's first channel; the last channel can't be removed.

#### M14c-6 — Combat client seams ✅
**COMPLETE.** Branch `m14c-6-combat-seams`, executed mainline from
[`superpowers/specs/2026-09-02-m14c-6-combat-client-seams-design.md`](superpowers/specs/2026-09-02-m14c-6-combat-client-seams-design.md)
and its plan. Sixth of six.

Server: `ServerMsg::CombatResult { request_id, seq }` answers an accepted `combat_*` intent
(originator-only; a rejection still yields only `CombatError`); a shared `ws::room::resource_cells`
helper backs both the `Hard`-enforcement truncation ceiling and the new `PathResult.budget_cells`
disclosure (present under any enforcement level whenever the mover's budget resolves — `None` for
a hidden combatant, a non-combatant token, or an unresolvable binding). The `"combat"` derived
scene channel (`CombatsPayload`/`CombatView`/`CombatantView`/`ResolvedResourceView`) mirrors
`resolved_footprints`'s two-gate egress: whole-document `cap::READ` plus the `/engine/resources`
property-tier visibility, with every resource number resolved per recipient through the shared
formula host — a GM, an owner, and an outside observer of the same combat can see different
numbers from the same combat state. `combat_start` re-derives `movement`/`turn_control`/
`effect_cleanup`/`rewind_restore`/`forward_restore`/`effect_lifecycle` from the resolved defaults
chain (scene > world > system `CombatDefaults`) every time it runs — these fields are a snapshot
of that chain at start, not authored state carried over from `Create`; an override belongs on the
scene's `engine.combat`.

Client (`@shadowcat/core`): `WsClient.combat()`'s pre-M14c-6 correlation was an author-echo FIFO —
a self-authored `event` with no `combat_result` resolved the oldest pending entry regardless of
which intent it actually answered, a defect present since M14b. Fixed in this range: an entry now
resolves only once both its `combat_result` has arrived and `nextExpected` has advanced past its
seq, correlated by `request_id`. `CombatController` (`CombatApi`, `COMBAT_SERVICE`) composes reads
over the optimistic document view with the `"combat"` channel, the eight `combat_*` clock intents,
and document helpers (create/add/remove/hide/reorder/setInitiative) built on `dispatchIntent`;
`ENGINE_COMBAT_DEFAULTS`/`newCombatEngine` are pinned against a single JSON fixture both a Rust
test and a Vitest test read. The first nine `CoreHooks` entries (`combat:start`/`end`/
`round-start`/`round-end`/`turn-start`/`turn-end`/`rewind`/`effect-tick`/`effect-expired`) derive
purely from an applied command's document delta (`deriveCombatHookEvents`), emitted in seq order
by `CombatHookEmitter`; `WorldSession` captures pre-images only for commands `commandTouchesCombat`
admits, so an ordinary token drag pays nothing.

Shell/ui-kit: `WorldSession.combat`/`COMBAT_SERVICE` wired at construction (before any world is
entered — `CombatControllerDeps.world`/`role` are live getters, not construction-time snapshots,
because of that ordering); `AppContext.combat` exposed to every module and Svelte surface;
`setAppContextForTest` defaults it to a real `CombatController` over the fixture's `documents`.
scene-tools' `requestRoute` labels a `Warn`-enforcement overage ("35 ft · 10 ft over budget",
`ROUTE_WARN_COLOR` stroke) or a `Hard`-enforcement stop ("stops at budget", polyline unchanged —
the server already truncated it) beside the plain budget label; the pre-existing `arrested` `⚠`
suffix composes with either. A core e2e spec drives two real `WsClient` connections against the
real `test_server` binary through one GM/player scenario, confirming `combat_result` correlation,
identical `combat:*` derivation across both clients' own filtered document streams, per-recipient
channel visibility (a hidden combatant reaches the GM's store only), and the player's own
`budget_cells` preview under `Warn`.

Decisions of note: the controller lives in `@shadowcat/core` (framework-neutral), not ui-kit;
resolved numbers come from the server-derived channel only, never re-evaluated client-side; hook
derivation reads the authoritative `DocumentStore` pre/post image, never the optimistic view (a
predicted event a rejection would have to un-emit); an unresolvable `turn` still emits its hook
rather than being suppressed.

Post-close fold-ins (two-reviewer findings on the range): turn hooks derive from the
`combat-history` records a command appended (`crossedRecords`/`turnWalk`) instead of inferring
intermediate turns from `lifespan`/delete deltas — a `lifespan: null` event's turn and a
same-actor lap (the coalesced `/engine/turn` write folds to a same-value change) were invisible
to every recipient, the GM included; the GM-only history reaches the GM alone, so a player's
hooks are the combat document's endpoints (a subsequence). One movement-budget resolution,
`combat::budget::resolve_movement_budget`, now backs the gate, the `"combat"` channel and the
route preview — the channel had priced a `Mirror`-bound movement resource the gate refused.
`ToolRail` wires `AppContext.t` (the overage/stop labels rendered a hardcoded English fallback
in every locale) and builds its controller argument `satisfies HostToolContext`, so an
AppContext-supplied seam can no longer be omitted without a type error; `fallbackT` is gone and
`ToolContext.t` is required. `WorldSession.dispatchIntent` reports a dropped intent (`false`)
and `CombatApi`'s document helpers throw `CombatClientError` `"not-connected"` instead of
returning an id for a discarded op. `parseCombats` reports a malformed frame through the
session logger, never `console.warn`. The core e2e asserts the GM's exact nine-event list
(the event's turn pair included) against the player's seven-event subset.

#### M14d — Tracker module + settings editors ✅
**COMPLETE.** Branch `m14d-tracker`, executed mainline from
[`superpowers/specs/2026-09-02-m14d-tracker-module-settings-editors-design.md`](superpowers/specs/2026-09-02-m14d-tracker-module-settings-editors-design.md)
and its plan. M14c-5 (templates merge server-side) remains open, so the overall M14 milestone
does not close with this entry.

`@shadowcat/module-combat-tracker`: the default combat tracker panel (order 2, launcher-closed,
`⚔️`), composed from `CombatHeader` (clock controls gated by `CombatAffordances`, the two-click
End confirm, "Roll all"), `CombatantRow` (name/conditions/initiative/per-resource cells, GM-only
hide/remove/drag), and `AddCombatants` (adds the current token selection, authors one-off
events). `model.ts`'s pure helpers (`rowsFor`, `moveInOrder`, `rollTargets`, `firstChannel`,
`formatResource`) and `reorder.ts`'s pointer-drag state machine back the panel; `TurnBadge`
lights the launcher item on the viewer's own turn only. `resolveSettingProvenance`'s
`SettingPath` gained the six remaining `CombatDefaults` leaves (`effectCleanup`/
`rewindRestore`/`forwardRestore`/the three `effectLifecycle` leaves), pinned against
`resolve_combat_rules` by the shared JSON fixture pattern.

`@shadowcat/module-game-settings` gained three editors: `CombatSettings` (world-tier chain
editor — one control per `CombatDefaults` leaf, each with a provenance hint and reset, plus an
effective-rules summary for the selected scene), `CombatSceneOverrides` (the same eight controls
scoped to the selected scene, Inherit falling through to world), and `ResourceRegistryEditor`
(add/remove entries, per-kind formula fields — Mirror `value`; Tracked `max` + four recovery
boundaries — each coercing a number-or-formula string via `parseFormula` with an inline error on
failure). Every combat-leaf write replaces the whole `/engine/combat` object (`set_pointer`
cannot create a missing parent from a leaf sub-path), collapsing to `null` when empty.

`SystemTreeEditor` gained the affordances a `system` leaf author needs: `addField` takes the key
(and an optional initial value, coerced to a JSON number when it parses as one) from the author
instead of seeding a random opaque id, and every object key renders as a rename `<input>` that
dispatches one atomic Update (remove-plus-insert against `setField`'s OCC edit path, preserving
the field's position under its parent) rather than a fixed span — a same-render or a same-batch
collision against the target key is refused, never silently merged.

Playwright: `combat-tracker.spec.ts` (full turn cycle across a GM and invited player — create/
add/roll-all/start, turn advance, an exhausting event, hide/reveal, rewind, end, a compact
smoke) and `combat-settings.spec.ts` (the resources + chain editors driving a real
movement-budget gate — `data-last-move-outcome` truncated under `hard`, executed under `warn`).
`combat-settings.spec.ts` authors a `PlayerChar` actor with a named `system.speed` leaf through
the actor sheet's `SystemTreeEditor`, then references it by name (`"speed"`) from the movement
resource's `max`/`turnStart` formulas — the design's actual scenario, evaluated through
`crate::formula`'s `SystemLeafResolver` against the linked actor, not a numeric-literal stand-in.

Docs-site: new `modules/combat-tracker.md` page + index row; `modules/game-settings.md` gained
the three combat editors. Skills: `shadowcat-codebase-combat`, `shadowcat-codebase-client-shell`
and `shadowcat-codebase-sheets` updated in the plugin checkout for the new UI layer over
already-built seams.

### M16 · Layout + theming completion ✅
Branch `m16-layout-theming`, executed mainline (Kimi) from the approved design
`docs/superpowers/specs/2026-08-31-m16-layout-theming-completion-design.md`; plans
`docs/superpowers/plans/2026-08-31-m16a-theme-engine.md`,
`...-m16b-layout-completion.md`, `...-m16c-user-themes-styling-modes.md`. M16 is
complete in three sub-milestones.
M16a (theme engine): the ui-kit theme data module (`THEME_TOKEN_NAMES`, 46 tokens;
`BUILTIN_THEMES` slate-dark/slate-light/contrast-dark; `resolveTheme` + custom-theme
sanitizers) and the `ThemeController` singleton (`theme`, `activeTheme`) writing every
token and the color scheme as inline styles on each registered document's root — pop-out
windows via `registerDocument`, so every open window follows a swap. Persistence rides
`UiState.global.theme` through the sessionState leaf-key patch pipeline plus a
localStorage mirror (`THEME_MIRROR_STORAGE_KEY`) the `main` entry applies pre-login, so
neither the login screen nor the first paint flashes the default. Stage canvas runtime
recolor (`RenderEngine.setThemeColors` over a named `ThemeColors`), all dockview chrome
skinned onto theme tokens (with the library's own theme class bridged off), the settings
theme picker, a token-mismatch sweep, an executable WCAG contrast audit of the built-ins,
and a stylesheet↔theme-data parity test. e2e: theme switch applies immediately, persists,
survives reload.
M16b (layout completion): the layout tree carries `popouts: PopoutWindowLayout[]` (one
record per window — engine-minted key, tab-ordered panels, screen-absolute rect, dormant
marker) with the `withPopouts` codec migration (a legacy `poppedOut` id array becomes one
single-panel window per id, key derived deterministically); ops `popOut` (carries
key/rect), `updatePopoutGeometry`, `popOutInto`. `apply()` reconciles already-floating
panels onto the tree rect instead of resetting them; floating windows move with Arrow
keys (Shift for the coarse step) and resize with Ctrl+Arrows; resize hit targets meet the
24/44px a11y floor. Popout geometry is captured from the live window, never the event
payload — vendored dockview-core 7.0.2 populates screenY from screenX (logged in
`OPEN_BUGS.md`). The restore flow: dormant records survive rehydrate, the
`panels.popoutRestoredFloating` notice carries a Reopen action (info notifications with
an action never auto-dismiss), `flushPendingNotice` withholds action notices until
`restorablePopouts()` is non-empty (PanelHost re-flushes on `visibleRegs`), and
`restorePopouts()` reopens each window in one user gesture. Found in flight: a
stale-tree `apply()` from a resizeZone op yanked panels out of in-flight popups —
`#pendingPopouts` guards both placement loops in `DockviewEngine.apply`;
`placeFromPersistedLocation`'s popped-out branch restores the dormant record so
trickle-prune cannot destroy the arrangement server-side. e2e: panels-floating.spec
(keyboard resize persistence; the popout/restore round trip).
M16c (user themes + styling modes): the settings `ThemeEditor.svelte` — name, base
theme, every curated color token via color inputs, per-token reset, advisory WCAG
contrast warnings (`contrastWarnings`/`CONTRAST_PAIRINGS`/`wcagContrast`) — with live
whole-app preview through `previewCustom(draft, owner)`, presentational only and never
serialized. Module styling modes: `Contribution.styling` host/isolated; isolated content
is wrapped by `Surface.svelte` and slot-classed by `PanelHost.svelte` with
`THEME_ISOLATION_CLASS`, whose rule (`themeIsolationCss`, generated from the default
theme's data, installed per themed document under `THEME_ISOLATION_SHEET_ID`)
re-declares every token at its engine default for that subtree only. External modules
ship a stylesheet via the manifest `style` field (schema-validated relative `.css`,
traversal rejected), installed as one link per enabled module by the world session with
disable/leave cleanup; the initiative-tracker example declares it and the
creating-a-module guide documents it. e2e: the custom-theme lifecycle — author, live
preview, persist, reload, delete with fallback to the default. Found in flight: a
component destroyed in the same flush that mutated controller state reads its `$state`
fields stale (minimally reproduced under Svelte 5.56.3) — the editor's teardown clear is
microtask-deferred and owner-scoped (`clearPreview(owner)`), and the preview entry is
`$state.raw` because the deep proxy breaks owner identity; the e2e settings re-open is
toggle-aware because the persisted panel layout may restore the panel open; typedoc
cannot attach nested `@param`s to an inline object literal nor `{@link}` a private.
Coverage: repo unit suites green (core 564, ui-kit 183, settings 42, panels 270, shell
127, render 192, scripts 427), full gate battery including strict typedoc
(`pnpm build:all`), and the full e2e suite 23/23 quiet. The close-out whole-branch
adversarial review found one Important issue — spec §F's drag-into-existing-popout
producer had never been wired (a will-drop on an open popout's group was silently
converted to a pseudo-edge dock; shipped now as `#handlePopoutWillDrop`, classifying via
`#popoutWindowKeys` ahead of `#toDropSite` with flat placement semantics and imperative
moving-locked joins) — and nine Minor items, all fixed in the same campaign: the
isolation sheet now re-declares `color-scheme`; `saveCustom` ignores a sanitizer-rejected
entry; the manifest `style` refine rejects backslash separators; module stylesheets
install only for modules that actually activated; the codec's referential guard rejects a
panel id in two live locations (dormant records are tombstones, not locations);
`#popOutPanel`'s success continuation skips a mid-flight-closed panel instead of ghosting
it; `describeOp`'s fallthrough comment is current (and `popOutInto` stays unnarrated by
design); PanelMenu documents the floating-window keyboard shortcuts; and the theme e2e
gains an isolation-under-non-default-theme case plus a multi-panel restore case. Skills
updated in the plugin checkout (panels rewritten to the
popouts-record model, client-shell theming bullet; plugin v1.4.1); the pre-existing
skill-citation drift naming unbuilt M14c/M17/M18 symbols (59 at the skills-corpus HEAD
baseline, zero added by M16) is logged in `POST_WORK_FINDINGS.md`.

### M15b · Asset browser + generic document Move ✅
Branch `m15b-asset-browser`, executed mainline (Fable) from the approved design
`docs/superpowers/specs/2026-08-30-m15b-asset-browser-design.md` and plan
`docs/superpowers/plans/2026-08-30-m15b-asset-browser.md`. M15 is complete.
Delivered, server: `Operation::Move { doc_id, parent_id, old_parent_id }` — the one write path
for the envelope `parent_id`, riding the ordinary intent pipeline. GM-only AND uncapped
(`WorldRole::Gm` whose resolved `Access.all` holds; `CombatTransition` exempt like the other
capability gates; stored `message` docs refuse it), OCC on `old_parent_id`, invert-by-swap,
no-op short-circuit; validity is Create-validity through the shared `check_parent_placement`
helper extracted from the Create arm plus `validate_containment`, and `check_move_acyclic`'s
batch-aware ancestor walk (the cycle check M15a found unreachable, now real — incl. the
same-batch create-then-move cycle). Both authoritative loops implement the arm (replay keeps
structural checks, drops capability/OCC); a moved folder recomputes its subtree's derived tags;
`filter_command`'s Move arm delivers verbatim iff whole-document READ holds at commit AND now
(generation-guarded; no transition synthesis — access never consults `parent_id`, test-pinned);
the scene mirror re-evaluates `is_scene_entity` (top-level despawns; source scene forgets, the
destination gains, region fields re-derive). Client: Zod member pinning the serde bytes,
`applyOperation` move arm, optimistic rollback; ts-rs regenerated.
Delivered, client: `@shadowcat/module-asset-browser` replaces the retired
`@shadowcat/module-assets` — reactive `FolderTree` (create, inline rename with OCC pre-image,
drag + accessible Move-to with the own-subtree drag guard, delete dialog mapping
reparent-vs-purge onto the new core `deleteAssetFolder`), `FilterBar` mapped 1:1 onto
`queryAssets` (name/regex exclusive) with leading-edge debounce + generation guard + keyset
load-more, `computeGridWindow`-virtualized multi-select `AssetGrid` (click/ctrl/shift; ordered
append mode with pick-order badges), `PreviewPane` (metadata, explicit-tag editor with derived
tags read-only, rename, byte Replace — restored deliberately: neither design section carried the
old panel's stable-UUID byte swap and dropping it silently would have been a capability
regression — download original + reconvert gated on `original_retained`, confirmed delete),
`BulkBar`, sequential `UploadQueue` (per-file progress/retry/abort; a partial-placement failure
surfaces done-with-warning and never re-uploads), drop-zones + file-input fallback, compact-mode
tree drawer. Pick mode: ui-kit `AssetPickController` + overloaded `AppContext.pickAsset`
(`PickAssetMultiple` → ordered ids; one active pick, a new request cancels the previous; settle
clears before resolving), rendered by `AssetPickOverlay` contributed into the new
`shadowcat.surface:overlay` core-ui surface (outside the layout grid; deliberately un-gated —
any member picks, while the browser panel contribution is `gmOnly`). Consumers converted:
scene-tools `AssetPicker` browse affordance; `VisualKindEditor`'s face/sheet/image single picks
through its shared snippet and frames as one ordered multi-pick replacing the list wholesale
(the in-editor `listAssets` grid deleted).
Decisions taken in the brainstorm (user-confirmed): fully generic Move from day one over
per-type opt-in; GM-only authz; modal pick over a floating panel; multi-capable seam converting
every picking surface. Found in flight: `AppContext.assets` was already the resolver, so the
pick seam is `pickAsset`/`assetPick`; a case-insensitive filesystem cannot hold
`uploadQueue.svelte.ts` beside `UploadQueue.svelte` (model renamed `uploadQueueModel.svelte.ts`,
one shared queue test file); the e2e sweep for retired panel testids initially missed
`panels.spec.ts`/`stage.spec.ts` because the grep output was head-truncated — re-swept
untruncated; hex-movement's final assertion raced panel-open under machine load while trace
screenshots proved the app state correct (assertion now waits for control visibility first);
the wildly slow e2e runs were machine contention from concurrent gate batteries — the suite is
19/19 in ~27s quiet. e2e: the carried multi-chunk-upload-found-by-tag scenario, a folder
re-parent through the accessible control (the Move op end to end), and the preview-pane
replace/delete flow. Coverage: 15 server Move tests (+ replay, egress ×5, ECS mirror ×3),
46 asset-browser module tests, consumer conversions, full repo gates + `build:all` green.
Pre-existing findings surfaced (not fixed here): 25 broken skill symbol citations in the
combat/formula/scene-rendering skills naming not-yet-built combat-resolution symbols — logged in
`POST_WORK_FINDINGS.md`.

#### M14c-5 — Templates merge server-side ✅
**COMPLETE.** Branch `m14c-5-templates-merge`, executed mainline (Kimi) from
[`superpowers/specs/2026-09-01-m14c-5-templates-merge-server-side-design.md`](superpowers/specs/2026-09-01-m14c-5-templates-merge-server-side-design.md)
and its plan; two buddy-check checkpoints (both converged) plus a final full-branch two-reviewer
review whose findings were folded in on the branch (spec §11, the post-review decision log).
Fifth of six.

The server now owns the entire template 3-way merge. `merge::plan::merge3`/`compute_pull`/
`compute_revert`/`plan_to_update`/`apply_resolutions` (with `merge::tree`/`merge::embedded`/
`merge::bands` beneath them) replace the retired TS engine, pinned by a 48-case conformance
corpus GENERATED from the TS engine's own live output before its deletion — the generation
transcript (`scripts/merge-corpus-generation.log`) is the equivalence evidence for the port, and
the one deliberate delta (the `/base` refresh emitted only when it changed) is recorded in the
fixture's own `amendments` key. Three intents
(`MergePull`/`MergePush`/`MergeRevert`) ride the `CombatRoll` reply pattern
(`ServerMsg::MergeResult`/`MergeError`): a compute-only first call applies a conflict-free merge
immediately or returns the conflict set; a resolutions call recomputes from live documents and
rejects (`StaleResolutions`/`UnknownResolution`/`Unresolvable`, each carrying the fresh outcome)
unless every submitted path is still a current conflict whose template side the current merged
shape can take — no server-side session state between calls. A push commits its instances one by
one (not atomically); every resolution is folded before the first commit, and a mid-loop commit
failure leaves the earlier instances committed, the fresh outcome reading them as `Applied`.
Authorization is derived against the ACTUAL computed `Update` (owner-or-GM plus every
capability the change paths require, the same `required_cap_for_path` predicate `apply_intent`
uses), never a guessed band list; authorized writes commit under a new
`WriteOrigin::TemplateMerge`, mirroring `CombatTransition`/`ConfigSeed`. `MergePush` reports each
same-world instance individually (`Applied`/`Conflicts`/`Excluded`); an instance invisible to the
pusher is omitted from the reply entirely (existence-hiding), and an unreadable template is
`NotFound` for pull/revert too. **Visibility ruling (spec §11 D1/D9/D10):** the merge's three
inputs are viewed through the requester's access by ONE classifier — the PARENT side is the
requester-VISIBLE template (`filter_properties` under the requester's access, the same classifier
egress uses), the BASE side is the stored snapshot reduced by the same template-side hidden set
(`permission::redact_pointers` inside `merge3`, at every embedded depth), the child side stays
unredacted — and a template-hidden path is excluded from the parent diff, so a value the requester
cannot see never moves into an instance's content; a child-hidden conflict is withheld from the
wire with the child-wins default standing. The stored `/base` is ONE canonical value, never
requester-relative: `snapshot_for_instance` of the FULL template, bands plus the template's
mergeable-band policy re-expressed for the instance (`relate_tier`: an `OwnerOrGm` tier of another
owner's template becomes `GmOnly`), so consecutive merges by a GM and a player never rewrite each
other's snapshot. Template overrides PROPAGATE onto instances additively (`propagate_overrides`,
at Create and on every merge write, embedded children by `source.id`), which closes the recipient
direction — a GM's push of a `gm_only` value lands hidden on a player-owned instance — and `/base`
egress is cut per recipient by the policy the snapshot records (`own_overrides`, the single source
`filter_properties`/`redact_change` and the merge oracle read), so the owner receives `/base` minus
exactly what the template hid with no template lookup at egress; the client's `syncState` reads
the stored base through `normalizeBase` and excludes the recorded policy maps from its diff, and
is consistent per seat. Visibility resolves by document identity at every embedded depth
(`MergeVisibility`), never by array index. `instances_of` reads the `source_id`/`source_pack`
columns over `idx_documents_source` rather than the spec's `json_extract`.

**The base-ownership fork:** `Document.base` — previously a fully opaque, client-writable blob —
becomes server-owned: `/base` leaves the client-writable field set entirely (no capability maps to
it, the same posture as `/source`), a `Create` derives it fresh from the document's own validated
bands (discarding any client-supplied value), and `validate_engine_tree` now walks it (shape-check
+ per-doc_type engine normalization, embedded children correlated by `sourceId`) instead of
skipping it outright. This was the necessary precondition for server-side merging at all: once
server logic reads `base` to compute a merge, a forged or stale client-written `base` stops being
a self-contained badge and becomes a channel for silent data loss in a future merge — the same
reasoning invariant 6's server-authority principle already applies to every other computed value.
A legacy stale-schema `base` on an since-deleted template leaves that document write-locked with
no merge rescue; this is accepted as symmetric with the pre-existing behavior of a live `engine`
band under an unrelated module-schema change, not a new defect class.

Client: `TemplatesController` is now an intent sender — `pull`/`push`/`revert` call
`WsClient.merge` (a one-shot correlated request/reply, the same shape as `pathfind`/`search`) via
a new `WorldSession.mergeIntent` seam, and a conflicted reply opens the existing conflict modal
exactly as before; `StaleResolutions`/`UnknownResolution`/`Unresolvable` reopen it with the
server's fresh conflict set with no extra round trip, a rejection whose fresh outcome no longer
conflicts is re-sent once compute-only (the rejected call wrote nothing), re-entry per
child/template id is guarded while a reply is pending, and the push timeout scales with the
visible instance count. `canPull`'s advisory gate drops the `/base` capability leg (the server
writes `/base` itself now, so gating on it would hide pull/revert from users the server
authorizes). `@shadowcat/core`'s `merge3`/`merge3Tree`/`takeTemplate`/`computePull`/
`computeRevert`/`planToUpdate`/`applyResolutions`/`deletePointer`/`tokenize` and the hand-written
`Conflict`/`MergePlan`/`MergeBands`/`MergeBase`/`EmbeddedBaseChild` types are deleted — evidenced
by `pnpm -r typecheck`/`pnpm -r test` passing with zero remaining references repo-wide — leaving
only the stamp/display surface (`structuralDiff`/`deepEqual`, `restampSubtree`/`snapshotBase`/
`stampInstance`, `findInstances`, `syncState`); `MergeBase`/`EmbeddedBaseChild` reach those
functions as ts-rs exports through `@shadowcat/types`, and the conflict modal renders the
ts-rs-generated `MergeConflict` in place of the hand-written type. Skills updated in the plugin
checkout (templates, documents-permissions; realtime-sync's correlated-request bullet) through the
reviewed skill-update gate.

### M15a · Asset pipeline ✅
Branch `m15a-asset-pipeline`, executed mainline (Fable) from the approved design
`docs/superpowers/specs/2026-08-30-m15-asset-pipeline-browser-design.md` and plan
`docs/superpowers/plans/2026-08-30-m15a-asset-pipeline.md`; M15b (the browser module) remains.
Delivered, server: `Config.retain_originals` (default `true`; CLI/env/TOML); `assets` grows
`folder_id`, `width/height/has_alpha/animated`, `original_content_type/original_byte_size/
original_retained/conversion_note`, plus the `asset_tags(asset_id, tag, derived)` table — the
single pre-ship `0001_init.sql` edited in place, no backfill; the asset half of `SqliteRepository`
moved to `data/sqlite/assets.rs`. `data::asset::process` converts uploads to WebP (lossless for
transparent/PNG-class sources, lossy q85 otherwise; static WebP, SVG, animations, non-images and
undecodable files stored pass-through with a `conversion_note`), keeps the original as
`<uuid>.orig` when retained, and writes `<uuid>.thumb.webp`/`<uuid>.preview.webp` derivatives
(regenerated on demand by `serve?variant=`); `SIBLING_SUFFIXES` is the one statement of that set
and `move_asset_files`/`remove_asset_files` move it whole. `data::asset::tags::derive` computes
the derived set (kind/subtype, `animated`/`gif-animated`, `square`, `large` ≥ 2048px,
`transparent`, ancestor folder names, `uploaded`/`link-preview`), refreshed on every commit,
replace, reconvert, placement change, folder delete and folder Update (both write paths).
`asset_folder` engine documents (`AssetFolderEngine { sort }`; name/parent from the envelope):
parent must be a folder in the same scope (batch-aware check at the intent Create chokepoint);
`delete_document_tx` reparents a deleted folder's assets to its parent, children-first under the
document cascade. Routes: chunked sessions (`POST /api/worlds/{world}/assets/uploads`,
`PUT /api/assets/uploads/{id}/{offset}` at a fixed 8 MiB chunk, `…/complete`, `DELETE`; in-memory,
user-bound, idle-swept with rate-slot refund), `GET /api/worlds/{world}/assets` (bare `Asset[]`
with no parameters, `AssetPage` with folder/recursive/tags/kind/name/size-capped `name_regex`/
sort/keyset cursor otherwise), `GET /api/assets/{uuid}?variant=thumb|preview`,
`GET …/original` (GM), `POST …/reconvert` (GM, shares `commit_replacement` with `replace`),
`PATCH /api/assets/{uuid}`, `POST /api/worlds/{world}/assets/bulk`,
`DELETE /api/asset-folders/{id}?assets=reparent|delete` (purge through the shared
`delete_asset_files_and_row`). `AssetChanged` gained `Created`/`Moved`; the link-preview pipeline
commits through the same processed path; the world bundle carries the sibling set and the new
row fields (`#[serde(default)]`, older bundles import; a missing `.orig` clears
`original_retained`). Client core: `queryAssets`/`patchAsset`/`bulkPatchAssets`/
`reconvertAsset`/`originalUrl`/`restErrorText`, `startChunkedUpload` (single-shot under 8 MiB;
per-chunk retry on network/5xx, 409 aborts, `AbortSignal`), `AssetResolver.url(uuid, variant?)`
and `onListingInvalidated`; `@shadowcat/types` re-exports the new ts-rs types; the existing
`Assets` panel and `AssetPicker` consume the widened `Asset` unchanged.
Decisions taken during execution (user-confirmed at handoff): folder delete cascades sub-folders
and reparents assets, with an explicit purge option; no backfill. Found in flight: `parent_id`
is an immutable envelope path, so the planned Update-arm cycle walk is unreachable and was not
written — the tree is acyclic by construction — and **folder move has no route** (open M15b
design point). A false `image/*` claim the bytes disprove is labeled `application/octet-stream`
rather than trusted. Two of the tests that had used a non-image replace as their failure case
now use an over-cap body (413). Process defects: two task commits landed on a red gate because
the `cargo … | grep …; git commit` chain discarded the exit status — replaced by gate scripts the
commit is `&&`-chained on, and the whole branch re-verified through them (fmt, clippy, 2059
server tests, every `pnpm` gate, both e2e suites). Environment: the shell Playwright suite failed
6/17 while another session's `test_server` held the fixed port 31999 (`reuseExistingServer`),
17/17 alone; a fixed-port throttle test (`8004`) flaked the same way under contention.
Buddy check (two blind reviewers + brokered debate, converged with nothing unresolved) found nine
issues, all fixed: the animation probe's raw `GifDecoder` ran with no limits (a header-declared
65535×65535 canvas allocates before any decode) and the `ImageReader` sites relied on the crate's
un-tuned default — every decode now runs under explicit `Limits`; `label_content_type` collapsed
honestly-declared SVG/BMP/TIFF to octet-stream because `detect_image_type` could not sniff them;
`serve` echoed a GM-declared type `inline` with no `nosniff` — now `nosniff` always and `inline`
only for raster types; `AssetMeta`'s flatten-level `default` did not default a legacy bundle's
missing keys (struct-level `#[serde(default)]`); a folder deleted during a chunked session made
`complete` fail after the whole file streamed (re-validated, falls back to root); the session
routes never re-ran `require_gm`; bundle import skipped the tag rule (`normalize_tags`, now the one
rule for every writer); the client's single-shot placement failure hid the created asset
(`ChunkedUploadError.partial`).
Coverage added: 8 `process` unit tests on generated fixtures, tag/query/upload/mutate unit tests,
and five new integration files (`assets_chunked`, `assets_query`, `assets_mutate`, plus the
extended `assets` and bundle round-trips).

### M18 · Token enrichment ✅
Branch `m18-token-enrichment`, executed from the approved brainstorm + design
`docs/superpowers/specs/2026-08-31-m18-token-enrichment-brainstorm.md` and
`docs/superpowers/specs/2026-08-31-m18-token-enrichment-design.md` as six sub-projects
(M18c generated visuals, M18b trigger regions, M18a emitters, M18d built-in fx, M18e emotes,
M18f art tooling), each landed with the full gate battery green; M18 is complete.
Delivered, tokens: the `RenderVisual::Generated`/`TokenVisual::Generated` parametric compositor
(art + shape crop + decorative border ring + background fill — authored data, distinct from the
faction ring), resolved fail-closed in `resolveTokenVisual` (`isValidGeneratedArt`) and drawn by
the PixiBackend `generated` frame (background → masked art → ring, inside `visualContainer`).
Token art tooling closes the authoring loop: `VisualKindEditor` gained the `generated` kind and
an `initial?: TokenVisual` prop (mount-time initialization from an existing visual, fail-closed
on shapes the editor can't represent), the actors panel edits an existing actor's visual
post-create through the panel's raw-`old` OCC convention, and `TokenVisualControl` writes the
per-token `/engine/overrides/visual` override (clear writes `null`) — every pick through the
M15b `ctx.pickAsset` seam.
Delivered, scene: **trigger regions** — `RegionEngine.triggers` (`enter`/`arrest`;
`condition_add`/`condition_remove`/`resource_delta`/`chat_notice` effects) sharing
`regions::rasterize` with the composed field via the `SceneEcs::trigger_regions` identity
side-table (parity-pinned), `MoveOutcome.entered_cells`+`arrested` keeping the move executor
pure, `Room::fire_region_triggers` the single application path (placement fires on genuine
token Creates/position Updates; region edits never re-fire; disabled regions inert), effects
committed under `WriteOrigin::CombatTransition`, secret-region notices forced GM-only via
`engine_geometry_visible_to_world`, resource deltas combat-scoped with a net-sum per key and
GM-only failure notices. **Emote overlays** — `ClientMsg::Emote`/`ServerMsg::Emote` aux frames
mirroring every ScenePing touch point (per-user rate limit in a separate bucket, effective-owner
authz fail-closed via `token_scene_and_effective_owner`, ≤16-byte payload, `broadcast_aux`),
the Zod/ws-client/worldSession chain with the `viewedSceneId` cross-scene guard, `EmoteView`
(pure age-tracker; the glyph anchors at fire position and tracks nothing), and the scene-tools
rail palette sharing speak-as's ownership predicate.
Delivered, render: the emission component model — `AuraEmission`/`SoundEmission`/`VfxEmission`/
`VfxAnchor` on `ActorEngine`+`TokenOverrides` (Option, wholesale-override like `vision`),
`EffectiveActor.aura/sound/vfx` projections, the aura disc drawn under the art
(`updateTokenAura`, `auraKey` memoization) with `EmissionEditor`/`TokenEmissionControl`
authoring; and per-token built-in fx — `TokenNodeSpec.fx` (`tint`/`desaturate`/`highlight`),
`composeTokenFxMatrix` folding the list into one `ColorMatrixFilter` on
`visualContainer.filters` (art fx rotate with the art; badges stay clean; filters disposed with
the node), condition-driven via `Condition.fx` (registry + ConditionsPanel editor) folded in
effective-condition order by `TokenView.toSpec`, and the selection signifier moved onto the node
as a `highlight` entry (`RenderEngineOpts.selectedTokens` + `reapplyTokenSelection`; the
scene-tools overlay-ring draw deleted — one highlight mechanism; `"target"` a reserved source
with no producer).
Decisions taken: emissions follow standard write rules (no GM-only predicate — the spec was
amended in-range); no server ECS emission accessors (no consumer; dead code fails lint);
condition-fx strengths fixed at 0.5 (the registry authors colors, not strengths); selection
highlight 0.4 at the preserved accent `0xffd400`. Found in flight: the m15b merge's auto-merge
silently dropped the actors suite's `listAssets` module mock (the suite caught it — restored
with the pickAsset flow); the merge itself was pulled forward onto the branch (origin/main +
`m15b-asset-browser`) because M18f's editor targets `ctx.pickAsset` and main had not landed it.
Sound/VFX playback stays Phase 3 by PLAN's own scoping — the component model is the deliverable.
Coverage: 7 room region-trigger tests + 4 executor `entered_cells` tests (+ the rasterization
parity pin), 6 `updateTokenFx` + condition-fx/selection tests across render/engine/stage, emote
protocol + convergence + cross-scene guard tests, 17 new actors-module tests; full repo gates
(`cargo test`/`clippy`/`fmt`, every `pnpm` gate, docs example check) green at every commit.
### M17a · Photometric field + carried emitters + light/wall authoring ✅
Branch `m17`, executed from the design
[`superpowers/specs/2026-08-31-m17-vision-lighting-movement-design.md`](superpowers/specs/2026-08-31-m17-vision-lighting-movement-design.md)
(D1, D2, D9-light, fold-in fix 2) and plan
[`superpowers/plans/2026-08-31-m17a-photometric-emitters.md`](superpowers/plans/2026-08-31-m17a-photometric-emitters.md);
M17b (senses/elevation), M17c (movement tags) and M17d (moving light mid-walk) remain.
Delivered, server: `cell_illumination` is additive superposition with saturation
(`clamp01(Σ)` per cell) and illuminance-weighted tint mixing (`Σ(levelᵢ × colorᵢ) /
Σ(levelᵢ)` over the unsaturated sum), replacing max-of-contributors/dominant-tint; the
boundary-projected environment ambient is one more additive contributor with its
`blocksLight` occlusion unchanged. `LightEmission` is the single emission payload shared by
standalone lights (`LightEngine` restructured to `{ x, y, emission }`) and token/actor-carried
emissions (`ActorEngine.light`, `TokenOverrides.light`, wholesale override with `enabled:false`
as the suppress path); `Falloff.curve` is the closed `FalloffCurve` enum. The new
`scene::emitters` module resolves a token's effective emission with `token_vision_floors`'
precedence (uncached embedded-actor read) and `SceneEcs::scene_lights` returns standalone lights
∪ carried emissions at each token's live position — the one read path into the illumination
field, so the lit mask, the movement gate and the visibility-cache snapshot all inherit the
union. Fold-in fix: `compute_derived` resolves the gradation once and passes it into
`player_lit_mask`. Review-found and fixed in flight (two independent reviewers, converged):
**carried-light authoring is GM-only** — `permission::carried_light_touched` /
`carried_light_in_body` classify any write that creates, changes or removes an emission (direct
pointer writes, value-compared ancestor writes, removals, create bodies) and `apply_intent`
refuses them for non-GMs on both arms, because an emission edits the SHARED illumination field
every viewer's mask reads, unlike the owner-writable presentation fields; `light_illumination`
refuses a non-finite distance for every falloff curve (the flat arm would otherwise light every
cell of a NaN-positioned light); the visibility-cache snapshot membership of carried lights is
pinned by recompute-count tests on both the carrier-move and the emission-value-edit paths;
`scene_lights`'s sort chain is fully deterministic. Client: `EffectiveActor.light` joins
`resolveTokenActor`'s projection; `DEFAULT_LIGHT_EMISSION` (`@shadowcat/core`) is the one
authoring default. Authoring: `makeLightTool` (place with defaults / click-select /
drag-reposition with raw-stored OCC pre-images), `LightView` markers on the walls layer
(visible to any doc recipient, like walls; editing is GM-gated at the tool layer), the select
tool picks lights/walls into `ToolController.editingEntity`, and `ToolRail` renders the light
editor (enabled/color/intensity/radii/falloff/delete) and the wall flag editor
(`blocksSight`/`blocksMove`/`blocksLight`/delete). `LightEmissionEditor` (ui-kit) is the shared
emission field set across the light editor, the actor panel (per-row + create form), the actor
sheet, and the per-token override control (`TokenLightControl`: inherit / suppress / custom as a
whole-object `/engine/overrides` write). Accepted without action per the no-migrations
pre-customers rule: a pre-restructure flat `light` document fails the new engine decode and goes
dark (fail-closed). Two existing test expectations changed for the additive composition
(env-plus-light saturation and a max-compose rename); no other suite moved.

### M17b · Senses: tremorsense + elevation ✅
Branch `m17`, executed from the same design
[`superpowers/specs/2026-08-31-m17-vision-lighting-movement-design.md`](superpowers/specs/2026-08-31-m17-vision-lighting-movement-design.md)
(D3, D9-senses, fold-in fix 1) and plan
[`superpowers/plans/2026-08-31-m17b-senses.md`](superpowers/plans/2026-08-31-m17b-senses.md);
M17c (movement tags) and M17d (moving light mid-walk) remain. Delivered: `VisionMode` is the v2
descriptor (`perceives` terrain/creatures, `requiresLos`, `renderHint`), and
`VisionModesEngine::seed` gains `tremorsense` (creatures, no-LOS, 12 cells). The masked `vision`
payload carries `perceived` — the grounded tokens the recipient's grounded creature-sense
sources perceive per scene, READ-gated through the same `ctx_access` authority as the document
stream, disjoint from the `lit` set by construction (`compute_derived` passes the one computed
mask in), absent on the GM arm; `scene::senses` resolves senses through the SAME
`token_vision_assignments` precedence walk the terrain floors use, so the two views cannot
disagree. Client: `toVisibility` parses `perceived` fail-closed (garbled ⇒ empty) and
`PixiBackend` re-parents a perceived token's node — never a duplicate copy — into the
above-`mask` `perceivedTokens` container and back, so the reveal is immediate in both
directions and survives vision sweeps. Elevation: `TokenEngine.elevation` /
`LightEngine.elevation` (absent = ground; readers clamp non-finite to ground) and
`WallEngine.elevation` `{ bottom, top }` — the band a wall's sight/light occlusion applies to
(absent = every elevation, absent end unbounded, malformed or non-finite fails closed to
occluding everything via `scene::elevation::wall_occludes`, including a non-finite source
elevation). One filtered accessor pair (`sight_walls_for`/`light_walls_for` over the banded
collectors) feeds every consumer; environment ambient keeps the full wall set at every
elevation (walls always shadow sky-light); the visibility-cache snapshot fingerprints source
elevation so no stale mask is served. Fold-in fix: observer-vision source admission routes
through `resolve_access_world` — the same capability resolution `filter_command` uses — with a
parity test exercising both masks at genuinely diverging inputs. Authoring: the game-settings
vision-mode editor edits every descriptor field and adds/removes modes, with the floor dropdown
derived from `resolveGradation` (the hardcoded band list is gone) and add/remove band on the
gradation editor (band names stay non-editable — they are the floor reference key); the actors
panel's darkvision-only input is now the shared `VisionAssignmentsEditor` list (mode + range +
add/remove) on rows, the create form, and the actor sheet; `TokenVisionControl` (inherit /
custom wholesale override) and `TokenElevationControl` (0 normalizes to absent) join the
per-token surfaces; the wall editor gains the occlusion-band interval inputs and the light
editor an elevation input; off-ground tokens render an upright `↑n`/`↓n` badge chip. E2e
(Playwright, real server + two sessions): a tremorsense row assigned through the real UI
reveals a grounded token through fog on the player's client, raising the target's elevation
ends the perception, and the elevation badge renders. Review (two independent reviewers,
converged): the lit-mask pass-through, the NaN-closed `wall_occludes`, and the legacy-mode
display defaults above were found and fixed in flight; accepted and documented in the spec's
security section — owner-writable token elevation can lift a carried GM-authored light over a
deliberately banded wall (bounded by the emission's reach; GM-gating it would fork the movement
model ahead of M17c's flight tags).

### M17c · Movement-type tags + terrain exemptions ✅
Branch `m17`, executed from the same design
[`superpowers/specs/2026-08-31-m17-vision-lighting-movement-design.md`](superpowers/specs/2026-08-31-m17-vision-lighting-movement-design.md)
(D5, D9-tags) and plan
[`superpowers/plans/2026-08-31-m17c-movement-tags.md`](superpowers/plans/2026-08-31-m17c-movement-tags.md);
M17d (moving light mid-walk) remains. Delivered, data: `ActorEngine.movement: Vec<String>`
(`#[serde(default)]`), `TokenOverrides.movement: Option<Vec<String>>` (wholesale replacement, the
`vision` shape) and `Faction.movement: Vec<String>` — the first faction-record property that flows
into an effective actor; ts-rs + Zod + builders + round-trip tests. Resolution: the client's
`EffectiveActor.movement` is the token override, else dedup(actor ∪ faction record) read inside
`resolveTokenActor`; the server twin `SceneEcs::token_movement_tags` (`scene::movement_tags`)
walks the same linked/instanced/override precedence as `token_vision_floors`, with the faction
registry hydrated into the ECS config side-tables beside `vision_modes`/`gradation` and a dangling
link resolving to the empty set (never exempt). Threading: `ignores_terrain_cost` over
`TERRAIN_EXEMPT_TAGS` (`flying`, `incorporeal`) is resolved ONCE per request at the two seams —
`handle_pathfind` (named, authorized token only) and `Room::execute_move` (same guard block as
`footprint`) — into `pathfinding::MoveTraits { ignore_terrain }`, carried by the new
`RouteMover` (`SceneEcs::pathfind`'s mover bundle: footprint, budget clamp, traits) and
`MoveGateInputs.traits`, and read at every multiplier site through the single
`pathfinding::terrain_cost` chokepoint: `astar_leg`, `replay_step_costs`, `navmesh::los_smooth`'s
per-span cost (its chord rule drops the terrain refusal for an exempt mover, never impassable or
arrest), and `execute_move`'s per-transition and Continuous tail pricing. The continuous dispatch
predicate splits into `RegionField::has_impassable`/`has_weighted_terrain`: an exempt mover's
terrain-only field takes the plain any-angle route, impassable still forces the weighted sub-path
for everyone. `los_smooth` now takes the same `PathInputs` bundle `find` searched under (the caller
hands `find` a copy differing only in `shape`), so mask/walls/field/footprint/traits cannot diverge
between search and smoothing. Found and fixed in flight by the new parity test: `navmesh_find`
reported polyanya's f32 leg length, which `clip_to_visible_mask` passes through unrecomputed on a
wall-less GM preview — a cost the executor's f64 span sum could not reproduce; it now sums its own
polyline in f64. Walls, impassable, arrest and the visibility mask gate an exempt mover exactly as
anyone else, and the per-requester region-field secrecy rules are untouched. Tests:
`scene::tests::cost_parity` gains four exempt-mover cases (grid preview == execution == unweighted
Chebyshev; pure-polyanya continuous; impassable-forced weighted continuous; the `los_smooth` chord
path — the last mutation-checked against the chord rule), the `move_exec` unified-cost suite gains
the exempt transition/tail/budget-stop cases plus `exemption_never_covers_impassable_or_arrest`, and
the movement-budget suite proves the decrement consumes the exempt cost (ground 6, flying 2, same
move). Authoring: `MovementTagsEditor` (ui-kit chip editor: reserved-tag toggles + free-form chips)
on actor rows, the actor create form, the actor sheet and faction rows, plus `TokenMovementControl`
(inherit / custom wholesale override on `/engine/overrides`) beside the other per-token controls —
every write with the raw stored value as the OCC pre-image. Skill updates: the stale
`los_smooth` claim that `cost` was carried through unchanged (the code recomputes it per span) was
corrected while extending the bullet. Gate note: `pnpm run test:scripts` and the e2e suites
timed out on vitest worker start-up while a sibling worktree's cargo build was running; each
failing file passed in isolation once the machine quieted, with no assertion failure at any point.

### M17d · Moving light source mid-walk ✅ — M17 closes
Branch `m17`, executed from the same design
[`superpowers/specs/2026-08-31-m17-vision-lighting-movement-design.md`](superpowers/specs/2026-08-31-m17-vision-lighting-movement-design.md)
(D6) and plan
[`superpowers/plans/2026-08-31-m17d-moving-light-midwalk.md`](superpowers/plans/2026-08-31-m17d-moving-light-midwalk.md).
With it M17 (a–d) is complete. Delivered, wire: `ServerMsg::MoveStream.mover_light:
Option<Vec<LightSample>>` where `LightSample {t_ms, pos, bright, dim, color, intensity, falloff,
polygons}` pairs a position sample with the mover's carried emission raycast at that instant
(`pos`/`bright`/`dim` in scene units; `intensity`/`falloff` make the sample self-describing for
the egress clip; ts-rs export, Zod + `MoveLightSample` + mapper on the client, pinned
field-for-field on the present and null paths). Server, "cost only
on request": `SceneEcs::mover_light_inputs(scene, token, cell)` hoists one `MoverLightInputs`
per move (the resolved `token_light_emission` as a `Light` template, the `blocksLight` walls
filtered at the token's elevation, `world_units_per_cell`) and `MoverLightInputs::sample_at`
raycasts each position sample through `emitters::light_polygon` — THE light raycast, which
`lighting_inputs_from` now also calls, so the committed field and the timeline cannot diverge
— capped at `MAX_VISION_POLYGON_VERTS`. `ResolvedScene::all_bright` is the one lighting-off
predicate (`lighting_inputs`, the visibility-cache snapshot and this seam), and an all-bright
scene, a lightless or suppressed emission, or a zero-progress move yields `None` with zero
raycasts. The timeline is NOT gated on the mover's role (a GM walking a torch-bearing NPC lights
the corridor for the players watching it — the spec's D6 puts no role gate on the light, only
on `mover_vision`). Egress: `ws::move_clip::admit_light_samples` keeps, per recipient, only the
samples whose glow lights a cell in the recipient's sight at that sample's instant
(`glow_reaches`: a cell center within `dim` that the sample's own light reaches —
`lighting::source_level`, the per-source rule `cell_illumination_from` sums — AND that the
recipient sees with the instant's field composed (`InstantSight::sees`); `disc_intersects_polys`
is the pre-filter only, the fine test scans the disc box ∩ the recipient's line-of-sight box ∩
the sample's polygon box under `explored::MAX_CELLS_PER_POLYGON` and a box past even that
admits nothing; non-finite ⇒ nothing), resolved through `ClipInputs::at` — the SAME instant
sight `clip_samples` reads, both resolved once per distinct instant by `clip_frame`;
`chosen_vision_sample` is generic over the `Timed` trait so every sample kind selects by the one
fixture-pinned rule, and every registered in-flight move contributes at every instant, a move
not yet started standing at its first sample.
Mover and plain GM receive the full timeline, see-as keys admission on the target's sight, a
timeline no sample of which reaches the recipient is `None`, and the own-move re-emit
(`concurrent_streams`, also triggered by a torch-carrying move starting) re-admits through the
identical path (pinned by `egress_reemit_re_admits_the_concurrent_streams_light_timeline`).
Frame delivery is decided by BOTH clips: a recipient the glow alone reaches gets a glow-only
frame (`samples` empty, `mover_light` the admitted timeline, `stop`/`duration_ms` at the last
admitted light sample — `glow_only_recipient_gets_a_frame_with_no_position_samples`,
`egress_reemit_yields_a_glow_only_frame_when_only_the_glow_reaches`), a recipient reached by
neither gets no frame, and the wire invariant is "at least one of `samples`/`mover_light` is
non-empty". The invariant-11 disclosure is the admitted polygons outside the recipient's sight,
bounded by the emission's own reach. **Visibility is `LOS ∩ lit`, server-authoritative, at
every site** (the close-out's second finding): `SceneEcs::sight_sources`/`SightSources::los_at`
are the ONE line-of-sight read (`player_vision_polygons`, the mover's streamed timeline and the
egress clip), `SceneEcs::recipient_sight` → `InstantSight::sees` is the clip's per-instant
predicate — some source's LOS polygon contains the point AND `point_qualifies` at its cell
center, the lit mask's own conjunction, pinned cell-for-cell by
`recipient_sight_agrees_with_player_lit_mask_cell_for_cell` — with in-flight movers' carried
emissions excluded from the committed field (`recipient_sight`'s `exclude_emitters`,
`scene_lights_excluding`, memoized per `(scene, excluded)` by value through
`lighting_inputs_cache` so one frame's recipients share one raycast) and composed back per
instant from the registered frames' `mover_light` (`RecipientSight::sample_light`,
`LightingInputs::cell_light` over `lighting::cell_illumination_from`); the token predicate is
`InstantSight::sees_token` — `sees` OR the creature-sense rule `senses::sense_perceives` the
`perceived` channel already decides with, so a tremorsense observer is streamed a grounded
mover it cannot see (`a_tremorsense_observer_is_streamed_a_grounded_token_it_cannot_see`) while
senses never admit a glow; a token walking unlit through plain line of sight streams
to a darkvision observer within range and a GM but not to a normal-vision observer
(`an_unlit_token_in_line_of_sight_streams_only_to_darkvision_and_the_gm`); explored memory
accumulates the `lit` cells (`ExploredSet::mark_cells`, replacing polygon rasterization), never
a line-of-sight polygon on its own. Client:
`RenderEngine.animateSamples(..., moverLight)` starts a `lightSweeps` entry beside
`visionSweeps`; the pure `light-sweep` module (`lightSampleCells`: cells within `dim` of the
chosen sample, inside its polygons and the viewer's own line of sight, brightest band within
`bright`, band 1 beyond, tinted by the light's color through the shared `bandAlpha`/`TINT_ALPHA`;
`blendLightCells`: the consecutive-sample cross-fade at the `computeFogBlendFactor` clock, a
one-sided cell fading toward `MAX_DARK_ALPHA` and dropped at zero weight; fail-closed on a
degenerate sample or more than `MAX_LIGHT_SWEEP_CELLS` candidates) feeds `Lighting.setSweep`,
unioned over the fade-interpolated committed frame by `mergeSweepCells`. A committed lighting
frame arriving mid-sweep is applied at once through `applyCommittedLighting`, which holds the
light sweep's END cells lit (`holdLightingCells` over `lightSampleCellKeys`) until the sweep
ends — the post-commit rebroadcast carries the light at its final cell, and the hold keeps the
corridor from going dark for the beat between the two; while the viewer's own vision sweep plays, `applyCommittedLighting`
paints the `unionLightingInputs` of the lighting held at sweep start (`lightingBeforeSweep`, lit
from the START) and the newest frame (lit from the STOP). A glow-only frame starts the light
sweep alone (no position samples reach `TokenAnimator`). **The client renders "in sight but
unlit"**: `Lighting.setDarkness` carries the viewer's current line of sight (the committed
`visible` set, or the vision sweep's chosen/blend polygons) as `LightingFrame.darkness`, which
`PixiBackend.setLighting` paints as a sheet at `MAX_DARK_ALPHA` inverse-masked by the lit cells'
polygons (`litHoles`) beneath the per-cell fills — an in-sight unlit cell is as dark as the
darkest band, never brighter than a dim cell; withheld when no lighting model applies (a GM's
`mode:"all"`). A sweep's duration extends to its last admitted sample; a client-local scene
switch ends every sweep; `chooseVisionSample` is generic so the light timeline reuses the shared
`chosen-vision-sample.json` fixture. `Stage` exposes read-only `data-light-sweep` /
`data-lit-cells` / `data-lit-bbox` through `RenderEngineOpts.onLightingApplied`, each written
only when its value changes; with nothing lit the darkness sheet paints whole with its mask
cleared rather than through an inverse mask over an empty `Graphics`. `LightEmission::validate`
bounds every carrier's radii (standalone light, actor, token override) by
`MAX_FOOTPRINT_CELLS` at ingress. Tests: protocol
round-trip; `ws::room::tests::mover_light` (lightless, carried torch sampled at every instant with
scene-unit reaches + photometry, GM mover, suppressed emission, all-bright); `ws::move_clip::tests`
(fixture parity on light samples, LOS clip, own in-flight viewpoint per instant, illumination
required for normal vision, darkvision in range, another mover's torch lighting a bystander per
instant, disc intersection incl. fail-closed, admission none-in/none-out, sample-level filtering,
an occluded glow dropped, a wide glow never falling open, an ember below the dim floor
dropped for normal vision and admitted to darkvision, a not-yet-started torch lighting the
frame's first instant, a tremorsense mover streamed and its glow not, `clip_frame` resolving
each distinct instant once, same-instant parity with `clip_samples`);
`ws::conn::tests::mover_light` (observer admission past its clipped position prefix, out-of-reach
drop, neither-token-nor-glow ⇒ no frame, the glow-only frame, unlit-token secrecy across normal /
darkvision / GM, mover + plain GM full timeline, see-as by the target's sight, the target's own
in-flight timeline, the re-emit and the glow-only re-emit); `scene::tests`
(`recipient_sight_agrees_with_player_lit_mask_cell_for_cell`, fog polygons sharing the
observer-tier admission, `wire_falloff_round_trips_field_falloff`); client `wire`/`ws-client`
(glow-only parse + map, photometry by value, unknown falloff rejected), `light-sweep`, `lighting`
(`bandAlpha`, `mergeSweepCells`, `unionLightingInputs`, `setSweep`, `setDarkness` with and
without a model), `pixi-backend` (darkness sheet + lit holes), `fog-blend` fixture parity, engine
sweep suite (mid-walk lighting with the parked frame and revert, null timeline untouched,
concurrent union, LOS intersection, extended duration, scene switch, glow-only sweep with no
token tween, darkness over the committed sight and lifted for a GM, the vision-sweep union),
bridge/session forwarding; shell e2e `light-midwalk.spec.ts` (corridor lit mid-walk before the
commit; walled-in observer never sees a sweep; a sight-only wall hides the bearer but its glow
still sweeps). Found in flight: the sweep
blend's one-sided fade lerped toward alpha 0 (brightest) and kept zero-weight cells — inverted
against the overlay's "absent = fully dark" convention; fixed before commit. Skill updates:
`shadowcat-codebase-scene-rendering` (M17a–d seams), `-realtime-sync` (`moverLight` on the
egress transform and client chain) and `-actors-tokens` (carried light, elevation, v2 vision
descriptor authoring). Gate note: the shell Playwright suite was NOT run in this session (the
dispatcher serializes it across worktrees); every other gate ran.

### M19a · Chat media ✅
Branch `m19`, executed from the approved plan
`docs/superpowers/plans/2026-09-02-m19a-chat-media.md` (design:
`docs/superpowers/specs/2026-09-02-m19-tables-notes-chat-media-design.md`), as 11 sequential
tasks. Delivered: `chat::body::compose_message`, the shared chunk→segment composer extracted from
`handle_send_message`'s Normal/Emote arm and reused (under `ScanMode::NoExecute`) by
`handle_edit_message`, so an edit's `[[doc:...]]`/`[[asset:...]]`/`[[roll:...]]` spans resolve
exactly like a send while an inline `[[formula]]` roll stays refused (`RollImmutable`);
`Segment::Image { asset_id, alt }` from an author-placed `[[asset:<uuid>|alt]]` span (in-world,
`policy.images()`-gated, alt capped at `MAX_IMAGE_ALT_CHARS`) and from a Markdown/HTML image URL
the sanitizer collects (`Sanitized.image_urls: Vec<ImageSource>`) — the sanitizer rewrites every
Markdown image to inert alt text and unconditionally strips any raw `<img>` post-clean, so an
`<img>` carrying a `src` never survives `sanitize` regardless of the `images` toggle;
`link_preview::enrich` queues the collected sources as `PendingEnrichment::InlineImage` behind the
same SSRF guard/per-URL lock/rate limiter the link-preview image pipeline already uses, and
`post_publish::resolve_inline_image` asset-ifies the fetch with `Provenance::ChatImage`; the
client mirror (`chat-docs.ts`'s `image` segment kind) and the segment renderer extracted from
`MessageCard` into ui-kit's `SegmentList` (alongside `RollTooltip`), now the client's single
`{@html}` sink; a composer "Insert image" button over the M15b `ctx.pickAsset` seam, gated on the
world's `chat-settings.images` toggle (Game Settings panel gains that toggle).
Deviation from plan: Task 6's `enrich`/`handle_send_message`+`handle_edit_message` gating was
widened from "only when `previews_enabled`" to "when `previews_enabled` OR the composer collected
inline image sources" — a world can enable images without hyperlinks, and the narrower gate would
have collected `image_urls` in vain; `link_preview::enrich` itself now takes an independent
`scan_previews: bool` parameter for this reason, so `images: true, link_previews: Some(false)`
stops the href/oEmbed scan while the inline-image queueing loop still runs unconditionally.
`compose_message` also de-duplicates `image_urls` ACROSS chunks (each `sanitize` call dedups only
WITHIN its own chunk), so the same image URL repeated before and after an inline roll queues one
enrichment job / `Segment::Image`, not two. Task 6's/7's git history landed as two commits rather than
the plan's three (a `git add -p` split staged the edit-path routing alongside the image-urls
plumbing); a follow-up commit added Task 7's tests with a note pointing at the implementation
commit. Task 8 kept the pre-existing `MessageCard`/`SegmentList` split tests in place rather than
physically relocating ~700 lines (they already exercise the delegated render path unchanged) and
added a fresh `SegmentList.test.ts` covering every segment kind including the new `image` arm.
`SegmentList`'s `messageId` prop from the plan's literal signature was dropped — nothing in the
extracted renderer logic reads it. The client-side asset-picker label always falls back to the
picked id's first 8 characters (no asset-name-listing surface exists on `AppContext`, contra the
plan's "name from `ctx.assets`' listing if available"). Task 10 delivers the
`chat-image.e2e.test.ts` WS-level suite and the Playwright `chat-media.spec.ts` browser spec
(composer image button gated on the chat-settings toggle, single-select pick overlay confirm, a
sent image rendering as an `<img>` in the card).
Coverage: 292 server `chat::` unit/integration tests (server-side pipeline, sanitizer,
link-preview/inline-image enrichment, post-publish resolution), 45 `chat-docs.test.ts` cases, a
new `SegmentList.test.ts` (23 tests) + the untouched `MessageCard`/`RollTooltip` suites (82 + moved
tests, all green through the delegation), `Composer.test.ts` + `chat-settings.test.ts` additions
for the insert-image button and toggle, the `chat-image.e2e.test.ts` Node↔Rust suite (image
segment delivery to every recipient; an unknown-asset span refused as a whisper-to-sender System
notice, never a hard `ChatError`), and the `chat-media.spec.ts` browser Playwright spec. Full
repo gates (`cargo test`/`clippy`/`fmt`, `pnpm -r test`, typecheck, lint) green at every commit.

### M19b · Rollable tables ✅
Branch `m19`, executed from the approved plan
`docs/superpowers/plans/2026-09-02-m19b-rollable-tables.md` (design:
`docs/superpowers/specs/2026-09-02-m19-tables-notes-chat-media-design.md`), as 8 sequential
tasks. Delivered: the `table` engine doc type (`TableEngine{draw, rows, description}`,
`DrawRule::Weighted | Formula{notation}`, `TableRow{weight, range, label, results}`,
`TableEntry::{Text, Doc, Image, Draw}`, `TableEngine::validate` — row/weight/length caps, a
`Weighted` table's row-weight sum bounded by `chat::rolls::MAX_DIE_SIDES`, a `Formula` table's
row ranges non-overlapping and notation-validated via the new
`chat::rolls::validate_table_formula`/`TABLE_PARSE_CONTEXT`); the `Segment::TableDraw`/
`TableDrawSegment`/`DrawnRow` chat-segment family, GM-only `spec`/`raw` redaction recursing
through every nested draw (`chat::roll_property_overrides`, renamed from
`roll_embed_property_overrides` to cover both segment kinds); the `tables` server module
(`tables::handle_draw_table` reusing chat's own channel/audience/actor-attribution chokepoints,
`tables::draw::draw_table`'s cycle-safe DFS resolution with a push-map-pop discipline that
survives an error mid-recursion, depth/budget caps, weighted/ranged row selection) publishing
exactly one `MessageKind::Roll` message per request via the existing `build_message_doc`/
`Room::publish` chokepoint; the `draw_table` `ClientMsg` wire frame and its
`ServerMsg::ChatError` correlated-rejection path (same asymmetric confirm-by-broadcast-echo
protocol as `SendMessage`/`RecalcRoll`); the client mirrors (`table-docs.ts`'s ts-rs re-exports +
`buildTableDoc`, `chat-docs.ts`'s `TableDrawSegment`/`DrawnRow` as their own named types unioned
in via a separate lazy Zod schema rather than inside the discriminated union, which cannot host a
recursive lazy member) and `WsClient.drawTable`/`ChatApi.drawTable`; `SegmentList`'s recursive
`table_draw` render branch (a self-import replacing the deprecated `<svelte:self>`) plus a Draw
button on a `doc_link` segment resolving to a table.
Deviation from plan: `DrawTableError` gained a `TooLong` variant not in the plan's enumerated
list, needed because the reused `chat::validate_audience` can legitimately return
`SendMessageError::TooLong` for an oversized whisper-recipient list — mapping it silently to
`Forbidden` would have been a worse choice than a small, clearly-documented additional variant.
A second deviation, fixed forward after this entry was first written: both the design and this
plan specify `RowRange{lo: i64, hi: i64}`; the shipped field width is `i32`. A row range bounds a
dice roll's total, already well within the narrower width via `MAX_DIE_SIDES`/`MAX_ROLL_DICE`,
and `i64` forces ts-rs to emit a `bigint` on a type client authoring code (`buildTableDoc`
callers) constructs directly — `JSON.stringify` (`WsClient.send`) cannot serialize a `bigint`, so
any typed `Formula`-table author would fail before the write reached the wire, the identical trap
that hit the note engine's `sort` field. Caught by `table-docs.test.ts` constructing a real
`Formula` table through `buildTableDoc` and round-tripping it through `JSON.stringify`; pinned by
a mutation control (reverting to `i64`/`bigint` fails `tsc --noEmit` on the new test's literal row
ranges).
Coverage: unit tests across `data::engine::table` (validation, including a mutation-style
positive+negative control pinning the weighted-sum/`MAX_DIE_SIDES` boundary), `chat::mod`
(GM-only redaction at every draw depth, `filter_properties` integration), `tables`/`tables::draw`
(cycle/depth/budget refusals, row selection, permission denial), `ws::protocol` (frame
parse/default), client `table-docs`/`chat-docs`/`ws-client`/`SegmentList` suites, and a
`table-draw.e2e.test.ts` Node↔Rust suite (nested-draw redaction over a real wire round-trip,
a hidden table's generic refusal, a self-referencing cycle refusal, a `Formula` table's outcome
landing in its matched row's range) — all green. Full repo gates (`cargo test`/`clippy`/`fmt`,
`pnpm -r test`, typecheck, lint, `lint:comments`) green at every commit.

### M19c · Notes ✅
Branch `m19`, executed from the approved plan
`docs/superpowers/plans/2026-09-02-m19c-notes.md` (design:
`docs/superpowers/specs/2026-09-02-m19-tables-notes-chat-media-design.md`), as 6 sequential
tasks. Delivered: `chat::body::compose_static`, a synchronous, no-repository/no-network sibling of
`compose_message` sharing `scan_body_capped`'s chunk grammar but never executing an inline roll
(always a `RollButton`) and never checking asset existence, plus `chat::NOTE_CONTENT_POLICY` (the
fixed policy every note body derives under — markdown/links/images on, html/emails/link-previews
off, independent of the world's own `chat-settings`); the `note` engine doc type
(`NoteEngine{source, body, sort}`, `NOTE_DOC_TYPE`/`MAX_NOTE_SOURCE_CHARS`/`MAX_NOTE_SPANS`,
registered in `is_engine_doc_type`/`normalize_engine` — the `"note"` arm derives `body` from
`source` via `compose_static` on every Create/Update post-image, unconditionally discarding
whatever `body` a client sent); `data::sqlite::notes::check_note_parent` (mirrors
`check_asset_folder_parent`'s batch-then-database resolution, wired into the shared
`check_parent_placement`/`batch_folders` machinery Create and Move both already thread) plus
`validate_containment`'s `note` arm (never embedded); the client `note-docs.ts`
(`buildNoteDoc` — private-by-default permissions, the author granted `Owner` when passed —
and the fail-closed `parseNoteBody`, both re-exported from `@shadowcat/core`) and a
`note-body.e2e.test.ts` Node↔Rust suite.
Deviation from plan: none in scope, one fix-forward mid-task — `buildNoteDoc`'s initial
implementation constructed `NoteEngine.sort` via `BigInt()` (matching the ts-rs `bigint` mapping
for `i64`), which is not `JSON.stringify`-serializable and broke every `Create` containing a note
at `WsClient.send`; caught by the e2e spec (not the unit tests, which never serialize the object)
and fixed to build a plain `number` at that one construction site, following `wire.ts`'s own
documented precedent for the same i64/bigint gap.
Coverage: `chat::body::tests` (`compose_static`'s text/inline/button/doc-link/asset-image/
malformed-span/over-cap-span cases), `data::engine::note::tests` (markdown→html, labeled/bare roll
spans, doc/asset spans, malformed-span `BadEngine`, over-cap source, `deny_unknown_fields`, an
`/engine/source` Update through `apply_intent` re-deriving `body`, and — added in fold-in review
after independent mutation testing showed most of the placement tests below exercised a
DIFFERENT mechanism than claimed — a Create and an Update whose derived body alone exceeds the
size cap, pinning that the cap is enforced on the value actually stored, not the client's
pre-derivation payload), `data::sqlite`'s `commands_and_intents` (same-world Create/Move
placement under a note parent; `check_note_parent`'s own doc_type and cross-world scope rule,
genuinely pinned on both the Create and the Move arm; a foreign-world Create instead caught by
`apply_intent`'s generic parent-world check, not `check_note_parent`; same-batch parent+child;
`check_move_acyclic` cycle refusal; parent-delete cascade via the existing FK), a
`note-docs.test.ts` suite (builder shape/defaults, fail-closed parse, a
`JSON.stringify`-round-trips regression test), and the `note-body.e2e.test.ts` Node↔Rust suite
(server-derived body over a real wire round-trip, re-derivation on edit, malformed-span and
non-note-parent rejections, a player watcher receiving no create for the private-by-default note
at all). Full repo gates (`cargo test`/`clippy`/`fmt`, `pnpm -r test`, typecheck, lint,
`lint:comments`) green at every commit; `pnpm --filter @shadowcat/core test:e2e` run alone (10
files / 15 tests) green.

**M19 · Tables, notes + chat media — CLOSED.** All three sub-projects (M19a chat media, M19b
rollable tables, M19c notes) merged to `main` in build order. Delivered: server-fetched/asset-ified
chat images (never hotlinked), rollable `table` documents drawn server-side into GM-redacted chat
segments, and server-derived `note` documents — plus the shared seams M20's table/notes sheets
build on (`SegmentList` moved into `@shadowcat/ui-kit`, `buildTableDoc`/`buildNoteDoc`,
`ChatApi.drawTable`).

### M21 · Search consolidation ✅
Branch `m21-search`, cut from `main`, executed from the approved plan
`docs/superpowers/plans/2026-09-10-m21-search-consolidation.md` (design:
`docs/superpowers/specs/2026-09-10-m21-search-consolidation-design.md`), as 10
sequential tasks. Delivered: `chat::segments_search_text` (the one
reader-facing text extraction over a `Segment` list, shared by the `note` and
`message` projections — `RollEmbed`'s formula, an `Html` segment's
tag-stripped and entity-decoded text, `TableDraw`'s recursive row/nested-draw
text, never ids/kinds/`spec`/`raw`); `data::engine::search_text` (an explicit,
exhaustive per-doc_type match mirroring `normalize_engine`'s shape and pinned
by the same `ENGINE_DOC_TYPES` list `is_engine_doc_type` now reads from —
`actor.displayName`, a note's derived `body`, a table's `description`/row
`label`/`Text`/`Doc`/`Image` fields, a message's `content` (including an
`OEmbed` segment's `provider_name` alongside its title/author), plus the
config-singleton registries' own display-name fields the field-by-field
audit surfaced: `Channel.name`, `Faction.name`, `Condition.name`,
`Resource.name`, `VisionMode.name`, `GradationBand.name`,
`TokenOverrides.name` (a token's own override, when present), and
`CapturedCombatant.name` across a `CombatHistoryEngine` record's
`combatants` — every other registered type empty);
`data::search::index_content` now composes `name` + `search_text` + the
`system` leaf sweep, with `doc_type` itself no longer indexed (D1); both FTS
document tables gain a `doc_type UNINDEXED` column and `Repository::search`/
`SqliteRepository::search` gain a `doc_types: &[String]` filter
(`MAX_SEARCH_DOC_TYPES = 16`, refused over cap, applied inside the ranked SQL
via a `sqlx::QueryBuilder` so `MAX_SCAN` counts only requested-type
candidates); `ClientMsg::Search`/`ws::conn::Egress::Subscribe`/`Sub` gain
`doc_types`, cap-checked in `conn.rs` before the repository call in both the
one-shot and subscribe arms; the client (`WsSearchOptions`/
`WsSubscribeSearchOptions.docTypes`, `AppContext.searchDocuments`,
`WorldSession`) threads it through, and `ActorsPanel` sends
`docTypes: ["actor"]` with its client-side `doc_type === "actor"` filter
deleted; a standalone `assets_fts` FTS5 table plus five triggers on
`assets`/`asset_tags` (`assets_fts_insert`/`_update_name`/`_delete`/
`_tag_insert`/`_tag_delete`) maintain the asset index structurally — no Rust
write site touches it; `AssetFilter.name`/`AssetQuery.name` become `.query`/
`.q`, a full-text filter sanitized by the same `data::search::build_match`
`Repository::search` uses, replacing the `lower(...) LIKE` substring; the
client mirrors it (`asset-rest.ts`'s `AssetQuery.q`, `FilterState.query`/
`queryIsRegex`, `FilterBar`'s `filter-query` control,
`assetBrowser.filterQuery`/`filterRegex` locale copy).
Decisions taken (full log: design doc §10): `doc_type` dropped from the index
in favor of the `doc_types` filter (D1); a note indexes its rendered `body`,
never `source` (D2); the engine band gets an explicit per-type projection
rather than a leaf sweep, `system` stays content-agnostic (D3); the type
filter is server-side SQL `IN`, refused over cap rather than truncated (D4);
the asset index is trigger-maintained, not threaded through six Rust write
sites (D5); assets stay off the WS `Search` frame — `SearchHit` carries a
`Document`, and assets have neither a partition nor a document-stream
liveness model (D6); `name_regex` is kept as a power filter over the listed
page (D7); asset ranking stays the caller's keyset sort, FTS is a filter only
(D8); the `unicode61` tokenizer is unchanged (D9); a `TableDraw` segment is
indexed by table name, row label and content, recursively, excluding
`spec`/`raw` (D10); assets join the FTS index but get no WS search
subscription, `AssetChanged` remains their liveness channel (D11).
Coverage: `data::search::tests`/`data::engine::tests` (the projection rules
per doc_type, the exhaustiveness pin, `segments_search_text` per variant
including the recursive `TableDraw` and entity decoding), `data::sqlite`'s
`search_and_worlds` (`doc_types` filtering/over-cap/visibility-composition/
pagination) and `assets` (full-text name/explicit-tag/derived-tag matches,
rename/tag-removal refresh, delete/world-delete row removal, folder/kind/
tags/regex composition, empty/punctuation-query empty page, bundle-import
re-indexing), `ws::protocol`/`ws_live_search.rs` (frame parse with/without
`doc_types`, a live subscription filtered to one type, the over-cap
`SearchError`), `ws-client.test.ts`/`ActorsPanel.test.ts`/`asset-rest.test.ts`/
`FilterBar.test.ts`/`AssetBrowser.test.ts` on the client side, and
`search.e2e.test.ts`/`asset-query.e2e.test.ts` (Node↔Rust: a `doc_types`
filter over a real server, an uploaded+tagged asset found by `?q=` over the
real query route). Full repo gates (`cargo test`/`clippy`/`fmt`, `pnpm -r
test`, typecheck, lint, `lint:comments`) green at every commit;
`pnpm --filter @shadowcat/core test:e2e` run alone, green. The browser suite
(`pnpm --filter @shadowcat/shell e2e`) is dispatcher-run, not part of this
branch's own gate history.

## Phase 3 — Atmosphere

### M22 · Performance settings + render budget ✅
Branch `m22-performance`, cut from `main`, executed from the approved plan
`docs/superpowers/plans/2026-09-11-m22-performance-settings.md` (design:
`docs/superpowers/specs/2026-09-11-m22-performance-settings-design.md`), as
12 sequential tasks (task 13, the merge-forward integration, closes the
milestone separately). Delivered:
- **The seam (`@shadowcat/core` `performance.ts`):** `PerformanceSettings`
  (fpsCap / renderScale / antialias / tokenFx / lighting / vfx / dice3d /
  spatialAudio / idleSkip / reducedMotion), the `mobile`/`balanced`/`quality`
  `PRESETS`, `resolveAuto` (mobile on coarse-pointer+compact, ≤4 cores, or
  ≤4 GiB device memory; `prefers-reduced-motion` always OR-ed on top), and
  `parsePersisted`/`serializePersisted`/`effectiveSettings` — the ONE place
  preset + overrides + device signals combine, fail-closed per key on a
  garbled `localStorage` blob, `renderScale` clamped to `[0.5, 1]` at every
  read. Per-device only (decision D1): persisted in `localStorage` beside the
  theme mirror (`readPerformanceMirror`/`writePerformanceMirror`), never the
  server `ui_state`.
- **The controller (`@shadowcat/ui-kit`):** `PerformanceController` mirroring
  `ThemeController`'s shape exactly (`$state`-backed, `subscribe`/`load`/
  `serialize`, a module singleton exported as `performanceController` — never
  `performance`, which would shadow the ambient Performance global), live
  `stats`/`showStats` state, exposed as `AppContext.performance`.
- **The render engine (`@shadowcat/render`):** `DisplayBackend` gains
  `setFrameCap`/`setRenderScale`/`render` (`createPixiBackend` removes Pixi's
  own auto-render ticker listener so the engine owns the render call);
  `wrapDirtyTracking` is the ONE dirty-flag seam every draw call flows
  through; `RenderEngine` reads the budget through a
  `RenderEngineOpts.performance` getter and drives the frame cap, render
  scale, dirty-flag idle-skip (animated-token visuals via
  `TokenView.hasAnimatedVisual` still render every tick), a stats sample
  pushed through `onStats` at most 4×/s, the lighting `static`/`off` budgets
  (fog/vision secrecy untouched — the overlay is cosmetic), the `tokenFx`
  budget (condition fx dropped, the selection highlight exempt), and
  reduced-motion snaps on token tweens and fog/light cross-fades.
- **The UI surfaces:** `Stage.svelte` re-creates the backend only when
  `antialias` flips (the one setting Pixi cannot change post-init, read
  through a `$derived` so no other edit tears the stage down) and exposes
  `data-fps-cap`/`data-render-scale`/`data-idle-skip` through a dedicated
  reactive writer; `PerformanceEditor.svelte` (a built-in Settings section —
  preset radios, per-key controls, show-stats toggle, reset-to-auto) and the
  statusbar's `PerfStats.svelte` readout.
- **Tests:** unit coverage at every layer (core truth tables, controller
  transitions, mirror round-trips, idle-skip/tween/lighting-budget engine
  tests, animator snaps, backend re-init and no-rebuild-on-other-edit stage
  tests, editor/statusbar component tests); `performance.spec.ts`
  (Playwright — preset → stage `data-*` signals, stats toggle → statusbar)
  written here and dispatcher-run, not part of this branch's own gate
  history.
Decisions taken (design doc + plan): per-device `localStorage` persistence,
never `ui_state` (D1); `effectiveSettings` as the single combination point;
`PerformanceController.set` writes the FULL resulting settings object as the
`custom` overrides, never a bare patch; dirty-flag interception at the
`DisplayBackend` boundary so no reconciler/view changes; `tickTokenAnimations`
deliberately excluded from dirty-tracking (`hasAnimatedVisual` covers the real
need); the selection highlight exempt from the `tokenFx` budget (bounded by
selection size); `lighting: "off"` never touches fog/vision secrecy;
`start()` renders one initial frame so the idle-skip accounting starts clean;
antialias re-creation keyed on a `$derived` boolean so other edits never
rebuild the backend.
Repo gates green at every commit (the 13-step commit gate: `cargo fmt
--check`, `test:scripts`, `lint`, `check:svelte-runtime`, `lint:docs`,
`lint:props`, `lint:comments`, `lint:allowances`, `lint:file-size`,
`lint:inline-tests`, `lint:aria-labels`, `lint:gate-manifest`,
`lint:settings-privacy`) plus per-task `pnpm --filter … test`, `pnpm -r
typecheck` and `pnpm docs:check-examples` runs. The full gate battery runs at
the milestone's integration task.
### M28 · Sandboxed third-party validators ✅
Branch `m28-sandbox`, cut from `main`, executed from the approved plan
`docs/superpowers/plans/2026-09-11-m28-sandboxed-validators.md` (design:
`docs/superpowers/specs/2026-09-11-m28-sandboxed-validators-design.md`). Delivered:
- **`wasmi` 0.51.5 + `wat` 1.259.0** (Task 1 verified the resolved crate's API against the
  spec's assumed names; the corrections are recorded in the spec's §3). Release binary size
  after this milestone: 13,732,864 bytes / 60 MiB cap.
- **`src/server/src/sandbox/`**: `ValidatorVerdict`/`ValidatorFault`/`FaultKind`/`ValidatorInput`
  (`validate_document`'s embedded-tree walk, mirroring
  `validation::validate_system_schema_tree`'s recursion exactly, AND its own maintenance of the
  per-(world, module) fault counter), `runtime::run_validator` (fuel/memory/instance-limited
  per-call `wasmi` host, `env.log` the only import, a 50ms post-hoc `TooSlow` reclassification
  plus a 250ms `Hung` hang guard around the `spawn_blocking` join), `registry::ValidatorRegistry`
  (compiled-once, mtime-invalidated cache; also home of the per-(world, module) consecutive-
  fault `DashMap`, surviving a rescan via `ValidatorRegistryCache`).
- **Manifest + discovery**: `module.json`'s `validators` key, `InstalledModule.validators`,
  the traversal guard shared with `http::module_routes::serve_module_file`.
- **`WorldModuleEntry`** replaces the bare enabled-module-id `Vec<String>` (`Repository::
  world_enabled_modules`/`set_world_enabled_modules`, `GET`/`PUT
  /api/worlds/{world}/enabled-modules`, `module-rest.ts`, `ModuleManager.svelte`'s second
  "Run sandboxed validators" toggle) — a legacy string-array setting reads as every id
  `validators_enabled: false`.
- **Placement**: `apply_intent`'s validator pass runs BEFORE the write transaction opens,
  against a read-only pre-image, relying on Phase 1's existing OCC check to catch a stale
  read; `import_world`'s runs inside its own already-exclusive transaction. Both chokepoints
  call the SAME `sandbox::validate_document`, which first re-runs Phase 1's own pure structural
  validators on the document and returns that error untouched on failure — a malformed
  submission never reaches, or counts against, a validator. Never `apply_command`.
- **Fault policy**: `DataError::Validator(ValidatorFault)` (technical fault, carrying
  `module`/`kind`/`consecutive`) alongside the existing `DataError::OpFailed` (an authored
  refusal); `ServerMsg::Reject.detail` (new optional wire field) carries the reason to
  `App.svelte`'s toast as a text node. The consecutive-fault counter is COUNTED inside
  `sandbox::validate_document` (a `DashMap` on `sandbox::registry::ValidatorRegistry`, surviving
  a rescan via `ValidatorRegistryCache`) and ACTED ON by `ws::conn`, which calls
  `Room::disable_faulting_validator` at `sandbox::VALIDATOR_FAULT_LIMIT` (5) — it disables the
  module, posts a GM-only notice, and resets the streak via the new
  `Repository::reset_validator_fault_streak`.
- **`examples/validator-rust/`**: a `no_std`, dependency-free reference validator (refuses a
  negative `actor.system.hp`); `src/server/tests/sandbox.rs` builds it for real on every
  `cargo test --all` and never skips on a missing `wasm32-unknown-unknown` target; the target
  was added to the three-OS `rust` CI job and the `docs` job.
- **Docs**: `docs/design/sandboxed-validators.md` (threat model),
  `docs/site/guides/creating-a-validator.md`, a cross-link from `creating-a-module.md`,
  ARCHITECTURE.md §3/§4/§5 updated (the parked sandbox row struck, the Deno bullet rewritten
  to record the wasmi choice). `docs/PLAN.md`'s Phase-3 section already enumerates M28 as an
  owned milestone — the older "parked capability Phase 3" deferral paragraph the plan told
  this task to delete was already gone when the section was restructured, so no deletion was
  needed.
- **Skills**: new `shadowcat-codebase-sandbox`; `module-toolchain`/`documents-permissions`
  updated — edited in the plugin checkout, staged uncommitted for the dispatcher's
  review-and-commit flow.
- **Recorded design decisions** (spec gaps the amendment left implicit, not
  re-interpretations of an explicit instruction): the fault counter lives on
  `sandbox::registry::ValidatorRegistry`/`ValidatorRegistryCache` rather than `Room`, since a
  compiled-module registry is rebuilt on every rescan and the counter must survive that
  rebuild; `ValidatorVerdict::Fault` and `DataError::Validator` share one `ValidatorFault`
  payload type rather than duplicating its three fields; a module's own `Refuse` resets its
  streak exactly like `Accept`, since only `Fault` is evidence of a technical break. Fixed
  forward during implementation: `CompiledValidator` carries its compiling `Engine` (a wasmi
  `Module` is engine-bound); `TooSlow` reclassifies only completed (non-trapping) calls, so a
  trap's precise `FaultKind` is never masked; the slow-call budget is measured on the blocking
  thread; test fixtures use the non-engine `"item"` doc_type (an `"actor"` fixture with no
  engine body fails the structural pre-pass before any validator runs).
### M24 · VFX ✅
Branch `m24-vfx`, executed from the approved plan
`docs/superpowers/plans/2026-09-11-m24-vfx.md` (design:
`docs/superpowers/specs/2026-09-11-m24-vfx-design.md`). Delivered:
- **Server-derived grid sheet (no new codec):** any animated GIF/WebP upload
  is decoded once at commit/reconvert time (never lazily) by
  `data::asset::process::generate_grid_sheet` into `<uuid>.sheet.webp`
  (frames tiled near-square, longest side capped at `SHEET_MAX_PX` = 4096,
  lossless) plus a `<uuid>.sheet.json` sidecar; the geometry/timings persist
  as flat `sheet_*` columns on the `assets` row (`AssetMeta.sheet`, ts-rs
  `SheetMeta`), ride `SIBLING_SUFFIXES` through commit/replace/delete/
  export-import, and serve membership-gated as `?variant=sheet` (never
  regenerated on demand — a missing sibling 404s).
- **Single-asset metadata seam:** `GET /api/assets/{uuid}/meta` +
  `@shadowcat/core`'s `getAssetMeta`/`AssetMetaCache` — a client that never
  listed the world's assets resolves one asset's pipeline metadata
  synchronously before playing it as a VFX source (`Stage.svelte` warms
  every emitter's asset and awaits the warm before a one-shot's first
  lookup).
- **Spritesheet pairing:** a PNG/WebP atlas + a PixiJS-format sidecar JSON
  uploaded as two assets, paired by the explicit tag `vfx:sheet=<json-id>`
  on the image; `assets::mutate::patch` validates the pairing (one tag max,
  JSON in-world, `meta.image` names the image's `original_name`). The
  sidecar's `animations` map must define `"default"` (the resolver never
  reads its bytes). The asset browser gained the "Pair sheet" action and a
  "VFX" quick-filter chip.
- **Wire + authz:** `ClientMsg::PlayVfx`/`ServerMsg::Vfx` aux frames
  (ScenePing shape — out-of-band, silent-drop on denial) with a separate
  per-user `vfx_rate` bucket; `ws::vfx` shares bounds
  (`MAX_GATE_WALK_COORD`, scale ≤ 8, duration ≤ 60 s) and authorization
  (Gm/Player + scene READ; spectators refused) between the raw frame and
  `/fx`. The `/fx <asset-id-or-name> @<token name>` chat command resolves
  the asset (id, then case-insensitive `original_name` via
  `Repository::asset_id_by_name`) and the token's center server-side on the
  world's active scene, never oracles an unreadable token's existence, and
  authors no message on success (a failure whispers a system notice via the
  generalized `build_system_error_notice`).
- **Render layer:** `"vfx"` core layer between `templates` and `lighting`
  (below the fog `mask`); `VfxView` (the `PingView`/`EmoteView` pattern)
  plays `EffectiveActor.vfx` emitters tracking the token's LIVE tweened
  transform (`TokenView.transformOf` — never a second interpolation) and
  transient one-shots with a 64-per-scene cap (oldest evicted);
  `DisplayBackend`/`PixiBackend` gained `setVfx`/`removeVfx`/`tickVfx` with
  per-frame durations (`computeVfxFrame`; spritesheet sidecar
  `frames[key].duration` honored, 100 ms default); `VfxAnchor` placements
  pinned (`below` footprint base / `token` center / `above` top edge,
  z-order 0/1/2, all above the `tokens` layer). Reduced motion freezes
  emitters on their last frame and skips one-shots; `PerformanceSettings.vfx`
  off tears every node down (per-device, wired at integration).
- **UI extension point + module:** `SCENE_TOOL_CONTRACT`
  (`shadowcat.scene-tool`, `SceneToolMeta{id, icon, labelKey, onSceneClick}`)
  — the scene-tools rail renders contributed tools through
  `ToolController.activeContributedId` (parallel to the closed `ToolId`
  union, mutually exclusive both directions); `@shadowcat/module-vfx`
  contributes the FX tool + a launcher-only config panel (last-picked
  asset/scale/sound in module-scoped state; inline asset pick on first
  click otherwise). `EmissionEditor` gained the VFX-tag filter + preview.
- **Decisions** (plan's Resolved design decisions, restated): contributed
  tools get a parallel `activeContributedId`, never a widened `ToolId`;
  tool config lives in a standard panel, not inline rail controls; the
  sound picker filters `kind: "other"` (no audio kind exists yet);
  fixtures split GIF (generated in-test) / WebP (committed);
  `AssetMeta.sheet.frame_ms` stays snake_case Rust-side; the two "sheet"
  discriminant keys (`kind` vs `type`) are the spec's own fixed shape;
  pairing validation rides the existing `PATCH` route, no new route;
  `/fx` resolves names against `Document.name` directly and refuses
  target-less invocations with a whispered usage notice.
- **Tests:** server pipeline (GIF + committed WebP fixture, 4096-px cap,
  idempotent reconvert), flat-column round-trips incl. export→import,
  pairing validation, `validate_bounds`/`vfx_permitted` truth tables, `/fx`
  integration (success broadcast, whispered failures, no-oracle);
  `resolveVfxSource` truth table; `VfxView` (emitter lifecycle, tween
  tracking, anchors, 64-cap eviction, duration caps, reduced motion,
  vfx-off teardown); `PixiBackend` playback (sidecar durations, tick
  advance, once-only completion); engine/session/wire parity. The e2e spec
  (`vfx.spec.ts`: emitter + FX-tool one-shot visible to GM and player, a
  player's `vfx` toggle local-only) is WRITTEN and dispatcher-run — not
  part of this branch's own gate history.

### M23 · Audio ✅
Branch `m23-audio`, cut from `main`, executed from the approved plan
`docs/superpowers/plans/2026-09-11-m23-audio.md` (design:
`docs/superpowers/specs/2026-09-11-m23-audio-design.md`; phase-3 master integration:
`docs/superpowers/specs/2026-09-11-phase3-master-integration-design.md`), as 22 sequential
tasks split M23a (server-authoritative transport, transcode, mixer UI) / M23b (spatial
audibility). Delivered:
- **Server transport:** `playlist`/`audio-state` engine doc types
  (`data::engine::audio::{PlaylistEngine, AudioStateEngine}`), the pure `audio::state::apply`
  reducer (mirrors `combat::transition`'s posture — no I/O), `WriteOrigin::AudioTransport`
  (Update-only; Create/Delete of `audio-state` are `WriteOrigin::ConfigSeed`-only, seeded once
  by `world_seed` — a genuine per-operation guard split, the first of its kind in the codebase),
  `ClientMsg::AudioTransport`/`AudioListenAs`, `ServerMsg::AudioError`,
  `audio::transport::on_active_scene` (swaps a scene's ambience on `world-settings.activeScene`
  commit).
- **Transcode pipeline (D9):** `data::asset::process::audio` — `symphonia` probe+decode →
  `rubato` resample to 48kHz → Opus VBR encode, muxed into Ogg and/or WebM sibling
  derivatives (`AudioContainers`, selected at import) alongside the untouched canonical
  original; never a canonical format swap, unlike the image pipeline's WebP conversion. Unlike
  `thumb`/`preview`, these siblings are explicitly not `Variant`s and are never regenerated on
  serve — a missing one 404s.
- **`@shadowcat/audio`:** a new framework-neutral package (`AudioEngine`, `TrackPlayer`
  server-clock-synced `<audio>` playback, `OneShotPlayer` decode+LRU cache,
  `EmitterPlayer`, `DuckControllerImpl`), Web-Audio-injected for Node testability.
- **Modules:** `@shadowcat/module-audio` (channel mixer, now-playing GM transport, playlists
  list) and `@shadowcat/module-sheet-playlist` (name/mode/channel/fade + whole-array tracks
  editor), plus the game-settings Audio fieldset (world spatial/occlusion/through-wall-gain
  overlay) and per-scene ambience picker, and the asset-browser `audio` kind.
- **M23b spatial audibility:** `scene::audibility` (falloff/occlusion/pan/listener-selection
  geometry, composed from the SAME `segments_cross`/`elevation::wall_occludes` primitives the
  sight raycaster uses — never a second occlusion rule), the `"audibility"` derived channel
  (one `SceneAudibility` slice per scene with a token, mirroring `"footprints"`'/`"vision"`'s own
  multi-scene shape, gated on whole-document `cap::READ` per emitting token — an
  identity-disclosure gate `token_light_emission`'s own field does not need),
  client `EmitterPlayer` + `AudioEngine.applyAudibility`, and the GM "listen as" preview seam.

### M25 · Multi-level maps + portals ✅
Branch `m25-levels`, cut from `main`, executed from the approved plan
`docs/superpowers/plans/2026-09-11-m25-levels-portals.md` (design:
`docs/superpowers/specs/2026-09-11-m25-levels-portals-design.md`), as 21
sequential tasks — task 21, the merge-forward integration, held until
M22/M28/M24/M23 landed on `main`, then merged `origin/main` and wired the
M24 VFX seam (the Teleport trigger's carried `vfx` asset id now plays via two
`ServerMsg::Vfx` broadcasts, source and destination scene) and an M23b
audibility inheritance test (a floor-2 emitter occluded for a floor-1
listener via the elevation-banded raycaster alone). Delivered:
- **Levels are elevation bands within one scene document, never a
  separate scene-per-floor model (decision D4).** `SceneEngine.levels:
  Vec<SceneLevel>`, each a `{id, name, bottom, top, background}` band;
  `WallEngine::elevation`/`RegionEngine::elevation`/`DrawingEngine::elevation`/
  `TemplateEngine::elevation` are renamed to the shared `ElevationBand` type
  (was `WallElevation`, wall-only). `scene::elevation::band_contains`/
  `level_of` (mirrored client-side by `@shadowcat/core`'s `bandContains`/
  `levelOf`) are the ONE point-in-band/floor-resolution predicate every
  consumer calls — movement gates, region selection, render filters, and the
  client's own `sceneScopedDocs` scoping.
- **Movement, pathfinding and region triggers all consult elevation.**
  `move_wall_entries`/`move_walls` filter occluding walls by the mover's
  elevation; `RouteMover.elevation`/`MoveGateInputs.mover_elevation` thread it
  through the gate; `region_field`/`trigger_regions` band regions by level;
  the navmesh is keyed additionally by level.
- **Vision, lighting and explored-fog are computed per level.** Visibility
  polygons, the lit mask, lighting inputs, and the `"footprints"` channel's
  per-token entries are all level-scoped server-side; `SceneSubscribe.level`
  (wired through `scene_subscribe`'s wire frame) selects which floor's
  `"vision"` channel a subscription computes. No server-side resting-token
  fog-stripping was added — explored-fog per level follows the existing
  per-recipient model unchanged.
- **Portals: `TriggerEffect::Teleport`/`PortalTarget`, `WriteOrigin::Trigger`.**
  A region's `Teleport` trigger effect repositions the entering token
  (same-scene or cross-scene), with a one-hop anti-loop guard, GM notices, a
  combat notice, and a `vfx` asset id carried (not yet played — M24's
  broadcast wiring is a Task 21 merge-forward step). `WriteOrigin::Trigger`
  is the new document-write provenance a server-authored trigger effect
  writes under, threaded through `apply_intent`'s Move-arm literal-comparison
  fix.
- **Client-side scene scoping (`sceneScopedDocs`) gains a `viewedLevel` 4th
  parameter**, applied by every render-layer view (`TokenView`, `WallView`,
  `RegionView`, `DrawingView`, `TemplateView`, `LightView`): band-shaped doc
  types scope via `bandContains` at the viewed level's own `bottom`;
  point-elevation types scope via `levelOf`.
- **`AppContext.viewedLevel`/`setViewedLevel`**: GM-persisted (mirroring
  `getPanelLayout`/`setPanelLayout`'s persistence shape) or, for a player,
  derived live from their own primary token's elevation. A `viewedLevel`
  change re-subscribes ONLY the `"vision"` channel
  (`RenderEngine.reapplyViewedLevel`) — the server, not just client
  rendering, computes per-level explored-fog.
- **`LevelSwitcher.svelte`** (any-viewer floor picker, hosted directly in
  `Stage.svelte`'s chrome — `STAGE_OVERLAY_CONTRACT` is unavailable at this
  milestone's merge order) and **`LevelsEditor.svelte`** (GM authoring of
  `SceneEngine.levels`, whole-array-commit pattern via `structuredClone`,
  contributed into `SceneBrowserPanel`).
- **scene-tools stamps the viewed level onto newly-authored content.**
  `ToolContext.viewedLevelBand`/`viewedLevelBottom` stamp elevation onto
  new walls/regions/drawings/templates (band) and tokens/lights (point);
  `editWallElevation` is generalized into a shared `editElevationBand`
  helper. The region tool's trigger editor gains a `Teleport` effect branch
  (`RegionTriggerTeleportEditor.svelte`: destination scene via live search,
  x/y, pick-on-stage targeting via `ToolController.beginPickPortalTarget`/
  `endPickPortalTarget`, elevation, VFX asset picker).
- **GM ghost-other-levels toggle + observability.** `TokenView` gains a
  `ghostOtherLevels` toggle rendering other-level tokens desaturated and
  faded (`TokenFx` gains an `alpha` entry, composed into the same
  `ColorMatrixFilter` as every other token art effect); `Stage.svelte`
  exposes `data-level`/`data-token-count` (level-scoped) read-only debug
  attributes.
Coverage: server `scene::elevation` (band/level resolution, conformance
corpus parity with the client), `scene::movement`/`pathfinding` (elevation-
gated walls/regions/navmesh), `scene::vision`/`lighting` (per-level
polygons/masks/footprints), `ws::room` (`Teleport` trigger firing, one-hop
anti-loop, notices, `SceneSubscribe.level`), `data::engine` (`SceneEngine`/
`ElevationBand`/`PortalTarget` validation); client `scene-scope.test.ts`
(the shared `sceneScopedDocs` predicate) and each view's own reconcile
tests, `worldSession.test.ts`/`ws-client.test.ts` (`viewedLevel` persistence
+ wire), `engine.test.ts`/`Stage.test.ts` (`reapplyViewedLevel`, `data-level`/
`data-token-count`), `LevelSwitcher.test.ts`/`LevelsEditor.test.ts`,
`controller.svelte.test.ts`/`ToolRail.test.ts` (elevation stamping, the
`Teleport` trigger editor incl. pick-on-stage), `token-view.test.ts`/
`pixi-backend.test.ts` (the ghost toggle + `alpha` fx). Full repo gates
(`cargo test`/`clippy`/`fmt`, `pnpm -r test`, typecheck, lint,
`lint:comments`) green at every commit. `src/client/shell/e2e/levels.spec.ts`
(dual-session GM+player: two authored floors, per-floor token scoping, a
Teleport region trigger walked into) is WRITTEN and typechecked but NOT RUN —
the dispatcher executes the browser suite separately.

### M20 · Full default module suite ✅
Branch `m20-module-suite`, cut from `main`, executed from the approved plan
`docs/superpowers/plans/2026-09-10-m20-default-module-suite.md` (design:
`docs/superpowers/specs/2026-09-10-m20-default-module-suite-design.md`), as
10 sequential tasks (task 7 a merge-forward of `main` bringing M21's
`searchDocuments` `docTypes` filter). Delivered:
- **Shared seams (`@shadowcat/core`/`@shadowcat/ui-kit`):** `firstChannel`
  (`chat-docs.ts`, moved from `module-combat-tracker`'s `model.ts`) and
  `buildMoveOp` (`move-op.ts`, moved from `module-asset-browser`'s
  `folderOps.ts`) hoisted to core so no consumer forks either decision;
  `EmissionEditor` moved to `@shadowcat/ui-kit` beside `LightEmissionEditor`;
  `AUTHOR_CAPS`/`grantAuthor` (`scene-docs.ts`) — the one place "what an
  author may do to their own document" is stated, stamping
  `permissions.users[owner] = "owner"` plus `core:delete`/
  `core:edit_permissions` onto `by_role.owner`; `buildNoteDoc`/
  `buildTableDoc` call it through their `opts.owner`.
- **Create-gate mirror:** `ServerMsg::Welcome.role_capabilities`
  (`RoleCapabilities { all, by_type }`), projected per-connection by
  `data::permission::project_role_caps_for` from `WorldCapDefaults.role_caps`
  — never another role's grants cross; `@shadowcat/core`'s `canCreateDoc`
  mirrors `apply_intent`'s Create arm, `WorldSession.canCreate`/
  `AppContext.canCreate(docType)` expose it, closing `capabilities.ts`'s
  pre-existing `TODO`. `AppContext.canDelete(doc)` mirrors
  `Operation::Delete` through the SAME `#capsFor` resolver `canEdit` already
  used — never a second resolver call, never raw `doc.owner`.
  `ActorsPanel`'s create form gained `canCreate(ACTOR_DOC_TYPE)` gating (a
  new restriction, intended: it hides exactly what the server would refuse).
- **Rejected-intent toast:** `WorldSession`'s `onReject` now also calls a
  caller-supplied sink; `App.svelte` wires it to `notifications.push` with
  `t("intent.rejected.<forbidden|conflict|invalid>")` text — every sheet
  built on `setField` inherits shell-wide feedback on a refused write.
- **Actor sheet emissions:** `ActorSheet` renders one `EmissionEditor` bound
  to `engine.aura`/`sound`/`vfx`, committed through the sheet's existing
  `setEngine`, no GM gate (carried light alone keeps its GM gate — a vision
  input, unlike an emitter).
- **`@shadowcat/module-sheet-note`** (`NoteSheet.svelte`): title, a
  visibility select over `/permissions/default` (rendered for the author via
  `grantAuthor`'s `core:edit_permissions`), the server-derived body through
  `SegmentList` gated on `firstChannel`, a draft-base edit flow over
  `engine/source` (the OCC `old` is the draft's BASE, not the live stored
  value, so a concurrent edit refuses with `conflict` instead of being
  silently overwritten), sort, and parent/children tree navigation with a
  `canCreate`-gated "New child note".
- **`@shadowcat/module-sheet-table`** (`TableSheet.svelte`/`RowEditor.svelte`/
  `EntryEditor.svelte`/`rowOps.ts`): name/description/draw-rule fields, a
  whole-array `rows` editor (`set_pointer` cannot resize an array, so every
  row/entry mutation replaces the whole array on `change`, never `input`),
  Draw posting through `ctx.chat.drawTable` with the server's refusal
  surfaced verbatim (no client-side draw-count cap). The `doc`/`draw` entry
  pickers use `ctx.searchDocuments` with `docTypes` once task 7's
  merge-forward landed it — no client-side re-filter.
- **`@shadowcat/module-notes`** (`NotesPanel.svelte`/`NoteTree.svelte`/
  `tree.ts`): `buildNoteTree` builds the parent/children tree from the
  recipient's own redacted view, promoting a child whose parent is
  unreadable to root rather than hiding it; live search
  (`docTypes: ["note"]`) replaces the tree with a flat hit list through the
  SAME row component, so a hit's Delete/Move-to/open affordances never fork
  into a second shape; Delete gates on `canDelete(doc)`, never raw
  ownership; Move-to (GM-only, mirroring the server's GM-only `Move`
  operation) dispatches `buildMoveOp`.
- **`@shadowcat/module-tables`** (`TablesPanel.svelte`): name-sorted list,
  live search (`docTypes: ["table"]`), per-row quick Draw disabled while
  `firstChannel` is `null`, Delete gated on `canDelete(doc)`. Create builds
  `{ draw: { kind: "weighted" }, rows: [], description: "" }` with
  `owner: ctx.selfId`, so a granted player edits and deletes the table they
  made.
- **Shell wiring:** `App.svelte`'s module list gains `notes`, `tables`,
  `sheetNote`, `sheetTable`; `defaultModuleOrder.test.ts` covers both;
  `docs/site/.vitepress/config.mts`'s Gameplay group gained the pre-existing
  `combat-tracker` entry it was missing, plus `notes`/`tables`.
- **Tests:** `notes.spec.ts`/`tables.spec.ts` (Playwright, written to spec
  §9 — the notes flow's create/edit/share/roll/child-share sequence across a
  GM and an invited player; the tables flow's row-add/draw/quick-draw with
  both the GM's and the player's chat cards asserted, including the roll
  tooltip trigger `SegmentList` renders unconditionally for a `table_draw`
  segment on every recipient) PASS under the dispatcher-serialized run on
  port 31999.
- **Derived engine paths are capability-gated like any other write.** A
  server-derived engine path (`data::engine::derived_engine_paths`, today
  only `NoteEngine::derive_body`'s `/engine/body`) rides an Update's
  returned `Command`, the `world_events` log, and the broadcast as an extra
  `FieldChange` alongside the caller's own requested changes
  (`data::validation::derive_engine_side_effects`), and — for every origin
  that does not skip capability gates (`WriteOrigin::skips_capability_gates`)
  — is checked against the same declared
  `CapabilityRequirement`s (`data::permission::declared_caps_for_path`) any
  other write to that path would need, using the SAME `Access` Phase 1
  already resolved for the actor rather than re-resolving it in Phase 2.
Decisions taken (full log: design doc §11, M1–M18): four packages, one per
doc family/sheet type (M1); markdown + server-derived-body rendering, no
second `{@html}` sink (M2); the draft's BASE as the note-save OCC pre-image
(M3); whole-array rows writes (M4); table entries name only `doc` targets,
never a placed token (M5); one shell-wide reject toast (M6); `canCreate`
gates the create affordance rather than `role === "gm"` (M7); `EmissionEditor`
belongs in `ui-kit` (M8); `firstChannel` over a `"general"` literal (M9);
panels wait for the merge-forward, sheets do not (M10); neither new panel is
`gmOnly` (M11); no client-side draw-count cap (M12); a hidden-parent note
promotes to root (M13); `permissions.default` is the note's audience switch,
not a per-user share list (M14); `grantAuthor` is the one place an author's
`core:delete`/`core:edit_permissions` grant is stamped (M15); actor ownership
stays GM-assigned, not `grantAuthor`'d (M16); `canDelete` mirrors the
server's gate through the shared resolver, never raw ownership (M17); the
`ActorsPanel` create form gains the `canCreate` restriction it previously
lacked (M18).
Full repo gates (`cargo test --all`, `cargo fmt --check`, `cargo clippy -D
warnings`/`-D missing-docs`, `pnpm -r typecheck`, `pnpm -r test`, `pnpm
build`, `pnpm lint`/`lint:docs`/`lint:props`/`lint:comments`/
`lint:allowances`/`lint:file-size`/`lint:inline-tests`/`lint:aria-labels`/
`lint:gate-manifest`/`lint:settings-privacy`, `pnpm docs:check-examples`,
`pnpm run test:scripts`, `pnpm run check:svelte-runtime`, `pnpm --filter
"shadowcat-example-*" build`) green at every commit; `git diff --exit-code
src/types/generated` clean after the Welcome field's ts-rs regen. The
browser suite (`pnpm --filter @shadowcat/shell e2e`), including the two
specs this milestone adds, is dispatcher-run, not part of this branch's own
gate history.

### M27 · Voice ducking ✅
Branch: `m27-ducking`. Spec: `docs/superpowers/specs/2026-09-11-m27-voice-ducking-design.md`.
Delivered: `shadowcat audio-monitor` subcommand (Windows WASAPI / macOS Core Audio process tap
/ Linux PipeWire backends behind one `SessionMonitor` trait; a localhost, origin-gated
WebSocket at `/levels`; `hello`/`levels`/`watch` frames; watch-list filtering server-side).
`@shadowcat/module-ducking`: `KeySource`, `MicVadSource` (`VadEngine` + `vad.worklet.ts`,
PII-invariant boolean-only worklet messaging), `OsMonitorSource` (reconnect/backoff),
`DuckSourcesController`, a per-device `localStorage` preferences mirror, and the
`DuckingSettings.svelte` contributed section. New client seam: `SETTINGS_SECTION_CONTRACT`
(`Contribution.settingsSection`), rendered by `Settings.svelte` after its built-in content;
`settings` module now `provides` it. Wired to M23's real `DuckController`/`AudioApi.context()`
via `DuckingRuntime.svelte`, a headless component contributed into the always-mounted
`shadowcat.surface:overlay` surface rather than from `register(ctx)` directly — `ModuleContext`
(the framework-neutral type a module's `register` receives) carries no `audio` member, only
`AppContext` (the Svelte-reachable shell context) does, and the key/OS-monitor sources must
keep ducking while the Settings panel — which unmounts on close — is closed. Dependency
review: `windows` 0.58.0 (MIT OR Apache-2.0) and `core-foundation` 0.10.1 (MIT OR Apache-2.0)
and `pipewire`/`libspa` 0.8.0 (MIT, binds `libpipewire-0.3`, also MIT) all PASS; `coreaudio-rs`/
`coreaudio-sys` were evaluated and NOT USED (`coreaudio-sys` 0.2.18 does not wrap
`AudioHardwareCreateProcessTap`), so `macos.rs` hand-binds the process-tap surface via
`extern "C"` over `core-foundation`. CI: PipeWire dev headers on the Ubuntu legs of `rust`/
`docs`. Tests: `cargo test --all` 3787 passed 0 failed (2787 lib unit + 130 integration + 870
doc-tests); `pnpm -r test` all packages green (`@shadowcat/module-ducking` 41 tests across 9
files). e2e: `ducking.spec.ts` written, NOT run by this milestone (dispatcher-run per master §4).
Verification caveat: `linux.rs`'s passive monitor-port capture stream and `macos.rs`'s
process-tap IO callback (peak measurement on both platforms) are implemented against the
published `pipewire`/`libspa` 0.8 and Core Audio process-tap API surfaces, but are unverified
end-to-end without a real Linux/macOS host with audio hardware in this development environment
— `macos.rs`'s `CATapDescription` construction in particular goes through hand-transcribed
Objective-C runtime calls with no `objc`/`objc2` dependency, the single highest-risk surface in
the file. Both backends' non-capture surface (node/process enumeration, naming) was checked
against the resolved crates' vendored source.


### M26 · 3D dice ✅
Branch `m26-dice-3d`, cut from `main`, executed from the approved plan
`docs/superpowers/plans/2026-09-11-m26-dice-3d.md` (design:
`docs/superpowers/specs/2026-09-11-m26-dice-3d-design.md`; master:
`docs/superpowers/specs/2026-09-11-phase3-master-integration-design.md`). Delivered:
`DieRecord.kind: Option<DieKind>` (every-recipient, filled at all three
`dice::eval::groups` construction sites, `#[serde(default)]` fail-closed for a
pre-existing roll); `DiceSettingsEngine.sound: Option<Uuid>` plus
`DiceSettingsEngine::validate` wired into `normalize_engine`'s `"dice-settings"` arm; the
client's hand-written `chat-docs.ts` mirror (`kind` on `DieRecordSchema`, `RollEmbedSegment`
extracted to a named export); `STAGE_OVERLAY_CONTRACT` (`shadowcat.stage-overlay`) and
`Stage.svelte`'s `<Surface>` render of it; `@shadowcat/module-dice-3d` — a transparent
`three`/`@dimforge/rapier3d-compat` overlay canvas, lazy-imported on first roll, seeded from
`roll_id` (`mulberry32`) so every client throws the same tumble, remapping each die's face
labels after settle (`remapFaces`) so the up face always shows the server's authoritative
result (D6); a store-subscription trigger (`trigger.ts`) that seeds a `seen` set from the
cold-start snapshot, plays a `roll_embed`/`table_draw` arriving after mount exactly once,
and re-plays a recalculated roll under its new `recalc_history` length; a `<= 3` concurrent
tumble queue with a `+N` overflow badge past 30 dice; `Dice3DBridge` (the
`SceneInteractionBridge` late-binding pattern) exposing `AppContext.dice3d.roll`/`.clear`;
the dice-settings sound picker on the game-settings panel.
Decisions taken (full log: design doc, master §9 D5/D6): a separate three.js WebGL context
on a transparent overlay canvas, never the PixiJS context (D5); the client always shows the
server's rolled value, simulating locally only for the tumble's appearance, never for the
result (D6). This milestone's own resolution of the milestone-spec/master-spec seam
description (master §2.5's one-line "chat-card drives it" summary vs. the milestone spec
§2.3's fully-worked direct-store-subscription design): the milestone spec's design is
authoritative — dice-3d has no dependency on `chat-card`. Two plan-level corrections the
implementation surfaced: the `@types/three` open question resolved from published registry
metadata (`three@0.169.0` ships no bundled declarations, `@types/three@0.169.0` tracks it
1:1 — the devDependency stays); and the plan's d10 geometry (apex `1.2`, ring height `0.4`,
kite decomposition `{apex, 1 upper, 2 lowers}`) is mathematically incapable of planar kite
faces — the shipped `geometry.ts` derives every shape from one construction (Platonic
solids from their dual's vertex directions, the d10 from the corrected trapezohedron with
apex/ring-height `(2+φ)/(2−φ)`), verified by node-environment planarity/containment tests
rather than an unverifiable `ConvexGeometry` face ordering.
Coverage: `dice::eval::groups::tests`/`dice::outcome::tests` (kind population at all three
sites, serde-default fail-closed), `data::engine::tests` (`sound` round-trip, `validate`
wiring), `chat-docs.test.ts`'s drift guard (`RollEmbedSegment`), `remapFaces.test.ts`/
`rng.test.ts`/`shapes.test.ts` (truth tables: every standard shape, the d100 split, symbolic
faces, unused-face padding), `geometry.test.ts` (per-shape face counts and polygon sizes,
planarity, hull containment, outward unit normals), `trigger.test.ts`
(seed-at-mount/play-once/recalc-replay/queue-cap/overflow-badge),
`DiceEngine.test.ts`/`DiceOverlay.test.ts` (`three`/`@dimforge/rapier3d-compat` mocked via
`vi.mock`), `defaultModuleOrder.test.ts`'s new `dice3d` case, and `dice-3d.spec.ts`
(written; dispatcher-run — GM+player settle to the same value, dice3d-off leaves the player
idle). The 13-step commit gate (fmt, scripts tests, eslint, docs/props/comments/
allowances/file-size/inline-tests/aria-labels/gate-manifest/settings-privacy lints,
svelte-runtime check) is green at every commit on the branch; the full battery
(`pnpm install` for the three/rapier lockfile edge, `pnpm -r typecheck`, `pnpm -r test`,
`pnpm build`, `cargo test --all`, docs builds) runs in the dependency-install lease window
that follows the branch's code-complete state, and the browser suite
(`pnpm --filter @shadowcat/shell e2e`),
including this milestone's new spec, is dispatcher-run, not part of this branch's own gate
history.

## Documentation campaign — completed sweeps

The campaign's open tail (buddy-check convergence, final ratchet, skills documentation-reference
pass) lives in [`PLAN.md`](PLAN.md). Sweep 13 (property/type/full-coverage pass) merged as
`33f20b1` after the entries below were written.

- **Phase 1 — infrastructure + guides: COMPLETE (2026-07-30, `docs-phase1-infrastructure` branch).**
  VitePress portal (`docs/site/` → `pnpm docs:build` → `dist-docs/`, served by `pnpm docs:serve`),
  TypeDoc workspace reference (packages strategy, per-package `typedoc.json` extending
  `typedoc.base.json`), rustdoc with private items, assembly + portal link check
  (`scripts/assemble-docs.mjs`), the `@example` extraction/typecheck staleness gate
  (`scripts/extract-ts-examples.mjs`, CI-blocking), warn-tier doc-coverage lints
  (`eslint.docs.config.js` / `pnpm lint:docs`, TS + svelte; informational clippy `-W missing-docs`
  + nightly rustdoc example-presence steps in the CI `docs` job), three guides (hosting /
  creating-a-module / creating-a-system) code-importing two CI-built worked examples
  (`examples/module-initiative-tracker`, `examples/system-minimal`), 20 per-module portal pages,
  and the wire-protocol page. Spec: `docs/superpowers/specs/2026-07-30-documentation-system-design.md`.
- **Sweep 1 — server-ops: COMPLETE (2026-07-30).** `config.rs`/`db.rs`/`backup.rs`/`modules.rs`/
  `lib.rs`/`main.rs`/`bin/test_server.rs` fully documented (51-item backlog → 0) with doctests on
  every lib function (15 doctests; `no_run` for infra-bound, ` ```text ` in bin crates where
  rustdoc runs no doctests). All six non-root files carry `#![deny(missing_docs)]` +
  `#![deny(clippy::missing_docs_in_private_items)]` — the 3-OS clippy `-D warnings` step now
  enforces them (ratchet-bite verified by mutation). Caveat: `lib.rs` itself carries no deny (a
  crate-root inner attr would cover every module prematurely); its items are review-guarded until
  the final ratchet. Calibration patterns (doctest policy, per-item-class doc shapes, flip
  mechanics): `docs/superpowers/plans/2026-07-30-docs-sweep1-server-ops.md`.
- **Sweep 2a — data core: COMPLETE (2026-07-30).** `data/{document,command,mod,permission,
  repository,membership,validation,search,asset,sqlite}.rs` fully documented (185-item backlog
  → 0) with doctests on constructible public fns (authz predicates, pointer ops, search
  partitioning — several pin security semantics: fail-closed default access, strip-before-
  transmission, the public index's no-GM-text property, null-vs-absent). ts-rs bindings
  regenerated with inherited doc comments (shape-checked comment-only). Nine leaf files carry
  the two inner deny attributes; `data/mod.rs` uses an ITEM-scoped `#[deny(...)]` on `DataError`
  instead — an inner attr there would cascade to the unswept `data/engine/` (Sweep 2b).
  Ratchet-bite mutation-verified.
- **Sweep 2b — data/engine: COMPLETE (2026-07-30).** All five engine files documented (172-item
  backlog → 0; registry/geometry/token/scene bands with unit- and gate-exact field docs; runnable
  doctests pin the both-ways engine-band gate, deny_unknown_fields rejection, and
  absent-optional → explicit-null normalization). The whole `data/` tree is now deny-ratcheted:
  the five engine files carry inner attrs AND `data/mod.rs` upgraded from its item-scoped
  `#[deny]` exception to file-level inner attrs (every child is now swept — the 2a caveat is
  retired). Both new scopes mutation-verified.
- **Sweep 3 — ws/ realtime: COMPLETE (2026-07-30).** 157-item backlog → 0 (protocol.rs's full
  wire surface field-documented — flows into the ServerMsg/ClientMsg ts-rs types the docs-site
  protocol page links; room fan-out/resync tiers/registry; connection ingress/egress split).
  All six ws/ files carry the inner deny pair (mod.rs cascade included); mutation-verified.
- **Sweep 4 — http/ + auth/: COMPLETE (2026-07-30).** 109-item backlog → 0 (routes.rs's full
  REST surface: request/response struct fields + handler docs citing the real authz gate per
  route and the existence-hiding contract — 404-uniform on by-id routes via `by_id_not_found`,
  403 on caller-supplied-world routes where a denial leaks nothing; AppState/AppError/throttle/upload-limiter;
  auth: session-key DB persistence per `load_or_create_key`, invite selector/verifier split,
  ServerRole orthogonality). All 13 http/+auth/ files carry the inner deny pair (both mod.rs
  cascades included, clean files too); both trees mutation-verified.
- **Sweep 5 — scene/ + health.rs: COMPLETE (2026-07-30).** 129-item backlog → 0 (resolved-scene
  settings enums/fields, SceneEcs surface + engine-decode cache, the visibility-inputs
  fingerprint doc re-anchored onto the struct it describes, region shape/behavior/composition,
  A* surface with the cost-per-rule variant docs, lighting/vision/explored/grid-shape/navmesh
  leaf items, HealthStatus with regenerated comment-only bindings). All 12 scene/ files +
  health.rs carry the inner deny pair; both scopes mutation-verified.
- **Sweep 6a — chat/: COMPLETE (2026-07-30).** 83-item backlog → 0 (link-preview pipeline with
  both SSRF-arm citations and the misattached `enrich` doc re-anchored; message attribution/
  audience/segment model with regenerated comment-only `ActorOwnerRef`/`Audience` bindings; roll
  refusal reasons with real cap-constant citations; content policy, preview cache, shortcodes,
  command parsing). All 8 chat/ files carry the inner deny pair; mutation-verified in two files.
- **Sweep 6b — dice/: COMPLETE (2026-07-30).** 172-item backlog → 0 (AST/modifier/crit/tier
  types per-variant + per-field; notation tokens and grammar rules quoted from the lexer/parser;
  outcome wire types; eval-stage modules; seeded-RNG determinism with a same-seed doctest;
  saturating-fold semantics incl. the div-by-zero-yields-0 truth). All 16 dice/ files carry the
  inner deny pair; mutation-verified in spec.rs + eval/crit.rs. **The server crate is now fully
  deny-ratcheted except `lib.rs` (reserved for the final ratchet).**
- **Sweep 7 — client/core: COMPLETE (2026-07-31).** 620-item backlog → 0 across 6 tasks
  (scene-docs 119; ws-client+merge 144; templates+actor 97; user-rest/store/capabilities/optimistic
  89; contributions/modules/hooks/i18n/mock-server/asset-rest/sheets 101; the remaining 14 small
  files 70). **First per-package TS ratchet:** `client/core` globs now run at `error` in
  `eslint.docs.config.js` via a dedicated block, with the rule set extracted into
  `rulesAt(severity)` so ratcheted and warn-tier packages cannot drift in WHICH rules they enforce.
  Mutation-verified (`pnpm lint:docs` exits 1 naming the file when a doc comment is removed).
  `reportUnusedDisableDirectives:false` narrowed from the whole TS glob to the single file that
  needs it. Also corrected a stale server-crate authz claim found while documenting the client:
  `assets.rs`'s upload/replace/delete were documented "GM/owner-gated" but are GM-only via
  `require_gm` with no owner exception.
  Plan: `docs/superpowers/plans/2026-07-30-docs-sweep7-client-core.md`.
- **Sweep 8 — client/render: COMPLETE (2026-08-01).** 339-item backlog → 0 across 6 tasks
  (engine 79; pixi-backend+backend.mock 81; geometry+grid+camera 56; token-view+animator+animation
  54; lighting+fog-blend+compositor+layers 40; the remaining 8 small files 29). `client/render`
  joins `client/core` in the ratcheted `error` block; mutation-verified, and the package swept for
  orphaned doc blocks (the class the gate cannot see).
  **This sweep found more defects outside the docs than in them**, all by taking claims seriously
  enough to verify them:
  - A real **rendering bug**: `Grid.hexLines` scanned too narrow a `q` range, leaving hexes centred
    *inside* the viewport undrawn (50 at 1920×1080/size 50). Surfaced by trying to verify a new
    "draws every hex" completeness claim. Fixed + regression-tested + mutation-proven; the old test
    asserted only `lines.length > 0` and structurally could not catch it.
  - Two **docs-gate integrity defects**: the example extractor never purged its scratch dir (stale
    examples kept being typechecked, a deleted `@example` still counted as covered), and its fence
    regex required `\n` after ` ```ts `, so a CRLF working copy silently dropped every example in
    that file while the gate reported green. Both fixed + mutation-proven.
  - A **sibling divergence** closed: `drawing-view`/`template-view` accepted non-numeric coordinates
    while `region-view`/`wall-view` rejected them. All four now guard identically, on the raw fields
    before tessellation (placement matters: JS coerces `null` to 0, so a post-tessellation guard
    sees plausible geometry and never fires).
  - **Codebase-skill drift**: `shadowcat-codebase-scene-rendering`'s CORE_LAYERS indices were each
    off by one, which matters because module authors place layers at a fractional order relative to
    them. **Nothing routinely checks skills against code** — this was caught incidentally.
  Plan: `docs/superpowers/plans/2026-07-31-docs-sweep8-client-render.md`.
- **Sweep 14 — Rust doc examples, server crate: COMPLETE (2026-09-10, `local-gate-enforcement`
  branch).** The docs job's "Doc examples present (Rust)" step had never enforced anything:
  rustdoc's `missing_doc_code_examples` lint is unstable, and denied without its feature gate it
  is reported as an unknown lint and the run exits 0. `scripts/cargo-doc-strict.mjs`'s examples
  mode now prepends `-Zcrate-attr=feature(rustdoc_missing_doc_code_examples)` to the deny, so the
  stable-built crate carries no `#![feature]` and the step goes red for real. Measured with the
  gate live: 695 public items (342 fns, 244 structs, 105 enums, 4 traits across 97 files) had no
  Rust code block in their docs; eleven carried a ` ```text ` fence, which the lint does not count.
  Every one now carries a single fenced example under `# Examples` that uses the item visibly and,
  wherever it can run, asserts an outcome that follows from the item's contract — in-memory
  `SqliteRepository::connect("sqlite::memory:")` for the persistence and handler examples,
  serde wire shapes for the engine-band types, real-socket `axum_test` transport for the WS
  upgrade. `no_run` survives only where running needs a live server, a listening socket, a real
  on-disk tree or a multipart body. Twelve implementers worked disjoint file sets in one tree;
  twelve read-only reviewers then failed seven batches for the shapes the brief predicted —
  `no_run` on examples whose assertions already passed without disk state (54 sites in two
  batches, one of which had never executed its examples at all and hid ten genuine failures
  behind the fence), `matches!` of a value against the variant it was just built from, a value
  asserted equal to the literal the example itself assigned, and one comment generalising a
  `skip_serializing_if` on one field to the whole struct. All fixed and re-run. The crate's
  doctest count went from 94 to ~790; the full pass measures ~6.5 min at 8 threads locally and
  runs on every matrix leg. Two rulings and one detector gap are recorded in
  `POST_WORK_FINDINGS.md` (the `RingBuffer` construction-only examples; the comment-reference gate
  reading a doctest's `spec: None` field as prose). Lesson recorded: a gate that has never gone red
  is not known to be a gate — positive-control every new check, and measure the count before
  enabling one that has been "on" for a long time.
- **Sweep 12 — chat/entry/settings/sheets/topbar/assets, then the repo-wide ratchet: COMPLETE
  (2026-08-05).** 154-item backlog → 0 across 7 content tasks (chat + chat-card + chat-composer;
  entry; settings + topbar; sheet-actor + sheet-item + game-settings + assets; a `docs:check-examples`
  fix pass), then Task 8 converted every remaining warn-tier package to `error`: the ratcheted `.ts`
  and `.svelte` blocks in `eslint.docs.config.js` now take the SAME four globs as the warn-tier
  blocks (`src/types/**`, `src/client/**`, `src/modules/**`, `examples/**`) instead of an enumerated
  package list, so every package under those globs is gated — not just the twelve named packages
  Sweep 11 left ratcheted. The warn-tier blocks are kept, not deleted, but flat config gives the
  LATER block precedence per rule key: with the ratcheted block's `files` now byte-identical to its
  warn-tier sibling's, the warn tier is fully SHADOWED (every file resolves to the ratcheted block's
  `error` severity) rather than staging anything on its own — `rulesAt` is one function feeding both
  tiers, so it cannot hold function rules at `error` and a future property rule at `warn`
  simultaneously once the globs match. Sweep 13 therefore stages its new contexts through a
  **separate** config file instead of this warn tier (see the Successor note below).
  Whole-repo `lint:docs` after Sweep 12: **0 warnings, 0 errors.** Doc examples 332 → 333.
  Ratchet mutation-proven in all four required ways (undocumented function in a ratcheted `.ts`
  file; undocumented function in a ratcheted `.svelte` `<script>`; a deleted `@param` in a `.ts`
  file; a deleted `@example` in a `.svelte` file) — each independently fails at `error` and the
  tree returns to green after reverting.
  **This closes function-level doc coverage only.** Property/type coverage is explicitly NOT part
  of this gate (`jsdoc/require-jsdoc`'s `ArrowFunctionExpression`/`FunctionExpression` requirements
  are off, and there is no rule for plain property/type declarations at all) — **~1,329 such sites
  remain ungated**, per the Sweep 13 plan. Do not read "Sweep 12 complete" as "the codebase is fully
  documented."
  Plan: `docs/superpowers/plans/2026-08-05-docs-sweep12-chat-entry-settings.md`. Successor:
  **Sweep 13 — property, type and full-coverage documentation pass**
  (`docs/superpowers/plans/2026-08-05-docs-sweep13-property-coverage.md`), which adds the
  property/type/named-arrow contexts to a NEW, separate `eslint.props.config.js` — **not** to this
  file's `rulesAt`, where they would land at `error` repo-wide on day one — giving them their own
  warn/ratcheted staging pair run as `lint:props`, so the two configs can neither shadow nor be
  shadowed by each other. It then burns down the ~1,329-site backlog and, as its final task,
  consolidates both configs into `eslint.config.js`.
  **Required reading for every implementer and reviewer:**
  `docs/design/doc-sweep-truthfulness-rules.md` — fourteen rules derived empirically from Sweeps
  7–11, where every fix round was triggered by a doc sentence asserting something FALSE, never by a
  missing comment. Note especially that a green `lint:docs` proves tag presence, not correctness or
  placement — and per Rule 14, it counts `/** */` tag presence only, so a Rule 7 re-scan that
  limits itself to what the gate counts silently skips every standalone `//` comment.
  Sweep 9 documented `worldSession.canEdit`'s `gm_role` caveat and removed that `docs/TODO.md`
  entry in the same commit (`f24836e`).
- **Sweep 11 — scene-adjacent modules: COMPLETE (2026-08-01).** 157-item backlog → 0 across 5
  content tasks (scene-tools' `controller.svelte.ts` in 3 parts + `hit-test.ts` + `ToolRail.svelte`
  107; actors 17 + scene-browser 9; stage 8 + conditions 8 + factions 8), then a two-block ratchet
  across all six packages. Whole-repo `lint:docs` after Sweep 11: 154 warnings, 0 errors. Doc
  examples unchanged at 332 (no new `@example` fences added new compiled-graph surface this sweep).
  Findings that outlived the sweep:
  - **`shadowcat-codebase-scene-rendering`'s `snapToGrid` gotcha was stale.** It said the raw-old-
    value bug was "found but NOT fixed" in `GameSettingsPanel`/`FactionsPanel`/`ConditionsPanel`; all
    three now read the raw stored value correctly. The CODE was fixed earlier and elsewhere —
    `GameSettingsPanel` in M11d's game-settings review, `FactionsPanel`/`ConditionsPanel` on the
    Phase-1 bugs/TODO sweep (see the entry at the M11d and Phase-1 sweep sections above). This
    sweep is comment-only and changed none of it; what task 6 fixed was the stale PASSAGE, not the
    bug — see the skill-update note below.
  - **`ConditionsPanel`'s registry seed doesn't use a deterministic id** unlike its
    `seedFactionRegistryIfAbsent` sibling — harmless today (the doc_type is in the server's
    `SINGLETON_DOC_TYPES` singleton gate, so the outcome converges regardless), logged to
    `docs/TODO.md` as a consistency/testability item, not a bug.
  - **`ConditionsPanel`'s `isActive`/`toggle` disagree on which selected tokens count** toward the
    palette chip's active/mixed state vs. the mutation set — a client-side UX papercut (no document
    is ever mutated incorrectly; the server independently re-checks every `Update`), logged to
    `docs/TODO.md` alongside the seed-id item rather than `OPEN_BUGS.md`.
  - **Rule 14 promoted**: two of the sweep's best findings (`ROUTE_PREVIEW_DEBOUNCE_MS`,
    `DRAG_THROTTLE_MS`) were false comments on `const` declarations, which `require-jsdoc` never
    gates — evidence that every prior sweep's Rule 7 re-scan silently inherited the gate's own
    blind spot by re-checking only `/** */` blocks. A repo-wide orphaned-doc-block scan and a
    223-comment inline-`//` inventory across the six packages (task 6) found 0 orphans and verified
    every load-bearing claim true.
  - **Ratchet mutation-proven per block:** dropping a documented function's doc comment in
    `src/modules/scene-tools/src/controller.svelte.ts` fails the `.ts` block; dropping
    `toggleSnap`'s (`src/modules/scene-tools/src/ToolRail.svelte`) fails the `.svelte`
    block. All twelve globs (six packages × two blocks) verified individually at `error` severity.
  - **Carried forward, not fixed here:** the dead `sendMoves` shorthand still appears in two SERVER
    test comments, both inside
    `client_update_with_posint_pre_image_after_execute_move_is_accepted` — different crate,
    different gate, left alone deliberately.
  Plan: `docs/superpowers/plans/2026-08-01-docs-sweep11-scene-modules.md`.
- **Sweep 10 — `@shadowcat/module-panels`: COMPLETE (2026-08-01).** 217-item backlog → 0 across 3
  content tasks (dockview engine 73; layout tree+persist 71; controller+policy+fake+3 components 73),
  then a two-block ratchet. **First sweep into `src/modules/`.** Whole-repo `lint:docs` after Sweep
  10: 311 warnings, 0 errors. Doc examples 291 → 332.
  Findings that outlived the sweep:
  - **A latent docs-gate defect blocking every module package.** The example extractor's generated
    `*.svelte` ambient shim typed default exports `unknown`, not freely assignable — so the first
    `@example` anywhere to import a module package by name pulled that package's own `mount(Component)`
    call into the compiled graph and failed `docs:check-examples` at an untouched line. Sweeps 11–12
    would each have hit it independently.
  - **Six fabricated `dockview-core` citations, all pre-existing (M12a).** Every `.ts`-extension
    citation named a file absent from the vendored artifact (which ships only `.js`/`.d.ts`) at line
    numbers past the real files' lengths; the one `.js` citation was valid. Every claim's SUBSTANCE
    was correct — only the pointers were invented.
  - **`EngineAdapter.focus` has no production caller** — logged to `docs/TODO.md` with the latent
    `STAGE_ID`-guard divergence it hides.
  - **Cascade-constant parity is now enforced, across all THREE copies.** `tree.ts`'s
    `SHEET_CASCADE_BASE`/`STEP`, `controller.svelte.ts`'s `REHYDRATE_FLOAT_BASE`/`STEP`, and
    `fake.ts`'s `POPOUT_FALLBACK_BASE`/`STEP` are deliberately unshared and must stay numerically
    identical; every pre-existing test asserted only that ONE side's offsets differed from each
    other, so any of them could drift silently. Parity tests now drive the call sites to the same
    index and demand the identical rect, at n=0/1/3/5/7 — **3 and 5 are the load-bearing indices**,
    since 0/1/7 share residues under `% 6`, `% 3` and `% 2` and so cannot pin the modulus at all.
    Mutation-proven per leg (BASE, STEP, and modulus).
  - **Ratchet mutation-proven per block:** dropping `classifyDrop`'s doc comment fails the
    `.ts` block; dropping `PanelMenu`'s `onKeydown`'s fails the `.svelte`
    block. Whole-package vendored-citation audit: 26 citations, 26 resolve.
  Plan: `docs/superpowers/plans/2026-08-01-docs-sweep10-panels.md`.
- **Sweep 9 — client/shell + ui-kit + formula: COMPLETE (2026-07-31).** 276-item backlog → 0 across
  4 tasks (worldSession 72; shell remainder 50; ui-kit's 16 files 93; formula's 7 files 61). All
  three packages join the ratcheted `error` block. Whole-repo `lint:docs` after Sweep 9: 528
  warnings, 0 errors — the remainder is the module packages (Sweeps 10–11).
  **`.svelte` is now ratcheted too, in its own block.** A `.svelte` file needs `svelteParser` and a
  single flat-config block cannot carry two parsers, so a package reaching zero ratchets in TWO
  places, not one. Verified the block is a real gate rather than a parser that silently visits
  nothing: an undocumented function injected into a ratcheted component's `<script>` reports.
  **Mutation-proven on all FIVE newly-ratcheted targets**, not just the novel one — `shell` `.ts`
  (a class method), `ui-kit` `.ts`, `formula` `.ts`, `shell` `.svelte`, `ui-kit` `.svelte`: deleting
  a doc comment makes `pnpm lint:docs` exit 1 naming the file. Worth recording because two probes
  first came back GREEN and the gate was fine — they had removed a block from a `const`, which
  `require-jsdoc` does not gate. **A mutation proof that fails to bite may be a bad probe rather
  than a bad gate; check what you mutated before concluding.**
  `**/*.spec.ts` joined `**/*.test.ts` in both ignore lists — the same category (a test file, whose
  local helpers the test itself describes) was being exempted or not purely by which runner's naming
  convention the file used. The distinction the list actually draws — test file vs. helper MODULE —
  is unchanged: `core/src/e2e/server-process.ts` stays covered and documented.
  **The orphaned-doc-block scan was the sweep's highest-yield check, and it found defects in
  ALREADY-SHIPPED work.** A doc block placed above another doc block rather than a declaration binds
  to nothing, since TypeDoc, editor hover, and jsdoc lint all take the NEAREST preceding block —
  `lint:docs` cannot see this class by construction. Widening the scan past sweep 9's own packages
  found three survivors in the ratcheted `core`/`render` packages. `lint:docs` is blind to all of
  them, but for TWO DIFFERENT REASONS — which is exactly why the scan must not be narrowed by anchor
  kind (describing the PRE-FIX layout, since all three are now repaired): two had sat above
  `export function` declarations that `require-jsdoc` DOES gate and that already carried their own
  nearer doc, so the rule was satisfied; the third had sat above a `const` (`ConstTermSchema`),
  where the rule demands nothing in the first place. Either way the orphaned block bound to
  nothing. The real one: `chat-docs.ts`'s
  `RollOutcome` block — carrying the i64 PRECISION caveat and a TODO — documented nothing while
  `RollOutcomeSchema` itself had none. **Run this scan repo-wide, not sweep-scoped.**
  Every fix round this sweep was again triggered by a FALSE sentence, never a missing one, and the
  recurring shape was SCOPE WIDENING during relay: a narrow true finding restated one level broader
  becomes false. Four instances, including one in a `docs/TODO.md` entry written by this sweep
  ("no test covers a negative substitution" — the test "negative values emit parenthesized
  zero-minus form (no label)" covers exactly that).
  Plan: `docs/superpowers/plans/2026-08-01-docs-sweep9-shell-uikit-formula.md`.

## Gate enforcement — the local tiers, the push receipt, and the authoritative remote

- **Local gate enforcement: COMPLETE (2026-09-10, `local-gate-enforcement` branch).** Spec:
  `docs/superpowers/specs/2026-09-08-local-gate-enforcement-design.md`; plan:
  `docs/superpowers/plans/2026-09-08-local-gate-enforcement.md`. Origin: CI went red on a push that
  had never run the local gates, and discipline alone was ruled insufficient. The shape that landed:
  `scripts/gates.toml` classifies every `run:` step of every workflow under `.github/workflows/`
  as `setup`/`commit`/`push`/`ci-only`, keyed by (workflow, job, command) with a step's `env:`
  modelled, and `pnpm lint:gate-manifest` fails when manifest and workflow diverge (a step with
  runner-only environment cannot be tiered `commit`/`push` — it is extracted into a script both
  sides invoke, which is how `scripts/cargo-doc-strict.mjs` and `check-binary-size.mjs` came to
  exist). `scripts/run-gate-tier.mjs` runs a tier verbatim and, for `push`, writes a tree-keyed
  receipt (`{tree, sha, manifest, finishedAt}`) after sampling a clean tree before and after, a
  stable `HEAD`, and a tracked-file `{size, mtimeNs}` table that catches an edit reverted to
  identical bytes. Tracked git hooks under `core.hooksPath` run the commit tier on every commit
  — skipped only while a rebase, cherry-pick, revert or merge has genuine remaining work, measured
  from the sequencer's own todo/conflict state rather than a marker file's presence — and verify
  the receipt on every push; `.claude/hooks/guard-git.mjs`, registered for every tool, denies
  `--no-verify`, `-c core.hooksPath=…`, `GIT_CONFIG_*` overrides and any commit or push into an
  unarmed repository, tokenising by the POSIX quoting grammar and git's own option grammar (six
  review rounds, nine critical findings, every one a spelling the model had not anticipated —
  the reason the guard is documented as a pre-filter, not a guarantee). Every git child the
  tooling spawns runs through `scripts/lib/run-git.mjs`, which scrubs git's pointer environment
  (`GIT_DIR`, `GIT_INDEX_FILE`, …) so a hook cannot inherit a caller's index; a corpus test holds
  production code to zero direct git calls and test code to explicit environments. Owner rulings
  recorded during the work: the remote is the authoritative gate — branch protection on `main`
  requires all seven CI checks with `strict` and `enforce_admins` set and force-pushes and
  deletions refused, so a guard miss costs a slow CI failure rather than an escaped merge, and
  the local layers are fast feedback; `fs.rmSync`/`unlinkSync`/`rmdirSync` on a test's own temp
  directory fall under the permanent-deletion ban (nine sites fixed, `scripts/lib/no-fs-delete-calls.test.mjs`
  holds the tree to zero); `.claude/settings.json` is tracked, gated for personal data by
  `pnpm lint:settings-privacy`. Known, documented boundary: under PowerShell a backslash is not an
  escape, so a `-m "C:\path\"` argument can carry a `--no-verify` past the POSIX tokenizer — the
  remote is the backstop for that class.


## Comparative VTT survey — hardening harvest ✅
Branch `survey-hardening`, cut from `main`. A ten-area read-only survey of a mature VTT's
behaviour (never its code) against Shadowcat's subsystems produced two lists: invisible,
uncontested hardening, integrated here; and every GM/player-facing capability gap, logged
under `docs/TODO.md`'s two "Blocked on owner approval" sections for case-by-case rulings.
Every design below is clean-room and justified on its own merits in the code's comments.
Delivered:
- **Server HTTP surface**: `Config.behind_tls_proxy` + `Config::is_exposed()` — the ONE
  predicate `setup_token_policy`'s `"auto"` arm, `AppState::resolve_setup_token`'s warning and
  `session_layer`'s cookie `Secure` flag all read (a loopback bind behind a TLS-terminating proxy
  is exposed; HSTS alone reads the flag directly); a global response-header layer
  (`X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: same-origin`, HSTS only when
  `behind_tls_proxy`); `CompressionLayer` (gzip + brotli) behind
  `http::compression::AssetAndWsSafePredicate`, which refuses the Opus/WebM derivatives named by
  `audio::OPUS_CONTENT_TYPE`/`WEBM_CONTENT_TYPE` and any `101 Switching Protocols`;
  `Cache-Control` on the embedded SPA (`immutable` for the content-hashed `assets/` tree via
  `http::embed::is_hashed_asset_path`, `no-cache` for root files) and `no-cache` on every
  `http::assets::serve` branch so the existing ETag path is load-bearing; `serve`'s attachment
  branch reuses `attachment_disposition`.
- **Server lifecycle + realtime**: graceful shutdown (`ctrl_c` everywhere, SIGTERM under
  `cfg(unix)`, `WsState.shutdown` watch channel selected FIRST in `egress_loop`, a
  `ConnectionGuard` acquired in `ws_handler` BEFORE the upgrade so hyper's accounting and the
  drain count never disagree, and `WsState::wait_for_drain` awaited after `axum::serve` returns,
  proven by end-to-end WebSocket tests); a per-connection heartbeat (`PING_INTERVAL`/
  `PING_TIMEOUT`, liveness stamped on every inbound frame against a monotonic
  `std::time::Instant`, the ping arm ordered directly after shutdown so a busy room cannot starve
  it — pinned by a credit-gated-sink test that fails with the old arm order);
  `WS_MAX_MESSAGE_BYTES` derived from `MAX_SYSTEM_BYTES` and `MAX_INTENT_DOCS`, the latter
  enforced at intent ingress so the derivation is structural.
- **Server ops + accounts**: `Config.log_dir`/`Config::logs_path()` with daily-rotated,
  retention-bounded files (`tracing-appender`, the directory created by
  `main::build_rolling_appender` before the appender opens it) alongside stdout, stdout-only
  for an in-memory database unless `log_dir` is explicit; `db::database_file` as the one decider
  for which file `Config.db` names, so log, backup, asset and module directories and the
  backup/restore modes all accept a `sqlite:` URL and refuse an in-memory database clearly; a per-account world-creation
  budget (`WORLD_CREATE_PER_MIN_PER_ACCOUNT`, tunable through
  `Config.world_create_per_min_per_account` like the login and invite budgets); admin-gated
  `POST /api/users/{id}/password` sharing `validate_password_policy` with `create_user` and the
  ONE `SqliteRepository::purge_sessions_for` + `evict_user` path with `delete_user` (a self-reset
  evicts the admin too); `set_world_enabled_modules` reports every bad entry in one response.
- **Data layer**: `validate_hex_color` enforced on every colour-typed engine field and
  `validate_asset_ref` (UUID shape) on every asset-bearing one, including `LightEmission.color`,
  scene/level backgrounds, playlist and playing-track assets and `PortalTarget.vfx`;
  client-supplied document ids must be v4/v7 UUIDs (`validate_document_id_tree` at both Create
  paths, on the Update post-image, and per row in `import_world`); `MAX_DOCUMENT_NAME_BYTES` on
  the envelope `name`; `dice::spec::FnName` `Min`/`Max` accept two or more arguments;
  `vision::visibility_polygon` pre-filters walls against its own bound (pinned by a mutation
  test). Test fixtures mint ids through `test_ids::test_uuid`/`shadowcat_test_support::test_doc_id`
  (v4-shaped) and the permission tests live under `data/permission/tests/<subject>.rs`.
- **Client**: next-track audio preload (`AudioApi.preload`, `resolveNextTrackAsset` for
  `Sequential`/`LoopAll`); the `chat:composer-send` mutate hook + emit-only `AppContext.hooks`,
  with `Composer.svelte`'s in-flight guard over the hook await and a draft-aware optimistic clear; the
  `core:hook-fault` observability hook; a GPU texture budget (`PerformanceSettings.
  textureBudgetBytes` per preset, `TextureCacheManager` with loader-owned registration in
  `PixiBackend#loadAssetTexture`, in-flight protection, ref-counted LRU + TTL sweep,
  `DisplayBackend.setTextureBudget`); the shared `allocateSortKey`/`appendSortKey`
  sibling-ordering primitive adopted at every note/folder create site; floating panels
  re-clamped to the current viewport on every reconcile, measured against the host container
  rather than dockview's placeholder-sized root; `NotificationCenter`'s visible cap +
  FIFO queue; `MergeConflictModal`'s submitting guard; `I18n.compare` (locale collation),
  `I18n.plural` (per-supplying-locale rules) and a `fallbackLocale`, all exposed through
  `AppContext` beside `t` and consumed where names sort and counts render.
- **Docs**: `docs/TODO.md` gains the two owner-approval sections; `docs/design/ARCHITECTURE.md`
  §4 marks photometric lighting and advanced vision modes as built; `docs/PLAN.md` Phase 4
  points at the compendium ruling; the hosting guide documents `behind_tls_proxy` and `log_dir`.

## Built-in HTTPS — phase 2a ✅
Design and rationale: [`design/built-in-https.md`](design/built-in-https.md); operator guide:
`docs/site/guides/hosting.md`. ACME issuance is the unbuilt remainder (`PLAN.md`).

- **Server**: one port serves plain HTTP and TLS (`tls::listener::SniffListener`, first byte
  `0x16`, one 10 s deadline over sniff and handshake, global cap 1024 and a per-peer cap of 32
  keyed by `peer_key` (canonical IPv4, IPv6 masked to /64) with trusted-proxy peers exempt, the
  snapshot taken after the ClientHello arrives (`sniff_and_hello`, then `finish`: two stages, so a
  test lands a hot swap between them without a hook in the production path), an accept-error pause
  (`http::conn_serve::on_accept_error`), port released on drop); the serve loop is owned by
  `http::conn_serve::serve_router` (`axum::serve` installs no hyper timer): ALPN picks the HTTP
  version (plain connections are HTTP/1.1 only; no h2c), hyper's `http1`/`http2` builders are used
  directly (the auto builder's version read has no timer), a 30 s HTTP/1 header-read timeout also
  closes idle keep-alive connections, an `h2` preface is read under that bound, and HTTP/2
  keep-alive pings run at 30 s / 20 s, an HTTP/2 connection with no request in flight for 60 s is
  closed (`ConnLease` per request and per response body, moved by `ws_handler` into the session task
  so a live WebSocket counts), live connections are capped globally and per `peer_key` from hand-off
  until the connection task and every lease end (`http::peer_slots::PeerSlots`, shared with the
  accept-time caps; the trusted-proxy exemption travels as `ConnMeta::cap_exempt`); a source that
  ends drains like a shutdown (`serve_router`'s `on_drain` hook runs `WsState::trigger_shutdown`
  first, the drain has one deadline, `ConnLimits::drain_timeout`; connections past it have their IO
  failed, then any task still running is aborted and reported) and `http::serve` returns an error; every
  WebSocket send is bounded (`ws::bounded_sink::BoundedSink`); the connection caps are fitted to the
  process's open-file limit (`fd_budget`);
  `LazyConfigAcceptor` split into `hello_phase`/`finish_phase` over an immutable `Snapshot` held
  in `CertResolver` (`CertResolver::update` derives and installs under one write lock;
  `Snapshot::select` runs once per connection); certificate sources (operator PEM with 60 s
  reload, persisted ECDSA P-256 self-signed, in-memory fallback, `tls = "off"`) and the
  degradation ladder with the boot-error boundary in `Config::validate_tls` (called by the
  serving, `--tls-regenerate` and `test_server` entry points, not by `Config::load`); the
  self-signed SANs omit the machine hostname and its `.local` form unless
  `tls_advertise_hostname` is set (a persisted certificate that disagrees regenerates), and
  certificate fingerprints and operator-PEM SAN coverage are logged; explicit ring provider; `http::scheme::{classify, request_scheme,
  hsts_max_age, into_service}` and `ConnMeta` as the single scheme/serving shape; per-scheme
  session cookies (`sc_sid` / `__Host-sc_sid`) with the `__Host-` removal normaliser; opt-in HSTS
  gated on the client-facing scheme and the selected certificate; `/ws` routed for GET and
  CONNECT (RFC 8441) with `axum`'s `http2` feature enabled; retired `behind_tls_proxy` key
  fails boot with the full migration text, `trusted_proxies` is a `Vec<IpAddr>` parsed at
  extraction (a bad entry fails boot naming it), `public_url` must be an `https://` origin
  (`config::https_origin_of`), `behind_proxy` + empty `trusted_proxies` warns; `TlsStatus` in `GET /api/config`
  and the admin-only `GET /api/admin/tls` (fingerprints); `--tls-regenerate`; key file protected before any secret byte is written (Windows protected
  owner-only DACL / Unix 0600; only directories the code creates are restricted; a protection
  failure aborts the write); audio-monitor origin allow-list for `https://` pages;
  `SqliteRepository::connect` creates a missing database file (a first-run failure that
  pre-dated this work, now logged); `test_server` refuses a wildcard `--bind`.
- **Client**: `ServerConfigSchema` Zod mirror with a drift test; `@shadowcat/core` `https-access`
  decisions; the dismissible per-origin HTTPS notice on the entry view; `AppContext.tls`;
  `WsClient` `onConnectFailure` and the plain-HTTP hint after three failed first connects on a
  self-signed `https:` page (confirmed by a same-origin `/api/me` probe); microphone and
  OS-monitor messages; the `tls` read retries with backoff.
- **Dependencies**: rustls (ring only), tokio-rustls, rcgen, x509-parser, netdev, ring,
  tower-cookies, gethostname, time; all MIT / Apache-2.0 / ISC / Zlib family, `webpki-roots`
  (CDLA-Permissive-2.0) reachable only through a dev dependency. Release binary +901,632 bytes
  (+3.8 %, 23,452,672 to 24,354,304) against the 60 MiB budget.
  `hyper`, `hyper-util` and `tower` (`util`) became direct dependencies (already in the graph).
  `pnpm lint:crypto-backend` fails if a second TLS backend enters `Cargo.lock` (its
  `FORBIDDEN_CRATES` is the one list).
- **Verification**: 4,370 Rust tests and doctests (`cargo test --all`, 0 failed); `tls_policy`, `tls_listener`, `tls_http`,
  `tls_cli`, `first_run` integration suites; Playwright projects for Chromium, Firefox and WebKit
  against the machine's real non-loopback address (secure context and cookie attributes,
  mixed-scheme sessions and logout, the untrusted-certificate baseline, `wss` and HTTP/2, plain
  HTTP on the TLS port, loopback `ws://` from an https page) and six HTTPS-upgrade projects, run
  by the `ui-e2e-https` CI job on an ubuntu, windows and macos matrix (`ui-e2e` runs the loopback
  project); outcomes that differ by engine and OS are asserted per (project, platform) and only
  the Windows cells are measured; on CI a cell with no measurement (and a CGNAT or public address)
  fails with the observed value, so the first CI run on Linux and macOS produces those
  measurements, which are then recorded in the tables.
  Mutation witnesses, each verified landed, red, and restored byte-identical: unified cookie
  names, inverted sniffer dispatch, HSTS gate ignoring the selected certificate, the scheme decider
  trusting an untrusted `X-Forwarded-Proto`, `.connect` route removed, `finish_phase` re-selecting,
  test harness reverted to `SocketAddr` (the first attempt at that witness was green on the
  TLS-off branch and exposed a test gap that is now closed), and for the listener and serving
  hardening: a lost `update`, the header-read timeout removed, an identity `peer_key`, the snapshot
  taken before the hello, a non-canonical trusted-proxy match, the key-file protection ignored, a
  stale `<key>.tmp`, hostname-always SANs, origins hidden, a dropped `persist_error`.
- **Measured browser facts** (recorded in the hosting guide's table): all three engines negotiate
  `h2` and complete the `wss` welcome; WebKit refuses loopback `ws://` from an https page; Firefox
  HTTPS-Only exempts private addresses, Chromium's HTTPS-First Mode does not: its upgraded
  navigation is blocked (`ERR_BLOCKED_BY_CLIENT`) and the page it then shows is empty to
  automation (the certificate interstitial of a direct `https://` navigation is clicked through); real iOS Safari and Android Chrome remain unverified (`TODO.md`).

## Options batch and built-in HTTPS round-6 leftovers ✅
One parallel campaign on branch `options-batch`, built in separate worktrees and merged in waves.
It closed the built-in HTTPS phase 2a leftovers and built every item of the comparative-survey
options batch that the owner approved ("everything, options too"), plus the designs the owner
walked through first. Design records: [`design/module-placed-effects.md`](design/module-placed-effects.md)
and [`design/upnp.md`](design/upnp.md); the user and author pages are under `docs/site/`. CI runs
once, at the end of the campaign; the items that only CI or a device can confirm are listed in
`TODO.md` ("Needs the final CI pass or a physical device"). Delivered:

- **HTTPS round-6 leftovers**: the client session lifecycle and a typed join refusal (the server
  drains the client's inbound frames before it drops a refused socket, so the typed frame is not
  lost to a reset); the gate corpus (`repoFiles` is the one repository file list, `lint:walk-sites`
  inventories every remaining directory walk, a git failure exits 2 in every corpus gate); e2e
  hygiene (the click-bypass guard, the per-OS outcome tables, a WebKit-on-Linux long-audio
  allowance); long-audio media (canonical audio and video slices by media type for ranged
  requests, a full `200` without `Range`, the upgrade swap taking the write barrier); the audio
  engine's resume and gesture handling; the h2 send buffer at 160 KiB with a median buffer-ratio
  criterion and a blocking `CUT_OVERSHOOT_MAX`; the egress tests' lump premise
  (`LUMP_GAP_BOUND`, `last_progress_at`); and `SHADOWCAT_E2E_PORT_BASE`, which moves every
  browser-test port so two worktrees run e2e side by side.
- **Trash and backups**: every production delete goes through `Trash` (`trash.rs`; retention
  `Days`/`Never`/`Disabled`, default 30 days; a Rust arm of the no-delete gate), an admin trash
  manager (`GET /api/admin/trash`, empty, delete one), TLS key temp files truncated before they
  are trashed; in-app backups (`BackupKind` manual, pre-restore, scheduled; list, delete, prune,
  retention by `backup_keep_last` and `backup_keep_days`; restore stages a marker, stops the
  server, and applies at the next start with a mandatory pre-restore backup; a failed restore
  writes `restore-failed.json`, shown as a banner the admin can dismiss) and the `BackupManager`
  settings section. Backup scheduling stays in Phase 4.
- **Built-in port forwarding**: `portmap` (NAT-PMP, PCP, UPnP IGD with a bounded SOAP scanner and
  a trusted-endpoint check), the admin `GET`/`PUT /api/admin/portmap`, the `port_forward` config
  key that locks the setting, default off, and the admin settings section.
- **Hosting**: `Config.route_prefix` for subpath reverse proxies (the page base, `apiPath`,
  `wsUrl`, the relative import map, whole-segment prefix stripping) with `lint:route-prefix` and a
  `route-prefix` Playwright project; `onboarding_enabled` served through `GET /api/config`.
- **Vision, lighting and scenes**: facing-limited vision (`FacingVision{arc, near}`, a per-scene
  switch, a `free`/`own_turn` rotation rule enforced by `scene::rotation_gate`, GM-only lock);
  cone lights with a darkness-activation window and follow-token rotation; volumetric
  sense-blocking regions (`RegionEngine.occludes`; fog depth stays deferred); proximity sense
  tiers on walls (`WallEngine.proximity`); token-attached regions (`RegionEngine.anchor`, dormant
  when the carrier is gone, a dormant-region list in the region tool); multi-destination portals
  (`PortalChoice`, `ChoosePortal`, `PortalOffer`); scene padding (`SceneEngine.padding`); a GM
  template-to-region conversion; structured vision treatments (`RenderHint`,
  `VISION_TREATMENT_CONTRACT`); edge snapping and camera pan-to; one dash mechanism
  (`ShapeNodeSpec.stroke.dash`); the client frame depth and size caps (`parse_client_msg`).
- **Tokens, actors and combat**: token bars and nameplates (`bars` derived channel, four bars,
  display modes), quick edit and token delete (the effective owner holds `core:delete`), a
  per-token disposition and `identity_hidden`, overlay conditions (dead and unconscious seed
  `overlay: true`), art transform with anchor, scale, tint and facing, auto-rotate with a lock, a
  sense-revealed marker, random-variant art pools, combatant groups, `defeated`, effect origin
  with a configurable expiry note and an effects list on the actor sheet and the combat tracker.
  A session pause freezes token moves and combat controls, not doors, scene edits, chat, dice,
  pings or sheets; audio pauses only when the GM asks.
- **Modules**: module-declared placeable effect areas with expiry and caster range, authorised
  server-side under `WriteOrigin::ModulePlacement`; module-scoped settings (the twelfth config
  singleton), manifest `conflicts` with a pre-save satisfiability check, load and activation
  status in the module manager, `ServerMsg::ModulesChanged`, a keybindings framework and
  `registerSetting`, and guided tours (`shadowcat.tour`, the `onboarding` module, the Welcome
  screen).
- **Chat, dice, tables and notes**: the module `system` payload and card extensions, audience
  commands (`/gmroll`, `/publicroll`, `/gm`, `/players`, `/reply`, `/ooc`, `/ic`), blind and
  self rolls with the two GM settings, a GM audience revision, roll flavour and live-resolved
  document-link labels, `[[secret:...]]` per-recipient segments, chat history recall, chat
  bubbles over tokens, `mn`/`mx` clamps, even/odd success, `best(a, b)`, a bare dice count, natural
  min/max highlighting; table folders, typed note pages, heading TOC and anchors, per-user note
  sharing and "present to players".
- **Accounts, presence and audio**: self-service password change (throttled per account),
  profile colour, pronouns and avatar, live presence, a member seated mid-session (a GM seat or an
  accepted invite) announced to that world's live connections through `ServerMsg::MemberProfile`
  (now carrying `username`) so the roster shows them without a reconnect, simultaneous and soundboard playlist modes,
  muffled occluded audio, a perceptual volume curve, favourites and a list mode in the asset
  browser.
- **Client shell**: an Escape coordinator and confirm and prompt dialogs, one pointer-event drag
  controller (touch long-press, axes, sort-key reorder), a touch-first context menu, progress
  notifications, and the `DocFolderTree` shared by assets and tables.
- **Gates**: `lint:route-prefix`, `lint:walk-sites` and `check:svelte-runtime` are in the
  `.claude/CLAUDE.md` gate table beside the earlier gates.
- **Live player list**: `Welcome.online_users` seeds the online set from `Room::presence_online`, and `ServerMsg::MemberProfile` (colour, pronouns, whether an avatar exists) is broadcast to every live room of each world the member is seated in when the profile or avatar changes, so a late joiner sees correct dots and a profile edit shows without a reconnect.
- **Scene-creation tour**: the `scene-browser` module contributes `scene-browser.intro` (GM audience, replay only, four steps; the actions step is skipped while no scene exists) and the `data-tour` anchors it points at.
- **Vision fixture module**: `vision-kind-fixture` under `src/client/shell/e2e-support/fixture-modules/` registers a custom treatment on `VISION_TREATMENT_CONTRACT`; the Playwright loopback server discovers it through `SHADOWCAT_MODULES_DIR`, and it stays out of `dist/` and the release binary.
- **Portal jumps and the trash**: a committed teleport removes the token's `ActiveStream` entry from `Room::moving`, so a portal jump ends the token's move stream (`Room::execute_move` registers the stream before it fires region triggers); the trash "empty all" confirmation shows the entry count and uses `settings.trash.emptyConfirmMore` ("or more") while another page remains; streamed proximity-wall vision has a test; an effect's origin shows an embedded item's name.
- **Public-peer certificate**: a peer outside the loopback, private, link-local and unique-local ranges (`PeerScope::Public`) receives a second self-signed certificate (`selfsigned-public-cert.pem`) that lists no interface address, only `localhost`, loopback, `tls_hostnames` and the router's external address when `PortMapRuntime::public_address` knows it; `--tls-regenerate` replaces both certificates. The peer-address audit found no other leak: player addresses stay server-side (throttle keys, peer slots, debug logs) and appear in no wire frame, document or backup.
- **Game settings and onboarding e2e**: the game settings panel shows a vision treatment a module registers while the panel is open (it reads `ContributionRegistry` through a `createSubscriber` bridge); the `onboarding` Playwright project runs `onboarding.spec.ts` against a server with no seeded admin and onboarding on, and a note-present spec covers `present_note`.
- **Browser-test follow-ups**: a server on an in-memory database kept its data for only 30 minutes,
  because sqlx reaps a pool connection after its idle and lifetime limits and an in-memory database
  dies with its last connection; `connect_pool_with_options` now sets both limits to `None`, and
  the read-only pool, which shares that database through the shared-cache name, relies on the
  writer staying open. Modal dialogs stack above floating windows: dockview stacks its n-th
  floating group at 999 + 2n, so `--z-popover` is 50000, above that range and below the drag ghost
  at 99999. The topbar presence roster shows a member's pronouns after the name. New browser specs:
  `drag-reorder`, `portal-choice` (three accounts), `module-placement` (with the `placement-fixture`
  module), `template-region`, `note-permissions`, `note-media`, `live-modules` (with the
  `live-module-fixture` module), `profile-live`, a scene tools tour offer pin in `onboarding`, and
  `backups-restore`, a real backup-and-restore round trip on a server the spec starts itself
  (`e2e-support/server-process.ts`), whose data folder sits under Playwright's per-test output
  directory so it is cleared every run.

## Final review fix pass ✅

- **Scope**: one review of the whole campaign branch, then fix lanes (each merged into `options-batch-next`, each commit through `pnpm gate:commit`), then re-check rounds on the lanes' diffs until each finding was fixed and re-read.
- **Server operations**: a pre-restore backup skips the retention prune (a restore cannot trash its own target); the trash-nesting check resolves `..` and folds case on Windows and macOS only (`nesting_form`); undo renames are logged; the trash staging sweep ages directories by modification time; `StreamedFilePermits::acquire(user)` gives each user a quarter of the permit pool, with a pinned refusal when other users hold the whole pool; `test_server` runs with trash `Disabled`.
- **TLS and port forwarding**: `PeerScope::of(ip, shared_address)` makes a loopback or trusted-proxy peer Public, so tunnel players never read the host's interface addresses; the host machine's own browser gets a third, localhost-only certificate (`selfsigned-host-cert.pem`); the port-mapping slot clears only after the router delete returns; `PortMapRuntime::external_source` feeds `TlsRuntime::set_external_source`; `is_public_address` canonicalises mapped addresses.
- **Scene, combat and movement**: an expiry note no longer names a hidden host, a linked actor or an unreadable source; `Room::execute_move` enforces `DiagonalRule::Orthogonal` for non-GM walks on a square grid and computes the committed bearing once for the stream and the commit; crossing a sound-blocking region outline sets gain 0; `region_field_if` skips non-ambient regions before rasterizing.
- **Documents, permissions and token art**: `permission::retracts_hidden` is the one decision for an Update that changes what a recipient may hold, so an `identity_hidden` flip retracts or re-sends identity pointers to connected players; `TokenVisual::RandomVariant` resolves at token Create and Update, `TokenVisual::Image.drawn` marks server-drawn art, and a pool save redraws only absent or drawn overrides.
- **Chat and dice**: an image inside a secret queues no fetch; rolls nested in secrets are covered by edit and recalculation; `MAX_NESTING_DEPTH` is 32 and `MAX_EXPR_JSON_DEPTH` is 88, so every accepted roll reads back under serde_json's 128-level limit; `SegmentList` blocks fragment navigation.
- **Realtime and audio**: `audio::transport::on_session_pause` compares the held state before and after a write, so toggling "pause audio" mid-pause acts at once; `OpenPortal` and `ChoosePortal` spend the shared message bucket; a module placement needs scene READ for a non-GM.
- **Client**: `trapFocus` restores the opener's focus on release and `rememberFocus` serves non-trapping overlays; `EscapeCoordinator` ignores IME-composing Escape; `isDrawableConeAngle` is the one cone-angle guard; door, portal and place-effect requests reject `NotConnectedError` offline; folder-tree controls are 44px.
- **Scene tools, stage and shell**: `server-bounds.json` is the fixture the client bounds and the server both test against; `ToolController.release` ends tool state when the rail unmounts; the compact tool strip keeps each button at its natural width and scrolls; the topbar fits a 360 px phone; the tour offer reads Take Tour, Not Now and Disable Tutorials; a note PDF opens as a link; the asset query accepts a capped `ids` filter, so favourites mode fetches only the favourites; the ducking settings follow a replaced controller prop.
- **Tooling**: `pnpm lint:allowances` scans `svelte-ignore` (never approvable) and every annotation in the tree was removed by fixing the code (`untrack()` seeds); the plain-HTTP LAN end-to-end server binds the LAN address and its project skips when the host has none.
- **Tracking and rules**: the `svelte-ignore` gate-gap entry moved from `OPEN_BUGS.md` to `CLOSED_BUGS.md`; `.claude/CLAUDE.md` states what `lint:file-size` scans, lists `svelte-ignore` as never approvable, and states the audio-fixture byte-equality condition and tool needs; the client bounds fixture is named on the scene-tools module page; the third certificate is named where prose said "both".

## UX audit decisions ✅

- **Scope**: every decision the owner made on the UX audit (items 1 to 46 and their follow-ups), built in lanes on the `ux-audit` branch, each task reviewed by a spec and a code reviewer, the three security tasks reviewed alone by the opus pair, then one whole-branch review and a final fix wave. The held items are in `TODO.md`.
- **Shared ui-kit pieces**: row context menu with icons and a "…" button (`RowMenuButton`), `Popover`, `OverflowBar`, an app-styled `Select` for 12 options or fewer (native beyond), `EmptyState`, `LiveRegion`, `copyText` (one allowed seam in `lint:secure-context`), `SettingsRow` with a reset arrow, `disabledReason`, `longPressLabel`, `createArrowGroup`, `SettingsLayout`, `SettingsNav`, `StoredPreference`, and one 44px touch hit-area rule in `global.scss`.
- **Theme and type**: `border-field` token (about 3:1 against the field fill), lighter slate-dark `accent-hover`, shared bold, mono and fine-spacing values, and the bundled Lato and Open Sans fonts.
- **Panels**: group header actions for the panel menu and close, tabs collapsing to icons with headings only then, `PanelMeta.title`, `PanelMeta.group`, per-device sheet default sizes with a remembered size, a drawer grip and collapse, named layouts, docked `group` and `startClosed`, and a pnpm patch that keeps dockview from writing `aria-level` on floating windows (upstream report filed).
- **Settings**: grouped launcher (Play, Content, Settings), User Settings, World Settings and Modules panels, category layout with two searches, reset arrows, module world settings, `I18n.addMessages` refusing unparseable language codes, and the approved short labels.
- **Tools and tokens**: tool options and selection inspector as dockable panels with the `shadowcat.inspector-section` contract, everyone starts on Select, `SceneInteraction.requestTool` and `GM_ONLY_TOOLS`, Levels as a rail tool, tool names on touch, the actors list with a context menu, per-world owner token controls enforced by the server, the mine ring, a default token image, implied selection, a thicker ping.
- **Stage**: fit to the visible map with edge arrows, a reveal wait with a spinner and a timeout, a paused banner and tint, a distinct wall colour with a per-map walls-visible setting (the server stops sending wall geometry a player does not need), map offset, map scale and grid opacity, and a keyboard grid edit mode with detect.
- **Top bar, chat, combat, assets**: icon top bar with collapse and a flyout, one pause toggle, pause audio in World Settings, tour offer before the invite card, one-line composer with a real roll picker, emoji picker and emotes over tokens, message context menu, table draw card, combat tracker header rows, bottom bar and compact rows with GM-only round steps, one-row asset browser with a layout setting, short asset action words, empty blocks, invite copy, live regions.
- **Accounts**: admin passwords are at least 12 characters everywhere, the first-run form confirms the password with per-field messages, and a configured admin password under 12 stops the server at startup.
- **Final wave**: stage vision reset per scene, wall pick scoped to the viewed level, one `WALL_COLOR`, onboarding state cleanup, the tour offer moved under the top bar at narrow widths, shared dropdown test helpers, and the combat history `dropped` counter test.

## UX audit ✅

- **Scope**: a UX audit of the GM and player paths on five profiles (desktop 1920 and 1366, iPad portrait and landscape, Android tablet), 210 findings and 10 functional bugs, written to `docs/ux-audit/ux-audit.md`. Walk scripts under `src/client/shell/ux-walk` capture every flow with video and per-step screenshots; the tablet profiles are emulated.
- **Outcome**: the owner approved the proposals (2026-11-26), decided the 46 held items in a walk (2026-11-28) and answered the last eight questions (2026-12-05). Final status of the 210 findings: 197 fixed, 6 approved and logged in `TODO.md`, and 7 skipped (declined, not a defect, or ruled out by the owner); no finding is open. Each fixed finding's Resolution line cites its commits and says whether the after walk confirmed it. Of the 10 bugs, 9 are fixed and 1 (player-play-BUG-05) is not a product defect.
- **Built in the last wave**: entry and worlds screen (pending states, headings, invite first with no worlds, a loading card, a row menu for world Delete); notices that carry an action button (Undo after Activate, View after creating a scene) and close after 15 s only when keyed; one first-run card at a time with anchor-based card placement and a second placement for the phone layout; an on-screen keyboard inset and the viewport `interactive-widget` setting; the 14 px label token and a placeholder colour; the notes, asset-browser, launcher, presence, actors list and prompt-dialog fixes; a floating window lays out before its first paint; Locate flashes the token highlight; the no-route notice names its likely causes.
- **Final walk** (2026-12-05, run label `final`): re-checked the 81 fixed findings the Resolution lines had marked as not re-walked, by step pictures on the five profiles and by live in-page measurements (contrast, timing, layout shift, keyboard fit, Escape). Result: 59 confirmed, 11 fixed after the walk, 10 partly confirmed (each Resolution line says what is not) and 1 not walk-verified (player-play-08). The walk found 21 new problems, logged as proposed findings in `docs/ux-audit/ux-audit.md` ("Final walk: new findings"); two are open defects in `OPEN_BUGS.md`. Fixes after the walk: the ui-e2e failures from CI (the paused note in the compact strip, the stage vertex-snap drag, the combat settings scene tier), the chat composer at 320 px or narrower, `presentNote` settling on the server's broadcast, the created-scene notice index, the primary-button small-text colour, the first-paint layout shift (the boot paragraph margin and the entry brand offset; 0.017-0.033 to under 0.0001), the settings section scrolling into view, and the asset preview pane in a narrow panel. The ipad-portrait select-foe bug did not reproduce and moved to `CLOSED_BUGS.md`.
- **Left for the owner**: the six approved findings in `TODO.md`, the 21 proposed final-walk findings, and real-device checks of the stage reveal and the keyboard.

## UX final-walk fixes ✅

- **Scope**: the 21 findings of the final UX walk (19 built, 2 skipped by the owner) plus the UI-state size bug, built on the `ux-audit` branch as tests first, then the work, then a full test run (commit range `3a047b2a..HEAD`). Delivery record: `memory/owner-delegated-design-authority-2026-12-06.md`.
- **Built**: notices, the tour offer and the hint stand in the stage's bottom-right corner (no level means info, failures are errors, the own-turn notice closes with the turn); each tour names its panel and Replay opens it first; the keyboard helper reveals the submit button; every scroll area fades the edge with more content through one ui-kit action, with `pnpm lint:scroll-fade`; the Settings panels pin their searches over separate scroll areas and gain Export, Import, Reset all and Reset this section (user and world); short screens give the main group two thirds and a layout equal to the default is stored as nothing; assets carry one modified date with a direction toggle on every sort, a pinned toolbar and a capped preview; note rows use a "..." menu; the password eye sits inside the box.
- **Decisions that changed what was built**: the list view's in-row favourite star stays (only grid tiles moved); the asset date column edits the baseline migration `0001_init.sql` in place, so existing local databases must be recreated and existing assets do not take their upload date by migration; scrolling textareas fade, while a `<select>` list and dockview's own scrollers cannot; a note row's "..." menu holds only Move to and Delete; the Dice Reset covers per-channel overrides and the roll mode, the Scene Reset only the scene shown; the invite card stays centred on the stage below Open Scenes, shifted 6em left on PC and tablet; phone tour cards clear their targets; a stored layout equal to the default is dropped on the next save.
- **Walk** (label `final2`): the combat tracker's Add selected tokens failed first and was fixed (header wraps in a narrow dock, one-row body minimum, the short-screen share applies on late panel registration); the other four re-measurements passed. Run notes: `docs/ux-audit/findings/verification-final2.md`. The whole walk was re-run on a fresh release build of HEAD (81 passed, 14 skipped) and the full browser suite passed 251 tests on it.

## Second UX audit (design-audit, design-qe, taste) ✅

- **Scope**: a live re-audit with the three design skills, confirmation of each finding, fixes for the clear ones and owner rulings for the trade-offs; branch `ux-audit-2` (commit range `2e2b79ec..HEAD`). Owner rulings: `campaign/ux-audit-2/owner-answers-2026-12-09.md` in the project's Claude Code data folder; state: `memory/ux-audit-2-campaign-state.md`.
- **Built**: accessible names for the dropdown and tool rail, a named tool-rail landmark and a Skip to tools link; a launcher menu sized to its widest row; checkbox and radio boxes kept square; dock tab focus rings, 44 px touch tab strips and sashes that stay off the tab strips; chat as a named log; Pixi's accessibility button removed; sentence-case strings; one global range-slider theme; Options starts closed for players; hidden-panel chips past the status bar's width go behind a "+N" menu; the combat tracker picks its full header, a "More actions" menu header (when the full header would leave under two real rows) or a whole-column scroll (when even the short header, one 44 px row and the bar do not fit), with "Round n", a "n / m" switcher hidden for one encounter, a two-line turn name, a grouped menu with dividers (`ContextMenuItem.separatorBefore`) and a wrapping bottom bar; the default right dock gives Chat and Combat two thirds of its height.
- **Decisions that changed what was built**: a combat list row is 84 px on desktop and 148 px in the touch layout, so the two-row rule reads real row heights; the default tablet tracker keeps its header and bar pinned (owner's pick) and only a panel too short for the short header, one 44 px row and the bar scrolls as one column; the full header's buttons follow the menu's order within each side.
- **Left open**: the combat tracker's narrow-width and current-turn limits in `OPEN_BUGS.md`; a long-named combatant on turn can leave one full row on the default desktop dock.

## Audit of unused and switched-off features ✅

- **Scope**: an audit of features that exist in the code but are not turned on or used, every error it found rectified, built in lanes on the `audit-fixes` branch (commit range `main..audit-fixes`). Each task was reviewed by a spec and a code reviewer, and the larger ones by the opus pair; one whole-branch review closed the work. The owner's decisions and the open findings are in the campaign folder of the project's Claude Code data directory.
- **Protocol and realtime**: an author matches its own events to its own changes by id; protocol fields nobody read were removed; the one-shot paged search was removed and the client's clock correction fixed; offline edits go first after a reconnect and a change saved while a world loads is no longer missed; a session pause also blocks the plain HTTP document routes; every server operation finishes when the browser goes away; a role change, a removal or a password reset ends the member's live connection and tells the player why (`evicted` carries `role_changed` or `removed`).
- **Server clean-up**: unused server functions removed, test-only server code taken out of the product or listed for the commands work, monitor failures logged and the certificate warning repeated, and the timing tests (`timed_`) run apart, last, once the machine is idle.
- **Dice**: a roll says when part of its notation was ignored, `ceil` and `round` round (halves away from zero), a success roll names the arithmetic it ignored, and the 3D dice show the rolled face lit with a readable number on every material, at half the earlier height, with a result banner (total, verdict and target for every reader) and a choice of dice look.
- **Notes, tables, templates, combat, worlds**: image, PDF and video notes, a private table draw, a linked copy from a template, move, rename and delete of combat groups, world export and import, and the missing chat and movement switches.
- **Audio**: a Default and a Now volume for a playing sound, a player's own volume and mute per sound and per channel, a recently played menu with replay, even loudness measured once per upload, account-wide channel volumes with a starting volume per channel; playlists move on by themselves on the server (sequential, shuffle and soundboard, with Next and Previous and a Play all button on a soundboard) and stop when the world is empty; a scene sets a list of background sounds and playlists that follows the active scene; a listener who gets a sound late hears it whole within the effect wait; fades overlap tracks, and every audio format converts.
- **Interface**: the map shows on a narrow screen when no panel is open, the audio panel is opaque at 390 px, playlist rows show file names and a labelled Loop box, shortcut conflicts show, router messages are translated, and players are told when the GM resets explored fog.
- **Left open**: the known gaps are in `OPEN_BUGS.md` (a burst of offline edits overtaken by the live stream, scene background edge cases, dice overlay timing, the banner's small label and ribbon colour, the 390 px tab strip) and the remaining eviction gaps and the test-only code are in `TODO.md`.

## Command list, agent door, undo and backups ✅

- Scope: every operation a user or a GM can carry out in a world is also open to programs; people
  and programs can take changes back.
- Command list: each operation is declared once, with its input, result, description and dry run,
  and the browser, agents and scripts reach it through the same function. The tool reference of the
  docs site is built from the list.
- Agent door: a Model Context Protocol address per world, keys a GM makes and revokes in Settings,
  dry runs, cut long answers read in parts, sessions that members can see, `events_wait`, a key on
  the live stream, and a Python example.
- Tab tools: an open tab offers tools for panels, the scene view, sheets, own settings, sound,
  tours, the backup browser and undo; modules can declare their own.
- Undo and redo: the last 100 changes of a tab, in the top bar, on the keyboard and in a History
  panel, with warnings where something else changed since.
- Backups: single backups and checkpoints of documents, settings backups and server backups, kept
  as files, browsed in a Backups panel and restored into the running world. They replace the full
  copy of the server.
- Deletion: every document has Delete in its menu, undoable except for asset folders. Deleting an actor deletes its linked
  tokens, a deleted creature leaves its encounter with the turn passing on, and a deleted scene
  takes its encounters.
- Combat: a GM or a program can set whose turn it is and the turn order.
- Clean-up: the dock's test readers are no longer in the shipped client.

## One change per action, combat turns, Escape and element pictures ✅

- Deleted files follow the trash settings; undo brings back what the trash still holds.
- One action is one change: a drag of several tokens, a push of a template to its copies, a condition
  switched on several tokens, a new combat group with its members, and a settings import. A player's
  request holds 16 documents and a GM's 500; a larger condition switch is several changes.
- Agents take back and repeat the changes made with their own key.
- Combat: "Set turn" in a combatant's menu, "Next round" gives a turn only to those still owed one,
  and the turn hooks carry both initiatives.
- "Effect timing" decides what happens to effects elsewhere that count a removed creature's turns:
  they go with it, or count down at its initiative.
- Escape saves a field and leaves it; pressed again it closes the sheet, dialog or window. It never
  sends a chat message, a password or a create form, and docked panels other than sheets stay open.
- Docking or closing a panel on one side takes width from and gives it to the map, through a patch to
  the docking library.
- `element_picture` gives an agent a picture of one panel or element, without personal information.
