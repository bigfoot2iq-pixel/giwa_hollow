"use client";

import { useState } from "react";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { Loader2, Minus, Plus } from "lucide-react";
import { useBalance, useReadContract } from "wagmi";
import { parseEventLogs, zeroAddress, type Abi, type Address, type Hash } from "viem";
import type { UseQueryResult } from "@tanstack/react-query";
import Link from "@/components/ui/link";
import { FormError } from "@/components/marketplace/ui";
import { giwaSepolia } from "@/lib/contracts/config";
import { LaunchpadCollectionABI } from "@/lib/contracts/LaunchpadCollectionABI";
import { ERC20_PAYMENT_ABI } from "@/lib/launchpad/currency";
import type { LaunchpadDrop } from "@/lib/launchpad/drops";
import { countdown, paymentSymbol, priceLabel, type AllowlistEntry } from "@/lib/launchpad/hooks";
import { PHASE_LABELS, PUBLIC_PHASE, type DropState, type LaunchInfo } from "@/lib/launchpad/schedule";
import { txUrl, useTxFlow, type RunnableStep } from "@/lib/marketplace/hooks/flow";
import { formatCount } from "./launchpad-format";

/** Enough for any real minter, and keeps the transaction's gas sensible. */
const MAX_PER_TRANSACTION = 20;

