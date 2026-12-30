import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { test, expect, vi, beforeEach } from "vitest";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore } from "@shadowcat/core";
import * as api from "@shadowcat/core";
import BulkBar from "./BulkBar.svelte";
import { buildFolderDoc } from "./folderOps";

beforeEach(() => vi.restoreAllMocks());

/** Builds the context the bar renders in, with one folder "fa" in the store.
 * @param notify - The notice function the context carries.
 * @param over - Further context members.
 * @returns The context to pass to `render`.
 * @example
 * ```ts
 * const context = bulkCtx(vi.fn(() => ({ dismiss() {} })));
 * ```
 */
function bulkCtx(notify: () => { dismiss(): void } = () => ({ dismiss() {} }), over: Record<string, unknown> = {}) {
  const store = new DocumentStore();
  store.seedDocuments([{ ...buildFolderDoc("w1", "alpha", null), id: "fa" }]);
  return setAppContextForTest({ store, documents: store, notify, ...over } as never);
}

const SELECTED = ["a1", "a2"];

test("bulk move-to-folder carries every selected id", async () => {
  const bulk = vi.spyOn(api, "bulkPatchAssets").mockResolvedValue([] as never);
  render(BulkBar, {
    props: { selected: SELECTED, onChanged: vi.fn() },
    context: bulkCtx(),
  });
  await fireEvent.click(screen.getByTestId("bulk-move"));
  await fireEvent.click(screen.getByTestId("bulk-move-target-fa"));
  await waitFor(() =>
    expect(bulk).toHaveBeenCalledWith("w1", {
      ids: SELECTED,
      folder_id: "fa",
      add_tags: [],
      remove_tags: [],
    }),
  );
});

test("bulk tag add/remove sends the tag deltas for every selected id", async () => {
  const bulk = vi.spyOn(api, "bulkPatchAssets").mockResolvedValue([] as never);
  render(BulkBar, {
    props: { selected: SELECTED, onChanged: vi.fn() },
    context: bulkCtx(),
  });
  const input = screen.getByTestId("bulk-tag-input");
  await fireEvent.input(input, { target: { value: "night" } });
  await fireEvent.click(screen.getByTestId("bulk-tag-add"));
  await waitFor(() =>
    expect(bulk).toHaveBeenCalledWith("w1", {
      ids: SELECTED,
      add_tags: ["night"],
      remove_tags: [],
    }),
  );

  await fireEvent.input(input, { target: { value: "night" } });
  await fireEvent.click(screen.getByTestId("bulk-tag-remove"));
  await waitFor(() =>
    expect(bulk).toHaveBeenCalledWith("w1", {
      ids: SELECTED,
      add_tags: [],
      remove_tags: ["night"],
    }),
  );
});

test("bulk delete confirms, then deletes the selection in one call", async () => {
  const del = vi.fn(() => Promise.resolve());
  const changed = vi.fn();
  render(BulkBar, {
    props: { selected: SELECTED, onChanged: changed },
    context: bulkCtx(undefined, { deleteAssets: del }),
  });
  await fireEvent.click(screen.getByTestId("bulk-delete"));
  expect(del).not.toHaveBeenCalled();
  await fireEvent.click(screen.getByTestId("bulk-delete-confirm"));
  await waitFor(() => expect(del).toHaveBeenCalledWith(SELECTED, null));
  expect(del).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalled();
});

test("bulk bar's delete button is the danger outline", () => {
  render(BulkBar, { props: { selected: SELECTED, onChanged: vi.fn() }, context: bulkCtx() });
  expect(screen.getByTestId("bulk-delete").classList.contains("btn-danger")).toBe(true);
});

test("a failed bulk tag edit posts an error notice", async () => {
  vi.spyOn(api, "bulkPatchAssets").mockRejectedValue(new Error("boom"));
  const notify = vi.fn(() => ({ dismiss() {} }));
  render(BulkBar, { props: { selected: SELECTED, onChanged: vi.fn() }, context: bulkCtx(notify) });
  await fireEvent.input(screen.getByTestId("bulk-tag-input"), { target: { value: "night" } });
  await fireEvent.click(screen.getByTestId("bulk-tag-add"));
  await waitFor(() => expect(notify).toHaveBeenCalled());
  expect((notify.mock.calls[0] as unknown[])[1]).toBe("error");
});

test("a failed bulk delete posts an error notice", async () => {
  const deleteAssets = vi.fn(() => Promise.reject(new Error("boom")));
  const notify = vi.fn(() => ({ dismiss() {} }));
  render(BulkBar, { props: { selected: SELECTED, onChanged: vi.fn() }, context: bulkCtx(notify, { deleteAssets }) });
  await fireEvent.click(screen.getByTestId("bulk-delete"));
  await fireEvent.click(screen.getByTestId("bulk-delete-confirm"));
  await waitFor(() => expect(notify).toHaveBeenCalled());
  expect((notify.mock.calls[0] as unknown[])[1]).toBe("error");
});
