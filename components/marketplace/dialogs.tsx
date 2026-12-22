"use client";

import { useMemo, useState } from "react";
import Link from "@/components/ui/link";
import { useAccount, useBalance, useReadContract } from "wagmi";
import { isAddress, type Abi, type Address } from "viem";
import { ArrowUpRight, CheckCircle2, Info, Minus, Plus, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils/cn";
import {
  BPS,
  DEFAULT_LISTING_DURATION,
  DEFAULT_OFFER_DURATION,
  NATIVE_CURRENCY,
} from "@/lib/marketplace/config";
import { ERC20_ABI, ERC721_ABI } from "@/lib/marketplace/abis";
import {
  formatAmount,
  formatAmountFull,
  formatBps,
  parseAmountInput,
  sameAddress,
  shortAddress,
  timeLeft,
} from "@/lib/marketplace/format";
import {
  currencyOf,
  toEthValue,
  useAriwaEthRate,
  useCurrencies,
  useMarketSettings,
} from "@/lib/marketplace/hooks/collections";
import {
  approveCollectionStep,
  approveTokenStep,
  marketStep,
  txUrl,
  useTxFlow,
  type RunnableStep,
} from "@/lib/marketplace/hooks/flow";
import type { CurrencyInfo, MarketCollection, MarketListing, MarketOffer } from "@/lib/marketplace/types";
import { useCart } from "@/lib/marketplace/cart";
import { useCollectionManifest, useTokenMeta } from "@/lib/marketplace/hooks/tokens";
import { PointsReward, PointsRewardForItems } from "./PointsReward";
import {
  CurrencyToggle,
  DurationSelect,
  FieldLabel,
  FormError,
  Modal,
  NftImage,
  PriceTag,
  StepList,
} from "./ui";

export interface DialogItem {
  collection: MarketCollection;
  tokenId: bigint;
  name: string;
  /** Small image (thumbnail when available). */
  image?: string;
  /** Full-size image, used when the thumbnail is missing. */
  fullImage?: string;
}

/** Build a dialog item from whatever metadata is at hand. */
export function toDialogItem(
  collection: MarketCollection,
  tokenId: bigint,
  meta?: { name?: string; thumbnail?: string; image?: string } | null,
): DialogItem {
  return {
    collection,
    tokenId,
    name: meta?.name ?? `${collection.meta.name} #${tokenId}`,
    image: meta?.thumbnail ?? meta?.image,
    fullImage: meta?.image,
  };
}

function now() {
  return Math.floor(Date.now() / 1000);
}

/**
 * Images (and a better name) for an item built without metadata, e.g. from a
 * collection with no manifest: resolves tokenURI on demand.
 */
export function useItemDisplay(item: DialogItem) {
  const needs = !item.image && !item.fullImage;
  const manifest = useCollectionManifest(needs ? item.collection : undefined);
  const { meta } = useTokenMeta(needs ? item.collection : null, needs ? item.tokenId : undefined, manifest.data, manifest.isError);
  return {
    name: needs && meta?.name ? meta.name : item.name,
    sources: needs ? [meta?.thumbnail, meta?.image] : [item.image, item.fullImage],
  };
}

export function ItemImage({ item, className }: { item: DialogItem; className?: string }) {
  const display = useItemDisplay(item);
  return <NftImage sources={display.sources} alt={display.name} className={className} />;
}

/** Square tile used by "choose an item" pickers. */
export function PickTile({ item, onPick }: { item: DialogItem; onPick: (item: DialogItem) => void }) {
  const display = useItemDisplay(item);
  return (
    <button
      type="button"
      onClick={() => onPick({ ...item, name: display.name, image: display.sources[0], fullImage: display.sources[1] })}
      className="overflow-hidden rounded-2xl border border-ink/10 bg-paper text-left transition hover:border-iris/40"
    >
      <NftImage sources={display.sources} alt={display.name} className="aspect-square" />
      <p className="truncate px-2 py-1.5 text-[11px] font-semibold text-ink">{display.name}</p>
    </button>
  );
}

function ItemRow({ item, right }: { item: DialogItem; right?: React.ReactNode }) {
  const display = useItemDisplay(item);
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-ink/[0.07] bg-cream/50 p-2.5">
      <NftImage sources={display.sources} alt={display.name} className="size-12 shrink-0 rounded-xl" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-semibold text-ink">{display.name}</p>
        <p className="truncate font-mono text-[9.5px] uppercase tracking-[0.12em] text-ink-mute">
          {item.collection.meta.name}
        </p>
      </div>
      {right}
    </div>
  );
}

