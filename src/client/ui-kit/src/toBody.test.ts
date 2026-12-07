import { describe, it, expect } from "vitest";
import { toBody } from "./toBody";

describe("toBody", () => {
  it("moves the element under the body of its document", () => {
    const host = document.body.appendChild(document.createElement("section"));
    const node = host.appendChild(document.createElement("div"));
    const handle = toBody(node);
    expect(node.parentNode).toBe(document.body);
    handle.destroy();
    host.remove();
  });

  it("removes the element when the action ends", () => {
    const node = document.body.appendChild(document.createElement("div"));
    toBody(node).destroy();
    expect(node.isConnected).toBe(false);
  });
});
