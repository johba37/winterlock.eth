#!/usr/bin/env python3
"""The board signer's firmware in QEMU, driven over its serial port by the Python client (board_client.py): a setup as
AdminOwner's admin device with 12 words, a restart and unlock, an admin operation for its own owner, QEMU killed in
the middle of the number's record (twice: after the record's header, and after the whole record) and started again
from the same flash image, three wrong PINs that erase the board, and a recovery from the words. The release image is
booted too: it starts, and refuses the test hooks' message types. qemu_admin.py checks the admin key, owner and
responses against the core's vectors; this checks the flows around them.

Needs Espressif's QEMU (QEMU=...) and the test image (firmware built with --features test-hooks, merged and padded to
4 MB with the partition table); the Python signer's virtualenv for the word list.

usage: signer/.venv/bin/python -I hardware/board-signer/tools/qemu_flows.py TEST_IMAGE [RELEASE_IMAGE] [OUT_DIR]
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
sys.path.insert(0, os.path.join(ROOT, "signer"))
sys.path.insert(0, HERE)

from board_client import TEST_BUTTONS, Board, BoardError, TcpLink  # noqa: E402
from frame_vectors import admin_request_cbor  # noqa: E402
from winterlock_signer import phrase  # noqa: E402
from winterlock_signer.abi import checksum  # noqa: E402

QEMU = os.environ.get("QEMU", "qemu-system-xtensa")
PIN = [2, 0, 2, 6]
VECTORS = os.path.join(os.path.dirname(HERE), "logic", "tests", "vectors", "admin.json")


def key_line(*a):
    print("KEY", *a, flush=True)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Qemu:
    def __init__(self, image, out, name):
        self.port = free_port()
        self.serial = open(os.path.join(out, f"{name}.serial.log"), "ab")
        self.stderr = open(os.path.join(out, f"{name}.qemu.log"), "ab")
        self.proc = subprocess.Popen(
            [QEMU, "-nographic", "-machine", "esp32", "-drive", f"file={image},if=mtd,format=raw",
             "-serial", f"tcp:127.0.0.1:{self.port},server=on,wait=on", "-monitor", "none"],
            stdout=self.stderr, stderr=self.stderr)
        self.text = bytearray()
        self.board = Board(TcpLink("127.0.0.1", self.port), log=self._noise)

    def _noise(self, b):
        self.text += b
        self.serial.write(b)
        self.serial.flush()

    def wait_text(self, s, timeout=120):
        end = time.time() + timeout
        while s.encode() not in self.text:
            if time.time() > end:
                raise TimeoutError(f"no {s!r} on the serial port")
            self.board._pump(0.2)

    def kill(self):
        self.proc.kill()
        self.proc.wait()
        self.board.close()
        self.serial.close()
        self.stderr.close()


def pin_keys(digits):
    return "".join("R" * d + "B" for d in digits) + "LB"


def read_words(b: Board, s):
    """The words of a setup's pages, from the first page on; returns them and the "All written?" screen."""
    words = []
    while s[0].startswith("Your words"):
        words += [line.split()[1] for line in s[1:5]]
        s = b.press("R")
    assert s[0] == "All written?", s
    return words, s


def check_words(b: Board, words):
    """Holds both on "All written?" and picks the right word three times."""
    s = b.press("B")
    for _ in range(3):
        pos = int(s[0].split()[1].rstrip("?"))
        choices = [line[2:] for line in s[1:5]]
        s = b.press("R" * choices.index(words[pos - 1]) + "B")
    assert s[0] == "Choose a PIN", s
    return b.press("R" + pin_keys(PIN) + pin_keys(PIN))


def setup(q: Qemu, app_random: bytes):
    """A setup as the admin device: (12 words, identity, the screen after)."""
    b = q.board
    rid = b.setup(app_random)
    words, _ = read_words(b, b.press("R"))
    assert len(words) == 12, words
    s = check_words(b, words)
    return words, b.parse_identity(b.wait(rid, 600)), s


def recover(q: Qemu, words):
    b = q.board
    rid = b.recover()
    s = b.press("R")
    wl = phrase._M.wordlist
    for i, w in enumerate(words):
        assert s[0].startswith(f"Word {i + 1}"), s
        keys, typed = "", ""
        while True:
            cands = [x for x in wl if x.startswith(typed)]
            if len(cands) == 1 and typed:
                break
            letters = []
            for x in cands:
                if len(x) > len(typed) and x[len(typed)] not in letters:
                    letters.append(x[len(typed)])
            if typed == w:
                keys += "R" * len(letters) + "B"  # the prefix as a word
                break
            keys += "R" * letters.index(w[len(typed)]) + "B"
            typed += w[len(typed)]
        s = b.press(keys)
        assert s[-1].endswith("both: ok") and s[2] == w, (w, s)
        s = b.press("B")
    assert s[0] == "Choose a PIN", s
    s = b.press("R" + pin_keys(PIN) + pin_keys(PIN))
    return b.parse_identity(b.wait(rid, 600)), s


