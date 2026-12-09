#!/usr/bin/env python3
"""A firmware update in QEMU: a board set up as AdminOwner's admin device and used with one firmware image keeps its
seed, PIN and the log of its signed operations when a newer image is written over the bootloader and the app, as
`espflash write-bin 0x0` does (the `signer` partition, from 0x110000, isn't touched). After the update the board is
locked, unlocks with the same PIN, reports the new version and the same owner, signs the operation it signed before
with the same bytes, refuses another operation under that number, and signs the next number.

With --member, the old image is firmware 0.2.0 or older, and the board is set up on it as a member's signer (24 words,
the combined owner or before it WinterlockOwner): the newer image says at once "Earlier setup", reports damaged
storage with the member key and owner it holds, refuses every request, erases when asked, and then takes a setup as
an admin device.

Both images are test images (built with --features test-hooks, merged and padded to 4 MB).

usage: signer/.venv/bin/python -I hardware/board-signer/tools/qemu_update.py OLD_TEST_IMAGE NEW_TEST_IMAGE [OUT_DIR]
       [--member]
"""
import os
import shutil
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from board_client import SETUP, BoardError  # noqa: E402
from qemu_flows import (PIN, Qemu, check_words, key_line, op, pin_keys, read_words, refused, setup,  # noqa: E402
                        sign)
from winterlock_signer.abi import checksum  # noqa: E402

# the `signer` partition's offset (firmware/partitions.csv): an update writes below it
SIGNER = 0x110000


def main():
    member = "--member" in sys.argv[1:]
    args = [a for a in sys.argv[1:] if a != "--member"]
    old_image, new_image = args[0], args[1]
    out = args[2] if len(args) > 2 else os.path.join(os.path.dirname(new_image), "qemu-update")
    os.makedirs(out, exist_ok=True)
    flash = os.path.join(out, "flash.bin")
    shutil.copyfile(old_image, flash)
    t0 = time.time()

    # --- the old firmware: set up, and an operation signed (an admin device), or set up as a member's board ---
    q = Qemu(flash, out, "1-old")
    st = q.board.wait_booted(120)
    old_version, old_level = st["version"], st["protocol"]
    if member:
        # the old firmware's member setup: SETUP without the role byte, 24 words
        rid = q.board.send(SETUP, os.urandom(32))
        words, _ = read_words(q.board, q.board.press("R"))
        assert len(words) == 24, words
        check_words(q.board, words)
        ident = q.board.parse_identity(q.board.wait(rid, 900))
        key_line(f"old firmware {old_version!r}: set up as a member's board, 24 words; member key "
                 f"{ident['key'].hex()[:16]}..., owner {checksum(ident['owner'])}")
    else:
        words, ident, _ = setup(q, os.urandom(32))
        q.board.press("RR")
        _, before = sign(q.board, op(ident["owner"], 1, 0x11))
        key_line(f"old firmware {old_version!r}: set up as an admin device (owner {checksum(ident['owner'])}), "
                 f"operation 1 signed ({len(before)} bytes)")
    q.kill()

    # --- the update: the new image over everything below the signer partition ---
    with open(flash, "rb") as f:
        signer_before = f.read()[SIGNER:]
    with open(new_image, "rb") as f:
        new = f.read()[:SIGNER]
    with open(flash, "r+b") as f:
        f.write(new)
    with open(flash, "rb") as f:
        assert f.read()[SIGNER:] == signer_before
    key_line(f"update: {len(new)} bytes written at 0x0; the signer partition ({len(signer_before)} bytes) untouched")

    # --- the new firmware on the old storage ---
    q = Qemu(flash, out, "2-new")
    st = q.board.wait_booted(120)
    assert (st["version"], st["protocol"]) != (old_version, old_level), "the new image reports the old version"
    assert (st["key"], st["owner"]) == (ident["key"], ident["owner"]), "the same key and owner"
    if member:
        earlier_member(q, st)
        return
    assert st["state"] == "locked", st
    s = q.board.press(pin_keys(PIN))
    assert s[0] == "Winterlock", s
    assert q.board.status()["stateless_signatures"] == 1
    key_line(f"new firmware {st['version']!r}: locked, unlocked with the same PIN; the same owner, 1 operation "
             "recorded")
    # the operation signed before: the same bytes; another under its number: refused; the next number: signed
    _, again = sign(q.board, op(ident["owner"], 1, 0x11))
    assert again == before, "the number's record is kept"
    err = refused(q.board, op(ident["owner"], 1, 0x22))
    assert "already used" in str(err), err
    sign(q.board, op(ident["owner"], 2, 0x33))
    assert q.board.status()["stateless_signatures"] == 2
    key_line(f"  operation 1 signs again with the same bytes; another under number 1: {err}; number 2 signed")
    q.kill()
    key_line(f"the update kept the board's storage; {time.time() - t0:.0f} s")


def earlier_member(q, st):
    """A member's board under this firmware: it says so at once, signs nothing, erases when asked, and is then set up
    as an admin device."""
    assert st["state"] == "damaged" and not st["admin"], st
    s = q.board.screen()
    assert s[0] == "Earlier setup", s
    assert s[1:4] == ["Set up as a member,", "for an earlier owner.", "It signs nothing."], s
    key_line(f"new firmware {st['version']!r}: at once {s[0]!r}: {' '.join(s[1:4])}; the app sees damaged storage")
    try:
        q.board.admin_info()
        raise AssertionError("a member's board answered ADMIN_INFO")
    except BoardError as err:
        key_line("  ADMIN_INFO:", err)
    for t in (0x04, 0x07):  # GAS_KEY and SIGN, a member's board's requests
        try:
            q.board.wait(q.board.send(t, b""), 60)
            raise AssertionError(f"type {t:#x} answered")
        except BoardError as err:
            assert err.code == 1, err
    key_line("  a member's board's requests (GAS_KEY, SIGN): unknown type")
    s = q.board.press("R")
    assert s[0] == "Earlier setup", s
    s = q.board.press("B")
    assert s[0] == "Erase board?", s
    s = q.board.press("B")
    assert s[0] == "Erased", s
    q.board.press("R")
    assert q.board.status()["state"] == "blank"
    words, ident, _ = setup(q, os.urandom(32))
    s = q.board.press("RR")
    assert s[1] == "Admin device.", s
    key_line(f"  erased on the board; then set up as an admin device with {len(words)} words, owner "
             f"{checksum(ident['owner'])}")
    q.kill()


if __name__ == "__main__":
    main()
