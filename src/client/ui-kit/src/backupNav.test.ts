import { describe, it, expect } from "vitest";
import { BackupNav } from "./backupNav.svelte";

describe("BackupNav", () => {
  it("holds a request until it is consumed", () => {
    const nav = new BackupNav();
    nav.open({ document: "d1", name: "Ayla" });
    expect(nav.pending()).toEqual({ document: "d1", name: "Ayla" });
    nav.consume();
    expect(nav.pending()).toBeNull();
  });
});
