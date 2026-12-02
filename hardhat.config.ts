import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";
import * as dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

// Local end-to-end runs (scripts/e2e) start `hardhat node` with known keys so
// the browser's mock wallet can send transactions and sign admin messages.
// Never set in deploys: without it the in-process network keeps its defaults.
const e2eKeys = (process.env.E2E_PRIVATE_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.34",
    settings: {
      viaIR: true,
      // GIWA is an OP Stack chain (post-Ecotone) — enable Cancun so OpenZeppelin 5.4's
      // mcopy-based utils compile.
      evmVersion: "cancun",
      optimizer: {
        enabled: true,
        runs: 200,
      },
    },
  },
  networks: {
    hardhat: {
      chainId: 91342,
      // Contracts compile with evmVersion "cancun" (GIWA is post-Ecotone), so
      // the local test chain must support Cancun opcodes too.
      hardfork: "cancun",
      initialBaseFeePerGas: 0,
      ...(e2eKeys.length
        ? {
            accounts: e2eKeys.map((privateKey) => ({
              privateKey,
              balance: "10000000000000000000000",
            })),
          }
        : {}),
    },
    giwaSepolia: {
      url: process.env.RPC_URL || process.env.NEXT_PUBLIC_RPC_URL || "https://sepolia-rpc.giwa.io",
      chainId: 91342,
      accounts: process.env.DEPLOYER_PRIVATE_KEY ? [process.env.DEPLOYER_PRIVATE_KEY] : [],
    },
  },
  etherscan: {
    // GIWA Sepolia uses a Blockscout-style explorer; API key is not required.
    apiKey: {
      giwaSepolia: process.env.ETHERSCAN_API_KEY || "abc",
    },
    customChains: [
      {
        network: "giwaSepolia",
        chainId: 91342,
        urls: {
          apiURL: "https://sepolia-explorer.giwa.io/api",
          browserURL: "https://sepolia-explorer.giwa.io",
        },
      },
    ],
  },
  sourcify: {
    enabled: false,
  },
  paths: {
    sources: "./contracts",
    tests: "./contracts/test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
};

export default config;
