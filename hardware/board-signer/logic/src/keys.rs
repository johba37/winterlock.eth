//! Every key the board derives from its seed comes from here, and only here, so the derivation
//! can change in one place (docs/notes/signer-app.md, "Security": "the derivation sits in one
//! place"). Since 2026-11-14 it is ERC-8499, through the core's `derive::erc8499`, as the app
//! derives its keys (decisions.md, D15):
//!
//! ```text
//!   seed             keccak256(abi.encode("winterlock.board.seed.v1", board random, app random))
//!                    at setup; or the 24 words' entropy at a recovery
//!   phrase           the seed's 24 BIP-39 words (core::phrase)
//!   root             HKDF-Extract("HBKD/v1", BIP-39 seed of the 24 words, no passphrase): made
//!                    at setup, recovery and unlock (PBKDF2, 2,048 rounds), kept for the session
//!   member key       leanSphincs-f-keccak, b = 13: the root's stateless key of type
//!                    winterlock.eth/leanSPHINCS-f-keccak/b13, account 0; the combined owner's main
//!                    key (CombinedOwner), its 1,024 nodes of level 3 kept
//!   tree secret seed the root's stateful key of type winterlock.eth/wots-d6-keccak/tree-h<height>;
//!                    context: the digest of the tree's place (chain, owner, Safe, device 0,
//!                    generation, start) under the combined owner's tree-seed domain, instance: the
//!                    tree's random salt
//!   gas key          the root's application secret "winterlock.eth/gas"
//! ```
//!
//! The board is the member's only device, device 0, so its trees come from the phrase's root.
//!
//! Since 0.1.3 (2026-11-27) the key types start with Winterlock's name, as ERC-8499 now requires;
//! before, they were `leanSphincs-keccak/wambsgans-keccak/b10` and
//! `winterlock-wots-d6-keccak/tree-h<height>`, so the same seed gave another member key, owner and
//! trees. A board set up before shows that once its PIN is in (board.rs, `EARLIER_KEYS`) and signs
//! nothing until it is erased; recovering from its 24 words then gives it this firmware's keys.
//!
//! Since 0.1.5 (2026-12-06) the member key is of the key type leanSphincs-f and the owner is the
//! combined owner; 0.1.4 made a leanSphincs member key for WinterlockOwner v2. Such a board shows
//! "Older firmware" too, and recovering from its 24 words gives it this firmware's key and owner.
//!
//! Since 0.1.6 (2026-12-07) the combined owner checks one-time signatures with WotsVerifierD6, so
//! its implementation, its factory and every owner address moved: the same seed gives 0.1.5's
//! member key, with another owner and so other trees. A board set up by 0.1.5 shows "Older
//! firmware" as well; erased and recovered from its 24 words it gets the new owner.
//!
//! Since 0.1.7 (2026-12-07) the combined owner is built on WotsVerifierD6's third version (v3), the
//! verifier bytes that the machine-checked proof in formal/wots-evm is about, so its implementation,
//! its factory and every owner address moved again: the same seed gives the same member key as
//! 0.1.5 and 0.1.6, with another owner. A board set up by either shows "Older firmware" and is
//! recovered the same way. 0.1.6 ran only in tests and was never released.
//!
//! Since 0.1.8 (2026-12-08) the member key's verifier is LeanSphincsFVerifier, whose bytes
//! formal/lsf-evm is about, instead of StatelessVerifierAdapter in front of LeanSphincsFAsm. The
//! owner's proxy holds the first main key's verifier, so every owner address moved once more (the
//! implementation and the factory didn't), and so did the trees; the member key stays. A board set
//! up by 0.1.7 or older shows "Older firmware" and is recovered the same way. 0.1.7 ran only in
//! tests and was never released.
//!
//! Since 0.2.0 (2026-12-08) a board can instead be set up as the admin device of AdminOwner
//! (contracts/src/safe/AdminOwner.sol; the core's `admin`), with 12 words:
//!
//! ```text
//!   seed             the first 16 bytes of the mixed seed at setup; or the 12 words' entropy
//!   phrase           the seed's 12 BIP-39 words (core::phrase, to_phrase_12)
//!   root             HKDF-Extract("HBKD/v1", BIP-39 seed of the 12 words, no passphrase)
//!   admin key        the root's leanSphincs-f key, made as the member key is made from its root
//!                    (the same key type, b = 13, account 0): the core's admin::admin_key(seed)
//!   owner            admin::owner_address of the admin key: AdminOwner's address for it, which
//!                    moves while AdminOwner's bytes do (admin::OWNER_CODE)
//! ```
//!
//! An admin device has no key trees and no gas key: it signs admin operations only.
//!
//! The PIN's check value is here too, since it is the only other hash of a secret the board keeps.

