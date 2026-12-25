// Resolves a token to its EffectiveActor: the single read-through every token-decoration
// consumer (render visual, faction border, conditions, displayName) uses.
// Linked tokens read the shared actor + apply the override whitelist; instanced tokens read
// their embedded copy. Returns null for a raw (actorless) or dangling-link token.
// Re-rooted onto the three-band document shape: `name` (the actor's real identity) lives on
// the envelope; `ActorEngine`/`TokenEngine` carry every other engine-owned field.
import type { WireDocument, WireScope } from "./wire";
import type { ReadableDocuments } from "./store";
import type { ActorEngine, TokenEngine, TokenVisual, TokenOverrides, Condition, ConditionRegistryEngine, FactionRegistryEngine, VisionAssignment, RenderVisual, VisualTransform, FaceVisual, LightEmission, AuraEmission, SoundEmission, VfxEmission, FactionStance, Faction, FacingVision } from "./scene-docs";
import type { FootprintLookup } from "./footprints";

/** The projected, display-ready shape every token-decoration consumer reads: a per-token
 * `TokenOverrides` whitelist folded onto its actor's `ActorEngine` base (see `project`). */
export interface EffectiveActor {
  /** The actor's real, privacy-gateable name (envelope field); `null` when unset or redacted by
   * the server for this recipient (the `OwnerOrGm` tier — see `setNameHidden`). */
  name: string | null;
  /** The actor's non-secret fallback name, always visible regardless of `name`'s redaction. */
  displayName: string;
  /** The effective render visual; `null` when neither the token override nor the actor base sets
   * one (resolve further via `resolveTokenVisual`, which also handles the `"faces"` union). */
  visual: TokenVisual | null;
  /** Authored footprint size in grid units — cells on a square grid, hexes on a hex grid. The
   * server resolves it into the drawn extent `resolveTokenBox` reads off the wire; nothing on the
   * client converts it. */
  size: {
    /** Width, grid units. */
    w: number;
    /** Height, grid units. */
    h: number;
  };
  /** The footprint shape used for rendering and hit-testing (a circle token picks by ellipse
   * containment, any other shape by its bounding box). Purely a client-side shape: the server's
   * own collision disc reads the same authored value independently. */
  shape: "square" | "circle";
  /** The assigned faction's id, or `null` for no faction. Resolve the `Faction` record itself via
   * the world's `FactionRegistryEngine`. */
  faction: string | null;
  /** The token's effective stance toward the party: the per-token `overrides.disposition`, else
   * the assigned faction record's `stance`, else `"neutral"` (no faction, or a dangling faction
   * link). Read from the same faction-registry lookup as `movement`, never a second registry
   * read. For an identity-hidden token a non-owner never receives the override or the faction
   * link, so this resolves `"neutral"` — indistinguishable from an unfactioned token. */
  disposition: FactionStance;
  /** Raw effective condition ids (not display entries); resolve badges via `resolveConditions`. */
  conditions: string[];
  /** Effective vision modes for this actor/token. Per-token override replaces actor base entirely;
   * defaults to [] when neither specifies vision. */
  visionModes: VisionAssignment[];
  /** The effective carried light emission (the payload the server's illumination field reads at
   * the token's live position). Per-token override replaces the actor's `light` wholesale;
   * `enabled: false` on the override suppresses. `null` when neither the actor nor the token
   * override carries an emission (a raw or dangling-link token resolves no `EffectiveActor` at
   * all, so its absence here means "no carried light", matching the server's
   * `SceneEcs::token_light_emission` precedence). */
  light: LightEmission | null;
  /** The effective movement-type tags, deduplicated. Mirrors the server's
   * `SceneEcs::token_movement_tags`: a per-token `overrides.movement` replaces the whole set
   * (wholesale, same shape as `vision`); otherwise the actor's own `movement` unions with the
   * linked faction record's `Faction.movement` (a dangling faction link contributes nothing).
   * The engine reserves `"flying"`/`"incorporeal"` (ignore difficult-terrain COST only — walls,
   * impassable, arrest and the visibility mask all still gate); every other tag is inert system
   * vocabulary. Advisory only — the authoritative pricing runs server-side. */
  movement: string[];
  /** Effective aura emission, or `null` for none. Per-token override replaces the actor base
   * wholesale (never merged), exactly like `visionModes`. */
  aura: AuraEmission | null;
  /** Effective sound emission, or `null` for none. Same wholesale-override precedence as `aura`. */
  sound: SoundEmission | null;
  /** Effective VFX emission, or `null` for none. Same wholesale-override precedence as `aura`. */
  vfx: VfxEmission | null;
  /** Effective facing-limited field of view, or `null` for an all-round one. Per-token
   * `overrides.facing_vision` replaces the actor base wholesale, exactly like `visionModes`
   * (mirrors the server's `SceneEcs::token_facing_vision`). Takes effect only on a scene whose
   * resolved `facingVision` switch is on; see `resolveTokenFacingVision`. */
  facingVision: FacingVision | null;
}

