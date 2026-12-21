// The chat commands at the agent door: each changes the log as it says, and refuses what it must.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUuid } from "../../uuid";
import { plainDoc, startToolWorld, type CallResult, type ToolWorld } from "./support";

let w: ToolWorld;
beforeAll(async () => {
  w = await startToolWorld();
});
afterAll(() => w?.stop());

/** The parts of a stored message the tests look at. */
interface Message {
  /** What was typed. */
  source: string;
  /** When it was deleted, in ms. */
  deleted_at: number | null;
  /** Who may read it. */
  audience: {
    /** The kind of audience. */
    kind: string;
  };
  /** The pieces it is shown as. */
  content: {
    /** The kind of piece. */
    kind: string;
    /** The id of a roll. */
    roll_id?: string;
    /** The dice of a roll. */
    raw?: {
      /** One entry per die. */
      records: {
        /** The die's id. */
        id: number;
      }[];
    };
    /** The outcome of a roll. */
    outcome?: {
      /** The total. */
      total: number;
    };
  }[];
}

/** The id of the message a call made. */
function made(result: CallResult): string {
  const [op] = result.commands[0].ops;
  if (op.op !== "create") throw new Error("the call made no document");
  return op.doc.id;
}

/** Posts a message and returns its id. */
async function post(content: string): Promise<string> {
  return made(await w.agent.call("send_message", { channel: "general", content }));
}

describe("tool send_message", () => {
  it("does: posts the text in the channel", async () => {
    const id = await post("The gate is shut.");
    expect((await w.engine<Message>(id)).source).toBe("The gate is shut.");
  });

  it("refuses: a channel the world does not have", async () => {
    const refused = await w.agent.refuse("send_message", { channel: "cellar", content: "Hello" });
    expect(refused.reason).toBe("not_found");
  });
});

describe("tool edit_message", () => {
  it("does: replaces the text", async () => {
    const id = await post("The gate is shut.");
    await w.agent.call("edit_message", { message_id: id, content: "The gate is open." });
    expect((await w.engine<Message>(id)).source).toBe("The gate is open.");
  });

  it("refuses: a message that holds a roll", async () => {
    const id = await post("/roll 1d6");
    const refused = await w.agent.refuse("edit_message", { message_id: id, content: "A six!" });
    expect(refused.reason).toBe("invalid");
  });
});

describe("tool delete_message", () => {
  it("does: takes the text away and leaves the mark", async () => {
    const id = await post("Forget this.");
    await w.agent.call("delete_message", { message_id: id });
    const left = await w.engine<Message>(id);
    expect(left.deleted_at).not.toBeNull();
    expect(JSON.stringify(left)).not.toContain("Forget this.");
  });

  it("refuses: a message that does not exist", async () => {
    const refused = await w.agent.refuse("delete_message", { message_id: randomUuid() });
    expect(refused.reason).toBe("not_found");
  });
});

describe("tool recalc_roll", () => {
  it("does: sets a die and works the total out anew", async () => {
    const id = await post("/roll 1d6");
    const roll = (await w.engine<Message>(id)).content.find((part) => part.kind === "roll_embed")!;
    const other = roll.outcome!.total === 6 ? 1 : 6;
    const ops = [{ kind: "replace_die", id: roll.raw!.records[0].id, natural: other }];
    await w.agent.call("recalc_roll", { message_id: id, roll_id: roll.roll_id, ops });
    const after = (await w.engine<Message>(id)).content.find((part) => part.kind === "roll_embed")!;
    expect(after.outcome!.total).toBe(other);
  });

  it("refuses: a roll the message does not hold", async () => {
    const id = await post("/roll 1d6");
    const refused = await w.agent.refuse("recalc_roll", { message_id: id, roll_id: randomUuid(), ops: [] });
    expect(refused.reason).toBe("not_found");
  });
});

describe("tool revise_audience", () => {
  it("does: hides a posted message from the players", async () => {
    const id = await post("The duke is a spy.");
    await w.agent.call("revise_audience", { message_id: id, audience: { kind: "gm_only" } });
    expect((await w.engine<Message>(id)).audience.kind).toBe("gm_only");
  });

  it("refuses: a reader who is no member of the world", async () => {
    const id = await post("The duke is a spy.");
    const audience = { kind: "whisper", recipients: [randomUuid()] };
    const refused = await w.agent.refuse("revise_audience", { message_id: id, audience });
    expect(refused.reason).toBe("not_found");
  });
});

describe("tool draw_table", () => {
  it("does: posts the rows it drew", async () => {
    const rows = [{ weight: 1, range: null, label: "a gem", results: [] }];
    const table = plainDoc(w.world, "table", { draw: { kind: "weighted" }, rows, description: "" });
    await w.create(table);
    const id = made(await w.agent.call("draw_table", { table_id: table.id, channel: "general" }));
    const { content } = await w.engine<Message>(id);
    expect(content[0]).toMatchObject({ kind: "table_draw", table_id: table.id, row: { label: "a gem" } });
  });

  it("refuses: a table that does not exist", async () => {
    const refused = await w.agent.refuse("draw_table", { table_id: randomUuid(), channel: "general" });
    expect(refused.reason).toBe("not_found");
  });
});

describe("tool present_note", () => {
  it("does: opens the note for a player", async () => {
    const note = plainDoc(w.world, "note", { source: "A letter" });
    await w.create(note);
    const player = await w.watch();
    await w.agent.call("present_note", { note_id: note.id });
    const shown = await player.next((f) => f.type === "present_note");
    expect(shown.note_id).toBe(note.id);
  });

  it("refuses: a note the players may not read", async () => {
    const note = plainDoc(w.world, "note", { source: "A secret" });
    note.permissions.default = "none";
    await w.create(note);
    const refused = await w.agent.refuse("present_note", { note_id: note.id });
    expect(refused.reason).toBe("invalid");
  });
});
