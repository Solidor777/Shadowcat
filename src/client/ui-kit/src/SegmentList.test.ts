import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/svelte";
import { setAppContextForTest } from "./__fixtures__/appContextTest";
import {
  DocumentStore,
  type WireDocument,
  type WireOperation,
  type RollOutcome,
  type TableDrawSegment,
} from "@shadowcat/core";
import SegmentList from "./SegmentList.svelte";
import { BUILTIN_THEMES } from "./theme";
import segmentSource from "./SegmentList.svelte?raw";

afterEach(() => cleanup());

const cmd = (ops: WireOperation[]) => ({ seq: 1, world_id: "w1", author: "a", ts: 0, ops });
function storeWith(...docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand(cmd(docs.map((doc) => ({ op: "create" as const, doc }))));
  return s;
}

/** A localized `t` that interpolates params, needed for `chat.oembedOpenOn`. */
function fakeT(key: string, params?: Record<string, string | number>): string {
  const templates: Record<string, string> = {
    "chat.oembedOpenOn": "Open on {provider}",
  };
  let s = templates[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

describe("SegmentList — the {@html} boundary", () => {
  it("renders a text segment as a literal DOM text node, never executed as HTML", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "text", text: "<b>x</b>" }], channel: "general" },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector(".seg-text b")).toBeNull();
    expect(container.querySelector(".seg-text")?.textContent).toBe("<b>x</b>");
  });

  it("renders an html segment's sanitized_html as real innerHTML markup", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "html", sanitized_html: "<strong>bold</strong>" }], channel: "general" },
      context: setAppContextForTest({}),
    });
    const strong = container.querySelector(".seg-html strong");
    expect(strong).not.toBeNull();
    expect(strong?.textContent).toBe("bold");
  });

  it("cancels a click on a same-page fragment link and leaves an external link alone", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [
          { kind: "html", sanitized_html: '<a href="#intro">in</a> <a href="https://example.com/">out</a>' },
        ],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    const click = (link: Element): MouseEvent => {
      const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
      link.dispatchEvent(ev);
      return ev;
    };
    expect(click(container.querySelector('a[href="#intro"]')!).defaultPrevented).toBe(true);
    expect(click(container.querySelector('a[href^="https"]')!).defaultPrevented).toBe(false);
  });

  it("filters out an unknown segment kind without crashing, rendering only known segments", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "text", text: "a" }, { kind: "preview_card", url: "x" }],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    expect(container.querySelectorAll(".seg-text, .seg-html").length).toBe(1);
    expect(container.textContent).toContain("a");
  });
});

describe("SegmentList — link preview", () => {
  it("renders title/description/host as text, with no img", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "link_preview", url: "https://example.com/article", title: "An Article", description: "A short summary." }],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector(".link-preview-title")?.textContent).toBe("An Article");
    expect(container.querySelector(".link-preview-description")?.textContent).toBe("A short summary.");
    expect(container.querySelector(".link-preview-host")?.textContent).toBe("example.com");
    expect(container.querySelector("img")).toBeNull();
  });

  it("the anchor has the exact href, rel, and target", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "link_preview", url: "https://example.com/x", title: "T", description: "D" }],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    const a = container.querySelector("a.link-preview");
    expect(a?.getAttribute("href")).toBe("https://example.com/x");
    expect(a?.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    expect(a?.getAttribute("target")).toBe("_blank");
  });

  it("a non-http(s) scheme url renders no clickable href (defensive scheme guard)", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "link_preview", url: "javascript:alert(1)", title: "T", description: "D" }],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector("a.link-preview")?.hasAttribute("href")).toBe(false);
    expect(container.querySelector(".link-preview-title")?.textContent).toBe("T");
  });

  it("a malformed url falls back to the raw string as the host caption without throwing", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "link_preview", url: "not a url", title: "T", description: "D" }],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector(".link-preview-host")?.textContent).toBe("not a url");
    // An unparseable URL yields no clickable href (safeHref returns undefined) —
    // the card still renders, just non-clickable.
    expect(container.querySelector("a.link-preview")?.hasAttribute("href")).toBe(false);
  });

  it("renders an <img> whose src starts with /api/assets/ when image_asset_id is present", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{
          kind: "link_preview",
          url: "https://example.com/article",
          title: "An Article",
          description: "A short summary.",
          image_asset_id: "00000000-0000-0000-0000-000000000001",
        }],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    const img = container.querySelector("img.link-preview-thumb");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toMatch(/^\/api\/assets\//);
  });
});