/** Fold a per-token `TokenOverrides` whitelist onto its actor's `ActorEngine` base to produce the
 * effective, display-ready shape. Not exported (folded into `resolveTokenActor`'s public surface).
 * @param actorDoc The resolved actor document (linked live, or the token's embedded copy).
 * @param base The actor's `engine` body.
 * @param overrides The token's own override whitelist, if any (absent for an embedded/instanced actor).
 * @param faction The linked faction record (`undefined` when the actor names no faction or the
 * link dangles): its `movement` tags union into `movement` unless an override replaces the set,
 * and its `stance` is the `disposition` an override does not replace.
 * @returns The projected `EffectiveActor`.
 * @example
 * ```
 * // internal helper; not part of the public API (see resolveTokenActor for the public entry point)
 * declare const actorDoc: WireDocument;
 * declare const token: WireDocument;
 * project(actorDoc, actorDoc.engine as ActorEngine, (token.engine as TokenEngine | undefined)?.overrides, undefined);
 * ```
 */
function project(actorDoc: WireDocument, base: ActorEngine, overrides?: TokenOverrides | null, faction?: Faction): EffectiveActor {
  return {
    name: overrides?.name ?? actorDoc.name,
    displayName: base.displayName,
    visual: overrides?.visual ?? base.visual,
    size: overrides?.size ?? base.size,
    shape: (overrides?.shape ?? base.shape) as "square" | "circle",
    faction: base.faction,
    // Override, else the faction record's stance, else neutral (an unfactioned token).
    disposition: overrides?.disposition ?? faction?.stance ?? "neutral",
    // Fail-closed: a missing/redacted actor `conditions` yields no conditions, never a throw in
    // the downstream `for...of` (the single chokepoint protecting every EffectiveActor consumer).
    conditions: base.conditions ?? [],
    // Override replaces actor base entirely (not merged); [] when neither present (fail-closed).
    visionModes: overrides?.vision ?? base.vision ?? [],
    // Wholesale replacement like `visionModes`; an override with `enabled: false` suppresses.
    light: overrides?.light ?? base.light ?? null,
    // Override replaces the whole resolved set; otherwise actor ∪ faction, deduplicated.
    movement: overrides?.movement ?? [...new Set([...(base.movement ?? []), ...(faction?.movement ?? [])])],
    // Emissions follow the same wholesale-override precedence as visionModes; null when absent.
    aura: overrides?.aura ?? base.aura ?? null,
    sound: overrides?.sound ?? base.sound ?? null,
    vfx: overrides?.vfx ?? base.vfx ?? null,
    facingVision: overrides?.facing_vision ?? base.facing_vision ?? null,
  };
}

/** The name to show for an actor: the real name when present, else the non-secret
 * displayName, else a generic fallback. For unauthorized recipients the server redacts the
 * real `name` to `null` (the OwnerOrGm tier), so it is null here — fail-closed: a missing
 * name yields the generic label, never a leak. The single display chokepoint every surface
 * reads.
 * @param a An object carrying the resolved `name`/`displayName` (typically an `EffectiveActor`).
 * @param a.name The real name, or `null`/absent when unset or redacted.
 * @param a.displayName The non-secret fallback name.
 * @param fallback The label to show when neither `name` nor `displayName` is set.
 * @returns `a.name`, else `a.displayName`, else `fallback`.
 * @example
 * ```ts
 * import { actorDisplayName } from "@shadowcat/core";
 *
 * actorDisplayName({ name: null, displayName: "the Hooded Figure" }); // "the Hooded Figure"
 * actorDisplayName({ name: null, displayName: "" }); // "Unknown Creature"
 * ```
 */
export function actorDisplayName(a: { /** The real name, or `null`/absent when unset or redacted. */ name?: string | null; /** The non-secret fallback name. */ displayName?: string }, fallback = "Unknown Creature"): string {
  return a.name || a.displayName || fallback;
}

