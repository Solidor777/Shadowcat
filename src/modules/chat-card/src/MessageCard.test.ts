import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { SpeakAs, SpeakAsToken, confirmDialog } from "@shadowcat/ui-kit";
import {
  CHAT_CARD_EXTENSION_CONTRACT,
  ContributionRegistry,
  DocumentStore,
  buildActorDoc,
  buildTokenFromActor,
  type ActorEngine,
  type ChatCardExtensionMeta,
  type WireDocument,
  type WireOperation,
} from "@shadowcat/core";
import MessageCard from "./MessageCard.svelte";
import ExtensionProbe from "./__fixtures__/ExtensionProbe.svelte";

/**
 * Opens the app dropdown behind `trigger` and returns its option elements.
 * @param trigger - The dropdown's trigger button.
 * @returns The option elements in display order.
 * @example
 * ```
 * const options = await openOptions(screen.getByTestId("filter-kind"));
 * ```
 */
async function openOptions(trigger: HTMLElement): Promise<HTMLElement[]> {
  await fireEvent.click(trigger);
  return Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]'));
}

/**
 * Opens the app dropdown behind `trigger` and clicks the option holding `value`.
 * @param trigger - The dropdown's trigger button.
 * @param value - The option's value.
 * @example
 * ```
 * await pickOption(screen.getByTestId("filter-kind"), "image");
 * ```
 */
async function pickOption(trigger: HTMLElement, value: string): Promise<void> {
  const option = (await openOptions(trigger)).find((o) => o.dataset.value === value);
  if (!option) throw new Error(`no option with value "${value}"`);
  await fireEvent.click(option);
}

/**
 * Reads the option values, labels and chosen value of the app dropdown behind `trigger`, leaving it closed.
 * @param trigger - The dropdown's trigger button.
 * @returns The option values and labels in display order, and the chosen value (null when none is chosen).
 * @example
 * ```
 * const { values, selected } = await readOptions(screen.getByTestId("filter-kind"));
 * ```
 */
async function readOptions(
  trigger: HTMLElement,
): Promise<{ values: string[]; labels: string[]; selected: string | null }> {
  const options = await openOptions(trigger);
  const result = {
    values: options.map((o) => o.dataset.value ?? ""),
    labels: options.map((o) => o.textContent?.trim() ?? ""),
    selected: options.find((o) => o.getAttribute("aria-selected") === "true")?.dataset.value ?? null,
  };
  await fireEvent.click(trigger);
  return result;
}

vi.mock("@shadowcat/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/ui-kit")>();
  return { ...actual, confirmDialog: vi.fn() };
});

const cmd = (ops: WireOperation[]) => ({ seq: 1, world_id: "w1", author: "a", ts: 0, ops });
function storeWith(...docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand(cmd(docs.map((doc) => ({ op: "create" as const, doc }))));
  return s;
}

function msgDoc(id: string, engine: Record<string, unknown>): WireDocument {
  return {
    id,
    scope: { kind: "world", world_id: "w1" },
    doc_type: "message",
    schema_version: 1,
    name: null,
    source: null,
    owner: "u1",
    permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
    embedded: {},
    parent_id: null,
    engine,
    system: {},
    created_at: Date.UTC(2026, 0, 1, 14, 30),
    updated_at: Date.UTC(2026, 0, 1, 14, 30),
  };
}

function baseSystem(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    channel: "general",
    user_owner: "u1",
    kind: "normal",
    audience: { kind: "public" },
    content: [{ kind: "text", text: "hello" }],
    ...over,
  };
}

/** A minimal ActorEngine builder — every field ActorEngine needs, overridable per test.
 * The actor's real `name` lives on the envelope (buildActorDoc's second argument), not here. */
function actorEngine(over: Partial<ActorEngine> = {}): ActorEngine {
  return {
    displayName: "The Mysterious Figure",
    visual: { kind: "image", asset: "a1" },
    size: { w: 1, h: 1 },
    shape: "square",
    faction: null,
    conditions: [],
    prototype: false,
    vision: null,
    light: null,
    movement: [],
    aura: null,
    sound: null,
    vfx: null,
    ...over,
  };
}

/** A localized `t` that actually interpolates params, needed to assert on chip text
 * (chat.rollPending / chat.whisperTo / chat.roll.*) whose whole value is parameterized. */
