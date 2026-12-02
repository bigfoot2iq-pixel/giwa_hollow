import type { Metadata } from "next";
import { RequestCollection } from "@/components/marketplace/RequestCollection";

export const metadata: Metadata = {
  title: "List your collection · Marketplace",
  description:
    "Request a listing for your GIWA ERC-721 collection on the ARIWA marketplace. We verify it, then launch trading in ETH and ARIWA.",
};

export default function RequestPage() {
  return <RequestCollection />;
}
