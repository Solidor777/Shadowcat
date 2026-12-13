// The framework-neutral UI contribution registry: modules contribute opaque
// component handles into named string-contract "surfaces"; a host (e.g. the
// Svelte <Surface> adapter) renders them. Same subscribe/snapshot reactivity as
// DocumentStore — no framework runtime here; `component` is opaque to core.

import type { ChatMessageEngine } from "./chat-docs";
import { TOUR_CONTRACT, isTourAnchorId, validateTourMeta } from "./tour";
import type { TourMeta } from "./tour";
import type { WireDocument } from "./wire";
import type { WorldRole } from "@shadowcat/types";

/** One provider or many for a surface contract. `"singleton"` enforcement (a collision demotes
 * every losing claimant rather than aborting it) lives on the consumer, `ContractProvide.cardinality`
 * — see that field's own doc comment for the enforcing citation; not restated here. */
export type Cardinality = "singleton" | "multi";

/** Dock zone a panel targets under the panel-manager host. The three-member set is the
 * enforcement boundary itself: `placeByPlacement`
 * switches on `DefaultPlacement`'s `kind` and, for `"docked"`, places directly into
 * `l.expanded.zones[zone]` — no zone outside this union is representable in the layout tree. The
 * drop-target policy (`classifyDrop`) independently confirms the
 * boundary: it vetoes any container-edge drop targeting `"top"`, because
 * `"top"` is not, and never will be, a `ZoneId`. */
export type ZoneId = "right" | "bottom" | "left";

/** Where a panel starts when its module first contributes it.
 * Absent `defaultPlacement` on a `PanelMeta` means launcher-only (closed). */
export type DefaultPlacement =
  | {
      /** Starts docked into a `ZoneId`. */
      kind: "docked";
      /** The dock zone to start docked into. */
      zone: ZoneId;
      /** Ascending sort key among panels docked in the same zone; default 0. A group's own
       * position among the zone's groups is the lowest `order` of its panels. */
      order?: number;
      /** Id of the dock group, within the zone, the panel's tab joins. Panels sharing a `group`
       * share one tab strip; different groups in a zone stack top to bottom. Absent joins the
       * zone's `"main"` group. */
      group?: string;
      /** Registers the panel and lists it in the launcher but leaves it out of the default
       * layout; opening it then places it at this placement. `true` leaves it out for every role;
       * a role list leaves it out only for those roles and places it by default for the rest.
       * The panel manager resolves a role list against the session's role before it builds the
       * default layout, so layout code sees a plain boolean. */
      startClosed?: boolean | readonly WorldRole[];
    }
  | {
      /** Starts minimized (chip in the panel-dock strip, not rendered). */
      kind: "minimized";
    }
  | {
      /** Starts floating (its own window/overlay, not docked to a zone). */
      kind: "floating";
      /** The window's starting size in CSS px. Absent opens it at the panel manager's own
       * default size. The panel manager clamps it to fit its container with a 16px margin. */
      size?: PanelSize;
    };

/** A window size in CSS pixels. */
export interface PanelSize {
  /** Width in CSS px. */
  w: number;
  /** Height in CSS px. */
  h: number;
}

/** The device class a sheet's default size is declared for: `"phone"` (compact viewport),
 * `"tablet"` (wide viewport with a coarse pointer) or `"pc"` (wide viewport with a fine pointer). */
export type DeviceClass = "phone" | "tablet" | "pc";

/** Live tab-badge count seam (e.g. chat unread). A `PanelMeta` object is registered
 * ONCE at module install and is otherwise static — this is the one field on it whose
 * value changes over a session, independent of any panel-manager `apply()` cycle, so
 * it carries its own subscribe/read pair rather than requiring the whole meta map to
 * be rebuilt whenever the count changes. */
export interface PanelBadge {
  /** Current count; 0 (or omitted) renders no badge.
   * @returns The current badge count. */
  get(): number;
  /** Notifies on every count change; returns an unsubscribe.
   * @param cb Called with no arguments after the count changes.
   * @returns An unsubscribe function. */
  subscribe(cb: () => void): () => void;
}

/** Live panel title seam (e.g. a sheet showing its document's name). Like `PanelBadge`, the
 * value changes over a session independent of any panel-manager `apply()` cycle, so it
 * carries its own subscribe/read pair. */
