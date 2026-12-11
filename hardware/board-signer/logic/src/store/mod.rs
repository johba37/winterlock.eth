//! What the board keeps in its flash partition, as records in an append-only log ([`log`]):
//!
//! ```text
//!   FORMAT   "WLBS", format 1, partition size        always the first record, at offset 0
//!   SEED     the seed (16 bytes), how it came (setup,  in the first 4 KB sector, erased first
//!            recovery)
//!   KEY      the admin key and its 1,024 kept nodes, so the key's derivation happens once
//!   PIN      a 32-byte salt, the PIN's check value
//!   READY    the owner address                         setup is complete
//!   PIN_TRY  a PIN was entered (written before it is checked)
//!   PIN_OK   the PIN was right: the tries start again
//!   ADMIN    the admin key signs an operation: its number and digest
//!   ADOPT    the board becomes another owner's admin key: that owner, the update's number
//!   PENDING  new words the board made: their seed, the key and its 1,024 kept nodes
//!   MOVE     a move to new words: the update's number, its digest, the new words' key
//!   ABANDON  the move is abandoned
//!   SWITCH   the move is done: the board signs with the last PENDING's seed and key from here
//!            on; the owner that key makes (for the unlock's check, as READY's owner before)
//!   WIPE     the board is being erased
//! ```
//!
//! At start the log is read once. Records before READY must be exactly FORMAT, SEED, KEY, PIN,
//! READY, one after the other; anything else there means a setup that didn't finish, and the board
//! erases itself. After READY, a torn record (a power cut while it was written) is skipped: only the
//! last write before a cut can be torn, and nothing that depends on a record is done until the
//! record has been written and read back.
//!
//! **The admin records** (ADMIN, ADOPT, PENDING, MOVE, ABANDON, SWITCH) are the admin device's log, and the device's
//! rules are a state machine over them (`winterlock_device::admin`; formal/device proves things
//! about them): its state starts at READY (the key, READY's owner), and every admin record is read
//! into it in order (`read`). A record the rules refuse isn't one the board wrote: the board is
//! damaged and signs nothing. The board writes a record only when the rules name it (`decide`), and
//! only reads it in once it is written and read back ([`Store::record_admin`];
//! [`Store::record_pending`] and [`Store::record_switch`] for the two that carry more). What the rules
//! keep: one digest per number and key, and one owner per log, the owner of the ADOPT record if
//! there is one, else READY's. The adoption leaves READY's owner as it is, which the unlock checks
//! against the key. A move needs the new words' record before it (PENDING: their seed, key and kept
//! nodes); the switch (SWITCH: the new key's own owner) makes them the board's seed and key.
//!
//! **A member's board** (firmware up to 0.2.0) has the same first records, with a 32-byte seed and
//! the member key in KEY's place, then key trees (TREE 0x20), certificate records (CERT 0x21) and key
//! uses (USE 0x22). Such a board is read as far as its identity, and is damaged for this firmware
//! ([`crate::board::EARLIER_MEMBER`]): it signs nothing until it is erased; its later records aren't read.

pub mod log;

use alloc::vec;
use alloc::vec::Vec;
use core::cell::RefCell;

use embedded_storage::nor_flash::NorFlash;
use winterlock_core::admin::device::{self as machine, Damage, Record, State};
use winterlock_core::leansphincs;

use self::log::{Found, Log, LogError, record_size};
use crate::board::{EARLIER_MEMBER, PIN_TRIES};

pub mod rec {
    pub const FORMAT: u8 = 0x01;
    pub const SEED: u8 = 0x02;
    /// The board's stateless key and its kept nodes (MEMBER on a member's board, up to 0.2.0).
    pub const KEY: u8 = 0x03;
    pub const PIN: u8 = 0x04;
    pub const READY: u8 = 0x05;
    pub const PIN_TRY: u8 = 0x10;
    pub const PIN_OK: u8 = 0x11;
    // 0x20, 0x21 and 0x22 were a member's board's key trees, certificates and key uses (up to 0.2.0)
    pub const ADMIN: u8 = 0x23;
    pub const ADOPT: u8 = 0x24;
    pub const MOVE: u8 = 0x25;
    pub const ABANDON: u8 = 0x26;
    pub const PENDING: u8 = 0x27;
    pub const SWITCH: u8 = 0x28;
    pub const WIPE: u8 = 0x30;
}

pub const FORMAT_MAGIC: [u8; 4] = *b"WLBS";
pub const FORMAT_VERSION: u16 = 1;
/// Room kept for PIN tries once the log is otherwise full: 341 unlocks of a try and a right PIN.
pub const UNLOCK_RESERVE: u32 = 8 * 1024;
const ADMIN_LEN: usize = 8 + 32;
const ADOPT_LEN: usize = 20 + 8;
const MOVE_LEN: usize = 8 + 32 + 32;
/// PENDING: the new words' seed, their key, its kept nodes.
const PENDING_LEN: usize = SEED_LEN + 32 + KEY_NODES_LEN;
/// SWITCH: the owner the new key makes.
const SWITCH_LEN: usize = 20;
/// The kept nodes' bytes in a KEY record, after the key's 32.
const KEY_NODES_LEN: usize = 16 * crate::keys::KEY_NODES;
/// An admin device's seed: 16 bytes.
pub const SEED_LEN: usize = 16;
/// A member's board's seed (up to 0.2.0): 32 bytes.
const MEMBER_SEED_LEN: usize = 32;

