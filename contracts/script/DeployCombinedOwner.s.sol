// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {LibClone} from "solady/utils/LibClone.sol";
import {ValidatorDeployment} from "./DeployValidator.s.sol";
import {WotsVerifierD6} from "../src/WotsVerifierD6.sol";
import {LeanSphincsFVerifier} from "../src/LeanSphincsFVerifier.sol";

/// @notice Members' combined owners (CombinedOwner) at the same address on every chain, as the app pins them
///         (core/src/combined.rs) and as the Sepolia trial deployed them (bench/combined/trial.py):
///         - the leanSphincs-f key verifier (LeanSphincsFVerifier), the D6 WOTS verifier (WotsVerifierD6), the
///           CombinedOwner implementation for WOTS parameter set D6 and its CombinedOwnerFactory, each with CREATE2
///           through the deterministic deployment proxy and a fixed salt;
///         - per member, the factory's clone of the implementation with the first main key and its verifier in its
///           code, with CREATE2 and the key as the salt.
///         The two verifiers are built with the repository's settings, whose runtime bytes the formal verification is
///         about (formal/wots-evm, formal/lsf-evm). The implementation and the factory come from their build artifacts:
///         CombinedOwner.sol is built with settings of its own (foundry.toml), and a file that imported it would build
///         it with this file's.
library CombinedOwnerDeployment {
    bytes32 internal constant WOTS_D6_SALT = keccak256("Winterlock.wots-verifier-d6.v3");
    bytes32 internal constant KEY_VERIFIER_F_SALT = keccak256("Winterlock.leansphincs-f-verifier.v1");
    bytes32 internal constant IMPLEMENTATION_SALT = keccak256("Winterlock.combined-owner.implementation.v1");
    bytes32 internal constant FACTORY_SALT = keccak256("Winterlock.combined-owner.factory.v1");
    string internal constant OWNER_ARTIFACT = "CombinedOwner.sol:CombinedOwner";
    string internal constant FACTORY_ARTIFACT = "CombinedOwnerFactory.sol:CombinedOwnerFactory";

    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// The D6 WOTS verifier: its creation code (no constructor arguments), built with the repository's settings, whose
    /// runtime bytes the formal verification is about (formal/wots)
    function wotsVerifierD6InitCode() internal pure returns (bytes memory) {
        return type(WotsVerifierD6).creationCode;
    }

    function predictWotsVerifierD6() internal pure returns (address) {
        return ValidatorDeployment._create2(WOTS_D6_SALT, wotsVerifierD6InitCode());
    }

    /// Deploys the D6 WOTS verifier unless it exists; returns its address either way
    function deployWotsVerifierD6() internal returns (address) {
        return ValidatorDeployment._deploy(WOTS_D6_SALT, wotsVerifierD6InitCode());
    }

    /// The leanSphincs-f key verifier: its creation code (no constructor arguments), whose runtime bytes the formal
    /// verification is about (formal/lsf-evm)
    function keyVerifierFInitCode() internal pure returns (bytes memory) {
        return type(LeanSphincsFVerifier).creationCode;
    }

    function predictKeyVerifierF() internal pure returns (address) {
        return ValidatorDeployment._create2(KEY_VERIFIER_F_SALT, keyVerifierFInitCode());
    }

    /// Deploys the leanSphincs-f key verifier unless it exists; returns its address either way
    function deployKeyVerifierF() internal returns (address) {
        return ValidatorDeployment._deploy(KEY_VERIFIER_F_SALT, keyVerifierFInitCode());
    }

    /// The implementation: creation code ‖ abi.encode(params, the D6 WOTS verifier)
    function implementationInitCode(uint256 params) internal view returns (bytes memory) {
        return abi.encodePacked(VM.getCode(OWNER_ARTIFACT), abi.encode(params, predictWotsVerifierD6()));
    }

    function predictImplementation(uint256 params) internal view returns (address) {
        return ValidatorDeployment._create2(IMPLEMENTATION_SALT, implementationInitCode(params));
    }

    /// The factory: creation code ‖ abi.encode(implementation)
    function factoryInitCode(address implementation) internal view returns (bytes memory) {
        return abi.encodePacked(VM.getCode(FACTORY_ARTIFACT), abi.encode(implementation));
    }

    function predictFactory(uint256 params) internal view returns (address) {
        return ValidatorDeployment._create2(FACTORY_SALT, factoryInitCode(predictImplementation(params)));
    }

    /// A member's owner for a first main key of leanSphincs-f
    function predict(uint256 params, bytes32 key) internal view returns (address) {
        return LibClone.predictDeterministicAddress(
            predictImplementation(params), abi.encodePacked(predictKeyVerifierF(), key), key, predictFactory(params)
        );
    }

    /// Deploys whatever of the verifiers, the implementation and the factory is missing; returns the factory
    function deployShared(uint256 params) internal returns (address factory) {
        deployKeyVerifierF();
        deployWotsVerifierD6();
        address implementation = ValidatorDeployment._deploy(IMPLEMENTATION_SALT, implementationInitCode(params));
        factory = ValidatorDeployment._deploy(FACTORY_SALT, factoryInitCode(implementation));
    }
}
