/**
 * Allowlists for the OG and waitlist phases.
 *
 * LaunchpadCollection.sol stores one Merkle root per gated phase. The admin's
 * browser builds the tree and uploads every wallet's proof, so the server only
 * ever looks one up: hashing a large list would not fit the Worker CPU limit.
 *
 * Pure (no `@/` imports) so the node test runner can load it directly.
 */
import { concat, encodeAbiParameters, isAddress, keccak256, type Address, type Hex } from "viem";

/** Keeps a list well inside D1's daily write allowance. */
export const MAX_ALLOWLIST_WALLETS = 20_000;
/** Rows per upload request. */
export const ALLOWLIST_CHUNK = 500;

export interface ParsedWallets {
  /** Unique, lower case, sorted. */
  wallets: Address[];
  invalid: string[];
  duplicates: number;
}

/** Wallets separated by new lines, spaces, commas or semicolons. */
export function parseWalletList(text: string): ParsedWallets {
  const seen = new Set<Address>();
  const invalid: string[] = [];
  let duplicates = 0;
  for (const raw of text.split(/[\s,;"']+/)) {
    if (!raw) continue;
    if (!isAddress(raw, { strict: false })) {
      invalid.push(raw);
      continue;
    }
    const wallet = raw.toLowerCase() as Address;
    if (seen.has(wallet)) duplicates += 1;
    else seen.add(wallet);
  }
  return { wallets: [...seen].sort(), invalid, duplicates };
}

export function allowlistLeaf(wallet: Address): Hex {
  return keccak256(keccak256(encodeAbiParameters([{ type: "address" }], [wallet])));
}

function hashPair(a: Hex, b: Hex): Hex {
  return keccak256(a < b ? concat([a, b]) : concat([b, a]));
}

export interface Allowlist {
  root: Hex;
  proofs: { wallet: Address; proof: Hex[] }[];
}

/** Sorted-pair tree, as OpenZeppelin's MerkleProof expects. */
export function buildAllowlist(wallets: readonly Address[]): Allowlist {
  if (!wallets.length) throw new Error("The allowlist is empty.");
  const levels: Hex[][] = [wallets.map(allowlistLeaf)];
  while (levels[levels.length - 1].length > 1) {
    const level = levels[levels.length - 1];
    const next: Hex[] = [];
    for (let i = 0; i < level.length; i += 2) {
      // A node without a sibling moves up unchanged.
      next.push(i + 1 < level.length ? hashPair(level[i], level[i + 1]) : level[i]);
    }
    levels.push(next);
  }
  const proofs = wallets.map((wallet, position) => {
    const proof: Hex[] = [];
    let index = position;
    for (const level of levels.slice(0, -1)) {
      const sibling = level[index ^ 1];
      if (sibling) proof.push(sibling);
      index >>= 1;
    }
    return { wallet, proof };
  });
  return { root: levels[levels.length - 1][0], proofs };
}

/** Proofs are stored as their hashes joined together, without `0x`. */
export const encodeProof = (proof: readonly Hex[]): string => proof.map((hash) => hash.slice(2)).join("");
export const decodeProof = (stored: string): Hex[] =>
  (stored.match(/.{64}/g) ?? []).map((hash) => `0x${hash}` as Hex);
