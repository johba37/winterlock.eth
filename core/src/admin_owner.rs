//! AdminOwner's device side: what a slot's key and its trees sign, the Safe signatures they make,
//! the calls that change an owner, and the storage words that hold its state. The admin key's own
//! messages (slot settings and updates, and their QR payloads) are in [`crate::admin`].
//!
//! The reference is AdminOwner.sol's header and the definitions its proof states
//! (formal/owner-evm/OwnerEvm/Spec.lean: `digest`, `seed`, `stateOf`, `treeOf`, `treeKey`). The
//! vectors below were computed by evaluating those definitions (contracts/test/AdminOwner.t.sol,
//! test_deviceVectors).
//!
//! What a slot's key signs, each keccak256 over ABI words:
//! ```text
//!   tree      TREE_DOMAIN,    chainid, owner, safe, slot, setting, root, height, start
//!   message   MESSAGE_DOMAIN, chainid, owner, safe, slot, setting, SafeMessage hash
//! ```
//! A tree's public seed is the first 16 bytes of keccak256(SEED_DOMAIN, chainid, owner, safe, slot,
//! setting, start); the whole hash is the context its secrets are drawn in. The setting is the
//! number of the admin operation that filled the slot.
//!
//! The owner's half of a Safe signature, in 32-byte words:
//! ```text
//!   transaction  [which: 0 or 1][slot][safe][SafeTx: ten words][one-time signature: 1,176][path: 24 x height]
//!   message      [2][slot][safe][keccak256(message)][the slot key's signature]
//!   approved     [3][0][safe][keccak256(message)]       counts once the Safe approved it on-chain
//! ```
//! A transaction's nonce picks its one-time key: index (nonce - start) * 2 + which.
//!
//! Storage (no view functions; read with eth_getStorageAt):
//! ```text
//!   0             the admin key's verifier (high 20 bytes) | the counter (low 3 bytes)
//!   1             the admin key
//!   2s, 2s + 1    slot s = 1..3: its key's verifier (high 20 bytes) | its setting (low 3 bytes, 0: empty); its key
//!   2^255 + 2^8 * safe + s
//!                 the tree of (safe, s): root (high 24 bytes) | setting (3) | first nonce (4) | height (1)
//! ```

use alloc::vec::Vec;

use crate::abi::{word_address, word_u64};
use crate::admin::{KeyRef, LAST_NUMBER, SLOTS};
use crate::hex::h32;
use crate::keccak::{keccak256, keccak256_parts};
use crate::keylog::Recorded;
use crate::owner::stateless_sign;
use crate::safe::{SafeTx, SafeTxWords};
use crate::stateless::Signer;
use crate::u256::U256;
use crate::{Error, wots};

/// keccak256("Winterlock.owner.tree.v1")
pub const TREE_DOMAIN: [u8; 32] = h32("30af24ad8fc6629885e3754df8208ea74d61a763c4c53ddf7a188ca391b7ded4");
/// keccak256("Winterlock.owner.message.v1")
pub const MESSAGE_DOMAIN: [u8; 32] = h32("8160f159f7e9b3a2b056683d91123182ba9a8aaad7545487da29f367ce66e11a");
/// keccak256("Winterlock.owner.tree-seed.v1")
pub const SEED_DOMAIN: [u8; 32] = h32("ba0d94f19c4cc5429620f39e1db22c4fb0319ee24dace11b05e78316fb092eeb");

/// setSlot(uint256,address,bytes32,bytes)
pub const SET_SLOT: [u8; 4] = [0xc9, 0xe1, 0x64, 0xa0];
/// update(address,bytes32,bool,bytes,bytes)
pub const UPDATE: [u8; 4] = [0xa2, 0x72, 0xd2, 0xcb];
/// enroll(address,uint256,bytes32,uint256,uint256,bytes)
pub const ENROLL: [u8; 4] = [0x81, 0x1a, 0xdf, 0x4f];

