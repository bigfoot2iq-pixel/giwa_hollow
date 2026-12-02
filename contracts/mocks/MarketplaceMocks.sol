// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";

/// @dev Test-only ERC-721 with open minting. Not deployed to any network.
contract MockNFT is ERC721 {
    constructor(string memory name_, string memory symbol_) ERC721(name_, symbol_) {}

    function mint(address to, uint256 tokenId) external {
        _mint(to, tokenId);
    }
}

/// @dev Test-only ERC-20 with open minting.
contract MockToken is ERC20 {
    constructor() ERC20("Mock ARIWA", "mARIWA") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev Test-only ERC-20 that burns 1% on every transfer.
contract FeeOnTransferToken is ERC20 {
    constructor() ERC20("Taxed", "TAX") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 burn = value / 100;
            super._update(from, address(0), burn);
            value -= burn;
        }
        super._update(from, to, value);
    }
}

interface IMarketplaceLike {
    function createListing(address collection, uint256 tokenId, address currency, uint256 price, uint64 expiry)
        external
        returns (uint256);
    function makeOffer(address collection, uint256 tokenId, address currency, uint256 price, uint64 expiry)
        external
        payable
        returns (uint256);
    function cancelOffer(uint256 offerId) external;
    function withdrawPending() external;
}

/// @dev A seller/bidder contract that refuses ETH until told otherwise, used
///      to prove refused payouts are credited instead of blocking a sale.
contract RefusingWallet is IERC721Receiver {
    bool public accept;

    function setAccept(bool value) external {
        accept = value;
    }

    function approveAll(address nft, address operator) external {
        IERC721(nft).setApprovalForAll(operator, true);
    }

    function list(address market, address nft, uint256 tokenId, uint256 price, uint64 expiry) external {
        IMarketplaceLike(market).createListing(nft, tokenId, address(0), price, expiry);
    }

    function offer(address market, address nft, uint256 tokenId, uint256 price, uint64 expiry) external payable {
        IMarketplaceLike(market).makeOffer{value: msg.value}(nft, tokenId, address(0), price, expiry);
    }

    function cancel(address market, uint256 offerId) external {
        IMarketplaceLike(market).cancelOffer(offerId);
    }

    function withdraw(address market) external {
        IMarketplaceLike(market).withdrawPending();
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }

    receive() external payable {
        require(accept, "no ETH");
    }
}
