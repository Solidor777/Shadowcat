import {
  getAssetMeta,
  listWorldBackups,
  parsePersisted,
  resolveDocRef,
  TabToolRefusal,
  SETTINGS_SECTION_CONTRACT,
  type JsonSchema,
  type PerformancePreset,
  type PerformanceSettings,
  type SheetRef,
  type TabToolRegistry,
  type UndoResult,
  type WireDocument,
} from "@shadowcat/core";
import { BACKUP_PANEL, isValidLayoutName, MAX_NAMED_LAYOUTS, type AppContext, type BackupNavTarget } from "@shadowcat/ui-kit";
import { PAGE_KEYS } from "@shadowcat/module-game-settings";
import type { SnapMode } from "@shadowcat/render";

/** The panel that shows the world settings. */
const SETTINGS_PANEL = "game-settings:panel";

/** The fields a tool was called with, checked against its schema. */
type Fields = Record<string, unknown>;

/** One tool, before its input check is put around it. */
interface CoreTool {
  /** The name an agent calls it by. */
  name: string;
  /** What it does, for the program that reads the tool list. */
  description: string;
  /** The schema of each field, by name; no other field is taken. */
  fields: Record<string, JsonSchema>;
  /** The fields that must be there. */
  required?: string[];
  /** Whether it changes or shows something. */
  changes: boolean;
  /** Does it, with fields that fit the schema. */
  run: (input: Fields) => unknown;
}

/** The parts of a field's schema that are checked. */
interface SchemaShape {
  /** The kind, or the kinds, the value may be. */
  type?: string | string[];
  /** The only values allowed. */
  enum?: unknown[];
  /** The schema of each item of a list. */
  items?: JsonSchema;
}

/** What `scene_view` takes. */
interface SceneViewFields {
  /** The scene; `null` follows the active one. */
  scene?: string | null;
  /** The level; `null` is the ground. */
  level?: string | null;
}

/** The part of a scene's body that lists its levels. */
interface SceneLevels {
  /** The scene's levels. */
  levels?: Level[];
}

/** One level of a scene. */
interface Level {
  /** The level's id. */
  id: string;
}

/** What `selection_set` takes. */
interface SelectionFields {
  /** The tokens to select. */
  tokens?: string[];
  /** The actor to select; `null` selects none. */
  actor?: string | null;
  /** The scene to select; `null` selects none. */
  scene?: string | null;
}

/** What `speaker_set` takes. */
interface SpeakerFields {
  /** The actor to speak as. */
  actor?: string | null;
  /** The token to speak as. */
  token?: string | null;
  /** The actor used when neither is picked. */
  default_actor?: string | null;
}

/** The `patch` of `mixer_set`, as the caller sent it. */
interface SentPatch {
  /** The volume. */
  gain?: unknown;
  /** Whether it is silent. */
  muted?: unknown;
}

/** The `patch` of `mixer_set` once checked; only a sound's volume can be `null`. */
interface MixPatch<Gain> {
  /** The volume. */
  gain?: Gain;
  /** Whether it is silent. */
  muted?: boolean;
}

/** A string field. */
const text: JsonSchema = { type: "string" };
/** A string field that `null` clears. */
const textOrNull: JsonSchema = { type: ["string", "null"] };
/** A number field. */
const num: JsonSchema = { type: "number" };
/** A yes-or-no field. */
const flag: JsonSchema = { type: "boolean" };

/** The refusal of input that says nothing usable.
 * @param detail What is wrong with it.
 * @returns The refusal to throw.
 * @example
 * invalid("Give one of them.");
 */
function invalid(detail: string): TabToolRefusal {
  return new TabToolRefusal("invalid", detail);
}

/** The refusal of a name that stands for nothing.
 * @param detail What is missing.
 * @returns The refusal to throw.
 * @example
 * missing("There is no such scene.");
 */
function missing(detail: string): TabToolRefusal {
  return new TabToolRefusal("not_found", detail);
}

/** Whether `value` fits `schema`, as far as the schemas of these tools go: `type`, `enum` and
 * `items`.
 * @param schema The field's schema.
 * @param value The value given.
 * @returns Whether it fits.
 * @example
 * fits({ type: "string" }, "a");
 */
