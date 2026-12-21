import { expect, test } from "vitest";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { missingTests, neededTests, runGate } = await import(pathToFileURL(path.join(process.cwd(), "scripts", "check-command-tests.mjs")).href);

/** An entry of the list. */
const entry = (name, kind = "message", runs_on = "server") => ({ name, kind, runs_on });

/** A test block with the named tests in it. */
const block = (name, ...tests) => `describe("tool ${name}", () => {\n${tests.map((t) => `  it("${t}", async () => {\n  });\n`).join("")}});\n`;

test("a command with both tests passes", () => {
  expect(missingTests([entry("emote")], [block("emote", "does: shows it", "refuses: a word")])).toEqual([]);
});

test("a command with no block is named", () => {
  expect(missingTests([entry("emote")], [block("search", "does: x", "refuses: y")])).toEqual(['emote: no describe("tool emote")']);
});

test("a block without a refusal is named", () => {
  const [line, ...rest] = missingTests([entry("emote")], [block("emote", "does: shows it")]);
  expect(line).toContain('emote: no it("refuses: ');
  expect(rest).toEqual([]);
});

test("a test of the next block does not count", () => {
  const texts = [block("emote", "does: shows it") + block("search", "does: x", "refuses: y")];
  expect(missingTests([entry("emote"), entry("search")], texts)).toHaveLength(1);
});

test("a skipped test does not count", () => {
  const text = block("emote", "does: shows it", "refuses: a word").replace('it("refuses', 'it.skip("refuses');
  expect(missingTests([entry("emote")], [text])).toHaveLength(1);
});

test("a name that begins like another one is not taken for it", () => {
  expect(missingTests([entry("combat_rewind")], [block("combat_rewind_round", "does: x", "refuses: y")])).toHaveLength(1);
});

test("plumbing and commands of a tab need no tool test", () => {
  expect(neededTests([entry("hello", "plumbing"), entry("audio_listen_as", "message", "tab"), entry("events_wait", "agent")])).toEqual(["events_wait"]);
});

test("an empty list stops the gate", () => {
  const io = { listFiles: () => [], readFile: () => "[]", log() {}, error() {} };
  expect(() => runGate(io)).toThrow("inert");
});
