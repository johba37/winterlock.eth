//! The board: button events and USB requests in, screens and answers out (docs/notes/signer-app.md,
//! "The board"). One request is worked on at a time; it is answered when its flow ends. The board
//! is the **admin device** of AdminOwner (keys.rs):
//!
//! - **Setup:** the seed from the board's randomness hashed with the app's; the 12 words, four a
//!   page; three of them asked back, each picked from four; a PIN of 4 to 8 digits, twice; the
//!   admin key (its kept nodes on both cores), written to flash; the admin key and owner address to
//!   the app.
//! - **Unlock:** the PIN at every start, each try counted in flash before it is checked; three
//!   wrong in a row erase the seed and the operations' log.
//! - **Recovery:** the 12 words letter by letter (four letters pick a word), the checksum, a PIN.
//!   A recovered board's log of operations starts empty.
//! - **Confirm an admin operation** (ADMIN_SIGN): the request's own CBOR, shown on its pages (the
//!   owner, the operation's number, what it does; for a key, the check code), and signed once
//!   confirmed. Its number is recorded first: an operation is signed again, a different one under a
//!   number already used is refused (formal/owner, the assumption `Sound`).
//! - **Erase** from the menu.
//!
//! Up to 0.2.0 a board could instead be set up as a member's signer for the combined owner (24
//! words, key trees, Safe transactions, a gas key). This firmware shows such a board as
//! [`EARLIER_MEMBER`] from its start, refuses every request but STATUS and CANCEL, and offers only
//! to erase it.

use alloc::boxed::Box;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use embedded_storage::nor_flash::NorFlash;
use winterlock_core::admin::device::{self as rules, Decision};
use winterlock_core::{admin, leansphincs_f, phrase};

use crate::input::Button;
use crate::keys;
use crate::platform::{Platform, Secret, SecretRoot};
use crate::proto::{self, Code, Fail, Request, Writer, ty};
use crate::store::{How, Opened, Phase, Role, SEED_LEN, Store, StoreError};
use crate::ui::{self, Body, Screen, address_lines, short_address, wrap};

/// Wrong PINs in a row that erase the board.
pub const PIN_TRIES: u8 = 3;
/// What a board set up as a member's signer (firmware 0.2.0 and older, for the combined owner and
/// before it WinterlockOwner) shows from its start: this firmware has only the admin device. It
/// signs nothing until it is erased.
pub const EARLIER_MEMBER: &str = "Set up as a member, for an earlier owner.";
/// What an admin device shows when its admin key's owner isn't the one this firmware computes:
/// AdminOwner's bytes moved (admin::OWNER_CODE), and every owner address with them. Erasing it and
/// recovering from the 12 words gives the owner of this firmware.
pub const EARLIER_ADMIN: &str = "Set up for an earlier AdminOwner: another owner.";
/// Two of the admin device's refusals (all of them: `admin::refusal_text`).
pub const NUMBER_USED: &str = admin::NUMBER_USED;
pub const OTHER_OWNER: &str = admin::OTHER_OWNER;
/// A request this firmware doesn't take to the rules' signature.
const UNCHECKED: &str = "this request can't be checked";
pub const PIN_MIN: usize = 4;
pub const PIN_MAX: usize = 8;
/// The words of the admin device's phrase.
pub const WORDS: usize = phrase::WORDS_12;
/// Words asked back at setup, and the choices for each.
pub const CHECKS: usize = 3;
pub const CHOICES: usize = 4;
/// Randomizer candidates per core per round of a stateless signature.
const GRIND_CHUNK: u64 = 2048;
/// Rounds of the admin key's nodes (each split between the cores), for the progress bar.
const KEY_ROUNDS: usize = 16;
/// The randomizer candidates a signature tries on average: one in 2^(26 - 13) puts its leaf in the
/// kept subtree.
const GRIND_MEAN: u64 = 1 << (leansphincs_f::H - keys::KEY_B);

// --- the PIN pad ---

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PinItem {
    Digit(u8),
    Del,
    Done,
}

/// Left and right step through the digits (then delete and done), both takes the one shown.
struct PinPad {
    digits: Vec<u8>,
    cur: usize,
}

impl Drop for PinPad {
    fn drop(&mut self) {
        self.digits.fill(0);
    }
}

impl PinPad {
    fn new() -> Self {
        PinPad { digits: Vec::new(), cur: 0 }
    }

    fn items(&self) -> Vec<PinItem> {
        let n = self.digits.len();
        let mut v: Vec<PinItem> = if n < PIN_MAX { (0..10).map(PinItem::Digit).collect() } else { Vec::new() };
        if n >= 1 {
            v.push(PinItem::Del);
        }
        if n >= PIN_MIN {
            v.push(PinItem::Done);
        }
        v
    }

    fn item(&self) -> PinItem {
        let it = self.items();
        it[self.cur % it.len()]
    }

    fn step(&mut self, by: isize) {
        let n = self.items().len() as isize;
        self.cur = ((self.cur as isize + by).rem_euclid(n)) as usize;
    }

    /// Takes the item shown; returns the PIN when it is done.
    fn take(&mut self) -> Option<Vec<u8>> {
        match self.item() {
            PinItem::Digit(d) => self.digits.push(d),
            PinItem::Del => {
                self.digits.pop();
            }
            PinItem::Done => return Some(core::mem::take(&mut self.digits)),
        }
        // the next position starts at 0, or at done when no digit fits
        self.cur = if self.digits.len() >= PIN_MAX { self.items().len() - 1 } else { 0 };
        None
    }

    fn shown(&self) -> String {
        let cur = match self.item() {
            PinItem::Digit(d) => format!("{d}"),
            PinItem::Del => "<-".into(),
            PinItem::Done => "OK".into(),
        };
        format!("{}[{}]", "*".repeat(self.digits.len()), cur)
    }

    fn hint(&self) -> &'static str {
        match self.item() {
            PinItem::Digit(_) => "both: next",
            PinItem::Del => "both: delete",
            PinItem::Done => "both: done",
        }
    }
}

// --- the word wheel (recovery) ---

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WheelItem {
    Letter(u8),
    /// The prefix is itself a word, and also the start of others ("add": add, addict, address).
    Word(u16),
    Del,
}

struct Wheel {
    prefix: String,
    cur: usize,
}

/// The words of the list that start with `prefix`: (first index, count).
fn candidates(prefix: &str) -> (usize, usize) {
    let list = phrase::wordlist();
    let first = list.partition_point(|w| *w < prefix);
    let count = list[first..].iter().take_while(|w| w.starts_with(prefix)).count();
    (first, count)
}

impl Wheel {
    fn new() -> Self {
        Wheel { prefix: String::new(), cur: 0 }
    }

    fn items(&self) -> Vec<WheelItem> {
        let list = phrase::wordlist();
        let (first, count) = candidates(&self.prefix);
        let n = self.prefix.len();
        let mut v = Vec::new();
        let mut last = 0u8;
        for w in &list[first..first + count] {
            if let Some(&c) = w.as_bytes().get(n)
                && c != last
            {
                v.push(WheelItem::Letter(c));
                last = c;
            }
        }
        if count > 1 && list[first] == self.prefix {
            v.push(WheelItem::Word(first as u16));
        }
        v.push(WheelItem::Del);
        v
    }

    fn item(&self) -> WheelItem {
        let it = self.items();
        it[self.cur % it.len()]
    }

    fn step(&mut self, by: isize) {
        let n = self.items().len() as isize;
        self.cur = ((self.cur as isize + by).rem_euclid(n)) as usize;
    }
}

// --- modes ---

struct Check {
    positions: [usize; CHECKS],
    choices: [[u16; CHOICES]; CHECKS],
}

struct AdminJob {
    id: u16,
    owner: [u8; 20],
    number: u64,
    ask: admin::Ask,
    op: admin::Op,
    /// What the device's rules decide on: the owner, the number, the digest; the digest they say
    /// sign for is the one signed.
    rules: rules::Ask,
}

/// A move to new words under way (ADMIN_NEW_WORDS), until the words are checked and their key is
/// recorded: the request, and the new words.
struct MoveCtx {
    id: u16,
    owner: [u8; 20],
    number: u64,
    reset: bool,
    /// The new seed's 16 bytes, then zeros.
    seed: Secret,
    words: [u16; WORDS],
    /// The operation's pages, shown before the words.
    pages: Vec<Screen>,
}

/// What a confirmation on the board does that signs nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Act {
    /// Switch to the pending move's new key.
    Finish { number: u64, key: [u8; 32] },
    /// Give up the pending move: the board keeps its key.
    Abandon { number: u64 },
}

