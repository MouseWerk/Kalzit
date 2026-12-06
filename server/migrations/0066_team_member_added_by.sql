-- Where a team member comes from, for the "Herkunft" column of a team's members (board
-- Access084, frame 11): `added_via` is `hand`, `group` (a provider's group or a SCIM directory,
-- through a group mapping or team sync) or `invitation`; `added_by` who added them by hand or
-- invited them. `added_by` is empty for rows a group made, rows from before this column and
-- people who were deleted since.
ALTER TABLE team_members ADD COLUMN added_by TEXT REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE team_members ADD COLUMN added_via TEXT NOT NULL DEFAULT 'hand';

-- Rows a group keeps, and rows a group made at the sign-in it first led the person there.
UPDATE team_members SET added_via = 'group'
WHERE EXISTS (SELECT 1 FROM sso_managed s WHERE s.team_id = team_members.team_id
              AND s.user_id = team_members.user_id)
   OR EXISTS (SELECT 1 FROM scim_managed c WHERE c.team_id = team_members.team_id
              AND c.user_id = team_members.user_id)
   OR EXISTS (SELECT 1 FROM membership_groups g WHERE g.team_id = team_members.team_id
              AND g.user_id = team_members.user_id AND g.since = team_members.created_at);
