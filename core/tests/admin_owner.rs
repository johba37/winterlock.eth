//! AdminOwner's device side end to end: a slot key's tree for a Safe, a transaction signed from
//! the key log, the tree's enrolment and a message, each checked the way the owner checks it (the
//! one-time signature back to the enrolled root, the slot key's signature through its key type).

mod common;

#[cfg(target_arch = "wasm32")]
use wasm_bindgen_test::wasm_bindgen_test as test;

use winterlock_core::admin_owner::{self as ao, TreePlace};
use winterlock_core::derive::erc8499;
use winterlock_core::hex::h20;
use winterlock_core::keccak::keccak256;
use winterlock_core::keylog::{self, MemoryLog, TreeRef};
use winterlock_core::safe::{self, Operation, SafeTx};
use winterlock_core::stateless::KeyType;
use winterlock_core::u256::U256;
use winterlock_core::{leansphincs_f, wots};

const CHAIN: u64 = 11155111;
const OWNER: [u8; 20] = h20("9d43dD3A6D95051Ef60A487238E16609de191866");
const SAFE: [u8; 20] = [0x22; 20];

/// A device's key: the leanSphincs-f key of ERC-8499's first test phrase
fn device_key() -> leansphincs_f::Key {
    erc8499::stateless_f_key(&erc8499::phrase_root(&[0; 32]).unwrap()).unwrap()
}

fn transfer(nonce: u64) -> SafeTx {
    SafeTx {
        to: [0x33; 20],
        value: U256::from_u64(1_000_000_000_000_000),
        data: Vec::new(),
        operation: Operation::Call,
        safe_tx_gas: U256::ZERO,
        base_gas: U256::ZERO,
        gas_price: U256::ZERO,
        gas_token: [0; 20],
        refund_receiver: [0; 20],
        nonce: U256::from_u64(nonce),
    }
}

/// The tree of slot 2 at setting 7 from nonce 5, 4 high (8 nonces), from the phrase's root
fn tree(at: &TreePlace) -> ([u8; 32], wots::Tree) {
    let root = erc8499::phrase_root(&[0; 32]).unwrap();
    let sk = erc8499::tree_secret_seed_in(&root, &ao::tree_place_digest(at), 4, &[9; 32]).unwrap();
    let t = wots::Tree::create(&ao::tree_seed(at), &sk, 4, &wots::Prf::SIGNER).unwrap();
    (sk, t)
}

#[test]
fn transactions() {
    let at = TreePlace { chain: CHAIN, owner: OWNER, safe: SAFE, slot: 2, setting: 7, start: 5 };
    let (sk, t) = tree(&at);
    let tref = TreeRef { chain: CHAIN, safe: SAFE, root: t.root, start: 5, height: 4 };
    let mut log = MemoryLog::default();

    let tx = transfer(6);
    let hash = tx.hash(CHAIN, &SAFE);
    let rec = keylog::record(&mut log, &tref, 6, &hash).unwrap();
    let data = ao::sign_transaction(&rec, &t, &sk, 2, &tx).unwrap();
    assert_eq!(data.len(), ao::TX_HEADER + wots::SIG_BYTES + 4 * ao::PATH_LEVEL_BYTES);

    // what the owner reads: which, slot, Safe, the SafeTx; the key the nonce picks gives the root
    let s = ao::parse_tx_signature(&data).unwrap();
    assert_eq!((s.which, s.slot, s.safe, s.height(), s.nonce()), (0, 2, SAFE, 4, U256::from_u64(6)));
    assert_eq!(safe::hash_of_words(CHAIN, &SAFE, &s.words), hash);
    let k = ao::key_index(6, 5, s.which, 4).unwrap();
    assert_eq!(k, 2);
    assert_eq!(wots::verify_root(&ao::tree_seed(&at), k, &hash, s.wots_sig, s.path), Some(t.root));
    // another place's seed doesn't give the root
    let other = TreePlace { setting: 8, ..at };
    assert_ne!(wots::verify_root(&ao::tree_seed(&other), k, &hash, s.wots_sig, s.path), Some(t.root));

    // a second transaction at the same nonce takes its other key
    let tx2 = SafeTx { value: U256::from_u64(2), ..transfer(6) };
    let h2 = tx2.hash(CHAIN, &SAFE);
    let rec2 = keylog::record(&mut log, &tref, 6, &h2).unwrap();
    let d2 = ao::sign_transaction(&rec2, &t, &sk, 2, &tx2).unwrap();
    let s2 = ao::parse_tx_signature(&d2).unwrap();
    assert_eq!(s2.which, 1);
    assert_eq!(wots::verify_root(&ao::tree_seed(&at), 3, &h2, s2.wots_sig, s2.path), Some(t.root));
    // and a third is refused: a nonce has two keys
    let tx3 = SafeTx { value: U256::from_u64(3), ..transfer(6) };
    assert!(keylog::record(&mut log, &tref, 6, &tx3.hash(CHAIN, &SAFE)).is_err());
    // a record is for its own transaction
    assert!(ao::sign_transaction(&rec, &t, &sk, 2, &tx2).is_err());

    // not this owner's layout
    assert!(ao::parse_tx_signature(&data[..data.len() - 1]).is_none());
    let mut bad = data.clone();
    bad[63] = 4;
    assert!(ao::parse_tx_signature(&bad).is_none());
    let mut bad = data.clone();
    bad[31] = 2;
    assert!(ao::parse_tx_signature(&bad).is_none());
    let mut bad = data.clone();
    bad[64] = 1;
    assert!(ao::parse_tx_signature(&bad).is_none());
}

#[test]
fn enrolment_and_messages() {
    let k = device_key();
    let key = k.public_key();
    let at = TreePlace { chain: CHAIN, owner: OWNER, safe: SAFE, slot: 1, setting: 3, start: 0 };
    let (_, t) = tree(&at);

    let sig = ao::sign_tree(&k, &at, &t.root, 4).unwrap();
    assert_eq!(sig.len(), KeyType::LeanSphincsF.sig_bytes());
    assert!(KeyType::LeanSphincsF.verify(&key, &ao::tree_digest(&at, &t.root, 4).unwrap(), &sig));
    // the setting is in what it signs
    assert!(!KeyType::LeanSphincsF.verify(&key, &ao::tree_digest(&TreePlace { setting: 4, ..at }, &t.root, 4).unwrap(), &sig));
    let call = ao::enroll_call(&at, &t.root, 4, &sig).unwrap();
    assert_eq!(&call[call.len() - sig.len().div_ceil(32) * 32..][..sig.len()], &sig[..]);

    let message = keccak256(b"an app's hash");
    let data = ao::sign_message(&k, CHAIN, &OWNER, &SAFE, 1, 3, &message).unwrap();
    assert_eq!(data.len(), 128 + KeyType::LeanSphincsF.sig_bytes());
    assert_eq!(&data[96..128], &safe::message_hash(&message));
    let smh = safe::safe_message_hash(CHAIN, &SAFE, &message);
    assert!(KeyType::LeanSphincsF.verify(&key, &ao::message_digest(CHAIN, &OWNER, &SAFE, 1, 3, &smh).unwrap(), &data[128..]));
    assert!(ao::sign_message(&k, CHAIN, &OWNER, &SAFE, 1, 0, &message).is_err(), "an empty slot signs nothing");
}
