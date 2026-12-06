"""`lsfk`, the upstream leanSphincs-f signer, for the board's tools. The board's member key is leanSphincs-f, which the
Python signer doesn't have; `lsfk` is the reference the core's leanSphincs-f is checked against
(signer/tools/lsfk_vectors.py says how to build it), so here it makes the member key of a seed and checks the board's
signatures. LSFK=... names it."""
import json
import os
import subprocess
import tempfile

from winterlock_signer import combined, erc8499, hbkd
from winterlock_signer.abi import b2h, h2b

LSFK = os.environ.get("LSFK", "lsfk")
KEY_TYPE = "winterlock.eth/leanSPHINCS-f-keccak/b13"
B = 13
SIG_BYTES = 4660


def key_seed(root: bytes) -> bytes:
    """The member key's seed: the root's stateless key of the leanSphincs-f key type, account 0"""
    return hbkd.stateless_seed(root, KEY_TYPE, 32, erc8499.ACCOUNT)


def _public_key(words: bytes) -> bytes:
    """root ‖ P from the verifier's words (pkSeed = P ‖ 0^16, pkRoot = root ‖ 0^16)"""
    assert len(words) == 64 and words[16:32] == bytes(16) and words[48:] == bytes(16), "the key's words"
    return words[32:48] + words[:16]


def public_key(seed: bytes, lsfk: str = LSFK) -> bytes:
    """The key of `seed` at b = 13, from `lsfk keygen`: the seed goes over standard input, and the key file into a
    private temporary directory that is removed"""
    with tempfile.TemporaryDirectory() as d:
        out = subprocess.run([lsfk, "keygen", "--seed-stdin", "--tier", "light", "-o", os.path.join(d, "key.lsfk")],
                             input=seed.hex() + "\n", check=True, capture_output=True, text=True)
    return _public_key(h2b(out.stdout.strip()))


def kat(seed: bytes, message: bytes, lsfk: str = LSFK):
    """(public key, signature of `message`) of the key of `seed` at b = 13. `lsfk kat` takes the seed on the command
    line: fixed public test values only."""
    out = subprocess.run([lsfk, "kat", b2h(seed), str(B), b2h(message)], check=True, capture_output=True, text=True)
    v = json.loads(out.stdout)
    assert v["scheme"] == "leanSphincs-f-keccak" and h2b(v["seed"]) == seed and v["b"] == B
    sig = h2b(v["sig"])
    assert h2b(v["message"]) == message and len(sig) == SIG_BYTES
    return _public_key(h2b(v["pkSeed"]) + h2b(v["pkRoot"])), sig


def verify(key: bytes, message: bytes, sig: bytes, lsfk: str = LSFK) -> bool:
    """Whether `sig` is the key's leanSphincs-f signature of `message`, by `lsfk verify`"""
    words = (key[16:] + bytes(16), key[:16] + bytes(16))
    out = subprocess.run([lsfk, "verify", b2h(words[0]), b2h(words[1]), b2h(message), b2h(sig)], check=True,
                         capture_output=True, text=True)
    return out.stdout.strip() == "true"


def key_signature_valid(key: bytes, digest: bytes, data: bytes, lsfk: str = LSFK) -> bool:
    """A key's signature as the combined owner takes it: 0x01 ‖ the leanSphincs-f signature"""
    return (len(data) == 1 + SIG_BYTES and data[0] == combined.KEY_SIGNATURE
            and verify(key, digest, data[1:], lsfk))


def identity_of(seed: bytes, lsfk: str = LSFK):
    """(member key, owner address) of a recovery phrase's seed: the root's leanSphincs-f key, and its combined owner"""
    key = public_key(key_seed(erc8499.phrase_root(seed)), lsfk)
    return key, combined.owner_address(key)
