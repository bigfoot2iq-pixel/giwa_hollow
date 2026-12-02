import type { Metadata } from "next";
import { MarketplaceHome } from "@/components/marketplace/MarketplaceHome";

export const metadata: Metadata = {
  title: "Marketplace",
  description:
    "Buy, sell and make offers on GIWA NFT collections. Pay in ETH or ARIWA and settle every trade on-chain.",
  openGraph: {
    title: "ARIWA Marketplace",
    description: "Buy, sell and make offers on GIWA NFT collections, in ETH or ARIWA.",
    type: "website",
  },
};

// Static shell: all marketplace data is read from GIWA in the browser, so the
// page is prerendered once and served from the OpenNext cache.
export default function MarketplacePage() {
  return <MarketplaceHome />;
}
