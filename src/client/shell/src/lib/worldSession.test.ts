import { test, expect, vi, beforeEach, describe } from "vitest";
import { render } from "@testing-library/svelte";
import CanCheckProbe from "./__fixtures__/CanCheckProbe.svelte";
import {
  ContributionRegistry,
  WsClient,
  silentLogger,
  buildTokenDoc,
  buildActorDoc,
  buildSceneDoc,
  DEFAULT_WORLD_SETTINGS,
  SYSTEM_CONTRACT,
  SYSTEM_DEFAULTS_DOC_TYPE,
  buildCombatDoc,
  newCombatEngine,
  COMBAT_SERVICE,
  grantAuthor,
  buildNoteDoc,
  buildPlaylistDoc,
  type Connect,
  type WireDocument,
  type Module,
} from "@shadowcat/core";
import { WorldSession } from "./worldSession.svelte";
import { listWorldMembers, CombatClientError } from "@shadowcat/core";
import { shareRulerStorageKey } from "@shadowcat/ui-kit";
import { getWorldSnapshot, listWorlds } from "./api";
import { getAudioChannels, getSessionState, getViewedLevel, resetSessionState, setAudioChannels } from "./sessionState.svelte";
import { reactiveRead } from "./__testHelpers__/reactivityProbe.svelte";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

// The snapshot-bootstrap fetch hits the network on every enter(); stub it (safe default: no
// documents, seq 0) so the 25+ existing Welcome-flow tests below are unaffected, alongside the
// two dedicated snapshot-bootstrap tests further down which override it per-call.
vi.mock("./api", async (importActual) => {
  const actual = await importActual<typeof import("./api")>();
  return {
    ...actual,
    getWorldSnapshot: vi.fn().mockResolvedValue({ documents: [], seq: 0 }),
    listWorlds: vi.fn().mockResolvedValue([]),
  };
});

// The members fetch hits the network; stub it (safe default, overridable per
// test), alongside the external-module discovery fetches (installed set + a
// world's enabled set), which also hit the network — default to "nothing
// enabled" so the 25+ existing Welcome-flow tests below are unaffected (empty
// enabled set → the module load returns before ever calling
// loadModules/import()). The server version now arrives on the Welcome
// payload, not a fetch — ensure the mock Welcome message `mockConnect` builds
// includes a `server_version: "0.1.0"` field, since the `WireWelcome` schema
// now requires it.
vi.mock("@shadowcat/core", async (importActual) => {
  const actual = await importActual<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listWorldMembers: vi.fn().mockResolvedValue([]),
    listInstalledModules: vi.fn().mockResolvedValue([]),
    getEnabledModules: vi.fn().mockResolvedValue([]),
  };
});

// `MockServer` is internal core test code (not barrel-exported), so use a minimal
// inline Connect that delivers one valid Welcome frame on connect and ignores
// sends. The frame must satisfy parseServerMsg (all welcome fields present).
const welcomeFrame = {
  type: "welcome",
  world: "w1",
  current_seq: 0,
  server_time: 0,
  server_version: "0.1.0",
  keeps_deleted_files: true,
  world_default_grants: { by_role: {}, by_user: {} },
  user_role: "player",
  capability_requirements: [],
  contract_declarations: [],
  schema_declarations: [],
  online_users: [],
  agent_users: [],
};

// Deliver the Welcome `count` times to exercise reconnect-idempotency (the
// server re-sends Welcome on every (re)connect).
function mockConnect(count = 1, role: "gm" | "player" = "player"): Connect {
  return (handlers) => {
    queueMicrotask(() => {
      for (let i = 0; i < count; i++) handlers.onMessage(JSON.stringify({ ...welcomeFrame, user_role: role }));
    });
    return Promise.resolve({ send: () => {}, close: () => handlers.onClose() });
  };
}

// A core-ui stand-in: provides the root surface so activation is exercised without
// pulling the real (Svelte-importing) module into this unit test.
const coreUiStub = {
  manifest: {
    id: "core-ui",
    version: "0.1.0",
    dependencies: {},
    provides: [{ contract: "shadowcat.surface:root", cardinality: "singleton" as const }],
  },
  register: vi.fn(),
};

test("enter starts the socket, captures role from Welcome, activates core-ui", async () => {
  const session = new WorldSession({
    selfId: "u1",
    connect: mockConnect(),
    modules: [coreUiStub],
    logger: silentLogger,
  });

  await session.enter("w1");
  // Welcome arrives on a microtask after connect; poll until handled.
  await vi.waitFor(() => expect(session.role).toBe("player"));
  await vi.waitFor(() => expect(coreUiStub.register).toHaveBeenCalledOnce());
  expect(session.contributions).toBeInstanceOf(ContributionRegistry);

  session.leave();
  expect(session.state).toBe("closed");
});

test("a repeated Welcome (reconnect) does not re-add core-ui or throw", async () => {
  coreUiStub.register.mockClear();
  const session = new WorldSession({
    selfId: "u1",
    connect: mockConnect(2),
    modules: [coreUiStub],
    logger: silentLogger,
  });

  await session.enter("w1");
  await vi.waitFor(() => expect(session.role).toBe("player"));
  // Idempotent: the module is added/activated exactly once across two Welcomes.
  await vi.waitFor(() => expect(coreUiStub.register).toHaveBeenCalledTimes(1));
  // Give the second Welcome a tick to (not) double-add.
  await Promise.resolve();
  expect(coreUiStub.register).toHaveBeenCalledTimes(1);
});

// Two modules whose contract declarations are mutually circular (A requires
// B's contract, B requires A's), so `ModuleRegistry.activate()`'s `topoSort`
// throws on the cycle. Used to prove a thrown activation is re-attempted on
// the next Welcome, not latched for the session's life.
const cycleModA = {
  manifest: {
    id: "cycle-a",
    version: "0.1.0",
    dependencies: {},
    provides: [{ contract: "cycle-a:out", cardinality: "singleton" as const }],
    requires: ["cycle-b:out"],
  },
  register: vi.fn(),
};
const cycleModB = {
  manifest: {
    id: "cycle-b",
    version: "0.1.0",
    dependencies: {},
    provides: [{ contract: "cycle-b:out", cardinality: "singleton" as const }],
    requires: ["cycle-a:out"],
  },
  register: vi.fn(),
};

test("a failed first activation is re-attempted on the next Welcome (no permanent latch)", async () => {
  // Sequential (not concurrent) Welcome deliveries: the second is pushed only
  // after the first has fully resolved (including the outer catch/log), which
  // is what "re-attempted on the NEXT Welcome" means — a second Welcome that
  // races the first's still-pending activation is a different, already-covered
  // concurrency invariant (see "a repeated Welcome (reconnect) does not
  // re-add core-ui or throw").
  const { connect, push } = pushConnect([]);
  const errors: unknown[][] = [];
  const logger = { ...silentLogger, error: (...args: unknown[]) => errors.push(args) };
  const session = new WorldSession({
    selfId: "u1",
    connect,
    modules: [cycleModA, cycleModB],
    logger,
  });
  await session.enter("w1");
  push(welcomeFrame);
  // Pins: the bootstrap guard does not latch a failed activation as done, so a second
  // Welcome re-attempts activation and both Welcomes log the failure.
  await vi.waitFor(() => expect(errors).toHaveLength(1));
  expect(errors[0][0]).toBe("module activation failed; Surfaces degrade until a later Welcome retries");

  push(welcomeFrame);
  await vi.waitFor(() => expect(errors).toHaveLength(2));
  expect(errors[1][0]).toBe("module activation failed; Surfaces degrade until a later Welcome retries");
});

test("a failed activation still runs the rest of the Welcome handler", async () => {
  const { connect, push } = pushConnect([]);
  const errors: unknown[][] = [];
  const logger = { ...silentLogger, error: (...args: unknown[]) => errors.push(args) };
  const session = new WorldSession({
    selfId: "u1",
    connect,
    modules: [cycleModA, cycleModB],
    logger,
  });
  // This suite has no `clearMocks` config, so the shared `listWorldMembers` mock's call
  // history otherwise carries over from every earlier test that also calls `session.enter()`;
  // clear it here so the assertion below proves THIS session's failed activation still triggers
  // the member fetch, not residual calls from an earlier test.
  vi.mocked(listWorldMembers).mockClear();
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(errors).toHaveLength(1));
  expect(listWorldMembers).toHaveBeenCalledWith("w1");
});

test("applies asset_changed to the resolver and notifies subscribers", async () => {
  // A connect that delivers Welcome and lets the test push later frames.
  let push!: (frame: unknown) => void;
  const connect: Connect = (handlers) => {
    push = (frame) => handlers.onMessage(JSON.stringify(frame));
    queueMicrotask(() => handlers.onMessage(JSON.stringify(welcomeFrame)));
    return Promise.resolve({ send: () => {}, close: () => handlers.onClose() });
  };
  const session = new WorldSession({
    selfId: "u1",
    connect,
    modules: [coreUiStub],
    logger: silentLogger,
  });
  const got: Array<{ uuid: string; op: string; version: number }> = [];
  session.onAssetChanged((m) => got.push(m));
  await session.enter("w1");

  const before = session.assets.url("a1"); // "/api/assets/a1"
  push({ type: "asset_changed", uuid: "a1", op: "replaced", version: 2 });
  await vi.waitFor(() => expect(got).toHaveLength(1));
  // Resolver adopts the frame's authoritative version, and subscribers are notified.
  expect(session.assets.url("a1")).not.toBe(before);
  expect(got).toEqual([{ uuid: "a1", op: "replaced", version: 2 }]);
});

test("asset_changed makes the audio engine forget the asset's loudness correction", async () => {
  const { AudioEngine } = await import("@shadowcat/audio");
  const forget = vi.spyOn(AudioEngine.prototype, "forgetLoudness");
  let push!: (frame: unknown) => void;
  const connect: Connect = (handlers) => {
    push = (frame) => handlers.onMessage(JSON.stringify(frame));
    queueMicrotask(() => handlers.onMessage(JSON.stringify(welcomeFrame)));
    return Promise.resolve({ send: () => {}, close: () => handlers.onClose() });
  };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ type: "asset_changed", uuid: "a1", op: "replaced", version: 2 });
  await vi.waitFor(() => expect(forget).toHaveBeenCalledWith("a1"));
  forget.mockRestore();
});

test("a measured notice makes the audio engine forget the correction and leaves listings and URLs alone", async () => {
  const { AudioEngine } = await import("@shadowcat/audio");
  const forget = vi.spyOn(AudioEngine.prototype, "forgetLoudness");
  let push!: (frame: unknown) => void;
  const connect: Connect = (handlers) => {
    push = (frame) => handlers.onMessage(JSON.stringify(frame));
    queueMicrotask(() => handlers.onMessage(JSON.stringify(welcomeFrame)));
    return Promise.resolve({ send: () => {}, close: () => handlers.onClose() });
  };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  const got: string[] = [];
  session.onAssetChanged((m) => got.push(m.op));
  await session.enter("w1");
  push({ type: "asset_changed", uuid: "a1", op: "measured", version: 2 });
  await vi.waitFor(() => expect(forget).toHaveBeenCalledWith("a1"));
  expect(got, "listing and stage listeners are not told").toEqual([]);
  forget.mockRestore();
});

test("evicted frame surfaces through onEvicted", async () => {
  let push!: (frame: unknown) => void;
  const connect: Connect = (handlers) => {
    push = (frame) => handlers.onMessage(JSON.stringify(frame));
    queueMicrotask(() => handlers.onMessage(JSON.stringify(welcomeFrame)));
    return Promise.resolve({ send: () => {}, close: () => handlers.onClose() });
  };
  const onEvicted = vi.fn();
  const session = new WorldSession({
    selfId: "u1",
    connect,
    modules: [coreUiStub],
    logger: silentLogger,
    onEvicted,
  });
  await session.enter("w1");
  push({ type: "evicted", user: null });
  await vi.waitFor(() => expect(onEvicted).toHaveBeenCalledOnce());
  expect(onEvicted).toHaveBeenCalledWith(undefined);
});

test("an evicted frame's reason reaches onEvicted", async () => {
  let push!: (frame: unknown) => void;
  const connect: Connect = (handlers) => {
    push = (frame) => handlers.onMessage(JSON.stringify(frame));
    queueMicrotask(() => handlers.onMessage(JSON.stringify(welcomeFrame)));
    return Promise.resolve({ send: () => {}, close: () => handlers.onClose() });
  };
  const onEvicted = vi.fn();
  const session = new WorldSession({
    selfId: "u1",
    connect,
    modules: [coreUiStub],
    logger: silentLogger,
    onEvicted,
  });
  await session.enter("w1");
  push({ type: "evicted", user: "u1", reason: "role_changed" });
  await vi.waitFor(() => expect(onEvicted).toHaveBeenCalledWith("role_changed"));
});

test("a reject frame calls onReject with the reason AND rolls back the optimistic prediction", async () => {
  let push!: (frame: unknown) => void;
  const sent: Array<Record<string, unknown>> = [];
  const connect: Connect = (handlers) => {
    push = (frame) => handlers.onMessage(JSON.stringify(frame));
    queueMicrotask(() => handlers.onMessage(JSON.stringify(welcomeFrame)));
    return Promise.resolve({
      send: (frame: string) => sent.push(JSON.parse(frame) as Record<string, unknown>),
      close: () => handlers.onClose(),
    });
  };
  const onReject = vi.fn();
  const session = new WorldSession({
    selfId: "u1",
    connect,
    modules: [coreUiStub],
    logger: silentLogger,
    onReject,
  });
  await session.enter("w1");

  const doc = buildActorDoc("w1", "G", { displayName: "G", visual: { kind: "image", asset: "a" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null });
  session.dispatchIntent([{ op: "create", doc }]);
  expect(session.documents.get(doc.id)).toBeDefined(); // optimistic prediction applied

  const intent = sent.find((f) => f.type === "intent") as { intent_id: string };
  push({ type: "reject", intent_id: intent.intent_id, reason: "forbidden", detail: null });

  await vi.waitFor(() => expect(onReject).toHaveBeenCalledExactlyOnceWith("forbidden", null));
  expect(session.documents.get(doc.id)).toBeUndefined(); // rolled back
});

test("a reject frame with detail passes it through to onReject", async () => {
  let push!: (frame: unknown) => void;
  const connect: Connect = (handlers) => {
    push = (frame) => handlers.onMessage(JSON.stringify(frame));
    queueMicrotask(() => handlers.onMessage(JSON.stringify(welcomeFrame)));
    return Promise.resolve({ send: () => {}, close: () => handlers.onClose() });
  };
  const onReject = vi.fn();
  const session = new WorldSession({
    selfId: "u1",
    connect,
    modules: [coreUiStub],
    logger: silentLogger,
    onReject,
  });
  await session.enter("w1");

  push({
    type: "reject",
    intent_id: "00000000-0000-0000-0000-000000000001",
    reason: "invalid",
    detail: "validator example-module: hp must be non-negative",
  });

  await vi.waitFor(() =>
    expect(onReject).toHaveBeenCalledWith(
      "invalid",
      "validator example-module: hp must be non-negative",
    ),
  );
});

function sceneCreates(sent: Array<Record<string, unknown>>): unknown[] {
  return sent.filter(
    (m) =>
      m.type === "intent" &&
      Array.isArray(m.ops) &&
      (m.ops as Array<{ op: string; doc?: { doc_type?: string } }>).some(
        (o) => o.op === "create" && o.doc?.doc_type === "scene",
      ),
  );
}

// A connect whose Welcome frames are pushed by the test AFTER enter() resolves —
// matching reality (Welcome arrives over an established socket, so intents the
// session dispatches while handling Welcome are actually transmitted).
function pushConnect(sent: Array<Record<string, unknown>>): { connect: Connect; push: (f: unknown) => void } {
  let push!: (f: unknown) => void;
  const connect: Connect = (handlers) => {
    push = (f) => handlers.onMessage(JSON.stringify(f));
    return Promise.resolve({ send: (d) => sent.push(JSON.parse(d)), close: () => handlers.onClose() });
  };
  return { connect, push: (f: unknown) => push(f) };
}

test("auto-creates a default scene on GM entry, exactly once across reconnect Welcomes", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const gmFrame = { ...welcomeFrame, user_role: "gm" };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(gmFrame);
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));
  // A reconnect re-fires Welcome; the optimistic-view guard must not double-create.
  push(gmFrame);
  await new Promise((r) => setTimeout(r, 20));
  expect(sceneCreates(sent)).toHaveLength(1);
});

test("sendPing transmits a scene_ping for the active scene; onPing fires on an inbound ping", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const gmFrame = { ...welcomeFrame, user_role: "gm" };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(gmFrame); // GM → auto-creates a scene (the ping's parent)
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));

  session.sendPing(12, 34);
  const ping = sent.find((m) => m.type === "scene_ping");
  expect(ping).toBeTruthy();
  expect(ping!.x).toBe(12);
  expect(typeof ping!.scene).toBe("string");

  const got: Array<{ user: string }> = [];
  session.onPing((m) => got.push(m));
  const sceneId = (
    (sceneCreates(sent)[0] as { ops: Array<{ doc?: { id?: string } }> }).ops.find((o) => o.doc)!.doc!.id
  ) as string;
  push({ type: "scene_ping", scene: sceneId, x: 1, y: 2, user: "u9" });
  await vi.waitFor(() => expect(got).toHaveLength(1));
  expect(got[0].user).toBe("u9");
});

test("sendEmote transmits an emote for the viewed scene; onEmote fires on an inbound emote", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const gmFrame = { ...welcomeFrame, user_role: "gm" };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(gmFrame); // GM → auto-creates a scene (the emote's scene)
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));

  session.sendEmote("tok1", "😀");
  const emote = sent.find((m) => m.type === "emote");
  expect(emote).toBeTruthy();
  expect(emote!.token).toBe("tok1");
  expect(emote!.emote).toBe("😀");
  expect(typeof emote!.scene).toBe("string");

  const got: Array<{ token: string; user: string }> = [];
  session.onEmote((m) => got.push(m));
  const sceneId = (
    (sceneCreates(sent)[0] as { ops: Array<{ doc?: { id?: string } }> }).ops.find((o) => o.doc)!.doc!.id
  ) as string;
  push({ type: "emote", scene: sceneId, token: "tok1", user: "u9", emote: "🔥" });
  await vi.waitFor(() => expect(got).toHaveLength(1));
  expect(got[0].user).toBe("u9");
});

test("does not auto-create a scene for a non-GM actor", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame); // user_role: "player"
  await vi.waitFor(() => expect(session.role).toBe("player"));
  await new Promise((r) => setTimeout(r, 20));
  expect(sceneCreates(sent)).toHaveLength(0);
});

function systemDefaultsCreates(sent: Array<Record<string, unknown>>): unknown[] {
  return sent.filter(
    (m) =>
      m.type === "intent" &&
      Array.isArray(m.ops) &&
      (m.ops as Array<{ op: string; doc?: { doc_type?: string } }>).some(
        (o) => o.op === "create" && o.doc?.doc_type === SYSTEM_DEFAULTS_DOC_TYPE,
      ),
  );
}

const systemModuleStub: Module = {
  manifest: {
    id: "system-stub", version: "1.0.0", dependencies: {},
    provides: [{ contract: SYSTEM_CONTRACT, cardinality: "singleton" as const }],
  },
  register: vi.fn(),
};

test("a GM's welcome dispatches no system-defaults create (the server seeds and refreshes the singleton from the installed package)", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const gmFrame = { ...welcomeFrame, user_role: "gm" };
  const session = new WorldSession({
    selfId: "u1", connect, modules: [coreUiStub, systemModuleStub], logger: silentLogger,
  });
  await session.enter("w1");
  push(gmFrame);
  await vi.waitFor(() => expect(session.role).toBe("gm"));
  await new Promise((r) => setTimeout(r, 20));
  expect(systemDefaultsCreates(sent)).toHaveLength(0);
});

