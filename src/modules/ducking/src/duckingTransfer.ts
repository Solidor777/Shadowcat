import { DEFAULT_DUCK_DEPTH, type SettingsSectionTransfer } from "@shadowcat/core";
import type { DuckSourcesController } from "./controller";
import {
  DEFAULT_DUCKING_PREFERENCES,
  readDuckingMirror,
  writeDuckingMirror,
  type DuckingPreferences,
} from "./duckingMirror";

/** Per-key checks for the persisted preferences; a key outside this table is refused. */
const PREFERENCE_CHECKS: Record<keyof DuckingPreferences, (value: unknown) => boolean> = {
  masterEnabled: (v) => typeof v === "boolean",
  keyEnabled: (v) => typeof v === "boolean",
  micEnabled: (v) => typeof v === "boolean",
  osEnabled: (v) => typeof v === "boolean",
  micSensitivity: (v) => typeof v === "number" && Number.isFinite(v),
  osThreshold: (v) => typeof v === "number" && Number.isFinite(v),
  osPort: (v) => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 65535,
  watchList: (v) => Array.isArray(v) && v.every((s) => typeof s === "string"),
};

/** The snapshot the Ducking section exports and imports. */
interface DuckingTransferSnapshot {
  /** The stored preference fields (any subset on import). */
  preferences?: Partial<DuckingPreferences>;
  /** The duck depth, or `null` when the audio engine's accessor is not wired. */
  depth?: number | null;
}

/**
 * Says whether `value` is a plain object.
 * @param value The value to test.
 * @returns `true` for a non-null, non-array object.
 * @example
 * ```ts
 * // module-private; not part of the public API
 * isRecord({});
 * ```
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Builds the settings transfer for the Ducking section: its snapshot is the stored preferences
 * plus the audio engine's duck depth.
 * @param controller The shared controller; its `depth`, `micToggle` and `micSetSensitivity`
 *   seams are read at call time.
 * @returns The transfer the section contributes.
 * @example
 * ```ts
 * declare const controller: DuckSourcesController;
 * const transfer = createDuckingTransfer(controller);
 * transfer.reset();
 * ```
 */
export function createDuckingTransfer(controller: DuckSourcesController): SettingsSectionTransfer {
  /**
   * Merges preferences over the stored ones, persists and applies them, then announces the change.
   * @param preferences The preference fields to merge.
   * @param depth The new duck depth, or `undefined` to leave it.
   * @example
   * ```ts
   * // Runs when the transfer imports a snapshot.
   * declare const controller: DuckSourcesController;
   * createDuckingTransfer(controller).write({ preferences: { keyEnabled: true }, depth: 0.5 });
   * ```
   */
  function apply(preferences: Partial<DuckingPreferences>, depth: number | undefined): void {
    const before = readDuckingMirror(localStorage);
    const merged: DuckingPreferences = { ...before, ...preferences };
    writeDuckingMirror(localStorage, merged);
    controller.applyPreferences(merged);
    controller.micSetSensitivity?.(merged.micSensitivity);
    if (merged.micEnabled !== before.micEnabled && controller.micToggle) {
      const wanted = merged.micEnabled;
      void controller.micToggle(wanted).then((denial) => {
        if (denial !== null && wanted) {
          const denied = { ...readDuckingMirror(localStorage), micEnabled: false };
          writeDuckingMirror(localStorage, denied);
          controller.applyPreferences(denied);
          controller.emitValuesChanged();
        }
      });
    }
    if (depth !== undefined) controller.depth?.set(depth);
    controller.emitValuesChanged();
  }

  return {
    read: () => ({ preferences: readDuckingMirror(localStorage), depth: controller.depth?.get() ?? null }),
    accepts(value) {
      if (!isRecord(value)) return false;
      if (Object.keys(value).some((k) => k !== "preferences" && k !== "depth")) return false;
      const { preferences, depth } = value;
      if (preferences !== undefined) {
        if (!isRecord(preferences)) return false;
        for (const [key, v] of Object.entries(preferences)) {
          const check = (PREFERENCE_CHECKS as Record<string, ((v: unknown) => boolean) | undefined>)[key];
          if (!check || !check(v)) return false;
        }
      }
      if (depth !== undefined && depth !== null) {
        if (typeof depth !== "number" || !(depth >= 0 && depth <= 1)) return false;
      }
      return true;
    },
    write(value) {
      const v = value as DuckingTransferSnapshot;
      apply(v.preferences ?? {}, typeof v.depth === "number" ? v.depth : undefined);
    },
    reset() {
      apply(DEFAULT_DUCKING_PREFERENCES, DEFAULT_DUCK_DEPTH);
    },
  };
}
