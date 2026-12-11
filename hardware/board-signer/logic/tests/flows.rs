//! Every flow of the board, natively, through its buttons and its USB messages: setup, unlock,
//! wrong PINs, recovery, erase, the requests a board must refuse, and a board that an earlier
//! firmware set up as a member's signer. `admin.rs` checks the admin operations themselves.

mod common;

use std::cell::RefCell;
use std::rc::Rc;

use common::*;
use winterlock_board::board::EARLIER_MEMBER;
use winterlock_board::input::Button::{Both, Left, Right};
use winterlock_board::keys;
use winterlock_board::proto::{Code, Reader, ty};
use winterlock_board::store::Phase;
use winterlock_core::admin::{self, Ask, KeyRef, Op};
use winterlock_core::phrase;

fn ledger() -> Rc<RefCell<Ledger>> {
    Rc::new(RefCell::new(Ledger::default()))
}

fn seed_of(words: &[String]) -> [u8; 16] {
    let w: Vec<&str> = words.iter().map(|s| s.as_str()).collect();
    phrase::from_words_12(&w.try_into().unwrap()).unwrap()
}

/// A set-up admin device at home: (board, its 12 words, its identity).
fn ready_board(l: Rc<RefCell<Ledger>>) -> (TestBoard, Vec<String>, Identity) {
    let mut b = boot(Shared::new(), l);
    let words = setup(&mut b, 1, [9; 32], PIN);
    let id = parse_identity(&answer(&b, 1).unwrap().payload);
    to_home(&mut b);
    (b, words, id)
}

fn op(owner: [u8; 20], number: u64, key: u8) -> admin::Request {
    admin::Request { owner, number, ask: Ask::Op(Op::Set { slot: 1, was: KeyRef::NONE, key: KeyRef::f([key; 32]) }) }
}

/// Asks for `req` and confirms it on the board: the response, or the error's (code, text).
fn sign(b: &mut TestBoard, id: u16, req: &admin::Request) -> Result<admin::Response, (u8, String)> {
    request(b, ty::ADMIN_SIGN, id, &admin_payload(req));
    if answer(b, id).is_none() {
        confirm(b);
    }
    let f = answer(b, id).expect("an answer").clone();
    if title(b) != "Winterlock" {
        b.button(Right);
    }
    match f.ty {
        ty::A_ADMIN_SIGNED => Ok(parse_admin_signed(&f.payload)),
        ty::A_ERROR => Err(parse_error(&f.payload)),
        t => panic!("answer type {t:#x}"),
    }
}

/// STATUS's state, flags, key, owner, key trees and stateless signatures.
fn status(b: &mut TestBoard, id: u16) -> (u8, u8, [u8; 32], [u8; 20], u16, u32) {
    request(b, ty::STATUS, id, b"");
    let f = answer(b, id).unwrap();
    let mut r = Reader::new(&f.payload);
    let _level = r.u8().unwrap();
    let n = r.u8().unwrap() as usize;
    r.take(n).unwrap();
    let state = r.u8().unwrap();
    let _busy = r.u8().unwrap();
    let flags = r.u8().unwrap();
    let (key, owner, trees) = (r.arr().unwrap(), r.arr().unwrap(), r.u16().unwrap());
    let (_used, _size, stateless) = (r.take(4).unwrap(), r.take(4).unwrap(), u32::from_be_bytes(r.arr().unwrap()));
    // the adopted owner and number (level 4), and a pending move (level 6): none on these boards
    assert_eq!(r.take(24).unwrap(), &[0; 24]);
    assert_eq!(r.take(37).unwrap(), &[0; 37]);
    r.end().unwrap();
    (state, flags, key, owner, trees, stateless)
}

#[test]
fn setup_gives_the_identity_of_its_words() {
    let (_b, words, id) = ready_board(ledger());
    // the words shown are the seed's, and the admin key and owner are the core's for that seed
    assert_eq!(words.len(), 12);
    let seed = seed_of(&words);
    let key = admin::admin_key(&seed).unwrap();
    assert_eq!(key.public_key(), id.key);
    assert_eq!(admin::owner_address(&KeyRef::f(id.key)).unwrap(), id.owner);
    assert_eq!(id.how, 0);
    // the seed came from both sides' randomness, under the board's label: its first 16 bytes
    let mut board_random = [0u8; 32];
    TestPlatform::new(Shared::new(), ledger()).random_first(&mut board_random);
    assert_eq!(seed, keys::admin_seed(&keys::mix_seed(&board_random, &[9; 32])));
}

