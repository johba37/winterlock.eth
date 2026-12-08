//! CombinedOwner (contracts/src/safe/CombinedOwner.sol; docs/notes/combined-owner.md): a member's
//! EIP-1271 Safe owner with a main key that an update replaces at the same address, and up to three
//! device keys with their trees of one-time keys under it. Its digests, signature layouts and
//! deterministic addresses.
//!
//! Keys: every key is a key with its verifier. The main key is device 0: its first verifier and key
//! are in the member's proxy, so the owner's address follows from them, and an update replaces them
//! in storage. Devices 1-3 are device keys that the main key certifies, each naming its verifier.
//! The app's keys are leanSphincs-f keys, checked by the leanSphincs-f key verifier
//! LeanSphincsFVerifier ([`KEY_VERIFIER_F`]). A key's signature is [`KEY_SIGNATURE`] ‖ proof.
//!
//! Signature data (the contract signature that Safe appends to its blob; byte 0 is the kind):
//! ```text
//!   transaction  [slot: 1][device: 1][safe: 20][SafeTx: 10 x 32][WOTS signature][path], as v2
//!   message      [0x02][device: 1][safe: 20][keccak256(message): 32][0x01][stateless signature]
//!   approved     [0x03][safe: 20][keccak256(message): 32], as v2
//! ```
//!
//! Digests (keccak256 of abi.encode(DOMAIN, chainid, owner, ...); owner: the member's proxy):
//! ```text
//!   update              (updates, verifier, key, checker, reset)                 the main key, and a new one
//!   device certificate  (main generation, device, generation, verifier, key)     the main key
//!   revocation          (main generation, device, generation)                    the main key
//!   tree certificate    (safe, device, generation, root, height, start)          the device's key
//!   message             (safe, device, generation, SafeMessage hash)             the device's key
//!   tree seed           first 16 bytes of (safe, device, generation, start)      derived, not signed
//! ```
//! For device 0 the generation is the main key's, which a reset raises.

use alloc::vec::Vec;

use crate::abi::{create2, word_address, word_u64};
use crate::derive::TreePlace;
use crate::hex::{h20, h32};
use crate::keccak::{Keccak256, keccak256, keccak256_parts};
use crate::owner::{KIND_MESSAGE, MAX_DEVICE, PREFIX, check_key, root_word, stateless_sign};
use crate::stateless::{KeyType, Signer};
use crate::{Error, wots};

/// The first byte of a key's signature: a proof follows
pub const KEY_SIGNATURE: u8 = 0x01;
/// The main key's claim, which a named checker answers; this core doesn't make claims
pub const KEY_CLAIM: u8 = 0x02;
/// A message signature by a leanSphincs-f key: kind, device, safe, message hash, then the key's signature
pub const MESSAGE_LEN_F: usize = PREFIX + 32 + 1 + crate::leansphincs_f::SIG_BYTES;

/// keccak256("Winterlock.combined-owner.update.v1")
pub const UPDATE_DOMAIN: [u8; 32] = h32("c2dc8657be735a9a99d247d42d222c9a7f7d3e9d7cd2107af341a57bce8b1af9");
/// keccak256("Winterlock.combined-owner.device.v1")
pub const DEVICE_DOMAIN: [u8; 32] = h32("3784cdde406cb899f3e9e648ad5505ab4bc5c0f672009c9f121257a95b57a183");
/// keccak256("Winterlock.combined-owner.revocation.v1")
pub const REVOCATION_DOMAIN: [u8; 32] = h32("a7cdd2a9e18adb200a76a293be8d49e200c3d04e9bedcb5121c5d96d879c5740");
/// keccak256("Winterlock.combined-owner.certificate.v1")
pub const CERTIFICATE_DOMAIN: [u8; 32] = h32("99ab66a44475929ebc2cb1ed0539887274897e2c80adae8c781650b8406ba130");
/// keccak256("Winterlock.combined-owner.message.v1")
pub const MESSAGE_DOMAIN: [u8; 32] = h32("18f7c69615966948ba2f23c3b7e756c6149ab0d7f8c7c30c0e06dd5b48f4b107");
/// keccak256("Winterlock.combined-owner.tree-seed.v1")
pub const TREE_SEED_DOMAIN: [u8; 32] = h32("8e4553be6b26fb9ef4456c94f4c1644937e0fbc04951601a5bbc1f5b6048fe26");

