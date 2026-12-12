# The board's USB link

Framed binary messages over the board's serial port: UART0 through its USB serial chip (a CP2102 on the usual ESP32-WROOM-32 boards), 115200 baud, 8N1. The app (Web Serial) or a client sends requests; the board answers each one, and announces when it starts. Code: `logic/src/proto.rs`; a Python client: `tools/board_client.py`.

## Frames

All numbers are big-endian.

| Offset | Size | Field |
|---|---|---|
| 0 | 4 | magic `A5 57 4C 5A` (`\xA5WLZ`) |
| 4 | 1 | version: 1 |
| 5 | 1 | message type |
| 6 | 2 | id: a request's own number, which its answer repeats; 0 for an event |
| 8 | 2 | payload length, at most 16,384 |
| 10 | 2 | CRC-16/CCITT-FALSE of bytes 4..10 (Python: `binascii.crc_hqx(b, 0xFFFF)`) |
| 12 | n | payload |
| 12 + n | 4 | CRC-32 of bytes 4..12+n (Python: `zlib.crc32`) |

**The same port carries other bytes.** At every start the ROM bootloader and the second-stage bootloader print text at 115200 baud, and a test build prints its screens and diagnostics. So a reader hunts for the magic, checks the header's CRC-16 and the length, waits for the rest, and checks the CRC-32. Whatever fails is skipped one byte at a time, so a frame that starts inside skipped bytes is still found. A frame that stops arriving for 300 ms (the board) or 500 ms (the client) is given up the same way. The magic's first byte, 0xA5, never occurs in the bootloader's ASCII text.