/** The name to show for a token to the person who holds these documents: the actor's, as
 * `actorDisplayName` picks it, else the token's own.
 * @param token The token.
 * @param store The documents the person holds, already redacted for them.
 * @returns The name; `null` when they may read none.
 * @example
 * ```ts
 * import { DocumentStore, buildTokenDoc, tokenDisplayName } from "@shadowcat/core";
 *
 * const token = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 1, h: 1, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "t1");
 * tokenDisplayName(token, new DocumentStore()); // null
 * ```
 */
export function tokenDisplayName(token: WireDocument, store: Pick<ReadableDocuments, "get" | "query">): string | null {
  return actorDisplayName(resolveTokenActor(token, store) ?? {}, "") || (token.name ?? null);
}

/** The single read-through every token-decoration consumer (render visual, faction border,
 * conditions, display name) uses. Checks `token.engine.actor_id` FIRST: when set, the token is
 * linked and the shared actor is resolved live from `store` (a dangling link — `actor_id` set but
 * absent from `store` — returns `null`, it does NOT fall back to any embedded copy). Only when
 * there is no `actor_id` at all does it fall back to `token.embedded.actor[0]` (an instanced
 * token's frozen copy). A raw token (neither) returns `null`.
 * @param token The token document to resolve.
 * @param store The document store to resolve a linked actor against.
 * @returns The projected `EffectiveActor`, or `null` for a raw or dangling-link token.
 * @example
 * ```ts
 * import { resolveTokenActor, type ReadableDocuments, type WireDocument } from "@shadowcat/core";
 *
 * declare const token: WireDocument;
 * declare const store: ReadableDocuments;
 * const eff = resolveTokenActor(token, store);
 * eff?.displayName;
 * ```
 */
export function resolveTokenActor(token: WireDocument, store: Pick<ReadableDocuments, "get" | "query">): EffectiveActor | null {
  const eng = token.engine as TokenEngine | undefined;
  // The faction-record join for the `movement` union and the `disposition` fallback: a dangling
  // faction id (or an absent registry singleton) contributes nothing — fail-closed, mirroring
  // `resolveConditions`'s registry lookup. Read once per resolution so both branches below share
  // the one lookup.
  const factions = (store.query("faction-registry")[0]?.engine as FactionRegistryEngine | undefined)?.factions ?? {};
  const factionOf = (faction: string | null | undefined): Faction | undefined => (faction ? factions[faction] : undefined);
  if (eng?.actor_id) {
    const actor = store.get(eng.actor_id);
    if (!actor) return null;
    const base = actor.engine as ActorEngine;
    return project(actor, base, eng.overrides, factionOf(base.faction));
  }
  const embedded = token.embedded?.actor?.[0];
  if (embedded) {
    const base = embedded.engine as ActorEngine;
    return project(embedded, base, undefined, factionOf(base.faction));
  }
  return null;
}

/** A token's effective facing-limited field of view, by the precedence of the server's
 * `SceneEcs::resolve_token_actor_field`: a linked token reads `overrides.facing_vision`, else its
 * actor's; a dangling link yields `null` (overrides ignored); an instanced token reads its
 * embedded actor's; an actorless token reads its own `TokenEngine.facing_vision`. The first three
 * cases are `resolveTokenActor`'s `facingVision`; only the actorless case reads the token body.
 * The value matters only on a scene whose resolved `facingVision` switch is on.
 * @param token The token document to resolve.
 * @param store The document store to resolve a linked actor against.
 * @returns The effective `FacingVision`, or `null` when the token sees all round.
 * @example
 * ```ts
 * import { resolveTokenFacingVision, type ReadableDocuments, type WireDocument } from "@shadowcat/core";
 *
 * declare const token: WireDocument;
 * declare const store: ReadableDocuments;
 * const facing = resolveTokenFacingVision(token, store);
 * facing?.arc;
 * ```
 */
export function resolveTokenFacingVision(token: WireDocument, store: ReadableDocuments): FacingVision | null {
  const eff = resolveTokenActor(token, store);
  if (eff) return eff.facingVision;
  const eng = token.engine as TokenEngine | undefined;
  // A set `actor_id` with no resolvable actor is a dangling link: no fallback to the token body.
  if (eng?.actor_id) return null;
  return eng?.facing_vision ?? null;
}

