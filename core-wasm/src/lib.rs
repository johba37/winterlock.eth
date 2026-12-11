//! WebAssembly bindings of `winterlock-core` for the signer app (`app/`). Thin wrappers: every
//! format, digest and rule is the core's. Bytes cross as `Uint8Array`; errors as `Error` with the
//! core's own words.
//!
//! The key log's storage contract across the boundary (the core's `KeyLogStore` is synchronous,
//! IndexedDB isn't):
//! 1. [`pick_use`] reads every use the app's durable log holds for a tree into the one-time
//!    machine (`keylog::onetime`: `read` each, `decide`; formal/device proves things about it) and
//!    says which slot and key would sign the hash: the use to record.
//! 2. The app writes that use to IndexedDB (a strict-durability transaction, completed), under a
//!    Web Lock for the device.
//! 3. [`admin_sign_transaction`] gets the uses read back from IndexedDB, now including the new one,
//!    reads them into the machine again, and signs only if `decide` says sign, with the key it
//!    names (through the core's `keylog::record_sign` over a store that can't append, which finds
//!    the use recorded and returns the `Recorded` that signs). A log the machine refuses as damaged
//!    (a key recorded twice, or outside the tree) signs nothing.
//!
//! Keys follow ERC-8499 (`derive::erc8499`): a 12-word phrase's seed gives the admin key
//! ([`AdminKey`]); a device's 32 random bytes give its random root, from which come its device key
//! and its trees. The earlier derivation (`derive`'s own functions, the app's builds up to 494703c)
//! isn't reachable from here.
//!
//! Owners and keys: a member's owner is an AdminOwner (`admin`, `admin_owner`). Its admin key sets
//! the device slots 1 to 3; a device's key in a slot enrolls trees of one-time keys, which sign
//! transactions. Every key here is of the key type leanSphincs-f (D16,
//! `winterlock.eth/leanSPHINCS-f-keccak/b13`), checked on-chain by the leanSphincs-f key verifier
//! LeanSphincsFVerifier (`admin::VERIFIER_F`). The earlier owners (WinterlockOwner v2, the standard
//! owner, the combined owner) and the leanSphincs key type aren't reachable from here.
//!
//! Secrets: wrappers zero their own copies of seeds and roots when dropped. The core's leanSphincs key keeps
//! its own copy, which this crate can't reach; the app holds the member key only in a worker it
//! terminates afterwards, which discards the whole WebAssembly memory.

#![forbid(unsafe_code)]

use wasm_bindgen::prelude::*;
use winterlock_core::derive::{self, erc8499};
use winterlock_core::keylog::{self, KeyLogStore, KeyUse, TreeRef, onetime};
use winterlock_core::leansphincs::Node;
use winterlock_core::safe::{Operation, SafeTx};
use winterlock_core::stateless::{self, KeyType, Signer, budget};
use winterlock_core::admin::KeyRef;
use winterlock_core::{U256, admin, admin_owner, keccak, leansphincs_f, phrase, safe, wots};

fn js(e: impl core::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}

fn arr<const N: usize>(b: &[u8], what: &str) -> Result<[u8; N], JsError> {
    b.try_into().map_err(|_| JsError::new(&format!("{what}: expected {N} bytes, got {}", b.len())))
}

fn wipe(b: &mut [u8]) {
    b.fill(0);
    core::hint::black_box(b);
}

/// The phrase root of a phrase's seed; the caller's copy of the seed is untouched.
fn phrase_root(phrase_seed: &[u8]) -> Result<erc8499::Root, JsError> {
    let mut s = arr::<32>(phrase_seed, "seed")?;
    let r = erc8499::phrase_root(&s).map_err(js);
    wipe(&mut s);
    r
}

/// The random root of a device's 32 random bytes.
fn device_root(device_seed: &[u8]) -> Result<erc8499::Root, JsError> {
    let mut s = arr::<32>(device_seed, "seed")?;
    let r = erc8499::device_root(&s);
    wipe(&mut s);
    Ok(r)
}

/// The leanSphincs-f key seed of a root, wiping the root.
fn stateless_seed(mut root: erc8499::Root) -> Result<[u8; 32], JsError> {
    let k = erc8499::stateless_f_key_seed(&root);
    wipe(&mut root);
    k.map_err(js)
}

// --- phrase ---

/// The 24 words of a seed, separated by single spaces.
#[wasm_bindgen]
pub fn phrase_of_seed(seed: &[u8]) -> Result<String, JsError> {
    let mut s = arr::<32>(seed, "seed")?;
    let words = phrase::to_phrase(&s).join(" ");
    wipe(&mut s);
    Ok(words)
}

/// The seed a phrase encodes, as typed (forgiving: case, numbering, commas, four-letter
/// abbreviations). The error names the problem.
#[wasm_bindgen]
pub fn phrase_to_seed(text: &str) -> Result<Vec<u8>, JsError> {
    phrase::to_seed(text).map(|s| s.to_vec()).map_err(js)
}

/// The 12 words of a 16-byte seed (an admin key's phrase), separated by single spaces.
#[wasm_bindgen]
pub fn phrase_12_of_seed(seed: &[u8]) -> Result<String, JsError> {
    let mut s = arr::<16>(seed, "seed")?;
    let words = phrase::to_phrase_12(&s).join(" ");
    wipe(&mut s);
    Ok(words)
}

