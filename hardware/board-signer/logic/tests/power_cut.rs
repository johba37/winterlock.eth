//! Power cuts at every flash write and erase of every flow that writes: setup, unlock and an admin
//! operation, the third wrong PIN, an erase from the menu. Each flow runs once to count its flash
//! operations, then once per operation with the power cut during it (that write or erase left
//! torn), and the board starts again from the bytes left behind. Then writes that fail with the
//! power on: one that doesn't stick, one the flash ignores or tears.
//!
//! What must hold after every cut:
//! - the admin key never signs two operations under one number, across the cut and what follows
//!   it (the ledger of every signature that left a board in the test)
//! - no signature leaves before its number's record is durable (checked by the test platform at
//!   the moment each one leaves, by opening a copy of the flash as it is then)
//! - the board comes back set up as it was, or blank with nothing of the earlier log left in the
//!   flash (the seed included); never half set up, never with fewer wrong PINs counted, never
//!   damaged
//! - one owner per log: a signature leaves only for the owner the flash says the log is for, and
//!   a board that adopted another owner (an update as the new key) unlocks as before and refuses
//!   the owner it was set up for

mod common;

use std::cell::RefCell;
use std::rc::Rc;

use common::*;
use winterlock_board::board::{NUMBER_USED, OTHER_OWNER};
use winterlock_board::input::Button::{Both, Right};
use winterlock_board::proto::{Code, ty};
use winterlock_board::sim::{SimFlash, WriteFault};
use winterlock_board::store::log::record_size;
use winterlock_board::store::{Phase, Store};
use winterlock_core::admin::{self, Ask, KeyRef, Op};
use winterlock_core::phrase;

fn alive(b: &TestBoard) -> bool {
    !b.platform.flash.0.borrow().off
}

/// Boots on a copy of `base` with the power cut during operation `cut` (None: no cut).
fn boot_cut(base: &SimFlash, cut: Option<(u64, u64)>, ledger: Rc<RefCell<Ledger>>) -> Option<TestBoard> {
    let mut f = base.reboot();
    if let Some((n, pattern)) = cut {
        f.cut_after(n, n.wrapping_mul(7919) + 1 + pattern * 104_729);
    }
    let shared = Shared::from(f);
    Board::new(shared.clone(), TestPlatform::new(shared, ledger), "test").ok()
}

use winterlock_board::Board;

/// Runs `flow` with no cut and returns how many flash operations it did; then with a cut at each
/// of them (`patterns` torn states each), calls `after` with the board started again.
fn sweep(name: &str, base: &SimFlash, flow: impl Fn(&mut TestBoard), after: impl FnMut(&mut TestBoard, u64, Before)) -> u64 {
    sweep_n(name, base, 1, flow, after)
}

fn sweep_n(name: &str, base: &SimFlash, patterns: u64, flow: impl Fn(&mut TestBoard), mut after: impl FnMut(&mut TestBoard, u64, Before)) -> u64 {
    let l = Rc::new(RefCell::new(Ledger::default()));
    let mut b = boot_cut(base, None, l.clone()).unwrap();
    flow(&mut b);
    let total = b.platform.flash.0.borrow().ops;
    assert!(total > 0, "{name}: the flow writes");
    for (n, pattern) in (0..total).flat_map(|n| (0..patterns).map(move |p| (n, p))) {
        let l = Rc::new(RefCell::new(Ledger::default()));
        let mem = match boot_cut(base, Some((n, pattern)), l.clone()) {
            Some(mut b) => {
                flow(&mut b);
                assert!(!alive(&b), "{name}: the cut at {n} happened");
                b.platform.flash.snapshot()
            }
            None => {
                // the cut came while the store opened: start again from the same bytes
                let mut f = base.reboot();
                f.cut_after(n, n.wrapping_mul(7919) + 1 + pattern * 104_729);
                let shared = Shared::from(f);
                let _ = winterlock_board::store::Store::open(shared.clone());
                shared.snapshot()
            }
        };
        let shared = Shared::from(mem);
        let mut b = Board::new(shared.clone(), TestPlatform::new(shared, l.clone()), "test").expect("the board starts after a cut");
        assert!(!matches!(b.store.phase(), Phase::Damaged(_)), "{name}: damaged after a cut at {n}: {:?}", b.store.phase());
        let before = Before { signatures: l.borrow().signatures };
        after(&mut b, n, before);
        l.borrow().assert_no_reuse();
    }
    total
}

