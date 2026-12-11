//! Renders every screen of every flow to PNG, for reviewing the board's UI before anything is
//! soldered: one file per screen (3x, white on black like the OLED) and a contact sheet of all of
//! them with their names.
//!
//!     cargo run --release --example screens -- [OUT_DIR]     (default: ../screens/all)

use std::path::{Path, PathBuf};

use embedded_graphics::mono_font::{MonoTextStyle, ascii::FONT_6X10};
use embedded_graphics::pixelcolor::BinaryColor;
use embedded_graphics::prelude::*;
use embedded_graphics::text::{Baseline, Text};
use winterlock_board::input::Button::{self, Both, Left, Right};
use winterlock_board::proto::{self, Deframer, Writer, ty};
use winterlock_board::sim::SimFlash;
use winterlock_board::store::log::Log;
use winterlock_board::ui::{Body, Frame, HEIGHT, Screen, WIDTH};
use winterlock_board::{Board, Platform};
use winterlock_core::admin::{Ask, KeyRef, Op, Request};

struct P {
    rng: u64,
    shown: Vec<Screen>,
}

impl Platform for P {
    fn random(&mut self, out: &mut [u8]) {
        for b in out {
            self.rng ^= self.rng << 13;
            self.rng ^= self.rng >> 7;
            self.rng ^= self.rng << 17;
            *b = self.rng as u8;
        }
    }
    fn show(&mut self, s: &Screen, _: &Frame) {
        if let Some(why) = s.overflows() {
            panic!("a screen doesn't fit: {why}");
        }
        self.shown.push(s.clone());
    }
    fn send(&mut self, _: &[u8]) {}
    fn both(&mut self, a: &mut (dyn FnMut() + Send), b: &mut (dyn FnMut() + Send)) {
        std::thread::scope(|s| {
            s.spawn(&mut *b);
            a();
        });
    }
}

type B = Board<SimFlash, P>;

struct Shots {
    list: Vec<(String, Screen)>,
}

impl Shots {
    fn take(&mut self, name: &str, b: &B) {
        self.list.push((format!("{:02}-{}", self.list.len() + 1, name), b.screen().clone()));
    }
    fn shot(&mut self, name: &str, s: &Screen) {
        self.list.push((format!("{:02}-{}", self.list.len() + 1, name), s.clone()));
    }
    /// The last progress screen shown with this title, half done or so.
    fn progress(&mut self, name: &str, b: &B, title: &str) {
        let ps: Vec<&Screen> = b.platform.shown.iter().filter(|s| s.title == title && matches!(s.body, Body::Progress { .. })).collect();
        if let Some(s) = ps.get(ps.len() / 2) {
            let s = (*s).clone();
            self.shot(name, &s);
        }
    }
}

fn req(b: &mut B, t: u8, id: u16, p: &[u8]) {
    let mut d = Deframer::new();
    d.push(&proto::encode(t, id, p));
    b.frame(&d.next_frame().unwrap());
}

fn press(b: &mut B, bs: &[Button]) {
    for &x in bs {
        b.button(x);
    }
}

fn pin(b: &mut B, digits: &[u8]) {
    for &d in digits {
        for _ in 0..d {
            b.button(Right);
        }
        b.button(Both);
    }
    b.button(Left);
    b.button(Both);
}

/// SETUP's payload for an admin device: the app's randomness and the role byte 1.
fn setup_req(app_random: u8) -> Vec<u8> {
    let mut p = vec![app_random; 32];
    p.push(1);
    p
}

/// ADMIN_SIGN for `r`.
fn ask(b: &mut B, id: u16, r: &Request) {
    ask_as(b, ty::ADMIN_SIGN, id, r)
}

/// ADMIN_SIGN or ADMIN_NEW_KEY for `r`.
fn ask_as(b: &mut B, t: u8, id: u16, r: &Request) {
    let c = r.to_cbor();
    let mut w = Writer::new();
    w.u16(c.len() as u16).bytes(&c);
    req(b, t, id, &w.0);
}

