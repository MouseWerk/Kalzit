-- The `uid` the imported Grafana file had, kept even when the import could not keep it for
-- `/d/<uid>` (`source_uid` stays empty then): a replacement takes only a file with the same uid
-- (docs/api/provisioning.md, "Importing again"). Earlier imports start with their kept uid.

ALTER TABLE dashboard_import_reports ADD COLUMN file_uid TEXT;
UPDATE dashboard_import_reports SET file_uid = source_uid;
CREATE INDEX dashboard_import_reports_file_uid ON dashboard_import_reports (org_id, file_uid);
