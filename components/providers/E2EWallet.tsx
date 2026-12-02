"use client";

import { useEffect } from "react";
import { useAccount, useConnect } from "wagmi";
import { E2E_ACCOUNTS, E2E_ACCOUNT_KEY } from "@/lib/wagmi-config";

const LABELS = ["admin", "seller", "buyer", "bidder"];

/**
 * Local end-to-end helper (NEXT_PUBLIC_E2E_WALLET=1 only): connects the mock
 * wallet on load and offers a small account switcher.
 */
export function E2EWallet() {
  const { isConnected, address } = useAccount();
  const { connect, connectors } = useConnect();

  useEffect(() => {
    if (!isConnected && connectors[0]) connect({ connector: connectors[0] });
  }, [isConnected, connectors, connect]);

  return (
    <div
      data-e2e-wallet
      className="fixed bottom-5 left-16 z-[95] flex items-center gap-1 rounded-full border border-ink/15 bg-paper/95 p-1 font-mono text-[10px] shadow-lg"
    >
      {E2E_ACCOUNTS.map((account, index) => (
        <button
          key={account}
          type="button"
          data-e2e-account={LABELS[index] ?? index}
          onClick={() => {
            window.localStorage.setItem(E2E_ACCOUNT_KEY, String(index));
            window.location.reload();
          }}
          className={
            address?.toLowerCase() === account.toLowerCase()
              ? "rounded-full bg-ink px-2.5 py-1 text-cream"
              : "rounded-full px-2.5 py-1 text-ink-mute hover:text-ink"
          }
        >
          {LABELS[index] ?? index}
        </button>
      ))}
    </div>
  );
}
