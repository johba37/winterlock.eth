//! Every flow of the board, natively, through its buttons and its USB messages: setup, unlock,
//! wrong PINs, enrolment, the kinds of transaction, the key log's limits, recovery, erase, and
//! the requests a board must refuse. The outputs are checked with the core's verifiers (the
//! contracts' rules); `vectors.rs` checks them against the Python signer byte for byte.

mod common;

use std::cell::RefCell;
use std::rc::Rc;

use common::*;
use winterlock_board::decode::TOKENS;
use winterlock_board::input::Button::{Both, Left, Right};
use winterlock_board::proto::{Code, ty};
use winterlock_board::store::Phase;
use winterlock_core::safe::{Operation, SafeTx};
use winterlock_core::derive::{TreePlace, erc8499};
use winterlock_core::{U256, combined, leansphincs_f, owner, phrase, safe, wots};

/// The member key of a seed under ERC-8499, as the core makes it (keys.rs): leanSphincs-f.
fn member_key(seed: &[u8; 32]) -> leansphincs_f::Key {
    erc8499::stateless_f_key(&erc8499::phrase_root(seed).unwrap()).unwrap()
}

/// The seed of the board's tree for SAFE on CHAIN from `start`: device 0 at the main key's first generation.
fn tree_seed(owner_addr: &[u8; 20], start: u64) -> wots::Seed {
    combined::tree_seed(&TreePlace { chain: CHAIN, owner: *owner_addr, safe: SAFE, device: 0, generation: 0, start })
}

const CHAIN: u64 = 42161;
const SAFE: [u8; 20] = [0x5A; 20];
const PARENT: [u8; 20] = [0x7E; 20];
const BOB: [u8; 20] = [0xB0; 20];

fn ledger() -> Rc<RefCell<Ledger>> {
    Rc::new(RefCell::new(Ledger::default()))
}

fn eth(nonce: u64, wei: u64) -> SafeTx {
    SafeTx { to: BOB, value: U256::from_u64(wei), nonce: U256::from_u64(nonce), ..Default::default() }
}

fn usdc(nonce: u64, amount: u64) -> SafeTx {
    let mut data = vec![0xa9, 0x05, 0x9c, 0xbb];
    data.extend_from_slice(&[0; 12]);
    data.extend_from_slice(&BOB);
    data.extend_from_slice(&U256::from_u64(amount).0);
    SafeTx { to: TOKENS[0].address, data, nonce: U256::from_u64(nonce), ..Default::default() }
}

/// A set-up, unlocked board with one key tree for SAFE from nonce 0; returns it with the words.
fn ready_board(l: Rc<RefCell<Ledger>>) -> (TestBoard, Vec<String>, Identity, Enrolled) {
    let flash = Shared::new();
    let mut b = boot(flash, l);
    let words = setup(&mut b, 1, [9; 32], PIN);
    let id = parse_identity(&answer(&b, 1).unwrap().payload);
    to_home(&mut b);
    request(&mut b, ty::ENROL, 2, &enrol_payload(CHAIN, &SAFE, 0));
    confirm(&mut b);
    let e = parse_enrolled(&answer(&b, 2).expect("enrolled").payload);
    b.button(Right);
    (b, words, id, e)
}

fn sign(b: &mut TestBoard, id: u16, tx: &SafeTx, parent: Option<&SafeTx>) -> Result<Signed, (u8, String)> {
    request(b, ty::SIGN, id, &sign_payload(CHAIN, &SAFE, &[0; 24], tx, parent));
    if answer(b, id).is_none() {
        confirm(b);
    }
    let f = answer(b, id).expect("an answer").clone();
    if title(b) != "Winterlock" {
        b.button(Right);
    }
    match f.ty {
        ty::A_SIGNED => Ok(parse_signed(&f.payload)),
        ty::A_ERROR => Err(parse_error(&f.payload)),
        t => panic!("answer type {t:#x}"),
    }
}

