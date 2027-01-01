"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { useAccount, useBalance, useDeployContract, usePublicClient, useReadContract, useSwitchChain } from "wagmi";
import { formatUnits, isAddress, zeroAddress, type Abi, type Address } from "viem";
import { toast } from "sonner";
import { FieldLabel, FormError, NftImage } from "@/components/marketplace/ui";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import { giwaSepolia } from "@/lib/contracts/config";
import { LaunchpadCollectionABI } from "@/lib/contracts/LaunchpadCollectionABI";
import { ALLOWLIST_CHUNK, encodeProof, parseWalletList, type Allowlist } from "@/lib/launchpad/allowlist";
import { ERC20_PAYMENT_ABI } from "@/lib/launchpad/currency";
import { GALLERY_KEYS, metadataBaseUri, normalizeArt, type LaunchpadDrop } from "@/lib/launchpad/drops";
import { ARIWA_TOKEN, PAYMENT_DECIMALS, paymentSymbol, priceLabel, useLaunchInfo } from "@/lib/launchpad/hooks";
import {
  PHASE_KINDS, PHASE_LABELS, PUBLIC_PHASE, buildSchedule, toDropPhases,
  type LaunchInfo, type PhaseForm, type PhaseKind, type ScheduleForm,
} from "@/lib/launchpad/schedule";
import { IPFS_GATEWAY, MEDIA_URL } from "@/lib/marketplace/config";
import { marketErrorMessage } from "@/lib/marketplace/errors";
import { useTxFlow } from "@/lib/marketplace/hooks/flow";
import { parseTokenJson, resolveMediaUrl, slugify } from "@/lib/marketplace/metadata";
import { mediaCandidates } from "@/lib/media/ipfs";
import { useAdminRequest, type AdminRequest } from "./LaunchpadCollections";

const TEXT_FIELDS = ["name", "symbol", "slug", "description", "image_url", "banner_url", ...GALLERY_KEYS, "website_url", "x_url", "discord_url", "telegram_url"] as const;
type Details = Record<(typeof TEXT_FIELDS)[number], string>;

const toLocal = (unix: number) => format(new Date(unix * 1000), "yyyy-MM-dd'T'HH:mm");
const nowSeconds = () => Math.floor(Date.now() / 1000);

function emptySchedule(): ScheduleForm {
  const hour = 3600;
  const start = Math.ceil(nowSeconds() / hour) * hour + 24 * hour;
  const phase = (endsAt: number, limit: string): PhaseForm => ({ enabled: true, endsAt: toLocal(endsAt), price: "", limit, wallets: "" });
  return {
    startsAt: toLocal(start),
    phases: { 0: phase(start + 2 * hour, "1"), 1: phase(start + 4 * hour, "1"), 2: phase(start + 28 * hour, "") },
  };
}

