// The tools only the agent door has: following a world, reading a long answer to its end, and
// asking what things look like.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUuid } from "../../uuid";
import { buildItemDoc } from "../../scene-docs";
import type { WireCommand } from "../../wire";
import { plainDoc, startToolWorld, type ToolWorld } from "./support";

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
    const answer = await w.agent.whole("intent", { ops: [{ op: "create", doc }] });
    expect(answer.commands[0].ops[0]).toMatchObject({ op: "create", doc: { id: doc.id, system: doc.system } });
  });

  it("refuses: a call whose answer is not kept", async () => {
    const refused = await w.agent.refuse("read_rest", { call_id: randomUuid(), offset: 0 });
    expect(refused.reason).toBe("not_found");
  });
});

/** The smallest value the JSON Schema `shape` allows: only its required fields, each as small as can be. */
function smallest(shape: Shape, root: Shape): unknown {
  if (shape.$ref) return smallest(root.$defs![shape.$ref.replace("#/$defs/", "")], root);
  if (shape.const !== undefined) return shape.const;
  if (shape.enum) return shape.enum[0];
  const choice = shape.oneOf ?? shape.anyOf;
  if (choice) return smallest(choice[0], root);
  const required = shape.required ?? [];
  const kind = Array.isArray(shape.type) ? shape.type[0] : shape.type;
  if (kind === "object") return Object.fromEntries(required.map((k) => [k, smallest(shape.properties![k], root)]));
  if (kind === "array") return [];
  return { number: 0, integer: 0, boolean: false, string: "" }[kind!];
}

/** The parts of a JSON Schema that `smallest` reads. */
interface Shape {
  /** The name of a shape in `$defs` that this one stands for. */
  $ref?: string;
  /** The shapes others name. */
  $defs?: Record<string, Shape>;
  /** The one value allowed. */
  const?: unknown;
  /** The values allowed. */
  enum?: unknown[];
  /** Shapes of which exactly one fits. */
  oneOf?: Shape[];
  /** Shapes of which at least one fits. */
  anyOf?: Shape[];
  /** The kinds of value allowed. */
  type?: string | string[];
  /** The shape of each field. */
  properties?: Record<string, Shape>;
  /** The fields that must be there. */
  required?: string[];
}

describe("tool describe_shapes", () => {
  /** What the tool tells about `what`. */
  const described = async (what: Record<string, string>) => (await w.agent.whole("describe_shapes", what)).data;

  it("does: tells enough about a token to create one that is accepted", async () => {
    const { engine } = (await described({ doc_type: "token" })) as { engine: Shape };
    const doc = plainDoc(w.world, "token", smallest(engine, engine));
    const made = await w.agent.call("intent", { ops: [{ op: "create", doc }] });
    expect(made.commands[0].ops[0]).toMatchObject({ op: "create", doc: { id: doc.id } });
  });

  it("does: shows what the world's modules declared for `system`", async () => {
    const before = await described({ doc_type: "item" });
    expect(before).toMatchObject({ engine: null, system: [] });
    const which = { doc_type: "item", subtree_pointer: "/system/lanterns" };
    const schema = { type: "object", properties: { oil: { type: "number" } } };
    const declared = { module_id: "lanterns", version: "1.2.0", schema_format: 1, ...which, schema };
    await w.agent.call("schemas_set", { schemas: [declared] });
    const after = await described({ doc_type: "item" });
    expect(after).toMatchObject({ system: [declared] });
    expect(await described({ doc_type: "wall" })).toMatchObject({ system: [] });
  });

  it("does: tells what a command takes and returns", async () => {
    const page = await described({ command: "events_wait" });
    const input = { properties: { after_seq: { type: "integer" } }, required: ["after_seq"] };
    expect(page).toMatchObject({ input, result: { properties: { current_seq: { type: "integer" } } } });
  });

  it("does: lists what it can describe", async () => {
    const names = (await described({})) as { doc_types: string[]; commands: string[] };
    expect(names.doc_types).toEqual(expect.arrayContaining(["token", "item"]));
    expect(names.commands).toContain("intent");
  });

  it("refuses: an unknown type, and an unknown command", async () => {
    expect((await w.agent.refuse("describe_shapes", { doc_type: "dragon" })).reason).toBe("invalid");
    expect((await w.agent.refuse("describe_shapes", { command: "hello" })).reason).toBe("invalid");
  });
});

it("the door offers a tool for every command that runs on the server", async () => {
  const offered = await w.agent.tools();
  expect(offered).toContain("intent");
  expect(offered).not.toContain("hello");
});
