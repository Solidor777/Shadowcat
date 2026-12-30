import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { test, expect, vi, beforeEach } from "vitest";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import * as api from "@shadowcat/core";
import PreviewPane from "./PreviewPane.svelte";
import { en } from "../../../client/ui-kit/src/locales/en";
import type { Asset } from "@shadowcat/types";

beforeEach(() => vi.restoreAllMocks());

function asset(over: Record<string, unknown> = {}): Asset {
  return {
    id: "a1",
    world_id: "w1",
    storage_key: "",
    original_name: "map.png",
    content_type: "image/webp",
    byte_size: 10,
    created_by: null,
    modified_at: 0,
    version: 3,
    folder_id: null,
    tags: ["hero"],
    derived_tags: ["image", "webp"],
    width: 32,
    height: 32,
    has_alpha: false,
    animated: false,
    original_content_type: "image/png",
    original_byte_size: 20,
    original_retained: true,
    conversion_note: null,
    ...over,
  } as unknown as Asset;
}

function pane(a: Asset, onChanged = vi.fn(), over: Parameters<typeof setAppContextForTest>[0] = {}) {
  render(PreviewPane, {
    props: { asset: a, mutable: true, onChanged },
    context: setAppContextForTest(over),
  });
  return onChanged;
}

test("the pane scrolls itself into view when it opens", () => {
  const scrolled: { el: Element; options: unknown }[] = [];
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element, options?: boolean | ScrollIntoViewOptions) {
    scrolled.push({ el: this, options });
  });
  pane(asset());
  expect(scrolled).toEqual([{ el: screen.getByTestId("preview-pane"), options: { block: "start" } }]);
});

test("the rename control draws an svg icon and keeps its title", () => {
  pane(asset());
  const rename = screen.getByTestId("preview-rename");
  expect(rename.querySelector("svg")).not.toBeNull();
  expect(rename.textContent?.trim()).toBe("");
  expect(rename.getAttribute("title")).toBe("assetBrowser.rename");
});

test("the audio preview's play control draws an svg icon and keeps its accessible name", () => {
  pane(asset({ content_type: "audio/ogg", duration_ms: 1000 }));
  const play = screen.getByTestId("preview-audio-play");
  expect(play.querySelector("svg")).not.toBeNull();
  expect(play.textContent?.trim()).toBe("");
  expect(play.getAttribute("aria-label")).toBe("assetBrowser.previewAudioPlay");
});

test("adding a tag patches the FULL replacement explicit set", async () => {
  const patch = vi.spyOn(api, "patchAsset").mockResolvedValue(asset() as never);
  pane(asset());
  const input = screen.getByTestId("preview-tag-input");
  await fireEvent.input(input, { target: { value: "boss" } });
  await fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(patch).toHaveBeenCalledWith("a1", { tags: ["hero", "boss"] }));
});

test("a typed tag is added on Escape", async () => {
  const patch = vi.spyOn(api, "patchAsset").mockResolvedValue(asset() as never);
  pane(asset());
  const input = screen.getByTestId("preview-tag-input");
  await fireEvent.input(input, { target: { value: "boss" } });
  await fireEvent.keyDown(input, { key: "Escape" });
  await waitFor(() => expect(patch).toHaveBeenCalledWith("a1", { tags: ["hero", "boss"] }));
});

test("removing a tag patches the remaining set; derived tags carry no remover", async () => {
  const patch = vi.spyOn(api, "patchAsset").mockResolvedValue(asset() as never);
  pane(asset());
  await fireEvent.click(screen.getByTestId("preview-tag-remove-hero"));
  await waitFor(() => expect(patch).toHaveBeenCalledWith("a1", { tags: [] }));
  expect(screen.queryByTestId("preview-tag-remove-image")).toBeNull();
  expect(screen.getByTestId("preview-derived-image")).toBeTruthy();
});

