//! The owners of the second key type, leanSphincs-f (D16): WinterlockOwner's digests and layouts
//! signed with a leanSphincs-f key, its own implementation's addresses, and the standard owner.
//! The contracts check the same bytes (contracts/test/OwnerFCore.t.sol, from
//! `cargo run --release --example owner_f_fixture`).

#[cfg(target_arch = "wasm32")]
use wasm_bindgen_test::wasm_bindgen_test as test;
use winterlock_core::derive::erc8499;
use winterlock_core::hex::h20;
use winterlock_core::keccak::keccak256;
use winterlock_core::stateless::{KeyType, Signer};
use winterlock_core::{leansphincs_f, owner, safe};

/// The member key of ERC-8499's first test phrase under the leanSphincs-f key type
fn member_key() -> leansphincs_f::Key {
    erc8499::stateless_f_key(&erc8499::phrase_root(&[0; 32]).unwrap()).unwrap()
}

#[test]
fn key_types() {
    assert_eq!(KeyType::LeanSphincs.sig_bytes(), 5684);
    assert_eq!(KeyType::LeanSphincsF.sig_bytes(), 4660);
    assert_eq!(KeyType::of_sig_len(4660), Some(KeyType::LeanSphincsF));
    assert_eq!(KeyType::of_sig_len(5684), Some(KeyType::LeanSphincs));
    assert_eq!(KeyType::of_sig_len(4164), None);
    assert_eq!(KeyType::LeanSphincsF.erc8499(), "winterlock.eth/leanSPHINCS-f-keccak/b13");
    assert_eq!(owner::message_len(KeyType::LeanSphincs), owner::MESSAGE_LEN);
    assert_eq!(owner::message_len(KeyType::LeanSphincsF), 4714);
    // as Safe's Transaction Service stores a confirmation: 65 + 32 + data, under its 5,000-byte cap
    assert_eq!(65 + 32 + owner::MESSAGE_LEN_F, 4811);
    assert_eq!(65 + 32 + owner::STATELESS_SIG_LEN_F, 4757);
}

/// Each key type has its own owner for the same key words; the pinned leanSphincs-f contracts are
/// apart from the first's.
#[test]
fn addresses() {
    let key = member_key().public_key();
    let f = owner::owner_address_of(KeyType::LeanSphincsF, &key).unwrap();
    assert_ne!(f, owner::owner_address(&key).unwrap());
    assert_eq!(f, owner::owner_address_with(&key, &owner::IMPLEMENTATION_F, &owner::FACTORY_F).unwrap());
    let code = owner::proxy_runtime(&owner::IMPLEMENTATION_F, &key);
    assert_eq!(owner::member_key_of_type(KeyType::LeanSphincsF, &f, &code), Some(key));
    assert_eq!(owner::member_key_of(&f, &code), None, "not a proxy of the leanSphincs implementation");
    for kt in [KeyType::LeanSphincs, KeyType::LeanSphincsF] {
        assert_eq!(owner::implementation_of(kt) == owner::IMPLEMENTATION, kt == KeyType::LeanSphincs);
        assert_eq!(owner::factory_of(kt) == owner::FACTORY, kt == KeyType::LeanSphincs);
        assert_eq!(owner::verifier_of(kt) == owner::VERIFIER, kt == KeyType::LeanSphincs);
    }
}

/// A SafeMessage signed by a leanSphincs-f member key: 4,714 bytes, which parse and whose signature
/// verifies as leanSphincs-f over the owner's message digest, and not as leanSphincs.
#[test]
fn message() {
    let k = member_key();
    let key = k.public_key();
    let (chain, safe_addr) = (11155111, h20("F31367BC9cE59051766c17A4aCC8d99F4942764d"));
    let o = owner::owner_address_of(KeyType::LeanSphincsF, &key).unwrap();
    let message = keccak256(b"an app's hash");
    let data = owner::sign_message(&k, chain, &o, &safe_addr, 0, 0, &message).unwrap();
    assert_eq!(data.len(), owner::MESSAGE_LEN_F);
    let m = owner::parse_message_signature_data(&data).unwrap();
    assert_eq!((m.device, m.safe, m.msg_hash), (0, safe_addr, safe::message_hash(&message)));
    let smh = safe::safe_message_hash(chain, &safe_addr, &message);
    let digest = owner::message_digest(chain, &o, &safe_addr, 0, 0, &smh);
    assert!(KeyType::LeanSphincsF.verify(&key, &digest, m.stateless_sig));
    assert!(!KeyType::LeanSphincs.verify(&key, &digest, m.stateless_sig));

    // the layout takes either key type's length and no other
    assert!(owner::message_signature_data(0, &safe_addr, &[0; 32], &[0; 4660]).is_ok());
    assert!(owner::message_signature_data(0, &safe_addr, &[0; 32], &[0; 5684]).is_ok());
    assert!(owner::message_signature_data(0, &safe_addr, &[0; 32], &[0; 4164]).is_err());
    assert!(owner::parse_message_signature_data(&data[..data.len() - 1]).is_none());
}

/// A leanSphincs-f member key certifies and revokes a leanSphincs-f device key.
#[test]
fn device_certificates() {
    let k = member_key();
    let device = erc8499::stateless_f_key(&erc8499::device_root(&[7; 32])).unwrap();
    let o = owner::owner_address_of(KeyType::LeanSphincsF, &k.public_key()).unwrap();
    let cert = owner::certify_device(&k, 11155111, &o, 1, 1, &device.public_key()).unwrap();
    assert_eq!(cert.len(), 4660);
    let d = owner::device_digest(11155111, &o, 1, 1, &device.public_key());
    assert!(leansphincs_f::verify(&k.public_key(), &d, &cert));
    let rev = owner::revoke_device(&k, 11155111, &o, 1, 1).unwrap();
    assert!(leansphincs_f::verify(&k.public_key(), &owner::revocation_digest(11155111, &o, 1, 1), &rev));
    // the same through the key of either type
    let either = winterlock_core::stateless::Key::LeanSphincsF(k);
    assert_eq!(either.key_type(), KeyType::LeanSphincsF);
    assert_eq!(owner::certify_device(&either, 11155111, &o, 1, 1, &device.public_key()).unwrap(), cert);
}

/// The standard owner's init code: the pinned creation code, then pkSeed = P ‖ 0^16, pkRoot =
/// root ‖ 0^16, the leanSphincs-f verifier and a zero frame module, one word each.
#[test]
fn standard_owner() {
    let key = member_key().public_key();
    let init = owner::standard_owner_init_code(&key).unwrap();
    let n = owner::STANDARD_OWNER_CREATION_LEN;
    assert_eq!(init.len(), n + 4 * 32);
    assert_eq!(&init[..n], &owner::STANDARD_OWNER_CREATION[..]);
    assert_eq!(&init[n..n + 16], &key[16..]);
    assert_eq!(&init[n + 16..n + 32], &[0; 16]);
    assert_eq!(&init[n + 32..n + 48], &key[..16]);
    assert_eq!(&init[n + 48..n + 64], &[0; 16]);
    assert_eq!(&init[n + 76..n + 96], &owner::VERIFIER_F);
    assert_eq!(&init[n + 96..], &[0; 32]);
    let a = owner::standard_owner_address(&key).unwrap();
    assert_ne!(a, owner::owner_address_of(KeyType::LeanSphincsF, &key).unwrap());
    let mut other = key;
    other[0] ^= 1;
    assert_ne!(owner::standard_owner_address(&other).unwrap(), a);
    assert!(owner::standard_owner_init_code(&[0; 32]).is_err());
}
