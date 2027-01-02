/** The platform's share of paid mints, in basis points as the contract stores it. */
export const MAX_FEE_BPS = 1_000;

/** Off means zero, whatever is in the box. */
export interface FeeValue {
  on: boolean;
  percent: string;
}
/** What every new collection starts with. The admin can change it per collection. */
export const DEFAULT_FEE: FeeValue = { on: true, percent: "10" };
/** Turning it back on starts from the default. */
const NO_FEE: FeeValue = { ...DEFAULT_FEE, on: false };

export const feeOf = (bps: number): FeeValue => (bps ? { on: true, percent: String(bps / 100) } : NO_FEE);

/** Null when the percentage is missing, too precise or above the limit. */
export function feeBps({ on, percent }: FeeValue): number | null {
  if (!on) return 0;
  const value = percent.trim();
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(value)) return null;
  const bps = Math.round(Number(value) * 100);
  return bps > 0 && bps <= MAX_FEE_BPS ? bps : null;
}
export const FEE_ERROR = `Enter a fee between 0.01% and ${MAX_FEE_BPS / 100}%, or turn it off.`;
