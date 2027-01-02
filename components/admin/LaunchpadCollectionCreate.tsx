"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useAccount, useDeployContract, usePublicClient, useSwitchChain } from "wagmi";
import { isAddress, zeroAddress, type Address } from "viem";
import { toast } from "sonner";
import { FormError } from "@/components/marketplace/ui";
import { giwaSepolia } from "@/lib/contracts/config";
import { AriwaMarketplaceABI } from "@/lib/contracts/AriwaMarketplaceABI";
import { LaunchpadCollectionABI } from "@/lib/contracts/LaunchpadCollectionABI";
import { metadataBaseUri, type LaunchpadDrop } from "@/lib/launchpad/drops";
import { DEFAULT_FEE, FEE_ERROR, feeBps } from "@/lib/launchpad/fee";
import { PAYMENT_DECIMALS, paymentSymbol } from "@/lib/launchpad/hooks";
import { buildSchedule } from "@/lib/launchpad/schedule";
import { openSchedule, type Submission } from "@/lib/launchpad/submissions";
import { MARKETPLACE_ADDRESS } from "@/lib/marketplace/config";
import { marketErrorMessage } from "@/lib/marketplace/errors";
import { shortAddress } from "@/lib/marketplace/format";
import { slugify } from "@/lib/marketplace/metadata";
import {
  ArtField, DetailsFields, FeeField, Heading, PaymentSelect, ScheduleFields, TextField,
  detailsOf, emptySchedule, nowSeconds, uploadAllowlists, type ArtValue, type Details,
} from "./LaunchpadCollectionFields";
import { useAdminDrops } from "./useLaunchpadAdmin";

/**
 * Details, supply and art, then an optional schedule: everything a new contract
 * needs. A creator's submission fills all of it in, ready to check and deploy.
 */
