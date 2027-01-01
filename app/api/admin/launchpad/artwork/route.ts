import { NextRequest, NextResponse } from "next/server";
import { jsonError, requireAdmin } from "@/lib/launchpad/api-auth";
import { MAX_ARTWORK_BYTES } from "@/lib/launchpad/drops";
import { MEDIA_URL } from "@/lib/marketplace/config";
import { getMediaBucket } from "@/lib/media/bucket";
import { sniffMedia } from "@/lib/media/ipfs";

export const dynamic = "force-dynamic";

/** Store one picture from the admin's computer (the raw request body) and return its public URL. */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;

  const tooLarge = () => jsonError("The picture is too large. Keep it under 8 MB.", 413);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_ARTWORK_BYTES) return tooLarge();
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_ARTWORK_BYTES) return tooLarge();

  // From the bytes, not the declared type: the bucket is public.
  const type = sniffMedia(new Uint8Array(bytes));
  if (!type?.startsWith("image/")) return jsonError("Pick a PNG, JPG, WebP, GIF or AVIF picture.", 415);

  try {
    if (!MEDIA_URL) throw new Error("NEXT_PUBLIC_MEDIA_URL is not set");
    const key = `launchpad/${crypto.randomUUID()}.${type.slice("image/".length)}`;
    const bucket = await getMediaBucket();
    await bucket.put(key, bytes, {
      httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" },
    });
    return NextResponse.json({ url: `${MEDIA_URL}/${key}` }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Could not store launchpad artwork:", error);
    return jsonError("Could not upload the picture. Please try again.", 500);
  }
}