enum Mode {
    Blank,
    Damaged(&'static str),
    /// The board was just erased; why.
    Erased(&'static str),
    Locked(PinPad),
    WrongPin(u8),
    Home,
    Menu(usize),
    Address,
    EraseConfirm,
    SetupIntro,
    Words(usize),
    Written,
    Check { round: usize, check: Box<Check>, cursor: usize },
    CheckWrong(usize),
    RecoverIntro,
    RecoverWord { n: usize, wheel: Wheel, fixing: bool },
    RecoverWordOk { n: usize, word: u16, fixing: bool },
    RecoverChecksum,
    RecoverFix(usize),
    PinIntro,
    PinNew(PinPad),
    PinAgain(PinPad, Vec<u8>),
    PinMismatch,
    Identity { recovered: bool, page: usize },
    Admin { job: Box<AdminJob>, pages: Vec<Screen>, page: usize },
    /// A move's pages before its words.
    MoveIntro(usize),
    /// A finish or an abandon of a move, to confirm.
    Confirm { id: u16, act: Act, pages: Vec<Screen>, page: usize },
    Result { title: String, lines: Vec<String> },
}

/// A setup or recovery under way.
struct SetupCtx {
    id: u16,
    how: How,
    /// The seed's 16 bytes, then zeros.
    seed: Option<Secret>,
    words: [u16; WORDS],
}

/// What an unlock gives: the admin key, until the board is erased or restarts.
struct Session {
    key: leansphincs_f::Key,
}

/// The board.
pub struct Board<F: NorFlash, P: Platform> {
    pub store: Store<F>,
    pub platform: P,
    mode: Mode,
    setup: Option<SetupCtx>,
    /// A move to new words, from its request until its key is recorded.
    moving: Option<MoveCtx>,
    /// The new words' key, once made, until the move is signed (so it isn't made twice).
    fresh_key: Option<leansphincs_f::Key>,
    session: Option<Session>,
    screen: Screen,
    version: &'static str,
}

fn store_fail(e: StoreError) -> Fail {
    match e {
        StoreError::Full => Fail::new(Code::StorageFull, "the board's storage is full"),
        StoreError::Damaged => Fail::new(Code::Damaged, "the board's storage is damaged"),
        _ => Fail::new(Code::Storage, "the board's storage failed: nothing was signed; restart the board"),
    }
}

impl<F: NorFlash, P: Platform> Board<F, P> {
    /// Opens the storage, shows the first screen and tells the app the board started.
    /// `version` is the firmware's version, for the status answer.
    pub fn new(flash: F, platform: P, version: &'static str) -> Result<Self, StoreError> {
        let (store, opened) = Store::open(flash)?;
        let mode = match store.phase() {
            Phase::Blank if opened == Opened::Wiped => Mode::Erased("boot"),
            Phase::Blank => Mode::Blank,
            Phase::Ready => Mode::Locked(PinPad::new()),
            Phase::Damaged(why) => Mode::Damaged(why),
        };
        let mut b = Board { store, platform, mode, setup: None, moving: None, fresh_key: None, session: None, screen: Screen::lines("", &[], "", ""), version };
        b.draw();
        let payload = b.status_payload();
        b.platform.send(&proto::encode(ty::EV_BOOTED, 0, &payload));
        Ok(b)
    }

    /// The screen shown now.
    pub fn screen(&self) -> &Screen {
        &self.screen
    }

    pub fn unlocked(&self) -> bool {
        self.session.is_some()
    }

    fn draw(&mut self) {
        self.screen = self.build_screen();
        let f = self.screen.render();
        self.platform.show(&self.screen, &f);
    }

    fn go(&mut self, m: Mode) {
        self.mode = m;
        self.draw();
    }

    fn progress(&mut self, title: &str, text: &str, done: u32, total: u32, note: &str) {
        self.screen = Screen {
            title: title.into(),
            corner: String::new(),
            body: Body::Progress { text: text.into(), done, total, note: note.into() },
            left: String::new(),
            right: String::new(),
        };
        let f = self.screen.render();
        self.platform.show(&self.screen, &f);
    }

    fn send(&mut self, t: u8, id: u16, payload: &[u8]) {
        let f = proto::encode(t, id, payload);
        self.platform.send(&f);
    }

    fn fail(&mut self, id: u16, f: Fail) {
        self.send(ty::A_ERROR, id, &proto::error_payload(&f));
    }

    fn random32(&mut self) -> [u8; 32] {
        let mut r = [0u8; 32];
        self.platform.random(&mut r);
        r
    }

    /// A uniform number below n (n > 0).
    fn below(&mut self, n: u32) -> u32 {
        let zone = u32::MAX - u32::MAX % n;
        loop {
            let mut b = [0u8; 4];
            self.platform.random(&mut b);
            let v = u32::from_le_bytes(b);
            if v < zone {
                return v % n;
            }
        }
    }

    fn pending(&self) -> Option<u16> {
        match &self.mode {
            Mode::Admin { job, .. } => Some(job.id),
            Mode::Confirm { id, .. } => Some(*id),
            _ => self.setup.as_ref().map(|s| s.id).or(self.moving.as_ref().map(|m| m.id)),
        }
    }

    /// Back to where the board rests: home if unlocked, else the PIN or the blank screen.
    fn rest(&mut self) {
        let m = match self.store.phase() {
            Phase::Blank => Mode::Blank,
            Phase::Damaged(w) => Mode::Damaged(w),
            Phase::Ready if self.session.is_some() => Mode::Home,
            Phase::Ready => Mode::Locked(PinPad::new()),
        };
        self.go(m);
    }

    fn result(&mut self, title: &str, text: &str) {
        self.go(Mode::Result { title: title.into(), lines: wrap(text, ui::COLS) });
    }

    // --- screens ---

    fn build_screen(&self) -> Screen {
        let s = |t: &str, l: &[&str], a: &str, b: &str| Screen::lines(t, l, a, b);
        match &self.mode {
            Mode::Blank => s("Winterlock", &["Not set up.", "Open the app to set", "up this board, or to", "recover it."], "", ""),
            Mode::Damaged(why) => {
                let mut l = wrap(why, ui::COLS);
                l.truncate(3);
                l.push("It signs nothing.".into());
                let title = match *why {
                    EARLIER_MEMBER => "Earlier setup",
                    EARLIER_ADMIN => "Older firmware",
                    _ => "Storage damaged",
                };
                Screen { body: Body::Lines(l), ..s(title, &[], "", "hold both: erase") }
            }
            Mode::Erased(why) => match *why {
                "pins" => s("Erased", &["3 wrong PINs: the", "seed and its log are", "gone. Recover with", "your words."], "", "next >"),
                "boot" => s("Erased", &["An erase or a setup", "didn't finish, or 3", "wrong PINs: the board", "erased itself."], "", "next >"),
                _ => s("Erased", &["The seed and its log", "are gone. Recover", "with your words, or", "set up anew."], "", "next >"),
            },
            Mode::Locked(pad) => {
                let tries = self.store.tries();
                let below = if tries > 0 { format!("{} tries left", PIN_TRIES - tries) } else { String::new() };
                Screen {
                    title: "Enter PIN".into(),
                    corner: String::new(),
                    body: Body::Big { above: String::new(), value: pad.shown(), below },
                    left: "< > change".into(),
                    right: pad.hint().into(),
                }
            }
            Mode::WrongPin(left) => {
                let l2 = format!("{left} more wrong and");
                s("Wrong PIN", &["That PIN is wrong.", &l2, "the board erases", "itself."], "", "next >")
            }
            Mode::Home => {
                let o = format!("Owner {}", short_address(&self.store.log_owner().expect("set up")));
                let t = match self.store.admin_ops().len() {
                    0 => "No operations yet".to_string(),
                    1 => "1 operation signed".to_string(),
                    n => format!("{n} operations signed"),
                };
                match self.store.admin().and_then(|a| a.moving) {
                    Some(m) => {
                        let l = format!("no. {}: see app", m.number);
                        s("Winterlock", &["Admin device.", &o, "Moving to new words,", &l], "", "menu >")
                    }
                    None => s("Winterlock", &["Admin device.", &o, &t], "", "menu >"),
                }
            }
            Mode::Menu(c) => Screen {
                title: "Menu".into(),
                corner: String::new(),
                body: Body::Choices { items: MENU.iter().map(|m| m.to_string()).collect(), cursor: *c },
                left: "< > move".into(),
                right: "hold both: open".into(),
            },
            Mode::Address => {
                let l = address_lines(&self.store.log_owner().expect("set up"));
                s("Owner address", &[&l[0], &l[1], &l[2]], "< back", "")
            }
            Mode::EraseConfirm if self.store.phase() == Phase::Damaged(EARLIER_MEMBER) => {
                s("Erase board?", &["Deletes the seed and", "the key log. Keep the", "24 words if a Safe", "still needs them."], "< no", "hold both: erase")
            }
            Mode::EraseConfirm => {
                let l3 = format!("your {WORDS} words bring");
                s("Erase board?", &["Deletes the seed and", "its log. Only", &l3, "it back."], "< no", "hold both: erase")
            }
            Mode::SetupIntro => {
                let l1 = format!("The next {} pages", WORDS / 4);
                let l2 = format!("show {WORDS} words. Write");
                s("New board", &[&l1, &l2, "them on paper, in", "order. Keep it safe."], "< cancel", "next >")
            }
            Mode::Words(p) => {
                let words = self.shown_words();
                let list = phrase::wordlist();
                let l: Vec<String> = (0..4).map(|i| format!("{:>2}. {}", 4 * p + i + 1, list[words[4 * p + i] as usize])).collect();
                let title = if self.moving.is_some() { "New words" } else { "Your words" };
                Screen { body: Body::Lines(l), ..s(title, &[], "< back", "next >") }.with_corner(&format!("{}/{}", p + 1, WORDS / 4))
            }
            Mode::MoveIntro(p) => self.moving.as_ref().expect("a move").pages[*p].clone(),
            Mode::Confirm { pages, page, .. } => pages[*page].clone(),
            Mode::Written => {
                let l2 = format!("{WORDS} words, in order.");
                s("All written?", &["Check you wrote all", &l2, "Then 3 of them are", "asked back."], "< words", "hold both: yes")
            }
            Mode::Check { round, check, cursor } => {
                let list = phrase::wordlist();
                Screen {
                    title: format!("Word {}?", check.positions[*round] + 1),
                    corner: format!("{}/{}", round + 1, CHECKS),
                    body: Body::Choices { items: check.choices[*round].iter().map(|&w| list[w as usize].to_string()).collect(), cursor: *cursor },
                    left: "< > move".into(),
                    right: "hold both: pick".into(),
                }
            }
            Mode::CheckWrong(pos) => {
                let l1 = format!("That isn't word {}.", pos + 1);
                s("Not that one", &[&l1, "Compare your paper", "with the words once", "more."], "", "next >")
            }
            Mode::RecoverIntro => {
                let l1 = format!("Enter your {WORDS} words");
                s("Recover", &[&l1, "letter by letter.", "4 letters pick a", "word."], "< cancel", "next >")
            }
            Mode::RecoverWord { n, wheel, .. } => {
                let (first, count) = candidates(&wheel.prefix);
                let list = phrase::wordlist();
                let cur = match wheel.item() {
                    WheelItem::Letter(c) => (c as char).to_string(),
                    WheelItem::Word(w) => format!("={}", list[w as usize]),
                    WheelItem::Del => "<-".into(),
                };
                let mut below = String::new();
                for w in &list[first..first + count.min(4)] {
                    if below.len() + w.len() + 1 > ui::COLS {
                        break;
                    }
                    if !below.is_empty() {
                        below.push(' ');
                    }
                    below.push_str(w);
                }
                Screen {
                    title: format!("Word {}", n + 1),
                    corner: format!("{count} match"),
                    body: Body::Big { above: String::new(), value: format!("{}[{}]", wheel.prefix, cur), below },
                    left: "< > letter".into(),
                    right: "both: pick".into(),
                }
            }
            Mode::RecoverWordOk { n, word, .. } => Screen {
                title: format!("Word {}", n + 1),
                corner: String::new(),
                body: Body::Big { above: String::new(), value: phrase::wordlist()[*word as usize].into(), below: String::new() },
                left: "< undo".into(),
                right: "both: ok".into(),
            },
            Mode::RecoverChecksum => s("Checksum wrong", &["The words don't match", "their checksum: one", "is wrong, or two are", "swapped."], "", "next >"),
            Mode::RecoverFix(c) => {
                let ctx = self.setup.as_ref().expect("recovery");
                let list = phrase::wordlist();
                let top = (*c / 4) * 4;
                let items = (top..(top + 4).min(WORDS)).map(|i| format!("{:>2}. {}", i + 1, list[ctx.words[i] as usize])).collect();
                Screen {
                    title: "Fix a word".into(),
                    corner: format!("{}/{}", c + 1, WORDS),
                    body: Body::Choices { items, cursor: c - top },
                    left: "< > move".into(),
                    right: "both: retype".into(),
                }
            }
            Mode::PinIntro => s("Choose a PIN", &["4 to 8 digits. The", "board asks for it at", "every start. 3 wrong", "in a row erase it."], "", "next >"),
            Mode::PinNew(pad) | Mode::PinAgain(pad, _) => Screen {
                title: if matches!(self.mode, Mode::PinNew(_)) { "Choose a PIN".into() } else { "PIN again".into() },
                corner: String::new(),
                body: Body::Big { above: String::new(), value: pad.shown(), below: String::new() },
                left: "< > change".into(),
                right: pad.hint().into(),
            },
            Mode::PinMismatch => s("PINs differ", &["The two PINs aren't", "the same. Choose it", "again."], "", "next >"),
            Mode::Identity { recovered, page } => {
                let id = self.store.identity().expect("set up");
                if *page == 0 {
                    let l = address_lines(&id.owner);
                    s("Owner address", &[&l[0], &l[1], &l[2], "Same as in the app?"], "", "next >")
                } else if *recovered {
                    s("Recovered", &["Its list of signed", "operations starts", "empty: sign only what", "the app shows as new."], "", "next >")
                } else {
                    s("Ready", &["Keep the paper safe.", "It is the only way", "back if this board", "is lost."], "", "next >")
                }
            }
            Mode::Admin { pages, page, .. } => pages[*page].clone(),
            Mode::Result { title, lines } => {
                let l: Vec<&str> = lines.iter().map(|x| x.as_str()).collect();
                s(title, &l, "", "next >")
            }
        }
    }

    // --- buttons ---

    pub fn button(&mut self, b: Button) {
        let mode = core::mem::replace(&mut self.mode, Mode::Blank);
        use Button::*;
        let next = match (mode, b) {
            (Mode::Blank, _) => Mode::Blank,
            (Mode::Damaged(_), Both) => Mode::EraseConfirm,
            (m @ Mode::Damaged(_), _) => m,
            (Mode::Erased(_), Right | Both) => Mode::Blank,
            (m @ Mode::Erased(_), Left) => m,
            (Mode::Locked(mut pad), Left) => {
                pad.step(-1);
                Mode::Locked(pad)
            }
            (Mode::Locked(mut pad), Right) => {
                pad.step(1);
                Mode::Locked(pad)
            }
            (Mode::Locked(mut pad), Both) => match pad.take() {
                None => Mode::Locked(pad),
                Some(pin) => return self.check_pin(pin),
            },
            (Mode::WrongPin(_), Right | Both) => Mode::Locked(PinPad::new()),
            (m @ Mode::WrongPin(_), Left) => m,
            (Mode::Home, Right) => Mode::Menu(0),
            (Mode::Home, Left) => Mode::Menu(MENU.len() - 1),
            (Mode::Home, Both) => Mode::Home,
            (Mode::Menu(c), Left) => Mode::Menu((c + MENU.len() - 1) % MENU.len()),
            (Mode::Menu(c), Right) => Mode::Menu((c + 1) % MENU.len()),
            (Mode::Menu(c), Both) => match MENU[c] {
                ADDRESS => Mode::Address,
                ERASE => Mode::EraseConfirm,
                _ => Mode::Home,
            },
            (Mode::Address, Left | Both) => Mode::Menu(0),
            (Mode::Address, Right) => Mode::Address,
            (Mode::EraseConfirm, Left) => {
                if let Phase::Damaged(w) = self.store.phase() {
                    Mode::Damaged(w)
                } else {
                    Mode::Menu(MENU.iter().position(|&m| m == ERASE).expect("in the menu"))
                }
            }
            (Mode::EraseConfirm, Both) => return self.erase("menu"),
            (m @ Mode::EraseConfirm, Right) => m,
            // setup
            (Mode::SetupIntro, Left) => return self.abandon_setup(),
            (Mode::SetupIntro, Right) => Mode::Words(0),
            (m @ Mode::SetupIntro, Both) => m,
            (Mode::Words(0), Left) if self.moving.is_some() => Mode::MoveIntro(self.moving.as_ref().expect("a move").pages.len() - 1),
            (Mode::Words(0), Left) => Mode::SetupIntro,
            (Mode::Words(p), Left) => Mode::Words(p - 1),
            (Mode::Words(p), Right) if p + 1 == WORDS / 4 => Mode::Written,
            (Mode::Words(p), Right) => Mode::Words(p + 1),
            (m @ Mode::Words(_), Both) => m,
            (Mode::Written, Left) => Mode::Words(WORDS / 4 - 1),
            (Mode::Written, Both) => self.new_check(),
            (m @ Mode::Written, Right) => m,
            (Mode::Check { round, check, cursor }, Left) => Mode::Check { round, check, cursor: (cursor + CHOICES - 1) % CHOICES },
            (Mode::Check { round, check, cursor }, Right) => Mode::Check { round, check, cursor: (cursor + 1) % CHOICES },
            (Mode::Check { round, check, cursor }, Both) => {
                let pos = check.positions[round];
                if check.choices[round][cursor] != self.shown_words()[pos] {
                    Mode::CheckWrong(pos)
                } else if round + 1 < CHECKS {
                    Mode::Check { round: round + 1, check, cursor: 0 }
                } else if self.moving.is_some() {
                    return self.move_words_checked();
                } else {
                    Mode::PinIntro
                }
            }
            (Mode::CheckWrong(_), Right | Both) => Mode::Words(0),
            (m @ Mode::CheckWrong(_), Left) => m,
            // recovery
            (Mode::RecoverIntro, Left) => return self.abandon_setup(),
            (Mode::RecoverIntro, Right) => Mode::RecoverWord { n: 0, wheel: Wheel::new(), fixing: false },
            (m @ Mode::RecoverIntro, Both) => m,
            (Mode::RecoverWord { n, mut wheel, fixing }, Left) => {
                wheel.step(-1);
                Mode::RecoverWord { n, wheel, fixing }
            }
            (Mode::RecoverWord { n, mut wheel, fixing }, Right) => {
                wheel.step(1);
                Mode::RecoverWord { n, wheel, fixing }
            }
            (Mode::RecoverWord { n, mut wheel, fixing }, Both) => match wheel.item() {
                WheelItem::Del => {
                    if wheel.prefix.pop().is_none() && n > 0 && !fixing {
                        // back to the word before
                        Mode::RecoverWord { n: n - 1, wheel: Wheel::new(), fixing }
                    } else {
                        wheel.cur = 0;
                        Mode::RecoverWord { n, wheel, fixing }
                    }
                }
                WheelItem::Word(w) => Mode::RecoverWordOk { n, word: w, fixing },
                WheelItem::Letter(c) => {
                    wheel.prefix.push(c as char);
                    wheel.cur = 0;
                    let (first, count) = candidates(&wheel.prefix);
                    if count == 1 {
                        Mode::RecoverWordOk { n, word: first as u16, fixing }
                    } else {
                        Mode::RecoverWord { n, wheel, fixing }
                    }
                }
            },
            (Mode::RecoverWordOk { n, fixing, .. }, Left) => Mode::RecoverWord { n, wheel: Wheel::new(), fixing },
            (Mode::RecoverWordOk { n, word, fixing }, Both | Right) => {
                self.setup.as_mut().expect("recovery").words[n] = word;
                if fixing || n + 1 == WORDS { self.check_words() } else { Mode::RecoverWord { n: n + 1, wheel: Wheel::new(), fixing } }
            }
            (Mode::RecoverChecksum, Right | Both) => Mode::RecoverFix(0),
            (m @ Mode::RecoverChecksum, Left) => m,
            (Mode::RecoverFix(c), Left) => Mode::RecoverFix((c + WORDS - 1) % WORDS),
            (Mode::RecoverFix(c), Right) => Mode::RecoverFix((c + 1) % WORDS),
            (Mode::RecoverFix(c), Both) => Mode::RecoverWord { n: c, wheel: Wheel::new(), fixing: true },
            // the PIN
            (Mode::PinIntro, Right | Both) => Mode::PinNew(PinPad::new()),
            (m @ Mode::PinIntro, Left) => m,
            (Mode::PinNew(mut pad), Left) => {
                pad.step(-1);
                Mode::PinNew(pad)
            }
            (Mode::PinNew(mut pad), Right) => {
                pad.step(1);
                Mode::PinNew(pad)
            }
            (Mode::PinNew(mut pad), Both) => match pad.take() {
                None => Mode::PinNew(pad),
                Some(pin) => Mode::PinAgain(PinPad::new(), pin),
            },
            (Mode::PinAgain(mut pad, first), Left) => {
                pad.step(-1);
                Mode::PinAgain(pad, first)
            }
            (Mode::PinAgain(mut pad, first), Right) => {
                pad.step(1);
                Mode::PinAgain(pad, first)
            }
            (Mode::PinAgain(mut pad, mut first), Both) => match pad.take() {
                None => Mode::PinAgain(pad, first),
                Some(mut pin) => {
                    let same = pin == first;
                    first.fill(0);
                    if same {
                        return self.finish_setup(pin);
                    }
                    pin.fill(0);
                    Mode::PinMismatch
                }
            },
            (Mode::PinMismatch, Right | Both) => Mode::PinNew(PinPad::new()),
            (m @ Mode::PinMismatch, Left) => m,
            (Mode::Identity { recovered, page: 0 }, Right | Both) => Mode::Identity { recovered, page: 1 },
            (Mode::Identity { .. }, Right | Both) => Mode::Home,
            (m @ Mode::Identity { .. }, Left) => m,
            // requests
            (Mode::Admin { job, pages, page }, Left) => {
                if page == 0 {
                    return self.reject(job.id);
                }
                Mode::Admin { job, pages, page: page - 1 }
            }
            (Mode::Admin { job, pages, page }, Right) if page + 1 < pages.len() => Mode::Admin { job, pages, page: page + 1 },
            (Mode::Admin { job, pages, page }, Both) if page + 1 == pages.len() => return self.admin_sign(*job),
            (m @ Mode::Admin { .. }, _) => m,
            // a move's pages, then its words
            (Mode::MoveIntro(0), Left) => return self.abandon_new_words(),
            (Mode::MoveIntro(p), Left) => Mode::MoveIntro(p - 1),
            (Mode::MoveIntro(p), Right) if p + 1 == self.moving.as_ref().expect("a move").pages.len() => Mode::Words(0),
            (Mode::MoveIntro(p), Right) => Mode::MoveIntro(p + 1),
            (m @ Mode::MoveIntro(_), Both) => m,
            // a finish or an abandon
            (Mode::Confirm { id, page: 0, .. }, Left) => {
                self.fail(id, Fail::new(Code::Rejected, "rejected on the board"));
                self.result("Rejected", "Nothing changed.");
                return;
            }
            (Mode::Confirm { id, act, pages, page }, Left) => Mode::Confirm { id, act, pages, page: page - 1 },
            (Mode::Confirm { id, act, pages, page }, Right) if page + 1 < pages.len() => Mode::Confirm { id, act, pages, page: page + 1 },
            (Mode::Confirm { id, act, pages, page }, Both) if page + 1 == pages.len() => return self.confirmed(id, act),
            (m @ Mode::Confirm { .. }, _) => m,
            (Mode::Result { .. }, Right | Both) => return self.rest(),
            (m @ Mode::Result { .. }, Left) => m,
        };
        self.go(next);
    }

    fn new_check(&mut self) -> Mode {
        let words = WORDS as u32;
        let mut positions = [0usize; CHECKS];
        let mut n = 0;
        while n < CHECKS {
            let p = self.below(words) as usize;
            if !positions[..n].contains(&p) {
                positions[n] = p;
                n += 1;
            }
        }
        positions.sort_unstable();
        let words = self.shown_words();
        let mut choices = [[0u16; CHOICES]; CHECKS];
        for (r, &pos) in positions.iter().enumerate() {
            let right = words[pos];
            let mut c = [right; CHOICES];
            let mut k = 1;
            while k < CHOICES {
                let w = self.below(2048) as u16;
                if !c[..k].contains(&w) {
                    c[k] = w;
                    k += 1;
                }
            }
            // put the right word at a random place
            let at = self.below(CHOICES as u32) as usize;
            c.swap(0, at);
            choices[r] = c;
        }
        Mode::Check { round: 0, check: Box::new(Check { positions, choices }), cursor: 0 }
    }

    fn check_words(&mut self) -> Mode {
        let ctx = self.setup.as_mut().expect("recovery");
        let seed = keys::seed_of_indices_12(&ctx.words).map(|s| {
            let mut out = [0u8; 32];
            out[..SEED_LEN].copy_from_slice(&s);
            out
        });
        match seed {
            Ok(seed) => {
                ctx.seed = Some(Secret(seed));
                Mode::PinIntro
            }
            Err(_) => Mode::RecoverChecksum,
        }
    }

    fn abandon_setup(&mut self) {
        if let Some(ctx) = self.setup.take() {
            self.fail(ctx.id, Fail::new(Code::Rejected, "setup cancelled on the board"));
        }
        self.rest();
    }

    fn reject(&mut self, id: u16) {
        // a move's new key, if it was made, isn't needed in memory any more
        self.fresh_key = None;
        self.fail(id, Fail::new(Code::Rejected, "rejected on the board"));
        self.result("Rejected", "Nothing was signed.");
    }

    // --- the PIN ---

    fn check_pin(&mut self, mut pin: Vec<u8>) {
        let tries = match self.store.pin_try() {
            Ok(t) => t,
            Err(e) => {
                pin.fill(0);
                return self.storage_failed(None, e);
            }
        };
        let (salt, check) = *self.store.pin().expect("set up");
        let ok = keys::pin_check(&salt, &pin) == check;
        pin.fill(0);
        if !ok {
            if tries >= PIN_TRIES {
                return self.erase("pins");
            }
            return self.go(Mode::WrongPin(PIN_TRIES - tries));
        }
        if let Err(e) = self.store.pin_ok() {
            return self.storage_failed(None, e);
        }
        self.progress("Unlocking", "Reading the key", 0, 1, "");
        let r = (|| {
            let mut seed = Secret([0; 32]);
            seed.0[..SEED_LEN].copy_from_slice(&self.store.seed()?);
            let root = SecretRoot(keys::admin_root(&keys::admin_seed(&seed.0)).map_err(|_| StoreError::Damaged)?);
            drop(seed);
            let nodes = self.store.key_nodes()?;
            let key = keys::key_from_nodes(&root.0, nodes).map_err(|_| StoreError::Damaged)?;
            // the records read back whole, so another key or owner means an earlier AdminOwner's
            // bytes (admin::OWNER_CODE), whose owner this firmware doesn't sign for
            let id = self.store.identity();
            let pk = key.public_key();
            if Some(pk) != id.map(|i| i.key) || keys::admin_owner(&pk).ok() != id.map(|i| i.owner) {
                return Ok(None);
            }
            Ok(Some(Session { key }))
        })();
        match r {
            Ok(Some(s)) => {
                self.session = Some(s);
                self.go(Mode::Home);
            }
            Ok(None) => {
                self.store.mark_damaged(EARLIER_ADMIN);
                self.go(Mode::Damaged(EARLIER_ADMIN));
            }
            Err(e) => self.storage_failed(None, e),
        }
    }

    fn storage_failed(&mut self, id: Option<u16>, e: StoreError) {
        let f = store_fail(e);
        if let Some(id) = id {
            self.fail(id, f);
        }
        if let Some(ctx) = self.setup.take() {
            self.fail(ctx.id, f);
        }
        let text = match e {
            StoreError::Full => "The storage is full. Nothing was signed.",
            _ => "The storage failed. Nothing was signed. Restart the board.",
        };
        self.result("Storage error", text);
    }

    fn erase(&mut self, why: &'static str) {
        self.session = None;
        self.setup = None;
        self.moving = None;
        self.fresh_key = None;
        self.progress("Erasing", "Erasing the seed", 0, 1, "and the key log");
        match self.store.wipe() {
            Ok(()) => self.go(Mode::Erased(why)),
            Err(e) => self.storage_failed(None, e),
        }
    }

    // --- heavy work, on both cores ---

    /// The admin key's 1,024 kept nodes, 8 leaves each.
    fn key_nodes(&mut self, root: &keys::Root, title: &str) -> Vec<leansphincs_f::Node> {
        let (plan, ks) = keys::key_plan(root);
        let ks = Secret(ks);
        let n = plan.count as usize;
        let mut nodes = vec![[0u8; 16]; n];
        let per = n / KEY_ROUNDS;
        for r in 0..KEY_ROUNDS {
            let first = plan.first + (r * per) as u32;
            let (a, b) = nodes[r * per..(r + 1) * per].split_at_mut(per / 2);
            let (p, level) = (plan.p, plan.level);
            self.platform.both(
                &mut || leansphincs_f::nodes(&p, &ks.0, level, first, a),
                &mut || leansphincs_f::nodes(&p, &ks.0, level, first + (per / 2) as u32, b),
            );
            self.progress(title, "Making the admin key", (r + 1) as u32, KEY_ROUNDS as u32, "about 1.5 min");
        }
        nodes
    }

    /// A stateless signature by the admin key, spread over both cores: the randomizer search in
    /// rounds (the least hit wins, as on one core), then the FORS trees in two halves. Verified
    /// before it is returned.
    fn stateless_sign(&mut self, m: &[u8; 32]) -> Result<Vec<u8>, &'static str> {
        let Board { platform, session, screen, .. } = self;
        let key = &session.as_ref().ok_or("locked")?.key;
        sign_spread(platform, screen, key, m, "The admin key signs")
    }

    /// A stateless signature by the new words' key, as [`Self::stateless_sign`].
    fn fresh_sign(&mut self, key: &leansphincs_f::Key, m: &[u8; 32]) -> Result<Vec<u8>, &'static str> {
        let Board { platform, screen, .. } = self;
        sign_spread(platform, screen, key, m, "The new words sign")
    }

