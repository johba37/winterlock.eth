//! The offline admin device's Rust side, for the Android app through UniFFI: 12-word phrases, the
//! admin key, the admin messages of `winterlock_core::admin` (provisional, as that module says),
//! and the QR payloads as Blockchain Commons URs, fountain-coded when they are long.
//!
//! The app keeps no words: a session makes the admin key from the words typed, signs, and drops
//! it. Nothing here reads a clock, a file or the network.

use std::fmt;
use std::sync::{Arc, Mutex};

use winterlock_core::admin::{self, Ask, KeyRef, Op};
use winterlock_core::{hex, leansphincs_f, phrase};

uniffi::setup_scaffolding!();

/// The UR types of the three payloads.
pub const REQUEST_TYPE: &str = "winterlock-admin-request";
pub const SIGNATURE_TYPE: &str = "winterlock-admin-signature";
pub const KEY_TYPE: &str = "winterlock-admin-key";
/// Bytes of the payload in each part of an animated QR code: with the part's header and
/// bytewords' two letters a byte, about 470 characters, a QR code of version 13 to 15.
pub const FRAGMENT_BYTES: usize = 200;

/// Why something was refused, in words for the screen.
#[derive(Debug, uniffi::Error)]
#[uniffi(flat_error)]
pub enum AdminError {
    /// The words as typed: which word, or the checksum.
    Words(String),
    /// A QR code's payload.
    Payload(String),
    /// The key or the signing.
    Key(String),
    /// The phone's list of what it signed doesn't read as it was written: it signs nothing.
    Log(String),
}

impl fmt::Display for AdminError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AdminError::Words(m) | AdminError::Payload(m) | AdminError::Key(m) | AdminError::Log(m) => f.write_str(m),
        }
    }
}

fn words_err(e: phrase::PhraseError) -> AdminError {
    AdminError::Words(e.to_string())
}

fn seed16(seed: &[u8]) -> Result<[u8; 16], AdminError> {
    seed.try_into().map_err(|_| AdminError::Words("a 12-word phrase holds 16 bytes".into()))
}

// --- words ---

/// The 12 words of 16 random bytes (the phone's SecureRandom).
#[uniffi::export]
pub fn words_of_seed(seed: Vec<u8>) -> Result<Vec<String>, AdminError> {
    Ok(phrase::to_phrase_12(&seed16(&seed)?).iter().map(|w| w.to_string()).collect())
}

/// The 16-byte seed of 12 words as typed (abbreviations of four letters or more, any case,
/// numbering and punctuation), or what is wrong with them.
#[uniffi::export]
pub fn seed_of_words(text: String) -> Result<Vec<u8>, AdminError> {
    Ok(phrase::to_seed_12(&text).map_err(words_err)?.to_vec())
}

/// Whether `answer` is word `position` (1 to 12) of `words`, as typed: the backup check.
#[uniffi::export]
pub fn word_matches(words: Vec<String>, position: u32, answer: String) -> bool {
    position >= 1 && phrase::matches(&words.iter().map(String::as_str).collect::<Vec<_>>(), position as usize, &answer)
}

/// The list's words that start with `prefix`, at most `limit`, for typing help.
#[uniffi::export]
pub fn words_starting(prefix: String, limit: u32) -> Vec<String> {
    let p = prefix.trim().to_lowercase();
    if p.is_empty() {
        return Vec::new();
    }
    phrase::wordlist().iter().filter(|w| w.starts_with(&p)).take(limit as usize).map(|w| w.to_string()).collect()
}

/// The 16 bytes of a CompactSeedQR for 12 words: the code's byte-mode data itself.
#[uniffi::export]
pub fn seed_of_compact_seed_qr(data: Vec<u8>) -> Result<Vec<u8>, AdminError> {
    if data.len() != 16 {
        return Err(AdminError::Words(format!("a CompactSeedQR of 12 words holds 16 bytes; this one holds {}", data.len())));
    }
    Ok(data)
}

/// The 16-byte seed of a standard SeedQR of 12 words: 48 digits, each word's number in the list
/// in four.
#[uniffi::export]
pub fn seed_of_seed_qr(digits: String) -> Result<Vec<u8>, AdminError> {
    let d = digits.trim();
    if d.len() != 48 || !d.bytes().all(|b| b.is_ascii_digit()) {
        return Err(AdminError::Words("a SeedQR of 12 words holds 48 digits".into()));
    }
    let list = phrase::wordlist();
    let mut words = [""; phrase::WORDS_12];
    for (i, w) in words.iter_mut().enumerate() {
        let n: usize = d[4 * i..4 * i + 4].parse().expect("four digits");
        *w = list.get(n).ok_or_else(|| AdminError::Words(format!("word {} of this SeedQR is number {n}; the list has 2048", i + 1)))?;
    }
    Ok(phrase::from_words_12(&words).map_err(words_err)?.to_vec())
}

// --- the admin key ---

/// A key (verifier and key) and the owner it makes, as text for the screen.
#[derive(Debug, Clone, uniffi::Record)]
pub struct KeyView {
    pub verifier: String,
    pub key: String,
    /// The owner's address (provisional contracts).
    pub owner: String,
}

/// The admin key of a session: made from the words typed, dropped with the session.
#[derive(uniffi::Object)]
pub struct AdminKey {
    key: leansphincs_f::Key,
    owner: [u8; 20],
}

