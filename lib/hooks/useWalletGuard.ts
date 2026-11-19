"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAccount, useDisconnect, useSwitchChain } from "wagmi";
import { useChainModal, useConnectModal } from "@rainbow-me/rainbowkit";
import { toast } from "sonner";
import {
  classifyLiveAccounts,
  describeTradeError,
  getContractRevertMessage,
  isChainMismatchError,
  isDisconnectedWalletError,
  isUnauthorizedWalletError,
  isUserRejection,
  parseChainIdResponse,
} from "@/lib/utils/wallet-errors";

type WalletGuardOptions = {
  /** Chain the write must run on. */
  chainId: number;
  /** Human-readable chain name used in recovery copy. */
  chainName: string;
};

type Eip1193ProviderLike = {
  request: (args: {
    method: string;
    params?: unknown[] | Record<string, unknown>;
  }) => Promise<unknown>;
};

/** Silent reads must never leave the button stuck on "Checking wallet…". */
const PREFLIGHT_TIMEOUT_MS = 4_000;

/**
 * A second authorization failure this soon after a reconnect means the
 * reconnect did not help. Stop bouncing the wallet and explain instead.
 */
const REPEAT_FAILURE_WINDOW_MS = 3 * 60_000;

const TIMED_OUT = Symbol("timed-out");

