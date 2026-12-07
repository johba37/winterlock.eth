"""Differential test of WotsVerifierD6 against the deployed SharedWotsVerifier, and their gas.

Both runtime codes run on a local anvil: the deployed bytes (test/SharedWotsVerifier.runtime.hex, read from Sepolia)
and the prototype (test/WotsVerifierD6.runtime.hex, contracts/src/WotsVerifierD6.sol built with the repository's
settings). For every call whose parameter word reads as D6 the two must agree: the same 32 bytes, or both revert
(revert data is not compared). Calls with any other parameter word must revert in the prototype.

Cases: real signatures of the Python signer (paths of 3, 20 and 40 levels), digests that hit the target sum (the
randomizer is searched until they do) with random chain values and paths, misses, every revert condition, and
malformed calldata (short, wrong selector, bad offsets and lengths, a value transfer).

With --cases FILE it also writes the well-formed D6 cases, with the prototype's result, in the format of
WotsTest/Main.lean, so the Lean specification can be checked against the prototype too.

Usage: python test/diff_d6.py [count] [seed] [--cases FILE]
"""

import json
import os
import random
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from gen_cases import Anvil, calldata, digit_sum, keccak256, pywots  # noqa: E402

OLD = "0x000000000000000000000000000000000000f075"
NEW = "0x000000000000000000000000000000000000d600"
METER = "0x000000000000000000000000000000000000ae7e"
EMPTY = "0x000000000000000000000000000000000000e000"
D6 = pywots.PARAMS
N = 24

# A gas meter, assembled by hand. Calldata: [target address as a word][call data]. It static-calls the target with
# all gas and returns [gas used by the STATICCALL, call overhead included][success][returndatasize][returndata].
METER_CODE = bytes([
    0x60, 0x20, 0x36, 0x03,              # len = calldatasize - 32
    0x80, 0x60, 0x20, 0x5F, 0x37,        # calldatacopy(0, 32, len)
    0x5A, 0x90,                          # g0 = gas; stack [g0, len]
    0x5F, 0x5F, 0x82, 0x5F,              # retSize 0, retOffset 0, argsSize len, argsOffset 0
    0x5F, 0x35, 0x5A, 0xFA,              # address = calldataload(0); staticcall(gas, address, ...)
    0x5A, 0x83, 0x03,                    # used = g0 - gas
    0x5F, 0x52, 0x60, 0x20, 0x52,        # mstore(0, used); mstore(0x20, success)
    0x3D, 0x60, 0x40, 0x52,              # mstore(0x40, returndatasize)
    0x3D, 0x5F, 0x60, 0x60, 0x3E,        # returndatacopy(0x60, 0, returndatasize)
    0x3D, 0x60, 0x60, 0x01, 0x5F, 0xF3,  # return(0, 0x60 + returndatasize)
]).hex()


