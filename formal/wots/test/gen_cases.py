"""Cases for the differential test of the Lean specification (WotsTest/Main.lean).

Each case is a call computeRoot(params, seed, keyIndex, message, sig) of the deployed SharedWotsVerifier. The expected
result comes from the deployed runtime bytecode (test/SharedWotsVerifier.runtime.hex, read from Sepolia), run on a
local anvil. For parameter set D6 the Python signer's verifier (signer/winterlock_signer/wots.py) is checked too, and
real signatures from the Python signer must give their tree's root.

Usage: python test/gen_cases.py [count-per-set] [seed] > test/cases.json
Needs anvil (Foundry) and the signer's keccak backend (signer/requirements.txt).
"""

import hashlib
import json
import os
import random
import socket
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
sys.path.insert(0, os.path.join(REPO, "signer"))
from winterlock_signer.keccak import keccak256  # noqa: E402
from winterlock_signer import wots as pywots  # noqa: E402

ANVIL = os.environ.get("ANVIL", os.path.expanduser("~/.foundry/bin/anvil"))
VERIFIER = "0x000000000000000000000000000000000000f075"
SELECTOR = keccak256(b"computeRoot(uint256,uint128,uint256,bytes32,bytes)")[:4]


def params_word(n, log_w, hash_fn, target):
    return n | (log_w << 8) | (hash_fn << 16) | (target << 32)


def shape(n, log_w, target):
    """(len1, len2, max sum) as the contract computes them"""
    w = 1 << log_w
    len1 = 8 * n // log_w
    mx = len1 * (w - 1)
    len2 = 0
    if target == 0:
        len2, cap = 1, w
        while cap <= mx:
            len2, cap = len2 + 1, cap * w
    return len1, len2, mx


def tweak(seed, typ, index, chain, step):
    return ((seed << 128) | (typ << 120) | (index << 56) | (chain << 48) | (step << 40)).to_bytes(32, "big")


def digit_sum(n, log_w, hash_fn, seed, key_index, r, message):
    h = keccak256 if hash_fn == 0 else (lambda b: hashlib.sha256(b).digest())
    d = h(tweak(seed, 3, key_index, 0, 0) + r.ljust(32, b"\0") + message)[:n]
    x = int.from_bytes(d, "big")
    len1 = 8 * n // log_w
    return sum((x >> (log_w * (len1 - 1 - i))) & ((1 << log_w) - 1) for i in range(len1))


def calldata(params, seed, key_index, message, sig):
    head = b"".join(v.to_bytes(32, "big") for v in (params, seed, key_index)) + message + (0xA0).to_bytes(32, "big")
    tail = len(sig).to_bytes(32, "big") + sig + bytes((-len(sig)) % 32)
    return SELECTOR + head + tail


class Anvil:
    def __init__(self, code_hex):
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        self.port = s.getsockname()[1]
        s.close()
        self.proc = subprocess.Popen([ANVIL, "--port", str(self.port), "--silent", "--hardfork", "prague"],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                self.rpc([("eth_chainId", [])])
                break
            except OSError:
                time.sleep(0.1)
        self.rpc([("anvil_setCode", [VERIFIER, "0x" + code_hex])])

    def rpc(self, calls):
        body = [{"jsonrpc": "2.0", "id": i, "method": m, "params": p} for i, (m, p) in enumerate(calls)]
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}", data=json.dumps(body).encode(),
                                     headers={"content-type": "application/json"})
        out = json.load(urllib.request.urlopen(req, timeout=300))
        return [r for r in sorted(out, key=lambda r: r["id"])]

    def calls(self, datas):
        res = []
        for i in range(0, len(datas), 50):
            batch = [("eth_call", [{"to": VERIFIER, "data": "0x" + d.hex(), "gas": hex(30_000_000)}, "latest"])
                     for d in datas[i:i + 50]]
            for r in self.rpc(batch):
                if "result" in r and len(r["result"]) == 66:
                    res.append(r["result"])
                elif "error" in r:
                    res.append("revert")
                else:
                    raise RuntimeError(f"unexpected answer {r}")
        return res

    def close(self):
        self.proc.terminate()
        self.proc.wait()