/// The 16-byte seed a 12-word phrase encodes, as typed (forgiving as phrase_to_seed is).
#[wasm_bindgen]
pub fn phrase_12_to_seed(text: &str) -> Result<Vec<u8>, JsError> {
    phrase::to_seed_12(text).map(|s| s.to_vec()).map_err(js)
}

/// The word of the list a typed token means, if one.
#[wasm_bindgen]
pub fn phrase_word(token: &str) -> Option<String> {
    phrase::word(token).map(|w| w.into())
}

/// Whether `answer` is word `position` (1 to 24) of `words` (space-separated), as typed.
#[wasm_bindgen]
pub fn phrase_matches(words: &str, position: usize, answer: &str) -> bool {
    if !(1..=phrase::WORDS).contains(&position) {
        return false;
    }
    let ws: Vec<&str> = words.split(' ').collect();
    phrase::matches(&ws, position, answer)
}

// --- keys ---

/// The gas account's private key for a phrase's seed (refused if zero or not below n).
#[wasm_bindgen]
pub fn gas_key(phrase_seed: &[u8]) -> Result<Vec<u8>, JsError> {
    let mut root = phrase_root(phrase_seed)?;
    let k = erc8499::gas_key(&root).map_err(js);
    wipe(&mut root);
    Ok(k?.to_vec())
}

/// Makes a leanSphincs-f key (the main key or a device key) a few kept nodes at a time, so a
/// worker can report progress between steps: 1,024 nodes of level 3, 8 leaves each.
#[wasm_bindgen]
pub struct KeyBuilder {
    seed: [u8; 32],
    plan: leansphincs_f::Plan,
    nodes: Vec<Node>,
    done: u32,
}

impl Drop for KeyBuilder {
    fn drop(&mut self) {
        wipe(&mut self.seed);
    }
}

#[wasm_bindgen]
impl KeyBuilder {
    fn with_seed(key_seed: [u8; 32]) -> Result<KeyBuilder, JsError> {
        let plan = leansphincs_f::plan(&key_seed, derive::STATELESS_F_B, leansphincs_f::DEFAULT_KEPT_LEVEL).map_err(js)?;
        Ok(KeyBuilder { seed: key_seed, plan, nodes: vec![[0u8; 16]; plan.count as usize], done: 0 })
    }

    /// The device key of a device's random seed.
    pub fn device(device_seed: &[u8]) -> Result<KeyBuilder, JsError> {
        KeyBuilder::with_seed(stateless_seed(device_root(device_seed)?)?)
    }

    /// The kept nodes to compute.
    pub fn total(&self) -> u32 {
        self.nodes.len() as u32
    }

    pub fn done(&self) -> u32 {
        self.done
    }

    /// Computes up to `n` more kept nodes; returns how many are done.
    pub fn step(&mut self, n: u32) -> u32 {
        let end = (self.done + n).min(self.total());
        let (a, b) = (self.done as usize, end as usize);
        let p = &self.plan;
        leansphincs_f::nodes(&p.p, &self.seed, p.level, p.first + self.done, &mut self.nodes[a..b]);
        self.done = end;
        end
    }

    /// The key, once every kept node is done.
    pub fn finish(mut self) -> Result<StatelessKey, JsError> {
        if self.done != self.total() {
            return Err(JsError::new("the key's kept nodes aren't all done"));
        }
        let nodes = core::mem::take(&mut self.nodes);
        let k = leansphincs_f::Key::from_nodes(&self.seed, derive::STATELESS_F_B, self.plan.level, nodes).map_err(js)?;
        Ok(StatelessKey { key: stateless::Key::LeanSphincsF(k) })
    }
}

/// A leanSphincs-f key: the main key (device 0) or a device key.
#[wasm_bindgen]
pub struct StatelessKey {
    key: stateless::Key,
}

#[wasm_bindgen]
impl StatelessKey {
    /// A device key from its seed and its cached kept nodes (public values), checked against the
    /// public key it must have.
    pub fn device_from_cache(device_seed: &[u8], kept: &[u8], public_key: &[u8]) -> Result<StatelessKey, JsError> {
        let mut key_seed = stateless_seed(device_root(device_seed)?)?;
        let count = 1usize << (derive::STATELESS_F_B - leansphincs_f::DEFAULT_KEPT_LEVEL);
        if kept.len() != 16 * count {
            wipe(&mut key_seed);
            return Err(JsError::new("the kept nodes have the wrong size"));
        }
        let nodes: Vec<Node> = kept.chunks_exact(16).map(|c| c.try_into().unwrap()).collect();
        let key = leansphincs_f::Key::from_nodes(&key_seed, derive::STATELESS_F_B, leansphincs_f::DEFAULT_KEPT_LEVEL, nodes);
        wipe(&mut key_seed);
        let key = key.map_err(js)?;
        if key.public_key()[..] != *public_key {
            return Err(JsError::new("the cached kept nodes give another public key"));
        }
        Ok(StatelessKey { key: stateless::Key::LeanSphincsF(key) })
    }

    /// Its ERC-8499 key type.
    pub fn key_type(&self) -> String {
        self.key.key_type().erc8499().into()
    }

    /// root ‖ P: the main key in the owner's code, or a device key in its certificate.
    pub fn public_key(&self) -> Vec<u8> {
        self.key.public_key().to_vec()
    }

    /// The kept nodes (16 KB of public values) to cache: the 1,024 nodes of level 3.
    pub fn kept_leaves(&self) -> Vec<u8> {
        match &self.key {
            stateless::Key::LeanSphincs(k) => k.kept_leaves_bytes(),
            stateless::Key::LeanSphincsF(k) => k.kept_nodes_bytes(),
        }
    }

}

