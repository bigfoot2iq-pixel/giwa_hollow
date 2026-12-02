import type { Metadata } from "next";
import { ItemView } from "@/components/marketplace/ItemView";

// Item pages render on their first visit and are then served from the
// OpenNext cache (no data is fetched on the server; the item loads in the
// browser), so thousands of tokens never cost a build or a per-view render.
export function generateStaticParams() {
  return [];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ collection: string; tokenId: string }>;
}): Promise<Metadata> {
  const { collection, tokenId } = await params;
  const decoded = decodeURIComponent(collection);
  const name = /^0x[0-9a-f]{40}$/i.test(decoded) ? "Item" : decoded.toUpperCase();
  return {
    title: `${name} #${tokenId} · Marketplace`,
    description: `${name} #${tokenId} on the ARIWA marketplace.`,
  };
}

export default async function ItemPage({
  params,
}: {
  params: Promise<{ collection: string; tokenId: string }>;
}) {
  const { collection, tokenId } = await params;
  return <ItemView param={collection} tokenParam={tokenId} />;
}
