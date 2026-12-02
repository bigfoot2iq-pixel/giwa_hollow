import type { Metadata } from "next";
import { CollectionView } from "@/components/marketplace/CollectionView";

// The flagship collection is prerendered at build time; any other slug is
// rendered on its first visit and then served from the OpenNext cache. The
// page is a static shell either way: collection data loads in the browser.
export function generateStaticParams() {
  return [{ collection: "ariwa" }];
}

function label(slug: string) {
  const decoded = decodeURIComponent(slug);
  return /^0x[0-9a-f]{40}$/i.test(decoded) ? "Collection" : decoded.toUpperCase();
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ collection: string }>;
}): Promise<Metadata> {
  const { collection } = await params;
  const name = label(collection);
  return {
    title: `${name} · Marketplace`,
    description: `Browse, buy and make offers on ${name} on the ARIWA marketplace.`,
  };
}

export default async function CollectionPage({
  params,
}: {
  params: Promise<{ collection: string }>;
}) {
  const { collection } = await params;
  return <CollectionView param={collection} />;
}
