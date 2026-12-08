//! leanSphincs-f over keccak256: the second stateless key type (decisions.md, D16 and
//! "2026-12-04: leanSphincs-f, a second stateless key type").
//!
//! Parameters: n = 16, one XMSS layer of height 26, FORS with k = 20 trees of height a = 9 (no
//! tree roots: the two level-8 tops of each tree), WOTS+C with 64 chains of w = 4 and target sum
//! 122; 4,660-byte signatures. It is [`crate::leansphincs`] with a smaller FORS, another target
//! sum and one digest call in place of two. P, the one-time keys, the tree's nodes and the
//! surrogates come from the seed exactly as there, and no hash input names the scheme: a seed is
//! the key of one scheme at one b, never of two.
//!
//! Spec and reference: SPHINCs- (https://github.com/nconsigny/SPHINCs-) at 61b63f1,
//! docs/leanSphincs-f-keccak.md over docs/leanSphincs-S-keccak.md, and its Rust signer
//! signers/leansphincs-f-keccak (`lsfk`; MIT, Copyright (c) 2026 Nicolas Consigny), adapted from
//! Tom Wambsgans' leanXMSS-leanSPHINCS-candidates (crates/sphincs, branch keccak; MIT OR
//! Apache-2.0), which is adapted from leanVM's SPHINCS crate (MIT OR Apache-2.0, Copyright (c)
//! 2026 leanEthereum). This module is written for this core after [`crate::leansphincs`] and
//! reproduces `lsfk` byte for byte (tests/vectors/leansphincs_f.json and the upstream known
//! answers). The kept level and the check at signing follow that signer's tiers module.
//!
//! Pruned keys, as in leanSphincs: the key keeps a subtree of height b of the 2^26 one-time
//! leaves, the siblings above it are pseudo-random surrogates, and a signature grinds the
//! randomizer until its leaf index falls in the kept subtree (about 2^(26 - b) digests). b is part
//! of the key.
//!
//! What differs in the signer is what it stores. leanSphincs at b = 10 stores its 2^10 leaves
//! (16 KiB). This key's default is b = 13 ([`DEFAULT_B`]), whose 2^13 leaves would be 128 KiB, so
//! it stores one level of the kept subtree instead: level c ([`DEFAULT_KEPT_LEVEL`] = 3), 2^(b - c)
//! = 1,024 nodes, again 16 KiB. A signature then computes the 2^c leaves under the kept node above
//! its own leaf anew (8 leaves and 7 nodes: 1,863 Keccak-f permutations) and checks that they hash
//! to that node. With c = 0 the kept nodes are the leaves and nothing is computed anew.
//!
//! Making a key is mostly its 2^b leaves. [`plan`] and [`nodes`] compute any range of the kept
//! nodes, so a platform can split the work (two cores, workers) and pass them to
//! [`Key::from_nodes`], or cache them ([`Key::kept_nodes`]). [`Key::grind_range`],
//! [`Key::fors_part`] and [`Key::finish`] split a signature the same way.
//!
//! Hash and address: those of [`crate::leansphincs`].

use alloc::vec;
use alloc::vec::Vec;

use crate::Error;
use crate::keccak::{Keccak256, keccak256, keccak256_parts};
use crate::leansphincs::{
    self, ENC, FTS_LEAF, FTS_NODE, FTS_PRF, MSG, RANDOMIZER, SURROGATE, Z8, addr, chain_secrets, chain_step, digit,
    digit_sum, hi_type, leaf_hasher, node, trunc, trunc_at,
};
pub use crate::leansphincs::{H, NB, Node, V, leaf, leaves, parameter};

