import { describe, expect, it } from "vitest";
import { hostResolverArg, resolveAliasedUrl } from "./host-alias";

describe("resolveAliasedUrl", () => {
  it("replaces a mapped host with its address and keeps port and path", () => {
    const args = ["--use-gl=angle", hostResolverArg("shadowcat.test", "192.0.2.1")];
    expect(resolveAliasedUrl("http://shadowcat.test:32001/x", args)).toBe("http://192.0.2.1:32001/x");
  });

  it("leaves a host no switch maps unchanged", () => {
    const args = [hostResolverArg("shadowcat.test", "192.0.2.1")];
    expect(resolveAliasedUrl("https://198.51.100.7:32002", args)).toBe("https://198.51.100.7:32002");
  });
});