/// What left the board before the cut.
#[derive(Clone, Copy)]
struct Before {
    signatures: usize,
}

/// A set-up admin device's flash: (flash, words, owner), with the operations numbered 1 to `ops`
/// signed.
fn ready_flash(ops: u64) -> (SimFlash, Vec<String>, [u8; 20]) {
    let l = Rc::new(RefCell::new(Ledger::default()));
    let mut b = boot(Shared::new(), l);
    let words = setup(&mut b, 1, [6; 32], PIN);
    to_home(&mut b);
    let owner = b.store.identity().unwrap().owner;
    for n in 1..=ops {
        assert!(sign_op(&mut b, 10 + n as u16, &op(owner, n, n as u8)).is_ok());
    }
    (b.platform.flash.snapshot(), words, owner)
}

fn seed_of(words: &[String]) -> [u8; 16] {
    let w: Vec<&str> = words.iter().map(|s| s.as_str()).collect();
    phrase::from_words_12(&w.try_into().unwrap()).unwrap()
}

/// Slot 1's key `key` under `number`.
fn op(owner: [u8; 20], number: u64, key: u8) -> admin::Request {
    admin::Request { owner, number, ask: Ask::Op(Op::Set { slot: 1, was: KeyRef::NONE, key: KeyRef::f([key; 32]) }) }
}

/// Asks the board to sign `req` and confirms it if the board asks: the response's CBOR, or the
/// error's (code, text).
fn sign_op(b: &mut TestBoard, id: u16, req: &admin::Request) -> Result<Vec<u8>, (u8, String)> {
    request(b, ty::ADMIN_SIGN, id, &admin_payload(req));
    if answer(b, id).is_none() {
        confirm(b);
    }
    let f = answer(b, id).unwrap().clone();
    b.button(Right);
    if f.ty == ty::A_ADMIN_SIGNED { Ok(parse_admin_signed(&f.payload).to_cbor()) } else { Err(parse_error(&f.payload)) }
}

/// The same for an update as the new key (ADMIN_NEW_KEY).
fn sign_new_key(b: &mut TestBoard, id: u16, req: &admin::Request) -> Result<Vec<u8>, (u8, String)> {
    request(b, ty::ADMIN_NEW_KEY, id, &admin_payload(req));
    if answer(b, id).is_none() {
        confirm(b);
    }
    let f = answer(b, id).unwrap().clone();
    b.button(Right);
    if f.ty == ty::A_ADMIN_SIGNED { Ok(parse_admin_signed(&f.payload).to_cbor()) } else { Err(parse_error(&f.payload)) }
}

