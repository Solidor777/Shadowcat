import { render, screen } from "@testing-library/svelte";
import { test, expect } from "vitest";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import UploadQueue from "./UploadQueue.svelte";
import type { UploadQueue as UploadQueueModel } from "./uploadQueueModel.svelte";

/** A queue stand-in holding one finished entry. */
const DONE_QUEUE = {
  entries: [{ id: "u1", file: { name: "map.png" }, status: "done", error: null, sent: 1, total: 1 }],
} as unknown as UploadQueueModel;

test("a finished upload shows an svg check with an accessible name instead of a glyph", () => {
  render(UploadQueue, { props: { queue: DONE_QUEUE }, context: setAppContextForTest() });
  const mark = screen.getByRole("img", { name: "assetBrowser.uploadDone" });
  expect(mark.querySelector("svg")).not.toBeNull();
  expect(screen.getByTestId("upload-entry").textContent).not.toContain("✓");
});