#[uniffi::export]
impl AdminKey {
    /// The admin key of 12 words' 16-byte seed. Takes a while: run it off the main thread.
    #[uniffi::constructor]
    pub fn from_seed(mut seed: Vec<u8>) -> Result<Arc<AdminKey>, AdminError> {
        let s = seed16(&seed);
        seed.fill(0);
        let mut s = s?;
        let key = admin::admin_key(&s).map_err(|e| AdminError::Key(e.to_string()));
        s.fill(0);
        let key = key?;
        let owner = admin::owner_address(&KeyRef::f(key.public_key())).map_err(|e| AdminError::Key(e.to_string()))?;
        Ok(Arc::new(AdminKey { key, owner }))
    }

    pub fn view(&self) -> KeyView {
        KeyView { verifier: hex::encode0x(&admin::VERIFIER_F), key: hex::encode0x(&self.key.public_key()), owner: checksummed(&self.owner) }
    }

    /// The setup QR code: ur:winterlock-admin-key, one part.
    pub fn key_ur(&self) -> String {
        let info = admin::AdminKeyInfo { key: KeyRef::f(self.key.public_key()), owner: self.owner };
        ur::ur::encode(&info.to_cbor(), &ur::Type::Custom(KEY_TYPE)).to_uppercase()
    }

    /// What signing `req` with this key means.
    pub fn plan(&self, req: Arc<Request>) -> Plan {
        let me = KeyRef::f(self.key.public_key());
        let kind = match req.inner.ask {
            Ask::Op(Op::Set { .. }) => PlanKind::OneSignature,
            Ask::Op(Op::Update { key, .. }) if key == me => PlanKind::OneSignature,
            Ask::Op(Op::Update { .. }) => PlanKind::NewKeyElsewhere,
            Ask::UpdateToNewWords { .. } => PlanKind::NewWords,
            Ask::AsNewKey { .. } => PlanKind::AsNewKey,
        };
        Plan { kind, owner_is_these_words: req.inner.owner == self.owner }
    }

    /// Signs `req`; `new_key` is the new words' key for an update to new words. An update as the new
    /// key is signed by these words' key alone, and refused for the owner it already is the admin key
    /// of (the core's `admin::sign`). The signatures are checked before they are released.
    pub fn sign(&self, req: Arc<Request>, new_key: Option<Arc<AdminKey>>) -> Result<Arc<Signed>, AdminError> {
        let resp = admin::sign(&self.key, &req.inner, new_key.as_ref().map(|k| &k.key)).map_err(|e| AdminError::Key(e.to_string()))?;
        Signed::new(resp.to_cbor())
    }
}

/// How a request is signed on this device.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum PlanKind {
    /// The admin key's signature is all it takes.
    OneSignature,
    /// New words are made here; the current and the new key sign.
    NewWords,
    /// An update to a key held elsewhere: this device gives only the current key's signature.
    NewKeyElsewhere,
    /// An update of the owner's admin key to these words' key, held elsewhere now (in a browser,
    /// on a board): this device gives only the new key's signature, and the computer joins it
    /// with the current key's.
    AsNewKey,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct Plan {
    pub kind: PlanKind,
    /// The request's owner is the address these words make (their first admin key's). After an
    /// update to new words it no longer is, and the member compares the address with their note.
    pub owner_is_these_words: bool,
}

// --- requests ---

/// A request read from a QR code.
#[derive(Debug, uniffi::Object)]
pub struct Request {
    inner: admin::Request,
}

/// What a request asks, as text for the screen.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum RequestKind {
    /// Slot `slot` holds a key.
    SetSlot,
    /// Slot `slot` becomes empty.
    EmptySlot,
    /// The admin key becomes another, given.
    Update,
    /// The admin key becomes new words' key, made here.
    UpdateToNewWords,
    /// The admin key becomes this phone's words' key: this phone signs as the new key.
    AsNewKey,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct RequestView {
    pub owner: String,
    pub number: u64,
    pub kind: RequestKind,
    pub slot: u8,
    pub verifier: String,
    pub key: String,
    pub reset: bool,
    /// For a slot that gets a key: the pairing check code, five words the online device shows too.
    pub check_code: String,
    /// For a slot's operation: the key it expects in the slot when it applies; `was_empty` if it
    /// expects the slot empty. If the slot holds anything else then, nothing changes and the number
    /// is used up.
    pub was_empty: bool,
    pub was_verifier: String,
    pub was_key: String,
}

/// A request from its QR code's text: ur:winterlock-admin-request, one part.
#[uniffi::export]
pub fn read_request(text: String) -> Result<Arc<Request>, AdminError> {
    let cbor = single_part(&text, REQUEST_TYPE)?;
    let inner = admin::Request::from_cbor(&cbor).map_err(|e| AdminError::Payload(e.to_string()))?;
    Ok(Arc::new(Request { inner }))
}