test("a player's welcome dispatches nothing for system-defaults", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({
    selfId: "u1", connect, modules: [coreUiStub, systemModuleStub], logger: silentLogger,
  });
  await session.enter("w1");
  push(welcomeFrame); // user_role: "player"
  await vi.waitFor(() => expect(session.role).toBe("player"));
  await new Promise((r) => setTimeout(r, 20));
  expect(systemDefaultsCreates(sent)).toHaveLength(0);
});

test("dispatchIntent predicts via ctx.client and sends one correlated intent frame", async () => {
  // A core-ui stand-in whose register captures ctx.client (the optimistic view
  // modules read), so the prediction is observable.
  let capturedClient: { get(id: string): unknown } | null = null;
  const stub = {
    manifest: {
      id: "core-ui",
      version: "0.1.0",
      dependencies: {},
      provides: [{ contract: "shadowcat.surface:root", cardinality: "singleton" as const }],
    },
    register: (ctx: { client: { get(id: string): unknown } }) => {
      capturedClient = ctx.client;
    },
  };
  const sent: Array<Record<string, unknown>> = [];
  const connect: Connect = (handlers) => {
    queueMicrotask(() => handlers.onMessage(JSON.stringify(welcomeFrame)));
    return Promise.resolve({ send: (d) => sent.push(JSON.parse(d)), close: () => handlers.onClose() });
  };
  const session = new WorldSession({ selfId: "u1", connect, modules: [stub], logger: silentLogger });
  await session.enter("w1");
  await vi.waitFor(() => expect(capturedClient).not.toBeNull());

  const doc = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok-1");
  session.dispatchIntent([{ op: "create", doc }]);

  // Prediction: the optimistic view (ctx.client) shows the new doc immediately.
  expect(capturedClient!.get("tok-1")).toBeTruthy();
  // Send: exactly one intent frame, with a generated id and the same ops.
  const intents = sent.filter((m) => m.type === "intent");
  expect(intents).toHaveLength(1);
  expect(typeof intents[0].intent_id).toBe("string");
  expect((intents[0].intent_id as string).length).toBeGreaterThan(0);
  expect(intents[0].ops).toEqual([{ op: "create", doc }]);
});

test("dispatchIntent while disconnected drops the action (no orphaned prediction)", async () => {
  let capturedClient: { get(id: string): unknown } | null = null;
  const stub = {
    manifest: { id: "core-ui", version: "0.1.0", dependencies: {}, provides: [{ contract: "shadowcat.surface:root", cardinality: "singleton" as const }] },
    register: (ctx: { client: { get(id: string): unknown } }) => { capturedClient = ctx.client; },
  };
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [stub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(capturedClient).not.toBeNull());

  session.leave(); // tears down the socket → no transport
  const doc = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok-x");
  expect(session.dispatchIntent([{ op: "create", doc }])).toBe(false);

  // Neither predicted (no orphaned pending to mis-correlate) nor transmitted.
  expect(capturedClient!.get("tok-x")).toBeUndefined();
  expect(sent.filter((m) => m.type === "intent")).toHaveLength(0);
});

test("combat.createCombat before enter() throws not-connected instead of returning an id for a dropped op", () => {
  const session = new WorldSession({ selfId: "u1", connect: pushConnect([]).connect, modules: [], logger: silentLogger });
  expect(() => session.combat.createCombat("s1")).toThrow(CombatClientError);
  expect(() => session.combat.createCombat("s1")).toThrow(expect.objectContaining({ code: "not-connected" }));
});

test("a GM Welcome populates members in place (stable reference) for see-as labels", async () => {
  vi.mocked(listWorldMembers).mockResolvedValueOnce([
    { user: "u9", username: "Zara", role: "player" },
  ]);
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  // AppContext captures this reference at mount; it must stay valid as members load.
  const captured = session.members;
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm" });
  await vi.waitFor(() => expect(session.members.get("u9")).toBe("Zara"));
  // Mutated in place, never reassigned — the captured snapshot sees the update.
  expect(session.members).toBe(captured);
  expect(captured.get("u9")).toBe("Zara");
});

test("worldName holds the id on enter and takes the matching listWorlds name on a Welcome", async () => {
  vi.mocked(listWorlds).mockResolvedValueOnce([
    { id: "other", name: "Other World", role: "gm" },
    { id: "w1", name: "Rivertown", role: "player" },
  ]);
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  expect(session.worldName).toBe("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(session.worldName).toBe("Rivertown"));
});

test("worldName keeps the id when the world list read fails", async () => {
  vi.mocked(listWorlds).mockRejectedValueOnce(new Error("offline"));
  vi.mocked(listWorldMembers).mockClear();
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame);
  // The member fetch runs once the Welcome is handled; waiting on it lets the failed name read settle.
  await vi.waitFor(() => expect(listWorldMembers).toHaveBeenCalled());
  expect(session.worldName).toBe("w1");
});

test("the member fetch does not wait for a slow world list read", async () => {
  vi.mocked(listWorlds).mockReturnValueOnce(new Promise(() => {}));
  vi.mocked(listWorldMembers).mockClear();
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(listWorldMembers).toHaveBeenCalled());
  expect(session.worldName).toBe("w1");
});

test("a world list read that lands after leave() does not set worldName", async () => {
  let resolveList!: (worlds: Awaited<ReturnType<typeof listWorlds>>) => void;
  vi.mocked(listWorlds).mockReturnValueOnce(
    new Promise((resolve) => {
      resolveList = resolve;
    }),
  );
  vi.mocked(listWorldMembers).mockClear();
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(listWorldMembers).toHaveBeenCalled());
  session.leave();
  resolveList([{ id: "w1", name: "Rivertown", role: "player" }]);
  await new Promise((r) => setTimeout(r, 0));
  expect(session.worldName).toBe("");
});

test("leave() resets worldName", async () => {
  const { connect } = pushConnect([]);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  expect(session.worldName).toBe("w1");
  session.leave();
  expect(session.worldName).toBe("");
});

test("a Welcome fills memberProfiles in place from the roster, with the world-scoped avatar URL", async () => {
  vi.mocked(listWorldMembers).mockResolvedValueOnce([
    { user: "u9", username: "Zara", role: "player", colour: "#336699", pronouns: "she/her", has_avatar: true },
    { user: "u8", username: "Bo", role: "player", colour: null, pronouns: null, has_avatar: false },
  ]);
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  const captured = session.memberProfiles;
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(session.memberProfiles.has("u9")).toBe(true));
  expect(session.memberProfiles.get("u9")).toEqual({
    colour: "#336699",
    pronouns: "she/her",
    avatar: `/api/worlds/${welcomeFrame.world}/members/u9/avatar`,
  });
  // A member with nothing set has no entry; the map is mutated in place.
  expect(session.memberProfiles.has("u8")).toBe(false);
  expect(session.memberProfiles).toBe(captured);
});

test("presence frames update the reactive presence map in place (stable reference)", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  const captured = session.presence;
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(session.role).toBe("player"));
  expect(session.presence.has("u9")).toBe(false);

  push({ type: "presence", user: "u9", online: true });
  await vi.waitFor(() => expect(session.presence.get("u9")).toBe(true));
  push({ type: "presence", user: "u9", online: false });
  await vi.waitFor(() => expect(session.presence.get("u9")).toBe(false));
  expect(session.presence).toBe(captured);
});

test("a late-joining Welcome seeds presence from online_users, marks other members offline, and a reconnect replaces the snapshot", async () => {
  const roster = [
    { user: "u9", username: "Zara", role: "player" as const },
    { user: "u8", username: "Bo", role: "player" as const },
  ];
  vi.mocked(listWorldMembers).mockResolvedValueOnce(roster).mockResolvedValueOnce(roster);
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  const captured = session.presence;
  await session.enter("w1");
  push({ ...welcomeFrame, online_users: ["u9"] });
  await vi.waitFor(() => expect(session.presence.get("u8")).toBe(false));
  expect(session.presence.get("u9")).toBe(true);
  expect(session.presence).toBe(captured);

  // A later Welcome (reconnect) replaces the snapshot instead of merging into it.
  push({ ...welcomeFrame, online_users: ["u8"] });
  await vi.waitFor(() => expect(session.presence.get("u8")).toBe(true));
  await vi.waitFor(() => expect(session.presence.get("u9")).toBe(false));
});

test("a member_profile frame updates memberProfiles in place with a cache-busted avatar URL, and clears an emptied profile", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  const captured = session.memberProfiles;
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(session.role).toBe("player"));

  push({ type: "member_profile", user: "u9", username: "Zara", colour: "#336699", pronouns: "they/them", has_avatar: true });
  await vi.waitFor(() => expect(session.memberProfiles.has("u9")).toBe(true));
  expect(session.memberProfiles.get("u9")).toEqual({
    colour: "#336699",
    pronouns: "they/them",
    avatar: expect.stringMatching(new RegExp(`^/api/worlds/w1/members/u9/avatar\\?v=\\d+$`)),
  });
  const first = session.memberProfiles.get("u9")!.avatar;

  push({ type: "member_profile", user: "u9", username: "Zara", colour: "#336699", pronouns: null, has_avatar: true });
  await vi.waitFor(() => expect(session.memberProfiles.get("u9")!.pronouns).toBeNull());
  expect(session.memberProfiles.get("u9")!.avatar).not.toBe(first);

  push({ type: "member_profile", user: "u9", username: "Zara", colour: null, pronouns: null, has_avatar: false });
  await vi.waitFor(() => expect(session.memberProfiles.has("u9")).toBe(false));
  expect(session.memberProfiles).toBe(captured);
});

test("a member_profile frame for an unlisted member adds it to members and the roster as offline, and keeps a known presence", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  const capturedMembers = session.members;
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(session.role).toBe("player"));
  expect(session.members.has("u7")).toBe(false);

  push({ type: "member_profile", user: "u7", username: "Newcomer", colour: null, pronouns: null, has_avatar: false });
  await vi.waitFor(() => expect(session.members.get("u7")).toBe("Newcomer"));
  expect(session.presence.get("u7")).toBe(false);
  expect(session.members).toBe(capturedMembers);

  // A later frame (a profile change) never resets a presence the member's own frame set.
  push({ type: "presence", user: "u7", online: true });
  await vi.waitFor(() => expect(session.presence.get("u7")).toBe(true));
  push({ type: "member_profile", user: "u7", username: "Newcomer", colour: "#336699", pronouns: null, has_avatar: false });
  await vi.waitFor(() => expect(session.memberProfiles.has("u7")).toBe(true));
  expect(session.presence.get("u7")).toBe(true);
});

test("a player Welcome also populates members (chat resolves author/recipient names for every role)", async () => {
  vi.mocked(listWorldMembers).mockResolvedValueOnce([
    { user: "u9", username: "Zara", role: "player" },
  ]);
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "player" });
  await vi.waitFor(() => expect(session.members.get("u9")).toBe("Zara"));
});

test("an intent dispatched while reconnecting is predicted, queued, and flushed after resync", async () => {
  let capturedClient: { get(id: string): unknown } | null = null;
  const stub = {
    manifest: { id: "core-ui", version: "0.1.0", dependencies: {}, provides: [{ contract: "shadowcat.surface:root", cardinality: "singleton" as const }] },
    register: (ctx: { client: { get(id: string): unknown } }) => { capturedClient = ctx.client; },
  };
  const sent: Array<Record<string, unknown>> = [];
  let handlers!: { onMessage: (d: string) => void; onClose: () => void };
  let connectCount = 0;
  const connect: Connect = (h) => {
    connectCount++;
    handlers = h;
    return Promise.resolve({ send: (d) => sent.push(JSON.parse(d)), close: () => h.onClose() });
  };
  const session = new WorldSession({ selfId: "u1", connect, modules: [stub], logger: silentLogger });
  await session.enter("w1");
  handlers.onMessage(JSON.stringify(welcomeFrame));
  await vi.waitFor(() => expect(capturedClient).not.toBeNull());

  // Transport drops but the client stays running → reconnecting.
  handlers.onClose();
  const doc = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok-off");
  session.dispatchIntent([{ op: "create", doc }]);
  // Predicted immediately, but NOT transmitted while offline.
  expect(capturedClient!.get("tok-off")).toBeTruthy();
  const offSent = (): Array<Record<string, unknown>> =>
    sent.filter((m) => m.type === "intent" && JSON.stringify(m.ops).includes("tok-off"));
  expect(offSent()).toHaveLength(0);

  // Reconnect fires (backoff), then a fresh Welcome → resync completes → flush.
  await vi.waitFor(() => expect(connectCount).toBe(2), { timeout: 2000 });
  handlers.onMessage(JSON.stringify(welcomeFrame));
  await vi.waitFor(() => expect(offSent()).toHaveLength(1));
});

/** A WorldSession over a hand-driven transport, for the reconnect tests below: `handlers` is
 * the newest connection's, `sent` collects every frame sent, `client` is the optimistic view
 * modules receive, and `lost` counts `onIntentsLost` calls. */
async function reconnectHarness() {
  let client!: { get(id: string): unknown };
  const stub = {
    manifest: { id: "core-ui", version: "0.1.0", dependencies: {}, provides: [{ contract: "shadowcat.surface:root", cardinality: "singleton" as const }] },
    register: (ctx: { client: { get(id: string): unknown } }) => { client = ctx.client; },
  };
  const sent: Array<Record<string, unknown>> = [];
  let handlers!: { onMessage: (d: string) => void; onClose: () => void };
  let connectCount = 0;
  const connect: Connect = (h) => {
    connectCount++;
    handlers = h;
    return Promise.resolve({ send: (d) => sent.push(JSON.parse(d)), close: () => h.onClose() });
  };
  const onIntentsLost = vi.fn();
  const onEvicted = vi.fn();
  const session = new WorldSession({ selfId: "u1", connect, modules: [stub], logger: silentLogger, onIntentsLost, onEvicted });
  await session.enter("w1");
  handlers.onMessage(JSON.stringify(welcomeFrame));
  await vi.waitFor(() => expect(client).toBeDefined());
  return {
    session,
    sent,
    onIntentsLost,
    onEvicted,
    get client() { return client; },
    get handlers() { return handlers; },
    get connectCount() { return connectCount; },
  };
}

test("a change lost with the connection is undone after the resync", async () => {
  const h = await reconnectHarness();
  const doc = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok-lost");
  h.session.dispatchIntent([{ op: "create", doc }]);
  expect(h.client.get("tok-lost")).toBeTruthy();

  // The transport closes before any reply; the server never saw the change.
  h.handlers.onClose();
  await vi.waitFor(() => expect(h.connectCount).toBe(2), { timeout: 2000 });
  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, current_seq: 1 }));
  expect(h.client.get("tok-lost")).toBeTruthy(); // still shown until the resync ends
  h.handlers.onMessage(JSON.stringify({ type: "resync_end", current_seq: 1 }));

  await vi.waitFor(() => expect(h.client.get("tok-lost")).toBeUndefined());
  expect(h.onIntentsLost).toHaveBeenCalledTimes(1);
  expect(h.onIntentsLost).toHaveBeenCalledWith(false);
});

/** Finds the first `move_request` frame in `sent`.
 * @param sent The frames sent so far.
 * @returns The index of the first `move_request` frame, or -1 when none was sent.
 * @example
 * ```
 * const at = firstMoveIndex([{ type: "intent" }, { type: "move_request" }]); // 1
 * ```
 */
function firstMoveIndex(sent: Array<Record<string, unknown>>): number {
  return sent.findIndex((m) => m.type === "move_request");
}

test("a move requested while catching up after a reconnect is sent after the saved edits", async () => {
  const h = await reconnectHarness();
  h.handlers.onClose();
  const doc = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok-saved");
  h.session.dispatchIntent([{ op: "create", doc }]);
  await vi.waitFor(() => expect(h.connectCount).toBe(2), { timeout: 2000 });
  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, current_seq: 1 }));

  // The transport is open but the resync has not finished: the move waits.
  const moved = h.session.moveRequest("s1", [{ tokenId: "tok-saved", path: [[0, 0], [100, 0]] }]);
  moved.catch(() => {});
  expect(firstMoveIndex(h.sent)).toBe(-1);
  // An edit made after the move waits too and leaves after it.
  const later = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok-later");
  h.session.dispatchIntent([{ op: "create", doc: later }]);

  h.handlers.onMessage(JSON.stringify({ type: "resync_end", current_seq: 1 }));
  await vi.waitFor(() => expect(firstMoveIndex(h.sent)).toBeGreaterThan(-1));
  const editIndex = (id: string) => h.sent.findIndex((m) => m.type === "intent" && JSON.stringify(m.ops).includes(id));
  expect(editIndex("tok-saved")).toBeGreaterThan(-1);
  expect(editIndex("tok-saved")).toBeLessThan(firstMoveIndex(h.sent));
  expect(editIndex("tok-later")).toBeGreaterThan(firstMoveIndex(h.sent));
});

test("a move requested with no connection is refused at once and never sent later", async () => {
  const h = await reconnectHarness();
  h.handlers.onClose();
  await expect(h.session.moveRequest("s1", [{ tokenId: "tok1", path: [[0, 0], [100, 0]] }])).rejects.toThrow("not connected");

  await vi.waitFor(() => expect(h.connectCount).toBe(2), { timeout: 2000 });
  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, current_seq: 1 }));
  h.handlers.onMessage(JSON.stringify({ type: "resync_end", current_seq: 1 }));
  await Promise.resolve();
  expect(firstMoveIndex(h.sent)).toBe(-1);
});

test("a waiting move is refused when the connection drops again and never sent later", async () => {
  const h = await reconnectHarness();
  h.handlers.onClose();
  await vi.waitFor(() => expect(h.connectCount).toBe(2), { timeout: 2000 });
  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, current_seq: 1 }));
  const moved = h.session.moveRequest("s1", [{ tokenId: "tok1", path: [[0, 0], [100, 0]] }]);
  const refused = expect(moved).rejects.toThrow("not connected");

  h.handlers.onClose();
  await refused;

  await vi.waitFor(() => expect(h.connectCount).toBe(3), { timeout: 4000 });
  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, current_seq: 1 }));
  h.handlers.onMessage(JSON.stringify({ type: "resync_end", current_seq: 1 }));
  await Promise.resolve();
  expect(firstMoveIndex(h.sent)).toBe(-1);
});

test("a change confirmed by the replay, and one queued offline, are kept", async () => {
  const h = await reconnectHarness();
  const confirmed = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok-confirmed");
  h.session.dispatchIntent([{ op: "create", doc: confirmed }]);
  const intentId = h.sent.find((m) => m.type === "intent" && JSON.stringify(m.ops).includes("tok-confirmed"))!.intent_id;

  h.handlers.onClose();
  const queued = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok-queued");
  h.session.dispatchIntent([{ op: "create", doc: queued }]);
  await vi.waitFor(() => expect(h.connectCount).toBe(2), { timeout: 2000 });

  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, current_seq: 1 }));
  // The server did commit the first change; its replayed event names the intent.
  h.handlers.onMessage(
    JSON.stringify({
      type: "event",
      command: { seq: 1, world_id: "w1", author: "u1", ts: 0, ops: [{ op: "create", doc: confirmed }] },
      intent_id: intentId,
    }),
  );
  h.handlers.onMessage(JSON.stringify({ type: "resync_end", current_seq: 1 }));

  await vi.waitFor(() =>
    expect(h.sent.filter((m) => m.type === "intent" && JSON.stringify(m.ops).includes("tok-queued"))).toHaveLength(1),
  );
  expect(h.onIntentsLost).not.toHaveBeenCalled();
  expect(h.client.get("tok-confirmed")).toBeTruthy();
  expect(h.client.get("tok-queued")).toBeTruthy();
});

test("a reconnect Welcome that seats the session with another role reports a role change", async () => {
  const h = await reconnectHarness();
  h.handlers.onClose();
  await vi.waitFor(() => expect(h.connectCount).toBe(2), { timeout: 2000 });

  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, user_role: "gm" }));

  await vi.waitFor(() => expect(h.onEvicted).toHaveBeenCalledWith("role_changed"));
  // The session that held the old role is not re-seated: a new session takes the new role.
  expect(h.session.role).toBe("player");
});

