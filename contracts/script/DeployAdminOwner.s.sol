// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Create2Deployment} from "./Create2Deployment.sol";
import {AdminOwner} from "../src/safe/AdminOwner.sol";
import {WotsVerifierD6} from "../src/WotsVerifierD6.sol";
import {LeanSphincsFVerifier} from "../src/LeanSphincsFVerifier.sol";

/// @notice Members' owners (AdminOwner) at the same address on every chain:
///         - the verifiers it calls once per chain, each with CREATE2 through the deterministic deployment proxy and a
///           fixed salt: the D6 WOTS verifier (WotsVerifierD6) for one-time keys, and the leanSphincs-f key verifier
///           (LeanSphincsFVerifier) for the admin key and the devices' keys. Both are built with the repository's
///           settings, whose runtime bytes the formal verification is about (formal/wots-evm, formal/lsf-evm);
///         - AdminOwner's code once per chain, the same way;
///         - per member, an ERC-1167 minimal proxy to it, with CREATE2 through the same proxy and a fixed salt. The
///           proxy's creation code first stores the first admin key and its verifier, so its address follows from
///           that key, and whoever deploys at that address can only have deployed this. No factory: anyone may send
///           either deployment.
/// @dev    AdminOwner's creation code comes from the repository's compiler settings (foundry.toml). A change to its
///         source or the settings changes its address, and with it every member's. The verifiers' salts are the ones
///         they were first deployed under, for the combined owner (until December 2026 in
///         script/DeployCombinedOwner.s.sol, tag pre-cleanup-2026-12), so their addresses stay where AdminOwner calls
///         them.
library AdminOwnerDeployment {
    bytes32 internal constant CODE_SALT = keccak256("Winterlock.owner.code.v1");
    bytes32 internal constant SALT = keccak256("Winterlock.owner.v1");
    bytes32 internal constant WOTS_D6_SALT = keccak256("Winterlock.wots-verifier-d6.v3");
    bytes32 internal constant KEY_VERIFIER_F_SALT = keccak256("Winterlock.leansphincs-f-verifier.v1");

    /// The D6 WOTS verifier: its creation code (no constructor arguments), built with the repository's settings, whose
    /// runtime bytes the formal verification is about (formal/wots-evm)
    function wotsVerifierD6InitCode() internal pure returns (bytes memory) {
        return type(WotsVerifierD6).creationCode;
    }

    function predictWotsVerifierD6() internal pure returns (address) {
        return Create2Deployment._create2(WOTS_D6_SALT, wotsVerifierD6InitCode());
    }

    /// Deploys the D6 WOTS verifier unless it exists; returns its address either way
    function deployWotsVerifierD6() internal returns (address) {
        return Create2Deployment._deploy(WOTS_D6_SALT, wotsVerifierD6InitCode());
    }

    /// The leanSphincs-f key verifier: its creation code (no constructor arguments), whose runtime bytes the formal
    /// verification is about (formal/lsf-evm)
    function keyVerifierFInitCode() internal pure returns (bytes memory) {
        return type(LeanSphincsFVerifier).creationCode;
    }

    function predictKeyVerifierF() internal pure returns (address) {
        return Create2Deployment._create2(KEY_VERIFIER_F_SALT, keyVerifierFInitCode());
    }

    /// Deploys the leanSphincs-f key verifier unless it exists; returns its address either way
    function deployKeyVerifierF() internal returns (address) {
        return Create2Deployment._deploy(KEY_VERIFIER_F_SALT, keyVerifierFInitCode());
    }

    function predictCode() internal pure returns (address) {
        return Create2Deployment._create2(CODE_SALT, type(AdminOwner).creationCode);
    }

    /// Deploys AdminOwner's code unless it exists; returns its address either way
    function deployCode() internal returns (address) {
        return Create2Deployment._deploy(CODE_SALT, type(AdminOwner).creationCode);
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
        return Create2Deployment._create2(SALT, initCode(predictCode(), verifier, key));
    }

    /// Deploys AdminOwner's code and the owner of (verifier, key), each unless it exists; returns the owner's address
    /// either way
    function deploy(address verifier, bytes32 key) internal returns (address) {
        return Create2Deployment._deploy(SALT, initCode(deployCode(), verifier, key));
    }
}
