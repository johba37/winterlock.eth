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
// The phone keeps what it signed as the board does: one run of the admin device's rules
// (`winterlock_core::admin::device`, the winterlock-device crate, which formal/device proves), for
// one admin key and the new words it moves to. Each line of the log is one or two of the rules'
// records; at every reading the phone reads them all again, in order, through the rules' `read`, and
// a line the rules don't take is damage. A request goes through the rules' `decide`: refused, or
// signed once the log holds what `decide` names, written before the answer is shown, so no answer
// leaves the phone unlogged. The same request again is signed again (the same bytes), and a move to
// new words, whose words the phone forgets, is shown again from the log.
//
// One admin key per phone (the user's decision, 2026-12-11): the first words that sign start the
// log, as a board's setup does, and from then on it is theirs and their moves'. Other words sign
// nothing here until the log is emptied (the app's data cleared). The log holds requests and answers:
// public keys, owners, operations and signatures, nothing secret. A reinstall, cleared app data or a
// second phone with the same words starts with an empty log, as a second board does.
//
// The file is never appended to: each write makes the whole new log (`log_text`) in a file of its
// own and puts it in the log's place at once (the app: synced, renamed over, the folder synced). A
// cut can only leave that other file, never read as the log. So the log reads as written or not at
// all: a line that doesn't read is damage, not a cut, and a damaged log (`read_log`'s error) signs
// nothing for any key, as the board signs nothing from a log it can't read, until it is emptied.

use winterlock_core::admin::device as rules;

/// What a line of the phone's log records.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum LogKind {
    /// An answer the phone signed and showed: the rules' Op, an adoption and its Op (as the new key),
    /// or new words and the move to them (Pending, Move).
    Signed,
    /// The member typed the new words of the pending move: their key is the log's from here on
    /// (the rules' Switch, on the member's word).
    Switch,
    /// The member gave up the pending move, its number gone to another operation (the rules'
    /// Abandon, on the member's word).
    Abandon,
}

/// One line of the phone's log.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct Logged {
    pub kind: LogKind,
    /// 0x hex. Signed: the key that signed (the log's key then). Switch: the new words' key. Abandon:
    /// the log's key, which keeps signing.
    pub signer: String,
    /// The owner, checksummed: the operation's; for Switch and Abandon, the pending move's.
    pub owner: String,
    pub number: u64,
    /// What the key signed: the operation under that owner and number (`admin::digest`), 0x hex;
    /// for Switch and Abandon, the pending move's.
    pub digest: String,
    /// Signed: the request as it came (its CBOR), to say what was signed. Empty otherwise.
    pub request: Vec<u8>,
    /// Signed: the answer as it was shown (its CBOR), to show it again: an update to new words can't
    /// be signed again once the new words are forgotten. Empty otherwise.
    pub answer: Vec<u8>,
}

/// What the phone's log makes of a session's words.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum Standing {
    /// The log is empty: these words start it with their first signature.
    New,
    /// These words are the log's admin key. `moving`: the number of a move to new words they signed
    /// that is neither finished nor abandoned; until it is, they sign nothing else.
    Current { moving: Option<u64> },
    /// These are the new words of the move under `number`: opening them finishes it, once the
    /// member confirms ([`AdminKey::finish_records`]).
    MoveKey { number: u64 },
    /// These words moved to new words on this phone, or are new words it made and didn't move to:
    /// they sign nothing here.
    MovedAway,
    /// The log is another admin key's, `key`, serving `owner`.
    Other { key: String, owner: String },
}

/// What the rules say to a request.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum Verdict {
    /// Sign it; for an update to new words, make the words first.
    Sign,
    /// The phone answered this request before, a move to new words whose words it forgot: show
    /// that answer again.
    ShowAgain { rec: Logged },
    /// Refused, and why; under a number signed for another operation, the line that refuses it,
    /// whose answer can be shown again.
    Refused { why: String, rec: Option<Logged> },
}

/// The log's admin key, the owner it serves and a pending move's number, for the screens.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ListView {
    pub key: String,
    pub owner: String,
    pub moving: Option<u64>,
}

/// Words that moved to new words on this phone, or whose new words it made and didn't move to.
const MOVED_AWAY: &str = "These words moved to new words on this phone, or were new words it made and didn't move to: they sign nothing here.";
/// Words that aren't the log's admin key.
const OTHER_LIST: &str = "These words aren't this phone's admin key: it keeps the list of what another admin key signed. Other words sign here only once that list is emptied.";

fn damaged(what: String) -> AdminError {
    AdminError::Log(format!("This phone's list of what it signed is damaged: {what}. It signs nothing until the list is emptied."))
}

fn damage_text(d: rules::Damage) -> &'static str {
    use rules::Damage as D;
    match d {
        D::NumberTwice => "a number recorded twice",
        D::AdoptedTwice => "a second adoption",
        D::AdoptedLate => "an adoption after a signed number",
        D::WhileMoving => "an operation while a move was pending",
        D::MoveTwice => "a move while another was pending",
        D::NothingToAbandon => "an abandoned move that wasn't pending",
        D::KeyTwice => "new words whose key was used before",
        D::NotFresh => "a move to words other than the new ones",
        D::NothingToSwitch => "new words opened for a move that wasn't pending",
    }
}

