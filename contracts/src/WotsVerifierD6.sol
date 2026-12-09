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
///         substitute digits below add up to 431).
///
///         Written for an exact-gas proof too: memory is expanded to its final size before the loops, and the loops
///         have no branches, so every iteration of a loop costs the same gas. The gas of a call depends only on the
///         length of its path.
///
/// Memory, at fixed addresses:
///   0x00..0x60  hash input: [tweak][value] for a chain step, [tweak][R][message] for the digest,
///               [tweak][left][right] for a tree node
///   0x80..0x6a0 leaf input: [pk tweak][end_0] ... [end_47]
///
/// @dev Status: written for the formal verification in formal/wots-evm, which is about these runtime bytes. The WOTS
///      verifier of the combined owner since 2026-12-07, and of AdminOwner, through the deterministic deployment proxy
///      with salt keccak256("Winterlock.wots-verifier-d6.v3") (script/DeployAdminOwner.s.sol); on Sepolia only.
///      Unaudited.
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

            // expand memory to its final size (0x6a0) now, so that nothing below expands it
            mstore(0x680, 0)

            // digest d = trunc(H(tweak(seed, 3, keyIndex) ‖ R ‖ message))
            mstore(0x00, or(base, shl(120, 3)))
            mstore(0x20, and(calldataload(sigPos), mask))
            mstore(0x40, calldataload(100))
            let d := and(keccak256(0x00, 0x60), mask)

            // digit i is nibble i of d, most significant first; the digits must add up to 431
            let sum := 0
            for { let i := 0 } lt(i, 48) { i := add(i, 1) } { sum := add(sum, and(shr(sub(252, shl(2, i)), d), 15)) }
            let hit := eq(sum, 431)

            // the digits the chains start from: d's on a hit; on a miss 15 (28 times), 11, then 0, which add up to 431
            // too, so that a miss hashes as many chain steps as a hit. Chosen once, without a branch.
            let digits := add(mul(hit, d), mul(iszero(hit), 0xffffffffffffffffffffffffffffb00000000000000000000000000000000000))

            // chain i: from its digit to position 15, the value starting from the signature's i-th chain value
            for { let i := 0 } lt(i, 48) { i := add(i, 1) } {
                let a := and(shr(sub(252, shl(2, i)), digits), 15)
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
                // bit 0: [node][sib], bit 1: [sib][node], without a branch
                mstore(add(0x20, shl(5, bit)), node)
                mstore(sub(0x40, shl(5, bit)), sib)
                node := and(keccak256(0x00, 0x60), mask)
            }

            // the root, or 0 if the digits missed the target sum
            mstore(0x00, mul(node, hit))
            return(0x00, 0x20)
        }
    }
}