test("a reconnect Welcome with the same role reports nothing", async () => {
  const h = await reconnectHarness();
  h.handlers.onClose();
  await vi.waitFor(() => expect(h.connectCount).toBe(2), { timeout: 2000 });

  h.handlers.onMessage(JSON.stringify(welcomeFrame));
  await new Promise((r) => setTimeout(r, 20));

  expect(h.onEvicted).not.toHaveBeenCalled();
});

test("a role change evicts a session whose sent change is unconfirmed and says it may be saved", async () => {
  const h = await reconnectHarness();
  h.session.dispatchIntent([{ op: "create", doc: gapToken("tok-sent") }]);

  h.handlers.onMessage(JSON.stringify({ type: "evicted", user: "u1", reason: "role_changed" }));

  expect(h.onIntentsLost).toHaveBeenCalledTimes(1);
  expect(h.onIntentsLost).toHaveBeenCalledWith(true);
  expect(h.onEvicted).toHaveBeenCalledWith("role_changed");
});

test("a role change Welcome says a change still queued offline was not saved", async () => {
  const h = await reconnectHarness();
  h.handlers.onClose();
  h.session.dispatchIntent([{ op: "create", doc: gapToken("tok-queued-offline") }]);
  await vi.waitFor(() => expect(h.connectCount).toBe(2), { timeout: 2000 });

  const framesBefore = h.sent.length;

  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, user_role: "gm" }));

  await vi.waitFor(() => expect(h.onEvicted).toHaveBeenCalledWith("role_changed"));
  expect(h.onIntentsLost).toHaveBeenCalledTimes(1);
  expect(h.onIntentsLost).toHaveBeenCalledWith(false);
  // The change is reported as not saved, so it must not be sent afterwards.
  expect(h.sent.slice(framesBefore).filter((m) => m.type === "intent")).toEqual([]);
});

test("a role change Welcome reports a change sent before the drop once, as maybe saved", async () => {
  const h = await reconnectHarness();
  h.session.dispatchIntent([{ op: "create", doc: gapToken("tok-sent-before-drop") }]);
  h.handlers.onClose();
  await vi.waitFor(() => expect(h.connectCount).toBe(2), { timeout: 2000 });

  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, user_role: "gm" }));

  await vi.waitFor(() => expect(h.onEvicted).toHaveBeenCalledWith("role_changed"));
  expect(h.onIntentsLost).toHaveBeenCalledTimes(1);
  expect(h.onIntentsLost).toHaveBeenCalledWith(true);
});

test("a removal reports no lost changes", async () => {
  const h = await reconnectHarness();
  h.session.dispatchIntent([{ op: "create", doc: gapToken("tok-removed") }]);

  h.handlers.onMessage(JSON.stringify({ type: "evicted", user: "u1", reason: "removed" }));

  expect(h.onEvicted).toHaveBeenCalledWith("removed");
  expect(h.onIntentsLost).not.toHaveBeenCalled();
});

/** A token document with synthetic geometry, for the replay-gap tests. */
function gapToken(id: string): WireDocument {
  return buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, id);
}

/** Drops the harness connection, reconnects, and delivers a Welcome whose replay starts at
 * `replayFrom` (above the watermark, as when the server raises it to the resync floor), then
 * ends the resync at `current`. */
async function reconnectWithGap(h: Awaited<ReturnType<typeof reconnectHarness>>, current: number, replayFrom: number) {
  const before = h.connectCount;
  h.handlers.onClose();
  await vi.waitFor(() => expect(h.connectCount).toBe(before + 1), { timeout: 2000 });
  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, current_seq: current }));
  h.handlers.onMessage(JSON.stringify({ type: "resync_begin", from_seq: replayFrom }));
}

test("a change the server saved stays on screen when the replay starts later than asked", async () => {
  const h = await reconnectHarness();
  const saved = gapToken("tok-saved");
  h.session.dispatchIntent([{ op: "create", doc: saved }]);

  // The server saved it as seq 1, then the connection closed before the event arrived; the new
  // replay is empty because it starts at seq 2.
  vi.mocked(getWorldSnapshot).mockResolvedValueOnce({ documents: [saved], seq: 1 });
  await reconnectWithGap(h, 1, 2);
  h.handlers.onMessage(JSON.stringify({ type: "resync_end", current_seq: 1 }));

  await vi.waitFor(() => expect(h.onIntentsLost).toHaveBeenCalledTimes(1));
  expect(h.client.get("tok-saved")).toBeTruthy();
  expect(h.onIntentsLost).toHaveBeenCalledWith(true);
});

test("a reload after a replay gap drops deleted documents, keeps events that arrive during the load, and sends queued changes", async () => {
  const h = await reconnectHarness();
  const frame = (seq: number, doc: WireDocument) =>
    JSON.stringify({ type: "event", command: { seq, world_id: "w1", author: "u2", ts: 0, ops: [{ op: "create", doc }] }, intent_id: null });
  h.handlers.onMessage(frame(1, gapToken("tok-gone")));
  expect(h.client.get("tok-gone")).toBeTruthy();

  h.handlers.onClose();
  h.session.dispatchIntent([{ op: "create", doc: gapToken("tok-queued") }]);
  await vi.waitFor(() => expect(h.connectCount).toBe(2), { timeout: 2000 });
  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, current_seq: 3 }));
  h.handlers.onMessage(JSON.stringify({ type: "resync_begin", from_seq: 4 }));

  let release!: (v: { documents: WireDocument[]; seq: number }) => void;
  vi.mocked(getWorldSnapshot).mockReturnValueOnce(new Promise((r) => (release = r)));
  h.handlers.onMessage(JSON.stringify({ type: "resync_end", current_seq: 3 }));
  // Arrives while the snapshot loads; it is newer than the snapshot.
  h.handlers.onMessage(frame(4, gapToken("tok-during")));
  expect(h.client.get("tok-during")).toBeUndefined();
  release({ documents: [gapToken("tok-kept")], seq: 3 });

  await vi.waitFor(() => expect(h.client.get("tok-during")).toBeTruthy());
  expect(h.client.get("tok-gone")).toBeUndefined();
  expect(h.client.get("tok-kept")).toBeTruthy();
  expect(h.client.get("tok-queued")).toBeTruthy();
  expect(h.sent.filter((m) => m.type === "intent" && JSON.stringify(m.ops).includes("tok-queued"))).toHaveLength(1);
});

test("an edit made after the socket reopens, before the resync ends, is sent after the older queued edit", async () => {
  const h = await reconnectHarness();
  const sentFor = (id: string) => h.sent.filter((m) => m.type === "intent" && JSON.stringify(m.ops).includes(id));
  const order = () => h.sent.filter((m) => m.type === "intent").map((m) => (JSON.stringify(m.ops).includes("tok-first") ? "first" : "second"));

  h.handlers.onClose();
  h.session.dispatchIntent([{ op: "create", doc: gapToken("tok-first") }]);
  await vi.waitFor(() => expect(h.connectCount).toBe(2), { timeout: 2000 });
  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, current_seq: 1 }));

  // The socket is open but the resync has not ended: the newer edit waits behind the older one.
  h.session.dispatchIntent([{ op: "create", doc: gapToken("tok-second") }]);
  expect(sentFor("tok-second")).toHaveLength(0);
  expect(h.client.get("tok-second")).toBeTruthy();

  h.handlers.onMessage(JSON.stringify({ type: "resync_end", current_seq: 1 }));
  await vi.waitFor(() => expect(sentFor("tok-second")).toHaveLength(1));
  expect(order()).toEqual(["first", "second"]);

  // After the flush, edits go out at once again.
  h.session.dispatchIntent([{ op: "create", doc: gapToken("tok-third") }]);
  expect(sentFor("tok-third")).toHaveLength(1);
});

test("an edit made while the snapshot loads after a gap waits, though the queue is empty", async () => {
  const h = await reconnectHarness();
  h.handlers.onClose();
  await vi.waitFor(() => expect(h.connectCount).toBe(2), { timeout: 2000 });
  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, current_seq: 3 }));
  h.handlers.onMessage(JSON.stringify({ type: "resync_begin", from_seq: 4 }));
  let release!: (v: { documents: WireDocument[]; seq: number }) => void;
  vi.mocked(getWorldSnapshot).mockReturnValueOnce(new Promise((r) => (release = r)));
  h.handlers.onMessage(JSON.stringify({ type: "resync_end", current_seq: 3 }));

  h.session.dispatchIntent([{ op: "create", doc: gapToken("tok-during-load") }]);
  const sent = () => h.sent.filter((m) => m.type === "intent" && JSON.stringify(m.ops).includes("tok-during-load"));
  expect(sent()).toHaveLength(0);

  release({ documents: [], seq: 3 });
  await vi.waitFor(() => expect(sent()).toHaveLength(1));
});

test("a throw while a resync finishes does not leave later edits unsent", async () => {
  const h = await reconnectHarness();
  h.session.dispatchIntent([{ op: "create", doc: gapToken("tok-sent-before-drop") }]);
  h.onIntentsLost.mockImplementation(() => {
    throw new Error("callback failed");
  });
  h.handlers.onClose();
  await vi.waitFor(() => expect(h.connectCount).toBe(2), { timeout: 2000 });
  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, current_seq: 1 }));
  h.handlers.onMessage(JSON.stringify({ type: "resync_end", current_seq: 1 }));

  expect(h.onIntentsLost).toHaveBeenCalled();
  h.session.dispatchIntent([{ op: "create", doc: gapToken("tok-after-throw") }]);
  expect(h.sent.filter((m) => m.type === "intent" && JSON.stringify(m.ops).includes("tok-after-throw"))).toHaveLength(1);
});

test("a gap that arrives while a failing snapshot loads gets its own pass", async () => {
  const h = await reconnectHarness();
  let fail!: (e: Error) => void;
  vi.mocked(getWorldSnapshot).mockReturnValueOnce(new Promise((_, rej) => (fail = rej)));
  vi.mocked(getWorldSnapshot).mockResolvedValueOnce({ documents: [gapToken("tok-second-pass")], seq: 5 });
  const calls = vi.mocked(getWorldSnapshot).mock.calls.length;
  await reconnectWithGap(h, 3, 2);
  h.handlers.onMessage(JSON.stringify({ type: "resync_end", current_seq: 3 }));
  await vi.waitFor(() => expect(vi.mocked(getWorldSnapshot)).toHaveBeenCalledTimes(calls + 1));

  // A new gap during the load, then the load fails.
  h.handlers.onMessage(JSON.stringify({ type: "resync_begin", from_seq: 9 }));
  fail(new Error("offline"));

  await vi.waitFor(() => expect(vi.mocked(getWorldSnapshot)).toHaveBeenCalledTimes(calls + 2));
  await vi.waitFor(() => expect(h.client.get("tok-second-pass")).toBeTruthy());
});

test("when the snapshot cannot be loaded after a replay gap, nothing is undone or reported, and the next resync loads it", async () => {
  const h = await reconnectHarness();
  h.session.dispatchIntent([{ op: "create", doc: gapToken("tok-unsure") }]);

  vi.mocked(getWorldSnapshot).mockRejectedValueOnce(new Error("offline"));
  const calls = vi.mocked(getWorldSnapshot).mock.calls.length;
  await reconnectWithGap(h, 1, 2);
  h.handlers.onMessage(JSON.stringify({ type: "resync_end", current_seq: 1 }));

  await vi.waitFor(() => expect(vi.mocked(getWorldSnapshot)).toHaveBeenCalledTimes(calls + 1));
  await new Promise((r) => setTimeout(r, 20));
  expect(h.onIntentsLost).not.toHaveBeenCalled();
  expect(h.client.get("tok-unsure")).toBeTruthy();

  // A second drop and an ordinary replay: the missed events are still remembered, so the world
  // loads again and the change the server saved is neither undone nor reported.
  vi.mocked(getWorldSnapshot).mockResolvedValueOnce({ documents: [gapToken("tok-unsure")], seq: 1 });
  const before = h.connectCount;
  h.handlers.onClose();
  await vi.waitFor(() => expect(h.connectCount).toBe(before + 1), { timeout: 2000 });
  h.handlers.onMessage(JSON.stringify({ ...welcomeFrame, current_seq: 1 }));
  h.handlers.onMessage(JSON.stringify({ type: "resync_end", current_seq: 1 }));

  await vi.waitFor(() => expect(vi.mocked(getWorldSnapshot)).toHaveBeenCalledTimes(calls + 2));
  await new Promise((r) => setTimeout(r, 20));
  expect(h.onIntentsLost).not.toHaveBeenCalledWith(false);
  expect(h.client.get("tok-unsure")).toBeTruthy();
});

function actorWith(perms: Partial<WireDocument["permissions"]>): WireDocument {
  const d = buildActorDoc("w1", "G", { displayName: "G", visual: { kind: "image", asset: "a" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, "act1");
  d.permissions = { ...d.permissions, ...perms };
  return d;
}

test("canEdit: a non-GM owner may write /system/conditions; a non-owner may not; selfId is exposed", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u-self", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame); // user_role: "player", empty grants/requirements
  await vi.waitFor(() => expect(session.role).toBe("player"));

  expect(session.selfId).toBe("u-self");
  // DocRole "owner" floor grants core:write_fields → may write the /system subtree.
  const owned = actorWith({ users: { "u-self": "owner" } });
  expect(session.canEdit(owned, "/system/conditions")).toBe(true);
  // Default observer (read-only) → no write_fields.
  const other = actorWith({ default: "observer" });
  expect(session.canEdit(other, "/system/conditions")).toBe(false);
});

test("canEdit: effective token ownership (inherited from the linked actor) unlocks /engine writes", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u-self", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame); // user_role: "player", empty grants/requirements
  await vi.waitFor(() => expect(session.role).toBe("player"));

  // The actor this player owns, and a linked token carrying NO per-token override
  // and the shipping `buildTokenDoc` permissions default (observer = read-only).
  const actor = actorWith({});
  actor.owner = "u-self";
  const linked = buildTokenDoc(
    "w1",
    "s1",
    { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: null, actor_id: "act1", overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
    "tok-linked",
  );
  session.dispatchIntent([
    { op: "create", doc: actor },
    { op: "create", doc: linked },
  ]);

  expect(session.canEdit(session.documents.get("tok-linked")!, "/engine/x")).toBe(true);

  // Non-vacuity: the SAME token, same path — re-owning the ACTOR to someone else
  // (with no write to the token) revokes it. A mirror that ignored inheritance,
  // or defaulted open, would not flip here.
  session.dispatchIntent([
    { op: "update", doc_id: "act1", changes: [{ path: "/owner", old: "u-self", new: "u-other" }] },
  ]);
  expect(session.canEdit(session.documents.get("tok-linked")!, "/engine/x")).toBe(false);

  // A per-token override hands it back, beating the actor's owner.
  session.dispatchIntent([
    { op: "update", doc_id: "tok-linked", changes: [{ path: "/owner", old: null, new: "u-self" }] },
  ]);
  expect(session.canEdit(session.documents.get("tok-linked")!, "/engine/x")).toBe(true);

  // The owner floor stops at write_fields: an effective owner may not re-assign
  // ownership or edit permissions (both need core:edit_permissions).
  expect(session.canEdit(session.documents.get("tok-linked")!, "/owner")).toBe(false);
  expect(session.canEdit(session.documents.get("tok-linked")!, "/permissions/default")).toBe(false);
});

test("canEdit: effective ownership does not leak to non-token doc_types", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u-self", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(session.role).toBe("player"));

  // An ACTOR owned by this player, permissions read-only: `owner` keeps its
  // provenance-only meaning off tokens, so no write. Mirrors the server.
  const actor = actorWith({ default: "observer" });
  actor.owner = "u-self";
  expect(session.canEdit(actor, "/system/hp")).toBe(false);
});

test("canEdit: a GM bypasses the capability check", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u-self", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm" });
  await vi.waitFor(() => expect(session.role).toBe("gm"));
  const locked = actorWith({ default: "observer" });
  expect(session.canEdit(locked, "/system/conditions")).toBe(true);
});

test("canCreate: a GM may always create; a player needs a matching role_capabilities grant", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u-self", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({
    ...welcomeFrame,
    user_role: "player",
    role_capabilities: { all: [], by_type: { note: ["core:create"] } },
  });
  await vi.waitFor(() => expect(session.role).toBe("player"));

  expect(session.canCreate("note")).toBe(true);
  expect(session.canCreate("table")).toBe(false);
});

test("canCreate: a GM may create regardless of role_capabilities", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u-self", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm", role_capabilities: { all: [], by_type: {} } });
  await vi.waitFor(() => expect(session.role).toBe("gm"));
  expect(session.canCreate("note")).toBe(true);
});

test("canCreate: a capability-only Welcome (same role, no other reactive field changing) refreshes a reactive read of it", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u-self", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "player", role_capabilities: { all: [], by_type: {} } });
  await vi.waitFor(() => expect(session.role).toBe("player"));

  const { getByTestId } = render(CanCheckProbe, { props: { session, docType: "note" } });
  expect(getByTestId("probe-can-create").textContent).toBe("false");

  // Second Welcome, SAME role, widening role_capabilities — nothing else about the
  // session changes (role stays "player").
  push({ ...welcomeFrame, user_role: "player", role_capabilities: { all: [], by_type: { note: ["core:create"] } } });
  await vi.waitFor(() => expect(getByTestId("probe-can-create").textContent).toBe("true"));
});

test("canEdit: a capability-only Welcome (same role, no other reactive field changing) refreshes a reactive read of it", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u-self", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame); // user_role: "player", empty world_default_grants
  await vi.waitFor(() => expect(session.role).toBe("player"));

  const doc = actorWith({ default: "observer" });
  const { getByTestId } = render(CanCheckProbe, { props: { session, doc, path: "/system/hp" } });
  expect(getByTestId("probe-can-edit").textContent).toBe("false");

  // Second Welcome, SAME role, widening world_default_grants for the document's resolved
  // DocRole ("observer" — `worldGrants.by_role` is keyed by DocRole, not WorldRole) —
  // nothing else about the session changes (role stays "player").
  push({ ...welcomeFrame, user_role: "player", world_default_grants: { by_role: { observer: ["core:write_fields"] }, by_user: {} } });
  await vi.waitFor(() => expect(getByTestId("probe-can-edit").textContent).toBe("true"));
});

test("canDelete: a GM may always delete; the author of a grantAuthor'd document may; a plain observer may not", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u-self", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame); // user_role: "player"
  await vi.waitFor(() => expect(session.role).toBe("player"));

  const doc = grantAuthor(buildNoteDoc("w1", "N", ""), "u-self");
  expect(session.canDelete(doc)).toBe(true);

  const observed = { ...doc, permissions: { ...doc.permissions, users: {} } };
  expect(session.canDelete(observed)).toBe(false);
});

test("canDelete: a token's effective owner may delete it; a non-owner, and an owner's actor or wall, may not", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u-self", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame); // user_role: "player", empty grants
  await vi.waitFor(() => expect(session.role).toBe("player"));

  const actor = actorWith({});
  actor.owner = "u-self";
  const tokenBody = { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: null, actor_id: "act1", overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false };
  const linked = buildTokenDoc("w1", "s1", tokenBody, "tok-linked");
  const direct = buildTokenDoc("w1", "s1", { ...tokenBody, actor_id: null }, "tok-direct");
  const wall = { ...actorWith({ default: "observer" }), id: "wall1", doc_type: "wall", owner: "u-self" };
  session.dispatchIntent([
    { op: "create", doc: actor },
    { op: "create", doc: linked },
    { op: "create", doc: direct },
  ]);

  // Owner through the linked actor.
  expect(session.canDelete(session.documents.get("tok-linked")!)).toBe(true);
  // A token with no owner at all: not deletable by this player.
  expect(session.canDelete(session.documents.get("tok-direct")!)).toBe(false);
  // Owner through the per-token override.
  session.dispatchIntent([
    { op: "update", doc_id: "tok-direct", changes: [{ path: "/owner", old: null, new: "u-self" }] },
  ]);
  expect(session.canDelete(session.documents.get("tok-direct")!)).toBe(true);
  // Re-owning the actor away revokes the inherited grant.
  session.dispatchIntent([
    { op: "update", doc_id: "act1", changes: [{ path: "/owner", old: "u-self", new: "u-other" }] },
  ]);
  expect(session.canDelete(session.documents.get("tok-linked")!)).toBe(false);
  // The owner's actor and wall carry no delete.
  expect(session.canDelete(session.documents.get("act1")!)).toBe(false);
  expect(session.canDelete(wall as WireDocument)).toBe(false);
});