/// Picks the right word in each of the three checks.
fn checks(b: &mut B, words: &[String]) {
    for _ in 0..3 {
        let pos: usize = b.screen().title.trim_start_matches("Word ").trim_end_matches('?').parse().unwrap();
        let Body::Choices { items, .. } = b.screen().body.clone() else { panic!() };
        let want = items.iter().position(|w| *w == words[pos - 1]).unwrap();
        for _ in 0..want {
            b.button(Right);
        }
        b.button(Both);
    }
}

/// Reads the words off a setup's pages and leaves them for the "All written?" page.
fn read_words(b: &mut B) -> Vec<String> {
    let mut words = Vec::new();
    for _ in 0..3 {
        let Body::Lines(ls) = &b.screen().body else { panic!() };
        words.extend(ls.iter().map(|l| l.split_whitespace().nth(1).unwrap().to_string()));
        b.button(Right);
    }
    words
}

/// Takes every page of a request's flow up to its confirmation, then confirms.
fn pages(s: &mut Shots, b: &mut B, name: &str) {
    let mut i = 1;
    loop {
        s.take(&format!("{name}-{i}"), b);
        if b.screen().right.starts_with("hold both") {
            break;
        }
        b.button(Right);
        i += 1;
    }
    b.button(Both);
}

fn main() {
    let out = PathBuf::from(std::env::args().nth(1).unwrap_or_else(|| "../screens/all".into()));
    std::fs::create_dir_all(&out).unwrap();
    let mut s = Shots { list: Vec::new() };

    let mut b = Board::new(SimFlash::new(256), P { rng: 0x5EED_1234_ABCD_0042, shown: Vec::new() }, "0.2.0").unwrap();
    s.take("blank", &b);

    // setup
    req(&mut b, ty::SETUP, 1, &setup_req(7));
    s.take("setup-intro", &b);
    b.button(Right);
    let mut words = Vec::new();
    for p in 0..3 {
        s.take(&format!("setup-words-{}", p + 1), &b);
        let Body::Lines(ls) = &b.screen().body else { panic!() };
        words.extend(ls.iter().map(|l| l.split_whitespace().nth(1).unwrap().to_string()));
        b.button(Right);
    }
    s.take("setup-written", &b);
    b.button(Both);
    s.take("setup-check", &b);
    b.button(Right);
    s.take("setup-check-moved", &b);
    // a wrong pick, then the words again and a new check
    let pos: usize = b.screen().title.trim_start_matches("Word ").trim_end_matches('?').parse().unwrap();
    let Body::Choices { items, cursor } = b.screen().body.clone() else { panic!() };
    let wrong = (0..4).find(|&i| items[i] != words[pos - 1]).unwrap();
    for _ in 0..(wrong + 4 - cursor) % 4 {
        b.button(Right);
    }
    b.button(Both);
    s.take("setup-check-wrong", &b);
    b.button(Right);
    for _ in 0..3 {
        b.button(Right);
    }
    b.button(Both);
    checks(&mut b, &words);
    s.take("pin-intro", &b);
    b.button(Right);
    s.take("pin-new", &b);
    press(&mut b, &[Right, Right, Both, Both]);
    s.take("pin-new-2-digits", &b);
    press(&mut b, &[Right, Right, Both, Both]);
    s.take("pin-new-4-digits", &b);
    b.button(Left);
    s.take("pin-new-done", &b);
    b.button(Left);
    s.take("pin-new-delete", &b);
    press(&mut b, &[Right, Both]);
    s.take("pin-again", &b);
    pin(&mut b, &[1, 1, 1, 1]);
    s.take("pin-mismatch", &b);
    b.button(Right);
    pin(&mut b, &[2, 0, 2, 6]);
    pin(&mut b, &[2, 0, 2, 6]);
    s.progress("setup-making-key", &b, "Setting up");
    s.take("setup-owner-address", &b);
    b.button(Right);
    s.take("setup-ready", &b);
    b.button(Right);
    s.take("home", &b);

    // the menu
    b.button(Right);
    s.take("menu", &b);
    b.button(Both);
    s.take("menu-owner-address", &b);
    press(&mut b, &[Left, Right, Both]);
    s.take("menu-erase", &b);
    press(&mut b, &[Left, Right, Both]);

    // admin operations: a slot's new key, signed; another under its number, refused; the pages of
    // the other kinds; a rejection
    let owner = b.store.identity().unwrap().owner;
    let own = b.store.identity().unwrap().key;
    let device = [0x9E, 0x41, 0x07, 0xC2, 0x5B, 0xD8, 0x13, 0x6A, 0xF0, 0x2D, 0x84, 0x39, 0xE7, 0x5C, 0x0B, 0xA6, 0x71, 0xCE, 0x28, 0x95, 0x4F, 0xB3, 0x60, 0x1D, 0x8A, 0xE5, 0x36, 0x7F, 0xC9, 0x02, 0x5D, 0xB8];
    ask(&mut b, 2, &Request { owner, number: 1, ask: Ask::Op(Op::Set { slot: 1, was: KeyRef::NONE, key: KeyRef::f(device) }) });
    pages(&mut s, &mut b, "admin-set");
    s.progress("admin-signing", &b, "Signing");
    s.take("admin-signed", &b);
    b.button(Right);
    ask(&mut b, 3, &Request { owner, number: 1, ask: Ask::Op(Op::Set { slot: 1, was: KeyRef::NONE, key: KeyRef::f([0x22; 32]) }) });
    s.take("admin-number-used", &b);
    b.button(Right);
    let only = |s: &mut Shots, b: &mut B, id: u16, r: Request, name: &str| {
        ask(b, id, &r);
        b.button(Right);
        s.take(name, b);
        while b.screen().title != "Admin operation" {
            b.button(Left);
        }
        b.button(Left);
        b.button(Right);
    };
    only(&mut s, &mut b, 4, Request { owner, number: 2, ask: Ask::Op(Op::Set { slot: 2, was: KeyRef::NONE, key: KeyRef::NONE }) }, "admin-empty-slot");
    only(&mut s, &mut b, 5, Request { owner, number: 2, ask: Ask::Op(Op::Update { key: KeyRef::f([0x5D; 32]), reset: false }) }, "admin-new-key");
    only(&mut s, &mut b, 6, Request { owner, number: 2, ask: Ask::Op(Op::Update { key: KeyRef::f(own), reset: true }) }, "admin-reset-slots");
    ask(&mut b, 7, &Request { owner, number: 2, ask: Ask::Op(Op::Set { slot: 3, was: KeyRef::NONE, key: KeyRef { verifier: [0x7A; 20], key: [0x11; 32] } }) });
    press(&mut b, &[Right, Right]);
    s.take("admin-other-verifier", &b);
    press(&mut b, &[Right, Both]);
    b.button(Right);
    s.take("home-after", &b);
    ask(&mut b, 8, &Request { owner, number: 3, ask: Ask::Op(Op::Set { slot: 2, was: KeyRef::NONE, key: KeyRef::f([0x33; 32]) }) });
    b.button(Left);
    s.take("rejected", &b);
    b.button(Right);

    // a restart: the PIN
    let flash = b.store_flash_copy();
    let mut b = Board::new(flash.reboot(), P { rng: 99, shown: Vec::new() }, "0.2.0").unwrap();
    s.take("locked", &b);
    pin(&mut b, &[9, 9, 9, 9]);
    s.take("wrong-pin", &b);
    b.button(Right);
    s.take("locked-tries-left", &b);
    pin(&mut b, &[9, 9, 9, 9]);
    b.button(Right);
    pin(&mut b, &[9, 9, 9, 9]);
    s.take("erased-3-wrong-pins", &b);
    b.button(Right);

    // recovery
    req(&mut b, ty::RECOVER, 20, &[1]);
    s.take("recover-intro", &b);
    b.button(Right);
    s.take("recover-word", &b);
    for _ in 0..12 {
        b.button(Right);
    }
    b.button(Both);
    s.take("recover-word-letter", &b);
    press(&mut b, &[Right, Right, Both]);
    s.take("recover-word-two-letters", &b);
    // start again, and type the 12 words of the setup
    req(&mut b, ty::CANCEL, 22, &[]);
    req(&mut b, ty::RECOVER, 23, &[1]);
    b.button(Right);
    for (i, word) in words.iter().enumerate() {
        let mut typed = String::new();
        loop {
            if b.screen().right == "both: ok" {
                if i == 0 {
                    s.take("recover-word-found", &b);
                }
                b.button(Both);
                break;
            }
            let list = winterlock_core::phrase::wordlist();
            let mut letters: Vec<u8> = list.iter().filter(|w| w.starts_with(&typed)).filter_map(|w| w.as_bytes().get(typed.len()).copied()).collect();
            letters.dedup();
            let want = if typed == *word { letters.len() } else { letters.iter().position(|&c| c == word.as_bytes()[typed.len()]).unwrap() };
            for _ in 0..want {
                b.button(Right);
            }
            b.button(Both);
            if typed != *word {
                typed.push(word.as_bytes()[typed.len()] as char);
            }
        }
    }
    s.take("recover-pin-intro", &b);
    b.button(Right);
    pin(&mut b, &[1, 2, 3, 4]);
    pin(&mut b, &[1, 2, 3, 4]);
    s.progress("recover-making-key", &b, "Recovering");
    s.take("recover-owner-address", &b);
    b.button(Right);
    s.take("recovered", &b);
    b.button(Right);

    // erase from the menu, then a bad checksum on the blank board
    press(&mut b, &[Right, Right, Both, Both]);
    s.take("erased-from-menu", &b);
    b.button(Right);
    req(&mut b, ty::RECOVER, 21, &[1]);
    b.button(Right);
    for _ in 0..12 {
        // "abandon" 12 times: the checksum is wrong ("a", "b", "a" pick it)
        let mut guard = 0;
        while b.screen().right != "both: ok" {
            b.button(Both);
            guard += 1;
            assert!(guard < 10, "{:?}", b.screen().text());
        }
        b.button(Both);
    }
    s.take("recover-checksum-wrong", &b);
    b.button(Right);
    s.take("recover-fix-a-word", &b);

    // a setup cut short after its seed was written: the board erases itself at the next start
    let mut log = Log::new(Board::new(SimFlash::new(64), P { rng: 5, shown: Vec::new() }, "0.2.0").unwrap().store_flash_copy());
    log.scan(|_, _| {}).unwrap();
    log.append(0x02, &[&[7u8; 16], &[0]]).unwrap();
    let cut = Board::new(log.flash, P { rng: 5, shown: Vec::new() }, "0.2.0").unwrap();
    s.take("erased-at-start", &cut);
    // a damaged log; an earlier AdminOwner's admin device, once its PIN is in; a member's board
    s.take("damaged", &damaged_board());
    s.take("older-firmware", &earlier_admin_board());
    let mut m = member_board();
    s.take("earlier-setup", &m);
    m.button(Both);
    s.take("earlier-setup-erase", &m);

    // an update as the new key (ADMIN_NEW_KEY): the board becomes another owner's admin key; then
    // that owner's operations only. With a reset, the slots' page; a board that signed for its own
    // owner refuses
    let mut b = set_up_board(8);
    let other = [0xC4, 0x0F, 0x93, 0x5E, 0x21, 0xB7, 0x6A, 0xD0, 0x48, 0x1C, 0xE9, 0x75, 0x02, 0xAF, 0x36, 0x8B, 0x5D, 0xF1, 0x64, 0x9A];
    ask_as(&mut b, ty::ADMIN_NEW_KEY, 30, &Request { owner: other, number: 4, ask: Ask::AsNewKey { reset: false } });
    pages(&mut s, &mut b, "new-key");
    s.take("new-key-signed", &b);
    b.button(Right);
    s.take("new-key-home", &b);
    let own_owner = b.store.identity().unwrap().owner;
    ask(&mut b, 31, &Request { owner: own_owner, number: 1, ask: Ask::Op(Op::Set { slot: 1, was: KeyRef::NONE, key: KeyRef::f([0x44; 32]) }) });
    s.take("new-key-setup-owner-refused", &b);
    b.button(Right);
    let mut b = set_up_board(9);
    ask_as(&mut b, ty::ADMIN_NEW_KEY, 32, &Request { owner: other, number: 4, ask: Ask::AsNewKey { reset: true } });
    press(&mut b, &[Right, Right]);
    s.take("new-key-reset", &b);
    press(&mut b, &[Left, Left, Left]);
    b.button(Right);
    let own_owner = b.store.identity().unwrap().owner;
    ask(&mut b, 33, &Request { owner: own_owner, number: 1, ask: Ask::Op(Op::Set { slot: 1, was: KeyRef::NONE, key: KeyRef::f([0x44; 32]) }) });
    press(&mut b, &[Right, Right, Both, Right]);
    ask_as(&mut b, ty::ADMIN_NEW_KEY, 34, &Request { owner: other, number: 4, ask: Ask::AsNewKey { reset: false } });
    s.take("new-key-signed-for-own", &b);

    write_all(&out, &s.list);
    println!("{} screens in {}", s.list.len(), out.display());
}

