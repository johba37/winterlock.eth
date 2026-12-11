#!/usr/bin/env python3
"""A client for the board signer's USB link (hardware/board-signer/PROTOCOL.md): framed messages over the board's
serial port, or over QEMU's serial port on TCP. Standard library only; pyserial for a real port. The board is
AdminOwner's admin device; a member's board's requests (up to firmware 0.2.0) are gone.

  python3 board_client.py --tcp 127.0.0.1:5555 status
  python3 board_client.py --serial /dev/ttyUSB0 status
  python3 board_client.py --tcp 127.0.0.1:5555 screen          (test builds only)
  python3 board_client.py --tcp 127.0.0.1:5555 press RRB       (test builds only: Right, Right, Both)

As a library: Board(TcpLink(host, port)) or Board(SerialLink(device)); see the methods below.
"""
import binascii
import socket
import struct
import sys
import time
import zlib

MAGIC = b"\xa5WLZ"
VERSION = 1
HEADER = 12
MAX_PAYLOAD = 16 * 1024

# requests (0x04 to 0x07 were a member's board's, up to firmware 0.2.0)
STATUS, SETUP, RECOVER, CANCEL, ADMIN_INFO, ADMIN_SIGN = 0x01, 0x02, 0x03, 0x08, 0x09, 0x0A
# since level 4: an update of another owner's admin key to the board's own, signed as the new key
ADMIN_NEW_KEY = 0x0B
# since level 6: the move to new words the board makes (an update to them, then its finish or abandonment)
ADMIN_NEW_WORDS, ADMIN_FINISH, ADMIN_ABANDON = 0x0C, 0x0D, 0x0E
TEST_BUTTONS, TEST_SCREEN, TEST_MEMORY, TEST_STALL = 0x70, 0x71, 0x72, 0x73
# answers and events
A_STATUS, A_IDENTITY, A_DONE, A_ADMIN_INFO, A_ADMIN_SIGNED, A_ERROR = 0x81, 0x82, 0x88, 0x89, 0x8A, 0x8F
EV_BOOTED, A_SCREEN, A_MEMORY = 0xA0, 0xF0, 0xF1

CODES = {1: "unknown type", 2: "bad payload", 3: "bad version", 4: "busy", 5: "locked", 6: "not set up",
         7: "already set up", 8: "rejected", 9: "cancelled", 10: "refused", 11: "storage", 12: "storage full",
         13: "damaged"}
STATES = {0: "blank", 1: "locked", 2: "ready", 3: "damaged"}
BUTTONS = {"L": 1, "R": 2, "B": 3}


def encode(ty: int, ident: int, payload: bytes = b"") -> bytes:
    if len(payload) > MAX_PAYLOAD:
        raise ValueError("payload too long")
    head = struct.pack(">BBHH", VERSION, ty, ident, len(payload))
    hcrc = binascii.crc_hqx(head, 0xFFFF)
    body = head + struct.pack(">H", hcrc) + payload
    return MAGIC + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)


class Frame:
    def __init__(self, version, ty, ident, payload):
        self.version, self.ty, self.id, self.payload = version, ty, ident, payload

    def __repr__(self):
        return f"Frame(type={self.ty:#04x}, id={self.id}, {len(self.payload)} bytes)"


class Deframer:
    """Frames out of a byte stream that also carries the bootloader's text and, in test builds, log lines. Whatever
    isn't a checked frame is kept in `noise`."""

    def __init__(self):
        self.buf = bytearray()
        self.noise = bytearray()

    def push(self, data: bytes):
        self.buf += data

    def _skip(self, n):
        self.noise += self.buf[:n]
        del self.buf[:n]

    def next(self):
        while True:
            i = self.buf.find(MAGIC)
            if i < 0:
                keep = next((k for k in (3, 2, 1) if self.buf.endswith(MAGIC[:k])), 0)
                self._skip(len(self.buf) - keep)
                return None
            self._skip(i)
            if len(self.buf) < HEADER:
                return None
            version, ty, ident, n, hcrc = struct.unpack(">BBHHH", self.buf[4:12])
            if binascii.crc_hqx(bytes(self.buf[4:10]), 0xFFFF) != hcrc or n > MAX_PAYLOAD:
                self._skip(1)
                continue
            if len(self.buf) < HEADER + n + 4:
                return None
            (crc,) = struct.unpack(">I", self.buf[HEADER + n:HEADER + n + 4])
            if zlib.crc32(bytes(self.buf[4:HEADER + n])) & 0xFFFFFFFF != crc:
                self._skip(1)
                continue
            f = Frame(version, ty, ident, bytes(self.buf[HEADER:HEADER + n]))
            del self.buf[:HEADER + n + 4]
            return f

    def stalled(self):
        if self.buf.startswith(MAGIC):
            self._skip(1)