def confirm(b: Board, rid):
    """Steps through a request's pages and holds both on the last."""
    s = b.screen()
    pages = [s]
    while not s[-1].endswith("hold both: sign"):
        s = b.press("R")
        pages.append(s)
    s = b.press("B")
    return pages, s


def verifier():
    """The key verifier of the core's vectors (KeyRef::f's): the first request's slot key names it."""
    cbor = bytes.fromhex(json.load(open(VECTORS))["requests"][0]["cbor"])
    at = cbor.index(bytes([0x03, 0x54]), 25)  # the operation's 3: verifier, after the owner
    return cbor[at + 2:at + 22]


def op(owner: bytes, number: int, key: int) -> bytes:
    """Slot 1 gets the key `key` (32 times that byte) under `number`, for `owner`."""
    return admin_request_cbor(owner, number, 1, verifier(), bytes([key]) * 32)


def sign(b: Board, cbor: bytes, timeout=120):
    rid = b.admin_sign(cbor)
    pages, _ = confirm(b, rid)
    resp = b.parse_admin_signed(b.wait(rid, timeout))
    b.press("R")
    return pages, resp


def refused(b: Board, cbor: bytes):
    """The board's error for a request it must refuse before any page (another operation under a used number)."""
    try:
        b.wait(b.admin_sign(cbor), 60)
        raise AssertionError("signed")
    except BoardError as err:
        b.press("R")
        return err


