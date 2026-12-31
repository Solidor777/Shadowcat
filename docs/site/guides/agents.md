# Agents and scripts

A program can work in your world: a terminal agent, or a script of your own. It acts as you, the
GM, with a key that you make. It needs no browser open. [Tools](/tools) lists everything it can do.

Only a GM's key works. Whoever holds the key can do in the world whatever you can, so keep it as
secret as your password.

## Make a key

1. Open your world and go to **Settings > Agents**.
2. Give the key a name, such as the computer it is for, and choose **Create**.
3. Copy the key now. It cannot be shown again.

A key works in every world where you are GM. The list shows when each key was last used.
**Revoke** ends a key at once; make a new one if a key is lost or has been seen by someone else.
Members see a mark beside your name while a program of yours is at work.

## Connect a terminal agent

With a new key, the screen shows a line to paste into a terminal for Claude Code:

```sh
claude mcp add --transport http shadowcat "http://localhost:30000/api/worlds/<world id>/mcp" --header "Authorization: Bearer <key>"
```

Any other program that speaks the Model Context Protocol over HTTP takes the same two things: the
address, `.../api/worlds/<world id>/mcp`, and the header `Authorization: Bearer <key>`.

### If the address begins with https

A server with its own certificate is not trusted by programs by default, and the connection fails.
Claude Code trusts the certificates it ships with and those of the system's certificate store (the
store needs the native installer, or Node 22.15 or newer for an npm install), and reads one more
from `NODE_EXTRA_CA_CERTS`
([network settings](https://code.claude.com/docs/en/network-config)). Set it before you start
Claude Code:

```sh
export NODE_EXTRA_CA_CERTS=/path/to/tls/selfsigned-host-cert.pem   # macOS, Linux
```

```powershell
$env:NODE_EXTRA_CA_CERTS = "C:\path\to\tls\selfsigned-host-cert.pem"   # Windows
```

The certificates are in `tls/` beside the database. Which one to use depends on where the program
runs: `selfsigned-host-cert.pem` on the server's own computer, `selfsigned-cert.pem` on the local
network, `selfsigned-public-cert.pem` over the internet. Trust it again after the certificate is
made anew. On the server's own computer the line the screen shows uses `http`, which needs none of
this.

A key sent over plain HTTP can be read by others on the network. Over a network you do not trust,
use HTTPS; see [Hosting a server](/guides/hosting#https-and-plain-http-on-one-port).

## Try a dry run

Ask the program to show what a change would do before it does it: "move the goblin next to the
door, as a dry run". A tool that supports it takes `dry_run: true`; it makes every check and
answers what would happen, and nothing is saved. Run it again without `dry_run` to do it. Some
tools, such as those that delete a file, cannot be tried first; each tool says so.

## Undo a program's change

The undo button in your browser covers your own changes, not a program's. The program takes back
its own with `change_undo` and does them again with `change_redo`: "undo the last thing you did".
Each key has its own list of up to 100 changes, which is still there after the server restarts. A
new change of the program leaves nothing to redo. `change_undo` never takes your changes or those
of another key. As with your own undo, a value that was changed since goes back all the same, and
the answer warns of it.

## Checkpoint and restore

Before risky work made of many steps, have the program save a checkpoint:

- `backup_create` with `{ "scope": { "kind": "world" } }` and a name saves every document of the
  world. A scope can also be one type of document, the documents you name, or the settings.
- `backup_list` finds it again, and `backup_restore` puts it back.

The same checkpoints show in the **Backups** panel in the browser. The server also saves one by
itself before a single call that changes more than 100 documents. A checkpoint does not hold
uploaded files, so a deleted file does not come back this way; see
[Hosting a server](/guides/hosting#backup-and-restore). `change_undo` brings a deleted file back
while the server's trash still holds it, and never when the trash is turned off.

## A script in Python

The repository has a short example in `examples/agent-python`: it lists the tools, creates a note
and finds it again. In that folder:

```sh
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt       # macOS, Linux
.venv\Scripts\python -m pip install -r requirements.txt   # Windows
```

Then give it the address and a key, and run it (on Windows set them with
`$env:SHADOWCAT_URL = "..."` and run `.venv\Scripts\python example.py`):

```sh
export SHADOWCAT_URL="http://localhost:30000/api/worlds/<world id>/mcp"
export SHADOWCAT_KEY="sck_..."
.venv/bin/python example.py
```

- Each tool describes itself: its name, description and input are in the tool list.
- A refused call answers a `reason` a program can test for and a `detail` a person can read.
- `events_wait` returns what others change in the world while the program runs.

## Tools for your browser tab

While you have the world open in a tab, the program's tool list also holds the
tab's tools: open a sheet, show a scene, play a sound to you. Read the tool list again after you
open the world. See [Tab tools](/tools#tab-tools).
