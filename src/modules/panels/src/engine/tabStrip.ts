import { overflowLayout } from "@shadowcat/ui-kit";

/** The group attribute set while a group's tabs show their icons alone; a CSS hook for mods. */
const ICONS_ATTRIBUTE = "data-sc-tabs-icons";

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
 * tab labels no longer fit the strip's width, removed while they do. When the icons alone still do not
 * fit, dockview's own tab overflow list shows the rest. Widths are re-read when the strip resizes and
 * when its tabs or their text change. */
export class TabStripFit {
  /** The group element carrying the attribute. */
  readonly #group: HTMLElement;
  /** The tab strip whose width the tabs must fit. */
  readonly #strip: HTMLElement;
  /** Reports strip resizes. */
  readonly #resize: ResizeObserver;
  /** Reports tabs added, removed or relabelled. */
  readonly #mutations: MutationObserver;

  /**
   * Starts observing `strip` and fits once.
   * @param group - The dockview group element that receives the attribute.
   * @param strip - The group's tab strip.
   * @example
   * declare const group: HTMLElement;
   * declare const strip: HTMLElement;
   * new TabStripFit(group, strip);
   */
  constructor(group: HTMLElement, strip: HTMLElement) {
    this.#group = group;
    this.#strip = strip;
    this.#resize = new ResizeObserver(() => this.refit());
    this.#resize.observe(strip);
    this.#mutations = new MutationObserver(() => this.refit());
    this.#mutations.observe(strip, { childList: true, subtree: true, characterData: true });
    this.refit();
  }

  /**
   * Chooses labels or icons for the strip's current width. A strip with no width (hidden) or no
   * measurable tab leaves the attribute as it is.
   * @example
   * declare const fit: TabStripFit;
   * fit.refit();
   */
  refit(): void {
    const available = this.#strip.clientWidth;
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