// --- key trees ---

/// Makes a device's key tree for a Safe a few leaves at a time.
#[wasm_bindgen]
pub struct TreeBuilder {
    seed: wots::Seed,
    sk: [u8; 32],
    height: u32,
    leaves: Vec<wots::Value>,
    done: u32,
}

impl Drop for TreeBuilder {
    fn drop(&mut self) {
        wipe(&mut self.sk);
    }
}

#[wasm_bindgen]
impl TreeBuilder {
    pub fn total(&self) -> u32 {
        1 << self.height
    }

    pub fn done(&self) -> u32 {
        self.done
    }

    pub fn step(&mut self, n: u32) -> u32 {
        let end = (self.done + n).min(self.total());
        let (a, b) = (self.done as usize, end as usize);
        wots::leaves(&self.seed, &self.sk, self.done as u64, &wots::Prf::SIGNER, &mut self.leaves[a..b]);
        self.done = end;
        end
    }

    /// The tree's cache (public values: height, seed, leaves), once every leaf is done.
    pub fn finish(mut self) -> Result<Vec<u8>, JsError> {
        if self.done != self.total() {
            return Err(JsError::new("the tree's leaves aren't all done"));
        }
        let leaves = core::mem::take(&mut self.leaves);
        let t = wots::Tree::from_leaves(&self.seed, self.height, self.height, leaves, Vec::new()).map_err(js)?;
        Ok(t.to_bytes())
    }
}

/// The root (24 bytes) of a tree cache.
#[wasm_bindgen]
pub fn tree_root(cache: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(wots::Tree::from_bytes(cache).map_err(js)?.root.to_vec())
}

// --- Safe transactions ---

/// A SafeTx from the app's encoding: to (20) ‖ value (32) ‖ operation (1) ‖ safeTxGas (32) ‖
/// baseGas (32) ‖ gasPrice (32) ‖ gasToken (20) ‖ refundReceiver (20) ‖ nonce (32) ‖ data.
fn decode_tx(b: &[u8]) -> Result<SafeTx, JsError> {
    const HEAD: usize = 20 + 32 + 1 + 32 * 3 + 20 + 20 + 32;
    if b.len() < HEAD {
        return Err(JsError::new("a SafeTx encoding is at least 221 bytes"));
    }
    let u = |o: usize| U256::from_be_bytes(b[o..o + 32].try_into().unwrap());
    let operation = Operation::from_u8(b[52]).ok_or_else(|| JsError::new("operation must be 0 or 1"))?;
    Ok(SafeTx {
        to: b[0..20].try_into().unwrap(),
        value: u(20),
        operation,
        safe_tx_gas: u(53),
        base_gas: u(85),
        gas_price: u(117),
        gas_token: b[149..169].try_into().unwrap(),
        refund_receiver: b[169..189].try_into().unwrap(),
        nonce: u(189),
        data: b[HEAD..].to_vec(),
    })
}

/// The SafeTx hash that owners sign, from the fields.
#[wasm_bindgen]
pub fn safe_tx_hash(chain: u64, safe_addr: &[u8], tx: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(decode_tx(tx)?.hash(chain, &arr(safe_addr, "safe")?).to_vec())
}

// --- the key log ---

/// The uses the app's durable log holds for one tree: key index (8 bytes, big-endian) ‖ hash (32)
/// each. Read-only: appending fails, so the core's rules can only find a use already recorded.
struct DurableUses<'a> {
    chain: u64,
    safe: [u8; 20],
    root: wots::Value,
    uses: &'a [u8],
}

const USE_BYTES: usize = 40;

impl KeyLogStore for DurableUses<'_> {
    type Error = &'static str;

    fn find_use(&self, chain: u64, safe_addr: &[u8; 20], root: &wots::Value, key_index: u64) -> Result<Option<[u8; 32]>, Self::Error> {
        if chain != self.chain || *safe_addr != self.safe || *root != self.root {
            return Ok(None);
        }
        if self.uses.len() % USE_BYTES != 0 {
            return Err("the key log's uses are malformed");
        }
        Ok(self
            .uses
            .chunks_exact(USE_BYTES)
            .find(|u| u64::from_be_bytes(u[..8].try_into().unwrap()) == key_index)
            .map(|u| u[8..].try_into().unwrap()))
    }

    fn append_use(&mut self, _: &KeyUse) -> Result<(), Self::Error> {
        Err("this use isn't in the durable key log: record it first")
    }
}

/// A tree's state in the one-time machine: every use the durable log holds for it, read in
/// through `onetime::read`. A use the machine refuses (a key recorded twice, or outside the tree)
/// means a log the app didn't write as the rules name: an error, and nothing signs.
fn tree_state(start: u64, height: u32, uses: &[u8]) -> Result<onetime::Tree, JsError> {
    let nonces = keylog::capacity(height).map_err(js)?;
    let mut t = onetime::Tree::new(start, nonces).ok_or_else(|| JsError::new("a tree of 1 to 40 levels from a nonce below 2^32"))?;
    let (records, rest) = uses.as_chunks::<USE_BYTES>();
    if !rest.is_empty() {
        return Err(JsError::new("the key log's uses are malformed"));
    }
    for u in records {
        let rec = onetime::Use { index: u64::from_be_bytes(u[..8].try_into().unwrap()), digest: u[8..].try_into().unwrap() };
        if let Err(e) = onetime::read(&mut t, &rec) {
            let what = match e {
                onetime::Damage::Outside => "a key outside the tree",
                onetime::Damage::KeyTwice => "a key recorded twice",
            };
            return Err(JsError::new(&format!("the key log is damaged ({what}: key {}): nothing is signed from it", rec.index)));
        }
    }
    Ok(t)
}

