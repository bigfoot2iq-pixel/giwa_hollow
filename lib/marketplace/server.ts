import { createPublicClient, fallback, http, isAddress, type Address } from "viem";
import { giwaSepolia } from "@/lib/contracts/config";
import { AriwaMarketplaceABI } from "@/lib/contracts/AriwaMarketplaceABI";
import { ERC721_ABI, ERC721_INTERFACE_ID } from "./abis";
import { MARKETPLACE_ADDRESS } from "./config";

export function serverClient() {
  const primary = process.env.RPC_URL || process.env.NEXT_PUBLIC_RPC_URL || "https://sepolia-rpc.giwa.io";
  const backup = process.env.GIWA_FALLBACK_RPC_URL || "https://giwa-sepolia-testnet.api.pocket.network";
  return createPublicClient({
    chain: giwaSepolia,
    transport: fallback([http(primary, { timeout: 8_000 }), ...(backup !== primary ? [http(backup, { timeout: 8_000 })] : [])]),
  });
}

export interface CollectionCheck {
  isErc721: boolean;
  name: string | null;
  symbol: string | null;
  totalSupply: string | null;
  alreadyListed: boolean;
}

/** Ask GIWA whether an address is an ERC-721 and whether it already trades. */
export async function checkCollectionContract(address: string): Promise<CollectionCheck> {
  if (!isAddress(address)) {
    return { isErc721: false, name: null, symbol: null, totalSupply: null, alreadyListed: false };
  }
  const client = serverClient();
  const target = address as Address;
  const code = await client.getCode({ address: target });
  if (!code || code === "0x") {
    return { isErc721: false, name: null, symbol: null, totalSupply: null, alreadyListed: false };
  }

  const [erc721, name, symbol, supply, listed] = await client.multicall({
    allowFailure: true,
    contracts: [
      { address: target, abi: ERC721_ABI, functionName: "supportsInterface", args: [ERC721_INTERFACE_ID] },
      { address: target, abi: ERC721_ABI, functionName: "name" },
      { address: target, abi: ERC721_ABI, functionName: "symbol" },
      { address: target, abi: ERC721_ABI, functionName: "totalSupply" },
      ...(MARKETPLACE_ADDRESS
        ? [{ address: MARKETPLACE_ADDRESS, abi: AriwaMarketplaceABI, functionName: "getCollection" as const, args: [target] as const }]
        : []),
    ] as never,
  }) as { status: "success" | "failure"; result?: unknown }[];

  return {
    isErc721: erc721.status === "success" && erc721.result === true,
    name: name.status === "success" ? String(name.result).slice(0, 200) : null,
    symbol: symbol.status === "success" ? String(symbol.result).slice(0, 50) : null,
    totalSupply: supply.status === "success" ? String(supply.result) : null,
    alreadyListed: Boolean(listed && listed.status === "success" && (listed.result as { exists?: boolean })?.exists),
  };
}
