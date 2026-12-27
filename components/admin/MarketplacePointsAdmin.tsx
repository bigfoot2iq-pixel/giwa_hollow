"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "@/components/ui/link";
import {
  Check,
  Clock,
  Coins,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { PointsExportButton } from "@/components/admin/PointsExportButton";
import { cn } from "@/lib/utils/cn";
import { adminAuthHeaders, useAdminAuth } from "@/lib/hooks/useAdminAuth";
import { shortAddress, timeAgo } from "@/lib/marketplace/format";
import { EXPLORER_URL } from "@/lib/marketplace/config";
import {
  DEFAULT_POINT_WINDOW_HOURS,
  POINT_ACTIVITIES,
  POINT_ACTIVITY_META,
  POINT_SCOPES,
  POINT_SCOPE_META,
  POINT_WINDOW_HOURS_MAX,
  POINT_WINDOW_HOURS_MIN,
  describePointWindow,
  formatPoints,
  isPointActivityAllowedForScope,
  pointScopeStatus,
  type PointActivity,
  type PointEvent,
  type PointRule,
  type PointScope,
  type PointScopeConfig,
  type PointSyncState,
  type WalletPoints,
} from "@/lib/marketplace/points";

interface AdminPointsResponse {
  setupRequired?: boolean;
  migration?: string;
  scopes: PointScopeConfig[];
  rules: PointRule[];
  sync: PointSyncState;
  events: PointEvent[];
  eventsHasMore: boolean;
  totals: WalletPoints;
}

const EMPTY: AdminPointsResponse = {
  scopes: [],
  rules: [],
  sync: { lastSyncedAt: null, lastError: null },
  events: [],
  eventsHasMore: false,
  totals: { ariwa: 0, other: 0, total: 0 },
};

const RECENT_AWARDS_PAGE = 10;

function scopeConfig(data: AdminPointsResponse, scope: PointScope): PointScopeConfig {
  return (
    data.scopes.find((entry) => entry.scope === scope) ?? {
      scope,
      enabled: false,
      windowHours: DEFAULT_POINT_WINDOW_HOURS,
    }
  );
}

export function MarketplacePointsAdmin() {
  const { getAdminAuth, wallet } = useAdminAuth();
  const [data, setData] = useState<AdminPointsResponse>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [setupRequired, setSetupRequired] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const call = useCallback(
    async (url: string, init?: RequestInit, method = "GET") => {
      const auth = await getAdminAuth();
      const response = await fetch(url, {
        ...init,
        method,
        headers: {
          ...adminAuthHeaders(auth),
          ...(init?.body ? { "Content-Type": "application/json" } : {}),
          ...(init?.headers ?? {}),
        },
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (body.setupRequired && body.migration) setSetupRequired(body.migration);
        throw new Error(
          response.status === 401
            ? "Admin signature rejected. Reconnect the admin wallet."
            : body.error || `HTTP ${response.status}`,
        );
      }
      return body;
    },
    [getAdminAuth],
  );

  const load = useCallback(async () => {
    if (!wallet) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const body = (await call(
        `/api/admin/marketplace/points?offset=0&limit=${RECENT_AWARDS_PAGE}`,
      )) as AdminPointsResponse;
      setSetupRequired(body.setupRequired ? body.migration ?? "" : null);
      setData({ ...EMPTY, ...body, eventsHasMore: Boolean(body.eventsHasMore) });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load points");
    } finally {
      setLoading(false);
    }
  }, [wallet, call]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveScope = async (scope: PointScope, patch: Partial<PointScopeConfig>): Promise<boolean> => {
    setBusy(`scope-${scope}`);
    setError(null);
    setNotice(null);
    try {
      const body = (await call(
        `/api/admin/marketplace/points/scopes/${scope}`,
        {
          body: JSON.stringify({
            enabled: patch.enabled,
            windowHours: patch.windowHours,
          }),
        },
        "PATCH",
      )) as { scope: PointScopeConfig };
      setData((prev) => ({
        ...prev,
        scopes: POINT_SCOPES.map((code) =>
          code === scope ? body.scope : scopeConfig(prev, code),
        ),
      }));
      setNotice(
        `${POINT_SCOPE_META[scope].label} award interval saved. Use “Sync activity now” to award recent activity.`,
      );
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save points interval");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const addRule = async (input: { scope: PointScope; activity: PointActivity; points: number }): Promise<boolean> => {
    setBusy("add-rule");
    setError(null);
    setNotice(null);
    try {
      const body = (await call(
        "/api/admin/marketplace/points/rules",
        { body: JSON.stringify(input) },
        "POST",
      )) as { rule: PointRule };
      setData((prev) => ({ ...prev, rules: [...prev.rules, body.rule] }));
      setNotice(
        `Rule added: ${POINT_ACTIVITY_META[input.activity].label} +${formatPoints(input.points)} in ${POINT_SCOPE_META[input.scope].label}.`,
      );
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add rule");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const updateRule = async (
    id: string,
    patch: { points?: number; enabled?: boolean },
  ): Promise<boolean> => {
    setBusy(`rule-${id}`);
    setError(null);
    try {
      const body = (await call(
        `/api/admin/marketplace/points/rules/${id}`,
        { body: JSON.stringify(patch) },
        "PATCH",
      )) as { rule: PointRule };
      setData((prev) => ({
        ...prev,
        rules: prev.rules.map((rule) => (rule.id === id ? body.rule : rule)),
      }));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update rule");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const deleteRule = async (id: string): Promise<boolean> => {
    if (!window.confirm("Delete this points rule? Already-awarded points stay in wallets.")) {
      return false;
    }
    setBusy(`rule-${id}`);
    setError(null);
    try {
      await call(`/api/admin/marketplace/points/rules/${id}`, undefined, "DELETE");
      setData((prev) => ({ ...prev, rules: prev.rules.filter((rule) => rule.id !== id) }));
      setNotice("Rule deleted.");
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete rule");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const syncNow = async () => {
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const result = (await call("/api/admin/marketplace/points/sync", undefined, "POST")) as {
        skipped: boolean;
        scanned: number;
        awarded: number;
        lastSyncedAt: number | null;
        lastError: string | null;
      };
      await load();
      setNotice(
        `Synced on-chain activity: scanned ${result.scanned} event${result.scanned === 1 ? "" : "s"}, awarded ${result.awarded} new award${result.awarded === 1 ? "" : "s"}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sync points");
    } finally {
      setSyncing(false);
    }
  };

  const loadMoreEvents = async () => {
    if (loadingMore || !data.eventsHasMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const offset = data.events.length;
      const body = (await call(
        `/api/admin/marketplace/points?offset=${offset}&limit=${RECENT_AWARDS_PAGE}`,
      )) as AdminPointsResponse;
      setData((prev) => {
        const seen = new Set(prev.events.map((event) => event.eventKey));
        const older = (body.events ?? []).filter((event) => !seen.has(event.eventKey));
        return {
          ...prev,
          events: [...prev.events, ...older],
          eventsHasMore: Boolean(body.eventsHasMore),
        };
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load older awards");
    } finally {
      setLoadingMore(false);
    }
  };

  const sortedRules = useMemo(
    () =>
      [...data.rules].sort((a, b) => {
        const scopeOrder = POINT_SCOPES.indexOf(a.scope) - POINT_SCOPES.indexOf(b.scope);
        if (scopeOrder !== 0) return scopeOrder;
        return POINT_ACTIVITIES.indexOf(a.activity) - POINT_ACTIVITIES.indexOf(b.activity);
      }),
    [data.rules],
  );

  return (
    <section className="ui-container overflow-hidden rounded-[26px]">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-ink/[0.08] px-6 py-4">
        <div>
          <h3 className="flex items-center gap-2 font-header text-lg font-extrabold tracking-[-0.03em] text-ink">
            <Sparkles className="size-4 text-iris" />
            Marketplace points
          </h3>
          <p className="mt-1 max-w-2xl text-[11.5px] leading-5 text-ink-mute">
            Wallet points earned from marketplace and ARIWA token activity. The ARIWA
            collection/token pool and the other-collections pool have separate award
            intervals and activity rules. Within each pool, a wallet earns each activity
            rule once per interval.
          </p>
          <p className="mt-1.5 text-[10.5px] text-ink-mute">
            Last synced:{" "}
            {data.sync.lastSyncedAt
              ? `${timeAgo(data.sync.lastSyncedAt)} (${new Date(data.sync.lastSyncedAt * 1000).toLocaleString()})`
              : "never"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <PointsExportButton disabled={Boolean(setupRequired)} className="btn-ghost h-10! px-4! text-[11px]!" />
          <button
            type="button"
            onClick={() => void syncNow()}
            disabled={syncing || loading || Boolean(setupRequired)}
            className="btn-soft h-10! px-4! text-[11px]!"
          >
            {syncing ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            Sync activity now
          </button>
        </div>
      </div>

      {setupRequired && (
        <div className="border-b border-warning/20 bg-warning/[0.06] px-6 py-3 text-[12px] text-warning-ink">
          The points tables are not set up yet. Apply <code className="font-mono">{setupRequired}</code> with{" "}
          <code className="font-mono">npm run db:migrate</code>.
        </div>
      )}
      {error && (
        <div className="flex items-center justify-between gap-3 border-b border-danger/20 bg-danger/[0.06] px-6 py-3 text-[12px] text-danger-ink">
          {error}
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss">
            <X className="size-3.5" />
          </button>
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between gap-3 border-b border-success/20 bg-success/[0.06] px-6 py-3 text-[12px] text-success-ink">
          {notice}
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">
            <X className="size-3.5" />
          </button>
        </div>
      )}
      {data.sync.lastError && !error && (
        <div className="border-b border-warning/20 bg-warning/[0.06] px-6 py-3 text-[11.5px] text-warning-ink">
          Last sync warning: {data.sync.lastError}
        </div>
      )}

      {loading && data.scopes.length === 0 ? (
        <div className="flex justify-center py-10">
          <Loader2 className="size-4 animate-spin text-ink-mute" />
        </div>
      ) : setupRequired ? null : (
        <div className="space-y-6 p-6">
          <div className="grid gap-3 sm:grid-cols-3">
            <TotalTile label="Register / other points issued" value={data.totals.other} tone="sky" />
            <TotalTile label="ARIWA pool points issued" value={data.totals.ariwa} tone="lilac" />
            <TotalTile label="All points issued" value={data.totals.total} tone="iris" />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {POINT_SCOPES.map((scope) => (
              <ScopeWindowCard
                key={scope}
                config={scopeConfig(data, scope)}
                busy={busy === `scope-${scope}`}
                onSave={(patch) => saveScope(scope, patch)}
              />
            ))}
          </div>

          <div>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h4 className="font-header text-[15px] font-extrabold tracking-[-0.02em] text-ink">
                  Activity rules
                </h4>
                <p className="mt-0.5 text-[11px] text-ink-mute">
                  Create one rule per activity and pool. Points are credited to the wallet that
                  performed the activity, once per interval.
                </p>
              </div>
            </div>

            <AddRuleForm rules={data.rules} busy={busy === "add-rule"} onAdd={addRule} />

            {sortedRules.length === 0 ? (
              <p className="mt-4 rounded-2xl border border-dashed border-ink/15 px-4 py-6 text-center text-[12px] text-ink-mute">
                No point rules yet. Add one above, set its window, then sync activity.
              </p>
            ) : (
              <div className="mt-4 overflow-x-auto rounded-2xl border border-ink/[0.07]">
                <table className="w-full min-w-[680px] text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-ink/[0.07] bg-cream/40 font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
                      <th className="px-4 py-3 font-medium">Pool</th>
                      <th className="px-4 py-3 font-medium">Activity</th>
                      <th className="px-4 py-3 font-medium">Credited to</th>
                      <th className="px-4 py-3 font-medium">Points</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3" />
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRules.map((rule) => (
                      <RuleRow
                        key={rule.id}
                        rule={rule}
                        busy={busy === `rule-${rule.id}`}
                        onUpdate={(patch) => updateRule(rule.id, patch)}
                        onDelete={() => deleteRule(rule.id)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div>
            <h4 className="font-header text-[15px] font-extrabold tracking-[-0.02em] text-ink">
              Recent awards
            </h4>
            {data.events.length === 0 ? (
              <p className="mt-3 rounded-2xl border border-dashed border-ink/15 px-4 py-5 text-center text-[12px] text-ink-mute">
                No points awarded yet.
              </p>
            ) : (
              <div className="mt-3 overflow-x-auto rounded-2xl border border-ink/[0.07]">
                <table className="w-full min-w-[760px] text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-ink/[0.07] bg-cream/40 font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
                      <th className="px-4 py-3 font-medium">Wallet</th>
                      <th className="px-4 py-3 font-medium">Pool</th>
                      <th className="px-4 py-3 font-medium">Activity</th>
                      <th className="px-4 py-3 font-medium">Points</th>
                      <th className="px-4 py-3 font-medium">Collection</th>
                      <th className="px-4 py-3 font-medium">When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.events.map((event) => (
                      <tr key={event.eventKey} className="border-b border-ink/[0.05] last:border-0">
                        <td className="px-4 py-2.5">
                          <Link
                            href={`/profile?address=${event.wallet}`}
                            target="_blank"
                            className="font-mono text-[11px] text-iris-deep hover:underline"
                          >
                            {shortAddress(event.wallet)}
                          </Link>
                        </td>
                        <td className="px-4 py-2.5 text-ink-soft">{POINT_SCOPE_META[event.scope].label}</td>
                        <td className="px-4 py-2.5 text-ink">{POINT_ACTIVITY_META[event.activity]?.label ?? event.activity}</td>
                        <td className="px-4 py-2.5 font-mono font-semibold text-success-ink">+{formatPoints(event.points)}</td>
                        <td className="px-4 py-2.5">
                          <a
                            href={`${EXPLORER_URL}/address/${event.collection}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-mono text-[11px] text-iris-deep hover:underline"
                          >
                            {shortAddress(event.collection)}
                          </a>
                        </td>
                        <td className="px-4 py-2.5 text-ink-mute">{timeAgo(event.eventTimestamp)}</td>
                      </tr>
                    ))}
                  </tbody>
                  {data.eventsHasMore && (
                    <tfoot>
                      <tr className="border-t border-ink/[0.07] bg-cream/25">
                        <td colSpan={6} className="px-4 py-3 text-center">
                          <button
                            type="button"
                            disabled={loadingMore}
                            onClick={() => void loadMoreEvents()}
                            className="btn-soft h-9! px-4! text-[11px]!"
                          >
                            {loadingMore ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Plus className="size-3.5" />
                            )}
                            Load {RECENT_AWARDS_PAGE} older awards
                          </button>
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function TotalTile({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: "iris" | "lilac" | "sky";
}) {
  const toneClass = {
    iris: "border-iris/20 bg-iris/[0.06]",
    lilac: "border-lilac-ink/15 bg-lilac/30",
    sky: "border-sky-ink/15 bg-sky/30",
  }[tone];
  return (
    <div className={cn("rounded-2xl border px-4 py-3.5", toneClass)}>
      <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-soft">{label}</p>
      <p className="mt-1.5 font-header text-2xl font-extrabold tracking-[-0.03em] text-ink tabular-nums">
        {formatPoints(value)}
      </p>
    </div>
  );
}

function ScopeWindowCard({
  config,
  busy,
  onSave,
}: {
  config: PointScopeConfig;
  busy: boolean;
  onSave: (patch: { enabled: boolean; windowHours: number }) => Promise<boolean>;
}) {
  const [enabled, setEnabled] = useState(config.enabled);
  const [hoursInput, setHoursInput] = useState(String(config.windowHours));
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setEnabled(config.enabled);
    setHoursInput(String(config.windowHours));
    setLocalError(null);
  }, [config.enabled, config.windowHours]);

  const hours = Number(hoursInput);
  const validHours =
    hoursInput.trim() !== "" &&
    Number.isInteger(hours) &&
    hours >= POINT_WINDOW_HOURS_MIN &&
    hours <= POINT_WINDOW_HOURS_MAX;
  const dirty = enabled !== config.enabled || (validHours && hours !== config.windowHours);
  const status = pointScopeStatus({ enabled });
  const statusTone = {
    open: "bg-success/12 text-success-ink",
    disabled: "bg-ink/[0.06] text-ink-mute",
  }[status];

  return (
    <div className="rounded-2xl border border-ink/[0.08] bg-cream/35 p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-header text-[15px] font-extrabold tracking-[-0.02em] text-ink">
            {POINT_SCOPE_META[config.scope].label}
          </p>
          <p className="mt-1 text-[11px] leading-5 text-ink-mute">
            {POINT_SCOPE_META[config.scope].description}
          </p>
        </div>
        <span className={cn("shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold capitalize", statusTone)}>
          {status}
        </span>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ink/[0.06] bg-paper/60 px-3 py-2.5">
        <span className="text-[11.5px] text-ink-soft">
          <Clock className="mr-1.5 inline size-3.5 text-iris" />
          {describePointWindow({
            enabled,
            windowHours: validHours ? hours : config.windowHours,
          })}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={`${enabled ? "Disable" : "Enable"} ${POINT_SCOPE_META[config.scope].label} points`}
          disabled={busy}
          onClick={() => setEnabled((value) => !value)}
          className={cn("relative h-6 w-11 rounded-full transition", enabled ? "bg-success" : "bg-ink/15")}
        >
          <span className={cn("absolute top-0.5 size-5 rounded-full bg-white shadow transition", enabled ? "left-[22px]" : "left-0.5")} />
        </button>
      </div>

      <div className="mt-4">
        <label className="block">
          <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
            Award interval (hours)
          </span>
          <input
            type="number"
            min={POINT_WINDOW_HOURS_MIN}
            max={POINT_WINDOW_HOURS_MAX}
            step={1}
            value={hoursInput}
            onChange={(e) => {
              setHoursInput(e.target.value);
              setLocalError(null);
            }}
            disabled={busy}
            className="field mt-1.5 text-[12px]"
          />
        </label>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {[
          { label: "24 hours", hours: 24 },
          { label: "48 hours", hours: 48 },
          { label: "72 hours", hours: 72 },
          { label: "7 days", hours: 168 },
        ].map((preset) => (
          <button
            key={preset.hours}
            type="button"
            disabled={busy}
            onClick={() => {
              setHoursInput(String(preset.hours));
              setLocalError(null);
            }}
            className={cn(
              "btn-ghost h-8! px-3! text-[10.5px]!",
              validHours && hours === preset.hours && "border-iris/30 bg-iris/[0.08] text-iris-deep",
            )}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-[10.5px] leading-5 text-ink-mute">
        Each wallet earns each activity rule once per interval. Additional activity in the same
        pool within the interval is not awarded again; activity older than the interval is ignored.
      </p>
      {!validHours && (
        <p className="mt-2 text-[11px] text-danger-ink">
          Use a whole number of hours between {POINT_WINDOW_HOURS_MIN} and {POINT_WINDOW_HOURS_MAX}.
        </p>
      )}
      {localError && <p className="mt-2 text-[11px] text-danger-ink">{localError}</p>}
      <button
        type="button"
        disabled={busy || !dirty || !validHours}
        onClick={async () => {
          if (!validHours) return;
          const ok = await onSave({ enabled, windowHours: hours });
          if (!ok) setLocalError("Could not save this interval.");
        }}
        className="btn-ink mt-3 h-9! px-4! text-[11px]!"
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
        Save interval
      </button>
    </div>
  );
}

function AddRuleForm({
  rules,
  busy,
  onAdd,
}: {
  rules: PointRule[];
  busy: boolean;
  onAdd: (input: { scope: PointScope; activity: PointActivity; points: number }) => Promise<boolean>;
}) {
  const [scope, setScope] = useState<PointScope>("ariwa");
  const [activity, setActivity] = useState<PointActivity>("sale");
  const [points, setPoints] = useState("10");
  const [formError, setFormError] = useState<string | null>(null);

  const allowedActivities = POINT_ACTIVITIES.filter((code) =>
    isPointActivityAllowedForScope(scope, code),
  );
  const duplicate = rules.some((rule) => rule.scope === scope && rule.activity === activity);
  const parsed = Number(points);
  const valid =
    Number.isInteger(parsed) &&
    parsed >= 1 &&
    parsed <= 1_000_000 &&
    !duplicate &&
    isPointActivityAllowedForScope(scope, activity);

  return (
    <div className="mt-3 rounded-2xl border border-ink/[0.07] bg-cream/35 p-4">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_130px_auto] sm:items-end">
        <label className="block">
          <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">Pool</span>
          <select
            value={scope}
            onChange={(e) => {
              const nextScope = e.target.value as PointScope;
              setScope(nextScope);
              if (!isPointActivityAllowedForScope(nextScope, activity)) {
                setActivity("sale");
              }
              setFormError(null);
            }}
            disabled={busy}
            className="field mt-1.5 text-[12px]"
          >
            {POINT_SCOPES.map((code) => (
              <option key={code} value={code}>
                {POINT_SCOPE_META[code].label}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">Activity</span>
          <select
            value={activity}
            onChange={(e) => {
              setActivity(e.target.value as PointActivity);
              setFormError(null);
            }}
            disabled={busy}
            className="field mt-1.5 text-[12px]"
          >
            {allowedActivities.map((code) => {
              const exists = rules.some((rule) => rule.scope === scope && rule.activity === code);
              return (
                <option key={code} value={code} disabled={exists}>
                  {POINT_ACTIVITY_META[code].label}
                  {exists ? " (rule exists)" : ""}
                </option>
              );
            })}
          </select>
        </label>
        <label className="block">
          <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">Points</span>
          <input
            value={points}
            onChange={(e) => {
              setPoints(e.target.value.replace(/[^0-9]/g, ""));
              setFormError(null);
            }}
            inputMode="numeric"
            placeholder="10"
            disabled={busy}
            className="field mt-1.5 text-[12px]"
          />
        </label>
        <button
          type="button"
          disabled={busy || !valid}
          onClick={async () => {
            if (!valid) return;
            const ok = await onAdd({ scope, activity, points: parsed });
            if (ok) {
              setFormError(null);
              setPoints("10");
            } else {
              setFormError("Could not add this rule.");
            }
          }}
          className="btn-iris h-10! px-4! text-[11px]!"
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
          Add rule
        </button>
      </div>
      <p className="mt-2 text-[10.5px] text-ink-mute">
        {POINT_ACTIVITY_META[activity].description} Credited to:{" "}
        {POINT_ACTIVITY_META[activity].creditedTo.toLowerCase()}.
      </p>
      {duplicate && (
        <p className="mt-1.5 text-[11px] text-warning-ink">
          This activity already has a rule in this pool. Edit it in the table below.
        </p>
      )}
      {formError && <p className="mt-1.5 text-[11px] text-danger-ink">{formError}</p>}
    </div>
  );
}

function RuleRow({
  rule,
  busy,
  onUpdate,
  onDelete,
}: {
  rule: PointRule;
  busy: boolean;
  onUpdate: (patch: { points?: number; enabled?: boolean }) => Promise<boolean>;
  onDelete: () => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [pointsInput, setPointsInput] = useState(String(rule.points));
  const parsed = Number(pointsInput);
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= 1_000_000;

  return (
    <tr className="border-b border-ink/[0.05] last:border-0">
      <td className="px-4 py-3">
        <span
          className={cn(
            "rounded-full px-2.5 py-1 text-[10px] font-semibold",
            rule.scope === "ariwa" ? "bg-lilac/40 text-lilac-ink" : "bg-sky/40 text-sky-ink",
          )}
        >
          {POINT_SCOPE_META[rule.scope].label}
        </span>
      </td>
      <td className="px-4 py-3">
        <p className="font-semibold text-ink">{POINT_ACTIVITY_META[rule.activity]?.label ?? rule.activity}</p>
        <p className="mt-0.5 text-[10px] text-ink-mute">
          {POINT_ACTIVITY_META[rule.activity]?.creditedTo}: {POINT_ACTIVITY_META[rule.activity]?.description}
        </p>
      </td>
      <td className="px-4 py-3 text-ink-soft">
        {POINT_ACTIVITY_META[rule.activity]?.creditedTo ?? "—"}
      </td>
      <td className="px-4 py-3">
        {editing ? (
          <div className="flex items-center gap-1.5">
            <input
              value={pointsInput}
              onChange={(e) => setPointsInput(e.target.value.replace(/[^0-9]/g, ""))}
              inputMode="numeric"
              className="field h-8! w-24! px-2.5! text-[12px]"
              aria-label={`${POINT_ACTIVITY_META[rule.activity].label} points`}
            />
            <button
              type="button"
              disabled={busy || !valid}
              onClick={async () => {
                if (await onUpdate({ points: parsed })) setEditing(false);
              }}
              className="btn-ink h-8! px-2.5! text-[10.5px]!"
              aria-label="Save points"
            >
              <Check className="size-3.5" />
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setPointsInput(String(rule.points));
              }}
              className="btn-ghost h-8! px-2.5! text-[10.5px]!"
              aria-label="Cancel edit"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : (
          <span className="inline-flex items-center gap-1 font-mono font-semibold text-ink">
            <Coins className="size-3 text-iris" />
            {formatPoints(rule.points)}
          </span>
        )}
      </td>
      <td className="px-4 py-3">
        <button
          type="button"
          role="switch"
          aria-checked={rule.enabled}
          aria-label={`${rule.enabled ? "Disable" : "Enable"} ${POINT_SCOPE_META[rule.scope].label} ${POINT_ACTIVITY_META[rule.activity].label} rule`}
          disabled={busy}
          onClick={() => void onUpdate({ enabled: !rule.enabled })}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10.5px] font-semibold transition disabled:opacity-50",
            rule.enabled ? "bg-success/12 text-success-ink" : "bg-ink/[0.06] text-ink-mute",
          )}
        >
          {busy ? <Loader2 className="size-3 animate-spin" /> : null}
          {rule.enabled ? "Enabled" : "Disabled"}
        </button>
      </td>
      <td className="px-4 py-3 text-right">
        <div className="flex justify-end gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setEditing(true);
              setPointsInput(String(rule.points));
            }}
            className="btn-ghost h-8! px-2.5! text-[10.5px]!"
            aria-label="Edit points"
          >
            <Pencil className="size-3" />
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onDelete()}
            className="btn-ghost h-8! px-2.5! text-[10.5px]! text-danger-ink"
            aria-label="Delete rule"
          >
            <Trash2 className="size-3" />
          </button>
        </div>
      </td>
    </tr>
  );
}