/// The refusal of `decide`, in the core's words.
fn refused(t: &onetime::Tree, nonce: u64, height: u32, r: onetime::Refusal) -> JsError {
    match r {
        onetime::Refusal::Outside => match keylog::key_index(nonce, t.start, 0, height) {
            Err(e) => js(e),
            Ok(_) => JsError::new("the nonce is outside the tree"),
        },
        onetime::Refusal::ThirdVersion => {
            let first = (nonce - t.start) * 2;
            match (onetime::used(&t.uses, first), onetime::used(&t.uses, first + 1)) {
                (Some(a), Some(b)) => js(keylog::Refused::<&str>::ThirdVersion { nonce, first: a, second: b }),
                _ => JsError::new("both keys of the nonce are used"),
            }
        }
    }
}

fn nonce_u64(n: &U256) -> Result<u64, JsError> {
    n.to_u64().ok_or_else(|| JsError::new("the nonce is too large for a key tree"))
}

/// Step 1: which slot (and key) of the tree would sign `hash` at `nonce`, given the uses the
/// durable log holds for it. Returns slot (1) ‖ already (1: this key already signed this hash) ‖
/// key index (8, big-endian), or the core's refusal.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn pick_use(_chain: u64, safe_addr: &[u8], root: &[u8], start: u64, height: u32, nonce: u64, hash: &[u8], uses: &[u8]) -> Result<Vec<u8>, JsError> {
    // the uses are the app's for this tree (chain, Safe, root); these are checked as bytes only
    let (_safe, _root): ([u8; 20], wots::Value) = (arr(safe_addr, "safe")?, arr(root, "root")?);
    let h = arr::<32>(hash, "hash")?;
    let t = tree_state(start, height, uses)?;
    let (k, already) = match onetime::decide(&t, nonce, &h) {
        onetime::Decision::Sign(i) => (i, true),
        onetime::Decision::Write(u) => (u.index, false),
        onetime::Decision::Refuse(r) => return Err(refused(&t, nonce, height, r)),
    };
    let slot = (k % 2) as u8;
    let mut out = vec![slot, already as u8];
    out.extend_from_slice(&k.to_be_bytes());
    Ok(out)
}

// --- AdminOwner: a device's key in a slot, and its trees ---

fn admin_place(chain: u64, owner_addr: &[u8], safe_addr: &[u8], slot: u8, setting: u32, start: u64) -> Result<admin_owner::TreePlace, JsError> {
    let at = admin_owner::TreePlace { chain, owner: arr(owner_addr, "owner")?, safe: arr(safe_addr, "safe")?, slot, setting, start };
    at.check().map_err(js)?;
    Ok(at)
}

/// A tree's secret seed under an AdminOwner: ERC-8499's, in the context of its place's digest.
fn admin_tree_secret(device_seed: &[u8], at: &admin_owner::TreePlace, height: u32, salt: &[u8]) -> Result<[u8; 32], JsError> {
    let salt = arr::<32>(salt, "salt")?;
    let mut root = device_root(device_seed)?;
    let sk = erc8499::tree_secret_seed_in(&root, &admin_owner::tree_place_digest(at), height, &salt).map_err(js);
    wipe(&mut root);
    sk
}

fn key_ref(verifier: &[u8], key: &[u8]) -> Result<KeyRef, JsError> {
    Ok(KeyRef { verifier: arr(verifier, "verifier")?, key: arr(key, "key")? })
}

#[wasm_bindgen]
impl TreeBuilder {
    /// The tree of `device_seed` for a Safe under an AdminOwner: the key in `slot`, filled by
    /// operation `setting`, from nonce `start`, with the key log's random `salt`.
    #[allow(clippy::too_many_arguments)]
    pub fn admin(
        device_seed: &[u8],
        chain: u64,
        owner_addr: &[u8],
        safe_addr: &[u8],
        slot: u8,
        setting: u32,
        start: u64,
        salt: &[u8],
        height: u32,
    ) -> Result<TreeBuilder, JsError> {
        if height == 0 || height > wots::MAX_REAL_HEIGHT {
            return Err(JsError::new("a key tree here is 1 to 20 high"));
        }
        let at = admin_place(chain, owner_addr, safe_addr, slot, setting, start)?;
        let sk = admin_tree_secret(device_seed, &at, height, salt)?;
        Ok(TreeBuilder { seed: admin_owner::tree_seed(&at), sk, height, leaves: vec![[0u8; wots::N]; 1 << height], done: 0 })
    }
}

