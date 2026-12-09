// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title LeanSphincsFVerifier
/// @notice leanSphincs-f verification over keccak256 (n = 16, one XMSS layer of height 26, FORS with k = 20 trees of
///         height a = 9, WOTS+C with 64 chains of w = 4 and target sum 122; 4,660-byte signatures), as
///         `winterlock_core::leansphincs_f::verify` defines it, written so that a proof about its bytecode stays small.
///         Readability and gas come second: loops instead of unrolled levels, every loop body without a branch,
///         fields combined with ADD (never OR), every hash result and every value read masked to its 16 bytes, one
///         check at the end.
///
///         Called as the owner calls a key's verifier (AdminOwner, and EIP-8141 a contract verifier): the calldata is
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
///   0x340..0x760  the leaf's input: [P ‖ address(LEAF)][64 chain ends, 16 bytes apart] (1,056 bytes); each end is
///                 written as a word, its 16 zero bytes overwritten by the next end (the last ones at 0x760..0x770)
///
/// Address word: the low 16 bytes of the word P ‖ address are lo (u32 little endian), hi (u24 little endian),
/// t | step << 5, eight zero bytes; as a number, bswap32(lo) << 96 + bswap24(hi) << 72 + (t + 32 step) << 64. Every
/// little-endian field is built from BYTE: byte m of x as a little-endian number is byte(31 - m, x).
///
/// @dev Status: written for the formal verification in formal/lsf-evm, which is about these runtime bytes. The key
///      verifier of the combined owner since 2026-12-08, and of AdminOwner, through the deterministic deployment proxy
///      with salt keccak256("Winterlock.leansphincs-f-verifier.v1") (script/DeployAdminOwner.s.sol); on Sepolia only.
///      Unaudited.
contract LeanSphincsFVerifier {
    fallback() external {
        assembly {
            if iszero(eq(calldatasize(), 4724)) { revert(0, 0) }
            // the first 16 bytes of a word
            let high := 0xffffffffffffffffffffffffffffffff00000000000000000000000000000000
            // expand memory to its final size (0x780) now, so that nothing below expands it
            mstore(0x760, 0)

            let key := calldataload(0)
            let p := shl(128, key)

            // message digest: keccak256(P ‖ address(MSG) ‖ m ‖ ρ), all 32 bytes
            mstore(0x00, add(p, shl(64, 12)))
            mstore(0x20, calldataload(32))
            mstore(0x40, calldataload(64))
            let d := keccak256(0x00, 0x50)

            // leaf index: the low 26 bits of the little-endian u64 in digest bytes 24..32, so its little-endian bytes
            // are digest bytes 24..27 with byte 27 cut to two bits; those bytes are the address's lo field
            let idx := add(add(byte(24, d), shl(8, byte(25, d))), add(shl(16, byte(26, d)), shl(24, and(byte(27, d), 3))))
            // P ‖ lo = idx: the part of the address word every hash but the digest and the XMSS nodes shares
            let pl := add(p, shl(96, add(add(shl(24, byte(24, d)), shl(16, byte(25, d))),
                                         add(shl(8, byte(26, d)), and(byte(27, d), 3)))))

            // FORS: 20 trees; each gives its two level-8 tops, as one word of the encoding's input
            for { let k := 0 } lt(k, 20) { k := add(k, 1) } {
                // u = 9 bits at 9·(k mod 7) of the little-endian u64 in digest bytes 8·(k div 7) ..
                let o := shl(3, div(k, 7))
                let le := add(add(add(byte(o, d), shl(8, byte(add(o, 1), d))), add(shl(16, byte(add(o, 2), d)), shl(24, byte(add(o, 3), d)))),
                              add(add(shl(32, byte(add(o, 4), d)), shl(40, byte(add(o, 5), d))), add(shl(48, byte(add(o, 6), d)), shl(56, byte(add(o, 7), d)))))
                let u := and(shr(mul(9, mod(k, 7)), le), 0x1ff)
                let base := add(80, mul(160, k))
                // the leaf: Th(FTS_LEAF, hi = k + 512 u; the secret)
                let hi := add(k, shl(9, u))
                mstore(0x00, add(pl, add(shl(72, add(add(shl(16, byte(31, hi)), shl(8, byte(30, hi))), byte(29, hi))), shl(64, 9))))
                mstore(0x20, and(calldataload(base), high))
                let v := and(keccak256(0x00, 0x30), high)
                // eight levels: Th(FTS_NODE, hi = k + 32 (l + 1) + 512 (u >> (l + 1)); the pair bit l of u orders)
                for { let l := 0 } lt(l, 8) { l := add(l, 1) } {
                    let b := and(shr(l, u), 1)
                    let sib := and(calldataload(add(add(base, 16), shl(4, l))), high)
                    let h := add(add(k, shl(5, add(l, 1))), shl(9, shr(add(l, 1), u)))
                    mstore(0x00, add(pl, add(shl(72, add(add(shl(16, byte(31, h)), shl(8, byte(30, h))), byte(29, h))), shl(64, 10))))
                    mstore(0x20, add(shr(mul(128, b), v), shr(mul(128, sub(1, b)), sib)))
                    v := and(keccak256(0x00, 0x40), high)
                }
                // the two tops, ordered by bit 8 of u, as word k of the encoding's FORS part
                let b := and(shr(8, u), 1)
                let sib := and(calldataload(add(base, 144)), high)
                mstore(add(0x80, shl(5, k)), add(shr(mul(128, b), v), shr(mul(128, sub(1, b)), sib)))
            }

            // the codeword: Th(ENC; the 40 tops ‖ the counter)
            mstore(0x60, add(pl, shl(64, 4)))
            mstore(0x300, calldataload(3280))
            let x := and(keccak256(0x60, 676), high)

            // the 64 chains: digit i is bits 2 (i mod 4) of codeword byte i div 4; chain i runs from its digit to 3
            let sum := 0
            for { let i := 0 } lt(i, 64) { i := add(i, 1) } {
                let g := and(shr(add(sub(248, shl(3, shr(2, i))), shl(1, and(i, 3))), x), 3)
                sum := add(sum, g)
                let v := and(calldataload(add(3284, shl(4, i))), high)
                for { let t := g } lt(t, 3) { t := add(t, 1) } {
                    // Th(CHAIN, step t, hi = i; v): i < 64 is the one nonzero byte of hi
                    mstore(0x00, add(pl, add(shl(88, i), shl(64, add(1, shl(5, t))))))
                    mstore(0x20, v)
                    v := and(keccak256(0x00, 0x30), high)
                }
                mstore(add(0x360, shl(4, i)), v)
            }

            // the one-time key's leaf, then 26 XMSS levels: Th(NODE, hi = l + 1, lo = idx >> (l + 1); the pair bit l
            // of idx orders)
            mstore(0x340, add(pl, shl(64, 2)))
            let v := and(keccak256(0x340, 1056), high)
            for { let l := 0 } lt(l, 26) { l := add(l, 1) } {
                let b := and(shr(l, idx), 1)
                let j := shr(add(l, 1), idx)
                let sib := and(calldataload(add(4308, shl(4, l))), high)
                mstore(0x00, add(add(p, shl(96, add(add(shl(24, byte(31, j)), shl(16, byte(30, j))), add(shl(8, byte(29, j)), byte(28, j))))),
                                 add(shl(88, add(l, 1)), shl(64, 3))))
                mstore(0x20, add(shr(mul(128, b), v), shr(mul(128, sub(1, b)), sib)))
                v := and(keccak256(0x00, 0x40), high)
            }

            if iszero(and(eq(sum, 122), eq(v, and(key, high)))) { revert(0, 0) }
            mstore(0x00, 1)
            return(0x00, 0x20)
        }
    }
}
