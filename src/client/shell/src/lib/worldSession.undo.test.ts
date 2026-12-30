import { expect, test, vi } from "vitest";
import {
  buildItemDoc,
  buildSceneDoc,
  buildSceneEntityDoc,
  buildTokenDoc,
  silentLogger,
  type Connect,
  type WireDocument,
  type WireOperation,
} from "@shadowcat/core";
import { WorldSession } from "./worldSession.svelte";

vi.mock("./api", async (importActual) => ({
  ...(await importActual<typeof import("./api")>()),
  getWorldSnapshot: vi.fn().mockResolvedValue({ documents: [], seq: 0 }),
  listWorlds: vi.fn().mockResolvedValue([]),
}));
vi.mock("@shadowcat/core", async (importActual) => ({
  ...(await importActual<typeof import("@shadowcat/core")>()),
  listWorldMembers: vi.fn().mockResolvedValue([]),
  listInstalledModules: vi.fn().mockResolvedValue([]),
  getEnabledModules: vi.fn().mockResolvedValue([]),
}));

/** A frame the session sent. */
type Sent = Record<string, unknown>;

const coreUiStub = {
  manifest: {
    id: "core-ui",
    version: "0.1.0",
    dependencies: {},
    provides: [{ contract: "shadowcat.surface:root", cardinality: "singleton" as const }],
  },
  register: () => {},
};

const welcome = (role: "gm" | "player", seq: number) => ({
  type: "welcome",
  world: "w1",
  current_seq: seq,
  server_time: 0,
  server_version: "0.1.0",
  keeps_deleted_files: true,
  world_default_grants: { by_role: {}, by_user: {} },
  user_role: role,
  capability_requirements: [],
  contract_declarations: [],
  schema_declarations: [],
  online_users: [],
  agent_users: [],
});

const token = (id: string) =>
  buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, id);

const moveX = (id: string, from: number, to: number): WireOperation => ({
  op: "update",
  doc_id: id,
  changes: [{ path: "/engine/x", old: from, new: to }],
});

/** A session of user `u1` over a socket the test answers, holding a scene and `docs`. */
async function enter(role: "gm" | "player" = "player", docs: WireDocument[] = [token("tok1")]) {
  const sent: Sent[] = [];
  let handlers!: { onMessage: (d: string) => void; onClose: () => void };
  let connects = 0;
  const connect: Connect = (h) => {
    handlers = h;
    connects++;
    return Promise.resolve({ send: (d) => sent.push(JSON.parse(d) as Sent), close: () => h.onClose() });
  };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  let seq = 0;
  const push = (frame: unknown) => handlers.onMessage(JSON.stringify(frame));
  const event = (ops: WireOperation[], intentId: unknown = null, author = "u1") =>
    push({ type: "event", command: { seq: ++seq, world_id: "w1", author, ts: 0, ops }, intent_id: intentId });
  const last = (type: string): Sent => {
    const found = sent.filter((m) => m.type === type).at(-1);
    expect(found, type).toBeDefined();
    return found!;
  };
  await session.enter("w1");
  push(welcome(role, 0));
  await vi.waitFor(() => expect(session.role).toBe(role));
  const scene = buildSceneDoc("w1", {}, "s1");
  event([scene, ...docs].map((doc) => ({ op: "create", doc })), null, "server");
  return {
    session,
    sent,
    push,
    event,
    last,
    items: () => session.undo.history.items.map((i) => i.label.verb),
    handlers: () => handlers,
    connects: () => connects,
  };
}

/** A `move_stream` answering `request`; a `duration` of 0 is a move that got nowhere. */
const stream = (request: Sent, duration: number, token = "tok1") => ({
  type: "move_stream",
  request_id: request.request_id,
  token_id: token,
  mover: "u1",
  scene: "s1",
  start_server_ms: 0,
  duration_ms: duration,
  stop: duration === 0 ? [0, 0] : [100, 0],
  samples: [{ t_ms: 0, pos: [0, 0] }],
  mover_vision: null,
  mover_light: null,
  cost: 0,
  truncated: null,
});

/** Moves `tok1` and confirms it, as the server does. */
async function move(h: Awaited<ReturnType<typeof enter>>): Promise<void> {
  const moved = h.session.moveRequest("s1", [{ tokenId: "tok1", path: [[0, 0], [100, 0]] }]);
  const request = h.last("move_request");
  h.event([moveX("tok1", 0, 100)], request.request_id);
  h.push(stream(request, 500));
  await moved;
}

test("a confirmed change is one item and a refused one is none", async () => {
  const h = await enter();
  h.session.dispatchIntent([moveX("tok1", 0, 5)]);
  h.event([moveX("tok1", 0, 5)], h.last("intent").intent_id);
  h.session.dispatchIntent([moveX("tok1", 5, 9)]);
  h.push({ type: "reject", intent_id: h.last("intent").intent_id, reason: "forbidden", detail: null });
  expect(h.items()).toEqual(["moved"]);
});