/// Step 3: the owner's transaction signature for `tx` from a tree under an AdminOwner, from the
/// one-time key the durable log already records for this hash. `uses` are read back from that log
/// after the record was committed. Checked against the tree before it is returned.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn admin_sign_transaction(
    device_seed: &[u8],
    chain: u64,
    owner_addr: &[u8],
    safe_addr: &[u8],
    slot: u8,
    setting: u32,
    start: u64,
    salt: &[u8],
    tree_cache: &[u8],
    uses: &[u8],
    tx: &[u8],
) -> Result<Vec<u8>, JsError> {
    let at = admin_place(chain, owner_addr, safe_addr, slot, setting, start)?;
    let t = decode_tx(tx)?;
    let tree = wots::Tree::from_bytes(tree_cache).map_err(js)?;
    if tree.seed != admin_owner::tree_seed(&at) {
        return Err(JsError::new("the tree cache is for another place"));
    }
    let hash = t.hash(chain, &at.safe);
    let nonce = nonce_u64(&t.nonce)?;
    let tref = TreeRef { chain, safe: at.safe, root: tree.root, start, height: tree.height };
    let mut store = DurableUses { chain, safe: at.safe, root: tree.root, uses };
    let state = tree_state(start, tree.height, uses)?;
    let index = match onetime::decide(&state, nonce, &hash) {
        onetime::Decision::Sign(i) => i,
        onetime::Decision::Write(_) => return Err(JsError::new("this use isn't in the durable key log: record it first")),
        onetime::Decision::Refuse(r) => return Err(refused(&state, nonce, tree.height, r)),
    };
    let rec = keylog::record_sign(&mut store, &tref, nonce, (index % 2) as u8, &hash).map_err(js)?;
    let mut sk = admin_tree_secret(device_seed, &at, tree.height, salt)?;
    let out = admin_owner::sign_transaction(&rec, &tree, &sk, slot, &t).map_err(js);
    wipe(&mut sk);
    let out = out?;
    // the owner's own check: the nonce's key gives the enrolled root
    let s = admin_owner::parse_tx_signature(&out).ok_or_else(|| JsError::new("the signature doesn't parse"))?;
    let k = admin_owner::key_index(nonce, start, s.which, tree.height).ok_or_else(|| JsError::new("no key for this nonce"))?;
    if wots::verify_root(&admin_owner::tree_seed(&at), k, &hash, s.wots_sig, s.path) != Some(tree.root) {
        return Err(JsError::new("the signature doesn't give the tree's root"));
    }
    Ok(out)
}

/// If `data` (an owner's transaction signature) was signed by this tree under an AdminOwner: key
/// index (8) ‖ nonce (8) ‖ which (1) ‖ hash (32). Otherwise undefined: another slot, another tree
/// or Safe, or not a transaction signature. The stale-log check compares these uses with the
/// durable log.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn admin_tree_signature_use(
    data: &[u8],
    chain: u64,
    owner_addr: &[u8],
    safe_addr: &[u8],
    slot: u8,
    setting: u32,
    start: u64,
    height: u32,
    root: &[u8],
) -> Result<Option<Vec<u8>>, JsError> {
    let at = admin_place(chain, owner_addr, safe_addr, slot, setting, start)?;
    let root: wots::Value = arr(root, "root")?;
    let Some(sig) = admin_owner::parse_tx_signature(data) else { return Ok(None) };
    if sig.slot != slot || sig.safe != at.safe || sig.height() != height {
        return Ok(None);
    }
    let Some(nonce) = sig.nonce().to_u64() else { return Ok(None) };
    let Some(k) = admin_owner::key_index(nonce, start, sig.which, height) else { return Ok(None) };
    let hash = safe::hash_of_words(chain, &at.safe, &sig.words);
    if wots::verify_root(&admin_owner::tree_seed(&at), k, &hash, sig.wots_sig, sig.path) != Some(root) {
        return Ok(None);
    }
    let mut out = k.to_be_bytes().to_vec();
    out.extend_from_slice(&nonce.to_be_bytes());
    out.push(sig.which);
    out.extend_from_slice(&hash);
    Ok(Some(out))
}

// --- a device key's stateless signatures and their budget ---
//
// The same contract as the key log's: the app keeps a durable record of the digest of every
// stateless signature of its device key, in order (32 bytes each), and under the device's Web
// Lock: (1) [`stateless_step`] reads the records into the budget machine (`stateless::budget`:
// `read` each, `decide`; formal/device proves things about it) and says whether to record the
// digest first; (2) the app records it, durably; (3) the signing call gets the records read back
// and signs only if `decide` says sign.

/// The budget machine over a device key's records. More records than the budget means a record
/// the app didn't write as the rules name: an error, and nothing signs.
fn budget_state(records: &[u8]) -> Result<budget::Budget, JsError> {
    let (digests, rest) = records.as_chunks::<32>();
    if !rest.is_empty() {
        return Err(JsError::new("the record of this key's signatures is malformed"));
    }
    let mut b = budget::Budget::new(stateless::DEVICE_KEY_BUDGET);
    for d in digests {
        if budget::read(&mut b, d).is_err() {
            return Err(JsError::new(&format!(
                "the record of this key's signatures is damaged: it holds more than the key's {} signatures. Nothing is signed",
                stateless::DEVICE_KEY_BUDGET
            )));
        }
    }
    Ok(b)
}

fn spent() -> JsError {
    JsError::new(&format!(
        "This browser's device key has given the {} signatures it is rated for. Put a new device key in its slot (your admin key does that) before it signs again",
        stateless::DEVICE_KEY_BUDGET
    ))
}

/// Signs only if the budget machine, over the records read back, says sign `digest`.
fn budget_signs(records: &[u8], digest: &[u8; 32]) -> Result<(), JsError> {
    match budget::decide(&budget_state(records)?, digest) {
        budget::Decision::Sign => Ok(()),
        budget::Decision::Write(_) => Err(JsError::new("this signature isn't in the durable record of the key's signatures: record it first")),
        budget::Decision::Spent => Err(spent()),
    }
}

