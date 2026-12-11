//! AdminOwner's admin device: the rules by which it signs admin operations, as one state machine.
//!
//! The device holds one admin key ([`State::key`]) and a log of what that key signed: one
//! operation (its digest) per number, all for one owner ([`State::owner`]). The contract counts
//! each owner's operations; formal/owner assumes the admin key signs at most one operation per
//! number, and this machine is what keeps that on the device.
//!
//! **A request** is an [`Ask`]. Its digest is computed by the caller from the owner, the number
//! and the operation (`winterlock_core::admin::digest`); the machine compares digests and nothing
//! else. The caller runs it so:
//!
//! ```text
//!   loop:
//!     match decide(state, ask):
//!       Refuse(why)  -> answer why; stop
//!       Write(r)     -> append r to storage, durably (written and read back); read(state, r)
//!       Sign         -> sign ask's digest with state.key (a move: and with the new key); stop
//!       Done         -> nothing to do; stop
//! ```
//!
//! So the device signs only once `decide` finds the digest already recorded under its number: what
//! it signs is in its log first. At start it reads all its records again, in order, through
//! [`read`]; a record that [`read`] refuses means storage the device didn't write: it signs
//! nothing until it is erased. The log is one, append-only, for the life of a setup.
//!
//! **The rules** ([`decide`]):
//! - every request is for the log's owner. The owner is the one the key makes (its own owner)
//!   until the device adopts another, by signing an update of that owner's admin key to its own
//!   key as the new key ([`Ask::AsNewKey`]): only while its log is empty, once.
//! - one digest per number: a number recorded with another digest is refused; recorded with this
//!   digest, it is signed again; not recorded, it is recorded first.
//! - **moving to new words.** The device makes new words and records their key ([`Ask::NewWords`],
//!   [`Record::Pending`]: [`State::fresh`]); the caller keeps their seed with that record. Then
//!   [`Ask::Move`] signs the update to that key with the current key and with the new one, recorded
//!   first with the move pending ([`Record::Move`]). While a move is pending, the device takes only
//!   that move again, [`Ask::Finish`] (the chain holds the new key under the update's number) or
//!   [`Ask::Abandon`] (the number went to another operation). Finish records the switch
//!   ([`Record::Switch`]): from there the device's key is the new one, whose log holds the update
//!   only, as if it had adopted the owner by it. Abandon keeps the current key, with the number
//!   used. A key is moved to once: a move names neither the device's key nor a key it held or
//!   moved to before ([`State::moved`]), so each new key signs one digest before it becomes the
//!   device's key, and no key comes back. The device can't read a chain: Finish and Abandon believe
//!   the caller, and either lie costs the device the use of one key, never a second digest under
//!   a number (the words of both are on paper).

use alloc::vec::Vec;

/// An owner's address.
pub type Owner = [u8; 20];
/// A digest the admin key signs (the operation's hash, which names the owner and the number).
pub type Digest = [u8; 32];
/// A leanSphincs-f admin key (root ‖ P).
pub type Key = [u8; 32];

/// A pending move of the admin key to new words: the update's number and digest, and the new key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Move {
    pub number: u64,
    pub digest: Digest,
    pub key: Key,
}

/// What the device knows, all of it from its records ([`read`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct State {
    /// The admin key the device signs with.
    pub key: Key,
    /// The owner every operation in the log is for.
    pub owner: Owner,
    /// The number of the update by which the key became [`State::owner`]'s admin key, when the
    /// device adopted that owner (or moved to this key).
    pub adopted: Option<u64>,
    /// What the key signed: (number, digest), in the order recorded.
    pub ops: Vec<(u64, Digest)>,
    /// A move to new words, signed and not yet finished or abandoned.
    pub moving: Option<Move>,
    /// Every key a move named and every key the device switched away from, the pending move's key
    /// too: a key is moved to once, and never back.
    pub moved: Vec<Key>,
    /// The key of the new words the device made and recorded last, until a move to it is finished
    /// or abandoned.
    pub fresh: Option<Key>,
}