export interface PanelTitle {
  /** Current title text; `null` makes the host fall back to the translated `labelKey`.
   * @returns The title to show, or `null`. */
  get(): string | null;
  /** Notifies on every title change; returns an unsubscribe.
   * @param cb Called with no arguments after the title changes.
   * @returns An unsubscribe function. */
  subscribe(cb: () => void): () => void;
}

/** Panel metadata for the `shadowcat.panel` contract (the panel-manager host's
 * contribution shape). Plain data — framework-neutral. `labelKey` is an i18n key the HOST resolves at
 * render (locale-reactive); `gmOnly` panels are hidden from non-GM users by the host. */
export interface PanelMeta {
  /** The panel's glyph. Two forms are accepted: a name in the ui-kit `ICONS` set (such as `"chat"`)
   * draws that curated svg icon; any other string (an emoji or a letter) is drawn as text. Opaque
   * to core; the host resolves it. */
  icon: string;
  /** i18n key for the panel's tab label, resolved by the host at render (locale-reactive). */
  labelKey: string;
  /** Advisory UI filter only; the host is responsible for hiding gmOnly panels. */
  gmOnly?: boolean;
  /** Launcher group the panel is listed under: `"play"`, `"content"` or `"settings"`. An absent or
   * unknown value lists the panel after the groups. */
  group?: string;
  /** Where the panel starts when first contributed; absent means launcher-only (closed). */
  defaultPlacement?: DefaultPlacement;
  /** Optional live unread/notification count rendered in the tab chrome. */
  badge?: PanelBadge;
  /** Optional live title the host shows instead of the translated `labelKey` while `get()` returns a string. */
  title?: PanelTitle;
}

/** Contract id panel modules contribute under for the panel-manager host. */
export const PANEL_CONTRACT = "shadowcat.panel";

/** Singleton contract id the active game system's module provides. The registry elects one
 * winner (`ModuleRegistry`'s existing singleton-contract election, `ContractProvide.cardinality:
 * "singleton"`) the same way it does for `PANEL_CONTRACT`; `ModuleRegistry.systemModule()`
 * returns that winner. */
export const SYSTEM_CONTRACT = "shadowcat.system";

/** Contract id overlay children contribute over the stage canvas (cardinality multi). An overlay
 * is either absolutely positioned to cover the stage, or an in-flow item of the overlay host, a flex
 * column: an in-flow overlay takes the top of the column and the GM control row sits below it. The
 * host sets the CSS custom property `--stage-level-inset` (the height of the level buttons at the top
 * left, `0px` without levels); an in-flow overlay uses it as its top margin so it starts below them.
 * `pointer-events: none` by default on the `<Surface>` wrapper itself —
 * a contributing component opts into pointer capture on its OWN root element when it needs
 * one (e.g. a transient interactive popover), never by default, so an inert overlay never blocks
 * the stage's own pan/zoom/tool gestures. Rendered by `Stage.svelte` as a `<Surface>`
 * inside the overlay host over the render canvas. */
export const STAGE_OVERLAY_CONTRACT = "shadowcat.stage-overlay";

/** Contract id modules contribute a scene-tool entry under, rendered by the scene-tools
 * rail. Multi-cardinality: any number of modules may each add a tool. */
export const SCENE_TOOL_CONTRACT = "shadowcat.scene-tool";

/** Metadata for a `SCENE_TOOL_CONTRACT` contribution — a render-layer-API-style seam letting
 * an external module add a tool to the rail without the rail knowing anything about it
 * beyond this shape. */
export interface SceneToolMeta {
  /** An id the contributing module is responsible for keeping unique (mirrors
   * `Contribution.id`'s own uniqueness convention — never enforced by the registry). */
  id: string;
  /** Icon identifier the rail resolves to a rendered icon; opaque to core (mirrors
   * `PanelMeta.icon`). */
  icon: string;
  /** i18n key for the tool's button label, resolved by the rail at render (locale-reactive). */
  labelKey: string;
  /** Handle a click at scene point `(x, y)` while this tool is active.
   * @param x The click's scene x-coordinate.
   * @param y The click's scene y-coordinate. */
  onSceneClick(x: number, y: number): void;
}