describe("SegmentList — oembed", () => {
  it("renders the provider name, title, and the open-on link text", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{
          kind: "oembed",
          url: "https://www.youtube.com/watch?v=abc",
          provider_name: "YouTube",
          title: "A Video",
          author_name: "Someone",
        }],
        channel: "general",
      },
      context: setAppContextForTest({ t: fakeT }),
    });
    expect(container.querySelector(".oembed-provider")?.textContent).toBe("YouTube");
    expect(container.querySelector(".oembed-title")?.textContent).toBe("A Video");
    expect(container.querySelector(".oembed-author")?.textContent).toBe("Someone");
    expect(container.querySelector(".oembed-open")?.textContent).toBe("Open on YouTube");
  });

  it("renders an <img> whose src starts with /api/assets/ when thumbnail_asset_id is present", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{
          kind: "oembed",
          url: "https://www.youtube.com/watch?v=abc",
          provider_name: "YouTube",
          thumbnail_asset_id: "00000000-0000-0000-0000-000000000002",
        }],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    const img = container.querySelector("img.oembed-thumb");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toMatch(/^\/api\/assets\//);
  });
});

describe("SegmentList — doc_link", () => {
  it("renders a clickable button when the target is present in the store", () => {
    const target: WireDocument = {
      id: "d1",
      scope: { kind: "world", world_id: "w1" },
      doc_type: "actor",
      schema_version: 1,
      name: "Goblin",
      source: null,
      owner: "u1",
      permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {},
      parent_id: null,
      engine: {},
      system: {},
      created_at: 0,
      updated_at: 0,
    };
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "doc_link", target: { kind: "doc", doc_id: "d1" }, label: "My Doc" }],
        channel: "general",
      },
      context: setAppContextForTest({ documents: storeWith(target) }),
    });
    const btn = container.querySelector("button.doc-link");
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toBe("My Doc");
  });

  it("renders inert plain text when the target is absent from the store", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "doc_link", target: { kind: "doc", doc_id: "dangling" }, label: "Gone" }],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector("button.doc-link")).toBeNull();
    expect(container.querySelector(".seg-text")?.textContent).toBe("Gone");
  });
});

/** A world document fixture for the live-label tests; `name` is the only varying field. */
function namedDoc(id: string, docType: string, name: string | null): WireDocument {
  return {
    id,
    scope: { kind: "world", world_id: "w1" },
    doc_type: docType,
    schema_version: 1,
    name,
    source: null,
    owner: null,
    permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
    embedded: {},
    parent_id: null,
    engine: {},
    system: {},
    created_at: 0,
    updated_at: 0,
  };
}

describe("SegmentList — doc_link live-resolved label", () => {
  it("shows the target's current name for a link with no label", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "doc_link", target: { kind: "doc", doc_id: "d1" } }], channel: "general" },
      context: setAppContextForTest({ documents: storeWith(namedDoc("d1", "actor", "Goblin King")) }),
    });
    expect(container.querySelector("button.doc-link")?.textContent).toBe("Goblin King");
  });

  it("follows a rename of the target without the message changing", async () => {
    const store = storeWith(namedDoc("d1", "actor", "Old Name"));
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "doc_link", target: { kind: "doc", doc_id: "d1" }, label: null }], channel: "general" },
      context: setAppContextForTest({ documents: store }),
    });
    expect(container.querySelector("button.doc-link")?.textContent).toBe("Old Name");
    store.applyCommand({
      seq: 2, world_id: "w1", author: "a", ts: 0,
      ops: [{ op: "update", doc_id: "d1", changes: [{ path: "/name", old: "Old Name", new: "New Name" }] }],
    });
    await Promise.resolve();
    expect(container.querySelector("button.doc-link")?.textContent).toBe("New Name");
  });

  it("falls back to the document placeholder when the target is absent", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "doc_link", target: { kind: "doc", doc_id: "gone" } }], channel: "general" },
      context: setAppContextForTest({ t: fakeT }),
    });
    expect(container.querySelector("button.doc-link")).toBeNull();
    expect(container.querySelector(".seg-text")?.textContent).toBe("chat.docLink.unknownDocument");
  });

  it("falls back to the token placeholder when the target's name is withheld", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "doc_link", target: { kind: "token", token_id: "t9" } }], channel: "general" },
      context: setAppContextForTest({ t: fakeT, documents: storeWith(namedDoc("t9", "token", null)) }),
    });
    expect(container.querySelector(".doc-link")?.textContent).toBe("chat.docLink.unknownToken");
  });

  it("keeps an explicit label even when the target has a different current name", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "doc_link", target: { kind: "doc", doc_id: "d1" }, label: "The Villain" }],
        channel: "general",
      },
      context: setAppContextForTest({ documents: storeWith(namedDoc("d1", "actor", "Renamed")) }),
    });
    expect(container.querySelector("button.doc-link")?.textContent).toBe("The Villain");
  });
});

