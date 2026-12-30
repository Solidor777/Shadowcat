import {
  getAssetMeta,
  listWorldBackups,
  canonicalizeCombo,
  parsePersisted,
  resolveDocRef,
  resolveViewedScene,
  TabToolRefusal,
  SETTINGS_SECTION_CONTRACT,
  type JsonSchema,
  type KeybindingsController,
  type PerformancePreset,
  type PerformanceSettings,
  type SheetRef,
  type TabToolRegistry,
  type UndoResult,
  type WireDocument,
} from "@shadowcat/core";
import {
  BACKUP_PANEL,
  BUILTIN_THEMES,
  colorThemeTokenNames,
  i18n,
  isValidLayoutName,
  parseSettingsFile,
  SettingsFileError,
  type SettingsFile,
  locales,
  MAX_NAMED_LAYOUTS,
  theme,
  viewAsCandidates,
  type AppContext,
  type BackupNavTarget,
  type CustomTheme,
  type PanelDockZone,
  type PanelPlacement,
  type PanelRect,
  type StageVision,
} from "@shadowcat/ui-kit";
import { setViewMode, toggleFavorite } from "@shadowcat/module-asset-browser";
import { PAGE_KEYS } from "@shadowcat/module-game-settings";
import { createUserSettingsTransfer, fieldAccepts, userPageIds, userSettingRows, writeUserSetting, type UserSettingRow } from "@shadowcat/module-settings";
import type { SnapMode } from "@shadowcat/render";
import { elementPicture, type PictureRequest } from "./elementPicture";

/** The panel that shows the world settings. */
const SETTINGS_PANEL = "game-settings:panel";
/** The panel that shows the person's own settings. */
const USER_SETTINGS_PANEL = "settings:panel";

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
  /** The level; `null` is the first one. */
  level?: string | null;
  /** What the GM looks at the scene as. */
  vision?: string;
  /** Whether the tokens of other levels show, faded. */
  other_levels?: boolean;
}

/** What `panel_set` takes. */
interface PanelFields {
  /** The panel. */
  panel: string;
  /** What to do with it. */
  state: string;
  /** The dock zone, with `docked`. */
  zone?: PanelDockZone;
  /** The frame or parts of it, with `floating`. */
  rect?: Record<string, unknown>;
  /** The zone's size, with `docked`. */
  size?: number;
  /** The group's fraction of the zone's height, with `docked`. */
  share?: number;
  /** Whether the bottom zone is folded, with `docked`. */
  collapsed?: boolean;
  /** The panel to become a tab beside, with `tab`. */
  beside?: string;
}

/** A custom theme as `preference_set` takes it. */
interface SentTheme {
  /** Its id; a saved theme of this id is replaced. */
  id?: unknown;
  /** Its name. */
  label?: unknown;
  /** The built-in theme it starts from. */
  base?: unknown;
  /** The colors it changes, by name. */
  tokens?: unknown;
}

/** A shortcut change as `preference_set` takes it. */
interface SentShortcut {
  /** The binding, as `tab_state` names it. */
  binding?: unknown;
  /** The keys, or `null` for none. */
  combo?: unknown;
}

/** A module setting change as `preference_set` takes it. */
interface SentSetting {
  /** The setting's id, as `tab_state` names it. */
  id?: unknown;
  /** Its new value. */
  value?: unknown;
}

/** A star change as `preference_set` takes it. */
interface SentStar {
  /** The asset. */
  asset?: unknown;
  /** Whether it is to be a favorite. */
  favorite?: unknown;
}

/** A checked star change. */
interface Star {
  /** The asset. */
  asset: string;
  /** Whether it is to be a favorite. */
  favorite: boolean;
}

/** What `audio_listen_as` takes. */
interface ListenAsFields {
  /** The token to listen as; absent or `null` for the usual place. */
  token?: string | null;
}

