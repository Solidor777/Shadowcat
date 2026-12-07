import { readFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "../../e2e-support/ux-walk/walk-fixture";
import type { RunRecord, StepRecord } from "../../e2e-support/ux-walk/records";
import type { WalkSession } from "../../e2e-support/ux-walk/session";

// The walk harness's own checks: each case builds a small page and asserts what the recorded step
// says. The fixture also starts the seeded server, which these cases do not use.

/** The responsive viewport meta every served page declares; without it a mobile engine lays the test
 * page out wider than the screen and screen coordinates no longer match layout coordinates. */
const VIEWPORT_META = '<meta name="viewport" content="width=device-width, initial-scale=1.0" />';

/** Marks the page done when its button is pressed. */
const PRESS_DONE = "document.body.insertAdjacentHTML('beforeend', '<p id=done>done</p>')";

/**
 * Finishes the session and reads its `run.json` back from disk.
 * @param session The session to finish.
 * @returns The record the file holds.
 * @example
 * ```ts
 * declare const session: import("../../e2e-support/ux-walk/session").WalkSession;
 * const record = await finishAndRead(session);
 * ```
 */
async function finishAndRead(session: WalkSession): Promise<RunRecord> {
  await session.finish("complete", null);
  return JSON.parse(await readFile(path.join(session.dir, "run.json"), "utf8")) as RunRecord;
}

/**
 * Returns the only step of a record.
 * @param record The run record.
 * @returns The step.
 * @example
 * ```ts
 * declare const record: import("../../e2e-support/ux-walk/records").RunRecord;
 * const step = onlyStep(record);
 * ```
 */
function onlyStep(record: RunRecord): StepRecord {
  expect(record.steps).toHaveLength(1);
  return record.steps[0];
}

test("free control: a button nothing covers is tapped and answers", async ({ openWalk }, testInfo) => {
  const session = await openWalk("check", { mediaRoot: testInfo.outputDir });
  await session.page.setContent(`${VIEWPORT_META}<button id="b" onclick="${PRESS_DONE}">Press</button>`);
  await session.step("press-free", (io) => io.tap(session.page.locator("#b")), session.page.locator("#done"));
  const record = await finishAndRead(session);
  const step = onlyStep(record);
  expect(step.outcome).toBe("ok");
  expect(step.feedbackMs).toBeGreaterThan(0);
  expect(record.floorMs).toBeGreaterThan(0);
  expect(step.file).toBe("01-press-free.png");
});

test("covered control: a tap under an overlay is blocked and nothing behind it is clicked", async ({ openWalk }, testInfo) => {
  const session = await openWalk("check", { mediaRoot: testInfo.outputDir });
  const page = session.page;
  await page.setContent(
    `${VIEWPORT_META}<script>window.clicks = 0;</script>
     <button id="b" style="position:absolute;left:40px;top:40px" onclick="window.clicks += 1">Press</button>
     <div data-testid="overlay" style="position:fixed;inset:0;background:rgba(0,0,0,0.1)"></div>`,
  );
  await session.step("press-covered", (io) => io.tap(page.locator("#b")), page.locator("#done"));
  const step = onlyStep(await finishAndRead(session));
  expect(step.outcome).toBe("blocked");
  expect(step.coveredBy).toBe('div[data-testid="overlay"]');
  expect(step.notes.join(" ")).toContain("covered");
  expect(await page.evaluate(() => (window as unknown as { clicks: number }).clicks)).toBe(0);
});

test("clipped control: a button past a container that cannot scroll is blocked", async ({ openWalk }, testInfo) => {
  const session = await openWalk("check", { mediaRoot: testInfo.outputDir });
  const page = session.page;
  await page.setContent(
    `${VIEWPORT_META}<div style="position:relative;height:200px;overflow:hidden">
       <button id="b" style="position:absolute;top:2000px" onclick="${PRESS_DONE}">Press</button>
     </div>`,
  );
  await session.step("press-clipped", (io) => io.tap(page.locator("#b")), page.locator("#done"));
  const step = onlyStep(await finishAndRead(session));
  expect(step.outcome).toBe("blocked");
  expect(step.notes.join(" ")).toContain("offscreen");
  expect(step.scrolled).toBe(false);
  await expect(page.locator("#done")).toHaveCount(0);
});

test("scrollable list: a button far down a scrolling list is reached by wheel", async ({ openWalk, profile }, testInfo) => {
  const session = await openWalk("check", { mediaRoot: testInfo.outputDir });
  const page = session.page;
  await page.setContent(
    `${VIEWPORT_META}<div style="height:300px;overflow:auto;position:relative">
       <div style="height:1500px"></div>
       <button id="b" onclick="${PRESS_DONE}">Press</button>
       <div style="height:300px"></div>
     </div>`,
  );
  await session.step("press-listed", (io) => io.tap(page.locator("#b")), page.locator("#done"));
  const step = onlyStep(await finishAndRead(session));
  if (profile.input === "touch" && !profile.touchGestures) {
    // Mobile WebKit has no wheel input and cannot swipe: the step is skipped with a note.
    expect(step.outcome).toBe("skipped");
    expect(step.notes.join(" ")).toContain("swipe not available");
  } else {
    expect(step.outcome).toBe("ok");
    expect(step.scrolled).toBe(true);
  }
});

test("touch drag: performed where the engine can, skipped with a note where it cannot", async ({ openWalk, profile }, testInfo) => {
  const session = await openWalk("check", { mediaRoot: testInfo.outputDir });
  const page = session.page;
  await page.setContent(
    `${VIEWPORT_META}<script>window.moves = { touch: 0, mouse: 0 };</script>
     <div id="area" style="position:fixed;left:50px;top:50px;width:600px;height:400px;touch-action:none;background:#ddd"
       onpointermove="window.moves[event.pointerType] = (window.moves[event.pointerType] || 0) + 1"></div>`,
  );
  const moves = (): Promise<{ touch: number; mouse: number }> =>
    page.evaluate(() => (window as unknown as { moves: { touch: number; mouse: number } }).moves);
  const expected = profile.touchGestures ? "touch" : "mouse";
  await session.step(
    "drag-area",
    (io) => io.drag({ x: 150, y: 150 }, { x: 550, y: 350 }),
    async () => {
      await expect.poll(async () => (await moves())[expected]).toBeGreaterThan(0);
    },
  );
  const step = onlyStep(await finishAndRead(session));
  if (profile.touchGestures) {
    expect(step.outcome).toBe("ok");
    expect((await moves()).touch).toBeGreaterThan(0);
  } else if (profile.input === "touch") {
    expect(step.outcome).toBe("skipped");
    expect(step.notes.join(" ")).toContain("touch-drag not available");
  } else {
    expect(step.outcome).toBe("ok");
    expect((await moves()).mouse).toBeGreaterThan(0);
  }
});

test("tap after touch drag: the first tap after a touch drag registers", async ({ openWalk, profile }, testInfo) => {
  test.skip(!profile.touchGestures, "only an engine that performs touch drags can leave touch state behind");
  const session = await openWalk("check", { mediaRoot: testInfo.outputDir });
  const page = session.page;
  await page.setContent(
    `${VIEWPORT_META}<script>window.taps = 0;</script>
     <div id="area" style="position:fixed;left:50px;top:50px;width:400px;height:300px;touch-action:none;background:#ddd"></div>
     <button id="first" style="position:fixed;left:50px;top:400px">First</button>
     <button id="second" style="position:fixed;left:200px;top:400px" onclick="window.taps += 1">Second</button>`,
  );
  const taps = (): Promise<number> => page.evaluate(() => (window as unknown as { taps: number }).taps);
  await session.step("drag-area", (io) => io.drag({ x: 100, y: 100 }, { x: 350, y: 250 }), async () => undefined);
  await session.step(
    "tap-second",
    (io) => io.tap(page.locator("#second")),
    async () => {
      await expect.poll(taps, { timeout: 2_000, message: "the first tap after the drag did not register" }).toBe(1);
    },
  );
  const record = await finishAndRead(session);
  expect(record.steps.map((step) => step.outcome)).toEqual(["ok", "ok"]);
});

test("missing option: choosing an option a select lacks is blocked within seconds, not hung", async ({ openWalk }, testInfo) => {
  const session = await openWalk("check", { mediaRoot: testInfo.outputDir });
  const page = session.page;
  await page.setContent(`${VIEWPORT_META}<select id="s" aria-label="Pick"><option>One</option></select>`);
  const began = Date.now();
  await session.step("choose-missing", (io) => io.choose(page.locator("#s"), "Two"), async () => undefined);
  const step = onlyStep(await finishAndRead(session));
  expect(step.outcome).toBe("blocked");
  expect(step.notes.join(" ")).toContain("no-option");
  expect(Date.now() - began).toBeLessThan(20_000);
});

test("keyboard estimate: a low field on a touch profile records the keyboard overlap and its screenshot", async ({ openWalk, profile }, testInfo) => {
  test.skip(profile.input !== "touch", "pointer profiles have no on-screen keyboard");
  const session = await openWalk("check", { mediaRoot: testInfo.outputDir });
  const page = session.page;
  await page.setContent(
    `${VIEWPORT_META}<input id="low" aria-label="Low field" style="position:fixed;left:20px;bottom:20px;width:300px;height:40px" />`,
  );
  await session.step("type-low-field", (io) => io.typeInto(page.locator("#low"), "a"), async () => {
    await expect(page.locator("#low")).toHaveValue("a");
  });
  const step = onlyStep(await finishAndRead(session));
  expect(step.keyboard?.covered).toBe(true);
  expect(step.extraFiles).toContain("01-type-low-field-keyboard.png");
});
