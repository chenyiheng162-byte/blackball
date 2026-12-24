// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ISemaphoreVerifier} from "@semaphore-protocol/contracts/interfaces/ISemaphoreVerifier.sol";
import {LibClone} from "solady/src/utils/LibClone.sol";
import {UpgradeableBeacon} from "solady/src/utils/UpgradeableBeacon.sol";
import {BlackballVault} from "../BlackballVault.sol";
import {BlackballFlapVault} from "./BlackballFlapVault.sol";
import {DirectLaunchVaultFactoryBase} from "./vendor/DirectLaunchVaultFactoryBase.sol";
import {Distribution} from "./vendor/Distribution.sol";
import {IPortalTypes} from "./vendor/IPortal.sol";
import {FactoryPolicy, FieldDescriptor, VaultDataSchema} from "./vendor/IVaultSchemas.sol";

/// @title BlackballFlapVaultFactory
/// @notice Name this factory in a launch's VAULT fee slot and the token's creator can no longer take the tax unseen.
contract BlackballFlapVaultFactory is DirectLaunchVaultFactoryBase {
    address public immutable beacon;

    event BlackballVaultCreated(address indexed vault, address indexed token, address indexed payee);

    error BlockTooExpensive(uint256 needed, uint256 most);

    constructor(ISemaphoreVerifier verifier, uint32 minWait) {
        beacon = address(new UpgradeableBeacon(address(this), address(new BlackballFlapVault(verifier, minWait))));
    }

    function newVault(address token, address creator, uint8 launchKind, bytes calldata launchParams)
        external
        override
        onlyHub
        returns (address vault)
    {
        (IPortalTypes.CreateTaxTokenParams memory p, Distribution memory d, bytes memory vaultData) =
            _validateLaunch(token, creator, launchKind, launchParams);
        _requireNoReserveDistribution(d);
        if (vaultData.length != 192) revert InvalidVaultData();
        BlackballVault.Terms memory t = abi.decode(vaultData, (BlackballVault.Terms));

        // The vault checks this again on every ask. Failing here keeps a launch from locking its own creator out.
        uint256 most = p.totalSupply * 500 / 10_000;
        if (t.seatSize > most || t.seatSize * t.ballsToBlock > most) {
            revert BlockTooExpensive(t.seatSize, most);
        }

        vault = LibClone.deployDeterministicERC1967BeaconProxy(beacon, bytes32(uint256(uint160(token))));
        BlackballFlapVault(payable(vault)).initialize(token, p.quoteToken, t);
        emit BlackballVaultCreated(vault, token, t.payee);
    }

    function isQuoteTokenSupported(address) public pure override returns (bool) {
        return true; // native coin or any ERC-20 the Portal takes; both are read by balance
    }

    function vaultDataSchema() public pure override returns (VaultDataSchema memory s) {
        s.description = "Holds your share of the trading tax. You ask before you withdraw; holders can block an ask in secret.";
        s.fields = new FieldDescriptor[](6);
        s.fields[0] = FieldDescriptor("payee", "address", "Who may ask and gets paid", 0);
        s.fields[1] = FieldDescriptor("seatSize", "uint256", "Tokens locked for one seat", 18);
        s.fields[2] = FieldDescriptor("ballsToBlock", "uint256", "Black balls that block an ask", 0);
        s.fields[3] = FieldDescriptor("notice", "uint256", "Seconds of notice before the ballot", 0);
        s.fields[4] = FieldDescriptor("ballot", "uint256", "Seconds the ballot is open", 0);
        s.fields[5] = FieldDescriptor("ballTip", "uint256", "Tip for posting a black ball", 18);
    }

    function tokenCreationPolicies() public pure override returns (FactoryPolicy[] memory p) {
        p = new FactoryPolicy[](1);
        p[0] = FactoryPolicy({
            target: "seatSize",
            operator: "lte",
            value: abi.encode(uint256(500)),
            description: "Blocking an ask may need at most 5% of the supply: seatSize x ballsToBlock."
        });
    }

    function upgradeVaultImplementation(address newImplementation) external override onlyGuardian {
        UpgradeableBeacon(beacon).upgradeTo(newImplementation);
    }
}
