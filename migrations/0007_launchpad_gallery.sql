-- Up to three pictures for the artwork frame next to the mint panel, set in
-- /admin. Without any, the frame shows the cover (image_url).
ALTER TABLE launchpad_collections ADD COLUMN gallery_1_url TEXT;
ALTER TABLE launchpad_collections ADD COLUMN gallery_2_url TEXT;
ALTER TABLE launchpad_collections ADD COLUMN gallery_3_url TEXT;
