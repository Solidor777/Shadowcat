// Runtime validation for the WebSocket wire protocol. The compile-time wire
// types come from `@shadowcat/types` (ts-rs output); these Zod schemas validate
// inbound server frames at the trust boundary, plus outbound client-frame
// schemas (e.g. `SendMessageSchema`) that callers may opt to validate before
// sending. This module's own "wire drift guard" test suites guard them against drift from
// the Rust types.
//
// i64/u32 fields arrive as JSON numbers and are modeled as `number` (seq and
// millisecond timestamps stay well within 2^53). ts-rs types i64 as `bigint`;
// using `number` keeps JSON.parse/stringify ergonomic (bigint is not
// JSON-serializable). The drift guard normalizes that one scalar difference.
//
// Schemas here are typed `z.ZodType<HandWrittenType>` rather than the reverse
// (`type X = z.infer<typeof XSchema>`), so the hand-written type stays the
// documentable declaration TypeDoc renders. That direction alone lets a
// SCHEMA narrower than the type pass silently: `z.ZodType<T> = expr` only
// requires `expr`'s inferred output be ASSIGNABLE to `T`, and a discriminated
// union missing an arm — or a field narrowed to a literal subtype — is still
// assignable to the wider declared type. Each such schema is therefore split
// into an unannotated `xImpl` const (its inferred type is exactly what the
// Zod expression structurally produces, not the target type read back
// through an annotation) and an exported `XSchema: z.ZodType<T> = xImpl`
// wrapper for callers; the module's test suite asserts
// `expectTypeOf<z.infer<typeof xImpl>>().toEqualTypeOf<T>()` against the
// unannotated const, which fails on both a dropped union arm and a narrowed
// field. A `z.lazy` self-referential schema (`SchemaSchema`, `DocumentSchema`)
// cannot take this split: TypeScript requires the annotation directly on the
// const a lazy callback recurses into, or the self-reference is an
// unresolvable circular type. Their guard is the weaker (but still real)
// one this pattern replaces everywhere else — missing-required-field
// detection via ordinary assignability — which is sound for them because
// neither declares a top-level discriminated union of its own to narrow.
import type { Logger } from "./logger";
import type {
  ChangeRef,
  CombatsPayload,
  DoorState,
  PortalOfferOption,
  RegionShape,
  ServerConfig,
  TlsStatus,
  UndoWarning,
} from "@shadowcat/types";
import { z } from "zod";

/** A wire integer (i64/u32) — see the module note on number vs bigint. */
const int = z.number().int();

export const DocRoleSchema = z.enum(["owner", "observer", "none"]);
/** Property-tier visibility: three bare-string tiers, or an exact user-id list (`recipients`) that never grants by role. */
export const VisibilitySchema = z.union([
  z.enum(["all", "gm_only", "owner_or_gm"]),
  z.object({ recipients: z.array(z.string()) }),
]);
export const WorldRoleSchema = z.enum(["gm", "player", "spectator"]);
export const RejectReasonSchema = z.enum([
  "forbidden",
  "conflict",
  "invalid",
  "paused",
]);
/** One thing about an undo that did not go back as it was. Mirrors `crate::ws::protocol::UndoWarning`. */
export const UndoWarningSchema = z.object({
  kind: z.enum([
    "changed_since",
    "gone",
    "already_there",
    "no_parent",
    "moved_to_top",
    "removed_inside",
    "moved_since",
    "kept",
    "not_valid",
    "link_gone",
    "file_gone",
    "passed_over",
  ]),
  document: z.string(),
  doc_type: z.string(),
  field: z.string().nullable(),
});
export const PathErrorReasonSchema = z.enum(["unreachable", "invalid", "exceeded"]);
/** Why a pathfind failed, as the server reports it on a `path_error` frame. */
export type WirePathErrorReason = z.infer<typeof PathErrorReasonSchema>;
export const EvictionReasonSchema = z.enum(["role_changed", "removed"]);
/** Why a member's connection to a world was ended by a membership change. */
export type WireEvictionReason = z.infer<typeof EvictionReasonSchema>;
export const WsErrorCodeSchema = z.enum([
  "world_not_found",
  "bad_message",
  "forbidden",
  "internal",
]);

/** Chat message attribution: who a message is spoken as. Mirrors `crate::chat::ActorOwnerRef`. */
export type WireActorOwnerRef =
  | {
      /** A canonical world-scoped actor document. */
      kind: "actor";
      /** The actor document id (world-pinned by `handle_send_message`). */
      actor_id: string;
    }
  | {
      /** An instanced actor addressed through its token. */
      kind: "token_instance";
      /** The token document id the instanced actor lives on. */
      token_id: string;
    };

// Unannotated impl const — see the module-level note above `z` import for why.
export const actorOwnerRefSchemaImpl = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("actor"), actor_id: z.string() }),
  z.object({ kind: z.literal("token_instance"), token_id: z.string() }),
]);
/** Validator for a `WireActorOwnerRef`. */
export const ActorOwnerRefSchema: z.ZodType<WireActorOwnerRef> = actorOwnerRefSchemaImpl;

/** The intended readership of a chat message beyond the ordinary world-readable default.
 * Carried on the `SendMessage` frame and stored verbatim in `MessageEngine`; drives the
 * document's `PermissionSet` server-side. `channel` stays a purely client-chosen label — the
 * server never validates it or derives audience from it. Mirrors `crate::chat::Audience`. */
export type WireAudience =
  | {
      /** Every world member may read (the default). */
      kind: "public";
    }
  | {
      /** Only `recipients` (plus the sender) may read. The GM reads it ONLY if their own
       * uuid is among `recipients` — not automatically. */
      kind: "whisper";
      /** User ids allowed to read; the sender is implicitly included. */
      recipients: string[];
    }
  | {
      /** Only whoever currently holds the GM role (plus the sender) may read — resolved
       * dynamically, not a frozen roster at send time. */
      kind: "gm_only";
    }
  | {
      /** Every member holds the message, but each roll in it carries its formula and result
       * only for the GM; any other reader (the roller included) gets the roll with both
       * keys absent. */
      kind: "blind";
    };

// Unannotated impl const — see the module-level note above the `z` import.
export const audienceSchemaImpl = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("public") }),
  z.object({ kind: z.literal("whisper"), recipients: z.array(z.string()) }),
  z.object({ kind: z.literal("gm_only") }),
  z.object({ kind: z.literal("blind") }),
]);
/** Validator for a `WireAudience`. */
export const AudienceSchema: z.ZodType<WireAudience> = audienceSchemaImpl;

export const ScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("compendium"), pack: z.string() }),
  z.object({ kind: z.literal("world"), world_id: z.string() }),
]);

export const SourceSchema = z.object({
  id: z.string(),
  pack: z.string().nullable(),
  version: int,
});

/** Additive capability grants beyond the built-in `DocRole` floor. Each map is keyed by
 * grantee — a `DocRole` or a user id — and its values are namespaced capability strings
 * (e.g. `core:manage_embedded`). Grants widen what a role/user may do on a document; they
 * never revoke the floor. Mirrors `crate::data::document::CapabilityGrants`. */
export type WireCapabilityGrants = {
  /** Extra capabilities granted to everyone holding a given `DocRole`, keyed by role. The
   * Rust source is a map that may omit any role, so every key is optional. */
  by_role: Partial<Record<z.infer<typeof DocRoleSchema>, string[]>>;
  /** Extra capabilities granted to specific users (by id), regardless of role. User ids are
   * genuinely open, so this map stays string-keyed. */
  by_user: Record<string, string[]>;
};

// Unannotated impl const — see the module-level note above the `z` import.
export const capabilityGrantsSchemaImpl = z.object({
  by_role: z.record(DocRoleSchema, z.array(z.string())),
  by_user: z.record(z.array(z.string())),
});
/** Validator for a `CapabilityGrants`. */
export const CapabilityGrantsSchema: z.ZodType<WireCapabilityGrants> = capabilityGrantsSchemaImpl;

/** The connecting user's own world-level capabilities, projected for their role out of the
 * world's `RoleCaps` (server: `project_role_caps_for`). Advisory mirror of the `core:create`
 * gate; never derives authority — the server remains the enforcement point. Mirrors
 * `crate::data::document::RoleCapabilities`. */
export type WireRoleCapabilities = {
  /** Capabilities held for every doc_type. */
  all: string[];
  /** Capabilities held only for the keyed doc_type. */
  by_type: Record<string, string[]>;
};

// Unannotated impl const — see the module-level note above the `z` import. Both fields are
// `#[serde(default)]` on the server (an older/partial frame still parses as empty), mirrored
// with `.default(...)` here so a Welcome missing this field entirely still parses.
export const roleCapabilitiesSchemaImpl = z.object({
  all: z.array(z.string()).default([]),
  by_type: z.record(z.array(z.string())).default({}),
});
/** Validator for a `RoleCapabilities`. */
export const RoleCapabilitiesSchema: z.ZodType<WireRoleCapabilities, z.ZodTypeDef, unknown> =
  roleCapabilitiesSchemaImpl;

/** A declarative requirement: writing any field under `path_prefix` requires the
 * actor to additionally hold every capability in `caps` (on top of the structural
 * base capability for that path). Pure data — the server enforces possession and
 * never interprets the meaning of the path or the capabilities. Mirrors
 * `crate::data::document::CapabilityRequirement`. */
export type WireCapabilityRequirement = {
  /** JSON-pointer prefix the rule applies to (writes at or under it). */
  path_prefix: string;
  /** Capabilities the writer must ALL hold, on top of the structural base
   * capability for the path (`required_cap_for_path`). */
  caps: string[];
};

// Unannotated impl const — see the module-level note above the `z` import.
export const capabilityRequirementSchemaImpl = z.object({
  path_prefix: z.string(),
  caps: z.array(z.string()),
});
/** Validator for a `CapabilityRequirement`. */
export const CapabilityRequirementSchema: z.ZodType<WireCapabilityRequirement> =
  capabilityRequirementSchemaImpl;

export const CardinalitySchema = z.enum(["singleton", "multi"]);

/** A UI surface contract a module provides, with its cardinality. Mirrors
 * `crate::data::document::ContractProvide`. */
export type WireContractProvide = {
  /** The surface contract id (e.g. `shadowcat.panel`). */
  contract: string;
  /** How many providers the contract admits. */
  cardinality: z.infer<typeof CardinalitySchema>;
};

// Unannotated impl const — see the module-level note above the `z` import.
export const contractProvideSchemaImpl = z.object({
  contract: z.string(),
  cardinality: CardinalitySchema,
});
/** Validator for a `ContractProvide`. */
export const ContractProvideSchema: z.ZodType<WireContractProvide> = contractProvideSchemaImpl;

/** A module's UI contract declaration: what surface contracts it provides and which it
 * requires an active provider for. Pure data — the server validates and distributes these
 * strings; it never holds components or runs module code. Mirrors
 * `crate::data::document::ContractDeclaration`. */
export type WireContractDeclaration = {
  /** Declaring module's id. */
  module_id: string;
  /** Declaring module's version. */
  version: string;
  /** Contracts this module provides, with cardinality. */
  provides: WireContractProvide[];
  /** Contract ids this module requires an active provider for. */
  requires: string[];
};

// Unannotated impl const — see the module-level note above the `z` import.
export const contractDeclarationSchemaImpl = z.object({
  module_id: z.string(),
  version: z.string(),
  provides: z.array(ContractProvideSchema),
  requires: z.array(z.string()),
});
/** Validator for a `ContractDeclaration`. */
export const ContractDeclarationSchema: z.ZodType<WireContractDeclaration> =
  contractDeclarationSchemaImpl;

export const SchemaTypeSchema = z.enum([
  "object",
  "array",
  "string",
  "number",
  "boolean",
  "null",
]);

/** Recursive structural type-tree. Absent fields are optional (the server
 * omits a `None` via `skip_serializing_if`). Shape only — never a value rule; the grammar
 * has no `enum`, numeric/string bounds, `pattern`, or `anyOf`/`oneOf` combinator. */
export type WireSchema = {
  /** The primitive/container kind this node matches; absent = unconstrained. */
  type?: z.infer<typeof SchemaTypeSchema>;
  /** Child schemas keyed by property name; meaningful only when `type` is `"object"`. */
  properties?: Record<string, WireSchema>;
  /** Property names that must be present; meaningful only when `type` is `"object"`. */
  required?: string[];
  /** Whether (or how) properties beyond `properties` are permitted. Absent behaves as `false`
   * (closed) — this grammar has no combinator, `pattern`, or value-range form, only shape. */
  additionalProperties?: boolean | WireSchema;
  /** The element schema; meaningful only when `type` is `"array"`. */
  items?: WireSchema;
  /** Whether `null` is also a valid value for the declared `type`. */
  nullable?: boolean;
};

// Annotated directly on this const (not split into an unannotated impl + exported wrapper,
// unlike its siblings) — `z.lazy` recurses into `SchemaSchema` by name below, and TypeScript
// cannot infer this const's own type from an expression that references itself; the annotation
// is what breaks that circularity. This is judged NOT to need the split for guard strength: the
// type has no top-level discriminated union to narrow, so the assignability check the
// annotation performs still catches a dropped/renamed required field (only union-arm narrowing
// would slip past a bare annotation, and there is none here to narrow).
export const SchemaSchema: z.ZodType<WireSchema> = z.lazy(() =>
  z.object({
    type: SchemaTypeSchema.optional(),
    properties: z.record(SchemaSchema).optional(),
    required: z.array(z.string()).optional(),
    additionalProperties: z.union([z.boolean(), SchemaSchema]).optional(),
    items: SchemaSchema.optional(),
    nullable: z.boolean().optional(),
  }),
);

