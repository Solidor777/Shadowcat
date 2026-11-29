import { test, expect, login, openPanel, type WorkerAccount } from "./fixtures";
import type { Page } from "@playwright/test";
import { COOLDOWN_MS } from "../src/lib/uiStatePersistCooldown";

/** Slack added to `COOLDOWN_MS` so the cooldown's trailing flush has landed before the seed
 * PUT is issued. Covers scheduling jitter only; the cooldown itself is not restated here. */
const SETTLE_MARGIN_MS = 200;

async function enterFreshWorld(
  page: Page,
  name: string,
  account: WorkerAccount,
): Promise<void> {
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(name);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute(
    "data-render-ready",
    "true",
    {
      timeout: 30_000,
    },
  );
}

/** Opens the command menu of the group holding the chat tab (the `⋮` button in its header, which
 * acts on the group's active panel) and clicks one command item. */
async function chatTabMenu(page: Page, commandTestId: string): Promise<void> {
  const chatTab = page.locator(".dv-tab", { hasText: "Chat" }).first();
  // The header menu acts on the group's active panel, so activate Chat first.
  await chatTab.locator(".sc-tab-label").click();
  await page.locator(".dv-groupview", { has: chatTab }).locator(".sc-group-menu-btn").click();
  await page.getByTestId(commandTestId).click();
}

/** A ui-state PUT whose `panelLayout` blob satisfies `match`. Every persist
 * body looks alike at the method+URL level, so only a payload clause pins the
 * wait to the PUT that carries the gesture being tested — see the same pattern
 * in the launcher-persistence spec. */
function layoutPut(
  page: Page,
  match: (layout: unknown) => boolean,
): Promise<import("@playwright/test").Response> {
  return page.waitForResponse((r) => {
    if (
      !/\/api\/me\/ui-state$/.test(r.url()) ||
      r.request().method() !== "PUT" ||
      !r.ok()
    ) {
      return false;
    }
    try {
      const body = r.request().postDataJSON() as {
        worlds?: Record<string, { panelLayout?: unknown }>;
      };
      for (const w of Object.values(body?.worlds ?? {})) {
        if (w.panelLayout && match(w.panelLayout)) return true;
      }
      return false;
    } catch {
      return false;
    }
  });
}

interface FloatingEntry {
  id: string;
  rect: { x: number; y: number; w: number; h: number };
}

/** Extracts the chat panel's floating entry from a persisted layout blob. */
function chatFloating(layout: unknown): FloatingEntry | undefined {
  const expanded = (layout as { expanded?: { floating?: FloatingEntry[] } })
    ?.expanded;
  return expanded?.floating?.find((f) => f.id === "chat:panel");
}

// A floating window has no separate drag strip: its tab row's empty space
// moves it, and the moved rect keeps its size and survives a reload.
test("dragging a floating window by its tab row moves it, keeps its size, and survives a reload", async ({
  page,
  account,
}) => {
  await enterFreshWorld(page, "Floating Drag World", account);

  const floatPut = layoutPut(page, (l) => chatFloating(l) !== undefined);
  await chatTabMenu(page, "panel-menu-float");
  const dialog = page.locator('[role="dialog"]');
  await expect(dialog).toBeVisible();
  const floated = ((await floatPut).request().postDataJSON() as {
    worlds: Record<string, { panelLayout: unknown }>;
  }).worlds;
  const initial = Object.values(floated)
    .map((w) => chatFloating(w.panelLayout))
    .find((r) => r !== undefined)!;
  const before = (await dialog.boundingBox())!;
  const handle = (await dialog.locator(".dv-void-container").boundingBox())!;
  const startX = handle.x + handle.width / 2;
  const startY = handle.y + handle.height / 2;

  const dragPut = layoutPut(page, (l) => {
    const f = chatFloating(l);
    return f !== undefined && Math.abs(f.rect.x - initial.rect.x - 120) < 1;
  });
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  // The window follows the pointer's travel from the first move event after the press, so a
  // zero-distance move first pins that origin to the press point.
  await page.mouse.move(startX, startY);
  await page.mouse.move(startX + 120, startY + 80, { steps: 10 });
  await page.mouse.up();
  await expect
    .poll(async () => (await dialog.boundingBox())!.x)
    .toBeCloseTo(before.x + 120, 0);
  const after = (await dialog.boundingBox())!;
  expect(after.y).toBeCloseTo(before.y + 80, 0);
  expect(after.width).toBeCloseTo(before.width, 0);
  expect(after.height).toBeCloseTo(before.height, 0);
  await dragPut;

  await page.reload();
  await expect(page.locator(".stage-host")).toHaveAttribute(
    "data-render-ready",
    "true",
    {
      timeout: 30_000,
    },
  );
  const restoredDialog = page.locator('[role="dialog"]');
  await expect(restoredDialog).toBeVisible();
  await expect
    .poll(async () => (await restoredDialog.boundingBox())!.x)
    .toBeCloseTo(after.x, 0);
  const restored = (await restoredDialog.boundingBox())!;
  expect(restored.y).toBeCloseTo(after.y, 0);
});

