import { cn } from "@/lib/utils/cn";

/** Small gradient pill that marks a freshly launched feature. */
export function NewTag({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full bg-[linear-gradient(115deg,#8b77f2_0%,#6c55e0_52%,#c46ac0_100%)] px-2 py-0.5 font-mono text-[8.5px] font-semibold uppercase leading-none tracking-[0.14em] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_6px_14px_-8px_rgba(108,85,224,0.9)]",
        className,
      )}
    >
      New
    </span>
  );
}