/// Step 1 for a stateless signature of `digest` by the device key, over the durable `records` of
/// its signatures: 1 to record the digest first, 2 to sign, 0 when the budget is spent (the app
/// says what to do then: it knows the slot). Damaged records are an error.
#[wasm_bindgen]
pub fn stateless_step(records: &[u8], digest: &[u8]) -> Result<u8, JsError> {
    Ok(match budget::decide(&budget_state(records)?, &arr::<32>(digest, "digest")?) {
        budget::Decision::Write(_) => 1,
        budget::Decision::Sign => 2,
        budget::Decision::Spent => 0,
    })
}

/// What the key in `slot` signs to enrol a tree for a Safe: the digest to record first.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn admin_enroll_digest(chain: u64, owner_addr: &[u8], safe_addr: &[u8], slot: u8, setting: u32, root: &[u8], height: u32, start: u64) -> Result<Vec<u8>, JsError> {
    let at = admin_place(chain, owner_addr, safe_addr, slot, setting, start)?;
    Ok(admin_owner::tree_digest(&at, &arr(root, "root")?, height).map_err(js)?.to_vec())
}

/// What the key in `slot` signs for a Safe message of `safe_addr`: the digest to record first.
#[wasm_bindgen]
pub fn admin_message_digest(chain: u64, owner_addr: &[u8], safe_addr: &[u8], slot: u8, setting: u32, message: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(admin_owner::message_key_digest(chain, &arr(owner_addr, "owner")?, &arr(safe_addr, "safe")?, slot, setting, message).map_err(js)?.to_vec())
}

#[wasm_bindgen]
impl StatelessKey {
    /// As the key in `slot` of an AdminOwner (filled by operation `setting`): the enroll call of a
    /// tree for a Safe, with the key's signature of its digest, if the budget machine says sign it
    /// over `records`, the durable records of the key's signatures read back.
    #[allow(clippy::too_many_arguments)]
    pub fn admin_enroll_call(&self, chain: u64, owner_addr: &[u8], safe_addr: &[u8], slot: u8, setting: u32, root: &[u8], height: u32, start: u64, records: &[u8]) -> Result<Vec<u8>, JsError> {
        let at = admin_place(chain, owner_addr, safe_addr, slot, setting, start)?;
        let r = arr(root, "root")?;
        budget_signs(records, &admin_owner::tree_digest(&at, &r, height).map_err(js)?)?;
        let sig = admin_owner::sign_tree(&self.key, &at, &r, height).map_err(js)?;
        admin_owner::enroll_call(&at, &r, height, &sig).map_err(js)
    }

    /// As the key in `slot` of an AdminOwner: the owner's signature data for a SafeMessage of
    /// `safe_addr`, if the budget machine says sign it over `records`, as above.
    #[allow(clippy::too_many_arguments)]
    pub fn admin_sign_message(&self, chain: u64, owner_addr: &[u8], safe_addr: &[u8], slot: u8, setting: u32, message: &[u8], records: &[u8]) -> Result<Vec<u8>, JsError> {
        let (owner, safe_a) = (arr(owner_addr, "owner")?, arr(safe_addr, "safe")?);
        budget_signs(records, &admin_owner::message_key_digest(chain, &owner, &safe_a, slot, setting, message).map_err(js)?)?;
        admin_owner::sign_message(&self.key, chain, &owner, &safe_a, slot, setting, message).map_err(js)
    }
}

/// The AdminOwner whose first admin key is (verifier, key): its address on every chain.
#[wasm_bindgen]
pub fn admin_owner_address(verifier: &[u8], key: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(admin::owner_address(&key_ref(verifier, key)?).map_err(js)?.to_vec())
}

/// The data of the transaction to the deterministic deployment proxy that creates that owner.
#[wasm_bindgen]
pub fn admin_create_owner_data(verifier: &[u8], key: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(admin_owner::create_owner_data(&key_ref(verifier, key)?))
}

/// setSlot calldata: the admin key's signature (from the phone) that `slot`, if it holds
/// (was_verifier, was_key) (both zero: if it is empty), then holds (verifier, key), both zero to
/// empty it.
#[wasm_bindgen]
pub fn admin_set_slot_call(slot: u8, was_verifier: &[u8], was_key: &[u8], verifier: &[u8], key: &[u8], signature: &[u8]) -> Result<Vec<u8>, JsError> {
    admin_owner::set_slot_call(slot, &key_ref(was_verifier, was_key)?, &key_ref(verifier, key)?, signature).map_err(js)
}

/// update calldata: the admin key becomes (verifier, key); `new_signature` is empty when the key stays.
#[wasm_bindgen]
pub fn admin_update_call(verifier: &[u8], key: &[u8], reset: bool, signature: &[u8], new_signature: &[u8]) -> Result<Vec<u8>, JsError> {
    admin_owner::update_call(&key_ref(verifier, key)?, reset, signature, new_signature).map_err(js)
}

/// The pairing check code the phone shows for `slot` getting `key` of `owner_addr`.
#[wasm_bindgen]
pub fn admin_check_code(owner_addr: &[u8], slot: u8, key: &[u8]) -> Result<String, JsError> {
    Ok(phrase::check_code_text(&arr(owner_addr, "owner")?, slot, &arr(key, "key")?))
}

