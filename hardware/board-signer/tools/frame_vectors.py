#!/usr/bin/env python3
"""Known answers of the board's USB link from the Python client (board_client.py), for the app's TypeScript client:
the two CRCs, a frame of every message type, the request payloads the client builds, answers as it parses them, and a
noisy stream with the frames and noise its reader finds. Deterministic: run it again and the file doesn't change.

usage: python3 -I hardware/board-signer/tools/frame_vectors.py   (writes logic/tests/vectors/frames.json)
"""
import binascii
import json
import os
import struct
import sys
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import board_client as bc  # noqa: E402

OUT = os.path.join(os.path.dirname(HERE), "logic", "tests", "vectors", "frames.json")


def det(label: str, n: int) -> bytes:
    """n deterministic bytes from a label (CRC-32 as a counter-mode stream: test data, not randomness)"""
    out = b""
    i = 0
    while len(out) < n:
        out += struct.pack(">I", zlib.crc32(f"{label}/{i}".encode()) & 0xFFFFFFFF)
        i += 1
    return out[:n]


def h(b: bytes) -> str:
    return b.hex()


def cbor_head(major: int, n: int) -> bytes:
    if n < 24:
        return bytes([major << 5 | n])
    for extra, size in ((24, 1), (25, 2), (26, 4), (27, 8)):
        if n < 1 << (8 * size):
            return bytes([major << 5 | extra]) + n.to_bytes(size, "big")
    raise ValueError(n)


def admin_request_cbor(owner: bytes, number: int, slot: int, verifier: bytes, key: bytes,
                       was_verifier: bytes = bytes(20), was_key: bytes = bytes(32)) -> bytes:
    """core admin::Request for a slot's key, in admin.rs's CBOR: {1: 1, 2: owner, 3: number, 4: {1: 0, 2: slot, 3:
    verifier, 4: key, 6: was verifier, 7: was key}}. `was` is the key the slot must hold now (AdminOwner's second
    version): zeros for an empty slot."""
    u = lambda k, v: cbor_head(0, k) + cbor_head(0, v)  # noqa: E731
    bs = lambda k, v: cbor_head(0, k) + cbor_head(2, len(v)) + v  # noqa: E731
    op = cbor_head(5, 6) + u(1, 0) + u(2, slot) + bs(3, verifier) + bs(4, key) + bs(6, was_verifier) + bs(7, was_key)
    return cbor_head(5, 4) + u(1, 1) + bs(2, owner) + u(3, number) + cbor_head(0, 4) + op


def admin_new_key_cbor(owner: bytes, number: int, reset: bool) -> bytes:
    """core admin::Request for an update as the new key: {1: 1, 2: owner, 3: number, 4: {1: 3, 5: reset}}"""
    u = lambda k, v: cbor_head(0, k) + cbor_head(0, v)  # noqa: E731
    op = cbor_head(5, 2) + u(1, 3) + cbor_head(0, 5) + (b"\xf5" if reset else b"\xf4")
    return cbor_head(5, 4) + u(1, 1) + cbor_head(0, 2) + cbor_head(2, len(owner)) + owner + u(3, number) + cbor_head(0, 4) + op


def admin_new_words_cbor(owner: bytes, number: int, reset: bool) -> bytes:
    """core admin::Request for an update to new words: {1: 1, 2: owner, 3: number, 4: {1: 2, 5: reset}}"""
    u = lambda k, v: cbor_head(0, k) + cbor_head(0, v)  # noqa: E731
    op = cbor_head(5, 2) + u(1, 2) + cbor_head(0, 5) + (b"\xf5" if reset else b"\xf4")
    return cbor_head(5, 4) + u(1, 1) + cbor_head(0, 2) + cbor_head(2, len(owner)) + owner + u(3, number) + cbor_head(0, 4) + op


def fake_link():
    """A Board whose sends are kept, not written: the payloads the client builds"""
    class Link:
        def __init__(self):
            self.sent = []

        def write(self, data):
            self.sent.append(data)

        def read(self):
            return b""

        def close(self):
            pass
    return Link()


