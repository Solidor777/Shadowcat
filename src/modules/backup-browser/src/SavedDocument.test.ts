import { describe, it, expect, vi } from "vitest";
import { render, waitFor } from "@testing-library/svelte";
import { getBackupDocument, buildSceneDoc } from "@shadowcat/core";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import SavedDocument from "./SavedDocument.svelte";

vi.mock("@shadowcat/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@shadowcat/core")>()),
  getBackupDocument: vi.fn(),
}));

describe("SavedDocument", () => {
  it("shows what the document says before its bookkeeping fields", async () => {
    vi.mocked(getBackupDocument).mockResolvedValue(buildSceneDoc("w1", {}, "a1"));
    const { container } = render(SavedDocument, {
      props: { item: "c1", document: "a1", onback: () => {} },
      context: setAppContextForTest({}),
    });
    await waitFor(() => expect(container.querySelector(".body .key")).not.toBeNull());
    const keys = [...container.querySelectorAll(".body > .tree > .node > .key")].map((key) => key.textContent);
    expect(keys.slice(0, 4)).toEqual(["engine", "system", "embedded", "id"]);
  });

  it("shows long text whole, with its line breaks", async () => {
    const text = "First line.\nSecond line.";
    vi.mocked(getBackupDocument).mockResolvedValue({ ...buildSceneDoc("w1", {}, "a1"), system: { body: text } });
    const { container } = render(SavedDocument, {
      props: { item: "c1", document: "a1", onback: () => {} },
      context: setAppContextForTest({}),
    });
    await waitFor(() => expect([...container.querySelectorAll(".body .text")].map((el) => el.textContent)).toContain(text));
  });

  it("shows the saved document with nothing to edit", async () => {
    vi.mocked(getBackupDocument).mockResolvedValue(buildSceneDoc("w1", {}, "a1"));
    const { container } = render(SavedDocument, {
      props: { item: "c1", document: "a1", onback: () => {} },
      context: setAppContextForTest({}),
    });
    await waitFor(() => expect(container.querySelector(".body input")).not.toBeNull());
    const fields = [...container.querySelectorAll<HTMLInputElement>(".body input, .body textarea, .body select")];
    expect(fields.filter((field) => !field.disabled && !field.readOnly)).toEqual([]);
  });
});
