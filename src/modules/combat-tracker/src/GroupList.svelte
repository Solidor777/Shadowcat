<script lang="ts">
  import { getAppContext, backupMenuItems, confirmDialog, createRowMenuTriggers, ContextMenu, type ContextMenuRequest } from "@shadowcat/ui-kit";
  import type { CombatantGroupEngine, WireDocument } from "@shadowcat/core";

  /** GroupList props. */
  interface Props {
    /** The combat's `combatant-group` documents, one line each. */
    groups: WireDocument[];
    /** Whether the whole-session pause freezes this user's combat controls; disables every
     * control here, since each one writes combat documents. */
    frozen?: boolean;
  }
  const { groups, frozen = false }: Props = $props();

  const ctx = getAppContext();

  /**
   * Saves a group's name from its text field; an empty name restores the stored one.
   * @param group The group document the field belongs to.
   * @param input The text field.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the name field's change event
   * declare const group: import("@shadowcat/core").WireDocument;
   * declare const input: HTMLInputElement;
   * rename(group, input);
   * ```
   */
  function rename(group: WireDocument, input: HTMLInputElement): void {
    const stored = (group.engine as CombatantGroupEngine).name;
    const name = input.value.trim();
    if (name === "") {
      input.value = stored;
      return;
    }
    if (name !== stored) ctx.combat.renameGroup(group.id, name);
  }

  /**
   * Deletes a group after a confirmation; its members stay in the combat, ungrouped.
   * @param group The group document to delete.
   * @example
   * ```
   * // private function; not part of the public API — invoked from a group's Delete button
   * declare const group: import("@shadowcat/core").WireDocument;
   * void remove(group);
   * ```
   */
  async function remove(group: WireDocument): Promise<void> {
    const confirmed = await confirmDialog(ctx, {
      titleKey: "combatTracker.groupDeleteTitle",
      messageKey: "combatTracker.groupDeleteBody",
      messageParams: { name: (group.engine as CombatantGroupEngine).name },
      confirmLabelKey: "combatTracker.groupDelete",
      cancelLabelKey: "combatTracker.cancel",
      danger: true,
    });
    if (confirmed) ctx.combat.deleteGroup(group.id);
  }

  /** The open group menu, or `null` when none is. */
  let menu = $state<ContextMenuRequest | null>(null);
  /** Right-click and long press on a group's line, by group id. */
  const rowMenu = createRowMenuTriggers(
    (id) => {
      const group = groups.find((g) => g.id === id);
      if (!group || frozen) return [];
      return [
        ...backupMenuItems(ctx, group),
        { id: "delete", labelKey: "combatTracker.groupDelete", icon: "trash", danger: true, action: () => void remove(group) },
      ];
    },
    (request) => (menu = request),
  );
</script>

{#if groups.length > 0}
  <ul class="groups" data-testid="combat-tracker:groups">
    {#each groups as group (group.id)}
      {@const engine = group.engine as CombatantGroupEngine}
      <li data-testid={"combat-tracker:group-" + group.id} {...rowMenu(group.id)}>
        <span class="swatch" style:background={engine.color ?? "var(--text-primary)"} aria-hidden="true"></span>
        <input type="text" aria-label={ctx.t("combatTracker.groupNameOf", { name: engine.name })} value={engine.name} disabled={frozen} onchange={(e) => rename(group, e.currentTarget)} />
        <button type="button" aria-label={ctx.t("combatTracker.groupDeleteOf", { name: engine.name })} data-testid={"combat-tracker:group-delete-" + group.id} disabled={frozen} onclick={() => void remove(group)}>{ctx.t("combatTracker.groupDelete")}</button>
      </li>
    {/each}
  </ul>
{/if}
{#if menu}
  <ContextMenu items={menu.items} x={menu.x} y={menu.y} onClose={() => (menu = null)} />
{/if}

<style lang="scss">
  .groups {
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
    // A held touch opens the line's menu, so the browser's own callout must not claim the gesture.
    -webkit-touch-callout: none;
  }

  .swatch {
    flex: none;
    width: 1em;
    height: 1em;
    border-radius: 50%;
  }

  input {
    flex: 1 1 auto;
    min-width: 0;
  }
</style>
