import { describe, it, expect, expectTypeOf, vi } from "vitest";
import { z } from "zod";
import type * as Ts from "@shadowcat/types";
import {
  parseServerMsg,
  DocRoleSchema,
  VisibilitySchema,
  WorldRoleSchema,
  RejectReasonSchema,
  PathErrorReasonSchema,
  WsErrorCodeSchema,
  SendMessageSchema,
  PathfindSchema,
  DocumentSchema,
  OperationSchema,
  SchemaTypeSchema,
  SchemaDeclarationSchema,
  FieldChangeSchema,
  CapabilityGrantsSchema,
  actorOwnerRefSchemaImpl,
  audioOpSchemaImpl,
  audienceSchemaImpl,
  capabilityGrantsSchemaImpl,
  capabilityRequirementSchemaImpl,
  contractProvideSchemaImpl,
  contractDeclarationSchemaImpl,
  schemaDeclarationSchemaImpl,
  permissionSetSchemaImpl,
  fieldChangeSchemaImpl,
  operationSchemaImpl,
  commandSchemaImpl,
  searchHitSchemaImpl,
  mergeConflictSchemaImpl,
  mergePullStatusSchemaImpl,
  pushInstanceStatusSchemaImpl,
  pushInstanceOutcomeSchemaImpl,
  mergeOutcomeSchemaImpl,
  mergeErrorKindSchemaImpl,
  serverMsgSchemaImpl,
  type ServerMsg,
  type ClientMsg,
  type WireOperation,
  type WireAudience,
  type WireAudioOp,
  type WireActorOwnerRef,
  type WireCapabilityGrants,
  type WireCapabilityRequirement,
  type WireContractProvide,
  type WireContractDeclaration,
  type WireSchemaDeclaration,
  type WirePermissionSet,
  type WireFieldChange,
  type WireCommand,
  type WireSearchHit,
  type WireMergeConflict,
  type WireMergePullStatus,
  type WirePushInstanceStatus,
  type WirePushInstanceOutcome,
  type WireMergeOutcome,
  type WireMergeErrorKind,
  parseCombats,
  EMPTY_COMBATS,
  CombatsPayloadSchema,
} from "./wire";

// Drift guard. Exact field-by-field type equality fights Zod's inference
// (`z.unknown()` → optional, i64 `bigint` → `number`), so the type-level guard
// covers the highest-value drift: enum membership and message/op discriminants.
// A renamed/added/removed enum variant or message tag in the Rust types fails
// typecheck here. Field-shape drift is exercised by the integration tests.
describe("wire drift guard — enums", () => {
  it("DocRole", () => {
    expectTypeOf<z.infer<typeof DocRoleSchema>>().toEqualTypeOf<Ts.DocRole>();
  });
  it("Visibility", () => {
    expectTypeOf<
      z.infer<typeof VisibilitySchema>
    >().toEqualTypeOf<Ts.Visibility>();
  });
  it("Visibility parses a recipient list and still rejects unknown tiers", () => {
    expect(VisibilitySchema.parse({ recipients: ["u1", "u2"] })).toEqual({
      recipients: ["u1", "u2"],
    });
    expect(VisibilitySchema.parse("gm_only")).toBe("gm_only");
    expect(VisibilitySchema.safeParse("recipients").success).toBe(false);
    expect(VisibilitySchema.safeParse({ recipients: [1] }).success).toBe(false);
  });
  it("WorldRole", () => {
    expectTypeOf<
      z.infer<typeof WorldRoleSchema>
    >().toEqualTypeOf<Ts.WorldRole>();
  });
  it("RejectReason", () => {
    expectTypeOf<
      z.infer<typeof RejectReasonSchema>
    >().toEqualTypeOf<Ts.RejectReason>();
  });
  it("PathErrorReason", () => {
    expectTypeOf<
      z.infer<typeof PathErrorReasonSchema>
    >().toEqualTypeOf<Ts.PathErrorReason>();
  });
  it("WsErrorCode", () => {
    expectTypeOf<
      z.infer<typeof WsErrorCodeSchema>
    >().toEqualTypeOf<Ts.WsErrorCode>();
  });
});

