import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import process from "node:process";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  decodeEventLog,
  encodeFunctionData,
  fallback,
  formatEther,
  formatUnits,
  http,
  isAddress,
  keccak256,
  parseAbi,
  stringToHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

// ============================================================================
// CONFIG — FILL THIS LOCALLY. DO NOT COMMIT OR SHARE THE FILLED FILE.
// ============================================================================
const CONFIG = {
  chainId: 91342,
  rpcUrl: "https://sepolia-rpc.giwa.io",
  fallbackRpcUrl: "https://giwa-sepolia-testnet.api.pocket.network",

  // Deployed ARIWA NFT collection on GIWA Sepolia.
  contractAddress: "0x511082932f7182Fd3676f9Cf9742A5bF083B50BD",

  // The collection's trustedSigner private key. Paste it here on the admin
  // machine only. This is a hot key: anyone who has it can sign mint permits.
  permitSignerPrivateKey: "0x98a1b0868d1c50d374ef90ae84fa7d197477df9bcc4907f83487b443637fac08",
};

// Wallet keys are read from this file, next to the script.
const WALLETS_FILE = path.join(SCRIPT_DIR, "wallets.txt");

const TESTNET_CHAIN_ID = CONFIG.chainId;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const ZERO_HASH = `0x${"0".repeat(64)}`;
const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11";
const PERMIT_DOMAIN_NAME = "ARIWA NFT";
const PERMIT_DOMAIN_VERSION = "1";
const PERMIT_TYPES = {
  MintPermit: [
    { name: "ipHash", type: "bytes32" },
    { name: "wallet", type: "address" },
  ],
};

// Fixed gas limits: observed public mint is ~173,878 gas. These leave a safe
// margin and avoid 500 individual eth_estimateGas calls.
const MINT_GAS_LIMIT = 300_000n;
const APPROVE_GAS_LIMIT = 100_000n;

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
STANDALONE bulk public mint (GIWA Sepolia, chain 91342)

  node bulk-public-mint.standalone.mjs [options]

Before running:
  1. Fill CONFIG.permitSignerPrivateKey at the top of this file.
  2. Create wallets.txt next to this script, one private key per line.
  3. Keep both files private. Delete them after the run.

Options:
  --skip <n>              Skip the first n wallets (for continuation)
  --limit <n>             Only process the next n wallets
  --concurrency <n>       Parallel read/nonce calls (default: 50)
  --send-concurrency <n>  Parallel transaction sends (default: 8)
  --timeout <seconds>     Receipt wait timeout (default: 600)
  --execute               Send transactions. Without this, preflight only.
  --yes                   Skip the confirmation prompt (requires --execute)
  --skip-blocked          Mint ready wallets even if some are blocked
  --no-batch              Disable JSON-RPC request batching
  --report <path>         Write a JSON report (default: auto when --execute)
  --help, -h              Show this help

Examples:
  node bulk-public-mint.standalone.mjs
  node bulk-public-mint.standalone.mjs --limit 3 --execute
  node bulk-public-mint.standalone.mjs --execute