#[uniffi::export]
impl Request {
    pub fn view(&self) -> RequestView {
        let r = &self.inner;
        let (kind, slot, key, reset, was) = match r.ask {
            Ask::Op(Op::Set { slot, was, key }) if key.is_none() => (RequestKind::EmptySlot, slot, key, false, was),
            Ask::Op(Op::Set { slot, was, key }) => (RequestKind::SetSlot, slot, key, false, was),
            Ask::Op(Op::Update { key, reset }) => (RequestKind::Update, 0, key, reset, KeyRef::NONE),
            Ask::UpdateToNewWords { reset } => (RequestKind::UpdateToNewWords, 0, KeyRef::NONE, reset, KeyRef::NONE),
            // the new key is the signing device's own, which the request doesn't name
            Ask::AsNewKey { reset } => (RequestKind::AsNewKey, 0, KeyRef::NONE, reset, KeyRef::NONE),
        };
        let check_code = if kind == RequestKind::SetSlot { phrase::check_code_text(&r.owner, slot, &key.key) } else { String::new() };
        RequestView {
            owner: checksummed(&r.owner),
            number: r.number,
            kind,
            slot,
            verifier: hex::encode0x(&key.verifier),
            key: hex::encode0x(&key.key),
            reset,
            check_code,
            was_empty: was.is_none(),
            was_verifier: hex::encode0x(&was.verifier),
            was_key: hex::encode0x(&was.key),
        }
    }
}

// --- the answer ---

/// A signed answer, shown as an animated QR code: one part after another, fountain-coded, so that
/// a scanner that misses some parts still completes.
#[derive(uniffi::Object)]
pub struct Signed {
    cbor: Vec<u8>,
    encoder: Mutex<ur::Encoder<'static>>,
}

impl Signed {
    fn new(cbor: Vec<u8>) -> Result<Arc<Signed>, AdminError> {
        let encoder = ur::Encoder::new(&cbor, FRAGMENT_BYTES, SIGNATURE_TYPE).map_err(|e| AdminError::Payload(e.to_string()))?;
        Ok(Arc::new(Signed { cbor, encoder: Mutex::new(encoder) }))
    }
}

#[uniffi::export]
impl Signed {
    /// The parts the answer is split into (the scanner needs about these many, a few more if it
    /// misses some).
    pub fn fragments(&self) -> u32 {
        self.encoder.lock().unwrap().fragment_count() as u32
    }

    /// The next part's text, in capitals (a QR code's alphanumeric mode).
    pub fn next_part(&self) -> String {
        self.encoder.lock().unwrap().next_part().expect("a part of an encoder that was made").to_uppercase()
    }

    /// The answer's bytes (for a file, or a test).
    pub fn bytes(&self) -> Vec<u8> {
        self.cbor.clone()
    }
}

// --- the phone's log ---
//
// The phone keeps what it signed, as the board keeps its per-number log: under each signing key,
// owner and number, one operation. A request under a number this key signed another operation
// for, for that owner, is refused before it is shown to sign, and the phone says what it signed
// there and shows that answer again. Each answer goes in the log, and the write is finished, before
// the answer is shown: no answer leaves the phone unlogged. The same request again is signed again
// (the same operation). The log holds requests and answers: public keys, owners, operations and
// signatures, nothing secret. A reinstall, cleared app data or a second phone with the same words
// starts with an empty log, as a second board does.
//
// The file is never appended to: each write makes the whole new log (`log_text`) in a file of its
// own and puts it in the log's place at once (the app: synced, renamed over, the folder synced). A
// cut can only leave that other file, never read as the log. So the log reads as written or not at
// all: a line that doesn't read is damage, not a cut, and a damaged log (`read_log`'s error) signs
// nothing for any key, as the board signs nothing from a log it can't read, until it is emptied.

/// One operation this phone signed, with the answer it showed.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct Logged {
    /// The public key that signed it, 0x hex: the session's words', or new words' as the new key.
    pub signer: String,
    /// The owner, checksummed.
    pub owner: String,
    pub number: u64,
    /// What the key signed: the operation under that owner and number (`admin::digest`), 0x hex.
    pub digest: String,
    /// The request as it came (its CBOR), to say what was signed.
    pub request: Vec<u8>,
    /// The answer as it was shown (its CBOR), to show it again: an update to new words can't be
    /// signed again once the new words are forgotten.
    pub answer: Vec<u8>,
}

#[uniffi::export]
impl AdminKey {
    /// The record in `log` that refuses `req` for this key: one under the same owner and number for
    /// another operation. An update to new words names a key not made yet, so any record under its
    /// number refuses it. None: sign it.
    pub fn log_clash(&self, log: Vec<Logged>, req: Arc<Request>) -> Option<Logged> {
        let me = KeyRef::f(self.key.public_key());
        let r = &req.inner;
        let d = r.ask.op_for(&me).map(|op| hex::encode0x(&admin::digest(&r.owner, r.number, &op)));
        let place = Logged { signer: hex::encode0x(&me.key), owner: checksummed(&r.owner), number: r.number, digest: String::new(), request: vec![], answer: vec![] };
        log.into_iter().find(|l| same_place(l, &place) && d.as_ref().is_none_or(|d| !d.eq_ignore_ascii_case(&l.digest)))
    }

