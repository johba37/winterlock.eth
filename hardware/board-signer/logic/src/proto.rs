//! The USB link: framed binary messages over the board's serial port (UART0, its CP2102). The
//! same port carries the ROM bootloader's text at every start, so the reader hunts for a frame's
//! magic and checks two checksums; anything else is skipped. PROTOCOL.md describes the messages.
//!
//! A frame (all numbers big-endian):
//! ```text
//!   0   4  magic A5 57 4C 5A ("\xA5WLZ")
//!   4   1  version (1)
//!   5   1  type
//!   6   2  id: a request's id, echoed by its answer (0 for an event)
//!   8   2  payload length, at most MAX_PAYLOAD
//!  10   2  CRC-16/CCITT-FALSE of bytes 4..10
//!  12   n  payload
//! 12+n  4  CRC-32 (zlib's) of bytes 4..12+n
//! ```

use alloc::string::String;
use alloc::vec::Vec;

use winterlock_core::admin;

use crate::crc::{crc16, crc32};
#[cfg(feature = "test-hooks")]
use crate::input::Button;

pub const MAGIC: [u8; 4] = [0xA5, b'W', b'L', 0x5A];
pub const VERSION: u8 = 1;
/// STATUS's first byte: the messages the board knows. 1 up to 0.1.8; 2 in 0.2.0, which adds the
/// admin device (SETUP's and RECOVER's role byte, ADMIN_INFO, ADMIN_SIGN); 3 after 0.2.0, which
/// has only the admin device: the member's requests (GAS_KEY, TREES, ENROL, SIGN) are gone, and
/// SETUP and RECOVER need the role byte 1; 4 adds ADMIN_NEW_KEY (the board signs an update of
/// another owner's admin key to its own, as the new key) and the adopted owner at STATUS's end; 5
/// (0.4.0) signs a slot's operation of AdminOwner's second version, which names the key it expects
/// in the slot (a set without it is refused), and shows that key; 6 (0.5.0) moves the admin key to
/// new words the board makes (ADMIN_NEW_WORDS, ADMIN_FINISH, ADMIN_ABANDON) and adds the pending move
/// at STATUS's end. Frames stay at [`VERSION`] 1.
pub const LEVEL: u8 = 6;
pub const HEADER: usize = 12;
pub const MAX_PAYLOAD: usize = 16 * 1024;
/// A frame's bytes around its payload.
pub const OVERHEAD: usize = HEADER + 4;

/// Message types: requests from the app (below 0x80), answers and events from the board.
/// 0x04 to 0x07 and 0x84 to 0x87 were a member's board's (up to 0.2.0): GAS_KEY, TREES, ENROL,
/// SIGN and their answers. This firmware doesn't know them.
pub mod ty {
    pub const STATUS: u8 = 0x01;
    pub const SETUP: u8 = 0x02;
    pub const RECOVER: u8 = 0x03;
    pub const CANCEL: u8 = 0x08;
    pub const ADMIN_INFO: u8 = 0x09;
    pub const ADMIN_SIGN: u8 = 0x0A;
    /// An admin request whose ask is `AsNewKey`; answered with A_ADMIN_SIGNED.
    pub const ADMIN_NEW_KEY: u8 = 0x0B;
    /// An admin request whose ask is `UpdateToNewWords`, and app randomness: the board makes new
    /// words and signs the update to their key with its key and theirs (level 6).
    pub const ADMIN_NEW_WORDS: u8 = 0x0C;
    /// The chain holds the pending move's new key: the board switches to it (level 6).
    pub const ADMIN_FINISH: u8 = 0x0D;
    /// The pending move's number went to another operation: the board keeps its key (level 6).
    pub const ADMIN_ABANDON: u8 = 0x0E;
    /// Test builds only: button events, as if pressed (feature `test-hooks`).
    #[cfg(feature = "test-hooks")]
    pub const TEST_BUTTONS: u8 = 0x70;
    /// Test builds only: the screen's text.
    #[cfg(feature = "test-hooks")]
    pub const TEST_SCREEN: u8 = 0x71;
    /// Test builds only: the firmware's heap and stack use (answered by the firmware itself).
    #[cfg(feature = "test-hooks")]
    pub const TEST_MEMORY: u8 = 0x72;
    /// Test builds only: the firmware stops right after its n-th flash write or erase from now,
    /// as if the power went there (QEMU is then killed); n = 0 turns it off.
    #[cfg(feature = "test-hooks")]
    pub const TEST_STALL: u8 = 0x73;

