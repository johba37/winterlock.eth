"""The combined owner (contracts/src/safe/CombinedOwner.sol), as the board and the signer app use it: the pinned
contracts' addresses, a member's owner address for a first main key of leanSphincs-f, and the digests of a tree's place
and certificate. An implementation of its own, for the board's known answers (hardware/board-signer/tools/
board_vectors.py); the core's is core/src/combined.rs.

The member key is the owner's main key, device 0. A key's signature is 0x01 ‖ the stateless signature.
"""
import functools

from . import abi, owner, wots
from .abi import h2b, word
from .keccak import keccak256

KEY_SIGNATURE = 0x01
CERTIFICATE_DOMAIN = keccak256(b"Winterlock.combined-owner.certificate.v1")
TREE_SEED_DOMAIN = keccak256(b"Winterlock.combined-owner.tree-seed.v1")
VERIFIER_F_SALT = keccak256(b"Winterlock.stateless-verifier-f.v1")
WOTS_VERIFIER_D6_SALT = keccak256(b"Winterlock.wots-verifier-d6.v3")
ADAPTER_SALT = keccak256(b"Winterlock.stateless-verifier-adapter.v1")
IMPLEMENTATION_SALT = keccak256(b"Winterlock.combined-owner.implementation.v1")
FACTORY_SALT = keccak256(b"Winterlock.combined-owner.factory.v1")
OWNER_CODE_BYTES = 45 + 20 + 32

_PINNED = owner._PINNED


def _creation(name: str) -> bytes:
    return h2b(_PINNED[name]["creation_code"])


@functools.lru_cache(maxsize=None)
def verifier_f_address() -> str:
    return owner.create2(VERIFIER_F_SALT, _creation("LeanSphincsFAsm"))


@functools.lru_cache(maxsize=None)
def wots_verifier_d6_address() -> str:
    """The D6 WOTS verifier (WotsVerifierD6): its creation code, no constructor arguments"""
    return owner.create2(WOTS_VERIFIER_D6_SALT, _creation("WotsVerifierD6"))


def adapter_init_code() -> bytes:
    """The leanSphincs-f verifier's StatelessVerifierAdapter: creation code ‖ abi.encode(verifier)"""
    return _creation("StatelessVerifierAdapter") + word(verifier_f_address())


@functools.lru_cache(maxsize=None)
def adapter_address() -> str:
    return owner.create2(ADAPTER_SALT, adapter_init_code())


def implementation_init_code(params=wots.PARAMS) -> bytes:
    """creation code ‖ abi.encode(params, the D6 WOTS verifier); the implementation takes parameter set D6 only"""
    return _creation("CombinedOwner") + abi.encode(["uint256", "address"], [params, wots_verifier_d6_address()])


@functools.lru_cache(maxsize=None)
def implementation_address(params=wots.PARAMS) -> str:
    return owner.create2(IMPLEMENTATION_SALT, implementation_init_code(params))


def factory_init_code(params=wots.PARAMS) -> bytes:
    """creation code ‖ abi.encode(implementation)"""
    return _creation("CombinedOwnerFactory") + word(implementation_address(params))


@functools.lru_cache(maxsize=None)
def factory_address(params=wots.PARAMS) -> str:
    return owner.create2(FACTORY_SALT, factory_init_code(params))


def shared_contracts(params=wots.PARAMS):
    """(salt, init code, address) of the shared contracts, in the order they deploy through the deterministic
    deployment proxy: the leanSphincs-f verifier, the D6 WOTS verifier, the adapter, the implementation, the factory"""
    return [(VERIFIER_F_SALT, _creation("LeanSphincsFAsm"), verifier_f_address()),
            (WOTS_VERIFIER_D6_SALT, _creation("WotsVerifierD6"), wots_verifier_d6_address()),
            (ADAPTER_SALT, adapter_init_code(), adapter_address()),
            (IMPLEMENTATION_SALT, implementation_init_code(params), implementation_address(params)),
            (FACTORY_SALT, factory_init_code(params), factory_address(params))]


def proxy_init_code(implementation: str, verifier: str, key: bytes) -> bytes:
    """Solady LibClone.initCode(implementation, abi.encodePacked(verifier, key)): a clone with immutable args"""
    owner.check_key(key)
    return (b"\x61" + OWNER_CODE_BYTES.to_bytes(2, "big") + bytes.fromhex("3d81600a3d39f3363d3d373d3d3d363d73")
            + h2b(implementation) + bytes.fromhex("5af43d82803e903d91602b57fd5bf3") + h2b(verifier) + key)


def owner_address(key: bytes) -> str:
    """CombinedOwnerFactory.predict(adapter, key), offline: the owner of a first main key of leanSphincs-f. The key is
    the salt."""
    init = proxy_init_code(implementation_address(), adapter_address(), key)
    return owner.create2(key, init, factory_address())


def tree_place_digest(chain_id: int, owner_addr: str, safe: str, device: int, generation: int, start: int) -> bytes:
    """keccak256(abi.encode(TREE_SEED_DOMAIN, chain, owner, safe, device, generation, start)): where a tree belongs.
    Its first 16 bytes are the tree's seed, all 32 its ERC-8499 context."""
    return keccak256(TREE_SEED_DOMAIN + word(chain_id) + word(owner_addr) + word(safe) + word(device)
                     + word(generation) + word(start))


def tree_seed(chain_id: int, owner_addr: str, safe: str, device: int, generation: int, start: int) -> int:
    d = tree_place_digest(chain_id, owner_addr, safe, device, generation, start)
    return int.from_bytes(d[:16], "big")


def certificate_digest(chain_id: int, owner_addr: str, safe: str, device: int, generation: int, root: bytes,
                       height: int, start: int) -> bytes:
    """What the device's key (the main key for device 0) signs, at `generation`, to certify a tree"""
    return keccak256(CERTIFICATE_DOMAIN + word(chain_id) + word(owner_addr) + word(safe) + word(device)
                     + word(generation) + owner.root_word(root) + word(height) + word(start))


def key_signature(sig: bytes) -> bytes:
    return bytes([KEY_SIGNATURE]) + sig

