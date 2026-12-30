import {
  buildUpdate,
  pointerToken,
  queryScenesInCreationOrder,
  resolveSettingProvenance,
  SETTINGS_SECTION_CONTRACT,
  type SettingPath,
  type WireDocument,
  type WireOperation,
} from "@shadowcat/core";
import {
  buildSettingsFile,
  planImport,
  type AppContext,
  type ImportPlan,
  type InstalledModule,
  type SettingsFile,
  type SettingsTransfer,
} from "@shadowcat/ui-kit";

/** One field edit of an Update, as {@link buildUpdate} takes it. */
type Edit = Parameters<typeof buildUpdate>[1][number];

/** The edits to write, grouped by the document that stores them. */
type Edits = Map<string, Edit[]>;

/** The core key each built-in page of the World settings window shows, in the window's order. Every
 * key is one of: a world-defaults leaf (`scene.<key>`, `pathfinding.diagonalRule`,
 * `animation.<key>`, `ownerTokenControls.<leaf>`), a whole-object setting (`combat`, `audio`,
 * `session.pauseAudio`), the engine of a config document (`dice-settings`, `chat-settings`), a
 * registry (`resource-registry`, `light-gradation`, `vision-modes`) or the per-scene overrides
 * (`scenes`). `resetSection` resets the keys of one page; export and import cover every key. */
export const PAGE_KEYS: Readonly<Record<string, readonly string[]>> = {
  movement: ["scene.movementRestriction", "scene.movementModel", "scene.partialCellLeniency", "pathfinding.diagonalRule", "animation.speedCellsPerSec", "animation.easing"],
  tokens: [
    "scene.autoRotateTokens",
    "scene.facingVision",
    "scene.facingTurnRule",
    "ownerTokenControls.vision",
    "ownerTokenControls.movement",
    "ownerTokenControls.disposition",
    "ownerTokenControls.effects",
  ],
  vision: ["scene.fogPooling", "light-gradation", "vision-modes"],
  lighting: ["scene.lightingEnabled", "scene.lightMode", "scene.fog"],
  combat: ["combat", "resource-registry"],
  dice: ["dice-settings"],
  chat: ["chat-settings"],
  audio: ["audio", "session.pauseAudio"],
  scene: ["scenes"],
};

/** Every core key, in the window's page order. */
const ALL_KEYS: readonly string[] = Object.values(PAGE_KEYS).flat();

/** The `CombatDefaults` keys an imported `combat` object may hold. */
const COMBAT_KEYS: readonly string[] = [
  "movementResource",
  "interpretation",
  "enforcement",
  "turnControl",
  "effectCleanup",
  "rewindRestore",
  "forwardRestore",
  "expiryNotice",
  "effectLink",
  "effectLifecycle",
];

/** The `AudioOverlay` leaves of the world `audio` object. */
const AUDIO_KEYS: readonly string[] = ["spatial", "occlusion", "throughWallGain", "musicStartGain", "ambienceStartGain", "sfxStartGain", "lateSoundWaitSecs"];

/** The `ChatSettingsEngine` keys. */
const CHAT_KEYS: readonly string[] = ["markdown", "html", "images", "hyperlinks", "emails", "link_previews", "blind_visible_to_players", "blind_visible_to_actor_owner"];

/** The chat keys the chat page has a reset control for. */
const CHAT_RESET_KEYS: readonly string[] = ["markdown", "html", "emails", "link_previews", "hyperlinks", "images", "blind_visible_to_players", "blind_visible_to_actor_owner"];

/** The `DiceSettingsEngine` keys. */
const DICE_KEYS: readonly string[] = ["mode", "direction", "sound", "channel_overrides"];

/** The roll mode a world uses until its dice settings say otherwise. */
const DICE_DEFAULT_MODE = "total";

/** The dice `mode` values the dice editor offers. */
const DICE_MODES: readonly string[] = ["total", "success_count"];

/** The dice `direction` values the dice editor offers. */
const DICE_DIRECTIONS: readonly string[] = ["high_wins", "low_wins"];

/** The `SceneEngine` keys the Scene page edits. */
const SCENE_KEYS: readonly string[] = [
  "vision",
  "lighting",
  "grid",
  "bounds",
  "backgroundOffset",
  "backgroundScale",
  "padding",
  "wallsVisible",
  "backgroundAudio",
  "combat",
];

