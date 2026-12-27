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
 * A drop has one to three phases, always in this order: OG, waitlist, public.
 * Any of them can be left out. Each has its own price and per-wallet limit.
 *
 * Phases are back to back: the first opens at {startTime} and each later one
 * opens the second the previous one ends. The clock alone moves the drop
 * forward, so no transaction is needed to open or close a phase.
 *
 * OG and waitlist are allowlists: the contract stores a Merkle root, and a
 * wallet mints with a proof. Leaves are double-hashed addresses
 * (OpenZeppelin's standard tree with a single `address` field).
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

    uint256 public immutable maxSupply;
    /// @notice ERC20 mints are paid in, or the zero address for native ETH.
    address public immutable paymentToken;

    uint64 public startTime;
    Phase[] private _phases;

    string private _baseTokenURI;
    /// @dev Appended to the token id, usually ".json"; some art folders have none.
    string private _uriSuffix;

    /// @dev Mints per wallet, counted separately for each phase.
    mapping(address wallet => mapping(Kind kind => uint256)) private _mintedIn;

    event PhasesUpdated(uint64 startTime, Phase[] phases);
    event PhaseMinted(address indexed wallet, Kind indexed kind, uint256 quantity);
    event BaseURIUpdated(string baseURI, string suffix);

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

    constructor(
        address initialOwner,
        string memory name_,
        string memory symbol_,
        uint256 maxSupply_,
        address paymentToken_,
        string memory baseURI_,
        string memory uriSuffix_,
        uint64 startTime_,
        Phase[] memory phases_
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

    /// @notice Replace the whole schedule. Per-wallet counts are kept.
    function setPhases(uint64 startTime_, Phase[] calldata phases_) external onlyOwner {
        _setPhases(startTime_, phases_);
    }

    function setBaseURI(string calldata baseURI_, string calldata uriSuffix_) external onlyOwner {
        _baseTokenURI = baseURI_;
        _uriSuffix = uriSuffix_;
        emit BaseURIUpdated(baseURI_, uriSuffix_);
    }

    /// @notice Send the ETH proceeds to `to`.
    function withdraw(address payable to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        (bool ok,) = to.call{value: address(this).balance}("");
        if (!ok) revert WithdrawFailed();
    }

    /// @notice Send this contract's whole balance of an ERC20 to `to`.
    function withdrawToken(address token, address to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        IERC20(token).safeTransfer(to, IERC20(token).balanceOf(address(this)));
    }

    function _setPhases(uint64 startTime_, Phase[] memory phases_) private {
        uint256 count = phases_.length;
        if (count == 0 || count > 3) revert InvalidPhases();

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