test("canDelete: a GM bypasses the capability check", async () => {
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u-self", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm" });
  await vi.waitFor(() => expect(session.role).toBe("gm"));
  const doc = actorWith({ default: "observer" });
  expect(session.canDelete(doc)).toBe(true);
});

test("subscribeScene sends scene_subscribe and re-establishes on a reconnect Welcome", async () => {
  let push!: (frame: unknown) => void;
  const sent: Array<Record<string, unknown>> = [];
  const connect: Connect = (handlers) => {
    push = (frame) => handlers.onMessage(JSON.stringify(frame));
    queueMicrotask(() => push(welcomeFrame));
    return Promise.resolve({ send: (d) => sent.push(JSON.parse(d)), close: () => handlers.onClose() });
  };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  await vi.waitFor(() => expect(session.role).toBe("player"));

  const frames: unknown[] = [];
  session.subscribeScene("identity", (f) => frames.push(f));
  await vi.waitFor(() => expect(sent.filter((m) => m.type === "scene_subscribe" && m.channel === "identity")).toHaveLength(1));
  const req = sent.find((m) => m.type === "scene_subscribe" && m.channel === "identity")!;
  // First frame resolves the underlying ws subscription + fires onUpdate.
  push({ type: "scene_derived", request_id: req.request_id, channel: "identity", computed_at_seq: 0, payload: {} });
  await vi.waitFor(() => expect(frames).toHaveLength(1));

  // A second Welcome (reconnect) must re-establish the subscription — and tear down
  // the prior one, so no duplicate server subscription leaks.
  push(welcomeFrame);
  await vi.waitFor(() => expect(sent.filter((m) => m.type === "scene_subscribe" && m.channel === "identity")).toHaveLength(2));
  await vi.waitFor(() =>
    expect(sent.some((m) => m.type === "scene_unsubscribe" && m.request_id === req.request_id)).toBe(true),
  );
});

test("sendChatMessage forwards ChatSendOptions verbatim into a send_message frame", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const connect: Connect = (handlers) => {
    queueMicrotask(() => handlers.onMessage(JSON.stringify(welcomeFrame)));
    return Promise.resolve({ send: (d) => sent.push(JSON.parse(d)), close: () => handlers.onClose() });
  };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  await vi.waitFor(() => expect(session.role).toBe("player"));

  void session.sendChatMessage({ channel: "general", content: "hi" });
  await vi.waitFor(() =>
    expect(sent.some((m) => m.type === "send_message" && m.channel === "general" && m.content === "hi")).toBe(true),
  );
});

test("the session subscribes to footprints itself and publishes each frame's resolved extents", async () => {
  let push!: (frame: unknown) => void;
  const sent: Array<Record<string, unknown>> = [];
  const connect: Connect = (handlers) => {
    push = (frame) => handlers.onMessage(JSON.stringify(frame));
    queueMicrotask(() => push(welcomeFrame));
    return Promise.resolve({ send: (d) => sent.push(JSON.parse(d)), close: () => handlers.onClose() });
  };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  await vi.waitFor(() => expect(session.role).toBe("player"));

  // Nothing computes a footprint before the server states one.
  expect(session.footprints.token("tok1")).toBeNull();

  const req = await vi.waitFor(() => {
    const m = sent.find((f) => f.type === "scene_subscribe" && f.channel === "footprints");
    expect(m).toBeDefined();
    return m!;
  });
  push({
    type: "scene_derived",
    request_id: req.request_id,
    channel: "footprints",
    computed_at_seq: 0,
    payload: {
      scenes: [
        { scene: "scene-1", unit: { w: 173.2, h: 200 }, tokens: [{ token: "tok1", extent: { w: 346.4, h: 400 }, level: null }] },
      ],
    },
  });
  await vi.waitFor(() => expect(session.footprints.token("tok1")).toEqual({ w: 346.4, h: 400 }));
  expect(session.footprints.unit("scene-1")).toEqual({ w: 173.2, h: 200 });

  // Leaving drops the extents with the connection they came from.
  session.leave();
  expect(session.footprints.token("tok1")).toBeNull();
});

test("the session subscribes to bars itself and publishes each frame's delivered nameplates and bars", async () => {
  let push!: (frame: unknown) => void;
  const sent: Array<Record<string, unknown>> = [];
  const connect: Connect = (handlers) => {
    push = (frame) => handlers.onMessage(JSON.stringify(frame));
    queueMicrotask(() => push(welcomeFrame));
    return Promise.resolve({ send: (d) => sent.push(JSON.parse(d)), close: () => handlers.onClose() });
  };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  await vi.waitFor(() => expect(session.role).toBe("player"));

  // Nothing is drawn before the server states a value.
  expect(session.bars.token("tok1")).toBeNull();

  const req = await vi.waitFor(() => {
    const m = sent.find((f) => f.type === "scene_subscribe" && f.channel === "bars");
    expect(m).toBeDefined();
    return m!;
  });
  push({
    type: "scene_derived",
    request_id: req.request_id,
    channel: "bars",
    computed_at_seq: 0,
    payload: {
      scenes: {
        "scene-1": {
          tokens: { tok1: { nameplate: "Goblin", nameplate_mode: "always", bars: [{ label: "HP", current: 4, max: 10, color: "#cc2222", mode: "always" }] } },
        },
      },
    },
  });
  await vi.waitFor(() => expect(session.bars.token("tok1")?.nameplate).toBe("Goblin"));
  expect(session.bars.token("tok1")?.bars).toHaveLength(1);

  // Leaving drops the values with the connection they came from.
  session.leave();
  expect(session.bars.token("tok1")).toBeNull();
});

test("defineCombatHooks ran: a module's combat:start listener fires on a start command", async () => {
  let push!: (frame: unknown) => void;
  const connect: Connect = (handlers) => {
    push = (frame) => handlers.onMessage(JSON.stringify(frame));
    queueMicrotask(() => push(welcomeFrame));
    return Promise.resolve({ send: () => {}, close: () => handlers.onClose() });
  };
  const startEvents: unknown[] = [];
  const combatModule: Module = {
    manifest: { id: "combat-listener", version: "0.1.0", dependencies: {} },
    register: (ctx) => {
      ctx.hooks.on("combat:start", (payload) => startEvents.push(payload));
    },
  };
  const session = new WorldSession({
    selfId: "u1",
    connect,
    modules: [coreUiStub, combatModule],
    logger: silentLogger,
  });
  await session.enter("w1");
  await vi.waitFor(() => expect(session.role).toBe("player"));

  push({
    type: "event",
    intent_id: null,
    command: {
      seq: 1,
      world_id: "w1",
      author: "gm",
      ts: 0,
      ops: [
        {
          op: "create",
          doc: buildCombatDoc("w1", { ...newCombatEngine("scene-1"), active: true, round: 1, order: ["a"] }),
        },
      ],
    },
  });

  await vi.waitFor(() => expect(startEvents).toHaveLength(1));
});

test("no combat hook emission on seedDocuments, applyIntent, or reject", async () => {
  const connect: Connect = (handlers) => {
    queueMicrotask(() => handlers.onMessage(JSON.stringify(welcomeFrame)));
    return Promise.resolve({ send: () => {}, close: () => handlers.onClose() });
  };
  const events: unknown[] = [];
  const combatModule: Module = {
    manifest: { id: "combat-listener", version: "0.1.0", dependencies: {} },
    register: (ctx) => {
      ctx.hooks.on("combat:start", (p) => events.push(p));
    },
  };
  const session = new WorldSession({
    selfId: "u1",
    connect,
    modules: [coreUiStub, combatModule],
    logger: silentLogger,
  });
  await session.enter("w1");
  await vi.waitFor(() => expect(session.role).toBe("player"));

  // seedDocuments bypasses onCommand entirely (a snapshot LOAD, not an applied command).
  session.store.seedDocuments([
    buildCombatDoc("w1", { ...newCombatEngine("scene-1"), active: true, round: 1, order: ["a"] }),
  ]);
  // An optimistic predicted create, never applied through onCommand.
  session.dispatchIntent([
    { op: "create", doc: buildCombatDoc("w1", { ...newCombatEngine("scene-2"), active: true, round: 1, order: [] }) },
  ]);

  await new Promise((r) => setTimeout(r, 0));
  expect(events).toHaveLength(0);
  session.leave();
});

test("COMBAT_SERVICE is services.get-able from a module's ModuleContext", async () => {
  const connect: Connect = (handlers) => {
    queueMicrotask(() => handlers.onMessage(JSON.stringify(welcomeFrame)));
    return Promise.resolve({ send: () => {}, close: () => handlers.onClose() });
  };
  let resolved: unknown;
  const combatModule: Module = {
    manifest: { id: "combat-consumer", version: "0.1.0", dependencies: {} },
    register: (ctx) => {
      resolved = ctx.services.get(COMBAT_SERVICE);
    },
  };
  const session = new WorldSession({
    selfId: "u1",
    connect,
    modules: [coreUiStub, combatModule],
    logger: silentLogger,
  });
  await session.enter("w1");
  await vi.waitFor(() => expect(session.role).toBe("player"));

  expect(resolved).toBe(session.combat);
});

test("the combat subscription is established after Welcome and reflects a delivered frame; leave() resets it", async () => {
  let push!: (frame: unknown) => void;
  const sent: Array<Record<string, unknown>> = [];
  const connect: Connect = (handlers) => {
    push = (frame) => handlers.onMessage(JSON.stringify(frame));
    queueMicrotask(() => push(welcomeFrame));
    return Promise.resolve({ send: (d) => sent.push(JSON.parse(d)), close: () => handlers.onClose() });
  };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  await vi.waitFor(() => expect(session.role).toBe("player"));

  expect(session.combat.resolved.combats).toEqual([]);

  const req = await vi.waitFor(() => {
    const m = sent.find((f) => f.type === "scene_subscribe" && f.channel === "combat");
    expect(m).toBeDefined();
    return m!;
  });
  push({
    type: "scene_derived",
    request_id: req.request_id,
    channel: "combat",
    computed_at_seq: 0,
    payload: {
      combats: [
        { id: "combat-1", scene_id: "scene-1", combatants: [{ id: "cc-1", resources: null, movement_cells: null }] },
      ],
    },
  });
  await vi.waitFor(() => expect(session.combat.resolved.combats).toHaveLength(1));

  session.leave();
  expect(session.combat.resolved.combats).toEqual([]);
});

// Minimal SceneToolHost fake (mirrors @shadowcat/ui-kit's `fakeSceneHost` fixture, not
// exported from the ui-kit barrel — this package only needs the one method under test here).
function fakeMoveHost(): import("@shadowcat/render").SceneToolHost & {
  calls: Array<{ id: string; moverVision: unknown; moverLight: unknown }>;
} {
  const calls: Array<{ id: string; moverVision: unknown; moverLight: unknown }> = [];
  return {
    setActiveTool: () => {},
    snap: (p) => p,
    setSnapEnabled: () => {},
    setSnapMode: () => {},
    panToPoint: () => {},
    panToToken: () => {},
    fitToVisible: () => {},
    previewGrid: () => {},
    tokenBadges: () => null,
    setDraggingToken: () => {},
    previewOverlay: () => {},
    clearOverlay: () => {},
    gridDistance: () => 0,
    drawMeasure: () => {},
    clearMeasure: () => {},
    addPing: () => {},
    addEmote: () => {},
    animateAlongPath: () => {},
    animateSamples: (id, _s, _d, _st, _sn, moverVision, moverLight) => { calls.push({ id, moverVision, moverLight }); },
    calls,
  };
}

function moveStreamFrame(
  scene: string,
  moverVision: unknown = null,
  truncated: boolean | null = false,
  moverLight: unknown = null,
): Record<string, unknown> {
  return {
    type: "move_stream",
    request_id: "r1",
    token_id: "tok1",
    mover: "u1",
    scene,
    start_server_ms: 0,
    duration_ms: 1000,
    stop: [100, 0],
    samples: [{ t_ms: 0, pos: [0, 0] }, { t_ms: 500, pos: [100, 0] }],
    mover_vision: moverVision,
    mover_light: moverLight,
    cost: 2,
    truncated,
  };
}

test("onMoveStream forwards to sceneInteraction (incl. moverVision) for the active scene", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const gmFrame = { ...welcomeFrame, user_role: "gm" };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(gmFrame); // GM auto-creates the active scene
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));
  const sceneId = (
    (sceneCreates(sent)[0] as { ops: Array<{ doc?: { id?: string } }> }).ops.find((o) => o.doc)!.doc!.id
  ) as string;

  const host = fakeMoveHost();
  session.sceneInteraction.attach(host);
  const moverVision = [{ t_ms: 0, polygons: [[[0, 0], [20, 0], [20, 20]]] }];
  const moverLight = [{ t_ms: 0, pos: [0, 0], bright: 100, dim: 200, color: 0xffcc66, intensity: 1, falloff: "linear" as const, polygons: [[[0, 0], [20, 0], [20, 20]]] }];
  push(moveStreamFrame(sceneId, moverVision, false, moverLight));
  await vi.waitFor(() => expect(host.calls).toHaveLength(1));
  expect(host.calls[0]).toEqual({
    id: "tok1",
    moverVision: [{ tMs: 0, polygons: [[[0, 0], [20, 0], [20, 20]]] }],
    moverLight: [{ tMs: 0, pos: [0, 0], bright: 100, dim: 200, color: 0xffcc66, intensity: 1, falloff: "linear" as const, polygons: [[[0, 0], [20, 0], [20, 20]]] }],
  });
});

test("onMoveStream for a non-active scene is ignored (fail-closed cross-scene guard)", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const gmFrame = { ...welcomeFrame, user_role: "gm" };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(gmFrame);
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));

  const host = fakeMoveHost();
  session.sceneInteraction.attach(host);
  push(moveStreamFrame("some-other-scene-id"));
  await new Promise((r) => setTimeout(r, 20));
  expect(host.calls).toHaveLength(0);
});

test("viewedSceneId: player follows activeScene, else the first scene", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame); // player
  await vi.waitFor(() => expect(session.role).toBe("player"));

  // Predict two scenes + a world-settings doc into the optimistic view.
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "s0") }]);
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "s1") }]);
  expect(session.viewedSceneId).toBe("s0"); // no activeScene yet ⇒ first scene

  session.dispatchIntent([{ op: "create", doc: buildWorldSettingsDoc("w1", { ...structuredClone(DEFAULT_WORLD_SETTINGS), activeScene: "s1" }) }]);
  expect(session.viewedSceneId).toBe("s1"); // follows activeScene
});

test("viewedLevel is null for a level-less scene", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame); // player
  await vi.waitFor(() => expect(session.role).toBe("player"));

  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "s0") }]);
  expect(session.viewedLevel).toBeNull();
});

test("viewedLevel: a GM defaults to the scene's first level and persists a change", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const gmFrame = { ...welcomeFrame, user_role: "gm" };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(gmFrame);
  await vi.waitFor(() => expect(session.role).toBe("gm"));

  session.dispatchIntent([{
    op: "create",
    doc: buildSceneDoc(
      "w1",
      { levels: [{ id: "l1", name: "Ground", bottom: 0, top: 10, background: null }, { id: "l2", name: "Upper", bottom: 10, top: 20, background: null }] },
      "s0",
    ),
  }]);
  expect(session.viewedLevel).toBe("l1"); // defaults to the first level

  session.setViewedLevel("l2");
  expect(session.viewedLevel).toBe("l2");
  expect(getViewedLevel("w1", "s0")).toBe("l2"); // persisted
});

test("viewedLevel: a GM's setViewedLevel is observable through Svelte reactivity, not just a direct getter read", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const gmFrame = { ...welcomeFrame, user_role: "gm" };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(gmFrame);
  await vi.waitFor(() => expect(session.role).toBe("gm"));

  // A scene id distinct from the sibling test's "s0" — `sessionState`'s persisted `viewedLevel`
  // map is module-global, and the sibling test above persists "s0" as "l2" already, which would
  // otherwise leak in as this session's seeded default on first read.
  session.dispatchIntent([{
    op: "create",
    doc: buildSceneDoc(
      "w1",
      { levels: [{ id: "l1", name: "Ground", bottom: 0, top: 10, background: null }, { id: "l2", name: "Upper", bottom: 10, top: 20, background: null }] },
      "sReactivity",
    ),
  }]);

  // `LevelSwitcher`'s `active={ctx.viewedLevel}` prop binding is a $derived-like reactive read —
  // a plain direct getter call (as the test above does) cannot tell a correctly-reactive source
  // from one whose mutation is invisible to Svelte (the exact `$state(new Map())` gotcha).
  const { before, after } = reactiveRead(
    () => session.viewedLevel,
    () => session.setViewedLevel("l2"),
  );
  expect(before).toBe("l1");
  expect(after).toBe("l2");
});

test("viewedLevel: a player tracks their primary token's elevation, no explicit call needed", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame); // player
  await vi.waitFor(() => expect(session.role).toBe("player"));

  session.dispatchIntent([{
    op: "create",
    doc: buildSceneDoc(
      "w1",
      { levels: [{ id: "l1", name: "Ground", bottom: 0, top: 10, background: null }, { id: "l2", name: "Upper", bottom: 10, top: 20, background: null }] },
      "s0",
    ),
  }]);
  const token = buildTokenDoc("w1", "s0", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: 0, lock_rotation: false, identity_hidden: false }, "tok1");
  token.owner = "u1";
  session.dispatchIntent([{ op: "create", doc: token }]);
  expect(session.viewedLevel).toBe("l1");

  session.dispatchIntent([{ op: "update", doc_id: "tok1", changes: [{ path: "/engine/elevation", old: 0, new: 15, remove: false }] }]);
  expect(session.viewedLevel).toBe("l2"); // follows the token through the band change, no setViewedLevel call
});

test("setGmViewedScene overrides only for a GM; a player call is ignored", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame); // player
  await vi.waitFor(() => expect(session.role).toBe("player"));
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "s0") }]);
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "s1") }]);
  session.dispatchIntent([{ op: "create", doc: buildWorldSettingsDoc("w1", { ...structuredClone(DEFAULT_WORLD_SETTINGS), activeScene: "s1" }) }]);

  session.setGmViewedScene("s0"); // player: ignored
  expect(session.viewedSceneId).toBe("s1");
});

test("a GM roams locally with gmViewedScene; clearing it follows activeScene again", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm" }); // GM auto-creates one scene
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));
  const first = (sceneCreates(sent)[0] as { ops: Array<{ doc?: { id?: string } }> }).ops.find((o) => o.doc)!.doc!.id as string;
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "sB") }]);
  session.dispatchIntent([{ op: "create", doc: buildWorldSettingsDoc("w1", { ...structuredClone(DEFAULT_WORLD_SETTINGS), activeScene: first }) }]);

  session.setGmViewedScene("sB");
  expect(session.viewedSceneId).toBe("sB"); // roaming
  session.setGmViewedScene(null);
  expect(session.viewedSceneId).toBe(first); // follows active again
});

