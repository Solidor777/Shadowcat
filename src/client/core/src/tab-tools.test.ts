import { expect, test } from "vitest";
import { TabToolImage, TabToolRegistry, type TabTool } from "./tab-tools";

const tool = (name: string, handler: TabTool["handler"]): TabTool => ({
  name,
  description: name,
  input: { type: "object" },
  changes: false,
  handler,
});

test("call answers with the handler's value, its throw, or not_found", async () => {
  const tools = new TabToolRegistry();
  tools.register("core", tool("double", (input) => Promise.resolve((input as { n: number }).n * 2)));
  tools.register("core", tool("boom", () => {
    throw new Error("no stage yet");
  }));

  expect(await tools.call("double", { n: 4 })).toEqual({ ok: true, value: 8 });
  expect(await tools.call("boom", {})).toEqual({ ok: false, reason: "failed", detail: "no stage yet" });
  expect(await tools.call("absent", {})).toMatchObject({ ok: false, reason: "not_found" });
});

test("an answer that cannot be written as JSON is a failure that says why", async () => {
  const tools = new TabToolRegistry();
  tools.register("my-module", tool("big", () => ({ n: 1n })));
  tools.register("my-module", tool("fn", () => () => 1));

  expect(await tools.call("my-module__big", {})).toMatchObject({ ok: false, reason: "failed", detail: expect.stringContaining("BigInt") });
  expect(await tools.call("my-module__fn", {})).toMatchObject({ ok: false, reason: "failed" });
});

test("a picture answer travels beside its value", async () => {
  const tools = new TabToolRegistry();
  tools.register("core", tool("shot", () => new TabToolImage("image/png", "aGk=", { width: 2 })));

  expect(await tools.call("shot", {})).toEqual({ ok: true, value: { width: 2 }, image: { mime_type: "image/png", data: "aGk=" } });
});
