//! The computer's side of the admin app: a request as a QR code, the phone's setup code and
//! animated answer read back, the answer's signatures checked, and the call that applies it. The
//! test page in `www/` and the app (app/, its admin screens) call it as wasm. The messages are the
//! core's (`winterlock_core::admin`).
//!
//! The functions work on plain Rust types (and are tested natively); the `#[wasm_bindgen]`
//! wrappers only turn their errors into JavaScript ones.

pub mod companion;

use std::fmt::Write as _;

use wasm_bindgen::prelude::*;
use winterlock_core::admin::{self, Ask, KeyRef, Op};
use winterlock_core::{admin_owner, hex, phrase};

pub const REQUEST_TYPE: &str = "winterlock-admin-request";
pub const SIGNATURE_TYPE: &str = "winterlock-admin-signature";
pub const KEY_TYPE: &str = "winterlock-admin-key";

type R<T> = Result<T, String>;

fn bytes<const N: usize>(s: &str, what: &str) -> R<[u8; N]> {
    hex::decode_array(s.trim().trim_start_matches("0x")).ok_or_else(|| format!("{what}: {} hex characters", 2 * N))
}

fn h(b: &[u8]) -> String {
    hex::encode0x(b)
}

// --- requests ---

/// A request's QR text. `kind` is set, empty, update, new-words or as-new-key (an update of the
/// owner's admin key to the device's own key, which the device signs as the new key: a board's
/// ADMIN_NEW_KEY); the fields a kind doesn't use are ignored. A slot's operation (set, empty) names
/// the key it expects in the slot (`was_verifier`, `was_key`), both empty for an empty slot.
#[allow(clippy::too_many_arguments)]
pub fn make_request(owner: &str, number: &str, kind: &str, slot: u8, verifier: &str, key: &str, reset: bool, was_verifier: &str, was_key: &str) -> R<String> {
    let owner = bytes::<20>(owner, "the owner")?;
    let number: u64 = number.trim().parse().map_err(|_| "the number: a whole number from 1".to_string())?;
    admin::check_number(number).map_err(|e| e.to_string())?;
    let key_ref = || -> R<KeyRef> { Ok(KeyRef { verifier: bytes::<20>(verifier, "the verifier")?, key: bytes::<32>(key, "the key")? }) };
    let was = || -> R<KeyRef> {
        if was_verifier.trim().is_empty() && was_key.trim().is_empty() {
            return Ok(KeyRef::NONE);
        }
        Ok(KeyRef { verifier: bytes::<20>(was_verifier, "the expected key's verifier")?, key: bytes::<32>(was_key, "the expected key")? })
    };
    let ask = match kind {
        "set" => Ask::Op(Op::Set { slot, was: was()?, key: key_ref()? }),
        "empty" => Ask::Op(Op::Set { slot, was: was()?, key: KeyRef::NONE }),
        "update" => Ask::Op(Op::Update { key: key_ref()?, reset }),
        "new-words" => Ask::UpdateToNewWords { reset },
        "as-new-key" => Ask::AsNewKey { reset },
        _ => return Err(format!("no request of kind {kind}")),
    };
    let req = admin::Request { owner, number, ask };
    // the phone's own reading, so that a request it would refuse isn't shown
    let cbor = req.to_cbor();
    admin::Request::from_cbor(&cbor).map_err(|e| e.to_string())?;
    Ok(ur::ur::encode(&cbor, &ur::Type::Custom(REQUEST_TYPE)).to_uppercase())
}

/// A request's CBOR from its QR text, as a board takes it (ADMIN_SIGN): the same bytes the phone
/// reads, checked as the phone checks them.
pub fn request_cbor(text: &str) -> R<Vec<u8>> {
    let cbor = single_part(text, REQUEST_TYPE)?;
    admin::Request::from_cbor(&cbor).map_err(|e| e.to_string())?;
    Ok(cbor)
}

/// The pairing check code the phone shows for a slot that gets `key`.
pub fn check_code(owner: &str, slot: u8, key: &str) -> R<String> {
    Ok(phrase::check_code_text(&bytes::<20>(owner, "the owner")?, slot, &bytes::<32>(key, "the key")?))
}

