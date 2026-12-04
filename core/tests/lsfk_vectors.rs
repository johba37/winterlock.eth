//! leanSphincs-f (the second stateless key type) against its upstream Rust signer `lsfk`, byte for
//! byte: the vectors of signer/tools/lsfk_vectors.py and the upstream known answers. Runs natively
//! and under Node (WebAssembly).

mod common;

#[cfg(target_arch = "wasm32")]
use wasm_bindgen_test::wasm_bindgen_test as test;

use common::*;
use serde_json::Value;
use winterlock_core::leansphincs_f::{self as f, Key};
use winterlock_core::{Error, hex, leansphincs};

/// The verifier's two words from a key: P ‖ 0^16 and root ‖ 0^16.
fn words(key: &Key) -> ([u8; 32], [u8; 32]) {
    let (mut pk_seed, mut pk_root) = ([0u8; 32], [0u8; 32]);
    pk_seed[..16].copy_from_slice(&key.p());
    pk_root[..16].copy_from_slice(&key.root());
    (pk_seed, pk_root)
}

/// A key of the vectors, stored from the default kept level (or from its root, if b is less).
fn key_of(c: &Value) -> Key {
    let b = uint(&c["b"]) as u32;
    let key = Key::new(&arr(&c["seed"]), b, f::DEFAULT_KEPT_LEVEL.min(b)).unwrap();
    assert_eq!(key.public_key(), arr::<32>(&c["public_key"]));
    assert_eq!(words(&key), (arr(&c["pkSeed"]), arr(&c["pkRoot"])));
    key
}

fn check_signature(key: &Key, c: &Value) {
    let m: [u8; 32] = arr(&c["message"]);
    let sig = key.sign(&m).unwrap();
    assert_eq!(sig.len(), f::SIG_BYTES);
    assert_eq!(hex::encode0x(&sig), str_(&c["sig"]), "grind {}", c["grind_tries"]);
    assert!(f::verify(&key.public_key(), &m, &sig));
    assert_eq!(sig[..16], bytes(&c["randomizer"])[..]);
    assert_eq!(f::signature_counter(&sig), Some(uint(&c["counter"]) as u32));
    let rho: [u8; 16] = sig[..16].try_into().unwrap();
    assert_eq!(f::signature_leaf_index(&key.p(), &m, &rho) as u64, uint(&c["idx"]));
    let fors: Vec<u64> = c["fors_indices"].as_array().unwrap().iter().map(uint).collect();
    assert_eq!(f::fors_indices(&key.p(), &m, &rho).map(|x| x as u64).to_vec(), fors);
}

#[test]
fn keys_and_signatures() {
    let v = load(LEANSPHINCS_F);
    assert_eq!(uint(&v["b"]) as u32, f::DEFAULT_B);
    assert_eq!(uint(&v["kept_level"]) as u32, f::DEFAULT_KEPT_LEVEL);
    let keys = v["keys"].as_array().unwrap();
    assert_eq!(keys.len(), 2);
    for c in keys.iter().chain(v["small"].as_array().unwrap()) {
        let key = key_of(c);
        for s in c["signatures"].as_array().unwrap() {
            check_signature(&key, s);
        }
    }
    // the default key: 2^13 leaves kept, stored as 1,024 nodes of level 3 (16 KiB)
    let key = key_of(&keys[0]);
    assert_eq!((key.b(), key.kept_level(), key.kept_nodes().len()), (13, 3, 1024));
    assert_eq!(key.kept_nodes_bytes().len(), 16 << 10);
}

/// The level a signer stores changes neither the key nor a signature: only what a signature
/// computes anew.
#[test]
fn every_kept_level_gives_the_same_bytes() {
    let v = load(LEANSPHINCS_F);
    let mut cases: Vec<(&Value, Vec<u32>)> = vec![(&v["keys"][1], vec![0, 13])];
    for c in v["small"].as_array().unwrap() {
        let b = uint(&c["b"]) as u32;
        cases.push((c, vec![0, 1, b - 1, b]));
    }
    for (c, levels) in cases {
        let b = uint(&c["b"]) as u32;
        let s = &c["signatures"][0];
        let m: [u8; 32] = arr(&s["message"]);
        for level in levels {
            let key = Key::new(&arr(&c["seed"]), b, level).unwrap();
            assert_eq!(key.public_key(), arr::<32>(&c["public_key"]), "b {b}, level {level}");
            assert_eq!(key.kept_nodes().len(), 1 << (b - level));
            assert_eq!(hex::encode0x(&key.sign(&m).unwrap()), str_(&s["sig"]), "b {b}, level {level}");
        }
        assert!(Key::new(&arr(&c["seed"]), b, b + 1).is_err());
    }
    assert!(Key::new(&[1; 32], 27, 3).is_err());
    assert!(f::plan(&[1; 32], 13, 14).is_err());
}