/** Structural equality for the discriminated `WireScope` union — never `===`, which compares
 * object identity rather than the `kind`-keyed payload. Not exported (folded into
 * `effectiveOwner`'s public surface).
 * @param a The first scope to compare.
 * @param b The second scope to compare.
 * @returns `true` iff `a` and `b` name the same `kind` AND the same `world_id`/`pack`.
 * @example
 * ```
 * // internal helper; not part of the public API (see effectiveOwner for the public entry point)
 * declare const a: WireScope;
 * declare const b: WireScope;
 * scopesEqual(a, b);
 * ```
 */
function scopesEqual(a: WireScope, b: WireScope): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind === "world" ? a.world_id === (b as typeof a).world_id : a.pack === (b as typeof a).pack;
}

/**
 * The user a document effectively belongs to — the client mirror of the server's
 * `data::permission::effective_owner`, which is the authority. `doc.owner` is the
 * explicit per-document override; a `token` with no override inherits its LINKED actor's
 * owner, resolved live from the store so re-assigning an actor re-owns its tokens with no
 * re-stamp.
 *
 * Mirrors the server's full PRECEDENCE AND its `actor.scope === doc.scope` guard
 * (`effective_owner` rejects a resolved actor whose `scope` differs from the token's) via
 * `scopesEqual`, so the parity is structural rather than dependent on `store`'s current feed
 * shape — the client's `DocumentStore` never holds a cross-scope document today (fed solely by
 * the single connected world's WS stream; a `"compendium"`-scoped id never enters `store`), but
 * this check no longer relies on that being true.
 *
 * Fail-closed: no link, a dangling link, a resolved document that is not an actor, a
 * cross-scope actor, and an unowned actor all yield `null`. INSTANCED tokens deliberately do NOT
 * inherit from their embedded `actor[0]` copy (unlike `resolveTokenActor`, which reads it for
 * display): that copy is a frozen placement-time snapshot, so inheriting from it would be the
 * stamped semantics this rule exists to avoid. An instanced/raw token uses its own `owner`
 * override.
 *
 * Advisory ONLY, like every other client capability mirror — the server re-resolves this
 * against its own transaction and rejects a bypass.
 * @param doc The document to resolve effective ownership for.
 * @param store The document store to resolve a linked actor against (token doc_type only).
 * @returns The effective owner's user id, or `null` (no owner / dangling link / non-owned actor).
 * @example
 * ```ts
 * import { effectiveOwner, type ReadableDocuments, type WireDocument } from "@shadowcat/core";
 *
 * declare const token: WireDocument;
 * declare const store: ReadableDocuments;
 * effectiveOwner(token, store); // token.owner if set, else the linked actor's owner
 * ```
 */
export function effectiveOwner(doc: WireDocument, store: ReadableDocuments): string | null {
  if (doc.owner) return doc.owner;
  if (doc.doc_type !== "token") return null;
  const actorId = (doc.engine as TokenEngine | undefined)?.actor_id;
  if (!actorId) return null;
  const actor = store.get(actorId);
  if (!actor || actor.doc_type !== "actor" || !scopesEqual(actor.scope, doc.scope)) return null;
  return actor.owner ?? null;
}

/**
 * Whether `userId` holds the `DocRole.Owner` capability floor on `doc` by virtue of
 * effective ownership. Mirrors the server's `data::permission::effective_role`,
 * INCLUDING its token scoping: the floor applies to `token` documents only — on every
 * other doc_type `owner` stays provenance-only and grants no capability. Keeping the
 * scoping here (not at the call site) is what stops the client gate from drifting open
 * relative to the server.
 * @param doc The document to test.
 * @param userId The user id to test for the effective-owner floor.
 * @param store The document store to resolve a linked actor against.
 * @returns `true` iff `doc.doc_type === "token"` and `effectiveOwner(doc, store) === userId`.
 * @example
 * ```ts
 * import { ownerFloorApplies, type ReadableDocuments, type WireDocument } from "@shadowcat/core";
 *
 * declare const token: WireDocument;
 * declare const store: ReadableDocuments;
 * ownerFloorApplies(token, "user-1", store);
 * ```
 */
export function ownerFloorApplies(doc: WireDocument, userId: string, store: ReadableDocuments): boolean {
  if (doc.doc_type !== "token") return false;
  return effectiveOwner(doc, store) === userId;
}

/** A condition badge ready for display: the registry-resolved `name`/`icon` alongside the raw
 * `id` (kept for stable keying in a list, since `name`/`icon` alone are not guaranteed unique). */
