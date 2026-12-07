// Owns the lifecycle of document (sheet) panels. Each open document is a runtime
// `Contribution` under `shadowcat.panel` with id `sheet:<docId>` — the panel host mounts
// it via `{#each visibleRegs}` and the layout reducer floats/docks/minimizes it like any
// panel. This controller is generic host glue (constructed by the shell alongside
// `PanelsBridge`); it imports no module. Dedup + disposer tracking live here; placement,
// cascade, focus, and prune live in the panel manager.
import { PANEL_CONTRACT, getPointer, pickSheetContribution, resolveDocRef, type Contribution, type ContributionRegistry, type Logger, type PanelSize, type ReadableDocuments, type SheetRef } from "@shadowcat/core";
import { deviceClass } from "./deviceClass.svelte";
import type { PanelCloseEvents, PanelsApi } from "./panelsBridge.svelte";
import SheetHost from "./SheetHost.svelte";

/** The controller's collaborators, supplied once at construction. */
export interface SheetsControllerDeps {
  /** Registry `#register` contributes each `sheet:<docId>` panel into. */
  contributions: ContributionRegistry;
  /** Optimistic document view `resolveDocRef` resolves a `SheetRef` against. */
  documents: ReadableDocuments;
  /** Imperative panel host used to open/focus/close a sheet's panel. Its close notifications
   * route a frame close (tab menu, close button, Escape) of a `sheet:` panel into
   * `closeDocument`, which drops the contribution so the launcher keeps no ghost entry. */
  panels: PanelsApi & PanelCloseEvents;
  /** Sink for the warnings logged on a dangling/unresolvable open attempt. */
  logger: Logger;
  /** Reads the remembered sheet sizes, keyed `"<contributionId>|<deviceClass>"`. */
  getSheetSizes: () => Record<string, PanelSize>;
  /** Remembers the size one sheet kind was last resized to; the key is the one `getSheetSizes` reads.
   * @param key `"<contributionId>|<deviceClass>"`.
   * @param size The window's new size in CSS px. */
  setSheetSize: (key: string, size: PanelSize) => void;
}

/**
 * Owns the lifecycle of document (sheet) panels, backing `AppContext.openDocument`.
 * Each open document is a runtime `Contribution` under `shadowcat.panel` with id
 * `sheet:<docId>` — the panel host mounts it via `{#each visibleRegs}` and the layout
 * reducer floats/docks/minimizes it like any panel. This controller is generic host glue
 * (constructed by the shell alongside `PanelsBridge`); it imports no module. Dedup + disposer
 * tracking live here; placement, cascade, focus, and prune live in the panel manager.
 */
export class SheetsController {
  /** The controller's collaborators, fixed at construction. */
  #deps: SheetsControllerDeps;
  /** panelId -> the contribution disposer, for every sheet this controller has registered. */
  #open = new Map<string, () => void>();
  /** panelId -> the `getSheetSizes` key its window's resizes are recorded under. */
  #sizeKeys = new Map<string, string>();

