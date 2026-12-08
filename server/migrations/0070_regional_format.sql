-- Regional format of dates and times (owner decision 2026-12-05), apart from the UI language:
-- `iso`, `de`, `en-GB` or `en-US`. NULL follows the organization's default
-- (`appearance.regional_format`), whose own default is the browser's format.

ALTER TABLE user_preferences ADD COLUMN regional_format TEXT;
