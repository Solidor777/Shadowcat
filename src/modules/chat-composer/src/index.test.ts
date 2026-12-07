import { describe, it, expect } from "vitest";
import { ContributionRegistry, SETTINGS_SECTION_CONTRACT } from "@shadowcat/core";
import { chatComposer } from "./index";

describe("chat-composer module", () => {
  it("requires the chat.composer surface and provides nothing", () => {
    expect(chatComposer.manifest.id).toBe("chat-composer");
    expect(chatComposer.manifest.requires).toEqual(["shadowcat.surface:chat.composer", SETTINGS_SECTION_CONTRACT]);
    expect(chatComposer.manifest.provides).toEqual([]);
  });

  it("contributes chat-composer:main into the chat.composer surface", () => {
    const contributions = new ContributionRegistry();
    chatComposer.register({ contributions } as never);
    const list = contributions.contributionsFor("shadowcat.surface:chat.composer");
    expect(list.length).toBe(1);
    expect(list[0].id).toBe("chat-composer:main");
  });

  it("files the layout setting under the Appearance category", () => {
    const contributions = new ContributionRegistry();
    chatComposer.register({ contributions } as never);
    expect(contributions.contributionsFor(SETTINGS_SECTION_CONTRACT)[0]!.settingsSection?.category).toBe("appearance");
  });

  it("registers the chat-composer.layout setting as a select of auto, vertical and horizontal", () => {
    const contributions = new ContributionRegistry();
    chatComposer.register({ contributions } as never);
    const sections = contributions.contributionsFor(SETTINGS_SECTION_CONTRACT);
    expect(sections.map((c) => c.id)).toEqual(["chat-composer.layout", "chat-composer.emoteOverToken"]);
    const field = (sections[0].props as { field: { kind: string; get: () => string; options: { value: string }[] } }).field;
    expect(field.kind).toBe("select");
    expect(field.get()).toBe("auto");
    expect(field.options.map((o) => o.value)).toEqual(["auto", "vertical", "horizontal"]);
  });

  it("registers chat-composer.emoteOverToken as a toggle that is on by default", () => {
    const contributions = new ContributionRegistry();
    chatComposer.register({ contributions } as never);
    const section = contributions.contributionsFor(SETTINGS_SECTION_CONTRACT).find((c) => c.id === "chat-composer.emoteOverToken");
    const field = (section?.props as { field: { kind: string; get: () => boolean } }).field;
    expect(field.kind).toBe("toggle");
    expect(field.get()).toBe(true);
  });
});
