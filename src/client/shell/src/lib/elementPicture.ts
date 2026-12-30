// A picture of one panel or element of this tab, redrawn from the page: a browser gives a script no
// way to read the screen without asking the person each time. `data-private` marks what holds
// personal information; it is left out of every picture and cannot be asked for.
import { TabToolImage, TabToolRefusal } from "@shadowcat/core";
import { domToCanvas } from "modern-screenshot";

/** What marks an element whose contents never leave the screen. */
const PRIVATE = "[data-private]";
/** The longest side of a picture in pixels; a larger element is drawn smaller. */
const LONGEST = 1600;
/** The most base64 characters of a picture, well within one message of the connection. */
const MOST_DATA = 880_000;
/** How often a picture over `MOST_DATA` is shrunk before it is refused. */
const SHRINKS = 6;
/** How many characters of its text a listed match shows. */
const EXCERPT = 60;
/** What is said of a panel or element that does not show. */
const NOT_SHOWN = "It does not show on the screen. A panel is opened with panel_set.";

/** Which element to draw. */
export interface PictureRequest {
  /** A panel, by its id. */
  panel?: string;
  /** A CSS selector. */
  selector?: string;
  /** Which of several matches, counted from 0. */
  match?: number;
}

/** One of several elements a selector matches. */
interface Match {
  /** The number that picks it. */
  match: number;
  /** Its element name. */
  tag: string;
  /** Its test id, when it has one. */
  testid: string | null;
  /** The start of its text. */
  text: string;
}

/** The elements `selector` matches in every document.
 * @param selector A CSS selector.
 * @param documents The documents to search.
 * @returns The elements, in document order.
 * @example
 * found(".chat", [document]);
 */
function found(selector: string, documents: Document[]): Element[] {
  try {
    return documents.flatMap((doc) => [...doc.querySelectorAll(selector)]);
  } catch {
    throw new TabToolRefusal("invalid", `${selector} is not a CSS selector.`);
  }
}

/** One match as the list names it.
 * @param element The element.
 * @param match Its number.
 * @returns What tells it apart from the others.
 * @example
 * described(document.body, 0);
 */
function described(element: Element, match: number): Match {
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll(PRIVATE)) hidden.remove();
  const text = (copy.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, EXCERPT);
  return { match, tag: element.tagName.toLowerCase(), testid: element.getAttribute("data-testid"), text };
}

/** The color behind `element`: that of the nearest ancestor that paints one, itself included.
 * @param element The element.
 * @returns The color, or `undefined` when none paints.
 * @example
 * behind(document.body);
 */
function behind(element: Element): string | undefined {
  const view = element.ownerDocument.defaultView;
  for (let at: Element | null = element; at && view; at = at.parentElement) {
    const color = view.getComputedStyle(at).backgroundColor;
    if (color && color !== "transparent" && color !== "rgba(0, 0, 0, 0)") return color;
  }
  return undefined;
}

/** Stops the copy's scroll areas from drawing scrollbars, which would cover the last lines of a
 * scrolled area.
 * @param copy The copy that is about to be drawn.
 * @example
 * unscroll(document.body);
 */
function unscroll(copy: Node): void {
  const root = copy as HTMLElement;
  for (const el of [root, ...(root.querySelectorAll?.<HTMLElement>("*") ?? [])]) {
    const style = el.style;
    if (style && [style.overflow, style.overflowX, style.overflowY].some((v) => v === "auto" || v === "scroll")) style.overflow = "hidden";
  }
}

/** The PNG of `canvas` in base64, shrunk until it fits `MOST_DATA`.
 * @param canvas The drawn picture.
 * @returns The data and the size it has.
 * @example
 * encoded(document.createElement("canvas"));
 */
function encoded(canvas: HTMLCanvasElement) {
  let current = canvas;
  for (let shrunk = 0; ; shrunk += 1) {
    const url = current.toDataURL("image/png");
    const data = url.slice(url.indexOf(",") + 1);
    if (data.length <= MOST_DATA) return { data, width: current.width, height: current.height };
    if (shrunk === SHRINKS) throw new TabToolRefusal("too_large", "The picture is too large to send. Ask for a smaller element.");
    const smaller = document.createElement("canvas");
    smaller.width = Math.max(1, Math.round(current.width * 0.85));
    smaller.height = Math.max(1, Math.round(current.height * 0.85));
    smaller.getContext("2d")?.drawImage(current, 0, 0, smaller.width, smaller.height);
    current = smaller;
  }
}

/** The answer to a selector that several elements match. */
interface MatchList {
  /** The elements to pick from, each with its `match` number. */
  matches: Match[];
}

/**
 * A picture of the element asked for.
 * @param asked The panel or the selector, one of them.
 * @param documents The tab's documents: the main one and the popped-out windows.
 * @returns The picture with its size and scale, or the list of matches when a selector has several
 * and `match` picks none.
 * @example
 * await elementPicture({ selector: ".chat" }, [document]);
 */
export async function elementPicture(asked: PictureRequest, documents: Document[]): Promise<TabToolImage | MatchList> {
  const selector = asked.panel === undefined ? (asked.selector as string) : `[data-panel="${asked.panel}"]`;
  const all = found(selector, documents);
  if (all.length === 0) {
    // A closed panel, or one behind another tab, has no element in the page.
    if (asked.panel !== undefined) throw new TabToolRefusal("hidden", NOT_SHOWN);
    throw new TabToolRefusal("not_found", "Nothing on this tab matches that.");
  }
  const open = all.filter((el) => !el.closest(PRIVATE));
  if (open.length === 0) throw new TabToolRefusal("private", "That holds personal information and is never drawn.");
  if (asked.match === undefined && open.length > 1) return { matches: open.map(described) };
  const element = open[asked.match ?? 0];
  if (!element) throw new TabToolRefusal("not_found", `match is from 0 to ${open.length - 1}.`);
  const box = element.getBoundingClientRect();
  if (box.width === 0 || box.height === 0 || element.ownerDocument.defaultView?.getComputedStyle(element).visibility === "hidden") {
    throw new TabToolRefusal("hidden", NOT_SHOWN);
  }
  const scale = Math.min(1, LONGEST / Math.max(box.width, box.height));
  const canvas = await domToCanvas(element, {
    scale,
    backgroundColor: behind(element),
    // Drawn alone, an element keeps no offset from the place it has in the page.
    style: { position: "relative", inset: "auto", margin: "0", transform: "none" },
    features: { restoreScrollPosition: true },
    filter: (node) => !(node.nodeType === Node.ELEMENT_NODE && (node as Element).matches(PRIVATE)),
    onCloneNode: unscroll,
    // A picture or font that does not load must not use up the time the server waits.
    timeout: 5000,
  });
  const { data, width, height } = encoded(canvas);
  return new TabToolImage("image/png", data, { width, height, scale: width / box.width });
}
