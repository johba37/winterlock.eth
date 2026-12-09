//! WebAssembly bindings of `winterlock-core` for the signer app (`app/`). Thin wrappers: every
//! format, digest and rule is the core's. Bytes cross as `Uint8Array`; errors as `Error` with the
//! core's own words.
//!
//! The key log's storage contract across the boundary (the core's `KeyLogStore` is synchronous,
//! IndexedDB isn't):
//! 1. [`pick_use`] reads the uses the app's durable log holds for a tree and says which slot and
//!    key would sign the hash: the use to record.
//! 2. The app writes that use to IndexedDB (a strict-durability transaction, completed), under a
//!    Web Lock for the device.
//! 3. [`sign_transaction`] gets the uses read back from IndexedDB, now including the new one, and
//!    runs the core's `keylog::record` over a store that can't append. It finds the use already
//!    recorded and returns the core's `Recorded`, which is the only thing that signs. If the use
//!    isn't in what was read back, the append fails and nothing is signed.
//!
//! Keys follow ERC-8499 (`derive::erc8499`): a phrase's seed (its BIP-39 entropy) gives the phrase
//! root, from which come the member key and the gas key; a device's 32 random bytes give its random
//! root, from which come its device key and its trees. The earlier derivation (`derive`'s own
//! functions, the app's builds up to 494703c) isn't reachable from here.
//!
//! Owners and keys: a member's owner is a combined owner (CombinedOwner, `combined`). Its main key
//! is the phrase's key, device 0; devices 1 to 3 hold device keys that the main key certifies, and
//! each device's trees of one-time keys sign transactions. Every key here is of the key type
//! leanSphincs-f (D16, `winterlock.eth/leanSPHINCS-f-keccak/b13`), checked on-chain by the
//! leanSphincs-f key verifier LeanSphincsFVerifier (`combined::KEY_VERIFIER_F`). The earlier owners
//! (WinterlockOwner v2, the standard owner) and the leanSphincs key type aren't reachable from here.
//!
//! Secrets: wrappers zero their own copies of seeds and roots when dropped. The core's leanSphincs key keeps
//! its own copy, which this crate can't reach; the app holds the member key only in a worker it
//! terminates afterwards, which discards the whole WebAssembly memory.

#![forbid(unsafe_code)]

use wasm_bindgen::prelude::*;
use winterlock_core::derive::{self, TreePlace, erc8499};
use winterlock_core::keylog::{self, KeyLogStore, KeyUse, TreeRef};
use winterlock_core::leansphincs::Node;
use winterlock_core::safe::{Operation, SafeTx};
use winterlock_core::stateless::{self, KeyType, Signer};
use winterlock_core::admin::KeyRef;
use winterlock_core::{U256, admin, admin_owner, combined, keccak, leansphincs_f, owner, phrase, safe, wots};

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