    /// The records `signed`, this key's answer to `req`, goes in the log as: under the key that
    /// signed, and under the new key too when the answer carries its signature of the same operation
    /// (new words).
    pub fn log_records(&self, req: Arc<Request>, signed: Arc<Signed>) -> Result<Vec<Logged>, AdminError> {
        let resp = admin::Response::from_cbor(&signed.cbor).map_err(|e| AdminError::Payload(e.to_string()))?;
        if resp.owner != req.inner.owner || resp.number != req.inner.number || resp.signer.key != self.key.public_key() {
            return Err(AdminError::Payload("this answer isn't this key's answer to this request".into()));
        }
        let d = hex::encode0x(&admin::digest(&resp.owner, resp.number, &resp.op));
        let rec = |k: &[u8; 32]| Logged { signer: hex::encode0x(k), owner: checksummed(&resp.owner), number: resp.number, digest: d.clone(), request: req.inner.to_cbor(), answer: signed.cbor.clone() };
        let mut out = vec![rec(&resp.signer.key)];
        if let (Op::Update { key, .. }, Some(_)) = (resp.op, &resp.new_key_signature) {
            if key != resp.signer {
                out.push(rec(&key.key));
            }
        }
        Ok(out)
    }

    /// Whether this session's words signed `rec`.
    pub fn signed(&self, rec: Logged) -> bool {
        rec.signer.eq_ignore_ascii_case(&hex::encode0x(&self.key.public_key()))
    }
}

/// The records of `records` the log doesn't hold yet: the ones the phone writes before it shows the
/// answer. Records under a place the log holds for another operation aren't left out: they are a
/// clash, and `log_clash` refused the request before it was signed.
#[uniffi::export]
pub fn log_new(log: Vec<Logged>, records: Vec<Logged>) -> Vec<Logged> {
    records.into_iter().filter(|r| !log.iter().any(|l| same_place(l, r) && l.digest.eq_ignore_ascii_case(&r.digest))).collect()
}

fn same_place(a: &Logged, b: &Logged) -> bool {
    a.signer.eq_ignore_ascii_case(&b.signer) && a.owner.eq_ignore_ascii_case(&b.owner) && a.number == b.number
}

/// A record as one line of the log's file: signer, owner, number, digest, request and answer, by
/// spaces, then the check: keccak-256 of the line's text before it, so that a byte changed
/// anywhere in the line, in a signature too, is found.
#[uniffi::export]
pub fn log_line(rec: Logged) -> String {
    let text = format!("{} {} {} {} {} {}", rec.signer, rec.owner, rec.number, rec.digest, hex::encode0x(&rec.request), hex::encode0x(&rec.answer));
    let check = hex::encode0x(&winterlock_core::keccak::keccak256(text.as_bytes()));
    format!("{text} {check}\n")
}

/// The whole log's text, as a write puts it in the log's place: one line a record, in order, then
/// the end line, "end <records> <keccak-256 of every byte before it>", so that a line taken out or
/// the file cut at a line's end is found too.
#[uniffi::export]
pub fn log_text(records: Vec<Logged>) -> String {
    let n = records.len();
    let body: String = records.into_iter().map(log_line).collect();
    let end = hex::encode0x(&winterlock_core::keccak::keccak256(body.as_bytes()));
    format!("{body}end {n} {end}\n")
}

/// The log as the phone finds it: its file's text (None: no file), and whether the marker is
/// there. Before the first signature the phone writes the empty log (`log_text` of no records,
/// whole, as every write), then the marker, both synced. Neither: a fresh app (or one whose data
/// was cleared, which removes both), an empty log. The log without the marker: a stop between the
/// two, which reads as the log. The marker without the log: only a fault, the file gone; an empty
/// log is the one state in which the phone signs anything, so that is damage. It doesn't help
/// against someone who removes both.
#[uniffi::export]
pub fn read_log_file(text: Option<String>, started: bool) -> Result<Vec<Logged>, AdminError> {
    match (text, started) {
        (Some(t), _) => read_log(t),
        (None, false) => Ok(vec![]),
        (None, true) => Err(AdminError::Log(
            "This phone's list of what it signed is damaged: its file is missing. It signs nothing until the list is emptied.".into(),
        )),
    }
}

/// The log's file (it exists: a write made it). It reads only as `log_text` wrote it: every record
/// line exactly a record's line (`log_line`), then the end line, whose count and hash hold. Anything
/// else is damage (the log is never appended to, so no cut can be in it), and the phone signs
/// nothing: the error says what doesn't read.
#[uniffi::export]
pub fn read_log(text: String) -> Result<Vec<Logged>, AdminError> {
    let damaged = |what: String| AdminError::Log(format!("This phone's list of what it signed is damaged: {what}. It signs nothing until the list is emptied."));
    let Some(body_end) = text.strip_suffix('\n').map(|t| t.rfind('\n').map_or(0, |i| i + 1)) else {
        return Err(damaged("it doesn't end as it was written".into()));
    };
    let (body, end) = text.split_at(body_end);
    let records = body.split_terminator('\n').enumerate().map(|(i, l)| read_line(l).ok_or_else(|| damaged(format!("line {} doesn't read", i + 1)))).collect::<Result<Vec<_>, _>>()?;
    let check = hex::encode0x(&winterlock_core::keccak::keccak256(body.as_bytes()));
    if end != format!("end {} {check}\n", records.len()) {
        return Err(damaged("its end line doesn't match its records: one may be missing".into()));
    }
    Ok(records)
}

