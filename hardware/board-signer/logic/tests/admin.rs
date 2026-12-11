//! The admin device: a board set up with 12 words as AdminOwner's admin key. Its key and owner are
//! the core's (admin::admin_key, admin::owner_address); it takes the phone's request and answers
//! with the phone's response, byte for byte; it signs one operation per number, across restarts;
//! and it refuses the requests of a member's board (up to 0.2.0), which it no longer knows.

mod common;

use std::cell::RefCell;
use std::rc::Rc;

use common::*;
use winterlock_board::board::{EARLIER_ADMIN, NUMBER_USED, OTHER_OWNER, eight_eight};
use winterlock_board::ui::short_address;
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
    let words = setup(&mut b, 1, [9; 32], PIN);
    to_home(&mut b);
    let key = admin::admin_key(&seed_of(&words)).unwrap();
    (b, words, key)
}

fn set(owner: [u8; 20], number: u64, slot: u8, key: [u8; 32]) -> admin::Request {
    admin::Request { owner, number, ask: Ask::Op(Op::Set { slot, was: KeyRef::NONE, key: KeyRef::f(key) }) }
}

/// Asks for `req` and confirms it on the board: the response, or the error's (code, text).
fn admin_sign(b: &mut TestBoard, id: u16, req: &admin::Request) -> Result<admin::Response, (u8, String)> {
    ask_as(b, ty::ADMIN_SIGN, id, req)
}

/// The same for an update as the new key: ADMIN_NEW_KEY.
fn new_key(b: &mut TestBoard, id: u16, req: &admin::Request) -> Result<admin::Response, (u8, String)> {
    ask_as(b, ty::ADMIN_NEW_KEY, id, req)
}

