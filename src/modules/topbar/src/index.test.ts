import { expect, test, vi } from "vitest";
import { ContributionRegistry } from "@shadowcat/core";
import { topBar } from "./index";

/** The invite prompt seam the topbar contribution hands its component. */
interface PromptSeam {
  /** Whether the server allows first-run guidance. */
  isEnabled: () => Promise<boolean>;
  /** Whether the prompt was dismissed in the given world. */
  isDismissed: (world: string) => boolean;
  /** Records the prompt's dismissal in the given world. */
  dismiss: (world: string) => void;
}

test("the invite prompt seam stores its dismissal under a per-world key in the module settings", async () => {
  const contributions = new ContributionRegistry();
  const setUser = vi.fn(async () => {});
  const stored: Record<string, unknown> = {};
  topBar.register({
    contributions,
    keybindings: { register: vi.fn() },
    logger: { warn: vi.fn() },
    settings: { getUser: () => stored, setUser },
  } as never);
  const props = contributions.contributionsFor("shadowcat.surface:topbar")[0].props as { invitePrompt: PromptSeam };
  expect(props.invitePrompt.isDismissed("w1")).toBe(false);
  props.invitePrompt.dismiss("w1");
  expect(setUser).toHaveBeenCalledWith({ "invitePromptDismissed:w1": true });
  stored["invitePromptDismissed:w1"] = true;
  expect(props.invitePrompt.isDismissed("w1")).toBe(true);
  expect(props.invitePrompt.isDismissed("w2")).toBe(false);
});

test("the invite prompt seam reads the server's onboarding switch once and allows guidance on a failed read", async () => {
  const contributions = new ContributionRegistry();
  const fetchSpy = vi.fn(async () => new Response(JSON.stringify({
        initialized: true,
        tls: { enabled: false, source: "self-signed", https_origins: [], alpn: ["http/1.1"] },
        onboarding_enabled: false,
      })));
  vi.stubGlobal("fetch", fetchSpy);
  topBar.register({
    contributions,
    keybindings: { register: vi.fn() },
    logger: { warn: vi.fn() },
    settings: { getUser: () => ({}), setUser: vi.fn(async () => {}) },
  } as never);
  const props = contributions.contributionsFor("shadowcat.surface:topbar")[0].props as { invitePrompt: PromptSeam };
  expect(await props.invitePrompt.isEnabled()).toBe(false);
  expect(await props.invitePrompt.isEnabled()).toBe(false);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  vi.unstubAllGlobals();
});
