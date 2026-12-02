import type { Metadata } from "next";
import { CollectionsView } from "@/components/marketplace/CollectionsView";

export const metadata: Metadata = {
  title: "Collections · Marketplace",
  description:
    "GIWA NFT collections on the ARIWA marketplace, ranked by volume, sales and floor price.",
  openGraph: {
    title: "Collections · ARIWA Marketplace",
    description: "Top and trending GIWA NFT collections, ranked by volume, sales and floor price.",
    type: "website",
  },
};

// Static shell like the marketplace home: rankings are read from GIWA in the
// browser, so the page is prerendered once and served from the OpenNext cache.
// This static segment wins over /marketplace/[collection], which is why
// "collections" is a reserved slug.
export default function CollectionsPage() {
  return <CollectionsView />;
}
