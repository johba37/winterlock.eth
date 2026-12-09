//! Every key the board derives from its seed comes from here, and only here, so the derivation
//! can change in one place (docs/notes/signer-app.md, "Security": "the derivation sits in one
//! place"). It is ERC-8499, through the core's `derive::erc8499`, as the app derives its keys
//! (decisions.md, D15). The board is the admin device of AdminOwner (contracts/src/safe/AdminOwner.sol;
//! the core's `admin`), with 12 words:
//!
//! ```text
//!   seed             the first 16 bytes of keccak256(abi.encode("winterlock.board.seed.v1", board
//!                    random, app random)) at setup; or the 12 words' entropy at a recovery
//!   phrase           the seed's 12 BIP-39 words (core::phrase, to_phrase_12)
//!   root             HKDF-Extract("HBKD/v1", BIP-39 seed of the 12 words, no passphrase): made at
//!                    setup, recovery and unlock (PBKDF2, 2,048 rounds)
//!   admin key        the root's stateless key of type winterlock.eth/leanSPHINCS-f-keccak/b13,
//!                    account 0 (leanSphincs-f, b = 13): the core's admin::admin_key(seed), its 1,024
//!                    nodes of level 3 kept
//!   owner            admin::owner_address of the admin key: AdminOwner's address for it, which
//!                    moves while AdminOwner's bytes do (admin::OWNER_CODE)
//! ```
//!
//! Up to 0.2.0 a board could instead be a member's signer for the combined owner: 24 words, a
//! member key of the same key type, key trees and a gas key. That role is gone; a board set up so
//! shows "Earlier setup" and signs nothing (board.rs, `EARLIER_MEMBER`). Its code is at the tag
//! `board-v0.2.0`.
//!
//! The PIN's check value is here too, since it is the only other hash of a secret the board keeps.

use winterlock_core::abi::label_hash;
use winterlock_core::derive::{self, erc8499};
use winterlock_core::{Error, admin, leansphincs_f, phrase};

/// A root: 64 bytes.
pub type Root = erc8499::Root;

pub const SEED_LABEL: &[u8] = b"winterlock.board.seed.v1";
pub const PIN_LABEL: &[u8] = b"winterlock.board.pin.v1";
/// The admin key's kept-subtree height, and the level of its nodes the board keeps.
pub const KEY_B: u32 = derive::STATELESS_F_B;
pub const KEY_LEVEL: u32 = leansphincs_f::DEFAULT_KEPT_LEVEL;
/// The admin key's kept nodes: 1,024, 16 bytes each.
pub const KEY_NODES: usize = 1 << (KEY_B - KEY_LEVEL);

/// The seed of a new board: the board's randomness hashed with the app's, so neither side alone
/// sets it.
pub fn mix_seed(board: &[u8; 32], app: &[u8; 32]) -> [u8; 32] {
    label_hash(SEED_LABEL, &[*board, *app])
}

/// An admin device's seed: the first 16 bytes of the 32 it was made or kept as.
pub fn admin_seed(seed: &[u8; 32]) -> [u8; 16] {
    seed[..16].try_into().unwrap()
}

/// An admin seed's 12 words, as indices into the BIP-39 English list.
pub fn phrase_indices_12(seed: &[u8; 16]) -> [u16; phrase::WORDS_12] {
    let words = phrase::to_phrase_12(seed);
    core::array::from_fn(|i| phrase::index_of(words[i]).expect("a word of the list"))
}

/// The seed 12 words encode, if their checksum matches.
pub fn seed_of_indices_12(ix: &[u16; phrase::WORDS_12]) -> Result<[u8; 16], phrase::PhraseError> {
    let list = phrase::wordlist();
    let words: [&str; phrase::WORDS_12] = core::array::from_fn(|i| list[ix[i] as usize]);
    phrase::from_words_12(&words)
}

/// An admin seed's root: PBKDF2 over its 12 words, then HKDF-Extract. Its stateless key
/// ([`key_from_nodes`]) is the admin key.
pub fn admin_root(seed: &[u8; 16]) -> Result<Root, Error> {
    erc8499::phrase_root_12(seed)
}

/// The owner an admin key is the first admin key of.
pub fn admin_owner(key: &[u8; 32]) -> Result<[u8; 20], Error> {
    admin::owner_address(&admin::KeyRef::f(*key))
}

/// What the admin key's kept nodes are made from: the leanSphincs-f plan of the root's stateless
/// key.
pub fn key_plan(root: &Root) -> (leansphincs_f::Plan, [u8; 32]) {
    let ks = erc8499::stateless_f_key_seed(root).expect("the key type and its length are constants");
    (leansphincs_f::plan(&ks, KEY_B, KEY_LEVEL).expect("b = 13, level 3"), ks)
}

/// The admin key from its kept nodes (made at setup, or read from flash).
pub fn key_from_nodes(root: &Root, nodes: alloc::vec::Vec<leansphincs_f::Node>) -> Result<leansphincs_f::Key, Error> {
    let mut ks = erc8499::stateless_f_key_seed(root)?;
    let key = leansphincs_f::Key::from_nodes(&ks, KEY_B, KEY_LEVEL, nodes);
    ks.fill(0);
    key
}

/// The PIN's check value: keccak256(abi.encode("winterlock.board.pin.v1", salt, pin)), the PIN
/// as a word of its digit count and its digits (1 to 8 of them, each 0 to 9).
pub fn pin_check(salt: &[u8; 32], digits: &[u8]) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[0] = digits.len() as u8;
    w[1..1 + digits.len()].copy_from_slice(digits);
    label_hash(PIN_LABEL, &[*salt, w])
}