/// What a board was set up as, by the length of its seed: AdminOwner's admin device (12 words),
/// or, up to firmware 0.2.0, a member's signer for the combined owner (24 words), which this
/// firmware doesn't use.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Role {
    Member = 0,
    Admin = 1,
}

/// How the seed came to the board.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum How {
    Setup = 0,
    Recovered = 1,
    /// New words the board made for a move of the admin key to them (PENDING, then SWITCH).
    Moved = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StoreError {
    Flash,
    /// No room left (the WIPE record's room is always kept).
    Full,
    /// A record didn't read back as written.
    NotDurable,
    /// The storage holds something the board can't read.
    Damaged,
    /// A write failed since the board started: nothing more is written until it restarts.
    Stopped,
    /// Not in a state that allows it (no seed, already set up).
    State,
}

impl From<LogError> for StoreError {
    fn from(e: LogError) -> Self {
        match e {
            LogError::Flash => StoreError::Flash,
            LogError::Full => StoreError::Full,
            LogError::ReadBack => StoreError::NotDurable,
            LogError::Stopped => StoreError::Stopped,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    /// No seed: set up or recover.
    Blank,
    /// Set up: the PIN unlocks it.
    Ready,
    /// The log can't be read as the board wrote it: it signs nothing until erased.
    Damaged(&'static str),
}

/// What happened when the store was opened.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Opened {
    /// The partition was empty and is now formatted.
    Formatted,
    /// It held a board's records as they should be.
    Read,
    /// It was erased: a setup that didn't finish, an erase that was cut short (also after its
    /// first sector, which leaves the first header blank), or three wrong PINs that were counted
    /// before the erase.
    Wiped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Identity {
    /// The board's stateless key: the admin key (a member's board's member key).
    pub key: [u8; 32],
    pub owner: [u8; 20],
    pub how: How,
    pub role: Role,
}

struct Reading {
    next: u8,
    next_at: u32,
    seed_at: Option<u32>,
    how: How,
    role: Role,
    key: Option<(u32, [u8; 32])>,
    pin: Option<([u8; 32], [u8; 32])>,
    owner: Option<[u8; 20]>,
    ready: bool,
    broken: bool,
    wipe: bool,
    damaged: Option<&'static str>,
    tries: u8,
    /// The admin device's state, from READY on.
    admin: Option<State>,
    /// The last PENDING the rules read: where its seed and key are, and the key.
    pending: Option<Fresh>,
}

/// The new words' seed, their key and its kept nodes, as [`Store::fresh_seed`] reads them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FreshWords {
    pub seed: [u8; SEED_LEN],
    pub key: [u8; 32],
    pub nodes: Vec<leansphincs::Node>,
}

/// New words in the log (PENDING): where their seed and key (with its kept nodes) are, and the key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Fresh {
    seed_at: u32,
    key_at: u32,
    key: [u8; 32],
}

fn be64(b: &[u8]) -> u64 {
    u64::from_be_bytes(b[..8].try_into().unwrap())
}

impl Reading {
    fn visit(&mut self, f: Found, h: &[u8]) {
        let len = f.len as usize;
        if !self.ready {
            if f.ty == rec::WIPE {
                self.wipe = true;
            }
            let ok_len = match f.ty {
                rec::FORMAT => len == 10 && h[..4] == FORMAT_MAGIC && u16::from_be_bytes([h[4], h[5]]) == FORMAT_VERSION,
                rec::SEED => (len == SEED_LEN + 1 || len == MEMBER_SEED_LEN + 1) && h[len - 1] <= 1,
                rec::KEY => len == 32 + KEY_NODES_LEN,
                rec::PIN => len == 64,
                rec::READY => len == 20,
                _ => false,
            };
            if f.ty != self.next || f.offset != self.next_at || !ok_len {
                self.broken = true;
                return;
            }
            self.next_at = f.offset + record_size(f.len);
            match f.ty {
                rec::FORMAT => self.next = rec::SEED,
                rec::SEED => {
                    self.seed_at = Some(f.payload());
                    self.how = if h[len - 1] == 1 { How::Recovered } else { How::Setup };
                    self.role = if len == SEED_LEN + 1 { Role::Admin } else { Role::Member };
                    self.next = rec::KEY;
                }
                rec::KEY => {
                    self.key = Some((f.payload(), h[..32].try_into().unwrap()));
                    self.next = rec::PIN;
                }
                rec::PIN => {
                    self.pin = Some((h[..32].try_into().unwrap(), h[32..64].try_into().unwrap()));
                    self.next = rec::READY;
                }
                _ => {
                    let owner: [u8; 20] = h[..20].try_into().unwrap();
                    self.owner = Some(owner);
                    self.admin = self.key.map(|(_, key)| State::new(key, owner));
                    self.ready = true;
                    self.next = 0;
                }
            }
            return;
        }
        let bad = |s: &mut Self, why: &'static str| {
            s.damaged.get_or_insert(why);
        };
        match f.ty {
            rec::PIN_TRY if len == 0 => self.tries = self.tries.saturating_add(1),
            rec::PIN_OK if len == 0 => self.tries = 0,
            rec::WIPE if len == 0 => self.wipe = true,
            // a member's board (up to 0.2.0): its trees, certificates and key uses aren't read; it
            // signs nothing
            _ if self.role == Role::Member => {}
            // once damaged, the rest of the log isn't read
            _ if self.damaged.is_some() => {}
            ty => {
                let Some(r) = decode(ty, len, h) else { return bad(self, "a record the board doesn't know") };
                let Some(state) = self.admin.as_mut() else { unreachable!("READY starts the state") };
                if let Err(d) = machine::read(state, &r) {
                    return bad(self, damage_text(d));
                }
                match r {
                    Record::Pending { key } => {
                        let seed_at = f.payload();
                        self.pending = Some(Fresh { seed_at, key_at: seed_at + SEED_LEN as u32, key });
                    }
                    // the rules switched to the pending move's key, which is the last PENDING's
                    // (formal/device: pending_fresh): its seed and key are the board's from here on
                    Record::Switch => match self.pending.take() {
                        Some(p) if p.key == state.key => {
                            self.seed_at = Some(p.seed_at);
                            self.key = Some((p.key_at, p.key));
                            self.owner = Some(h[..20].try_into().unwrap());
                            self.how = How::Moved;
                        }
                        _ => bad(self, "a switch to a key whose new words aren't in the log"),
                    },
                    _ => {}
                }
            }
        }
    }
}

