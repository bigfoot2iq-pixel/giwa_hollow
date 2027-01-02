/**
 * Collections that creators fill in themselves. The admin gives a wallet access,
 * its owner signs in and submits the form, and the admin reviews and deploys it.
 *
 * Pure (no `@/` imports) so tests can load it.
 */
import { zeroAddress, type Address } from "viem";
import { slugify } from "../marketplace/metadata.ts";
import { GALLERY_KEYS } from "./drops.ts";
import { PHASE_KINDS, toLocal, unixSeconds, type PhaseForm, type PhaseKind, type ScheduleForm } from "./schedule.ts";

export const SUBMISSIONS_TABLE = "launchpad_submissions";

/** The admin's time to review. A mint cannot start sooner after submitting. */
export const REVIEW_HOURS = 12;
const REVIEW_SECONDS = REVIEW_HOURS * 3600;

/** Both lists together, so the form always fits in one D1 row. */
export const MAX_SUBMITTED_WALLETS = 10_000;

export const CREATOR_SESSION_MS = 60 * 60 * 1000;
export const creatorSignInMessage = (wallet: string, timestamp: string): string =>
  `ARIWA Launchpad: sign in to submit your collection\nWallet: ${wallet.toLowerCase()}\nTimestamp: ${timestamp}`;

/** invited: not filled in yet. changes: sent back by the admin with a note. */
export type SubmissionStatus = "invited" | "submitted" | "changes" | "launched";

/** What the admin did that the creator has not seen. Their own submitting is not news. */
export const unseenUpdates = (rows: { status: SubmissionStatus; seen_status: string | null }[]): SubmissionStatus[] =>
  rows.flatMap((row) => (row.status !== "submitted" && row.status !== row.seen_status ? [row.status] : []));

export const DETAIL_KEYS = ["name", "symbol", "slug", "description", "image_url", "banner_url", ...GALLERY_KEYS, "website_url", "x_url", "discord_url", "telegram_url"] as const;
export type DetailValues = Record<(typeof DETAIL_KEYS)[number], string | null>;

/**
 * The schedule with times as unix seconds: the creator and the admin are often
 * in different time zones, and the form's own values are local times.
 */
export interface StoredSchedule {
  startsAt: number | null;
  phases: Record<PhaseKind, Omit<PhaseForm, "endsAt"> & { endsAt: number | null }>;
}

export interface SubmissionForm {
  details: DetailValues;
  supply: string;
  payment: Address;
  art: { folder: string; suffix: ".json" | "" };
  schedule: StoredSchedule;
}

/** Without the form, as the admin's list shows it. */
export interface SubmissionSummary {
  id: string;
  wallet: Address;
  request_id: string | null;
  collection_id: string | null;
  status: SubmissionStatus;
  name: string | null;
  live_at: string | null;
  submitted_at: string | null;
  admin_note: string | null;
  created_at: string;
}
export interface Submission extends SubmissionSummary {
  form: SubmissionForm | null;
}
export const SUMMARY_COLUMNS = "id, wallet, request_id, collection_id, status, name, live_at, submitted_at, admin_note, created_at";

/** The first start time a creator can pick, on a round five minutes. */
export const earliestStart = (now: number): number => Math.ceil((now + REVIEW_SECONDS) / 300) * 300;

/** When minting opens, or null while no phase is on. */
export const liveTime = (schedule: StoredSchedule): number | null =>
  PHASE_KINDS.some((kind) => schedule.phases[kind].enabled) ? schedule.startsAt : null;

export function liveTimeError(schedule: StoredSchedule, now: number): string | null {
  if (!PHASE_KINDS.some((kind) => schedule.phases[kind].enabled)) return null;
  if (schedule.startsAt === null) return "Pick when minting starts.";
  return schedule.startsAt < now + REVIEW_SECONDS
    ? `Minting can start ${REVIEW_HOURS} hours from now at the earliest, so we have time to review. Pick a later start.`
    : null;
}

const mapPhases = <A, B>(phases: Record<PhaseKind, A>, map: (phase: A, kind: PhaseKind) => B): Record<PhaseKind, B> => ({
  0: map(phases[0], 0),
  1: map(phases[1], 1),
  2: map(phases[2], 2),
});

const toUnix = (local: string): number | null => {
  const seconds = unixSeconds(local);
  return Number.isFinite(seconds) ? seconds : null;
};

export function storeSchedule(form: ScheduleForm): StoredSchedule {
  return {
    startsAt: toUnix(form.startsAt),
    phases: mapPhases(form.phases, (phase) => ({
      ...phase,
      endsAt: toUnix(phase.endsAt),
      wallets: phase.enabled ? phase.wallets : "",
    })),
  };
}

/** Back to the viewer's local times; `defaults` fills the ones nobody picked. */
export function openSchedule(stored: StoredSchedule, defaults: ScheduleForm): ScheduleForm {
  return {
    startsAt: stored.startsAt === null ? defaults.startsAt : toLocal(stored.startsAt),
    phases: mapPhases(stored.phases, (phase, kind) => ({
      ...phase,
      endsAt: phase.endsAt === null ? defaults.phases[kind].endsAt : toLocal(phase.endsAt),
    })),
  };
}

/** The answers already given in a public request, so nobody types them twice. */
export function formFromRequest(request: {
  collection_name: string;
  symbol: string;
  description: string;
  supply: number;
  mint_price: string;
  launch_date: string;
  artwork_url: string | null;
  website_url: string | null;
  x_url: string | null;
  discord_url: string | null;
}): SubmissionForm {
  const start = Math.floor(Date.parse(request.launch_date) / 1000);
  const after = (hours: number) => (Number.isFinite(start) ? start + hours * 3600 : null);
  // Off, but ending after the requested launch, so turning one on just works.
  const off = (hours: number) => ({ enabled: false, endsAt: after(hours), price: "", limit: "1", wallets: "" });
  return {
    details: {
      name: request.collection_name.slice(0, 80),
      symbol: request.symbol,
      slug: slugify(request.collection_name),
      description: request.description,
      image_url: request.artwork_url,
      banner_url: null,
      gallery_1_url: null,
      gallery_2_url: null,
      gallery_3_url: null,
      gallery_4_url: null,
      website_url: request.website_url,
      x_url: request.x_url,
      discord_url: request.discord_url,
      telegram_url: null,
    },
    supply: String(request.supply),
    payment: zeroAddress,
    art: { folder: "", suffix: ".json" },
    schedule: {
      startsAt: Number.isFinite(start) ? start : null,
      phases: {
        0: off(2),
        1: off(4),
        2: {
          enabled: true,
          endsAt: after(24),
          // The request form also takes ".5" and "5.".
          price: request.mint_price.replace(/^\./, "0.").replace(/\.$/, ""),
          limit: "",
          wallets: "",
        },
      },
    },
  };
}