/// A board just set up, at its home screen.
fn set_up_board(rng: u64) -> B {
    let mut b = Board::new(SimFlash::new(64), P { rng, shown: Vec::new() }, "0.2.0").unwrap();
    req(&mut b, ty::SETUP, 1, &setup_req(rng as u8));
    b.button(Right);
    let words = read_words(&mut b);
    b.button(Both);
    checks(&mut b, &words);
    b.button(Right);
    pin(&mut b, &[1, 2, 3, 4]);
    pin(&mut b, &[1, 2, 3, 4]);
    while b.screen().title != "Winterlock" {
        b.button(Right);
    }
    b
}

/// A set-up board whose log then holds a record it doesn't know.
fn damaged_board() -> B {
    let mut b = Board::new(SimFlash::new(64), P { rng: 3, shown: Vec::new() }, "0.2.0").unwrap();
    req(&mut b, ty::SETUP, 1, &setup_req(1));
    b.button(Right);
    let words = read_words(&mut b);
    b.button(Both);
    checks(&mut b, &words);
    b.button(Right);
    pin(&mut b, &[1, 2, 3, 4]);
    pin(&mut b, &[1, 2, 3, 4]);
    let flash = b.store_flash_copy();
    let mut log = Log::new(flash);
    log.scan(|_, _| {}).unwrap();
    log.append(0x77, &[b"?"]).unwrap();
    Board::new(log.flash, P { rng: 3, shown: Vec::new() }, "0.2.0").unwrap()
}

