import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest, pickOption, selectedLabel } from "@shadowcat/ui-kit/test";
import InviteManager from "./InviteManager.svelte";
import { copyText, confirmDialog } from "@shadowcat/ui-kit";

vi.mock("@shadowcat/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/ui-kit")>();
  return { ...actual, confirmDialog: vi.fn() };
});

// Mocked at its own module: the code field that copies lives in ui-kit and imports the helper there,
// not through the package entry. The import above is the same mock.
vi.mock("../../../client/ui-kit/src/clipboard", () => ({ copyText: vi.fn().mockResolvedValue(true) }));

const CODE = "0123456789abcdef0123456789abcdef.fedcba9876543210fedcba9876543210";

vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    createWorldInvite: vi.fn().mockResolvedValue({
      id: "i-1",
      code: "0123456789abcdef0123456789abcdef.fedcba9876543210fedcba9876543210",
      role: "player",
      expires_at: Date.now() + 1000,
    }),
    listWorldInvites: vi.fn().mockResolvedValue([]),
    revokeWorldInvite: vi.fn().mockResolvedValue(undefined),
    listWorldMembers: vi.fn().mockResolvedValue([]),
    setWorldMemberRole: vi.fn().mockResolvedValue(undefined),
    removeWorldMember: vi.fn().mockResolvedValue(undefined),
    listUsers: vi.fn().mockResolvedValue([]),
  };
});

/** The jsdom `scrollIntoView` (absent in jsdom, so usually undefined) captured before any test replaces it. */
const originalScrollIntoView = Element.prototype.scrollIntoView;

/** @returns The single live region element in the document. */
function liveRegion(): HTMLElement {
  return document.querySelector("[aria-live]") as HTMLElement;
}

