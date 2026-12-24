// @vitest-environment node
import { describe, it, expect } from "vitest";
import { DocumentStore, type RollOutcome, type WireDocument } from "@shadowcat/core";
import {
  createTriggerState,
  seedFromSnapshot,
  scanForPlays,
  createRollQueue,
  enqueueRoll,
  dequeueRoll,
  toQueuedRoll,
  MAX_CONCURRENT_ROLLS,
  MAX_DICE_PER_ROLL,
  type RollPlay,
} from "./trigger";
import { buildChannelRegistryDoc } from "@shadowcat/core/test";

/** The fixtures' `updated_at`, so every fixture message is one just said. */
const NOW = 1;

function outcome(recordCount = 1): RollOutcome {
  return {
    total: 1,
    records: Array.from({ length: recordCount }, () => ({
      value: 1, natural: 1, kept: true, exploded: false, crit_success: false,
      crit_fail: false, expertise: 0, group_index: 0, symbols: [],
    })),
    crit_successes: 0, crit_fails: 0, positive_counter: 0, negative_counter: 0,
    symbol_counts: {}, labeled_consts: [],
  };
}

function messageDoc(id: string, content: unknown[]): WireDocument {
  return {
    id, scope: { kind: "world", world_id: "w1" }, doc_type: "message", schema_version: 1,
    name: null, source: null, owner: "u1",
    permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: "observer" } as WireDocument["permissions"],
    embedded: {}, parent_id: null,
    engine: { channel: "general", user_owner: "u1", kind: "roll", audience: { kind: "public" }, content },
    system: {}, created_at: 1, updated_at: 1,
  };
}

function rollEmbedDoc(id: string, rollId: string, recalcCount: number): WireDocument {
  return messageDoc(id, [{
    kind: "roll_embed", formula: "1d20", outcome: outcome(), roll_id: rollId,
    recalc_history: recalcCount > 0 ? Array.from({ length: recalcCount }, () => ({ previous_outcome: outcome(), recalculated_by: "gm", recalculated_at: 0 })) : undefined,
  }]);
}

function storeWith(...docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create", doc })) });
  return s;
}

describe("seedFromSnapshot + scanForPlays", () => {
  it("a message present at mount never plays", () => {
    const store = storeWith(rollEmbedDoc("m1", "r1", 0));
    const state = createTriggerState();
    seedFromSnapshot(state, store);
    expect(scanForPlays(state, store, NOW)).toEqual([]);
  });

  it("a message arriving after mount plays exactly once", () => {
    const store = storeWith();
    const state = createTriggerState();
    seedFromSnapshot(state, store);
    store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: rollEmbedDoc("m1", "r1", 0) }] });
    const plays = scanForPlays(state, store, NOW);
    expect(plays.map((p) => p.rollId)).toEqual(["r1"]);
    expect(scanForPlays(state, store, NOW)).toEqual([]); // a repeat scan never re-plays
  });

  it("a table_draw plays, including its nested draws", () => {
    const draw = messageDoc("m1", [{
      kind: "table_draw", table_id: "t1", table_name: "Loot", roll_id: "d1", formula: "1d6",
      outcome: outcome(), row: { index: 0, label: "chest", content: [], nested: [
        { kind: "table_draw", table_id: "t2", table_name: "Gems", roll_id: "d2", formula: "1d4", outcome: outcome(), row: null },
      ] },
    }]);
    const store = storeWith();
    const state = createTriggerState();
    seedFromSnapshot(state, store);
    store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: draw }] });
    const plays = scanForPlays(state, store, NOW).map((p) => p.rollId).sort();
    expect(plays).toEqual(["d1", "d2"]);
  });

  it("a recalc re-plays under its new recalcCount", () => {
    const store = storeWith(rollEmbedDoc("m1", "r1", 0));
    const state = createTriggerState();
    seedFromSnapshot(state, store);
    store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: rollEmbedDoc("m1", "r1", 1) }] });
    const plays = scanForPlays(state, store, NOW);
    expect(plays).toHaveLength(1);
    expect(plays[0].recalcCount).toBe(1);
  });

  it("a blind roll withheld from this reader never plays, and plays once the outcome arrives", () => {
    const blindDoc = (content: unknown[], audience: unknown): WireDocument => {
      const doc = messageDoc("m1", content);
      return { ...doc, engine: { ...(doc.engine as object), audience } };
    };
    const store = storeWith();
    const state = createTriggerState();
    seedFromSnapshot(state, store);
    store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [
      { op: "create", doc: blindDoc([
        { kind: "roll_embed", roll_id: "r1" },
        { kind: "table_draw", table_id: "t1", table_name: "Loot", roll_id: "d1" },
      ], { kind: "blind" }) },
    ] });
    expect(scanForPlays(state, store, NOW)).toEqual([]);
    store.applyCommand({ seq: 3, world_id: "w1", author: "a", ts: 0, ops: [
      { op: "create", doc: { ...rollEmbedDoc("m2", "r2", 0) } },
    ] });
    expect(scanForPlays(state, store, NOW).map((p) => p.rollId)).toEqual(["r2"]);
  });

  it("a non-message, non-roll document contributes nothing", () => {
    const store = storeWith(buildChannelRegistryDoc("w1", { general: { name: "General" } }));
    const state = createTriggerState();
    seedFromSnapshot(state, store);
    expect(scanForPlays(state, store, NOW)).toEqual([]);
  });
});

