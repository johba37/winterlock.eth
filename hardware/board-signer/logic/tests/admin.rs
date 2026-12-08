//! The admin device (since 0.2.0): a board set up with 12 words as AdminOwner's admin key. Its key
//! and owner are the core's (admin::admin_key, admin::owner_address); it takes the phone's request
//! and answers with the phone's response, byte for byte; it signs one operation per number, across
//! restarts; and it refuses what a member's board does, and the other way round.

mod common;

use std::cell::RefCell;
use std::rc::Rc;

use common::*;
use winterlock_board::board::{EARLIER_ADMIN, NUMBER_USED, OTHER_OWNER, eight_eight};
use winterlock_board::input::Button::{Both, Left, Right};
use winterlock_board::proto::{self, Code, Reader, ty};
use winterlock_board::store::{How, Phase, Role, Store};
use winterlock_board::{Board, keys};
use winterlock_core::admin::{self, Ask, KeyRef, Op};
use winterlock_core::{leansphincs_f, phrase};

fn ledger() -> Rc<RefCell<Ledger>> {
    Rc::new(RefCell::new(Ledger::default()))
}

fn seed_of(words: &[String]) -> [u8; 16] {
    let w: Vec<&str> = words.iter().map(|s| s.as_str()).collect();
    phrase::from_words_12(&w.try_into().unwrap()).unwrap()
}

/// A set-up admin device at home: (board, its 12 words, its admin key).
fn admin_board(l: Rc<RefCell<Ledger>>) -> (TestBoard, Vec<String>, leansphincs_f::Key) {
    let mut b = boot(Shared::new(), l);
    let words = setup_admin(&mut b, 1, [9; 32], PIN);
    to_home(&mut b);
    let key = admin::admin_key(&seed_of(&words)).unwrap();
    (b, words, key)
}

fn set(owner: [u8; 20], number: u64, slot: u8, key: [u8; 32]) -> admin::Request {
    admin::Request { owner, number, ask: Ask::Op(Op::Set { slot, key: KeyRef::f(key) }) }
}

/// Asks for `req` and confirms it on the board: the response, or the error's (code, text).
fn admin_sign(b: &mut TestBoard, id: u16, req: &admin::Request) -> Result<admin::Response, (u8, String)> {
    request(b, ty::ADMIN_SIGN, id, &admin_payload(req));
    if answer(b, id).is_none() {
        confirm(b);
    }
    let f = answer(b, id).expect("an answer").clone();
    // back to rest after the result page
    if b.screen().right == "next >" && (title(b) == "Signed" || title(b) == "Refused") {
        b.button(Right);
    }
    match f.ty {
        ty::A_ADMIN_SIGNED => Ok(parse_admin_signed(&f.payload)),
        ty::A_ERROR => Err(parse_error(&f.payload)),
        t => panic!("answer type {t:#x}"),
    }
}

/// STATUS's level, flags, key and owner.
fn status(b: &mut TestBoard, id: u16) -> (u8, u8, [u8; 32], [u8; 20]) {
    request(b, ty::STATUS, id, b"");
    let f = answer(b, id).unwrap();
    let mut r = Reader::new(&f.payload);
    let level = r.u8().unwrap();
    let n = r.u8().unwrap() as usize;
    r.take(n).unwrap();
    let _state = r.u8().unwrap();
    let _busy = r.u8().unwrap();
    let flags = r.u8().unwrap();
    (level, flags, r.arr().unwrap(), r.arr().unwrap())
}

#[test]
fn setup_gives_the_cores_admin_key_and_owner() {
    let (mut b, words, key) = admin_board(ledger());
    assert_eq!(words.len(), 12);
    let pk = key.public_key();
    let owner = admin::owner_address(&KeyRef::f(pk)).unwrap();
    let id = parse_identity(&answer(&b, 1).unwrap().payload);
    assert_eq!((id.member_key, id.owner, id.how), (pk, owner, How::Setup as u8));
    assert_eq!(b.store.identity().unwrap().role, Role::Admin);
    // STATUS: level 2, the admin flag, the admin key and its owner
    let (level, flags, k, o) = status(&mut b, 2);
    // bit 0 is the test hooks', in that build
    assert_eq!((level, flags & !1, k, o), (proto::LEVEL, 4, pk, owner));
    // ADMIN_INFO: what the phone's setup code carries
    request(&mut b, ty::ADMIN_INFO, 3, b"");
    let f = answer(&b, 3).unwrap();
    assert_eq!(f.ty, ty::A_ADMIN_INFO);
    assert_eq!(parse_admin_info(&f.payload), admin::admin_key_info(&key).unwrap());
    let mut r = Reader::new(&f.payload);
    let n = r.u16().unwrap() as usize;
    assert_eq!(r.take(n).unwrap(), admin::admin_key_info(&key).unwrap().to_cbor());
    // home says what it is
    assert_eq!(text(&b)[1], "Admin device.");
}