/// The storage key of the tree of (safe, slot).
#[wasm_bindgen]
pub fn admin_tree_storage_key(safe_addr: &[u8], slot: u8) -> Result<Vec<u8>, JsError> {
    Ok(admin_owner::tree_storage_key(&arr(safe_addr, "safe")?, slot).map_err(js)?.to_vec())
}

/// Storage words 0 and 1: verifier (20) ‖ key (32) ‖ operations applied (4), or undefined when no
/// owner is there.
#[wasm_bindgen]
pub fn admin_state(word0: &[u8], word1: &[u8]) -> Result<Option<Vec<u8>>, JsError> {
    Ok(admin_owner::admin_state(&arr(word0, "word 0")?, &arr(word1, "word 1")?).map(|(k, n)| [&k.verifier[..], &k.key, &n.to_be_bytes()].concat()))
}

/// A slot's words 2s and 2s + 1: verifier (20) ‖ key (32) ‖ setting (4), or undefined when empty.
#[wasm_bindgen]
pub fn admin_slot_state(word: &[u8], key_word: &[u8]) -> Result<Option<Vec<u8>>, JsError> {
    Ok(admin_owner::slot_state(&arr(word, "word")?, &arr(key_word, "key word")?).map(|(k, s)| [&k.verifier[..], &k.key, &s.to_be_bytes()].concat()))
}

/// A tree's word: root (24) ‖ setting (4) ‖ start (8) ‖ height (4), or undefined when none was enrolled.
#[wasm_bindgen]
pub fn admin_tree_word(word: &[u8]) -> Result<Option<Vec<u8>>, JsError> {
    Ok(admin_owner::TreeWord::parse(&arr(word, "word")?)
        .map(|t| [&t.root[..], &t.setting.to_be_bytes(), &t.start.to_be_bytes(), &t.height.to_be_bytes()].concat()))
}

/// An admin key held in this browser: AdminOwner's admin key of a 12-word phrase's seed (ERC-8499's
/// root, its leanSphincs-f key), as the phone and the board derive it. It gives the setup payload
/// and signs admin requests as they do, so the app reads both as it reads theirs.
#[wasm_bindgen]
pub struct AdminKey {
    key: leansphincs_f::Key,
}

#[wasm_bindgen]
impl AdminKey {
    /// The admin key of a 12-word phrase's 16-byte seed.
    pub fn from_seed(seed: &[u8]) -> Result<AdminKey, JsError> {
        let mut s = arr::<16>(seed, "seed")?;
        let key = admin::admin_key(&s).map_err(js);
        wipe(&mut s);
        Ok(AdminKey { key: key? })
    }

    /// The setup payload (CBOR): the admin key and the owner it gives, as the phone's setup code
    /// and the board's ADMIN_INFO carry it.
    pub fn info(&self) -> Result<Vec<u8>, JsError> {
        Ok(admin::admin_key_info(&self.key).map_err(js)?.to_cbor())
    }

    /// Signs an admin request (CBOR) and returns the answer (CBOR), as the phone and the board do:
    /// every signature is checked before it is returned. An update to new words is refused here.
    /// An update as the new key (`AsNewKey`, [`admin_request_as_new_key`]) is signed by this key as
    /// the new key, as a board's ADMIN_NEW_KEY is: the target "new 12 words in this browser", whose
    /// half [`admin_join_update`] joins with the current admin key's. The core refuses it for the
    /// owner this key already is the admin key of; the app keeps the rest of the device rules
    /// ([`admin_device_serves`]) for a key it holds.
    pub fn sign(&self, request: &[u8]) -> Result<Vec<u8>, JsError> {
        let req = admin::Request::from_cbor(request).map_err(js)?;
        Ok(admin::sign(&self.key, &req, None).map_err(js)?.to_cbor())
    }
}

/// The request (CBOR) for an update of `owner`'s admin key to the signing device's own key, signed
/// by that device as the new key (`admin::Ask::AsNewKey`): a board takes it as ADMIN_NEW_KEY, an
/// [`AdminKey`] in [`AdminKey::sign`]. The current admin key gets the same update as an ordinary
/// request, `Op::Update { key: the device's key, reset }` under the same number.
#[wasm_bindgen]
pub fn admin_request_as_new_key(owner_addr: &[u8], number: u32, reset: bool) -> Result<Vec<u8>, JsError> {
    let req = admin::Request { owner: arr(owner_addr, "owner")?, number: number as u64, ask: admin::Ask::AsNewKey { reset } };
    admin::check_number(req.number).map_err(js)?;
    Ok(req.to_cbor())
}

/// An update to another admin key, joined from its two halves ([`admin_join_update`]): what the
/// app keeps (the relayer's list of admin operations) and sends on every chain the owner is on.
#[wasm_bindgen]
pub struct AdminUpdate {
    owner: [u8; 20],
    number: u64,
    key: KeyRef,
    reset: bool,
    signer: KeyRef,
    call: Vec<u8>,
    answer: Vec<u8>,
}

