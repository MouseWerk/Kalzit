-- Public sharing of explorations (board Graph084, frames 14 and 15; docs/api/explorations.md):
-- public live links and public snapshots, under the rules of the dashboards' (0051_sharing.sql,
-- docs/api/sharing.md). Tokens are kept only as their SHA-256 (`token_hash`); nothing about
-- visitors is stored, `views` is a plain count. Revoking is final; revoked and expired rows are
-- deleted 30 days later with their token hashes kept as tombstones (`sharing::purge_ended`).

-- A public live link to an exploration: whoever has its token sees the exploration, its stored
-- query and steps run with the rights its creator holds at that moment (checked on every
-- request), at most once per `graph.public_exploration_refresh_secs`. `notes` (0 or 1): the
-- notes on the nodes the answer holds go along, without their authors. `failed_at` tells the
-- creator when the last run left a part out (in "Meine Freigaben"); visitors only learn that the
-- graph is not complete.
CREATE TABLE exploration_links (
    id              TEXT PRIMARY KEY,
    org_id          TEXT NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
    analysis_id     TEXT NOT NULL REFERENCES analyses (id) ON DELETE CASCADE,
    token_hash      TEXT NOT NULL UNIQUE,
    created_by      TEXT REFERENCES users (id) ON DELETE SET NULL,
    created_at      BIGINT NOT NULL,
    expires_at      BIGINT NOT NULL,
    notes           BIGINT NOT NULL DEFAULT 0,
    revoked_at      BIGINT,
    revoked_by      TEXT,
    views           BIGINT NOT NULL DEFAULT 0,
    last_viewed_at  BIGINT,
    failed_at       BIGINT
);

CREATE INDEX exploration_links_org ON exploration_links (org_id, created_at, id);
CREATE INDEX exploration_links_analysis ON exploration_links (analysis_id);
CREATE INDEX exploration_links_creator ON exploration_links (created_by);
CREATE INDEX exploration_links_expires ON exploration_links (expires_at);
CREATE INDEX exploration_links_revoked ON exploration_links (revoked_at);

-- Public snapshots of an exploration: a snapshot with `public` = 1 has a token and holds only what
-- the drawing shows (rule D2), its notes without authors. `datasource_ids` (JSON list) are the
-- sources it came from, so it stops when its creator may no longer query them; `panel` (JSON) the
-- panel it is drawn with, as visitors get it. Revoking empties `graph`, `view`, `notes` and `panel`.
ALTER TABLE exploration_snapshots ADD COLUMN public BIGINT NOT NULL DEFAULT 0;
ALTER TABLE exploration_snapshots ADD COLUMN token_hash TEXT;
ALTER TABLE exploration_snapshots ADD COLUMN datasource_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE exploration_snapshots ADD COLUMN panel TEXT;
ALTER TABLE exploration_snapshots ADD COLUMN revoked_at BIGINT;
ALTER TABLE exploration_snapshots ADD COLUMN revoked_by TEXT;
ALTER TABLE exploration_snapshots ADD COLUMN views BIGINT NOT NULL DEFAULT 0;
ALTER TABLE exploration_snapshots ADD COLUMN last_viewed_at BIGINT;

CREATE UNIQUE INDEX exploration_snapshots_token ON exploration_snapshots (token_hash);
CREATE INDEX exploration_snapshots_creator ON exploration_snapshots (org_id, created_by, created_at, id);
