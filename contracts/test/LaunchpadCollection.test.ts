import { expect } from "chai";
import pkg from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { concat, encodeAbiParameters, keccak256 } from "viem";

const { ethers } = pkg;

const OG = 0;
const WAITLIST = 1;
const PUBLIC = 2;
const ETH = ethers.ZeroAddress;
const ZERO_ROOT = ethers.ZeroHash;
const HOUR = 3600;
const price = (value: string) => ethers.parseEther(value);

type Hex = `0x${string}`;
const leaf = (wallet: string): Hex =>
  keccak256(keccak256(encodeAbiParameters([{ type: "address" }], [wallet as Hex])));
/** Two-wallet tree: each wallet's proof is the other one's leaf. */
function pair(a: string, b: string) {
  const [x, y] = [leaf(a), leaf(b)];
  return { root: keccak256(x < y ? concat([x, y]) : concat([y, x])), proofA: [y], proofB: [x] };
}

async function fixture(options: { supply?: number; token?: string; feeBps?: number } = {}) {
  const [owner, og, og2, wl, wl2, anyone] = await ethers.getSigners();
  const ogTree = pair(og.address, og2.address);
  const wlTree = pair(wl.address, wl2.address);
  const start = (await time.latest()) + HOUR;
  const phases = [
    { kind: OG, endTime: start + HOUR, maxPerWallet: 2, price: price("0.01"), merkleRoot: ogTree.root },
    { kind: WAITLIST, endTime: start + 2 * HOUR, maxPerWallet: 1, price: price("0.02"), merkleRoot: wlTree.root },
    { kind: PUBLIC, endTime: start + 3 * HOUR, maxPerWallet: 0, price: price("0.03"), merkleRoot: ZERO_ROOT },
  ];
  const Factory = await ethers.getContractFactory("LaunchpadCollection");
  const deploy = (overrides: { phases?: typeof phases; supply?: number; feeBps?: number; owner?: string; platform?: string } = {}) =>
    Factory.deploy(
      overrides.owner ?? owner.address, "Test Drop", "TEST", overrides.supply ?? options.supply ?? 100, options.token ?? ETH,
      "ipfs://cid/", ".json", start, overrides.phases ?? phases,
      overrides.platform ?? owner.address, overrides.feeBps ?? options.feeBps ?? 0,
    );
  const nft = await deploy();
  return { owner, og, og2, wl, wl2, anyone, ogTree, wlTree, start, phases, nft, deploy, Factory };
}