/// A record in the device's storage.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Record {
    /// The key signs `digest` under `number`.
    Op { number: u64, digest: Digest },
    /// The device serves `owner`, whose admin key becomes this key by the update numbered `number`.
    Adopt { owner: Owner, number: u64 },
    /// New words, whose key is `key` (the caller keeps their seed with the record).
    Pending { key: Key },
    /// The key signs `digest`, the update to `key` under `number`, and the move to `key` is pending.
    Move { number: u64, digest: Digest, key: Key },
    /// The pending move is off.
    Abandon,
    /// The pending move is done: the device's key is the move's key from here on.
    Switch,
}

/// A request, as the machine sees it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ask {
    /// Sign `digest`, `owner`'s operation under `number`, with the current key.
    Op { owner: Owner, number: u64, digest: Digest },
    /// Sign `digest`, the update of `owner`'s admin key to this device's key under `number`, as the
    /// new key.
    AsNewKey { owner: Owner, number: u64, digest: Digest },
    /// The device made new words, whose key is `key`: record it.
    NewWords { key: Key },
    /// Sign `digest`, the update of `owner`'s admin key to `key` (the new words this device made
    /// and recorded last) under `number`, with the current key and with `key`.
    Move { owner: Owner, number: u64, digest: Digest, key: Key },
    /// The chain holds `key` under `number`: the move to it is done.
    Finish { number: u64, key: Key },
    /// `number` went to another operation: the move under it is off.
    Abandon { number: u64 },
}

/// Why a request is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// For another owner than the log's.
    OtherOwner,
    /// As the new key for the owner this key makes: it is that owner's admin key already.
    AlreadyAdmin,
    /// As the new key after signing for the device's own owner.
    SignedForOwn,
    /// As the new key for another owner or number than the one the device adopted.
    AdoptedOnce,
    /// The number is recorded with another operation.
    NumberUsed,
    /// A move is pending: only it, Finish and Abandon.
    Moving,
    /// Finish or Abandon of a move that isn't the pending one, or with none pending.
    NotMoving,
    /// New words or a move whose key the device held, or moved to, before.
    KeyUsed,
    /// A move to a key that isn't the new words' the device recorded last.
    NotFresh,
}

/// What to do with a request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Refuse(Refusal),
    /// Append this record, then decide again.
    Write(Record),
    /// Sign the request's digest: with the current key, and for a move with the new key too.
    Sign,
    /// Nothing to do.
    Done,
}

/// A record that the device doesn't write where it was found: storage it didn't write.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Damage {
    /// A number recorded twice.
    NumberTwice,
    /// A second adoption.
    AdoptedTwice,
    /// An adoption after a recorded number.
    AdoptedLate,
    /// An operation while a move is pending.
    WhileMoving,
    /// A move while another is pending.
    MoveTwice,
    /// Abandon with no move pending.
    NothingToAbandon,
    /// New words or a move whose key the device held, or moved to, before.
    KeyTwice,
    /// A move to a key that isn't the new words' recorded last.
    NotFresh,
    /// A switch with no move pending.
    NothingToSwitch,
}

impl State {
    /// A device just set up (or recovered) with `key`, whose own owner is `owner`: nothing signed.
    pub fn new(key: Key, owner: Owner) -> State {
        State { key, owner, adopted: None, ops: Vec::new(), moving: None, moved: Vec::new(), fresh: None }
    }
}

/// The digest recorded under `number`, if any.
pub fn signed(ops: &[(u64, Digest)], number: u64) -> Option<Digest> {
    let mut i = 0;
    while i < ops.len() {
        if ops[i].0 == number {
            return Some(ops[i].1);
        }
        i += 1;
    }
    None
}

/// Whether `key` is in `keys`.
pub fn named(keys: &[Key], key: &Key) -> bool {
    let mut i = 0;
    while i < keys.len() {
        if keys[i] == *key {
            return true;
        }
        i += 1;
    }
    false
}

