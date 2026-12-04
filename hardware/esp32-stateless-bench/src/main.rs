//! winterlock-core's two stateless key types on a classic ESP32, timed on one core with the
//! Keccak-f permutations each step took: leanSphincs-f at b = 13, stored from level 3 (the second
//! key type), and leanSphincs at b = 10 (the first), on the same eight messages. For each: making
//! the key, the key again from what a signer stores, eight signatures and one verification.
//! Every result is compared with what the same code gives on a PC (src/expected.rs, written by
//! core/examples/esp32_stateless_bench.rs). Serial, 115200 baud; the run ends with RESULT lines.
//! The seeds are public test values: nothing here is secret.

#![no_std]
#![no_main]
#![feature(asm_experimental_arch)]

extern crate alloc;

mod expected;
mod stack;

use alloc::format;
use alloc::vec;
use alloc::vec::Vec;
use core::hint::black_box;

use esp_backtrace as _;
use esp_hal::{
    clock::CpuClock,
    efuse, main,
    time::{Duration, Instant},
    xtensa_lx,
};
use esp_println::{print, println};
use winterlock_core::keccak::{self, keccak256};
use winterlock_core::{leansphincs, leansphincs_f};

use expected::{Expected, PART, SIGNATURES};

esp_bootloader_esp_idf::esp_app_desc!();

const NAME: &str = "winterlock-esp32-stateless-bench";
const VERSION: &str = env!("CARGO_PKG_VERSION");
const START_AFTER: Duration = Duration::from_secs(10);
const RATE_TIME: Duration = Duration::from_millis(2500);

/// The heap: the memory the bootloader used (96 KB) and a part of main DRAM.
const HEAP_RECLAIMED: usize = 96 * 1024;
const HEAP_MAIN: usize = 80 * 1024;

/// What one key type's run gave, in microseconds and permutations.
#[derive(Default, Clone, Copy)]
struct Times {
    key_us: u64,
    key_perms: u32,
    load_us: u64,
    sign_us: u64,
    sign_perms: u64,
    sign_max_us: u64,
    verify_us: u64,
    ok: bool,
}

/// Message j: m[i] = 7 i + 3, with its first 8 bytes replaced by j (little endian) for j > 0.
fn message(j: u64) -> [u8; 32] {
    let mut m: [u8; 32] = core::array::from_fn(|i| (7 * i + 3) as u8);
    if j > 0 {
        m[..8].copy_from_slice(&j.to_le_bytes());
    }
    m
}

/// Milliseconds with one decimal, as two integers.
fn ms(us: u64) -> (u64, u64) {
    (us / 1000, us % 1000 / 100)
}

fn per_second(perms: u64, us: u64) -> u64 {
    perms * 1_000_000 / us.max(1)
}

fn verdict(ok: bool) -> &'static str {
    if ok { "PASS" } else { "FAIL" }
}

/// One step's line: its time, its permutations, their rate and whether it gave the PC's values.
fn line(label: &str, us: u64, perms: u32, ok: bool) {
    let (a, b) = ms(us);
    println!(
        "  {:<28} {:>7}.{} ms  {:>8} perm  {:>6} perm/s  {}",
        label,
        a,
        b,
        perms,
        per_second(perms as u64, us),
        verdict(ok)
    );
}

/// keccak256 of 64 bytes, each digest the next input (a hash chain: one permutation per hash).
fn rate() -> u64 {
    let mut x = [0x5au8; 64];
    let mut n = 0u64;
    let t = Instant::now();
    while t.elapsed() < RATE_TIME {
        for _ in 0..64 {
            let d = keccak256(black_box(&x));
            x[..32].copy_from_slice(&d);
            x[32..].copy_from_slice(&d);
        }
        n += 64;
    }
    black_box(x);
    per_second(n, t.elapsed().as_micros())
}