/// An admin device whose stored owner is an earlier AdminOwner's for its key, unlocked with its PIN.
fn earlier_admin_board() -> B {
    use winterlock_board::keys;
    use winterlock_board::store::{How, Store};
    let seed = [0x42u8; 16];
    let key = winterlock_core::admin::admin_key(&seed).unwrap();
    let mut owner = keys::admin_owner(&key.public_key()).unwrap();
    owner[19] ^= 0x80;
    let (mut store, _) = Store::open(SimFlash::new(64)).unwrap();
    let salt = [0x11; 32];
    store.setup(&seed, How::Setup, &key.public_key(), key.kept_nodes(), &salt, &keys::pin_check(&salt, &[1, 2, 3, 4]), &owner).unwrap();
    let mut b = Board::new(store.with_flash(|f| f.reboot()), P { rng: 4, shown: Vec::new() }, "0.2.0").unwrap();
    pin(&mut b, &[1, 2, 3, 4]);
    assert_eq!(b.screen().title, "Older firmware");
    b
}

/// A board that firmware 0.2.0 or older set up as a member's signer: its records as that firmware
/// wrote them (store/mod.rs).
fn member_board() -> B {
    let mut log = Log::new(Board::new(SimFlash::new(64), P { rng: 6, shown: Vec::new() }, "0.2.0").unwrap().store_flash_copy());
    log.scan(|_, _| {}).unwrap();
    log.append(0x02, &[&[0x3C; 32], &[0]]).unwrap();
    log.append(0x03, &[&[0x21; 32], &[0x6B; 16 * 1024]]).unwrap();
    log.append(0x04, &[&[0x11; 32], &[0x22; 32]]).unwrap();
    log.append(0x05, &[&[0x0E; 20]]).unwrap();
    let b = Board::new(log.flash, P { rng: 6, shown: Vec::new() }, "0.2.0").unwrap();
    assert_eq!(b.screen().title, "Earlier setup");
    b
}