/// The rules' state of `log`: every line's records read in, in order (None: an empty log). The
/// first line's key is the log's from its first signature, as a board's from its setup. A line the
/// rules don't take, a line for other words than the log's key, or for another owner than the
/// log's, is damage.
fn replay(log: &[Logged]) -> Result<Option<rules::State>, AdminError> {
    let mut st: Option<rules::State> = None;
    for (i, l) in log.iter().enumerate() {
        let at = |what: &str| damaged(format!("line {}: {what}", i + 1));
        let (Some(signer), Some(owner), Some(digest)) = (hex::decode_array::<32>(&l.signer), hex::decode_array::<20>(&l.owner), hex::decode_array::<32>(&l.digest)) else {
            return Err(at("its fields don't read"));
        };
        if st.is_none() {
            if l.kind != LogKind::Signed {
                return Err(at("the list starts with something other than a signature"));
            }
            let own = admin::owner_address(&KeyRef::f(signer)).map_err(|e| at(&e.to_string()))?;
            st = Some(rules::State::new(signer, own));
        }
        let s = st.as_mut().expect("set above");
        let records = match l.kind {
            LogKind::Signed => {
                let req = admin::Request::from_cbor(&l.request).map_err(|_| at("its request doesn't read"))?;
                let resp = admin::Response::from_cbor(&l.answer).map_err(|_| at("its answer doesn't read"))?;
                if signer != s.key {
                    // up to app 0.3.0 a move's answer went in under its new key too: that line
                    // repeats the move, the line before it
                    let repeat = i > 0 && log[i - 1].answer == l.answer && s.moving.is_some_and(|m| m.key == signer && m.number == l.number && m.digest == digest);
                    if repeat {
                        continue;
                    }
                    return Err(at("words other than the list's admin key signed it"));
                }
                match (req.ask, resp.op) {
                    (Ask::AsNewKey { .. }, _) => vec![rules::Record::Adopt { owner, number: l.number }, rules::Record::Op { number: l.number, digest }],
                    (Ask::UpdateToNewWords { .. }, Op::Update { key, .. }) => {
                        vec![rules::Record::Pending { key: key.key }, rules::Record::Move { number: l.number, digest, key: key.key }]
                    }
                    (Ask::UpdateToNewWords { .. }, _) => return Err(at("a move without its new key")),
                    (Ask::Op(_), _) => vec![rules::Record::Op { number: l.number, digest }],
                }
            }
            LogKind::Switch => match s.moving {
                Some(m) if m.key == signer && m.number == l.number && m.digest == digest => vec![rules::Record::Switch],
                _ => return Err(at("new words opened for a move that wasn't pending")),
            },
            LogKind::Abandon => match s.moving {
                Some(m) if s.key == signer && m.number == l.number && m.digest == digest => vec![rules::Record::Abandon],
                _ => return Err(at("an abandoned move that wasn't pending")),
            },
        };
        for r in records {
            rules::read(s, &r).map_err(|d| at(damage_text(d)))?;
        }
        if s.owner != owner {
            return Err(at("for another owner than the list's"));
        }
    }
    Ok(st)
}

/// Runs `ask` on a copy of `s` as a device does: every record `decide` names read in, until it
/// signs, refuses or has nothing to do. The state after, the records named, and the last decision.
fn run(s: &rules::State, ask: &rules::Ask) -> Result<(rules::State, Vec<rules::Record>, rules::Decision), AdminError> {
    let mut s = s.clone();
    let mut written = Vec::new();
    loop {
        match rules::decide(&s, ask) {
            rules::Decision::Write(r) => {
                // decide names only records read takes (formal/device: write_reads), at most two
                // for one request (writes_end)
                rules::read(&mut s, &r).map_err(|_| AdminError::Key("the rules named a record they don't take".into()))?;
                written.push(r);
                if written.len() > 2 {
                    return Err(AdminError::Key("the rules named more than two records".into()));
                }
            }
            d => return Ok((s, written, d)),
        }
    }
}

/// The phone's words for the rules' refusals.
fn refusal(r: rules::Refusal, s: &rules::State) -> String {
    use rules::Refusal as R;
    match r {
        // nothing adopted and nothing signed: words the admin key moved to, on a phone whose list
        // was emptied, take their owner again from the update that made them its admin key (the
        // extension's relearn step), which the rules allow only here
        R::OtherOwner if s.adopted.is_none() && s.ops.is_empty() => format!(
            "These words sign for one owner, {}, and this request is for another owner. If your admin key moved to these words and this app's data was cleared, or the app was set up again from them, it relearns your owner first: on the computer, choose \"My admin app says this request is for another owner\" and scan the code it shows.",
            checksummed(&s.owner)
        ),
        R::OtherOwner => format!("These words sign for one owner, {}, and this request is for another owner.", checksummed(&s.owner)),
        R::AlreadyAdmin => "These words are this owner's admin key already: there is nothing to hand over.".into(),
        R::SignedForOwn => "These words have signed for the owner they make, so they can't become another owner's admin key. Make new words for that, on a phone whose list is empty. If the computer asked this phone to relearn your owner, don't make new words: they would be another key. Do what the computer says next.".into(),
        R::AdoptedOnce => format!("These words became the admin key of {} already, and sign for that owner only.", checksummed(&s.owner)),
        R::NumberUsed => "Under this number these words signed another operation.".into(),
        R::Moving => match s.moving {
            Some(m) => format!("These words signed the move of the admin key to new words under number {}. Until that move is finished (type the new words on this phone) or abandoned, they sign nothing else.", m.number),
            None => "A move to new words is pending.".into(),
        },
        R::NotMoving => "No such move to new words is pending.".into(),
        R::KeyUsed => "This phone held these words' key before, so they can't be the new words of a move here.".into(),
        R::NotFresh => "A move goes only to the new words this phone made last, and these aren't them.".into(),
    }
}

