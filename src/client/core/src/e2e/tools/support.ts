// What the tool tests share: a program at the agent door of a real test server, tabs that watch the
// same world, and a way to read the world back.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect } from "vitest";
import WebSocket from "ws";
import { randomUuid } from "../../uuid";
import type { Asset } from "@shadowcat/types";
import type { WireCommand, WireDocument } from "../../wire";
import { login, startTestServer, type TestServer } from "../server-process";

/** What a tool call answers. */
export interface CallResult {
  /** The id of the call. */
  call_id: string;
  /** The changes the call made. */
  commands: WireCommand[];
  /** The message the server answered with, if the command has one. */
  reply?: Record<string, unknown> & {
    /** The kind of message. */
    type: string;
  };
  /** What a tool returned that is no message, such as a page of changes. */
  data?: Record<string, unknown>;
}

/** Why a tool call was refused. */
export interface ToolError {
  /** A word a program can test for. */
  reason: string;
  /** A sentence for a person. */
  detail?: string;
}

/** One part of a tool's answer: `text` in a text part, `mimeType` and `data` in a picture. */
interface Part {
  /** The kind of part. */
  type: string;
  /** The text of a text part. */
  text: string;
  /** The kind of picture. */
  mimeType: string;
  /** The picture's bytes in base64. */
  data: string;
}

/** A program that is connected to the agent door as a GM. */
export interface Agent {
  /** Calls a tool that must succeed.
   * @param name The tool.
   * @param input Its input.
   * @returns Its answer. */
  call(name: string, input: object): Promise<CallResult>;
  /** Calls a tool that must be refused.
   * @param name The tool.
   * @param input Its input.
   * @returns The refusal. */
  refuse(name: string, input: object): Promise<ToolError>;
  /** Calls a tool that must succeed.
   * @param name The tool.
   * @param input Its input.
   * @returns The text it sent, cut or not. */
  text(name: string, input: object): Promise<string>;
  /** Calls a tool that must succeed and reads its answer to the end, however long it is.
   * @param name The tool.
   * @param input Its input.
   * @returns Its whole answer. */
  whole(name: string, input: object): Promise<CallResult>;
  /** Calls a tool that must answer with a picture.
   * @param name The tool.
   * @param input Its input.
   * @returns The picture, as a data address. */
  picture(name: string, input: object): Promise<string>;
  /** Lists the tools the door offers.
   * @returns Their names. */
  tools(): Promise<string[]>;
  /** Ends the connection.
   * @returns Settles once it is closed. */
  close(): Promise<void>;
}

/** Makes an agent key for an account, as the account screen does.
 * @param server The test server.
 * @param user The account name.
 * @param password The account password.
 * @returns The key.
 * @example
 * ```
 * const server = await startTestServer();
 * const key = await makeKey(server, "gm", "pw");
 * ```
 */
export async function makeKey(server: TestServer, user: string, password: string): Promise<string> {
  const res = await fetch(`${server.baseUrl}/api/me/agent-keys`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: await login(server.baseUrl, user, password) },
    body: JSON.stringify({ label: "tool tests" }),
  });
  if (!res.ok) throw new Error(`no key: ${res.status}`);
  const made = (await res.json()) as {
    /** The key. */
    key: string;
  };
  return made.key;
}

/** How long one tool call may take: storing a long sound converts it before the server answers.
 * The test that makes the call has its own, usually shorter, budget. */
const CALL_TIMEOUT_MS = 600_000;

/** Connects a program to the door of the fixture world.
 * @param server The server's address, and the world whose door it is.
 * @param key A key of the GM.
 * @returns The connected program.
 * @example
 * ```
 * const server = await startTestServer();
 * const agent = await connectAgent(server, await makeKey(server, "gm", "pw"));
 * await agent.call("search", { query: "dragon", limit: 5 });
 * ```
 */
