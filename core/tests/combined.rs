//! The combined owner (CombinedOwner): its addresses from the pinned creation code, and its digests,
//! tree seed and owner addresses as the owner deployed on Sepolia computes them. Those answers came
//! from eth_call on 2026-12-07 to the owner of the trial's main key and to the factory, both on
//! WotsVerifierD6 v3 (docs/decisions.md, "2026-12-07: WotsVerifierD6 v3 under the combined owner"),
//! so they are the contract's own.

mod common;

#[cfg(target_arch = "wasm32")]
use wasm_bindgen_test::wasm_bindgen_test as test;

use common::*;
use winterlock_core::derive::{TreePlace, erc8499};
use winterlock_core::hex::{h20, h32};
use winterlock_core::keccak::keccak256;
use winterlock_core::stateless::KeyType;
use winterlock_core::{combined, leansphincs_f, owner, safe, wots};

const CHAIN: u64 = 11155111;
/// The owner of the trial's main key; the trial's Safe and the protocol trial's verifier of
/// leanVM's leanSPHINCS, from the first trial (2026-12-06), as inputs
const OWNER: [u8; 20] = h20("CdC9AAd9bA5997e979e97C9fef6C8dC1F7E87d0D");
const SAFE: [u8; 20] = h20("2C329ABA3982b5F717e99b29990cbB30304d52a1");
const PROTOCOL_VERIFIER: [u8; 20] = h20("ae98E4Dd5d1aDad296F4c8eE77Bd9cd53BD48BB6");
/// Its first main key, the trial's leanSphincs-f key "main"
const TRIAL_MAIN: [u8; 32] = h32("fcc7e5fc494dc3f6122bf4d88fd5e45b716fbf2752686708ef0a7124b552b789");
const K1: [u8; 32] = h32("0102030405060708090a0b0c0d0e0f10f1f2f3f4f5f6f7f8f9fafbfcfdfeff00");
const K2: [u8; 32] = h32("a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8b9babbbcbdbebfc0");
const CHECKER: [u8; 20] = h20("00000000000000000000000000000000000c0ffe");

/// The main key of ERC-8499's first test phrase under the leanSphincs-f key type
fn main_key() -> leansphincs_f::Key {
    erc8499::stateless_f_key(&erc8499::phrase_root(&[0; 32]).unwrap()).unwrap()
}

#[test]
fn domains() {
    for (domain, text) in [
        (combined::UPDATE_DOMAIN, "Winterlock.combined-owner.update.v1"),
        (combined::DEVICE_DOMAIN, "Winterlock.combined-owner.device.v1"),
        (combined::REVOCATION_DOMAIN, "Winterlock.combined-owner.revocation.v1"),
        (combined::CERTIFICATE_DOMAIN, "Winterlock.combined-owner.certificate.v1"),
        (combined::MESSAGE_DOMAIN, "Winterlock.combined-owner.message.v1"),
        (combined::TREE_SEED_DOMAIN, "Winterlock.combined-owner.tree-seed.v1"),
        (combined::WOTS_VERIFIER_D6_SALT, "Winterlock.wots-verifier-d6.v3"),
        (combined::ADAPTER_SALT, "Winterlock.stateless-verifier-adapter.v1"),
        (combined::IMPLEMENTATION_SALT, "Winterlock.combined-owner.implementation.v1"),
        (combined::FACTORY_SALT, "Winterlock.combined-owner.factory.v1"),
    ] {
        assert_eq!(domain, keccak256(text.as_bytes()), "{text}");
    }
}

/// The pinned addresses, derived from the pinned creation code: the D6 WOTS verifier, the adapter of
/// the leanSphincs-f verifier, the implementation for parameter set D6 and that verifier, and its
/// factory.
#[test]
fn contracts() {
    let c = load(CONTRACTS);
    let code = |name: &str| bytes(&c[name]["creation_code"]);
    assert_eq!(combined::wots_verifier_d6_address(&code("WotsVerifierD6")), combined::WOTS_VERIFIER_D6);
    assert_ne!(combined::WOTS_VERIFIER_D6, owner::WOTS_VERIFIER);
    assert_eq!(combined::adapter_address(&code("StatelessVerifierAdapter"), &owner::VERIFIER_F), combined::ADAPTER_F);
    let wots_verifier = combined::WOTS_VERIFIER_D6;
    let implementation = combined::implementation_address(&code("CombinedOwner"), wots::PARAMS, &wots_verifier);
    assert_eq!(implementation, combined::IMPLEMENTATION);
    assert_eq!(combined::factory_address(&code("CombinedOwnerFactory"), &implementation), combined::FACTORY);
    // the implementation's PARAMS() on Sepolia
    assert_eq!(wots::PARAMS, 1_851_130_905_624);
}