describe("wire drift guard — message discriminants", () => {
  it("ServerMsg type tags", () => {
    expectTypeOf<ServerMsg["type"]>().toEqualTypeOf<Ts.ServerMsg["type"]>();
  });
  it("Welcome capability fields match ts-rs", () => {
    type W = Extract<ServerMsg, { type: "welcome" }>;
    type T = Extract<Ts.ServerMsg, { type: "welcome" }>;
    // i64 fields (current_seq/server_time) are intentionally number vs bigint;
    // guard only the capability fields, which carry no i64 scalar mismatch.
    expectTypeOf<W["user_role"]>().toEqualTypeOf<T["user_role"]>();
    expectTypeOf<W["capability_requirements"]>().toEqualTypeOf<
      T["capability_requirements"]
    >();
    expectTypeOf<W["contract_declarations"]>().toEqualTypeOf<
      T["contract_declarations"]
    >();
  });
  it("ClientMsg type tags", () => {
    expectTypeOf<ClientMsg["type"]>().toEqualTypeOf<Ts.ClientMsg["type"]>();
  });
  it("Operation op tags", () => {
    expectTypeOf<WireOperation["op"]>().toEqualTypeOf<Ts.Operation["op"]>();
  });
  it("Welcome schema_declarations match ts-rs", () => {
    type W = Extract<ServerMsg, { type: "welcome" }>;
    type T = Extract<Ts.ServerMsg, { type: "welcome" }>;
    expectTypeOf<W["schema_declarations"]>().toEqualTypeOf<T["schema_declarations"]>();
  });
  it("Welcome online_users and the member_profile frame match ts-rs", () => {
    type W = Extract<ServerMsg, { type: "welcome" }>;
    type T = Extract<Ts.ServerMsg, { type: "welcome" }>;
    expectTypeOf<W["online_users"]>().toEqualTypeOf<T["online_users"]>();
    type P = Extract<ServerMsg, { type: "member_profile" }>;
    type TP = Extract<Ts.ServerMsg, { type: "member_profile" }>;
    expectTypeOf<P>().toEqualTypeOf<TP>();
  });
  it("Welcome agent_users and the agent_presence frame match ts-rs", () => {
    type W = Extract<ServerMsg, { type: "welcome" }>;
    type T = Extract<Ts.ServerMsg, { type: "welcome" }>;
    expectTypeOf<W["agent_users"]>().toEqualTypeOf<T["agent_users"]>();
    type A = Extract<ServerMsg, { type: "agent_presence" }>;
    expectTypeOf<Omit<A, "type">>().toEqualTypeOf<Ts.AgentPresenceMsg>();
  });
  it("Welcome role_capabilities matches ts-rs", () => {
    type W = Extract<ServerMsg, { type: "welcome" }>;
    type T = Extract<Ts.ServerMsg, { type: "welcome" }>;
    expectTypeOf<W["role_capabilities"]>().toEqualTypeOf<T["role_capabilities"]>();
  });
  it("combat_error is a ServerMsg discriminant", () => {
    type Found = Extract<ServerMsg["type"], "combat_error">;
    expectTypeOf<Found>().toEqualTypeOf<"combat_error">();
  });
  it("combat_advance is assignable as a ClientMsg", () => {
    const frame: ClientMsg = {
      type: "combat_advance",
      request_id: "00000000-0000-0000-0000-000000000001",
      combat_id: "00000000-0000-0000-0000-000000000002",
    };
    expectTypeOf(frame).toMatchTypeOf<ClientMsg>();
  });
  it("combat_advance_round and combat_rewind_round are assignable as ClientMsg", () => {
    const next: ClientMsg = { type: "combat_advance_round", request_id: "r", combat_id: "c" };
    const prev: ClientMsg = { type: "combat_rewind_round", request_id: "r", combat_id: "c" };
    expectTypeOf(next).toMatchTypeOf<ClientMsg>();
    expectTypeOf(prev).toMatchTypeOf<ClientMsg>();
  });
});

// Non-vacuous schema/type guard: asserts each unannotated `xImpl` const's OWN inferred type
// against its hand-written type, rather than `z.infer<typeof XSchema>` (which reads back the
// exported const's own `z.ZodType<T>` annotation and would trivially pass regardless of what the
// schema actually validates). A dropped discriminated-union arm or a field narrowed to a
// literal subtype fails `toEqualTypeOf` here.
describe("wire drift guard — non-vacuous schema/type assertions", () => {
  it("ActorOwnerRef", () => {
    expectTypeOf<z.infer<typeof actorOwnerRefSchemaImpl>>().toEqualTypeOf<WireActorOwnerRef>();
  });
  it("AudioOp", () => {
    expectTypeOf<z.infer<typeof audioOpSchemaImpl>>().toEqualTypeOf<WireAudioOp>();
  });
  it("Audience", () => {
    expectTypeOf<z.infer<typeof audienceSchemaImpl>>().toEqualTypeOf<WireAudience>();
  });
  it("CapabilityGrants", () => {
    expectTypeOf<z.infer<typeof capabilityGrantsSchemaImpl>>().toEqualTypeOf<WireCapabilityGrants>();
  });
  it("CapabilityRequirement", () => {
    expectTypeOf<
      z.infer<typeof capabilityRequirementSchemaImpl>
    >().toEqualTypeOf<WireCapabilityRequirement>();
  });
  it("ContractProvide", () => {
    expectTypeOf<z.infer<typeof contractProvideSchemaImpl>>().toEqualTypeOf<WireContractProvide>();
  });
  it("ContractDeclaration", () => {
    expectTypeOf<
      z.infer<typeof contractDeclarationSchemaImpl>
    >().toEqualTypeOf<WireContractDeclaration>();
  });
  it("SchemaDeclaration", () => {
    expectTypeOf<
      z.infer<typeof schemaDeclarationSchemaImpl>
    >().toEqualTypeOf<WireSchemaDeclaration>();
  });
  it("PermissionSet", () => {
    expectTypeOf<z.infer<typeof permissionSetSchemaImpl>>().toEqualTypeOf<WirePermissionSet>();
  });
  it("FieldChange", () => {
    expectTypeOf<z.infer<typeof fieldChangeSchemaImpl>>().toEqualTypeOf<WireFieldChange>();
  });
  it("Operation", () => {
    expectTypeOf<z.infer<typeof operationSchemaImpl>>().toEqualTypeOf<WireOperation>();
  });
  it("Command", () => {
    expectTypeOf<z.infer<typeof commandSchemaImpl>>().toEqualTypeOf<WireCommand>();
  });
  it("SearchHit", () => {
    expectTypeOf<z.infer<typeof searchHitSchemaImpl>>().toEqualTypeOf<WireSearchHit>();
  });
  it("MergeConflict", () => {
    expectTypeOf<z.infer<typeof mergeConflictSchemaImpl>>().toEqualTypeOf<WireMergeConflict>();
    expectTypeOf<WireMergeConflict>().toEqualTypeOf<Ts.MergeConflict>();
    expectTypeOf<WireMergeConflict["parentKind"]>().toEqualTypeOf<Ts.ParentKind>();
  });
  it("MergeErrorKind / MergePullStatus / PushInstanceStatus / MergeOutcome match ts-rs", () => {
    expectTypeOf<WireMergeErrorKind>().toEqualTypeOf<Ts.MergeErrorKind>();
    expectTypeOf<WireMergePullStatus>().toEqualTypeOf<Ts.MergePullStatus>();
    expectTypeOf<WirePushInstanceStatus>().toEqualTypeOf<Ts.PushInstanceStatus>();
    expectTypeOf<WirePushInstanceOutcome>().toEqualTypeOf<Ts.PushInstanceOutcome>();
    expectTypeOf<WireMergeOutcome>().toEqualTypeOf<Ts.MergeOutcome>();
  });
  it("MergePullStatus", () => {
    expectTypeOf<z.infer<typeof mergePullStatusSchemaImpl>>().toEqualTypeOf<WireMergePullStatus>();
  });
  it("PushInstanceStatus", () => {
    expectTypeOf<
      z.infer<typeof pushInstanceStatusSchemaImpl>
    >().toEqualTypeOf<WirePushInstanceStatus>();
  });
  it("PushInstanceOutcome", () => {
    expectTypeOf<
      z.infer<typeof pushInstanceOutcomeSchemaImpl>
    >().toEqualTypeOf<WirePushInstanceOutcome>();
  });
  it("MergeOutcome", () => {
    expectTypeOf<z.infer<typeof mergeOutcomeSchemaImpl>>().toEqualTypeOf<WireMergeOutcome>();
  });
  it("MergeErrorKind", () => {
    expectTypeOf<z.infer<typeof mergeErrorKindSchemaImpl>>().toEqualTypeOf<WireMergeErrorKind>();
  });
  // The finding's worked example: this is the one whose non-vacuity was hand-verified by
  // temporarily deleting the "reject" arm from `serverMsgSchemaImpl` and confirming this
  // assertion fails (see the buddy-fix report for the pasted failure/restore).
  it("ServerMsg", () => {
    expectTypeOf<z.infer<typeof serverMsgSchemaImpl>>().toEqualTypeOf<ServerMsg>();
  });
});