/// A tree's secret seed from its device's random bytes: its ERC-8499 context is the place's digest
/// under the combined owner's domain.
fn tree_secret(device_seed: &[u8], at: &TreePlace, height: u32, salt: &[u8]) -> Result<[u8; 32], JsError> {
    let salt = arr::<32>(salt, "salt")?;
    let mut root = device_root(device_seed)?;
    let sk = erc8499::tree_secret_seed_in(&root, &combined::tree_place_digest(at), height, &salt).map_err(js);
    wipe(&mut root);
    sk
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

/// The pairing check code: five words for (owner, device, key).
#[wasm_bindgen]
pub fn check_code(owner_addr: &[u8], device: u8, key: &[u8]) -> Result<String, JsError> {
    Ok(phrase::check_code_text(&arr(owner_addr, "owner")?, device, &arr(key, "key")?))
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

    /// The main key of a recovery phrase's seed.
    pub fn member(phrase_seed: &[u8]) -> Result<KeyBuilder, JsError> {
        KeyBuilder::with_seed(stateless_seed(phrase_root(phrase_seed)?)?)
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

impl StatelessKey {
    /// The owner of this key as the main key (the factory's clone for it and the key verifier).
    fn own_owner(&self) -> Result<[u8; 20], JsError> {
        combined::owner_address_f(&self.key.public_key()).map_err(js)
    }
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

    /// The owner address of this key as the main key, the same on every chain.
    pub fn owner(&self) -> Result<Vec<u8>, JsError> {
        Ok(self.own_owner()?.to_vec())
    }

    /// As the main key, at its generation `main_generation` on `chain`: the certificate of
    /// `device_key`, checked by the leanSphincs-f key verifier, as device `device` at
    /// `generation` (a key signature of the device digest, checked before it is returned).
    pub fn certify_device(&self, chain: u64, main_generation: u16, device: u8, generation: u16, device_key: &[u8]) -> Result<Vec<u8>, JsError> {
        let own = self.own_owner()?;
        let dk = arr(device_key, "device key")?;
        combined::certify_device(&self.key, chain, &own, main_generation, device, generation, &combined::KEY_VERIFIER_F, &dk).map_err(js)
    }

    /// As the main key, at its generation `main_generation`: the revocation of device `device` at
    /// `generation` on `chain`.
    pub fn revoke_device(&self, chain: u64, main_generation: u16, device: u8, generation: u16) -> Result<Vec<u8>, JsError> {
        let own = self.own_owner()?;
        combined::revoke_device(&self.key, chain, &own, main_generation, device, generation).map_err(js)
    }

    /// As the device's key (the main key for device 0): the certificate of a key tree, a key
    /// signature of the certificate digest. The app records it before calling this.
    #[allow(clippy::too_many_arguments)]
    pub fn certify_tree(
        &self,
        chain: u64,
        owner_addr: &[u8],
        safe_addr: &[u8],
        device: u8,
        generation: u16,
        root: &[u8],
        height: u32,
        start: u64,
    ) -> Result<Vec<u8>, JsError> {
        let (o, sa, r) = (arr(owner_addr, "owner")?, arr(safe_addr, "safe")?, arr(root, "root")?);
        combined::certify_tree(&self.key, chain, &o, &sa, device, generation, &r, height, start).map_err(js)
    }

    /// As the device's key: the owner's signature data for a SafeMessage of `safe_addr` (`message`
    /// is what the Safe hashes, an app's bytes32 for isValidSignature(bytes32, bytes)). The app
    /// records it before calling this.
    #[allow(clippy::too_many_arguments)]
    pub fn sign_message(&self, chain: u64, owner_addr: &[u8], safe_addr: &[u8], device: u8, generation: u16, message: &[u8]) -> Result<Vec<u8>, JsError> {
        combined::sign_message(&self.key, chain, &arr(owner_addr, "owner")?, &arr(safe_addr, "safe")?, device, generation, message)
            .map_err(js)
    }
}

// --- key trees ---

#[allow(clippy::too_many_arguments)]
fn place(chain: u64, owner_addr: &[u8], safe_addr: &[u8], device: u8, generation: u16, start: u64) -> Result<TreePlace, JsError> {
    Ok(TreePlace { chain, owner: arr(owner_addr, "owner")?, safe: arr(safe_addr, "safe")?, device, generation, start })
}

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
    /// The tree of `device_seed` for (chain, owner, safe, device, generation, start) with the
    /// key log's random `salt`, of `height` (2^(height-1) nonces).
    #[wasm_bindgen(constructor)]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        device_seed: &[u8],
        chain: u64,
        owner_addr: &[u8],
        safe_addr: &[u8],
        device: u8,
        generation: u16,
        start: u64,
        salt: &[u8],
        height: u32,
    ) -> Result<TreeBuilder, JsError> {
        if height == 0 || height > wots::MAX_REAL_HEIGHT {
            return Err(JsError::new("a key tree here is 1 to 20 high"));
        }
        let at = place(chain, owner_addr, safe_addr, device, generation, start)?;
        let sk = tree_secret(device_seed, &at, height, salt)?;
        Ok(TreeBuilder { seed: combined::tree_seed(&at), sk, height, leaves: vec![[0u8; wots::N]; 1 << height], done: 0 })
    }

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

fn nonce_u64(n: &U256) -> Result<u64, JsError> {
    n.to_u64().ok_or_else(|| JsError::new("the nonce is too large for a key tree"))
}

/// Step 1: which slot (and key) of the tree would sign `hash` at `nonce`, given the uses the
/// durable log holds for it. Returns slot (1) ‖ already (1: this key already signed this hash) ‖
/// key index (8, big-endian), or the core's refusal.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn pick_use(chain: u64, safe_addr: &[u8], root: &[u8], start: u64, height: u32, nonce: u64, hash: &[u8], uses: &[u8]) -> Result<Vec<u8>, JsError> {
    let tree = TreeRef { chain, safe: arr(safe_addr, "safe")?, root: arr(root, "root")?, start, height };
    let store = DurableUses { chain, safe: tree.safe, root: tree.root, uses };
    let h = arr::<32>(hash, "hash")?;
    let pick = keylog::pick_slot(&store, &tree, nonce, &h).map_err(js)?;
    let k = owner::key_index(nonce, start, pick.slot, height).map_err(js)?;
    let mut out = vec![pick.slot, pick.already as u8];
    out.extend_from_slice(&k.to_be_bytes());
    Ok(out)
}

/// Step 3: the owner signature data for `tx`, from the tree's one-time key that the durable log
/// already records for this hash. `uses` are read back from that log after the record was
/// committed. Checked against the tree before it is returned.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn sign_transaction(
    device_seed: &[u8],
    chain: u64,
    owner_addr: &[u8],
    safe_addr: &[u8],
    device: u8,
    generation: u16,
    start: u64,
    salt: &[u8],
    tree_cache: &[u8],
    uses: &[u8],
    tx: &[u8],
) -> Result<Vec<u8>, JsError> {
    let at = place(chain, owner_addr, safe_addr, device, generation, start)?;
    let t = decode_tx(tx)?;
    let tree = wots::Tree::from_bytes(tree_cache).map_err(js)?;
    if tree.seed != combined::tree_seed(&at) {
        return Err(JsError::new("the tree cache is for another place"));
    }
    let hash = t.hash(chain, &at.safe);
    let nonce = nonce_u64(&t.nonce)?;
    let tref = TreeRef { chain, safe: at.safe, root: tree.root, start, height: tree.height };
    let mut store = DurableUses { chain, safe: at.safe, root: tree.root, uses };
    let rec = keylog::record(&mut store, &tref, nonce, &hash).map_err(js)?;
    let mut sk = tree_secret(device_seed, &at, tree.height, salt)?;
    let out = owner::sign_transaction(&rec, &tree, &sk, device, &t).map_err(js);
    wipe(&mut sk);
    out
}