test("setGmViewedScene scene-scopes tokenSelection instead of leaking or clearing it", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm" });
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));
  const first = (sceneCreates(sent)[0] as { ops: Array<{ doc?: { id?: string } }> }).ops.find((o) => o.doc)!.doc!.id as string;
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "sB") }]);

  // Select a token while viewing the first (auto-created, active-by-default) scene.
  session.tokenSelection.set(["tokA"]);
  expect(session.tokenSelection.has("tokA")).toBe(true);

  // Roam to sB: the selection must not leak (tokA lives in the first scene, not sB).
  session.setGmViewedScene("sB");
  expect(session.tokenSelection.ids.size).toBe(0);

  // Select a different token while viewing sB.
  session.tokenSelection.set(["tokB"]);

  // Roam back to the first scene: its stashed selection is restored, sB's is stashed.
  session.setGmViewedScene(first);
  expect(session.tokenSelection.has("tokA")).toBe(true);
  expect(session.tokenSelection.has("tokB")).toBe(false);

  // Roam to sB again: restores tokB, not tokA.
  session.setGmViewedScene("sB");
  expect(session.tokenSelection.has("tokB")).toBe(true);
  expect(session.tokenSelection.has("tokA")).toBe(false);

  // Roam to a never-visited third scene: empty, not a leak from either stash.
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "sC") }]);
  session.setGmViewedScene("sC");
  expect(session.tokenSelection.ids.size).toBe(0);
});

test("onMoveStream gates on the GM's LOCAL viewed scene, not activeScene", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm" });
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));
  const active = (sceneCreates(sent)[0] as { ops: Array<{ doc?: { id?: string } }> }).ops.find((o) => o.doc)!.doc!.id as string;
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "sB") }]);
  session.dispatchIntent([{ op: "create", doc: buildWorldSettingsDoc("w1", { ...structuredClone(DEFAULT_WORLD_SETTINGS), activeScene: active }) }]);
  session.setGmViewedScene("sB"); // roaming to sB while players stay on `active`

  const host = fakeMoveHost();
  session.sceneInteraction.attach(host);
  push(moveStreamFrame(active)); // the players' scene — must NOT animate in the GM's local view
  await new Promise((r) => setTimeout(r, 20));
  expect(host.calls).toHaveLength(0);
  push(moveStreamFrame("sB")); // the GM's viewed scene — animates
  await vi.waitFor(() => expect(host.calls).toHaveLength(1));
});

test("onMoveOutcome: a move_stream whose stop matches the requested goal fires 'executed'", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(session.role).toBe("player"));

  const got: Array<{ tokenId: string; outcome: string }> = [];
  session.onMoveOutcome((m) => got.push(m));
  const resolved = session.moveRequest("s1", [{ tokenId: "tok1", path: [[0, 0], [100, 0]] }]);
  await vi.waitFor(() => expect(sent.some((m) => m.type === "move_request")).toBe(true));
  const reqId = sent.find((m) => m.type === "move_request")!.request_id as string;
  push({ ...moveStreamFrame("s1"), request_id: reqId, stop: [100, 0] });
  await resolved;
  await vi.waitFor(() => expect(got).toHaveLength(1));
  expect(got[0]).toEqual({ tokenId: "tok1", outcome: "executed" });
});

test("onMoveOutcome: a region arrest landing exactly on the requested goal still fires 'executed'", async () => {
  // `execute_move`: an arrest region stops the walk AT cell entry (stop_index == path.len()-1
  // on a final-step arrest), so `MoveOutcome.truncated = true` server-side even though `stop`
  // equals the requested goal exactly — the token DID reach the goal; only further movement
  // from there is barred. Since `truncated` never crosses the wire, this locks in that the
  // stop-vs-goal comparison intentionally reads this case as "executed", not "truncated" —
  // documented here so a future reader knows it's by design, not an oversight.
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(session.role).toBe("player"));

  const got: Array<{ tokenId: string; outcome: string }> = [];
  session.onMoveOutcome((m) => got.push(m));
  const resolved = session.moveRequest("s1", [{ tokenId: "tok1", path: [[0, 0], [50, 0], [100, 0]] }]);
  await vi.waitFor(() => expect(sent.some((m) => m.type === "move_request")).toBe(true));
  const reqId = sent.find((m) => m.type === "move_request")!.request_id as string;
  // stop exactly at the requested goal, as an arrest-on-final-cell outcome would report.
  push({ ...moveStreamFrame("s1", null, true), request_id: reqId, stop: [100, 0] });
  await resolved;
  await vi.waitFor(() => expect(got).toHaveLength(1));
  expect(got[0]).toEqual({ tokenId: "tok1", outcome: "executed" });
});

test("onMoveOutcome: a move_stream whose stop falls short of the requested goal fires 'truncated'", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(session.role).toBe("player"));

  const got: Array<{ tokenId: string; outcome: string }> = [];
  session.onMoveOutcome((m) => got.push(m));
  const resolved = session.moveRequest("s1", [{ tokenId: "tok1", path: [[0, 0], [100, 0]] }]);
  await vi.waitFor(() => expect(sent.some((m) => m.type === "move_request")).toBe(true));
  const reqId = sent.find((m) => m.type === "move_request")!.request_id as string;
  // The server stopped short of the requested goal (wall/mask/region gate) — no separate
  // `truncated` flag rides the wire, so the client infers it from the stop mismatch.
  push({ ...moveStreamFrame("s1", null, true), request_id: reqId, stop: [50, 0] });
  await resolved;
  await vi.waitFor(() => expect(got).toHaveLength(1));
  expect(got[0]).toEqual({ tokenId: "tok1", outcome: "truncated" });
});

test("onMoveOutcome: a move_error rejection fires 'rejected'", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(session.role).toBe("player"));

  const got: Array<{ tokenId: string; outcome: string }> = [];
  session.onMoveOutcome((m) => got.push(m));
  const resolved = session.moveRequest("s1", [{ tokenId: "tok1", path: [[0, 0], [100, 0]] }]);
  resolved.catch(() => {}); // rejection is expected; assert via onMoveOutcome, not the promise
  await vi.waitFor(() => expect(sent.some((m) => m.type === "move_request")).toBe(true));
  const reqId = sent.find((m) => m.type === "move_request")!.request_id as string;
  push({ type: "move_error", request_id: reqId, message: "token is moving", tokens: ["tok1"] });
  await vi.waitFor(() => expect(got).toHaveLength(1));
  expect(got[0]).toEqual({ tokenId: "tok1", outcome: "rejected" });
});

test("onMoveOutcome: a move_error carrying the paused reason fires 'rejected' flagged paused", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(session.role).toBe("player"));

  const got: Array<{ tokenId: string; outcome: string; paused?: boolean }> = [];
  session.onMoveOutcome((m) => got.push(m));
  const resolved = session.moveRequest("s1", [{ tokenId: "tok1", path: [[0, 0], [100, 0]] }]);
  resolved.catch(() => {});
  await vi.waitFor(() => expect(sent.some((m) => m.type === "move_request")).toBe(true));
  const reqId = sent.find((m) => m.type === "move_request")!.request_id as string;
  push({ type: "move_error", request_id: reqId, message: "the game is paused", tokens: ["tok1"], reason: "paused" });
  await vi.waitFor(() => expect(got).toHaveLength(1));
  expect(got[0]).toEqual({ tokenId: "tok1", outcome: "rejected", paused: true });
});

test("onMoveOutcome: a move requested with no live transport fires 'rejected' and rejects", async () => {
  const session = new WorldSession({ selfId: "u1", connect: () => { throw new Error("unused"); }, modules: [coreUiStub], logger: silentLogger });
  const got: Array<{ tokenId: string; outcome: string }> = [];
  session.onMoveOutcome((m) => got.push(m));
  await expect(session.moveRequest("s1", [{ tokenId: "tok1", path: [[0, 0], [100, 0]] }])).rejects.toThrow("not connected");
  expect(got).toEqual([{ tokenId: "tok1", outcome: "rejected" }]);
});

test("sendPing targets the viewed scene", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm" });
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));
  const active = (sceneCreates(sent)[0] as { ops: Array<{ doc?: { id?: string } }> }).ops.find((o) => o.doc)!.doc!.id as string;
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "sB") }]);
  session.dispatchIntent([{ op: "create", doc: buildWorldSettingsDoc("w1", { ...structuredClone(DEFAULT_WORLD_SETTINGS), activeScene: active }) }]);
  session.setGmViewedScene("sB");

  session.sendPing(10, 20);
  const ping = sent.find((m) => m.type === "scene_ping")!;
  expect(ping.scene).toBe("sB");
});

test("a viewed scene read excludes a stale gmViewedScene the instant the role is no longer gm", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm" }); // GM auto-creates one scene
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));
  const first = (sceneCreates(sent)[0] as { ops: Array<{ doc?: { id?: string } }> }).ops.find((o) => o.doc)!.doc!.id as string;
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "sB") }]);
  session.setGmViewedScene("sB");
  expect(session.viewedSceneId).toBe("sB"); // roaming as GM

  // The role field flips to player. A Welcome with another role replaces the session instead of
  // flipping the field, so the field is set directly.
  session.role = "player";
  // The stale roam value must be excluded the instant role flips — no activeScene is set,
  // so the player follows the first scene, not the GM's abandoned roam target.
  expect(session.viewedSceneId).toBe(first);
});

test("onScenePing cross-scene guard: a GM roaming scene B sees own pings for B, drops a ping for A", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm" });
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));
  const sceneA = (sceneCreates(sent)[0] as { ops: Array<{ doc?: { id?: string } }> }).ops.find((o) => o.doc)!.doc!.id as string;
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "sceneB") }]);
  session.dispatchIntent([{ op: "create", doc: buildWorldSettingsDoc("w1", { ...structuredClone(DEFAULT_WORLD_SETTINGS), activeScene: sceneA }) }]);
  session.setGmViewedScene("sceneB"); // roaming B while players stay on A

  const got: Array<{ scene: string }> = [];
  session.onPing((m) => got.push(m));

  push({ type: "scene_ping", scene: sceneA, x: 1, y: 2, user: "u9" }); // players' scene — dropped
  await new Promise((r) => setTimeout(r, 20));
  expect(got).toHaveLength(0);

  push({ type: "scene_ping", scene: "sceneB", x: 3, y: 4, user: "u1" }); // the GM's own viewed scene — accepted
  await vi.waitFor(() => expect(got).toHaveLength(1));
  expect(got[0].scene).toBe("sceneB");
});

test("onEmote cross-scene guard: a GM roaming scene B sees own emotes for B, drops an emote for A", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm" });
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));
  const sceneA = (sceneCreates(sent)[0] as { ops: Array<{ doc?: { id?: string } }> }).ops.find((o) => o.doc)!.doc!.id as string;
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "sceneB") }]);
  session.dispatchIntent([{ op: "create", doc: buildWorldSettingsDoc("w1", { ...structuredClone(DEFAULT_WORLD_SETTINGS), activeScene: sceneA }) }]);
  session.setGmViewedScene("sceneB"); // roaming B while players stay on A

  const got: Array<{ scene: string }> = [];
  session.onEmote((m) => got.push(m));

  push({ type: "emote", scene: sceneA, token: "tok1", user: "u9", emote: "😀" }); // players' scene — dropped
  await new Promise((r) => setTimeout(r, 20));
  expect(got).toHaveLength(0);

  push({ type: "emote", scene: "sceneB", token: "tok1", user: "u1", emote: "😀" }); // the GM's own viewed scene — accepted
  await vi.waitFor(() => expect(got).toHaveLength(1));
  expect(got[0].scene).toBe("sceneB");
});

test("onRuler cross-scene guard: a GM roaming scene B sees a ruler for B, drops one for A, and every field reaches the listener", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm" });
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));
  const sceneA = (sceneCreates(sent)[0] as { ops: Array<{ doc?: { id?: string } }> }).ops.find((o) => o.doc)!.doc!.id as string;
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "sceneB") }]);
  session.dispatchIntent([{ op: "create", doc: buildWorldSettingsDoc("w1", { ...structuredClone(DEFAULT_WORLD_SETTINGS), activeScene: sceneA }) }]);
  session.setGmViewedScene("sceneB"); // roaming B while players stay on A

  const got: unknown[] = [];
  session.onRuler((m) => got.push(m));

  push({ type: "ruler", from: "u9", scene: sceneA, points: [[1, 2]], active: true, origin: "o9" }); // players' scene — dropped
  await new Promise((r) => setTimeout(r, 20));
  expect(got).toHaveLength(0);

  push({ type: "ruler", from: "u9", scene: "sceneB", points: [[3, 4], [5, 6]], active: true, origin: "o9" }); // the GM's viewed scene — accepted
  await vi.waitFor(() => expect(got).toHaveLength(1));
  expect(got[0]).toEqual({ from: "u9", scene: "sceneB", points: [[3, 4], [5, 6]], active: true, origin: "o9" });

  // A stop for the scene being left is dropped like any other frame for it.
  push({ type: "ruler", from: "u9", scene: sceneA, points: [], active: false, origin: "o9" });
  await new Promise((r) => setTimeout(r, 20));
  expect(got).toHaveLength(1);
});

test("onRuler drops only the frame this connection sent: the same user's other connection renders it", async () => {
  // Two sessions of ONE user (selfId "u1"), each over its own WsClient and socket: the way a
  // GM measuring on one device is also connected on a second.
  const sentA: Array<Record<string, unknown>> = [];
  const sentB: Array<Record<string, unknown>> = [];
  const a = pushConnect(sentA);
  const b = pushConnect(sentB);
  const sessionA = new WorldSession({ selfId: "u1", connect: a.connect, modules: [coreUiStub], logger: silentLogger });
  const sessionB = new WorldSession({ selfId: "u1", connect: b.connect, modules: [coreUiStub], logger: silentLogger });
  await sessionA.enter("w1");
  await sessionB.enter("w1");
  a.push({ ...welcomeFrame, user_role: "gm" });
  b.push({ ...welcomeFrame, user_role: "gm" });
  await vi.waitFor(() => expect(sceneCreates(sentA).length).toBe(1));
  await vi.waitFor(() => expect(sceneCreates(sentB).length).toBe(1));
  const scene = "sceneShared";
  for (const session of [sessionA, sessionB]) {
    session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, scene) }]);
    session.setGmViewedScene(scene);
  }
  const gotA: unknown[] = [];
  const gotB: unknown[] = [];
  sessionA.onRuler((m) => gotA.push(m));
  sessionB.onRuler((m) => gotB.push(m));

  // Session A sends; the server relays the frame to every connection, carrying A's origin.
  sessionA.sendRulerUpdate(scene, [[0, 0], [70, 70]], true);
  const sent = sentA.find((m) => m.type === "ruler_update")!;
  const relayed = { type: "ruler", from: "u1", scene, points: sent.points, active: true, origin: sent.origin };
  a.push(relayed);
  b.push(relayed);

  await vi.waitFor(() => expect(gotB).toHaveLength(1));
  await new Promise((r) => setTimeout(r, 20));
  expect(gotA, "the originating connection draws its own preview, not a remote duplicate").toHaveLength(0);
  expect(gotB[0]).toMatchObject({ from: "u1", points: [[0, 0], [70, 70]], active: true });
});

test("sendRulerUpdate transmits the explicit scene, points and active flag; a stop reaches the scene it was started on", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm" });
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));

  session.sendRulerUpdate("scene-started-on", [[0, 0], [70, 70]], true);
  session.sendRulerUpdate("scene-started-on", [], false);
  const rulers = sent.filter((m) => m.type === "ruler_update");
  expect(rulers).toEqual([
    { type: "ruler_update", scene: "scene-started-on", points: [[0, 0], [70, 70]], active: true, origin: expect.any(String) },
    { type: "ruler_update", scene: "scene-started-on", points: [], active: false, origin: expect.any(String) },
  ]);
  expect(rulers[0].origin).toBe(rulers[1].origin);
  expect(rulers[0].origin).not.toBe("");
});

test("playVfx forwards to WsClient.playVfx; onVfx fires only for the viewed scene; a disconnected session no-ops", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const gmFrame = { ...welcomeFrame, user_role: "gm" };
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(gmFrame);
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));
  const sceneId = (sceneCreates(sent)[0] as { ops: Array<{ doc?: { id?: string } }> }).ops.find((o) => o.doc)!.doc!.id as string;

  session.playVfx({ scene: sceneId, asset: "a1", x: 3, y: 4 });
  const frame = sent.find((m) => m.type === "play_vfx");
  expect(frame).toBeTruthy();
  expect(frame!.scene).toBe(sceneId);
  expect(frame!.asset).toBe("a1");
  expect(frame!.x).toBe(3);
  expect(frame!.y).toBe(4);

  const got: Array<{ scene: string; id: string }> = [];
  session.onVfx((m) => got.push(m));
  const blank = { scale: null, rotation: null, duration_ms: null, sound: null, elevation: null };
  push({ type: "vfx", scene: sceneId, user: "u9", asset: "a1", x: 1, y: 2, id: "fx-1", ...blank });
  await vi.waitFor(() => expect(got).toHaveLength(1));
  expect(got[0].id).toBe("fx-1");
  push({ type: "vfx", scene: "some-other-scene", user: "u9", asset: "a1", x: 1, y: 2, id: "fx-2", ...blank });
  await new Promise((r) => setTimeout(r, 20));
  expect(got).toHaveLength(1); // a frame for another scene is dropped

  // Disconnected: no WsClient exists yet, so playVfx is a silent no-op (never a throw).
  const offline = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  expect(() => offline.playVfx({ scene: "s1", asset: "a1", x: 0, y: 0 })).not.toThrow();
});

test("onVfx cross-scene guard: a GM roaming scene B sees one-shots for B, drops one-shots for A", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push({ ...welcomeFrame, user_role: "gm" });
  await vi.waitFor(() => expect(sceneCreates(sent).length).toBe(1));
  const sceneA = (sceneCreates(sent)[0] as { ops: Array<{ doc?: { id?: string } }> }).ops.find((o) => o.doc)!.doc!.id as string;
  session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "sceneB") }]);
  session.dispatchIntent([{ op: "create", doc: buildWorldSettingsDoc("w1", { ...structuredClone(DEFAULT_WORLD_SETTINGS), activeScene: sceneA }) }]);
  session.setGmViewedScene("sceneB");

  const got: Array<{ scene: string }> = [];
  session.onVfx((m) => got.push(m));
  const blank = { scale: null, rotation: null, duration_ms: null, sound: null, elevation: null };

  push({ type: "vfx", scene: sceneA, user: "u9", asset: "a1", x: 1, y: 2, id: "fx-a", ...blank }); // players' scene — dropped
  await new Promise((r) => setTimeout(r, 20));
  expect(got).toHaveLength(0);

  push({ type: "vfx", scene: "sceneB", user: "u1", asset: "a1", x: 3, y: 4, id: "fx-b", ...blank }); // the GM's own viewed scene — accepted
  await vi.waitFor(() => expect(got).toHaveLength(1));
  expect(got[0].scene).toBe("sceneB");
});

test("Welcome warns (but still enters the world) when an enabled id is not installed", async () => {
  const core = await import("@shadowcat/core");
  vi.mocked(core.getEnabledModules).mockResolvedValueOnce([{ id: "missing-mod", validators_enabled: false }]);
  vi.mocked(core.listInstalledModules).mockResolvedValueOnce([]);
  const warnings: unknown[][] = [];
  const logger = { ...silentLogger, warn: (...args: unknown[]) => warnings.push(args) };
  const session = new WorldSession({
    selfId: "u1",
    connect: mockConnect(),
    modules: [coreUiStub],
    logger,
  });
  await session.enter("w1");
  await vi.waitFor(() => expect(session.role).toBe("player"));
  await vi.waitFor(() =>
    expect(warnings.some((a) => String(a[0]).includes("missing-mod"))).toBe(true),
  );
});

test("resolves an enabled folder id to its installed entry even when the manifest declares a different id", async () => {
  // Regression: the enabled-module set is keyed on the install FOLDER
  // id, never the manifest's author-declared id — the two may legitimately
  // differ. A lookup keyed on `manifest.id` would (wrongly) treat this
  // entry as "not installed" and skip it.
  const core = await import("@shadowcat/core");
  vi.mocked(core.getEnabledModules).mockResolvedValueOnce([{ id: "folder-name", validators_enabled: false }]);
  vi.mocked(core.listInstalledModules).mockResolvedValueOnce([
    {
      id: "folder-name",
      manifest: { id: "declared-manifest-id", version: "1.0.0", dependencies: {}, provides: [] },
      entry_url: "/modules/folder-name/index.js",
      has_validators: false,
      validator_load_error: null,
      engine_compat_ok: true,
    },
  ]);
  const warnings: unknown[][] = [];
  const logger = { ...silentLogger, warn: (...args: unknown[]) => warnings.push(args) };
  const session = new WorldSession({
    selfId: "u1",
    connect: mockConnect(),
    modules: [coreUiStub],
    logger,
  });
  await session.enter("w1");
  await vi.waitFor(() => expect(session.role).toBe("player"));
  await new Promise((r) => setTimeout(r, 20));

  // Must NOT have been skipped as "not installed" — it was found (by folder
  // id) and handed to the loader (which then fails on the fake entry URL,
  // a separate/expected warning distinct from the lookup-miss one below).
  expect(
    warnings.some((a) => String(a[0]).includes("folder-name") && String(a[0]).includes("is not installed")),
  ).toBe(false);
});