/// An update as the new key writes the adopted owner's record, then the number's, then the
/// signature leaves; then the owner's next number. A cut at every flash operation of these: the
/// board unlocks as before (its stored owner is still its key's), holds no number without the
/// adoption, refuses its setup owner once the adoption is recorded, and the same request sent
/// again completes the adoption with the same bytes while nothing else is in its log.
#[test]
fn an_adoption_survives_a_cut_anywhere() {
    let (base, words, setup_owner) = ready_flash(0);
    let key = admin::admin_key(&seed_of(&words)).unwrap();
    let me = KeyRef::f(key.public_key());
    let browser = admin::admin_key(&[0x33; 16]).unwrap();
    let owner = admin::owner_address(&KeyRef::f(browser.public_key())).unwrap();
    let adopt = admin::Request { owner, number: 1, ask: Ask::AsNewKey { reset: false } };
    let d1 = admin::digest(&owner, 1, &Op::Update { key: me, reset: false });
    let half = admin::sign(&key, &adopt, None).unwrap().to_cbor();
    let next = op(owner, 2, 0xC3);
    let third = op(owner, 3, 0xE5);
    let flow = |b: &mut TestBoard| {
        enter_pin(b, PIN);
        if !alive(b) {
            return;
        }
        request(b, ty::ADMIN_NEW_KEY, 7, &admin_payload(&adopt));
        confirm(b);
        if !alive(b) {
            return;
        }
        b.button(Right);
        request(b, ty::ADMIN_SIGN, 9, &admin_payload(&next));
        confirm(b);
        if !alive(b) {
            return;
        }
        // one more, so that some cuts come after the next number is whole
        b.button(Right);
        request(b, ty::ADMIN_SIGN, 10, &admin_payload(&third));
        confirm(b);
    };
    let (mut none, mut adopted_only, mut adopted_and_one, mut more) = (0, 0, 0, 0);
    let ops = sweep_n("adoption", &base, 8, flow, |b, n, before| {
        assert!(b.store.tries() <= 1, "cut at {n}: {} tries", b.store.tries());
        // unlocks as before: no "earlier AdminOwner", whatever was recorded
        unlock(b, PIN);
        assert_eq!(b.store.phase(), Phase::Ready, "cut at {n}");
        let log = b.store.admin_ops().to_vec();
        assert!(before.signatures == 0 || (b.store.adopted() == Some((owner, 1)) && b.store.admin_op(1) == Some(d1)), "cut at {n}: the half left, so the adoption and its number are recorded");
        match b.store.adopted() {
            None => {
                assert!(log.is_empty(), "cut at {n}: no number is recorded before the adoption");
                none += 1;
            }
            Some(a) => {
                assert_eq!(a, (owner, 1), "cut at {n}");
                // the owner it was set up for: refused from here on
                assert_eq!(sign_op(b, 20, &op(setup_owner, 1, 0xA1)), Err((Code::Refused as u8, OTHER_OWNER.to_string())), "cut at {n}");
                match log.len() {
                    0 => adopted_only += 1,
                    1 => adopted_and_one += 1,
                    _ => more += 1,
                }
            }
        }
        // the same request again: the same half, also once the owner's next number is in the log
        // (the digest under its number is the one recorded)
        let again = sign_new_key(b, 21, &adopt);
        assert_eq!(again, Ok(half.clone()), "cut at {n}: the re-send completes");
        assert_eq!((b.store.adopted(), b.store.admin_op(1)), (Some((owner, 1)), Some(d1)), "cut at {n}");
        // the owner's next number signs (again, if it was recorded); after a restart the board
        // still serves that owner only
        assert!(sign_op(b, 22, &next).is_ok(), "cut at {n}");
        let l = b.platform.ledger.clone();
        let mut b = boot(Shared::from(b.platform.flash.snapshot()), l);
        unlock(&mut b, PIN);
        assert_eq!(b.store.adopted(), Some((owner, 1)), "cut at {n}");
        assert_eq!(sign_op(&mut b, 23, &op(setup_owner, 1, 0xA1)), Err((Code::Refused as u8, OTHER_OWNER.to_string())), "cut at {n}");
        assert_eq!(sign_op(&mut b, 24, &op(owner, 2, 0xD4)), Err((Code::Refused as u8, NUMBER_USED.to_string())), "cut at {n}");
        assert!(sign_op(&mut b, 25, &third).is_ok(), "cut at {n}");
    });
    println!("adoption: {ops} flash operations, a cut at each (8 ways): {none} before the adoption, {adopted_only} adopted with no number, {adopted_and_one} adopted with its number, {more} with the owner's next numbers too");
    assert!(none > 0 && adopted_only > 0 && adopted_and_one > 0 && more > 0);
}

#[test]
fn the_third_wrong_pin_erases_even_if_cut() {
    let (base, words, _) = ready_flash(1);
    // two wrong PINs, counted
    let base = {
        let l = Rc::new(RefCell::new(Ledger::default()));
        let mut b = boot(Shared::from(base.reboot()), l);
        for _ in 0..2 {
            enter_pin(&mut b, &[7, 7, 7, 7]);
            b.button(Right);
        }
        assert_eq!(b.store.tries(), 2);
        b.platform.flash.snapshot()
    };
    let seed = seed_of(&words);
    let flow = |b: &mut TestBoard| enter_pin(b, &[7, 7, 7, 7]);
    let ops = sweep_n("third wrong PIN", &base, 8, flow, |b, n, _| match b.store.phase() {
        Phase::Ready => {
            // the try wasn't counted, so it was never checked
            assert_eq!(b.store.tries(), 2, "cut at {n}");
            enter_pin(b, &[7, 7, 7, 7]);
            assert_eq!(b.store.phase(), Phase::Blank, "cut at {n}");
        }
        Phase::Blank => {
            let mem = b.platform.flash.0.borrow().mem.clone();
            assert!(!mem.windows(16).any(|w| w == seed), "cut at {n}: the seed is gone");
            nothing_left(&mem, n);
        }
        p => panic!("cut at {n}: {p:?}"),
    });
    println!("third wrong PIN: {ops} flash operations, a cut at each, 8 torn patterns each");
}