function fakeT(key: string, params?: Record<string, string | number>): string {
  const templates: Record<string, string> = {
    "chat.rollPending": "🎲 {formula}",
    "chat.whisperTo": "to {names}",
    "chat.systemBadge": "System",
    "chat.kind.ooc": "OOC",
    "chat.roll.pass": "Success",
    "chat.roll.fail": "Failure",
    "chat.openActor": "Open {name}'s sheet",
    "chat.roll.reroll": "chat.roll.reroll",
    "chat.roll.remove": "chat.roll.remove",
    "chat.roll.replace": "chat.roll.replace",
    "chat.roll.replaceInput": "Replacement face value for die {index}",
    "chat.roll.recalculated": "chat.roll.recalculated",
  };
  let s = templates[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

/** A localized `plural` matching `chat.roll.successes`'s real `en` catalog entry (one/other),
 * needed to assert on the roll-successes chip's exact text. */
function fakePlural(key: string, count: number, params?: Record<string, string | number>): string {
  const templates: Record<string, { one: string; other: string }> = {
    "chat.roll.successes": { one: "{n} success", other: "{n} successes" },
  };
  const entry = templates[key];
  if (!entry) return key;
  let s = count === 1 ? entry.one : entry.other;
  const merged = { count, ...params };
  for (const [k, v] of Object.entries(merged)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

/** Mirrors dice::outcome::DieRecord's defaults, overridable per test. */
function dieRecord(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    value: 4, natural: 4, kept: true, exploded: false,
    crit_success: false, crit_fail: false, expertise: 0, group_index: 0,
    label: null, symbols: [],
    ...over,
  };
}

/** Mirrors dice::outcome::RollOutcome's defaults, overridable per test. */
function rollOutcome(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    total: 4, records: [dieRecord()],
    successes: null, pass: null, margin: null, tier_label: null, tier_value: null,
    crit_successes: 0, crit_fails: 0, positive_counter: 0, negative_counter: 0,
    symbol_counts: {}, labeled_consts: [],
    ...over,
  };
}

describe("MessageCard — fail-closed body parse", () => {
  it("renders nothing for a malformed body (missing required field)", () => {
    const doc = msgDoc("m1", { channel: "general", kind: "normal" }); // missing user_owner/audience/content
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    expect(container.querySelector("article")).toBeNull();
  });

  it("renders nothing for a non-message doc_type", () => {
    const doc = { ...msgDoc("m1", baseSystem()), doc_type: "actor" };
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    expect(container.querySelector("article")).toBeNull();
  });

  it("renders nothing for a malformed roll_embed segment (missing outcome)", () => {
    // `parseMessageEngine`'s and `isKnownSegment`'s combined fail-closed pattern: a known-kind
    // segment with a malformed payload fails BOTH the strict schema AND the unknown-segment
    // rescue (which refuses known kinds), so the whole message parse fails, not just the one
    // segment.
    const doc = msgDoc("m1", baseSystem({ kind: "roll", content: [{ kind: "roll_embed", formula: "1d6" }] }));
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    expect(container.querySelector("article")).toBeNull();
  });

  it("renders nothing for a malformed roll_button segment (missing formula)", () => {
    const doc = msgDoc("m1", baseSystem({ content: [{ kind: "roll_button" }] }));
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    expect(container.querySelector("article")).toBeNull();
  });
});

// Per-segment-kind rendering (the {@html} boundary, link_preview, oembed, image,
// doc_link, roll_button) is `SegmentList`'s own coverage (`SegmentList.test.ts`,
// ui-kit) — `MessageCard` delegates ALL of it, so this file asserts only the
// delegation itself, never re-covering a segment kind's own rendering rules.
describe("MessageCard — delegates segment rendering to SegmentList", () => {
  it("renders a text segment and a link_preview segment via the shared SegmentList", () => {
    const doc = msgDoc("m1", baseSystem({
      content: [
        { kind: "text", text: "look at this" },
        { kind: "link_preview", url: "https://example.com", title: "Example", description: "Desc" },
      ],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc) }),
    });
    expect(container.querySelector(".seg-text")?.textContent).toBe("look at this");
    expect(container.querySelector(".link-preview-title")?.textContent).toBe("Example");
  });

  it("renders an oembed segment via the shared SegmentList", () => {
    const doc = msgDoc("m1", baseSystem({
      content: [
        {
          kind: "oembed",
          url: "https://www.youtube.com/watch?v=abc",
          provider_name: "YouTube",
          title: "A Video",
        },
      ],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".oembed-provider")?.textContent).toBe("YouTube");
    expect(container.querySelector(".oembed-title")?.textContent).toBe("A Video");
  });
});

describe("MessageCard — header", () => {
  it("shows the resolved author name from ctx.members, falling back to a short id", () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1" }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), members: new Map([["u1", "Alice"]]) }),
    });
    expect(container.querySelector(".author")?.textContent).toBe("Alice");
  });

  it("colours the author name with the author's account colour, and only that author's", () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1" }));
    const profiles = new Map([
      ["u1", { colour: "#336699", pronouns: null, avatar: null }],
      ["u2", { colour: "#ff0000", pronouns: null, avatar: null }],
    ]);
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({
        documents: storeWith(doc),
        members: new Map([["u1", "Alice"]]),
        memberProfiles: profiles,
      }),
    });
    expect((container.querySelector(".author") as HTMLElement).style.color).toBe("rgb(51, 102, 153)");
  });

  it("leaves the author name uncoloured when the author has no colour", () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1" }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), members: new Map([["u1", "Alice"]]) }),
    });
    expect((container.querySelector(".author") as HTMLElement).style.color).toBe("");
  });

  it("falls back to a short id when the author is not in ctx.members", () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "unregistered-user-uuid" }));
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    expect(container.querySelector(".author")?.textContent).toBe("unregist");
  });

  it("shows HH:MM with the full locale string as the title", () => {
    const doc = msgDoc("m1", baseSystem());
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    const time = container.querySelector("time");
    const d = new Date(doc.created_at);
    const expectedHHMM = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    expect(time?.textContent).toBe(expectedHHMM);
    expect(time?.getAttribute("title")).toBe(d.toLocaleString());
  });

  it("shows a channel chip only when showChannel is true", () => {
    const doc = msgDoc("m1", baseSystem({ channel: "ooc" }));
    const shown = render(MessageCard, { props: { message: doc, showChannel: true }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    expect(shown.container.querySelector(".chip.channel")?.textContent).toBe("ooc");
    shown.unmount();

    const hidden = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    expect(hidden.container.querySelector(".chip.channel")).toBeNull();
  });

  it("shows an (edited) marker only when edited_at is set", () => {
    const doc = msgDoc("m1", baseSystem({ edited_at: 123 }));
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    expect(container.querySelector(".chip.edited")).not.toBeNull();
  });

  it("shows a GM badge only when audience is gm_only", () => {
    const doc = msgDoc("m1", baseSystem({ audience: { kind: "gm_only" } }));
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    expect(container.querySelector(".chip.gm")).not.toBeNull();
  });

  it("shows a whisper badge naming the resolved recipients", () => {
    const doc = msgDoc("m1", baseSystem({ audience: { kind: "whisper", recipients: ["u2", "u3"] } }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), members: new Map([["u2", "Bob"]]), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".chip.whisper")?.textContent).toBe("to Bob, u3");
  });
});