describe("SegmentList — roll flavor", () => {
  it("renders a roll_embed flavor as escaped text beside the roll", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "roll_embed", formula: "1d6", outcome: rollOutcome(), flavor: "<b>Attack</b>" }],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    const flavor = container.querySelector("[data-testid='roll-flavor']");
    expect(flavor?.textContent).toBe("<b>Attack</b>");
    expect(flavor?.querySelector("b")).toBeNull();
  });

  it("renders a legacy roll_embed with no flavor key identically to before (no caption)", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "roll_embed", formula: "1d6", outcome: rollOutcome() }], channel: "general" },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector("[data-testid='roll-flavor']")).toBeNull();
  });

  it("a flavored roll_button re-sends its flavor after a pipe", async () => {
    const send = vi.fn(() => Promise.resolve());
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "roll_button", formula: "1d20", label: "Attack", flavor: "Swing" }],
        channel: "general",
      },
      context: setAppContextForTest({
        chat: { send, edit: () => Promise.resolve(), delete: () => Promise.resolve(), recalc: () => Promise.resolve(), reviseAudience: () => Promise.resolve(), drawTable: vi.fn() },
      }),
    });
    expect(container.querySelector("[data-testid='roll-flavor']")?.textContent).toBe("Swing");
    (container.querySelector("button.roll-btn") as HTMLButtonElement).click();
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "/roll 1d20 | Swing" });
  });
});

describe("SegmentList — roll_button", () => {
  it("renders a button with the label, falling back to the formula", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "roll_button", formula: "1d20", label: "Attack" }],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector("button.roll-btn")?.textContent?.trim()).toBe("Attack");
  });

  it("falls back to the formula when no label is present", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "roll_button", formula: "1d20", label: null }],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector("button.roll-btn")?.textContent?.trim()).toBe("1d20");
  });
});

describe("SegmentList — image", () => {
  it("renders an <img> with a preview-variant src and the escaped alt text", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "image", asset_id: "00000000-0000-0000-0000-000000000003", alt: "<b>a map</b>" }],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    const img = container.querySelector("img.image-segment");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toMatch(/^\/api\/assets\/.*variant=preview/);
    // Alt is set via attribute binding, never {@html} — a markup-looking string stays literal.
    expect(img?.getAttribute("alt")).toBe("<b>a map</b>");
    expect(img?.querySelector("b")).toBeNull();
  });

  it("the enclosing anchor links to the canonical (non-variant) asset URL", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "image", asset_id: "00000000-0000-0000-0000-000000000004", alt: "" }],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    const a = container.querySelector("a.image-segment-link");
    expect(a?.getAttribute("href")).toMatch(/^\/api\/assets\//);
    expect(a?.getAttribute("href")).not.toMatch(/variant=/);
    expect(a?.getAttribute("target")).toBe("_blank");
    expect(a?.getAttribute("rel")).toBe("noopener noreferrer");
  });
});

function rollOutcome(): RollOutcome {
  return {
    total: 4, records: [],
    successes: null, pass: null, margin: null, tier_label: null, tier_value: null,
    crit_successes: 0, crit_fails: 0, positive_counter: 0, negative_counter: 0,
    symbol_counts: {}, labeled_consts: [],
  };
}

function tableDraw(overrides: Partial<TableDrawSegment> = {}): TableDrawSegment {
  return {
    kind: "table_draw",
    table_id: "t1",
    table_name: "Loot",
    roll_id: "r1",
    formula: "1d6",
    outcome: rollOutcome(),
    row: { index: 0, label: "a sword", content: [{ kind: "text", text: "shiny" }], nested: [] },
    ...overrides,
  };
}

const tableDoc: WireDocument = {
  id: "t1",
  scope: { kind: "world", world_id: "w1" },
  doc_type: "table",
  schema_version: 1,
  name: "Loot",
  source: null,
  owner: null,
  permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
  embedded: {},
  parent_id: null,
  engine: { draw: { kind: "weighted" }, rows: [], description: "" },
  system: {},
  created_at: 0,
  updated_at: 0,
};