/// A line read back: only if it is exactly `log_line` of the record it gives (without the line's
/// end), its check holds, and that record holds together: its request and answer decode whole (the
/// decoders refuse bytes after the payload), are for one owner, number and operation, and its
/// signer and digest are the answer's.
fn read_line(l: &str) -> Option<Logged> {
    let f: Vec<&str> = l.split(' ').collect();
    let [signer, _, _, _, request, answer, _] = f[..] else { return None };
    let signer: [u8; 32] = hex::decode(signer)?.try_into().ok()?;
    let (request, answer) = (hex::decode(request)?, hex::decode(answer)?);
    let req = admin::Request::from_cbor(&request).ok()?;
    let resp = admin::Response::from_cbor(&answer).ok()?;
    let new_key = match (resp.op, &resp.new_key_signature) {
        (Op::Update { key, .. }, Some(_)) => Some(key.key),
        _ => None,
    };
    let same_op = match (req.ask, resp.op) {
        (Ask::Op(op), _) => op == resp.op,
        (Ask::AsNewKey { reset }, Op::Update { key, reset: r }) => key == resp.signer && reset == r,
        (Ask::UpdateToNewWords { reset }, Op::Update { reset: r, .. }) => reset == r && new_key.is_some(),
        _ => false,
    };
    if req.owner != resp.owner || req.number != resp.number || !same_op || (signer != resp.signer.key && Some(signer) != new_key) {
        return None;
    }
    let digest = hex::encode0x(&admin::digest(&resp.owner, resp.number, &resp.op));
    let rec = Logged { signer: hex::encode0x(&signer), owner: checksummed(&resp.owner), number: resp.number, digest, request, answer };
    (log_line(rec.clone()).strip_suffix('\n') == Some(l)).then_some(rec)
}

/// A logged record's request: what it asked, to show what was signed.
#[uniffi::export]
pub fn logged_request(rec: Logged) -> Result<Arc<Request>, AdminError> {
    let inner = admin::Request::from_cbor(&rec.request).map_err(|e| AdminError::Payload(e.to_string()))?;
    Ok(Arc::new(Request { inner }))
}

/// A logged record's answer, to show again as it was shown.
#[uniffi::export]
pub fn logged_answer(rec: Logged) -> Result<Arc<Signed>, AdminError> {
    Signed::new(rec.answer)
}

// --- helpers ---

/// The payload of a one-part UR of `ur_type`.
pub fn single_part(text: &str, ur_type: &str) -> Result<Vec<u8>, AdminError> {
    let t = text.trim().to_ascii_lowercase();
    let prefix = format!("ur:{ur_type}/");
    if !t.starts_with(&prefix) {
        return Err(AdminError::Payload(format!("this QR code isn't a {ur_type}")));
    }
    match ur::ur::decode(&t) {
        Ok((ur::ur::Kind::SinglePart, data)) => Ok(data),
        Ok((ur::ur::Kind::MultiPart, _)) => Err(AdminError::Payload("a request fits one QR code; this is a part of several".into())),
        Err(e) => Err(AdminError::Payload(format!("the QR code's text is damaged: {e}"))),
    }
}

