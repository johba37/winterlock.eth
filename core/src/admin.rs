//! The admin key's messages for AdminOwner (contracts/src/safe/AdminOwner.sol, whose header is the
//! reference, and formal/owner/README.md, "The contract"): the digests the admin key signs, the
//! owner's address, and the three payloads that travel between an online device and the offline
//! admin device (QR codes, a file, USB), as CBOR.
//!
//! PROVISIONAL. AdminOwner is a first version: not deployed, not audited, and no proof covers its
//! bytes. Its own address ([`OWNER_CODE`]) changes with every change to its bytes, and every
//! member's address with it. The payloads' layout is this module's alone. This module is the one
//! place to change when the contract does.
//!
//! The admin key comes from 12 words ([`admin_key`]) and only manages keys: it sets the owner's
//! three device slots and replaces itself. Its digests name the owner and a number from the owner's
//! one admin counter, and no chain: one signature counts on every chain.
//!
//! ```text
//! slot setting   keccak256(abi.encode(SLOT_DOMAIN,   owner, number, slot, verifier, key))
//! update         keccak256(abi.encode(UPDATE_DOMAIN, owner, number, verifier, key, reset))
//! ```
//!
//! The payloads are CBOR maps with small unsigned keys, field 1 the version ([`VERSION`]); definite
//! lengths, keys in ascending order, the shortest heads, and nothing else is read:
//!
//! ```text
//! request    {1: 1, 2: owner, 3: number, 4: op}
//! signature  {1: 1, 2: owner, 3: number, 4: op, 5: signer's verifier, 6: signer's key,
//!             7: signature, 8: the new key's signature (an update to another key)}
//! admin key  {1: 1, 2: verifier, 3: key, 4: owner}
//! op         {1: kind, 2: slot, 3: verifier, 4: key, 5: reset}
//!            kind 0, a slot setting: 2, 3, 4 (verifier and key zero for an empty slot)
//!            kind 1, an update: 3, 4, 5
//!            kind 2, an update to a key the admin device makes from new words (a request only): 5
//! ```
//!
//! Addresses are byte strings of 20, keys of 32, numbers unsigned integers. An operation's number
//! is the owner's counter plus one: from [`FIRST_NUMBER`] to [`LAST_NUMBER`].

use alloc::vec::Vec;

use crate::Error;
use crate::abi::{create2, word_address, word_u64};
use crate::combined;
use crate::hex::h32;
use crate::keccak::{keccak256, keccak256_parts};
use crate::leansphincs_f;

/// keccak256("Winterlock.owner.slot.v1")
pub const SLOT_DOMAIN: [u8; 32] = h32("915586842cb1fde5f13adc96c9fddbefd48b4d4b80211d855975867e21d23dec");
/// keccak256("Winterlock.owner.update.v1")
pub const UPDATE_DOMAIN: [u8; 32] = h32("063e6325ca3bcc3aa2243aab7d437c235d02f6987f2aaa720d0c12cc17633a00");
/// The payloads' version.
pub const VERSION: u64 = 1;
/// The owner's device slots: 1 to 3.
pub const SLOTS: u8 = 3;
/// The verifier of a leanSphincs-f key: LeanSphincsFVerifier, the same on every chain.
pub const VERIFIER_F: [u8; 20] = combined::KEY_VERIFIER_F;
/// An owner's first operation: the counter starts at 0, and each operation is signed for the
/// counter plus one.
pub const FIRST_NUMBER: u64 = 1;
/// The counter stops at 2^24 - 1: a slot's setting is an operation's number, in three bytes.
pub const LAST_NUMBER: u64 = (1 << 24) - 1;
/// The deterministic deployment proxy, which deploys AdminOwner's code and every member's owner
/// with CREATE2, at the same addresses on every chain.
pub const DEPLOYER: [u8; 20] = crate::hex::h20("4e59b44847b379578588920cA78FbF26c0B4956C");
/// keccak256("Winterlock.owner.v1"): the salt of every member's owner.
pub const OWNER_SALT: [u8; 32] = h32("e318ddfecec1af0d9ef6fde54b90fa01fcef2b7aa008155d58545e9d5c82e1aa");
/// AdminOwner's code: CREATE2 by [`DEPLOYER`] with salt keccak256("Winterlock.owner.code.v1") and
/// AdminOwner's creation code (formal-owner 8ec1cfc). NOT FINAL: it moves with every change to the
/// contract's bytes.
pub const OWNER_CODE: [u8; 20] = crate::hex::h20("a07154557F38ccbd43aB113aEb7A84E355328B11");
/// The creation code of a member's owner: 128 bytes (DeployAdminOwner.s.sol, `initCode`).
pub const OWNER_INIT_BYTES: usize = 128;