/// Whether `key` is the key of the new words recorded last.
fn is_fresh(fresh: Option<Key>, key: &Key) -> bool {
    match fresh {
        Some(k) => k == *key,
        None => false,
    }
}

/// One digest per number: sign it again, record it first, or refuse it.
fn by_number(ops: &[(u64, Digest)], number: u64, digest: Digest) -> Decision {
    match signed(ops, number) {
        Some(d) => {
            if d == digest {
                Decision::Sign
            } else {
                Decision::Refuse(Refusal::NumberUsed)
            }
        }
        None => Decision::Write(Record::Op { number, digest }),
    }
}

/// What to do with `ask` in state `s`.
pub fn decide(s: &State, ask: &Ask) -> Decision {
    match *ask {
        Ask::Op { owner, number, digest } => {
            if s.moving.is_some() {
                return Decision::Refuse(Refusal::Moving);
            }
            if owner != s.owner {
                return Decision::Refuse(Refusal::OtherOwner);
            }
            by_number(&s.ops, number, digest)
        }
        Ask::AsNewKey { owner, number, digest } => {
            if s.moving.is_some() {
                return Decision::Refuse(Refusal::Moving);
            }
            match s.adopted {
                None => {
                    if owner == s.owner {
                        return Decision::Refuse(Refusal::AlreadyAdmin);
                    }
                    if !s.ops.is_empty() {
                        return Decision::Refuse(Refusal::SignedForOwn);
                    }
                    Decision::Write(Record::Adopt { owner, number })
                }
                Some(n) => {
                    if owner != s.owner || number != n {
                        return Decision::Refuse(Refusal::AdoptedOnce);
                    }
                    by_number(&s.ops, number, digest)
                }
            }
        }
        Ask::NewWords { key } => {
            if s.moving.is_some() {
                return Decision::Refuse(Refusal::Moving);
            }
            if key == s.key || named(&s.moved, &key) {
                return Decision::Refuse(Refusal::KeyUsed);
            }
            match s.fresh {
                Some(k) => {
                    if k == key {
                        Decision::Done
                    } else {
                        Decision::Write(Record::Pending { key })
                    }
                }
                None => Decision::Write(Record::Pending { key }),
            }
        }
        Ask::Move { owner, number, digest, key } => match s.moving {
            Some(m) => {
                if owner == s.owner && number == m.number && digest == m.digest && key == m.key {
                    Decision::Sign
                } else {
                    Decision::Refuse(Refusal::Moving)
                }
            }
            None => {
                if owner != s.owner {
                    return Decision::Refuse(Refusal::OtherOwner);
                }
                if !is_fresh(s.fresh, &key) {
                    return Decision::Refuse(Refusal::NotFresh);
                }
                if key == s.key || named(&s.moved, &key) {
                    return Decision::Refuse(Refusal::KeyUsed);
                }
                match signed(&s.ops, number) {
                    Some(_) => Decision::Refuse(Refusal::NumberUsed),
                    None => Decision::Write(Record::Move { number, digest, key }),
                }
            }
        },
        Ask::Finish { number, key } => match s.moving {
            Some(m) => {
                if number == m.number && key == m.key {
                    Decision::Write(Record::Switch)
                } else {
                    Decision::Refuse(Refusal::NotMoving)
                }
            }
            None => match s.adopted {
                Some(n) => {
                    if n == number && s.key == key {
                        Decision::Done
                    } else {
                        Decision::Refuse(Refusal::NotMoving)
                    }
                }
                None => Decision::Refuse(Refusal::NotMoving),
            },
        },
        Ask::Abandon { number } => match s.moving {
            Some(m) => {
                if number == m.number {
                    Decision::Write(Record::Abandon)
                } else {
                    Decision::Refuse(Refusal::NotMoving)
                }
            }
            None => Decision::Done,
        },
    }
}