pub const K: usize = 20;
pub const A: u32 = 9;
pub const TARGET: u32 = 122;
pub const SIG_BYTES: usize = 4660;
/// The kept-subtree height of a key of the type `winterlock.eth/leanSPHINCS-f-keccak/b13`.
pub const DEFAULT_B: u32 = 13;
/// The level of the kept subtree that a signer stores at [`DEFAULT_B`]: 1,024 nodes, 16 KiB.
pub const DEFAULT_KEPT_LEVEL: u32 = 3;
/// One FORS tree's bytes in a signature: its opened secret and its 9 path nodes.
const FORS_SIG: usize = NB * (1 + A as usize);
/// One FORS tree's share of a signature made in parts ([`Key::fors_part`]): its opened secret and
/// path (160 bytes, as in the signature), then its two tops (32 bytes).
pub const FORS_PART: usize = FORS_SIG + 2 * NB;

/// Offsets of the parts of a signature.
const COUNTER_AT: usize = 16 + FORS_SIG * K; // 3216
const CHAINS_AT: usize = COUNTER_AT + 4; // 3220
const PATH_AT: usize = CHAINS_AT + NB * V; // 4244

const _: () = assert!(COUNTER_AT == 3216 && CHAINS_AT == 3220 && PATH_AT == 4244);
const _: () = assert!(PATH_AT + NB * H as usize == SIG_BYTES);
// The 20 FORS indices of 9 bits fill three 64-bit words of the digest, seven to a word, and the
// leaf index has the fourth word to itself.
const _: () = assert!(7 * A as usize <= 64 && K.div_ceil(7) == 3 && H <= 32);

/// What making a key with kept-subtree height b and kept level c involves: P, the kept subtree's
/// index s, and the nodes `first .. first + count` of level c.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Plan {
    pub p: Node,
    pub b: u32,
    /// c: the level of the kept subtree that the signer stores, 0 (its leaves) to b (its root).
    pub level: u32,
    pub s: u32,
    /// The first kept node's index on its level, counted over the whole tree: s << (b - c).
    pub first: u32,
    /// 2^(b - c)
    pub count: u32,
}

pub fn plan(seed: &[u8; 32], b: u32, level: u32) -> Result<Plan, Error> {
    let base = leansphincs::plan(seed, b)?;
    if level > b {
        return Err(Error::Invalid("the kept level c is 0 to b"));
    }
    Ok(Plan { p: base.p, b, level, s: base.s, first: base.s << (b - level), count: 1 << (b - level) })
}

/// Node `g` of level `level`, from its 2^level leaves (computed into `scratch`, which has that
/// many slots and is overwritten). With `open`, the leaf's place among them and where to write:
/// also appends that leaf's `level` path siblings, lowest first.
fn bottom(
    p: &Node,
    seed: &[u8; 32],
    level: u32,
    g: u32,
    scratch: &mut [Node],
    mut open: Option<(usize, &mut Vec<u8>)>,
) -> Node {
    debug_assert_eq!(scratch.len(), 1 << level);
    leaves(p, seed, g << level, scratch);
    let mut len = scratch.len();
    for lvl in 0..level {
        if let Some((local, out)) = open.as_mut() {
            out.extend_from_slice(&scratch[(*local >> lvl) ^ 1]);
        }
        let off = g << (level - lvl - 1);
        for j in 0..len / 2 {
            scratch[j] = node(p, lvl + 1, off + j as u32, &scratch[2 * j], &scratch[2 * j + 1]);
        }
        len /= 2;
    }
    scratch[0]
}

/// Nodes `first`, `first + 1`, ... of level `level` into `out` (one per slot), each from its
/// 2^level leaves; the index counts over the whole tree, as [`Plan::first`] does. Any range: split
/// a key's kept nodes between cores or workers and join them for [`Key::from_nodes`].
pub fn nodes(p: &Node, seed: &[u8; 32], level: u32, first: u32, out: &mut [Node]) {
    let mut scratch = vec![[0u8; NB]; 1 << level];
    for (i, o) in out.iter_mut().enumerate() {
        *o = bottom(p, seed, level, first + i as u32, &mut scratch, None);
    }
}

