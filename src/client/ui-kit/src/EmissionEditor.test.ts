import { describe, it, expect, vi, type Mock } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "./__fixtures__/appContextTest";
import { readOptions } from "./__fixtures__/selectFixture";
import type { AuraEmission, SoundEmission, VfxEmission } from "@shadowcat/core";
import EmissionEditor from "./EmissionEditor.svelte";
import { en } from "./locales/en";

// Suppress listAssets fetch: the component's $effect calls listAssets, which hits /api/... in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAssets: vi.fn().mockResolvedValue([]),
  };
});

/** What the last call's change makes of a stored emission.
 * @param spy The callback spy.
 * @param stored The stored emission.
 * @returns The changed emission.
 * @example
 * ```
 * written(onAura, null);
 * ```
 */
function written<T>(spy: Mock, stored: T): T {
  return (spy.mock.lastCall![1] as (now: T) => T)(stored);
}

/** Types into a field and leaves it.
 * @param field The input.
 * @param value The text typed.
 * @example
 * ```
 * await typeAndLeave(input, "5");
 * ```
 */
async function typeAndLeave(field: Element, value: string): Promise<void> {
  await fireEvent.input(field, { target: { value } });
  await fireEvent.blur(field);
}

describe("EmissionEditor", () => {
  it("toggles aura on with a default payload and off to null", async () => {
    const onAura = vi.fn();
    const { rerender } = render(EmissionEditor, {
      context: setAppContextForTest({}),
      props: { target: "t1", aura: null, sound: null, vfx: null, onAura, onSound: vi.fn(), onVfx: vi.fn() },
    });
    await fireEvent.click(screen.getByLabelText("actors.aura"));
    expect(written(onAura, null)).toEqual({ color: "#ffcc66", opacity: 0.4, radius: 2, enabled: true });

    const aura: AuraEmission = { color: "#111111", opacity: 0.5, radius: 3, enabled: true };
    await rerender({ target: "t1", aura, sound: null, vfx: null, onAura, onSound: vi.fn(), onVfx: vi.fn() });
    await fireEvent.click(screen.getByLabelText("actors.aura"));
    expect(written(onAura, aura)).toBeNull();
  });

  it("labels the sound radius field with a text the catalog has", () => {
    const sound: SoundEmission = { asset: "", radius: 5, volume: 0.8, loop: true, enabled: true };
    render(EmissionEditor, {
      context: setAppContextForTest({}),
      props: { target: "t1", aura: null, sound, vfx: null, onAura: vi.fn(), onSound: vi.fn(), onVfx: vi.fn() },
    });
    const label = screen.getByLabelText("actors.soundRadius").closest("label")!;
    expect(Object.keys(en)).toContain(label.textContent!.trim());
  });

  it("toggles sound on with a default payload and off to null", async () => {
    const onSound = vi.fn();
    render(EmissionEditor, {
      context: setAppContextForTest({}),
      props: { target: "t1", aura: null, sound: null, vfx: null, onAura: vi.fn(), onSound, onVfx: vi.fn() },
    });
    await fireEvent.click(screen.getByLabelText("actors.sound"));
    expect(written(onSound, null)).toEqual({ asset: "", radius: 5, volume: 0.8, loop: true, enabled: true });
  });

  it("toggles vfx on with a default payload and off to null", async () => {
    const onVfx = vi.fn();
    render(EmissionEditor, {
      context: setAppContextForTest({}),
      props: { target: "t1", aura: null, sound: null, vfx: null, onAura: vi.fn(), onSound: vi.fn(), onVfx },
    });
    await fireEvent.click(screen.getByLabelText("actors.vfx"));
    expect(written(onVfx, null)).toEqual({ asset: "", anchor: "token", loop: true, enabled: true });
  });

  it("emits the replacement payload on a field edit", async () => {
    const onAura = vi.fn();
    const aura: AuraEmission = { color: "#ffcc66", opacity: 0.4, radius: 2, enabled: true };
    render(EmissionEditor, {
      context: setAppContextForTest({}),
      props: { target: "t1", aura, sound: null, vfx: null, onAura, onSound: vi.fn(), onVfx: vi.fn() },
    });
    const radius = screen.getByLabelText("actors.auraRadius");
    await fireEvent.input(radius, { target: { value: "4" } });
    await typeAndLeave(radius, "5");
    expect(onAura).toHaveBeenCalledTimes(1);
    expect(onAura.mock.calls[0][0]).toBe("t1");
    expect(written(onAura, aura)).toEqual({ ...aura, radius: 5 });
  });

  it("edits a field on an already-toggled-on sound emission", async () => {
    const onSound = vi.fn();
    const sound: SoundEmission = { asset: "", radius: 5, volume: 0.8, loop: true, enabled: true };
    render(EmissionEditor, {
      context: setAppContextForTest({}),
      props: { target: "t1", aura: null, sound, vfx: null, onAura: vi.fn(), onSound, onVfx: vi.fn() },
    });
    const volume = screen.getByLabelText("actors.emissionVolume");
    await fireEvent.input(volume, { target: { value: "2" } });
    await typeAndLeave(volume, "20");
    expect(onSound).toHaveBeenCalledTimes(1);
    expect(written(onSound, sound)).toEqual({ ...sound, volume: 0.2 });
  });

  it("a picked colour is committed once", async () => {
    const onAura = vi.fn();
    const aura: AuraEmission = { color: "#ffcc66", opacity: 0.4, radius: 2, enabled: true };
    render(EmissionEditor, {
      context: setAppContextForTest({}),
      props: { target: "t1", aura, sound: null, vfx: null, onAura, onSound: vi.fn(), onVfx: vi.fn() },
    });
    const color = screen.getByLabelText("actors.auraColor");
    await fireEvent.input(color, { target: { value: "#00ff00" } });
    await fireEvent.change(color);
    await fireEvent.blur(color);
    expect(onAura).toHaveBeenCalledTimes(1);
    expect(written(onAura, aura)).toEqual({ ...aura, color: "#00ff00" });
  });

  it("shows the sound volume with a percent unit", () => {
    const sound: SoundEmission = { asset: "", radius: 5, volume: 0.8, loop: true, enabled: true };
    render(EmissionEditor, {
      context: setAppContextForTest({}),
      props: { target: "t1", aura: null, sound, vfx: null, onAura: vi.fn(), onSound: vi.fn(), onVfx: vi.fn() },
    });
    expect((screen.getByLabelText("actors.emissionVolume") as HTMLInputElement).value).toBe("80");
    expect(screen.getByTestId("emission-volume-unit").textContent).toBe("%");
  });

  it("edits a field on an already-toggled-on vfx emission", async () => {
    const onVfx = vi.fn();
    const vfx: VfxEmission = { asset: "", anchor: "token", loop: true, enabled: true };
    render(EmissionEditor, {
      context: setAppContextForTest({}),
      props: { target: "t1", aura: null, sound: null, vfx, onAura: vi.fn(), onSound: vi.fn(), onVfx },
    });
    await fireEvent.click(screen.getByLabelText("actors.vfxLoop"));
    expect(written(onVfx, vfx)).toEqual({ ...vfx, loop: false });
  });

  it("disables every toggle and field control when disabled is true", () => {
    const aura: AuraEmission = { color: "#ffcc66", opacity: 0.4, radius: 2, enabled: true };
    render(EmissionEditor, {
      context: setAppContextForTest({}),
      props: { target: "t1", aura, sound: null, vfx: null, onAura: vi.fn(), onSound: vi.fn(), onVfx: vi.fn(), disabled: true },
    });
    expect((screen.getByLabelText("actors.aura") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("actors.sound") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("actors.vfx") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("actors.auraColor") as HTMLInputElement).disabled).toBe(true);
  });

  it("narrows the VFX asset options to vfx-tagged assets when the VFX-only filter is checked", async () => {
    const { listAssets, AssetResolver } = await import("@shadowcat/core");
    const img = (id: string, tags: string[]) => ({
      id, world_id: "w1", original_name: `${id}.webp`, content_type: "image/webp", byte_size: 1n,
      created_by: null, modified_at: 0n, storage_key: `w1/${id}`, version: 1n, folder_id: null,
      tags, derived_tags: [], width: null, height: null, has_alpha: false, animated: true,
      original_content_type: "image/webp", original_byte_size: 1n, original_retained: false,
      conversion_note: null, duration_ms: null, sample_rate: null, loudness_gain_db: null, sheet: null,
    });
    vi.mocked(listAssets).mockResolvedValue([img("tagged", ["vfx"]), img("untagged", [])]);
    const vfx: VfxEmission = { asset: "", anchor: "token", loop: true, enabled: true };
    render(EmissionEditor, {
      context: setAppContextForTest({ assets: new AssetResolver() }),
      props: { target: "t1", aura: null, sound: null, vfx, onAura: vi.fn(), onSound: vi.fn(), onVfx: vi.fn() },
    });
    const select = await screen.findByLabelText(/^actors\.vfxAsset(: .*)?$/);
    expect(select.getAttribute("aria-haspopup")).toBe("listbox");
    await vi.waitFor(async () => expect((await readOptions(select)).labels).toHaveLength(3)); // — placeholder + both assets
    await fireEvent.click(screen.getByLabelText("actors.vfxOnlyFilter"));
    await vi.waitFor(async () => expect((await readOptions(select)).labels).toHaveLength(2)); // placeholder + tagged only
    const names = (await readOptions(select)).labels;
    expect(names).toContain("tagged.webp");
    expect(names).not.toContain("untagged.webp");
  });

  it("renders the preview image only once an asset is picked", async () => {
    const vfx: VfxEmission = { asset: "fx1", anchor: "token", loop: true, enabled: true };
    const { container, rerender } = render(EmissionEditor, {
      context: setAppContextForTest({}),
      props: { target: "t1", aura: null, sound: null, vfx, onAura: vi.fn(), onSound: vi.fn(), onVfx: vi.fn() },
    });
    const preview = container.querySelector("[data-testid='vfx-preview']") as HTMLImageElement;
    expect(preview).not.toBeNull();
    expect(preview.getAttribute("src")).toBe("/api/assets/fx1");
    await rerender({ target: "t1", aura: null, sound: null, vfx: { ...vfx, asset: "" }, onAura: vi.fn(), onSound: vi.fn(), onVfx: vi.fn() });
    expect(container.querySelector("[data-testid='vfx-preview']")).toBeNull();
  });
});
