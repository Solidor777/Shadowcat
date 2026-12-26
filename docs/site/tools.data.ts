/**
 * Data for the tools page: the server's command list, as generated into
 * `src/types/generated/commands.json`, turned into what the page shows. The page holds no
 * tool text of its own, so it cannot differ from the list.
 */
import { readFileSync } from "node:fs";

/** The parts of a JSON Schema that the page shows. */
interface Schema {
  /** A link to a named shape. */
  $ref?: string;
  /** The kind, or the kinds, of the value. */
  type?: string | string[];
  /** The one value allowed. */
  const?: unknown;
  /** The only values allowed. */
  enum?: unknown[];
  /** The shape of each item of a list. */
  items?: Schema;
  /** Alternative shapes. */
  anyOf?: Schema[];
  /** Alternative shapes, of which exactly one applies. */
  oneOf?: Schema[];
  /** A format of a string or a number, such as `uuid`. */
  format?: string;
  /** What the value is. */
  description?: string;
  /** The fields of an object. */
  properties?: Record<string, Schema>;
  /** The fields that must be there. */
  required?: string[];
}

/** One entry of the command list. */
interface Command {
  /** The name of the tool. */
  name: string;
  /** What it does. */
  about: string;
  /** What kind of command it is; `plumbing` is not offered as a tool. */
  kind: "route" | "message" | "agent" | "plumbing";
  /** Where it is carried out: by the server, or by a browser tab. */
  runs_on: "server" | "tab";
  /** Whether it changes something. */
  changes: boolean;
  /** Whether it can be tried first. */
  dry_run: "supported" | "not_applicable";
  /** The shape of the input. */
  input: Schema;
  /** The shape of the result, or `null` when it has none of its own. */
  result: Schema | null;
}

/** One field of an input or a result. */
export interface Field {
  /** Its name. */
  name: string;
  /** Its kind, in words. */
  type: string;
  /** Whether it must be there. */
  required: boolean;
  /** What it is. */
  about: string;
}

/** One tool, as the page shows it. */
export interface Tool {
  /** The name of the tool. */
  name: string;
  /** What it does. */
  about: string;
  /** Whether it changes something. */
  changes: boolean;
  /** Whether it can be tried first with `dry_run`. */
  dryRun: boolean;
  /** The fields of its input, `dry_run` apart. */
  input: Field[];
  /** The whole input schema, as text. */
  schema: string;
  /** The fields of its result; empty when the result is not an object. */
  result: Field[];
  /** The kind of its result, or `null` when it has none of its own. */
  resultType: string | null;
}

/** The data the page imports. */
declare const data: Tool[];
export { data };

/**
 * The kind of a value in words.
 * @param s The value's schema.
 * @returns The kind, such as `list of string (uuid)`.
 * @example
 * typeOf({ type: ["string", "null"] });
 */
function typeOf(s: Schema): string {
  if (s.$ref) return s.$ref.split("/").pop()!;
  const choices = s.anyOf ?? s.oneOf;
  if (choices) return [...new Set(choices.map(typeOf))].join(" or ");
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(" or ");
  const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
  const words = types.map((t) => {
    if (t === "array") return s.items ? `list of ${typeOf(s.items)}` : "list";
    if (t === "string" && s.format) return `string (${s.format})`;
    return t;
  });
  return words.join(" or ") || "any value";
}

/**
 * The fields of an object schema.
 * @param s The schema.
 * @returns One row per field, `dry_run` left out.
 * @example
 * fieldsOf({ properties: { id: { type: "string" } }, required: ["id"] });
 */
function fieldsOf(s: Schema): Field[] {
  return Object.entries(s.properties ?? {})
    .filter(([name]) => name !== "dry_run")
    .map(([name, field]) => ({
      name,
      type: typeOf(field),
      required: s.required?.includes(name) ?? false,
      about: field.description ?? "",
    }));
}

export default {
  watch: ["../../src/types/generated/commands.json"],
  /**
   * Reads the command list and keeps the tools the server itself carries out.
   * @param files The watched files: the command list.
   * @returns The tools, by name.
   * @example
   * load(["src/types/generated/commands.json"]);
   */
  load(files: string[]): Tool[] {
    const commands = JSON.parse(readFileSync(files[0], "utf8")) as Command[];
    return commands
      .filter((c) => c.kind !== "plumbing" && c.runs_on === "server")
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => ({
        name: c.name,
        about: c.about,
        changes: c.changes,
        dryRun: c.dry_run === "supported",
        input: fieldsOf(c.input),
        schema: JSON.stringify(c.input, null, 2),
        result: c.result ? fieldsOf(c.result) : [],
        resultType: c.result ? (c.result.type || c.result.$ref || c.result.anyOf || c.result.oneOf ? typeOf(c.result) : "object") : null,
      }));
  },
};
