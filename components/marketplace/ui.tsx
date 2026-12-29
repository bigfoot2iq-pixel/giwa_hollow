"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import Link from "@/components/ui/link";
import { BadgeCheck, Check, ChevronLeft, ChevronRight, Copy, Loader2, X, AlertCircle, ImageOff } from "lucide-react";
import { toast } from "sonner";
import type { Address } from "viem";
import { EthMark } from "@/components/trade/token-marks";
import { cn } from "@/lib/utils/cn";
import {
  formatAmount,
  formatAmountFull,
  shortAddress,
  sameAddress,
} from "@/lib/marketplace/format";
import { verificationTier } from "@/lib/marketplace/metadata";
import type { CollectionMetadata, CurrencyInfo } from "@/lib/marketplace/types";
import type { StepStatus, FlowStep } from "@/lib/marketplace/hooks/flow";
import { DURATIONS, IPFS_GATEWAY, MEDIA_URL } from "@/lib/marketplace/config";
import { mediaCandidates } from "@/lib/media/ipfs";

/* -------------------------------------------------------------------------- */
/* Modal                                                                      */
/* -------------------------------------------------------------------------- */

export function Modal({
  open,
  onClose,
  title,
  eyebrow,
  children,
  footer,
  size = "md",
  busy = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  eyebrow?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  /** While a transaction runs, Esc/backdrop do not close the dialog. */
  busy?: boolean;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  // Callers pass inline handlers; keep the latest in refs so the focus/key
  // effect runs once per open instead of on every render (which used to pull
  // focus away mid-typing).
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(busy);
  useEffect(() => {
    onCloseRef.current = onClose;
    busyRef.current = busy;
  });

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTimer = window.setTimeout(() => {
      // Prefer an explicit [data-autofocus] field; querySelector with a
      // selector list returns the first match in DOM order, not by priority.
      const target =
        panelRef.current?.querySelector<HTMLElement>("[data-autofocus]:not([disabled])") ??
        panelRef.current?.querySelector<HTMLElement>(
          "input:not([disabled]), select, textarea, button:not([data-close])",
        );
      (target ?? panelRef.current)?.focus();
    }, 30);

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busyRef.current) {
        event.stopPropagation();
        onCloseRef.current();
      }
      if (event.key === "Tab" && panelRef.current) {
        const focusable = panelRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, [open]);

  if (!open || !mounted) return null;

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-end justify-center sm:items-center sm:p-6">
      <div
        className="absolute inset-0 bg-[#1d1826]/45 backdrop-blur-[3px] animate-[fadeIn_.2s_ease]"
        onClick={() => !busy && onClose()}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cn(
          "relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[28px] border border-ink/10 bg-paper shadow-[0_40px_90px_-40px_rgba(29,24,38,0.75)] outline-none animate-step sm:rounded-[28px]",
          size === "sm" && "sm:max-w-md",
          size === "md" && "sm:max-w-lg",
          size === "lg" && "sm:max-w-2xl",
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-ink/[0.07] px-6 pb-4 pt-5">
          <div className="min-w-0">
            {eyebrow && <p className="font-mono text-[9px] uppercase tracking-[0.2em] text-iris">{eyebrow}</p>}
            <h2 id={titleId} className="mt-1 font-header text-xl font-extrabold tracking-[-0.03em] text-ink">
              {title}
            </h2>
          </div>
          <button
            type="button"
            data-close
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-ink/10 bg-cream/70 text-ink-mute transition hover:text-ink disabled:opacity-40"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && <div className="border-t border-ink/[0.07] bg-cream/40 px-6 py-4">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/* -------------------------------------------------------------------------- */
/* Media                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * An NFT picture that streams in on its own: each image shows its own shimmer
 * until it has loaded, then fades in, so a grid fills progressively instead of
 * waiting on a page-wide skeleton.
 *
 * `sources` are tried in order (thumbnail first, then the original). An IPFS
 * source expands into the media mirror, the Worker that fills it, then the
 * gateway (lib/media/ipfs.ts). A source that fails is skipped; sources
 * appended later (e.g. the original once token metadata arrives) do not
 * restart an image that is already showing.
 */
export function NftImage({
  sources,
  alt,
  className,
  imgClassName,
  eager = false,
  loading = false,
  resized = false,
}: {
  sources: (string | undefined | null)[];
  alt: string;
  className?: string;
  imgClassName?: string;
  /** Above the fold: load immediately with high fetch priority. */
  eager?: boolean;
  /** Sources are still being resolved: shimmer instead of "No image". */
  loading?: boolean;
  /** Prefer the mirror's resized copy of IPFS art; the original stays the fallback. */
  resized?: boolean;
}) {
  const list = [
    ...new Set(
      sources
        .filter((s): s is string => Boolean(s))
        .flatMap((s) => mediaCandidates(s, MEDIA_URL, IPFS_GATEWAY, resized)),
    ),
  ];
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const src = list.find((s) => !failed.has(s));
  const loaded = src !== undefined && loadedSrc === src;

  return (
    <div className={cn("relative overflow-hidden bg-cream-3", className)}>
      {!loaded && (src || loading) && <div className="absolute inset-0 animate-pulse bg-ink/[0.05]" aria-hidden="true" />}
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={src}
          src={src}
          alt={alt}
          loading={eager ? "eager" : "lazy"}
          // The app router runs React 19, which maps this to `fetchpriority`
          // (the lowercase spelling only produced an "Invalid DOM property"
          // warning). Above-the-fold rows jump the image queue.
          fetchPriority={eager ? "high" : undefined}
          decoding="async"
          draggable={false}
          onLoad={() => setLoadedSrc(src)}
          onError={() => setFailed((prev) => new Set(prev).add(src))}
          className={cn(
            "size-full object-cover transition-opacity duration-500",
            loaded ? "opacity-100" : "opacity-0",
            imgClassName,
          )}
        />
      ) : loading ? null : (
        <div className="flex size-full flex-col items-center justify-center gap-2 text-ink-faint">
          <ImageOff className="size-6" />
          <span className="font-mono text-[9px] uppercase tracking-[0.16em]">No image</span>
        </div>
      )}
    </div>
  );
}

