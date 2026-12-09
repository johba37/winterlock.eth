//! The test bench: a board on a simulated flash, a platform that records what the board shows
//! and sends, and helpers that press the buttons through each flow.
#![allow(dead_code)]

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::rc::Rc;

use embedded_storage::nor_flash::{ErrorType, NorFlash, ReadNorFlash};
use winterlock_board::input::Button;
use winterlock_board::proto::{self, Deframer, Frame, Reader, Writer, ty};
use winterlock_board::sim::{SimError, SimFlash};
use winterlock_board::store::log::Log;
use winterlock_board::store::{Phase, Store};
use winterlock_board::ui::{Body, Frame as Pixels, Screen};
use winterlock_board::{Board, Platform};
use winterlock_core::{admin, phrase};

pub const SECTORS: usize = 128; // a 512 KB partition: plenty for the tests, quick to scan
pub const PIN: &[u8] = &[2, 0, 2, 6];

/// A simulated flash that the test and the board share.
#[derive(Clone)]
pub struct Shared(pub Rc<RefCell<SimFlash>>);

impl Shared {
    pub fn new() -> Self {
        Shared(Rc::new(RefCell::new(SimFlash::new(SECTORS))))
    }
    pub fn from(f: SimFlash) -> Self {
        Shared(Rc::new(RefCell::new(f)))
    }
    pub fn snapshot(&self) -> SimFlash {
        self.0.borrow().reboot()
    }
}

impl ErrorType for Shared {
    type Error = SimError;
}

impl ReadNorFlash for Shared {
    const READ_SIZE: usize = 4;
    fn read(&mut self, offset: u32, bytes: &mut [u8]) -> Result<(), SimError> {
        self.0.borrow_mut().read(offset, bytes)
    }
    fn capacity(&self) -> usize {
        self.0.borrow().capacity()
    }
}

impl NorFlash for Shared {
    const WRITE_SIZE: usize = 4;
    const ERASE_SIZE: usize = 4096;
    fn erase(&mut self, from: u32, to: u32) -> Result<(), SimError> {
        self.0.borrow_mut().erase(from, to)
    }
    fn write(&mut self, offset: u32, bytes: &[u8]) -> Result<(), SimError> {
        self.0.borrow_mut().write(offset, bytes)
    }
}

/// Every admin operation whose signature left a board in this test, by number: the digests signed.
/// Two operations under one number is the one thing that must never happen.
#[derive(Default)]
pub struct Ledger {
    pub signatures: usize,
    pub admin: HashMap<u64, Vec<[u8; 32]>>,
}

impl Ledger {
    pub fn assert_no_reuse(&self) {
        for (n, digests) in &self.admin {
            let mut d = digests.clone();
            d.sort();
            d.dedup();
            assert!(d.len() <= 1, "the admin key signed {} operations under number {n}", d.len());
        }
    }
}

pub struct TestPlatform {
    pub flash: Shared,
    pub rng: u64,
    /// Bytes `random` gives first, before its own.
    pub queue: VecDeque<u8>,
    pub sent: Vec<Frame>,
    pub shown: Vec<Screen>,
    pub ledger: Rc<RefCell<Ledger>>,
    deframer: Deframer,
    /// Run `both`'s jobs on two threads (as two cores would) or one after the other.
    pub threads: bool,
}

impl TestPlatform {
    pub fn new(flash: Shared, ledger: Rc<RefCell<Ledger>>) -> Self {
        TestPlatform { flash, rng: 0x1234_5678_9ABC_DEF1, queue: VecDeque::new(), sent: Vec::new(), shown: Vec::new(), ledger, deframer: Deframer::new(), threads: false }
    }

    /// Checks, at the moment it leaves, that what a signature depends on is in the flash already:
    /// a board restarted right now would find its number's record.
    fn check_durable(&mut self, f: &Frame) {
        if f.ty != ty::A_ADMIN_SIGNED {
            return;
        }
        let flash = self.flash.snapshot();
        let (store, _) = Store::open(flash).expect("the flash opens");
        assert_eq!(store.phase(), Phase::Ready, "a signature left a board whose flash isn't ready");
        let mut l = self.ledger.borrow_mut();
        let r = parse_admin_signed(&f.payload);
        let d = admin::digest(&r.owner, r.number, &r.op);
        assert_eq!(store.admin_op(r.number), Some(d), "the operation's number is durable before its signature leaves");
        // one owner per log: the signature is for the owner the flash says the log is for (an
        // update as the new key: its adoption is durable first)
        assert_eq!(store.log_owner(), Some(r.owner), "a signature leaves only for the log's owner");
        l.admin.entry(r.number).or_default().push(d);
        l.signatures += 1;
    }
}

impl Platform for TestPlatform {
    fn random(&mut self, out: &mut [u8]) {
        for b in out.iter_mut() {
            *b = match self.queue.pop_front() {
                Some(x) => x,
                None => {
                    self.rng ^= self.rng << 13;
                    self.rng ^= self.rng >> 7;
                    self.rng ^= self.rng << 17;
                    self.rng as u8
                }
            };
        }
    }