/// A key and the contract that checks it. Both zero is no key: an empty slot.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KeyRef {
    pub verifier: [u8; 20],
    pub key: [u8; 32],
}

impl KeyRef {
    pub const NONE: KeyRef = KeyRef { verifier: [0; 20], key: [0; 32] };

    /// A leanSphincs-f key (root ‖ P, as [`leansphincs_f::Key::public_key`] gives it).
    pub fn f(key: [u8; 32]) -> KeyRef {
        KeyRef { verifier: VERIFIER_F, key }
    }

    pub fn is_none(&self) -> bool {
        *self == KeyRef::NONE
    }

    pub(crate) fn check(&self) -> Result<(), Error> {
        if (self.verifier == [0; 20]) != (self.key == [0; 32]) {
            return Err(Error::Invalid("a key and its verifier are both set, or both zero"));
        }
        Ok(())
    }
}

/// An admin operation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    /// Slot `slot` (1 to 3) holds `key`, or is empty ([`KeyRef::NONE`]).
    Set { slot: u8, key: KeyRef },
    /// The admin key becomes `key`; `reset` also empties every slot.
    Update { key: KeyRef, reset: bool },
}

impl Op {
    fn check(&self) -> Result<(), Error> {
        match self {
            Op::Set { slot, key } => {
                if *slot == 0 || *slot > SLOTS {
                    return Err(Error::Invalid("a slot is 1, 2 or 3"));
                }
                key.check()
            }
            Op::Update { key, .. } => {
                key.check()?;
                if key.is_none() {
                    return Err(Error::Invalid("an update names the new admin key; it can't be none"));
                }
                Ok(())
            }
        }
    }
}

/// What a request asks of the admin device.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ask {
    /// Sign this operation.
    Op(Op),
    /// Make new words, and sign an update to their key (with `reset`) by the current admin key and
    /// by the new one.
    UpdateToNewWords { reset: bool },
}

/// A request from the online side: the owner, the admin counter's number, what to sign.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Request {
    pub owner: [u8; 20],
    pub number: u64,
    pub ask: Ask,
}

/// The admin device's answer: the operation signed, with any key filled in, so that it alone is
/// enough to build the call.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Response {
    pub owner: [u8; 20],
    pub number: u64,
    pub op: Op,
    /// The key that signed: the admin key.
    pub signer: KeyRef,
    pub signature: Vec<u8>,
    /// For an update to another key: the new key's signature of the same digest.
    pub new_key_signature: Option<Vec<u8>>,
}

/// What the admin device shows at setup: the first admin key and the owner's address.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AdminKeyInfo {
    pub key: KeyRef,
    pub owner: [u8; 20],
}

/// The digest the admin key signs for `op` of `owner` at `number`.
pub fn digest(owner: &[u8; 20], number: u64, op: &Op) -> [u8; 32] {
    match op {
        Op::Set { slot, key } => keccak256_parts(&[
            &SLOT_DOMAIN,
            &word_address(owner),
            &word_u64(number),
            &word_u64(*slot as u64),
            &word_address(&key.verifier),
            &key.key,
        ]),
        Op::Update { key, reset } => keccak256_parts(&[
            &UPDATE_DOMAIN,
            &word_address(owner),
            &word_u64(number),
            &word_address(&key.verifier),
            &key.key,
            &word_u64(*reset as u64),
        ]),
    }
}