/// keccak256("Winterlock.wots-verifier-d6.v3")
pub const WOTS_VERIFIER_D6_SALT: [u8; 32] = h32("2130b2bdba2bef1742b11e377c52d5b71f93aee33867100cd0957406771b440b");
/// keccak256("Winterlock.leansphincs-f-verifier.v1")
pub const KEY_VERIFIER_F_SALT: [u8; 32] = h32("66e8310af284f8d5f2699f7f9d091373e273ee33e2ca62895e817178fdf286e5");
/// keccak256("Winterlock.combined-owner.implementation.v1")
pub const IMPLEMENTATION_SALT: [u8; 32] = h32("8428e445946a5ba2babaca74ca17cfef33e33cad0da467b6beff78467538450d");
/// keccak256("Winterlock.combined-owner.factory.v1")
pub const FACTORY_SALT: [u8; 32] = h32("c6c104aea8920f68fedd15eebcf4d6c4ef194ca76da3138afaaff10547edbdd5");

/// The pinned contracts (signer/winterlock_signer/contracts.json), deployed through the
/// deterministic deployment proxy and the same on every chain: the leanSphincs-f key verifier
/// (LeanSphincsFVerifier), the D6 WOTS verifier (WotsVerifierD6), the implementation for WOTS
/// parameter set D6 and that verifier, and its factory. The tests derive them from the pinned
/// creation code. Both verifiers are the bytes the proofs in formal/ are about: WotsVerifierD6's
/// third version (v3) since 2026-12-07, and LeanSphincsFVerifier since 2026-12-08, which replaced
/// StatelessVerifierAdapter (0xDba9…529f) in front of LeanSphincsFAsm ([`crate::owner::VERIFIER_F`]).
/// The key verifier is no constructor argument of the implementation, only the verifier each owner's
/// main key and device certificates name: so the switch moved every owner address and left the
/// implementation and the factory where they were. The first build's implementation (0x85c4…74cC,
/// with the shared WOTS verifier) and factory (0x5625…8d53), and the build on WotsVerifierD6's
/// first version (0x23D0…80D5; implementation 0x60F7…89aC), aren't the app's any more.
pub const KEY_VERIFIER_F: [u8; 20] = h20("065259C4799A415065184B1e4d622517859A2adf");
pub const WOTS_VERIFIER_D6: [u8; 20] = h20("E26788f72565bFf28a5Cc7a34a82585203E8e6d2");
pub const IMPLEMENTATION: [u8; 20] = h20("CD9685C872d2a9BBB66d45177504f0e7F4dA1106");
pub const FACTORY: [u8; 20] = h20("Aac3ef1FA8e9F5bCd2Ec9B781A40688dbE2eC9c9");

/// A member's owner: the ERC-1167 proxy (45 bytes), then the first main key's verifier and key
pub const OWNER_CODE_BYTES: usize = 45 + 20 + 32;
pub const ARGS_OFFSET: usize = 0x2D;

const CLONE_HEAD: [u8; 10] = [0x36, 0x3d, 0x3d, 0x37, 0x3d, 0x3d, 0x3d, 0x36, 0x3d, 0x73];
const CLONE_TAIL: [u8; 15] = [0x5a, 0xf4, 0x3d, 0x82, 0x80, 0x3e, 0x90, 0x3d, 0x91, 0x60, 0x2b, 0x57, 0xfd, 0x5b, 0xf3];
const INIT_HEAD: [u8; 7] = [0x3d, 0x81, 0x60, 0x0a, 0x3d, 0x39, 0xf3];

// --- addresses ---