describe("wire drift guard — schema registry", () => {
  it("SchemaType enum", () => {
    expectTypeOf<z.infer<typeof SchemaTypeSchema>>().toEqualTypeOf<Ts.SchemaType>();
  });
  it("SchemaDeclaration shape", () => {
    // module_id/version/doc_type/subtree_pointer are strings, schema_format u32.
    expectTypeOf<
      z.infer<typeof SchemaDeclarationSchema>["subtree_pointer"]
    >().toEqualTypeOf<Ts.SchemaDeclaration["subtree_pointer"]>();
  });
});

describe("parseServerMsg", () => {
  it("validates a well-formed frame", () => {
    const m = parseServerMsg(
      JSON.stringify({
        type: "welcome",
        world: "w",
        current_seq: 0,
        server_time: 1,
        server_version: "0.0.0-test",
        keeps_deleted_files: true,
        world_default_grants: { by_role: {}, by_user: {} },
        user_role: "player",
        capability_requirements: [],
        contract_declarations: [],
        schema_declarations: [],
        online_users: [],
        agent_users: [],
      }),
    );
    expect(m?.type).toBe("welcome");
    // A frame missing role_capabilities entirely still parses — the .default fallback.
    if (m?.type === "welcome") {
      expect(m.role_capabilities).toEqual({ all: [], by_type: {} });
    }
  });

  it("parses welcome capability fields", () => {
    const m = parseServerMsg(
      JSON.stringify({
        type: "welcome",
        world: "w",
        current_seq: 0,
        server_time: 1,
        server_version: "0.0.0-test",
        keeps_deleted_files: true,
        world_default_grants: { by_role: { owner: ["core:manage_embedded"] }, by_user: {} },
        user_role: "gm",
        capability_requirements: [{ path_prefix: "/system/vision", caps: ["dnd5e:gm_vision"] }],
        contract_declarations: [],
        schema_declarations: [],
        online_users: [],
        agent_users: [],
      }),
    );
    expect(m?.type).toBe("welcome");
    if (m?.type === "welcome") {
      expect(m.user_role).toBe("gm");
      expect(m.capability_requirements[0].path_prefix).toBe("/system/vision");
      expect(m.world_default_grants.by_role.owner).toEqual(["core:manage_embedded"]);
    }
  });

  it("parses a search_result frame", () => {
    const m = parseServerMsg(
      JSON.stringify({
        type: "search_result",
        request_id: "r1",
        hits: []
      }),
    );
    expect(m?.type).toBe("search_result");
  });

  it("parses a search_update frame", () => {
    const m = parseServerMsg(
      JSON.stringify({ type: "search_update", request_id: "r1", hits: [] }),
    );
    expect(m?.type).toBe("search_update");
  });

  it("parses an inbound scene_ping frame", () => {
    const m = parseServerMsg(JSON.stringify({ type: "scene_ping", scene: "s1", x: 12, y: 34, user: "u1" }));
    expect(m?.type).toBe("scene_ping");
    if (m?.type === "scene_ping") {
      expect(m.x).toBe(12);
      expect(m.user).toBe("u1");
    }
  });

  it("parses an inbound explored_fog_reset frame, scoped and unscoped", () => {
    const scoped = parseServerMsg(
      JSON.stringify({ type: "explored_fog_reset", scene: "s1", user: "u1", level: "l1" }),
    );
    expect(scoped?.type).toBe("explored_fog_reset");
    if (scoped?.type === "explored_fog_reset") {
      expect(scoped.scene).toBe("s1");
      expect(scoped.user).toBe("u1");
      expect(scoped.level).toBe("l1");
    }

    const unscoped = parseServerMsg(
      JSON.stringify({ type: "explored_fog_reset", scene: "s1", user: null, level: null }),
    );
    expect(unscoped?.type).toBe("explored_fog_reset");
    if (unscoped?.type === "explored_fog_reset") {
      expect(unscoped.user).toBeNull();
      expect(unscoped.level).toBeNull();
    }
  });

  it("parses an inbound emote frame", () => {
    const m = parseServerMsg(
      JSON.stringify({ type: "emote", scene: "s1", token: "t1", user: "u1", emote: "😀" }),
    );
    expect(m?.type).toBe("emote");
    if (m?.type === "emote") {
      expect(m.token).toBe("t1");
      expect(m.user).toBe("u1");
      expect(m.emote).toBe("😀");
    }
  });

  it("parses an inbound ruler frame with every field, points as coordinate pairs", () => {
    const m = parseServerMsg(
      JSON.stringify({ type: "ruler", from: "u1", scene: "s1", points: [[1.5, 2.5], [3, 4]], active: true, origin: "o1" }),
    );
    expect(m).toEqual({ type: "ruler", from: "u1", scene: "s1", points: [[1.5, 2.5], [3, 4]], active: true, origin: "o1" });
    // A vertex that is not a pair is a malformed frame, never a partial one.
    expect(
      parseServerMsg(JSON.stringify({ type: "ruler", from: "u1", scene: "s1", points: [[1, 2, 3]], active: true, origin: "o1" })),
    ).toBeNull();
    expect(
      parseServerMsg(JSON.stringify({ type: "ruler", from: "u1", scene: "s1", points: [[1, 2]], origin: "o1" })),
    ).toBeNull();
    expect(
      parseServerMsg(JSON.stringify({ type: "ruler", from: "u1", scene: "s1", points: [[1, 2]], active: true })),
    ).toBeNull();
  });

  it("parses path_result and path_error server frames", () => {
    const ok = parseServerMsg(
      JSON.stringify({
        type: "path_result",
        request_id: "00000000-0000-0000-0000-000000000001",
        path: [[50, 50], [150, 50]],
        cost: 2,
        arrested: false,
        truncated: false,
        budget_cells: null,
      }),
    );
    expect(ok?.type).toBe("path_result");
    const err = parseServerMsg(
      JSON.stringify({
        type: "path_error",
        request_id: "00000000-0000-0000-0000-000000000001",
        message: "unreachable",
        reason: "unreachable",
      }),
    );
    expect(err?.type).toBe("path_error");
    expect(
      parseServerMsg(
        JSON.stringify({ type: "path_error", request_id: "00000000-0000-0000-0000-000000000001", message: "x" }),
      ),
    ).toBeNull();
  });

  it("parses a well-formed move_stream frame", () => {
    const frame = {
      type: "move_stream",
      request_id: "00000000-0000-0000-0000-000000000001",
      token_id: "00000000-0000-0000-0000-000000000002",
      mover: "00000000-0000-0000-0000-000000000003",
      scene: "00000000-0000-0000-0000-000000000004",
      start_server_ms: 1000.0,
      duration_ms: 500.0,
      stop: [100.0, 200.0],
      samples: [{ t_ms: 0.0, pos: [0.0, 0.0] }, { t_ms: 500.0, pos: [100.0, 200.0] }],
      mover_vision: [
        { t_ms: 0.0, polygons: [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]]] },
      ],
      mover_light: [
        { t_ms: 0.0, pos: [0.0, 0.0], bright: 200, dim: 600, color: 0xffd9a0, intensity: 1, falloff: "linear" as const, angle: 90, rotation: 45, polygons: [[[-600, -600], [600, -600], [600, 600]]] },
      ],
      cost: 3.5,
      truncated: true,
    };
    const m = parseServerMsg(JSON.stringify(frame));
    expect(m).not.toBeNull();
    expect(m?.type).toBe("move_stream");
    if (m?.type === "move_stream") {
      expect(m.stop).toEqual([100.0, 200.0]);
      expect(m.samples).toHaveLength(2);
      expect(m.mover_vision).toHaveLength(1);
      // A field absent from the schema is stripped by `z.object`, silently and with no parse
      // error, so asserting the VALUE survived is the only thing that catches an omitted key.
      expect(m.truncated).toBe(true);
      const vision = m.mover_vision;
      if (vision) expect(vision[0].polygons[0]).toHaveLength(3);
      // Same rule for the carried-light timeline: every field is asserted by value.
      expect(m.mover_light).toEqual([
        { t_ms: 0.0, pos: [0.0, 0.0], bright: 200, dim: 600, color: 0xffd9a0, intensity: 1, falloff: "linear" as const, angle: 90, rotation: 45, polygons: [[[-600, -600], [600, -600], [600, 600]]] },
      ]);
    }
  });

  it("parses a move_stream frame with null mover_vision (observer path)", () => {
    const frame = {
      type: "move_stream",
      request_id: "00000000-0000-0000-0000-000000000001",
      token_id: "00000000-0000-0000-0000-000000000002",
      mover: "00000000-0000-0000-0000-000000000003",
      scene: "00000000-0000-0000-0000-000000000004",
      start_server_ms: 1000.0,
      duration_ms: 500.0,
      stop: [100.0, 200.0],
      samples: [{ t_ms: 0.0, pos: [0.0, 0.0] }],
      mover_vision: null,
      // Nothing of the light reached this recipient: the server nulls the whole timeline.
      mover_light: null,
      cost: 1.0,
      truncated: false,
    };
    const m = parseServerMsg(JSON.stringify(frame));
    expect(m).not.toBeNull();
    expect(m?.type).toBe("move_stream");
    if (m?.type === "move_stream") {
      expect(m.mover_vision).toBeNull();
      expect(m.mover_light).toBeNull();
    }
  });

  it("parses a move_stream frame with null cost (clipped observer path)", () => {
    const frame = {
      type: "move_stream",
      request_id: "00000000-0000-0000-0000-000000000001",
      token_id: "00000000-0000-0000-0000-000000000002",
      mover: "00000000-0000-0000-0000-000000000003",
      scene: "00000000-0000-0000-0000-000000000004",
      start_server_ms: 1000.0,
      duration_ms: 500.0,
      stop: [100.0, 200.0],
      samples: [{ t_ms: 0.0, pos: [0.0, 0.0] }],
      mover_vision: null,
      mover_light: null,
      // A clipped observer never learns the authoritative cost — it may reflect
      // secret-region terrain their clipped samples don't reveal.
      cost: null,
      // Withheld on the same grounds: their samples and stop are already clipped, so the flag
      // would disclose whether something stopped the token beyond their vision.
      truncated: null,
    };
    const m = parseServerMsg(JSON.stringify(frame));
    expect(m).not.toBeNull();
    expect(m?.type).toBe("move_stream");
    if (m?.type === "move_stream") {
      expect(m.cost).toBeNull();
      expect(m.truncated).toBeNull();
    }
  });

  it("parses a glow-only move_stream frame (empty samples, admitted light) and keeps the light's photometry", () => {
    const frame = {
      type: "move_stream",
      request_id: "00000000-0000-0000-0000-000000000001",
      token_id: "00000000-0000-0000-0000-000000000002",
      mover: "00000000-0000-0000-0000-000000000003",
      scene: "00000000-0000-0000-0000-000000000004",
      start_server_ms: 1000.0,
      duration_ms: 500.0,
      stop: [100.0, 200.0],
      // The token never entered this recipient's sight; only its glow did.
      samples: [],
      mover_vision: null,
      mover_light: [
        { t_ms: 500.0, pos: [100.0, 200.0], bright: 200, dim: 600, color: 0xffd9a0, intensity: 0.8, falloff: "quadratic", polygons: [[[-500, -400], [700, -400], [700, 800]]] },
      ],
      cost: null,
      truncated: null,
    };
    const m = parseServerMsg(JSON.stringify(frame));
    expect(m).not.toBeNull();
    if (m?.type === "move_stream") {
      expect(m.samples).toEqual([]);
      // Asserted by value: `z.object` strips an undeclared key silently.
      expect(m.mover_light).toEqual([
        { t_ms: 500.0, pos: [100.0, 200.0], bright: 200, dim: 600, color: 0xffd9a0, intensity: 0.8, falloff: "quadratic", polygons: [[[-500, -400], [700, -400], [700, 800]]] },
      ]);
    }
  });

  it("rejects a light sample with an unknown falloff spelling", () => {
    const frame = {
      type: "move_stream",
      request_id: "00000000-0000-0000-0000-000000000001",
      token_id: "00000000-0000-0000-0000-000000000002",
      mover: "00000000-0000-0000-0000-000000000003",
      scene: "00000000-0000-0000-0000-000000000004",
      start_server_ms: 1000.0,
      duration_ms: 500.0,
      stop: [100.0, 200.0],
      samples: [],
      mover_vision: null,
      mover_light: [
        { t_ms: 0.0, pos: [0.0, 0.0], bright: 200, dim: 600, color: 0xffd9a0, intensity: 1, falloff: "cubic", polygons: [] },
      ],
      cost: null,
      truncated: null,
    };
    expect(parseServerMsg(JSON.stringify(frame))).toBeNull();
  });

  it("rejects a move_stream frame missing samples", () => {
    const frame = {
      type: "move_stream",
      request_id: "00000000-0000-0000-0000-000000000001",
      token_id: "00000000-0000-0000-0000-000000000002",
      mover: "00000000-0000-0000-0000-000000000003",
      scene: "00000000-0000-0000-0000-000000000004",
      start_server_ms: 1000.0,
      duration_ms: 500.0,
      stop: [100.0, 200.0],
      // samples intentionally omitted
      mover_vision: null,
    };
    expect(parseServerMsg(JSON.stringify(frame))).toBeNull();
  });

  it("returns null on malformed or unknown frames", () => {
    expect(parseServerMsg("{not json")).toBeNull();
    expect(parseServerMsg(JSON.stringify({ type: "nope" }))).toBeNull();
    expect(parseServerMsg(JSON.stringify({ type: "welcome" }))).toBeNull();
  });

  it("round-trips parent_id on a create op's document (scene-entity link)", () => {
    const doc = (id: string, parent_id: string | null): unknown => ({
      id,
      scope: { kind: "world", world_id: "w1" },
      doc_type: "token",
      schema_version: 1,
      name: null,
      source: null,
      owner: null,
      permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {},
      parent_id,
      engine: { x: 0, y: 0, w: 0, h: 0, rotation: 0, visual: null, actor_id: null, overrides: null, face: null },
      system: {},
      created_at: 0,
      updated_at: 0,
    });
    const m = parseServerMsg(
      JSON.stringify({
        type: "event",
        intent_id: null,
        command: {
          seq: 1,
          world_id: "w1",
          author: "a",
          ts: 0,
          ops: [
            { op: "create", doc: doc("t1", "scene-1") },
            { op: "create", doc: doc("s1", null) },
          ],
        },
      }),
    );
    expect(m?.type).toBe("event");
    if (m?.type === "event") {
      const [tokenOp, sceneOp] = m.command.ops;
      if (tokenOp.op === "create") expect(tokenOp.doc.parent_id).toBe("scene-1");
      if (sceneOp.op === "create") expect(sceneOp.doc.parent_id).toBeNull();
    }
  });
});

