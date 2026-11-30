import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest, pickOption } from "@shadowcat/ui-kit/test";
import { DocumentStore } from "@shadowcat/core";
import ActorsPanel from "./ActorsPanel.svelte";

// Suppress listAssets fetch: EmissionEditor calls listAssets in an effect, which would hit the
// network in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return { ...actual, listAssets: vi.fn().mockResolvedValue([]) };
});

describe("ActorsPanel — create form bars and nameplate", () => {
  it("create carries the form's bars and nameplate mode, and omits both when untouched", async () => {
    const dispatchIntent = vi.fn();
    const { listAssets } = await import("@shadowcat/core");
    vi.mocked(listAssets).mockResolvedValue([
      { id: "asset-1", world_id: "w1", original_name: "hero.png", content_type: "image/png" } as never,
    ]);
    const pickAsset = vi.fn().mockResolvedValue("asset-1");
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent, pickAsset: pickAsset as never, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });
    await fireEvent.input(screen.getByPlaceholderText("actors.name"), { target: { value: "Wraith" } });
    await fireEvent.click(screen.getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalled());
    await fireEvent.click(screen.getByText("actors.create"));
    const untouched = dispatchIntent.mock.calls[0][0][0].doc.engine;
    expect("bars" in untouched).toBe(false);
    expect("nameplate_mode" in untouched).toBe(false);

    await fireEvent.input(screen.getByPlaceholderText("actors.name"), { target: { value: "Wraith" } });
    await fireEvent.click(screen.getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalledTimes(2));
    await fireEvent.click(screen.getByTestId("bar-add"));
    await pickOption(screen.getByTestId("create-nameplate-mode"), "actors.barMode.always");
    await fireEvent.click(screen.getByText("actors.create"));
    expect(dispatchIntent.mock.calls[1][0][0].doc.engine).toMatchObject({
      bars: [{ label: "actors.barDefaultLabel", current: 0, max: 1, color: "#cc2222", mode: "hover" }],
      nameplate_mode: "always",
    });
  });
});
