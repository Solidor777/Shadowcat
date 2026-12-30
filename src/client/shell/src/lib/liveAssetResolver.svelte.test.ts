import { flushSync } from "svelte";
import { expect, test } from "vitest";
import { LiveAssetResolver } from "./liveAssetResolver";

test("an effect that read a URL reads it again when the asset goes and comes back", async () => {
  const resolver = new LiveAssetResolver();
  const seen: string[] = [];
  const stop = $effect.root(() => {
    $effect(() => {
      seen.push(resolver.url("a1"));
    });
  });
  flushSync();
  for (const [op, version] of [["deleted", 1], ["created", 2]] as const) {
    resolver.onAssetChanged({ uuid: "a1", op, version });
    await Promise.resolve();
    flushSync();
  }
  stop();
  expect(seen).toEqual(["/api/assets/a1", resolver.placeholder(), "/api/assets/a1?v=2"]);
});
