"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "@/components/ui/link";
import { useAccount, useReadContract } from "wagmi";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import type { Address } from "viem";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Clock,
  Expand,
  HandCoins,
  Layers,
  Loader2,
  Send,
  Share2,
  ShoppingBag,
  Tag,
  TriangleAlert,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils/cn";
import { AriwaMarketplaceABI } from "@/lib/contracts/AriwaMarketplaceABI";
import { EXPLORER_URL, MARKETPLACE_ADDRESS, NATIVE_CURRENCY } from "@/lib/marketplace/config";
import {
  formatAmount,
  formatBps,
  formatTokenId,
  sameAddress,
  shortAddress,
  timeAgo,
  timeLeft,
} from "@/lib/marketplace/format";
import {
  currencyOf,
  toEthValue,
  useCurrencies,
  useMarketCollection,
  useMarketCollections,
  useNow,
} from "@/lib/marketplace/hooks/collections";
import {
  useCollectionListings,
  useCollectionOffers,
  useTokenListing,
  useTokenOffers,
} from "@/lib/marketplace/hooks/orders";
import {
  manifestTokenMeta,
  useCollectionManifest,
  useTokenMeta,
  useTokenOwner,
} from "@/lib/marketplace/hooks/tokens";
import { useTokenHistory } from "@/lib/marketplace/hooks/activity";
import { marketStep, useMarketSyncing, useTxFlow } from "@/lib/marketplace/hooks/flow";
import { useCart } from "@/lib/marketplace/cart";
import type { ActivityItem, CurrencyInfo, MarketCollection, MarketOffer } from "@/lib/marketplace/types";
import { ActivityTable } from "./ActivityTable";
import {
  AcceptOfferDialog,
  CheckoutDialog,
  ListDialog,
  OfferDialog,
  TransferDialog,
  toDialogItem,
  type DialogItem,
} from "./dialogs";
import { NftCard } from "./NftCard";
import { PointsReward } from "./PointsReward";
import { AddressLink, CopyButton, EmptyState, NftImage, PriceTag, Skeleton, Tabs, VerifiedBadge } from "./ui";

const MARKET = MARKETPLACE_ADDRESS as Address;

export function ItemView({ param, tokenParam }: { param: string; tokenParam: string }) {
  const { collection, isLoading, isError } = useMarketCollection(param);
  const tokenId = /^\d{1,78}$/.test(tokenParam) ? BigInt(tokenParam) : undefined;

  if (isLoading) {
    return (
      <div className="page-shell grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Skeleton className="aspect-square rounded-[30px]" />
        <div className="space-y-4">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-48 w-full rounded-[26px]" />
        </div>
      </div>
    );
  }
  if (isError || !collection || tokenId === undefined) {
    return (
      <div className="page-shell">
        <EmptyState
          title="Item not found"
          body="This item is not part of a collection on the ARIWA marketplace."
          action={<Link href="/marketplace" className="btn-ink h-11! px-5! text-[12px]!">Explore collections</Link>}
        />
      </div>
    );
  }
  return <ItemScreen collection={collection} tokenId={tokenId} />;
}