/// A blank board's flash after a start holds its FORMAT record and nothing else: no record of the
/// earlier log is left anywhere in the partition (#19: a cut after the erase's first sector used to
/// leave the rest).
fn nothing_left(mem: &[u8], n: u64) {
    let format = record_size(10) as usize;
    if let Some(at) = mem[format..].iter().position(|&x| x != 0xFF) {
        panic!("cut at {n}: a byte of the earlier log is left at {}", format + at);
    }
}

#[test]
fn an_erase_finishes_or_never_started() {
    // a few operations to lose or keep whole
    let (base, words, _) = ready_flash(3);
    let seed = seed_of(&words);
    let flow = |b: &mut TestBoard| {
        enter_pin(b, PIN);
        if !alive(b) {
            return;
        }
        // menu (Owner address, Erase this board, Back), erase, confirm
        b.button(Right);
        b.button(Right);
        b.button(Both);
        b.button(Both);
    };
    let ops = sweep_n("erase", &base, 8, flow, |b, n, _| match b.store.phase() {
        Phase::Ready => {
            assert_eq!(b.store.admin_ops().len(), 3, "cut at {n}: not erased, and the log whole");
        }
        Phase::Blank => {
            let mem = b.platform.flash.0.borrow().mem.clone();
            assert!(!mem.windows(16).any(|w| w == seed), "cut at {n}: the seed is gone");
            nothing_left(&mem, n);
        }
        p => panic!("cut at {n}: {p:?}"),
    });
    println!("erase: {ops} flash operations, a cut at each, 8 torn patterns each");
}

/// A write that seems to work but stores a bit wrong (a failing chip, no power cut): the read-back
/// catches it, nothing is signed, and the board carries on with the next record.
#[test]
fn a_write_that_does_not_stick_signs_nothing() {
    let (base, _, owner) = ready_flash(0);
    let a = op(owner, 1, 0xA1);
    let l = Rc::new(RefCell::new(Ledger::default()));
    let mut flash = base.reboot();
    // the next write is the number's record's header, the one after its body: spoil each in turn,
    // in a session of its own
    for (i, spoil) in [0u64, 1].iter().enumerate() {
        let mut b = boot(Shared::from(flash), l.clone());
        unlock(&mut b, PIN);
        let ops = b.platform.flash.0.borrow().ops;
        b.platform.flash.0.borrow_mut().corrupt_at = Some(ops + spoil);
        let id = 20 + i as u16;
        assert_eq!(sign_op(&mut b, id, &a).unwrap_err().0, Code::Storage as u8, "write {spoil} spoiled: refused");
        flash = b.platform.flash.snapshot();
    }
    assert_eq!(l.borrow().signatures, 0);
    // after a restart, a write that works
    let mut b = boot(Shared::from(flash), l.clone());
    unlock(&mut b, PIN);
    let signed = sign_op(&mut b, 30, &a).expect("signed after a restart");
    // and after a restart the spoiled records are skipped, the good one is there
    let snap = b.platform.flash.snapshot();
    let mut b = boot(Shared::from(snap), l.clone());
    unlock(&mut b, PIN);
    assert_eq!(b.store.admin_ops(), [(1, admin::digest(&owner, 1, &match a.ask {
        Ask::Op(o) => o,
        _ => unreachable!(),
    }))]);
    assert_eq!(sign_op(&mut b, 31, &a), Ok(signed));
    l.borrow().assert_no_reuse();
}

