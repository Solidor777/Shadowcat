// The tools that read a world, and those that change its people, rights and modules.
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildItemDoc } from "../../scene-docs";
import { randomUuid } from "../../uuid";
import { login } from "../server-process";
import { plainDoc, startToolWorld, type Elsewhere, type ToolWorld } from "./support";

let w: ToolWorld;
let elsewhere: Elsewhere;
beforeAll(async () => {
  // A fixed folder that every run writes anew, since a new one per run would never be cleaned up.
  const modulesDir = path.join(tmpdir(), "shadowcat-tool-tests-lanterns");
  mkdirSync(path.join(modulesDir, "lanterns"), { recursive: true });
  w = await startToolWorld({ modulesDir });
  const manifest = { id: "lanterns", version: "1.2.0", engines: { shadowcat: `^${w.version}` } };
  writeFileSync(path.join(modulesDir, "lanterns", "module.json"), JSON.stringify(manifest));
  elsewhere = await w.elsewhere();
});
afterAll(() => w?.stop());

/** Sets one of the world's settings, as the browser does. */
async function put(setting: string, value: unknown): Promise<void> {
  const res = await w.fetch(`/api/worlds/${w.world}/${setting}`, { method: "PUT", body: JSON.stringify(value) });
  expect(res.status, await res.text()).toBe(204);
}

/** Checks that a tool that asks for nothing refuses a field it does not know. */
async function refusesExtra(tool: string): Promise<void> {
  expect((await w.agent.refuse(tool, { everything: true })).reason).toBe("invalid");
}

describe("tool document_get", () => {
  it("does: returns a document as it is now", async () => {
    const note = plainDoc(w.world, "note", { source: "The bridge is out." }, { name: "Rumours" });
    await w.create(note);
    const { data } = await w.agent.call("document_get", { id: note.id });
    expect(data).toMatchObject({ id: note.id, name: "Rumours", engine: { source: "The bridge is out." } });
  });

  it("refuses: a document of another world", async () => {
    expect((await w.agent.refuse("document_get", { id: elsewhere.note })).reason).toBe("not_found");
  });
});

describe("tool document_list", () => {
  it("does: returns the documents of a kind in parts", async () => {
    await w.create(buildItemDoc(w.world, "Rope"), buildItemDoc(w.world, "Lantern"), buildItemDoc(w.world, "Chalk"));
    const kind = (await w.all("item")).map((d) => d.id).sort();
    const first = await w.agent.call("document_list", { type: "item", limit: 2 });
    const rest = await w.agent.call("document_list", { type: "item", offset: 2 });
    const ids = [first, rest].map((part) => (part.data!.documents as { id: string }[]).map((d) => d.id));
    expect(first.data!.total).toBe(kind.length);
    expect(ids).toEqual([kind.slice(0, 2), kind.slice(2)]);
  });

  it("refuses: a call that names no kind", async () => {
    expect((await w.agent.refuse("document_list", {})).reason).toBe("invalid");
  });
});

describe("tool world_snapshot", () => {
  it("does: returns every document and the number of the newest change", async () => {
    const before = await w.agent.call("events_wait", { after_seq: 0 });
    const whole = await w.agent.whole("world_snapshot", {});
    expect(whole.data!.seq).toBe(before.data!.current_seq);
    expect((whole.data!.documents as unknown[]).length).toBeGreaterThan(5);
  });

  it("refuses: a field it does not know", () => refusesExtra("world_snapshot"));
});

describe("tool member_list", () => {
  it("does: lists the people and their roles", async () => {
    const { data } = await w.agent.call("member_list", {});
    expect(data).toContainEqual(expect.objectContaining({ user: w.player, username: "pl", role: "player" }));
    expect(data).toHaveLength(2);
  });

  it("refuses: a field it does not know", () => refusesExtra("member_list"));
});

describe("tool invite_list", () => {
  it("does: lists an invite without its code", async () => {
    const body = JSON.stringify({ role: "player" });
    const res = await w.fetch(`/api/worlds/${w.world}/invites`, { method: "POST", body });
    const invite = (await res.json()) as { id: string; code: string };
    const { data } = await w.agent.call("invite_list", {});
    expect(data).toContainEqual(expect.objectContaining({ id: invite.id, role: "player" }));
    expect(JSON.stringify(data)).not.toContain(invite.code);
  });

  it("refuses: a field it does not know", () => refusesExtra("invite_list"));
});