/** The scene leaves the Scene page has a reset control for, as `/`-joined paths below `/engine`; each
 * reset writes `null`. `backgroundOffset` resets to zero and `backgroundAudio` to the empty list; both
 * are handled apart. */
const SCENE_RESET_PATHS: readonly string[] = [
  "vision/movementRestriction",
  "vision/movementModel",
  "vision/fogPooling",
  "vision/autoRotateTokens",
  "vision/facingVision",
  "vision/facingTurnRule",
  "vision/losRestriction",
  "vision/fog",
  "vision/observerVision",
  "lighting/enabled",
  "lighting/mode",
  "lighting/environment",
  "backgroundScale",
  "grid/opacity",
  "grid/distance",
  "combat",
];

/** Where a core key's value lives inside a singleton document. */
interface ConfigDocRef {
  /** The document type. */
  docType: string;
  /** The engine field holding the value; `null` when the whole engine is the value. */
  field: string | null;
}

/** The row control as a contribution's props carry it. */
interface RowFieldProps {
  /** The control kind. */
  kind?: string;
  /** The options of a select. */
  options?: SelectOptionProps[];
}

/** A row contribution's props. */
interface RowProps {
  /** The row's control. */
  field?: RowFieldProps;
}

/** One option of a select row. */
interface SelectOptionProps {
  /** The stored value the option writes. */
  value: string;
}

/** The singleton config documents whose engine a core key stores, by core key. */
const CONFIG_DOC: Readonly<Record<string, ConfigDocRef>> = {
  "dice-settings": { docType: "dice-settings", field: null },
  "chat-settings": { docType: "chat-settings", field: null },
  "resource-registry": { docType: "resource-registry", field: "resources" },
  "light-gradation": { docType: "light-gradation", field: "bands" },
  "vision-modes": { docType: "vision-modes", field: "modes" },
};

/** A world-scope settings row a module registered, as the adapter reads it. */
interface WorldRow {
  /** The registering module's id. */
  moduleId: string;
  /** The key in the module's world slice: the contribution id. */
  key: string;
  /** The row's control kind. */
  kind: string;
  /** The `value`s a select row offers. */
  options: readonly string[];
}

/**
 * Whether a value is a non-null, non-array object.
 * @param value The value to test.
 * @returns `true` for a plain record.
 * @example
 * isRecord({});
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether every key of a record is in an allowed list.
 * @param value The record.
 * @param allowed The allowed keys.
 * @returns `true` when no key falls outside the list.
 * @example
 * onlyKeys({ a: 1 }, ["a", "b"]);
 */
function onlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

/**
 * The engine body of a document as a record.
 * @param doc The document, when it exists.
 * @returns The engine, or an empty record.
 * @example
 * engineOf(undefined);
 */
function engineOf(doc: WireDocument | undefined): Record<string, unknown> {
  return isRecord(doc?.engine) ? doc.engine : {};
}

/**
 * Reads the value at a `/`-joined path below an object.
 * @param root The object to read from.
 * @param path The path, such as `vision/fog`.
 * @returns The value, or `undefined` when a step is missing.
 * @example
 * valueAt({ vision: { fog: true } }, "vision/fog");
 */
function valueAt(root: Record<string, unknown>, path: string): unknown {
  let cursor: unknown = root;
  for (const step of path.split("/")) {
    if (!isRecord(cursor)) return undefined;
    cursor = cursor[step];
  }
  return cursor;
}

/**
 * Whether a core key is a world-defaults leaf (`<parent>.<leaf>`).
 * @param key The core key.
 * @returns `true` for a leaf key.
 * @example
 * isLeafKey("scene.fog");
 */
function isLeafKey(key: string): boolean {
  return /^(scene|pathfinding|animation|ownerTokenControls)\./.test(key);
}

/**
 * Queues an edit for a document.
 * @param edits The queue.
 * @param docId The document's id.
 * @param edit The edit.
 * @example
 * addEdit(new Map(), "doc-1", { path: "/engine/a", old: 1, value: 2 });
 */
function addEdit(edits: Edits, docId: string, edit: Edit): void {
  const list = edits.get(docId);
  if (list) list.push(edit);
  else edits.set(docId, [edit]);
}

/**
 * Whether a value is acceptable for a registered module row.
 * @param row The row.
 * @param value The value.
 * @returns `true` when the row's control accepts it (toggle: boolean; select: one of its options; text: string).
 * @example
 * rowAccepts({ moduleId: "m", key: "k", kind: "toggle", options: [] }, true);
 */