def main():
    test_image = sys.argv[1]
    release_image = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] != "-" else None
    out = sys.argv[3] if len(sys.argv) > 3 else os.path.join(os.path.dirname(test_image), "qemu-run")
    os.makedirs(out, exist_ok=True)
    flash = os.path.join(out, "flash.bin")
    shutil.copyfile(test_image, flash)
    t0 = time.time()

    # --- setup ---
    q = Qemu(flash, out, "1-setup")
    st = q.board.wait_booted(120)
    key_line("booted:", st["version"], "level", st["protocol"], "state", st["state"], "test hooks", st["test_hooks"],
             f"storage {st['storage_used']}/{st['storage_size']}")
    words, ident, s = setup(q, os.urandom(32))
    info = q.board.admin_info()
    assert ident["key"].hex() in info.hex() and ident["owner"].hex() in info.hex(), "ADMIN_INFO names them"
    st = q.board.status()
    assert st["admin"] and (st["key"], st["owner"]) == (ident["key"], ident["owner"]), st
    owner_addr = checksum(ident["owner"])
    key_line("setup: 12 words shown, 3 checked; admin key", ident["key"].hex()[:16] + "...", "owner", owner_addr,
             "| screen after:", s[0])
    s = q.board.press("RR")
    assert s[0] == "Winterlock" and s[1] == "Admin device.", s
    key_line("memory after setup:", q.board.memory())
    q.kill()

    # --- a restart: locked; unlock; an operation ---
    q = Qemu(flash, out, "2-sign")
    st = q.board.wait_booted(120)
    assert st["state"] == "locked", st
    key_line("restart: state", st["state"], "owner", checksum(st["owner"]))
    try:
        q.board.wait(q.board.admin_sign(op(ident["owner"], 1, 0x11)), 60)
        raise AssertionError("a locked board signed")
    except BoardError as err:
        assert err.code == 5, err
        key_line("an operation while locked:", err)
    assert q.board.admin_info() == info, "ADMIN_INFO is public, as STATUS's key and owner: no PIN"
    s = q.board.press(pin_keys(PIN))
    assert s[0] == "Winterlock", s
    t = time.time()
    pages, r1 = sign(q.board, op(ident["owner"], 1, 0x11))
    key_line(f"operation 1: pages {[p[0] for p in pages]}; signed in {time.time() - t:.0f} s, pages included; "
             f"response {len(r1)} bytes")
    err = refused(q.board, op(ident["owner"], 1, 0x22))
    assert "already used" in str(err), err
    key_line("another operation under number 1:", err)

    # --- QEMU killed in the middle of the number's record ---
    def killed_sign(q, cbor, after_writes, name):
        q.board.stall(after_writes)
        rid = q.board.admin_sign(cbor)
        s = q.board.screen()
        while not s[-1].endswith("hold both: sign"):
            s = q.board.press("R")
        q.board.send(TEST_BUTTONS, bytes([3]))  # both: the firmware records, and stops mid-way
        q.wait_text("STALLED", 60)
        answered = any(f.id == rid for f in q.board.frames)
        q.kill()
        key_line(f"{name}: firmware stopped after flash write {after_writes} of the number's record; QEMU killed; "
                 f"response sent before the kill: {answered}")
        return answered

    for after, name in ((1, "kill after the record's header"), (2, "kill after the whole record")):
        number = 1 + after
        cbor = op(ident["owner"], number, 0x30 + after)
        before = q.board.status()["stateless_signatures"]
        assert not killed_sign(q, cbor, after, name)
        q = Qemu(flash, out, f"3-after-kill-{after}")
        st = q.board.wait_booted(120)
        q.board.press(pin_keys(PIN))
        now = q.board.status()["stateless_signatures"]
        survived = now == before + 1
        key_line(f"  restarted from the same flash: state {st['state']}, operations recorded {before} -> {now}: "
                 f"the record {'survived' if survived else 'was torn and skipped'}")
        assert survived == (after == 2), "a whole record survives, a header alone doesn't"
        # another operation under that number: signed if the record was torn, refused if it survived
        other = op(ident["owner"], number, 0x40 + after)
        if survived:
            err = refused(q.board, other)
            assert "already used" in str(err), err
            _, again = sign(q.board, cbor)
            key_line(f"  another operation under number {number}: {err}; the recorded one signs")
        else:
            _, again = sign(q.board, other)
            err = refused(q.board, cbor)
            assert "already used" in str(err), err
            key_line(f"  number {number} free again: another operation signs, then the first is refused: {err}")
    key_line("memory after signing:", q.board.memory())
    q.kill()

    # --- three wrong PINs erase the board ---
    q = Qemu(flash, out, "4-wrong-pins")
    q.board.wait_booted(120)
    for i in range(3):
        s = q.board.press(pin_keys([9, 9, 9, 9]))
        key_line(f"wrong PIN {i + 1}:", s[0], "/", " ".join(x.strip() for x in s[1:4]))
        if i < 2:
            q.board.press("R")
    st = q.board.status()
    assert st["state"] == "blank", st
    q.kill()
    image = open(flash, "rb").read()
    assert ident["key"] not in image, "the admin key is gone from the flash"
    key_line("after 3 wrong PINs: state blank; the admin key is no longer in the flash image")

    # --- recovery ---
    q = Qemu(flash, out, "5-recover")
    q.board.wait_booted(120)
    rident, s = recover(q, words)
    assert (rident["key"], rident["owner"], rident["recovered"]) == (ident["key"], ident["owner"], True), rident
    key_line("recovery: 12 words typed letter by letter; same admin key and owner", owner_addr, "| screen:", s[0])
    s = q.board.press("R")
    key_line("  then:", s[0], "/", " ".join(x.strip() for x in s[1:5]))
    q.board.press("R")
    # its log starts empty: number 1 signs again, with the same bytes as before the erase
    _, again = sign(q.board, op(ident["owner"], 1, 0x11))
    assert again == r1, "the same operation, the same response"
    key_line("  operation 1 again after the recovery: the same response, byte for byte")
    key_line("memory at the end:", q.board.memory())
    st = q.board.status()
    key_line(f"storage used: {st['storage_used']} of {st['storage_size']} bytes")
    q.kill()

    # --- the release image ---
    if release_image:
        rflash = os.path.join(out, "release-flash.bin")
        shutil.copyfile(release_image, rflash)
        q = Qemu(rflash, out, "6-release")
        st = q.board.wait_booted(120)
        try:
            q.board.press("B")
            raise AssertionError("the release image took a simulated button")
        except BoardError as err:
            key_line(f"release image: booted, version '{st['version']}', test hooks {st['test_hooks']}; "
                     f"a simulated button: {err}")
        st = q.board.status()
        text = bytes(q.text)
        q.kill()
        mark = b"Loaded app from partition at offset 0x10000"
        assert mark in text, "the bootloader's last line"
        after = text.split(mark, 1)[1].split(b"\n", 1)[1]
        assert after == b"", after[:200]
        key_line(f"release image: state {st['state']}; bytes on the serial port outside frames after the "
                 f"bootloader's last line: {len(after)}")
    key_line(f"all QEMU flows passed in {time.time() - t0:.0f} s")


if __name__ == "__main__":
    main()
