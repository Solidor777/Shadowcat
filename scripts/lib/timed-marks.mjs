// Fails the suite when a server test depends on real time without the `timed_` mark, or when a
// `timed_recorded_` test sits where no dedicated gate runs it.
//
// The wide run skips every test whose name contains `timed_` and a separate group runs those once
// the PC is idle. A test that waits on a real deadline or measures a real duration but carries no
// mark runs in the wide group, where it is slow and flaky under load; a `timed_recorded_` test
// outside the files the timed-tier commands name is skipped by both groups and never runs.
//
// The scan reads Rust source only. A test depends on real time when its call closure holds a
// `timeout`-family call or a `.elapsed()` read. The closure follows what is really called:
//  - `f(..)` reaches a free fn of the test file's reachable test code (the file, the shared
//    test-support crate when the file names it, its `mod` children and parent modules), a fn of
//    the file itself first;
//  - `Type::f(..)` reaches that type's method;
//  - `.f(..)` reaches a method named `f` only when its impl type is named somewhere in the closure
//    already, so a stream's `.next()` is not taken for a test helper's `next`.
// Production code is not followed: the question is what the test itself waits for.
//
// Direction: a BAN gate over the tests. Tests on a paused clock (`start_paused` or
// `time::pause()`) are read as clock-free: their timers run on virtual time.

