import { render, screen, fireEvent } from "@testing-library/svelte";
import { test, expect, vi, afterEach } from "vitest";
import Setup from "./Setup.svelte";

/** Types `value` into the field labelled `label`. */
async function type(label: string, value: string): Promise<void> {
  await fireEvent.input(screen.getByLabelText(label), { target: { value } });
}

/** The jsdom `scrollIntoView` (absent in jsdom, so usually undefined) captured before any test replaces it. */
const originalScrollIntoView = Element.prototype.scrollIntoView;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalScrollIntoView === undefined) Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  else Element.prototype.scrollIntoView = originalScrollIntoView;
});

test("the password and confirm fields each offer a show/hide toggle", () => {
  render(Setup, { props: { onDone: vi.fn() } });
  expect(screen.getAllByRole("button", { name: "Show password" })).toHaveLength(2);
});

test("shows the password toggle inside the password box", () => {
  render(Setup, { props: { onDone: vi.fn() } });
  const [toggle] = screen.getAllByRole("button", { name: "Show password" });
  const box = toggle.closest(".box");
  expect(box).not.toBeNull();
  expect(box?.contains(screen.getByLabelText("Password"))).toBe(true);
});

test("focusing a field scrolls that field to the top of the view, above an on-screen keyboard", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
  render(Setup, { props: { onDone: vi.fn() } });
  const token = screen.getByLabelText(/Setup token/);
  await fireEvent.focusIn(token);
  expect(scroll).toHaveBeenCalledWith({ block: "start" });
  expect(scroll.mock.contexts[0]).toBe(token);
  const confirm = screen.getByLabelText("Confirm password");
  await fireEvent.focusIn(confirm);
  expect(scroll.mock.contexts[1]).toBe(confirm);
});
test("a confirm field exists and a mismatch shows the message under it and disables Create admin", async () => {
  render(Setup, { props: { onDone: vi.fn() } });
  await type("Username", "mock-admin");
  await type("Password", "twelve-chars");
  await type("Confirm password", "twelve-other");
  const message = screen.getByText("Does not match");
  expect(screen.getByLabelText("Confirm password").getAttribute("aria-describedby")).toContain(message.id);
  expect(screen.getByRole("button", { name: "Create admin" }).getAttribute("aria-disabled")).toBe("true");
});

test("an eleven-character password shows Too short and the rule line", async () => {
  render(Setup, { props: { onDone: vi.fn() } });
  expect(screen.getByText("At least 12 characters.")).toBeTruthy();
  await type("Password", "elevenchars");
  const message = screen.getByText("Too short");
  expect(screen.getByLabelText("Password").getAttribute("aria-describedby")).toContain(message.id);
  await type("Confirm password", "elevenchars");
  expect(screen.getByRole("button", { name: "Create admin" }).getAttribute("aria-disabled")).toBe("true");
});

test("matching passwords of twelve characters enable Create admin", async () => {
  render(Setup, { props: { onDone: vi.fn() } });
  await type("Password", "twelve-chars");
  await type("Confirm password", "twelve-chars");
  expect(screen.getByRole("button", { name: "Create admin" }).hasAttribute("aria-disabled")).toBe(false);
});

test("a 422 naming the username field shows its message under Username", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "username must be 3-32 characters", field: "username" }), {
        status: 422,
      }),
    ),
  );
  render(Setup, { props: { onDone: vi.fn() } });
  await type("Username", "ab");
  await type("Password", "twelve-chars");
  await type("Confirm password", "twelve-chars");
  await fireEvent.click(screen.getByRole("button", { name: "Create admin" }));
  const message = await screen.findByText("username must be 3-32 characters");
  expect(screen.getByLabelText("Username").getAttribute("aria-describedby")).toContain(message.id);
});