/// The Signed line of `log` that recorded `digest` under `number` last.
fn line_of(log: &[Logged], number: u64, digest: &[u8; 32]) -> Option<Logged> {
    let d = hex::encode0x(digest);
    log.iter().rev().find(|l| l.kind == LogKind::Signed && l.number == number && l.digest.eq_ignore_ascii_case(&d)).cloned()
}

fn line(kind: LogKind, signer: &[u8; 32], owner: &[u8; 20], number: u64, digest: &[u8; 32], request: Vec<u8>, answer: Vec<u8>) -> Logged {
    Logged { kind, signer: hex::encode0x(signer), owner: checksummed(owner), number, digest: hex::encode0x(digest), request, answer }
}

/// The log's admin key, its owner and a pending move, for the screens; None for an empty log.
#[uniffi::export]
pub fn list_view(log: Vec<Logged>) -> Result<Option<ListView>, AdminError> {
    Ok(replay(&log)?.map(|s| ListView { key: hex::encode0x(&s.key), owner: checksummed(&s.owner), moving: s.moving.map(|m| m.number) }))
}

#[uniffi::export]
impl AdminKey {
    /// What the log makes of these words.
    pub fn standing(&self, log: Vec<Logged>) -> Result<Standing, AdminError> {
        let me = self.key.public_key();
        Ok(match replay(&log)? {
            None => Standing::New,
            Some(s) if s.key == me => Standing::Current { moving: s.moving.map(|m| m.number) },
            Some(s) if s.moving.is_some_and(|m| m.key == me) => Standing::MoveKey { number: s.moving.expect("pending").number },
            Some(s) if rules::named(&s.moved, &me) => Standing::MovedAway,
            Some(s) => Standing::Other { key: hex::encode0x(&s.key), owner: checksummed(&s.owner) },
        })
    }

    /// What the rules say to signing `req` with these words, on this log.
    pub fn verdict(&self, log: Vec<Logged>, req: Arc<Request>) -> Result<Verdict, AdminError> {
        let me = KeyRef::f(self.key.public_key());
        let s = match replay(&log)? {
            None => rules::State::new(me.key, self.owner),
            Some(s) if s.key == me.key => s,
            Some(s) if s.moving.is_some_and(|m| m.key == me.key) => {
                let n = s.moving.expect("pending").number;
                return Ok(Verdict::Refused { why: format!("These are the new words of the move under number {n}. They sign here only after the move is finished on this phone. Go back and finish it once the computer says the move was handed in: from then on they are this phone's admin key."), rec: None });
            }
            Some(s) if rules::named(&s.moved, &me.key) => return Ok(Verdict::Refused { why: MOVED_AWAY.into(), rec: None }),
            Some(_) => return Ok(Verdict::Refused { why: OTHER_LIST.into(), rec: None }),
        };
        let r = &req.inner;
        let refused = |why: rules::Refusal, number: u64| {
            let rec = match why {
                rules::Refusal::NumberUsed => rules::signed(&s.ops, number).and_then(|d| line_of(&log, number, &d)),
                _ => None,
            };
            Verdict::Refused { why: refusal(why, &s), rec }
        };
        let Some(ask) = admin::device_ask(&me, r) else {
            // an update to new words: its key isn't made yet, so the rules' checks before it
            if let Some(m) = s.moving {
                if r.owner == s.owner
                    && r.number == m.number
                    && let Some(rec) = line_of(&log, m.number, &m.digest).filter(|l| l.request == r.to_cbor())
                {
                    return Ok(Verdict::ShowAgain { rec });
                }
                return Ok(refused(rules::Refusal::Moving, r.number));
            }
            if r.owner != s.owner {
                return Ok(refused(rules::Refusal::OtherOwner, r.number));
            }
            if rules::signed(&s.ops, r.number).is_some() {
                return Ok(refused(rules::Refusal::NumberUsed, r.number));
            }
            return Ok(Verdict::Sign);
        };
        Ok(match run(&s, &ask)?.2 {
            rules::Decision::Sign => Verdict::Sign,
            rules::Decision::Refuse(why) => refused(why, r.number),
            _ => Verdict::Refused { why: "The rules have nothing to sign here.".into(), rec: None },
        })
    }