/// The owner's address of a first admin key (provisional contracts).
pub fn owner_of(verifier: &str, key: &str) -> R<String> {
    let k = KeyRef { verifier: bytes::<20>(verifier, "the verifier")?, key: bytes::<32>(key, "the key")? };
    Ok(h(&admin::owner_address(&k).map_err(|e| e.to_string())?))
}

// --- what the phone shows ---

fn single_part(text: &str, ur_type: &str) -> R<Vec<u8>> {
    let t = text.trim().to_ascii_lowercase();
    if !t.starts_with(&format!("ur:{ur_type}/")) {
        return Err(format!("not a {ur_type}"));
    }
    match ur::ur::decode(&t) {
        Ok((ur::ur::Kind::SinglePart, data)) => Ok(data),
        Ok(_) => Err("a part of several, where one code was expected".into()),
        Err(e) => Err(format!("damaged: {e}")),
    }
}

/// The phone's setup code, as JSON: the admin key, the owner it gives, and whether the owner
/// written in the code is that one.
pub fn read_admin_key(text: &str) -> R<String> {
    read_admin_key_cbor(&single_part(text, KEY_TYPE)?)
}

/// The same from the setup code's bytes, as a board sends them (ADMIN_INFO).
pub fn read_admin_key_cbor(cbor: &[u8]) -> R<String> {
    let info = admin::AdminKeyInfo::from_cbor(cbor).map_err(|e| e.to_string())?;
    let computed = admin::owner_address(&info.key).map_err(|e| e.to_string())?;
    Ok(format!(
        r#"{{"verifier":"{}","key":"{}","owner":"{}","ownerMatches":{}}}"#,
        h(&info.key.verifier),
        h(&info.key.key),
        h(&info.owner),
        computed == info.owner
    ))
}

/// The phone's answer, put back together from the parts of its animated QR code.
#[derive(Default)]
pub struct Collector {
    decoder: ur::Decoder,
    whole: Option<Vec<u8>>,
    of: usize,
    seen: usize,
}

impl Collector {
    /// Takes one code's text; JSON progress: {"have": parts resolved, "of": parts, "done"}.
    pub fn take(&mut self, text: &str) -> R<String> {
        self.take_as(text, SIGNATURE_TYPE)
    }