/// A leanSphincs-f key with a kept subtree of height b, stored from level c up. Holds the secret
/// seed.
#[derive(Clone)]
pub struct Key {
    seed: [u8; 32],
    plan: Plan,
    /// Levels c ..= b of the kept subtree, one after the other: level l has 2^(b - l) nodes.
    tree: Vec<Node>,
    /// The H - b surrogate siblings above the kept subtree.
    surrogates: Vec<Node>,
    root: Node,
}

/// Where level c + `up` starts in a tree stored from level c, with n = b - c levels above it.
fn level_offset(n: u32, up: u32) -> usize {
    (1usize << (n + 1)) - (1usize << (n + 1 - up))
}

/// The seed is cleared when a key is dropped; `black_box` makes the compiler keep the zeros, as
/// if they were read (the core has no unsafe code for volatile writes).
impl Drop for Key {
    fn drop(&mut self) {
        self.seed.fill(0);
        core::hint::black_box(&self.seed);
    }
}

impl Key {
    /// Makes the key: all 2^b leaves on this core.
    pub fn new(seed: &[u8; 32], b: u32, level: u32) -> Result<Key, Error> {
        let plan = plan(seed, b, level)?;
        let mut kept = vec![[0u8; NB]; plan.count as usize];
        nodes(&plan.p, seed, level, plan.first, &mut kept);
        Key::from_plan(seed, plan, kept)
    }

    /// The key from its kept nodes (computed elsewhere, or cached). The nodes aren't checked
    /// here: a wrong one gives another public key, which the caller compares with the one it
    /// expects. A signature checks the one kept node above its leaf.
    pub fn from_nodes(seed: &[u8; 32], b: u32, level: u32, kept: Vec<Node>) -> Result<Key, Error> {
        Key::from_plan(seed, plan(seed, b, level)?, kept)
    }

    /// The key from this seed's plan and its kept nodes.
    fn from_plan(seed: &[u8; 32], plan: Plan, kept: Vec<Node>) -> Result<Key, Error> {
        let (b, s, p) = (plan.b, plan.s, plan.p);
        if kept.len() != plan.count as usize {
            return Err(Error::Invalid("kept nodes: a key has 2^(b - c) of them"));
        }
        let n = b - plan.level;
        let mut tree = kept;
        tree.reserve_exact(plan.count as usize - 1);
        for up in 1..=n {
            let below = level_offset(n, up - 1);
            let lvl = plan.level + up;
            let off = s << (b - lvl);
            for j in 0..(1usize << (n - up)) {
                let v = node(&p, lvl, off + j as u32, &tree[below + 2 * j], &tree[below + 2 * j + 1]);
                tree.push(v);
            }
        }
        let mut v = tree[level_offset(n, n)];
        let mut surrogates = Vec::with_capacity((H - b) as usize);
        for t in 0..H - b {
            let sib = trunc(keccak256_parts(&[&p, &addr(SURROGATE, 0, b + t, 0), seed]));
            surrogates.push(sib);
            let j = s >> t;
            v = if j & 1 == 1 {
                node(&p, b + t + 1, j >> 1, &sib, &v)
            } else {
                node(&p, b + t + 1, j >> 1, &v, &sib)
            };
        }
        Ok(Key { seed: *seed, plan, tree, surrogates, root: v })
    }

    pub fn b(&self) -> u32 {
        self.plan.b
    }

    /// c: the level of the kept subtree from which this key is stored.
    pub fn kept_level(&self) -> u32 {
        self.plan.level
    }

    /// P
    pub fn p(&self) -> Node {
        self.plan.p
    }

    /// The kept subtree's index among the 2^(26 - b).
    pub fn subtree(&self) -> u32 {
        self.plan.s
    }

    pub fn root(&self) -> Node {
        self.root
    }

    /// root ‖ P (32 bytes), the layout of [`leansphincs::Key::public_key`]. The on-chain verifier
    /// takes the two halves as words: pkSeed = P ‖ 0^16, pkRoot = root ‖ 0^16.
    pub fn public_key(&self) -> [u8; 32] {
        let mut k = [0u8; 32];
        k[..16].copy_from_slice(&self.root);
        k[16..].copy_from_slice(&self.plan.p);
        k
    }

