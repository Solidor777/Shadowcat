import { describe, expect, it } from "vitest";
import { REST_MATRIX, WALK_PROFILE_IDS, resolveIpadEngine, walkProfile } from "./profiles";

describe("walk profiles", () => {
  it("gives the iPad profiles WebKit unless the engine variable says chromium", () => {
    expect(walkProfile("ipad-portrait", {}).browserName).toBe("webkit");
    expect(walkProfile("ipad-landscape", { UX_WALK_IPAD_ENGINE: "chromium" }).browserName).toBe("chromium");
    expect(() => resolveIpadEngine({ UX_WALK_IPAD_ENGINE: "firefox" })).toThrow();
  });

  it("offers touch gestures only on Chromium touch profiles", () => {
    expect(walkProfile("android-tablet", {}).touchGestures).toBe(true);
    expect(walkProfile("ipad-landscape", {}).touchGestures).toBe(false);
    expect(walkProfile("ipad-landscape", { UX_WALK_IPAD_ENGINE: "chromium" }).touchGestures).toBe(true);
    expect(walkProfile("desktop-1920", {}).touchGestures).toBe(false);
  });

  it("pins the viewports and the rest matrix", () => {
    expect(walkProfile("desktop-1366", {}).viewport).toEqual({ width: 1366, height: 768 });
    expect(walkProfile("ipad-portrait", {}).viewport).toEqual({ width: 834, height: 1194 });
    expect(walkProfile("android-tablet", {}).viewport).toEqual({ width: 1024, height: 640 });
    expect(REST_MATRIX).toEqual(["desktop-1920", "ipad-landscape"]);
    expect(WALK_PROFILE_IDS).toHaveLength(5);
  });

  it("gives the desktop profiles pointer input and the tablet profiles touch input", () => {
    expect(walkProfile("desktop-1920", {})).toMatchObject({ input: "pointer", emulated: false, keyboardFraction: 0, deviceScaleFactor: 1 });
    expect(walkProfile("ipad-portrait", {})).toMatchObject({ input: "touch", emulated: true, keyboardFraction: 0.3, orientation: "portrait" });
    expect(walkProfile("android-tablet", {})).toMatchObject({ input: "touch", emulated: true, keyboardFraction: 0.42, orientation: "landscape" });
  });
});
