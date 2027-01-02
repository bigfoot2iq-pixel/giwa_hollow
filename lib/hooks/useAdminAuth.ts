"use client";

import { useSignedAuth, type SignedAuth, type SignedAuthKind } from "./useSignedAuth";

export type AdminAuth = SignedAuth;

/** The message format must match `verifyAdminSignature` in lib/utils/auth.ts. */
const ADMIN: SignedAuthKind = {
  scope: "admin",
  ttlMs: 5 * 60 * 1000,
  message: (_wallet, timestamp) => `GIWA Raffles Admin\nTimestamp: ${timestamp}`,
};

/** One admin signature, shared by every admin surface for five minutes. */
export function useAdminAuth() {
  const { address, wallet, getAuth } = useSignedAuth(ADMIN);
  return { address, wallet, getAdminAuth: getAuth };
}

export function adminAuthHeaders(auth: AdminAuth): Record<string, string> {
  return {
    "x-admin-wallet": auth.wallet,
    "x-admin-signature": auth.signature,
    "x-admin-timestamp": auth.timestamp,
  };
}
