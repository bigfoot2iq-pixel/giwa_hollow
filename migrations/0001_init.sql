-- ARIWA database schema (Cloudflare D1 / SQLite).
--
-- Apply with `npm run db:migrate` (production) or `npm run db:migrate:local`.
--
-- Conventions, relied on by lib/db:
--   * ids are lower-case uuid text, booleans are 0/1 integers;
--   * timestamps are UTC text with exactly six fractional digits
--     (2026-12-23T11:00:00.000000Z), so comparing text compares time;
--   * wallets are lower case, except litvm_raffle_game_users (checksummed).
-- Every index costs a written row per insert (the free plan has 100k a day), so
-- only columns the app looks up are indexed.

-- ─── Raffles ──────────────────────────────────────────────────────────
CREATE TABLE litvm_raffle_raffles (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  chain_raffle_id INTEGER UNIQUE,
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  image_url TEXT,
  tokens_required INTEGER NOT NULL CHECK (tokens_required > 0),
  max_entries_per_user INTEGER NOT NULL CHECK (max_entries_per_user > 0),
  max_participants INTEGER NOT NULL CHECK (max_participants > 0),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  tx_hash TEXT,
  -- Last chain<->DB entry reconciliation, and the highest block it covered.
  entries_synced_at TEXT,
  entries_synced_block INTEGER,
  -- Display-only overrides for raffles whose entry rows were pruned.
  participants_display INTEGER,
  entries_display INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  CHECK (end_date > start_date)
);

CREATE TABLE litvm_raffle_prizes (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  raffle_id TEXT NOT NULL REFERENCES litvm_raffle_raffles(id) ON DELETE CASCADE,
  prize_type TEXT NOT NULL CHECK (prize_type IN ('erc20', 'erc721', 'erc6220')),
  prize_token_address TEXT NOT NULL,
  prize_amount TEXT,
  prize_token_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  CHECK (
    (prize_type = 'erc20' AND prize_amount IS NOT NULL AND prize_token_id IS NULL) OR
    (prize_type IN ('erc721', 'erc6220') AND prize_token_id IS NOT NULL AND prize_amount IS NULL)
  )
);
CREATE INDEX litvm_raffle_prizes_raffle_idx ON litvm_raffle_prizes (raffle_id);

CREATE TABLE litvm_raffle_entries (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  raffle_id TEXT NOT NULL REFERENCES litvm_raffle_raffles(id) ON DELETE CASCADE,
  wallet_address TEXT NOT NULL,
  tokens_spent INTEGER NOT NULL CHECK (tokens_spent > 0),
  entry_count INTEGER NOT NULL CHECK (entry_count > 0),
  tx_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  UNIQUE (raffle_id, wallet_address)
);
CREATE INDEX litvm_raffle_entries_wallet_idx ON litvm_raffle_entries (wallet_address);

CREATE TABLE litvm_raffle_winners (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  raffle_id TEXT NOT NULL REFERENCES litvm_raffle_raffles(id) ON DELETE CASCADE,
  wallet_address TEXT NOT NULL,
  prize_amount TEXT,
  prize_token_id TEXT,
  distribution_tx_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z')
);
CREATE INDEX litvm_raffle_winners_raffle_idx ON litvm_raffle_winners (raffle_id);
CREATE INDEX litvm_raffle_winners_wallet_idx ON litvm_raffle_winners (wallet_address);

CREATE TABLE litvm_raffle_transactions (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  wallet_address TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('token_purchase', 'raffle_entry', 'prize_distribution')),
  amount TEXT NOT NULL,
  tx_hash TEXT NOT NULL UNIQUE,
  raffle_id TEXT REFERENCES litvm_raffle_raffles(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z')
);
CREATE INDEX litvm_raffle_transactions_wallet_idx ON litvm_raffle_transactions (wallet_address);

-- Keyed by wallet alone: nothing refers to the id.
CREATE TABLE litvm_raffle_users (
  wallet_address TEXT PRIMARY KEY NOT NULL,
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  total_entries INTEGER NOT NULL DEFAULT 0,
  total_wins INTEGER NOT NULL DEFAULT 0,
  id_waitlisted INTEGER DEFAULT 0,
  free_mint_reserved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z')
) WITHOUT ROWID;

CREATE TABLE litvm_raffle_admin (
  wallet_address TEXT PRIMARY KEY NOT NULL
) WITHOUT ROWID;

CREATE TABLE litvm_raffle_admin_logs (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  admin_wallet TEXT NOT NULL,
  action TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z')
);

CREATE TABLE litvm_raffle_config (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z')
) WITHOUT ROWID;