interface ConditionDisplayEntry {
  /** The effective condition id (matches a key in the world's `ConditionRegistryEngine.conditions`). */
  id: string;
  /** The registry's display name for `id` at resolution time. */
  name: string;
  /** The registry's emoji glyph for `id` at resolution time. */
  icon: string;
  /** The registry's authored built-in art effects for `id` at resolution time (css colors,
   * unfolded), or absent for none — folding into the token's render fx is `TokenView.toSpec`'s
   * job, so display-only consumers can ignore this. */
  fx: Condition["fx"];
  /** `true` when the registry marks the condition as an overlay (a stored entry with no
   * `overlay` key reads as `false`); `TokenView.toSpec` renders the first overlay condition in
   * effective order as one large centered glyph, in addition to its badge. */
  overlay: boolean;
}

/** Resolve a token's effective conditions to display entries (id preserved for keying), via the
 * world registry. Ids absent from the registry are dropped — a stale/garbled id yields no badge,
 * never a render error (fail-closed). The single read-through every condition consumer uses.
 * @param token The token to resolve effective conditions for.
 * @param store The document store to resolve the actor + condition registry against.
 * @returns Display entries `{id, name, icon, fx, overlay}`, one per effective condition id that IS present in
 * the world's condition registry (an unregistered id is dropped, not the whole list); `[]` for a
 * raw/dangling token, or when none of the token's condition ids are registered.
 * @example
 * ```ts
 * import { resolveConditions, type ReadableDocuments, type WireDocument } from "@shadowcat/core";
 *
 * declare const token: WireDocument;
 * declare const store: ReadableDocuments;
 * resolveConditions(token, store); // [{ id: "prone", name: "Prone", icon: "...", fx: null, overlay: false }, ...]
 * ```
 */
export function resolveConditions(token: WireDocument, store: ReadableDocuments): ConditionDisplayEntry[] {
  const eff = resolveTokenActor(token, store);
  if (!eff) return [];
  const reg = store.query("condition-registry")[0]?.engine as ConditionRegistryEngine | undefined;
  const map = reg?.conditions ?? {};
  const out: ConditionDisplayEntry[] = [];
  for (const id of eff.conditions) {
    const c = map[id];
    if (c) out.push({ id, name: c.name, icon: c.icon, fx: c.fx, overlay: c.overlay === true });
  }
  return out;
}

/** Where a token's conditions live + the current set. Linked tokens write the shared actor doc's
 * `/engine/conditions`; instanced tokens write the embedded copy at
 * `/embedded/actor/0/engine/conditions`. Returns null for a raw/dangling token. The caller gates
 * the write via `AppContext.canEdit(doc, path)` — the embedded path requires `core:manage_embedded`,
 * the actor path `core:write_fields`, so the capability model decides owner eligibility per mode. */
export interface ConditionTarget {
  /** The document to write conditions to: the linked actor, or the token itself (instanced). */
  doc: WireDocument;
  /** The JSON-pointer path to the conditions array on `doc` — either `/engine/conditions` or
   * `/embedded/actor/0/engine/conditions` per the linked-vs-instanced split above. */
  path: string;
  /** The current effective condition ids at `path`, read at resolution time. */
  conditions: string[];
}

/** Where a token's conditions live + the current set — see the `ConditionTarget` doc above for
 * the linked-vs-instanced write-path split.
 * @param token The token to resolve a condition write target for.
 * @param store The document store to resolve a linked actor against.
 * @returns The `{doc, path, conditions}` write target, or `null` for a raw/dangling token.
 * @example
 * ```ts
 * import { conditionTarget, type ReadableDocuments, type WireDocument } from "@shadowcat/core";
 *
 * declare const token: WireDocument;
 * declare const store: ReadableDocuments;
 * const target = conditionTarget(token, store);
 * target?.path; // "/engine/conditions" or "/embedded/actor/0/engine/conditions"
 * ```
 */
export function conditionTarget(token: WireDocument, store: ReadableDocuments): ConditionTarget | null {
  const eng = token.engine as TokenEngine | undefined;
  if (eng?.actor_id) {
    const actor = store.get(eng.actor_id);
    if (!actor) return null;
    return { doc: actor, path: "/engine/conditions", conditions: (actor.engine as ActorEngine).conditions ?? [] };
  }
  const embedded = token.embedded?.actor?.[0];
  if (embedded) {
    return { doc: token, path: "/embedded/actor/0/engine/conditions", conditions: (embedded.engine as ActorEngine).conditions ?? [] };
  }
  return null;
}

