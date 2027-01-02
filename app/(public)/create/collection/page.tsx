import type { Metadata } from "next";
import { CreatorCollections } from "@/components/launchpad/CreatorCollections";

export const metadata: Metadata = {
  title: "Your collections",
  description: "Sign in with your creator wallet to submit your collection to the ARIWA launchpad.",
};

export default function CreatorCollectionPage() {
  return <CreatorCollections />;
}