#[wasm_bindgen]
impl AdminUpdate {
    /// The owner (20 bytes).
    #[wasm_bindgen(getter)]
    pub fn owner(&self) -> Vec<u8> {
        self.owner.to_vec()
    }
    /// The operation's number: the owner's counter plus one, below 2^24.
    #[wasm_bindgen(getter)]
    pub fn number(&self) -> u32 {
        self.number as u32
    }
    /// The new admin key's verifier (20) and key (32).
    #[wasm_bindgen(getter)]
    pub fn verifier(&self) -> Vec<u8> {
        self.key.verifier.to_vec()
    }
    #[wasm_bindgen(getter)]
    pub fn key(&self) -> Vec<u8> {
        self.key.key.to_vec()
    }
    /// Whether every slot is emptied.
    #[wasm_bindgen(getter)]
    pub fn reset(&self) -> bool {
        self.reset
    }
    /// The current admin key that signed (verifier ‖ key, 52 bytes): the owner's admin key where
    /// the call applies.
    #[wasm_bindgen(getter)]
    pub fn signer(&self) -> Vec<u8> {
        [&self.signer.verifier[..], &self.signer.key].concat()
    }
    /// The calldata of `update(verifier, key, reset, signature, newSignature)`, for the owner.
    #[wasm_bindgen(getter)]
    pub fn call(&self) -> Vec<u8> {
        self.call.clone()
    }
    /// The joined answer (CBOR, `admin::Response` with both signatures), as an update to new
    /// words gives it.
    #[wasm_bindgen(getter)]
    pub fn answer(&self) -> Vec<u8> {
        self.answer.clone()
    }
}

/// Joins the two halves of an update to another admin key (core `admin::join_update`): `current`,
/// the current admin key's answer (CBOR) to `Op::Update { key }`, and `new`, the answer of the
/// holder of `key` to the same update as the new key (a board's ADMIN_NEW_KEY, a phone, or a
/// second [`AdminKey`]). Same owner, number and operation; both signatures checked.
#[wasm_bindgen]
pub fn admin_join_update(current: &[u8], new: &[u8]) -> Result<AdminUpdate, JsError> {
    let cur = admin::Response::from_cbor(current).map_err(|e| JsError::new(&format!("the current key's half: {e}")))?;
    let new = admin::Response::from_cbor(new).map_err(|e| JsError::new(&format!("the new key's half: {e}")))?;
    let joined = admin::join_update(&cur, &new).map_err(js)?;
    let admin::Op::Update { key, reset } = joined.op else { return Err(JsError::new("not an update")) };
    let call = admin_owner::update_call(&key, reset, &joined.signature, joined.new_key_signature.as_deref().unwrap_or_default()).map_err(js)?;
    Ok(AdminUpdate { owner: joined.owner, number: joined.number, key, reset, signer: joined.signer, call, answer: joined.to_cbor() })
}

/// Whether an admin device whose key is `own_key` (32) takes `request` (CBOR), by the device's
/// rules (core `admin::device`, proved in formal/device): one operation per number, one owner per
/// log, for the life of its setup. `adopted_owner` is empty, or the owner it adopted with
/// `adopted_number`; `log` its signed operations, 40 bytes each (number, 8 bytes big-endian ‖
/// digest). An update to new words is checked for its owner only (the device makes its key). An
/// error says why not.
#[wasm_bindgen]
pub fn admin_device_serves(own_key: &[u8], adopted_owner: &[u8], adopted_number: u32, log: &[u8], request: &[u8]) -> Result<(), JsError> {
    use admin::device::{Decision, Record, State, decide, read};
    let own = KeyRef::f(arr(own_key, "key")?);
    let mut state = State::new(own.key, admin::owner_address(&own).map_err(js)?);
    if !adopted_owner.is_empty() {
        let r = Record::Adopt { owner: arr(adopted_owner, "adopted owner")?, number: adopted_number as u64 };
        read(&mut state, &r).map_err(|_| JsError::new("not a device's log"))?;
    }
    if !log.len().is_multiple_of(40) {
        return Err(JsError::new("log: 40 bytes an operation"));
    }
    for c in log.chunks(40) {
        let r = Record::Op { number: u64::from_be_bytes(c[..8].try_into().unwrap()), digest: c[8..].try_into().unwrap() };
        read(&mut state, &r).map_err(|_| JsError::new("not a device's log"))?;
    }
    let req = admin::Request::from_cbor(request).map_err(js)?;
    let Some(ask) = admin::device_ask(&own, &req) else {
        return if req.owner == state.owner { Ok(()) } else { Err(JsError::new(admin::OTHER_OWNER)) };
    };
    match decide(&state, &ask) {
        Decision::Refuse(r) => Err(JsError::new(admin::refusal_text(r))),
        _ => Ok(()),
    }
}

/// AdminOwner's code and the leanSphincs-f key verifier, 20 bytes each, the same on every chain.
#[wasm_bindgen]
pub fn admin_contracts() -> Vec<u8> {
    [admin::OWNER_CODE, admin::VERIFIER_F].concat()
}

// --- checks ---

/// Whether `signature` is a stateless signature of `message` (32 bytes) by `public_key` (root ‖ P),
/// as the stateless verifier of its key type checks it: the signature's length names the key type.
#[wasm_bindgen]
pub fn stateless_verify(public_key: &[u8], message: &[u8], signature: &[u8]) -> Result<bool, JsError> {
    let (pk, m) = (arr(public_key, "public key")?, arr(message, "message")?);
    Ok(KeyType::of_sig_len(signature.len()).is_some_and(|kt| kt.verify(&pk, &m, signature)))
}

/// keccak256, for checks.
#[wasm_bindgen]
pub fn keccak256(data: &[u8]) -> Vec<u8> {
    keccak::keccak256(data).to_vec()
}

/// The Keccak-f backend this build uses.
#[wasm_bindgen]
pub fn keccak_backend() -> String {
    keccak::backend().name().into()
}
