//! Testnet QR exchange for an offline transaction key. The only device implementation
//! so far is the disposable phone example. No secrets or signature logs cross this link.
use super::{Collector, R, js, single_part};
use wasm_bindgen::prelude::*;
use winterlock_core::{
    admin_owner::{self, TreePlace},
    keccak::keccak256,
    leansphincs_f, wots,
};

pub const SETUP: &str = "winterlock-companion-key";
pub const REQUEST: &str = "winterlock-companion-request";
pub const ANSWER: &str = "winterlock-companion-answer";
pub const HEIGHT: u32 = 10;

/// Setup: independent transaction public key followed by the usual admin setup CBOR.
#[wasm_bindgen(js_name = companionSetup)]
pub fn setup(text: &str) -> Result<Vec<u8>, JsError> {
    let b = js(single_part(text, SETUP))?;
    if b.len() <= 32 || b.len() > 256 {
        return Err(JsError::new("Invalid companion setup code"));
    }
    Ok(b)
}

pub struct Request<'a> {
    pub key: [u8; 32],
    pub at: TreePlace,
    pub transaction: Option<(wots::Value, &'a [u8])>,
}

pub fn decode(text: &str) -> R<Vec<u8>> {
    single_part(text, REQUEST)
}
/// Fixed-width big-endian v1 header, followed only for a transaction by its enrolled
/// root and full SafeTx fields (encodeForCore).
pub fn parse(b: &[u8]) -> R<Request<'_>> {
    if b.len() < 87 || b.len() > 800 || b[0] != 1 {
        return Err("Invalid companion request".into());
    }
    let at = TreePlace {
        chain: u32::from_be_bytes(b[34..38].try_into().unwrap()).into(),
        owner: b[38..58].try_into().unwrap(),
        safe: b[58..78].try_into().unwrap(),
        slot: b[78],
        setting: u32::from_be_bytes(b[79..83].try_into().unwrap()),
        start: u32::from_be_bytes(b[83..87].try_into().unwrap()).into(),
    };
    at.check().map_err(|e| e.to_string())?;
    if !matches!(at.chain, 11155111 | 421614 | 11155420) {
        return Err("Companion testing requires a supported testnet".into());
    }
    let transaction = match b[1] {
        0 if b.len() == 87 => None,
        1 if b.len() >= 87 + wots::N + 221 => Some((b[87..87 + wots::N].try_into().unwrap(), &b[87 + wots::N..])),
        _ => return Err("Invalid companion operation or length".into()),
    };
    Ok(Request {
        key: b[2..34].try_into().unwrap(),
        at,
        transaction,
    })
}

/// Construct the calldata locally only after verifying the device's certificate on the
/// exact place and public key. Transaction replies also pass treeUse and EIP-1271 in the app.
fn checked(request: &[u8], reply: &[u8]) -> R<Vec<u8>> {
    let r = parse(request)?;
    let data = reply.strip_prefix(&keccak256(request)).ok_or("The phone answered a different request")?;
    if r.transaction.is_some() {
        return Ok(data.to_vec());
    }
    if data.len() != wots::N + leansphincs_f::SIG_BYTES {
        return Err("Invalid tree certificate length".into());
    }
    let root = data[..wots::N].try_into().unwrap();
    let sig = &data[wots::N..];
    let digest = admin_owner::tree_digest(&r.at, &root, HEIGHT).map_err(|e| e.to_string())?;
    if !leansphincs_f::verify(&r.key, &digest, sig) {
        return Err("The phone's tree signature does not match the paired key".into());
    }
    let call = admin_owner::enroll_call(&r.at, &root, HEIGHT, sig).map_err(|e| e.to_string())?;
    Ok([root.as_slice(), &call].concat())
}
#[wasm_bindgen]
pub struct CompanionAnswer {
    request: Vec<u8>,
    parts: Collector,
}

#[wasm_bindgen]
impl CompanionAnswer {
    #[wasm_bindgen(constructor)]
    pub fn new(request: &[u8]) -> Result<CompanionAnswer, JsError> {
        js(parse(request))?;
        Ok(Self {
            request: request.to_vec(),
            parts: Collector::default(),
        })
    }

    pub fn qr(&self) -> String {
        ur::ur::encode(&self.request, &ur::Type::Custom(REQUEST)).to_uppercase()
    }

    pub fn take(&mut self, text: &str) -> Result<String, JsError> {
        if text.len() > 1024 {
            return Err(JsError::new("Companion fragment is too long"));
        }
        js(self.parts.take_as(text, ANSWER))
    }

    pub fn result(&self) -> Result<Vec<u8>, JsError> {
        let reply = self.parts.whole.as_deref().ok_or_else(|| JsError::new("Scan the remaining codes"))?;
        js(checked(&self.request, reply))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use winterlock_core::derive::erc8499;

    fn header() -> Vec<u8> {
        let mut b = vec![1; 87];
        b[1] = 0;
        b[34..38].copy_from_slice(&11155111u32.to_be_bytes());
        b[79..83].copy_from_slice(&1u32.to_be_bytes());
        b
    }

    #[test]
    fn only_a_complete_testnet_request() {
        let mut b = header();
        assert!(parse(&b).is_ok());
        for len in 0..87 {
            assert!(parse(&b[..len]).is_err());
        }
        for id in [1u32, 10, 42161] {
            b[34..38].copy_from_slice(&id.to_be_bytes());
            assert!(parse(&b).is_err());
        }
        b[34..38].copy_from_slice(&421614u32.to_be_bytes());
        b[1] = 1;
        b.extend([0; wots::N + 220]);
        assert!(parse(&b).is_err());
        b.push(0);
        assert!(parse(&b).unwrap().transaction.is_some());
        b.resize(801, 0);
        assert!(parse(&b).is_err());
    }

    #[test]
    fn enrollment_authenticates_the_place_and_key_even_with_a_rewritten_request_tag() {
        let mut b = header();
        let k = erc8499::stateless_f_key(&erc8499::device_root(&[7; 32])).unwrap();
        b[2..34].copy_from_slice(&k.public_key());
        let r = parse(&b).unwrap();
        let root = [4; wots::N];
        let sig = admin_owner::sign_tree(&k, &r.at, &root, HEIGHT).unwrap();
        let mut reply = [keccak256(&b).as_slice(), &root, &sig].concat();
        assert_eq!(
            &checked(&b, &reply).unwrap()[wots::N..],
            &admin_owner::enroll_call(&r.at, &root, HEIGHT, &sig).unwrap()
        );
        for index in [2, 38, 58, 82, 86] {
            let mut other = b.clone();
            other[index] ^= 2;
            reply[..32].copy_from_slice(&keccak256(&other));
            assert!(checked(&other, &reply).is_err());
        }
    }
}