/// Owner addresses and the proxy's code, as the factory and the chain have them.
#[test]
fn owners() {
    assert_eq!(combined::owner_address(&combined::ADAPTER_F, &TRIAL_MAIN).unwrap(), OWNER);
    assert_eq!(combined::owner_address_f(&TRIAL_MAIN).unwrap(), OWNER);
    assert_eq!(combined::owner_address(&combined::ADAPTER_F, &K2).unwrap(), h20("a6472b5D5e05106F48c6a09A6195E6Fb25234104"));
    // eth_getCode of the owner
    let code = bytes(&serde_json::Value::String(
        "0x363d3d373d3d3d363d73cd9685c872d2a9bbb66d45177504f0e7f4da11065af43d82803e903d91602b57fd5bf3dba932c1d13f052770414c47d6d6c35a2348529ffcc7e5fc494dc3f6122bf4d88fd5e45b716fbf2752686708ef0a7124b552b789".into(),
    ));
    assert_eq!(code, combined::proxy_runtime(&combined::IMPLEMENTATION, &combined::ADAPTER_F, &TRIAL_MAIN));
    assert_eq!(combined::first_main_key_of(&OWNER, &code), Some((combined::ADAPTER_F, TRIAL_MAIN)));
    assert_eq!(combined::first_main_key_of(&SAFE, &code), None, "another address");
    assert_eq!(combined::first_main_key_of(&OWNER, &code[..96]), None);
    // the same key's v2 owner is another owner
    assert_ne!(owner::owner_address_of(KeyType::LeanSphincsF, &TRIAL_MAIN).unwrap(), OWNER);
    assert!(combined::owner_address(&[0; 20], &K1).is_err());
    assert!(combined::owner_address_f(&h32("0000000000000000000000000000000001020304050607080910111213141516")).is_err());
}

/// Each digest as the owner on Sepolia answers it.
#[test]
fn digests() {
    assert_eq!(
        combined::update_digest(CHAIN, &OWNER, 3, &PROTOCOL_VERIFIER, &K1, &CHECKER, true),
        h32("bb3aa4f962cf777255fafc285bd65e9e743d19af92735a80e9a537e52cd7ba42")
    );
    assert_eq!(
        combined::update_digest(CHAIN, &OWNER, 0, &combined::ADAPTER_F, &K1, &[0; 20], false),
        h32("d67698a7f481ad60666d113c0116486ade8a3d8a1b87be5fe6ca137e6bbe4d1c")
    );
    assert_eq!(
        combined::device_digest(CHAIN, &OWNER, 2, 1, 3, &combined::ADAPTER_F, &K2),
        h32("8aadfa6d4b6dd63aaf3a9082b76746fc4afdc8655385b33b8d92f1445a0930d0")
    );
    assert_eq!(combined::revocation_digest(CHAIN, &OWNER, 2, 1, 3), h32("e968ec582354ea73f357ea83c45e9a1896ccee7cc88d56c301b2e60f5829fb2f"));
    let root: wots::Value = h32("0d0d0d0d0d0d0d0d0e0e0e0e0e0e0e0e0f0f0f0f0f0f0f0f0000000000000000")[..24].try_into().unwrap();
    assert_eq!(
        combined::certificate_digest(CHAIN, &OWNER, &SAFE, 2, 3, &root, 10, 5),
        h32("800b467905bf891e71e8cf4c316561370e7f8855761685068c34bee5f0e669f2")
    );
    assert_eq!(
        combined::message_digest(CHAIN, &OWNER, &SAFE, 1, 3, &[0x42; 32]),
        h32("59706339d6161fa1146ee169ceb78c4a5a3cce6a442df2f08426b16acc3ee5d7")
    );
    let at = TreePlace { chain: CHAIN, owner: OWNER, safe: SAFE, device: 1, generation: 3, start: 5 };
    // treeSeed returns the first 16 bytes as a uint128
    assert_eq!(u128::from_be_bytes(combined::tree_seed(&at)), 267_501_873_557_086_674_113_415_407_474_151_947_419);
    assert_eq!(combined::tree_seed(&at)[..], combined::tree_place_digest(&at)[..16]);
    // another domain than v2's for the same place
    assert_ne!(combined::tree_place_digest(&at), owner::tree_place_digest(CHAIN, &OWNER, &SAFE, 1, 3, 5));
}

