// The `Select` option model and menu cutoff. Lives in a plain module (not a `.svelte`
// module script) so named imports resolve everywhere the tooling compiles: a named
// export from an SFC resolves only through the ambient `*.svelte` default-export shim.

/** One choice of a `Select`. */
export interface SelectOption {
  /** The value reported through `onchange` when this option is picked. */
  value: string;
  /** Translated text shown for the option. */
  label: string;
}

/** Longest list drawn as an app-styled listbox; a longer list falls back to the native select, whose own scrolling and search suit it. */
export const SELECT_MENU_MAX_OPTIONS = 12;