/// The creation code of the owner whose first admin key is `first`, for AdminOwner's code at `code`:
///
/// ```text
/// 7f [verifier: 20][zero: 12] 6000 55      word 0: the verifier in the high 20 bytes, counter 0
/// 7f [key: 32]                6001 55      word 1: the key
/// 602d 80 6053 6000 39 6000 f3             return the 45 bytes from 0x53 on:
/// 363d3d373d3d3d363d73 [code: 20] 5af43d82803e903d91602b57fd5bf3    the ERC-1167 proxy to `code`
/// ```
pub fn owner_init_code(first: &KeyRef, code: &[u8; 20]) -> [u8; OWNER_INIT_BYTES] {
    let mut out = [0u8; OWNER_INIT_BYTES];
    let mut at = 0;
    for part in [
        &[0x7f][..],
        &first.verifier,
        &[0; 12],
        &[0x60, 0x00, 0x55, 0x7f],
        &first.key,
        &[0x60, 0x01, 0x55, 0x60, 0x2d, 0x80, 0x60, 0x53, 0x60, 0x00, 0x39, 0x60, 0x00, 0xf3],
        &[0x36, 0x3d, 0x3d, 0x37, 0x3d, 0x3d, 0x3d, 0x36, 0x3d, 0x73],
        code,
        &[0x5a, 0xf4, 0x3d, 0x82, 0x80, 0x3e, 0x90, 0x3d, 0x91, 0x60, 0x2b, 0x57, 0xfd, 0x5b, 0xf3],
    ] {
        out[at..at + part.len()].copy_from_slice(part);
        at += part.len();
    }
    debug_assert_eq!(at, OWNER_INIT_BYTES);
    out
}

/// The owner's address for its first admin key: the same on every chain. It doesn't change when
/// the admin key does.
pub fn owner_address(first: &KeyRef) -> Result<[u8; 20], Error> {
    first.check()?;
    if first.is_none() {
        return Err(Error::Invalid("an owner's first admin key can't be none"));
    }
    Ok(create2(&DEPLOYER, &OWNER_SALT, &keccak256(&owner_init_code(first, &OWNER_CODE))))
}

/// An operation's number: [`FIRST_NUMBER`] to [`LAST_NUMBER`].
pub fn check_number(number: u64) -> Result<(), Error> {
    if !(FIRST_NUMBER..=LAST_NUMBER).contains(&number) {
        return Err(Error::Invalid("an operation's number is 1 to 2^24 - 1"));
    }
    Ok(())
}

/// The admin key of a 12-word phrase's 16-byte seed: its ERC-8499 root's leanSphincs-f key.
#[cfg(feature = "hbkd")]
pub fn admin_key(seed: &[u8; 16]) -> Result<leansphincs_f::Key, Error> {
    let mut root = crate::derive::erc8499::phrase_root_12(seed)?;
    let key = crate::derive::erc8499::stateless_f_key(&root);
    root.fill(0);
    key
}

/// The setup payload of an admin key.
pub fn admin_key_info(admin: &leansphincs_f::Key) -> Result<AdminKeyInfo, Error> {
    let key = KeyRef::f(admin.public_key());
    Ok(AdminKeyInfo { key, owner: owner_address(&key)? })
}

/// Signs what `req` asks with `admin`, and with `new_key` for an update to new words. An update to
/// another key that this device doesn't hold gets the admin key's signature only: the new key's
/// must come from where it lives. Every signature is checked before it is released.
pub fn sign(admin: &leansphincs_f::Key, req: &Request, new_key: Option<&leansphincs_f::Key>) -> Result<Response, Error> {
    check_number(req.number)?;
    let signer = KeyRef::f(admin.public_key());
    let (op, new) = match req.ask {
        Ask::Op(op) => {
            op.check()?;
            let new = match (op, new_key) {
                (Op::Update { key, .. }, Some(n)) if key == KeyRef::f(n.public_key()) => Some(n),
                _ => None,
            };
            (op, new)
        }
        Ask::UpdateToNewWords { reset } => {
            let n = new_key.ok_or(Error::Invalid("an update to new words needs the new words' key"))?;
            (Op::Update { key: KeyRef::f(n.public_key()), reset }, Some(n))
        }
    };
    sign_with(admin, signer, req, op, new)
}

fn sign_with(admin: &leansphincs_f::Key, signer: KeyRef, req: &Request, op: Op, new: Option<&leansphincs_f::Key>) -> Result<Response, Error> {
    let d = digest(&req.owner, req.number, &op);
    let signature = admin.sign(&d)?;
    if !leansphincs_f::verify(&signer.key, &d, &signature) {
        return Err(Error::SelfCheck("the admin key's signature"));
    }
    let new_key_signature = match new {
        Some(n) if KeyRef::f(n.public_key()) != signer => {
            let s = n.sign(&d)?;
            if !leansphincs_f::verify(&n.public_key(), &d, &s) {
                return Err(Error::SelfCheck("the new key's signature"));
            }
            Some(s)
        }
        _ => None,
    };
    Ok(Response { owner: req.owner, number: req.number, op, signer, signature, new_key_signature })
}

/// What a response's signatures say, checked here for leanSphincs-f keys.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Checked {
    /// The signer's signature holds for the operation's digest.
    pub signature: bool,
    /// For an update to another key: whether the new key's signature is there and holds.
    pub new_key: Option<bool>,
}