    // --- setup and recovery ---

    fn finish_setup(&mut self, mut pin: Vec<u8>) {
        let mut ctx = self.setup.take().expect("setup");
        let seed = ctx.seed.take().expect("a seed");
        let title = if ctx.how == How::Recovered { "Recovering" } else { "Setting up" };
        let root = match keys::admin_root(&keys::admin_seed(&seed.0)) {
            Ok(r) => SecretRoot(r),
            Err(_) => {
                pin.fill(0);
                self.fail(ctx.id, Fail::new(Code::Storage, "the admin key could not be made"));
                return self.result("Failed", "The admin key could not be made.");
            }
        };
        let nodes = self.key_nodes(&root.0, title);
        let key = match keys::key_from_nodes(&root.0, nodes) {
            Ok(k) => k,
            Err(_) => {
                pin.fill(0);
                self.fail(ctx.id, Fail::new(Code::Storage, "the admin key could not be made"));
                return self.result("Failed", "The admin key could not be made.");
            }
        };
        drop(root);
        let pk = key.public_key();
        let owner = keys::admin_owner(&pk).expect("an admin key is a leanSphincs-f key");
        let salt = self.random32();
        let check = keys::pin_check(&salt, &pin);
        pin.fill(0);
        if let Err(e) = self.store.setup(&keys::admin_seed(&seed.0), ctx.how, &pk, key.kept_nodes(), &salt, &check, &owner) {
            self.setup = Some(ctx);
            return self.storage_failed(None, e);
        }
        drop(seed);
        self.session = Some(Session { key });
        let mut w = Writer::new();
        w.bytes(&pk).bytes(&owner).u8(ctx.how as u8);
        self.send(ty::A_IDENTITY, ctx.id, &w.0);
        self.go(Mode::Identity { recovered: ctx.how == How::Recovered, page: 0 });
    }