INSERT INTO litvm_raffle_config (key, value) VALUES
  ('waitlist_participants', '12847'),
  ('launchpad_holder_requirements', '[{"chain":"ethereum","minAmount":"0.001"},{"chain":"base","minAmount":"0.001"},{"chain":"ink","minAmount":"0.001"},{"chain":"bnb","minAmount":"0.003"}]');

-- ─── Game ─────────────────────────────────────────────────────────────
CREATE TABLE litvm_raffle_game_users (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  wallet_address TEXT NOT NULL UNIQUE CHECK (
    length(wallet_address) = 42 AND wallet_address GLOB '0x*' AND substr(wallet_address, 3) NOT GLOB '*[^0-9a-fA-F]*'
  ),
  wallet_type TEXT NOT NULL DEFAULT 'evm',
  username TEXT,
  is_registered INTEGER NOT NULL DEFAULT 0,
  is_whitelisted INTEGER NOT NULL DEFAULT 0,
  x_username TEXT,
  x_avatar_url TEXT,
  x_user_id TEXT,
  image_url TEXT,
  game_score INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z')
);
CREATE INDEX litvm_raffle_game_users_rank_idx
  ON litvm_raffle_game_users (game_score DESC, updated_at ASC) WHERE game_score > 0;

CREATE TABLE litvm_raffle_game_sessions (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  user_id TEXT NOT NULL REFERENCES litvm_raffle_game_users(id) ON DELETE CASCADE,
  tx_hash TEXT NOT NULL UNIQUE,
  status TEXT DEFAULT 'active' CHECK (status IN ('active', 'completed', 'expired')),
  final_score INTEGER,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  completed_at TEXT,
  expires_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+24 hours') || '000Z')
);
CREATE INDEX litvm_raffle_game_sessions_user_idx ON litvm_raffle_game_sessions (user_id, status);

-- ─── Launchpad requests ───────────────────────────────────────────────
CREATE TABLE litvm_launchpad_requests (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  collection_name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  description TEXT NOT NULL,
  chain TEXT NOT NULL DEFAULT 'giwa-sepolia',
  supply INTEGER NOT NULL CHECK (supply > 0),
  mint_price TEXT NOT NULL,
  launch_date TEXT NOT NULL,
  creator_wallet TEXT,
  contact_email TEXT,
  contact_x TEXT,
  website_url TEXT,
  x_url TEXT,
  discord_url TEXT,
  artwork_url TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'reviewing', 'approved', 'rejected', 'launched')),
  admin_notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  CHECK (contact_email IS NOT NULL OR contact_x IS NOT NULL)
);
CREATE INDEX litvm_launchpad_requests_created_idx ON litvm_launchpad_requests (created_at);

-- ─── Marketplace collection requests ──────────────────────────────────
CREATE TABLE marketplace_collection_requests (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  contract_address TEXT NOT NULL,
  collection_name TEXT NOT NULL,
  slug TEXT,
  description TEXT NOT NULL,
  logo_url TEXT,
  banner_url TEXT,
  website_url TEXT,
  x_url TEXT,
  discord_url TEXT,
  telegram_url TEXT,
  royalty_bps INTEGER NOT NULL DEFAULT 0 CHECK (royalty_bps BETWEEN 0 AND 1000),
  royalty_receiver TEXT,
  creator_wallet TEXT,
  contact_email TEXT,
  contact_x TEXT,
  notes TEXT,
  -- Snapshot of what the contract reported when the request was verified.
  onchain_name TEXT,
  onchain_symbol TEXT,
  onchain_supply TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'reviewing', 'approved', 'rejected', 'launched')),
  admin_notes TEXT,
  launch_tx TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  CHECK (contact_email IS NOT NULL OR contact_x IS NOT NULL),
  CHECK (royalty_bps = 0 OR royalty_receiver IS NOT NULL)
);
CREATE INDEX marketplace_collection_requests_created_idx ON marketplace_collection_requests (created_at);
CREATE INDEX marketplace_collection_requests_wallet_idx ON marketplace_collection_requests (creator_wallet);
-- One open request per contract; a rejected or launched one can be requested again.
CREATE UNIQUE INDEX marketplace_collection_requests_open_contract_idx
  ON marketplace_collection_requests (lower(contract_address))
  WHERE status IN ('pending', 'reviewing', 'approved');

-- ─── Marketplace points ───────────────────────────────────────────────
-- Two pools (scopes): ariwa (the ARIWA collection and token trades) and other
-- (every other collection). A wallet earns each activity rule once per interval
-- in a pool. Scoring lives in lib/db/points.ts.
CREATE TABLE marketplace_point_scopes (
  scope TEXT PRIMARY KEY NOT NULL CHECK (scope IN ('ariwa', 'other')),
  enabled INTEGER NOT NULL DEFAULT 1,
  window_hours INTEGER NOT NULL DEFAULT 24 CHECK (window_hours BETWEEN 1 AND 8760),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z')
) WITHOUT ROWID;

