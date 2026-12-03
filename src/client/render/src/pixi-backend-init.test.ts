// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { Application, Container } from "pixi.js";
import { createPixiBackend } from "./pixi-backend";

describe("createPixiBackend renderer options", () => {
  it("keeps the drawing buffer, so a canvas WebKit recomposites while the engine is idle still shows its last frame", async () => {
    const init = vi.spyOn(Application.prototype, "init").mockImplementation(async function (this: Application) {
      Object.assign(this, { stage: new Container(), ticker: { remove: () => undefined } });
    });
    await createPixiBackend({} as HTMLCanvasElement, { background: 0 });
    expect(init).toHaveBeenCalledWith(expect.objectContaining({ preserveDrawingBuffer: true }));
    init.mockRestore();
  });
});
