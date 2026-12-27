"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "@/components/ui/link";
import { useAccount, useReadContracts } from "wagmi";
import { isAddress, zeroAddress, type Address } from "viem";
import {
  AlertTriangle,
  ArrowUpRight,
  BadgeCheck,
  Check,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { adminAuthHeaders, useAdminAuth } from "@/lib/hooks/useAdminAuth";
import { ERC721_ABI, ERC721_INTERFACE_ID } from "@/lib/marketplace/abis";
import {
  ARIWA_TOKEN_ADDRESS,
  EXPLORER_URL,
  IS_MARKETPLACE_CONFIGURED,
  MARKETPLACE_ADDRESS,
  NATIVE_CURRENCY,
  RESERVED_SLUGS,
} from "@/lib/marketplace/config";
import { formatBps, sameAddress, shortAddress, timeAgo } from "@/lib/marketplace/format";
import {
  normalizeSlug,
  serializeCollectionMetadata,
  slugify,
  verificationFields,
  verificationTier,
} from "@/lib/marketplace/metadata";
import {
  currencyOf,
  useCurrencies,
  useMarketCollections,
  useMarketSettings,
} from "@/lib/marketplace/hooks/collections";
import { marketStep, txUrl, useTxFlow } from "@/lib/marketplace/hooks/flow";
import type { MarketplaceRequestRow, RequestStatus } from "@/lib/marketplace/requests";
import type { CollectionMetadata, MarketCollection, VerificationTier } from "@/lib/marketplace/types";
import { CollectionAvatar, FieldLabel, FormError, Modal, StepList, VerifiedBadge } from "@/components/marketplace/ui";
import { FeedbackCard } from "@/components/admin/MarketplaceFeedback";
import { MarketplacePointsAdmin } from "@/components/admin/MarketplacePointsAdmin";

export function MarketplaceAdmin() {
  const { address } = useAccount();
  const settings = useMarketSettings();
  const isOwner = sameAddress(settings.owner, address);

  if (!IS_MARKETPLACE_CONFIGURED) {
    return (
      <div className="rounded-[26px] border border-warning/25 bg-warning/[0.06] p-6 text-[13px] text-warning-ink">
        Set NEXT_PUBLIC_MARKETPLACE_ADDRESS after running scripts/deploy-marketplace.ts.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {settings.owner && !isOwner && (
        <div className="flex items-start gap-3 rounded-[22px] border border-warning/25 bg-warning/[0.06] px-5 py-4 text-[12.5px] text-warning-ink">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          The connected wallet is not the marketplace owner ({shortAddress(settings.owner)}). You can review requests, but on-chain actions are disabled.
        </div>
      )}
      <SettingsCard isOwner={isOwner} />
      <MarketplacePointsAdmin />
      <CollectionsCard isOwner={isOwner} />
      <RequestsCard isOwner={isOwner} />
      <FeedbackCard />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                   */
/* -------------------------------------------------------------------------- */

function SettingsCard({ isOwner }: { isOwner: boolean }) {
  const settings = useMarketSettings();
  const { registry } = useCurrencies();
  const flow = useTxFlow();
  const [feeInput, setFeeInput] = useState<string | null>(null);
  const [recipientInput, setRecipientInput] = useState<string | null>(null);
  const fee = feeInput ?? (settings.feeBps !== undefined ? String(settings.feeBps / 100) : "");
  const recipient = recipientInput ?? settings.feeRecipient ?? "";
  const feeBps = Math.round(Number(fee) * 100);
  const feeValid = fee !== "" && Number.isFinite(feeBps) && feeBps >= 0 && feeBps <= 1000;
  const recipientValid = isAddress(recipient);
  const dirty = (feeInput !== null && feeBps !== settings.feeBps) || (recipientInput !== null && !sameAddress(recipient, settings.feeRecipient));

  const knownCurrencies: Address[] = [NATIVE_CURRENCY, ...(ARIWA_TOKEN_ADDRESS ? [ARIWA_TOKEN_ADDRESS] : [])];
  const allowed = new Set((settings.currencyAddresses ?? []).map((a) => a.toLowerCase()));
  const extra = (settings.currencyAddresses ?? []).filter((a) => !knownCurrencies.some((k) => sameAddress(k, a)));

  return (
    <section className="ui-container rounded-[26px] p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">Marketplace settings</h3>
          <p className="mt-1 font-mono text-[10.5px] text-ink-mute">
            <a href={`${EXPLORER_URL}/address/${MARKETPLACE_ADDRESS}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-iris-deep">
              {MARKETPLACE_ADDRESS} <ArrowUpRight className="size-3" />
            </a>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className={cn("pill", settings.paused ? "!text-warning-ink" : "!text-success-ink")}>
            <span className={cn("size-1.5 rounded-full", settings.paused ? "bg-warning" : "bg-success")} />
            {settings.paused === undefined ? "…" : settings.paused ? "Paused" : "Live"}
          </span>
          <button
            type="button"
            disabled={!isOwner || flow.running || settings.paused === undefined}
            onClick={() =>
              flow.run([marketStep("pause", settings.paused ? "Resume trading" : "Pause trading", settings.paused ? "unpause" : "pause", [])], {
                success: settings.paused ? "Trading resumed." : "Trading paused.",
              })
            }
            className={cn("h-10! px-4! text-[11px]!", settings.paused ? "btn-iris" : "btn-soft")}
          >
            {settings.paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
            {settings.paused ? "Resume" : "Pause all trading"}
          </button>
        </div>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <div>
          <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-ink-mute">Platform fee</p>
          <div className="mt-2 grid grid-cols-[110px_minmax(0,1fr)] gap-2">
            <div className="relative">
              <input value={fee} onChange={(e) => setFeeInput(e.target.value.replace(/[^0-9.]/g, ""))} className="field pr-7" aria-label="Fee percent" disabled={!isOwner} />
              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-ink-mute">%</span>
            </div>
            <input value={recipient} onChange={(e) => setRecipientInput(e.target.value.trim())} className="field font-mono text-[12px]" aria-label="Fee recipient" placeholder="Fee recipient 0x…" disabled={!isOwner} />
          </div>
          {!feeValid && fee !== "" && <p className="mt-1.5 text-[11px] text-danger-ink">Between 0 and 10%.</p>}
          {recipient && !recipientValid && <p className="mt-1.5 text-[11px] text-danger-ink">Invalid address.</p>}
          <button
            type="button"
            disabled={!isOwner || !dirty || !feeValid || !recipientValid || flow.running}
            onClick={async () => {
              const ok = await flow.run([marketStep("fee", "Update fee", "setFee", [feeBps, recipient as Address])], { success: "Fee updated." });
              if (ok) {
                setFeeInput(null);
                setRecipientInput(null);
              }
            }}
            className="btn-ink mt-3 h-10! px-4! text-[11px]!"
          >
            Save fee
          </button>
        </div>

        <div>
          <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-ink-mute">Payment currencies</p>
          <div className="mt-2 space-y-2">
            {[...knownCurrencies, ...extra].map((currencyAddress) => {
              const info = currencyOf(registry, currencyAddress);
              const on = allowed.has(currencyAddress.toLowerCase());
              return (
                <div key={currencyAddress} className="flex items-center justify-between rounded-2xl border border-ink/[0.07] bg-cream/50 px-4 py-2.5">
                  <span className="text-[12.5px] font-semibold text-ink">
                    {info.symbol} <span className="font-mono text-[10px] font-normal text-ink-mute">{currencyAddress === zeroAddress ? "native" : shortAddress(currencyAddress)}</span>
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={`${on ? "Disable" : "Enable"} ${info.symbol}`}
                    disabled={!isOwner || flow.running}
                    onClick={() => flow.run([marketStep(`cur-${currencyAddress}`, `${on ? "Disable" : "Enable"} ${info.symbol}`, "setCurrency", [currencyAddress, !on])], { success: `${info.symbol} ${on ? "disabled" : "enabled"}.` })}
                    className={cn("relative h-6 w-11 rounded-full transition", on ? "bg-success" : "bg-ink/15")}
                  >
                    <span className={cn("absolute top-0.5 size-5 rounded-full bg-white shadow transition", on ? "left-[22px]" : "left-0.5")} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <FormError message={flow.error} />
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Collections                                                                */
/* -------------------------------------------------------------------------- */

interface EditorInitial {
  address?: string;
  meta?: Partial<CollectionMetadata>;
  royaltyBps?: number;
  royaltyReceiver?: string;
  enabled?: boolean;
}

function CollectionsCard({ isOwner }: { isOwner: boolean }) {
  const { data: collections, isLoading, refetch } = useMarketCollections();
  const [editing, setEditing] = useState<MarketCollection | null>(null);
  const [adding, setAdding] = useState(false);

  return (
    <section className="ui-container overflow-hidden rounded-[26px]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink/[0.08] px-6 py-4">
        <h3 className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">
          Collections <span className="font-mono text-[10px] font-normal text-ink-mute">({collections?.length ?? 0})</span>
        </h3>
        <div className="flex gap-2">
          <button type="button" onClick={() => void refetch()} className="btn-ghost h-9! px-3! text-[11px]!" aria-label="Refresh">
            <RefreshCw className="size-3.5" />
          </button>
          <button type="button" disabled={!isOwner} onClick={() => setAdding(true)} className="btn-iris h-9! px-4! text-[11px]!">
            <Plus className="size-3.5" /> Launch collection
          </button>
        </div>
      </div>
      {isLoading ? (
        <div className="flex justify-center py-10"><Loader2 className="size-4 animate-spin text-ink-mute" /></div>
      ) : (collections ?? []).length === 0 ? (
        <p className="px-6 py-10 text-center text-[12px] text-ink-mute">No collections launched yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left text-[12px]">
            <thead>
              <tr className="border-b border-ink/[0.06] font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
                <th className="px-6 py-3 font-medium">Collection</th>
                <th className="px-3 py-3 font-medium">Contract</th>
                <th className="px-3 py-3 font-medium">Creator earnings</th>
                <th className="px-3 py-3 font-medium">Verification</th>
                <th className="px-3 py-3 font-medium">Status</th>
                <th className="px-6 py-3" />
              </tr>
            </thead>
            <tbody>
              {collections!.map((c) => (
                <tr key={c.address} className="border-b border-ink/[0.05] last:border-0">
                  <td className="px-6 py-3">
                    <Link href={`/marketplace/${c.slug}`} target="_blank" className="flex items-center gap-3 hover:text-iris-deep">
                      <CollectionAvatar src={c.meta.image} name={c.meta.name} className="size-9 rounded-xl" />
                      <span>
                        <span className="block text-[13px] font-semibold text-ink">{c.meta.name}</span>
                        <span className="block font-mono text-[10px] text-ink-mute">/{c.slug}{c.meta.featured ? " · featured" : ""}</span>
                      </span>
                    </Link>
                  </td>
                  <td className="px-3 py-3 font-mono text-ink-soft">{shortAddress(c.address)}</td>
                  <td className="px-3 py-3 text-ink-soft">
                    {formatBps(c.royaltyBps)}
                    {c.royaltyBps > 0 && <span className="ml-1 font-mono text-[10px] text-ink-mute">→ {shortAddress(c.royaltyReceiver)}</span>}
                  </td>
                  <td className="px-3 py-3">
                    <VerificationControl collection={c} isOwner={isOwner} />
                  </td>
                  <td className="px-3 py-3">
                    <span className={cn("rounded-full px-2.5 py-1 text-[10.5px] font-semibold", c.enabled ? "bg-success/12 text-success-ink" : "bg-warning/12 text-warning-ink")}>
                      {c.enabled ? "Trading" : "Paused"}
                    </span>
                  </td>
                  <td className="px-6 py-3 text-right">
                    <button type="button" disabled={!isOwner} onClick={() => setEditing(c)} className="btn-ghost h-8! px-3! text-[11px]!">
                      <Pencil className="size-3" /> Edit
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {adding && <CollectionEditor mode="add" onClose={() => setAdding(false)} existing={collections ?? []} />}
      {editing && (
        <CollectionEditor
          mode="edit"
          onClose={() => setEditing(null)}
          existing={collections ?? []}
          initial={{
            address: editing.address,
            meta: editing.meta,
            royaltyBps: editing.royaltyBps,
            royaltyReceiver: editing.royaltyReceiver,
            enabled: editing.enabled,
          }}
        />
      )}
    </section>
  );
}

const VERIFICATION_OPTIONS: { tier: VerificationTier; label: string; hint: string }[] = [
  { tier: "none", label: "None", hint: "No badge" },
  { tier: "standard", label: "Verified", hint: "Standard verified badge" },
  { tier: "gold", label: "Gold", hint: "Gold badge, for official and flagship collections" },
];

function VerificationPicker({
  value,
  onChange,
  label,
  disabled,
  busyTier,
}: {
  value: VerificationTier;
  onChange: (tier: VerificationTier) => void;
  label: string;
  disabled?: boolean;
  /** Tier being written on-chain right now. */
  busyTier?: VerificationTier | null;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex gap-0.5 rounded-full border border-ink/[0.08] bg-ink/[0.04] p-0.5">
      {VERIFICATION_OPTIONS.map((option) => {
        const active = option.tier === value;
        return (
          <button
            key={option.tier}
            type="button"
            aria-pressed={active}
            title={option.hint}
            disabled={disabled}
            onClick={() => !active && onChange(option.tier)}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[10.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-60",
              active ? "bg-paper text-ink shadow-sm ring-1 ring-ink/[0.08]" : "text-ink-mute hover:text-ink",
            )}
          >
            {busyTier === option.tier ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <span aria-hidden="true" className="contents">
                <VerifiedBadge meta={verificationFields(option.tier)} className="size-3.5" />
              </span>
            )}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * One-click verification for a collection. The badge is stored in the
 * collection's on-chain metadata alongside `featured`, so the owner wallet is
 * the only one who can grant or remove it.
 */
function VerificationControl({ collection, isOwner }: { collection: MarketCollection; isOwner: boolean }) {
  const flow = useTxFlow();
  const [saving, setSaving] = useState<VerificationTier | null>(null);
  // Optimistic value shown until the refreshed collection metadata arrives. It
  // is keyed by the prop value it was based on, so a real refresh always wins.
  const [pending, setPending] = useState<{ prop: VerificationTier; next: VerificationTier } | null>(null);
  const current = verificationTier(collection.meta);
  const shown = pending && pending.prop === current ? pending.next : current;

  const change = async (next: VerificationTier) => {
    if (flow.running) return;
    const { name } = collection.meta;
    setSaving(next);
    const ok = await flow.run(
      [
        marketStep("verified", next === "none" ? "Remove verification" : "Update verification", "updateCollection", [
          collection.address,
          collection.enabled,
          collection.royaltyBps,
          collection.royaltyReceiver,
          serializeCollectionMetadata({ ...collection.meta, ...verificationFields(next) }),
        ]),
      ],
      {
        success:
          next === "none"
            ? `${name} is no longer verified.`
            : `${name} now has the ${next === "gold" ? "gold" : "verified"} badge.`,
      },
    );
    setSaving(null);
    if (ok) setPending({ prop: current, next });
  };

  return (
    <VerificationPicker
      label={`Verification for ${collection.meta.name}`}
      value={shown}
      onChange={(next) => void change(next)}
      disabled={!isOwner || flow.running}
      busyTier={saving}
    />
  );
}

export function CollectionEditor({
  mode,
  onClose,
  existing,
  initial,
  onLaunched,
}: {
  mode: "add" | "edit";
  onClose: () => void;
  existing: MarketCollection[];
  initial?: EditorInitial;
  onLaunched?: (hash: string | null, address: string) => Promise<void> | void;
}) {
  const flow = useTxFlow();
  const meta = initial?.meta ?? {};
  const [address, setAddress] = useState(initial?.address ?? "");
  const [name, setName] = useState(meta.name ?? "");
  const [slug, setSlug] = useState(meta.slug && !isAddress(meta.slug) ? meta.slug : slugify(meta.name ?? ""));
  const [description, setDescription] = useState(meta.description ?? "");
  const [image, setImage] = useState(meta.image ?? "");
  const [banner, setBanner] = useState(meta.banner ?? "");
  const [website, setWebsite] = useState(meta.website ?? "");
  const [x, setX] = useState(meta.x ?? "");
  const [discord, setDiscord] = useState(meta.discord ?? "");
  const [telegram, setTelegram] = useState(meta.telegram ?? "");
  const [manifest, setManifest] = useState(meta.manifest ?? "");
  const [thumbnail, setThumbnail] = useState(meta.thumbnail ?? "");
  const [startTokenId, setStartTokenId] = useState(meta.startTokenId !== undefined ? String(meta.startTokenId) : "");
  const [supply, setSupply] = useState(meta.supply !== undefined ? String(meta.supply) : "");
  const [featured, setFeatured] = useState(Boolean(meta.featured));
  const [verification, setVerification] = useState<VerificationTier>(verificationTier(meta));
  const [royalty, setRoyalty] = useState(String((initial?.royaltyBps ?? 0) / 100));
  const [royaltyReceiver, setRoyaltyReceiver] = useState(
    initial?.royaltyReceiver && initial.royaltyReceiver !== zeroAddress ? initial.royaltyReceiver : "",
  );
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [done, setDone] = useState(false);

  const target = address.trim() as Address;
  const check = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: target, abi: ERC721_ABI, functionName: "supportsInterface", args: [ERC721_INTERFACE_ID] },
      { address: target, abi: ERC721_ABI, functionName: "name" },
    ],
    query: { enabled: mode === "add" && isAddress(target) },
  });
  const isErc721 = check.data?.[0]?.status === "success" && check.data[0].result === true;
  const onchainName = check.data?.[1]?.status === "success" ? (check.data[1].result as string) : undefined;

  const royaltyBps = Math.round(Number(royalty || "0") * 100);
  const slugValue = normalizeSlug(slug);
  const slugTaken = existing.some((c) => c.slug === slugValue && !sameAddress(c.address, initial?.address));
  const errors = {
    address: mode === "add" && (!isAddress(target) ? "Enter a contract address" : check.isSuccess && !isErc721 ? "Not an ERC-721 contract" : existing.some((c) => sameAddress(c.address, target)) ? "Already launched" : null),
    name: name.trim().length < 2 ? "Add a name" : null,
    slug: !slugValue ? "Lowercase letters, numbers, dashes" : RESERVED_SLUGS.has(slugValue) ? "Reserved word" : slugTaken ? "Slug already used" : null,
    royalty: !Number.isFinite(royaltyBps) || royaltyBps < 0 || royaltyBps > 1000 ? "0–10%" : null,
    royaltyReceiver: royaltyBps > 0 && !isAddress(royaltyReceiver) ? "Receiver required" : null,
    thumbnail: thumbnail && !thumbnail.includes("{id}") ? "Must contain {id}" : null,
  };
  const valid = Object.values(errors).every((e) => !e);

  const metadata = serializeCollectionMetadata({
        name: name.trim(),
        slug: slugValue ?? "",
        description: description.trim() || undefined,
        image: image.trim() || undefined,
        banner: banner.trim() || undefined,
        website: website.trim() || undefined,
        x: x.trim() || undefined,
        discord: discord.trim() || undefined,
        telegram: telegram.trim() || undefined,
        manifest: manifest.trim() || undefined,
        thumbnail: thumbnail.trim() || undefined,
        startTokenId: startTokenId ? Number(startTokenId) : undefined,
        supply: supply ? Number(supply) : undefined,
        featured: featured || undefined,
        ...verificationFields(verification),
      });

  const receiver = royaltyBps > 0 ? (royaltyReceiver as Address) : zeroAddress;
  const steps = [
    mode === "add"
      ? marketStep("launch", "Launch collection", "addCollection", [target, royaltyBps, receiver, metadata], undefined, "Trading opens as soon as this confirms.")
      : marketStep("update", "Save collection", "updateCollection", [target, enabled, royaltyBps, receiver, metadata]),
  ];

  const submit = async () => {
    const ok = await flow.run(steps, { success: mode === "add" ? "Collection launched." : "Collection updated." });
    if (ok) {
      setDone(true);
      await onLaunched?.(flow.getLastHash(), target);
    }
  };

  const field = (label: string, value: string, setter: (v: string) => void, props: React.InputHTMLAttributes<HTMLInputElement> & { error?: string | null } = {}) => {
    const { error, ...rest } = props;
    return (
      <div>
        <FieldLabel>{label}</FieldLabel>
        <input value={value} onChange={(e) => setter(e.target.value)} className={cn("field", error && "!border-danger/50")} {...rest} />
        {error && <p className="mt-1 text-[10.5px] text-danger-ink">{error}</p>}
      </div>
    );
  };

  return (
    <Modal
      open
      size="lg"
      busy={flow.running}
      onClose={onClose}
      eyebrow={mode === "add" ? "Launch" : "Edit"}
      title={mode === "add" ? "Launch a collection" : `Edit ${initial?.meta?.name ?? "collection"}`}
      footer={
        done ? (
          <button type="button" onClick={onClose} className="btn-ink h-12! w-full">Done</button>
        ) : (
          <button type="button" disabled={!valid || flow.running} onClick={submit} className="btn-iris h-12! w-full">
            {flow.running ? <Loader2 className="size-4 animate-spin" /> : mode === "add" ? <Rocket className="size-4" /> : <Check className="size-4" />}
            {mode === "add" ? "Launch on-chain" : "Save on-chain"}
          </button>
        )
      }
    >
      {done ? (
        <div className="flex flex-col items-center py-6 text-center">
          <span className="flex size-14 items-center justify-center rounded-full bg-success/12 text-success"><BadgeCheck className="size-7" /></span>
          <p className="mt-4 font-header text-xl font-extrabold text-ink">{mode === "add" ? "Collection is live" : "Saved"}</p>
          {flow.lastHash && (
            <a href={txUrl(flow.lastHash)} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1 font-mono text-[11px] text-iris-deep hover:underline">
              View transaction <ArrowUpRight className="size-3" />
            </a>
          )}
          {slugValue && (
            <Link href={`/marketplace/${slugValue}`} target="_blank" className="btn-soft mt-5 h-10! px-4! text-[12px]!">Open collection page</Link>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {mode === "add" ? (
            <div>
              {field("Contract address", address, setAddress, { placeholder: "0x…", className: "field font-mono", error: address ? errors.address || null : null, spellCheck: false })}
              {isErc721 && onchainName && <p className="mt-1.5 text-[11px] text-success-ink">ERC-721: {onchainName}</p>}
            </div>
          ) : (
            <div className="flex items-center justify-between rounded-2xl border border-ink/[0.07] bg-cream/50 px-4 py-3">
              <span className="font-mono text-[11px] text-ink-soft">{initial?.address}</span>
              <label className="flex items-center gap-2 text-[12px] font-semibold text-ink">
                <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="size-4 accent-[var(--ariwa-iris)]" />
                Trading enabled
              </label>
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            {field("Name", name, (v) => {
              setName(v);
              if (mode === "add" && (!slug || slug === slugify(name))) setSlug(slugify(v));
            }, { error: name ? errors.name : null })}
            {field("Slug", slug, (v) => setSlug(v.toLowerCase().replace(/[^a-z0-9-]/g, "")), { className: "field font-mono", error: errors.slug })}
          </div>
          <div>
            <FieldLabel>Description</FieldLabel>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={4000} className="field resize-y py-3 leading-6" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {field("Logo image", image, setImage, { placeholder: "https://, ipfs:// or /path" })}
            {field("Banner image", banner, setBanner, { placeholder: "Optional — mosaic if empty" })}
            {field("Website", website, setWebsite, { placeholder: "https://" })}
            {field("X", x, setX, { placeholder: "https://x.com/…" })}
            {field("Discord", discord, setDiscord, { placeholder: "https://discord.gg/…" })}
            {field("Telegram", telegram, setTelegram, { placeholder: "https://t.me/…" })}
          </div>
          <div className="grid gap-4 sm:grid-cols-[120px_minmax(0,1fr)]">
            {field("Creator %", royalty, (v) => setRoyalty(v.replace(/[^0-9.]/g, "")), { error: errors.royalty })}
            {field("Earnings receiver", royaltyReceiver, setRoyaltyReceiver, { placeholder: royaltyBps > 0 ? "0x…" : "Not needed at 0%", className: "field font-mono", disabled: royaltyBps === 0, error: errors.royaltyReceiver })}
          </div>
          <details className="rounded-2xl border border-ink/[0.07] bg-cream/40 px-4 py-3">
            <summary className="cursor-pointer text-[12px] font-semibold text-ink">Advanced: static assets & supply</summary>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {field("Trait manifest", manifest, setManifest, { placeholder: "/marketplace/<slug>/manifest.json" })}
              {field("Thumbnail template", thumbnail, setThumbnail, { placeholder: "/marketplace/<slug>/thumbs/{id}.webp", error: errors.thumbnail })}
              {field("First token ID", startTokenId, (v) => setStartTokenId(v.replace(/\D/g, "")), { placeholder: "auto" })}
              {field("Supply", supply, (v) => setSupply(v.replace(/\D/g, "")), { placeholder: "auto (totalSupply)" })}
            </div>
            <p className="mt-3 text-[10.5px] leading-5 text-ink-mute">
              Build a manifest and thumbnails with <code className="font-mono">scripts/build-marketplace-assets.mjs</code> to enable trait filters, rarity and instant images.
            </p>
          </details>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <label className="flex items-center gap-2 text-[12px] font-semibold text-ink">
              <input type="checkbox" checked={featured} onChange={(e) => setFeatured(e.target.checked)} className="size-4 accent-[var(--ariwa-iris)]" />
              Feature on the marketplace home
            </label>
          </div>
          <div>
            <FieldLabel>Verification</FieldLabel>
            <VerificationPicker label="Verification" value={verification} onChange={setVerification} disabled={flow.running} />
            <p className="mt-2 text-[10.5px] leading-5 text-ink-mute">
              Only you can grant a badge. It shows next to the collection name across the marketplace; keep gold for official and flagship collections.
            </p>
          </div>
          {(flow.running || flow.error) && <StepList steps={steps} statuses={flow.statuses} />}
          <FormError message={flow.error} />
        </div>
      )}
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* Requests                                                                   */
/* -------------------------------------------------------------------------- */

function hostOf(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

const STATUS_TONE: Record<RequestStatus, string> = {
  pending: "bg-butter text-butter-ink",
  reviewing: "bg-sky text-sky-ink",
  approved: "bg-mint text-mint-ink",
  rejected: "bg-blush text-blush-ink",
  launched: "bg-success/15 text-success-ink",
};

function RequestsCard({ isOwner }: { isOwner: boolean }) {
  const { getAdminAuth, wallet } = useAdminAuth();
  const { data: collections, refetch: refetchCollections } = useMarketCollections();
  const [filter, setFilter] = useState<RequestStatus | "all">("pending");
  const [requests, setRequests] = useState<MarketplaceRequestRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [setupRequired, setSetupRequired] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [launching, setLaunching] = useState<MarketplaceRequestRow | null>(null);
  const [rejecting, setRejecting] = useState<MarketplaceRequestRow | null>(null);
  const [rejectNote, setRejectNote] = useState("");

  const load = useCallback(async () => {
    if (!wallet) return;
    setLoading(true);
    setError(null);
    try {
      const auth = await getAdminAuth();
      const params = filter === "all" ? "" : `?status=${filter}`;
      const response = await fetch(`/api/admin/marketplace/requests${params}`, { headers: adminAuthHeaders(auth) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(response.status === 401 ? "Admin signature rejected. Reconnect the admin wallet." : body.error || `HTTP ${response.status}`);
      setRequests(body.requests ?? []);
      setSetupRequired(body.setupRequired ? body.migration : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load requests");
    } finally {
      setLoading(false);
    }
  }, [wallet, getAdminAuth, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const update = async (id: string, patch: { status?: RequestStatus; admin_notes?: string | null; launch_tx?: string | null }) => {
    setBusy(id);
    try {
      const auth = await getAdminAuth();
      const response = await fetch(`/api/admin/marketplace/requests/${id}`, {
        method: "PATCH",
        headers: { ...adminAuthHeaders(auth), "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
      setRequests((prev) => prev.map((r) => (r.id === id ? body.request : r)).filter((r) => filter === "all" || r.status === filter));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
      return false;
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="ui-container overflow-hidden rounded-[26px]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink/[0.08] px-6 py-4">
        <div>
          <h3 className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">Listing requests</h3>
          <p className="mt-0.5 text-[11.5px] text-ink-mute">Creators asking to list an existing collection. Nothing goes live until you launch it.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1 rounded-full bg-ink/[0.04] p-1">
            {(["pending", "reviewing", "approved", "launched", "rejected", "all"] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setFilter(s)}
                className={cn("rounded-full px-3 py-1.5 text-[10px] font-semibold capitalize transition", filter === s ? "bg-ink text-cream" : "text-ink-mute hover:text-ink")}
              >
                {s}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => void load()} className="btn-ghost h-9! px-3! text-[11px]!" aria-label="Refresh requests">
            {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          </button>
        </div>
      </div>

      {setupRequired && (
        <div className="border-b border-warning/20 bg-warning/[0.06] px-6 py-3 text-[12px] text-warning-ink">
          The requests table is not set up yet. Apply <code className="font-mono">{setupRequired}</code> with <code className="font-mono">npm run db:migrate</code>.
        </div>
      )}
      {error && (
        <div className="flex items-center justify-between gap-3 border-b border-danger/20 bg-danger/[0.06] px-6 py-3 text-[12px] text-danger-ink">
          {error}
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss"><X className="size-3.5" /></button>
        </div>
      )}

      {loading && requests.length === 0 ? (
        <div className="flex justify-center py-10"><Loader2 className="size-4 animate-spin text-ink-mute" /></div>
      ) : requests.length === 0 ? (
        <p className="px-6 py-10 text-center text-[12px] text-ink-mute">No {filter === "all" ? "" : filter} requests.</p>
      ) : (
        <ul className="divide-y divide-ink/[0.06]">
          {requests.map((req) => (
            <li key={req.id} className="px-6 py-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex min-w-0 items-start gap-3.5">
                  <CollectionAvatar src={req.logo_url?.startsWith("ipfs://") ? `https://gateway.pinata.cloud/ipfs/${req.logo_url.slice(7)}` : req.logo_url ?? undefined} name={req.collection_name} className="size-12 rounded-2xl" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-header text-[15px] font-extrabold tracking-[-0.02em] text-ink">{req.collection_name}</p>
                      <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize", STATUS_TONE[req.status])}>{req.status}</span>
                    </div>
                    <a href={`${EXPLORER_URL}/token/${req.contract_address}`} target="_blank" rel="noopener noreferrer" className="mt-0.5 inline-flex items-center gap-1 font-mono text-[10.5px] text-iris-deep hover:underline">
                      {req.contract_address} <ArrowUpRight className="size-3" />
                    </a>
                    <p className="mt-1 text-[11px] text-ink-mute">
                      On-chain: {req.onchain_name ?? "?"} {req.onchain_symbol ? `(${req.onchain_symbol})` : ""} · {req.onchain_supply ?? "?"} minted · requested {timeAgo(Math.floor(new Date(req.created_at).getTime() / 1000))}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {req.status === "pending" && (
                    <button type="button" disabled={busy === req.id} onClick={() => update(req.id, { status: "reviewing" })} className="btn-ghost h-9! px-3! text-[11px]!">Start review</button>
                  )}
                  {req.status !== "launched" && req.status !== "rejected" && (
                    <>
                      <button type="button" disabled={busy === req.id} onClick={() => { setRejecting(req); setRejectNote(""); }} className="btn-ghost h-9! px-3! text-[11px]!">Reject</button>
                      <button type="button" disabled={!isOwner || busy === req.id} onClick={() => setLaunching(req)} className="btn-iris h-9! px-4! text-[11px]!">
                        <Rocket className="size-3.5" /> Approve & launch
                      </button>
                    </>
                  )}
                  {req.status === "launched" && (
                    <Link href={`/marketplace/${req.slug || req.contract_address}`} target="_blank" className="btn-soft h-9! px-3! text-[11px]!">Open <ArrowUpRight className="size-3" /></Link>
                  )}
                </div>
              </div>

              <p className="mt-3 max-w-3xl whitespace-pre-line text-[12.5px] leading-6 text-ink-soft">{req.description}</p>
              <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[11.5px] text-ink-soft">
                <span>Creator earnings: <strong className="text-ink">{formatBps(req.royalty_bps)}</strong>{req.royalty_receiver ? ` → ${shortAddress(req.royalty_receiver)}` : ""}</span>
                {req.creator_wallet && <span>Creator wallet: <span className="font-mono">{shortAddress(req.creator_wallet)}</span></span>}
                {req.contact_email && <a href={`mailto:${req.contact_email}`} className="text-iris-deep hover:underline">{req.contact_email}</a>}
                {req.contact_x && <a href={`https://x.com/${req.contact_x}`} target="_blank" rel="noopener noreferrer" className="text-iris-deep hover:underline">@{req.contact_x}</a>}
                {[req.website_url, req.x_url, req.discord_url, req.telegram_url].filter(Boolean).map((url) => (
                  <a key={url!} href={url!} target="_blank" rel="noopener noreferrer" className="text-iris-deep hover:underline">{hostOf(url!)}</a>
                ))}
              </div>
              {req.notes && <p className="mt-2 rounded-2xl bg-cream/60 px-3.5 py-2.5 text-[11.5px] leading-5 text-ink-soft">“{req.notes}”</p>}
              {req.admin_notes && <p className="mt-2 text-[11px] text-ink-mute">Admin note: {req.admin_notes}</p>}
              {req.launch_tx && (
                <a href={txUrl(req.launch_tx)} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 font-mono text-[10.5px] text-iris-deep hover:underline">
                  Launch tx {req.launch_tx.slice(0, 10)}… <ArrowUpRight className="size-3" />
                </a>
              )}
            </li>
          ))}
        </ul>
      )}

      {launching && (
        <CollectionEditor
          mode="add"
          existing={collections ?? []}
          onClose={() => setLaunching(null)}
          initial={{
            address: launching.contract_address,
            meta: {
              name: launching.collection_name,
              slug: launching.slug ?? slugify(launching.collection_name),
              description: launching.description,
              image: launching.logo_url ?? undefined,
              banner: launching.banner_url ?? undefined,
              website: launching.website_url ?? undefined,
              x: launching.x_url ?? undefined,
              discord: launching.discord_url ?? undefined,
              telegram: launching.telegram_url ?? undefined,
              supply: launching.onchain_supply && /^\d+$/.test(launching.onchain_supply) ? Number(launching.onchain_supply) : undefined,
            },
            royaltyBps: launching.royalty_bps,
            royaltyReceiver: launching.royalty_receiver ?? undefined,
          }}
          onLaunched={async (hash) => {
            await update(launching.id, { status: "launched", launch_tx: hash });
            void refetchCollections();
          }}
        />
      )}

      {rejecting && (
        <Modal
          open
          size="sm"
          onClose={() => setRejecting(null)}
          eyebrow="Reject"
          title={`Reject ${rejecting.collection_name}`}
          footer={
            <button
              type="button"
              disabled={busy === rejecting.id}
              onClick={async () => {
                if (await update(rejecting.id, { status: "rejected", admin_notes: rejectNote.trim() || null })) setRejecting(null);
              }}
              className="btn-ink h-12! w-full"
            >
              Reject request
            </button>
          }
        >
          <FieldLabel htmlFor="reject-note">Reason (shown to the creator)</FieldLabel>
          <textarea id="reject-note" value={rejectNote} onChange={(e) => setRejectNote(e.target.value)} rows={4} maxLength={4000} className="field resize-y py-3 leading-6" placeholder="e.g. We could not verify ownership of the contract." />
        </Modal>
      )}
    </section>
  );
}
