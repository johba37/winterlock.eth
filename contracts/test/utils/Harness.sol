// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {WotsVerifier} from "../../src/WotsVerifier.sol";

/// @notice Exposes the library with real calldata, for unit tests and isolated gas measurement.
contract VerifierHarness {
    function computeRoot(
        uint256 params,
        uint128 seed,
        uint256 keyIndex,
        bytes32 message,
        bytes calldata sig,
        bytes calldata path
    ) external view returns (bytes32) {
        return WotsVerifier.computeRoot(params, seed, keyIndex, message, sig, path);
    }

    /// Gas of the library call alone, measured inside the callee where memory is fresh.
    function computeRootGas(
        uint256 params,
        uint128 seed,
        uint256 keyIndex,
        bytes32 message,
        bytes calldata sig,
        bytes calldata path
    ) external view returns (bytes32 root, uint256 gasUsed) {
        gasUsed = gasleft();
        root = WotsVerifier.computeRoot(params, seed, keyIndex, message, sig, path);
        gasUsed -= gasleft();
    }
}
