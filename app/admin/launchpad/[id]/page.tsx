import type { Metadata } from "next";
import { CollectionPage } from "@/components/admin/LaunchpadCollectionPage";

export const metadata: Metadata = { title: "Manage collection · Admin" };

export default async function ManageCollectionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CollectionPage id={id} />;
}
