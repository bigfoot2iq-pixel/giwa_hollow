import type { Metadata } from "next";
import { ActivityView } from "@/components/marketplace/ActivityView";

export const metadata: Metadata = {
  title: "Activity · Marketplace",
  description: "Live sales, listings and offers across every collection on the ARIWA marketplace.",
};

// Static shell; the events load in the browser. This segment wins over
// /marketplace/[collection], which is why "activity" is a reserved slug.
export default function ActivityPage() {
  return <ActivityView />;
}
