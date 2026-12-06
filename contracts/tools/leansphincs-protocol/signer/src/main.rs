//! Signs with leanVM's leanSPHINCS, for the Forge tests of the protocol key type.
//!
//! usage: leansphincs-protocol-signer diff <keys> <messages per key> <flips per signature> <out.json>
//!        leansphincs-protocol-signer owner <out.json> <keys> [<key>:<digest> ...]
//!        LEANSPHINCS_KEY_TAG=<32 bytes hex> leansphincs-protocol-signer tagged <key> [<digest> ...]
//!
//! `diff` writes, for each signature and for copies of it with one bit of the input flipped, the verifier's input
//! (key | message | signature) and leanVM's own `verify` verdict: test/LeanSphincsProtocolVerifier.t.sol checks that
//! the contract gives every case leanVM's verdict.
//!
//! `owner` writes the public keys of the first <keys> owner keys and their signatures of the given digests (32 bytes,
//! hex): test/ProtocolKeyOwner.t.sol and test/integration/SafeProtocolKeyOwner.t.sol take their signatures from it.
//! owner-fixture.sh asks the tests which digests they need.
//!
//! `tagged` prints, as JSON on stdout, the public key of key <key> of a secret tag and its signatures of the given
//! digests, each checked with leanVM's `verify`: for live trials (bench/protocol/live.py), whose keys must not follow
//! from public labels. Key i's secret is keccak256("leansphincs protocol vectors, tagged key" | tag | BE32(i)); the tag
//! comes from the environment, never from the arguments.
//!
//! Everything is derived from fixed labels, so a run is reproducible: key i's secret is
//! keccak256("leansphincs protocol vectors, key" | BE32(i)) (an owner key's: "..., owner key"), message j of key i
//! keccak256("... message" | BE32(i) | BE32(j)) (the first two of every key are the zero message and all ones), and
//! the flipped bits come from keccak256("... flip" | BE32(i) | BE32(j) | BE32(f)).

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

const COMMIT: &str = "f26be5b12a353776deca4bd44c5834c9bc773691";

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("diff") if args.len() == 6 => diff(&args[2..]),
        Some("owner") if args.len() >= 4 => owner(&args[2..]),
        Some("tagged") if args.len() >= 3 => tagged(&args[2..]),
        _ => panic!(
            "usage: leansphincs-protocol-signer diff <keys> <messages per key> <flips per signature> <out.json>\n       \
             leansphincs-protocol-signer owner <out.json> <keys> [<key>:<digest> ...]\n       \
             LEANSPHINCS_KEY_TAG=<32 bytes hex> leansphincs-protocol-signer tagged <key> [<digest> ...]"
        ),
    }
}

fn parse_hex32(s: &str) -> [u8; 32] {
    let s = s.strip_prefix("0x").unwrap_or(s);
    assert!(s.len() == 64, "a digest is 32 bytes of hex: {s}");
    core::array::from_fn(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap())
}

/// The owner keys' public keys and their signatures of the requested digests
fn owner(args: &[String]) {
    let keys: u32 = args[1].parse().unwrap();
    let secrets: Vec<[u8; 32]> = (0..keys).map(|i| h("owner key", &[i])).collect();
    let publics: Vec<String> = secrets
        .iter()
        .map(|sk| hex(&key_gen(sk).to_bytes()))
        .collect();
    let mut requests: Vec<(u32, [u8; 32])> = args[2..]
        .iter()
        .map(|r| {
            let (k, d) = r.split_once(':').expect("<key>:<digest>");
            let k: u32 = k.parse().unwrap();
            assert!(k < keys, "key {k} of {keys}");
            (k, parse_hex32(d))
        })
        .collect();
    requests.sort();
    requests.dedup();
    let signatures: Vec<String> = requests
        .iter()
        .map(|(k, digest)| {
            let sig = sign(&secrets[*k as usize], digest).to_bytes();
            let pk = key_gen(&secrets[*k as usize]);
            assert!(verify(&pk, digest, &LeanSphincsSignature::from_bytes(&sig)));
            eprintln!("key {k}, digest {}", hex(digest));
            format!(
                "{{\"key\":{k},\"digest\":\"{}\",\"signature\":\"{}\"}}",
                hex(digest),
                hex(&sig)
            )
        })
        .collect();
    let doc = format!(
        "{{\n \"source\": \"leanEthereum/leanVM {COMMIT}, crates/lean_sphincs: key_gen and sign, run by \
         contracts/tools/leansphincs-protocol/owner-fixture.sh; key i's secret is keccak256('leansphincs protocol \
         vectors, owner key' | BE32(i))\",\n \"commit\": \"{COMMIT}\",\n \"keys\": [\n  \"{}\"\n ],\n \
         \"signatures\": [\n  {}\n ]\n}}\n",
        publics.join("\",\n  \""),
        signatures.join(",\n  ")
    );
    std::fs::write(&args[0], doc).unwrap();
    eprintln!("{keys} keys, {} signatures", signatures.len());
}

/// A tagged key's public key and its signatures of the given digests, as JSON on stdout
fn tagged(args: &[String]) {
    let tag = parse_hex32(
        &std::env::var("LEANSPHINCS_KEY_TAG").expect("LEANSPHINCS_KEY_TAG: 32 bytes of hex"),
    );
    let index: u32 = args[0].parse().unwrap();
    let mut data = b"leansphincs protocol vectors, tagged key".to_vec();
    data.extend_from_slice(&tag);
    data.extend_from_slice(&index.to_be_bytes());
    let sk = keccak256::hash(&data);
    let pk = key_gen(&sk);
    let signatures: Vec<String> = args[1..]
        .iter()
        .map(|d| {
            let digest = parse_hex32(d);
            let sig = sign(&sk, &digest).to_bytes();
            assert!(verify(
                &pk,
                &digest,
                &LeanSphincsSignature::from_bytes(&sig)
            ));
            format!(
                "{{\"digest\":\"{}\",\"signature\":\"{}\"}}",
                hex(&digest),
                hex(&sig)
            )
        })
        .collect();
    println!(
        "{{\"commit\":\"{COMMIT}\",\"index\":{index},\"key\":\"{}\",\"signatures\":[{}]}}",
        hex(&pk.to_bytes()),
        signatures.join(",")
    );
}

/// Signatures with and without a flipped bit, and leanVM's verdicts
fn diff(args: &[String]) {
    let (keys, messages, flips): (u32, u32, u32) = (
        args[0].parse().unwrap(),
        args[1].parse().unwrap(),
        args[2].parse().unwrap(),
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
    let commit = COMMIT;
    let doc = format!(
        "{{\n \"source\": \"leanEthereum/leanVM {commit}, crates/lean_sphincs: sign and verify, run by \
         contracts/tools/leansphincs-protocol/signer diff {keys} {messages} {flips}; an input is key | message | signature; \
         a case flips one bit of the input (bit -1: none, bit b: byte b / 8, mask 0x80 >> b % 8) and gives leanVM's \
         verdict (1 verifies, 0 doesn't)\",\n \"commit\": \"{commit}\",\n \"inputs\": [\n  \"{}\"\n ],\n \"cases\": [\n  {}\n ]\n}}\n",
        signatures.join("\",\n  \""),
        cases.join(",\n  ")
    );
    std::fs::write(&args[3], doc).unwrap();
    eprintln!("{} signatures, {} cases", signatures.len(), cases.len());
}
