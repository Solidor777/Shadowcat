import { render, screen } from "@testing-library/svelte";
import { test, expect } from "vitest";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { TokenSelection } from "@shadowcat/ui-kit";
import { ContributionRegistry, INSPECTOR_SECTION_CONTRACT, buildSceneDoc, buildTokenDoc, buildSceneEntityDoc, DocumentStore } from "@shadowcat/core";
import ToolRail from "./ToolRail.svelte";
import InspectorPanel from "./InspectorPanel.svelte";
import StubSection from "./__fixtures__/StubSection.svelte";
import { captureScene } from "./__fixtures__/railStores";

/** A store with one scene, one token and one wall. */
function selectableStore(): DocumentStore {
  const docs = new DocumentStore();
  docs.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", {}, "s1") },
      {
        op: "create",
        doc: buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 1, h: 1, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok-1"),
      },
      { op: "create", doc: buildSceneEntityDoc("w1", "s1", "wall", { seg: { x1: 0, y1: 700, x2: 400, y2: 700 }, blocksSight: true, blocksMove: true, blocksLight: true }, "wall-1") },
    ],
  });
  return docs;
}

/** A registry holding one stub inspector section for tokens. */
function stubRegistry(): ContributionRegistry {
  const contributions = new ContributionRegistry();
  contributions.contribute({
    id: "stub:token-section",
    contract: INSPECTOR_SECTION_CONTRACT,
    component: StubSection,
    inspectorSection: { labelKey: "stub.heading", appliesTo: "token" },
  });
  return contributions;
}

test("a section applying to tokens renders for the one selected token, with its id", () => {
  const tokenSelection = new TokenSelection();
  tokenSelection.set(["tok-1"]);
  render(InspectorPanel, { context: setAppContextForTest({ role: "gm", documents: selectableStore(), tokenSelection, contributions: stubRegistry() }) });
  expect(screen.getByTestId("stub-section").textContent).toBe("tok-1");
  expect(screen.queryByTestId("inspector-empty")).toBeNull();
});

test("a section applying to tokens does not render for a selected wall", () => {
  const { scene, tools } = captureScene();
  const context = setAppContextForTest({ role: "gm", scene, documents: selectableStore(), contributions: stubRegistry() });
  render(ToolRail, { context });
  render(InspectorPanel, { context });
  tools.at(-1)!.onPointerDown({ x: 200, y: 700 }, { shiftKey: false } as PointerEvent);
  expect(screen.queryByTestId("stub-section")).toBeNull();
});

test("nothing selected shows the empty line", () => {
  render(InspectorPanel, { context: setAppContextForTest({ role: "gm", documents: selectableStore(), contributions: stubRegistry() }) });
  expect(screen.getByTestId("inspector-empty").textContent).toBe("tools.nothingSelected");
});

test("two selected tokens show the empty line", () => {
  const tokenSelection = new TokenSelection();
  tokenSelection.set(["tok-1", "tok-2"]);
  render(InspectorPanel, { context: setAppContextForTest({ role: "gm", documents: selectableStore(), tokenSelection, contributions: stubRegistry() }) });
  expect(screen.getByTestId("inspector-empty")).toBeTruthy();
});

test("sections show in ascending order", () => {
  const contributions = stubRegistry();
  contributions.contribute({
    id: "stub:first",
    contract: INSPECTOR_SECTION_CONTRACT,
    component: StubSection,
    inspectorSection: { labelKey: "stub.first", appliesTo: "token", order: -1 },
  });
  const tokenSelection = new TokenSelection();
  tokenSelection.set(["tok-1"]);
  render(InspectorPanel, { context: setAppContextForTest({ role: "gm", documents: selectableStore(), tokenSelection, contributions }) });
  const ids = screen.getAllByTestId(/^inspector-section-/).map((el) => el.getAttribute("data-testid"));
  expect(ids).toEqual(["inspector-section-stub:first", "inspector-section-stub:token-section"]);
});
test("a player with one owned token and nothing selected sees that token's sections", () => {
  const documents = selectableStore();
  documents.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "update", doc_id: "tok-1", changes: [{ path: "/owner", old: null, new: "u-self" }] }] });
  render(InspectorPanel, { context: setAppContextForTest({ role: "player", selfId: "u-self", viewedSceneId: "s1", documents, contributions: stubRegistry() }) });
  expect(screen.getByTestId("stub-section").textContent).toBe("tok-1");
});

test("a player who owns no token and has nothing selected sees the empty line", () => {
  render(InspectorPanel, { context: setAppContextForTest({ role: "player", selfId: "u-self", viewedSceneId: "s1", documents: selectableStore(), contributions: stubRegistry() }) });
  expect(screen.getByTestId("inspector-empty")).toBeTruthy();
});
