//! What the core makes for a combined owner (CombinedOwner) of a leanSphincs-f member, for the
//! contracts' test (contracts/test/CombinedCore.t.sol): the pinned addresses, the owner's address, a
//! device certificate and a revocation by the main key, a device's tree, its certificate and a
//! transaction signature by one of its one-time keys, and an app's message signed by the device's
//! key, on Forge's default chain id. JSON on standard output. Every input is a public test value.
//!
//! usage: cargo run --release --example combined_fixture > contracts/test/fixtures/combined-core.json
//!        (from the repository's root)

use serde_json::json;
use winterlock_core::derive::{TreePlace, erc8499};
use winterlock_core::hex::{encode0x, h20};
use winterlock_core::keccak::keccak256;
use winterlock_core::keylog::{self, MemoryLog, TreeRef};
use winterlock_core::safe::SafeTx;
use winterlock_core::{U256, combined, owner, safe, wots};

fn main() {
    let chain = 31337; // Forge's
    let main_key = erc8499::stateless_f_key(&erc8499::phrase_root(&[0; 32]).unwrap()).unwrap();
    let device_random = [7u8; 32];
    let device = erc8499::stateless_f_key(&erc8499::device_root(&device_random)).unwrap();
    let key = main_key.public_key();
    let device_key = device.public_key();
    let o = combined::owner_address_f(&key).unwrap();
    let safe_addr = h20("00000000000000000000000000000000005afe01");

    let cert = combined::certify_device(&main_key, chain, &o, 0, 1, 1, &combined::ADAPTER_F, &device_key).unwrap();
    let revocation = combined::revoke_device(&main_key, chain, &o, 0, 1, 1).unwrap();

    // device 1's tree for the Safe, at generation 1, from nonce 3
    let (height, start) = (4u32, 3u64);
    let at = TreePlace { chain, owner: o, safe: safe_addr, device: 1, generation: 1, start };
    let salt = [0x5a; 32];
    let sk = erc8499::tree_secret_seed_in(&erc8499::device_root(&device_random), &combined::tree_place_digest(&at), height, &salt).unwrap();
    let tree = wots::Tree::create(&combined::tree_seed(&at), &sk, height, &wots::Prf::SIGNER).unwrap();
    let tree_cert = combined::certify_tree(&device, chain, &o, &safe_addr, 1, 1, &tree.root, height, start).unwrap();

    // its key for nonce 4: an ETH transfer
    let tx = SafeTx { to: h20("000000000000000000000000000000000000beef"), value: U256::from_u64(1_000), nonce: U256::from_u64(4), ..Default::default() };
    let hash = tx.hash(chain, &safe_addr);
    let tref = TreeRef { chain, safe: safe_addr, root: tree.root, start, height };
    let rec = keylog::record(&mut MemoryLog::default(), &tref, 4, &hash).unwrap();
    let tx_sig = owner::sign_transaction(&rec, &tree, &sk, 1, &tx).unwrap();

    // an app's bytes32, which the fallback handler wraps as the message
    let message = keccak256(b"combined-core fixture: an app's hash");
    let smh = safe::safe_message_hash(chain, &safe_addr, &message);
    let msg_sig = combined::sign_message(&device, chain, &o, &safe_addr, 1, 1, &message).unwrap();

    let mut root32 = [0u8; 32];
    root32[..24].copy_from_slice(&tree.root);
    let doc = json!({
        "about": "a combined owner of a leanSphincs-f member: the core's addresses and signatures, checked by contracts/test/CombinedCore.t.sol",
        "reproduce": "cargo run --release --example combined_fixture > contracts/test/fixtures/combined-core.json",
        "main": "the main key: ERC-8499's first test phrase's key under winterlock.eth/leanSPHINCS-f-keccak/b13",
        "device": "device 1's key: device root HKDF-Extract(HBKD/v1, 0x07 x 32) under the same key type",
        "chain": chain,
        "key": encode0x(&key),
        "deviceKey": encode0x(&device_key),
        "verifier": encode0x(&owner::VERIFIER_F),
        "wotsVerifier": encode0x(&combined::WOTS_VERIFIER_D6),
        "adapter": encode0x(&combined::ADAPTER_F),
        "implementation": encode0x(&combined::IMPLEMENTATION),
        "factory": encode0x(&combined::FACTORY),
        "owner": encode0x(&o),
        "safe": encode0x(&safe_addr),
        "deviceCertificate": encode0x(&cert),
        "revocation": encode0x(&revocation),
        "treeRoot": encode0x(&root32),
        "treeHeight": height,
        "treeStart": start,
        "treeSeed": encode0x(&combined::tree_seed(&at)),
        "treeCertificate": encode0x(&tree_cert),
        "txTo": encode0x(&tx.to),
        "txValue": 1_000,
        "txNonce": 4,
        "safeTxHash": encode0x(&hash),
        "txSignature": encode0x(&tx_sig),
        "message": encode0x(&message),
        "safeMessageHash": encode0x(&smh),
        "messageSignature": encode0x(&msg_sig),
    });
    println!("{}", serde_json::to_string_pretty(&doc).unwrap());
}
