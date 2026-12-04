import { describe, expect, it } from "vitest";
import { LAYOUT_CHOICES, StoredPreference, choiceCodec, flagCodec } from "./storedPreference.svelte";

/** A plain-object store recording what was written. */
function memory(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v) };
}

describe("StoredPreference", () => {
  it("starts at the fallback when nothing is stored", () => {
    expect(new StoredPreference("k", true, flagCodec, memory()).value).toBe(true);
  });

  it("restores a stored value", () => {
    expect(new StoredPreference("k", true, flagCodec, memory({ k: "0" })).value).toBe(false);
    expect(new StoredPreference("k", "auto", choiceCodec(LAYOUT_CHOICES), memory({ k: "horizontal" })).value).toBe("horizontal");
  });

  it("keeps the fallback for a stored string the codec rejects", () => {
    expect(new StoredPreference("k", "auto", choiceCodec(LAYOUT_CHOICES), memory({ k: "diagonal" })).value).toBe("auto");
    expect(new StoredPreference("k", true, flagCodec, memory({ k: "yes" })).value).toBe(true);
  });

  it("persists a change under the key in the codec's format", () => {
    const store = memory();
    const pref = new StoredPreference("k", true, flagCodec, store);
    pref.set(false);
    expect(pref.value).toBe(false);
    expect(store.data).toEqual({ k: "0" });
  });

  it("keeps the choice for the session when the store throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    const pref = new StoredPreference("k", "auto", choiceCodec(LAYOUT_CHOICES), broken);
    expect(pref.value).toBe("auto");
    pref.set("vertical");
    expect(pref.value).toBe("vertical");
  });

  it("works with no store", () => {
    const pref = new StoredPreference("k", true, flagCodec, null);
    pref.set(false);
    expect(pref.value).toBe(false);
  });
});