The script refuses any chain other than 91342. It locally signs permits with
the configured trusted signer and generates a unique ipHash per wallet.
`);
}

function parseArgs(argv) {
  const args = {
    skip: 0,
    limit: 0,
    concurrency: 50,
    sendConcurrency: 8,
    timeoutSeconds: 600,
    execute: false,
    yes: false,
    skipBlocked: false,
    batch: true,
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
      case "--skip": {
        const parsed = Number.parseInt(value(), 10);
        if (!Number.isSafeInteger(parsed) || parsed < 0) {
          throw new Error("--skip must be a non-negative integer");
        }
        args.skip = parsed;
        break;
      }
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
        if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 200) {
          throw new Error("--concurrency must be an integer between 1 and 200");
        }
        args.concurrency = parsed;
        break;
      }
      case "--send-concurrency": {
        const parsed = Number.parseInt(value(), 10);
        if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
          throw new Error(
            "--send-concurrency must be an integer between 1 and 100"
          );
        }
        args.sendConcurrency = parsed;
        break;
      }
      case "--timeout": {
        const parsed = Number.parseInt(value(), 10);
        if (!Number.isSafeInteger(parsed) || parsed < 30) {
          throw new Error("--timeout must be at least 30 seconds");
        }
        args.timeoutSeconds = parsed;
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
      case "--skip-blocked":
        args.skipBlocked = true;
        break;
      case "--no-batch":
        args.batch = false;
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

function readPrivateKeys(file) {
  if (!fs.existsSync(file)) {
    throw new Error(
      `Wallets file not found: ${file}\nCreate wallets.txt next to this script with one private key per line.`
    );
  }

  const text = fs.readFileSync(file, "utf8");
  const accounts = [];
  const seen = new Set();

  text.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.replace(/\s+#.*$/, "").trim();
    if (!trimmed || trimmed.startsWith("#")) return;

    const tokens = trimmed.split(/[\s,;]+/).filter(Boolean);
    const keyToken = tokens.find((token) =>
      /^(?:0x)?[0-9a-fA-F]{64}$/.test(token)
    );

    if (!keyToken) {
      throw new Error(
        `Line ${index + 1} of ${path.basename(file)} does not contain a 32-byte hex private key.`
      );
    }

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
  const raw = String(CONFIG.permitSignerPrivateKey || "").trim();
  if (!raw) {
    throw new Error(
      "CONFIG.permitSignerPrivateKey is empty. Paste the collection's trusted signer key into CONFIG at the top of this file."
    );
  }

  try {
    return privateKeyToAccount(normalizePrivateKey(raw));
  } catch {
    throw new Error(
      "CONFIG.permitSignerPrivateKey is not a valid 32-byte private key."
    );
  }
}

function getConfig(args) {
  const rpcUrl = CONFIG.rpcUrl;
  const fallbackRpcUrl = CONFIG.fallbackRpcUrl;
  const contract = CONFIG.contractAddress;

  if (!contract || !isAddress(contract)) {
    throw new Error(
      "CONFIG.contractAddress is missing or is not a valid address."
    );
  }

  if (!rpcUrl || !/^https?:\/\//.test(rpcUrl)) {
    throw new Error("CONFIG.rpcUrl must be an http:// or https:// URL.");
  }

  const chain = {
    id: TESTNET_CHAIN_ID,
    name: "GIWA Sepolia",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
    contracts: {
      multicall3: { address: MULTICALL3_ADDRESS },
    },
  };

  return {
    rpcUrl,
    fallbackRpcUrl,
    contract,
    chain,
    signer: readSigner(),
    concurrency: args.concurrency,
    sendConcurrency: args.sendConcurrency,
    timeoutMs: args.timeoutSeconds * 1000,
    batch: args.batch,
    runSalt: crypto.randomBytes(16).toString("hex"),
  };
}

function makeReadClient(config) {
  const baseOptions = { timeout: 20_000, retryCount: 1 };
  if (config.batch) {
    baseOptions.batch = { wait: 10, batchSize: 50 };
  }

  const transports = [http(config.rpcUrl, baseOptions)];

  if (config.fallbackRpcUrl && config.fallbackRpcUrl !== config.rpcUrl) {
    const fallbackOptions = { timeout: 20_000, retryCount: 1 };
    if (config.batch) {
      fallbackOptions.batch = { wait: 10, batchSize: 50 };
    }
    transports.push(http(config.fallbackRpcUrl, fallbackOptions));
  }

  return createPublicClient({
    chain: config.chain,
    transport: fallback(transports),
  });
}

function makeSendClient(config) {
  // No batching on writes; sends are already parallelized at the job level.
  return createPublicClient({
    chain: config.chain,
    transport: http(config.rpcUrl, { timeout: 30_000, retryCount: 0 }),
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

async function readCollection(client, config) {
  const code = await client.getCode({ address: config.contract });
  if (!code || code === "0x") {
    throw new Error(
      `No contract code at ${config.contract}. Check the address and RPC.`
    );
  }

  const chainId = await client.getChainId();
  if (chainId !== TESTNET_CHAIN_ID) {
    throw new Error(
      `Refusing to run: RPC is chain ${chainId}, but this script is restricted to GIWA Sepolia (${TESTNET_CHAIN_ID}).`
    );
  }

  const name = await client.readContract({
    address: config.contract,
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
      address: config.contract,
      abi: NFT_ABI,
      functionName: "publicMintOpen",
    }),
    client.readContract({
      address: config.contract,
      abi: NFT_ABI,
      functionName: "publicPrice",
    }),
    client.readContract({
      address: config.contract,
      abi: NFT_ABI,
      functionName: "paymentToken",
    }),
    client.readContract({
      address: config.contract,
      abi: NFT_ABI,
      functionName: "maxPerWallet",
    }),
    client.readContract({
      address: config.contract,
      abi: NFT_ABI,
      functionName: "trustedSigner",
    }),
    client.readContract({
      address: config.contract,
      abi: NFT_ABI,
      functionName: "owner",
    }),
    client.readContract({
      address: config.contract,
      abi: NFT_ABI,
      functionName: "totalMinted",
    }),
    client.readContract({
      address: config.contract,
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
    // Keep the fallback label.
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
    // ARIWA uses 18 decimals.
  }

  return {
    address: paymentToken,
    native: false,
    symbol,
    decimals,
  };
}

let multicallAvailable = null;

async function hasMulticall3(client) {
  if (multicallAvailable !== null) return multicallAvailable;
  try {
    const code = await client.getCode({ address: MULTICALL3_ADDRESS });
    multicallAvailable = Boolean(code && code !== "0x");
  } catch {
    multicallAvailable = false;
  }
  return multicallAvailable;
}

async function withRetry(fn, attempts = 4) {
  let lastError = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) {
        await sleep(500 * 2 ** attempt);
      }
    }
  }

  throw lastError;
}

async function readAllWalletStates(client, config, collection, payment, wallets) {
  const nativeBalances = await mapLimit(
    wallets,
    Math.min(config.concurrency, 20),
    async (wallet) => {
      try {
        return {
          balance: await withRetry(() =>
            client.getBalance({ address: wallet.address })
          ),
        };
      } catch (error) {
        return { error };
      }
    }
  );

  const states = wallets.map((wallet, index) => {
    const native = nativeBalances[index];
    const reasons = [];
    let status = "pending";

    if (native.error) {
      reasons.push(`read native balance failed: ${describeError(native.error)}`);
      status = "blocked";
    }

    return {
      ...wallet,
      index: index + 1,
      nativeBalance: native.balance ?? 0n,
      minted: 0n,
      tokenBalance: 0n,
      allowance: 0n,
      ipHash: null,
      signature: null,
      needsApproval: false,
      status,
      reasons,
      readFailed: Boolean(native.error),
      mintTx: null,
      approveTx: null,
      tokenId: null,
    };
  });

  const calls = [];
  const meta = [];

  wallets.forEach((wallet, index) => {
    calls.push({
      address: config.contract,
      abi: NFT_ABI,
      functionName: "minted",
      args: [wallet.address],
    });
    meta.push({ index, field: "minted" });

    if (!payment.native && collection.publicPrice > 0n) {
      calls.push({
        address: payment.address,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [wallet.address],
      });
      meta.push({ index, field: "tokenBalance" });

      calls.push({
        address: payment.address,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [wallet.address, config.contract],
      });
      meta.push({ index, field: "allowance" });
    }
  });

  if (calls.length === 0) return states;

  const readIndividually = () =>
    mapLimit(calls, Math.min(config.concurrency, 20), async (call) => {
      try {
        return {
          status: "success",
          result: await withRetry(() => client.readContract(call)),
        };
      } catch (error) {
        return { status: "failure", error };
      }
    });

  let results;
  if (await hasMulticall3(client)) {
    try {
      results = await client.multicall({
        contracts: calls,
        allowFailure: true,
        batchSize: 100,
      });
    } catch {
      console.log("Multicall failed; falling back to individual reads...");
      results = await readIndividually();
    }
  } else {
    results = await readIndividually();
  }

  // Retry failed sub-reads individually before declaring a wallet blocked.
  const failedIndices = [];
  results.forEach((result, index) => {
    if (result.status !== "success") failedIndices.push(index);
  });

  if (failedIndices.length > 0) {
    const retried = await mapLimit(
      failedIndices,
      Math.min(config.concurrency, 10),
      async (index) => {
        try {
          return {
            index,
            result: {
              status: "success",
              result: await withRetry(() => client.readContract(calls[index])),
            },
          };
        } catch (error) {
          return { index, result: { status: "failure", error } };
        }
      }
    );

    for (const entry of retried) {
      results[entry.index] = entry.result;
    }
  }

  results.forEach((result, index) => {
    const { index: walletIndex, field } = meta[index];
    const wallet = states[walletIndex];

    if (result.status !== "success") {
      wallet.readFailed = true;
      wallet.reasons.push(
        `read ${field} failed: ${describeError(result.error)}`
      );
      wallet.status = "blocked";
      return;
    }

    wallet[field] = result.result;
  });

  return states;
}

async function generateAndSignPermits(config, collection, wallets) {
  const domain = {
    name: PERMIT_DOMAIN_NAME,
    version: PERMIT_DOMAIN_VERSION,
    chainId: TESTNET_CHAIN_ID,
    verifyingContract: config.contract,
  };

  await mapLimit(
    wallets,
    Math.min(config.concurrency, 50),
    async (wallet) => {
      if (wallet.reasons.length > 0) {
        wallet.status = "blocked";
        return;
      }

      if (wallet.minted >= collection.maxPerWallet) {
        wallet.status = "already-minted";
        wallet.reasons.push(
          `wallet already minted ${wallet.minted.toString()}/${collection.maxPerWallet.toString()}`
        );
        return;
      }

      let ipHash = null;
      for (let nonce = 0; nonce < 8; nonce += 1) {
        const candidate = keccak256(
          stringToHex(
            `ariwa-standalone:${config.runSalt}:${wallet.address}:${nonce}`
          )
        );
        if (candidate !== ZERO_HASH) {
          ipHash = candidate;
          break;
        }
      }

      if (!ipHash) {
        wallet.reasons.push("could not derive a non-zero ipHash");
        wallet.status = "blocked";
        return;
      }

      try {
        wallet.signature = await config.signer.signTypedData({
          domain,
          types: PERMIT_TYPES,
          primaryType: "MintPermit",
          message: { ipHash, wallet: wallet.address },
        });
      } catch (error) {
        wallet.reasons.push(
          `permit signing failed: ${describeError(error)}`
        );
        wallet.status = "blocked";
        return;
      }

      // The run salt is random, so this hash has never been used before.
      // The contract will validate the signature and uniqueness.
      wallet.ipHash = ipHash;
      wallet.status = "permitted";
    }
  );
}

function getFeeData(client) {
  return client
    .estimateFeesPerGas()
    .then((fees) => {
      if (fees.maxFeePerGas) {
        return {
          type: "eip1559",
          maxFeePerGas: (fees.maxFeePerGas * 12n) / 10n,
          maxPriorityFeePerGas:
            fees.maxPriorityFeePerGas ?? 1_000_000n,
        };
      }
      if (fees.gasPrice) {
        return {
          type: "legacy",
          gasPrice: (fees.gasPrice * 12n) / 10n,
        };
      }
      throw new Error("no fee data");
    })
    .catch(async () => {
      const gasPrice = await client.getGasPrice();
      return {
        type: "legacy",
        gasPrice: ((gasPrice > 0n ? gasPrice : 1_000_000_000n) * 12n) / 10n,
      };
    });
}

function feeCap(feeData) {
  return feeData.maxFeePerGas ?? feeData.gasPrice;
}

function evaluateWallets(wallets, collection, payment, feeData) {
  const cap = feeCap(feeData);

  for (const wallet of wallets) {
    if (wallet.status === "already-minted") continue;

    if (wallet.readFailed) {
      wallet.status = "blocked";
      continue;
    }

    if (!collection.publicMintOpen) {
      wallet.reasons.push("public mint is closed on-chain");
    }

    if (wallet.minted >= collection.maxPerWallet) {
      wallet.status = "already-minted";
      wallet.reasons.push(
        `wallet already minted ${wallet.minted.toString()}/${collection.maxPerWallet.toString()}`
      );
      continue;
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

    const gasCost =
      (MINT_GAS_LIMIT + (wallet.needsApproval ? APPROVE_GAS_LIMIT : 0n)) *
      cap;
    const required = gasCost + mintValue;

    if (wallet.nativeBalance < required) {
      wallet.reasons.push(
        `needs ${fmtEth(required - wallet.nativeBalance)} more ETH for ${
          wallet.needsApproval ? "approval + gas" : "gas"
        }${mintValue > 0n ? " and mint value" : ""}`
      );
    }

    wallet.status = wallet.reasons.length > 0 ? "blocked" : "ready";
  }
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
  console.log(`  Per wallet cap:  ${collection.maxPerWallet.toString()}`);
  console.log(`  Wallets:         ${wallets.length}`);
  console.log("───────────────────────────────────────────────────────────────");
  console.log("");
}

function printSummary(wallets, payment, feeData) {
  const ready = wallets.filter((wallet) => wallet.status === "ready");
  const alreadyMinted = wallets.filter(
    (wallet) => wallet.status === "already-minted"
  );
  const blocked = wallets.filter(
    (wallet) =>
      wallet.status !== "ready" && wallet.status !== "already-minted"
  );

  if (wallets.length <= 25) {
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

  if (blocked.length > 0) {
    console.log("Blocking reasons:");
    for (const wallet of blocked.slice(0, 20)) {
      console.log(`  #${wallet.index} ${wallet.address}`);
      for (const reason of wallet.reasons) {
        console.log(`      - ${reason}`);
      }
    }
    if (blocked.length > 20) {
      console.log(`  … and ${blocked.length - 20} more blocked wallets.`);
    }
    console.log("");
  }

  if (alreadyMinted.length > 0) {
    console.log(`Already minted: ${alreadyMinted.length}`);
    for (const wallet of alreadyMinted.slice(0, 10)) {
      console.log(
        `  #${wallet.index} ${wallet.address} — ${wallet.reasons[0] ?? "already minted"}`
      );
    }
    if (alreadyMinted.length > 10) {
      console.log(`  … and ${alreadyMinted.length - 10} more.`);
    }
    console.log("");
  }

  const totalGas = ready.reduce(
    (sum, wallet) =>
      sum +
      MINT_GAS_LIMIT +
      (wallet.needsApproval ? APPROVE_GAS_LIMIT : 0n),
    0n
  );
  const totalCost = totalGas * feeCap(feeData);

  console.log(
    `Ready: ${ready.length}   Already minted: ${alreadyMinted.length}   Blocked: ${blocked.length}`
  );
  if (ready.length > 0) {
    console.log(
      `Estimated gas: ${fmtEth(totalCost)} ETH for ${ready.length} wallet(s)`
    );
  }
  console.log("");
}

