/**
 * Marketplace feedback ("Report an issue"): shared constants, types and
 * validation. Pure (no Cloudflare / Next imports) so the node test runner and
 * client components can load it.
 *
 * Storage layout in the private NFT_BUCKET R2 bucket:
 *   marketplace-feedback/<id>/report.json
 *   marketplace-feedback/<id>/<n>.<ext>      (screenshots, n = 1..MAX_SHOTS)
 * <id> starts with an inverted timestamp so a plain R2 list returns the newest
 * report first.
 */

export const FEEDBACK_PREFIX = "marketplace-feedback/";

export const FEEDBACK_CATEGORIES = ["bug", "listing", "transaction", "display", "suggestion", "other"] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const FEEDBACK_CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  bug: "Something is broken",
  listing: "Listing, offer or buying problem",
  transaction: "Transaction failed",
  display: "Wrong image, name or price",
  suggestion: "Suggestion",
  other: "Something else",
};

export const FEEDBACK_STATUSES = ["new", "reviewing", "resolved", "dismissed"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const MAX_SHOTS = 4;
export const MAX_SHOT_BYTES = 4 * 1024 * 1024;
export const MAX_MESSAGE = 3000;
export const MIN_MESSAGE = 10;

export const SHOT_EXTENSIONS: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

export interface FeedbackShot {
  key: string;
  ext: string;
  size: number;
}

export interface FeedbackReport {
  id: string;
  category: FeedbackCategory;
  message: string;
  contact: string | null;
  wallet: string | null;
  page: string | null;
  userAgent: string | null;
  viewport: string | null;
  shots: FeedbackShot[];
  status: FeedbackStatus;
  adminNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export function isFeedbackId(value: string): boolean {
  return /^\d{13}-[a-f0-9]{8}$/.test(value);
}

export function newFeedbackId(now = Date.now()): string {
  const inverted = String(9_999_999_999_999 - now).padStart(13, "0");
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  const random = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${inverted}-${random}`;
}

export function reportKey(id: string): string {
  return `${FEEDBACK_PREFIX}${id}/report.json`;
}

export function shotKey(id: string, n: number, ext: string): string {
  return `${FEEDBACK_PREFIX}${id}/${n}.${ext}`;
}

/** Detect the real image type from magic bytes (the client-declared type is not trusted). */
export function sniffImageExt(bytes: Uint8Array): string | null {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes.length > 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "gif";
  if (
    bytes.length > 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

/** Trim, strip control characters, cap length. Null when empty or not a string. */
export function clean(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const trimmed = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
  return trimmed ? trimmed.slice(0, max) : null;
}
