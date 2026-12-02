#!/usr/bin/env node
/**
 * TESTNET-ONLY bulk public mint for the ARIWA NFT collection.
 *
 * What this does
 * --------------
 * Reads one private key per line from a sibling text file (default:
 * scripts/wallets.txt), then for each wallet:
 *
 *   1. derives a unique, non-zero `ipHash` from
 *      LAUNCHPAD_IP_HASH_SECRET + a per-run salt + the wallet address,
 *   2. signs the EIP-712 `MintPermit(bytes32 ipHash, address wallet)` with
 *      LAUNCHPAD_PERMIT_SIGNER_PRIVATE_KEY (the contract's trustedSigner),
 *   3. calls `publicMint(1, ipHash, signature)` from that wallet.
 *
 * It does NOT call /api/launchpad/mint-permit. Each wallet gets a distinct
 * permit hash, so the contract's one-mint-per-network check does not stop the
 * batch. This is intentional for prototype/load testing.
 *
 * HARD SCOPE
 * ----------
 * The script refuses to run unless the RPC reports chain ID 91342 (GIWA
 * Sepolia) and the contract reports the name "ARIWA NFT". It is not a
 * mainnet distribution tool. Do not remove this guard for a live sale.
 *
 * SAFETY
 * ------
 * - Private keys and the permit signer key are never printed.
 * - Default mode is PREFLIGHT ONLY. Add --execute to send transactions.
 * - Preflight checks every wallet before any transaction is sent. If one
 *   wallet is blocked, the batch aborts rather than partially minting.
 * - A successful mint permanently consumes the generated ipHash on-chain.
 *
 * Usage
 * -----
 *   node scripts/bulk-public-mint.mjs
 *   node scripts/bulk-public-mint.mjs --execute
 *   node scripts/bulk-public-mint.mjs --keys scripts/test-wallets.txt --execute
 *   node scripts/bulk-public-mint.mjs --limit 3 --execute
 *
 * Keys file format:
 *   - one 32-byte hex private key per line
 *   - 0x prefix optional
 *   - blank lines and lines starting with # are ignored
 *   - lines may have a trailing # comment
 *
 * Env (.env.local):
 *   NEXT_PUBLIC_LAUNCHPAD_NFT_ADDRESS   collection address (required)
 *   LAUNCHPAD_PERMIT_SIGNER_PRIVATE_KEY trusted signer key (required)
 *   LAUNCHPAD_IP_HASH_SECRET            used as a salt for generated hashes
 *   RPC_URL / NEXT_PUBLIC_RPC_URL       GIWA Sepolia RPC
 *   GIWA_FALLBACK_RPC_URL               optional fallback RPC
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import process from "node:process";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  fallback,
  formatEther,
  formatUnits,
  http,
  isAddress,
  keccak256,
  parseAbi,
  stringToHex,
  verifyTypedData,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, "..");
dotenv.config({ path: path.join(ROOT_DIR, ".env.local"), quiet: true });

const TESTNET_CHAIN_ID = 91342;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const ZERO_HASH = `0x${"0".repeat(64)}`;
const PERMIT_DOMAIN_NAME = "ARIWA NFT";
const PERMIT_DOMAIN_VERSION = "1";
const PERMIT_TYPES = {
  MintPermit: [
    { name: "ipHash", type: "bytes32" },
    { name: "wallet", type: "address" },
  ],
};
const MINT_GAS_FALLBACK = 220_000n; // observed public mint: 173,878 gas
const APPROVE_GAS_FALLBACK = 70_000n;

const NFT_ABI = parseAbi([
  "function name() view returns (string)",
  "function publicMintOpen() view returns (bool)",
  "function publicPrice() view returns (uint256)",
  "function paymentToken() view returns (address)",
  "function maxPerWallet() view returns (uint256)",
  "function trustedSigner() view returns (address)",
  "function owner() view returns (address)",
  "function totalMinted() view returns (uint256)",
  "function MAX_SUPPLY() view returns (uint256)",
  "function minted(address wallet) view returns (uint256)",
  "function balanceOf(address wallet) view returns (uint256)",
  "function usedIpHashes(bytes32 ipHash) view returns (bool)",
  "function publicMint(uint256 quantity, bytes32 ipHash, bytes signature) payable",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
  "event PublicMinted(address indexed wallet, uint256 quantity)",
  "event NetworkMinted(bytes32 indexed ipHash, address indexed wallet, uint256 quantity)",
]);

const ERC20_ABI = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
]);

function usage() {
  console.log(`
TESTNET-ONLY bulk public mint (GIWA Sepolia, chain 91342)

  node scripts/bulk-public-mint.mjs [options]

Options:
  --keys <path>        Private-key file (default: scripts/wallets.txt)
  --rpc <url>          GIWA Sepolia RPC
  --contract <addr>    Collection address
  --limit <n>          Only process the first n keys
  --concurrency <n>    Parallel RPC reads during preflight (default: 4)
  --delay <ms>         Delay between mints (default: 250)
  --execute            Send transactions. Without this, preflight only.
  --yes                Skip the confirmation prompt (requires --execute)
  --report <path>      Write a JSON report (default: auto when --execute)
  --help, -h           Show this help

Examples:
  node scripts/bulk-public-mint.mjs
  node scripts/bulk-public-mint.mjs --limit 3 --execute
  node scripts/bulk-public-mint.mjs --keys scripts/test-wallets.txt --execute

The script refuses any chain other than 91342. It locally signs permits with
the collection's trusted signer and generates a unique ipHash per wallet.
`);
}

function parseArgs(argv) {
  const args = {
    keys: path.join(SCRIPT_DIR, "wallets.txt"),
    rpc: "",
    contract: "",
    limit: 0,
    concurrency: 4,
    delay: 250,
    execute: false,
    yes: false,
    report: "",
  };

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    const eq = raw.indexOf("=");
    const name = eq >= 0 ? raw.slice(0, eq) : raw;
    const inline = eq >= 0 ? raw.slice(eq + 1) : undefined;

    const value = () => {
      if (inline !== undefined) return inline;
      i += 1;
      if (i >= argv.length) throw new Error(`Missing value for ${name}`);
      return argv[i];
    };

    switch (name) {
      case "--help":
      case "-h":
        usage();
        process.exit(0);
      case "--keys":
        args.keys = path.resolve(value());
        break;
      case "--rpc":
        args.rpc = value();
        break;
      case "--contract":
        args.contract = value();
        break;
      case "--limit": {
        const parsed = Number.parseInt(value(), 10);
        if (!Number.isSafeInteger(parsed) || parsed < 1) {
          throw new Error("--limit must be a positive integer");
        }
        args.limit = parsed;
        break;
      }
      case "--concurrency": {
        const parsed = Number.parseInt(value(), 10);
        if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 20) {
          throw new Error("--concurrency must be an integer between 1 and 20");
        }
        args.concurrency = parsed;
        break;
      }
      case "--delay": {
        const parsed = Number.parseInt(value(), 10);
        if (!Number.isSafeInteger(parsed) || parsed < 0) {
          throw new Error("--delay must be a non-negative integer (ms)");
        }
        args.delay = parsed;
        break;
      }
      case "--report":
        args.report = path.resolve(value());
        break;
      case "--execute":
        args.execute = true;
        break;
      case "--yes":
        args.yes = true;
        break;
      default:
        throw new Error(`Unknown option: ${name}`);
    }
  }

  if (args.yes && !args.execute) {
    throw new Error("--yes only makes sense together with --execute");
  }

  return args;
}

function normalizePrivateKey(raw) {
  let value = String(raw).trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).trim();
  }
  const prefixed = value.startsWith("0x") || value.startsWith("0X")
    ? `0x${value.slice(2)}`
    : `0x${value}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(prefixed)) {
    throw new Error("Not a 32-byte hex private key.");
  }
  return prefixed;
}

function parseKeyFromLine(line, lineNumber, fileName) {
  const withoutComment = line.replace(/\s+#.*$/, "").trim();
  if (!withoutComment) return null;

  const tokens = withoutComment.split(/[\s,;]+/).filter(Boolean);
  const keyToken = tokens.find((token) =>
    /^(?:0x)?[0-9a-fA-F]{64}$/.test(token)
  );

  if (!keyToken) {
    throw new Error(
      `Line ${lineNumber} of ${path.basename(fileName)} does not contain a 32-byte hex private key.`
    );
  }

  return keyToken;
}

function readPrivateKeys(file) {
  if (!fs.existsSync(file)) {
    throw new Error(
      `Keys file not found: ${file}\nCreate it next to this script with one private key per line.`
    );
  }

  const text = fs.readFileSync(file, "utf8");
  const accounts = [];
  const seen = new Set();

  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim() || line.trim().startsWith("#")) return;

    const keyToken = parseKeyFromLine(line, index + 1, file);
    if (!keyToken) return;

    let account;
    try {
      account = privateKeyToAccount(normalizePrivateKey(keyToken));
    } catch {
      throw new Error(
        `Line ${index + 1} of ${path.basename(file)} contains an invalid private key.`
      );
    }

    const lower = account.address.toLowerCase();
    if (seen.has(lower)) {
      throw new Error(
        `Line ${index + 1} of ${path.basename(file)} is a duplicate wallet (${account.address}).`
      );
    }
    seen.add(lower);

    accounts.push({
      account,
      address: account.address,
      line: index + 1,
    });
  });

  if (accounts.length === 0) {
    throw new Error(`No private keys found in ${file}.`);
  }

  return accounts;
}

function readSigner() {
  const raw = process.env.LAUNCHPAD_PERMIT_SIGNER_PRIVATE_KEY;
  if (!raw || !raw.trim()) {
    throw new Error(
      "LAUNCHPAD_PERMIT_SIGNER_PRIVATE_KEY is not set in .env.local."
    );
  }

  try {
    return privateKeyToAccount(normalizePrivateKey(raw));
  } catch {
    throw new Error(
      "LAUNCHPAD_PERMIT_SIGNER_PRIVATE_KEY is not a valid 32-byte private key."
    );
  }
}

function getConfig(args) {
  const rpcUrl =
    args.rpc ||
    process.env.RPC_URL ||
    process.env.NEXT_PUBLIC_RPC_URL ||
    "https://sepolia-rpc.giwa.io";

  const fallbackRpcUrl =
    process.env.GIWA_FALLBACK_RPC_URL?.trim() ||
    "https://giwa-sepolia-testnet.api.pocket.network";

  const contract = args.contract || process.env.NEXT_PUBLIC_LAUNCHPAD_NFT_ADDRESS;

  if (!contract || !isAddress(contract)) {
    throw new Error(
      "NEXT_PUBLIC_LAUNCHPAD_NFT_ADDRESS is missing or is not a valid address."
    );
  }

  const chain = {
    id: TESTNET_CHAIN_ID,
    name: "GIWA Sepolia",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  };

  return {
    rpcUrl,
    fallbackRpcUrl,
    contract,
    chain,
    signer: readSigner(),
    concurrency: args.concurrency,
    ipHashSecret:
      process.env.LAUNCHPAD_IP_HASH_SECRET?.trim() || "ariwa-bulk-testnet",
    runSalt: crypto.randomBytes(16).toString("hex"),
  };
}

function makeReadClient(config) {
  const transports = [
    http(config.rpcUrl, { timeout: 15_000, retryCount: 1 }),
  ];

  if (config.fallbackRpcUrl && config.fallbackRpcUrl !== config.rpcUrl) {
    transports.push(
      http(config.fallbackRpcUrl, { timeout: 15_000, retryCount: 1 })
    );
  }

  return createPublicClient({
    chain: config.chain,
    transport: fallback(transports),
  });
}

function safeRpc(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "invalid RPC URL";
  }
}

function shortAddress(address) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function shortHash(hash) {
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

function fmtEth(value) {
  return Number(formatEther(value)).toFixed(8);
}

function fmtToken(value, decimals) {
  return Number(formatUnits(value, decimals)).toLocaleString(undefined, {
    maximumFractionDigits: 6,
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let next = 0;

  async function worker() {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker())
  );
  return results;
}

function describeError(error) {
  if (error instanceof BaseError) {
    const reverted = error.walk(
      (candidate) => candidate instanceof ContractFunctionRevertedError
    );
    if (reverted instanceof ContractFunctionRevertedError) {
      return (
        reverted.data?.errorName ||
        reverted.shortMessage ||
        reverted.message ||
        "transaction reverted"
      );
    }
  }
  return (
    error?.shortMessage ||
    error?.message?.split("\n")[0] ||
    String(error)
  );
}

function revertName(error) {
  if (error instanceof BaseError) {
    const reverted = error.walk(
      (candidate) => candidate instanceof ContractFunctionRevertedError
    );
    if (reverted instanceof ContractFunctionRevertedError) {
      return reverted.data?.errorName || "";
    }
  }
  return "";
}

async function readCollection(client, contract) {
  const code = await client.getCode({ address: contract });
  if (!code || code === "0x") {
    throw new Error(
      `No contract code at ${contract}. Check the address and RPC.`
    );
  }

  const chainId = await client.getChainId();
  if (chainId !== TESTNET_CHAIN_ID) {
    throw new Error(
      `Refusing to run: RPC is chain ${chainId}, but this script is restricted to GIWA Sepolia (${TESTNET_CHAIN_ID}).`
    );
  }

  const name = await client.readContract({
    address: contract,
    abi: NFT_ABI,
    functionName: "name",
  });
  if (name !== "ARIWA NFT") {
    throw new Error(
      `Refusing to run: contract name is "${name}", not "ARIWA NFT".`
    );
  }

  const [
    publicMintOpen,
    publicPrice,
    paymentToken,
    maxPerWallet,
    trustedSigner,
    owner,
    totalMinted,
    maxSupply,
  ] = await Promise.all([
    client.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: "publicMintOpen",
    }),
    client.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: "publicPrice",
    }),
    client.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: "paymentToken",
    }),
    client.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: "maxPerWallet",
    }),
    client.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: "trustedSigner",
    }),
    client.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: "owner",
    }),
    client.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: "totalMinted",
    }),
    client.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: "MAX_SUPPLY",
    }),
  ]);

  return {
    name,
    publicMintOpen,
    publicPrice,
    paymentToken,
    maxPerWallet,
    trustedSigner,
    owner,
    totalMinted,
    maxSupply,
  };
}

async function readPayment(client, paymentToken) {
  if (paymentToken.toLowerCase() === ZERO_ADDRESS) {
    return {
      address: ZERO_ADDRESS,
      native: true,
      symbol: "ETH",
      decimals: 18,
    };
  }

  let symbol = "TOKEN";
  let decimals = 18;

  try {
    symbol = await client.readContract({
      address: paymentToken,
      abi: ERC20_ABI,
      functionName: "symbol",
    });
  } catch {
    // Keep the fallback label; the mint can still proceed.
  }

  try {
    decimals = Number(
      await client.readContract({
        address: paymentToken,
        abi: ERC20_ABI,
        functionName: "decimals",
      })
    );
  } catch {
    // ARIWA uses 18 decimals; keep the fallback.
  }

  return {
    address: paymentToken,
    native: false,
    symbol,
    decimals,
  };
}

async function readWalletState(client, contract, payment, wallet) {
  const [nativeBalance, minted, nftBalance] = await Promise.all([
    client.getBalance({ address: wallet.address }),
    client.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: "minted",
      args: [wallet.address],
    }),
    client.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: "balanceOf",
      args: [wallet.address],
    }),
  ]);

  let tokenBalance = 0n;
  let allowance = 0n;

  if (!payment.native) {
    [tokenBalance, allowance] = await Promise.all([
      client.readContract({
        address: payment.address,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [wallet.address],
      }),
      client.readContract({
        address: payment.address,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [wallet.address, contract],
      }),
    ]);
  }

  return {
    ...wallet,
    nativeBalance,
    minted,
    nftBalance,
    tokenBalance,
    allowance,
    ipHash: null,
    signature: null,
    needsApproval: false,
    mintGas: 0n,
    approveGas: 0n,
    gasCost: 0n,
    reasons: [],
    status: "pending",
    mintTx: null,
    approveTx: null,
    tokenId: null,
    balanceAfter: null,
  };
}

async function generateAndSignPermits(client, config, collection, wallets) {
  const domain = {
    name: PERMIT_DOMAIN_NAME,
    version: PERMIT_DOMAIN_VERSION,
    chainId: TESTNET_CHAIN_ID,
    verifyingContract: config.contract,
  };

  await mapLimit(wallets, config.concurrency, async (wallet) => {
    if (wallet.minted >= collection.maxPerWallet) {
      wallet.status = "already-minted";
      wallet.reasons.push(
        `wallet already minted ${wallet.minted.toString()}/${collection.maxPerWallet.toString()}`
      );
      return;
    }

    let ipHash = null;
    for (let nonce = 0; nonce < 32; nonce += 1) {
      const candidate = keccak256(
        stringToHex(
          `${config.ipHashSecret}:${config.runSalt}:${wallet.address}:${nonce}`
        )
      );

      if (candidate === ZERO_HASH) continue;

      const used = await client.readContract({
        address: config.contract,
        abi: NFT_ABI,
        functionName: "usedIpHashes",
        args: [candidate],
      });

      if (!used) {
        ipHash = candidate;
        break;
      }
    }

    if (!ipHash) {
      wallet.reasons.push("could not derive an unused ipHash");
      wallet.status = "blocked";
      return;
    }

    let signature = null;
    try {
      signature = await config.signer.signTypedData({
        domain,
        types: PERMIT_TYPES,
        primaryType: "MintPermit",
        message: { ipHash, wallet: wallet.address },
      });

      const valid = await verifyTypedData({
        address: config.signer.address,
        domain,
        types: PERMIT_TYPES,
        primaryType: "MintPermit",
        message: { ipHash, wallet: wallet.address },
        signature,
      });

      if (!valid) throw new Error("signature did not verify");
    } catch (error) {
      wallet.reasons.push(`permit signing failed: ${describeError(error)}`);
      wallet.status = "blocked";
      return;
    }

    wallet.ipHash = ipHash;
    wallet.signature = signature;
    wallet.status = "permitted";
  });
}

async function getFeePerGas(client) {
  try {
    const fees = await client.estimateFeesPerGas();
    if (fees.maxFeePerGas) return fees.maxFeePerGas;
    if (fees.gasPrice) return fees.gasPrice;
  } catch {
    // Fall through to the legacy gas price.
  }

  const gasPrice = await client.getGasPrice();
  return gasPrice > 0n ? gasPrice : 1_000_000_000n;
}

async function evaluateWallet(
  client,
  config,
  collection,
  payment,
  wallet,
  feePerGas
) {
  if (wallet.status === "already-minted") return;

  if (!collection.publicMintOpen) {
    wallet.reasons.push("public mint is closed on-chain");
  }

  if (
    collection.trustedSigner.toLowerCase() !== config.signer.address.toLowerCase()
  ) {
    wallet.reasons.push("configured signer is not the contract's trustedSigner");
  }

  const mintValue = payment.native ? collection.publicPrice : 0n;

  if (collection.publicPrice > 0n && !payment.native) {
    if (wallet.tokenBalance < collection.publicPrice) {
      wallet.reasons.push(
        `needs ${fmtToken(
          collection.publicPrice - wallet.tokenBalance,
          payment.decimals
        )} more ${payment.symbol}`
      );
    }
    if (wallet.allowance < collection.publicPrice) {
      wallet.needsApproval = true;
    }
  }

  if (wallet.reasons.length > 0) {
    wallet.status = "blocked";
    return;
  }

  if (collection.publicMintOpen) {
    try {
      if (wallet.needsApproval) {
        wallet.mintGas = MINT_GAS_FALLBACK;
        const approveGas = await client.estimateContractGas({
          address: payment.address,
          abi: ERC20_ABI,
          functionName: "approve",
          args: [config.contract, collection.publicPrice],
          account: wallet.address,
        });
        wallet.approveGas = (approveGas * 12n) / 10n;
      } else {
        const gas = await client.estimateContractGas({
          address: config.contract,
          abi: NFT_ABI,
          functionName: "publicMint",
          args: [1n, wallet.ipHash, wallet.signature],
          account: wallet.address,
          value: mintValue,
        });
        wallet.mintGas = (gas * 12n) / 10n;
      }
    } catch (error) {
      wallet.reasons.push(`simulation failed: ${describeError(error)}`);
      wallet.status = "blocked";
      return;
    }
  } else {
    wallet.mintGas = MINT_GAS_FALLBACK;
    if (wallet.needsApproval) wallet.approveGas = APPROVE_GAS_FALLBACK;
  }

  wallet.gasCost =
    ((wallet.mintGas + wallet.approveGas) * feePerGas * 12n) / 10n;

  const required = wallet.gasCost + mintValue;
  if (wallet.nativeBalance < required) {
    wallet.reasons.push(
      `needs ${fmtEth(required - wallet.nativeBalance)} more ETH for ${
        wallet.needsApproval ? "approval + gas" : "gas"
      }${mintValue > 0n ? " and mint value" : ""}`
    );
    wallet.status = "blocked";
    return;
  }

  wallet.status = "ready";
}

function printHeader(config, collection, payment, wallets, args) {
  console.log("");
  console.log("═══════════════════════════════════════════════════════════════");
  console.log(
    `  ARIWA NFT bulk public mint — ${args.execute ? "EXECUTE" : "PREFLIGHT"}`
  );
  console.log("═══════════════════════════════════════════════════════════════");
  console.log("  TESTNET PROTOTYPE ONLY — chain 91342 (GIWA Sepolia)");
  console.log("  Permits are signed locally with the trusted signer.");
  console.log("  The IP-gate API and one-mint-per-network check are bypassed.");
  console.log("───────────────────────────────────────────────────────────────");
  console.log(`  Contract:        ${config.contract}`);
  console.log(`  Collection:      ${collection.name}`);
  console.log(`  RPC:             ${safeRpc(config.rpcUrl)}`);
  console.log(`  Permit signer:   ${config.signer.address}`);
  console.log(`  Trusted signer:  ${collection.trustedSigner}`);
  console.log(
    `  Public mint:     ${collection.publicMintOpen ? "OPEN" : "CLOSED"}`
  );
  console.log(
    `  Price:           ${
      collection.publicPrice === 0n
        ? `0 ${payment.symbol}`
        : `${fmtToken(collection.publicPrice, payment.decimals)} ${payment.symbol}`
    }`
  );
  console.log(
    `  Supply:          ${collection.totalMinted.toString()} / ${collection.maxSupply.toString()}`
  );
  console.log(
    `  Per wallet cap:  ${collection.maxPerWallet.toString()}`
  );
  console.log(`  Wallets:         ${wallets.length}`);
  console.log("───────────────────────────────────────────────────────────────");
  console.log("");
}

function printTable(wallets, payment) {
  const headers = [
    "#",
    "Wallet",
    "Minted",
    "ETH",
    "Balance",
    "IP hash",
    "Status",
  ];

  const rows = wallets.map((wallet) => [
    String(wallet.index),
    shortAddress(wallet.address),
    wallet.minted.toString(),
    fmtEth(wallet.nativeBalance),
    payment.native
      ? "-"
      : fmtToken(wallet.tokenBalance, payment.decimals),
    wallet.ipHash ? shortHash(wallet.ipHash) : "-",
    wallet.status === "ready"
      ? wallet.needsApproval
        ? "ready (approve)"
        : "ready"
      : wallet.status,
  ]);

  const widths = headers.map((header, index) =>
    Math.max(
      header.length,
      ...rows.map((row) => String(row[index] ?? "").length)
    )
  );

  const line = (cells) =>
    cells
      .map((cell, index) => String(cell ?? "").padEnd(widths[index]))
      .join("  ");

  console.log(line(headers));
  console.log(widths.map((width) => "-".repeat(width)).join("  "));
  rows.forEach((row) => console.log(line(row)));
  console.log("");
}

function printReasons(wallets) {
  const blocked = wallets.filter(
    (wallet) =>
      wallet.status !== "ready" &&
      wallet.status !== "already-minted" &&
      wallet.reasons.length > 0
  );
  const skipped = wallets.filter(
    (wallet) => wallet.status === "already-minted"
  );

  if (blocked.length > 0) {
    console.log("Blocking reasons:");
    for (const wallet of blocked) {
      console.log(`  #${wallet.index} ${wallet.address}`);
      for (const reason of wallet.reasons) {
        console.log(`      - ${reason}`);
      }
    }
    console.log("");
  }

  if (skipped.length > 0) {
    console.log("Skipped (already minted):");
    for (const wallet of skipped) {
      console.log(`  #${wallet.index} ${wallet.address}`);
      for (const reason of wallet.reasons) {
        console.log(`      - ${reason}`);
      }
    }
    console.log("");
  }
}

function buildReport(config, collection, payment, wallets, startedAt, finishedAt) {
  return {
    mode: "bulk-public-mint",
    testnetOnly: true,
    chainId: TESTNET_CHAIN_ID,
    contract: config.contract,
    permitSigner: config.signer.address,
    trustedSigner: collection.trustedSigner,
    publicMintOpen: collection.publicMintOpen,
    publicPrice: collection.publicPrice.toString(),
    paymentToken: payment.address,
    paymentSymbol: payment.symbol,
    maxPerWallet: collection.maxPerWallet.toString(),
    totalMintedBefore: collection.totalMinted.toString(),
    startedAt,
    finishedAt,
    privateKeysIncluded: false,
    wallets: wallets.map((wallet) => ({
      index: wallet.index,
      address: wallet.address,
      ipHash: wallet.ipHash,
      status: wallet.status,
      mintedBefore: wallet.minted.toString(),
      nftBalanceBefore: wallet.nftBalance.toString(),
      nativeBalance: wallet.nativeBalance.toString(),
      tokenBalance: payment.native ? null : wallet.tokenBalance.toString(),
      needsApproval: wallet.needsApproval,
      approveTx: wallet.approveTx,
      mintTx: wallet.mintTx,
      tokenId:
        wallet.tokenId !== null ? wallet.tokenId.toString() : null,
      balanceAfter:
        wallet.balanceAfter !== null ? wallet.balanceAfter.toString() : null,
      reasons: wallet.reasons,
    })),
  };
}

function writeReport(report, reportPath) {
  if (!reportPath) return;
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(
    reportPath,
    `${JSON.stringify(
      report,
      (_key, value) => (typeof value === "bigint" ? value.toString() : value),
      2
    )}\n`,
    "utf8"
  );
  console.log(`Report: ${reportPath}`);
}

async function confirm(message) {
  if (!process.stdin.isTTY) {
    throw new Error(
      "Refusing to send transactions without an interactive confirmation. Re-run with --yes."
    );
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    const answer = await rl.question(`${message}\nType "mint" to continue: `);
    return answer.trim().toLowerCase() === "mint";
  } finally {
    rl.close();
  }
}

function findMintedTokenId(receipt, contract, recipient) {
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== contract.toLowerCase()) continue;

    try {
      const decoded = decodeEventLog({
        abi: NFT_ABI,
        eventName: "Transfer",
        data: log.data,
        topics: log.topics,
        strict: true,
      });

      if (
        decoded.args.from.toLowerCase() === ZERO_ADDRESS &&
        decoded.args.to.toLowerCase() === recipient.toLowerCase()
      ) {
        return decoded.args.tokenId;
      }
    } catch {
      // Not an NFT Transfer log; ignore.
    }
  }

  return null;
}

async function executeMints(
  client,
  config,
  collection,
  payment,
  wallets,
  args
) {
  const ready = wallets.filter((wallet) => wallet.status === "ready");
  let completed = 0;
  let failed = 0;

  for (const wallet of ready) {
    console.log(
      `[${wallet.index}] ${wallet.address} — ${wallet.ipHash}`
    );

    const walletClient = createWalletClient({
      account: wallet.account,
      chain: config.chain,
      transport: http(config.rpcUrl, { timeout: 30_000, retryCount: 0 }),
    });

    const mintValue = payment.native ? collection.publicPrice : 0n;

    if (wallet.needsApproval && collection.publicPrice > 0n) {
      try {
        console.log(
          `    approving ${fmtToken(collection.publicPrice, payment.decimals)} ${payment.symbol}...`
        );
        const approveHash = await walletClient.writeContract({
          address: payment.address,
          abi: ERC20_ABI,
          functionName: "approve",
          args: [config.contract, collection.publicPrice],
        });
        wallet.approveTx = approveHash;

        const approveReceipt = await client.waitForTransactionReceipt({
          hash: approveHash,
          timeout: 120_000,
        });

        if (approveReceipt.status !== "success") {
          throw new Error("approval transaction reverted");
        }
        console.log(`    approve tx: ${approveHash}`);
      } catch (error) {
        wallet.status = "failed";
        wallet.reasons.push(`approval failed: ${describeError(error)}`);
        console.log(`    FAILED approval: ${describeError(error)}`);
        failed += 1;
        continue;
      }
    }

    try {
      await client.simulateContract({
        address: config.contract,
        abi: NFT_ABI,
        functionName: "publicMint",
        args: [1n, wallet.ipHash, wallet.signature],
        account: wallet.address,
        value: mintValue,
      });
    } catch (error) {
      wallet.status = "failed";
      wallet.reasons.push(`simulation failed: ${describeError(error)}`);
      console.log(`    FAILED simulation: ${describeError(error)}`);
      failed += 1;
      continue;
    }

    try {
      const mintHash = await walletClient.writeContract({
        address: config.contract,
        abi: NFT_ABI,
        functionName: "publicMint",
        args: [1n, wallet.ipHash, wallet.signature],
        value: mintValue,
      });
      wallet.mintTx = mintHash;

      const receipt = await client.waitForTransactionReceipt({
        hash: mintHash,
        timeout: 180_000,
      });

      if (receipt.status !== "success") {
        throw new Error("mint transaction reverted");
      }

      const tokenId = findMintedTokenId(
        receipt,
        config.contract,
        wallet.address
      );

      let balanceAfter = await client.readContract({
        address: config.contract,
        abi: NFT_ABI,
        functionName: "balanceOf",
        args: [wallet.address],
      });

      // GIWA's public RPC can serve a stale balance for a few seconds after
      // the mint receipt. Retry before reporting a false mismatch.
      for (
        let attempt = 0;
        attempt < 8 && balanceAfter < wallet.nftBalance + 1n;
        attempt += 1
      ) {
        await sleep(1_500);
        balanceAfter = await client.readContract({
          address: config.contract,
          abi: NFT_ABI,
          functionName: "balanceOf",
          args: [wallet.address],
        });
      }

      wallet.status = "minted";
      wallet.tokenId = tokenId;
      wallet.balanceAfter = balanceAfter;
      completed += 1;

      console.log(
        `    minted ${tokenId !== null ? `token #${tokenId}` : "NFT"} — ${mintHash}`
      );

      if (balanceAfter !== wallet.nftBalance + 1n) {
        console.log(
          `    note: balance moved ${wallet.nftBalance} -> ${balanceAfter}, expected +1`
        );
      }
    } catch (error) {
      wallet.status = "failed";
      wallet.reasons.push(`mint failed: ${describeError(error)}`);
      console.log(`    FAILED mint: ${describeError(error)}`);
      failed += 1;

      const name = revertName(error);
      if (name === "PublicClosed" || name === "SignerNotSet") {
        console.log("    stopping: the public phase is no longer available.");
        break;
      }
    }

    if (args.delay > 0) await sleep(args.delay);
  }

  return { completed, failed };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = getConfig(args);

  console.log("Loading wallets...");
  let wallets = readPrivateKeys(args.keys).map((wallet, index) => ({
    ...wallet,
    index: index + 1,
  }));

  if (args.limit > 0) {
    wallets = wallets.slice(0, args.limit);
  }

  const client = makeReadClient(config);
  const collection = await readCollection(client, config.contract);

  if (
    collection.trustedSigner.toLowerCase() !== config.signer.address.toLowerCase()
  ) {
    throw new Error(
      `The configured permit signer ${config.signer.address} does not match the contract's trustedSigner ${collection.trustedSigner}. Permits would be rejected.`
    );
  }

  const payment = await readPayment(client, collection.paymentToken);
  printHeader(config, collection, payment, wallets, args);

  const feePerGas = await getFeePerGas(client);

  console.log("Reading wallet state...");
  const stateful = await mapLimit(
    wallets,
    args.concurrency,
    async (wallet) =>
      readWalletState(client, config.contract, payment, wallet)
  );

  console.log("Signing local permits...");
  await generateAndSignPermits(client, config, collection, stateful);

  console.log("Evaluating readiness...");
  await mapLimit(stateful, args.concurrency, async (wallet) => {
    await evaluateWallet(
      client,
      config,
      collection,
      payment,
      wallet,
      feePerGas
    );
  });

  const ready = stateful.filter((wallet) => wallet.status === "ready");
  const alreadyMinted = stateful.filter(
    (wallet) => wallet.status === "already-minted"
  );
  const blocked = stateful.filter(
    (wallet) => wallet.status !== "ready" && wallet.status !== "already-minted"
  );

  if (
    collection.totalMinted + BigInt(ready.length) >
    collection.maxSupply
  ) {
    throw new Error(
      `Not enough supply: ${collection.totalMinted.toString()} minted, ${ready.length} ready, max ${collection.maxSupply.toString()}.`
    );
  }

  printTable(stateful, payment);
  printReasons(stateful);

  console.log(
    `Ready: ${ready.length}   Already minted: ${alreadyMinted.length}   Blocked: ${blocked.length}`
  );
  console.log("");

  const startedAt = new Date().toISOString();
  const reportPath =
    args.report ||
    (args.execute
      ? path.join(
          SCRIPT_DIR,
          `mint-report-${startedAt.replace(/[:.]/g, "-")}.json`
        )
      : "");

  if (!args.execute) {
    console.log(
      "PREFLIGHT ONLY. No transactions were sent. Re-run with --execute to mint."
    );
    if (reportPath) {
      writeReport(
        buildReport(
          config,
          collection,
          payment,
          stateful,
          startedAt,
          new Date().toISOString()
        ),
        reportPath
      );
    }
    if (blocked.length > 0 || !collection.publicMintOpen) {
      process.exitCode = 1;
    }
    return;
  }

  if (!collection.publicMintOpen) {
    throw new Error(
      "Public mint is closed. The owner must call setPublicMintOpen(true) before --execute."
    );
  }

  if (blocked.length > 0) {
    throw new Error(
      "Aborting before sending any transaction because at least one wallet is blocked. Fix the reasons above or remove those keys."
    );
  }

  if (ready.length === 0) {
    console.log("Nothing to mint.");
    return;
  }

  const ok = args.yes
    ? true
    : await confirm(
        `Mint ${ready.length} NFT(s) from ${ready.length} wallet(s) on GIWA Sepolia?`
      );

  if (!ok) {
    console.log("Aborted.");
    return;
  }

  console.log("");
  console.log(`Sending ${ready.length} public mint transaction(s)...`);
  console.log("");

  const { completed, failed } = await executeMints(
    client,
    config,
    collection,
    payment,
    stateful,
    args
  );

  const finishedAt = new Date().toISOString();
  const report = buildReport(
    config,
    collection,
    payment,
    stateful,
    startedAt,
    finishedAt
  );
  writeReport(report, reportPath);

  console.log("");
  console.log("───────────────────────────────────────────────────────────────");
  console.log(`Minted: ${completed}   Failed: ${failed}`);
  console.log("───────────────────────────────────────────────────────────────");

  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error("");
  console.error(`Fatal: ${describeError(error)}`);
  process.exitCode = 1;
});
