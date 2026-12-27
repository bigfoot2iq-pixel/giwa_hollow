import type { Metadata } from "next";
import { DropView } from "@/components/launchpad/DropView";

type Props = { params: Promise<{ slug: string }> };

// Collections are added at runtime: each page is rendered on its first visit
// and then served from the OpenNext cache. It is a static shell either way.
export function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const name = slug
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
  return { title: `${name} · Launchpad`, description: `Mint ${name} on GIWA Sepolia.` };
}

export default async function LaunchPage({ params }: Props) {
  const { slug } = await params;
  return <DropView slug={slug.toLowerCase()} />;
}
