#!/usr/bin/env python3
"""Known answers for the core's leanSphincs-f (core/src/leansphincs_f.rs) from its upstream Rust signer `lsfk`,
which the core must match byte for byte. The Python signer has no leanSphincs-f, so `lsfk` is the reference for
keys and signatures; the ERC-8499 seeds of the key type come from the Python signer's hbkd.

Writes core/tests/vectors/leansphincs_f.json. Every input is a fixed public test value: no randomness, so the file
only changes when `lsfk` or the key type does. `lsfk kat` takes the seed on the command line, which is fine for
these public seeds and for nothing else.

`lsfk` is signers/leansphincs-f-keccak of SPHINCs- (https://github.com/nconsigny/SPHINCs-) at commit
61b63f1aa07c630747db080f65fc5f9e23141d2d:

  git clone https://github.com/nconsigny/SPHINCs- && cd SPHINCs-
  git checkout 61b63f1aa07c630747db080f65fc5f9e23141d2d
  (cd signers/leansphincs-f-keccak && cargo build --release)      # target/release/lsfk

usage: signer/.venv/bin/python signer/tools/lsfk_vectors.py PATH_TO_LSFK [OUT_DIR]

The script also checks, for the first b = 13 key, that `lsfk keygen --tier light` and `lsfk sign-key` (the key file
with 1,024 cached nodes) give the same key and the same signature as `lsfk kat` at b = 13.
"""
import json
import os
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from winterlock_signer import erc8499, hbkd  # noqa: E402
from winterlock_signer.abi import b2h, h2b  # noqa: E402
from winterlock_signer.keccak import keccak256  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
COMMIT = "61b63f1aa07c630747db080f65fc5f9e23141d2d"
KEY_TYPE = "winterlock.eth/leanSPHINCS-f-keccak/b13"
B = 13
KEPT_LEVEL = 3
SIG_BYTES = 4660
RANDOMIZER = 7  # the hash type of R_0 (leanSphincs-S spec, section 2)


def k(label: str) -> bytes:
    return keccak256(label.encode())


def kat(lsfk: str, seed: bytes, b: int, message: bytes) -> dict:
    out = subprocess.run([lsfk, "kat", b2h(seed), str(b), b2h(message)], check=True, capture_output=True, text=True)
    v = json.loads(out.stdout)
    assert v["scheme"] == "leanSphincs-f-keccak" and h2b(v["seed"]) == seed and v["b"] == b
    assert h2b(v["message"]) == message and len(h2b(v["sig"])) == SIG_BYTES
    assert h2b(v["pkSeed"])[16:] == bytes(16) and h2b(v["pkRoot"])[16:] == bytes(16)
    return v


def grind_tries(seed: bytes, p: bytes, message: bytes, rho: bytes) -> int:
    """How many randomizers the signer tried: rho = R_0 + (tries - 1), R_0 = Th(P, address(RANDOMIZER), seed | m)."""
    address = bytes(7) + bytes([RANDOMIZER]) + bytes(8)
    r0 = int.from_bytes(keccak256(p + address + seed + message)[:16], "little")
    return (int.from_bytes(rho, "little") - r0) % (1 << 128) + 1


def key_entry(lsfk: str, seed: bytes, b: int, messages: list) -> dict:
    sigs, words = [], None
    for m in messages:
        v = kat(lsfk, seed, b, m)
        words = words or (v["pkSeed"], v["pkRoot"])
        assert words == (v["pkSeed"], v["pkRoot"])
        p = h2b(v["pkSeed"])[:16]
        sigs.append({
            "message": b2h(m), "sig": v["sig"], "idx": v["idx"], "counter": v["counter"],
            "randomizer": v["randomizer"], "fors_indices": json.loads(v["fors_indices"])
            if isinstance(v["fors_indices"], str) else v["fors_indices"],
            "grind_tries": grind_tries(seed, p, m, h2b(v["randomizer"])),
        })
    p, root = h2b(words[0])[:16], h2b(words[1])[:16]
    return {"seed": b2h(seed), "b": b, "pkSeed": words[0], "pkRoot": words[1], "public_key": b2h(root + p),
            "signatures": sigs}