describe("InviteManager", () => {
  afterEach(() => {
    if (originalScrollIntoView === undefined) Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    else Element.prototype.scrollIntoView = originalScrollIntoView;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("renders nothing for a non-GM member", () => {
    const { container } = render(InviteManager, {
      context: setAppContextForTest({ role: "player" }),
    });
    expect(container.querySelector(".invite-manager")).toBeNull();
  });

  it("mints an invite for the chosen world role and shows the code once", async () => {
    const { createWorldInvite } = await import("@shadowcat/core");
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });

    await pickOption(screen.getByLabelText(/^settings\.invites\.role(: .*)?$/), { value: "spectator" });
    await fireEvent.click(screen.getByText("settings.invites.mint"));

    await vi.waitFor(() =>
      expect(vi.mocked(createWorldInvite)).toHaveBeenCalledWith("w1", "spectator"),
    );
    const field = (await screen.findByLabelText("settings.invites.code")) as HTMLTextAreaElement;
    expect(field.tagName).toBe("TEXTAREA");
    expect(field.value).toBe(CODE);
  });

  it("copies the code with the shared helper and announces it", async () => {
    const notify = vi.fn(() => ({ dismiss() {} }));
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1", notify }) });
    await fireEvent.click(screen.getByText("settings.invites.mint"));
    await screen.findByLabelText("settings.invites.code");
    await fireEvent.click(screen.getByRole("button", { name: "settings.invites.copy" }));
    await vi.waitFor(() => expect(vi.mocked(copyText)).toHaveBeenCalledWith(CODE));
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith("settings.invites.copied"));
    expect(screen.queryByText("settings.invites.copyFailed")).toBeNull();
  });

  it("shows the fallback line and a selected read-only field when the copy fails", async () => {
    vi.mocked(copyText).mockResolvedValueOnce(false);
    const notify = vi.fn(() => ({ dismiss() {} }));
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1", notify }) });
    await fireEvent.click(screen.getByText("settings.invites.mint"));
    await screen.findByLabelText("settings.invites.code");
    await fireEvent.click(screen.getByRole("button", { name: "settings.invites.copy" }));
    const line = await screen.findByText("settings.invites.copyFailed", { selector: "p" });
    expect(line.hasAttribute("role")).toBe(false);
    expect(liveRegion().textContent).toBe("settings.invites.copyFailed");
    expect(notify).not.toHaveBeenCalled();
    const field = screen.getByLabelText("settings.invites.code") as HTMLTextAreaElement;
    expect(field.readOnly).toBe(true);
    expect(field.value).toBe(CODE);
    expect(document.activeElement).toBe(field);
    expect(field.selectionEnd - field.selectionStart).toBe(CODE.length);
  });

  it("renders one empty live region at mount and fills it when the mint result arrives", async () => {
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });
    expect(document.querySelectorAll("[aria-live]").length).toBe(1);
    expect(liveRegion().textContent).toBe("");
    await fireEvent.click(screen.getByText("settings.invites.mint"));
    await vi.waitFor(() => expect(liveRegion().textContent).toBe("settings.invites.minted"));
    const visible = await screen.findByText("settings.invites.minted", { selector: "p" });
    expect(visible.hasAttribute("role")).toBe(false);
    expect(visible.hasAttribute("aria-live")).toBe(false);
  });

  it("writes the live region again for every mint, even with identical text", async () => {
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });
    const writes: string[] = [];
    new MutationObserver(() => {
      if (liveRegion().textContent) writes.push(liveRegion().textContent as string);
    }).observe(liveRegion(), { childList: true, characterData: true, subtree: true });
    await fireEvent.click(screen.getByText("settings.invites.mint"));
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    await fireEvent.click(screen.getByText("settings.invites.mint"));
    await vi.waitFor(() => expect(writes).toHaveLength(2));
    expect(writes).toEqual(["settings.invites.minted", "settings.invites.minted"]);
  });

  it("writes the live region again for a repeated identical copy failure", async () => {
    vi.mocked(copyText).mockResolvedValue(false);
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });
    await fireEvent.click(screen.getByText("settings.invites.mint"));
    await screen.findByLabelText("settings.invites.code");
    const writes: string[] = [];
    new MutationObserver(() => {
      if (liveRegion().textContent) writes.push(liveRegion().textContent as string);
    }).observe(liveRegion(), { childList: true, characterData: true, subtree: true });
    const copy = screen.getByRole("button", { name: "settings.invites.copy" });
    await fireEvent.click(copy);
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    await fireEvent.click(copy);
    await vi.waitFor(() => expect(writes).toHaveLength(2));
    vi.mocked(copyText).mockResolvedValue(true);
  });

  it("announces a failed mint through the live region", async () => {
    const { createWorldInvite } = await import("@shadowcat/core");
    vi.mocked(createWorldInvite).mockRejectedValueOnce(new Error("boom"));
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });
    await fireEvent.click(screen.getByText("settings.invites.mint"));
    await vi.waitFor(() => expect(liveRegion().textContent).toBe("settings.invites.error"));
  });

  it("scrolls the minted result into view once", async () => {
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });
    await fireEvent.click(screen.getByText("settings.invites.mint"));
    await screen.findByText("settings.invites.minted", { selector: "p" });
    await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("offers only world-tier roles — no server tier is selectable", async () => {
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });
    const select = screen.getByLabelText(/^settings\.invites\.role(: .*)?$/);
    expect(select.getAttribute("aria-haspopup")).toBe("listbox");
    expect(selectedLabel(select)).toBe("role.player");
    await fireEvent.click(select);
    const values = (await screen.findAllByRole("option")).map((o) => o.textContent?.trim());
    expect(values).toEqual(["role.player", "role.spectator", "role.gm"]);
    expect(values).not.toContain("admin");
    expect(values).not.toContain("user");
  });

  it("never offers to name an account", () => {
    const { container } = render(InviteManager, {
      context: setAppContextForTest({ role: "gm", world: "w1" }),
    });
    // The surface carries no free-text account field: the whole point of the
    // invite flow is that a GM cannot probe for a username.
    const writable = [...container.querySelectorAll("input")].filter((i) => !i.readOnly);
    expect(writable).toHaveLength(0);
  });

  it("revokes a live invite and re-reads the listing", async () => {
    const core = await import("@shadowcat/core");
    vi.mocked(core.listWorldInvites).mockResolvedValue([
      {
        id: "i-1",
        role: "player",
        created_at: 1,
        expires_at: Date.now() + 10_000,
        revoked_at: null,
        consumed_at: null,
      },
    ]);
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });

    await screen.findByText("settings.invites.revoke");
    const before = vi.mocked(core.listWorldInvites).mock.calls.length;
    await fireEvent.click(screen.getByText("settings.invites.revoke"));
    await vi.waitFor(() =>
      expect(vi.mocked(core.revokeWorldInvite)).toHaveBeenCalledWith("w1", "i-1"),
    );
    await vi.waitFor(() =>
      expect(vi.mocked(core.listWorldInvites).mock.calls.length).toBeGreaterThan(before),
    );
  });

  it("keeps the invite list usable when only the roster read fails", async () => {
    const core = await import("@shadowcat/core");
    vi.mocked(core.listWorldInvites).mockResolvedValue([
      {
        id: "i-1",
        role: "player",
        created_at: 1,
        expires_at: Date.now() + 10_000,
        revoked_at: null,
        consumed_at: null,
      },
    ]);
    // The two reads are independent: a failed roster must not take the invite
    // list — and with it the revoke button for a live code — down with it.
    vi.mocked(core.listWorldMembers).mockRejectedValue(new Error("roster down"));
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });

    expect(await screen.findByText("settings.invites.revoke")).toBeTruthy();
    expect(await screen.findByText("settings.invites.error", { selector: "p" })).toBeTruthy();
  });

  it("offers no revoke for a spent invite", async () => {
    const core = await import("@shadowcat/core");
    vi.mocked(core.listWorldInvites).mockResolvedValue([
      {
        id: "i-used",
        role: "player",
        created_at: 1,
        expires_at: Date.now() + 10_000,
        revoked_at: null,
        consumed_at: 5,
      },
    ]);
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });

    expect(await screen.findByText(/settings.invites.consumed/)).toBeTruthy();
    expect(screen.queryByText("settings.invites.revoke")).toBeNull();
  });

  it("re-reads the roster from the server after every change it causes", async () => {
    const core = await import("@shadowcat/core");
    // AppContext's `members` map is a session-start snapshot; a seat added
    // during the session would never appear in it.
    vi.mocked(core.listWorldMembers).mockResolvedValue([
      { user: "u-1", username: "redeemer", role: "player" },
    ]);
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });

    await vi.waitFor(() => expect(vi.mocked(core.listWorldMembers)).toHaveBeenCalledWith("w1"));
    expect(await screen.findByText(/redeemer/)).toBeTruthy();

    // Minting re-reads both lists...
    const before = vi.mocked(core.listWorldMembers).mock.calls.length;
    await fireEvent.click(screen.getByText("settings.invites.mint"));
    await vi.waitFor(() =>
      expect(vi.mocked(core.listWorldMembers).mock.calls.length).toBeGreaterThan(before),
    );

    // ...and so does the explicit refresh, which is how a GM observes a
    // redemption that happened in someone else's session.
    const afterMint = vi.mocked(core.listWorldMembers).mock.calls.length;
    await fireEvent.click(screen.getByText("settings.invites.refresh"));
    await vi.waitFor(() =>
      expect(vi.mocked(core.listWorldMembers).mock.calls.length).toBeGreaterThan(afterMint),
    );
  });

  it("surfaces the server's rejection", async () => {
    const core = await import("@shadowcat/core");
    vi.mocked(core.createWorldInvite).mockRejectedValueOnce(new Error("forbidden"));
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });

    await fireEvent.click(screen.getByText("settings.invites.mint"));
    expect(await screen.findByText("settings.invites.error", { selector: "p" })).toBeTruthy();
  });

  it("shows the empty state's icon, line and one button that creates an invite", async () => {
    const { createWorldInvite, listWorldInvites } = await import("@shadowcat/core");
    vi.mocked(listWorldInvites).mockResolvedValue([]);
    const { container } = render(InviteManager, {
      context: setAppContextForTest({ role: "gm", world: "w1" }),
    });
    await vi.waitFor(() => expect(vi.mocked(listWorldInvites)).toHaveBeenCalledWith("w1"));
    const empty = await screen.findByText("settings.invites.empty");
    expect(empty.closest(".sc-empty-state")?.querySelector("svg")).not.toBeNull();
    expect(container.querySelectorAll(".sc-empty-state button")).toHaveLength(1);
    await fireEvent.click(screen.getByRole("button", { name: "settings.invites.emptyAction" }));
    await vi.waitFor(() => expect(vi.mocked(createWorldInvite)).toHaveBeenCalledWith("w1", "player"));
  });
});