function buildReport(
  config,
  collection,
  payment,
  wallets,
  feeData,
  totalMintedAfter,
  startedAt,
  finishedAt
) {
  return {
    mode: "bulk-public-mint-standalone",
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
    totalMintedAfter:
      totalMintedAfter !== null ? totalMintedAfter.toString() : null,
    totalMintedExpected: (
      collection.totalMinted +
      BigInt(wallets.filter((wallet) => wallet.status === "minted").length)
    ).toString(),
    feeType: feeData.type,
    feeCap: feeCap(feeData).toString(),
    startedAt,
    finishedAt,
    privateKeysIncluded: false,
    wallets: wallets.map((wallet) => ({
      index: wallet.index,
      address: wallet.address,
      ipHash: wallet.ipHash,
      status: wallet.status,
      mintedBefore: wallet.minted.toString(),
      nativeBalance: wallet.nativeBalance.toString(),
      tokenBalance: payment.native ? null : wallet.tokenBalance.toString(),
      needsApproval: wallet.needsApproval,
      approveTx: wallet.approveTx,
      mintTx: wallet.mintTx,
      tokenId:
        wallet.tokenId !== null ? wallet.tokenId.toString() : null,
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
      // Not an NFT Transfer log.
    }
  }

  return null;
}

async function buildJobs(
  client,
  config,
  collection,
  payment,
  wallets
) {
  const ready = wallets.filter((wallet) => wallet.status === "ready");
  if (ready.length === 0) return [];

  const nonces = await mapLimit(
    ready,
    config.concurrency,
    async (wallet) => {
      let lastError = null;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          return await client.getTransactionCount({
            address: wallet.address,
            blockTag: "pending",
          });
        } catch (error) {
          lastError = error;
          await sleep(500 * 2 ** attempt);
        }
      }
      throw lastError;
    }
  );

  const jobs = [];
  const mintJobByWallet = new Map();

  ready.forEach((wallet, index) => {
    // viem returns the transaction count as a number. Convert it once so the
    // approval path can safely do `nonce += 1n` without mixing number/bigint.
    let nonce = BigInt(nonces[index]);

    if (wallet.needsApproval) {
      jobs.push({
        wallet,
        kind: "approve",
        nonce,
        to: payment.address,
        data: encodeFunctionData({
          abi: ERC20_ABI,
          functionName: "approve",
          args: [config.contract, collection.publicPrice],
        }),
        gas: APPROVE_GAS_LIMIT,
        value: 0n,
      });
      nonce += 1n;
    }

    const mintJob = {
      wallet,
      kind: "mint",
      nonce,
      to: config.contract,
      data: encodeFunctionData({
        abi: NFT_ABI,
        functionName: "publicMint",
        args: [1n, wallet.ipHash, wallet.signature],
      }),
      gas: MINT_GAS_LIMIT,
      value: payment.native ? collection.publicPrice : 0n,
    };
    jobs.push(mintJob);
    mintJobByWallet.set(wallet.index, mintJob);
  });

  return { jobs, mintJobByWallet };
}