/// Keys sign as the owner takes it, [0x01][signature], and messages carry that after their header:
/// 4,715 bytes with a leanSphincs-f key, so 4,812 as a confirmation in Safe's Transaction Service,
/// under its 5,000-byte cap.
#[test]
fn signatures() {
    let k = main_key();
    let key = k.public_key();
    let o = combined::owner_address_f(&key).unwrap();
    assert_eq!(combined::MESSAGE_LEN_F, 4715);
    assert_eq!(65 + 32 + combined::MESSAGE_LEN_F, 4812);

    let cert = combined::certify_device(&k, CHAIN, &o, 0, 1, 1, &combined::ADAPTER_F, &K2).unwrap();
    assert_eq!(cert[0], combined::KEY_SIGNATURE);
    assert_eq!(cert.len(), 1 + KeyType::LeanSphincsF.sig_bytes());
    let d = combined::device_digest(CHAIN, &o, 0, 1, 1, &combined::ADAPTER_F, &K2);
    assert!(KeyType::LeanSphincsF.verify(&key, &d, &cert[1..]));
    // the main key's generation is in what it signs
    assert!(!KeyType::LeanSphincsF.verify(&key, &combined::device_digest(CHAIN, &o, 1, 1, 1, &combined::ADAPTER_F, &K2), &cert[1..]));
    assert!(combined::certify_device(&k, CHAIN, &o, 0, 0, 1, &combined::ADAPTER_F, &K2).is_err(), "device 0 is the main key");
    assert!(combined::certify_device(&k, CHAIN, &o, 0, 4, 1, &combined::ADAPTER_F, &K2).is_err());
    assert!(combined::certify_device(&k, CHAIN, &o, 0, 1, 1, &[0; 20], &K2).is_err(), "a verifier");

    assert!(combined::key_signature_valid(&key, &d, &cert));
    assert!(!combined::key_signature_valid(&key, &d, &cert[1..]), "the kind byte");
    assert!(!combined::key_signature_valid(&K2, &d, &cert), "another key");
    let mut claim = cert.clone();
    claim[0] = combined::KEY_CLAIM;
    assert!(!combined::key_signature_valid(&key, &d, &claim));
    let rev = combined::revoke_device(&k, CHAIN, &o, 0, 1, 1).unwrap();
    assert!(KeyType::LeanSphincsF.verify(&key, &combined::revocation_digest(CHAIN, &o, 0, 1, 1), &rev[1..]));
    assert!(combined::revoke_device(&k, CHAIN, &o, 0, 0, 0).is_err());

    let up = combined::sign_update(&k, CHAIN, &o, 0, &PROTOCOL_VERIFIER, &K1, &[0; 20], false).unwrap();
    assert!(KeyType::LeanSphincsF.verify(&key, &combined::update_digest(CHAIN, &o, 0, &PROTOCOL_VERIFIER, &K1, &[0; 20], false), &up[1..]));

    let root = [7u8; 24];
    let tc = combined::certify_tree(&k, CHAIN, &o, &SAFE, 0, 0, &root, 10, 0).unwrap();
    assert!(KeyType::LeanSphincsF.verify(&key, &combined::certificate_digest(CHAIN, &o, &SAFE, 0, 0, &root, 10, 0), &tc[1..]));

    let message = keccak256(b"an app's hash");
    let data = combined::sign_message(&k, CHAIN, &o, &SAFE, 0, 0, &message).unwrap();
    assert_eq!(data.len(), combined::MESSAGE_LEN_F);
    let m = combined::parse_message_signature_data(&data).unwrap();
    assert_eq!((m.device, m.safe, m.msg_hash), (0, SAFE, safe::message_hash(&message)));
    let smh = safe::safe_message_hash(CHAIN, &SAFE, &message);
    assert!(KeyType::LeanSphincsF.verify(&key, &combined::message_digest(CHAIN, &o, &SAFE, 0, 0, &smh), m.stateless_sig().unwrap()));
    // v2's layout (no key-signature byte) isn't this owner's
    let v2 = owner::sign_message(&k, CHAIN, &o, &SAFE, 0, 0, &message).unwrap();
    assert!(combined::parse_message_signature_data(&v2).is_none());
    // the main key's claim, which only device 0 may make
    let mut claim = data[..owner::PREFIX + 32].to_vec();
    claim.push(combined::KEY_CLAIM);
    let c = combined::parse_message_signature_data(&claim).unwrap();
    assert_eq!((c.key_signature, c.stateless_sig()), (&[combined::KEY_CLAIM][..], None));
    claim[1] = 1;
    assert!(combined::parse_message_signature_data(&claim).is_none());
}

/// A combined owner's tree: its seed and its ERC-8499 context come from the combined owner's place
/// digest, and its secret seed from the context given.
#[test]
fn trees() {
    let at = TreePlace { chain: CHAIN, owner: OWNER, safe: SAFE, device: 0, generation: 0, start: 0 };
    let root = erc8499::phrase_root(&[0; 32]).unwrap();
    let salt = [9u8; 32];
    let sk = erc8499::tree_secret_seed_in(&root, &combined::tree_place_digest(&at), 4, &salt).unwrap();
    // the v2 place gives another secret for the same inputs
    assert_ne!(sk, erc8499::tree_secret_seed(&root, &at, 4, &salt).unwrap());
    assert_eq!(erc8499::tree_secret_seed_in(&root, &erc8499::tree_context(&at), 4, &salt).unwrap(), erc8499::tree_secret_seed(&root, &at, 4, &salt).unwrap());
    let tree = wots::Tree::create(&combined::tree_seed(&at), &sk, 4, &wots::Prf::SIGNER).unwrap();
    assert_eq!(tree.seed, combined::tree_seed(&at));
}