// Table-driven exhaustiveness: keyed on `Record<ServerMsg["type"], unknown>`, so a future
// `ServerMsg` tag fails to COMPILE here until a fixture is added — coverage cannot silently
// fall behind the union again the way it did for `reject`/`resync_begin`/`time_pong`/`error`/
// `ping`. Each fixture is the smallest frame that satisfies `ServerMsgSchema` for its tag.
describe("parseServerMsg — exhaustive per-tag coverage", () => {
  const minimalFrames: Record<ServerMsg["type"], unknown> = {
    welcome: {
      type: "welcome",
      world: "w",
      current_seq: 0,
      server_time: 0,
      server_version: "0.0.0-test",
      keeps_deleted_files: true,
      world_default_grants: { by_role: {}, by_user: {} },
      user_role: "player",
      capability_requirements: [],
      contract_declarations: [],
      schema_declarations: [],
      online_users: [],
      agent_users: [],
    },
    event: {
      type: "event",
      intent_id: null,
      command: { seq: 1, world_id: "w", author: "a", ts: 0, ops: [] },
    },
    reject: { type: "reject", intent_id: "i1", reason: "forbidden", detail: null },
    resync_begin: { type: "resync_begin", from_seq: 0 },
    resync_end: { type: "resync_end", current_seq: 0 },
    time_pong: { type: "time_pong", client_t0: 0, server_t: 0 },
    ping: { type: "ping" },
    error: { type: "error", code: "internal", message: "x" },
    search_result: { type: "search_result", request_id: "r", hits: [] },
    search_error: { type: "search_error", request_id: "r", message: "x" },
    search_update: { type: "search_update", request_id: "r", hits: [] },
    scene_derived: { type: "scene_derived", request_id: "r", channel: "c", computed_at_seq: 0 },
    scene_error: { type: "scene_error", request_id: "r", message: "x" },
    asset_changed: { type: "asset_changed", uuid: "u", op: "replaced", version: 1 },
    scene_ping: { type: "scene_ping", scene: "s", x: 0, y: 0, user: "u" },
    emote: { type: "emote", scene: "s", token: "t", user: "u", emote: "😀" },
    ruler: { type: "ruler", from: "u", scene: "s", points: [[1, 2]], active: true, origin: "o" },
    explored_fog_reset: { type: "explored_fog_reset", scene: "s", user: null, level: null },
    modules_changed: { type: "modules_changed" },
    presence: { type: "presence", user: "u", online: true },
    agent_presence: { type: "agent_presence", user: "u", connected: true },
    member_profile: { type: "member_profile", user: "u", username: "mock_user", colour: "#336699", pronouns: null, has_avatar: true },
    scrolling_text: { type: "scrolling_text", scene: "s", token: "t", text: "chill", gm_only: false },
    path_result: {
      type: "path_result",
      request_id: "r",
      path: [],
      cost: 0,
      arrested: false,
      truncated: false,
      budget_cells: null,
    },
    path_error: { type: "path_error", request_id: "r", message: "x", reason: "unreachable" },
    move_error: { type: "move_error", request_id: "r", message: "x" , tokens: ["t1"]},
    chat_error: { type: "chat_error", request_id: "r", message: "x" },
    combat_error: { type: "combat_error", request_id: "r", message: "x" },
    combat_result: { type: "combat_result", request_id: "r", seq: 1 },
    door_toggle_error: { type: "door_toggle_error", request_id: "r", message: "x" },
    place_effect_error: { type: "place_effect_error", request_id: "r", message: "x" },
    portal_offer: {
      type: "portal_offer",
      offer_id: "o",
      scene: "s",
      token: "t",
      prompt: null,
      options: [{ index: 0, label: "x", destination_name: null, available: true }],
      gm_only: false,
      owner: null,
    },
    portal_choice_error: { type: "portal_choice_error", request_id: "r", message: "x" },
    merge_result: {
      type: "merge_result",
      request_id: "r",
      outcome: { kind: "pull", child_id: "c", status: "applied" },
    },
    merge_error: { type: "merge_error", request_id: "r", reason: "forbidden" },
    undo_result: {
      type: "undo_result",
      request_id: "r",
      now: { seq: 2, change: "c" },
      warnings: [{ kind: "link_gone", document: "d", doc_type: "token", field: "/engine/actor_id" }],
    },
    undo_error: { type: "undo_error", request_id: "r", reason: "invalid", detail: "text" },
    move_stream: {
      type: "move_stream",
      request_id: "r",
      token_id: "t",
      mover: "m",
      scene: "s",
      start_server_ms: 0,
      duration_ms: 0,
      stop: [0, 0],
      samples: [{ t_ms: 0, pos: [0, 0] }],
      mover_vision: null,
      mover_light: null,
      cost: null,
      truncated: null,
    },
    evicted: { type: "evicted", user: "u", reason: "role_changed" },
    audio_error: { type: "audio_error", reason: "forbidden" },
    vfx: {
      type: "vfx",
      scene: "s",
      user: "u",
      asset: "a",
      x: 0,
      y: 0,
      scale: null,
      rotation: null,
      duration_ms: null,
      sound: null,
      elevation: null,
      id: "i",
    },
    present_note: { type: "present_note", note_id: "n", presented_by: "u" },
    tab_registered: { type: "tab_registered", tab_id: "t" },
    tab_call: { type: "tab_call", call_id: "c", tool: "demo__roll", input: {} },
    call_command_result: { type: "call_command_result", request_id: "r", result: { ok: true, value: null } },
  };

  for (const [type, frame] of Object.entries(minimalFrames)) {
    it(`parses a minimal "${type}" frame`, () => {
      const m = parseServerMsg(JSON.stringify(frame));
      expect(m).not.toBeNull();
      expect(m?.type).toBe(type);
    });
  }
});

