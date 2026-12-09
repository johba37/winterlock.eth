// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {Ops} from "../test/utils/WotsSigner.sol";

/// @notice Deterministic addresses: contracts are deployed with CREATE2 through the deterministic deployment proxy,
///         which exists at the same address on most EVM chains, so an address depends only on the salt and the
///         creation code. The owners' deployment scripts and tests use it (AdminOwner's code and each person's
///         proxy, the earlier owners and their factories), and so does the shared stateless verifier.
/// @dev    The bytecode comes from this repository's compiler settings (foundry.toml: solc 0.8.28, optimizer
///         1,000,000 runs, EVM prague; the vendored stateless verifier with via-IR). Any change to the source or
///         the settings changes the addresses, so a release pins both.
///         Until December 2026 this library was Create2Deployment in script/Create2Deployment.sol, with the
///         Kernel validator's deployment (tag pre-cleanup-2026-12).
library Create2Deployment {
    /// Deterministic deployment proxy (github.com/Arachnid/deterministic-deployment-proxy)
    address internal constant DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    /// Its runtime code, for test environments that lack it
    bytes internal constant DEPLOYER_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
    bytes32 internal constant VERIFIER_SALT = keccak256("Winterlock.stateless-verifier.v1");
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// The stateless verifier's creation code, from its build artifact (it has no constructor arguments)
    function verifierInitCode() internal view returns (bytes memory) {
        return VM.getCode(Ops.STATELESS_VERIFIER_ARTIFACT);
    }

    function predictVerifier() internal view returns (address) {
        return _create2(VERIFIER_SALT, verifierInitCode());
    }

    /// Deploys the stateless verifier unless it exists; returns its address either way
    function deployVerifier() internal returns (address) {
        return _deploy(VERIFIER_SALT, verifierInitCode());
    }

    /// CREATE2 address of `code` deployed by the proxy with `salt`
    function _create2(bytes32 salt, bytes memory code) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), DEPLOYER, salt, keccak256(code))))));
    }

    /// Deploys `code` through the proxy with `salt` unless it exists; returns its address either way
    function _deploy(bytes32 salt, bytes memory code) internal returns (address deployed) {
        deployed = _create2(salt, code);
        if (deployed.code.length != 0) return deployed;
        require(DEPLOYER.code.length != 0, "no deterministic deployment proxy on this chain");
        (bool ok, bytes memory ret) = DEPLOYER.call(abi.encodePacked(salt, code));
        require(ok && address(bytes20(ret)) == deployed, "deterministic deployment failed");
    }
}
