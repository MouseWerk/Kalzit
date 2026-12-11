-- Outbound network profiles (board Network086, approved 2026-12-08): named ways out of the
-- server, direct, the service's environment, or a proxy given by hand (HTTP, HTTPS, SOCKS5).
-- `direct` and `standard` always exist: this migration inserts them, and `network::snapshot`
-- serves them even without their rows. `standard` reads the single outbound proxy of earlier
-- versions (`network.proxy_url` and its password) from its settings, so no route changes. A
-- proxy password is a secret of its own in `server_secrets` (owner `network-profile:<id>`), bound
-- to the proxy address it was set for.
CREATE TABLE network_profiles (
    id                    TEXT PRIMARY KEY,
    name                  TEXT NOT NULL,
    description           TEXT NOT NULL DEFAULT '',
    -- direct | system | manual
    mode                  TEXT NOT NULL,
    proxy_url             TEXT NOT NULL DEFAULT '',
    -- 1: the proxy resolves target names (for networks without their own DNS).
    resolve_by_proxy      BIGINT NOT NULL DEFAULT 0,
    -- JSON array of hosts, .domains, addresses and networks reached without the proxy.
    no_proxy              TEXT NOT NULL DEFAULT '[]',
    username              TEXT NOT NULL DEFAULT '',
    -- PEM bundle of extra root certificates (public data, no secret).
    ca_pem                TEXT NOT NULL DEFAULT '',
    -- SHA-256 of the proxy's own certificate, lowercase hex; empty: checked like any target.
    proxy_pin_sha256      TEXT NOT NULL DEFAULT '',
    connect_timeout_secs  BIGINT NOT NULL DEFAULT 10,
    -- server | all | some (then network_profile_orgs)
    shared                TEXT NOT NULL DEFAULT 'server',
    created_at            BIGINT NOT NULL,
    updated_at            BIGINT NOT NULL
);

CREATE TABLE network_profile_orgs (
    profile_id  TEXT NOT NULL REFERENCES network_profiles (id) ON DELETE CASCADE,
    org_id      TEXT NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
    PRIMARY KEY (profile_id, org_id)
);

CREATE INDEX network_profile_orgs_org ON network_profile_orgs (org_id);

-- The profile of a Kalzit service (`catalog`, `ai`) or of one of its items (`ai:<provider id>`).
-- Data sources and contact points carry theirs in their own settings (`networkProfile`).
-- `profile_id` has no foreign key: a route may name a profile of `kalzit.toml`, which has no row.
-- A route whose profile is gone fails closed (the service does not go out) until it is changed.
CREATE TABLE network_routes (
    route       TEXT PRIMARY KEY,
    profile_id  TEXT NOT NULL,
    updated_at  BIGINT NOT NULL
);

-- The two built-in profiles. "Standard" reads its address, exceptions and user name from the
-- settings of the proxy of earlier versions; its password stays where it was stored.
INSERT INTO network_profiles (id, name, description, mode, shared, created_at, updated_at)
VALUES ('direct', 'Direkt', '', 'direct', 'all', 0, 0);
INSERT INTO network_profiles (id, name, description, mode, shared, created_at, updated_at)
VALUES ('standard', 'Standard', '', 'manual', 'server', 0, 0);
