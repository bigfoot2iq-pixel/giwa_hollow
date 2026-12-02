// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

/**
 * @title AriwaMarketplace
 * @notice NFT marketplace for GIWA. Sellers list ERC-721 tokens for ETH or an
 *         approved ERC-20 (ARIWA), buyers pay in the seller's chosen currency,
 *         and anyone can make escrowed offers on a single item or on any item
 *         of a collection.
 *
 * ## Curated collections
 * Only collections the owner has added can trade. Creators request a listing
 * off-chain; once the admin verifies the contract, {addCollection} launches it
 * with its creator earnings (royalty) and a JSON metadata blob the website
 * renders (name, slug, images, links). The owner can pause a collection at any
 * time with {updateCollection}.
 *
 * ## Listings (non-custodial)
 * A listing keeps the NFT in the seller's wallet; the seller only approves the
 * marketplace. A token has at most one active listing: listing it again
 * replaces the previous one. A listing stops being buyable when it expires, the
 * seller no longer owns the token, or the approval is revoked; anyone may clear
 * such a stale listing with {cancelListing}.
 *
 * ## Offers (escrowed)
 * An offer locks its full value in this contract, so an owner can always
 * accept it. Item offers target one token; collection offers accept any token
 * of the collection and may cover several items ({Offer.quantity}). The bidder
 * cancels to get the remaining escrow back; once an offer expires anyone can
 * trigger that refund.
 *
 * ## Payouts
 * Every sale pays the platform fee to {feeRecipient}, the collection's creator
 * earnings to its royalty receiver, and the rest to the seller. ETH payouts
 * that a recipient refuses are credited to {pendingNative} and withdrawn later
 * with {withdrawPending}, so a broken receiver can never block a sale.
 */