    /// The 2^(b - c) kept nodes of level c: public values, safe to cache.
    pub fn kept_nodes(&self) -> &[Node] {
        &self.tree[..self.plan.count as usize]
    }

    /// The kept nodes as one byte string (16 bytes each).
    pub fn kept_nodes_bytes(&self) -> Vec<u8> {
        self.kept_nodes().concat()
    }

    /// Signs a 32-byte message: the 4,660-byte signature, the one `lsfk` makes for this seed and
    /// b. An error only if a kept node is not what the seed gives ([`Key::from_nodes`] with a
    /// wrong cache).
    pub fn sign(&self, m: &[u8; 32]) -> Result<Vec<u8>, Error> {
        let p = self.plan.p;
        let i = self.grind_range(m, 0, u64::MAX).expect("a randomizer whose leaf is kept");
        let (rho, idx, u) = self.candidate(m, i)?;
        let lo = idx.to_le_bytes();
        let mut out = Vec::with_capacity(SIG_BYTES);
        out.extend_from_slice(&rho);
        let mut scratch = vec![[0u8; NB]; 1 << A];
        let mut enc = enc_hasher(&p, &lo);
        for (kappa, &uk) in u.iter().enumerate() {
            let (t0, t1) = self.fors_tree(&lo, kappa as u32, uk as usize, &mut scratch, &mut out);
            enc.update(&t0).update(&t1);
        }
        self.close(idx, enc, &mut out)?;
        Ok(out)
    }

    /// R_0, the first randomizer candidate for `m`, as a number (u128 little endian).
    fn r0(&self, m: &[u8; 32]) -> u128 {
        u128::from_le_bytes(trunc(keccak256_parts(&[&self.plan.p, &addr(RANDOMIZER, 0, 0, 0), &self.seed, m])))
    }

    /// The least candidate i in `from .. from + count` whose randomizer R_0 + i puts the
    /// signature's leaf in the kept subtree, if any. [`Key::sign`] uses the least i from 0; split
    /// the candidates between cores and take the least hit to get the same signature.
    pub fn grind_range(&self, m: &[u8; 32], from: u64, count: u64) -> Option<u64> {
        let r0 = self.r0(m);
        let mut block = [0u8; 80];
        block[..16].copy_from_slice(&self.plan.p);
        block[16..32].copy_from_slice(&addr(MSG, 0, 0, 0));
        block[32..64].copy_from_slice(m);
        let (b, s) = (self.plan.b, self.plan.s);
        let end = from.saturating_add(count);
        let mut i = from;
        while i < end {
            block[64..].copy_from_slice(&r0.wrapping_add(i as u128).to_le_bytes());
            if leaf_index(&keccak256(&block)) >> b == s {
                return Some(i);
            }
            i += 1;
        }
        None
    }

    /// ρ, the leaf index and the FORS indices of candidate i, refused if the leaf is outside the
    /// kept subtree.
    fn candidate(&self, m: &[u8; 32], i: u64) -> Result<([u8; 16], u32, [u16; K]), Error> {
        let rho = self.r0(m).wrapping_add(i as u128).to_le_bytes();
        let d = digest(&self.plan.p, m, &rho);
        let idx = leaf_index(&d);
        if idx >> self.plan.b != self.plan.s {
            return Err(Error::Invalid("this randomizer candidate's leaf is outside the kept subtree"));
        }
        Ok((rho, idx, indices(&d)))
    }