/** A token's resolved footprint in scene pixels + its shape — the single read-through the
 * renderer and the hit-test share so they cannot diverge for multi-cell/circle
 * tokens, or between square and hex scenes. The box is READ from the server's resolved footprint
 * (`FootprintLookup.token`), never computed here: the geometry the client draws and the geometry
 * the movement gate collides with come from one definition, which lives server-side. When the
 * lookup states nothing — an unconfirmed optimistic token, a token no actor sizes, a REFUSED
 * size — the box falls back to the token document's own authored `w`/`h`, which the placement
 * path stamps from the scene's unit footprint. `(x,y)` is the token center. Pass a pre-resolved
 * `eff` (from a prior `resolveTokenActor` call) to avoid a second resolution; omit (or pass
 * `undefined`) to resolve internally. Pass `null` explicitly for a known actorless token to skip
 * resolution — `shape` is the only field `eff` decides. */
export interface TokenBox {
  /** Scene-pixel x coordinate of the token's center. */
  x: number;
  /** Scene-pixel y coordinate of the token's center. */
  y: number;
  /** Scene-pixel width of the footprint. */
  w: number;
  /** Scene-pixel height of the footprint. */
  h: number;
  /** The footprint shape used for hit-testing. */
  shape: "square" | "circle";
}

/** A point in scene pixels, the coordinate space `TokenBox` is stated in. */
export interface ScenePoint {
  /** Scene-pixel x coordinate. */
  x: number;
  /** Scene-pixel y coordinate. */
  y: number;
}

/** Whether `p` lies inside a token footprint: ellipse containment for a `"circle"`, the
 * axis-aligned box for a `"square"`. Rotation is ignored and a degenerate box (`w <= 0 || h <= 0`)
 * contains nothing. The ONE picking predicate — the select tool's hit-test and the canvas hover
 * both read it, so a token the cursor hovers is the token a click would pick.
 * @param box The token footprint, as `resolveTokenBox` or a render spec states it.
 * @param p The scene-coordinate point to test.
 * @returns `true` when `p` is inside the footprint.
 * @example
 * ```ts
 * import { tokenBoxContains } from "@shadowcat/core";
 *
 * tokenBoxContains({ x: 0, y: 0, w: 100, h: 100, shape: "square" }, { x: 40, y: -40 }); // true
 * ```
 */
export function tokenBoxContains(box: TokenBox, p: ScenePoint): boolean {
  if (box.w <= 0 || box.h <= 0) return false;
  const dx = p.x - box.x;
  const dy = p.y - box.y;
  const hw = box.w / 2;
  const hh = box.h / 2;
  return box.shape === "circle" ? (dx * dx) / (hw * hw) + (dy * dy) / (hh * hh) <= 1 : Math.abs(dx) <= hw && Math.abs(dy) <= hh;
}

/** See the `TokenBox` doc above for the wire-extent-vs-authored-fallback resolution rule.
 * @param token The token to resolve a footprint for.
 * @param store The document store to resolve the actor against (for `shape`).
 * @param footprints The server's resolved footprints; supply `EMPTY_FOOTPRINTS` where none have
 * been received.
 * @param eff A pre-resolved `EffectiveActor` to reuse (skips a second `resolveTokenActor` call);
 * pass `null` for a known actorless token, or omit to resolve internally.
 * @returns The token's `{x, y, w, h, shape}` footprint in scene pixels.
 * @example
 * ```ts
 * import { resolveTokenBox, EMPTY_FOOTPRINTS, type ReadableDocuments, type WireDocument } from "@shadowcat/core";
 *
 * declare const token: WireDocument;
 * declare const store: ReadableDocuments;
 * resolveTokenBox(token, store, EMPTY_FOOTPRINTS); // { x, y, w, h, shape }
 * ```
 */
export function resolveTokenBox(token: WireDocument, store: ReadableDocuments, footprints: FootprintLookup, eff?: EffectiveActor | null): TokenBox {
  const eng = token.engine as TokenEngine | undefined;
  const actor = eff === undefined ? resolveTokenActor(token, store) : eff;
  const resolved = footprints.token(token.id);
  return {
    x: eng?.x ?? 0,
    y: eng?.y ?? 0,
    w: resolved?.w ?? eng?.w ?? 0,
    h: resolved?.h ?? eng?.h ?? 0,
    shape: actor?.shape ?? "square",
  };
}