#[test]
fn restart_locks_and_wrong_pins_erase() {
    let l = ledger();
    let (b, words, id) = ready_board(l.clone());
    let flash = b.platform.flash.clone();
    drop(b);
    // a restart: locked until the PIN, which is counted before it is checked
    let mut b = boot(flash.clone(), l.clone());
    assert_eq!(title(&b), "Enter PIN");
    request(&mut b, ty::ADMIN_SIGN, 5, &admin_payload(&op(id.owner, 1, 1)));
    assert_eq!(parse_error(&answer(&b, 5).unwrap().payload).0, Code::Locked as u8);
    enter_pin(&mut b, &[1, 1, 1, 1]);
    assert_eq!(title(&b), "Wrong PIN");
    b.button(Right);
    // a restart keeps the count
    drop(b);
    let mut b = boot(flash.clone(), l.clone());
    assert!(text(&b).iter().any(|x| x.contains("2 tries left")), "{:?}", text(&b));
    // a right PIN resets it
    unlock(&mut b, PIN);
    assert_eq!(b.store.tries(), 0);
    let r = sign(&mut b, 6, &op(id.owner, 1, 1)).unwrap();
    assert!(admin::check(&r).unwrap().signature);
    drop(b);
    // three wrong in a row erase the seed and the operations' log
    let mut b = boot(flash.clone(), l.clone());
    for i in 0..3 {
        enter_pin(&mut b, &[9, 9, 9, 9, 9]);
        if i < 2 {
            assert_eq!(title(&b), "Wrong PIN");
            b.button(Right);
        }
    }
    assert_eq!(title(&b), "Erased");
    assert_eq!(b.store.phase(), Phase::Blank);
    let seed = seed_of(&words);
    let mem = flash.0.borrow().mem.clone();
    assert!(!mem.windows(16).any(|w| w == seed), "the seed is gone from the flash");
    assert!(!mem.windows(32).any(|w| w == id.key), "the admin key is gone");
    request(&mut b, ty::ADMIN_SIGN, 7, &admin_payload(&op(id.owner, 2, 1)));
    assert_eq!(parse_error(&answer(&b, 7).unwrap().payload).0, Code::NotSetUp as u8);
    l.borrow().assert_no_reuse();
}

#[test]
fn recovery_names_a_bad_checksum_and_fixes_a_word() {
    let l = ledger();
    let seed = [0x42u8; 16];
    let words: Vec<String> = phrase::to_phrase_12(&seed).iter().map(|w| w.to_string()).collect();
    let mut b = boot(Shared::new(), l);
    request(&mut b, ty::RECOVER, 1, &[1]);
    b.button(Right);
    // word 3 typed wrong
    let mut typed = words.clone();
    typed[2] = if words[2] == "zoo" { "abandon".into() } else { "zoo".into() };
    for w in &typed {
        type_word(&mut b, w);
    }
    assert_eq!(title(&b), "Checksum wrong");
    b.button(Right);
    assert_eq!(title(&b), "Fix a word");
    assert_eq!(b.screen().corner, "1/12");
    press(&mut b, &[Right, Right, Both]);
    assert_eq!(title(&b), "Word 3");
    type_word(&mut b, &words[2]);
    assert_eq!(title(&b), "Choose a PIN");
    b.button(Right);
    enter_pin(&mut b, PIN);
    enter_pin(&mut b, PIN);
    let id = parse_identity(&answer(&b, 1).unwrap().payload);
    assert_eq!((id.key, id.how), (admin::admin_key(&seed).unwrap().public_key(), 1));
}

#[test]
fn setup_check_asks_again_after_a_wrong_word() {
    let l = ledger();
    let mut b = boot(Shared::new(), l);
    request(&mut b, ty::SETUP, 1, &setup_payload([1; 32]));
    b.button(Right);
    let mut words = Vec::new();
    for _ in 0..3 {
        let winterlock_board::ui::Body::Lines(ls) = &b.screen().body else { panic!() };
        words.extend(ls.iter().map(|l| l.split_whitespace().nth(1).unwrap().to_string()));
        b.button(Right);
    }
    b.button(Both);
    // pick a wrong word
    let t = title(&b);
    let pos: usize = t.trim_start_matches("Word ").trim_end_matches('?').parse().unwrap();
    let winterlock_board::ui::Body::Choices { items, .. } = &b.screen().body else { panic!() };
    let wrong = items.iter().position(|w| *w != words[pos - 1]).unwrap();
    for _ in 0..wrong {
        b.button(Right);
    }
    b.button(Both);
    assert_eq!(title(&b), "Not that one");
    b.button(Right);
    // the words again, then a new check
    for _ in 0..3 {
        assert_eq!(title(&b), "Your words");
        b.button(Right);
    }
    b.button(Both);
    for _ in 0..3 {
        pick_check_word(&mut b, &words);
    }
    assert_eq!(title(&b), "Choose a PIN");
    // the PINs must match
    b.button(Right);
    enter_pin(&mut b, &[1, 2, 3, 4]);
    enter_pin(&mut b, &[1, 2, 3, 5]);
    assert_eq!(title(&b), "PINs differ");
    assert!(answer(&b, 1).is_none());
}