contract AriwaMarketplace is Ownable, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using EnumerableSet for EnumerableSet.UintSet;
    using EnumerableSet for EnumerableSet.AddressSet;

    // ---- Constants ------------------------------------------------------------

    /// @notice Currency id for the chain's native asset (ETH on GIWA).
    address public constant NATIVE = address(0);
    /// @notice Upper bound for the platform fee (10%).
    uint16 public constant MAX_FEE_BPS = 1_000;
    /// @notice Upper bound for a collection's creator earnings (10%).
    uint16 public constant MAX_ROYALTY_BPS = 1_000;
    /// @notice Longest a listing or offer may stay open.
    uint64 public constant MAX_DURATION = 365 days;
    /// @notice Most items a single collection offer can buy.
    uint32 public constant MAX_OFFER_QUANTITY = 100;
    /// @notice Sentinel token id used in events for collection-wide offers.
    uint256 public constant COLLECTION_OFFER_TOKEN_ID = type(uint256).max;

    bytes4 private constant ERC721_INTERFACE_ID = 0x80ac58cd;
    uint256 private constant BPS = 10_000;

    // ---- Types ----------------------------------------------------------------

    struct Collection {
        bool exists;
        bool enabled;
        uint16 royaltyBps;
        address royaltyReceiver;
        uint64 addedAt;
        string metadata;
    }

    struct Listing {
        address seller;
        uint64 expiry;
        bool active;
        address collection;
        uint64 createdAt;
        address currency;
        uint256 tokenId;
        uint256 price;
    }

    struct Offer {
        address bidder;
        uint64 expiry;
        bool active;
        bool isCollectionOffer;
        address collection;
        uint32 quantity;
        uint64 createdAt;
        address currency;
        uint256 tokenId;
        uint256 price;
    }

    struct ListingParams {
        address collection;
        uint256 tokenId;
        address currency;
        uint256 price;
        uint64 expiry;
    }

    struct LastSale {
        address currency;
        uint64 timestamp;
        uint256 price;
    }

    // ---- Storage --------------------------------------------------------------

    uint16 public feeBps;
    address public feeRecipient;

    mapping(address => bool) public isCurrency;
    EnumerableSet.AddressSet private _currencies;

    mapping(address => Collection) private _collections;
    EnumerableSet.AddressSet private _collectionSet;

    uint256 public nextListingId = 1;
    mapping(uint256 => Listing) private _listings;
    /// @notice Active listing id for a token (0 when unlisted).
    mapping(address => mapping(uint256 => uint256)) public tokenListing;
    mapping(address => EnumerableSet.UintSet) private _collectionListings;
    mapping(address => EnumerableSet.UintSet) private _sellerListings;

    uint256 public nextOfferId = 1;
    mapping(uint256 => Offer) private _offers;
    mapping(address => EnumerableSet.UintSet) private _collectionOffers;
    mapping(address => mapping(uint256 => EnumerableSet.UintSet)) private _tokenOffers;
    mapping(address => EnumerableSet.UintSet) private _bidderOffers;

    /// @notice Lifetime traded volume per collection and currency.
    mapping(address => mapping(address => uint256)) public volume;
    /// @notice Lifetime number of sales per collection.
    mapping(address => uint256) public salesCount;
    /// @notice Last sale of each token.
    mapping(address => mapping(uint256 => LastSale)) public lastSale;

    /// @notice ETH owed to accounts whose payout transfer was refused.
    mapping(address => uint256) public pendingNative;

    // ---- Events ---------------------------------------------------------------

    event CollectionAdded(address indexed collection, uint16 royaltyBps, address royaltyReceiver, string metadata);
    event CollectionUpdated(
        address indexed collection, bool enabled, uint16 royaltyBps, address royaltyReceiver, string metadata
    );
    event CurrencyUpdated(address indexed currency, bool allowed);
    event FeeUpdated(uint16 feeBps, address feeRecipient);

    event Listed(
        address indexed collection,
        uint256 indexed tokenId,
        uint256 indexed listingId,
        address seller,
        address currency,
        uint256 price,
        uint64 expiry
    );
    event ListingCancelled(
        address indexed collection, uint256 indexed tokenId, uint256 indexed listingId, address seller
    );
    event OfferMade(
        address indexed collection,
        uint256 indexed tokenId,
        uint256 indexed offerId,
        address bidder,
        address currency,
        uint256 price,
        uint32 quantity,
        uint64 expiry
    );
    event OfferCancelled(address indexed collection, uint256 indexed tokenId, uint256 indexed offerId, address bidder);
    event Sale(
        address indexed collection,
        uint256 indexed tokenId,
        address indexed buyer,
        address seller,
        address currency,
        uint256 price,
        uint256 listingId,
        uint256 offerId
    );
    event PendingCredited(address indexed account, uint256 amount);
    event PendingWithdrawn(address indexed account, uint256 amount);

    // ---- Errors ---------------------------------------------------------------

    error ZeroAddress();
    error InvalidFee();
    error InvalidRoyalty();
    error NotERC721();
    error CollectionExists();
    error UnknownCollection();
    error CollectionDisabled();
    error CurrencyNotAllowed();
    error InvalidPrice();
    error InvalidExpiry();
    error InvalidQuantity();
    error NotTokenOwner();
    error NotApproved();
    error ListingInactive();
    error ListingExpired();
    error ListingInvalid();
    error NotAuthorized();
    error OwnTokenOrOffer();
    error WrongPayment();
    error OfferInactive();
    error OfferExpired();
    error TokenMismatch();
    error NothingPurchased();
    error NothingToWithdraw();
    error TransferFailed();
    error EmptyBatch();

    // ---- Construction ---------------------------------------------------------

    /// @param initialOwner Admin that curates collections and settings.
    /// @param feeRecipient_ Receives the platform fee.
    /// @param feeBps_ Platform fee in basis points (max 10%).
    /// @param erc20Currencies ERC-20 tokens accepted next to native ETH.
    constructor(address initialOwner, address feeRecipient_, uint16 feeBps_, address[] memory erc20Currencies)
        Ownable(initialOwner)
    {
        if (feeRecipient_ == address(0)) revert ZeroAddress();
        if (feeBps_ > MAX_FEE_BPS) revert InvalidFee();
        feeRecipient = feeRecipient_;
        feeBps = feeBps_;
        emit FeeUpdated(feeBps_, feeRecipient_);

        _setCurrency(NATIVE, true);
        for (uint256 i = 0; i < erc20Currencies.length; i++) {
            if (erc20Currencies[i] == address(0) || erc20Currencies[i].code.length == 0) revert CurrencyNotAllowed();
            _setCurrency(erc20Currencies[i], true);
        }
    }

    // ---- Admin ----------------------------------------------------------------

    /// @notice Launch a verified collection on the marketplace.
    function addCollection(address collection, uint16 royaltyBps, address royaltyReceiver, string calldata metadata)
        external
        onlyOwner
    {
        if (collection == address(0)) revert ZeroAddress();
        if (_collections[collection].exists) revert CollectionExists();
        if (!_supportsERC721(collection)) revert NotERC721();
        _checkRoyalty(royaltyBps, royaltyReceiver);

        _collections[collection] = Collection({
            exists: true,
            enabled: true,
            royaltyBps: royaltyBps,
            royaltyReceiver: royaltyReceiver,
            addedAt: uint64(block.timestamp),
            metadata: metadata
        });
        _collectionSet.add(collection);
        emit CollectionAdded(collection, royaltyBps, royaltyReceiver, metadata);
    }

    /// @notice Change a launched collection: pause/resume trading, creator
    ///         earnings or the metadata the website shows.
    function updateCollection(
        address collection,
        bool enabled,
        uint16 royaltyBps,
        address royaltyReceiver,
        string calldata metadata
    ) external onlyOwner {
        Collection storage c = _collections[collection];
        if (!c.exists) revert UnknownCollection();
        _checkRoyalty(royaltyBps, royaltyReceiver);
        c.enabled = enabled;
        c.royaltyBps = royaltyBps;
        c.royaltyReceiver = royaltyReceiver;
        c.metadata = metadata;
        emit CollectionUpdated(collection, enabled, royaltyBps, royaltyReceiver, metadata);
    }

    function setFee(uint16 newFeeBps, address newRecipient) external onlyOwner {
        if (newRecipient == address(0)) revert ZeroAddress();
        if (newFeeBps > MAX_FEE_BPS) revert InvalidFee();
        feeBps = newFeeBps;
        feeRecipient = newRecipient;
        emit FeeUpdated(newFeeBps, newRecipient);
    }

    /// @notice Allow or block a payment currency. Blocking stops new listings,
    ///         offers and settlements in it; existing offers can still be
    ///         cancelled and refunded.
    function setCurrency(address currency, bool allowed) external onlyOwner {
        if (currency != NATIVE && currency.code.length == 0) revert CurrencyNotAllowed();
        _setCurrency(currency, allowed);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ---- Listings -------------------------------------------------------------

    function createListing(address collection, uint256 tokenId, address currency, uint256 price, uint64 expiry)
        external
        whenNotPaused
        returns (uint256)
    {
        return _createListing(ListingParams(collection, tokenId, currency, price, expiry));
    }

    /// @notice List several tokens in one transaction.
    function createListings(ListingParams[] calldata params) external whenNotPaused returns (uint256[] memory ids) {
        if (params.length == 0) revert EmptyBatch();
        ids = new uint256[](params.length);
        for (uint256 i = 0; i < params.length; i++) {
            ids[i] = _createListing(params[i]);
        }
    }

    /// @notice Cancel a listing. The seller can always cancel; anyone can clear
    ///         a listing that can no longer be bought (expired, token moved or
    ///         approval revoked).
    function cancelListing(uint256 listingId) public {
        Listing storage l = _listings[listingId];
        if (!l.active) revert ListingInactive();
        if (msg.sender != l.seller && !_listingStale(l)) revert NotAuthorized();
        _closeListing(listingId);
    }

    function cancelListings(uint256[] calldata listingIds) external {
        if (listingIds.length == 0) revert EmptyBatch();
        for (uint256 i = 0; i < listingIds.length; i++) {
            cancelListing(listingIds[i]);
        }
    }

    /// @notice Buy a listed token. Send exactly the price in ETH for native
    ///         listings; for ERC-20 listings approve the price first and send
    ///         no ETH.
    function buy(uint256 listingId) external payable nonReentrant whenNotPaused {
        Listing storage l = _listings[listingId];
        if (!l.active) revert ListingInactive();
        uint256 expected = l.currency == NATIVE ? l.price : 0;
        if (msg.value != expected) revert WrongPayment();
        _executePurchase(listingId, msg.sender);
    }

    /// @notice Buy several listings at once (the cart). ETH listings are paid
    ///         from `msg.value`, ERC-20 listings through allowances. With
    ///         `allowPartial`, listings that were sold or became invalid in the
    ///         meantime are skipped; unspent ETH is refunded.
    function buyBatch(uint256[] calldata listingIds, bool allowPartial)
        external
        payable
        nonReentrant
        whenNotPaused
        returns (uint256 purchased)
    {
        if (listingIds.length == 0) revert EmptyBatch();
        uint256 spent;
        for (uint256 i = 0; i < listingIds.length; i++) {
            uint256 id = listingIds[i];
            Listing storage l = _listings[id];
            bool ok = _listingBuyable(l) && l.seller != msg.sender;
            if (ok && l.currency == NATIVE) {
                ok = spent + l.price <= msg.value;
            } else if (ok) {
                IERC20 token = IERC20(l.currency);
                ok = token.allowance(msg.sender, address(this)) >= l.price && token.balanceOf(msg.sender) >= l.price;
            }
            if (!ok) {
                if (allowPartial) continue;
                revert ListingInvalid();
            }
            if (l.currency == NATIVE) spent += l.price;
            _executePurchase(id, msg.sender);
            purchased++;
        }
        if (purchased == 0) revert NothingPurchased();
        if (msg.value > spent) _sendNative(msg.sender, msg.value - spent);
    }

    // ---- Offers ---------------------------------------------------------------

    /// @notice Offer on one token. The full price is escrowed: send it as ETH
    ///         for native offers, or approve the ERC-20 first.
    function makeOffer(address collection, uint256 tokenId, address currency, uint256 price, uint64 expiry)
        external
        payable
        nonReentrant
        whenNotPaused
        returns (uint256 offerId)
    {
        _checkTradable(collection, currency);
        _checkPriceAndExpiry(price, expiry);
        address owner_ = _ownerOf(collection, tokenId);
        if (owner_ == address(0)) revert TokenMismatch();
        if (owner_ == msg.sender) revert OwnTokenOrOffer();

        _collectEscrow(currency, price);
        offerId = _storeOffer(collection, tokenId, false, currency, price, 1, expiry);
        _tokenOffers[collection][tokenId].add(offerId);
        emit OfferMade(collection, tokenId, offerId, msg.sender, currency, price, 1, expiry);
    }

    /// @notice Offer `price` per item on up to `quantity` tokens of a
    ///         collection. `price * quantity` is escrowed.
    function makeCollectionOffer(address collection, address currency, uint256 price, uint32 quantity, uint64 expiry)
        external
        payable
        nonReentrant
        whenNotPaused
        returns (uint256 offerId)
    {
        _checkTradable(collection, currency);
        _checkPriceAndExpiry(price, expiry);
        if (quantity == 0 || quantity > MAX_OFFER_QUANTITY) revert InvalidQuantity();

        _collectEscrow(currency, price * quantity);
        offerId = _storeOffer(collection, 0, true, currency, price, quantity, expiry);
        _collectionOffers[collection].add(offerId);
        emit OfferMade(collection, COLLECTION_OFFER_TOKEN_ID, offerId, msg.sender, currency, price, quantity, expiry);
    }

    /// @notice Withdraw an offer and refund its remaining escrow. The bidder
    ///         can always cancel; anyone can refund an expired offer.
    function cancelOffer(uint256 offerId) public nonReentrant {
        Offer storage o = _offers[offerId];
        if (!o.active) revert OfferInactive();
        if (msg.sender != o.bidder && block.timestamp < o.expiry) revert NotAuthorized();

        uint256 refund = o.price * o.quantity;
        address bidder = o.bidder;
        address currency = o.currency;
        _closeOffer(offerId);
        _payout(currency, bidder, refund);
    }

    /// @notice Sell `tokenId` into an offer. For item offers `tokenId` must be
    ///         the offer's token. The caller must own the token and have
    ///         approved the marketplace.
    function acceptOffer(uint256 offerId, uint256 tokenId) external nonReentrant whenNotPaused {
        Offer storage o = _offers[offerId];
        if (!o.active) revert OfferInactive();
        if (block.timestamp >= o.expiry) revert OfferExpired();
        if (!o.isCollectionOffer && o.tokenId != tokenId) revert TokenMismatch();
        address collection = o.collection;
        _checkTradable(collection, o.currency);
        if (_ownerOf(collection, tokenId) != msg.sender) revert NotTokenOwner();
        if (o.bidder == msg.sender) revert OwnTokenOrOffer();

        address bidder = o.bidder;
        address currency = o.currency;
        uint256 price = o.price;

        o.quantity -= 1;
        if (o.quantity == 0) _closeOfferSilently(offerId);

        uint256 existing = tokenListing[collection][tokenId];
        if (existing != 0) _closeListing(existing);

        IERC721(collection).safeTransferFrom(msg.sender, bidder, tokenId);
        _distribute(collection, currency, price, address(this), msg.sender);
        _recordSale(collection, tokenId, bidder, msg.sender, currency, price, 0, offerId);
    }

    // ---- Pending ETH ----------------------------------------------------------

    function withdrawPending() external nonReentrant {
        uint256 amount = pendingNative[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        pendingNative[msg.sender] = 0;
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit PendingWithdrawn(msg.sender, amount);
    }

    // ---- Views ----------------------------------------------------------------

    function getCollection(address collection) external view returns (Collection memory) {
        return _collections[collection];
    }

    function getCollections() external view returns (address[] memory addresses, Collection[] memory data) {
        addresses = _collectionSet.values();
        data = new Collection[](addresses.length);
        for (uint256 i = 0; i < addresses.length; i++) {
            data[i] = _collections[addresses[i]];
        }
    }

    function getCurrencies() external view returns (address[] memory) {
        return _currencies.values();
    }

    function getListing(uint256 listingId) external view returns (Listing memory listing, bool valid) {
        listing = _listings[listingId];
        valid = _listingBuyable(listing);
    }

    function getListings(uint256[] calldata listingIds)
        external
        view
        returns (Listing[] memory listings, bool[] memory valid)
    {
        listings = new Listing[](listingIds.length);
        valid = new bool[](listingIds.length);
        for (uint256 i = 0; i < listingIds.length; i++) {
            listings[i] = _listings[listingIds[i]];
            valid[i] = _listingBuyable(listings[i]);
        }
    }

    /// @notice Page through the open listings of a collection.
    function getCollectionListings(address collection, uint256 offset, uint256 limit)
        external
        view
        returns (uint256[] memory ids, Listing[] memory listings, bool[] memory valid, uint256 total)
    {
        (ids, total) = _page(_collectionListings[collection], offset, limit);
        (listings, valid) = _loadListings(ids);
    }

    /// @notice Page through a seller's open listings.
    function getSellerListings(address seller, uint256 offset, uint256 limit)
        external
        view
        returns (uint256[] memory ids, Listing[] memory listings, bool[] memory valid, uint256 total)
    {
        (ids, total) = _page(_sellerListings[seller], offset, limit);
        (listings, valid) = _loadListings(ids);
    }

    function getOffer(uint256 offerId) external view returns (Offer memory offer, bool valid) {
        offer = _offers[offerId];
        valid = _offerLive(offer);
    }

    function getOffers(uint256[] calldata offerIds) external view returns (Offer[] memory offers, bool[] memory valid) {
        offers = new Offer[](offerIds.length);
        valid = new bool[](offerIds.length);
        for (uint256 i = 0; i < offerIds.length; i++) {
            offers[i] = _offers[offerIds[i]];
            valid[i] = _offerLive(offers[i]);
        }
    }

    function getCollectionOffers(address collection, uint256 offset, uint256 limit)
        external
        view
        returns (uint256[] memory ids, Offer[] memory offers, bool[] memory valid, uint256 total)
    {
        (ids, total) = _page(_collectionOffers[collection], offset, limit);
        (offers, valid) = _loadOffers(ids);
    }

    function getTokenOffers(address collection, uint256 tokenId)
        external
        view
        returns (uint256[] memory ids, Offer[] memory offers, bool[] memory valid)
    {
        ids = _tokenOffers[collection][tokenId].values();
        (offers, valid) = _loadOffers(ids);
    }

    function getBidderOffers(address bidder, uint256 offset, uint256 limit)
        external
        view
        returns (uint256[] memory ids, Offer[] memory offers, bool[] memory valid, uint256 total)
    {
        (ids, total) = _page(_bidderOffers[bidder], offset, limit);
        (offers, valid) = _loadOffers(ids);
    }

    function isListingValid(uint256 listingId) external view returns (bool) {
        return _listingBuyable(_listings[listingId]);
    }

    /// @notice Split of a sale price: platform fee, creator earnings, seller.
    function quote(address collection, uint256 price)
        public
        view
        returns (uint256 fee, uint256 royalty, address royaltyReceiver, uint256 sellerProceeds)
    {
        Collection storage c = _collections[collection];
        fee = (price * feeBps) / BPS;
        royaltyReceiver = c.royaltyReceiver;
        royalty = royaltyReceiver == address(0) ? 0 : (price * c.royaltyBps) / BPS;
        sellerProceeds = price - fee - royalty;
    }

    // ---- Internals: listings --------------------------------------------------

    function _createListing(ListingParams memory p) internal returns (uint256 id) {
        _checkTradable(p.collection, p.currency);
        _checkPriceAndExpiry(p.price, p.expiry);
        if (_ownerOf(p.collection, p.tokenId) != msg.sender) revert NotTokenOwner();
        if (!_isApproved(p.collection, msg.sender, p.tokenId)) revert NotApproved();

        uint256 existing = tokenListing[p.collection][p.tokenId];
        if (existing != 0) _closeListing(existing);

        id = nextListingId++;
        _listings[id] = Listing({
            seller: msg.sender,
            expiry: p.expiry,
            active: true,
            collection: p.collection,
            createdAt: uint64(block.timestamp),
            currency: p.currency,
            tokenId: p.tokenId,
            price: p.price
        });
        tokenListing[p.collection][p.tokenId] = id;
        _collectionListings[p.collection].add(id);
        _sellerListings[msg.sender].add(id);
        emit Listed(p.collection, p.tokenId, id, msg.sender, p.currency, p.price, p.expiry);
    }

    function _closeListing(uint256 id) internal {
        Listing storage l = _listings[id];
        l.active = false;
        if (tokenListing[l.collection][l.tokenId] == id) delete tokenListing[l.collection][l.tokenId];
        _collectionListings[l.collection].remove(id);
        _sellerListings[l.seller].remove(id);
        emit ListingCancelled(l.collection, l.tokenId, id, l.seller);
    }

    function _executePurchase(uint256 id, address buyer) internal {
        Listing storage l = _listings[id];
        if (!l.active) revert ListingInactive();
        if (block.timestamp >= l.expiry) revert ListingExpired();
        if (l.seller == buyer) revert OwnTokenOrOffer();
        _checkTradable(l.collection, l.currency);
        if (_ownerOf(l.collection, l.tokenId) != l.seller) revert ListingInvalid();

        address collection = l.collection;
        uint256 tokenId = l.tokenId;
        address seller = l.seller;
        address currency = l.currency;
        uint256 price = l.price;

        // Close without the cancel event: a sale is reported by {Sale}.
        l.active = false;
        delete tokenListing[collection][tokenId];
        _collectionListings[collection].remove(id);
        _sellerListings[seller].remove(id);

        IERC721(collection).safeTransferFrom(seller, buyer, tokenId);
        _distribute(collection, currency, price, buyer, seller);
        _recordSale(collection, tokenId, buyer, seller, currency, price, id, 0);
    }

    function _listingBuyable(Listing memory l) internal view returns (bool) {
        if (!l.active || block.timestamp >= l.expiry) return false;
        Collection storage c = _collections[l.collection];
        if (!c.enabled || !isCurrency[l.currency]) return false;
        if (_ownerOf(l.collection, l.tokenId) != l.seller) return false;
        return _isApproved(l.collection, l.seller, l.tokenId);
    }

    /// @dev A listing nobody can ever buy again as-is: expired, the seller no
    ///      longer owns the token, or the approval is gone. A paused collection
    ///      or currency is deliberately not "stale", so a temporary admin pause
    ///      cannot be used to wipe other people's listings.
    function _listingStale(Listing memory l) internal view returns (bool) {
        if (block.timestamp >= l.expiry) return true;
        if (_ownerOf(l.collection, l.tokenId) != l.seller) return true;
        return !_isApproved(l.collection, l.seller, l.tokenId);
    }

    function _loadListings(uint256[] memory ids) internal view returns (Listing[] memory listings, bool[] memory valid) {
        listings = new Listing[](ids.length);
        valid = new bool[](ids.length);
        for (uint256 i = 0; i < ids.length; i++) {
            listings[i] = _listings[ids[i]];
            valid[i] = _listingBuyable(listings[i]);
        }
    }

    // ---- Internals: offers ----------------------------------------------------

    function _storeOffer(
        address collection,
        uint256 tokenId,
        bool isCollectionOffer,
        address currency,
        uint256 price,
        uint32 quantity,
        uint64 expiry
    ) internal returns (uint256 id) {
        id = nextOfferId++;
        _offers[id] = Offer({
            bidder: msg.sender,
            expiry: expiry,
            active: true,
            isCollectionOffer: isCollectionOffer,
            collection: collection,
            quantity: quantity,
            createdAt: uint64(block.timestamp),
            currency: currency,
            tokenId: tokenId,
            price: price
        });
        _bidderOffers[msg.sender].add(id);
    }

    function _closeOffer(uint256 id) internal {
        Offer storage o = _offers[id];
        _closeOfferSilently(id);
        emit OfferCancelled(o.collection, o.isCollectionOffer ? COLLECTION_OFFER_TOKEN_ID : o.tokenId, id, o.bidder);
    }

    function _closeOfferSilently(uint256 id) internal {
        Offer storage o = _offers[id];
        o.active = false;
        o.quantity = 0;
        if (o.isCollectionOffer) {
            _collectionOffers[o.collection].remove(id);
        } else {
            _tokenOffers[o.collection][o.tokenId].remove(id);
        }
        _bidderOffers[o.bidder].remove(id);
    }

    function _offerLive(Offer memory o) internal view returns (bool) {
        return o.active && block.timestamp < o.expiry && _collections[o.collection].enabled && isCurrency[o.currency];
    }

    function _loadOffers(uint256[] memory ids) internal view returns (Offer[] memory offers, bool[] memory valid) {
        offers = new Offer[](ids.length);
        valid = new bool[](ids.length);
        for (uint256 i = 0; i < ids.length; i++) {
            offers[i] = _offers[ids[i]];
            valid[i] = _offerLive(offers[i]);
        }
    }

    function _collectEscrow(address currency, uint256 amount) internal {
        if (currency == NATIVE) {
            if (msg.value != amount) revert WrongPayment();
            return;
        }
        if (msg.value != 0) revert WrongPayment();
        IERC20 token = IERC20(currency);
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        // Fee-on-transfer tokens would leave the escrow short of what a seller
        // is promised; refuse them outright.
        if (token.balanceOf(address(this)) - before != amount) revert CurrencyNotAllowed();
    }

    // ---- Internals: payouts ---------------------------------------------------

    /// @dev `payer` is the buyer for listings (ERC-20 pulled from them) or this
    ///      contract for escrowed offers. Native value is always already held.
    function _distribute(address collection, address currency, uint256 price, address payer, address seller)
        internal
    {
        (uint256 fee, uint256 royalty, address royaltyReceiver, uint256 proceeds) = quote(collection, price);
        _pay(currency, payer, feeRecipient, fee);
        _pay(currency, payer, royaltyReceiver, royalty);
        _pay(currency, payer, seller, proceeds);
    }

    function _pay(address currency, address payer, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (currency == NATIVE) {
            _sendNative(to, amount);
        } else if (payer == address(this)) {
            IERC20(currency).safeTransfer(to, amount);
        } else {
            IERC20(currency).safeTransferFrom(payer, to, amount);
        }
    }

    function _payout(address currency, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (currency == NATIVE) {
            _sendNative(to, amount);
        } else {
            IERC20(currency).safeTransfer(to, amount);
        }
    }

    function _sendNative(address to, uint256 amount) internal {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) {
            pendingNative[to] += amount;
            emit PendingCredited(to, amount);
        }
    }

    function _recordSale(
        address collection,
        uint256 tokenId,
        address buyer,
        address seller,
        address currency,
        uint256 price,
        uint256 listingId,
        uint256 offerId
    ) internal {
        volume[collection][currency] += price;
        salesCount[collection] += 1;
        lastSale[collection][tokenId] = LastSale(currency, uint64(block.timestamp), price);
        emit Sale(collection, tokenId, buyer, seller, currency, price, listingId, offerId);
    }

    // ---- Internals: checks ----------------------------------------------------

    function _checkTradable(address collection, address currency) internal view {
        Collection storage c = _collections[collection];
        if (!c.exists) revert UnknownCollection();
        if (!c.enabled) revert CollectionDisabled();
        if (!isCurrency[currency]) revert CurrencyNotAllowed();
    }

    function _checkPriceAndExpiry(uint256 price, uint64 expiry) internal view {
        if (price == 0 || price > type(uint128).max) revert InvalidPrice();
        if (expiry <= block.timestamp || expiry > block.timestamp + MAX_DURATION) revert InvalidExpiry();
    }

    function _checkRoyalty(uint16 royaltyBps, address royaltyReceiver) internal pure {
        if (royaltyBps > MAX_ROYALTY_BPS) revert InvalidRoyalty();
        if (royaltyBps > 0 && royaltyReceiver == address(0)) revert InvalidRoyalty();
    }

    function _ownerOf(address collection, uint256 tokenId) internal view returns (address) {
        try IERC721(collection).ownerOf(tokenId) returns (address owner_) {
            return owner_;
        } catch {
            return address(0);
        }
    }

    function _isApproved(address collection, address owner_, uint256 tokenId) internal view returns (bool) {
        try IERC721(collection).isApprovedForAll(owner_, address(this)) returns (bool all) {
            if (all) return true;
        } catch {}
        try IERC721(collection).getApproved(tokenId) returns (address approved) {
            return approved == address(this);
        } catch {
            return false;
        }
    }

    function _supportsERC721(address collection) internal view returns (bool) {
        if (collection.code.length == 0) return false;
        try IERC165(collection).supportsInterface(ERC721_INTERFACE_ID) returns (bool ok) {
            return ok;
        } catch {
            return false;
        }
    }

    function _setCurrency(address currency, bool allowed) internal {
        isCurrency[currency] = allowed;
        if (allowed) {
            _currencies.add(currency);
        } else {
            _currencies.remove(currency);
        }
        emit CurrencyUpdated(currency, allowed);
    }

    function _page(EnumerableSet.UintSet storage set, uint256 offset, uint256 limit)
        internal
        view
        returns (uint256[] memory ids, uint256 total)
    {
        total = set.length();
        if (offset >= total || limit == 0) return (new uint256[](0), total);
        uint256 end = offset + limit > total ? total : offset + limit;
        ids = new uint256[](end - offset);
        for (uint256 i = offset; i < end; i++) {
            ids[i - offset] = set.at(i);
        }
    }
}
