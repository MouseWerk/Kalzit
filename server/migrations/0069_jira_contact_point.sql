-- The Jira contact point (board Jira, frames 8 to 10, D13 to D22): which issue Kalzit opened for
-- which group or direct rule. One row per contact point and fingerprint, the newest issue; a
-- group that fires again after its issue was closed gets a new issue, which replaces the row and
-- names the old one. The fingerprint is also set as the label `kalzit-<fingerprint>` on the issue,
-- so Kalzit finds its issue again after an interrupted delivery or a restored backup.
CREATE TABLE alert_jira_issues (
    contact_point_id  TEXT NOT NULL REFERENCES alert_contact_points (id) ON DELETE CASCADE,
    fingerprint       TEXT NOT NULL,
    issue_id          TEXT NOT NULL,
    issue_key         TEXT NOT NULL,
    created_at        BIGINT NOT NULL,
    PRIMARY KEY (contact_point_id, fingerprint)
);

-- A delivery to Jira: the issue it created or commented on, its address in Jira, and what the
-- delivery noted besides its result (`jira.transition_failed`). Shown only to people who may read
-- or query the rule's data source (D22).
ALTER TABLE alert_history ADD COLUMN issue_key TEXT;
ALTER TABLE alert_history ADD COLUMN issue_url TEXT;
ALTER TABLE alert_history ADD COLUMN note TEXT;

-- What a delivery is about, for contact points that keep one thing per group or direct rule (Jira):
-- the fingerprint of its message. A Jira contact point sends one delivery per fingerprint at a
-- time, oldest first, so two attempts never both create an issue and a resolve never overtakes
-- the firing it resolves.
ALTER TABLE alert_deliveries ADD COLUMN subject TEXT;
CREATE INDEX alert_deliveries_subject ON alert_deliveries (contact_point_id, subject, done_at);