/// Checks a response's signatures against its own operation. Another verifier than
/// LeanSphincsFVerifier is refused: this core can't check it.
pub fn check(resp: &Response) -> Result<Checked, Error> {
    resp.op.check()?;
    check_number(resp.number)?;
    let d = digest(&resp.owner, resp.number, &resp.op);
    let f = |k: &KeyRef, sig: &[u8]| -> Result<bool, Error> {
        if k.verifier != VERIFIER_F {
            return Err(Error::Invalid("only leanSphincs-f keys can be checked here"));
        }
        Ok(leansphincs_f::verify(&k.key, &d, sig))
    };
    let signature = f(&resp.signer, &resp.signature)?;
    let new_key = match resp.op {
        Op::Update { key, .. } if key != resp.signer => Some(match &resp.new_key_signature {
            Some(s) => f(&key, s)?,
            None => false,
        }),
        _ => None,
    };
    Ok(Checked { signature, new_key })
}

// --- CBOR ---------------------------------------------------------------------------------------

const UINT: u8 = 0;
const BYTES: u8 = 2;
const MAP: u8 = 5;
const SIMPLE: u8 = 7;

fn head(out: &mut Vec<u8>, major: u8, v: u64) {
    let m = major << 5;
    match v {
        0..=23 => out.push(m | v as u8),
        24..=0xff => out.extend_from_slice(&[m | 24, v as u8]),
        0x100..=0xffff => {
            out.push(m | 25);
            out.extend_from_slice(&(v as u16).to_be_bytes());
        }
        0x1_0000..=0xffff_ffff => {
            out.push(m | 26);
            out.extend_from_slice(&(v as u32).to_be_bytes());
        }
        _ => {
            out.push(m | 27);
            out.extend_from_slice(&v.to_be_bytes());
        }
    }
}

fn uint(out: &mut Vec<u8>, k: u64, v: u64) {
    head(out, UINT, k);
    head(out, UINT, v);
}

fn bytes(out: &mut Vec<u8>, k: u64, b: &[u8]) {
    head(out, UINT, k);
    head(out, BYTES, b.len() as u64);
    out.extend_from_slice(b);
}

fn boolean(out: &mut Vec<u8>, k: u64, b: bool) {
    head(out, UINT, k);
    out.push((SIMPLE << 5) | if b { 21 } else { 20 });
}

const KIND_SET: u64 = 0;
const KIND_UPDATE: u64 = 1;
const KIND_NEW_WORDS: u64 = 2;

fn op_map(out: &mut Vec<u8>, k: u64, ask: &Ask) {
    head(out, UINT, k);
    match ask {
        Ask::Op(Op::Set { slot, key }) => {
            head(out, MAP, 4);
            uint(out, 1, KIND_SET);
            uint(out, 2, *slot as u64);
            bytes(out, 3, &key.verifier);
            bytes(out, 4, &key.key);
        }
        Ask::Op(Op::Update { key, reset }) => {
            head(out, MAP, 4);
            uint(out, 1, KIND_UPDATE);
            bytes(out, 3, &key.verifier);
            bytes(out, 4, &key.key);
            boolean(out, 5, *reset);
        }
        Ask::UpdateToNewWords { reset } => {
            head(out, MAP, 2);
            uint(out, 1, KIND_NEW_WORDS);
            boolean(out, 5, *reset);
        }
    }
}

impl Request {
    pub fn to_cbor(&self) -> Vec<u8> {
        let mut out = Vec::new();
        head(&mut out, MAP, 4);
        uint(&mut out, 1, VERSION);
        bytes(&mut out, 2, &self.owner);
        uint(&mut out, 3, self.number);
        op_map(&mut out, 4, &self.ask);
        out
    }

    pub fn from_cbor(b: &[u8]) -> Result<Request, Error> {
        let mut r = Reader { b, at: 0 };
        let mut m = r.map(&[1, 2, 3, 4])?;
        m.version(&mut r)?;
        let owner = m.address(&mut r, 2)?;
        let number = m.uint(&mut r, 3)?;
        m.key(&mut r, 4)?;
        let ask = read_op(&mut r, true)?;
        r.end()?;
        check_number(number)?;
        if let Ask::Op(op) = ask {
            op.check()?;
        }
        Ok(Request { owner, number, ask })
    }
}