/** The mint button for whichever phase the clock says is open. */
export function DropMintPanel({
  drop, info, state, now, allowlist, onMinted,
}: {
  drop: LaunchpadDrop;
  info: LaunchInfo;
  state: DropState;
  now: number;
  allowlist?: UseQueryResult<AllowlistEntry>;
  onMinted: (mint: { wallet: Address; hash: Hash; tokenIds: bigint[] }) => void;
}) {
  const flow = useTxFlow();
  const { openConnectModal } = useConnectModal();
  const [wanted, setWanted] = useState(1);
  const [mintedHash, setMintedHash] = useState<string | null>(null);
  const contract = drop.contract_address!;
  const wallet = flow.account;
  const isNative = info.paymentToken === zeroAddress;

  const { data: mintedBy } = useReadContract({
    address: contract,
    chainId: giwaSepolia.id,
    abi: LaunchpadCollectionABI,
    functionName: "mintedBy",
    args: wallet ? [wallet] : undefined,
    query: { enabled: Boolean(wallet) },
  });
  const nativeBalance = useBalance({ address: wallet, chainId: giwaSepolia.id, query: { enabled: isNative && Boolean(wallet) } });
  const tokenBalance = useReadContract({
    address: info.paymentToken,
    chainId: giwaSepolia.id,
    abi: ERC20_PAYMENT_ABI,
    functionName: "balanceOf",
    args: wallet ? [wallet] : undefined,
    query: { enabled: !isNative && Boolean(wallet) },
  });
  const balance = isNative ? nativeBalance.data?.value : tokenBalance.data;

  if (drop.status === "upcoming" && state.status !== "soldout") {
    return (
      <Panel>
        <p className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">Upcoming</p>
        <p className="mt-1.5 text-[12px] leading-5 text-ink-soft">
          {state.status === "upcoming"
            ? `Minting is not open yet. The ${PHASE_LABELS[state.phase.kind]} phase is planned to start in ${countdown(state.phase.startsAt - now)}.`
            : "Minting is not open yet. Check back soon."}
        </p>
      </Panel>
    );
  }

  if (state.status === "soldout" || state.status === "ended") {
    return (
      <Panel>
        <p className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">
          {state.status === "soldout" ? "Sold out" : "This mint has ended"}
        </p>
        <p className="mt-1.5 text-[12px] leading-5 text-ink-soft">
          {state.status === "soldout"
            ? `All ${formatCount(info.maxSupply)} NFTs are minted.`
            : `${formatCount(info.totalMinted)} of ${formatCount(info.maxSupply)} NFTs were minted.`}
        </p>
        <MintedNote hash={mintedHash} />
      </Panel>
    );
  }

  const { phase } = state;
  const label = PHASE_LABELS[phase.kind];
  if (state.status === "upcoming") {
    return (
      <Panel>
        <p className="font-mono text-[9.5px] text-ink-mute">{label} phase starts in</p>
        <p className="tabular mt-1.5 font-header text-[30px] font-extrabold tracking-[-0.04em] text-ink">
          {countdown(phase.startsAt - now)}
        </p>
      </Panel>
    );
  }

  const gated = phase.kind !== PUBLIC_PHASE;
  const used = Number(mintedBy?.[phase.kind] ?? 0n);
  const left = Math.min(
    MAX_PER_TRANSACTION,
    Number(info.maxSupply - info.totalMinted),
    phase.maxPerWallet ? Math.max(0, phase.maxPerWallet - used) : Infinity,
  );
  const quantity = Math.max(1, Math.min(wanted, left));
  const cost = phase.price * BigInt(quantity);
  const symbol = paymentSymbol(info.paymentToken);

  async function mint() {
    if (!wallet || !flow.client) return;
    const client = flow.client;
    const steps: RunnableStep[] = [
      {
        id: "approve",
        label: `Approve ${symbol}`,
        prepare: async () => {
          if (isNative || cost === 0n) return null;
          const allowance = await client.readContract({
            address: info.paymentToken,
            abi: ERC20_PAYMENT_ABI,
            functionName: "allowance",
            args: [wallet, contract],
          });
          return allowance >= cost
            ? null
            : { address: info.paymentToken, abi: ERC20_PAYMENT_ABI as Abi, functionName: "approve", args: [contract, cost] };
        },
      },
      {
        id: "mint",
        label: `Mint ${quantity} ${drop.name}`,
        prepare: async () => {
          // The page opens the phase by the clock; the chain does with its next
          // block. Someone who clicks in that very second waits instead of failing.
          for (let i = 0; i < 20 && (await client.getBlock()).timestamp < BigInt(phase.startsAt); i++) {
            await new Promise((resolve) => setTimeout(resolve, 500));
          }
          return {
            address: contract,
            abi: LaunchpadCollectionABI as Abi,
            functionName: "mint",
            args: [phase.kind, BigInt(quantity), allowlist?.data?.proof ?? []],
            value: isNative ? cost : undefined,
          };
        },
      },
    ];
    setMintedHash(null);
    if (await flow.run(steps, { success: `Minted ${quantity} ${drop.name}.` })) {
      const hash = flow.getLastHash();
      setMintedHash(hash);
      setWanted(1);
      if (!hash) return;
      try {
        const { logs } = await client.waitForTransactionReceipt({ hash });
        const tokenIds = parseEventLogs({ abi: LaunchpadCollectionABI, eventName: "Transfer", args: { to: wallet }, logs })
          .filter((log) => log.address.toLowerCase() === contract.toLowerCase())
          .map((log) => log.args.tokenId);
        if (tokenIds.length) onMinted({ wallet, hash, tokenIds });
      } catch {
        // The mint itself is confirmed; the note under the button still says so.
      }
    }
  }

  let action: { label: string; onClick?: () => void; busy?: boolean };
  if (!wallet) action = { label: "Connect wallet", onClick: () => openConnectModal?.() };
  else if (flow.running) {
    const confirming = Object.values(flow.statuses).includes("confirming");
    action = { label: confirming ? "Waiting for GIWA…" : "Confirm in your wallet…", busy: true };
  } else if (gated && allowlist?.isError) action = { label: "Check the list again", onClick: () => void allowlist.refetch() };
  else if (gated && !allowlist?.data) action = { label: `Checking the ${label} list…`, busy: true };
  else if (gated && !allowlist?.data?.listed) action = { label: `Not on the ${label} list` };
  else if (left === 0) action = { label: `You minted your ${phase.maxPerWallet} for this phase` };
  else if (balance !== undefined && balance < cost) action = { label: `Not enough ${symbol}` };
  else action = { label: `Mint ${quantity} · ${priceLabel(cost, info.paymentToken)}`, onClick: () => void mint() };

  const canChoose = left > 1 && !flow.running && (!gated || allowlist?.data?.listed !== false);
  const showBuy = Boolean(wallet) && !isNative && balance !== undefined && balance < cost;

  return (
    <Panel>
      <div className="flex items-center justify-between gap-3 border-b border-ink/[0.08] pb-4">
        <p className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">{label}</p>
        <p className="tabular text-[12px] text-ink-soft">
          Ends in <span className="font-semibold text-ink">{countdown(phase.endsAt - now)}</span>
        </p>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="font-header text-[24px] font-extrabold leading-none tracking-[-0.04em] text-ink">
            {priceLabel(phase.price, info.paymentToken)}
          </p>
          <p className="mt-2 text-[11.5px] text-ink-mute">
            {phase.maxPerWallet
              ? wallet
                ? `You minted ${used} of ${phase.maxPerWallet}`
                : `Limit ${formatCount(phase.maxPerWallet)} per wallet`
              : "No wallet limit"}
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-full border border-ink/10 bg-paper/60 p-1">
          <QuantityButton label="Mint one fewer" disabled={!canChoose || quantity <= 1} onClick={() => setWanted(quantity - 1)}>
            <Minus className="size-3.5" />
          </QuantityButton>
          <span className="tabular w-8 text-center text-[13px] font-semibold text-ink" aria-live="polite">{quantity}</span>
          <QuantityButton label="Mint one more" disabled={!canChoose || quantity >= left} onClick={() => setWanted(quantity + 1)}>
            <Plus className="size-3.5" />
          </QuantityButton>
        </div>
      </div>

      <button type="button" disabled={!action.onClick} onClick={action.onClick} className="btn-iris mt-4 w-full text-[12px]">
        {action.busy && <Loader2 className="size-4 animate-spin" />}
        {action.label}
      </button>

      {showBuy && (
        <Link href="/trade" className="mt-3 block text-center text-[11.5px] font-semibold text-iris-deep hover:underline">
          Get {symbol} in the swap pool
        </Link>
      )}
      {flow.error && <div className="mt-3"><FormError message={flow.error} /></div>}
      <MintedNote hash={mintedHash} />
    </Panel>
  );
}

function Panel({ children }: { children: React.ReactNode }) {
  return <div className="ui-container rounded-[30px] p-5">{children}</div>;
}

function QuantityButton({ label, ...props }: { label: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      className="inline-flex size-8 items-center justify-center rounded-full text-ink transition hover:bg-ink/[0.06] disabled:opacity-30"
      {...props}
    />
  );
}

function MintedNote({ hash }: { hash: string | null }) {
  if (!hash) return null;
  return (
    <p role="status" className="mt-3 text-center text-[11.5px] text-success-ink">
      Your mint is confirmed.{" "}
      <a href={txUrl(hash)} target="_blank" rel="noreferrer" className="font-semibold underline">View transaction</a>
    </p>
  );
}