    fn fail_flow(&mut self, id: u16, why: &'static str) {
        self.fail(id, Fail::new(Code::Refused, why));
        self.result("Failed", why);
    }

    // --- requests ---

    /// Handles a frame from the app.
    pub fn frame(&mut self, f: &proto::Frame) {
        if f.version != proto::VERSION {
            return self.fail(f.id, Fail::new(Code::BadVersion, "unsupported protocol version"));
        }
        let req = match proto::parse_request(f.ty, &f.payload) {
            Ok(r) => r,
            Err(e) => return self.fail(f.id, e),
        };
        self.request(f.id, req);
    }

    fn request(&mut self, id: u16, req: Request) {
        match req {
            Request::Status => {
                let p = self.status_payload();
                return self.send(ty::A_STATUS, id, &p);
            }
            Request::Cancel => {
                if let Some(pid) = self.pending() {
                    self.fail(pid, Fail::new(Code::Cancelled, "cancelled by the app"));
                    self.setup = None;
                    self.moving = None;
                    self.fresh_key = None;
                    self.rest();
                }
                return self.send(ty::A_DONE, id, &[]);
            }
            #[cfg(feature = "test-hooks")]
            Request::TestButtons(evs) => {
                for e in evs {
                    self.button(e);
                }
                let p = proto::screen_payload(&self.screen.text());
                return self.send(ty::A_SCREEN, id, &p);
            }
            #[cfg(feature = "test-hooks")]
            Request::TestScreen => {
                let p = proto::screen_payload(&self.screen.text());
                return self.send(ty::A_SCREEN, id, &p);
            }
            _ => {}
        }
        if self.pending().is_some() {
            return self.fail(id, Fail::new(Code::Busy, "the board is busy with another request"));
        }
        let phase = self.store.phase();
        match req {
            Request::Setup { app_random } => {
                if phase != Phase::Blank {
                    return self.fail(id, Fail::new(Code::AlreadySetUp, "the board is set up: erase it first"));
                }
                let board = Secret(self.random32());
                let mut seed = Secret(keys::mix_seed(&board.0, &app_random));
                // the first 16 bytes are the admin seed; the rest isn't kept
                seed.0[SEED_LEN..].fill(0);
                let words = keys::phrase_indices_12(&keys::admin_seed(&seed.0));
                self.setup = Some(SetupCtx { id, how: How::Setup, seed: Some(seed), words });
                self.go(Mode::SetupIntro);
            }
            Request::Recover => {
                if phase != Phase::Blank {
                    return self.fail(id, Fail::new(Code::AlreadySetUp, "the board is set up: erase it first"));
                }
                self.setup = Some(SetupCtx { id, how: How::Recovered, seed: None, words: [0; WORDS] });
                self.go(Mode::RecoverIntro);
            }
            _ => {
                match phase {
                    Phase::Blank => return self.fail(id, Fail::new(Code::NotSetUp, "the board isn't set up")),
                    Phase::Damaged(EARLIER_MEMBER) => {
                        return self.fail(id, Fail::new(Code::Damaged, "the board was set up as a member, for an earlier owner: it signs nothing; erase it"));
                    }
                    Phase::Damaged(EARLIER_ADMIN) => {
                        return self.fail(id, Fail::new(Code::Damaged, "the board was set up for an earlier AdminOwner, another owner: erase it and recover its 12 words"));
                    }
                    Phase::Damaged(_) => return self.fail(id, Fail::new(Code::Damaged, "the board's storage is damaged: erase it")),
                    Phase::Ready => {}
                }
                if let Request::AdminInfo = req {
                    // public, as STATUS's key and owner are: no PIN needed
                    let i = self.store.identity().expect("set up");
                    let info = admin::AdminKeyInfo { key: admin::KeyRef::f(i.key), owner: i.owner };
                    let c = info.to_cbor();
                    let mut w = Writer::new();
                    w.u16(c.len() as u16).bytes(&c);
                    return self.send(ty::A_ADMIN_INFO, id, &w.0);
                }
                if self.session.is_none() {
                    return self.fail(id, Fail::new(Code::Locked, "enter the PIN on the board first"));
                }
                match req {
                    Request::AdminSign(r) => self.request_admin_sign(id, r),
                    Request::AdminNewWords { req, app_random } => self.request_new_words(id, req, app_random),
                    Request::AdminFinish { number, key } => self.request_act(id, Act::Finish { number, key }),
                    Request::AdminAbandon { number } => self.request_act(id, Act::Abandon { number }),
                    _ => unreachable!(),
                }
            }
        }
    }