describe("MessageCard — emote/roll rendering", () => {
  it("renders an emote as an italic run-in of author name + segments", () => {
    const doc = msgDoc("m1", baseSystem({ kind: "emote", content: [{ kind: "text", text: "waves" }] }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), members: new Map([["u1", "Alice"]]) }),
    });
    const line = container.querySelector(".card.emote .body p");
    expect(line).not.toBeNull();
    expect(line?.textContent?.trim()).toBe("Alice waves");
  });

  it("renders a roll as a monospace pending shell with the concatenated formula text", () => {
    const doc = msgDoc("m1", baseSystem({ kind: "roll", content: [{ kind: "text", text: "1d20+5" }] }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-pending")?.textContent).toBe("🎲 1d20+5");
  });

  it("derives the roll formula from source (stripping the /roll prefix) when content is wrapped as a single html segment", () => {
    // On a markdown/html-enabled world, sanitize() wraps even a bare formula body into one
    // Segment::Html — textOf() alone would read empty here. `source` carries the FULL raw
    // input including the command token, which must be stripped before display.
    const doc = msgDoc(
      "m1",
      baseSystem({ kind: "roll", source: "/roll 1d20+5", content: [{ kind: "html", sanitized_html: "<p>1d20+5</p>" }] }),
    );
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-pending")?.textContent).toBe("🎲 1d20+5");
  });

  it("strips a /r prefix from source the same way, leaving a bare shorthand source untouched", () => {
    const doc = msgDoc("m1", baseSystem({ kind: "roll", source: "/r 2d6", content: [{ kind: "text", text: "2d6" }] }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-pending")?.textContent).toBe("🎲 2d6");
  });

  it("falls back to textOf(content) for the roll formula when source is absent", () => {
    const doc = msgDoc("m1", baseSystem({ kind: "roll", content: [{ kind: "text", text: "1d20" }] }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-pending")?.textContent).toBe("🎲 1d20");
  });

  it("renders a table_draw message's row content via SegmentList, never the pending shell", () => {
    // `tables::handle_draw_table` publishes ALSO as `MessageKind::Roll` (the same authoring
    // chokepoint every other message goes through), but its content is `Segment::TableDraw`
    // entries, never a lone `roll_embed` — this must not fall into the generic pending-shell
    // fallback the tests above pin for a genuinely unrenderable roll-kind shape.
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [
        {
          kind: "table_draw",
          table_id: "t1",
          table_name: "Loot",
          roll_id: "r1",
          formula: "1d2",
          outcome: rollOutcome(),
          row: { index: 0, label: "Potion", content: [{ kind: "text", text: "A potion." }], nested: [] },
        },
      ],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-pending")).toBeNull();
    expect(container.querySelector(".table-draw-row-label")?.textContent).toBe("Potion");
    expect(container.querySelector(".table-draw-header .roll-tooltip-trigger")).not.toBeNull();
  });

  it("still falls back to the pending shell for a table_draw with no matching row", () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [
        {
          kind: "table_draw",
          table_id: "t1",
          table_name: "Loot",
          roll_id: "r1",
          formula: "1d100",
          outcome: rollOutcome(),
          row: null,
        },
      ],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-pending")).toBeNull();
    expect(container.querySelector(".table-draw-no-row")).not.toBeNull();
  });
});

describe("MessageCard — roll block (kind=roll, content = single roll_embed)", () => {
  it("shows total prominently when successes is null", () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [{ kind: "roll_embed", formula: "2d6+1", outcome: rollOutcome({ total: 9 }) }],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-formula")?.textContent).toBe("2d6+1");
    expect(container.querySelector(".roll-total")?.textContent).toBe("9");
    expect(container.querySelector(".roll-successes")).toBeNull();
    expect(container.querySelector(".roll-pending")).toBeNull();
  });

  it("labels the formula line with the localized chat.roll.formula key", () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [{ kind: "roll_embed", formula: "2d6+1", outcome: rollOutcome({ total: 9 }) }],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-formula")?.getAttribute("aria-label")).toBe("chat.roll.formula");
  });

  it("falls back to the pending shell (not the block) when the raw content carries an extra unknown segment alongside the roll_embed", () => {
    // Server invariant: a roll message's content is exactly one RollEmbed. The guard must
    // check the RAW content length, not the known-segment-filtered length — filtering first
    // would silently drop the unknown segment and still render the block.
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      source: "/roll 1d6",
      content: [
        { kind: "roll_embed", formula: "1d6", outcome: rollOutcome() },
        { kind: "preview_card", url: "x" },
      ],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-block")).toBeNull();
    expect(container.querySelector(".roll-pending")).not.toBeNull();
  });

  it("shows successes + pass/fail over total when successes is present", () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [{ kind: "roll_embed", formula: "3d10", outcome: rollOutcome({ total: 12, successes: 2, pass: true }) }],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-successes")?.textContent).toBe("2 successes");
    expect(container.querySelector(".roll-pass")?.textContent?.trim()).toBe("Success");
    expect(container.querySelector(".roll-pass.pass")).not.toBeNull();
    expect(container.querySelector(".roll-total")).toBeNull();
  });

  it("shows Failure styling when pass is false", () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [{ kind: "roll_embed", formula: "3d10", outcome: rollOutcome({ successes: 0, pass: false }) }],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-pass")?.textContent?.trim()).toBe("Failure");
    expect(container.querySelector(".roll-pass.fail")).not.toBeNull();
  });

  it("shows tier_label instead of pass/fail when present", () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [{ kind: "roll_embed", formula: "3d10", outcome: rollOutcome({ successes: 3, pass: true, tier_label: "Critical" }) }],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-tier")?.textContent).toBe("Critical");
    expect(container.querySelector(".roll-pass")).toBeNull();
  });

  it("marks dropped, crit-success, and crit-fail dice with the right classes", () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [{
        kind: "roll_embed", formula: "4d6dl1",
        outcome: rollOutcome({
          records: [
            dieRecord({ value: 1, kept: false }),
            dieRecord({ value: 6, crit_success: true }),
            dieRecord({ value: 1, crit_fail: true }),
          ],
        }),
      }],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    const chips = container.querySelectorAll(".die-chip");
    expect(chips).toHaveLength(3);
    expect(chips[0].classList.contains("dropped")).toBe(true);
    expect(chips[1].classList.contains("crit-success")).toBe(true);
    expect(chips[2].classList.contains("crit-fail")).toBe(true);
  });

  it("renders a die's label chip and space-joined symbols when present", () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [{
        kind: "roll_embed", formula: "1d20[atk]",
        outcome: rollOutcome({ records: [dieRecord({ label: "atk", symbols: ["*", "!"] })] }),
      }],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".die-label")?.textContent).toBe("atk");
    expect(container.querySelector(".die-symbols")?.textContent).toBe("* !");
  });

  it("renders a labeled constant term the same way a labeled die is shown", () => {
    // The root-cause fix: a bare labeled constant (e.g. "3[dex]") has no
    // DieRecord, so it must surface via outcome.labeled_consts and render as
    // its own chip alongside any dice-group chips.
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [{
        kind: "roll_embed", formula: "1d20 + 3[dex]",
        outcome: rollOutcome({ labeled_consts: [{ value: 3, label: "dex" }] }),
      }],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    const constChip = container.querySelector(".const-chip");
    expect(constChip).not.toBeNull();
    expect(constChip?.querySelector(".die-value")?.textContent).toBe("3");
    expect(constChip?.querySelector(".die-label")?.textContent).toBe("dex");
  });

  it("renders positive/negative counter rows only when non-zero", () => {
    const withCounters = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [{ kind: "roll_embed", formula: "5d6", outcome: rollOutcome({ positive_counter: 2, negative_counter: 1 }) }],
    }));
    const shown = render(MessageCard, {
      props: { message: withCounters, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(withCounters), t: fakeT, plural: fakePlural }),
    });
    expect(shown.container.querySelector(".roll-counters")).not.toBeNull();
    expect(shown.container.querySelector(".counter.positive")?.textContent).toBe("+2");
    expect(shown.container.querySelector(".counter.negative")?.textContent).toBe("-1");
    shown.unmount();

    const zero = msgDoc("m2", baseSystem({
      kind: "roll",
      content: [{ kind: "roll_embed", formula: "5d6", outcome: rollOutcome() }],
    }));
    const hidden = render(MessageCard, {
      props: { message: zero, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(zero), t: fakeT, plural: fakePlural }),
    });
    expect(hidden.container.querySelector(".roll-counters")).toBeNull();
  });

  it("renders symbol_counts rows only when non-empty", () => {
    const withSymbols = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [{ kind: "roll_embed", formula: "5d6", outcome: rollOutcome({ symbol_counts: { success: 3, advantage: 1 } }) }],
    }));
    const shown = render(MessageCard, {
      props: { message: withSymbols, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(withSymbols), t: fakeT, plural: fakePlural }),
    });
    expect(shown.container.querySelector(".roll-symbol-counts")).not.toBeNull();
    expect(shown.container.querySelectorAll(".symbol-count")).toHaveLength(2);
    shown.unmount();

    const empty = msgDoc("m2", baseSystem({
      kind: "roll",
      content: [{ kind: "roll_embed", formula: "5d6", outcome: rollOutcome() }],
    }));
    const hidden = render(MessageCard, {
      props: { message: empty, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(empty), t: fakeT, plural: fakePlural }),
    });
    expect(hidden.container.querySelector(".roll-symbol-counts")).toBeNull();
  });

  it("a kind=roll message with more than one segment falls back to the pending shell, not the block", () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      source: "/roll 1d6",
      content: [
        { kind: "roll_embed", formula: "1d6", outcome: rollOutcome() },
        { kind: "text", text: "extra" },
      ],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-block")).toBeNull();
    expect(container.querySelector(".roll-pending")).not.toBeNull();
  });
});