/// The first word of a message signature
pub const KIND_MESSAGE: u8 = 2;
/// The first word of an approved message's signature
pub const KIND_APPROVED: u8 = 3;
/// A tree has 1 to 40 levels
pub const MAX_HEIGHT: u32 = 40;
/// A tree's first nonce is below 2^32
pub const START_LIMIT: u64 = 1 << 32;
/// A path's bytes per level
pub const PATH_LEVEL_BYTES: usize = wots::N;
/// The words before a transaction's one-time signature: which, slot, safe and the ten SafeTx words
pub const TX_HEADER: usize = 13 * 32;

/// Where a slot's tree for a Safe belongs: the slot's setting and the tree's first nonce, on one
/// chain, for one owner and Safe.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TreePlace {
    pub chain: u64,
    pub owner: [u8; 20],
    pub safe: [u8; 20],
    pub slot: u8,
    pub setting: u32,
    pub start: u64,
}

fn check_slot(slot: u8) -> Result<(), Error> {
    if !(1..=SLOTS).contains(&slot) {
        return Err(Error::Invalid("slots are numbered 1 to 3"));
    }
    Ok(())
}

fn check_setting(setting: u32) -> Result<(), Error> {
    if setting == 0 || setting as u64 > LAST_NUMBER {
        return Err(Error::Invalid("a slot's setting is an operation's number, 1 to 2^24 - 1"));
    }
    Ok(())
}

impl TreePlace {
    pub fn check(&self) -> Result<(), Error> {
        check_slot(self.slot)?;
        check_setting(self.setting)?;
        if self.start >= START_LIMIT {
            return Err(Error::Invalid("a tree's first nonce is below 2^32"));
        }
        Ok(())
    }
}

fn check_height(height: u32) -> Result<(), Error> {
    if !(1..=MAX_HEIGHT).contains(&height) {
        return Err(Error::Invalid("a tree has 1 to 40 levels"));
    }
    Ok(())
}

// --- what a slot's key signs ---

/// keccak256(abi.encode(SEED_DOMAIN, chainid, owner, safe, slot, setting, start)): its first 16
/// bytes are the tree's public seed ([`tree_seed`]), and all 32 its secrets' context.
pub fn tree_place_digest(at: &TreePlace) -> [u8; 32] {
    keccak256_parts(&[
        &SEED_DOMAIN,
        &word_u64(at.chain),
        &word_address(&at.owner),
        &word_address(&at.safe),
        &word_u64(at.slot as u64),
        &word_u64(at.setting as u64),
        &word_u64(at.start),
    ])
}

/// The tree's public seed (Spec.lean's `seed`): the first 16 bytes of [`tree_place_digest`].
pub fn tree_seed(at: &TreePlace) -> wots::Seed {
    tree_place_digest(at)[..16].try_into().unwrap()
}

/// A 24-byte root in the high bytes of a word, as enroll takes it
pub fn root_word(root: &wots::Value) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[..24].copy_from_slice(root);
    w
}

/// What the slot's key signs to enrol a tree of `height` levels for a Safe.
pub fn tree_digest(at: &TreePlace, root: &wots::Value, height: u32) -> Result<[u8; 32], Error> {
    at.check()?;
    check_height(height)?;
    Ok(keccak256_parts(&[
        &TREE_DOMAIN,
        &word_u64(at.chain),
        &word_address(&at.owner),
        &word_address(&at.safe),
        &word_u64(at.slot as u64),
        &word_u64(at.setting as u64),
        &root_word(root),
        &word_u64(height as u64),
        &word_u64(at.start),
    ]))
}

/// What the slot's key signs so that a Safe message counts: `safe_message_hash` is Safe's
/// SafeMessage hash of the message, on this chain for this Safe.
pub fn message_digest(chain: u64, owner: &[u8; 20], safe: &[u8; 20], slot: u8, setting: u32, safe_message_hash: &[u8; 32]) -> Result<[u8; 32], Error> {
    check_slot(slot)?;
    check_setting(setting)?;
    Ok(keccak256_parts(&[
        &MESSAGE_DOMAIN,
        &word_u64(chain),
        &word_address(owner),
        &word_address(safe),
        &word_u64(slot as u64),
        &word_u64(setting as u64),
        safe_message_hash,
    ]))
}

