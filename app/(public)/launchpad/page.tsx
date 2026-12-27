import type { Metadata } from "next";
import { LaunchpadIndex } from "@/components/launchpad/LaunchpadIndex";

export const metadata: Metadata = {
  title: "Launchpad",
  description: "Discover and mint new NFT collections on GIWA Sepolia.",
};

// A static shell, like the marketplace: collections load in the browser, so an
// admin can add one without a rebuild and a page view costs no render.
export default function LaunchpadPage() {
  return <LaunchpadIndex />;
}