export function CollectionAvatar({
  src,
  name,
  className,
}: {
  src?: string;
  name: string;
  className?: string;
}) {
  // Small everywhere it is used, so IPFS logos come from the mirror's resized copy.
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const current = src ? mediaCandidates(src, MEDIA_URL, IPFS_GATEWAY, true).find((s) => !failed.has(s)) : undefined;
  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-ink/10 bg-lilac font-header font-extrabold text-lilac-ink",
        className,
      )}
    >
      {current ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={current}
          src={current}
          alt=""
          className="size-full object-cover"
          loading="lazy"
          decoding="async"
          onError={() => setFailed((prev) => new Set(prev).add(current))}
        />
      ) : (
        <span className="text-[0.9em]">{name.slice(0, 1).toUpperCase()}</span>
      )}
    </span>
  );
}

/** The collection's verification badge, or nothing when it has none. */
export function VerifiedBadge({
  meta,
  className,
}: {
  meta: Pick<CollectionMetadata, "verified" | "verifiedTier">;
  className?: string;
}) {
  const tier = verificationTier(meta);
  if (tier === "none") return null;
  if (tier === "gold") return <GoldBadge className={className} />;
  return (
    <BadgeCheck
      aria-label="Verified collection"
      className={cn("size-4 shrink-0 fill-iris text-paper", className)}
    />
  );
}

const CHECK = "M6.233 11.423l3.429 3.428 5.683-6.206-1.347-1.247-4.4 4.795-2.072-2.072z";

/**
 * X's gold badge: a faceted metallic seal. The colours are fixed rather than
 * themed so it reads as gold on paper, in dark mode and over banner art.
 */