/// The one-time key a transaction at `nonce` uses in a tree from `start`: (nonce - start) * 2 +
/// which. None if the nonce is before the tree or past its last key.
pub fn key_index(nonce: u64, start: u64, which: u8, height: u32) -> Option<u64> {
    if which > 1 || nonce < start || height == 0 || height > MAX_HEIGHT {
        return None;
    }
    let i = (nonce - start).checked_mul(2)?.checked_add(which as u64)?;
    (i < 1u64 << height).then_some(i)
}

// --- the owner's half of a Safe signature ---

fn word_u8(v: u8) -> [u8; 32] {
    word_u64(v as u64)
}

/// A transaction's signature: which of the nonce's two keys, the slot, the Safe, the SafeTx's ten
/// words, the one-time signature and the path from its key to the tree's root.
pub fn tx_signature(which: u8, slot: u8, safe: &[u8; 20], words: &SafeTxWords, wots_sig: &[u8], path: &[u8]) -> Result<Vec<u8>, Error> {
    if which > 1 {
        return Err(Error::Invalid("a nonce has two keys, 0 and 1"));
    }
    check_slot(slot)?;
    if wots_sig.len() != wots::SIG_BYTES {
        return Err(Error::Invalid("a one-time signature is 1,176 bytes"));
    }
    if path.len() % PATH_LEVEL_BYTES != 0 || path.is_empty() || path.len() / PATH_LEVEL_BYTES > MAX_HEIGHT as usize {
        return Err(Error::Invalid("a path is 24 bytes a level, 1 to 40 levels"));
    }
    let mut d = Vec::with_capacity(TX_HEADER + wots_sig.len() + path.len());
    d.extend_from_slice(&word_u8(which));
    d.extend_from_slice(&word_u8(slot));
    d.extend_from_slice(&word_address(safe));
    for w in words {
        d.extend_from_slice(w);
    }
    d.extend_from_slice(wots_sig);
    d.extend_from_slice(path);
    Ok(d)
}

/// A message's signature: the slot's key signed [`message_digest`]; `msg_hash` is
/// keccak256(message), from which the owner computes the SafeMessage hash.
pub fn message_signature(slot: u8, safe: &[u8; 20], msg_hash: &[u8; 32], key_signature: &[u8]) -> Result<Vec<u8>, Error> {
    check_slot(slot)?;
    let mut d = Vec::with_capacity(4 * 32 + key_signature.len());
    d.extend_from_slice(&word_u8(KIND_MESSAGE));
    d.extend_from_slice(&word_u8(slot));
    d.extend_from_slice(&word_address(safe));
    d.extend_from_slice(msg_hash);
    d.extend_from_slice(key_signature);
    Ok(d)
}

/// The signature of a message the Safe approved on-chain (Safe.signedMessages)
pub fn approved_signature(safe: &[u8; 20], msg_hash: &[u8; 32]) -> Vec<u8> {
    let mut d = Vec::with_capacity(4 * 32);
    d.extend_from_slice(&word_u8(KIND_APPROVED));
    d.extend_from_slice(&[0u8; 32]);
    d.extend_from_slice(&word_address(safe));
    d.extend_from_slice(msg_hash);
    d
}

/// The parts of a transaction signature, as [`tx_signature`] lays them out
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TxSignature<'a> {
    pub which: u8,
    pub slot: u8,
    pub safe: [u8; 20],
    pub words: SafeTxWords,
    pub wots_sig: &'a [u8],
    pub path: &'a [u8],
}

impl TxSignature<'_> {
    pub fn height(&self) -> u32 {
        (self.path.len() / PATH_LEVEL_BYTES) as u32
    }

    pub fn nonce(&self) -> U256 {
        U256::from_be_bytes(self.words[9])
    }
}

