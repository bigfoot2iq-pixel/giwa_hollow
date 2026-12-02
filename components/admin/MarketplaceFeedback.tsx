"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ImageIcon, Loader2, RefreshCw, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { adminAuthHeaders, useAdminAuth, type AdminAuth } from "@/lib/hooks/useAdminAuth";
import { shortAddress, timeAgo } from "@/lib/marketplace/format";
import {
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_STATUSES,
  type FeedbackReport,
  type FeedbackStatus,
} from "@/lib/marketplace/feedback";

const STATUS_TONE: Record<FeedbackStatus, string> = {
  new: "bg-butter text-butter-ink",
  reviewing: "bg-sky text-sky-ink",
  resolved: "bg-success/15 text-success-ink",
  dismissed: "bg-ink/[0.07] text-ink-mute",
};

/** Admin inbox for "Report an issue" submissions (stored in R2). */
export function FeedbackCard() {
  const { getAdminAuth, wallet } = useAdminAuth();
  const [filter, setFilter] = useState<FeedbackStatus | "all">("new");
  const [reports, setReports] = useState<FeedbackReport[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(
    async (next?: string | null) => {
      if (!wallet) return;
      setLoading(true);
      setError(null);
      try {
        const auth = await getAdminAuth();
        const response = await fetch(`/api/admin/marketplace/feedback${next ? `?cursor=${encodeURIComponent(next)}` : ""}`, {
          headers: adminAuthHeaders(auth),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(response.status === 401 ? "Admin signature rejected. Reconnect the admin wallet." : body.error || `HTTP ${response.status}`);
        setReports((prev) => (next ? [...prev, ...(body.reports ?? [])] : body.reports ?? []));
        setCursor(body.cursor ?? null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load feedback");
      } finally {
        setLoading(false);
      }
    },
    [wallet, getAdminAuth],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const patch = async (id: string, body: { status?: FeedbackStatus; admin_note?: string | null }) => {
    setBusy(id);
    try {
      const auth = await getAdminAuth();
      const response = await fetch(`/api/admin/marketplace/feedback/${id}`, {
        method: "PATCH",
        headers: { ...adminAuthHeaders(auth), "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      setReports((prev) => prev.map((r) => (r.id === id ? data.report : r)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    } finally {
      setBusy(null);
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm("Delete this report and its screenshots permanently?")) return;
    setBusy(id);
    try {
      const auth = await getAdminAuth();
      const response = await fetch(`/api/admin/marketplace/feedback/${id}`, { method: "DELETE", headers: adminAuthHeaders(auth) });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `HTTP ${response.status}`);
      setReports((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusy(null);
    }
  };

  const visible = reports.filter((r) => filter === "all" || r.status === filter);
  const newCount = reports.filter((r) => r.status === "new").length;

  return (
    <section className="ui-container overflow-hidden rounded-[26px]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink/[0.08] px-6 py-4">
        <div>
          <h3 className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">
            User feedback{newCount > 0 && <span className="ml-2 rounded-full bg-butter px-2 py-0.5 align-middle text-[10px] font-semibold text-butter-ink">{newCount} new</span>}
          </h3>
          <p className="mt-0.5 text-[11.5px] text-ink-mute">Bug reports and issues sent from the marketplace, with screenshots.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1 rounded-full bg-ink/[0.04] p-1">
            {(["new", "reviewing", "resolved", "dismissed", "all"] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setFilter(s)}
                className={cn("rounded-full px-3 py-1.5 text-[10px] font-semibold capitalize transition", filter === s ? "bg-ink text-cream" : "text-ink-mute hover:text-ink")}
              >
                {s}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => void load()} className="btn-ghost h-9! px-3! text-[11px]!" aria-label="Refresh feedback">
            {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-3 border-b border-danger/20 bg-danger/[0.06] px-6 py-3 text-[12px] text-danger-ink">
          {error}
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss"><X className="size-3.5" /></button>
        </div>
      )}

      {loading && reports.length === 0 ? (
        <div className="flex justify-center py-10"><Loader2 className="size-4 animate-spin text-ink-mute" /></div>
      ) : visible.length === 0 ? (
        <p className="px-6 py-10 text-center text-[12px] text-ink-mute">No {filter === "all" ? "" : filter} reports{cursor ? " loaded yet" : ""}.</p>
      ) : (
        <ul className="divide-y divide-ink/[0.06]">
          {visible.map((report) => (
            <ReportRow key={report.id} report={report} busy={busy === report.id} getAdminAuth={getAdminAuth} onPatch={patch} onDelete={remove} />
          ))}
        </ul>
      )}

      {cursor && (
        <div className="border-t border-ink/[0.06] px-6 py-3 text-center">
          <button type="button" disabled={loading} onClick={() => void load(cursor)} className="btn-ghost h-9! px-4! text-[11px]!">
            {loading ? <Loader2 className="size-3.5 animate-spin" /> : "Load older reports"}
          </button>
        </div>
      )}
    </section>
  );
}

function ReportRow({
  report,
  busy,
  getAdminAuth,
  onPatch,
  onDelete,
}: {
  report: FeedbackReport;
  busy: boolean;
  getAdminAuth: () => Promise<AdminAuth>;
  onPatch: (id: string, body: { status?: FeedbackStatus; admin_note?: string | null }) => void;
  onDelete: (id: string) => void;
}) {
  const [note, setNote] = useState(report.adminNote ?? "");
  const [images, setImages] = useState<Record<number, string>>({});
  const [loadingShots, setLoadingShots] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);
  const [shotError, setShotError] = useState<string | null>(null);

  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setZoom(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom]);

  // Revoke blob URLs on unmount.
  useEffect(() => {
    return () => Object.values(images).forEach((url) => URL.revokeObjectURL(url));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadShots = async () => {
    setLoadingShots(true);
    setShotError(null);
    try {
      const auth = await getAdminAuth();
      const next: Record<number, string> = {};
      await Promise.all(
        report.shots.map(async (shot, index) => {
          const n = index + 1;
          const response = await fetch(`/api/admin/marketplace/feedback/${report.id}/shot/${n}?ext=${shot.ext}`, { headers: adminAuthHeaders(auth) });
          if (!response.ok) throw new Error(`Screenshot ${n}: HTTP ${response.status}`);
          next[n] = URL.createObjectURL(await response.blob());
        }),
      );
      setImages(next);
    } catch (err) {
      setShotError(err instanceof Error ? err.message : "Could not load screenshots");
    } finally {
      setLoadingShots(false);
    }
  };

  const noteChanged = note.trim() !== (report.adminNote ?? "");

  return (
    <li className="px-6 py-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-header text-[14px] font-extrabold tracking-[-0.02em] text-ink">{FEEDBACK_CATEGORY_LABELS[report.category] ?? report.category}</p>
            <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize", STATUS_TONE[report.status])}>{report.status}</span>
          </div>
          <p className="mt-1 text-[11px] text-ink-mute">
            {timeAgo(Math.floor(new Date(report.createdAt).getTime() / 1000))}
            {report.wallet ? <> · wallet <span className="font-mono">{shortAddress(report.wallet)}</span></> : null}
            {report.page ? <> · <span className="font-mono">{report.page}</span></> : null}
            {report.viewport ? <> · {report.viewport}</> : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            value={report.status}
            disabled={busy}
            onChange={(e) => onPatch(report.id, { status: e.target.value as FeedbackStatus })}
            className="field h-9! w-auto! py-0! text-[11px]! capitalize"
            aria-label="Report status"
          >
            {FEEDBACK_STATUSES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <button type="button" disabled={busy} onClick={() => onDelete(report.id)} className="btn-ghost h-9! px-3! text-[11px]!" aria-label="Delete report">
            <Trash2 className="size-3.5" />
          </button>
        </div>
      </div>

      <p className="mt-3 max-w-3xl whitespace-pre-line break-words text-[12.5px] leading-6 text-ink-soft">{report.message}</p>
      {report.contact && <p className="mt-2 text-[11.5px] text-ink-soft">Contact: <strong className="text-ink">{report.contact}</strong></p>}
      {report.userAgent && <p className="mt-1 truncate font-mono text-[10px] text-ink-mute" title={report.userAgent}>{report.userAgent}</p>}

      {report.shots.length > 0 && (
        <div className="mt-3">
          {Object.keys(images).length === 0 ? (
            <button type="button" onClick={() => void loadShots()} disabled={loadingShots} className="btn-soft h-9! px-3.5! text-[11px]!">
              {loadingShots ? <Loader2 className="size-3.5 animate-spin" /> : <ImageIcon className="size-3.5" />}
              View {report.shots.length} screenshot{report.shots.length > 1 ? "s" : ""}
            </button>
          ) : (
            <div className="flex flex-wrap gap-2.5">
              {Object.entries(images).map(([n, url]) => (
                <button key={n} type="button" onClick={() => setZoom(url)} className="overflow-hidden rounded-2xl border border-ink/10">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={url} alt={`Screenshot ${n}`} className="h-28 w-auto max-w-[220px] object-cover" />
                </button>
              ))}
            </div>
          )}
          {shotError && <p className="mt-1.5 text-[11px] text-danger-ink">{shotError}</p>}
        </div>
      )}

      <div className="mt-3 flex max-w-xl items-center gap-2">
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={1000}
          placeholder="Internal note"
          className="field h-9! text-[12px]!"
        />
        <button type="button" disabled={busy || !noteChanged} onClick={() => onPatch(report.id, { admin_note: note.trim() || null })} className="btn-ghost h-9! px-3! text-[11px]!">
          Save note
        </button>
      </div>

      {zoom &&
        createPortal(
          <div className="fixed inset-0 z-[200] flex items-center justify-center bg-ink/85 p-4 sm:p-8" onClick={() => setZoom(null)} role="dialog" aria-label="Screenshot preview">
            <button type="button" onClick={() => setZoom(null)} aria-label="Close preview" className="absolute right-4 top-4 flex size-10 items-center justify-center rounded-full bg-cream text-ink">
              <X className="size-5" />
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={zoom} alt="Screenshot" className="max-h-full max-w-full rounded-2xl object-contain" onClick={(e) => e.stopPropagation()} />
          </div>,
          document.body,
        )}
    </li>
  );
}
