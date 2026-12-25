import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import type { UndoApi } from "@shadowcat/ui-kit";
import { DocumentStore, buildActorDoc, buildTokenDoc, type UndoItem, type UndoResult } from "@shadowcat/core";import HistoryPanel from "./HistoryPanel.svelte";

afterEach(() => cleanup());

/** A history item that changed a wall.
 * @param id The item's id.
 * @returns The item.
 * @example
 * ```
 * const first = item("1");
 * ```
 */
function item(id: string): UndoItem {
  return { id, at: 0, label: { verb: "changed", docType: "wall", name: null, count: 1 }, change: { seq: 1, change: id }, empty: false, playerMoveOf: null };
}

/** An undo seam with `items` all applied, whose jump answers `result`.
 * @param items The history.
 * @param result What a jump resolves to.
 * @returns The seam.
 * @example
 * ```
 * const undo = api([], done);
 * ```
 */
function api(items: UndoItem[], result: UndoResult): UndoApi {
  return {
    history: { items, current: items.length },
    canUndo: items.length > 0,
    canRedo: false,
    undo: vi.fn(async () => result),
    redo: vi.fn(async () => result),
    jump: vi.fn(async () => result),
  };
}

test("marks the current point, jumps to the chosen item and gives one notice with a line per warning kind", async () => {
  const undo = api([item("1"), item("2"), item("3")], {
    ok: true,
    item: item("3"),
    warnings: [
      { kind: "changed_since", document: "a", doc_type: "wall", field: null },
      { kind: "changed_since", document: "b", doc_type: "wall", field: null },
      { kind: "kept", document: "c", doc_type: "wall", field: null },
    ],
  });
  const notify = vi.fn();
  render(HistoryPanel, { context: setAppContextForTest({ undo, notify }) });
  const rows = screen.getAllByTestId("history-row");
  expect(rows.map((r) => r.getAttribute("aria-current"))).toEqual(["step", null, null, null]);

  await fireEvent.click(rows[1]);
  expect(undo.jump).toHaveBeenCalledWith(2);
  await waitFor(() => expect(notify).toHaveBeenCalled());
  expect(notify.mock.calls).toEqual([
    ["history.undone\nhistory.warningMany.changed_since\nhistory.warningMany.kept", "warning"],
  ]);
});

test("an empty history says so", () => {
  render(HistoryPanel, { context: setAppContextForTest({ undo: api([], { ok: false, reason: "empty", detail: null, item: null, warnings: [] }) }) });
  expect(screen.getByText("history.empty")).toBeTruthy();
  expect(screen.queryByTestId("history-row")).toBeNull();
});

test("a warning names a token by its actor's name", async () => {
  const actor = buildActorDoc("w1", "Goblin", { displayName: "Hooded Figure" } as Parameters<typeof buildActorDoc>[2], "actor1");
  const token = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: "actor1", overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok1");
  const documents = new DocumentStore();
  documents.seedDocuments([actor, token]);
  const undo = api([item("1")], { ok: true, item: item("1"), warnings: [{ kind: "changed_since", document: "tok1", doc_type: "token", field: null }] });
  const notify = vi.fn();
  const t = (key: string, params?: Record<string, string | number>) => (params?.name ? `${key} ${params.name}` : key);
  render(HistoryPanel, { context: setAppContextForTest({ undo, notify, documents, t }) });
  await fireEvent.click(screen.getAllByTestId("history-row")[0]);
  await waitFor(() => expect(notify).toHaveBeenCalled());
  expect(notify.mock.calls[0][0]).toContain("history.warning.changed_since Goblin");
});
