//! Signs messages with leanVM's leanSPHINCS and writes, for each signature and for copies of it with one bit of the
//! input flipped, the verifier's input (key | message | signature) and leanVM's own `verify` verdict. The Forge test
//! (test/LeanSphincsProtocolVerifier.t.sol) checks that the contract gives every case leanVM's verdict.
//!
//! usage: leansphincs-protocol-signer <keys> <messages per key> <flips per signature> <out.json>
//!
//! Everything is derived from fixed labels, so a run is reproducible: key i's secret is
//! keccak256("leansphincs protocol vectors, key" | BE32(i)), message j of key i keccak256("... message" | BE32(i) |
//! BE32(j)) (the first two of every key are the zero message and all ones), and the flipped bits come from
//! keccak256("... flip" | BE32(i) | BE32(j) | BE32(f)).

use lean_sphincs::{LeanSphincsPublicKey, LeanSphincsSignature, key_gen, sign, verify};
use std::fmt::Write as _;

const KEY_LEN: usize = 32;
const MSG_LEN: usize = 32;

fn h(label: &str, parts: &[u32]) -> [u8; 32] {
    let mut data = format!("leansphincs protocol vectors, {label}").into_bytes();
    for p in parts {
        data.extend_from_slice(&p.to_be_bytes());
    }
    keccak256::hash(&data)
}

fn hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(2 + 2 * bytes.len());
    s.push_str("0x");
    for b in bytes {
        write!(s, "{b:02x}").unwrap();
    }
    s
}

/// leanVM's verdict on an input of the right length.
fn lean_vm_verify(input: &[u8]) -> bool {
    let pk = LeanSphincsPublicKey::from_bytes(input[..KEY_LEN].try_into().unwrap());
    let msg: [u8; MSG_LEN] = input[KEY_LEN..KEY_LEN + MSG_LEN].try_into().unwrap();
    let sig = LeanSphincsSignature::from_bytes(input[KEY_LEN + MSG_LEN..].try_into().unwrap());
    verify(&pk, &msg, &sig)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    assert!(
        args.len() == 5,
        "usage: leansphincs-protocol-signer <keys> <messages per key> <flips per signature> <out.json>"
    );
    let (keys, messages, flips): (u32, u32, u32) = (
        args[1].parse().unwrap(),
        args[2].parse().unwrap(),
        args[3].parse().unwrap(),
    );

    let mut signatures = Vec::new();
    let mut cases = Vec::new();
    for i in 0..keys {
        let sk = h("key", &[i]);
        let pk = key_gen(&sk).to_bytes();
        for j in 0..messages {
            let msg: [u8; MSG_LEN] = match j {
                0 => [0; MSG_LEN],
                1 => [0xff; MSG_LEN],
                _ => h("message", &[i, j]),
            };
            let sig = sign(&sk, &msg).to_bytes();
            let mut input = Vec::with_capacity(KEY_LEN + MSG_LEN + sig.len());
            input.extend_from_slice(&pk);
            input.extend_from_slice(&msg);
            input.extend_from_slice(&sig);
            assert!(lean_vm_verify(&input), "leanVM's own signature verifies");
            let s = signatures.len();
            cases.push(format!("{{\"signature\":{s},\"bit\":-1,\"result\":1}}"));
            for f in 0..flips {
                let r = h("flip", &[i, j, f]);
                let bit = (u64::from_be_bytes(r[..8].try_into().unwrap())
                    % (8 * input.len() as u64)) as usize;
                let mut flipped = input.clone();
                flipped[bit / 8] ^= 0x80 >> (bit % 8);
                let result = u8::from(lean_vm_verify(&flipped));
                cases.push(format!(
                    "{{\"signature\":{s},\"bit\":{bit},\"result\":{result}}}"
                ));
            }
            signatures.push(hex(&input));
            eprintln!("key {i}, message {j}");
        }
    }
    let commit = "f26be5b12a353776deca4bd44c5834c9bc773691";
    let doc = format!(
        "{{\n \"source\": \"leanEthereum/leanVM {commit}, crates/lean_sphincs: sign and verify, run by \
         contracts/tools/leansphincs-protocol/signer {keys} {messages} {flips}; an input is key | message | signature; \
         a case flips one bit of the input (bit -1: none, bit b: byte b / 8, mask 0x80 >> b % 8) and gives leanVM's \
         verdict (1 verifies, 0 doesn't)\",\n \"commit\": \"{commit}\",\n \"inputs\": [\n  \"{}\"\n ],\n \"cases\": [\n  {}\n ]\n}}\n",
        signatures.join("\",\n  \""),
        cases.join(",\n  ")
    );
    std::fs::write(&args[4], doc).unwrap();
    eprintln!("{} signatures, {} cases", signatures.len(), cases.len());
}
