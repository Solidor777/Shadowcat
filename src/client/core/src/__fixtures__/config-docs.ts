// Config-document builders for tests and e2e seeding. The server creates each of these singleton
// documents itself (the world-config seed path), so shipped client and module code never builds
// them; a test needs one to stand in for the seeded document. The `@shadowcat/core/test` entry
// exposes this module.
import type {
  ChannelRegistryEngine,
  ChatSettingsEngine,
  CombatHistoryEngine,
  Condition,
  ConditionRegistryEngine,
  DiceSettingsEngine,
  Faction,
  FactionRegistryEngine,
  LightGradationEngine,
  Resource,
  ResourceRegistryEngine,
  SystemDefaultsEngine,
  VisionModesEngine,
  WorldSettingsEngine,
} from "@shadowcat/types";
import type { WireDocument } from "../wire";
import {
  COMBAT_HISTORY_DOC_TYPE,
  DEFAULT_GRADATION,
  RESOURCE_REGISTRY_DOC_TYPE,
  SEED_VISION_MODES,
  SYSTEM_DEFAULTS_DOC_TYPE,
  envelope,
} from "../scene-docs";
import { CHANNEL_REGISTRY_DOC_TYPE, CHAT_SETTINGS_DOC_TYPE, DICE_SETTINGS_DOC_TYPE } from "../chat-docs";

/** A top-level (world-scoped, parentless) world-settings config document.
 * The engine body is an `Option`-lifted OVERLAY: the empty default authors no
 * leaf, and every absent leaf falls through the resolution chain
 * (system-defaults, then the engine literals `DEFAULT_WORLD_SETTINGS`
 * mirrors). Single-field edits patch leaves in place via set_pointer.
 * @param worldId The owning world's id.
 * @param engine The `WorldSettingsEngine` overlay; defaults to the empty
 * overlay when omitted.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "world-settings"`.
 * @example
 * ```
 * const settings = buildWorldSettingsDoc("world-1");
 * settings.doc_type; // "world-settings"
 * ```
 */
export function buildWorldSettingsDoc(
  worldId: string,
  engine: WorldSettingsEngine = {},
  id?: string,
): WireDocument {
  return envelope(worldId, "world-settings", null, {}, id, engine, null);
}

/** A top-level (world-scoped, parentless) faction-registry document.
 * `doc_type: "faction-registry"` is engine-defined.
 * @param worldId The owning world's id.
 * @param factions The id-keyed faction map.
 * @param id An explicit id, or `undefined` to generate one; use `deterministicId` for a
 * singleton seed so racing GMs converge on one id.
 * @returns A `WireDocument` with `doc_type: "faction-registry"`.
 * @example
 * ```
 * const doc = buildFactionRegistryDoc("world-1", {
 *   goblins: { name: "Goblins", color: "#00ff00", stance: "hostile", movement: [] },
 * });
 * doc.doc_type; // "faction-registry"
 * ```
 */
export function buildFactionRegistryDoc(worldId: string, factions: Record<string, Faction>, id?: string): WireDocument {
  return envelope(worldId, "faction-registry", null, {}, id, { factions } satisfies FactionRegistryEngine, null);
}

/** A top-level (world-scoped, parentless) condition-registry document.
 * `doc_type: "condition-registry"` is engine-defined.
 * @param worldId The owning world's id.
 * @param conditions The id-keyed condition map.
 * @param id An explicit id, or `undefined` to generate one; use `deterministicId` for a
 * singleton seed so racing GMs converge on one id.
 * @returns A `WireDocument` with `doc_type: "condition-registry"`.
 * @example
 * ```
 * const doc = buildConditionRegistryDoc("world-1", {
 *   prone: { name: "Prone", icon: "🔻", overlay: false },
 * });
 * doc.doc_type; // "condition-registry"
 * ```
 */
export function buildConditionRegistryDoc(worldId: string, conditions: Record<string, Condition>, id?: string): WireDocument {
  return envelope(worldId, "condition-registry", null, {}, id, { conditions } satisfies ConditionRegistryEngine, null);
}

/** A top-level (world-scoped, parentless) light-gradation config document.
 * Default param is a fresh deep clone — the returned doc's `.engine` must not alias
 * DEFAULT_GRADATION (value-independence-at-construction invariant).
 * @param worldId The owning world's id.
 * @param engine The full `LightGradationEngine`; defaults to a deep clone of
 * `DEFAULT_GRADATION` when omitted.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "light-gradation"`.
 * @example
 * ```
 * const doc = buildLightGradationDoc("world-1");
 * doc.doc_type; // "light-gradation"
 * ```
 */
export function buildLightGradationDoc(worldId: string, engine: LightGradationEngine = structuredClone(DEFAULT_GRADATION), id?: string): WireDocument {
  return envelope(worldId, "light-gradation", null, {}, id, engine, null);
}

/** A top-level (world-scoped, parentless) vision-modes config document.
 * Default param is a fresh deep clone — the returned doc's `.engine.modes` must not alias
 * SEED_VISION_MODES (value-independence-at-construction invariant).
 * @param worldId The owning world's id.
 * @param engine The full `VisionModesEngine`; defaults to a deep clone of the `modes` map
 * built from `SEED_VISION_MODES` when omitted.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "vision-modes"`.
 * @example
 * ```
 * const doc = buildVisionModesDoc("world-1");
 * doc.doc_type; // "vision-modes"
 * ```
 */
export function buildVisionModesDoc(worldId: string, engine: VisionModesEngine = { modes: structuredClone(SEED_VISION_MODES) }, id?: string): WireDocument {
  return envelope(worldId, "vision-modes", null, {}, id, engine, null);
}

