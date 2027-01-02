"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowUpRight, Loader2 } from "lucide-react";
import { useAccount, useBalance, usePublicClient, useReadContract } from "wagmi";
import { isAddress, zeroAddress, type Abi, type Address } from "viem";
import { toast } from "sonner";
import { CollectionAvatar, CopyButton, FormError, Modal, Skeleton, Stat, Tabs } from "@/components/marketplace/ui";
import Link from "@/components/ui/link";
import { giwaSepolia } from "@/lib/contracts/config";
import { LaunchpadCollectionABI } from "@/lib/contracts/LaunchpadCollectionABI";
import { readArtFolder } from "@/lib/launchpad/art";
import { ERC20_PAYMENT_ABI } from "@/lib/launchpad/currency";
import { metadataBaseUri, type LaunchpadDrop } from "@/lib/launchpad/drops";
import { FEE_ERROR, feeBps, feeOf, type FeeValue } from "@/lib/launchpad/fee";
import { PAYMENT_DECIMALS, paymentSymbol, priceLabel, useLaunchInfo } from "@/lib/launchpad/hooks";
import { PHASE_KINDS, buildSchedule, type LaunchInfo, type ScheduleForm } from "@/lib/launchpad/schedule";
import { EXPLORER_URL } from "@/lib/marketplace/config";
import { formatCount, sameAddress, shortAddress } from "@/lib/marketplace/format";
import { useTxFlow } from "@/lib/marketplace/hooks/flow";
import { resolveMediaUrl } from "@/lib/marketplace/metadata";
import {
  ArtField, DetailsFields, FeeField, Heading, ScheduleFields, TextField,
  changedDetails, detailsOf, loadSchedule, nowSeconds, uploadAllowlists, type ArtValue,
} from "./LaunchpadCollectionFields";
import { DropStatusControl } from "./LaunchpadStatusControl";
import { useAdminDrops, useAdminRequest, useIsFlexible, usePlatformFee, type AdminRequest } from "./useLaunchpadAdmin";

type Section = "details" | "schedule" | "items" | "earnings" | "settings";
const SECTIONS: { id: Section; label: string }[] = [
  { id: "details", label: "Details" },
  { id: "schedule", label: "Mint schedule" },
  { id: "items", label: "Supply and art" },
  { id: "earnings", label: "Earnings" },
  { id: "settings", label: "Settings" },
];

