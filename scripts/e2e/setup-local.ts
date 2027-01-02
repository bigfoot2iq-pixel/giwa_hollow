import pkg from "hardhat";
import { writeFileSync } from "node:fs";
const { ethers, network } = pkg;

/**
 * Seeds a local `hardhat node` for marketplace end-to-end tests:
 * Multicall3 at its canonical address, a mock ARIWA ERC-20, the real AriwaNFT
 * (pointing at the live Pinata metadata so the art is real), an ARIWA/ETH
 * pool, a second mock collection, and AriwaMarketplace with ARIWA launched.
 *
 * Run: npx hardhat run scripts/e2e/setup-local.ts --network localhost
 * Writes the app env to scripts/e2e/.env.e2e (git-ignored by .env*).
 */

const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const BASE_URI = "https://gateway.pinata.cloud/ipfs/bafybeiaur5jmgea7fqpcetz5jy6xpdwllxk5dbfpzfogyxx2qsuj2d65ya/";

async function main() {
  const signers = await ethers.getSigners();
  const [admin, seller, buyer, bidder] = signers;
  console.log("admin ", admin.address);
  console.log("seller", seller.address);
  console.log("buyer ", buyer.address);
  console.log("bidder", bidder.address);

  // Multicall3: copy the deployed bytecode from GIWA Sepolia.
  // It is the same on every chain, so another one will do while GIWA's RPC is down.
  let code: string | undefined;
  for (const rpc of ["https://sepolia-rpc.giwa.io", "https://ethereum-rpc.publicnode.com"]) {
    code = await fetch(rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getCode", params: [MULTICALL3, "latest"] }),
    }).then((r) => r.json()).then((j) => j.result as string | undefined).catch(() => undefined);
    if (code) break;
  }
  if (!code) throw new Error("Could not fetch the Multicall3 bytecode.");
  await network.provider.send("hardhat_setCode", [MULTICALL3, code]);

  const Token = await ethers.getContractFactory("MockToken");
  const token = await Token.deploy();
  const tokenAddress = await token.getAddress();
  for (const s of [admin, seller, buyer, bidder]) await token.mint(s.address, ethers.parseEther("100000"));

  const Nft = await ethers.getContractFactory("AriwaNFT");
  const nft = await Nft.deploy(admin.address, BASE_URI);
  const nftAddress = await nft.getAddress();
  // ids 1-4 seller, 5-8 buyer, 9-12 admin, 13-14 bidder
  await nft.ownerMint(seller.address, 4);
  await nft.ownerMint(buyer.address, 4);
  await nft.ownerMint(admin.address, 4);
  await nft.ownerMint(bidder.address, 2);

  const Pool = await ethers.getContractFactory("AriwaSwapPool");
  const pool = await Pool.deploy(tokenAddress, 30);
  const poolAddress = await pool.getAddress();
  await token.approve(poolAddress, ethers.parseEther("50000"));
  await pool.addLiquidity(ethers.parseEther("50000"), { value: ethers.parseEther("5") }); // 10,000 ARIWA/ETH

  const Mock = await ethers.getContractFactory("MockNFT");
  const other = await Mock.deploy("Hollow Test", "HOLLOW");
  const otherAddress = await other.getAddress();
  for (let id = 1; id <= 6; id++) await other.mint(id <= 3 ? seller.address : buyer.address, id);

  const Market = await ethers.getContractFactory("AriwaMarketplace");
  const market = await Market.deploy(admin.address, admin.address, 250, [tokenAddress]);
  const marketAddress = await market.getAddress();
  const deployBlock = await ethers.provider.getBlockNumber();
  await market.addCollection(
    nftAddress,
    500,
    admin.address,
    JSON.stringify({
      name: "ARIWA",
      slug: "ariwa",
      description: "The first PFP collection on GIWA: 2,222 soft 3D residents (local E2E copy).",
      image: "/brand/ariwa-icon.webp",
      banner: "/brand/ariwa-banner.jpg",
      website: "https://www.ariwa.xyz",
      x: "https://x.com/ARIWA_on_Giwa",
      telegram: "https://t.me/ARIWA_Official",
      manifest: "/marketplace/ariwa/manifest.json",
      thumbnail: "/marketplace/ariwa/thumbs/{id}.webp",
      startTokenId: 1,
      featured: true,
      verified: true,
    }),
  );

  const env = [
    `NEXT_PUBLIC_RPC_URL=http://127.0.0.1:8545`,
    `NEXT_PUBLIC_FALLBACK_RPC_URL=http://127.0.0.1:8545`,
    `RPC_URL=http://127.0.0.1:8545`,
    `GIWA_FALLBACK_RPC_URL=http://127.0.0.1:8545`,
    `NEXT_PUBLIC_MARKETPLACE_INDEXER=rpc`,
    `NEXT_PUBLIC_MARKETPLACE_ADDRESS=${marketAddress}`,
    `NEXT_PUBLIC_MARKETPLACE_DEPLOY_BLOCK=${deployBlock}`,
    `NEXT_PUBLIC_HOLLOW_TOKEN_ADDRESS=${tokenAddress}`,
    `NEXT_PUBLIC_LAUNCHPAD_NFT_ADDRESS=${nftAddress}`,
    `NEXT_PUBLIC_SWAP_POOL_ADDRESS=${poolAddress}`,
    `NEXT_PUBLIC_E2E_WALLET=1`,
    `NEXT_PUBLIC_E2E_ACCOUNTS=${[admin, seller, buyer, bidder].map((s) => s.address).join(",")}`,
    `E2E_OTHER_COLLECTION=${otherAddress}`,
  ].join("\n");
  writeFileSync("scripts/e2e/.env.e2e", env + "\n");
  console.log("\n" + env);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
