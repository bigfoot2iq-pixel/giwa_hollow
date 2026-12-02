import { expect } from "chai";
import pkg from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";

const { ethers } = pkg;

const ONE = ethers.parseEther("1");
const NATIVE = ethers.ZeroAddress;
const DAY = 24 * 60 * 60;
const META = JSON.stringify({ name: "ARIWA", slug: "ariwa" });

async function expiryIn(seconds = 7 * DAY) {
  return BigInt((await time.latest()) + seconds);
}

async function deployFixture() {
  const [owner, feeTo, creator, seller, buyer, bidder, other] = await ethers.getSigners();

  const Token = await ethers.getContractFactory("MockToken");
  const token = await Token.deploy();
  const tokenAddress = await token.getAddress();

  const NFT = await ethers.getContractFactory("MockNFT");
  const nft = await NFT.deploy("Residents", "RES");
  const nftAddress = await nft.getAddress();
  const other721 = await NFT.deploy("Other", "OTH");

  const Market = await ethers.getContractFactory("AriwaMarketplace");
  const market = await Market.deploy(owner.address, feeTo.address, 250, [tokenAddress]);
  const marketAddress = await market.getAddress();

  // 5% creator earnings to `creator`
  await market.addCollection(nftAddress, 500, creator.address, META);

  for (let id = 1; id <= 5; id++) await nft.mint(seller.address, id);
  await nft.mint(buyer.address, 6);
  await nft.connect(seller).setApprovalForAll(marketAddress, true);
  await nft.connect(buyer).setApprovalForAll(marketAddress, true);

  for (const who of [buyer, bidder, seller]) {
    await token.mint(who.address, ONE * 1000n);
  }

  return { owner, feeTo, creator, seller, buyer, bidder, other, token, tokenAddress, nft, nftAddress, other721, market, marketAddress };
}