/// A word holding a number below 256
fn small(w: &[u8]) -> Option<u8> {
    w[..31].iter().all(|&b| b == 0).then_some(w[31])
}

/// The parts of a transaction signature, or None if `data` isn't one of this owner's
pub fn parse_tx_signature(data: &[u8]) -> Option<TxSignature<'_>> {
    let rest = data.len().checked_sub(TX_HEADER + wots::SIG_BYTES)?;
    if rest == 0 || rest % PATH_LEVEL_BYTES != 0 || rest / PATH_LEVEL_BYTES > MAX_HEIGHT as usize {
        return None;
    }
    let which = small(&data[..32]).filter(|&w| w <= 1)?;
    let slot = small(&data[32..64]).filter(|s| (1..=SLOTS).contains(s))?;
    if data[64..76].iter().any(|&b| b != 0) {
        return None;
    }
    Some(TxSignature {
        which,
        slot,
        safe: data[76..96].try_into().unwrap(),
        words: core::array::from_fn(|i| data[96 + 32 * i..128 + 32 * i].try_into().unwrap()),
        wots_sig: &data[TX_HEADER..TX_HEADER + wots::SIG_BYTES],
        path: &data[TX_HEADER + wots::SIG_BYTES..],
    })
}

// --- signing ---

/// The owner's transaction signature for `tx`, from the one-time key the durable key log already
/// records for its hash (the log's slot is the nonce's key, `which` here). `slot` is the device
/// slot the tree is enrolled under.
pub fn sign_transaction(rec: &Recorded, tree: &wots::Tree, sk_seed: &[u8; 32], slot: u8, tx: &SafeTx) -> Result<Vec<u8>, Error> {
    let u = rec.key_use();
    if tx.hash(u.chain, &u.safe) != u.hash || tx.nonce != U256::from_u64(u.nonce) {
        return Err(Error::Invalid("the key log record is for another transaction"));
    }
    if key_index(u.nonce, u.start, u.slot, tree.height) != Some(u.key_index) {
        return Err(Error::Invalid("the key log record is for another tree"));
    }
    let (sig, path) = wots::sign_recorded(rec, tree, sk_seed, &wots::Prf::SIGNER)?;
    tx_signature(u.slot, slot, &u.safe, &tx.words(), &sig, &path)
}

/// The slot key's signature of [`tree_digest`], which enroll takes as it is. It counts against the
/// key's signature budget: a platform records it first.
pub fn sign_tree<K: Signer + ?Sized>(key: &K, at: &TreePlace, root: &wots::Value, height: u32) -> Result<Vec<u8>, Error> {
    stateless_sign(key, &tree_digest(at, root, height)?)
}

/// The owner's signature of a Safe message: `message` is what the Safe hashes (an app's bytes32
/// for isValidSignature(bytes32, bytes)). It counts against the key's signature budget.
#[allow(clippy::too_many_arguments)]
pub fn sign_message<K: Signer + ?Sized>(key: &K, chain: u64, owner: &[u8; 20], safe: &[u8; 20], slot: u8, setting: u32, message: &[u8]) -> Result<Vec<u8>, Error> {
    let smh = crate::safe::safe_message_hash(chain, safe, message);
    let sig = stateless_sign(key, &message_digest(chain, owner, safe, slot, setting, &smh)?)?;
    message_signature(slot, safe, &keccak256(message), &sig)
}

// --- calls ---

fn word_bool(b: bool) -> [u8; 32] {
    word_u64(b as u64)
}

/// ABI's tail of a `bytes`: its length, then the bytes padded to whole words
fn bytes_tail(out: &mut Vec<u8>, b: &[u8]) {
    out.extend_from_slice(&word_u64(b.len() as u64));
    out.extend_from_slice(b);
    out.resize(out.len() + (32 - b.len() % 32) % 32, 0);
}

fn padded(len: usize) -> usize {
    32 + len.div_ceil(32) * 32
}