/** A world's structural schema declaration: the `system`-band shape constraint a
 * module attaches to a doc_type's `system` subtree, GM-set and enforced server-side.
 * `schema_format` is the engine-owned vocabulary version; `version` is the module's content
 * version (provenance only). Mirrors `crate::data::document::SchemaDeclaration`. */
export type WireSchemaDeclaration = {
  /** Declaring module's id (provenance). */
  module_id: string;
  /** Declaring module's content version (provenance only). */
  version: string;
  /** Engine-owned schema-vocabulary version (`SCHEMA_FORMAT_V1`). */
  schema_format: number;
  /** The doc_type whose `system` band this schema constrains. */
  doc_type: string;
  /** Strict `/system/…` descendant pointer the schema roots at (set-time enforced). */
  subtree_pointer: string;
  /** The structural type-tree itself. */
  schema: WireSchema;
};

// Unannotated impl const — see the module-level note above the `z` import.
export const schemaDeclarationSchemaImpl = z.object({
  module_id: z.string(),
  version: z.string(),
  schema_format: int,
  doc_type: z.string(),
  subtree_pointer: z.string(),
  schema: SchemaSchema,
});
/** Validator for a `SchemaDeclaration`. */
export const SchemaDeclarationSchema: z.ZodType<WireSchemaDeclaration> =
  schemaDeclarationSchemaImpl;

/** A document's access-control set: default role, per-user role overrides, per-property
 * visibility overrides, capability grants, and an optional per-document GM-role cap. Mirrors
 * `crate::data::document::PermissionSet`. Named (rather than inferred inline via
 * `z.infer<typeof PermissionSetSchema>`) so every consumer — `WireDocument.permissions` and
 * `StampOpts.permissions` alike — resolves to one documented declaration instead of each site
 * synthesizing its own anonymous type. */
export type WirePermissionSet = {
  /** The role assigned to any user not individually listed in `users`. */
  default: z.infer<typeof DocRoleSchema>;
  /** Per-user role overrides, keyed by user id; takes precedence over `default` for that user. */
  users: Record<string, z.infer<typeof DocRoleSchema>>;
  /** Per-property visibility overrides, keyed by JSON pointer (e.g. `/system/hp`). See
   * `Access.can_see`/`filter_properties` for how these are enforced server-side. */
  property_overrides: Record<string, z.infer<typeof VisibilitySchema>>;
  /** Additive capability grants beyond the resolved role's built-in floor, by role and by user. */
  capabilities: WireCapabilityGrants;
  /** Caps the otherwise-unconditional GM see-all/edit-all short-circuit to this document's own
   * per-document role floor; `null` preserves the default unconditional GM access. See
   * `data::permission::effective_role`. */
  gm_role: z.infer<typeof DocRoleSchema> | null;
};

// Unannotated impl const — see the module-level note above the `z` import.
export const permissionSetSchemaImpl = z.object({
  default: DocRoleSchema,
  users: z.record(DocRoleSchema),
  property_overrides: z.record(VisibilitySchema),
  capabilities: CapabilityGrantsSchema,
  gm_role: DocRoleSchema.nullable(),
});
/** Validator for a `PermissionSet`. */
export const PermissionSetSchema: z.ZodType<WirePermissionSet> = permissionSetSchemaImpl;

/** The validated document shape (`bigint` i64 fields modeled as `number`). */
export type WireDocument = {
  /** Document id (UUID). Client-generated at Create — this is what lets the client apply the
   * doc optimistically under the same id the server will later confirm — and immutable
   * thereafter (no field-path Update reaches `/id`). */
  id: string;
  /** Placement: `{kind:"world", world_id}` or `{kind:"compendium", pack}`. See
   * `data::document::world_of` for the world-scope extraction authz keys off of. */
  scope: z.infer<typeof ScopeSchema>;
  /** Unconstrained wire string naming the document's kind (e.g. `actor`, `scene`, `message`).
   * Real server-side structural authority applies only to the 23 engine-defined types
   * (`data::engine::is_engine_doc_type`); any other value is a legitimate
   * client-only doc_type (e.g. `item`, see `ITEM_DOC_TYPE`). */
  doc_type: string;
  /** Per-document schema-migration marker (`CURRENT_SCHEMA_VERSION`, currently
   * 1). The dispatch machinery exists but has no real migration steps yet. */
  schema_version: number;
  /** Universal display name. Redacts to `null` (never a stripped key) under a `/name`
   * property-visibility override. */
  name: string | null;
  /** Template/instance provenance (source template id, its compendium pack if any, and its
   * content version at stamp time), or `null` for a document with no source. Mirrors
   * `crate::data::document::Source`. */
  source: z.infer<typeof SourceSchema> | null;
  /** Server-owned merge snapshot at last sync (`MergeBase`, defined server-side in
   * `merge::bands` and mirrored in generated TS). Derived by the server at Create and
   * refreshed by server merge writes — not client-writable (`/base` maps to no
   * capability, the same posture as `/source`). Present on any document stamped from a
   * template (top-level, per `source`); embedded children never carry one. */
  base?: unknown;
  /** This document's OWN `/owner` field, or `null` if unowned. Gated by `EDIT_PERMISSIONS`
   * server-side (not the bare `Owner` role), so an owner can never reassign it. A linked
   * token's EFFECTIVE owner (used for authz) can differ from this raw value — see
   * `data::permission::effective_owner`. */
  owner: string | null;
  /** The document's access-control set. See `WirePermissionSet`. */
  permissions: WirePermissionSet;
  /** Child documents keyed by `doc_type` (e.g. an actor's inventory `item`s). Each embedded
   * doc is itself a full `WireDocument`, recursively. */
  embedded: Record<string, WireDocument[]>;
  /** Scene-entity link: the parent scene's id (or other parent); `null` for top-level docs
   * (actors, compendium entries, scenes). No capability path reaches `/parent_id`
   * (`required_cap_for_path` returns `None` for it) — immutable via field-path Update. */
  parent_id: string | null;
  /** Engine band: present iff `doc_type` is engine-defined; validated + typed via the
   * generated `*Engine` structs (`@shadowcat/types`). `z.unknown()` infers an optional
   * property, so an absent/non-engine doc_type's `engine` key is simply undefined. */
  engine?: unknown;
  /** Opaque `system` body; `z.unknown()` infers an optional property. The server enforces
   * only structural rules on it (size cap, JSON validity, optional structural shape schema) —
   * it never interprets the value semantically. */
  system?: unknown;
  /** Server-set creation timestamp (ms since epoch). */
  created_at: number;
  /** Server-set last-modification timestamp (ms since epoch); advances on every applied
   * field change. */
  updated_at: number;
};

/** Validates a `WireDocument` envelope. `embedded` holds child documents, so the
 * schema is recursive (`z.lazy`). Callers differ on how a parse failure is handled —
 * this schema does not itself guarantee uniform treatment: `parseServerMsg` uses
 * `safeParse` and treats a failure as absent (`null`), but `applyOperation`'s
 * `"update"` branch (the `store` module) calls the throwing `.parse()` on the
 * post-image; that throw propagates out of `OptimisticClient.applyCommand`'s
 * per-op loop mid-command, leaving any sibling ops already applied earlier in the
 * same command committed while the rest of the command is abandoned, and out of
 * `WsClient.applyEvent`, which catches it, surfaces it via `onError`, and still
 * advances `nextExpected` — leaving the target document at its stale pre-update
 * value, not absent. */
// Annotated directly on this const for the same reason as `SchemaSchema` above (a `z.lazy`
// self-reference to `DocumentSchema` by name below forces the annotation here to break the
// circular type inference). Judged NOT to need the impl-const split: `WireDocument` has no
// top-level discriminated union of its own, so the annotation's assignability check still
// catches a dropped/renamed required field; only a narrowed nested field would slip past it,
// and every nested field with union structure (`permissions`, `scope`) already resolves through
// its own split, guard-covered schema.
export const DocumentSchema: z.ZodType<WireDocument> = z.lazy(() =>
  z.object({
    id: z.string(),
    scope: ScopeSchema,
    doc_type: z.string(),
    schema_version: int,
    name: z.string().nullable(),
    source: SourceSchema.nullable(),
    base: z.unknown(),
    owner: z.string().nullable(),
    permissions: PermissionSetSchema,
    embedded: z.record(z.array(DocumentSchema)),
    parent_id: z.string().nullable(),
    engine: z.unknown(),
    system: z.unknown(),
    created_at: int,
    updated_at: int,
  }),
);

/** One field-level change with its pre-image. Mirrors `crate::data::command::FieldChange`.
 * `old`/`new` are always present on the wire (the Rust struct has no
 * `skip_serializing_if` on either) and `fieldChangeSchemaImpl` rejects a frame that omits
 * either key at runtime. They stay typed optional here only because Zod v3 infers an object
 * field's declared optionality structurally: any field whose output type admits `undefined`
 * — which `z.unknown()`'s output always does — is inferred optional regardless of what a
 * `.refine()` on the whole object enforces at runtime, so the declared type cannot be
 * tightened to "required key, unknown value" against that inference rule. This is a Zod v3
 * inference limit, not a claim that the server may omit either key. */
export type WireFieldChange = {
  /** JSON pointer to the field, e.g. `/system/hp`. */
  path: string;
  /** OCC pre-image: the raw currently-stored value (`values_semantically_eq`
   * compares it at apply time server-side; a mismatch rejects the intent). */
  old?: unknown;
  /** The value to write (unused when `remove` is true). */
  new?: unknown;
  /** When true, REMOVE the object key at `path` (genuine absence) instead of
   * setting `new`. Object keys only — array-index removal is rejected server-side
   * (`remove_pointer`). Omitted on the wire when false (mirrors the server's
   * `#[serde(default, skip_serializing_if)]`). */
  remove?: boolean;
};

// Unannotated impl const — see the module-level note above the `z` import.
export const fieldChangeSchemaImpl = z
  .object({
    path: z.string(),
    // `z.unknown()` alone would accept an ABSENT key, because `undefined` satisfies
    // `unknown`. The Rust source never omits either value key, so a frame lacking one is
    // malformed. `.refine` on the whole object is what sees absence — a per-key schema
    // cannot distinguish "absent" from "present and undefined".
    old: z.unknown(),
    new: z.unknown(),
    remove: z.boolean().optional(),
  })
  .refine((v) => "old" in v, { message: "field change must carry an `old` pre-image", path: ["old"] })
  .refine((v) => "new" in v, { message: "field change must carry a `new` value", path: ["new"] });
/** Validator for a single field change carried by an `Operation`. */
export const FieldChangeSchema: z.ZodType<WireFieldChange> = fieldChangeSchemaImpl;

/** A single operation within a `Command`. Mirrors `crate::data::command::Operation`. */
export type WireOperation =
  | {
      /** Insert a whole new document. */
      op: "create";
      /** The full document to insert. */
      doc: WireDocument;
    }
  | {
      /** Remove a document (carries the full pre-image for invertibility). */
      op: "delete";
      /** The document as it existed at deletion. */
      doc: WireDocument;
    }
  | {
      /** Field-level changes against an existing document. */
      op: "update";
      /** Target document id. */
      doc_id: string;
      /** Ordered field changes, each with its OCC pre-image. */
      changes: WireFieldChange[];
    }
  | {
      /** Re-parent a top-level document: rewrite its envelope `parent_id`.
       * GM-only and Create-validity-gated server-side (`apply_intent`). */
      op: "move";
      /** Target document id. */
      doc_id: string;
      /** New parent (`null` = top level). */
      parent_id: string | null;
      /** OCC pre-image of the current parent. */
      old_parent_id: string | null;
    };

// Unannotated impl const — see the module-level note above the `z` import.
export const operationSchemaImpl = z.discriminatedUnion("op", [
  z.object({ op: z.literal("create"), doc: DocumentSchema }),
  z.object({ op: z.literal("delete"), doc: DocumentSchema }),
  z.object({
    op: z.literal("update"),
    doc_id: z.string(),
    changes: z.array(FieldChangeSchema),
  }),
  z.object({
    op: z.literal("move"),
    doc_id: z.string(),
    parent_id: z.string().nullable(),
    old_parent_id: z.string().nullable(),
  }),
]);
/** Validator for a single `Operation` within a `Command`. */
export const OperationSchema: z.ZodType<WireOperation> = operationSchemaImpl;

/** A command that has been assigned a per-world sequence number. Mirrors
 * `crate::data::command::Command`. */
export type WireCommand = {
  /** Per-world monotonic sequence number (the client's replay watermark). */
  seq: number;
  /** World the command applied to. */
  world_id: string;
  /** Originating user. */
  author: string;
  /** Author-side timestamp, Unix epoch milliseconds. */
  ts: number;
  /** The applied operations, in order. */
  ops: WireOperation[];
};

// Unannotated impl const — see the module-level note above the `z` import.
export const commandSchemaImpl = z.object({
  seq: int,
  world_id: z.string(),
  author: z.string(),
  ts: int,
  ops: z.array(OperationSchema),
});
/** Validator for a `Command`. */
export const CommandSchema: z.ZodType<WireCommand> = commandSchemaImpl;

/** One search result: the per-recipient-filtered document, its BM25 relevance, and a
 * highlighted snippet. Mirrors `crate::data::search::SearchHit`. */
export type WireSearchHit = {
  /** The matched document, already per-recipient filtered. */
  document: WireDocument;
  /** BM25 relevance as SQLite returns it (lower = more relevant). */
  score: number;
  /** Highlighted match snippet from the recipient's own index partition. `index_content` sweeps
   * the document's `name`, the engine-aware reader-facing projection of `engine`, and —
   * through `collect_leaves` — every string AND number leaf of `system`, so any of them can
   * surface here and in `document` (never `doc_type` itself, which a server-side `doc_types`
   * filter narrows instead). Rendered text is still client-supplied and unvalidated for
   * charset, so a consumer must render this as inert text and never as innerHTML. */
  snippet: string;
};