/** Renders the pane with the real English strings so button and line text can be asserted. */
function englishPane(a: Asset) {
  const t = (key: string, params?: Record<string, string | number>) =>
    String(en[key] ?? key).replace(/\{(\w+)\}/g, (_: string, k: string) => String(params?.[k] ?? ""));
  render(PreviewPane, {
    props: { asset: a, mutable: true, onChanged: vi.fn() },
    context: setAppContextForTest({ t }),
  });
}

test("the original line names the format and size; the action buttons use the short words", () => {
  englishPane(asset({ original_content_type: "image/png", original_byte_size: 30310 }));
  expect(screen.getByText("Original: PNG, 29.6 KiB")).toBeTruthy();
  expect(screen.getByTestId("preview-reconvert").textContent?.trim()).toBe("Reimport");
  expect(screen.getByTestId("preview-replace").closest("label")?.textContent?.trim()).toBe(
    "Reimport from…",
  );
  expect(screen.getByTestId("pair-sheet").textContent?.trim()).toBe("Sprites");
  expect(en["assetBrowser.reconverting"]).toBe("Reimporting {name}");
});

test("original affordances render only when the original is retained", () => {
  pane(asset());
  expect(screen.getByTestId("preview-download-original")).toBeTruthy();
  expect(
    (screen.getByTestId("preview-reconvert") as HTMLButtonElement).disabled,
  ).toBe(false);
});

test("without a retained original there is no download link and reconvert is disabled", () => {
  pane(asset({ original_retained: false }));
  expect(screen.queryByTestId("preview-download-original")).toBeNull();
  expect(
    (screen.getByTestId("preview-reconvert") as HTMLButtonElement).disabled,
  ).toBe(true);
});

test("a sound can be reimported although it has no retained original", () => {
  pane(asset({ content_type: "audio/wav", original_retained: false }));
  expect(
    (screen.getByTestId("preview-reconvert") as HTMLButtonElement).disabled,
  ).toBe(false);
});

/** A recording `notifyProgress` seam for the reconvert tests. */
function progressSeam() {
  const events: string[] = [];
  const notifyProgress = vi.fn((message: string, progress: { value: number | null; max: number }) => {
    events.push(`push ${message} ${progress.value}`);
    return { id: "p", update: () => {}, dismiss: () => events.push("dismiss") };
  });
  return { events, notifyProgress };
}

test("reconvert shows an indeterminate progress notification for the awaited call, then dismisses it", async () => {
  const { events, notifyProgress } = progressSeam();
  let release: () => void = () => {};
  vi.spyOn(api, "reconvertAsset").mockImplementation(
    () =>
      new Promise((resolve) => {
        release = () => resolve(asset() as never);
      }),
  );
  render(PreviewPane, {
    props: { asset: asset(), mutable: true, onChanged: vi.fn() },
    context: setAppContextForTest({ notifyProgress }),
  });
  await fireEvent.click(screen.getByTestId("preview-reconvert"));
  await waitFor(() => expect(events).toEqual(["push assetBrowser.reconverting null"]));
  release();
  await waitFor(() => expect(events).toEqual(["push assetBrowser.reconverting null", "dismiss"]));
});

test("a rejected reconvert still dismisses the progress notification and reports the error", async () => {
  const { events, notifyProgress } = progressSeam();
  const notify = vi.fn(() => ({ dismiss() {} }));
  vi.spyOn(api, "reconvertAsset").mockRejectedValue(new Error("boom"));
  render(PreviewPane, {
    props: { asset: asset(), mutable: true, onChanged: vi.fn() },
    context: setAppContextForTest({ notifyProgress, notify }),
  });
  await fireEvent.click(screen.getByTestId("preview-reconvert"));
  await waitFor(() => expect(events).toContain("dismiss"));
  expect(notify).toHaveBeenCalledTimes(1);
});

