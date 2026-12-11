//! The rules a Winterlock signing device keeps, as pure state machines: no I/O, no cryptography, no
//! clock. A device's code (the board's firmware, its tests and virtual board) holds a machine's
//! state, asks it what to do with a request, writes the records it names to its own storage, and
//! reads every record back through it, at start and after each write. `formal/device` translates
//! this crate to Lean with Aeneas and proves the machines' rules there.
//!
//! - [`admin`]: AdminOwner's admin device: which admin operations it signs, for which owner, and
//!   the move of its admin key to new words.
//! - [`onetime`]: a device's tree of one-time keys: which key signs a Safe transaction, one digest
//!   a key, two versions a nonce.
//! - [`stateless`]: a device key's stateless signatures (enrolments, Safe messages) within its
//!   budget.
//!
//! The code is kept to what Aeneas translates: loops are `while` loops over indices, no closures,
//! no traits of its own, no `?`.

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;
#[cfg(test)]
extern crate std;

pub mod admin;
pub mod onetime;
pub mod stateless;
