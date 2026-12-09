// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Deterministic addresses: contracts are deployed with CREATE2 through the deterministic deployment proxy,
///         which exists at the same address on most EVM chains, so an address depends only on the salt and the
///         creation code. The deployment scripts and tests use it: AdminOwner's code, each person's proxy and the
///         verifiers AdminOwner calls (script/DeployAdminOwner.s.sol), and the standard owner with its verifier
///         (script/DeployStandardOwner.s.sol).
/// @dev    The bytecode comes from this repository's compiler settings (foundry.toml: solc 0.8.28, optimizer
///         1,000,000 runs, EVM prague; the vendored stateless verifiers with via-IR). Any change to the source or
///         the settings changes the addresses, so a release pins both.
///         Until December 2026 this library also deployed the Kernel validator and the earlier owners' leanSphincs
///         verifier (tag pre-cleanup-2026-12).
library Create2Deployment {
    /// Deterministic deployment proxy (github.com/Arachnid/deterministic-deployment-proxy)
    address internal constant DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    /// Its runtime code, for test environments that lack it
    bytes internal constant DEPLOYER_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";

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
