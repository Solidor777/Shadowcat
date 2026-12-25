import { describe, it, expect } from "vitest";
import type { CheckpointEntry, SavedRow, SavedSettingsView } from "@shadowcat/types";
import { restoredText, restoreText } from "./restoreText";

const ctx = { t: (key: string) => key };

/** A checkpoint of the given scope. */
const checkpoint = (scope: "world" | "settings"): SavedRow => ({
  kind: "checkpoint",
  id: "c1",
  name: "Friday",
  tags: [],
  scope: { kind: scope },
  made_at: 0,
  made_by: "u",
  automatic: null,
  types: {},
  bytes: 0,
  server: null,
});

/** One version of one scene. */
const version: SavedRow = {
  kind: "backup",
  id: "hall.00",
  doc_type: "scene",
  document_name: "Hall",
  name: "Hall",
  tags: [],
  made_at: 0,
  made_by: "u",
  automatic: null,
  bytes: 0,
  alone: true,
  checkpoints: [],
};

/** A synthetic entry. */
const entry = (name: string, parent_id: string | null = null): CheckpointEntry => ({
  backup: `${name}.00`,
  document: name,
  doc_type: "actor",
  name,
  parent_id,
  named: false,
});

/** Saved settings with the given port forwarding answer. */
const settings = (port_forwarding: boolean | null): SavedSettingsView => ({
  modules: [],
  permissions: { defaults: {}, requirements: {} },
  port_forwarding,
});

describe("restoreText", () => {
  it("names one document", () => {
    const text = restoreText(ctx, { item: version, chosen: null, settings: null });
    expect(text).toEqual({ titleKey: "backupBrowser.restoreTitle", messageKey: "backupBrowser.restoreOne", messageParams: { name: "Hall" } });
  });

  it("names five of seven documents and counts the rest", () => {
    const chosen = ["a", "b", "c", "d", "e", "f", "g"].map((name) => entry(name));
    const text = restoreText(ctx, { item: checkpoint("world"), chosen, settings: null });
    expect(text.messageKey).toBe("backupBrowser.restoreMany");
    expect(text.messageParams).toEqual({ count: 7, names: "a, b, c, d, e", rest: 2 });
  });

  it("says that a single scene version leaves what was in it", () => {
    const text = restoreText(ctx, { item: version, chosen: [entry("north", "hall")], settings: null });
    expect(text.messageKey).toBe("backupBrowser.restoreAlone");
  });

  it("asks about the whole world", () => {
    const text = restoreText(ctx, { item: checkpoint("world"), chosen: null, settings: null });
    expect(text.messageKey).toBe("backupBrowser.restoreWorld");
  });

  it("says nothing had changed only when no present state had to be saved first", () => {
    const report = { changed: 0, created: 0, removed: 0, moved_to_top: [], left_out: [], seq: 1 };
    expect(restoredText(ctx, { ...report, safety: null }, String)).toBe("backupBrowser.restoredNothing");
    const safety = { row: checkpoint("settings"), unchanged: false };
    expect(restoredText(ctx, { ...report, safety }, String)).toBe("backupBrowser.restoredSettings");
  });

  it("says what happens to port forwarding only when the backup says so", () => {
    const keys = [null, true, false].map(
      (forwarding) => restoreText(ctx, { item: checkpoint("settings"), chosen: null, settings: settings(forwarding) }).messageKey,
    );
    expect(keys).toEqual([
      "backupBrowser.restoreSettings",
      "backupBrowser.restoreSettingsForwardingOn",
      "backupBrowser.restoreSettingsForwardingOff",
    ]);
  });
});