    fn refuse(&mut self, id: u16, text: &'static str) {
        self.fail(id, Fail::new(Code::Refused, text));
        // the app gets the whole sentence; the screen, one that fits it
        let shown = match text {
            admin::SIGNED_FOR_OWN => "Signed for its own owner already. Don't erase it yet: follow the app.",
            admin::ADOPTED_ONCE => "Already another owner's admin key. Don't erase it yet: follow the app.",
            t => t,
        };
        self.result("Refused", shown);
    }

    // --- the admin device ---

    /// What the device's rules ([`rules::decide`], over the board's admin state) say to `ask`.
    fn decide(&self, ask: &rules::Ask) -> Decision {
        rules::decide(self.store.admin().expect("set up"), ask)
    }

    fn request_admin_sign(&mut self, id: u16, req: admin::Request) {
        let own = admin::KeyRef::f(self.store.identity().expect("set up").key);
        let Some(ask) = admin::device_ask(&own, &req) else { return self.refuse(id, UNCHECKED) };
        match self.decide(&ask) {
            Decision::Refuse(r) => return self.refuse(id, admin::refusal_text(r)),
            Decision::Write(_) | Decision::Sign => {}
            Decision::Done => return self.refuse(id, UNCHECKED),
        }
        let op = req.ask.op_for(&own).expect("not an update to new words");
        let pages = match req.ask {
            admin::Ask::AsNewKey { reset } => new_key_pages(&req.owner, req.number, reset),
            _ => admin_pages(&req.owner, req.number, &op, &own.key),
        };
        let job = AdminJob { id, owner: req.owner, number: req.number, ask: req.ask, op, rules: ask };
        self.go(Mode::Admin { job: Box::new(job), pages, page: 0 });
    }