    pub const A_STATUS: u8 = 0x81;
    pub const A_IDENTITY: u8 = 0x82;
    pub const A_DONE: u8 = 0x88;
    pub const A_ADMIN_INFO: u8 = 0x89;
    pub const A_ADMIN_SIGNED: u8 = 0x8A;
    pub const A_ERROR: u8 = 0x8F;
    /// The board started (id 0).
    pub const EV_BOOTED: u8 = 0xA0;
    /// Test builds only: the screen's text.
    #[cfg(feature = "test-hooks")]
    pub const A_SCREEN: u8 = 0xF0;
    /// Test builds only: heap and stack use.
    #[cfg(feature = "test-hooks")]
    pub const A_MEMORY: u8 = 0xF1;
}

/// In the version text of a build with the test hooks, and nowhere in one without: the release
/// check looks for it in the image.
#[cfg(feature = "test-hooks")]
pub const TEST_HOOKS_MARK: &str = "WINTERLOCK-TEST-HOOKS";

/// Why a request failed (an ERROR answer's first byte).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Code {
    UnknownType = 1,
    BadPayload = 2,
    BadVersion = 3,
    /// Another request is waiting for the member.
    Busy = 4,
    /// The PIN hasn't been entered since the board started.
    Locked = 5,
    NotSetUp = 6,
    AlreadySetUp = 7,
    /// The member said no on the board.
    Rejected = 8,
    /// The app cancelled it.
    Cancelled = 9,
    /// The board's rules refuse it; the text says which.
    Refused = 10,
    Storage = 11,
    StorageFull = 12,
    /// The storage holds something the board can't read: it signs nothing until erased.
    Damaged = 13,
}

/// An error answer: a code and a fixed text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fail {
    pub code: Code,
    pub text: &'static str,
}

impl Fail {
    pub const fn new(code: Code, text: &'static str) -> Fail {
        Fail { code, text }
    }
}

/// A frame as read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    pub version: u8,
    pub ty: u8,
    pub id: u16,
    pub payload: Vec<u8>,
}

/// The bytes of a frame.
pub fn encode(ty: u8, id: u16, payload: &[u8]) -> Vec<u8> {
    assert!(payload.len() <= MAX_PAYLOAD, "payload too long for a frame");
    let mut f = Vec::with_capacity(OVERHEAD + payload.len());
    f.extend_from_slice(&MAGIC);
    f.push(VERSION);
    f.push(ty);
    f.extend_from_slice(&id.to_be_bytes());
    f.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    let h = crc16(&f[4..10]);
    f.extend_from_slice(&h.to_be_bytes());
    f.extend_from_slice(payload);
    let c = crc32(&f[4..]);
    f.extend_from_slice(&c.to_be_bytes());
    f
}

/// Reads frames out of a byte stream that may hold other text (the bootloader's, a log line) or
/// damaged frames: whatever doesn't check out is skipped one byte at a time, so a frame that
/// starts inside skipped bytes is still found.
#[derive(Default)]
pub struct Deframer {
    buf: Vec<u8>,
    /// Bytes skipped since the last frame (noise), for tests and diagnostics.
    pub skipped: usize,
}