    fn show(&mut self, screen: &Screen, _frame: &Pixels) {
        if let Some(why) = screen.overflows() {
            panic!("a screen doesn't fit: {why}: {:?}", screen.text());
        }
        self.shown.push(screen.clone());
    }

    fn send(&mut self, bytes: &[u8]) {
        self.deframer.push(bytes);
        let f = self.deframer.next_frame().expect("the board sends whole frames");
        assert!(self.deframer.next_frame().is_none());
        self.check_durable(&f);
        self.sent.push(f);
    }

    fn both(&mut self, here: &mut (dyn FnMut() + Send), there: &mut (dyn FnMut() + Send)) {
        if self.threads {
            std::thread::scope(|s| {
                s.spawn(&mut *there);
                here();
            });
        } else {
            here();
            there();
        }
    }
}

pub type TestBoard = Board<Shared, TestPlatform>;

pub fn boot(flash: Shared, ledger: Rc<RefCell<Ledger>>) -> TestBoard {
    Board::new(flash.clone(), TestPlatform::new(flash, ledger), "test").expect("the board starts")
}

// --- answers ---

pub struct Identity {
    pub key: [u8; 32],
    pub owner: [u8; 20],
    pub how: u8,
}

pub fn parse_identity(p: &[u8]) -> Identity {
    let mut r = Reader::new(p);
    let i = Identity { key: r.arr().unwrap(), owner: r.arr().unwrap(), how: r.u8().unwrap() };
    r.end().unwrap();
    i
}

/// An ADMIN_SIGNED answer: its length, then the response's CBOR.
pub fn parse_admin_signed(p: &[u8]) -> admin::Response {
    let mut r = Reader::new(p);
    let n = r.u16().unwrap() as usize;
    let c = r.take(n).unwrap();
    r.end().unwrap();
    admin::Response::from_cbor(c).expect("the response parses")
}

/// An ADMIN_INFO answer: its length, then the admin key's CBOR.
pub fn parse_admin_info(p: &[u8]) -> admin::AdminKeyInfo {
    let mut r = Reader::new(p);
    let n = r.u16().unwrap() as usize;
    let c = r.take(n).unwrap();
    r.end().unwrap();
    admin::AdminKeyInfo::from_cbor(c).expect("the admin key parses")
}

/// ADMIN_SIGN's payload: the request's CBOR behind its length.
pub fn admin_payload(req: &admin::Request) -> Vec<u8> {
    let c = req.to_cbor();
    let mut w = Writer::new();
    w.u16(c.len() as u16).bytes(&c);
    w.0
}

/// (code, text) of an ERROR answer.
pub fn parse_error(p: &[u8]) -> (u8, String) {
    let mut r = Reader::new(p);
    let code = r.u8().unwrap();
    let n = r.u8().unwrap() as usize;
    (code, String::from_utf8(r.take(n).unwrap().to_vec()).unwrap())
}

// --- driving the board ---

pub fn request(b: &mut TestBoard, t: u8, id: u16, payload: &[u8]) {
    let bytes = proto::encode(t, id, payload);
    let mut d = Deframer::new();
    d.push(&bytes);
    let f = d.next_frame().unwrap();
    b.frame(&f);
}

/// The answer to request `id`, if sent.
pub fn answer(b: &TestBoard, id: u16) -> Option<&Frame> {
    b.platform.sent.iter().find(|f| f.id == id)
}

pub fn press(b: &mut TestBoard, bs: &[Button]) {
    for &x in bs {
        b.button(x);
    }
}

pub fn title(b: &TestBoard) -> String {
    b.screen().title.clone()
}

pub fn text(b: &TestBoard) -> Vec<String> {
    b.screen().text()
}

pub fn enter_pin(b: &mut TestBoard, pin: &[u8]) {
    for &d in pin {
        for _ in 0..d {
            b.button(Button::Right);
        }
        b.button(Button::Both);
    }
    // from 0, one step left wraps to "done"
    b.button(Button::Left);
    assert!(matches!(&b.screen().body, Body::Big { value, .. } if value.ends_with("[OK]")), "{:?}", text(b));
    b.button(Button::Both);
}

/// SETUP's payload: the app's randomness and the role byte 1, the admin device.
pub fn setup_payload(app_random: [u8; 32]) -> Vec<u8> {
    let mut p = app_random.to_vec();
    p.push(1);
    p
}

/// Runs a whole setup through the screens; returns the 12 words read off them.
pub fn setup(b: &mut TestBoard, id: u16, app_random: [u8; 32], pin: &[u8]) -> Vec<String> {
    request(b, ty::SETUP, id, &setup_payload(app_random));
    assert_eq!(title(b), "New board");
    b.button(Button::Right);
    let mut words = Vec::new();
    for _ in 0..3 {
        assert_eq!(title(b), "Your words");
        let Body::Lines(ls) = &b.screen().body else { panic!() };
        for l in ls {
            words.push(l.split_whitespace().nth(1).unwrap().to_string());
        }
        b.button(Button::Right);
    }
    assert_eq!(title(b), "All written?");
    b.button(Button::Both);
    for _ in 0..3 {
        pick_check_word(b, &words);
    }
    assert_eq!(title(b), "Choose a PIN");
    b.button(Button::Right);
    enter_pin(b, pin);
    assert_eq!(title(b), "PIN again");
    enter_pin(b, pin);
    assert_eq!(title(b), "Owner address");
    words
}

