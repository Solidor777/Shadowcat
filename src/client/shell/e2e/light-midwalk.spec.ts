import { test, expect, mainButton, openPanel, login, createAccount, DUAL_SESSION_TIMEOUT_MS, newE2EContext } from "./fixtures";
import { pickDropdown } from "./dropdown-support";
import type { Page, Locator } from "@playwright/test";
import { activateTool, clickAt, dblclickAt, dragAt, frameStage } from "./stage-gestures";
import type { ScenePoint as Point } from "./stage-gestures";

/**
 * Set the scene's "Walls" switch through the game-settings panel, then close the panel so it
 * does not narrow the canvas.
 * @param gm The GM's page.
 * @param shown Whether the scene draws its walls.
 * @example
 * ```ts
 * declare const gm: import("@playwright/test").Page;
 * await setWallsShown(gm, true);
 * ```
 */
async function setWallsShown(gm: Page, shown: boolean): Promise<void> {
  await gm.getByTestId("launcher-trigger").click();
  await gm.getByTestId("launcher-item-game-settings:panel").click();
  const walls = gm.getByLabel("Walls", { exact: true });
  if (shown) await walls.check();
  else await walls.uncheck();
  await gm.getByTestId("launcher-trigger").click();
  await gm.getByTestId("launcher-item-game-settings:panel").click();
}

/**
 * Close the floating actor sheet `sheet` through its group's Close action.
 * @param sheet The sheet dialog locator.
 * @example
 * ```ts
 * declare const sheet: import("@playwright/test").Locator;
 * await closeActorSheet(sheet);
 * ```
 */
async function closeActorSheet(sheet: Locator): Promise<void> {
  await sheet.locator("xpath=ancestor::*[contains(@class,'dv-groupview')][1]").locator(".sc-group-actions").getByRole("button", { name: "Close" }).click();
}

// Moving-light e2e: a GM walks a torch-bearing token (a carried `LightEmission` authored
// through the actors panel) past an observing player's token in a pitch-dark scene. The
// observer's lighting overlay must change WHILE the walk plays — driven by the per-recipient
// `mover_light` timeline and the client's lighting sweep — not only once the token stops; an
// observer walled off from the whole walk (no line of sight, no glow reaching in) must never
// see a sweep at all; and an observer whose sight a wall blocks but whose side the glow still
// spills onto (a sight-only wall) gets the GLOW-ONLY frame — no position sample, the admitted
// light timeline — and sweeps all the same. Authoring goes through the real UI; observation
// goes through the stage's read-only debug attributes (`data-light-sweep`, `data-lit-bbox`,
// `data-lit-cells`), never WebGL pixels.

// A 1×1 PNG used as token art (same fixture the stage/senses suites use).
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgAB" +
    "DQottAAAAABJRU5ErkJggg==",
  "base64",
);

// Scene-space geometry (square grid, 100-unit cells, snap OFF so a click authors exactly that
// position). The default scene is fog on, lighting on, environment intensity 0: pitch dark, so
// the only light anywhere is the bearer's carried torch (`DEFAULT_LIGHT_EMISSION`: bright 2
// cells, dim 6 cells, linear falloff → a 600-unit dim reach). The COMMITTED lit set admits a
// cell only where the falloff level reaches normal vision's "dim" floor (0.34):
// `200 + (1 - 0.34) × 400 = 464` units from the torch; the client's mid-walk sweep paints the
// full dim disc (a cosmetic approximation), so its westmost column is computed separately.
const OBSERVER = { x: 210, y: 310 };
const START = { x: 1010, y: 310 }; // 8 cells east of the observer; authored exactly here
/** Route goal; the pathfinder snaps every waypoint but the first to a cell center, so the torch
 * comes to rest at (650, 350). */
const GOAL = { x: 610, y: 310 };
/** Westmost COMMITTED lit column with the torch at START: row centers y=350 (dy 40) admit
 * `x ≥ 1010 - sqrt(464² - 40²) ≈ 548` → column 5. */
const START_MIN_COL = 5;
/** Westmost column of the client SWEEP's first sample (the full 600-unit disc from START):
 * `x ≥ 1010 - sqrt(600² - 40²) ≈ 411` → column 4. A sweep frame further west than this proves
 * the torch MOVED before the walk committed. */
const SWEEP_START_MIN_COL = 4;
/** Westmost committed lit column once the torch rests at (650, 350): `x ≥ 650 - 464 = 186` →
 * column 2. */