test("an external module's entry is imported through the route prefix", async () => {
  (globalThis as Record<string, unknown>).__SHADOWCAT_BASE__ = "/ttrpg";
  try {
    const core = await import("@shadowcat/core");
    vi.mocked(core.getEnabledModules).mockResolvedValueOnce([{ id: "folder-one", validators_enabled: false }]);
    vi.mocked(core.listInstalledModules).mockResolvedValueOnce([
      {
        id: "folder-one",
        manifest: { id: "mod-one", version: "1.0.0", dependencies: {}, provides: [] },
        entry_url: "/modules/folder-one/index.js",
        has_validators: false,
        validator_load_error: null,
        engine_compat_ok: true,
      },
    ]);
    const importModule = vi.fn().mockRejectedValue(new Error("not under test"));
    const session = new WorldSession({
      selfId: "u1",
      connect: mockConnect(),
      modules: [coreUiStub],
      logger: silentLogger,
      importModule,
    });
    await session.enter("w1");
    await vi.waitFor(() => expect(importModule).toHaveBeenCalled());
    expect(importModule).toHaveBeenCalledWith("/ttrpg/modules/folder-one/index.js");
  } finally {
    delete (globalThis as Record<string, unknown>).__SHADOWCAT_BASE__;
  }
});

test("Welcome degrades gracefully when external module discovery fails (network error)", async () => {
  const core = await import("@shadowcat/core");
  vi.mocked(core.getEnabledModules).mockRejectedValueOnce(new Error("network down"));
  const warnings: unknown[][] = [];
  const logger = { ...silentLogger, warn: (...args: unknown[]) => warnings.push(args) };
  const session = new WorldSession({
    selfId: "u1",
    connect: mockConnect(),
    modules: [coreUiStub],
    logger,
  });
  await session.enter("w1");
  // The session still enters the world normally despite the discovery failure.
  await vi.waitFor(() => expect(session.role).toBe("player"));
  await vi.waitFor(() =>
    expect(
      warnings.some((a) => String(a[0]).includes("external module discovery failed")),
    ).toBe(true),
  );
});

test("unsubscribing a scene sub during the Welcome await window is not re-established (no spurious re-subscribe)", async () => {
  let resolveMembers!: () => void;
  vi.mocked(listWorldMembers).mockImplementationOnce(
    () => new Promise((resolve) => { resolveMembers = () => resolve([]); }),
  );
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(session.role).toBe("player"));

  const frames: unknown[] = [];
  const sub = session.subscribeScene("identity", (f) => frames.push(f));
  await vi.waitFor(() => expect(sent.filter((m) => m.type === "scene_subscribe" && m.channel === "identity")).toHaveLength(1));

  // Reconnect Welcome: bootstrap already ran, so the only remaining await before the
  // scene-subs reconciliation loop is the member fetch, now held pending.
  push(welcomeFrame);
  await Promise.resolve();
  await Promise.resolve();
  // Torn down DURING the Welcome's await window — the reconciliation loop (running
  // against a pre-await snapshot) must not resurrect this entry.
  sub.unsubscribe();
  resolveMembers();
  await new Promise((r) => setTimeout(r, 20));

  // Only the original subscribe; no re-subscribe was sent for the torn-down sub.
  expect(sent.filter((m) => m.type === "scene_subscribe" && m.channel === "identity")).toHaveLength(1);
});

test("a scene sub added during the Welcome await window is established exactly once", async () => {
  let resolveMembers!: () => void;
  vi.mocked(listWorldMembers).mockImplementationOnce(
    () => new Promise((resolve) => { resolveMembers = () => resolve([]); }),
  );
  const sent: Array<Record<string, unknown>> = [];
  const { connect, push } = pushConnect(sent);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  push(welcomeFrame);
  await vi.waitFor(() => expect(session.role).toBe("player"));

  // Reconnect Welcome; the member fetch is held pending so the reconciliation loop
  // (over the pre-await snapshot) has not yet run.
  push(welcomeFrame);
  await Promise.resolve();
  await Promise.resolve();

  const frames: unknown[] = [];
  session.subscribeScene("identity", (f) => frames.push(f)); // added mid-flight
  resolveMembers();
  await new Promise((r) => setTimeout(r, 20));

  // subscribeScene's own establish call is the only scene_subscribe sent — the
  // reconciliation loop must not double-establish a sub added mid-flight.
  expect(sent.filter((m) => m.type === "scene_subscribe" && m.channel === "identity")).toHaveLength(1);
});

test("an enabled set with nothing to load never calls listInstalledModules a second time on reconnect", async () => {
  const core = await import("@shadowcat/core");
  // This suite has no `clearMocks` config, so the shared `getEnabledModules` mock's
  // call count otherwise carries over from every earlier test that also calls
  // `session.enter()`; clear it here so the assertion below reflects only this
  // session's calls, not order-dependent accumulation.
  vi.mocked(core.getEnabledModules).mockClear();
  const session = new WorldSession({
    selfId: "u1",
    connect: mockConnect(2), // Welcome delivered twice (reconnect)
    modules: [coreUiStub],
    logger: silentLogger,
  });
  await session.enter("w1");
  await vi.waitFor(() => expect(session.role).toBe("player"));
  await vi.waitFor(() => expect(vi.mocked(core.getEnabledModules)).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  // External-module loading is bootstrap-once, exactly like core-ui activation.
  expect(vi.mocked(core.getEnabledModules)).toHaveBeenCalledTimes(1);
});

// `reconcileInstalledModules` tests below need a REAL dynamic import() to succeed —
// `WorldSession`'s loader hardcodes `importFn: (url) => import(url)`, so a mock of `loadModules`
// itself would not exercise this task's actual diff/load/unload logic. A `data:` URL is the only
// entry-URL shape confirmed to work under this repo's jsdom+Vite test harness: a relative or
// `file:`-resolved specifier gets rewritten by Vite's dev-server module transform into an
// `http://localhost:.../...` URL that Node's native ESM loader then rejects (jsdom test
// environment; verified empirically — Node's dynamic import() only accepts `file:`/`data:`
// schemes, and Vite's browser-mode transform, triggered by the mere presence of a dynamic
// `import()` call in this test file, rewrites `import.meta.url`-relative specifiers to `http:`
// before they ever reach the loader). A `data:text/javascript,...` URL bypasses that rewrite
// entirely and, per the ES module spec, is cached by its exact string — two `import()` calls
// with the identical `data:` string return the SAME module instance, which is what makes
// `getRegisterCalls()` below a genuine "was this module actually re-registered" probe rather
// than an artifact of re-running the source.
const MARKER_CONTRACT = "ext-fixture:marker";

/** Builds a `data:` URL for a synthetic external module that contributes one marker into
 * `MARKER_CONTRACT` and tracks how many times its own `register` has run, via an exported
 * `getRegisterCalls()` this file calls (through its own `import()` of the same URL) to confirm
 * a module the reconcile diff should leave alone was genuinely never re-registered.
 * @param manifestId The synthetic module's manifest id.
 * @param markerId The contribution id it registers into `MARKER_CONTRACT`.
 * @returns A `data:text/javascript,...` URL importable via `import()`.
 * @example
 * ```
 * // private test helper; not part of the public API
 * const url = fixtureModuleUrl("ext-module-a", "ext-module-a-marker");
 * ```
 */
function fixtureModuleUrl(manifestId: string, markerId: string): string {
  const src = `
    let registerCalls = 0;
    export function getRegisterCalls() { return registerCalls; }
    export default {
      manifest: { id: ${JSON.stringify(manifestId)}, version: "1.0.0", dependencies: {} },
      register(ctx) {
        registerCalls++;
        ctx.contributions.contribute({
          id: ${JSON.stringify(markerId)},
          contract: ${JSON.stringify(MARKER_CONTRACT)},
          component: {},
        });
      },
    };
  `;
  return `data:text/javascript,${encodeURIComponent(src)}`;
}

const FIXTURE_A_URL = fixtureModuleUrl("ext-module-a", "ext-module-a-marker");
const FIXTURE_B_URL = fixtureModuleUrl("ext-module-b", "ext-module-b-marker");

/** Reads `getRegisterCalls()` off a fixture module by re-importing its (cached) `data:` URL.
 * @param url The fixture module's `data:` URL, as built by `fixtureModuleUrl`.
 * @returns The number of times that module's `register` has run so far.
 * @example
 * ```
 * // private test helper; not part of the public API
 * const calls = await registerCallsOf(FIXTURE_A_URL);
 * ```
 */
async function registerCallsOf(url: string): Promise<number> {
  const mod = (await import(/* @vite-ignore */ url)) as { getRegisterCalls: () => number };
  return mod.getRegisterCalls();
}

/** Builds a `WorldSession` and drives it through `enter("w1")` to a settled Welcome, with no
 * external modules enabled at bootstrap (so every `reconcileInstalledModules` call below is
 * the first thing that ever touches the external-module set).
 * @returns The entered session, ready for `reconcileInstalledModules` calls.
 * @example
 * ```
 * // private test helper; not part of the public API
 * const session = await enteredSession();
 * ```
 */
async function enteredSession(): Promise<WorldSession> {
  const session = new WorldSession({
    selfId: "u1",
    connect: mockConnect(),
    modules: [coreUiStub],
    logger: silentLogger,
  });
  await session.enter("w1");
  await vi.waitFor(() => expect(session.role).toBe("player"));
  return session;
}

test("reconcileInstalledModules loads a newly-enabled module and activates it", async () => {
  const core = await import("@shadowcat/core");
  const session = await enteredSession();

  vi.mocked(core.getEnabledModules).mockResolvedValueOnce([{ id: "ext-a-folder", validators_enabled: false }]);
  vi.mocked(core.listInstalledModules).mockResolvedValueOnce([
    {
      id: "ext-a-folder",
      manifest: { id: "ext-module-a", version: "1.0.0", dependencies: {} },
      entry_url: FIXTURE_A_URL,
      has_validators: false,
      validator_load_error: null,
      engine_compat_ok: true,
    },
  ]);

  await session.reconcileInstalledModules();

  expect(session.contributions.contributionsFor(MARKER_CONTRACT).map((c) => c.id)).toEqual([
    "ext-module-a-marker",
  ]);
});

test("reconcileInstalledModules unloads (cascade) a module no longer in the enabled set", async () => {
  const core = await import("@shadowcat/core");
  const session = await enteredSession();

  vi.mocked(core.getEnabledModules).mockResolvedValueOnce([{ id: "ext-a-folder", validators_enabled: false }]);
  vi.mocked(core.listInstalledModules).mockResolvedValueOnce([
    {
      id: "ext-a-folder",
      manifest: { id: "ext-module-a", version: "1.0.0", dependencies: {} },
      entry_url: FIXTURE_A_URL,
      has_validators: false,
      validator_load_error: null,
      engine_compat_ok: true,
    },
  ]);
  await session.reconcileInstalledModules();
  expect(session.contributions.contributionsFor(MARKER_CONTRACT)).toHaveLength(1);

  // No longer enabled: nothing installed either (mirrors an uninstall, but an unload only
  // needs the id to have dropped out of the enabled set).
  vi.mocked(core.getEnabledModules).mockResolvedValueOnce([]);
  vi.mocked(core.listInstalledModules).mockResolvedValueOnce([]);
  await session.reconcileInstalledModules();

  expect(session.contributions.contributionsFor(MARKER_CONTRACT)).toEqual([]);
});

test("reconcileInstalledModules is idempotent when nothing changed since the last reconcile", async () => {
  const core = await import("@shadowcat/core");
  const session = await enteredSession();
  const installed = [
    {
      id: "ext-a-folder",
      manifest: { id: "ext-module-a", version: "1.0.0", dependencies: {} },
      entry_url: FIXTURE_A_URL,
      has_validators: false,
      validator_load_error: null,
      engine_compat_ok: true,
    },
  ];

  vi.mocked(core.getEnabledModules).mockResolvedValueOnce([{ id: "ext-a-folder", validators_enabled: false }]);
  vi.mocked(core.listInstalledModules).mockResolvedValueOnce(installed);
  await session.reconcileInstalledModules();
  expect(session.contributions.contributionsFor(MARKER_CONTRACT)).toHaveLength(1);

  const before = await registerCallsOf(FIXTURE_A_URL);

  // Same enabled set, same installed catalog: nothing to diff.
  vi.mocked(core.getEnabledModules).mockResolvedValueOnce([{ id: "ext-a-folder", validators_enabled: false }]);
  vi.mocked(core.listInstalledModules).mockResolvedValueOnce(installed);
  await session.reconcileInstalledModules();

  const after = await registerCallsOf(FIXTURE_A_URL);
  expect(after).toBe(before); // no spurious re-register
  expect(session.contributions.contributionsFor(MARKER_CONTRACT)).toHaveLength(1); // no duplicate
});

test("a modules_changed frame reconciles the session against the freshly fetched enabled set", async () => {
  const core = await import("@shadowcat/core");
  const { connect, push } = pushConnect([]);
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
  await session.enter("w1");
  const atStart = vi.mocked(core.getEnabledModules).mock.calls.length;
  push(welcomeFrame);
  // The first module load has read the enabled set, so the stubs below go to the frame's pass.
  await vi.waitFor(() => expect(vi.mocked(core.getEnabledModules).mock.calls.length).toBe(atStart + 1));
  expect(session.contributions.contributionsFor(MARKER_CONTRACT)).toEqual([]);

  vi.mocked(core.getEnabledModules).mockResolvedValueOnce([{ id: "ext-a-folder", validators_enabled: false }]);
  vi.mocked(core.listInstalledModules).mockResolvedValueOnce([
    {
      id: "ext-a-folder",
      manifest: { id: "ext-module-a", version: "1.0.0", dependencies: {} },
      entry_url: FIXTURE_A_URL,
      has_validators: false,
      validator_load_error: null,
      engine_compat_ok: true,
    },
  ]);
  push({ type: "modules_changed" });

  await vi.waitFor(() =>
    expect(session.contributions.contributionsFor(MARKER_CONTRACT).map((c) => c.id)).toEqual([
      "ext-module-a-marker",
    ]),
  );
});

/** The installed-catalog row for one synthetic external module, in folder `<id>-folder`.
 * @param manifestId The module's manifest id.
 * @param url The fixture module's `data:` URL.
 * @returns The row `listInstalledModules` answers with.
 * @example
 * ```
 * // private test helper; not part of the public API
 * const row = installedRow("ext-module-a", FIXTURE_A_URL);
 * ```
 */
function installedRow(manifestId: string, url: string) {
  return {
    id: `${manifestId}-folder`,
    manifest: { id: manifestId, version: "1.0.0", dependencies: {} },
    entry_url: url,
    has_validators: false,
    validator_load_error: null,
    engine_compat_ok: true,
  };
}

/** Makes the next enabled-set read answer with exactly `ids`, out of the two fixture modules.
 * @param ids The manifest ids the world has switched on.
 * @returns Resolves once the two reads are stubbed.
 * @example
 * ```
 * // private test helper; not part of the public API
 * await enableNext(["ext-module-a"]);
 * ```
 */
async function enableNext(ids: string[]): Promise<void> {
  const core = await import("@shadowcat/core");
  vi.mocked(core.getEnabledModules).mockResolvedValueOnce(
    ids.map((id) => ({ id: `${id}-folder`, validators_enabled: false })),
  );
  vi.mocked(core.listInstalledModules).mockResolvedValueOnce([
    installedRow("ext-module-a", FIXTURE_A_URL),
    installedRow("ext-module-b", FIXTURE_B_URL),
  ]);
}

test("reconcileInstalledModules keeps a switched-off module off while another is switched on", async () => {
  const session = await enteredSession();
  const markers = () => session.contributions.contributionsFor(MARKER_CONTRACT).map((c) => c.id).sort();
  await enableNext(["ext-module-a"]);
  await session.reconcileInstalledModules();

  await enableNext(["ext-module-b"]);
  await session.reconcileInstalledModules();
  expect(markers()).toEqual(["ext-module-b-marker"]);

  // Switched on again, it is there once.
  const before = await registerCallsOf(FIXTURE_A_URL);
  await enableNext(["ext-module-a", "ext-module-b"]);
  await session.reconcileInstalledModules();
  expect(markers()).toEqual(["ext-module-a-marker", "ext-module-b-marker"]);
  expect(await registerCallsOf(FIXTURE_A_URL)).toBe(before + 1);
});

test("a change that arrives while another is being carried out is applied after it, with no failure notice", async () => {
  // Only a GM is shown a module failure notice.
  const { connect, push } = pushConnect([]);
  const onModuleStatus = vi.fn();
  const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger, onModuleStatus });
  await session.enter("w1");
  const core = await import("@shadowcat/core");
  const atStart = vi.mocked(core.getEnabledModules).mock.calls.length;
  push({ ...welcomeFrame, user_role: "gm" });
  // The first module load has read the enabled set, so the stubs below go to the two calls.
  await vi.waitFor(() => expect(vi.mocked(core.getEnabledModules).mock.calls.length).toBe(atStart + 1));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const before = await registerCallsOf(FIXTURE_A_URL);
  await enableNext(["ext-module-a"]);
  await enableNext(["ext-module-a", "ext-module-b"]);

  // The saving GM's post-save call and the modules_changed broadcast's call start together.
  await Promise.all([session.reconcileInstalledModules(), session.reconcileInstalledModules()]);

  expect(await registerCallsOf(FIXTURE_A_URL)).toBe(before + 1);
  expect(session.contributions.contributionsFor(MARKER_CONTRACT)).toHaveLength(2);
  expect(onModuleStatus).not.toHaveBeenCalled();
});