/** Everything the admin can change about a deployed collection. */
export function ManageCollection({ drop }: { drop: LaunchpadDrop }) {
  const contract = drop.contract_address!;
  const { address: wallet } = useAccount();
  const { data: info, isError, refetch } = useLaunchInfo(contract);
  const proceeds = useProceeds(contract, info);
  const { request, update } = useAdminDrops();
  const [section, setSection] = useState<Section>("details");
  const canWrite = Boolean(info) && sameAddress(wallet, info?.owner);

  const onChain = (render: (info: LaunchInfo) => ReactNode) => (
    <OnChain info={info} canWrite={canWrite} isError={isError} retry={() => void refetch()}>{render}</OnChain>
  );

  const content: Record<Section, ReactNode> = {
    details: <DetailsSection drop={drop} />,
    schedule: onChain((data) => (
      <ScheduleSection
        address={contract}
        info={data}
        canWrite={canWrite}
        request={request}
        // Open without a phase means nothing: list it as upcoming again.
        onCleared={async () => {
          if (drop.status === "open") await update(drop.id, { status: "upcoming" });
        }}
      />
    )),
    items: onChain((data) => <ItemsSection address={contract} info={data} canWrite={canWrite} />),
    earnings: (
      <div className="space-y-6">
        {info && <PlatformFeeCard address={contract} info={info} />}
        {onChain((data) => <EarningsSection address={contract} info={data} proceeds={proceeds} canWrite={canWrite} />)}
      </div>
    ),
    settings: (
      <div className="space-y-6">
        <VisibilityCard drop={drop} />
        {onChain((data) => <ContractCard address={contract} info={data} canWrite={canWrite} />)}
      </div>
    ),
  };

  return (
    <div>
      <header className="ui-container rounded-[26px] p-6">
        <div className="flex flex-wrap items-center gap-4">
          <CollectionAvatar src={resolveMediaUrl(drop.image_url)} name={drop.name} className="size-16" />
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-header text-[26px] font-extrabold tracking-[-0.04em] text-ink">{drop.name}</h1>
            <p className="truncate font-mono text-[10.5px] text-ink-mute">/launchpad/{drop.slug}</p>
          </div>
          {drop.published && (
            <Link href={`/launchpad/${drop.slug}`} target="_blank" aria-label="View page" className="btn-soft h-10 px-4 text-[11px]">
              <span className="hidden sm:inline">View page</span> <ArrowUpRight className="size-3.5" />
            </Link>
          )}
        </div>
        <div className="mt-5 grid grid-cols-2 gap-5 border-t border-ink/[0.08] pt-5 sm:grid-cols-3">
          <Stat label="Minted">{info ? `${formatCount(info.totalMinted)} / ${formatCount(info.maxSupply)}` : "—"}</Stat>
          <Stat label="To withdraw">{info && proceeds !== undefined ? amountLabel(proceeds, info.paymentToken) : "—"}</Stat>
          <div className="col-span-2 sm:col-span-1"><DropStatusControl drop={drop} /></div>
        </div>
      </header>

      <Tabs className="mt-6" tabs={SECTIONS} value={section} onChange={setSection} />
      {/* Hidden rather than removed, so changing tabs never loses an edit. */}
      {SECTIONS.map(({ id }) => (
        <div key={id} role="tabpanel" hidden={id !== section} className="mt-6">{content[id]}</div>
      ))}
    </div>
  );
}

/** The part saved in the contract, once it is read. Only the owner can change it. */
function OnChain({
  info, canWrite, isError, retry, children,
}: {
  info: LaunchInfo | undefined;
  canWrite: boolean;
  isError: boolean;
  retry: () => void;
  children: (info: LaunchInfo) => ReactNode;
}) {
  if (info) {
    return (
      <div className="space-y-6">
        {!canWrite && (
          <p className="rounded-2xl border border-warning/30 bg-warning/[0.07] px-4 py-3 text-[11.5px] text-warning-ink">
            This is saved in the contract, so only its owner ({shortAddress(info.owner)}) can change it. Connect that wallet to edit.
          </p>
        )}
        {children(info)}
      </div>
    );
  }
  return isError ? (
    <div className="space-y-3">
      <FormError message="The contract could not be read from GIWA." />
      <button type="button" onClick={retry} className="btn-soft h-10 px-4 text-[11px]">Try again</button>
    </div>
  ) : (
    <Skeleton className="h-64 rounded-[26px]" />
  );
}

type OwnerSection = "earnings" | "schedule" | "items" | "contract";
const OWNER_SECTIONS: { id: OwnerSection; label: string }[] = [
  { id: "earnings", label: "Earnings" },
  { id: "schedule", label: "Mint schedule" },
  { id: "items", label: "Supply and art" },
  { id: "contract", label: "Contract" },
];

/** What a creator controls in the contract they own. The page's text stays with the admin. */
export function OwnerContract({ address, request }: { address: Address; request: AdminRequest }) {
  const { address: wallet } = useAccount();
  const { data: info, isError, refetch } = useLaunchInfo(address);
  const proceeds = useProceeds(address, info);
  const [section, setSection] = useState<OwnerSection>("earnings");
  const canWrite = Boolean(info) && sameAddress(wallet, info?.owner);

  const content: Record<OwnerSection, (info: LaunchInfo) => ReactNode> = {
    earnings: (data) => <EarningsSection address={address} info={data} proceeds={proceeds} canWrite={canWrite} />,
    schedule: (data) => <ScheduleSection address={address} info={data} canWrite={canWrite} request={request} />,
    items: (data) => <ItemsSection address={address} info={data} canWrite={canWrite} />,
    contract: (data) => <ContractCard address={address} info={data} canWrite={canWrite} />,
  };
  return (
    <div>
      <Tabs tabs={OWNER_SECTIONS} value={section} onChange={setSection} />
      {OWNER_SECTIONS.map(({ id }) => (
        <div key={id} role="tabpanel" hidden={id !== section} className="mt-6">
          <OnChain info={info} canWrite={canWrite} isError={isError} retry={() => void refetch()}>{content[id]}</OnChain>
        </div>
      ))}
    </div>
  );
}

