import type { Metadata } from "next";
import { Suspense } from "react";
import {
  LaunchpadRequestSection,
  LaunchpadRequestSectionFromUrl,
} from "@/components/launchpad/LaunchpadRequestSection";

export const metadata: Metadata = {
  title: "Create",
  description:
    "Request a collection launch on ARIWA. We build the contract, mint page, and launch schedule for approved projects on GIWA.",
  openGraph: {
    title: "Create a collection · ARIWA",
    description:
      "Request a collection launch on ARIWA. We build the contract, mint page, and launch schedule for approved projects on GIWA.",
    type: "website",
  },
};

// Static: the page is prerendered and served from the OpenNext cache. The
// optional `?id=` request reference is read in the browser (see
// LaunchpadRequestSectionFromUrl), so the URL no longer forces a per-request
// render.
export default function CreatePage() {
  return (
    <div className="page-shell">
      <Suspense fallback={<LaunchpadRequestSection />}>
        <LaunchpadRequestSectionFromUrl />
      </Suspense>
    </div>
  );
}