/** The paint a vision treatment resolves a cell to: a declarative, closed shape the render layer
 * paints with the same two techniques the built-in `colorWash` and `outline` render hints use,
 * so a registered treatment needs no rendering mechanism of its own and `@shadowcat/core` stays
 * free of any renderer dependency. */
export type VisionTreatmentPaint =
  | {
      /** No paint: the cell shows only its band darkening and tint. */
      shape: "none";
    }
  | {
      /** A tinted fill over the cell polygon. */
      shape: "fill";
      /** Packed `0xRRGGBB` fill color. */
      color: number;
      /** Fill opacity in `[0, 1]`. */
      opacity: number;
    }
  | {
      /** A stroke-only outline of the cell polygon. */
      shape: "outline";
      /** Packed `0xRRGGBB` stroke color. */
      color: number;
    };

/** Metadata for a `VISION_TREATMENT_CONTRACT` contribution: the resolver for one `Custom` render
 * hint treatment name. The render layer receives only the cell's already-decided corner
 * geometry, so a treatment cannot be handed anything the fog and lit-mask gates have not already
 * cleared for the recipient. */
export interface VisionTreatmentMeta {
  /** The treatment name a `Custom` render hint's `treatment` field selects. */
  kind: string;
  /** Resolve a cell's paint.
   * @param params The `Custom` hint's opaque `params` payload, uninterpreted by the engine.
   * @param cell The cell's scene-coordinate corner polygon.
   * @returns The paint for the cell. */
  resolve(params: unknown, cell: VisionTreatmentCell): VisionTreatmentPaint;
}

/** The only cell data a vision treatment receives: geometry the fog and lit-mask gates have
 * already decided is visible to the recipient. */
export interface VisionTreatmentCell {
  /** The cell's corners in scene coordinates. */
  corners: {
    /** Scene x-coordinate. */
    x: number;
    /** Scene y-coordinate. */
    y: number;
  }[];
}

/** Contract id modules contribute a vision treatment under (`shadowcat.vision-treatment`,
 * multi). Each contribution carries a `visionTreatment` and `component: null`; the render layer
 * looks a `Custom` render hint's `treatment` up by `VisionTreatmentMeta.kind`. */
export const VISION_TREATMENT_CONTRACT = "shadowcat.vision-treatment";

/** Provider metadata for the `shadowcat.sheet:<doc_type>` contract family.
 * `priority` selects among competing providers (higher wins; the always-registered
 * generic fallback registers at `-Infinity`). `match` is an optional per-document
 * predicate — a provider that returns `false` is not a candidate for that doc. */
export interface SheetMeta {
  /** Selects among competing providers for the same doc_type; higher wins. The
   * always-registered generic fallback registers at `-Infinity`. */
  priority: number;
  /** Optional per-document predicate; a provider whose `match` returns `false` for `doc` is
   * not a candidate for it. Absent means the provider is a candidate for every document of its
   * contract's doc_type. */
  match?: (doc: WireDocument) => boolean;
  /** The size the provider's window opens at, per device class. A class left out opens at the
   * panel manager's own default size. The user's last resize of this provider's window on a
   * device class replaces it. */
  defaultSize?: Partial<Record<DeviceClass, PanelSize>>;
}

/** The transfer seam of a settings section that keeps its values outside the settings rows.
 * @example
 * ```ts
 * const transfer: SettingsSectionTransfer = {
 *   read: () => ({ volume: 1 }),
 *   accepts: (value) => typeof value === "object" && value !== null,
 *   write: () => {},
 *   reset: () => {},
 * };
 * transfer.reset();
 * ```
 */
export interface SettingsSectionTransfer {
  /** Returns a JSON-safe snapshot of the section's values.
   * @returns The snapshot. */
  read(): unknown;
  /** Says whether `write` would take `value`.
   * @param value The candidate snapshot.
   * @returns `true` when `write` would take the value. */
  accepts(value: unknown): boolean;
  /** Persists `value` and applies it live.
   * @param value A snapshot `accepts` approved. */
  write(value: unknown): void;
  /** Restores the section's defaults and applies them live. */
  reset(): void;
}

/** Metadata for the `shadowcat.settings-section` contract family: a labeled section
 * the settings window places in a category page (the settings-panel extension seam). */
