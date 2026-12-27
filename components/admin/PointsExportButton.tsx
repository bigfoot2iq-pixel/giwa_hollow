"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { adminAuthHeaders, useAdminAuth } from "@/lib/hooks/useAdminAuth";

/**
 * Downloads every wallet and its total points as CSV. The admin signature
 * travels in headers, so this is a fetch and not a plain link.
 */
export function PointsExportButton({ className, disabled }: { className?: string; disabled?: boolean }) {
  const { getAdminAuth, wallet } = useAdminAuth();
  const [busy, setBusy] = useState(false);

  const download = async () => {
    setBusy(true);
    try {
      const auth = await getAdminAuth();
      const response = await fetch("/api/admin/marketplace/points/export", { headers: adminAuthHeaders(auth) });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(
          response.status === 401
            ? "Admin signature rejected. Reconnect the admin wallet."
            : body.error || `HTTP ${response.status}`,
        );
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `ariwa-points-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      // Released late: some browsers read the blob after click() returns.
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not download the CSV");
    } finally {
      setBusy(false);
    }
  };

  return (
    <button type="button" onClick={() => void download()} disabled={disabled || busy || !wallet} className={className}>
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
      Download CSV
    </button>
  );
}