/// An address with EIP-55's checksum capitals.
pub fn checksummed(a: &[u8; 20]) -> String {
    let lower = hex::encode(a);
    let h = winterlock_core::keccak::keccak256(lower.as_bytes());
    let mut out = String::from("0x");
    for (i, c) in lower.chars().enumerate() {
        let nibble = (h[i / 2] >> (if i % 2 == 0 { 4 } else { 0 })) & 0xf;
        out.push(if c.is_ascii_alphabetic() && nibble >= 8 { c.to_ascii_uppercase() } else { c });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request_ur(r: &admin::Request) -> String {
        ur::ur::encode(&r.to_cbor(), &ur::Type::Custom(REQUEST_TYPE)).to_uppercase()
    }

    fn request(owner: [u8; 20], number: u64, ask: Ask) -> Arc<Request> {
        Arc::new(Request { inner: admin::Request { owner, number, ask } })
    }

    /// Signs `req` as the phone does: refused on a clash, else signed and logged.
    fn sign_logged(log: &mut Vec<Logged>, k: &AdminKey, req: Arc<Request>, new_key: Option<Arc<AdminKey>>) -> Result<Arc<Signed>, Logged> {
        if let Some(c) = k.log_clash(log.clone(), req.clone()) {
            return Err(c);
        }
        let signed = k.sign(req.clone(), new_key).unwrap();
        let recs = k.log_records(req, signed.clone()).unwrap();
        log.extend(log_new(log.clone(), recs));
        Ok(signed)
    }

    #[test]
    fn the_log_takes_one_operation_per_key_owner_and_number() {
        let k = AdminKey::from_seed(vec![3; 16]).unwrap();
        let owner = [0x11; 20];
        let set = |slot: u8| Ask::Op(Op::Set { slot, was: KeyRef::NONE, key: KeyRef::f([0x44; 32]) });
        let mut log = vec![];
        let first = sign_logged(&mut log, &k, request(owner, 5, set(1)), None).unwrap();
        assert_eq!(log.len(), 1);
        assert!(k.signed(log[0].clone()));
        // the same request again: signed again, the same answer, nothing new in the log
        let again = sign_logged(&mut log, &k, request(owner, 5, set(1)), None).unwrap();
        assert_eq!(again.bytes(), first.bytes());
        assert_eq!(log.len(), 1);
        // another operation under that number: refused, naming what was signed there, whose answer shows again
        let Err(c) = sign_logged(&mut log, &k, request(owner, 5, set(2)), None) else { panic!("signed under a number it signed for") };
        assert_eq!(c, log[0]);
        assert_eq!(logged_answer(c.clone()).unwrap().bytes(), first.bytes());
        assert_eq!(logged_request(c).unwrap().view().slot, 1);
        // another number, another owner, another key: signed
        sign_logged(&mut log, &k, request(owner, 6, set(2)), None).unwrap();
        sign_logged(&mut log, &k, request([0x12; 20], 5, set(2)), None).unwrap();
        let k2 = AdminKey::from_seed(vec![4; 16]).unwrap();
        sign_logged(&mut log, &k2, request(owner, 5, set(2)), None).unwrap();
        assert_eq!(log.len(), 4);
        // an answer that isn't this key's to this request doesn't go in
        assert!(k2.log_records(request(owner, 5, set(1)), first).is_err());
    }

    #[test]
    fn new_words_log_both_keys_and_the_file_reads_back() {
        let k = AdminKey::from_seed(vec![3; 16]).unwrap();
        let n = AdminKey::from_seed(vec![5; 16]).unwrap();
        let owner = admin::owner_address(&KeyRef::f(k.key.public_key())).unwrap();
        let mut log = vec![];
        let up = request(owner, 2, Ask::UpdateToNewWords { reset: false });
        sign_logged(&mut log, &k, up.clone(), Some(n.clone())).unwrap();
        assert_eq!(log.len(), 2);
        assert!(k.signed(log[0].clone()) && n.signed(log[1].clone()));
        assert_eq!(log[0].digest, log[1].digest);
        // new words again under that number: refused, whatever the words
        assert!(sign_logged(&mut log, &k, up, Some(AdminKey::from_seed(vec![6; 16]).unwrap())).is_err());
        // the half as the new key goes under the phone's own key
        let o2 = [0x22; 20];
        sign_logged(&mut log, &n, request(o2, 3, Ask::AsNewKey { reset: false }), None).unwrap();
        assert!(n.signed(log[2].clone()));
        assert!(sign_logged(&mut log, &n, request(o2, 3, Ask::Op(Op::Set { slot: 1, was: KeyRef::f([0x44; 32]), key: KeyRef::NONE })), None).is_err());
        // the file: one line each, read as written
        let lines: Vec<String> = log.iter().map(|r| log_line(r.clone())).collect();
        let whole = log_text(log.clone());
        assert!(whole.starts_with(&lines.concat()) && whole.lines().count() == 4);
        assert_eq!(read_log(whole.clone()).unwrap(), log);
        assert!(read_log(log_text(vec![])).unwrap().is_empty());
        // the three states of a phone without a log's file, and one with it
        assert!(read_log_file(None, false).unwrap().is_empty());
        assert!(matches!(read_log_file(None, true), Err(AdminError::Log(m)) if m.contains("its file is missing")));
        assert_eq!(read_log_file(Some(whole.clone()), true).unwrap(), log);
        let damaged = |t: String| matches!(read_log(t), Err(AdminError::Log(_)));
        let with_end = |ls: &[String]| {
            let body = ls.concat();
            format!("{body}end {} {}\n", ls.len(), hex::encode0x(&winterlock_core::keccak::keccak256(body.as_bytes())))
        };
        assert_eq!(with_end(&lines), whole);
        // another signer in a line, even with an end line made for it: its check no longer holds,
        // even for the new key, whose signature the answer carries
        assert!(damaged(with_end(&[lines[0].replacen(&log[0].signer, &log[1].signer, 1)])));
        assert!(damaged(with_end(&[lines[0].replacen(&log[0].signer, &format!("0x{}", "77".repeat(32)), 1)])));
        assert!(damaged(with_end(&[lines[0].to_uppercase().replace("0X", "0x")])));
        assert!(damaged(with_end(&[lines[0].replacen(" 2 ", " 3 ", 1)])));
        // a write replaces the log whole; text that was never a whole log doesn't read: every cut,
        // at a line's end too, a line taken out, a zero-filled tail, an empty file
        for cut in 0..whole.len() {
            assert!(damaged(whole[..cut].to_string()), "cut at {cut}");
        }
        assert!(damaged(format!("{}end 2 {}\n", lines[0].clone() + &lines[2], &whole[whole.len() - 67..whole.len() - 1])));
        assert!(damaged(format!("{}{}", lines[..2].concat(), "\0".repeat(40))));
        // one byte changed anywhere in an earlier record or the end line, in a signature too
        let two = with_end(&lines[..2]);
        let ends = two.len() - 1 - two[..two.len() - 1].rfind('\n').unwrap();
        for at in (0..lines[0].len()).chain(two.len() - ends..two.len()) {
            let mut b = two.clone().into_bytes();
            b[at] ^= if b[at] == b'0' { 0x01 } else { 0x02 };
            assert!(damaged(String::from_utf8_lossy(&b).into_owned()), "byte {at} changed");
        }
    }

    #[test]
    fn words_round_trip_and_check() {
        let words = words_of_seed(vec![0x9e; 16]).unwrap();
        assert_eq!(words.len(), 12);
        assert_eq!(seed_of_words(words.join(" ")).unwrap(), vec![0x9e; 16]);
        assert!(word_matches(words.clone(), 3, words[2][..4].to_uppercase()));
        assert!(!word_matches(words.clone(), 3, words[3].clone()) || words[2] == words[3]);
        assert!(seed_of_words("abandon abandon".into()).unwrap_err().to_string().contains("12 words"));
        assert_eq!(words_starting("zo".into(), 5), vec!["zone", "zoo"]);
        assert!(words_of_seed(vec![0; 32]).is_err());
    }

    #[test]
    fn seed_qrs() {
        // "abandon" 11 times and "about": numbers 0 and 3
        assert_eq!(seed_of_seed_qr(format!("{}0003", "0000".repeat(11))).unwrap(), vec![0; 16]);
        // the checksum still counts: "abandon" 12 times is no phrase
        assert!(seed_of_seed_qr("0000".repeat(12)).is_err());
        assert!(seed_of_seed_qr(format!("{}2048", "0000".repeat(11))).is_err());
        assert!(seed_of_seed_qr("0000".repeat(24)).is_err());
        // a CompactSeedQR is the 16 bytes themselves
        assert_eq!(seed_of_compact_seed_qr(vec![7; 16]).unwrap(), vec![7; 16]);
    }

    #[test]
    fn eip55() {
        // EIP-55's own examples
        let a: [u8; 20] = hex::decode_array("5aaeb6053f3e94c9b9a09f33669435e7ef1beaed").unwrap();
        assert_eq!(checksummed(&a), "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed");
        let b: [u8; 20] = hex::decode_array("fb6916095ca1df60bb79ce92ce3ea74c37c5d359").unwrap();
        assert_eq!(checksummed(&b), "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359");
    }

    #[test]
    fn a_request_is_read_planned_signed_and_animated() {
        let admin = AdminKey::from_seed(vec![1; 16]).unwrap();
        let me = admin.view();
        let owner = admin.owner;
        let device = KeyRef::f([0x42; 32]);
        let r = admin::Request { owner, number: 4, ask: Ask::Op(Op::Set { slot: 2, was: KeyRef::NONE, key: device }) };
        let req = read_request(request_ur(&r)).unwrap();
        let v = req.view();
        assert_eq!((v.kind.clone(), v.slot, v.number), (RequestKind::SetSlot, 2, 4));
        assert_eq!(v.owner, me.owner);
        assert_eq!(v.check_code.split(' ').count(), 5);
        assert_eq!(admin.plan(req.clone()).kind, PlanKind::OneSignature);
        assert!(admin.plan(req.clone()).owner_is_these_words);

        let signed = admin.sign(req, None).unwrap();
        let resp = admin::Response::from_cbor(&signed.bytes()).unwrap();
        assert_eq!(admin::check(&resp).unwrap().signature, true);

        // the animated code: parts of FRAGMENT_BYTES, which a decoder puts back together, even
        // when it misses some. Missing every third part, it needs 2.4 times the part count on
        // average and at most 4.9 times (2,000 messages of this size), so the bound is 8 times.
        let n = signed.fragments() as usize;
        assert!(n > 20, "{n} parts");
        let mut decoder = ur::Decoder::default();
        let mut sent = 0;
        while !decoder.complete() {
            let part = signed.next_part();
            assert!(part.starts_with("UR:WINTERLOCK-ADMIN-SIGNATURE/"));
            sent += 1;
            if sent % 3 != 0 {
                decoder.receive(&part).unwrap();
            }
            assert!(sent < 8 * n);
        }
        assert_eq!(decoder.message().unwrap().unwrap(), signed.bytes());

        // the setup code reads back
        let info = admin::AdminKeyInfo::from_cbor(&single_part(&admin.key_ur(), KEY_TYPE).unwrap()).unwrap();
        assert_eq!(info.owner, owner);
    }

    #[test]
    fn updates_are_planned_by_whose_key_it_is() {
        let admin = AdminKey::from_seed(vec![2; 16]).unwrap();
        let me = KeyRef::f(admin.key.public_key());
        let ask = |a: Ask| read_request(request_ur(&admin::Request { owner: [9; 20], number: 1, ask: a })).unwrap();
        assert_eq!(admin.plan(ask(Ask::Op(Op::Update { key: me, reset: true }))).kind, PlanKind::OneSignature);
        assert_eq!(admin.plan(ask(Ask::Op(Op::Update { key: KeyRef::f([5; 32]), reset: false }))).kind, PlanKind::NewKeyElsewhere);
        let words = ask(Ask::UpdateToNewWords { reset: false });
        let p = admin.plan(words.clone());
        assert_eq!((p.kind, p.owner_is_these_words), (PlanKind::NewWords, false));
        let new = AdminKey::from_seed(vec![3; 16]).unwrap();
        let resp = admin::Response::from_cbor(&admin.sign(words, Some(new.clone())).unwrap().bytes()).unwrap();
        assert_eq!(resp.op, Op::Update { key: KeyRef::f(new.key.public_key()), reset: false });
        assert_eq!(admin::check(&resp).unwrap().new_key, Some(true));
    }

    /// The request the Kotlin tests read (app/src/test): slot 2 of the owner of 16 bytes of 1s
    /// gets the leanSphincs-f key 0x42…42, at number 4. Written by
    /// `WRITE_FIXTURES=1 cargo test -p winterlock-admin`, checked otherwise.
    #[test]
    fn the_kotlin_tests_request() {
        let admin = AdminKey::from_seed(vec![1; 16]).unwrap();
        let r = admin::Request { owner: admin.owner, number: 4, ask: Ask::Op(Op::Set { slot: 2, was: KeyRef::NONE, key: KeyRef::f([0x42; 32]) }) };
        let text = format!("{}\n", request_ur(&r));
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/request-set-slot.txt");
        if std::env::var_os("WRITE_FIXTURES").is_some() {
            std::fs::write(path, &text).unwrap();
        }
        assert_eq!(std::fs::read_to_string(path).unwrap(), text);
    }

    /// The update as the new key the Kotlin tests read: the owner of 16 bytes of 1s, number 2,
    /// with reset. Written and checked as the request above.
    #[test]
    fn the_kotlin_tests_update_as_the_new_key() {
        let admin = AdminKey::from_seed(vec![1; 16]).unwrap();
        let r = admin::Request { owner: admin.owner, number: 2, ask: Ask::AsNewKey { reset: true } };
        let text = format!("{}\n", request_ur(&r));
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/request-as-new-key.txt");
        if std::env::var_os("WRITE_FIXTURES").is_some() {
            std::fs::write(path, &text).unwrap();
        }
        assert_eq!(std::fs::read_to_string(path).unwrap(), text);
    }

    #[test]
    fn other_codes_are_refused() {
        assert!(read_request("hello".into()).is_err());
        assert!(read_request(ur::ur::encode(b"x", &ur::Type::Bytes)).is_err());
        let resp_ur = ur::ur::encode(&[0xa0], &ur::Type::Custom(REQUEST_TYPE));
        assert!(read_request(resp_ur).unwrap_err().to_string().len() > 0);
        assert!(seed_of_compact_seed_qr(vec![0; 32]).is_err());
    }

    /// An update of another owner's admin key to these words' key (#13): read, planned, signed by
    /// these words' key alone, and joined with the current admin key's half into one update. For
    /// the owner these words already are the admin key of, it is refused. Later requests for that
    /// owner are signed as any other (the phone doesn't keep which owners it became the admin key
    /// of), and show that the owner isn't the one its words made at first.
    #[test]
    fn an_update_as_the_new_key() {
        let current = AdminKey::from_seed(vec![4; 16]).unwrap();
        let phone = AdminKey::from_seed(vec![5; 16]).unwrap();
        let owner = current.owner;
        for reset in [false, true] {
            let r = admin::Request { owner, number: 3, ask: Ask::AsNewKey { reset } };
            let req = read_request(request_ur(&r)).unwrap();
            let v = req.view();
            assert_eq!((v.kind.clone(), v.number, v.reset, v.slot), (RequestKind::AsNewKey, 3, reset, 0));
            assert_eq!(v.owner, checksummed(&owner));
            assert!(v.check_code.is_empty());
            let plan = phone.plan(req.clone());
            assert_eq!((plan.kind, plan.owner_is_these_words), (PlanKind::AsNewKey, false));

            let half = admin::Response::from_cbor(&phone.sign(req, None).unwrap().bytes()).unwrap();
            let mine = KeyRef::f(phone.key.public_key());
            assert_eq!((half.op, half.signer, half.new_key_signature.is_some()), (Op::Update { key: mine, reset }, mine, false));
            assert_eq!(admin::check(&half).unwrap().signature, true);

            // the current admin key's half of the same update, then both joined
            let cur = read_request(request_ur(&admin::Request { owner, number: 3, ask: Ask::Op(Op::Update { key: mine, reset }) })).unwrap();
            assert_eq!(current.plan(cur.clone()).kind, PlanKind::NewKeyElsewhere);
            let cur = admin::Response::from_cbor(&current.sign(cur, None).unwrap().bytes()).unwrap();
            let joined = admin::join_update(&cur, &half).unwrap();
            assert_eq!(joined.signer, KeyRef::f(current.key.public_key()));
            assert_eq!(admin::check(&joined).unwrap().new_key, Some(true));
        }
        // for the owner these words already are the admin key of: refused
        let own = read_request(request_ur(&admin::Request { owner: phone.owner, number: 1, ask: Ask::AsNewKey { reset: false } })).unwrap();
        assert!(phone.plan(own.clone()).owner_is_these_words);
        let refused = phone.sign(own, None).err().expect("refused");
        assert!(refused.to_string().contains("already is this owner's admin key"), "{refused}");
        // the owner's next request, a slot's key: signed by these words' key, shown as another owner
        let next = read_request(request_ur(&admin::Request { owner, number: 4, ask: Ask::Op(Op::Set { slot: 1, was: KeyRef::NONE, key: KeyRef::f([0x44; 32]) }) })).unwrap();
        let plan = phone.plan(next.clone());
        assert_eq!((plan.kind, plan.owner_is_these_words), (PlanKind::OneSignature, false));
        let resp = admin::Response::from_cbor(&phone.sign(next, None).unwrap().bytes()).unwrap();
        assert_eq!(resp.signer, KeyRef::f(phone.key.public_key()));
    }
}
