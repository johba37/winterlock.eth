//! Cases for the differential test of the leanSphincs-f specification (`formal/lsf`): calls as the owner makes them,
//! key | message | signature, each with the verdict of the Rust core's `leansphincs_f::verify`. One case per line: the
//! call's hex, a space, and `1` (valid) or `0`.
//!
//! The keys and messages are fixed public test values; the changes are drawn from a fixed-seed generator, so the
//! output is the same on every run. For each key and message: the signature itself, then copies with one byte of the
//! call changed, the counter replaced, a 160-byte region replaced, and the signature cut or extended.
//!
//! usage: cargo run --release -- [keys] [messages per key] > cases.txt   (defaults 3 and 16)

use winterlock_core::hex::encode0x;
use winterlock_core::keccak::keccak256_parts;
use winterlock_core::leansphincs_f::{self as f, Key};

/// xorshift64*, for reproducible changes
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

fn emit(call: &[u8]) {
    let (pk, rest) = call.split_at(32);
    let (m, sig) = rest.split_at(32);
    let valid = f::verify(pk.try_into().unwrap(), m.try_into().unwrap(), sig);
    println!("{} {}", encode0x(call), valid as u8);
}

fn main() {
    let args: Vec<usize> = std::env::args().skip(1).map(|a| a.parse().expect("a number")).collect();
    let keys = *args.first().unwrap_or(&3) as u32;
    let messages = *args.get(1).unwrap_or(&16) as u32;
    let mut rng = Rng(0x6c73_662d_6765_6e31);
    for s in 0..keys {
        let seed = keccak256_parts(&[b"lsf differential test seed", &s.to_be_bytes()]);
        let key = Key::new(&seed, f::DEFAULT_B, f::DEFAULT_KEPT_LEVEL).expect("a key");
        let pk = key.public_key();
        for i in 0..messages {
            let m = keccak256_parts(&[b"lsf differential test message", &s.to_be_bytes(), &i.to_be_bytes()]);
            let sig = key.sign(&m).expect("a signature");
            let call: Vec<u8> = [&pk[..], &m[..], &sig[..]].concat();
            emit(&call);
            // one byte of the call changed
            for _ in 0..4 {
                let mut c = call.clone();
                let at = rng.below(c.len());
                c[at] ^= 1 + rng.below(255) as u8;
                emit(&c);
            }
            // the counter replaced (bytes 64 + 3216 ..)
            for _ in 0..2 {
                let mut c = call.clone();
                c[3280..3284].copy_from_slice(&(rng.next() as u32).to_le_bytes());
                emit(&c);
            }
            // a 160-byte region of the signature replaced
            let mut c = call.clone();
            let at = 64 + rng.below(f::SIG_BYTES - 160);
            for b in &mut c[at..at + 160] {
                *b = rng.next() as u8;
            }
            emit(&c);
            // the signature cut or extended
            let mut c = call.clone();
            let n = 1 + rng.below(32);
            if rng.next() & 1 == 1 {
                c.truncate(c.len() - n);
            } else {
                c.extend((0..n).map(|_| rng.next() as u8));
            }
            emit(&c);
        }
    }
}
