-- Launchpad collections, managed from /admin and shown at /launchpad/<slug>.
--
-- Only presentation lives here. Supply, prices and the phase schedule are read
-- from each collection's own contract (contracts/LaunchpadCollection.sol).

CREATE TABLE launchpad_collections (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  description TEXT NOT NULL,
  -- Null while the collection is a draft whose contract is not deployed yet.
  contract_address TEXT UNIQUE,
  image_url TEXT NOT NULL,
  banner_url TEXT,
  website_url TEXT,
  x_url TEXT,
  discord_url TEXT,
  telegram_url TEXT,
  published INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z')
);

-- Allowlist proofs, keyed by the Merkle root the contract stores. A new list has
-- a new root, so uploading one never disturbs the list that is live.
CREATE TABLE launchpad_allowlist (
  root TEXT NOT NULL,
  wallet TEXT NOT NULL,
  -- The proof's hashes joined together, without 0x.
  proof TEXT NOT NULL,
  PRIMARY KEY (root, wallet)
) WITHOUT ROWID;
