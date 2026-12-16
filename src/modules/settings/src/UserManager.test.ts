import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { confirmDialog } from "@shadowcat/ui-kit";
import UserManager from "./UserManager.svelte";

vi.mock("@shadowcat/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/ui-kit")>();
  return { ...actual, confirmDialog: vi.fn() };
});

vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listUsers: vi.fn().mockResolvedValue([
      { id: "u-1", username: "root-admin", server_role: "admin" },
      { id: "u-2", username: "plain-player", server_role: "user" },
    ]),
    createUser: vi
      .fn()
      .mockResolvedValue({ id: "u-3", username: "new-player", server_role: "user" }),
    deleteUser: vi.fn().mockResolvedValue(undefined),
    resetUserPassword: vi.fn().mockResolvedValue(undefined),
  };
});

/** The jsdom `scrollIntoView` (absent in jsdom, so usually undefined) captured before any test replaces it. */
const originalScrollIntoView = Element.prototype.scrollIntoView;

/** @returns The single live region element in the document. */
function liveRegion(): HTMLElement {
  return document.querySelector("[aria-live]") as HTMLElement;
}

describe("UserManager", () => {
  afterEach(() => {
    if (originalScrollIntoView === undefined) Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    else Element.prototype.scrollIntoView = originalScrollIntoView;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("gives the create button the primary class and announces a created account", async () => {
    render(UserManager, { context: setAppContextForTest({ serverRole: "admin" }) });
    await screen.findByText("root-admin");
    expect(liveRegion().textContent).toBe("");
    const create = screen.getByText("settings.users.create");
    expect(create.classList.contains("btn-primary")).toBe(true);

    await fireEvent.input(screen.getByLabelText("settings.users.username"), {
      target: { value: "new-player" },
    });
    await fireEvent.input(screen.getByLabelText("settings.users.password"), {
      target: { value: "pw-new-player" },
    });
    await fireEvent.click(create);
    const status = await screen.findByText("settings.users.created", { selector: "p" });
    expect(status.hasAttribute("role")).toBe(false);
    expect(status.hasAttribute("aria-live")).toBe(false);
    expect(document.querySelectorAll("[aria-live]").length).toBe(1);
    expect(liveRegion().textContent).toBe("settings.users.created");
    await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("writes the live region again for a repeated identical create error", async () => {
    const { createUser } = await import("@shadowcat/core");
    vi.mocked(createUser).mockRejectedValue(new Error("username already taken"));
    render(UserManager, { context: setAppContextForTest({ serverRole: "admin" }) });
    await screen.findByText("root-admin");
    const writes: string[] = [];
    new MutationObserver(() => {
      if (liveRegion().textContent) writes.push(liveRegion().textContent as string);
    }).observe(liveRegion(), { childList: true, characterData: true, subtree: true });
    await fireEvent.input(screen.getByLabelText("settings.users.username"), { target: { value: "root-admin" } });
    await fireEvent.input(screen.getByLabelText("settings.users.password"), { target: { value: "pw-collision" } });
    await fireEvent.click(screen.getByText("settings.users.create"));
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    await fireEvent.click(screen.getByText("settings.users.create"));
    await vi.waitFor(() => expect(writes).toHaveLength(2));
    vi.mocked(createUser).mockResolvedValue({ id: "u-3", username: "new-player", server_role: "user" });
  });

  it("renders nothing and fetches nothing for a non-admin, even a world GM", async () => {
    const { listUsers } = await import("@shadowcat/core");
    const { container } = render(UserManager, {
      context: setAppContextForTest({ role: "gm", serverRole: "user" }),
    });
    expect(container.querySelector(".user-manager")).toBeNull();
    expect(vi.mocked(listUsers)).not.toHaveBeenCalled();
  });

  it("lists accounts and creates one for an admin, sending the role and never echoing the password", async () => {
    const { createUser } = await import("@shadowcat/core");
    render(UserManager, {
      context: setAppContextForTest({ role: "player", serverRole: "admin" }),
    });

    expect(await screen.findByText("root-admin")).toBeTruthy();
    expect(screen.getByText("plain-player")).toBeTruthy();

    await fireEvent.input(screen.getByLabelText("settings.users.username"), {
      target: { value: "new-player" },
    });
    const pw = screen.getByLabelText("settings.users.password") as HTMLInputElement;
    // The plaintext is masked in the DOM.
    expect(pw.type).toBe("password");
    await fireEvent.input(pw, { target: { value: "pw-new-player" } });
    await fireEvent.click(screen.getByText("settings.users.create"));

    await vi.waitFor(() =>
      expect(vi.mocked(createUser)).toHaveBeenCalledWith({
        username: "new-player",
        password: "pw-new-player",
        serverRole: "user",
      }),
    );
    // Both fields are cleared once the request resolves.
    await vi.waitFor(() => expect(pw.value).toBe(""));
  });

  it("the account password field has a working show/hide toggle", async () => {
    render(UserManager, { context: setAppContextForTest({ serverRole: "admin" }) });
    await screen.findByText("root-admin");
    const pw = screen.getByLabelText("settings.users.password") as HTMLInputElement;
    expect(pw.type).toBe("password");
    expect(pw.autocomplete).toBe("new-password");
    await fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(pw.type).toBe("text");
    await fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(pw.type).toBe("password");
  });

  it("shows the password toggle inside the password box", async () => {
    render(UserManager, { context: setAppContextForTest({ serverRole: "admin" }) });
    await screen.findByText("root-admin");
    const box = screen.getByRole("button", { name: "Show password" }).closest(".box");
    expect(box).not.toBeNull();
    expect(box?.contains(screen.getByLabelText("settings.users.password"))).toBe(true);
  });

  it("mints an admin when the administrator checkbox is set", async () => {
    const { createUser } = await import("@shadowcat/core");
    render(UserManager, { context: setAppContextForTest({ serverRole: "admin" }) });
    await screen.findByText("root-admin");

    await fireEvent.input(screen.getByLabelText("settings.users.username"), {
      target: { value: "second-admin" },
    });
    await fireEvent.input(screen.getByLabelText("settings.users.password"), {
      target: { value: "pw-second-admin" },
    });
    await fireEvent.click(screen.getByLabelText("settings.users.makeAdmin"));
    await fireEvent.click(screen.getByText("settings.users.create"));

    await vi.waitFor(() =>
      expect(vi.mocked(createUser)).toHaveBeenCalledWith(
        expect.objectContaining({ serverRole: "admin" }),
      ),
    );
  });

  it("delete asks for confirmation, deletes, reloads; self row has no delete", async () => {
    const { listUsers, deleteUser } = await import("@shadowcat/core");
    vi.mocked(confirmDialog).mockResolvedValue(true);
    // selfId = the admin row's id → exactly ONE delete button (the other row).
    render(UserManager, {
      context: setAppContextForTest({ role: "player", serverRole: "admin", selfId: "u-1" }),
    });
    const buttons = await screen.findAllByRole("button", { name: "settings.users.delete" });
    expect(buttons).toHaveLength(1);
    await fireEvent.click(buttons[0]);
    expect(confirmDialog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        messageKey: "settings.users.deleteConfirm",
        messageParams: { username: "plain-player" },
        danger: true,
      }),
    );
    await vi.waitFor(() => expect(vi.mocked(deleteUser)).toHaveBeenCalledWith("u-2"));
    await vi.waitFor(() => expect(vi.mocked(listUsers)).toHaveBeenCalledTimes(2)); // initial + reload
  });

  it("declined confirm does not delete; failure shows deleteError", async () => {
    const { deleteUser } = await import("@shadowcat/core");
    vi.mocked(confirmDialog).mockResolvedValueOnce(false);
    render(UserManager, { context: setAppContextForTest({ serverRole: "admin" }) });
    let buttons = await screen.findAllByRole("button", { name: "settings.users.delete" });
    await fireEvent.click(buttons[0]);
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1));
    // Let the resolved `false` reach the handler before asserting nothing was deleted.
    await new Promise((r) => setTimeout(r, 0));
    expect(vi.mocked(deleteUser)).not.toHaveBeenCalled();

    vi.mocked(confirmDialog).mockResolvedValue(true);
    vi.mocked(deleteUser).mockRejectedValueOnce(new Error("nope"));
    buttons = await screen.findAllByRole("button", { name: "settings.users.delete" });
    await fireEvent.click(buttons[0]);
    expect(await screen.findByText("settings.users.deleteError", { selector: "p" })).toBeTruthy();
  });

  it("surfaces the server's rejection instead of silently failing", async () => {
    const { createUser } = await import("@shadowcat/core");
    vi.mocked(createUser).mockRejectedValueOnce(new Error("username already taken"));
    render(UserManager, { context: setAppContextForTest({ serverRole: "admin" }) });
    await screen.findByText("root-admin");

    await fireEvent.input(screen.getByLabelText("settings.users.username"), {
      target: { value: "root-admin" },
    });
    await fireEvent.input(screen.getByLabelText("settings.users.password"), {
      target: { value: "pw-collision" },
    });
    await fireEvent.click(screen.getByText("settings.users.create"));

    expect(await screen.findByText("settings.users.error", { selector: "p" })).toBeTruthy();
  });

  it("does not offer Back up now: the backup manager is its one home", async () => {
    render(UserManager, { context: setAppContextForTest({ serverRole: "admin" }) });
    await screen.findByText("root-admin");
    expect(screen.queryByText("settings.users.backupNow")).toBeNull();
    expect(screen.queryByText("settings.backups.backupNow")).toBeNull();
  });
});

