-- Who added a team member by hand, for the "Herkunft" column of a team's members (board
-- Access084, frame 11). Empty for rows a group made, rows from before this column and people
-- who were deleted since.
ALTER TABLE team_members ADD COLUMN added_by TEXT REFERENCES users (id) ON DELETE SET NULL;
