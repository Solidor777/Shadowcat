import { describe, it, expect, vi, afterEach } from "vitest";
import { EscapeCoordinator, escapeSave } from "./escapeCoordinator";

/** Builds a coordinator on a private target so tests never touch the shared singleton. */
function setup(): { coordinator: EscapeCoordinator; press: (key?: string, target?: EventTarget) => KeyboardEvent } {
  const root = new EventTarget();
  const coordinator = new EscapeCoordinator(root);
  return {
    coordinator,
    press: (key = "Escape", target = root) => {
      const event = new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true });
      target.dispatchEvent(event);
      return event;
    },
  };
}

describe("EscapeCoordinator", () => {
  it("fires only the highest-priority registration", () => {
    const { coordinator, press } = setup();
    const low = vi.fn();
    const high = vi.fn();
    coordinator.register(10, low);
    coordinator.register(20, high);
    press();
    expect(high).toHaveBeenCalledOnce();
    expect(low).not.toHaveBeenCalled();
  });

  it("ignores an Escape that cancels an IME composition and leaves it undefaulted", () => {
    const root = new EventTarget();
    const coordinator = new EscapeCoordinator(root);
    const close = vi.fn();
    coordinator.register(10, close);
    const event = new KeyboardEvent("keydown", { key: "Escape", isComposing: true, cancelable: true, bubbles: true });
    root.dispatchEvent(event);
    expect(close).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("a higher priority wins regardless of registration order", () => {
    const { coordinator, press } = setup();
    const high = vi.fn();
    const low = vi.fn();
    coordinator.register(20, high);
    coordinator.register(10, low);
    press();
    expect(high).toHaveBeenCalledOnce();
    expect(low).not.toHaveBeenCalled();
  });

  it("ties resolve to the most recently registered", () => {
    const { coordinator, press } = setup();
    const first = vi.fn();
    const second = vi.fn();
    coordinator.register(10, first);
    coordinator.register(10, second);
    press();
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  });

  it("a disposed registration no longer competes, and disposing twice is harmless", () => {
    const { coordinator, press } = setup();
    const low = vi.fn();
    const high = vi.fn();
    coordinator.register(10, low);
    const dispose = coordinator.register(20, high);
    dispose();
    dispose();
    press();
    expect(low).toHaveBeenCalledOnce();
    expect(high).not.toHaveBeenCalled();
  });

  it("consumes the native event when a registration wins", () => {
    const { coordinator, press } = setup();
    coordinator.register(10, () => {});
    const event = press();
    expect(event.defaultPrevented).toBe(true);
  });

  it("stops propagation before invoking the winner", () => {
    const host = document.createElement("div");
    const child = document.createElement("button");
    host.appendChild(child);
    const coordinator = new EscapeCoordinator(host);
    const downstream = vi.fn();
    child.addEventListener("keydown", downstream);
    coordinator.register(10, () => {});
    // The coordinator's capture listener on the host runs before the child's own listener.
    child.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
    expect(downstream).not.toHaveBeenCalled();
  });

  it("does nothing, and leaves the event untouched, with no registrations", () => {
    const { press } = setup();
    const event = press();
    expect(event.defaultPrevented).toBe(false);
  });

  it("ignores keys other than Escape", () => {
    const { coordinator, press } = setup();
    const cb = vi.fn();
    coordinator.register(10, cb);
    const event = press("Enter");
    expect(cb).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("skips a registration whose appliesTo rejects the event, falling to the next", () => {
    const { coordinator, press } = setup();
    const scoped = vi.fn();
    const general = vi.fn();
    coordinator.register(10, general);
    coordinator.register(20, scoped, () => false);
    press();
    expect(scoped).not.toHaveBeenCalled();
    expect(general).toHaveBeenCalledOnce();
  });

  it("leaves the event unconsumed when the only registration's appliesTo rejects it", () => {
    const { coordinator, press } = setup();
    coordinator.register(20, () => {}, () => false);
    expect(press().defaultPrevented).toBe(false);
  });
});

describe("EscapeCoordinator on a text field", () => {
  /** A focusable window holding one field, plus a coordinator watching the field's events. */
  function field(html: string): { home: HTMLElement; input: HTMLElement; close: ReturnType<typeof vi.fn>; press: () => void } {
    const home = document.createElement("div");
    home.tabIndex = -1;
    home.setAttribute("data-escape-home", "");
    home.innerHTML = html;
    document.body.append(home);
    const input = home.firstElementChild as HTMLElement;
    const coordinator = new EscapeCoordinator(home);
    const close = vi.fn();
    coordinator.register(10, close);
    input.focus();
    const press = (): void => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
    };
    return { home, input, close, press };
  }

  afterEach(() => document.body.replaceChildren());

  it("leaves the field for its window first, and closes on the next press", () => {
    const { home, input, close, press } = field('<input type="text">');
    const saved = vi.fn();
    const attached = escapeSave(input, saved);
    press();
    expect(document.activeElement).toBe(home);
    expect(saved).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    press();
    expect(close).toHaveBeenCalledOnce();
    attached.destroy();
  });

  it("goes straight to the window from a control that takes no text", () => {
    const { close, press } = field('<input type="checkbox">');
    press();
    expect(close).toHaveBeenCalledOnce();
  });

  it("listens on an attached window until disposed", () => {
    const coordinator = new EscapeCoordinator(undefined);
    const close = vi.fn();
    coordinator.register(10, close);
    const other = new EventTarget();
    const dispose = coordinator.attach(other);
    other.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    dispose();
    other.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(close).toHaveBeenCalledOnce();
  });
});