describe("AriwaMarketplace", function () {
  describe("admin", function () {
    it("stores config and curated collections", async function () {
      const { market, nftAddress, tokenAddress, feeTo } = await loadFixture(deployFixture);
      expect(await market.feeBps()).to.equal(250);
      expect(await market.feeRecipient()).to.equal(feeTo.address);
      expect(await market.getCurrencies()).to.deep.equal([NATIVE, tokenAddress]);
      const [addresses, data] = await market.getCollections();
      expect(addresses).to.deep.equal([nftAddress]);
      expect(data[0].enabled).to.equal(true);
      expect(data[0].royaltyBps).to.equal(500);
      expect(data[0].metadata).to.equal(META);
    });

    it("only the owner can add or update collections", async function () {
      const { market, other, other721, nftAddress } = await loadFixture(deployFixture);
      await expect(market.connect(other).addCollection(await other721.getAddress(), 0, NATIVE, "{}"))
        .to.be.revertedWithCustomError(market, "OwnableUnauthorizedAccount");
      await expect(market.connect(other).updateCollection(nftAddress, false, 0, NATIVE, "{}"))
        .to.be.revertedWithCustomError(market, "OwnableUnauthorizedAccount");
    });

    it("rejects non-ERC721 contracts, duplicates and bad royalties", async function () {
      const { market, tokenAddress, nftAddress, other721, creator } = await loadFixture(deployFixture);
      await expect(market.addCollection(tokenAddress, 0, NATIVE, "{}")).to.be.revertedWithCustomError(market, "NotERC721");
      await expect(market.addCollection(creator.address, 0, NATIVE, "{}")).to.be.revertedWithCustomError(market, "NotERC721");
      await expect(market.addCollection(nftAddress, 0, NATIVE, "{}")).to.be.revertedWithCustomError(market, "CollectionExists");
      const o = await other721.getAddress();
      await expect(market.addCollection(o, 1001, creator.address, "{}")).to.be.revertedWithCustomError(market, "InvalidRoyalty");
      await expect(market.addCollection(o, 100, NATIVE, "{}")).to.be.revertedWithCustomError(market, "InvalidRoyalty");
    });

    it("caps the platform fee", async function () {
      const { market, feeTo } = await loadFixture(deployFixture);
      await expect(market.setFee(1001, feeTo.address)).to.be.revertedWithCustomError(market, "InvalidFee");
      await expect(market.setFee(100, NATIVE)).to.be.revertedWithCustomError(market, "ZeroAddress");
      await market.setFee(100, feeTo.address);
      expect(await market.feeBps()).to.equal(100);
    });
  });

  describe("listings", function () {
    it("lists, replaces and cancels", async function () {
      const { market, nftAddress, seller } = await loadFixture(deployFixture);
      const exp = await expiryIn();
      await expect(market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE, exp))
        .to.emit(market, "Listed")
        .withArgs(nftAddress, 1, 1, seller.address, NATIVE, ONE, exp);
      expect(await market.tokenListing(nftAddress, 1)).to.equal(1);

      // Relisting replaces the old listing.
      await expect(market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE * 2n, exp))
        .to.emit(market, "ListingCancelled")
        .withArgs(nftAddress, 1, 1, seller.address);
      expect(await market.tokenListing(nftAddress, 1)).to.equal(2);

      const [ids, , valid, total] = await market.getCollectionListings(nftAddress, 0, 50);
      expect(ids).to.deep.equal([2n]);
      expect(valid).to.deep.equal([true]);
      expect(total).to.equal(1);

      await market.connect(seller).cancelListing(2);
      expect(await market.tokenListing(nftAddress, 1)).to.equal(0);
      const [, , , after] = await market.getCollectionListings(nftAddress, 0, 50);
      expect(after).to.equal(0);
    });

    it("validates listing input", async function () {
      const { market, nftAddress, seller, buyer, other721, nft, marketAddress } = await loadFixture(deployFixture);
      const exp = await expiryIn();
      await expect(market.connect(buyer).createListing(nftAddress, 1, NATIVE, ONE, exp)).to.be.revertedWithCustomError(market, "NotTokenOwner");
      await expect(market.connect(seller).createListing(nftAddress, 1, NATIVE, 0, exp)).to.be.revertedWithCustomError(market, "InvalidPrice");
      await expect(market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE, BigInt(await time.latest()))).to.be.revertedWithCustomError(market, "InvalidExpiry");
      await expect(market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE, await expiryIn(366 * DAY))).to.be.revertedWithCustomError(market, "InvalidExpiry");
      await expect(market.connect(seller).createListing(nftAddress, 1, seller.address, ONE, exp)).to.be.revertedWithCustomError(market, "CurrencyNotAllowed");
      await expect(market.connect(seller).createListing(await other721.getAddress(), 1, NATIVE, ONE, exp)).to.be.revertedWithCustomError(market, "UnknownCollection");
      await nft.connect(seller).setApprovalForAll(marketAddress, false);
      await expect(market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE, exp)).to.be.revertedWithCustomError(market, "NotApproved");
      // single-token approval is enough
      await nft.connect(seller).approve(marketAddress, 1);
      await expect(market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE, exp)).to.emit(market, "Listed");
    });

    it("bulk lists in one transaction", async function () {
      const { market, nftAddress, seller, tokenAddress } = await loadFixture(deployFixture);
      const exp = await expiryIn();
      await market.connect(seller).createListings([
        { collection: nftAddress, tokenId: 1, currency: NATIVE, price: ONE, expiry: exp },
        { collection: nftAddress, tokenId: 2, currency: tokenAddress, price: ONE * 50n, expiry: exp },
      ]);
      const [ids, listings, , total] = await market.getSellerListings(seller.address, 0, 10);
      expect(total).to.equal(2);
      expect(ids).to.deep.equal([1n, 2n]);
      expect(listings[1].currency).to.equal(tokenAddress);
    });

    it("only lets others clear stale listings", async function () {
      const { market, nftAddress, seller, other, nft } = await loadFixture(deployFixture);
      await market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE, await expiryIn());
      await expect(market.connect(other).cancelListing(1)).to.be.revertedWithCustomError(market, "NotAuthorized");

      // A paused collection is not "stale": others still cannot wipe it.
      await market.updateCollection(nftAddress, false, 500, (await ethers.getSigners())[2].address, META);
      await expect(market.connect(other).cancelListing(1)).to.be.revertedWithCustomError(market, "NotAuthorized");
      await market.updateCollection(nftAddress, true, 500, (await ethers.getSigners())[2].address, META);

      // Token moved away: the listing is stale and anyone can clear it.
      await nft.connect(seller).transferFrom(seller.address, other.address, 1);
      expect(await market.isListingValid(1)).to.equal(false);
      await expect(market.connect(other).cancelListing(1)).to.emit(market, "ListingCancelled");
    });

    it("lets the new owner list a token that still has a stale listing", async function () {
      const { market, nftAddress, seller, other, nft, marketAddress } = await loadFixture(deployFixture);
      await market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE, await expiryIn());
      await nft.connect(seller).transferFrom(seller.address, other.address, 1);
      await nft.connect(other).setApprovalForAll(marketAddress, true);
      await expect(market.connect(other).createListing(nftAddress, 1, NATIVE, ONE * 3n, await expiryIn()))
        .to.emit(market, "ListingCancelled").withArgs(nftAddress, 1, 1, seller.address);
      expect(await market.tokenListing(nftAddress, 1)).to.equal(2);
    });
  });

  describe("buying", function () {
    it("buys with ETH and splits fee, creator earnings and proceeds", async function () {
      const { market, nft, nftAddress, seller, buyer, feeTo, creator } = await loadFixture(deployFixture);
      await market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE, await expiryIn());

      await expect(market.connect(buyer).buy(1, { value: ONE - 1n })).to.be.revertedWithCustomError(market, "WrongPayment");

      const tx = market.connect(buyer).buy(1, { value: ONE });
      await expect(tx).to.emit(market, "Sale").withArgs(nftAddress, 1, buyer.address, seller.address, NATIVE, ONE, 1, 0);
      await expect(tx).to.changeEtherBalances(
        [buyer, seller, feeTo, creator],
        [-ONE, ONE - ONE / 40n - ONE / 20n, ONE / 40n, ONE / 20n],
      );
      expect(await nft.ownerOf(1)).to.equal(buyer.address);
      expect(await market.tokenListing(nftAddress, 1)).to.equal(0);
      expect(await market.salesCount(nftAddress)).to.equal(1);
      expect(await market.volume(nftAddress, NATIVE)).to.equal(ONE);
      const last = await market.lastSale(nftAddress, 1);
      expect(last.price).to.equal(ONE);

      await expect(market.connect(buyer).buy(1, { value: ONE })).to.be.revertedWithCustomError(market, "ListingInactive");
    });

    it("buys with ARIWA through an allowance", async function () {
      const { market, token, tokenAddress, nft, nftAddress, marketAddress, seller, buyer, feeTo, creator } = await loadFixture(deployFixture);
      const price = ONE * 100n;
      await market.connect(seller).createListing(nftAddress, 2, tokenAddress, price, await expiryIn());

      await expect(market.connect(buyer).buy(1, { value: 1 })).to.be.revertedWithCustomError(market, "WrongPayment");
      await expect(market.connect(buyer).buy(1)).to.be.reverted; // no allowance

      await token.connect(buyer).approve(marketAddress, price);
      await expect(market.connect(buyer).buy(1)).to.changeTokenBalances(
        token,
        [buyer, seller, feeTo, creator],
        [-price, price - price / 40n - price / 20n, price / 40n, price / 20n],
      );
      expect(await nft.ownerOf(2)).to.equal(buyer.address);
      expect(await market.volume(nftAddress, tokenAddress)).to.equal(price);
    });

    it("refuses expired, self and stale purchases", async function () {
      const { market, nft, nftAddress, seller, buyer, other } = await loadFixture(deployFixture);
      await market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE, await expiryIn(DAY));
      await expect(market.connect(seller).buy(1, { value: ONE })).to.be.revertedWithCustomError(market, "OwnTokenOrOffer");

      await market.connect(seller).createListing(nftAddress, 2, NATIVE, ONE, await expiryIn());
      await nft.connect(seller).transferFrom(seller.address, other.address, 2);
      await expect(market.connect(buyer).buy(2, { value: ONE })).to.be.revertedWithCustomError(market, "ListingInvalid");

      await time.increase(DAY + 1);
      await expect(market.connect(buyer).buy(1, { value: ONE })).to.be.revertedWithCustomError(market, "ListingExpired");
    });

    it("blocks trading on a paused collection and when the market is paused", async function () {
      const { market, nftAddress, seller, buyer, creator } = await loadFixture(deployFixture);
      await market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE, await expiryIn());
      await market.updateCollection(nftAddress, false, 500, creator.address, META);
      expect(await market.isListingValid(1)).to.equal(false);
      await expect(market.connect(buyer).buy(1, { value: ONE })).to.be.revertedWithCustomError(market, "CollectionDisabled");
      await market.updateCollection(nftAddress, true, 500, creator.address, META);

      await market.pause();
      await expect(market.connect(buyer).buy(1, { value: ONE })).to.be.revertedWithCustomError(market, "EnforcedPause");
      // Cancelling still works while paused.
      await expect(market.connect(seller).cancelListing(1)).to.emit(market, "ListingCancelled");
    });

    it("buys a cart of mixed-currency listings and refunds spare ETH", async function () {
      const { market, token, tokenAddress, nft, nftAddress, marketAddress, seller, buyer } = await loadFixture(deployFixture);
      const exp = await expiryIn();
      await market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE, exp);
      await market.connect(seller).createListing(nftAddress, 2, NATIVE, ONE * 2n, exp);
      await market.connect(seller).createListing(nftAddress, 3, tokenAddress, ONE * 10n, exp);
      await token.connect(buyer).approve(marketAddress, ONE * 10n);

      const tx = market.connect(buyer).buyBatch([1, 2, 3], false, { value: ONE * 4n });
      await expect(tx).to.changeEtherBalance(buyer, -(ONE * 3n));
      for (const id of [1, 2, 3]) expect(await nft.ownerOf(id)).to.equal(buyer.address);
    });

    it("skips sold items in a partial cart and reverts a strict one", async function () {
      const { market, nft, nftAddress, seller, buyer, other } = await loadFixture(deployFixture);
      const exp = await expiryIn();
      await market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE, exp);
      await market.connect(seller).createListing(nftAddress, 2, NATIVE, ONE, exp);
      await market.connect(other).buy(1, { value: ONE });

      await expect(market.connect(buyer).buyBatch([1, 2], false, { value: ONE * 2n })).to.be.revertedWithCustomError(market, "ListingInvalid");
      const tx = market.connect(buyer).buyBatch([1, 2], true, { value: ONE * 2n });
      await expect(tx).to.changeEtherBalance(buyer, -ONE);
      expect(await nft.ownerOf(2)).to.equal(buyer.address);

      await expect(market.connect(buyer).buyBatch([1], true, { value: ONE })).to.be.revertedWithCustomError(market, "NothingPurchased");
    });

    it("credits refused ETH payouts instead of blocking the sale", async function () {
      const { market, nft, nftAddress, marketAddress, buyer } = await loadFixture(deployFixture);
      const Wallet = await ethers.getContractFactory("RefusingWallet");
      const wallet = await Wallet.deploy();
      const walletAddress = await wallet.getAddress();
      await nft.mint(walletAddress, 99);
      await wallet.approveAll(nftAddress, marketAddress);
      await wallet.list(marketAddress, nftAddress, 99, ONE, await expiryIn());

      const proceeds = ONE - ONE / 40n - ONE / 20n;
      await expect(market.connect(buyer).buy(1, { value: ONE }))
        .to.emit(market, "PendingCredited").withArgs(walletAddress, proceeds);
      expect(await nft.ownerOf(99)).to.equal(buyer.address);
      expect(await market.pendingNative(walletAddress)).to.equal(proceeds);

      await wallet.setAccept(true);
      await expect(wallet.withdraw(marketAddress)).to.changeEtherBalance(wallet, proceeds);
      expect(await market.pendingNative(walletAddress)).to.equal(0);
    });
  });

  describe("offers", function () {
    it("escrows an ETH item offer and the owner accepts it", async function () {
      const { market, nft, nftAddress, seller, bidder, feeTo, creator, marketAddress } = await loadFixture(deployFixture);
      const exp = await expiryIn();
      await expect(market.connect(bidder).makeOffer(nftAddress, 1, NATIVE, ONE, exp, { value: ONE }))
        .to.changeEtherBalances([bidder, market], [-ONE, ONE]);

      // Owner has the token listed: accepting closes that listing too.
      await market.connect(seller).createListing(nftAddress, 1, NATIVE, ONE * 5n, exp);

      const tx = market.connect(seller).acceptOffer(1, 1);
      await expect(tx).to.emit(market, "Sale").withArgs(nftAddress, 1, bidder.address, seller.address, NATIVE, ONE, 0, 1);
      await expect(tx).to.changeEtherBalances(
        [seller, feeTo, creator, marketAddress],
        [ONE - ONE / 40n - ONE / 20n, ONE / 40n, ONE / 20n, -ONE],
      );
      expect(await nft.ownerOf(1)).to.equal(bidder.address);
      expect(await market.tokenListing(nftAddress, 1)).to.equal(0);
      const [offer, valid] = await market.getOffer(1);
      expect(offer.active).to.equal(false);
      expect(valid).to.equal(false);
    });

    it("escrows an ARIWA offer and refunds it on cancel", async function () {
      const { market, token, tokenAddress, nftAddress, marketAddress, bidder, other } = await loadFixture(deployFixture);
      const price = ONE * 25n;
      await token.connect(bidder).approve(marketAddress, price);
      await expect(market.connect(bidder).makeOffer(nftAddress, 1, tokenAddress, price, await expiryIn(), { value: 1 }))
        .to.be.revertedWithCustomError(market, "WrongPayment");
      await expect(market.connect(bidder).makeOffer(nftAddress, 1, tokenAddress, price, await expiryIn()))
        .to.changeTokenBalances(token, [bidder, market], [-price, price]);

      await expect(market.connect(other).cancelOffer(1)).to.be.revertedWithCustomError(market, "NotAuthorized");
      await expect(market.connect(bidder).cancelOffer(1)).to.changeTokenBalances(token, [bidder, market], [price, -price]);
      await expect(market.connect(bidder).cancelOffer(1)).to.be.revertedWithCustomError(market, "OfferInactive");
    });

    it("lets anyone refund an expired offer to its bidder", async function () {
      const { market, nftAddress, bidder, other } = await loadFixture(deployFixture);
      await market.connect(bidder).makeOffer(nftAddress, 1, NATIVE, ONE, await expiryIn(DAY), { value: ONE });
      await time.increase(DAY + 1);
      await expect(market.connect(other).cancelOffer(1)).to.changeEtherBalance(bidder, ONE);
    });

    it("rejects bad offers", async function () {
      const { market, nftAddress, seller, bidder } = await loadFixture(deployFixture);
      const exp = await expiryIn();
      await expect(market.connect(seller).makeOffer(nftAddress, 1, NATIVE, ONE, exp, { value: ONE })).to.be.revertedWithCustomError(market, "OwnTokenOrOffer");
      await expect(market.connect(bidder).makeOffer(nftAddress, 1, NATIVE, ONE, exp, { value: ONE - 1n })).to.be.revertedWithCustomError(market, "WrongPayment");
      await expect(market.connect(bidder).makeOffer(nftAddress, 777, NATIVE, ONE, exp, { value: ONE })).to.be.revertedWithCustomError(market, "TokenMismatch");
      await expect(market.connect(bidder).makeCollectionOffer(nftAddress, NATIVE, ONE, 0, exp)).to.be.revertedWithCustomError(market, "InvalidQuantity");
      await expect(market.connect(bidder).makeCollectionOffer(nftAddress, NATIVE, ONE, 101, exp, { value: ONE * 101n })).to.be.revertedWithCustomError(market, "InvalidQuantity");
    });

    it("rejects fee-on-transfer currencies", async function () {
      const { market, nftAddress, marketAddress, bidder } = await loadFixture(deployFixture);
      const Tax = await ethers.getContractFactory("FeeOnTransferToken");
      const tax = await Tax.deploy();
      const taxAddress = await tax.getAddress();
      await market.setCurrency(taxAddress, true);
      await tax.mint(bidder.address, ONE * 10n);
      await tax.connect(bidder).approve(marketAddress, ONE);
      await expect(market.connect(bidder).makeOffer(nftAddress, 1, taxAddress, ONE, await expiryIn()))
        .to.be.revertedWithCustomError(market, "CurrencyNotAllowed");
    });

    it("fills a collection offer across several sellers", async function () {
      const { market, nft, nftAddress, seller, buyer, bidder } = await loadFixture(deployFixture);
      const exp = await expiryIn();
      await market.connect(bidder).makeCollectionOffer(nftAddress, NATIVE, ONE, 3, exp, { value: ONE * 3n });
      const [ids, offers, valid, total] = await market.getCollectionOffers(nftAddress, 0, 10);
      expect(ids).to.deep.equal([1n]);
      expect(offers[0].quantity).to.equal(3);
      expect(valid[0]).to.equal(true);
      expect(total).to.equal(1);

      await market.connect(seller).acceptOffer(1, 4);
      await market.connect(buyer).acceptOffer(1, 6);
      expect(await nft.ownerOf(4)).to.equal(bidder.address);
      expect(await nft.ownerOf(6)).to.equal(bidder.address);
      let [offer] = await market.getOffer(1);
      expect(offer.quantity).to.equal(1);
      expect(offer.active).to.equal(true);

      // The bidder cannot sell to themselves.
      await expect(market.connect(bidder).acceptOffer(1, 4)).to.be.revertedWithCustomError(market, "OwnTokenOrOffer");

      // Cancel refunds only what is left.
      await expect(market.connect(bidder).cancelOffer(1)).to.changeEtherBalance(bidder, ONE);
      [offer] = await market.getOffer(1);
      expect(offer.active).to.equal(false);
    });

    it("guards offer acceptance", async function () {
      const { market, nftAddress, seller, bidder, other } = await loadFixture(deployFixture);
      await market.connect(bidder).makeOffer(nftAddress, 1, NATIVE, ONE, await expiryIn(DAY), { value: ONE });
      await expect(market.connect(other).acceptOffer(1, 1)).to.be.revertedWithCustomError(market, "NotTokenOwner");
      await expect(market.connect(seller).acceptOffer(1, 2)).to.be.revertedWithCustomError(market, "TokenMismatch");
      await time.increase(DAY + 1);
      await expect(market.connect(seller).acceptOffer(1, 1)).to.be.revertedWithCustomError(market, "OfferExpired");
    });

    it("lists offers per token and per bidder", async function () {
      const { market, nftAddress, bidder, buyer } = await loadFixture(deployFixture);
      const exp = await expiryIn();
      await market.connect(bidder).makeOffer(nftAddress, 1, NATIVE, ONE, exp, { value: ONE });
      await market.connect(buyer).makeOffer(nftAddress, 1, NATIVE, ONE * 2n, exp, { value: ONE * 2n });
      await market.connect(bidder).makeCollectionOffer(nftAddress, NATIVE, ONE, 2, exp, { value: ONE * 2n });

      const [tokenIds] = await market.getTokenOffers(nftAddress, 1);
      expect(tokenIds).to.deep.equal([1n, 2n]);
      const [bidIds, , , bidTotal] = await market.getBidderOffers(bidder.address, 0, 10);
      expect(bidIds).to.deep.equal([1n, 3n]);
      expect(bidTotal).to.equal(2);
    });

    it("refunds an ETH offer to a bidder that refuses ETH via pending credit", async function () {
      const { market, nftAddress, marketAddress } = await loadFixture(deployFixture);
      const Wallet = await ethers.getContractFactory("RefusingWallet");
      const wallet = await Wallet.deploy();
      const walletAddress = await wallet.getAddress();
      await wallet.offer(marketAddress, nftAddress, 1, ONE, await expiryIn(), { value: ONE });
      await expect(wallet.cancel(marketAddress, 1)).to.emit(market, "PendingCredited").withArgs(walletAddress, ONE);
      expect(await market.pendingNative(walletAddress)).to.equal(ONE);
    });
  });

  describe("ARIWA NFT (ERC721A)", function () {
    it("launches the real collection and trades it in ARIWA", async function () {
      const { market, marketAddress, owner, token, tokenAddress, buyer } = await loadFixture(deployFixture);
      const AriwaNFT = await ethers.getContractFactory("AriwaNFT");
      const ariwa = await AriwaNFT.deploy(owner.address, "ipfs://meta/");
      const ariwaAddress = await ariwa.getAddress();
      await ariwa.ownerMint(owner.address, 3);
      await market.addCollection(ariwaAddress, 0, NATIVE, META);

      await ariwa.setApprovalForAll(marketAddress, true);
      await market.createListing(ariwaAddress, 2, tokenAddress, ONE * 5n, await expiryIn());
      await token.connect(buyer).approve(marketAddress, ONE * 5n);
      await market.connect(buyer).buy(1);
      expect(await ariwa.ownerOf(2)).to.equal(buyer.address);
      // No creator earnings configured: seller gets price minus the 2.5% fee.
      const [fee, royalty] = await market.quote(ariwaAddress, ONE * 5n);
      expect(royalty).to.equal(0);
      expect(fee).to.equal((ONE * 5n) / 40n);
    });
  });

  describe("quote", function () {
    it("reports the payout split", async function () {
      const { market, nftAddress, creator } = await loadFixture(deployFixture);
      const [fee, royalty, receiver, proceeds] = await market.quote(nftAddress, ONE);
      expect(fee).to.equal(ONE / 40n);
      expect(royalty).to.equal(ONE / 20n);
      expect(receiver).to.equal(creator.address);
      expect(proceeds).to.equal(ONE - fee - royalty);
    });
  });
});