    /// Signs a confirmed admin operation: the device's rules decide again, with the board's admin
    /// state as it is now. Each record they name (an adoption first, then the number and digest) is
    /// written, read back and read into the state, and they decide again (formal/device: a record
    /// they name always reads in, `write_reads`, and two writes at most, `writes_end`); once they
    /// say sign, the admin key's signature, verified before it leaves. So no signature leaves
    /// without its number's record, and every record is the log's owner's.
    fn admin_sign(&mut self, job: AdminJob) {
        let Some(s) = &self.session else { return self.rest() };
        let signer = admin::KeyRef::f(s.key.public_key());
        // the key the rules' state names, and no other (it holds by the unlock and the switch;
        // checked here so that it doesn't rest on them)
        if self.store.admin().map(|a| a.key) != Some(signer.key) {
            return self.refuse(job.id, UNCHECKED);
        }
        let req = admin::Request { owner: job.owner, number: job.number, ask: job.ask };
        let expected = match job.ask {
            admin::Ask::UpdateToNewWords { reset } => self.move_ask(job.owner, job.number, reset),
            _ => admin::device_ask(&signer, &req),
        };
        if expected != Some(job.rules) {
            return self.refuse(job.id, UNCHECKED);
        }
        self.progress("Signing", "Recording the number", 0, 1, "");
        let mut writes = 0;
        loop {
            match self.decide(&job.rules) {
                Decision::Sign => break,
                Decision::Write(r) if writes < 2 => {
                    if let Err(e) = self.store.record_admin(&r) {
                        return self.storage_failed(Some(job.id), e);
                    }
                    writes += 1;
                }
                Decision::Refuse(r) => return self.refuse(job.id, admin::refusal_text(r)),
                _ => return self.refuse(job.id, UNCHECKED),
            }
        }
        let (digest, fresh) = match job.rules {
            rules::Ask::Op { digest, .. } | rules::Ask::AsNewKey { digest, .. } => (digest, None),
            rules::Ask::Move { digest, key, .. } => (digest, Some(key)),
            _ => return self.refuse(job.id, UNCHECKED),
        };
        let signature = match self.stateless_sign(&digest) {
            Ok(sig) => sig,
            Err(why) => return self.fail_flow(job.id, why),
        };
        // a move's second half: the new words' key, the last PENDING's (formal/device: pending_fresh)
        let new_key_signature = match fresh {
            None => None,
            Some(key) => {
                let new_key = match self.fresh_key.take() {
                    Some(k) if k.public_key() == key => k,
                    _ => match self.fresh_from_store(key) {
                        Ok(k) => k,
                        Err(e) => return self.storage_failed(Some(job.id), e),
                    },
                };
                match self.fresh_sign(&new_key, &digest) {
                    Ok(sig) => Some(sig),
                    Err(why) => return self.fail_flow(job.id, why),
                }
            }
        };
        let resp = admin::Response { owner: job.owner, number: job.number, op: job.op, signer, signature, new_key_signature };
        let c = resp.to_cbor();
        let mut w = Writer::new();
        w.u16(c.len() as u16).bytes(&c);
        self.send(ty::A_ADMIN_SIGNED, job.id, &w.0);
        let text = if fresh.is_some() {
            format!("No. {} signed. The app sends it. Then you finish the move here.", job.number)
        } else {
            format!("Operation {} signed. The app sends it.", job.number)
        };
        self.result("Signed", &text);
    }

    // --- the move to new words ---

    /// The rules' ask for an update to new words under `number` with `reset`: to the pending move's
    /// key, or else to the new words recorded last. None without either.
    fn move_ask(&self, owner: [u8; 20], number: u64, reset: bool) -> Option<rules::Ask> {
        let st = self.store.admin()?;
        let key = st.moving.map(|m| m.key).or(st.fresh)?;
        let op = admin::Op::Update { key: admin::KeyRef::f(key), reset };
        Some(rules::Ask::Move { owner, number, digest: admin::digest(&owner, number, &op), key })
    }

    /// The words on the word pages: the setup's, or the move's.
    fn shown_words(&self) -> [u16; WORDS] {
        match (&self.setup, &self.moving) {
            (Some(c), _) => c.words,
            (None, Some(m)) => m.words,
            (None, None) => [0; WORDS],
        }
    }

    /// The new words' key from the store (the last PENDING's seed and kept nodes), checked against `key`.
    fn fresh_from_store(&self, key: [u8; 32]) -> Result<leansphincs_f::Key, StoreError> {
        let f = self.store.fresh_seed()?;
        let root = SecretRoot(keys::admin_root(&f.seed).map_err(|_| StoreError::Damaged)?);
        let k = keys::key_from_nodes(&root.0, f.nodes).map_err(|_| StoreError::Damaged)?;
        if k.public_key() != key || f.key != key {
            return Err(StoreError::Damaged);
        }
        Ok(k)
    }

    /// ADMIN_NEW_WORDS. While a move is pending, the same request signs its two halves again, with
    /// no new words. Otherwise the request is checked as the rules will check the move (the log's
    /// owner, a number not used), then the board makes new words from its randomness and the app's
    /// and shows the operation's pages, the words and the check; their key is made and recorded
    /// (PENDING) only once the words are checked, and the move (MOVE) only once it is confirmed.
    fn request_new_words(&mut self, id: u16, req: admin::Request, app_random: [u8; 32]) {
        let admin::Ask::UpdateToNewWords { reset } = req.ask else { return self.refuse(id, UNCHECKED) };
        let (owner, number) = (req.owner, req.number);
        let st = self.store.admin().expect("set up");
        if let Some(m) = st.moving {
            let Some(ask) = self.move_ask(owner, number, reset) else { return self.refuse(id, UNCHECKED) };
            match self.decide(&ask) {
                Decision::Sign => {}
                Decision::Refuse(r) => return self.refuse(id, admin::refusal_text(r)),
                _ => return self.refuse(id, UNCHECKED),
            }
            let op = admin::Op::Update { key: admin::KeyRef::f(m.key), reset };
            let mut pages = move_pages(&owner, number, reset);
            pages.push(move_sign_page(number, true));
            let job = AdminJob { id, owner, number, ask: req.ask, op, rules: ask };
            return self.go(Mode::Admin { job: Box::new(job), pages: numbered(pages), page: 0 });
        }
        if owner != st.owner {
            return self.refuse(id, OTHER_OWNER);
        }
        if rules::signed(&st.ops, number).is_some() {
            return self.refuse(id, NUMBER_USED);
        }
        if admin::check_number(number).is_err() {
            return self.refuse(id, UNCHECKED);
        }
        let board = Secret(self.random32());
        let mut seed = Secret(keys::mix_seed(&board.0, &app_random));
        // the first 16 bytes are the new seed; the rest isn't kept
        seed.0[SEED_LEN..].fill(0);
        let words = keys::phrase_indices_12(&keys::admin_seed(&seed.0));
        let mut pages = move_pages(&owner, number, reset);
        let l1 = format!("The next {} pages", WORDS / 4);
        let l2 = format!("show {WORDS} new words.");
        pages.push(Screen::lines("New words", &[&l1, &l2, "Write them on paper,", "in order."], "< back", "next >"));
        self.fresh_key = None;
        self.moving = Some(MoveCtx { id, owner, number, reset, seed, words, pages: numbered(pages) });
        self.go(Mode::MoveIntro(0));
    }