const amountLabel = (value: bigint, token: Address) => (value === 0n ? `0 ${paymentSymbol(token)}` : priceLabel(value, token));

/** What the owner can withdraw: the balance without the platform's fees. Undefined until it is known. */
function useProceeds(address: Address, info: LaunchInfo | undefined): bigint | undefined {
  const isNative = info?.paymentToken === zeroAddress;
  const fee = usePlatformFee(address);
  const native = useBalance({ address, chainId: giwaSepolia.id, query: { enabled: isNative } });
  const token = useReadContract({
    address: info?.paymentToken,
    chainId: giwaSepolia.id,
    abi: ERC20_PAYMENT_ABI,
    functionName: "balanceOf",
    args: [address],
    query: { enabled: Boolean(info) && !isNative },
  });
  const balance = isNative ? native.data?.value : token.data;
  if (balance === undefined || !fee) return undefined;
  // The two are read separately, so one can be a mint ahead of the other.
  return balance > fee.owed ? balance - fee.owed : 0n;
}

/** One owner-only call to the collection's contract. */
function useOwnerCall(address: Address) {
  const flow = useTxFlow();
  return {
    ...flow,
    send: (label: string, functionName: string, args: readonly unknown[], success: string) =>
      flow.run(
        [{ id: functionName, label, prepare: async () => ({ address, abi: LaunchpadCollectionABI as Abi, functionName, args }) }],
        { success },
      ),
  };
}

function Card({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="ui-container rounded-[26px] p-6">
      <Heading hint={hint}>{title}</Heading>
      {children}
    </section>
  );
}

function ActionButton({ busy, children, ...props }: { busy?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className="btn-ink h-11 px-5 text-[11px]" {...props} disabled={props.disabled || busy}>
      {busy && <Loader2 className="size-3.5 animate-spin" />}
      {children}
    </button>
  );
}

/* ---- Details ---- */

