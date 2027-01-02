/**
 * The phase schedule of a LaunchpadCollection: reading it for the mint pages
 * and building it from the admin form.
 *
 * Phases are back to back. Only the first has a stored start; every other phase
 * starts when the one before it ends.
 *
 * Pure (no `@/` imports) so the node test runner can load it directly.
 */
import { format } from "date-fns";
import { parseUnits, zeroHash, type Address, type Hex } from "viem";
import { MAX_ALLOWLIST_WALLETS, buildAllowlist, parseWalletList, type Allowlist } from "./allowlist.ts";

/** Matches the contract's `Kind` enum. */
export const PHASE_KINDS = [0, 1, 2] as const;
export type PhaseKind = (typeof PHASE_KINDS)[number];
export const PUBLIC_PHASE: PhaseKind = 2;
export const PHASE_LABELS: Record<PhaseKind, string> = { 0: "OG", 1: "Waitlist", 2: "Public" };

export interface ChainPhase {
  kind: number;
  endTime: bigint;
  maxPerWallet: number;
  price: bigint;
  merkleRoot: Hex;
}

/** `launchInfo()` as viem decodes it. */
export interface LaunchInfo {
  name: string;
  symbol: string;
  owner: Address;
  maxSupply: bigint;
  totalMinted: bigint;
  paymentToken: Address;
  startTime: bigint;
  phases: readonly ChainPhase[];
}

export interface DropPhase {
  kind: PhaseKind;
  /** Unix seconds. */
  startsAt: number;
  endsAt: number;
  /** 0 = no limit. */
  maxPerWallet: number;
  price: bigint;
  merkleRoot: Hex;
}

export function toDropPhases(info: Pick<LaunchInfo, "startTime" | "phases">): DropPhase[] {
  let startsAt = Number(info.startTime);
  return info.phases.map((phase) => {
    const endsAt = Number(phase.endTime);
    const result = {
      kind: phase.kind as PhaseKind,
      startsAt,
      endsAt,
      maxPerWallet: phase.maxPerWallet,
      price: phase.price,
      merkleRoot: phase.merkleRoot,
    };
    startsAt = endsAt;
    return result;
  });
}

export type DropState =
  /** No phases yet: the admin can add them after the contract is deployed. */
  | { status: "unscheduled" }
  | { status: "upcoming"; phase: DropPhase }
  | { status: "live"; phase: DropPhase; next?: DropPhase }
  | { status: "soldout" }
  | { status: "ended" };

export function dropState(info: Pick<LaunchInfo, "startTime" | "phases" | "maxSupply" | "totalMinted">, now: number): DropState {
  if (info.totalMinted >= info.maxSupply) return { status: "soldout" };
  const phases = toDropPhases(info);
  if (!phases.length) return { status: "unscheduled" };
  const index = phases.findIndex((phase) => now < phase.endsAt);
  if (index === -1) return { status: "ended" };
  const phase = phases[index];
  return now < phase.startsAt ? { status: "upcoming", phase } : { status: "live", phase, next: phases[index + 1] };
}

/* ---- Admin form ---- */

export interface PhaseForm {
  enabled: boolean;
  /** `datetime-local` value in the admin's own time zone. */
  endsAt: string;
  price: string;
  limit: string;
  wallets: string;
}

export interface ScheduleForm {
  startsAt: string;
  phases: Record<PhaseKind, PhaseForm>;
}

export interface BuiltSchedule {
  startTime: bigint;
  phases: ChainPhase[];
  allowlists: Allowlist[];
}

/** Between unix seconds and the `datetime-local` values of the form. */
export const unixSeconds = (local: string): number => Math.floor(new Date(local).getTime() / 1000);
export const toLocal = (unix: number): string => format(new Date(unix * 1000), "yyyy-MM-dd'T'HH:mm");
const MAX_UINT32 = 2 ** 32 - 1;

/**
 * Move the start. When it passes the first phase's end, every end moves along by
 * the same amount, so the phases keep their lengths instead of ending too early.
 */
export function moveStart(form: ScheduleForm, startsAt: string): ScheduleForm {
  const first = PHASE_KINDS.find((kind) => form.phases[kind].enabled);
  const shift = unixSeconds(startsAt) - unixSeconds(form.startsAt);
  if (first === undefined || !(shift > 0) || !(unixSeconds(form.phases[first].endsAt) <= unixSeconds(startsAt))) {
    return { ...form, startsAt };
  }
  const move = (phase: PhaseForm): PhaseForm => {
    const endsAt = unixSeconds(phase.endsAt);
    return Number.isFinite(endsAt) ? { ...phase, endsAt: toLocal(endsAt + shift) } : phase;
  };
  return { startsAt, phases: { 0: move(form.phases[0]), 1: move(form.phases[1]), 2: move(form.phases[2]) } };
}

/**
 * Contract arguments for the form, or the first problem in plain words. With
 * every phase off the schedule is empty, which leaves the mint closed.
 */
export function buildSchedule(form: ScheduleForm, decimals: number, now: number): BuiltSchedule | { error: string } {
  if (!PHASE_KINDS.some((kind) => form.phases[kind].enabled)) return { startTime: 0n, phases: [], allowlists: [] };

  const startTime = unixSeconds(form.startsAt);
  if (!Number.isFinite(startTime)) return { error: "Pick when the first phase starts." };

  const phases: ChainPhase[] = [];
  const allowlists: Allowlist[] = [];
  let opensAt = startTime;
  for (const kind of PHASE_KINDS) {
    const phase = form.phases[kind];
    if (!phase.enabled) continue;
    const label = PHASE_LABELS[kind];

    const endTime = unixSeconds(phase.endsAt);
    if (!Number.isFinite(endTime)) return { error: `Pick when the ${label} phase ends.` };
    if (endTime <= opensAt) return { error: `The ${label} phase must end after it starts.` };

    const price = phase.price.trim();
    if (!/^\d+(\.\d+)?$/.test(price) || (price.split(".")[1]?.length ?? 0) > decimals) {
      return { error: `Enter a valid ${label} price (0 for a free mint).` };
    }
    const units = parseUnits(price, decimals);
    if (units >= 2n ** 128n) return { error: `The ${label} price is too high.` };

    const isPublic = kind === PUBLIC_PHASE;
    const limit = isPublic && !phase.limit.trim() ? 0 : Number(phase.limit.trim() || NaN);
    if (!Number.isInteger(limit) || limit < (isPublic ? 0 : 1) || limit > MAX_UINT32) {
      return { error: `Enter how many NFTs each wallet can mint in the ${label} phase.` };
    }

    let merkleRoot: Hex = zeroHash;
    if (!isPublic) {
      const { wallets, invalid } = parseWalletList(phase.wallets);
      if (invalid.length) {
        return { error: `${invalid.length} ${label} ${invalid.length === 1 ? "entry is not a wallet address" : "entries are not wallet addresses"}: ${invalid[0]}` };
      }
      if (!wallets.length) return { error: `Add at least one wallet to the ${label} list.` };
      if (wallets.length > MAX_ALLOWLIST_WALLETS) {
        return { error: `The ${label} list can hold up to ${MAX_ALLOWLIST_WALLETS.toLocaleString("en-US")} wallets.` };
      }
      const list = buildAllowlist(wallets);
      merkleRoot = list.root;
      allowlists.push(list);
    }

    phases.push({ kind, endTime: BigInt(endTime), maxPerWallet: limit, price: units, merkleRoot });
    opensAt = endTime;
  }

  if (opensAt <= now) return { error: "The last phase has already ended. Pick a later end time." };
  return { startTime: BigInt(startTime), phases, allowlists };
}
