import { render, screen, fireEvent, cleanup } from "@testing-library/svelte";
import { test, expect, afterEach } from "vitest";
import { SceneInteractionBridge, StageView, TokenSelection } from "@shadowcat/ui-kit";
import { fakeSceneHost, setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildSceneDoc, buildTokenDoc } from "@shadowcat/core";
import EdgeArrows from "./EdgeArrows.svelte";

afterEach(cleanup);

/** A store with scene S1 holding one token owned by `u-self` and one owned by someone else. */
function store(): DocumentStore {
  const documents = new DocumentStore();
  const tok = (id: string, owner: string) => ({
    ...buildTokenDoc(
      "w1", "S1",
      { x: 5000, y: 5000, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
      id,
    ),
    owner,
  });
  documents.applyCommand({
    seq: 1, world_id: "w1", author: "gm", ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", {}, "S1") },
      { op: "create", doc: tok("mine", "u-self") },
      { op: "create", doc: tok("theirs", "someone-else") },
    ],
  });
  return documents;
}

// jsdom reports a 0x0 root, so every tracked token is off screen: these tests pin which tokens are
// tracked; the geometry is pinned by edgeArrows.test.ts.
test("a player gets an arrow for their own token, and tapping it pans to that token", async () => {
  const panned: string[] = [];
  const scene = new SceneInteractionBridge();
  scene.attach(fakeSceneHost({ panToToken: (id) => panned.push(id) }));
  render(EdgeArrows, {
    context: setAppContextForTest({ role: "player", selfId: "u-self", scene, documents: store(), viewedSceneId: "S1", stageView: new StageView() }),
  });
  const arrows = screen.getAllByTestId("edge-arrow");
  expect(arrows.map((a) => a.getAttribute("data-token-id"))).toEqual(["mine"]);
  await fireEvent.click(arrows[0]);
  expect(panned).toEqual(["mine"]);
});

test("a GM with no selection gets no arrow", () => {
  render(EdgeArrows, {
    context: setAppContextForTest({ role: "gm", selfId: "u-gm", documents: store(), viewedSceneId: "S1", stageView: new StageView(), tokenSelection: new TokenSelection() }),
  });
  expect(screen.queryAllByTestId("edge-arrow")).toHaveLength(0);
});

test("a GM gets an arrow for a selected token", () => {
  const selection = new TokenSelection();
  selection.set(["theirs"]);
  render(EdgeArrows, {
    context: setAppContextForTest({ role: "gm", selfId: "u-gm", documents: store(), viewedSceneId: "S1", stageView: new StageView(), tokenSelection: selection }),
  });
  expect(screen.getAllByTestId("edge-arrow").map((a) => a.getAttribute("data-token-id"))).toEqual(["theirs"]);
});
