// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title WotsVerifierD6
/// @notice `SharedWotsVerifier.computeRoot` for parameter set D6 only (n = 24 bytes, w = 16, keccak256, target sum
///         431: the set the owner contracts use), written so that a proof about its bytecode stays small: one block
///         of assembly, no internal functions, fixed memory addresses, digits computed where they are used, no
///         precompile calls. Same selector and calldata as `IWotsVerifier.computeRoot`.
///
///         For every call whose parameter word `WotsVerifier.decodeParams` reads as D6 it returns what
///         `SharedWotsVerifier` returns, and reverts where that reverts (the revert data may differ). Every other
///         parameter word reverts. Gas differs, so a call with too little gas for one may succeed with the other.
///
///         As in `WotsVerifier`, a digest that misses the target sum still hashes as many chain steps as a hit (the
///         substitute digits below add up to 431), so gas does not depend on the signature.
///
/// Memory, at fixed addresses:
///   0x00..0x60  hash input: [tweak][value] for a chain step, [tweak][R][message] for the digest,
///               [tweak][left][right] for a tree node
///   0x80..0x6a0 leaf input: [pk tweak][end_0] ... [end_47]
///
/// @dev Status: prototype for the formal verification in formal/wots. Not deployed. Unaudited.
contract WotsVerifierD6 {
    fallback() external {
        assembly {
            // computeRoot(uint256 params, uint128 seed, uint256 keyIndex, bytes32 message, bytes sig)
            if iszero(eq(shr(224, calldataload(0)), 0x1a926dff)) { revert(0, 0) }

            // ABI decoding, with the checks solc's decoder makes for these types
            if slt(sub(calldatasize(), 4), 160) { revert(0, 0) }
            let seed := calldataload(36)
            if shr(128, seed) { revert(0, 0) }
            let offset := calldataload(132)
            if gt(offset, 0xffffffffffffffff) { revert(0, 0) }
            offset := add(offset, 4)
            if iszero(slt(add(offset, 0x1f), calldatasize())) { revert(0, 0) }
            let length := calldataload(offset)
            if gt(length, 0xffffffffffffffff) { revert(0, 0) }
            let sigPos := add(offset, 0x20)
            if gt(add(sigPos, length), calldatasize()) { revert(0, 0) }

            // D6 as decodeParams reads it: 24 | 4 << 8 | 0 << 16 | 431 << 32 (bits 24..31 are not read)
            if iszero(eq(and(calldataload(4), not(0xff000000)), 0x1af00000418)) { revert(0, 0) }
            let keyIndex := calldataload(68)
            if shr(64, keyIndex) { revert(0, 0) }
            // [signature: 1,176 bytes][path: 24 bytes per level]
            if lt(length, 1176) { revert(0, 0) }
            let pathLen := sub(length, 1176)
            if mod(pathLen, 24) { revert(0, 0) }

            // the first 24 bytes of a word
            let mask := 0xffffffffffffffffffffffffffffffffffffffffffffffff0000000000000000
            // tweak fields shared by the digest, the chains and the leaf: seed << 128 | keyIndex << 56
            let base := or(shl(128, seed), shl(56, keyIndex))

            // digest d = trunc(H(tweak(seed, 3, keyIndex) ‖ R ‖ message))
            mstore(0x00, or(base, shl(120, 3)))
            mstore(0x20, and(calldataload(sigPos), mask))
            mstore(0x40, calldataload(100))
            let d := and(keccak256(0x00, 0x60), mask)

            // digit i is nibble i of d, most significant first; the digits must add up to 431
            let sum := 0
            for { let i := 0 } lt(i, 48) { i := add(i, 1) } { sum := add(sum, and(shr(sub(252, shl(2, i)), d), 15)) }
            let hit := eq(sum, 431)

            // chain i: from its digit to position 15, the value starting from the signature's i-th chain value.
            // On a miss the digits are 15 (28 times), 11, then 0: they too add up to 431.
            for { let i := 0 } lt(i, 48) { i := add(i, 1) } {
                let a := and(shr(sub(252, shl(2, i)), d), 15)
                if iszero(hit) { a := add(mul(lt(i, 28), 15), mul(eq(i, 28), 11)) }
                let ti := or(base, shl(48, i))
                let tEnd := or(ti, shl(40, 15))
                mstore(0x20, and(calldataload(add(sigPos, mul(24, add(i, 1)))), mask))
                for { let t := or(ti, shl(40, a)) } lt(t, tEnd) { t := add(t, 0x10000000000) } {
                    mstore(0x00, t)
                    mstore(0x20, and(keccak256(0x00, 0x40), mask))
                }
                mstore(add(0xa0, shl(5, i)), mload(0x20))
            }

            // leaf = trunc(H(tweak(seed, 1, keyIndex) ‖ end_0 ‖ ... ‖ end_47))
            mstore(0x80, or(base, shl(120, 1)))
            let node := and(keccak256(0x80, 0x620), mask)

            // climb: level l + 1 has parent index keyIndex >> (l + 1); bit l of keyIndex says the node is the right child
            let pathPos := add(sigPos, 1176)
            let nodeTweak := or(shl(128, seed), shl(120, 2))
            let idx := keyIndex
            for { let l := 0 } lt(l, div(pathLen, 24)) { l := add(l, 1) } {
                let sib := and(calldataload(add(pathPos, mul(l, 24))), mask)
                let bit := and(idx, 1)
                idx := shr(1, idx)
                mstore(0x00, or(nodeTweak, or(shl(56, idx), shl(40, add(l, 1)))))
                switch bit
                case 0 {
                    mstore(0x20, node)
                    mstore(0x40, sib)
                }
                default {
                    mstore(0x20, sib)
                    mstore(0x40, node)
                }
                node := and(keccak256(0x00, 0x60), mask)
            }

            // the root, or 0 if the digits missed the target sum
            mstore(0x00, mul(node, hit))
            return(0x00, 0x20)
        }
    }
}