/** A call that gives up after real time, or a read of real elapsed time. */
const CLOCK = /\b(?:timeout|timeout_at|recv_timeout|park_timeout)\s*\(|\.elapsed\s*\(/;

/** The attribute that makes a function a test. */
const TEST_ATTR = /#\[(?:tokio::)?test\b/;

/** Paused tokio clock, in the test attribute or at the start of the body. */
const PAUSED = /start_paused\s*=\s*true|time::pause\s*\(/;

/**
 * Source with comments and the contents of string and char literals blanked, newlines kept, so a
 * brace or a call name inside prose or a format string is never read as code.
 *
 * @param {string} src - Rust source.
 * @returns {string} Same length, same line breaks.
 * @example
 * blank('let a = "{"; // }'); // 'let a = " "; //  '
 */
export function blank(src) {
  const out = [];
  const n = src.length;
  const rawOpen = /r(#*)"/y;
  const charLit = /'(?:\\[^']*|[^\\'])'/y;
  const pad = (c) => (c === "\n" ? "\n" : " ");
  let i = 0;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") (out.push(" "), i++);
    } else if (c === "/" && d === "*") {
      let depth = 0;
      do {
        if (src[i] === "/" && src[i + 1] === "*") (depth++, out.push("  "), (i += 2));
        else if (src[i] === "*" && src[i + 1] === "/") (depth--, out.push("  "), (i += 2));
        else (out.push(pad(src[i])), i++);
      } while (i < n && depth > 0);
    } else if (c === "r" && (d === '"' || d === "#") && !/\w/.test(src[i - 1] ?? " ") && (rawOpen.lastIndex = i, rawOpen.test(src))) {
      const close = '"' + src.slice(i + 1, rawOpen.lastIndex - 1);
      let end = src.indexOf(close, rawOpen.lastIndex);
      end = end < 0 ? n : end + close.length;
      for (; i < end; i++) out.push(pad(src[i]));
    } else if (c === '"') {
      out.push('"');
      i++;
      while (i < n && src[i] !== '"') {
        if (src[i] === "\\") (out.push(" "), i++);
        out.push(pad(src[i]));
        i++;
      }
      out.push('"');
      i++;
    } else if (c === "'" && (charLit.lastIndex = i, charLit.test(src))) {
      out.push(" ".repeat(charLit.lastIndex - i));
      i = charLit.lastIndex;
    } else (out.push(c), i++);
  }
  return out.join("");
}

/** Index just past the brace that closes the one at `open`. */
function skipBraces(code, open) {
  let depth = 1;
  let k = open + 1;
  while (k < code.length && depth > 0) {
    if (code[k] === "{") depth++;
    else if (code[k] === "}") depth--;
    k++;
  }
  return k;
}

/**
 * Every fn of one file with its attributes, signature, body and the type of the impl it sits in.
 *
 * @param {string} path - Repository path of the file.
 * @param {string} text - File source.
 * @returns {{ file: string, name: string, attrs: string, sig: string, body: string, impl: string | null }[]} The fns.
 * @example
 * parseFns("a.rs", "impl S { fn f(&self) {} }")[0].impl; // "S"
 */
export function parseFns(path, text) {
  const code = blank(text);
  const lines = code.split("\n");
  const start = [0];
  for (const l of lines) start.push(start[start.length - 1] + l.length + 1);
  const impls = [];
  lines.forEach((l, li) => {
    const m = l.match(/^\s*(?:unsafe\s+)?impl\b(?:<[^>]*>)?\s+(?:[\w:<>, &']+\s+for\s+)?([\w:]+)/);
    const open = m ? code.indexOf("{", start[li]) : -1;
    if (open >= 0) impls.push({ from: open, to: skipBraces(code, open), type: m[1].split("::").pop() });
  });
  const fns = [];
  lines.forEach((l, li) => {
    const m = l.match(/^\s*(?:pub(?:\([a-z]+\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/);
    if (!m) return;
    const from = start[li];
    let j = from + l.indexOf("fn");
    let paren = 0;
    for (; j < code.length; j++) {
      const ch = code[j];
      if (ch === "(" || ch === "[") paren++;
      else if (ch === ")" || ch === "]") paren--;
      else if (paren === 0 && (ch === "{" || ch === ";")) break;
    }
    if (code[j] !== "{") return;
    let attrs = "";
    for (let u = li - 1; u >= 0 && /^\s*#\[/.test(lines[u]); u--) attrs += lines[u];
    const owner = impls.filter((r) => r.from < from && from < r.to).sort((a, b) => b.from - a.from)[0];
    fns.push({
      file: path,
      name: m[1],
      attrs,
      sig: code.slice(from, j),
      body: code.slice(j, skipBraces(code, j)),
      impl: owner ? owner.type : null,
    });
  });
  return fns;
}

/** Whether a path is test code: a tests directory, the test-support crate, or a tests file. */
function isTestCode(path) {
  return /(^|\/)(tests?|test-support)\//.test(path) || /(^|\/)(\w+_)?tests?\.rs$/.test(path);
}

/** Directory of a path. */
const dirOf = (p) => p.slice(0, Math.max(0, p.lastIndexOf("/")));

/**
 * The files whose test helpers a test in `path` can call.
 *
 * @param {string} path - The test's file.
 * @param {Map<string, string>} texts - Every scanned file by path.
 * @returns {Set<string>} Paths.
 * @example
 * reachableFiles("src/server/tests/a.rs", new Map()).has("src/server/tests/a.rs"); // true
 */
export function reachableFiles(path, texts) {
  const ok = new Set([path]);
  const integration = /^src\/server\/tests\/[^/]+\.rs$/.test(path);
  const dir = dirOf(path);
  const stem = path.replace(/\.rs$/, "");
  const children = [...(texts.get(path) ?? "").matchAll(/^\s*(?:#\[[^\]]*\]\s*)?(?:pub\s+)?mod\s+(\w+)\s*;/gm)].map((m) => m[1]);
  for (const f of texts.keys()) {
    if (f.includes("/test-support/src/") && /test_support/.test(texts.get(path) ?? "")) ok.add(f);
    for (const c of children) {
      if ([dir + "/" + c + ".rs", dir + "/" + c + "/mod.rs", stem + "/" + c + ".rs", stem + "/" + c + "/mod.rs"].includes(f)) ok.add(f);
    }
    if (integration && f.startsWith("src/server/tests/common/")) ok.add(f);
  }
  if (!integration && !path.includes("/test-support/")) {
    let cur = path;
    for (let i = 0; i < 4; i++) {
      const d = dirOf(cur);
      for (const f of [d + ".rs", d + "/mod.rs", dirOf(d) + "/" + d.split("/").pop() + ".rs"]) if (texts.has(f)) ok.add(f);
      cur = d + "/x.rs";
    }
  }
  return ok;
}

/** Capitalised identifiers of a fn's signature and body: the types it can hand to a method call. */
function typesIn(fn) {
  return new Set((fn.sig + fn.body).match(/\b[A-Z]\w*/g) ?? []);
}

/**
 * The fns a test really calls, directly or through helpers, itself included.
 *
 * @param {object} test - The test fn from `parseFns`.
 * @param {object[]} helpers - Non-test fns of the reachable test code.
 * @returns {object[]} The closure.
 * @example
 * callClosure(test, helpers).some((f) => CLOCK.test(f.body));
 */
export function callClosure(test, helpers) {
  const seen = new Set([test]);
  const types = new Set(typesIn(test));
  let grew = true;
  while (grew) {
    grew = false;
    for (const cur of [...seen]) {
      for (const m of cur.body.matchAll(/(\.\s*|::\s*)?\b([A-Za-z_]\w*)\s*(?:::<[^>(]*>)?\s*\(/g)) {
        const [, via, name] = m;
        let found;
        if (!via) {
          found = helpers.filter((f) => f.impl === null && f.name === name);
          // A fn of the calling file shadows a same-named one that is only imported.
          const local = found.filter((f) => f.file === cur.file);
          if (local.length > 0) found = local;
        }
        else if (via.trim() === ".") found = helpers.filter((f) => f.impl !== null && f.name === name && types.has(f.impl));
        else {
          const q = cur.body.slice(0, m.index).match(/(\w+)\s*(?:::<[^>]*>)?\s*$/)?.[1];
          const owner = q === "Self" ? cur.impl : q;
          found = helpers.filter((f) => f.name === name && (f.impl === owner || (f.impl === null && /^[a-z_]/.test(owner ?? ""))));
        }
        for (const f of found) {
          if (seen.has(f)) continue;
          seen.add(f);
          for (const t of typesIn(f)) types.add(t);
          grew = true;
        }
      }
    }
  }
  return [...seen];
}

/**
 * The timed-tier `--test` targets of a gate manifest.
 *
 * @param {string} gatesToml - Text of `scripts/gates.toml`.
 * @returns {Set<string>} Integration test file stems the timed tier runs by name.
 * @example
 * recordedTargets('[[gate]]\ncommand = "cargo test --test egress_stall"\ntier = "timed"\n'); // Set { "egress_stall" }
 */
export function recordedTargets(gatesToml) {
  const out = new Set();
  for (const block of gatesToml.split("[[gate]]")) {
    if (!/^tier\s*=\s*"timed"/m.test(block)) continue;
    for (const m of block.matchAll(/--test\s+(\w+)/g)) out.add(m[1]);
  }
  return out;
}

/**
 * Every server test that breaks the `timed_` marking rule.
 *
 * @param {{ path: string, text: string }[]} files - The server's Rust files, repository paths.
 * @param {Set<string>} targets - Result of `recordedTargets`.
 * @returns {{ file: string, test: string, problem: string }[]} Violations, empty when the rule holds.
 * @example
 * scanTimedMarks([{ path: "src/server/tests/a.rs", text: "#[test]\nfn t() { rx.recv_timeout(d); }" }], new Set());
 */
export function scanTimedMarks(files, targets) {
  const texts = new Map(files.map((f) => [f.path, f.text]));
  const all = files.flatMap((f) => parseFns(f.path, f.text));
  const tests = all.filter((f) => TEST_ATTR.test(f.attrs));
  const helpers = all.filter((f) => !TEST_ATTR.test(f.attrs) && isTestCode(f.file));
  const byFile = new Map();
  for (const h of helpers) byFile.set(h.file, [...(byFile.get(h.file) ?? []), h]);
  const out = [];
  for (const t of tests) {
    const bad = (problem) => out.push({ file: t.file, test: t.name, problem });
    if (t.name.includes("timed_") && !t.name.startsWith("timed_")) {
      bad("the name has timed_ inside it, so the wide run skips it, but only a leading timed_ marks a timed test");
    }
    if (t.name.startsWith("timed_recorded_")) {
      const stem = /^src\/server\/tests\/([^/]+)\.rs$/.exec(t.file)?.[1];
      if (!stem || !targets.has(stem)) bad("timed_recorded_ test in a file no timed-tier command in scripts/gates.toml runs, so nothing runs it");
      continue;
    }
    if (t.name.startsWith("timed_") || PAUSED.test(t.attrs + t.body)) continue;
    const reach = reachableFiles(t.file, texts);
    const hit = callClosure(t, [...reach].flatMap((f) => byFile.get(f) ?? [])).find((f) => CLOCK.test(f.body));
    if (hit) bad("depends on real time through " + (hit === t ? "its own body" : hit.name + " in " + hit.file) + " but is not named timed_<name>");
  }
  return out;
}
