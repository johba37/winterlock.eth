//! Keccak-f permutations of the two stateless key types, from the core's own counter: making a key
//! and the mean over many signatures. leanSphincs-f at b = 13 stored from level 3 (the second key
//! type) next to leanSphincs at b = 10 (the first), on the same messages.
//!
//! usage: cargo run --release --example f_counts --features count [MESSAGES]   (default 256)

#[cfg(not(feature = "count"))]
fn main() {
    eprintln!("f_counts needs the permutation counter: add --features count");
    std::process::exit(2);
}

#[cfg(feature = "count")]
fn main() {
    use std::time::Instant;
    use winterlock_core::keccak::{self, keccak256_parts};
    use winterlock_core::{leansphincs, leansphincs_f};

    fn taken() -> u64 {
        let n = keccak::permutations() as u64;
        keccak::reset_permutations();
        n
    }

    /// mean, least, most
    fn stats(v: &[u64]) -> (f64, u64, u64) {
        (v.iter().sum::<u64>() as f64 / v.len() as f64, *v.iter().min().unwrap(), *v.iter().max().unwrap())
    }

    let n: u32 = std::env::args().nth(1).map(|a| a.parse().expect("a number of messages")).unwrap_or(256);
    let seed = keccak256_parts(&[b"f_counts seed"]);
    let messages: Vec<[u8; 32]> = (0..n).map(|i| keccak256_parts(&[b"f_counts message", &i.to_be_bytes()])).collect();
    println!("winterlock-core {}, keccak backend {}, {n} messages", env!("CARGO_PKG_VERSION"), keccak::backend().name());

    // --- leanSphincs-f, b = 13, stored from level 3 ---
    let (b, level) = (leansphincs_f::DEFAULT_B, leansphincs_f::DEFAULT_KEPT_LEVEL);
    taken();
    let t = Instant::now();
    let key = leansphincs_f::Key::new(&seed, b, level).unwrap();
    let keygen = taken();
    println!(
        "leanSphincs-f, b = {b}, kept level {level} ({} nodes, {} B): key generation {keygen} permutations, {:.2} s",
        key.kept_nodes().len(),
        key.kept_nodes_bytes().len(),
        t.elapsed().as_secs_f64()
    );
    let t = Instant::now();
    let again = leansphincs_f::Key::from_nodes(&seed, b, level, key.kept_nodes().to_vec()).unwrap();
    assert_eq!(again.public_key(), key.public_key());
    println!("  the key from its cached nodes: {} permutations, {:.2} ms", taken(), t.elapsed().as_secs_f64() * 1e3);
    let (mut perms, mut tries, mut ms) = (vec![], vec![], vec![]);
    for m in &messages {
        tries.push(key.grind_range(m, 0, u64::MAX).unwrap() + 1);
        taken();
        let t = Instant::now();
        let sig = key.sign(m).unwrap();
        ms.push(t.elapsed().as_secs_f64() * 1e3);
        perms.push(taken());
        assert!(leansphincs_f::verify(&key.public_key(), m, &sig));
        assert_eq!(taken(), 290, "permutations of one verification");
    }
    println!("  verification: 290 permutations, every signature");
    let (mean, least, most) = stats(&perms);
    let (tries_mean, tries_least, tries_most) = stats(&tries);
    println!("  signature: mean {mean:.0} permutations (least {least}, most {most}); {:.2} ms mean", ms.iter().sum::<f64>() / n as f64);
    println!("  of which the randomizer grind: mean {tries_mean:.0} tries (least {tries_least}, most {tries_most}); the rest: mean {:.0}", mean - tries_mean);
    println!("  with the levels above the kept one hashed for every signature, as lsfk's Light tier does: mean {:.0}", mean + 1023.0);

    // --- leanSphincs, b = 10: the first key type, the same messages ---
    let b = leansphincs::DEFAULT_B;
    taken();
    let t = Instant::now();
    let key = leansphincs::Key::new(&seed, b).unwrap();
    let keygen = taken();
    println!(
        "leanSphincs, b = {b} ({} leaves, {} B): key generation {keygen} permutations, {:.2} s",
        key.kept_leaves().len(),
        key.kept_leaves_bytes().len(),
        t.elapsed().as_secs_f64()
    );
    let (mut perms, mut tries, mut ms, mut verifies) = (vec![], vec![], vec![], vec![]);
    for m in &messages {
        tries.push(key.grind_range(m, 0, u64::MAX).unwrap() + 1);
        taken();
        let t = Instant::now();
        let sig = key.sign(m);
        ms.push(t.elapsed().as_secs_f64() * 1e3);
        perms.push(taken());
        assert!(leansphincs::verify(&key.public_key(), m, &sig));
        verifies.push(taken());
    }
    let (v_mean, v_least, v_most) = stats(&verifies);
    println!("  verification: mean {v_mean:.0} permutations (least {v_least}, most {v_most})");
    let (mean, least, most) = stats(&perms);
    let (tries_mean, tries_least, tries_most) = stats(&tries);
    println!("  signature: mean {mean:.0} permutations (least {least}, most {most}); {:.2} ms mean", ms.iter().sum::<f64>() / n as f64);
    println!("  of which the randomizer grind: mean {tries_mean:.0} tries (least {tries_least}, most {tries_most}); the rest: mean {:.0}", mean - tries_mean);
}