/// An admin record from its type, its payload's length and the payload's first bytes (up to
/// [`log::HEAD`], which every admin record's fields fit); None for any other.
fn decode(ty: u8, len: usize, h: &[u8]) -> Option<Record> {
    let b32 = |b: &[u8]| -> [u8; 32] { b.try_into().unwrap() };
    Some(match (ty, len) {
        (rec::ADMIN, ADMIN_LEN) => Record::Op { number: be64(h), digest: b32(&h[8..40]) },
        (rec::ADOPT, ADOPT_LEN) => Record::Adopt { owner: h[..20].try_into().unwrap(), number: be64(&h[20..28]) },
        (rec::MOVE, MOVE_LEN) => Record::Move { number: be64(h), digest: b32(&h[8..40]), key: b32(&h[40..72]) },
        (rec::ABANDON, 0) => Record::Abandon,
        (rec::PENDING, PENDING_LEN) => Record::Pending { key: b32(&h[SEED_LEN..SEED_LEN + 32]) },
        (rec::SWITCH, SWITCH_LEN) => Record::Switch,
        _ => return None,
    })
}

/// An admin record's type and payload; None for new words and a switch, whose records carry
/// more than the rules read (a seed, an owner): [`Store::record_pending`], [`Store::record_switch`].
fn encode(r: &Record) -> Option<(u8, Vec<u8>)> {
    Some(match r {
        Record::Op { number, digest } => (rec::ADMIN, [&number.to_be_bytes()[..], digest].concat()),
        Record::Adopt { owner, number } => (rec::ADOPT, [&owner[..], &number.to_be_bytes()].concat()),
        Record::Move { number, digest, key } => (rec::MOVE, [&number.to_be_bytes()[..], digest, key].concat()),
        Record::Abandon => (rec::ABANDON, Vec::new()),
        Record::Pending { .. } | Record::Switch => return None,
    })
}

/// Why a log's admin records aren't the board's.
fn damage_text(d: Damage) -> &'static str {
    match d {
        Damage::NumberTwice => "an admin operation's number recorded twice",
        Damage::AdoptedTwice => "another owner adopted twice",
        Damage::AdoptedLate => "another owner adopted after operations for the board's own",
        Damage::WhileMoving => "an operation recorded while a move was pending",
        Damage::MoveTwice => "a move recorded while another was pending",
        Damage::NothingToAbandon => "a move abandoned that wasn't pending",
        Damage::KeyTwice => "a move to a key used before",
        Damage::NotFresh => "a move to a key that isn't the new words'",
        Damage::NothingToSwitch => "a switch with no move pending",
    }
}

/// The board's storage: the log, and what it says, read once at start.
pub struct Store<F> {
    log: RefCell<Log<F>>,
    phase: Phase,
    seed_at: Option<u32>,
    identity: Option<Identity>,
    key_at: Option<u32>,
    pin: Option<([u8; 32], [u8; 32])>,
    tries: u8,
    /// The admin device's state: its log read in (once set up).
    admin: Option<State>,
    /// The last new words recorded (PENDING), until a switch makes them the board's.
    pending: Option<Fresh>,
}