    /// The new words are checked: their key is made (on both cores) and recorded (PENDING), then
    /// the move is shown to confirm.
    fn move_words_checked(&mut self) {
        let Some(ctx) = self.moving.take() else { return self.rest() };
        let fail = |b: &mut Self, why: &'static str| {
            b.fail(ctx.id, Fail::new(Code::Storage, why));
            b.result("Failed", "The new key could not be made. Nothing was signed.");
        };
        let seed16 = keys::admin_seed(&ctx.seed.0);
        let root = match keys::admin_root(&seed16) {
            Ok(r) => SecretRoot(r),
            Err(_) => return fail(self, "the new words' key could not be made"),
        };
        let nodes = self.key_nodes(&root.0, "New words");
        let key = match keys::key_from_nodes(&root.0, nodes) {
            Ok(k) => k,
            Err(_) => return fail(self, "the new words' key could not be made"),
        };
        drop(root);
        let pk = key.public_key();
        match self.decide(&rules::Ask::NewWords { key: pk }) {
            // the record the rules name, for this key only
            Decision::Write(rules::Record::Pending { key: named }) if named == pk => {
                if let Err(e) = self.store.record_pending(&seed16, &pk, key.kept_nodes()) {
                    return self.storage_failed(Some(ctx.id), e);
                }
            }
            Decision::Done => {}
            Decision::Refuse(r) => return self.refuse(ctx.id, admin::refusal_text(r)),
            _ => return self.refuse(ctx.id, UNCHECKED),
        }
        drop(ctx.seed);
        let Some(ask) = self.move_ask(ctx.owner, ctx.number, ctx.reset) else { return self.refuse(ctx.id, UNCHECKED) };
        match self.decide(&ask) {
            Decision::Write(_) | Decision::Sign => {}
            Decision::Refuse(r) => return self.refuse(ctx.id, admin::refusal_text(r)),
            Decision::Done => return self.refuse(ctx.id, UNCHECKED),
        }
        self.fresh_key = Some(key);
        let op = admin::Op::Update { key: admin::KeyRef::f(pk), reset: ctx.reset };
        let ask_ = admin::Ask::UpdateToNewWords { reset: ctx.reset };
        let job = AdminJob { id: ctx.id, owner: ctx.owner, number: ctx.number, ask: ask_, op, rules: ask };
        self.go(Mode::Admin { job: Box::new(job), pages: alloc::vec![move_sign_page(ctx.number, false)], page: 0 });
    }

    /// The move's pages or words given up on the board: nothing was recorded.
    fn abandon_new_words(&mut self) {
        if let Some(ctx) = self.moving.take() {
            self.fail(ctx.id, Fail::new(Code::Rejected, "rejected on the board"));
        }
        self.result("Rejected", "Nothing was signed.");
    }

    /// ADMIN_FINISH and ADMIN_ABANDON: the rules decide; what they would write is shown to confirm.
    /// When there is nothing to do (a finish already done, an abandon with nothing pending), the
    /// answer is STATUS, which says what the board holds.
    fn request_act(&mut self, id: u16, act: Act) {
        let ask = match act {
            Act::Finish { number, key } => rules::Ask::Finish { number, key },
            Act::Abandon { number } => rules::Ask::Abandon { number },
        };
        match self.decide(&ask) {
            Decision::Refuse(r) => self.refuse(id, admin::refusal_text(r)),
            Decision::Done => {
                let p = self.status_payload();
                self.send(ty::A_STATUS, id, &p);
            }
            Decision::Write(_) => {
                let pages = match act {
                    Act::Finish { number, .. } => finish_pages(number),
                    Act::Abandon { number } => abandon_pages(number),
                };
                self.go(Mode::Confirm { id, act, pages: numbered(pages), page: 0 });
            }
            Decision::Sign => self.refuse(id, UNCHECKED),
        }
    }

    /// A confirmed finish or abandon: the rules decide again and the record they name is written.
    /// A finish makes the new words' key the session's key. The answer is STATUS.
    fn confirmed(&mut self, id: u16, act: Act) {
        let ask = match act {
            Act::Finish { number, key } => rules::Ask::Finish { number, key },
            Act::Abandon { number } => rules::Ask::Abandon { number },
        };
        match (self.decide(&ask), act) {
            (Decision::Write(rules::Record::Switch), Act::Finish { key, .. }) => {
                self.progress("Finishing", "Switching to the", 0, 1, "new words");
                let new_key = match self.fresh_from_store(key) {
                    Ok(k) => k,
                    Err(e) => return self.storage_failed(Some(id), e),
                };
                let Ok(own) = keys::admin_owner(&key) else { return self.refuse(id, UNCHECKED) };
                if let Err(e) = self.store.record_switch(&own) {
                    return self.storage_failed(Some(id), e);
                }
                self.session = Some(Session { key: new_key });
                self.fresh_key = None;
                let p = self.status_payload();
                self.send(ty::A_STATUS, id, &p);
                self.result("Moved", "The board signs with the new words now. The old words no longer sign here.");
            }
            (Decision::Write(r @ rules::Record::Abandon), Act::Abandon { .. }) => {
                if let Err(e) = self.store.record_admin(&r) {
                    return self.storage_failed(Some(id), e);
                }
                self.fresh_key = None;
                let p = self.status_payload();
                self.send(ty::A_STATUS, id, &p);
                self.result("Abandoned", "The board keeps its old key. The new words sign nothing here.");
            }
            (Decision::Refuse(r), _) => self.refuse(id, admin::refusal_text(r)),
            (Decision::Done, _) => {
                let p = self.status_payload();
                self.send(ty::A_STATUS, id, &p);
                self.rest();
            }
            _ => self.refuse(id, UNCHECKED),
        }
    }

    fn status_payload(&self) -> Vec<u8> {
        let mut w = Writer::new();
        let state = match self.store.phase() {
            Phase::Blank => 0,
            Phase::Ready if self.session.is_some() => 2,
            Phase::Ready => 1,
            Phase::Damaged(_) => 3,
        };
        let id = self.store.identity();
        let mut flags = 0u8;
        if cfg!(feature = "test-hooks") {
            flags |= 1;
        }
        if id.is_some_and(|i| i.how == How::Recovered) {
            flags |= 2;
        }
        // an admin device; a member's board (up to 0.2.0) has the bit clear
        if id.is_some_and(|i| i.role == Role::Admin) {
            flags |= 4;
        }
        let adopted = self.store.adopted();
        if adopted.is_some() {
            flags |= 8;
        }
        // a move to new words, signed and not yet finished or abandoned (level 6): its number, its
        // new key and its reset, which the board finds from the recorded digest
        let moving = self.store.admin().and_then(|a| {
            let m = a.moving?;
            let reset = (0..2).map(|r| r == 1).find(|&reset| {
                admin::digest(&a.owner, m.number, &admin::Op::Update { key: admin::KeyRef::f(m.key), reset }) == m.digest
            })?;
            Some((m.number, m.key, reset))
        });
        if moving.is_some() {
            flags |= 16;
        }
        let (used, size) = self.store.usage();
        // a &str in both builds, so `.text(version)` below compiles (and passes clippy) in each
        #[cfg(feature = "test-hooks")]
        let marked = format!("{} {}", self.version, proto::TEST_HOOKS_MARK);
        #[cfg(feature = "test-hooks")]
        let version: &str = &marked;
        #[cfg(not(feature = "test-hooks"))]
        let version: &str = self.version;
        w.u8(proto::LEVEL)
            .text(version)
            .u8(state)
            .u8(self.pending().is_some() as u8)
            .u8(flags)
            .bytes(&id.map_or([0; 32], |i| i.key))
            .bytes(&id.map_or([0; 20], |i| i.owner))
            // key trees: a member's board's (up to 0.2.0), always 0 here
            .u16(0)
            .u32(used)
            .u32(size)
            .u32(self.store.admin_ops().len() as u32)
            // the adopted owner and its update's number (below 2^24), zeros if none (level 4)
            .bytes(&adopted.map_or([0; 20], |(o, _)| o))
            .u32(adopted.map_or(0, |(_, n)| n as u32))
            // the pending move: number, new key, reset; zeros if none (level 6)
            .u32(moving.map_or(0, |(n, _, _)| n as u32))
            .bytes(&moving.map_or([0; 32], |(_, k, _)| k))
            .u8(moving.is_some_and(|(_, _, r)| r) as u8);
        w.0
    }
}

const ADDRESS: &str = "Owner address";
const ERASE: &str = "Erase this board";
const MENU: [&str; 3] = [ADDRESS, ERASE, "Back"];

/// 8 and 8 hex digits of 20 or 32 bytes, checksummed for an address: "0x1234AbCd..eF567890".
pub fn eight_eight(b: &[u8]) -> String {
    let s = if let Ok(a) = <&[u8; 20]>::try_from(b) { winterlock_core::hex::checksum(a) } else { winterlock_core::hex::encode0x(b) };
    format!("{}..{}", &s[..10], &s[s.len() - 8..])
}

