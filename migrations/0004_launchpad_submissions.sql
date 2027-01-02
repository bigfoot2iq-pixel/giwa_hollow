-- Creators fill in their own collection; the admin reviews and deploys it.

-- When 1, an "upcoming" collection is listed as open as soon as the first phase
-- of its contract's schedule starts. Off for collections managed by hand.
ALTER TABLE launchpad_collections ADD COLUMN auto_open INTEGER NOT NULL DEFAULT 0 CHECK (auto_open IN (0, 1));

-- One row per collection a wallet may submit. The row itself is the access.
CREATE TABLE launchpad_submissions (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  -- Lower case.
  wallet TEXT NOT NULL,
  -- The public request this access came from, if any.
  request_id TEXT UNIQUE REFERENCES litvm_launchpad_requests (id) ON DELETE SET NULL,
  -- Set once the admin starts deploying it.
  collection_id TEXT UNIQUE REFERENCES launchpad_collections (id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'submitted', 'changes', 'launched')),
  -- Copied out of the form so lists do not have to load it.
  name TEXT,
  -- The filled-in form as JSON (SubmissionForm in lib/launchpad/submissions.ts).
  form TEXT,
  -- When the creator wants minting to open. Null = no date yet.
  live_at TEXT,
  submitted_at TEXT,
  -- What the creator has to change, shown to them.
  admin_note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z')
);
CREATE INDEX launchpad_submissions_wallet_idx ON launchpad_submissions (wallet);
