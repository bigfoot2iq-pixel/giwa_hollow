"use client";

import { useEffect, useState } from "react";
import { MessageSquareWarning } from "lucide-react";
import { FeedbackDialog } from "./lazy";

/** Floating "Report an issue" button + dialog, shown across the marketplace. */
export function FeedbackLauncher() {
  const [open, setOpen] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  if (!hydrated) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Report an issue"
        className="fixed bottom-5 left-5 z-40 inline-flex h-11 items-center gap-2 rounded-full border border-ink/10 bg-cream/95 px-4 text-[12px] font-semibold text-ink shadow-[0_14px_36px_-18px_rgba(29,24,38,0.7)] backdrop-blur transition hover:-translate-y-0.5"
      >
        <MessageSquareWarning className="size-4 text-iris-deep" />
        <span className="hidden sm:inline">Report an issue</span>
      </button>
      {open && <FeedbackDialog onClose={() => setOpen(false)} />}
    </>
  );
}