function fits(schema: JsonSchema, value: unknown): boolean {
  const s = schema as SchemaShape;
  if (s.enum) return s.enum.includes(value);
  if (s.type === undefined) return true;
  const kind = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  const allowed = Array.isArray(s.type) ? s.type : [s.type];
  if (kind === "number" && allowed.includes("integer")) return Number.isInteger(value);
  if (!allowed.includes(kind) || (kind === "number" && !Number.isFinite(value))) return false;
  const items = s.items;
  return kind !== "array" || !items || (value as unknown[]).every((v) => fits(items, v));
}

/** The input of a call, checked: the server passes on what the caller sent, unchecked.
 * @param tool The tool called.
 * @param input What the caller sent.
 * @returns The fields.
 * @example
 * checked({ name: "a", description: "", fields: {}, changes: false, run: () => null }, {});
 */
function checked(tool: CoreTool, input: unknown): Fields {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw invalid("The input is not an object.");
  const fields = input as Fields;
  for (const [key, value] of Object.entries(fields)) {
    if (!Object.hasOwn(tool.fields, key)) throw invalid(`${tool.name} takes no field ${key}.`);
    if (!fits(tool.fields[key], value)) throw invalid(`The field ${key} has the wrong kind of value.`);
  }
  const absent = (tool.required ?? []).find((key) => !Object.hasOwn(fields, key));
  if (absent !== undefined) throw invalid(`The field ${absent} is missing.`);
  return fields;
}

/** The one field of a call that takes exactly one of several.
 * @param fields The fields given.
 * @param forms The names to choose among.
 * @returns The name that is there.
 * @example
 * oneOf({ token: "t" }, ["token", "fit"]);
 */
function oneOf(fields: Fields, forms: readonly string[]): string {
  const given = forms.filter((form) => Object.hasOwn(fields, form));
  if (given.length !== 1) throw invalid(`Give exactly one of: ${forms.join(", ")}.`);
  return given[0];
}

/** Registers the tools a tab offers for what the person at it can do: panels, scene, selection,
 * settings, sound, undo and the badges on the stage. Each changes this tab only, except `undo`,
 * `redo` and `history` with `go_to`, which save to the server as the person's own undo does.
 * @param ctx The context the in-world UI runs on.
 * @param tools The tab's tool list.
 * @param toolIds The names of the canvas tools.
 * @returns Takes the tools out again.
 * @example
 * declare const ctx: AppContext;
 * declare const tools: TabToolRegistry;
 * const withdraw = registerCoreTabTools(ctx, tools, () => ["select"]);
 */