INSERT INTO marketplace_point_scopes (scope) VALUES ('ariwa'), ('other');

CREATE TABLE marketplace_point_rules (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  scope TEXT NOT NULL REFERENCES marketplace_point_scopes(scope) ON DELETE CASCADE,
  activity TEXT NOT NULL
    CHECK (activity IN ('sale', 'sell', 'token_buy', 'token_sell', 'listing', 'offer', 'collection_offer', 'transfer', 'mint')),
  points INTEGER NOT NULL CHECK (points BETWEEN 1 AND 1000000),
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  UNIQUE (scope, activity)
);

-- Starter rules; edit them in /admin (Marketplace tab).
INSERT INTO marketplace_point_rules (scope, activity, points) VALUES
  ('ariwa', 'sale', 200),
  ('ariwa', 'sell', 100),
  ('ariwa', 'token_buy', 200),
  ('ariwa', 'token_sell', 100),
  ('other', 'sale', 200),
  ('other', 'sell', 100);

-- Append-only ledger. event_key (tx hash : log index : activity) makes awarding
-- idempotent.
CREATE TABLE marketplace_point_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL UNIQUE,
  wallet TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('ariwa', 'other')),
  activity TEXT NOT NULL
    CHECK (activity IN ('sale', 'sell', 'token_buy', 'token_sell', 'listing', 'offer', 'collection_offer', 'transfer', 'mint')),
  collection TEXT NOT NULL,
  token_id TEXT,
  points INTEGER NOT NULL CHECK (points > 0),
  rule_id TEXT REFERENCES marketplace_point_rules(id) ON DELETE SET NULL,
  tx_hash TEXT NOT NULL,
  block_number INTEGER,
  event_timestamp TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z')
);
CREATE INDEX marketplace_point_events_wallet_idx ON marketplace_point_events (wallet, event_timestamp);
CREATE INDEX marketplace_point_events_interval_idx
  ON marketplace_point_events (wallet, scope, activity, event_timestamp);
CREATE INDEX marketplace_point_events_created_idx ON marketplace_point_events (created_at);

-- Running totals, so balances and the leaderboard never add up the ledger.
CREATE TABLE marketplace_point_totals (
  wallet TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('ariwa', 'other')),
  points INTEGER NOT NULL,
  events INTEGER NOT NULL,
  first_awarded_at TEXT NOT NULL,
  PRIMARY KEY (wallet, scope)
) WITHOUT ROWID;

-- Both scopes combined: what the leaderboard ranks by.
CREATE TABLE marketplace_point_wallets (
  wallet TEXT PRIMARY KEY NOT NULL,
  points INTEGER NOT NULL,
  events INTEGER NOT NULL,
  first_awarded_at TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX marketplace_point_wallets_rank_idx
  ON marketplace_point_wallets (points DESC, first_awarded_at ASC, wallet ASC);

-- Number of wallets: COUNT(*) would read every wallet on each leaderboard view.
CREATE TABLE marketplace_point_stats (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  wallets INTEGER NOT NULL DEFAULT 0
);
INSERT INTO marketplace_point_stats (id) VALUES (1);

-- Only inserts move the totals. Deleting old ledger rows therefore keeps the
-- points; to take points away, correct the totals tables as well.
CREATE TRIGGER marketplace_point_events_award AFTER INSERT ON marketplace_point_events
BEGIN
  INSERT INTO marketplace_point_totals (wallet, scope, points, events, first_awarded_at)
  VALUES (NEW.wallet, NEW.scope, NEW.points, 1, NEW.created_at)
  ON CONFLICT (wallet, scope) DO UPDATE SET
    points = points + excluded.points,
    events = events + 1,
    first_awarded_at = min(first_awarded_at, excluded.first_awarded_at);
  INSERT INTO marketplace_point_wallets (wallet, points, events, first_awarded_at)
  VALUES (NEW.wallet, NEW.points, 1, NEW.created_at)
  ON CONFLICT (wallet) DO UPDATE SET
    points = points + excluded.points,
    events = events + 1,
    first_awarded_at = min(first_awarded_at, excluded.first_awarded_at);
END;

CREATE TRIGGER marketplace_point_wallets_count AFTER INSERT ON marketplace_point_wallets
BEGIN
  UPDATE marketplace_point_stats SET wallets = wallets + 1 WHERE id = 1;
END;

CREATE VIEW marketplace_point_balances AS
SELECT wallet, scope, points, events FROM marketplace_point_totals;

CREATE TABLE marketplace_point_sync (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_synced_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z')
);
INSERT INTO marketplace_point_sync (id) VALUES (1);