/// setSlot(slot, verifier, key, signature): an admin operation, the admin key's signature of
/// [`crate::admin::digest`] for `Op::Set`. The empty key empties the slot.
pub fn set_slot_call(slot: u8, key: &KeyRef, signature: &[u8]) -> Result<Vec<u8>, Error> {
    check_slot(slot)?;
    key.check()?;
    let mut d = Vec::with_capacity(4 + 4 * 32 + padded(signature.len()));
    d.extend_from_slice(&SET_SLOT);
    d.extend_from_slice(&word_u8(slot));
    d.extend_from_slice(&word_address(&key.verifier));
    d.extend_from_slice(&key.key);
    d.extend_from_slice(&word_u64(4 * 32));
    bytes_tail(&mut d, signature);
    Ok(d)
}

/// update(verifier, key, reset, signature, newSignature): an admin operation. `new_signature` is
/// the new key's signature of the same digest, empty when the key stays.
pub fn update_call(key: &KeyRef, reset: bool, signature: &[u8], new_signature: &[u8]) -> Result<Vec<u8>, Error> {
    if key.is_none() {
        return Err(Error::Invalid("the admin key is never empty"));
    }
    key.check()?;
    let mut d = Vec::with_capacity(4 + 5 * 32 + padded(signature.len()) + padded(new_signature.len()));
    d.extend_from_slice(&UPDATE);
    d.extend_from_slice(&word_address(&key.verifier));
    d.extend_from_slice(&key.key);
    d.extend_from_slice(&word_bool(reset));
    d.extend_from_slice(&word_u64(5 * 32));
    d.extend_from_slice(&word_u64((5 * 32 + padded(signature.len())) as u64));
    bytes_tail(&mut d, signature);
    bytes_tail(&mut d, new_signature);
    Ok(d)
}

/// enroll(safe, slot, root, height, start, signature): the slot's key enrols a tree for a Safe,
/// its signature of [`tree_digest`].
pub fn enroll_call(at: &TreePlace, root: &wots::Value, height: u32, signature: &[u8]) -> Result<Vec<u8>, Error> {
    at.check()?;
    check_height(height)?;
    let mut d = Vec::with_capacity(4 + 6 * 32 + padded(signature.len()));
    d.extend_from_slice(&ENROLL);
    d.extend_from_slice(&word_address(&at.safe));
    d.extend_from_slice(&word_u8(at.slot));
    d.extend_from_slice(&root_word(root));
    d.extend_from_slice(&word_u64(height as u64));
    d.extend_from_slice(&word_u64(at.start));
    d.extend_from_slice(&word_u64(6 * 32));
    bytes_tail(&mut d, signature);
    Ok(d)
}

/// The data of a transaction to the deterministic deployment proxy that creates the owner whose
/// first admin key is `first`: the salt, then the 128 bytes of creation code.
pub fn create_owner_data(first: &KeyRef) -> Vec<u8> {
    let mut d = Vec::with_capacity(32 + crate::admin::OWNER_INIT_BYTES);
    d.extend_from_slice(&crate::admin::OWNER_SALT);
    d.extend_from_slice(&crate::admin::owner_init_code(first, &crate::admin::OWNER_CODE));
    d
}

// --- storage ---

/// The storage key of slot `slot`'s first word (its verifier and setting); its key is at the next.
pub fn slot_storage_key(slot: u8) -> Result<[u8; 32], Error> {
    check_slot(slot)?;
    Ok(word_u64(2 * slot as u64))
}

/// The storage key of the tree of (safe, slot): 2^255 + 2^8 * safe + slot
pub fn tree_storage_key(safe: &[u8; 20], slot: u8) -> Result<[u8; 32], Error> {
    check_slot(slot)?;
    let mut k = [0u8; 32];
    k[0] = 0x80;
    k[11..31].copy_from_slice(safe);
    k[31] = slot;
    Ok(k)
}

fn low24(w: &[u8; 32]) -> u32 {
    u32::from_be_bytes([0, w[29], w[30], w[31]])
}

fn high20(w: &[u8; 32]) -> [u8; 20] {
    w[..20].try_into().unwrap()
}