    /// The line `signed`, these words' answer to `req`, goes in the log as: what the rules name to
    /// write before it is shown (none if the log holds it already). An answer the rules refuse, or
    /// that isn't these words' answer to `req`, is an error.
    pub fn log_records(&self, log: Vec<Logged>, req: Arc<Request>, signed: Arc<Signed>) -> Result<Vec<Logged>, AdminError> {
        let (s, asks, resp) = self.asks_of(&log, &req, &signed)?;
        let mut st = s.clone();
        let mut wrote = false;
        for ask in &asks {
            let (next, written, d) = run(&st, ask)?;
            match d {
                rules::Decision::Sign | rules::Decision::Done => {}
                rules::Decision::Refuse(why) => return Err(AdminError::Payload(refusal(why, &st))),
                rules::Decision::Write(_) => unreachable!("run reads every write in"),
            }
            wrote |= !written.is_empty();
            st = next;
        }
        if !wrote {
            return Ok(vec![]);
        }
        let d = admin::digest(&resp.owner, resp.number, &resp.op);
        Ok(vec![line(LogKind::Signed, &self.key.public_key(), &resp.owner, resp.number, &d, req.inner.to_cbor(), signed.cbor.clone())])
    }

    /// Whether `log` holds `signed`, these words' answer to `req`, so that the rules sign it as it
    /// is: read back after the write, before the answer is shown.
    pub fn recorded(&self, log: Vec<Logged>, req: Arc<Request>, signed: Arc<Signed>) -> Result<bool, AdminError> {
        let (s, asks, _) = self.asks_of(&log, &req, &signed)?;
        // the last ask is the one that signs (a move's NewWords only records the words)
        let last = asks.last().expect("one ask at least");
        Ok(rules::decide(&s, last) == rules::Decision::Sign)
    }

    /// The Switch line: these new words of the pending move are the log's key from here on.
    pub fn finish_records(&self, log: Vec<Logged>) -> Result<Vec<Logged>, AdminError> {
        let me = self.key.public_key();
        let s = replay(&log)?.ok_or_else(|| AdminError::Payload("No move is pending.".into()))?;
        let m = s.moving.filter(|m| m.key == me).ok_or_else(|| AdminError::Payload("These aren't the new words of a pending move.".into()))?;
        match rules::decide(&s, &rules::Ask::Finish { number: m.number, key: me }) {
            rules::Decision::Write(rules::Record::Switch) => Ok(vec![line(LogKind::Switch, &me, &s.owner, m.number, &m.digest, vec![], vec![])]),
            rules::Decision::Refuse(why) => Err(AdminError::Payload(refusal(why, &s))),
            _ => Err(AdminError::Payload("Nothing to finish.".into())),
        }
    }

    /// The Abandon line: the pending move these words signed is off, its number gone to another
    /// operation.
    pub fn abandon_records(&self, log: Vec<Logged>) -> Result<Vec<Logged>, AdminError> {
        let me = self.key.public_key();
        let s = replay(&log)?.filter(|s| s.key == me).ok_or_else(|| AdminError::Payload("These words aren't this phone's admin key.".into()))?;
        let m = s.moving.ok_or_else(|| AdminError::Payload("No move is pending.".into()))?;
        match rules::decide(&s, &rules::Ask::Abandon { number: m.number }) {
            rules::Decision::Write(rules::Record::Abandon) => Ok(vec![line(LogKind::Abandon, &me, &s.owner, m.number, &m.digest, vec![], vec![])]),
            rules::Decision::Refuse(why) => Err(AdminError::Payload(refusal(why, &s))),
            _ => Err(AdminError::Payload("Nothing to abandon.".into())),
        }
    }

    /// What these words signed on this phone, newest first: the answers they gave, a move to them
    /// as its new key too. Each can be shown again.
    pub fn signed_list(&self, log: Vec<Logged>) -> Vec<Logged> {
        let me = self.key.public_key();
        let mut out: Vec<Logged> = Vec::new();
        for l in log.into_iter().rev().filter(|l| l.kind == LogKind::Signed) {
            let mine = hex::decode_array::<32>(&l.signer) == Some(me)
                || admin::Response::from_cbor(&l.answer).is_ok_and(|r| matches!((r.op, &r.new_key_signature), (Op::Update { key, .. }, Some(_)) if key.key == me));
            // up to app 0.3.0 a move's answer went in twice: once
            if mine && !out.iter().any(|o| o.answer == l.answer) {
                out.push(l);
            }
        }
        out
    }
}