function ItemScreen({ collection, tokenId }: { collection: MarketCollection; tokenId: bigint }) {
  const { address } = useAccount();
  const { openConnectModal } = useConnectModal();
  const { registry } = useCurrencies();
  const { data: collections } = useMarketCollections();
  const manifestQuery = useCollectionManifest(collection);
  const { meta, isLoading: metaLoading } = useTokenMeta(collection, tokenId, manifestQuery.data, manifestQuery.isError);
  const owner = useTokenOwner(collection.address, tokenId);
  const listingQuery = useTokenListing(collection.address, tokenId);
  const tokenOffers = useTokenOffers(collection.address, tokenId);
  const collectionOffers = useCollectionOffers(collection.address);
  const history = useTokenHistory(collection.address, tokenId);
  const lastSaleRead = useReadContract({
    address: MARKET,
    abi: AriwaMarketplaceABI,
    functionName: "lastSale",
    args: [collection.address, tokenId],
    query: { refetchInterval: 30_000 },
  });
  const flow = useTxFlow();
  const syncing = useMarketSyncing();
  const now = useNow();
  const toggleCart = useCart((s) => s.toggle);

  const [dialog, setDialog] = useState<null | "buy" | "list" | "offer" | "transfer">(null);
  const [accepting, setAccepting] = useState<MarketOffer | null>(null);
  const [tab, setTab] = useState<"activity" | "offers">("activity");
  const [nearCollection, setNearCollection] = useState(false);
  const moreSentinelRef = useRef<HTMLDivElement>(null);
  // The whole collection's listing book is only needed for "More from" and
  // dialog floor hints; for busy collections it can be a big read, so wait
  // until the bottom of the item page approaches or a dialog asks for it.
  const collectionListings = useCollectionListings(collection.address, {
    enabled: nearCollection || tab === "offers" || dialog === "list" || dialog === "offer",
  });

  useEffect(() => {
    if (nearCollection) return;
    const el = moreSentinelRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      const timer = window.setTimeout(() => setNearCollection(true), 0);
      return () => window.clearTimeout(timer);
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNearCollection(true);
          observer.disconnect();
        }
      },
      { rootMargin: "700px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [nearCollection]);

  const ownerAddress = owner.data ?? undefined;
  const isOwner = sameAddress(ownerAddress, address);
  const rawListing = listingQuery.data ?? null;
  const listing = rawListing && rawListing.valid && sameAddress(rawListing.seller, ownerAddress) ? rawListing : null;
  const ownStaleListing = rawListing && !rawListing.valid && isOwner && sameAddress(rawListing.seller, address) ? rawListing : null;
  const inCart = useCart((s) => (listing ? s.items.some((i) => i.listingId === listing.id.toString()) : false));
  const name = meta?.name ?? `${collection.meta.name} #${formatTokenId(tokenId)}`;
  const dialogItem: DialogItem = { ...toDialogItem(collection, tokenId, meta), name };
  const floor = collectionListings.floor
    ? { price: collectionListings.floor.listing.price, currency: collectionListings.floor.listing.currency }
    : null;

  const offers = useMemo(() => {
    const list = [...tokenOffers.offers, ...collectionOffers.offers.filter((o) => !sameAddress(o.bidder, ownerAddress))];
    return list.sort((a, b) => {
      const va = toEthValue(a.price, a.currency, collectionListings.ethPerAriwa) ?? 0n;
      const vb = toEthValue(b.price, b.currency, collectionListings.ethPerAriwa) ?? 0n;
      return va > vb ? -1 : va < vb ? 1 : 0;
    });
  }, [tokenOffers.offers, collectionOffers.offers, ownerAddress, collectionListings.ethPerAriwa]);
  const bestOffer = offers[0];
  // The viewer's own open item offer, used to load the offer dialog with its state.
  const ownOffer = useMemo(
    () => (address ? tokenOffers.offers.find((offer) => sameAddress(offer.bidder, address)) ?? null : null),
    [address, tokenOffers.offers],
  );

  // A public struct mapping getter returns its fields as a tuple.
  const lastSale = lastSaleRead.data as readonly [Address, bigint, bigint] | undefined;
  const lastSaleParsed = lastSale
    ? { currency: lastSale[0], timestamp: Number(lastSale[1]), price: lastSale[2] }
    : undefined;

  const requireWallet = (fn: () => void) => () => (address ? fn() : openConnectModal?.());

  const share = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.success("Link copied.");
    } catch {
      toast.error("Could not copy the link.");
    }
  };

  const more = collectionListings.listings
    .filter((l) => l.tokenId !== tokenId)
    .slice(0, 5);

  return (
    <div className="page-shell !pt-6 sm:!pt-8">
      <nav aria-label="Breadcrumb" className="mb-6 flex flex-wrap items-center gap-1.5 text-[12px] text-ink-mute">
        <Link href="/marketplace" className="inline-flex items-center gap-1 hover:text-ink">
          <ArrowLeft className="size-3.5" /> Marketplace
        </Link>
        <ChevronRight className="size-3" />
        <Link href={`/marketplace/${collection.slug}`} className="hover:text-ink">{collection.meta.name}</Link>
        <ChevronRight className="size-3" />
        <span className="text-ink">#{formatTokenId(tokenId)}</span>
      </nav>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-10">
        {/* Left: art + traits + details */}
        <div className="min-w-0 space-y-6">
          <div className="art-frame">
            <NftImage sources={[meta?.image, meta?.thumbnail]} alt={name} className="aspect-square" eager loading={metaLoading} />
            <div className="absolute right-3 top-3 z-10 flex gap-1.5">
              <button type="button" onClick={share} aria-label="Copy link" title="Copy link" className="flex size-9 items-center justify-center rounded-full border border-white/25 bg-[#1d1826]/45 text-white backdrop-blur-md transition hover:bg-[#1d1826]/65">
                <Share2 className="size-4" />
              </button>
              {meta?.image && (
                <a href={meta.image} target="_blank" rel="noopener noreferrer" aria-label="Open original" title="Open original" className="flex size-9 items-center justify-center rounded-full border border-white/25 bg-[#1d1826]/45 text-white backdrop-blur-md transition hover:bg-[#1d1826]/65">
                  <Expand className="size-4" />
                </a>
              )}
            </div>
          </div>

          <section className="ui-container rounded-[24px] p-5">
            <div className="flex items-center justify-between">
              <h2 className="font-header text-base font-extrabold tracking-[-0.02em] text-ink">Traits</h2>
              {meta?.rank !== undefined && manifestQuery.data && (
                <span className="pill">Rarity #{meta.rank} / {manifestQuery.data.count}</span>
              )}
            </div>
            {metaLoading ? (
              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-16 rounded-2xl" />)}
              </div>
            ) : meta && meta.traits.length > 0 ? (
              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {meta.traits.map((trait) => (
                  <div key={`${trait.type}-${trait.value}`} className="rounded-2xl border border-iris/15 bg-iris/[0.04] px-3 py-2.5">
                    <p className="truncate font-mono text-[9px] uppercase tracking-[0.14em] text-iris-deep">{trait.type}</p>
                    <p className="mt-1 truncate text-[12.5px] font-semibold text-ink" title={trait.value}>{trait.value}</p>
                    {trait.share !== undefined && (
                      <p className="mt-0.5 text-[10px] text-ink-mute">
                        {(trait.share * 100).toFixed(trait.share < 0.01 ? 2 : 1)}% have this
                      </p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-[12px] text-ink-mute">This item has no traits.</p>
            )}
          </section>

          <section className="ui-container rounded-[24px] p-5">
            <h2 className="font-header text-base font-extrabold tracking-[-0.02em] text-ink">Details</h2>
            <dl className="mt-3 divide-y divide-ink/[0.06] text-[12px]">
              {[
                ["Contract", (
                  <span key="c" className="inline-flex items-center gap-1">
                    <a href={`${EXPLORER_URL}/token/${collection.address}`} target="_blank" rel="noopener noreferrer" className="font-mono text-iris-deep hover:underline">{shortAddress(collection.address)}</a>
                    <CopyButton value={collection.address} label="Copy contract address" />
                  </span>
                )],
                ["Token ID", <span key="t" className="font-mono">{tokenId.toString()}</span>],
                ["Token standard", "ERC-721"],
                ["Chain", "GIWA Sepolia"],
                ["Creator earnings", formatBps(collection.royaltyBps)],
                ...(meta?.tokenUri
                  ? [["Metadata", <a key="m" href={meta.tokenUri.startsWith("data:") ? undefined : meta.tokenUri.replace("ipfs://", "https://gateway.pinata.cloud/ipfs/")} target="_blank" rel="noopener noreferrer" className="text-iris-deep hover:underline">{meta.tokenUri.startsWith("data:") ? "On-chain" : "View JSON"}</a>]]
                  : []),
              ].map(([label, value]) => (
                <div key={label as string} className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="text-ink-mute">{label}</dt>
                  <dd className="text-right font-medium text-ink">{value}</dd>
                </div>
              ))}
            </dl>
            <a href={`${EXPLORER_URL}/token/${collection.address}/instance/${tokenId}`} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1 text-[11.5px] font-semibold text-iris-deep hover:underline">
              View on the GIWA explorer <ArrowUpRight className="size-3" />
            </a>
          </section>
        </div>

        {/* Right: identity, price, offers */}
        <div className="min-w-0 space-y-6">
          <div>
            <Link href={`/marketplace/${collection.slug}`} className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-iris-deep hover:text-iris">
              {collection.meta.name}
              {collection.meta.verified && <VerifiedBadge />}
            </Link>
            <h1 className="display mt-2 text-[clamp(2rem,4.6vw,3.2rem)] text-ink">{name}</h1>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-ink-soft">
              <span>
                Owned by{" "}
                {owner.isLoading ? <Loader2 className="inline size-3 animate-spin" /> : <AddressLink address={ownerAddress} viewer={address} />}
              </span>
              {meta?.rank !== undefined && <span className="pill">Rank #{meta.rank}</span>}
              {lastSaleParsed && lastSaleParsed.price > 0n && (
                <span className="inline-flex items-center gap-1.5">
                  Last sale <PriceTag amount={lastSaleParsed.price} currency={currencyOf(registry, lastSaleParsed.currency)} className="font-semibold text-ink" />
                  <span className="text-ink-mute">· {timeAgo(lastSaleParsed.timestamp)}</span>
                </span>
              )}
            </div>
          </div>

          {/* Price card */}
          <section className="ui-container overflow-hidden rounded-[26px]">
            {listing && (
              <div className="flex items-center gap-2 border-b border-ink/[0.07] bg-cream/40 px-5 py-3 text-[11.5px] text-ink-soft">
                <Clock className="size-3.5" />
                Sale ends {new Date(listing.expiry * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                <span className="text-ink-mute">({timeLeft(listing.expiry)})</span>
              </div>
            )}
            <div className="p-5 sm:p-6">
              <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-ink-mute">{listing ? "Current price" : "Not listed"}</p>
              {listingQuery.isLoading ? (
                <Skeleton className="mt-3 h-10 w-48" />
              ) : listing ? (
                <div className="mt-2 flex flex-wrap items-baseline gap-x-3">
                  <PriceTag amount={listing.price} currency={currencyOf(registry, listing.currency)} compact={false} markClassName="size-7" className="font-header text-[2.4rem] font-extrabold tracking-[-0.04em] text-ink" />
                  <EthHint amount={listing.price} currency={currencyOf(registry, listing.currency)} ethPerAriwa={collectionListings.ethPerAriwa} />
                </div>
              ) : (
                <p className="mt-2 font-header text-2xl font-extrabold tracking-[-0.03em] text-ink-soft">
                  {bestOffer ? "Open to offers" : "No price yet"}
                </p>
              )}
              {bestOffer && (
                <p className="mt-2 text-[12px] text-ink-soft">
                  Best offer <PriceTag amount={bestOffer.price} currency={currencyOf(registry, bestOffer.currency)} className="font-semibold text-ink" />
                  {bestOffer.isCollectionOffer && <span className="text-ink-mute"> (collection)</span>}
                </p>
              )}

              {ownStaleListing && (
                <p className="mt-3 flex items-start gap-2 rounded-2xl bg-warning/10 px-3 py-2.5 text-[11.5px] leading-5 text-warning-ink">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                  Your listing is inactive ({ownStaleListing.expiry <= now ? "expired" : "marketplace approval was revoked"}). List again to make it buyable.
                </p>
              )}
              {!collection.enabled && (
                <p className="mt-3 flex items-start gap-2 rounded-2xl bg-warning/10 px-3 py-2.5 text-[11.5px] leading-5 text-warning-ink">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                  Trading on this collection is paused by the marketplace.
                </p>
              )}

              <div className="mt-5 flex flex-col gap-2 sm:flex-row">
                {isOwner ? (
                  <>
                    <button type="button" onClick={() => setDialog("list")} disabled={!collection.enabled || syncing} className="btn-iris h-12! flex-1">
                      {syncing ? <Loader2 className="size-4 animate-spin" /> : <Tag className="size-4" />}
                      {syncing ? "Updating…" : listing ? "Edit listing" : "List for sale"}
                    </button>
                    {listing && (
                      <button
                        type="button"
                        disabled={(flow.running || flow.refreshing)}
                        onClick={() => flow.run([marketStep("cancel", "Cancel listing", "cancelListing", [listing.id])], { success: "Listing cancelled." })}
                        className="btn-soft h-12! flex-1"
                      >
                        {(flow.running || flow.refreshing) ? <Loader2 className="size-4 animate-spin" /> : null}
                        Cancel listing
                      </button>
                    )}
                    <button type="button" onClick={() => setDialog("transfer")} className="btn-soft h-12! sm:w-auto! sm:px-4!" aria-label="Transfer">
                      <Send className="size-4" />
                      <span className="sm:hidden">Transfer</span>
                    </button>
                  </>
                ) : listing ? (
                  <>
                    <button type="button" onClick={requireWallet(() => setDialog("buy"))} disabled={!collection.enabled || syncing} className="btn-iris h-12! flex-1">
                      {syncing ? <Loader2 className="size-4 animate-spin" /> : <Zap className="size-4" />}
                      {syncing ? "Updating…" : "Buy now"}
                    </button>
                    <button
                      type="button"
                      aria-label={inCart ? "Remove from cart" : "Add to cart"}
                      onClick={() =>
                        toggleCart({
                          listingId: listing.id.toString(),
                          collection: collection.address,
                          collectionName: collection.meta.name,
                          collectionSlug: collection.slug,
                          tokenId: tokenId.toString(),
                          name,
                          image: dialogItem.image,
                          fullImage: dialogItem.fullImage,
                          currency: listing.currency,
                          price: listing.price.toString(),
                          seller: listing.seller,
                        })
                      }
                      className={cn("h-12! sm:w-auto! sm:px-4!", inCart ? "btn-ink" : "btn-soft")}
                    >
                      {inCart ? <Check className="size-4" /> : <ShoppingBag className="size-4" />}
                      <span className="sm:hidden lg:inline">{inCart ? "In cart" : "Add to cart"}</span>
                    </button>
                    <button type="button" onClick={requireWallet(() => setDialog("offer"))} disabled={!collection.enabled || syncing} className="btn-soft h-12! flex-1">
                      {syncing ? <Loader2 className="size-4 animate-spin" /> : <HandCoins className="size-4" />}
                      {syncing ? "Updating…" : "Make offer"}
                    </button>
                  </>
                ) : (
                  <button type="button" onClick={requireWallet(() => setDialog("offer"))} disabled={!collection.enabled || !ownerAddress || syncing} className="btn-iris h-12! flex-1">
                    {syncing ? <Loader2 className="size-4 animate-spin" /> : <HandCoins className="size-4" />}
                    {syncing ? "Updating…" : "Make offer"}
                  </button>
                )}
              </div>

              <div className="mt-3 flex flex-wrap gap-1.5 empty:hidden">
                {isOwner ? (
                  <>
                    <PointsReward collection={collection} activity="listing" variant="pill" />
                    <PointsReward collection={collection} activity="transfer" variant="pill" />
                  </>
                ) : listing ? (
                  <>
                    <PointsReward collection={collection} activity="sale" variant="pill" />
                    <PointsReward collection={collection} activity="offer" variant="pill" />
                  </>
                ) : (
                  <PointsReward collection={collection} activity="offer" variant="pill" />
                )}
              </div>
            </div>
          </section>

          <PriceHistory history={history.data} registry={registry} />

          {/* Item activity / offers */}
          <section>
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                { id: "activity", label: "Item activity" },
                { id: "offers", label: "Offers", count: offers.length },
              ]}
            />
            <div className="mt-4">
              {tab === "activity" ? (
                <ActivityTable
                  items={history.data}
                  isLoading={history.isLoading}
                  isError={history.isError}
                  collections={collections ?? [collection]}
                  showItem={false}
                  viewer={address}
                  allowTransfers
                  layout="list"
                  maxHeightClassName="max-h-96"
                />
              ) : (
                <div className="ui-container overflow-hidden rounded-[24px]">
                  {tokenOffers.isLoading ? (
                    <div className="flex justify-center py-8"><Loader2 className="size-4 animate-spin text-ink-mute" /></div>
                  ) : offers.length === 0 ? (
                    <p className="px-5 py-8 text-center text-[12px] text-ink-mute">No offers yet.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[520px] text-left text-[12px]">
                        <thead>
                          <tr className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
                            <th className="px-5 py-2.5 font-medium">Price</th>
                            <th className="px-3 py-2.5 font-medium">Floor diff</th>
                            <th className="px-3 py-2.5 font-medium">Expires</th>
                            <th className="px-3 py-2.5 font-medium">From</th>
                            <th className="px-5 py-2.5" />
                          </tr>
                        </thead>
                        <tbody>
                          {offers.map((offer) => (
                            <OfferRow
                              key={offer.id.toString()}
                              offer={offer}
                              collection={collection}
                              registry={registry}
                              viewer={address}
                              isOwner={isOwner}
                              floor={collectionListings.floor?.ethValue}
                              ethPerAriwa={collectionListings.ethPerAriwa}
                              onAccept={() => setAccepting(offer)}
                              flow={flow}
                            />
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      </div>

      <div ref={moreSentinelRef} aria-hidden="true" className="h-px" />
      {more.length > 0 && (
        <section className="mt-12">
          <div className="mb-4 flex items-end justify-between gap-4">
            <h2 className="font-header text-xl font-extrabold tracking-[-0.03em] text-ink">More from {collection.meta.name}</h2>
            <Link href={`/marketplace/${collection.slug}`} className="text-[12px] font-semibold text-iris-deep hover:underline">View collection</Link>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {more.map((l) => (
              <NftCard
                key={l.id.toString()}
                collection={collection}
                tokenId={l.tokenId}
                meta={manifestQuery.data ? manifestTokenMeta(collection, manifestQuery.data, l.tokenId) : undefined}
                manifest={manifestQuery.data}
                manifestFailed={manifestQuery.isError}
                listing={l}
                registry={registry}
                viewer={address}
              />
            ))}
          </div>
        </section>
      )}

      {dialog === "buy" && listing && (
        <CheckoutDialog open onClose={() => setDialog(null)} lines={[{ listing, item: dialogItem }]} />
      )}
      {dialog === "list" && (
        <ListDialog open onClose={() => setDialog(null)} items={[dialogItem]} existing={listing} floor={floor} />
      )}
      {dialog === "offer" && (
        <OfferDialog
          open
          onClose={() => setDialog(null)}
          collection={collection}
          item={dialogItem}
          bestOffer={bestOffer}
          floor={floor}
          existing={ownOffer}
          listed={listing ? { price: listing.price, currency: listing.currency } : null}
        />
      )}
      {dialog === "transfer" && (
        <TransferDialog open onClose={() => setDialog(null)} item={dialogItem} listed={Boolean(listing)} />
      )}
      {accepting && <AcceptOfferDialog open onClose={() => setAccepting(null)} offer={accepting} item={dialogItem} />}
    </div>
  );
}

function EthHint({ amount, currency, ethPerAriwa }: { amount: bigint; currency: CurrencyInfo; ethPerAriwa?: bigint }) {
  if (currency.native) return null;
  const eth = toEthValue(amount, currency.address, ethPerAriwa);
  if (eth === undefined) return null;
  return <span className="text-[13px] text-ink-mute">≈ {formatAmount(eth)} ETH</span>;
}

function OfferRow({
  offer,
  collection,
  registry,
  viewer,
  isOwner,
  floor,
  ethPerAriwa,
  onAccept,
  flow,
}: {
  offer: MarketOffer;
  collection: MarketCollection;
  registry: Map<string, CurrencyInfo>;
  viewer?: Address;
  isOwner: boolean;
  floor?: bigint;
  ethPerAriwa?: bigint;
  onAccept: () => void;
  flow: ReturnType<typeof useTxFlow>;
}) {
  const currency = currencyOf(registry, offer.currency);
  const value = toEthValue(offer.price, offer.currency, ethPerAriwa);
  const diff = floor && value !== undefined && floor > 0n ? Number(((value - floor) * 10_000n) / floor) / 100 : undefined;
  const mine = sameAddress(offer.bidder, viewer);
  return (
    <tr className="border-t border-ink/[0.05]">
      <td className="px-5 py-3 font-semibold text-ink">
        <span className="inline-flex items-center gap-2">
          <PriceTag amount={offer.price} currency={currency} />
          {offer.isCollectionOffer && (
            <span className="inline-flex items-center gap-1 rounded-full bg-lilac px-1.5 py-0.5 text-[9px] font-semibold text-lilac-ink" title="Collection offer">
              <Layers className="size-2.5" /> Collection
            </span>
          )}
        </span>
      </td>
      <td className={cn("px-3 py-3 tabular-nums", diff === undefined ? "text-ink-faint" : diff >= 0 ? "text-success-ink" : "text-ink-mute")}>
        {diff === undefined ? "—" : `${Math.abs(diff).toFixed(1)}% ${diff >= 0 ? "above" : "below"}`}
      </td>
      <td className="px-3 py-3 text-ink-soft">{timeLeft(offer.expiry)}</td>
      <td className="px-3 py-3"><AddressLink address={offer.bidder} viewer={viewer} /></td>
      <td className="px-5 py-3 text-right">
        {mine ? (
          <button
            type="button"
            disabled={(flow.running || flow.refreshing)}
            onClick={() => flow.run([marketStep(`cancel-offer-${offer.id}`, "Cancel offer", "cancelOffer", [offer.id])], { success: "Offer cancelled and refunded." })}
            className="btn-ghost h-8! px-3! text-[11px]!"
          >
            Cancel
          </button>
        ) : isOwner ? (
          <div className="flex flex-col items-end gap-1">
            <PointsReward collection={collection} activity="sell" variant="line" />
            <button type="button" onClick={onAccept} className="btn-ink h-8! px-3! text-[11px]!">Accept</button>
          </div>
        ) : null}
      </td>
    </tr>
  );
}

/** Sales over time as a small step chart. */
function PriceHistory({ history, registry }: { history?: ActivityItem[]; registry: Map<string, CurrencyInfo> }) {
  const sales = (history ?? []).filter((h) => h.kind === "sale" && h.price !== undefined).reverse();
  if (sales.length < 2) return null;
  const currency = currencyOf(registry, sales[sales.length - 1].currency ?? NATIVE_CURRENCY);
  const same = sales.filter((s) => sameAddress(s.currency, currency.address));
  if (same.length < 2) return null;
  const values = same.map((s) => Number(s.price) / 10 ** currency.decimals);
  const maxV = Math.max(...values);
  const minV = Math.min(...values);
  const span = maxV - minV || maxV || 1;
  const W = 520;
  const H = 120;
  const points = values.map((v, i) => [(i / (values.length - 1)) * W, H - 12 - ((v - minV) / span) * (H - 28)] as const);
  const path = points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return (
    <section className="ui-container rounded-[24px] p-5">
      <div className="flex items-center justify-between">
        <h2 className="font-header text-base font-extrabold tracking-[-0.02em] text-ink">Price history</h2>
        <span className="font-mono text-[10px] text-ink-mute">{same.length} sales · {currency.symbol}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 h-28 w-full" role="img" aria-label={`Sale prices in ${currency.symbol}`}>
        <defs>
          <linearGradient id="ph-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--ariwa-iris)" stopOpacity="0.25" />
            <stop offset="100%" stopColor="var(--ariwa-iris)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={`${path} L${W},${H} L0,${H} Z`} fill="url(#ph-fill)" />
        <path d={path} fill="none" stroke="var(--ariwa-iris)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        {points.map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r="3.5" fill="var(--ariwa-paper)" stroke="var(--ariwa-iris)" strokeWidth="2">
            <title>{`${values[i]} ${currency.symbol} · ${new Date(same[i].timestamp * 1000).toLocaleDateString()}`}</title>
          </circle>
        ))}
      </svg>
    </section>
  );
}
