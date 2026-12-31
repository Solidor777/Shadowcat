<script lang="ts">
  import { untrack } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, TagChips, Select, longPressLabel } from "@shadowcat/ui-kit";
  import { queryAssets, type TokenVisual, type RenderVisual, type VisualTransform, type FaceVisual, type AnimatedSource, type Condition, type GeneratedCrop } from "@shadowcat/core";
  // The random-variant kind nests this same editor for its fallback visual (self-import).
  import VisualKindEditor from "./VisualKindEditor.svelte";

  const ctx = getAppContext();
  const t = ctx.t;

  let {
    conditionOptions,
    onBuild,
    initial,
    allowRandomVariant = true,
  }: {
    /** Whether the "Random variant" kind is offered. The nested fallback editor turns it off:
     * a pool's fallback can never itself be a pool (`TokenVisual::validate` refuses it). */
    allowRandomVariant?: boolean;
    /** `[id, Condition]` pairs from the world's condition registry, populating the face-map
     * editor's condition dropdown. */
    conditionOptions: [string, Condition][];
    /** Called on every editor-state change with the currently buildable `TokenVisual`, or
     * `null` while the active kind's data is incomplete (see `buildVisual`). */
    onBuild: (visual: TokenVisual | null) => void;
    /** Post-create editing: when provided, every editor state initializes FROM this visual
     * (kind plus all per-kind fields, including a `"generated"` arm's art/crop/border/
     * background) instead of the blank create-time defaults. Read once at mount — a host that
     * switches edit targets remounts the editor (`{#key}`) rather than updating this prop. */
    initial?: TokenVisual;
  } = $props();

  // `initial` is read once at mount: the editor owns its state afterward (a host switching edit
  // targets remounts via `{#key}`), so every state below seeds from this untracked snapshot.
  const seed = untrack(() => initial);
  let assetId = $state<string | null>(seed?.kind === "image" ? seed.asset : null);

  /** Editor-local flat state for one `AnimatedSource`; `animSourceToSource` projects it into
   * the wire union, keeping only the fields for the active `sourceType`. */
  type AnimSourceState = {
    /** Which wire variant this source builds into; gates which other fields are read. */
    sourceType: "frames" | "sheet";
    /** Picked frame asset ids, in playback order (`sourceType: "frames"` only). */
    frames: string[];
    /** The sprite-sheet asset id, or `null` until picked (`sourceType: "sheet"` only). */
    sheetAsset: string | null;
    /** Sprite-sheet row count (`sourceType: "sheet"` only). */
    rows: number;
    /** Sprite-sheet column count (`sourceType: "sheet"` only). */
    cols: number;
    /** Sprite-sheet frame count override, or `null` to use `rows * cols`
     * (`sourceType: "sheet"` only). */
    count: number | null;
    /** Playback frames-per-second. */
    fps: number;
    /** Whether playback wraps at the end instead of holding the final frame. */
    loop: boolean;
  };
  /**
   * Fresh, empty `AnimSourceState` (frames mode, no frames picked). Called once at module init
   * and by `resetVisualEditor` for the top-level source, and inline for each new face row's and
   * each generated-art state's own `anim` — every call returns a distinct object, so no two
   * states ever share (alias) the same object.
   * @returns A new `AnimSourceState` with no frames or sheet asset selected.
   * @example
   * ```
   * // private helper; not part of the public API
   * newAnimSourceState(); // { sourceType: "frames", frames: [], sheetAsset: null, rows: 1, cols: 1, count: null, fps: 8, loop: true }
   * ```
   */
  function newAnimSourceState(): AnimSourceState {
    return { sourceType: "frames", frames: [], sheetAsset: null, rows: 1, cols: 1, count: null, fps: 8, loop: true };
  }
  /**
   * Projects the editor's flat `AnimSourceState` into the wire `AnimatedSource` union — the two
   * branches are mutually exclusive (a `"frames"` result carries no sheet fields, a `"sheet"`
   * result carries no `frames` array), mirroring `AnimatedSource`'s tagged-enum shape server-side.
   * @param s The editor's animated-source state to project.
   * @returns The `AnimatedSource` value to embed in a `RenderVisual`/`FaceVisual`.
   * @example
   * ```
   * // private helper; not part of the public API
   * animSourceToSource({ sourceType: "frames", frames: ["a1"], sheetAsset: null, rows: 1, cols: 1, count: null, fps: 8, loop: true });
   * ```
   */
  function animSourceToSource(s: AnimSourceState): AnimatedSource {
    // `[...s.frames]` copies out of the reactive $state array: embedding it by reference would
    // leak a live Proxy into the built document, which `structuredClone` (the instanced-token
    // deep-copy path) cannot clone. Redundant with `ActorsPanel.create()`'s own deep
    // `$state.snapshot` at its only current call site, kept deliberately: this is a general
    // builder, and a future caller that reads its result without also snapshotting would
    // otherwise reintroduce the same leak.
    return s.sourceType === "frames"
      ? { type: "frames", frames: [...s.frames] }
      : { type: "sheet", asset: s.sheetAsset ?? "", rows: s.rows, cols: s.cols, count: s.count };
  }

  /**
   * Shared "frames-nonempty AND sheet-asset-present" completeness check for an animated source,
   * used both per-face-row and for the top-level animated kind — an incomplete source (no frames
   * picked / no sheet asset) must block the whole visual, not silently persist an empty one.
   * @param anim The animated-source editor state to check.
   * @returns `true` iff `anim` has enough data to build a valid `AnimatedSource`.
   * @example
   * ```
   * // private helper; not part of the public API
   * animSourceComplete({ sourceType: "frames", frames: [], sheetAsset: null, rows: 1, cols: 1, count: null, fps: 8, loop: true }); // false
   * ```
   */
  function animSourceComplete(anim: AnimSourceState): boolean {
    return (anim.sourceType === "frames" && anim.frames.length > 0) || (anim.sourceType === "sheet" && !!anim.sheetAsset);
  }

  /** Editor-local state for one art slot's `VisualTransform`. It belongs to the SLOT (the
   * top-level visual, a face row, or the generated art), not to the slot's image-or-animated
   * kind, so switching kind keeps the framing. */
  type TransformState = {
    /** Horizontal anchor fraction; `0.5` is centered. Not clamped, matching the server. */
    anchorX: number;
    /** Vertical anchor fraction; `0.5` is centered. Not clamped, matching the server. */
    anchorY: number;
    /** Art size multiplier against the token's box; must be finite and positive to build. */
    scale: number;
    /** Multiply tint as a css `#rrggbb` string, or `null` for none. */
    tint: string | null;
    /** Degrees the art faces as drawn, in the token rotation convention (0 right, 90 down, 180 left,
     * 270 up); any finite number, normalised into `[0, 360)` when built. `0` is the default. */
    facing: number;
  };
  /**
   * Fresh `TransformState` at the default framing (centered, unscaled, untinted). Every call
   * returns a distinct object — the same no-aliasing rule as `newAnimSourceState`.
   * @returns A new default `TransformState`.
   * @example
   * ```
   * // private helper; not part of the public API
   * newTransformState(); // { anchorX: 0.5, anchorY: 0.5, scale: 1, tint: null, facing: 0 }
   * ```
   */
  function newTransformState(): TransformState {
    return { anchorX: 0.5, anchorY: 0.5, scale: 1, tint: null, facing: 0 };
  }
  /**
   * The inverse projection of `buildTransform`: unfolds a wire `VisualTransform` into editor
   * state, for `initial`-driven initialization. An absent transform unfolds as the default.
   * @param t The wire transform to unfold, or absent.
   * @returns A fresh `TransformState` projecting back onto `t` via `buildTransform`.
   * @example
   * ```
   * // private helper; not part of the public API
   * transformStateFrom({ anchor: { x: 0.5, y: 0.75 }, scale: 1.5, tint: "#ff8800", facing: 270 });
   * ```
   */
  function transformStateFrom(t: VisualTransform | null | undefined): TransformState {
    return t ? { anchorX: t.anchor.x, anchorY: t.anchor.y, scale: t.scale, tint: t.tint ?? null, facing: t.facing ?? 0 } : newTransformState();
  }
  /**
   * Whether a transform state builds into a `VisualTransform` the server and `resolveTokenVisual`
   * accept: finite anchors, a finite facing and a finite positive scale (a cleared number input reads as `0`/`NaN`
   * and blocks the build rather than emitting a visual the renderer would reject).
   * @param s The transform editor state to check.
   * @returns `true` iff `s` is acceptable.
   * @example
   * ```
   * // private helper; not part of the public API
   * transformComplete({ anchorX: 0.5, anchorY: 0.5, scale: 0, tint: null, facing: 0 }); // false
   * ```
   */
  function transformComplete(s: TransformState): boolean {
    return Number.isFinite(s.anchorX) && Number.isFinite(s.anchorY) && Number.isFinite(s.scale) && s.scale > 0 && Number.isFinite(s.facing);
  }
  /**
   * Projects a transform state into the object spread into an image/animated visual literal:
   * `{ transform }` when the framing differs from the default, otherwise `{}` — so a default
   * framing emits NO `transform` key and builds a visual identical to one authored without the
   * disclosure.
   * @param s The transform editor state to project.
   * @returns `{ transform: VisualTransform }` or an empty object.
   * @example
   * ```
   * // private helper; not part of the public API
   * buildTransform({ anchorX: 0.5, anchorY: 0.5, scale: 2, tint: null, facing: 0 }); // { transform: { anchor: { x: 0.5, y: 0.5 }, scale: 2 } }
   * ```
   */
  function buildTransform(s: TransformState): {
    /** The authored framing; absent for the default. */
    transform?: VisualTransform;
  } {
    if (s.anchorX === 0.5 && s.anchorY === 0.5 && s.scale === 1 && s.tint === null && s.facing === 0) return {};
    // Normalised into [0, 360), the range the server accepts; a facing of 0 (or any multiple of 360) emits no key.
    const facing = ((s.facing % 360) + 360) % 360;
    return { transform: { anchor: { x: s.anchorX, y: s.anchorY }, scale: s.scale, ...(s.tint === null ? {} : { tint: s.tint }), ...(facing === 0 ? {} : { facing }) } };
  }

  /** Editor-local state for one row of a `"faces"`-kind visual's face map. */
  type FaceRowState = {
    /** The face name this row is keyed under in the built `faces` map. */
    name: string;
    /** Which of the row's own fields (`asset` vs `anim`) `faceRowToVisual` projects. */
    kind: "image" | "animated";
    /** The picked image asset id (`kind: "image"` only). */
    asset: string | null;
    /** The row's own animated-source editor state (`kind: "animated"` only). */
    anim: AnimSourceState;
    /** The row's art framing, applied to whichever kind the row builds. */
    transform: TransformState;
  };
  /**
   * Projects one face-row's editor state into the `FaceVisual` stored under its name in the
   * built `faces` map — the face-row-scoped mirror of `buildVisual`'s image/animated branches.
   * An `"image"` row's `anim` state and an `"animated"` row's `asset` field are never read here
   * (only `f.kind` decides which literal is built), so switching a row's own `kind` can never
   * leak a sibling field into the emitted value: `FaceVisual` is `RenderVisual`,
   * a Rust internally-tagged enum whose variants
   * cannot carry each other's fields.
   * @param f The face-row editor state to project.
   * @returns The `FaceVisual` to store under this row's name.
   * @example
   * ```
   * // private helper; not part of the public API
   * faceRowToVisual({ name: "front", kind: "image", asset: "a1", anim: newAnimSourceState(), transform: newTransformState() });
   * ```
   */
  function faceRowToVisual(f: FaceRowState): FaceVisual {
    return f.kind === "image"
      ? { kind: "image", asset: f.asset ?? "", ...buildTransform(f.transform) }
      : { kind: "animated", source: animSourceToSource(f.anim), fps: f.anim.fps, loop: f.anim.loop, ...buildTransform(f.transform) };
  }
  /**
   * Whether a face row has enough data to be included in a save — an `"image"` row needs a
   * picked `asset`; an `"animated"` row defers to `animSourceComplete` on its own `anim` state.
   * Read by `buildVisual`'s faces branch, which nulls the WHOLE visual (not just this row) if any
   * row fails this check.
   * @param f The face-row editor state to check.
   * @returns `true` iff this row has enough data for its current `kind` to be saved.
   * @example
   * ```
   * // private helper; not part of the public API
   * faceRowComplete({ name: "front", kind: "image", asset: "a1", anim: newAnimSourceState(), transform: newTransformState() }); // true
   * ```
   */
  function faceRowComplete(f: FaceRowState): boolean {
    return transformComplete(f.transform) && (f.kind === "image" ? !!f.asset : animSourceComplete(f.anim));
  }

  /**
   * The inverse projection of `animSourceToSource`: rebuilds a flat `AnimSourceState` from a wire
   * `AnimatedSource` (plus the `fps`/`loop` the source itself does not carry), for `initial`-driven
   * initialization. Unused sibling fields take `newAnimSourceState`'s defaults, so the returned
   * state is indistinguishable from one the user filled in by hand.
   * @param source The wire `AnimatedSource` to unfold.
   * @param fps The playback frames-per-second stored alongside the source.
   * @param loop Whether playback wraps at the end.
   * @returns A fresh `AnimSourceState` projecting back onto `source` via `animSourceToSource`.
   * @example
   * ```
   * // private helper; not part of the public API
   * animSourceStateFrom({ type: "frames", frames: ["a1"] }, 8, true);
   * ```
   */
  function animSourceStateFrom(source: AnimatedSource, fps: number, loop: boolean): AnimSourceState {
    return source.type === "frames"
      ? { sourceType: "frames", frames: [...source.frames], sheetAsset: null, rows: 1, cols: 1, count: null, fps, loop }
      : { sourceType: "sheet", frames: [], sheetAsset: source.asset, rows: source.rows, cols: source.cols, count: source.count, fps, loop };
  }

  /**
   * Unfolds a `"faces"`-kind `initial` visual's `faces` map into one editor row per face, each
   * with its OWN `anim` state (never shared — the same no-aliasing rule as `newAnimSourceState`).
   * A face whose visual is neither `"image"` nor `"animated"` — `FaceVisual` is `RenderVisual`,
   * whose wire type admits a `"generated"` face this editor's per-row image-or-animated machinery
   * cannot represent — fails closed to an INCOMPLETE placeholder row (no asset), so `buildVisual`
   * blocks the save rather than silently dropping that face's art.
   * @param faces The `faces` map of a `"faces"`-kind `initial` visual.
   * @returns One fresh `FaceRowState` per entry, keyed under the same names.
   * @example
   * ```
   * // private helper; not part of the public API
   * faceRowStatesFrom({ front: { kind: "image", asset: "a1" } });
   * ```
   */
  function faceRowStatesFrom(faces: Record<string, FaceVisual>): FaceRowState[] {
    return Object.entries(faces).map(([name, v]): FaceRowState => {
      if (v.kind === "image") return { name, kind: "image", asset: v.asset, anim: newAnimSourceState(), transform: transformStateFrom(v.transform) };
      if (v.kind === "animated") return { name, kind: "animated", asset: null, anim: animSourceStateFrom(v.source, v.fps, v.loop), transform: transformStateFrom(v.transform) };
      return { name, kind: "image", asset: null, anim: newAnimSourceState(), transform: newTransformState() };
    });
  }

  /** Editor-local flat state for the `"generated"` kind — the framed art (image-or-animated, the
   * same shape as one face row's own fields) plus the crop and the optional border/background. */
  type GeneratedState = {
    /** Which of the state's own fields (`asset` vs `anim`) `buildVisual` projects into `art`. */
    artKind: "image" | "animated";
    /** The picked art asset id (`artKind: "image"` only). */
    asset: string | null;
    /** The art's own animated-source editor state (`artKind: "animated"` only). */
    anim: AnimSourceState;
    /** The art's own framing (anchor/scale/tint), applied before the crop. */
    transform: TransformState;
    /** The shape the art is cropped to. */
    crop: GeneratedCrop;
    /** Whether a decorative border ring is emitted (`buildVisual` reads the color/width only
     * when this is set). */
    borderOn: boolean;
    /** Border ring color, a css `#rrggbb` string (`borderOn` only). */
    borderColor: string;
    /** Border ring width, in token-fraction px (`borderOn` only). */
    borderWidth: number;
    /** Whether a background fill is emitted (`buildVisual` reads the color only when set). */
    backgroundOn: boolean;
    /** Background fill color, a css `#rrggbb` string (`backgroundOn` only). */
    backgroundColor: string;
  };
  /**
   * Fresh, empty `GeneratedState` (circle crop, no art, border/background off but pre-filled with
   * sensible defaults so enabling one needs no further input). Every call returns a distinct
   * object — the same no-aliasing rule as `newAnimSourceState`.
   * @returns A new `GeneratedState` with no art selected.
   * @example
   * ```
   * // private helper; not part of the public API
   * newGeneratedState(); // { artKind: "image", asset: null, ..., crop: "circle", borderOn: false, ... }
   * ```
   */
  function newGeneratedState(): GeneratedState {
    return { artKind: "image", asset: null, anim: newAnimSourceState(), transform: newTransformState(), crop: "circle", borderOn: false, borderColor: "#ff8800", borderWidth: 0.06, backgroundOn: false, backgroundColor: "#102030" };
  }
  /**
   * Unfolds a `"generated"`-kind `initial` visual into its `GeneratedState`, for `initial`-driven
   * initialization. A garbled nested-`generated` `art` (the wire type cannot forbid it;
   * `resolveTokenVisual` fails closed on it) unfolds as an `"image"` art with NO asset — an
   * incomplete state that blocks the save rather than re-emitting a visual the renderer would
   * reject.
   * @param v The `"generated"`-kind `initial` visual to unfold.
   * @returns A fresh `GeneratedState` carrying `v`'s art/crop/border/background.
   * @example
   * ```
   * // private helper; not part of the public API
   * generatedStateFrom({ kind: "generated", art: { kind: "image", asset: "a1" }, crop: "circle", border: null, background: null });
   * ```
   */
  function generatedStateFrom(v: Extract<TokenVisual, { /** Narrows `TokenVisual` to its `"generated"` union member. */ kind: "generated" }>): GeneratedState {
    return {
      artKind: v.art.kind === "animated" ? "animated" : "image",
      asset: v.art.kind === "image" ? v.art.asset : null,
      anim: v.art.kind === "animated" ? animSourceStateFrom(v.art.source, v.art.fps, v.art.loop) : newAnimSourceState(),
      transform: v.art.kind === "generated" ? newTransformState() : transformStateFrom(v.art.transform),
      crop: v.crop,
      borderOn: v.border !== null,
      borderColor: v.border?.color ?? "#ff8800",
      borderWidth: v.border?.width ?? 0.06,
      backgroundOn: v.background !== null,
      backgroundColor: v.background?.color ?? "#102030",
    };
  }
  /**
   * The `"generated"` kind's art completeness check — the editor-side mirror of the acceptance
   * rule `resolveTokenVisual` enforces at the render boundary (`isValidGeneratedArt`):
   * an image art needs a picked asset; an animated art needs both a playable source
   * (`animSourceComplete`) AND a finite positive `fps` (`isValidAnimated`).
   * @param g The generated-kind editor state to check.
   * @returns `true` iff `g`'s art builds into a `RenderVisual` the renderer would accept.
   * @example
   * ```
   * // private helper; not part of the public API
   * generatedArtComplete(newGeneratedState()); // false
   * ```
   */
  function generatedArtComplete(g: GeneratedState): boolean {
    if (!transformComplete(g.transform)) return false;
    if (g.artKind === "image") return !!g.asset;
    return animSourceComplete(g.anim) && Number.isFinite(g.anim.fps) && g.anim.fps > 0;
  }

  /** Editor-local state for the `"randomVariant"` kind: the pool's filter plus the nested
   * fallback editor's latest built visual. */
  type RandomVariantState = {
    /** The `asset_folder` document id the pool is restricted to (its subtree), or `null` for the
     * whole world. */
    folder: string | null;
    /** Tags every pool member must carry. */
    tags: string[];
  };
  /**
   * Fresh `RandomVariantState` (whole world, no tags). Every call returns a distinct object.
   * @returns A new default `RandomVariantState`.
   * @example
   * ```
   * // private helper; not part of the public API
   * newRandomVariantState(); // { folder: null, tags: [] }
   * ```
   */
  function newRandomVariantState(): RandomVariantState {
    return { folder: null, tags: [] };
  }

  // Every state below seeds from `seed`, the one-time snapshot of the `initial` prop.
  let visualKind = $state<"image" | "faces" | "animated" | "generated" | "randomVariant">(seed?.kind ?? "image");
  let rv = $state<RandomVariantState>(seed?.kind === "randomVariant" ? { folder: seed.filter.folder ?? null, tags: [...seed.filter.tags] } : newRandomVariantState());
  /** The nested fallback editor's latest built visual (`null` while incomplete). `$state.raw`:
   * the value is a finished object this editor never mutates, and deep-proxying it would leak a
   * reactive Proxy into the built document (see `animSourceToSource`). */
  let rvFallback = $state.raw<TokenVisual | null>(null);
  /** The fallback editor's seed, read once at mount from a `"randomVariant"` `initial`. */
  const rvFallbackInitial = seed?.kind === "randomVariant" ? seed.fallback : undefined;
  /** The deterministic preview of the pool: the first image the filter matches (the same asset
   * `queryAssets` lists first, never a live random pick), `null` while none matches or loading. */
  let rvPreviewAsset = $state<string | null>(null);
  /** Monotonic marker: a slower earlier preview query must not overwrite a newer one. */
  let rvPreviewGeneration = 0;
  /** The `asset_folder` documents offered by the pool's folder select, in document order. */
  const subscribeFolders = createSubscriber((update) => ctx.documents.subscribe(update));
  const folderDocs = $derived.by(() => {
    subscribeFolders();
    return ctx.documents.query("asset_folder");
  });
  let topAnim = $state<AnimSourceState>(seed?.kind === "animated" ? animSourceStateFrom(seed.source, seed.fps, seed.loop) : newAnimSourceState());
  let topTransform = $state<TransformState>(seed?.kind === "image" || seed?.kind === "animated" ? transformStateFrom(seed.transform) : newTransformState());
  let faceRows = $state<FaceRowState[]>(seed?.kind === "faces" ? faceRowStatesFrom(seed.faces) : []);
  let defaultFace = $state(seed?.kind === "faces" ? seed.default : "");
  // The choosable face names: the blank placeholder plus each distinct non-empty name. A face row
  // still being typed (empty name) or sharing a name offers no extra choice, and `Select` keys its
  // options by value, so they must be unique.
  const faceNameOptions = $derived([
    { value: "", label: "—" },
    ...[...new Set(faceRows.map((f) => f.name).filter((name) => name !== ""))].map((name) => ({ value: name, label: name })),
  ]);
  let faceMapRows = $state<{
    /** The condition registry id this row maps from; `""` when unset. */
    conditionId: string;
    /** The face name this row maps to; `""` when unset, or stale if the named face was since
     * renamed/removed (dropped by `buildVisual`, not fatal). */
    faceName: string;
  }[]>(
    seed?.kind === "faces" && seed.faceMap
      ? Object.entries(seed.faceMap).map(([conditionId, faceName]) => ({ conditionId, faceName }))
      : [],
  );
  let gen = $state<GeneratedState>(seed?.kind === "generated" ? generatedStateFrom(seed) : newGeneratedState());

  /**
   * Builds the `TokenVisual` the host should save (via `onBuild`), or `null` when the current
   * `visualKind`'s data is incomplete — the host's submit button is disabled on `null`, so an
   * incomplete visual is never persisted.
   *
   * Each per-kind branch returns a **fresh object literal carrying only that kind's own
   * fields**, never a mutated copy of a previous kind's result — so switching `visualKind` (or a
   * face row's own `kind`, via `faceRowToVisual` above) can never leave a stale sibling field from
   * the PREVIOUS kind in the emitted value: an `"image"` result has no `faces`/`source` field to
   * go stale, an `"animated"` result has no `asset`/`faces` field, and a `"faces"` result's own
   * per-face entries have the same one-literal-per-kind property. This mirrors `TokenVisual`'s
   * wire shape — a Rust internally-tagged enum whose
   * variants cannot carry each other's fields, so there is no representable "stale sibling" state
   * on either side of the wire.
   * - `"image"`: `assetId` alone; `null` if nothing is picked.
   * - `"animated"`: the top-level `AnimSourceState` projected via `animSourceToSource`; `null` if
   *   `animSourceComplete` says the source is incomplete.
   * - `"faces"`: every `faceRows` entry projected via `faceRowToVisual`, keyed by name; `null` if
   *   there are zero rows, a blank or duplicate name, an incomplete row (`faceRowComplete`), or
   *   `defaultFace` no longer names a current row. A stale `faceMapRows` entry (naming a
   *   since-renamed/removed face) is DROPPED from the built `faceMap` rather than nulling the
   *   whole visual — the one recoverable case among these.
   * - `"generated"`: the art projected from `gen`'s image-or-animated fields (the face-row
   *   pattern one level down) plus the crop and the enabled-only border/background; `null` if
   *   `generatedArtComplete` rejects the art, or an enabled border's width fails the same
   *   finite-positive rule `resolveTokenVisual` enforces — so an emitted visual always passes the
   *   renderer's own acceptance.
   * @returns The `TokenVisual` to report to the host, or `null` if the current kind's data is
   * incomplete.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from the `$effect` below on every
   * // relevant state change, not called directly
   * buildVisual(); // { kind: "image", asset: "a1" } | null
   * ```
   */
  function buildVisual(): TokenVisual | null {
    if (visualKind === "image") return assetId && transformComplete(topTransform) ? { kind: "image", asset: assetId, ...buildTransform(topTransform) } : null;
    if (visualKind === "animated") {
      if (!animSourceComplete(topAnim) || !transformComplete(topTransform)) return null;
      return { kind: "animated", source: animSourceToSource(topAnim), fps: topAnim.fps, loop: topAnim.loop, ...buildTransform(topTransform) };
    }
    if (visualKind === "generated") {
      if (!generatedArtComplete(gen)) return null;
      if (gen.borderOn && (!Number.isFinite(gen.borderWidth) || gen.borderWidth <= 0)) return null;
      const art: RenderVisual =
        gen.artKind === "image"
          ? { kind: "image", asset: gen.asset ?? "", ...buildTransform(gen.transform) }
          : { kind: "animated", source: animSourceToSource(gen.anim), fps: gen.anim.fps, loop: gen.anim.loop, ...buildTransform(gen.transform) };
      return {
        kind: "generated",
        art,
        crop: gen.crop,
        border: gen.borderOn ? { color: gen.borderColor, width: gen.borderWidth } : null,
        background: gen.backgroundOn ? { color: gen.backgroundColor } : null,
      };
    }
    if (visualKind === "randomVariant") {
      if (!rvFallback) return null;
      return { kind: "randomVariant", filter: { ...(rv.folder ? { folder: rv.folder } : {}), tags: [...rv.tags] }, fallback: rvFallback };
    }
    if (faceRows.length === 0 || !defaultFace || faceRows.some((f) => !f.name)) return null;
    const names = faceRows.map((f) => f.name);
    const uniqueNames = new Set(names);
    if (uniqueNames.size !== names.length) return null; // duplicate face names collapse silently otherwise
    if (faceRows.some((f) => !faceRowComplete(f))) return null;
    if (!uniqueNames.has(defaultFace)) return null; // defaultFace must reference a current row (no stale reference)
    const faces: Record<string, FaceVisual> = {};
    for (const f of faceRows) faces[f.name] = faceRowToVisual(f);
    // A stale faceMap row (faceName no longer present after a rename/removal) is dropped,
    // not fatal — recoverable, unlike a stale defaultFace which blocks the whole save.
    const mapped = faceMapRows.filter((r) => r.conditionId && r.faceName && uniqueNames.has(r.faceName));
    const faceMap = mapped.length > 0 ? Object.fromEntries(mapped.map((r) => [r.conditionId, r.faceName])) : null;
    return { kind: "faces", faces, default: defaultFace, faceMap };
  }

  /**
   * Clears every editor `$state` back to the blank create-time defaults (kind `"image"`, no
   * asset, no top-level anim source, no face rows, no generated-art state) — NOT back to the
   * `initial` prop's value: the only caller is the create form's post-create reset, where no
   * `initial` is passed. Called only by the exported `reset()` below.
   * @returns Nothing; mutates the component's own `$state` fields.
   * @example
   * ```
   * // private helper; not part of the public API — invoked only by the exported `reset()`
   * resetVisualEditor();
   * ```
   */
  function resetVisualEditor(): void {
    visualKind = "image";
    topAnim = newAnimSourceState();
    topTransform = newTransformState();
    faceRows = [];
    defaultFace = "";
    faceMapRows = [];
    assetId = null;
    gen = newGeneratedState();
    rv = newRandomVariantState();
    rvFallback = null;
    rvPreviewAsset = null;
  }

  /**
   * Instance export: the host resets the editor after a successful create, via
   * `bind:this={visualEditor}` in `ActorsPanel` (`visualEditor?.reset()`).
   * @returns Nothing; delegates to `resetVisualEditor`.
   * @example
   * ```
   * // public instance method; called by the host through `bind:this`
   * declare const visualEditor: { reset(): void };
   * visualEditor.reset();
   * ```
   */
  export function reset(): void {
    resetVisualEditor();
  }

  // Continuously report the current built visual (or null when incomplete) to the host, which
  // gates its submit button and consumes it at create time. buildVisual reads every editor
  // $state, so this effect re-emits on any change, keeping `onBuild` synced with every field.
  $effect(() => {
    onBuild(buildVisual());
  });

  // The pool's live preview: re-queries on every filter change while the kind is selected and
  // shows the first match. The query reads `rv` synchronously (the effect's dependencies) before
  // awaiting; `rvPreviewGeneration` drops a stale response.
  $effect(() => {
    if (visualKind !== "randomVariant") return;
    const query = { folder: rv.folder ?? undefined, recursive: rv.folder ? true : undefined, tags: rv.tags.length > 0 ? [...rv.tags] : undefined, kind: "image" as const, sort: "modified" as const, limit: 1 };
    const generation = ++rvPreviewGeneration;
    void queryAssets(ctx.world, query)
      .then((page) => {
        if (generation === rvPreviewGeneration) rvPreviewAsset = page.items[0]?.id ?? null;
      })
      .catch(() => {
        if (generation === rvPreviewGeneration) rvPreviewAsset = null;
      });
  });