trait FlashCopy {
    fn store_flash_copy(&self) -> SimFlash;
}

impl FlashCopy for B {
    /// The board's flash as it is now.
    fn store_flash_copy(&self) -> SimFlash {
        self.store.with_flash(|f| f.reboot())
    }
}

fn png(path: &Path, w: usize, h: usize, gray: &[u8]) {
    let file = std::fs::File::create(path).unwrap();
    let mut e = png::Encoder::new(std::io::BufWriter::new(file), w as u32, h as u32);
    e.set_color(png::ColorType::Grayscale);
    e.set_depth(png::BitDepth::Eight);
    e.set_compression(png::Compression::Best);
    e.write_header().unwrap().write_image_data(gray).unwrap();
}

/// One screen at `scale`, pixels as the OLED lights them (a 1-pixel dark gap between them).
fn pixels(f: &Frame, scale: usize) -> Vec<u8> {
    let (w, h) = (WIDTH * scale, HEIGHT * scale);
    let mut g = vec![0u8; w * h];
    for y in 0..HEIGHT {
        for x in 0..WIDTH {
            if f.get(x, y) {
                for dy in 0..scale {
                    for dx in 0..scale {
                        let lit = scale < 3 || (dx < scale - 1 && dy < scale - 1);
                        if lit {
                            g[(y * scale + dy) * w + x * scale + dx] = 0xF0;
                        }
                    }
                }
            }
        }
    }
    g
}