/// The D6 WOTS verifier's address: its creation code, no constructor arguments.
pub fn wots_verifier_d6_address(creation: &[u8]) -> [u8; 20] {
    create2(&crate::owner::PROXY, &WOTS_VERIFIER_D6_SALT, &keccak256(creation))
}

/// The leanSphincs-f key verifier's address: its creation code, no constructor arguments.
pub fn key_verifier_f_address(creation: &[u8]) -> [u8; 20] {
    create2(&crate::owner::PROXY, &KEY_VERIFIER_F_SALT, &keccak256(creation))
}

/// The implementation's address: creation code ‖ abi.encode(params, WOTS verifier).
pub fn implementation_address(creation: &[u8], params: u64, wots_verifier: &[u8; 20]) -> [u8; 20] {
    let mut h = Keccak256::new();
    h.update(creation).update(&word_u64(params)).update(&word_address(wots_verifier));
    create2(&crate::owner::PROXY, &IMPLEMENTATION_SALT, &h.finalize())
}

/// The factory's address: creation code ‖ abi.encode(implementation).
pub fn factory_address(creation: &[u8], implementation: &[u8; 20]) -> [u8; 20] {
    let mut h = Keccak256::new();
    h.update(creation).update(&word_address(implementation));
    create2(&crate::owner::PROXY, &FACTORY_SALT, &h.finalize())
}

fn check_first_key(verifier: &[u8; 20], key: &[u8; 32]) -> Result<(), Error> {
    if verifier.iter().all(|&b| b == 0) || key.iter().all(|&b| b == 0) {
        return Err(Error::Invalid("a main key and its verifier are not zero"));
    }
    Ok(())
}

/// Solady LibClone.initCode(implementation, abi.encodePacked(verifier, key)): a clone with
/// immutable args.
pub fn proxy_init_code(implementation: &[u8; 20], verifier: &[u8; 20], key: &[u8; 32]) -> Result<[u8; 10 + OWNER_CODE_BYTES], Error> {
    check_first_key(verifier, key)?;
    let mut c = [0u8; 10 + OWNER_CODE_BYTES];
    c[0] = 0x61;
    c[1..3].copy_from_slice(&(OWNER_CODE_BYTES as u16).to_be_bytes());
    c[3..10].copy_from_slice(&INIT_HEAD);
    c[10..].copy_from_slice(&proxy_runtime(implementation, verifier, key));
    Ok(c)
}

/// The 97 bytes of code a member's owner has: the ERC-1167 proxy, then the first main key's
/// verifier and key.
pub fn proxy_runtime(implementation: &[u8; 20], verifier: &[u8; 20], key: &[u8; 32]) -> [u8; OWNER_CODE_BYTES] {
    let mut c = [0u8; OWNER_CODE_BYTES];
    c[..10].copy_from_slice(&CLONE_HEAD);
    c[10..30].copy_from_slice(implementation);
    c[30..45].copy_from_slice(&CLONE_TAIL);
    c[45..65].copy_from_slice(verifier);
    c[65..].copy_from_slice(key);
    c
}

/// CombinedOwnerFactory.predict(verifier, key) for a given implementation and factory: the key is
/// the salt.
pub fn owner_address_with(verifier: &[u8; 20], key: &[u8; 32], implementation: &[u8; 20], factory: &[u8; 20]) -> Result<[u8; 20], Error> {
    let init = proxy_init_code(implementation, verifier, key)?;
    Ok(create2(factory, key, &keccak256(&init)))
}

/// The member's owner address for a first main key checked by `verifier`, with the pinned contracts.
pub fn owner_address(verifier: &[u8; 20], key: &[u8; 32]) -> Result<[u8; 20], Error> {
    owner_address_with(verifier, key, &IMPLEMENTATION, &FACTORY)
}

/// The member's owner address for a first main key of leanSphincs-f, the app's.
pub fn owner_address_f(key: &[u8; 32]) -> Result<[u8; 20], Error> {
    check_key(key)?;
    owner_address(&KEY_VERIFIER_F, key)
}

