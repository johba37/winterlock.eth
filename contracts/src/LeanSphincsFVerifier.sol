// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title LeanSphincsFVerifier
/// @notice leanSphincs-f verification over keccak256 (n = 16, one XMSS layer of height 26, FORS with k = 20 trees of
///         height a = 9, WOTS+C with 64 chains of w = 4 and target sum 122; 4,660-byte signatures), as
///         `winterlock_core::leansphincs_f::verify` defines it, written so that a proof about its bytecode stays small.
///         Readability and gas come second: loops instead of unrolled levels, every hash input at a word boundary,
///         every memory write one aligned word, every hash result masked to its 16 bytes, no branch on the
///         signature inside a loop, one check at the end.
///
///         Called as the owner calls a key's verifier (ProofCheck, and EIP-8141 a contract verifier): the calldata is
///         key | message | signature, raw, with key = root ‖ P (16 bytes each). It returns the word 1 when the
///         signature is valid and reverts otherwise, also for any other calldata length. So it accepts exactly what
///         StatelessVerifierAdapter in front of LeanSphincsFAsm accepts (contracts/test/LeanSphincsFVerifier.t.sol),
///         without the adapter's call.
///
/// Calldata (the signature's own offsets plus 64):
///      0  root ‖ P              32  message
///     64  ρ                     80 + 160κ  FORS secret of tree κ      96 + 160κ + 16ℓ  its path node ℓ (ℓ = 0..8)
///   3280  counter (4 bytes)   3284 + 16i  WOTS chain value i        4308 + 16ℓ  XMSS path node ℓ (ℓ = 0..25)
///
/// Memory, at fixed addresses, every input starting with the word P ‖ address:
///   0x000..0x060  small hashes: [P ‖ address][payload] with payload m ‖ ρ (digest, 80 bytes), a value (chain step,
///                 FORS leaf: 48 bytes) or left ‖ right (node: 64 bytes)
///   0x060..0x320  the encoding's input: [P ‖ address(ENC)][20 words of FORS tops][counter] (676 bytes)
///   0x340..0x760  the leaf's input: [P ‖ address(LEAF)][32 words of chain-end pairs] (1,056 bytes)
///
/// Address word: the low 16 bytes of the word P ‖ address are lo (u32 little endian), hi (u24 little endian),
/// t | step << 5, eight zero bytes; as a number, bswap32(lo) << 96 | bswap24(hi) << 72 | (t | step << 5) << 64. Every
/// little-endian field is built from BYTE: byte m of x as a little-endian number is byte(31 - m, x).
///
/// @dev Status: prototype for the formal verification in formal/. Not deployed. Unaudited.
contract LeanSphincsFVerifier {
    fallback() external {
        assembly {
            if iszero(eq(calldatasize(), 4724)) { revert(0, 0) }
            // the first 16 bytes of a word
            let high := 0xffffffffffffffffffffffffffffffff00000000000000000000000000000000
            // expand memory to its final size (0x760) now, so that nothing below expands it
            mstore(0x740, 0)

            let key := calldataload(0)
            let p := shl(128, key)

            // message digest: keccak256(P ‖ address(MSG) ‖ m ‖ ρ), all 32 bytes
            mstore(0x00, or(p, shl(64, 12)))
            mstore(0x20, calldataload(32))
            mstore(0x40, calldataload(64))
            let d := keccak256(0x00, 0x50)

            // leaf index: the low 26 bits of the little-endian u64 in digest bytes 24..32, so its little-endian bytes
            // are digest bytes 24..27 with byte 27 cut to two bits; those bytes are the address's lo field
            let idx := or(or(byte(24, d), shl(8, byte(25, d))), or(shl(16, byte(26, d)), shl(24, and(byte(27, d), 3))))
            // P ‖ lo = idx: the part of the address word every hash but the digest and the XMSS nodes shares
            let pl := or(p, shl(96, or(or(shl(24, byte(24, d)), shl(16, byte(25, d))),
                                       or(shl(8, byte(26, d)), and(byte(27, d), 3)))))

            // FORS: 20 trees; each gives its two level-8 tops, as one word of the encoding's input
            for { let k := 0 } lt(k, 20) { k := add(k, 1) } {
                // index of tree k: 9 bits at 9·(k mod 7) of the little-endian u64 in digest bytes o .. o + 8
                let o := shl(3, div(k, 7))
                let le := or(
                    or(or(byte(o, d), shl(8, byte(add(o, 1), d))),
                       or(shl(16, byte(add(o, 2), d)), shl(24, byte(add(o, 3), d)))),
                    or(or(shl(32, byte(add(o, 4), d)), shl(40, byte(add(o, 5), d))),
                       or(shl(48, byte(add(o, 6), d)), shl(56, byte(add(o, 7), d)))))
                let u := and(shr(mul(9, mod(k, 7)), le), 0x1ff)
                // the secret of tree k; its path node l - 1 is at base + 16·l
                let base := add(80, mul(160, k))
                let v := and(calldataload(base), high)
                // l = 0: the leaf, Th(P, (FTS_LEAF, hi = k + 512·u, lo = idx), secret);
                // l = 1..8: Th(P, (FTS_NODE, hi = k + 32·l + 512·(u >> l), lo = idx), left ‖ right), the side from
                // bit l - 1 of u. At l = 0 the side bit is 0, so the payload's first 16 bytes are the secret, and the
                // second half (the secret again) is not hashed.
                for { let l := 0 } lt(l, 9) { l := add(l, 1) } {
                    let n := gt(l, 0)
                    let b := and(shr(l, shl(1, u)), 1)
                    let sib := and(calldataload(add(base, shl(4, l))), high)
                    let hi := add(add(k, shl(5, l)), shl(9, shr(l, u)))
                    mstore(0x00, or(pl, or(shl(72, or(or(shl(16, byte(31, hi)), shl(8, byte(30, hi))), byte(29, hi))),
                                           shl(64, add(9, n)))))
                    mstore(0x20, or(shr(mul(128, b), v), shr(mul(128, sub(1, b)), sib)))
                    v := and(keccak256(0x00, add(0x30, shl(4, n))), high)
                }
                // the tops: v and path node 8, in the order bit 8 of u gives
                let b := and(shr(8, u), 1)
                let sib := and(calldataload(add(base, 144)), high)
                mstore(add(0x80, shl(5, k)), or(shr(mul(128, b), v), shr(mul(128, sub(1, b)), sib)))
            }

            // WOTS+C encoding: Th(P, (ENC, 0, lo = idx), tops ‖ counter)
            mstore(0x60, or(pl, shl(64, 4)))
            mstore(0x300, calldataload(3280))
            let x := and(keccak256(0x60, 676), high)

            // chains: value i walked from its digit to 3, Th(P, (CHAIN | step << 5, hi = i, lo = idx), value) per step;
            // ends packed two to a word of the leaf's input; digits added up for the check at the end
            let sum := 0
            let acc := 0
            for { let i := 0 } lt(i, 64) { i := add(i, 1) } {
                // digit i: bits 2·(i mod 4) of byte i div 4 of x
                let g := and(shr(add(sub(248, shl(3, shr(2, i))), shl(1, and(i, 3))), x), 3)
                sum := add(sum, g)
                let v := and(calldataload(add(3284, shl(4, i))), high)
                for { let t := g } lt(t, 3) { t := add(t, 1) } {
                    mstore(0x00, or(pl, or(shl(88, i), shl(64, or(1, shl(5, t))))))
                    mstore(0x20, v)
                    v := and(keccak256(0x00, 0x30), high)
                }
                // after an odd i, acc is end_(i-1) ‖ end_i; after an even i the word is rewritten at i + 1
                acc := or(shl(128, acc), shr(128, v))
                mstore(add(0x360, shl(5, shr(1, i))), acc)
            }

            // leaf: Th(P, (LEAF, 0, lo = idx), end_0 ‖ ... ‖ end_63)
            mstore(0x340, or(pl, shl(64, 2)))
            let v := and(keccak256(0x340, 1056), high)

            // XMSS: Th(P, (NODE, hi = l + 1, lo = idx >> (l + 1)), left ‖ right), the side from bit l of idx
            for { let l := 0 } lt(l, 26) { l := add(l, 1) } {
                let b := and(shr(l, idx), 1)
                let j := shr(add(l, 1), idx)
                let sib := and(calldataload(add(4308, shl(4, l))), high)
                mstore(0x00, or(or(p, shl(96, or(or(shl(24, byte(31, j)), shl(16, byte(30, j))),
                                                   or(shl(8, byte(29, j)), byte(28, j))))),
                                or(shl(88, add(l, 1)), shl(64, 3))))
                mstore(0x20, or(shr(mul(128, b), v), shr(mul(128, sub(1, b)), sib)))
                v := and(keccak256(0x00, 0x40), high)
            }

            if iszero(and(eq(sum, 122), eq(v, and(key, high)))) { revert(0, 0) }
            mstore(0x00, 1)
            return(0x00, 0x20)
        }
    }
}
