-- Where a collection is listed on /launchpad, chosen in /admin. "Sold out" is
-- never stored: it comes from the contract's own supply.
ALTER TABLE launchpad_collections ADD COLUMN status TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming', 'open'));

-- Collections that are already deployed keep minting as they did before.
UPDATE launchpad_collections SET status = 'open' WHERE contract_address IS NOT NULL;