describe("LaunchpadCollection", () => {
  it("moves OG -> waitlist -> public on the clock alone", async () => {
    const { nft, og, wl, anyone, ogTree, wlTree, start } = await fixture();

    await expect(nft.connect(og).mint(OG, 1, ogTree.proofA, { value: price("0.01") }))
      .to.be.revertedWithCustomError(nft, "MintClosed");

    await time.increaseTo(start);
    await nft.connect(og).mint(OG, 2, ogTree.proofA, { value: price("0.02") });
    await expect(nft.connect(wl).mint(WAITLIST, 1, wlTree.proofA, { value: price("0.02") }))
      .to.be.revertedWithCustomError(nft, "PhaseChanged");

    // The exact second OG ends is the first second of the waitlist.
    await time.setNextBlockTimestamp(start + HOUR);
    await nft.connect(wl).mint(WAITLIST, 1, wlTree.proofA, { value: price("0.02") });
    await expect(nft.connect(og).mint(OG, 1, ogTree.proofA, { value: price("0.01") }))
      .to.be.revertedWithCustomError(nft, "PhaseChanged");

    await time.setNextBlockTimestamp(start + 2 * HOUR);
    await nft.connect(anyone).mint(PUBLIC, 5, [], { value: price("0.15") });

    await time.increaseTo(start + 3 * HOUR);
    await expect(nft.connect(anyone).mint(PUBLIC, 1, [], { value: price("0.03") }))
      .to.be.revertedWithCustomError(nft, "MintClosed");
    expect(await nft.totalMinted()).to.equal(8n);
  });

  it("only lets listed wallets into gated phases", async () => {
    const { nft, og, anyone, ogTree, wlTree, start } = await fixture();
    await time.increaseTo(start);
    const value = price("0.01");
    await expect(nft.connect(anyone).mint(OG, 1, [], { value })).to.be.revertedWithCustomError(nft, "NotAllowlisted");
    // Someone else's proof, and a proof for the wrong list.
    await expect(nft.connect(anyone).mint(OG, 1, ogTree.proofA, { value })).to.be.revertedWithCustomError(nft, "NotAllowlisted");
    await expect(nft.connect(og).mint(OG, 1, wlTree.proofA, { value })).to.be.revertedWithCustomError(nft, "NotAllowlisted");
  });

  it("enforces wallet limits per phase, supply and exact payment", async () => {
    const { nft, og, anyone, ogTree, start } = await fixture({ supply: 3 });
    await time.increaseTo(start);
    await expect(nft.connect(og).mint(OG, 0, ogTree.proofA)).to.be.revertedWithCustomError(nft, "ZeroQuantity");
    await expect(nft.connect(og).mint(OG, 1, ogTree.proofA, { value: 1n })).to.be.revertedWithCustomError(nft, "WrongPayment");
    await expect(nft.connect(og).mint(OG, 3, ogTree.proofA, { value: price("0.03") }))
      .to.be.revertedWithCustomError(nft, "ExceedsWalletCap");
    await nft.connect(og).mint(OG, 2, ogTree.proofA, { value: price("0.02") });
    await expect(nft.connect(og).mint(OG, 1, ogTree.proofA, { value: price("0.01") }))
      .to.be.revertedWithCustomError(nft, "ExceedsWalletCap");

    await time.increaseTo(start + 2 * HOUR);
    await expect(nft.connect(anyone).mint(PUBLIC, 2, [], { value: price("0.06") })).to.be.revertedWithCustomError(nft, "ExceedsSupply");
    await expect(nft.connect(anyone).mint(PUBLIC, ethers.MaxUint256, [])).to.be.revertedWithCustomError(nft, "ExceedsSupply");
    // An OG wallet still gets its public allowance.
    await nft.connect(og).mint(PUBLIC, 1, [], { value: price("0.03") });
    expect(await nft.mintedBy(og.address)).to.deep.equal([2n, 0n, 1n]);
  });

  it("rejects invalid schedules", async () => {
    const { nft, phases, start, deploy, Factory } = await fixture();
    const [ogPhase, wlPhase, publicPhase] = phases;
    const bad = [
      [...phases, publicPhase],
      [wlPhase, { ...ogPhase, endTime: start + 3 * HOUR }],
      [ogPhase, { ...ogPhase, endTime: start + 2 * HOUR }],
      [{ ...ogPhase, endTime: start }],
      [ogPhase, { ...wlPhase, endTime: ogPhase.endTime }],
      [{ ...ogPhase, merkleRoot: ZERO_ROOT }],
      [{ ...ogPhase, maxPerWallet: 0 }],
      [{ ...publicPhase, merkleRoot: ogPhase.merkleRoot }],
    ];
    for (const schedule of bad) {
      await expect(nft.setPhases(start, schedule)).to.be.revertedWithCustomError(nft, "InvalidPhases");
    }
    await expect(deploy({ supply: 0 })).to.be.revertedWithCustomError(Factory, "InvalidSupply");
  });

  it("lets the owner reschedule, and nobody else", async () => {
    const { nft, og, anyone, phases, ogTree, start } = await fixture();
    await time.increaseTo(start);
    await nft.connect(og).mint(OG, 2, ogTree.proofA, { value: price("0.02") });

    const publicOnly = [{ ...phases[2], endTime: start + 9 * HOUR, price: 0n, maxPerWallet: 1 }];
    await expect(nft.connect(anyone).setPhases(start, publicOnly)).to.be.revertedWithCustomError(nft, "OwnableUnauthorizedAccount");
    await nft.setPhases(start, publicOnly);
    await nft.connect(anyone).mint(PUBLIC, 1, []);

    const info = await nft.launchInfo();
    expect(info.phases.length).to.equal(1);
    expect(info.totalMinted).to.equal(3n);
    // Rescheduling does not reset anyone's count.
    expect((await nft.mintedBy(og.address))[0]).to.equal(2n);
  });

  it("can be deployed without phases, scheduled later and closed again", async () => {
    const { deploy, anyone, owner, phases, start } = await fixture();
    const nft = await deploy({ phases: [] });
    expect((await nft.launchInfo()).phases.length).to.equal(0);
    await time.increaseTo(start);
    await expect(nft.connect(anyone).mint(PUBLIC, 1, [])).to.be.revertedWithCustomError(nft, "MintClosed");
    await nft.ownerMint(owner.address, 1);

    await nft.setPhases(start, [{ ...phases[2], price: 0n }]);
    await nft.connect(anyone).mint(PUBLIC, 1, []);
    await nft.setPhases(0, []);
    await expect(nft.connect(anyone).mint(PUBLIC, 1, [])).to.be.revertedWithCustomError(nft, "MintClosed");
  });

  it("lets the owner change the supply, but never up after the first mint", async () => {
    const { nft, owner, anyone } = await fixture();
    await expect(nft.connect(anyone).setMaxSupply(5)).to.be.revertedWithCustomError(nft, "OwnableUnauthorizedAccount");
    await expect(nft.setMaxSupply(0)).to.be.revertedWithCustomError(nft, "InvalidSupply");
    await expect(nft.setMaxSupply(200)).to.emit(nft, "MaxSupplyUpdated").withArgs(200);

    await nft.ownerMint(owner.address, 3);
    await expect(nft.setMaxSupply(201)).to.be.revertedWithCustomError(nft, "InvalidSupply");
    await expect(nft.setMaxSupply(2)).to.be.revertedWithCustomError(nft, "InvalidSupply");
    await nft.setMaxSupply(3);
    expect((await nft.launchInfo()).maxSupply).to.equal(3n);
    await expect(nft.ownerMint(owner.address, 1)).to.be.revertedWithCustomError(nft, "ExceedsSupply");
  });

  it("charges an ERC20 and withdraws both kinds of proceeds", async () => {
    const token = await (await ethers.getContractFactory("MockToken")).deploy();
    const { nft, owner, anyone, start } = await fixture({ token: await token.getAddress() });
    await token.mint(anyone.address, price("1"));
    await token.connect(anyone).approve(await nft.getAddress(), price("0.06"));
    await time.increaseTo(start + 2 * HOUR);
    await expect(nft.connect(anyone).mint(PUBLIC, 2, [], { value: 1n })).to.be.revertedWithCustomError(nft, "WrongPayment");
    await nft.connect(anyone).mint(PUBLIC, 2, []);
    await expect(nft.connect(anyone).withdrawToken(await token.getAddress(), anyone.address))
      .to.be.revertedWithCustomError(nft, "OwnableUnauthorizedAccount");
    await expect(nft.withdrawToken(await token.getAddress(), owner.address))
      .to.changeTokenBalance(token, owner, price("0.06"));

    const eth = await fixture();
    await time.increaseTo(eth.start + 2 * HOUR);
    await eth.nft.connect(eth.anyone).mint(PUBLIC, 1, [], { value: price("0.03") });
    await expect(eth.nft.withdraw(eth.owner.address)).to.changeEtherBalance(eth.owner, price("0.03"));
  });

  it("keeps the platform fee apart from the creator's earnings", async () => {
    const { deploy, owner: platform, og: creator, anyone, start } = await fixture();
    const nft = await deploy({ owner: creator.address });
    expect(await nft.platformFee()).to.deep.equal([platform.address, 0n, 0n]);
    await time.increaseTo(start + 2 * HOUR);
    const mint = () => nft.connect(anyone).mint(PUBLIC, 1, [], { value: price("0.03") });

    // Off by default, and turning it on leaves earlier mints alone.
    await mint();
    await expect(nft.connect(creator).setPlatformFee(0)).to.be.revertedWithCustomError(nft, "NotPlatform");
    await expect(nft.setPlatformFee(1001)).to.be.revertedWithCustomError(nft, "InvalidFee");
    await nft.setPlatformFee(500);
    await mint();
    expect(await nft.feesOwed()).to.equal(price("0.0015"));

    // Turned off again: what was collected stays the platform's.
    await nft.setPlatformFee(0);
    await mint();
    await expect(nft.connect(creator).withdraw(creator.address)).to.changeEtherBalance(creator, price("0.0885"));
    await expect(nft.connect(creator).withdraw(creator.address)).to.changeEtherBalance(creator, 0n);
    await expect(nft.connect(creator).withdrawFees(creator.address)).to.be.revertedWithCustomError(nft, "NotPlatform");
    await expect(nft.withdrawFees(platform.address)).to.changeEtherBalance(platform, price("0.0015"));
    expect(await nft.feesOwed()).to.equal(0n);

    await nft.setPlatform(anyone.address);
    await expect(nft.setPlatformFee(1)).to.be.revertedWithCustomError(nft, "NotPlatform");
    // The platform does not have to be the wallet that deploys.
    expect(await (await deploy({ platform: creator.address })).platform()).to.equal(creator.address);
    await expect(deploy({ platform: ETH })).to.be.revertedWithCustomError(nft, "ZeroAddress");
    await expect(deploy({ feeBps: 1001 })).to.be.revertedWithCustomError(nft, "InvalidFee");
  });

  it("takes the platform fee in the ERC20 mints are paid in", async () => {
    const token = await (await ethers.getContractFactory("MockToken")).deploy();
    const address = await token.getAddress();
    const { nft, owner, og, anyone, start } = await fixture({ token: address, feeBps: 1000 });
    await token.mint(anyone.address, price("0.03"));
    await token.connect(anyone).approve(await nft.getAddress(), price("0.03"));
    await time.increaseTo(start + 2 * HOUR);
    await nft.connect(anyone).mint(PUBLIC, 1, []);
    // Fees first, then earnings: neither order takes the other's share.
    await expect(nft.withdrawFees(og.address)).to.changeTokenBalance(token, og, price("0.003"));
    await expect(nft.withdrawToken(address, owner.address)).to.changeTokenBalance(token, owner, price("0.027"));
  });

  it("builds token URIs from the base and suffix", async () => {
    const { nft, owner, anyone } = await fixture();
    await nft.ownerMint(owner.address, 1);
    expect(await nft.tokenURI(1)).to.equal("ipfs://cid/1.json");
    await nft.setBaseURI("ipfs://other/", "");
    expect(await nft.tokenURI(1)).to.equal("ipfs://other/1");
    expect(await nft.metadataURI()).to.deep.equal(["ipfs://other/", ""]);
    await expect(nft.tokenURI(2)).to.be.revertedWithCustomError(nft, "URIQueryForNonexistentToken");
    await expect(nft.connect(anyone).ownerMint(anyone.address, 1)).to.be.revertedWithCustomError(nft, "OwnableUnauthorizedAccount");
  });
});
