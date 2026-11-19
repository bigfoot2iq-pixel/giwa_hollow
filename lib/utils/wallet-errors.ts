/**
 * Wallet / viem error helpers.
 *
 * Wallets report EIP-1193 failures with a numeric `code`, but viem wraps those
 * errors several layers deep (`cause`, `error`, `data`). These helpers walk the
 * chain so the trade UI can tell an expired session apart from a user rejection,
 * a wrong network, or a contract revert.
 */

type UnknownRecord = Record<string, unknown>;

const NESTED_KEYS = ["cause", "error", "data", "originalError"] as const;
const TEXT_KEYS = ["shortMessage", "message", "details", "reason"] as const;
const MAX_DEPTH = 6;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null;
}

/** EIP-1193 error code, walking viem's nested `cause` chain. */
export function getWalletErrorCode(
  error: unknown,
  depth = 0,
  seen = new Set<unknown>(),
): number | undefined {
  if (!isRecord(error) || depth > MAX_DEPTH || seen.has(error)) return undefined;
  seen.add(error);

  const raw = error.code;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && /^-?\d+$/.test(raw)) return Number(raw);

  for (const key of NESTED_KEYS) {
    const code = getWalletErrorCode(error[key], depth + 1, seen);
    if (code !== undefined) return code;
  }

  return undefined;
}

/** Every readable message in the error chain, deduplicated. */
export function getWalletErrorText(
  error: unknown,
  depth = 0,
  seen = new Set<unknown>(),
): string {
  if (typeof error === "string") return error.trim();
  if (!isRecord(error) || depth > MAX_DEPTH || seen.has(error)) return "";
  seen.add(error);

  const parts: string[] = [];
  const name = typeof error.name === "string" ? error.name.trim() : "";
  if (name) parts.push(name);

  for (const key of TEXT_KEYS) {
    const value = error[key];
    if (typeof value === "string" && value.trim()) parts.push(value.trim());
  }

  for (const key of NESTED_KEYS) {
    const nested = getWalletErrorText(error[key], depth + 1, seen);
    if (nested) parts.push(nested);
  }

  return Array.from(new Set(parts)).join(" ");
}

/** The most useful single line to show when no friendlier mapping applies. */
export function getWalletErrorSummary(error: unknown): string {
  if (typeof error === "string") return error.trim();
  if (!isRecord(error)) return "";

  for (const key of TEXT_KEYS) {
    const value = error[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }

  const nested = getWalletErrorSummary(error.cause);
  if (nested) return nested;

  return "";
}

/** The user dismissed the wallet prompt (EIP-1193 4001). */
export function isUserRejection(error: unknown): boolean {
  const code = getWalletErrorCode(error);
  if (code === 4001) return true;
  return /user rejected|user denied|rejected the request|user cancell?ed|UserRejectedRequestError|UserDeniedMessageSignatureError/i.test(
    getWalletErrorText(error),
  );
}

/**
 * The wallet did not authorize the active account/method (EIP-1193 4100).
 * Common after a WalletConnect or MetaMask SDK session goes stale, the wallet
 * switches accounts behind the page's back, or a mobile wallet restores a
 * session without its permissions.
 *
 * Deliberately narrow: a bare "unauthorized" also appears in RPC HTTP 401s and
 * OpenZeppelin's `OwnableUnauthorizedAccount`, neither of which a reconnect
 * fixes.
 */
export function isUnauthorizedWalletError(error: unknown): boolean {
  if (isUserRejection(error)) return false;
  const code = getWalletErrorCode(error);
  if (code === 4100) return true;
  return /not been authorized|not authorized by the user|UnauthorizedProviderError|must call 'eth_requestAccounts'/i.test(
    getWalletErrorText(error),
  );
}

/** The wallet does not know the chain at all (EIP-1193 4902). */
export function isUnknownChainError(error: unknown): boolean {
  const code = getWalletErrorCode(error);
  if (code === 4902) return true;
  return /unrecognized chain|unknown chain|chain .*not added|ChainNotConfigured/i.test(
    getWalletErrorText(error),
  );
}

/** The wallet is on another chain, or does not know the trade chain. */
export function isChainMismatchError(error: unknown): boolean {
  if (isUnknownChainError(error)) return true;
  return /ChainMismatch|chain mismatch|wrong network|does not match the target chain/i.test(
    getWalletErrorText(error),
  );
}

/** The wallet/provider lost its connection (EIP-1193 4900/4901). */
export function isDisconnectedWalletError(error: unknown): boolean {
  const code = getWalletErrorCode(error);
  if (code === 4900 || code === 4901) return true;
  return /ConnectorNotConnectedError|ProviderDisconnectedError/i.test(
    getWalletErrorText(error),
  );
}

export function isWalletBusyError(error: unknown): boolean {
  const code = getWalletErrorCode(error);
  if (code === -32002) return true;
  return /request already pending|already pending/i.test(getWalletErrorText(error));
}

/**
 * Compare the wallet's live `eth_accounts` with the address the page trades
 * from.
 *
 * - `ok`: the wallet still exposes the account.
 * - `switched`: the wallet moved to another account without the page hearing
 *   about it (common in mobile in-app browsers). Sending from the old address
 *   is exactly what produces a 4100.
 * - `locked`: the wallet exposes no account — locked, or the site was
 *   disconnected from inside the wallet.
 * - `unknown`: the live read was unavailable; let the write decide.
 */
export type LiveAccountState =
  | { status: "ok" }
  | { status: "switched"; accounts: string[] }
  | { status: "locked" }
  | { status: "unknown" };

export function classifyLiveAccounts(
  liveAccounts: readonly unknown[] | undefined,
  address: string,
): LiveAccountState {
  if (liveAccounts === undefined) return { status: "unknown" };

  const accounts = liveAccounts.filter(
    (value): value is string =>
      typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value),
  );
  if (accounts.length === 0) return { status: "locked" };

  const target = address.toLowerCase();
  if (accounts.some((account) => account.toLowerCase() === target)) {
    return { status: "ok" };
  }
  return { status: "switched", accounts };
}