export function CreateCollection({
  drop: initial, submission, onDeployed,
}: {
  drop?: LaunchpadDrop;
  submission?: Submission;
  onDeployed?: (drop: LaunchpadDrop) => void;
}) {
  const router = useRouter();
  const drops = useAdminDrops();
  const { address: wallet, chainId } = useAccount();
  const client = usePublicClient({ chainId: giwaSepolia.id });
  const { deployContractAsync } = useDeployContract();
  const { switchChainAsync } = useSwitchChain();

  // A new collection becomes a saved draft on the way to being deployed.
  const [created, setCreated] = useState<LaunchpadDrop>();
  const draft = initial ?? created;
  const filled = submission?.form;
  const [details, setDetails] = useState<Details>(() => detailsOf(initial ?? filled?.details));
  const [slugEdited, setSlugEdited] = useState(Boolean(initial ?? filled));
  const [supply, setSupply] = useState(filled?.supply ?? "");
  const [payment, setPayment] = useState<Address>(filled?.payment ?? zeroAddress);
  const [art, setArt] = useState<ArtValue>(filled?.art ?? { folder: "", suffix: ".json" });
  const [schedule, setSchedule] = useState(() => (filled ? openSchedule(filled.schedule, emptySchedule()) : emptySchedule()));
  const [fee, setFee] = useState(DEFAULT_FEE);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState("");

  async function saveDraft() {
    if (draft) return drops.update(draft.id, details);
    const drop = await drops.create({ ...details, submission_id: submission?.id });
    setCreated(drop);
    return drop;
  }

  async function run(label: string, action: () => Promise<void>) {
    setError(null);
    setProgress(label);
    try {
      await action();
    } catch (actionError) {
      setError((actionError as Error).message);
    } finally {
      setProgress(null);
    }
  }

  async function deploy() {
    setError(null);
    if (!/^[1-9]\d{0,8}$/.test(supply.trim())) return setError("Enter how many NFTs the collection has.");
    const baseUri = art.folder.trim() ? metadataBaseUri(art.folder) : "";
    if (baseUri === null) return setError("Enter a valid IPFS folder, or leave it empty to add the art later.");
    const built = buildSchedule(schedule, PAYMENT_DECIMALS, nowSeconds());
    if ("error" in built) return setError(built.error);
    const platformFee = feeBps(fee);
    if (platformFee === null) return setError(FEE_ERROR);
    if (!wallet || !client) return setError("Connect the admin wallet first.");

    let deployed: Address | null | undefined;
    try {
      setProgress("Finding the platform wallet…");
      // The marketplace's owner runs the launchpad too, whichever admin deploys.
      const platform = MARKETPLACE_ADDRESS
        ? await client.readContract({ address: MARKETPLACE_ADDRESS, abi: AriwaMarketplaceABI, functionName: "owner" })
        : wallet;
      setProgress("Saving details…");
      const saved = await saveDraft();
      await uploadAllowlists(drops.request, built.allowlists, setProgress);
      if (chainId !== giwaSepolia.id) await switchChainAsync({ chainId: giwaSepolia.id });

      setProgress("Confirm the deployment in your wallet…");
      const { LaunchpadCollectionBytecode } = await import("@/lib/contracts/LaunchpadCollectionBytecode");
      const hash = await deployContractAsync({
        chainId: giwaSepolia.id,
        abi: LaunchpadCollectionABI,
        bytecode: LaunchpadCollectionBytecode,
        // A creator owns their collection: its schedule and earnings are theirs.
        args: [submission?.wallet ?? platform, saved.name, saved.symbol, BigInt(supply.trim()), payment, baseUri, art.suffix, built.startTime, built.phases, platform, platformFee],
      });
      setProgress("Waiting for GIWA to confirm…");
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (receipt.status !== "success") throw new Error("The deployment reverted on-chain.");
      deployed = receipt.contractAddress;
      if (!deployed) throw new Error("GIWA did not return the contract address.");

      setProgress("Publishing the page…");
      const live = await drops.update(saved.id, { contract_address: deployed });
      toast.success(
        built.phases.length
          ? saved.auto_open
            ? `${saved.name} is on the launchpad. It opens by itself when its schedule starts.`
            : `${saved.name} is on the launchpad as Upcoming. Set it to Open when minting should start.`
          : `${saved.name} is on the launchpad as Upcoming. ${submission ? "The creator can add a mint schedule when they are ready." : "Add a mint schedule when you are ready."}`,
      );
      onDeployed?.(live);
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
    if (!isAddress(existing.trim(), { strict: false })) throw new Error("That is not a contract address.");
    const address = existing.trim() as Address;
    await client.readContract({ address, abi: LaunchpadCollectionABI, functionName: "launchInfo" }).catch(() => {
      throw new Error("That address is not a launchpad collection contract.");
    });
    const live = await drops.update(draft.id, { contract_address: address });
    toast.success("Contract linked.");
    onDeployed?.(live);
  }

  const busy = Boolean(progress);
  return (
    <div className="space-y-6">
      <h1 className="font-header text-[28px] font-extrabold tracking-[-0.04em] text-ink">{draft?.name ?? submission?.name ?? "New collection"}</h1>

      <section className="ui-container rounded-[26px] p-6">
        <Heading>Details</Heading>
        <DetailsFields
          gallery={{
            upload: async (picture) => (await drops.request<{ url: string }>("artwork", { method: "POST", body: picture })).url,
            findFolder: async () => metadataBaseUri(art.folder),
          }}
          value={details}
          onChange={(change) => {
            if (change.slug !== undefined) setSlugEdited(true);
            setDetails((current) => ({
              ...current,
              ...change,
              ...(change.name !== undefined && !slugEdited ? { slug: slugify(change.name) } : {}),
            }));
          }}
        />
      </section>

      <section className="ui-container rounded-[26px] p-6">
        <Heading>Supply and art</Heading>
        <div className="grid gap-4 md:grid-cols-2">
          <TextField label="Supply" inputMode="numeric" value={supply} onChange={setSupply} />
          <PaymentSelect value={payment} onChange={setPayment} />
        </div>
        <p className="mt-2 text-[11px] text-ink-mute">The symbol and payment currency cannot change after you deploy.</p>
        <div className="mt-4"><ArtField optional value={art} onChange={setArt} /></div>
      </section>

      <section className="ui-container rounded-[26px] p-6">
        <Heading hint={submission ? "Check this before you deploy: afterwards only the creator can change it." : "Optional. You can add or change phases after you deploy."}>Mint schedule</Heading>
        <ScheduleFields form={schedule} onChange={setSchedule} symbol={paymentSymbol(payment)} />
      </section>

      <section className="ui-container rounded-[26px] p-6">
        <Heading hint="Taken from each paid mint, never from trades. Goes to the wallet that owns the marketplace. You can change it or turn it off at any time after launch.">Platform fee</Heading>
        <FeeField value={fee} onChange={setFee} />
      </section>

      <div className="space-y-3">
        <FormError message={error} />
        <div className="flex flex-wrap items-center gap-2">
          {/* Once a contract is waiting to be linked, a second deployment would only orphan it. */}
          <button type="button" disabled={busy || Boolean(existing) || !details.name} onClick={() => void deploy()} className="btn-iris px-6 text-[12px]">
            {busy && <Loader2 className="size-4 animate-spin" />}
            {progress ?? "Deploy and publish"}
          </button>
          {!submission && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run("Saving details…", async () => {
                await saveDraft();
                toast.success("Draft saved.");
              })}
              className="btn-soft h-12 px-5 text-[11px]"
            >
              Save as draft
            </button>
          )}
          {draft && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run("Deleting…", async () => {
                await drops.remove(draft.id);
                toast.success("Draft deleted.");
                router.push("/admin");
              })}
              className="h-12 px-4 text-[11px] font-semibold text-danger-ink hover:underline"
            >
              Delete draft
            </button>
          )}
        </div>
        <p className="text-[11px] text-ink-mute">
          {submission
            ? `Your connected wallet pays the gas. The creator (${shortAddress(submission.wallet)}) becomes the contract owner, so only they can change its schedule, supply and art, or withdraw the mint earnings.`
            : "Your connected wallet pays the gas. The marketplace owner's wallet becomes the contract owner. A draft keeps the details only, not the supply, art, schedule or platform fee."}
        </p>
      </div>

      {draft && (
        <details open={Boolean(existing)}>
          <summary className="cursor-pointer text-[11.5px] font-semibold text-ink-soft">Already deployed this contract?</summary>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <TextField label="Contract address" className="min-w-64 flex-1" placeholder="0x…" value={existing} onChange={setExisting} />
            <button type="button" disabled={busy} onClick={() => void run("Checking the contract…", link)} className="btn-soft h-12 px-5 text-[11px]">Link contract</button>
          </div>
        </details>
      )}
    </div>
  );
}
