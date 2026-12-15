import { expect, test, vi, afterEach } from "vitest";
import {
  listUsers,
  createUser,
  deleteUser,
  changeOwnPassword,
  ChangePasswordError,
  updateProfile,
  uploadAvatar,
  deleteAvatar,
  avatarUrl,
  listWorldMembers,
  createWorldInvite,
  listWorldInvites,
  revokeWorldInvite,
  setWorldMemberRole,
  removeWorldMember,
  resetUserPassword,
} from "./user-rest";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("listUsers GETs /api/users and returns the parsed accounts", async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => [{ id: "u-1", username: "root-admin", server_role: "admin" }],
  });
  vi.stubGlobal("fetch", fetchMock);
  const got = await listUsers();
  expect(fetchMock).toHaveBeenCalledWith("/api/users", expect.any(Object));
  expect(got).toEqual([{ id: "u-1", username: "root-admin", server_role: "admin" }]);
});

test("deleteUser issues DELETE and surfaces the server error body", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
  vi.stubGlobal("fetch", fetchMock);
  await deleteUser("u-2");
  expect(fetchMock.mock.calls[0][0]).toBe("/api/users/u-2");
  expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe("DELETE");

  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: "cannot delete the server's only administrator" }),
    }),
  );
  await expect(deleteUser("u-2")).rejects.toThrow(
    "cannot delete the server's only administrator",
  );
});

test("setWorldMemberRole POSTs user and role and surfaces the server's refusal", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
  vi.stubGlobal("fetch", fetchMock);
  await setWorldMemberRole("w-1", "u-2", "spectator");
  expect(fetchMock.mock.calls[0][0]).toBe("/api/worlds/w-1/members");
  const init = fetchMock.mock.calls[0][1] as RequestInit;
  expect(init.method).toBe("POST");
  expect(JSON.parse(init.body as string)).toEqual({ user: "u-2", role: "spectator" });

  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: "a world needs a GM" }) }),
  );
  await expect(setWorldMemberRole("w-1", "u-2", "player")).rejects.toThrow("a world needs a GM");
});

test("removeWorldMember issues DELETE and surfaces the server's refusal", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
  vi.stubGlobal("fetch", fetchMock);
  await removeWorldMember("w-1", "u-2");
  expect(fetchMock.mock.calls[0][0]).toBe("/api/worlds/w-1/members/u-2");
  expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe("DELETE");

  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: "a world needs a GM" }) }),
  );
  await expect(removeWorldMember("w-1", "u-2")).rejects.toThrow("a world needs a GM");
});

test("resetUserPassword POSTs the password and surfaces the server's rule text", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
  vi.stubGlobal("fetch", fetchMock);
  await resetUserPassword("u-2", "pw-long-enough");
  expect(fetchMock.mock.calls[0][0]).toBe("/api/users/u-2/password");
  const init = fetchMock.mock.calls[0][1] as RequestInit;
  expect(init.method).toBe("POST");
  expect(JSON.parse(init.body as string)).toEqual({ password: "pw-long-enough" });

  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({ error: "password must be at least 8 characters" }),
    }),
  );
  await expect(resetUserPassword("u-2", "short")).rejects.toThrow("password must be at least 8 characters");
});

test("changeOwnPassword POSTs both passwords and throws a status-carrying error on refusal", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
  vi.stubGlobal("fetch", fetchMock);
  await changeOwnPassword("old-pw", "new-password");
  expect(fetchMock.mock.calls[0][0]).toBe("/api/account/password");
  const init = fetchMock.mock.calls[0][1] as RequestInit;
  expect(init.method).toBe("POST");
  expect(JSON.parse(init.body as string)).toEqual({
    current_password: "old-pw",
    new_password: "new-password",
  });

  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({ error: "unauthorized" }) }),
  );
  const err = await changeOwnPassword("bad", "new-password").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ChangePasswordError);
  expect((err as ChangePasswordError).status).toBe(401);
  expect((err as ChangePasswordError).message).toBe("unauthorized");
});

test("updateProfile PUTs both fields as JSON and surfaces the server's rejection text", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
  vi.stubGlobal("fetch", fetchMock);
  await updateProfile({ colour: "#336699", pronouns: null });
  expect(fetchMock.mock.calls[0][0]).toBe("/api/account/profile");
  const init = fetchMock.mock.calls[0][1] as RequestInit;
  expect(init.method).toBe("PUT");
  expect(JSON.parse(init.body as string)).toEqual({ colour: "#336699", pronouns: null });

  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: false, status: 422, json: async () => ({ error: "bad colour" }) }),
  );
  await expect(updateProfile({ colour: "red", pronouns: null })).rejects.toThrow("bad colour");
});

test("uploadAvatar PUTs the raw file as the body and deleteAvatar issues DELETE", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
  vi.stubGlobal("fetch", fetchMock);
  const file = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
  await uploadAvatar(file);
  expect(fetchMock.mock.calls[0][0]).toBe("/api/account/avatar");
  const init = fetchMock.mock.calls[0][1] as RequestInit;
  expect(init.method).toBe("PUT");
  expect(init.body).toBe(file);

  await deleteAvatar();
  expect(fetchMock.mock.calls[1][0]).toBe("/api/account/avatar");
  expect((fetchMock.mock.calls[1][1] as RequestInit).method).toBe("DELETE");

  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: false, status: 413, json: async () => ({ error: "too large" }) }),
  );
  await expect(uploadAvatar(file)).rejects.toThrow("too large");
});

