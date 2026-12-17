import { request } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import {
  buildActorDoc,
  buildItemDoc,
  buildLightDoc,
  buildNoteDoc,
  buildPlaylistDoc,
  buildRegionDoc,
  buildSceneDoc,
  buildSceneEntityDoc,
  buildTableDoc,
  buildTokenFromActor,
} from "@shadowcat/core";
import type { ActorEngine, WireDocument } from "@shadowcat/core";
import { E2E_SERVER_ENV } from "../server-process";
import { buildSilentWav } from "../wav";
import { GRID_PX, KEEP_WALLS, MAP_HEIGHT, MAP_WIDTH, syntheticMapPng, syntheticTokenPng } from "./synthetic-art";
import type { Credentials } from "./steps";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

/** The accounts the seeded world holds: the GM is a server admin (the host GM), both players are plain users. */
export const SEED_ACCOUNTS: {
  /** The GM account, created with the server admin role. */
  readonly gm: Credentials;
  /** The first player. */
  readonly playerA: Credentials;
  /** The second player. */
  readonly playerB: Credentials;
} = {
  gm: { username: "ux-gm", password: "pw-ux-walk-gm" },
  playerA: { username: "ux-player-a", password: "pw-ux-walk-player" },
  playerB: { username: "ux-player-b", password: "pw-ux-walk-player" },
};

/** The names of everything the seeded world holds. */
export const SEED_NAMES = {
  world: "Synthetic Test World",
  keepScene: "Synthetic Keep",
  keepMapFile: "synthetic-keep.png",
  cryptMapFile: "synthetic-crypt.png",
  tokenArtFile: "synthetic-token.png",
  heroA: "Mock Hero A",
  heroB: "Mock Hero B",
  foe: "Mock Foe",
  note: "Mock Briefing",
  table: "Mock Weather",
  playlist: "Mock Ambience",
  tracks: ["mock-ambience-1.wav", "mock-ambience-2.wav"],
} as const;

/** An account the seed created, with its server id. */
export interface SeededAccount extends Credentials {
  /** The account's id. */
  id: string;
}

/** What `seedWorld` varies. */
export interface SeedOptions {
  /** Seat player B as a world member; when false, an invite for player B is minted instead. Defaults to true. */
  seatPlayerB?: boolean;
  /** Make the keep the world's active scene. Defaults to true. */
  activateScene?: boolean;
}

/** The ids of what `seedWorld` created. */
export interface SeedWorld {
  /** The world's id. */
  worldId: string;
  /** The world's name. */
  worldName: string;
  /** The GM account. */
  gm: SeededAccount;
  /** The first player account. */
  playerA: SeededAccount;
  /** The second player account. */
  playerB: SeededAccount;
  /** The keep scene's id. */
  keepSceneId: string;
  /** The actor ids. */
  actors: {
    /** Mock Hero A, owned by player A. */
    heroA: string;
    /** Mock Hero B, owned by player B. */
    heroB: string;
    /** Mock Foe, with the default permissions. */
    foe: string;
  };
  /** The token ids, one per actor. */
  tokens: {
    /** Mock Hero A's token. */
    heroA: string;
    /** Mock Hero B's token. */
    heroB: string;
    /** Mock Foe's token. */
    foe: string;
  };
  /** The note's id. */
  noteId: string;
  /** The table's id. */
  tableId: string;
  /** The playlist's id. */
  playlistId: string;
  /** The uploaded assets' ids. */
  assets: {
    /** The keep map. */
    keepMap: string;
    /** The crypt map. */
    cryptMap: string;
    /** The token art. */
    tokenArt: string;
    /** The two ambience tracks. */
    tracks: readonly [string, string];
  };
  /** The player invite code minted when player B is not seated; `null` when player B is seated. */
  inviteCode: string | null;
}

/** A grid cell, by column and row. */
export interface SeedCell {
  /** The column. */
  readonly col: number;
  /** The row. */
  readonly row: number;
}

