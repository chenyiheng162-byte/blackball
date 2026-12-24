// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ISemaphoreVerifier} from "@semaphore-protocol/contracts/interfaces/ISemaphoreVerifier.sol";
import {LibString} from "solady/src/utils/LibString.sol";
import {BlackballVault} from "../BlackballVault.sol";
import {DirectLaunchVaultBase} from "./vendor/DirectLaunchVaultBase.sol";
import {ApproveAction, FieldDescriptor, VaultMethodSchema, VaultUISchema} from "./vendor/IVaultSchemas.sol";

/// @title BlackballFlapVault
/// @notice {BlackballVault} as a Flap Pool Launch vault: the recipient of a token's VAULT fee slot.
contract BlackballFlapVault is BlackballVault, DirectLaunchVaultBase {
    using LibString for uint256;
    using LibString for address;

    /// @notice The factory that may initialize a vault, fixed in the implementation.
    address public immutable factory;

    event FlapBlackballReceived(uint256 amount);

    error NotFactory();

    constructor(ISemaphoreVerifier verifier_, uint32 minWait_) BlackballVault(verifier_, minWait_) {
        factory = msg.sender;
    }

    function initialize(address token, address quoteToken, Terms calldata t) external initializer {
        if (msg.sender != factory) revert NotFactory();
        _open(token, quoteToken, t);
    }

    receive() external payable {
        emit FlapBlackballReceived(msg.value);
    }

    /// @notice The launched token, under the name Flap's UI looks up for approvals.
    function taxToken() external view returns (address) {
        return seatToken;
    }

    /// @dev Flap requires every permissioned method to accept its Guardian. The money still goes to the payee, and
    ///      holders can still block the ask.
    function _mayAsk(address who) internal view override returns (bool) {
        return super._mayAsk(who) || who == _getGuardian();
    }

    function description() public view override returns (string memory) {
        Terms memory t = _terms;
        return string.concat(
            "Tax revenue is held for ",
            t.payee.toHexString(),
            ", who must ask before each withdrawal. Holders lock ",
            (t.seatSize / 1e18).toString(),
            " tokens for a seat and can object in secret; ",
            uint256(t.ballsToBlock).toString(),
            " black balls block an ask. No fee. Up to ",
            uint256(t.ballsToBlock).toString(),
            " tips of ",
            uint256(t.ballTip).toString(),
            " wei per ask go to whoever posts the black balls. Now held: ",
            pot().toString(),
            " wei; asks so far: ",
            askCount.toString(),
            "."
        );
    }

    function vaultUISchema() public pure override returns (VaultUISchema memory s) {
        s.vaultType = "BlackballVault";
        s.description = "Holders can secretly block what the creator takes out of the trading tax.";
        s.methods = new VaultMethodSchema[](5);

        s.methods[0].name = "pot";
        s.methods[0].description = "Tax held by the vault";
        s.methods[0].outputs = _one("amount", "uint256", "Held", 18);

        s.methods[1].name = "stage";
        s.methods[1].description = "0 none, 1 notice, 2 ballot, 3 passed, 4 blocked, 5 paid";
        s.methods[1].outputs = _one("stage", "uint16", "Stage of the latest ask", 0);

        s.methods[2].name = "ask";
        s.methods[2].description = "Creator only: ask to withdraw";
        s.methods[2].inputs = new FieldDescriptor[](2);
        s.methods[2].inputs[0] = FieldDescriptor("amount", "uint256", "Amount", 18);
        s.methods[2].inputs[1] = FieldDescriptor("reason", "string", "What it is for", 0);
        s.methods[2].isWriteMethod = true;

        s.methods[3].name = "takeSeat";
        s.methods[3].description = "Lock one seat of tokens. Approve the seat size first; get a commitment from the Blackball page";
        s.methods[3].inputs = _one("commitment", "uint256", "Identity commitment", 0);
        s.methods[3].isWriteMethod = true;

        s.methods[4].name = "pay";
        s.methods[4].description = "Pay an ask that got through its ballot";
        s.methods[4].isWriteMethod = true;
    }

    function _one(string memory name, string memory kind, string memory text, uint8 decimals)
        private
        pure
        returns (FieldDescriptor[] memory f)
    {
        f = new FieldDescriptor[](1);
        f[0] = FieldDescriptor(name, kind, text, decimals);
    }
}
