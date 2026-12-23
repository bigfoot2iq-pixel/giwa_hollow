import { getCloudflareContext } from "@opennextjs/cloudflare";

export interface PublicBucket {
  put(
    key: string,
    value: ArrayBuffer,
    options: { httpMetadata: { contentType: string; cacheControl: string } }
  ): Promise<unknown>;
  delete(key: string): Promise<void>;
}

/** The public media bucket, served at NEXT_PUBLIC_MEDIA_URL. */
export async function getMediaBucket(): Promise<PublicBucket> {
  const { env } = await getCloudflareContext({ async: true });
  const bucket = (env as unknown as { MEDIA_BUCKET?: PublicBucket }).MEDIA_BUCKET;
  if (!bucket) throw new Error("MEDIA_BUCKET is not configured. Add the R2 binding to wrangler.jsonc and redeploy.");
  return bucket;
}