/// An admin operation's pages: the owner and the number, what the operation does (for a slot: what
/// the slot must hold now, then what it holds after), the key's verifier if it isn't
/// LeanSphincsFVerifier, then the confirmation.
fn admin_pages(owner_addr: &[u8; 20], number: u64, op: &admin::Op, own_key: &[u8; 32]) -> Vec<Screen> {
    let s = |t: &str, l: &[&str], a: &str, b: &str| Screen::lines(t, l, a, b);
    let mut out = Vec::new();
    let n = format!("Operation no. {number}");
    out.push(s("Admin operation", &[&n, "for the owner", &eight_eight(owner_addr), "Same as the app?"], "< reject", "next >"));
    let key = match op {
        // expects the slot empty and leaves it empty: it changes nothing either way and only uses up its
        // number (the extension never asks for it)
        admin::Op::Set { slot, was, key } if key.is_none() && was.is_none() => {
            let long = format!("operation no. {number}.");
            let last = if long.len() <= ui::COLS { long } else { format!("no. {number}.") };
            let l1 = format!("Expects slot {slot} empty");
            out.push(s(&format!("Slot {slot}: no change"), &[&l1, "and leaves it empty.", "It only uses up", &last], "< back", "next >"));
            None
        }
        admin::Op::Set { slot, was, key } if key.is_none() => {
            out.extend(was_pages(owner_addr, *slot, was, "Removes"));
            let l1 = format!("Slot {slot} is emptied:");
            out.push(s(&format!("Slot {slot}: empty"), &[&l1, "its key no longer", "signs for the", "owner."], "< back", "next >"));
            None
        }
        admin::Op::Set { slot, was, key } => {
            out.extend(was_pages(owner_addr, *slot, was, "Replaces"));
            let mut l = alloc::vec!["Check code:".to_string()];
            l.extend(wrap(&phrase::check_code_text(owner_addr, *slot, &key.key), ui::COLS));
            out.push(Screen { body: Body::Lines(l), ..s(&format!("Slot {slot}: new key"), &[], "< back", "next >") });
            Some(key)
        }
        admin::Op::Update { key, reset } => {
            if key.key == *own_key && key.verifier == admin::VERIFIER_F {
                out.push(s("Admin key stays", &["This key stays the", "admin key."], "< back", "next >"));
            } else {
                // once signed, the number belongs to this move: the new key's 12 words must be kept
                out.push(s("New admin key", &[&eight_eight(&key.key), "replaces this", "board's key.", "Its 12 words kept?"], "< back", "next >"));
            }
            out.push(slots_page(*reset));
            Some(key)
        }
    };
    if let Some(k) = key.filter(|k| k.verifier != admin::VERIFIER_F) {
        let l = address_lines(&k.verifier);
        out.push(s("Key's verifier", &["Not the usual one:", &l[0], &l[1], &l[2]], "< back", "next >"));
    }
    out.push(s("Sign it?", &["The admin key signs", &n, "for this owner, on", "every chain."], "< back", "hold both: sign"));
    numbered(out)
}

/// What a slot operation expects the slot to hold now (AdminOwner's second version): empty, or the key
/// it replaces or removes, by its check code. When the slot holds anything else on the chain, the
/// operation uses up its number and changes nothing. A key under another verifier than
/// LeanSphincsFVerifier gets its verifier's page too.
fn was_pages(owner_addr: &[u8; 20], slot: u8, was: &admin::KeyRef, verb: &str) -> Vec<Screen> {
    let s = |t: &str, l: &[&str]| Screen::lines(t, l, "< back", "next >");
    if was.is_none() {
        let l = wrap(&format!("Slot {slot} must be empty. If not, nothing changes."), ui::COLS);
        return alloc::vec![Screen { body: Body::Lines(l), ..s(&format!("Slot {slot}: empty now"), &[]) }];
    }
    let mut l = wrap(&format!("{verb} the key with check code:"), ui::COLS);
    l.extend(wrap(&phrase::check_code_text(owner_addr, slot, &was.key), ui::COLS));
    let mut out = alloc::vec![Screen { body: Body::Lines(l), ..s(&format!("Slot {slot}: {}", verb.to_uppercase()), &[]) }];
    if was.verifier != admin::VERIFIER_F {
        let a = address_lines(&was.verifier);
        out.push(s("Old key verifier", &["Not the usual one:", &a[0], &a[1], &a[2]]));
    }
    out
}

/// What an update does to the owner's slots: with `reset`, every device key stops signing.
/// A move to new words' pages before the words: the owner and the number, what the update does to
/// the slots.
fn move_pages(owner_addr: &[u8; 20], number: u64, reset: bool) -> Vec<Screen> {
    let n = format!("Operation no. {number}");
    alloc::vec![
        Screen::lines("New admin words", &[&n, "for the owner", &eight_eight(owner_addr), "Same as the app?"], "< reject", "next >"),
        slots_page(reset),
    ]
}

/// The move's confirmation: both keys sign the update.
fn move_sign_page(number: u64, again: bool) -> Screen {
    let n = format!("Operation no. {number}");
    let last = if again { "again." } else { "to move to them." };
    Screen::lines("Sign it?", &["The admin key and", "the new words sign", &n, last], "< reject", "hold both: sign")
}

fn finish_pages(number: u64) -> Vec<Screen> {
    let l = format!("under no. {number}.");
    alloc::vec![
        Screen::lines("Finish the move", &["The app says the", "chain holds the new", "words' key", &l], "< reject", "next >"),
        Screen::lines("Old words stop", &["From now on only the", "new words sign here.", "Keep them safe."], "< back", "hold both: yes"),
    ]
}

fn abandon_pages(number: u64) -> Vec<Screen> {
    let l = format!("no. {number} went to");
    alloc::vec![Screen::lines("Abandon the move", &["The app says", &l, "another operation.", "The old key stays."], "< no", "hold both: yes")]
}

fn slots_page(reset: bool) -> Screen {
    if reset {
        Screen::lines("Slots emptied", &["Every slot emptied:", "every device key, the", "browser's too, stops", "signing, every chain."], "< back", "next >")
    } else {
        Screen::lines("Slots stay", &["The slots stay as", "they are: their", "device keys still", "sign."], "< back", "next >")
    }
}

fn numbered(pages: Vec<Screen>) -> Vec<Screen> {
    let total = pages.len();
    pages.into_iter().enumerate().map(|(i, p)| p.with_corner(&format!("{}/{}", i + 1, total))).collect()
}

/// A stateless signature by `key`, spread over both cores: the randomizer search in rounds (the
/// least hit wins, as on one core), then the FORS trees in two halves. Verified before it is
/// returned.
fn sign_spread<P: Platform>(platform: &mut P, screen: &mut Screen, key: &leansphincs_f::Key, m: &[u8; 32], text: &str) -> Result<Vec<u8>, &'static str> {
    let mut round = 0u64;
    let i = loop {
        let (mut a, mut b) = (None, None);
        let (lo, hi) = (2 * round * GRIND_CHUNK, (2 * round + 1) * GRIND_CHUNK);
        platform.both(&mut || a = key.grind_range(m, lo, GRIND_CHUNK), &mut || b = key.grind_range(m, hi, GRIND_CHUNK));
        if let Some(i) = a.or(b) {
            break i;
        }
        round += 1;
        // GRIND_MEAN candidates on average: the bar fills to 3/4 at twice that
        let done = (round * 2 * GRIND_CHUNK).min(3 * GRIND_MEAN) as u32;
        *screen = Screen {
            title: "Signing".into(),
            corner: String::new(),
            body: Body::Progress { text: text.into(), done, total: 4 * GRIND_MEAN as u32, note: "about 3 to 10 s".into() },
            left: String::new(),
            right: String::new(),
        };
        let f = screen.render();
        platform.show(screen, &f);
    };
    let (mut fa, mut fb) = (Ok(Vec::new()), Ok(Vec::new()));
    let half = leansphincs_f::K / 2;
    platform.both(&mut || fa = key.fors_part(m, i, 0..half), &mut || fb = key.fors_part(m, i, half..leansphincs_f::K));
    let mut fors = fa.map_err(|_| "FORS")?;
    fors.extend(fb.map_err(|_| "FORS")?);
    let sig = key.finish(m, i, &fors).map_err(|_| "finish")?;
    if !leansphincs_f::verify(&key.public_key(), m, &sig) {
        return Err("the stateless signature failed its own verification");
    }
    Ok(sig)
}

/// An update as the new key's pages: the owner and the number, that the board becomes that owner's
/// admin key and serves it only, what the update does to the slots, then the confirmation.
fn new_key_pages(owner_addr: &[u8; 20], number: u64, reset: bool) -> Vec<Screen> {
    let s = |t: &str, l: &[&str], a: &str, b: &str| Screen::lines(t, l, a, b);
    let n = format!("Operation no. {number}");
    numbered(alloc::vec![
        s("New admin key", &[&n, "for the owner", &eight_eight(owner_addr), "Same as the app?"], "< reject", "next >"),
        s("This board", &["This board becomes", "this owner's admin", "key, and signs for", "this owner only."], "< back", "next >"),
        slots_page(reset),
        s("Sign it?", &["This board signs", &n, "as the new admin key", "for this owner."], "< back", "hold both: sign"),
    ])
}