test("commitIntent answers with what the server did: saved or refused", async () => {
  const t = await enter("gm");
  const saved = t.session.commitIntent([moveX("tok1", 0, 1)]);
  t.event([moveX("tok1", 0, 1)], t.last("intent").intent_id);
  expect(await saved).toBe(true);
  const refused = t.session.commitIntent([moveX("tok1", 1, 2)]);
  t.push({ type: "reject", intent_id: t.last("intent").intent_id, reason: "conflict", detail: null });
  expect(await refused).toBe(false);
});

test("a move is one item with its own number", async () => {
  const h = await enter();
  await move(h);
  const request = h.last("move_request");
  expect(h.session.undo.history.items.map((i) => [i.label.verb, i.change])).toEqual([
    ["moved", { seq: 2, change: request.request_id }],
  ]);
});

test("a move that got nowhere is no item", async () => {
  const h = await enter();
  const moved = h.session.moveRequest("s1", [{ tokenId: "tok1", path: [[0, 0], [100, 0]] }]);
  const request = h.last("move_request");
  h.push(stream(request, 0));
  await moved;
  // No command follows such an answer; one with this id would show that the label was kept.
  h.event([moveX("tok1", 0, 0)], request.request_id);
  expect(h.items()).toEqual([]);
});

test("one request of two tokens is one item, which stays while either is where it put it", async () => {
  const h = await enter("player", [token("tok1"), token("tok2")]);
  const path: [number, number][] = [[0, 0], [100, 0]];
  const moved = h.session.moveRequest("s1", [{ tokenId: "tok1", path }, { tokenId: "tok2", path }]);
  const request = h.last("move_request");
  h.event([moveX("tok1", 0, 100), moveX("tok2", 0, 100)], request.request_id);
  h.push(stream(request, 500));
  h.push(stream(request, 500, "tok2"));
  await moved;
  expect(h.session.undo.history.items.map((i) => [i.label.verb, i.label.count])).toEqual([["moved", 2]]);
  h.event([moveX("tok1", 100, 200)], null, "gm");
  expect(h.items()).toEqual(["moved"]);
  h.event([moveX("tok2", 100, 200)], null, "gm");
  expect(h.items()).toEqual([]);
});

test("a door, a placed effect and a chosen portal are one item each", async () => {
  const wall = buildSceneEntityDoc("w1", "s1", "wall", { seg: { x1: 0, y1: 0, x2: 1, y2: 1 }, blocksMove: true, door: { open: false, locked: false } }, "wall1");
  const h = await enter("gm", [token("tok1"), wall]);
  void h.session.toggleDoor("s1", "wall1", "open").catch(() => {});
  h.event([{ op: "update", doc_id: "wall1", changes: [] }], h.last("toggle_door").request_id);
  void h.session.placeEffect("spells", "web", "s1", { kind: "circle", points: [0, 0, 5] }).catch(() => {});
  h.event([], h.last("place_effect").request_id);
  h.push({ type: "portal_offer", offer_id: "o1", scene: "s1", token: "tok1", prompt: null, options: [], gm_only: false, owner: null });
  void h.session.choosePortal("o1", 0).catch(() => {});
  h.event([moveX("tok1", 0, 300)], h.last("choose_portal").request_id);
  expect(h.session.undo.history.items.map((i) => [i.label.verb, i.label.docType])).toEqual([
    ["changed", "wall"],
    ["added", "region"],
    ["moved", "token"],
  ]);
});

test("a refused and a declined portal are no item", async () => {
  const h = await enter("gm");
  h.push({ type: "portal_offer", offer_id: "o1", scene: "s1", token: "tok1", prompt: null, options: [], gm_only: false, owner: null });
  const refused = h.session.choosePortal("o1", 0);
  const request = h.last("choose_portal");
  h.push({ type: "portal_choice_error", request_id: request.request_id, message: "no", reason: "forbidden" });
  await expect(refused).rejects.toThrow();
  h.event([moveX("tok1", 0, 0)], request.request_id);
  void h.session.choosePortal("o1", null).catch(() => {});
  h.event([moveX("tok1", 0, 0)], h.last("choose_portal").request_id);
  expect(h.items()).toEqual([]);
});

test("undo and redo add no item", async () => {
  const h = await enter();
  h.session.dispatchIntent([moveX("tok1", 0, 5)]);
  h.event([moveX("tok1", 0, 5)], h.last("intent").intent_id);
  h.push({ type: "resync_end", current_seq: 2 });
  for (const which of ["undo", "redo"] as const) {
    const done = h.session.undo[which]();
    await vi.waitFor(() => expect(h.sent.filter((m) => m.type === "undo_change")).toHaveLength(which === "undo" ? 1 : 2));
    const request = h.last("undo_change");
    h.event([moveX("tok1", 5, 0)], request.request_id);
    h.push({ type: "undo_result", request_id: request.request_id, now: { seq: 9, change: request.request_id }, warnings: [] });
    expect((await done).ok).toBe(true);
    expect(h.items()).toEqual(["moved"]);
  }
});

