// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {LibClone} from "solady/src/utils/LibClone.sol";
import {ITaxVault} from "../openfour/vendor/ITaxVault.sol";

/// @dev Clones and initializes a TaxVault template the way OpenFour's ForwardVault does. Unit tests and the web demo
///      use it; the fork test uses the real ForwardVault.
contract Funder {
    event Cloned(address vault);

    function open(address template, address token, address quote, bytes calldata initData) external returns (address v) {
        v = LibClone.clone(template);
        ITaxVault(v).initialize(token, quote, msg.sender, new address[](0), initData);
        emit Cloned(v);
    }
}