// Keyboard resize is a command path over the same `resizeFloating` op a
// pointer drag emits: the focused floating dialog turns Ctrl+ArrowRight into
// an 8px width step, the op round-trips through the tree, and the persisted
// layout carries the new size across a reload.
test("keyboard resize of a floating panel persists across a reload", async ({
  page,
  account,
}) => {
  await enterFreshWorld(page, "Floating Keyboard World", account);


  const floatPut = layoutPut(page, (l) => chatFloating(l) !== undefined);
  await chatTabMenu(page, "panel-menu-float");
  const dialog = page.locator('[role="dialog"]');
  await expect(dialog).toBeVisible();
  const floatBody = await floatPut;
  const initial = (() => {
    const body = floatBody.request().postDataJSON() as {
      worlds: Record<string, { panelLayout: unknown }>;
    };
    for (const w of Object.values(body.worlds)) {
      const f = chatFloating(w.panelLayout);
      if (f) return f;
    }
    throw new Error("float PUT carried no chat floating entry");
  })();

  // The dialog wrapper is focused on creation; Ctrl+ArrowRight widens by one
  // 8px step. Wait for the focus to actually land — the menu's own
  // focus-return runs in the same gesture and the dialog's focus wins only at
  // the end of it.
  await expect(dialog).toBeFocused();
  const resizePut = layoutPut(
    page,
    (l) => chatFloating(l)?.rect.w === initial.rect.w + 8,
  );
  await page.keyboard.press("Control+ArrowRight");
  await resizePut;
  await expect
    .poll(async () => (await dialog.boundingBox())?.width)
    .toBe(initial.rect.w + 8);

  await page.reload();
  await expect(page.locator(".stage-host")).toHaveAttribute(
    "data-render-ready",
    "true",
    {
      timeout: 30_000,
    },
  );
  const dialogAfter = page.locator('[role="dialog"]');
  await expect(dialogAfter).toBeVisible();
  await expect
    .poll(async () => (await dialogAfter.boundingBox())?.width)
    .toBe(initial.rect.w + 8);
});

// Multi-window arrangement persistence: a popped-out panel is recorded in the
// layout's `popouts`; a reload rehydrates it to a floating window (no gesture,
// no popup) while retaining the arrangement, and the restore notice's action —
// one click, itself the required user gesture — reopens the window with the
// saved panel set.
test("a popped-out panel's arrangement persists and the restore action reopens it", async ({
  page,
  account,
}) => {
  await enterFreshWorld(page, "Popout Restore World", account);

  const popupEvent = page.context().waitForEvent("page");
  const popoutPut = layoutPut(page, (l) => {
    const popouts = (
      l as { expanded?: { popouts?: { panels?: string[] }[] } }
    )?.expanded?.popouts;
    return (
      Array.isArray(popouts) &&
      popouts.some((w) => w.panels?.includes("chat:panel"))
    );
  });
  await chatTabMenu(page, "panel-menu-popOut");
  const popup = await popupEvent;
  await popup.waitForLoadState();
  expect(popup.url()).toContain("popout.html");
  await popoutPut;

  // Reload the main page WITHOUT closing the popup first: a window close would
  // emit the pop-in op and erase the arrangement record this test asserts on.
  // The reloaded app owns no handle to the pre-reload popup; it is closed
  // explicitly once the new session is up.
  await page.reload();
  await expect(page.locator(".stage-host")).toHaveAttribute(
    "data-render-ready",
    "true",
    {
      timeout: 30_000,
    },
  );
  await popup.close();

  // Rehydrated to floating, with the restore notice's action present.
  await expect(page.locator('[role="dialog"]')).toBeVisible();
  const restore = page.locator(".sc-notify-action", {
    hasText: "Reopen windows",
  });
  await expect(restore).toBeVisible();

  const restoredEvent = page.context().waitForEvent("page");
  await restore.click();
  const restored = await restoredEvent;
  await restored.waitForLoadState();
  expect(restored.url()).toContain("popout.html");
  await expect(restored.getByRole("button", { name: "Send" })).toBeVisible();
  await restored.close();
});

