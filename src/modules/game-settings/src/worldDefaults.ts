import { deepEqual, type SettingPath, type WireDocument, type WorldSettingsEngine } from "@shadowcat/core";

/** The world-settings leaves the world-defaults categories render a reset arrow for. The world
 * layer is an `Option`-lifted overlay, so a reset is a CLEAR: it writes `null` at the leaf
 * (null and absent are wire-equivalent) and resolution falls through to the system layer, then the
 * engine literal, so the client never writes a resolved literal it would have to know. */
export type WorldDefaultsPath = Exclude<SettingPath, `combat.${string}`>;

/** One world-defaults setting's resolved provenance, as `resolveSettingProvenance` returns it. */
export interface WorldProvenance {
  /** The resolved value. */
  value: unknown;
  /** The layer that supplied it. */
  source: "engine" | "system" | "world" | "scene";
  /** The reset-to-system baseline (the system overlay, else the built-in engine default). */
  systemOrEngine: {
    /** The value a reset restores. */
    value: unknown;
    /** The layer that supplies it. */
    source: "engine" | "system";
  };
}

/** The props every world-defaults category component receives from the panel. */
export interface WorldDefaultsProps {
  /** The world-settings document. */
  ws: WireDocument;
  /** `ws.engine`, cast. */
  wsys: WorldSettingsEngine;
  /** The panel's single-field JSON-pointer write helper. */
  set: (docId: string, path: string, old: unknown, value: unknown) => void;
  /** The panel's world-defaults provenance resolver (scene always `undefined`). */
  prov: (path: SettingPath) => WorldProvenance;
  /** Clears a world-defaults leaf; `old` is the leaf's stored value (the OCC pre-image). */
  resetToSystem: (path: WorldDefaultsPath, old: unknown) => void;
}

/** The stored movement-restriction values, in menu order. */
export const MOVEMENT = ["visible", "revealed", "unrestricted"] as const;
/** The stored grid-kind values, in menu order. */
export const GRID_KIND = ["square", "hex"] as const;
/** The stored movement-model values, in menu order. */
export const MOVEMENT_MODEL = ["grid-stepped", "continuous"] as const;
/** The stored fog-pooling values, in menu order. */
export const FOG_POOLING = ["individual", "shared"] as const;
/** The stored facing-turn-rule values, in menu order. */
export const FACING_TURN_RULE = ["free", "own_turn"] as const;
/** The stored light-mode values, in menu order. */
export const LIGHTMODE = ["environmentLight", "globalIllumination"] as const;
/** The stored diagonal-rule values, in menu order; each is one `DiagonalRule` wire string. */
export const DIAGONAL = ["chebyshev", "alternating", "euclidean", "manhattan", "approximate", "orthogonal"] as const;
/** The stored animation-easing values, in menu order. */
export const EASING = ["easeInOut", "linear"] as const;

/** Label key for each stored movement-restriction value. */
export const MOVEMENT_LABEL: Record<(typeof MOVEMENT)[number], string> = {
  visible: "gameSettings.option.movementRestriction.visible",
  revealed: "gameSettings.option.movementRestriction.revealed",
  unrestricted: "gameSettings.option.movementRestriction.unrestricted",
};
/** Label key for each stored movement-model value. */
export const MOVEMENT_MODEL_LABEL: Record<(typeof MOVEMENT_MODEL)[number], string> = {
  "grid-stepped": "gameSettings.option.movementModel.gridStepped",
  continuous: "gameSettings.option.movementModel.continuous",
};
/** Label key for each stored grid-kind value. */
export const GRID_KIND_LABEL: Record<(typeof GRID_KIND)[number], string> = {
  square: "gameSettings.option.gridKind.square",
  hex: "gameSettings.option.gridKind.hex",
};
/** Label key for each stored light-mode value. */
export const LIGHTMODE_LABEL: Record<(typeof LIGHTMODE)[number], string> = {
  globalIllumination: "gameSettings.option.lightMode.globalIllumination",
  environmentLight: "gameSettings.option.lightMode.environmentLight",
};
/** Label key for each stored diagonal-rule value. */
export const DIAGONAL_LABEL: Record<(typeof DIAGONAL)[number], string> = {
  chebyshev: "gameSettings.option.diagonal.chebyshev",
  alternating: "gameSettings.option.diagonal.alternating",
  euclidean: "gameSettings.option.diagonal.euclidean",
  manhattan: "gameSettings.option.diagonal.manhattan",
  approximate: "gameSettings.option.diagonal.approximate",
  orthogonal: "gameSettings.option.diagonal.orthogonal",
};
/** Label key for each stored easing value. */
export const EASING_LABEL: Record<(typeof EASING)[number], string> = {
  easeInOut: "gameSettings.option.easing.easeInOut",
  linear: "gameSettings.option.easing.linear",
};

/**
 * Whether a setting's reset arrow shows: the world layer authors the leaf and its value differs
 * from the system-or-engine value a reset would restore. A world leaf equal to that fallback
 * changes nothing, so it carries no arrow.
 * @param p The setting's resolved provenance.
 * @returns `true` when the value is a world override that differs from its fallback.
 * @example
 * ```
 * isChanged({ value: true, source: "world", systemOrEngine: { value: false, source: "engine" } }); // true
 * ```
 */
export function isChanged(p: WorldProvenance): boolean {
  return p.source === "world" && !deepEqual(p.value, p.systemOrEngine.value);
}