/// Words 0 and 1: the admin key and how many admin operations have been applied. A missing owner
/// reads as zero words, which give `None`.
pub fn admin_state(word0: &[u8; 32], word1: &[u8; 32]) -> Option<(KeyRef, u32)> {
    let key = KeyRef { verifier: high20(word0), key: *word1 };
    if key.verifier == [0; 20] {
        return None;
    }
    Some((key, low24(word0)))
}

/// A slot's two words: its key and its setting, or `None` when it is empty.
pub fn slot_state(word: &[u8; 32], key_word: &[u8; 32]) -> Option<(KeyRef, u32)> {
    let setting = low24(word);
    (setting != 0).then(|| (KeyRef { verifier: high20(word), key: *key_word }, setting))
}

/// An enrolled tree, as its storage word holds it
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TreeWord {
    pub root: wots::Value,
    pub setting: u32,
    pub start: u64,
    pub height: u32,
}

impl TreeWord {
    /// None for a word no enroll wrote (height 0)
    pub fn parse(w: &[u8; 32]) -> Option<TreeWord> {
        let height = w[31] as u32;
        if height == 0 {
            return None;
        }
        Some(TreeWord {
            root: w[..24].try_into().unwrap(),
            setting: u32::from_be_bytes([0, w[24], w[25], w[26]]),
            start: u32::from_be_bytes([w[27], w[28], w[29], w[30]]) as u64,
            height,
        })
    }

    /// Whether it counts for a slot now at `setting`
    pub fn counts_at(&self, setting: u32) -> bool {
        setting != 0 && self.setting == setting
    }

