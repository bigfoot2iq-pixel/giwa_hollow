#!/usr/bin/env node
/**
 * Build the static marketplace assets for one collection:
 *
 *   public/marketplace/<slug>/manifest.json   compact trait table for every token
 *   public/marketplace/<slug>/thumbs/<id>.webp  400px WebP thumbnails
 *
 * Why static: on the Cloudflare free plan every Worker invocation counts
 * against a shared daily request cap. Files under `public/` are served as
 * static assets (free, edge-cached, no Worker), so the marketplace grid, the
 * trait filters and rarity all work without a single API route. The original
 * PNGs are ~1.3 MB each on IPFS; a 400px WebP is ~15 KB.
 *
 * Usage (ARIWA):
 *   node scripts/build-marketplace-assets.mjs \
 *     --slug ariwa \
 *     --metadata https://gateway.pinata.cloud/ipfs/<metadataCid>/ \
 *     --start 1 --count 2222
 *
 * Flags:
 *   --suffix .json     appended to `<metadata><id>` (default ".json"; pass "" for none)
 *   --no-thumbs        only write the manifest
 *   --concurrency 8    parallel downloads
 *   --gateways a,b     IPFS gateways to rotate through (default: a built-in list)
 *
 * The run is resumable: existing thumbnails are skipped, and fetched metadata is
 * cached in `scripts/.cache/<slug>-metadata.json` (git-ignored).
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value === undefined || value.startsWith("--") ? "" : value;
}

const slug = arg("slug");
const metadataBase = arg("metadata");
const suffix = arg("suffix", ".json");
const start = Number(arg("start", "1"));
const count = Number(arg("count", "0"));
const concurrency = Number(arg("concurrency", "8"));
const withThumbs = !process.argv.includes("--no-thumbs");
const THUMB_WIDTH = 400;
const THUMB_QUALITY = 74;

if (!slug || !/^[a-z0-9-]+$/.test(slug) || !metadataBase || !count) {
  console.error(
    "Usage: --slug <slug> --metadata <base url> --start <id> --count <n> [--suffix .json] [--no-thumbs]",
  );
  process.exit(1);
}

const OUT_DIR = path.join(ROOT, "public", "marketplace", slug);
const THUMB_DIR = path.join(OUT_DIR, "thumbs");
const CACHE_DIR = path.join(ROOT, "scripts", ".cache");
const CACHE_FILE = path.join(CACHE_DIR, `${slug}-metadata.json`);

// Public gateways rate-limit per IP (429). Rotating across several and
// backing off on 429 keeps a long run moving.
// `--gateways a,b` narrows the rotation to gateways that are answering today
// (the others can sit behind 429s and redirects for a whole run).
const DEFAULT_GATEWAYS = [
  "https://ipfs.filebase.io/ipfs/",
  "https://gateway.pinata.cloud/ipfs/",
  "https://ipfs.io/ipfs/",
  "https://4everland.io/ipfs/",
  "https://dweb.link/ipfs/",
  "https://nftstorage.link/ipfs/",
];
const GATEWAYS = arg("gateways")
  ? arg("gateways")
      .split(",")
      .map((g) => g.trim().replace(/\/?$/, "/"))
      .filter((g) => g.startsWith("https://"))
  : DEFAULT_GATEWAYS;

function ipfsPath(uri) {
  if (uri.startsWith("ipfs://")) return uri.slice("ipfs://".length).replace(/^ipfs\//, "");
  const match = /\/ipfs\/(.+)$/.exec(uri);
  return match ? match[1] : null;
}

function candidates(uri, attempt) {
  const cid = ipfsPath(uri);
  if (!cid) return [uri];
  const rotated = [...GATEWAYS.slice(attempt % GATEWAYS.length), ...GATEWAYS.slice(0, attempt % GATEWAYS.length)];
  return rotated.map((gateway) => gateway + cid);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let rotation = 0;

async function fetchWithFallback(uri, kind, attempts = 12) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const [url] = candidates(uri, rotation++);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(kind === "json" ? 30_000 : 90_000) });
      if (!response.ok) {
        const error = new Error(`${response.status} ${url}`);
        error.status = response.status;
        throw error;
      }
      return kind === "json" ? await response.json() : Buffer.from(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
      const throttled = error?.status === 429;
      await sleep((throttled ? 2500 : 600) * (1 + Math.min(attempt, 4)) + Math.random() * 500);
    }
  }
  throw lastError;
}

async function pool(items, worker) {
  let index = 0;
  let done = 0;
  const failures = [];
  async function run() {
    while (index < items.length) {
      const item = items[index++];
      try {
        await worker(item);
      } catch (error) {
        failures.push({ item, error: String(error?.message ?? error) });
      }
      done += 1;
      if (done % 100 === 0 || done === items.length) {
        console.log(`  ${done}/${items.length}${failures.length ? ` (${failures.length} failed)` : ""}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, run));
  return failures;
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  await mkdir(THUMB_DIR, { recursive: true });
  await mkdir(CACHE_DIR, { recursive: true });

  let cache = {};
  try {
    cache = JSON.parse(await readFile(CACHE_FILE, "utf8"));
  } catch {
    cache = {};
  }

  const ids = Array.from({ length: count }, (_, i) => start + i);
  const missing = ids.filter((id) => !cache[id]);
  console.log(`[${slug}] metadata: ${ids.length - missing.length} cached, ${missing.length} to fetch`);

  let sinceSave = 0;
  const metadataFailures = await pool(missing, async (id) => {
    const json = await fetchWithFallback(`${metadataBase}${id}${suffix}`, "json");
    cache[id] = {
      name: typeof json.name === "string" ? json.name : null,
      image: typeof json.image === "string" ? json.image : null,
      attributes: Array.isArray(json.attributes) ? json.attributes : [],
    };
    sinceSave += 1;
    if (sinceSave >= 100) {
      sinceSave = 0;
      await writeFile(CACHE_FILE, JSON.stringify(cache));
    }
  });
  await writeFile(CACHE_FILE, JSON.stringify(cache));
  if (metadataFailures.length) {
    console.error(`[${slug}] ${metadataFailures.length} metadata fetches failed; re-run to retry.`);
    process.exit(1);
  }

  // ---- Manifest ------------------------------------------------------------
  const traitIndex = new Map(); // type -> { type, values: string[], lookup: Map }
  const order = [];
  const tokens = [];

  for (const id of ids) {
    const entry = cache[id];
    const row = [];
    for (const attribute of entry.attributes) {
      const type = String(attribute?.trait_type ?? "").trim();
      const value = String(attribute?.value ?? "").trim();
      if (!type || !value) continue;
      let trait = traitIndex.get(type);
      if (!trait) {
        trait = { type, values: [], lookup: new Map() };
        traitIndex.set(type, trait);
        order.push(type);
      }
      let valueIndex = trait.lookup.get(value);
      if (valueIndex === undefined) {
        valueIndex = trait.values.length;
        trait.values.push(value);
        trait.lookup.set(value, valueIndex);
      }
      row[order.indexOf(type)] = valueIndex;
    }
    tokens.push(row);
  }

  const width = order.length;
  const manifest = {
    version: 1,
    slug,
    startId: start,
    count,
    // Image source for full-size views; thumbnails are local.
    images: ids.map((id) => cache[id].image),
    names: ids.map((id) => cache[id].name),
    traits: order.map((type) => ({ type, values: traitIndex.get(type).values })),
    // tokens[i][t] = value index of trait t for token (startId + i), -1 if absent
    tokens: tokens.map((row) => Array.from({ length: width }, (_, t) => (row[t] === undefined ? -1 : row[t]))),
  };

  // Names/images usually follow a pattern; keep the manifest small by
  // collapsing them to templates when every token matches.
  const imageTemplate = detectTemplate(manifest.images, ids);
  if (imageTemplate) {
    manifest.imageTemplate = imageTemplate;
    delete manifest.images;
  }
  const nameTemplate = detectTemplate(manifest.names, ids);
  if (nameTemplate) {
    manifest.nameTemplate = nameTemplate;
    delete manifest.names;
  }

  await writeFile(path.join(OUT_DIR, "manifest.json"), JSON.stringify(manifest));
  console.log(`[${slug}] manifest: ${order.length} trait types, ${count} tokens`);

  if (!withThumbs) return;

  // ---- Thumbnails ----------------------------------------------------------
  const todo = [];
  for (const id of ids) {
    if (!(await exists(path.join(THUMB_DIR, `${id}.webp`)))) todo.push(id);
  }
  console.log(`[${slug}] thumbnails: ${ids.length - todo.length} done, ${todo.length} to build`);

  const thumbFailures = await pool(todo, async (id) => {
    const image = cache[id].image;
    if (!image) throw new Error(`token ${id} has no image`);
    const buffer = await fetchWithFallback(image, "binary");
    await sharp(buffer)
      .resize({ width: THUMB_WIDTH, height: THUMB_WIDTH, fit: "cover", withoutEnlargement: true })
      .webp({ quality: THUMB_QUALITY })
      .toFile(path.join(THUMB_DIR, `${id}.webp`));
  });

  if (thumbFailures.length) {
    console.error(`[${slug}] ${thumbFailures.length} thumbnails failed; re-run to retry.`);
    console.error(thumbFailures.slice(0, 10));
    process.exit(1);
  }
  console.log(`[${slug}] done`);
}

function detectTemplate(values, ids) {
  if (!values.length || values.some((value) => typeof value !== "string")) return null;
  const first = values[0];
  const firstId = String(ids[0]);
  const at = first.lastIndexOf(firstId);
  if (at === -1) return null;
  const template = `${first.slice(0, at)}{id}${first.slice(at + firstId.length)}`;
  return values.every((value, i) => value === template.replace("{id}", String(ids[i]))) ? template : null;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