    /// FORS trees `trees` (a range of 0..20) of the signature of `m` at candidate i (from
    /// [`Key::grind_range`]): for each tree, [`FORS_PART`] bytes (its opened secret, its path, its
    /// two tops). Split the trees between cores and join the parts in order for [`Key::finish`].
    pub fn fors_part(&self, m: &[u8; 32], i: u64, trees: core::ops::Range<usize>) -> Result<Vec<u8>, Error> {
        if trees.start > trees.end || trees.end > K {
            return Err(Error::Invalid("FORS trees are 0 to 19"));
        }
        let (_, idx, u) = self.candidate(m, i)?;
        let lo = idx.to_le_bytes();
        let mut scratch = vec![[0u8; NB]; 1 << A];
        let mut out = Vec::with_capacity(FORS_PART * trees.len());
        for kappa in trees {
            let (t0, t1) = self.fors_tree(&lo, kappa as u32, u[kappa] as usize, &mut scratch, &mut out);
            out.extend_from_slice(&t0);
            out.extend_from_slice(&t1);
        }
        Ok(out)
    }

    /// The signature of `m` at candidate i from all 20 FORS parts in order. With the least
    /// candidate that hits, it is byte for byte the signature [`Key::sign`] makes.
    pub fn finish(&self, m: &[u8; 32], i: u64, fors: &[u8]) -> Result<Vec<u8>, Error> {
        if fors.len() != FORS_PART * K {
            return Err(Error::Invalid("the FORS parts of all 20 trees are needed"));
        }
        let (rho, idx, _) = self.candidate(m, i)?;
        let lo = idx.to_le_bytes();
        let mut out = Vec::with_capacity(SIG_BYTES);
        out.extend_from_slice(&rho);
        let mut enc = enc_hasher(&self.plan.p, &lo);
        for part in fors.chunks_exact(FORS_PART) {
            out.extend_from_slice(&part[..FORS_SIG]);
            enc.update(&part[FORS_SIG..]);
        }
        self.close(idx, enc, &mut out)?;
        Ok(out)
    }

    /// The rest of a signature after ρ and the FORS openings: the WOTS+C counter of `enc` (which
    /// has absorbed the tops), the 64 chain values and the path of leaf `idx`.
    fn close(&self, idx: u32, enc: Keccak256, out: &mut Vec<u8>) -> Result<(), Error> {
        let p = self.plan.p;
        let lo = idx.to_le_bytes();
        let (c, x) = encode(enc);
        out.extend_from_slice(&c.to_le_bytes());
        for t in 0..32u8 {
            let d = chain_secrets(&p, &lo, t, &self.seed);
            for half in 0..2u8 {
                let i = 2 * t + half;
                let mut v = trunc_at(&d, half as usize);
                for step in 0..digit(&x, i as usize) {
                    v = chain_step(&p, &lo, i, step, &v);
                }
                out.extend_from_slice(&v);
            }
        }
        let (b, level, s) = (self.plan.b, self.plan.level, self.plan.s);
        let local = (idx - (s << b)) as usize;
        // levels 0 .. c: from the 2^c leaves under the kept node above this leaf, computed anew
        let g = idx >> level;
        let mut scratch = vec![[0u8; NB]; 1 << level];
        let under = bottom(&p, &self.seed, level, g, &mut scratch, Some((local & ((1 << level) - 1), &mut *out)));
        if under != self.tree[(g - self.plan.first) as usize] {
            return Err(Error::SelfCheck("a kept node of the stateless key"));
        }
        let n = b - level;
        for lvl in level..H {
            if lvl < b {
                out.extend_from_slice(&self.tree[level_offset(n, lvl - level) + ((local >> lvl) ^ 1)]);
            } else {
                out.extend_from_slice(&self.surrogates[(lvl - b) as usize]);
            }
        }
        debug_assert_eq!(out.len(), SIG_BYTES);
        Ok(())
    }