/// keccak256 of the empty input, and the end of a chain of 1,000 hashes from 32 zero bytes.
fn self_test() -> bool {
    let mut x = [0u8; 32];
    for _ in 0..1000 {
        x = keccak256(&x);
    }
    keccak256(&[]) == EMPTY && x == expected::CHAIN_END
}

const EMPTY: [u8; 32] = [
    0xc5, 0xd2, 0x46, 0x01, 0x86, 0xf7, 0x23, 0x3c, 0x92, 0x7e, 0x7d, 0xb2, 0xdc, 0xc7, 0x03, 0xc0, 0xe5, 0x00, 0xb6,
    0x53, 0xca, 0x82, 0x27, 0x3b, 0x7b, 0xfa, 0xd8, 0x04, 0x5d, 0x85, 0xa4, 0x70,
];

/// The eight signatures and the verification of the first, with the summary lines.
fn signatures(
    t: &mut Times,
    e: &Expected,
    sign: impl Fn(&[u8; 32]) -> Vec<u8>,
    verify: impl Fn(&[u8; 32], &[u8]) -> bool,
) {
    for j in 0..SIGNATURES {
        let m = message(j as u64);
        keccak::reset_permutations();
        let t0 = Instant::now();
        let sig = sign(&m);
        let us = t0.elapsed().as_micros();
        let perms = keccak::permutations();
        let ok = keccak256(&sig) == e.signed[j].0 && perms == e.signed[j].1;
        t.ok &= ok;
        t.sign_us += us;
        t.sign_perms += perms as u64;
        t.sign_max_us = t.sign_max_us.max(us);
        line(&format!("signature {}", j), us, perms, ok);
        if j == 0 {
            keccak::reset_permutations();
            let t0 = Instant::now();
            let valid = verify(&m, &sig);
            t.verify_us = t0.elapsed().as_micros();
            let perms = keccak::permutations();
            let ok = valid && perms == e.verify;
            t.ok &= ok;
            line("verification", t.verify_us, perms, ok);
        }
    }
    let (a, b) = ms(t.sign_us / SIGNATURES as u64);
    let (c, d) = ms(t.sign_max_us);
    println!(
        "  signatures: mean {}.{} ms, max {}.{} ms, mean {} perm, {} perm/s",
        a,
        b,
        c,
        d,
        t.sign_perms / SIGNATURES as u64,
        per_second(t.sign_perms, t.sign_us)
    );
    // these messages are a small sample: the mean over many, at this run's rate
    let (a, b) = ms(e.mean as u64 * t.sign_us / t.sign_perms.max(1));
    println!("  at this rate, the mean over {} messages ({} perm): {}.{} ms", e.messages, e.mean, a, b);
}