/// The first main key (verifier, key) in `code` if it is the code of an owner of the pinned
/// implementation at `address` (the factory's proxy for that key). An update since doesn't change
/// the code: the current main key is the owner's `mainKey()`.
pub fn first_main_key_of(address: &[u8; 20], code: &[u8]) -> Option<([u8; 20], [u8; 32])> {
    if code.len() != OWNER_CODE_BYTES {
        return None;
    }
    let verifier: [u8; 20] = code[ARGS_OFFSET..ARGS_OFFSET + 20].try_into().unwrap();
    let key: [u8; 32] = code[ARGS_OFFSET + 20..].try_into().unwrap();
    if code != proxy_runtime(&IMPLEMENTATION, &verifier, &key) || owner_address(&verifier, &key).ok()? != *address {
        return None;
    }
    Some((verifier, key))
}

// --- digests ---

fn check_device(device: u8) -> Result<(), Error> {
    if device > MAX_DEVICE {
        return Err(Error::Invalid("devices are numbered 0 to 3"));
    }
    Ok(())
}

/// Where a device's tree for a Safe belongs: keccak256(abi.encode(TREE_SEED_DOMAIN, chain, owner,
/// safe, device, generation, start)). Its first 16 bytes are the tree's seed ([`tree_seed`]), and
/// all 32 are the tree's ERC-8499 context ([`crate::derive::erc8499::tree_secret_seed_in`]).
pub fn tree_place_digest(at: &TreePlace) -> [u8; 32] {
    keccak256_parts(&[
        &TREE_SEED_DOMAIN,
        &word_u64(at.chain),
        &word_address(&at.owner),
        &word_address(&at.safe),
        &word_u64(at.device as u64),
        &word_u64(at.generation as u64),
        &word_u64(at.start),
    ])
}

/// The seed of a device's tree for a Safe (CombinedOwner.treeSeed): the first 16 bytes of
/// [`tree_place_digest`].
pub fn tree_seed(at: &TreePlace) -> wots::Seed {
    tree_place_digest(at)[..16].try_into().unwrap()
}

/// What the current main key, and a new verifier or key with it, sign to make (verifier, key,
/// checker) the main key after `updates` updates; `reset` ends everything the old key certified.
pub fn update_digest(chain_id: u64, owner: &[u8; 20], updates: u64, verifier: &[u8; 20], key: &[u8; 32], checker: &[u8; 20], reset: bool) -> [u8; 32] {
    keccak256_parts(&[
        &UPDATE_DOMAIN,
        &word_u64(chain_id),
        &word_address(owner),
        &word_u64(updates),
        &word_address(verifier),
        key,
        &word_address(checker),
        &word_u64(reset as u64),
    ])
}

/// What the main key, at its generation `main_generation`, signs to certify `key`, checked by
/// `verifier`, as device `device`'s key from `generation` on.
#[allow(clippy::too_many_arguments)]
pub fn device_digest(chain_id: u64, owner: &[u8; 20], main_generation: u16, device: u8, generation: u16, verifier: &[u8; 20], key: &[u8; 32]) -> [u8; 32] {
    keccak256_parts(&[
        &DEVICE_DOMAIN,
        &word_u64(chain_id),
        &word_address(owner),
        &word_u64(main_generation as u64),
        &word_u64(device as u64),
        &word_u64(generation as u64),
        &word_address(verifier),
        key,
    ])
}

/// What the main key, at its generation `main_generation`, signs to revoke device `device` at
/// `generation`.
pub fn revocation_digest(chain_id: u64, owner: &[u8; 20], main_generation: u16, device: u8, generation: u16) -> [u8; 32] {
    keccak256_parts(&[
        &REVOCATION_DOMAIN,
        &word_u64(chain_id),
        &word_address(owner),
        &word_u64(main_generation as u64),
        &word_u64(device as u64),
        &word_u64(generation as u64),
    ])
}