/// What the owner contract checks: the signature verifies to the enrolled root, and its SafeTx
/// words hash to what the Safe asks about.
fn verify(e: &Enrolled, owner_addr: &[u8; 20], tx: &SafeTx, s: &Signed) {
    let sig = owner::parse_tx_signature_data(&s.data).expect("a transaction signature");
    assert_eq!((sig.slot, sig.device, sig.safe), (s.slot, 0, SAFE));
    assert_eq!(sig.words, tx.words());
    let h = safe::hash_of_words(CHAIN, &SAFE, &sig.words);
    assert_eq!(h, tx.hash(CHAIN, &SAFE));
    assert_eq!(h, s.hash);
    let nonce = tx.nonce.to_u64().unwrap();
    assert_eq!(owner::key_index(nonce, e.start, s.slot, e.height as u32), Ok(s.key_index));
    let seed = tree_seed(owner_addr, e.start);
    assert_eq!(wots::verify_root(&seed, s.key_index, &h, sig.wots_sig, sig.path), Some(e.root));
}

#[test]
fn setup_gives_the_identity_of_its_words() {
    let l = ledger();
    let (mut b, words, id, e) = ready_board(l.clone());
    // the words shown are the seed's, and the member key and owner are the core's for that seed
    let text = words.join(" ");
    let seed = phrase::to_seed(&text).expect("24 words with a good checksum");
    let key = member_key(&seed);
    assert_eq!(key.public_key(), id.member_key);
    assert_eq!(combined::owner_address_f(&id.member_key).unwrap(), id.owner);
    assert_eq!(id.how, 0);
    // the seed came from both sides' randomness, under the board's label
    let mut board_random = [0u8; 32];
    TestPlatform::new(Shared::new(), ledger()).random_first(&mut board_random);
    assert_eq!(seed, winterlock_board::keys::mix_seed(&board_random, &[9; 32]));
    // the certificate verifies under the member key as the owner takes it, for this Safe, chain and start
    let digest = combined::certificate_digest(CHAIN, &id.owner, &SAFE, 0, 0, &e.root, 10, 0);
    assert!(combined::key_signature_valid(&id.member_key, &digest, &e.sig));
    assert_eq!((e.chain, e.safe, e.start, e.height), (CHAIN, SAFE, 0, 10));
    // the gas key is the core's
    request(&mut b, ty::GAS_KEY, 3, &[]);
    assert_eq!(answer(&b, 3).unwrap().payload, erc8499::gas_key(&erc8499::phrase_root(&seed).unwrap()).unwrap());
    assert_eq!(l.borrow().certificates, 1);
}