// Unannotated impl const — see the module-level note above the `z` import.
export const searchHitSchemaImpl = z.object({
  document: DocumentSchema,
  score: z.number(),
  snippet: z.string(),
});
/** Validator for a `SearchHit`. */
export const SearchHitSchema: z.ZodType<WireSearchHit> = searchHitSchemaImpl;

/** A single position sample in a `move_stream` timeline. `t_ms` is elapsed milliseconds from
 * `start_server_ms`; `pos` is the scene-coord cell-center at that instant. INVARIANT:
 * `t_ms >= 0`; samples are ordered by ascending `t_ms`. Mirrors `crate::ws::protocol::PosSample`. */
export type WireMoveStreamSample = {
  /** Elapsed time in milliseconds from the enclosing frame's `start_server_ms`. */
  t_ms: number;
  /** Scene-coordinate position (x, y) at this sample instant. */
  pos: [number, number];
};

/** A single vision-polygon sample in a `move_stream` timeline, paired with a position sample
 * by `t_ms`. Ordered `[x,y]` vertices of a visible region at this instant; multiple polygons
 * cover non-contiguous visible regions. Not necessarily convex. Sent only for the mover.
 * Mirrors `crate::ws::protocol::VisionSample`. */
export type WireMoveStreamVisionSample = {
  /** Elapsed time in milliseconds — matches the corresponding position sample's `t_ms`. */
  t_ms: number;
  /** Visibility polygons (scene coords) visible at this instant. Each polygon is an ordered
   * list of [x, y] vertices; multiple polygons cover non-contiguous visible areas. */
  polygons: [number, number][][];
};

/** A single carried-light sample in a `move_stream` timeline, paired with a position sample
 * by `t_ms`: the mover's enabled emission raycast at that instant's position. `pos` is the
 * emitter position and `bright`/`dim` its reaches, all in scene units; `color` is the packed
 * `0xRRGGBB` tint; `polygons` the `blocksLight`-occluded illumination polygon(s), NOT clipped
 * to the recipient's line of sight (the client intersects them with its own fog). Mirrors
 * `crate::ws::protocol::LightSample`. */
export type WireMoveStreamLightSample = {
  /** Elapsed time in milliseconds — matches the corresponding position sample's `t_ms`. */
  t_ms: number;
  /** The emitter's scene-coordinate position (x, y) at this instant. */
  pos: [number, number];
  /** Full-brightness reach from `pos`, scene units. */
  bright: number;
  /** Dim-light outer reach from `pos`, scene units — the server's admission disc radius. */
  dim: number;
  /** Packed `0xRRGGBB` light color. */
  color: number;
  /** The emission's intensity in `[0, 1]`. With `falloff`, what makes the sample
   * self-describing: the server's per-recipient clip composes an in-flight light into the
   * illumination field from the frame alone. */
  intensity: number;
  /** The emission's falloff curve across the dim band (`FalloffCurve`'s wire spelling). */
  falloff: "linear" | "quadratic" | "none";
  /** Cone width in degrees; absent for a radial light. */
  angle?: number;
  /** Effective cone direction in degrees at this instant (`0` = +x, growing toward +y);
   * present exactly when `angle` is. A token-following cone already holds the bearer's
   * rotation plus the authored offset. */
  rotation?: number;
  /** The light's illumination polygon(s) at this instant, each an ordered list of [x, y]
   * scene-coord vertices. */
  polygons: [number, number][][];
};

/** A field changed on both the template (parent) and instance (child) sides since the last
 * sync. `base`/`parent`/`child` are ABSENT (not `null`) when that side has no value at
 * `path` — the template deleted it, the instance deleted it, or the snapshot never held it —
 * matching the server engine's absent-not-null emission. Mirrors `merge::MergeConflict`. */
export type WireMergeConflict = {
  /** The RFC-6901 pointer of the conflicting field. */
  path: string;
  /** The last-synced snapshot's value at `path`; absent when the snapshot has no value
   * there. */
  base?: unknown;
  /** The template side's current value at `path`; absent iff the template deleted it. */
  parent?: unknown;
  /** The instance side's current value at `path`; absent iff the instance deleted it. */
  child?: unknown;
  /** How taking the template side resolves this conflict: `set` writes `parent`, `delete`
   * removes the key. */
  parentKind: "set" | "delete";
};

// Unannotated impl const — see the module-level note above the `z` import.
export const mergeConflictSchemaImpl = z.object({
  path: z.string(),
  base: z.unknown(),
  parent: z.unknown(),
  child: z.unknown(),
  parentKind: z.enum(["set", "delete"]),
});
/** Validator for a `WireMergeConflict`. */
export const MergeConflictSchema: z.ZodType<WireMergeConflict> = mergeConflictSchemaImpl;

/** How a `merge_pull` resolved. In a plain `merge_result` reply, `applied` means the merge
 * committed and a `conflicts` object means NOTHING was written — the conflict set is the
 * client modal's input. In the fresh outcome carried by a `stale_resolutions`/
 * `unknown_resolution` rejection, `applied` instead means "the merge is currently
 * conflict-free; the rejected call wrote nothing". Mirrors `ws::protocol::MergePullStatus`. */
export type WireMergePullStatus = "applied" | {
  /** The conflict set the client's modal input reads. */
  conflicts: WireMergeConflict[];
};

// Unannotated impl const — see the module-level note above the `z` import.
export const mergePullStatusSchemaImpl = z.union([
  z.literal("applied"),
  z.object({ conflicts: z.array(mergeConflictSchemaImpl) }),
]);
/** Validator for a `WireMergePullStatus`. */
export const MergePullStatusSchema: z.ZodType<WireMergePullStatus> = mergePullStatusSchemaImpl;

/** How one instance fared in a `merge_push`. `excluded` means exactly one thing: the
 * instance is VISIBLE to the pusher but not writable by them per the per-path derivation.
 * An instance the pusher cannot see at all is omitted from the outcome — no entry, name,
 * or count — mirroring redaction's existence-hiding. Mirrors `ws::protocol::PushInstanceStatus`. */
export type WirePushInstanceStatus = "applied" | {
  /** The conflict set the client's modal input reads for this instance. */
  conflicts: WireMergeConflict[];
} | "excluded";

// Unannotated impl const — see the module-level note above the `z` import.
export const pushInstanceStatusSchemaImpl = z.union([
  z.literal("applied"),
  z.object({ conflicts: z.array(mergeConflictSchemaImpl) }),
  z.literal("excluded"),
]);
/** Validator for a `WirePushInstanceStatus`. */
export const PushInstanceStatusSchema: z.ZodType<WirePushInstanceStatus> =
  pushInstanceStatusSchemaImpl;

/** One instance's entry in a `merge_push` outcome. Mirrors
 * `ws::protocol::PushInstanceOutcome`. */
export type WirePushInstanceOutcome = {
  /** The instance this entry reports. */
  instance_id: string;
  /** The pusher-VISIBLE display name for the modal's group label; `null` only when
   * redaction itself withholds it — an entry never carries a name the pusher is not
   * otherwise entitled to read. */
  name: string | null;
  /** What happened to this instance. */
  status: WirePushInstanceStatus;
};

// Unannotated impl const — see the module-level note above the `z` import.
export const pushInstanceOutcomeSchemaImpl = z.object({
  instance_id: z.string(),
  name: z.string().nullable(),
  status: pushInstanceStatusSchemaImpl,
});
/** Validator for a `WirePushInstanceOutcome`. */
export const PushInstanceOutcomeSchema: z.ZodType<WirePushInstanceOutcome> =
  pushInstanceOutcomeSchemaImpl;

/** The outcome of a merge intent, reported by `merge_result`. Mirrors
 * `ws::protocol::MergeOutcome`. */
export type WireMergeOutcome =
  | {
      /** Outcome of a `merge_pull`. */
      kind: "pull";
      /** The instance merged into. */
      child_id: string;
      /** Applied or conflicted (nothing written). A revert-style single status literal
       * (`ws::protocol::MergeRevertStatus`) is used only by the `revert` arm below. */
      status: WireMergePullStatus;
    }
  | {
      /** Outcome of a `merge_push`: one entry per same-world instance of the template
       * VISIBLE to the pusher (an invisible instance is omitted entirely —
       * existence-hiding parity with redaction). */
      kind: "push";
      /** The template pushed. */
      template_id: string;
      /** Per-instance outcomes. */
      instances: WirePushInstanceOutcome[];
    }
  | {
      /** Outcome of a `merge_revert`. Revert never conflicts, so the status is always
       * `applied` (`ws::protocol::MergeRevertStatus`). */
      kind: "revert";
      /** The instance reset. */
      child_id: string;
      /** Always `applied`. */
      status: "applied";
    };

// Unannotated impl const — see the module-level note above the `z` import.
export const mergeOutcomeSchemaImpl = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pull"),
    child_id: z.string(),
    status: mergePullStatusSchemaImpl,
  }),
  z.object({
    kind: z.literal("push"),
    template_id: z.string(),
    instances: z.array(pushInstanceOutcomeSchemaImpl),
  }),
  z.object({
    kind: z.literal("revert"),
    child_id: z.string(),
    status: z.literal("applied"),
  }),
]);
/** Validator for a `WireMergeOutcome`. */
export const MergeOutcomeSchema: z.ZodType<WireMergeOutcome> = mergeOutcomeSchemaImpl;

/** Why a merge intent was rejected. The `stale_resolutions`/`unknown_resolution`/`unresolvable`
 * objects carry the FRESH outcome — the merge as recomputed from live documents at rejection
 * time — so the client re-opens its modal without a round trip; their client-side handling is
 * identical, the distinction is diagnostic. Mirrors `ws::protocol::MergeErrorKind`. */
export type WireMergeErrorKind =
  | "not_found"
  | "not_an_instance"
  | "forbidden"
  | "corrupt_base"
  | {
      /** The outcome as recomputed from live documents at rejection time. */
      stale_resolutions: WireMergeOutcome;
    }
  | {
      /** The outcome as recomputed from live documents at rejection time. */
      unknown_resolution: WireMergeOutcome;
    }
  | {
      /** The outcome as recomputed at rejection time: a submitted path IS a current conflict,
       * but the template's side cannot be applied to the current merged shape (the instance
       * replaced a container the template edited inside); the user can choose the instance's
       * side instead. */
      unresolvable: WireMergeOutcome;
    }
  | "internal";

// Unannotated impl const — see the module-level note above the `z` import.
export const mergeErrorKindSchemaImpl = z.union([
  z.literal("not_found"),
  z.literal("not_an_instance"),
  z.literal("forbidden"),
  z.literal("corrupt_base"),
  z.object({ stale_resolutions: mergeOutcomeSchemaImpl }),
  z.object({ unknown_resolution: mergeOutcomeSchemaImpl }),
  z.object({ unresolvable: mergeOutcomeSchemaImpl }),
  z.literal("internal"),
]);
/** Validator for a `WireMergeErrorKind`. */
export const MergeErrorKindSchema: z.ZodType<WireMergeErrorKind> = mergeErrorKindSchemaImpl;

/** A picture that comes with a tool's answer. Mirrors `ws::protocol::TabImage`. */
export interface TabImage {
  /** Its media type, such as `image/png`. */
  mime_type: string;
  /** Its bytes in base64. */
  data: string;
}

/** How a tab tool ended. Mirrors `ws::protocol::TabToolResult`. */
export type TabToolResult =
  | {
      /** It did its work. */
      ok: true;
      /** What it answered. Optional only because `z.unknown()` infers it so. */
      value?: unknown;
      /** The picture it made, when it made one. */
      image?: TabImage;
    }
  | {
      /** It refused or failed. */
      ok: false;
      /** A short fixed word, such as `invalid` or `failed`. */
      reason: string;
      /** The sentence that explains it, when there is one. */
      detail?: string;
    };

/** Validator for `TabToolResult`; kept unannotated for the drift-guard test. */
export const tabToolResultSchemaImpl = z.union([
  z.object({
    ok: z.literal(true),
    value: z.unknown(),
    image: z.object({ mime_type: z.string(), data: z.string() }).optional(),
  }),
  z.object({ ok: z.literal(false), reason: z.string(), detail: z.string().optional() }),
]);

/** One tool a browser tab offers. Mirrors `ws::protocol::TabToolDecl`. */
export interface TabToolDecl {
  /** `[a-z0-9_-]`, at most 64; a module's tool is named `<module id>__<name>`. */
  name: string;
  /** What the tool does, for the program that reads the tool list. */
  description: string;
  /** The JSON Schema of the tool's input, of an object. */
  input: unknown;
  /** Whether the tool changes or shows something. */
  changes: boolean;
}

/** The `welcome` server frame, sent right after a successful join. Carries the world's default
 * capability grants, the connecting user's world role, and the declarative capability
 * requirements so the client can replicate access resolution for advisory UI gating (the server
 * remains authoritative). A named `ServerMsg` union arm (rather than an inline object literal)
 * so it resolves to one documented declaration wherever it is referenced, including through the
 * `ws-client` module's re-export. */
