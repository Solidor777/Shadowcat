// Tools an open tab offers to a program at work in the world. The server passes a call on to
// the tab (a `tab_call` frame); the handler runs here, with the person's own session, and its
// answer goes back.
import type { TabToolDecl, TabToolResult } from "./wire";

/** The owner whose tools keep their bare names; every other owner is a module id and prefixes
 * its tools' names. */
const CORE_OWNER = "core";

/** A plain JSON Schema object. */
export type JsonSchema = Record<string, unknown>;

/** What a handler throws to refuse a call with a reason a program can test for. */
export class TabToolRefusal extends Error {
  /**
   * A refusal to answer a call with.
   * @param reason A word a program can test for, such as `not_found`.
   * @param detail A sentence for a person, or `null`.
   * @example
   * ```ts
   * import { TabToolRefusal } from "@shadowcat/core";
   *
   * const refusal = new TabToolRefusal("not_found", "There is no such panel.");
   * ```
   */
  constructor(
    readonly reason: string,
    readonly detail: string | null = null,
  ) {
    super(detail ?? reason);
    this.name = "TabToolRefusal";
  }
}

/** What a handler returns to answer with a picture: an agent is sent it as a picture of its own,
 * beside the value. */
export class TabToolImage {
  /**
   * An answer with a picture.
   * @param mimeType The picture's media type, such as `image/png`.
   * @param data The picture's bytes in base64.
   * @param value The rest of the answer, a JSON value.
   * @example
   * ```ts
   * import { TabToolImage } from "@shadowcat/core";
   *
   * const answer = new TabToolImage("image/png", "iVBORw0KGgo=", { width: 1, height: 1 });
   * ```
   */
  constructor(
    readonly mimeType: string,
    readonly data: string,
    readonly value: unknown,
  ) {}
}

/** One tool a tab offers. */
export interface TabTool<I = unknown> {
  /** The tool's name, of the characters `a-z`, `0-9`, `_` and `-`. */
  name: string;
  /** What the tool does, as the calling program reads it. */
  description: string;
  /** The shape of the input. */
  input: JsonSchema;
  /** Whether the tool changes anything, on the screen or in the world. */
  changes: boolean;
  /** Carries out one call.
   * @param input The call's input, in the shape `input` describes.
   * @returns The tool's answer: a JSON value, nothing, or a `TabToolImage`. */
  handler(input: I): unknown | Promise<unknown>;
}

/** The tools this tab offers, kept by owner so that a module's tools go with the module. */
export class TabToolRegistry {
  /** Every offered tool by the name it is called with. */
  #tools = new Map<
    string,
    {
      /** `"core"` or the offering module's id. */
      owner: string;
      /** The tool as offered. */
      tool: TabTool;
    }
  >();
  /** How this tab answers the built-in commands the server passes to it, by command name. */
  #answers = new Map<string, TabTool["handler"]>();
  /** Told of every change to the list. */
  #listeners = new Set<() => void>();

