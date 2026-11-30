// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";

/// @title SecondGuardVault — the position that SecondGuard protects (Base Sepolia).
/// @notice Holds one mock position at a time. The position can only be closed by a
///         Reactive Network callback requested by the paired SecondGuardReactive
///         contract: the call must arrive through the chain's callback proxy
///         (`onlyServiceProvider`) and carry that contract's address in the first
///         payload slot (`onlyCallbackSender`). No human, bot, or keeper can call
///         `executeExit` directly — that is the point of the guard.
/// @dev This contract pays for its own callbacks in Base Sepolia ETH (see
///      AbstractPayer), so it is funded at deployment and exposes `coverDebt()`.
contract SecondGuardVault is AbstractCallback {
    uint8 public constant REASON_STOP_LOSS = 1;
    uint8 public constant REASON_TAKE_PROFIT = 2;

    address public owner;

    bool public positionOpen;
    int256 public entryPrice;
    int256 public exitPrice;
    uint8 public exitReason;
    /// @notice Seconds between the origin price event and the callback landing here.
    uint256 public lastLatencySeconds;
    uint256 public exits;

    event PositionOpened(int256 entryPrice, uint256 openedAt);
    event PositionClosed(int256 exitPrice, uint8 reason, uint256 latencySeconds, uint256 closedAt);

    constructor(IPayable callbackProxy_, address reactiveContract_)
        payable
        AbstractCallback(callbackProxy_, reactiveContract_)
    {
        owner = msg.sender;
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    /// @notice Opens the mock position the guard will watch over.
    function openPosition(int256 entryPrice_) external onlyOwner {
        require(!positionOpen, "already open");
        positionOpen = true;
        entryPrice = entryPrice_;
        exitPrice = 0;
        exitReason = 0;
        emit PositionOpened(entryPrice_, block.timestamp);
    }

    /// @notice Closes the position. Callable only as a Reactive Network callback.
    /// @param reactive_ Address of the requesting reactive contract, injected by the
    ///        network into the first payload slot; checked by `onlyCallbackSender`.
    /// @param exitPrice_ The price that breached the guard threshold.
    /// @param originTimestamp_ Timestamp of the origin event that triggered the exit,
    ///        so the end-to-end reaction latency is provable on-chain.
    /// @param reason_ 1 = stop-loss, 2 = take-profit.
    function executeExit(address reactive_, int256 exitPrice_, uint256 originTimestamp_, uint8 reason_)
        external
        onlyServiceProvider
        onlyCallbackSender(reactive_)
    {
        require(positionOpen, "no open position");
        positionOpen = false;
        exitPrice = exitPrice_;
        exitReason = reason_;
        lastLatencySeconds = block.timestamp - originTimestamp_;
        exits += 1;
        emit PositionClosed(exitPrice_, reason_, lastLatencySeconds, block.timestamp);
    }

    /// @notice Settles any outstanding callback debt from this contract's balance.
    function coverDebt() external {
        _coverDebt();
    }
}