/** A key with its modifiers, in the order the bindings are stored in. The key is a
 * `KeyboardEvent.code` value in lower case, which is what a binding is compared with; a modifier's
 * own code is no key. Source: W3C "UI Events KeyboardEvent code Values". */
const COMBO =
  /^(ctrl\+)?(shift\+)?(alt\+)?(meta\+)?(key[a-z]|digit[0-9]|f([1-9]|1[0-9]|2[0-4])|numpad([0-9]|add|subtract|multiply|divide|decimal|enter|equal|comma)|arrow(up|down|left|right)|enter|escape|space|tab|backspace|delete|insert|home|end|pageup|pagedown|minus|equal|bracketleft|bracketright|backslash|semicolon|quote|comma|period|slash|backquote|intlbackslash|intlro|intlyen|contextmenu|printscreen|scrolllock|pause|capslock|numlock)$/;
/** The only color form a theme's color input takes. */
const COLOR = /^#[0-9a-f]{6}$/i;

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
 * settings, the person's own choices, sound, tours, undo and the badges on the stage. Each changes this tab only, except `undo`,
 * `redo` and `history` with `go_to`, which save to the server as the person's own undo does.
 * @param ctx The context the in-world UI runs on.
 * @param tools The tab's tool list.
 * @param toolIds The names of the canvas tools.
 * @param keybindings The session's keyboard shortcuts.
 * @returns Takes the tools out again.
 * @example
 * declare const ctx: AppContext;
 * declare const tools: TabToolRegistry;
 * declare const keybindings: KeybindingsController;
 * const withdraw = registerCoreTabTools(ctx, tools, () => ["select"], keybindings);
 */
