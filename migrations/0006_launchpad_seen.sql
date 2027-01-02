-- The status the creator last saw at /create/collection. When it differs from
-- `status`, the header shows them that something changed.
ALTER TABLE launchpad_submissions ADD COLUMN seen_status TEXT;