#[test]
fn erase_from_the_menu() {
    let l = ledger();
    let (mut b, _, id) = ready_board(l);
    b.button(Right); // the menu
    assert_eq!(title(&b), "Menu");
    b.button(Both); // owner address
    assert_eq!(title(&b), "Owner address");
    let hex = winterlock_core::hex::checksum(&id.owner);
    assert_eq!(text(&b)[1..4].concat().replace(' ', ""), hex);
    b.button(Left);
    press(&mut b, &[Right, Both]);
    assert_eq!(title(&b), "Erase board?");
    assert_eq!(text(&b)[3], "your 12 words bring");
    b.button(Left);
    assert_eq!(title(&b), "Menu");
    b.button(Both);
    b.button(Both);
    assert_eq!(title(&b), "Erased");
    assert_eq!(b.store.phase(), Phase::Blank);
    // a blank board takes a new setup
    b.button(Right);
    let words = setup(&mut b, 9, [3; 32], PIN);
    assert_eq!(words.len(), 12);
}

/// A board that firmware 0.2.0 or older set up as a member's signer (for the combined owner, or
/// before it WinterlockOwner): from its start it says so and signs nothing; the app sees damaged
/// storage with the member key and owner it holds; holding both buttons asks, and erases; it then
/// takes a setup as an admin device.
#[test]
fn a_member_board_signs_nothing_and_erases() {
    for trees in [false, true] {
        let seed = [0x3C; 32];
        let (member_key, owner) = ([0x21; 32], [0x0E; 20]);
        let flash = member_board_flash(seed, member_key, owner, trees);
        let l = ledger();
        let mut b = boot(flash.clone(), l.clone());
        assert_eq!(b.store.phase(), Phase::Damaged(EARLIER_MEMBER));
        // no PIN: the screen says what it is at once
        assert_eq!(title(&b), "Earlier setup");
        let lines = ["Set up as a member,", "for an earlier owner.", "It signs nothing."];
        assert_eq!(text(&b)[1..4], lines);
        assert_eq!(b.screen().right, "hold both: erase");
        // the app sees a damaged board, not an admin device, with what it holds
        let (state, flags, k, o, t, stateless) = status(&mut b, 70);
        assert_eq!((state, flags & !1, k, o, t, stateless), (3, 0, member_key, owner, 0, 0));
        // every request but STATUS and CANCEL is refused, with the reason
        request(&mut b, ty::ADMIN_INFO, 71, &[]);
        let (code, why) = parse_error(&answer(&b, 71).unwrap().payload);
        assert_eq!(code, Code::Damaged as u8);
        assert!(why.contains("as a member"), "{why}");
        request(&mut b, ty::ADMIN_SIGN, 72, &admin_payload(&op(owner, 1, 1)));
        assert_eq!(parse_error(&answer(&b, 72).unwrap().payload).0, Code::Damaged as u8);
        request(&mut b, ty::SETUP, 73, &setup_payload([1; 32]));
        assert_eq!(parse_error(&answer(&b, 73).unwrap().payload).0, Code::AlreadySetUp as u8);
        // a member's requests (GAS_KEY, TREES, ENROL, SIGN): unknown to this firmware
        for (i, t) in (0x04..=0x07).enumerate() {
            request(&mut b, t, 80 + i as u16, &[]);
            assert_eq!(parse_error(&answer(&b, 80 + i as u16).unwrap().payload).0, Code::UnknownType as u8);
        }
        request(&mut b, ty::CANCEL, 74, &[]);
        assert_eq!(answer(&b, 74).unwrap().ty, ty::A_DONE);
        // other buttons keep the screen; holding both asks, and erases
        b.button(Right);
        assert_eq!(title(&b), "Earlier setup");
        b.button(Both);
        assert_eq!(title(&b), "Erase board?");
        assert_eq!(text(&b)[2..5], ["the key log. Keep the", "24 words if a Safe", "still needs them."]);
        b.button(Left);
        assert_eq!(title(&b), "Earlier setup");
        b.button(Both);
        b.button(Both);
        assert_eq!(title(&b), "Erased");
        assert_eq!(b.store.phase(), Phase::Blank);
        let mem = flash.0.borrow().mem.clone();
        assert!(!mem.windows(32).any(|w| w == seed), "the seed is gone from the flash");
        // a restart finds it blank, and it takes a setup as an admin device
        let mut b = boot(Shared::from(flash.snapshot()), l.clone());
        assert_eq!(b.store.phase(), Phase::Blank);
        setup(&mut b, 75, [2; 32], PIN);
        to_home(&mut b);
        assert_eq!(text(&b)[1], "Admin device.");
        // and three counted PIN tries on a member's board still erase it at the next start
        let mut f = member_board_flash(seed, member_key, owner, trees).snapshot();
        {
            let shared = Shared::from(f);
            let (store, _) = winterlock_board::store::Store::open(shared.clone()).unwrap();
            drop(store);
            let mut log = winterlock_board::store::log::Log::new(shared.clone());
            log.scan(|_, _| {}).unwrap();
            for _ in 0..3 {
                log.append(0x10, &[]).unwrap();
            }
            f = shared.snapshot();
        }
        let b = boot(Shared::from(f), l);
        assert_eq!(b.store.phase(), Phase::Blank);
    }
}