describe("InviteManager members", () => {
  /** A translator that appends the `name` and `message` params, so a joined or dropped param shows in a label. */
  const tp = (key: string, params?: Record<string, unknown>): string =>
    params?.name !== undefined
      ? `${key}:${String(params.name)}`
      : params?.message === undefined
        ? key
        : `${key}:${String(params.message)}`;
  const ROSTER = [
    { user: "u-gm", username: "the-gm", role: "gm" },
    { user: "u-2", username: "plain-player", role: "player" },
  ];

  beforeEach(async () => {
    vi.clearAllMocks();
    const core = await import("@shadowcat/core");
    vi.mocked(core.listWorldMembers).mockResolvedValue(ROSTER as never);
    vi.mocked(core.listWorldInvites).mockResolvedValue([]);
  });

  /** @param name The member's username. @returns That member's role control. */
  function roleSelect(name: string): HTMLElement {
    return screen.getByLabelText(new RegExp(`^settings\\.invites\\.memberRole:${name}(: .*)?$`));
  }

  it("changing a role sends it and reads the list again", async () => {
    const core = await import("@shadowcat/core");
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1", t: tp }) });
    await screen.findByText("plain-player");
    const before = vi.mocked(core.listWorldMembers).mock.calls.length;
    await pickOption(roleSelect("plain-player"), { value: "spectator" });
    await vi.waitFor(() =>
      expect(vi.mocked(core.setWorldMemberRole)).toHaveBeenCalledWith("w1", "u-2", "spectator"),
    );
    await vi.waitFor(() => expect(vi.mocked(core.listWorldMembers).mock.calls.length).toBeGreaterThan(before));
  });

  it("shows the server's refusal and returns the role field to the true role (last GM demoting themselves)", async () => {
    const core = await import("@shadowcat/core");
    vi.mocked(core.setWorldMemberRole).mockRejectedValueOnce(new Error("a world needs a GM"));
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1", t: tp }) });
    await screen.findByText("the-gm");
    await pickOption(roleSelect("the-gm"), { value: "player" });
    expect(await screen.findByText("settings.invites.error:a world needs a GM", { selector: "p" })).toBeTruthy();
    await vi.waitFor(() => expect(selectedLabel(roleSelect("the-gm"))).toBe("role.gm"));
  });

  it("asks before removing, and removes after a yes", async () => {
    const core = await import("@shadowcat/core");
    vi.mocked(confirmDialog).mockResolvedValue(true);
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1", t: tp }) });
    await screen.findByText("plain-player");
    await fireEvent.click(screen.getAllByRole("button", { name: "settings.invites.remove" })[1]);
    expect(confirmDialog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        messageKey: "settings.invites.removeConfirm",
        messageParams: { name: "plain-player" },
        danger: true,
      }),
    );
    await vi.waitFor(() => expect(vi.mocked(core.removeWorldMember)).toHaveBeenCalledWith("w1", "u-2"));
  });

  it("a refused removal leaves the row and shows the message", async () => {
    const core = await import("@shadowcat/core");
    vi.mocked(confirmDialog).mockResolvedValue(true);
    vi.mocked(core.removeWorldMember).mockRejectedValueOnce(new Error("a world needs a GM"));
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1", t: tp }) });
    await screen.findByText("the-gm");
    await fireEvent.click(screen.getAllByRole("button", { name: "settings.invites.remove" })[0]);
    expect(await screen.findByText("settings.invites.error:a world needs a GM", { selector: "p" })).toBeTruthy();
    expect(screen.getByText("the-gm")).toBeTruthy();
  });

  it("a declined confirm removes nothing", async () => {
    const core = await import("@shadowcat/core");
    vi.mocked(confirmDialog).mockResolvedValue(false);
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1", t: tp }) });
    await screen.findByText("plain-player");
    await fireEvent.click(screen.getAllByRole("button", { name: "settings.invites.remove" })[1]);
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(vi.mocked(core.removeWorldMember)).not.toHaveBeenCalled();
  });

  it("an admin adds a non-member account with a role", async () => {
    const core = await import("@shadowcat/core");
    vi.mocked(core.listUsers).mockResolvedValue([
      { id: "u-gm", username: "the-gm", server_role: "admin" },
      { id: "u-2", username: "plain-player", server_role: "user" },
      { id: "u-9", username: "outsider", server_role: "user" },
    ]);
    render(InviteManager, { context: setAppContextForTest({ role: "gm", serverRole: "admin", world: "w1", t: tp }) });
    await screen.findByText("plain-player");
    const account = await screen.findByLabelText(/^settings\.invites\.account(: .*)?$/);
    await fireEvent.click(account);
    const names = (await screen.findAllByRole("option")).map((o) => o.textContent?.trim());
    expect(names).toEqual(["outsider"]);
    await fireEvent.click(screen.getAllByRole("option")[0]);
    await pickOption(screen.getByLabelText(/^settings\.invites\.addRole(: .*)?$/), { value: "spectator" });
    await fireEvent.click(screen.getByRole("button", { name: "settings.invites.addMember" }));
    await vi.waitFor(() =>
      expect(vi.mocked(core.setWorldMemberRole)).toHaveBeenCalledWith("w1", "u-9", "spectator"),
    );
  });

  it("a GM who is not an admin sees no Add member and makes no listUsers request", async () => {
    const core = await import("@shadowcat/core");
    render(InviteManager, { context: setAppContextForTest({ role: "gm", serverRole: "user", world: "w1" }) });
    await screen.findByText("plain-player");
    expect(screen.queryByRole("button", { name: "settings.invites.addMember" })).toBeNull();
    expect(vi.mocked(core.listUsers)).not.toHaveBeenCalled();
  });

  it("shows role choices as translated names and names the role field with the member", async () => {
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1", t: tp }) });
    await screen.findByText("plain-player");
    const field = roleSelect("plain-player");
    expect(selectedLabel(field)).toBe("role.player");
    await fireEvent.click(field);
    const labels = (await screen.findAllByRole("option")).map((o) => o.textContent?.trim());
    expect(labels).toEqual(["role.player", "role.spectator", "role.gm"]);
  });

  it("adds only the account the admin picked, once, and picks nothing for them afterwards", async () => {
    const core = await import("@shadowcat/core");
    const accounts = [
      { id: "u-gm", username: "the-gm", server_role: "admin" },
      { id: "u-2", username: "plain-player", server_role: "user" },
      { id: "u-8", username: "other-outsider", server_role: "user" },
      { id: "u-9", username: "outsider", server_role: "user" },
    ];
    vi.mocked(core.listUsers).mockResolvedValue(accounts as never);
    render(InviteManager, { context: setAppContextForTest({ role: "gm", serverRole: "admin", world: "w1", t: tp }) });
    await screen.findByText("plain-player");
    const add = screen.getByRole("button", { name: "settings.invites.addMember" }) as HTMLButtonElement;
    // Nothing is picked yet, so nothing can be added.
    await vi.waitFor(() => expect(add.disabled).toBe(true));
    await fireEvent.click(add);
    expect(vi.mocked(core.setWorldMemberRole)).not.toHaveBeenCalled();

    await fireEvent.click(await screen.findByLabelText(/^settings\.invites\.account(: .*)?$/));
    await fireEvent.click(await screen.findByRole("option", { name: "outsider" }));
    vi.mocked(core.listWorldMembers).mockResolvedValue([...ROSTER, { user: "u-9", username: "outsider", role: "player" }] as never);
    // A double click sends one request.
    void fireEvent.click(add);
    void fireEvent.click(add);
    await vi.waitFor(() => expect(vi.mocked(core.setWorldMemberRole)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(core.setWorldMemberRole)).toHaveBeenCalledWith("w1", "u-9", "player");
    // After the add the picker holds no account, so a further click adds nobody.
    await vi.waitFor(() => expect(add.disabled).toBe(true));
    await fireEvent.click(add);
    await new Promise((r) => setTimeout(r, 0));
    expect(vi.mocked(core.setWorldMemberRole)).toHaveBeenCalledTimes(1);
  });
});

describe("InviteManager buttons", () => {
  it("Invites has exactly one primary button", async () => {
    const { container } = render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });
    const primary = container.querySelectorAll(".btn-primary");
    expect(primary).toHaveLength(1);
    expect(primary[0]?.textContent).toContain("settings.invites.mint");
  });

  it("Invites's revoke button is the danger outline", async () => {
    const { listWorldInvites } = await import("@shadowcat/core");
    vi.mocked(listWorldInvites).mockResolvedValueOnce([
      { id: "i-9", role: "player", expires_at: Date.now() + 100000, consumed_at: null, revoked_at: null },
    ] as never);
    render(InviteManager, { context: setAppContextForTest({ role: "gm", world: "w1" }) });
    const revoke = await screen.findByText("settings.invites.revoke");
    expect(revoke.classList.contains("btn-danger")).toBe(true);
  });
});