</script>

<div class="field">{t("actors.visualKind")}
  <Select
    label={t("actors.visualKind")}
    options={[
      { value: "image", label: t("actors.visualKindImage") },
      { value: "faces", label: t("actors.visualKindFaces") },
      { value: "animated", label: t("actors.visualKindAnimated") },
      { value: "generated", label: t("actors.visualKindGenerated") },
      ...(allowRandomVariant ? [{ value: "randomVariant", label: t("actors.visualKindRandomVariant") }] : []),
    ]}
    value={visualKind}
    onchange={(next) => (visualKind = next as typeof visualKind)}
  />
</div>

{#snippet assetPicker(selected: string | null, onPick: (id: string) => void)}
  <div class="picker">
    {#if selected}
      <img class="current" src={ctx.assets.url(selected)} alt="" />
    {/if}
    <button
      type="button"
      data-testid="visual-pick"
      onclick={() =>
        void ctx.pickAsset({ kind: "image" }).then((id) => {
          if (id) onPick(id);
        })}
    >{t("actors.pickAsset")}</button>
  </div>
{/snippet}

{#snippet animatedEditor(anim: AnimSourceState)}
  <div class="field">{t("actors.animSourceType")}
    <Select
      label={t("actors.animSourceType")}
      options={[
        { value: "frames", label: t("actors.animSourceFrames") },
        { value: "sheet", label: t("actors.animSourceSheet") },
      ]}
      value={anim.sourceType}
      onchange={(next) => (anim.sourceType = next as typeof anim.sourceType)}
    />
  </div>
  {#if anim.sourceType === "frames"}
    <button
      type="button"
      data-testid="visual-pick-frames"
      title={t("actors.animFramesHint")} use:longPressLabel={{ label: t("actors.animFramesHint") }}
      onclick={() =>
        void ctx.pickAsset({ kind: "image", multiple: true }).then((ids) => {
          if (ids) anim.frames = ids;
        })}
    >{t("actors.pickFrames")}</button>
    <ol class="frame-list">
      {#each anim.frames as f, i (i)}
        <li><img src={ctx.assets.url(f)} alt="" /> <button type="button" onclick={() => (anim.frames = anim.frames.filter((_: string, j: number) => j !== i))}>{t("actors.animRemoveFrame")}</button></li>
      {/each}
    </ol>
  {:else}
    {@render assetPicker(anim.sheetAsset, (id: string) => (anim.sheetAsset = id))}
    <label>{t("actors.animRows")} <input type="number" min="1" step="1" bind:value={anim.rows} /></label>
    <label>{t("actors.animCols")} <input type="number" min="1" step="1" bind:value={anim.cols} /></label>
    <label>{t("actors.animCount")} <input type="number" min="1" step="1" value={anim.count ?? ""} onchange={(e) => (anim.count = e.currentTarget.value ? Number(e.currentTarget.value) : null)} oninput={(e) => (anim.count = e.currentTarget.value ? Number(e.currentTarget.value) : null)} /></label>
  {/if}
  <!-- value + onchange/oninput (not bind:value): bind:value on a number input reacts only to input events; explicit handlers keep this in sync with `fireEvent.change` in tests too. -->
  <label>{t("actors.animFps")} <input type="number" min="1" step="1" aria-label={t("actors.animFps")} value={anim.fps} onchange={(e) => (anim.fps = Number(e.currentTarget.value))} oninput={(e) => (anim.fps = Number(e.currentTarget.value))} /></label>
  <label><input type="checkbox" bind:checked={anim.loop} /> {t("actors.animLoop")}</label>
{/snippet}

{#snippet transformEditor(s: TransformState)}
  <details class="transform-editor">
    <summary>{t("actors.transformAdvanced")}</summary>
    <!-- value + onchange/oninput (not bind:value): same fireEvent.change test-sync reason as the animated source's numeric inputs above. -->
    <!-- step="any": the authored values are arbitrary fractions, and a step mismatch would make the host form refuse to submit. -->
    <label title={t("actors.transformAnchorXHint")} use:longPressLabel={{ label: t("actors.transformAnchorXHint") }}>{t("actors.transformAnchorX")}
      <input type="number" step="any" aria-label={t("actors.transformAnchorX")} value={s.anchorX} onchange={(e) => (s.anchorX = Number(e.currentTarget.value))} oninput={(e) => (s.anchorX = Number(e.currentTarget.value))} />
    </label>
    <label title={t("actors.transformAnchorYHint")} use:longPressLabel={{ label: t("actors.transformAnchorYHint") }}>{t("actors.transformAnchorY")}
      <input type="number" step="any" aria-label={t("actors.transformAnchorY")} value={s.anchorY} onchange={(e) => (s.anchorY = Number(e.currentTarget.value))} oninput={(e) => (s.anchorY = Number(e.currentTarget.value))} />
    </label>
    <label title={t("actors.transformScaleHint")} use:longPressLabel={{ label: t("actors.transformScaleHint") }}>{t("actors.transformScale")}
      <input type="number" min="0.01" step="any" aria-label={t("actors.transformScale")} value={s.scale} onchange={(e) => (s.scale = Number(e.currentTarget.value))} oninput={(e) => (s.scale = Number(e.currentTarget.value))} />
    </label>
    <label>{t("actors.transformTint")}
      <input type="color" aria-label={t("actors.transformTint")} value={s.tint ?? "#ffffff"} onchange={(e) => (s.tint = e.currentTarget.value)} oninput={(e) => (s.tint = e.currentTarget.value)} />
    </label>
    <button type="button" disabled={s.tint === null} onclick={() => (s.tint = null)}>{t("actors.transformClearTint")}</button>
    <div class="field">{t("actors.transformFacing")}
      <Select
        label={t("actors.transformFacing")}
        options={[
          { value: "0", label: t("actors.transformFacingRight") },
          { value: "90", label: t("actors.transformFacingDown") },
          { value: "180", label: t("actors.transformFacingLeft") },
          { value: "270", label: t("actors.transformFacingUp") },
          { value: "", label: t("actors.transformFacingOther") },
        ]}
        value={[0, 90, 180, 270].includes(s.facing) ? String(s.facing) : ""}
        onchange={(next) => { if (next !== "") s.facing = Number(next); }}
      />
    </div>
    <label title={t("actors.transformFacingDegreesHint")} use:longPressLabel={{ label: t("actors.transformFacingDegreesHint") }}>{t("actors.transformFacingDegrees")}
      <input type="number" step="any" aria-label={t("actors.transformFacingDegrees")} value={s.facing} onchange={(e) => (s.facing = Number(e.currentTarget.value))} oninput={(e) => (s.facing = Number(e.currentTarget.value))} />
    </label>
  </details>
{/snippet}

{#if visualKind === "image"}
  {@render assetPicker(assetId, (id: string) => (assetId = id))}
  {@render transformEditor(topTransform)}
{:else if visualKind === "animated"}
  {@render animatedEditor(topAnim)}
  {@render transformEditor(topTransform)}
{:else if visualKind === "generated"}
  <div class="generated-editor">
    <!-- The art sub-editor is the face-row pattern one level down: an image-or-animated kind
         select gating the same `assetPicker`/`animatedEditor` snippets each face row nests. -->
    <div class="field">{t("actors.genArt")}
      <Select
        label={t("actors.genArt")}
        options={[
          { value: "image", label: t("actors.visualKindImage") },
          { value: "animated", label: t("actors.visualKindAnimated") },
        ]}
        value={gen.artKind}
        onchange={(next) => (gen.artKind = next as typeof gen.artKind)}
      />
    </div>
    {#if gen.artKind === "image"}
      {@render assetPicker(gen.asset, (id: string) => (gen.asset = id))}
    {:else}
      {@render animatedEditor(gen.anim)}
    {/if}
    {@render transformEditor(gen.transform)}
    <div class="field">{t("actors.genCrop")}
      <Select
        label={t("actors.genCrop")}
        options={[
          { value: "circle", label: t("actors.shapeCircle") },
          { value: "square", label: t("actors.shapeSquare") },
        ]}
        value={gen.crop}
        onchange={(next) => (gen.crop = next as GeneratedCrop)}
      />
    </div>
    <label><input type="checkbox" bind:checked={gen.borderOn} /> {t("actors.genBorder")}</label>
    {#if gen.borderOn}
      <label>{t("actors.genBorderColor")}
        <input type="color" aria-label={t("actors.genBorderColor")} value={gen.borderColor} onchange={(e) => (gen.borderColor = e.currentTarget.value)} oninput={(e) => (gen.borderColor = e.currentTarget.value)} />
      </label>
      <!-- value + onchange/oninput (not bind:value): same fireEvent.change test-sync reason as the animated source's numeric inputs above. -->
      <label title={t("actors.genBorderWidthHint")} use:longPressLabel={{ label: t("actors.genBorderWidthHint") }}>{t("actors.genBorderWidth")}
        <input type="number" min="0.01" step="0.01" aria-label={t("actors.genBorderWidth")} value={gen.borderWidth} onchange={(e) => (gen.borderWidth = Number(e.currentTarget.value))} oninput={(e) => (gen.borderWidth = Number(e.currentTarget.value))} />
      </label>
    {/if}
    <label><input type="checkbox" bind:checked={gen.backgroundOn} /> {t("actors.genBackground")}</label>
    {#if gen.backgroundOn}
      <label>{t("actors.genBackgroundColor")}
        <input type="color" aria-label={t("actors.genBackgroundColor")} value={gen.backgroundColor} onchange={(e) => (gen.backgroundColor = e.currentTarget.value)} oninput={(e) => (gen.backgroundColor = e.currentTarget.value)} />
      </label>
    {/if}
  </div>
{:else if visualKind === "randomVariant"}
  <div class="random-variant-editor">
    <p class="hint">{t("actors.randomVariantHint")}</p>
    <div class="field">{t("actors.randomVariantFolder")}
      <Select
        testid="random-variant-folder"
        label={t("actors.randomVariantFolder")}
        options={[
          { value: "", label: t("actors.randomVariantAnyFolder") },
          ...folderDocs.map((f) => ({ value: f.id, label: f.name ?? f.id })),
        ]}
        value={rv.folder ?? ""}
        onchange={(next) => (rv.folder = next === "" ? null : next)}
      />
    </div>
    <div class="pool-tags">
      <span>{t("actors.randomVariantTags")}</span>
      <TagChips
        tags={rv.tags}
        onChange={(next) => (rv.tags = next)}
        placeholder={t("actors.randomVariantTagPlaceholder")}
        removeLabel={(tag) => t("actors.randomVariantRemoveTag", { tag })}
        testIdPrefix="random-variant-tag"
      />
    </div>
    <div class="preview">
      <span>{t("actors.randomVariantPreview")}</span>
      {#if rvPreviewAsset}
        <img data-testid="random-variant-preview" class="current" src={ctx.assets.url(rvPreviewAsset)} alt="" />
      {:else if rvFallback?.kind === "image"}
        <img data-testid="random-variant-preview-fallback" class="current" src={ctx.assets.url(rvFallback.asset)} alt="" />
      {/if}
    </div>
    <fieldset class="fallback">
      <legend title={t("actors.randomVariantFallbackHint")} use:longPressLabel={{ label: t("actors.randomVariantFallbackHint") }}>{t("actors.randomVariantFallback")}</legend>
      <VisualKindEditor {conditionOptions} initial={rvFallbackInitial} allowRandomVariant={false} onBuild={(v) => (rvFallback = v)} />
    </fieldset>
  </div>
{:else}
  <div class="faces-editor">
    {#each faceRows as f, i (i)}
      <div class="face-row">
        <input placeholder={t("actors.faceName")} aria-label={t("actors.faceName")} bind:value={f.name} />
        <Select
          label={t("actors.faceKind")}
          options={[
            { value: "image", label: t("actors.visualKindImage") },
            { value: "animated", label: t("actors.visualKindAnimated") },
          ]}
          value={f.kind}
          onchange={(next) => (f.kind = next as typeof f.kind)}
        />
        {#if f.kind === "image"}
          {@render assetPicker(f.asset, (id: string) => (f.asset = id))}
        {:else}
          {@render animatedEditor(f.anim)}
        {/if}
        {@render transformEditor(f.transform)}
        <button type="button" onclick={() => (faceRows = faceRows.filter((_, j) => j !== i))}>{t("actors.faceRemove")}</button>
      </div>
    {/each}
    <button type="button" onclick={() => (faceRows = [...faceRows, { name: "", kind: "image", asset: null, anim: newAnimSourceState(), transform: newTransformState() }])}>{t("actors.faceAdd")}</button>
    <div class="field">{t("actors.faceDefault")}
      <Select
        label={t("actors.faceDefault")}
        options={faceNameOptions}
        value={defaultFace}
        onchange={(next) => (defaultFace = next)}
      />
    </div>
    <div class="face-map-editor">
      {#each faceMapRows as r, i (i)}
        <div class="face-map-row">
          <Select
            label={t("actors.faceMapCondition")}
            options={[{ value: "", label: "—" }, ...conditionOptions.map(([id, c]) => ({ value: id, label: c.name }))]}
            value={r.conditionId}
            onchange={(next) => (r.conditionId = next)}
          />
          <Select
            label={t("actors.faceMapFace")}
            options={faceNameOptions}
            value={r.faceName}
            onchange={(next) => (r.faceName = next)}
          />
          <button type="button" onclick={() => (faceMapRows = faceMapRows.filter((_, j) => j !== i))}>{t("actors.faceRemove")}</button>
        </div>
      {/each}
      <button type="button" title={t("actors.faceMapHint")} use:longPressLabel={{ label: t("actors.faceMapHint") }} onclick={() => (faceMapRows = [...faceMapRows, { conditionId: "", faceName: "" }])}>{t("actors.faceMapAdd")}</button>
    </div>
  </div>
{/if}

<style lang="scss">
  .hint {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--font-size-label);
  }
  .picker {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
  }
  .picker button {
    min-height: 2rem;
    cursor: pointer;
  }
  .picker img {
    width: 48px;
    height: 48px;
    object-fit: cover;
    display: block;
  }
  input:where(:not([type="checkbox"], [type="radio"])),
  label,
  .field {
    min-height: 32px;
  }
  // A scoped min-height outranks the global coarse-pointer rule, so touch re-states the target size here.
  @media (pointer: coarse) {
    input:where(:not([type="checkbox"], [type="radio"])),
    label,
    .field {
      min-height: var(--input-height-coarse);
    }
  }
</style>