impl Deframer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, bytes: &[u8]) {
        self.buf.extend_from_slice(bytes);
    }

    /// Bytes held, waiting for the rest of a frame.
    pub fn held(&self) -> usize {
        self.buf.len()
    }

    fn drop_front(&mut self, n: usize) {
        self.skipped += n;
        self.buf.drain(..n);
    }

    /// The next whole frame, if the bytes so far hold one.
    pub fn next_frame(&mut self) -> Option<Frame> {
        loop {
            match self.buf.windows(4).position(|w| w == MAGIC) {
                Some(i) => self.drop_front(i),
                None => {
                    // keep a tail that could be the start of the magic
                    let keep = (1..4).rev().find(|&k| self.buf.len() >= k && self.buf[self.buf.len() - k..] == MAGIC[..k]).unwrap_or(0);
                    let n = self.buf.len() - keep;
                    self.drop_front(n);
                    return None;
                }
            }
            if self.buf.len() < HEADER {
                return None;
            }
            let hcrc = u16::from_be_bytes([self.buf[10], self.buf[11]]);
            let len = u16::from_be_bytes([self.buf[8], self.buf[9]]) as usize;
            if crc16(&self.buf[4..10]) != hcrc || len > MAX_PAYLOAD {
                self.drop_front(1);
                continue;
            }
            if self.buf.len() < HEADER + len + 4 {
                return None;
            }
            let c = u32::from_be_bytes(self.buf[HEADER + len..HEADER + len + 4].try_into().unwrap());
            if crc32(&self.buf[4..HEADER + len]) != c {
                self.drop_front(1);
                continue;
            }
            let frame = Frame {
                version: self.buf[4],
                ty: self.buf[5],
                id: u16::from_be_bytes([self.buf[6], self.buf[7]]),
                payload: self.buf[HEADER..HEADER + len].to_vec(),
            };
            self.buf.drain(..HEADER + len + 4);
            return Some(frame);
        }
    }

    /// Called after a pause in the stream: a frame that started but stopped (bytes lost, a
    /// sender that went away) is given up, and the bytes after its first are searched again.
    pub fn stalled(&mut self) {
        if self.buf.starts_with(&MAGIC) {
            self.drop_front(1);
        }
    }
}

// --- payloads ---

/// Reads a payload's fields in order.
pub struct Reader<'a> {
    b: &'a [u8],
}

impl<'a> Reader<'a> {
    pub fn new(b: &'a [u8]) -> Self {
        Reader { b }
    }

    pub fn take(&mut self, n: usize) -> Result<&'a [u8], Fail> {
        if self.b.len() < n {
            return Err(BAD);
        }
        let (h, t) = self.b.split_at(n);
        self.b = t;
        Ok(h)
    }

    pub fn arr<const N: usize>(&mut self) -> Result<[u8; N], Fail> {
        Ok(self.take(N)?.try_into().unwrap())
    }

    pub fn u8(&mut self) -> Result<u8, Fail> {
        Ok(self.take(1)?[0])
    }

    pub fn u16(&mut self) -> Result<u16, Fail> {
        Ok(u16::from_be_bytes(self.arr()?))
    }

    pub fn u32(&mut self) -> Result<u32, Fail> {
        Ok(u32::from_be_bytes(self.arr()?))
    }

    pub fn u64(&mut self) -> Result<u64, Fail> {
        Ok(u64::from_be_bytes(self.arr()?))
    }

    pub fn is_empty(&self) -> bool {
        self.b.is_empty()
    }

    pub fn end(&self) -> Result<(), Fail> {
        if self.b.is_empty() { Ok(()) } else { Err(BAD) }
    }
}

const BAD: Fail = Fail::new(Code::BadPayload, "the request's fields don't parse");

