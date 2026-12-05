-- Where memberships come from, and what an admin decided against a group (docs/api/access.md,
-- "Groups and manual changes"; board Access084, D7 and D15).
--
-- The groups of a provider that lead a person into an organization (`team_id` empty) or a team,
-- as of the last sign-in or directory sync through that provider. Members and team pages name
-- them ("über Gruppe X"); `since` is when the group first led there.
CREATE TABLE membership_groups (
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    org_id       TEXT NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
    team_id      TEXT NOT NULL,
    provider_id  TEXT NOT NULL REFERENCES sso_providers (id) ON DELETE CASCADE,
    group_name   TEXT NOT NULL,
    since        BIGINT NOT NULL,
    PRIMARY KEY (user_id, org_id, team_id, provider_id, group_name)
);

CREATE INDEX membership_groups_org ON membership_groups (org_id, user_id);

-- A decision against a group: `removed` (removed by hand or left, while a group still leads in:
-- stays out) or `lowered` (role lowered by hand: the group does not raise it again). It holds while
-- the groups that lead there are the same as when it was made (`group_key`, the sorted group
-- names); `group_role` is the role the groups gave then, for "Wieder aufnehmen".
CREATE TABLE membership_holds (
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    org_id       TEXT NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
    team_id      TEXT NOT NULL,
    kind         TEXT NOT NULL,
    group_key    TEXT NOT NULL,
    group_role   TEXT NOT NULL,
    by_user_id   TEXT REFERENCES users (id) ON DELETE SET NULL,
    created_at   BIGINT NOT NULL,
    PRIMARY KEY (user_id, org_id, team_id)
);

-- The role an organization gave by hand (or by invitation) before an "IdP entscheidet" group
-- raised it (RG-28): when the group goes, the person keeps the membership with this role again.
CREATE TABLE membership_hand_roles (
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    org_id       TEXT NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
    role         TEXT NOT NULL,
    PRIMARY KEY (user_id, org_id)
);

-- Team-only links an organization makes itself (team sync): a group of a provider the server
-- admin allowed for the organization leads its members into one team, never into a role.
ALTER TABLE sso_group_mappings ADD COLUMN team_only BIGINT NOT NULL DEFAULT 0;
ALTER TABLE sso_group_mappings ADD COLUMN created_by TEXT REFERENCES users (id) ON DELETE SET NULL;

-- The providers whose groups an organization may link to its teams; set by server admins.
CREATE TABLE org_team_group_providers (
    org_id       TEXT NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
    provider_id  TEXT NOT NULL REFERENCES sso_providers (id) ON DELETE CASCADE,
    PRIMARY KEY (org_id, provider_id)
);

-- The permissions of the invited role when the invitation was made, as a JSON list (`["*"]` when
-- a server admin made it): a role that has grown since makes the invitation invalid.
ALTER TABLE invitations ADD COLUMN role_permissions TEXT;

-- The SCIM token's creator lost the admin permissions: when the organization's admins were told,
-- once per token.
ALTER TABLE api_tokens ADD COLUMN creator_warned_at BIGINT;