describe("old messages", () => {
  const LATER = NOW + 120_000;
  const create = (store: DocumentStore, seq: number, doc: WireDocument): void =>
    store.applyCommand({ seq, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc }] });

  it("an unseen message two minutes old plays nothing; one updated now plays", () => {
    const store = storeWith();
    const state = createTriggerState();
    seedFromSnapshot(state, store);
    create(store, 2, rollEmbedDoc("m1", "r1", 0));
    expect(scanForPlays(state, store, LATER)).toEqual([]);
    expect(scanForPlays(state, store, LATER)).toEqual([]);
    create(store, 3, { ...rollEmbedDoc("m2", "r2", 0), updated_at: LATER });
    expect(scanForPlays(state, store, LATER).map((p) => p.rollId)).toEqual(["r2"]);
  });

  // An update leaves the page's copy of `updated_at` as it was.
  it("a roll that arrives in a message the page holds plays, however old the message is", () => {
    const store = storeWith(messageDoc("m1", [{ kind: "roll_embed", roll_id: "r1" }]));
    const state = createTriggerState();
    seedFromSnapshot(state, store);
    const content = [{ kind: "roll_embed", roll_id: "r1", formula: "1d20", outcome: outcome() }];
    store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [
      { op: "update", doc_id: "m1", changes: [{ path: "/engine/content", old: null, new: content }] },
    ] });
    expect(scanForPlays(state, store, LATER).map((p) => p.rollId)).toEqual(["r1"]);
  });

  it("a deleted message that gets its old roll back plays nothing", () => {
    const doc = messageDoc("m1", []);
    const store = storeWith({ ...doc, engine: { ...(doc.engine as object), deleted_at: NOW } });
    const state = createTriggerState();
    seedFromSnapshot(state, store);
    create(store, 2, rollEmbedDoc("m1", "r1", 0));
    expect(scanForPlays(state, store, LATER)).toEqual([]);
  });
});

describe("roll card", () => {
  it("a roll embed play carries its caption, formula and sender", () => {
    const doc = messageDoc("m1", [{
      kind: "roll_embed", formula: "1d20", flavor: "Stealth", outcome: outcome(), roll_id: "r1",
    }]);
    const store = storeWith();
    const state = createTriggerState();
    seedFromSnapshot(state, store);
    store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc }] });
    const [play] = scanForPlays(state, store, NOW);
    expect(play.card).toEqual({ flavor: "Stealth", formula: "1d20", userOwner: "u1" });
  });

  it("a table draw play carries its formula and sender", () => {
    const doc = messageDoc("m1", [{
      kind: "table_draw", table_id: "t1", table_name: "Loot", roll_id: "d1", formula: "1d6", outcome: outcome(), row: null,
    }]);
    const store = storeWith();
    const state = createTriggerState();
    seedFromSnapshot(state, store);
    store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc }] });
    const [play] = scanForPlays(state, store, NOW);
    expect(play.card).toMatchObject({ formula: "1d6", userOwner: "u1" });
  });

  it("the queued roll keeps the play's card", () => {
    const card = { formula: "1d20", userOwner: "u1" };
    expect(toQueuedRoll({ rollId: "r1", recalcCount: 0, outcome: outcome(), card }).card).toEqual(card);
  });
});

describe("RollQueue", () => {
  const play = (rollId: string, records = 1): RollPlay => ({ rollId, recalcCount: 0, outcome: outcome(records) });

  it("caps concurrent tumbles at MAX_CONCURRENT_ROLLS, queuing the rest", () => {
    let queue = createRollQueue();
    for (let i = 0; i < MAX_CONCURRENT_ROLLS + 2; i++) {
      queue = enqueueRoll(queue, toQueuedRoll(play(`r${i}`)));
    }
    expect(queue.active).toHaveLength(MAX_CONCURRENT_ROLLS);
    expect(queue.pending).toHaveLength(2);
  });

  it("dequeue promotes the oldest pending roll into the freed slot", () => {
    let queue = createRollQueue();
    for (let i = 0; i < MAX_CONCURRENT_ROLLS + 1; i++) {
      queue = enqueueRoll(queue, toQueuedRoll(play(`r${i}`)));
    }
    const { queue: after, promoted } = dequeueRoll(queue, "r0");
    expect(promoted?.rollId).toBe(`r${MAX_CONCURRENT_ROLLS}`);
    expect(after.active.map((r) => r.rollId)).not.toContain("r0");
    expect(after.pending).toHaveLength(0);
  });

  it("a roll over MAX_DICE_PER_ROLL renders capped dice plus an overflow badge count", () => {
    const queued = toQueuedRoll(play("big", MAX_DICE_PER_ROLL + 7));
    expect(queued.overflow).toBe(7);
  });

  it("a roll at or under the cap has no overflow", () => {
    expect(toQueuedRoll(play("small", MAX_DICE_PER_ROLL)).overflow).toBe(0);
  });
});