def main():
    v = {"note": "from hardware/board-signer/tools/frame_vectors.py (the Python client, board_client.py)"}

    # --- checksums ---
    inputs = [b"", b"123456789", b"\xa5WLZ", det("crc", 61), det("crc-long", 1000)]
    v["crc"] = [{"data": h(d), "crc16": binascii.crc_hqx(d, 0xFFFF), "crc32": zlib.crc32(d) & 0xFFFFFFFF}
                for d in inputs]

    # --- frames ---
    frames = []
    for ty, ident, payload in [
        (bc.STATUS, 1, b""),
        (bc.SETUP, 2, det("app random", 32) + b"\x01"),
        (bc.RECOVER, 3, b"\x01"),
        (bc.ADMIN_INFO, 4, b""),
        (bc.CANCEL, 0xFFFF, b""),
        (bc.TEST_BUTTONS, 0x1234, bytes([1, 2, 3, 3])),
        (bc.A_DONE, 9, b""),
        (bc.EV_BOOTED, 0, det("booted", 60)),
        (bc.A_ERROR, 7, bytes([10]) + bytes([34]) + b"this request is for another owner"),
        (bc.A_ADMIN_SIGNED, 300, det("signed", 4802)),
        (bc.A_ADMIN_INFO, 301, det("info", 89)),
        (bc.ADMIN_SIGN, 302, det("max", bc.MAX_PAYLOAD)),
        (bc.ADMIN_NEW_KEY, 303, det("new key", 40)),
    ]:
        frames.append({"type": ty, "id": ident, "payload": h(payload), "frame": h(bc.encode(ty, ident, payload))})
    v["frames"] = frames

    # --- request payloads, as the client builds them ---
    b = bc.Board(fake_link())
    requests = []
    b.setup(det("app random", 32))
    requests.append(dict(name="setup", args={"appRandom": h(det("app random", 32))}))
    b.recover()
    requests.append(dict(name="recover", args={}))
    b.send(bc.ADMIN_INFO)  # admin_info() also waits for the answer
    requests.append(dict(name="adminInfo", args={}))
    owner_a, verifier, dkey = det("admin owner", 20), det("verifier", 20), det("device key", 32)
    was_verifier, was_key = det("was verifier", 20), det("was key", 32)
    cbor = admin_request_cbor(owner_a, 300, 1, verifier, dkey, was_verifier, was_key)
    b.admin_sign(cbor)
    requests.append(dict(name="adminSign", args={"owner": h(owner_a), "number": 300, "slot": 1, "verifier": h(verifier),
                                                 "key": h(dkey), "wasVerifier": h(was_verifier), "wasKey": h(was_key),
                                                 "cbor": h(cbor)}))
    cbor = admin_new_key_cbor(owner_a, 301, True)
    b.admin_new_key(cbor)
    requests.append(dict(name="adminNewKey", args={"owner": h(owner_a), "number": 301, "reset": True, "cbor": h(cbor)}))
    for r, raw in zip(requests, b.link.sent):
        d = bc.Deframer()
        d.push(raw)
        f = d.next()
        r.update({"type": f.ty, "id": f.id, "payload": h(f.payload), "frame": h(raw)})
    v["requests"] = requests

    # --- level 6: the move to new words (kept apart, so a client without it still reads the rest) ---
    mb = bc.Board(fake_link())
    moves = []
    cbor = admin_new_words_cbor(owner_a, 302, False)
    mb.admin_new_words(cbor, det("move random", 32))
    moves.append(dict(name="adminNewWords", args={"owner": h(owner_a), "number": 302, "reset": False, "cbor": h(cbor),
                                                  "appRandom": h(det("move random", 32))}))
    mb.admin_finish(302, det("new words key", 32))
    moves.append(dict(name="adminFinish", args={"number": 302, "key": h(det("new words key", 32))}))
    mb.admin_abandon(16777215)
    moves.append(dict(name="adminAbandon", args={"number": 16777215}))
    for r, raw in zip(moves, mb.link.sent):
        d = bc.Deframer()
        d.push(raw)
        f = d.next()
        r.update({"type": f.ty, "id": f.id, "payload": h(f.payload), "frame": h(raw)})

    # --- answers, as the client parses them ---
    key, owner = det("admin key", 32), det("owner", 20)
    version = b"0.2.0 WINTERLOCK-TEST-HOOKS"
    # level 4, an admin device (flag 4) with test hooks (1) that adopted another owner (8) by its update number 77
    status = (bytes([4, len(version)]) + version + bytes([2, 1, 13]) + key + owner
              + struct.pack(">HIII", 0, 123456, 3080192, 5) + det("adopted owner", 20) + struct.pack(">I", 77))
    st = bc.Board.parse_status(status)
    # level 6, pending a move (flag 16) under 302 with reset
    status6 = (bytes([6, len(version)]) + version + bytes([2, 0, 29]) + key + owner
               + struct.pack(">HIII", 0, 123456, 3080192, 5) + det("adopted owner", 20) + struct.pack(">I", 77)
               + struct.pack(">I", 302) + det("new words key", 32) + b"\x01")
    st6 = bc.Board.parse_status(status6)
    nothing6 = (bytes([6, len(version)]) + version + bytes([2, 0, 4]) + key + owner
                + struct.pack(">HIII", 0, 123456, 3080192, 0) + bytes(24) + bytes(37))
    st6n = bc.Board.parse_status(nothing6)
    identity = key + owner + bytes([1])
    idn = bc.Board.parse_identity(bc.Frame(1, bc.A_IDENTITY, 1, identity))
    err = bytes([5]) + bytes([len(b"enter the PIN on the board first")]) + b"enter the PIN on the board first"
    info = det("admin key info", 87)
    signed_cbor = det("admin response", 4800)
    hexify = lambda d: {k: (h(x) if isinstance(x, bytes) else x) for k, x in d.items()}  # noqa: E731
    v["answers"] = {
        "status": {"payload": h(status), "parsed": hexify(st)},
        "identity": {"payload": h(identity), "parsed": hexify(idn)},
        "error": {"payload": h(err), "code": 5, "codeName": bc.CODES[5], "text": "enter the PIN on the board first"},
        "adminInfo": {"payload": h(struct.pack(">H", len(info)) + info), "cbor": h(info)},
        "adminSigned": {"payload": h(struct.pack(">H", len(signed_cbor)) + signed_cbor), "cbor": h(signed_cbor)},
    }
    v["move"] = {
        "requests": moves,
        "status": {"payload": h(status6), "parsed": hexify(st6)},
        "statusNone": {"payload": h(nothing6), "parsed": hexify(st6n)},
    }

    # --- a noisy stream ---
    signed = struct.pack(">H", len(signed_cbor)) + signed_cbor
    good1 = bc.encode(bc.EV_BOOTED, 0, status)
    good2 = bc.encode(bc.A_ADMIN_SIGNED, 40, signed)
    good3 = bc.encode(bc.A_DONE, 41)
    bad = bytearray(bc.encode(bc.A_ADMIN_INFO, 42, struct.pack(">H", len(info)) + info))
    bad[20] ^= 1  # a damaged payload byte: the CRC-32 fails
    badhead = bytearray(bc.encode(bc.A_DONE, 43))
    badhead[11] ^= 0xFF  # a damaged header CRC
    inner = bc.encode(bc.A_DONE, 44)
    outer = bytearray(bc.encode(bc.ADMIN_SIGN, 45, bytes(40)))
    outer[bc.HEADER + 2:bc.HEADER + 2 + len(inner)] = inner  # a whole frame inside a damaged one
    boot = (b"ets Jun  8 2016 00:22:57\r\n\r\nrst:0x1 (POWERON_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)\r\n"
            b"configsip: 0, SPIWP:0xee\r\nload:0x3fff0030,len:7104\r\nentry 0x40080400\r\n\xa5W")
    stream = boot + good1 + bytes(bad) + b"I (31) boot: ESP-IDF\r\n" + bytes(badhead) + good2 + bytes(outer) + good3
    # cut where the reader must wait for more
    cuts = [len(boot) - 1, len(boot) + 5, len(boot) + len(good1) + 30, len(stream) - 3]
    d = bc.Deframer()
    found = []
    last = 0
    for c in cuts + [len(stream)]:
        d.push(stream[last:c])
        last = c
        while (f := d.next()) is not None:
            found.append({"type": f.ty, "id": f.id, "payload": h(f.payload)})
    v["stream"] = {"bytes": h(stream), "chunks": cuts, "frames": found, "noise": h(bytes(d.noise)),
                   "held": len(d.buf)}

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        json.dump(v, f, indent=1)
        f.write("\n")
    print(f"wrote {OUT}: {len(frames)} frames, {len(requests)} requests, {len(found)} frames from the stream")


if __name__ == "__main__":
    main()
