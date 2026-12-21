// The Python example, run as a person runs it: in its own environment, against a real server.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { WireDocument } from "../../wire";
import { login, startTestServer, type TestServer } from "../server-process";
import { makeKey } from "./support";

const example = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../../examples/agent-python");
const python = path.join(example, ".venv", ...(process.platform === "win32" ? ["Scripts", "python.exe"] : ["bin", "python"]));

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server?.stop());

it("the Python example creates a note", async () => {
  if (!existsSync(python)) {
    throw new Error("the Python example has no environment; install it as examples/agent-python/README.md says, step 1");
  }
  const world = `${server.baseUrl}/api/worlds/${server.fixture.world}`;
  const env = { ...process.env, SHADOWCAT_URL: `${world}/mcp`, SHADOWCAT_KEY: await makeKey(server, "gm", "pw") };
  const run = spawnSync(python, ["example.py"], { cwd: example, env, encoding: "utf8", timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  expect(run.stdout).toContain("Created: A note from Python");

  const cookie = await login(server.baseUrl, "gm", "pw");
  const snapshot = (await (await fetch(`${world}/snapshot`, { headers: { cookie } })).json()) as {
    /** Every document the GM may read. */
    documents: WireDocument[];
  };
  const notes = snapshot.documents.filter((d) => d.doc_type === "note").map((d) => d.name);
  expect(notes).toContain("A note from Python");
});
