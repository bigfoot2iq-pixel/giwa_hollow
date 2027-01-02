// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC721A} from "erc721a/contracts/ERC721A.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/**
 * @title LaunchpadCollection
 * @notice One launchpad drop. The admin dashboard deploys a fresh copy per
 *         collection, fully configured by its constructor.
 *
 * A drop has up to three phases, always in this order: OG, waitlist, public.
 * Any of them can be left out. Each has its own price and per-wallet limit.
 * With no phases the drop is unscheduled: only {ownerMint} works until the
 * owner calls {setPhases}.
 *
 * Phases are back to back: the first opens at {startTime} and each later one
 * opens the second the previous one ends. The clock alone moves the drop
 * forward, so no transaction is needed to open or close a phase.
 *
 * OG and waitlist are allowlists: the contract stores a Merkle root, and a
 * wallet mints with a proof. Leaves are double-hashed addresses
 * (OpenZeppelin's standard tree with a single `address` field).
 *
 * The {platform} wallet, separate from the owner, can take a share of paid mints, which is set aside at the moment of each mint: changing the
 * fee never touches what was already earned, and the owner cannot withdraw it.
 */
contract LaunchpadCollection is ERC721A, Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Kind {
        OG,
        Waitlist,
        Public
    }

    struct Phase {
        Kind kind;
        /// Unix time the phase closes (exclusive); the next one opens then.
        uint64 endTime;
        /// Tokens one wallet may mint in this phase. 0 = no limit (public only).
        uint32 maxPerWallet;
        /// Price per token in the smallest unit of {paymentToken}.
        uint128 price;
        /// Allowlist root. Zero for the public phase, required for the others.
        bytes32 merkleRoot;
    }

    /// @notice Everything a mint page needs, in one call.
    struct LaunchInfo {
        string name;
        string symbol;
        address owner;
        uint256 maxSupply;
        uint256 totalMinted;
        address paymentToken;
        uint64 startTime;
        Phase[] phases;
    }

    /// @notice Most tokens that can ever exist. See {setMaxSupply}.
    uint256 public maxSupply;
    /// @notice ERC20 mints are paid in, or the zero address for native ETH.
    address public immutable paymentToken;

    uint64 public startTime;
    Phase[] private _phases;

    string private _baseTokenURI;
    /// @dev Appended to the token id, usually ".json"; some art folders have none.
    string private _uriSuffix;

    /// @notice Upper bound for the platform fee (10%).
    uint16 public constant MAX_FEE_BPS = 1_000;
    /// @notice Sets the platform fee and receives it. Not the owner's to change.
    address public platform;
    /// @notice The platform's share of each paid mint, in basis points.
    uint16 public feeBps;
    /// @notice Fees set aside in {paymentToken} and not withdrawn yet.
    uint256 public feesOwed;

    /// @dev Mints per wallet, counted separately for each phase.
    mapping(address wallet => mapping(Kind kind => uint256)) private _mintedIn;

    event PhasesUpdated(uint64 startTime, Phase[] phases);
    event PhaseMinted(address indexed wallet, Kind indexed kind, uint256 quantity);
    event MaxSupplyUpdated(uint256 maxSupply);
    event BaseURIUpdated(string baseURI, string suffix);
    event PlatformFeeUpdated(uint16 feeBps);
    event PlatformUpdated(address platform);

    error MintClosed();
    error PhaseChanged();
    error NotAllowlisted();
    error ExceedsWalletCap();
    error ExceedsSupply();
    error WrongPayment();
    error WithdrawFailed();
    error ZeroAddress();
    error ZeroQuantity();
    error InvalidSupply();
    error InvalidPaymentToken();
    error InvalidPhases();
    error InvalidFee();
    error NotPlatform();

    modifier onlyPlatform() {
        if (msg.sender != platform) revert NotPlatform();
        _;
    }

    constructor(
        address initialOwner,
        string memory name_,
        string memory symbol_,
        uint256 maxSupply_,
        address paymentToken_,
        string memory baseURI_,
        string memory uriSuffix_,
        uint64 startTime_,
        Phase[] memory phases_,
        address platform_,
        uint16 feeBps_
    ) ERC721A(name_, symbol_) Ownable(initialOwner) {
        if (maxSupply_ == 0) revert InvalidSupply();
        if (paymentToken_ != address(0) && paymentToken_.code.length == 0) {
            revert InvalidPaymentToken();
        }
        maxSupply = maxSupply_;
        paymentToken = paymentToken_;
        _baseTokenURI = baseURI_;
        _uriSuffix = uriSuffix_;
        _setPhases(startTime_, phases_);
        _setPlatform(platform_);
        _setPlatformFee(feeBps_);
    }

    // ---- Minting ------------------------------------------------------------

    /// @notice Mint in the phase that is open right now.
    /// @param kind The phase the caller expects. If the drop moved on while the
    ///        transaction was pending it reverts instead of silently minting
    ///        under different terms.
    /// @param quantity Number of tokens.
    /// @param proof Allowlist proof; empty in the public phase.
    function mint(Kind kind, uint256 quantity, bytes32[] calldata proof)
        external
        payable
        nonReentrant
    {
        if (quantity == 0) revert ZeroQuantity();
        (bool open, uint256 index) = _activePhase();
        if (!open) revert MintClosed();
        Phase memory phase = _phases[index];
        if (phase.kind != kind) revert PhaseChanged();

        if (
            kind != Kind.Public &&
            !MerkleProof.verifyCalldata(proof, phase.merkleRoot, _leaf(msg.sender))
        ) revert NotAllowlisted();

        // Supply first: it bounds quantity, so nothing below can overflow.
        if (quantity > maxSupply - _totalMinted()) revert ExceedsSupply();
        uint256 mintedNow = _mintedIn[msg.sender][kind] + quantity;
        if (phase.maxPerWallet != 0 && mintedNow > phase.maxPerWallet) {
            revert ExceedsWalletCap();
        }
        _mintedIn[msg.sender][kind] = mintedNow;

        uint256 cost = uint256(phase.price) * quantity;
        feesOwed += (cost * feeBps) / 10_000;
        if (paymentToken == address(0)) {
            if (msg.value != cost) revert WrongPayment();
        } else {
            if (msg.value != 0) revert WrongPayment();
            if (cost > 0) {
                IERC20(paymentToken).safeTransferFrom(msg.sender, address(this), cost);
            }
        }

        _mint(msg.sender, quantity);
        emit PhaseMinted(msg.sender, kind, quantity);
    }

    // ---- Owner --------------------------------------------------------------

    /// @notice Mint for free (team, treasury), bounded only by the supply.
    function ownerMint(address to, uint256 quantity) external onlyOwner {
        if (quantity == 0) revert ZeroQuantity();
        if (quantity > maxSupply - _totalMinted()) revert ExceedsSupply();
        _mint(to, quantity);
    }

    /// @notice Replace the whole schedule. Per-wallet counts are kept. An empty
    ///         one closes the mint until phases are set again.
    function setPhases(uint64 startTime_, Phase[] calldata phases_) external onlyOwner {
        _setPhases(startTime_, phases_);
    }

    /// @notice Change the supply: freely before the first mint, and only down
    ///         afterwards, so nobody's token is ever diluted.
    function setMaxSupply(uint256 maxSupply_) external onlyOwner {
        uint256 minted = _totalMinted();
        if (maxSupply_ == 0 || maxSupply_ < minted || (minted > 0 && maxSupply_ > maxSupply)) {
            revert InvalidSupply();
        }
        maxSupply = maxSupply_;
        emit MaxSupplyUpdated(maxSupply_);
    }

    function setBaseURI(string calldata baseURI_, string calldata uriSuffix_) external onlyOwner {
        _baseTokenURI = baseURI_;
        _uriSuffix = uriSuffix_;
        emit BaseURIUpdated(baseURI_, uriSuffix_);
    }

    /// @notice Send the ETH proceeds to `to`, without the platform's fees.
    function withdraw(address payable to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        _sendETH(to, address(this).balance - (paymentToken == address(0) ? feesOwed : 0));
    }

    /// @notice Send this contract's balance of an ERC20 to `to`, without the
    ///         platform's fees.
    function withdrawToken(address token, address to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        uint256 reserved = token == paymentToken ? feesOwed : 0;
        IERC20(token).safeTransfer(to, IERC20(token).balanceOf(address(this)) - reserved);
    }

    // ---- Platform -----------------------------------------------------------

    /// @notice Change the fee for mints from now on. Zero turns it off.
    function setPlatformFee(uint16 feeBps_) external onlyPlatform {
        _setPlatformFee(feeBps_);
    }

    /// @notice Hand the fee, and what is still owed, to another wallet.
    function setPlatform(address platform_) external onlyPlatform {
        _setPlatform(platform_);
    }

    /// @notice Send the fees collected so far to `to`.
    function withdrawFees(address payable to) external onlyPlatform {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = feesOwed;
        feesOwed = 0;
        if (paymentToken == address(0)) _sendETH(to, amount);
        else IERC20(paymentToken).safeTransfer(to, amount);
    }

    function _setPlatform(address platform_) private {
        if (platform_ == address(0)) revert ZeroAddress();
        platform = platform_;
        emit PlatformUpdated(platform_);
    }

    function _setPlatformFee(uint16 feeBps_) private {
        if (feeBps_ > MAX_FEE_BPS) revert InvalidFee();
        feeBps = feeBps_;
        emit PlatformFeeUpdated(feeBps_);
    }

    function _sendETH(address payable to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert WithdrawFailed();
    }

    function _setPhases(uint64 startTime_, Phase[] memory phases_) private {
        uint256 count = phases_.length;
        if (count > 3) revert InvalidPhases();

        delete _phases;
        uint64 opensAt = startTime_;
        for (uint256 i = 0; i < count; ++i) {
            Phase memory phase = phases_[i];
            bool isPublic = phase.kind == Kind.Public;
            if (
                phase.endTime <= opensAt ||
                // Strictly ascending kinds: right order, no duplicates.
                (i > 0 && phase.kind <= phases_[i - 1].kind) ||
                // A gated phase without a list, or a public one with a list.
                (phase.merkleRoot == bytes32(0)) != isPublic ||
                (!isPublic && phase.maxPerWallet == 0)
            ) revert InvalidPhases();
            opensAt = phase.endTime;
            _phases.push(phase);
        }
        startTime = startTime_;
        emit PhasesUpdated(startTime_, phases_);
    }

    // ---- Views --------------------------------------------------------------

    function totalMinted() external view returns (uint256) {
        return _totalMinted();
    }

    /// @notice Who takes the fee, how much, and what is waiting for them.
    function platformFee() external view returns (address receiver, uint16 bps, uint256 owed) {
        return (platform, feeBps, feesOwed);
    }

    /// @notice Where the metadata lives: token URIs are base + id + suffix.
    function metadataURI() external view returns (string memory base, string memory suffix) {
        return (_baseTokenURI, _uriSuffix);
    }

    function launchInfo() external view returns (LaunchInfo memory) {
        return LaunchInfo({
            name: name(),
            symbol: symbol(),
            owner: owner(),
            maxSupply: maxSupply,
            totalMinted: _totalMinted(),
            paymentToken: paymentToken,
            startTime: startTime,
            phases: _phases
        });
    }

    /// @notice A wallet's mints in the OG, waitlist and public phases.
    function mintedBy(address wallet) external view returns (uint256[3] memory) {
        return [
            _mintedIn[wallet][Kind.OG],
            _mintedIn[wallet][Kind.Waitlist],
            _mintedIn[wallet][Kind.Public]
        ];
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        if (!_exists(tokenId)) revert URIQueryForNonexistentToken();
        if (bytes(_baseTokenURI).length == 0) return "";
        return string.concat(_baseTokenURI, _toString(tokenId), _uriSuffix);
    }

    function _activePhase() private view returns (bool open, uint256 index) {
        if (block.timestamp < startTime) return (false, 0);
        uint256 count = _phases.length;
        for (uint256 i = 0; i < count; ++i) {
            if (block.timestamp < _phases[i].endTime) return (true, i);
        }
        return (false, 0);
    }

    function _leaf(address wallet) private pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(wallet))));
    }

    function _startTokenId() internal pure override returns (uint256) {
        return 1;
    }
}