describe("UserManager password reset", () => {
  /** A translator that appends the `username` and `message` params, so a missing or joined param shows in a label. */
  const tu = (key: string, params?: Record<string, unknown>): string =>
    params?.username !== undefined
      ? `${key}:${String(params.username)}`
      : params?.message === undefined
        ? key
        : `${key}:${String(params.message)}`;
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("offers Reset password on other rows only, never on your own", async () => {
    render(UserManager, { context: setAppContextForTest({ serverRole: "admin", selfId: "u-1" }) });
    const buttons = await screen.findAllByRole("button", { name: "settings.users.resetPassword" });
    expect(buttons).toHaveLength(1);
  });

  it("opens the field in the row of the account it changes, labelled with that account", async () => {
    render(UserManager, { context: setAppContextForTest({ serverRole: "admin", selfId: "u-0", t: tu }) });
    const buttons = await screen.findAllByRole("button", { name: "settings.users.resetPassword" });
    await fireEvent.click(buttons[1]);
    const field = screen.getByLabelText("settings.users.newPasswordFor:plain-player");
    const row = field.closest("li");
    expect(row?.textContent).toContain("plain-player");
    expect(row?.textContent).not.toContain("root-admin");
  });

  it("deleting an account closes its open reset field", async () => {
    const { listUsers } = await import("@shadowcat/core");
    vi.mocked(confirmDialog).mockResolvedValue(true);
    render(UserManager, { context: setAppContextForTest({ serverRole: "admin", selfId: "u-1", t: tu }) });
    await fireEvent.click(await screen.findByRole("button", { name: "settings.users.resetPassword" }));
    expect(screen.getByLabelText("settings.users.newPasswordFor:plain-player")).toBeTruthy();
    vi.mocked(listUsers).mockResolvedValueOnce([{ id: "u-1", username: "root-admin", server_role: "admin" }]);
    await fireEvent.click(screen.getByRole("button", { name: "settings.users.delete" }));
    await vi.waitFor(() => expect(screen.queryByLabelText("settings.users.newPasswordFor:plain-player")).toBeNull());
  });

  it("opens one password field, saves it, then empties it and says the account must sign in again", async () => {
    const { resetUserPassword } = await import("@shadowcat/core");
        render(UserManager, { context: setAppContextForTest({ serverRole: "admin", selfId: "u-1", t: tu }) });
    await fireEvent.click(await screen.findByRole("button", { name: "settings.users.resetPassword" }));
    const field = screen.getByLabelText("settings.users.newPasswordFor:plain-player") as HTMLInputElement;
    expect(field.type).toBe("password");
    await fireEvent.input(field, { target: { value: "pw-reset-me" } });
    await fireEvent.click(screen.getByRole("button", { name: "settings.users.savePassword" }));
    await vi.waitFor(() => expect(vi.mocked(resetUserPassword)).toHaveBeenCalledWith("u-2", "pw-reset-me"));
    const done = await screen.findByText("settings.users.passwordChanged:plain-player", { selector: "p" });
    // The notice sits in the row of the account it names.
    expect(done.closest("li")?.textContent).toContain("plain-player");
    expect((screen.getByLabelText("settings.users.newPasswordFor:plain-player") as HTMLInputElement).value).toBe("");
  });

  it("shows the server's rule text for a refused password and keeps the field", async () => {
    const { resetUserPassword } = await import("@shadowcat/core");
    vi.mocked(resetUserPassword).mockRejectedValueOnce(new Error("password must be at least 8 characters"));
        render(UserManager, { context: setAppContextForTest({ serverRole: "admin", selfId: "u-1", t: tu }) });
    await fireEvent.click(await screen.findByRole("button", { name: "settings.users.resetPassword" }));
    await fireEvent.input(screen.getByLabelText("settings.users.newPasswordFor:plain-player"), { target: { value: "short" } });
    await fireEvent.click(screen.getByRole("button", { name: "settings.users.savePassword" }));
    const refusal = await screen.findByText("settings.users.resetError:password must be at least 8 characters", {
      selector: "p",
    });
    // The refusal sits in the row of the account it belongs to.
    expect(refusal.closest("li")?.textContent).toContain("plain-player");
    expect((screen.getByLabelText("settings.users.newPasswordFor:plain-player") as HTMLInputElement).value).toBe("short");
  });
});