/// Reads record `r` into `s`: at start for every record in storage, in order, and after each
/// write. Leaves `s` as it was when it refuses.
pub fn read(s: &mut State, r: &Record) -> Result<(), Damage> {
    match *r {
        Record::Op { number, digest } => {
            if s.moving.is_some() {
                return Err(Damage::WhileMoving);
            }
            if signed(&s.ops, number).is_some() {
                return Err(Damage::NumberTwice);
            }
            s.ops.push((number, digest));
            Ok(())
        }
        Record::Adopt { owner, number } => {
            if s.adopted.is_some() {
                return Err(Damage::AdoptedTwice);
            }
            if !s.ops.is_empty() {
                return Err(Damage::AdoptedLate);
            }
            s.owner = owner;
            s.adopted = Some(number);
            Ok(())
        }
        Record::Pending { key } => {
            if s.moving.is_some() {
                return Err(Damage::WhileMoving);
            }
            if key == s.key || named(&s.moved, &key) {
                return Err(Damage::KeyTwice);
            }
            s.fresh = Some(key);
            Ok(())
        }
        Record::Move { number, digest, key } => {
            if s.moving.is_some() {
                return Err(Damage::MoveTwice);
            }
            if !is_fresh(s.fresh, &key) {
                return Err(Damage::NotFresh);
            }
            if key == s.key || named(&s.moved, &key) {
                return Err(Damage::KeyTwice);
            }
            if signed(&s.ops, number).is_some() {
                return Err(Damage::NumberTwice);
            }
            s.ops.push((number, digest));
            s.moved.push(key);
            s.moving = Some(Move { number, digest, key });
            Ok(())
        }
        Record::Abandon => {
            if s.moving.is_none() {
                return Err(Damage::NothingToAbandon);
            }
            s.moving = None;
            s.fresh = None;
            Ok(())
        }
        Record::Switch => match s.moving {
            Some(m) => {
                // the new key's log: the update by which it became the owner's admin key
                s.moved.push(s.key);
                s.key = m.key;
                s.adopted = Some(m.number);
                s.ops = Vec::new();
                s.ops.push((m.number, m.digest));
                s.moving = None;
                s.fresh = None;
                Ok(())
            }
            None => Err(Damage::NothingToSwitch),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    const MINE: Owner = [1; 20];
    const OTHER: Owner = [2; 20];
    const KEY: Key = [7; 32];
    const NEW: Key = [8; 32];

    /// Runs `ask` as the caller does: writes what it names, reads it back, decides again. Returns
    /// the decision it stops at and the records written.
    fn run(s: &mut State, ask: Ask) -> (Decision, Vec<Record>) {
        let mut written = Vec::new();
        loop {
            match decide(s, &ask) {
                Decision::Write(r) => {
                    read(s, &r).expect("a record the machine names reads back");
                    written.push(r);
                }
                d => return (d, written),
            }
        }
    }

    fn op(owner: Owner, number: u64, d: u8) -> Ask {
        Ask::Op { owner, number, digest: [d; 32] }
    }

    #[test]
    fn one_digest_per_number_for_the_own_owner() {
        let mut s = State::new(KEY, MINE);
        assert_eq!(run(&mut s, op(MINE, 1, 9)), (Decision::Sign, vec![Record::Op { number: 1, digest: [9; 32] }]));
        assert_eq!(run(&mut s, op(MINE, 1, 9)), (Decision::Sign, vec![]), "the same again");
        assert_eq!(run(&mut s, op(MINE, 1, 8)), (Decision::Refuse(Refusal::NumberUsed), vec![]));
        assert_eq!(run(&mut s, op(OTHER, 2, 9)), (Decision::Refuse(Refusal::OtherOwner), vec![]));
    }

    #[test]
    fn adoption_comes_first_and_once() {
        let new_key = |owner, number| Ask::AsNewKey { owner, number, digest: [5; 32] };
        let mut s = State::new(KEY, MINE);
        assert_eq!(run(&mut s, new_key(MINE, 4)).0, Decision::Refuse(Refusal::AlreadyAdmin));
        let (d, w) = run(&mut s, new_key(OTHER, 4));
        assert_eq!(d, Decision::Sign);
        assert_eq!(w, vec![Record::Adopt { owner: OTHER, number: 4 }, Record::Op { number: 4, digest: [5; 32] }]);
        assert_eq!((s.owner, s.adopted), (OTHER, Some(4)));
        assert_eq!(run(&mut s, new_key(OTHER, 4)), (Decision::Sign, vec![]), "the same again");
        assert_eq!(run(&mut s, new_key(OTHER, 5)).0, Decision::Refuse(Refusal::AdoptedOnce));
        assert_eq!(run(&mut s, new_key([3; 20], 4)).0, Decision::Refuse(Refusal::AdoptedOnce));
        assert_eq!(run(&mut s, op(MINE, 1, 1)).0, Decision::Refuse(Refusal::OtherOwner));
        assert_eq!(run(&mut s, op(OTHER, 5, 1)).0, Decision::Sign);
        // no adoption after signing for the own owner
        let mut s = State::new(KEY, MINE);
        run(&mut s, op(MINE, 1, 1));
        assert_eq!(run(&mut s, new_key(OTHER, 4)).0, Decision::Refuse(Refusal::SignedForOwn));
    }

    #[test]
    fn a_cut_between_the_adoption_and_its_number_goes_on() {
        let mut s = State::new(KEY, MINE);
        read(&mut s, &Record::Adopt { owner: OTHER, number: 4 }).unwrap();
        let ask = Ask::AsNewKey { owner: OTHER, number: 4, digest: [5; 32] };
        assert_eq!(run(&mut s, ask), (Decision::Sign, vec![Record::Op { number: 4, digest: [5; 32] }]));
    }

    #[test]
    fn a_move_finished() {
        let mut s = State::new(KEY, MINE);
        run(&mut s, op(MINE, 1, 1));
        let mv = Ask::Move { owner: MINE, number: 2, digest: [6; 32], key: NEW };
        // no move before the new words are recorded
        assert_eq!(run(&mut s, mv).0, Decision::Refuse(Refusal::NotFresh));
        assert_eq!(run(&mut s, Ask::NewWords { key: KEY }).0, Decision::Refuse(Refusal::KeyUsed));
        assert_eq!(run(&mut s, Ask::NewWords { key: NEW }), (Decision::Done, vec![Record::Pending { key: NEW }]));
        assert_eq!(run(&mut s, Ask::NewWords { key: NEW }), (Decision::Done, vec![]), "the same words again");
        assert_eq!(run(&mut s, mv), (Decision::Sign, vec![Record::Move { number: 2, digest: [6; 32], key: NEW }]));
        assert_eq!(run(&mut s, mv), (Decision::Sign, vec![]), "the same move again");
        assert_eq!(run(&mut s, op(MINE, 3, 1)).0, Decision::Refuse(Refusal::Moving));
        assert_eq!(run(&mut s, Ask::NewWords { key: [3; 32] }).0, Decision::Refuse(Refusal::Moving));
        assert_eq!(run(&mut s, Ask::Finish { number: 2, key: KEY }).0, Decision::Refuse(Refusal::NotMoving));
        assert_eq!(run(&mut s, Ask::Finish { number: 2, key: NEW }), (Decision::Done, vec![Record::Switch]));
        // the new key's log: the update only, as if it had adopted the owner by it
        let t = State { key: NEW, owner: MINE, adopted: Some(2), ops: vec![(2, [6; 32])], moving: None, moved: vec![NEW, KEY], fresh: None };
        assert_eq!(s, t);
        assert_eq!(run(&mut s, Ask::Finish { number: 2, key: NEW }), (Decision::Done, vec![]), "finished already");
        assert_eq!(run(&mut s, op(MINE, 3, 1)).0, Decision::Sign);
        // no key comes back
        assert_eq!(run(&mut s, Ask::NewWords { key: KEY }).0, Decision::Refuse(Refusal::KeyUsed));
        assert_eq!(run(&mut s, Ask::NewWords { key: NEW }).0, Decision::Refuse(Refusal::KeyUsed));
        run(&mut s, Ask::NewWords { key: [3; 32] });
        let mv3 = Ask::Move { owner: MINE, number: 2, digest: [6; 32], key: [3; 32] };
        assert_eq!(run(&mut s, mv3).0, Decision::Refuse(Refusal::NumberUsed));
    }

    #[test]
    fn a_move_abandoned() {
        let mut s = State::new(KEY, MINE);
        let mv = Ask::Move { owner: MINE, number: 2, digest: [6; 32], key: NEW };
        run(&mut s, Ask::NewWords { key: NEW });
        run(&mut s, mv);
        assert_eq!(run(&mut s, Ask::Abandon { number: 3 }).0, Decision::Refuse(Refusal::NotMoving));
        assert_eq!(run(&mut s, Ask::Abandon { number: 2 }), (Decision::Done, vec![Record::Abandon]));
        assert_eq!((s.moving, s.fresh), (None, None));
        assert_eq!(run(&mut s, op(MINE, 2, 1)).0, Decision::Refuse(Refusal::NumberUsed), "the number stays used");
        assert_eq!(run(&mut s, op(MINE, 3, 1)).0, Decision::Sign);
        // a key is moved to once
        let again = Ask::Move { owner: MINE, number: 4, digest: [7; 32], key: NEW };
        assert_eq!(run(&mut s, again).0, Decision::Refuse(Refusal::NotFresh));
        assert_eq!(run(&mut s, Ask::NewWords { key: NEW }).0, Decision::Refuse(Refusal::KeyUsed));
        // newer words replace words not moved to
        run(&mut s, Ask::NewWords { key: [4; 32] });
        run(&mut s, Ask::NewWords { key: [5; 32] });
        assert_eq!(s.fresh, Some([5; 32]));
        let to_four = Ask::Move { owner: MINE, number: 4, digest: [7; 32], key: [4; 32] };
        assert_eq!(run(&mut s, to_four).0, Decision::Refuse(Refusal::NotFresh));
    }

    #[test]
    fn records_the_device_does_not_write() {
        let rd = |rs: &[Record]| {
            let mut s = State::new(KEY, MINE);
            for r in rs {
                read(&mut s, r)?;
            }
            Ok(s)
        };
        let a = |n| Record::Op { number: n, digest: [n as u8; 32] };
        let adopt = Record::Adopt { owner: OTHER, number: 4 };
        let new = Record::Pending { key: NEW };
        let mv = Record::Move { number: 2, digest: [6; 32], key: NEW };
        assert_eq!(rd(&[a(1), a(1)]), Err(Damage::NumberTwice));
        assert_eq!(rd(&[a(1), adopt]), Err(Damage::AdoptedLate));
        assert_eq!(rd(&[adopt, adopt]), Err(Damage::AdoptedTwice));
        assert_eq!(rd(&[mv]), Err(Damage::NotFresh));
        assert_eq!(rd(&[new, mv, a(3)]), Err(Damage::WhileMoving));
        assert_eq!(rd(&[new, mv, new]), Err(Damage::WhileMoving));
        assert_eq!(rd(&[new, mv, mv]), Err(Damage::MoveTwice));
        assert_eq!(rd(&[a(2), new, mv]), Err(Damage::NumberTwice));
        assert_eq!(rd(&[Record::Abandon]), Err(Damage::NothingToAbandon));
        assert_eq!(rd(&[Record::Switch]), Err(Damage::NothingToSwitch));
        assert_eq!(rd(&[new, mv, Record::Abandon, new]), Err(Damage::KeyTwice));
        assert_eq!(rd(&[Record::Pending { key: KEY }]), Err(Damage::KeyTwice));
        assert_eq!(rd(&[new, mv, Record::Switch, Record::Pending { key: KEY }]), Err(Damage::KeyTwice));
        assert!(rd(&[adopt, a(4), new, mv, Record::Abandon, a(3)]).is_ok());
        assert!(rd(&[new, mv, Record::Switch, a(3), Record::Pending { key: [3; 32] }]).is_ok());
    }
}
