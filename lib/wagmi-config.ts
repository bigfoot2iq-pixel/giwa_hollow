import { getDefaultConfig } from '@rainbow-me/rainbowkit';
import { giwaSepolia } from '@/lib/contracts/config';
import { fallback, http, cookieStorage, createConfig, createStorage } from 'wagmi';
import { mock } from 'wagmi/connectors';
import type { Address } from 'viem';

// The official GIWA Sepolia endpoint is rate-limited. Use it first and fall
// back to Pocket Network's free public endpoint when a browser read is
// throttled, so the launchpad counters keep updating during traffic spikes.
const primaryRpc =
  process.env.NEXT_PUBLIC_RPC_URL || 'https://sepolia-rpc.giwa.io';
const fallbackRpc =
  process.env.NEXT_PUBLIC_FALLBACK_RPC_URL ||
  'https://giwa-sepolia-testnet.api.pocket.network';

// RainbowKit's public demo ID. It works for local experiments but is shared by
// every project that copied it, so sessions can be rate-limited or rejected in
// production. Always set NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID for a real deploy.
const PUBLIC_DEMO_WALLETCONNECT_PROJECT_ID = '2f05ae7f1116030fde2d36508f472bfb';

const walletConnectProjectId =
  process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim() ||
  PUBLIC_DEMO_WALLETCONNECT_PROJECT_ID;

if (
  process.env.NODE_ENV === 'production' &&
  walletConnectProjectId === PUBLIC_DEMO_WALLETCONNECT_PROJECT_ID
) {
  console.warn(
    '[wallet] Using the public WalletConnect demo project ID. Set NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID to your own Reown project ID before shipping.',
  );
}

const transports = {
  [giwaSepolia.id]: fallback([
    // Batch calls made in the same tick into one JSON-RPC request: a page
    // paints after one round trip for listings, offers, stats and balances
    // instead of a dozen. The fallback stays unbatched because Pocket answers
    // a single-call batch with an object instead of an array.
    http(primaryRpc, { batch: true }),
    ...(fallbackRpc !== primaryRpc ? [http(fallbackRpc)] : []),
  ]),
};

/**
 * Local end-to-end mode (scripts/e2e): a mock connector backed by the unlocked
 * accounts of a local `hardhat node`, so flows can be clicked through without
 * a wallet extension. Only active when NEXT_PUBLIC_E2E_WALLET=1 at build time,
 * which no deploy sets.
 */
export const E2E_WALLET = process.env.NEXT_PUBLIC_E2E_WALLET === '1';
export const E2E_ACCOUNTS = (process.env.NEXT_PUBLIC_E2E_ACCOUNTS || '')
  .split(',')
  .map((a) => a.trim())
  .filter(Boolean) as Address[];
export const E2E_ACCOUNT_KEY = 'ariwa-e2e-account';

function e2eAccounts(): Address[] {
  if (typeof window === 'undefined') return E2E_ACCOUNTS;
  const index = Number(window.localStorage.getItem(E2E_ACCOUNT_KEY) || '0');
  const i = Number.isInteger(index) && index >= 0 && index < E2E_ACCOUNTS.length ? index : 0;
  return [...E2E_ACCOUNTS.slice(i), ...E2E_ACCOUNTS.slice(0, i)];
}

const e2eConfig = () =>
  createConfig({
    chains: [giwaSepolia],
    connectors: [mock({ accounts: e2eAccounts() as [Address, ...Address[]], features: { reconnect: true } })],
    transports,
    ssr: true,
  });

export const wagmiConfig = E2E_WALLET && E2E_ACCOUNTS.length ? e2eConfig() : getDefaultConfig({
  appName: 'ARIWA',
  appDescription: 'Trade ARIWA on GIWA Sepolia',
  // No `appUrl`: RainbowKit then uses window.location.origin. The app is served
  // from more than one domain (custom domain + workers.dev), and a hard-coded
  // URL that differs from the page's origin fails WalletConnect's domain
  // verification and shows the wrong site in MetaMask Mobile.
  projectId: walletConnectProjectId,
  chains: [giwaSepolia],
  transports,
  ssr: true,
  storage: createStorage({
    storage: cookieStorage,
  }),
});