export type WireWelcome = {
  /** Discriminant literal selecting the `welcome` variant of `ServerMsg`. */
  type: "welcome";
  /** The joined world. */
  world: string;
  /** The world's latest committed seq at join time. */
  current_seq: number;
  /** Server wall-clock at send, Unix epoch milliseconds. */
  server_time: number;
  /** The running server's semver (`CARGO_PKG_VERSION`). The client's load-time
   * engine-compat gate checks each external module's `engines.shadowcat` range against
   * this; delivered here (authenticated, per-session) rather than on public
   * `/api/config` to avoid disclosing the exact build to unauthenticated callers. */
  server_version: string;
  /** Whether a deleted file goes to the server trash, where an undo takes it back. */
  keeps_deleted_files: boolean;
  /** The world's default per-document capability grants. */
  world_default_grants: WireCapabilityGrants;
  /** The connecting user's role in this world. */
  user_role: z.infer<typeof WorldRoleSchema>;
  /** Declarative path-prefix capability requirements (advisory mirror). */
  capability_requirements: WireCapabilityRequirement[];
  /** The world's UI contract declarations, so the client can validate its loaded module
   * set against the world's declared topology. */
  contract_declarations: WireContractDeclaration[];
  /** The world's structural schema declarations, so the client can mirror
   * expectations. Informational/parity only — the client Zod gate validates client-side; this is
   * NOT a client enforcement gate. */
  schema_declarations: WireSchemaDeclaration[];
  /** The connecting user's own world-level capabilities — the `core:create` policy
   * `apply_intent` consults — projected for their role. Advisory mirror. */
  role_capabilities: WireRoleCapabilities;
  /** The members with at least one live connection in this world at send time, the receiving
   * user included. Seeds the presence map; later `presence` frames carry the transitions. */
  online_users: string[];
  /** The users with a program at work in this world at send time. Later `agent_presence` frames
   * carry the changes. */
  agent_users: string[];
};

/** Every frame the server sends, discriminated by `type`. Mirrors
 * `crate::ws::protocol::ServerMsg`. */
export type ServerMsg =
  | WireWelcome
  | {
      /** A sequenced broadcast carrying the authoritative command. */
      type: "event";
      /** The committed, per-recipient-filtered command. */
      command: WireCommand;
      /** Originator's correlation token; `null` on the shared broadcast (an originator
       * confirms its own write by receiving this echo of its authored command), and
       * non-null when the write was made under an intent id, correlating this event back
       * to that specific intent. */
      intent_id: string | null;
    }
  | {
      /** An `intent` the write path refused, addressed to its originator only. */
      type: "reject";
      /** The refused intent's correlation token. */
      intent_id: string;
      /** Why it was refused. */
      reason: z.infer<typeof RejectReasonSchema>;
      /** Player/GM-presentable detail text, rendered as a TEXT NODE only. DECLARED optional
       * because Zod infers any field whose output admits `undefined` as structurally optional
       * (the same boundary rule `WireFieldChange.old`/`new` documents): the Rust source marks
       * `detail` `#[serde(default)]`, so a frame omitting it is valid and parses to `undefined`.
       * Consumers read `detail ?? null`. */
      detail?: string | null;
    }
  | {
      /** Opens a resync replay range. */
      type: "resync_begin";
      /** First seq delivered in the replay (inclusive). At least the client's requested
       * `from_seq`; higher when the server raised it to the user's resync floor, in which case the
       * replay leaves a gap the client must close by reloading current state. */
      from_seq: number;
    }
  | {
      /** Closes a resync replay range; live delivery resumes after this. */
      type: "resync_end";
      /** The authoritative seq after replay; live delivery resumes here. */
      current_seq: number;
    }
  | {
      /** Time calibration reply: echoes the client send time, adds the server time. */
      type: "time_pong";
      /** Echo of the ping's client send time. */
      client_t0: number;
      /** Server wall-clock at reply, Unix epoch milliseconds. */
      server_t: number;
    }
  | {
      /** Heartbeat. */
      type: "ping";
    }
  | {
      /** A non-fatal or fatal error, by code. */
      type: "error";
      /** Machine-actionable category. */
      code: z.infer<typeof WsErrorCodeSchema>;
      /** Player-presentable text (never internal details). */
      message: string;
    }
  | {
      /** Results for the `search` with this `request_id`. Documents are already filtered
       * for the recipient. */
      type: "search_result";
      /** The originating search's correlation token. */
      request_id: string;
      /** Per-recipient-filtered hits, rank order. */
      hits: WireSearchHit[];
    }
  | {
      /** The `search` with this `request_id` failed. */
      type: "search_error";
      /** The failed search's correlation token. */
      request_id: string;
      /** Player-presentable failure text. */
      message: string;
    }
  | {
      /** A live subscription's refreshed top-N (full replace). Documents are already
       * filtered for the recipient. */
      type: "search_update";
      /** The live subscription's correlation token. */
      request_id: string;
      /** The refreshed, per-recipient-filtered top-N (full replace). */
      hits: WireSearchHit[];
    }
  | {
      /** A derived-state push: coalesced, per recipient, ordered after the document events
       * it reflects via `computed_at_seq`. `payload` is opaque to the transport. */
      type: "scene_derived";
      /** The subscription's correlation token. */
      request_id: string;
      /** The channel this push belongs to. */
      channel: string;
      /** The document seq this state was computed at (orders vs events). */
      computed_at_seq: number;
      /** Channel-defined derived state; opaque to the transport. `z.unknown()` infers an
       * optional property (same reasoning as `WireDocument.engine`/`.system`). */
      payload?: unknown;
    }
  | {
      /** A derived subscription failed (e.g. unknown channel). */
      type: "scene_error";
      /** The failed subscription's correlation token. */
      request_id: string;
      /** Player-presentable failure text. */
      message: string;
    }
  | {
      /** Out-of-band asset mutation notice. Carries no seq and is never buffered or
       * resynced; holders re-resolve against the record's `version`. */
      type: "asset_changed";
      /** The mutated asset's id. */
      uuid: string;
      /** What happened to it. */
      op: "created" | "replaced" | "moved" | "measured" | "deleted";
      /** The asset's authoritative version at the time of the mutation: the bumped
       * version for `"replaced"`, the version the row held immediately before
       * removal for `"deleted"`, `1` for `"created"`, and the unchanged current
       * version for `"moved"` and `"measured"` — a real ordering token in every case. */
      version: number;
    }
  | {
      /** A relayed location ping: the sender's transient marker at scene coords. Out-of-band
       * (no seq, never buffered/resynced), mirroring `asset_changed`. */
      type: "scene_ping";
      /** Scene the ping landed on. */
      scene: string;
      /** Scene-coordinate x. */
      x: number;
      /** Scene-coordinate y. */
      y: number;
      /** Who pinged (senders receive their own echo). */
      user: string;
    }
  | {
      /** A relayed emote: the sender's transient glyph over a token. Out-of-band
       * (no seq, never buffered/resynced), mirroring `scene_ping`. */
      type: "emote";
      /** Scene the token stands on. */
      scene: string;
      /** Token the emote plays over. */
      token: string;
      /** Who emoted (senders receive their own echo). */
      user: string;
      /** The emote glyph(s). */
      emote: string;
    }
  | {
      /** A relayed shared ruler: one user's live measured route preview. Out-of-band (no seq,
       * never buffered/resynced), mirroring `scene_ping`. The server relays `points`
       * unclipped to every connection in the room, the sender's own included. */
      type: "ruler";
      /** The measuring user (server-stamped, not client-asserted). */
      from: string;
      /** Scene the ruler is measured on. */
      scene: string;
      /** The route preview's vertices in scene coordinates, start through goal. */
      points: [number, number][];
      /** `false` ends `from`'s ruler for this recipient (`points` is then empty). */
      active: boolean;
      /** The sending connection's token, relayed unchanged from `ruler_update`. */
      origin: string;
    }
  | {
      /** A GM's `reset_explored_fog` intent took effect: explored-fog memory for `scene`
       * (scoped to `user`/`level` exactly as the request was) was deleted server-side.
       * Out-of-band (no seq, never buffered/resynced), mirroring `scene_ping` — carries only
       * IDs already known to every room member, no geometry, no explored-cell contents.
       * Delivered to every connection in the room, including the resetting GM's own. */
      type: "explored_fog_reset";
      /** The scene whose explored memory was reset. */
      scene: string;
      /** The user the reset was scoped to, or `null` for every user. */
      user: string | null;
      /** The level the reset was scoped to, or `null` for every level. */
      level: string | null;
    }
  | {
      /** A GM changed the world's enabled-module set. Every connection re-runs its own module
       * reconcile on receipt. Out-of-band (no seq, never buffered/resynced), mirroring
       * `scene_ping`; carries no payload. */
      type: "modules_changed";
    }
  | {
      /** A member's live-connection count in this world crossed 0->1 or 1->0. Out-of-band (no
       * seq, never buffered/resynced), delivered to every connection in the room. Transitions
       * only: the snapshot a late joiner needs rides on `welcome.online_users`. */
      type: "presence";
      /** The member whose presence changed. */
      user: string;
      /** `true` when the member's first connection opened, `false` when the last one closed. */
      online: boolean;
    }
  | {
      /** A program of a member came to work in this world, or the last one of theirs left.
       * Out-of-band (no seq, never buffered/resynced), delivered to every connection in the room.
       * It says nothing about whether the member is online. */
      type: "agent_presence";
      /** The member whose key the program uses. */
      user: string;
      /** `true` when their first program came, `false` when the last one left. */
      connected: boolean;
    }
  | {
      /** A member's roster row: sent when they change their account profile and when they are
       * seated in a world. Out-of-band (no seq, never buffered/resynced), delivered to every
       * connection in each world the member is seated in. Carries the roster's own projection;
       * avatar bytes are fetched from the avatar route, never from this frame. */
      type: "member_profile";
      /** The member the row describes. */
      user: string;
      /** The member's username, the name the roster and chat show. */
      username: string;
      /** Colour accent as `#rrggbb`, or `null` when unset. */
      colour: string | null;
      /** Pronouns text, or `null` when unset. */
      pronouns: string | null;
      /** Whether the member has an avatar. */
      has_avatar: boolean;
    }
  | {
      /** A region-triggered floating overlay over a token: the server-authored twin of
       * `emote`, bounded at INGRESS by the server's `chat::MAX_MESSAGE_CHARS` (never
       * `emote`'s 16-byte player bound, and never a tighter server-side cap of its own).
       * The client independently display-truncates a long `text` to a much shorter limit
       * (`@shadowcat/render`'s `MAX_OVERLAY_DISPLAY_CHARS`) — the server accepts more than
       * the overlay ever shows. Out-of-band (no seq, never buffered/resynced). */
      type: "scrolling_text";
      /** Scene the token stands on. */
      scene: string;
      /** Token the overlay plays over. */
      token: string;
      /** The overlay text. */
      text: string;
      /** True when the firing region is not visible to every world member — the server
       * delivers this frame only to GM connections. */
      gm_only: boolean;
    }
  | {
      /** The route for the `pathfind` with this `request_id`: ordered cell-center scene
       * points (incl. start + goal) and the total cost in cells (client multiplies
       * `grid.distance.perCell`). `arrested` is true when an arrest region truncated the
       * route before the requested goal, `truncated` when the mover's movement budget did
       * — the player-facing route never silently ends short without telling the client
       * why. */
      type: "path_result";
      /** The originating pathfind's correlation token. */
      request_id: string;
      /** Ordered cell-center scene points, start through goal inclusive. */
      path: [number, number][];
      /** Total route cost in cells (multiply by `grid.distance.perCell`). */
      cost: number;
      /** True when an arrest region truncated the route short of the goal. */
      arrested: boolean;
      /** True when the mover's movement budget truncated the route short of the goal. */
      truncated: boolean;
      /** The named token's remaining movement budget in cells, present iff the requester can
       * read the combat's combatant for that token — regardless of enforcement mode, so a GM
       * or a `warn`/`none` mover still sees the number. `null` when the token names no
       * combatant, the caller cannot read it, or no combat is running. */
      budget_cells: number | null;
    }
  | {
      /** The `pathfind` with this `request_id` failed (unreachable / invalid request /
       * search exceeded). */
      type: "path_error";
      /** The failed pathfind's correlation token. */
      request_id: string;
      /** Player-presentable failure text. */
      message: string;
      /** The typed failure a client chooses its notice from. */
      reason: z.infer<typeof PathErrorReasonSchema>;
    }
  | {
      /** Tokens of a `move_request` were refused (token already moving, caller not owner,
       * malformed path, etc.). Addressed to the originating connection only; never broadcast. */
      type: "move_error";
      /** The refused move's correlation token. */
      request_id: string;
      /** Player-presentable failure text. */
      message: string;
      /** The refused tokens. The others of the request move. */
      tokens: string[];
      /** `"paused"` when the session pause refused the move; absent or `null` for every
       * other refusal. DECLARED optional for the same reason as `reject.detail`. */
      reason?: z.infer<typeof RejectReasonSchema> | null;
    }
  | {
      /** A `send_message`/`edit_message`/`delete_message` was rejected. One shared variant
       * covers all three chat ops: they share a single error enum (`chat::SendMessageError`)
       * and its player-presentable `Display`; the failed op is implicit in which request
       * `request_id` belongs to. Addressed to the originating connection only; never
       * broadcast. */
      type: "chat_error";
      /** The refused chat op's correlation token. */
      request_id: string;
      /** `SendMessageError`'s player-presentable `Display` text — authorization/existence/
       * internal classes are already collapsed to a generic string there (no leak). */
      message: string;
    }
  | {
      /** A combat intent (`combat_start`/`combat_pause`/`combat_end`/`combat_advance`/
       * `combat_rewind`/`combat_advance_round`/`combat_rewind_round`/`combat_roll`/`combat_resource`/
       * `combat_sort`/`combat_set_turn`/`combat_set_order`) was rejected. One
       * wording for every refusal — never distinguishes hidden from absent from not-yours.
       * Addressed to the originating connection only; never broadcast. Success is confirmed
       * by a correlated `combat_result`. */
      type: "combat_error";
      /** The refused combat intent's correlation token. */
      request_id: string;
      /** Player-presentable failure text. */
      message: string;
      /** `"paused"` when the session pause refused the intent; absent or `null` for every
       * other refusal. DECLARED optional for the same reason as `reject.detail`. */
      reason?: z.infer<typeof RejectReasonSchema> | null;
    }
  | {
      /** A combat intent was accepted and committed as the sequenced `event` at `seq`.
       * Addressed to the originating connection only; never broadcast. The broadcast
       * `event` remains the state notification — this frame only correlates it, and may
       * arrive before OR after that `event`. */
      type: "combat_result";
      /** The confirmed combat intent's correlation token. */
      request_id: string;
      /** The committed command's sequence number — matches the broadcast `event`'s `seq`. */
      seq: number;
    }
  | {
      /** A `toggle_door` request was rejected. Addressed to the originating connection only;
       * never broadcast. For a non-GM caller `message` is ONE uniform wording ("door
       * rejected") across every refusal reason — a distinguishable wording would disclose
       * whether the wall exists, is near, is visible, or is locked to a caller with no right
       * to learn any of it; a GM caller may receive a variant-specific diagnostic instead.
       * Success is confirmed by the broadcast `event` echo of the wall's update. */
      type: "door_toggle_error";
      /** The refused toggle's correlation token. */
      request_id: string;
      /** Player-presentable failure text (role-conditioned). */
      message: string;
    }
  | {
      /** A `place_effect` request was rejected. Addressed to the originating connection only;
       * never broadcast. For a non-GM caller `message` is ONE uniform wording ("placement
       * rejected") across every refusal reason, so a refusal never discloses whether a module,
       * declaration, scene or token exists; a GM caller may receive a variant-specific
       * diagnostic. Success is confirmed by the broadcast `event` of the region create. */
      type: "place_effect_error";
      /** The refused request's correlation token. */
      request_id: string;
      /** Player-presentable failure text (role-conditioned). */
      message: string;
    }
  | {
      /** A portal region offered `token` a choice of destinations. Out-of-band (no seq, never
       * buffered or resynced) and addressed: only a GM connection and, when `gm_only` is false,
       * the connection of `owner` receive it. Carries no coordinates and no destination
       * scene unless the GM marked the option `reveal_scene`. */
      type: "portal_offer";
      /** Identifies the offer in `choose_portal`. */
      offer_id: string;
      /** The scene the token stands on. */
      scene: string;
      /** The token that may take a portal. */
      token: string;
      /** The GM-authored heading, if any. */
      prompt: string | null;
      /** The destinations in display order. */
      options: PortalOfferOption[];
      /** True when only GM connections receive the frame. */
      gm_only: boolean;
      /** The token's effective owner, the one non-GM recipient of a public offer. */
      owner: string | null;
    }
  | {
      /** A `choose_portal` or `open_portal` request was refused. Addressed to the originating
       * connection only; never broadcast. For a non-GM caller `message` is ONE uniform wording
       * across every refusal reason; a GM caller may receive a specific diagnostic. */
      type: "portal_choice_error";
      /** The refused request's correlation token. */
      request_id: string;
      /** Player-presentable failure text (role-conditioned). */
      message: string;
      /** `paused` when the session pause refused an accept; omitted or null otherwise. DECLARED
       * optional for the same reason as `reject.detail`. */
      reason?: z.infer<typeof RejectReasonSchema> | null;
    }
  | {
      /** The outcome of a `merge_pull`/`merge_push`/`merge_revert` with this `request_id`.
       * Addressed to the originating connection only; never broadcast — a merge that
       * committed additionally arrives as the ordinary broadcast `event` echo. */
      type: "merge_result";
      /** The originating intent's correlation token. */
      request_id: string;
      /** What the merge did (or, for a conflicted first call, would need resolved). */
      outcome: WireMergeOutcome;
    }
  | {
      /** The answer to an `undo_change`. Addressed to the originating connection only; what was
       * written arrives as the ordinary broadcast `event`. */
      type: "undo_result";
      /** The originating request's correlation token. */
      request_id: string;
      /** The change that puts this request's work back in its turn; `null` when there was
       * nothing to write. */
      now: ChangeRef | null;
      /** What did not go back as it was. */
      warnings: UndoWarning[];
    }
  | {
      /** An `undo_change` was refused and nothing was written. */
      type: "undo_error";
      /** The refused request's correlation token. */
      request_id: string;
      /** Why it was refused. Only `invalid` says that the change can never be put back. */
      reason: z.infer<typeof RejectReasonSchema>;
      /** Player-presentable text; `null` when the session pause refused the request. */
      detail: string | null;
    }
  | {
      /** A `merge_pull`/`merge_push`/`merge_revert` with this `request_id` was rejected.
       * Addressed to the originating connection only; never broadcast. */
      type: "merge_error";
      /** The refused intent's correlation token. */
      request_id: string;
      /** Why it was refused. */
      reason: WireMergeErrorKind;
    }
  | {
      /** Broadcast to the scene, then clipped per recipient at egress: the mover receives
       * the full trajectory and `mover_vision`; observers receive only the position samples
       * their own vision admits, with `mover_vision` nulled; a fully-occluded recipient
       * receives nothing. */
      type: "move_stream";
      /** Correlates with the originating `move_request`. */
      request_id: string;
      /** The token being moved. */
      token_id: string;
      /** The user who owns the move (mover's user id). */
      mover: string;
      /** The scene in which the move occurs. */
      scene: string;
      /** Authoritative server wall-clock time (ms) at which the animation starts.
       * INVARIANT: must be set before send so all clients sync to the same origin. */
      start_server_ms: number;
      /** Total wall-clock animation budget in milliseconds. */
      duration_ms: number;
      /** Final resting position (scene coords) after the move completes. */
      stop: [number, number];
      /** Ordered position samples along the route (t=0 is start, t=duration_ms is stop).
       * INVARIANT: non-empty; first sample t_ms == 0.0 is the starting cell-center. */
      samples: WireMoveStreamSample[];
      /** Per-sample vision polygons for the mover only. `null` for observers, who receive
       * server-clipped position samples and render against their existing authoritative fog;
       * the client computes no vision. Sending mover vision to observers would leak geometry. */
      mover_vision: WireMoveStreamVisionSample[] | null;
      /** Per-sample carried-light timeline: the mover's enabled emission raycast at each
       * sample position, computed only in an environment-lit scene. Full for the mover and a
       * plain GM; every other recipient keeps only the samples whose dim-reach disc intersects
       * their own vision at that instant, and receives `null` when no sample does. */
      mover_light: WireMoveStreamLightSample[] | null;
      /** Total terrain-weighted movement cost accumulated over the executed move.
       * Informational — no per-turn budget cap consumes it in v1. Present for the mover and
       * a GM (trusted, full information); `null` for a clipped observer, mirroring
       * `mover_vision`'s null-for-observers treatment — the authoritative cost may reflect
       * secret-region (`gm_only`) terrain the observer's clipped `samples` don't show, and
       * disclosing it would let an observer detect hidden terrain by comparing the visible
       * portion of the move against the reported total. */
      cost: number | null;
      /** `true` when the move stopped before the requested goal — wall, mask,
       * region-impassable, or region-arrest. The authoritative answer: a client cannot
       * derive it from `stop` alone, because a region-arrest on the FINAL step ends the move
       * AT the goal coordinate and so is indistinguishable from an untruncated move by
       * geometry. Present for the mover and a GM (trusted, full information); `null` for a
       * clipped observer, on the same grounds as `cost` — the observer's `samples` and
       * `stop` are already clipped to what they witnessed, so a truthful `truncated` would
       * disclose whether anything blocked the token BEYOND their vision, revealing the
       * presence of a wall or a `gm_only` region they cannot see. */
      truncated: boolean | null;
    }
  | {
      /** Eviction notice: the recipient's world is being deleted, their account is being
       * deleted or signed out everywhere, or their membership or role in this world changed.
       * `user: null` addresses every connection in the room (world deletion); a set id
       * addresses only that user's connections (account eviction goes to every room, a
       * membership or role change to that world's room only; non-targets skip it silently).
       * The egress loop delivers this frame, sends a protocol Close, and terminates the
       * connection; the client does not reconnect that connection on its own. A client that
       * receives `role_changed` opens a new session, which the server seats with the new role;
       * for `removed` and for no reason it leaves the world. */
      type: "evicted";
      /** `null` = every connection in the room; set = that user only. */
      user: string | null;
      /** Set only for a membership or role change in this world; absent for every other cause. */
      reason?: WireEvictionReason;
    }
  | {
      /** An `audio_transport` op was refused. Addressed to the originating connection only;
       * never broadcast. Carries no `request_id` (see the `ClientMsg` variant's own doc). */
      type: "audio_error";
      /** Player-presentable failure text. */
      reason: string;
    }
  | {
      /** A relayed VFX one-shot: the sender's transient effect at scene coords. Out-of-band
       * (no seq, never buffered/resynced), mirroring `scene_ping`/`emote`. */
      type: "vfx";
      /** Scene the effect plays on. */
      scene: string;
      /** Who fired it (senders receive their own echo). */
      user: string;
      /** The spritesheet or animated-source asset id. */
      asset: string;
      /** Scene-coordinate x. */
      x: number;
      /** Scene-coordinate y. */
      y: number;
      /** Uniform scale multiplier; `null` = the asset's native scale (1). */
      scale: number | null;
      /** Rotation in degrees; `null` = unrotated. */
      rotation: number | null;
      /** Playback duration cap in ms; `null` = one loop of the asset. */
      duration_ms: number | null;
      /** Paired sound asset id; `null` = none. */
      sound: string | null;
      /** Elevation the effect plays at; `null` = ground. */
      elevation: number | null;
      /** Fresh per-broadcast id — the render layer's one-shot node key. */
      id: string;
    }
  | {
      /** A relayed "the GM is presenting this note" focus signal. Out-of-band (no seq, never
       * buffered/resynced), mirroring `vfx`; carries no note content. */
      type: "present_note";
      /** The `note` document being presented. */
      note_id: string;
      /** The GM who presented it (server-stamped). */
      presented_by: string;
    }
  | {
      /** The answer to `tab_register`, to this connection only. */
      type: "tab_registered";
      /** This connection's tab. */
      tab_id: string;
    }
  | {
      /** A tool of this tab is called for a program or a browser of its user; answer with
       * `tab_result`. */
      type: "tab_call";
      /** Correlation token for the answer. */
      call_id: string;
      /** The tool's name. */
      tool: string;
      /** The tool's input. Optional only because `z.unknown()` infers it so. */
      input?: unknown;
    }
  | {
      /** The answer to `call_command`, to the sender only. */
      type: "call_command_result";
      /** The originating request's correlation token. */
      request_id: string;
      /** How the command ended. */
      result: TabToolResult;
    };

