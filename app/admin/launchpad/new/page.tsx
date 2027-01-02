import type { Metadata } from "next";
import { NewCollection } from "@/components/admin/LaunchpadCollectionPage";

export const metadata: Metadata = { title: "New collection · Admin" };

export default function NewCollectionPage() {
  return <NewCollection />;
}