/** The grid cell each seeded token starts on. */
export const SEED_TOKEN_CELLS: {
  /** Mock Hero A's cell. */
  readonly heroA: SeedCell;
  /** Mock Hero B's cell. */
  readonly heroB: SeedCell;
  /** Mock Foe's cell. */
  readonly foe: SeedCell;
} = {
  heroA: { col: 3, row: 7 },
  heroB: { col: 4, row: 8 },
  foe: { col: 15, row: 7 },
};

/** The length of each seeded ambience track, in seconds. */
const TRACK_SECONDS = 30;

/** The sample rate of the seeded ambience tracks. */
const TRACK_SAMPLE_RATE = 8000;

/** Cells of the seeded difficult-terrain region: columns 14 to 17 and rows 2 to 5, both inclusive. */
const TERRAIN_CELLS = { x0: 14, y0: 2, x1: 17, y1: 5 } as const;

/** Movement cost inside the seeded difficult-terrain region. */
const TERRAIN_COST = 2;

/** The weather table's rows, each covering one face of a d4. */
const WEATHER_ROWS: readonly string[] = ["Clear", "Rain", "Fog", "Wind"];

/** The dice formulas of the item each hero carries; the item sheet renders each as a roll button. */
const HERO_ITEM_SYSTEM = { attack: "1d20+5", damage: "1d8+2" } as const;

/** One file of a multipart form. */
interface UploadFile {
  /** The file name. */
  name: string;
  /** The content type. */
  mimeType: string;
  /** The file bytes. */
  buffer: Buffer;
}

/** A response body that carries an id. */
interface IdBody {
  /** The created thing's id. */
  id: string;
}

/** The invite route's response body. */
interface InviteBody {
  /** The invite code a player redeems. */
  code: string;
}

/** The part of a world-settings engine body the activation reads. */
interface ActiveSceneBody {
  /** The active scene's id, or absent/`null` when none is set. */
  activeScene?: string | null;
}

/** What a REST call sends besides its method and route. */
interface CallOptions {
  /** The JSON body. */
  data?: unknown;
  /** The multipart form, by field name. */
  multipart?: Record<string, UploadFile>;
}

/**
 * Calls a REST route and returns its parsed JSON body, or throws with the route and body text on a
 * non-2xx status.
 * @param api The request context, logged in where the route needs it.
 * @param method The HTTP method.
 * @param route The route, starting with `/api`.
 * @param options The JSON body or multipart form.
 * @returns The parsed JSON, or `null` for an empty body.
 * @throws When the status is not 2xx.
 * @example
 * ```ts
 * declare const api: import("@playwright/test").APIRequestContext;
 * const world = await call(api, "POST", "/api/worlds", { data: { name: "W" } });
 * ```
 */
async function call(
  api: APIRequestContext,
  method: "GET" | "POST" | "PATCH",
  route: string,
  options: CallOptions = {},
): Promise<unknown> {
  const response = await api.fetch(route, { method, data: options.data, multipart: options.multipart });
  const text = await response.text();
  if (!response.ok()) throw new Error(`${method} ${route} answered ${response.status()}: ${text}`);
  return text.length === 0 ? null : JSON.parse(text);
}

/**
 * Logs a request context in.
 * @param api The request context.
 * @param credentials The account.
 * @example
 * ```ts
 * declare const api: import("@playwright/test").APIRequestContext;
 * await logIn(api, { username: "ops", password: "pw-boot-admin-1" });
 * ```
 */
async function logIn(api: APIRequestContext, credentials: Credentials): Promise<void> {
  await call(api, "POST", "/api/login", { data: credentials });
}

/**
 * Creates an account through the admin route.
 * @param admin A request context logged in as a server admin.
 * @param credentials The account to create.
 * @param serverRole The role; plain users omit it.
 * @returns The account with its id.
 * @example
 * ```ts
 * declare const admin: import("@playwright/test").APIRequestContext;
 * const account = await createAccount(admin, { username: "a", password: "pw-long-enough" });
 * ```
 */
async function createAccount(
  admin: APIRequestContext,
  credentials: Credentials,
  serverRole?: "admin",
): Promise<SeededAccount> {
  const created = (await call(admin, "POST", "/api/users", {
    data: { ...credentials, ...(serverRole === undefined ? {} : { server_role: serverRole }) },
  })) as IdBody;
  return { ...credentials, id: created.id };
}

