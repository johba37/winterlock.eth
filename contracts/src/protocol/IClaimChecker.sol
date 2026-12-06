// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Whether the current transaction proves the claim that `key` signed `message`. After EIP-8141's fork, a
///         checker for the protocol's leanSPHINCS is a few instructions: HASCLAIM(LEANSPHINCS_VERIFIER, key, message),
///         whose result it returns as a word. A ProtocolKeyOwner asks the checker its key named, if any.
/// @dev    Outside a frame transaction no claim holds, and what HASCLAIM does there isn't specified yet (2026-12-05): a
///         checker may then return false, revert or halt, and the owner counts each as no claim.
interface IClaimChecker {
    function hasClaim(bytes32 key, bytes32 message) external view returns (bool);
}