#[test]
fn it_signs_the_phones_answer_and_one_operation_per_number() {
    let l = ledger();
    let (mut b, words, key) = admin_board(l.clone());
    let owner = b.store.identity().unwrap().owner;
    let device = [0x11; 32];
    let req = set(owner, 1, 1, device);

    // the pages: owner and number, the slot's check code, then the confirmation
    request(&mut b, ty::ADMIN_SIGN, 2, &admin_payload(&req));
    assert_eq!(title(&b), "Admin operation");
    assert!(text(&b).contains(&eight_eight(&owner)), "{:?}", text(&b));
    assert!(text(&b).contains(&"Operation no. 1".to_string()));
    b.button(Right);
    assert_eq!(title(&b), "Slot 1: new key");
    let code = phrase::check_code_text(&owner, 1, &device);
    let shown = text(&b)[2..].join(" ");
    assert!(shown.contains(&code), "{shown:?} shows {code:?}");
    b.button(Right);
    assert_eq!(title(&b), "Sign it?");
    b.button(Both);
    let f = answer(&b, 2).expect("signed").clone();
    assert_eq!(f.ty, ty::A_ADMIN_SIGNED);
    let resp = parse_admin_signed(&f.payload);
    // the same bytes the phone's answer has: the signature is deterministic
    let phone = admin::sign(&key, &req, None).unwrap();
    assert_eq!(resp.to_cbor(), phone.to_cbor());
    assert!(admin::check(&resp).unwrap().signature);
    b.button(Right);

    // the same operation again: signed again, the same bytes
    assert_eq!(admin_sign(&mut b, 3, &req).unwrap().to_cbor(), phone.to_cbor());
    // another operation under number 1: refused before any page
    let other = set(owner, 1, 1, [0x22; 32]);
    request(&mut b, ty::ADMIN_SIGN, 4, &admin_payload(&other));
    assert_eq!(parse_error(&answer(&b, 4).unwrap().payload), (Code::Refused as u8, NUMBER_USED.to_string()));
    b.button(Right);
    // number 2 takes it
    let r2 = admin_sign(&mut b, 5, &set(owner, 2, 1, [0x22; 32])).unwrap();
    assert_eq!(r2.number, 2);
    assert_eq!(b.store.admin_ops().iter().map(|o| o.0).collect::<Vec<_>>(), vec![1, 2]);
    assert_eq!(text(&b)[3], "2 operations signed");

    // after a restart: the log is still there
    let shared = Shared::from(b.platform.flash.snapshot());
    let mut b = Board::new(shared.clone(), TestPlatform::new(shared, l.clone()), "test").unwrap();
    // locked: no signature, but the admin key's payload is public
    request(&mut b, ty::ADMIN_SIGN, 6, &admin_payload(&req));
    assert_eq!(parse_error(&answer(&b, 6).unwrap().payload).0, Code::Locked as u8);
    request(&mut b, ty::ADMIN_INFO, 7, b"");
    assert_eq!(answer(&b, 7).unwrap().ty, ty::A_ADMIN_INFO);
    unlock(&mut b, PIN);
    assert_eq!(admin_sign(&mut b, 8, &other), Err((Code::Refused as u8, NUMBER_USED.to_string())));
    assert_eq!(admin_sign(&mut b, 9, &req).unwrap().to_cbor(), phone.to_cbor());
    l.borrow().assert_no_reuse();
    assert_eq!(l.borrow().admin.len(), 2);
    let _ = words;
}

#[test]
fn what_an_admin_device_refuses() {
    let (mut b, _, _) = admin_board(ledger());
    let owner = b.store.identity().unwrap().owner;
    // another owner
    let mut other_owner = owner;
    other_owner[0] ^= 1;
    assert_eq!(admin_sign(&mut b, 2, &set(other_owner, 1, 1, [1; 32])), Err((Code::Refused as u8, OTHER_OWNER.to_string())));
    // new words for an update: not on this board
    let nw = admin::Request { owner, number: 1, ask: Ask::UpdateToNewWords { reset: false } };
    assert_eq!(admin_sign(&mut b, 3, &nw).unwrap_err().0, Code::Refused as u8);
    // a member's requests
    for (i, (t, p)) in [(ty::GAS_KEY, vec![]), (ty::TREES, vec![]), (ty::ENROL, enrol_payload(1, &[2; 20], 0))].into_iter().enumerate() {
        let id = 10 + i as u16;
        request(&mut b, t, id, &p);
        let (code, text) = parse_error(&answer(&b, id).unwrap().payload);
        assert_eq!(code, Code::Refused as u8);
        assert!(text.contains("admin device"), "{text}");
    }
    // a request rejected on the board: nothing recorded, the number still free
    request(&mut b, ty::ADMIN_SIGN, 20, &admin_payload(&set(owner, 1, 2, [3; 32])));
    b.button(Left);
    assert_eq!(parse_error(&answer(&b, 20).unwrap().payload).0, Code::Rejected as u8);
    assert!(b.store.admin_ops().is_empty());
    b.button(Right);
    // an unparsable request
    let mut p = admin_payload(&set(owner, 1, 1, [1; 32]));
    p.truncate(p.len() - 1);
    request(&mut b, ty::ADMIN_SIGN, 21, &p);
    assert_eq!(parse_error(&answer(&b, 21).unwrap().payload).0, Code::BadPayload as u8);
    // nothing has left
    assert!(b.platform.sent.iter().all(|f| f.ty != ty::A_ADMIN_SIGNED));
}