/// leanSphincs-f at b = 13, stored from level 3: the second key type.
fn run_f() -> Times {
    let e = &expected::F;
    let mut t = Times { ok: true, ..Times::default() };
    let seed: [u8; 32] = core::array::from_fn(|i| (41 * i + 7) as u8);
    let (b, c) = (leansphincs_f::DEFAULT_B, leansphincs_f::DEFAULT_KEPT_LEVEL);
    println!();
    println!(
        "leanSphincs-f, b = {}, stored from level {}: k = {}, a = {}, target sum {}; signature {} bytes",
        b,
        c,
        leansphincs_f::K,
        leansphincs_f::A,
        leansphincs_f::TARGET,
        leansphincs_f::SIG_BYTES
    );

    // The key: its kept nodes in parts (a dot for each), then the levels above them.
    let Ok(plan) = leansphincs_f::plan(&seed, b, c) else {
        println!("  no plan for this key  FAIL");
        t.ok = false;
        return t;
    };
    let mut kept = vec![[0u8; leansphincs_f::NB]; plan.count as usize];
    print!("  making the key, {} nodes of level {} in parts of {}: ", plan.count, c, PART);
    keccak::reset_permutations();
    let mut us = 0;
    for (i, part) in kept.chunks_mut(PART).enumerate() {
        let t0 = Instant::now();
        leansphincs_f::nodes(&plan.p, &seed, c, plan.first + (i * PART) as u32, part);
        us += t0.elapsed().as_micros();
        print!(".");
    }
    println!();
    let t0 = Instant::now();
    let key = leansphincs_f::Key::from_nodes(&seed, b, c, kept);
    t.key_us = us + t0.elapsed().as_micros();
    t.key_perms = keccak::permutations();
    let Ok(key) = key else {
        println!("  no key from these nodes  FAIL");
        t.ok = false;
        return t;
    };
    let ok = key.public_key() == e.public_key && t.key_perms == e.key;
    t.ok &= ok;
    line("key generation", t.key_us, t.key_perms, ok);

    // The key again from the nodes a signer stores, as after a restart.
    let kept = key.kept_nodes().to_vec();
    drop(key);
    keccak::reset_permutations();
    let t0 = Instant::now();
    let key = leansphincs_f::Key::from_nodes(&seed, b, c, kept);
    t.load_us = t0.elapsed().as_micros();
    let perms = keccak::permutations();
    let Ok(key) = key else {
        println!("  no key from its stored nodes  FAIL");
        t.ok = false;
        return t;
    };
    let pk = key.public_key();
    let ok = pk == e.public_key && perms == e.load;
    t.ok &= ok;
    line("key from its stored nodes", t.load_us, perms, ok);

    signatures(&mut t, e, |m| key.sign(m).unwrap_or_default(), |m, sig| leansphincs_f::verify(&pk, m, sig));
    t
}

/// leanSphincs at b = 10, its leaves stored: the first key type.
fn run_first() -> Times {
    let e = &expected::FIRST;
    let mut t = Times { ok: true, ..Times::default() };
    let seed: [u8; 32] = core::array::from_fn(|i| (37 * i + 11) as u8);
    let b = leansphincs::DEFAULT_B;
    println!();
    println!(
        "leanSphincs, b = {}, its leaves stored: k = {}, a = {}, target sum {}; signature {} bytes",
        b,
        leansphincs::K,
        leansphincs::A,
        leansphincs::TARGET,
        leansphincs::SIG_BYTES
    );

    let Ok(plan) = leansphincs::plan(&seed, b) else {
        println!("  no plan for this key  FAIL");
        t.ok = false;
        return t;
    };
    let mut kept = vec![[0u8; leansphincs::NB]; plan.count as usize];
    print!("  making the key, {} leaves in parts of {}: ", plan.count, PART);
    keccak::reset_permutations();
    let mut us = 0;
    for (i, part) in kept.chunks_mut(PART).enumerate() {
        let t0 = Instant::now();
        leansphincs::leaves(&plan.p, &seed, plan.first + (i * PART) as u32, part);
        us += t0.elapsed().as_micros();
        print!(".");
    }
    println!();
    let t0 = Instant::now();
    let key = leansphincs::Key::from_leaves(&seed, b, kept);
    t.key_us = us + t0.elapsed().as_micros();
    t.key_perms = keccak::permutations();
    let Ok(key) = key else {
        println!("  no key from these leaves  FAIL");
        t.ok = false;
        return t;
    };
    let ok = key.public_key() == e.public_key && t.key_perms == e.key;
    t.ok &= ok;
    line("key generation", t.key_us, t.key_perms, ok);

    let kept = key.kept_leaves().to_vec();
    drop(key);
    keccak::reset_permutations();
    let t0 = Instant::now();
    let key = leansphincs::Key::from_leaves(&seed, b, kept);
    t.load_us = t0.elapsed().as_micros();
    let perms = keccak::permutations();
    let Ok(key) = key else {
        println!("  no key from its stored leaves  FAIL");
        t.ok = false;
        return t;
    };
    let pk = key.public_key();
    let ok = pk == e.public_key && perms == e.load;
    t.ok &= ok;
    line("key from its stored leaves", t.load_us, perms, ok);

    signatures(&mut t, e, |m| key.sign(m), |m, sig| leansphincs::verify(&pk, m, sig));
    t
}