// Unannotated impl const — see the module-level note above the `z` import. This is the
// finding's worked example: deleting an arm (e.g. the "reject" object below) or narrowing a
// field (e.g. `user_role: z.literal("gm")` in the "welcome" arm) makes
// `serverMsgSchemaImpl`'s inferred type a strict subset of `ServerMsg`, which the drift-guard
// test's `expectTypeOf<z.infer<typeof serverMsgSchemaImpl>>().toEqualTypeOf<ServerMsg>()`
// rejects — `toEqualTypeOf` requires exact bidirectional equality, not mere assignability.
export const serverMsgSchemaImpl = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    world: z.string(),
    current_seq: int,
    server_time: int,
    server_version: z.string(),
    keeps_deleted_files: z.boolean(),
    world_default_grants: CapabilityGrantsSchema,
    user_role: WorldRoleSchema,
    capability_requirements: z.array(CapabilityRequirementSchema),
    contract_declarations: z.array(ContractDeclarationSchema),
    schema_declarations: z.array(SchemaDeclarationSchema),
    role_capabilities: RoleCapabilitiesSchema.default({ all: [], by_type: {} }),
    online_users: z.array(z.string()),
    agent_users: z.array(z.string()),
  }),
  z.object({
    type: z.literal("event"),
    command: CommandSchema,
    intent_id: z.string().nullable(),
  }),
  z.object({
    type: z.literal("reject"),
    intent_id: z.string(),
    reason: RejectReasonSchema,
    detail: z.string().nullish(),
  }),
  z.object({
    type: z.literal("resync_begin"),
    from_seq: int,
  }),
  z.object({ type: z.literal("resync_end"), current_seq: int }),
  z.object({
    type: z.literal("time_pong"),
    client_t0: int,
    server_t: int,
  }),
  z.object({ type: z.literal("ping") }),
  z.object({
    type: z.literal("error"),
    code: WsErrorCodeSchema,
    message: z.string(),
  }),
  z.object({
    type: z.literal("search_result"),
    request_id: z.string(),
    hits: z.array(SearchHitSchema),
  }),
  z.object({
    type: z.literal("search_error"),
    request_id: z.string(),
    message: z.string(),
  }),
  z.object({
    type: z.literal("search_update"),
    request_id: z.string(),
    hits: z.array(SearchHitSchema),
  }),
  z.object({
    type: z.literal("scene_derived"),
    request_id: z.string(),
    channel: z.string(),
    computed_at_seq: int,
    payload: z.unknown(),
  }),
  z.object({
    type: z.literal("scene_error"),
    request_id: z.string(),
    message: z.string(),
  }),
  z.object({
    type: z.literal("asset_changed"),
    uuid: z.string(),
    op: z.enum(["created", "replaced", "moved", "measured", "deleted"]),
    version: int,
  }),
  z.object({
    type: z.literal("scene_ping"),
    scene: z.string(),
    x: z.number(),
    y: z.number(),
    user: z.string(),
  }),
  z.object({
    type: z.literal("emote"),
    scene: z.string(),
    token: z.string(),
    user: z.string(),
    emote: z.string(),
  }),
  z.object({
    type: z.literal("ruler"),
    from: z.string(),
    scene: z.string(),
    points: z.array(z.tuple([z.number(), z.number()])),
    active: z.boolean(),
    origin: z.string(),
  }),
  z.object({
    type: z.literal("explored_fog_reset"),
    scene: z.string(),
    user: z.string().nullable(),
    level: z.string().nullable(),
  }),
  z.object({ type: z.literal("modules_changed") }),
  z.object({ type: z.literal("presence"), user: z.string(), online: z.boolean() }),
  z.object({ type: z.literal("agent_presence"), user: z.string(), connected: z.boolean() }),
  z.object({
    type: z.literal("member_profile"),
    user: z.string(),
    username: z.string(),
    colour: z.string().nullable(),
    pronouns: z.string().nullable(),
    has_avatar: z.boolean(),
  }),
  z.object({
    type: z.literal("scrolling_text"),
    scene: z.string(),
    token: z.string(),
    text: z.string(),
    gm_only: z.boolean(),
  }),
  z.object({
    type: z.literal("path_result"),
    request_id: z.string(),
    path: z.array(z.tuple([z.number(), z.number()])),
    cost: z.number(),
    arrested: z.boolean(),
    truncated: z.boolean(),
    budget_cells: z.number().nullable(),
  }),
  z.object({
    type: z.literal("path_error"),
    request_id: z.string(),
    message: z.string(),
    reason: PathErrorReasonSchema,
  }),
  z.object({
    type: z.literal("move_error"),
    request_id: z.string(),
    message: z.string(),
    tokens: z.array(z.string()),
    reason: RejectReasonSchema.nullish(),
  }),
  z.object({
    type: z.literal("chat_error"),
    request_id: z.string(),
    message: z.string(),
  }),
  z.object({
    type: z.literal("combat_error"),
    request_id: z.string(),
    message: z.string(),
    reason: RejectReasonSchema.nullish(),
  }),
  z.object({
    type: z.literal("combat_result"),
    request_id: z.string(),
    seq: int,
  }),
  z.object({
    type: z.literal("door_toggle_error"),
    request_id: z.string(),
    message: z.string(),
  }),
  z.object({
    type: z.literal("place_effect_error"),
    request_id: z.string(),
    message: z.string(),
  }),
  z.object({
    type: z.literal("portal_offer"),
    offer_id: z.string(),
    scene: z.string(),
    token: z.string(),
    prompt: z.string().nullable(),
    options: z.array(
      z.object({
        index: int,
        label: z.string(),
        destination_name: z.string().nullable(),
        available: z.boolean(),
      }),
    ),
    gm_only: z.boolean(),
    owner: z.string().nullable(),
  }),
  z.object({
    type: z.literal("portal_choice_error"),
    request_id: z.string(),
    message: z.string(),
    reason: RejectReasonSchema.nullish(),
  }),
  z.object({
    type: z.literal("move_stream"),
    request_id: z.string(),
    token_id: z.string(),
    mover: z.string(),
    scene: z.string(),
    start_server_ms: z.number(),
    duration_ms: z.number(),
    stop: z.tuple([z.number(), z.number()]),
    // Empty for a GLOW-ONLY frame: a recipient reached by the mover's carried light but never
    // by the token itself gets the admitted `mover_light` timeline and no position sample.
    samples: z.array(
      z.object({
        t_ms: z.number(),
        pos: z.tuple([z.number(), z.number()]),
      }),
    ),
    mover_vision: z
      .array(
        z.object({
          t_ms: z.number(),
          polygons: z.array(z.array(z.tuple([z.number(), z.number()]))),
        }),
      )
      .nullable(),
    // Declared for the same reason as `truncated` below: an omitted key is stripped at parse.
    mover_light: z
      .array(
        z.object({
          t_ms: z.number(),
          pos: z.tuple([z.number(), z.number()]),
          bright: z.number(),
          dim: z.number(),
          color: z.number(),
          intensity: z.number(),
          falloff: z.enum(["linear", "quadratic", "none"]),
          angle: z.number().optional(),
          rotation: z.number().optional(),
          polygons: z.array(z.array(z.tuple([z.number(), z.number()]))),
        }),
      )
      .nullable(),
    cost: z.number().nullable(),
    // `truncated` is declared here (rather than left to fall through) because `z.object`
    // strips keys it does not name — an omitted field is silently discarded at parse, so a
    // server field absent from this schema never reaches any consumer.
    truncated: z.boolean().nullable(),
  }),
  z.object({
    type: z.literal("merge_result"),
    request_id: z.string(),
    outcome: mergeOutcomeSchemaImpl,
  }),
  z.object({
    type: z.literal("undo_result"),
    request_id: z.string(),
    now: z.object({ seq: int, change: z.string() }).nullable(),
    warnings: z.array(UndoWarningSchema),
  }),
  z.object({
    type: z.literal("undo_error"),
    request_id: z.string(),
    reason: RejectReasonSchema,
    detail: z.string().nullable(),
  }),
  z.object({
    type: z.literal("merge_error"),
    request_id: z.string(),
    reason: mergeErrorKindSchemaImpl,
  }),
  z.object({
    type: z.literal("evicted"),
    user: z.string().nullable(),
    reason: EvictionReasonSchema.optional(),
  }),
  z.object({ type: z.literal("audio_error"), reason: z.string() }),
  z.object({
    type: z.literal("vfx"),
    scene: z.string(),
    user: z.string(),
    asset: z.string(),
    x: z.number(),
    y: z.number(),
    scale: z.number().nullable(),
    rotation: z.number().nullable(),
    duration_ms: z.number().nullable(),
    sound: z.string().nullable(),
    elevation: z.number().nullable(),
    id: z.string(),
  }),
  z.object({ type: z.literal("present_note"), note_id: z.string(), presented_by: z.string() }),
  z.object({ type: z.literal("tab_registered"), tab_id: z.string() }),
  z.object({
    type: z.literal("tab_call"),
    call_id: z.string(),
    tool: z.string(),
    input: z.unknown(),
  }),
  z.object({
    type: z.literal("call_command_result"),
    request_id: z.string(),
    result: tabToolResultSchemaImpl,
  }),
]);
/** Validator for every frame the server sends, discriminated by `type`. */
export const ServerMsgSchema: z.ZodType<ServerMsg, z.ZodTypeDef, unknown> = serverMsgSchemaImpl;