/** Parse an `eth_chainId` response ("0x164ce" or 91342). */
export function parseChainIdResponse(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) return raw;
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  const parsed = /^0x[0-9a-f]+$/i.test(value)
    ? Number.parseInt(value, 16)
    : /^\d+$/.test(value)
      ? Number.parseInt(value, 10)
      : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Trader-facing copy for an AriwaSwapPool / ARIWA revert, or undefined when
 * the error is not a recognised contract revert. Wallets often wrap reverts in
 * a generic -32603, so this is checked before any wallet-code heuristics.
 */
export function getContractRevertMessage(error: unknown): string | undefined {
  const text = getWalletErrorText(error);

  if (/slippage exceeded/i.test(text)) {
    return "The pool price moved before your trade landed. Try again, or raise Max slippage under Details.";
  }
  if (/pool not seeded/i.test(text)) {
    return "The pool has no liquidity yet.";
  }
  if (/amount too small/i.test(text)) {
    return "That amount is too small to swap.";
  }
  if (/insufficient token liquidity/i.test(text)) {
    return "The pool is low on ARIWA right now. Try a smaller amount.";
  }
  if (/insufficient eth liquidity/i.test(text)) {
    return "The pool is low on ETH right now. Try a smaller amount.";
  }
  if (/EnforcedPause|\bpaused\b/i.test(text)) {
    return "Trading is paused by the pool owner.";
  }
  if (/insufficient allowance|InsufficientAllowance/i.test(text)) {
    return "Approve ARIWA before selling.";
  }
  if (/ERC20InsufficientBalance|transfer amount exceeds balance/i.test(text)) {
    return "You don't have enough ARIWA for that sale.";
  }
  if (/insufficient funds/i.test(text)) {
    return "Not enough ETH to cover the amount and gas.";
  }

  return undefined;
}

/**
 * Turn any trade/wallet error into copy a trader can act on.
 * Contract reverts are matched by their revert strings first, then wallet
 * errors by EIP-1193 code and message.
 */
export function describeTradeError(error: unknown): string {
  if (isUserRejection(error)) {
    return "You cancelled the request in your wallet.";
  }

  const revert = getContractRevertMessage(error);
  if (revert) return revert;

  const code = getWalletErrorCode(error);
  const text = getWalletErrorText(error);

  if (isUnauthorizedWalletError(error)) {
    return "Your wallet didn't authorize this account. Reconnect and try again.";
  }
  if (isUnknownChainError(error)) {
    return "Add GIWA Sepolia to your wallet, then try again.";
  }
  if (isChainMismatchError(error)) {
    return "Your wallet is on a different network. Switch to GIWA Sepolia and try again.";
  }
  if (isDisconnectedWalletError(error)) {
    return "Your wallet lost its connection. Reconnect and try again.";
  }
  if (isWalletBusyError(error)) {
    return "Your wallet already has a pending request. Open it and finish that request first.";
  }
  if (/ConnectorAccountNotFoundError|account .*not found/i.test(text)) {
    return "Your wallet no longer exposes this account. Reconnect and try again.";
  }
  if (code === -32603 || /internal json-rpc error/i.test(text)) {
    return "Your wallet could not submit the trade. Try again or reconnect.";
  }

  const summary = getWalletErrorSummary(error);
  return summary || "Something went wrong.";
}
