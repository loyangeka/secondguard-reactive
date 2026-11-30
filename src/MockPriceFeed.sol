// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title MockPriceFeed — a controllable price oracle on the origin chain (Base Sepolia).
/// @notice Stands in for a fast-moving market feed. The owner pushes new prices; every push
///         emits `PriceUpdated`, which is the event the reactive contract subscribes to.
///         Neither parameter is indexed, so subscribers receive both values in the log data.
contract MockPriceFeed {
    address public owner;
    int256 public price;
    uint256 public updatedAt;
    uint256 public updates;

    event PriceUpdated(int256 price, uint256 updatedAt);

    constructor() {
        owner = msg.sender;
    }

    function setPrice(int256 price_) external {
        require(msg.sender == owner, "not owner");
        price = price_;
        updatedAt = block.timestamp;
        updates += 1;
        emit PriceUpdated(price_, block.timestamp);
    }
}