fn write_all(out: &Path, list: &[(String, Screen)]) {
    for (name, s) in list {
        let f = s.render();
        png(&out.join(format!("{name}.png")), WIDTH * 3, HEIGHT * 3, &pixels(&f, 3));
    }
    // the contact sheet: 2x screens, 6 across, names under them
    let (cols, scale, pad, label) = (6usize, 2usize, 12usize, 12usize);
    let cw = WIDTH * scale + pad;
    let ch = HEIGHT * scale + label + pad;
    let rows = list.len().div_ceil(cols);
    let (sw, sh) = (cols * cw + pad, rows * ch + pad);
    let mut sheet = vec![0x30u8; sw * sh];
    let mut text = Canvas { w: sw, h: sh, px: vec![false; sw * sh] };
    for (i, (name, s)) in list.iter().enumerate() {
        let (cx, cy) = (pad + (i % cols) * cw, pad + (i / cols) * ch);
        let px = pixels(&s.render(), scale);
        for y in 0..HEIGHT * scale {
            for x in 0..WIDTH * scale {
                sheet[(cy + y) * sw + cx + x] = px[y * WIDTH * scale + x];
            }
        }
        let _ = Text::with_baseline(name, Point::new(cx as i32, (cy + HEIGHT * scale + 2) as i32), MonoTextStyle::new(&FONT_6X10, BinaryColor::On), Baseline::Top).draw(&mut text);
    }
    for (i, &on) in text.px.iter().enumerate() {
        if on {
            sheet[i] = 0xC8;
        }
    }
    png(&out.join("contact-sheet.png"), sw, sh, &sheet);
}

struct Canvas {
    w: usize,
    h: usize,
    px: Vec<bool>,
}

impl OriginDimensions for Canvas {
    fn size(&self) -> Size {
        Size::new(self.w as u32, self.h as u32)
    }
}

impl DrawTarget for Canvas {
    type Color = BinaryColor;
    type Error = core::convert::Infallible;
    fn draw_iter<I: IntoIterator<Item = Pixel<BinaryColor>>>(&mut self, it: I) -> Result<(), Self::Error> {
        for Pixel(p, c) in it {
            if p.x >= 0 && p.y >= 0 && (p.x as usize) < self.w && (p.y as usize) < self.h {
                self.px[p.y as usize * self.w + p.x as usize] = c.is_on();
            }
        }
        Ok(())
    }
}
