// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Calls an EIP-8141 contract verifier as a proof frame does, on key (32 bytes) | message (32 bytes) | proof,
///         raw: true when the call succeeds and returns exactly the word 1, false otherwise. A proof frame needs only
///         the success; asking for the word too refuses an address without code, which succeeds on any input.
///         LeanSphincsProtocolVerifier answers both ways.
/// @dev Its own file, so a contract that uses it isn't compiled with the verifier's settings (via-IR).
library ProofCheck {
    function check(address verifier, bytes32 key, bytes32 message, bytes calldata proof)
        internal
        view
        returns (bool valid)
    {
        assembly ("memory-safe") {
            // key | message | proof, beyond the free memory pointer
            let m := mload(0x40)
            mstore(m, key)
            mstore(add(m, 0x20), message)
            calldatacopy(add(m, 0x40), proof.offset, proof.length)
            // the output word is cleared first: a call that returns nothing leaves it at 0
            mstore(0x00, 0)
            let ok := staticcall(gas(), verifier, m, add(0x40, proof.length), 0x00, 0x20)
            valid := and(ok, and(eq(returndatasize(), 0x20), eq(mload(0x00), 1)))
        }
    }
}
