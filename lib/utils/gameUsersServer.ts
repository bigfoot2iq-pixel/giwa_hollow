import { getAddress, isAddress } from "viem";
import type { DbClient } from "@/lib/db/client";
import type { TheAriwaUser } from "@/lib/db/types";

/**
 * Server-only helpers for `litvm_raffle_game_users`.
 *
 * Wallet addresses were historically stored with whatever case the row was
 * created with (the wagmi checksummed form). Database operations compare
 * `wallet_address = <arg>` case-sensitively, so the rule is:
 *   - resolve rows case-insensitively with `findGameUser`,
 *   - hand the *stored* `wallet_address` back to those operations,
 *   - create new rows with the checksummed form.
 */

export function walletCandidates(wallet: string): string[] {
  const candidates = new Set<string>([wallet, wallet.toLowerCase()]);
  if (isAddress(wallet)) candidates.add(getAddress(wallet));
  return [...candidates];
}

export async function findGameUser(
  db: DbClient,
  wallet: string
): Promise<TheAriwaUser | null> {
  const { data, error } = await db
    .from("litvm_raffle_game_users")
    .select("*")
    .in("wallet_address", walletCandidates(wallet))
    .order("created_at", { ascending: true })
    .limit(1);

  if (error) throw error;
  return (data?.[0] as TheAriwaUser) ?? null;
}

/**
 * Resolve a wallet's profile, creating the row if it does not exist yet.
 */
export async function ensureGameUser(
  db: DbClient,
  wallet: string
): Promise<TheAriwaUser> {
  const existing = await findGameUser(db, wallet);
  if (existing) return existing;

  const { data, error } = await db.rpc("upsert_litvm_raffle_game_user", {
    wallet: getAddress(wallet),
    wallet_type: "evm",
  });

  if (error) throw error;
  return data as TheAriwaUser;
}
