import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { confirmDialog } from "@shadowcat/ui-kit";
import AgentKeys from "./AgentKeys.svelte";

vi.mock("@shadowcat/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/ui-kit")>();
  return { ...actual, confirmDialog: vi.fn() };
});

vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAgentKeys: vi.fn().mockResolvedValue([{ id: "k-old", label: "laptop", created_at: 0, last_used_at: null }]),
    createAgentKey: vi.fn().mockResolvedValue({ id: "k-new", label: "desk", key: "sck_new_secret" }),
    revokeAgentKey: vi.fn().mockResolvedValue(undefined),
  };
});

describe("AgentKeys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("shows a new key and its terminal line until the list is read again, and asks before revoking", async () => {
    const core = await import("@shadowcat/core");
    vi.mocked(confirmDialog).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(AgentKeys, { context: setAppContextForTest({ role: "gm", world: "w1" }) });
    await screen.findByText("laptop");

    await fireEvent.input(screen.getByLabelText("settings.agents.name"), { target: { value: " desk " } });
    await fireEvent.click(screen.getByRole("button", { name: "settings.agents.create" }));
    const key = (await screen.findByTestId("agent-key")) as HTMLTextAreaElement;
    expect(key.value).toBe("sck_new_secret");
    // Never in a picture of the tab.
    expect(key.closest("[data-private]")).not.toBeNull();
    expect(core.createAgentKey).toHaveBeenCalledWith("desk");
    expect((screen.getByTestId("agent-command") as HTMLTextAreaElement).value).toBe(
      `claude mcp add --transport http shadowcat "${location.origin}/api/worlds/w1/mcp" --header "Authorization: Bearer sck_new_secret"`,
    );

    await fireEvent.click(screen.getByRole("button", { name: "settings.agents.revoke" }));
    expect(core.revokeAgentKey).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole("button", { name: "settings.agents.revoke" }));
    await vi.waitFor(() => expect(screen.queryByTestId("agent-key")).toBeNull());
    expect(core.revokeAgentKey).toHaveBeenCalledWith("k-old");
  });

  it.each([
    ["localhost", "http://localhost:30000", false],
    ["192.168.1.20", "https://192.168.1.20:30000", true],
  ])("over https with the server's own certificate, the line on %s starts %s", async (hostname, origin, warns) => {
    const host = `${hostname}:30000`;
    vi.stubGlobal("location", { protocol: "https:", hostname, host, port: "30000", origin: `https://${host}` });
    const tls = { enabled: true, source: "self-signed" as const, https_origins: [], alpn: [] };
    render(AgentKeys, { context: setAppContextForTest({ role: "gm", world: "w1", tls }) });
    await fireEvent.input(screen.getByLabelText("settings.agents.name"), { target: { value: "desk" } });
    await fireEvent.click(screen.getByRole("button", { name: "settings.agents.create" }));
    const line = (await screen.findByTestId("agent-command")) as HTMLTextAreaElement;
    expect(line.value).toContain(`"${origin}/api/worlds/w1/mcp"`);
    expect(screen.queryByText("settings.agents.trust") !== null).toBe(warns);
    vi.unstubAllGlobals();
  });
});