function rowAccepts(row: WorldRow, value: unknown): boolean {
  if (row.kind === "toggle") return typeof value === "boolean";
  if (row.kind === "select") return typeof value === "string" && row.options.includes(value);
  return typeof value === "string";
}

/**
 * Builds the whole `/engine/session` value with `pauseAudio` set, keeping `paused` and `message`;
 * the write `GameSettingsPanel`'s `setPauseAudio` makes.
 * @param current The stored session block, when there is one.
 * @param on Whether a pause also pauses the world's audio.
 * @returns The block to write.
 * @example
 * sessionWith(undefined, true);
 */
function sessionWith(current: Record<string, unknown> | undefined, on: boolean): Record<string, unknown> {
  return { paused: current?.paused ?? false, pauseAudio: on, ...(current?.message != null ? { message: current.message } : {}) };
}

/**
 * Creates the transfer of the World settings window: export, import and reset for every setting the
 * window shows, each read from and written to the document that stores it. The write conventions
 * (pointer, OCC pre-image, whole-object writes) are those of `GameSettingsPanel`'s `set`,
 * `setAudio` and `setPauseAudio` and of the page editors.
 * @param ctx The app context of the GM's session.
 * @param shownSceneId Reads the id of the scene the Scene page edits; that page's reset covers only that scene.
 * @returns The transfer.
 * @example
 * declare const ctx: AppContext;
 * createWorldSettingsTransfer(ctx).fileName(); // "shadowcat-world-settings.json"
 */
