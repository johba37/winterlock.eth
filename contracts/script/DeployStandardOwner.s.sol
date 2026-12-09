// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {SphincsOwnerAccount} from "../src/vendor/sphincs-minus/SphincsOwnerAccount.sol";
import {Create2Deployment} from "./Create2Deployment.sol";

/// @notice The standard owner (SphincsOwnerAccount, vendored from SPHINCs-) of a leanSphincs-f key: one contract per
///         key, holding the key and the leanSphincs-f verifier as immutables, with the frame module zero, so it
///         co-signs for Safes on today's chains and sends nothing. Deployed with CREATE2 through the deterministic
///         deployment proxy under a fixed salt. Its init code holds only the key and the verifier's deterministic
///         address, so a key's standard owner has the same address on every chain.
///         The verifier is upstream's leanSphincs-f verifier (LeanSphincs-FAsm.sol, via-IR: foundry.toml), deployed
///         the same way under a fixed salt.
/// @dev    Until December 2026 both were in script/DeploySafeOwner.s.sol, with the earlier owner WinterlockOwner's
///         deployment (tag pre-cleanup-2026-12). The salts and the init code are unchanged, and so are the addresses.
library StandardOwnerDeployment {
    bytes32 internal constant SALT = keccak256("Winterlock.standard-owner.v1");
    bytes32 internal constant VERIFIER_F_SALT = keccak256("Winterlock.stateless-verifier-f.v1");
    string internal constant VERIFIER_F_ARTIFACT = "LeanSphincs-FAsm.sol:LeanSphincsFAsm";
    uint256 internal constant HIGH = 0xffffffffffffffffffffffffffffffff00000000000000000000000000000000;

    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// The leanSphincs-f verifier's creation code, from its build artifact (via-IR, foundry.toml; no constructor
    /// arguments)
    function verifierFInitCode() internal view returns (bytes memory) {
        return VM.getCode(VERIFIER_F_ARTIFACT);
    }

    function predictVerifierF() internal view returns (address) {
        return Create2Deployment._create2(VERIFIER_F_SALT, verifierFInitCode());
    }

    /// Deploys the leanSphincs-f verifier unless it exists; returns its address either way
    function deployVerifierF() internal returns (address) {
        return Create2Deployment._deploy(VERIFIER_F_SALT, verifierFInitCode());
    }

    /// Its init code for `key` (root ‖ P): the verifier takes both halves high-aligned, pkSeed = P ‖ 0^16 and
    /// pkRoot = root ‖ 0^16
    function initCode(bytes32 key) internal view returns (bytes memory) {
        return abi.encodePacked(
            type(SphincsOwnerAccount).creationCode,
            abi.encode(key << 128, key & bytes32(HIGH), predictVerifierF(), address(0))
        );
    }

    function predict(bytes32 key) internal view returns (address) {
        return Create2Deployment._create2(SALT, initCode(key));
    }

    /// Deploys the leanSphincs-f verifier, then the standard owner of `key`, each unless it exists; returns the
    /// owner's address either way
    function deploy(bytes32 key) internal returns (address) {
        deployVerifierF();
        return Create2Deployment._deploy(SALT, initCode(key));
    }
}
