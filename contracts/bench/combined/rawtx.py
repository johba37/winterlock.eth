"""Sends a transaction from the deployer without putting a secret on a command line: signs an EIP-1559 transaction
in this process (secp256k1, low s) and sends it with eth_sendRawTransaction, where bench/safe/live.py's `send` passes
the private key and the RPC URL to `cast` as arguments, which other users of the host can read in the process list.

Pure Python and slow by cryptographic standards (a few milliseconds a signature), which is plenty for a trial.
"""
import os
import secrets
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "safe"))
import live as L  # noqa: E402
from keccak import keccak256  # noqa: E402

P = 2**256 - 2**32 - 977
N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
G = (0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
     0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8)


def _add(a, b):
    if a is None:
        return b
    if b is None:
        return a
    if a[0] == b[0] and (a[1] + b[1]) % P == 0:
        return None
    if a == b:
        m = 3 * a[0] * a[0] * pow(2 * a[1], -1, P) % P
    else:
        m = (b[1] - a[1]) * pow(b[0] - a[0], -1, P) % P
    x = (m * m - a[0] - b[0]) % P
    return x, (m * (a[0] - x) - a[1]) % P


def _mul(k, point=G):
    r = None
    while k:
        if k & 1:
            r = _add(r, point)
        point = _add(point, point)
        k >>= 1
    return r


def address_of(d):
    x, y = _mul(d)
    return L.checksum(L.b2h(keccak256(x.to_bytes(32, "big") + y.to_bytes(32, "big"))[12:]))


def _sign(d, z):
    while True:
        k = secrets.randbelow(N - 1) + 1
        R = _mul(k)
        r = R[0] % N
        if r == 0:
            continue
        s = pow(k, -1, N) * (z + r * d) % N
        if s == 0:
            continue
        parity = R[1] & 1
        if R[0] >= N:  # practically never; the recovery id would need the x overflow bit
            continue
        if s > N // 2:
            s, parity = N - s, parity ^ 1
        return parity, r, s


def _rlp(item):
    if isinstance(item, list):
        body = b"".join(_rlp(x) for x in item)
        return _len(len(body), 0xC0) + body
    if isinstance(item, int):
        item = item.to_bytes((item.bit_length() + 7) // 8, "big") if item else b""
    if len(item) == 1 and item[0] < 0x80:
        return item
    return _len(len(item), 0x80) + item


def _len(n, offset):
    if n < 56:
        return bytes([offset + n])
    b = n.to_bytes((n.bit_length() + 7) // 8, "big")
    return bytes([offset + 55 + len(b)]) + b


def _key():
    d = int(L.env("DEPLOYER_PRIVATE_KEY").removeprefix("0x"), 16)
    if address_of(d).lower() != L.env("DEPLOYER_ADDRESS").lower():
        raise SystemExit("DEPLOYER_PRIVATE_KEY doesn't belong to DEPLOYER_ADDRESS")
    return d


def send(to, data, gas, value_wei=0):
    """Signs and sends a transaction from the deployer; waits for its receipt and returns it (status 1 only)"""
    d = _key()
    url = L.sepolia()
    sender = L.env("DEPLOYER_ADDRESS")
    nonce = int(L.rpc(url, "eth_getTransactionCount", [sender, "pending"]), 16)
    base = int(L.rpc(url, "eth_getBlockByNumber", ["latest", False])["baseFeePerGas"], 16)
    tip = int(L.rpc(url, "eth_maxPriorityFeePerGas", []), 16)
    max_fee = 2 * base + tip
    fields = [L.CHAIN_ID, nonce, tip, max_fee, gas, L.h2b(to), value_wei, data, []]
    parity, r, s = _sign(d, int.from_bytes(keccak256(b"\x02" + _rlp(fields)), "big"))
    raw = b"\x02" + _rlp(fields + [parity, r, s])
    txh = L.rpc(url, "eth_sendRawTransaction", [L.b2h(raw)])
    for _ in range(300):
        receipt = L.rpc(url, "eth_getTransactionReceipt", [txh])
        if receipt:
            if int(receipt["status"], 16) != 1:
                raise RuntimeError(f"transaction reverted: {txh}")
            return receipt
        time.sleep(2)
    raise RuntimeError(f"no receipt after 10 minutes: {txh}")