class TcpLink:
    def __init__(self, host, port, connect_timeout=30):
        deadline = time.time() + connect_timeout
        while True:
            try:
                self.sock = socket.create_connection((host, port), timeout=5)
                break
            except OSError:
                if time.time() > deadline:
                    raise
                time.sleep(0.1)
        self.sock.settimeout(0.05)

    def write(self, data: bytes):
        self.sock.sendall(data)

    def read(self) -> bytes:
        try:
            d = self.sock.recv(65536)
            if d == b"":
                raise ConnectionError("the board's link closed")
            return d
        except socket.timeout:
            return b""

    def close(self):
        self.sock.close()


class SerialLink:
    def __init__(self, device, baud=115200):
        import serial  # pyserial
        # DTR and RTS low: the board's auto-reset circuit doesn't restart it or enter the bootloader
        self.port = serial.Serial(device, baud, timeout=0.05, dsrdtr=False, rtscts=False)
        self.port.dtr = False
        self.port.rts = False

    def write(self, data: bytes):
        self.port.write(data)
        self.port.flush()

    def read(self) -> bytes:
        return self.port.read(4096)

    def close(self):
        self.port.close()


class BoardError(Exception):
    def __init__(self, code, text):
        super().__init__(f"{CODES.get(code, code)}: {text}")
        self.code, self.text = code, text


def _text(b: bytes, at: int):
    n = b[at]
    return b[at + 1:at + 1 + n].decode(), at + 1 + n


