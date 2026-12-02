"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getAbiItem } from "viem";
import {
  usePublicClient,
  useReadContract,
  useWaitForTransactionReceipt,
  useWriteContract,
} from "wagmi";
import {
  AriwaSwapPoolABI,
  giwaSepolia,
  IS_SWAP_POOL_CONFIGURED,
  SWAP_POOL_ADDRESS,
} from "@/lib/contracts";
import { usePolling } from "./usePolling";

// Runtime-guarded by IS_SWAP_POOL_CONFIGURED, but the hooks need a non-null
// address for the type checker.
const POOL_ADDRESS = SWAP_POOL_ADDRESS as `0x${string}`;

const ONE_ETHER = 10n ** 18n;

/** How often the live reserves and chart refresh while the page is open. */
const LIVE_REFRESH_MS = 1_000;

/** Chart samples move only on trades, so a slower poll is enough. */
const HISTORY_REFRESH_MS = 2_000;

/** The pause flag changes rarely; a slower poll keeps RPC traffic down. */
const PAUSED_REFRESH_MS = 15_000;

/**
 * Live AMM state: both reserves, the current mid price, and the swap fee.
 * Everything is derived on-chain from x * y = k, so the price moves with every
 * buy and sell.
 */
export function useSwapPoolState() {
  const query = useReadContract({
    address: POOL_ADDRESS,
    abi: AriwaSwapPoolABI,
    functionName: "getPoolState",
    query: {
      enabled: IS_SWAP_POOL_CONFIGURED,
      refetchInterval: LIVE_REFRESH_MS,
    },
  });

  const state = query.data as
    | readonly [bigint, bigint, bigint, bigint]
    | undefined;

  const ethReserve = state?.[0];
  const tokenReserve = state?.[1];

  return {
    ethBalance: ethReserve,
    tokenBalance: tokenReserve,
    /** ARIWA per 1 ETH, 18 decimals. */
    tokensPerEth: state?.[2],
    /** ETH per 1 ARIWA, 18 decimals — the price a token chart plots. */
    ethPerToken:
      ethReserve !== undefined && tokenReserve !== undefined && tokenReserve > 0n
        ? (ethReserve * ONE_ETHER) / tokenReserve
        : undefined,
    feeBps: state?.[3],
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

/** Current mid rate as ARIWA per 1 ETH. */
export function useSwapRate() {
  return useReadContract({
    address: POOL_ADDRESS,
    abi: AriwaSwapPoolABI,
    functionName: "tokensPerEth",
    query: {
      enabled: IS_SWAP_POOL_CONFIGURED,
      refetchInterval: LIVE_REFRESH_MS,
    },
  });
}

/**
 * On-chain price samples used by the trade chart. The contract records a point
 * whenever a trade or liquidity move changes the price.
 */
export function usePriceHistory() {
  return useReadContract({
    address: POOL_ADDRESS,
    abi: AriwaSwapPoolABI,
    functionName: "getPriceHistory",
    query: {
      enabled: IS_SWAP_POOL_CONFIGURED,
      refetchInterval: HISTORY_REFRESH_MS,
    },
  });
}

/** GIWA Sepolia is an OP Stack chain with one block per second. */
const BLOCK_TIME_SECONDS = 1;

/** Trade events load this far back, enough to cover the chart's 1H view and more. */
const ACTIVITY_LOOKBACK_SECONDS = 3 * 3_600;

/** Both GIWA RPC endpoints reject eth_getLogs ranges over 10k blocks. */
const LOG_CHUNK_BLOCKS = 5_000n;

/** New swaps only need to reach the volume bars about as fast as the price samples. */
const ACTIVITY_REFRESH_MS = 3_000;

const ACTIVITY_EVENTS = [
  getAbiItem({ abi: AriwaSwapPoolABI, name: "TokensPurchased" }),
  getAbiItem({ abi: AriwaSwapPoolABI, name: "TokensSold" }),
  getAbiItem({ abi: AriwaSwapPoolABI, name: "LiquidityAdded" }),
  getAbiItem({ abi: AriwaSwapPoolABI, name: "LiquidityRemoved" }),
] as const;

export type PoolTrade = {
  id: string;
  /** Unix seconds. */
  t: number;
  side: "buy" | "sell";
  /** ETH paid in (buy) or received (sell). */
  eth: number;
};

export type PoolLiquidityMove = {
  id: string;
  /** Unix seconds. */
  t: number;
  side: "add" | "remove";
  eth: number;
  tokens: number;
};

export type PoolActivity = {
  trades: PoolTrade[];
  liquidity: PoolLiquidityMove[];
  /** Unix seconds from which the event lists are complete. */
  from: number;
};

const WEI = 1e18;

function byTime<T extends { t: number }>(a: T, b: T) {
  return a.t - b.t;
}

/** Merge new events into a list without duplicates, dropping ones before `cutoff`. */
function mergeEvents<T extends { id: string; t: number }>(
  previous: readonly T[],
  incoming: readonly T[],
  cutoff: number,
): T[] {
  const seen = new Set<string>();
  const merged: T[] = [];
  for (const event of [...previous, ...incoming]) {
    if (event.t < cutoff || seen.has(event.id)) continue;
    seen.add(event.id);
    merged.push(event);
  }
  return merged.sort(byTime);
}

/**
 * Every swap and liquidity move from the last few hours, for the chart's volume
 * bars. A small trade barely moves the price of a deep pool, so the candles
 * alone can look idle; the swap events show that trading is happening.
 *
 * The first load backfills the lookback in RPC-sized chunks, then each poll
 * only asks for blocks after the last one read.
 */
export function usePoolActivity(): PoolActivity | undefined {
  const client = usePublicClient({ chainId: giwaSepolia.id });
  const [activity, setActivity] = useState<PoolActivity>();
  const cursorRef = useRef<bigint | undefined>(undefined);
  const busyRef = useRef(false);

  const sync = useCallback(async () => {
    if (!client || !IS_SWAP_POOL_CONFIGURED || busyRef.current) return;
    busyRef.current = true;

    try {
      const head = await client.getBlock();
      const headNumber = head.number;
      const headTime = Number(head.timestamp);

      const lookbackBlocks = BigInt(
        Math.ceil(ACTIVITY_LOOKBACK_SECONDS / BLOCK_TIME_SECONDS),
      );
      const earliest = headNumber > lookbackBlocks ? headNumber - lookbackBlocks : 0n;
      const cursor = cursorRef.current;
      // A tab left hidden for hours resumes with a fresh backfill instead of
      // asking for one huge range the RPC would reject.
      const reset = cursor === undefined || cursor < earliest;
      const fromBlock = reset ? earliest : cursor + 1n;
      if (fromBlock > headNumber) return;

      const trades: PoolTrade[] = [];
      const liquidity: PoolLiquidityMove[] = [];

      for (let start = fromBlock; start <= headNumber; start += LOG_CHUNK_BLOCKS) {
        const end =
          start + LOG_CHUNK_BLOCKS - 1n < headNumber
            ? start + LOG_CHUNK_BLOCKS - 1n
            : headNumber;
        const logs = await client.getLogs({
          address: POOL_ADDRESS,
          events: ACTIVITY_EVENTS,
          fromBlock: start,
          toBlock: end,
        });

        for (const log of logs) {
          const id = `${log.transactionHash}:${log.logIndex}`;
          const stamp =
            log.blockTimestamp !== undefined && log.blockTimestamp !== null
              ? Number(log.blockTimestamp)
              : Number.NaN;
          const t =
            Number.isFinite(stamp) && stamp > 0
              ? stamp
              : headTime - Number(headNumber - log.blockNumber) * BLOCK_TIME_SECONDS;

          switch (log.eventName) {
            case "TokensPurchased":
              trades.push({ id, t, side: "buy", eth: Number(log.args.ethIn ?? 0n) / WEI });
              break;
            case "TokensSold":
              trades.push({ id, t, side: "sell", eth: Number(log.args.ethOut ?? 0n) / WEI });
              break;
            case "LiquidityAdded":
            case "LiquidityRemoved":
              liquidity.push({
                id,
                t,
                side: log.eventName === "LiquidityAdded" ? "add" : "remove",
                eth: Number(log.args.ethAmount ?? 0n) / WEI,
                tokens: Number(log.args.tokenAmount ?? 0n) / WEI,
              });
              break;
          }
        }
      }

      cursorRef.current = headNumber;
      if (!reset && trades.length === 0 && liquidity.length === 0) return;

      const cutoff = headTime - ACTIVITY_LOOKBACK_SECONDS;
      setActivity((previous) => {
        const base = reset || !previous ? undefined : previous;
        return {
          trades: mergeEvents(base?.trades ?? [], trades, cutoff),
          liquidity: mergeEvents(base?.liquidity ?? [], liquidity, cutoff),
          from: cutoff,
        };
      });
    } catch {
      // Keep what is on screen; the next poll retries from the same cursor.
    } finally {
      busyRef.current = false;
    }
  }, [client]);

  useEffect(() => {
    void sync();
  }, [sync]);

  usePolling(() => void sync(), ACTIVITY_REFRESH_MS, IS_SWAP_POOL_CONFIGURED && Boolean(client));

  return activity;
}

export function useSwapPoolPaused() {
  return useReadContract({
    address: POOL_ADDRESS,
    abi: AriwaSwapPoolABI,
    functionName: "paused",
    query: {
      enabled: IS_SWAP_POOL_CONFIGURED,
      refetchInterval: PAUSED_REFRESH_MS,
    },
  });
}

/** Live pool reserves, kept as a thin alias for older call sites. */
export function usePoolReserves() {
  const state = useSwapPoolState();
  return {
    ethBalance: state.ethBalance,
    tokenBalance: state.tokenBalance,
    tokensPerEth: state.tokensPerEth,
    isLoading: state.isLoading,
  };
}

/**
 * Writes name the account and chain explicitly. Without them, wagmi falls back
 * to whatever account the connector cached; that stale value is what produces
 * EIP-1193 4100 after a wallet switch or an expired WalletConnect session.
 */
export function useBuyAriwa() {
  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash });

  const buy = (
    ethAmount: bigint,
    minTokensOut: bigint,
    account?: `0x${string}`,
  ) => {
    writeContract({
      account,
      chainId: giwaSepolia.id,
      address: POOL_ADDRESS,
      abi: AriwaSwapPoolABI,
      functionName: "buyTokens",
      args: [minTokensOut],
      value: ethAmount,
    });
  };

  return { buy, hash, isPending, isConfirming, isSuccess, error, reset };
}

export function useSellAriwa() {
  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash });

  const sell = (
    tokenAmount: bigint,
    minEthOut: bigint,
    account?: `0x${string}`,
  ) => {
    writeContract({
      account,
      chainId: giwaSepolia.id,
      address: POOL_ADDRESS,
      abi: AriwaSwapPoolABI,
      functionName: "sellTokens",
      args: [tokenAmount, minEthOut],
    });
  };

  return { sell, hash, isPending, isConfirming, isSuccess, error, reset };
}
