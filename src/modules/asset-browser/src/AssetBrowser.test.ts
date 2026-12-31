import { render, screen, waitFor, fireEvent } from "@testing-library/svelte";
import { test, expect, vi, beforeEach } from "vitest";
import { pickOption, readOptions, setAppContextForTest } from "@shadowcat/ui-kit/test";
import * as api from "@shadowcat/core";
import AssetBrowser from "./AssetBrowser.svelte";
import gridSource from "./AssetGrid.svelte?raw";
import listSource from "./AssetList.svelte?raw";
import browserSource from "./AssetBrowser.svelte?raw";
import { buildFolderDoc } from "./folderOps";
import { assetLayoutPreference } from "./layoutPreference.svelte";
import { setViewMode, toggleFavorite } from "./favorites";

beforeEach(() => {
  vi.restoreAllMocks();
  assetLayoutPreference.set("auto");
});

test("the audio container selector appears only once a queued file is audio", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  const start = vi.spyOn(api, "startChunkedUpload").mockResolvedValue({ id: "a1" } as never);
  render(AssetBrowser, {
    props: { mode: "manage" },
    context: setAppContextForTest(),
  });
  await screen.findByTestId("asset-browser-empty");
  // Nothing queued: no audio in flight, no selector.
  expect(screen.queryByTestId("audio-containers")).toBeNull();

  const { fireEvent } = await import("@testing-library/svelte");
  const input = screen.getByTestId("asset-upload-input");
  const audioFile = new File([new Uint8Array([1, 2, 3])], "loop.wav", { type: "audio/wav" });
  await fireEvent.change(input, { target: { files: [audioFile] } });
  const select = await screen.findByTestId("audio-containers");
  expect(select.getAttribute("aria-haspopup")).toBe("listbox");
  const { selected, values } = await readOptions(select);
  expect(selected).toBe("both");
  expect(values).toEqual(["both", "ogg", "webm"]);

  // The default selection reaches the upload options.
  const { waitFor } = await import("@testing-library/svelte");
  await waitFor(() =>
    expect(start).toHaveBeenCalledWith(
      "w1",
      expect.anything(),
      expect.objectContaining({ audioContainers: "both" }),
    ),
  );
});

