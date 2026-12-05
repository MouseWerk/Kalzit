-- Technical accounts (RG-41, board Access084, frames 7 and 8): a flag on an account that keeps it
-- out of person pickers and out of member lists for those who do not manage members.
ALTER TABLE users ADD COLUMN technical BIGINT NOT NULL DEFAULT 0;

-- A new address for an account, asked for by a server admin (RG-15, board Access084, frame 9):
-- the person confirms it through a link to the new address (24 hours, single use) while signed
-- in; until then the old address stays. One pending change per account.
CREATE TABLE email_changes (
    token_hash    TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    new_email     TEXT NOT NULL,
    old_email     TEXT NOT NULL,
    requested_by  TEXT REFERENCES users (id) ON DELETE SET NULL,
    created_at    BIGINT NOT NULL,
    expires_at    BIGINT NOT NULL,
    used_at       BIGINT
);

CREATE INDEX email_changes_user ON email_changes (user_id);
