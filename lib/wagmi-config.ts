import { getDefaultConfig } from '@rainbow-me/rainbowkit';
import { giwaSepolia } from '@/lib/contracts/config';
import { fallback, http, cookieStorage, createStorage } from 'wagmi';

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

export const wagmiConfig = getDefaultConfig({
  appName: 'ARIWA',
  appDescription: 'Trade ARIWA on GIWA Sepolia',
  // No `appUrl`: RainbowKit then uses window.location.origin. The app is served
  // from more than one domain (custom domain + workers.dev), and a hard-coded
  // URL that differs from the page's origin fails WalletConnect's domain
  // verification and shows the wrong site in MetaMask Mobile.
  projectId: walletConnectProjectId,
  chains: [giwaSepolia],
  transports: {
    [giwaSepolia.id]: fallback([
      http(primaryRpc),
      ...(fallbackRpc !== primaryRpc ? [http(fallbackRpc)] : []),
    ]),
  },
  ssr: true,
  storage: createStorage({
    storage: cookieStorage,
  }),
});
