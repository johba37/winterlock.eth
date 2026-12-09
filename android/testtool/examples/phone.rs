//! Plays the phone in tests: the admin key of a 16-byte seed shows its setup code, or signs a
//! request. Never with a real phrase's seed: the seed is read from the environment.
//!
//!   ADMIN_SEED=<32 hex characters> phone setup     prints the setup code (ur:winterlock-admin-key)
//!   ADMIN_SEED=<32 hex characters> phone sign      reads a request's text on stdin, prints the
//!                                                  answer's animated code, one part a line (as the
//!                                                  phone shows them: 200 bytes a part)
//!
//! A request to make this key another owner's admin key (as-new-key) is signed as the phone signs
//! it: by this key alone, as the new key, and refused for the owner this key already is the admin
//! key of. The computer joins that half with the current admin key's (`join_update`).
use std::io::Read;

use winterlock_admin_tool::{KEY_TYPE, REQUEST_TYPE, SIGNATURE_TYPE};
use winterlock_core::{admin, hex};

fn main() {
    let seed: [u8; 16] = std::env::var("ADMIN_SEED")
        .ok()
        .and_then(|s| hex::decode_array(s.trim().trim_start_matches("0x")))
        .expect("ADMIN_SEED: 32 hex characters");
    let key = admin::admin_key(&seed).expect("the admin key");
    match std::env::args().nth(1).as_deref() {
        Some("setup") => {
            let info = admin::admin_key_info(&key).unwrap();
            println!("{}", ur::ur::encode(&info.to_cbor(), &ur::Type::Custom(KEY_TYPE)).to_uppercase());
        }
        Some("sign") => {
            let mut text = String::new();
            std::io::stdin().read_to_string(&mut text).unwrap();
            let t = text.trim().to_ascii_lowercase();
            assert!(t.starts_with(&format!("ur:{REQUEST_TYPE}/")), "not a request");
            let (_, cbor) = ur::ur::decode(&t).expect("a single-part request");
            let req = admin::Request::from_cbor(&cbor).expect("a request the phone reads");
            let resp = admin::sign(&key, &req, None).expect("signed");
            let mut enc = ur::Encoder::new(&resp.to_cbor(), 200, SIGNATURE_TYPE).unwrap();
            for _ in 0..enc.fragment_count() {
                println!("{}", enc.next_part().unwrap().to_uppercase());
            }
        }
        _ => {
            eprintln!("phone setup | phone sign");
            std::process::exit(2);
        }
    }
}
