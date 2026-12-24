// The curated line icons the app uses, by semantic name. Each is one Phosphor icon (regular
// weight, MIT licence) imported as a raw SVG string, so only the icons named here are bundled.
// Feed a value to `Icon`'s `svg` prop. The strings are static package files, never user input.
// The reference below types the `?raw` import suffix for every package that compiles this file
// through a source import (the examples do, and their tsconfig does not load the Vite types).
/// <reference types="vite/client" />
import defaultToken from "@phosphor-icons/core/assets/regular/user.svg?raw";
import select from "@phosphor-icons/core/assets/regular/cursor.svg?raw";
import place from "@phosphor-icons/core/assets/regular/user-circle-plus.svg?raw";
import draw from "@phosphor-icons/core/assets/regular/pencil-simple.svg?raw";
import template from "@phosphor-icons/core/assets/regular/circle-dashed.svg?raw";
import measure from "@phosphor-icons/core/assets/regular/ruler.svg?raw";
import ping from "@phosphor-icons/core/assets/regular/map-pin.svg?raw";
import wall from "@phosphor-icons/core/assets/regular/wall.svg?raw";
import region from "@phosphor-icons/core/assets/regular/selection.svg?raw";
import light from "@phosphor-icons/core/assets/regular/lightbulb.svg?raw";
import levels from "@phosphor-icons/core/assets/regular/stack.svg?raw";
import snap from "@phosphor-icons/core/assets/regular/magnet.svg?raw";
import snapCenter from "@phosphor-icons/core/assets/regular/crosshair.svg?raw";
import snapVertex from "@phosphor-icons/core/assets/regular/dots-nine.svg?raw";
import snapEdge from "@phosphor-icons/core/assets/regular/line-segment.svg?raw";
import shareRuler from "@phosphor-icons/core/assets/regular/share-network.svg?raw";
import fit from "@phosphor-icons/core/assets/regular/corners-out.svg?raw";
import edgeArrow from "@phosphor-icons/core/assets/regular/caret-right.svg?raw";
import panToOwned from "@phosphor-icons/core/assets/regular/target.svg?raw";
import locate from "@phosphor-icons/core/assets/regular/crosshair-simple.svg?raw";
import usePortal from "@phosphor-icons/core/assets/regular/door-open.svg?raw";
import speakAs from "@phosphor-icons/core/assets/regular/megaphone.svg?raw";
import send from "@phosphor-icons/core/assets/regular/paper-plane-tilt.svg?raw";
import toolOptions from "@phosphor-icons/core/assets/regular/sliders-horizontal.svg?raw";
import inspector from "@phosphor-icons/core/assets/regular/info.svg?raw";
import tool from "@phosphor-icons/core/assets/regular/wrench.svg?raw";
import pause from "@phosphor-icons/core/assets/regular/pause-circle.svg?raw";
import pausePlain from "@phosphor-icons/core/assets/regular/pause.svg?raw";
import audio from "@phosphor-icons/core/assets/regular/speaker-high.svg?raw";
import actors from "@phosphor-icons/core/assets/regular/users.svg?raw";
import agent from "@phosphor-icons/core/assets/regular/robot.svg?raw";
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
import folder from "@phosphor-icons/core/assets/regular/folder.svg?raw";
import edit from "@phosphor-icons/core/assets/regular/pencil-simple.svg?raw";
import trash from "@phosphor-icons/core/assets/regular/trash.svg?raw";
import close from "@phosphor-icons/core/assets/regular/x.svg?raw";
import caretDown from "@phosphor-icons/core/assets/regular/caret-down.svg?raw";
import caretUp from "@phosphor-icons/core/assets/regular/caret-up.svg?raw";
import star from "@phosphor-icons/core/assets/regular/star.svg?raw";
import starFilled from "@phosphor-icons/core/assets/fill/star-fill.svg?raw";
import list from "@phosphor-icons/core/assets/regular/list.svg?raw";
import check from "@phosphor-icons/core/assets/regular/check.svg?raw";
import muted from "@phosphor-icons/core/assets/regular/speaker-x.svg?raw";
import image from "@phosphor-icons/core/assets/regular/image.svg?raw";
import gear from "@phosphor-icons/core/assets/regular/gear.svg?raw";
import announce from "@phosphor-icons/core/assets/regular/megaphone.svg?raw";
import warning from "@phosphor-icons/core/assets/regular/warning.svg?raw";
import users from "@phosphor-icons/core/assets/regular/users.svg?raw";
import userPlus from "@phosphor-icons/core/assets/regular/user-plus.svg?raw";
import play from "@phosphor-icons/core/assets/regular/play.svg?raw";
import fileText from "@phosphor-icons/core/assets/regular/file-text.svg?raw";
import grid from "@phosphor-icons/core/assets/regular/squares-four.svg?raw";
import upload from "@phosphor-icons/core/assets/regular/upload-simple.svg?raw";
import folderPlus from "@phosphor-icons/core/assets/regular/folder-plus.svg?raw";
import filter from "@phosphor-icons/core/assets/regular/funnel-simple.svg?raw";
import move from "@phosphor-icons/core/assets/regular/arrows-left-right.svg?raw";
import grip from "@phosphor-icons/core/assets/regular/dots-six-vertical.svg?raw";
import arrowUp from "@phosphor-icons/core/assets/regular/arrow-up.svg?raw";
import arrowDown from "@phosphor-icons/core/assets/regular/arrow-down.svg?raw";
import reset from "@phosphor-icons/core/assets/regular/arrow-counter-clockwise.svg?raw";
import minus from "@phosphor-icons/core/assets/regular/minus.svg?raw";
import plus from "@phosphor-icons/core/assets/regular/plus.svg?raw";
import more from "@phosphor-icons/core/assets/regular/dots-three.svg?raw";
import modules from "@phosphor-icons/core/assets/regular/puzzle-piece.svg?raw";
import infinity from "@phosphor-icons/core/assets/regular/infinity.svg?raw";
import layout from "@phosphor-icons/core/assets/regular/layout.svg?raw";
import ticket from "@phosphor-icons/core/assets/regular/ticket.svg?raw";
import archive from "@phosphor-icons/core/assets/regular/archive.svg?raw";
import magnifyingGlass from "@phosphor-icons/core/assets/regular/magnifying-glass.svg?raw";
import skipBack from "@phosphor-icons/core/assets/regular/skip-back.svg?raw";
import skipForward from "@phosphor-icons/core/assets/regular/skip-forward.svg?raw";
import caretLeft from "@phosphor-icons/core/assets/regular/caret-left.svg?raw";
import caretRight from "@phosphor-icons/core/assets/regular/caret-right.svg?raw";
import usersThree from "@phosphor-icons/core/assets/regular/users-three.svg?raw";
import userGear from "@phosphor-icons/core/assets/regular/user-gear.svg?raw";
import stop from "@phosphor-icons/core/assets/regular/stop.svg?raw";
import pencil from "@phosphor-icons/core/assets/regular/note-pencil.svg?raw";
import eraser from "@phosphor-icons/core/assets/regular/eraser.svg?raw";
import dice from "@phosphor-icons/core/assets/regular/dice-five.svg?raw";
import eye from "@phosphor-icons/core/assets/regular/eye.svg?raw";
import eyeSlash from "@phosphor-icons/core/assets/regular/eye-slash.svg?raw";
import skull from "@phosphor-icons/core/assets/regular/skull.svg?raw";
import smiley from "@phosphor-icons/core/assets/regular/smiley.svg?raw";
import undo from "@phosphor-icons/core/assets/regular/arrow-u-up-left.svg?raw";
import redo from "@phosphor-icons/core/assets/regular/arrow-u-up-right.svg?raw";
import history from "@phosphor-icons/core/assets/regular/clock-counter-clockwise.svg?raw";