/// A write the flash ignores or tears with the power on: the board writes nothing more until it
/// restarts, because the next start's scan may end the log at the header the failure left, and
/// wouldn't see what came after it (formal/keylog/Keylog/Flash.lean, `restart_finds`). After the
/// restart it signs again, every number recorded since is found at the next start, and a different
/// operation under one of them is refused.
#[test]
fn a_write_that_fails_stops_the_log_until_a_restart() {
    let (base, _, owner) = ready_flash(0);
    let faults = [(WriteFault::Ignored, 0u64)].into_iter().chain((1..=12).map(|seed| (WriteFault::Torn, seed)));
    for (fault, seed) in faults {
        // the number's record's header, then its body
        for write in [0u64, 1] {
            let l = Rc::new(RefCell::new(Ledger::default()));
            let mut b = boot(Shared::from(base.reboot()), l.clone());
            unlock(&mut b, PIN);
            b.platform.flash.0.borrow_mut().fail_after(write, fault, seed);
            let at = format!("{fault:?} {seed}, write {write}");
            let storage = Code::Storage as u8;
            assert_eq!(sign_op(&mut b, 20, &op(owner, 1, 0xA1)).unwrap_err().0, storage, "{at}: refused");
            assert!(b.store.stopped(), "{at}: the log is stopped");
            // the same session takes no other operation under this number, nor any other write
            assert_eq!(sign_op(&mut b, 21, &op(owner, 1, 0xB2)).unwrap_err().0, storage, "{at}: stopped");
            assert_eq!(sign_op(&mut b, 22, &op(owner, 2, 0xC3)).unwrap_err().0, storage, "{at}: stopped");
            assert_eq!(l.borrow().signatures, 0, "{at}: nothing left");
            // after a restart it signs again, and every number's record is found at the next start
            let mut b = boot(Shared::from(b.platform.flash.snapshot()), l.clone());
            unlock(&mut b, PIN);
            // (a failed write that still left its whole record holds number 1 for the first operation)
            let kept = b.store.admin_op(1).is_some();
            let r1 = sign_op(&mut b, 23, &op(owner, 1, 0xB2));
            assert_eq!(r1.is_err(), kept, "{at}: number 1 free unless its record survived");
            if kept {
                assert_eq!(r1.unwrap_err().1, NUMBER_USED, "{at}");
            }
            let r2 = sign_op(&mut b, 24, &op(owner, 2, 0xC3)).expect("signed after a restart");
            let mut b = boot(Shared::from(b.platform.flash.snapshot()), l.clone());
            unlock(&mut b, PIN);
            assert!(b.store.admin_op(1).is_some() && b.store.admin_op(2).is_some(), "{at}: both numbers' records found");
            assert_eq!(sign_op(&mut b, 25, &op(owner, 2, 0xD4)), Err((Code::Refused as u8, NUMBER_USED.to_string())), "{at}: another operation under number 2");
            assert_eq!(sign_op(&mut b, 26, &op(owner, 1, 0xE5)), Err((Code::Refused as u8, NUMBER_USED.to_string())), "{at}: another under number 1");
            assert_eq!(sign_op(&mut b, 27, &op(owner, 2, 0xC3)), Ok(r2), "{at}: the same operation, the same bytes");
            l.borrow().assert_no_reuse();
        }
    }
}

#[test]
fn an_admin_setup_survives_a_cut_anywhere() {
    let base = SimFlash::new(SECTORS);
    let (full, words) = {
        let l = Rc::new(RefCell::new(Ledger::default()));
        let mut b = boot(Shared::from(base.reboot()), l);
        let w = setup(&mut b, 1, [6; 32], PIN);
        (b.store.identity().copied().unwrap(), w)
    };
    let seed = seed_of(&words);
    let flow = |b: &mut TestBoard| {
        request(b, ty::SETUP, 1, &setup_payload([6; 32]));
        b.button(Right);
        let mut ws = Vec::new();
        for _ in 0..3 {
            let winterlock_board::ui::Body::Lines(ls) = &b.screen().body else { return };
            ws.extend(ls.iter().map(|l| l.split_whitespace().nth(1).unwrap().to_string()));
            b.button(Right);
        }
        b.button(Both);
        for _ in 0..3 {
            pick_check_word(b, &ws);
        }
        b.button(Right);
        enter_pin(b, PIN);
        for &d in PIN {
            for _ in 0..d {
                b.button(Right);
            }
            b.button(Both);
        }
        b.button(winterlock_board::input::Button::Left);
        b.button(Both);
    };
    let (mut ready, mut blank) = (0, 0);
    let ops = sweep("admin setup", &base, flow, |b, n, _| match b.store.phase() {
        Phase::Ready => {
            assert_eq!(b.store.identity().copied(), Some(full), "cut at {n}: set up as a whole setup would");
            unlock(b, PIN);
            ready += 1;
        }
        Phase::Blank => {
            let mem = b.platform.flash.0.borrow().mem.clone();
            assert!(!mem.windows(16).any(|w| w == seed), "cut at {n}: blank, and the seed is gone");
            blank += 1;
        }
        p => panic!("cut at {n}: {p:?}"),
    });
    println!("admin setup: {ops} flash operations, a cut at each: {ready} came back set up, {blank} blank");
    assert!(ops >= 8);
}