    /// FORS tree κ of the instance at leaf lo: appends the opened secret and its path (9
    /// siblings) to `out`, and returns the two tops.
    fn fors_tree(&self, lo: &[u8; 4], kappa: u32, uk: usize, nodes: &mut [Node], out: &mut Vec<u8>) -> (Node, Node) {
        let p = &self.plan.p;
        let mut prf = [0u8; 64];
        prf[..16].copy_from_slice(p);
        prf[16..20].copy_from_slice(lo);
        prf[32..].copy_from_slice(&self.seed);
        let mut lf = [0u8; 48];
        lf[..16].copy_from_slice(p);
        lf[16..20].copy_from_slice(lo);
        let mut sk_open = [0u8; NB];
        for t in 0..1u32 << (A - 1) {
            prf[20..32].copy_from_slice(&hi_type(FTS_PRF, kappa + (t << 9)));
            let d = keccak256(&prf);
            for half in 0..2usize {
                let j = 2 * t as usize + half;
                let sk = trunc_at(&d, half);
                if j == uk {
                    sk_open = sk;
                }
                lf[20..32].copy_from_slice(&hi_type(FTS_LEAF, kappa + ((j as u32) << 9)));
                lf[32..].copy_from_slice(&sk);
                nodes[j] = trunc(keccak256(&lf));
            }
        }
        out.extend_from_slice(&sk_open);
        let mut nd = [0u8; 64];
        nd[..16].copy_from_slice(p);
        nd[16..20].copy_from_slice(lo);
        let mut len = 1usize << A;
        for lvl in 0..A {
            out.extend_from_slice(&nodes[(uk >> lvl) ^ 1]);
            if lvl + 1 == A {
                break;
            }
            for j in 0..len / 2 {
                nd[20..32].copy_from_slice(&hi_type(FTS_NODE, kappa + ((lvl + 1) << 5) + ((j as u32) << 9)));
                nd[32..48].copy_from_slice(&nodes[2 * j]);
                nd[48..].copy_from_slice(&nodes[2 * j + 1]);
                nodes[j] = trunc(keccak256(&nd));
            }
            len /= 2;
        }
        (nodes[0], nodes[1])
    }
}

/// The message digest, one call: keccak256(P ‖ address(MSG) ‖ m ‖ ρ), all 32 bytes.
fn digest(p: &Node, m: &[u8; 32], rho: &[u8; 16]) -> [u8; 32] {
    keccak256_parts(&[p, &addr(MSG, 0, 0, 0), m, rho])
}

/// The leaf index a message digest selects: the low 26 bits of its fourth 64-bit word (bytes
/// 24..32, little endian).
#[inline(always)]
fn leaf_index(d: &[u8; 32]) -> u32 {
    d[24] as u32 | (d[25] as u32) << 8 | (d[26] as u32) << 16 | ((d[27] & 3) as u32) << 24
}

/// The 20 FORS indices of a digest: tree κ in word κ / 7 (bytes 8w .. 8w + 8, little endian), at
/// bit 9 (κ mod 7).
fn indices(d: &[u8; 32]) -> [u16; K] {
    core::array::from_fn(|kappa| {
        let w = u64::from_le_bytes(d[8 * (kappa / 7)..8 * (kappa / 7) + 8].try_into().unwrap());
        ((w >> (A as usize * (kappa % 7))) & 0x1FF) as u16
    })
}

/// A hasher that has absorbed P ‖ address(ENC) at leaf lo: the WOTS+C encoding before the tops.
fn enc_hasher(p: &Node, lo: &[u8; 4]) -> Keccak256 {
    let mut h = Keccak256::new();
    h.update(p).update(lo).update(&[0, 0, 0, ENC]).update(&Z8);
    h
}

/// WOTS+C: the least counter whose encoding of the tops has digit sum 122. `prefix` has absorbed
/// P ‖ lo ‖ address(ENC) ‖ tops (672 bytes: four whole blocks); each try adds the counter and is
/// one permutation.
fn encode(prefix: Keccak256) -> (u32, Node) {
    for c in 0..=u32::MAX {
        let mut h = prefix.clone();
        h.update(&c.to_le_bytes());
        let x = trunc(h.finalize());
        if digit_sum(&x) == TARGET {
            return (c, x);
        }
    }
    unreachable!("no counter hits the target sum")
}

