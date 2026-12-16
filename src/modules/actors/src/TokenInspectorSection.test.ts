import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { TokenSelection, DialogHost, SpeakAsToken } from "@shadowcat/ui-kit";
import { DocumentStore, buildActorDoc, buildTokenFromActor, type WireDocument, type WorldSettingsEngine } from "@shadowcat/core";
import TokenInspectorSection from "./TokenInspectorSection.svelte";
import { buildConditionRegistryDoc, buildWorldSettingsDoc } from "@shadowcat/core/test";

// EmissionEditor-backed controls fetch the asset list; keep jsdom off the network.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return { ...actual, listAssets: vi.fn().mockResolvedValue([]) };
});

afterEach(() => vi.restoreAllMocks());

const actorEngine = {
  displayName: "Goblin", visual: { kind: "image" as const, asset: "a1" }, size: { w: 1, h: 1 },
  shape: "square" as const, faction: null as string | null, conditions: [] as string[], prototype: false,
  vision: null, light: null, movement: [], aura: null, sound: null, vfx: null,
};

function storeWith(...docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create" as const, doc })) });
  return s;
}

/** A linked token of a Goblin actor, selected, with a condition registry. */
function setup() {
  const actor = buildActorDoc("w1", "Goblin", actorEngine, "act1");
  const token = { ...buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1"), owner: "u-self" };
  const registry = buildConditionRegistryDoc("w1", { dead: { name: "Dead", icon: "💀", overlay: false } }, "creg1");
  const tokenSelection = new TokenSelection();
  tokenSelection.set(["tok1"]);
  return { documents: storeWith(actor, token, registry), tokenSelection };
}

describe("TokenInspectorSection", () => {
  it("renders the token controls for the selected token", () => {
    render(TokenInspectorSection, { context: setAppContextForTest({ role: "gm", world: "w1", ...setup(), canEdit: () => true, canDelete: () => true }), props: { id: "tok1" } });
    expect(screen.getByTestId("token-quick-edit")).toBeTruthy();
    expect(screen.getByTestId("token-elevation")).toBeTruthy();
    expect(screen.getByTitle("Dead")).toBeTruthy();
    expect(screen.getByLabelText("actors.tokenRotation")).toBeTruthy();
  });

  it("shows no Delete button to a player, even where canDelete allows", () => {
    render(TokenInspectorSection, { context: setAppContextForTest({ role: "player", selfId: "u-self", world: "w1", ...setup(), canEdit: () => true, canDelete: () => true }), props: { id: "tok1" } });
    expect(screen.queryByTestId("token-delete")).toBeNull();
  });

  it("shows no Delete button to a GM the delete rule refuses", () => {
    render(TokenInspectorSection, { context: setAppContextForTest({ role: "gm", world: "w1", ...setup(), canEdit: () => true, canDelete: () => false }), props: { id: "tok1" } });
    expect(screen.queryByTestId("token-delete")).toBeNull();
  });

  it("puts the GM's Delete last in the section, styled as danger", () => {
    render(TokenInspectorSection, { context: setAppContextForTest({ role: "gm", world: "w1", ...setup(), canEdit: () => true, canDelete: () => true }), props: { id: "tok1" } });
    const section = screen.getByTestId("token-inspector-section");
    const button = screen.getByTestId("token-delete");
    expect(section.lastElementChild).toBe(button);
    expect(button.classList.contains("btn-danger")).toBe(true);
  });

  it("deletes only after the confirm dialog is confirmed", async () => {
    const dispatchIntent = vi.fn();
    const s = setup();
    render(DialogHost);
    render(TokenInspectorSection, { context: setAppContextForTest({ role: "gm", world: "w1", ...s, dispatchIntent, canEdit: () => true, canDelete: () => true }), props: { id: "tok1" } });

    await fireEvent.click(screen.getByTestId("token-delete"));
    const dialog = await screen.findByTestId("confirm-dialog");
    expect(dialog.textContent).toContain("actors.deleteToken");
    expect(dispatchIntent).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByTestId("confirm-dialog-cancel"));
    expect(dispatchIntent).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByTestId("token-delete"));
    await fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
    await vi.waitFor(() => expect(dispatchIntent).toHaveBeenCalledTimes(1));
    expect(dispatchIntent).toHaveBeenCalledWith([{ op: "delete", doc: s.documents.get("tok1") }]);
  });

  it("lets an owner speak as the token and refuses a non-owner", async () => {
    const speakAsToken = new SpeakAsToken();
    const { unmount } = render(TokenInspectorSection, { context: setAppContextForTest({ role: "player", selfId: "u-self", world: "w1", ...setup(), speakAsToken }), props: { id: "tok1" } });
    await fireEvent.click(screen.getByTestId("speak-as-token"));
    expect(speakAsToken.tokenId).toBe("tok1");
    unmount();

    const other = new SpeakAsToken();
    render(TokenInspectorSection, { context: setAppContextForTest({ role: "player", selfId: "u-other", world: "w1", ...setup(), speakAsToken: other }), props: { id: "tok1" } });
    const button = screen.getByTestId("speak-as-token") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await fireEvent.click(button);
    expect(other.tokenId).toBeNull();
  });

  it("shows the face palette for a token whose visual is 'faces', and a face click writes the token's /engine/face", async () => {
    const dispatchIntent = vi.fn();
    const actor = buildActorDoc(
      "w1",
      "Goblin",
      { ...actorEngine, visual: { kind: "faces", faces: { normal: { kind: "image", asset: "n1" }, bloodied: { kind: "image", asset: "b1" } }, default: "normal", faceMap: null } },
      "act1",
    );
    const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
    render(TokenInspectorSection, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(actor, token), dispatchIntent, canEdit: () => true }), props: { id: "tok1" } });
    expect(screen.getByText("actors.faceSwapHint")).toBeTruthy();
    await fireEvent.click(screen.getByRole("button", { name: "bloodied" }));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "tok1", changes: [{ path: "/engine/face", old: null, new: "bloodied" }] },
    ]);
  });

  it("shows no face palette for a plain image token", () => {
    render(TokenInspectorSection, { context: setAppContextForTest({ role: "gm", world: "w1", ...setup(), canEdit: () => true }), props: { id: "tok1" } });
    expect(screen.queryByText("actors.faceSwapHint")).toBeNull();
  });

  describe("owner token controls the world switched off", () => {
    /** The setup store plus a world-settings document switching the given controls off. */
    function withControls(controls: NonNullable<WorldSettingsEngine["ownerTokenControls"]>) {
      const s = setup();
      s.documents.applyCommand({
        seq: 2, world_id: "w1", author: "a", ts: 0,
        ops: [{ op: "create", doc: buildWorldSettingsDoc("w1", { ownerTokenControls: controls } as WorldSettingsEngine, "ws1") }],
      });
      return s;
    }

    it("hides a switched-off control from a player who owns the token", () => {
      render(TokenInspectorSection, { context: setAppContextForTest({ role: "player", selfId: "u-self", world: "w1", ...withControls({ vision: false }), canEdit: () => true }), props: { id: "tok1" } });
      expect(screen.queryByText("actors.tokenVision")).toBeNull();
      expect(screen.getByText("actors.tokenMovement")).toBeTruthy();
      expect(screen.getByText("actors.tokenDisposition")).toBeTruthy();
    });

    it("hides each of the other three switched-off controls", () => {
      render(TokenInspectorSection, { context: setAppContextForTest({ role: "player", selfId: "u-self", world: "w1", ...withControls({ movement: false, disposition: false, effects: false }), canEdit: () => true }), props: { id: "tok1" } });
      expect(screen.queryByText("actors.tokenMovement")).toBeNull();
      expect(screen.queryByText("actors.tokenDisposition")).toBeNull();
      expect(screen.queryByText("actors.tokenEmissionsHint")).toBeNull();
      expect(screen.getByText("actors.tokenVision")).toBeTruthy();
    });

    it("keeps every control for the GM", () => {
      render(TokenInspectorSection, { context: setAppContextForTest({ role: "gm", world: "w1", ...withControls({ vision: false, movement: false, disposition: false, effects: false }), canEdit: () => true }), props: { id: "tok1" } });
      expect(screen.getByText("actors.tokenVision")).toBeTruthy();
      expect(screen.getByText("actors.tokenMovement")).toBeTruthy();
      expect(screen.getByText("actors.tokenDisposition")).toBeTruthy();
      expect(screen.getByText("actors.tokenEmissionsHint")).toBeTruthy();
    });
  });
});
describe("TokenInspectorSection mine ring", () => {
  it("is on when the token never set it, and writes false when switched off", async () => {
    const dispatchIntent = vi.fn();
    render(TokenInspectorSection, { context: setAppContextForTest({ role: "gm", world: "w1", ...setup(), dispatchIntent, canEdit: () => true }), props: { id: "tok1" } });
    const box = screen.getByTestId("token-owner-ring") as HTMLInputElement;
    expect(box.checked).toBe(true);
    await fireEvent.click(box);
    expect(dispatchIntent).toHaveBeenCalledTimes(1);
    const [[op]] = dispatchIntent.mock.calls[0] as [[{ changes: { path: string; old: unknown; new: unknown }[] }]];
    expect(op.changes).toEqual([{ path: "/engine/show_owner_ring", old: null, new: false }]);
  });

  it("is hidden from a viewer who cannot edit the field", () => {
    render(TokenInspectorSection, { context: setAppContextForTest({ role: "player", selfId: "u-self", world: "w1", ...setup(), canEdit: () => false }), props: { id: "tok1" } });
    expect(screen.queryByTestId("token-owner-ring")).toBeNull();
  });
});