export async function connectAgent(
  server: Pick<TestServer, "baseUrl"> & {
    /** What the server holds. */
    fixture: Pick<TestServer["fixture"], "world">;
  },
  key: string,
): Promise<Agent> {
  const door = new URL(`${server.baseUrl}/api/worlds/${server.fixture.world}/mcp`);
  const client = new Client({ name: "tool-tests", version: "0.0.0" });
  const headers = { authorization: `Bearer ${key}` };
  await client.connect(new StreamableHTTPClientTransport(door, { requestInit: { headers } }));

  const parts = async (name: string, input: object, refused: boolean): Promise<Part[]> => {
    const answer = await client.callTool({ name, arguments: { ...input } }, { timeout: CALL_TIMEOUT_MS });
    const content = answer.content as Part[];
    expect(answer.isError ?? false, `${name} answered ${content[0].text}`).toBe(refused);
    return content;
  };
  const ask = async (name: string, input: object, refused: boolean): Promise<string> =>
    (await parts(name, input, refused))[0].text;
  const whole = async (name: string, input: object): Promise<CallResult> => {
    let text = "";
    let part = await ask(name, input, false);
    for (;;) {
      const cut = part.lastIndexOf("\n");
      const next = cut < 0 ? null : /call read_rest with (\{.*\})\]$/.exec(part.slice(cut));
      text += next ? part.slice(0, cut) : part;
      if (!next) return JSON.parse(text) as CallResult;
      part = await ask("read_rest", JSON.parse(next[1]) as object, false);
    }
  };
  return {
    whole,
    call: async (name, input) => JSON.parse(await ask(name, input, false)) as CallResult,
    refuse: async (name, input) => JSON.parse(await ask(name, input, true)) as ToolError,
    text: (name, input) => ask(name, input, false),
    picture: async (name, input) => {
      const image = (await parts(name, input, false)).find((part) => part.type === "image");
      if (!image) throw new Error(`${name} answered without a picture`);
      return `data:${image.mimeType};base64,${image.data}`;
    },
    tools: async () => (await client.listTools()).tools.map((tool) => tool.name),
    close: () => client.close(),
  };
}

/** A frame of the live stream. */
export type Frame = Record<string, unknown> & {
  /** The kind of frame. */
  type: string;
};

/** A tab that records what the server sends it. */
export interface Watcher {
  /** Waits for a frame, seen or still to come.
   * @param fits Whether a frame is the one.
   * @returns The first one that is. */
  next(fits: (frame: Frame) => boolean): Promise<Frame>;
}

/** A picture of one pixel. */
export const PIXEL = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="),
  (c) => c.charCodeAt(0),
);

/** What there is in a second world of the GM, which the program does not work in. */
export interface Elsewhere {
  /** The id of a note. */
  note: string;
  /** The id of a picture. */
  asset: string;
}

/** A test server with a program and what a test needs to look at its world. */
export interface ToolWorld {
  /** The program. */
  agent: Agent;
  /** The address of the server. */
  baseUrl: string;
  /** The world's id. */
  world: string;
  /** The user id of the fixture's player. */
  player: string;
  /** The version of the server. */
  version: string;
  /** Makes documents with `intent`.
   * @param docs The documents.
   * @returns Settles once they are saved. */
  create(...docs: WireDocument[]): Promise<void>;
  /** Changes one field of a document with `intent`.
   * @param id The document.
   * @param path The field.
   * @param old The value it has.
   * @param value The value it gets.
   * @returns Settles once it is saved. */
  change(id: string, path: string, old: unknown, value: unknown): Promise<void>;
  /** Reads a document as the GM.
   * @param id The document.
   * @returns The document as it is now, or nothing when it is gone. */
  read(id: string): Promise<WireDocument | undefined>;
  /** Reads the engine fields of a document that must exist.
   * @param id The document.
   * @returns The fields as they are now. */
  engine<T>(id: string): Promise<T>;
  /** Reads every document of a kind.
   * @param docType The kind.
   * @returns The documents. */
  all(docType: string): Promise<WireDocument[]>;
  /** Opens a tab as the fixture's player.
   * @returns The tab, once the server has let it in. */
  watch(): Promise<Watcher>;
  /** Sends a request as the GM's browser.
   * @param path The path on the server.
   * @param init What to send.
   * @returns The response. */
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** Sends a plain request with the program's key.
   * @param path The path on the server.
   * @param init What to send.
   * @returns The response. */
  asProgram(path: string, init?: RequestInit): Promise<Response>;
  /** Stores a file, as the browser's upload does.
   * @param name The file's name.
   * @param content The file.
   * @param type What kind of file it is.
   * @param world The world to store it in; this one when left out.
   * @returns What the server knows of it. */
  upload(name: string, content: Uint8Array<ArrayBuffer>, type: string, world?: string): Promise<Asset>;
  /** Makes a second world of the same GM, with a note and a picture in it.
   * @returns The ids of the note and the picture. */
  elsewhere(): Promise<Elsewhere>;
  /** Stops the program, the tabs and the server.
   * @returns Settles once the program is off. */
  stop(): Promise<void>;
}

/** Starts a server with a program at work in the fixture world.
 * @param opts What to start the server with.
 * @param opts.modulesDir The folder of installed modules.
 * @returns The world and the program.
 * @example
 * ```
 * const w = await startToolWorld();
 * await w.create(plainDoc(w.world, "note", { source: "A page" }));
 * await w.stop();
 * ```
 */