class Board:
    def __init__(self, link, log=None):
        self.link = link
        self.d = Deframer()
        self.frames = []  # received and not yet taken
        self.events = []
        self.next_id = 1
        self.log = log
        self.dropped = set()  # ids of short requests asked again: their late answers are dropped

    def close(self):
        self.link.close()

    # --- the link ---

    def _pump(self, timeout):
        """Reads for up to `timeout` seconds, or until at least one frame came."""
        end = time.time() + timeout
        quiet_since = time.time()
        while True:
            data = self.link.read()
            if data:
                self.d.push(data)
                quiet_since = time.time()
            elif self.d.buf and time.time() - quiet_since > 0.5:
                self.d.stalled()
            got = False
            while (f := self.d.next()) is not None:
                if f.ty == EV_BOOTED:
                    self.events.append(f)
                elif f.id in self.dropped:
                    self.dropped.discard(f.id)
                else:
                    self.frames.append(f)
                got = True
            if self.log and self.d.noise:
                self.log(bytes(self.d.noise))
                self.d.noise.clear()
            if got or time.time() > end:
                return

    def send(self, ty: int, payload: bytes = b"") -> int:
        ident = self.next_id
        self.next_id = self.next_id % 0xFFFF + 1
        self.link.write(encode(ty, ident, payload))
        return ident

    def _take(self, idents):
        """The answer to one of `idents`, if it came (raised if it is an error)."""
        for f in self.frames:
            if f.id in idents:
                self.frames.remove(f)
                if f.ty == A_ERROR:
                    code = f.payload[0]
                    text, _ = _text(f.payload, 1)
                    raise BoardError(code, text)
                return f
        return None

    def wait(self, ident: int, timeout=60.0) -> Frame:
        end = time.time() + timeout
        while True:
            if (f := self._take((ident,))) is not None:
                return f
            left = end - time.time()
            if left <= 0:
                raise TimeoutError(f"no answer to request {ident} in {timeout} s")
            self._pump(min(left, 0.5))

    def call(self, ty, payload=b"", timeout=60.0) -> Frame:
        return self.wait(self.send(ty, payload), timeout)

    def short(self, ty, payload=b"", timeout=60.0, every=4.0) -> Frame:
        """A request that only reads, or cancels, so asking again is safe: asked again with a new id
        after `every` seconds without an answer, and at once after BOOTED, until `timeout`. Opening
        the serial port restarts most boards (their auto-reset circuit), so the first request can go
        out while the board boots and be lost (the first wired board, 2026-11-15); the app's client
        asks again too."""
        end = time.time() + timeout
        idents = []
        while True:
            idents.append(self.send(ty, payload))
            booted = len(self.events)
            again = min(end, time.time() + every)
            while True:
                if (f := self._take(idents)) is not None:
                    self.dropped.update(i for i in idents if i != f.id)
                    return f
                now = time.time()
                if now >= end:
                    self.dropped.update(idents)
                    raise TimeoutError(f"no answer to request {idents[-1]} in {timeout} s (asked {len(idents)} times)")
                if now >= again or len(self.events) > booted:
                    break
                self._pump(min(again - now, 0.5))

    def wait_booted(self, timeout=60.0):
        end = time.time() + timeout
        while not self.events:
            if time.time() > end:
                raise TimeoutError("the board didn't say it started")
            self._pump(0.5)
        return self.parse_status(self.events.pop(0).payload)

    # --- requests ---

    @staticmethod
    def parse_status(p: bytes) -> dict:
        proto = p[0]
        version, at = _text(p, 1)
        state, busy, flags = p[at], p[at + 1], p[at + 2]
        at += 3
        key, owner = p[at:at + 32], p[at + 32:at + 52]
        at += 52
        # the key trees' count: a member's board's (up to 0.2.0), always 0 on an admin device
        _trees, used, size, stateless = struct.unpack(">HIII", p[at:at + 14])
        at += 14
        # level 4: the owner the board adopted (it signed the update to its key as the new key) and that update's
        # number, zeros if none; the owner field above stays the one the board's key makes
        adopted_owner, adopted_number = bytes(20), 0
        if proto >= 4:
            adopted_owner, (adopted_number,) = p[at:at + 20], struct.unpack(">I", p[at + 20:at + 24])
            at += 24
        # level 6: a move to new words the board signed and hasn't finished or abandoned: its number, the new
        # words' key and the update's reset, zeros if none
        moving_number, moving_key, moving_reset = 0, bytes(32), False
        if proto >= 6:
            (moving_number,), moving_key, r = struct.unpack(">I", p[at:at + 4]), p[at + 4:at + 36], p[at + 36]
            assert r <= 1, "the reset is a boolean"
            moving_reset = r == 1
            at += 37
        assert at == len(p), "STATUS has other fields"
        return {"protocol": proto, "version": version, "state": STATES.get(state, state), "busy": bool(busy),
                "test_hooks": bool(flags & 1), "recovered": bool(flags & 2), "admin": bool(flags & 4), "key": key,
                "owner": owner, "storage_used": used, "storage_size": size, "stateless_signatures": stateless,
                "adopted": bool(flags & 8), "adopted_owner": adopted_owner, "adopted_number": adopted_number,
                "moving": bool(flags & 16), "moving_number": moving_number, "moving_key": moving_key,
                "moving_reset": moving_reset}

    def status(self) -> dict:
        return self.parse_status(self.short(STATUS).payload)

    def setup(self, app_random: bytes) -> int:
        """Starts a setup as AdminOwner's admin device (the role byte 1); the member goes through it on the board.
        Returns the request id: wait() for it."""
        assert len(app_random) == 32
        return self.send(SETUP, app_random + b"\x01")

    def recover(self) -> int:
        """Starts a recovery of the 12 words on the board. Returns the request id: wait() for it."""
        return self.send(RECOVER, b"\x01")

    @staticmethod
    def _sized(p: bytes) -> bytes:
        n, = struct.unpack(">H", p[:2])
        assert len(p) == 2 + n, "a length, then that many bytes"
        return p[2:]

    def admin_info(self) -> bytes:
        """The admin key's CBOR (core admin::AdminKeyInfo)"""
        return self._sized(self.short(ADMIN_INFO).payload)

    def admin_sign(self, request_cbor: bytes) -> int:
        """An admin request's CBOR (core admin::Request). Returns the request id: the member confirms on the board,
        and the answer is ADMIN_SIGNED (parse_admin_signed)"""
        return self.send(ADMIN_SIGN, struct.pack(">H", len(request_cbor)) + request_cbor)

    def admin_new_key(self, request_cbor: bytes) -> int:
        """An admin request's CBOR whose ask is an update as the new key (core admin::Ask::AsNewKey). Returns the
        request id: the member confirms on the board, and the answer is ADMIN_SIGNED (parse_admin_signed)"""
        return self.send(ADMIN_NEW_KEY, struct.pack(">H", len(request_cbor)) + request_cbor)

    def admin_new_words(self, request_cbor: bytes, app_random: bytes) -> int:
        """An admin request's CBOR whose ask is an update to new words (core admin::Ask::UpdateToNewWords), and 32
        bytes of the app's randomness. Returns the request id: the member checks the operation, writes down and
        checks the new words, and confirms; the answer is ADMIN_SIGNED with both signatures. While that move is
        pending, the same request signs it again with no new words."""
        assert len(app_random) == 32
        return self.send(ADMIN_NEW_WORDS, struct.pack(">H", len(request_cbor)) + request_cbor + app_random)

    def admin_finish(self, number: int, key: bytes) -> int:
        """Finishes the pending move under `number` to the new words' key `key`, once the chain holds it. Returns
        the request id: the member confirms on the board, and the answer is STATUS"""
        assert len(key) == 32
        return self.send(ADMIN_FINISH, struct.pack(">I", number) + key)

    def admin_abandon(self, number: int) -> int:
        """Abandons the pending move under `number`, once the chain used that number for another operation. Returns
        the request id: the member confirms on the board, and the answer is STATUS"""
        return self.send(ADMIN_ABANDON, struct.pack(">I", number))

    @staticmethod
    def parse_admin_signed(f: Frame) -> bytes:
        """The response's CBOR (core admin::Response)"""
        return Board._sized(f.payload)

    @staticmethod
    def parse_identity(f: Frame) -> dict:
        p = f.payload
        return {"key": p[:32], "owner": p[32:52], "recovered": p[52] == 1}

    def cancel(self):
        return self.short(CANCEL)

    # --- test builds only ---

    @staticmethod
    def parse_screen(p: bytes) -> list:
        n, at, out = p[0], 1, []
        for _ in range(n):
            s, at = _text(p, at)
            out.append(s)
        return out

    def press(self, events: str, timeout=600.0) -> list:
        """Presses buttons ("L", "R", "B" for both) and returns the screen's text after them."""
        lines = None
        for i in range(0, max(len(events), 1), 512):
            chunk = bytes(BUTTONS[c] for c in events[i:i + 512])
            lines = self.parse_screen(self.call(TEST_BUTTONS, chunk, timeout).payload)
        return lines

    def screen(self) -> list:
        return self.parse_screen(self.call(TEST_SCREEN).payload)

    def memory(self) -> dict:
        v = struct.unpack(">8I", self.call(TEST_MEMORY).payload)
        keys = ["heap_peak", "heap_size", "heap_now", "stack0_peak", "stack0_size", "stack1_peak", "stack1_size",
                "second_core_jobs"]
        return dict(zip(keys, v))

    def stall(self, after_writes: int):
        """The firmware stops right after its n-th flash write or erase from now (then kill QEMU)."""
        self.call(TEST_STALL, struct.pack(">I", after_writes))


def main(argv):
    import argparse
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--tcp", help="host:port of QEMU's serial port")
    g.add_argument("--serial", help="the board's serial device")
    ap.add_argument("command", choices=["status", "screen", "press", "memory"])
    ap.add_argument("args", nargs="*")
    a = ap.parse_args(argv)
    if a.tcp:
        host, port = a.tcp.rsplit(":", 1)
        link = TcpLink(host, int(port))
    else:
        link = SerialLink(a.serial)
    b = Board(link)
    if a.command == "status":
        s = b.status()
        for k, v in s.items():
            print(f"{k}: {v.hex() if isinstance(v, bytes) else v}")
    elif a.command == "screen":
        print("\n".join(b.screen()))
    elif a.command == "press":
        print("\n".join(b.press("".join(a.args))))
    elif a.command == "memory":
        print(b.memory())
    b.close()


if __name__ == "__main__":
    main(sys.argv[1:])