    fn take_as(&mut self, text: &str, kind: &str) -> R<String> {
        let t = text.trim().to_ascii_lowercase();
        if !t.starts_with(&format!("ur:{kind}/")) {
            return Err(format!("not a {kind}"));
        }
        if self.whole.is_none() {
            match ur::ur::decode(&t).map_err(|e| format!("damaged: {e}"))? {
                (ur::ur::Kind::SinglePart, data) => self.whole = Some(data),
                (ur::ur::Kind::MultiPart, _) => {
                    // ur:type/seq-count/body
                    if let Some(count) = t.split('/').nth(1).and_then(|s| s.split('-').nth(1)).and_then(|c| c.parse().ok()) {
                        self.of = count;
                    }
                    self.decoder.receive(&t).map_err(|e| format!("a part that doesn't fit: {e}"))?;
                    self.seen += 1;
                    if self.decoder.complete() {
                        self.whole = self.decoder.message().map_err(|e| e.to_string())?;
                    }
                }
            }
        }
        let done = self.whole.is_some();
        let have = if done { self.of } else { self.decoder.resolved_fragment_count().unwrap_or(0) };
        Ok(format!(r#"{{"have":{have},"of":{},"codes":{},"done":{done}}}"#, self.of, self.seen))
    }

    /// The answer read and checked, as JSON; an error until every part is in.
    pub fn result(&self) -> R<String> {
        describe(self.whole.as_ref().ok_or("not every part is in yet")?)
    }

    /// The call that applies the answer, as [`answer_call`]; an error until every part is in.
    pub fn call(&self) -> R<String> {
        answer_call(self.whole.as_ref().ok_or("not every part is in yet")?)
    }

    /// The answer's bytes, checked as [`describe`] checks them: for a half of an update (a phone's
    /// as the new key), which goes into [`join_update`] with the other half; its own call would be
    /// refused by the owner, whose admin key didn't sign it. An error until every part is in.
    pub fn bytes(&self) -> R<Vec<u8>> {
        let whole = self.whole.as_ref().ok_or("not every part is in yet")?;
        describe(whole)?;
        Ok(whole.clone())
    }
}

/// The call that applies an answer whose signatures hold, as JSON: the owner, the operation's
/// number, the admin key that signed, and the calldata (setSlot or update) for the owner. The
/// caller sends it only to a chain where the owner's counter is the number less one and its admin
/// key is the signer; the owner checks both again.
pub fn answer_call(cbor: &[u8]) -> R<String> {
    let resp = admin::Response::from_cbor(cbor).map_err(|e| e.to_string())?;
    let checked = admin::check(&resp).map_err(|e| e.to_string())?;
    if !checked.signature {
        return Err("the admin key's signature doesn't hold".into());
    }
    let call = match resp.op {
        Op::Set { slot, was, key } => admin_owner::set_slot_call(slot, &was, &key, &resp.signature),
        Op::Update { key, reset } => {
            let new = match (checked.new_key, &resp.new_key_signature) {
                (None, _) => &[][..],
                (Some(true), Some(s)) => &s[..],
                _ => return Err("the new admin key's signature is missing or doesn't hold".into()),
            };
            admin_owner::update_call(&key, reset, &resp.signature, new)
        }
    }
    .map_err(|e| e.to_string())?;
    Ok(format!(
        r#"{{"owner":"{}","number":"{}","signer":{{"verifier":"{}","key":"{}"}},"call":"{}"}}"#,
        h(&resp.owner),
        resp.number,
        h(&resp.signer.verifier),
        h(&resp.signer.key),
        h(&call)
    ))
}

/// The two halves of an update to another admin key joined into one answer (core
/// `admin::join_update`): `current`, the current admin key's answer to the update, and `new`, the
/// answer of the device that holds the new key (an update as the new key: a board's
/// ADMIN_NEW_KEY, or a second admin key in the browser). As JSON: the owner, the operation's
/// number and op, the current admin key that signed, the calldata of `update` for the owner (to
/// send on every chain where the owner's counter is the number less one and its admin key is the
/// signer), and the joined answer's CBOR, which [`describe`] and [`answer_call`] read as an update
/// to new words.
pub fn join_update(current: &[u8], new: &[u8]) -> R<String> {
    let cur = admin::Response::from_cbor(current).map_err(|e| format!("the current key's half: {e}"))?;
    let new = admin::Response::from_cbor(new).map_err(|e| format!("the new key's half: {e}"))?;
    let joined = admin::join_update(&cur, &new).map_err(|e| e.to_string())?;
    let Op::Update { key, reset } = joined.op else { unreachable!("join_update joins updates") };
    let call = admin_owner::update_call(&key, reset, &joined.signature, joined.new_key_signature.as_deref().unwrap_or_default()).map_err(|e| e.to_string())?;
    Ok(format!(
        r#"{{"owner":"{}","number":"{}","op":{{"kind":"update","verifier":"{}","key":"{}","reset":{reset}}},"signer":{{"verifier":"{}","key":"{}"}},"call":"{}","answer":"{}"}}"#,
        h(&joined.owner),
        joined.number,
        h(&key.verifier),
        h(&key.key),
        h(&joined.signer.verifier),
        h(&joined.signer.key),
        h(&call),
        h(&joined.to_cbor())
    ))
}

/// An answer's fields and what its signatures say, as JSON. `signerIsNewKey`: an update signed by
/// the key it updates to, with no second signature: a device's half as the new key, or the current
/// admin key keeping itself; only the first goes into [`join_update`].
pub fn describe(cbor: &[u8]) -> R<String> {
    let resp = admin::Response::from_cbor(cbor).map_err(|e| e.to_string())?;
    let checked = admin::check(&resp).map_err(|e| e.to_string())?;
    let digest = admin::digest(&resp.owner, resp.number, &resp.op);
    let signer_owner = admin::owner_address(&resp.signer).map_err(|e| e.to_string())?;
    let mut j = String::new();
    write!(j, r#"{{"owner":"{}","number":"{}","#, h(&resp.owner), resp.number).unwrap();
    match resp.op {
        Op::Set { slot, was, key } => write!(
            j,
            r#""op":{{"kind":"{}","slot":{slot},"verifier":"{}","key":"{}","was":{{"verifier":"{}","key":"{}"}}}},"#,
            if key.is_none() { "empty" } else { "set" },
            h(&key.verifier),
            h(&key.key),
            h(&was.verifier),
            h(&was.key)
        ),
        Op::Update { key, reset } => write!(j, r#""op":{{"kind":"update","verifier":"{}","key":"{}","reset":{reset}}},"#, h(&key.verifier), h(&key.key)),
    }
    .unwrap();
    write!(
        j,
        r#""signer":{{"verifier":"{}","key":"{}","isFirstAdminKey":{}}},"digest":"{}","signature":{{"bytes":{},"valid":{}}},"#,
        h(&resp.signer.verifier),
        h(&resp.signer.key),
        signer_owner == resp.owner,
        h(&digest),
        resp.signature.len(),
        checked.signature
    )
    .unwrap();
    match (&resp.new_key_signature, checked.new_key) {
        (_, None) => j.push_str(r#""newKeySignature":null,"#),
        (Some(s), Some(ok)) => write!(j, r#""newKeySignature":{{"bytes":{},"valid":{ok}}},"#, s.len()).unwrap(),
        (None, Some(_)) => j.push_str(r#""newKeySignature":"missing","#),
    }
    let signer_is_new_key = matches!(resp.op, Op::Update { key, .. } if key == resp.signer) && resp.new_key_signature.is_none();
    write!(j, r#""signerIsNewKey":{signer_is_new_key},"bytes":{}}}"#, cbor.len()).unwrap();
    Ok(j)
}

// --- QR codes ---

/// A QR code's modules: the first byte its width, then one byte a module (1 dark), row by row.
pub fn qr_modules(text: &str) -> R<Vec<u8>> {
    let code = qrcode::QrCode::with_error_correction_level(text.as_bytes(), qrcode::EcLevel::M).map_err(|e| e.to_string())?;
    let w = code.width();
    let mut out = Vec::with_capacity(1 + w * w);
    out.push(w as u8);
    out.extend(code.to_colors().iter().map(|c| (*c == qrcode::Color::Dark) as u8));
    Ok(out)
}

/// The texts of the QR codes in a greyscale picture (one byte a pixel, row by row).
pub fn scan(grey: &[u8], width: usize, height: usize) -> Vec<String> {
    if grey.len() < width * height {
        return Vec::new();
    }
    let mut img = rqrr::PreparedImage::prepare_from_greyscale(width, height, |x, y| grey[y * width + x]);
    img.detect_grids().iter().filter_map(|g| g.decode().ok().map(|(_, text)| text)).collect()
}

// --- for JavaScript ---

fn js<T>(r: R<T>) -> Result<T, JsError> {
    r.map_err(|e| JsError::new(&e))
}

#[wasm_bindgen(js_name = makeRequest)]
#[allow(clippy::too_many_arguments)]
pub fn make_request_js(owner: &str, number: &str, kind: &str, slot: u8, verifier: &str, key: &str, reset: bool, was_verifier: &str, was_key: &str) -> Result<String, JsError> {
    js(make_request(owner, number, kind, slot, verifier, key, reset, was_verifier, was_key))
}

#[wasm_bindgen(js_name = requestCbor)]
pub fn request_cbor_js(text: &str) -> Result<Vec<u8>, JsError> {
    request_cbor(text).map_err(|e| JsError::new(&e))
}

#[wasm_bindgen(js_name = checkCode)]
pub fn check_code_js(owner: &str, slot: u8, key: &str) -> Result<String, JsError> {
    js(check_code(owner, slot, key))
}

#[wasm_bindgen(js_name = ownerOf)]
pub fn owner_of_js(verifier: &str, key: &str) -> Result<String, JsError> {
    js(owner_of(verifier, key))
}

/// LeanSphincsFVerifier, the verifier of leanSphincs-f keys.
#[wasm_bindgen(js_name = verifierF)]
pub fn verifier_f() -> String {
    h(&admin::VERIFIER_F)
}

#[wasm_bindgen(js_name = readAdminKey)]
pub fn read_admin_key_js(text: &str) -> Result<String, JsError> {
    js(read_admin_key(text))
}

#[wasm_bindgen(js_name = readAdminKeyCbor)]
pub fn read_admin_key_cbor_js(cbor: &[u8]) -> Result<String, JsError> {
    js(read_admin_key_cbor(cbor))
}

/// An answer's bytes, as a board sends them (ADMIN_SIGNED): what [`describe`] says of it.
#[wasm_bindgen(js_name = describeAnswer)]
pub fn describe_js(cbor: &[u8]) -> Result<String, JsError> {
    js(describe(cbor))
}

/// Two answers' bytes, the current admin key's half and the new key's: one update, as [`join_update`].
#[wasm_bindgen(js_name = joinUpdate)]
pub fn join_update_js(current: &[u8], new: &[u8]) -> Result<String, JsError> {
    js(join_update(current, new))
}

/// An answer's bytes: the call that applies it, as [`answer_call`].
#[wasm_bindgen(js_name = answerCall)]
pub fn answer_call_js(cbor: &[u8]) -> Result<String, JsError> {
    js(answer_call(cbor))
}

#[wasm_bindgen(js_name = qrModules)]
pub fn qr_modules_js(text: &str) -> Result<Vec<u8>, JsError> {
    js(qr_modules(text))
}

#[wasm_bindgen(js_name = scan)]
pub fn scan_js(grey: &[u8], width: usize, height: usize) -> Vec<String> {
    scan(grey, width, height)
}

#[wasm_bindgen(js_name = Answer)]
#[derive(Default)]
pub struct AnswerJs(Collector);

#[wasm_bindgen(js_class = Answer)]
impl AnswerJs {
    #[wasm_bindgen(constructor)]
    pub fn new() -> AnswerJs {
        AnswerJs::default()
    }

    pub fn take(&mut self, text: &str) -> Result<String, JsError> {
        js(self.0.take(text))
    }

    pub fn result(&self) -> Result<String, JsError> {
        js(self.0.result())
    }

    pub fn call(&self) -> Result<String, JsError> {
        js(self.0.call())
    }

    pub fn bytes(&self) -> Result<Vec<u8>, JsError> {
        js(self.0.bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const V: &str = "0x065259C4799A415065184B1e4d622517859A2adf";

    #[test]
    fn requests_read_back() {
        let owner = "0x".to_string() + &"11".repeat(20);
        let key = "0x".to_string() + &"42".repeat(32);
        let text = make_request(&owner, "9", "set", 3, V, &key, false, "", "").unwrap();
        let req = admin::Request::from_cbor(&single_part(&text, REQUEST_TYPE).unwrap()).unwrap();
        assert_eq!(req, admin::Request { owner: [0x11; 20], number: 9, ask: Ask::Op(Op::Set { slot: 3, was: KeyRef::NONE, key: KeyRef::f([0x42; 32]) }) });
        assert!(make_request(&owner, "9", "set", 4, V, &key, false, "", "").is_err());
        assert!(make_request(&owner, "-1", "empty", 1, "", "", false, V, &key).is_err());
        // emptying the slot that holds 0x42…42, and replacing it: the expected key in the request
        let was = |t: &str| match admin::Request::from_cbor(&single_part(t, REQUEST_TYPE).unwrap()).unwrap().ask {
            Ask::Op(Op::Set { was, .. }) => was,
            a => panic!("{a:?}"),
        };
        assert_eq!(was(&make_request(&owner, "9", "empty", 3, "", "", false, V, &key).unwrap()), KeyRef::f([0x42; 32]));
        assert_eq!(was(&make_request(&owner, "9", "set", 3, V, &("0x".to_string() + &"43".repeat(32)), false, V, &key).unwrap()), KeyRef::f([0x42; 32]));
        assert!(make_request(&owner, "9", "empty", 3, "", "", false, V, "").is_err());
        let words = make_request(&owner, "1", "new-words", 0, "", "", true, "", "").unwrap();
        // the first operation is number 1, and the counter stops at 2^24 - 1
        assert!(make_request(&owner, "0", "new-words", 0, "", "", true, "", "").is_err());
        assert!(make_request(&owner, "16777216", "new-words", 0, "", "", true, "", "").is_err());
        assert_eq!(admin::Request::from_cbor(&single_part(&words, REQUEST_TYPE).unwrap()).unwrap().ask, Ask::UpdateToNewWords { reset: true });
        assert_eq!(check_code(&owner, 3, &key).unwrap(), phrase::check_code_text(&[0x11; 20], 3, &[0x42; 32]));
        // a board takes the request's bytes: the CBOR inside the code, upper or lower case
        let want = admin::Request { owner: [0x11; 20], number: 9, ask: Ask::Op(Op::Set { slot: 3, was: KeyRef::NONE, key: KeyRef::f([0x42; 32]) }) }.to_cbor();
        assert_eq!(request_cbor(&text).unwrap(), want);
        assert_eq!(request_cbor(&text.to_lowercase()).unwrap(), want);
        assert!(request_cbor("UR:WINTERLOCK-ADMIN-KEY/AEAE").is_err());
    }

    /// What the phone would show, as text, to try the page without a phone: its setup code, a
    /// request it would get (slot 2 gets 0x42…42, number 4) and its answer's parts, all from the
    /// words of 16 bytes of 1s. `DEMO_DIR=dir cargo test -p winterlock-admin-tool demo -- --ignored`
    #[test]
    #[ignore]
    fn demo_files() {
        let dir = std::path::PathBuf::from(std::env::var("DEMO_DIR").expect("DEMO_DIR"));
        let admin_key = admin::admin_key(&[1; 16]).unwrap();
        let info = admin::admin_key_info(&admin_key).unwrap();
        std::fs::write(dir.join("admin-key.txt"), ur::ur::encode(&info.to_cbor(), &ur::Type::Custom(KEY_TYPE)).to_uppercase() + "\n").unwrap();
        let req = admin::Request { owner: info.owner, number: 4, ask: Ask::Op(Op::Set { slot: 2, was: KeyRef::NONE, key: KeyRef::f([0x42; 32]) }) };
        std::fs::write(dir.join("request.txt"), ur::ur::encode(&req.to_cbor(), &ur::Type::Custom(REQUEST_TYPE)).to_uppercase() + "\n").unwrap();
        let resp = admin::sign(&admin_key, &req, None).unwrap();
        let mut enc = ur::Encoder::new(&resp.to_cbor(), 200, SIGNATURE_TYPE).unwrap();
        let parts: Vec<String> = (0..enc.fragment_count() + 4).map(|_| enc.next_part().unwrap().to_uppercase()).collect();
        std::fs::write(dir.join("answer.txt"), parts.join("\n") + "\n").unwrap();
        // the animated code as a camera would see it: a Y4M video (Chromium's fake camera takes
        // one) at 12 frames a second, each code held for 3 frames, as the phone's 4 codes a second
        let (w, h) = (640usize, 480usize);
        let mut video = format!("YUV4MPEG2 W{w} H{h} F12:1 Ip A1:1 C420jpeg\n").into_bytes();
        for part in &parts {
            let m = qr_modules(part).unwrap();
            let n = m[0] as usize;
            let scale = (h - 40) / (n + 8);
            let (x0, y0) = ((w - n * scale) / 2, (h - n * scale) / 2);
            let mut grey = vec![235u8; w * h];
            for y in 0..n * scale {
                for x in 0..n * scale {
                    if m[1 + (y / scale) * n + x / scale] == 1 {
                        grey[(y0 + y) * w + x0 + x] = 20;
                    }
                }
            }
            for _ in 0..3 {
                video.extend_from_slice(b"FRAME\n");
                video.extend_from_slice(&grey);
                video.extend(std::iter::repeat_n(128u8, w * h / 2));
            }
        }
        std::fs::write(dir.join("answer.y4m"), video).unwrap();
    }

    /// The request fixture (android/rust/fixtures) as this page draws it, one line of 0/1 a row:
    /// the phone's reader (ZXing) reads it in app/src/test. Written with WRITE_FIXTURES=1.
    #[test]
    fn the_phones_request_as_drawn_here() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../rust/fixtures");
        let text = std::fs::read_to_string(format!("{dir}/request-set-slot.txt")).unwrap();
        let m = qr_modules(text.trim()).unwrap();
        let w = m[0] as usize;
        let rows: String = (0..w).map(|y| m[1 + y * w..1 + (y + 1) * w].iter().map(|&b| if b == 1 { '1' } else { '0' }).collect::<String>() + "\n").collect();
        let path = format!("{dir}/request-set-slot.modules.txt");
        if std::env::var_os("WRITE_FIXTURES").is_some() {
            std::fs::write(&path, &rows).unwrap();
        }
        assert_eq!(std::fs::read_to_string(&path).unwrap(), rows);
    }

    /// A code drawn at 4 pixels a module, with a quiet zone, is read back.
    #[test]
    fn qr_codes_draw_and_scan() {
        let text = make_request(&("0x".to_string() + &"11".repeat(20)), "1", "empty", 2, "", "", false, V, &("0x".to_string() + &"42".repeat(32))).unwrap();
        let m = qr_modules(&text).unwrap();
        let w = m[0] as usize;
        let (scale, quiet) = (4, 4);
        let side = (w + 2 * quiet) * scale;
        let mut grey = vec![255u8; side * side];
        for y in 0..w {
            for x in 0..w {
                if m[1 + y * w + x] == 1 {
                    for dy in 0..scale {
                        for dx in 0..scale {
                            grey[((y + quiet) * scale + dy) * side + (x + quiet) * scale + dx] = 0;
                        }
                    }
                }
            }
        }
        assert_eq!(scan(&grey, side, side), vec![text]);
    }

    /// The phone's answer, signed with a 12-word admin key and cut into parts, comes back whole
    /// with every third part missed, and its signature checks.
    #[test]
    fn an_answer_is_collected_and_checked() {
        let admin_key = admin::admin_key(&[1; 16]).unwrap();
        let info = admin::admin_key_info(&admin_key).unwrap();
        let read = read_admin_key(&ur::ur::encode(&info.to_cbor(), &ur::Type::Custom(KEY_TYPE)).to_uppercase()).unwrap();
        assert!(read.contains(r#""ownerMatches":true"#), "{read}");
        assert_eq!(read_admin_key_cbor(&info.to_cbor()).unwrap(), read);

        let req = admin::Request { owner: info.owner, number: 4, ask: Ask::Op(Op::Set { slot: 2, was: KeyRef::NONE, key: KeyRef::f([0x42; 32]) }) };
        let resp = admin::sign(&admin_key, &req, None).unwrap();
        let mut enc = ur::Encoder::new(&resp.to_cbor(), 200, SIGNATURE_TYPE).unwrap();
        let mut c = Collector::default();
        assert!(c.result().is_err());
        let mut sent = 0;
        loop {
            let part = enc.next_part().unwrap().to_uppercase();
            sent += 1;
            if sent % 3 == 0 {
                continue;
            }
            if c.take(&part).unwrap().contains(r#""done":true"#) {
                break;
            }
            assert!(sent < 200);
        }
        let out = c.result().unwrap();
        for want in [r#""kind":"set","slot":2"#, r#""isFirstAdminKey":true"#, r#""signature":{"bytes":4660,"valid":true}"#, r#""newKeySignature":null"#] {
            assert!(out.contains(want), "{want} in {out}");
        }
        // the call that applies it: setSlot(2, nothing expected, the key verifier, 0x42…42, the signature)
        let call = c.call().unwrap();
        let want = admin_owner::set_slot_call(2, &KeyRef::NONE, &KeyRef::f([0x42; 32]), &resp.signature).unwrap();
        assert!(call.contains(&format!(r#""call":"{}""#, hex::encode0x(&want))), "{call}");
        assert!(call.contains(r#""number":"4""#) && call.contains(&hex::encode0x(&info.key.key)), "{call}");
        // an answer altered on the way fails its check, and gives no call
        let mut bad = resp.clone();
        bad.number = 5;
        assert!(describe(&bad.to_cbor()).unwrap().contains(r#""valid":false"#));
        assert!(answer_call(&bad.to_cbor()).is_err());
        // an update to another key needs that key's signature too
        let up = admin::Request { owner: info.owner, number: 5, ask: Ask::Op(Op::Update { key: KeyRef::f([0x42; 32]), reset: false }) };
        assert!(answer_call(&admin::sign(&admin_key, &up, None).unwrap().to_cbor()).is_err());
        let next = admin::admin_key(&[2; 16]).unwrap();
        let words = admin::Request { owner: info.owner, number: 5, ask: Ask::UpdateToNewWords { reset: true } };
        let both = admin::sign(&admin_key, &words, Some(&next)).unwrap();
        let call = answer_call(&both.to_cbor()).unwrap();
        let want = admin_owner::update_call(&KeyRef::f(next.public_key()), true, &both.signature, both.new_key_signature.as_ref().unwrap()).unwrap();
        assert!(call.contains(&hex::encode0x(&want)), "{call}");
        // another kind of code is refused
        assert!(Collector::default().take("UR:WINTERLOCK-ADMIN-REQUEST/AEAE").is_err());
    }

    /// An update to a key held elsewhere, in two halves: the current admin key's, and the new key's
    /// own as the new key (here a second key in this process, as a second browser key's), joined
    /// into one answer and its call.
    #[test]
    fn two_halves_join() {
        let current = admin::admin_key(&[0; 16]).unwrap();
        let next = admin::admin_key(&[2; 16]).unwrap();
        let owner = admin::admin_key_info(&current).unwrap().owner;
        let nk = KeyRef::f(next.public_key());
        let text = make_request(&h(&owner), "5", "as-new-key", 0, "", "", true, "", "").unwrap();
        let req = admin::Request::from_cbor(&request_cbor(&text).unwrap()).unwrap();
        assert_eq!(req.ask, Ask::AsNewKey { reset: true });
        let half_new = admin::sign(&next, &req, None).unwrap().to_cbor();
        assert!(describe(&half_new).unwrap().contains(r#""signerIsNewKey":true"#));
        // the half as the phone shows it, read back whole
        let mut enc = ur::Encoder::new(&half_new, 200, SIGNATURE_TYPE).unwrap();
        let mut c = Collector::default();
        assert!(c.bytes().is_err());
        while !c.take(&enc.next_part().unwrap().to_uppercase()).unwrap().contains(r#""done":true"#) {}
        assert_eq!(c.bytes().unwrap(), half_new);
        let up = admin::Request { owner, number: 5, ask: Ask::Op(Op::Update { key: nk, reset: true }) };
        let half_cur = admin::sign(&current, &up, None).unwrap().to_cbor();
        assert!(describe(&half_cur).unwrap().contains(r#""signerIsNewKey":false"#));
        let j = join_update(&half_cur, &half_new).unwrap();
        let both = admin::Response::from_cbor(&hex::decode(j.split(r#""answer":""#).nth(1).unwrap().trim_end_matches("\"}")).unwrap()).unwrap();
        let want = admin_owner::update_call(&nk, true, &both.signature, both.new_key_signature.as_ref().unwrap()).unwrap();
        assert!(j.contains(r#""number":"5""#) && j.contains(&hex::encode0x(&want)), "{j}");
        // the joined answer reads as an update to new words does: both signatures, its call the same
        assert!(answer_call(&both.to_cbor()).unwrap().contains(&hex::encode0x(&want)));
        // the halves the wrong way round, or one twice
        assert!(join_update(&half_new, &half_cur).is_err() && join_update(&half_cur, &half_cur).is_err());
    }
}