test("the upload result row follows the upload control and precedes the listing", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  vi.spyOn(api, "startChunkedUpload").mockResolvedValue({ id: "a1" } as never);
  render(AssetBrowser, {
    props: { mode: "manage" },
    context: setAppContextForTest(),
  });
  const empty = await screen.findByTestId("asset-browser-empty");
  const input = screen.getByTestId("asset-upload-input");
  await fireEvent.change(input, { target: { files: [new File([new Uint8Array([1])], "a.png", { type: "image/png" })] } });
  const queue = await screen.findByTestId("upload-queue");
  expect(input.compareDocumentPosition(queue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(queue.compareDocumentPosition(empty) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("renders the empty state when the world has no assets", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  render(AssetBrowser, {
    props: { mode: "manage" },
    context: setAppContextForTest(),
  });
  expect(await screen.findByTestId("asset-browser-empty")).toBeTruthy();
});

test("renders a thumb tile per queried asset", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({
    items: [
      {
        id: "a1",
        world_id: "w1",
        storage_key: "",
        original_name: "map.png",
        content_type: "image/webp",
        byte_size: 1,
        created_by: null,
        modified_at: 0,
        version: 1,
        folder_id: null,
        tags: [],
        derived_tags: ["image"],
      },
    ],
    next_cursor: null,
  } as never);
  render(AssetBrowser, {
    props: { mode: "manage" },
    context: setAppContextForTest(),
  });
  expect(await screen.findByTestId("asset-tile")).toBeTruthy();
});

test("dragging a tile onto a folder row files it there, and onto the all-assets row moves it to the root", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({
    items: [
      {
        id: "a1",
        world_id: "w1",
        storage_key: "",
        original_name: "map.png",
        content_type: "image/webp",
        byte_size: 1,
        created_by: null,
        modified_at: 0,
        version: 1,
        folder_id: "f1",
        tags: [],
        derived_tags: ["image"],
      },
    ],
    next_cursor: null,
  } as never);
  const patch = vi.spyOn(api, "patchAsset").mockResolvedValue({} as never);
  const notify = vi.fn(() => ({ dismiss() {} }));
  const store = new api.DocumentStore();
  store.seedDocuments([{ ...buildFolderDoc("w1", "maps", null), id: "f1" }]);
  // The folder tree is drawn only in the horizontal layout; the drop-down has no rows to drop on.
  assetLayoutPreference.set("horizontal");
  render(AssetBrowser, {
    props: { mode: "manage" },
    context: setAppContextForTest({ store, documents: store, notify }),
  });
  const tile = await screen.findByTestId("asset-tile");
  const rectAt = (top: number) => () => ({ left: 0, right: 100, top, bottom: top + 40, width: 100, height: 40, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  const all = screen.getByTestId("folder-node-all");
  all.getBoundingClientRect = rectAt(0);
  (screen.getByTestId("folder-node-f1").closest(".row") as HTMLElement).getBoundingClientRect = rectAt(100);

  await fireEvent.pointerDown(tile, { clientX: 500, clientY: 500 });
  await fireEvent(window, new PointerEvent("pointerup", { clientX: 50, clientY: 120 }));
  await waitFor(() => expect(patch).toHaveBeenCalledWith("a1", { folder_id: "f1" }));
  await waitFor(() => expect(notify).toHaveBeenLastCalledWith("assetBrowser.movedTo"));

  await fireEvent.pointerDown(tile, { clientX: 500, clientY: 500 });
  await fireEvent(window, new PointerEvent("pointerup", { clientX: 50, clientY: 20 }));
  await waitFor(() => expect(patch).toHaveBeenCalledWith("a1", { folder_id: null }));
  await waitFor(() => expect(notify).toHaveBeenLastCalledWith("assetBrowser.movedToTop"));
});

test("the preview pane closes from its close button and from Escape, clearing the selection", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [row("a1")], next_cursor: null } as never);
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  const tile = await screen.findByTestId("asset-tile");

  await fireEvent.click(tile);
  await screen.findByTestId("preview-pane");
  await fireEvent.click(screen.getByTestId("preview-close"));
  expect(screen.queryByTestId("preview-pane")).toBeNull();

  await fireEvent.click(tile);
  await screen.findByTestId("preview-pane");
  await fireEvent.keyDown(tile, { key: "Escape" });
  await waitFor(() => expect(screen.queryByTestId("preview-pane")).toBeNull());
});

test("filter changes map 1:1 onto queryAssets params, q vs nameRegex exclusive", async () => {
  const q = vi
    .spyOn(api, "queryAssets")
    .mockResolvedValue({ items: [], next_cursor: null } as never);
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  await screen.findByTestId("asset-browser-empty");

  const { fireEvent } = await import("@testing-library/svelte");
  await fireEvent.input(screen.getByTestId("filter-query"), { target: { value: "drag" } });
  await waitFor(() =>
    expect(q).toHaveBeenLastCalledWith(
      "w1",
      expect.objectContaining({ q: "drag", nameRegex: undefined }),
    ),
  );

  await fireEvent.click(screen.getByTestId("filter-regex-toggle"));
  await waitFor(() =>
    expect(q).toHaveBeenLastCalledWith(
      "w1",
      expect.objectContaining({ nameRegex: "drag", q: undefined }),
    ),
  );
});

/** A minimal listing row. */
function row(id: string) {
  return {
    id,
    world_id: "w1",
    storage_key: "",
    original_name: `${id}.png`,
    content_type: "image/webp",
    byte_size: 1,
    created_by: null,
    modified_at: 0,
    version: 1,
    folder_id: null,
    tags: [],
    derived_tags: [],
  };
}