test("a tag edit shows no progress notification", async () => {
  const { notifyProgress } = progressSeam();
  vi.spyOn(api, "patchAsset").mockResolvedValue(asset() as never);
  render(PreviewPane, {
    props: { asset: asset(), mutable: true, onChanged: vi.fn() },
    context: setAppContextForTest({ notifyProgress }),
  });
  await fireEvent.click(screen.getByTestId("preview-tag-remove-hero"));
  await waitFor(() => expect(api.patchAsset).toHaveBeenCalled());
  expect(notifyProgress).not.toHaveBeenCalled();
});

test("delete asks for confirmation before deleting the asset under its name", async () => {
  const del = vi.fn(() => Promise.resolve());
  const changed = pane(asset(), vi.fn(), { deleteAssets: del });
  await fireEvent.click(screen.getByTestId("preview-delete"));
  expect(del).not.toHaveBeenCalled();
  await fireEvent.click(screen.getByTestId("preview-delete-confirm"));
  await waitFor(() => expect(del).toHaveBeenCalledWith(["a1"], "map.png"));
  expect(changed).toHaveBeenCalled();
});

test("rename patches the display name", async () => {
  const patch = vi.spyOn(api, "patchAsset").mockResolvedValue(asset() as never);
  pane(asset());
  await fireEvent.click(screen.getByTestId("preview-rename"));
  const input = screen.getByTestId("preview-rename-input");
  await fireEvent.input(input, { target: { value: "dragon.png" } });
  await fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(patch).toHaveBeenCalledWith("a1", { name: "dragon.png" }));
});

test("replace swaps bytes behind the stable uuid via replaceAsset", async () => {
  const rep = vi.spyOn(api, "replaceAsset").mockResolvedValue(asset() as never);
  const changed = pane(asset());
  const file = new File([new Uint8Array([9])], "new.png", { type: "image/png" });
  await fireEvent.change(screen.getByTestId("preview-replace"), { target: { files: [file] } });
  await waitFor(() => expect(rep).toHaveBeenCalledWith("a1", file));
  expect(changed).toHaveBeenCalled();
});

test("an audio asset renders the inline play button and duration; an image renders the img", async () => {
  const playOneShot = vi.fn();
  const first = render(PreviewPane, {
    props: {
      asset: asset({ id: "a9", content_type: "audio/wav", original_name: "loop.wav", duration_ms: 2_500n }),
      mutable: true,
      onChanged: vi.fn(),
    },
    context: setAppContextForTest({
      audio: {
        channels: { master: { gain: 1, muted: false } },
        setChannel: () => {},
        unlock: async () => {},
        duck: { addSource: () => ({ set: () => {} }), removeSource: () => {}, gain: 1, depth: 0.7, setDepth: () => {} },
        playOneShot,
        serverNow: () => 0,
        transport: () => {},
      } as never,
    }),
  });
  expect(screen.getByTestId("preview-audio")).toBeTruthy();
  expect(screen.getByText("2.5s")).toBeTruthy();
  expect(screen.getByTestId("preview-audio-play").getAttribute("aria-label")).toBeTruthy();
  await fireEvent.click(screen.getByTestId("preview-audio-play"));
  expect(playOneShot).toHaveBeenCalledWith("a9", { preview: true });
  first.unmount();

  const { unmount } = render(PreviewPane, {
    props: { asset: asset({ id: "a2", content_type: "image/webp" }), mutable: true, onChanged: vi.fn() },
    context: setAppContextForTest(),
  });
  expect(screen.getAllByTestId("preview-pane").length).toBeGreaterThan(0);
  expect(screen.queryByTestId("preview-audio-play")).toBeNull();
  unmount();
});

test("preview pane's delete button is the danger outline", () => {
  pane(asset());
  expect(screen.getByTestId("preview-delete").classList.contains("btn-danger")).toBe(true);
});

test("preview pane's tag remove and rename buttons are ghost buttons", () => {
  pane(asset());
  expect(screen.getByTestId("preview-tag-remove-hero").classList.contains("btn-ghost")).toBe(true);
  expect(screen.getByTestId("preview-rename").classList.contains("btn-ghost")).toBe(true);
});