impl<F: NorFlash> Store<F> {
    /// Reads the partition and acts on what it finds: formats an empty one, finishes an erase
    /// that was cut short, erases a setup that didn't finish or three wrong PINs.
    pub fn open(flash: F) -> Result<(Store<F>, Opened), StoreError> {
        let mut log = Log::new(flash);
        let mut r = Reading {
            next: rec::FORMAT,
            next_at: 0,
            seed_at: None,
            how: How::Setup,
            role: Role::Admin,
            key: None,
            pin: None,
            owner: None,
            ready: false,
            broken: false,
            wipe: false,
            damaged: None,
            tries: 0,
            admin: None,
            pending: None,
        };
        let scanned = log.scan(|f, h| r.visit(f, h))?;
        let mut store = Store {
            log: RefCell::new(log),
            phase: Phase::Blank,
            seed_at: None,
            identity: None,
            key_at: None,
            pin: None,
            tries: 0,
            admin: None,
            pending: None,
        };
        let empty = scanned.records == 0 && scanned.skipped == 0 && store.log.borrow().end() == 0;
        if empty {
            // The first header is blank. If anything further on isn't, an erase was cut short after
            // its first sector, and the scan never reached its WIPE record: finish the erase, so
            // that nothing of the earlier log stays in the flash.
            if !store.log.get_mut().all_blank()? {
                store.wipe_now()?;
                return Ok((store, Opened::Wiped));
            }
            store.format()?;
            return Ok((store, Opened::Formatted));
        }
        let blank = r.next == rec::SEED && !r.broken && scanned.records == 1 && scanned.skipped == 0;
        if blank {
            return Ok((store, Opened::Read));
        }
        if r.wipe || !r.ready || r.tries >= PIN_TRIES {
            store.wipe_now()?;
            return Ok((store, Opened::Wiped));
        }
        let (Some(seed_at), Some((key_at, key)), Some(owner)) = (r.seed_at, r.key, r.owner) else {
            unreachable!("ready means the prefix is complete")
        };
        store.seed_at = Some(seed_at);
        store.key_at = Some(key_at);
        store.identity = Some(Identity { key, owner, how: r.how, role: r.role });
        store.pin = r.pin;
        store.tries = r.tries;
        store.admin = r.admin;
        store.pending = r.pending;
        store.phase = match (r.role, r.damaged) {
            (Role::Member, _) => Phase::Damaged(EARLIER_MEMBER),
            (Role::Admin, Some(why)) => Phase::Damaged(why),
            (Role::Admin, None) => Phase::Ready,
        };
        Ok((store, Opened::Read))
    }

    fn format(&mut self) -> Result<(), StoreError> {
        let size = self.log.borrow().size();
        let mut p = [0u8; 10];
        p[..4].copy_from_slice(&FORMAT_MAGIC);
        p[4..6].copy_from_slice(&FORMAT_VERSION.to_be_bytes());
        p[6..].copy_from_slice(&size.to_be_bytes());
        self.log.get_mut().append(rec::FORMAT, &[&p])?;
        Ok(())
    }

    fn reset(&mut self) {
        self.phase = Phase::Blank;
        self.seed_at = None;
        self.identity = None;
        self.key_at = None;
        self.pin = None;
        self.tries = 0;
        self.admin = None;
        self.pending = None;
    }

    fn wipe_now(&mut self) -> Result<(), StoreError> {
        self.reset();
        self.log.get_mut().wipe()?;
        self.format()
    }

    /// Erases the seed and the key log: a WIPE record first (so an erase cut short is finished at
    /// the next start), then the partition, starting with the sector that holds the seed.
    pub fn wipe(&mut self) -> Result<(), StoreError> {
        // the room for this record is always kept; a failure here still erases
        let _ = self.log.get_mut().append(rec::WIPE, &[]);
        self.wipe_now()
    }

    /// Appends a record. The last bytes of the partition are kept: the WIPE record's room for
    /// everything, and [`UNLOCK_RESERVE`] more for everything but PIN tries, so a full board can
    /// still be unlocked and erased.
    fn append(&mut self, ty: u8, parts: &[&[u8]]) -> Result<u32, StoreError> {
        let len: usize = parts.iter().map(|p| p.len()).sum();
        let log = self.log.get_mut();
        let keep = match ty {
            rec::WIPE => 0,
            rec::PIN_TRY | rec::PIN_OK => record_size(0),
            _ => record_size(0) + UNLOCK_RESERVE,
        };
        if log.end() + record_size(len as u32) + keep > log.size() {
            return Err(StoreError::Full);
        }
        Ok(log.append(ty, parts)?)
    }

    pub fn phase(&self) -> Phase {
        self.phase
    }