impl Response {
    pub fn to_cbor(&self) -> Vec<u8> {
        let mut out = Vec::new();
        head(&mut out, MAP, if self.new_key_signature.is_some() { 8 } else { 7 });
        uint(&mut out, 1, VERSION);
        bytes(&mut out, 2, &self.owner);
        uint(&mut out, 3, self.number);
        op_map(&mut out, 4, &Ask::Op(self.op));
        bytes(&mut out, 5, &self.signer.verifier);
        bytes(&mut out, 6, &self.signer.key);
        bytes(&mut out, 7, &self.signature);
        if let Some(s) = &self.new_key_signature {
            bytes(&mut out, 8, s);
        }
        out
    }

    pub fn from_cbor(b: &[u8]) -> Result<Response, Error> {
        let mut r = Reader { b, at: 0 };
        let mut m = r.map(&[1, 2, 3, 4, 5, 6, 7, 8])?;
        m.version(&mut r)?;
        let owner = m.address(&mut r, 2)?;
        let number = m.uint(&mut r, 3)?;
        m.key(&mut r, 4)?;
        let Ask::Op(op) = read_op(&mut r, false)? else { unreachable!() };
        let verifier = m.address(&mut r, 5)?;
        let key = m.bytes32(&mut r, 6)?;
        let signature = m.bytes(&mut r, 7)?.to_vec();
        let new_key_signature = if m.left() { Some(m.bytes(&mut r, 8)?.to_vec()) } else { None };
        r.end()?;
        check_number(number)?;
        op.check()?;
        let signer = KeyRef { verifier, key };
        signer.check()?;
        Ok(Response { owner, number, op, signer, signature, new_key_signature })
    }
}

impl AdminKeyInfo {
    pub fn to_cbor(&self) -> Vec<u8> {
        let mut out = Vec::new();
        head(&mut out, MAP, 4);
        uint(&mut out, 1, VERSION);
        bytes(&mut out, 2, &self.key.verifier);
        bytes(&mut out, 3, &self.key.key);
        bytes(&mut out, 4, &self.owner);
        out
    }

    pub fn from_cbor(b: &[u8]) -> Result<AdminKeyInfo, Error> {
        let mut r = Reader { b, at: 0 };
        let mut m = r.map(&[1, 2, 3, 4])?;
        m.version(&mut r)?;
        let verifier = m.address(&mut r, 2)?;
        let key = m.bytes32(&mut r, 3)?;
        let owner = m.address(&mut r, 4)?;
        r.end()?;
        let key = KeyRef { verifier, key };
        if key.is_none() {
            return Err(Error::Invalid("an admin key can't be none"));
        }
        key.check()?;
        Ok(AdminKeyInfo { key, owner })
    }
}

fn read_op(r: &mut Reader, request: bool) -> Result<Ask, Error> {
    let (major, n) = r.head()?;
    if major != MAP || !(2..=4).contains(&n) {
        return Err(Error::Invalid("an operation is a map of 2 to 4 entries"));
    }
    r.expect_key(1)?;
    let kind = r.uint()?;
    match (kind, n) {
        (KIND_SET, 4) => {
            r.expect_key(2)?;
            let slot = r.uint()?;
            r.expect_key(3)?;
            let verifier = r.fixed::<20>()?;
            r.expect_key(4)?;
            let key = r.fixed::<32>()?;
            let slot = u8::try_from(slot).map_err(|_| Error::Invalid("a slot is 1, 2 or 3"))?;
            Ok(Ask::Op(Op::Set { slot, key: KeyRef { verifier, key } }))
        }
        (KIND_UPDATE, 4) => {
            r.expect_key(3)?;
            let verifier = r.fixed::<20>()?;
            r.expect_key(4)?;
            let key = r.fixed::<32>()?;
            r.expect_key(5)?;
            let reset = r.boolean()?;
            Ok(Ask::Op(Op::Update { key: KeyRef { verifier, key }, reset }))
        }
        (KIND_NEW_WORDS, 2) if request => {
            r.expect_key(5)?;
            Ok(Ask::UpdateToNewWords { reset: r.boolean()? })
        }
        _ => Err(Error::Invalid("an operation of an unknown kind, or with other fields")),
    }
}

/// A strict reader of the CBOR this module writes.
struct Reader<'a> {
    b: &'a [u8],
    at: usize,
}

/// A map's keys as they are read: in ascending order, the required first, then any optional.
struct MapKeys {
    keys: Vec<u64>,
    next: usize,
}

