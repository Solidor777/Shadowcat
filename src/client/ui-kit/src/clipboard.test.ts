import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { copyText } from "./clipboard";

/** Restores the globals each test replaces. */
const originals: { secure: PropertyDescriptor | undefined; clipboard: PropertyDescriptor | undefined; exec: PropertyDescriptor | undefined } = {
  secure: undefined,
  clipboard: undefined,
  exec: undefined,
};

/**
 * Sets `globalThis.isSecureContext`.
 * @param value The value the page reports.
 * @example
 * setSecure(true);
 */
function setSecure(value: boolean): void {
  Object.defineProperty(globalThis, "isSecureContext", { value, configurable: true, writable: true });
}

/**
 * Installs a `navigator.clipboard` whose `writeText` is the given function.
 * @param writeText The stand-in.
 * @example
 * setClipboard(vi.fn(async () => {}));
 */
function setClipboard(writeText: (text: string) => Promise<void>): void {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

/**
 * Installs a `document.execCommand` stand-in.
 * @param impl The stand-in.
 * @example
 * setExec(vi.fn(() => true));
 */
function setExec(impl: (command: string) => boolean): void {
  Object.defineProperty(document, "execCommand", { value: impl, configurable: true, writable: true });
}

beforeEach(() => {
  originals.secure = Object.getOwnPropertyDescriptor(globalThis, "isSecureContext");
  originals.clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  originals.exec = Object.getOwnPropertyDescriptor(document, "execCommand");
});

afterEach(() => {
  for (const [target, key, saved] of [
    [globalThis, "isSecureContext", originals.secure],
    [navigator, "clipboard", originals.clipboard],
    [document, "execCommand", originals.exec],
  ] as const) {
    if (saved) Object.defineProperty(target, key, saved);
    else Reflect.deleteProperty(target, key);
  }
  document.body.innerHTML = "";
});

test("a secure page writes through the clipboard API and resolves true", async () => {
  setSecure(true);
  const writeText = vi.fn(async () => {});
  setClipboard(writeText);
  const exec = vi.fn(() => true);
  setExec(exec);
  expect(await copyText("hello")).toBe(true);
  expect(writeText).toHaveBeenCalledWith("hello");
  expect(exec).not.toHaveBeenCalled();
});

test("an insecure page uses execCommand and never touches navigator.clipboard", async () => {
  setSecure(false);
  const writeText = vi.fn(async () => {});
  setClipboard(writeText);
  let copied = "";
  setExec((command) => {
    const area = document.querySelector("textarea");
    copied = area ? area.value : "";
    return command === "copy";
  });
  expect(await copyText("plain http")).toBe(true);
  expect(copied).toBe("plain http");
  expect(writeText).not.toHaveBeenCalled();
  expect(document.querySelector("textarea")).toBeNull();
});

test("a writeText rejection falls back to execCommand", async () => {
  setSecure(true);
  setClipboard(async () => {
    throw new Error("denied");
  });
  const exec = vi.fn(() => true);
  setExec(exec);
  expect(await copyText("x")).toBe(true);
  expect(exec).toHaveBeenCalledWith("copy");
});

test("an execCommand that throws resolves false and leaves no textarea", async () => {
  setSecure(false);
  setExec(() => {
    throw new Error("unsupported");
  });
  expect(await copyText("x")).toBe(false);
  expect(document.querySelector("textarea")).toBeNull();
});

test("an execCommand that reports failure resolves false", async () => {
  setSecure(false);
  setExec(() => false);
  expect(await copyText("x")).toBe(false);
});