**The release image writes nothing but frames** once it runs: no logs, no panic messages (`firmware/check-release.sh`; in QEMU, 0 bytes outside frames after the bootloader's last line).

**The admin device (level 3; 4 adds ADMIN_NEW_KEY and the adopted owner in STATUS; 5 is AdminOwner's second version; 6 adds the move to new words the board makes: ADMIN_NEW_WORDS, ADMIN_FINISH, ADMIN_ABANDON and the pending move in STATUS).** The board is AdminOwner's admin device: 12 words, the admin key, admin operations only. SETUP and RECOVER take the role as a last byte, which must be 1 (admin device); without it, or with 0 (a member's signer, up to firmware 0.2.0), the board refuses: ERROR 10, "this firmware makes admin devices only: the role byte must be 1".

**A member's board from firmware 0.2.0 or older.** Up to 0.2.0 a board could also be set up as a member's signer for the combined owner or, before it, WinterlockOwner (24 words: the member key, key trees, Safe transactions, the gas key; messages 0x04 to 0x07). This firmware keeps such a board's storage as it is but doesn't sign with it: from its start, before any PIN, the board shows "Earlier setup" ("Set up as a member, for an earlier owner. It signs nothing."), STATUS reports state 3 (damaged) with the member key and owner it holds and flags bit 2 clear, every request but STATUS and CANCEL gets ERROR 13, "the board was set up as a member, for an earlier owner: it signs nothing; erase it" (SETUP and RECOVER: ERROR 7, already set up), and holding both buttons asks, then erases. Three wrong PINs counted by the older firmware still erase it at the next start. Erased, it takes a setup as an admin device. The member messages' types parse as unknown (ERROR 1).

**One request at a time.** The board works on one request until it is answered; some wait for the member on the board (setup, recovery, an admin signature). Meanwhile it answers STATUS and CANCEL, and refuses others with "busy". While it computes (the admin key: about a minute and a half; a signature: a few seconds) it doesn't read the port, and bytes sent then may be lost; the frame checks catch that.

## Requests

| Type | Name | Payload | Answer |
|---|---|---|---|
| 0x01 | STATUS | none | STATUS |
| 0x02 | SETUP | app randomness (32); the role (1): 1, admin device | IDENTITY, once the member is through setup on the board (12 words) |
| 0x03 | RECOVER | the role (1): 1, admin device | IDENTITY, once the member has entered the 12 words and a PIN |
| 0x08 | CANCEL | none | DONE; the request in progress (if any) is answered with ERROR "cancelled" first |
| 0x09 | ADMIN_INFO | none | ADMIN_INFO (no PIN needed, as STATUS's key and owner) |
| 0x0A | ADMIN_SIGN | length (2), an admin request's CBOR: the phone's `ur:winterlock-admin-request` bytes (core `admin::Request`); neither an update as the new key nor one to new words (ERROR 2) | ADMIN_SIGNED, once the member confirms (unlocked) |
| 0x0B | ADMIN_NEW_KEY (level 4) | as ADMIN_SIGN, with a request whose ask is an update as the new key (core `admin::Ask::AsNewKey`, op kind 3: `{1: 3, 5: reset}`) and nothing else (ERROR 2) | ADMIN_SIGNED, once the member confirms (unlocked): the board's half of the update, signed by its key as the new key |
| 0x0C | ADMIN_NEW_WORDS (level 6) | length (2), a request whose ask is an update to new words (core `admin::Ask::UpdateToNewWords`, op kind 2: `{1: 2, 5: reset}`) and nothing else (ERROR 2); app randomness (32) | ADMIN_SIGNED, once the member has written down and checked the new words and confirms (unlocked): the update to the new words' key, signed by the admin key and by the new words, the phone's answer for the same request and words. While that move is pending, the same request signs it again, with no new words |
| 0x0D | ADMIN_FINISH (level 6) | the pending move's number (4) and the new words' key (32) | STATUS, once the member confirms: the board signs with the new words from then on; at once if it already does |
| 0x0E | ADMIN_ABANDON (level 6) | the pending move's number (4) | STATUS, once the member confirms: the board keeps its key; at once if nothing is pending |

0x04 to 0x07 (GAS_KEY, TREES, ENROL, SIGN) were a member's board's, up to firmware 0.2.0, with their answers 0x84 to 0x87; this firmware doesn't know them (ERROR 1). Their layouts are in this file at the tag `board-v0.2.0`.

## Answers and events

| Type | Name | Payload |
|---|---|---|
| 0x81 | STATUS | level (1: 1 up to 0.1.8; 2 for 0.2.0, the admin device's messages; 3 after it, admin devices only; 4 for 0.3.0, ADMIN_NEW_KEY; 5 for 0.4.0, AdminOwner's second version; 6 for 0.5.0, the move to new words); firmware version (1-byte length, ASCII); state (1: 0 blank, 1 locked, 2 unlocked, 3 damaged); busy (1); flags (1: bit 0 test hooks, bit 1 recovered, bit 2 an admin device, bit 3 another owner adopted, bit 4 a move to new words pending); key (32) and owner address (20), zeros if blank: the admin key and the AdminOwner it makes (a member's board from 0.2.0 or older: its member key and owner, damaged); key trees (2: a member's board's, always 0 since level 3); storage used (4) and size (4); admin operations signed (4: the numbers in the board's record); level 4: the adopted owner (20) and the number of the update that adopted it (4), zeros if none; level 6: the pending move's number (4), the new words' key (32) and the update's reset (1: 0 or 1), zeros if none |
| 0x82 | IDENTITY | admin key (32), owner address (20), how (1: 0 setup, 1 recovery) |
| 0x88 | DONE | none |
| 0x89 | ADMIN_INFO | length (2), the admin key's CBOR: what the phone's setup code carries (core `admin::AdminKeyInfo`: the key, its verifier, the owner) |
| 0x8A | ADMIN_SIGNED | length (2), the response's CBOR: the phone's `ur:winterlock-admin-signature` bytes (core `admin::Response`), the same bytes for the same request and words |
| 0x8F | ERROR | code (1), text (1-byte length, ASCII: a fixed sentence) |
| 0xA0 | BOOTED (event, id 0) | as STATUS: sent once when the board starts |

The frames' version byte stays 1: the admin messages were new types, the role a new last byte, and level 3 only drops types. The level in STATUS tells an app which messages a board knows.

**Error codes:** 1 unknown type, 2 bad payload, 3 bad version, 4 busy, 5 locked (the PIN hasn't been entered since the start), 6 not set up, 7 already set up (erase first), 8 rejected (the member said no), 9 cancelled, 10 refused (the board's rules: a number used for another operation, another owner than the log's, an update as the new key the board can't take, any other request while a move to new words is pending, a finish or abandonment that isn't the pending move's; a setup or recovery without the role byte 1), 11 storage failed (nothing was signed), 12 storage full, 13 storage damaged (also a member's board from 0.2.0 or older, and an admin device whose stored owner is an earlier AdminOwner's).

### The admin device

An admin request's operation is shown on the board before the member confirms: the owner as its first and last 8 hex digits (`0x1234AbCd..eF567890`, checksummed), the operation's number, then what it does. A slot that gets a key shows the pairing check code, `phrase::check_code_text(owner, slot, key)`, the five words the app shows for the same key; an emptied slot, an update to another admin key (its first and last 8 hex digits) or to the same one, and whether the slots stay or are all emptied. A key whose verifier isn't LeanSphincsFVerifier gets a page with the verifier's address. An update to new words comes as ADMIN_NEW_WORDS (below); a board below level 6 refuses it.

**One operation per number.** Before the admin key's signature leaves, the board records the number and the operation's digest, written and read back from flash. It signs the same operation again (the same bytes), and refuses a different one under a number it has used: ERROR 10, "this number is already used for a different operation". A request for another owner than the log's (below) is refused: "this request is for another owner". The record is the board's own: a board recovered from the 12 words, or another device with the same words, starts without it.

**An update as the new key (level 4).** AdminOwner's `update` takes the current admin key's signature and the new key's of the same digest. To make the board's key some owner's admin key, the app asks the current admin key (in the browser, a phone or another board) for `Op::Update { key: the board's key, reset }` under the owner's next number, and the board for the same update as the new key: ADMIN_NEW_KEY with `AsNewKey { reset }` for that owner and number. The board shows the owner (first and last 8 hex digits) and the number; "This board becomes this owner's admin key, and signs for this owner only."; with the reset, "Every slot emptied: every device key, the browser's too, stops signing, every chain.", without it "The slots stay as they are: their device keys still sign."; and asks the member to hold both buttons. It answers with its half: the update, signed by its key alone (signer = the op's key, no second signature). The core's `admin::join_update` joins the two halves into one answer (both signatures checked), whose call is `update(verifier, key, reset, signature, newSignature)`, sent on every chain the owner is on.

**One owner per log.** Every record in the board's log of operations is for one owner, for the life of its setup: the adopted owner once the board has adopted one, else the owner its key makes (STATUS's owner field, which stays that). Every request must be for the log's owner. The board takes ADMIN_NEW_KEY only with an empty log ("this device has signed for its own owner, so it doesn't become another owner's admin key; the app says what to do next"), not for the owner its key already is the admin key of, and once per setup: after an adoption only the same request again, whose number holds that digest (the re-send after a cut before the answer, also after the owner's later numbers). It writes the adopted owner and number first, then the number's record, each read back, then the signature leaves; so at every point each record is the log's owner's, and a start after a cut finds the adoption with no number, or both. From the adoption on, STATUS reports it (flag bit 3, the owner and number): the board's key is that owner's admin key only once the update is applied on a chain, which the app reads there. The unlock checks the owner the key makes, as before, so an adoption doesn't trip it. An erase clears the adoption with the log. A board of level 3 refuses ADMIN_NEW_KEY as an unknown type.

**The move to new words (level 6).** AdminOwner's `update` to a key the board makes itself: the app sends ADMIN_NEW_WORDS with `UpdateToNewWords { reset }` for the log's owner under its next number, and 32 bytes of its randomness. The board checks the owner and that the number is unused before anything else, then shows "New admin words" (the owner, the number) and whether the slots stay or are emptied, then 12 new words from its randomness and the app's, three of them asked back as at a setup. Only then does it make their key (about a minute and a half) and record it with their seed (PENDING), and ask "Sign it?". Confirmed, it records the move (MOVE: the number, the digest, the new key) and signs the update with the admin key and with the new words: one answer, which names no chain: AdminOwner takes it on every chain where the owner has reached that number. Declined, or unplugged before MOVE, nothing is pending and the number stays free.

While a move is pending, home says so, STATUS reports it (flag bit 4, number, key, reset) and every other request gets ERROR 10, "this device is moving to new words: finish or abandon that first". The same request signs the move again, the same bytes, with no new words (an answer lost, a restart). Once the update is applied on a chain, the app sends ADMIN_FINISH with the number and the new key; the board shows "Finish the move" and "Old words stop", and the member holds both buttons. From then on (SWITCH) the board signs with the new words, unlocks with the same PIN into their key, and STATUS's key and owner are the new key's. If the chain used the number for another operation, ADMIN_ABANDON with the number: confirmed, the board keeps its key and the number stays used. A finish or abandonment that isn't the pending move's gets ERROR 10, "this device has no such move to new words"; one with nothing to do is answered with STATUS at once. The board takes the app's word for both: a wrong finish or abandonment costs the board the use of one key, never a second digest under one number: that is what `formal/device` proves of the rules; the board's use of them is tested, not proved.

The board keeps every seed until it is erased: its current one, the seed of every key it moved away from, and the seed of every set of new words it made and didn't move to; reading the flash needs no PIN. Erase a board before it leaves your hands, and once the admin key has moved off it and the move has applied (`formal/device/README.md`).

## What the board sends, and doesn't

- **Never:** the seed, the words, the admin key's kept nodes, a PIN. It sends no secret at all.
- **Nothing signed without a confirmation on its own screen:** both buttons held about a second on the last page.
- **Before an admin signature leaves:** its number's record is written and read back from flash (for an update as the new key, the adopted owner's record before it; for a move, the new words' record and then the move's). A write that fails stops the log until the next start (whose scan finds every whole record), and nothing is signed.

## Test builds only

Built with the `test-hooks` feature (for QEMU and tests), the board also takes these. The release image doesn't: its parser has no such types (ERROR 1, unknown type), and `firmware/check-release.sh` proves the code isn't in the image.

| Type | Name | Payload | Answer |
|---|---|---|---|
| 0x70 | TEST_BUTTONS | events, one byte each: 1 left, 2 right, 3 both held | 0xF0 SCREEN: the screen's text after them (count, then each line with a 1-byte length) |
| 0x71 | TEST_SCREEN | none | 0xF0 SCREEN |
| 0x72 | TEST_MEMORY | none | 0xF1 MEMORY: heap peak, heap size, heap in use, first core's stack peak and size, second core's stack peak and size, second-core jobs (4 bytes each) |
| 0x73 | TEST_STALL | n (4) | DONE; the firmware then stops right after its n-th flash write or erase, as if the power went there (QEMU is killed next); 0 turns it off |

A test build's version text ends in `WINTERLOCK-TEST-HOOKS`.
