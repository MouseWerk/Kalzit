-- The `uid` the imported Grafana file had, kept even when the import could not keep it for
-- `/d/<uid>` (`source_uid` stays empty then): a replacement takes only a file with the same uid
-- (docs/api/provisioning.md, "Importing again"). `file_uid_known` is 1 when `file_uid` is the
-- file's uid (empty for a file without one) and 0 for an import from before it was kept whose
-- uid is not known: those are replaced by naming them, as before.
--
-- Earlier imports start with their kept uid; the server fills in the uid of those that could
-- not keep it from their report's `uid_not_kept` note at startup.

ALTER TABLE dashboard_import_reports ADD COLUMN file_uid TEXT;
ALTER TABLE dashboard_import_reports ADD COLUMN file_uid_known BIGINT NOT NULL DEFAULT 0;
UPDATE dashboard_import_reports SET file_uid = source_uid, file_uid_known = 1 WHERE source_uid IS NOT NULL;
CREATE INDEX dashboard_import_reports_file_uid ON dashboard_import_reports (org_id, file_uid);
