"use client";

import { useEffect, useState } from "react";
import Link from "@/components/ui/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAccount, useReadContracts } from "wagmi";
import { isAddress, type Address } from "viem";
import {
  ArrowRight,
  BadgeCheck,
  CheckCircle2,
  Clock,
  FileSearch,
  Loader2,
  Rocket,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { AriwaMarketplaceABI } from "@/lib/contracts/AriwaMarketplaceABI";
import { ERC721_ABI, ERC721_INTERFACE_ID } from "@/lib/marketplace/abis";
import { MARKETPLACE_ADDRESS } from "@/lib/marketplace/config";
import { slugify } from "@/lib/marketplace/metadata";
import { timeAgo } from "@/lib/marketplace/format";
import { FieldLabel, FormError } from "./ui";

type Form = {
  contract_address: string;
  collection_name: string;
  slug: string;
  description: string;
  logo_url: string;
  banner_url: string;
  website_url: string;
  x_url: string;
  discord_url: string;
  telegram_url: string;
  royalty: string;
  royalty_receiver: string;
  contact_email: string;
  contact_x: string;
  notes: string;
  company_website: string;
};

const EMPTY: Form = {
  contract_address: "",
  collection_name: "",
  slug: "",
  description: "",
  logo_url: "",
  banner_url: "",
  website_url: "",
  x_url: "",
  discord_url: "",
  telegram_url: "",
  royalty: "0",
  royalty_receiver: "",
  contact_email: "",
  contact_x: "",
  notes: "",
  company_website: "",
};

const STATUS_STYLE: Record<string, { label: string; tone: string; icon: typeof Clock }> = {
  pending: { label: "Pending review", tone: "bg-butter text-butter-ink", icon: Clock },
  reviewing: { label: "In review", tone: "bg-sky text-sky-ink", icon: FileSearch },
  approved: { label: "Approved", tone: "bg-mint text-mint-ink", icon: BadgeCheck },
  rejected: { label: "Not approved", tone: "bg-blush text-blush-ink", icon: XCircle },
  launched: { label: "Live", tone: "bg-success/15 text-success-ink", icon: Rocket },
};

function useContractCheck(address: string) {
  const valid = isAddress(address.trim());
  const target = address.trim() as Address;
  const result = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: target, abi: ERC721_ABI, functionName: "supportsInterface", args: [ERC721_INTERFACE_ID] },
      { address: target, abi: ERC721_ABI, functionName: "name" },
      { address: target, abi: ERC721_ABI, functionName: "symbol" },
      { address: target, abi: ERC721_ABI, functionName: "totalSupply" },
      { address: MARKETPLACE_ADDRESS as Address, abi: AriwaMarketplaceABI, functionName: "getCollection", args: [target] },
    ],
    query: { enabled: valid, staleTime: 60_000 },
  });
  const [erc721, name, symbol, supply, listed] = result.data ?? [];
  return {
    valid,
    isLoading: valid && result.isLoading,
    isErc721: erc721?.status === "success" && erc721.result === true,
    checked: valid && !result.isLoading && Boolean(result.data),
    name: name?.status === "success" ? (name.result as string) : undefined,
    symbol: symbol?.status === "success" ? (symbol.result as string) : undefined,
    supply: supply?.status === "success" ? (supply.result as bigint) : undefined,
    alreadyListed: listed?.status === "success" && Boolean((listed.result as { exists?: boolean })?.exists),
  };
}