/// If `data` (an owner's transaction signature data) was signed by the tree of (chain, owner,
/// safe, device, generation, start) with this root: key index (8) ‖ nonce (8) ‖ slot (1) ‖ hash
/// (32). Otherwise undefined: another device, another tree or Safe, or not a transaction
/// signature. The stale-log check compares these uses with the durable log.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn tree_signature_use(
    data: &[u8],
    chain: u64,
    owner_addr: &[u8],
    safe_addr: &[u8],
    device: u8,
    generation: u16,
    start: u64,
    height: u32,
    root: &[u8],
) -> Result<Option<Vec<u8>>, JsError> {
    let at = place(chain, owner_addr, safe_addr, device, generation, start)?;
    let root: wots::Value = arr(root, "root")?;
    let Some(sig) = owner::parse_tx_signature_data(data) else { return Ok(None) };
    if sig.device != device || sig.safe != at.safe || sig.height() != height as usize {
        return Ok(None);
    }
    let Some(nonce) = sig.nonce().to_u64() else { return Ok(None) };
    let Ok(k) = owner::key_index(nonce, start, sig.slot, height) else { return Ok(None) };
    let hash = safe::hash_of_words(chain, &at.safe, &sig.words);
    if wots::verify_root(&combined::tree_seed(&at), k, &hash, sig.wots_sig, sig.path) != Some(root) {
        return Ok(None);
    }
    let mut out = k.to_be_bytes().to_vec();
    out.extend_from_slice(&nonce.to_be_bytes());
    out.push(sig.slot);
    out.extend_from_slice(&hash);
    Ok(Some(out))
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

/// As [`sign_transaction`], for a tree under an AdminOwner: the owner's transaction signature from
/// the one-time key the durable log already records for this hash. Checked against the tree.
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
    let rec = keylog::record(&mut store, &tref, nonce, &hash).map_err(js)?;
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

/// As [`tree_signature_use`], for a tree under an AdminOwner: key index (8) ‖ nonce (8) ‖ which
/// (1) ‖ hash (32) if `data` was signed by this tree, else undefined.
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

#[wasm_bindgen]
impl StatelessKey {
    /// As the key in `slot` of an AdminOwner (filled by operation `setting`): the enroll call of a
    /// tree for a Safe, with the key's signature of its digest. The app records it before calling this.
    #[allow(clippy::too_many_arguments)]
    pub fn admin_enroll_call(&self, chain: u64, owner_addr: &[u8], safe_addr: &[u8], slot: u8, setting: u32, root: &[u8], height: u32, start: u64) -> Result<Vec<u8>, JsError> {
        let at = admin_place(chain, owner_addr, safe_addr, slot, setting, start)?;
        let r = arr(root, "root")?;
        let sig = admin_owner::sign_tree(&self.key, &at, &r, height).map_err(js)?;
        admin_owner::enroll_call(&at, &r, height, &sig).map_err(js)
    }

    /// As the key in `slot` of an AdminOwner: the owner's signature data for a SafeMessage of
    /// `safe_addr`. The app records it before calling this.
    #[allow(clippy::too_many_arguments)]
    pub fn admin_sign_message(&self, chain: u64, owner_addr: &[u8], safe_addr: &[u8], slot: u8, setting: u32, message: &[u8]) -> Result<Vec<u8>, JsError> {
        admin_owner::sign_message(&self.key, chain, &arr(owner_addr, "owner")?, &arr(safe_addr, "safe")?, slot, setting, message).map_err(js)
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

/// setSlot calldata: the admin key's signature (from the phone) that `slot` holds (verifier, key),
/// both zero to empty it.
#[wasm_bindgen]
pub fn admin_set_slot_call(slot: u8, verifier: &[u8], key: &[u8], signature: &[u8]) -> Result<Vec<u8>, JsError> {
    admin_owner::set_slot_call(slot, &key_ref(verifier, key)?, signature).map_err(js)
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
    pub fn sign(&self, request: &[u8]) -> Result<Vec<u8>, JsError> {
        let req = admin::Request::from_cbor(request).map_err(js)?;
        Ok(admin::sign(&self.key, &req, None).map_err(js)?.to_cbor())
    }
}

/// AdminOwner's code and the leanSphincs-f key verifier, 20 bytes each, the same on every chain.
#[wasm_bindgen]
pub fn admin_contracts() -> Vec<u8> {
    [admin::OWNER_CODE, admin::VERIFIER_F].concat()
}

// --- owners ---

/// The owner address of a leanSphincs-f main key: the pinned factory's clone for it and the key verifier.
#[wasm_bindgen]
pub fn owner_address(main_key: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(combined::owner_address_f(&arr(main_key, "main key")?).map_err(js)?.to_vec())
}

/// The digest a tree certificate signs (the owner's `enroll` checks it). For device 0 the
/// generation is the main key's.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn certificate_digest(chain: u64, owner_addr: &[u8], safe_addr: &[u8], device: u8, generation: u16, root: &[u8], height: u32, start: u64) -> Result<Vec<u8>, JsError> {
    Ok(combined::certificate_digest(chain, &arr(owner_addr, "owner")?, &arr(safe_addr, "safe")?, device, generation, &arr(root, "root")?, height, start).to_vec())
}

/// Whether `signature` is a stateless signature of `message` (32 bytes) by `public_key` (root ‖ P),
/// as the stateless verifier of its key type checks it: the signature's length names the key type.
#[wasm_bindgen]
pub fn stateless_verify(public_key: &[u8], message: &[u8], signature: &[u8]) -> Result<bool, JsError> {
    let (pk, m) = (arr(public_key, "public key")?, arr(message, "message")?);
    Ok(KeyType::of_sig_len(signature.len()).is_some_and(|kt| kt.verify(&pk, &m, signature)))
}

/// Whether `key_signature` is a leanSphincs-f key's signature of `digest` as the owner takes it
/// ([0x01] ‖ the signature), by `public_key`.
#[wasm_bindgen]
pub fn key_signature_valid(public_key: &[u8], digest: &[u8], key_signature: &[u8]) -> Result<bool, JsError> {
    Ok(combined::key_signature_valid(&arr(public_key, "public key")?, &arr(digest, "digest")?, key_signature))
}

/// The first main key in `code` if it is the code of an owner of the pinned implementation at
/// `address` whose first main key is a leanSphincs-f key (its verifier the key verifier). An update
/// since doesn't change the code: the owner's current main key is its `mainKey()`.
#[wasm_bindgen]
pub fn main_key_of(address: &[u8], code: &[u8]) -> Result<Option<Vec<u8>>, JsError> {
    Ok(combined::first_main_key_of(&arr(address, "address")?, code)
        .filter(|(verifier, _)| *verifier == combined::KEY_VERIFIER_F)
        .map(|(_, k)| k.to_vec()))
}

/// The pinned contracts, 20 bytes each and the same on every chain: the leanSphincs-f key verifier
/// (LeanSphincsFVerifier), the D6 WOTS verifier (WotsVerifierD6), the combined owner's
/// implementation and its factory.
#[wasm_bindgen]
pub fn pinned_contracts() -> Vec<u8> {
    [combined::KEY_VERIFIER_F, combined::WOTS_VERIFIER_D6, combined::IMPLEMENTATION, combined::FACTORY].concat()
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
