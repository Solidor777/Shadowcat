// Fails when a command that runs on the server has no tool test.
//
// The generated `commands.json` lists every command. For each one that is not plumbing and runs on the
// server, some file in the tool tests holds a block `describe("tool <name>"` with at least one
// `it("does: ...` and one `it("refuses: ...` inside it: one test shows that the command changes the world
// as it says, one that it refuses what it must.
//
// Detector (text based): a block runs from its `describe` at the start of a line to the first line that is
// exactly `});`. A skipped test (`it.skip`) does not count.
//
// BOUND (what no text pass can decide): whether the test really checks the change. A reviewer reads that.

import { readFileSync } from "node:fs";
import process from "node:process";
import { isDirectEntry } from "./lib/is-main.mjs";
import { norm, repoFiles } from "./lib/gate-corpus.mjs";

/** The generated list of commands. */
const LIST = "src/types/generated/commands.json";

/** The folder of the tool tests. */
const TESTS = "src/client/core/src/e2e/tools";

/** The two kinds of test each command needs: the start of the test's name and what it shows. */
const KINDS = [
  ["does: ", "that shows what it does"],
  ["refuses: ", "that shows what it refuses"],
];

/** The commands that need a tool test.
 * @param commands The entries of `commands.json`.
 * @returns The names of those that are not plumbing and run on the server.
 * @example
 * neededTests([{ name: "hello", kind: "plumbing", runs_on: "server" }]); // []
 */
export function neededTests(commands) {
  return commands.filter((c) => c.kind !== "plumbing" && c.runs_on === "server").map((c) => c.name);
}

/** The text of every block that tests the command `name`.
 * @param texts The contents of the test files.
 * @param name A command's name.
 * @returns The blocks joined, or an empty string when there is none.
 * @example
 * blockOf(['describe("tool emote", () => {\n});\n'], "emote"); // 'describe("tool emote", () => {'
 */
function blockOf(texts, name) {
  const found = [];
  for (const text of texts) {
    const lines = text.split(/\r?\n/);
    const from = lines.findIndex((line) => line.startsWith(`describe("tool ${name}"`));
    if (from < 0) continue;
    const length = lines.slice(from).indexOf("});");
    found.push(lines.slice(from, length < 0 ? undefined : from + length).join("\n"));
  }
  return found.join("\n");
}

/** Lists the tests that are missing.
 * @param commands The entries of `commands.json`.
 * @param texts The contents of the test files.
 * @returns One line per missing test, naming the command.
 * @example
 * missingTests([{ name: "emote", kind: "message", runs_on: "server" }], []); // ['emote: no describe("tool emote")']
 */
export function missingTests(commands, texts) {
  return neededTests(commands).flatMap((name) => {
    const block = blockOf(texts, name);
    if (block === "") return [`${name}: no describe("tool ${name}")`];
    return KINDS.filter(([start]) => !block.includes(`  it("${start}`)).map(([start, what]) => `${name}: no it("${start}...") ${what}`);
  });
}

/** Runs the gate.
 * @param io Injected effects: `listFiles`, `readFile`, `log`, `error`.
 * @returns 0 when every command has its tests, 1 when one is missing, 2 when the tree cannot be listed.
 * @example
 * runGate({ listFiles: () => [], readFile: () => "[]", log() {}, error() {} }); // throws: the gate is inert
 */
export function runGate({ listFiles, readFile, log, error }) {
  let listed;
  try {
    listed = listFiles();
  } catch (e) {
    error("lint:command-tests: " + e.message);
    return 2;
  }
  const commands = JSON.parse(readFile(LIST));
  const needed = neededTests(commands);
  if (needed.length === 0) throw new Error("lint:command-tests found no command to check; the gate is inert");
  const files = listed.filter((path) => norm(path).startsWith(TESTS) && path.endsWith(".e2e.test.ts"));
  const missing = missingTests(commands, files.map(readFile));
  for (const line of missing) error(line);
  log("lint:command-tests: " + needed.length + " commands, " + files.length + " test files, " + missing.length + " missing");
  return missing.length === 0 ? 0 : 1;
}

if (isDirectEntry(import.meta.url)) {
  const listFiles = () => repoFiles({ roots: [TESTS], exts: [".ts"], label: "lint:command-tests" });
  process.exit(runGate({ listFiles, readFile: (p) => readFileSync(p, "utf8"), log: console.log, error: console.error }));
}
