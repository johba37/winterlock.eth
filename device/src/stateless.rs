//! A device key's stateless signatures and their budget, as one state machine.
//!
//! A device's key in an owner's slot is a stateless hash-based key (leanSphincs-f). It enrols the
//! device's trees and signs Safe messages, and its security holds for a limited number of
//! signatures: the budget ([`Budget::limit`]). Its signature of a digest is deterministic (the
//! same digest gives the same bytes), so signing a digest again costs nothing; this machine counts
//! conservatively all the same: every record is one signature.
//!
//! The caller runs it as it runs [`crate::admin`]:
//!
//! ```text
//!   loop:
//!     match decide(budget, digest):
//!       Spent      -> refuse: the key has given all its signatures
//!       Write(d)   -> append d to storage, durably (written and read back); read(budget, d)
//!       Sign       -> sign digest with the key; stop
//! ```
//!
//! So the key signs only the digest recorded last, and at most [`Budget::limit`] records are ever
//! read in: a record past the limit means storage the device didn't write.

/// A digest the stateless key signs (a tree's enrolment, a Safe message).
pub type Digest = [u8; 32];

/// What the device knows about its key's signatures, all of it from its records ([`read`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Budget {
    /// The signatures the key may give.
    pub limit: u64,
    /// The signatures recorded.
    pub count: u64,
    /// The digest recorded last.
    pub last: Option<Digest>,
}

/// What to do with a request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    /// The budget is spent: refuse.
    Spent,
    /// Append a record of this digest, then decide again.
    Write(Digest),
    /// Sign the request's digest.
    Sign,
}

/// A record that the device doesn't write where it was found: one past the budget.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Damage {
    OverBudget,
}

impl Budget {
    /// A key that may give `limit` signatures, none given.
    pub fn new(limit: u64) -> Budget {
        Budget { limit, count: 0, last: None }
    }
}

/// What to do with a request to sign `digest`.
pub fn decide(b: &Budget, digest: &Digest) -> Decision {
    if crate::onetime::is(b.last, digest) {
        return Decision::Sign;
    }
    if b.count >= b.limit {
        return Decision::Spent;
    }
    Decision::Write(*digest)
}

/// Reads a record of `digest` into `b`: at start for every record in storage, in order, and
/// after each write. Leaves `b` as it was when it refuses.
pub fn read(b: &mut Budget, digest: &Digest) -> Result<(), Damage> {
    if b.count >= b.limit {
        return Err(Damage::OverBudget);
    }
    b.count += 1;
    b.last = Some(*digest);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(b: &mut Budget, log: &mut alloc::vec::Vec<Digest>, digest: Digest) -> bool {
        loop {
            match decide(b, &digest) {
                Decision::Spent => return false,
                Decision::Write(d) => {
                    log.push(d);
                    read(b, &d).unwrap();
                }
                Decision::Sign => return true,
            }
        }
    }

    #[test]
    fn counts_to_the_limit() {
        let mut b = Budget::new(2);
        let mut log = alloc::vec::Vec::new();
        assert!(ask(&mut b, &mut log, [1; 32]));
        assert!(ask(&mut b, &mut log, [1; 32]), "the digest recorded last: signed again, not counted");
        assert!(ask(&mut b, &mut log, [2; 32]));
        assert!(!ask(&mut b, &mut log, [1; 32]), "spent");
        assert!(ask(&mut b, &mut log, [2; 32]), "the last digest still signs");
        assert_eq!(log.len(), 2);
        let mut again = Budget::new(2);
        for d in &log {
            read(&mut again, d).unwrap();
        }
        assert_eq!(again, b);
        assert_eq!(read(&mut again, &[3; 32]), Err(Damage::OverBudget));
        assert_eq!(again, b);
    }
}