#[test]
fn an_admin_number_never_signs_two_operations() {
    let (base, _, owner) = ready_flash(0);
    assert_eq!(Store::open(base.reboot()).unwrap().0.identity().unwrap().owner, owner);
    let (a, other) = (op(owner, 1, 0xA1), op(owner, 1, 0xB2));
    let c = op(owner, 2, 0xC3);
    let flow = |b: &mut TestBoard| {
        enter_pin(b, PIN);
        if !alive(b) {
            return;
        }
        request(b, ty::ADMIN_SIGN, 7, &admin_payload(&a));
        confirm(b);
        if !alive(b) {
            return;
        }
        // a second operation, so that some cuts come after A's number is durable and A has left
        b.button(Right);
        request(b, ty::ADMIN_SIGN, 9, &admin_payload(&c));
        confirm(b);
    };
    let (mut kept, mut free) = (0, 0);
    let ops = sweep_n("admin sign", &base, 8, flow, |b, n, before| {
        assert!(b.store.tries() <= 1, "cut at {n}: {} tries", b.store.tries());
        unlock(b, PIN);
        let recorded = b.store.admin_op(1).is_some();
        assert!(before.signatures == 0 || recorded, "cut at {n}: A left, so its number is recorded");
        // another operation under number 1: refused if A's number made it, signed if not
        request(b, ty::ADMIN_SIGN, 8, &admin_payload(&other));
        if answer(b, 8).is_none() {
            confirm(b);
        }
        let f = answer(b, 8).expect("an answer");
        if recorded {
            assert_eq!(parse_error(&f.payload).1, NUMBER_USED, "cut at {n}");
            kept += 1;
        } else {
            assert_eq!(f.ty, ty::A_ADMIN_SIGNED, "cut at {n}");
            free += 1;
        }
    });
    println!("admin sign: {ops} flash operations, a cut at each (8 ways): {kept} kept number 1, {free} left it free");
    assert!(kept > 0 && free > 0);
}

/// From a move's first page through its words and their check, to its "Sign it?": the new words.
fn move_words(b: &mut TestBoard) -> Option<Vec<String>> {
    for _ in 0..3 {
        b.button(Right);
    }
    let mut words = Vec::new();
    for _ in 0..3 {
        let winterlock_board::ui::Body::Lines(ls) = &b.screen().body else { panic!() };
        for l in ls {
            words.push(l.split_whitespace().nth(1).unwrap().to_string());
        }
        b.button(Right);
    }
    b.button(Both);
    for _ in 0..3 {
        pick_check_word(b, &words);
        if !alive(b) {
            return None;
        }
    }
    Some(words)
}

