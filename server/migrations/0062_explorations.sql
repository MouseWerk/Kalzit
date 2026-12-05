-- Explorations ("Erkundungen", board Graph084, frames 11 to 17; docs/api/explorations.md): the
-- state of the graph explorer kept as a saved analysis of its own kind. The analysis's model holds
-- the query, the explorer's steps and the view (`exploration`); `exploration` marks such rows, so
-- the list can show the kind and the organization's limit can count them without reading bodies.
ALTER TABLE analyses ADD COLUMN exploration BIGINT NOT NULL DEFAULT 0;

CREATE INDEX analyses_org_exploration ON analyses (org_id, exploration);

-- Notes on nodes of an exploration ("Notizen"): text kept in Kalzit, never in the data source,
-- readable by everyone who reads the exploration. A note names its node by the node's key
-- (`node_label`, `node_key`: the key property, NULL for the internal id; `node_value`: the key's
-- value as JSON), not by the database's id, so it finds the node again after a reload.
-- `node_caption` is the node's caption when the note was written, for notes whose node is
-- missing. `version` counts edits for the optimistic check; `updated_at` is set by the first edit.
-- Notes go with the exploration: into the trash with it, and away when it is purged.
CREATE TABLE exploration_notes (
    id            TEXT PRIMARY KEY,
    org_id        TEXT NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
    analysis_id   TEXT NOT NULL REFERENCES analyses (id) ON DELETE CASCADE,
    node_label    TEXT NOT NULL,
    node_key      TEXT,
    node_value    TEXT NOT NULL,
    node_caption  TEXT NOT NULL,
    body          TEXT NOT NULL,
    author_id     TEXT,
    created_at    BIGINT NOT NULL,
    updated_at    BIGINT,
    version       BIGINT NOT NULL
);

CREATE INDEX exploration_notes_analysis ON exploration_notes (analysis_id, created_at, id);

-- Snapshots of an exploration inside the organization: the graph as it was when the snapshot was
-- made (`graph`: the `graph` shape as the server answered the stored query and steps, unchanged),
-- the view to draw it with (`view`), and the notes when the maker gave them along (`notes`, JSON,
-- NULL without). Readers of the exploration read its snapshots; the time bar compares the graph
-- in view with one ("Unterschied zu einem Snapshot"). A snapshot never changes; it is deleted at
-- `expires_at` or by hand.
CREATE TABLE exploration_snapshots (
    id            TEXT PRIMARY KEY,
    org_id        TEXT NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
    analysis_id   TEXT NOT NULL REFERENCES analyses (id) ON DELETE CASCADE,
    title         TEXT NOT NULL,
    created_by    TEXT,
    created_at    BIGINT NOT NULL,
    expires_at    BIGINT NOT NULL,
    graph         TEXT NOT NULL,
    view          TEXT NOT NULL,
    notes         TEXT,
    size_bytes    BIGINT NOT NULL
);

CREATE INDEX exploration_snapshots_analysis ON exploration_snapshots (analysis_id, created_at, id);
CREATE INDEX exploration_snapshots_expires ON exploration_snapshots (expires_at);