/**
 * Uploads one file into a world and returns the asset id.
 * @param gm A request context logged in as the GM.
 * @param worldId The world.
 * @param name The file name.
 * @param mimeType The content type.
 * @param buffer The file bytes.
 * @returns The asset id.
 * @example
 * ```ts
 * declare const gm: import("@playwright/test").APIRequestContext;
 * const id = await uploadAsset(gm, "w", "a.png", "image/png", Buffer.alloc(0));
 * ```
 */
async function uploadAsset(
  gm: APIRequestContext,
  worldId: string,
  name: string,
  mimeType: string,
  buffer: Buffer,
): Promise<string> {
  const asset = (await call(gm, "POST", `/api/worlds/${worldId}/assets`, {
    multipart: { file: { name, mimeType, buffer } },
  })) as IdBody;
  return asset.id;
}

/**
 * Stores a document in a world.
 * @param gm A request context logged in as the GM.
 * @param worldId The world.
 * @param doc The document.
 * @returns The document's id.
 * @example
 * ```ts
 * declare const gm: import("@playwright/test").APIRequestContext;
 * declare const doc: import("@shadowcat/core").WireDocument;
 * const id = await createDocument(gm, "w", doc);
 * ```
 */
async function createDocument(gm: APIRequestContext, worldId: string, doc: WireDocument): Promise<string> {
  await call(gm, "POST", `/api/worlds/${worldId}/documents`, { data: doc });
  return doc.id;
}

/**
 * The centre of a grid cell, in map pixels.
 * @param cell The cell's column or row.
 * @returns The centre coordinate.
 * @example
 * ```ts
 * cellCentre(3); // 245
 * ```
 */
function cellCentre(cell: number): number {
  return cell * GRID_PX + GRID_PX / 2;
}

/**
 * Builds an actor with a blue-disc token art, a name and the given permissions.
 * @param worldId The world.
 * @param name The actor's name.
 * @param tokenArt The token art's asset id.
 * @param owner The account that owns the actor, or `null` for the builder's default permissions.
 * @param withItem Whether the actor carries an item with roll formulas.
 * @returns The unsaved actor document.
 * @example
 * ```ts
 * const actor = heroDoc("w", "Mock Hero A", "asset-1", "user-1", true);
 * ```
 */
function heroDoc(worldId: string, name: string, tokenArt: string, owner: string | null, withItem: boolean): WireDocument {
  const engine: ActorEngine = {
    displayName: name,
    visual: { kind: "image", asset: tokenArt },
    size: { w: 1, h: 1 },
    shape: "square",
    faction: null,
    conditions: [],
    prototype: false,
    vision: null,
    light: null,
    movement: [],
    aura: null,
    sound: null,
    vfx: null,
  };
  const actor = buildActorDoc(worldId, name, engine);
  if (owner !== null) {
    actor.owner = owner;
    actor.permissions = { ...actor.permissions, users: { ...actor.permissions.users, [owner]: "owner" } };
  }
  if (withItem) actor.embedded = { item: [buildItemDoc(worldId, "Mock Longsword", { ...HERO_ITEM_SYSTEM })] };
  return actor;
}

/**
 * Seeds a fresh server with a world a walk can play in: three accounts, a GM-run world with a keep
 * scene (walls, a light, a difficult-terrain region, three tokens), actors, a note, a table, a
 * playlist and synthetic art and audio. Every value is synthetic.
 * @param baseURL The server's origin.
 * @param options Whether player B is seated and whether the keep becomes the active scene.
 * @returns The ids of everything created.
 * @throws When any request answers a non-2xx status; the message names the route and body.
 * @example
 * ```ts
 * const seeded = await seedWorld("http://127.0.0.1:41234", { seatPlayerB: false });
 * ```
 */
