// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { AbstractReactive } from "@reactive/src/base/AbstractReactive.sol";

/// @title SecondGuardReactive — a reactive stop-loss / take-profit guard (Reactive Lasna).
/// @notice Subscribes to `PriceUpdated` events from a price feed on Base Sepolia.
///         Every price update reaches `react()` as a reactive transaction; when the
///         price breaches the stop-loss or take-profit threshold, this contract asks
///         Reactive Network to call `executeExit` on the paired vault — on its own,
///         with no keeper, bot, or user transaction in between. On Omni's ~1-second
///         blocks the full loop (origin event → reaction → callback) lands in seconds,
///         which is what the "Every Second Counts" track is about.
/// @dev One-shot by design: after firing once, the guard stays spent until the owner
///      re-arms it for the next position, so a flapping price cannot spam exits.
contract SecondGuardReactive is AbstractReactive {
    uint256 public constant ORIGIN_CHAIN_ID = 84532; // Base Sepolia
    uint256 public constant DESTINATION_CHAIN_ID = 84532; // Base Sepolia
    uint64 private constant CALLBACK_GAS_LIMIT = 1000000;
    uint256 private constant PRICE_UPDATED_TOPIC_0 = uint256(keccak256("PriceUpdated(int256,uint256)"));

    address public owner;
    address public immutable feed;
    address public recipient;

    int256 public stopLoss;
    int256 public takeProfit;
    bool public armed;
    bool public fired;
    int256 public lastPrice;
    uint256 public reactions;

    event GuardTriggered(int256 price, uint8 reason, uint256 originTimestamp);
    event RecipientSet(address recipient);
    event ThresholdsSet(int256 stopLoss, int256 takeProfit);
    event Rearmed();

    constructor(address feed_, int256 stopLoss_, int256 takeProfit_) payable {
        owner = msg.sender;
        feed = feed_;
        stopLoss = stopLoss_;
        takeProfit = takeProfit_;
        armed = true;
        SYSTEM.subscribe(
            ORIGIN_CHAIN_ID, feed_, PRICE_UPDATED_TOPIC_0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    /// @notice Sets the vault that receives exit callbacks. Set once after the vault
    ///         is deployed with this contract's address (see AbstractCallback).
    function setRecipient(address recipient_) external onlyOwner {
        recipient = recipient_;
        emit RecipientSet(recipient_);
    }

    function setThresholds(int256 stopLoss_, int256 takeProfit_) external onlyOwner {
        require(stopLoss_ < takeProfit_, "sl >= tp");
        stopLoss = stopLoss_;
        takeProfit = takeProfit_;
        emit ThresholdsSet(stopLoss_, takeProfit_);
    }

    /// @notice Re-arms the guard for the next position after it has fired.
    function rearm() external onlyOwner {
        fired = false;
        armed = true;
        emit Rearmed();
    }

    /// @notice Settles outstanding debt from this contract's own balance.
    function coverDebt() external {
        _coverDebt();
    }

    /// @inheritdoc IReactive
    function react(LogRecord memory log_) external onlySystem {
        // Only the feed's PriceUpdated logs (LOG1: topic0 + data, no indexed params).
        if (log_.topic0 != PRICE_UPDATED_TOPIC_0 || log_.opCode != 1) {
            return;
        }
        (int256 price, uint256 originTimestamp) = abi.decode(log_.data, (int256, uint256));
        lastPrice = price;
        reactions += 1;

        if (!armed || fired || recipient == address(0)) {
            return;
        }
        uint8 reason = 0;
        if (price <= stopLoss) {
            reason = 1; // stop-loss
        } else if (price >= takeProfit) {
            reason = 2; // take-profit
        }
        if (reason == 0) {
            return;
        }
        fired = true;

        bytes memory payload = abi.encodeWithSignature(
            "executeExit(address,int256,uint256,uint8)", address(0), price, originTimestamp, reason
        );
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: DESTINATION_CHAIN_ID,
                recipient: recipient,
                gasLimit: CALLBACK_GAS_LIMIT,
                payload: payload
            })
        );
        emit GuardTriggered(price, reason, originTimestamp);
    }
}
