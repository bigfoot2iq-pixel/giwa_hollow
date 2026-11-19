import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyLiveAccounts,
  describeTradeError,
  getContractRevertMessage,
  getWalletErrorCode,
  isChainMismatchError,
  isDisconnectedWalletError,
  isUnauthorizedWalletError,
  isUnknownChainError,
  isUserRejection,
  isWalletBusyError,
  parseChainIdResponse,
} from "./wallet-errors.ts";

const TRADER = "0x52Eff600E9a0317981C1E3EE882c4b6d6E053f5D";
const OTHER = "0xA310233a57823c874fE92b024Ea3170Cd621B669";

test("reads a top-level EIP-1193 code", () => {
  assert.equal(getWalletErrorCode({ code: 4100 }), 4100);
  assert.equal(getWalletErrorCode({ code: "4902" }), 4902);
});

test("finds the code inside viem's cause chain", () => {
  const error = {
    name: "ContractFunctionExecutionError",
    shortMessage: "The contract function reverted",
    cause: { name: "ProviderRpcError", code: 4100, message: "Unauthorized" },
  };
  assert.equal(getWalletErrorCode(error), 4100);
  assert.equal(isUnauthorizedWalletError(error), true);
});

test("recognises viem's 4100 wording without a code (the reported toast)", () => {
  const error = new Error(
    "The requested method and/or account has not been authorized by the user.",
  );
  assert.equal(isUnauthorizedWalletError(error), true);
  assert.match(describeTradeError(error), /Reconnect/i);

  const sdk = { message: "Must call 'eth_requestAccounts' before other methods" };
  assert.equal(isUnauthorizedWalletError(sdk), true);
});

test("does not treat RPC 401s or Ownable reverts as a wallet authorization failure", () => {
  assert.equal(
    isUnauthorizedWalletError({ message: "HTTP request failed. Status: 401 Unauthorized" }),
    false,
  );
  assert.equal(
    isUnauthorizedWalletError({
      name: "ContractFunctionRevertedError",
      message: 'The contract function "pause" reverted. OwnableUnauthorizedAccount(0x0)',
    }),
    false,
  );
});

test("does not mistake a user rejection for an authorization failure", () => {
  const error = { code: 4001, message: "User rejected the request." };
  assert.equal(isUserRejection(error), true);
  assert.equal(isUnauthorizedWalletError(error), false);
  assert.match(describeTradeError(error), /cancelled/i);
});

test("flags unknown-chain, wrong-chain and disconnected wallet errors", () => {
  assert.equal(isUnknownChainError({ code: 4902 }), true);
  assert.equal(isChainMismatchError({ code: 4902 }), true);
  assert.equal(isChainMismatchError({ message: "Unrecognized chain ID" }), true);
  assert.match(describeTradeError({ code: 4902 }), /Add GIWA Sepolia/);

  // viem's assertCurrentChain failure.
  const mismatch = {
    name: "ChainMismatchError",
    shortMessage:
      "The current chain of the wallet (id: 1) does not match the target chain for the transaction (id: 91342 – GIWA Sepolia).",
  };
  assert.equal(isChainMismatchError(mismatch), true);
  assert.equal(isUnknownChainError(mismatch), false);
  assert.match(describeTradeError(mismatch), /different network/);

  assert.equal(isDisconnectedWalletError({ code: 4900 }), true);
  assert.equal(isDisconnectedWalletError({ code: 4901 }), true);
  assert.equal(isDisconnectedWalletError({ name: "ConnectorNotConnectedError" }), true);
  assert.equal(isWalletBusyError({ code: -32002 }), true);
});

test("maps contract reverts to trader-friendly copy", () => {
  const slippage = {
    name: "ContractFunctionExecutionError",
    cause: { message: "Error: Slippage exceeded" },
  };
  assert.match(describeTradeError(slippage), /price moved/i);
  assert.match(describeTradeError(slippage), /Max slippage/);

  const seeded = { cause: { message: "Error: Pool not seeded" } };
  assert.match(describeTradeError(seeded), /no liquidity/i);

  const allowance = { message: "ERC20InsufficientAllowance(0x1, 0, 5)" };
  assert.match(describeTradeError(allowance), /Approve ARIWA/i);

  const paused = { cause: { name: "ContractFunctionRevertedError", message: "EnforcedPause()" } };
  assert.match(describeTradeError(paused), /paused/i);

  assert.equal(getContractRevertMessage({ code: 4100 }), undefined);
});

test("a revert wrapped in a wallet's generic -32603 still reads as the revert", () => {
  const wrapped = {
    code: -32603,
    message: "Internal JSON-RPC error.",
    data: { message: "execution reverted: Slippage exceeded" },
  };
  assert.match(describeTradeError(wrapped), /price moved/i);
  assert.match(
    describeTradeError({ code: -32603, message: "Internal JSON-RPC error." }),
    /could not submit/,
  );
});

test("classifies the wallet's live accounts against the trading address", () => {
  assert.deepEqual(classifyLiveAccounts(undefined, TRADER), { status: "unknown" });
  assert.deepEqual(classifyLiveAccounts([], TRADER), { status: "locked" });
  assert.deepEqual(classifyLiveAccounts([null, "nope"], TRADER), { status: "locked" });
  // Case-insensitive: wallets return lowercase, wagmi stores checksummed.
  assert.deepEqual(classifyLiveAccounts([TRADER.toLowerCase()], TRADER), {
    status: "ok",
  });
  assert.deepEqual(classifyLiveAccounts([OTHER, TRADER], TRADER), { status: "ok" });
  assert.deepEqual(classifyLiveAccounts([OTHER], TRADER), {
    status: "switched",
    accounts: [OTHER],
  });
});

test("parses eth_chainId responses", () => {
  assert.equal(parseChainIdResponse("0x164ce"), 91342);
  assert.equal(parseChainIdResponse("0x164CE"), 91342);
  assert.equal(parseChainIdResponse(91342), 91342);
  assert.equal(parseChainIdResponse("91342"), 91342);
  assert.equal(parseChainIdResponse(""), undefined);
  assert.equal(parseChainIdResponse("0x"), undefined);
  assert.equal(parseChainIdResponse(null), undefined);
});

test("falls back to the wallet message and never loops on circular errors", () => {
  const circular: Record<string, unknown> = { message: "Socket closed" };
  circular.cause = circular;
  assert.equal(getWalletErrorCode(circular), undefined);
  assert.match(describeTradeError(circular), /Socket closed/);
  assert.equal(describeTradeError(undefined), "Something went wrong.");
});
