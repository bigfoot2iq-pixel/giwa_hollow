"use client";

import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccount, usePublicClient, useSwitchChain, useWriteContract } from "wagmi";
import type { Abi, Address, Hash } from "viem";
import { toast } from "sonner";
import { giwaSepolia } from "@/lib/contracts/config";
import { AriwaMarketplaceABI } from "@/lib/contracts/AriwaMarketplaceABI";
import { ERC20_ABI, ERC721_ABI } from "../abis";
import { EXPLORER_URL, MARKETPLACE_ADDRESS, NATIVE_CURRENCY } from "../config";
import { marketErrorMessage } from "../errors";
import { SNAPSHOTS_ENABLED, pins, receiptScope } from "../snapshot-client";

const MARKET = MARKETPLACE_ADDRESS as Address;

// ---- Global "data is catching up" signal ----------------------------------
// After a transaction confirms, lists/balances re-read in the background.
// Action buttons anywhere on the marketplace/profile pages read this to show
// an "Updating…" state instead of a stale label (e.g. "List for sale").

let syncCount = 0;
const syncListeners = new Set<() => void>();
function bumpSync(delta: number) {
  syncCount = Math.max(0, syncCount + delta);
  syncListeners.forEach((listener) => listener());
}
const subscribeSync = (listener: () => void) => {
  syncListeners.add(listener);
  return () => void syncListeners.delete(listener);
};

/** True while data is re-reading after a confirmed marketplace transaction. */
export function useMarketSyncing() {
  return useSyncExternalStore(subscribeSync, () => syncCount > 0, () => false);
}

/** Tries, one second apart, for a step that depends on the one just mined. */
const SIMULATION_ATTEMPTS = 8;

/** By then the indexer has seen the transaction and handed over its points. */
const POINTS_SETTLE_MS = 90_000;

export type StepStatus = "idle" | "wallet" | "confirming" | "done" | "skipped" | "error";

export interface FlowStep {
  id: string;
  label: string;
  /** Shown under the label while the step runs. */
  hint?: string;
}

/** A contract call, simulated first so reverts surface before the wallet opens. */
export interface ContractCall {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
  value?: bigint;
}

export interface RunnableStep extends FlowStep {
  /** Return null to skip (e.g. approval already granted). */
  prepare: () => Promise<ContractCall | null>;
}

/**
 * Runs a sequence of transactions (approve → list, approve → buy, …) with
 * per-step status for the dialogs, a wallet/network check up front, a
 * simulation before each wallet prompt, and a receipt wait after it. When the
 * flow finishes every marketplace and contract read is refreshed.
 */