/// The two-core split of making a key: the kept nodes in two ranges, joined. And what a wrong
/// cache does.
#[test]
fn key_from_split_nodes() {
    let v = load(LEANSPHINCS_F);
    let c = &v["keys"][0];
    let seed: [u8; 32] = arr(&c["seed"]);
    let plan = f::plan(&seed, f::DEFAULT_B, f::DEFAULT_KEPT_LEVEL).unwrap();
    assert_eq!((plan.count, plan.first), (1024, plan.s << 10));
    let mut ns = vec![[0u8; 16]; plan.count as usize];
    let (a, b) = ns.split_at_mut(300);
    f::nodes(&plan.p, &seed, plan.level, plan.first + 300, b);
    f::nodes(&plan.p, &seed, plan.level, plan.first, a);
    let key = Key::from_nodes(&seed, plan.b, plan.level, ns.clone()).unwrap();
    assert_eq!(key.public_key(), arr::<32>(&c["public_key"]));
    assert_eq!(key.kept_nodes(), &ns[..]);
    check_signature(&key, &c["signatures"][1]);
    assert!(Key::from_nodes(&seed, plan.b, plan.level, vec![[0; 16]; 1023]).is_err());
    // a wrong cache: another public key, and no signature
    let wrong: Vec<[u8; 16]> = ns.iter().map(|n| n.map(|x| !x)).collect();
    let bad = Key::from_nodes(&seed, plan.b, plan.level, wrong).unwrap();
    assert_ne!(bad.public_key(), key.public_key());
    let m: [u8; 32] = arr(&c["signatures"][1]["message"]);
    assert_eq!(bad.sign(&m), Err(Error::SelfCheck("a kept node of the stateless key")));
    let i = bad.grind_range(&m, 0, u64::MAX).unwrap();
    let fors = bad.fors_part(&m, i, 0..f::K).unwrap();
    assert_eq!(bad.finish(&m, i, &fors), Err(Error::SelfCheck("a kept node of the stateless key")));
}

/// A signature in parts, as a board spreads it over two cores: the randomizer candidates in
/// chunks taken in turn by "two cores", the least hit, the FORS trees split in two, then finish.
/// `lsfk`'s signatures, byte for byte.
#[test]
fn signatures_in_parts() {
    let v = load(LEANSPHINCS_F);
    let c = &v["keys"][0];
    let key = key_of(c);
    const CHUNK: u64 = 500;
    for s in c["signatures"].as_array().unwrap() {
        let m: [u8; 32] = arr(&s["message"]);
        let mut round = 0u64;
        let i = loop {
            let a = key.grind_range(&m, 2 * round * CHUNK, CHUNK);
            let b = key.grind_range(&m, (2 * round + 1) * CHUNK, CHUNK);
            if let Some(i) = a.or(b) {
                break i;
            }
            round += 1;
        };
        assert_eq!(i + 1, uint(&s["grind_tries"]), "the tries the randomizer shows");
        let mut fors = key.fors_part(&m, i, 0..11).unwrap();
        fors.extend(key.fors_part(&m, i, 11..20).unwrap());
        assert_eq!(fors.len(), 20 * f::FORS_PART);
        let sig = key.finish(&m, i, &fors).unwrap();
        assert_eq!(hex::encode0x(&sig), str_(&s["sig"]));
        // another candidate that hits gives another valid signature; one that misses is refused
        let next = key.grind_range(&m, i + 1, u64::MAX).unwrap();
        let mut fors2 = key.fors_part(&m, next, 0..20).unwrap();
        let sig2 = key.finish(&m, next, &fors2).unwrap();
        assert_ne!(sig2, sig);
        assert!(f::verify(&key.public_key(), &m, &sig2));
        if i > 0 {
            assert!(key.fors_part(&m, i - 1, 0..1).is_err());
            assert!(key.finish(&m, i - 1, &fors).is_err());
        }
        fors2.pop();
        assert!(key.finish(&m, next, &fors2).is_err());
        assert!(key.fors_part(&m, i, 17..21).is_err());
    }
}