/// What the device's key (the main key for device 0) signs, at `generation`, to certify a tree.
#[allow(clippy::too_many_arguments)]
pub fn certificate_digest(chain_id: u64, owner: &[u8; 20], safe: &[u8; 20], device: u8, generation: u16, root: &wots::Value, height: u32, start: u64) -> [u8; 32] {
    keccak256_parts(&[
        &CERTIFICATE_DOMAIN,
        &word_u64(chain_id),
        &word_address(owner),
        &word_address(safe),
        &word_u64(device as u64),
        &word_u64(generation as u64),
        &root_word(root),
        &word_u64(height as u64),
        &word_u64(start),
    ])
}

/// What the device's key (the main key for device 0) signs, at `generation`, to approve a
/// SafeMessage.
pub fn message_digest(chain_id: u64, owner: &[u8; 20], safe: &[u8; 20], device: u8, generation: u16, safe_message_hash: &[u8; 32]) -> [u8; 32] {
    keccak256_parts(&[
        &MESSAGE_DOMAIN,
        &word_u64(chain_id),
        &word_address(owner),
        &word_address(safe),
        &word_u64(device as u64),
        &word_u64(generation as u64),
        safe_message_hash,
    ])
}

// --- signature layouts ---

/// A key's signature as the owner takes it: [0x01][stateless signature].
pub fn key_signature(stateless_sig: &[u8]) -> Vec<u8> {
    let mut s = Vec::with_capacity(1 + stateless_sig.len());
    s.push(KEY_SIGNATURE);
    s.extend_from_slice(stateless_sig);
    s
}

/// Whether `key_signature` is a leanSphincs-f key's signature of `digest` as the owner takes it
/// ([0x01][signature]), by `public_key`: what LeanSphincsFVerifier, the key verifier, accepts.
pub fn key_signature_valid(public_key: &[u8; 32], digest: &[u8; 32], key_signature: &[u8]) -> bool {
    match key_signature.split_first() {
        Some((&KEY_SIGNATURE, sig)) => sig.len() == KeyType::LeanSphincsF.sig_bytes() && KeyType::LeanSphincsF.verify(public_key, digest, sig),
        _ => false,
    }
}

/// [0x02][device][safe][keccak256(message)][0x01][stateless signature of message_digest]
pub fn message_signature_data(device: u8, safe: &[u8; 20], msg_hash: &[u8; 32], stateless_sig: &[u8]) -> Result<Vec<u8>, Error> {
    check_device(device)?;
    if KeyType::of_sig_len(stateless_sig.len()).is_none() {
        return Err(Error::Invalid("a stateless signature is 5,684 bytes (leanSphincs) or 4,660 (leanSphincs-f)"));
    }
    let mut d = Vec::with_capacity(PREFIX + 32 + 1 + stateless_sig.len());
    d.push(KIND_MESSAGE);
    d.push(device);
    d.extend_from_slice(safe);
    d.extend_from_slice(msg_hash);
    d.push(KEY_SIGNATURE);
    d.extend_from_slice(stateless_sig);
    Ok(d)
}

/// A message signature's parts: `key_signature` is the key's signature as the owner takes it, its
/// kind byte first.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MessageSignature<'a> {
    pub device: u8,
    pub safe: [u8; 20],
    pub msg_hash: [u8; 32],
    pub key_signature: &'a [u8],
}

impl MessageSignature<'_> {
    /// The stateless signature, if the key signed (rather than claimed) and it is of a stateless key type.
    pub fn stateless_sig(&self) -> Option<&[u8]> {
        match self.key_signature.split_first() {
            Some((&KEY_SIGNATURE, sig)) if KeyType::of_sig_len(sig.len()).is_some() => Some(sig),
            _ => None,
        }
    }
}