    /// A set-up board whose owner turns out wrong at unlock (an earlier AdminOwner's): it signs
    /// nothing until it is erased. Not written to flash; the next unlock finds it again.
    pub fn mark_damaged(&mut self, why: &'static str) {
        if self.phase == Phase::Ready {
            self.phase = Phase::Damaged(why);
        }
    }

    pub fn identity(&self) -> Option<&Identity> {
        self.identity.as_ref()
    }

    /// Wrong PINs in a row so far.
    pub fn tries(&self) -> u8 {
        self.tries
    }

    /// The admin device's state (once set up): its log as the rules read it.
    pub fn admin(&self) -> Option<&State> {
        self.admin.as_ref()
    }

    /// The admin operations signed: (number, digest), in the order recorded.
    pub fn admin_ops(&self) -> &[(u64, [u8; 32])] {
        self.admin.as_ref().map_or(&[], |s| &s.ops)
    }

    /// The digest the admin key signed under `number`, if it signed one.
    pub fn admin_op(&self, number: u64) -> Option<[u8; 32]> {
        machine::signed(self.admin_ops(), number)
    }

    /// The owner the board adopted and the number of the update that makes its key that owner's
    /// admin key, once recorded.
    pub fn adopted(&self) -> Option<([u8; 20], u64)> {
        self.admin.as_ref().and_then(|s| s.adopted.map(|n| (s.owner, n)))
    }

    /// The owner the log's records are for: the adopted one, else the one the board's key makes.
    pub fn log_owner(&self) -> Option<[u8; 20]> {
        self.admin.as_ref().map(|s| s.owner)
    }

    /// Writes an admin record the rules named (`decide`'s `Write`), and reads it into the state
    /// once it is written and read back. A record the rules would refuse isn't written.
    pub fn record_admin(&mut self, r: &Record) -> Result<(), StoreError> {
        self.ready()?;
        let Some(state) = self.admin.as_ref() else { return Err(StoreError::State) };
        let Some((ty, p)) = encode(r) else { return Err(StoreError::State) };
        let mut next = state.clone();
        machine::read(&mut next, r).map_err(|_| StoreError::State)?;
        self.append(ty, &[&p])?;
        self.admin = Some(next);
        Ok(())
    }

    /// Records new words the board made (PENDING: their seed, key and kept nodes), once the rules
    /// name it (`decide(NewWords)`'s `Write`), and reads it in once written and read back. From then
    /// on a move to that key can be recorded and signed with [`Store::fresh_seed`].
    pub fn record_pending(&mut self, seed: &[u8; SEED_LEN], key: &[u8; 32], nodes: &[leansphincs::Node]) -> Result<(), StoreError> {
        self.ready()?;
        if nodes.len() * 16 != KEY_NODES_LEN {
            return Err(StoreError::State);
        }
        let Some(state) = self.admin.as_ref() else { return Err(StoreError::State) };
        let mut next = state.clone();
        machine::read(&mut next, &Record::Pending { key: *key }).map_err(|_| StoreError::State)?;
        let at = self.append(rec::PENDING, &[seed, key, nodes.as_flattened()])? + log::HEADER;
        self.pending = Some(Fresh { seed_at: at, key_at: at + SEED_LEN as u32, key: *key });
        self.admin = Some(next);
        Ok(())
    }

    /// Records the switch to the pending move's key (`decide(Finish)`'s `Write`), whose own owner
    /// is `own_owner`: from here on the board's seed, key and identity are the last PENDING's.
    pub fn record_switch(&mut self, own_owner: &[u8; 20]) -> Result<(), StoreError> {
        self.ready()?;
        let (Some(state), Some(p)) = (self.admin.as_ref(), self.pending) else { return Err(StoreError::State) };
        let mut next = state.clone();
        machine::read(&mut next, &Record::Switch).map_err(|_| StoreError::State)?;
        if next.key != p.key {
            return Err(StoreError::State);
        }
        self.append(rec::SWITCH, &[own_owner])?;
        self.seed_at = Some(p.seed_at);
        self.key_at = Some(p.key_at);
        self.identity = Some(Identity { key: p.key, owner: *own_owner, how: How::Moved, role: Role::Admin });
        self.pending = None;
        self.admin = Some(next);
        Ok(())
    }

    /// The new words' seed and the key's kept nodes, while the rules hold them as fresh (a PENDING
    /// read in, no switch or abandon since): to sign a move's second half.
    pub fn fresh_seed(&self) -> Result<FreshWords, StoreError> {
        let (Some(state), Some(p)) = (self.admin.as_ref(), self.pending) else { return Err(StoreError::State) };
        if state.fresh != Some(p.key) {
            return Err(StoreError::State);
        }
        let mut s = [0u8; SEED_LEN];
        let mut v = vec![[0u8; 16]; KEY_NODES_LEN / 16];
        let mut log = self.log.borrow_mut();
        log.read(p.seed_at, &mut s)?;
        log.read(p.key_at + 32, v.as_flattened_mut())?;
        Ok(FreshWords { seed: s, key: p.key, nodes: v })
    }

