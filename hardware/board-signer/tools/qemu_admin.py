#!/usr/bin/env python3
"""The admin device (firmware 0.2.0) in QEMU, driven over its serial port by the Python client (board_client.py):
a setup with 12 words, its home and menu; an erase; a recovery from the fixed words of logic/tests/vectors/admin.json
(written from the core's admin module), whose key, owner and ADMIN_INFO must be the vectors'; an admin operation
confirmed on the board, whose response must be the vectors' byte for byte (the phone's answer for the same request);
QEMU killed and started again from the same flash image: another operation under the same number refused, the same
one signed again with the same bytes, the next number signed.

Needs Espressif's QEMU (QEMU=...) and the test image (firmware built with --features test-hooks, merged and padded to
4 MB with the partition table); runs with the Python signer's virtualenv, as qemu_flows.py does.

usage: signer/.venv/bin/python -I hardware/board-signer/tools/qemu_admin.py TEST_IMAGE [OUT_DIR]
"""
import json
import os
import shutil
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from board_client import BoardError  # noqa: E402
from qemu_flows import PIN, Qemu, confirm, key_line, pin_keys, recover  # noqa: E402

VECTORS = os.path.join(os.path.dirname(HERE), "logic", "tests", "vectors", "admin.json")


def setup_admin(q: Qemu, app_random: bytes):
    b = q.board
    rid = b.setup(app_random, admin=True)
    words = []
    s = b.press("R")
    for _ in range(3):
        assert s[0].startswith("Your words"), s
        words += [line.split()[1] for line in s[1:5]]
        s = b.press("R")
    assert s[0] == "All written?", s
    s = b.press("B")
    for _ in range(3):
        pos = int(s[0].split()[1].rstrip("?"))
        choices = [line[2:] for line in s[1:5]]
        s = b.press("R" * choices.index(words[pos - 1]) + "B")
    assert s[0] == "Choose a PIN", s
    s = b.press("R" + pin_keys(PIN) + pin_keys(PIN))
    return words, b.parse_identity(b.wait(rid, 600)), s


def sign(b, cbor: bytes, timeout=120):
    rid = b.admin_sign(cbor)
    pages, s = confirm(b, rid)
    resp = b.parse_admin_signed(b.wait(rid, timeout))
    return pages, resp


def main():
    test_image = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(test_image), "qemu-admin")
    os.makedirs(out, exist_ok=True)
    v = json.load(open(VECTORS))
    flash = os.path.join(out, "flash.bin")
    shutil.copyfile(test_image, flash)
    t0 = time.time()

    # --- a setup as the admin device: 12 words ---
    q = Qemu(flash, out, "1-setup")
    st = q.board.wait_booted(120)
    assert st["protocol"] == 2, st
    key_line("booted:", st["version"], "level", st["protocol"], "state", st["state"])
    words, ident, s = setup_admin(q, os.urandom(32))
    assert len(words) == 12
    info = q.board.admin_info()
    assert ident["member_key"].hex() in info.hex() and ident["owner"].hex() in info.hex(), "ADMIN_INFO names them"
    st = q.board.status()
    assert st["admin"] and st["member_key"] == ident["member_key"] and st["owner"] == ident["owner"], st
    key_line("setup: 12 words shown, 3 checked; admin key", ident["member_key"].hex()[:16] + "...",
             "owner", ident["owner"].hex(), "| screen:", s[0])
    s = q.board.press("RR")
    assert s[0] == "Winterlock" and s[1] == "Admin device.", s
    key_line("home:", " / ".join(x.strip() for x in s[1:4]))
    # another owner's request: refused
    other = bytes.fromhex(v["requests"][0]["cbor"])
    try:
        q.board.wait(q.board.admin_sign(other), 60)
        raise AssertionError("signed for another owner")
    except BoardError as err:
        key_line("a request for another owner:", err)
    q.board.press("R")
    # erase from the menu: Owner address, Erase this board, Back
    s = q.board.press("RRB")
    assert s[0] == "Erase board?" and s[3] == "your 12 words bring", s
    s = q.board.press("B")
    assert s[0] == "Erased", s
    q.board.press("R")
    q.kill()

    # --- recovery from the vectors' words ---
    q = Qemu(flash, out, "2-recover")
    q.board.wait_booted(120)
    t1 = time.time()
    rident, s = recover(q, v["words"].split(), admin=True)
    assert rident["member_key"].hex() == v["adminKey"] and rident["owner"].hex() == v["owner"], rident
    assert q.board.admin_info().hex() == v["info"]
    key_line(f"recovery: 12 words typed; admin key and owner are the core's ({time.time() - t1:.0f} s)")
    s = q.board.press("R")
    key_line("  then:", s[0], "/", " ".join(x.strip() for x in s[1:5]))
    q.board.press("RR")
    r0 = v["requests"][0]
    t1 = time.time()
    pages, resp = sign(q.board, bytes.fromhex(r0["cbor"]))
    assert resp.hex() == r0["response"], "the phone's response, byte for byte"
    key_line(f"operation 1 (slot 1 gets a key): {len(pages)} pages, signed in {time.time() - t1:.0f} s; "
             "the response is the core's byte for byte")
    for p in pages:
        key_line("  page:", " | ".join(x.strip() for x in p))
    q.board.press("R")
    key_line("memory:", q.board.memory())
    q.kill()

    # --- a restart: the number is still used ---
    q = Qemu(flash, out, "3-restart")
    q.board.wait_booted(120)
    s = q.board.press(pin_keys(PIN))
    assert s[0] == "Winterlock", s
    try:
        q.board.wait(q.board.admin_sign(bytes.fromhex(v["requests"][1]["cbor"])), 60)
        raise AssertionError("signed a second operation under number 1")
    except BoardError as err:
        assert "already used" in str(err), err
        key_line("after a restart, another operation under number 1:", err)
    q.board.press("R")
    _, again = sign(q.board, bytes.fromhex(r0["cbor"]))
    assert again.hex() == r0["response"]
    q.board.press("R")
    r2 = v["requests"][2]
    _, resp2 = sign(q.board, bytes.fromhex(r2["cbor"]))
    assert resp2.hex() == r2["response"]
    q.board.press("R")
    st = q.board.status()
    assert st["stateless_signatures"] == 2, st
    key_line("the same operation again: the same bytes; number 2: the core's bytes;",
             f"2 operations recorded; storage used {st['storage_used']} of {st['storage_size']}")
    q.kill()
    key_line(f"all QEMU admin flows passed in {time.time() - t0:.0f} s")


if __name__ == "__main__":
    main()