export function useTxFlow() {
  const { address, chainId } = useAccount();
  const client = usePublicClient({ chainId: giwaSepolia.id });
  const { writeContractAsync } = useWriteContract();
  const { switchChainAsync } = useSwitchChain();
  const queryClient = useQueryClient();
  const [statuses, setStatuses] = useState<Record<string, StepStatus>>({});
  const [running, setRunning] = useState(false);
  // True while lists/balances re-read in the background after a finished flow.
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastHash, setLastHash] = useState<Hash | null>(null);
  const runningRef = useRef(false);
  // State updates land after `run` resolves; callers that need the hash right
  // away (e.g. to record a launch transaction) read it from here.
  const lastHashRef = useRef<Hash | null>(null);

  const reset = useCallback(() => {
    lastHashRef.current = null;
    setStatuses({});
    setError(null);
    setLastHash(null);
  }, []);

  const refresh = useCallback(async () => {
    await queryClient.invalidateQueries({
      predicate: (query) => {
        const [head, kind] = query.queryKey;
        // Points reach the ledger with the indexer, not with the transaction,
        // and each read is a Worker request: `settle` re-reads them once later.
        if (SNAPSHOTS_ENABLED && head === "market" && kind === "points") return false;
        return head === "market" || head === "readContract" || head === "readContracts" || head === "balance";
      },
    });
  }, [queryClient]);

  /**
   * Re-read everything after a confirmed transaction. Reads can be served by an
   * RPC node that is still behind the block that mined the transaction, so wait
   * for the node to reach it first, refetch, then sweep again a few seconds
   * later in case a lagging node answered.
   */
  const settle = useCallback(
    async (blockNumber: bigint | undefined) => {
      if (blockNumber !== undefined && client) {
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          try {
            const head = await client.getBlockNumber({ cacheTime: 0 });
            if (head >= blockNumber) break;
          } catch {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
      await Promise.race([refresh(), new Promise((resolve) => setTimeout(resolve, 15_000))]);
      setTimeout(() => void refresh(), 4_000);
      setTimeout(() => void refresh(), 10_000);
      if (SNAPSHOTS_ENABLED) {
        setTimeout(() => void queryClient.invalidateQueries({ queryKey: ["market", "points", "wallet"] }), POINTS_SETTLE_MS);
      }
    },
    [client, queryClient, refresh],
  );

  const run = useCallback(
    async (steps: RunnableStep[], options: { success?: string } = {}): Promise<boolean> => {
      if (runningRef.current) return false;
      if (!address || !client) {
        setError("Connect your wallet first.");
        return false;
      }
      runningRef.current = true;
      setRunning(true);
      setError(null);
      setStatuses(Object.fromEntries(steps.map((step) => [step.id, "idle" as StepStatus])));

      let current: string | null = null;
      let lastBlock: bigint | undefined;
      // One toast follows the whole flow: "confirming" → success/failure.
      let toastId: string | number | undefined;
      const viewTx = (hash: Hash) => ({
        label: "View transaction",
        onClick: () => window.open(txUrl(hash), "_blank", "noopener,noreferrer"),
      });
      try {
        if (chainId !== giwaSepolia.id) {
          await switchChainAsync({ chainId: giwaSepolia.id });
        }

        for (const step of steps) {
          current = step.id;
          setStatuses((prev) => ({ ...prev, [step.id]: "wallet" }));
          const call = await step.prepare();
          if (!call) {
            setStatuses((prev) => ({ ...prev, [step.id]: "skipped" }));
            continue;
          }

          const simulate = () =>
            client.simulateContract({
              ...call,
              account: address,
              chain: giwaSepolia,
            } as Parameters<typeof client.simulateContract>[0]);
          // Right after an earlier step was mined (an approval, usually), the
          // node that answers may not have that block yet and report a revert.
          let attempts = lastBlock === undefined ? 1 : SIMULATION_ATTEMPTS;
          let simulation: Awaited<ReturnType<typeof simulate>> | undefined;
          while (!simulation) {
            try {
              simulation = await simulate();
            } catch (error) {
              if (--attempts <= 0) throw error;
              await new Promise((resolve) => setTimeout(resolve, 1_000));
            }
          }
          const { request } = simulation;

          const hash = await writeContractAsync(request as Parameters<typeof writeContractAsync>[0]);
          lastHashRef.current = hash;
          setLastHash(hash);
          setStatuses((prev) => ({ ...prev, [step.id]: "confirming" }));
          toastId = toast.loading(`${step.label}: transaction sent, confirming…`, {
            id: toastId,
            action: viewTx(hash),
          });

          const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000, pollingInterval: 1_000 });
          if (receipt.status !== "success") throw new Error("The transaction reverted on-chain.");
          lastBlock = receipt.blockNumber;
          // Until the shared snapshots include this block, read what it touched
          // from the chain.
          if (SNAPSHOTS_ENABLED) pins.add(Number(receipt.blockNumber), receiptScope(receipt.logs));
          setStatuses((prev) => ({ ...prev, [step.id]: "done" }));
        }

        // The transaction is final here: report success right away. Refreshing
        // every marketplace/contract read (log scans can take a while on a
        // slow RPC) happens in the background instead of holding the UI.
        if (toastId !== undefined) {
          toast.success(options.success ?? "Transaction confirmed.", {
            id: toastId,
            action: lastHashRef.current ? viewTx(lastHashRef.current) : undefined,
          });
        } else if (options.success) {
          toast.success(options.success);
        }
        setRefreshing(true);
        bumpSync(1);
        void settle(lastBlock).finally(() => {
          bumpSync(-1);
          setRefreshing(false);
        });
        return true;
      } catch (err) {
        const message = marketErrorMessage(err);
        setError(message);
        if (current) {
          const failed = current;
          setStatuses((prev) => ({ ...prev, [failed]: "error" }));
        }
        // A rejected prompt is the user's choice, not an error worth a toast.
        if (/rejected the request/.test(message)) {
          if (toastId !== undefined) toast.dismiss(toastId);
        } else {
          toast.error(message, { id: toastId });
        }
        // A partially completed flow (approval landed, listing failed) still
        // changed chain state.
        void refresh();
        return false;
      } finally {
        runningRef.current = false;
        setRunning(false);
      }
    },
    [address, chainId, client, refresh, settle, switchChainAsync, writeContractAsync],
  );

  const getLastHash = useCallback(() => lastHashRef.current, []);

  return { run, running, refreshing, statuses, error, reset, lastHash, getLastHash, account: address, client };
}

// ---- Step builders --------------------------------------------------------

type Client = NonNullable<ReturnType<typeof usePublicClient>>;

/** setApprovalForAll(marketplace) unless already granted. */
export function approveCollectionStep(client: Client, owner: Address, collection: Address, name: string): RunnableStep {
  return {
    id: `approve-nft-${collection}`,
    label: `Approve ${name}`,
    hint: "One-time approval so the marketplace can transfer items when they sell.",
    prepare: async () => {
      const approved = (await client.readContract({
        address: collection,
        abi: ERC721_ABI,
        functionName: "isApprovedForAll",
        args: [owner, MARKET],
      })) as boolean;
      return approved
        ? null
        : {
            address: collection,
            abi: ERC721_ABI as unknown as Abi,
            functionName: "setApprovalForAll",
            args: [MARKET, true],
          };
    },
  };
}

/** ERC-20 approve(marketplace, amount) unless the allowance already covers it. */
export function approveTokenStep(
  client: Client,
  owner: Address,
  token: Address,
  amount: bigint,
  symbol: string,
): RunnableStep {
  return {
    id: `approve-token-${token}`,
    label: `Approve ${symbol}`,
    hint: `Allow the marketplace to spend exactly this amount of ${symbol}.`,
    prepare: async () => {
      if (token.toLowerCase() === NATIVE_CURRENCY || amount === 0n) return null;
      const allowance = (await client.readContract({
        address: token,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [owner, MARKET],
      })) as bigint;
      return allowance >= amount
        ? null
        : {
            address: token,
            abi: ERC20_ABI as unknown as Abi,
            functionName: "approve",
            args: [MARKET, amount],
          };
    },
  };
}

/** A marketplace call as a step. */
export function marketStep(
  id: string,
  label: string,
  functionName: string,
  args: readonly unknown[],
  value?: bigint,
  hint?: string,
): RunnableStep {
  return {
    id,
    label,
    hint,
    prepare: async () => ({
      address: MARKET,
      abi: AriwaMarketplaceABI as unknown as Abi,
      functionName,
      args,
      value,
    }),
  };
}

export function txUrl(hash: string) {
  return `${EXPLORER_URL}/tx/${hash}`;
}
