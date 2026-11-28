// The curated line icons the app uses, by semantic name. Each is one Phosphor icon (regular
// weight, MIT licence) imported as a raw SVG string, so only the icons named here are bundled.
// Feed a value to `Icon`'s `svg` prop. The strings are static package files, never user input.
// The reference below types the `?raw` import suffix for every package that compiles this file
// through a source import (the examples do, and their tsconfig does not load the Vite types).
/// <reference types="vite/client" />
import select from "@phosphor-icons/core/assets/regular/cursor.svg?raw";
import place from "@phosphor-icons/core/assets/regular/user-circle-plus.svg?raw";
import draw from "@phosphor-icons/core/assets/regular/pencil-simple.svg?raw";
import template from "@phosphor-icons/core/assets/regular/circle-dashed.svg?raw";
import measure from "@phosphor-icons/core/assets/regular/ruler.svg?raw";
import ping from "@phosphor-icons/core/assets/regular/map-pin.svg?raw";
import wall from "@phosphor-icons/core/assets/regular/wall.svg?raw";
import region from "@phosphor-icons/core/assets/regular/selection.svg?raw";
import light from "@phosphor-icons/core/assets/regular/lightbulb.svg?raw";
import snap from "@phosphor-icons/core/assets/regular/magnet.svg?raw";
import snapCenter from "@phosphor-icons/core/assets/regular/crosshair.svg?raw";
import snapVertex from "@phosphor-icons/core/assets/regular/dots-nine.svg?raw";
import snapEdge from "@phosphor-icons/core/assets/regular/line-segment.svg?raw";
import shareRuler from "@phosphor-icons/core/assets/regular/share-network.svg?raw";
import panToOwned from "@phosphor-icons/core/assets/regular/target.svg?raw";
import usePortal from "@phosphor-icons/core/assets/regular/door-open.svg?raw";
import speakAs from "@phosphor-icons/core/assets/regular/megaphone.svg?raw";
import send from "@phosphor-icons/core/assets/regular/paper-plane-tilt.svg?raw";
import tool from "@phosphor-icons/core/assets/regular/wrench.svg?raw";
import pause from "@phosphor-icons/core/assets/regular/pause-circle.svg?raw";
import audio from "@phosphor-icons/core/assets/regular/speaker-high.svg?raw";
import actors from "@phosphor-icons/core/assets/regular/users.svg?raw";
import assetBrowser from "@phosphor-icons/core/assets/regular/image.svg?raw";
import chat from "@phosphor-icons/core/assets/regular/chat-circle.svg?raw";
import combat from "@phosphor-icons/core/assets/regular/sword.svg?raw";
import conditions from "@phosphor-icons/core/assets/regular/sparkle.svg?raw";
import factions from "@phosphor-icons/core/assets/regular/flag.svg?raw";
import gameSettings from "@phosphor-icons/core/assets/regular/gear.svg?raw";
import notes from "@phosphor-icons/core/assets/regular/notebook.svg?raw";
import sceneBrowser from "@phosphor-icons/core/assets/regular/map-trifold.svg?raw";
import settings from "@phosphor-icons/core/assets/regular/sliders-horizontal.svg?raw";
import tables from "@phosphor-icons/core/assets/regular/table.svg?raw";
import vfx from "@phosphor-icons/core/assets/regular/magic-wand.svg?raw";

/** The curated icon set: semantic name to raw SVG markup. `tool` is the fallback for a contributed
 * scene tool whose `SceneToolMeta.icon` names no entry here. The `audio` entry and the entries from
 * `actors` through `vfx` are also the names a built-in panel's `PanelMeta.icon` carries. */
export const ICONS = {
  select,
  place,
  draw,
  template,
  measure,
  ping,
  wall,
  region,
  light,
  snap,
  snapCenter,
  snapVertex,
  snapEdge,
  shareRuler,
  panToOwned,
  usePortal,
  speakAs,
  send,
  tool,
  pause,
  audio,
  actors,
  assetBrowser,
  chat,
  combat,
  conditions,
  factions,
  gameSettings,
  notes,
  sceneBrowser,
  settings,
  tables,
  vfx,
} as const;

/** A name in `ICONS`. */
export type IconName = keyof typeof ICONS;
