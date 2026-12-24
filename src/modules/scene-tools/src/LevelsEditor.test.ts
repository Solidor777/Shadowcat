import { describe, it, expect, vi, type Mock } from "vitest";
import { render, fireEvent } from "@testing-library/svelte";
import LevelsEditor from "./LevelsEditor.svelte";
import editorSource from "./LevelsEditor.svelte?raw";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import type { SceneLevel } from "@shadowcat/core";

const levels: SceneLevel[] = [{ id: "l1", name: "Ground", bottom: 0, top: 10, background: null }];

/** The levels the last commit's change makes of the stored ones.
 * @param onCommit The commit spy.
 * @param stored The stored levels.
 * @returns The changed levels.
 * @example
 * ```
 * written(onCommit);
 * ```
 */
function written(onCommit: Mock, stored: SceneLevel[] = levels): SceneLevel[] {
  return (onCommit.mock.lastCall![1] as (now: SceneLevel[]) => SceneLevel[])(stored);
}

describe("LevelsEditor", () => {
  it("a row's name field hints Level N from its position, so an empty name reads as the switcher shows it", () => {
    const context = setAppContextForTest({ t: (key, params) => (params ? `${key}:${params.n}` : key) });
    const { container } = render(LevelsEditor, { props: { target: "s1", levels, onCommit: vi.fn() }, context });
    expect(container.querySelector<HTMLInputElement>('[data-testid="level-name"]')!.placeholder).toBe("levels.fallbackName:1");
  });

  it("adding a level commits the whole array including a new row", async () => {
    const onCommit = vi.fn();
    const context = setAppContextForTest();
    const { container } = render(LevelsEditor, { props: { target: "s1", levels, onCommit }, context });
    await fireEvent.click(container.querySelector('[data-testid="level-add"]')!);
    expect(onCommit).toHaveBeenCalledTimes(1);
    const next = written(onCommit);
    expect(next).toHaveLength(2);
    expect(next[0]).toEqual(levels[0]); // original row untouched
    expect(next[1]).toMatchObject({ bottom: 10, top: 20, background: null });
  });

  it("adding a level while one already exists stacks its default band above every existing level's top, so the server's non-overlapping-bands validation never rejects a freshly-added row", async () => {
    const onCommit = vi.fn();
    const context = setAppContextForTest();
    const { container } = render(LevelsEditor, { props: { target: "s1", levels, onCommit }, context });
    await fireEvent.click(container.querySelector('[data-testid="level-add"]')!);
    const next = written(onCommit);
    expect(next[1].bottom).toBeGreaterThanOrEqual(levels[0].top);
    expect(next[1].top).toBeGreaterThan(next[1].bottom);
  });

  it("removing a level commits the array without it", async () => {
    const onCommit = vi.fn();
    const context = setAppContextForTest();
    const { container } = render(LevelsEditor, { props: { target: "s1", levels, onCommit }, context });
    await fireEvent.click(container.querySelector('[data-testid="level-remove"]')!);
    expect(written(onCommit)).toEqual([]);
  });

  it("a typed name is committed once, to its scene, and alters only that level", async () => {
    const onCommit = vi.fn();
    const context = setAppContextForTest();
    const two: SceneLevel[] = [...levels, { id: "l2", name: "Roof", bottom: 10, top: 20, background: null }];
    const { container } = render(LevelsEditor, { props: { target: "s1", levels: two, onCommit }, context });
    const input = container.querySelector('[data-testid="level-name"]') as HTMLInputElement;
    for (const value of ["U", "Up", "Upper"]) await fireEvent.input(input, { target: { value } });
    expect(onCommit).not.toHaveBeenCalled();
    await fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit.mock.calls[0][0]).toBe("s1");
    expect(written(onCommit, two)).toEqual([{ ...two[0], name: "Upper" }, two[1]]);
  });

  it("the background picker calls ctx.pickAsset and writes the returned id", async () => {
    const onCommit = vi.fn();
    const pickAsset = vi.fn().mockResolvedValue("asset-1");
    const context = setAppContextForTest({ pickAsset });
    const { container } = render(LevelsEditor, { props: { target: "s1", levels, onCommit }, context });
    await fireEvent.click(container.querySelector('[data-testid="level-background"]')!);
    expect(pickAsset).toHaveBeenCalledWith({ kind: "image" });
    await vi.waitFor(() => expect(written(onCommit)).toEqual([{ id: "l1", name: "Ground", bottom: 0, top: 10, background: "asset-1" }]));
  });

  it("the root is a <section> with an accessible name, not a bare <div>", () => {
    const context = setAppContextForTest();
    const { container } = render(LevelsEditor, { props: { target: "s1", levels, onCommit: vi.fn() }, context });
    const root = container.querySelector('[data-testid="levels-editor"]')!;
    expect(root.tagName).toBe("SECTION");
    expect(root.getAttribute("aria-label")).toBeTruthy();
  });

  it("fits a narrow container: no fixed width on the root, every field may shrink, and the row wraps", () => {
    const context = setAppContextForTest();
    const { container } = render(LevelsEditor, { props: { target: "s1", levels, onCommit: vi.fn() }, context });
    const root = container.querySelector('[data-testid="levels-editor"]') as HTMLElement;
    expect(root.style.width).toBe("");
    const fields = container.querySelectorAll(".level-row input");
    expect(fields.length).toBe(3);
    for (const field of fields) expect(field.classList.contains("level-field")).toBe(true);
    expect(editorSource).toMatch(/\.level-field\s*\{[^}]*min-width:\s*0/);
    expect(editorSource).toMatch(/\.level-row\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(editorSource).not.toMatch(/(?<![-\w])width:\s*\d/);
  });

  it("an invalid band (bottom >= top) shows inline feedback and marks the inputs aria-invalid; a valid band shows neither", () => {
    const context = setAppContextForTest();
    const invalid: SceneLevel[] = [{ id: "l1", name: "Bad", bottom: 10, top: 10, background: null }];
    const { container, rerender } = render(LevelsEditor, { props: { target: "s1", levels: invalid, onCommit: vi.fn() }, context });
    expect(container.querySelector('[data-testid="level-invalid"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="level-bottom"]')!.getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelector('[data-testid="level-top"]')!.getAttribute("aria-invalid")).toBe("true");

    rerender({ target: "s1", levels, onCommit: vi.fn() });
    expect(container.querySelector('[data-testid="level-invalid"]')).toBeNull();
    expect(container.querySelector('[data-testid="level-bottom"]')!.getAttribute("aria-invalid")).toBe("false");
  });
});
