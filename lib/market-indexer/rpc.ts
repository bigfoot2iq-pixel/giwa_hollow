/** Minimal JSON-RPC client plus the few contract reads the indexer makes. */
import type { ListingRow, OfferRow } from "../marketplace/snapshot.ts";
import { word, wordAddress, wordNumber, wordUint } from "./decode.ts";

export interface RpcCall {
  method: string;
  params: unknown[];
}
export interface RpcResult {
  result?: unknown;
  error?: { message?: string };
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 10_000;
/** Workers share outgoing addresses, so public RPCs often answer 429 for a moment. */
const RATE_LIMIT_WAITS_MS = [700, 1_800];

export class Rpc {
  private readonly fetcher: Fetch;
  private readonly url: string;

  constructor(fetcher: Fetch, url: string) {
    this.fetcher = fetcher;
    this.url = url;
  }

  /** Several calls in one HTTP request, answered in order. */
  async batch(calls: RpcCall[]): Promise<RpcResult[]> {
    const payload = calls.map((call, id) => ({ jsonrpc: "2.0", id, ...call }));
    // Some providers reject a batch of one.
    const request = JSON.stringify(payload.length === 1 ? payload[0] : payload);
    const send = () =>
      this.fetcher(this.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: request,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    let response = await send();
    for (const wait of RATE_LIMIT_WAITS_MS) {
      if (response.status !== 429) break;
      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, wait));
      response = await send();
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`RPC ${response.status}`);
    }
    const body = (await response.json()) as (RpcResult & { id?: number }) | (RpcResult & { id?: number })[];
    const answers = Array.isArray(body) ? body : [body];
    if (answers.length !== calls.length) throw new Error(answers[0]?.error?.message ?? "RPC batch incomplete");
    return calls.length === 1 ? answers : answers.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  }

  async call(method: string, params: unknown[]): Promise<unknown> {
    const [answer] = await this.batch([{ method, params }]);
    if (answer.error || answer.result === undefined || answer.result === null) {
      throw new Error(`${method}: ${answer.error?.message ?? "no result"}`);
    }
    return answer.result;
  }
}

export const hex = (n: number) => `0x${n.toString(16)}`;
const pad = (value: string) => value.replace(/^0x/, "").padStart(64, "0");
const uint = (value: string | number) => pad(BigInt(value).toString(16));

export const CALLS = {
  totalSupply: "0x18160ddd",
  salesCount: (collection: string) => `0xdbff57c1${pad(collection)}`,
  getListings: (ids: readonly string[]) => `0x0373c0bf${uint(32)}${uint(ids.length)}${ids.map(uint).join("")}`,
  collectionListings: (c: string, offset: number, limit: number) => `0x68932f1c${pad(c)}${uint(offset)}${uint(limit)}`,
  collectionOffers: (c: string, offset: number, limit: number) => `0xf14202f9${pad(c)}${uint(offset)}${uint(limit)}`,
};

export const ethCall = (to: string, data: string, block: number): RpcCall => ({
  method: "eth_call",
  params: [{ to, data }, hex(block)],
});

/** Position of the first element of the dynamic array whose offset is in word n. */
const arrayAt = (data: string, n: number) => wordNumber(data, n) / 32 + 1;

/** What getListings says about each id. */
export function decodeListingStatus(data: string, count: number): { active: boolean; valid: boolean }[] {
  const listings = arrayAt(data, 0);
  const valid = arrayAt(data, 1);
  if (wordNumber(data, listings - 1) !== count) throw new Error("getListings: unexpected answer");
  return Array.from({ length: count }, (_, i) => ({
    active: wordNumber(data, listings + i * 8 + 2) === 1,
    valid: wordNumber(data, valid + i) === 1,
  }));
}

export function decodeListingPage(data: string): { rows: { row: ListingRow; valid: boolean }[]; total: number } {
  const ids = arrayAt(data, 0);
  const items = arrayAt(data, 1);
  const valid = arrayAt(data, 2);
  const rows = Array.from({ length: wordNumber(data, ids - 1) }, (_, i) => {
    const at = items + i * 8;
    const row: ListingRow = [
      wordUint(data, ids + i), wordUint(data, at + 6), wordAddress(data, at), wordAddress(data, at + 5),
      wordUint(data, at + 7), wordNumber(data, at + 4), wordNumber(data, at + 1),
    ];
    return { row, valid: wordNumber(data, valid + i) === 1 };
  });
  return { rows, total: Number(`0x${word(data, 3)}`) };
}

export function decodeOfferPage(data: string): { rows: { row: OfferRow; valid: boolean }[]; total: number } {
  const ids = arrayAt(data, 0);
  const items = arrayAt(data, 1);
  const valid = arrayAt(data, 2);
  const rows = Array.from({ length: wordNumber(data, ids - 1) }, (_, i) => {
    const at = items + i * 10;
    const row: OfferRow = [
      wordUint(data, ids + i), wordAddress(data, at), wordAddress(data, at + 7), wordUint(data, at + 9),
      wordNumber(data, at + 5), wordNumber(data, at + 6), wordNumber(data, at + 1),
    ];
    return { row, valid: wordNumber(data, valid + i) === 1 };
  });
  return { rows, total: Number(`0x${word(data, 3)}`) };
}