test("the close button draws an icon, has an accessible name and calls onClose", async () => {
  const onClose = vi.fn();
  render(PreviewPane, { props: { asset: asset(), mutable: true, onChanged: vi.fn(), onClose }, context: setAppContextForTest() });
  const close = screen.getByTestId("preview-close");
  expect(close.querySelector("svg")).not.toBeNull();
  expect(close.getAttribute("aria-label")).toBe("assetBrowser.closePreview");
  await fireEvent.click(close);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("Escape inside the pane calls onClose; Escape from outside the browser does not", async () => {
  const onClose = vi.fn();
  const { container } = render(PreviewPane, { props: { asset: asset(), mutable: true, onChanged: vi.fn(), onClose }, context: setAppContextForTest() });
  await fireEvent.keyDown(document.body, { key: "Escape" });
  expect(onClose).not.toHaveBeenCalled();
  await fireEvent.keyDown(container.querySelector("[data-testid=preview-pane]")!, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("Escape from an element that holds the browser closes the pane; from a sibling element does not", async () => {
  const onClose = vi.fn();
  const host = document.createElement("div");
  const browser = document.createElement("div");
  browser.dataset.testid = "asset-browser";
  const sibling = document.createElement("div");
  host.append(browser, sibling);
  document.body.append(host);
  try {
    render(PreviewPane, { target: browser, props: { asset: asset(), mutable: true, onChanged: vi.fn(), onClose }, context: setAppContextForTest() });
    await fireEvent.keyDown(sibling, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    await fireEvent.keyDown(host, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  } finally {
    host.remove();
  }
});

test("a rejected reconvert reports its failure as an error notice", async () => {
  const notify = vi.fn(() => ({ dismiss() {} }));
  vi.spyOn(api, "reconvertAsset").mockRejectedValue(new Error("boom"));
  render(PreviewPane, {
    props: { asset: asset(), mutable: true, onChanged: vi.fn() },
    context: setAppContextForTest({ notify }),
  });
  await fireEvent.click(screen.getByTestId("preview-reconvert"));
  await waitFor(() => expect(notify).toHaveBeenCalled());
  expect((notify.mock.calls[0] as unknown[])[1]).toBe("error");
});

test("a failed tag edit posts an error notice", async () => {
  const notify = vi.fn(() => ({ dismiss() {} }));
  vi.spyOn(api, "patchAsset").mockRejectedValue(new Error("boom"));
  render(PreviewPane, {
    props: { asset: asset(), mutable: true, onChanged: vi.fn() },
    context: setAppContextForTest({ notify }),
  });
  await fireEvent.click(screen.getByTestId("preview-tag-remove-hero"));
  await waitFor(() => expect(notify).toHaveBeenCalled());
  expect((notify.mock.calls[0] as unknown[])[1]).toBe("error");
});

test("a failed delete posts an error notice", async () => {
  const notify = vi.fn(() => ({ dismiss() {} }));
  const deleteAssets = vi.fn(() => Promise.reject(new Error("boom")));
  render(PreviewPane, {
    props: { asset: asset(), mutable: true, onChanged: vi.fn() },
    context: setAppContextForTest({ notify, deleteAssets }),
  });
  await fireEvent.click(screen.getByTestId("preview-delete"));
  await fireEvent.click(screen.getByTestId("preview-delete-confirm"));
  await waitFor(() => expect(notify).toHaveBeenCalled());
  expect((notify.mock.calls[0] as unknown[])[1]).toBe("error");
});

test("applies pictureMaxHeight with object-fit contain", () => {
  render(PreviewPane, {
    props: { asset: asset(), mutable: true, onChanged: vi.fn(), pictureMaxHeight: 150 },
    context: setAppContextForTest(),
  });
  const picture = screen.getByTestId("preview-picture");
  expect(picture.style.maxHeight).toBe("150px");
  expect(picture.style.objectFit).toBe("contain");
});