export interface SettingsSectionMeta {
  /** Read, validate, write and reset hooks for a section that draws its own controls and keeps
   * its values in the module's own storage; the user settings transfer treats such a section
   * like a settings row. */
  transfer?: SettingsSectionTransfer;
  /** i18n key for the section's heading, resolved by the host (the settings window) at render
   * (locale-reactive). */
  labelKey: string;
  /** When `true`, the host renders the section (heading included) only for a server admin; any
   * other viewer sees neither. Advisory like every client gate: the section's own routes are
   * re-checked server-side. */
  serverAdminOnly?: boolean;
  /** The settings category page the section joins: a built-in category id (`general`,
   * `appearance`, `performance`, `account`, `keys`, `invites`, `server`). Any other value, or none,
   * places the section in a category named after its module. */
  category?: string;
  /** Which settings window shows the section: `"user"` (default) for User Settings, `"world"` for
   * World settings. */
  scope?: "user" | "world";
  /** i18n key of a one-line description shown under the section heading. */
  description?: string;
}

/** Contract id modules contribute a settings section under (`shadowcat.settings-section`,
 * multi). Rendered by the settings window inside its category, under the
 * `settingsSection.labelKey` heading. */
export const SETTINGS_SECTION_CONTRACT = "shadowcat.settings-section";

/** Metadata for the `shadowcat.chat-card-extension` contract family: a component the message
 * card renders after its own built-in content for every message whose opaque `system` payload
 * the provider recognizes. `priority` and `match` follow `SheetMeta`'s selection vocabulary. */
export interface ChatCardExtensionMeta {
  /** Render order among the extensions matching one message; higher renders first. Ties fall
   * back to the registering module id, then the contribution id (deterministic across load
   * order). */
  priority: number;
  /** Optional per-message predicate over the message's opaque `system` payload and parsed
   * `engine` body; a provider whose `match` returns `false` renders nothing for that message.
   * Absent means the provider renders for every message.
   * @param system The message document's `system` band, uninterpreted.
   * @param message The message's parsed `engine` body.
   * @returns Whether this extension renders for the message. */
  match?: (system: unknown, message: ChatMessageEngine) => boolean;
}

/** Contract id modules contribute a chat-card extension under (`shadowcat.chat-card-extension`,
 * multi). Rendered by the message card after its own built-in content; each extension component
 * receives the message's opaque `system` payload as `system` and its parsed `engine` body as
 * `message`. */
export const CHAT_CARD_EXTENSION_CONTRACT = "shadowcat.chat-card-extension";

/** Metadata for the `shadowcat.inspector-section` contract family: a section the inspector panel
 * shows for the one selected object whose type matches `appliesTo`. The contribution's component
 * receives `{ id: string }`, the selected object's document id. */
export interface InspectorSectionMeta {
  /** i18n key for the section's heading, resolved by the host at render (locale-reactive). */
  labelKey: string;
  /** Ascending sort key among the sections shown for one object; default 0. */
  order?: number;
  /** The selected-object type the section applies to. */
  appliesTo: "token" | "wall" | "light" | "region" | "drawing" | "template";
}

/** Contract id modules contribute an inspector section under (`shadowcat.inspector-section`,
 * multi). Rendered by the inspector panel for the selected object whose type equals
 * `inspectorSection.appliesTo`. */
export const INSPECTOR_SECTION_CONTRACT = "shadowcat.inspector-section";

/** Contract id modules contribute an actor-sheet section under (`shadowcat.actor-sheet-section`,
 * multi). The actor sheet (`sheet-actor`) renders every contribution below its own fields, in
 * ascending `Contribution.order`; each section component receives `{ docId: string; systemPrefix: string }`,
 * the same write-site props the sheet itself gets (`systemPrefix` ends in `/system`; the actor's
 * `/engine` and `/name` bands sit beside it). A section draws its own heading and its own
 * role gating. */
export const ACTOR_SHEET_SECTION_CONTRACT = "shadowcat.actor-sheet-section";