    pub fn with_flash<R>(&self, f: impl FnOnce(&F) -> R) -> R {
        f(&self.log.borrow().flash)
    }

    /// (bytes in use, partition size)
    pub fn usage(&self) -> (u32, u32) {
        let l = self.log.borrow();
        (l.end(), l.size())
    }

    /// Whether a write failed since the board started: then nothing more is written until it restarts.
    pub fn stopped(&self) -> bool {
        self.log.borrow().stopped()
    }

    /// Writes a new admin device's records: the seed, the admin key and its kept nodes, the PIN,
    /// then READY. Only on a blank board. If any write fails, the board erases what it wrote.
    #[allow(clippy::too_many_arguments)]
    pub fn setup(&mut self, seed: &[u8; SEED_LEN], how: How, key: &[u8; 32], nodes: &[leansphincs::Node], pin_salt: &[u8; 32], pin_check: &[u8; 32], owner: &[u8; 20]) -> Result<(), StoreError> {
        if self.phase != Phase::Blank || nodes.len() * 16 != KEY_NODES_LEN {
            return Err(StoreError::State);
        }
        let nodes_bytes: &[u8] = nodes.as_flattened();
        let r = (|| -> Result<(u32, u32), StoreError> {
            let s = self.append(rec::SEED, &[seed, &[how as u8]])?;
            let k = self.append(rec::KEY, &[key, nodes_bytes])?;
            self.append(rec::PIN, &[pin_salt, pin_check])?;
            self.append(rec::READY, &[owner])?;
            Ok((s, k))
        })();
        match r {
            Ok((s, k)) => {
                self.seed_at = Some(s + log::HEADER);
                self.key_at = Some(k + log::HEADER);
                self.identity = Some(Identity { key: *key, owner: *owner, how, role: Role::Admin });
                self.pin = Some((*pin_salt, *pin_check));
                self.tries = 0;
                self.admin = Some(State::new(*key, *owner));
                self.phase = Phase::Ready;
                Ok(())
            }
            Err(e) => {
                let _ = self.wipe_now();
                Err(e)
            }
        }
    }

    /// The PIN's salt and check value.
    pub fn pin(&self) -> Option<&([u8; 32], [u8; 32])> {
        self.pin.as_ref()
    }

    /// Counts a PIN try, durably, before the PIN is checked. Returns the tries in a row.
    pub fn pin_try(&mut self) -> Result<u8, StoreError> {
        self.ready()?;
        self.append(rec::PIN_TRY, &[])?;
        self.tries = self.tries.saturating_add(1);
        Ok(self.tries)
    }

    /// The PIN was right: the count starts again.
    pub fn pin_ok(&mut self) -> Result<(), StoreError> {
        self.ready()?;
        if self.tries > 0 {
            self.append(rec::PIN_OK, &[])?;
            self.tries = 0;
        }
        Ok(())
    }

    fn ready(&self) -> Result<(), StoreError> {
        match self.phase {
            Phase::Ready => Ok(()),
            Phase::Damaged(_) => Err(StoreError::Damaged),
            Phase::Blank => Err(StoreError::State),
        }
    }

    /// The admin device's seed.
    pub fn seed(&self) -> Result<[u8; SEED_LEN], StoreError> {
        let at = self.seed_at.ok_or(StoreError::State)?;
        if self.identity.ok_or(StoreError::State)?.role != Role::Admin {
            return Err(StoreError::State);
        }
        let mut s = [0u8; SEED_LEN];
        self.log.borrow_mut().read(at, &mut s)?;
        Ok(s)
    }

