-- A team's settings (board Access084, frame 11, "Einstellungen"; RG-42): a contact address that
-- contact points suggest, and the start dashboard and time zone for members without their own.
ALTER TABLE teams ADD COLUMN contact_email TEXT;
ALTER TABLE teams ADD COLUMN start_dashboard_id TEXT;
ALTER TABLE teams ADD COLUMN time_zone TEXT;