/** Stubs the account's stored browser preferences and a three-asset listing. */
function stubPrefs(slice: Record<string, unknown>) {
  const library = [row("a1"), row("a2"), row("a3")];
  vi.spyOn(api, "queryAssets").mockImplementation(
    async (_world, q) =>
      ({
        items: q.ids ? library.filter((a) => q.ids?.includes(a.id)) : library,
        next_cursor: null,
      }) as never,
  );
  vi.spyOn(api, "getUiState").mockResolvedValue({
    global: { locale: "en", lastWorld: null },
    worlds: {},
    modules: { "asset-browser": slice },
  });
  return vi.spyOn(api, "putUiState").mockResolvedValue();
}

test("the favorites-only toggle narrows the rendered tiles to the stored favorites", async () => {
  stubPrefs({ favorites: ["a2"] });
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  await waitFor(() => expect(screen.getAllByTestId("asset-tile")).toHaveLength(3));
  await fireEvent.click(screen.getByTestId("filter-toggle"));
  await fireEvent.click(screen.getByTestId("filter-favorites"));
  await waitFor(() => expect(screen.getAllByTestId("asset-tile")).toHaveLength(1));
  expect(screen.getByTestId("asset-tile").getAttribute("title")).toBe("a2.png");
});

test("pressing a star stores the toggled favorites", async () => {
  const put = stubPrefs({ favorites: [] });
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  const stars = await screen.findAllByTestId("asset-favorite");
  await fireEvent.click(stars[0]);
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith({ modules: { "asset-browser": { favorites: ["a1"] } } }),
  );
  await waitFor(() =>
    expect(screen.getAllByTestId("asset-favorite")[0].getAttribute("aria-pressed")).toBe("true"),
  );
});

test("the stored list view renders rows, and the toggle swaps views keeping the selection", async () => {
  const put = stubPrefs({ viewMode: "list" });
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  const rows = await screen.findAllByTestId("asset-row");
  expect(rows).toHaveLength(3);
  expect(screen.queryByTestId("asset-tile")).toBeNull();
  await fireEvent.click(rows[1]);

  await fireEvent.click(screen.getByTestId("filter-toggle"));
  await fireEvent.click(screen.getByTestId("view-mode-grid"));
  const tiles = await screen.findAllByTestId("asset-tile");
  expect(tiles[1].getAttribute("aria-pressed")).toBe("true");
  expect(tiles[0].getAttribute("aria-pressed")).toBe("false");
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith({ modules: { "asset-browser": { viewMode: "grid" } } }),
  );
});

test("a star or a view chosen from outside shows in the open browser at once", async () => {
  const slice: Record<string, unknown> = { favorites: ["a2"] };
  const put = stubPrefs(slice);
  put.mockImplementation(async (patch) => {
    Object.assign(slice, (patch.modules as Record<string, object>)["asset-browser"]);
  });
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  await waitFor(() => expect(screen.getAllByTestId("asset-tile")).toHaveLength(3));
  await fireEvent.click(screen.getByTestId("filter-toggle"));
  await fireEvent.click(screen.getByTestId("filter-favorites"));
  await waitFor(() => expect(screen.getAllByTestId("asset-tile")).toHaveLength(1));

  await toggleFavorite("a3", true);
  await waitFor(() => expect(screen.getAllByTestId("asset-tile")).toHaveLength(2));
  await setViewMode("list");
  await waitFor(() => expect(screen.getAllByTestId("asset-row")).toHaveLength(2));
});

test("an asset notice refetches the listing", async () => {
  const q = vi
    .spyOn(api, "queryAssets")
    .mockResolvedValue({ items: [], next_cursor: null } as never);
  let notify: ((m: unknown) => void) | undefined;
  render(AssetBrowser, {
    props: { mode: "manage" },
    context: setAppContextForTest({
      onAssetChanged: (cb) => {
        notify = cb as (m: unknown) => void;
        return () => {};
      },
    }),
  });
  await screen.findByTestId("asset-browser-empty");
  const before = q.mock.calls.length;
  notify?.({ uuid: "a9", op: "created", version: 1 });
  await waitFor(() => expect(q.mock.calls.length).toBeGreaterThan(before));
});