function SuccessPanel({ title, body, hash, children }: { title: string; body: string; hash?: string | null; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center py-4 text-center">
      <span className="flex size-14 items-center justify-center rounded-full bg-success/12 text-success">
        <CheckCircle2 className="size-7" />
      </span>
      <p className="mt-4 font-header text-xl font-extrabold tracking-[-0.03em] text-ink">{title}</p>
      <p className="mt-2 max-w-sm text-[12.5px] leading-6 text-ink-soft">{body}</p>
      {hash && (
        <a
          href={txUrl(hash)}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-4 inline-flex items-center gap-1.5 font-mono text-[11px] text-iris-deep hover:underline"
        >
          View transaction <ArrowUpRight className="size-3" />
        </a>
      )}
      {children}
    </div>
  );
}

function FeeBreakdown({
  price,
  currency,
  feeBps,
  royaltyBps,
  quantity = 1,
  label = "You receive",
}: {
  price: bigint | null;
  currency: CurrencyInfo;
  feeBps: number | undefined;
  royaltyBps: number;
  quantity?: number;
  label?: string;
}) {
  const total = price ? price * BigInt(quantity) : null;
  const fee = total !== null && feeBps !== undefined ? (total * BigInt(feeBps)) / BigInt(BPS) : null;
  const royalty = total !== null ? (total * BigInt(royaltyBps)) / BigInt(BPS) : null;
  const proceeds = total !== null && fee !== null && royalty !== null ? total - fee - royalty : null;
  return (
    <dl className="space-y-2 rounded-2xl border border-ink/[0.07] bg-cream/50 px-4 py-3.5 text-[12px]">
      <div className="flex justify-between gap-4">
        <dt className="text-ink-soft">{quantity > 1 ? `Price × ${quantity}` : "Price"}</dt>
        <dd className="font-medium text-ink"><PriceTag amount={total} currency={currency} compact={false} /></dd>
      </div>
      <div className="flex justify-between gap-4">
        <dt className="text-ink-soft">Marketplace fee {feeBps !== undefined && `(${formatBps(feeBps)})`}</dt>
        <dd className="text-ink-soft">{fee !== null ? `−${formatAmount(fee, currency.decimals, { compact: false })}` : "—"}</dd>
      </div>
      <div className="flex justify-between gap-4">
        <dt className="text-ink-soft">Creator earnings ({formatBps(royaltyBps)})</dt>
        <dd className="text-ink-soft">{royalty !== null ? `−${formatAmount(royalty, currency.decimals, { compact: false })}` : "—"}</dd>
      </div>
      <div className="hairline !my-3" />
      <div className="flex justify-between gap-4 text-[13px]">
        <dt className="font-semibold text-ink">{label}</dt>
        <dd className="font-header font-extrabold text-ink"><PriceTag amount={proceeds} currency={currency} compact={false} /></dd>
      </div>
    </dl>
  );
}

function useWalletBalance(currency: CurrencyInfo, account: Address | undefined) {
  const eth = useBalance({ address: account, query: { enabled: Boolean(account) && currency.native } });
  const token = useReadContract({
    address: currency.address,
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: account ? [account] : undefined,
    query: { enabled: Boolean(account) && !currency.native },
  });
  return currency.native ? eth.data?.value : (token.data as bigint | undefined);
}

/* -------------------------------------------------------------------------- */
/* List / edit listing (single or bulk)                                       */
/* -------------------------------------------------------------------------- */