/// The parts of a message signature, or None: the contract's kind and device checks and a key's
/// signature or claim after the header.
pub fn parse_message_signature_data(data: &[u8]) -> Option<MessageSignature<'_>> {
    if data.len() <= PREFIX + 32 || data[0] != KIND_MESSAGE || data[1] > MAX_DEVICE {
        return None;
    }
    let key_signature = &data[PREFIX + 32..];
    if key_signature[0] != KEY_SIGNATURE && !(key_signature == [KEY_CLAIM] && data[1] == 0) {
        return None;
    }
    Some(MessageSignature {
        device: data[1],
        safe: data[2..PREFIX].try_into().unwrap(),
        msg_hash: data[PREFIX..PREFIX + 32].try_into().unwrap(),
        key_signature,
    })
}

// --- signing ---

/// A key's signature of `digest` as the owner takes it ([0x01][stateless signature]), verified
/// before it is returned. It counts against the key's signature budget: a platform records it first.
pub fn sign_digest<K: Signer + ?Sized>(key: &K, digest: &[u8; 32]) -> Result<Vec<u8>, Error> {
    Ok(key_signature(&stateless_sign(key, digest)?))
}

/// The main key's signature of an update (see [`update_digest`]). A new key or verifier signs the
/// same digest with this function; the current main key does too.
#[allow(clippy::too_many_arguments)]
pub fn sign_update<K: Signer + ?Sized>(key: &K, chain_id: u64, owner: &[u8; 20], updates: u64, verifier: &[u8; 20], new_key: &[u8; 32], checker: &[u8; 20], reset: bool) -> Result<Vec<u8>, Error> {
    check_first_key(verifier, new_key)?;
    sign_digest(key, &update_digest(chain_id, owner, updates, verifier, new_key, checker, reset))
}

/// The main key's device certificate: its signature of [`device_digest`].
#[allow(clippy::too_many_arguments)]
pub fn certify_device<K: Signer + ?Sized>(main_key: &K, chain_id: u64, owner: &[u8; 20], main_generation: u16, device: u8, generation: u16, verifier: &[u8; 20], device_key: &[u8; 32]) -> Result<Vec<u8>, Error> {
    check_key(device_key)?;
    if device == 0 || device > MAX_DEVICE {
        return Err(Error::Invalid("device keys are devices 1 to 3"));
    }
    if verifier.iter().all(|&b| b == 0) {
        return Err(Error::Invalid("a device key needs a verifier"));
    }
    sign_digest(main_key, &device_digest(chain_id, owner, main_generation, device, generation, verifier, device_key))
}

/// The main key's revocation: its signature of [`revocation_digest`].
pub fn revoke_device<K: Signer + ?Sized>(main_key: &K, chain_id: u64, owner: &[u8; 20], main_generation: u16, device: u8, generation: u16) -> Result<Vec<u8>, Error> {
    if device == 0 || device > MAX_DEVICE {
        return Err(Error::Invalid("device keys are devices 1 to 3"));
    }
    sign_digest(main_key, &revocation_digest(chain_id, owner, main_generation, device, generation))
}

/// The device's key's certificate of a tree (the main key's for device 0): its signature of
/// [`certificate_digest`].
#[allow(clippy::too_many_arguments)]
pub fn certify_tree<K: Signer + ?Sized>(key: &K, chain_id: u64, owner: &[u8; 20], safe: &[u8; 20], device: u8, generation: u16, root: &wots::Value, height: u32, start: u64) -> Result<Vec<u8>, Error> {
    check_device(device)?;
    sign_digest(key, &certificate_digest(chain_id, owner, safe, device, generation, root, height, start))
}

/// The owner signature data for a SafeMessage: `message` is what the Safe hashes, an app's bytes32
/// for isValidSignature(bytes32, bytes).
#[allow(clippy::too_many_arguments)]
pub fn sign_message<K: Signer + ?Sized>(key: &K, chain_id: u64, owner: &[u8; 20], safe: &[u8; 20], device: u8, generation: u16, message: &[u8]) -> Result<Vec<u8>, Error> {
    check_device(device)?;
    let smh = crate::safe::safe_message_hash(chain_id, safe, message);
    let sig = stateless_sign(key, &message_digest(chain_id, owner, safe, device, generation, &smh))?;
    message_signature_data(device, safe, &crate::safe::message_hash(message), &sig)
}