test("a deleted file leaves the selection, so deleting the rest names only files that exist", async () => {
  stubPrefs({ favorites: [] });
  const deleteAssets = vi.fn(async () => {});
  let notice: ((m: unknown) => void) | undefined;
  render(AssetBrowser, {
    props: { mode: "manage" },
    context: setAppContextForTest({
      deleteAssets,
      onAssetChanged: (cb) => {
        notice = cb as (m: unknown) => void;
        return () => {};
      },
    }),
  });
  await waitFor(() => expect(screen.getAllByTestId("asset-tile")).toHaveLength(3));
  for (const tile of screen.getAllByTestId("asset-tile")) await fireEvent.click(tile, { ctrlKey: true });
  notice?.({ uuid: "a1", op: "deleted", version: 1 });
  await fireEvent.click(await screen.findByTestId("bulk-delete"));
  await fireEvent.click(screen.getByTestId("bulk-delete-confirm"));
  expect(deleteAssets).toHaveBeenCalledWith(["a2", "a3"], null);
});

test("favorites-only mode fetches just the favorites' ids, never the whole library", async () => {
  stubPrefs({ favorites: ["a2"] });
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  await waitFor(() => expect(screen.getAllByTestId("asset-tile")).toHaveLength(3));
  const query = vi.mocked(api.queryAssets);
  const before = query.mock.calls.length;
  await fireEvent.click(screen.getByTestId("filter-toggle"));
  await fireEvent.click(screen.getByTestId("filter-favorites"));
  await waitFor(() => expect(screen.getAllByTestId("asset-tile")).toHaveLength(1));
  const after = query.mock.calls.slice(before);
  expect(after).toHaveLength(1);
  expect(after[0][1]).toEqual(expect.objectContaining({ ids: ["a2"] }));
});

test("favorites-only mode with no favorites sends no request and shows the empty state", async () => {
  stubPrefs({ favorites: [] });
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  await waitFor(() => expect(screen.getAllByTestId("asset-tile")).toHaveLength(3));
  const query = vi.mocked(api.queryAssets);
  const before = query.mock.calls.length;
  await fireEvent.click(screen.getByTestId("filter-toggle"));
  await fireEvent.click(screen.getByTestId("filter-favorites"));
  await screen.findByTestId("asset-browser-empty");
  expect(query.mock.calls.length).toBe(before);
});

test("asset browser has exactly one primary button, the upload icon button", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  const { container } = render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  await screen.findByTestId("asset-browser-empty");
  const primary = container.querySelectorAll(".btn-primary");
  expect(primary).toHaveLength(1);
  expect(primary[0]?.contains(screen.getByTestId("asset-upload-input"))).toBe(true);
});

test("the controls are one row: search, Filters, then Upload and New folder as named icon buttons", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  await screen.findByTestId("asset-browser-empty");
  const row = screen.getByTestId("filter-query").closest(".filter-bar") as HTMLElement;
  for (const id of ["filter-toggle", "asset-upload-input", "asset-new-folder"]) expect(row.contains(screen.getByTestId(id)), id).toBe(true);
  expect(screen.getByTestId("asset-upload-input").getAttribute("aria-label")).toBe("assetBrowser.upload");
  const newFolder = screen.getByTestId("asset-new-folder");
  expect(newFolder.getAttribute("aria-label")).toBe("assetBrowser.newFolder");
  expect(newFolder.querySelector("svg")).not.toBeNull();
  expect(newFolder.textContent?.trim()).toBe("");
  // None of the filter groups is drawn until the popover opens.
  expect(screen.queryByTestId("filter-kind")).toBeNull();
});

test("pick mode draws neither the upload nor the new-folder button", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  render(AssetBrowser, { props: { mode: "pick" }, context: setAppContextForTest() });
  await screen.findByTestId("asset-browser-empty");
  expect(screen.queryByTestId("asset-upload-input")).toBeNull();
  expect(screen.queryByTestId("asset-new-folder")).toBeNull();
});

