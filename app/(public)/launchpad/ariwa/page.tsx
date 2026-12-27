import type { Metadata } from "next";
import { LaunchpadMint } from "@/components/launchpad/LaunchpadMint";
import { launchpadMetadata } from "@/lib/launchpad/metadata";

export const metadata: Metadata = launchpadMetadata;

// Static, like "/": the page is prerendered and served from the OpenNext
// cache. The one-mint-per-network status depends on the visitor's IP, so the
// mint panel asks /api/launchpad/mint-permit for it once a wallet connects
// instead of rendering this page per request (which cost ~80 ms of Worker CPU
// per view, far over the free plan's 10 ms).
export default function AriwaLaunchPage() {
  return <LaunchpadMint />;
}