/** The effective face names for a token's `faces`-union visual (the actor's own faces, with any
 * per-token `overrides.visual` union projected in) — the face-swap palette's option list. Reads
 * the same `resolveTokenActor` projection `resolveTokenVisual` reads, so the palette can never
 * diverge from what actually renders. Empty when the effective visual isn't `"faces"`.
 * @param token The token to resolve face names for.
 * @param store The document store to resolve the actor against.
 * @returns The effective face names, or `[]` when the effective visual isn't `"faces"`.
 * @example
 * ```ts
 * import { selectedFaceNamesFor, type ReadableDocuments, type WireDocument } from "@shadowcat/core";
 *
 * declare const token: WireDocument;
 * declare const store: ReadableDocuments;
 * selectedFaceNamesFor(token, store); // e.g. ["front", "back"]
 * ```
 */
export function selectedFaceNamesFor(token: WireDocument, store: ReadableDocuments): string[] {
  const eff = resolveTokenActor(token, store);
  return eff?.visual?.kind === "faces" ? Object.keys(eff.visual.faces) : [];
}

/** Resolve a `faces` visual to the active face's RenderVisual. Precedence: a valid manual
 * `token.engine.face` > the first `faceMap` entry whose condition id is in `conditions` (in
 * `conditions` array order — a v1 simplification, no severity ranking across simultaneously
 * active conditions) > `default` > the first key of `faces` (fail-closed continuation, never a
 * missing-visual null while any face exists). Returns null only when `faces` is empty. Not
 * exported (folded into `resolveTokenVisual`'s public surface).
 * @param visual The token's effective `"faces"`-kind `TokenVisual`.
 * @param manualFace The token's own `engine.face` selection, if any.
 * @param conditions The token's effective raw condition ids, in array order.
 * @returns The resolved `FaceVisual`, or `null` iff `visual.faces` is empty.
 * @example
 * ```
 * // internal helper; not part of the public API (see resolveTokenVisual for the public entry point)
 * declare const visual: Extract<TokenVisual, { kind: "faces" }>;
 * declare const token: WireDocument;
 * declare const actor: EffectiveActor | null;
 * resolveFace(visual, (token.engine as TokenEngine | undefined)?.face, actor?.conditions ?? []);
 * ```
 */
function resolveFace(
  visual: Extract<TokenVisual, { /** Narrows `TokenVisual` to its `"faces"` union member. */ kind: "faces" }>,
  manualFace: string | null | undefined,
  conditions: string[],
): FaceVisual | null {
  const names = Object.keys(visual.faces);
  if (names.length === 0) return null;
  if (manualFace && visual.faces[manualFace]) return visual.faces[manualFace];
  if (visual.faceMap) {
    for (const id of conditions) {
      const name = visual.faceMap[id];
      if (name && visual.faces[name]) return visual.faces[name];
    }
  }
  if (visual.default && visual.faces[visual.default]) return visual.faces[visual.default];
  return visual.faces[names[0]];
}

/** Structural validity of an optional `VisualTransform` on an `"image"`/`"animated"` visual: absent
 * (`undefined`/`null`) is valid; present needs finite `anchor.x`/`anchor.y`, a finite positive
 * `scale`, a `#rrggbb` string `tint` when set, and a finite `facing` in `[0, 360)` when set. A hand-edited or legacy document can carry a
 * value the type system forbids, so the check mirrors the server's `VisualTransform::validate`
 * and fails the whole visual closed. Not exported (folded into `resolveTokenVisual`'s public
 * surface).
 * @param t The transform to validate, or absent.
 * @returns `true` iff `t` is absent or well-formed.
 * @example
 * ```
 * // internal helper; not part of the public API (see resolveTokenVisual for the public entry point)
 * isValidTransform({ anchor: { x: 0.5, y: 0.5 }, scale: 1, tint: "#ffffff" });
 * ```
 */
function isValidTransform(t: VisualTransform | null | undefined): boolean {
  if (t === undefined || t === null) return true;
  if (typeof t !== "object" || !t.anchor || typeof t.anchor !== "object") return false;
  if (!Number.isFinite(t.anchor.x) || !Number.isFinite(t.anchor.y)) return false;
  if (!Number.isFinite(t.scale) || t.scale <= 0) return false;
  if (t.facing !== undefined && t.facing !== null && !(Number.isFinite(t.facing) && t.facing >= 0 && t.facing < 360)) return false;
  if (t.tint === undefined || t.tint === null) return true;
  return typeof t.tint === "string" && /^#[0-9a-fA-F]{6}$/.test(t.tint);
}