export function GoldBadge({ className }: { className?: string }) {
  // Unique ids: a shared gradient disappears when its first badge is hidden.
  const id = useId().replace(/[^\w-]/g, "");
  return (
    <svg
      viewBox="0 0 22 22"
      role="img"
      aria-label="Gold verified collection"
      focusable="false"
      className={cn("size-4 shrink-0", className)}
    >
      <title>Gold verified collection</title>
      <defs>
        <linearGradient id={`${id}-rim`} gradientUnits="userSpaceOnUse" x1="4.411" y1="2.495" x2="18.083" y2="21.508">
          <stop offset="0" stopColor="#f4e72a" />
          <stop offset="0.539" stopColor="#cd8105" />
          <stop offset="0.68" stopColor="#cb7b00" />
          <stop offset="1" stopColor="#f4e72a" />
        </linearGradient>
        <linearGradient id={`${id}-face`} gradientUnits="userSpaceOnUse" x1="5.355" y1="3.395" x2="16.361" y2="19.133">
          <stop offset="0" stopColor="#f9e87f" />
          <stop offset="0.406" stopColor="#e2b719" />
          <stop offset="1" stopColor="#e2b719" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#${id}-rim)`}
        d="M13.324 3.848L11 1.6 8.676 3.848l-3.201-.453-.559 3.184L2.06 8.095 3.48 11l-1.42 2.904 2.856 1.516.559 3.184 3.201-.452L11 20.4l2.324-2.248 3.201.452.559-3.184 2.856-1.516L18.52 11l1.42-2.905-2.856-1.516-.559-3.184z"
      />
      <path
        fill={`url(#${id}-face)`}
        d="M13.101 4.533L11 2.5 8.899 4.533l-2.895-.41-.505 2.88-2.583 1.37L4.2 11l-1.284 2.627 2.583 1.37.505 2.88 2.895-.41L11 19.5l2.101-2.033 2.895.41.505-2.88 2.583-1.37L17.8 11l1.284-2.627-2.583-1.37-.505-2.88z"
      />
      <path fill="#b87400" transform="translate(0 1.1)" d={CHECK} />
      <path fill="#fff" d={CHECK} />
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/* Prices                                                                     */
/* -------------------------------------------------------------------------- */

export function CurrencyMark({ currency, className }: { currency: CurrencyInfo; className?: string }) {
  if (currency.native) {
    return (
      <span
        className={cn(
          "inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-[#627EEA]/12",
          className,
        )}
      >
        <EthMark className="size-[70%]" />
      </span>
    );
  }
  if (currency.symbol === "ARIWA") {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src="/brand/ariwa-icon.webp"
        alt=""
        className={cn("inline-block size-4 shrink-0 rounded-full border border-ink/10 bg-butter object-cover", className)}
      />
    );
  }
  return (
    <span
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-mint font-mono text-[7px] font-bold text-mint-ink",
        className,
      )}
    >
      {currency.symbol.slice(0, 1)}
    </span>
  );
}

export function PriceTag({
  amount,
  currency,
  className,
  markClassName,
  compact = true,
  symbol = true,
}: {
  amount: bigint | undefined | null;
  currency: CurrencyInfo;
  className?: string;
  markClassName?: string;
  compact?: boolean;
  symbol?: boolean;
}) {
  if (amount === undefined || amount === null) {
    return <span className={cn("text-ink-mute", className)}>—</span>;
  }
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 tabular-nums", className)}
      title={`${formatAmountFull(amount, currency.decimals)} ${currency.symbol}`}
    >
      <CurrencyMark currency={currency} className={markClassName} />
      <span>{formatAmount(amount, currency.decimals, { compact })}</span>
      {symbol && <span className="text-[0.82em] font-medium text-ink-mute">{currency.symbol}</span>}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Inputs                                                                     */
/* -------------------------------------------------------------------------- */

export function CurrencyToggle({
  currencies,
  value,
  onChange,
  disabled,
}: {
  currencies: CurrencyInfo[];
  value: Address;
  onChange: (value: Address) => void;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label="Payment currency" className="grid grid-cols-2 gap-1.5 rounded-2xl bg-ink/[0.04] p-1">
      {currencies.map((currency) => {
        const active = sameAddress(currency.address, value);
        return (
          <button
            key={currency.address}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(currency.address)}
            className={cn(
              "inline-flex h-11 items-center justify-center gap-2 rounded-xl text-[12px] font-semibold transition",
              active
                ? "bg-paper text-ink shadow-[0_6px_16px_-10px_rgba(39,33,50,0.6)] ring-1 ring-iris/25"
                : "text-ink-mute hover:text-ink",
            )}
          >
            <CurrencyMark currency={currency} className="size-5" />
            {currency.symbol}
          </button>
        );
      })}
    </div>
  );
}

export function DurationSelect({
  value,
  onChange,
  disabled,
  id,
  extra,
}: {
  value: number;
  onChange: (seconds: number) => void;
  disabled?: boolean;
  id?: string;
  /** Keep an existing expiry that is not one of the presets (edit dialogs). */
  extra?: { seconds: number; label: string };
}) {
  const options = extra && !DURATIONS.some((d) => d.seconds === extra.seconds)
    ? [extra, ...DURATIONS]
    : DURATIONS;
  return (
    <select
      id={id}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(Number(event.target.value))}
      className="field cursor-pointer appearance-none bg-[url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%237e768c%22 stroke-width=%222.5%22><path d=%22m6 9 6 6 6-6%22/></svg>')] bg-[length:12px] bg-[right_14px_center] bg-no-repeat pr-9"
    >
      {options.map((d) => (
        <option key={d.seconds} value={d.seconds}>
          {d.label}
        </option>
      ))}
    </select>
  );
}

