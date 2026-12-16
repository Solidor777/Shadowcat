import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/svelte";
import { pickOption, readOptions, setAppContextForTest } from "@shadowcat/ui-kit/test";
import type { AppContext } from "@shadowcat/ui-kit";
import { SpeakAsToken, TokenSelection } from "@shadowcat/ui-kit";
import { DocumentStore, buildActorDoc, buildSceneDoc, buildTokenDoc, MAX_MESSAGE_CHARS, pushChatHistory, type WireAudience, type WireCommand, type WireDocument, type ChatComposerSendPayload } from "@shadowcat/core";
import type { WorldRole } from "@shadowcat/types";
import Composer from "./Composer.svelte";
import composerSource from "./Composer.svelte?raw";
import { COMPOSER_COMPACT_MAX_HEIGHT_PX, COMPOSER_COMPACT_MAX_PX, COMPOSER_HORIZONTAL_MIN_PX, composerLayoutPreference } from "./layout.svelte";
import { emoteOverTokenPreference } from "./emotePreference.svelte";
import { buildChatSettingsDoc } from "@shadowcat/core/test";

/** The size callback of the stubbed `ResizeObserver` the composer registered, or `null` before one exists. */
let reportSize: ((width: number) => void) | null = null;

beforeEach(() => {
  composerLayoutPreference.set("auto");
  emoteOverTokenPreference.set(true);
  reportSize = null;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      /** Remembers the callback so a test can report a width. */
      constructor(callback: ResizeObserverCallback) {
        reportSize = (width) => callback([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      /** Starts observing; the stub reports only when a test says so. */
      observe(): void {}
      /** Stops observing. */
      disconnect(): void {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Reports `width` as the composer's measured width.
 * @param width The width in CSS pixels.
 * @example
 * ```
 * // internal; used by the layout tests
 * setComposerWidth(600);
 * ```
 */
function setComposerWidth(width: number): void {
  reportSize?.(width);
}

/** The speak-as picker's trigger button.
 * @returns The trigger element.
 * @example
 * ```
 * // internal; used by the speak-as tests
 * speakAsPicker();
 * ```
 */
function speakAsPicker(): HTMLElement {
  return screen.getByLabelText(/^chat\.composer\.speakAs(: .*)?$/);
}

/** The roll picker's trigger button.
 * @returns The trigger element.
 * @example
 * ```
 * // internal; used by the roll tests
 * rollPicker();
 * ```
 */
function rollPicker(): HTMLElement {
  return screen.getByTestId("roll-mode");
}

const publicAudience: WireAudience = { kind: "public" };
const gmAudience: WireAudience = { kind: "gm_only" };

const cmd = (ops: WireCommand["ops"]) => ({ seq: 1, world_id: "w1", author: "a", ts: 0, ops });
function storeWith(...docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand(cmd(docs.map((doc) => ({ op: "create" as const, doc }))));
  return s;
}

/** `buildActorDoc` seeds `owner: null`; tests that need an owned actor
 * set it directly, mirroring how the server stamps `owner` on Create. */
function ownedActor(id: string, owner: string, name: string): WireDocument {
  return { ...buildActorDoc("w1", name, { displayName: name, visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, id), owner };
}

function renderComposer(
  opts: {
    audience?: WireAudience;
    send?: ReturnType<typeof vi.fn<(o: unknown) => Promise<void>>>;
    documents?: DocumentStore;
    role?: WorldRole;
    selfId?: string;
    searchDocuments?: AppContext["searchDocuments"];
    speakAsToken?: SpeakAsToken;
    pickAsset?: AppContext["pickAsset"];
    hooks?: AppContext["hooks"];
    uiState?: AppContext["uiState"];
    members?: Map<string, string>;
    sendEmote?: AppContext["sendEmote"];
    tokenSelection?: TokenSelection;
    viewedSceneId?: string | null;
    panelHeight?: number;
  } = {},
) {
  const send = opts.send ?? vi.fn<(o: unknown) => Promise<void>>(async () => {});
  const context = setAppContextForTest({
    chat: { send, edit: vi.fn(async () => {}), delete: vi.fn(async () => {}), recalc: vi.fn(async () => {}), reviseAudience: vi.fn(async () => {}), drawTable: vi.fn(async () => {}) },
    documents: opts.documents ?? new DocumentStore(),
    role: opts.role ?? "player",
    selfId: opts.selfId ?? "u-self",
    searchDocuments: opts.searchDocuments,
    speakAsToken: opts.speakAsToken,
    pickAsset: opts.pickAsset,
    hooks: opts.hooks,
    uiState: opts.uiState,
    members: opts.members,
    sendEmote: opts.sendEmote,
    tokenSelection: opts.tokenSelection,
    viewedSceneId: opts.viewedSceneId,
  });
  render(Composer, { props: { channel: "general", audience: opts.audience ?? publicAudience, placeholderName: "Alice", panelHeight: opts.panelHeight ?? COMPOSER_COMPACT_MAX_HEIGHT_PX }, context });
  return { send };
}

/** A world store seeded with a `chat-settings` singleton whose `images` toggle
 * is set to `enabled`. */
function storeWithImagesToggle(enabled: boolean): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "a",
    ts: 0,
    ops: [{
      op: "create",
      doc: buildChatSettingsDoc(
        "w1",
        { markdown: null, html: null, images: enabled, hyperlinks: null, emails: null, link_previews: null, blind_visible_to_players: null, blind_visible_to_actor_owner: null },
        "chat1",
      ),
    }],
  });
  return s;
}

/** A `uiState` seam whose chat history is a real bounded list, as the shell keeps it. */
function historyState(initial: string[] = []): AppContext["uiState"] & { history: string[] } {
  const state = {
    history: [...initial],
    getPanelLayout: () => null,
    setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {},
    getChatRead: () => null,
    setChatRead: () => {},
    getChatHistory: () => state.history,
    pushChatHistory: (text: string) => {
      state.history = pushChatHistory(state.history, text);
    },
  };
  return state;
}

describe("Composer — sent-text history recall", () => {
  /** Puts the caret at `at` with a collapsed selection. */
  function caretAt(textarea: HTMLTextAreaElement, at: number): void {
    textarea.setSelectionRange(at, at);
  }

  it("records the raw typed text on send, command prefix included", async () => {
    const uiState = historyState();
    renderComposer({ uiState });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "  /roll 1d6  " } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(uiState.history).toEqual(["/roll 1d6"]));
  });

  it("records nothing when the send hook vetoes", async () => {
    const uiState = historyState();
    const hooks = { emitMutate: async (_n: string, p: unknown) => ({ ...(p as object), cancel: true }) } as unknown as AppContext["hooks"];
    renderComposer({ uiState, hooks });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "vetoed" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(uiState.history).toEqual([]);
  });

  it("ArrowUp at the start recalls the newest entry, then older ones; ArrowDown walks back", async () => {
    renderComposer({ uiState: historyState(["first", "second"]) });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("second");
    await fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("first");
    await fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("first");
    await fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(textarea.value).toBe("second");
  });

  it("stepping down past the newest entry restores the unsent draft", async () => {
    renderComposer({ uiState: historyState(["old"]) });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "work in progress" } });
    caretAt(textarea, 0);
    await fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("old");
    await fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(textarea.value).toBe("work in progress");
  });

  it("leaves ArrowUp alone when the caret is not at the start", async () => {
    renderComposer({ uiState: historyState(["old"]) });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "line one\nline two" } });
    caretAt(textarea, 12);
    await fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("line one\nline two");
  });

  it("leaves ArrowUp alone while text is selected", async () => {
    renderComposer({ uiState: historyState(["old"]) });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "abc" } });
    textarea.setSelectionRange(0, 3);
    await fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("abc");
  });

  it("leaves ArrowDown alone when no entry is recalled", async () => {
    renderComposer({ uiState: historyState(["old"]) });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "abc" } });
    caretAt(textarea, 3);
    await fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(textarea.value).toBe("abc");
  });

  it("does nothing with an empty history", async () => {
    renderComposer({ uiState: historyState() });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("");
  });

  it("editing a recalled entry makes it the new draft", async () => {
    renderComposer({ uiState: historyState(["old", "newer"]) });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.keyDown(textarea, { key: "ArrowUp" });
    await fireEvent.input(textarea, { target: { value: "newer plus" } });
    caretAt(textarea, 0);
    await fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("newer");
    await fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(textarea.value).toBe("newer plus");
  });

  it("a recalled entry can be sent again and joins the history as newest", async () => {
    const uiState = historyState(["a", "b"]);
    const { send } = renderComposer({ uiState });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.keyDown(textarea, { key: "ArrowUp" });
    await fireEvent.keyDown(textarea, { key: "ArrowUp" });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: "a" }));
    await waitFor(() => expect(uiState.history).toEqual(["a", "b", "a"]));
  });

  it("a second composer on the same state sees the recorded history", async () => {
    const uiState = historyState();
    const first = renderComposer({ uiState });
    const textarea = screen.getAllByRole("textbox")[0] as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "persisted" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(uiState.history).toEqual(["persisted"]));
    expect(first.send).toHaveBeenCalled();
    renderComposer({ uiState });
    const second = screen.getAllByRole("textbox")[1] as HTMLTextAreaElement;
    await fireEvent.keyDown(second, { key: "ArrowUp" });
    expect(second.value).toBe("persisted");
  });
});

