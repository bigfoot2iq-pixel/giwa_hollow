import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";

// Without an incremental cache OpenNext falls back to a no-op cache, so every
// prerendered page (/profile, /trade, /home, ...) reported
// `x-nextjs-cache: MISS` and was re-rendered by the Worker on every request.
// That pushed requests past the Workers free-plan CPU limit (Error 1102,
// served as 503/504).
//
// - `r2IncrementalCache` stores the build's prerendered pages (uploaded to R2
//   by `opennextjs-cloudflare deploy`) and the `fetch` data cache.
//   `NEXT_INC_CACHE_R2_BUCKET` is bound in wrangler.jsonc.
// - `enableCacheInterception` answers those cached pages (HTML, RSC and
//   segment prefetches) before the Next.js server is loaded, which is what
//   keeps a page view well inside the CPU budget. It must be turned off if
//   Partial Prerendering / `cacheComponents` is ever enabled.
//
// The app has no time-based ISR pages and does not call revalidatePath or
// revalidateTag, so no queue or tag cache is configured.
export default defineCloudflareConfig({
  incrementalCache: r2IncrementalCache,
  enableCacheInterception: true,
});
