-- Creators own their contract, so they can upload new wallet lists themselves.
-- The lists (Merkle roots) a creator started uploading, as a JSON array: they
-- can add wallets to these and to no other collection's list.
ALTER TABLE launchpad_submissions ADD COLUMN upload_roots TEXT NOT NULL DEFAULT '[]';
