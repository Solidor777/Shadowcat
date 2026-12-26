import { createSubscriber } from "svelte/reactivity";
import type { SettingsSectionTransfer } from "@shadowcat/core";

/** Per-device 3D-dice appearance override, persisted in `localStorage` (the theme mirror's
 * `readThemeMirror`/`writeThemeMirror` precedent). Empty `color`/`labelColor` mean "use the
 * active theme's accent" — resolved by the caller, not stored here. */
export interface Dice3DDeviceSettings {
  /** Die-body color override, a css `#rrggbb` string, or `""` to use the theme accent. */
  color: string;
  /** Face-label color override, a css `#rrggbb` string, or `""` to use the theme's primary text. */
  labelColor: string;
  /** Surface material preset. */
  material: "plastic" | "metal" | "glass";
}

const STORAGE_KEY = "shadowcat.dice3d";

const DEFAULTS: Dice3DDeviceSettings = { color: "", labelColor: "", material: "plastic" };

/** Called after each write, so a reactive reader reads the stored look again. */
const listeners = new Set<() => void>();
/** Makes a reactive reader of {@link readDice3DSettings} follow writes made elsewhere. */
const subscribe = createSubscriber((update) => {
  listeners.add(update);
  return () => listeners.delete(update);
});

/**
 * Reads the per-device 3D-dice appearance override from `localStorage`. Fail-closed: a
 * missing key, unparseable JSON, or a garbage `material` value all fall back to `DEFAULTS`
 * rather than throwing. Reactive: a reader inside a Svelte derivation reads again after a write.
 * @returns The persisted settings, or `DEFAULTS` if none are stored or storage is unavailable.
 * @example
 * ```ts
 * import { readDice3DSettings } from "@shadowcat/module-dice-3d";
 *
 * readDice3DSettings();
 * ```
 */
export function readDice3DSettings(): Dice3DDeviceSettings {
  subscribe();
  if (typeof localStorage === "undefined") return DEFAULTS;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<Dice3DDeviceSettings>;
    return {
      color: typeof parsed.color === "string" ? parsed.color : DEFAULTS.color,
      labelColor: typeof parsed.labelColor === "string" ? parsed.labelColor : DEFAULTS.labelColor,
      material:
        parsed.material === "metal" || parsed.material === "glass" || parsed.material === "plastic"
          ? parsed.material
          : DEFAULTS.material,
    };
  } catch {
    return DEFAULTS;
  }
}

/**
 * Persists the per-device 3D-dice appearance override to `localStorage`.
 * @param settings The settings to persist.
 * @example
 * ```ts
 * import { writeDice3DSettings } from "@shadowcat/module-dice-3d";
 *
 * writeDice3DSettings({ color: "#2d6ee8", labelColor: "", material: "metal" });
 * ```
 */
export function writeDice3DSettings(settings: Dice3DDeviceSettings): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  for (const listener of listeners) listener();
}

/** A stored die color: `""` for the theme's, or the form the color input takes. */
const STORED_COLOR = /^(#[0-9a-f]{6})?$/i;

/** Per-field checks of an imported or tool-sent look; a field outside this table is refused. */
const FIELD_CHECKS: Record<string, ((value: unknown) => boolean) | undefined> = {
  color: (v) => typeof v === "string" && STORED_COLOR.test(v),
  labelColor: (v) => typeof v === "string" && STORED_COLOR.test(v),
  material: (v) => v === "plastic" || v === "metal" || v === "glass",
};

/** The settings transfer of the dice look section: the settings export, import and reset, and the
 * tools that set a module's settings, all go through it. A written value may hold any of the
 * fields; the others keep their value. */
export const dice3dTransfer: SettingsSectionTransfer = {
  read: () => ({ ...readDice3DSettings() }),
  accepts: (value) =>
    typeof value === "object" && value !== null && !Array.isArray(value) && Object.entries(value).every(([key, v]) => FIELD_CHECKS[key]?.(v) === true),
  write: (value) => writeDice3DSettings({ ...readDice3DSettings(), ...(value as Partial<Dice3DDeviceSettings>) }),
  reset: () => writeDice3DSettings(DEFAULTS),
};