def eth_calls(anvil, calls):
    """calls: (to, data bytes, value) -> list of result hex or None (revert)"""
    out = []
    for i in range(0, len(calls), 50):
        batch = []
        for to, data, value in calls[i:i + 50]:
            tx = {"to": to, "data": "0x" + data.hex(), "gas": hex(30_000_000)}
            if value:
                tx["value"] = hex(value)
                tx["from"] = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"  # anvil's first funded account
            batch.append(("eth_call", [tx, "latest"]))
        for r in anvil.rpc(batch):
            out.append(r["result"] if "result" in r else None)
    return out


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    count = int(args[0]) if args else 200
    rng = random.Random(int(args[1]) if len(args) > 1 else 3)
    cases_out = sys.argv[sys.argv.index("--cases") + 1] if "--cases" in sys.argv else None
    rb = lambda k: bytes(rng.getrandbits(8) for _ in range(k))  # noqa: E731

    cases = []  # (label, kind, calldata, value, fields or None); kind: "d6" must agree, "other" new must revert

    def add(label, params, seed, key, msg, sig, kind="d6"):
        cd = calldata(params, seed, key, msg, sig)
        cases.append((label, kind, cd, 0, (params, seed, key, msg, sig)))

    def key():
        return rng.choice([0, 1, rng.getrandbits(8), rng.getrandbits(40), rng.getrandbits(64), (1 << 64) - 1])

    # real signatures: a real subtree of 8 keys under fixed upper siblings (Tree with k = 3)
    for height in (3, 20, 40):
        tseed, sk = rng.getrandbits(128), rb(32)
        tree = pywots.Tree.create(tseed, sk, height, 3, prf=pywots.Prf.TEST, workers=1)
        for k in range(8):
            msg = rb(32)
            sig = pywots.sign(tseed, sk, k, msg, pywots.Prf.TEST) + tree.path(k)
            add(f"real h={height} key {k}", D6, tseed, k, msg, sig)

    # target hits with random chain values, and misses
    for j in range(count):
        seed, k, msg = rng.getrandbits(128), key(), rb(32)
        h = rng.choice([0, 1, rng.randrange(2, 41), rng.randrange(2, 41), rng.randrange(41, 70)])
        while True:
            r = rb(N)
            if digit_sum(N, 4, 0, seed, k, r, msg) == 431:
                break
        add(f"hit #{j} h={h}", D6, seed, k, msg, r + rb(N * 48) + rb(N * h))
        add(f"miss #{j} h={h}", D6, seed, k, msg, rb(N * 49) + rb(N * h))

    # every revert condition of computeRoot
    good = rb(pywots.SIG_BYTES) + rb(N * 5)
    for k in (1 << 64, (1 << 64) + 5, 1 << 255):
        add(f"key index {hex(k)}", D6, 7, k, rb(32), good)
    add("sig one byte short", D6, 7, 3, rb(32), rb(pywots.SIG_BYTES - 1))
    add("sig empty", D6, 7, 3, rb(32), b"")
    for extra in (1, 23, 25, 47):
        add(f"path {extra} bytes", D6, 7, 3, rb(32), rb(pywots.SIG_BYTES) + rb(extra))
    add("seed above 128 bits", D6, 1 << 128, 3, rb(32), good)
    add("seed 2^256 - 1", D6, (1 << 256) - 1, 3, rb(32), good)
    # parameter words: D6 with the unread bits 24..31 set agrees; every other word reverts in the prototype
    for b in (0x01, 0xA5, 0xFF):
        add(f"D6 with bits 24..31 = {b:#x}", D6 | (b << 24), 7, 3, rb(32), good)
    for p, label in [(D6 | (1 << 64), "bit 64"), (D6 | (1 << 255), "bit 255"), (D6 ^ 1, "n = 25"),
                     (D6 & ~(0xFFFFFFFF << 32) | (430 << 32), "T = 430"), (D6 & ~(0xFFFFFFFF << 32), "checksum"),
                     (D6 | (1 << 16), "SHA-256"), (24 | (8 << 8) | (2000 << 32), "w = 256"), (0, "zero")]:
        add(f"params {label}", p, 7, 3, rb(32), rb(4000), kind="other")

    # malformed calldata
    sel = keccak256(b"computeRoot(uint256,uint128,uint256,bytes32,bytes)")[:4]
    base = calldata(D6, 7, 3, rb(32), good)

    def raw(label, cd, value=0):
        cases.append((label, "d6", cd, value, None))

    raw("empty calldata", b"")
    raw("selector only", sel)
    raw("three bytes of the selector", sel[:3])
    raw("wrong selector", b"\x12\x34\x56\x78" + base[4:])
    raw("head one byte short", base[:4 + 159])
    raw("value sent", base, value=1)
    w = lambda v: v.to_bytes(32, "big")  # noqa: E731
    head = base[:4 + 128]
    body = base[4 + 160:]
    raw("offset 2^64", head + w(1 << 64) + body)
    raw("offset 2^64 - 1", head + w((1 << 64) - 1) + body)
    raw("offset past the end", head + w(len(base)) + body)
    raw("offset to the last word", head + w(len(base) - 4 - 32) + body)
    raw("offset 0xc0, a word of padding", head + w(0xC0) + w(0) + body)
    raw("offset 0 (length is the params word)", head + w(0) + body)
    raw("length 2^64", head + w(0xA0) + w(1 << 64) + body[32:])
    raw("length one byte past the end", head + w(0xA0) + w(len(body) - 32 + 1) + body[32:])
    raw("trailing bytes", base + rb(77))
    raw("calldata shorter than the length", base[:-40])

    anvil = Anvil(open(os.path.join(HERE, "SharedWotsVerifier.runtime.hex")).read().strip())
    try:
        anvil.rpc([("anvil_setCode", [NEW, "0x" + open(os.path.join(HERE, "WotsVerifierD6.runtime.hex")).read().strip()]),
                   ("anvil_setCode", [METER, "0x" + METER_CODE]),
                   ("anvil_setCode", [EMPTY, "0x00"])])
        old = eth_calls(anvil, [(OLD, c[2], c[3]) for c in cases])
        new = eth_calls(anvil, [(NEW, c[2], c[3]) for c in cases])
        bad = 0
        agree = {"root": 0, "zero": 0, "revert": 0}
        for c, o, n in zip(cases, old, new):
            label, kind = c[0], c[1]
            if kind == "d6":
                if o != n:
                    bad += 1
                    print(f"DIFFER {label}: deployed {o}, prototype {n}", file=sys.stderr)
                else:
                    agree["revert" if o is None else "zero" if int(o, 16) == 0 else "root"] += 1
            elif n is not None:
                bad += 1
                print(f"NOT REVERTED {label}: prototype {n} (deployed {o})", file=sys.stderr)
        others = sum(1 for c in cases if c[1] == "other")
        print(f"{len(cases)} calls: {sum(agree.values())} D6 calls agree ({agree['root']} roots, {agree['zero']} zero, "
              f"{agree['revert']} reverts); {others} other parameter words revert in the prototype; {bad} failures")

        # gas: the meter's STATICCALL, minus the same call to an account whose code is STOP
        def gas(target, cd):
            r = eth_calls(anvil, [(METER, bytes(12) + bytes.fromhex(target[2:]) + cd, 0)])[0]
            return int(r[2:66], 16)

        def net(target, cd):
            return gas(target, cd) - gas(EMPTY, cd)

        print("gas inside the verifier (call overhead removed), deployed -> prototype:")
        for height in (3, 20, 40):
            c = next(c for c in cases if c[0] == f"real h={height} key 0")
            print(f"  real signature, path of {height}: {net(OLD, c[2]):,} -> {net(NEW, c[2]):,}")
        hits = [c for c in cases if c[0].startswith("hit #")]
        for c in hits[:3]:
            m = next(x for x in cases if x[0] == c[0].replace("hit", "miss"))
            print(f"  {c[0]} / miss: deployed {net(OLD, c[2]):,} / {net(OLD, m[2]):,}, "
                  f"prototype {net(NEW, c[2]):,} / {net(NEW, m[2]):,}")
    finally:
        anvil.close()

    if cases_out:
        out = []
        for c, n in zip(cases, new):
            if c[4] is None or c[1] != "d6":
                continue
            params, seed, k, msg, sig = c[4]
            out.append({"label": c[0], "params": hex(params), "seed": hex(seed), "keyIndex": hex(k),
                        "message": "0x" + msg.hex(), "sig": "0x" + sig.hex(), "expect": n if n else "revert"})
        with open(cases_out, "w") as f:
            json.dump(out, f)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
