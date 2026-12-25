// The commands that are about the open browser tabs of the program's GM.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { login } from "../server-process";
import { startToolWorld, type ToolWorld } from "./support";

let w: ToolWorld;
let tab: WebSocket;
/** The id the server gave the tab. */
let id: unknown;
const tool = { name: "demo__roll", description: "Rolls a die.", input: { type: "object" }, changes: false };

beforeAll(async () => {
  w = await startToolWorld();
  const headers = { cookie: await login(w.baseUrl, "gm", "pw") };
  tab = new WebSocket(`${w.baseUrl.replace("http", "ws")}/ws?world=${w.world}`, { headers });
  id = await new Promise((resolve, reject) => {
    tab.on("error", reject);
    tab.on("message", (data) => {
      const frame = JSON.parse(String(data)) as {
        /** The kind of frame. */
        type: string;
        /** The id of the tab, on the frame that answers its registration. */
        tab_id?: string;
      };
      if (frame.type === "welcome") tab.send(JSON.stringify({ type: "tab_register", tools: [tool] }));
      if (frame.type === "tab_registered") resolve(frame.tab_id);
    });
  });
});
afterAll(() => {
  tab?.close();
  return w?.stop();
});

describe("tool tab_list", () => {
  it("does: tells the open tabs and their tools", async () => {
    const listed = await w.agent.call("tab_list", {});
    expect(listed.data).toEqual([{ tab_id: id, focused_at: expect.any(Number), tools: [expect.objectContaining({ name: "demo__roll" })] }]);
  });

  it("refuses: a field it does not have", async () => {
    const refused = await w.agent.refuse("tab_list", { user: "someone" });
    expect(refused.reason).toBe("invalid");
  });
});