describe("MessageCard — GM recalc menu", () => {
  function rollDoc(overrides: Record<string, unknown> = {}) {
    return msgDoc("m1", baseSystem({
      kind: "roll",
      content: [{
        kind: "roll_embed", formula: "1d6", outcome: rollOutcome(),
        roll_id: "roll-1",
        raw: {
          dice: [{ id: 0, kind: { Numeric: { min: 1, max: 6 } }, natural: 4 }],
          group_spans: [[0, 1]],
        },
        ...overrides,
      }],
    }));
  }

  it("renders a per-die recalc menu for a GM when raw is present", () => {
    const doc = rollDoc();
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), role: "gm" }),
    });
    const details = container.querySelector("details.recalc") as HTMLDetailsElement;
    expect(details).not.toBeNull();
    details.open = true;
    const menu = details.querySelector(".recalc-menu") as HTMLElement;
    expect(menu).not.toBeNull();
    const buttonNames = Array.from(menu.querySelectorAll("button")).map((b) => b.textContent?.trim());
    expect(buttonNames).toEqual(["chat.roll.reroll", "chat.roll.remove", "chat.roll.replace"]);
    expect(menu.querySelectorAll('input[type="number"]')).toHaveLength(1);
  });

  it("gives each die's replace input a distinct aria-label on a multi-die roll", () => {
    const doc = rollDoc({
      raw: {
        dice: [
          { id: 0, kind: { Numeric: { min: 1, max: 6 } }, natural: 4 },
          { id: 1, kind: { Numeric: { min: 1, max: 6 } }, natural: 2 },
        ],
        group_spans: [[0, 2]],
      },
    });
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), role: "gm", t: fakeT, plural: fakePlural }),
    });
    const inputs = Array.from(container.querySelectorAll('input[type="number"]')) as HTMLInputElement[];
    expect(inputs).toHaveLength(2);
    const labels = inputs.map((el) => el.getAttribute("aria-label"));
    expect(new Set(labels).size).toBe(2);
  });

  it("does not render a recalc menu for a non-GM even when raw is present", () => {
    const doc = rollDoc();
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), role: "player" }),
    });
    expect(container.querySelector(".recalc-menu")).toBeNull();
  });

  it("does not render a recalc menu for a GM when raw is absent (non-GM view or legacy roll)", () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [{ kind: "roll_embed", formula: "1d6", outcome: rollOutcome(), roll_id: "roll-1" }],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), role: "gm" }),
    });
    expect(container.querySelector(".recalc-menu")).toBeNull();
  });

  it("Reroll calls ctx.chat.recalc with a reroll_dice op for the clicked die", async () => {
    const recalc = vi.fn().mockResolvedValue(undefined);
    const doc = rollDoc();
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({
        documents: storeWith(doc),
        role: "gm",
        chat: { send: () => Promise.resolve(), edit: () => Promise.resolve(), delete: () => Promise.resolve(), recalc, reviseAudience: () => Promise.resolve(), drawTable: () => Promise.resolve() },
      }),
    });
    await fireEvent.click(screen.getByText("chat.roll.reroll"));
    expect(recalc).toHaveBeenCalledWith("m1", "roll-1", [{ kind: "reroll_dice", ids: [0] }]);
  });

  it("Remove calls ctx.chat.recalc with a remove_dice op for the clicked die", async () => {
    const recalc = vi.fn().mockResolvedValue(undefined);
    const doc = rollDoc();
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({
        documents: storeWith(doc),
        role: "gm",
        chat: { send: () => Promise.resolve(), edit: () => Promise.resolve(), delete: () => Promise.resolve(), recalc, reviseAudience: () => Promise.resolve(), drawTable: () => Promise.resolve() },
      }),
    });
    await fireEvent.click(screen.getByText("chat.roll.remove"));
    expect(recalc).toHaveBeenCalledWith("m1", "roll-1", [{ kind: "remove_dice", ids: [0] }]);
  });

  it("Replace calls ctx.chat.recalc with a replace_die op using the entered natural", async () => {
    const recalc = vi.fn().mockResolvedValue(undefined);
    const doc = rollDoc();
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({
        documents: storeWith(doc),
        role: "gm",
        t: fakeT, plural: fakePlural,
        chat: { send: () => Promise.resolve(), edit: () => Promise.resolve(), delete: () => Promise.resolve(), recalc, reviseAudience: () => Promise.resolve(), drawTable: () => Promise.resolve() },
      }),
    });
    const input = screen.getByLabelText("Replacement face value for die 1") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "6" } });
    await fireEvent.click(screen.getByText("chat.roll.replace"));
    expect(recalc).toHaveBeenCalledWith("m1", "roll-1", [{ kind: "replace_die", id: 0, natural: 6 }]);
  });

  it("renders a recalculated badge when recalc_history is non-empty", () => {
    const doc = rollDoc({
      recalc_history: [{ previous_outcome: rollOutcome({ total: 2 }), recalculated_by: "u-gm", recalculated_at: 100 }],
    });
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), role: "player" }),
    });
    expect(container.querySelector(".chip.recalculated")).not.toBeNull();
  });

  it("does not render a recalculated badge when recalc_history is absent", () => {
    const doc = rollDoc();
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), role: "player" }),
    });
    expect(container.querySelector(".chip.recalculated")).toBeNull();
  });
});

describe("MessageCard — inline roll chip (roll_embed inside Normal/Emote content)", () => {
  it("shows successes over total, with a rich popover of the per-die table", async () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "normal",
      content: [
        { kind: "text", text: "I rolled: " },
        {
          kind: "roll_embed", formula: "2d6",
          outcome: rollOutcome({
            total: 7, successes: 2,
            records: [dieRecord({ value: 3, kept: true }), dieRecord({ value: 4, kept: false })],
          }),
        },
      ],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    const chip = container.querySelector(".roll-tooltip-trigger");
    expect(chip?.textContent?.trim()).toBe("2");
    // Not rendered as a block — inline within the normal paragraph.
    expect(container.querySelector(".roll-block")).toBeNull();

    await fireEvent.focus(chip as Element);
    const tooltip = container.querySelector('[role="tooltip"]');
    expect(tooltip?.textContent).toContain("3");
    expect(tooltip?.textContent).toContain("4");
    expect(tooltip?.querySelector('[data-dropped="true"]')?.textContent).toContain("4");
  });

  it("shows total when successes is null", () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "emote",
      content: [{ kind: "roll_embed", formula: "1d20", outcome: rollOutcome({ total: 15 }) }],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".roll-tooltip-trigger")?.textContent?.trim()).toBe("15");
  });
});