function DetailsSection({ drop }: { drop: LaunchpadDrop }) {
  const request = useAdminRequest();
  const client = usePublicClient({ chainId: giwaSepolia.id });
  const { update } = useAdminDrops();
  const [details, setDetails] = useState(() => detailsOf(drop));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changes = changedDetails(details, drop);
  const dirty = Object.keys(changes).length > 0;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      setDetails(detailsOf(await update(drop.id, changes)));
      toast.success("Details saved.");
    } catch (saveError) {
      setError((saveError as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card title="Details" hint="Shown on the launchpad. Saving is free and needs no transaction.">
      <DetailsFields
        deployed
        gallery={{
          upload: async (picture) => (await request<{ url: string }>("artwork", { method: "POST", body: picture })).url,
          findFolder: async () => (drop.contract_address && client ? readArtFolder(client, drop.contract_address) : null),
        }}
        value={details}
        onChange={(change) => setDetails((current) => ({ ...current, ...change }))}
      />
      <div className="mt-5 space-y-3">
        {changes.slug !== undefined && <p className="text-[11.5px] text-warning-ink">Links to the old page address will stop working.</p>}
        <FormError message={error} />
        <div className="flex flex-wrap items-center gap-2">
          <ActionButton busy={saving} disabled={!dirty} onClick={() => void save()}>Save changes</ActionButton>
          {dirty && !saving && (
            <button type="button" onClick={() => setDetails(detailsOf(drop))} className="h-11 px-4 text-[11px] font-semibold text-ink-soft hover:underline">
              Discard
            </button>
          )}
        </div>
      </div>
    </Card>
  );
}

/* ---- Mint schedule ---- */

function ScheduleSection({
  address, info, canWrite, request, onCleared,
}: {
  address: Address;
  info: LaunchInfo;
  canWrite: boolean;
  /** Loads and saves the wallet lists. Must be stable between renders. */
  request: AdminRequest;
  onCleared?: () => Promise<void>;
}) {
  const flow = useOwnerCall(address);
  const flexible = useIsFlexible(address);
  const [form, setForm] = useState<ScheduleForm | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Fill the form once from the contract; later refetches must not undo edits.
  const [initialInfo] = useState(info);
  useEffect(() => {
    let cancelled = false;
    loadSchedule(initialInfo, request).then(
      (loaded) => {
        if (!cancelled) setForm(loaded);
      },
      (loadError: Error) => {
        if (!cancelled) setError(loadError.message);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [initialInfo, request, attempt]);

  const clearing = Boolean(form) && !PHASE_KINDS.some((kind) => form!.phases[kind].enabled);

  async function save() {
    if (!form) return;
    setError(null);
    const built = buildSchedule(form, PAYMENT_DECIMALS, nowSeconds());
    if ("error" in built) return setError(built.error);
    try {
      await uploadAllowlists(request, built.allowlists, setProgress);
      setProgress("Updating the contract…");
      const saved = await flow.send("Update schedule", "setPhases", [built.startTime, built.phases], "Mint schedule updated.");
      if (saved && clearing) await onCleared?.();
    } catch (saveError) {
      setError((saveError as Error).message);
    } finally {
      setProgress(null);
    }
  }

  const blocked = clearing && flexible === false;
  return (
    <Card title="Mint schedule" hint="Times are in your time zone. Each phase starts when the one before it ends.">
      {form ? (
        <ScheduleFields form={form} onChange={setForm} symbol={paymentSymbol(info.paymentToken)} />
      ) : error ? (
        <button type="button" onClick={() => { setError(null); setAttempt(attempt + 1); }} className="btn-soft h-10 px-4 text-[11px]">Try again</button>
      ) : (
        <Skeleton className="h-40" />
      )}
      <div className="mt-5 space-y-3">
        {blocked ? (
          <p className="text-[11.5px] text-warning-ink">This contract was deployed before phases became optional, so it needs at least one.</p>
        ) : (
          clearing && info.phases.length > 0 && (
            <p className="text-[11.5px] text-warning-ink">Saving without phases closes the mint until you add them again.</p>
          )
        )}
        <FormError message={error ?? flow.error} />
        <ActionButton
          busy={Boolean(progress)}
          disabled={!canWrite || !form || (clearing && (flexible !== true || info.phases.length === 0))}
          onClick={() => void save()}
        >
          {progress ?? "Save schedule"}
        </ActionButton>
      </div>
    </Card>
  );
}

/* ---- Supply and art ---- */

function ItemsSection({ address, info, canWrite }: { address: Address; info: LaunchInfo; canWrite: boolean }) {
  const flexible = useIsFlexible(address);
  return (
    <>
      <SupplyCard address={address} info={info} canWrite={canWrite} flexible={flexible} />
      <ArtCard address={address} canWrite={canWrite} flexible={flexible} />
      <TeamMintCard address={address} info={info} canWrite={canWrite} />
    </>
  );
}

function SupplyCard({ address, info, canWrite, flexible }: { address: Address; info: LaunchInfo; canWrite: boolean; flexible?: boolean }) {
  const flow = useOwnerCall(address);
  const [edited, setEdited] = useState<string | null>(null);
  const value = edited ?? String(info.maxSupply);
  const next = /^[1-9]\d{0,8}$/.test(value.trim()) ? BigInt(value.trim()) : undefined;
  const started = info.totalMinted > 0n;

  let problem: string | null = null;
  if (next === undefined) problem = "Enter a whole number above zero.";
  else if (next < info.totalMinted) problem = `${formatCount(info.totalMinted)} NFTs are already minted.`;
  else if (started && next > info.maxSupply) problem = "The supply can only go down once minting has started.";
  const changed = next !== info.maxSupply;

  return (
    <Card
      title="Supply"
      hint={
        flexible === false
          ? "Fixed when this contract was deployed. New collections can change it."
          : started
            ? "Minting has started, so the supply can only go down, and lowering it cannot be undone."
            : "You can change this freely until the first NFT is minted."
      }
    >
      <div className="flex flex-wrap items-end gap-2">
        <TextField label="Number of NFTs" className="w-48" inputMode="numeric" disabled={!flexible} value={value} onChange={setEdited} />
        {flexible && (
          <ActionButton
            className="btn-ink h-12 px-5 text-[11px]"
            busy={flow.running}
            disabled={!canWrite || !changed || Boolean(problem)}
            onClick={() => void flow.send("Update supply", "setMaxSupply", [next], "Supply updated.")}
          >
            Save supply
          </ActionButton>
        )}
      </div>
      {changed && problem && <p className="mt-2 text-[11.5px] text-danger-ink">{problem}</p>}
      {changed && !problem && started && next === info.totalMinted && (
        <p className="mt-2 text-[11.5px] text-warning-ink">This ends the mint for good: the collection will show as sold out.</p>
      )}
      {flow.error && <div className="mt-3"><FormError message={flow.error} /></div>}
    </Card>
  );
}

function ArtCard({ address, canWrite, flexible }: { address: Address; canWrite: boolean; flexible?: boolean }) {
  const flow = useOwnerCall(address);
  const [edited, setEdited] = useState<ArtValue | null>(null);
  // Contracts that can change their supply can also say where their art is.
  const { data } = useReadContract({
    address,
    chainId: giwaSepolia.id,
    abi: LaunchpadCollectionABI,
    functionName: "metadataURI",
    query: { enabled: flexible === true },
  });
  const saved: ArtValue = { folder: data?.[0] ?? "", suffix: data?.[1] === "" ? "" : ".json" };
  const art = edited ?? saved;
  const baseUri = metadataBaseUri(art.folder);
  const changed = baseUri !== metadataBaseUri(saved.folder) || art.suffix !== saved.suffix;

  return (
    <Card title="Art" hint="Point the collection at another metadata folder, for example to reveal the final art.">
      <ArtField value={art} onChange={setEdited} />
      <div className="mt-4 space-y-3">
        <FormError message={flow.error} />
        <ActionButton
          busy={flow.running}
          disabled={!canWrite || !baseUri || !changed}
          onClick={() => void flow.send("Update art", "setBaseURI", [baseUri, art.suffix], "Art updated.")}
        >
          Save art
        </ActionButton>
      </div>
    </Card>
  );
}

function TeamMintCard({ address, info, canWrite }: { address: Address; info: LaunchInfo; canWrite: boolean }) {
  const flow = useOwnerCall(address);
  const [to, setTo] = useState("");
  const [quantity, setQuantity] = useState("1");
  const valid = isAddress(to.trim(), { strict: false }) && /^[1-9]\d{0,3}$/.test(quantity.trim());
  const left = info.maxSupply - info.totalMinted;

  return (
    <Card title="Team mint" hint={`Mint for free to any wallet, at any time. ${formatCount(left)} left.`}>
      <div className="flex flex-wrap items-end gap-2">
        <TextField label="Wallet" className="min-w-64 flex-1" placeholder="0x…" value={to} onChange={setTo} />
        <TextField label="Quantity" className="w-28" inputMode="numeric" value={quantity} onChange={setQuantity} />
        <ActionButton
          className="btn-ink h-12 px-5 text-[11px]"
          busy={flow.running}
          disabled={!canWrite || !valid || left === 0n}
          onClick={() => void flow.send("Team mint", "ownerMint", [to.trim(), BigInt(quantity.trim())], "Team mint confirmed.")}
        >
          Mint
        </ActionButton>
      </div>
      {flow.error && <div className="mt-3"><FormError message={flow.error} /></div>}
    </Card>
  );
}

/* ---- Platform fee ---- */

function PlatformFeeCard({ address, info }: { address: Address; info: LaunchInfo }) {
  const flow = useOwnerCall(address);
  const fee = usePlatformFee(address);
  const [edited, setEdited] = useState<FeeValue | null>(null);

  if (!fee) return <Skeleton className="h-40 rounded-[26px]" />;
  if (!fee.supported) {
    return <Card title="Platform fee" hint="This contract was deployed before platform fees existed, so it cannot charge one.">{null}</Card>;
  }

  const canWrite = sameAddress(flow.account, fee.receiver);
  const value = edited ?? feeOf(fee.bps);
  const bps = feeBps(value);
  return (
    <Card title="Platform fee" hint="Taken from each paid mint from now on. Fees already collected do not change.">
      <FeeField value={value} onChange={setEdited} disabled={!canWrite} />
      <div className="mt-4 space-y-3">
        {bps === null && value.percent.trim() !== "" && <p className="text-[11.5px] text-danger-ink">{FEE_ERROR}</p>}
        {!canWrite && (
          <p className="text-[11.5px] text-warning-ink">Only the platform wallet ({shortAddress(fee.receiver!)}) can change or collect the fee.</p>
        )}
        <ActionButton
          busy={flow.running}
          disabled={!canWrite || bps === null || bps === fee.bps}
          onClick={async () => {
            if (await flow.send("Update platform fee", "setPlatformFee", [bps], "Platform fee updated.")) setEdited(null);
          }}
        >
          Save fee
        </ActionButton>
      </div>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-ink/[0.08] pt-5">
        <p className="text-[12.5px] text-ink-soft">
          Fees to collect: <span className="font-semibold text-ink">{amountLabel(fee.owed, info.paymentToken)}</span>
        </p>
        <ActionButton
          className="btn-soft h-11 px-5 text-[11px]"
          busy={flow.running}
          disabled={!canWrite || fee.owed === 0n}
          onClick={() => void flow.send("Collect fees", "withdrawFees", [flow.account], "Platform fees sent to your wallet.")}
        >
          Collect fees
        </ActionButton>
      </div>
      {flow.error && <div className="mt-3"><FormError message={flow.error} /></div>}
    </Card>
  );
}

/* ---- Earnings ---- */

function EarningsSection({ address, info, proceeds, canWrite }: { address: Address; info: LaunchInfo; proceeds?: bigint; canWrite: boolean }) {
  const flow = useOwnerCall(address);
  const [to, setTo] = useState("");
  const fee = usePlatformFee(address);
  const receiver = to.trim() || flow.account;
  const valid = Boolean(receiver) && isAddress(receiver!, { strict: false });

  const withdraw = () =>
    info.paymentToken === zeroAddress
      ? flow.send("Withdraw", "withdraw", [receiver], "Mint earnings sent.")
      : flow.send("Withdraw", "withdrawToken", [info.paymentToken, receiver], "Mint earnings sent.");

  return (
    <Card title="Mint earnings" hint={`Mint payments stay in the contract until you withdraw them.${fee?.bps ? ` The platform fee is ${fee.bps / 100}% of each paid mint, already taken off here.` : ""}`}>
      <p className="font-header text-[30px] font-extrabold tracking-[-0.04em] text-ink">
        {proceeds === undefined ? "—" : amountLabel(proceeds, info.paymentToken)}
      </p>
      <div className="mt-4 flex flex-wrap items-end gap-2">
        <TextField label="Send to" hint="Leave empty for your wallet" className="min-w-64 flex-1" placeholder={flow.account} value={to} onChange={setTo} />
        <ActionButton
          className="btn-ink h-12 px-5 text-[11px]"
          busy={flow.running}
          disabled={!canWrite || !valid || !proceeds}
          onClick={() => void withdraw()}
        >
          Withdraw all
        </ActionButton>
      </div>
      {flow.error && <div className="mt-3"><FormError message={flow.error} /></div>}
      <p className="mt-4 text-[11px] text-ink-mute">Creator earnings on resales are set per collection on the marketplace.</p>
    </Card>
  );
}

/* ---- Settings ---- */

function VisibilityCard({ drop }: { drop: LaunchpadDrop }) {
  const { update } = useAdminDrops();
  const [saving, setSaving] = useState(false);

  async function toggle() {
    setSaving(true);
    try {
      await update(drop.id, { published: !drop.published });
      toast.success(drop.published ? "Hidden from the launchpad." : "Shown on the launchpad.");
    } catch (toggleError) {
      toast.error((toggleError as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card
      title="Visibility"
      hint={drop.published ? "Everyone can see this collection on the launchpad." : "Only admins can see this collection. Its contract keeps working."}
    >
      <ActionButton className="btn-soft h-11 px-5 text-[11px]" busy={saving} onClick={() => void toggle()}>
        {drop.published ? "Hide from launchpad" : "Show on launchpad"}
      </ActionButton>
    </Card>
  );
}

function ContractCard({ address, info, canWrite }: { address: Address; info: LaunchInfo; canWrite: boolean }) {
  const flow = useOwnerCall(address);
  const [owner, setOwner] = useState("");
  const [confirming, setConfirming] = useState(false);
  const next = owner.trim();
  const valid = isAddress(next, { strict: false }) && next !== zeroAddress && !sameAddress(next, info.owner);

  return (
    <>
      <Card title="Contract" hint="These are fixed, except for the owner.">
        <dl className="divide-y divide-ink/[0.08] text-[12px]">
          <Fact label="Address">
            <a href={`${EXPLORER_URL}/token/${address}`} target="_blank" rel="noopener noreferrer" className="font-semibold text-iris-deep hover:underline">{shortAddress(address)}</a>
            <CopyButton value={address} label="Copy contract address" />
          </Fact>
          <Fact label="Name and symbol">{info.name} ({info.symbol})</Fact>
          <Fact label="Paid in">{paymentSymbol(info.paymentToken)}</Fact>
          <Fact label="Owner">
            {shortAddress(info.owner)}
            <CopyButton value={info.owner} label="Copy owner address" />
          </Fact>
        </dl>
      </Card>

      <Card title="Transfer ownership" hint="The new owner controls the schedule, supply, art and earnings.">
        <div className="flex flex-wrap items-end gap-2">
          <TextField label="New owner" className="min-w-64 flex-1" placeholder="0x…" value={owner} onChange={setOwner} />
          <ActionButton className="btn-soft h-12 px-5 text-[11px]" disabled={!canWrite || !valid} onClick={() => setConfirming(true)}>
            Transfer
          </ActionButton>
        </div>
      </Card>

      <Modal
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Transfer this contract?"
        size="sm"
        busy={flow.running}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" disabled={flow.running} onClick={() => setConfirming(false)} className="btn-soft h-11 px-5 text-[11px]">Cancel</button>
            <ActionButton
              busy={flow.running}
              onClick={async () => {
                if (!(await flow.send("Transfer ownership", "transferOwnership", [next], "Ownership transferred."))) return;
                setConfirming(false);
                setOwner("");
              }}
            >
              Transfer ownership
            </ActionButton>
          </div>
        }
      >
        <p className="break-all font-mono text-[12px] text-ink">{next}</p>
        <p className="mt-3 text-[12.5px] leading-6 text-ink-soft">
          Your wallet loses control of this collection right away, including any earnings still in the contract. Only the new owner can give it back.
        </p>
        {flow.error && <div className="mt-3"><FormError message={flow.error} /></div>}
      </Modal>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4">
      <dt className="text-ink-mute">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1 truncate font-semibold text-ink">{children}</dd>
    </div>
  );
}
