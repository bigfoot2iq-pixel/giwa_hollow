/** Finding and preparing a collection's pictures in the admin's browser. */
import { hexToString, keccak256, pad, parseAbi, toHex, type Address, type PublicClient } from "viem";
import { IPFS_GATEWAY, MEDIA_URL } from "@/lib/marketplace/config";
import { parseTokenJson } from "@/lib/marketplace/metadata";
import { mediaCandidates } from "@/lib/media/ipfs";
import { metadataBaseUri } from "./drops";

/** One NFT's metadata in an IPFS folder, and how the folder spells its file names. */
export async function findToken(baseUri: string, id: string) {
  for (const suffix of [".json", ""] as const) {
    for (const url of mediaCandidates(`${baseUri}${id}${suffix}`, MEDIA_URL ?? "/media", IPFS_GATEWAY)) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        if (!response.ok) continue;
        return { suffix, token: parseTokenJson(await response.json()) };
      } catch {
        // Not JSON, or this gateway did not answer: try the next one.
      }
    }
  }
  return null;
}

const METADATA_URI_ABI = parseAbi(["function metadataURI() view returns (string base, string suffix)"]);
/** Where contracts without metadataURI() keep the folder (_baseTokenURI). */
const BASE_URI_SLOT = 13;

/**
 * The metadata folder a deployed collection uses, or null when it has none.
 * tokenURI only answers for minted NFTs, so the first contracts, which have no
 * getter for the folder, are read from their storage.
 */
export async function readArtFolder(client: PublicClient, address: Address): Promise<string | null> {
  try {
    const [base] = await client.readContract({ address, abi: METADATA_URI_ABI, functionName: "metadataURI" });
    return metadataBaseUri(base);
  } catch {
    const read = async (slot: bigint) => (await client.getStorageAt({ address, slot: toHex(slot) })) ?? pad("0x0");
    const head = BigInt(await read(BigInt(BASE_URI_SLOT)));
    // An IPFS folder never fits in one slot: an odd head is twice the length, plus one.
    const length = Number(head >> 1n);
    if (!(head & 1n) || length > 500) return null;
    const first = BigInt(keccak256(pad(toHex(BASE_URI_SLOT))));
    const words = await Promise.all(Array.from({ length: Math.ceil(length / 32) }, (_, i) => read(first + BigInt(i))));
    const bytes = words.map((word) => word.slice(2)).join("").slice(0, length * 2);
    return metadataBaseUri(hexToString(`0x${bytes}`));
  }
}

/** Twice the size the artwork frame is drawn at, for sharp screens. */
const ARTWORK_WIDTH = 1200;

/** A smaller WebP of a picture from disk. GIFs stay as they are, to keep moving. */
export async function shrinkPicture(file: File): Promise<Blob> {
  if (file.type === "image/gif") return file;
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error("That file is not a picture this browser can open.");
  });
  const scale = Math.min(1, ARTWORK_WIDTH / Math.min(picture.width, picture.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(picture.width * scale);
  canvas.height = Math.round(picture.height * scale);
  canvas.getContext("2d")?.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  const small = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
  return small && small.size < file.size ? small : file;
}
