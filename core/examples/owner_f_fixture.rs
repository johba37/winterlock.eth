//! What the core makes for the owners of a leanSphincs-f member (D16), for the contracts' test
//! (contracts/test/OwnerFCore.t.sol): addresses, a SafeMessage signature, a device certificate and a
//! standard owner's signature, on Forge's default chain id. JSON on standard output. Every input is
//! a public test value.
//!
//! usage: cargo run --release --example owner_f_fixture > contracts/test/fixtures/owner-f-core.json
//!        (from the repository's root)

use serde_json::json;
use winterlock_core::derive::erc8499;
use winterlock_core::hex::{encode0x, h20};
use winterlock_core::keccak::keccak256;
use winterlock_core::stateless::KeyType;
use winterlock_core::{owner, safe};

fn main() {
    let chain = 31337; // Forge's
    let member = erc8499::stateless_f_key(&erc8499::phrase_root(&[0; 32]).unwrap()).unwrap();
    let device = erc8499::stateless_f_key(&erc8499::device_root(&[7; 32])).unwrap();
    let key = member.public_key();
    let o = owner::owner_address_of(KeyType::LeanSphincsF, &key).unwrap();
    let standard = owner::standard_owner_address(&key).unwrap();
    let safe_addr = h20("00000000000000000000000000000000005afe01");
    // an app's bytes32, which the fallback handler wraps as the message
    let message = keccak256(b"owner-f-core fixture: an app's hash");
    let smh = safe::safe_message_hash(chain, &safe_addr, &message);
    let data = owner::sign_message(&member, chain, &o, &safe_addr, 0, 0, &message).unwrap();
    let cert = owner::certify_device(&member, chain, &o, 1, 1, &device.public_key()).unwrap();
    let standard_sig = owner::stateless_sign(&member, &smh).unwrap();
    let doc = json!({
        "about": "leanSphincs-f owners: the core's addresses and signatures, checked by contracts/test/OwnerFCore.t.sol",
        "reproduce": "cargo run --release --example owner_f_fixture > contracts/test/fixtures/owner-f-core.json",
        "member": "the member key of ERC-8499's first test phrase under winterlock.eth/leanSPHINCS-f-keccak/b13",
        "device": "the device key of device root HKDF-Extract(HBKD/v1, 0x07 x 32) under the same key type",
        "chain": chain,
        "key": encode0x(&key),
        "deviceKey": encode0x(&device.public_key()),
        "implementation": encode0x(&owner::IMPLEMENTATION_F),
        "factory": encode0x(&owner::FACTORY_F),
        "verifier": encode0x(&owner::VERIFIER_F),
        "owner": encode0x(&o),
        "standardOwner": encode0x(&standard),
        "safe": encode0x(&safe_addr),
        "message": encode0x(&message),
        "safeMessageHash": encode0x(&smh),
        "messageSignature": encode0x(&data),
        "deviceCertificate": encode0x(&cert),
        "standardSignature": encode0x(&standard_sig),
    });
    println!("{}", serde_json::to_string_pretty(&doc).unwrap());
}
