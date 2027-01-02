import type { Metadata } from "next";
import { SubmissionPage } from "@/components/admin/LaunchpadCollectionPage";

export const metadata: Metadata = { title: "Review collection · Admin" };

export default async function ReviewSubmissionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SubmissionPage id={id} />;
}