/// The 20 FORS indices a signature's randomizer selects.
pub fn fors_indices(p: &Node, m: &[u8; 32], rho: &[u8; 16]) -> [u16; K] {
    indices(&digest(p, m, rho))
}

/// The leaf index a signature's randomizer selects.
pub fn signature_leaf_index(p: &Node, m: &[u8; 32], rho: &[u8; 16]) -> u32 {
    leaf_index(&digest(p, m, rho))
}

/// Verifies a signature against root ‖ P, as LeanSphincsFAsm.verify does.
pub fn verify(public_key: &[u8; 32], m: &[u8; 32], sig: &[u8]) -> bool {
    if sig.len() != SIG_BYTES {
        return false;
    }
    let root: Node = public_key[..16].try_into().unwrap();
    let p: Node = public_key[16..].try_into().unwrap();
    let rho: [u8; 16] = sig[..16].try_into().unwrap();
    let d = digest(&p, m, &rho);
    let idx = leaf_index(&d);
    let u = indices(&d);
    let lo = idx.to_le_bytes();
    let mut enc = enc_hasher(&p, &lo);
    let mut b = [0u8; 64];
    b[..16].copy_from_slice(&p);
    b[16..20].copy_from_slice(&lo);
    for (kappa, &uk) in u.iter().enumerate() {
        let kappa = kappa as u32;
        let uk = uk as u32;
        let off = 16 + FORS_SIG * kappa as usize;
        let path = |lvl: u32| -> &[u8] { &sig[off + 16 + 16 * lvl as usize..off + 32 + 16 * lvl as usize] };
        b[20..32].copy_from_slice(&hi_type(FTS_LEAF, kappa + (uk << 9)));
        b[32..48].copy_from_slice(&sig[off..off + 16]);
        let mut v = trunc(keccak256(&b[..48]));
        for lvl in 0..A - 1 {
            let j = uk >> (lvl + 1);
            b[20..32].copy_from_slice(&hi_type(FTS_NODE, kappa + ((lvl + 1) << 5) + (j << 9)));
            if (uk >> lvl) & 1 == 1 {
                b[32..48].copy_from_slice(path(lvl));
                b[48..].copy_from_slice(&v);
            } else {
                b[32..48].copy_from_slice(&v);
                b[48..].copy_from_slice(path(lvl));
            }
            v = trunc(keccak256(&b));
        }
        if (uk >> (A - 1)) & 1 == 1 {
            enc.update(path(A - 1)).update(&v);
        } else {
            enc.update(&v).update(path(A - 1));
        }
    }
    enc.update(&sig[COUNTER_AT..CHAINS_AT]);
    let x = trunc(enc.finalize());
    if digit_sum(&x) != TARGET {
        return false;
    }
    let mut lh = leaf_hasher(&p, &lo);
    for i in 0..V {
        let mut v: Node = sig[CHAINS_AT + 16 * i..CHAINS_AT + 16 + 16 * i].try_into().unwrap();
        for step in digit(&x, i)..3 {
            v = chain_step(&p, &lo, i as u8, step, &v);
        }
        lh.update(&v);
    }
    let mut v = trunc(lh.finalize());
    let mut j = idx;
    for lvl in 0..H {
        let sib: Node = sig[PATH_AT + 16 * lvl as usize..PATH_AT + 16 + 16 * lvl as usize].try_into().unwrap();
        v = if j & 1 == 1 { node(&p, lvl + 1, j >> 1, &sib, &v) } else { node(&p, lvl + 1, j >> 1, &v, &sib) };
        j >>= 1;
    }
    v == root
}

/// The signature's WOTS+C counter, for showing or checking.
pub fn signature_counter(sig: &[u8]) -> Option<u32> {
    (sig.len() == SIG_BYTES).then(|| u32::from_le_bytes(sig[COUNTER_AT..CHAINS_AT].try_into().unwrap()))
}