def main():
    per_set = int(sys.argv[1]) if len(sys.argv) > 1 else 6
    rng = random.Random(int(sys.argv[2]) if len(sys.argv) > 2 else 1)
    rb = lambda k: bytes(rng.getrandbits(8) for _ in range(k))  # noqa: E731
    cases = []

    def add(label, params, seed, key_index, message, sig):
        cases.append({"label": label, "params": hex(params), "seed": hex(seed), "keyIndex": hex(key_index),
                      "message": "0x" + message.hex(), "sig": "0x" + sig.hex()})

    def key():
        return rng.choice([0, 1, rng.getrandbits(8), rng.getrandbits(40), rng.getrandbits(64), (1 << 64) - 1])

    def height():
        return rng.choice([0, 1, rng.randrange(2, 41), rng.randrange(2, 41), rng.randrange(60, 70)])

    for n in (16, 24, 32):
        for log_w in (2, 4, 8):
            for hash_fn in (0, 1):
                len1, len2c, mx = shape(n, log_w, 0)
                for j in range(per_set):
                    # checksum encoding: every digest is accepted
                    p = params_word(n, log_w, hash_fn, 0)
                    sig = rb(n * (1 + len1 + len2c)) + rb(n * height())
                    add(f"checksum n={n} logW={log_w} h={hash_fn} #{j}", p, rng.getrandbits(128), key(), rb(32), sig)
                    # target sum hit: the target is the digest's own digit sum
                    seed, k, msg, r = rng.getrandbits(128), key(), rb(32), rb(n)
                    t = digit_sum(n, log_w, hash_fn, seed, k, r, msg)
                    if t > 0:
                        sig = r + rb(n * len1) + rb(n * height())
                        add(f"target hit n={n} logW={log_w} h={hash_fn} T={t} #{j}",
                            params_word(n, log_w, hash_fn, t), seed, k, msg, sig)
                    # target sum miss
                    t2 = rng.randrange(1, mx + 1)
                    if t2 != t:
                        sig = r + rb(n * len1) + rb(n * height())
                        add(f"target miss n={n} logW={log_w} h={hash_fn} #{j}",
                            params_word(n, log_w, hash_fn, t2), seed, k, msg, sig)

    # inputs the contract refuses, and corners
    d6 = pywots.PARAMS
    good = rb(pywots.SIG_BYTES) + rb(24 * 5)
    for k in (1 << 64, (1 << 64) + 5, 1 << 255):
        add(f"key index {hex(k)}", d6, 7, k, rb(32), good)
    for n, log_w, hash_fn, t in [(0, 4, 0, 0), (8, 4, 0, 0), (15, 4, 0, 0), (20, 4, 0, 0), (33, 4, 0, 0),
                                 (255, 4, 0, 0), (24, 0, 0, 0), (24, 1, 0, 0), (24, 3, 0, 0), (24, 5, 0, 0),
                                 (24, 16, 0, 0), (24, 255, 0, 0), (24, 4, 2, 0), (24, 4, 255, 0),
                                 (24, 4, 0, 48 * 15 + 1), (24, 4, 0, (1 << 32) - 1), (24, 4, 0, 48 * 15)]:
        add(f"params n={n} logW={log_w} h={hash_fn} T={t}", params_word(n, log_w, hash_fn, t), 7, 3, rb(32),
            rb(4000))
    add("params bit 64", d6 | (1 << 64), 7, 3, rb(32), good)
    add("params bit 255", d6 | (1 << 255), 7, 3, rb(32), good)
    add("params bits 24..31 (not read)", d6 | (0xA5 << 24), 7, 3, rb(32), good)
    add("params bits 24..31, checksum", params_word(16, 8, 1, 0) | (0xFF << 24), 7, 3, rb(32), rb(16 * 19) + rb(32))
    add("sig one byte short", d6, 7, 3, rb(32), rb(pywots.SIG_BYTES - 1))
    add("sig empty", d6, 7, 3, rb(32), b"")
    for extra in (1, 23, 25):
        add(f"path {extra} bytes", d6, 7, 3, rb(32), rb(pywots.SIG_BYTES) + rb(extra))
    add("seed above 128 bits", d6, 1 << 128, 3, rb(32), good)

    # real D6 signatures from the Python signer, under a tree of height 3
    tree_seed, sk_seed = rng.getrandbits(128), rb(32)
    tree = pywots.Tree.create(tree_seed, sk_seed, 3, prf=pywots.Prf.TEST, workers=1)
    real = []
    for k in range(8):
        msg = rb(32)
        sig = pywots.sign(tree_seed, sk_seed, k, msg, pywots.Prf.TEST) + tree.path(k)
        add(f"python signer key {k}", d6, tree_seed, k, msg, sig)
        real.append((len(cases) - 1, "0x" + tree.root.hex() + "00" * 8))

    anvil = Anvil(open(os.path.join(HERE, "SharedWotsVerifier.runtime.hex")).read().strip())
    try:
        results = anvil.calls([calldata(int(c["params"], 16), int(c["seed"], 16), int(c["keyIndex"], 16),
                                        bytes.fromhex(c["message"][2:]), bytes.fromhex(c["sig"][2:]))
                               for c in cases])
    finally:
        anvil.close()
    for c, r in zip(cases, results):
        c["expect"] = r
    # the signer's roots and the Python verifier agree with the bytecode
    for i, root in real:
        assert cases[i]["expect"] == root, (cases[i]["label"], cases[i]["expect"], root)
    checked = 0
    for c in cases:
        if int(c["params"], 16) != d6:
            continue
        sig = bytes.fromhex(c["sig"][2:])
        k = int(c["keyIndex"], 16)
        if c["expect"] == "revert" or len(sig) < pywots.SIG_BYTES or k >> 64:
            continue
        py = pywots.verify_root(int(c["seed"], 16), k, bytes.fromhex(c["message"][2:]),
                                sig[:pywots.SIG_BYTES], sig[pywots.SIG_BYTES:])
        want = "0x" + "00" * 32 if py is None else "0x" + py.hex() + "00" * 8
        assert c["expect"] == want, (c["label"], c["expect"], want)
        checked += 1
    roots = sum(1 for c in cases if c["expect"] not in ("revert", "0x" + "00" * 32))
    zeros = sum(1 for c in cases if c["expect"] == "0x" + "00" * 32)
    reverts = sum(1 for c in cases if c["expect"] == "revert")
    print(f"{len(cases)} cases: {roots} roots, {zeros} zero, {reverts} reverts; "
          f"{len(real)} real signatures and {checked} D6 cases checked against the Python verifier", file=sys.stderr)
    json.dump(cases, sys.stdout, indent=0)


if __name__ == "__main__":
    main()