  /** Build a controller wired to its collaborators; starts with no sheets open.
   * @param deps - The controller's collaborators (contributions/documents/panels/logger).
   * @example new SheetsController({ contributions, documents, panels, logger });
   */
  constructor(deps: SheetsControllerDeps) {
    this.#deps = deps;
    // Lives as long as the panel host, which this controller is constructed alongside.
    deps.panels.onClosed((panelId) => {
      if (this.#open.has(panelId)) this.closeDocument(panelId);
    });
    deps.panels.onResized((panelId, size) => {
      const key = this.#sizeKeys.get(panelId);
      if (key) deps.setSheetSize(key, size);
    });
  }

  /** Resolve `ref` -> doc + write-site (fail-closed), pick the sheet component, and
   * register+float `sheet:<docId>`. A re-open of an already-registered document focuses
   * the existing panel (never a duplicate — keep-mounted state survives).
   * @param ref - The document (optionally embedded-path/token) reference to open.
   * @example sheetsController.openDocument({ docId });
   */
  openDocument(ref: SheetRef): void {
    const target = resolveDocRef(ref, this.#deps.documents);
    if (!target) {
      this.#deps.logger.warn("openDocument: reference did not resolve (dangling/raw); opening nothing");
      return;
    }
    if (this.#open.has(target.panelId)) {
      this.#deps.panels.focus(target.panelId);
      return;
    }
    const provider = pickSheetContribution(this.#deps.contributions, target.doc);
    if (!provider) {
      this.#deps.logger.warn(`openDocument: no sheet provider (not even a fallback) for doc_type "${target.doc.doc_type}"`);
      return;
    }
    this.#register(target.panelId, provider, target.writeDocId, target.writePrefix);
    this.#deps.panels.open(target.panelId);
  }

  /** Full disposal: removes the panel from the layout AND drops the contribution (the
   * sheet component unmounts). Every frame close of a `sheet:` panel routes here through
   * `PanelCloseEvents.onClosed`; the nested `panels.close` it makes is a no-op because the panel is already closed.
   * @param panelId - The `sheet:<docId>`-shaped panel id to close.
   * @example sheetsController.closeDocument("sheet:doc1");
   */
  closeDocument(panelId: string): void {
    this.#deps.panels.close(panelId);
    const dispose = this.#open.get(panelId);
    if (dispose) {
      dispose();
      this.#open.delete(panelId);
    }
    this.#sizeKeys.delete(panelId);
  }

  /** Boot restore: re-registers every `sheet:<docId>` id found anywhere in the
   * persisted panel blob whose document currently resolves — the panel manager's own
   * late-registration path (`placeNewRegistrations` -> `placeFromPersistedLocation`) then
   * restores each to its persisted floating/minimized spot, so this NEVER calls `open()`
   * (which would re-cascade). Idempotent (dedup via `#open`) + generic (scans for the
   * `sheet:` id shape, not the blob's exact schema). An unresolvable id is left pruned.
   * @param blob - The opaque persisted panel-layout blob to scan for `sheet:*` ids.
   * @example sheetsController.restoreFromPersisted(panelLayoutBlob);
   */
  restoreFromPersisted(blob: unknown): void {
    for (const panelId of collectSheetIds(blob)) {
      if (this.#open.has(panelId)) continue;
      const docId = panelId.slice("sheet:".length).split("/")[0];
      const embeddedPath = panelId.includes("/embedded/") ? panelId.slice(panelId.indexOf("/embedded/")) : undefined;
      const ref: SheetRef = embeddedPath ? { docId, embeddedPath } : { docId };
      const target = resolveDocRef(ref, this.#deps.documents);
      if (!target || target.panelId !== panelId) continue;
      const provider = pickSheetContribution(this.#deps.contributions, target.doc);
      if (!provider) continue;
      this.#register(target.panelId, provider, target.writeDocId, target.writePrefix);
    }
  }

  /** Register `panelId` as a `shadowcat.panel` contribution wrapping `component` in
   * `SheetHost`, and track its disposer in `#open` for later `closeDocument`.
   * @param panelId - The `sheet:<docId>`-shaped panel id to register.
   * @param provider - The picked sheet provider (from `pickSheetContribution`); its component is hosted and its
   *   id and `SheetMeta.defaultSize` set the window's starting size.
   * @param docId - The write-target document id `SheetHost` passes through to `component`.
   * @param systemPrefix - The write-target's system-body prefix `SheetHost` passes through.
   * @example this.#register(panelId, provider, docId, "/system");
   */
  #register(panelId: string, provider: Contribution, docId: string, systemPrefix: string): void {
    // The window opens at the size the user last gave this sheet kind on this device class, else
    // the provider's declared default, else the panel manager's own default.
    const device = deviceClass();
    const sizeKey = `${provider.id}|${device}`;
    const size = this.#deps.getSheetSizes()[sizeKey] ?? provider.sheet?.defaultSize?.[device];
    this.#sizeKeys.set(panelId, sizeKey);
    // The window title is the name of the document the sheet SHOWS, read at the sheet's own base
    // (the write prefix without its trailing `/system`), as `ActorSheet`/`ItemSheet` do: an embedded
    // item or an instanced token's actor is titled by its own name, never the parent's. The optimistic
    // view supplies it for this viewer, so a redacted name shows as redacted; null falls back to the
    // generic sheet label.
    const documents = this.#deps.documents;
    const namePath = `${systemPrefix.replace(/\/system$/, "")}/name`;
    const title = {
      get: (): string | null => {
        const doc = documents.get(docId);
        return doc ? ((getPointer(doc, namePath) as string | null | undefined) ?? null) : null;
      },
      subscribe: (cb: () => void): (() => void) => documents.subscribe(cb),
    };
    const dispose = this.#deps.contributions.contribute(
      {
        id: panelId,
        contract: PANEL_CONTRACT,
        component: SheetHost,
        props: { docId, systemPrefix, close: () => this.closeDocument(panelId), inner: provider.component },
        panel: { icon: "fileText", labelKey: "sheets.title", defaultPlacement: size ? { kind: "floating", size } : { kind: "floating" }, title },
      },
      { module: "sheets" },
    );
    this.#open.set(panelId, dispose);
  }
}

/** Every distinct `sheet:*` string anywhere in `blob` (deep walk — robust to the panel
 * persistence schema evolving; it only assumes sheet ids are strings prefixed `sheet:`).
 * @param blob - The opaque persisted panel-layout blob to walk.
 * @returns Every distinct `sheet:*`-prefixed string found, in first-encountered order.
 * @example collectSheetIds({ floating: ["sheet:d1"] }); // ["sheet:d1"]
 */
function collectSheetIds(blob: unknown): string[] {
  const found = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      if (v.startsWith("sheet:")) found.add(v);
    } else if (Array.isArray(v)) {
      for (const x of v) walk(x);
    } else if (v !== null && typeof v === "object") {
      for (const x of Object.values(v as Record<string, unknown>)) walk(x);
    }
  };
  walk(blob);
  return [...found];
}
