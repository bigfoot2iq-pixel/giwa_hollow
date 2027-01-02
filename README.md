# GIWA ARIWA

A dApp on **GIWA Sepolia** (OP Stack L2): a gas faucet hub, an ARIWA ERC-20, an AMM ARIWA/ETH **swap pool**, platform **raffles**, and a pay-to-play **game** with a leaderboard.

Built with Next.js (App Router), wagmi + viem + RainbowKit, Cloudflare Workers (D1 + R2), and Hardhat/Solidity contracts.

## Network — GIWA Sepolia

| | |
|---|---|
| Chain ID | `91342` |
| RPC | `https://sepolia-rpc.giwa.io` |
| Explorer | `https://sepolia-explorer.giwa.io` |
| Native token | ETH |
| Settlement (L1) | Ethereum Sepolia |
| Stack | OP Stack |

Gas faucets: [faucet.giwa.io](https://faucet.giwa.io) (0.005 ETH/24h) · [Nodit](https://faucet.lambda256.io/giwa-sepolia) (0.01 ETH/24h). Surfaced in-app at `/faucet`.

## Stack

- **Frontend**: Next.js 16 (App Router), React, Tailwind CSS v4, framer-motion
- **Web3**: wagmi, viem, RainbowKit, WalletConnect
- **Backend**: Next.js API routes on Cloudflare Workers, D1 (SQLite database `ariwa`), R2 (files)
- **Contracts**: Solidity (OpenZeppelin), Hardhat, TypeChain

## Quick start

```bash
npm install
cp .env.example .env.local   # then fill in values (see below)
npm run dev                  # http://localhost:3000
```

Full deploy walkthrough (database + contract deploys) → **[SETUP_GIWA.md](./SETUP_GIWA.md)**.

## Environment

Copy `.env.example` → `.env.local` and fill in:

| Var | What |
|---|---|
| `NEXT_PUBLIC_CHAIN_ID` / `NEXT_PUBLIC_RPC_URL` / `NEXT_PUBLIC_EXPLORER_URL` | GIWA Sepolia network params |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | WalletConnect / Reown project id |
| `NEXT_PUBLIC_ADMIN_WALLET` | Admin wallet — gates `/admin`, owns contracts |
| `WATCHDOG_ADDRESS` | Ends raffles / picks winners |
| `DEPLOYER_PRIVATE_KEY` | Funded GIWA Sepolia key for contract deploys |
| `NEXT_PUBLIC_HOLLOW_TOKEN_ADDRESS` | ARIWA ERC-20 (set after deploy) |
| `NEXT_PUBLIC_RAFFLES_CONTRACT_ADDRESS` | Raffles contract (set after deploy) |
| `NEXT_PUBLIC_GAME_CONTRACT_ADDRESS` | Game contract (set after deploy) |
| `NEXT_PUBLIC_LAUNCHPAD_NFT_ADDRESS` | Launchpad AriwaNFT (ERC721A, set after deploy) |
| `NEXT_PUBLIC_SWAP_POOL_ADDRESS` | Constant-product ARIWA/ETH AMM pool (set after deploy) |
| `NEXT_PUBLIC_MARKETPLACE_ADDRESS` / `NEXT_PUBLIC_MARKETPLACE_DEPLOY_BLOCK` | AriwaMarketplace and its deploy block (set after deploy) |
| `MARKETPLACE_FEE_BPS` / `MARKETPLACE_FEE_RECIPIENT` / `MARKETPLACE_OWNER` / `MARKETPLACE_ARIWA_ROYALTY_*` | Marketplace deploy inputs (fee 2.5% by default) |
| `NEXT_PUBLIC_IPFS_GATEWAY` | Optional public IPFS gateway for NFT art/metadata |
| `SWAP_POOL_TOKENS_PER_ETH` / `SWAP_POOL_ETH_FUNDING` / `SWAP_POOL_TOKEN_FUNDING` / `SWAP_POOL_FEE_BPS` | Swap pool deploy inputs: opening price, seed liquidity, swap fee |
| `ETHEREUM_RPC_URL` / `BNB_RPC_URL` / `BASE_RPC_URL` / `INK_RPC_URL` | Optional RPC overrides for the launchpad holder check |
| `NEXT_PUBLIC_FALLBACK_RPC_URL` / `GIWA_FALLBACK_RPC_URL` | Optional browser/server fallback RPCs; both default to Pocket Network's public GIWA Sepolia endpoint |
| `LAUNCHPAD_COLLECTION` / `LAUNCHPAD_ART_SUPPLY` | Launchpad R2 collection slug + expected token count |
| `UPLOAD_TOKEN_SECRET` | HMAC secret for admin launchpad upload sessions (server-only) |
| `LAUNCHPAD_BASE_URI` | Metadata base the contract appends `${tokenId}.json` to; the live ARIWA value is the direct Pinata gateway |
| `LAUNCHPAD_METADATA_CID` / `LAUNCHPAD_IMAGE_CID` / `PINATA_GATEWAY_URL` | Live Pinata CIDs and gateway, also used by the optional app proxy |
| `LAUNCHPAD_PERMIT_SIGNER_PRIVATE_KEY` | Server-only key that signs the one-mint-per-user EIP-712 permit (its address must be the contract's `trustedSigner`) |
| `LAUNCHPAD_IP_HASH_SECRET` | Stable server-only secret used to hash visitor IPs before they are recorded on-chain; changing it resets the per-network limit |
| `CRON_SECRET` | Auth for `/api/cron` |

The live ARIWA ERC-721 points directly at Pinata
(`https://gateway.pinata.cloud/ipfs/bafybeiaur…/`), so the NFT does not depend
on the app proxy or the Cloudflare WAF. The public `/api/launchpad/metadata`
and `/api/launchpad/image` proxy routes and the admin uploader have been
removed from the app. The private `ariwa-nft` R2 bucket and backend code remain
in the repo for a future deliberate re-enable. See
**[SETUP_GIWA.md](./SETUP_GIWA.md#5-launchpad-artwork-storage)**.

## Pages

| Route | What |
|---|---|
| `/faucet` | Links to GIWA + Nodit faucets, add-network button, chain params |
| `/trade` | Buy/sell ARIWA against the live AMM pool |
| `/marketplace` | NFT marketplace: explore collections, recent activity |
| `/marketplace/activity` | Sales, listings and offers across every collection |
| `/marketplace/[slug]` | Collection: items (traits, price, currency filters, sweep), offers, activity |
| `/marketplace/[slug]/[tokenId]` | Item: buy, cart, offers, list/edit/cancel, transfer, history |
| `/profile` | Balances plus marketplace: collected (bulk list), listings, offers made/received, activity, proceeds. `?address=` opens another collector |
| `/marketplace/request` | Creators request a listing for an existing ERC-721 (admin approves) |
| `/launchpad` | Launchpad collections in Open, Upcoming, Sold out and Ended tabs, starting on Open when anything is open (status is set in `/admin`; sold out and ended are read from the contract) |
| `/launchpad/ariwa` | Mint ARIWA's own collection (holder-gated, one NFT per user) |
| `/launchpad/<slug>` | Mint page of a collection added from `/admin` |
| `/create` | Community form to request a collection launch, with a tab to the creator's own collections |
| `/create/collection` | Creators with access sign in with their wallet, fill in their collection and submit it for review |
| `/raffles` | Platform raffles created by the admin (maintenance until toggled) |
| `/leaderboard` | Community and token-holder rankings |
| `/admin` | Admin-only: launchpad collections and requests (default tab), raffles |

## NFT marketplace

`AriwaMarketplace.sol` (GIWA Sepolia `0x8874c7aAb39f4c06C9B5C6489341B52BBF988058`, verified):

- **Curated collections** — only collections the owner launches can trade. Creators
  submit `/marketplace/request`; the request lands in the database and the admin reviews it
  in **Admin → Marketplace**, then **Approve & launch** calls `addCollection` with the
  creator earnings and the page metadata (name, slug, images, links), stored on-chain.
  Collections can be edited or paused from the same tab.
- **Listings** are non-custodial (the NFT stays in the seller's wallet; the seller approves
  the marketplace once per collection). Sellers choose **ETH or ARIWA** per listing.
  Bulk listing (`createListings`), cancel, re-list to edit.
- **Buying**: single `buy`, or the cart (`buyBatch`) which mixes ETH and ARIWA listings
  and skips anything sold in the meantime, refunding unspent ETH. "Sweep floor" fills the
  cart with the cheapest listings.
- **Offers** are escrowed in ETH or ARIWA: item offers and collection offers (quantity
  1–100). Owners accept from the item page or their account; bidders cancel to refund,
  and anyone can refund an expired offer.
- **Payouts**: platform fee (default 2.5%, max 10%) → fee recipient, creator earnings
  (max 10%) → royalty receiver, rest → seller. Refused ETH payouts are credited and
  withdrawn from the profile page.
- Owner controls: fee, accepted currencies, pause. The owner can never move escrow.

Data is read in the browser straight from GIWA (contract views + Blockscout's indexed
log API for activity), or, with the indexer on, from shared snapshots (see
[Indexer and snapshots](#indexer-and-snapshots)). Neither adds Worker API traffic; the request
form and wallet points do. Until the database migrations have run, the form and
admin inbox show a "not set up" state.

- **Wallet points** — `/marketplace` and profiles show each wallet's combined points, and
  `/leaderboard` ranks wallets by that total by default (the ARIWA Token tab keeps the
  token-holder table). Points are an off-chain wallet ledger (not an on-chain token):
  activity on the **ARIWA collection** and **ARIWA token buy/sell trades** credits the
  separate `ariwa` pool, and activity on **all other launched collections** credits the
  shared `other` pool; user-facing balances and the leaderboard sum both pools into one
  total. Each pool has its own admin-controlled rolling interval in hours
  (`window_hours`), and one rule per activity (buy, sell, buy ARIWA token, sell ARIWA token,
  listing, item offer, collection offer, transfer, mint) with a points amount. ARIWA token
  rules can only belong to the `ariwa` pool. Within its interval a wallet earns each
  activity rule once; extra activity for that rule in the interval is not awarded again,
  and activity older than the interval is ignored. Offers and listings are awarded by the
  indexer only, once they have been open for an hour or were accepted or sold
  (`POINTS_HOLD_SECONDS`); offers below 10% of the floor in their currency earn nothing
  (`POINTS_MIN_OFFER_PERCENT`, both in `lib/marketplace/snapshot.ts`). The migration seeds starter test rules
  of 200 points per buy and 100 per sell in both pools. The server scans marketplace,
  collection and swap-pool logs inside each interval and inserts each log
  (`txHash:logIndex`) once, so a sale's settlement transfer is not double-counted as a
  transfer. Configure intervals/rules and force a sync in
  **Admin → Marketplace → Marketplace points**; Recent awards shows the 10 latest entries
  and loads 10 older ones at a time.

### Indexer and snapshots

By default every visitor's browser reads the chain itself. With the indexer on, one Durable
Object reads new blocks for everybody and writes small JSON files to the public `ariwa-media`
bucket (`market/v1/*`). Browsers load those from the media domain, which does not run the
Worker. The file format is `lib/marketplace/snapshot.ts`; the reader is
`lib/marketplace/snapshot-client.ts`.

- Buying, accepting offers and item pages still read live contract state, and every
  transaction is simulated before the wallet opens.
- After your own transaction the affected data is read from the chain until the snapshots
  include that block (90 s at most). 24h volume and wallet points catch up a little later.
- If the snapshots stop updating for 3 to 5 minutes, browsers go back to reading the chain,
  at a slower poll.

| Var | What |
|---|---|
| `MARKET_INDEXER_ENABLED` | Worker variable. `1` when the indexer owns points: page views stop triggering log scans |
| `NEXT_PUBLIC_MARKET_SNAPSHOTS` | Build-time. `1` makes browsers read the snapshots (needs `NEXT_PUBLIC_MEDIA_URL`) |

**Turn it on in this order.** The media domain caches a 404 for four hours, so nothing may ask
for a snapshot before it exists:

1. Apply the database migrations: `npm run db:migrate`.
2. Deploy the new app code with both variables unset. The Worker's cron trigger starts the
   indexer within five minutes of that deploy; nothing else has to be started. It replays the
   marketplace's history first (about ten minutes) and publishes nothing until it is done.
3. Watch it with `npx wrangler tail giwa-hollow`; its messages start with `[market-indexer]`.
   Repeated "exceeded CPU" errors mean the plan's CPU limit is too low for it: stop here, the
   site keeps working as before.
4. Wait until the snapshots are live. Always check with a cache-busting query, never the plain
   URL, and check `points.json` as well as `market.json`:
   `curl -s "https://<media domain>/market/v1/market.json?check=$(date +%s)" | head -c 80`.
   `generatedAt` must be within the last minute and keep moving.
5. Set `MARKET_INDEXER_ENABLED=1` and `NEXT_PUBLIC_MARKET_SNAPSHOTS=1`, rebuild and deploy.

To go back, unset both and redeploy.

**Static collection assets** (trait filters, rarity, instant thumbnails):

```bash
node scripts/build-marketplace-assets.mjs --slug ariwa   --metadata https://gateway.pinata.cloud/ipfs/<metadataCid>/ --start 1 --count 2222
```

writes `public/marketplace/<slug>/manifest.json` and `thumbs/<id>.webp` (resumable;
public IPFS gateways rate-limit, so it may need several runs). Collections without a
manifest still work: metadata comes from `tokenURI` and token ids from mint logs.

**Local end-to-end rig** (mock wallet, no extension popups):

```bash
E2E_PRIVATE_KEYS=<k1,k2,k3,k4> npx hardhat node                     # terminal 1
E2E_PRIVATE_KEYS=<same> npx hardhat run scripts/e2e/setup-local.ts --network localhost
set -a; . scripts/e2e/.env.e2e; set +a; npx next dev -p 3100       # terminal 2
```

`scripts/e2e/launchpad-flow.mjs` clicks a whole creator launch through this rig: request, access, form,
review, deployment, mints, platform fee and withdrawals. Its header lists what it needs; the creator
wallet must not have access yet, so start from a fresh rig or remove its `launchpad_submissions` rows.

A switcher (admin / seller / buyer / bidder) appears bottom-left. `NEXT_PUBLIC_E2E_WALLET`
must never be set for a deploy.

## Database

The app's tables live in their own Cloudflare D1 database, `ariwa`, bound to the Worker as `DB`.
`lib/db/client.ts` is a small query builder in the style of supabase-js; multi-step operations are
in `lib/db/operations.ts` and `lib/db/points.ts`.

| Command | What |
|---|---|
| `npm run db:migrate:local` | Create or update the local database that `npm run dev` uses |
| `npm run db:migrate` | Apply `migrations/` to production (before deploying code that needs them) |
| `npx wrangler d1 execute ariwa --remote --command "SELECT ..."` | Query production |

`npm run dev` never touches production data. On the free plan D1 allows 5 million rows read and
100,000 rows written a day, shared by every database on the account; when a limit is hit, queries
fail until midnight UTC. `wrangler d1 time-travel` restores an earlier state (7 days on the free plan).

**Moving from Supabase.** The app used Supabase until December 2026. `scripts/import-supabase.mts`
copied its tables over, and `supabase/migrations/` is the old schema, kept for reference only.

## Contracts

`contracts/` - `AriwaMarketplace.sol` (NFT marketplace), `AriwaToken.sol` (claim ERC-20, 12h cooldown), `AriwaSwapPool.sol` (constant-product ARIWA/ETH AMM), `AriwaRaffles.sol`, `AriwaNFT.sol` (ARIWA's own ERC721A drop), `LaunchpadCollection.sol` (one per launchpad collection, deployed from `/admin`), `TheAriwaGame.sol`, `StakingRewards.sol`.

```bash
npx hardhat compile
npx hardhat test
npx hardhat run scripts/deploy-ariwa-token.ts   --network giwaSepolia
npx hardhat run scripts/deploy-swap-pool.ts     --network giwaSepolia
npx hardhat run scripts/deploy-raffles.ts       --network giwaSepolia
npx hardhat run scripts/deploy-game.ts          --network giwaSepolia
npx hardhat run scripts/deploy-launchpad-nft.ts --network giwaSepolia
npx hardhat run scripts/deploy-marketplace.ts   --network giwaSepolia
```

## Scripts

| Command | What |
|---|---|
| `npm run dev` | Dev server |
| `npm run build` | Production build |
| `npm run start` | Serve production build |
| `npm run lint` | ESLint |
| `npm test` | Node test runner (`app/**/*.test.ts`) |

## Notes

- **Faucet is link-only** — no server drip wallet; points at official GIWA/Nodit faucets.
- **Swap pool** — `/trade` reads live reserves and price samples from `AriwaSwapPool`, a constant-product (x × y = k) AMM. The deploy script seeds liquidity at an opening price (default 10,000 ARIWA per ETH) and sets a 0.30% swap fee; override with the `SWAP_POOL_*` vars. The owner can change the fee (capped at 5%), pause trading, or withdraw reserves. Top up with `addLiquidity(tokenAmount)` (approve ARIWA first) or a plain ETH transfer.
- **Launchpad holder gate** - ARIWA's own mint can require a minimum native balance on Ethereum, Base, Ink and/or BNB Chain. The rule is the JSON in the config row `launchpad_holder_requirements` (`[]` = no requirement); it has no form in `/admin`. The check runs server-side against public RPCs (override with `ETHEREUM_RPC_URL`, `BNB_RPC_URL`, `BASE_RPC_URL`, `INK_RPC_URL`). The holder rule is a UI/API gate; the NFT contract enforces the public phase, price, immutable 2,222 supply, per-wallet cap and the one-mint-per-user permit on-chain.
- **Launchpad collections** - the Launchpad tab of `/admin` creates a collection: name, description, links, cover art, up to four artwork pictures for the mint tab (uploaded to `launchpad/` in the media bucket, or taken from an NFT by its number; without any it shows the cover), IPFS metadata folder, supply, and up to three phases (OG, waitlist, public). "Deploy and publish" uploads the wallet lists, deploys `LaunchpadCollection.sol` from the connected wallet (the marketplace's owner becomes the contract owner) and opens `/launchpad/<slug>`. Phases run back to back on the chain's clock, so no transaction is needed when one ends. OG and waitlist are Merkle allowlists; the proofs live in D1 (`launchpad_allowlist`) under the root the contract stores. After changing the contract, run `npx hardhat compile && node scripts/gen-abis.mjs` to refresh the ABI and the bytecode the dashboard deploys.
- **Creator submissions** - in the Launchpad tab of `/admin`, "Give access" lets a wallet submit one collection (from its public request, which prefills the form, or by pasting the address). The creator signs in at `/create/collection`, fills in everything the contract needs and picks when it goes live: at least 12 hours after submitting (`REVIEW_HOURS` in `lib/launchpad/submissions.ts`), checked by the server. The admin opens the submission already filled in and either deploys it or sends it back with a note. Until the creator opens the change (access given, sent back or launched), Create in the header shows a red count and leads to that page (`seen_status`, migration 0006). Submitted collections have `auto_open` set: they are listed as Upcoming and turn Open when the contract's first phase starts. Without a schedule they stay Upcoming. The creator's wallet owns the contract (the admin only pays the deployment gas), so they manage the schedule, supply, art and earnings at `/create/collection`; the admin keeps the page details, status and visibility.
- **Platform fee** - each launchpad collection can keep a share of paid mints for the platform: 10% by default, which is also the most the contract allows. The admin sets it when deploying and can change it, turn it off and collect it later in the collection's Earnings tab. The marketplace's owner at deployment is the contract's `platform`; only that wallet controls the fee, and the owner cannot withdraw it. A change only affects later mints. Collections deployed before the fee existed cannot charge one.
- **AriwaNFT** — the launchpad collection mirrors the Elyziuma contract: ERC721A, `MAX_SUPPLY = 2222`, `maxPerWallet` starts at 1, `publicMintOpen` is an owner switch, and mint proceeds sit in the contract until the owner withdraws. Public mints also carry an EIP-712 permit: `/api/launchpad/mint-permit` signs the visitor's salted IP hash (bound to their wallet), and the contract records the hash in `usedIpHashes`, so a second mint from the same user is rejected even from another wallet. The collection is sold out, so the Launchpad tab of `/admin` only shows its state and lets the owner withdraw the proceeds; other owner functions are called on the contract directly.
- **Raffles maintenance** — `/raffles` defaults to a maintenance screen. Toggle it live from Admin → Raffles.
- Token ticker is **ARIWA**. Some internal names (`litvm_raffle_*` DB tables, `NEXT_PUBLIC_HOLLOW_TOKEN_ADDRESS`) kept from the source app to avoid churn.