const GOAL_MIN_COL = 2;

/** The sight-only wall of the third test: a vertical segment between the observer and the whole
 * walk, spanning far past both in y so no ray from the observer to any point of the walk clears
 * an end. Its `blocksLight` flag is switched off through the wall editor, so the torch's
 * illumination polygon crosses it while the observer's line of sight stops at it — `x=600` keeps
 * the committed lit set's westmost column (5, same as the open corridor) on the observer's own
 * side of the wall, which is what makes it reachable through sight at all: `player_lit_mask`
 * bounds illumination admission by the observer's own line-of-sight polygon, so a cell east of a
 * sight-blocking wall (even one transparent to light) never lights up regardless of glow. */
const SIGHT_WALL = { x: 600, y0: 60, y1: 760 };

/** The third test's own walk goal — distinct from the shared `GOAL`, because its resting cell
 * (650, centered) sits within the mover's real 1×1 footprint radius (0.5 cells = 50 units) of
 * the sight-only wall at x=600, and `blocksMove` stays on: the pathfinder reports the shared
 * `GOAL` genuinely unreachable there. This goal's resting cell (750) clears the wall by a full
 * 100 units past the footprint radius. */
const SIGHT_WALL_GOAL = { x: 760, y: 310 };
/** Westmost committed lit column once the torch rests at (750, 350) — same derivation as
 * `GOAL_MIN_COL`, using the row-aligned cell center (dy = 0): `x ≥ 750 - 464 = 286`; the
 * smallest admitted cell center `100·i + 50 ≥ 286` is `i = 3`. */
const SIGHT_WALL_GOAL_MIN_COL = 3;

// The walled-off observer of the second test sits inside a closed box; the walk runs outside.
const BOX = { x0: 60, y0: 160, x1: 360, y1: 460 };
const FAR_START = { x: 1510, y: 310 };
const FAR_GOAL = { x: 1110, y: 310 };
/** The route goal is grid-snapped by the server's pathfinder (every waypoint but the first is a
 * cell center), so the committed stop is FAR_GOAL's cell center, not the raw click. */
const FAR_STOP = { x: 1150, y: 350 };

const VIEWPORT = { width: 1600, height: 1000 };
test.use({ viewport: VIEWPORT });

function stageHost(page: Page): Locator {
  return page.locator(".stage-host");
}

/** Turn grid snapping off so every authored point is exactly the clicked scene coordinate. */
async function disableSnap(page: Page): Promise<void> {
  const snap = page.getByTestId("snap-toggle");
  await expect(snap).toHaveAttribute("aria-pressed", "true");
  await snap.click();
  await expect(snap).toHaveAttribute("aria-pressed", "false");
}

/** Upload the 1×1 PNG through the assets panel (real upload pipeline), then close the panel. */
async function uploadTokenArt(page: Page): Promise<void> {
  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-asset-browser:panel").click();
  await expect(page.getByTestId("asset-browser")).toBeVisible();
  await page.getByTestId("asset-upload-input").setInputFiles({
    name: "tok.png",
    mimeType: "image/png",
    buffer: PNG_1X1,
  });
  await expect(page.getByTestId("asset-tile")).toHaveCount(1);
  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-asset-browser:panel").click();
}

/** Record every distinct `(data-light-sweep, data-lit-bbox)` pair the observer's stage takes
 * from now on. Polling cannot serve this: the walk plays in well under a second, so a sampled
 * assertion could miss every mid-walk frame. The observer sees every value. */
async function watchLighting(page: Page): Promise<void> {
  await page.evaluate(() => {
    const host = document.querySelector(".stage-host") as HTMLElement;
    const w = window as unknown as { __lightLog: string[] };
    const read = (): string => `${host.dataset.lightSweep ?? ""}|${host.dataset.litBbox ?? ""}`;
    w.__lightLog = [read()];
    new MutationObserver(() => {
      const v = read();
      if (w.__lightLog[w.__lightLog.length - 1] !== v) w.__lightLog.push(v);
    }).observe(host, {
      attributes: true,
      attributeFilter: ["data-light-sweep", "data-lit-bbox"],
    });
  });
}

async function lightLog(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __lightLog: string[] }).__lightLog);
}

