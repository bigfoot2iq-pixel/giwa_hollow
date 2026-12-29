"use client";

import { Loader2 } from "lucide-react";
import { useBalance, useReadContract, useReadContracts } from "wagmi";
import { zeroAddress, type Abi } from "viem";
import Link from "@/components/ui/link";
import { DropStatusPill } from "@/components/launchpad/DropStatusPill";
import type { DropStatus } from "@/components/launchpad/launchpad-format";
import { CollectionAvatar, FormError } from "@/components/marketplace/ui";
import { AriwaNFTABI, LAUNCHPAD_NFT_ADDRESS, giwaSepolia } from "@/lib/contracts";
import { ERC20_PAYMENT_ABI } from "@/lib/launchpad/currency";
import { priceLabel } from "@/lib/launchpad/hooks";
import { useTxFlow } from "@/lib/marketplace/hooks/flow";

/**
 * ARIWA's own drop in the collections list. It runs on the earlier AriwaNFT
 * contract, so it has no editor here: only its state and its mint proceeds.
 */
export function AriwaCollectionRow() {
  const flow = useTxFlow();
  const contract = LAUNCHPAD_NFT_ADDRESS;
  const read = <T extends "totalMinted" | "maxSupply" | "publicMintOpen" | "paymentToken" | "owner">(functionName: T) =>
    ({ address: contract, chainId: giwaSepolia.id, abi: AriwaNFTABI, functionName }) as const;
  const { data, isLoading } = useReadContracts({
    contracts: [read("totalMinted"), read("maxSupply"), read("publicMintOpen"), read("paymentToken"), read("owner")],
    query: { enabled: Boolean(contract) },
  });
  const [minted, supply, open, token, owner] = [
    data?.[0].result, data?.[1].result, data?.[2].result, data?.[3].result, data?.[4].result,
  ];

  const isNative = token === zeroAddress;
  const native = useBalance({ address: contract, chainId: giwaSepolia.id, query: { enabled: Boolean(contract) && isNative } });
  const erc20 = useReadContract({
    address: token,
    chainId: giwaSepolia.id,
    abi: ERC20_PAYMENT_ABI,
    functionName: "balanceOf",
    args: contract ? [contract] : undefined,
    query: { enabled: Boolean(contract && token) && !isNative },
  });
  const proceeds = isNative ? native.data?.value : erc20.data;
  const isOwner = Boolean(owner && flow.account?.toLowerCase() === owner.toLowerCase());

  if (!contract) return null;

  let status: DropStatus = { label: isLoading ? "Syncing" : "Unavailable", tone: isLoading ? "loading" : "error", detail: "" };
  if (minted !== undefined && supply !== undefined) {
    if (minted >= supply) status = { label: "Sold out", tone: "soldout", detail: "" };
    else status = open ? { label: "Live", tone: "live", detail: "" } : { label: "Closed", tone: "closed", detail: "" };
  }

  const withdraw = () =>
    flow.run(
      [
        {
          id: "withdraw",
          label: "Withdraw",
          prepare: async () => ({
            address: contract,
            abi: AriwaNFTABI as Abi,
            functionName: isNative ? "withdraw" : "withdrawToken",
            args: isNative ? [flow.account] : [token, flow.account, proceeds],
          }),
        },
      ],
      { success: "Proceeds sent to your wallet." },
    );

  return (
    <div className="px-6 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <CollectionAvatar src="/art/nft/1.png" name="ARIWA" className="size-11" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold text-ink">ARIWA</p>
          <p className="truncate font-mono text-[10.5px] text-ink-mute">
            /launchpad/ariwa
            {minted !== undefined && supply !== undefined && ` · ${minted} / ${supply} minted`}
          </p>
          {token && Boolean(proceeds) && (
            <p className="mt-1 text-[11px] text-ink-soft">Proceeds in the contract: {priceLabel(proceeds!, token)}</p>
          )}
        </div>
        <DropStatusPill status={status} />
        <Link href="/launchpad/ariwa" target="_blank" className="btn-soft h-9 px-3.5 text-[11px]">View</Link>
        {token && Boolean(proceeds) && (
          <button
            type="button"
            disabled={!isOwner || flow.running}
            title={isOwner ? undefined : "Only the contract owner can withdraw"}
            onClick={() => void withdraw()}
            className="btn-soft h-9 px-3.5 text-[11px]"
          >
            {flow.running && <Loader2 className="size-3.5 animate-spin" />}
            Withdraw to my wallet
          </button>
        )}
      </div>
      {flow.error && <div className="mt-3"><FormError message={flow.error} /></div>}
    </div>
  );
}