/** One piece of UI a module contributes into a named surface contract. */
export interface Contribution {
  /** An id the contributing module/host is responsible for keeping unique across whatever
   * contract it registers under; the registry neither checks nor enforces this — `contribute`
   * pushes the entry unconditionally and its returned dispose closes over the `Entry` object,
   * removing it by identity (`this.entries.indexOf(entry)`), never by `id` lookup, so a
   * duplicate would register successfully and dispose correctly. The risk is downstream:
   * consumers that key off `id` assume uniqueness and were not verified against a collision —
   * `PanelsController` keys its persisted layout tree, `open(id)`/`close(id)`, and `metaMap` off
   * it, `PanelHost` keys its rendered
   * slots (`{#each ... (c.id)}`) and crash/reload testids off it, and
   * `pickSheet`'s deterministic ordering falls back to `contribution.id` as the tie-break when
   * `module` is absent (a host-registered contribution). */
  id: string;
  /** The surface contract this contribution targets (e.g. `"shadowcat.panel"`). */
  contract: string;
  /** Ascending sort key within a contract; default 0. */
  order?: number;
  /** Opaque props passed to the rendered `component`; framework-neutral, no shape imposed. */
  props?: Record<string, unknown>;
  /** Opaque host-rendered component handle. */
  component: unknown;
  /** Panel metadata, present iff `contract` is the `shadowcat.panel` family. */
  panel?: PanelMeta;
  /** Sheet metadata, present iff `contract` is a `shadowcat.sheet:<doc_type>` family member. */
  sheet?: SheetMeta;
  /** Settings-section metadata, present iff `contract` is `SETTINGS_SECTION_CONTRACT`. */
  settingsSection?: SettingsSectionMeta;
  /** Inspector-section metadata, present iff `contract` is `INSPECTOR_SECTION_CONTRACT`. */
  inspectorSection?: InspectorSectionMeta;
  /** Scene-tool metadata, present iff `contract` is `SCENE_TOOL_CONTRACT`. */
  sceneTool?: SceneToolMeta;
  /** Vision-treatment metadata, present iff `contract` is `VISION_TREATMENT_CONTRACT`. */
  visionTreatment?: VisionTreatmentMeta;
  /** Chat-card extension metadata, present iff `contract` is `CHAT_CARD_EXTENSION_CONTRACT`. */
  chatCardExtension?: ChatCardExtensionMeta;
  /** Tour definition, present iff `contract` is `TOUR_CONTRACT`; validated by `contribute`. */
  tour?: TourMeta;
  /** When set, `<Surface>` wraps this contribution's rendered output in an element carrying
   * `data-tour="<tourAnchor>"`, so a tour step can target it. Must satisfy `isTourAnchorId`;
   * `contribute` rejects any other value. */
  tourAnchor?: string;
  /** How this contribution relates to the host theme: `"host"` (default)
   * consumes the active theme's tokens like every engine surface; `"isolated"`
   * wraps the content in the theme-isolation class, which re-declares every
   * theme token at its engine-default value for that subtree — the module's
   * own styling then applies unaffected by user themes. Isolation scopes
   * tokens only; it imposes no layout or behavior change. */
  styling?: "host" | "isolated";
}

/** Internal registration record: a `Contribution` plus its registering module and insertion
 * order. Not exported. */
interface Entry {
  /** The registered contribution. */
  c: Contribution;
  /** The registering module's id; undefined for a host-registered (non-module) contribution. */
  module?: string;
  /** Monotonic insertion order, the tie-break after `order` in `contributionsFor`/`entriesFor`. */
  seq: number;
}

/** A change-notification callback registered via `ContributionRegistry.subscribe`. */
export type Listener = () => void;

/** Registration options for `ContributionRegistry.contribute`. */
export interface ContributeOptions {
  /** The registering module's id; omitted for a host-registered contribution. */
  module?: string;
}

/** Registers contributions into named "surface" contracts (e.g. `shadowcat.panel`,
 * `shadowcat.sheet:<doc_type>`) and notifies subscribers on every add/remove.
 * Framework-neutral — `component` is an opaque handle a host renders (the Svelte
 * `<Surface>` adapter, `PanelHost`, `pickSheet`); this class has no rendering opinion. */
export class ContributionRegistry {
  /** Every currently registered contribution. */
  private entries: Entry[] = [];
  /** Subscribers notified on every add/remove. */
  private listeners = new Set<Listener>();
  /** Monotonic counter stamped onto each `Entry.seq` at registration time. */
  private seqCounter = 0;

