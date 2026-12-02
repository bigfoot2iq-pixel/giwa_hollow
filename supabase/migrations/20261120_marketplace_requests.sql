-- Migration: 20261120_marketplace_requests.sql
-- Inbox for creators asking to list an existing ERC-721 collection on the
-- ARIWA marketplace. Nothing here launches a collection: the admin reviews the
-- request in /admin (Marketplace tab) and launches it on-chain with
-- AriwaMarketplace.addCollection, then the request is marked "launched".
--
-- Run in the Supabase SQL editor after deploying the API routes.

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS marketplace_collection_requests (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  contract_address VARCHAR(42) NOT NULL,
  collection_name VARCHAR(120) NOT NULL,
  slug VARCHAR(64),
  description TEXT NOT NULL,
  logo_url TEXT,
  banner_url TEXT,
  website_url TEXT,
  x_url TEXT,
  discord_url TEXT,
  telegram_url TEXT,
  royalty_bps INTEGER NOT NULL DEFAULT 0 CHECK (royalty_bps BETWEEN 0 AND 1000),
  royalty_receiver VARCHAR(42),
  creator_wallet VARCHAR(42),
  contact_email VARCHAR(320),
  contact_x VARCHAR(100),
  notes TEXT,
  -- Snapshot of what the contract reported when the request was verified.
  onchain_name TEXT,
  onchain_symbol TEXT,
  onchain_supply TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'reviewing', 'approved', 'rejected', 'launched')),
  admin_notes TEXT,
  launch_tx VARCHAR(66),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT marketplace_collection_requests_contact
    CHECK (contact_email IS NOT NULL OR contact_x IS NOT NULL),
  CONSTRAINT marketplace_collection_requests_royalty_receiver
    CHECK (royalty_bps = 0 OR royalty_receiver IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS marketplace_collection_requests_status_created_idx
  ON marketplace_collection_requests (status, created_at DESC);

CREATE INDEX IF NOT EXISTS marketplace_collection_requests_wallet_idx
  ON marketplace_collection_requests (lower(creator_wallet));

-- One open request per contract; a rejected or launched contract can be
-- requested again.
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_collection_requests_open_contract_idx
  ON marketplace_collection_requests (lower(contract_address))
  WHERE status IN ('pending', 'reviewing', 'approved');

-- Only server routes (service role) read or write requests: they hold contact
-- details.
ALTER TABLE marketplace_collection_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE marketplace_collection_requests FROM anon, authenticated;
GRANT ALL ON TABLE marketplace_collection_requests TO service_role;