// Multi-panel arrangement restore: a window saved with TWO panels — the exact
// persisted shape a drag-into-popout gesture produces (a `popouts` record whose
// `panels` list grew via `popOutInto`) — rehydrates both panels to floating on
// reload, and the restore notice's action reopens ONE popup hosting both, with
// the resulting arrangement persisted again. The record is seeded as a
// leaf-level ui-state patch rather than produced by a drag, because a real
// cross-window HTML5 tab drag cannot be driven from Playwright (browser input
// dispatch is per-page; a drag session cannot span two windows) — the
// drag-into-popout gesture itself is covered by the engine unit tests, and the
// mechanism under test HERE (restore gesture → ops → tree → popup → persist)
// runs for real.
test("the restore action reopens a multi-panel arrangement into one window hosting every saved panel", async ({
  page,
  account,
}) => {
  await enterFreshWorld(page, "Popout Multi Restore World", account);
  const worldId = new URL(page.url()).hash.replace(/^#\/world\//, "");
  expect(worldId).not.toBe("");

  // Wait out the shell's ui-state persist cooldown (`schedulePersist`) before
  // seeding, so no boot persist lands after the seed and clobbers it; no
  // gestures follow the seed, so nothing schedules another `panelLayout`
  // write before the reload. Derived from `COOLDOWN_MS` rather than restated, so
  // raising that constant cannot silently shrink this margin to nothing.
  await page.waitForTimeout(COOLDOWN_MS + SETTLE_MARGIN_MS);
  const seedLayout = {
    version: 1,
    expanded: {
      zones: {
        right: { groups: [], size: 320 },
        bottom: { groups: [], size: 240 },
        left: { groups: [], size: 320 },
      },
      floating: [],
      minimized: [],
      popouts: [
        { key: "w-e2e", panels: ["chat:panel", "asset-browser:panel"], rect: null },
      ],
    },
    compact: { activeView: null, order: [] },
  };
  const seedResponse = await page.request.put("/api/me/ui-state", {
    data: { worlds: { [worldId]: { panelLayout: seedLayout } } },
  });
  expect(seedResponse.ok()).toBe(true);

  await page.reload();
  await expect(page.locator(".stage-host")).toHaveAttribute(
    "data-render-ready",
    "true",
    {
      timeout: 30_000,
    },
  );

  // Both saved panels rehydrated to floating (one dialog each), and the
  // restore notice's action is offered.
  await expect(page.locator('[role="dialog"]')).toHaveCount(2);
  const restore = page.locator(".sc-notify-action", {
    hasText: "Reopen windows",
  });
  await expect(restore).toBeVisible();

  const restoredPut = layoutPut(page, (l) => {
    const popouts = (
      l as { expanded?: { popouts?: { panels?: string[] }[] } }
    )?.expanded?.popouts;
    return (
      Array.isArray(popouts) &&
      popouts.some(
        (w) =>
          w.panels?.includes("chat:panel") &&
          w.panels?.includes("asset-browser:panel"),
      )
    );
  });
  const restoredEvent = page.context().waitForEvent("page");
  await restore.click();
  const restored = await restoredEvent;
  await restored.waitForLoadState();
  expect(restored.url()).toContain("popout.html");

  // ONE popup hosting BOTH panels: a tab each in its tab strip. The restore
  // moves the second panel in last, so it starts active — activating the Chat
  // tab must surface chat's own composer inside the popup.
  await expect(restored.locator(".dv-tab", { hasText: "Chat" })).toBeVisible();
  await expect(
    restored.locator(".dv-tab", { hasText: "Assets" }),
  ).toBeVisible();
  await restored.locator(".dv-tab", { hasText: "Chat" }).click();
  await expect(restored.getByRole("button", { name: "Send" })).toBeVisible();

  // The restore's popOut + popOutInto ops round-tripped through the tree and
  // persisted one window record listing both panels.
  await restoredPut;
  await restored.close();
});

// A sheet kind declares its default size per device class and remembers the size it was last
// resized to: the note sheet's window opens at the bigger default, a keyboard resize (the same
// `resizeFloating` op a pointer drag emits) is stored under `global.sheetSizes`, and the next
// note sheet's window opens at that size.
test("a sheet opens at its bigger default and reopens at the size it was resized to", async ({
  page,
  account,
}) => {
  // A window wide and tall enough that the built-in default fits the floating area beside the docked panels.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await enterFreshWorld(page, "Sheet Size World", account);

  /** The floating window (the frame's dialog) that holds the sheet whose own dialog shows `title`. */
  const frameOf = (title: string) =>
    page.locator('[role="dialog"]').filter({ has: page.getByRole("dialog", { name: "Sheet", exact: true }).filter({ hasText: title }) });

  await openPanel(page, "notes:panel");
  await page.getByTestId("notes-name").fill("Session 1");
  await page.getByTestId("notes-create").click();
  const first = frameOf("Session 1");
  await expect(first).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await first.boundingBox())?.width).toBe(760);
  await expect.poll(async () => (await first.boundingBox())?.height).toBe(820);

  const sizePut = page.waitForResponse((r) => {
    if (!/\/api\/me\/ui-state$/.test(r.url()) || r.request().method() !== "PUT" || !r.ok()) return false;
    const body = r.request().postDataJSON() as { global?: { sheetSizes?: Record<string, { w: number }> } };
    return Object.values(body?.global?.sheetSizes ?? {}).some((s) => s.w === 768);
  });
  await first.focus();
  await page.keyboard.press("Control+ArrowRight");
  await sizePut;
  await expect.poll(async () => (await first.boundingBox())?.width).toBe(768);

  await page.getByTestId("notes-name").fill("Session 2");
  await page.getByTestId("notes-create").click();
  const second = frameOf("Session 2");
  await expect(second).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await second.boundingBox())?.width).toBe(768);
});