impl<'a> Reader<'a> {
    fn byte(&mut self) -> Result<u8, Error> {
        let v = *self.b.get(self.at).ok_or(Error::Invalid("the payload ends early"))?;
        self.at += 1;
        Ok(v)
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8], Error> {
        let end = self.at.checked_add(n).filter(|&e| e <= self.b.len()).ok_or(Error::Invalid("the payload ends early"))?;
        let s = &self.b[self.at..end];
        self.at = end;
        Ok(s)
    }

    /// A head: major type and argument, refused unless in its shortest form.
    fn head(&mut self) -> Result<(u8, u64), Error> {
        let first = self.byte()?;
        let (major, info) = (first >> 5, first & 0x1f);
        let v = match info {
            0..=23 => info as u64,
            24 => self.byte()? as u64,
            25 => u16::from_be_bytes(self.take(2)?.try_into().unwrap()) as u64,
            26 => u32::from_be_bytes(self.take(4)?.try_into().unwrap()) as u64,
            27 => u64::from_be_bytes(self.take(8)?.try_into().unwrap()),
            _ => return Err(Error::Invalid("CBOR of indefinite length or a reserved form")),
        };
        let shortest = match info {
            24 => v >= 24,
            25 => v > 0xff,
            26 => v > 0xffff,
            27 => v > 0xffff_ffff,
            _ => true,
        };
        if !shortest || (major == SIMPLE && info > 23) {
            return Err(Error::Invalid("CBOR not in its shortest form"));
        }
        Ok((major, v))
    }

    fn uint(&mut self) -> Result<u64, Error> {
        match self.head()? {
            (UINT, v) => Ok(v),
            _ => Err(Error::Invalid("a number was expected")),
        }
    }

    fn bytes(&mut self) -> Result<&'a [u8], Error> {
        match self.head()? {
            (BYTES, n) => self.take(usize::try_from(n).map_err(|_| Error::Invalid("a byte string too long"))?),
            _ => Err(Error::Invalid("a byte string was expected")),
        }
    }

    fn fixed<const N: usize>(&mut self) -> Result<[u8; N], Error> {
        self.bytes()?.try_into().map_err(|_| Error::Invalid("an address is 20 bytes and a key 32"))
    }

    fn boolean(&mut self) -> Result<bool, Error> {
        match self.head()? {
            (SIMPLE, 20) => Ok(false),
            (SIMPLE, 21) => Ok(true),
            _ => Err(Error::Invalid("true or false was expected")),
        }
    }

    fn expect_key(&mut self, k: u64) -> Result<(), Error> {
        if self.uint()? != k {
            return Err(Error::Invalid("a field is missing, unknown or out of order"));
        }
        Ok(())
    }

    /// A map whose keys are `keys` in order: all but the last of a longer list are required.
    fn map(&mut self, keys: &[u64]) -> Result<MapKeys, Error> {
        let (major, n) = self.head()?;
        if major != MAP {
            return Err(Error::Invalid("a payload is a map"));
        }
        let n = usize::try_from(n).map_err(|_| Error::Invalid("a map too long"))?;
        let required = if keys.len() == 8 { 7 } else { keys.len() };
        if n < required || n > keys.len() {
            return Err(Error::Invalid("a payload with fields missing or too many"));
        }
        Ok(MapKeys { keys: keys[..n].to_vec(), next: 0 })
    }

    fn end(&self) -> Result<(), Error> {
        if self.at != self.b.len() {
            return Err(Error::Invalid("bytes after the payload"));
        }
        Ok(())
    }
}

impl MapKeys {
    fn key(&mut self, r: &mut Reader, k: u64) -> Result<(), Error> {
        if self.keys.get(self.next) != Some(&k) {
            return Err(Error::Invalid("a field is missing, unknown or out of order"));
        }
        self.next += 1;
        r.expect_key(k)
    }

    fn left(&self) -> bool {
        self.next < self.keys.len()
    }

    fn version(&mut self, r: &mut Reader) -> Result<(), Error> {
        self.key(r, 1)?;
        if r.uint()? != VERSION {
            return Err(Error::Invalid("a payload of another version"));
        }
        Ok(())
    }

    fn uint(&mut self, r: &mut Reader, k: u64) -> Result<u64, Error> {
        self.key(r, k)?;
        r.uint()
    }

    fn address(&mut self, r: &mut Reader, k: u64) -> Result<[u8; 20], Error> {
        self.key(r, k)?;
        r.fixed::<20>()
    }

