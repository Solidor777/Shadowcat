# A Python program in a world

`example.py` works in a running world as the GM, with no browser open: it lists what it can
do there, creates a note, and finds the note again.

## Run it

1. Install the one package it needs, in an environment of its own (Python 3.10 or newer):

   ```sh
   cd examples/agent-python
   python -m venv .venv
   .venv/bin/python -m pip install -r requirements.txt       # macOS, Linux
   .venv\Scripts\python -m pip install -r requirements.txt   # Windows
   ```

2. Give it the world's address and a key. Only a GM can make a key, and a program with the
   key can do in the world whatever that GM can, so keep it as secret as a password.

   ```sh
   export SHADOWCAT_URL="http://localhost:30000/api/worlds/<world id>/mcp"
   export SHADOWCAT_KEY="sck_..."
   .venv/bin/python example.py
   ```

   In PowerShell, write `$env:SHADOWCAT_URL = "..."` in place of `export`.

It prints this; the number of tools depends on the server's version:

```text
The world offers 36 tools.
Created: A note from Python
```

## Go on from here

- Each tool describes itself: print `tool.name`, `tool.description` and `tool.input_schema`
  for every tool in `listed.tools`.
- A refused call has `is_error` set and answers a `reason` a program can test for and a
  `detail` a person can read.
- `events_wait` returns what others change in the world while the program runs.