describe("tool capability_defaults_get", () => {
  it("does: returns what the roles may do", async () => {
    const defaults = { by_type: {}, all: { by_role: { observer: ["core:edit_vision"] }, by_user: {} } };
    await put("capability-defaults", defaults);
    expect((await w.agent.call("capability_defaults_get", {})).data).toMatchObject(defaults);
  });

  it("refuses: a field it does not know", () => refusesExtra("capability_defaults_get"));
});

describe("tool capability_requirements_get", () => {
  it("does: returns the rights a field needs", async () => {
    const needed = [{ path_prefix: "/engine/vision", caps: ["mock:gm_vision"] }];
    await put("capability-requirements", needed);
    expect((await w.agent.call("capability_requirements_get", {})).data).toEqual(needed);
  });

  it("refuses: a field it does not know", () => refusesExtra("capability_requirements_get"));
});

describe("tool contracts_get", () => {
  it("does: returns what modules offer each other", async () => {
    const provides = [{ contract: "mock:lamp", cardinality: "singleton" }];
    const declared = [{ module_id: "lanterns", version: "1.2.0", provides, requires: [] }];
    await put("contracts", declared);
    expect((await w.agent.call("contracts_get", {})).data).toEqual(declared);
  });

  it("refuses: a field it does not know", () => refusesExtra("contracts_get"));
});

describe("tool schemas_get", () => {
  it("does: returns the shapes modules declared", async () => {
    const schema = { type: "object", properties: { oil: { type: "number" } } };
    const which = { doc_type: "item", subtree_pointer: "/system/lanterns" };
    const declared = [{ module_id: "lanterns", version: "1.2.0", schema_format: 1, ...which, schema }];
    await put("schemas", declared);
    expect((await w.agent.call("schemas_get", {})).data).toEqual(declared);
  });

  it("refuses: a field it does not know", () => refusesExtra("schemas_get"));
});

describe("tool module_list", () => {
  it("does: lists the installed modules", async () => {
    const { data } = await w.agent.call("module_list", {});
    expect(data).toEqual([expect.objectContaining({ id: "lanterns", manifest: expect.objectContaining({ version: "1.2.0" }) })]);
  });

  it("refuses: a field it does not know", () => refusesExtra("module_list"));
});

describe("tool world_modules_get", () => {
  it("does: lists the modules that are switched on", async () => {
    await put("enabled-modules", [{ id: "lanterns", validators_enabled: false }]);
    const { data } = await w.agent.call("world_modules_get", {});
    expect(data).toEqual([expect.objectContaining({ id: "lanterns" })]);
  });

  it("refuses: a field it does not know", () => refusesExtra("world_modules_get"));
});

/** Returns the member of the world with the login `username`. */
async function member(username: string): Promise<{ user: string; role: string } | undefined> {
  const { data } = await w.agent.call("member_list", {});
  return (data as unknown as { user: string; role: string; username: string }[]).find((m) => m.username === username);
}

describe("tool member_add", () => {
  it("does: changes the role of a member", async () => {
    await w.agent.call("member_add", { user: w.player, role: "spectator" });
    expect((await member("pl"))!.role).toBe("spectator");
  });

  it("refuses: a role there is not", async () => {
    const refused = await w.agent.refuse("member_add", { user: w.player, role: "captain" });
    expect(refused.reason).toBe("invalid");
  });
});

describe("tool member_remove", () => {
  it("does: takes someone out of the world", async () => {
    await w.agent.call("member_remove", { user: w.player });
    expect(await member("pl")).toBeUndefined();
    await w.agent.call("member_add", { user: w.player, role: "player" });
  });

  it("refuses: the only GM", async () => {
    const { user } = (await member("gm"))!;
    expect((await w.agent.refuse("member_remove", { user })).reason).toBe("conflict");
  });
});

describe("tool invite_create", () => {
  it("does: makes a code that lets someone in", async () => {
    await w.agent.call("member_remove", { user: w.player });
    const { data } = await w.agent.call("invite_create", { role: "spectator" });
    const body = JSON.stringify({ code: data!.code });
    const cookie = await login(w.baseUrl, "pl", "pw");
    const headers = { "content-type": "application/json", cookie };
    const joined = await fetch(`${w.baseUrl}/api/invites/accept`, { method: "POST", headers, body });
    expect(joined.status, await joined.text()).toBe(200);
    expect((await member("pl"))!.role).toBe("spectator");
  });

  it("refuses: a role there is not", async () => {
    expect((await w.agent.refuse("invite_create", { role: "captain" })).reason).toBe("invalid");
  });
});

