//! One tree of one-time (WOTS) keys: which key signs a Safe transaction, as one state machine.
//!
//! A tree covers [`Tree::nonces`] nonces from [`Tree::start`], two keys each: a transaction at
//! nonce n is signed by key 2·(n - start) or the one after it (AdminOwner's index, `which`). A
//! one-time key must sign one digest: anyone holding two of its signatures can sign a third
//! message with it, and the owner contract can't tell that signature from the device's.
//!
//! **A request** is a nonce and the digest to sign at it (the SafeTx hash). The caller computes
//! the digest from the transaction it shows; the machine compares digests and nothing else. The
//! caller runs it as it runs [`crate::admin`]:
//!
//! ```text
//!   loop:
//!     match decide(tree, nonce, digest):
//!       Refuse(why)  -> answer why; stop
//!       Write(u)     -> append u to storage, durably (written and read back); read(tree, u)
//!       Sign(index)  -> sign digest with the tree's key `index`; stop
//! ```
//!
//! So a key signs only once `decide` finds its digest recorded under it: what a key signs is in the
//! log first. At start the caller reads all of the tree's records again, in order, through [`read`];
//! a record that [`read`] refuses means storage the device didn't write, and the tree signs nothing
//! until it is erased.
//!
//! **The rules** ([`decide`]), keylog.rs's: a nonce outside the tree is refused. A key of the
//! nonce that signed this digest signs it again (a signature is deterministic: the same bytes).
//! Otherwise the first key of the nonce that signed nothing records the digest, then signs it; a
//! second, different transaction at a nonce gets the second key. When both signed other digests,
//! a third is refused.
//!
//! One machine is one tree. Two trees share no key when their secrets differ: the caller derives a
//! tree's secrets from the device's own random seed, the tree's place and height, and a random
//! salt of its own (ERC-8499's tree secret), and files every record under the tree it is for.

use alloc::vec::Vec;

/// A digest a one-time key signs (the SafeTx hash).
pub type Digest = [u8; 32];

/// The most nonces a tree covers: 2^39, a tree of 40 levels (AdminOwner's limit).
pub const MAX_NONCES: u64 = 1 << 39;
/// A tree's first nonce is below 2^32 (AdminOwner's limit).
pub const START_LIMIT: u64 = 1 << 32;

/// What the device knows about one tree, all of it from the tree's records ([`read`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tree {
    /// The tree's first nonce.
    pub start: u64,
    /// How many nonces it covers: 2^(height - 1).
    pub nonces: u64,
    /// What its keys signed: (key index, digest), in the order recorded.
    pub uses: Vec<(u64, Digest)>,
}

/// A record in the tree's storage: key `index` signs `digest`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Use {
    pub index: u64,
    pub digest: Digest,
}

/// Why a request is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The nonce is before the tree's first or past its last.
    Outside,
    /// Both keys of the nonce signed other digests: no third version at a nonce.
    ThirdVersion,
}

/// What to do with a request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Refuse(Refusal),
    /// Append this record, then decide again.
    Write(Use),
    /// Sign the request's digest with the key of this index.
    Sign(u64),
}

/// A record that the device doesn't write where it was found: storage it didn't write.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Damage {
    /// A key outside the tree.
    Outside,
    /// A key recorded twice.
    KeyTwice,
}

impl Tree {
    /// A tree of `nonces` nonces from `start`, nothing signed; None when AdminOwner takes no such
    /// tree (no nonces, more than [`MAX_NONCES`], or a first nonce from [`START_LIMIT`] on).
    pub fn new(start: u64, nonces: u64) -> Option<Tree> {
        if nonces == 0 || nonces > MAX_NONCES || start >= START_LIMIT {
            return None;
        }
        Some(Tree { start, nonces, uses: Vec::new() })
    }
}

/// The digest key `index` signed, if any.
pub fn used(uses: &[(u64, Digest)], index: u64) -> Option<Digest> {
    let mut i = 0;
    while i < uses.len() {
        if uses[i].0 == index {
            return Some(uses[i].1);
        }
        i += 1;
    }
    None
}

/// Whether `o` is `digest`.
pub fn is(o: Option<Digest>, digest: &Digest) -> bool {
    match o {
        Some(d) => d == *digest,
        None => false,
    }
}

