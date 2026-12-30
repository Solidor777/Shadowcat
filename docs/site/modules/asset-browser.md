# asset-browser

## Purpose

The GM asset browser (`@shadowcat/module-asset-browser`): folder tree, one
compact controls row (search over name and tags with a regex toggle, a Filters
button holding tags / kind / sort / favorites / view / layout, and Upload and
New folder icon buttons), virtualized thumbnail grid, and a
preview pane with tag editing, rename, byte replacement, original download,
reimport (an image from its retained original, a sound from its stored file),
and delete. Uploads run through the chunked, resumable client
(`startChunkedUpload`) with a per-file progress queue; drop files on the grid
or a folder node, or use the file input. Multi-select drives bulk move / tag /
delete. Uploads are size- and rate-capped server-side; images convert to WebP
with the original retained (`retain_originals`) and thumb/preview derivatives
generated — see the asset pipeline in `docs/design/ARCHITECTURE.md` §4 of the
repository.

An upload can be an image (PNG, JPEG, GIF, WebP, BMP, TIFF or SVG), audio, a video
(MP4, QuickTime, WebM or Matroska), a PDF or a JSON file. A file that is damaged or
of any other type is refused, and its row in the progress queue says why.

## Layout

The browser draws one of two arrangements. Vertical stacks the controls row, a
folder drop-down and the listing in one column; its folder button opens the full folder tree under the
drop-down, where folders are created, renamed, moved and deleted and where assets and files are dropped
onto a folder. Horizontal puts the controls row
and the folder tree in a side column beside the listing. The choice is the
`asset-browser.layout` setting (Auto, Vertical or Horizontal), made in the
browser's Filters popover or in the settings dialog, and stored per device. Auto
draws Horizontal when the browser is at least 600px wide and at least 1.25 times
as wide as it is tall, and Vertical otherwise. The module requires
`SETTINGS_SECTION_CONTRACT` for the settings row.

## Folders

Folders are ordinary `asset_folder` documents. Creating (the New folder button asks for a name in a prompt dialog), renaming, and deleting
go through the document store; a folder move (drag, or the accessible
"Move to…" control) rides the generic GM-only document `Move` operation
(`buildMoveOp` from `@shadowcat/core` — shared with the notes panel's own
Move-to, so the two never fork the op's shape), with
the server enforcing placement and cycle rules. Deleting a folder offers a
choice: keep its assets (re-parented to the deleted folder's parent) or purge
them.

Deleting one asset, a selection or a folder is one change each, which Undo takes
back: the files return from the server's trash with their ids, tags and folders.

## Pick mode

Other modules request an asset with `AppContext.pickAsset(opts)` — the browser
opens as a modal (any member, not just the GM), filtered per the request, and
resolves with the chosen id(s); ordered multi-pick shows pick-order badges.
The scene-tools placement picker and the actor visual editor pick through this
seam. A pick of a PDF or a video is locked to that kind and hides the Kind control.

## Contribution

- `asset-browser:panel` — the GM-only management panel (`shadowcat.panel`).
- `asset-browser:pick-overlay` — the pick-mode modal, contributed into
  `shadowcat.surface:overlay`.