def check_light_tier(lsfk: str, seed: bytes, message: bytes, entry: dict) -> None:
    """The key file route (keygen --tier light, sign-key) gives the bytes of kat at b = 13."""
    with tempfile.TemporaryDirectory() as d:
        seed_file = os.path.join(d, "seed")
        fd = os.open(seed_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(seed.hex() + "\n")
        key_file = os.path.join(d, "key.lsfk")
        words = subprocess.run([lsfk, "keygen", "--seed-file", seed_file, "--tier", "light", "-o", key_file],
                               check=True, capture_output=True, text=True).stdout.strip()
        assert words == "0x" + entry["pkSeed"][2:] + entry["pkRoot"][2:], "the Light tier's key"
        info = json.loads(subprocess.run([lsfk, "info", key_file], check=True, capture_output=True, text=True).stdout)
        assert (info["b"], info["plan"], info["cache_nodes"]) == (B, f"level {KEPT_LEVEL} only", 1024)
        signed = subprocess.run([lsfk, "sign-key", key_file, b2h(message)],
                                check=True, capture_output=True, text=True).stdout.strip()
        sig = next(s["sig"] for s in entry["signatures"] if s["message"] == b2h(message))
        assert signed.endswith(sig[2:] + "0" * ((-SIG_BYTES % 32) * 2)), "the Light tier's signature"


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    lsfk = sys.argv[1]
    out_dir = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, "core", "tests", "vectors")
    messages = [bytes(32), bytes([0xFF]) * 32, k("leanSphincs-f core vector message")]
    keys = [key_entry(lsfk, k(f"leanSphincs-f core vector seed {i}"), B, messages[i:] + messages[:i][:1])
            for i in range(2)]
    check_light_tier(lsfk, h2b(keys[0]["seed"]), messages[0], keys[0])
    small = [key_entry(lsfk, k(f"leanSphincs-f core vector small seed {b}"), b, [k(f"small message {b}")])
             for b in (5, 6, 10)]
    derived = []
    for label in ("zero", "one"):
        seed = bytes(32) if label == "zero" else k("leanSphincs-f core vector phrase seed")
        row = {"seed": b2h(seed)}
        for who, root in (("member", erc8499.phrase_root(seed)), ("device", erc8499.device_root(seed))):
            key_seed = hbkd.stateless_seed(root, KEY_TYPE, 32, erc8499.ACCOUNT)
            assert key_seed != erc8499.stateless_key_seed(root), "another key type, another seed"
            entry = key_entry(lsfk, key_seed, B, [k(f"leanSphincs-f core vector {who} message")])
            row[who] = {"root": b2h(root), "key_seed": b2h(key_seed), "public_key": entry["public_key"],
                        "signature": entry["signatures"][0]}
        derived.append(row)
    doc = {
        "scheme": "leanSphincs-f-keccak",
        "params": "n=16 h=26 d=1 a=9 k=20 w=2 v=64 T=122, sig=4660 B",
        "signer": f"lsfk (signers/leansphincs-f-keccak) of https://github.com/nconsigny/SPHINCs- at {COMMIT}",
        "reproduce": "signer/.venv/bin/python signer/tools/lsfk_vectors.py PATH_TO_LSFK",
        "public_key": "root || P, 16 bytes each (pkRoot and pkSeed are the verifier's words, high-aligned)",
        "grind_tries": "computed here from the randomizer: rho = R_0 + (tries - 1)",
        "light_tier": "keygen --tier light and sign-key give the first key and its first signature (checked here)",
        "key_type": KEY_TYPE,
        "b": B,
        "kept_level": KEPT_LEVEL,
        "keys": keys,
        "small": small,
        "erc8499": derived,
    }
    path = os.path.join(out_dir, "leansphincs_f.json")
    with open(path, "w") as f:
        json.dump(doc, f, indent=1, sort_keys=True)
        f.write("\n")
    n = sum(len(e["signatures"]) for e in keys + small) + 2 * len(derived)
    print(f"{path}: {len(keys)} keys at b = {B}, {len(small)} small keys, {len(derived)} phrase seeds, {n} signatures")


if __name__ == "__main__":
    main()
