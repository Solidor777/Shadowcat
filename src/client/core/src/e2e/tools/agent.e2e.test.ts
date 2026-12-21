// The tools only the agent door has: following a world, and reading a long answer to its end.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUuid } from "../../uuid";
import { buildItemDoc } from "../../scene-docs";
import type { WireCommand } from "../../wire";
import { startToolWorld, type CallResult, type ToolWorld } from "./support";

let w: ToolWorld;
beforeAll(async () => {
  w = await startToolWorld();
});
afterAll(() => w?.stop());

describe("tool events_wait", () => {
  it("does: returns a change that is made while it waits", async () => {
    const start = await w.agent.call("events_wait", { after_seq: 0 });
    const waiting = w.agent.call("events_wait", { after_seq: start.data!.current_seq, wait_ms: 20_000 });
    const doc = buildItemDoc(w.world, "Rope");
    await w.create(doc);
    const [event] = (await waiting).data!.events as WireCommand[];
    expect(event.ops[0]).toMatchObject({ op: "create", doc: { id: doc.id } });
  });

  it("refuses: a call that does not say where to begin", async () => {
    const refused = await w.agent.refuse("events_wait", { wait_ms: 0 });
    expect(refused.reason).toBe("invalid");
  });
});

describe("tool read_rest", () => {
  it("does: returns the rest of a long answer", async () => {
    const doc = buildItemDoc(w.world, "Saga", { text: "word ".repeat(40_000) });
    let part = await w.agent.text("intent", { ops: [{ op: "create", doc }] });
    let whole = "";
    for (;;) {
      const cut = part.lastIndexOf("\n");
      const more = cut < 0 ? null : /"?call_id"?\W+([0-9a-f-]{36})\W+"?offset"?\W+(\d+)/.exec(part.slice(cut));
      whole += more ? part.slice(0, cut) : part;
      if (!more) break;
      part = await w.agent.text("read_rest", { call_id: more[1], offset: Number(more[2]) });
    }
    const answer = JSON.parse(whole) as CallResult;
    expect(answer.commands[0].ops[0]).toMatchObject({ op: "create", doc: { id: doc.id, system: doc.system } });
  });

  it("refuses: a call whose answer is not kept", async () => {
    const refused = await w.agent.refuse("read_rest", { call_id: randomUuid(), offset: 0 });
    expect(refused.reason).toBe("not_found");
  });
});

it("the door offers a tool for every command that runs on the server", async () => {
  const offered = await w.agent.tools();
  expect(offered).toContain("intent");
  expect(offered).not.toContain("hello");
});