describe("tool invite_revoke", () => {
  it("does: marks the invite as revoked", async () => {
    const { data } = await w.agent.call("invite_create", { role: "player" });
    await w.agent.call("invite_revoke", { id: data!.id });
    expect((await w.agent.refuse("invite_revoke", { id: data!.id })).reason).toBe("not_found");
  });

  it("refuses: an invite there is not", async () => {
    expect((await w.agent.refuse("invite_revoke", { id: randomUuid() })).reason).toBe("not_found");
  });
});

describe("tool capability_defaults_set", () => {
  it("does: sets what the roles may do", async () => {
    const defaults = { by_type: {}, all: { by_role: { observer: ["core:edit_vision"] }, by_user: {} } };
    await w.agent.call("capability_defaults_set", defaults);
    expect((await w.agent.call("capability_defaults_get", {})).data).toMatchObject(defaults);
  });

  it("refuses: a right that is not written as one", async () => {
    const defaults = { by_type: {}, all: { by_role: { observer: ["everything"] }, by_user: {} } };
    expect((await w.agent.refuse("capability_defaults_set", defaults)).reason).toBe("invalid");
  });
});

describe("tool capability_requirements_set", () => {
  it("does: sets the rights a field needs", async () => {
    const requirements = [{ path_prefix: "/engine/light", caps: ["mock:gm_light"] }];
    await w.agent.call("capability_requirements_set", { requirements });
    expect((await w.agent.call("capability_requirements_get", {})).data).toEqual(requirements);
  });

  it("refuses: a right that is not written as one", async () => {
    const requirements = [{ path_prefix: "/engine/light", caps: ["everything"] }];
    expect((await w.agent.refuse("capability_requirements_set", { requirements })).reason).toBe("invalid");
  });
});

describe("tool contracts_set", () => {
  it("does: sets what modules offer each other", async () => {
    const contracts = [{ module_id: "lanterns", version: "1.3.0", provides: [], requires: [] }];
    await w.agent.call("contracts_set", { contracts });
    expect((await w.agent.call("contracts_get", {})).data).toEqual(contracts);
  });

  it("refuses: a contract with no namespace", async () => {
    const contracts = [{ module_id: "lanterns", version: "1.3.0", provides: [], requires: ["oil"] }];
    expect((await w.agent.refuse("contracts_set", { contracts })).reason).toBe("invalid");
  });
});

describe("tool schemas_set", () => {
  /** A declaration about `subtree` of items. */
  const about = (subtree: string): object => ({
    module_id: "lanterns",
    version: "1.3.0",
    schema_format: 1,
    doc_type: "item",
    subtree_pointer: subtree,
    schema: { type: "object" },
  });

  it("does: sets the shapes modules declared", async () => {
    const schemas = [about("/system/wicks")];
    await w.agent.call("schemas_set", { schemas });
    expect((await w.agent.call("schemas_get", {})).data).toEqual(schemas);
  });

  it("refuses: a shape for a part that is not the module's", async () => {
    const refused = await w.agent.refuse("schemas_set", { schemas: [about("/engine")] });
    expect(refused.reason).toBe("invalid");
  });
});

describe("tool world_modules_set", () => {
  it("does: switches modules on, and off by leaving them out", async () => {
    const lanterns = { id: "lanterns", validators_enabled: false };
    const on = (): Promise<unknown> => w.agent.call("world_modules_get", {}).then((answer) => answer.data);
    await w.agent.call("world_modules_set", { modules: [lanterns] });
    expect(await on()).toEqual([expect.objectContaining({ id: "lanterns" })]);
    await w.agent.call("world_modules_set", { modules: [] });
    expect(await on()).toEqual([]);
  });

  it("refuses: a module that is not installed", async () => {
    const modules = [{ id: "nowhere", validators_enabled: false }];
    const refused = await w.agent.refuse("world_modules_set", { modules });
    expect(refused.reason).toBe("invalid");
    expect(refused.detail).toContain("nowhere");
  });
});