/** Structural validity of an `"animated"` `RenderVisual`: a finite positive `fps`, either a
 * non-empty `frames` array (`"frames"` source) or positive-integer `rows`/`cols` (`"sheet"`
 * source), and a well-formed optional `transform` (`isValidTransform`). Not exported (folded into
 * `resolveTokenVisual`'s public surface).
 * @param v The animated visual to validate.
 * @returns `true` iff `v` is structurally playable.
 * @example
 * ```
 * // internal helper; not part of the public API (see resolveTokenVisual for the public entry point)
 * isValidAnimated({ kind: "animated", source: { type: "frames", frames: ["a.png"] }, fps: 4, loop: true });
 * ```
 */
function isValidAnimated(v: Extract<RenderVisual, { /** Narrows `RenderVisual` to its `"animated"` union member. */ kind: "animated" }>): boolean {
  if (!isValidTransform(v.transform)) return false;
  if (!Number.isFinite(v.fps) || v.fps <= 0) return false;
  if (v.source.type === "frames") return v.source.frames.length > 0;
  return Number.isInteger(v.source.rows) && v.source.rows > 0 && Number.isInteger(v.source.cols) && v.source.cols > 0;
}

/** Structural validity of a `"generated"` `RenderVisual`'s `art`: an image, or an animated
 * visual satisfying `isValidAnimated`. Anything else — a nested `generated`, or a hand-edited
 * `faces` value the type system forbids but a garbled doc could still carry — fails closed.
 * The check is one level deep by construction: nested `generated` is refused outright, so no
 * recursion guard is needed. Not exported (folded into `resolveTokenVisual`'s public surface).
 * @param art The `art` payload of a `"generated"` visual to validate.
 * @returns `true` iff `art` is itself a drawable image/animated visual.
 * @example
 * ```
 * // internal helper; not part of the public API (see resolveTokenVisual for the public entry point)
 * isValidGeneratedArt({ kind: "image", asset: "a.png" });
 * ```
 */
function isValidGeneratedArt(art: RenderVisual | undefined): boolean {
  if (!art) return false;
  if (art.kind === "image") return isValidTransform(art.transform);
  if (art.kind === "animated") return isValidAnimated(art);
  return false;
}

/** The render boundary: resolves a token's `TokenVisual` (image, animated, generated, or faces)
 * down to a plain `RenderVisual` (image, animated, or generated) — the only kinds the render
 * layer ever draws. Fail-closed to `null` on any malformed/unknown shape; never throws. Pass a
 * pre-resolved `eff` to avoid a second `resolveTokenActor` call; omit to resolve internally.
 * @param token The token to resolve a visual for.
 * @param store The document store to resolve the actor against.
 * @param eff A pre-resolved `EffectiveActor` to reuse; pass `null` for a known actorless token,
 * or omit to resolve internally.
 * @returns The resolved `RenderVisual`, or `null` on any malformed/unresolvable shape.
 * @example
 * ```ts
 * import { resolveTokenVisual, type ReadableDocuments, type WireDocument } from "@shadowcat/core";
 *
 * declare const token: WireDocument;
 * declare const store: ReadableDocuments;
 * resolveTokenVisual(token, store); // { kind: "image", asset: "..." } | { kind: "animated", ... } | { kind: "generated", ... } | null
 * ```
 */
export function resolveTokenVisual(
  token: WireDocument,
  store: ReadableDocuments,
  eff?: EffectiveActor | null,
): RenderVisual | null {
  const actor = eff === undefined ? resolveTokenActor(token, store) : eff;
  const eng = token.engine as TokenEngine | undefined;
  const visual = actor?.visual ?? eng?.visual;
  if (!visual) return null;
  const resolved = visual.kind === "faces" ? resolveFace(visual, eng?.face, actor?.conditions ?? []) : visual;
  if (!resolved) return null;
  if (resolved.kind === "image") return isValidTransform(resolved.transform) ? resolved : null;
  if (resolved.kind === "animated") return isValidAnimated(resolved) ? resolved : null;
  if (resolved.kind !== "generated") return null;
  if (resolved.crop !== "circle" && resolved.crop !== "square") return null;
  if (resolved.border && (!Number.isFinite(resolved.border.width) || resolved.border.width <= 0 || typeof resolved.border.color !== "string")) return null;
  if (resolved.background && typeof resolved.background.color !== "string") return null;
  return isValidGeneratedArt(resolved.art) ? resolved : null;
}
