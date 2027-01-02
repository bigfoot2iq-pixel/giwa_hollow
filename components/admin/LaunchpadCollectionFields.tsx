"use client";

import { useId, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { formatUnits, zeroAddress, type Address } from "viem";
import { toast } from "sonner";
import { FieldLabel, NftImage } from "@/components/marketplace/ui";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import { ALLOWLIST_CHUNK, encodeProof, parseWalletList, type Allowlist } from "@/lib/launchpad/allowlist";
import { findToken } from "@/lib/launchpad/art";
import { metadataBaseUri, normalizeArt, type LaunchpadDrop } from "@/lib/launchpad/drops";
import { MAX_FEE_BPS, type FeeValue } from "@/lib/launchpad/fee";
import { ARIWA_TOKEN, PAYMENT_DECIMALS } from "@/lib/launchpad/hooks";
import {
  PHASE_KINDS, PHASE_LABELS, PUBLIC_PHASE, moveStart, toDropPhases, toLocal,
  type LaunchInfo, type PhaseForm, type PhaseKind, type ScheduleForm,
} from "@/lib/launchpad/schedule";
import { DETAIL_KEYS, type DetailValues } from "@/lib/launchpad/submissions";
import { resolveMediaUrl } from "@/lib/marketplace/metadata";
import { ArtworkPicker, type ArtworkSources } from "./ArtworkPicker";
import type { AdminRequest } from "./useLaunchpadAdmin";

/* ---- Page details ---- */

export type Details = Record<(typeof DETAIL_KEYS)[number], string>;

export const detailsOf = (drop?: DetailValues): Details =>
  Object.fromEntries(DETAIL_KEYS.map((key) => [key, drop?.[key] ?? ""])) as Details;

/** Only what differs, so a save never touches the rest. */
export const changedDetails = (details: Details, drop: LaunchpadDrop): Partial<Details> =>
  Object.fromEntries(DETAIL_KEYS.filter((key) => details[key] !== (drop[key] ?? "")).map((key) => [key, details[key]]));

/** The text and links on the collection's page. */
export function DetailsFields({
  value, onChange, deployed = false, gallery,
}: {
  value: Details;
  onChange: (change: Partial<Details>) => void;
  /** The contract keeps its own name and symbol from then on. */
  deployed?: boolean;
  /** For the admin: also asks for the artwork pictures, and more can be left empty. */
  gallery?: ArtworkSources;
}) {
  const field = (key: keyof Details) => ({ value: value[key], onChange: (next: string) => onChange({ [key]: next }) });
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="relative mb-6 md:col-span-2">
        <ArtPreview url={value.banner_url} empty="Banner" className="h-36 w-full rounded-2xl sm:h-44" />
        <ArtPreview url={value.image_url} empty="Cover" className="absolute -bottom-6 left-5 size-24 rounded-[22px] border-4 border-paper" />
      </div>
      <TextField label="Name" {...field("name")} />
      <TextField
        label="Symbol"
        hint={deployed ? "Fixed in the contract" : gallery && "Optional"}
        disabled={deployed}
        value={value.symbol}
        onChange={(symbol) => onChange({ symbol: symbol.toUpperCase() })}
      />
      <TextField label="Page link" hint={`/launchpad/${value.slug || "…"}`} className="md:col-span-2" {...field("slug")} />
      <TextField label="Description" hint={gallery && "Optional"} className="md:col-span-2" multiline {...field("description")} />
      <TextField label="Cover art" hint={gallery ? "Optional · IPFS or https link" : "IPFS or https link"} placeholder="ipfs://…" {...field("image_url")} />
      <TextField label="Banner" hint="Optional" placeholder="ipfs://…" {...field("banner_url")} />
      <TextField label="Website" hint="Optional" {...field("website_url")} />
      <TextField label="X" hint="Optional" placeholder="x.com/…" {...field("x_url")} />
      <TextField label="Discord" hint="Optional" placeholder="discord.gg/…" {...field("discord_url")} />
      <TextField label="Telegram" hint="Optional" placeholder="t.me/…" {...field("telegram_url")} />
      {gallery && <ArtworkPicker value={value} onChange={(key, url) => onChange({ [key]: url })} {...gallery} />}
    </div>
  );
}

function ArtPreview({ url, empty, className }: { url: string; empty: string; className: string }) {
  const source = resolveMediaUrl(normalizeArt(url));
  if (source) return <NftImage resized sources={[source]} alt={`${empty} preview`} className={className} />;
  return (
    <div className={`flex items-center justify-center bg-cream-3 text-[11px] text-ink-mute ${className}`}>{empty}</div>
  );
}

/* ---- Mint schedule ---- */

export const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Every phase off, with sensible times ready for the ones that get turned on. */
export function emptySchedule(): ScheduleForm {
  const hour = 3600;
  const start = Math.ceil(nowSeconds() / hour) * hour + 24 * hour;
  const phase = (endsAt: number, limit: string): PhaseForm => ({ enabled: false, endsAt: toLocal(endsAt), price: "", limit, wallets: "" });
  return {
    startsAt: toLocal(start),
    phases: { 0: phase(start + 2 * hour, "1"), 1: phase(start + 4 * hour, "1"), 2: phase(start + 28 * hour, "") },
  };
}

