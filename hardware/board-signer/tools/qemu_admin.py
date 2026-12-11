#!/usr/bin/env python3
"""The admin device in QEMU, driven over its serial port by the Python client (board_client.py):
a setup with 12 words, its home and menu; an erase; a recovery from the fixed words of logic/tests/vectors/admin.json
(written from the core's admin module), whose key, owner and ADMIN_INFO must be the vectors'; an admin operation
confirmed on the board, whose response must be the vectors' byte for byte (the phone's answer for the same request);
QEMU killed and started again from the same flash image: another operation under the same number refused, the same
one signed again with the same bytes, the next number signed. Then the board as another owner's admin key
(ADMIN_NEW_KEY): the recovered board, which has signed for its own owner, refuses it; erased and set up with new words,
it signs the update of the vectors' owner's admin key to its own key, as the new key; QEMU killed and started again:
it unlocks as before, reports the adoption, refuses its setup owner and signs the adopted owner's next number. Its two
answers go to OUT_DIR/new-key.json, for app/test/board-new-key.test.ts (QEMU_NEW_KEY=), which joins the first with the
current admin key's half and sends both to AdminOwner on a local chain. Then the move to new words the board makes
(ADMIN_NEW_WORDS): the adopted owner's number 3, its pages, 12 new words shown and checked, both halves signed;
QEMU killed and started again: STATUS reports the pending move, other requests are refused, the same request gives
the same bytes; ADMIN_FINISH confirmed on the board: the board signs the next number with the new words' key, also
after another restart. Its answers go to OUT_DIR/move.json.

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
from frame_vectors import admin_new_key_cbor, admin_new_words_cbor  # noqa: E402
from qemu_flows import PIN, Qemu, confirm, key_line, op, pin_keys, recover, setup  # noqa: E402

LEVEL = 6

VECTORS = os.path.join(os.path.dirname(HERE), "logic", "tests", "vectors", "admin.json")


def sign(b, cbor: bytes, timeout=120):
    rid = b.admin_sign(cbor)
    pages, s = confirm(b, rid)
    resp = b.parse_admin_signed(b.wait(rid, timeout))
    return pages, resp


def new_key(b, cbor: bytes, timeout=120):
    """ADMIN_NEW_KEY for an update as the new key, confirmed on the board: (pages, the board's half)"""
    rid = b.admin_new_key(cbor)
    pages, s = confirm(b, rid)
    resp = b.parse_admin_signed(b.wait(rid, timeout))
    b.press("R")
    return pages, resp


def refused_new_key(b, cbor: bytes):
    try:
        b.wait(b.admin_new_key(cbor), 60)
        raise AssertionError("signed as the new key")
    except BoardError as err:
        b.press("R")
        return err


def move_words(b, cbor: bytes, app_random: bytes):
    """ADMIN_NEW_WORDS: the operation's pages, the new words, their check, "Sign it?" held. (pages, words, rid)"""
    rid = b.admin_new_words(cbor, app_random)
    s = b.screen()
    pages = [s]
    while not s[1].strip().startswith("1."):
        s = b.press("R")
        pages.append(s)
    pages.pop()
    words = []
    while s[0].startswith("New words"):
        words += [line.split()[1] for line in s[1:5]]
        s = b.press("R")
    assert s[0] == "All written?" and len(words) == 12, (s, words)
    s = b.press("B")
    for _ in range(3):
        pos = int(s[0].split()[1].rstrip("?"))
        choices = [line[2:] for line in s[1:5]]
        s = b.press("R" * choices.index(words[pos - 1]) + "B")
    assert s[0].startswith("Sign it?") and s[-1].endswith("hold both: sign"), s
    pages.append(s)
    b.press("B")
    return pages, words, rid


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
    assert st["protocol"] == LEVEL, st
    key_line("booted:", st["version"], "level", st["protocol"], "state", st["state"])
    words, ident, s = setup(q, os.urandom(32))
    assert len(words) == 12
    info = q.board.admin_info()
    assert ident["key"].hex() in info.hex() and ident["owner"].hex() in info.hex(), "ADMIN_INFO names them"
    st = q.board.status()
    assert st["admin"] and st["key"] == ident["key"] and st["owner"] == ident["owner"], st
    key_line("setup: 12 words shown, 3 checked; admin key", ident["key"].hex()[:16] + "...",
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
    rident, s = recover(q, v["words"].split())
    assert rident["key"].hex() == v["adminKey"] and rident["owner"].hex() == v["owner"], rident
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

    # --- the board as another owner's admin key: ADMIN_NEW_KEY ---
    # the current admin key is the vectors' (in the browser, in the app's test); its owner gets the board's key
    owner = bytes.fromhex(v["owner"])
    q = Qemu(flash, out, "4-new-key")
    q.board.wait_booted(120)
    s = q.board.press(pin_keys(PIN))
    assert s[0] == "Winterlock", s
    # this board has signed for its own owner (the vectors' words): never another's admin key
    err = refused_new_key(q.board, admin_new_key_cbor(bytes([0xC4]) * 20, 1, False))
    assert "signed for its own owner" in str(err), err
    key_line("a board that signed for its own owner, asked to become another's admin key:", err)
    # erased, and set up with new words
    s = q.board.press("RRB")
    assert s[0] == "Erase board?", s
    s = q.board.press("B")
    assert s[0] == "Erased", s
    q.board.press("R")
    words, ident, s = setup(q, os.urandom(32))
    s = q.board.press("RR")
    assert s[0] == "Winterlock", s
    assert ident["owner"] != owner
    t1 = time.time()
    pages, half = new_key(q.board, admin_new_key_cbor(owner, 1, False))
    titles = [p[0].split(" [")[0].split("  ")[0].strip() for p in pages]
    assert [t.startswith(w) for t, w in zip(titles, ("New admin key", "This board", "Slots stay", "Sign it?"))] == [True] * 4 \
        and len(pages) == 4, pages
    key_line(f"ADMIN_NEW_KEY for the vectors' owner, number 1: {len(pages)} pages, signed in {time.time() - t1:.0f} s")
    for p in pages:
        key_line("  page:", " | ".join(x.strip() for x in p))
    st = q.board.status()
    assert st["protocol"] == LEVEL and st["adopted"] and st["adopted_owner"] == owner and st["adopted_number"] == 1, st
    assert st["owner"] == ident["owner"] and st["stateless_signatures"] == 1, st
    key_line("STATUS: adopted owner", owner.hex(), "number 1; its own owner field stays", ident["owner"].hex())
    q.kill()

    # --- a restart: it unlocks as before, and serves the adopted owner only ---
    q = Qemu(flash, out, "5-adopted")
    st = q.board.wait_booted(120)
    assert st["adopted"] and st["adopted_owner"] == owner, st
    s = q.board.press(pin_keys(PIN))
    assert s[0] == "Winterlock", s
    try:
        q.board.wait(q.board.admin_sign(op(ident["owner"], 1, 0x44)), 60)
        raise AssertionError("signed for its setup owner")
    except BoardError as err:
        assert "another owner" in str(err), err
        q.board.press("R")
        key_line("after a restart: unlocked as before; its setup owner's request:", err)
    _, nxt = sign(q.board, op(owner, 2, 0x44))
    q.board.press("R")
    # the same adoption again, after the owner's next number: its number holds that digest, so the same half
    # again (one digest per number); as the new key under another number: refused
    _, again = new_key(q.board, admin_new_key_cbor(owner, 1, False))
    assert again == half, "the same adoption gave other bytes"
    err = refused_new_key(q.board, admin_new_key_cbor(owner, 3, False))
    assert "already became another owner's admin key" in str(err), err
    key_line("the adopted owner's number 2 (slot 1 gets a key): signed; the same adoption again: the same half;"
             " as the new key under number 3:", err)
    q.kill()

    # --- the move to new words the board makes: the adopted owner's number 3 ---
    q = Qemu(flash, out, "6-move")
    q.board.wait_booted(120)
    s = q.board.press(pin_keys(PIN))
    assert s[0] == "Winterlock", s
    # checked before any words: a number the board signed for
    try:
        q.board.wait(q.board.admin_new_words(admin_new_words_cbor(owner, 2, False), os.urandom(32)), 60)
        raise AssertionError("new words under a used number")
    except BoardError as err:
        assert "already used" in str(err), err
        q.board.press("R")
        key_line("new words under number 2:", err)
    t1 = time.time()
    move = admin_new_words_cbor(owner, 3, False)
    pages, new_words, rid = move_words(q.board, move, os.urandom(32))
    moved = q.board.parse_admin_signed(q.board.wait(rid, 600))
    s = q.board.press("R")
    assert s[0] == "Winterlock" and any("finish it" in x for x in s), s
    key_line(f"ADMIN_NEW_WORDS, the adopted owner's number 3: {len(pages)} pages, 12 new words checked, both halves signed"
             f" in {time.time() - t1:.0f} s")
    for p in pages:
        key_line("  page:", " | ".join(x.strip() for x in p))
    st = q.board.status()
    assert st["moving"] and st["moving_number"] == 3 and not st["moving_reset"], st
    new = st["moving_key"]
    assert new != ident["key"] and st["key"] == ident["key"] and new in moved and ident["key"] in moved, st
    key_line("STATUS: moving under number 3 to", new.hex()[:16] + "...; the board's key is still", ident["key"].hex()[:16] + "...")
    q.kill()

    # --- a restart while pending: the same answer again, then the finish ---
    q = Qemu(flash, out, "7-finish")
    st = q.board.wait_booted(120)
    assert st["moving"] and st["moving_key"] == new, st
    s = q.board.press(pin_keys(PIN))
    assert s[0] == "Winterlock", s
    try:
        q.board.wait(q.board.admin_sign(op(owner, 4, 0x55)), 60)
        raise AssertionError("signed while a move is pending")
    except BoardError as err:
        q.board.press("R")
        key_line("after a restart, pending; another operation:", err)
    rid = q.board.admin_new_words(move, os.urandom(32))
    confirm(q.board, rid)
    again = q.board.parse_admin_signed(q.board.wait(rid, 600))
    assert again == moved, "the same move gave other bytes"
    q.board.press("R")
    try:
        q.board.wait(q.board.admin_finish(3, ident["key"]), 60)
        raise AssertionError("finished to another key")
    except BoardError as err:
        q.board.press("R")
        key_line("the same request again: the same bytes; a finish to another key:", err)
    rid = q.board.admin_finish(3, new)
    s = q.board.screen()
    fpages = [s]
    while not s[-1].endswith("hold both: yes"):
        s = q.board.press("R")
        fpages.append(s)
    q.board.press("B")
    st = q.board.parse_status(q.board.wait(rid, 600).payload)
    s = q.board.press("R")
    assert s[0] == "Winterlock", s
    assert not st["moving"] and st["key"] == new and st["owner"] != ident["owner"], st
    assert st["adopted_owner"] == owner and st["adopted_number"] == 3, st
    for p in fpages:
        key_line("  page:", " | ".join(x.strip() for x in p))
    _, nxt4 = sign(q.board, op(owner, 4, 0x55))
    q.board.press("R")
    assert new in nxt4 and ident["key"] not in nxt4, "signed by the new words' key"
    key_line("ADMIN_FINISH confirmed: the answer is STATUS with the new key; number 4 signed by it")
    q.kill()

    # --- another restart: the same PIN unlocks the new words' key ---
    q = Qemu(flash, out, "8-moved")
    st = q.board.wait_booted(120)
    assert st["key"] == new and not st["moving"], st
    s = q.board.press(pin_keys(PIN))
    assert s[0] == "Winterlock", s
    _, again4 = sign(q.board, op(owner, 4, 0x55))
    q.board.press("R")
    assert again4 == nxt4
    key_line("after a restart: the new words' key; number 4 again: the same bytes")
    q.kill()
    with open(os.path.join(out, "move.json"), "w") as f:
        json.dump({"note": "qemu_admin.py: the board's move to new words, for the app's tests",
                   "owner": owner.hex(), "oldKey": ident["key"].hex(), "newKey": new.hex(), "words": " ".join(new_words),
                   "move": moved.hex(), "next": nxt4.hex(), "nextKey": "55" * 32}, f, indent=1)
    key_line("wrote", os.path.join(out, "move.json"))
    with open(os.path.join(out, "new-key.json"), "w") as f:
        json.dump({"note": "qemu_admin.py: the board's answers as another owner's admin key, for app/test/board-new-key.test.ts",
                   "owner": owner.hex(), "boardKey": ident["key"].hex(), "half": half.hex(), "next": nxt.hex(),
                   "nextKey": "44" * 32}, f, indent=1)
    key_line("wrote", os.path.join(out, "new-key.json"))
    key_line(f"all QEMU admin flows passed in {time.time() - t0:.0f} s")


if __name__ == "__main__":
    main()
