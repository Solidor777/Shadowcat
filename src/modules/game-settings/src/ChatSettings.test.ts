import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore } from "@shadowcat/core";
import ChatSettings from "./ChatSettings.svelte";
import { en } from "../../../client/ui-kit/src/locales/en";
import { type ChatSettingsEngine } from "@shadowcat/core";
import { buildChatSettingsDoc } from "@shadowcat/core/test";

/** Renders the category over a chat document.
 * @returns The `set` spy.
 * @example
 * renderCategory({ hyperlinks: true });
 */
function renderCategory(over: Partial<ChatSettingsEngine> = {}) {
  const set = vi.fn();
  const doc = buildChatSettingsDoc(
    "w1",
    { markdown: null, html: null, images: null, hyperlinks: null, emails: null, link_previews: null, blind_visible_to_players: null, blind_visible_to_actor_owner: null, ...over },
    "chat1",
  );
  render(ChatSettings, {
    context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore() }),
    props: { chatDoc: doc, chatsys: doc.engine as ChatSettingsEngine, set },
  });
  return set;
}

describe("ChatSettings hints", () => {
  it("the Markdown hint shows no literal markup characters", () => {
    expect(en["gameSettings.chat.markdownHint"]).not.toContain("*");
  });

  it("the Email links hint says it needs Links and Markdown or HTML", () => {
    const hint = en["gameSettings.chat.emailsHint"];
    expect(hint).toContain("Links");
    expect(hint).toContain("Markdown or HTML");
  });
});

describe("ChatSettings", () => {
  it.each([["markdown", "Markdown"], ["html", "HTML"], ["emails", "Email links"]])("the %s switch writes true at its engine field", async (field) => {
    const set = renderCategory();
    await fireEvent.click(screen.getByLabelText("gameSettings.chat." + field));
    expect(set).toHaveBeenCalledWith("chat1", "/engine/" + field, null, true);
  });

  it("draws one settings row per control, with no reset arrow or source line while nothing is set", () => {
    renderCategory();
    expect(document.querySelectorAll(".sc-settings-row")).toHaveLength(8);
    expect(document.querySelector(".sc-settings-row-reset")).toBeNull();
    expect(document.querySelector('[data-testid^="provenance:"]')).toBeNull();
  });

  it("shows a reset arrow for a set value, and the arrow writes null with the stored pre-image", async () => {
    const set = renderCategory({ hyperlinks: true });
    expect(document.querySelectorAll(".sc-settings-row-reset")).toHaveLength(1);
    await fireEvent.click(screen.getByRole("button", { name: "Reset gameSettings.chat.hyperlinks" }));
    expect(set).toHaveBeenCalledWith("chat1", "/engine/hyperlinks", true, null);
  });
});
