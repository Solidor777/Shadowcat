import { describe, test, expect } from "vitest";
import { defaultTokenTextureKey } from "./default-token-art";

describe("default token art", () => {
  test("names its texture key", () => {
    expect(defaultTokenTextureKey).toBe("sc-default-token");
  });
});