export function registerCoreTabTools(
  ctx: AppContext,
  tools: TabToolRegistry,
  toolIds: () => string[],
  keybindings: Pick<KeybindingsController, "allBindings" | "rebind">,
): () => void {
  // The settings window's own export, import and reset.
  const settings = createUserSettingsTransfer(ctx, keybindings);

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

  /** Which panels show, and where.
   * @returns The open panels, the minimized ones, all there are and where each is.
   * @example
   * panels();
   */
  function panels() {
    const known = [...ctx.panels.metaMap.keys()];
    return {
      open: known.filter((id) => ctx.panels.isOpen(id)),
      minimized: [...ctx.panels.minimized],
      known,
      positions: Object.fromEntries(known.map((id) => [id, ctx.panels.position(id)])),
    };
  }

  /** Where `panel_set` is asked to put a panel.
   * @param fields The fields given.
   * @returns The placement, or `null` for a state that only opens or closes.
   * @example
   * readPlacement({ panel: "chat:panel", state: "minimized" });
   */
  function readPlacement(fields: PanelFields): PanelPlacement | null {
    const { state, zone, rect, size, share, collapsed, beside } = fields;
    if (rect !== undefined && state !== "floating") throw invalid("rect goes with floating.");
    if ([zone, size, share, collapsed].some((v) => v !== undefined) && state !== "docked") throw invalid("zone, size, share and collapsed go with docked.");
    if (beside !== undefined && state !== "tab") throw invalid("beside goes with tab.");
    if (state === "tab") {
      if (beside === undefined || beside === fields.panel) throw invalid("tab needs beside: another panel.");
      needPanel(beside);
      if (ctx.panels.position(beside).state !== "docked") throw invalid(`The panel ${beside} is not docked.`);
      return { state, beside };
    }
    if (state === "minimized") return { state };
    if (state === "floating") {
      const bad = Object.entries(rect ?? {}).some(([key, v]) => !["x", "y", "w", "h"].includes(key) || typeof v !== "number" || !Number.isFinite(v) || ((key === "w" || key === "h") && v <= 0));
      if (bad) throw invalid("rect is {x, y, w, h} in numbers, w and h above 0.");
      return { state, ...(rect ? { rect: rect as Partial<PanelRect> } : {}) };
    }
    if (state === "docked") {
      if (zone === undefined) throw invalid("docked needs a zone: left, right or bottom.");
      if (size !== undefined && size <= 0) throw invalid("size is above 0.");
      if (share !== undefined) {
        if (share <= 0 || share >= 1) throw invalid("share is above 0 and below 1.");
        // Docking into a zone makes a new group, so any other panel there is stacked with it.
        const at = ctx.panels.position(fields.panel);
        const own = at.state === "docked" && at.zone === zone ? at.tabs : [fields.panel];
        const stacked = [...ctx.panels.metaMap.keys()].some((id) => {
          const other = ctx.panels.position(id);
          return other.state === "docked" && other.zone === zone && !own.includes(id);
        });
        if (!stacked) throw invalid(`No panel is stacked with ${fields.panel} in the ${zone} zone, so it has all of it.`);
      }
      if (collapsed !== undefined && zone !== "bottom") throw invalid("Only the bottom zone folds.");
      return { state, zone, ...(size === undefined ? {} : { size }), ...(share === undefined ? {} : { share }), ...(collapsed === undefined ? {} : { collapsed }) };
    }
    return null;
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

  /** What the GM can look at the scene as.
   * @returns The vision chosen, the other-levels choice and the players to look through.
   * @example
   * view();
   */
  function view() {
    const { vision, otherLevels } = ctx.stageView;
    const see_as = viewAsCandidates(ctx.documents).map((user) => ({ vision: `as:${user}`, name: ctx.members.get(user) ?? null }));
    return { vision, other_levels: otherLevels, see_as };
  }

  /** The person's language, theme, shortcuts and module settings, as `preference_set` writes them.
   * @returns The current choices and what can be chosen.
   * @example
   * ownChoices();
   */
  function ownChoices() {
    return {
      language: { current: i18n.locale, available: locales() },
      theme: {
        current: theme.active,
        built_in: BUILTIN_THEMES.map((builtin) => builtin.id),
        custom: theme.customThemes,
        color_names: colorThemeTokenNames(),
      },
      shortcuts: keybindings.allBindings().map((b) => ({ binding: `${b.moduleId}:${b.bindingId}`, name: ctx.t(b.labelKey), combo: b.combo, default_combo: b.defaultCombo })),
      module_settings: userSettingRows(ctx.contributions).map((row) => ({
        id: row.id,
        module: row.moduleId,
        name: ctx.t(row.labelKey),
        value: row.transfer ? row.transfer.read() : row.field!.get(),
        ...(row.field?.kind === "select" ? { options: row.field.options.map((option) => option.value) } : {}),
      })),
    };
  }

  /** A theme of the person's own, with the id it is saved under. */
  interface NamedTheme {
    /** The theme's id. */
    id: string;
    /** The theme. */
    custom: CustomTheme;
  }

  /** The checked custom theme of `preference_set`'s `save_theme`.
   * @param sent What the caller sent.
   * @returns The theme and its id.
   * @example
   * readTheme({ id: "mine", label: "Mine", base: "slate-dark", tokens: {} });
   */
  function readTheme(sent: SentTheme): NamedTheme {
    const { id, label, base, tokens } = sent;
    if (typeof id !== "string" || !id || typeof label !== "string" || !label.trim()) throw invalid("save_theme needs an id and a label.");
    if (!BUILTIN_THEMES.some((builtin) => builtin.id === base)) throw invalid(`save_theme.base is one of: ${BUILTIN_THEMES.map((b) => b.id).join(", ")}.`);
    const names = new Set<string>(colorThemeTokenNames());
    const colors = typeof tokens === "object" && tokens !== null && !Array.isArray(tokens) ? Object.entries(tokens) : null;
    if (!colors || colors.some(([name, value]) => !names.has(name) || typeof value !== "string" || !COLOR.test(value))) {
      throw invalid("save_theme.tokens is color names from tab_state, each with a value like #1a2b3c.");
    }
    return { id, custom: { label: label.trim(), base: base as string, tokens: Object.fromEntries(colors) as CustomTheme["tokens"] } };
  }

  /** The checked change of `preference_set`'s `shortcut`.
   * @param sent What the caller sent.
   * @returns Applies it.
   * @example
   * readShortcut({ binding: "core:undo", combo: null });
   */
  function readShortcut(sent: SentShortcut): () => void {
    const bound = keybindings.allBindings().find((b) => `${b.moduleId}:${b.bindingId}` === sent.binding);
    if (!bound) throw missing(`There is no shortcut ${String(sent.binding)}. tab_state lists them.`);
    const combo = typeof sent.combo === "string" ? canonicalizeCombo(sent.combo) : sent.combo;
    // Canonicalizing drops no key, so two keys or none fail the pattern.
    if (combo !== null && (typeof combo !== "string" || !COMBO.test(combo))) {
      throw invalid('shortcut.combo is one key code with its modifiers, such as "ctrl+shift+keyk", "digit1" or "f2", or null for none.');
    }
    return () => keybindings.rebind(bound.moduleId, bound.bindingId, combo);
  }

  /** The checked change of `preference_set`'s `module_setting`.
   * @param sent What the caller sent.
   * @returns Applies it.
   * @example
   * readSetting({ id: "example:setting", value: true });
   */
  function readSetting(sent: SentSetting): () => void {
    const row: UserSettingRow | undefined = userSettingRows(ctx.contributions).find((r) => r.id === sent.id);
    if (!row) throw missing(`There is no module setting ${String(sent.id)}. tab_state lists them.`);
    const fits = row.transfer ? row.transfer.accepts(sent.value) : fieldAccepts(row.field!, sent.value);
    if (!fits) throw invalid(`The setting ${row.id} does not take that value.`);
    return () => writeUserSetting(row, sent.value);
  }

  /** The checked change of `preference_set`'s `asset_favorite`. Only a new star needs the asset
   * to exist, so the star of a deleted one can still be taken away.
   * @param sent What the caller sent.
   * @returns The asset and the state wanted.
   * @example
   * await readStar({ asset: "a1", favorite: true });
   */
  async function readStar(sent: SentStar): Promise<Star> {
    const { asset: id, favorite } = sent;
    if (typeof id !== "string" || typeof favorite !== "boolean") throw invalid("asset_favorite is {asset, favorite}, with favorite true or false.");
    if (favorite) await asset(id);
    return { asset: id, favorite };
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
      description: "What this browser tab shows and what can be set in it: scene, level, view, selections, panels, settings pages, speaker, preferences, language, theme, shortcuts, module settings, sound mix, tours and module problems.",
      fields: {},
      changes: false,
      run: () => ({
        viewed_scene: ctx.viewedSceneId,
        viewed_level: ctx.viewedLevel,
        transform: ctx.stageView.transform,
        ...(ctx.role === "gm" ? view() : {}),
        selections: selections(),
        speaker: speaker(),
        panels: panels(),
        layouts: ctx.panels.layouts.list(),
        settings_pages: { world: settingsPages(), mine: userPageIds(ctx.contributions, ctx.role, ctx.serverRole) },
        ...preferences(),
        ...ownChoices(),
        audio: mixer(),
        listening_as: ctx.audio.listeningAs,
        tours: ctx.tours.list().map((tour) => ({ tour: tour.id, name: ctx.t(tour.labelKey) })),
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
      name: "element_picture",
      description: "A picture of one panel or element of this tab, to see how it looks: give panel (a panel id) or selector (CSS). When a selector matches several, their list comes back instead; call again with match. The picture is redrawn from the page, so it can differ a little from the screen, and personal information is left out.",
      fields: { panel: text, selector: text, match: { type: "integer" } },
      changes: false,
      run: async (input) => {
        oneOf(input, ["panel", "selector"]);
        if (input.panel !== undefined) needPanel(input.panel as string);
        return await elementPicture(input as PictureRequest, [document, ...theme.secondaryDocuments()]);
      },
    },
    {
      name: "panel_set",
      description:
        'Opens, closes, brings forward, minimizes, floats or docks a panel, or puts it as a tab beside a docked one (tab, with beside). With floating, rect {x, y, w, h} moves and sizes it (give any of them). With docked, zone says where; size is the width of a side zone or the height of the bottom one; share (above 0, below 1) is the fraction of the zone its group takes from the panels stacked with it (a group never shows lower than 100 px); collapsed folds or unfolds the bottom zone. Lengths are CSS px. tab_state shows where each panel is, its tabs, share and fold. A place shows in the wide layout only: a narrow screen shows one panel at a time. Popping a panel out into its own window needs a click in the browser.',
      fields: {
        panel: text,
        state: { enum: ["open", "closed", "focused", "minimized", "floating", "docked", "tab"] },
        zone: { enum: ["left", "right", "bottom"] },
        rect: { type: "object" },
        size: num,
        share: num,
        collapsed: flag,
        beside: text,
      },
      required: ["panel", "state"],
      changes: true,
      run: (input) => {
        const fields = input as unknown as PanelFields;
        const { panel: id, state } = fields;
        if (!ctx.panels.metaMap.has(id)) throw missing(`There is no panel ${id}. The panels are: ${panels().known.join(", ")}.`);
        const placement = readPlacement(fields);
        if (placement) ctx.panels.place(id, placement);
        else if (state === "closed") ctx.panels.close(id);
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
      description: "Opens the world settings, or with window \"mine\" this person's own settings, at one page. tab_state lists the pages of both.",
      fields: { category: text, window: { enum: ["world", "mine"] } },
      required: ["category"],
      changes: true,
      run: ({ category, window }) => {
        const mine = window === "mine";
        const panel = mine ? USER_SETTINGS_PANEL : SETTINGS_PANEL;
        needPanel(panel);
        const pages = mine ? userPageIds(ctx.contributions, ctx.role, ctx.serverRole) : settingsPages();
        if (!pages.includes(category as string)) throw missing(`There is no settings page ${category as string}. The pages are: ${pages.join(", ")}.`);
        ctx.settingsNav.open(panel, category as string);
        ctx.panels.open(panel);
        return { panels: panels() };
      },
    },
    {
      name: "scene_view",
      description:
        'Changes what this tab looks at; players keep their view. scene null follows the world\'s active scene, level null the first level. vision is "all" (everything), "fog" (a preview of the players\' fog) or one of the see_as values of tab_state (that player\'s vision). other_levels true also shows the tokens of other levels, faded.',
      fields: { scene: textOrNull, level: textOrNull, vision: text, other_levels: flag },
      changes: true,
      run: (input) => {
        const { scene, level, vision, other_levels } = input as SceneViewFields;
        if (Object.keys(input).length === 0) throw invalid("Give a scene, a level, a vision or other_levels.");
        if (ctx.role !== "gm") throw new TabToolRefusal("forbidden", "Only the GM picks what is viewed.");
        if (typeof scene === "string") existing(scene, "scene");
        if (typeof level === "string") {
          // The scene the tab will show: `null` goes to the world's active one.
          const id = scene === undefined ? ctx.viewedSceneId : (scene ?? resolveViewedScene(ctx.documents, { gmViewedScene: null }));
          const engine = id === null ? undefined : (existing(id, "scene").engine as SceneLevels | undefined);
          if (!engine?.levels?.some((l) => l.id === level)) throw missing(`The scene has no level ${level}.`);
        }
        if (vision !== undefined && vision !== "all" && vision !== "fog" && !view().see_as.some((c) => c.vision === vision)) {
          throw missing(`There is no vision ${vision}. Use all, fog or a see_as value of tab_state.`);
        }
        if (scene !== undefined) ctx.setGmViewedScene(scene);
        if (level !== undefined) ctx.setViewedLevel(level);
        if (vision !== undefined) ctx.stageView.vision = vision as StageVision;
        if (other_levels !== undefined) ctx.stageView.otherLevels = other_levels;
        return { viewed_scene: ctx.viewedSceneId, viewed_level: ctx.viewedLevel, vision: ctx.stageView.vision, other_levels: ctx.stageView.otherLevels };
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
      description:
        "Changes this person's own choices: grid snapping, sharing the ruler, the performance settings (performance takes the fields tab_state shows under performance.current), the language, the theme, their own themes (save_theme {id, label, base, tokens} saves and picks one; delete_theme takes its id), the asset browser's view (asset_view grid or list) and its stars (asset_favorite {asset, favorite}), one keyboard shortcut (shortcut {binding, combo}; combo is the modifiers ctrl, shift, alt, meta and one key code, the browser's KeyboardEvent.code in lower case, such as \"ctrl+shift+keyk\", \"digit1\", \"f2\" or \"arrowup\", or null for none) and one module setting (module_setting {id, value}; a value with fields may hold any of those tab_state shows; the 3D dice look is {color, labelColor, material}, colors as #rrggbb or \"\" for automatic, material plastic, metal or glass).",
      fields: {
        snap_mode: { enum: ["center", "vertex", "edge"] },
        share_ruler: flag,
        performance_preset: { enum: ["auto", "mobile", "balanced", "quality", "custom"] },
        performance: { type: "object" },
        show_stats: flag,
        language: text,
        theme: text,
        save_theme: { type: "object" },
        delete_theme: text,
        shortcut: { type: "object" },
        module_setting: { type: "object" },
        asset_view: { enum: ["grid", "list"] },
        asset_favorite: { type: "object" },
      },
      changes: true,
      run: async (input) => {
        const patch = input.performance as Partial<PerformanceSettings> | undefined;
        if (patch) {
          // The stored form's own reader drops what is no setting or out of range.
          const read = parsePersisted(JSON.stringify({ preset: "custom", overrides: patch })).overrides as Record<string, unknown>;
          const bad = Object.entries(patch).find(([key, value]) => JSON.stringify(read[key]) !== JSON.stringify(value));
          if (bad) throw invalid(`${bad[0]} is no performance setting, or the value does not fit it.`);
        }
        // Everything is checked before anything changes, so a refused call leaves no half.
        const saved = input.save_theme === undefined ? undefined : readTheme(input.save_theme as SentTheme);
        const dropped = input.delete_theme as string | undefined;
        if (dropped !== undefined && !Object.hasOwn(theme.customThemes, dropped)) throw missing(`There is no theme of your own ${dropped}.`);
        const picked = input.theme as string | undefined;
        if (picked !== undefined) {
          const own = Object.keys(theme.customThemes).filter((id) => id !== dropped);
          if (saved) own.push(saved.id);
          const themes = [...BUILTIN_THEMES.map((b) => b.id), ...own.map((id) => `custom:${id}`)];
          if (!themes.includes(picked)) throw missing(`There is no theme ${picked}. The themes are: ${themes.join(", ")}.`);
        }
        const language = input.language as string | undefined;
        if (language !== undefined && !locales().includes(language)) throw missing(`There is no language ${language}. The languages are: ${locales().join(", ")}.`);
        const shortcut = input.shortcut === undefined ? undefined : readShortcut(input.shortcut as SentShortcut);
        const setting = input.module_setting === undefined ? undefined : readSetting(input.module_setting as SentSetting);
        const star = input.asset_favorite === undefined ? undefined : await readStar(input.asset_favorite as SentStar);
        if (dropped !== undefined) theme.deleteCustom(dropped);
        if (saved) {
          theme.saveCustom(saved.id, saved.custom);
          theme.setActive(`custom:${saved.id}`);
        }
        if (picked !== undefined) theme.setActive(picked);
        if (language !== undefined) i18n.setLocale(language);
        shortcut?.();
        setting?.();
        if (input.snap_mode !== undefined) ctx.snapModePreference.set(input.snap_mode as SnapMode);
        if (input.share_ruler !== undefined) ctx.shareRuler.set(input.share_ruler as boolean);
        if (input.performance_preset !== undefined) ctx.performance.setPreset(input.performance_preset as PerformancePreset);
        if (patch) ctx.performance.set(patch);
        if (input.show_stats !== undefined) ctx.performance.setShowStats(input.show_stats as boolean);
        if (input.asset_view !== undefined) await setViewMode(input.asset_view as "grid" | "list");
        if (star) await toggleFavorite(star.asset, star.favorite);
        return { ...preferences(), ...ownChoices() };
      },
    },
    {
      name: "settings_export",
      description: "This person's settings as the file the settings window's Export saves.",
      fields: {},
      changes: false,
      run: () => settings.exportFile(),
    },
    {
      name: "settings_import",
      description: "Imports a settings file (file, as settings_export answers it) as the settings window's Import does: only what it holds is replaced, and the tab then reloads. The answer says what was applied, kept unused and skipped.",
      fields: { file: { type: "object" } },
      required: ["file"],
      changes: true,
      run: async (input) => {
        let file: SettingsFile;
        try {
          file = parseSettingsFile(JSON.stringify(input.file), "user");
        } catch (error) {
          if (!(error instanceof SettingsFileError)) throw error;
          throw invalid("file is no settings file of a person, as settings_export answers one.");
        }
        const plan = await settings.importFile(file);
        // After the answer has gone out: every module reads the imported values on load.
        setTimeout(() => window.location.reload(), 0);
        return plan;
      },
    },
    {
      name: "settings_reset",
      description: "Returns this person's settings to their defaults, as the settings window's Reset does: all of them (page \"all\"), or one page's (a page of settings_pages.mine in tab_state).",
      fields: { page: text },
      required: ["page"],
      changes: true,
      run: async (input) => {
        const page = input.page as string;
        if (page === "all") await settings.resetAll();
        else {
          const pages = userPageIds(ctx.contributions, ctx.role, ctx.serverRole).filter((id) => settings.canResetSection(id));
          if (!pages.includes(page)) throw missing(`There is no page ${page} to reset. The pages are: all, ${pages.join(", ")}.`);
          await settings.resetSection(page);
        }
        return { ...preferences(), ...ownChoices() };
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
      name: "tour_replay",
      description: "Replays one of the guided tours in this tab. tab_state lists them.",
      fields: { tour: text },
      required: ["tour"],
      changes: true,
      run: ({ tour }) => {
        const known = ctx.tours.list().map((t) => t.id);
        if (!known.includes(tour as string)) throw missing(`There is no tour ${tour as string}. The tours are: ${known.join(", ")}.`);
        if (!ctx.tours.replay(tour as string)) throw new TabToolRefusal("impossible", "None of the tour's steps is on screen.");
        return { tour };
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
      description: "Puts back the newest change the person made in this tab, as their own undo does. It never takes a change an agent made through other tools; change_undo takes back those of the agent's key.",
      fields: {},
      changes: true,
      run: async () => outcome(await ctx.undo.undo()),
    },
    {
      name: "redo",
      description: "Does again the newest change undone in this tab, as the person's own redo does. It never takes a change an agent made through other tools; change_redo does those of the agent's key again.",
      fields: {},
      changes: true,
      run: async () => outcome(await ctx.undo.redo()),
    },
    {
      name: "history",
      description: "The changes the person made in this tab that can be undone, oldest first, and how many are applied. With go_to it first undoes or redoes until that many are applied. It never lists a change an agent made through other tools; change_undo and change_redo step through those of the agent's key.",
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
  // The built-in command the server passes to a tab; the server has checked its input.
  withdraw.push(
    tools.answer("audio_listen_as", (input) => {
      ctx.audio.listenAs((input as ListenAsFields).token ?? null);
      return null;
    }),
  );
  return () => withdraw.forEach((dispose) => dispose());
}
