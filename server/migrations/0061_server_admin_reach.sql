-- Server admins reach every organization through their server-admin flag, without a membership
-- (docs/api/access.md, "Server admins in every organization").
--
-- Every audit entry written through that reach says so, for the organization's own log and its
-- filter "by server admins".
ALTER TABLE audit_events ADD COLUMN via_server_admin BIGINT NOT NULL DEFAULT 0;

-- The organizations a server admin opened without being a member there: one row per person and
-- organization. `session_hash` is the session that opened it last (`org.server_admin_access` is
-- written once per session and organization), `read_at` the last `org.server_admin_read` entry
-- (at most one per 10 minutes). The newest rows are the "recently opened" list of `/me`.
CREATE TABLE server_admin_visits (
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    org_id        TEXT NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
    session_hash  TEXT NOT NULL,
    opened_at     BIGINT NOT NULL,
    read_at       BIGINT NOT NULL,
    PRIMARY KEY (user_id, org_id)
);