describe("parseServerMsg — paused refusals", () => {
  it("carries the paused reason on reject, move_error and combat_error frames", () => {
    const frames = [
      { type: "reject", intent_id: "i", reason: "paused", detail: null },
      { type: "move_error", request_id: "r", message: "x", tokens: ["t1"], reason: "paused" },
      { type: "combat_error", request_id: "r", message: "x", reason: "paused" },
    ];
    for (const frame of frames) {
      const m = parseServerMsg(JSON.stringify(frame));
      expect(m?.type).toBe(frame.type);
      expect(m && "reason" in m ? m.reason : undefined).toBe("paused");
    }
  });
});

describe("parseServerMsg — merge frames with realistic payloads", () => {
  // A full `MergeConflict` entry: camelCase `parentKind`, `base` ABSENT (not null) —
  // the snapshot never held a value at the conflict path.
  const conflict = { path: "/system/hp", parent: 12, child: 11, parentKind: "set" };
  const pullOutcome = {
    kind: "pull",
    child_id: "00000000-0000-0000-0000-0000000000c1",
    status: { conflicts: [conflict] },
  };

  it("parses a merge_result carrying a conflict set", () => {
    const m = parseServerMsg(
      JSON.stringify({ type: "merge_result", request_id: "r", outcome: pullOutcome }),
    );
    expect(m?.type).toBe("merge_result");
    if (m?.type !== "merge_result") return;
    expect(m.outcome.kind).toBe("pull");
    if (m.outcome.kind !== "pull" || m.outcome.status === "applied") return;
    expect(m.outcome.status.conflicts).toHaveLength(1);
    const c = m.outcome.status.conflicts[0];
    expect(c.parentKind).toBe("set");
    expect(c.parent).toBe(12);
    expect(c.child).toBe(11);
    expect("base" in c).toBe(false);
  });

  it("parses stale_resolutions and unknown_resolution error frames carrying the fresh outcome", () => {
    for (const key of ["stale_resolutions", "unknown_resolution"] as const) {
      const m = parseServerMsg(
        JSON.stringify({
          type: "merge_error",
          request_id: "r",
          reason: { [key]: pullOutcome },
        }),
      );
      expect(m?.type).toBe("merge_error");
      if (m?.type !== "merge_error") continue;
      const reason = m.reason;
      expect(typeof reason).toBe("object");
      if (typeof reason !== "object") continue;
      const carried =
        typeof reason === "object" && key in reason
          ? (reason as Record<string, unknown>)[key]
          : undefined;
      expect(carried).toEqual(pullOutcome);
    }
  });
});