async function signJobs(config, feeData, jobs) {
  await mapLimit(jobs, config.sendConcurrency, async (job) => {
    const tx = {
      to: job.to,
      data: job.data,
      gas: job.gas,
      nonce: job.nonce,
      value: job.value,
      chainId: TESTNET_CHAIN_ID,
    };

    if (feeData.type === "eip1559") {
      tx.maxFeePerGas = feeData.maxFeePerGas;
      tx.maxPriorityFeePerGas = feeData.maxPriorityFeePerGas;
    } else {
      tx.gasPrice = feeData.gasPrice;
    }

    job.serialized = await job.wallet.account.signTransaction(tx);
    job.hash = keccak256(job.serialized);
  });
}

function isRetryableSendError(error) {
  const message = describeError(error);
  if (/already known|known transaction/i.test(message)) return false;
  return /http request failed|fetch failed|timeout|timed out|429|too many requests|rate limit|502|503|504|socket|network|econnreset|econnrefused|gateway|temporarily unavailable/i.test(
    message
  );
}

async function sendOne(sendClient, job) {
  let lastError = null;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const hash = await sendClient.sendRawTransaction({
        serializedTransaction: job.serialized,
      });
      job.hash = hash;
      lastError = null;
      break;
    } catch (error) {
      const message = describeError(error);

      if (/already known|known transaction/i.test(message)) {
        // Already accepted; keep the locally computed hash.
        lastError = null;
        break;
      }

      // A transient HTTP failure can still mean the node accepted the tx.
      // Check the receipt for our locally computed hash before retrying.
      const receipt = await sendClient
        .getTransactionReceipt({ hash: job.hash })
        .catch(() => null);
      if (receipt) {
        lastError = null;
        break;
      }

      if (!isRetryableSendError(error) || attempt === 4) {
        lastError = error;
        break;
      }

      const waitMs = 500 * 2 ** attempt;
      console.log(
        `    send retry ${attempt + 1}/4 for ${shortAddress(job.wallet.address)} in ${waitMs}ms: ${message}`
      );
      await sleep(waitMs);
    }
  }

  if (lastError) {
    job.error = lastError;
    job.hash = null;
    return;
  }

  if (job.kind === "approve") {
    job.wallet.approveTx = job.hash;
  } else {
    job.wallet.mintTx = job.hash;
  }
}