#[test]
fn transactions_of_each_kind() {
    let l = ledger();
    let (mut b, _, id, e) = ready_board(l.clone());

    // ETH: three pages and a confirmation
    let t = eth(0, 1_500_000_000_000_000_000);
    request(&mut b, ty::SIGN, 10, &sign_payload(CHAIN, &SAFE, &[0; 24], &t, None));
    assert_eq!(title(&b), "Send");
    assert!(text(&b).iter().any(|x| x.contains("1.5 ETH")), "{:?}", text(&b));
    confirm(&mut b);
    let s = parse_signed(&answer(&b, 10).unwrap().payload);
    assert_eq!((s.slot, s.key_index), (0, 0));
    verify(&e, &id.owner, &t, &s);
    b.button(Right);

    // a second, different transaction at nonce 0: the second key
    let t2 = usdc(0, 12_500_000);
    request(&mut b, ty::SIGN, 11, &sign_payload(CHAIN, &SAFE, &[0; 24], &t2, None));
    assert!(text(&b).iter().any(|x| x.contains("12.5 USDC")), "{:?}", text(&b));
    confirm(&mut b);
    let s2 = parse_signed(&answer(&b, 11).unwrap().payload);
    assert_eq!((s2.slot, s2.key_index), (1, 1));
    verify(&e, &id.owner, &t2, &s2);
    b.button(Right);

    // the first again: the same key and the same signature, no new record
    let again = sign(&mut b, 12, &t, None).unwrap();
    assert_eq!((again.slot, again.data.clone()), (0, s.data.clone()));

    // a third version at nonce 0: refused before anything is shown
    let (code, why) = sign(&mut b, 13, &eth(0, 7), None).unwrap_err();
    assert_eq!(code, Code::Refused as u8, "{why}");
    assert!(why.contains("both keys"), "{why}");

    // approveHash on a parent Safe, with the parent's fields: the parent's transfer is shown
    let parent = eth(3, 2_000_000_000_000_000_000);
    let ph = parent.hash(CHAIN, &PARENT);
    let mut data = vec![0xd4, 0xd9, 0xbd, 0xcd];
    data.extend_from_slice(&ph);
    let approve = SafeTx { to: PARENT, data, nonce: U256::from_u64(1), ..Default::default() };
    request(&mut b, ty::SIGN, 14, &sign_payload(CHAIN, &SAFE, &[0; 24], &approve, Some(&parent)));
    assert_eq!(title(&b), "Approve");
    b.button(Right);
    assert_eq!(title(&b), "Nested: Send");
    assert!(text(&b).iter().any(|x| x.contains("2 ETH")), "{:?}", text(&b));
    confirm(&mut b);
    let s3 = parse_signed(&answer(&b, 14).unwrap().payload);
    verify(&e, &id.owner, &approve, &s3);
    b.button(Right);

    // the parent's fields must hash to the argument
    let mut wrong = parent.clone();
    wrong.value = U256::from_u64(1);
    let (code, why) = sign(&mut b, 15, &approve, Some(&wrong)).unwrap_err();
    assert_eq!(code, Code::Refused as u8);
    assert!(why.contains("don't hash"), "{why}");

    // execTransaction on a parent Safe: the parent's transfer is read from the call and shown
    let exec = SafeTx { to: PARENT, data: exec_data(&eth(0, 3_000_000_000_000_000_000), &[7; 65]), nonce: U256::from_u64(8), ..Default::default() };
    request(&mut b, ty::SIGN, 40, &sign_payload(CHAIN, &SAFE, &[0; 24], &exec, None));
    assert_eq!(title(&b), "Execute");
    assert!(text(&b).iter().any(|x| x.contains("65 signature bytes")), "{:?}", text(&b));
    b.button(Right);
    assert_eq!(title(&b), "Nested: Send");
    assert!(text(&b).iter().any(|x| x.contains("3 ETH")), "{:?}", text(&b));
    while b.screen().right != "hold both: sign" {
        b.button(Right);
    }
    assert!(text(&b).iter().any(|x| x.contains("Execute nested tx:")), "{:?}", text(&b));
    b.button(Both);
    let s5 = parse_signed(&answer(&b, 40).expect("one confirmation is enough").payload);
    verify(&e, &id.owner, &exec, &s5);
    b.button(Right);
    // with anything after the call, it isn't read (Safe's app appends the transaction's fields:
    // the app takes them off)
    let mut longer = SafeTx { nonce: U256::from_u64(9), ..exec.clone() };
    longer.data.extend_from_slice(&[0; 32]);
    request(&mut b, ty::SIGN, 41, &sign_payload(CHAIN, &SAFE, &[0; 24], &longer, None));
    assert_eq!(title(&b), "NOT DECODED");
    b.button(Left);
    assert_eq!(parse_error(&answer(&b, 41).unwrap().payload).0, Code::Rejected as u8);
    b.button(Right);
    // the parent's delegate call, and its ETH to the board's own owner contract: refused
    let parent_dc = SafeTx { operation: Operation::DelegateCall, ..eth(0, 1) };
    let (_, why) = sign(&mut b, 42, &SafeTx { data: exec_data(&parent_dc, &[7; 65]), ..longer.clone() }, None).unwrap_err();
    assert!(why.contains("delegate call"), "{why}");
    let parent_to_owner = SafeTx { to: id.owner, ..eth(0, 1) };
    let (_, why) = sign(&mut b, 43, &SafeTx { data: exec_data(&parent_to_owner, &[7; 65]), ..longer.clone() }, None).unwrap_err();
    assert!(why.contains("can't receive ETH"), "{why}");

    // anything else: not decoded, and a second confirmation
    let raw = SafeTx { to: [0xCC; 20], data: vec![0x12, 0x34, 0x56, 0x78, 0, 1], value: U256::from_u64(5), nonce: U256::from_u64(2), ..Default::default() };
    request(&mut b, ty::SIGN, 16, &sign_payload(CHAIN, &SAFE, &[0; 24], &raw, None));
    assert_eq!(title(&b), "NOT DECODED");
    assert!(text(&b).iter().any(|x| x.contains("0x12345678")), "{:?}", text(&b));
    while b.screen().right != "hold both: sign" {
        b.button(Right);
    }
    b.button(Both);
    assert_eq!(title(&b), "Not decoded", "a second confirmation");
    assert!(answer(&b, 16).is_none(), "nothing signed after the first confirmation");
    b.button(Both);
    let s4 = parse_signed(&answer(&b, 16).unwrap().payload);
    verify(&e, &id.owner, &raw, &s4);
    b.button(Right);

    // the same, rejected at the second confirmation
    let raw2 = SafeTx { nonce: U256::from_u64(4), ..raw.clone() };
    request(&mut b, ty::SIGN, 17, &sign_payload(CHAIN, &SAFE, &[0; 24], &raw2, None));
    while b.screen().right != "hold both: sign" {
        b.button(Right);
    }
    press(&mut b, &[Both, Left]);
    assert_eq!(parse_error(&answer(&b, 17).unwrap().payload).0, Code::Rejected as u8);
    b.button(Right);

    // a delegate call: refused
    let dc = SafeTx { operation: Operation::DelegateCall, ..eth(5, 1) };
    let (code, why) = sign(&mut b, 18, &dc, None).unwrap_err();
    assert_eq!(code, Code::Refused as u8);
    assert!(why.contains("delegate"), "{why}");

    // ETH or tokens to the board's own owner contract: refused before anything is shown or a key
    // is used (the first wired board signed such a transfer, 2026-11-15)
    let (code, why) = sign(&mut b, 30, &SafeTx { to: id.owner, ..eth(5, 1) }, None).unwrap_err();
    assert_eq!(code, Code::Refused as u8);
    assert!(why.contains("can't receive ETH"), "{why}");
    let mut to_owner = usdc(5, 1);
    to_owner.data[16..36].copy_from_slice(&id.owner);
    let (code, why) = sign(&mut b, 31, &to_owner, None).unwrap_err();
    assert_eq!(code, Code::Refused as u8);
    assert!(why.contains("can't move them"), "{why}");
    let raw_eth = SafeTx { to: id.owner, data: vec![0x12, 0x34, 0x56, 0x78], value: U256::from_u64(1), nonce: U256::from_u64(5), ..Default::default() };
    assert!(sign(&mut b, 32, &raw_eth, None).unwrap_err().1.contains("can't receive ETH"));
    let mut approve_to_owner = approve.clone();
    let parent_to_owner = SafeTx { to: id.owner, ..eth(4, 1) };
    approve_to_owner.data[4..36].copy_from_slice(&parent_to_owner.hash(CHAIN, &PARENT));
    approve_to_owner.nonce = U256::from_u64(5);
    assert!(sign(&mut b, 33, &approve_to_owner, Some(&parent_to_owner)).unwrap_err().1.contains("can't receive ETH"), "the parent's transfer too");

    // refund fields: shown, and a second confirmation
    let gas = SafeTx { gas_price: U256::from_u64(1_000_000_000), refund_receiver: [0xEE; 20], ..eth(6, 1) };
    request(&mut b, ty::SIGN, 19, &sign_payload(CHAIN, &SAFE, &[0; 24], &gas, None));
    let mut seen = false;
    while b.screen().right != "hold both: sign" {
        seen |= title(&b) == "Gas refund";
        b.button(Right);
    }
    assert!(seen, "the refund page");
    press(&mut b, &[Both]);
    assert_eq!(title(&b), "Not decoded");
    b.button(Both);
    verify(&e, &id.owner, &gas, &parse_signed(&answer(&b, 19).unwrap().payload));
    b.button(Right);

    // rejecting on the first page
    request(&mut b, ty::SIGN, 20, &sign_payload(CHAIN, &SAFE, &[0; 24], &eth(7, 1), None));
    b.button(Left);
    assert_eq!(parse_error(&answer(&b, 20).unwrap().payload).0, Code::Rejected as u8);
    b.button(Right);

    // a nonce outside the tree (512 nonces from 0)
    let (code, _) = sign(&mut b, 21, &eth(512, 1), None).unwrap_err();
    assert_eq!(code, Code::Refused as u8);
    // another Safe: no tree
    request(&mut b, ty::SIGN, 22, &sign_payload(CHAIN, &PARENT, &[0; 24], &eth(0, 1), None));
    let (code, why) = parse_error(&answer(&b, 22).unwrap().payload);
    assert_eq!(code, Code::Refused as u8);
    assert!(why.contains("enrol first"), "{why}");

    l.borrow().assert_no_reuse();
    assert_eq!(l.borrow().signatures, 7);
}

