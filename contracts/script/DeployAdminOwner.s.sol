// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ValidatorDeployment} from "./DeployValidator.s.sol";
import {AdminOwner} from "../src/safe/AdminOwner.sol";

/// @notice Members' owners (AdminOwner) at the same address on every chain:
///         - AdminOwner's code once per chain, with CREATE2 through the deterministic deployment proxy and a fixed salt;
///         - per member, an ERC-1167 minimal proxy to it, with CREATE2 through the same proxy and a fixed salt. The
///           proxy's creation code first stores the first admin key and its verifier, so its address follows from
///           that key, and whoever deploys at that address can only have deployed this. No factory: anyone may send
///           either deployment.
/// @dev    AdminOwner's creation code comes from the repository's compiler settings (foundry.toml). A change to its
///         source or the settings changes its address, and with it every member's.
library AdminOwnerDeployment {
    bytes32 internal constant CODE_SALT = keccak256("Winterlock.owner.code.v1");
    bytes32 internal constant SALT = keccak256("Winterlock.owner.v1");

    function predictCode() internal pure returns (address) {
        return ValidatorDeployment._create2(CODE_SALT, type(AdminOwner).creationCode);
    }

    /// Deploys AdminOwner's code unless it exists; returns its address either way
    function deployCode() internal returns (address) {
        return ValidatorDeployment._deploy(CODE_SALT, type(AdminOwner).creationCode);
    }

    /// The 45 bytes of a member's owner: the ERC-1167 minimal proxy to `code`
    function proxyCode(address code) internal pure returns (bytes memory) {
        return abi.encodePacked(hex"363d3d373d3d3d363d73", code, hex"5af43d82803e903d91602b57fd5bf3");
    }

    /// Creation code of the owner whose first admin key is (verifier, key): 128 bytes
    ///   7f [verifier: 20][zero: 12]  6000 55     word 0 = verifier in the high 20 bytes, the counter 0
    ///   7f [key: 32]                 6001 55     word 1 = key
    ///   602d 80 6053 6000 39 6000 f3             return the 45 bytes that follow, which start at byte 0x53
    ///   [the minimal proxy to `code`]
    function initCode(address code, address verifier, bytes32 key) internal pure returns (bytes memory) {
        return abi.encodePacked(
            hex"7f",
            bytes32(bytes20(verifier)),
            hex"600055",
            hex"7f",
            key,
            hex"600155",
            hex"602d8060536000396000f3",
            proxyCode(code)
        );
    }

    function predict(address verifier, bytes32 key) internal pure returns (address) {
        return ValidatorDeployment._create2(SALT, initCode(predictCode(), verifier, key));
    }

    /// Deploys AdminOwner's code and the owner of (verifier, key), each unless it exists; returns the owner's address
    /// either way
    function deploy(address verifier, bytes32 key) internal returns (address) {
        return ValidatorDeployment._deploy(SALT, initCode(deployCode(), verifier, key));
    }
}
