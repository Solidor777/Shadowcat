<script lang="ts">
  import { getAppContext, Select, SettingsRow } from "@shadowcat/ui-kit";
  import type { ChatSettingsEngine, WireDocument } from "@shadowcat/core";

  /** ChatSettings props. */
  interface Props {
    /** The `chat-settings` document. */
    chatDoc: WireDocument;
    /** `chatDoc.engine`, cast. */
    chatsys: ChatSettingsEngine;
    /** The panel's single-field JSON-pointer write helper. */
    set: (docId: string, path: string, old: unknown, value: unknown) => void;
  }
  const { chatDoc, chatsys, set }: Props = $props();
  const ctx = getAppContext();

  /** The plain two-state toggles: the server resolves an absent value to false, so each shows
   * `false` for `null`, and its reset arrow writes `null` back. The OCC pre-image is the raw stored
   * value. */
  const TOGGLES = [
    ["markdown", "gameSettings.chat.markdown", "gameSettings.chat.markdownHint"],
    ["html", "gameSettings.chat.html", "gameSettings.chat.htmlHint"],
    ["hyperlinks", "gameSettings.chat.hyperlinks", null],
    ["images", "gameSettings.chat.images", null],
    ["emails", "gameSettings.chat.emails", "gameSettings.chat.emailsHint"],
    ["blind_visible_to_players", "gameSettings.chat.blindVisibleToPlayers", "gameSettings.chat.blindVisibleToPlayersHint"],
    ["blind_visible_to_actor_owner", "gameSettings.chat.blindVisibleToActorOwner", "gameSettings.chat.blindVisibleToActorOwnerHint"],
  ] as const;
</script>

<SettingsRow
  label={ctx.t("gameSettings.chat.linkPreviews")}
  changed={chatsys.link_previews != null}
  onreset={() => set(chatDoc.id, "/engine/link_previews", chatsys.link_previews ?? null, null)}
>
  <Select
    label={ctx.t("gameSettings.chat.linkPreviews")}
    options={[{ value: "", label: ctx.t("gameSettings.chat.linkPreviewsDefault") }, { value: "true", label: ctx.t("gameSettings.enabled") }, { value: "false", label: ctx.t("gameSettings.disabled") }]}
    value={chatsys.link_previews == null ? "" : chatsys.link_previews ? "true" : "false"}
    onchange={(picked) => set(chatDoc.id, "/engine/link_previews", chatsys.link_previews ?? null, picked === "" ? null : picked === "true")}
  />
</SettingsRow>

{#each TOGGLES as [key, labelKey, hintKey] (key)}
  <SettingsRow
    label={ctx.t(labelKey)}
    description={hintKey ? ctx.t(hintKey) : undefined}
    changed={chatsys[key] != null}
    onreset={() => set(chatDoc.id, "/engine/" + key, chatsys[key] ?? null, null)}
  >
    <input
      type="checkbox"
      aria-label={ctx.t(labelKey)}
      checked={chatsys[key] ?? false}
      onchange={(e) => set(chatDoc.id, "/engine/" + key, chatsys[key] ?? null, (e.currentTarget as HTMLInputElement).checked)}
    />
  </SettingsRow>
{/each}

<style lang="scss">
  input:where(:not([type="checkbox"], [type="radio"])) {
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
</style>