/** The curated icon set: semantic name to raw SVG markup. `tool` is the fallback for a contributed
 * scene tool whose `SceneToolMeta.icon` names no entry here. The `audio` entry and the entries from
 * `actors` through `vfx` are also the names a built-in panel's `PanelMeta.icon` carries, as is `fileText` for
 * the sheets panel. The entries after `vfx` draw in-panel controls. */
export const ICONS = {
  /** A program at work for a member. */
  agent,
  /** The default token image: a token with no picture, and a token whose identity is hidden. */
  defaultToken,
  /** The select tool. */
  select,
  /** The place-token tool. */
  place,
  /** The draw tool. */
  draw,
  /** The area-template tool. */
  template,
  /** The measure tool. */
  measure,
  /** The ping tool. */
  ping,
  /** The wall tool. */
  wall,
  /** The region tool. */
  region,
  /** The light tool. */
  light,
  /** The levels tool. */
  levels,
  /** Grid snapping, on or off. */
  snap,
  /** Snap to cell centres. */
  snapCenter,
  /** Snap to cell corners. */
  snapVertex,
  /** Snap to cell edges. */
  snapEdge,
  /** Share the measure ruler with other players. */
  shareRuler,
  /** Fit the visible map to the screen. */
  fit,
  /** An edge arrow pointing right (the stage rotates it toward an off-screen token). */
  edgeArrow,
  /** Center the view on my token. */
  panToOwned,
  /** Find an actor's token on the scene. */
  locate,
  /** Use a portal to another scene. */
  usePortal,
  /** Speak as the selected token. */
  speakAs,
  /** Send a message. */
  send,
  /** The tool options panel. */
  toolOptions,
  /** The selection inspector panel. */
  inspector,
  /** A tool with no icon of its own. */
  tool,
  /** A paused session. */
  pause,
  /** Pause playback or the session, drawn bare to match `play`. */
  pausePlain,
  /** Audio, such as an audio channel that is playing and an audio asset tile. */
  audio,
  /** The actors panel. */
  actors,
  /** The assets panel. */
  assetBrowser,
  /** The chat panel. */
  chat,
  /** The combat tracker panel. */
  combat,
  /** The conditions panel. */
  conditions,
  /** The factions panel. */
  factions,
  /** The game settings panel. */
  gameSettings,
  /** The notes panel. */
  notes,
  /** The scenes panel. */
  sceneBrowser,
  /** The settings panel. */
  settings,
  /** The rollable tables panel. */
  tables,
  /** The visual effects panel. */
  vfx,
  /** A folder: a folder-tree node and a narrow-view tree toggle. */
  folder,
  /** Rename or edit in place. */
  edit,
  /** Delete. */
  trash,
  /** Dismiss or remove. */
  close,
  /** Collapse a drawer to its tab strip. */
  caretDown,
  /** Expand a collapsed drawer. */
  caretUp,
  /** An unfavourited item. */
  star,
  /** A favourited item. */
  starFilled,
  /** A list layout or a menu launcher. */
  list,
  /** A completed step. */
  check,
  /** An audio channel that is muted; `audio` draws the unmuted state. */
  muted,
  /** An image, such as the insert-image control and an image row. */
  image,
  /** A settings editor toggle. */
  gear,
  /** An announcement, such as a combat event row. */
  announce,
  /** An error or caution marker. */
  warning,
  /** People, such as a player roster. */
  users,
  /** A person with a plus, such as the invite control. */
  userPlus,
  /** Start playback. */
  play,
  /** A generic document or file, and the sheets panel. */
  fileText,
  /** A grid layout. */
  grid,
  /** Upload files from this device. */
  upload,
  /** Create a new folder. */
  folderPlus,
  /** Open a set of listing filters. */
  filter,
  /** Choose how a control group is arranged, such as the chat composer's layout menu. */
  layout,
  /** Move an item to another place, such as a folder's move-to picker. */
  move,
  /** A drag handle: six dots in two columns. */
  grip,
  /** Move an item up. */
  arrowUp,
  /** Move an item down. */
  arrowDown,
  /** Decrease a value by one step. */
  minus,
  /** Increase a value by one step. */
  plus,
  /** An unlimited quantity. */
  infinity,
  /** More actions: opens a row's menu. */
  more,
  /** Reset a setting to its default. */
  reset,
  /** An invite to a world. */
  ticket,
  /** A stored backup. */
  archive,
  /** A search with no match. */
  magnifyingGlass,
  /** Pick an emoji. */
  smiley,
  /** The module manager panel. */
  modules,
  /** Jump back to a round's first turn. */
  skipBack,
  /** Jump ahead to the next round's first turn. */
  skipForward,
  /** Step back one place. */
  caretLeft,
  /** Step ahead one place. */
  caretRight,
  /** Every combatant. */
  usersThree,
  /** The non-player combatants. */
  userGear,
  /** End a running activity. */
  stop,
  /** Edit a record in its sheet: a pencil over a note. */
  pencil,
  /** Clear a value. */
  eraser,
  /** Roll dice. */
  dice,
  /** A visible state: an open eye; the password toggle shows it while the text is masked. */
  eye,
  /** A hidden state: an eye struck through. */
  eyeSlash,
  /** A defeated state. */
  skull,
  /** Take the last change back. */
  undo,
  /** Do an undone change again. */
  redo,
  /** The list of the person's own changes. */
  history,
} as const;

/** A name in `ICONS`. */
export type IconName = keyof typeof ICONS;