#[test]
fn restart_locks_and_wrong_pins_erase() {
    let l = ledger();
    let (b, words, id, e) = ready_board(l.clone());
    let flash = b.platform.flash.clone();
    drop(b);
    // a restart: locked until the PIN, which is counted before it is checked
    let mut b = boot(flash.clone(), l.clone());
    assert_eq!(title(&b), "Enter PIN");
    request(&mut b, ty::SIGN, 5, &sign_payload(CHAIN, &SAFE, &[0; 24], &eth(0, 1), None));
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
    let s = sign(&mut b, 6, &eth(0, 1), None).unwrap();
    verify(&e, &id.owner, &eth(0, 1), &s);
    drop(b);
    // three wrong in a row erase the seed and the key log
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
    let seed = phrase::to_seed(&words.join(" ")).unwrap();
    let mem = flash.0.borrow().mem.clone();
    assert!(!mem.windows(32).any(|w| w == seed), "the seed is gone from the flash");
    assert!(!mem.windows(24).any(|w| w == e.root), "the key log is gone");
    request(&mut b, ty::GAS_KEY, 7, &[]);
    assert_eq!(parse_error(&answer(&b, 7).unwrap().payload).0, Code::NotSetUp as u8);
    l.borrow().assert_no_reuse();
}

#[test]
fn recovery_from_the_words() {
    let l = ledger();
    let (b, words, id, _) = ready_board(l.clone());
    drop(b);
    // a new board, recovered letter by letter
    let mut b = boot(Shared::new(), l.clone());
    request(&mut b, ty::RECOVER, 1, &[]);
    assert_eq!(title(&b), "Recover");
    b.button(Right);
    for (i, w) in words.iter().enumerate() {
        assert_eq!(title(&b), format!("Word {}", i + 1));
        type_word(&mut b, w);
    }
    assert_eq!(title(&b), "Choose a PIN", "{:?}", text(&b));
    b.button(Right);
    enter_pin(&mut b, &[4, 4, 4, 4]);
    enter_pin(&mut b, &[4, 4, 4, 4]);
    let rid = parse_identity(&answer(&b, 1).unwrap().payload);
    assert_eq!((rid.member_key, rid.owner, rid.how), (id.member_key, id.owner, 1));
    b.button(Right);
    assert_eq!(title(&b), "Recovered");
    b.button(Right);
    // no key trees: it must enrol before it signs
    let (code, why) = sign(&mut b, 2, &eth(5, 1), None).unwrap_err();
    assert_eq!(code, Code::Refused as u8);
    assert!(why.contains("enrol first"), "{why}");
    request(&mut b, ty::ENROL, 3, &enrol_payload(CHAIN, &SAFE, 5));
    confirm(&mut b);
    let e = parse_enrolled(&answer(&b, 3).unwrap().payload);
    b.button(Right);
    let s = sign(&mut b, 4, &eth(5, 1), None).unwrap();
    verify(&e, &id.owner, &eth(5, 1), &s);
    // a start must grow per Safe
    request(&mut b, ty::ENROL, 5, &enrol_payload(CHAIN, &SAFE, 5));
    assert_eq!(parse_error(&answer(&b, 5).unwrap().payload).0, Code::Refused as u8);
    l.borrow().assert_no_reuse();
}

