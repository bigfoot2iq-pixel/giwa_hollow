import ReactDOM from "react-dom";
import { giwaSepolia } from "@/lib/contracts/config";
import { EXPLORER_URL, IPFS_GATEWAY, MEDIA_URL } from "@/lib/marketplace/config";

function origin(url: string | undefined): string | undefined {
  try {
    return url ? new URL(url).origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Opens connections to the hosts a marketplace page reads from while the HTML
 * is still parsing, so the first RPC call, explorer scan and artwork request
 * skip DNS + TLS setup (they otherwise run back to back after hydration).
 *
 * Keep this a server component: everything under Web3Provider renders only in
 * the browser, so hints from a client component never reach the HTML.
 */
export function ConnectionHints() {
  const rpc = origin(giwaSepolia.rpcUrls.default.http[0]);
  const explorer = origin(EXPLORER_URL);
  // `fetch` (RPC, explorer, metadata JSON) uses anonymous CORS connections;
  // `<img>` uses credentialed ones, so the media host gets both.
  if (rpc) ReactDOM.preconnect(rpc, { crossOrigin: "anonymous" });
  if (explorer) ReactDOM.preconnect(explorer, { crossOrigin: "anonymous" });
  const media = origin(MEDIA_URL) ?? origin(IPFS_GATEWAY);
  if (media) {
    ReactDOM.preconnect(media);
    ReactDOM.preconnect(media, { crossOrigin: "anonymous" });
  }
  return null;
}
