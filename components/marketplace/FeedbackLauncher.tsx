"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useAccount } from "wagmi";
import { Check, ImagePlus, Loader2, MessageSquareWarning, X } from "lucide-react";
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  MAX_MESSAGE,
  MAX_SHOT_BYTES,
  MAX_SHOTS,
  MIN_MESSAGE,
  type FeedbackCategory,
} from "@/lib/marketplace/feedback";
import { FieldLabel, FormError, Modal } from "@/components/marketplace/ui";

interface Shot {
  id: string;
  file: File;
  url: string;
}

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

function FeedbackDialog({ onClose }: { onClose: () => void }) {
  const pathname = usePathname();
  const { address } = useAccount();
  const [category, setCategory] = useState<FeedbackCategory>("bug");
  const [message, setMessage] = useState("");
  const [contact, setContact] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [shots, setShots] = useState<Shot[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const shotsRef = useRef<Shot[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    shotsRef.current = shots;
  }, [shots]);
  useEffect(() => () => shotsRef.current.forEach((s) => URL.revokeObjectURL(s.url)), []);

  const addFiles = (list: FileList | File[] | null) => {
    if (!list) return;
    const next: Shot[] = [];
    let problem: string | null = null;
    for (const file of Array.from(list)) {
      if (!/^image\/(png|jpe?g|webp|gif)$/.test(file.type)) {
        problem = `"${file.name || "File"}" is not a PNG, JPG, WebP or GIF image.`;
        continue;
      }
      if (file.size > MAX_SHOT_BYTES) {
        problem = `"${file.name || "Image"}" is over 4 MB.`;
        continue;
      }
      next.push({ id: crypto.randomUUID(), file, url: URL.createObjectURL(file) });
    }
    setShots((prev) => {
      const room = MAX_SHOTS - prev.length;
      if (next.length > room) {
        problem = `You can attach up to ${MAX_SHOTS} screenshots.`;
        next.slice(room).forEach((s) => URL.revokeObjectURL(s.url));
      }
      return [...prev, ...next.slice(0, room)];
    });
    setError(problem);
  };

  const removeShot = (id: string) => {
    setShots((prev) => {
      prev.filter((s) => s.id === id).forEach((s) => URL.revokeObjectURL(s.url));
      return prev.filter((s) => s.id !== id);
    });
  };

  const onPaste = (event: React.ClipboardEvent) => {
    const files = Array.from(event.clipboardData.files).filter((f) => f.type.startsWith("image/"));
    if (files.length) {
      event.preventDefault();
      addFiles(files);
    }
  };

  const submit = async () => {
    setError(null);
    if (message.trim().length < MIN_MESSAGE) {
      setError(`Describe the issue in at least ${MIN_MESSAGE} characters.`);
      return;
    }
    setSending(true);
    try {
      const form = new FormData();
      form.set("category", category);
      form.set("message", message.trim());
      form.set("contact", contact.trim());
      form.set("company_website", honeypot);
      form.set("page", `${window.location.pathname}${window.location.search}`);
      form.set("viewport", `${window.innerWidth}x${window.innerHeight}`);
      if (address) form.set("wallet", address);
      shots.forEach((s) => form.append("screenshots", s.file, s.file.name || "screenshot"));

      const response = await fetch("/api/marketplace/feedback", { method: "POST", body: form });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `Could not send (HTTP ${response.status}).`);
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send your report.");
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      busy={sending}
      eyebrow="Marketplace"
      title={sent ? "Thanks, we got it" : "Report an issue"}
      footer={
        sent ? (
          <button type="button" onClick={onClose} className="btn-iris h-11! w-full">Close</button>
        ) : (
          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={onClose} disabled={sending} className="btn-ghost h-11! px-5!">Cancel</button>
            <button type="button" onClick={submit} disabled={sending} className="btn-iris h-11! px-6!">
              {sending ? <Loader2 className="size-4 animate-spin" /> : null}
              {sending ? "Sending…" : "Send report"}
            </button>
          </div>
        )
      }
    >
      {sent ? (
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-success/15 text-success-ink"><Check className="size-6" /></span>
          <p className="max-w-xs text-[13px] leading-6 text-ink-soft">
            Your report reached the ARIWA team. We read every one{contact.trim() ? " and may follow up with you" : ""}.
          </p>
        </div>
      ) : (
        <div className="space-y-5" onPaste={onPaste}>
          <div>
            <FieldLabel htmlFor="fb-category">What happened?</FieldLabel>
            <select id="fb-category" value={category} onChange={(e) => setCategory(e.target.value as FeedbackCategory)} className="field">
              {FEEDBACK_CATEGORIES.map((c) => (
                <option key={c} value={c}>{FEEDBACK_CATEGORY_LABELS[c]}</option>
              ))}
            </select>
          </div>

          <div>
            <FieldLabel htmlFor="fb-message" hint={`${message.length}/${MAX_MESSAGE}`}>Details</FieldLabel>
            <textarea
              id="fb-message"
              data-autofocus
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={5}
              maxLength={MAX_MESSAGE}
              placeholder="What did you try to do, what did you expect, and what happened instead?"
              className="field resize-y py-3 leading-6"
            />
          </div>

          <div>
            <FieldLabel hint={`${shots.length}/${MAX_SHOTS}`}>Screenshots (optional)</FieldLabel>
            <div className="flex flex-wrap gap-2.5">
              {shots.map((shot) => (
                <div key={shot.id} className="group relative size-20 overflow-hidden rounded-2xl border border-ink/10 bg-ink/[0.04]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={shot.url} alt="Attached screenshot" className="size-full object-cover" />
                  <button
                    type="button"
                    onClick={() => removeShot(shot.id)}
                    aria-label="Remove screenshot"
                    className="absolute right-1 top-1 flex size-5 items-center justify-center rounded-full bg-ink/80 text-cream"
                  >
                    <X className="size-3" />
                  </button>
                </div>
              ))}
              {shots.length < MAX_SHOTS && (
                <button
                  type="button"
                  onClick={() => fileInput.current?.click()}
                  className="flex size-20 flex-col items-center justify-center gap-1 rounded-2xl border border-dashed border-ink/20 text-[10px] font-semibold text-ink-mute transition hover:border-iris hover:text-iris-deep"
                >
                  <ImagePlus className="size-5" />
                  Add
                </button>
              )}
            </div>
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              className="hidden"
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <p className="mt-2 text-[10.5px] text-ink-mute">PNG, JPG, WebP or GIF, up to 4 MB each. You can also paste an image.</p>
          </div>

          <div>
            <FieldLabel htmlFor="fb-contact" hint="optional">Email or @handle so we can reply</FieldLabel>
            <input id="fb-contact" type="text" value={contact} onChange={(e) => setContact(e.target.value)} maxLength={200} className="field" autoComplete="off" />
          </div>

          <input type="text" tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} className="hidden" aria-hidden="true" />

          <p className="text-[10.5px] leading-5 text-ink-mute">
            We attach the page you are on ({pathname}), your browser and{address ? " your connected wallet address" : " screen size"} to help us reproduce the problem.
          </p>
          <FormError message={error} />
        </div>
      )}
    </Modal>
  );
}
