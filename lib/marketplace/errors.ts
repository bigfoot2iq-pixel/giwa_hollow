import { BaseError, ContractFunctionRevertedError } from "viem";
import {
  getWalletErrorSummary,
  isChainMismatchError,
  isUserRejection,
} from "@/lib/utils/wallet-errors";

/** Plain-language messages for AriwaMarketplace's and LaunchpadCollection's custom errors. */
const MARKET_ERRORS: Record<string, string> = {
  CollectionDisabled: "Trading on this collection is paused right now.",
  UnknownCollection: "This collection is not on the marketplace.",
  CurrencyNotAllowed: "That payment currency is not accepted.",
  InvalidPrice: "Enter a price above zero.",
  InvalidExpiry: "Pick a duration between one hour and one year.",
  InvalidQuantity: "Choose between 1 and 100 items.",
  NotTokenOwner: "Your wallet does not own this item.",
  NotApproved: "Approve the marketplace for this collection first.",
  ListingInactive: "This listing was already sold or cancelled.",
  ListingExpired: "This listing has expired.",
  ListingInvalid: "This listing can no longer be bought.",
  NotAuthorized: "Only the owner of this listing or offer can do that.",
  OwnTokenOrOffer: "You cannot trade with yourself.",
  WrongPayment: "The payment amount did not match the price.",
  OfferInactive: "This offer was already accepted or cancelled.",
  OfferExpired: "This offer has expired.",
  TokenMismatch: "That item does not match this offer.",
  NothingPurchased: "None of the items in your cart were still available.",
  NothingToWithdraw: "There is nothing to withdraw.",
  EnforcedPause: "The marketplace is paused for maintenance.",
  CollectionExists: "That collection is already launched.",
  NotERC721: "That contract is not an ERC-721 collection.",
  InvalidRoyalty: "Creator earnings must be at most 10% and need a receiver.",
  InvalidFee: "The platform fee can be at most 10%.",
  OwnableUnauthorizedAccount: "Only the owner of this contract can do that.",
  ERC20InsufficientAllowance: "Approve the token amount first.",
  ERC20InsufficientBalance: "Your balance is too low.",
  MintClosed: "Minting is not open right now.",
  PhaseChanged: "The mint is moving to another phase. Check the price and try again.",
  NotAllowlisted: "This wallet is not on the list for this phase.",
  ExceedsWalletCap: "That is more than this wallet can mint in this phase.",
  ExceedsSupply: "There are not that many NFTs left.",
  InvalidSupply: "The supply cannot go below what is minted, or up once minting has started.",
  NotPlatform: "Only the platform wallet of this collection can do that.",
  InvalidPhases: "The contract rejected this phase schedule.",
};

/** The payment token's errors, which the contract being called does not list in its ABI. */
const TOKEN_ERROR_SELECTORS: Record<string, string> = {
  "0xfb8f41b2": "ERC20InsufficientAllowance",
  "0xe450d38c": "ERC20InsufficientBalance",
};

export function marketErrorMessage(error: unknown): string {
  if (isUserRejection(error)) return "You rejected the request in your wallet.";
  if (isChainMismatchError(error)) return "Switch your wallet to GIWA Sepolia and try again.";

  if (error instanceof BaseError) {
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName ?? TOKEN_ERROR_SELECTORS[revert.signature ?? ""];
      if (name && MARKET_ERRORS[name]) return MARKET_ERRORS[name];
      if (revert.reason) return revert.reason;
    }
    const text = `${error.shortMessage} ${error.details ?? ""}`;
    if (/insufficient funds/i.test(text)) return "Your ETH balance cannot cover this transaction and its gas.";
    for (const [name, message] of Object.entries(MARKET_ERRORS)) {
      if (text.includes(name)) return message;
    }
    return error.shortMessage;
  }

  return getWalletErrorSummary(error) || "Something went wrong. Please try again.";
}