/** The form for what the contract holds now, wallet lists included. */
export async function loadSchedule(info: LaunchInfo, request: AdminRequest): Promise<ScheduleForm> {
  const form = emptySchedule();
  const phases = toDropPhases(info);
  if (phases.length) form.startsAt = toLocal(phases[0].startsAt);
  await Promise.all(
    phases.map(async (phase) => {
      const wallets =
        phase.kind === PUBLIC_PHASE ? [] : (await request<{ wallets: string[] }>(`allowlist?root=${phase.merkleRoot}`)).wallets;
      form.phases[phase.kind] = {
        enabled: true,
        endsAt: toLocal(phase.endsAt),
        price: formatUnits(phase.price, PAYMENT_DECIMALS),
        limit: phase.maxPerWallet ? String(phase.maxPerWallet) : "",
        wallets: wallets.join("\n"),
      };
    }),
  );
  return form;
}

/** Save each list's proofs before the contract points at its root. */
export async function uploadAllowlists(request: AdminRequest, lists: Allowlist[], onProgress: (text: string) => void) {
  const total = lists.reduce((sum, list) => sum + list.proofs.length, 0);
  let done = 0;
  for (const { root, proofs } of lists) {
    for (let i = 0; i < proofs.length; i += ALLOWLIST_CHUNK) {
      onProgress(`Saving wallets (${done} of ${total})…`);
      const entries = proofs.slice(i, i + ALLOWLIST_CHUNK).map(({ wallet, proof }) => ({ wallet, proof: encodeProof(proof) }));
      await request("allowlist", { method: "POST", body: { root, entries } });
      done += entries.length;
    }
  }
}

export function ScheduleFields({
  form, onChange, symbol, minStart,
}: {
  form: ScheduleForm;
  onChange: (form: ScheduleForm) => void;
  symbol: string;
  /** The earliest time the first phase may start. */
  minStart?: Date;
}) {
  const enabled = PHASE_KINDS.filter((kind) => form.phases[kind].enabled);
  const patch = (kind: PhaseKind, change: Partial<PhaseForm>) =>
    onChange({ ...form, phases: { ...form.phases, [kind]: { ...form.phases[kind], ...change } } });

  return (
    <div className="space-y-4">
      {PHASE_KINDS.map((kind) => {
        const phase = form.phases[kind];
        const label = PHASE_LABELS[kind];
        const position = enabled.indexOf(kind);
        const previous = position > 0 ? enabled[position - 1] : undefined;
        return (
          <fieldset key={kind} className="rounded-2xl border border-ink/[0.1] bg-paper/60 p-4">
            <legend className="sr-only">{label} phase</legend>
            <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-semibold text-ink">
              <input type="checkbox" checked={phase.enabled} onChange={(event) => patch(kind, { enabled: event.target.checked })} className="size-4 accent-iris" />
              {label} phase
            </label>
            {phase.enabled && (
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div>
                  <FieldLabel>Starts</FieldLabel>
                  {previous === undefined ? (
                    <DateTimePicker min={minStart} value={form.startsAt} onChange={(startsAt) => onChange(moveStart(form, startsAt))} />
                  ) : (
                    <p className="flex min-h-12 items-center text-[12px] text-ink-soft">
                      Automatically, when the {PHASE_LABELS[previous]} phase ends
                    </p>
                  )}
                </div>
                <div>
                  <FieldLabel>Ends</FieldLabel>
                  <DateTimePicker min={minStart} value={phase.endsAt} onChange={(endsAt) => patch(kind, { endsAt })} />
                </div>
                <TextField label={`Price in ${symbol}`} hint="0 for a free mint" inputMode="decimal" value={phase.price} onChange={(price) => patch(kind, { price })} />
                <TextField
                  label="NFTs per wallet"
                  hint={kind === PUBLIC_PHASE ? "Leave empty for no limit" : undefined}
                  inputMode="numeric"
                  value={phase.limit}
                  onChange={(limit) => patch(kind, { limit })}
                />
                {kind !== PUBLIC_PHASE && (
                  <WalletListField label={label} value={phase.wallets} onChange={(wallets) => patch(kind, { wallets })} />
                )}
              </div>
            )}
          </fieldset>
        );
      })}
    </div>
  );
}

