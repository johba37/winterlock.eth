// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IStatelessVerifier} from "../interfaces/IStatelessVerifier.sol";

/// @title StatelessVerifierAdapter
/// @notice A stateless verifier with SPHINCs-' interface (IStatelessVerifier, such as the leanSphincs-f verifier),
///         called the way EIP-8141 calls a contract verifier: on key (32 bytes) | message (32 bytes) | signature, raw,
///         it returns the word 1 when VERIFIER accepts the signature, and reverts otherwise. So an owner that calls every
///         key the same way, as AdminOwner does, can hold a key of that type.
///
///         The key is a leanSphincs-f public key as the core gives it: root (16 bytes) ‖ public parameter P (16 bytes).
///         VERIFIER takes P ‖ 0^16 and root ‖ 0^16.
///
///         It reaches VERIFIER with a call, which EIP-8141's proof frames don't allow: it is for calls from contracts,
///         not a verifier a proof frame could name.
/// @dev    Holds nothing and has no owner. Status: research prototype. Unaudited. Not for real funds. Testnet only.
contract StatelessVerifierAdapter {
    uint256 internal constant HIGH_128 = 0xffffffffffffffffffffffffffffffff00000000000000000000000000000000;

    /// The verifier behind this adapter
    IStatelessVerifier public immutable VERIFIER;

    error InvalidVerifier();

    constructor(IStatelessVerifier verifier) {
        if (address(verifier).code.length == 0) revert InvalidVerifier();
        VERIFIER = verifier;
    }

    /// key | message | signature: returns the word 1 when VERIFIER accepts, reverts otherwise (also for an input
    /// shorter than key and message, and for a signature VERIFIER reverts on)
    fallback() external {
        address verifier = address(VERIFIER);
        bytes4 selector = IStatelessVerifier.verify.selector;
        assembly ("memory-safe") {
            if lt(calldatasize(), 0x40) { revert(0, 0) }
            let key := calldataload(0x00)
            let len := sub(calldatasize(), 0x40)
            // verify(pkSeed, pkRoot, message, signature), beyond the free memory pointer
            let m := mload(0x40)
            mstore(m, selector)
            mstore(add(m, 0x04), shl(128, key))
            mstore(add(m, 0x24), and(key, HIGH_128))
            mstore(add(m, 0x44), calldataload(0x20))
            mstore(add(m, 0x64), 0x80)
            mstore(add(m, 0x84), len)
            let padded := and(add(len, 31), not(31))
            if padded { mstore(add(add(m, 0xa4), sub(padded, 0x20)), 0) }
            calldatacopy(add(m, 0xa4), 0x40, len)
            mstore(0x00, 0)
            let ok := staticcall(gas(), verifier, m, add(0xa4, padded), 0x00, 0x20)
            if iszero(and(ok, and(eq(returndatasize(), 0x20), eq(mload(0x00), 1)))) { revert(0, 0) }
            return(0x00, 0x20)
        }
    }
}