test("the first scene of an empty world adds no item", async () => {
  const sent: Sent[] = [];
  let push!: (frame: unknown) => void;
  const connect: Connect = (h) => {
    push = (frame) => h.onMessage(JSON.stringify(frame));
    return Promise.resolve({ send: (d) => sent.push(JSON.parse(d) as Sent), close: () => h.onClose() });
  };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcome("gm", 0));
  await vi.waitFor(() => expect(sent.some((m) => m.type === "intent")).toBe(true));
  const intent = sent.find((m) => m.type === "intent")!;
  push({ type: "event", command: { seq: 1, world_id: "w1", author: "u1", ts: 0, ops: intent.ops }, intent_id: intent.intent_id });
  expect(session.undo.history.items).toEqual([]);
});

test("another person's change adds no item", async () => {
  const h = await enter();
  h.event([{ op: "create", doc: buildItemDoc("w1", "Rope") }], null, "u2");
  expect(h.items()).toEqual([]);
});

test("a GM's move of the token takes the player's moves of it off the list", async () => {
  const h = await enter();
  await move(h);
  h.event([{ op: "update", doc_id: "tok1", changes: [{ path: "/name", old: null, new: "Scout" }] }], null, "gm");
  expect(h.items()).toEqual(["moved"]);
  h.event([moveX("tok1", 100, 200)], null, "gm");
  expect(h.items()).toEqual([]);
});

test("a GM keeps their own moves when a player moves the token", async () => {
  const h = await enter("gm");
  await move(h);
  h.event([moveX("tok1", 100, 200)], null, "u2");
  expect(h.items()).toEqual(["moved"]);
});

test("a reload of the world state keeps the stack", async () => {
  const h = await enter();
  h.session.dispatchIntent([moveX("tok1", 0, 5)]);
  h.event([moveX("tok1", 0, 5)], h.last("intent").intent_id);
  h.session.dispatchIntent([moveX("tok1", 5, 9)]);
  const unconfirmed = h.last("intent").intent_id;
  h.handlers().onClose();
  await vi.waitFor(() => expect(h.connects()).toBe(2), { timeout: 4000 });
  h.push(welcome("player", 3));
  h.event([moveX("tok1", 5, 9)], unconfirmed);
  h.push({ type: "resync_end", current_seq: 3 });
  expect(h.items()).toEqual(["moved", "moved"]);
});

test("a pull is one item, and a push is one item for all its copies that drops what was undone", async () => {
  const h = await enter("gm");
  h.push({ type: "resync_end", current_seq: 1 });
  void h.session.mergeIntent({ type: "merge_pull", request_id: "pull-1", child_id: "tok1" }).catch(() => {});
  h.event([{ op: "update", doc_id: "tok1", changes: [] }], "pull-1");
  expect(h.items()).toEqual(["changed"]);
  const undone = h.session.undo.undo();
  await vi.waitFor(() => expect(h.sent.some((m) => m.type === "undo_change")).toBe(true));
  const request = h.last("undo_change");
  h.push({ type: "undo_result", request_id: request.request_id, now: { seq: 9, change: request.request_id }, warnings: [] });
  h.event([moveX("tok1", 5, 0)], request.request_id);
  await undone;
  expect(h.session.undo.canRedo).toBe(true);
  void h.session.mergeIntent({ type: "merge_push", request_id: "push-1", template_id: "tok1" }).catch(() => {});
  h.event([moveX("tok1", 0, 7), moveX("tok2", 0, 7)], "push-1");
  expect(h.items()).toEqual(["changed"]);
  expect(h.session.undo.history.items[0]!.label.count).toBe(2);
  expect(h.session.undo.canRedo).toBe(false);
});

test("a delete of assets is one item, told under the id the request carries", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
  const h = await enter("gm");
  await h.session.deleteAssets(["a1", "a2"], null);
  const { change } = JSON.parse(String(fetch.mock.calls.at(-1)![1]!.body)) as { change: string };
  h.event([], change);
  expect(h.session.undo.history.items.map((i) => i.label)).toEqual([{ verb: "deleted", docType: "asset", name: null, count: 2 }]);
  fetch.mockRestore();
});

test("with the trash off a delete of assets is no item", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
  const h = await enter("gm");
  h.push({ ...welcome("gm", 1), keeps_deleted_files: false });
  await vi.waitFor(() => expect(h.session.keepsDeletedFiles()).toBe(false));
  await h.session.deleteAssets(["a1"], "forest.png");
  h.event([], null);
  expect(h.items()).toEqual([]);
  expect(String(fetch.mock.calls.at(-1)![1]!.body)).toBe(JSON.stringify({ ids: ["a1"] }));
  fetch.mockRestore();
});