/** The inferred TS shape of `ScopeSchema` above. */
export type WireScope = z.infer<typeof ScopeSchema>;

/** Client-facing mirror of the dice engine's `RecalcOp`, carried on the
 * `recalc_roll` frame. Mirrors `ws::protocol::WireRecalcOp` exactly (a
 * discriminated union on `kind`). */
export type WireRecalcOp =
  | {
      /** Draw a fresh natural for each targeted die. */
      kind: "reroll_dice";
      /** Targeted die ids. */
      ids: number[];
    }
  | {
      /** Force a specific natural onto one die. */
      kind: "replace_die";
      /** The targeted die. */
      id: number;
      /** The natural face to force. */
      natural: number;
    }
  | {
      /** Drop targeted dice from their group's base naturals entirely. */
      kind: "remove_dice";
      /** Targeted die ids. */
      ids: number[];
    };

/** One initiative roll within a `combat_roll` request. Mirrors `ws::protocol::CombatRollEntry`. */
export type WireCombatRollEntry = {
  /** The combatant to roll initiative for. */
  combatant_id: string;
  /** Dice notation for the roll (e.g. `1d20+3`). */
  notation: string;
};

/** How a `combat_resource` request adjusts a tracked resource. The server clamps the
 * resulting value to `[0, max]` in both cases. Mirrors `ws::protocol::ResourceOp`. */
export type WireResourceOp =
  | {
      /** Add `amount` to the current value (negative to subtract). */
      kind: "delta";
      /** The signed adjustment. */
      amount: number;
    }
  | {
      /** Overwrite the current value outright. */
      kind: "set";
      /** The value to set. */
      value: number;
    };

/** Client mirror of `ClientMsg::AudioListenAs`: set (or clear) this connection's
 * spatial-audio listening token. Fire-and-forget — no correlated reply. */
export interface WireAudioListenAs {
  /** The frame's `type` discriminant. */
  type: "audio_listen_as";
  /** The token to listen as, or `null` to clear the override. */
  token: string | null;
}

/** One audio-transport operation (`ClientMsg::AudioTransport.op`). Mirrors
 * `ws::protocol::AudioOp` exactly (a discriminated union on `type`). */
export type WireAudioOp =
  | {
      /** Start a new playing entry, from a playlist track or a direct asset. */
      type: "play";
      /** Source playlist, or `null` for a direct asset play. */
      playlist: string | null;
      /** Direct asset id; required when `playlist` is `null`, ignored otherwise unless the
       * playlist resolution should be overridden (rare — normally left `null`). */
      asset: string | null;
      /** Track index within `playlist`; `null` lets the server resolve it (the playlist
       * mode's natural start). */
      track_index: number | null;
      /** Overrides the resolved channel; `null` uses the playlist's own channel (or `sfx`
       * for a direct asset play). */
      channel: "music" | "ambience" | "sfx" | null;
      /** Overrides the resolved gain; `null` uses the track's own gain (or `1.0` direct). */
      gain: number | null;
      /** Overrides the resolved loop flag; `null` uses the track's own (or `false` direct). */
      loop: boolean | null;
    }
  | {
      /** Pause a playing entry in place. */
      type: "pause";
      /** The entry to pause. */
      id: string;
    }
  | {
      /** Resume a paused entry from where it paused. */
      type: "resume";
      /** The entry to resume. */
      id: string;
    }
  | {
      /** Stop and remove a playing entry. */
      type: "stop";
      /** The entry to stop. */
      id: string;
    }
  | {
      /** Stop and remove every playing entry. */
      type: "stop_all";
    }
  | {
      /** Seek a playing entry to an absolute position. */
      type: "seek";
      /** The entry to seek. */
      id: string;
      /** Target position, milliseconds from the track's own start. */
      position_ms: number;
    }
  | {
      /** Advance to the next track per the source playlist's mode. GM-only: an EXPLICIT
       * skip, applied unconditionally (no elapsed-duration gate). */
      type: "next";
      /** The entry to advance. */
      id: string;
    }
  | {
      /** Step back to the previous track per the source playlist's mode. */
      type: "prev";
      /** The entry to step back. */
      id: string;
    };

// Unannotated impl const — see the module-level note above the `z` import.
export const audioOpSchemaImpl = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("play"),
    playlist: z.string().nullable(),
    asset: z.string().nullable(),
    track_index: int.nullable(),
    channel: z.enum(["music", "ambience", "sfx"]).nullable(),
    gain: z.number().nullable(),
    loop: z.boolean().nullable(),
  }),
  z.object({ type: z.literal("pause"), id: z.string() }),
  z.object({ type: z.literal("resume"), id: z.string() }),
  z.object({ type: z.literal("stop"), id: z.string() }),
  z.object({ type: z.literal("stop_all") }),
  z.object({ type: z.literal("seek"), id: z.string(), position_ms: int }),
  z.object({ type: z.literal("next"), id: z.string() }),
  z.object({ type: z.literal("prev"), id: z.string() }),
]);
/** Validator for a `WireAudioOp`, for a caller wanting to validate a constructed op before it
 * is `JSON.stringify`'d onto the wire (mirrors `PathfindSchema`'s purpose). */
export const AudioOpSchema: z.ZodType<WireAudioOp> = audioOpSchemaImpl;

/** Client -> server frames. Plain objects (numbers, JSON.stringify-friendly). Mirrors
 * `ws::protocol::ClientMsg` variant-by-variant; each
 * variant's per-field doc below cites that Rust doc as the source of truth. */
