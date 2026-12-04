//! Signatures made by this core's leanSphincs-f, for the contracts' test of the vendored verifier
//! (contracts/test/StatelessVerifierF.t.sol): JSON on standard output. The inputs are fixed public
//! test values and none of them is in the `lsfk` vectors, so the verifier meets bytes that only
//! the core has made.
//!
//! usage: cargo run --release --example f_fixture > contracts/test/fixtures/leansphincs-f-core.json
//!        (from the repository's root)

use serde_json::{Value, json};
use winterlock_core::derive::{self, erc8499};
use winterlock_core::keccak::keccak256_parts;
use winterlock_core::leansphincs_f::{self as f, Key};
use winterlock_core::hex::encode0x;

fn vector(label: &str, seed: &[u8; 32], key: &Key, message: &[u8; 32]) -> Value {
    let sig = key.sign(message).expect("a signature");
    assert!(f::verify(&key.public_key(), message, &sig));
    let (mut pk_seed, mut pk_root) = ([0u8; 32], [0u8; 32]);
    pk_seed[..16].copy_from_slice(&key.p());
    pk_root[..16].copy_from_slice(&key.root());
    json!({
        "label": label,
        "seed": encode0x(seed),
        "b": key.b(),
        "kept_level": key.kept_level(),
        "message": encode0x(message),
        "pkSeed": encode0x(&pk_seed),
        "pkRoot": encode0x(&pk_root),
        "sig": encode0x(&sig),
    })
}

fn main() {
    let message = |i: u32| keccak256_parts(&[b"leanSphincs-f core fixture message", &i.to_be_bytes()]);
    let mut vectors = Vec::new();

    // the member key of the ERC's first test phrase ("abandon" 23 times and "art") under the key type
    let root = erc8499::phrase_root(&[0; 32]).unwrap();
    let seed = erc8499::stateless_f_key_seed(&root).unwrap();
    let key = erc8499::stateless_f_key(&root).unwrap();
    for i in 0..2 {
        vectors.push(vector("b=13, the key of ERC-8499's first test phrase under the key type", &seed, &key, &message(i)));
    }
    for s in 0..2u32 {
        let seed = keccak256_parts(&[b"leanSphincs-f core fixture seed", &s.to_be_bytes()]);
        let key = Key::new(&seed, derive::STATELESS_F_B, f::DEFAULT_KEPT_LEVEL).unwrap();
        vectors.push(vector("b=13, seed keccak256(\"leanSphincs-f core fixture seed\" || BE32(s))", &seed, &key, &message(2 + s)));
    }
    let doc = json!({
        "scheme": "leanSphincs-f-keccak",
        "params": "n=16 h=26 d=1 a=9 k=20 w=2 v=64 T=122, sig=4660 B",
        "key_type": erc8499::KEY_TYPE_F,
        "key_words": "pkSeed = P || 0^16, pkRoot = root || 0^16 (high-aligned)",
        "signer": "winterlock-core, core/src/leansphincs_f.rs",
        "reproduce": "cargo run --release --example f_fixture > contracts/test/fixtures/leansphincs-f-core.json",
        "sig_len": f::SIG_BYTES,
        "vectors": vectors,
    });
    println!("{}", serde_json::to_string_pretty(&doc).unwrap());
}