/** A top-level (world-scoped, parentless) resource-registry document.
 * @param worldId The owning world's id.
 * @param resources The id-keyed resource map.
 * @param id An explicit id, or `undefined` to generate one; use `deterministicId` for a
 * singleton seed so racing GMs converge on one id.
 * @returns A `WireDocument` with `doc_type: "resource-registry"`.
 * @example
 * ```
 * const doc = buildResourceRegistryDoc("world-1", {
 *   actions: { name: "Actions", order: 1, binding: { kind: "tracked", max: 1,
 *     recover: { turn_start: 1, turn_end: 0, round_start: 0, round_end: 0 } } },
 * });
 * doc.doc_type; // "resource-registry"
 * ```
 */
export function buildResourceRegistryDoc(worldId: string, resources: Record<string, Resource>, id?: string): WireDocument {
  return envelope(worldId, RESOURCE_REGISTRY_DOC_TYPE, null, {}, id, { resources } satisfies ResourceRegistryEngine, null);
}

/** A `combat-history` document parented to `combatId`, holding the empty turn-snapshot log.
 * GM-only (`permissions.default: "none"`): the log is server-side bookkeeping for restore, never
 * a player-readable view.
 * @param worldId The owning world's id.
 * @param combatId The parent combat document's id.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "combat-history"` and `parent_id: combatId`.
 * @example
 * ```
 * const doc = buildCombatHistoryDoc("world-1", "combat-1");
 * doc.doc_type; // "combat-history"
 * doc.permissions.default; // "none"
 * ```
 */
export function buildCombatHistoryDoc(worldId: string, combatId: string, id?: string): WireDocument {
  const doc = envelope(worldId, COMBAT_HISTORY_DOC_TYPE, combatId, {}, id, { records: [], cursor: 0, dropped: 0 } satisfies CombatHistoryEngine, null);
  doc.permissions = { ...doc.permissions, default: "none" };
  return doc;
}

/**
 * Build a `system-defaults` document, for test fixtures and previews. The
 * LIVE singleton is server-written from the installed system package's
 * manifest declaration (the world-config seed path); no client origin may
 * author it.
 * @param worldId Owning world.
 * @param engine The overlay body (every leaf optional).
 * @param id Explicit id — pass `deterministicId(worldId, SYSTEM_DEFAULTS_DOC_TYPE)` for the
 * singleton.
 * @returns A `WireDocument` with `doc_type: "system-defaults"`.
 * @example
 * ```
 * buildSystemDefaultsDoc("world-1", { scene: { fog: false } }).doc_type; // "system-defaults"
 * ```
 */
export function buildSystemDefaultsDoc(worldId: string, engine: SystemDefaultsEngine, id?: string): WireDocument {
  return envelope(worldId, SYSTEM_DEFAULTS_DOC_TYPE, null, {}, id, engine, null);
}

/** Singleton config doc (doc_type "channel-registry"): id→channel MAP, so
 * add/rename/remove are single-key field Updates (set_pointer cannot grow arrays).
 * `doc_type: "channel-registry"` is engine-defined — the map lands in `engine`.
 * @param worldId The owning world's id.
 * @param channels The channel-id → `Channel` map.
 * @param id Optional explicit document id; a fresh uuid is generated when omitted.
 * @returns The unsaved `WireDocument`, ready to `Create`.
 * @example
 * ```
 * buildChannelRegistryDoc("00000000-0000-0000-0000-000000000001", { general: { name: "General" } });
 * ```
 */
export function buildChannelRegistryDoc(
  worldId: string,
  channels: ChannelRegistryEngine["channels"],
  id?: string,
): WireDocument {
  return envelope(worldId, CHANNEL_REGISTRY_DOC_TYPE, null, {}, id, { channels } satisfies ChannelRegistryEngine, null);
}

/** Builds the singleton per-world `dice-settings` config document.
 * @param worldId The owning world's id.
 * @param engine The dice-settings body (world-default mode + win direction, plus any
 * per-channel overrides).
 * @param id Optional explicit document id; a fresh uuid is generated when omitted.
 * @returns The unsaved `WireDocument`, ready to `Create`.
 * @example
 * ```
 * buildDiceSettingsDoc("00000000-0000-0000-0000-000000000001", { mode: "total", direction: "high_wins", channel_overrides: {} });
 * ```
 */
export function buildDiceSettingsDoc(
  worldId: string,
  engine: DiceSettingsEngine,
  id?: string,
): WireDocument {
  return envelope(worldId, DICE_SETTINGS_DOC_TYPE, null, {}, id, engine satisfies DiceSettingsEngine, null);
}

/** Builds the singleton per-world `chat-settings` config document.
 * @param worldId The owning world's id.
 * @param engine The chat content-policy body (markdown/html/images/hyperlinks/emails/link_previews toggles).
 * @param id Optional explicit document id; a fresh uuid is generated when omitted.
 * @returns The unsaved `WireDocument`, ready to `Create`.
 * @example
 * ```
 * buildChatSettingsDoc("00000000-0000-0000-0000-000000000001", {
 *   markdown: true,
 *   html: null,
 *   images: null,
 *   hyperlinks: true,
 *   emails: null,
 *   link_previews: null,
 *   blind_visible_to_players: null,
 *   blind_visible_to_actor_owner: null,
 * });
 * ```
 */
export function buildChatSettingsDoc(
  worldId: string,
  engine: ChatSettingsEngine,
  id?: string,
): WireDocument {
  return envelope(worldId, CHAT_SETTINGS_DOC_TYPE, null, {}, id, engine satisfies ChatSettingsEngine, null);
}