    fn bytes32(&mut self, r: &mut Reader, k: u64) -> Result<[u8; 32], Error> {
        self.key(r, k)?;
        r.fixed::<32>()
    }

    fn bytes<'a>(&mut self, r: &mut Reader<'a>, k: u64) -> Result<&'a [u8], Error> {
        self.key(r, k)?;
        r.bytes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hex::{decode, h20};
    use crate::keccak::keccak256;
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const OWNER: [u8; 20] = [0x11; 20];
    const V: [u8; 20] = h20("065259C4799A415065184B1e4d622517859A2adf");

    #[test]
    fn domains_are_the_strings_hashes() {
        assert_eq!(SLOT_DOMAIN, keccak256(b"Winterlock.owner.slot.v1"));
        assert_eq!(UPDATE_DOMAIN, keccak256(b"Winterlock.owner.update.v1"));
        assert_eq!(VERIFIER_F, V);
    }

    #[test]
    fn digests_are_abi_encodes() {
        // Foundry's cast: keccak(abi-encode("f(bytes32,address,uint64,uint8,address,bytes32)", ...))
        let k = KeyRef { verifier: V, key: [0xab; 32] };
        assert_eq!(digest(&OWNER, 7, &Op::Set { slot: 2, key: k }), h32("a1cc14c070d0a95cd83f3ed8abcabb60415c406bba3e63808e3cd0fe94827c37"));
        assert_eq!(digest(&OWNER, 8, &Op::Set { slot: 3, key: KeyRef::NONE }), h32("3bdbb1031f94352c20433efa45c48299bf0804c2665a82512191526bcd8afb75"));
        assert_eq!(digest(&OWNER, u64::MAX, &Op::Update { key: k, reset: true }), h32("f38a9d018ba486d864b2b32b23147ad0bb4044f7e6cd64fa798fed8ab3a5f5f8"));
    }

    /// AdminOwner's test_addressVector (formal-owner 8ec1cfc), and Foundry's cast create2 with the
    /// 128 bytes written out by hand
    #[test]
    fn the_owners_address() {
        assert_eq!(OWNER_SALT, keccak256(b"Winterlock.owner.v1"));
        let k = KeyRef { verifier: V, key: [0xab; 32] };
        let init = owner_init_code(&k, &OWNER_CODE);
        assert_eq!(&init[..33], &[&[0x7f][..], &V, &[0; 12]].concat()[..]);
        assert_eq!(&init[93..113], &OWNER_CODE);
        assert_eq!(owner_address(&k).unwrap(), h20("9d43dD3A6D95051Ef60A487238E16609de191866"));
        assert!(owner_address(&KeyRef::NONE).is_err());
    }

    #[test]
    fn a_request_in_bytes() {
        let req = Request { owner: OWNER, number: 7, ask: Ask::Op(Op::Set { slot: 2, key: KeyRef { verifier: V, key: [0xab; 32] } }) };
        let mut want = decode("a4010102540000000000000000000000000000000000000000030704a40100020203540000000000000000000000000000000000000000045820").unwrap();
        want[5..25].copy_from_slice(&OWNER);
        want[35..55].copy_from_slice(&V);
        want.extend_from_slice(&[0xab; 32]);
        assert_eq!(req.to_cbor(), want);
        assert_eq!(Request::from_cbor(&want), Ok(req));
    }

    #[test]
    fn payloads_round_trip() {
        let k = KeyRef::f([0x42; 32]);
        for ask in [
            Ask::Op(Op::Set { slot: 1, key: k }),
            Ask::Op(Op::Set { slot: 3, key: KeyRef::NONE }),
            Ask::Op(Op::Update { key: k, reset: false }),
            Ask::UpdateToNewWords { reset: true },
        ] {
            let req = Request { owner: OWNER, number: LAST_NUMBER, ask };
            assert_eq!(Request::from_cbor(&req.to_cbor()), Ok(req));
        }
        let resp = Response { owner: OWNER, number: 3, op: Op::Update { key: k, reset: true }, signer: KeyRef::f([1; 32]), signature: alloc::vec![9; 4660], new_key_signature: Some(alloc::vec![8; 4660]) };
        assert_eq!(Response::from_cbor(&resp.to_cbor()), Ok(resp.clone()));
        let one = Response { new_key_signature: None, ..resp };
        assert_eq!(Response::from_cbor(&one.to_cbor()), Ok(one));
        let info = AdminKeyInfo { key: k, owner: OWNER };
        assert_eq!(AdminKeyInfo::from_cbor(&info.to_cbor()), Ok(info));
    }

    #[test]
    fn reading_is_strict() {
        let req = Request { owner: OWNER, number: 5, ask: Ask::Op(Op::Set { slot: 1, key: KeyRef::NONE }) };
        let good = req.to_cbor();
        let bad = |b: &[u8]| Request::from_cbor(b).is_err();
        // trailing bytes, cut short, another version
        assert!(bad(&[&good[..], &[0]].concat()));
        assert!(bad(&good[..good.len() - 1]));
        let mut v2 = good.clone();
        v2[2] = 2;
        assert!(bad(&v2));
        // the number 5 in a longer head than needed (0x18 0x05)
        let at = good.iter().position(|&b| b == 0x03).unwrap() + 1;
        assert!(bad(&[&good[..at], &[0x18, 0x05], &good[at + 1..]].concat()));
        // a slot of 0 or 4, a half-empty key, an update to no key, new words in a response
        let slot = |s: u8| Request { ask: Ask::Op(Op::Set { slot: s, key: KeyRef::NONE }), ..req }.to_cbor();
        assert!(bad(&slot(0)) && bad(&slot(4)) && !bad(&slot(3)));
        let half = Request { ask: Ask::Op(Op::Set { slot: 1, key: KeyRef { verifier: V, key: [0; 32] } }), ..req }.to_cbor();
        assert!(bad(&half));
        let none = Request { ask: Ask::Op(Op::Update { key: KeyRef::NONE, reset: true }), ..req }.to_cbor();
        assert!(bad(&none));
        // numbers 0 and 2^24 are no operation's
        let numbered = |n: u64| Request { number: n, ..req }.to_cbor();
        assert!(bad(&numbered(0)) && bad(&numbered(LAST_NUMBER + 1)) && !bad(&numbered(LAST_NUMBER)));
        // a request isn't a response, nor an admin key
        assert!(Response::from_cbor(&good).is_err() && AdminKeyInfo::from_cbor(&good).is_err());
    }

    #[test]
    fn the_admin_key_signs_and_its_signatures_check() {
        let admin = admin_key(&[0; 16]).unwrap();
        let new = admin_key(&[7; 16]).unwrap();
        let me = KeyRef::f(admin.public_key());
        let info = admin_key_info(&admin).unwrap();
        assert_eq!(info.key, me);
        assert_eq!(info.owner, owner_address(&me).unwrap());

        // a slot setting: one signature, for the first number
        let device = KeyRef::f([0x42; 32]);
        let req = Request { owner: info.owner, number: 1, ask: Ask::Op(Op::Set { slot: 2, key: device }) };
        assert!(sign(&admin, &Request { number: 0, ..req }, None).is_err());
        let resp = sign(&admin, &req, None).unwrap();
        assert_eq!((resp.op, resp.signer, resp.signature.len()), (Op::Set { slot: 2, key: device }, me, leansphincs_f::SIG_BYTES));
        assert_eq!(check(&resp), Ok(Checked { signature: true, new_key: None }));
        // the signature is the digest's, not another operation's
        let moved = Response { op: Op::Set { slot: 3, key: device }, ..resp.clone() };
        assert_eq!(check(&moved).unwrap().signature, false);

        // an update to new words: both keys sign, and the response names the new key
        let up = sign(&admin, &Request { owner: info.owner, number: 2, ask: Ask::UpdateToNewWords { reset: true } }, Some(&new)).unwrap();
        assert_eq!(up.op, Op::Update { key: KeyRef::f(new.public_key()), reset: true });
        assert_eq!(check(&up), Ok(Checked { signature: true, new_key: Some(true) }));
        assert!(sign(&admin, &Request { owner: info.owner, number: 2, ask: Ask::UpdateToNewWords { reset: true } }, None).is_err());

        // a reset that keeps the key: one signature, no second needed
        let keep = sign(&admin, &Request { owner: info.owner, number: 3, ask: Ask::Op(Op::Update { key: me, reset: true }) }, None).unwrap();
        assert_eq!(check(&keep), Ok(Checked { signature: true, new_key: None }));
        // an update to a key held elsewhere: the admin key's half only, and the check says so
        let half = sign(&admin, &Request { owner: info.owner, number: 4, ask: Ask::Op(Op::Update { key: device, reset: false }) }, None).unwrap();
        assert_eq!(check(&half), Ok(Checked { signature: true, new_key: Some(false) }));
    }
}