pub fn pick_check_word(b: &mut TestBoard, words: &[String]) {
    let t = title(b);
    let pos: usize = t.trim_start_matches("Word ").trim_end_matches('?').parse().unwrap();
    let Body::Choices { items, cursor } = &b.screen().body else { panic!("{t}") };
    assert_eq!(*cursor, 0);
    let want = items.iter().position(|w| *w == words[pos - 1]).expect("the right word is a choice");
    for _ in 0..want {
        b.button(Button::Right);
    }
    b.button(Button::Both);
}

/// Unlocks with the PIN: the board at its PIN screen.
pub fn unlock(b: &mut TestBoard, pin: &[u8]) {
    assert_eq!(title(b), "Enter PIN");
    enter_pin(b, pin);
    assert_eq!(title(b), "Winterlock", "{:?}", text(b));
}

/// Leaves the identity pages for home.
pub fn to_home(b: &mut TestBoard) {
    while title(b) != "Winterlock" {
        b.button(Button::Right);
    }
}

/// Types one word on the recovery wheel: steps to each letter and takes it.
pub fn type_word(b: &mut TestBoard, word: &str) {
    let list = phrase::wordlist();
    let mut prefix = String::new();
    loop {
        if b.screen().right == "both: ok" {
            let Body::Big { value, .. } = &b.screen().body else { panic!() };
            assert_eq!(value, word);
            b.button(Button::Both);
            return;
        }
        // the wheel: letters that continue some word, then the prefix as a word, then delete
        let cands: Vec<&str> = list.iter().copied().filter(|w| w.starts_with(&prefix)).collect();
        let mut letters: Vec<u8> = cands.iter().filter_map(|w| w.as_bytes().get(prefix.len()).copied()).collect();
        letters.dedup();
        let want = if prefix == word {
            letters.len() // the "=word" item
        } else {
            letters.iter().position(|&c| c == word.as_bytes()[prefix.len()]).unwrap()
        };
        for _ in 0..want {
            b.button(Button::Right);
        }
        b.button(Button::Both);
        if prefix != word {
            prefix.push(word.as_bytes()[prefix.len()] as char);
        }
    }
}

// --- requests ---

/// Confirms what the board shows: steps through the pages and holds both on the last.
pub fn confirm(b: &mut TestBoard) {
    let mut guard = 0;
    while b.screen().right != "hold both: sign" {
        b.button(Button::Right);
        guard += 1;
        assert!(guard < 20, "no confirmation page: {:?}", text(b));
    }
    b.button(Button::Both);
}

/// The flash of a board that firmware 0.2.0 or older set up as a member's signer: FORMAT, SEED (32
/// bytes and how), MEMBER (the member key and its 16 KB of kept nodes), PIN, READY, as that firmware
/// wrote them; with `trees`, a key tree, its certificate record and a key use after them, and a
/// counted PIN try. The record types and sizes are 0.2.0's (store/mod.rs at the tag board-v0.2.0).
pub fn member_board_flash(seed: [u8; 32], member_key: [u8; 32], owner: [u8; 20], trees: bool) -> Shared {
    let flash = Shared::new();
    Store::open(flash.clone()).unwrap(); // FORMAT
    let mut log = Log::new(flash.clone());
    log.scan(|_, _| {}).unwrap();
    log.append(0x02, &[&seed, &[0]]).unwrap();
    log.append(0x03, &[&member_key, &[0x6Bu8; 16 * 1024]]).unwrap();
    log.append(0x04, &[&[0x11; 32], &[0x22; 32]]).unwrap();
    log.append(0x05, &[&owner]).unwrap();
    if trees {
        // TREE: chain, Safe, start, height 10, salt, root, then its 1,024 leaves
        let mut fixed = Vec::new();
        fixed.extend_from_slice(&11155111u64.to_be_bytes());
        fixed.extend_from_slice(&[0x5A; 20]);
        fixed.extend_from_slice(&0u64.to_be_bytes());
        fixed.push(10);
        fixed.extend_from_slice(&[0x33; 32]);
        fixed.extend_from_slice(&[0x44; 24]);
        log.append(0x20, &[&fixed, &[0x55u8; 24 * 1024]]).unwrap();
        // CERT: chain, Safe, root, digest
        log.append(0x21, &[&fixed[..28], &[0x44; 24], &[0x66; 32]]).unwrap();
        // USE: chain, Safe, root, start, nonce, slot, key index, hash
        let mut u = fixed[..28].to_vec();
        u.extend_from_slice(&[0x44; 24]);
        u.extend_from_slice(&[0; 8]);
        u.extend_from_slice(&[0; 8]);
        u.push(0);
        u.extend_from_slice(&[0; 8]);
        u.extend_from_slice(&[0x77; 32]);
        log.append(0x22, &[&u]).unwrap();
        log.append(0x10, &[]).unwrap();
    }
    flash
}
