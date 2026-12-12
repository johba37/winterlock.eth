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
//!
//! A request to move the admin key to new words (new-words) takes the new words' seed from
//! NEW_SEED (32 hex characters), where the app makes 12 new words: both keys sign the update.
//!
//! With PHONE_LOG=<file> it keeps the phone's log as the app does (the phone's crate,
//! `winterlock_admin`, on the admin device's rules): what the rules refuse is refused (exit 3, why
//! on stderr: under a number this key signed another operation for, what it signed); an answer is
//! written to the log (the whole log replaced, synced) and read back before it is printed; the same
//! request again is signed again, a move to new words shown again; a damaged log signs nothing
//! (exit 4). One admin key per log: the words that sign first, and the new words they move to.
//!
//!   ADMIN_SEED=… PHONE_LOG=… phone signed             the log: "owner number what" a line
//!   ADMIN_SEED=… PHONE_LOG=… phone again <n> [owner]  the answer this key gave under number n, again
//!   ADMIN_SEED=<new words' seed> PHONE_LOG=… phone finish   the new words of the pending move typed:
//!                                                  the log's key from here on
//!   ADMIN_SEED=… PHONE_LOG=… phone abandon            the pending move given up
#[path = "phone/companion.rs"]
mod companion;

use std::io::{Read, Write};

use winterlock_admin::{LogKind, Logged, Verdict, log_new, log_text, logged_answer, logged_request, read_log_file, read_request};
use winterlock_admin_tool::{KEY_TYPE, REQUEST_TYPE, SIGNATURE_TYPE};
use winterlock_core::{admin, hex};

/// The log, as the app reads it: damaged, the phone signs nothing (exit 4).
fn log() -> Option<(std::path::PathBuf, Vec<Logged>)> {
    let path = std::path::PathBuf::from(std::env::var_os("PHONE_LOG")?);
    // a write that didn't finish left its file: deleted, never read (a signature is outside memory
    // only in the log)
    let _ = std::fs::remove_file(path.with_extension("log.new"));
    let text = std::fs::read(&path).ok().map(|b| String::from_utf8_lossy(&b).into_owned());
    match read_log_file(text, started(&path).exists()) {
        Ok(l) => Some((path, l)),
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(4)
        }
    }
}

/// The marker the first write makes before the log: with it, a missing log is damage.
fn started(path: &std::path::Path) -> std::path::PathBuf {
    let mut p = path.as_os_str().to_owned();
    p.push(".started");
    p.into()
}

fn sync_dir(path: &std::path::Path) {
    std::fs::File::open(path.parent().unwrap()).unwrap().sync_all().unwrap();
}

/// As the app before its first signature: the empty log, then the marker, each synced.
fn prepare(path: &std::path::Path) {
    if started(path).exists() {
        return;
    }
    if !path.exists() {
        replace_log(path, vec![]);
    }
    std::fs::File::create(started(path)).unwrap().sync_all().unwrap();
    sync_dir(path);
}

/// The whole new log in a file of its own, synced, renamed over the log, the folder synced: as the app.
fn replace_log(path: &std::path::Path, records: Vec<Logged>) {
    let tmp = path.with_extension("log.new");
    let mut f = std::fs::File::create(&tmp).unwrap();
    f.write_all(log_text(records).as_bytes()).unwrap();
    f.sync_all().unwrap();
    std::fs::rename(&tmp, path).unwrap();
    sync_dir(path);
}

fn print_answer(cbor: &[u8]) {
    let mut enc = ur::Encoder::new(cbor, 200, SIGNATURE_TYPE).unwrap();
    for _ in 0..enc.fragment_count() {
        println!("{}", enc.next_part().unwrap().to_uppercase());
    }
}

/// What a logged request asks, in a few words.
fn what(rec: &Logged) -> String {
    match rec.kind {
        LogKind::Switch => return "the new words typed".into(),
        LogKind::Abandon => return "the move abandoned".into(),
        LogKind::Signed => {}
    }
    let v = logged_request(rec.clone()).unwrap().view();
    match v.kind {
        winterlock_admin::RequestKind::SetSlot => format!("slot {} holds key {}", v.slot, v.key),
        winterlock_admin::RequestKind::EmptySlot => format!("slot {} is emptied", v.slot),
        winterlock_admin::RequestKind::UpdateToNewWords => "the admin key moves to new words the phone made".into(),
        _ => format!("the admin key becomes {}", v.key),
    }
}