export function RequestCollection() {
  const { address } = useAccount();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<Form>(EMPTY);
  const [slugTouched, setSlugTouched] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const check = useContractCheck(form.contract_address);

  // Prefill name (and slug) from a verified ERC-721 until the creator types
  // their own; switching contracts replaces an earlier prefill.
  const [nameAuto, setNameAuto] = useState(true);
  useEffect(() => {
    if (!check.isErc721 || !check.name || !nameAuto) return;
    const name = check.name.slice(0, 120);
    setForm((f) => (f.collection_name === name ? f : { ...f, collection_name: name, slug: slugTouched ? f.slug : slugify(name) }));
  }, [check.isErc721, check.name, nameAuto, slugTouched]);

  const mine = useQuery({
    queryKey: ["market", "my-requests", address?.toLowerCase()],
    enabled: Boolean(address),
    queryFn: async () => {
      const response = await fetch(`/api/marketplace/requests?wallet=${address}`);
      if (!response.ok) throw new Error("Could not load your requests");
      return (await response.json()) as {
        requests: { id: string; collection_name: string; contract_address: string; status: string; admin_notes: string | null; created_at: string }[];
        setupRequired?: boolean;
      };
    },
  });

  const set = (key: keyof Form) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const value = event.target.value;
    setForm((f) => {
      const next = { ...f, [key]: value };
      if (key === "collection_name" && !slugTouched) next.slug = slugify(value);
      return next;
    });
    if (errors[key]) setErrors((e) => ({ ...e, [key]: "" }));
    if (key === "collection_name") setNameAuto(false);
  };

  const royaltyPct = Number(form.royalty || "0");
  const royaltyValid = Number.isFinite(royaltyPct) && royaltyPct >= 0 && royaltyPct <= 10;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitError(null);
    const nextErrors: Record<string, string> = {};
    if (!check.valid) nextErrors.contract_address = "Enter the collection's 0x contract address";
    else if (check.checked && !check.isErc721) nextErrors.contract_address = "This contract is not an ERC-721 on GIWA Sepolia";
    else if (check.alreadyListed) nextErrors.contract_address = "This collection is already on the marketplace";
    if (form.collection_name.trim().length < 2) nextErrors.collection_name = "Add the collection name";
    if (form.description.trim().length < 20) nextErrors.description = "Tell collectors a little more (20+ characters)";
    if (!royaltyValid) nextErrors.royalty = "Between 0 and 10%";
    if (royaltyPct > 0 && !isAddress(form.royalty_receiver.trim())) nextErrors.royalty_receiver = "Add the wallet that receives creator earnings";
    if (!form.contact_email.trim() && !form.contact_x.trim()) nextErrors.contact_email = "Add an email or an X handle";
    setErrors(nextErrors);
    if (Object.values(nextErrors).some(Boolean)) return;

    setSubmitting(true);
    try {
      const response = await fetch("/api/marketplace/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          royalty: undefined,
          royalty_bps: Math.round(royaltyPct * 100),
          creator_wallet: address ?? null,
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const fieldErrors: Record<string, string> = {};
        for (const issue of (body.details ?? []) as { path?: (string | number)[]; message: string }[]) {
          const key = String(issue.path?.[0] ?? "");
          if (key) fieldErrors[key === "royalty_bps" ? "royalty" : key] = issue.message;
        }
        setErrors(fieldErrors);
        setSubmitError(body.error || "Could not send the request.");
        return;
      }
      setSubmittedId(body.id ?? "received");
      setForm(EMPTY);
      setSlugTouched(false);
      setNameAuto(true);
      void queryClient.invalidateQueries({ queryKey: ["market", "my-requests"] });
    } catch {
      setSubmitError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const input = (key: keyof Form, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <>
      <input
        id={`req-${key}`}
        value={form[key]}
        onChange={set(key)}
        aria-invalid={Boolean(errors[key])}
        className={cn("field", errors[key] && "!border-danger/50")}
        {...props}
      />
      {errors[key] && <p className="mt-1.5 text-[11px] text-danger-ink">{errors[key]}</p>}
    </>
  );

  return (
    <div className="page-shell grid gap-10 !pt-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
      <div className="lg:sticky lg:top-[100px] lg:self-start">
        <p className="eyebrow">For creators</p>
        <h1 className="display mt-5 text-[clamp(2.3rem,5vw,3.6rem)] text-ink">List your collection on ARIWA.</h1>
        <p className="mt-5 max-w-md text-[13.5px] leading-7 text-ink-soft">
          The marketplace is curated. Send us your ERC-721 contract on GIWA and a few details; once we verify the
          collection and its creator, it goes live with your creator earnings, banner and links.
        </p>
        <ol className="mt-8 space-y-4">
          {[
            { icon: FileSearch, title: "Request", body: "We check the contract on-chain as you type." },
            { icon: ShieldCheck, title: "Review", body: "The team verifies the art, metadata and ownership." },
            { icon: Rocket, title: "Launch", body: "Trading opens in ETH and ARIWA the moment it is approved." },
          ].map(({ icon: Icon, title, body }, index) => (
            <li key={title} className="flex gap-3.5">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-lilac text-lilac-ink">
                <Icon className="size-4.5" />
              </span>
              <div>
                <p className="text-[13px] font-semibold text-ink">{index + 1}. {title}</p>
                <p className="mt-0.5 text-[12px] leading-5 text-ink-mute">{body}</p>
              </div>
            </li>
          ))}
        </ol>

        {address && (mine.data?.requests?.length ?? 0) > 0 && (
          <div className="ui-container mt-8 rounded-[24px] p-5">
            <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-ink-mute">Your requests</p>
            <ul className="mt-3 space-y-2.5">
              {mine.data!.requests.map((req) => {
                const style = STATUS_STYLE[req.status] ?? STATUS_STYLE.pending;
                const Icon = style.icon;
                return (
                  <li key={req.id} className="rounded-2xl border border-ink/[0.07] bg-cream/50 px-3.5 py-3">
                    <div className="flex items-center justify-between gap-3">
                      <span className="truncate text-[12.5px] font-semibold text-ink">{req.collection_name}</span>
                      <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold", style.tone)}>
                        <Icon className="size-3" />
                        {style.label}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-[10px] text-ink-mute">
                      {req.contract_address.slice(0, 8)}…{req.contract_address.slice(-6)} · {timeAgo(Math.floor(new Date(req.created_at).getTime() / 1000))}
                    </p>
                    {req.admin_notes && <p className="mt-1.5 text-[11px] leading-5 text-ink-soft">{req.admin_notes}</p>}
                    {req.status === "launched" && (
                      <Link href={`/marketplace/${req.contract_address}`} className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-iris-deep hover:underline">
                        Open collection <ArrowRight className="size-3" />
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      {submittedId ? (
        <div className="ui-container flex flex-col items-center justify-center rounded-[30px] px-8 py-16 text-center">
          <span className="flex size-16 items-center justify-center rounded-full bg-success/12 text-success">
            <CheckCircle2 className="size-8" />
          </span>
          <h2 className="mt-5 font-header text-2xl font-extrabold tracking-[-0.03em] text-ink">Request received</h2>
          <p className="mt-3 max-w-md text-[13px] leading-6 text-ink-soft">
            Thanks! The ARIWA team will review your collection and reach out through the contact you shared.
            {address ? " You can follow its status on this page." : ""}
          </p>
          {submittedId !== "received" && <p className="mt-3 font-mono text-[10.5px] text-ink-mute">Reference {submittedId}</p>}
          <div className="mt-7 flex gap-2">
            <button type="button" onClick={() => setSubmittedId(null)} className="btn-soft h-11! px-5! text-[12px]!">Send another</button>
            <Link href="/marketplace" className="btn-ink h-11! px-5! text-[12px]!">Back to the marketplace</Link>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="ui-container space-y-7 rounded-[30px] p-6 sm:p-8">
          <fieldset className="space-y-4">
            <legend className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">Contract</legend>
            <div>
              <FieldLabel htmlFor="req-contract_address">Collection contract (GIWA Sepolia)</FieldLabel>
              {input("contract_address", { placeholder: "0x…", spellCheck: false, autoComplete: "off", className: cn("field font-mono", errors.contract_address && "!border-danger/50") })}
              {check.valid && !errors.contract_address && (
                <div
                  className={cn(
                    "mt-2 flex items-center gap-2 rounded-2xl px-3.5 py-2.5 text-[11.5px]",
                    check.isLoading
                      ? "bg-ink/[0.04] text-ink-mute"
                      : check.alreadyListed
                        ? "bg-warning/10 text-warning-ink"
                        : check.isErc721
                          ? "bg-success/10 text-success-ink"
                          : "bg-danger/10 text-danger-ink",
                  )}
                >
                  {check.isLoading ? (
                    <><Loader2 className="size-3.5 animate-spin" /> Checking the contract on GIWA…</>
                  ) : check.alreadyListed ? (
                    <>Already listed on the marketplace.</>
                  ) : check.isErc721 ? (
                    <>
                      <BadgeCheck className="size-3.5" />
                      ERC-721 found: <strong>{check.name ?? "Unnamed"}</strong>
                      {check.symbol && <span>({check.symbol})</span>}
                      {check.supply !== undefined && <span>· {check.supply.toString()} minted</span>}
                    </>
                  ) : (
                    <><XCircle className="size-3.5" /> Not an ERC-721 contract on GIWA Sepolia.</>
                  )}
                </div>
              )}
            </div>
          </fieldset>

          <fieldset className="space-y-4">
            <legend className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">Collection page</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <FieldLabel htmlFor="req-collection_name">Name</FieldLabel>
                {input("collection_name", { placeholder: "e.g. Hollow Residents", maxLength: 120 })}
              </div>
              <div>
                <FieldLabel htmlFor="req-slug" hint="ariwa.xyz/marketplace/…">URL</FieldLabel>
                <input
                  id="req-slug"
                  value={form.slug}
                  onChange={(e) => {
                    setSlugTouched(true);
                    setForm((f) => ({ ...f, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") }));
                  }}
                  className={cn("field font-mono", errors.slug && "!border-danger/50")}
                  placeholder="hollow-residents"
                  maxLength={64}
                />
                {errors.slug && <p className="mt-1.5 text-[11px] text-danger-ink">{errors.slug}</p>}
              </div>
            </div>
            <div>
              <FieldLabel htmlFor="req-description" hint={`${form.description.length}/2000`}>Description</FieldLabel>
              <textarea
                id="req-description"
                value={form.description}
                onChange={set("description")}
                rows={4}
                maxLength={2000}
                placeholder="What is the collection about? Who made it?"
                className={cn("field resize-y py-3 leading-6", errors.description && "!border-danger/50")}
              />
              {errors.description && <p className="mt-1.5 text-[11px] text-danger-ink">{errors.description}</p>}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <FieldLabel htmlFor="req-logo_url">Logo image</FieldLabel>
                {input("logo_url", { placeholder: "https:// or ipfs://" })}
              </div>
              <div>
                <FieldLabel htmlFor="req-banner_url">Banner image</FieldLabel>
                {input("banner_url", { placeholder: "https:// or ipfs://" })}
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <FieldLabel htmlFor="req-website_url">Website</FieldLabel>
                {input("website_url", { placeholder: "https://" })}
              </div>
              <div>
                <FieldLabel htmlFor="req-x_url">X profile</FieldLabel>
                {input("x_url", { placeholder: "https://x.com/…" })}
              </div>
              <div>
                <FieldLabel htmlFor="req-discord_url">Discord</FieldLabel>
                {input("discord_url", { placeholder: "https://discord.gg/…" })}
              </div>
              <div>
                <FieldLabel htmlFor="req-telegram_url">Telegram</FieldLabel>
                {input("telegram_url", { placeholder: "https://t.me/…" })}
              </div>
            </div>
          </fieldset>

          <fieldset className="space-y-4">
            <legend className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">Creator earnings</legend>
            <div className="grid gap-4 sm:grid-cols-[140px_minmax(0,1fr)]">
              <div>
                <FieldLabel htmlFor="req-royalty">Percent</FieldLabel>
                <div className="relative">
                  <input
                    id="req-royalty"
                    inputMode="decimal"
                    value={form.royalty}
                    onChange={(e) => setForm((f) => ({ ...f, royalty: e.target.value.replace(/[^0-9.]/g, "") }))}
                    className={cn("field pr-8", errors.royalty && "!border-danger/50")}
                  />
                  <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-[12px] text-ink-mute">%</span>
                </div>
                {errors.royalty && <p className="mt-1.5 text-[11px] text-danger-ink">{errors.royalty}</p>}
              </div>
              <div>
                <FieldLabel htmlFor="req-royalty_receiver">Paid to</FieldLabel>
                {input("royalty_receiver", { placeholder: royaltyPct > 0 ? "0x…" : "Not needed at 0%", spellCheck: false, disabled: !(royaltyPct > 0), className: cn("field font-mono", errors.royalty_receiver && "!border-danger/50") })}
              </div>
            </div>
            <p className="text-[11px] leading-5 text-ink-mute">Up to 10%, paid to this wallet on every sale. The final rate is confirmed during review.</p>
          </fieldset>

          <fieldset className="space-y-4">
            <legend className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">How we reach you</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <FieldLabel htmlFor="req-contact_email">Email</FieldLabel>
                {input("contact_email", { type: "email", placeholder: "you@studio.xyz", autoComplete: "email" })}
              </div>
              <div>
                <FieldLabel htmlFor="req-contact_x">X handle</FieldLabel>
                {input("contact_x", { placeholder: "@handle" })}
              </div>
            </div>
            <div>
              <FieldLabel htmlFor="req-notes">Anything else? (optional)</FieldLabel>
              <textarea id="req-notes" value={form.notes} onChange={set("notes")} rows={3} maxLength={2000} className="field resize-y py-3 leading-6" />
            </div>
            <input type="text" tabIndex={-1} autoComplete="off" value={form.company_website} onChange={set("company_website")} className="hidden" aria-hidden="true" />
            {!address && <p className="text-[11px] text-ink-mute">Tip: connect the creator wallet before sending to follow the request status here.</p>}
          </fieldset>

          <FormError message={submitError} />
          <button type="submit" disabled={submitting} className="btn-iris h-13! w-full">
            {submitting ? <Loader2 className="size-4 animate-spin" /> : <Rocket className="size-4" />}
            {submitting ? "Sending…" : "Request listing"}
          </button>
        </form>
      )}
    </div>
  );
}