export function registerCoreTabTools(ctx: AppContext, tools: TabToolRegistry, toolIds: () => string[]): () => void {
  /** The document `id`, which has to be of the type `docType`.
   * @param id The id given.
   * @param docType The type it has to be.
   * @returns The document.
   * @example
   * existing("s1", "scene");
   */
  function existing(id: string, docType: string): WireDocument {
    const doc = ctx.documents.get(id);
    if (!doc || doc.doc_type !== docType) throw missing(`There is no ${docType} ${id}.`);
    return doc;
  }

  /** The token `id` on the viewed scene.
   * @param id The id given.
   * @returns The token.
   * @example
   * viewedToken("t1");
   */
  function viewedToken(id: string): WireDocument {
    const token = existing(id, "token");
    if (token.parent_id !== ctx.viewedSceneId) throw missing(`The token ${id} is not on the viewed scene.`);
    return token;
  }

  /** Which panels show.
   * @returns The open panels, the minimized ones and all there are.
   * @example
   * panels();
   */
  function panels() {
    const known = [...ctx.panels.metaMap.keys()];
    return { open: known.filter((id) => ctx.panels.isOpen(id)), minimized: [...ctx.panels.minimized], known };
  }

  /** What is selected.
   * @returns The tokens, the actor and the scene.
   * @example
   * selections();
   */
  function selections() {
    return { tokens: [...ctx.tokenSelection.ids], actor: ctx.actorSelection.selectedId, scene: ctx.sceneSelection.configureSceneId };
  }

  /** Who the person speaks as.
   * @returns The actor, the token and the default actor.
   * @example
   * speaker();
   */
  function speaker() {
    return { actor: ctx.speakAs.actorId || null, token: ctx.speakAsToken.tokenId, default_actor: ctx.defaultActor.get() };
  }

  /** The preferences `preference_set` writes.
   * @returns Their values.
   * @example
   * preferences();
   */
  function preferences() {
    const { current, preset, showStats } = ctx.performance;
    return { snap_mode: ctx.snapModePreference.mode, share_ruler: ctx.shareRuler.enabled, performance: { current, preset, show_stats: showStats } };
  }

  /** The sound mix.
   * @returns The channels, the changed sounds and the recent ones.
   * @example
   * mixer();
   */
  function mixer() {
    return { channels: ctx.audio.channels, sounds: ctx.audio.sounds, recent: ctx.audio.recent, recent_size: ctx.audio.recentSize };
  }

  /** The asset `id`; the server is asked, since the tab holds no list of them.
   * @param id The id given.
   * @returns The asset.
   * @example
   * await asset("a1");
   */
  async function asset(id: string) {
    return await getAssetMeta(id).catch(() => {
      throw missing(`There is no asset ${id}.`);
    });
  }

  /** The outcome of an undo, a redo or a jump, as an answer or a refusal.
   * @param result What the undo stack said.
   * @returns The outcome, when it happened.
   * @example
   * outcome({ ok: false, reason: "paused", detail: null, item: null, warnings: [] });
   */
  function outcome(result: UndoResult): UndoResult {
    if (result.ok) return result;
    if (result.reason === "empty") throw invalid("There is nothing left to undo or redo.");
    throw new TabToolRefusal(result.reason, result.detail);
  }

  /** The pages of the world settings: the built-in ones and one per module that adds its own.
   * @returns Their ids.
   * @example
   * settingsPages();
   */
  function settingsPages(): string[] {
    const builtin = Object.keys(PAGE_KEYS);
    const own = ctx.contributions
      .entriesFor(SETTINGS_SECTION_CONTRACT)
      .filter(({ contribution }) => contribution.settingsSection?.scope === "world")
      .filter(({ contribution }) => !builtin.includes(contribution.settingsSection?.category ?? ""))
      .map(({ module }) => `module:${module ?? ""}`);
    return [...new Set([...builtin, ...own])];
  }

  /** Refuses a panel this person does not have.
   * @param id The panel's id.
   * @example
   * needPanel("chat:panel");
   */
  function needPanel(id: string): void {
    if (!ctx.panels.metaMap.has(id)) throw new TabToolRefusal("forbidden", `You have no panel ${id}.`);
  }

  const core: CoreTool[] = [
    {
      name: "tab_state",
      description: "What this browser tab shows: scene, level, view, selections, panels, speaker, preferences, sound mix and module problems.",
      fields: {},
      changes: false,
      run: () => ({
        viewed_scene: ctx.viewedSceneId,
        viewed_level: ctx.viewedLevel,
        transform: ctx.stageView.transform,
        selections: selections(),
        speaker: speaker(),
        panels: panels(),
        layouts: ctx.panels.layouts.list(),
        ...preferences(),
        audio: mixer(),
        module_status: Object.fromEntries(ctx.moduleStatus),
      }),
    },
    {
      name: "token_badges",
      description: "The badges drawn on a token of the viewed scene: its conditions, then its elevation.",
      fields: { token: text },
      required: ["token"],
      changes: false,
      run: ({ token }) => {
        const badges = ctx.scene.tokenBadges(token as string);
        if (badges === null) throw missing(`The stage does not show a token ${token as string}.`);
        return { badges };
      },
    },
    {
      name: "sheet_open",
      description: "Opens a sheet: give docId (with embeddedPath for one thing inside it) or tokenId.",
      fields: { docId: text, embeddedPath: text, tokenId: text },
      changes: true,
      run: (input) => {
        oneOf(input, ["docId", "tokenId"]);
        const ref = input as unknown as SheetRef;
        if (!resolveDocRef(ref, ctx.documents)) throw missing("There is nothing to open a sheet of.");
        ctx.openDocument(ref);
        return { panels: panels() };
      },
    },
    {
      name: "panel_set",
      description: "Opens, closes or brings forward a panel. tab_state lists the panels.",
      fields: { panel: text, state: { enum: ["open", "closed", "focused"] } },
      required: ["panel", "state"],
      changes: true,
      run: ({ panel, state }) => {
        const id = panel as string;
        if (!ctx.panels.metaMap.has(id)) throw missing(`There is no panel ${id}. The panels are: ${panels().known.join(", ")}.`);
        if (state === "closed") ctx.panels.close(id);
        else ctx.panels.open(id);
        if (state === "focused") ctx.panels.focus(id);
        return { panels: panels() };
      },
    },
    {
      name: "panel_layout",
      description: "Saves the arrangement of panels under a name, loads or removes a saved one, or resets it.",
      fields: { action: { enum: ["save", "load", "remove", "reset"] }, name: text },
      required: ["action"],
      changes: true,
      run: ({ action, name }) => {
        const { layouts } = ctx.panels;
        if (action === "reset") {
          ctx.panels.resetLayout();
          return { panels: panels(), layouts: layouts.list() };
        }
        if (typeof name !== "string") throw invalid("The field name is missing.");
        if (action === "save") {
          if (!isValidLayoutName(name)) throw invalid("That is not a name for a layout.");
          layouts.save(name);
          if (!layouts.list().includes(name.trim())) throw new TabToolRefusal("impossible", `No more than ${MAX_NAMED_LAYOUTS} layouts are kept.`);
        } else {
          if (!layouts.list().includes(name)) throw missing(`There is no saved layout ${name}. The saved ones are: ${layouts.list().join(", ")}.`);
          if (action === "load") layouts.load(name);
          else layouts.remove(name);
        }
        return { panels: panels(), layouts: layouts.list() };
      },
    },
    {
      name: "settings_open",
      description: "Opens the world settings at one page.",
      fields: { category: text },
      required: ["category"],
      changes: true,
      run: ({ category }) => {
        needPanel(SETTINGS_PANEL);
        const pages = settingsPages();
        if (!pages.includes(category as string)) throw missing(`There is no settings page ${category as string}. The pages are: ${pages.join(", ")}.`);
        ctx.settingsNav.open(SETTINGS_PANEL, category as string);
        ctx.panels.open(SETTINGS_PANEL);
        return { panels: panels() };
      },
    },
    {
      name: "scene_view",
      description: "Changes the scene and level this tab looks at; players keep their view. scene null follows the world's active scene, level null the ground.",
      fields: { scene: textOrNull, level: textOrNull },
      changes: true,
      run: (input) => {
        const { scene, level } = input as SceneViewFields;
        if (scene === undefined && level === undefined) throw invalid("Give a scene, a level or both.");
        if (ctx.role !== "gm") throw new TabToolRefusal("forbidden", "Only the GM picks the viewed scene and level.");
        if (typeof scene === "string") existing(scene, "scene");
        if (typeof level === "string") {
          const id = scene ?? ctx.viewedSceneId;
          const engine = id === null ? undefined : (existing(id, "scene").engine as SceneLevels | undefined);
          if (!engine?.levels?.some((l) => l.id === level)) throw missing(`The scene has no level ${level}.`);
        }
        if (scene !== undefined) ctx.setGmViewedScene(scene);
        if (level !== undefined) ctx.setViewedLevel(level);
        return { viewed_scene: ctx.viewedSceneId, viewed_level: ctx.viewedLevel };
      },
    },
    {
      name: "stage_pan",
      description: "Moves the view of the stage: to a point (x and y), to a token, or to fit everything visible (fit true).",
      fields: { x: num, y: num, token: text, fit: flag },
      changes: true,
      run: (input) => {
        // At once, not tweened: the answer tells where the view is now, and a hidden tab draws no
        // tween frames.
        const now = { durationMs: 0 };
        const form = oneOf(input, ["x", "token", "fit"]);
        if (form === "x") {
          if (input.y === undefined) throw invalid("The field y is missing.");
          ctx.scene.panToPoint(input.x as number, input.y as number, now);
        } else if (input.y !== undefined) {
          throw invalid("y goes with x.");
        } else if (form === "token") {
          viewedToken(input.token as string);
          ctx.scene.panToToken(input.token as string, now);
        } else {
          if (input.fit !== true) throw invalid("fit can only be true.");
          ctx.scene.fitToVisible();
        }
        return { transform: ctx.stageView.transform };
      },
    },
    {
      name: "stage_tool",
      description: "Picks the tool of the stage.",
      fields: { tool: text },
      required: ["tool"],
      changes: true,
      run: ({ tool }) => {
        const id = tool as string;
        if (!toolIds().includes(id)) throw missing(`There is no tool ${id}. The tools are: ${toolIds().join(", ")}.`);
        if (!ctx.scene.requestTool(id)) throw new TabToolRefusal("forbidden", `You cannot use the tool ${id} here.`);
        return { tool: id };
      },
    },
    {
      name: "selection_set",
      description: "Selects tokens of the viewed scene, an actor or a scene; an empty list or null selects nothing.",
      fields: { tokens: { type: "array", items: text }, actor: textOrNull, scene: textOrNull },
      changes: true,
      run: (input) => {
        const { tokens, actor, scene } = input as SelectionFields;
        tokens?.forEach(viewedToken);
        if (actor) existing(actor, "actor");
        if (scene) existing(scene, "scene");
        if (tokens !== undefined) ctx.tokenSelection.set(tokens);
        if (actor !== undefined) ctx.actorSelection.select(actor);
        if (scene !== undefined) ctx.sceneSelection.select(scene);
        return { selections: selections() };
      },
    },
    {
      name: "speaker_set",
      description: "Sets who chat messages speak as: an actor, a token of the viewed scene, and the actor used by default; null clears.",
      fields: { actor: textOrNull, token: textOrNull, default_actor: textOrNull },
      changes: true,
      run: (input) => {
        const { actor, token, default_actor } = input as SpeakerFields;
        if (actor) existing(actor, "actor");
        if (token) viewedToken(token);
        if (default_actor) existing(default_actor, "actor");
        if (actor !== undefined) ctx.speakAs.actorId = actor ?? "";
        if (token !== undefined) ctx.speakAsToken.select(token);
        if (default_actor !== undefined) ctx.defaultActor.set(default_actor);
        return { speaker: speaker() };
      },
    },
    {
      name: "preference_set",
      description: "Changes this person's own choices: grid snapping, sharing the ruler and the performance settings. performance takes the fields tab_state shows under performance.current.",
      fields: {
        snap_mode: { enum: ["center", "vertex", "edge"] },
        share_ruler: flag,
        performance_preset: { enum: ["auto", "mobile", "balanced", "quality", "custom"] },
        performance: { type: "object" },
        show_stats: flag,
      },
      changes: true,
      run: (input) => {
        const patch = input.performance as Partial<PerformanceSettings> | undefined;
        if (patch) {
          // The stored form's own reader drops what is no setting or out of range.
          const read = parsePersisted(JSON.stringify({ preset: "custom", overrides: patch })).overrides as Record<string, unknown>;
          const bad = Object.entries(patch).find(([key, value]) => JSON.stringify(read[key]) !== JSON.stringify(value));
          if (bad) throw invalid(`${bad[0]} is no performance setting, or the value does not fit it.`);
        }
        if (input.snap_mode !== undefined) ctx.snapModePreference.set(input.snap_mode as SnapMode);
        if (input.share_ruler !== undefined) ctx.shareRuler.set(input.share_ruler as boolean);
        if (input.performance_preset !== undefined) ctx.performance.setPreset(input.performance_preset as PerformancePreset);
        if (patch) ctx.performance.set(patch);
        if (input.show_stats !== undefined) ctx.performance.setShowStats(input.show_stats as boolean);
        return preferences();
      },
    },
    {
      name: "mixer_set",
      description: "Changes this person's sound mix: a channel (channel and patch), one sound (asset and patch) or how many recent sounds are kept (recent_size). patch is {gain, muted}.",
      fields: { channel: text, asset: text, patch: { type: "object" }, recent_size: { type: "integer" } },
      changes: true,
      run: async (input) => {
        const form = oneOf(input, ["channel", "asset", "recent_size"]);
        if (form === "recent_size") {
          ctx.audio.setRecentSize(input.recent_size as number);
          return { audio: mixer() };
        }
        const patch = input.patch as SentPatch | undefined;
        const gainFits = (g: unknown) => g === undefined || (typeof g === "number" && Number.isFinite(g)) || (g === null && form === "asset");
        if (!patch || Object.keys(patch).some((k) => k !== "gain" && k !== "muted") || !gainFits(patch.gain) || !["undefined", "boolean"].includes(typeof patch.muted)) {
          throw invalid("patch is {gain: number, muted: boolean}; a sound's gain can be null.");
        }
        if (form === "asset") {
          await asset(input.asset as string);
          ctx.audio.setSound(input.asset as string, patch as MixPatch<number | null>);
        } else {
          const channels = Object.keys(ctx.audio.channels);
          const channel = input.channel as keyof typeof ctx.audio.channels;
          if (!channels.includes(channel)) throw missing(`There is no channel ${channel}. The channels are: ${channels.join(", ")}.`);
          ctx.audio.setChannel(channel, patch as MixPatch<number>);
        }
        return { audio: mixer() };
      },
    },
    {
      name: "sound_preview",
      description: "Plays an audio asset once in this tab, for this person alone.",
      fields: { asset: text },
      required: ["asset"],
      changes: true,
      run: async (input) => {
        const id = input.asset as string;
        const found = await asset(id);
        if (!found.content_type.startsWith("audio/")) throw invalid(`The asset ${id} is no sound.`);
        ctx.audio.playOneShot(id, { preview: true });
        return { asset: id };
      },
    },
    {
      name: "world_leave",
      description: "Leaves this world in this tab. The tab's tools are gone afterwards.",
      fields: {},
      changes: true,
      run: () => {
        // After the answer has gone out: leaving closes the socket that carries it.
        setTimeout(() => ctx.leaveWorld(), 0);
        return { left: true };
      },
    },
    {
      name: "backup_browse",
      description: "Opens the backup browser on one document's saved versions (document), the saved copies holding one type (doc_type), or the backups of the world or its settings (scope).",
      fields: { document: text, doc_type: text, scope: { enum: ["world", "settings"] } },
      changes: true,
      run: async (input) => {
        const form = oneOf(input, ["document", "doc_type", "scope"]);
        needPanel(BACKUP_PANEL);
        let target: BackupNavTarget;
        if (form === "scope") {
          target = { scope: input.scope as "world" | "settings" };
        } else if (form === "doc_type") {
          const docType = input.doc_type as string;
          if (ctx.documents.query(docType).length === 0 && (await listWorldBackups(ctx.world, { doc_type: docType, limit: 1 })).rows.length === 0) {
            throw missing(`There is no document of the type ${docType}, now or in a backup.`);
          }
          target = { docType };
        } else {
          const id = input.document as string;
          const doc = ctx.documents.get(id);
          if (!doc && (await listWorldBackups(ctx.world, { document: id, limit: 1 })).rows.length === 0) {
            throw missing(`There is no document ${id}, now or in a backup.`);
          }
          target = { document: id, name: doc?.name ?? null };
        }
        ctx.backupNav.open(target);
        ctx.panels.open(BACKUP_PANEL);
        return { panels: panels() };
      },
    },
    {
      name: "undo",
      description: "Puts your newest change back, as your own undo does.",
      fields: {},
      changes: true,
      run: async () => outcome(await ctx.undo.undo()),
    },
    {
      name: "redo",
      description: "Does your newest undone change again.",
      fields: {},
      changes: true,
      run: async () => outcome(await ctx.undo.redo()),
    },
    {
      name: "history",
      description: "Your changes that can be undone, oldest first, and how many are applied. With go_to it first undoes or redoes until that many are applied.",
      fields: { go_to: { type: "integer" } },
      changes: true,
      run: async (input) => {
        const to = input.go_to as number | undefined;
        if (to !== undefined) {
          if (to < 0 || to > ctx.undo.history.items.length) throw invalid(`go_to is from 0 to ${ctx.undo.history.items.length}.`);
          if (to !== ctx.undo.history.current) outcome(await ctx.undo.jump(to));
        }
        return { items: ctx.undo.history.items, current: ctx.undo.history.current };
      },
    },
  ];

  const withdraw = core.map((tool) =>
    tools.register("core", {
      name: tool.name,
      description: tool.description,
      input: { type: "object", properties: tool.fields, required: tool.required ?? [], additionalProperties: false },
      changes: tool.changes,
      handler: async (input) => await tool.run(checked(tool, input)),
    }),
  );
  return () => withdraw.forEach((dispose) => dispose());
}