/// The new words' seed for a move to new words, as the app makes them.
fn new_seed() -> [u8; 16] {
    std::env::var("NEW_SEED")
        .ok()
        .and_then(|s| hex::decode_array(s.trim().trim_start_matches("0x")))
        .expect("NEW_SEED: 32 hex characters, for a move to new words")
}

fn main() {
    let seed: [u8; 16] = std::env::var("ADMIN_SEED")
        .ok()
        .and_then(|s| hex::decode_array(s.trim().trim_start_matches("0x")))
        .expect("ADMIN_SEED: 32 hex characters");
    let key = admin::admin_key(&seed).expect("the admin key");
    match std::env::args().nth(1).as_deref() {
        Some(cmd @ ("cold-setup" | "cold-sign")) => {
            if let Err(e) = companion::run(cmd, admin::admin_key_info(&key).unwrap()) {
                eprintln!("refused: {e}");
                std::process::exit(3);
            }
        }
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
            let new_seed = matches!(req.ask, admin::Ask::UpdateToNewWords { .. }).then(new_seed);
            let Some((path, logged)) = log() else {
                let new_key = new_seed.map(|s| admin::admin_key(&s).expect("the new words' key"));
                return print_answer(&admin::sign(&key, &req, new_key.as_ref()).expect("signed").to_cbor());
            };
            let k = winterlock_admin::AdminKey::from_seed(seed.to_vec()).unwrap();
            let r = read_request(text.trim().to_string()).unwrap();
            match k.verdict(logged.clone(), r.clone()).unwrap() {
                Verdict::Sign => {}
                Verdict::ShowAgain { rec } => return print_answer(&logged_answer(rec).unwrap().bytes()),
                Verdict::Refused { rec: Some(c), .. } => {
                    eprintln!("refused: under number {} this phone signed another operation for {}: {}", c.number, c.owner, what(&c));
                    std::process::exit(3);
                }
                Verdict::Refused { why, rec: None } => {
                    eprintln!("refused: {why}");
                    std::process::exit(3);
                }
            }
            prepare(&path);
            let new_key = new_seed.map(|s| winterlock_admin::AdminKey::from_seed(s.to_vec()).unwrap());
            let signed = k.sign(r.clone(), new_key).expect("signed");
            let new = log_new(logged.clone(), k.log_records(logged.clone(), r.clone(), signed.clone()).unwrap());
            if !new.is_empty() {
                replace_log(&path, [logged, new].concat());
            }
            // read back as the app does before it shows the answer: the rules sign it as the log is
            let (_, back) = log().unwrap();
            assert!(k.recorded(back, r, signed.clone()).unwrap(), "the log holds the answer");
            print_answer(&signed.bytes());
        }
        Some("signed") => {
            for r in log().expect("PHONE_LOG").1 {
                println!("{} {} {}", r.owner, r.number, what(&r));
            }
        }
        Some("again") => {
            let n: u64 = std::env::args().nth(2).and_then(|a| a.parse().ok()).expect("a number");
            let owner = std::env::args().nth(3);
            let k = winterlock_admin::AdminKey::from_seed(seed.to_vec()).unwrap();
            let rec = k
                .signed_list(log().expect("PHONE_LOG").1)
                .into_iter()
                .find(|r| r.number == n && owner.as_ref().is_none_or(|o| o.eq_ignore_ascii_case(&r.owner)))
                .expect("this key signed nothing under that number");
            print_answer(&logged_answer(rec).unwrap().bytes());
        }
        Some(what @ ("finish" | "abandon")) => {
            let k = winterlock_admin::AdminKey::from_seed(seed.to_vec()).unwrap();
            let (path, logged) = log().expect("PHONE_LOG");
            let recs = if what == "finish" { k.finish_records(logged.clone()) } else { k.abandon_records(logged.clone()) };
            match recs {
                Ok(new) => replace_log(&path, [logged, new].concat()),
                Err(e) => {
                    eprintln!("refused: {e}");
                    std::process::exit(3);
                }
            }
        }
        _ => {
            eprintln!("phone setup | phone sign | phone signed | phone again <number> [owner] | phone finish | phone abandon");
            std::process::exit(2);
        }
    }
}