async function sendJobs(client, config, jobs) {
  const sendClient = makeSendClient(config);
  const approveJobs = jobs.filter((job) => job.kind === "approve");
  const mintJobs = jobs.filter((job) => job.kind === "mint");

  // Phase 1: all approvals in parallel, then one batched receipt wait.
  if (approveJobs.length > 0) {
    await mapLimit(approveJobs, config.sendConcurrency, (job) =>
      sendOne(sendClient, job)
    );

    const approveHashes = approveJobs
      .filter((job) => job.hash)
      .map((job) => job.hash);

    if (approveHashes.length > 0) {
      const { receipts } = await waitForReceipts(
        client,
        config,
        approveHashes
      );

      for (const job of approveJobs) {
        const receipt = job.hash ? receipts.get(job.hash) : null;
        if (!receipt || receipt.status !== "success") {
          job.error = job.error ?? new Error("approval did not confirm");
          const mintJob = mintJobs.find(
            (candidate) => candidate.wallet.index === job.wallet.index
          );
          if (mintJob) {
            mintJob.error = new Error("approval did not confirm");
          }
        }
      }
    }
  }

  // Phase 2: all mints in parallel. Wallets whose approval failed are skipped.
  const mintJobsToSend = mintJobs.filter((job) => !job.error);
  await mapLimit(mintJobsToSend, config.sendConcurrency, (job) =>
    sendOne(sendClient, job)
  );
}