export async function startToolWorld(opts: Parameters<typeof startTestServer>[0] = {}): Promise<ToolWorld> {
  const server = await startTestServer(opts);
  const { world } = server.fixture;
  const cookie = await login(server.baseUrl, "gm", "pw");
  const key = await makeKey(server, "gm", "pw");
  const agent = await connectAgent(server, key);
  const tabs: WebSocket[] = [];

  const open = async (user: string): Promise<Watcher> => {
    const headers = { cookie: await login(server.baseUrl, user, "pw") };
    const tab = new WebSocket(`${server.wsUrl}?world=${world}`, { headers });
    tabs.push(tab);
    const frames: Frame[] = [];
    const waiting = new Set<() => void>();
    tab.on("message", (data) => {
      frames.push(JSON.parse(String(data)) as Frame);
      for (const look of [...waiting]) look();
    });
    const watcher: Watcher = {
      next: (fits) =>
        new Promise((resolve, reject) => {
          const late = setTimeout(() => {
            waiting.delete(look);
            reject(new Error(`no such frame; there were ${frames.map((f) => f.type).join(", ")}`));
          }, 10_000);
          const look = (): void => {
            const found = frames.find(fits);
            if (!found) return;
            clearTimeout(late);
            waiting.delete(look);
            resolve(found);
          };
          waiting.add(look);
          look();
        }),
    };
    await watcher.next((f) => f.type === "welcome");
    return watcher;
  };

  const ask = (path: string, init: RequestInit = {}): Promise<Response> =>
    fetch(`${server.baseUrl}${path}`, {
      ...init,
      headers: typeof init.body === "string" ? { "content-type": "application/json", cookie } : { cookie },
    });
  const documents = async (): Promise<WireDocument[]> => {
    const res = await ask(`/api/worlds/${world}/snapshot`);
    const snapshot = (await res.json()) as {
      /** Every document the GM may read. */
      documents: WireDocument[];
    };
    return snapshot.documents;
  };
  const read = async (id: string): Promise<WireDocument | undefined> => (await documents()).find((d) => d.id === id);
  const intent = async (ops: object[]): Promise<void> => {
    await agent.call("intent", { ops });
  };

  const upload: ToolWorld["upload"] = async (name, content, type, into = world) => {
    const form = new FormData();
    form.append("file", new Blob([content], { type }), name);
    const res = await ask(`/api/worlds/${into}/assets`, { method: "POST", body: form });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as Asset;
  };

  const first = await (await open("gm")).next((f) => f.type === "welcome");
  return {
    agent,
    baseUrl: server.baseUrl,
    world,
    player: server.fixture.player,
    version: String(first.server_version),
    create: (...docs) => intent(docs.map((doc) => ({ op: "create", doc }))),
    change: (id, path, old, value) => intent([{ op: "update", doc_id: id, changes: [{ path, old, new: value }] }]),
    read,
    engine: async <T>(id: string) => {
      const doc = await read(id);
      expect(doc, `the document ${id}`).toBeDefined();
      return doc!.engine as T;
    },
    all: async (docType) => (await documents()).filter((d) => d.doc_type === docType),
    watch: () => open("pl"),
    fetch: ask,
    asProgram: (path, init = {}) =>
      fetch(`${server.baseUrl}${path}`, { ...init, headers: { authorization: `Bearer ${key}` } }),
    upload,
    elsewhere: async () => {
      const made = await ask("/api/worlds", { method: "POST", body: JSON.stringify({ name: "Second" }) });
      const second = (await made.json()) as {
        /** The world's id. */
        id: string;
      };
      const note = plainDoc(second.id, "note", { source: "A page" });
      const saved = await ask(`/api/worlds/${second.id}/documents`, { method: "POST", body: JSON.stringify(note) });
      expect(saved.status).toBe(200);
      return { note: note.id, asset: (await upload("far.png", PIXEL, "image/png", second.id)).id };
    },
    stop: async () => {
      await agent.close();
      for (const tab of tabs) tab.close();
      server.stop();
    },
  };
}

/** A document of any kind that every member may read.
 * @param world The world's id.
 * @param docType The kind of document.
 * @param engine Its engine fields.
 * @param extra Fields to set besides.
 * @returns The document, ready for `create`.
 * @example
 * ```
 * const note = plainDoc("00000000-0000-4000-8000-000000000001", "note", { source: "A page" }, { name: "Rumours" });
 * ```
 */
export function plainDoc(world: string, docType: string, engine: unknown, extra: Partial<WireDocument> = {}): WireDocument {
  return {
    id: randomUuid(),
    scope: { kind: "world", world_id: world },
    doc_type: docType,
    schema_version: 1,
    name: null,
    source: null,
    owner: null,
    permissions: {
      default: "observer",
      users: {},
      property_overrides: {},
      capabilities: { by_role: {}, by_user: {} },
      gm_role: null,
    },
    embedded: {},
    parent_id: null,
    engine,
    system: {},
    created_at: 0,
    updated_at: 0,
    ...extra,
  };
}