function withTimeout<T>(
  promise: Promise<T>,
  ms = PREFLIGHT_TIMEOUT_MS,
): Promise<T | typeof TIMED_OUT> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => resolve(TIMED_OUT), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function shortAddress(value: string): string {
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

/**
 * Guard the wallet immediately before a write, and recover from the failures
 * a write can still hit.
 *
 * Wagmi caches the connected account, so a wallet can look connected while
 * the page is about to send from an account the wallet no longer authorizes —
 * the EIP-1193 4100 users were seeing. Before each write this hook asks the
 * provider for its live account and chain, re-syncs a silently switched
 * account, switches networks, and turns a stale session into a reconnect.
 */
export function useWalletGuard({ chainId, chainName }: WalletGuardOptions) {
  const { address, connector } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { disconnectAsync } = useDisconnect();
  const { openConnectModal } = useConnectModal();
  const { openChainModal } = useChainModal();

  const [isChecking, setIsChecking] = useState(false);
  const checkingRef = useRef(false);
  const recoveringRef = useRef(false);
  const lastReconnectAtRef = useRef(0);

  // RainbowKit only hands out `openConnectModal` while the wallet is
  // disconnected, so a callback captured before the disconnect is always
  // undefined. Read it through a ref and open the modal once it exists.
  const openConnectModalRef = useRef(openConnectModal);
  const connectAfterDisconnectRef = useRef(false);
  useEffect(() => {
    openConnectModalRef.current = openConnectModal;
    if (connectAfterDisconnectRef.current && openConnectModal) {
      connectAfterDisconnectRef.current = false;
      openConnectModal();
    }
  }, [openConnectModal]);

  const openConnect = useCallback(() => {
    if (openConnectModalRef.current) {
      openConnectModalRef.current();
    } else {
      // Still connected (or mid-disconnect): open as soon as RainbowKit can.
      connectAfterDisconnectRef.current = true;
    }
  }, []);

  /** Drop the stale session, then reopen RainbowKit's connect modal. */
  const reconnect = useCallback(async () => {
    if (recoveringRef.current) return false;
    recoveringRef.current = true;

    const now = Date.now();
    const repeated = now - lastReconnectAtRef.current < REPEAT_FAILURE_WINDOW_MS;
    lastReconnectAtRef.current = now;

    try {
      try {
        await disconnectAsync();
      } catch {
        // Already disconnected, or the provider vanished with the session.
      }

      if (repeated) {
        // Reconnecting already failed once. Don't loop; tell them what to do.
        toast.error("Your wallet is still blocking this site", {
          id: "wallet-unauthorized",
          description: `Open your wallet app, select ${chainName} and the account you want to trade with, and make sure this site is connected to it. Then reconnect. If it keeps happening, open the site in your wallet's built-in browser or use another wallet.`,
          duration: 20_000,
          action: { label: "Reconnect", onClick: openConnect },
        });
        return false;
      }

      toast.error("Reconnect your wallet", {
        id: "wallet-unauthorized",
        description:
          "Your wallet stopped authorizing this account for the site. Reconnect, then try the trade again.",
        duration: 10_000,
        action: { label: "Reconnect", onClick: openConnect },
      });
      openConnect();
    } finally {
      recoveringRef.current = false;
    }

    return false;
  }, [chainName, disconnectAsync, openConnect]);

  /** Ask the wallet to switch to the trade network. */
  const switchNetwork = useCallback(async () => {
    try {
      await switchChainAsync({ chainId });
      return true;
    } catch (error) {
      if (isUserRejection(error)) return false;

      toast.error(`Switch to ${chainName}`, {
        id: "wallet-network",
        description:
          "Your wallet is on a different network. Switch networks, then try the trade again.",
        duration: 10_000,
        action: {
          label: "Switch network",
          onClick: () => openChainModal?.(),
        },
      });
      return false;
    }
  }, [chainId, chainName, openChainModal, switchChainAsync]);

  /**
   * Resolve true when the wallet still exposes the active account on the
   * expected chain. `eth_accounts` and `eth_chainId` are silent reads; the
   * only prompt this can raise is a network switch.
   */
  const ensureWalletReady = useCallback(async () => {
    if (!address || !connector) {
      openConnect();
      return false;
    }

    if (checkingRef.current) return false;
    checkingRef.current = true;
    setIsChecking(true);

    try {
      let liveAccounts: readonly unknown[] | undefined;
      let liveChainId: number | undefined;

      const provider = await withTimeout(
        connector.getProvider().catch(() => undefined) as Promise<
          Eip1193ProviderLike | undefined
        >,
      );

      if (provider !== TIMED_OUT && typeof provider?.request === "function") {
        try {
          const raw = await withTimeout(provider.request({ method: "eth_accounts" }));
          if (Array.isArray(raw)) liveAccounts = raw;
        } catch (error) {
          if (isUnauthorizedWalletError(error) || isDisconnectedWalletError(error)) {
            return await reconnect();
          }
          // Any other read failure: don't block the trade on it.
        }

        try {
          const raw = await withTimeout(provider.request({ method: "eth_chainId" }));
          if (raw !== TIMED_OUT) liveChainId = parseChainIdResponse(raw);
        } catch (error) {
          if (isUnauthorizedWalletError(error) || isDisconnectedWalletError(error)) {
            return await reconnect();
          }
        }
      }

      const accountState = classifyLiveAccounts(liveAccounts, address);

      if (accountState.status === "locked") return await reconnect();

      if (accountState.status === "switched") {
        // The wallet changed accounts without telling the page (mobile in-app
        // browsers do this). Sync wagmi so balances and allowances follow the
        // real account, and let the trader re-check before sending.
        connector.onAccountsChanged(accountState.accounts);
        toast.info(`Wallet switched to ${shortAddress(accountState.accounts[0])}`, {
          id: "wallet-switched",
          description:
            "Balances now show that account. Check the amount, then tap the button again.",
          duration: 8_000,
        });
        return false;
      }

      if (liveChainId !== undefined && liveChainId !== chainId) {
        const switched = await switchNetwork();
        if (!switched) return false;

        // Some connectors resolve the switch before their state catches up.
        const confirmed = await withTimeout(connector.getChainId()).catch(
          () => undefined,
        );
        if (typeof confirmed === "number" && confirmed !== chainId) {
          toast.message(`Finish switching to ${chainName} in your wallet`, {
            id: "wallet-network",
            description: "Then tap the button again.",
          });
          return false;
        }
      }

      return true;
    } finally {
      checkingRef.current = false;
      setIsChecking(false);
    }
  }, [
    address,
    chainId,
    chainName,
    connector,
    openConnect,
    reconnect,
    switchNetwork,
  ]);

  /** Route a failed write to the right recovery flow. */
  const handleWalletError = useCallback(
    (error: unknown) => {
      if (isUserRejection(error)) return;

      // A revert reason wins over wallet heuristics: the wallet is fine.
      const revert = getContractRevertMessage(error);
      if (revert) {
        toast.error(revert);
        return;
      }

      if (isUnauthorizedWalletError(error) || isDisconnectedWalletError(error)) {
        void reconnect();
        return;
      }
      if (isChainMismatchError(error)) {
        void switchNetwork();
        return;
      }
      toast.error(describeTradeError(error));
    },
    [reconnect, switchNetwork],
  );

  return { ensureWalletReady, handleWalletError, isChecking };
}