export function createWorldSettingsTransfer(ctx: AppContext, shownSceneId?: () => string | undefined): SettingsTransfer {
  /**
   * The first document of a type.
   * @param docType The document type.
   * @returns The document, when the world has one.
   * @example
   * docOf("world-settings");
   */
  function docOf(docType: string): WireDocument | undefined {
    return ctx.documents.query(docType)[0];
  }

  /**
   * The world-scope rows modules registered.
   * @returns The rows.
   * @example
   * worldRows();
   */
  function worldRows(): WorldRow[] {
    const rows: WorldRow[] = [];
    for (const { contribution, module } of ctx.contributions.entriesFor(SETTINGS_SECTION_CONTRACT)) {
      if (contribution.settingsSection?.scope !== "world" || module === undefined) continue;
      const field = (contribution.props as RowProps | undefined)?.field;
      if (field?.kind === undefined) continue;
      rows.push({ moduleId: module, key: contribution.id, kind: field.kind, options: (field.options ?? []).map((option) => option.value) });
    }
    return rows;
  }

  /**
   * The modules known here, with their versions and whether they are active.
   * @returns Active modules from the manifests, then modules the host reports as failed or skipped.
   * @example
   * installedModules();
   */
  function installedModules(): InstalledModule[] {
    const active = ctx.activeModuleManifests().map((manifest) => ({ id: manifest.id, version: manifest.version, enabled: true }));
    const inactive = [...ctx.moduleStatus.keys()].filter((id) => !active.some((module) => module.id === id)).map((id) => ({ id, version: "", enabled: false }));
    return [...active, ...inactive];
  }

  /**
   * Whether the importing side accepts a value for a core key or a module row.
   * @param moduleId `"core"` or a module id.
   * @param key The core key or the row's key.
   * @param value The value.
   * @returns `true` when it is acceptable.
   * @example
   * accepts("core", "scene.fog", true);
   */
  function accepts(moduleId: string, key: string, value: unknown): boolean {
    if (moduleId !== "core") {
      const row = worldRows().find((candidate) => candidate.moduleId === moduleId && candidate.key === key);
      return row !== undefined && rowAccepts(row, value);
    }
    if (!ALL_KEYS.includes(key)) return false;
    if (key.startsWith("ownerTokenControls.")) return typeof value === "boolean";
    if (isLeafKey(key)) return typeof value === typeof resolveSettingProvenance(ctx.documents, undefined, key as SettingPath).value;
    switch (key) {
      case "combat":
        return isRecord(value) && onlyKeys(value, COMBAT_KEYS);
      case "audio":
        return isRecord(value) && onlyKeys(value, AUDIO_KEYS);
      case "session.pauseAudio":
        return typeof value === "boolean";
      case "dice-settings":
        return (
          isRecord(value) &&
          onlyKeys(value, DICE_KEYS) &&
          (value.mode === undefined || DICE_MODES.includes(value.mode as string)) &&
          (value.direction === undefined || DICE_DIRECTIONS.includes(value.direction as string)) &&
          (value.sound === undefined || value.sound === null || typeof value.sound === "string") &&
          (value.channel_overrides === undefined || isRecord(value.channel_overrides))
        );
      case "chat-settings":
        return isRecord(value) && onlyKeys(value, CHAT_KEYS) && Object.values(value).every((entry) => entry === null || typeof entry === "boolean");
      case "resource-registry":
      case "vision-modes":
        return isRecord(value);
      case "light-gradation":
        return Array.isArray(value);
      default:
        return isRecord(value) && Object.values(value).every((entry) => isRecord(entry) && onlyKeys(entry, SCENE_KEYS));
    }
  }

  /**
   * The queued edits as operations: one Update per document, sent together as one change.
   * @param edits The queue.
   * @returns The operations.
   * @example
   * opsOf(new Map());
   */
  function opsOf(edits: Edits): WireOperation[] {
    return [...edits].map(([docId, list]) => buildUpdate(docId, list));
  }

  /**
   * Dispatches the queued edits as one change.
   * @param edits The queue.
   * @example
   * flush(new Map());
   */
  function flush(edits: Edits): void {
    if (edits.size > 0) ctx.dispatchIntent(opsOf(edits));
  }

  /**
   * Queues the writes that apply the core keys of an import plan.
   * @param core The core keys the import keeps.
   * @param edits The queue.
   * @param unused Receives the scenes of the file this world lacks.
   * @example
   * applyCore({}, new Map(), []);
   */
  function applyCore(core: Record<string, unknown>, edits: Edits, unused: ImportPlan["unused"]): void {
    const ws = docOf("world-settings");
    const wsEngine = engineOf(ws);
    const parents = new Map<string, Record<string, unknown>>();
    for (const [key, value] of Object.entries(core)) {
      if (ws && isLeafKey(key)) {
        const [parent, leaf] = key.split(".");
        parents.set(parent, { ...parents.get(parent), [leaf]: value });
      } else if (ws && (key === "combat" || key === "audio")) {
        addEdit(edits, ws.id, { path: "/engine/" + key, old: wsEngine[key], value });
      } else if (ws && key === "session.pauseAudio") {
        const current = isRecord(wsEngine.session) ? wsEngine.session : undefined;
        addEdit(edits, ws.id, { path: "/engine/session", old: current, value: sessionWith(current, value as boolean) });
      } else if (key === "dice-settings" || key === "chat-settings") {
        const doc = docOf(key);
        const engine = engineOf(doc);
        for (const [field, fieldValue] of Object.entries(value as Record<string, unknown>)) {
          addEdit(edits, doc!.id, { path: "/engine/" + field, old: engine[field], value: fieldValue });
        }
      } else if (key === "scenes") {
        applyScenes(value as Record<string, Record<string, unknown>>, edits, unused);
      } else if (key in CONFIG_DOC) {
        const { docType, field } = CONFIG_DOC[key];
        const doc = docOf(docType);
        if (doc && field) addEdit(edits, doc.id, { path: "/engine/" + field, old: engineOf(doc)[field], value });
      }
    }
    if (!ws) return;
    for (const [parent, leaves] of parents) {
      const stored = wsEngine[parent];
      if (!isRecord(stored)) {
        addEdit(edits, ws.id, { path: "/engine/" + parent, old: stored, value: leaves });
        continue;
      }
      for (const [leaf, value] of Object.entries(leaves)) {
        addEdit(edits, ws.id, { path: "/engine/" + parent + "/" + leaf, old: stored[leaf], value });
      }
    }
  }

  /**
   * Queues the writes of a file's per-scene overrides; a scene this world lacks is listed as unused.
   * @param scenes The file's scenes, by scene id.
   * @param edits The queue.
   * @param unused Receives the missing scenes.
   * @example
   * applyScenes({}, new Map(), []);
   */
  function applyScenes(scenes: Record<string, Record<string, unknown>>, edits: Edits, unused: ImportPlan["unused"]): void {
    const present = queryScenesInCreationOrder(ctx.documents);
    for (const [sceneId, keys] of Object.entries(scenes)) {
      const scene = present.find((doc) => doc.id === sceneId);
      if (!scene) {
        unused.push({ moduleId: "scene:" + sceneId, version: null, reason: "not-present" });
        continue;
      }
      const engine = engineOf(scene);
      for (const [key, value] of Object.entries(keys)) addEdit(edits, scene.id, { path: "/engine/" + key, old: engine[key], value });
    }
  }

  /**
   * Queues the writes that put module values into the `module-settings` document: one write for a
   * slice the document does not hold yet, else one per key.
   * @param modules The module values the import keeps, by module id.
   * @param edits The queue.
   * @example
   * applyModules({}, new Map());
   */
  function applyModules(modules: Record<string, Record<string, unknown>>, edits: Edits): void {
    const doc = docOf("module-settings");
    if (!doc) return;
    const system = isRecord(doc.system) ? doc.system : {};
    for (const [moduleId, values] of Object.entries(modules)) {
      if (Object.keys(values).length === 0) continue;
      const base = "/system/" + pointerToken(moduleId);
      const slice = system[moduleId];
      if (!isRecord(slice)) {
        addEdit(edits, doc.id, { path: base, old: slice, value: values });
        continue;
      }
      for (const [key, value] of Object.entries(values)) addEdit(edits, doc.id, { path: base + "/" + pointerToken(key), old: slice[key], value });
    }
  }

  /**
   * Queues the reset of one scene's override leaves.
   * @param scene The scene document.
   * @param edits The queue.
   * @example
   * resetScene(scene, new Map());
   */
  function resetScene(scene: WireDocument, edits: Edits): void {
    const engine = engineOf(scene);
    for (const path of SCENE_RESET_PATHS) {
      const stored = valueAt(engine, path);
      if (stored != null) addEdit(edits, scene.id, { path: "/engine/" + path, old: stored, value: null });
    }
    const audio = engine.backgroundAudio;
    if (Array.isArray(audio) && audio.length > 0) {
      addEdit(edits, scene.id, { path: "/engine/backgroundAudio", old: audio, value: [] });
    }
    const offset = engine.backgroundOffset;
    if (isRecord(offset) && (offset.x !== 0 || offset.y !== 0)) {
      addEdit(edits, scene.id, { path: "/engine/backgroundOffset", old: offset, value: { ...offset, x: 0, y: 0 } });
    }
  }

  /**
   * Queues the reset of core keys, each as its editor's own reset control writes it. A key whose
   * editor has no reset control, or whose stored value is already absent, queues nothing.
   * @param keys The core keys.
   * @param edits The queue.
   * @param sceneId The only scene the `scenes` key resets; every scene when omitted.
   * @example
   * resetKeys(["combat"], new Map());
   */
  function resetKeys(keys: readonly string[], edits: Edits, sceneId?: string): void {
    const ws = docOf("world-settings");
    const wsEngine = engineOf(ws);
    for (const key of keys) {
      if (ws && isLeafKey(key)) {
        const [parent, leaf] = key.split(".");
        const stored = valueAt(wsEngine, parent + "/" + leaf);
        if (stored != null) addEdit(edits, ws.id, { path: "/engine/" + parent + "/" + leaf, old: stored, value: null });
      } else if (ws && key === "combat" && wsEngine.combat != null) {
        addEdit(edits, ws.id, { path: "/engine/combat", old: wsEngine.combat, value: null });
      } else if (ws && key === "audio" && isRecord(wsEngine.audio) && AUDIO_KEYS.some((leaf) => (wsEngine.audio as Record<string, unknown>)[leaf] != null)) {
        addEdit(edits, ws.id, { path: "/engine/audio", old: wsEngine.audio, value: { spatial: null, occlusion: null, throughWallGain: null, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null } });
      } else if (ws && key === "session.pauseAudio" && isRecord(wsEngine.session) && wsEngine.session.pauseAudio === true) {
        addEdit(edits, ws.id, { path: "/engine/session", old: wsEngine.session, value: sessionWith(wsEngine.session, false) });
      } else if (key === "dice-settings") {
        const doc = docOf(key);
        if (!doc) continue;
        const engine = engineOf(doc);
        if (engine.sound != null) addEdit(edits, doc.id, { path: "/engine/sound", old: engine.sound, value: null });
        if (isRecord(engine.channel_overrides) && Object.keys(engine.channel_overrides).length > 0) {
          addEdit(edits, doc.id, { path: "/engine/channel_overrides", old: engine.channel_overrides, value: {} });
        }
        if (engine.mode !== DICE_DEFAULT_MODE) addEdit(edits, doc.id, { path: "/engine/mode", old: engine.mode, value: DICE_DEFAULT_MODE });
      } else if (key === "chat-settings") {
        const doc = docOf(key);
        for (const field of CHAT_RESET_KEYS) {
          if (doc && engineOf(doc)[field] != null) addEdit(edits, doc.id, { path: "/engine/" + field, old: engineOf(doc)[field], value: null });
        }
      } else if (key === "scenes") {
        for (const scene of queryScenesInCreationOrder(ctx.documents)) if (sceneId === undefined || scene.id === sceneId) resetScene(scene, edits);
      }
    }
  }

  /**
   * Queues the reset of module world rows: each stored key is removed.
   * @param moduleId Only this module's rows, or every module's when omitted.
   * @param edits The queue.
   * @example
   * resetModuleRows(undefined, new Map());
   */
  function resetModuleRows(moduleId: string | undefined, edits: Edits): void {
    const doc = docOf("module-settings");
    if (!doc) return;
    const system = isRecord(doc.system) ? doc.system : {};
    for (const row of worldRows()) {
      if (moduleId !== undefined && row.moduleId !== moduleId) continue;
      const slice = system[row.moduleId];
      if (!isRecord(slice) || slice[row.key] === undefined) continue;
      addEdit(edits, doc.id, { path: "/system/" + pointerToken(row.moduleId) + "/" + pointerToken(row.key), old: slice[row.key], remove: true });
    }
  }

  return {
    scope: "world",
    fileName: () => "shadowcat-world-settings.json",
    exportFile: async () => {
      const wsEngine = engineOf(docOf("world-settings"));
      const core: Record<string, unknown> = {};
      for (const key of ALL_KEYS) {
        if (isLeafKey(key)) {
          const stored = valueAt(wsEngine, key.replace(".", "/"));
          if (stored != null) core[key] = stored;
        } else if (key === "combat" || key === "audio") {
          if (wsEngine[key] != null) core[key] = wsEngine[key];
        } else if (key === "session.pauseAudio") {
          const stored = valueAt(wsEngine, "session/pauseAudio");
          if (typeof stored === "boolean") core[key] = stored;
        } else if (key in CONFIG_DOC) {
          const { docType, field } = CONFIG_DOC[key];
          const doc = docOf(docType);
          const stored = field === null ? doc?.engine : engineOf(doc)[field];
          if (stored !== undefined && stored !== null) core[key] = stored;
        } else {
          const scenes: Record<string, unknown> = {};
          for (const scene of queryScenesInCreationOrder(ctx.documents)) {
            const engine = engineOf(scene);
            scenes[scene.id] = Object.fromEntries(SCENE_KEYS.filter((sceneKey) => engine[sceneKey] !== undefined).map((sceneKey) => [sceneKey, engine[sceneKey]]));
          }
          core[key] = scenes;
        }
      }
      const system = docOf("module-settings")?.system;
      const modules: SettingsFile["modules"] = {};
      if (isRecord(system)) {
        const manifests = ctx.activeModuleManifests();
        for (const [moduleId, slice] of Object.entries(system)) {
          if (!isRecord(slice)) continue;
          modules[moduleId] = { version: manifests.find((manifest) => manifest.id === moduleId)?.version ?? null, values: { ...slice } };
        }
      }
      return buildSettingsFile("world", core, modules);
    },
    importFile: async (file) => {
      const plan = planImport(file, installedModules(), accepts);
      const edits: Edits = new Map();
      applyCore(plan.core, edits, plan.unused);
      applyModules(plan.modules, edits);
      // All or nothing: one change, so a refusal of any part of it stores none of the file.
      const saved = edits.size === 0 ? true : await ctx.commitIntent(opsOf(edits));
      if (saved === false) ctx.notify(ctx.t("ui.settingsImportFailed"), "error");
      // With the connection lost (`null`) the outcome is unknown, and the session reports that.
      return saved ? plan : null;
    },
    resetAll: async () => {
      const edits: Edits = new Map();
      resetKeys(ALL_KEYS, edits);
      resetModuleRows(undefined, edits);
      flush(edits);
    },
    resetSection: async (categoryId) => {
      const edits: Edits = new Map();
      if (categoryId.startsWith("module:")) resetModuleRows(categoryId.slice("module:".length), edits);
      else resetKeys(PAGE_KEYS[categoryId] ?? [], edits, shownSceneId?.());
      flush(edits);
    },
    canResetSection: (categoryId) => {
      if (categoryId.startsWith("module:")) return worldRows().some((row) => row.moduleId === categoryId.slice("module:".length));
      return categoryId in PAGE_KEYS;
    },
  };
}