async function waitForReceipts(client, config, hashes) {
  const pending = new Set(hashes);
  const receipts = new Map();
  const deadline = Date.now() + config.timeoutMs;
  let lastReported = 0;

  while (pending.size > 0 && Date.now() < deadline) {
    const batch = [...pending];
    const results = await mapLimit(batch, config.concurrency, async (hash) => {
      try {
        return {
          hash,
          receipt: await client.getTransactionReceipt({ hash }),
        };
      } catch {
        return { hash, receipt: null };
      }
    });

    for (const { hash, receipt } of results) {
      if (receipt) {
        receipts.set(hash, receipt);
        pending.delete(hash);
      }
    }

    if (receipts.size - lastReported >= 50) {
      console.log(`Confirmed ${receipts.size}/${hashes.length}...`);
      lastReported = receipts.size;
    }

    if (pending.size > 0) await sleep(1000);
  }

  return { receipts, missing: [...pending] };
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
  if (ready.length === 0) return { completed: 0, failed: 0 };

  const feeData = await getFeeData(client);
  const { jobs, mintJobByWallet } = await buildJobs(
    client,
    config,
    collection,
    payment,
    wallets
  );

  console.log(`Signing ${jobs.length} transaction(s)...`);
  await signJobs(config, feeData, jobs);

  console.log(`Sending ${jobs.length} transaction(s)...`);
  await sendJobs(client, config, jobs);

  const hashes = jobs.filter((job) => job.hash).map((job) => job.hash);
  console.log(
    `Submitted ${hashes.length}/${jobs.length}. Waiting for receipts...`
  );

  const { receipts, missing } = await waitForReceipts(
    client,
    config,
    hashes
  );

  const receiptByHash = receipts;
  let completed = 0;
  let failed = 0;

  for (const wallet of ready) {
    const mintJob = mintJobByWallet.get(wallet.index);
    const approveJobs = jobs.filter(
      (job) => job.wallet.index === wallet.index && job.kind === "approve"
    );

    for (const approveJob of approveJobs) {
      if (approveJob.error) {
        wallet.reasons.push(
          `approve send failed: ${describeError(approveJob.error)}`
        );
      } else if (approveJob.hash) {
        const receipt = receiptByHash.get(approveJob.hash);
        if (!receipt) {
          wallet.reasons.push("approve receipt not found before timeout");
        } else if (receipt.status !== "success") {
          wallet.reasons.push("approve transaction reverted");
        }
      }
    }

    if (!mintJob) {
      wallet.status = "failed";
      wallet.reasons.push("no mint job was built");
      failed += 1;
      continue;
    }

    if (mintJob.error) {
      wallet.status = "failed";
      wallet.reasons.push(
        `mint send failed: ${describeError(mintJob.error)}`
      );
      failed += 1;
      continue;
    }

    const receipt = receiptByHash.get(mintJob.hash);
    if (!receipt) {
      wallet.status = "failed";
      wallet.reasons.push("mint receipt not found before timeout");
      failed += 1;
      continue;
    }

    if (receipt.status !== "success") {
      wallet.status = "failed";
      wallet.reasons.push("mint transaction reverted");
      failed += 1;
      continue;
    }

    wallet.status = "minted";
    wallet.tokenId = findMintedTokenId(
      receipt,
      config.contract,
      wallet.address
    );
    completed += 1;
  }

  if (missing.length > 0) {
    console.log(`Missing receipts: ${missing.length}`);
  }

  return { completed, failed };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = getConfig(args);

  console.log("Loading wallets from wallets.txt...");
  let wallets = readPrivateKeys(WALLETS_FILE).map((wallet, index) => ({
    ...wallet,
    index: index + 1,
  }));

  if (args.skip > 0) {
    wallets = wallets.slice(args.skip);
  }

  if (args.limit > 0) {
    wallets = wallets.slice(0, args.limit);
  }

  const client = makeReadClient(config);
  const collection = await readCollection(client, config);

  if (
    collection.trustedSigner.toLowerCase() !== config.signer.address.toLowerCase()
  ) {
    throw new Error(
      `The configured permit signer ${config.signer.address} does not match the contract's trustedSigner ${collection.trustedSigner}. Permits would be rejected.`
    );
  }

  const payment = await readPayment(client, collection.paymentToken);
  printHeader(config, collection, payment, wallets, args);

  const feeData = await getFeeData(client);

  console.log("Reading wallet state...");
  const stateful = await readAllWalletStates(
    client,
    config,
    collection,
    payment,
    wallets
  );

  console.log("Signing local permits...");
  await generateAndSignPermits(config, collection, stateful);

  evaluateWallets(stateful, collection, payment, feeData);
  printSummary(stateful, payment, feeData);

  const ready = stateful.filter((wallet) => wallet.status === "ready");
  const blocked = stateful.filter(
    (wallet) =>
      wallet.status !== "ready" && wallet.status !== "already-minted"
  );

  if (
    collection.totalMinted + BigInt(ready.length) >
    collection.maxSupply
  ) {
    throw new Error(
      `Not enough supply: ${collection.totalMinted.toString()} minted, ${ready.length} ready, max ${collection.maxSupply.toString()}.`
    );
  }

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
          feeData,
          null,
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

  if (blocked.length > 0 && !args.skipBlocked) {
    throw new Error(
      "Aborting before sending any transaction because at least one wallet is blocked. Fix the reasons above, remove those keys, or pass --skip-blocked."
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
  console.log(`Starting ${ready.length} parallel public mint(s)...`);
  console.log("");

  const { completed, failed } = await executeMints(
    client,
    config,
    collection,
    payment,
    stateful,
    args
  );

  const expectedTotalAfter = collection.totalMinted + BigInt(completed);
  let totalMintedAfter = null;

  // GIWA's public RPC can serve a stale totalMinted for a few seconds after a
  // batch confirms. Retry before writing the report so it does not undercount.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      totalMintedAfter = await client.readContract({
        address: config.contract,
        abi: NFT_ABI,
        functionName: "totalMinted",
      });
      if (totalMintedAfter >= expectedTotalAfter) break;
    } catch {
      // The report can still be written without the final supply read.
    }
    if (attempt < 9) await sleep(1_500);
  }

  const finishedAt = new Date().toISOString();
  const report = buildReport(
    config,
    collection,
    payment,
    stateful,
    feeData,
    totalMintedAfter,
    startedAt,
    finishedAt
  );
  writeReport(report, reportPath);

  console.log("");
  console.log("───────────────────────────────────────────────────────────────");
  console.log(`Minted: ${completed}   Failed: ${failed}`);
  console.log("───────────────────────────────────────────────────────────────");

  if (failed > 0) {
    for (const wallet of stateful.filter(
      (candidate) => candidate.status === "failed"
    )) {
      console.log(
        `  ${shortAddress(wallet.address)} — ${wallet.reasons[wallet.reasons.length - 1] ?? "failed"}`
      );
    }
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("");
  console.error(`Fatal: ${describeError(error)}`);
  process.exitCode = 1;
});