export function FieldLabel({ htmlFor, children, hint }: { htmlFor?: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-2 flex items-end justify-between gap-3">
      <label htmlFor={htmlFor} className="font-mono text-[9px] uppercase tracking-[0.18em] text-ink-mute">
        {children}
      </label>
      {hint && <span className="text-[10.5px] text-ink-mute">{hint}</span>}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Transaction steps                                                          */
/* -------------------------------------------------------------------------- */

export function StepList({ steps, statuses }: { steps: FlowStep[]; statuses: Record<string, StepStatus> }) {
  if (steps.length === 0) return null;
  return (
    <ol className="space-y-2" aria-label="Transaction steps">
      {steps.map((step, index) => {
        const status = statuses[step.id] ?? "idle";
        const active = status === "wallet" || status === "confirming";
        return (
          <li
            key={step.id}
            className={cn(
              "flex items-start gap-3 rounded-2xl border px-3.5 py-3 transition",
              active ? "border-iris/30 bg-iris/[0.05]" : "border-ink/[0.07] bg-cream/50",
              status === "error" && "border-danger/30 bg-danger/[0.05]",
            )}
          >
            <span
              className={cn(
                "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-semibold",
                status === "done" || status === "skipped"
                  ? "bg-success text-white"
                  : status === "error"
                    ? "bg-danger text-white"
                    : active
                      ? "bg-iris text-white"
                      : "bg-ink/[0.07] text-ink-mute",
              )}
            >
              {status === "done" || status === "skipped" ? (
                <Check className="size-3.5" />
              ) : status === "error" ? (
                <AlertCircle className="size-3.5" />
              ) : active ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                index + 1
              )}
            </span>
            <div className="min-w-0">
              <p className="text-[12.5px] font-semibold text-ink">{step.label}</p>
              <p className="mt-0.5 text-[11px] leading-5 text-ink-mute">
                {status === "wallet"
                  ? "Confirm in your wallet…"
                  : status === "confirming"
                    ? "Waiting for GIWA to confirm…"
                    : status === "skipped"
                      ? "Already done"
                      : status === "done"
                        ? "Confirmed"
                        : step.hint}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function FormError({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="flex items-start gap-2 rounded-2xl border border-danger/25 bg-danger/[0.06] px-3.5 py-2.5 text-[11.5px] leading-5 text-danger-ink">
      <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
      {message}
    </p>
  );
}

/* -------------------------------------------------------------------------- */
/* People                                                                     */
/* -------------------------------------------------------------------------- */

export function AddressLink({
  address,
  viewer,
  className,
}: {
  address?: Address | null;
  viewer?: Address;
  className?: string;
}) {
  if (!address) return <span className="text-ink-mute">—</span>;
  const isYou = sameAddress(address, viewer);
  return (
    <Link
      prefetch={false}
      href={isYou ? "/profile" : `/profile?address=${address}`}
      className={cn("font-mono text-iris-deep transition hover:text-iris hover:underline", className)}
      title={address}
    >
      {isYou ? "you" : shortAddress(address)}
    </Link>
  );
}

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          toast.success("Copied to clipboard.");
          window.setTimeout(() => setCopied(false), 1400);
        } catch {
          toast.error("Could not copy.");
        }
      }}
      className="inline-flex size-7 items-center justify-center rounded-full text-ink-mute transition hover:bg-ink/[0.05] hover:text-iris"
    >
      {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* Layout bits                                                                */
/* -------------------------------------------------------------------------- */

export function Stat({
  label,
  children,
  sub,
  className,
}: {
  label: string;
  children: ReactNode;
  sub?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-ink-mute">{label}</p>
      <div className="mt-1.5 truncate font-header text-[1.05rem] font-extrabold tracking-[-0.02em] text-ink">
        {children}
      </div>
      {sub && <div className="mt-0.5 truncate text-[10.5px] text-ink-mute">{sub}</div>}
    </div>
  );
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  className,
}: {
  tabs: { id: T; label: string; count?: number }[];
  value: T;
  onChange: (id: T) => void;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      className={cn(
        "flex gap-1 overflow-x-auto overflow-y-hidden border-b border-ink/[0.08] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
    >
      {tabs.map((tab) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={cn(
              "relative inline-flex shrink-0 items-center gap-2 px-3.5 pb-3 pt-2 text-[13px] font-semibold transition",
              active ? "text-ink" : "text-ink-mute hover:text-ink",
            )}
          >
            {tab.label}
            {tab.count !== undefined && (
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.5 font-mono text-[9px]",
                  active ? "bg-ink text-cream" : "bg-ink/[0.06] text-ink-mute",
                )}
              >
                {tab.count}
              </span>
            )}
            {active && <span className="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-ink" />}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Page numbers to show (0-based), with `null` for an ellipsis: always the first
 * and last page plus the neighbours of the current one, e.g. 1 … 4 5 6 … 47.
 */
function pageWindow(page: number, count: number): (number | null)[] {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i);
  const keep = new Set([0, count - 1, page - 1, page, page + 1]);
  // Near either end, show five pages so the bar keeps a steady width.
  if (page <= 3) [1, 2, 3, 4].forEach((p) => keep.add(p));
  if (page >= count - 4) [count - 5, count - 4, count - 3, count - 2].forEach((p) => keep.add(p));
  const sorted = [...keep].filter((p) => p >= 0 && p < count).sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((p, i) => {
    const prev = sorted[i - 1];
    if (prev !== undefined && p - prev === 2) out.push(prev + 1);
    else if (prev !== undefined && p - prev > 2) out.push(null);
    out.push(p);
  });
  return out;
}

/** Numbered page switcher. `page` is 0-based; renders nothing for one page. */
export function Pagination({
  page,
  pageCount,
  onChange,
  className,
}: {
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
  className?: string;
}) {
  if (pageCount <= 1) return null;
  const step = "flex size-10 items-center justify-center rounded-full border text-[12px] font-semibold tabular-nums transition";
  const idle = "border-ink/10 bg-paper/60 text-ink-soft hover:border-ink/25 hover:text-ink";
  return (
    <nav aria-label="Pagination" className={cn("flex flex-wrap items-center justify-center gap-1.5", className)}>
      <button
        type="button"
        aria-label="Previous page"
        disabled={page === 0}
        onClick={() => onChange(page - 1)}
        className={cn(step, idle, "disabled:pointer-events-none disabled:opacity-40")}
      >
        <ChevronLeft className="size-4" />
      </button>
      {pageWindow(page, pageCount).map((p, i) =>
        p === null ? (
          <span key={`gap-${i}`} aria-hidden="true" className="flex w-6 justify-center text-[12px] text-ink-mute">
            …
          </span>
        ) : (
          <button
            key={p}
            type="button"
            aria-label={`Page ${p + 1}`}
            aria-current={p === page ? "page" : undefined}
            onClick={() => onChange(p)}
            className={cn(step, p === page ? "border-ink bg-ink text-cream" : idle)}
          >
            {p + 1}
          </button>
        ),
      )}
      <button
        type="button"
        aria-label="Next page"
        disabled={page >= pageCount - 1}
        onClick={() => onChange(page + 1)}
        className={cn(step, idle, "disabled:pointer-events-none disabled:opacity-40")}
      >
        <ChevronRight className="size-4" />
      </button>
    </nav>
  );
}

/** Pill switch for sub-views and filters inside a tab. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
}: {
  options: { id: T; label: string; count?: number }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "flex max-w-full gap-0.5 overflow-x-auto rounded-full border border-ink/10 bg-paper/60 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
    >
      {options.map((option) => {
        const active = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.id)}
            className={cn(
              "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold transition",
              active ? "bg-ink text-cream" : "text-ink-mute hover:text-ink",
            )}
          >
            {option.label}
            {option.count !== undefined && (
              <span className={cn("font-mono text-[9.5px] tabular-nums", active ? "text-cream/70" : "text-ink-faint")}>
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function EmptyState({
  title,
  body,
  action,
  icon,
}: {
  title: string;
  body?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-[26px] border border-dashed border-ink/15 bg-paper/40 px-6 py-14 text-center">
      {icon && (
        <span className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-lilac/60 text-lilac-ink">
          {icon}
        </span>
      )}
      <p className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">{title}</p>
      {body && <p className="mt-2 max-w-sm text-[12px] leading-6 text-ink-soft">{body}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-xl bg-ink/[0.07]", className)} aria-hidden="true" />;
}
