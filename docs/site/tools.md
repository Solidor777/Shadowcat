---
outline: 2
---

<script setup>
import { data as tools } from "./tools.data";

/** Splits a text at its backticks; every odd part is code. */
const parts = (text) => text.split("`");
</script>

# Tools

A tool is one thing a program can ask a Shadowcat server to do. The browser uses the same
operations. [Agents and scripts](/guides/agents) shows how to connect a program, and
[Protocol](/protocol#the-agent-door) describes the connection.

- Only a GM's key works, and a call does what that GM may do.
- A tool that **changes things** says so. After a call that changed documents, the answer lists
  the saved changes.
- A tool with a **dry run** takes `dry_run: true`: it makes every check, answers what would
  happen and saves nothing.
- A refused call answers with a `reason` and a `detail`. See
  [Results and errors](/protocol#results-and-errors).

The server's tools come first. The [tab tools](#tab-tools) act on an open browser tab.

## Server tools

<nav class="tool-index">
  <a v-for="tool in tools" :key="tool.name" :href="'#' + tool.name"><code>{{ tool.name }}</code></a>
</nav>

<div v-for="tool in tools" :key="tool.name">
  <h2 :id="tool.name" tabindex="-1">{{ tool.name }} <a class="header-anchor" :href="'#' + tool.name">&#8203;</a></h2>
  <p><template v-for="(part, i) in parts(tool.about)" :key="i"><code v-if="i % 2">{{ part }}</code><template v-else>{{ part }}</template></template></p>
  <p>Changes things: <strong>{{ tool.changes ? "yes" : "no" }}</strong>. Dry run: <strong>{{ tool.dryRun ? "yes" : "no" }}</strong>.</p>
  <p v-if="!tool.input.length">Input: nothing.</p>
  <table v-else>
    <thead><tr><th>Input</th><th>Kind</th><th>Needed</th><th>Meaning</th></tr></thead>
    <tbody>
      <tr v-for="field in tool.input" :key="field.name">
        <td><code>{{ field.name }}</code></td>
        <td>{{ field.type }}</td>
        <td>{{ field.required ? "yes" : "no" }}</td>
        <td><template v-for="(part, i) in parts(field.about)" :key="i"><code v-if="i % 2">{{ part }}</code><template v-else>{{ part }}</template></template></td>
      </tr>
    </tbody>
  </table>
  <details v-if="tool.input.length">
    <summary>Input as JSON Schema</summary>
    <pre><code>{{ tool.schema }}</code></pre>
  </details>
  <p v-if="tool.resultType === null">Result: none of its own.</p>
  <p v-else-if="!tool.result.length">Result: {{ tool.resultType }}.</p>
  <table v-else>
    <thead><tr><th>Result</th><th>Kind</th><th>Meaning</th></tr></thead>
    <tbody>
      <tr v-for="field in tool.result" :key="field.name">
        <td><code>{{ field.name }}</code></td>
        <td>{{ field.type }}</td>
        <td><template v-for="(part, i) in parts(field.about)" :key="i"><code v-if="i % 2">{{ part }}</code><template v-else>{{ part }}</template></template></td>
      </tr>
    </tbody>
  </table>
</div>

## Tab tools

These act on things that exist only in a browser. The open tab offers them, so they are in a
program's tool list only while you, the key's owner, have a tab of the world open. A call goes to the tab that had focus last, or to the one named in `tab` (`tab_list` names
the tabs). A module can offer tools of its own, named `<module id>__<name>`; see
[Creating a module](/guides/creating-a-module).

| Tool | What it does |
| --- | --- |
| `tab_state` | Tells what the tab shows and what can be set in it. |
| `panel_set` | Opens, closes, raises, minimizes, floats or docks a panel, puts it as a tab beside another, shares out stacked panels and folds the bottom drawer. A place shows in the wide layout only. Popping a panel out needs a click in the browser. |
| `panel_layout` | Saves, loads, removes or resets named panel arrangements. |
| `settings_open` | Opens the world settings or your own settings at a page. |
| `sheet_open` | Opens the sheet of a document or a token. |
| `scene_view` | Chooses the scene, the level and what you see the scene as. Players keep their view. |
| `stage_pan` | Moves your view to a point or a token, or fits the scene. |
| `stage_tool` | Picks a tool on the map. |
| `selection_set` | Selects tokens, an actor or a scene. |
| `token_badges` | Tells the badges a token shows. |
| `element_picture` | Gives a picture of one panel, or of the element a CSS selector finds. When the selector finds several, it lists them and you pick one. |
| `speaker_set` | Sets who you speak as in chat. |
| `preference_set` | Changes your own choices, such as language, theme, snapping, one shortcut, the look of your 3D dice, or the asset browser's stars and grid or list view. |
| `settings_export` | Gives your settings as the file the settings window's Export saves. |
| `settings_import` | Imports such a file and reloads the tab. |
| `settings_reset` | Returns your settings, all or one page, to their defaults. |
| `mixer_set` | Changes your sound volumes. |
| `sound_preview` | Plays a sound to you alone. |
| `audio_listen_as` | Makes the tab hear the scene from where a token stands. |
| `tour_replay` | Replays a guided tour. |
| `backup_browse` | Opens the backup browser. |
| `undo`, `redo` | Undoes or redoes your own newest change in this tab. |
| `history` | Lists your own changes in this tab, and goes back or forward to one. |
| `world_leave` | Leaves the world in this tab. |

A picture is drawn again from the page, so it can differ a little from the screen. A closed or
hidden panel has no picture; open it first. A panel in its own window can be pictured too. Places
that show personal information, such as accounts, codes, keys and network addresses, are left out
of every picture and cannot be pictured.

Undo, redo and history cover what you did yourself in that tab. Changes a program made through the
server tools are not among them: the program takes back its own with `change_undo` and
`change_redo`.

<style>
.tool-index {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
}
</style>