export async function seedWorld(baseURL: string, options: SeedOptions = {}): Promise<SeedWorld> {
  const seatPlayerB = options.seatPlayerB ?? true;
  const activateScene = options.activateScene ?? true;
  const admin = await request.newContext({ baseURL });
  const gmApi = await request.newContext({ baseURL });
  try {
    await logIn(admin, { username: E2E_SERVER_ENV.SHADOWCAT_ADMIN_USER, password: E2E_SERVER_ENV.SHADOWCAT_ADMIN_PASSWORD });
    const gm = await createAccount(admin, SEED_ACCOUNTS.gm, "admin");
    const playerA = await createAccount(admin, SEED_ACCOUNTS.playerA);
    const playerB = await createAccount(admin, SEED_ACCOUNTS.playerB);

    await logIn(gmApi, SEED_ACCOUNTS.gm);
    const world = (await call(gmApi, "POST", "/api/worlds", { data: { name: SEED_NAMES.world } })) as IdBody;
    const worldId = world.id;
    await call(gmApi, "POST", `/api/worlds/${worldId}/members`, { data: { user: playerA.id, role: "player" } });
    let inviteCode: string | null = null;
    if (seatPlayerB) {
      await call(gmApi, "POST", `/api/worlds/${worldId}/members`, { data: { user: playerB.id, role: "player" } });
    } else {
      const invite = (await call(gmApi, "POST", `/api/worlds/${worldId}/invites`, { data: { role: "player" } })) as InviteBody;
      inviteCode = invite.code;
    }

    const keepMap = await uploadAsset(gmApi, worldId, SEED_NAMES.keepMapFile, "image/png", syntheticMapPng("keep"));
    const cryptMap = await uploadAsset(gmApi, worldId, SEED_NAMES.cryptMapFile, "image/png", syntheticMapPng("crypt"));
    const tokenArt = await uploadAsset(gmApi, worldId, SEED_NAMES.tokenArtFile, "image/png", syntheticTokenPng());
    const wav = buildSilentWav({ seconds: TRACK_SECONDS, sampleRate: TRACK_SAMPLE_RATE, channels: 1 });
    const trackA = await uploadAsset(gmApi, worldId, SEED_NAMES.tracks[0], "audio/wav", wav);
    const trackB = await uploadAsset(gmApi, worldId, SEED_NAMES.tracks[1], "audio/wav", wav);

    const scene = buildSceneDoc(
      worldId,
      {
        grid: { kind: "square", size: GRID_PX, distance: null },
        background: keepMap,
        // Scene bounds are grid cells; walls, lights, regions and token positions are scene units (map pixels).
        bounds: { width: MAP_WIDTH / GRID_PX, height: MAP_HEIGHT / GRID_PX },
      },
    );
    scene.name = SEED_NAMES.keepScene;
    const keepSceneId = await createDocument(gmApi, worldId, scene);

    for (const wall of KEEP_WALLS) {
      await createDocument(
        gmApi,
        worldId,
        buildSceneEntityDoc(worldId, keepSceneId, "wall", {
          seg: { x1: wall.x1, y1: wall.y1, x2: wall.x2, y2: wall.y2 },
          blocksSight: true,
          blocksLight: true,
          blocksMove: true,
          blocksSound: null,
          elevation: null,
          door: null,
          direction: null,
          sightTier: null,
          proximity: null,
        }),
      );
    }
    await createDocument(
      gmApi,
      worldId,
      buildLightDoc(worldId, keepSceneId, {
        x: 350,
        y: 525,
        elevation: null,
        emission: {
          color: "#ffd9a0",
          intensity: 1,
          brightRadius: 3,
          dimRadius: 6,
          falloff: null,
          enabled: true,
          rotation: 0,
          followTokenRotation: false,
        },
      }),
    );
    await createDocument(
      gmApi,
      worldId,
      buildRegionDoc(worldId, keepSceneId, {
        shape: {
          kind: "rect",
          points: [
            TERRAIN_CELLS.x0 * GRID_PX,
            TERRAIN_CELLS.y0 * GRID_PX,
            (TERRAIN_CELLS.x1 + 1) * GRID_PX,
            (TERRAIN_CELLS.y1 + 1) * GRID_PX,
          ],
        },
        behavior: "terrain",
        cost: TERRAIN_COST,
        cost_by_tag: {},
        enabled: true,
        triggers: [],
        elevation: null,
        ambient_override: null,
        occludes: null,
        anchor: null,
      }),
    );

    const heroA = heroDoc(worldId, SEED_NAMES.heroA, tokenArt, playerA.id, true);
    const heroB = heroDoc(worldId, SEED_NAMES.heroB, tokenArt, playerB.id, true);
    const foe = heroDoc(worldId, SEED_NAMES.foe, tokenArt, null, false);
    const unit = { w: GRID_PX, h: GRID_PX };
    const placeToken = async (actor: WireDocument, column: number, row: number): Promise<string> => {
      await createDocument(gmApi, worldId, actor);
      return createDocument(
        gmApi,
        worldId,
        buildTokenFromActor(worldId, keepSceneId, actor, "link", { x: cellCentre(column), y: cellCentre(row) }, unit),
      );
    };
    const tokens = {
      heroA: await placeToken(heroA, SEED_TOKEN_CELLS.heroA.col, SEED_TOKEN_CELLS.heroA.row),
      heroB: await placeToken(heroB, SEED_TOKEN_CELLS.heroB.col, SEED_TOKEN_CELLS.heroB.row),
      foe: await placeToken(foe, SEED_TOKEN_CELLS.foe.col, SEED_TOKEN_CELLS.foe.row),
    };

    const noteId = await createDocument(
      gmApi,
      worldId,
      buildNoteDoc(worldId, SEED_NAMES.note, "Synthetic briefing text for the walk-through."),
    );
    const tableId = await createDocument(
      gmApi,
      worldId,
      buildTableDoc(worldId, SEED_NAMES.table, {
        draw: { kind: "formula", notation: "1d4" },
        rows: WEATHER_ROWS.map((label, index) => ({
          weight: 1,
          range: { lo: index + 1, hi: index + 1 },
          label,
          results: [{ kind: "text", text: label }],
        })),
        description: "",
      }),
    );
    const playlistId = await createDocument(
      gmApi,
      worldId,
      buildPlaylistDoc(worldId, SEED_NAMES.playlist, {
        tracks: [
          { asset: trackA, name: SEED_NAMES.tracks[0], gain: 1, loop: false, synced: false },
          { asset: trackB, name: SEED_NAMES.tracks[1], gain: 1, loop: false, synced: false },
        ],
        mode: "sequential",
        channel: "ambience",
        fadeInMs: 1000,
        fadeOutMs: 1000,
      }),
    );

    if (activateScene) await activateKeep(gmApi, worldId, keepSceneId);

    return {
      worldId,
      worldName: SEED_NAMES.world,
      gm,
      playerA,
      playerB,
      keepSceneId,
      actors: { heroA: heroA.id, heroB: heroB.id, foe: foe.id },
      tokens,
      noteId,
      tableId,
      playlistId,
      assets: { keepMap, cryptMap, tokenArt, tracks: [trackA, trackB] },
      inviteCode,
    };
  } finally {
    await admin.dispose();
    await gmApi.dispose();
  }
}

/**
 * Makes a scene the world's active scene: patches the world-settings document when the world has
 * one, otherwise creates it.
 * @param gm A request context logged in as the GM.
 * @param worldId The world.
 * @param sceneId The scene to activate.
 * @example
 * ```ts
 * declare const gm: import("@playwright/test").APIRequestContext;
 * await activateKeep(gm, "world-1", "scene-1");
 * ```
 */
async function activateKeep(gm: APIRequestContext, worldId: string, sceneId: string): Promise<void> {
  const listed = (await call(gm, "GET", `/api/worlds/${worldId}/documents?type=world-settings`)) as WireDocument[];
  const settings = listed[0];
  if (settings === undefined) {
    await createDocument(gm, worldId, buildWorldSettingsDoc(worldId, { activeScene: sceneId }));
    return;
  }
  const previous = (settings.engine as ActiveSceneBody | undefined)?.activeScene ?? null;
  await call(gm, "PATCH", `/api/documents/${settings.id}`, {
    data: { changes: [{ path: "/engine/activeScene", old: previous, new: sceneId }] },
  });
}