    /// The admin key's kept nodes.
    pub fn key_nodes(&self) -> Result<Vec<leansphincs::Node>, StoreError> {
        let at = self.key_at.ok_or(StoreError::State)?;
        let mut v = vec![[0u8; 16]; KEY_NODES_LEN / 16];
        self.log.borrow_mut().read(at + 32, v.as_flattened_mut())?;
        Ok(v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sim::SimFlash;

    fn op(number: u64, digest: [u8; 32]) -> Record {
        Record::Op { number, digest }
    }

    fn adopt(owner: [u8; 20], number: u64) -> Record {
        Record::Adopt { owner, number }
    }

    /// A full log refuses admin operations, but still counts PIN tries and erases.
    #[test]
    fn a_full_board_still_unlocks_and_erases() {
        // 8 sectors: room for a setup and a few thousand operations
        let (mut st, opened) = Store::open(SimFlash::new(8)).unwrap();
        assert_eq!(opened, Opened::Formatted);
        let nodes = vec![[7u8; 16]; 1024];
        st.setup(&[1; SEED_LEN], How::Setup, &[2; 32], &nodes, &[3; 32], &[4; 32], &[5; 20]).unwrap();
        // admin operations until full
        let mut n = 0u64;
        loop {
            match st.record_admin(&op(n + 1, [n as u8; 32])) {
                Ok(()) => n += 1,
                Err(e) => {
                    assert_eq!(e, StoreError::Full);
                    break;
                }
            }
        }
        assert!(n > 0);
        // PIN tries still go in: hundreds of unlocks
        for _ in 0..300 {
            st.pin_try().unwrap();
            st.pin_ok().unwrap();
        }
        st.wipe().unwrap();
        assert_eq!(st.phase(), Phase::Blank);
        let (st, _) = Store::open(st.log.into_inner().flash).unwrap();
        assert_eq!(st.phase(), Phase::Blank);
    }

    /// An erase cut short after its first sector leaves the first header blank and the rest of the
    /// log in place (#19). The next start finishes the erase instead of formatting over it.
    #[test]
    fn an_erase_cut_after_its_first_sector_is_finished() {
        let (mut st, _) = Store::open(SimFlash::new(8)).unwrap();
        let nodes = vec![[7u8; 16]; 1024];
        st.setup(&[1; SEED_LEN], How::Setup, &[2; 32], &nodes, &[3; 32], &[4; 32], &[5; 20]).unwrap();
        st.record_admin(&op(1, [9; 32])).unwrap();
        // the erase as `wipe` does it, cut after the first sector: the WIPE record, then sector 0
        st.log.get_mut().append(rec::WIPE, &[]).unwrap();
        let mut flash = st.log.into_inner().flash;
        flash.mem[..log::SECTOR as usize].fill(0xFF);
        assert!(flash.mem.windows(20).any(|w| w == [5; 20]), "the owner is still in the flash");
        let (st, opened) = Store::open(flash).unwrap();
        assert_eq!(opened, Opened::Wiped);
        assert_eq!(st.phase(), Phase::Blank);
        let mem = &st.log.into_inner().flash.mem;
        let format = log::record_size(10) as usize;
        assert!(mem[format..].iter().all(|&b| b == 0xFF), "nothing of the earlier log is left");
    }

    /// One owner per log: the adoption comes first, once; a log that says otherwise isn't one the
    /// board wrote. An erase takes the adoption with the log.
    #[test]
    fn an_adoption_comes_first_and_once() {
        let nodes = vec![[7u8; 16]; 1024];
        let fresh = || {
            let (mut st, _) = Store::open(SimFlash::new(8)).unwrap();
            st.setup(&[1; SEED_LEN], How::Setup, &[2; 32], &nodes, &[3; 32], &[4; 32], &[5; 20]).unwrap();
            st
        };
        let reopen = |st: Store<SimFlash>| Store::open(st.log.into_inner().flash.reboot()).unwrap().0;
        // adopted, then that owner's numbers: read back as written
        let mut st = fresh();
        assert_eq!(st.log_owner(), Some([5; 20]));
        st.record_admin(&adopt([9; 20], 4)).unwrap();
        st.record_admin(&op(4, [1; 32])).unwrap();
        assert_eq!(st.record_admin(&adopt([8; 20], 5)), Err(StoreError::State));
        let mut st = reopen(st);
        assert_eq!((st.phase(), st.adopted(), st.log_owner(), st.admin_ops().len()), (Phase::Ready, Some(([9; 20], 4)), Some([9; 20]), 1));
        assert_eq!(st.identity().unwrap().owner, [5; 20], "the stored owner stays the key's");
        st.wipe().unwrap();
        assert_eq!((st.adopted(), st.log_owner()), (None, None));
        // no adoption once a number is recorded
        let mut st = fresh();
        st.record_admin(&op(1, [1; 32])).unwrap();
        assert_eq!(st.record_admin(&adopt([9; 20], 2)), Err(StoreError::State));
        // logs the board doesn't write: an adoption after a number, or two adoptions
        st.append(rec::ADOPT, &[&[9; 20], &2u64.to_be_bytes()]).unwrap();
        assert!(matches!(reopen(st).phase(), Phase::Damaged(_)));
        let mut st = fresh();
        st.record_admin(&adopt([9; 20], 4)).unwrap();
        st.append(rec::ADOPT, &[&[8; 20], &5u64.to_be_bytes()]).unwrap();
        assert!(matches!(reopen(st).phase(), Phase::Damaged(_)));
    }

    /// The admin records are read through the rules: a move with no new words before it isn't one
    /// the board wrote, and damages it; the board reads no further admin records then. New words,
    /// a move to them and the switch: the board's seed, key and owner are the new words' after it.
    #[test]
    fn new_words_a_move_and_the_switch() {
        let nodes = vec![[7u8; 16]; 1024];
        let new_nodes = vec![[9u8; 16]; 1024];
        let (old, new, owner, own) = ([2; 32], [8; 32], [5; 20], [6; 20]);
        let reopen = |st: Store<SimFlash>| Store::open(st.log.into_inner().flash.reboot()).unwrap().0;
        let fresh = || {
            let (mut st, _) = Store::open(SimFlash::new(16)).unwrap();
            st.setup(&[1; SEED_LEN], How::Setup, &old, &nodes, &[3; 32], &[4; 32], &owner).unwrap();
            st.record_admin(&op(1, [1; 32])).unwrap();
            st
        };
        let mv = Record::Move { number: 2, digest: [6; 32], key: new };

        // new words, then the move to them: the new seed is there to sign the second half, also after a restart
        let mut st = fresh();
        assert_eq!(st.fresh_seed(), Err(StoreError::State), "no new words yet");
        assert_eq!(st.record_pending(&[0x11; SEED_LEN], &old, &new_nodes), Err(StoreError::State), "the board's own key");
        st.record_pending(&[0x11; SEED_LEN], &new, &new_nodes).unwrap();
        assert_eq!(st.record_switch(&own), Err(StoreError::State), "no move yet");
        st.record_admin(&mv).unwrap();
        let mut st = reopen(st);
        assert_eq!(st.phase(), Phase::Ready);
        assert_eq!(st.fresh_seed(), Ok(FreshWords { seed: [0x11; SEED_LEN], key: new, nodes: new_nodes.clone() }));
        assert_eq!(st.identity().unwrap().key, old);

        // the switch: the board's seed, key and identity are the new words' from here on, also after a restart
        st.record_switch(&own).unwrap();
        let check = |st: &Store<SimFlash>| {
            let id = st.identity().unwrap();
            assert_eq!((id.key, id.owner, id.how), (new, own, How::Moved));
            assert_eq!(st.seed(), Ok([0x11; SEED_LEN]));
            assert_eq!(st.key_nodes(), Ok(new_nodes.clone()));
            let a = st.admin().unwrap();
            assert_eq!((a.key, a.owner, a.adopted, a.ops.clone()), (new, owner, Some(2), vec![(2, [6; 32])]));
            assert_eq!(a.moved, vec![new, old]);
            assert_eq!(st.fresh_seed(), Err(StoreError::State), "nothing fresh after the switch");
        };
        check(&st);
        let mut st = reopen(st);
        assert_eq!(st.phase(), Phase::Ready);
        check(&st);
        st.record_admin(&op(3, [3; 32])).unwrap();
        assert_eq!(reopen(st).admin_ops(), &[(2, [6; 32]), (3, [3; 32])]);

        // abandoned: the board keeps its key, the number stays used, the new seed is never used
        let mut st = fresh();
        st.record_pending(&[0x11; SEED_LEN], &new, &new_nodes).unwrap();
        st.record_admin(&mv).unwrap();
        st.record_admin(&Record::Abandon).unwrap();
        assert_eq!(st.fresh_seed(), Err(StoreError::State));
        assert_eq!(st.record_switch(&own), Err(StoreError::State), "nothing to switch to");
        let st = reopen(st);
        assert_eq!((st.phase(), st.identity().unwrap().key, st.admin_op(2)), (Phase::Ready, old, Some([6; 32])));
        assert_eq!(st.seed(), Ok([1; SEED_LEN]));

        // written by something else: a switch with no move pending
        let mut st = fresh();
        st.append(rec::SWITCH, &[&own]).unwrap();
        assert_eq!(reopen(st).phase(), Phase::Damaged("a switch with no move pending"));
    }

    #[test]
    fn admin_records_go_through_the_rules() {
        let nodes = vec![[7u8; 16]; 1024];
        let fresh = || {
            let (mut st, _) = Store::open(SimFlash::new(8)).unwrap();
            st.setup(&[1; SEED_LEN], How::Setup, &[2; 32], &nodes, &[3; 32], &[4; 32], &[5; 20]).unwrap();
            st
        };
        let reopen = |st: Store<SimFlash>| Store::open(st.log.into_inner().flash.reboot()).unwrap().0;
        let mv = Record::Move { number: 2, digest: [6; 32], key: [8; 32] };
        let mut st = fresh();
        st.record_admin(&op(1, [1; 32])).unwrap();
        assert_eq!(st.record_admin(&mv), Err(StoreError::State), "the rules refuse it");
        assert_eq!(st.record_admin(&Record::Abandon), Err(StoreError::State));
        assert_eq!(st.record_admin(&Record::Pending { key: [8; 32] }), Err(StoreError::State), "not written here");
        let before = st.admin().cloned();
        let st = reopen(st);
        assert_eq!((st.phase(), st.admin().cloned()), (Phase::Ready, before));
        // written by something else: a move with no new words, then a record that reads fine
        let mut st = fresh();
        st.record_admin(&op(1, [1; 32])).unwrap();
        let (ty, p) = encode(&mv).unwrap();
        st.append(ty, &[&p]).unwrap();
        st.append(rec::ADMIN, &[&3u64.to_be_bytes(), &[1; 32]]).unwrap();
        let st = reopen(st);
        assert_eq!(st.phase(), Phase::Damaged("a move to a key that isn't the new words'"));
        assert_eq!(st.admin_ops().len(), 1);
    }
}
