import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { test, expect, vi, beforeEach } from "vitest";
import { DocumentStore, AssetResolver } from "@shadowcat/core";
import { SceneInteractionBridge } from "@shadowcat/ui-kit";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { ToolController } from "./controller.svelte";
import * as api from "@shadowcat/core";
import AssetPicker from "./AssetPicker.svelte";

beforeEach(() => vi.restoreAllMocks());

function makeController(): ToolController {
  return new ToolController({
    scene: new SceneInteractionBridge(),
    dispatchIntent: () => {},
    documents: new DocumentStore(),
    assets: new AssetResolver(),
    world: "w1",
    role: "gm",
    sendPing: () => {}, t: (k) => k,
  });
}

const asset = (id: string, content_type: string, name: string): unknown => ({
  id, world_id: "w1", storage_key: "", original_name: name, content_type, byte_size: 1, created_by: "u", modified_at: 0, version: 1,
});

test("lists image assets and selecting one sets the controller's selectedAsset", async () => {
  vi.spyOn(api, "listAssets").mockResolvedValue([
    asset("img-1", "image/png", "goblin.png"),
    asset("doc-1", "application/pdf", "rules.pdf"), // non-image, filtered out
  ] as never);
  const controller = makeController();
  render(AssetPicker, { props: { controller }, context: setAppContextForTest({ role: "gm", world: "w1" }) });

  const tiles = await screen.findAllByTestId("picker-asset");
  expect(tiles).toHaveLength(1); // only the image asset is placeable
  await fireEvent.click(tiles[0]);
  expect(controller.selectedAsset).toBe("img-1");
  expect(tiles[0].getAttribute("aria-pressed")).toBe("true");
});

test("the browse affordance opens pick mode and applies the choice", async () => {
  vi.spyOn(api, "listAssets").mockResolvedValue([] as never);
  const pickAsset = vi.fn().mockResolvedValue("picked-1");
  const controller = makeController();
  render(AssetPicker, {
    props: { controller },
    context: setAppContextForTest({ role: "gm", world: "w1", pickAsset: pickAsset as never }),
  });
  await fireEvent.click(screen.getByTestId("picker-browse"));
  expect(pickAsset).toHaveBeenCalledWith({ kind: "image" });
  await waitFor(() => expect(controller.selectedAsset).toBe("picked-1"));
});

test("a failed asset listing names the reason", async () => {
  vi.spyOn(api, "listAssets").mockRejectedValue(new Error("Request refused"));
  render(AssetPicker, {
    props: { controller: makeController() },
    context: setAppContextForTest({ role: "gm", world: "w1", t: (k, p) => (p?.message === undefined ? k : `${k}:${p.message}`) }),
  });
  expect(await screen.findByText("assets.error:Request refused")).toBeTruthy();
});
