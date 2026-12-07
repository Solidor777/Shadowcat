import { overflowLayout } from "@shadowcat/ui-kit";

/** The group attribute set while a group's tabs show their icons alone; a CSS hook for mods. */
const ICONS_ATTRIBUTE = "data-sc-tabs-icons";

/** Selects the dockview group header, the flex row that holds the tab strip and the action containers. */
const HEADER_SELECTOR = ".dv-tabs-and-actions-container";

/** What a tab reports about its own width so a `TabStripFit` can choose between labels and icons. */
export interface TabSizer {
  /**
   * The tab's width with its label showing.
   * @returns Width in CSS pixels.
   * @example
   * declare const sizer: TabSizer;
   * sizer.fullWidth();
   */
  fullWidth(): number;
  /**
   * The tab's width with its label hidden.
   * @returns Width in CSS pixels.
   * @example
   * declare const sizer: TabSizer;
   * sizer.iconWidth();
   */
  iconWidth(): number;
}

/** The sizer of each tab, keyed by the tab's own content element (`PanelTabRenderer.element`). A
 * `TabStripFit` finds the tabs of its strip in the DOM and reads their sizers here. */
export const tabSizers = new WeakMap<Element, TabSizer>();

/** Keeps one dockview group's `data-sc-tabs-icons` attribute in step with its tab strip: set while the
 * tab labels no longer fit the room the header gives the tabs, removed while they do. The room is the
 * header's width minus its action containers, never the strip's own width: the strip is content-sized
 * (it is as wide as its tabs), so it would shrink with the icons and never report that labels fit
 * again. When the icons alone still do not fit, dockview's own tab overflow list shows the rest.
 * Widths are re-read when the header resizes and when its tabs, actions or their text change. */
export class TabStripFit {
  /** The group element carrying the attribute. */
  readonly #group: HTMLElement;
  /** The tab strip whose tabs must fit. */
  readonly #strip: HTMLElement;
  /** The group header holding the strip, the spare-space element and the action containers. */
  readonly #header: HTMLElement;
  /** Reports strip resizes. */
  readonly #resize: ResizeObserver;
  /** Reports tabs added, removed or relabelled. */
  readonly #mutations: MutationObserver;

  /**
   * Starts observing `strip` and fits once.
   * @param group - The dockview group element that receives the attribute.
   * @param strip - The group's tab strip, inside the group's header.
   * @example
   * declare const group: HTMLElement;
   * declare const strip: HTMLElement;
   * new TabStripFit(group, strip);
   */
  constructor(group: HTMLElement, strip: HTMLElement) {
    this.#group = group;
    this.#strip = strip;
    this.#header = strip.closest<HTMLElement>(HEADER_SELECTOR) ?? strip;
    this.#resize = new ResizeObserver(() => this.refit());
    this.#resize.observe(this.#header);
    this.#mutations = new MutationObserver(() => this.refit());
    this.#mutations.observe(this.#header, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    this.refit();
  }

  /**
   * The width the header leaves for the tabs: its own width minus every child that neither holds the
   * strip nor is the spare-space element (`.dv-void-container`, which grows to fill what the tabs
   * leave).
   * @returns Room in CSS pixels; 0 or less while the header is hidden.
   * @example
   * declare const fit: TabStripFit;
   * fit.room();
   */
  room(): number {
    let room = this.#header.clientWidth;
    for (const child of this.#header.children) {
      if (child.contains(this.#strip) || child.classList.contains("dv-void-container")) continue;
      room -= (child as HTMLElement).offsetWidth;
    }
    return room;
  }

  /**
   * Chooses labels or icons for the room the header gives the tabs. A header with no width (hidden)
   * or no measurable tab leaves the attribute as it is.
   * @example
   * declare const fit: TabStripFit;
   * fit.refit();
   */
  refit(): void {
    const available = this.room();
    if (available <= 0) return;
    const sizers: TabSizer[] = [];
    for (const tab of this.#strip.querySelectorAll(".sc-tab")) {
      const sizer = tabSizers.get(tab);
      if (sizer) sizers.push(sizer);
    }
    if (sizers.length === 0) return;
    // The More-button width is 0: only the full-versus-icons split matters here, and dockview's own
    // overflow list takes over when the icons overflow.
    const layout = overflowLayout(
      available,
      sizers.map((s) => s.fullWidth()),
      sizers.map((s) => s.iconWidth()),
      0,
    );
    if (layout.mode === "full") this.#group.removeAttribute(ICONS_ATTRIBUTE);
    else this.#group.setAttribute(ICONS_ATTRIBUTE, "true");
  }

  /**
   * Stops observing and clears the attribute.
   * @example
   * declare const fit: TabStripFit;
   * fit.dispose();
   */
  dispose(): void {
    this.#resize.disconnect();
    this.#mutations.disconnect();
    this.#group.removeAttribute(ICONS_ATTRIBUTE);
  }
}
