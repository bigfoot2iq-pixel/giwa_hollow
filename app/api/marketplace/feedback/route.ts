import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { checkRateLimit } from "@/lib/utils/rateLimit";
import { getNftBucket, StorageConfigurationError } from "@/lib/launchpad/storage";
import {
  clean,
  FEEDBACK_CATEGORIES,
  MAX_MESSAGE,
  MAX_SHOT_BYTES,
  MAX_SHOTS,
  MIN_MESSAGE,
  newFeedbackId,
  reportKey,
  shotKey,
  SHOT_EXTENSIONS,
  sniffImageExt,
  type FeedbackCategory,
  type FeedbackReport,
  type FeedbackShot,
} from "@/lib/marketplace/feedback";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
// Whole request body cap: MAX_SHOTS screenshots plus form fields.
const MAX_BODY_BYTES = MAX_SHOTS * MAX_SHOT_BYTES + 64 * 1024;

function fail(error: string, status: number) {
  return NextResponse.json({ error }, { status, headers: NO_STORE });
}

/** Submit a bug report / issue from the marketplace, with optional screenshots. */
export async function POST(request: NextRequest) {
  try {
    const rate = checkRateLimit(request, "marketplace-feedback", { limit: 5, windowMs: 10 * 60_000 });
    if (!rate.ok) return fail("Too many reports. Please wait a few minutes and try again.", 429);

    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > MAX_BODY_BYTES) return fail("Screenshots are too large. Keep each under 4 MB.", 413);

    const form = await request.formData().catch(() => null);
    if (!form) return fail("Could not read the report. Please try again.", 400);

    // Honeypot: pretend success so bots do not retry.
    if (clean(form.get("company_website"), 100)) {
      return NextResponse.json({ success: true, id: null }, { status: 201, headers: NO_STORE });
    }

    const category = String(form.get("category") ?? "") as FeedbackCategory;
    if (!FEEDBACK_CATEGORIES.includes(category)) return fail("Pick what kind of issue this is.", 400);

    const message = clean(form.get("message"), MAX_MESSAGE);
    if (!message || message.length < MIN_MESSAGE) {
      return fail(`Describe the issue in at least ${MIN_MESSAGE} characters.`, 400);
    }

    const walletRaw = clean(form.get("wallet"), 42);
    const wallet = walletRaw && isAddress(walletRaw, { strict: false }) ? walletRaw.toLowerCase() : null;

    const files = form.getAll("screenshots").filter((v): v is File => typeof v !== "string" && v.size > 0);
    if (files.length > MAX_SHOTS) return fail(`Attach at most ${MAX_SHOTS} screenshots.`, 400);

    // Validate every file before writing anything so a bad one leaves no orphans.
    const prepared: { bytes: Uint8Array; ext: string }[] = [];
    for (const file of files) {
      if (file.size > MAX_SHOT_BYTES) return fail(`"${file.name}" is over 4 MB.`, 400);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const ext = sniffImageExt(bytes);
      if (!ext) return fail(`"${file.name}" is not a PNG, JPG, WebP or GIF image.`, 400);
      prepared.push({ bytes, ext });
    }

    const id = newFeedbackId();
    const bucket = await getNftBucket();

    const shots: FeedbackShot[] = [];
    for (const [index, { bytes, ext }] of prepared.entries()) {
      const key = shotKey(id, index + 1, ext);
      await bucket.put(key, bytes, {
        httpMetadata: { contentType: SHOT_EXTENSIONS[ext], cacheControl: "private, no-store" },
      });
      shots.push({ key, ext, size: bytes.byteLength });
    }

    const now = new Date().toISOString();
    const report: FeedbackReport = {
      id,
      category,
      message,
      contact: clean(form.get("contact"), 200),
      wallet,
      page: clean(form.get("page"), 300),
      userAgent: clean(request.headers.get("user-agent"), 300),
      viewport: clean(form.get("viewport"), 40),
      shots,
      status: "new",
      adminNote: null,
      createdAt: now,
      updatedAt: now,
    };
    await bucket.put(reportKey(id), JSON.stringify(report), {
      httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: "no-store" },
    });

    return NextResponse.json({ success: true, id }, { status: 201, headers: NO_STORE });
  } catch (error) {
    if (error instanceof StorageConfigurationError) {
      console.error("[marketplace] feedback storage missing:", error.message);
      return fail("Reports are temporarily unavailable. Please try again later.", 503);
    }
    console.error("Error in POST /api/marketplace/feedback:", error);
    return fail("Could not send your report. Please try again.", 500);
  }
}