describe("MessageCard — roll button", () => {
  it("sends the exact channel/content on click", async () => {
    const doc = msgDoc("m1", baseSystem({
      channel: "ooc",
      content: [{ kind: "roll_button", formula: "1d20+5", label: "Attack" }],
    }));
    const send = vi.fn();
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural, chat: { send, edit: () => Promise.resolve(), delete: () => Promise.resolve(), recalc: () => Promise.resolve(), reviseAudience: () => Promise.resolve(), drawTable: () => Promise.resolve() } }),
    });
    await fireEvent.click(screen.getByText("Attack"));
    expect(send).toHaveBeenCalledWith({ channel: "ooc", content: "/roll 1d20+5" });
  });

  it("binds the clicker's sticky speak-as actor so a statted template resolves as them", async () => {
    const doc = msgDoc("m1", baseSystem({
      content: [{ kind: "roll_button", formula: "1d20+stats.str", label: "Attack" }],
    }));
    const send = vi.fn();
    const speakAs = new SpeakAs();
    speakAs.actorId = "actor-1";
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural, speakAs, chat: { send, edit: () => Promise.resolve(), delete: () => Promise.resolve(), recalc: () => Promise.resolve(), reviseAudience: () => Promise.resolve(), drawTable: () => Promise.resolve() } }),
    });
    await fireEvent.click(screen.getByText("Attack"));
    expect(send).toHaveBeenCalledWith({
      channel: "general",
      content: "/roll 1d20+stats.str",
      actorOwner: { kind: "actor", actor_id: "actor-1" },
    });
  });

  it("a pending one-shot speak-as token takes precedence over the sticky selection", async () => {
    const doc = msgDoc("m1", baseSystem({
      content: [{ kind: "roll_button", formula: "1d20+stats.str", label: "Attack" }],
    }));
    const send = vi.fn();
    const speakAs = new SpeakAs();
    speakAs.actorId = "actor-1";
    const speakAsToken = new SpeakAsToken();
    speakAsToken.select("tok-1");
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural, speakAs, speakAsToken, chat: { send, edit: () => Promise.resolve(), delete: () => Promise.resolve(), recalc: () => Promise.resolve(), reviseAudience: () => Promise.resolve(), drawTable: () => Promise.resolve() } }),
    });
    await fireEvent.click(screen.getByText("Attack"));
    expect(send).toHaveBeenCalledWith({
      channel: "general",
      content: "/roll 1d20+stats.str",
      actorOwner: { kind: "token_instance", token_id: "tok-1" },
    });
    // The one-shot was consumed by the click (the composer's next-send contract).
    expect(speakAsToken.tokenId).toBeNull();
  });

  it("falls back to the formula as the label when label is absent", () => {
    const doc = msgDoc("m1", baseSystem({
      content: [{ kind: "roll_button", formula: "1d20+5" }],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    const btn = container.querySelector(".roll-btn");
    expect(btn?.textContent?.trim()).toBe("1d20+5");
  });
});

describe("MessageCard — out-of-character messages", () => {
  it("renders an ooc message italic with the OOC badge and its own text", () => {
    const doc = msgDoc("m1", baseSystem({ kind: "ooc", content: [{ kind: "text", text: "brb" }] }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".card.ooc")).not.toBeNull();
    expect(container.querySelector(".chip.ooc-badge")?.textContent).toBe("OOC");
    expect(container.querySelector(".card.ooc .body p")?.textContent?.trim()).toBe("brb");
  });

  it("shows no OOC badge on a normal message", () => {
    const doc = msgDoc("m1", baseSystem({ content: [{ kind: "text", text: "hi" }] }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".chip.ooc-badge")).toBeNull();
  });
});

describe("MessageCard — system notices", () => {
  it("renders a muted card with the System badge and the plain-text notice body", () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "system",
      content: [{ kind: "text", text: "Roll rejected: too many dice" }],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural }),
    });
    expect(container.querySelector(".card.system")).not.toBeNull();
    expect(container.querySelector(".chip.system-badge")?.textContent).toBe("System");
    expect(container.querySelector(".seg-text")?.textContent).toBe("Roll rejected: too many dice");
  });
});

describe("MessageCard — whitespace preservation", () => {
  it("preserves a newline in a multi-line plain-text segment via .seg-text's pre-wrap", () => {
    const doc = msgDoc("m1", baseSystem({ content: [{ kind: "text", text: "line one\nline two" }] }));
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    const seg = container.querySelector(".seg-text");
    expect(seg).not.toBeNull();
    expect(seg?.classList.contains("seg-text")).toBe(true);
    expect(seg?.textContent).toBe("line one\nline two");
  });
});

describe("MessageCard — deletion tombstone", () => {
  it("a deleted message shows only the tombstone, suppressing body and actions", () => {
    const doc = msgDoc("m1", baseSystem({ deleted_at: 999, content: [] }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), selfId: "u1", role: "gm" }),
    });
    expect(container.querySelector(".tombstone")).not.toBeNull();
    expect(container.querySelector(".body")).toBeNull();
    expect(container.querySelector(".actions")).toBeNull();
    expect(screen.queryByRole("button", { name: "chat.actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "chat.delete" })).toBeNull();
  });
});

/** Opens the card's actions menu and clicks the item whose accessible name matches.
 * @param name - Matches the menu item's accessible name.
 * @example
 * ```
 * await chooseMenuItem(/^Edit$/);
 * ```
 */
async function chooseMenuItem(name: RegExp): Promise<void> {
  await fireEvent.click(screen.getByRole("button", { name: "chat.actions" }));
  await fireEvent.click(screen.getByRole("menuitem", { name }));
}

/** The accessible names of the open menu's items.
 * @returns The names in display order.
 * @example
 * ```
 * menuItemNames();
 * ```
 */
function menuItemNames(): string[] {
  return screen.getAllByRole("menuitem").map((el) => el.textContent ?? "");
}