  /**
   * Offers a tool. A module's tool is called `<module id>__<name>`.
   * @param owner `"core"`, or the offering module's id.
   * @param tool The tool.
   * @returns A dispose function that withdraws it.
   * @throws {Error} When a tool with the same called name is already offered.
   * @example
   * ```ts
   * import { TabToolRegistry } from "@shadowcat/core";
   *
   * const tools = new TabToolRegistry();
   * const withdraw = tools.register("my-module", {
   *   name: "shout",
   *   description: "Returns the text in capitals.",
   *   input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
   *   changes: false,
   *   handler: (input) => String((input as { text: string }).text).toUpperCase(),
   * });
   * ```
   */
  register(owner: string, tool: TabTool): () => void {
    const name = owner === CORE_OWNER ? tool.name : `${owner}__${tool.name}`;
    if (this.#tools.has(name)) throw new Error(`tab tool already registered: ${name}`);
    const entry = { owner, tool };
    this.#tools.set(name, entry);
    this.#emit();
    return () => {
      if (this.#tools.get(name) !== entry) return;
      this.#tools.delete(name);
      this.#emit();
    };
  }

  /**
   * Answers a built-in command that runs in a tab. The server already offers it under this name,
   * so it is not among the tools this tab declares.
   * @param command The command's name.
   * @param handler Carries out one call, as a tool's handler does.
   * @returns A dispose function that withdraws the answer.
   * @example
   * ```ts
   * import { TabToolRegistry } from "@shadowcat/core";
   *
   * const stop = new TabToolRegistry().answer("audio_listen_as", () => null);
   * stop();
   * ```
   */
  answer(command: string, handler: TabTool["handler"]): () => void {
    this.#answers.set(command, handler);
    return () => {
      if (this.#answers.get(command) === handler) this.#answers.delete(command);
    };
  }

  /**
   * Withdraws every tool of one owner.
   * @param owner The owner the tools were registered under.
   * @example
   * ```ts
   * import { TabToolRegistry } from "@shadowcat/core";
   *
   * new TabToolRegistry().removeModule("my-module");
   * ```
   */
  removeModule(owner: string): void {
    let removed = false;
    for (const [name, entry] of this.#tools) {
      if (entry.owner === owner) removed = this.#tools.delete(name);
    }
    if (removed) this.#emit();
  }

  /**
   * The offered tools as the server is told of them.
   * @returns One declaration per tool, in the order they were registered.
   * @example
   * ```ts
   * import { TabToolRegistry } from "@shadowcat/core";
   *
   * const declared = new TabToolRegistry().list();
   * ```
   */
  list(): TabToolDecl[] {
    return [...this.#tools].map(([name, { tool }]) => ({
      name,
      description: tool.description,
      input: tool.input,
      changes: tool.changes,
    }));
  }

  /**
   * Carries out one call.
   * @param name The name the tool is called with.
   * @param input The call's input.
   * @returns The handler's value (`null` when it returns nothing), or a refusal: `not_found` for
   * a name no tool has, the reason of a `TabToolRefusal` the handler throws, `failed` with the
   * message for anything else it throws.
   * @example
   * ```ts
   * import { TabToolRegistry } from "@shadowcat/core";
   *
   * const result = await new TabToolRegistry().call("shout", { text: "hi" });
   * ```
   */
  async call(name: string, input: unknown): Promise<TabToolResult> {
    const tool = this.#tools.get(name)?.tool;
    const handler = tool ? tool.handler.bind(tool) : this.#answers.get(name);
    if (!handler) return { ok: false, reason: "not_found", detail: `no tool named ${name}` };
    try {
      const answered = (await handler(input)) ?? null;
      const image = answered instanceof TabToolImage ? { mime_type: answered.mimeType, data: answered.data } : undefined;
      const value = answered instanceof TabToolImage ? answered.value : answered;
      // The answer goes back as JSON. A value that cannot be written so (a cycle, a BigInt, a
      // function) fails here, where the caller can still be told why.
      if (JSON.stringify(value) === undefined) throw new Error("the answer cannot be written as JSON");
      return { ok: true, value, image };
    } catch (e) {
      if (e instanceof TabToolRefusal) return { ok: false, reason: e.reason, detail: e.detail ?? undefined };
      return { ok: false, reason: "failed", detail: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * Watches the list.
   * @param listener Called after each tool is added or withdrawn.
   * @returns An unsubscribe function.
   * @example
   * ```ts
   * import { TabToolRegistry } from "@shadowcat/core";
   *
   * const stop = new TabToolRegistry().subscribe(() => {});
   * stop();
   * ```
   */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Tells every listener that the list changed.
   * @example
   * ```
   * // private method; called after register, its dispose and removeModule
   * ```
   */
  #emit(): void {
    for (const listener of this.#listeners) listener();
  }
}