export type ClientMsg =
  | {
      /** First frame after upgrade: names the world and the client's last known seq. */
      type: "hello";
      /** The world to join. */
      world: string;
      /** Highest seq the client has applied; `null` = cold start (full sync). */
      last_seq: number | null;
    }
  | {
      /** A proposed write: a client-chosen `intent_id` plus the ops, applied all-or-nothing
       * through the one write path. Success broadcasts an `event`; failure returns `reject`. */
      type: "intent";
      /** Client-chosen correlation token echoed on `event`/`reject`. */
      intent_id: string;
      /** The proposed operations, applied all-or-nothing. */
      ops: WireOperation[];
    }
  | {
      /** Explicit gap recovery from the client's sequence guard. */
      type: "resync_request";
      /** The first seq to replay, INCLUSIVE — the next seq the client has not yet applied. */
      from_seq: number;
    }
  | {
      /** Time calibration ping carrying the client's send timestamp. */
      type: "time_ping";
      /** Client send timestamp, echoed back in `time_pong`. */
      client_t0: number;
    }
  | {
      /** Heartbeat reply. */
      type: "pong";
    }
  | {
      /** A full-text search request, correlated by `request_id`. Opens a live search: the initial
       * `search_result` is followed by `search_update`s on change until `unsubscribe`. */
      type: "search";
      /** Correlation token for the result/update/error frames. */
      request_id: string;
      /** Raw query text (sanitized server-side into an FTS MATCH). */
      query: string;
      /** Maximum hits. */
      limit: number;
      /** Narrows the ranked candidates to the listed doc_types; empty = every type. */
      doc_types: string[];
    }
  | {
      /** Cancel a live search subscription (idempotent; unknown id ignored). */
      type: "unsubscribe";
      /** The live search to cancel. */
      request_id: string;
    }
  | {
      /** Subscribe to a derived scene channel (e.g. "vision"); unknown channels yield
       * `scene_error`. */
      type: "scene_subscribe";
      /** Correlation token for the derived pushes/errors. */
      request_id: string;
      /** Channel name (e.g. "vision"). */
      channel: string;
      /**
       * GM-only see-as-player override: a member's user id, so the channel is
       * derived from THAT user's view instead of the caller's. Omit for the
       * caller's own view. Authorized entirely server-side
       * (`ws::conn::egress_loop`'s `SceneSubscribe` handling): a non-GM caller gets
       * `scene_error` "not authorized to view as another user", and a target
       * who is not a member of the world gets `scene_error` "target user is
       * not a member of this world". The target's role is resolved from the
       * server's own membership record — a client-supplied role or scope is
       * never trusted, which is what makes this the player-to-player access
       * boundary.
       */
      as_user?: string;
    }
  | {
      /** Cancel a derived subscription by request id. */
      type: "scene_unsubscribe";
      /** The derived subscription to cancel. */
      request_id: string;
    }
  | {
      /** A transient location ping at scene coords, relayed out-of-band with the sender
       * stamped server-side; never sequenced, logged, or a document. Coordinates are not
       * validated; the scene must exist in this world and grant the sender READ (silent
       * drop otherwise), and the frame is rate-limited per connection. */
      type: "scene_ping";
      /** Scene the ping lands on (must grant the sender READ). */
      scene: string;
      /** Scene-coordinate x. */
      x: number;
      /** Scene-coordinate y. */
      y: number;
    }
  | {
      /** A transient emote over a token, relayed out-of-band with the sender stamped
       * server-side; never sequenced, logged, or a document (mirrors `scene_ping`). The
       * token must be parented to `scene` and effectively owned by the sender — a GM is
       * exempt from the ownership half — and `emote` must be 1..=16 bytes (silent drop
       * otherwise); the frame is rate-limited per user on its own budget. */
      type: "emote";
      /** Scene the token stands on. */
      scene: string;
      /** Token the emote plays over (must be effectively owned by the sender). */
      token: string;
      /** The emote glyph(s); 1..=16 bytes. */
      emote: string;
    }
  | {
      /** A transient shared-ruler update: the sender's measured route preview on `scene`,
       * relayed out-of-band to the world room with the sender stamped (`ruler`); never
       * sequenced, logged, or a document (mirrors `scene_ping`). The scene must grant the
       * sender READ. `points` holds at most `RULER_LIMITS.maxPoints` vertices, every coordinate
       * finite and within `RULER_LIMITS.maxCoord`. A longer list, or a non-finite coordinate
       * (JSON carries `NaN` and `Infinity` as `null`, which the server rejects as malformed), is
       * answered with a generic `error` frame to the sender alone; a finite coordinate beyond
       * the bound, an over-long `origin`, an unreadable scene, or an exhausted per-user budget
       * is dropped silently. `active: false` (or an empty `points`) ends the sender's ruler for
       * observers. The server relays the frame to every connection in the room, this one
       * included; `origin` is what lets the sending client recognize its own frame. */
      type: "ruler_update";
      /** Scene the ruler is measured on (must grant the sender READ). */
      scene: string;
      /** The route preview's vertices in scene coordinates, start through goal. */
      points: [number, number][];
      /** `false` ends the sender's ruler. */
      active: boolean;
      /** Opaque token naming this connection (`WsClient.rulerOrigin`), relayed unchanged on the
       * `ruler` frame; the server bounds its length and drops a longer one silently. */
      origin: string;
    }
  | {
      /** GM-only: purge explored-fog memory for `scene`, optionally narrowed to one `user`
       * and/or one `level`. Refused with a generic `error` frame for a non-GM sender or a
       * scene outside this world. On success the server broadcasts `explored_fog_reset`
       * out-of-band to the room; there is no dedicated success reply. */
      type: "reset_explored_fog";
      /** The scene whose explored memory is reset. */
      scene: string;
      /** Limit the reset to one user's memory; omit to clear every user's. */
      user?: string;
      /** Limit the reset to one level; omit to clear every level. */
      level?: string;
    }
  | {
      /** A one-shot grid pathfinding request, correlated by `request_id`. When `token` is
       * given, the server derives the footprint from that token's document and IGNORES
       * `footprint_radius` — so a route preview and the authoritative move gate cannot
       * disagree about the mover's size; the client-supplied radius is honored only when
       * `token` is omitted, as an explicitly hypothetical preview. */
      type: "pathfind";
      /** Correlation token for `path_result`/`path_error`. */
      request_id: string;
      /** Scene to route on. */
      scene: string;
      /** Route origin, scene coords. */
      start: [number, number];
      /** Intermediate points; the LAST element is the goal, scene coords. */
      waypoints: [number, number][];
      /** Mover radius in grid units; ignored server-side when `token` is given. */
      footprint_radius: number;
      /** The token the route is for; when present, also the source of the authoritative
       * footprint (see the variant doc). */
      token?: string;
    }
  | {
      /** A server-authoritative move request for tokens the caller controls, all moved as one
       * change. `scene` is checked only for agreement — the server DERIVES the acting scene
       * from each token and refuses on mismatch, so this field selects nothing on its own.
       * Each moved token is broadcast to the scene as a `move_stream`; refused tokens are
       * answered with one `move_error` to the requester only. */
      type: "move_request";
      /** Correlation token for `move_error` (success echoes via the broadcast `move_stream`). */
      request_id: string;
      /** The scene the token is expected to be on; checked, not selected — see the variant
       * doc. */
      scene: string;
      /** The tokens to move, each once, with the way each goes. */
      moves: {
        /** The token to move (must be effectively owned by the requester). */
        token_id: string;
        /** Ordered cell-center scene points: start … goal (inclusive). */
        path: [number, number][];
      }[];
    }
  | {
      /** Author a chat message. The server sanitizes `content` and constructs the stored
       * message doc itself — this is the sole message-authoring path; a client `Create` of
       * a `message` doc is rejected. Success is confirmed only by the broadcast `event`
       * echo (no ack frame); a rejection replies `chat_error` correlated by `request_id`. */
      type: "send_message";
      /** Correlation token for a `chat_error` rejection. */
      request_id: string;
      /** Target channel id. */
      channel: string;
      /** Raw message text (sanitized server-side). */
      content: string;
      /** Optional in-character attribution; authz-checked server-side. */
      actor_owner: WireActorOwnerRef | null;
      /** Visibility policy (public / gm-only / whisper). */
      audience: WireAudience;
    }
  | {
      /** Edit an existing message the requester owns (or any, if GM); channel/audience are
       * frozen. Same asymmetric reply protocol as `send_message`. */
      type: "edit_message";
      /** Correlation token for a `chat_error` rejection. */
      request_id: string;
      /** The message to edit. */
      message_id: string;
      /** Replacement text (re-sanitized server-side). */
      content: string;
    }
  | {
      /** Soft-delete a message the requester owns (or any, if GM): the doc stays in the
       * sequenced log as a tombstone (content cleared, `deleted_at` set). Same asymmetric
       * reply protocol as `send_message`. */
      type: "delete_message";
      /** Correlation token for a `chat_error` rejection. */
      request_id: string;
      /** The message to tombstone. */
      message_id: string;
    }
  | {
      /** GM-only roll correction: locates the targeted `RollEmbed` by `roll_id`
       * (never by array index) and re-derives it via the dice engine's
       * `recalculate`, appending an auditable `recalc_history` entry. Same
       * asymmetric reply protocol as `send_message`. */
      type: "recalc_roll";
      /** Correlation token for a `chat_error` rejection. */
      request_id: string;
      /** The message carrying the targeted roll. */
      message_id: string;
      /** The targeted roll's stable id. */
      roll_id: string;
      /** The targeted mutation(s) to apply. */
      ops: WireRecalcOp[];
    }
  | {
      /** GM-only reveal or conceal: replaces a stored message's audience and readership
       * permissions. Same asymmetric reply protocol as `send_message`. */
      type: "revise_audience";
      /** Correlation token for a `chat_error` rejection. */
      request_id: string;
      /** The message whose audience changes. */
      message_id: string;
      /** The replacement readership (public / gm-only / whisper). */
      audience: WireAudience;
    }
  | {
      /** Draw one or more rows from a `table` document, posted as ONE `kind: "roll"` message
       * (a `table_draw` segment, recursive through any nested draws). Same asymmetric reply
       * protocol as `send_message`; a refusal is a correlated `chat_error`. */
      type: "draw_table";
      /** Correlation token for a `chat_error` rejection. */
      request_id: string;
      /** The table to draw from. */
      table_id: string;
      /** Target channel id. */
      channel: string;
      /** Number of top-level draws. */
      count: number;
      /** Optional in-character attribution; authz-checked server-side. */
      actor_owner: WireActorOwnerRef | null;
      /** Visibility policy (public / gm-only / whisper). */
      audience: WireAudience;
    }
  | {
      /** GM-only: ask the server to tell every connected client to open a shared note. Authors
       * no document; a refusal is a correlated `chat_error`, same asymmetric reply protocol as
       * `send_message`. */
      type: "present_note";
      /** Correlation token for a `chat_error` rejection. */
      request_id: string;
      /** The `note` document to present. */
      note_id: string;
    }
  | {
      /** Activate a combat: pauses any other active combat on its scene in the same command;
       * a combat with no current turn initializes (round 1, first turn), one with a turn
       * resumes. A rejection replies `combat_error`, correlated by `request_id`; success is
       * confirmed by the broadcast `event` echo. */
      type: "combat_start";
      /** Correlation token for `combat_error`. */
      request_id: string;
      /** The combat. */
      combat_id: string;
    }
  | {
      /** Deactivate a combat; nothing else runs. Same reply protocol as `combat_start`. */
      type: "combat_pause";
      /** Correlation token for `combat_error`. */
      request_id: string;
      /** The combat. */
      combat_id: string;
    }
  | {
      /** Run end-of-combat effect cleanup, then delete the combat (children cascade). Same
       * reply protocol as `combat_start`. */
      type: "combat_end";
      /** Correlation token for `combat_error`. */
      request_id: string;
      /** The combat. */
      combat_id: string;
    }
  | {
      /** End the current turn (GM, or its owner under an owner-may-end policy). Same reply
       * protocol as `combat_start`. */
      type: "combat_advance";
      /** Correlation token for `combat_error`. */
      request_id: string;
      /** The combat. */
      combat_id: string;
    }
  | {
      /** Step back one turn record (GM). Same reply protocol as `combat_start`. */
      type: "combat_rewind";
      /** Correlation token for `combat_error`. */
      request_id: string;
      /** The combat. */
      combat_id: string;
    }
  | {
      /** Skip to the first turn of the next round (GM only, never the current turn's owner).
       * Same reply protocol as `combat_start`. */
      type: "combat_advance_round";
      /** Correlation token for `combat_error`. */
      request_id: string;
      /** The combat. */
      combat_id: string;
    }
  | {
      /** Step back to the first turn of the current round, or of the previous round when
       * already on a round's first turn (GM only). Same reply protocol as `combat_start`. */
      type: "combat_rewind_round";
      /** Correlation token for `combat_error`. */
      request_id: string;
      /** The combat. */
      combat_id: string;
    }
  | {
      /** Roll initiative for the named combatants on `channel`; posts one message per roll.
       * Same reply protocol as `combat_start`. */
      type: "combat_roll";
      /** Correlation token for `combat_error`. */
      request_id: string;
      /** The combat. */
      combat_id: string;
      /** Chat channel the results post to (dice settings resolve per channel). */
      channel: string;
      /** The rolls. */
      rolls: WireCombatRollEntry[];
    }
  | {
      /** Adjust one tracked resource; the server clamps to `[0, max]`. Same reply protocol
       * as `combat_start`. */
      type: "combat_resource";
      /** Correlation token for `combat_error`. */
      request_id: string;
      /** The combat. */
      combat_id: string;
      /** Target combatant. */
      combatant_id: string;
      /** Registry key. */
      resource: string;
      /** Delta or set. */
      op: WireResourceOp;
    }
  | {
      /** Rebuild the turn order from initiative without rolling (GM). Same reply protocol as
       * `combat_start`. */
      type: "combat_sort";
      /** Correlation token for `combat_error`. */
      request_id: string;
      /** The combat. */
      combat_id: string;
    }
  | {
      /** Give the turn to a named combatant of a running combat (GM). Same reply protocol as
       * `combat_start`. */
      type: "combat_set_turn";
      /** Correlation token for `combat_error`. */
      request_id: string;
      /** The combat. */
      combat_id: string;
      /** The combatant who takes the turn. */
      combatant_id: string;
    }
  | {
      /** Write the turn order as given (GM). Same reply protocol as `combat_start`. */
      type: "combat_set_order";
      /** Correlation token for `combat_error`. */
      request_id: string;
      /** The combat. */
      combat_id: string;
      /** Every combatant id of the present order, each once, in the new order. */
      order: string[];
    }
  | {
      /** Pull the named instance's template into it: the server computes the 3-way merge
       * from LIVE documents and, when conflict-free, commits it. Replies
       * `merge_result`/`merge_error` correlated by `request_id`, addressed to the
       * originator only; a committed merge is additionally confirmed by the ordinary
       * broadcast `event` echo. `resolutions` is the stateless two-call flow's second
       * call: the conflict paths (from a prior `conflicts` reply) whose TEMPLATE side the
       * user takes. Omitted = the compute-only first call; an empty list is valid and
       * means "keep the child side of every conflict" (all-mine). The server holds no
       * session state: a resolutions call RECOMPUTES the merge and rejects a path set
       * that no longer matches the current conflicts (`stale_resolutions`). */
      type: "merge_pull";
      /** Correlation token for `merge_result`/`merge_error`. */
      request_id: string;
      /** The instance to merge the template into. */
      child_id: string;
      /** Second-call resolutions: the current conflict paths to take the template side
       * of; every OTHER current conflict keeps the child side. */
      resolutions?: string[];
    }
  | {
      /** Push the named template into every same-world instance of it. Same reply
       * protocol as `merge_pull`; the outcome reports each instance individually. */
      type: "merge_push";
      /** Correlation token for `merge_result`/`merge_error`. */
      request_id: string;
      /** The template to push. */
      template_id: string;
      /** Second-call resolutions, per instance: the current conflict paths to take the
       * template side of. An instance absent from the map keeps the child side of every
       * one of its conflicts (all-mine), mirroring `merge_pull`'s empty list. */
      resolutions?: Record<string, string[]>;
    }
  | {
      /** Reset the named instance's mergeable bands to its template (placement paths
       * kept). Never conflicts — there is nothing to reconcile — so it always applies and
       * answers a `revert` outcome. Same reply protocol as `merge_pull`. */
      type: "merge_revert";
      /** Correlation token for `merge_result`/`merge_error`. */
      request_id: string;
      /** The instance to reset. */
      child_id: string;
    }
  | {
      /** GM-only audio transport control. No `request_id`: fire-and-forget on the wire —
       * success is the broadcast `event` echo of the `audio-state` Update; failure is a
       * connection-local `audio_error`. */
      type: "audio_transport";
      /** The transport operation to apply. */
      op: WireAudioOp;
    }
  | WireAudioListenAs
  | {
      /** A one-shot VFX playback request at scene coords, relayed out-of-band with the sender
       * stamped server-side; never sequenced, logged, or a document (mirrors `scene_ping`).
       * The scene must exist and grant the sender READ; refused for a spectator; rate-limited
       * per user on its own budget (silent drop otherwise). */
      type: "play_vfx";
      /** Scene the effect plays on (must grant the sender READ). */
      scene: string;
      /** The spritesheet or animated-source asset id. */
      asset: string;
      /** Scene-coordinate x. */
      x: number;
      /** Scene-coordinate y. */
      y: number;
      /** Uniform scale multiplier; omitted = the asset's native scale (1). */
      scale?: number;
      /** Rotation in degrees; omitted = unrotated. */
      rotation?: number;
      /** Playback duration cap in ms; omitted = one loop of the asset. */
      duration_ms?: number;
      /** Paired sound asset id. */
      sound?: string;
      /** Elevation the effect plays at. */
      elevation?: number;
    }
  | {
      /** A door-toggle request: flip the named wall's `door` state between `closed` and
       * `open`. The server authorizes it positionally (a non-GM must effectively control a
       * token near the door and able to see its cells, and must hold engine-tier visibility
       * on the wall document); `scene_id` is checked against the wall's derived parent, never
       * trusted to select. Success is confirmed by the broadcast `event` echo of the wall's
       * update; a rejection replies `door_toggle_error` correlated by `request_id` (the
       * asymmetric reply protocol `send_message` established). */
      type: "toggle_door";
      /** Correlation token for `door_toggle_error`. */
      request_id: string;
      /** Scene the wall is expected to be on; checked, not selected. */
      scene_id: string;
      /** The wall whose door state flips. */
      wall_id: string;
      /** The target state; a non-GM may name `closed`/`open` only. */
      to: DoorState;
    }
  | {
      /** A module-placed effect request: place the effect set the named module declared in its
       * manifest over the area `shape`. The frame carries the area only: behavior, cost and
       * triggers come from the manifest on the server, never from the client. The server checks
       * the sender against the declaration's `who`, clamps the area to its limits and creates
       * one region. Success is confirmed by the broadcast `event` of the create; a rejection
       * replies `place_effect_error` correlated by `request_id`. */
      type: "place_effect";
      /** Correlation token for `place_effect_error`. */
      request_id: string;
      /** The installed module's folder id that declares the placement. */
      module: string;
      /** The placement declaration id within that module. */
      placement: string;
      /** The scene the region is created on. */
      scene_id: string;
      /** The area the sender chose, scene units. */
      shape: RegionShape;
      /** The caster token, required when the declaration's `who` is `caster_owner`. */
      caster?: string;
    }
  | {
      /** The answer to a `portal_offer`: pick destination `choice` or decline with `null`. An
       * offer answers once. A refusal replies `portal_choice_error` correlated by `request_id`;
       * success is confirmed by the broadcast `event` of the teleport's commit. */
      type: "choose_portal";
      /** Correlation token for `portal_choice_error`. */
      request_id: string;
      /** The offer being answered (`portal_offer.offer_id`). */
      offer_id: string;
      /** The chosen option's `index`, or `null` to decline. */
      choice: number | null;
    }
  | {
      /** Re-issue the offer for a token standing in a portal-choice region. The offer arrives
       * as a `portal_offer`; a refusal replies `portal_choice_error`. */
      type: "open_portal";
      /** Correlation token for `portal_choice_error`. */
      request_id: string;
      /** The token that stands in the portal region. */
      token: string;
    }
  | {
      /** Put one of the sender's own changes back, or do it again when the change named is itself
       * an undo. Replies `undo_result` or `undo_error`. */
      type: "undo_change";
      /** Correlation token for the reply; the change written carries it as its `intent_id`. */
      request_id: string;
      /** The number of the change to put back. */
      seq: number;
      /** The id of the request that caused it. */
      change: string;
    }
  | {
      /** Take back the newest change in force, without naming it: a program's own changes are
       * those of its key, a browser's those of the person. Replies `undo_result` or
       * `undo_error`. */
      type: "change_undo";
      /** Correlation token for the reply; the change written carries it as its `intent_id`. */
      request_id: string;
    }
  | {
      /** Do again the change that `change_undo` took back last. Replies `undo_result` or
       * `undo_error`. */
      type: "change_redo";
      /** Correlation token for the reply; the change written carries it as its `intent_id`. */
      request_id: string;
    }
  | {
      /** Offers the tools of this tab; the list takes the place of the one sent before. Answered
       * by `tab_registered`, and by an `error` frame for the tools that were refused. */
      type: "tab_register";
      /** Every tool of the tab. */
      tools: TabToolDecl[];
      /** How long ago the tab last had focus, in whole ms: 0 while it has it. */
      focused_ms_ago?: number;
    }
  | {
      /** The tab gained focus. A call of a tool goes to the tab that had it last. */
      type: "tab_focus";
    }
  | {
      /** The answer to a `tab_call`. */
      type: "tab_result";
      /** The `tab_call.call_id` answered. */
      call_id: string;
      /** How the tool ended. */
      result: TabToolResult;
    }
  | {
      /** Calls a command added while the server runs, for the sender's own tabs. Replies
       * `call_command_result`. */
      type: "call_command";
      /** Correlation token for the reply. */
      request_id: string;
      /** The command's name. */
      name: string;
      /** An object, which may name a tab of the sender in `tab`. */
      input: unknown;
    };