test("pick mode opened for PDFs queries only the pdf kind", async () => {
  const q = vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  render(AssetBrowser, { props: { mode: "pick", initialFilters: { kind: "pdf" } }, context: setAppContextForTest() });
  await screen.findByTestId("asset-browser-empty");
  expect(q.mock.calls[0][1]).toMatchObject({ kind: "pdf" });
});

test("a PDF or video pick offers no Kind filter, so only that kind can be listed", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  render(AssetBrowser, { props: { mode: "pick", initialFilters: { kind: "video" } }, context: setAppContextForTest() });
  await screen.findByTestId("asset-browser-empty");
  await fireEvent.click(screen.getByTestId("filter-toggle"));
  expect(screen.queryByTestId("filter-kind")).toBeNull();
  expect(screen.queryByTestId("filter-count")).toBeNull();
});

test("clearing the search in a PDF pick keeps the pdf kind", async () => {
  const q = vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  render(AssetBrowser, { props: { mode: "pick", initialFilters: { kind: "pdf" } }, context: setAppContextForTest() });
  await screen.findByTestId("asset-browser-empty");
  await fireEvent.input(screen.getByTestId("filter-query"), { target: { value: "zzz" } });
  await fireEvent.click(await screen.findByRole("button", { name: "assetBrowser.clearSearch" }));
  await waitFor(() => expect(q.mock.calls.at(-1)?.[1]).toMatchObject({ q: undefined }));
  expect(q.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(q.mock.calls.every((c) => (c[1] as { kind?: string }).kind === "pdf")).toBe(true);
});

test("changing kind inside the Filters popover filters the grid", async () => {
  const q = vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  await screen.findByTestId("asset-browser-empty");
  await fireEvent.click(screen.getByTestId("filter-toggle"));
  await pickOption(screen.getByTestId("filter-kind"), { value: "audio" });
  await waitFor(() => expect(q).toHaveBeenLastCalledWith("w1", expect.objectContaining({ kind: "audio" })));
  expect(screen.getByTestId("filter-count").textContent).toBe("1");
});

test("New folder asks for a name and creates the folder under the selected folder", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  const dispatchIntent = vi.fn();
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest({ dispatchIntent }) });
  await screen.findByTestId("asset-browser-empty");
  const prompt = vi.spyOn(await import("@shadowcat/ui-kit"), "promptDialog").mockResolvedValue("maps");
  await fireEvent.click(screen.getByTestId("asset-new-folder"));
  await waitFor(() => expect(dispatchIntent).toHaveBeenCalledTimes(1));
  expect(prompt).toHaveBeenCalled();
  const [ops] = dispatchIntent.mock.calls[0] as [{ op: string; doc: { name: string; doc_type: string; parent_id: string | null } }[]];
  expect(ops[0].op).toBe("create");
  expect(ops[0].doc).toMatchObject({ name: "maps", doc_type: "asset_folder", parent_id: null });
});

test("a cancelled New folder prompt creates nothing", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  const dispatchIntent = vi.fn();
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest({ dispatchIntent }) });
  await screen.findByTestId("asset-browser-empty");
  const ui = await import("@shadowcat/ui-kit");
  const prompt = vi.spyOn(ui, "promptDialog").mockResolvedValue(null);
  await fireEvent.click(screen.getByTestId("asset-new-folder"));
  await waitFor(() => expect(prompt).toHaveBeenCalled());
  expect(dispatchIntent).not.toHaveBeenCalled();
});

test("the grid star is a ghost button that reports its pressed state", async () => {
  stubPrefs({ favorites: ["a2"] });
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  const stars = await screen.findAllByTestId("asset-favorite");
  expect(stars[0].classList.contains("btn-ghost")).toBe(true);
  expect(stars[0].getAttribute("aria-pressed")).toBe("false");
  expect(stars[1].getAttribute("aria-pressed")).toBe("true");
});