describe("MessageCard — moderation actions visibility", () => {
  it("an own message offers Edit and Delete in the menu plus a Delete icon, and no Change audience", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1" }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), selfId: "u1", role: "player" }),
    });
    expect(screen.getByRole("button", { name: "chat.delete" })).not.toBeNull();
    await fireEvent.click(screen.getByRole("button", { name: "chat.actions" }));
    expect(menuItemNames()).toEqual([expect.stringMatching(/^(chat\.edit|Edit)$/), expect.stringMatching(/^(chat\.delete|Delete)$/)]);
    expect(container.querySelector(".actions")).toBeNull();
  });

  it("a GM who is not the owner also gets Change audience, between Edit and Delete", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1" }));
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), selfId: "u2", role: "gm" }),
    });
    await fireEvent.click(screen.getByRole("button", { name: "chat.actions" }));
    expect(menuItemNames()).toEqual([
      expect.stringMatching(/^(chat\.edit|Edit)$/),
      expect.stringMatching(/^(chat\.revise\.open|Change audience)$/),
      expect.stringMatching(/^(chat\.delete|Delete)$/),
    ]);
  });

  it("right-click on the card opens the same menu", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1" }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), selfId: "u1", role: "player" }),
    });
    await fireEvent.contextMenu(container.querySelector("article.card")!);
    expect(menuItemNames()).toHaveLength(2);
  });

  it("another player's message shows no menu button, no Delete icon and no menu on right-click", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1" }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), selfId: "u2", role: "player" }),
    });
    expect(screen.queryByRole("button", { name: "chat.actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "chat.delete" })).toBeNull();
    await fireEvent.contextMenu(container.querySelector("article.card")!);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(container.querySelector(".actions")).toBeNull();
  });

  it("selected text inside the card suppresses the menu", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1" }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), selfId: "u1", role: "player" }),
    });
    const text = container.querySelector(".seg-text")!;
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    await fireEvent.contextMenu(container.querySelector("article.card")!);
    expect(screen.queryByRole("menu")).toBeNull();
    window.getSelection()!.removeAllRanges();
  });
});

describe("MessageCard — edit", () => {
  it("prefills the edit textarea from source when present, preferring it over textOf(content)", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1", source: "raw *markdown* source", content: [{ kind: "html", sanitized_html: "<em>markdown</em>" }] }));
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), selfId: "u1", role: "player" }),
    });
    await chooseMenuItem(/^(chat\.edit|Edit)$/);
    expect((screen.getByLabelText("chat.edit") as HTMLTextAreaElement).value).toBe("raw *markdown* source");
  });

  it("falls back to the concatenated text segments when source is absent", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1", content: [{ kind: "text", text: "hello " }, { kind: "text", text: "world" }] }));
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), selfId: "u1", role: "player" }),
    });
    await chooseMenuItem(/^(chat\.edit|Edit)$/);
    expect((screen.getByLabelText("chat.edit") as HTMLTextAreaElement).value).toBe("hello world");
  });

  it("Save dispatches ctx.chat.edit(messageId, draft) and exits edit mode", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1", content: [{ kind: "text", text: "hi" }] }));
    const edit = vi.fn();
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), selfId: "u1", role: "player", chat: { send: () => Promise.resolve(), edit, delete: () => Promise.resolve(), recalc: () => Promise.resolve(), reviseAudience: () => Promise.resolve(), drawTable: () => Promise.resolve() } }),
    });
    await chooseMenuItem(/^(chat\.edit|Edit)$/);
    const textarea = screen.getByLabelText("chat.edit") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "edited text" } });
    await fireEvent.click(screen.getByText("chat.save"));
    expect(edit).toHaveBeenCalledWith("m1", "edited text");
    expect(screen.queryByLabelText("chat.edit")).toBeNull();
  });

  it("Cancel reverts without calling ctx.chat.edit", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1", content: [{ kind: "text", text: "hi" }] }));
    const edit = vi.fn();
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), selfId: "u1", role: "player", chat: { send: () => Promise.resolve(), edit, delete: () => Promise.resolve(), recalc: () => Promise.resolve(), reviseAudience: () => Promise.resolve(), drawTable: () => Promise.resolve() } }),
    });
    await chooseMenuItem(/^(chat\.edit|Edit)$/);
    await fireEvent.click(screen.getByText("chat.cancel"));
    expect(edit).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("chat.edit")).toBeNull();
  });
});

describe("MessageCard — delete", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("Delete calls ctx.chat.delete only after confirmDialog resolves true", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1" }));
    const del = vi.fn();
    vi.mocked(confirmDialog).mockResolvedValue(true);
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), selfId: "u1", role: "player", chat: { send: () => Promise.resolve(), edit: () => Promise.resolve(), delete: del, recalc: () => Promise.resolve(), reviseAudience: () => Promise.resolve(), drawTable: () => Promise.resolve() } }),
    });
    await fireEvent.click(screen.getByRole("button", { name: "chat.delete" }));
    expect(confirmDialog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ messageKey: "chat.deleteConfirm", danger: true }),
    );
    await vi.waitFor(() => expect(del).toHaveBeenCalledWith("m1"));
  });

  it("Delete does not call ctx.chat.delete when confirmDialog resolves false", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1" }));
    const del = vi.fn();
    vi.mocked(confirmDialog).mockResolvedValue(false);
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), selfId: "u1", role: "player", chat: { send: () => Promise.resolve(), edit: () => Promise.resolve(), delete: del, recalc: () => Promise.resolve(), reviseAudience: () => Promise.resolve(), drawTable: () => Promise.resolve() } }),
    });
    await fireEvent.click(screen.getByRole("button", { name: "chat.delete" }));
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalled());
    // Let the resolved `false` reach the handler before asserting nothing was deleted.
    await new Promise((r) => setTimeout(r, 0));
    expect(del).not.toHaveBeenCalled();
  });
});

describe("MessageCard — revise audience", () => {
  const members = new Map([
    ["u1", "Author"],
    ["u2", "Friend"],
    ["u3", "Other"],
  ]);

  it("never renders the control for a non-GM viewer, even the message's owner", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1" }));
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), selfId: "u1", role: "player", members }),
    });
    await fireEvent.click(screen.getByRole("button", { name: "chat.actions" }));
    expect(screen.queryByRole("menuitem", { name: /^(chat\.revise\.open|Change audience)$/ })).toBeNull();
  });

  it("a GM conceals to a whisper: the author is not offered and the chosen recipients are sent", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1" }));
    const reviseAudience = vi.fn(() => Promise.resolve());
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({
        documents: storeWith(doc),
        selfId: "gm",
        role: "gm",
        members,
        chat: { send: () => Promise.resolve(), edit: () => Promise.resolve(), delete: () => Promise.resolve(), recalc: () => Promise.resolve(), reviseAudience, drawTable: () => Promise.resolve() },
      }),
    });
    await chooseMenuItem(/^(chat\.revise\.open|Change audience)$/);
    await pickOption(screen.getByLabelText("chat.revise.audience"), "whisper");
    expect(screen.queryByLabelText("Author")).toBeNull();
    await fireEvent.click(screen.getByLabelText("Friend"));
    await fireEvent.click(screen.getByText("chat.revise.apply"));
    expect(reviseAudience).toHaveBeenCalledWith("m1", { kind: "whisper", recipients: ["u2"] });
  });

  it("a GM reveals to everyone with a bare public audience", async () => {
    const doc = msgDoc("m1", baseSystem({ user_owner: "u1", audience: { kind: "gm_only" } }));
    const reviseAudience = vi.fn(() => Promise.resolve());
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({
        documents: storeWith(doc),
        selfId: "gm",
        role: "gm",
        members,
        chat: { send: () => Promise.resolve(), edit: () => Promise.resolve(), delete: () => Promise.resolve(), recalc: () => Promise.resolve(), reviseAudience, drawTable: () => Promise.resolve() },
      }),
    });
    await chooseMenuItem(/^(chat\.revise\.open|Change audience)$/);
    expect((await readOptions(screen.getByLabelText("chat.revise.audience"))).selected).toBe("gm_only");
    await pickOption(screen.getByLabelText("chat.revise.audience"), "public");
    await fireEvent.click(screen.getByText("chat.revise.apply"));
    expect(reviseAudience).toHaveBeenCalledWith("m1", { kind: "public" });
  });
});

