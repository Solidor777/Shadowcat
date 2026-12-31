import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest, pickOption, readOptions } from "@shadowcat/ui-kit/test";
import { DocumentStore, type ChatSettingsEngine, type WireDocument } from "@shadowcat/core";
import GameSettingsPanel from "./GameSettingsPanel.svelte";
import { buildChatSettingsDoc } from "@shadowcat/core/test";

// Suppress listAssets fetch: the panel's dice-sound picker calls listAssets in an $effect
// which hits /api/... in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAssets: vi.fn().mockResolvedValue([]),
  };
});

function gmStoreWith(...docs: WireDocument[]) {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create", doc })) });
  return s;
}

/** Full ChatSettingsEngine (every field required-nullable), overridable per test. */
function chatEngine(over: Partial<ChatSettingsEngine> = {}): ChatSettingsEngine {
  return { markdown: null, html: null, images: null, hyperlinks: null, emails: null, link_previews: null, blind_visible_to_players: null, blind_visible_to_actor_owner: null, ...over };
}

describe("chat settings editor", () => {
  it("toggling hyperlinks dispatches a JSON-pointer update with the real pre-image", async () => {
    const dispatchIntent = vi.fn();
    const chat = buildChatSettingsDoc("w1", chatEngine({ hyperlinks: false }), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat), dispatchIntent }) });

    const cb = screen.getByLabelText("gameSettings.chat.hyperlinks") as HTMLInputElement;
    await fireEvent.change(cb, { target: { checked: true } });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "chat1", changes: [{ path: "/engine/hyperlinks", old: false, new: true }] },
    ]);
  });

  it("toggling hyperlinks from a null stored value dispatches old: null, not old: false", async () => {
    const dispatchIntent = vi.fn();
    const chat = buildChatSettingsDoc("w1", chatEngine({ hyperlinks: null }), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat), dispatchIntent }) });

    const cb = screen.getByLabelText("gameSettings.chat.hyperlinks") as HTMLInputElement;
    await fireEvent.change(cb, { target: { checked: true } });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "chat1", changes: [{ path: "/engine/hyperlinks", old: null, new: true }] },
    ]);
  });

  it("hyperlinks checkbox reflects the stored value", async () => {
    const dispatchIntent = vi.fn();
    const chat = buildChatSettingsDoc("w1", chatEngine({ hyperlinks: true }), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat), dispatchIntent }) });

    const cb = screen.getByLabelText("gameSettings.chat.hyperlinks") as HTMLInputElement;
    expect(cb.checked).toBe(true);
  });

  it.each([
    "gameSettings.chat.blindVisibleToPlayersHint",
    "gameSettings.chat.blindVisibleToActorOwnerHint",
  ])("shows the explanation %s as a tooltip on its shortened label", (hintKey) => {
    const chat = buildChatSettingsDoc("w1", chatEngine(), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat) }) });
    expect(screen.getByTitle(hintKey)).toBeTruthy();
  });

  it.each([
    ["blind_visible_to_players", "gameSettings.chat.blindVisibleToPlayers"],
    ["blind_visible_to_actor_owner", "gameSettings.chat.blindVisibleToActorOwner"],
  ] as const)("toggling %s dispatches an update carrying the stored (null) pre-image", async (field, label) => {
    const dispatchIntent = vi.fn();
    const chat = buildChatSettingsDoc("w1", chatEngine(), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat), dispatchIntent }) });

    const cb = screen.getByLabelText(label) as HTMLInputElement;
    expect(cb.checked).toBe(false);
    await fireEvent.change(cb, { target: { checked: true } });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "chat1", changes: [{ path: `/engine/${field}`, old: null, new: true }] },
    ]);
  });

  it("the two blind toggles reflect their stored values independently", () => {
    const chat = buildChatSettingsDoc("w1", chatEngine({ blind_visible_to_players: true, blind_visible_to_actor_owner: false }), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat) }) });

    expect((screen.getByLabelText("gameSettings.chat.blindVisibleToPlayers") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("gameSettings.chat.blindVisibleToActorOwner") as HTMLInputElement).checked).toBe(false);
  });

  it("toggling images dispatches a JSON-pointer update with the real pre-image", async () => {
    const dispatchIntent = vi.fn();
    const chat = buildChatSettingsDoc("w1", chatEngine({ images: false }), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat), dispatchIntent }) });

    const cb = screen.getByLabelText("gameSettings.chat.images") as HTMLInputElement;
    await fireEvent.change(cb, { target: { checked: true } });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "chat1", changes: [{ path: "/engine/images", old: false, new: true }] },
    ]);
  });

  it("toggling images from a null stored value dispatches old: null, not old: false", async () => {
    const dispatchIntent = vi.fn();
    const chat = buildChatSettingsDoc("w1", chatEngine({ images: null }), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat), dispatchIntent }) });

    const cb = screen.getByLabelText("gameSettings.chat.images") as HTMLInputElement;
    await fireEvent.change(cb, { target: { checked: true } });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "chat1", changes: [{ path: "/engine/images", old: null, new: true }] },
    ]);
  });

  it("images checkbox reflects the stored value", () => {
    const dispatchIntent = vi.fn();
    const chat = buildChatSettingsDoc("w1", chatEngine({ images: true }), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat), dispatchIntent }) });

    const cb = screen.getByLabelText("gameSettings.chat.images") as HTMLInputElement;
    expect(cb.checked).toBe(true);
  });

  it("selecting 'Enabled' on link previews dispatches an explicit true with real pre-image null", async () => {
    const dispatchIntent = vi.fn();
    const chat = buildChatSettingsDoc("w1", chatEngine({ hyperlinks: true }), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.chat\.linkPreviews(: .*)?$/);
    await pickOption(sel, { value: "true" });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "chat1", changes: [{ path: "/engine/link_previews", old: null, new: true }] },
    ]);
  });

  it("selecting 'Disabled' on link previews dispatches an explicit false", async () => {
    const dispatchIntent = vi.fn();
    const chat = buildChatSettingsDoc("w1", chatEngine({ hyperlinks: true }), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.chat\.linkPreviews(: .*)?$/);
    await pickOption(sel, { value: "false" });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "chat1", changes: [{ path: "/engine/link_previews", old: null, new: false }] },
    ]);
  });

  it("selecting the default option after an explicit override writes null with the real pre-image", async () => {
    const dispatchIntent = vi.fn();
    const chat = buildChatSettingsDoc("w1", chatEngine({ hyperlinks: true, link_previews: false }), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.chat\.linkPreviews(: .*)?$/);
    await pickOption(sel, { value: "" });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "chat1", changes: [{ path: "/engine/link_previews", old: false, new: null }] },
    ]);
  });

  it("link previews select reflects an absent stored value as the default option", async () => {
    const dispatchIntent = vi.fn();
    const chat = buildChatSettingsDoc("w1", chatEngine({ hyperlinks: true }), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.chat\.linkPreviews(: .*)?$/);
    expect((await readOptions(sel)).selected).toBe("");
  });

  it("link previews select reflects an explicit true stored value", async () => {
    const dispatchIntent = vi.fn();
    const chat = buildChatSettingsDoc("w1", chatEngine({ hyperlinks: true, link_previews: true }), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(chat), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.chat\.linkPreviews(: .*)?$/);
    expect((await readOptions(sel)).selected).toBe("true");
  });

  it("is not rendered for a non-GM", () => {
    const dispatchIntent = vi.fn();
    const chat = buildChatSettingsDoc("w1", chatEngine({ hyperlinks: true }), "chat1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "player", world: "w1", documents: gmStoreWith(chat), dispatchIntent }) });

    expect(screen.queryByLabelText("gameSettings.chat.hyperlinks")).toBeNull();
    expect(screen.queryByLabelText(/^gameSettings\.chat\.linkPreviews(: .*)?$/)).toBeNull();
  });
});