    /// The nonce after its last: a tree of height h covers 2^(h-1) nonces
    pub fn end(&self) -> u64 {
        self.start + (1u64 << (self.height - 1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hex::{decode, h20};
    use crate::keccak::keccak256;
    use crate::safe::{self, Operation, SafeTx};
    use crate::u256::U256;
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const OWNER: [u8; 20] = h20("9d43dD3A6D95051Ef60A487238E16609de191866");
    const SAFE: [u8; 20] = [0x22; 20];
    const CHAIN: u64 = 11155111;
    const ROOT: [u8; 24] = [0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef];

    #[test]
    fn domains_and_selectors() {
        assert_eq!(TREE_DOMAIN, keccak256(b"Winterlock.owner.tree.v1"));
        assert_eq!(MESSAGE_DOMAIN, keccak256(b"Winterlock.owner.message.v1"));
        assert_eq!(SEED_DOMAIN, keccak256(b"Winterlock.owner.tree-seed.v1"));
        assert_eq!(SET_SLOT, keccak256(b"setSlot(uint256,address,bytes32,bytes)")[..4]);
        assert_eq!(UPDATE, keccak256(b"update(address,bytes32,bool,bytes,bytes)")[..4]);
        assert_eq!(ENROLL, keccak256(b"enroll(address,uint256,bytes32,uint256,uint256,bytes)")[..4]);
    }

    /// AdminOwner.t.sol test_deviceVectors (owner-vectors b6c9a38): Spec.lean's definitions,
    /// evaluated in Lean
    #[test]
    fn the_proofs_vectors() {
        let at = TreePlace { chain: CHAIN, owner: OWNER, safe: SAFE, slot: 2, setting: 7, start: 5 };
        assert_eq!(tree_digest(&at, &ROOT, 4).unwrap(), h32("cb10659b5953914b093c5cfac1d9f3e73f68faec2a8b60edb72a058a444475f4"));
        assert_eq!(tree_seed(&at), decode("b7fdf0cf91c1526c1d7ca79765da65ed").unwrap()[..]);
        let m = [0xcd; 32];
        assert_eq!(message_digest(CHAIN, &OWNER, &SAFE, 1, 3, &m).unwrap(), h32("2dc568bfa4814851d52e1682347999365715191e66974a57ab4b9d2ed94ab20e"));
        // Safe's own hashes, as the owner computes them
        let t = SafeTx { to: [0x33; 20], value: U256::from(1_000_000_000_000_000u64), data: Vec::new(), operation: Operation::Call, safe_tx_gas: U256::ZERO, base_gas: U256::ZERO, gas_price: U256::ZERO, gas_token: [0; 20], refund_receiver: [0; 20], nonce: U256::from(6u64) };
        assert_eq!(t.hash(CHAIN, &SAFE), h32("87e5fc2e9b29bb2457de452c5eaf43caea7cc944b166cc2db4a63d635dd6867c"));
        let sm = safe::eip712(CHAIN, &SAFE, &keccak256_parts(&[&safe::SAFE_MSG_TYPEHASH, &m]));
        assert_eq!(sm, h32("af93009ae05f61fe9ad225d5455b37b13c2fcc001163c683d768335191639c3d"));
        // nonce 6, which 1, in the tree from 5: key 3
        assert_eq!(key_index(6, 5, 1, 4), Some(3));
    }

    #[test]
    fn trees_and_keys() {
        assert_eq!(key_index(5, 5, 0, 4), Some(0));
        assert_eq!(key_index(12, 5, 1, 4), Some(15));
        assert_eq!(key_index(13, 5, 0, 4), None);
        assert_eq!(key_index(4, 5, 0, 4), None);
        assert_eq!(key_index(5, 5, 2, 4), None);
        let ok = TreePlace { chain: CHAIN, owner: OWNER, safe: SAFE, slot: 1, setting: 1, start: 0 };
        assert!(tree_digest(&TreePlace { slot: 0, ..ok }, &ROOT, 4).is_err());
        assert!(tree_digest(&TreePlace { slot: 4, ..ok }, &ROOT, 4).is_err());
        assert!(tree_digest(&TreePlace { setting: 0, ..ok }, &ROOT, 4).is_err());
        assert!(tree_digest(&TreePlace { setting: 1 << 24, ..ok }, &ROOT, 4).is_err());
        assert!(tree_digest(&TreePlace { start: 1 << 32, ..ok }, &ROOT, 4).is_err());
        assert!(tree_digest(&ok, &ROOT, 0).is_err());
        assert!(tree_digest(&ok, &ROOT, 41).is_err());
    }

    #[test]
    fn signature_layouts() {
        let words: SafeTxWords = core::array::from_fn(|i| [i as u8 + 1; 32]);
        let sig = [7u8; wots::SIG_BYTES];
        let path = [9u8; 4 * PATH_LEVEL_BYTES];
        let d = tx_signature(1, 2, &SAFE, &words, &sig, &path).unwrap();
        assert_eq!(d.len(), TX_HEADER + 1176 + 96);
        assert_eq!(d[31], 1);
        assert_eq!(d[63], 2);
        assert_eq!(&d[76..96], &SAFE);
        assert_eq!(&d[96..128], &words[0]);
        assert_eq!(&d[TX_HEADER - 32..TX_HEADER], &words[9]);
        assert_eq!(&d[TX_HEADER..TX_HEADER + 1176], &sig[..]);
        assert!(tx_signature(2, 2, &SAFE, &words, &sig, &path).is_err());
        assert!(tx_signature(0, 2, &SAFE, &words, &sig[1..], &path).is_err());
        assert!(tx_signature(0, 2, &SAFE, &words, &sig, &path[1..]).is_err());
        assert!(tx_signature(0, 2, &SAFE, &words, &sig, &[]).is_err());

        let m = message_signature(3, &SAFE, &[5; 32], &[1, 2, 3]).unwrap();
        assert_eq!((m.len(), m[31], m[63], m[128]), (131, 2, 3, 1));
        let a = approved_signature(&SAFE, &[5; 32]);
        assert_eq!((a.len(), a[31], a[63]), (128, 3, 0));
        assert_eq!(&a[96..], &[5; 32]);
    }

    #[test]
    fn calls() {
        let k = KeyRef::f([0x42; 32]);
        let sig = [0xee; 4660];
        let c = set_slot_call(2, &k, &sig).unwrap();
        assert_eq!(&c[..4], &SET_SLOT);
        assert_eq!(c[4 + 31], 2);
        assert_eq!(&c[4 + 32 + 12..4 + 64], &crate::admin::VERIFIER_F);
        assert_eq!(&c[4 + 96..4 + 128], &word_u64(128));
        assert_eq!(&c[4 + 128..4 + 160], &word_u64(4660));
        assert_eq!((c.len() - 4) % 32, 0);
        assert_eq!(c.len(), 4 + 5 * 32 + 4672);
        assert!(set_slot_call(0, &k, &sig).is_err());
        assert!(set_slot_call(1, &KeyRef { verifier: [0; 20], key: [1; 32] }, &sig).is_err());
        assert!(set_slot_call(1, &KeyRef::NONE, &sig).is_ok());

        let u = update_call(&k, true, &sig, &sig).unwrap();
        assert_eq!(&u[..4], &UPDATE);
        assert_eq!(u[4 + 95], 1);
        assert_eq!(&u[4 + 96..4 + 128], &word_u64(160));
        assert_eq!(&u[4 + 128..4 + 160], &word_u64(160 + 32 + 4672));
        let keep = update_call(&k, false, &sig, &[]).unwrap();
        assert_eq!(keep.len(), 4 + 5 * 32 + 32 + 4672 + 32);
        assert!(update_call(&KeyRef::NONE, false, &sig, &[]).is_err());

        let at = TreePlace { chain: CHAIN, owner: OWNER, safe: SAFE, slot: 3, setting: 2, start: 9 };
        let e = enroll_call(&at, &ROOT, 10, &sig).unwrap();
        assert_eq!(&e[..4], &ENROLL);
        assert_eq!(&e[4 + 12..4 + 32], &SAFE);
        assert_eq!(e[4 + 63], 3);
        assert_eq!(&e[4 + 64..4 + 88], &ROOT);
        assert_eq!(&e[4 + 88..4 + 96], &[0; 8]);
        assert_eq!(e[4 + 127], 10);
        assert_eq!(e[4 + 159], 9);
        assert_eq!(&e[4 + 160..4 + 192], &word_u64(192));

        let o = create_owner_data(&k);
        assert_eq!(o.len(), 32 + 128);
        assert_eq!(&o[..32], &crate::admin::OWNER_SALT);
    }

    #[test]
    fn storage_words() {
        assert_eq!(slot_storage_key(3).unwrap(), word_u64(6));
        let t = tree_storage_key(&SAFE, 2).unwrap();
        assert_eq!(t[0], 0x80);
        assert_eq!(&t[1..11], &[0; 10]);
        assert_eq!(&t[11..31], &SAFE);
        assert_eq!(t[31], 2);

        let mut w0 = [0u8; 32];
        w0[..20].copy_from_slice(&crate::admin::VERIFIER_F);
        w0[31] = 5;
        assert_eq!(admin_state(&w0, &[0x11; 32]), Some((KeyRef::f([0x11; 32]), 5)));
        assert_eq!(admin_state(&[0; 32], &[0; 32]), None);

        let mut s = w0;
        s[29..32].copy_from_slice(&[0x01, 0x00, 0x02]);
        assert_eq!(slot_state(&s, &[0x22; 32]), Some((KeyRef::f([0x22; 32]), 0x010002)));
        assert_eq!(slot_state(&[0; 32], &[0; 32]), None);

        // root | setting 7 | start 5 | height 4, as enroll writes it
        let mut tw = [0u8; 32];
        tw[..24].copy_from_slice(&ROOT);
        tw[26] = 7;
        tw[30] = 5;
        tw[31] = 4;
        let p = TreeWord::parse(&tw).unwrap();
        assert_eq!(p, TreeWord { root: ROOT, setting: 7, start: 5, height: 4 });
        assert!(p.counts_at(7) && !p.counts_at(8) && !p.counts_at(0));
        assert_eq!(p.end(), 13);
        assert_eq!(TreeWord::parse(&[0; 32]), None);
    }
}