/** The westmost lit column of a `data-lit-bbox` value (`minI,minJ,maxI,maxJ`), or null. */
function minCol(bbox: string): number | null {
  if (!bbox) return null;
  const n = Number(bbox.split(",")[0]);
  return Number.isFinite(n) ? n : null;
}

/** The eastmost lit column of a `data-lit-bbox` value (`minI,minJ,maxI,maxJ`), or null. */
function maxCol(bbox: string): number | null {
  if (!bbox) return null;
  const n = Number(bbox.split(",")[2]);
  return Number.isFinite(n) ? n : null;
}

/** GM setup shared by both tests: world, player account + invite, player session seated, GM
 * re-entered (so the owner select sees the player), snap off, token art uploaded, and a LINKED
 * player-owned "Watcher" actor placed at `observerAt` plus a LINKED torch-carrying "Bearer"
 * actor placed at `bearerAt`. Returns the player's page and its context closer. */
/** Choose the uploaded art for the actor create form: the form's visual editor opens the asset
 * pick dialog, and a single-select pick confirms one tile.
 * @param page The GM's page.
 */
async function pickActorArt(page: Page): Promise<void> {
  await page.locator(".actors").getByTestId("visual-pick").click();
  const dialog = page.getByTestId("asset-pick-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("asset-tile").first().click();
  await dialog.getByTestId("pick-confirm").click();
  await expect(dialog).not.toBeVisible();
}

async function setupTorchScene(
  gm: Page,
  browser: import("@playwright/test").Browser,
  account: { username: string; password: string },
  worldName: string,
  observerAt: Point,
  bearerAt: Point,
): Promise<{ player: Page; close: () => Promise<void> }> {
  const playerName = `player-${test.info().workerIndex}-${Date.now().toString(36)}`;
  const playerPassword = "pw-player-e2e";

  await login(gm, account.username, account.password);
  await gm.getByLabel("New world name").fill(worldName);
  await gm.getByRole("button", { name: "Create world" }).click();
  await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  await gm.getByTestId("launcher-trigger").click();
  await gm.getByTestId("launcher-item-settings:panel").click();
  await createAccount(gm, playerName, playerPassword);
  await pickDropdown(gm.getByLabel("Role", { exact: true }), { label: "player" });
  await mainButton(gm, "Create invite").click();
  const code = await gm.getByLabel("Code", { exact: true }).inputValue();
  expect(code.length).toBeGreaterThan(0);

  const playerCtx = await newE2EContext(browser, {
    baseURL: test.info().project.use.baseURL,
    viewport: VIEWPORT,
  });
  const player = await playerCtx.newPage();
  await login(player, playerName, playerPassword);
  await player.getByLabel("Invite code").fill(code);
  await player.getByRole("button", { name: "Join with an invite code" }).click();
  await expect(stageHost(player)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  // AppContext's member roster is a session-start snapshot, so the GM re-enters the world for
  // the freshly seated player to appear in the owner select. "Leave world" lives inside the
  // settings panel content, so the panel must still be open/mounted-visible for this click —
  // closing it any earlier hides that button.
  await gm.getByRole("button", { name: /leave world/i }).click();
  await gm.getByRole("button", { name: new RegExp(worldName) }).click();
  await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
  await frameStage(gm);

  // The settings panel docks beside the stage and halves the canvas width; the corridor's
  // east end lies outside that half, so close it before any canvas gesture. Chat is docked
  // right by default and reserves that same zone independently of whatever else shares it —
  // minimizing settings/actors alone leaves the canvas narrowed to the zone's width, so chat
  // must be minimized too before any gesture past that boundary.
  await gm.getByTestId("launcher-trigger").click();
  await gm.getByTestId("launcher-item-settings:panel").click();
  await gm.getByTestId("launcher-trigger").click();
  await gm.getByTestId("launcher-item-chat:panel").click();
  // The tool options dock in the same zone and reserve it just as chat does.
  await gm.getByTestId("launcher-trigger").click();
  await gm.getByTestId("launcher-item-scene-tools:options").click();

  await disableSnap(gm);
  await uploadTokenArt(gm);

  await gm.getByTestId("launcher-trigger").click();
  await gm.getByTestId("launcher-item-actors:panel").click();
  const actors = gm.locator(".actors");
  // Linked placements (the "independent copy" checkbox unchecked once, for both actors) so the
  // observer's ownership and the bearer's carried light both resolve through the actor.
  await actors.getByLabel("New independent copy on each placement").uncheck();

  await actors.getByLabel("Name", { exact: true }).fill("Watcher");
  await pickActorArt(gm);
  await actors.getByRole("button", { name: "Create actor" }).click();
  const watcher = actors.getByRole("listitem").filter({ hasText: "Watcher" });
  await expect(watcher).toHaveCount(1);
  await watcher.getByTestId("actor-open").click();
  const watcherSheet = gm.getByRole("dialog", { name: "Sheet", exact: true });
  await pickDropdown(watcherSheet.getByLabel("Owner", { exact: true }), { label: playerName });
  await closeActorSheet(watcherSheet);

  await actors.getByLabel("Name", { exact: true }).fill("Bearer");
  await pickActorArt(gm);
  await actors.getByRole("button", { name: "Create actor" }).click();
  const bearer = actors.getByRole("listitem").filter({ hasText: "Bearer" });
  await expect(bearer).toHaveCount(1);
  // The carried light: the actor sheet's toggle stamps `DEFAULT_LIGHT_EMISSION` onto the actor.
  await bearer.getByTestId("actor-open").click();
  const bearerSheet = gm.getByRole("dialog", { name: "Sheet", exact: true });
  await bearerSheet.getByLabel("Carried light").check();
  await expect(bearerSheet.getByLabel("Carried light")).toBeChecked();
  await closeActorSheet(bearerSheet);

  await watcher.getByRole("button", { name: "Select Watcher", exact: true }).click();
  await gm.getByTestId("tool-place").click();
  await clickAt(gm, { x: observerAt.x, y: observerAt.y });
  await bearer.getByRole("button", { name: "Select Bearer", exact: true }).click();
  // The bearer's cell sits far enough east that the docked actors panel narrows the canvas past
  // it, so the panel closes before this gesture (and stays closed for the walk below). Both the
  // place tool and the actor selection outlive the close: `ToolController.toggle` only clears a
  // tool on a second click of that same tool, and only the ACTOR deselects itself after a linked
  // placement.
  await gm.getByTestId("launcher-trigger").click();
  await gm.getByTestId("launcher-item-actors:panel").click();
  await clickAt(gm, bearerAt);
  await expect(stageHost(gm)).toHaveAttribute("data-token-count", "2", { timeout: 15_000 });
  await expect(stageHost(player)).toHaveAttribute("data-token-count", "2", { timeout: 15_000 });

  return { player, close: () => playerCtx.close() };
}

/** Walk the bearer from `from` to `to` as the GM: select it, then double-click the goal with
 * the measure tool — the route commit goes through `moveRequest` → `Room::execute_move`, the
 * only path that broadcasts a `MoveStream` (a GM's select-tool drag is a raw position write).
 * `ToolController.toggle` deselects a tool on a second click of the SAME active tool (the same
 * hazard the place tool has), so this only clicks "Select / move" when it isn't already active —
 * the wall-editing steps preceding the third test leave it active already. */
async function walkBearer(gm: Page, from: Point, to: Point): Promise<void> {
  const select = gm.getByTestId("tool-select");
  if ((await select.getAttribute("aria-pressed")) !== "true") await select.click();
  await clickAt(gm, { x: from.x, y: from.y });
  await gm.getByTestId("tool-measure").click();
  await dblclickAt(gm, to);
}

test("a carried torch lights the corridor for an observing player mid-walk", async ({
  page,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const gm = page;
  const { player, close } = await setupTorchScene(
    gm,
    browser,
    account,
    `Torch World ${Date.now().toString(36)}`,
    OBSERVER,
    START,
  );
  try {
    // The observer's committed lighting: the torch at rest at START lights the corridor's far
    // end (westmost lit column 5), all of it inside the observer's open line of sight.
    await expect
      .poll(async () => minCol((await stageHost(player).getAttribute("data-lit-bbox")) ?? ""), {
        message: "the resting torch must light the observer's view of the corridor",
        timeout: 20_000,
      })
      .toBe(START_MIN_COL);
    await expect(stageHost(player)).toHaveAttribute("data-light-sweep", "0");

    await watchLighting(player);
    await walkBearer(gm, START, GOAL);

    // The move commits its stop first; the observer's stage reports the final position. The
    // lighting, however, must have swept: some logged value carries `data-light-sweep = 1`
    // with the lit columns already west of the resting set — the corridor lit up BEFORE the
    // walk ended, not only when the post-commit lighting frame landed.
    await expect
      .poll(async () => (await stageHost(player).getAttribute("data-light-sweep")) ?? "", {
        message: "the observer's sweep must end once the walk completes",
        timeout: 20_000,
      })
      .toBe("0");
    await expect
      .poll(async () => minCol((await stageHost(player).getAttribute("data-lit-bbox")) ?? ""), {
        message: "the committed lighting after the walk lights up to the goal",
        timeout: 20_000,
      })
      .toBe(GOAL_MIN_COL);
    const log = await lightLog(player);
    const midWalk = log.filter((v) => v.startsWith("1|"));
    expect(midWalk.length, `the observer must have painted a light sweep: ${log.join(" ; ")}`).toBeGreaterThan(0);
    expect(
      midWalk.some((v) => {
        const c = minCol(v.slice(2));
        return c !== null && c < SWEEP_START_MIN_COL;
      }),
      `a sweep frame must light columns west of the resting set: ${midWalk.join(" ; ")}`,
    ).toBe(true);
  } finally {
    await close();
  }
});

/** The torch's own column at START: `x = 1010` → column 10. A cone facing west never lights a
 * column east of it. */
const START_COL = 10;

test("a cone torch lights only its arc, follows the bearer's facing, and sweeps inside the arc mid-walk", async ({
  page,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const gm = page;
  const { player, close } = await setupTorchScene(
    gm,
    browser,
    account,
    `Cone Torch World ${Date.now().toString(36)}`,
    OBSERVER,
    START,
  );
  try {
    await expect
      .poll(async () => minCol((await stageHost(player).getAttribute("data-lit-bbox")) ?? ""), {
        message: "the radial torch lights the corridor west of it first",
        timeout: 20_000,
      })
      .toBe(START_MIN_COL);

    // Select the bearer while the panels are closed (a docked panel narrows the canvas past it),
    // then open the inspector (the rotation control) and the bearer's actor sheet (the carried
    // light's cone controls): the selection outlives the panels.
    await activateTool(gm, "select");
    await clickAt(gm, START);
    await openPanel(gm, "scene-tools:inspector");
    const inspector = gm.getByTestId("token-inspector-section");
    await openPanel(gm, "actors:panel");
    await gm.getByRole("listitem").filter({ hasText: "Bearer" }).getByTestId("actor-open").click();
    const actors = gm.getByRole("dialog", { name: "Sheet", exact: true });

    // A 90 degree cone at rotation 0 points east, away from the observer: nothing west of the
    // torch's own column is lit any more.
    await actors.getByTestId("emission-cone").check();
    await expect(actors.getByTestId("emission-cone-angle")).toHaveValue("90");
    await expect
      .poll(async () => minCol((await stageHost(player).getAttribute("data-lit-bbox")) ?? ""), {
        message: "an east-facing cone must not light the corridor west of the torch",
        timeout: 20_000,
      })
      .toBe(START_COL);

    // Rotating the cone to face west lights the corridor again.
    await actors.getByTestId("emission-cone-rotation").fill("180");
    await actors.getByTestId("emission-cone-rotation").blur();
    await expect
      .poll(async () => minCol((await stageHost(player).getAttribute("data-lit-bbox")) ?? ""), {
        message: "a west-facing cone lights the corridor",
        timeout: 20_000,
      })
      .toBe(START_MIN_COL);

    // Back to rotation 0, but following the token: the bearer faces east (rotation 0) so the
    // arc points away again; turning the token to 180 turns the arc with it.
    await actors.getByTestId("emission-cone-rotation").fill("0");
    await actors.getByTestId("emission-cone-rotation").blur();
    await actors.getByTestId("emission-follow-token").check();
    await closeActorSheet(actors);
    await expect
      .poll(async () => minCol((await stageHost(player).getAttribute("data-lit-bbox")) ?? ""), {
        message: "a following cone on an east-facing bearer points away from the observer",
        timeout: 20_000,
      })
      .toBe(START_COL);
    await inspector.getByLabel("Rotation (degrees)").fill("180");
    await inspector.getByLabel("Rotation (degrees)").blur();
    await expect
      .poll(async () => minCol((await stageHost(player).getAttribute("data-lit-bbox")) ?? ""), {
        message: "turning the bearer turns the following cone toward the observer",
        timeout: 20_000,
      })
      .toBe(START_MIN_COL);

    // Walk west with the panel closed: every lit frame, swept or committed, stays inside the arc
    // (no column east of the bearer's starting column), and the corridor still lights up.
    await gm.getByTestId("launcher-trigger").click();
    await gm.getByTestId("launcher-item-actors:panel").click();
    await watchLighting(player);
    await walkBearer(gm, START, GOAL);
    await expect
      .poll(async () => (await stageHost(player).getAttribute("data-light-sweep")) ?? "", {
        message: "the observer's sweep must end once the walk completes",
        timeout: 20_000,
      })
      .toBe("0");
    await expect
      .poll(async () => minCol((await stageHost(player).getAttribute("data-lit-bbox")) ?? ""), {
        message: "the committed lighting after the walk lights up to the goal",
        timeout: 20_000,
      })
      .toBe(GOAL_MIN_COL);
    const log = await lightLog(player);
    const midWalk = log.filter((v) => v.startsWith("1|"));
    expect(midWalk.length, `the observer must have painted a light sweep: ${log.join(" ; ")}`).toBeGreaterThan(0);
    for (const v of log) {
      const c = maxCol(v.slice(v.indexOf("|") + 1));
      expect(c === null || c <= START_COL, `a west-facing cone lights nothing east of the start: ${v}`).toBe(true);
    }
  } finally {
    await close();
  }
});

test("an observer walled off from the walk never sees a light sweep", async ({
  page,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const gm = page;
  const { player, close } = await setupTorchScene(
    gm,
    browser,
    account,
    `Walled Torch World ${Date.now().toString(36)}`,
    OBSERVER,
    FAR_START,
  );
  try {
    // Box the observer in with four sight-blocking walls (the wall tool authors all three
    // block flags): its line of sight ends at the box, the walk runs far outside it, and the
    // torch's 600-unit glow never reaches the box from its snapped stop (1150 - 600 > 360).
    await gm.getByTestId("tool-wall").click();
    await dragAt(gm, { x: BOX.x0, y: BOX.y0 }, { x: BOX.x0, y: BOX.y1 }); // west
    await dragAt(gm, { x: BOX.x0, y: BOX.y0 }, { x: BOX.x1, y: BOX.y0 }); // north
    await dragAt(gm, { x: BOX.x1, y: BOX.y0 }, { x: BOX.x1, y: BOX.y1 }); // east
    await dragAt(gm, { x: BOX.x0, y: BOX.y1 }, { x: BOX.x1, y: BOX.y1 }); // south
    await expect(stageHost(gm)).toHaveAttribute("data-wall-count", "4", { timeout: 15_000 });
    // The scene does not show walls, so the server sends the player no wall document; the dark
    // box below proves the walls still bound the player's sight.
    await expect(stageHost(player)).toHaveAttribute("data-wall-count", "0");
    // The boxed observer's committed lighting is empty (its view is a dark box), and no sweep.
    await expect(stageHost(player)).toHaveAttribute("data-lit-cells", "0", { timeout: 20_000 });
    await expect(stageHost(player)).toHaveAttribute("data-light-sweep", "0");

    await watchLighting(player);
    await walkBearer(gm, FAR_START, FAR_GOAL);

    // The GM observes the committed stop, so the walk's round trip is complete; the observer's
    // lighting log must contain no sweep frame and no lit cell.
    await expect
      .poll(async () => (await stageHost(gm).getAttribute("data-token-positions")) ?? "", {
        message: "the GM must observe the bearer's committed stop",
        timeout: 20_000,
      })
      .toContain(`${FAR_STOP.x},${FAR_STOP.y}`);
    await gm.waitForTimeout(1_500); // longer than the walk's playback + the vision debounce
    const log = await lightLog(player);
    expect(log.some((v) => v.startsWith("1|")), `no sweep may reach the boxed observer: ${log.join(" ; ")}`).toBe(false);
    await expect(stageHost(player)).toHaveAttribute("data-lit-cells", "0");
  } finally {
    await close();
  }
});

test("a sight-only wall hides the bearer but its glow still sweeps the observer's side", async ({
  page,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const gm = page;
  const { player, close } = await setupTorchScene(
    gm,
    browser,
    account,
    `Glow-Only Torch World ${Date.now().toString(36)}`,
    OBSERVER,
    START,
  );
  try {
    // A wall between the observer and the corridor. As authored it blocks sight, move AND
    // light, so the observer's view is a dark strip west of x=600 with nothing lit in it.
    await gm.getByTestId("tool-wall").click();
    await dragAt(gm, { x: SIGHT_WALL.x, y: SIGHT_WALL.y0 }, { x: SIGHT_WALL.x, y: SIGHT_WALL.y1 });
    await expect(stageHost(gm)).toHaveAttribute("data-wall-count", "1", { timeout: 15_000 });
    // The player is sent no wall document; the dark strip below proves the wall still bounds
    // the player's sight.
    await expect(stageHost(player)).toHaveAttribute("data-wall-count", "0");
    await expect(stageHost(player)).toHaveAttribute("data-lit-cells", "0", { timeout: 20_000 });

    // While the scene hides its walls the select tool does not pick the undrawn wall.
    await openPanel(gm, "scene-tools:inspector");
    await activateTool(gm, "select");
    await clickAt(gm, { x: SIGHT_WALL.x, y: (SIGHT_WALL.y0 + SIGHT_WALL.y1) / 2 });
    await expect(gm.getByTestId("wall-editor")).toBeHidden();

    // With the walls shown the same click picks the wall into the inspector; switch its light
    // occlusion off: the torch's glow now crosses the wall while the observer's line of sight
    // still ends at it. The scene then hides its walls again.
    await setWallsShown(gm, true);
    await clickAt(gm, { x: SIGHT_WALL.x, y: (SIGHT_WALL.y0 + SIGHT_WALL.y1) / 2 });
    await expect(gm.getByTestId("wall-editor")).toBeVisible();
    await expect(gm.getByTestId("wall-blocks-light")).toBeChecked();
    await gm.getByTestId("wall-blocks-light").uncheck();
    await expect(gm.getByTestId("wall-blocks-light")).not.toBeChecked();
    await setWallsShown(gm, false);
    await expect(stageHost(player)).toHaveAttribute("data-wall-count", "0");
    // The inspector covers the stage's right half on this viewport; minimize it before the walk.
    await gm.getByTestId("launcher-trigger").click();
    await gm.getByTestId("launcher-item-scene-tools:inspector").click();

    // The resting torch's committed reach now lights the observer's side of the wall (column 5,
    // the same westmost column as the open corridor) even though the bearer itself is out of
    // sight — the lit mask is line of sight ∩ illumination, and the glow needs no sight line.
    await expect
      .poll(async () => minCol((await stageHost(player).getAttribute("data-lit-bbox")) ?? ""), {
        message: "the resting torch must light the observer's side of the sight-only wall",
        timeout: 20_000,
      })
      .toBe(START_MIN_COL);
    await expect(stageHost(player)).toHaveAttribute("data-light-sweep", "0");

    await watchLighting(player);
    await walkBearer(gm, START, SIGHT_WALL_GOAL);

    // Every position sample of the walk lies east of the wall, outside the observer's sight, so
    // the only frame this observer can receive is the glow-only one — and the sweep it drives
    // must have painted columns west of the resting set before the walk committed.
    await expect
      .poll(async () => (await stageHost(player).getAttribute("data-light-sweep")) ?? "", {
        message: "the observer's glow-only sweep must end once the walk completes",
        timeout: 20_000,
      })
      .toBe("0");
    await expect
      .poll(async () => minCol((await stageHost(player).getAttribute("data-lit-bbox")) ?? ""), {
        message: "the committed lighting after the walk lights the observer's side up to the goal",
        timeout: 20_000,
      })
      .toBe(SIGHT_WALL_GOAL_MIN_COL);
    const log = await lightLog(player);
    const midWalk = log.filter((v) => v.startsWith("1|"));
    expect(midWalk.length, `the observer must have painted a glow-only sweep: ${log.join(" ; ")}`).toBeGreaterThan(0);
    expect(
      midWalk.some((v) => {
        const c = minCol(v.slice(2));
        return c !== null && c < SWEEP_START_MIN_COL;
      }),
      `a sweep frame must light columns west of the resting set: ${midWalk.join(" ; ")}`,
    ).toBe(true);
  } finally {
    await close();
  }
});

/** Where the third-party torch bearer stands in the door test: on the observer's own side of the
 * door, so the torch lights the observer and the door's cells. */
const DOOR_BEARER = { x: 120, y: 310 };
/** The door: a vertical wall segment 90 units east of the observer, inside the door's 1.5-cell
 * reach and in the observer's lit line of sight. */
const DOOR = { x: 300, y0: 260, y1: 360 };
/** An ordinary wall far from the observer; the player must never be sent it. */
const PLAIN_WALL = { x: 800, y0: 160, y1: 260 };

test("a player opens and closes a door on a scene that hides its walls, and is sent no plain wall", async ({
  page,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const gm = page;
  const { player, close } = await setupTorchScene(
    gm,
    browser,
    account,
    `Door World ${Date.now().toString(36)}`,
    OBSERVER,
    DOOR_BEARER,
  );
  try {
    await gm.getByTestId("tool-wall").click();
    await dragAt(gm, { x: DOOR.x, y: DOOR.y0 }, { x: DOOR.x, y: DOOR.y1 });
    await dragAt(gm, { x: PLAIN_WALL.x, y: PLAIN_WALL.y0 }, { x: PLAIN_WALL.x, y: PLAIN_WALL.y1 });
    await expect(stageHost(gm)).toHaveAttribute("data-wall-count", "2", { timeout: 15_000 });
    // The scene hides walls and neither wall is a door yet, so the player holds neither.
    await expect(stageHost(player)).toHaveAttribute("data-wall-count", "0");

    // While the scene hides its walls the select tool picks neither undrawn plain wall.
    await openPanel(gm, "scene-tools:inspector");
    await activateTool(gm, "select");
    await clickAt(gm, { x: DOOR.x, y: (DOOR.y0 + DOOR.y1) / 2 });
    await expect(gm.getByTestId("wall-editor")).toBeHidden();

    // The wall tool draws every wall for the GM and picks a plain wall into the wall editor, with
    // the scene's Walls setting still off and the player's store still empty of walls.
    await activateTool(gm, "wall");
    await clickAt(gm, { x: PLAIN_WALL.x, y: (PLAIN_WALL.y0 + PLAIN_WALL.y1) / 2 });
    await expect(gm.getByTestId("wall-editor")).toBeVisible();
    await expect(stageHost(player)).toHaveAttribute("data-wall-count", "0");

    // The GM turns the first wall into a closed door through the wall editor, still with the
    // scene's Walls setting off.
    await clickAt(gm, { x: DOOR.x, y: (DOOR.y0 + DOOR.y1) / 2 });
    await expect(gm.getByTestId("wall-editor")).toBeVisible();
    await pickDropdown(gm.getByTestId("wall-door"), { label: "Closed" });
    await activateTool(gm, "select");

    // Only the door reaches the player's store; the plain wall stays GM-only.
    await expect(stageHost(player)).toHaveAttribute("data-wall-count", "1", { timeout: 15_000 });
    await expect(stageHost(gm)).toHaveAttribute("data-wall-count", "2");

    // On the hidden scene the GM's select tool still picks the door, but not the plain wall.
    await clickAt(gm, { x: PLAIN_WALL.x, y: (PLAIN_WALL.y0 + PLAIN_WALL.y1) / 2 });
    await expect(gm.getByTestId("wall-editor")).toBeHidden();
    // A GM click on the door picks it into the editor and toggles it; a second click closes it.
    await clickAt(gm, { x: DOOR.x, y: (DOOR.y0 + DOOR.y1) / 2 });
    await expect(gm.getByTestId("wall-editor")).toBeVisible();
    await expect(gm.getByTestId("wall-door")).toContainText("Open", { timeout: 15_000 });
    await clickAt(gm, { x: DOOR.x, y: (DOOR.y0 + DOOR.y1) / 2 });
    await expect(gm.getByTestId("wall-door")).toContainText("Closed", { timeout: 15_000 });

    // The player clicks the door: select tool, hit-test on the wall in the player's store, then
    // `toggleDoor` and the server's gate. The GM's open wall editor shows the door's state live.
    await frameStage(player);
    await activateTool(player, "select");
    await clickAt(player, { x: DOOR.x, y: (DOOR.y0 + DOOR.y1) / 2 });
    await expect(gm.getByTestId("wall-door")).toContainText("Open", { timeout: 15_000 });
    await clickAt(player, { x: DOOR.x, y: (DOOR.y0 + DOOR.y1) / 2 });
    await expect(gm.getByTestId("wall-door")).toContainText("Closed", { timeout: 15_000 });
  } finally {
    await close();
  }
});