describe("Composer — sending", () => {
  it("Enter sends trimmed content with the given channel/audience and clears", async () => {
    const { send } = renderComposer();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "  hello world  " } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "hello world", audience: publicAudience });
    expect(textarea.value).toBe("");
  });

  it("Shift+Enter does not send and inserts a newline instead", async () => {
    const { send } = renderComposer();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "line one" } });
    await fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(send).not.toHaveBeenCalled();
  });

  it("blocks sending empty content", async () => {
    const { send } = renderComposer();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).not.toHaveBeenCalled();
  });

  it("blocks sending whitespace-only content", async () => {
    const { send } = renderComposer();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "   \n  " } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).not.toHaveBeenCalled();
  });

  it("blocks sending content over MAX_MESSAGE_CHARS and shows the counter", async () => {
    const { send } = renderComposer();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    const overLong = "a".repeat(MAX_MESSAGE_CHARS + 1);
    await fireEvent.input(textarea, { target: { value: overLong } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByText("chat.composer.count")).toBeTruthy();
  });

  it("shows the counter once nearing the cap but not for short messages", async () => {
    const textarea = (() => {
      renderComposer();
      return screen.getByRole("textbox") as HTMLTextAreaElement;
    })();
    await fireEvent.input(textarea, { target: { value: "short" } });
    expect(screen.queryByText("chat.composer.count")).toBeNull();
    const nearCap = "a".repeat(MAX_MESSAGE_CHARS - 100);
    await fireEvent.input(textarea, { target: { value: nearCap } });
    expect(screen.getByText("chat.composer.count")).toBeTruthy();
  });

  it("passes a gm_only audience prop through verbatim to ctx.chat.send", async () => {
    const { send } = renderComposer({ audience: gmAudience });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "secret" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "secret", audience: gmAudience });
  });

  it("the roll picker shows Public at mount and sends a roll unchanged", async () => {
    const { send } = renderComposer();
    expect(rollPicker().textContent?.trim()).toBe("chat.composer.rollModePublic");
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "/r 1d20" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "/r 1d20", audience: publicAudience });
  });

  it("Blind puts the blind command in front of a roll on send and the picker keeps reading Blind", async () => {
    const { send } = renderComposer();
    await pickOption(screen.getByLabelText(/^chat\.composer\.rollMode(: .*)?$/), "chat.composer.rollModeBlind");
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "/r 1d20" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "/blindroll 1d20", audience: publicAudience });
    expect(rollPicker().textContent?.trim()).toBe("chat.composer.rollModeBlind");
    await fireEvent.input(textarea, { target: { value: "/roll 2d6" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenLastCalledWith({ channel: "general", content: "/blindroll 2d6", audience: publicAudience });
  });

  it("Self puts the self command in front of a roll", async () => {
    const { send } = renderComposer();
    await pickOption(screen.getByLabelText(/^chat\.composer\.rollMode(: .*)?$/), "chat.composer.rollModeSelf");
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "/roll 2d6" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "/selfroll 2d6", audience: publicAudience });
  });

  it("a typed /selfroll wins over the Blind picker", async () => {
    const { send } = renderComposer();
    await pickOption(screen.getByLabelText(/^chat\.composer\.rollMode(: .*)?$/), "chat.composer.rollModeBlind");
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "/selfroll /r 1d20" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "/selfroll /r 1d20", audience: publicAudience });
  });

  it("a message that is not a roll is sent unchanged whatever the picker reads", async () => {
    const { send } = renderComposer();
    await pickOption(screen.getByLabelText(/^chat\.composer\.rollMode(: .*)?$/), "chat.composer.rollModeBlind");
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "hello there" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "hello there", audience: publicAudience });
  });

  it("sends a slash-command body verbatim without any client-side parsing", async () => {
    const { send } = renderComposer();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "/roll 1d6" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "/roll 1d6", audience: publicAudience });
  });

  it("allows sending when trimmed length is under the cap even if raw padded length is over", async () => {
    const { send } = renderComposer();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    const padding = " ".repeat(MAX_MESSAGE_CHARS);
    const paddedValue = `${padding}hello${padding}`;
    await fireEvent.input(textarea, { target: { value: paddedValue } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "hello", audience: publicAudience });
  });

  it("does not send on Enter while an IME composition is in progress", async () => {
    const { send } = renderComposer();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "こんにちは" } });
    await fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
    expect(send).not.toHaveBeenCalled();
  });

  it("clicking Send also sends", async () => {
    const { send } = renderComposer();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "via button" } });
    await fireEvent.click(screen.getByText("chat.composer.send"));
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "via button", audience: publicAudience });
  });

  it("surfaces a server rejection inline instead of the message silently vanishing", async () => {
    const send = vi
      .fn<(o: unknown) => Promise<void>>()
      .mockRejectedValue(new Error("Rate limit exceeded, try again shortly."));
    renderComposer({ send });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "spam" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledTimes(1);
    // Cleared optimistically, then restored once the rejection resolves (the composer
    // sat empty in between, so the draft is not lost) alongside the surfaced error.
    expect(await screen.findByText(/Rate limit exceeded/i)).toBeTruthy();
    expect(textarea.value).toBe("spam");
  });

  it("restores the sent draft into the composer when the send rejects and nothing new was typed", async () => {
    let rejectSend!: (e: Error) => void;
    const send = vi.fn<(o: unknown) => Promise<void>>(
      () => new Promise<void>((_resolve, reject) => { rejectSend = reject; }),
    );
    renderComposer({ send });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "spam" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    // Optimistic clear fires immediately; the send itself is still in flight.
    expect(textarea.value).toBe("");
    rejectSend(new Error("Rate limit exceeded, try again shortly."));
    await screen.findByText(/Rate limit exceeded/i);
    // The composer sat empty the whole time — the rejected draft is restored.
    expect(textarea.value).toBe("spam");
  });

  it("keeps newly typed text when the send rejects, never overwriting it with the failed draft", async () => {
    let rejectSend!: (e: Error) => void;
    const send = vi.fn<(o: unknown) => Promise<void>>(
      () => new Promise<void>((_resolve, reject) => { rejectSend = reject; }),
    );
    renderComposer({ send });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "spam" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(textarea.value).toBe("");
    // The author starts a fresh message before the rejection surfaces.
    await fireEvent.input(textarea, { target: { value: "already typing something new" } });
    rejectSend(new Error("Rate limit exceeded, try again shortly."));
    await screen.findByText(/Rate limit exceeded/i);
    expect(textarea.value).toBe("already typing something new");
  });

  it("an earlier send's rejection never restores its draft over a later send, and the later rejection still restores", async () => {
    const rejectors: Array<(e: Error) => void> = [];
    const send = vi.fn<(o: unknown) => Promise<void>>(
      () => new Promise<void>((_resolve, reject) => { rejectors.push(reject); }),
    );
    renderComposer({ send });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "first" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    await fireEvent.input(textarea, { target: { value: "second" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledTimes(2);
    expect(textarea.value).toBe("");
    // The first send rejects after the second send's own optimistic clear: the box is empty,
    // but it is empty because of the LATER send, so the stale first draft stays out of it.
    rejectors[0](new Error("First send rejected."));
    await screen.findByText(/First send rejected/i);
    expect(textarea.value).toBe("");
    // The second, latest send rejecting restores its own draft.
    rejectors[1](new Error("Second send rejected."));
    await screen.findByText(/Second send rejected/i);
    expect(textarea.value).toBe("second");
  });

  it("an earlier send's rejection never restores its draft while a later send is still in its pre-send hook", async () => {
    const rejectors: Array<(e: Error) => void> = [];
    const send = vi.fn<(o: unknown) => Promise<void>>(
      () => new Promise<void>((_resolve, reject) => { rejectors.push(reject); }),
    );
    let resolveSecondHook!: (p: ChatComposerSendPayload) => void;
    let hookCalls = 0;
    const emitMutate = vi.fn(async (_name: string, payload: ChatComposerSendPayload) => {
      hookCalls += 1;
      if (hookCalls === 1) return payload;
      return new Promise<ChatComposerSendPayload>((resolve) => { resolveSecondHook = resolve; });
    });
    const hooks = { emitMutate } as unknown as AppContext["hooks"];
    renderComposer({ send, hooks });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "first" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledTimes(1);
    // The second attempt starts and parks in its hook; the author then empties the box.
    await fireEvent.input(textarea, { target: { value: "second" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    await fireEvent.input(textarea, { target: { value: "" } });
    // The first send rejects while the second attempt is still in its hook: the box is empty,
    // but a later attempt has begun, so the stale first draft stays out of it.
    rejectors[0](new Error("First send rejected."));
    await screen.findByText(/First send rejected/i);
    expect(textarea.value).toBe("");
    resolveSecondHook({ text: "second", cancel: false });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(textarea.value).toBe("");
  });

  it("an earlier send's rejection never restores its draft after a later attempt is vetoed and the box emptied", async () => {
    const rejectors: Array<(e: Error) => void> = [];
    const send = vi.fn<(o: unknown) => Promise<void>>(
      () => new Promise<void>((_resolve, reject) => { rejectors.push(reject); }),
    );
    let hookCalls = 0;
    const emitMutate = vi.fn(async (_name: string, payload: ChatComposerSendPayload) => {
      hookCalls += 1;
      if (hookCalls === 1) return payload;
      return { ...payload, cancel: true };
    });
    const hooks = { emitMutate } as unknown as AppContext["hooks"];
    renderComposer({ send, hooks });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "first" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledTimes(1);
    // The second attempt is vetoed by its hook: it claims a generation but never dispatches,
    // and a veto leaves its own draft in the box.
    await fireEvent.input(textarea, { target: { value: "second" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    await vi.waitFor(() => expect(emitMutate).toHaveBeenCalledTimes(2));
    expect(send).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe("second");
    // The author empties the box by hand; the first send's rejection then surfaces into an
    // empty box, but a later attempt has begun, so the stale first draft stays out of it.
    await fireEvent.input(textarea, { target: { value: "" } });
    rejectors[0](new Error("First send rejected."));
    await screen.findByText(/First send rejected/i);
    expect(textarea.value).toBe("");
  });

  // The in-flight guard is scoped to the `chat:composer-send` hook's own await, never to
  // `ctx.chat.send`'s returned promise — an ordinary accepted chat op settles that promise only
  // on the wire client's silence timeout (no ack frame exists for a successful send), so a guard
  // held open across it would disable Send for that whole window on every ordinary message. A
  // pending HOOK is what these two tests hold open instead.
  it("a second Enter before the pre-send hook resolves does not invoke the hook or send twice", async () => {
    let resolveHook!: (p: ChatComposerSendPayload) => void;
    const emitMutate = vi.fn(
      async () => new Promise<ChatComposerSendPayload>((resolve) => { resolveHook = resolve; }),
    );
    const hooks = { emitMutate } as unknown as AppContext["hooks"];
    const { send } = renderComposer({ hooks });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "first" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    // The pre-send hook is still pending: a second rapid Enter must be dropped by the
    // in-flight guard, not queue a second hook call.
    await fireEvent.input(textarea, { target: { value: "second" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(emitMutate).toHaveBeenCalledTimes(1);
    resolveHook({ text: "first", cancel: false });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });

  it("the Send button stays disabled while the pre-send hook is still pending, even once new text is typed", async () => {
    let resolveHook!: (p: ChatComposerSendPayload) => void;
    const hooks: AppContext["hooks"] = {
      emitMutate: (async () =>
        new Promise<ChatComposerSendPayload>((resolve) => { resolveHook = resolve; })) as unknown as AppContext["hooks"]["emitMutate"],
    };
    renderComposer({ hooks });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "first" } });
    const button = screen.getByText("chat.composer.send") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    await fireEvent.click(button);
    // `canSend` alone would allow this — the button must stay disabled on the in-flight guard.
    await fireEvent.input(textarea, { target: { value: "second" } });
    expect(button.disabled).toBe(true);
    resolveHook({ text: "first", cancel: false });
    // The guard releases once the hook settles and the send is dispatched — it does not wait
    // for `ctx.chat.send`'s own promise (see the two tests' shared comment above).
    await waitFor(() => expect(button.disabled).toBe(false));
  });

  it("a SYNCHRONOUS throw from ctx.chat.send still surfaces the error and clears the in-flight guard", async () => {
    // A `.finally()` chained only onto the promise `ctx.chat.send` returns can never run when
    // the call itself throws before returning a promise at all — the guarded region's own
    // `try`/`finally` is what closes that gap. A synchronous throw happens before the optimistic
    // clear, so the draft is left in place (not silently discarded) — the author's next Enter
    // resubmits the same text.
    const send = vi.fn(() => {
      throw new Error("Synchronous failure.");
    });
    renderComposer({ send: send as unknown as ReturnType<typeof vi.fn<(o: unknown) => Promise<void>>> });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "boom" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Synchronous failure/i)).toBeTruthy();
    // The in-flight guard cleared (not stuck `true` forever): the Send button is enabled again,
    // since `canSend` and `!sending` both hold — a second, real attempt is possible.
    const button = screen.getByText("chat.composer.send") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("clears a prior rejection notice once the author starts typing again", async () => {
    const send = vi
      .fn<(o: unknown) => Promise<void>>()
      .mockRejectedValue(new Error("Message is too long."));
    renderComposer({ send });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "x" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(await screen.findByText(/too long/i)).toBeTruthy();
    await fireEvent.input(textarea, { target: { value: "y" } });
    expect(screen.queryByText(/too long/i)).toBeNull();
  });

  it("keeps text typed while a slow chat:composer-send hook is in flight, instead of discarding it on the optimistic clear", async () => {
    let resolveHook!: (p: ChatComposerSendPayload) => void;
    const hooks: AppContext["hooks"] = {
      emitMutate: (async (_name: string, payload: unknown) =>
        new Promise<ChatComposerSendPayload>((resolve) => {
          resolveHook = resolve;
          void payload;
        })) as unknown as AppContext["hooks"]["emitMutate"],
    };
    const { send } = renderComposer({ hooks });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "first draft" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    // The hook is still pending — the author keeps typing before it resolves.
    await fireEvent.input(textarea, { target: { value: "first draft, more" } });
    resolveHook({ text: "first draft", cancel: false });
    await waitFor(() => expect(send).toHaveBeenCalledWith({ channel: "general", content: "first draft", audience: publicAudience }));
    // The optimistic clear must not discard text typed during the hook's await.
    expect(textarea.value).toBe("first draft, more");
  });

  it("still clears the input on the optimistic path when the draft is unchanged while the hook resolves", async () => {
    let resolveHook!: (p: ChatComposerSendPayload) => void;
    const hooks: AppContext["hooks"] = {
      emitMutate: (async (_name: string, payload: unknown) =>
        new Promise<ChatComposerSendPayload>((resolve) => {
          resolveHook = resolve;
          void payload;
        })) as unknown as AppContext["hooks"]["emitMutate"],
    };
    renderComposer({ hooks });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "unchanged" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    resolveHook({ text: "unchanged", cancel: false });
    await waitFor(() => expect(textarea.value).toBe(""));
  });
});

/** A `chat:composer-send`-only fake for `AppContext.hooks` — this test suite's target hook is
 * the only one the composer emits, so a real per-name-keyed `HookBus` would add indirection
 * with no coverage benefit.
 * @param transform Applied to the `ChatComposerSendPayload` the composer emits.
 * @returns The fake `AppContext["hooks"]`.
 * @example
 * ```
 * // internal; used by this suite's own test cases
 * fakeHooks((p) => ({ ...p, cancel: true }));
 * ```
 */
function fakeHooks(transform: (p: ChatComposerSendPayload) => ChatComposerSendPayload): AppContext["hooks"] {
  return {
    emitMutate: (async (_name: string, payload: unknown) => transform(payload as ChatComposerSendPayload)) as unknown as AppContext["hooks"]["emitMutate"],
  };
}

describe("Composer — pre-send interception hook", () => {
  it("sends the text a listener rewrote via chat:composer-send", async () => {
    const hooks = fakeHooks((p) => ({ ...p, text: "REWRITTEN" }));
    const { send } = renderComposer({ hooks });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "original" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "REWRITTEN", audience: publicAudience });
  });

  it("never sends when a listener sets cancel: true", async () => {
    const hooks = fakeHooks((p) => ({ ...p, cancel: true }));
    const { send } = renderComposer({ hooks });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "a system command" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).not.toHaveBeenCalled();
  });

  it("leaves the input untouched when the send is cancelled by a listener", async () => {
    const hooks = fakeHooks((p) => ({ ...p, cancel: true }));
    renderComposer({ hooks });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "/local-only" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    // A cancelled send never reaches ctx.chat.send, so the optimistic clear (which only
    // happens after the hook settles) does not apply here — the module handling the command
    // is responsible for its own UI feedback; the composer neither clears nor shows an error.
    expect(textarea.value).toBe("/local-only");
  });
});

describe("Composer — placeholder", () => {
  it("uses the localized name-placeholder key for a public audience", () => {
    renderComposer();
    expect(screen.getByPlaceholderText("chat.composer.placeholder")).toBeTruthy();
  });

  it("uses the GM placeholder key when audience is gm_only", () => {
    renderComposer({ audience: gmAudience });
    expect(screen.getByPlaceholderText("chat.composer.placeholderGm")).toBeTruthy();
  });
});

describe("Composer — speak-as-actor picker", () => {
  it("defaults to the user's username and sends with no actorOwner", async () => {
    const documents = storeWith(ownedActor("act1", "u-self", "Goblin"));
    const { send } = renderComposer({ documents, members: new Map([["u-self", "MockUserA"]]) });
    expect(speakAsPicker().textContent?.trim()).toBe("MockUserA");
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "hello" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "hello", audience: publicAudience });
    const sentArg = send.mock.calls[0][0] as Record<string, unknown>;
    expect(sentArg.actorOwner).toBeUndefined();
  });

  it("the first option reads the current user's username", async () => {
    renderComposer({ members: new Map([["u-self", "MockUserA"], ["u-other", "MockUserB"]]) });
    const labels = (await readOptions(speakAsPicker())).labels;
    expect(labels[0]).toBe("MockUserA");
  });

  it("picking an actor sends actorOwner: {kind: actor, actor_id} exactly", async () => {
    const documents = storeWith(ownedActor("act1", "u-self", "Goblin"));
    const { send } = renderComposer({ documents });
    await pickOption(screen.getByLabelText(/^chat\.composer\.speakAs(: .*)?$/), "Goblin");
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "grr" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith({
      channel: "general",
      content: "grr",
      audience: publicAudience,
      actorOwner: { kind: "actor", actor_id: "act1" },
    });
  });

  it("a player sees only their own actors, not another player's", async () => {
    const documents = storeWith(ownedActor("act1", "u-self", "Mine"), ownedActor("act2", "u-other", "TheirsNotMine"));
    renderComposer({ documents, role: "player", selfId: "u-self" });
    const { labels } = await readOptions(speakAsPicker());
    expect(labels).toContain("Mine");
    expect(labels).not.toContain("TheirsNotMine");
  });

  it("a GM sees every actor regardless of owner", async () => {
    const documents = storeWith(ownedActor("act1", "u-self", "Mine"), ownedActor("act2", "u-other", "TheirsButGmSees"));
    renderComposer({ documents, role: "gm", selfId: "u-self" });
    const { labels } = await readOptions(speakAsPicker());
    expect(labels).toContain("Mine");
    expect(labels).toContain("TheirsButGmSees");
  });

  it("reacts to a newly created actor doc appearing in the store", async () => {
    const documents = new DocumentStore();
    renderComposer({ documents, role: "player", selfId: "u-self" });
    expect((await readOptions(speakAsPicker())).labels).not.toContain("LateJoiner");
    documents.applyCommand(cmd([{ op: "create", doc: ownedActor("act9", "u-self", "LateJoiner") }]));
    await waitFor(async () => expect((await readOptions(speakAsPicker())).labels).toContain("LateJoiner"));
  });

  it("prunes a dangling selection when the selected actor is deleted", async () => {
    const actor = ownedActor("act1", "u-self", "Goblin");
    const documents = storeWith(actor);
    const { send } = renderComposer({ documents, members: new Map([["u-self", "MockUserA"]]) });
    await pickOption(screen.getByLabelText(/^chat\.composer\.speakAs(: .*)?$/), "Goblin");
    expect(speakAsPicker().textContent?.trim()).toBe("Goblin");

    documents.applyCommand(cmd([{ op: "delete", doc: actor }]));
    await waitFor(() => expect(speakAsPicker().textContent?.trim()).toBe("MockUserA"));
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "hello" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "hello", audience: publicAudience });
    const sentArg = send.mock.calls[0][0] as Record<string, unknown>;
    expect(sentArg.actorOwner).toBeUndefined();
  });

  it("selection is sticky across a send", async () => {
    const documents = storeWith(ownedActor("act1", "u-self", "Goblin"));
    const { send } = renderComposer({ documents });
    await pickOption(screen.getByLabelText(/^chat\.composer\.speakAs(: .*)?$/), "Goblin");
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "first" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    await fireEvent.input(textarea, { target: { value: "second" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(speakAsPicker().textContent?.trim()).toBe("Goblin");
    expect(send).toHaveBeenLastCalledWith({
      channel: "general",
      content: "second",
      audience: publicAudience,
      actorOwner: { kind: "actor", actor_id: "act1" },
    });
  });
});

/** The composer's key for the visible document-link button text. */
const LINK_LABEL = "chat.composer.docLinkButton";
/** The composer's key for the document-link button's descriptive title. */
const INSERT_TITLE = "chat.composer.insertDocLink";

describe("Composer — document link insertion", () => {
  it("the document-link button reads Link and keeps its descriptive title", () => {
    renderComposer();
    const button = screen.getByTestId("doc-link-trigger");
    expect(button.textContent?.trim()).toBe(LINK_LABEL);
    expect(button.getAttribute("title")).toBe(INSERT_TITLE);
  });

  it("opens the doc picker, searches, and inserts a [[doc:id|label]] span at the cursor", async () => {
    const hitDoc = { ...buildActorDoc("w1", "My Doc", { displayName: "My Doc", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, "doc1") };
    const searchDocuments: AppContext["searchDocuments"] = vi.fn((_q, _opts, onUpdate) => {
      onUpdate([{ document: hitDoc, score: 1, snippet: "" }]);
      return Promise.resolve({ unsubscribe: () => {} });
    });
    renderComposer({ searchDocuments });
    await fireEvent.click(screen.getByTestId("doc-link-trigger"));
    const search = screen.getByPlaceholderText("chat.composer.docSearchPlaceholder");
    await fireEvent.input(search, { target: { value: "My" } });
    await fireEvent.click(await screen.findByText("My Doc"));
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("[[doc:doc1|My Doc]]");
    expect(screen.queryByPlaceholderText("chat.composer.docSearchPlaceholder")).toBeNull();
  });

  it("inserts a [[token:id|label]] span for a token-doc_type search hit", async () => {
    const tokenDoc: WireDocument = { ...buildActorDoc("w1", "unused", { displayName: "x", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, "tok1"), doc_type: "token", name: "Goblin" };
    const searchDocuments: AppContext["searchDocuments"] = vi.fn((_q, _opts, onUpdate) => {
      onUpdate([{ document: tokenDoc, score: 1, snippet: "" }]);
      return Promise.resolve({ unsubscribe: () => {} });
    });
    renderComposer({ searchDocuments });
    await fireEvent.click(screen.getByTestId("doc-link-trigger"));
    await fireEvent.input(screen.getByPlaceholderText("chat.composer.docSearchPlaceholder"), { target: { value: "Gob" } });
    await fireEvent.click(await screen.findByText("Goblin"));
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("[[token:tok1|Goblin]]");
  });

  it("a name that strips to empty falls back to the id prefix, never an empty label", async () => {
    // A name made ENTIRELY of grammar-control characters ([, ], |) strips to "" -
    // an empty label is RollError::MalformedDocLink server-side, rejecting the
    // whole message. The inserted span must never carry one.
    const hitDoc = { ...buildActorDoc("w1", "[[||]]", { displayName: "x", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, "doc1") };
    const searchDocuments: AppContext["searchDocuments"] = vi.fn((_q, _opts, onUpdate) => {
      onUpdate([{ document: hitDoc, score: 1, snippet: "" }]);
      return Promise.resolve({ unsubscribe: () => {} });
    });
    renderComposer({ searchDocuments });
    await fireEvent.click(screen.getByTestId("doc-link-trigger"));
    await fireEvent.input(screen.getByPlaceholderText("chat.composer.docSearchPlaceholder"), { target: { value: "x" } });
    await fireEvent.click(await screen.findByText("[[||]]"));
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("[[doc:doc1|doc1]]");
  });

  it("a name containing an unbalanced [ does not desync scan_body's bracket-depth tracking", async () => {
    // An unstripped `[` would increment scan_body's nesting depth without a
    // matching close, causing the span's OWN closing ]] to be silently consumed
    // as an ordinary depth-decrement instead of recognized as the terminator.
    const hitDoc = { ...buildActorDoc("w1", "Foo [Bar", { displayName: "x", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, "doc1") };
    const searchDocuments: AppContext["searchDocuments"] = vi.fn((_q, _opts, onUpdate) => {
      onUpdate([{ document: hitDoc, score: 1, snippet: "" }]);
      return Promise.resolve({ unsubscribe: () => {} });
    });
    renderComposer({ searchDocuments });
    await fireEvent.click(screen.getByTestId("doc-link-trigger"));
    await fireEvent.input(screen.getByPlaceholderText("chat.composer.docSearchPlaceholder"), { target: { value: "Foo" } });
    await fireEvent.click(await screen.findByText("Foo [Bar"));
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("[[doc:doc1|Foo Bar]]");
  });
});

describe("Composer — image insertion", () => {
  it("hides the button when the world's chat-settings images toggle is off", () => {
    renderComposer({ documents: storeWithImagesToggle(false) });
    expect(screen.queryByTestId("image-insert")).toBeNull();
  });

  it("hides the button when no chat-settings doc exists at all (fail-closed default)", () => {
    renderComposer({ documents: new DocumentStore() });
    expect(screen.queryByTestId("image-insert")).toBeNull();
  });

  it("shows the button and inserts a [[asset:id|label]] span at the cursor when the pick resolves", async () => {
    const pickAsset = vi.fn(async () => "00000000-0000-0000-0000-000000000001") as unknown as AppContext["pickAsset"];
    renderComposer({ documents: storeWithImagesToggle(true), pickAsset });
    const btn = screen.getByTestId("image-insert");
    await fireEvent.click(btn);
    expect(pickAsset).toHaveBeenCalledWith({ kind: "image" });
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("[[asset:00000000-0000-0000-0000-000000000001|00000000]]");
  });

  it("the button draws an svg icon and keeps its title", () => {
    renderComposer({ documents: storeWithImagesToggle(true) });
    const btn = screen.getByTestId("image-insert");
    expect(btn.querySelector("svg")).not.toBeNull();
    expect(btn.textContent?.trim()).toBe("");
    expect(btn.getAttribute("title")).toBe("chat.composer.insertImage");
  });

  it("a cancelled pick (null) inserts nothing", async () => {
    const pickAsset = vi.fn(async () => null) as unknown as AppContext["pickAsset"];
    renderComposer({ documents: storeWithImagesToggle(true), pickAsset });
    await fireEvent.click(screen.getByTestId("image-insert"));
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("");
  });
});

describe("Composer — speak-as-token", () => {
  it("sends a token_instance actor_owner and consumes the pending selection", async () => {
    const speakAsToken = new SpeakAsToken();
    speakAsToken.select("tok1");
    const token = { ...buildActorDoc("w1", "unused", { displayName: "x", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, "tok1"), doc_type: "token", name: "Goblin" };
    const documents = new DocumentStore();
    documents.applyCommand({ seq: 1, world_id: "w1", author: "gm", ts: 0, ops: [{ op: "create" as const, doc: token }] });
    const { send } = renderComposer({ documents, speakAsToken });
    // The default test-harness `t` (`over.t ?? ((k) => k)`) returns the raw key without
    // interpolating params, matching this file's other localized-text assertions
    // (e.g. `chat.composer.count`/`chat.composer.placeholder`) — not the interpolated string.
    expect(screen.getByText("chat.composer.speakingAsToken")).toBeTruthy();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "hello" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "hello", audience: publicAudience, actorOwner: { kind: "token_instance", token_id: "tok1" } });
    expect(speakAsToken.tokenId).toBeNull();
  });

  it("shows no indicator when nothing is pending", () => {
    renderComposer();
    expect(screen.queryByText("chat.composer.speakingAsToken")).toBeNull();
  });
});

describe("Composer buttons", () => {
  it("composer has exactly one primary button", () => {
    renderComposer();
    const primary = document.querySelectorAll(".btn-primary");
    expect(primary).toHaveLength(1);
    expect(primary[0].textContent?.trim()).toBe("chat.composer.send");
  });
});

/** Returns the declaration block of the first top-level rule in Composer.svelte's `<style>` whose
 * selector is exactly `selector`. jsdom runs no layout and does not apply the compiled
 * component stylesheet, so layout guarantees are asserted on the authored rule text.
 * @param selector The rule's selector, e.g. `.composer`.
 * @returns The text between the rule's braces.
 * @example
 * ```
 * // internal; used by the layout tests below
 * styleRule(".composer");
 * ```
 */
function styleRule(selector: string): string {
  const css = composerSource.slice(composerSource.indexOf("<style"));
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|[}>])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match) throw new Error(`no rule for ${selector}`);
  return match[1];
}

describe("Composer layout", () => {
  it("keeps the input and Send on one line", () => {
    renderComposer();
    const line = document.querySelector(".composer-line") as HTMLElement;
    expect(line.contains(screen.getByRole("textbox"))).toBe(true);
    expect(line.contains(screen.getByText("chat.composer.send"))).toBe(true);
  });

  it("gives the textarea a zero min-width so it can never collapse to a sliver", () => {
    expect(styleRule(".composer-line :global(.composer-input)")).toMatch(/min-width:\s*0/);
  });

  it("is horizontal at 600px wide under Auto and vertical at 400px", async () => {
    renderComposer();
    const composer = document.querySelector(".composer") as HTMLElement;
    setComposerWidth(600);
    await waitFor(() => expect(composer.classList.contains("horizontal")).toBe(true));
    setComposerWidth(400);
    await waitFor(() => expect(composer.classList.contains("vertical")).toBe(true));
    expect(composer.classList.contains("horizontal")).toBe(false);
  });

  it("switches at exactly COMPOSER_HORIZONTAL_MIN_PX", async () => {
    renderComposer();
    const composer = document.querySelector(".composer") as HTMLElement;
    setComposerWidth(COMPOSER_HORIZONTAL_MIN_PX - 1);
    await waitFor(() => expect(composer.classList.contains("vertical")).toBe(true));
    setComposerWidth(COMPOSER_HORIZONTAL_MIN_PX);
    await waitFor(() => expect(composer.classList.contains("horizontal")).toBe(true));
  });

  it("the layout menu forces vertical on a wide composer and horizontal on a narrow one", async () => {
    renderComposer();
    const composer = document.querySelector(".composer") as HTMLElement;
    setComposerWidth(600);
    await fireEvent.click(screen.getByTestId("layout-trigger"));
    await fireEvent.click(await screen.findByRole("menuitemradio", { name: "chatComposer.layoutVertical" }));
    await waitFor(() => expect(composer.classList.contains("vertical")).toBe(true));
    await fireEvent.click(screen.getByTestId("layout-trigger"));
    setComposerWidth(400);
    await fireEvent.click(await screen.findByRole("menuitemradio", { name: "chatComposer.layoutHorizontal" }));
    await waitFor(() => expect(composer.classList.contains("horizontal")).toBe(true));
  });
});

describe("Composer compact layout", () => {
  it("is compact at the 288px an android-tablet dock gives it, and not at 400px", async () => {
    renderComposer();
    const composer = document.querySelector(".composer") as HTMLElement;
    setComposerWidth(288);
    await waitFor(() => expect(composer.classList.contains("compact")).toBe(true));
    setComposerWidth(400);
    await waitFor(() => expect(composer.classList.contains("compact")).toBe(false));
  });

  it("switches at exactly COMPOSER_COMPACT_MAX_PX", async () => {
    renderComposer();
    const composer = document.querySelector(".composer") as HTMLElement;
    setComposerWidth(COMPOSER_COMPACT_MAX_PX);
    await waitFor(() => expect(composer.classList.contains("compact")).toBe(true));
    setComposerWidth(COMPOSER_COMPACT_MAX_PX + 1);
    await waitFor(() => expect(composer.classList.contains("compact")).toBe(false));
  });

  it("is not compact in a panel taller than COMPOSER_COMPACT_MAX_HEIGHT_PX, however narrow", async () => {
    renderComposer({ panelHeight: COMPOSER_COMPACT_MAX_HEIGHT_PX + 1 });
    const composer = document.querySelector(".composer") as HTMLElement;
    setComposerWidth(288);
    await waitFor(() => expect(composer.classList.contains("vertical")).toBe(true));
    expect(composer.classList.contains("compact")).toBe(false);
  });

  it("is compact in a panel exactly COMPOSER_COMPACT_MAX_HEIGHT_PX tall", async () => {
    renderComposer({ panelHeight: COMPOSER_COMPACT_MAX_HEIGHT_PX });
    const composer = document.querySelector(".composer") as HTMLElement;
    setComposerWidth(288);
    await waitFor(() => expect(composer.classList.contains("compact")).toBe(true));
  });

  it("is not compact before the panel height is measured", async () => {
    renderComposer({ panelHeight: 0 });
    const composer = document.querySelector(".composer") as HTMLElement;
    setComposerWidth(288);
    await waitFor(() => expect(composer.classList.contains("vertical")).toBe(true));
    expect(composer.classList.contains("compact")).toBe(false);
  });

  it("is never compact while the horizontal shape is drawn", async () => {
    composerLayoutPreference.set("horizontal");
    renderComposer();
    const composer = document.querySelector(".composer") as HTMLElement;
    setComposerWidth(288);
    await waitFor(() => expect(composer.classList.contains("horizontal")).toBe(true));
    expect(composer.classList.contains("compact")).toBe(false);
  });

  it("keeps the pickers on one scrolling row and the input row unwrapped", () => {
    expect(styleRule(".compact .composer-pickers")).toMatch(/flex-wrap:\s*nowrap/);
    expect(styleRule(".compact .composer-pickers")).toMatch(/overflow-x:\s*auto/);
    expect(styleRule(".compact .composer-line")).toMatch(/flex-wrap:\s*nowrap/);
  });

  it("shrinks the input's basis below the 12em the wider shapes keep", () => {
    expect(styleRule(".compact .composer-line :global(.composer-input)")).toMatch(/flex:\s*1 1 4em/);
  });
});

describe("Composer button names", () => {
  it("every button with visible text has an accessible name that starts with that text", () => {
    renderComposer({ documents: storeWithImagesToggle(true) });
    const buttons = Array.from(document.querySelectorAll("button"));
    expect(buttons.length).toBeGreaterThan(0);
    const named: Array<[string, string]> = [];
    for (const button of buttons) {
      // A picker's trigger shows the chosen value; its accessible name is the field's label.
      if (button.classList.contains("sc-select")) continue;
      const text = button.textContent?.trim() ?? "";
      if (!text) continue;
      const name = button.getAttribute("aria-label") ?? text;
      expect(name.startsWith(text)).toBe(true);
      named.push([text, name]);
    }
    expect(named).toEqual([
      ["chat.composer.docLinkButton", "chat.composer.docLinkButton"],
      ["chat.composer.send", "chat.composer.send"],
    ]);
  });
});

describe("Composer — selector titles and Send reason", () => {
  it("names the speak-as and roll pickers by their label", () => {
    renderComposer();
    expect(speakAsPicker().getAttribute("aria-label")).toMatch(/^chat\.composer\.speakAs: /);
    expect(rollPicker().getAttribute("aria-label")).toMatch(/^chat\.composer\.rollMode: /);
  });

  it("explains a disabled Send with a title that clears once there is text", async () => {
    renderComposer();
    const send = screen.getByText("chat.composer.send") as HTMLButtonElement;
    expect(send.getAttribute("aria-disabled")).toBe("true");
    expect(send.hasAttribute("disabled")).toBe(false);
    expect(send.getAttribute("title")).toBe("chat.composer.sendDisabled");
    await fireEvent.click(send);
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe("chat.composer.sendDisabled");
    await fireEvent.input(screen.getByRole("textbox"), { target: { value: "hello" } });
    expect(send.hasAttribute("title")).toBe(false);
  });
});

/** The emoji button in the input row.
 * @returns The trigger element.
 * @example
 * ```
 * // internal; used by the emoji tests
 * emojiButton();
 * ```
 */
function emojiButton(): HTMLElement {
  return screen.getByTestId("emoji-trigger");
}

/** A store with scene `S1` and the token `t1` on it, owned by `owner`.
 * @param owner The token's owning user id.
 * @returns The seeded store.
 * @example
 * ```
 * // internal; used by the emote tests
 * storeWithToken("u-self");
 * ```
 */
function storeWithToken(owner: string): DocumentStore {
  return storeWith(buildSceneDoc("w1", {}, "S1"), {
    ...buildTokenDoc("w1", "S1", { x: 0, y: 0, w: 1, h: 1, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "t1"),
    owner,
  });
}

describe("Composer — emoji picker", () => {
  it("inserts the picked emoji at the caret when text is typed", async () => {
    const { send } = renderComposer();
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    await fireEvent.input(input, { target: { value: "hi" } });
    input.setSelectionRange(1, 1);
    await fireEvent.click(emojiButton());
    await fireEvent.click(await screen.findByRole("button", { name: "👍" }));
    expect(input.value).toBe("h👍i");
    expect(send).not.toHaveBeenCalled();
  });

  it("sends the emoji as a message when the box is empty", async () => {
    const { send } = renderComposer();
    await fireEvent.click(emojiButton());
    await fireEvent.click(await screen.findByRole("button", { name: "😀" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledWith({ channel: "general", content: "😀", audience: publicAudience });
  });
});

/** The stored message document the server publishes for an accepted send.
 * @param id The message id.
 * @param owner The sending user's id.
 * @param source The raw text the user sent.
 * @returns The message document.
 * @example
 * ```
 * // internal; used by the emote tests
 * storedMessage("m1", "u-self", "😀");
 * ```
 */
function storedMessage(id: string, owner: string, source: string): WireDocument {
  return {
    id,
    scope: { kind: "world", world_id: "w1" },
    doc_type: "message",
    schema_version: 1,
    name: null,
    source: null,
    owner,
    permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
    embedded: {},
    parent_id: null,
    engine: { channel: "general", user_owner: owner, kind: "normal", audience: { kind: "public" }, content: [{ kind: "text", text: source }], source },
    system: {},
    created_at: 0,
    updated_at: 0,
  };
}

/** Delivers the server's published message document to `store`.
 * @param store The store the composer reads.
 * @param doc The message document.
 * @example
 * ```
 * // internal; used by the emote tests
 * publish(store, storedMessage("m1", "u-self", "😀"));
 * ```
 */
function publish(store: DocumentStore, doc: WireDocument): void {
  store.applyCommand({ seq: 2, world_id: "w1", author: "server", ts: 0, ops: [{ op: "create", doc }] });
}

describe("Composer — emote over the sender's token", () => {
  /** Sends `text` from the input box with Enter.
   * @param text The draft to send.
   * @example
   * ```
   * // internal; used by the emote tests
   * await typeAndSend("😀");
   * ```
   */
  async function typeAndSend(text: string): Promise<void> {
    const input = screen.getByRole("textbox");
    await fireEvent.input(input, { target: { value: text } });
    await fireEvent.keyDown(input, { key: "Enter" });
  }

  /** A send that, like a real accepted one, settles only after the silence window.
   * @returns The mock send function.
   * @example
   * ```
   * // internal; used by the emote tests
   * const send = unsettledSend();
   * ```
   */
  function unsettledSend() {
    return vi.fn<(o: unknown) => Promise<void>>(() => new Promise<void>(() => {}));
  }

  it("emotes over the selected owned token once the server has published the message", async () => {
    const sendEmote = vi.fn();
    const documents = storeWithToken("u-self");
    const { send } = renderComposer({ documents, send: unsettledSend(), role: "player", viewedSceneId: "S1", tokenSelection: (() => { const s = new TokenSelection(); s.set(["t1"]); return s; })(), sendEmote });
    await typeAndSend("😀");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(sendEmote).not.toHaveBeenCalled();
    publish(documents, storedMessage("m1", "u-self", "😀"));
    await waitFor(() => expect(sendEmote).toHaveBeenCalledTimes(1));
    expect(sendEmote).toHaveBeenCalledWith("t1", "😀");
  });

  it("emotes once per message: a later unrelated change or a repeat of the same message does not emote again", async () => {
    const sendEmote = vi.fn();
    const documents = storeWithToken("u-self");
    const { send } = renderComposer({ documents, send: unsettledSend(), role: "player", viewedSceneId: "S1", sendEmote });
    await typeAndSend("😀");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    publish(documents, storedMessage("m1", "u-self", "😀"));
    await waitFor(() => expect(sendEmote).toHaveBeenCalledTimes(1));
    publish(documents, storedMessage("m2", "u-other", "other"));
    publish(documents, storedMessage("m3", "u-self", "hello"));
    await new Promise((r) => setTimeout(r, 20));
    expect(sendEmote).toHaveBeenCalledTimes(1);
  });

  it("emotes for each of two identical sends, once each", async () => {
    const sendEmote = vi.fn();
    const documents = storeWithToken("u-self");
    const { send } = renderComposer({ documents, send: unsettledSend(), role: "player", viewedSceneId: "S1", sendEmote });
    await typeAndSend("😀");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await typeAndSend("😀");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    publish(documents, storedMessage("m1", "u-self", "😀"));
    await waitFor(() => expect(sendEmote).toHaveBeenCalledTimes(1));
    publish(documents, storedMessage("m2", "u-self", "😀"));
    await waitFor(() => expect(sendEmote).toHaveBeenCalledTimes(2));
  });

  it("never emotes for a message the server rejects", async () => {
    const sendEmote = vi.fn();
    const documents = storeWithToken("u-self");
    const send = vi.fn<(o: unknown) => Promise<void>>(async () => { throw new Error("rejected"); });
    renderComposer({ documents, role: "player", viewedSceneId: "S1", sendEmote, send });
    await typeAndSend("😀");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    publish(documents, storedMessage("m1", "u-self", "😀"));
    await new Promise((r) => setTimeout(r, 20));
    expect(sendEmote).not.toHaveBeenCalled();
  });

  it("emotes over a player's only owned token with nothing selected", async () => {
    const sendEmote = vi.fn();
    const documents = storeWithToken("u-self");
    renderComposer({ documents, send: unsettledSend(), role: "player", viewedSceneId: "S1", sendEmote });
    await typeAndSend("😀");
    publish(documents, storedMessage("m1", "u-self", "😀"));
    await waitFor(() => expect(sendEmote).toHaveBeenCalledWith("t1", "😀"));
  });

  it("emotes over the speak-as token before the selection", async () => {
    const sendEmote = vi.fn();
    const speakAsToken = new SpeakAsToken();
    speakAsToken.select("t1");
    const documents = storeWithToken("u-self");
    renderComposer({ documents, send: unsettledSend(), role: "player", viewedSceneId: "S1", sendEmote, speakAsToken });
    await typeAndSend("😀");
    publish(documents, storedMessage("m1", "u-self", "😀"));
    await waitFor(() => expect(sendEmote).toHaveBeenCalledWith("t1", "😀"));
  });

  it("does not emote for a message that is not public", async () => {
    for (const audience of [gmAudience, { kind: "whisper", recipients: ["u-other"] } as WireAudience]) {
      const sendEmote = vi.fn();
      const documents = storeWithToken("u-self");
      const { send } = renderComposer({ documents, role: "player", viewedSceneId: "S1", sendEmote, audience });
      await typeAndSend("😀");
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      publish(documents, storedMessage("m1", "u-self", "😀"));
      await new Promise((r) => setTimeout(r, 20));
      expect(sendEmote).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("does not emote when the setting is off", async () => {
    emoteOverTokenPreference.set(false);
    const sendEmote = vi.fn();
    const documents = storeWithToken("u-self");
    const { send } = renderComposer({ documents, role: "player", viewedSceneId: "S1", sendEmote });
    await typeAndSend("😀");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    publish(documents, storedMessage("m1", "u-self", "😀"));
    await new Promise((r) => setTimeout(r, 20));
    expect(sendEmote).not.toHaveBeenCalled();
  });

  it("does not emote for a message that holds text, or over a token the user does not own", async () => {
    const sendEmote = vi.fn();
    const documents = storeWithToken("someone-else");
    const { send } = renderComposer({ documents, role: "player", viewedSceneId: "S1", sendEmote });
    await typeAndSend("😀");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await typeAndSend("hi 😀");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    publish(documents, storedMessage("m1", "u-self", "😀"));
    publish(documents, storedMessage("m2", "u-self", "hi 😀"));
    await new Promise((r) => setTimeout(r, 20));
    expect(sendEmote).not.toHaveBeenCalled();
  });
});

describe("Composer toolbar arrow keys", () => {
  it("makes the pickers, link, layout and emoji buttons one Tab stop, and leaves the input and Send as their own stops", async () => {
    renderComposer();
    const speak = speakAsPicker();
    const tools = [speak, screen.getByTestId("doc-link-trigger"), screen.getByTestId("layout-trigger"), screen.getByTestId("emoji-trigger")];
    expect(tools.filter((el) => el.getAttribute("tabindex") === "0")).toHaveLength(1);
    expect(document.getElementById("chat-composer-input")!.hasAttribute("tabindex")).toBe(false);
    expect(screen.getByText("chat.composer.send").hasAttribute("tabindex")).toBe(false);
    speak.focus();
    await fireEvent.keyDown(speak, { key: "ArrowRight" });
    expect(document.activeElement).toBe(rollPicker());
  });

  it("keeps the tool group ahead of the input and Send in page order, so arrows never cross the input", async () => {
    renderComposer();
    const input = document.getElementById("chat-composer-input")!;
    const emoji = screen.getByTestId("emoji-trigger");
    const send = screen.getByText("chat.composer.send");
    expect(emoji.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(input.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    emoji.focus();
    await fireEvent.keyDown(emoji, { key: "ArrowRight" });
    expect(document.activeElement).toBe(speakAsPicker());
  });
});
