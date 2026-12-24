-- Baseline schema. CONSTRAINT: pre-customer builds carry no upgrade path, so
-- schema changes edit this baseline in place instead of adding incremental
-- migration files; the sqlx migration machinery stays so real migrations can
-- begin once a release milestone declares live databases. A dev database
-- predating a baseline edit fails the sqlx checksum check — delete the dev DB
-- file and restart.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  server_role TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  password_hash TEXT,
  ui_state TEXT,
  avatar_bytes BLOB,
  avatar_content_type TEXT,
  colour TEXT,
  pronouns TEXT
);

CREATE TABLE worlds (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Server-wide key/value settings (session signing key, world schema
-- declarations, ...).
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- `row_no` is the rowid of the document's rows in the two `documents_fts_*` tables, which can be
-- found by nothing else without reading a whole index. It is declared because `VACUUM` renumbers
-- the rowids of a table that does not declare one.
CREATE TABLE documents (
  row_no INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  scope_kind TEXT NOT NULL,
  world_id TEXT REFERENCES worlds(id) ON DELETE CASCADE,
  pack TEXT,
  doc_type TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  source_id TEXT,
  source_pack TEXT,
  source_version INTEGER,
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  seq INTEGER NOT NULL DEFAULT 0,
  created_seq INTEGER NOT NULL DEFAULT 0,
  json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  parent_id TEXT REFERENCES documents(id) ON DELETE CASCADE
);

CREATE INDEX idx_documents_scope      ON documents(scope_kind, pack);
CREATE INDEX idx_documents_source     ON documents(source_pack, source_id);
CREATE INDEX idx_documents_world_type ON documents(world_id, doc_type);
CREATE INDEX idx_documents_parent     ON documents(parent_id);

CREATE TABLE world_events (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  ts INTEGER NOT NULL,
  command_json TEXT NOT NULL,
  PRIMARY KEY (world_id, seq)
);

CREATE TABLE world_members (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
  role     TEXT NOT NULL,
  PRIMARY KEY (world_id, user_id)
);

CREATE TABLE world_invites (
  id          TEXT PRIMARY KEY,
  world_id    TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  -- PHC string over the code's secret half. The plaintext secret exists only
  -- in the mint response.
  secret_hash TEXT NOT NULL,
  -- WorldRole ('gm'/'player'/'spectator'). No server tier is representable.
  role        TEXT NOT NULL,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  -- Single-use + revocable: the redemption UPDATE requires both to be NULL,
  -- so consumption and revocation are enforced by one guarded statement.
  revoked_at  INTEGER,
  consumed_at INTEGER,
  consumed_by TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_world_invites_world ON world_invites(world_id);

CREATE TABLE assets (
  id                    TEXT PRIMARY KEY,
  world_id              TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  storage_key           TEXT NOT NULL,
  original_name         TEXT NOT NULL,
  content_type          TEXT NOT NULL,
  byte_size             INTEGER NOT NULL,
  created_by            TEXT REFERENCES users(id) ON DELETE SET NULL,
  modified_at           INTEGER NOT NULL,
  version               INTEGER NOT NULL,
  -- Pipeline metadata. folder_id names an `asset_folder` document; the
  -- FK SET NULL is a safety net only — `delete_document_tx` reparents first.
  folder_id             TEXT REFERENCES documents(id) ON DELETE SET NULL,
  width                 INTEGER,
  height                INTEGER,
  has_alpha             INTEGER NOT NULL DEFAULT 0,
  animated              INTEGER NOT NULL DEFAULT 0,
  original_content_type TEXT NOT NULL DEFAULT '',
  original_byte_size    INTEGER NOT NULL DEFAULT 0,
  original_retained     INTEGER NOT NULL DEFAULT 0,
  conversion_note       TEXT,
  duration_ms           INTEGER,
  sample_rate           INTEGER,
  -- Decibels of gain that bring the audio to the shared playback loudness; NULL until the audio
  -- is measured, 0 when it cannot be measured.
  loudness_gain_db      REAL,
  -- Flat columns for the server-derived grid sheet (animated sources only);
  -- sheet_rows NULL <=> AssetMeta.sheet == None. sheet_frame_ms is a JSON
  -- array of per-frame durations.
  sheet_rows            INTEGER,
  sheet_cols            INTEGER,
  sheet_count           INTEGER,
  sheet_frame_ms        TEXT,
  sheet_width           INTEGER,
  sheet_height          INTEGER
);

CREATE INDEX idx_assets_world ON assets(world_id);
CREATE INDEX idx_assets_folder ON assets(folder_id);

-- Explicit (derived = 0) and derived (derived = 1) tags; derived rows are
-- rewritten on every commit/rename/move/reconvert and never client-writable.
CREATE TABLE asset_tags (
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  tag      TEXT NOT NULL,
  derived  INTEGER NOT NULL,
  PRIMARY KEY (asset_id, tag)
);
CREATE INDEX idx_asset_tags_tag ON asset_tags(tag, asset_id);

-- Trigger-maintained full-text index over asset name + tags: no Rust write
-- site touches this table directly, so the index can never disagree with
-- the row it derives from (unlike the document FTS tables, which need
-- Rust's redaction pass and so are maintained by `reindex_document_fts`
-- instead). "Refresh" is one shape, spelled once per trigger body: delete
-- the asset's row, then reinsert it from a fresh join of `assets`/
-- `asset_tags`. Cost is bounded by `MAX_TAGS` per asset per statement;
-- `set_asset_tags`'s delete-all-then-insert fires one refresh per tag row,
-- each a single-row subquery — acceptable at VTT scale.
CREATE VIRTUAL TABLE assets_fts USING fts5(
  content,
  asset_id UNINDEXED,
  world_id UNINDEXED,
  tokenize = 'unicode61'
);

CREATE TRIGGER assets_fts_insert AFTER INSERT ON assets BEGIN
  INSERT INTO assets_fts (content, asset_id, world_id)
    SELECT a.original_name ||
           COALESCE((SELECT ' ' || group_concat(t.tag, ' ') FROM asset_tags t WHERE t.asset_id = a.id), ''),
           a.id, a.world_id
    FROM assets a WHERE a.id = new.id;
END;

CREATE TRIGGER assets_fts_update_name AFTER UPDATE OF original_name ON assets BEGIN
  DELETE FROM assets_fts WHERE asset_id = new.id;
  INSERT INTO assets_fts (content, asset_id, world_id)
    SELECT a.original_name ||
           COALESCE((SELECT ' ' || group_concat(t.tag, ' ') FROM asset_tags t WHERE t.asset_id = a.id), ''),
           a.id, a.world_id
    FROM assets a WHERE a.id = new.id;
END;

CREATE TRIGGER assets_fts_delete AFTER DELETE ON assets BEGIN
  DELETE FROM assets_fts WHERE asset_id = old.id;
END;

CREATE TRIGGER assets_fts_tag_insert AFTER INSERT ON asset_tags BEGIN
  DELETE FROM assets_fts WHERE asset_id = new.asset_id;
  INSERT INTO assets_fts (content, asset_id, world_id)
    SELECT a.original_name ||
           COALESCE((SELECT ' ' || group_concat(t.tag, ' ') FROM asset_tags t WHERE t.asset_id = a.id), ''),
           a.id, a.world_id
    FROM assets a WHERE a.id = new.asset_id;
END;

CREATE TRIGGER assets_fts_tag_delete AFTER DELETE ON asset_tags BEGIN
  DELETE FROM assets_fts WHERE asset_id = old.asset_id;
  INSERT INTO assets_fts (content, asset_id, world_id)
    SELECT a.original_name ||
           COALESCE((SELECT ' ' || group_concat(t.tag, ' ') FROM asset_tags t WHERE t.asset_id = a.id), ''),
           a.id, a.world_id
    FROM assets a WHERE a.id = old.asset_id;
END;

-- Persisted link-preview cache: the DB-backed tier behind chat::LinkPreviewCache's
-- in-memory fast path, durable across restarts. Rows are world-scoped: image_asset_id
-- names an asset created in the row's world, and deleting the world deletes its rows.
-- title/description both NULL together = a cached negative outcome (the fetch failed or
-- found no content), mirroring LinkPreview's own None-outcome convention.
CREATE TABLE link_preview_cache (
    world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    title TEXT,
    description TEXT,
    image_asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (world_id, url)
);

-- Per-(scene, user) explored-fog memory. world_id denormalized for the
-- world-scoped sweep query.
CREATE TABLE explored_fog (
  world_id  TEXT NOT NULL,
  scene_id  TEXT NOT NULL,
  level_id  TEXT NOT NULL DEFAULT '',
  user_id   TEXT NOT NULL,
  cells     BLOB NOT NULL,
  PRIMARY KEY (scene_id, level_id, user_id)
);

CREATE INDEX idx_explored_fog_world ON explored_fog(world_id);

-- Visibility-partitioned full-text search: physically separate PUBLIC and GM
-- indexes (redacting a shared index's results would still leak via
-- snippet/score). The virtual tables auto-create their fts5 shadow tables. The rowid of a row is
-- the document's `row_no`: an UNINDEXED column can only be searched by reading every row.
CREATE VIRTUAL TABLE documents_fts_public USING fts5(
  content,
  doc_id UNINDEXED,
  world_id UNINDEXED,
  doc_type UNINDEXED,
  tokenize = 'unicode61'
);

CREATE VIRTUAL TABLE documents_fts_gm USING fts5(
  content_all,
  doc_id UNINDEXED,
  world_id UNINDEXED,
  doc_type UNINDEXED,
  tokenize = 'unicode61'
);

CREATE TRIGGER documents_fts_public_delete AFTER DELETE ON documents BEGIN
  DELETE FROM documents_fts_public WHERE rowid = old.row_no;
END;

CREATE TRIGGER documents_fts_gm_delete AFTER DELETE ON documents BEGIN
  DELETE FROM documents_fts_gm WHERE rowid = old.row_no;
END;