  /** Register a contribution; returns a dispose that removes exactly it.
   * @param c The contribution to register.
   * @param opts Registration options; `module` (recorded for `removeModule` teardown and
   * `entriesFor`'s module-id tie-break) is omitted for a host-registered (non-module)
   * contribution.
   * @returns A dispose function that removes this contribution and notifies subscribers.
   * @throws When `c.contract` is `TOUR_CONTRACT` and `c.tour` is absent or invalid, or when
   * `c.tourAnchor` is not a legal anchor id.
   * @example
   * ```ts
   * import { ContributionRegistry } from "@shadowcat/core";
   *
   * const registry = new ContributionRegistry();
   * const dispose = registry.contribute(
   *   { id: "example", contract: "shadowcat.panel", component: {} },
   *   { module: "example-module" },
   * );
   * dispose();
   * ```
   */
  contribute(c: Contribution, opts: ContributeOptions = {}): () => void {
    if (c.contract === TOUR_CONTRACT) validateTourMeta(c.tour);
    if (c.tourAnchor !== undefined && !isTourAnchorId(c.tourAnchor)) {
      throw new Error(`invalid tour anchor: ${JSON.stringify(c.tourAnchor)}`);
    }
    const entry: Entry = { c, module: opts.module, seq: this.seqCounter++ };
    this.entries.push(entry);
    this.emit();
    return () => {
      const i = this.entries.indexOf(entry);
      if (i >= 0) {
        this.entries.splice(i, 1);
        this.emit();
      }
    };
  }

  /** Contributions for a contract, sorted by `order` (default 0) then insertion.
   * @param contract The contract id to look up.
   * @returns The matching contributions, in render order.
   * @example
   * ```ts
   * import { ContributionRegistry } from "@shadowcat/core";
   *
   * const registry = new ContributionRegistry();
   * const panels = registry.contributionsFor("shadowcat.panel");
   * ```
   */
  contributionsFor(contract: string): readonly Contribution[] {
    return this.entries
      .filter((e) => e.c.contract === contract)
      .sort((a, b) => (a.c.order ?? 0) - (b.c.order ?? 0) || a.seq - b.seq)
      .map((e) => e.c);
  }

  /** Contributions for a contract paired with the module id that registered each,
   * in `order` (default 0) then insertion sequence — the sheet registry needs the
   * module id for its deterministic lowest-module-id tie-break.
   * @param contract The contract id to look up.
   * @returns The matching contributions, each paired with its registering module id
   * (undefined for a host-registered contribution).
   * @example
   * ```ts
   * import { ContributionRegistry } from "@shadowcat/core";
   *
   * const registry = new ContributionRegistry();
   * const entries = registry.entriesFor("shadowcat.sheet:actor");
   * ```
   */
  entriesFor(contract: string): readonly {
    /** The registered contribution. */
    contribution: Contribution;
    /** Its registering module id; undefined for a host-registered contribution. */
    module?: string;
  }[] {
    return this.entries
      .filter((e) => e.c.contract === contract)
      .sort((a, b) => (a.c.order ?? 0) - (b.c.order ?? 0) || a.seq - b.seq)
      .map((e) => ({ contribution: e.c, module: e.module }));
  }

  /** Notifies `listener` on every contribution add/remove (`contribute`'s dispose,
   * or `removeModule`).
   * @param listener Called with no arguments after a change.
   * @returns An unsubscribe function.
   * @example
   * ```ts
   * import { ContributionRegistry } from "@shadowcat/core";
   *
   * const registry = new ContributionRegistry();
   * const unsubscribe = registry.subscribe(() => {});
   * unsubscribe();
   * ```
   */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Drop every contribution tagged with `moduleId` (module unload teardown).
   * @param moduleId The module id whose contributions should be removed.
   * @example
   * ```ts
   * import { ContributionRegistry } from "@shadowcat/core";
   *
   * const registry = new ContributionRegistry();
   * registry.removeModule("example-module");
   * ```
   */
  removeModule(moduleId: string): void {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.module !== moduleId);
    if (this.entries.length !== before) this.emit();
  }

  /** Notifies every subscriber that the contribution set changed.
   * @example
   * ```
   * // internal helper; not part of the public API
   * this.emit();
   * ```
   */
  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}