describe("MessageCard actor-name navigation", () => {
  it("renders the actor name as a button that opens the actor doc when present in the store", async () => {
    const actor = buildActorDoc("w1", "Goblin", actorEngine(), "a1");
    const doc = msgDoc("m1", baseSystem({ actor_owner: { kind: "actor", actor_id: "a1" } }));
    const opened: unknown[] = [];
    const { getByRole } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(actor, doc), openDocument: (r) => opened.push(r), t: fakeT, plural: fakePlural }),
    });
    await fireEvent.click(getByRole("button", { name: /Goblin/ }));
    expect(opened).toEqual([{ docId: "a1" }]);
  });

  it("renders the token name as a button that opens the token when present in the store", async () => {
    const actor = buildActorDoc("w1", "Goblin", actorEngine(), "a1");
    const token = buildTokenFromActor("w1", "scene1", actor, "instance", { x: 0, y: 0 }, { w: 100, h: 100 }, "token1");
    const doc = msgDoc("m1", baseSystem({ actor_owner: { kind: "token_instance", token_id: "token1" } }));
    const opened: unknown[] = [];
    const { getByRole } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(actor, token, doc), openDocument: (r) => opened.push(r), t: fakeT, plural: fakePlural }),
    });
    await fireEvent.click(getByRole("button", { name: /Goblin/ }));
    expect(opened).toEqual([{ tokenId: "token1" }]);
  });

  it("renders plain text (no button) when the referenced actor is absent (no READ)", () => {
    const doc = msgDoc("m1", baseSystem({ actor_owner: { kind: "actor", actor_id: "gone" } }));
    const { queryByRole, container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), openDocument: () => {} }),
    });
    expect(queryByRole("button", { name: /Goblin/ })).toBeNull();
    expect(container.querySelector(".actor-name")).toBeNull();
  });
});

describe("MessageCard — actor attribution + redaction fixtures (real resolveTokenActor inputs)", () => {
  it("resolves an actor_owner{kind:'actor'} to the actor's real name", () => {
    const actor = buildActorDoc("w1", "Grog", actorEngine(), "actor1");
    const doc = msgDoc("m1", baseSystem({ actor_owner: { kind: "actor", actor_id: "actor1" } }));
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(actor, doc) }) });
    expect(container.querySelector(".actor-name")?.textContent).toBe("(Grog)");
  });

  it("resolves an actor_owner{kind:'token_instance'} to the embedded instance's real name", () => {
    const actor = buildActorDoc("w1", "Grog", actorEngine(), "actor1");
    const token = buildTokenFromActor("w1", "scene1", actor, "instance", { x: 0, y: 0 }, { w: 100, h: 100 }, "token1");
    const doc = msgDoc("m1", baseSystem({ actor_owner: { kind: "token_instance", token_id: "token1" } }));
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(actor, token, doc) }) });
    expect(container.querySelector(".actor-name")?.textContent).toBe("(Grog)");
  });

  it("a hidden actor name (server-redacted: /name nulled) renders the displayName fallback for a non-GM viewer", () => {
    // Simulates what a non-owner, non-GM player actually receives on the wire once the
    // server nulls an OwnerOrGm-tiered `/name` (envelope field) — redaction nulls the
    // field, it does not strip the key (documents-permissions redaction invariant).
    const actor = buildActorDoc("w1", null, actorEngine({ displayName: "The Mysterious Figure" }), "actor1");
    const doc = msgDoc("m1", baseSystem({ actor_owner: { kind: "actor", actor_id: "actor1" } }));
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(actor, doc), role: "player", selfId: "someone-else" }) });
    expect(container.querySelector(".actor-name")?.textContent).toBe("(The Mysterious Figure)");
  });

  it("a dangling token_instance reference fails closed (no actor name shown, no throw)", () => {
    const doc = msgDoc("m1", baseSystem({ actor_owner: { kind: "token_instance", token_id: "does-not-exist" } }));
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    expect(container.querySelector(".actor-name")).toBeNull();
    expect(container.querySelector(".author")).not.toBeNull(); // rest of the header still renders
  });

  it("a dangling actor reference fails closed (no actor name shown, no throw)", () => {
    const doc = msgDoc("m1", baseSystem({ actor_owner: { kind: "actor", actor_id: "does-not-exist" } }));
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    expect(container.querySelector(".actor-name")).toBeNull();
    expect(container.querySelector(".author")).not.toBeNull(); // rest of the header still renders
  });

  it("a message with no actor_owner shows no actor-name span", () => {
    const doc = msgDoc("m1", baseSystem());
    const { container } = render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc) }) });
    expect(container.querySelector(".actor-name")).toBeNull();
  });
});

describe("doc_link segments", () => {
  it("renders a resolvable doc_link as a clickable button using the stored label", () => {
    const target = msgDoc("doc1", baseSystem());
    const doc = msgDoc("m1", baseSystem({
      content: [{ kind: "doc_link", target: { kind: "doc", doc_id: "doc1" }, label: "My Doc" }],
    }));
    const opened: unknown[] = [];
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(target, doc), openDocument: (r: unknown) => opened.push(r) }),
    });
    fireEvent.click(screen.getByText("My Doc"));
    expect(opened).toEqual([{ docId: "doc1", embeddedPath: undefined }]);
  });

  it("renders a resolvable doc_link with an embedded_path, passed through to openDocument", () => {
    const target = msgDoc("doc1", baseSystem());
    const doc = msgDoc("m1", baseSystem({
      content: [{ kind: "doc_link", target: { kind: "doc", doc_id: "doc1", embedded_path: "/embedded/actor/0" }, label: "My Item" }],
    }));
    const opened: unknown[] = [];
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(target, doc), openDocument: (r: unknown) => opened.push(r) }),
    });
    fireEvent.click(screen.getByText("My Item"));
    expect(opened).toEqual([{ docId: "doc1", embeddedPath: "/embedded/actor/0" }]);
  });

  it("renders a resolvable token doc_link as a clickable button", () => {
    const token = msgDoc("tok1", baseSystem());
    const doc = msgDoc("m1", baseSystem({
      content: [{ kind: "doc_link", target: { kind: "token", token_id: "tok1" }, label: "Goblin" }],
    }));
    const opened: unknown[] = [];
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(token, doc), openDocument: (r: unknown) => opened.push(r) }),
    });
    fireEvent.click(screen.getByText("Goblin"));
    expect(opened).toEqual([{ tokenId: "tok1" }]);
  });

  it("a dangling doc_link target fails closed to inert text, no throw", () => {
    const doc = msgDoc("m1", baseSystem({
      content: [{ kind: "doc_link", target: { kind: "doc", doc_id: "gone" }, label: "Ghost Doc" }],
    }));
    render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc) }),
    });
    expect(screen.getByText("Ghost Doc").tagName).toBe("SPAN");
  });
});