export function ListDialog({
  open,
  onClose,
  items,
  existing,
  floor,
}: {
  open: boolean;
  onClose: () => void;
  items: DialogItem[];
  existing?: MarketListing | null;
  /** Floor of the (first) collection, for the below-floor warning. */
  floor?: { price: bigint; currency: Address } | null;
}) {
  const { registry, accepted } = useCurrencies();
  const { feeBps } = useMarketSettings();
  const ethPerAriwa = useAriwaEthRate();
  const flow = useTxFlow();
  const [currencyAddress, setCurrencyAddress] = useState<Address>(existing?.currency ?? NATIVE_CURRENCY);
  const currency = currencyOf(registry, currencyAddress);
  // Editing: show the live listing's price and expiry until the user changes them.
  const [priceInput, setPriceInput] = useState<string | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [defaultDuration] = useState(() =>
    existing ? Math.max(60, existing.expiry - now()) : DEFAULT_LISTING_DURATION,
  );
  const [done, setDone] = useState(false);
  const priceValue = priceInput ??
    (existing ? formatAmountFull(existing.price, currencyOf(registry, existing.currency).decimals) : "");
  const price = parseAmountInput(priceValue, currency.decimals);
  const effectiveDuration = duration ?? defaultDuration;
  const expiryTime = existing && effectiveDuration === defaultDuration && existing.expiry > now() + 60
    ? existing.expiry
    : now() + effectiveDuration;
  const bulk = items.length > 1;
  const collections = useMemo(() => {
    const map = new Map<string, MarketCollection>();
    items.forEach((item) => map.set(item.collection.address.toLowerCase(), item.collection));
    return [...map.values()];
  }, [items]);
  const royaltyBps = items[0]?.collection.royaltyBps ?? 0;

  const floorEth = floor ? toEthValue(floor.price, floor.currency, ethPerAriwa) : undefined;
  const priceEth = price ? toEthValue(price, currencyAddress, ethPerAriwa) : undefined;
  const belowFloor = floorEth !== undefined && priceEth !== undefined && priceEth * 2n < floorEth;

  const steps: RunnableStep[] = useMemo(() => {
    if (!flow.client || !flow.account) return [];
    const approvals = collections.map((c) => approveCollectionStep(flow.client!, flow.account!, c.address, c.meta.name));
    const expiry = BigInt(expiryTime);
    if (!price) return approvals;
    if (bulk) {
      return [
        ...approvals,
        marketStep(
          "list",
          `List ${items.length} items`,
          "createListings",
          [
            items.map((item) => ({
              collection: item.collection.address,
              tokenId: item.tokenId,
              currency: currencyAddress,
              price,
              expiry,
            })),
          ],
          undefined,
          "One transaction lists every selected item.",
        ),
      ];
    }
    return [
      ...approvals,
      marketStep(
        "list",
        existing ? "Update listing" : "Create listing",
        "createListing",
        [items[0].collection.address, items[0].tokenId, currencyAddress, price, expiry],
        undefined,
        existing ? "Replaces your current listing." : "Your item stays in your wallet until it sells.",
      ),
    ];
  }, [flow.client, flow.account, collections, price, bulk, items, currencyAddress, expiryTime, existing]);

  const close = () => {
    if (flow.running) return;
    flow.reset();
    setDone(false);
    onClose();
  };

  const submit = async () => {
    if (!price) return;
    const ok = await flow.run(steps, { success: bulk ? `Listed ${items.length} items.` : "Listed for sale." });
    if (ok) setDone(true);
  };

  return (
    <Modal
      open={open}
      onClose={close}
      busy={flow.running}
      eyebrow={existing ? "Edit listing" : "Sell"}
      title={bulk ? `List ${items.length} items` : existing ? "Change your price" : "List for sale"}
      footer={
        done ? (
          <button type="button" onClick={close} className="btn-ink h-12! w-full">Done</button>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={!price || flow.running || !flow.account}
            className="btn-iris h-12! w-full"
          >
            {flow.running ? "Working…" : !flow.account ? "Connect wallet" : existing ? "Update listing" : bulk ? `List ${items.length} items` : "Complete listing"}
          </button>
        )
      }
    >
      {done ? (
        <SuccessPanel
          title={bulk ? "Your items are listed" : "Your item is listed"}
          body="Buyers can purchase it right away. It stays in your wallet until it sells, and you can cancel any time."
          hash={flow.lastHash}
        />
      ) : (
        <div className="space-y-5">
          <div className="max-h-48 space-y-2 overflow-y-auto pr-1">
            {items.map((item) => (
              <ItemRow key={`${item.collection.address}-${item.tokenId}`} item={item} />
            ))}
          </div>

          <PointsRewardForItems items={items} activity="listing" variant="block" />

          <div>
            <FieldLabel>Get paid in</FieldLabel>
            <CurrencyToggle currencies={accepted} value={currencyAddress} onChange={setCurrencyAddress} disabled={flow.running} />
          </div>

          <div>
            <FieldLabel
              htmlFor="list-price"
              hint={
                floor ? (
                  <button type="button" className="text-iris-deep hover:underline" onClick={() => {
                    if (sameAddress(floor.currency, currencyAddress)) setPriceInput(formatAmount(floor.price, currency.decimals, { compact: false }).replace(/,/g, ""));
                  }}>
                    Floor {formatAmount(floor.price, currencyOf(registry, floor.currency).decimals)} {currencyOf(registry, floor.currency).symbol}
                  </button>
                ) : undefined
              }
            >
              {bulk ? "Price per item" : "Price"}
            </FieldLabel>
            <div className="relative">
              <input
                id="list-price"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                value={priceValue}
                disabled={flow.running}
                onChange={(event) => setPriceInput(event.target.value.replace(/[^0-9.]/g, ""))}
                className="field pr-20 font-header text-lg font-bold tabular-nums"
                data-autofocus
              />
              <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 font-mono text-[11px] text-ink-mute">
                {currency.symbol}
              </span>
            </div>
            {priceValue && !price && <p className="mt-1.5 text-[11px] text-danger-ink">Enter a valid price above zero.</p>}
            {belowFloor && (
              <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-5 text-warning-ink">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                This is less than half the collection floor. Double-check the price and currency.
              </p>
            )}
          </div>

          <div>
            <FieldLabel htmlFor="list-duration">Duration</FieldLabel>
            <DurationSelect
              id="list-duration"
              value={effectiveDuration}
              onChange={setDuration}
              disabled={flow.running}
              extra={existing ? { seconds: defaultDuration, label: `Keep current expiry (${timeLeft(existing.expiry)})` } : undefined}
            />
          </div>

          <FeeBreakdown price={price} currency={currency} feeBps={feeBps} royaltyBps={royaltyBps} quantity={items.length} label={bulk ? "You receive in total" : "You receive"} />

          {(flow.running || flow.error) && <StepList steps={steps} statuses={flow.statuses} />}
          <FormError message={flow.error} />
        </div>
      )}
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* Offers (item or collection)                                                */
/* -------------------------------------------------------------------------- */

export function OfferDialog({
  open,
  onClose,
  collection,
  item,
  bestOffer,
  floor,
  existing,
  listed,
}: {
  open: boolean;
  onClose: () => void;
  collection: MarketCollection;
  /** Omit for a collection offer. */
  item?: DialogItem;
  bestOffer?: MarketOffer;
  floor?: { price: bigint; currency: Address } | null;
  /** The connected wallet's open offer for this item/collection, if any. */
  existing?: MarketOffer | null;
  /** The item's live listing, shown for price context. */
  listed?: { price: bigint; currency: Address } | null;
}) {
  const { registry, accepted } = useCurrencies();
  const flow = useTxFlow();
  const { address } = useAccount();
  const [currencyAddress, setCurrencyAddress] = useState<Address>(existing?.currency ?? NATIVE_CURRENCY);
  const currency = currencyOf(registry, currencyAddress);
  // An existing offer is loaded as-is until the user changes a field.
  const [priceInput, setPriceInput] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(existing?.quantity ?? 1);
  const [duration, setDuration] = useState<number | null>(null);
  const [defaultDuration] = useState(() =>
    existing ? Math.max(60, existing.expiry - now()) : DEFAULT_OFFER_DURATION,
  );
  const [done, setDone] = useState(false);
  const balance = useWalletBalance(currency, address);
  const priceValue = priceInput ??
    (existing ? formatAmountFull(existing.price, currencyOf(registry, existing.currency).decimals) : "");
  const price = parseAmountInput(priceValue, currency.decimals);
  const isCollection = !item;
  const effectiveDuration = duration ?? defaultDuration;
  const expiryTime = existing && effectiveDuration === defaultDuration && existing.expiry > now() + 60
    ? existing.expiry
    : now() + effectiveDuration;
  const total = price ? price * BigInt(isCollection ? quantity : 1) : null;
  const insufficient = total !== null && balance !== undefined && total > balance;
  const isUpdate = Boolean(existing);
  const dirty = !existing ||
    !sameAddress(currencyAddress, existing.currency) ||
    price !== existing.price ||
    (isCollection && quantity !== existing.quantity) ||
    effectiveDuration !== defaultDuration;

  const steps: RunnableStep[] = useMemo(() => {
    if (!flow.client || !flow.account || !price || !total) return [];
    const expiry = BigInt(expiryTime);
    const cancel = existing
      ? [
          marketStep(
            "cancel-existing",
            "Cancel current offer",
            "cancelOffer",
            [existing.id],
            undefined,
            "Your existing offer is cancelled and its escrow refunded before the new offer is placed.",
          ),
        ]
      : [];
    const approval = currency.native
      ? []
      : [approveTokenStep(flow.client, flow.account, currency.address, total, currency.symbol)];
    const value = currency.native ? total : undefined;
    return [
      ...approval,
      ...cancel,
      isCollection
        ? marketStep(
            "offer",
            `Offer on ${quantity} ${quantity === 1 ? "item" : "items"}`,
            "makeCollectionOffer",
            [collection.address, currency.address, price, quantity, expiry],
            value,
            "Your offer is held in escrow and refunded if you cancel or it expires.",
          )
        : marketStep(
            "offer",
            "Make offer",
            "makeOffer",
            [collection.address, item!.tokenId, currency.address, price, expiry],
            value,
            "Your offer is held in escrow and refunded if you cancel or it expires.",
          ),
    ];
  }, [flow.client, flow.account, price, total, expiryTime, currency, isCollection, quantity, collection.address, item, existing]);

  const close = () => {
    if (flow.running) return;
    flow.reset();
    setDone(false);
    onClose();
  };

  const submit = async () => {
    const ok = await flow.run(steps, { success: isUpdate ? "Offer updated." : "Offer placed." });
    if (ok) setDone(true);
  };

  return (
    <Modal
      open={open}
      onClose={close}
      busy={flow.running}
      eyebrow={isUpdate ? "Update offer" : isCollection ? "Collection offer" : "Make an offer"}
      title={
        isUpdate
          ? isCollection ? `Update your offer on ${collection.meta.name}` : `Update your offer on ${item!.name}`
          : isCollection ? `Offer on any ${collection.meta.name}` : `Offer on ${item!.name}`
      }
      footer={
        done ? (
          <button type="button" onClick={close} className="btn-ink h-12! w-full">Done</button>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={!price || insufficient || flow.running || !flow.account || !dirty}
            className="btn-iris h-12! w-full"
          >
            {flow.running
              ? "Working…"
              : !flow.account
                ? "Connect wallet"
                : insufficient
                  ? `Not enough ${currency.symbol}`
                  : isUpdate
                    ? dirty ? "Update offer" : "No changes"
                    : "Make offer"}
          </button>
        )
      }
    >
      {done ? (
        <SuccessPanel
          title={isUpdate ? "Offer updated" : "Offer placed"}
          body={
            isUpdate
              ? "Your previous offer was cancelled and its escrow refunded. The new offer is live."
              : isCollection
                ? "Any holder can accept it. Unfilled items are refunded when you cancel."
                : "The owner can accept it any time before it expires. Cancel to get your funds back."
          }
          hash={flow.lastHash}
        />
      ) : (
        <div className="space-y-5">
          {item && <ItemRow item={item} />}
          {item && listed && (
            <p className="-mt-2 text-[11.5px] text-ink-soft">
              Listed for <PriceTag amount={listed.price} currency={currencyOf(registry, listed.currency)} className="font-semibold text-ink" />
            </p>
          )}
          {existing && (
            <p className="flex items-start gap-2 rounded-2xl bg-warning/10 px-3.5 py-3 text-[11.5px] leading-5 text-warning-ink">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              This is your open offer. Updating it cancels the old offer and refunds its escrow before placing the new one.
            </p>
          )}
          {!item && (
            <p className="flex items-start gap-2 rounded-2xl bg-lilac/40 px-3.5 py-3 text-[11.5px] leading-5 text-lilac-ink">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              A collection offer can be accepted by any holder of {collection.meta.name}, once per item, up to the quantity you choose.
            </p>
          )}

          <PointsReward
            collection={collection}
            activity={isCollection ? "collection_offer" : "offer"}
            variant="block"
          />

          <div className="grid grid-cols-2 gap-2 text-[11.5px]">
            <div className="rounded-2xl border border-ink/[0.07] bg-cream/50 px-3.5 py-2.5">
              <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">Floor</p>
              <p className="mt-1 font-semibold text-ink">
                {floor ? <PriceTag amount={floor.price} currency={currencyOf(registry, floor.currency)} /> : "—"}
              </p>
            </div>
            <div className="rounded-2xl border border-ink/[0.07] bg-cream/50 px-3.5 py-2.5">
              <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">Best offer</p>
              <p className="mt-1 font-semibold text-ink">
                {bestOffer ? <PriceTag amount={bestOffer.price} currency={currencyOf(registry, bestOffer.currency)} /> : "—"}
              </p>
            </div>
          </div>

          <div>
            <FieldLabel>Pay with</FieldLabel>
            <CurrencyToggle currencies={accepted} value={currencyAddress} onChange={setCurrencyAddress} disabled={flow.running} />
          </div>

          <div className={cn("grid gap-3", isCollection && "grid-cols-[1fr_auto]")}>
            <div>
              <FieldLabel htmlFor="offer-price" hint={balance !== undefined ? `Balance ${formatAmount(balance, currency.decimals)} ${currency.symbol}` : undefined}>
                {isCollection ? "Price per item" : "Offer amount"}
              </FieldLabel>
              <div className="relative">
                <input
                  id="offer-price"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  value={priceValue}
                  disabled={flow.running}
                  onChange={(event) => setPriceInput(event.target.value.replace(/[^0-9.]/g, ""))}
                  className="field pr-20 font-header text-lg font-bold tabular-nums"
                  data-autofocus
                />
                <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 font-mono text-[11px] text-ink-mute">
                  {currency.symbol}
                </span>
              </div>
            </div>
            {isCollection && (
              <div>
                <FieldLabel>Quantity</FieldLabel>
                <div className="flex h-12 items-center rounded-[14px] border border-ink/[0.14] bg-paper/90">
                  <button type="button" aria-label="Fewer" disabled={quantity <= 1 || flow.running} onClick={() => setQuantity((q) => Math.max(1, q - 1))} className="flex size-12 items-center justify-center text-ink-mute hover:text-ink disabled:opacity-30">
                    <Minus className="size-3.5" />
                  </button>
                  <span className="w-8 text-center font-header font-bold tabular-nums text-ink">{quantity}</span>
                  <button type="button" aria-label="More" disabled={quantity >= 100 || flow.running} onClick={() => setQuantity((q) => Math.min(100, q + 1))} className="flex size-12 items-center justify-center text-ink-mute hover:text-ink disabled:opacity-30">
                    <Plus className="size-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
          {priceValue && !price && <p className="-mt-3 text-[11px] text-danger-ink">Enter a valid amount above zero.</p>}

          <div>
            <FieldLabel htmlFor="offer-duration">Expires after</FieldLabel>
            <DurationSelect
              id="offer-duration"
              value={effectiveDuration}
              onChange={setDuration}
              disabled={flow.running}
              extra={existing ? { seconds: defaultDuration, label: `Keep current expiry (${timeLeft(existing.expiry)})` } : undefined}
            />
          </div>

          <div className="flex items-center justify-between rounded-2xl border border-ink/[0.07] bg-cream/50 px-4 py-3.5">
            <span className="text-[12px] text-ink-soft">Total held in escrow</span>
            <span className="font-header text-[15px] font-extrabold text-ink"><PriceTag amount={total} currency={currency} compact={false} /></span>
          </div>

          {(flow.running || flow.error) && <StepList steps={steps} statuses={flow.statuses} />}
          <FormError message={flow.error} />
        </div>
      )}
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* Checkout (single buy or cart)                                              */
/* -------------------------------------------------------------------------- */

export interface CheckoutLine {
  listing: MarketListing;
  item: DialogItem;
}

export function CheckoutDialog({
  open,
  onClose,
  lines,
  fromCart = false,
}: {
  open: boolean;
  onClose: () => void;
  lines: CheckoutLine[];
  fromCart?: boolean;
}) {
  const { registry } = useCurrencies();
  const { address } = useAccount();
  const flow = useTxFlow();
  const removeMany = useCart((s) => s.removeMany);
  const [done, setDone] = useState(false);
  // Listings turn invalid the moment they sell; remember what was bought.
  const [bought, setBought] = useState<{ count: number; name?: string } | null>(null);

  const purchasable = lines.filter((line) => line.listing.valid && !sameAddress(line.listing.seller, address));
  const totals = useMemo(() => {
    const map = new Map<string, bigint>();
    for (const line of purchasable) {
      const key = line.listing.currency.toLowerCase();
      map.set(key, (map.get(key) ?? 0n) + line.listing.price);
    }
    return map;
  }, [purchasable]);
  const ethTotal = totals.get(NATIVE_CURRENCY.toLowerCase()) ?? 0n;
  const eth = useBalance({ address, query: { enabled: Boolean(address) } });
  const tokenTotals = [...totals.entries()].filter(([key]) => key !== NATIVE_CURRENCY.toLowerCase());
  const ariwaInfo = tokenTotals[0] ? currencyOf(registry, tokenTotals[0][0] as Address) : null;
  const tokenBalance = useWalletBalance(ariwaInfo ?? currencyOf(registry, NATIVE_CURRENCY), ariwaInfo ? address : undefined);
  const insufficientEth = eth.data !== undefined && ethTotal > eth.data.value;
  const insufficientToken = ariwaInfo !== null && tokenBalance !== undefined && (tokenTotals[0]?.[1] ?? 0n) > tokenBalance;

  const steps: RunnableStep[] = useMemo(() => {
    if (!flow.client || !flow.account || purchasable.length === 0) return [];
    const approvals = tokenTotals.map(([token, amount]) => {
      const info = currencyOf(registry, token as Address);
      return approveTokenStep(flow.client!, flow.account!, info.address, amount, info.symbol);
    });
    if (purchasable.length === 1) {
      const listing = purchasable[0].listing;
      return [
        ...approvals,
        marketStep("buy", "Complete purchase", "buy", [listing.id], listing.currency === NATIVE_CURRENCY ? listing.price : undefined),
      ];
    }
    return [
      ...approvals,
      marketStep(
        "buy",
        `Buy ${purchasable.length} items`,
        "buyBatch",
        [purchasable.map((line) => line.listing.id), true],
        ethTotal > 0n ? ethTotal : undefined,
        "Items sold in the meantime are skipped and their ETH refunded.",
      ),
    ];
  }, [flow.client, flow.account, purchasable, tokenTotals, registry, ethTotal]);

  const close = () => {
    if (flow.running) return;
    flow.reset();
    setDone(false);
    setBought(null);
    onClose();
  };

  const submit = async () => {
    const snapshot = { count: purchasable.length, name: purchasable[0]?.item.name };
    const ok = await flow.run(steps, { success: purchasable.length > 1 ? "Purchase complete." : "You own it now." });
    if (ok) {
      setBought(snapshot);
      setDone(true);
      if (fromCart) removeMany(lines.map((line) => line.listing.id.toString()));
      else removeMany(purchasable.map((line) => line.listing.id.toString()));
    }
  };

  const unavailable = lines.length - purchasable.length;

  return (
    <Modal
      open={open}
      onClose={close}
      busy={flow.running}
      size="md"
      eyebrow="Checkout"
      title={lines.length > 1 ? `Buy ${lines.length} items` : "Complete purchase"}
      footer={
        done ? (
          <div className="grid grid-cols-2 gap-2">
            <Link href="/profile" onClick={close} className="btn-soft h-12!">Your items</Link>
            <button type="button" onClick={close} className="btn-ink h-12!">Done</button>
          </div>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={purchasable.length === 0 || insufficientEth || insufficientToken || flow.running || !flow.account}
            className="btn-iris h-12! w-full"
          >
            {flow.running
              ? "Working…"
              : !flow.account
                ? "Connect wallet"
                : purchasable.length === 0
                  ? "Nothing to buy"
                  : insufficientEth
                    ? "Not enough ETH"
                    : insufficientToken
                      ? `Not enough ${ariwaInfo?.symbol}`
                      : purchasable.length > 1
                        ? `Buy ${purchasable.length} items`
                        : "Buy now"}
          </button>
        )
      }
    >
      {done ? (
        <SuccessPanel
          title="It's yours"
          body={(bought?.count ?? 0) > 1 ? `Your ${bought!.count} new items are in your wallet.` : `${bought?.name ?? "The item"} is in your wallet.`}
          hash={flow.lastHash}
        />
      ) : (
        <div className="space-y-4">
          <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
            {lines.map((line) => {
              const own = sameAddress(line.listing.seller, address);
              const ok = line.listing.valid && !own;
              return (
                <ItemRow
                  key={line.listing.id.toString()}
                  item={line.item}
                  right={
                    <div className="text-right">
                      <p className={cn("text-[12.5px] font-semibold", ok ? "text-ink" : "text-ink-faint line-through")}>
                        <PriceTag amount={line.listing.price} currency={currencyOf(registry, line.listing.currency)} />
                      </p>
                      {!ok && <p className="text-[10px] text-danger-ink">{own ? "Your listing" : "No longer available"}</p>}
                    </div>
                  }
                />
              );
            })}
          </div>

          {unavailable > 0 && (
            <p className="flex items-start gap-2 text-[11.5px] leading-5 text-warning-ink">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
              {unavailable === 1 ? "One item is" : `${unavailable} items are`} no longer available and will be skipped.
            </p>
          )}

          <PointsRewardForItems
            items={lines.map((line) => line.item)}
            activity="sale"
            variant="block"
          />

          <dl className="space-y-2 rounded-2xl border border-ink/[0.07] bg-cream/50 px-4 py-3.5 text-[12px]">
            {[...totals.entries()].map(([key, amount]) => (
              <div key={key} className="flex justify-between gap-4">
                <dt className="text-ink-soft">Total in {currencyOf(registry, key as Address).symbol}</dt>
                <dd className="font-header text-[14px] font-extrabold text-ink">
                  <PriceTag amount={amount} currency={currencyOf(registry, key as Address)} compact={false} />
                </dd>
              </div>
            ))}
            {totals.size === 0 && <p className="text-ink-mute">Nothing purchasable.</p>}
          </dl>

          {(flow.running || flow.error) && <StepList steps={steps} statuses={flow.statuses} />}
          <FormError message={flow.error} />
        </div>
      )}
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* Accept an offer                                                            */
/* -------------------------------------------------------------------------- */

export function AcceptOfferDialog({
  open,
  onClose,
  offer,
  item,
}: {
  open: boolean;
  onClose: () => void;
  offer: MarketOffer;
  item: DialogItem;
}) {
  const { registry } = useCurrencies();
  const { feeBps } = useMarketSettings();
  const flow = useTxFlow();
  const [done, setDone] = useState(false);
  const currency = currencyOf(registry, offer.currency);

  const steps: RunnableStep[] = useMemo(() => {
    if (!flow.client || !flow.account) return [];
    return [
      approveCollectionStep(flow.client, flow.account, item.collection.address, item.collection.meta.name),
      marketStep("accept", "Accept offer", "acceptOffer", [offer.id, item.tokenId], undefined, "The item moves to the buyer and the escrowed funds to you."),
    ];
  }, [flow.client, flow.account, item, offer.id]);

  const close = () => {
    if (flow.running) return;
    flow.reset();
    setDone(false);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={close}
      busy={flow.running}
      eyebrow={offer.isCollectionOffer ? "Collection offer" : "Item offer"}
      title="Accept offer"
      footer={
        done ? (
          <button type="button" onClick={close} className="btn-ink h-12! w-full">Done</button>
        ) : (
          <button type="button" onClick={async () => setDone(await flow.run(steps, { success: "Offer accepted." }))} disabled={flow.running || !flow.account} className="btn-iris h-12! w-full">
            {flow.running ? "Working…" : "Accept offer"}
          </button>
        )
      }
    >
      {done ? (
        <SuccessPanel title="Sold" body={`${item.name} is on its way to its new owner and the proceeds are in your wallet.`} hash={flow.lastHash} />
      ) : (
        <div className="space-y-5">
          <ItemRow item={item} />
          <p className="text-[12px] text-ink-soft">
            From <span className="font-mono text-ink">{shortAddress(offer.bidder)}</span>
          </p>
          <FeeBreakdown price={offer.price} currency={currency} feeBps={feeBps} royaltyBps={item.collection.royaltyBps} />
          <PointsReward collection={item.collection} activity="sell" variant="block" />
          {(flow.running || flow.error) && <StepList steps={steps} statuses={flow.statuses} />}
          <FormError message={flow.error} />
        </div>
      )}
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* Transfer                                                                   */
/* -------------------------------------------------------------------------- */

export function TransferDialog({
  open,
  onClose,
  item,
  listed,
}: {
  open: boolean;
  onClose: () => void;
  item: DialogItem;
  listed: boolean;
}) {
  const flow = useTxFlow();
  const [to, setTo] = useState("");
  const [done, setDone] = useState(false);
  const valid = isAddress(to.trim()) && !sameAddress(to.trim(), flow.account);

  const steps: RunnableStep[] = useMemo(() => {
    if (!flow.account || !valid) return [];
    return [
      {
        id: "transfer",
        label: "Transfer item",
        hint: "Sends the item to the address above. This cannot be undone.",
        prepare: async () => ({
          address: item.collection.address,
          abi: ERC721_ABI as unknown as Abi,
          functionName: "safeTransferFrom",
          args: [flow.account!, to.trim() as Address, item.tokenId],
        }),
      },
    ];
  }, [flow.account, valid, to, item]);

  const close = () => {
    if (flow.running) return;
    flow.reset();
    setDone(false);
    setTo("");
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={close}
      busy={flow.running}
      size="sm"
      eyebrow="Transfer"
      title={`Send ${item.name}`}
      footer={
        done ? (
          <button type="button" onClick={close} className="btn-ink h-12! w-full">Done</button>
        ) : (
          <button type="button" disabled={!valid || flow.running} onClick={async () => setDone(await flow.run(steps, { success: "Transferred." }))} className="btn-ink h-12! w-full">
            {flow.running ? "Working…" : "Transfer"}
          </button>
        )
      }
    >
      {done ? (
        <SuccessPanel title="Transferred" body={`${item.name} now belongs to ${shortAddress(to)}.`} hash={flow.lastHash} />
      ) : (
        <div className="space-y-4">
          <ItemRow item={item} />
          <PointsReward collection={item.collection} activity="transfer" variant="block" />
          <div>
            <FieldLabel htmlFor="transfer-to">Recipient address</FieldLabel>
            <input
              id="transfer-to"
              value={to}
              onChange={(event) => setTo(event.target.value)}
              placeholder="0x…"
              spellCheck={false}
              autoComplete="off"
              className="field font-mono"
              data-autofocus
            />
            {to && !valid && <p className="mt-1.5 text-[11px] text-danger-ink">Enter a valid address that is not your own.</p>}
          </div>
          {listed && (
            <p className="flex items-start gap-2 text-[11.5px] leading-5 text-warning-ink">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
              This item is listed. Its listing stops working once it leaves your wallet.
            </p>
          )}
          {(flow.running || flow.error) && <StepList steps={steps} statuses={flow.statuses} />}
          <FormError message={flow.error} />
        </div>
      )}
    </Modal>
  );
}