use winterlock_core::abi::label_hash;
use winterlock_core::derive::{self, TreePlace, erc8499};
use winterlock_core::{Error, admin, combined, leansphincs_f, phrase};

/// A root: 64 bytes.
pub type Root = erc8499::Root;

pub const SEED_LABEL: &[u8] = b"winterlock.board.seed.v1";
pub const PIN_LABEL: &[u8] = b"winterlock.board.pin.v1";
/// The member key's kept-subtree height, and the level of its nodes the board keeps.
pub const MEMBER_B: u32 = derive::STATELESS_F_B;
pub const MEMBER_LEVEL: u32 = leansphincs_f::DEFAULT_KEPT_LEVEL;
/// The member key's kept nodes: 1,024, 16 bytes each.
pub const MEMBER_NODES: usize = 1 << (MEMBER_B - MEMBER_LEVEL);

/// The seed of a new board: the board's randomness hashed with the app's, so neither side alone
/// sets it.
pub fn mix_seed(board: &[u8; 32], app: &[u8; 32]) -> [u8; 32] {
    label_hash(SEED_LABEL, &[*board, *app])
}

/// The seed's 24 words, as indices into the BIP-39 English list.
pub fn phrase_indices(seed: &[u8; 32]) -> [u16; phrase::WORDS] {
    let words = phrase::to_phrase(seed);
    core::array::from_fn(|i| phrase::index_of(words[i]).expect("a word of the list"))
}

/// The seed 24 words encode, if their checksum matches.
pub fn seed_of_indices(ix: &[u16; phrase::WORDS]) -> Result<[u8; 32], phrase::PhraseError> {
    let list = phrase::wordlist();
    let words: [&str; phrase::WORDS] = core::array::from_fn(|i| list[ix[i] as usize]);
    phrase::from_words(&words)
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
/// ([`member_key`]) is the admin key.
pub fn admin_root(seed: &[u8; 16]) -> Result<Root, Error> {
    erc8499::phrase_root_12(seed)
}

/// The owner an admin key is the first admin key of.
pub fn admin_owner(key: &[u8; 32]) -> Result<[u8; 20], Error> {
    admin::owner_address(&admin::KeyRef::f(*key))
}

/// The seed's root: PBKDF2 over its 24 words, then HKDF-Extract.
pub fn root(seed: &[u8; 32]) -> Result<Root, Error> {
    erc8499::phrase_root(seed)
}

/// What the member key's (or the admin key's) kept nodes are made from: the leanSphincs-f plan of the root's stateless
/// key.
pub fn member_plan(root: &Root) -> (leansphincs_f::Plan, [u8; 32]) {
    let ks = erc8499::stateless_f_key_seed(root).expect("the key type and its length are constants");
    (leansphincs_f::plan(&ks, MEMBER_B, MEMBER_LEVEL).expect("b = 13, level 3"), ks)
}

/// The member key from its kept nodes (made at setup, or read from flash).
pub fn member_key(root: &Root, nodes: alloc::vec::Vec<leansphincs_f::Node>) -> Result<leansphincs_f::Key, Error> {
    let mut ks = erc8499::stateless_f_key_seed(root)?;
    let key = leansphincs_f::Key::from_nodes(&ks, MEMBER_B, MEMBER_LEVEL, nodes);
    ks.fill(0);
    key
}

/// A key tree's secret seed.
pub fn tree_secret(root: &Root, at: &TreePlace, height: u8, salt: &[u8; 32]) -> Result<[u8; 32], Error> {
    erc8499::tree_secret_seed_in(root, &combined::tree_place_digest(at), height as u32, salt)
}

/// The gas account's private key.
pub fn gas_key(root: &Root) -> Result<[u8; 32], Error> {
    erc8499::gas_key(root)
}

/// The PIN's check value: keccak256(abi.encode("winterlock.board.pin.v1", salt, pin)), the PIN
/// as a word of its digit count and its digits (1 to 8 of them, each 0 to 9).
pub fn pin_check(salt: &[u8; 32], digits: &[u8]) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[0] = digits.len() as u8;
    w[1..1 + digits.len()].copy_from_slice(digits);
    label_hash(PIN_LABEL, &[*salt, w])
}