/**
 * Standalone Zod mirror of the `send_message` `ClientMsg` variant. `ClientMsg`
 * itself is a plain TS type (outgoing frames are not runtime-validated); this
 * schema exists for callers that construct/validate a `SendMessage` frame
 * before it is JSON.stringify'd onto the wire.
 */
export const SendMessageSchema = z.object({
  type: z.literal("send_message"),
  request_id: z.string(),
  channel: z.string(),
  content: z.string(),
  actor_owner: ActorOwnerRefSchema.nullable(),
  audience: AudienceSchema.default({ kind: "public" }),
  system: z.unknown().optional(),
});

/**
 * Standalone Zod mirror of the `pathfind` `ClientMsg` variant. `ClientMsg` itself is a plain TS
 * type (outgoing frames are not runtime-validated); this schema exists for callers that
 * construct/validate a `Pathfind` frame before it is JSON.stringify'd onto the wire. `token` is
 * nullish (absent or `null`): when present the SERVER derives the footprint from it and ignores
 * `footprint_radius` entirely — this schema does not encode that authorization, only the shape.
 */
export const PathfindSchema = z.object({
  type: z.literal("pathfind"),
  request_id: z.string(),
  scene: z.string(),
  start: z.tuple([z.number(), z.number()]),
  waypoints: z.array(z.tuple([z.number(), z.number()])),
  footprint_radius: z.number(),
  token: z.string().uuid().nullish(),
});

/** Parse + validate an inbound text frame; `null` on malformed/unknown input.
 * @param text The raw text frame received from the WebSocket.
 * @returns The parsed `ServerMsg`, or `null` if it fails `JSON.parse` or Zod validation.
 * @example
 * ```ts
 * import { parseServerMsg } from "@shadowcat/core";
 *
 * parseServerMsg('{"type":"ping"}');
 * ```
 */
export function parseServerMsg(text: string): ServerMsg | null {
  const json = ((): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  })();
  const result = ServerMsgSchema.safeParse(json);
  return result.success ? result.data : null;
}

/** One resource's resolved numbers for one combatant, as read off the `"combat"` derived
 * channel — the Zod mirror of the generated `ResolvedResourceView`. */
export interface ResolvedResourceView {
  /** Whether the registry binds this resource as a derived mirror or a tracked spend. */
  binding: "mirror" | "tracked";
  /** The resolved current value; `null` on an evaluation failure. */
  current: number | null;
  /** The resolved ceiling; `null` on an evaluation failure. */
  max: number | null;
  /** The formula-evaluation failure's detail, when resolution failed. */
  error: string | null;
}

/** One combatant's resolved numbers, as read off the `"combat"` derived channel — the Zod
 * mirror of the generated `CombatantView`. */
export interface CombatantView {
  /** The combatant document's id. */
  id: string;
  /** Every registry-key resolution the recipient may see the `/engine/resources` pointer for;
   * `null` when that band's tier is not visible to the recipient. */
  resources: Record<string, ResolvedResourceView> | null;
  /** The combat's movement resource converted to cells for this combatant, when resolvable. */
  movementCells: number | null;
}

/** One combat's resolved view, as read off the `"combat"` derived channel — the Zod mirror of
 * the generated `CombatView`. */
export interface CombatView {
  /** The combat document's id. */
  id: string;
  /** The scene this combat is bound to. */
  sceneId: string;
  /** Readable combatants. */
  combatants: CombatantView[];
}

/** Read-only view of the resolved combats the server has broadcast on the `"combat"` derived
 * channel. There is no client-side resource evaluation: every number here is read off the
 * server's own `combat::eval` derivations. */
export interface CombatsView {
  /** Every combat the recipient may read. */
  combats: CombatView[];
}

/** A view that has nothing to say — no combats. The state before the first `"combat"` frame
 * arrives, and the value a malformed payload falls back to. */
export const EMPTY_COMBATS: CombatsView = { combats: [] };

/** Wire shape of one resolved resource. */
const resolvedResourceViewSchema = z.object({
  binding: z.enum(["mirror", "tracked"]),
  current: z.number().nullable(),
  max: z.number().nullable(),
  error: z.string().nullable(),
});

/** Wire shape of one combatant view. */
const combatantViewSchema = z.object({
  id: z.string(),
  resources: z.record(z.string(), resolvedResourceViewSchema).nullable(),
  movement_cells: z.number().nullable(),
});

/** Wire shape of one combat view. */
const combatViewSchema = z.object({
  id: z.string(),
  scene_id: z.string(),
  combatants: z.array(combatantViewSchema),
});

/** Wire shape of the `"combat"` derived channel payload — the Zod mirror of the generated
 * `CombatsPayload`. */
const combatsPayloadSchemaImpl = z.object({
  combats: z.array(combatViewSchema),
});

/** The `"combat"` derived-channel payload schema, typed against the generated `CombatsPayload`
 * so the validator and the ts-rs wire type cannot drift apart. */
export const CombatsPayloadSchema: z.ZodType<CombatsPayload> = combatsPayloadSchemaImpl;

/**
 * Parse a `"combat"` derived-channel payload into a `CombatsView`.
 *
 * A payload that does not validate yields {@link EMPTY_COMBATS} rather than a partial read — the
 * same fail-closed shape as `parseFootprints`: a half-parsed combat set would mix authoritative
 * numbers with silently-dropped ones, and a caller cannot tell those apart. Unlike
 * `parseFootprints`, which stays silent, the failure is reported through the caller's `logger`
 * when one is given, so a schema drift on this channel reaches the project logger (never a bare
 * console) and stays visible in development.
 * @param payload The raw `SceneDerived` payload for the `"combat"` channel.
 * @param logger Where a malformed payload is reported; absent ⇒ the failure is silent.
 * @returns A `CombatsView` over the payload, or {@link EMPTY_COMBATS} when it does not validate.
 * @example
 * ```ts
 * import { parseCombats } from "@shadowcat/core";
 *
 * declare const payload: unknown;
 * const combats = parseCombats(payload);
 * combats.combats.length; // number
 * ```
 */
export function parseCombats(payload: unknown, logger?: Logger): CombatsView {
  const parsed = combatsPayloadSchemaImpl.safeParse(payload);
  if (!parsed.success) {
    logger?.warn("parseCombats: malformed combat channel payload", parsed.error.message);
    return EMPTY_COMBATS;
  }
  return {
    combats: parsed.data.combats.map((c) => ({
      id: c.id,
      sceneId: c.scene_id,
      combatants: c.combatants.map((cc) => ({
        id: cc.id,
        resources: cc.resources,
        movementCells: cc.movement_cells,
      })),
    })),
  };
}

/** Where the served certificate comes from — the Zod mirror of the generated `TlsSource`. */
export const tlsSourceSchemaImpl = z.enum(["self-signed", "operator", "acme"]);

/** The public `tls` block of `GET /api/config` — the Zod mirror of the generated `TlsStatus`. The
 * generated type, the Rust struct and this schema share ONE field list, so a field added on the
 * server (for example `alpn`) that this schema lacks fails the type-level guard in the test suite
 * and fails compilation of `TlsStatusSchema`. */
export const tlsStatusSchemaImpl = z.object({
  enabled: z.boolean(),
  source: tlsSourceSchemaImpl.nullable(),
  https_origins: z.array(z.string()),
  alpn: z.array(z.string()),
});

/** The `tls` block schema, typed against the generated `TlsStatus`. */
export const TlsStatusSchema: z.ZodType<TlsStatus> = tlsStatusSchemaImpl;

/** The `GET /api/config` body — the Zod mirror of the generated `ServerConfig`. */
export const serverConfigSchemaImpl = z.object({
  initialized: z.boolean(),
  tls: tlsStatusSchemaImpl,
  onboarding_enabled: z.boolean(),
});

/** The `/api/config` schema, typed against the generated `ServerConfig`. */
export const ServerConfigSchema: z.ZodType<ServerConfig> = serverConfigSchemaImpl;