#[test]
fn the_pages_of_each_operation() {
    let (mut b, _, key) = admin_board(ledger());
    let owner = b.store.identity().unwrap().owner;
    let pages = |b: &mut TestBoard, id: u16, req: &admin::Request| -> Vec<String> {
        request(b, ty::ADMIN_SIGN, id, &admin_payload(req));
        let mut titles = vec![title(b)];
        while b.screen().right == "next >" {
            b.button(Right);
            titles.push(title(b));
        }
        // reject from the last page: back to the first, then left
        while title(b) != "Admin operation" {
            b.button(Left);
        }
        b.button(Left);
        b.button(Right);
        titles
    };
    let empty = admin::Request { owner, number: 1, ask: Ask::Op(Op::Set { slot: 2, key: KeyRef::NONE }) };
    assert_eq!(pages(&mut b, 2, &empty), ["Admin operation", "Slot 2: empty", "Sign it?"]);
    let other = admin::Request { owner, number: 1, ask: Ask::Op(Op::Update { key: KeyRef::f([4; 32]), reset: true }) };
    assert_eq!(pages(&mut b, 3, &other), ["Admin operation", "New admin key", "Sign it?"]);
    let same = admin::Request { owner, number: 1, ask: Ask::Op(Op::Update { key: KeyRef::f(key.public_key()), reset: true }) };
    assert_eq!(pages(&mut b, 4, &same), ["Admin operation", "Admin key stays", "Sign it?"]);
    let odd = admin::Request { owner, number: 1, ask: Ask::Op(Op::Set { slot: 3, key: KeyRef { verifier: [7; 20], key: [8; 32] } }) };
    assert_eq!(pages(&mut b, 5, &odd), ["Admin operation", "Slot 3: new key", "Key's verifier", "Sign it?"]);
    assert!(b.store.admin_ops().is_empty());
    // an update to another key: the admin key's signature only, as the phone's
    let r = admin_sign(&mut b, 6, &other).unwrap();
    assert_eq!(r.new_key_signature, None);
    assert_eq!(r.to_cbor(), admin::sign(&key, &other, None).unwrap().to_cbor());
}

#[test]
fn recovery_from_the_12_words_and_a_member_board_refuses_admin_requests() {
    let (mut b, words, key) = admin_board(ledger());
    let owner = b.store.identity().unwrap().owner;
    admin_sign(&mut b, 2, &set(owner, 1, 1, [1; 32])).unwrap();
    // erase from the menu (Owner address, Erase this board, Back)
    b.button(Right);
    assert_eq!(title(&b), "Menu");
    b.button(Right);
    b.button(Both);
    assert_eq!(text(&b)[3], "your 12 words bring");
    b.button(Both);
    assert_eq!(b.store.phase(), Phase::Blank);
    b.button(Right);

    // recover as an admin device
    request(&mut b, ty::RECOVER, 3, &[1]);
    assert_eq!(text(&b)[1], "Enter your 12 words");
    b.button(Right);
    for w in &words {
        type_word(&mut b, w);
    }
    assert_eq!(title(&b), "Choose a PIN");
    b.button(Right);
    enter_pin(&mut b, PIN);
    enter_pin(&mut b, PIN);
    let id = parse_identity(&answer(&b, 3).unwrap().payload);
    assert_eq!((id.member_key, id.owner, id.how), (key.public_key(), owner, How::Recovered as u8));
    b.button(Right);
    assert_eq!(title(&b), "Recovered");
    assert_eq!(text(&b)[2], "operations starts");
    to_home(&mut b);
    // its log starts empty: a recovered board can't know what the lost one signed
    assert!(b.store.admin_ops().is_empty());

    // a member's board refuses the admin requests
    let mut m = boot(Shared::new(), ledger());
    setup(&mut m, 1, [3; 32], PIN);
    to_home(&mut m);
    assert_eq!(status(&mut m, 2).1 & 4, 0);
    for (id, t, p) in [(3, ty::ADMIN_INFO, vec![]), (4, ty::ADMIN_SIGN, admin_payload(&set(owner, 1, 1, [1; 32])))] {
        request(&mut m, t, id, &p);
        assert_eq!(parse_error(&answer(&m, id).unwrap().payload), (Code::Refused as u8, "this board isn't an admin device".to_string()));
    }
}