describe("SegmentList — table_draw", () => {
  it("shows the table name as the title, the roll in a chip and the row as the main line", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [tableDraw({ table_name: "Mock Loot", formula: "1d6", row: { index: 0, label: "Mock gem", content: [], nested: [] } })],
        channel: "general",
      },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector(".table-draw-title")?.textContent).toBe("Mock Loot");
    expect(container.querySelector(".table-draw-roll")?.textContent?.replace(/\s+/g, "")).toBe("1d6:4");
    expect(container.querySelector(".table-draw-row-label")?.textContent).toBe("Mock gem");
  });

  it("styles the drawn result larger and heavier than the card title", () => {
    const tokens = BUILTIN_THEMES[0]!.tokens as Record<string, string>;
    /** Reads the token a rule in the component's style block gives `property`.
     * @param selector The rule's class selector.
     * @param property The CSS property.
     * @returns The theme token's value.
     * @example
     * ```ts
     * ruleValue(".table-draw-title", "font-size");
     * ```
     */
    const ruleValue = (selector: string, property: string): number => {
      const rule = segmentSource.match(new RegExp(`${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
      const token = rule.match(new RegExp(`${property}:\\s*var\\(--([a-z-]+)\\)`))?.[1] ?? "";
      return Number.parseFloat(tokens[token] ?? "0");
    };
    expect(ruleValue(".table-draw-row-label", "font-size")).toBeGreaterThan(ruleValue(".table-draw-title", "font-size"));
    expect(ruleValue(".table-draw-row-label", "font-weight")).toBeGreaterThan(ruleValue(".table-draw-title", "font-weight"));
  });

  it("titles a draw from an unnamed table with the generic table label", () => {
    const { container } = render(SegmentList, {
      props: { segments: [tableDraw({ table_name: "" })], channel: "general" },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector(".table-draw-title")?.textContent).toBe("chat.table.title");
  });

  it("renders a nested draw indented under its parent", () => {
    const nested = tableDraw({
      table_id: "t2",
      roll_id: "r2",
      row: { index: 0, label: "a gem", content: [], nested: [] },
    });
    const outer = tableDraw({
      row: { index: 0, label: "spawns", content: [], nested: [nested] },
    });
    const { container } = render(SegmentList, {
      props: { segments: [outer], channel: "general" },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector(".table-draw-nested .table-draw")).not.toBeNull();
    expect(container.textContent).toContain("a gem");
    // The nested block carries an accessible label (chat.table.nested) --
    // a screen reader gets nothing from the CSS indent alone. This fixture's
    // `t` is an identity echo (see appContextTest.ts), so the resolved
    // value is the raw key, not the catalog's rendered string.
    expect(container.querySelector(".table-draw-nested")?.getAttribute("aria-label")).toBe(
      "chat.table.nested",
    );
  });

  it("renders row.content through this same component", () => {
    const { container } = render(SegmentList, {
      props: { segments: [tableDraw()], channel: "general" },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector(".seg-text")?.textContent).toBe("shiny");
  });

  it("shows a no-matching-row message when row is absent", () => {
    const { container } = render(SegmentList, {
      props: { segments: [tableDraw({ row: null })], channel: "general" },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector(".table-draw-no-row")).not.toBeNull();
  });

  it("shows a Draw button on a doc_link only when the target resolves to a table in the store", () => {
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "doc_link", target: { kind: "doc", doc_id: "t1" }, label: "Loot Table" }],
        channel: "general",
      },
      context: setAppContextForTest({ documents: storeWith(tableDoc) }),
    });
    expect(container.querySelector('[data-testid="table-draw-button"]')).not.toBeNull();
  });

  it("shows no Draw button on a doc_link when the target is not a table", () => {
    const actorDoc: WireDocument = { ...tableDoc, id: "a1", doc_type: "actor", engine: {} };
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "doc_link", target: { kind: "doc", doc_id: "a1" }, label: "Goblin" }],
        channel: "general",
      },
      context: setAppContextForTest({ documents: storeWith(actorDoc) }),
    });
    expect(container.querySelector('[data-testid="table-draw-button"]')).toBeNull();
  });

  it("clicking the Draw button calls ctx.chat.drawTable with the message's channel", async () => {
    const drawTable = vi.fn().mockResolvedValue(undefined);
    const { container } = render(SegmentList, {
      props: {
        segments: [{ kind: "doc_link", target: { kind: "doc", doc_id: "t1" }, label: "Loot Table" }],
        channel: "ic",
      },
      context: setAppContextForTest({
        documents: storeWith(tableDoc),
        chat: { send: () => Promise.resolve(), edit: () => Promise.resolve(), delete: () => Promise.resolve(), recalc: () => Promise.resolve(), reviseAudience: () => Promise.resolve(), drawTable },
      }),
    });
    const btn = container.querySelector('[data-testid="table-draw-button"]') as HTMLButtonElement;
    btn.click();
    await Promise.resolve();
    expect(drawTable).toHaveBeenCalledWith({ tableId: "t1", channel: "ic" });
  });
});

describe("SegmentList — secret", () => {
  it("renders the content a recipient received inside a labelled frame", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "secret", visibility: "gm_only", content: [{ kind: "text", text: "the vault" }] }], channel: "general" },
      context: setAppContextForTest({ t: fakeT }),
    });
    const el = container.querySelector("[data-testid=secret-segment]");
    expect(el?.textContent).toContain("the vault");
    expect(el?.textContent).toContain("chat.secret.label");
  });

  it("renders nothing for a secret the server stripped", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "secret", content: [] }], channel: "general" },
      context: setAppContextForTest({ t: fakeT }),
    });
    expect(container.querySelector("[data-testid=secret-segment]")).toBeNull();
  });
});

describe("SegmentList — blind rolls the server withheld", () => {
  it("draws a roll_embed with no outcome as a 'rolled blind' card, with no tooltip and no digits", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "text", text: "Perception: " }, { kind: "roll_embed", roll_id: "r1" }], channel: "general" },
      context: setAppContextForTest({ t: fakeT }),
    });
    expect(container.querySelector("[data-testid=blind-roll-card]")?.textContent).toBe("chat.blind.rolled");
    expect(container.querySelector(".roll-chip, [role=tooltip]")).toBeNull();
    expect(container.textContent).not.toMatch(/\d/);
  });

  it("draws a table_draw with no outcome as the same card and no row", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "table_draw", table_id: "t1", table_name: "Loot", roll_id: "d1" }], channel: "general" },
      context: setAppContextForTest({ t: fakeT }),
    });
    expect(container.querySelector("[data-testid=blind-roll-card]")).not.toBeNull();
    expect(container.querySelector(".table-draw-no-row")).toBeNull();
    expect(container.querySelector(".table-draw-row-label")).toBeNull();
  });

  it("draws no blind card for a roll that carries its outcome", () => {
    const outcome = {
      total: 7, records: [], successes: null, pass: null, margin: null, tier_label: null, tier_value: null,
      crit_successes: 0, crit_fails: 0, positive_counter: 0, negative_counter: 0, symbol_counts: {}, labeled_consts: [],
    } satisfies RollOutcome;
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "roll_embed", formula: "1d8", outcome, roll_id: "r1" }], channel: "general" },
      context: setAppContextForTest({ t: fakeT }),
    });
    expect(container.querySelector("[data-testid=blind-roll-card]")).toBeNull();
    expect(container.textContent).toContain("7");
  });
});

describe("SegmentList — emoji-only body", () => {
  it("marks a body of one to three emoji as emoji-only", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "text", text: "😀" }], channel: "general" },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector(".seg-text.emoji-only")?.textContent).toBe("😀");
  });

  it("leaves a body with text, and emoji inside text, at text size", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "text", text: "hi 😀" }], channel: "general" },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector(".emoji-only")).toBeNull();
    expect(container.querySelector(".seg-text")?.textContent).toBe("hi 😀");
  });

  it("marks an html body whose visible text is only emoji", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "html", sanitized_html: "<p>😀</p>" }], channel: "general" },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector(".seg-html.emoji-only")?.textContent).toBe("😀");
  });

  it("leaves an html body with text, or with a formatted emoji beside text, at text size", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "html", sanitized_html: "<p>hi <b>😀</b></p>" }], channel: "general" },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector(".emoji-only")).toBeNull();
  });

  it("does not mark an emoji beside another segment", () => {
    const { container } = render(SegmentList, {
      props: { segments: [{ kind: "text", text: "😀" }, { kind: "html", sanitized_html: "<b>x</b>" }], channel: "general" },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector(".emoji-only")).toBeNull();
  });

  it("sizes the emoji-only body with the figure font size token", () => {
    expect(segmentSource).toMatch(/\.emoji-only\s*\{[^}]*font-size:\s*var\(--font-size-figure\)/);
  });
});