/// What to do with a request to sign `digest` at `nonce` with tree `t`.
pub fn decide(t: &Tree, nonce: u64, digest: &Digest) -> Decision {
    if nonce < t.start {
        return Decision::Refuse(Refusal::Outside);
    }
    let k = nonce - t.start;
    if k >= t.nonces {
        return Decision::Refuse(Refusal::Outside);
    }
    let first = k * 2;
    let second = first + 1;
    let a = used(&t.uses, first);
    let b = used(&t.uses, second);
    if is(a, digest) {
        return Decision::Sign(first);
    }
    if is(b, digest) {
        return Decision::Sign(second);
    }
    if a.is_none() {
        return Decision::Write(Use { index: first, digest: *digest });
    }
    if b.is_none() {
        return Decision::Write(Use { index: second, digest: *digest });
    }
    Decision::Refuse(Refusal::ThirdVersion)
}

/// Reads record `u` into `t`: at start for every record of the tree in storage, in order, and
/// after each write. Leaves `t` as it was when it refuses.
pub fn read(t: &mut Tree, u: &Use) -> Result<(), Damage> {
    if u.index / 2 >= t.nonces {
        return Err(Damage::Outside);
    }
    if used(&t.uses, u.index).is_some() {
        return Err(Damage::KeyTwice);
    }
    t.uses.push((u.index, u.digest));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(b: u8) -> Digest {
        [b; 32]
    }

    /// Runs a request as the caller does: decide, write and read, decide again.
    fn ask(t: &mut Tree, log: &mut Vec<Use>, nonce: u64, digest: Digest) -> Result<u64, Refusal> {
        loop {
            match decide(t, nonce, &digest) {
                Decision::Refuse(r) => return Err(r),
                Decision::Write(u) => {
                    log.push(u);
                    read(t, &u).unwrap();
                }
                Decision::Sign(i) => return Ok(i),
            }
        }
    }

    #[test]
    fn two_versions_a_nonce_then_none() {
        let mut t = Tree::new(10, 4).unwrap();
        let mut log = Vec::new();
        assert_eq!(ask(&mut t, &mut log, 11, d(1)), Ok(2));
        assert_eq!(ask(&mut t, &mut log, 11, d(1)), Ok(2), "the same digest again: the same key");
        assert_eq!(ask(&mut t, &mut log, 11, d(2)), Ok(3), "a second version: the second key");
        assert_eq!(ask(&mut t, &mut log, 11, d(2)), Ok(3));
        assert_eq!(ask(&mut t, &mut log, 11, d(1)), Ok(2));
        assert_eq!(ask(&mut t, &mut log, 11, d(3)), Err(Refusal::ThirdVersion));
        assert_eq!(log.len(), 2);
        assert_eq!(ask(&mut t, &mut log, 10, d(3)), Ok(0));
        assert_eq!(ask(&mut t, &mut log, 13, d(3)), Ok(6));
    }

    #[test]
    fn outside_the_tree() {
        let mut t = Tree::new(10, 4).unwrap();
        let mut log = Vec::new();
        assert_eq!(ask(&mut t, &mut log, 9, d(1)), Err(Refusal::Outside));
        assert_eq!(ask(&mut t, &mut log, 14, d(1)), Err(Refusal::Outside));
        assert_eq!(ask(&mut t, &mut log, u64::MAX, d(1)), Err(Refusal::Outside));
        assert!(log.is_empty());
        assert_eq!(Tree::new(0, 0), None);
        assert_eq!(Tree::new(0, MAX_NONCES + 1), None);
        assert_eq!(Tree::new(START_LIMIT, 1), None);
        assert!(Tree::new(START_LIMIT - 1, MAX_NONCES).is_some());
    }

    #[test]
    fn records_read_back() {
        let mut t = Tree::new(0, 2).unwrap();
        let mut log = Vec::new();
        ask(&mut t, &mut log, 1, d(1)).unwrap();
        ask(&mut t, &mut log, 1, d(2)).unwrap();
        // a restart reads the same records into the same tree
        let mut again = Tree::new(0, 2).unwrap();
        for u in &log {
            read(&mut again, u).unwrap();
        }
        assert_eq!(again, t);
        // storage the device didn't write
        assert_eq!(read(&mut again, &Use { index: 2, digest: d(9) }), Err(Damage::KeyTwice));
        assert_eq!(read(&mut again, &Use { index: 4, digest: d(9) }), Err(Damage::Outside));
        assert_eq!(again, t, "a refused record changes nothing");
    }
}
