// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title LeanSphincsProtocolVerifier
/// @notice leanSPHINCS as leanVM specifies it (leanEthereum/leanVM, crates/lean_sphincs), the key type of EIP-8141's
///         protocol verifier LEANSPHINCS_VERIFIER: SLH-DSA (FIPS 205) on Keccak-256 truncated to 16 bytes, WOTS+C as
///         the one-time signature, a hypertree of three layers of heights 8, 8 and 10, and FORS with 24 trees of
///         height 10. A public key is 32 bytes (PK.seed | PK.root), a signature 7,740.
///
///         This contract checks the same signatures before the protocol can: it accepts exactly what leanVM's
///         `verify` accepts (test/LeanSphincsProtocolVerifier.t.sol runs leanVM's vectors, and signatures of leanVM's
///         `sign` with and without a flipped bit). Its input is a proof frame's data,
///         key (32 bytes) | message (32 bytes) | signature (7,740 bytes), as raw calldata without a selector.
///
///         It returns one 32-byte word, 1, if the signature verifies, and reverts otherwise: for a signature that
///         doesn't verify and for an input of any other length alike. So it is also an EIP-8141 contract verifier, for
///         which a claim holds if and only if the call succeeds: its code reads nothing but its calldata, as a proof
///         frame's pure context requires. A caller that checks the call's success and the word 1 is safe under either
///         reading. Unlike the protocol, a zero message means the zero message here: a proof frame passes the
///         signature hash in its place.
///
///         The scheme's parameters are not locked (2026-12-05). They are the constants below; the code's other
///         literals follow from them and say so where they stand. Another parameter set means another contract.
/// @dev The memory layout (hash values as words whose first N bytes count, a sibling copied from calldata to the side
///      the index bit names) follows sphincs.art's generated verifiers (TomWambsgans/sphincs.art, evm/gen.py at 60e1821,
///      MIT OR Apache-2.0); the code is this repository's.
///      Status: research prototype. Unaudited. Not for real funds. Testnet only.
contract LeanSphincsProtocolVerifier {
    // ---- The parameters (leanVM f26be5b, crates/lean_sphincs/src/lib.rs) ----
    /// `n`: bytes of a hash value, PK.seed and a node.
    uint256 internal constant N = 16;
    /// `w`: bits of a chunk; a hash chain has 2^w - 1 steps.
    uint256 internal constant W = 2;
    /// `v`: hash chains of a one-time key (W * V = 8 * N).
    uint256 internal constant V = 64;
    /// `T`: the sum of every codeword (WOTS+C).
    uint256 internal constant TARGET_SUM = 128;
    /// `d`: the hypertree's layers.
    uint256 internal constant LAYERS = 3;
    /// The layers' heights, bottom first, one per byte from the lowest: 8, 8, 10.
    uint256 internal constant LAYER_HEIGHTS = 0x0a0808;
    /// `h`: the bits of an index (8 + 8 + 10).
    uint256 internal constant H = 26;
    /// `k` and `a`: the FORS trees and their height.
    uint256 internal constant FORS_TREES = 24;
    uint256 internal constant FORS_HEIGHT = 10;
    /// The encoding counter's bytes.
    uint256 internal constant COUNTER_LEN = 4;

    // ---- What follows from them ----
    /// R | FORS (k * (a + 1) values) | each layer's counter, v chain values and path (h values in all)
    uint256 internal constant SIG_LEN = 7740;
    /// key | message | signature
    uint256 internal constant INPUT_LEN = 7804;

    // ---- Address types (FIPS 205 §4.2; WOTS_ENC is WOTS+C's own) ----
    /// (0: a chain step's address is the one-time key's as it stands)
    uint256 internal constant WOTS_HASH = 0;
    uint256 internal constant WOTS_PK = 1;
    uint256 internal constant TREE = 2;
    uint256 internal constant FORS_TREE = 3;
    uint256 internal constant FORS_ROOTS = 4;
    uint256 internal constant WOTS_ENC = 7;

    // ---- Memory (the code ends in return or revert, so it owns all of it) ----
    // A hash value is kept as a 32-byte word whose first N bytes count. Stored at a payload's place, its other 16
    // bytes are overwritten by what comes next or lie past the bytes hashed, so no value is masked or shifted.
    //   0x00  PK.seed | ADRS (0x10) | one or two values (0x30, 0x40): a chain step or FORS leaf hashes 0x40 bytes,
    //         a tree node 0x50. H_msg's input, R | PK.seed | PK.root | M | BE_32(i), is here first (0x54 bytes).
    //   LEAF  PK.seed | ADRS | the 64 chain ends, for a one-time key's leaf (0x430 bytes)
    //   ROOTS PK.seed | ADRS | the 24 FORS roots, for the FORS key (0x1b0 bytes)
    uint256 internal constant LEAF = 0x80;
    uint256 internal constant ROOTS = 0x4e0;
    /// Where the signature starts in the input.
    uint256 internal constant SIG = 64;
    /// One FORS tree's opening: the secret and FORS_HEIGHT nodes.
    uint256 internal constant FORS_OPENING = 176;
    /// The two places of a node's children, 0x30 and 0x40, read with `byte(bit, ...)`: the value on the left
    /// (bit 0) or on the right (bit 1), its sibling at 0x70 minus that.
    uint256 internal constant PLACES = 0x3040000000000000000000000000000000000000000000000000000000000000;
    /// For adding a codeword's 2-bit chunks up (w = 2): fields of 4 and 8 bits, then the 16 byte lanes' sum (at
    /// most 12 each, 192 in all, so no lane carries into the next).
    uint256 internal constant M3 = 0x33333333333333333333333333333333;
    uint256 internal constant M0F = 0x0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f;
    uint256 internal constant M01 = 0x01010101010101010101010101010101;

    fallback() external {
        assembly {
            // The leaf of the one-time key at `a` (its layer, tree and key pair) that signed `m` with the signature
            // at `q` (the counter, then the chain values). `ok` is false if the counter's encoding isn't a codeword,
            // its chunks not summing to T: leanVM refuses the signature then, whatever the leaf.
            function wotsLeaf(m, q, a) -> h, ok {
                // Enc: H(PK.seed | ADRS_enc | M | BE_32(counter)); the codeword is its first 8n = 128 bits, v chunks
                // of w bits, the first chunk the highest
                mstore(0x10, or(a, shl(96, WOTS_ENC)))
                mstore(0x30, m)
                calldatacopy(0x40, q, COUNTER_LEN)
                let x := keccak256(0, 0x44)
                {
                    let d := shr(128, x)
                    d := add(and(d, M3), and(shr(2, d), M3))
                    d := and(add(d, shr(4, d)), M0F)
                    ok := eq(and(shr(120, mul(d, M01)), 0xff), TARGET_SUM)
                }
                // each chain from the position its chunk opens to the end, 2^w - 1 = 3; a step's hash address is the
                // position it leaves. The chain address (dst's chain, 0 to 63) and the step go in by their low bytes
                // (0x2b, 0x2f), over the key's address with type WOTS_HASH.
                mstore(add(LEAF, 0x10), or(a, shl(96, WOTS_PK)))
                mstore(0x10, a)
                q := add(q, COUNTER_LEN)
                for { let dst := add(LEAF, 0x30) } lt(dst, add(LEAF, 0x430)) { dst := add(dst, N) } {
                    calldatacopy(0x30, q, N)
                    mstore8(0x2b, shr(4, sub(dst, add(LEAF, 0x30))))
                    let c := shr(254, x)
                    if lt(c, 3) {
                        if lt(c, 2) {
                            if iszero(c) {
                                mstore8(0x2f, 0)
                                mstore(0x30, keccak256(0, 0x40))
                            }
                            mstore8(0x2f, 1)
                            mstore(0x30, keccak256(0, 0x40))
                        }
                        mstore8(0x2f, 2)
                        mstore(0x30, keccak256(0, 0x40))
                    }
                    mstore(dst, mload(0x30))
                    x := shl(2, x)
                    q := add(q, N)
                }
                // T_v over the chain ends
                h := keccak256(LEAF, 0x430)
            }

            if iszero(eq(calldatasize(), INPUT_LEN)) { revert(0, 0) }

            // H_msg(R, PK.seed, PK.root, M): H(R | PK.seed | PK.root | M | BE_32(i)) for i = 0, 1. The key's word
            // is PK.seed | PK.root as it stands; the counter's word goes over the zero slot, which nothing reads.
            mstore(0x00, calldataload(SIG))
            mstore(0x10, calldataload(0))
            mstore(0x30, calldataload(32))
            mstore(0x50, 0)
            let d0 := keccak256(0, 0x54)
            mstore8(0x53, 1)
            let d1 := keccak256(0, 0x54)
            // The digest is d0 | d1 (FIPS 205 Algorithm 19): ceil(k * a / 8) = 30 bytes for FORS, then the tree's
            // index in ceil((h - h_0) / 8) = 3 bytes and the bottom leaf's in ceil(h_0 / 8) = 1, each cut to its
            // bits. Leaf byte 33 directly under 18 tree bits, the index is bytes 30 to 33 cut to h = 26 bits.
            let idx := and(or(shl(16, d0), shr(240, d1)), 0x3ffffff)

            // FORS, at the address of the bottom one-time key: layer 0, tree idx >> 8, key pair idx & 0xff. Tree c
            // opens the leaf the digest's bits [10c, 10c + 10) name; the FORS key is T_k over the roots.
            mstore(0x00, calldataload(0))
            mstore(LEAF, calldataload(0))
            mstore(ROOTS, calldataload(0))
            let bottom := or(shl(128, shr(8, idx)), shl(64, and(idx, 0xff)))
            mstore(add(ROOTS, 0x10), or(bottom, shl(96, FORS_ROOTS)))
            {
                let a := or(bottom, shl(96, FORS_TREE))
                let p := add(SIG, N)
                for { let c := 0 } lt(c, FORS_TREES) { c := add(c, 1) } {
                    // the leaf's index in the tree's address, c * 2^a + s, s being the digest's bits [ac, ac + a)
                    // (246 = 256 - a); its ancestor at height y has j >> y
                    let j := or(shl(FORS_HEIGHT, c), and(shr(sub(246, mul(FORS_HEIGHT, c)), d0), 0x3ff))
                    calldatacopy(0x30, p, N)
                    mstore(0x10, or(a, j))
                    let h := keccak256(0, 0x40)
                    // heights 1 to a = 10, written out: the value goes left or right by j's low bit, which the
                    // node's index drops; the sibling, from the path, to the other place
                    let b
                    b := byte(and(j, 1), PLACES)
                    j := shr(1, j)
                    mstore(b, h)
                    calldatacopy(sub(0x70, b), add(p, 0x10), N)
                    mstore(0x10, or(a, or(0x100000000, j)))
                    h := keccak256(0, 0x50)
                    b := byte(and(j, 1), PLACES)
                    j := shr(1, j)
                    mstore(b, h)
                    calldatacopy(sub(0x70, b), add(p, 0x20), N)
                    mstore(0x10, or(a, or(0x200000000, j)))
                    h := keccak256(0, 0x50)
                    b := byte(and(j, 1), PLACES)
                    j := shr(1, j)
                    mstore(b, h)
                    calldatacopy(sub(0x70, b), add(p, 0x30), N)
                    mstore(0x10, or(a, or(0x300000000, j)))
                    h := keccak256(0, 0x50)
                    b := byte(and(j, 1), PLACES)
                    j := shr(1, j)
                    mstore(b, h)
                    calldatacopy(sub(0x70, b), add(p, 0x40), N)
                    mstore(0x10, or(a, or(0x400000000, j)))
                    h := keccak256(0, 0x50)
                    b := byte(and(j, 1), PLACES)
                    j := shr(1, j)
                    mstore(b, h)
                    calldatacopy(sub(0x70, b), add(p, 0x50), N)
                    mstore(0x10, or(a, or(0x500000000, j)))
                    h := keccak256(0, 0x50)
                    b := byte(and(j, 1), PLACES)
                    j := shr(1, j)
                    mstore(b, h)
                    calldatacopy(sub(0x70, b), add(p, 0x60), N)
                    mstore(0x10, or(a, or(0x600000000, j)))
                    h := keccak256(0, 0x50)
                    b := byte(and(j, 1), PLACES)
                    j := shr(1, j)
                    mstore(b, h)
                    calldatacopy(sub(0x70, b), add(p, 0x70), N)
                    mstore(0x10, or(a, or(0x700000000, j)))
                    h := keccak256(0, 0x50)
                    b := byte(and(j, 1), PLACES)
                    j := shr(1, j)
                    mstore(b, h)
                    calldatacopy(sub(0x70, b), add(p, 0x80), N)
                    mstore(0x10, or(a, or(0x800000000, j)))
                    h := keccak256(0, 0x50)
                    b := byte(and(j, 1), PLACES)
                    j := shr(1, j)
                    mstore(b, h)
                    calldatacopy(sub(0x70, b), add(p, 0x90), N)
                    mstore(0x10, or(a, or(0x900000000, j)))
                    h := keccak256(0, 0x50)
                    b := byte(and(j, 1), PLACES)
                    j := shr(1, j)
                    mstore(b, h)
                    calldatacopy(sub(0x70, b), add(p, 0xa0), N)
                    mstore(0x10, or(a, or(0xa00000000, j)))
                    h := keccak256(0, 0x50)
                    mstore(add(add(ROOTS, 0x30), shl(4, c)), h)
                    p := add(p, FORS_OPENING)
                }
            }
            let h := keccak256(ROOTS, add(0x30, mul(FORS_TREES, N)))

            // The layers, bottom first: each one-time key signs what the layer below gives, and its path reaches
            // its tree's root, which the layer above signs; the top's root must be PK.root. A layer of height z
            // takes idx's low z bits as its leaf and the rest as its tree.
            let q := add(add(SIG, N), mul(FORS_TREES, FORS_OPENING))
            for { let layer := 0 } lt(layer, LAYERS) { layer := add(layer, 1) } {
                let z := and(shr(shl(3, layer), LAYER_HEIGHTS), 0xff)
                let leaf := and(idx, sub(shl(z, 1), 1))
                idx := shr(z, idx)
                let t := or(shl(224, layer), shl(128, idx))
                let ok
                h, ok := wotsLeaf(h, q, or(t, shl(64, leaf)))
                // a counter that gives no codeword: refused as early as leanVM refuses it
                // forge-lint: disable-next-line(require-revert-in-loop)
                if iszero(ok) { revert(0, 0) }
                q := add(q, add(COUNTER_LEN, mul(V, N)))
                // the path: the node at height y has key pair 0, height y and index leaf >> y; the value goes left
                // or right by the leaf's low bit, the sibling to the other place
                let a := or(t, shl(96, TREE))
                for { let end := add(q, mul(z, N)) } lt(q, end) { q := add(q, N) } {
                    let b := byte(and(leaf, 1), PLACES)
                    leaf := shr(1, leaf)
                    a := add(a, 0x100000000)
                    mstore(b, h)
                    calldatacopy(sub(0x70, b), q, N)
                    mstore(0x10, or(a, leaf))
                    h := keccak256(0, 0x50)
                }
            }

            if iszero(eq(shr(128, h), and(calldataload(0), 0xffffffffffffffffffffffffffffffff))) {
                revert(0, 0)
            }
            mstore(0, 1)
            return(0, 32)
        }
    }
}
