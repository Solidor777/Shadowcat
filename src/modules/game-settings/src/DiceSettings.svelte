<script lang="ts">
  import { getAppContext, Select, SettingsRow } from "@shadowcat/ui-kit";
  import type { ChannelRegistryEngine, DiceSettingsEngine, WireDocument } from "@shadowcat/core";
  import type { Asset } from "@shadowcat/types";

  /** One `channel-registry` entry. */
  type ChannelEntry = ChannelRegistryEngine["channels"][string];

  /** DiceSettings props. */
  interface Props {
    /** The `dice-settings` document. */
    diceDoc: WireDocument;
    /** `diceDoc.engine`, cast. */
    dicesys: DiceSettingsEngine;
    /** The chat channels the per-channel override rows list, as `[id, channel]` pairs. */
    channelEntries: [string, ChannelEntry][];
    /** The world's audio assets, offered as the dice-clatter sound. */
    soundAssets: Asset[];
    /** The panel's single-field JSON-pointer write helper. */
    set: (docId: string, path: string, old: unknown, value: unknown) => void;
  }
  const { diceDoc, dicesys, channelEntries, soundAssets, set }: Props = $props();
  const ctx = getAppContext();

  const DICE_MODE = ["total", "success_count"] as const;
  const DICE_DIRECTION = ["high_wins", "low_wins"] as const;
  const overrides = $derived(dicesys.channel_overrides ?? {});
</script>

<SettingsRow label={ctx.t("gameSettings.dice.mode")}>
  <Select
    label={ctx.t("gameSettings.dice.mode")}
    options={DICE_MODE.map((m) => ({ value: m, label: m === "total" ? ctx.t("gameSettings.dice.modeTotal") : ctx.t("gameSettings.dice.modeSuccess") }))}
    value={dicesys.mode}
    onchange={(picked) => set(diceDoc.id, "/engine/mode", dicesys.mode, picked)}
  />
</SettingsRow>

<SettingsRow label={ctx.t("gameSettings.dice.direction")}>
  <Select
    label={ctx.t("gameSettings.dice.direction")}
    options={DICE_DIRECTION.map((d) => ({ value: d, label: d === "high_wins" ? ctx.t("gameSettings.dice.directionHigh") : ctx.t("gameSettings.dice.directionLow") }))}
    value={dicesys.direction}
    onchange={(picked) => set(diceDoc.id, "/engine/direction", dicesys.direction, picked)}
  />
</SettingsRow>

<SettingsRow
  label={ctx.t("gameSettings.dice.sound")}
  changed={dicesys.sound != null}
  onreset={() => set(diceDoc.id, "/engine/sound", dicesys.sound ?? null, null)}
>
  <Select
    label={ctx.t("gameSettings.dice.sound")}
    options={[{ value: "", label: ctx.t("gameSettings.dice.soundNone") }, ...soundAssets.map((a) => ({ value: a.id, label: a.original_name }))]}
    value={dicesys.sound ?? ""}
    onchange={(picked) => set(diceDoc.id, "/engine/sound", dicesys.sound ?? null, picked || null)}
  />
</SettingsRow>

{#if channelEntries.length > 0}
  <h4 class="group-title">{ctx.t("gameSettings.dice.channelOverrides")}</h4>
  {#each channelEntries as [id, channel] (id)}
    {@const override = overrides[id]}
    <SettingsRow
      label={channel.name}
      changed={override != null}
      onreset={() => {
        const next = { ...overrides };
        delete next[id];
        set(diceDoc.id, "/engine/channel_overrides", overrides, next);
      }}
    >
      <Select
        label={ctx.t("gameSettings.dice.channelOverrideFor", { channel: id })}
        options={[{ value: "", label: ctx.t("gameSettings.inherit") }, { value: "override", label: ctx.t("gameSettings.dice.channelOverrideCustom") }]}
        value={override != null ? "override" : ""}
        onchange={(picked) => {
          if (picked === "") {
            const next = { ...overrides };
            delete next[id];
            set(diceDoc.id, "/engine/channel_overrides", overrides, next);
          } else {
            set(diceDoc.id, `/engine/channel_overrides/${id}`, override, { mode: dicesys.mode, direction: dicesys.direction });
          }
        }}
      />
    </SettingsRow>
    {#if override != null}
      <SettingsRow label={ctx.t("gameSettings.dice.mode")}>
        <Select
          label={ctx.t("gameSettings.dice.channelModeFor", { channel: id })}
          options={DICE_MODE.map((m) => ({ value: m, label: m === "total" ? ctx.t("gameSettings.dice.modeTotal") : ctx.t("gameSettings.dice.modeSuccess") }))}
          value={override.mode}
          onchange={(picked) => set(diceDoc.id, `/engine/channel_overrides/${id}`, override, { mode: picked, direction: override.direction })}
        />
      </SettingsRow>
      <SettingsRow label={ctx.t("gameSettings.dice.direction")}>
        <Select
          label={ctx.t("gameSettings.dice.channelDirectionFor", { channel: id })}
          options={DICE_DIRECTION.map((d) => ({ value: d, label: d === "high_wins" ? ctx.t("gameSettings.dice.directionHigh") : ctx.t("gameSettings.dice.directionLow") }))}
          value={override.direction}
          onchange={(picked) => set(diceDoc.id, `/engine/channel_overrides/${id}`, override, { mode: override.mode, direction: picked })}
        />
      </SettingsRow>
    {/if}
  {/each}
{/if}

<style lang="scss">
  .group-title {
    margin: var(--gap-group) 0 0;
    color: var(--text-muted);
    font-size: var(--font-size-label);
    font-weight: var(--font-weight-label);
  }
</style>