describe("UserManager buttons", () => {
  it("Users has exactly one primary button, the create submit", async () => {
    const { container } = render(UserManager, { context: setAppContextForTest({ serverRole: "admin" }) });
    await screen.findByText("root-admin");
    const primaries = container.querySelectorAll(".btn-primary");
    expect(primaries).toHaveLength(1);
    expect(primaries[0].textContent).toBe("settings.users.create");
  });

  it("Users's delete button is the danger outline", async () => {
    render(UserManager, { context: setAppContextForTest({ serverRole: "admin", selfId: "u-1" }) });
    const del = await screen.findByText("settings.users.delete");
    expect(del.classList.contains("btn-danger")).toBe(true);
  });

  it("reads an 8-character rule, and 12 once the server administrator box is ticked", async () => {
    const t = (key: string, params?: Record<string, unknown>): string =>
      params?.min === undefined ? key : `${key}:${String(params.min)}`;
    render(UserManager, { context: setAppContextForTest({ serverRole: "admin", t }) });
    await screen.findByText("root-admin");
    expect(screen.getByText("common.passwordRule:8")).toBeTruthy();
    await fireEvent.click(screen.getByLabelText("settings.users.makeAdmin"));
    expect(screen.getByText("common.passwordRule:12")).toBeTruthy();
  });
});