test("avatarUrl names the world-scoped route only when the member has an avatar", () => {
  expect(avatarUrl("w 1", "u1", true)).toBe("/api/worlds/w%201/members/u1/avatar");
  expect(avatarUrl("w1", "u1", false)).toBeNull();
  expect(avatarUrl("w1", "u1", undefined)).toBeNull();
});

test("avatarUrl appends the cache-busting version only when one is given", () => {
  expect(avatarUrl("w1", "u1", true, 3)).toBe("/api/worlds/w1/members/u1/avatar?v=3");
  expect(avatarUrl("w1", "u1", false, 3)).toBeNull();
});

test("listUsers surfaces the server's reason on the non-admin 403", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "forbidden" }) }),
  );
  await expect(listUsers()).rejects.toThrow(/forbidden/);
});

test("listUsers falls back to the status when the body is not JSON", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => {
        throw new Error("not json");
      },
    }),
  );
  await expect(listUsers()).rejects.toThrow(/403/);
});

test("listWorldMembers GETs the world roster", async () => {
  const member = { user: "u-1", username: "player-one", role: "player" };
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [member] });
  vi.stubGlobal("fetch", fetchMock);
  const got = await listWorldMembers("w1");
  expect(fetchMock).toHaveBeenCalledWith("/api/worlds/w1/members", expect.any(Object));
  expect(got).toEqual([member]);
});

test("listWorldMembers encodes the world id and surfaces the server's error text", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "not a member" }) });
  vi.stubGlobal("fetch", fetchMock);
  await expect(listWorldMembers("w 1")).rejects.toThrow(/not a member/);
  expect(fetchMock.mock.calls[0][0]).toBe("/api/worlds/w%201/members");
});

test("listWorldMembers passes a bounded AbortSignal to fetch", async () => {
  const member = { user: "u-1", username: "player-one", role: "player" };
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [member] });
  vi.stubGlobal("fetch", fetchMock);
  await listWorldMembers("w1");
  const init = fetchMock.mock.calls[0][1] as RequestInit;
  expect(init.signal).toBeInstanceOf(AbortSignal);
});

test("createUser POSTs the credential once and omits server_role when unset", async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ id: "u-3", username: "new-player", server_role: "user" }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const got = await createUser({ username: "new-player", password: "pw-new-player" });

  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/api/users");
  expect(init.method).toBe("POST");
  expect(JSON.parse(init.body as string)).toEqual({
    username: "new-player",
    password: "pw-new-player",
  });
  expect(got.server_role).toBe("user");
});

test("createUser forwards an explicit admin tier", async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ id: "u-4", username: "second-admin", server_role: "admin" }),
  });
  vi.stubGlobal("fetch", fetchMock);
  await createUser({ username: "second-admin", password: "pw-second", serverRole: "admin" });
  const init = fetchMock.mock.calls[0][1] as RequestInit;
  expect(JSON.parse(init.body as string).server_role).toBe("admin");
});

test("createUser surfaces the server's rejection reason, not a bare status", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: "username already taken" }),
    }),
  );
  await expect(
    createUser({ username: "root-admin", password: "pw-collision" }),
  ).rejects.toThrow(/username already taken/);
});

test("createUser falls back to the status when the body is not JSON", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error("not json");
      },
    }),
  );
  await expect(createUser({ username: "x-user", password: "pw-x" })).rejects.toThrow(/500/);
});

test("createWorldInvite POSTs only a world role and returns the minted code", async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      id: "i-1",
      code: "0123456789abcdef0123456789abcdef.fedcba9876543210fedcba9876543210",
      role: "player",
      expires_at: 1000,
    }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const got = await createWorldInvite("w1", "player");

  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/api/worlds/w1/invites");
  expect(init.method).toBe("POST");
  // No account is named and no server-tier field is sent: the request carries
  // a WorldRole and nothing else.
  expect(JSON.parse(init.body as string)).toEqual({ role: "player" });
  expect(got.code).toContain(".");
});

test("createWorldInvite surfaces the server's rejection reason", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: "forbidden" }),
    }),
  );
  await expect(createWorldInvite("w1", "player")).rejects.toThrow(/forbidden/);
});

test("listWorldInvites GETs the world's invites", async () => {
  const entry = {
    id: "i-1",
    role: "player",
    created_at: 1,
    expires_at: 2,
    revoked_at: null,
    consumed_at: null,
  };
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [entry] });
  vi.stubGlobal("fetch", fetchMock);
  const got = await listWorldInvites("w1");
  expect(fetchMock).toHaveBeenCalledWith("/api/worlds/w1/invites", expect.any(Object));
  expect(got).toEqual([entry]);
});

test("revokeWorldInvite DELETEs the invite by id", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetchMock);
  await revokeWorldInvite("w1", "i-1");
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/api/worlds/w1/invites/i-1");
  expect(init.method).toBe("DELETE");
});

test("revokeWorldInvite surfaces a rejection", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: "not found" }) }),
  );
  await expect(revokeWorldInvite("w1", "i-ghost")).rejects.toThrow(/not found/);
});