#[main]
fn main() -> ! {
    let _p = esp_hal::init(esp_hal::Config::default().with_cpu_clock(CpuClock::max()));
    esp_alloc::heap_allocator!(#[esp_hal::ram(reclaimed)] size: HEAP_RECLAIMED);
    esp_alloc::heap_allocator!(size: HEAP_MAIN);
    stack::paint();

    println!();
    println!("{} {}", NAME, VERSION);
    println!("winterlock-core: leansphincs_f and leansphincs, keccak256 over {}'s Keccak-f", keccak::backend().name());
    let rev = efuse::chip_revision();
    println!(
        "chip: ESP32 ({:?}), Xtensa LX6, {} cores, silicon revision v{}.{}",
        efuse::chip_type(),
        efuse::core_count(),
        rev.major,
        rev.minor
    );
    let mhz = esp_hal::clock::cpu_clock().as_mhz();
    let measured = measure_mhz();
    println!("cpu clock: {} MHz set, {} MHz measured against the APB timer; one core used", mhz, measured);
    println!("heap: {} bytes", esp_alloc::HEAP.stats().size);
    println!("starts in 10 s; the run takes about 7 minutes, more than 3 of them for the leanSphincs-f key");
    let t = Instant::now();
    while t.elapsed() < START_AFTER {}
    let started = Instant::now();

    println!();
    println!("keccak256: one permutation per hash of 64 bytes");
    let mut ok = self_test();
    let bare = rate();
    println!("  {:<28} {:>6} perm/s  {}", "hash chain", bare, verdict(ok));

    let f = run_f();
    let first = run_first();
    ok &= f.ok && first.ok;

    let heap = esp_alloc::HEAP.stats();
    let (s, s_size) = stack::used();
    println!();
    println!("memory");
    println!("  heap: peak {} of {} bytes, {} in use now", heap.max_usage, heap.size, heap.current_usage);
    println!("  stack: peak {} of {} bytes", s, s_size);
    println!();
    println!("run took {} s", started.elapsed().as_secs());
    println!(
        "RESULT {} {} rev=v{}.{} mhz={} checks={} keccak={} perm_s={} heap_peak={} stack_peak={}",
        NAME,
        VERSION,
        rev.major,
        rev.minor,
        measured,
        verdict(ok),
        keccak::backend().name(),
        bare,
        heap.max_usage,
        s
    );
    for (name, t, e) in [("leansphincs-f-b13", &f, &expected::F), ("leansphincs-b10", &first, &expected::FIRST)] {
        println!(
            "RESULT {} key_ms={} key_perm={} load_ms={} sign_mean_ms={} sign_max_ms={} sign_mean_perm={} sign_perm_s={} verify_ms={} signatures={} mean_of_{}_ms={}",
            name,
            (t.key_us + 500) / 1000,
            t.key_perms,
            (t.load_us + 500) / 1000,
            (t.sign_us / SIGNATURES as u64 + 500) / 1000,
            (t.sign_max_us + 500) / 1000,
            t.sign_perms / SIGNATURES as u64,
            per_second(t.sign_perms, t.sign_us),
            (t.verify_us + 500) / 1000,
            SIGNATURES,
            e.messages,
            (e.mean as u64 * t.sign_us / t.sign_perms.max(1) + 500) / 1000
        );
    }
    println!("done. Press EN to run again.");
    loop {
        core::hint::spin_loop();
    }
}

/// The CPU clock in MHz, from the cycle counter over 100 ms of the APB timer.
fn measure_mhz() -> u64 {
    let c0 = xtensa_lx::timer::get_cycle_count();
    let t = Instant::now();
    while t.elapsed() < Duration::from_millis(100) {}
    let c1 = xtensa_lx::timer::get_cycle_count();
    let us = t.elapsed().as_micros().max(1);
    c1.wrapping_sub(c0) as u64 / us
}