describe("MessageCard — chat-card extensions", () => {
  /** A message document carrying an opaque `system` payload. */
  function msgWithSystem(system: Record<string, unknown>): WireDocument {
    return { ...msgDoc("m1", baseSystem()), system };
  }

  /** Registers a probe extension; `name` is the probe's rendered identity. */
  function addProbe(
    registry: ContributionRegistry,
    id: string,
    meta: ChatCardExtensionMeta,
    module?: string,
  ): () => void {
    return registry.contribute(
      { id, contract: CHAT_CARD_EXTENSION_CONTRACT, component: ExtensionProbe, props: { name: id }, chatCardExtension: meta },
      { module },
    );
  }

  it("renders a matching extension with the opaque system payload and the parsed message body", () => {
    const contributions = new ContributionRegistry();
    addProbe(contributions, "a", { priority: 0, match: (system) => (system as { tag?: string }).tag === "yes" });
    const doc = msgWithSystem({ tag: "yes" });
    render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc), contributions }) });
    expect(screen.getByTestId("ext-probe").textContent).toBe("a:yes:general");
  });

  it("does not render an extension whose match returns false", () => {
    const contributions = new ContributionRegistry();
    addProbe(contributions, "a", { priority: 0, match: () => false });
    const doc = msgWithSystem({ tag: "yes" });
    render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc), contributions }) });
    expect(screen.queryByTestId("ext-probe")).toBeNull();
  });

  it("renders no extension for a message whose system is empty", () => {
    const contributions = new ContributionRegistry();
    addProbe(contributions, "a", { priority: 0, match: (system) => "tag" in (system as object) });
    const doc = msgWithSystem({});
    render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc), contributions }) });
    expect(screen.queryByTestId("ext-probe")).toBeNull();
    expect(screen.getByText("hello")).toBeTruthy();
  });

  it("renders extensions in descending priority, ties by module id", () => {
    const contributions = new ContributionRegistry();
    addProbe(contributions, "low", { priority: 1 }, "m-a");
    addProbe(contributions, "high", { priority: 5 }, "m-z");
    addProbe(contributions, "tie-b", { priority: 1 }, "m-b");
    const doc = msgWithSystem({ tag: "t" });
    render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc), contributions }) });
    expect(screen.getAllByTestId("ext-probe").map((n) => n.textContent?.split(":")[0])).toEqual(["high", "low", "tie-b"]);
  });

  it("mounts an extension registered after the card is on screen", async () => {
    const contributions = new ContributionRegistry();
    const doc = msgWithSystem({ tag: "t" });
    render(MessageCard, { props: { message: doc, showChannel: false }, context: setAppContextForTest({ documents: storeWith(doc), contributions }) });
    expect(screen.queryByTestId("ext-probe")).toBeNull();
    addProbe(contributions, "late", { priority: 0 });
    expect((await screen.findByTestId("ext-probe")).textContent).toBe("late:t:general");
  });
});

describe("MessageCard — blind rolls", () => {
  const blindCopy = (content: unknown[]) =>
    msgDoc("m1", baseSystem({ kind: "roll", audience: { kind: "blind" }, content }));

  it("shows a reader the server withheld the roll from only a 'rolled blind' card, with no formula or digits", () => {
    const doc = blindCopy([{ kind: "roll_embed", roll_id: "r1" }]);
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural, role: "player" }),
    });
    expect(container.querySelector("[data-testid='blind-roll-card']")?.textContent).toBe("chat.blind.rolled");
    expect(container.querySelector(".roll-block")).toBeNull();
    expect(container.querySelector(".roll-pending")).toBeNull();
    expect(container.querySelector("[data-testid='blind-badge']")).toBeNull();
    expect(container.querySelector(".body")?.textContent).not.toMatch(/\d/);
  });

  it("shows the GM the full roll and a blind badge", () => {
    const doc = blindCopy([{ kind: "roll_embed", formula: "2d6+1", outcome: rollOutcome({ total: 9 }), roll_id: "r1" }]);
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural, role: "gm" }),
    });
    expect(container.querySelector(".roll-formula")?.textContent).toBe("2d6+1");
    expect(container.querySelector(".roll-total")?.textContent).toBe("9");
    expect(container.querySelector("[data-testid='blind-badge']")?.textContent).toBe("chat.blind.badge");
    expect(container.querySelector("[data-testid='blind-roll-card']")).toBeNull();
  });

  it("shows a withheld table draw as the same card, with no row label", () => {
    const doc = blindCopy([{ kind: "table_draw", table_id: "t1", table_name: "Loot", roll_id: "d1" }]);
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural, role: "player" }),
    });
    expect(container.querySelector("[data-testid='blind-roll-card']")).not.toBeNull();
    expect(container.querySelector(".table-draw-no-row")).toBeNull();
  });

  it("offers the GM the blind audience when revising a blind message", async () => {
    const doc = blindCopy([{ kind: "roll_embed", formula: "1d6", outcome: rollOutcome(), roll_id: "r1" }]);
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), t: fakeT, plural: fakePlural, role: "gm" }),
    });
    await chooseMenuItem(/^(chat\.revise\.open|Change audience)$/);
    const select = container.querySelector(".revise-box [aria-haspopup='listbox']") as HTMLElement;
    expect(select).not.toBeNull();
    expect((await readOptions(select)).selected).toBe("blind");
  });
});

describe("MessageCard — recalc menu is collapsed", () => {
  it("keeps the per-die recalc controls inside a closed details until opened", () => {
    const doc = msgDoc("m1", baseSystem({
      kind: "roll",
      content: [{
        kind: "roll_embed", formula: "1d6", outcome: rollOutcome(), roll_id: "roll-1",
        raw: { dice: [{ id: 0, kind: { Numeric: { min: 1, max: 6 } }, natural: 4 }], group_spans: [[0, 1]] },
      }],
    }));
    const { container } = render(MessageCard, {
      props: { message: doc, showChannel: false },
      context: setAppContextForTest({ documents: storeWith(doc), role: "gm" }),
    });
    const details = container.querySelector("details.recalc") as HTMLDetailsElement;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toContain("chat.roll.editRoll");
    expect(details.querySelector(".recalc-menu")).not.toBeNull();
    expect(details.querySelectorAll("button").length).toBeGreaterThan(0);
  });
});
