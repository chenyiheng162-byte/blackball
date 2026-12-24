// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "solady/src/tokens/ERC20.sol";

/// @dev Test and demo token. `cutBps` makes transfers arrive short.
contract PlayToken is ERC20 {
    uint256 public cutBps;

    function name() public pure override returns (string memory) {
        return "Play Token";
    }

    function symbol() public pure override returns (string memory) {
        return "PLAY";
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setCut(uint256 bps) external {
        cutBps = bps;
    }

    function _afterTokenTransfer(address from, address to, uint256 amount) internal override {
        if (cutBps != 0 && from != address(0) && to != address(0)) _burn(to, amount * cutBps / 10_000);
    }
}
