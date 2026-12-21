"""Creates a note in a Shadowcat world from a Python program, with no browser open.

The world's door speaks the Model Context Protocol, so any client for it works. This one uses the
standard ``mcp`` package. It needs two settings from the environment:

SHADOWCAT_URL  the world's door, such as http://localhost:30000/api/worlds/<world id>/mcp
SHADOWCAT_KEY  a key of the GM, which begins with sck_
"""

import asyncio
import json
import os
import time
import uuid

import httpx2
from mcp import Client
from mcp.client.streamable_http import streamable_http_client


async def call(client, tool, arguments):
    """Calls a tool and returns its answer; ends the program when the server refuses it."""
    result = await client.call_tool(tool, arguments)
    answer = result.content[0].text
    if result.is_error:
        raise RuntimeError(f"{tool} was refused: {answer}")
    return json.loads(answer)


async def main():
    door = os.environ["SHADOWCAT_URL"]
    # The world is the part of the address before "/mcp".
    world = door.rstrip("/").split("/")[-2]
    headers = {"Authorization": f"Bearer {os.environ['SHADOWCAT_KEY']}"}

    async with httpx2.AsyncClient(headers=headers) as http:
        async with Client(streamable_http_client(door, http_client=http)) as client:
            listed = await client.list_tools()
            print(f"The world offers {len(listed.tools)} tools.")

            # Everything in a world is a document. The program chooses the document's id.
            now = int(time.time() * 1000)
            note = {
                "id": str(uuid.uuid4()),
                "scope": {"kind": "world", "world_id": world},
                "doc_type": "note",
                "schema_version": 1,
                "name": "A note from Python",
                "engine": {"source": "This page was written by a program."},
                "system": {},
                "created_at": now,
                "updated_at": now,
            }
            await call(client, "intent", {"ops": [{"op": "create", "doc": note}]})

            found = await call(
                client, "search", {"query": "from Python", "limit": 5, "doc_types": ["note"]}
            )
            documents = [hit["document"] for hit in found["reply"]["hits"]]
            created = next(doc for doc in documents if doc["id"] == note["id"])
            print(f"Created: {created['name']}")


asyncio.run(main())
