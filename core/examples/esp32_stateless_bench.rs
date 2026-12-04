//! The PC's side of hardware/esp32-stateless-bench: the Keccak-f permutations of the core's two
//! stateless key types for the firmware's keys and messages, and that firmware's src/expected.rs,
//! the values the board's run is checked against (public keys, the keccak256 of each signature,
//! every permutation count).
//!
//! usage: cargo run --release --example esp32_stateless_bench --features count [MESSAGES]
//!        (default 1000; the board signs the first 8 of them with each key)
//!
//! The seeds are public test values, one for each key type: S[i] = 41 i + 7 for leanSphincs-f and
//! S[i] = 37 i + 11 for leanSphincs. Message j is m[i] = 7 i + 3, with its first 8 bytes replaced
//! by j (little endian) for j > 0. The firmware makes the same.

#[cfg(not(feature = "count"))]
fn main() {
    eprintln!("esp32_stateless_bench needs the permutation counter: add --features count");
    std::process::exit(2);
}

#[cfg(feature = "count")]
fn main() {
    use std::fmt::Write as _;
    use winterlock_core::keccak::{self, keccak256};
    use winterlock_core::{leansphincs, leansphincs_f};

    /// Signatures the board makes with each key.
    const BOARD_SIGNATURES: usize = 8;
    /// The board makes a key in parts of this many kept nodes or leaves, to show progress.
    const PART: usize = 64;

    fn seed_f() -> [u8; 32] {
        std::array::from_fn(|i| (41 * i + 7) as u8)
    }
    fn seed_first() -> [u8; 32] {
        std::array::from_fn(|i| (37 * i + 11) as u8)
    }
    fn message(j: u64) -> [u8; 32] {
        let mut m: [u8; 32] = std::array::from_fn(|i| (7 * i + 3) as u8);
        if j > 0 {
            m[..8].copy_from_slice(&j.to_le_bytes());
        }
        m
    }
    fn taken() -> u64 {
        let n = keccak::permutations() as u64;
        keccak::reset_permutations();
        n
    }

    struct Stats {
        mean: f64,
        sd: f64,
        min: u64,
        median: u64,
        p95: u64,
        max: u64,
    }
    fn stats(v: &[u64]) -> Stats {
        let mut v = v.to_vec();
        v.sort();
        let n = v.len();
        let mean = v.iter().sum::<u64>() as f64 / n as f64;
        let var = v.iter().map(|&x| (x as f64 - mean).powi(2)).sum::<f64>() / n as f64;
        Stats { mean, sd: var.sqrt(), min: v[0], median: v[n / 2], p95: v[n * 95 / 100], max: v[n - 1] }
    }

    struct Set {
        id: &'static str,
        name: &'static str,
        shape: &'static str,
        sig_size: usize,
        pk: [u8; 32],
        key: u64,
        load: u64,
        verify: u64,
        /// (keccak256 of the signature, its permutations, its randomizer candidates tried), per message
        signed: Vec<([u8; 32], u64, u64)>,
    }

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }
    fn bytes(b: &[u8]) -> String {
        let mut s = String::from("[");
        for (i, x) in b.iter().enumerate() {
            if i > 0 {
                s.push_str(", ");
            }
            write!(s, "0x{x:02x}").unwrap();
        }
        s.push(']');
        s
    }

    let n: usize = std::env::args().nth(1).map(|a| a.parse().expect("a number of messages")).unwrap_or(1000);
    assert!(n >= BOARD_SIGNATURES);
    println!("winterlock-core {}, keccak backend {}, {n} messages\n", env!("CARGO_PKG_VERSION"), keccak::backend().name());

    // --- leanSphincs-f, b = 13, stored from level 3: the second key type ---
    let f = {
        let seed = seed_f();
        let (b, c) = (leansphincs_f::DEFAULT_B, leansphincs_f::DEFAULT_KEPT_LEVEL);
        // as the board makes it: the kept nodes in parts, then the key from them
        let plan = leansphincs_f::plan(&seed, b, c).unwrap();
        let mut kept = vec![[0u8; 16]; plan.count as usize];
        taken();
        for (i, part) in kept.chunks_mut(PART).enumerate() {
            leansphincs_f::nodes(&plan.p, &seed, c, plan.first + (i * PART) as u32, part);
        }
        let key = leansphincs_f::Key::from_nodes(&seed, b, c, kept).unwrap();
        let key_count = taken();
        let whole = leansphincs_f::Key::new(&seed, b, c).unwrap();
        assert_eq!(taken(), key_count, "a key made in parts costs what Key::new costs");
        assert_eq!(whole.public_key(), key.public_key());
        let again = leansphincs_f::Key::from_nodes(&seed, b, c, key.kept_nodes().to_vec()).unwrap();
        let load = taken();
        assert_eq!(again.public_key(), key.public_key());
        let (mut signed, mut verify) = (Vec::new(), 0);
        for j in 0..n as u64 {
            let m = message(j);
            let tries = key.grind_range(&m, 0, u64::MAX).unwrap() + 1;
            taken();
            let sig = key.sign(&m).unwrap();
            let p = taken();
            assert_eq!(sig.len(), leansphincs_f::SIG_BYTES);
            assert!(leansphincs_f::verify(&key.public_key(), &m, &sig));
            let v = taken();
            assert!(j == 0 || v == verify, "a verification's count does not vary");
            verify = v;
            signed.push((keccak256(&sig), p, tries));
        }
        Set {
            id: "F",
            name: "leanSphincs-f, b = 13, stored from level 3",
            shape: "one layer of height 26, k = 20, a = 9, target sum 122",
            sig_size: leansphincs_f::SIG_BYTES,
            pk: key.public_key(),
            key: key_count,
            load,
            verify,
            signed,
        }
    };

    // --- leanSphincs, b = 10: the first key type ---
    let first = {
        let seed = seed_first();
        let b = leansphincs::DEFAULT_B;
        let plan = leansphincs::plan(&seed, b).unwrap();
        let mut kept = vec![[0u8; 16]; plan.count as usize];
        taken();
        for (i, part) in kept.chunks_mut(PART).enumerate() {
            leansphincs::leaves(&plan.p, &seed, plan.first + (i * PART) as u32, part);
        }
        let key = leansphincs::Key::from_leaves(&seed, b, kept).unwrap();
        let key_count = taken();
        let whole = leansphincs::Key::new(&seed, b).unwrap();
        assert_eq!(taken(), key_count, "a key made in parts costs what Key::new costs");
        assert_eq!(whole.public_key(), key.public_key());
        let again = leansphincs::Key::from_leaves(&seed, b, key.kept_leaves().to_vec()).unwrap();
        let load = taken();
        assert_eq!(again.public_key(), key.public_key());
        let (mut signed, mut verify) = (Vec::new(), 0);
        for j in 0..n as u64 {
            let m = message(j);
            let tries = key.grind_range(&m, 0, u64::MAX).unwrap() + 1;
            taken();
            let sig = key.sign(&m);
            let p = taken();
            assert_eq!(sig.len(), leansphincs::SIG_BYTES);
            assert!(leansphincs::verify(&key.public_key(), &m, &sig));
            let v = taken();
            assert!(j == 0 || v == verify, "a verification's count does not vary");
            verify = v;
            signed.push((keccak256(&sig), p, tries));
        }
        Set {
            id: "FIRST",
            name: "leanSphincs, b = 10, its leaves stored",
            shape: "one layer of height 26, k = 24, a = 10, target sum 120",
            sig_size: leansphincs::SIG_BYTES,
            pk: key.public_key(),
            key: key_count,
            load,
            verify,
            signed,
        }
    };

    let mut out = String::new();
    writeln!(out, "// Written by core/examples/esp32_stateless_bench.rs (cargo run --release --example").unwrap();
    writeln!(out, "// esp32_stateless_bench --features count): what the core gives on a PC. The board must").unwrap();
    writeln!(out, "// reproduce every value.").unwrap();
    // keccak256's self-test on the board: a chain of 1,000 hashes from 32 zero bytes
    let mut chain = [0u8; 32];
    for _ in 0..1000 {
        chain = keccak256(&chain);
    }
    writeln!(out, "\n/// keccak256 applied 1,000 times to 32 zero bytes").unwrap();
    writeln!(out, "pub const CHAIN_END: [u8; 32] = {};", bytes(&chain)).unwrap();
    writeln!(out, "\npub const SIGNATURES: usize = {BOARD_SIGNATURES};").unwrap();
    writeln!(out, "/// A key is made in parts of this many kept nodes or leaves.").unwrap();
    writeln!(out, "pub const PART: usize = {PART};").unwrap();
    writeln!(
        out,
        "\npub struct Expected {{\n    /// root, then P\n    pub public_key: [u8; 32],\n    /// Keccak-f permutations of key generation\n    pub key: u32,\n    /// of the key from its stored nodes or leaves\n    pub load: u32,\n    pub verify: u32,\n    /// keccak256 of each signature, and the permutations it took\n    pub signed: [([u8; 32], u32); SIGNATURES],\n    /// mean permutations per signature over {n} messages\n    pub mean: u32,\n    pub messages: u32,\n}}"
    )
    .unwrap();

    for s in [&f, &first] {
        let counts: Vec<u64> = s.signed.iter().map(|x| x.1).collect();
        let tries: Vec<u64> = s.signed.iter().map(|x| x.2).collect();
        let (st, tr) = (stats(&counts), stats(&tries));
        let board = stats(&counts[..BOARD_SIGNATURES]);
        println!("{}: {}; signature {} bytes", s.name, s.shape, s.sig_size);
        println!("  public key {}", hex(&s.pk));
        println!("  key generation: {} permutations; the key from what is stored: {}", s.key, s.load);
        println!(
            "  signature: mean {:.0}, sd {:.0}, min {}, median {}, p95 {}, max {}  ({} messages)",
            st.mean, st.sd, st.min, st.median, st.p95, st.max, n
        );
        println!("  of which the randomizer search: mean {:.0} candidates, max {}", tr.mean, tr.max);
        println!(
            "  the board's {} messages: mean {:.0}, min {}, max {}, sum {}",
            BOARD_SIGNATURES,
            board.mean,
            board.min,
            board.max,
            counts[..BOARD_SIGNATURES].iter().sum::<u64>()
        );
        println!("  verification: {} permutations\n", s.verify);

        writeln!(out, "\n/// {}", s.name).unwrap();
        writeln!(out, "pub const {}: Expected = Expected {{", s.id).unwrap();
        writeln!(out, "    public_key: {},", bytes(&s.pk)).unwrap();
        writeln!(out, "    key: {},\n    load: {},\n    verify: {},\n    signed: [", s.key, s.load, s.verify).unwrap();
        for (d, p, _) in &s.signed[..BOARD_SIGNATURES] {
            writeln!(out, "        ({}, {p}),", bytes(d)).unwrap();
        }
        writeln!(out, "    ],\n    mean: {},\n    messages: {n},\n}};", st.mean.round() as u64).unwrap();
    }
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../hardware/esp32-stateless-bench/src/expected.rs");
    std::fs::write(path, out).unwrap();
    println!("wrote hardware/esp32-stateless-bench/src/expected.rs ({BOARD_SIGNATURES} signatures per key for the board)");
}