function WalletListField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const id = useId();
  const parsed = parseWalletList(value);
  return (
    <div className="md:col-span-2">
      <FieldLabel
        htmlFor={id}
        hint={
          <label className="cursor-pointer font-semibold text-iris-deep hover:underline">
            Import CSV or text file
            <input
              type="file"
              accept=".csv,.txt,text/csv,text/plain"
              className="sr-only"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                // Files often have a header row or extra columns: keep the wallets.
                const found = (await file.text()).match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g) ?? [];
                if (!found.length) return void toast.error("No wallet addresses found in that file.");
                onChange([value.trim(), ...found].filter(Boolean).join("\n"));
              }}
            />
          </label>
        }
      >
        {label} wallets
      </FieldLabel>
      <textarea
        id={id}
        rows={5}
        spellCheck={false}
        placeholder="One wallet address per line"
        className="field py-3 font-mono text-[11px]"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <p className="mt-1.5 text-[11px] text-ink-mute">
        {parsed.wallets.length.toLocaleString("en-US")} {parsed.wallets.length === 1 ? "wallet" : "wallets"}
        {parsed.duplicates > 0 && ` · ${parsed.duplicates} repeated`}
        {parsed.invalid.length > 0 && <span className="text-danger-ink"> · {parsed.invalid.length} not valid</span>}
      </p>
    </div>
  );
}

export function PaymentSelect({ value, onChange }: { value: Address; onChange: (value: Address) => void }) {
  const id = useId();
  return (
    <div>
      <FieldLabel htmlFor={id}>Paid in</FieldLabel>
      <select id={id} className="field" value={value} onChange={(event) => onChange(event.target.value as Address)}>
        <option value={zeroAddress}>ETH</option>
        {ARIWA_TOKEN && <option value={ARIWA_TOKEN}>ARIWA</option>}
      </select>
    </div>
  );
}

/** The platform's share of paid mints: off, or a percentage. */
export function FeeField({ value, onChange, disabled }: { value: FeeValue; onChange: (value: FeeValue) => void; disabled?: boolean }) {
  return (
    <div className="space-y-4">
      <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-semibold text-ink">
        <input
          type="checkbox"
          checked={value.on}
          disabled={disabled}
          onChange={(event) => onChange({ ...value, on: event.target.checked })}
          className="size-4 accent-iris"
        />
        Charge a platform fee
      </label>
      {value.on && (
        <TextField
          label="Percent of each paid mint"
          hint={`Up to ${MAX_FEE_BPS / 100}%`}
          className="max-w-64"
          inputMode="decimal"
          placeholder="5"
          disabled={disabled}
          value={value.percent}
          onChange={(percent) => onChange({ ...value, percent })}
        />
      )}
    </div>
  );
}

/* ---- Art ---- */

export interface ArtValue {
  folder: string;
  suffix: ".json" | "";
}

/** Find token 1 in the folder, trying the two usual file names. */
const findFirstToken = (baseUri: string) => findToken(baseUri, "1");

export function ArtField({ value, onChange, optional }: { value: ArtValue; onChange: (value: ArtValue) => void; optional?: boolean }) {
  const [checking, setChecking] = useState(false);
  const [found, setFound] = useState<Awaited<ReturnType<typeof findFirstToken>> | undefined>();
  const baseUri = metadataBaseUri(value.folder);

  async function check() {
    if (!baseUri) return;
    setChecking(true);
    const result = await findFirstToken(baseUri);
    setFound(result);
    if (result) onChange({ ...value, suffix: result.suffix });
    setChecking(false);
  }

  return (
    <div>
      <div className="flex flex-wrap items-end gap-2">
        <TextField
          label="Metadata folder"
          hint={`${optional ? "Optional · " : ""}IPFS folder with 1.json, 2.json, …`}
          className="min-w-72 flex-1"
          placeholder="ipfs://…"
          value={value.folder}
          disabled={checking}
          onChange={(folder) => {
            setFound(undefined);
            onChange({ ...value, folder });
          }}
        />
        <button type="button" disabled={!baseUri || checking} onClick={() => void check()} className="btn-soft h-12 px-5 text-[11px]">
          {checking && <Loader2 className="size-3.5 animate-spin" />}
          Check art
        </button>
      </div>
      {found && (
        <div className="mt-3 flex items-center gap-3">
          <NftImage sources={[found.token.image]} alt="" className="size-16 rounded-xl" />
          <p className="text-[12px] text-ink-soft">Found token 1: <span className="font-semibold text-ink">{found.token.name ?? "unnamed"}</span></p>
        </div>
      )}
      {found === null && (
        <p className="mt-2 text-[11.5px] text-warning-ink">Token 1 was not found in this folder. Check the link, or try again if it was just uploaded.</p>
      )}
    </div>
  );
}

/* ---- Basics ---- */

export function Heading({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-4">
      <h2 className="font-header text-[16px] font-extrabold tracking-[-0.02em] text-ink">{children}</h2>
      {hint && <p className="mt-1 text-[11.5px] leading-5 text-ink-mute">{hint}</p>}
    </div>
  );
}

export function TextField({
  label, hint, value, onChange, className, multiline, placeholder, inputMode, disabled,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  multiline?: boolean;
  placeholder?: string;
  inputMode?: "numeric" | "decimal";
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className={className}>
      <FieldLabel htmlFor={id} hint={hint}>{label}</FieldLabel>
      {multiline ? (
        <textarea id={id} rows={4} className="field py-3" value={value} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input id={id} className="field" value={value} placeholder={placeholder} inputMode={inputMode} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
      )}
    </div>
  );
}