fn ask_as(b: &mut TestBoard, t: u8, id: u16, req: &admin::Request) -> Result<admin::Response, (u8, String)> {
    request(b, t, id, &admin_payload(req));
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
    assert_eq!((id.key, id.owner, id.how), (pk, owner, How::Setup as u8));
    assert_eq!(b.store.identity().unwrap().role, Role::Admin);
    // STATUS: the level, the admin flag, the admin key and its owner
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

    // the pages: owner and number, that the slot must be empty now, the slot's check code, then the
    // confirmation
    request(&mut b, ty::ADMIN_SIGN, 2, &admin_payload(&req));
    assert_eq!(title(&b), "Admin operation");
    assert!(text(&b).contains(&eight_eight(&owner)), "{:?}", text(&b));
    assert!(text(&b).contains(&"Operation no. 1".to_string()));
    b.button(Right);
    assert_eq!(title(&b), "Slot 1: empty now");
    assert_eq!(text(&b)[1..4], ["Slot 1 must be empty.", "If not, nothing", "changes."]);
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
    // new words for an update: as ADMIN_NEW_WORDS only
    let nw = admin::Request { owner, number: 1, ask: Ask::UpdateToNewWords { reset: false } };
    assert_eq!(admin_sign(&mut b, 3, &nw), Err((Code::BadPayload as u8, "an update to new words comes as ADMIN_NEW_WORDS".to_string())));
    // a member's board's requests (GAS_KEY, TREES, ENROL, SIGN, up to 0.2.0): unknown
    for (i, t) in (0x04..=0x07).enumerate() {
        let id = 10 + i as u16;
        request(&mut b, t, id, &[]);
        assert_eq!(parse_error(&answer(&b, id).unwrap().payload).0, Code::UnknownType as u8);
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
    let empty = admin::Request { owner, number: 1, ask: Ask::Op(Op::Set { slot: 2, was: KeyRef::NONE, key: KeyRef::NONE }) };
    assert_eq!(pages(&mut b, 2, &empty), ["Admin operation", "Slot 2: no change", "Sign it?"]);
    request(&mut b, ty::ADMIN_SIGN, 10, &admin_payload(&empty));
    b.button(Right);
    assert_eq!(text(&b)[1..5], ["Expects slot 2 empty", "and leaves it empty.", "It only uses up", "operation no. 1."]);
    b.button(Left);
    b.button(Left);
    b.button(Right);
    let late = admin::Request { number: 9_999_999, ..empty };
    request(&mut b, ty::ADMIN_SIGN, 11, &admin_payload(&late));
    b.button(Right);
    assert_eq!(text(&b)[4], "no. 9999999.");
    b.button(Left);
    b.button(Left);
    b.button(Right);
    let other = admin::Request { owner, number: 1, ask: Ask::Op(Op::Update { key: KeyRef::f([4; 32]), reset: true }) };
    assert_eq!(pages(&mut b, 3, &other), ["Admin operation", "New admin key", "Slots emptied", "Sign it?"]);
    request(&mut b, ty::ADMIN_SIGN, 12, &admin_payload(&other));
    b.button(Right);
    assert_eq!(text(&b)[4], "Its 12 words kept?");
    b.button(Left);
    b.button(Left);
    b.button(Right);
    let same = admin::Request { owner, number: 1, ask: Ask::Op(Op::Update { key: KeyRef::f(key.public_key()), reset: true }) };
    assert_eq!(pages(&mut b, 4, &same), ["Admin operation", "Admin key stays", "Slots emptied", "Sign it?"]);
    let odd = admin::Request { owner, number: 1, ask: Ask::Op(Op::Set { slot: 3, was: KeyRef::NONE, key: KeyRef { verifier: [7; 20], key: [8; 32] } }) };
    assert_eq!(pages(&mut b, 5, &odd), ["Admin operation", "Slot 3: empty now", "Slot 3: new key", "Key's verifier", "Sign it?"]);
    // AdminOwner's second version: the key the slot holds now, which the operation replaces or removes
    let (gone, new) = (KeyRef::f([9; 32]), KeyRef::f([8; 32]));
    let replace = admin::Request { owner, number: 1, ask: Ask::Op(Op::Set { slot: 1, was: gone, key: new }) };
    assert_eq!(pages(&mut b, 7, &replace), ["Admin operation", "Slot 1: REPLACES", "Slot 1: new key", "Sign it?"]);
    let remove = admin::Request { owner, number: 1, ask: Ask::Op(Op::Set { slot: 1, was: gone, key: KeyRef::NONE }) };
    assert_eq!(pages(&mut b, 8, &remove), ["Admin operation", "Slot 1: REMOVES", "Slot 1: empty", "Sign it?"]);
    let odd_gone = KeyRef { verifier: [7; 20], key: [6; 32] };
    let odd_replace = admin::Request { owner, number: 1, ask: Ask::Op(Op::Set { slot: 2, was: odd_gone, key: new }) };
    assert_eq!(pages(&mut b, 9, &odd_replace), ["Admin operation", "Slot 2: REPLACES", "Old key verifier", "Slot 2: new key", "Sign it?"]);
    assert!(b.store.admin_ops().is_empty());
    // an update to another key: the admin key's signature only, as the phone's
    let r = admin_sign(&mut b, 6, &other).unwrap();
    assert_eq!(r.new_key_signature, None);
    assert_eq!(r.to_cbor(), admin::sign(&key, &other, None).unwrap().to_cbor());
}

#[test]
fn a_slot_operation_shows_the_key_it_replaces_by_its_check_code() {
    let (mut b, _, key) = admin_board(ledger());
    let owner = b.store.identity().unwrap().owner;
    let (gone, new) = ([9u8; 32], [8u8; 32]);
    let req = admin::Request { owner, number: 1, ask: Ask::Op(Op::Set { slot: 2, was: KeyRef::f(gone), key: KeyRef::f(new) }) };
    request(&mut b, ty::ADMIN_SIGN, 2, &admin_payload(&req));
    b.button(Right);
    assert_eq!(title(&b), "Slot 2: REPLACES");
    let shown = text(&b)[1..].join(" ");
    assert!(shown.starts_with("Replaces the key with check code: "), "{shown:?}");
    assert!(shown.contains(&phrase::check_code_text(&owner, 2, &gone)), "{shown:?}");
    b.button(Right);
    assert_eq!(title(&b), "Slot 2: new key");
    assert!(text(&b)[2..].join(" ").contains(&phrase::check_code_text(&owner, 2, &new)));
    b.button(Right);
    assert_eq!(title(&b), "Sign it?");
    b.button(Both);
    // the answer carries the operation as asked, the key it replaces included: the phone's bytes
    let f = answer(&b, 2).expect("signed").clone();
    assert_eq!(parse_admin_signed(&f.payload).to_cbor(), admin::sign(&key, &req, None).unwrap().to_cbor());
}

#[test]
fn recovery_from_the_12_words() {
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
    assert_eq!((id.key, id.owner, id.how), (key.public_key(), owner, How::Recovered as u8));
    b.button(Right);
    assert_eq!(title(&b), "Recovered");
    assert_eq!(text(&b)[2], "operations starts");
    to_home(&mut b);
    // its log starts empty: a recovered board can't know what the lost one signed
    assert!(b.store.admin_ops().is_empty());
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
        store.setup(&seed, How::Setup, &key.public_key(), key.kept_nodes(), &salt, &keys::pin_check(&salt, PIN), &earlier).unwrap();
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

/// STATUS's level-4 fields: the adopted owner and its update's number, if the flag says so (before
/// the level-6 pending move's 37 bytes).
const MOVING_LEN: usize = 4 + 32 + 1;

/// STATUS's level-6 fields: the pending move's number, new key and reset, if the flag says so.
fn moving(b: &mut TestBoard, id: u16) -> Option<(u32, [u8; 32], bool)> {
    request(b, ty::STATUS, id, b"");
    let p = answer(b, id).unwrap().payload.clone();
    let flags = p[2 + p[1] as usize + 2];
    let tail = &p[p.len() - MOVING_LEN..];
    let (n, k, r) = (u32::from_be_bytes(tail[..4].try_into().unwrap()), tail[4..36].try_into().unwrap(), tail[36]);
    if flags & 16 == 0 {
        assert_eq!((n, k, r), (0, [0; 32], 0), "zeros when none");
        return None;
    }
    assert!(r <= 1);
    Some((n, k, r == 1))
}

fn adopted(b: &mut TestBoard, id: u16) -> Option<([u8; 20], u32)> {
    request(b, ty::STATUS, id, b"");
    let p = answer(b, id).unwrap().payload.clone();
    let flags = p[2 + p[1] as usize + 2];
    let tail = &p[p.len() - 24 - MOVING_LEN..p.len() - MOVING_LEN];
    let (o, n): ([u8; 20], u32) = (tail[..20].try_into().unwrap(), u32::from_be_bytes(tail[20..].try_into().unwrap()));
    if flags & 8 == 0 {
        assert_eq!((o, n), ([0; 20], 0), "zeros when none");
        return None;
    }
    Some((o, n))
}

/// The browser's admin key, which the board's key replaces: its owner and its half of the update.
fn browser() -> (leansphincs_f::Key, [u8; 20]) {
    let k = admin::admin_key(&[0x33; 16]).unwrap();
    let o = admin::owner_address(&KeyRef::f(k.public_key())).unwrap();
    (k, o)
}

fn as_new_key(owner: [u8; 20], number: u64, reset: bool) -> admin::Request {
    admin::Request { owner, number, ask: Ask::AsNewKey { reset } }
}

/// The board signs an update of another owner's admin key to its own key, as the new key: its
/// pages, the core's bytes, the halves joined; from then on it serves that owner only, across a
/// restart, until it is erased.
#[test]
fn a_board_becomes_another_owners_admin_key() {
    let l = ledger();
    let (mut b, _, key) = admin_board(l.clone());
    let me = KeyRef::f(key.public_key());
    let setup_owner = b.store.identity().unwrap().owner;
    let (browser_key, owner) = browser();
    let req = as_new_key(owner, 1, false);

    // the pages: the owner and the number, what the board becomes, the slots, the confirmation
    request(&mut b, ty::ADMIN_NEW_KEY, 2, &admin_payload(&req));
    let mut pages = vec![text(&b)];
    while b.screen().right == "next >" {
        b.button(Right);
        pages.push(text(&b));
    }
    let titles: Vec<&str> = pages.iter().map(|p| p[0].split(" [").next().unwrap()).collect();
    assert_eq!(titles, ["New admin key", "This board", "Slots stay", "Sign it?"], "{pages:?}");
    assert!(pages[0].contains(&"Operation no. 1".to_string()) && pages[0].contains(&eight_eight(&owner)), "{:?}", pages[0]);
    assert_eq!(pages[1][1..5], ["This board becomes", "this owner's admin", "key, and signs for", "this owner only."]);
    assert_eq!(pages[2][1..5], ["The slots stay as", "they are: their", "device keys still", "sign."]);
    assert_eq!(pages[3][1..5], ["This board signs", "Operation no. 1", "as the new admin key", "for this owner."]);
    b.button(Both);
    let f = answer(&b, 2).expect("signed").clone();
    assert_eq!(f.ty, ty::A_ADMIN_SIGNED);
    let half = parse_admin_signed(&f.payload);
    b.button(Right);
    // the core's bytes: the board's key signs the update to itself, alone
    assert_eq!(half.to_cbor(), admin::sign(&key, &req, None).unwrap().to_cbor());
    assert_eq!((half.owner, half.number, half.op, half.signer, half.new_key_signature.as_ref()), (owner, 1, Op::Update { key: me, reset: false }, me, None));
    // the browser's half joins it: an update AdminOwner takes
    let current = admin::sign(&browser_key, &admin::Request { owner, number: 1, ask: Ask::Op(Op::Update { key: me, reset: false }) }, None).unwrap();
    let joined = admin::join_update(&current, &half).unwrap();
    assert_eq!(admin::check(&joined), Ok(admin::Checked { signature: true, new_key: Some(true) }));

    // the board serves that owner now: STATUS says so (its own owner field stays its key's)
    assert_eq!(b.store.adopted(), Some((owner, 1)));
    assert_eq!(adopted(&mut b, 3), Some((owner, 1)));
    assert_eq!(status(&mut b, 4).3, setup_owner);
    assert_eq!(text(&b)[2], format!("Owner {}", short_address(&owner)));
    // the owner's next number: a slot for a device, signed by the board's key as the admin key
    let r2 = admin_sign(&mut b, 5, &set(owner, 2, 1, [0x44; 32])).unwrap();
    assert_eq!((r2.owner, r2.signer), (owner, me));
    assert!(admin::check(&r2).unwrap().signature);
    // its setup owner's requests: refused, and no second adoption; the same one again gives the
    // same half (its digest is the one recorded under its number)
    assert_eq!(admin_sign(&mut b, 6, &set(setup_owner, 1, 1, [1; 32])), Err((Code::Refused as u8, OTHER_OWNER.to_string())));
    assert_eq!(new_key(&mut b, 7, &req).unwrap().to_cbor(), half.to_cbor());
    assert_eq!(new_key(&mut b, 8, &as_new_key([0x55; 20], 1, false)), Err((Code::Refused as u8, admin::ADOPTED_ONCE.to_string())));
    assert_eq!(new_key(&mut b, 13, &as_new_key(owner, 2, false)), Err((Code::Refused as u8, admin::ADOPTED_ONCE.to_string())));
    assert_eq!(new_key(&mut b, 14, &as_new_key(owner, 1, true)), Err((Code::Refused as u8, NUMBER_USED.to_string())));

    // after a restart: it unlocks as usual (the stored owner is still its key's), and serves the
    // adopted owner only
    let shared = Shared::from(b.platform.flash.snapshot());
    let mut b = Board::new(shared.clone(), TestPlatform::new(shared, l.clone()), "test").unwrap();
    assert_eq!(adopted(&mut b, 9), Some((owner, 1)));
    unlock(&mut b, PIN);
    assert_eq!(b.store.phase(), Phase::Ready);
    assert_eq!(admin_sign(&mut b, 10, &set(setup_owner, 1, 1, [1; 32])), Err((Code::Refused as u8, OTHER_OWNER.to_string())));
    assert_eq!(admin_sign(&mut b, 11, &set(owner, 2, 1, [0x66; 32])), Err((Code::Refused as u8, NUMBER_USED.to_string())));
    assert_eq!(admin_sign(&mut b, 12, &set(owner, 2, 1, [0x44; 32])).unwrap().to_cbor(), r2.to_cbor());
    assert_eq!(admin_sign(&mut b, 13, &set(owner, 3, 2, [0x77; 32])).unwrap().number, 3);
    l.borrow().assert_no_reuse();

    // erased: the adoption goes with the log
    b.button(Right);
    b.button(Right);
    b.button(Both);
    b.button(Both);
    assert_eq!((b.store.phase(), b.store.adopted()), (Phase::Blank, None));
}

#[test]
fn what_a_board_refuses_as_the_new_key() {
    let (mut b, _, key) = admin_board(ledger());
    let setup_owner = b.store.identity().unwrap().owner;
    let (_, owner) = browser();
    // its own owner: its key already is that owner's admin key
    assert_eq!(new_key(&mut b, 2, &as_new_key(setup_owner, 1, false)), Err((Code::Refused as u8, admin::ALREADY_ADMIN.to_string())));
    // the ask in the other message type: not parsed
    request(&mut b, ty::ADMIN_SIGN, 3, &admin_payload(&as_new_key(owner, 1, false)));
    assert_eq!(parse_error(&answer(&b, 3).unwrap().payload).0, Code::BadPayload as u8);
    request(&mut b, ty::ADMIN_NEW_KEY, 4, &admin_payload(&set(owner, 1, 1, [1; 32])));
    assert_eq!(parse_error(&answer(&b, 4).unwrap().payload).0, Code::BadPayload as u8);
    // the reset's pages, then rejected on the board: nothing recorded
    request(&mut b, ty::ADMIN_NEW_KEY, 5, &admin_payload(&as_new_key(owner, 1, true)));
    b.button(Right);
    b.button(Right);
    assert_eq!(text(&b)[1..5], ["Every slot emptied:", "every device key, the", "browser's too, stops", "signing, every chain."]);
    b.button(Left);
    b.button(Left);
    b.button(Left);
    assert_eq!(parse_error(&answer(&b, 5).unwrap().payload).0, Code::Rejected as u8);
    b.button(Right);
    assert_eq!((b.store.adopted(), b.store.admin_ops().len()), (None, 0));
    // a board that has signed for its own owner: never another's admin key
    admin_sign(&mut b, 6, &set(setup_owner, 1, 1, [1; 32])).unwrap();
    assert_eq!(new_key(&mut b, 7, &as_new_key(owner, 1, false)), Err((Code::Refused as u8, admin::SIGNED_FOR_OWN.to_string())));
    assert_eq!(new_key(&mut b, 8, &as_new_key(owner, 2, true)), Err((Code::Refused as u8, admin::SIGNED_FOR_OWN.to_string())));
    assert_eq!(b.store.adopted(), None);
    let _ = key;
}

/// The admin device's known answers for fixed words (tests/vectors/admin.json), from the core: the
/// key, the owner, ADMIN_INFO's CBOR, and two requests under one number with the responses the
/// phone gives. tools/qemu_admin.py recovers the firmware in QEMU from these words and checks its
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
    // the last: number 3 replaces slot 1's key 0x11.. (AdminOwner's second version names the key it expects)
    let replace = admin::Request { owner: info.owner, number: 3, ask: Ask::Op(Op::Set { slot: 1, was: KeyRef::f([0x11; 32]), key: KeyRef::f([0x44; 32]) }) };
    let reqs: Vec<admin::Request> = vec![set(info.owner, 1, 1, [0x11; 32]), set(info.owner, 1, 1, [0x22; 32]), set(info.owner, 2, 2, [0x33; 32]), replace];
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

// --- the move to new words (level 6) ---

fn new_words_payload(req: &admin::Request, app_random: [u8; 32]) -> Vec<u8> {
    let mut p = admin_payload(req);
    p.extend_from_slice(&app_random);
    p
}

fn finish_payload(number: u32, key: [u8; 32]) -> Vec<u8> {
    [&number.to_be_bytes()[..], &key].concat()
}

fn move_req(owner: [u8; 20], number: u64, reset: bool) -> admin::Request {
    admin::Request { owner, number, ask: Ask::UpdateToNewWords { reset } }
}

/// From a move's first page through its words and their check, to its "Sign it?": the new words.
fn move_words(b: &mut TestBoard) -> Vec<String> {
    assert_eq!(title(b), "New admin words");
    b.button(Right);
    assert!(["Slots stay", "Slots emptied"].contains(&title(b).as_str()), "{}", title(b));
    b.button(Right);
    assert_eq!(title(b), "New words");
    b.button(Right);
    let mut words = Vec::new();
    for _ in 0..3 {
        assert_eq!(title(b), "New words");
        let winterlock_board::ui::Body::Lines(ls) = &b.screen().body else { panic!() };
        for l in ls {
            words.push(l.split_whitespace().nth(1).unwrap().to_string());
        }
        b.button(Right);
    }
    assert_eq!(title(b), "All written?");
    b.button(Both);
    for _ in 0..3 {
        pick_check_word(b, &words);
    }
    assert_eq!(title(b), "Sign it?");
    words
}

fn fresh_board(l: Rc<RefCell<Ledger>>) -> (TestBoard, Shared, leansphincs_f::Key) {
    let flash = Shared::new();
    let mut b = boot(flash.clone(), l);
    let words = setup(&mut b, 1, [9; 32], PIN);
    to_home(&mut b);
    let key = admin::admin_key(&seed_of(&words)).unwrap();
    (b, flash, key)
}

#[test]
fn a_board_moves_to_new_words_it_makes() {
    let l = ledger();
    let (mut b, flash, key) = fresh_board(l.clone());
    let owner = b.store.identity().unwrap().owner;
    admin_sign(&mut b, 2, &set(owner, 1, 1, [0x11; 32])).unwrap();

    // checked before any words: another owner, a number signed for
    let mut other = owner;
    other[0] ^= 1;
    for (id, req, why) in [(3, move_req(other, 2, false), OTHER_OWNER), (4, move_req(owner, 1, false), NUMBER_USED)] {
        request(&mut b, ty::ADMIN_NEW_WORDS, id, &new_words_payload(&req, [3; 32]));
        assert_eq!(parse_error(&answer(&b, id).unwrap().payload), (Code::Refused as u8, why.to_string()));
        b.button(Right);
    }
    // ADMIN_NEW_WORDS carries that ask only, and that ask comes only as it
    request(&mut b, ty::ADMIN_NEW_WORDS, 5, &new_words_payload(&set(owner, 2, 1, [1; 32]), [3; 32]));
    assert_eq!(parse_error(&answer(&b, 5).unwrap().payload).0, Code::BadPayload as u8);

    // the pages, the new words and their check; their key is recorded (PENDING) before "Sign it?",
    // and nothing is pending yet: the number is free
    let req = move_req(owner, 2, false);
    request(&mut b, ty::ADMIN_NEW_WORDS, 6, &new_words_payload(&req, [3; 32]));
    let words = move_words(&mut b);
    let new_key = admin::admin_key(&seed_of(&words)).unwrap();
    let new = new_key.public_key();
    assert_ne!(new, key.public_key());
    assert_eq!(b.store.admin().unwrap().fresh, Some(new));
    assert_eq!(moving(&mut b, 7), None);
    // signed: exactly what the phone answers for the same request and words, both halves
    b.button(Both);
    let f = answer(&b, 6).expect("signed").clone();
    assert_eq!(f.ty, ty::A_ADMIN_SIGNED);
    let resp = parse_admin_signed(&f.payload);
    assert_eq!(resp.to_cbor(), admin::sign(&key, &req, Some(&new_key)).unwrap().to_cbor());
    assert_eq!(admin::check(&resp), Ok(admin::Checked { signature: true, new_key: Some(true) }));
    b.button(Right);
    assert_eq!(text(&b)[3..5], ["Moving to new words,", "no. 2: finish it"]);

    // pending: STATUS says so; other requests are refused
    assert_eq!(moving(&mut b, 8), Some((2, new, false)));
    assert_eq!(admin_sign(&mut b, 9, &set(owner, 3, 1, [0x22; 32])), Err((Code::Refused as u8, admin::MOVING.to_string())));
    request(&mut b, ty::ADMIN_NEW_WORDS, 10, &new_words_payload(&move_req(owner, 2, true), [4; 32]));
    assert_eq!(parse_error(&answer(&b, 10).unwrap().payload), (Code::Refused as u8, admin::MOVING.to_string()));
    b.button(Right);

    // a restart keeps the move, and the same request signs both halves again, with no new words
    let mut b = boot(flash.clone(), l.clone());
    unlock(&mut b, PIN);
    assert_eq!(moving(&mut b, 11), Some((2, new, false)));
    request(&mut b, ty::ADMIN_NEW_WORDS, 12, &new_words_payload(&req, [5; 32]));
    assert_eq!(title(&b), "New admin words");
    confirm(&mut b);
    assert_eq!(answer(&b, 12).unwrap().payload, f.payload, "the same answer");
    b.button(Right);

    // finish: only the pending move's key and number; confirmed on the board; the answer is STATUS
    request(&mut b, ty::ADMIN_FINISH, 13, &finish_payload(2, key.public_key()));
    assert_eq!(parse_error(&answer(&b, 13).unwrap().payload), (Code::Refused as u8, admin::NOT_MOVING.to_string()));
    b.button(Right);
    request(&mut b, ty::ADMIN_FINISH, 14, &finish_payload(2, new));
    assert_eq!(title(&b), "Finish the move");
    b.button(Right);
    assert_eq!((title(&b), b.screen().right.as_str()), ("Old words stop".to_string(), "hold both: yes"));
    b.button(Both);
    let f = answer(&b, 14).unwrap().clone();
    assert_eq!(f.ty, ty::A_STATUS);
    b.button(Right);
    let own = admin::owner_address(&KeyRef::f(new)).unwrap();
    assert_eq!(status(&mut b, 15).2, new);
    assert_eq!(status(&mut b, 17).3, own, "its own owner field: the new key's");
    assert_eq!(adopted(&mut b, 18), Some((owner, 2)));
    assert_eq!(moving(&mut b, 19), None);
    assert_eq!(text(&b)[2], format!("Owner {}", short_address(&owner)));

    // it signs with the new words now, for the owner, under the next number
    let next = set(owner, 3, 1, [0x22; 32]);
    let r = admin_sign(&mut b, 20, &next).unwrap();
    assert_eq!(r.to_cbor(), admin::sign(&new_key, &next, None).unwrap().to_cbor());
    // finish again: nothing to do, STATUS
    request(&mut b, ty::ADMIN_FINISH, 21, &finish_payload(2, new));
    assert_eq!(answer(&b, 21).unwrap().ty, ty::A_STATUS);

    // after a restart it unlocks with the same PIN into the new words' key
    let mut b = boot(flash, l.clone());
    unlock(&mut b, PIN);
    assert_eq!(b.store.identity().map(|i| (i.key, i.owner, i.how)), Some((new, own, How::Moved)));
    let r = admin_sign(&mut b, 22, &set(owner, 4, 2, [0x33; 32])).unwrap();
    assert_eq!(r.signer, KeyRef::f(new));
    l.borrow().assert_no_reuse();
}

#[test]
fn a_move_declined_or_abandoned() {
    let l = ledger();
    let (mut b, _flash, key) = fresh_board(l.clone());
    let owner = b.store.identity().unwrap().owner;

    // declined at "Sign it?": new words recorded, nothing pending, the number free
    request(&mut b, ty::ADMIN_NEW_WORDS, 2, &new_words_payload(&move_req(owner, 1, false), [3; 32]));
    let words = move_words(&mut b);
    b.button(Left);
    assert_eq!(parse_error(&answer(&b, 2).unwrap().payload).0, Code::Rejected as u8);
    b.button(Right);
    assert_eq!(moving(&mut b, 3), None);
    assert!(b.store.admin().unwrap().fresh.is_some());
    // declined at the first page: nothing at all
    request(&mut b, ty::ADMIN_NEW_WORDS, 4, &new_words_payload(&move_req(owner, 1, false), [3; 32]));
    b.button(Left);
    assert_eq!(parse_error(&answer(&b, 4).unwrap().payload).0, Code::Rejected as u8);
    b.button(Right);

    // another move: fresh words again, signed, then abandoned
    request(&mut b, ty::ADMIN_NEW_WORDS, 5, &new_words_payload(&move_req(owner, 1, true), [6; 32]));
    let words2 = move_words(&mut b);
    assert_ne!(words2, words, "new words each time");
    b.button(Both);
    assert_eq!(answer(&b, 5).unwrap().ty, ty::A_ADMIN_SIGNED);
    b.button(Right);
    let new = admin::admin_key(&seed_of(&words2)).unwrap().public_key();
    assert_eq!(moving(&mut b, 6), Some((1, new, true)));
    request(&mut b, ty::ADMIN_ABANDON, 7, &2u32.to_be_bytes());
    assert_eq!(parse_error(&answer(&b, 7).unwrap().payload), (Code::Refused as u8, admin::NOT_MOVING.to_string()));
    b.button(Right);
    request(&mut b, ty::ADMIN_ABANDON, 8, &1u32.to_be_bytes());
    assert_eq!(title(&b), "Abandon the move");
    b.button(Both);
    assert_eq!(answer(&b, 8).unwrap().ty, ty::A_STATUS);
    b.button(Right);
    assert_eq!(moving(&mut b, 9), None);
    // the board keeps its key; the number stays used; the next one signs with the old key
    assert_eq!(status(&mut b, 10).2, key.public_key());
    assert_eq!(admin_sign(&mut b, 11, &set(owner, 1, 1, [0x11; 32])), Err((Code::Refused as u8, NUMBER_USED.to_string())));
    assert_eq!(admin_sign(&mut b, 12, &set(owner, 2, 1, [0x11; 32])).unwrap().signer, KeyRef::f(key.public_key()));
    // abandon again: nothing pending, STATUS
    request(&mut b, ty::ADMIN_ABANDON, 13, &1u32.to_be_bytes());
    assert_eq!(answer(&b, 13).unwrap().ty, ty::A_STATUS);
    l.borrow().assert_no_reuse();
}