test("a modules_changed frame during the first module load gives no failure notice", async () => {
  const core = await import("@shadowcat/core");
  const { connect, push } = pushConnect([]);
  const onModuleStatus = vi.fn();
  const session = new WorldSession({
    selfId: "u1",
    connect,
    modules: [coreUiStub],
    logger: silentLogger,
    onModuleStatus,
  });
  await session.enter("w1");
  await enableNext(["ext-module-a"]);
  await enableNext(["ext-module-a"]);
  const reads = vi.mocked(core.getEnabledModules).mock.calls.length;

  push({ ...welcomeFrame, user_role: "gm" });
  push({ type: "modules_changed" });

  await vi.waitFor(() => expect(vi.mocked(core.getEnabledModules).mock.calls.length).toBe(reads + 2));
  await vi.waitFor(() => expect(session.contributions.contributionsFor(MARKER_CONTRACT)).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(onModuleStatus).not.toHaveBeenCalled();
});

test("reconcileInstalledModules leaves a module present in BOTH the old and new enabled set untouched", async () => {
  const core = await import("@shadowcat/core");
  const session = await enteredSession();

  vi.mocked(core.getEnabledModules).mockResolvedValueOnce([{ id: "ext-a-folder", validators_enabled: false }, { id: "ext-b-folder", validators_enabled: false }]);
  vi.mocked(core.listInstalledModules).mockResolvedValueOnce([
    {
      id: "ext-a-folder",
      manifest: { id: "ext-module-a", version: "1.0.0", dependencies: {} },
      entry_url: FIXTURE_A_URL,
      has_validators: false,
      validator_load_error: null,
      engine_compat_ok: true,
    },
    {
      id: "ext-b-folder",
      manifest: { id: "ext-module-b", version: "1.0.0", dependencies: {} },
      entry_url: FIXTURE_B_URL,
      has_validators: false,
      validator_load_error: null,
      engine_compat_ok: true,
    },
  ]);
  await session.reconcileInstalledModules();
  expect(session.contributions.contributionsFor(MARKER_CONTRACT)).toHaveLength(2);

  const bBefore = await registerCallsOf(FIXTURE_B_URL);

  // A drops out of the enabled set; B stays enabled.
  vi.mocked(core.getEnabledModules).mockResolvedValueOnce([{ id: "ext-b-folder", validators_enabled: false }]);
  vi.mocked(core.listInstalledModules).mockResolvedValueOnce([
    {
      id: "ext-b-folder",
      manifest: { id: "ext-module-b", version: "1.0.0", dependencies: {} },
      entry_url: FIXTURE_B_URL,
      has_validators: false,
      validator_load_error: null,
      engine_compat_ok: true,
    },
  ]);
  await session.reconcileInstalledModules();

  const bAfter = await registerCallsOf(FIXTURE_B_URL);
  expect(bAfter).toBe(bBefore); // B was never unloaded+reloaded, only A was diffed out
  expect(session.contributions.contributionsFor(MARKER_CONTRACT).map((c) => c.id)).toEqual([
    "ext-module-b-marker",
  ]);
});

test("reconcileInstalledModules called before any world was ever entered is a safe no-op", async () => {
  const session = new WorldSession({
    selfId: "u1",
    connect: mockConnect(),
    modules: [coreUiStub],
    logger: silentLogger,
  });
  await expect(session.reconcileInstalledModules()).resolves.toBeUndefined();
  expect(session.contributions.contributionsFor(MARKER_CONTRACT)).toEqual([]);
});

test("enter() fetches the snapshot before opening the WS connection, and the returned documents are queryable before any WS frame is received", async () => {
  const snapshotDoc = buildActorDoc(
    "w1",
    "G",
    {
      displayName: "G",
      visual: { kind: "image", asset: "a" },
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
    },
    "snap-actor",
  );
  vi.mocked(getWorldSnapshot).mockResolvedValueOnce({ documents: [snapshotDoc], seq: 7 });

  // A connect that never delivers any frame at all until the test explicitly triggers one —
  // proves the snapshot's documents are already queryable purely from the pre-connect fetch,
  // with no WS frame involved yet.
  let connectCalled = false;
  const connect: Connect = () => {
    connectCalled = true;
    return Promise.resolve({ send: () => {}, close: () => {} });
  };
  const session = new WorldSession({ selfId: "u1", connect, modules: [], logger: silentLogger });

  await session.enter("w1");

  expect(connectCalled).toBe(true); // the WS connection was still attempted afterward
  expect(session.store.get("snap-actor")).toBeDefined();
  expect(session.documents.get("snap-actor")).toBeDefined();
});

test("a snapshot-fetch failure does not throw out of enter() and does not prevent the WS connection from being attempted", async () => {
  vi.mocked(getWorldSnapshot).mockRejectedValueOnce(new Error("snapshot endpoint down"));

  let connectCalled = false;
  const connect: Connect = () => {
    connectCalled = true;
    return Promise.resolve({ send: () => {}, close: () => {} });
  };
  const session = new WorldSession({ selfId: "u1", connect, modules: [], logger: silentLogger });

  await expect(session.enter("w1")).resolves.toBeUndefined();
  expect(connectCalled).toBe(true);
});

describe("WorldSession.leave during enter", () => {
  const leftSnapshotDoc = buildActorDoc(
    "w1",
    "L",
    {
      displayName: "L",
      visual: { kind: "image", asset: "a" },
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
    },
    "left-actor",
  );

  test("leave() while the snapshot is pending: no socket, no seeding, state stays closed", async () => {
    let resolveSnapshot!: (v: { documents: WireDocument[]; seq: number }) => void;
    vi.mocked(getWorldSnapshot).mockReturnValueOnce(
      new Promise((r) => {
        resolveSnapshot = r;
      }),
    );
    const connect = vi.fn<Connect>(() => Promise.resolve({ send: () => {}, close: () => {} }));
    const session = new WorldSession({ selfId: "u1", connect, modules: [], logger: silentLogger });

    const entering = session.enter("w1");
    session.leave();
    resolveSnapshot({ documents: [leftSnapshotDoc], seq: 3 });
    await entering;

    expect(connect).not.toHaveBeenCalled();
    expect(session.store.get("left-actor")).toBeUndefined();
    expect(session.documents.get("left-actor")).toBeUndefined();
    expect(session.state).toBe("closed");
  });

  test("leave() during the socket start: state stays closed and the client is stopped once", async () => {
    const stopSpy = vi.spyOn(WsClient.prototype, "stop");
    try {
      let releaseConnect!: () => void;
      const connect: Connect = () =>
        new Promise((resolve) => {
          releaseConnect = () => resolve({ send: () => {}, close: () => {} });
        });
      const session = new WorldSession({ selfId: "u1", connect, modules: [], logger: silentLogger });

      const entering = session.enter("w1");
      await vi.waitFor(() => expect(releaseConnect).toBeTypeOf("function"));
      session.leave();
      releaseConnect();
      await entering;

      expect(session.state).toBe("closed");
      expect(stopSpy).toHaveBeenCalledTimes(1);
    } finally {
      stopSpy.mockRestore();
    }
  });

  test("a join refusal frame before the Welcome reaches opts.onJoinRefused", async () => {
    const { connect, push } = pushConnect([]);
    const onJoinRefused = vi.fn();
    const session = new WorldSession({ selfId: "u1", connect, modules: [], logger: silentLogger, onJoinRefused });

    await session.enter("w1");
    push({ type: "error", code: "forbidden", message: "not a member of this world" });

    expect(onJoinRefused).toHaveBeenCalledExactlyOnceWith("forbidden");
    session.leave();
  });

  test("enter() after leave() returns without constructing a socket", async () => {
    const connect = vi.fn<Connect>(() => Promise.resolve({ send: () => {}, close: () => {} }));
    const session = new WorldSession({ selfId: "u1", connect, modules: [], logger: silentLogger });

    session.leave();
    await session.enter("w1");

    expect(connect).not.toHaveBeenCalled();
    expect(session.state).toBe("closed");
  });
});

// An external module's declared stylesheet (`ModuleManifest.style`) follows
// the module's activation lifecycle: injected as a <link> once the module has
// activated, removed when it unloads or the session leaves the world.
const styledModuleManifest = {
  id: "mod-one",
  version: "1.0.0",
  dependencies: {},
  style: "style.css",
};

async function enterWithStyledModule(): Promise<WorldSession> {
  const core = await import("@shadowcat/core");
  vi.mocked(core.getEnabledModules).mockResolvedValue([{ id: "folder-one", validators_enabled: false }]);
  vi.mocked(core.listInstalledModules).mockResolvedValue([
    {
      id: "folder-one",
      manifest: styledModuleManifest,
      entry_url: "/modules/folder-one/index.js",
      has_validators: false,
      validator_load_error: null,
      engine_compat_ok: true,
    },
  ]);
  const externalModule: Module = {
    manifest: { ...styledModuleManifest },
    register: vi.fn(),
  };
  const session = new WorldSession({
    selfId: "u1",
    connect: mockConnect(),
    modules: [coreUiStub],
    logger: silentLogger,
    importModule: vi.fn().mockResolvedValue(externalModule),
  });
  await session.enter("w1");
  await vi.waitFor(() =>
    expect(document.querySelector('link[data-shadowcat-module-style="mod-one"]')).toBeTruthy(),
  );
  return session;
}

test("a loaded external module's declared stylesheet is injected, resolved inside its served folder", async () => {
  const session = await enterWithStyledModule();
  const link = document.querySelector<HTMLLinkElement>(
    'link[data-shadowcat-module-style="mod-one"]',
  )!;
  expect(link.rel).toBe("stylesheet");
  expect(link.getAttribute("href")).toBe("/modules/folder-one/style.css");
  session.leave();
});

test("leaving the world removes every injected module stylesheet", async () => {
  const session = await enterWithStyledModule();
  session.leave();
  expect(document.querySelector('link[data-shadowcat-module-style="mod-one"]')).toBeNull();
});

test("a reconcile unload removes the module's stylesheet", async () => {
  const session = await enterWithStyledModule();
  const core = await import("@shadowcat/core");
  vi.mocked(core.getEnabledModules).mockResolvedValue([]);
  vi.mocked(core.listInstalledModules).mockResolvedValue([
    {
      id: "folder-one",
      manifest: styledModuleManifest,
      entry_url: "/modules/folder-one/index.js",
      has_validators: false,
      validator_load_error: null,
      engine_compat_ok: true,
    },
  ]);
  await session.reconcileInstalledModules();
  expect(document.querySelector('link[data-shadowcat-module-style="mod-one"]')).toBeNull();
  session.leave();
});

test("a module whose activation fails gets no stylesheet link", async () => {
  const core = await import("@shadowcat/core");
  vi.mocked(core.getEnabledModules).mockResolvedValue([{ id: "folder-one", validators_enabled: false }]);
  vi.mocked(core.listInstalledModules).mockResolvedValue([
    {
      id: "folder-one",
      manifest: styledModuleManifest,
      entry_url: "/modules/folder-one/index.js",
      has_validators: false,
      validator_load_error: null,
      engine_compat_ok: true,
    },
  ]);
  // The import succeeds (so the load result lists the module) but activation
  // throws; `ModuleRegistry.activate` logs and skips rather than rejecting.
  const brokenModule: Module = {
    manifest: { ...styledModuleManifest },
    register: vi.fn().mockRejectedValue(new Error("boom")),
  };
  const session = new WorldSession({
    selfId: "u1",
    connect: mockConnect(),
    modules: [coreUiStub],
    logger: silentLogger,
    importModule: vi.fn().mockResolvedValue(brokenModule),
  });
  await session.enter("w1");
  // Give the fire-and-forget load pipeline its microtasks, then assert no
  // link landed.
  await vi.waitFor(() => expect(core.getEnabledModules).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 0));
  expect(document.querySelector('link[data-shadowcat-module-style="mod-one"]')).toBeNull();
  session.leave();
});

/** Mocks one installed, enabled external module (folder `folder-one`, manifest `mod-one`) and
 * enters a session whose import resolves to `importModule`'s outcome.
 * @param importModule The session's `importModule` stub.
 * @param onModuleStatus Optional status callback spy.
 * @returns The entered session, after the external-module pipeline settled.
 * @example
 * ```
 * // private test helper; not part of the public API
 * const session = await enterWithModuleImport(vi.fn().mockRejectedValue(new Error("x")));
 * ```
 */
async function enterWithModuleImport(
  importModule: (url: string) => Promise<unknown>,
  onModuleStatus?: (id: string, status: string, detail: string | null) => void,
  role: "gm" | "player" = "gm",
): Promise<WorldSession> {
  const core = await import("@shadowcat/core");
  vi.mocked(core.getEnabledModules).mockResolvedValue([{ id: "folder-one", validators_enabled: false }]);
  vi.mocked(core.listInstalledModules).mockResolvedValue([
    {
      id: "folder-one",
      manifest: styledModuleManifest,
      entry_url: "/modules/folder-one/index.js",
      has_validators: false,
      validator_load_error: null,
      engine_compat_ok: true,
    },
  ]);
  const session = new WorldSession({
    selfId: "u1",
    connect: mockConnect(1, role),
    modules: [coreUiStub],
    logger: silentLogger,
    importModule,
    ...(onModuleStatus ? { onModuleStatus } : {}),
  });
  await session.enter("w1");
  await vi.waitFor(() => expect(core.getEnabledModules).toHaveBeenCalled());
  await vi.waitFor(() => expect(importModule).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 0));
  return session;
}

test("a module whose register() throws reaches onModuleStatus and the persistent moduleStatus map", async () => {
  const onModuleStatus = vi.fn();
  const session = await enterWithModuleImport(
    vi.fn().mockResolvedValue({
      manifest: { ...styledModuleManifest },
      register: vi.fn().mockRejectedValue(new Error("boom")),
    }),
    onModuleStatus,
  );
  expect(onModuleStatus).toHaveBeenCalledWith("folder-one", "failed", "boom");
  expect(session.moduleStatus.get("folder-one")).toEqual({
    id: "folder-one",
    status: "failed",
    error: "boom",
  });
  session.leave();
});

test("a module whose import fails reaches onModuleStatus as load-failed under its folder id", async () => {
  const onModuleStatus = vi.fn();
  const session = await enterWithModuleImport(
    vi.fn().mockRejectedValue(new Error("import blew up")),
    onModuleStatus,
  );
  expect(onModuleStatus).toHaveBeenCalledWith(
    "folder-one",
    "load-failed",
    expect.stringContaining("import blew up"),
  );
  expect(session.moduleStatus.get("folder-one")?.status).toBe("load-failed");
  session.leave();
});

test("a player's session records a module failure but never calls onModuleStatus", async () => {
  const onModuleStatus = vi.fn();
  const session = await enterWithModuleImport(
    vi.fn().mockRejectedValue(new Error("import blew up")),
    onModuleStatus,
    "player",
  );
  expect(session.moduleStatus.get("folder-one")?.status).toBe("load-failed");
  expect(onModuleStatus).not.toHaveBeenCalled();
  session.leave();
});

test("a later activation pass does not announce an unchanged module problem again", async () => {
  const core = await import("@shadowcat/core");
  const onModuleStatus = vi.fn();
  const failing = (manifestId: string) => ({
    manifest: { ...styledModuleManifest, id: manifestId },
    register: vi.fn().mockRejectedValue(new Error("boom")),
  });
  const session = await enterWithModuleImport(
    vi.fn().mockImplementation((url: string) =>
      Promise.resolve(failing(url.includes("folder-two") ? "mod-two" : "mod-one")),
    ),
    onModuleStatus,
  );
  expect(onModuleStatus).toHaveBeenCalledTimes(1);
  // Enabling a second module runs another activation pass, which retries and re-reports the
  // still-failing first module.
  vi.mocked(core.getEnabledModules).mockResolvedValue([
    { id: "folder-one", validators_enabled: false },
    { id: "folder-two", validators_enabled: false },
  ]);
  vi.mocked(core.listInstalledModules).mockResolvedValue(
    ["folder-one", "folder-two"].map((id) => ({
      id,
      manifest: { ...styledModuleManifest, id: id === "folder-one" ? "mod-one" : "mod-two" },
      entry_url: `/modules/${id}/index.js`,
      has_validators: false,
      validator_load_error: null,
      engine_compat_ok: true,
    })),
  );
  await session.reconcileInstalledModules();
  expect(onModuleStatus.mock.calls.map((c) => c[0])).toEqual(["folder-one", "folder-two"]);
  session.leave();
});

test("moduleStatus is populated even when no onModuleStatus callback is set", async () => {
  const session = await enterWithModuleImport(vi.fn().mockRejectedValue(new Error("nope")));
  expect(session.moduleStatus.get("folder-one")?.status).toBe("load-failed");
  session.leave();
});

test("a module that activates cleanly leaves no moduleStatus entry and never calls onModuleStatus", async () => {
  const onModuleStatus = vi.fn();
  const session = await enterWithModuleImport(
    vi.fn().mockResolvedValue({ manifest: { ...styledModuleManifest }, register: vi.fn() }),
    onModuleStatus,
  );
  expect(session.moduleStatus.size).toBe(0);
  expect(onModuleStatus).not.toHaveBeenCalled();
  session.leave();
});

