/** Identity of the default token image inside a `TokenNodeSpec`: the backend draws the SVG text the
 * host supplied through `RenderEngineOpts.defaultTokenArtSvg` for this key, and a spec that names
 * it differs from a spec with other art, so a swap between them redraws. */
export const defaultTokenTextureKey = "sc-default-token";