/** Save each list's proofs before the contract points at its root. */
async function uploadAllowlists(request: AdminRequest, lists: Allowlist[], onProgress: (text: string) => void) {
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

export function LaunchpadCollectionEditor({
  drop: initial,
  onSaved,
  onDone,
  onDelete,
}: {
  drop?: LaunchpadDrop;
  onSaved: (drop: LaunchpadDrop) => void;
  onDone?: (drop: LaunchpadDrop) => void;
  onDelete?: () => void;
}) {
  const request = useAdminRequest();
  // A new collection becomes a saved draft on the way to being deployed.
  const [draft, setDraft] = useState<LaunchpadDrop>();
  const drop = initial ?? draft;
  const [details, setDetails] = useState<Details>(
    () => Object.fromEntries(TEXT_FIELDS.map((key) => [key, initial?.[key] ?? ""])) as Details,
  );
  const [slugEdited, setSlugEdited] = useState(Boolean(initial));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (key: keyof Details) => (value: string) =>
    setDetails((current) => ({
      ...current,
      [key]: value,
      ...(key === "name" && !slugEdited ? { slug: slugify(value) } : {}),
    }));

  async function saveDetails(extra: Partial<Pick<LaunchpadDrop, "published">> = {}): Promise<LaunchpadDrop> {
    const { collection } = await request<{ collection: LaunchpadDrop }>(drop ? `collections/${drop.id}` : "collections", {
      method: drop ? "PATCH" : "POST",
      body: { ...details, ...extra },
    });
    if (!initial) setDraft(collection);
    onSaved(collection);
    return collection;
  }

  async function save(extra?: Partial<Pick<LaunchpadDrop, "published">>) {
    setSaving(true);
    setError(null);
    try {
      await saveDetails(extra);
      toast.success(drop?.contract_address ? "Collection saved." : "Draft saved.");
    } catch (saveError) {
      setError((saveError as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function attach(id: string, address: string) {
    const { collection } = await request<{ collection: LaunchpadDrop }>(`collections/${id}`, {
      method: "PATCH",
      body: { contract_address: address },
    });
    onSaved(collection);
    onDone?.(collection);
  }

  return (
    <div className="space-y-8 border-t border-ink/[0.08] bg-cream-2/30 px-6 py-6">
      <section>
        <Heading>Details</Heading>
        <div className="grid gap-4 md:grid-cols-2">
          <TextField label="Name" value={details.name} onChange={set("name")} />
          <TextField label="Symbol" hint="Optional" value={details.symbol} onChange={(value) => set("symbol")(value.toUpperCase())} />
          <TextField
            label="Page link"
            hint={`/launchpad/${details.slug || "…"}`}
            value={details.slug}
            onChange={(value) => {
              setSlugEdited(true);
              set("slug")(value);
            }}
          />
          <TextField label="Cover art" hint="Optional · IPFS or https link" placeholder="ipfs://…" value={details.image_url} onChange={set("image_url")} />
          <TextField label="Description" hint="Optional" className="md:col-span-2" multiline value={details.description} onChange={set("description")} />
          <TextField label="Banner" hint="Optional" placeholder="ipfs://…" value={details.banner_url} onChange={set("banner_url")} />
          <TextField label="Website" hint="Optional" value={details.website_url} onChange={set("website_url")} />
          <TextField label="X" hint="Optional" placeholder="x.com/…" value={details.x_url} onChange={set("x_url")} />
          <TextField label="Discord" hint="Optional" placeholder="discord.gg/…" value={details.discord_url} onChange={set("discord_url")} />
          <TextField label="Telegram" hint="Optional" placeholder="t.me/…" value={details.telegram_url} onChange={set("telegram_url")} />
          <fieldset className="rounded-2xl border border-ink/[0.1] bg-paper/60 p-4 md:col-span-2">
            <legend className="sr-only">Artwork</legend>
            <p className="text-[13px] font-semibold text-ink">Artwork</p>
            <p className="mt-1 text-[11.5px] leading-5 text-ink-mute">
              Up to 3 pictures shown large next to the mint panel. Square pictures fit best. Leave all empty to show the cover art.
            </p>
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              {GALLERY_KEYS.map((key, index) => (
                <div key={key}>
                  <ArtPreview url={details[key]} empty={`Artwork ${index + 1}`} className="mb-3 aspect-square w-full rounded-2xl" />
                  <TextField label={`Artwork ${index + 1}`} hint="Optional" placeholder="ipfs://…" value={details[key]} onChange={set(key)} />
                </div>
              ))}
            </div>
          </fieldset>
        </div>
        <div className="mt-4 space-y-3">
          <FormError message={error} />
          {!drop?.contract_address && (
            <p className="text-[11px] text-ink-mute">A draft keeps these details. Supply, art and phases are saved when you deploy.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={saving} onClick={() => void save()} className="btn-soft h-11 px-5 text-[11px]">
              {saving && <Loader2 className="size-3.5 animate-spin" />}
              {drop?.contract_address ? "Save details" : "Save as draft"}
            </button>
            {drop?.contract_address && (
              <button type="button" disabled={saving} onClick={() => void save({ published: !drop.published })} className="btn-soft h-11 px-5 text-[11px]">
                {drop.published ? "Hide from launchpad" : "Show on launchpad"}
              </button>
            )}
            {onDelete && (
              <button type="button" onClick={onDelete} className="h-11 px-4 text-[11px] font-semibold text-danger-ink hover:underline">
                Delete draft
              </button>
            )}
          </div>
        </div>
      </section>

      {drop?.contract_address ? (
        <DeployedSettings address={drop.contract_address} request={request} />
      ) : (
        <DeployForm name={details.name} symbol={details.symbol} request={request} saveDetails={saveDetails} attach={attach} draft={drop} />
      )}
    </div>
  );
}

/* ---- Before deployment ---- */

function DeployForm({
  name, symbol, request, saveDetails, attach, draft,
}: {
  name: string;
  symbol: string;
  request: AdminRequest;
  saveDetails: () => Promise<LaunchpadDrop>;
  attach: (id: string, address: string) => Promise<void>;
  draft?: LaunchpadDrop;
}) {
  const { address: wallet, chainId } = useAccount();
  const client = usePublicClient({ chainId: giwaSepolia.id });
  const { deployContractAsync } = useDeployContract();
  const { switchChainAsync } = useSwitchChain();
  const [supply, setSupply] = useState("");
  const [payment, setPayment] = useState<Address>(zeroAddress);
  const [art, setArt] = useState<ArtValue>({ folder: "", suffix: ".json" });
  const [schedule, setSchedule] = useState(emptySchedule);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState("");

  async function deploy() {
    setError(null);
    if (!/^[1-9]\d{0,8}$/.test(supply.trim())) return setError("Enter how many NFTs the collection has.");
    const folder = art.folder.trim();
    const baseUri = folder ? metadataBaseUri(folder) : "";
    if (baseUri === null) return setError("Enter a valid IPFS folder, or leave it empty to add the art later.");
    const built = buildSchedule(schedule, PAYMENT_DECIMALS, nowSeconds());
    if ("error" in built) return setError(built.error);
    if (!wallet || !client) return setError("Connect the admin wallet first.");

    let deployed: Address | null | undefined;
    try {
      setProgress("Saving details…");
      const saved = await saveDetails();
      await uploadAllowlists(request, built.allowlists, setProgress);
      if (chainId !== giwaSepolia.id) await switchChainAsync({ chainId: giwaSepolia.id });

      setProgress("Confirm the deployment in your wallet…");
      const { LaunchpadCollectionBytecode } = await import("@/lib/contracts/LaunchpadCollectionBytecode");
      const hash = await deployContractAsync({
        chainId: giwaSepolia.id,
        abi: LaunchpadCollectionABI,
        bytecode: LaunchpadCollectionBytecode,
        args: [wallet, saved.name, saved.symbol, BigInt(supply.trim()), payment, baseUri, art.suffix, built.startTime, built.phases],
      });
      setProgress("Waiting for GIWA to confirm…");
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (receipt.status !== "success") throw new Error("The deployment reverted on-chain.");
      deployed = receipt.contractAddress;
      if (!deployed) throw new Error("GIWA did not return the contract address.");

      setProgress("Publishing the page…");
      await attach(saved.id, deployed);
      toast.success(
        baseUri
          ? `${saved.name} is on the launchpad as Upcoming. Set it to Open when minting should start.`
          : `${saved.name} is on the launchpad as Upcoming. Add its art from Manage whenever you are ready.`,
      );
    } catch (deployError) {
      if (deployed) {
        // The contract exists: keep its address so a retry cannot deploy a second one.
        setExisting(deployed);
        setError(`The contract is deployed at ${deployed}, but its page was not published. Use "Link contract" below to finish.`);
      } else {
        setError(marketErrorMessage(deployError));
      }
    } finally {
      setProgress(null);
    }
  }

  async function link() {
    if (!draft || !client) return;
    setError(null);
    setProgress("Checking the contract…");
    try {
      if (!isAddress(existing.trim(), { strict: false })) throw new Error("That is not a contract address.");
      const address = existing.trim() as Address;
      await client
        .readContract({ address, abi: LaunchpadCollectionABI, functionName: "launchInfo" })
        .catch(() => {
          throw new Error("That address is not a launchpad collection contract.");
        });
      await attach(draft.id, address);
      toast.success("Contract linked.");
    } catch (linkError) {
      setError((linkError as Error).message);
    } finally {
      setProgress(null);
    }
  }

  return (
    <>
      <section>
        <Heading>Art and supply</Heading>
        <div className="grid gap-4 md:grid-cols-2">
          <TextField label="Supply" inputMode="numeric" value={supply} onChange={setSupply} />
          <PaymentSelect value={payment} onChange={setPayment} />
        </div>
        <p className="mt-2 text-[11px] text-ink-mute">Name, symbol, supply and payment currency cannot change in the contract after it is deployed.</p>
        <div className="mt-4"><ArtField value={art} onChange={setArt} /></div>
      </section>

      <section>
        <Heading>Mint phases</Heading>
        <ScheduleFields form={schedule} onChange={setSchedule} symbol={paymentSymbol(payment)} />
      </section>

      <div className="space-y-3">
        <FormError message={error} />
        <button type="button" disabled={Boolean(progress) || !name} onClick={() => void deploy()} className="btn-iris px-6 text-[12px]">
          {progress && <Loader2 className="size-4 animate-spin" />}
          {progress ?? "Deploy and publish"}
        </button>
        <p className="text-[11px] text-ink-mute">Your connected wallet pays the gas and becomes the contract owner.</p>
      </div>

      {draft && (
        <details open={Boolean(existing)}>
          <summary className="cursor-pointer text-[11.5px] font-semibold text-ink-soft">Already deployed this contract?</summary>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <TextField label="Contract address" className="min-w-72 flex-1" placeholder="0x…" value={existing} onChange={setExisting} />
            <button type="button" disabled={Boolean(progress)} onClick={() => void link()} className="btn-soft h-12 px-5 text-[11px]">Link contract</button>
          </div>
        </details>
      )}
    </>
  );
}

function PaymentSelect({ value, onChange }: { value: Address; onChange: (value: Address) => void }) {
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

/* ---- After deployment ---- */

function DeployedSettings({ address, request }: { address: Address; request: AdminRequest }) {
  const { address: wallet } = useAccount();
  const { data: info, isError, refetch } = useLaunchInfo(address);

  if (!info) {
    return isError ? (
      <div className="space-y-3">
        <FormError message="The contract could not be read from GIWA." />
        <button type="button" onClick={() => void refetch()} className="btn-soft h-10 px-4 text-[11px]">Try again</button>
      </div>
    ) : (
      <p className="text-[12px] text-ink-mute">Reading the contract…</p>
    );
  }

  const isOwner = wallet?.toLowerCase() === info.owner.toLowerCase();
  return (
    <>
      {!isOwner && (
        <p className="rounded-2xl border border-warning/30 bg-warning/[0.07] px-4 py-3 text-[11.5px] text-warning-ink">
          Only the contract owner ({info.owner}) can change the phases, art or proceeds.
        </p>
      )}
      <PhaseSettings address={address} info={info} request={request} canWrite={isOwner} />
      <ArtSettings address={address} canWrite={isOwner} />
      <TreasurySettings address={address} info={info} canWrite={isOwner} />
    </>
  );
}

function PhaseSettings({ address, info, request, canWrite }: { address: Address; info: LaunchInfo; request: AdminRequest; canWrite: boolean }) {
  const flow = useTxFlow();
  const [form, setForm] = useState<ScheduleForm | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Fill the form once from the contract; later refetches must not undo edits.
  const [initialInfo] = useState(info);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      const next = emptySchedule();
      for (const kind of PHASE_KINDS) next.phases[kind].enabled = false;
      const phases = toDropPhases(initialInfo);
      next.startsAt = toLocal(phases[0].startsAt);
      await Promise.all(
        phases.map(async (phase) => {
          const wallets =
            phase.kind === PUBLIC_PHASE
              ? []
              : (await request<{ wallets: string[] }>(`allowlist?root=${phase.merkleRoot}`)).wallets;
          next.phases[phase.kind] = {
            enabled: true,
            endsAt: toLocal(phase.endsAt),
            price: formatUnits(phase.price, PAYMENT_DECIMALS),
            limit: phase.maxPerWallet ? String(phase.maxPerWallet) : "",
            wallets: wallets.join("\n"),
          };
        }),
      );
      if (!cancelled) setForm(next);
    }
    load().catch((loadError: Error) => {
      if (!cancelled) setError(loadError.message);
    });
    return () => {
      cancelled = true;
    };
  }, [initialInfo, request]);

  async function update() {
    if (!form) return;
    setError(null);
    const built = buildSchedule(form, PAYMENT_DECIMALS, nowSeconds());
    if ("error" in built) return setError(built.error);
    try {
      await uploadAllowlists(request, built.allowlists, setProgress);
      setProgress("Updating the contract…");
      await flow.run(
        [
          {
            id: "phases",
            label: "Update phases",
            prepare: async () => ({
              address,
              abi: LaunchpadCollectionABI as Abi,
              functionName: "setPhases",
              args: [built.startTime, built.phases],
            }),
          },
        ],
        { success: "Phases updated." },
      );
    } catch (updateError) {
      setError((updateError as Error).message);
    } finally {
      setProgress(null);
    }
  }

  return (
    <section>
      <Heading>Mint phases</Heading>
      {form ? (
        <ScheduleFields form={form} onChange={setForm} symbol={paymentSymbol(info.paymentToken)} />
      ) : (
        !error && <p className="text-[12px] text-ink-mute">Loading the schedule…</p>
      )}
      <div className="mt-4 space-y-3">
        <FormError message={error ?? flow.error} />
        <button type="button" disabled={!canWrite || !form || Boolean(progress)} onClick={() => void update()} className="btn-ink h-11 px-5 text-[11px]">
          {progress && <Loader2 className="size-3.5 animate-spin" />}
          {progress ?? "Update phases"}
        </button>
      </div>
    </section>
  );
}

function ArtSettings({ address, canWrite }: { address: Address; canWrite: boolean }) {
  const flow = useTxFlow();
  const [art, setArt] = useState<ArtValue>({ folder: "", suffix: ".json" });
  const baseUri = metadataBaseUri(art.folder);
  return (
    <section>
      <Heading>Replace the art</Heading>
      <ArtField value={art} onChange={setArt} />
      <div className="mt-4 space-y-3">
        <FormError message={flow.error} />
        <button
          type="button"
          disabled={!canWrite || !baseUri || flow.running}
          onClick={() =>
            void flow.run(
              [
                {
                  id: "art",
                  label: "Update art",
                  prepare: async () => ({ address, abi: LaunchpadCollectionABI as Abi, functionName: "setBaseURI", args: [baseUri, art.suffix] }),
                },
              ],
              { success: "Art updated." },
            )
          }
          className="btn-soft h-11 px-5 text-[11px]"
        >
          {flow.running && <Loader2 className="size-3.5 animate-spin" />}
          Update art
        </button>
      </div>
    </section>
  );
}

function TreasurySettings({ address, info, canWrite }: { address: Address; info: LaunchInfo; canWrite: boolean }) {
  const flow = useTxFlow();
  const isNative = info.paymentToken === zeroAddress;
  const native = useBalance({ address, chainId: giwaSepolia.id, query: { enabled: isNative } });
  const token = useReadContract({
    address: info.paymentToken,
    chainId: giwaSepolia.id,
    abi: ERC20_PAYMENT_ABI,
    functionName: "balanceOf",
    args: [address],
    query: { enabled: !isNative },
  });
  const proceeds = (isNative ? native.data?.value : token.data) ?? 0n;
  const [to, setTo] = useState("");
  const [quantity, setQuantity] = useState("1");
  const validMint = isAddress(to.trim(), { strict: false }) && /^[1-9]\d{0,3}$/.test(quantity.trim());

  const send = (id: string, label: string, functionName: string, args: readonly unknown[], success: string) =>
    flow.run([{ id, label, prepare: async () => ({ address, abi: LaunchpadCollectionABI as Abi, functionName, args }) }], { success });

  return (
    <section>
      <Heading>Team mint and proceeds</Heading>
      <div className="flex flex-wrap items-end gap-2">
        <TextField label="Mint for free to" className="min-w-72 flex-1" placeholder="0x…" value={to} onChange={setTo} />
        <TextField label="Quantity" className="w-28" inputMode="numeric" value={quantity} onChange={setQuantity} />
        <button
          type="button"
          disabled={!canWrite || !validMint || flow.running}
          onClick={() => void send("team", "Team mint", "ownerMint", [to.trim(), BigInt(quantity.trim())], "Team mint confirmed.")}
          className="btn-soft h-12 px-5 text-[11px]"
        >
          Mint
        </button>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <p className="text-[12px] text-ink-soft">
          Proceeds in the contract: <span className="font-semibold text-ink">{proceeds === 0n ? `0 ${paymentSymbol(info.paymentToken)}` : priceLabel(proceeds, info.paymentToken)}</span>
        </p>
        <button
          type="button"
          disabled={!canWrite || proceeds === 0n || flow.running}
          onClick={() =>
            void (isNative
              ? send("withdraw", "Withdraw", "withdraw", [flow.account], "Proceeds sent to your wallet.")
              : send("withdraw", "Withdraw", "withdrawToken", [info.paymentToken, flow.account], "Proceeds sent to your wallet."))
          }
          className="btn-soft h-10 px-4 text-[11px]"
        >
          Withdraw to my wallet
        </button>
      </div>
      {flow.error && <div className="mt-3"><FormError message={flow.error} /></div>}
    </section>
  );
}

/* ---- Fields ---- */

function ScheduleFields({ form, onChange, symbol }: { form: ScheduleForm; onChange: (form: ScheduleForm) => void; symbol: string }) {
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
                    <DateTimePicker value={form.startsAt} onChange={(startsAt) => onChange({ ...form, startsAt })} />
                  ) : (
                    <p className="flex min-h-12 items-center text-[12px] text-ink-soft">
                      Automatically, when the {PHASE_LABELS[previous]} phase ends
                    </p>
                  )}
                </div>
                <div>
                  <FieldLabel>Ends</FieldLabel>
                  <DateTimePicker value={phase.endsAt} onChange={(endsAt) => patch(kind, { endsAt })} />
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

interface ArtValue {
  folder: string;
  suffix: ".json" | "";
}

/** Find token 1 in the folder, trying the two usual file names. */
async function findFirstToken(baseUri: string) {
  for (const suffix of [".json", ""] as const) {
    for (const url of mediaCandidates(`${baseUri}1${suffix}`, MEDIA_URL ?? "/media", IPFS_GATEWAY)) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        if (!response.ok) continue;
        return { suffix, token: parseTokenJson(await response.json()) };
      } catch {
        // Not JSON, or this gateway did not answer: try the next one.
      }
    }
  }
  return null;
}

function ArtField({ value, onChange }: { value: ArtValue; onChange: (value: ArtValue) => void }) {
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
          hint="Optional · IPFS folder with 1.json, 2.json, …"
          className="min-w-72 flex-1"
          placeholder="ipfs://… (optional)"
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

function Heading({ children }: { children: ReactNode }) {
  return <h4 className="mb-4 font-header text-[16px] font-extrabold tracking-[-0.02em] text-ink">{children}</h4>;
}

function ArtPreview({ url, empty, className }: { url: string; empty: string; className: string }) {
  const source = resolveMediaUrl(normalizeArt(url));
  if (source) return <NftImage resized sources={[source]} alt={`${empty} preview`} className={className} />;
  return (
    <div className={`flex items-center justify-center bg-cream-3 text-[11px] text-ink-mute ${className}`}>{empty}</div>
  );
}

function TextField({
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