test("the list star is a ghost button that reports its pressed state", async () => {
  stubPrefs({ viewMode: "list", favorites: ["a2"] });
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  const stars = await screen.findAllByTestId("asset-favorite");
  expect(stars[0].classList.contains("btn-ghost")).toBe(true);
  expect(stars[0].getAttribute("aria-pressed")).toBe("false");
  expect(stars[1].getAttribute("aria-pressed")).toBe("true");
});

test("pick view has exactly one primary button, the confirm", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  const { container } = render(AssetBrowser, { props: { mode: "pick" }, context: setAppContextForTest() });
  await screen.findByTestId("asset-browser-empty");
  const primary = container.querySelectorAll(".btn-primary");
  expect(primary).toHaveLength(1);
  expect(primary[0]).toBe(screen.getByTestId("pick-confirm"));
});

test("a selected grid tile draws a ring over the image that coexists with the focus ring", async () => {
  stubPrefs({});
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  const tiles = await screen.findAllByTestId("asset-tile");
  await fireEvent.click(tiles[0]);
  await waitFor(() => expect(screen.getAllByTestId("asset-tile")[0].getAttribute("aria-pressed")).toBe("true"));
  expect(screen.getAllByTestId("asset-tile")[1].getAttribute("aria-pressed")).toBe("false");
  // jsdom does not apply component styles, so the selection ring on the pressed state is read from the source.
  expect(gridSource).toMatch(/&\[aria-pressed="true"\]::after\s*\{[^}]*box-shadow:\s*inset 0 0 0 2px var\(--accent\)/);
  // The ring is not an outline: the focus ring owns the outline property.
  const pressedRule = gridSource.slice(gridSource.indexOf('&[aria-pressed="true"]::after'));
  expect(pressedRule.slice(0, pressedRule.indexOf("}"))).not.toContain("outline");
});

test("the stacked layouts size the listing row from the column's content, whose listing contributes only its two-row floor (tiles or list rows)", () => {
  // jsdom does not apply component styles, so the container rules and the listing floor are read from the source.
  const stacked = browserSource.slice(browserSource.indexOf("@container (max-width: 44rem)"), browserSource.indexOf("// The vertical layout's folder drop-down"));
  expect(stacked).not.toMatch(/minmax\(\s*[\d.]+rem/);
  expect(stacked.match(/\.content\s*\{([^}]*)\}/g)).toHaveLength(1);
  for (const rule of stacked.match(/\.content\s*\{[^}]*\}/g) ?? []) expect(rule).toContain("min-height: auto");
  const start = gridSource.indexOf(".grid-viewport {");
  const viewport = gridSource.slice(start, gridSource.indexOf("\n  }", start));
  expect(viewport).toMatch(/min-height:\s*calc\(2 \* #\{\$tile-min\}/);
  // Size containment keeps the listing's content out of the column's auto sizing, so only the floor counts.
  expect(viewport).toMatch(/contain:\s*size/);
  expect(gridSource).toMatch(/\$tile-min:\s*96px/);
  expect(gridSource).toContain("minmax($tile-min, 1fr)");
  // The list view contributes the same way: size containment on its viewport plus an inline two-row floor.
  const listStart = listSource.indexOf(".list-viewport {");
  expect(listSource.slice(listStart, listSource.indexOf("\n  }", listStart))).toMatch(/contain:\s*size/);
  expect(listSource).toMatch(/style:min-height="\{MIN_VISIBLE_ROWS \* ROW_HEIGHT\}px"/);
  expect(listSource).toMatch(/MIN_VISIBLE_ROWS\s*=\s*2\b/);
});

test("the narrow layout fills the panel with the listing until a preview opens, and takes the content height only then", () => {
  // jsdom does not apply component styles, so the container rules are read from the source.
  const narrow = browserSource.slice(browserSource.indexOf("@container (max-width: 44rem)"), browserSource.indexOf("// The vertical layout's folder drop-down"));
  const base = narrow.match(/\n {4}\.layout \{([^}]*)\}/)?.[1] ?? "";
  expect(base).toMatch(/grid-template-rows:\s*1fr auto;/);
  expect(base).not.toMatch(/height:\s*auto/);
  const withPreview = narrow.match(/\.layout\.has-preview \{([^}]*)\}/)?.[1] ?? "";
  expect(withPreview).toMatch(/height:\s*auto;/);
  expect(withPreview).toMatch(/grid-template-rows:\s*auto auto;/);
  expect(browserSource).toContain('<div class="layout" class:has-preview={previewAsset}>');
});