#[test]
fn an_admin_key_of_an_earlier_admin_owner_is_refused() {
    // a board whose stored owner isn't what this firmware computes for its key: AdminOwner's
    // bytes moved since it was set up
    let seed = [0x42u8; 16];
    let key = admin::admin_key(&seed).unwrap();
    let mut earlier = keys::admin_owner(&key.public_key()).unwrap();
    earlier[19] ^= 0x80;
    let flash = Shared::new();
    {
        let (mut store, _) = Store::open(flash.clone()).unwrap();
        let salt = [5u8; 32];
        store.setup(Role::Admin, &seed, How::Setup, &key.public_key(), key.kept_nodes(), &salt, &keys::pin_check(&salt, PIN), &earlier).unwrap();
    }
    let mut b = boot(flash, ledger());
    enter_pin(&mut b, PIN);
    assert_eq!(title(&b), "Older firmware");
    assert_eq!(b.store.phase(), Phase::Damaged(EARLIER_ADMIN));
    request(&mut b, ty::ADMIN_SIGN, 2, &admin_payload(&set(earlier, 1, 1, [1; 32])));
    let (code, text) = parse_error(&answer(&b, 2).unwrap().payload);
    assert_eq!(code, Code::Damaged as u8);
    assert!(text.contains("12 words"), "{text}");
}

/// The admin device's known answers for fixed words (tests/vectors/admin.json), from the core: the
/// key, the owner, ADMIN_INFO's CBOR, and two requests under one number with the responses the
/// phone gives. tools/qemu_flows.py recovers the firmware in QEMU from these words and checks its
/// answers against them byte for byte. `UPDATE_VECTORS=1 cargo test --release --test admin` writes
/// the file when the core's answers move (AdminOwner's address does while its bytes change).
#[test]
fn the_admin_vectors_are_the_cores() {
    use serde_json::json;
    let words = "legal winner thank year wave sausage worth useful legal winner thank yellow";
    let ws: Vec<&str> = words.split(' ').collect();
    let seed = phrase::from_words_12(&ws.clone().try_into().unwrap()).unwrap();
    let key = admin::admin_key(&seed).unwrap();
    let info = admin::admin_key_info(&key).unwrap();
    let h = winterlock_core::hex::encode;
    let reqs: Vec<admin::Request> = vec![set(info.owner, 1, 1, [0x11; 32]), set(info.owner, 1, 1, [0x22; 32]), set(info.owner, 2, 2, [0x33; 32])];
    let v = json!({
        "note": "from hardware/board-signer/logic/tests/admin.rs (the core's admin module); UPDATE_VECTORS=1 rewrites it",
        "words": words,
        "adminKey": h(&key.public_key()),
        "owner": h(&info.owner),
        "info": h(&info.to_cbor()),
        "requests": reqs.iter().map(|r| json!({
            "number": r.number,
            "cbor": h(&r.to_cbor()),
            "digest": h(&match r.ask { Ask::Op(op) => admin::digest(&r.owner, r.number, &op), _ => unreachable!() }),
            "response": h(&admin::sign(&key, r, None).unwrap().to_cbor()),
        })).collect::<Vec<_>>(),
    });
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/vectors/admin.json");
    let text = serde_json::to_string_pretty(&v).unwrap() + "\n";
    if std::env::var("UPDATE_VECTORS").is_ok() {
        std::fs::write(path, &text).unwrap();
    }
    assert_eq!(std::fs::read_to_string(path).expect("tests/vectors/admin.json: UPDATE_VECTORS=1 writes it"), text, "the vectors are the core's");

    // and the board recovered from those words gives the same answers
    let mut b = boot(Shared::new(), ledger());
    request(&mut b, ty::RECOVER, 1, &[1]);
    b.button(Right);
    for w in &ws {
        type_word(&mut b, w);
    }
    b.button(Right);
    enter_pin(&mut b, PIN);
    enter_pin(&mut b, PIN);
    to_home(&mut b);
    request(&mut b, ty::ADMIN_INFO, 2, b"");
    assert_eq!(parse_admin_info(&answer(&b, 2).unwrap().payload).to_cbor(), info.to_cbor());
    assert_eq!(admin_sign(&mut b, 3, &reqs[0]).unwrap().to_cbor(), admin::sign(&key, &reqs[0], None).unwrap().to_cbor());
}
