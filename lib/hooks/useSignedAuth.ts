"use client";

import { useCallback } from "react";
import { useAccount, useSignMessage } from "wagmi";

export interface SignedAuth {
  wallet: string;
  signature: string;
  timestamp: string;
}

export interface SignedAuthKind {
  /** Keeps one kind of signature from being used as another. */
  scope: string;
  ttlMs: number;
  /** Must match what the server verifies. */
  message: (wallet: string, timestamp: string) => string;
}

/**
 * Module-level so every component shares one signature prompt instead of asking
 * the wallet to sign again on each tab.
 */
const authCache = new Map<string, SignedAuth>();
const pendingAuth = new Map<string, Promise<SignedAuth>>();

/**
 * A signed, timestamped message that proves the connected wallet to an API.
 * Reuses a signature until it expires, and coalesces concurrent requests so a
 * page load only prompts the wallet once. Pass a module-level constant.
 */
export function useSignedAuth(kind: SignedAuthKind) {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const wallet = address?.toLowerCase();

  const getAuth = useCallback(async (): Promise<SignedAuth> => {
    if (!wallet) throw new Error("Wallet not connected");

    const key = `${kind.scope}:${wallet}`;
    const now = Date.now();
    const cached = authCache.get(key);
    if (cached && now - Number(cached.timestamp) < kind.ttlMs) return cached;
    const pending = pendingAuth.get(key);
    if (pending) return pending;

    const timestamp = now.toString();
    const promise = signMessageAsync({ message: kind.message(wallet, timestamp) })
      .then((signature) => {
        const auth = { wallet, signature, timestamp };
        authCache.set(key, auth);
        return auth;
      })
      .finally(() => pendingAuth.delete(key));
    pendingAuth.set(key, promise);
    return promise;
  }, [kind, wallet, signMessageAsync]);

  return { address, wallet, getAuth };
}
