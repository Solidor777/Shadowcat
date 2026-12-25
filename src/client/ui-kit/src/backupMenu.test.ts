import { describe, it, expect, vi } from "vitest";
import { DocumentStore, type WireDocument } from "@shadowcat/core";
import type { AppContext } from "./appContext";
import { backupMenuItems, notifyBackedUp } from "./backupMenu";

const actor = { id: "a1", doc_type: "actor", name: "Lanternbearer" } as WireDocument;

/** The parts of the context the menu entries use. */
function context(role: "gm" | "player") {
  return {
    t: (key: string) => key,
    documents: new DocumentStore(),
    role,
    world: "w1",
    notify: vi.fn(),
    backupNav: { open: vi.fn() },
    panels: { open: vi.fn() },
  } as unknown as AppContext;
}

describe("backupMenuItems", () => {
  it("offers a GM Back up and Restore, only Back up for a selection, and a player neither", () => {
    expect(backupMenuItems(context("gm"), actor).map((i) => i.id)).toEqual(["back-up", "restore"]);
    expect(backupMenuItems(context("gm"), actor, [actor]).map((i) => i.id)).toEqual(["back-up"]);
    expect(backupMenuItems(context("player"), actor)).toEqual([]);
  });

  it("says what was backed up with an Open button that shows it", () => {
    const ctx = context("gm");
    notifyBackedUp(ctx, { row: { kind: "damaged", id: null, file: "f", reason: "r" }, unchanged: false }, { scope: "world" });
    const action = vi.mocked(ctx.notify).mock.lastCall?.[3];
    action?.run();
    expect(ctx.backupNav.open).toHaveBeenCalledWith({ scope: "world" });
    expect(ctx.panels.open).toHaveBeenCalledWith("backup-browser:panel");
  });

  it("Restore asks the backup browser for the document and opens it", () => {
    const ctx = context("gm");
    backupMenuItems(ctx, actor)[1].action();
    expect(ctx.backupNav.open).toHaveBeenCalledWith({ document: "a1", name: "Lanternbearer" });
    expect(ctx.panels.open).toHaveBeenCalledWith("backup-browser:panel");
  });
});