#[test]
fn requests_a_board_refuses() {
    let l = ledger();
    let mut b = boot(Shared::new(), l.clone());
    // not set up
    for (t, p) in [(ty::ADMIN_INFO, vec![]), (ty::ADMIN_SIGN, admin_payload(&op([1; 20], 1, 1)))] {
        request(&mut b, t, 40 + t as u16, &p);
        assert_eq!(parse_error(&answer(&b, 40 + t as u16).unwrap().payload).0, Code::NotSetUp as u8);
    }
    // unknown types (a member's board's among them), bad payload, bad version
    for t in [0x55, 0x04, 0x05, 0x06, 0x07] {
        request(&mut b, t, 1, &[]);
        assert_eq!(parse_error(&b.platform.sent.last().unwrap().payload).0, Code::UnknownType as u8);
    }
    request(&mut b, ty::SETUP, 2, &[1, 2, 3]);
    assert_eq!(parse_error(&answer(&b, 2).unwrap().payload).0, Code::BadPayload as u8);
    // a setup or a recovery for a member's board (no role byte, or 0): refused
    for (i, (t, p)) in [(ty::SETUP, vec![0; 32]), (ty::SETUP, [vec![0; 32], vec![0]].concat()), (ty::RECOVER, vec![]), (ty::RECOVER, vec![0])].into_iter().enumerate() {
        let id = 20 + i as u16;
        request(&mut b, t, id, &p);
        let (code, why) = parse_error(&answer(&b, id).unwrap().payload);
        assert_eq!(code, Code::Refused as u8);
        assert!(why.contains("admin devices only"), "{why}");
    }
    assert_eq!(title(&b), "Winterlock");
    // busy while a setup waits on the board, and cancelled by the app
    request(&mut b, ty::SETUP, 3, &setup_payload([0; 32]));
    request(&mut b, ty::RECOVER, 4, &[1]);
    assert_eq!(parse_error(&answer(&b, 4).unwrap().payload).0, Code::Busy as u8);
    request(&mut b, ty::STATUS, 5, &[]);
    assert_eq!(answer(&b, 5).unwrap().ty, ty::A_STATUS);
    request(&mut b, ty::CANCEL, 6, &[]);
    assert_eq!(parse_error(&answer(&b, 3).unwrap().payload).0, Code::Cancelled as u8);
    assert_eq!(answer(&b, 6).unwrap().ty, ty::A_DONE);
    assert_eq!(title(&b), "Winterlock");
    // set up: a second setup is refused
    let (mut b, _, _) = ready_board(l);
    request(&mut b, ty::SETUP, 50, &setup_payload([0; 32]));
    assert_eq!(parse_error(&answer(&b, 50).unwrap().payload).0, Code::AlreadySetUp as u8);
    request(&mut b, ty::RECOVER, 51, &[1]);
    assert_eq!(parse_error(&answer(&b, 51).unwrap().payload).0, Code::AlreadySetUp as u8);
    // the booted event came first, with id 0
    assert_eq!(b.platform.sent[0].ty, ty::EV_BOOTED);
}

#[test]
fn both_cores_give_the_same_bytes() {
    // the admin key and a signature made with the jobs on two threads, as two cores
    let l = ledger();
    let mut b = boot(Shared::new(), l.clone());
    b.platform.threads = true;
    let words = setup(&mut b, 1, [9; 32], PIN);
    let id = parse_identity(&answer(&b, 1).unwrap().payload);
    let key = admin::admin_key(&seed_of(&words)).unwrap();
    assert_eq!(key.public_key(), id.key);
    to_home(&mut b);
    let req = op(id.owner, 1, 7);
    // the signature is the one the core makes on one core
    assert_eq!(sign(&mut b, 2, &req).unwrap().to_cbor(), admin::sign(&key, &req, None).unwrap().to_cbor());
}

impl TestPlatform {
    /// The bytes `random` gives first on a fresh platform: the board's half of the seed.
    fn random_first(&mut self, out: &mut [u8]) {
        use winterlock_board::Platform;
        self.random(out);
    }
}
