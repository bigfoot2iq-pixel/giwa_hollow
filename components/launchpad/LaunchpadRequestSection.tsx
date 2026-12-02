"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { LaunchpadRequestForm } from "./LaunchpadRequestForm";
import { LaunchpadRequestStatus } from "./LaunchpadRequestStatus";

/**
 * Ties the public request form to the status tracker: once a submission
 * succeeds, the returned reference ID is pushed straight into the tracker and
 * scrolled into view, so the user immediately sees the request's status.
 */
export function LaunchpadRequestSection({
  initialId = "",
}: {
  initialId?: string;
}) {
  const [trackedId, setTrackedId] = useState(initialId.trim());

  const handleSubmitted = (id: string) => {
    setTrackedId(id);
    window.setTimeout(() => {
      document
        .getElementById("request-status")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  };

  return (
    <div className="space-y-6">
      <section id="request-status" className="scroll-mt-24">
        <LaunchpadRequestStatus
          key={trackedId || "empty"}
          initialId={trackedId}
        />
      </section>
      <LaunchpadRequestForm onSubmitted={handleSubmitted} />
    </div>
  );
}

/**
 * Reads the optional `?id=` reference (from a shared status link) in the
 * browser so /create can stay a static page. Render it inside a `<Suspense>`
 * boundary: during prerendering the fallback is used instead.
 */
export function LaunchpadRequestSectionFromUrl() {
  const searchParams = useSearchParams();
  const initialId = searchParams.get("id")?.trim() ?? "";

  return <LaunchpadRequestSection key={initialId} initialId={initialId} />;
}
