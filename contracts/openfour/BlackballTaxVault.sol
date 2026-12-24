// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ISemaphoreVerifier} from "@semaphore-protocol/contracts/interfaces/ISemaphoreVerifier.sol";
import {BlackballVault} from "../BlackballVault.sol";
import {ITaxVault} from "./vendor/ITaxVault.sol";
import {ModuleEncodeSchema, ParamDescriptor} from "./vendor/libraries/OpenFourTypes.sol";


/// @title BlackballTaxVault
/// @notice {BlackballVault} as an OpenFour TaxVault template, for Four.meme's `ForwardVault` ("Unverified Royalty") path.
/// @dev ForwardVault clones this contract and calls `initialize`. It sends native coin when the quote is wrapped
///      native and the ERC-20 otherwise, so the vault has to know which of the two it will get.
contract BlackballTaxVault is BlackballVault, ITaxVault {
    bytes32 public constant TYPE_ID = keccak256("Blackball.TaxVault.v1");
    /// @notice The chain's wrapped native coin.
    address public immutable wrappedNative;

    /// @dev The quote exactly as ForwardVault passed it; `asset` is zero when that is wrapped native.
    address private _quote;
    address private _funder;

    event Received(address indexed sender, uint256 amount);

    error WrongAsset();
    error NotFunder();

    constructor(ISemaphoreVerifier verifier_, uint32 minWait_, address wrappedNative_)
        BlackballVault(verifier_, minWait_)
    {
        wrappedNative = wrappedNative_;
    }

    function initialize(address token, address quote, address, address[] calldata, bytes calldata initParams)
        external
        override
        initializer
    {
        _quote = quote;
        _funder = msg.sender;
        _open(token, quote == wrappedNative ? address(0) : quote, abi.decode(initParams, (Terms)));
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    function onERC20TaxReceived(address asset_, uint256) external view override {
        if (msg.sender != _funder && msg.sender != seatToken) revert NotFunder();
        if (asset_ != _quote) revert WrongAsset();
    }

    /// @dev ForwardVault does not forward this. Seats are taken by locking tokens instead.
    function updateShares(address, address, uint256, uint256) external pure override {}

    function taxVaultToken() external view override returns (address) {
        return seatToken;
    }

    function taxVaultQuote() external view override returns (address) {
        return _quote;
    }

    function taxVaultTypeId() external pure override returns (bytes32) {
        return TYPE_ID;
    }

    /// @notice Zero: the template's author waives the 6% royalty, so all of the creator's tax reaches the vault.
    function authorWallet() external pure override returns (address) {
        return address(0);
    }

    function moduleEncodeSchema() external pure override returns (ModuleEncodeSchema memory) {
        ParamDescriptor[] memory p = new ParamDescriptor[](6);
        p[0] = ParamDescriptor("payee", "address", 0, false, "Payee", "", "Who may ask and gets paid", "", "");
        p[1] = ParamDescriptor("seatSize", "uint256", 18, false, "Seat size", "", "Tokens locked for one seat", "", "");
        p[2] = ParamDescriptor("ballsToBlock", "uint32", 0, false, "Balls to block", "3", "Seat size x this may be at most 5% of supply", "1", "");
        p[3] = ParamDescriptor("notice", "uint32", 0, false, "Notice", "86400", "Seconds before the ballot opens", "", "2592000");
        p[4] = ParamDescriptor("ballot", "uint32", 0, false, "Ballot", "172800", "Seconds the ballot is open", "", "2592000");
        p[5] = ParamDescriptor("ballTip", "uint96", 18, true, "Ball tip", "0", "Paid from the vault to whoever posts a black ball", "", "");
        return ModuleEncodeSchema("Blackball.TaxVault", 1, p);
    }
}