describe("DocumentSchema — envelope name + engine band", () => {
  const base = {
    id: "00000000-0000-0000-0000-000000000001",
    scope: { kind: "world", world_id: "w1" },
    doc_type: "actor",
    schema_version: 1,
    source: null,
    owner: null,
    permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
    embedded: {},
    parent_id: null,
    system: {},
    created_at: 0,
    updated_at: 0,
  };

  it("parses a document carrying a real name + engine body", () => {
    const parsed = DocumentSchema.parse({ ...base, name: "Strahd", engine: { displayName: "Vampire" } });
    expect(parsed.name).toBe("Strahd");
    expect(parsed.engine).toEqual({ displayName: "Vampire" });
  });

  it("parses a redacted document — name and engine nulled, never stripped", () => {
    const parsed = DocumentSchema.parse({ ...base, name: null, engine: null });
    expect(parsed.name).toBeNull();
    expect(parsed.engine).toBeNull();
  });

  it("rejects a document with no `name` key at all", () => {
    const { name: _name, ...withoutName } = { ...base, name: null, engine: {} };
    expect(DocumentSchema.safeParse(withoutName).success).toBe(false);
  });

  it("parses a document carrying a base snapshot", () => {
    const parsed = DocumentSchema.parse({
      ...base, name: "Inst", engine: {},
      base: { name: "Tmpl", engine: null, system: { hp: 1 }, embedded: {} },
    });
    expect((parsed.base as { name: string }).name).toBe("Tmpl");
  });

  it("parses a document with base absent or null (unstamped)", () => {
    expect(DocumentSchema.parse({ ...base, name: null, engine: null }).base).toBeUndefined();
    expect(DocumentSchema.parse({ ...base, name: null, engine: null, base: null }).base).toBeNull();
  });
});