impl AdminKey {
    /// The log's state, which must be these words' (or empty), the rules' asks for `signed` (these
    /// words' answer to `req`, checked), and the answer.
    fn asks_of(&self, log: &[Logged], req: &Request, signed: &Signed) -> Result<(rules::State, Vec<rules::Ask>, admin::Response), AdminError> {
        let me = KeyRef::f(self.key.public_key());
        let s = match replay(log)? {
            None => rules::State::new(me.key, self.owner),
            Some(s) if s.key == me.key => s,
            Some(_) => return Err(AdminError::Payload("These words aren't this phone's admin key.".into())),
        };
        let resp = admin::Response::from_cbor(&signed.cbor).map_err(|e| AdminError::Payload(e.to_string()))?;
        let r = &req.inner;
        if resp.owner != r.owner || resp.number != r.number || resp.signer != me {
            return Err(AdminError::Payload("this answer isn't this key's answer to this request".into()));
        }
        let d = admin::digest(&resp.owner, resp.number, &resp.op);
        let asks = match (admin::device_ask(&me, r), r.ask, resp.op, &resp.new_key_signature) {
            (Some(ask), _, _, _) => {
                let same = match ask {
                    rules::Ask::Op { digest, .. } | rules::Ask::AsNewKey { digest, .. } => digest == d,
                    _ => false,
                };
                if !same {
                    return Err(AdminError::Payload("this answer signs another operation than the request".into()));
                }
                vec![ask]
            }
            (None, Ask::UpdateToNewWords { reset }, Op::Update { key, reset: r2 }, Some(_)) if reset == r2 && key != me => {
                vec![rules::Ask::NewWords { key: key.key }, rules::Ask::Move { owner: resp.owner, number: resp.number, digest: d, key: key.key }]
            }
            _ => return Err(AdminError::Payload("this answer isn't a move to new words with both signatures".into())),
        };
        Ok((s, asks, resp))
    }
}

/// The lines of `records` the log doesn't hold yet: the ones the phone writes before it shows the
/// answer.
#[uniffi::export]
pub fn log_new(log: Vec<Logged>, records: Vec<Logged>) -> Vec<Logged> {
    records.into_iter().filter(|r| !log.contains(r)).collect()
}