/// A move to new words the board makes: the new words' record (PENDING), the move (MOVE) and both
/// halves, the switch (SWITCH), then the owner's next number under the new key. A cut at every flash
/// operation of these: the board starts undamaged and unlocks with its PIN; if the move's answer left,
/// the move is recorded; while it is pending, the same request gives the same answer again and the
/// finish completes it; with only the new words recorded, or nothing, the number is free and the old
/// key signs it; once switched, the new key signs and the move's number stays used.
#[test]
fn a_move_survives_a_cut_anywhere() {
    let (base, words, owner) = ready_flash(1);
    let key = admin::admin_key(&seed_of(&words)).unwrap();
    let mv = admin::Request { owner, number: 2, ask: Ask::UpdateToNewWords { reset: false } };
    let payload = [admin_payload(&mv), vec![0x5A; 32]].concat();
    // the run with no cut: the new words, the answer
    let l = Rc::new(RefCell::new(Ledger::default()));
    let mut b = boot_cut(&base, None, l).unwrap();
    enter_pin(&mut b, PIN);
    request(&mut b, ty::ADMIN_NEW_WORDS, 7, &payload);
    let new_words = move_words(&mut b).unwrap();
    b.button(Both);
    let answer_bytes = answer(&b, 7).unwrap().payload.clone();
    let new_key = admin::admin_key(&seed_of(&new_words)).unwrap();
    let new = new_key.public_key();
    let d = admin::digest(&owner, 2, &Op::Update { key: KeyRef::f(new), reset: false });
    let finish = [&2u32.to_be_bytes()[..], &new].concat();
    let next = op(owner, 3, 0xC3);

    let flow = |b: &mut TestBoard| {
        enter_pin(b, PIN);
        if !alive(b) {
            return;
        }
        request(b, ty::ADMIN_NEW_WORDS, 7, &payload);
        if move_words(b).is_none() {
            return;
        }
        b.button(Both);
        if !alive(b) {
            return;
        }
        b.button(Right);
        request(b, ty::ADMIN_FINISH, 8, &finish);
        b.button(Right);
        b.button(Both);
        if !alive(b) {
            return;
        }
        b.button(Right);
        request(b, ty::ADMIN_SIGN, 9, &admin_payload(&next));
        confirm(b);
    };
    let (mut nothing, mut words_only, mut pending, mut switched) = (0, 0, 0, 0);
    let ops = sweep("move", &base, flow, |b, n, before| {
        unlock(b, PIN);
        assert_eq!(b.store.phase(), Phase::Ready, "cut at {n}");
        let st = b.store.admin().unwrap().clone();
        assert!(before.signatures == 0 || st.ops.contains(&(2, d)), "cut at {n}: the answer left, so the move is recorded");
        if st.key == new {
            // switched: the new key signs, the move's number stays used
            switched += 1;
            assert_eq!(b.store.identity().unwrap().key, new, "cut at {n}");
            assert_eq!((st.adopted, st.moving), (Some(2), None), "cut at {n}");
            assert!(sign_op(b, 20, &next).is_ok(), "cut at {n}");
            assert_eq!(sign_op(b, 21, &op(owner, 2, 0xD4)), Err((Code::Refused as u8, NUMBER_USED.to_string())), "cut at {n}");
        } else if let Some(m) = st.moving {
            // pending: the same request, the same answer; then the finish
            pending += 1;
            assert_eq!((m.number, m.key, m.digest), (2, new, d), "cut at {n}");
            request(b, ty::ADMIN_NEW_WORDS, 22, &payload);
            confirm(b);
            assert_eq!(answer(b, 22).unwrap().payload, answer_bytes, "cut at {n}: the same answer again");
            b.button(Right);
            request(b, ty::ADMIN_FINISH, 23, &finish);
            b.button(Right);
            b.button(Both);
            assert_eq!(answer(b, 23).unwrap().ty, ty::A_STATUS, "cut at {n}");
            b.button(Right);
            assert_eq!(b.store.identity().unwrap().key, new, "cut at {n}");
            assert!(sign_op(b, 24, &next).is_ok(), "cut at {n}");
        } else {
            // nothing pending: the number is free, the old key signs it
            if st.fresh.is_some() { words_only += 1 } else { nothing += 1 }
            assert_eq!(b.store.identity().unwrap().key, key.public_key(), "cut at {n}");
            assert!(sign_op(b, 25, &op(owner, 2, 0xD4)).is_ok(), "cut at {n}");
        }
        // and after a restart, the same
        let l = b.platform.ledger.clone();
        let mut b = boot(Shared::from(b.platform.flash.snapshot()), l);
        unlock(&mut b, PIN);
        assert_eq!(b.store.phase(), Phase::Ready, "cut at {n}, restarted");
    });
    println!("move: {ops} flash operations, a cut at each: {nothing} with nothing recorded, {words_only} with the new words only, {pending} pending, {switched} switched");
    assert!(nothing > 0 && words_only > 0 && pending > 0 && switched > 0);
}