test("a focused grid tile draws an outline ring distinct from the selection box shadow", () => {
  expect(gridSource).toMatch(/&:focus-visible\s*\{\s*outline:\s*2px solid var\(--text-primary\)/);
});

test("a search with no match shows the empty state with a Clear search button that restores the listing", async () => {
  const library = [row("a1"), row("a2"), row("a3")];
  vi.spyOn(api, "queryAssets").mockImplementation(
    async (_world, q) => ({ items: q.q ? [] : library, next_cursor: null }) as never,
  );
  vi.spyOn(api, "getUiState").mockResolvedValue({
    global: { locale: "en", lastWorld: null },
    worlds: {},
    modules: {},
  });
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  await waitFor(() => expect(screen.getAllByTestId("asset-tile")).toHaveLength(3));
  expect(screen.queryByRole("button", { name: "assetBrowser.clearSearch" })).toBeNull();
  await fireEvent.input(screen.getByTestId("filter-query"), { target: { value: "zzz" } });
  const empty = await screen.findByTestId("asset-browser-empty");
  expect(empty.querySelector("svg")).not.toBeNull();
  await fireEvent.click(screen.getByRole("button", { name: "assetBrowser.clearSearch" }));
  expect((screen.getByTestId("filter-query") as HTMLInputElement).value).toBe("");
  await waitFor(() => expect(screen.getAllByTestId("asset-tile")).toHaveLength(3));
  expect(vi.mocked(api.queryAssets).mock.calls.at(-1)?.[1]).toMatchObject({ sort: "modified", dir: "desc" });
});

test("an empty library with no search or filter draws no Clear search button", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  await screen.findByTestId("asset-browser-empty");
  expect(screen.queryByRole("button", { name: "assetBrowser.clearSearch" })).toBeNull();
});

/** Stubs the box every element measures as; the browser reads its own height from it.
 * @param width - The client width every element reports.
 * @param height - The client height every element reports.
 * @example
 * ```ts
 * stubBoxSize(1000, 600);
 * ```
 */
function stubBoxSize(width: number, height: number): void {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(height);
}

test("sends the default sort and direction in the first listing request", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  await screen.findByTestId("asset-browser-empty");
  expect(vi.mocked(api.queryAssets).mock.calls[0][1]).toMatchObject({ sort: "modified", dir: "desc" });
});

test("keeps the search, Filters and folder rows in the pinned region, outside the scrolling body", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [row("a1")], next_cursor: null } as never);
  stubBoxSize(834, 1194);
  assetLayoutPreference.set("vertical");
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  await screen.findByTestId("asset-tile");
  const pinned = screen.getByTestId("asset-browser-pinned");
  const body = screen.getByTestId("asset-browser-body");
  for (const id of ["filter-query", "filter-toggle", "asset-browser-folders"]) {
    expect(pinned.contains(screen.getByTestId(id)), id).toBe(true);
    expect(body.contains(screen.getByTestId(id)), id).toBe(false);
  }
  expect(body.contains(pinned)).toBe(false);
  expect(pinned.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("caps the preview picture at a third of the browser's height", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [row("a1")], next_cursor: null } as never);
  assetLayoutPreference.set("vertical");
  const heights: Record<number, string> = { 600: "200px", 450: "150px" };
  for (const [height, cap] of Object.entries(heights)) {
    vi.restoreAllMocks();
    vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [row("a1")], next_cursor: null } as never);
    stubBoxSize(834, Number(height));
    const { unmount } = render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
    await fireEvent.click(await screen.findByTestId("asset-tile"));
    const picture = await screen.findByTestId("preview-picture");
    await waitFor(() => expect(picture.style.maxHeight).toBe(cap));
    unmount();
  }
});