#[test]
fn recovery_names_a_bad_checksum_and_fixes_a_word() {
    let l = ledger();
    let seed = [0x42u8; 32];
    let words: Vec<String> = phrase::to_phrase(&seed).iter().map(|w| w.to_string()).collect();
    let mut b = boot(Shared::new(), l);
    request(&mut b, ty::RECOVER, 1, &[]);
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
    press(&mut b, &[Right, Right, Both]);
    assert_eq!(title(&b), "Word 3");
    type_word(&mut b, &words[2]);
    assert_eq!(title(&b), "Choose a PIN");
}

#[test]
fn setup_check_asks_again_after_a_wrong_word() {
    let l = ledger();
    let mut b = boot(Shared::new(), l);
    request(&mut b, ty::SETUP, 1, &[1; 32]);
    b.button(Right);
    let mut words = Vec::new();
    for _ in 0..6 {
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
    for _ in 0..6 {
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
    let (mut b, _, id, _) = ready_board(l);
    b.button(Right); // the menu
    assert_eq!(title(&b), "Menu");
    b.button(Both); // owner address
    assert_eq!(title(&b), "Owner address");
    let hex = winterlock_core::hex::checksum(&id.owner);
    assert_eq!(text(&b)[1..4].concat().replace(' ', ""), hex);
    b.button(Left);
    press(&mut b, &[Right, Both]);
    assert_eq!(title(&b), "Key tree");
    assert!(text(&b).iter().any(|x| x.contains("nonces 0-511")), "{:?}", text(&b));
    press(&mut b, &[Left, Right, Both]);
    assert_eq!(title(&b), "Erase board?");
    b.button(Left);
    assert_eq!(title(&b), "Menu");
    b.button(Both);
    b.button(Both);
    assert_eq!(title(&b), "Erased");
    assert_eq!(b.store.phase(), Phase::Blank);
    // a blank board takes a new setup
    b.button(Right);
    let words = setup(&mut b, 9, [3; 32], PIN);
    assert_eq!(words.len(), 24);
}

/// A board that a firmware before 0.1.3 set up: the same seed, but its member key (and trees) from
/// the key types before they named Winterlock. Once the PIN is in, the board says so, signs
/// nothing, and erases when asked; the same words then recover it with this firmware's keys.
#[test]
fn keys_of_an_earlier_firmware_are_refused() {
    use winterlock_board::keys;
    use winterlock_board::store::{How, Role, Store};
    // 0.1.4's member key: leanSphincs under winterlock.eth/leanSPHINCS-keccak/b10, with its kept leaves (16 KB, as many
    // bytes as this firmware's kept nodes) and its WinterlockOwner v2. Before 0.1.3 the key type had no definer's
    // name: another member key again, the same case.
    let seed = [0x3C; 32];
    let old = erc8499::stateless_key(&erc8499::phrase_root(&seed).unwrap()).unwrap();
    assert_ne!(old.public_key(), member_key(&seed).public_key());
    let old_owner = owner::owner_address(&old.public_key()).unwrap();
    assert_ne!(old_owner, combined::owner_address_f(&member_key(&seed).public_key()).unwrap());
    let flash = Shared::new();
    {
        let (mut store, _) = Store::open(flash.clone()).unwrap();
        let salt = [0x11; 32];
        store.setup(Role::Member, &seed, How::Setup, &old.public_key(), old.kept_leaves(), &salt, &keys::pin_check(&salt, PIN), &old_owner).unwrap();
    }
    let l = ledger();
    let mut b = boot(flash.clone(), l.clone());
    assert_eq!(title(&b), "Enter PIN");
    enter_pin(&mut b, PIN);
    assert_eq!(title(&b), "Older firmware");
    let lines = ["Made by firmware", "before 0.1.8, for", "another owner.", "It signs nothing."];
    assert_eq!(text(&b)[1..5], lines);
    assert!(lines.iter().all(|x| x.len() <= winterlock_board::ui::COLS));
    // the app sees a damaged board, and requests are refused with the reason
    request(&mut b, ty::STATUS, 70, &[]);
    let st = &answer(&b, 70).unwrap().payload;
    assert_eq!(st[2 + st[1] as usize], 3);
    request(&mut b, ty::ENROL, 71, &enrol_payload(CHAIN, &SAFE, 0));
    let (code, why) = parse_error(&answer(&b, 71).unwrap().payload);
    assert_eq!(code, Code::Damaged as u8);
    assert!(why.contains("before 0.1.8"), "{why}");
    // other buttons keep the screen; holding both asks, and erases
    b.button(Right);
    assert_eq!(title(&b), "Older firmware");
    b.button(Both);
    assert_eq!(title(&b), "Erase board?");
    b.button(Left);
    assert_eq!(title(&b), "Older firmware");
    b.button(Both);
    b.button(Both);
    assert_eq!(title(&b), "Erased");
    assert_eq!(b.store.phase(), Phase::Blank);
    // the same words recover it, now with this firmware's member key
    let words: Vec<String> = phrase::to_phrase(&seed).iter().map(|w| w.to_string()).collect();
    b.button(Right);
    request(&mut b, ty::RECOVER, 72, &[]);
    assert_eq!(title(&b), "Recover");
    b.button(Right);
    for w in &words {
        type_word(&mut b, w);
    }
    assert_eq!(title(&b), "Choose a PIN");
    b.button(Right);
    enter_pin(&mut b, PIN);
    enter_pin(&mut b, PIN);
    let id = parse_identity(&answer(&b, 72).unwrap().payload);
    assert_eq!(id.member_key, member_key(&seed).public_key());
    // and it unlocks after a restart
    let mut b = boot(Shared::from(flash.snapshot()), l);
    unlock(&mut b, PIN);
}

/// A board set up for this firmware's member key but another owner, which seeds its key trees: as
/// 0.1.5 computed the combined owner before WotsVerifierD6, 0.1.7 the same implementation as now with
/// the key verifier StatelessVerifierAdapter (and 0.1.3 the owner of the implementation before
/// 2026-12-05). Once the PIN is in, the board says so, signs nothing, and
/// erases when asked; the same words then recover it with this firmware's owner.
#[test]
fn an_owner_of_an_earlier_firmware_is_refused() {
    use winterlock_board::keys;
    use winterlock_board::store::{How, Role, Store};
    use winterlock_core::hex::h20;
    let seed = [0x3D; 32];
    let key = member_key(&seed);
    let owner_now = combined::owner_address_f(&key.public_key()).unwrap();
    // 0.1.5's owner for this member key: the first build's implementation and factory
    let (implementation, factory) = (h20("85c416d75C20258Eb33450417AA54c81E86C74cC"), h20("5625B9e35a443A6c4D9c39c42E8b7A3105128d53"));
    // with the key verifier of 0.1.7 and older, StatelessVerifierAdapter
    let adapter = h20("Dba932c1D13f052770414C47D6d6c35a2348529f");
    let earlier_owner = combined::owner_address_with(&adapter, &key.public_key(), &implementation, &factory).unwrap();
    assert_ne!(earlier_owner, owner_now);
    // 0.1.7's owner: this implementation and factory, with the adapter
    assert_ne!(combined::owner_address(&adapter, &key.public_key()).unwrap(), owner_now);
    let flash = Shared::new();
    {
        let (mut store, _) = Store::open(flash.clone()).unwrap();
        let salt = [0x12; 32];
        store.setup(Role::Member, &seed, How::Setup, &key.public_key(), key.kept_nodes(), &salt, &keys::pin_check(&salt, PIN), &earlier_owner).unwrap();
    }
    let l = ledger();
    let mut b = boot(flash.clone(), l.clone());
    assert_eq!(title(&b), "Enter PIN");
    enter_pin(&mut b, PIN);
    assert_eq!(title(&b), "Older firmware");
    assert_eq!(text(&b)[1..5], ["Made by firmware", "before 0.1.8, for", "another owner.", "It signs nothing."]);
    request(&mut b, ty::STATUS, 80, &[]);
    let st = &answer(&b, 80).unwrap().payload;
    assert_eq!(st[2 + st[1] as usize], 3);
    request(&mut b, ty::ENROL, 81, &enrol_payload(CHAIN, &SAFE, 0));
    let (code, why) = parse_error(&answer(&b, 81).unwrap().payload);
    assert_eq!(code, Code::Damaged as u8);
    assert!(why.contains("another owner"), "{why}");
    b.button(Both);
    b.button(Both);
    assert_eq!(title(&b), "Erased");
    let words: Vec<String> = phrase::to_phrase(&seed).iter().map(|w| w.to_string()).collect();
    b.button(Right);
    request(&mut b, ty::RECOVER, 82, &[]);
    b.button(Right);
    for w in &words {
        type_word(&mut b, w);
    }
    b.button(Right);
    enter_pin(&mut b, PIN);
    enter_pin(&mut b, PIN);
    let id = parse_identity(&answer(&b, 82).unwrap().payload);
    assert_eq!((id.member_key, id.owner), (key.public_key(), owner_now));
    let mut b = boot(Shared::from(flash.snapshot()), l);
    unlock(&mut b, PIN);
}

#[test]
fn requests_a_board_refuses() {
    let l = ledger();
    let mut b = boot(Shared::new(), l.clone());
    // not set up
    for (t, p) in [(ty::GAS_KEY, vec![]), (ty::TREES, vec![]), (ty::ENROL, enrol_payload(1, &SAFE, 0))] {
        request(&mut b, t, 40 + t as u16, &p);
        assert_eq!(parse_error(&answer(&b, 40 + t as u16).unwrap().payload).0, Code::NotSetUp as u8);
    }
    // unknown type, bad payload, bad version
    request(&mut b, 0x55, 1, &[]);
    assert_eq!(parse_error(&answer(&b, 1).unwrap().payload).0, Code::UnknownType as u8);
    request(&mut b, ty::SETUP, 2, &[1, 2, 3]);
    assert_eq!(parse_error(&answer(&b, 2).unwrap().payload).0, Code::BadPayload as u8);
    // busy while a setup waits for the member, and cancelled by the app
    request(&mut b, ty::SETUP, 3, &[0; 32]);
    request(&mut b, ty::RECOVER, 4, &[]);
    assert_eq!(parse_error(&answer(&b, 4).unwrap().payload).0, Code::Busy as u8);
    request(&mut b, ty::STATUS, 5, &[]);
    assert_eq!(answer(&b, 5).unwrap().ty, ty::A_STATUS);
    request(&mut b, ty::CANCEL, 6, &[]);
    assert_eq!(parse_error(&answer(&b, 3).unwrap().payload).0, Code::Cancelled as u8);
    assert_eq!(answer(&b, 6).unwrap().ty, ty::A_DONE);
    assert_eq!(title(&b), "Winterlock");
    // set up: a second setup is refused
    let (mut b, _, _, _) = ready_board(l);
    request(&mut b, ty::SETUP, 50, &[0; 32]);
    assert_eq!(parse_error(&answer(&b, 50).unwrap().payload).0, Code::AlreadySetUp as u8);
    request(&mut b, ty::TREES, 51, &[]);
    assert_eq!(answer(&b, 51).unwrap().ty, ty::A_TREES);
    // the booted event came first, with id 0
    assert_eq!(b.platform.sent[0].ty, ty::EV_BOOTED);
}

#[test]
fn both_cores_give_the_same_bytes() {
    // the member key and a tree made with the jobs on two threads, as two cores
    let l = ledger();
    let flash = Shared::new();
    let mut b = boot(flash, l.clone());
    b.platform.threads = true;
    let words = setup(&mut b, 1, [9; 32], PIN);
    let id = parse_identity(&answer(&b, 1).unwrap().payload);
    let seed = phrase::to_seed(&words.join(" ")).unwrap();
    assert_eq!(member_key(&seed).public_key(), id.member_key);
    to_home(&mut b);
    request(&mut b, ty::ENROL, 2, &enrol_payload(CHAIN, &SAFE, 0));
    confirm(&mut b);
    let e = parse_enrolled(&answer(&b, 2).unwrap().payload);
    // the certificate is the one the core makes on one core
    let key = member_key(&seed);
    let digest = combined::certificate_digest(CHAIN, &id.owner, &SAFE, 0, 0, &e.root, 10, 0);
    assert_eq!(e.sig, combined::key_signature(&key.sign(&digest).unwrap()));
}

impl TestPlatform {
    /// The bytes `random` gives first on a fresh platform: the board's half of the seed.
    fn random_first(&mut self, out: &mut [u8]) {
        use winterlock_board::Platform;
        self.random(out);
    }
}