/// SETUP's and RECOVER's role byte: 1, the admin device. A request without it, or with 0, is an
/// app's that wants a member's board (up to 0.2.0), which this firmware doesn't make.
fn admin_role(r: &mut Reader) -> Result<(), Fail> {
    if r.is_empty() {
        return Err(MEMBER_ROLE);
    }
    match r.u8()? {
        1 => Ok(()),
        0 => Err(MEMBER_ROLE),
        _ => Err(Fail::new(Code::BadPayload, "the role is 1 (admin device)")),
    }
}

const MEMBER_ROLE: Fail = Fail::new(Code::Refused, "this firmware makes admin devices only: the role byte must be 1");

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Request {
    Status,
    Setup { app_random: [u8; 32] },
    Recover,
    Cancel,
    AdminInfo,
    AdminSign(admin::Request),
    /// A move to new words: the request (its ask `UpdateToNewWords`) and the app's randomness.
    AdminNewWords { req: admin::Request, app_random: [u8; 32] },
    AdminFinish { number: u64, key: [u8; 32] },
    AdminAbandon { number: u64 },
    #[cfg(feature = "test-hooks")]
    TestButtons(Vec<Button>),
    #[cfg(feature = "test-hooks")]
    TestScreen,
}

pub fn parse_request(ty: u8, payload: &[u8]) -> Result<Request, Fail> {
    let mut r = Reader::new(payload);
    let req = match ty {
        ty::STATUS => Request::Status,
        ty::SETUP => {
            let app_random = r.arr()?;
            admin_role(&mut r)?;
            Request::Setup { app_random }
        }
        ty::RECOVER => {
            admin_role(&mut r)?;
            Request::Recover
        }
        ty::CANCEL => Request::Cancel,
        ty::ADMIN_INFO => Request::AdminInfo,
        ty::ADMIN_SIGN | ty::ADMIN_NEW_KEY | ty::ADMIN_NEW_WORDS => {
            let n = r.u16()? as usize;
            let b = r.take(n)?;
            let req = admin::Request::from_cbor(b).map_err(|_| Fail::new(Code::BadPayload, "the admin request doesn't parse"))?;
            // an update as the new key comes as ADMIN_NEW_KEY, an update to new words as
            // ADMIN_NEW_WORDS, each only it: an older board refuses the type as unknown
            match (ty, req.ask) {
                (ty::ADMIN_NEW_WORDS, admin::Ask::UpdateToNewWords { .. }) => Request::AdminNewWords { req, app_random: r.arr()? },
                (ty::ADMIN_NEW_WORDS, _) => return Err(Fail::new(Code::BadPayload, "ADMIN_NEW_WORDS carries an update to new words only")),
                (_, admin::Ask::UpdateToNewWords { .. }) => return Err(Fail::new(Code::BadPayload, "an update to new words comes as ADMIN_NEW_WORDS")),
                (ty::ADMIN_NEW_KEY, admin::Ask::AsNewKey { .. }) => Request::AdminSign(req),
                (ty::ADMIN_NEW_KEY, _) => return Err(Fail::new(Code::BadPayload, "ADMIN_NEW_KEY carries an update as the new key only")),
                (_, admin::Ask::AsNewKey { .. }) => return Err(Fail::new(Code::BadPayload, "an update as the new key comes as ADMIN_NEW_KEY")),
                _ => Request::AdminSign(req),
            }
        }
        ty::ADMIN_FINISH => Request::AdminFinish { number: r.u32()? as u64, key: r.arr()? },
        ty::ADMIN_ABANDON => Request::AdminAbandon { number: r.u32()? as u64 },
        #[cfg(feature = "test-hooks")]
        ty::TEST_BUTTONS => {
            let mut evs = Vec::new();
            for &b in r.take(payload.len())? {
                evs.push(match b {
                    1 => Button::Left,
                    2 => Button::Right,
                    3 => Button::Both,
                    _ => return Err(BAD),
                });
            }
            Request::TestButtons(evs)
        }
        #[cfg(feature = "test-hooks")]
        ty::TEST_SCREEN => Request::TestScreen,
        _ => return Err(Fail::new(Code::UnknownType, "unknown request type")),
    };
    r.end()?;
    Ok(req)
}

