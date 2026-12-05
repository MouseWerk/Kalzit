-- Organizations in the trash and quotas per organization (docs/api/access.md, "Deleting an
-- organization" and "Quotas"; board Access084, frames 2 to 4 and 16; rights audit RG-6, RG-40).
--
-- A deleted organization rests in the trash until `purge_at` (the server's trash period, 30 days
-- by default): nobody reaches it, its public links, reports, alerts and tokens are off, and a
-- server admin may restore it. Then the server removes it with everything in it.
ALTER TABLE orgs ADD COLUMN deleted_at BIGINT;
ALTER TABLE orgs ADD COLUMN purge_at BIGINT;
-- Who deleted it (an account id, kept as text like other "by" columns).
ALTER TABLE orgs ADD COLUMN deleted_by TEXT;

-- Quotas of one organization: what a server admin set for it (`server_max`, empty: the server's
-- default) and what the organization lowered itself (`org_max`, empty: not lowered). The limit in
-- force is the smaller one; 0 set by a server admin means no limit.
CREATE TABLE org_quotas (
    org_id      TEXT NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
    kind        TEXT NOT NULL,
    server_max  BIGINT,
    org_max     BIGINT,
    PRIMARY KEY (org_id, kind)
);
