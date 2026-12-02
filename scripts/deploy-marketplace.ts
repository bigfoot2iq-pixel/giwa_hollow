import pkg from "hardhat";
const { ethers } = pkg;

/**
 * Deploys AriwaMarketplace and launches the ARIWA collection on it.
 *
 * Constructor: (initialOwner, feeRecipient, feeBps, erc20Currencies[])
 *
 * Env:
 *   MARKETPLACE_OWNER          admin that curates collections (default NEXT_PUBLIC_ADMIN_WALLET, then deployer)
 *   MARKETPLACE_FEE_RECIPIENT  platform fee receiver (default: owner)
 *   MARKETPLACE_FEE_BPS        platform fee in bps (default 250 = 2.5%, max 1000)
 *   NEXT_PUBLIC_HOLLOW_TOKEN_ADDRESS  ARIWA, accepted next to ETH
 *   NEXT_PUBLIC_LAUNCHPAD_NFT_ADDRESS ARIWA NFT, launched right after deploy
 *   MARKETPLACE_ARIWA_ROYALTY_BPS     creator earnings on ARIWA (default 0)
 *   MARKETPLACE_ARIWA_ROYALTY_RECEIVER  receiver for those earnings (default: owner)
 *
 * The ARIWA launch needs the deployer to be the owner. When MARKETPLACE_OWNER
 * is another wallet, the script deploys with the deployer as owner, launches
 * ARIWA, then transfers ownership.
 *
 * Run: npx hardhat run scripts/deploy-marketplace.ts --network giwaSepolia
 */

export const ARIWA_COLLECTION_METADATA = {
  name: "ARIWA",
  slug: "ariwa",
  image: "/brand/ariwa-icon.webp",
  banner: "/brand/ariwa-banner.jpg",
  website: "https://www.ariwa.xyz",
  x: "https://x.com/ARIWA_on_Giwa",
  telegram: "https://t.me/ARIWA_Official",
  manifest: "/marketplace/ariwa/manifest.json",
  thumbnail: "/marketplace/ariwa/thumbs/{id}.webp",
  startTokenId: 1,
  supply: 2222,
  featured: true,
  verified: true,
};

async function main() {
  const [deployer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();

  const finalOwner =
    process.env.MARKETPLACE_OWNER || process.env.NEXT_PUBLIC_ADMIN_WALLET || deployer.address;
  if (!ethers.isAddress(finalOwner)) throw new Error(`Invalid MARKETPLACE_OWNER: ${finalOwner}`);

  const feeRecipient = process.env.MARKETPLACE_FEE_RECIPIENT || finalOwner;
  const feeBps = Number(process.env.MARKETPLACE_FEE_BPS || "250");
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 1000) throw new Error("MARKETPLACE_FEE_BPS must be 0..1000");

  const ariwaToken = process.env.NEXT_PUBLIC_HOLLOW_TOKEN_ADDRESS || "";
  const currencies = ariwaToken && ethers.isAddress(ariwaToken) ? [ariwaToken] : [];
  const ariwaNft = process.env.NEXT_PUBLIC_LAUNCHPAD_NFT_ADDRESS || "";

  console.log(`Network:        ${network.name} (${network.chainId})`);
  console.log(`Deployer:       ${deployer.address}`);
  console.log(`Owner:          ${finalOwner}`);
  console.log(`Fee:            ${feeBps} bps -> ${feeRecipient}`);
  console.log(`Currencies:     ETH${currencies.length ? `, ${currencies.join(", ")}` : ""}`);

  const Market = await ethers.getContractFactory("AriwaMarketplace");
  const market = await Market.deploy(deployer.address, feeRecipient, feeBps, currencies);
  const deployTx = market.deploymentTransaction();
  await market.waitForDeployment();
  const receipt = await deployTx?.wait();
  const address = await market.getAddress();
  console.log(`\nAriwaMarketplace: ${address}`);
  console.log(`Deploy block:     ${receipt?.blockNumber}`);

  if (ariwaNft && ethers.isAddress(ariwaNft)) {
    const royaltyBps = Number(process.env.MARKETPLACE_ARIWA_ROYALTY_BPS || "0");
    const royaltyReceiver =
      royaltyBps > 0 ? process.env.MARKETPLACE_ARIWA_ROYALTY_RECEIVER || finalOwner : ethers.ZeroAddress;
    const tx = await market.addCollection(ariwaNft, royaltyBps, royaltyReceiver, JSON.stringify(ARIWA_COLLECTION_METADATA));
    await tx.wait();
    console.log(`Launched ARIWA NFT ${ariwaNft} (creator earnings ${royaltyBps} bps)`);
  }

  if (finalOwner.toLowerCase() !== deployer.address.toLowerCase()) {
    const tx = await market.transferOwnership(finalOwner);
    await tx.wait();
    console.log(`Ownership transferred to ${finalOwner}`);
  }

  console.log("\nAdd to .env.local:");
  console.log(`NEXT_PUBLIC_MARKETPLACE_ADDRESS=${address}`);
  console.log(`NEXT_PUBLIC_MARKETPLACE_DEPLOY_BLOCK=${receipt?.blockNumber}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
