import { readFileSync } from "node:fs";
import { test, expect } from "vitest";
import { repoFiles } from "./gate-corpus.mjs";
import { recordedTargets, scanTimedMarks } from "./timed-marks.mjs";

const file = (path, text) => ({ path, text });
const problems = (files, targets = new Set()) => scanTimedMarks(files, targets).map((v) => v.test + ": " + v.problem);

test("an unmarked test with a deadline of its own is a violation", () => {
  const src = "#[tokio::test]\nasync fn a_read() {\n    tokio::time::timeout(d, rx.recv()).await.unwrap();\n}\n";
  expect(problems([file("src/server/tests/a.rs", src)])).toEqual([
    "a_read: depends on real time through its own body but is not named timed_<name>",
  ]);
});

test("an unmarked test whose deadline sits in a shared test-support helper is a violation", () => {
  const support = "pub async fn drain_until_type(ws: &mut Ws) {\n    tokio::time::timeout(d, ws.next()).await.unwrap();\n}\n";
  const src =
    "use shadowcat_test_support::drain_until_type;\n#[tokio::test]\nasync fn a_read() {\n    drain_until_type(&mut ws).await;\n}\n";
  expect(problems([file("src/server/test-support/src/lib.rs", support), file("src/server/tests/a.rs", src)])).toEqual([
    "a_read: depends on real time through drain_until_type in src/server/test-support/src/lib.rs but is not named timed_<name>",
  ]);
});

test("a measured duration reached through a method of a type the test uses is a violation", () => {
  const src =
    "struct Probe;\nimpl Probe {\n    fn took(&self) -> bool { self.start.elapsed() > d }\n}\nfn probe() -> Probe { Probe }\n" +
    "#[test]\nfn a_cut() {\n    let p = probe();\n    assert!(p.took());\n}\n";
  expect(problems([file("src/server/tests/a.rs", src)])).toEqual([
    "a_cut: depends on real time through took in src/server/tests/a.rs but is not named timed_<name>",
  ]);
});

test("a marked test, a paused-clock test and a clock-free test pass", () => {
  const src =
    "#[tokio::test]\nasync fn timed_a() { tokio::time::timeout(d, f).await.unwrap(); }\n" +
    "#[tokio::test(start_paused = true)]\nasync fn b() { tokio::time::timeout(d, f).await.unwrap(); }\n" +
    "#[tokio::test]\nasync fn c() { tokio::time::pause(); tokio::time::timeout(d, f).await.unwrap(); }\n" +
    "#[test]\nfn d() { assert_eq!(1, 1); }\n";
  expect(problems([file("src/server/tests/a.rs", src)])).toEqual([]);
});

test("a stream's next() is not taken for a test helper named next", () => {
  const src =
    "struct Probe;\nimpl Probe {\n    async fn next(&mut self) { tokio::time::timeout(d, self.rx.recv()).await.unwrap(); }\n}\n" +
    "#[tokio::test]\nasync fn a_read() {\n    let first = stream.next().await;\n    let file = std::fs::File::open(p);\n}\n";
  expect(problems([file("src/server/tests/a.rs", src)])).toEqual([]);
});

test("a deadline named in a comment or a string is not a deadline", () => {
  const src = '#[test]\nfn a() {\n    // timeout(d)\n    let s = "timeout(d) { }";\n}\n';
  expect(problems([file("src/server/tests/a.rs", src)])).toEqual([]);
});

test("a timed_recorded_ test in a file no timed-tier command runs is a violation", () => {
  const src = "#[test]\nfn timed_recorded_a() {}\n";
  const toml = '[[gate]]\ncommand = "cargo test -p shadowcat --test egress_stall -- --nocapture"\ntier = "timed"\n';
  expect(problems([file("src/server/tests/stray.rs", src)], recordedTargets(toml))).toEqual([
    "timed_recorded_a: timed_recorded_ test in a file no timed-tier command in scripts/gates.toml runs, so nothing runs it",
  ]);
  expect(problems([file("src/server/tests/egress_stall.rs", src)], recordedTargets(toml))).toEqual([]);
});

test("a command outside the timed tier does not run recorded tests", () => {
  const toml = '[[gate]]\ncommand = "cargo test --test egress_stall"\ntier = "push"\n';
  expect(recordedTargets(toml)).toEqual(new Set());
});

test("a name that only contains timed_ is skipped by the wide run without being marked", () => {
  const src = "#[test]\nfn a_timed_placement() {}\n";
  expect(problems([file("src/server/tests/a.rs", src)])).toEqual([
    "a_timed_placement: the name has timed_ inside it, so the wide run skips it, but only a leading timed_ marks a timed test",
  ]);
});

// The server's real tests: every test that depends on real time carries the mark, and every
// recorded test is run by a timed-tier command.
test("the server tests follow the timed_ marking rule", () => {
  const paths = repoFiles({ roots: ["src/server"], exts: [".rs"], log: () => {}, label: "timed-marks" });
  const files = paths.map((path) => file(path, readFileSync(path, "utf8")));
  const targets = recordedTargets(readFileSync("scripts/gates.toml", "utf8"));
  expect(scanTimedMarks(files, targets)).toEqual([]);
}, 60_000);