describe("FieldChangeSchema", () => {
  it("rejects a frame that omits the pre-image key", () => {
    expect(FieldChangeSchema.safeParse({ path: "/system/hp", new: 3 }).success).toBe(false);
  });

  it("rejects a frame that omits the new-value key", () => {
    expect(FieldChangeSchema.safeParse({ path: "/system/hp", old: 1 }).success).toBe(false);
  });

  it("rejects a frame carrying only a path", () => {
    expect(FieldChangeSchema.safeParse({ path: "/system/hp" }).success).toBe(false);
  });

  it("accepts an explicit null pre-image, which is a real value for a new key", () => {
    expect(
      FieldChangeSchema.safeParse({ path: "/system/hp", old: null, new: 3 }).success,
    ).toBe(true);
  });

  it("accepts a removal, where new is conventionally null", () => {
    expect(
      FieldChangeSchema.safeParse({ path: "/system/hp", old: 1, new: null, remove: true })
        .success,
    ).toBe(true);
  });
});

describe("CapabilityGrantsSchema", () => {
  it("accepts the three document roles as grant keys", () => {
    expect(
      CapabilityGrantsSchema.safeParse({
        by_role: { owner: ["core:manage_embedded"], observer: [], none: [] },
        by_user: {},
      }).success,
    ).toBe(true);
  });

  it("accepts a partial role map, matching a Rust map that omits roles", () => {
    expect(
      CapabilityGrantsSchema.safeParse({ by_role: { owner: [] }, by_user: {} }).success,
    ).toBe(true);
  });

  it("rejects an unknown role key", () => {
    expect(
      CapabilityGrantsSchema.safeParse({ by_role: { admin: [] }, by_user: {} }).success,
    ).toBe(false);
  });

  it("still accepts an arbitrary user id as a by_user key", () => {
    expect(
      CapabilityGrantsSchema.safeParse({
        by_role: {},
        by_user: { "00000000-0000-0000-0000-000000000001": ["core:delete"] },
      }).success,
    ).toBe(true);
  });
});

describe("wire drift guard — Audience", () => {
  it("Audience kind tags", () => {
    expectTypeOf<WireAudience["kind"]>().toEqualTypeOf<Ts.Audience["kind"]>();
  });
});

