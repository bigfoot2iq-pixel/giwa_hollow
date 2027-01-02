"use client";

import { usePathname } from "next/navigation";
import { CountBadge } from "@/components/ui/count-badge";
import Link from "@/components/ui/link";
import { useCreatorUpdates } from "@/lib/launchpad/creator-updates";
import { cn } from "@/lib/utils/cn";

const TABS = [
  { href: "/create", label: "Request a launch" },
  { href: "/create/collection", label: "Your collections" },
];

/** Switches between the public request form and the creator's own collections. */
export function CreateTabs() {
  const pathname = usePathname();
  const updates = useCreatorUpdates();
  return (
    <nav aria-label="Create" className="mb-8 inline-flex max-w-full gap-0.5 rounded-full border border-ink/10 bg-paper/60 p-1">
      {TABS.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          aria-current={pathname === href ? "page" : undefined}
          className={cn(
            "inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-semibold transition",
            pathname === href ? "bg-ink text-cream" : "text-ink-mute hover:text-ink",
          )}
        >
          {label}
          {href === "/create/collection" && <CountBadge count={updates.length} />}
        </Link>
      ))}
    </nav>
  );
}