#[test]
fn refuses_changes() {
    let v = load(LEANSPHINCS_F);
    let c = &v["keys"][1];
    let pk: [u8; 32] = arr(&c["public_key"]);
    let s = &c["signatures"][0];
    let m: [u8; 32] = arr(&s["message"]);
    let sig = bytes(&s["sig"]);
    assert!(f::verify(&pk, &m, &sig));
    for pos in positions(sig.len()) {
        let mut bad = sig.clone();
        bad[pos] ^= 1;
        assert!(!f::verify(&pk, &m, &bad), "byte {pos}");
    }
    let mut m2 = m;
    m2[31] ^= 1;
    assert!(!f::verify(&pk, &m2, &sig));
    let mut pk2 = pk;
    pk2[0] ^= 1;
    assert!(!f::verify(&pk2, &m, &sig));
    pk2 = pk;
    pk2[31] ^= 1;
    assert!(!f::verify(&pk2, &m, &sig));
    assert!(!f::verify(&pk, &m, &sig[..sig.len() - 1]));
    let mut long = sig.clone();
    long.push(0);
    assert!(!f::verify(&pk, &m, &long));
    assert_eq!(f::signature_counter(&long), None);
    // the other key type's verifier refuses it, and this one refuses the other's signatures
    assert!(!leansphincs::verify(&pk, &m, &sig));
    assert!(!f::verify(&pk, &m, &vec![0u8; leansphincs::SIG_BYTES]));
}

#[test]
fn upstream_known_answers() {
    let v = load(KAT_F);
    assert_eq!(uint(&v["sig_len"]) as usize, f::SIG_BYTES);
    let vs = v["vectors"].as_array().unwrap();
    assert_eq!(vs.len(), 6);
    for c in vs {
        let b = uint(&c["b"]) as u32;
        let key = Key::new(&arr(&c["seed"]), b, f::DEFAULT_KEPT_LEVEL).unwrap();
        assert_eq!(words(&key), (arr(&c["pkSeed"]), arr(&c["pkRoot"])), "{}", c["label"]);
        let m: [u8; 32] = arr(&c["message"]);
        let sig = key.sign(&m).unwrap();
        assert_eq!(hex::encode0x(&sig), str_(&c["sig"]), "{}", c["label"]);
        assert_eq!(sig[..16], bytes(&c["randomizer"])[..]);
        assert_eq!(f::signature_counter(&sig), Some(uint(&c["counter"]) as u32));
        let rho: [u8; 16] = sig[..16].try_into().unwrap();
        assert_eq!(f::signature_leaf_index(&key.p(), &m, &rho) as u64, uint(&c["idx"]));
        let fors: Vec<u64> = c["fors_indices"].as_array().unwrap().iter().map(uint).collect();
        assert_eq!(f::fors_indices(&key.p(), &m, &rho).map(|x| x as u64).to_vec(), fors);
        assert!(f::verify(&key.public_key(), &m, &sig));
    }
}

/// leanSphincs and leanSphincs-f make the same key from the same seed and b: P, the one-time keys
/// and the tree don't name the scheme. So a seed is the key of one of them only, and a root's two
/// keys come from two key types (the next test).
#[test]
fn one_seed_is_one_scheme() {
    let v = load(LEANSPHINCS_F);
    let c = &v["small"][1];
    let seed: [u8; 32] = arr(&c["seed"]);
    let b = uint(&c["b"]) as u32;
    assert_eq!(leansphincs::Key::new(&seed, b).unwrap().public_key(), arr::<32>(&c["public_key"]));
    assert_eq!(f::parameter(&seed), leansphincs::parameter(&seed));
}

#[cfg(feature = "hbkd")]
#[test]
fn erc8499_keys_of_the_second_key_type() {
    use winterlock_core::derive::{self, erc8499};
    let v = load(LEANSPHINCS_F);
    assert_eq!(str_(&v["key_type"]), erc8499::KEY_TYPE_F);
    assert_eq!(uint(&v["b"]) as u32, derive::STATELESS_F_B);
    for c in v["erc8499"].as_array().unwrap() {
        let seed: [u8; 32] = arr(&c["seed"]);
        for (who, root) in [("member", erc8499::phrase_root(&seed).unwrap()), ("device", erc8499::device_root(&seed))] {
            let w = &c[who];
            assert_eq!(root[..], bytes(&w["root"])[..]);
            let key_seed = erc8499::stateless_f_key_seed(&root).unwrap();
            assert_eq!(key_seed, arr::<32>(&w["key_seed"]));
            assert_ne!(key_seed, erc8499::stateless_key_seed(&root).unwrap());
            let key = erc8499::stateless_f_key(&root).unwrap();
            assert_eq!(key.public_key(), arr::<32>(&w["public_key"]));
            assert_eq!((key.b(), key.kept_level()), (13, 3));
            check_signature(&key, &w["signature"]);
        }
    }
}
