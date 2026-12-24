import type { AgentKeyView, MintedAgentKey } from "@shadowcat/types";
import { restError } from "./user-rest";
import { apiPath } from "./base-path";

// The signed-in user's agent keys (`/api/me/agent-keys`), which a program sends to work in a world.
// The server takes these routes with the login cookie alone, and checks that a key's owner is GM of a
// world on every request the key opens.

/** The caller's keys, newest first, without their secrets.
 * @returns The keys.
 * @example
 * ```ts
 * import { listAgentKeys } from "@shadowcat/core";
 *
 * const keys = await listAgentKeys();
 * ```
 */
export async function listAgentKeys(): Promise<AgentKeyView[]> {
  const res = await fetch(apiPath("/api/me/agent-keys"), { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(await restError(res, "list keys failed"));
  return (await res.json()) as AgentKeyView[];
}

/** Makes a key. The answer is the only time the key itself is shown.
 * @param label The name the key is listed under.
 * @returns The new key.
 * @example
 * ```ts
 * import { createAgentKey } from "@shadowcat/core";
 *
 * const made = await createAgentKey("laptop");
 * ```
 */
export async function createAgentKey(label: string): Promise<MintedAgentKey> {
  const res = await fetch(apiPath("/api/me/agent-keys"), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ label }),
  });
  if (!res.ok) throw new Error(await restError(res, "make key failed"));
  return (await res.json()) as MintedAgentKey;
}

/** Revokes a key: it opens nothing from then on, and a program at work with it is cut off.
 * @param id The key's id.
 * @returns Resolves once the key is revoked.
 * @example
 * ```ts
 * import { revokeAgentKey } from "@shadowcat/core";
 *
 * await revokeAgentKey("3f6f0b52-0000-0000-0000-000000000000");
 * ```
 */
export async function revokeAgentKey(id: string): Promise<void> {
  const res = await fetch(apiPath(`/api/me/agent-keys/${encodeURIComponent(id)}`), { method: "DELETE" });
  if (!res.ok) throw new Error(await restError(res, "revoke key failed"));
}