describe("WorldSession.audio", () => {
  beforeEach(() => {
    localStorage.clear();
    resetSessionState();
    delete getSessionState().global.audioChannels;
  });

  function audioSession(): WorldSession {
    return new WorldSession({
      selfId: "u1",
      connect: mockConnect(),
      modules: [coreUiStub],
      logger: silentLogger,
    });
  }

  test("the audio getter's setChannel stores the channel in the account, not the device mirror", async () => {
    const session = audioSession();
    session.audio.setChannel("sfx", { gain: 0.5, muted: true });
    expect(getAudioChannels()?.sfx).toEqual({ gain: 0.5, muted: true });
    expect(getAudioChannels()?.master).toEqual({ gain: 0.5, muted: false });
    const mirror = JSON.parse(localStorage.getItem("shadowcat.audio") ?? "{}") as { channels?: unknown };
    expect(mirror.channels).toBeUndefined();
    session.leave();
  });

  test("a user who never set a volume starts every channel at 50%", () => {
    const session = audioSession();
    for (const id of ["master", "music", "ambience", "sfx", "ui"] as const) {
      expect(session.audio.channels[id]).toEqual({ gain: 0.5, muted: false });
    }
    expect(getAudioChannels()).toBeUndefined();
    session.leave();
  });

  test("the account's channel volumes seed the engine on any device", () => {
    setAudioChannels({ music: { gain: 0.9, muted: true } });
    const session = audioSession();
    expect(session.audio.channels.music).toEqual({ gain: 0.9, muted: true });
    expect(session.audio.channels.sfx).toEqual({ gain: 0.5, muted: false });
    session.leave();
  });

  test("a volume saved on the device is taken over into the account once and no longer mirrored", () => {
    localStorage.setItem(
      "shadowcat.audio",
      JSON.stringify({ channels: { sfx: { gain: 0.1, muted: true } }, duckDepth: 0.2 }),
    );
    const session = audioSession();
    expect(session.audio.channels.sfx).toEqual({ gain: 0.1, muted: true });
    expect(getAudioChannels()?.sfx).toEqual({ gain: 0.1, muted: true });
    const mirror = JSON.parse(localStorage.getItem("shadowcat.audio")!) as { channels?: unknown; duckDepth: number };
    expect(mirror.channels).toBeUndefined();
    expect(mirror.duckDepth).toBe(0.2);
    session.leave();
  });

  test("a device volume does not replace the account's", () => {
    setAudioChannels({ sfx: { gain: 0.7, muted: false } });
    localStorage.setItem(
      "shadowcat.audio",
      JSON.stringify({ channels: { sfx: { gain: 0.1, muted: true } }, duckDepth: 0.2 }),
    );
    const session = audioSession();
    expect(session.audio.channels.sfx).toEqual({ gain: 0.7, muted: false });
    session.leave();
  });

  test("duck.setDepth persists duckDepth to the mirror", async () => {
    const session = audioSession();
    session.audio.duck.setDepth(0.3);
    const mirror = JSON.parse(localStorage.getItem("shadowcat.audio")!) as { duckDepth: number };
    expect(mirror.duckDepth).toBe(0.3);
    session.leave();
  });

  test("construction from a pre-seeded mirror reports the persisted duck depth", () => {
    localStorage.setItem("shadowcat.audio", JSON.stringify({ duckDepth: 0.2 }));
    const session = audioSession();
    expect(session.audio.duck.depth).toBe(0.2);
    session.leave();
  });

  test("a sound's own volume, its mute and the recent size persist to the mirror and seed the next session", () => {
    const session = audioSession();
    session.audio.setSound("MOCK_ASSET_A", { gain: 0.3, muted: true });
    session.audio.setRecentSize(7);
    const mirror = JSON.parse(localStorage.getItem("shadowcat.audio")!) as {
      sounds: Record<string, { gain?: number; muted?: boolean }>;
      recentSize: number;
    };
    expect(mirror.sounds).toEqual({ MOCK_ASSET_A: { gain: 0.3, muted: true } });
    expect(mirror.recentSize).toBe(7);
    session.leave();
    const next = audioSession();
    expect(next.audio.sounds.MOCK_ASSET_A).toEqual({ gain: 0.3, muted: true });
    expect(next.audio.recentSize).toBe(7);
    next.leave();
  });

  test("audio.serverNow and audio.transport forward to the session's WsClient", async () => {
    const { WsClient } = await import("@shadowcat/core");
    const serverNow = vi.spyOn(WsClient.prototype, "serverNow").mockReturnValue(1234);
    const audioTransport = vi.spyOn(WsClient.prototype, "audioTransport").mockImplementation(() => {});
    const session = audioSession();
    await session.enter("w1");
    expect(session.audio.serverNow()).toBe(1234);
    expect(serverNow).toHaveBeenCalled();
    session.audio.transport({ type: "stop_all" });
    expect(audioTransport).toHaveBeenCalledWith({ type: "stop_all" });
    session.leave();
  });

  test("the AudioEngine's spatial opt reads the shared performanceController's spatialAudio setting", async () => {
    const audioModule = await import("@shadowcat/audio");
    const { performanceController } = await import("@shadowcat/ui-kit");
    const ctorSpy = vi.spyOn(audioModule, "AudioEngine");
    try {
      // Constructed once, in `WorldSession`'s own constructor — no `enter()`/`leave()` needed
      // (and `leave()` is deliberately not called: spying on the constructor breaks its `new`
      // semantics for the produced instance, which is irrelevant here — only the captured
      // construction options are under test).
      audioSession();
      expect(ctorSpy).toHaveBeenCalledTimes(1);
      const opts = ctorSpy.mock.calls[0][0];
      const base = performanceController.current;
      performanceController.set({ ...base, spatialAudio: false });
      expect(opts.spatial?.()).toBe(false);
      performanceController.set({ ...base, spatialAudio: true });
      expect(opts.spatial?.()).toBe(true);
    } finally {
      // The spy replaces the module's `AudioEngine` export itself (not a prototype method),
      // so every later test in this file constructing a `WorldSession` needs the real class
      // restored — unlike the sibling `AudioEngine.prototype.*` spies below, which restore
      // via the shared `afterEach`.
      ctorSpy.mockRestore();
    }
  });

  test("audio.needsGesture is reactive: a change the engine announces re-runs a reader of the getter", async () => {
    const { AudioEngine } = await import("@shadowcat/audio");
    let needsGesture = false;
    vi.spyOn(AudioEngine.prototype, "needsGesture", "get").mockImplementation(() => needsGesture);
    const subscribe = vi.spyOn(AudioEngine.prototype, "subscribe");
    const session = audioSession();
    const { before, after } = reactiveRead(
      () => session.audio.needsGesture,
      () => {
        needsGesture = true;
        // The subscription `createSubscriber` opened on the first read names the engine as `this`.
        (subscribe.mock.contexts[0] as InstanceType<typeof AudioEngine>).notifyAudioChanged();
      },
    );
    expect(before).toBe(false);
    expect(after).toBe(true);
    session.leave();
  });

  test("the AudioEngine's editsDefault opt is true for a sound whose default volume this user may edit", async () => {
    const audioModule = await import("@shadowcat/audio");
    const { buildPlaylistDoc } = await import("@shadowcat/core");
    const ctorSpy = vi.spyOn(audioModule, "AudioEngine");
    try {
      const session = audioSession();
      const tracks = [{ asset: "MOCK_ASSET_A", name: null, gain: 1, loop: false, synced: false }];
      const doc = buildPlaylistDoc("w1", "Mock", { tracks, mode: "sequential", channel: "music" }, { id: "pl1" });
      vi.spyOn(session.documents, "get").mockImplementation((id) => (id === "pl1" ? doc : undefined));
      const editsDefault = ctorSpy.mock.calls[0][0].editsDefault!;
      const source = { asset: "MOCK_ASSET_A", playlist: "pl1", trackIndex: 0 };
      session.role = "player";
      expect(editsDefault(source)).toBe(false);
      session.role = "gm";
      expect(editsDefault(source)).toBe(true);
      expect(editsDefault({ ...source, playlist: null })).toBe(false);
    } finally {
      ctorSpy.mockRestore();
    }
  });

  test("the AudioEngine's timer opt is the window's timers", async () => {
    const audioModule = await import("@shadowcat/audio");
    const ctorSpy = vi.spyOn(audioModule, "AudioEngine");
    try {
      audioSession();
      const { timer } = ctorSpy.mock.calls[0][0];
      const setTimeoutSpy = vi.spyOn(window, "setTimeout");
      const clearTimeoutSpy = vi.spyOn(window, "clearTimeout");
      const setIntervalSpy = vi.spyOn(window, "setInterval");
      const clearIntervalSpy = vi.spyOn(window, "clearInterval");
      const callback = vi.fn();
      const timeout = timer.setTimeout(callback, 500);
      expect(setTimeoutSpy).toHaveBeenCalledWith(callback, 500);
      timer.clearTimeout(timeout);
      expect(clearTimeoutSpy).toHaveBeenCalledWith(timeout);
      const interval = timer.setInterval(callback, 1000);
      expect(setIntervalSpy).toHaveBeenCalledWith(callback, 1000);
      timer.clearInterval(interval);
      expect(clearIntervalSpy).toHaveBeenCalledWith(interval);
      expect(callback).not.toHaveBeenCalled();
    } finally {
      ctorSpy.mockRestore();
    }
  });

  test("the AudioEngine's visibility opt reads document visibility and observes visibilitychange", async () => {
    const audioModule = await import("@shadowcat/audio");
    const ctorSpy = vi.spyOn(audioModule, "AudioEngine");
    try {
      audioSession();
      const { visibility } = ctorSpy.mock.calls[0][0];
      const state = vi.spyOn(document, "visibilityState", "get");
      state.mockReturnValue("visible");
      expect(visibility.isVisible()).toBe(true);
      state.mockReturnValue("hidden");
      expect(visibility.isVisible()).toBe(false);
      const observer = vi.fn();
      const unsubscribe = visibility.subscribe(observer);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(observer).toHaveBeenCalledTimes(1);
      unsubscribe();
      document.dispatchEvent(new Event("visibilitychange"));
      expect(observer).toHaveBeenCalledTimes(1);
    } finally {
      ctorSpy.mockRestore();
    }
  });

  test("an audio-state document-store update drives AudioEngine.applyState", async () => {
    const { AudioEngine } = await import("@shadowcat/audio");
    const applyState = vi.spyOn(AudioEngine.prototype, "applyState").mockImplementation(() => {});
    const session = audioSession();
    await session.enter("w1");
    const doc = {
      ...buildWorldSettingsDoc("w1", {}),
      doc_type: "audio-state",
      name: null,
      engine: { playing: [], shuffleSeed: 0 },
    };
    applyState.mockClear();
    session.documents.seedDocuments([doc as never]);
    expect(applyState).toHaveBeenCalledWith({ playing: [], shuffleSeed: 0 });
    session.leave();
  });

  /** A minimal `audio-state` document naming one playing entry, for the next-track preload
   * tests below. */
  function audioStateDoc(entry: { playlist: string | null; trackIndex: number }) {
    return {
      ...buildWorldSettingsDoc("w1", {}),
      doc_type: "audio-state",
      name: null,
      engine: {
        playing: [{
          id: "p1",
          playlist: entry.playlist,
          trackIndex: entry.trackIndex,
          asset: "a1",
          channel: "music",
          gain: 1,
          loop: false,
          startedAt: 0,
          pausedAt: null,
          sessionPaused: false,
        }],
        shuffleSeed: 0,
      },
    };
  }

  test("a playing entry with no matching playlist doc issues no preload", async () => {
    const { AudioEngine } = await import("@shadowcat/audio");
    // `vi.spyOn` on an already-spied method returns the SAME mock (this file sets no
    // `restoreMocks`/`clearMocks`), so a prior test's recorded calls survive here unless
    // cleared — the same reason the pre-existing `applyState` test above calls `mockClear()`.
    const preload = vi.spyOn(AudioEngine.prototype, "preload").mockImplementation(() => {});
    preload.mockClear();
    const session = audioSession();
    await session.enter("w1");
    session.documents.seedDocuments([audioStateDoc({ playlist: "missing-playlist", trackIndex: 0 }) as never]);
    expect(preload).not.toHaveBeenCalled();
    session.leave();
  });

  test("the playing entry's trackIndex reaches resolveNextTrackAsset and its result reaches AudioEngine.preload", async () => {
    const { AudioEngine } = await import("@shadowcat/audio");
    const preload = vi.spyOn(AudioEngine.prototype, "preload").mockImplementation(() => {});
    preload.mockClear();
    const session = audioSession();
    await session.enter("w1");
    const playlist = buildPlaylistDoc(
      "w1",
      "Playlist",
      {
        tracks: [
          { asset: "a1", name: null, gain: 1, loop: false, synced: false },
          { asset: "a2", name: null, gain: 1, loop: false, synced: false },
        ],
        mode: "sequential",
        channel: "music",
      },
      { id: "pl1" },
    );
    session.documents.seedDocuments([playlist, audioStateDoc({ playlist: "pl1", trackIndex: 0 }) as never]);
    expect(preload).toHaveBeenCalledWith("a2");
    session.leave();
  });

  test("a null resolveNextTrackAsset result (e.g. a soundboard playlist) issues no AudioEngine.preload call", async () => {
    const { AudioEngine } = await import("@shadowcat/audio");
    const preload = vi.spyOn(AudioEngine.prototype, "preload").mockImplementation(() => {});
    preload.mockClear();
    const session = audioSession();
    await session.enter("w1");
    const playlist = buildPlaylistDoc(
      "w1",
      "Playlist",
      { tracks: [{ asset: "a1", name: null, gain: 1, loop: false, synced: false }], mode: "soundboard", channel: "music" },
      { id: "pl1" },
    );
    session.documents.seedDocuments([playlist, audioStateDoc({ playlist: "pl1", trackIndex: 0 }) as never]);
    expect(preload).not.toHaveBeenCalled();
    session.leave();
  });

  /** A minimal scene document for the audibility tests (`resolveViewedScene`'s first-scene
   * fallback picks the seeded order's first). */
  function sceneDoc(id: string) {
    return {
      ...buildWorldSettingsDoc("w1", {}),
      id,
      doc_type: "scene",
      name: null,
      engine: { grid: { kind: "square", size: 100 }, background: null },
    };
  }

  /** A two-scene audibility payload: each scene carries exactly one emitter naming the scene. */
  function twoScenePayload() {
    return {
      scenes: [
        {
          scene: "scene-1",
          listener: "tok-1",
          spatial: true,
          emitters: [{ token: "tok-a", asset: "a-wind", gain: 0.5, pan: 0.2, muffled: false, loop: true }],
        },
        {
          scene: "scene-2",
          listener: "tok-2",
          spatial: true,
          emitters: [{ token: "tok-b", asset: "a-rain", gain: 0.7, pan: -0.4, muffled: false, loop: false }],
        },
      ],
    };
  }

  test("an audibility frame drives applyAudibility with ONLY the viewed scene's slice", async () => {
    const { AudioEngine } = await import("@shadowcat/audio");
    const applyAudibility = vi.spyOn(AudioEngine.prototype, "applyAudibility").mockImplementation(() => {});
    const sent: Array<Record<string, unknown>> = [];
    const { connect, push } = pushConnect(sent);
    const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
    await session.enter("w1");
    push(welcomeFrame);
    await vi.waitFor(() => expect(session.role).toBe("player"));
    session.documents.seedDocuments([sceneDoc("scene-1") as never, sceneDoc("scene-2") as never]);
    await vi.waitFor(() => expect(session.viewedSceneId).toBe("scene-1"));

    const req = await vi.waitFor(() => {
      const m = sent.find((f) => f.type === "scene_subscribe" && f.channel === "audibility");
      expect(m).toBeDefined();
      return m!;
    });
    push({
      type: "scene_derived",
      request_id: req.request_id,
      channel: "audibility",
      computed_at_seq: 0,
      payload: twoScenePayload(),
    });
    await vi.waitFor(() =>
      expect(applyAudibility).toHaveBeenCalledWith({
        scene: "scene-1",
        listener: "tok-1",
        spatial: true,
        emitters: [{ token: "tok-a", asset: "a-wind", gain: 0.5, pan: 0.2, muffled: false, loop: true }],
      }),
    );
    expect(applyAudibility).not.toHaveBeenCalledWith(
      expect.objectContaining({ scene: "scene-2" }),
      "the OTHER scene's slice never reaches the engine while scene-1 is viewed",
    );
    session.leave();
  });

  test("setGmViewedScene immediately re-applies the roamed-to scene's cached slice", async () => {
    const { AudioEngine } = await import("@shadowcat/audio");
    const applyAudibility = vi.spyOn(AudioEngine.prototype, "applyAudibility").mockImplementation(() => {});
    const sent: Array<Record<string, unknown>> = [];
    const { connect, push } = pushConnect(sent);
    const session = new WorldSession({ selfId: "u1", connect, modules: [coreUiStub], logger: silentLogger });
    await session.enter("w1");
    push({ ...welcomeFrame, user_role: "gm" });
    await vi.waitFor(() => expect(session.role).toBe("gm"));
    session.documents.seedDocuments([sceneDoc("scene-1") as never, sceneDoc("scene-2") as never]);
    await vi.waitFor(() => expect(session.viewedSceneId).toBe("scene-1"));

    const req = await vi.waitFor(() => {
      const m = sent.find((f) => f.type === "scene_subscribe" && f.channel === "audibility");
      expect(m).toBeDefined();
      return m!;
    });
    push({
      type: "scene_derived",
      request_id: req.request_id,
      channel: "audibility",
      computed_at_seq: 0,
      payload: twoScenePayload(),
    });
    await vi.waitFor(() => expect(applyAudibility).toHaveBeenCalledWith(expect.objectContaining({ scene: "scene-1" })));

    // The roam: scene-2's slice applies AT ONCE from the cached payload — no new server frame.
    applyAudibility.mockClear();
    session.setGmViewedScene("scene-2");
    expect(applyAudibility).toHaveBeenCalledWith({
      scene: "scene-2",
      listener: "tok-2",
      spatial: true,
      emitters: [{ token: "tok-b", asset: "a-rain", gain: 0.7, pan: -0.4, muffled: false, loop: false }],
    });
    session.leave();
  });
});

test("the share-ruler preference a session exposes is keyed by that session's user and persists in this device's storage", () => {
  localStorage.clear();
  const connect = (() => Promise.reject(new Error("unused"))) as never;
  const alice = new WorldSession({ selfId: "alice", connect, modules: [], logger: silentLogger });
  expect(alice.shareRuler.enabled).toBe(false);
  alice.shareRuler.set(true);
  expect(localStorage.getItem(shareRulerStorageKey("alice"))).toBe("1");
  expect(localStorage.getItem(shareRulerStorageKey("bob"))).toBeNull();

  // A second session for another user on the same browser profile does not inherit the opt-in;
  // a new session for the same user restores it.
  expect(new WorldSession({ selfId: "bob", connect, modules: [], logger: silentLogger }).shareRuler.enabled).toBe(false);
  expect(new WorldSession({ selfId: "alice", connect, modules: [], logger: silentLogger }).shareRuler.enabled).toBe(true);
  localStorage.clear();
});

test("onWelcome fires for the first welcome and again for each reconnect's welcome", async () => {
  const onWelcome = vi.fn();
  const session = new WorldSession({
    selfId: "u1",
    connect: mockConnect(2),
    modules: [coreUiStub],
    logger: silentLogger,
    onWelcome,
  });
  await session.enter("w1");
  await vi.waitFor(() => expect(onWelcome).toHaveBeenCalledTimes(2));
  session.leave();
});

test("connection failures before the first Welcome are forwarded with their running count", async () => {
  const counts: number[] = [];
  const session = new WorldSession({
    selfId: "u1",
    connect: () => Promise.reject(new Error("wss refused")),
    modules: [coreUiStub],
    logger: silentLogger,
    onConnectFailure: (n) => counts.push(n),
  });
  await session.enter("w1");
  await vi.waitFor(() => expect(counts.slice(0, 2)).toEqual([1, 2]), { timeout: 5000 });
  session.leave();
});

describe("onExploredFogReset", () => {
  /** Enters a world as `role`, seeds scene "s0" into the optimistic view, and returns the session, the frame pusher and the callback spy. */
  async function fogHarness(role: "gm" | "player") {
    const { connect, push } = pushConnect([]);
    const onExploredFogReset = vi.fn();
    const session = new WorldSession({ selfId: "MOCK_USER_A", connect, modules: [coreUiStub], logger: silentLogger, onExploredFogReset });
    await session.enter("w1");
    push({ ...welcomeFrame, user_role: role });
    await vi.waitFor(() => expect(session.role).toBe(role));
    session.dispatchIntent([{ op: "create", doc: buildSceneDoc("w1", {}, "s0") }]);
    const frame = (scene: string, user: string | null) =>
      push({ type: "explored_fog_reset", scene, user, level: null });
    return { frame, onExploredFogReset };
  }

  test("a player is told when the reset covers everyone or themselves", async () => {
    const h = await fogHarness("player");
    h.frame("s0", null);
    await vi.waitFor(() => expect(h.onExploredFogReset).toHaveBeenCalledTimes(1));
    h.frame("s0", "MOCK_USER_A");
    await vi.waitFor(() => expect(h.onExploredFogReset).toHaveBeenCalledTimes(2));
  });

  test("a player is not told about another user's reset", async () => {
    const h = await fogHarness("player");
    h.frame("s0", "MOCK_USER_B");
    h.frame("s0", null); // sentinel: processed after the ignored frame
    await vi.waitFor(() => expect(h.onExploredFogReset).toHaveBeenCalledTimes(1));
  });

  test("a player is not told about a scene they cannot read", async () => {
    const h = await fogHarness("player");
    h.frame("unknown-scene", null);
    h.frame("s0", null); // sentinel
    await vi.waitFor(() => expect(h.onExploredFogReset).toHaveBeenCalledTimes(1));
  });

  test("a GM is not told", async () => {
    const h = await fogHarness("gm");
    h.frame("s0", null);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.onExploredFogReset).not.toHaveBeenCalled();
  });
});

test("a tab says on every registration how long ago it was in front", async () => {
  const has = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const clock = vi.spyOn(performance, "now").mockReturnValue(1_000);
  const h = await reconnectHarness();
  const ago = () => h.sent.filter((f) => f.type === "tab_register").map((f) => f.focused_ms_ago);
  const register = () => h.session.tabTools.register("core", { name: "one", description: "one", input: {}, changes: false, handler: () => 1 });
  // Never in front: the server keeps what it knows.
  expect(ago()).toEqual([undefined]);

  window.dispatchEvent(new Event("blur"));
  clock.mockReturnValue(5_000);
  const withdraw = register();
  await vi.waitFor(() => expect(ago().at(-1)).toBe(4_000));
  has.mockReturnValue(true);
  withdraw();
  await vi.waitFor(() => expect(ago().at(-1)).toBe(0));
  has.mockRestore();
  clock.mockRestore();
});

test("the tab's tools are sent on every Welcome and change, its focus is reported, and calls are answered", async () => {
  const h = await reconnectHarness();
  const registered = () =>
    h.sent.filter((f) => f.type === "tab_register").map((f) => (f.tools as { name: string }[]).map((t) => t.name));
  const tool = (name: string) => ({ name, description: name, input: {}, changes: false, handler: () => name });

  const withdraw = h.session.tabTools.register("core", tool("first"));
  h.session.tabTools.register("core", tool("second"));
  await vi.waitFor(() => expect(registered().at(-1)).toEqual(["first", "second"]));
  // The Welcome's empty list, then the two tools joined into one send.
  expect(registered()).toEqual([[], ["first", "second"]]);
  withdraw();
  await vi.waitFor(() => expect(registered().at(-1)).toEqual(["second"]));

  window.dispatchEvent(new Event("focus"));
  expect(h.sent.at(-1)).toEqual({ type: "tab_focus" });

  h.handlers.onMessage(JSON.stringify({ type: "tab_call", call_id: "c1", tool: "second", input: {} }));
  await vi.waitFor(() =>
    expect(h.sent.at(-1)).toEqual({ type: "tab_result", call_id: "c1", result: { ok: true, value: "second" } }),
  );

  h.sent.length = 0;
  h.handlers.onClose();
  await vi.waitFor(() => expect(h.connectCount).toBe(2));
  h.handlers.onMessage(JSON.stringify(welcomeFrame));
  expect(registered()).toEqual([["second"]]);

  h.session.leave();
  h.sent.length = 0;
  window.dispatchEvent(new Event("focus"));
  expect(h.sent).toEqual([]);
});
