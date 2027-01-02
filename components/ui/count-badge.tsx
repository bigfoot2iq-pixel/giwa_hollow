import { cn } from "@/lib/utils/cn";

/** Red count of things the visitor has not seen. Renders nothing at zero. */
export function CountBadge({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span
      className={cn(
        "inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger-strong px-1 text-[9px] font-bold leading-none text-white",
        className,
      )}
    >
      {count}
      <span className="sr-only"> new</span>
    </span>
  );
}
