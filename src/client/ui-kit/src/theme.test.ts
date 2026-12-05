// @vitest-environment node
// Exercises plain state and pure functions: no component render and no DOM API use, so
// the package-default jsdom environment would be constructed per file and never touched.
import { describe, expect, it } from "vitest";
import {
  BUILTIN_THEMES,
  CONTRAST_PAIRINGS,
  DEFAULT_THEME_ID,
  THEME_TOKEN_NAMES,
  colorThemeTokenNames,
  contrastWarnings,
  themeIsolationCss,
  THEME_ISOLATION_CLASS,
  resolveTheme,
  sanitizeCustomTheme,
  sanitizeCustomThemes,
  wcagContrast,
  type ThemeTokenName,
} from "./theme";

describe("THEME_TOKEN_NAMES", () => {
  it("has no duplicates", () => {
    expect(new Set(THEME_TOKEN_NAMES).size).toBe(THEME_TOKEN_NAMES.length);
  });
});

describe("BUILTIN_THEMES", () => {
  it("starts with the default theme", () => {
    expect(BUILTIN_THEMES[0]!.id).toBe(DEFAULT_THEME_ID);
  });

  it("gives every built-in every token, with no extras", () => {
    const expected = new Set<string>(THEME_TOKEN_NAMES);
    for (const theme of BUILTIN_THEMES) {
      const keys = Object.keys(theme.tokens);
      expect(new Set(keys)).toEqual(expected);
    }
  });

  it("uses only literal token values (no var() chains)", () => {
    for (const theme of BUILTIN_THEMES) {
      for (const value of Object.values(theme.tokens)) {
        expect(value).not.toContain("var(");
      }
    }
  });

  it("has unique ids", () => {
    const ids = BUILTIN_THEMES.map((theme) => theme.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("resolveTheme", () => {
  it("returns the built-in theme for a built-in id", () => {
    expect(resolveTheme("slate-light", {}).id).toBe("slate-light");
  });

  it("falls back to the default theme for an unknown id", () => {
    expect(resolveTheme("no-such-theme", {}).id).toBe(DEFAULT_THEME_ID);
    expect(resolveTheme("", {}).id).toBe(DEFAULT_THEME_ID);
  });

  it("layers custom overrides onto the built-in base", () => {
    const resolved = resolveTheme("custom:mine", {
      mine: { label: "Mine", base: "slate-light", tokens: { accent: "#123456" } },
    });
    expect(resolved.id).toBe("custom:mine");
    expect(resolved.colorScheme).toBe("light");
    expect(resolved.tokens.accent).toBe("#123456");
    expect(resolved.tokens["surface-base"]).toBe(
      BUILTIN_THEMES.find((theme) => theme.id === "slate-light")!.tokens["surface-base"],
    );
  });

  it("uses the user label as the labelKey for a custom theme", () => {
    const resolved = resolveTheme("custom:mine", {
      mine: { label: "Mine", base: "slate-dark", tokens: {} },
    });
    expect(resolved.labelKey).toBe("Mine");
  });

  it("drops unknown token keys from custom overrides", () => {
    const resolved = resolveTheme("custom:mine", {
      mine: {
        label: "Mine",
        base: "slate-dark",
        tokens: { "not-a-token": "red" } as Partial<Record<ThemeTokenName, string>>,
      },
    });
    expect(resolved.tokens).not.toHaveProperty("not-a-token");
  });

  it("drops non-string override values", () => {
    const resolved = resolveTheme("custom:mine", {
      mine: {
        label: "Mine",
        base: "slate-dark",
        tokens: { accent: 42 } as unknown as Partial<Record<ThemeTokenName, string>>,
      },
    });
    expect(resolved.tokens.accent).toBe(
      BUILTIN_THEMES.find((theme) => theme.id === "slate-dark")!.tokens.accent,
    );
  });

  it("falls back to the default base for an unknown custom base", () => {
    const resolved = resolveTheme("custom:mine", {
      mine: { label: "Mine", base: "no-such-base", tokens: {} },
    });
    expect(resolved.colorScheme).toBe("dark");
    expect(resolved.tokens["surface-base"]).toBe(
      BUILTIN_THEMES.find((theme) => theme.id === DEFAULT_THEME_ID)!.tokens["surface-base"],
    );
  });

  it("falls back to the default theme for an unknown custom id", () => {
    expect(resolveTheme("custom:missing", {}).id).toBe(DEFAULT_THEME_ID);
  });
});

describe("sanitizeCustomTheme", () => {
  it("keeps a well-formed theme", () => {
    expect(
      sanitizeCustomTheme({ label: "Mine", base: "slate-dark", tokens: { accent: "#123456" } }),
    ).toEqual({ label: "Mine", base: "slate-dark", tokens: { accent: "#123456" } });
  });

  it("drops unknown token keys", () => {
    const result = sanitizeCustomTheme({
      label: "Mine",
      base: "slate-dark",
      tokens: { accent: "#123456", bogus: "red" },
    });
    expect(result).toEqual({ label: "Mine", base: "slate-dark", tokens: { accent: "#123456" } });
  });

  it("rejects garbage shapes", () => {
    expect(sanitizeCustomTheme(null)).toBeNull();
    expect(sanitizeCustomTheme("slate-dark")).toBeNull();
    expect(sanitizeCustomTheme({ base: "slate-dark", tokens: {} })).toBeNull();
    expect(sanitizeCustomTheme({ label: "Mine", base: "slate-dark", tokens: 7 })).toBeNull();
  });
});

describe("sanitizeCustomThemes", () => {
  it("keeps valid entries and drops garbage ones", () => {
    expect(
      sanitizeCustomThemes({
        good: { label: "Good", base: "slate-dark", tokens: {} },
        bad: "nope",
      }),
    ).toEqual({ good: { label: "Good", base: "slate-dark", tokens: {} } });
  });

  it("returns an empty map for non-object input", () => {
    expect(sanitizeCustomThemes(undefined)).toEqual({});
    expect(sanitizeCustomThemes("nope")).toEqual({});
  });
});

describe("z-popover", () => {
  it("clears the stacking of many dockview floating windows and stays under its drag ghost", () => {
    // dockview-core stacks its n-th floating group at 999 + 2n; a modal built on z-popover must
    // stay clickable above a deep stack of open sheets, and the drag ghost (99999) stays above it.
    const floatingWindowsCovered = 100;
    const dockviewFloatingTop = 999 + 2 * floatingWindowsCovered;
    for (const theme of BUILTIN_THEMES) {
      const z = Number(theme.tokens["z-popover"]);
      expect(z).toBeGreaterThan(dockviewFloatingTop);
      expect(z).toBeLessThan(99999);
    }
  });
});

describe("colorThemeTokenNames", () => {
  it("includes only tokens every built-in gives an opaque color value", () => {
    const names = colorThemeTokenNames();
    expect(names).toContain("accent");
    expect(names).toContain("surface-base");
    expect(names).toContain("text-primary");
    // Translucency, shadow, stacking, and scale tokens are not color-input editable.
    expect(names).not.toContain("scrim");
    expect(names).not.toContain("drop-overlay");
    expect(names).not.toContain("shadow-elevated");
    expect(names).not.toContain("z-popover");
    expect(names).not.toContain("space-1");
    expect(names).not.toContain("font-sans");
  });

  it("border-field is a colour the theme editor can edit", () => {
    expect(colorThemeTokenNames()).toContain("border-field");
  });

  it("pins every curated token to a #rrggbb value in every built-in", () => {
    // The theme editor feeds these values to `<input type="color">`, which
    // accepts only #rrggbb; a curated token drifting to another color syntax
    // must fail here rather than mis-render in the editor.
    for (const theme of BUILTIN_THEMES) {
      for (const name of colorThemeTokenNames()) {
        expect(theme.tokens[name]).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
  });

  it("returns tokens in THEME_TOKEN_NAMES order with no duplicates", () => {
    const names = colorThemeTokenNames();
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(THEME_TOKEN_NAMES.filter((name) => names.includes(name)));
  });
});

describe("wcagContrast", () => {
  it("is 21 for black on white and 1 for identical colors", () => {
    expect(wcagContrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(wcagContrast("#123456", "#123456")).toBe(1);
  });

  it("accepts 3-digit hex", () => {
    expect(wcagContrast("#000", "#fff")).toBeCloseTo(21, 5);
  });

  it("is symmetric", () => {
    expect(wcagContrast("#2d6ee8", "#ffffff")).toBeCloseTo(
      wcagContrast("#ffffff", "#2d6ee8"),
      10,
    );
  });
});

describe("CONTRAST_PAIRINGS", () => {
  it("references only real token names", () => {
    const names = new Set<string>(THEME_TOKEN_NAMES);
    for (const pairing of CONTRAST_PAIRINGS) {
      expect(names.has(pairing.fg)).toBe(true);
      expect(names.has(pairing.bg)).toBe(true);
    }
  });
});

describe("contrastWarnings", () => {
  it("reports no failures for any built-in theme", () => {
    for (const theme of BUILTIN_THEMES) {
      expect(contrastWarnings(theme.tokens)).toEqual([]);
    }
  });

  it("flags a pairing whose ratio falls below its minimum", () => {
    const tokens = {
      ...BUILTIN_THEMES[0]!.tokens,
      "text-primary": BUILTIN_THEMES[0]!.tokens["surface-base"],
    };
    const warnings = contrastWarnings(tokens);
    expect(
      warnings.some((w) => w.fg === "text-primary" && w.bg === "surface-base"),
    ).toBe(true);
  });
});

describe("themeIsolationCss", () => {
  it("re-declares every token at the default theme's value under the isolation class", () => {
    const css = themeIsolationCss();
    const defaults = BUILTIN_THEMES.find((t) => t.id === DEFAULT_THEME_ID)!;
    expect(css.startsWith(`.${THEME_ISOLATION_CLASS} {`)).toBe(true);
    for (const name of THEME_TOKEN_NAMES) {
      expect(css).toContain(`--${name}: ${defaults.tokens[name]};`);
    }
    // Exactly one declaration per token — no more, no fewer: the emitted set
    // can never drift from the token universe in either direction.
    expect(css.match(/--[a-z0-9-]+:/g)).toHaveLength(THEME_TOKEN_NAMES.length);
    // `color-scheme` rides alongside: it inherits like a custom property, so
    // without it native controls inside the subtree would follow the user
    // theme's scheme while the tokens revert to the defaults.
    expect(css).toContain(`color-scheme: ${defaults.colorScheme};`);
  });
});

/** The shared type, motion and rhythm tokens every built-in theme carries, with their values. */
const SCALE_ADDITIONS: Record<string, string> = {
  "font-size-label": "0.875rem",
  "font-size-section": "0.9375rem",
  "font-size-title": "1.125rem",
  "font-size-icon": "1.25rem",
  "font-size-figure": "1.5rem",
  "line-height-body": "1.5",
  "line-height-tight": "1.25",
  "font-weight-label": "500",
  "font-weight-heading": "700",
  "font-weight-bold": "700",
  "font-sans": '"Open Sans", "Open Sans Fallback", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  "font-display": '"Lato", "Lato Fallback", "Open Sans", "Open Sans Fallback", system-ui, sans-serif',
  "font-mono": "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  "space-0-5": "0.125rem",
  "space-1-5": "0.375rem",
  "motion-in": "150ms",
  "motion-out": "120ms",
  "motion-press": "90ms",
  "motion-panel": "200ms",
  "motion-ease": "cubic-bezier(0.2, 0.8, 0.2, 1)",
  "gap-group": "0.5rem",
  "gap-row": "0.75rem",
  "gap-section": "1.5rem",
  "panel-padding": "1rem",
};

describe("shared type, motion and rhythm scale", () => {
  it("the selected border and the danger variants keep their contrast in every built-in theme", () => {
    for (const def of BUILTIN_THEMES) {
      expect(wcagContrast(def.tokens.accent, def.tokens["surface-raised"])).toBeGreaterThanOrEqual(3);
      expect(wcagContrast(def.tokens.danger, def.tokens["surface-raised"])).toBeGreaterThanOrEqual(4.5);
      expect(wcagContrast(def.tokens["on-danger"], def.tokens.danger)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("the quiet button's edge, hover and pressed pairs keep their contrast in every built-in theme", () => {
    for (const def of BUILTIN_THEMES) {
      const tk = def.tokens;
      // The quiet button's border is a non-text UI component boundary: 3:1.
      expect(wcagContrast(tk["text-muted"], tk["surface-raised"])).toBeGreaterThanOrEqual(3);
      // A selected button keeps the resting fill under the pointer, so its accent bar sits on surface-raised.
      expect(wcagContrast(tk.accent, tk["surface-raised"])).toBeGreaterThanOrEqual(3);
      // Hover fills: surface-overlay under text and danger text, accent-active under on-accent.
      expect(wcagContrast(tk["text-primary"], tk["surface-overlay"])).toBeGreaterThanOrEqual(4.5);
      expect(wcagContrast(tk.danger, tk["surface-overlay"])).toBeGreaterThanOrEqual(4.5);
      expect(wcagContrast(tk["on-accent"], tk["accent-active"])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("every built-in theme carries the shared type, motion and rhythm scale", () => {
    for (const def of BUILTIN_THEMES) {
      for (const [name, value] of Object.entries(SCALE_ADDITIONS)) {
        expect(def.tokens[name as ThemeTokenName]).toBe(value);
      }
    }
  });

  it("the theme editor offers none of the scale tokens as a color", () => {
    const colors: string[] = colorThemeTokenNames();
    for (const name of Object.keys(SCALE_ADDITIONS)) expect(colors).not.toContain(name);
  });
});

/** The surfaces a chat card can sit on: `MessageCard`'s `.card` sets no background, so a card shows its panel's surface, which is `surface-base` (dockview's group background) or `surface-raised`. */
const CARD_SURFACES = ["surface-base", "surface-raised"] as const satisfies readonly ThemeTokenName[];

describe("chat card colors", () => {
  it("success and danger text stay readable on the chat card's surfaces in every built-in theme", () => {
    for (const def of BUILTIN_THEMES) {
      for (const surface of CARD_SURFACES) {
        expect(wcagContrast(def.tokens.success, def.tokens[surface])).toBeGreaterThanOrEqual(4.5);
        expect(wcagContrast(def.tokens.danger, def.tokens[surface])).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
