//! The members' two stateless key types behind one interface (D15, D16): leanSphincs
//! ([`crate::leansphincs`], key type `winterlock.eth/leanSPHINCS-keccak/b10`) and leanSphincs-f
//! ([`crate::leansphincs_f`], `winterlock.eth/leanSPHINCS-f-keccak/b13`).
//!
//! A key of either type signs a 32-byte digest and has a 32-byte public key, root ‖ P, the key an
//! owner stores and passes to its verifier. The two make the same public key from the same seed, so the public key
//! alone doesn't tell them apart: the key type travels with it (in the owner's implementation, in
//! the signature's length, in the platform's records). [`Signer`] is what the owner's signing code
//! ([`crate::admin_owner`], through [`stateless_sign`]) takes, so it signs with a key of either type.

use alloc::vec::Vec;

/// A stateless key's signatures within its budget, as a state machine (formal/device proves
/// things about it).
pub use winterlock_device::stateless as budget;

/// The signatures a device key gives (enrolments and Safe messages): leanSphincs-f's rated 20,000
/// (docs/overview.md estimates about 31,500), counted by [`budget`].
pub const DEVICE_KEY_BUDGET: u64 = 20_000;

use crate::{Error, leansphincs, leansphincs_f};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum KeyType {
    /// leanSphincs, the first key type: 5,684-byte signatures, about 210,000 per key, proved (D12)
    LeanSphincs,
    /// leanSphincs-f, the second: 4,660-byte signatures, rated 20,000 per key upstream (D16)
    LeanSphincsF,
}

impl KeyType {
    /// The length of a signature of this key type.
    pub const fn sig_bytes(self) -> usize {
        match self {
            KeyType::LeanSphincs => leansphincs::SIG_BYTES,
            KeyType::LeanSphincsF => leansphincs_f::SIG_BYTES,
        }
    }

    /// The key type whose signatures have `len` bytes, if any: the lengths differ, so a signature's
    /// length names its key type.
    pub const fn of_sig_len(len: usize) -> Option<KeyType> {
        if len == leansphincs::SIG_BYTES {
            Some(KeyType::LeanSphincs)
        } else if len == leansphincs_f::SIG_BYTES {
            Some(KeyType::LeanSphincsF)
        } else {
            None
        }
    }

    /// Its ERC-8499 key type (feature `hbkd`, which has ERC-8499).
    #[cfg(feature = "hbkd")]
    pub const fn erc8499(self) -> &'static str {
        match self {
            KeyType::LeanSphincs => crate::derive::erc8499::KEY_TYPE,
            KeyType::LeanSphincsF => crate::derive::erc8499::KEY_TYPE_F,
        }
    }

    /// Whether `sig` is the signature of `m` by `public_key`, a key of this type.
    pub fn verify(self, public_key: &[u8; 32], m: &[u8; 32], sig: &[u8]) -> bool {
        match self {
            KeyType::LeanSphincs => leansphincs::verify(public_key, m, sig),
            KeyType::LeanSphincsF => leansphincs_f::verify(public_key, m, sig),
        }
    }
}

/// A stateless key that signs 32-byte digests.
pub trait Signer {
    fn key_type(&self) -> KeyType;
    /// root ‖ P: the key an owner stores and passes to its verifier
    fn public_key(&self) -> [u8; 32];
    /// Its signature of `m`, not yet checked (the owner's signing code verifies it before it releases it).
    fn sign_digest(&self, m: &[u8; 32]) -> Result<Vec<u8>, Error>;
}

impl Signer for leansphincs::Key {
    fn key_type(&self) -> KeyType {
        KeyType::LeanSphincs
    }

    fn public_key(&self) -> [u8; 32] {
        leansphincs::Key::public_key(self)
    }

    fn sign_digest(&self, m: &[u8; 32]) -> Result<Vec<u8>, Error> {
        Ok(self.sign(m))
    }
}

impl Signer for leansphincs_f::Key {
    fn key_type(&self) -> KeyType {
        KeyType::LeanSphincsF
    }

    fn public_key(&self) -> [u8; 32] {
        leansphincs_f::Key::public_key(self)
    }

    fn sign_digest(&self, m: &[u8; 32]) -> Result<Vec<u8>, Error> {
        self.sign(m)
    }
}

/// A key of either type, for platforms that hold keys of both.
pub enum Key {
    LeanSphincs(leansphincs::Key),
    LeanSphincsF(leansphincs_f::Key),
}

impl Signer for Key {
    fn key_type(&self) -> KeyType {
        match self {
            Key::LeanSphincs(_) => KeyType::LeanSphincs,
            Key::LeanSphincsF(_) => KeyType::LeanSphincsF,
        }
    }

    fn public_key(&self) -> [u8; 32] {
        match self {
            Key::LeanSphincs(k) => k.public_key(),
            Key::LeanSphincsF(k) => k.public_key(),
        }
    }

    fn sign_digest(&self, m: &[u8; 32]) -> Result<Vec<u8>, Error> {
        match self {
            Key::LeanSphincs(k) => Signer::sign_digest(k, m),
            Key::LeanSphincsF(k) => Signer::sign_digest(k, m),
        }
    }
}

/// A stateless signature of `digest` by a key of either type, verified before it is returned (as
/// the signer's stateless_sign). It counts against the key's signature budget: a platform records
/// it first.
pub fn stateless_sign<K: Signer + ?Sized>(key: &K, digest: &[u8; 32]) -> Result<Vec<u8>, Error> {
    let sig = key.sign_digest(digest)?;
    if !key.key_type().verify(&key.public_key(), digest, &sig) {
        return Err(Error::SelfCheck("stateless signature"));
    }
    Ok(sig)
}
