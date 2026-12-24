"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { useTheme, type Theme } from "@/components/providers/ThemeProvider";

const OPTIONS: { id: Theme; label: string; icon: typeof Sun }[] = [
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
  { id: "system", label: "System", icon: Monitor },
];

/**
 * Light / Dark / System picker. The button shows the theme on screen with
 * CSS-only `dark:` variants, so it is correct on the very first paint, before
 * React has read the stored preference.
 */
export function ThemeMenu({ className }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function choose(next: Theme) {
    setOpen(false);
    const rect = button.current?.getBoundingClientRect();
    button.current?.focus();
    // The page-wide reveal blooms out of the button.
    setTheme(next, rect && { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!open) return;
    if (event.key === "Escape") {
      setOpen(false);
      button.current?.focus();
      return;
    }
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    const items = [...(menu.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    items[(to + items.length) % items.length]?.focus();
  }

  return (
    <div ref={root} className={cn("relative", className)} onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Theme"
        title="Theme"
        className={cn(
          "group inline-flex size-10 items-center justify-center rounded-full border border-ink/10 bg-paper/60 text-ink-soft transition",
          "hover:border-iris/30 hover:bg-paper hover:text-iris",
          "dark:border-white/10 dark:bg-white/[0.04] dark:text-ink-mute dark:hover:border-iris/40 dark:hover:bg-white/[0.07] dark:hover:text-iris",
        )}
      >
        <Sun className="size-4.5 transition-transform duration-300 group-hover:rotate-45 dark:hidden" />
        <Moon className="hidden size-4.5 transition-transform duration-300 group-hover:-rotate-12 dark:block" />
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label="Theme"
          className="absolute right-0 top-full z-50 mt-2 w-40 rounded-2xl border border-ink/10 bg-paper p-1.5 shadow-[0_24px_48px_-24px_rgba(39,33,50,0.55)]"
        >
          {OPTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={theme === id}
              tabIndex={-1}
              onClick={() => choose(id)}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[12.5px] font-medium transition hover:bg-ink/[0.05] focus-visible:bg-ink/[0.05] focus-visible:outline-none",
                theme === id ? "text-ink" : "text-ink-soft",
              )}
            >
              <Icon className="size-4" />
              <span className="flex-1">{label}</span>
              {theme === id && <Check className="size-3.5 text-iris" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