/// Builds a payload.
#[derive(Default)]
pub struct Writer(pub Vec<u8>);

impl Writer {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn u8(&mut self, v: u8) -> &mut Self {
        self.0.push(v);
        self
    }
    pub fn u16(&mut self, v: u16) -> &mut Self {
        self.0.extend_from_slice(&v.to_be_bytes());
        self
    }
    pub fn u32(&mut self, v: u32) -> &mut Self {
        self.0.extend_from_slice(&v.to_be_bytes());
        self
    }
    pub fn u64(&mut self, v: u64) -> &mut Self {
        self.0.extend_from_slice(&v.to_be_bytes());
        self
    }
    pub fn bytes(&mut self, b: &[u8]) -> &mut Self {
        self.0.extend_from_slice(b);
        self
    }
    /// A short text: its length (one byte), then its bytes (cut at 255).
    pub fn text(&mut self, s: &str) -> &mut Self {
        let b = &s.as_bytes()[..s.len().min(255)];
        self.0.push(b.len() as u8);
        self.0.extend_from_slice(b);
        self
    }
}

pub fn error_payload(f: &Fail) -> Vec<u8> {
    let mut w = Writer::new();
    w.u8(f.code as u8).text(f.text);
    w.0
}

/// The text lines of a screen, for the test hooks' answer.
pub fn screen_payload(lines: &[String]) -> Vec<u8> {
    let mut w = Writer::new();
    w.u8(lines.len() as u8);
    for l in lines {
        w.text(l);
    }
    w.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_survive_noise_and_damage() {
        let a = encode(ty::STATUS, 7, b"");
        let b = encode(ty::SETUP, 8, &[0x11; 33]);
        let mut d = Deframer::new();
        // bootloader text, half a magic, a frame, a damaged copy of it, a frame split in pieces
        d.push(b"ets Jun  8 2016 00:22:57\r\nrst:0x1 (POWERON_RESET),boot:0x13\r\n\xA5W");
        assert!(d.next_frame().is_none());
        d.push(&a);
        let f = d.next_frame().unwrap();
        assert_eq!((f.ty, f.id, f.payload.len()), (ty::STATUS, 7, 0));
        let mut bad = b.clone();
        bad[20] ^= 1;
        d.push(&bad);
        d.push(&b[..10]);
        assert!(d.next_frame().is_none());
        d.push(&b[10..]);
        let f = d.next_frame().unwrap();
        assert_eq!((f.ty, f.id), (ty::SETUP, 8));
        assert_eq!(f.payload, [0x11; 33]);
        assert!(d.next_frame().is_none());
        // a frame whose tail never came, then a good one: given up after a pause
        d.push(&a[..13]);
        assert!(d.next_frame().is_none());
        d.stalled();
        d.push(&a);
        assert_eq!(d.next_frame().unwrap().id, 7);
    }

    #[test]
    fn a_frame_inside_a_bad_one_is_found() {
        let inner = encode(ty::ADMIN_INFO, 3, b"");
        // a header claiming 40 bytes, whose payload holds a whole frame: the outer CRC fails,
        // and the reader finds the inner frame in the bytes it skipped
        let mut outer = encode(ty::ADMIN_SIGN, 9, &[0u8; 40]);
        outer[HEADER + 2..HEADER + 2 + inner.len()].copy_from_slice(&inner);
        let mut d = Deframer::new();
        d.push(&outer);
        let f = d.next_frame().unwrap();
        assert_eq!((f.ty, f.id), (ty::ADMIN_INFO, 3));
    }

    #[test]
    fn requests_parse_strictly() {
        assert_eq!(parse_request(ty::STATUS, b""), Ok(Request::Status));
        assert_eq!(parse_request(ty::STATUS, b"x").unwrap_err().code, Code::BadPayload);
        assert_eq!(parse_request(0x55, b"").unwrap_err().code, Code::UnknownType);
        // a member's board's requests (up to 0.2.0) are unknown
        for t in 0x04..=0x07 {
            assert_eq!(parse_request(t, b"").unwrap_err().code, Code::UnknownType);
        }
        // the role byte: 1, the admin device; missing or 0 is a member's board, refused
        let mut p = [7u8; 33];
        p[32] = 1;
        assert_eq!(parse_request(ty::SETUP, &p), Ok(Request::Setup { app_random: [7; 32] }));
        assert_eq!(parse_request(ty::SETUP, &[7; 32]), Err(MEMBER_ROLE));
        p[32] = 0;
        assert_eq!(parse_request(ty::SETUP, &p), Err(MEMBER_ROLE));
        p[32] = 2;
        assert_eq!(parse_request(ty::SETUP, &p).unwrap_err().code, Code::BadPayload);
        assert_eq!(parse_request(ty::SETUP, &[7; 31]).unwrap_err().code, Code::BadPayload);
        assert_eq!(parse_request(ty::RECOVER, &[1]), Ok(Request::Recover));
        assert_eq!(parse_request(ty::RECOVER, b""), Err(MEMBER_ROLE));
        assert_eq!(parse_request(ty::RECOVER, &[0]), Err(MEMBER_ROLE));
        assert!(parse_request(ty::RECOVER, &[1, 0]).is_err());
        // an admin request: its CBOR behind a length
        let req = admin::Request { owner: [3; 20], number: 4, ask: admin::Ask::Op(admin::Op::Set { slot: 1, was: admin::KeyRef::NONE, key: admin::KeyRef::f([5; 32]) }) };
        let c = req.to_cbor();
        let mut w = Writer::new();
        w.u16(c.len() as u16).bytes(&c);
        assert_eq!(parse_request(ty::ADMIN_SIGN, &w.0), Ok(Request::AdminSign(req)));
        w.0.push(0);
        assert!(parse_request(ty::ADMIN_SIGN, &w.0).is_err());
        let mut short = w.0.clone();
        short.truncate(short.len() - 2);
        assert!(parse_request(ty::ADMIN_SIGN, &short).is_err());
        let bad = admin::Request { number: 0, ..req }.to_cbor();
        let mut w = Writer::new();
        w.u16(bad.len() as u16).bytes(&bad);
        assert_eq!(parse_request(ty::ADMIN_SIGN, &w.0).unwrap_err().text, "the admin request doesn't parse");
        assert_eq!(parse_request(ty::ADMIN_INFO, b""), Ok(Request::AdminInfo));
        // an update as the new key: as ADMIN_NEW_KEY only, which takes nothing else
        let sized = |r: &admin::Request| {
            let c = r.to_cbor();
            let mut w = Writer::new();
            w.u16(c.len() as u16).bytes(&c);
            w.0
        };
        let as_new = admin::Request { owner: [3; 20], number: 4, ask: admin::Ask::AsNewKey { reset: true } };
        assert_eq!(parse_request(ty::ADMIN_NEW_KEY, &sized(&as_new)), Ok(Request::AdminSign(as_new)));
        assert_eq!(parse_request(ty::ADMIN_SIGN, &sized(&as_new)).unwrap_err().code, Code::BadPayload);
        assert_eq!(parse_request(ty::ADMIN_NEW_KEY, &sized(&req)).unwrap_err().code, Code::BadPayload);
    }

    /// Without the test hooks, their message types are unknown: the release image can't take
    /// simulated buttons.
    #[cfg(not(feature = "test-hooks"))]
    #[test]
    fn no_test_hooks_without_the_feature() {
        assert_eq!(parse_request(0x70, &[3]).unwrap_err().code, Code::UnknownType);
        assert_eq!(parse_request(0x71, b"").unwrap_err().code, Code::UnknownType);
    }
}