/// A line of the log's file. Signed: signer, owner, number, digest, request and answer, by spaces.
/// Switch and Abandon: the word, then signer, owner, number and digest. Then the check: keccak-256
/// of the line's text before it, so that a byte changed anywhere in the line, in a signature too,
/// is found.
#[uniffi::export]
pub fn log_line(rec: Logged) -> String {
    let text = match rec.kind {
        LogKind::Signed => format!("{} {} {} {} {} {}", rec.signer, rec.owner, rec.number, rec.digest, hex::encode0x(&rec.request), hex::encode0x(&rec.answer)),
        LogKind::Switch => format!("switch {} {} {} {}", rec.signer, rec.owner, rec.number, rec.digest),
        LogKind::Abandon => format!("abandon {} {} {} {}", rec.signer, rec.owner, rec.number, rec.digest),
    };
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
/// end) and its check holds. A Signed line's record holds together too: its request and answer
/// decode whole (the decoders refuse bytes after the payload), are for one owner, number and
/// operation, and its signer and digest are the answer's. Whether the rules take it is `replay`'s.
fn read_line(l: &str) -> Option<Logged> {
    let f: Vec<&str> = l.split(' ').collect();
    let rec = match f[..] {
        [word @ ("switch" | "abandon"), signer, owner, number, digest, _] => {
            let kind = if word == "switch" { LogKind::Switch } else { LogKind::Abandon };
            let signer: [u8; 32] = hex::decode_array(signer)?;
            let owner: [u8; 20] = hex::decode_array(owner)?;
            let digest: [u8; 32] = hex::decode_array(digest)?;
            line(kind, &signer, &owner, number.parse().ok()?, &digest, vec![], vec![])
        }
        [signer, _, _, _, request, answer, _] => {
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
            let digest = admin::digest(&resp.owner, resp.number, &resp.op);
            line(LogKind::Signed, &signer, &resp.owner, resp.number, &digest, request, answer)
        }
        _ => return None,
    };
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

    /// Signs `req` as the phone does: the rules' verdict first; signed, its lines written, read back
    /// as the rules sign it, then shown. Not signed: the verdict.
    #[allow(clippy::result_large_err)]
    fn sign_logged(log: &mut Vec<Logged>, k: &AdminKey, req: Arc<Request>, new_key: Option<Arc<AdminKey>>) -> Result<Arc<Signed>, Verdict> {
        match k.verdict(log.clone(), req.clone()).unwrap() {
            Verdict::Sign => {}
            v => return Err(v),
        }
        let signed = k.sign(req.clone(), new_key).unwrap();
        let recs = k.log_records(log.clone(), req.clone(), signed.clone()).unwrap();
        log.extend(log_new(log.clone(), recs));
        // the write read back: the file's text, read as the phone reads it
        *log = read_log(log_text(log.clone())).unwrap();
        assert!(k.recorded(log.clone(), req, signed.clone()).unwrap(), "the log holds the answer before it is shown");
        Ok(signed)
    }

    #[allow(clippy::result_large_err)]
    fn refused(v: Result<Arc<Signed>, Verdict>) -> (String, Option<Logged>) {
        match v {
            Err(Verdict::Refused { why, rec }) => (why, rec),
            Err(v) => panic!("not refused: {v:?}"),
            Ok(_) => panic!("signed"),
        }
    }

    fn own(k: &AdminKey) -> [u8; 20] {
        admin::owner_address(&KeyRef::f(k.key.public_key())).unwrap()
    }

    fn set(slot: u8) -> Ask {
        Ask::Op(Op::Set { slot, was: KeyRef::NONE, key: KeyRef::f([0x44; 32]) })
    }

    #[test]
    fn the_log_is_one_admin_keys_run_of_the_rules() {
        let k = AdminKey::from_seed(vec![3; 16]).unwrap();
        let owner = own(&k);
        let mut log = vec![];
        assert_eq!(k.standing(log.clone()).unwrap(), Standing::New);
        assert_eq!(list_view(log.clone()).unwrap(), None);
        let first = sign_logged(&mut log, &k, request(owner, 5, set(1)), None).unwrap();
        assert_eq!((log.len(), log[0].kind), (1, LogKind::Signed));
        assert_eq!(k.standing(log.clone()).unwrap(), Standing::Current { moving: None });
        assert_eq!(list_view(log.clone()).unwrap().map(|v| v.owner), Some(checksummed(&owner)));
        // the same request again: signed again, the same answer, nothing new in the log
        let again = sign_logged(&mut log, &k, request(owner, 5, set(1)), None).unwrap();
        assert_eq!((again.bytes(), log.len()), (first.bytes(), 1));
        // another operation under that number: refused, naming the line, whose answer shows again
        let (_, rec) = refused(sign_logged(&mut log, &k, request(owner, 5, set(2)), None));
        assert_eq!(rec, Some(log[0].clone()));
        assert_eq!(logged_answer(log[0].clone()).unwrap().bytes(), first.bytes());
        // another number: signed; another owner: refused (one owner per key), and as the new key
        // for another owner too, once the key signed for its own
        sign_logged(&mut log, &k, request(owner, 6, set(2)), None).unwrap();
        let (why, rec) = refused(sign_logged(&mut log, &k, request([0x12; 20], 7, set(2)), None));
        assert!(why.contains("one owner") && rec.is_none(), "{why}");
        let (why, _) = refused(sign_logged(&mut log, &k, request([0x12; 20], 1, Ask::AsNewKey { reset: false }), None));
        assert!(why.contains("signed for the owner they make"), "{why}");
        // other words: the log is another key's
        let k2 = AdminKey::from_seed(vec![4; 16]).unwrap();
        assert_eq!(k2.standing(log.clone()).unwrap(), Standing::Other { key: hex::encode0x(&k.key.public_key()), owner: checksummed(&owner) });
        assert_eq!(refused(sign_logged(&mut log, &k2, request(own(&k2), 1, set(1)), None)).0, OTHER_LIST);
        // an answer that isn't these words' answer to this request doesn't go in
        assert!(k.log_records(log.clone(), request(owner, 5, set(2)), first.clone()).is_err());
        assert!(k2.log_records(vec![], request(owner, 5, set(1)), first).is_err());
        assert_eq!(k.signed_list(log.clone()).len(), 2);
    }

    #[test]
    fn a_move_to_new_words_opened_or_abandoned() {
        let k = AdminKey::from_seed(vec![3; 16]).unwrap();
        let n = AdminKey::from_seed(vec![5; 16]).unwrap();
        let owner = own(&k);
        let mut log = vec![];
        sign_logged(&mut log, &k, request(owner, 1, set(1)), None).unwrap();
        // the move: one line under the current key, the new key's half in its answer
        let up = request(owner, 2, Ask::UpdateToNewWords { reset: false });
        let moved = sign_logged(&mut log, &k, up.clone(), Some(n.clone())).unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(k.standing(log.clone()).unwrap(), Standing::Current { moving: Some(2) });
        assert_eq!(n.standing(log.clone()).unwrap(), Standing::MoveKey { number: 2 });
        assert_eq!(n.signed_list(log.clone()), vec![log[1].clone()]);
        // while it is pending the old words sign nothing else; the same request shows the answer again
        let (why, _) = refused(sign_logged(&mut log, &k, request(owner, 3, set(2)), None));
        assert!(why.contains("Until that move is finished"), "{why}");
        match k.verdict(log.clone(), up.clone()).unwrap() {
            Verdict::ShowAgain { rec } => assert_eq!(rec.answer, moved.bytes()),
            v => panic!("{v:?}"),
        }
        refused(sign_logged(&mut log, &k, request(owner, 2, Ask::UpdateToNewWords { reset: true }), Some(n.clone())));
        // the new words sign only once the member confirms the move here
        let (why, _) = refused(sign_logged(&mut log.clone(), &n, request(owner, 3, set(2)), None));
        assert!(why.contains("only after the move is finished on this phone"), "{why}");
        // and only the pending move's words finish it, only the log's key abandons it
        assert!(AdminKey::from_seed(vec![6; 16]).unwrap().finish_records(log.clone()).is_err());
        assert!(n.abandon_records(log.clone()).is_err());

        // abandoned: the old words go on, the number stays used, the new words are spent here
        let mut off = log.clone();
        off.extend(k.abandon_records(off.clone()).unwrap());
        off = read_log(log_text(off)).unwrap();
        assert_eq!(off[2].kind, LogKind::Abandon);
        assert_eq!(k.standing(off.clone()).unwrap(), Standing::Current { moving: None });
        assert_eq!(n.standing(off.clone()).unwrap(), Standing::MovedAway);
        sign_logged(&mut off, &k, request(owner, 3, set(2)), None).unwrap();
        assert_eq!(refused(sign_logged(&mut off, &k, request(owner, 2, set(2)), None)).1, Some(log[1].clone()));
        assert!(k.abandon_records(off.clone()).is_err());

        // opened: the new words are the log's key, the old ones are spent here
        let mut on = log.clone();
        on.extend(n.finish_records(on.clone()).unwrap());
        on = read_log(log_text(on)).unwrap();
        assert_eq!((on[2].kind, on[2].signer.clone()), (LogKind::Switch, hex::encode0x(&n.key.public_key())));
        assert_eq!(n.standing(on.clone()).unwrap(), Standing::Current { moving: None });
        assert_eq!(k.standing(on.clone()).unwrap(), Standing::MovedAway);
        assert!(n.finish_records(on.clone()).is_err());
        let next = sign_logged(&mut on, &n, request(owner, 3, set(2)), None).unwrap();
        assert_eq!(admin::Response::from_cbor(&next.bytes()).unwrap().signer, KeyRef::f(n.key.public_key()));
        assert_eq!(refused(sign_logged(&mut on, &n, request(owner, 2, set(2)), None)).1, Some(log[1].clone()));
        assert_eq!(refused(sign_logged(&mut on, &k, request(owner, 4, set(3)), None)).0, MOVED_AWAY);
        assert_eq!(refused(sign_logged(&mut off, &n, request(owner, 4, set(3)), None)).0, MOVED_AWAY);
        // the new words' own owner isn't theirs to sign for: the log's owner is
        refused(sign_logged(&mut on, &n, request(own(&n), 1, set(1)), None));

        // up to app 0.3.0 the move went in twice, under its new key too: that line is skipped
        let mut old = log.clone();
        old.push(Logged { signer: hex::encode0x(&n.key.public_key()), ..log[1].clone() });
        assert_eq!(n.standing(read_log(log_text(old.clone())).unwrap()).unwrap(), Standing::MoveKey { number: 2 });
        assert_eq!(n.signed_list(old).len(), 1);
    }

    #[test]
    fn an_adoption_as_the_new_key() {
        let p = AdminKey::from_seed(vec![7; 16]).unwrap();
        let x = [0x22; 20];
        let mut log = vec![];
        let half = sign_logged(&mut log, &p, request(x, 4, Ask::AsNewKey { reset: false }), None).unwrap();
        assert_eq!(list_view(log.clone()).unwrap().map(|v| v.owner), Some(checksummed(&x)));
        // the adopted owner's next number; its own owner, another adoption: refused
        sign_logged(&mut log, &p, request(x, 5, set(1)), None).unwrap();
        refused(sign_logged(&mut log, &p, request(own(&p), 1, set(1)), None));
        refused(sign_logged(&mut log, &p, request(x, 6, Ask::AsNewKey { reset: false }), None));
        // the same adoption again, after the next number: the same half
        assert_eq!(sign_logged(&mut log, &p, request(x, 4, Ask::AsNewKey { reset: false }), None).unwrap().bytes(), half.bytes());
        // as the new key for the owner the words make: nothing to hand over
        let q = AdminKey::from_seed(vec![8; 16]).unwrap();
        refused(sign_logged(&mut vec![], &q, request(own(&q), 1, Ask::AsNewKey { reset: false }), None));
    }

    #[test]
    fn an_emptied_list_relearns_its_owner() {
        const STEP: &str = "\"My admin app says this request is for another owner\"";
        let x = [0x22; 20];
        // words the admin key moved to, on a phone whose data was cleared: the request is refused,
        // naming the extension's step, which re-signs the update that made them x's admin key
        let p = AdminKey::from_seed(vec![7; 16]).unwrap();
        let mut log = vec![];
        let (why, _) = refused(sign_logged(&mut log, &p, request(x, 5, set(1)), None));
        assert!(why.contains("sign for one owner") && why.contains(STEP), "{why}");
        sign_logged(&mut log, &p, request(x, 4, Ask::AsNewKey { reset: false }), None).unwrap();
        sign_logged(&mut log, &p, request(x, 5, set(1)), None).unwrap();
        // adopted: another owner is refused without the step, which can't help any more
        let (why, _) = refused(sign_logged(&mut log, &p, request([0x33; 20], 1, set(1)), None));
        assert!(why.contains("sign for one owner") && !why.contains(STEP), "{why}");
        // words that signed for the owner they make: not the step either (the rules refuse it)
        let q = AdminKey::from_seed(vec![8; 16]).unwrap();
        let mut ql = vec![];
        sign_logged(&mut ql, &q, request(own(&q), 1, set(1)), None).unwrap();
        let (why, _) = refused(sign_logged(&mut ql, &q, request(x, 5, set(1)), None));
        assert!(why.contains("sign for one owner") && !why.contains(STEP), "{why}");

        // a move to new words finished on this phone, then its data cleared: the new words start at
        // the owner they make, are pointed to the step, and relearn the owner from the move's number
        let k = AdminKey::from_seed(vec![3; 16]).unwrap();
        let n = AdminKey::from_seed(vec![5; 16]).unwrap();
        let owner = own(&k);
        let mut on = vec![];
        sign_logged(&mut on, &k, request(owner, 1, set(1)), None).unwrap();
        sign_logged(&mut on, &k, request(owner, 2, Ask::UpdateToNewWords { reset: false }), Some(n.clone())).unwrap();
        on.extend(n.finish_records(on.clone()).unwrap());
        sign_logged(&mut read_log(log_text(on)).unwrap(), &n, request(owner, 3, set(2)), None).unwrap();
        let mut cleared = vec![];
        let (why, _) = refused(sign_logged(&mut cleared, &n, request(owner, 3, set(2)), None));
        assert!(why.contains(STEP), "{why}");
        sign_logged(&mut cleared, &n, request(owner, 2, Ask::AsNewKey { reset: false }), None).unwrap();
        sign_logged(&mut cleared, &n, request(owner, 3, set(2)), None).unwrap();
        assert_eq!(list_view(cleared).unwrap().map(|v| v.owner), Some(checksummed(&owner)));
    }

    #[test]
    fn the_file_reads_as_written_and_the_rules_take_it() {
        let k = AdminKey::from_seed(vec![3; 16]).unwrap();
        let n = AdminKey::from_seed(vec![5; 16]).unwrap();
        let owner = own(&k);
        let mut log = vec![];
        sign_logged(&mut log, &k, request(owner, 1, set(1)), None).unwrap();
        sign_logged(&mut log, &k, request(owner, 2, Ask::UpdateToNewWords { reset: false }), Some(n.clone())).unwrap();
        log.extend(n.finish_records(log.clone()).unwrap());
        sign_logged(&mut log, &n, request(owner, 3, set(2)), None).unwrap();
        let lines: Vec<String> = log.iter().map(|r| log_line(r.clone())).collect();
        assert!(lines[2].starts_with("switch 0x"));
        let whole = log_text(log.clone());
        assert!(whole.starts_with(&lines.concat()) && whole.lines().count() == 5);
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
        // another signer in a line, even with an end line made for it: its check no longer holds
        assert!(damaged(with_end(&[lines[0].replacen(&log[0].signer, &log[3].signer, 1)])));
        assert!(damaged(with_end(&[lines[0].to_uppercase().replace("0X", "0x")])));
        assert!(damaged(with_end(&[lines[0].replacen(" 1 ", " 3 ", 1)])));
        assert!(damaged(with_end(&[lines[2].replacen(" 2 ", " 3 ", 1)])));
        // a write replaces the log whole; text that was never a whole log doesn't read
        for cut in 0..whole.len() {
            assert!(damaged(whole[..cut].to_string()), "cut at {cut}");
        }
        assert!(damaged(format!("{}{}", lines[..2].concat(), "\0".repeat(40))));
        // one byte changed anywhere in an earlier line or the end line, in a signature too
        let two = with_end(&lines[..3]);
        let ends = two.len() - 1 - two[..two.len() - 1].rfind('\n').unwrap();
        for at in (0..lines[0].len()).chain(lines[..2].concat().len()..lines[..3].concat().len()).chain(two.len() - ends..two.len()) {
            let mut b = two.clone().into_bytes();
            b[at] ^= if b[at] == b'0' { 0x01 } else { 0x02 };
            assert!(damaged(String::from_utf8_lossy(&b).into_owned()), "byte {at} changed");
        }
        // lines that read but the rules don't take: the log is damaged for every key
        let rules_refuse = |ls: Vec<Logged>| {
            let t = log_text(ls.clone());
            let read = read_log(t).unwrap();
            [&k, &n].iter().all(|w| matches!(w.standing(read.clone()), Err(AdminError::Log(_))))
        };
        assert!(rules_refuse(vec![log[2].clone()]), "a switch first");
        assert!(rules_refuse(vec![log[0].clone(), log[2].clone()]), "a switch with no move");
        assert!(rules_refuse(vec![log[0].clone(), log[1].clone(), log[2].clone(), log[2].clone()]), "a second switch");
        assert!(rules_refuse(vec![log[0].clone(), log[3].clone()]), "other words' line");
        assert!(rules_refuse(vec![log[0].clone(), log[1].clone(), log[3].clone()]), "an operation while moving");
        let abandon = Logged { kind: LogKind::Abandon, signer: log[0].signer.clone(), ..log[2].clone() };
        assert!(rules_refuse(vec![log[0].clone(), abandon]), "an abandon with no move");
        assert!(rules_refuse(vec![log[0].clone(), log[0].clone()]), "a number recorded twice");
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

    /// The move to new words the Kotlin tests read: the owner of 16 bytes of 1s, number 5, no reset.
    /// Written and checked as the request above.
    #[test]
    fn the_kotlin_tests_move_to_new_words() {
        let admin = AdminKey::from_seed(vec![1; 16]).unwrap();
        let r = admin::Request { owner: admin.owner, number: 5, ask: Ask::UpdateToNewWords { reset: false } };
        let text = format!("{}\n", request_ur(&r));
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/request-new-words.txt");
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