describe("SendMessageSchema", () => {
  it("parses a send_message frame + actor_owner ref", () => {
    expect(
      SendMessageSchema.parse({
        type: "send_message",
        request_id: "00000000-0000-0000-0000-0000000000aa",
        channel: "all",
        content: "hi",
        actor_owner: {
          kind: "actor",
          actor_id: "00000000-0000-0000-0000-000000000001",
        },
      }).actor_owner?.kind,
    ).toBe("actor");
  });

  it("requires request_id", () => {
    expect(
      SendMessageSchema.safeParse({
        type: "send_message",
        channel: "all",
        content: "hi",
        actor_owner: null,
      }).success,
    ).toBe(false);
  });

  it("defaults audience to public when omitted", () => {
    const parsed = SendMessageSchema.parse({
      type: "send_message",
      request_id: "00000000-0000-0000-0000-0000000000aa",
      channel: "all",
      content: "hi",
      actor_owner: null,
    });
    expect(parsed.audience).toEqual({ kind: "public" });
  });

  it("parses a whisper audience with recipients", () => {
    const parsed = SendMessageSchema.parse({
      type: "send_message",
      request_id: "00000000-0000-0000-0000-0000000000aa",
      channel: "whispers",
      content: "psst",
      actor_owner: null,
      audience: {
        kind: "whisper",
        recipients: ["00000000-0000-0000-0000-000000000001"],
      },
    });
    expect(parsed.audience).toEqual({
      kind: "whisper",
      recipients: ["00000000-0000-0000-0000-000000000001"],
    });
  });

  it("parses a gm_only audience", () => {
    const parsed = SendMessageSchema.parse({
      type: "send_message",
      request_id: "00000000-0000-0000-0000-0000000000aa",
      channel: "gm",
      content: "for your eyes only",
      actor_owner: null,
      audience: { kind: "gm_only" },
    });
    expect(parsed.audience).toEqual({ kind: "gm_only" });
  });

  it("parses a blind audience", () => {
    const parsed = SendMessageSchema.parse({
      type: "send_message",
      request_id: "00000000-0000-0000-0000-0000000000aa",
      channel: "general",
      content: "/blindroll 1d20",
      actor_owner: null,
      audience: { kind: "blind" },
    });
    expect(parsed.audience).toEqual({ kind: "blind" });
  });

  it("carries an opaque system payload and treats it as optional", () => {
    const base = {
      type: "send_message",
      request_id: "00000000-0000-0000-0000-0000000000aa",
      channel: "all",
      content: "hi",
      actor_owner: null,
    };
    expect(SendMessageSchema.parse({ ...base, system: { a: [1] } }).system).toEqual({ a: [1] });
    expect(SendMessageSchema.parse(base).system).toBeUndefined();
  });
});

describe("PathfindSchema", () => {
  it("the Pathfind schema accepts an absent token", () => {
    expect(() =>
      PathfindSchema.parse({
        type: "pathfind",
        request_id: "r",
        scene: "s",
        start: [0, 0],
        waypoints: [[1, 1]],
        footprint_radius: 0.4,
      }),
    ).not.toThrow();
  });

  it("parses a named token", () => {
    const parsed = PathfindSchema.parse({
      type: "pathfind",
      request_id: "r",
      scene: "s",
      start: [0, 0],
      waypoints: [[1, 1]],
      footprint_radius: 0.4,
      token: "00000000-0000-0000-0000-000000000001",
    });
    expect(parsed.token).toBe("00000000-0000-0000-0000-000000000001");
  });

  it("rejects a non-uuid token", () => {
    expect(
      PathfindSchema.safeParse({
        type: "pathfind",
        request_id: "r",
        scene: "s",
        start: [0, 0],
        waypoints: [[1, 1]],
        footprint_radius: 0.4,
        token: "not-a-uuid",
      }).success,
    ).toBe(false);
  });
});

describe("parseCombats", () => {
  it("parses a well-formed combat channel payload", () => {
    const view = parseCombats({
      combats: [
        {
          id: "c1",
          scene_id: "s1",
          combatants: [
            {
              id: "cc1",
              resources: {
                movement: { binding: "tracked", current: 30, max: 30, error: null },
              },
              movement_cells: 6,
            },
            { id: "cc2", resources: null, movement_cells: null },
          ],
        },
      ],
    });
    expect(view.combats).toHaveLength(1);
    expect(view.combats[0].id).toBe("c1");
    expect(view.combats[0].sceneId).toBe("s1");
    expect(view.combats[0].combatants[0].resources?.movement.current).toBe(30);
    expect(view.combats[0].combatants[0].movementCells).toBe(6);
    expect(view.combats[0].combatants[1].resources).toBeNull();
  });

  it("fails closed to EMPTY_COMBATS on a malformed payload", () => {
    expect(parseCombats({ combats: "not-an-array" })).toEqual(EMPTY_COMBATS);
    expect(parseCombats(null)).toEqual(EMPTY_COMBATS);
    expect(parseCombats(undefined)).toEqual(EMPTY_COMBATS);
  });

  it("reports a malformed payload through the given logger, never the console", () => {
    const warn = vi.fn();
    const logger = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() };
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(parseCombats({ combats: "not-an-array" }, logger)).toEqual(EMPTY_COMBATS);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toBe("parseCombats: malformed combat channel payload");
      expect(typeof warn.mock.calls[0][1]).toBe("string");
      expect(consoleWarn).not.toHaveBeenCalled();
      expect(parseCombats({ combats: [] }, logger).combats).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      consoleWarn.mockRestore();
    }
  });

  it("CombatsPayloadSchema round-trips the same shape parseCombats accepts", () => {
    const raw = { combats: [{ id: "c1", scene_id: "s1", combatants: [] }] };
    expect(CombatsPayloadSchema.safeParse(raw).success).toBe(true);
  });
});

describe("OperationSchema move member", () => {
  // The exact serde wire bytes the server emits: `#[serde(tag = "op",
  // rename_all = "snake_case")]` with uuid strings and a null Option.
  const MOVE_WIRE = {
    op: "move",
    doc_id: "00000000-0000-0000-0000-000000000001",
    parent_id: "00000000-0000-0000-0000-000000000002",
    old_parent_id: null,
  };

  it("accepts the serde wire shape of a move operation", () => {
    const parsed = OperationSchema.parse(MOVE_WIRE);
    expect(parsed).toEqual(MOVE_WIRE);
  });

  it("rejects a move missing doc_id", () => {
    const { doc_id: _dropped, ...rest } = MOVE_WIRE;
    expect(() => OperationSchema.parse(rest)).toThrow();
  });
});
