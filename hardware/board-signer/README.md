# Board signer

Winterlock's board: an ESP32-WROOM-32 with a 128×64 OLED and two buttons, set up as AdminOwner's admin device: it holds the 12 words of the admin key and signs each admin operation after showing it (contracts/src/safe/AdminOwner.sol; formal/owner). Up to firmware 0.2.0 it could also be a member's signer for the combined owner, with 24 words, key trees and Safe transactions (docs/notes/signer-app.md, "The board", decision 7); that code is at the tag `board-v0.2.0`, and this firmware only erases such a board ("A member's board from 0.2.0 or older"). Built and tested natively, as screen images, in QEMU, and as a virtual board in the app; the member's signer ran on a wired board (2026-11-15), **the admin device hasn't yet.**

| Path | What it is |
|---|---|
| `logic/` | `winterlock-board`: the signer without hardware, `no_std` with `alloc`, on `winterlock-core`. Button events and USB requests in, screens and answers out. Builds natively and for `xtensa-esp32-none-elf`. |
| `firmware/` | The ESP32 firmware around it: OLED, buttons, flash partition, serial link, both cores, the random number generator. |
| `wasm/` | The virtual board: `logic/` in WebAssembly for the app (`app/src/board/`), its flash in memory, its randomness from `crypto.getRandomValues`. Bindings only, as `core-wasm/` is for the core. |
| `tools/` | `board_client.py` (the protocol in Python, stdlib and pyserial), `frame_vectors.py` (the link's known answers from `board_client.py`, for the app's client and `logic/tests/frames.rs`), `qemu_flows.py` (the firmware's flows in QEMU), `qemu_admin.py` (the admin device in QEMU, against `logic/tests/vectors/admin.json`), `qemu_update.py` (a firmware update in QEMU: the storage is kept; a member's board from 0.2.0 is erased). |
| `screens/` | `contact-sheet.png`: every screen of every flow; a few screens on their own. |
| `PROTOCOL.md` | The USB link's frames and messages. |

## What it does

- **Setup** (the app sends SETUP with 32 random bytes and the role byte 1): the seed is the first 16 bytes of keccak256(abi.encode("winterlock.board.seed.v1", the board's 32 random bytes, the app's)). The board shows the 12 words, four a page, then asks for three of them at random positions, each picked from four words. A wrong pick shows the words again and asks three new ones. Then a PIN of 4 to 8 digits, twice. The key follows ERC-8499, as the app's do (decisions.md, D15): the 12 words' BIP-39 seed (PBKDF2, no passphrase) gives the root, and the root the admin key, a leanSphincs-f key (the core's `admin::admin_key`; `logic/src/keys.rs`). It is made on both cores and its 1,024 nodes of level 3 are kept in flash, so this happens once. Its owner is AdminOwner's address for it (`admin::owner_address`). The app gets the admin key and the owner address; the board shows the address in full.
- **Unlock:** the PIN at every start. Each try is written to flash before it is checked; a right PIN resets the count; the third wrong PIN in a row erases the seed and the log of operations. A start that finds three tries counted erases too. A right PIN makes the root from the seed (PBKDF2's 2,048 rounds), checks that its admin key and owner are the stored ones, and keeps it until the board restarts or is erased; the seed itself stays in flash.
- **Admin operations:** ADMIN_INFO gives what the phone's setup code carries; ADMIN_SIGN takes the phone's request bytes and answers with the phone's response bytes (PROTOCOL.md, "The admin device"). The board shows the owner (first and last 8 hex digits), the operation's number and what it does, with the check code for a slot's new key; once confirmed it records the number and digest in flash, reads them back, and signs on both cores. It signs the same operation again and refuses another under a number it has used, so the admin key signs one operation per number (formal/owner's assumption `Sound`), as far as this board's record goes: a recovered board, or another device with the same words, starts without it.
- **Moving to new words it makes** (ADMIN_NEW_WORDS, ADMIN_FINISH, ADMIN_ABANDON, level 6): for the update of the owner's admin key to new words, the board shows the operation, makes 12 new words from its randomness and the app's, shows them and asks three back, then makes their key (about a minute and a half) and records it with the seed; confirmed, it records the move and signs the update twice, with the admin key and with the new words. Until the app finishes the move (the update applied on a chain) or abandons it (the number used for another operation), each confirmed on the board, the board signs nothing else; finished, it signs with the new words and unlocks into them with the same PIN. It keeps every seed until it is erased, readable without a PIN: erase a board before it leaves your hands, and once the admin key has moved off it and the move has applied (PROTOCOL.md, "The move to new words").
- **Becoming another owner's admin key** (ADMIN_NEW_KEY, level 4): the board signs the update of an owner's admin key to its own key, as the new key; the current admin key signs the other half, and the core joins them into AdminOwner's `update` call. Every record in the board's log is for one owner, for the life of its setup: so the board takes this only with an empty log and once, records the adopted owner before the number and the signature, and from then on serves that owner only and refuses the one its key makes. STATUS reports the adoption; the unlock still checks the owner the key makes; an erase clears it (PROTOCOL.md, "One owner per log").
- **Recovery:** the 12 words letter by letter, the checksum checked, a PIN; its list of signed operations starts empty. **Erase:** from the menu, with a confirmation.
- **An earlier AdminOwner:** AdminOwner isn't final (core `admin::OWNER_CODE`): when its bytes move, an admin device's owner moves too, and once the PIN is in the board shows "Older firmware" ("Set up for an earlier AdminOwner: another owner. It signs nothing."); erased and recovered from its 12 words it gets the new owner.

### A member's board from 0.2.0 or older

A board that firmware 0.2.0 or older set up as a member's signer (24 words; its SEED record is 32 bytes where an admin device's is 16) keeps its storage under this firmware, but signs nothing. From its start, before any PIN, it shows "Earlier setup" ("Set up as a member, for an earlier owner. It signs nothing.", "hold both: erase"); STATUS reports damaged storage with the member key and owner it holds; every request but STATUS and CANCEL gets ERROR 13 with that reason, and the member's requests are unknown types. Holding both buttons asks ("Deletes the seed and the key log. Keep the 24 words if a Safe still needs them."), then erases; three wrong PINs the older firmware counted erase it at the next start too. Erased, it takes a setup as an admin device. Keep the 24 words if a Safe still needs that owner: firmware 0.2.0 (the tag `board-v0.2.0`) still signs with them.

**Buttons:** left is back or no, right is next or yes, both held for 1 s confirm. For the PIN, left and right step through 0–9, delete and done; both takes the one shown. For a word, they step through the letters that continue some word of the list; four letters (fewer for some) pick a word.

## Wiring

| Part | ESP32 pin |
|---|---|
| OLED SDA / SCK | GPIO21 / GPIO22 (I2C at 0x3C, or 0x3D), VCC to 3V3, GND to GND |
| Left button | GPIO32 |
| Right button | GPIO33 |

Push buttons go to GND (the default build: active low, internal pull-ups). Touch modules (high while touched) need `--features touch-buttons` (active high, pull-downs). Nothing counts until both buttons have been seen released, so a button held at start, a stuck one, or a pin that reads pressed never confirms anything. BOOT (GPIO0) isn't used.

## On the board, first

1. **Wire it** as above.
2. **The bring-up image** (`firmware/src/bringup.rs`). It holds no key, signs nothing and writes no flash.
   ```sh
   espflash write-bin 0x0 winterlock-bringup.bin
   espflash monitor                      # 115200 baud, or any serial terminal
   ```
   - **At start, it prints:**
     - the OLED's address
     - each button's level, which tells push buttons (high while idle) from touch modules (low while idle), and so which signer build to flash
     - DPORT's clock and reset bits for I2S0 and I2C0, and I2S0's registers: after `esp_hal::init`, after esp-hal's `TrngSource::new`, and after the signer's fix (see "Randomness")
   - **Then:**
     - press each button and BOOT: the screen counts the presses and the port prints them
     - type a line and press Enter: it comes back on the port and shows on the screen
     - close and reopen the port: if the uptime starts over, opening the port resets the board
3. **The signer, with diagnostics on the port:** `winterlock-board-push.bin` for push buttons or `winterlock-board-touch.bin` for touch modules (`--features log`, plus `touch-buttons`), written the same way at 0x0. Its storage starts blank.
4. **The app with a board:**
   ```sh
   git checkout board-app && cd app && npm ci && npm run wasm && npm run dev
   ```
   Open http://localhost:5173 in an up-to-date Chrome, Edge or Brave (not the Snap Store's Firefox, which sees no serial ports), choose "Use a board", then "Connect a board by USB".

To build the images:
```sh
cargo build --release --bin winterlock-bringup --features log
cargo build --release --bin winterlock-board --features log            # or log,touch-buttons
espflash save-image --chip esp32 --merge --flash-size 4mb --partition-table partitions.csv \
  --partition-table-offset 0x8000 --skip-padding target/xtensa-esp32-none-elf/release/<bin> <image>.bin
```

Checked in QEMU only, which has no OLED and doesn't model the pins or DPORT's registers (they read 0):
- The bring-up image prints its report and echoes a typed line.
- The signer's diagnostics build answers STATUS (blank, no test hooks).

## Updating the firmware

Write the newer image the way the first one was written, at 0x0: `espflash write-bin 0x0 <image>.bin`. The image holds the bootloader, the partition table and the app, and ends far below the `signer` partition (0x110000), so the seed, the PIN's check value and the log of signed operations stay as they are. The board starts locked and asks for its PIN. The app's Board screen shows the firmware's version.

- **Checked in QEMU** (`tools/qemu_update.py`, 2026-12-09, from 0.2.0 to this firmware): an admin device set up and used with 0.2.0, then this image written below 0x110000. It started locked, took the same PIN, reported the new level and the same owner and count of operations; the operation it had signed got the same bytes again, another under that number was refused, and the next number signed. With `--member`, a board set up on 0.2.0 as a member's signer (24 words) showed "Earlier setup" at once, reported damaged storage with its member key and owner, refused ADMIN_INFO and the member's requests, erased on the board, and then took a setup as an admin device. (2026-11-16, the same script on the member's signer: 0.1.0 to 0.1.1 and to 0.1.2 kept the trees and the key log.)
- **Not checked on the chip.** A board that ever came up blank after an update is recovered with its 12 words, as after any recovery; its list of signed operations starts empty.
- **0.1.1 to 0.1.8** (2026-11-16 to 2026-12-08) were the member's signer. 0.1.3, 0.1.4, 0.1.5, 0.1.6, 0.1.7 and 0.1.8 each moved the member key or its owner (ERC-8499's key types, the owner of 2026-12-05, a leanSphincs-f member key and the combined owner, WotsVerifierD6 and its v3, LeanSphincsFVerifier), and a board updated over an older one showed "Older firmware" after the PIN until it was erased and recovered. This file at the tag `board-v0.2.0` describes each.
- **0.2.0** (2026-12-08) added the admin device of AdminOwner: SETUP's and RECOVER's role byte, ADMIN_INFO, ADMIN_SIGN, the ADMIN record, and level 2 in STATUS (PROTOCOL.md). A member's board worked as in 0.1.8.
- **0.4.0** (level 5): for AdminOwner's second version (`0xE84aFA7209adE375D34b3BC64c03158Cf3e71eA8`). A slot's operation names the key it expects in the slot, and the board shows it before the new key: "Slot s: empty now" (if not, nothing changes), "Slot s: REPLACES" or "Slot s: REMOVES" with that key's check code, "Old key verifier" for an unusual one; an operation that expects the slot empty and empties it says it only uses up its number. A set without the expected key (an app before it) is refused. The update to another admin key asks whether that key's 12 words are kept. A board set up for an owner of the first version no longer signs for it after the update: erase it and set it up again with new words.
- **0.5.0** (2026-12-11, level 6): the board moves its admin key to new words it makes. ADMIN_NEW_WORDS shows 12 new words, checks three of them, and signs the move with the current key and the new words' key; ADMIN_FINISH, on the app's word that a chain applied the move, makes the new words the board's key; ADMIN_ABANDON, once the move's number went to another operation, keeps the old key. While the move is pending the board signs nothing else, and the same request gives the same answer again. STATUS adds the pending move (number, key, reset), which extension 0.3.0 doesn't read: use a later extension. The board keeps every seed until it is erased ("Storage").
- **0.5.1** (2026-12-11, level 6): text only. A board that has signed for its own owner, or already became another owner's admin key, refuses to become an owner's admin key with words that no longer advise erasing it or making new words: that is wrong when the app is relearning an owner on a board recovered from words the admin key had moved to (new words would be another key). The screen says "Don't erase it yet: follow the app."; the app checks the words' own owner before anything is erased. The rules and the storage are 0.5.0's.
- **0.3.0** (2026-12-09, level 4): admin devices only. Level 4 adds ADMIN_NEW_KEY, the ADOPT record and the adopted owner at STATUS's end (an app before it doesn't read that STATUS). The member's messages, screens, key trees, transaction pages and gas key are removed; a member's board from 0.2.0 or older shows "Earlier setup" and only erases ("A member's board from 0.2.0 or older"). **An update from 0.2.0 keeps an admin device's storage and owner.** An erase cut short after its first sector is finished at the next start, so nothing of the earlier log stays in the flash (#19). The update pages say what a reset does to the slots.

## Storage

The partition table (`firmware/partitions.csv`, checked by `build.rs` against the 4 MB flash):

| Partition | Offset | Size |
|---|---|---|
| bootloader, partition table | 0x1000, 0x8000 | |
| factory app | 0x10000 | 1 MB (the release app is 248,672 bytes, 24%) |
| `signer` (data, subtype undefined) | 0x110000 | 3,080,192 bytes, to the end of the 4 MB flash |

The firmware reads the table it booted with and refuses to start if `signer` isn't where the build expects.

**The partition is an append-only log of records** (`logic/src/store/`): the seed, the admin key with its kept nodes, the PIN's salt and check value, READY; then PIN tries and admin operations, at most one adoption of another owner, before any operation, and for each move to new words the board makes, the new words (PENDING: their seed, key and 16 KB of kept nodes), the move (MOVE) and its finish (SWITCH) or abandonment (ABANDON). Records are never changed in place, so a power cut can only damage the one being written. Each record's 8-byte header holds a value and its complement, written on its own before the rest: programming NOR flash only clears bits, so a torn header can't come out valid, and a valid header gives the exact length to skip a torn body. A CRC-32 covers each record. The whole partition is erased only to wipe the board, starting with the sector that holds the seed, after a WIPE record. At start, anything but a complete setup (FORMAT, SEED, KEY, PIN, READY, one after the other) means a setup or an erase that didn't finish, and the board erases itself. A member's board from 0.2.0 or older has the same five records (its SEED 32 bytes, its member key in KEY's place) and then its trees, certificates and key uses (records 0x20 to 0x22), which this firmware skips.

| Record | Bytes |
|---|---|
| a complete setup | 16,592 |
| an admin operation (number, digest) | 52 |
| another owner adopted (owner, number; once) | 40 |
| a PIN try, a right PIN | 12 each |
| new words the board made (PENDING: seed, key, kept nodes) | 16,444 |
| a move to them (MOVE: number, digest, key) | 84 |
| its switch (SWITCH: the new key's own owner), or its abandonment (ABANDON) | 32, or 12 |

So the partition holds about 58,000 admin operations, or about 180 moves to new words (each new words' record holds their key's 16 KB of nodes, as the setup does). When it is full the board says so and signs nothing new. The last 8 KB are kept for PIN tries (341 unlocks) and the WIPE record, so a full board still unlocks and erases; erasing and recovering starts it afresh.

**An erase** writes a WIPE record, then erases the partition sector by sector, starting with the seed's. A start that finds a WIPE record finishes the erase. A start that finds the first header blank but anything else in the partition finishes it too: a power cut after the first sector leaves the WIPE record where the scan doesn't reach it, and formatting over the rest would have left the earlier log's owner, PIN check value and operations in the flash (#19).

**Why a log of its own, not `sequential-storage`:** the board's records are appended and never updated, so it needs no map or garbage collection; `sequential-storage` is async-only today and would need an executor; and with its own format, the rules a power cut must not break fit in one file and are tested at every write.

## Randomness

The seed and the PIN's salt come from the ESP32's random number generator with the SAR ADC as its entropy source, as ESP-IDF's bootloader does (`bootloader_random_enable`), with the radio off. The note asked for the radio on; the ADC source is the other source Espressif names as making the generator truly random, and it needs no radio stack. esp-hal 1.2.2's ESP32 version of that setup enables the I2C0 clock (DPORT bit 7) where ESP-IDF enables I2S0's (bit 4), and I2S0 is what carries the ADC readings, so the firmware enables I2S0 and repeats its setup (`firmware/src/hw.rs`). Every random byte goes through a keccak pool fed with generator words and the cycle counter. The seed is also hashed with the app's 32 random bytes.

**Not verifiable before the board:** QEMU's generator isn't the chip's, and it doesn't keep DPORT's clock bit (the test build reports "I2S0 clock OFF" in QEMU). On the board, the start-up line should read "on".

## Building and testing

```sh
# the logic, natively
cd hardware/board-signer/logic
cargo test                                   # flows, the admin device, power cuts, the vectors, units
cargo test --features test-hooks             # the same with the test hooks
cargo run --release --example screens        # every screen as a PNG, in ../screens/all

# the firmware (espup's Xtensa toolchain: . ~/export-esp.sh)
cd ../firmware
./check-release.sh                           # builds both images and proves the release one has no test hooks
./build-release.sh [commit] [out]            # the images to publish, reproducibly (below)
cargo build --release --features test-hooks  # the QEMU build

# QEMU and the Python client (the signer's virtualenv, for the word list; QEMU=<qemu-system-xtensa>)
python -I ../tools/qemu_flows.py target/images/winterlock-board-test-qemu.bin target/images/winterlock-board-qemu.bin
python -I ../tools/qemu_admin.py target/images/winterlock-board-test-qemu.bin [OUT_DIR]            # against the core's vectors; writes OUT_DIR/new-key.json and move.json
python -I ../tools/qemu_update.py <a 0.2.0 test image> target/images/winterlock-board-test-qemu.bin [--member]   # an update keeps the storage
```

**An admin key moved to the board, on a chain** (issue #12): in `app/`, after `npm run wasm`, `QEMU_NEW_KEY=<OUT_DIR>/new-key.json npx --no-install vitest run test/board-new-key.test.ts` joins the browser's half of the update with the new key's (the virtual board's ADMIN_NEW_KEY, a second admin key in the browser, and with `QEMU_NEW_KEY` the firmware's in QEMU) and, with anvil, sends each to AdminOwner on a local chain: the update is taken, the admin key is the new one, the new key's next operation is taken, the old key's isn't. Without `QEMU_NEW_KEY` it runs the other two; it is part of the app's `npm test`.

The vectors: `python3 -I hardware/board-signer/tools/frame_vectors.py` writes `logic/tests/vectors/frames.json` (the frames, the request payloads with the role byte and an admin request, the answers); `UPDATE_VECTORS=1 cargo test --release --test admin` writes `logic/tests/vectors/admin.json` from the core's admin module (the admin device's key, owner and responses for fixed 12 words), which moves whenever AdminOwner's bytes do.

**The virtual board** is built with the app's WebAssembly (`cd app && npm run wasm`, which runs `cargo build --release --target wasm32-unknown-unknown` in `wasm/` and wasm-bindgen 0.2.130); the app's tests run it (app/README.md, "Test").

**Images.** espflash 4.7.0 needs `--partition-table-offset 0x8000` with a custom table, or it leaves the table out of a merged image:

```sh
espflash save-image --chip esp32 --merge --flash-size 4mb --partition-table partitions.csv \
  --partition-table-offset 0x8000 --skip-padding <elf> winterlock-board.bin      # to flash at 0x0
espflash flash --chip esp32 --partition-table partitions.csv <elf>              # or cargo run --release
```

**Published images** come from `firmware/build-release.sh [commit] [out]`: the push-button and the touch-module image of a commit, and their SHA256SUMS, the same bytes in any folder and under any user (checked for 0.2.0 in two checkouts, with the cargo and rustup homes in two places). The script says what it fixes: it builds from a `git archive` of the commit in one fixed folder, remaps the cargo and rustup homes and that folder in paths, makes the image from the ELF without its debug sections, and sets `SOURCE_DATE_EPOCH` to the commit's time for the build date in the image's descriptor. The images' code is the same as `check-release.sh`'s; only the descriptor (build time, the ELF's hash) and the image's own hash differ. The tools are part of the recipe: espup 0.19.0's toolchain 1.97.0.0 with crosstool-NG 16.1.0_20260609, and espflash 4.7.0. winterlock.eth's `board/` page writes them from the browser (`board/release.json` names their SHA-256s, and `build-site.sh` checks them).

QEMU needs the image padded to 4 MB (without `--skip-padding`): `qemu-system-xtensa -nographic -machine esp32 -drive file=IMAGE,if=mtd,format=raw -serial tcp:127.0.0.1:5555,server=on,wait=on`. QEMU writes the guest's flash writes back to the image file, so a board can be restarted from it.

**The test hooks** (`--features test-hooks`): simulated buttons and the screen's text over the link, a memory report, a stop after a given flash write, and each screen printed on the serial port. The release image is built with `--features release-image`, which refuses to build with the test hooks; `check-release.sh` also checks that the test build's marker string is in its ELF and not in the release ELF or images, and that the serial diagnostics (esp-println, esp-backtrace) aren't among the release build's dependencies. In QEMU the release image answers a simulated button with "unknown type" and sends nothing but frames.

## What was verified, and how (2026-12-09, the admin device)

- **Native** (`cargo test`): 34 tests, 33 with the test hooks (one checks their absence):
  - the flows through the buttons and the messages: setup, unlock, wrong PINs, recovery and its checksum, the check of the words, erase, the requests a board refuses, both cores; the admin key and owner are the core's for the words shown
  - the admin device: the core's vectors (`admin.json`) byte for byte, each operation's pages, one operation per number across restarts, an earlier AdminOwner refused
  - an update as the new key: its pages, the core's bytes, the halves joined; the adopted owner's next numbers signed and the setup owner refused, across a restart that unlocks as before; refused for the board's own owner, after an operation for it, and a second time; an erase clears the adoption; a log with an adoption after an operation, or two, reads as damaged
  - a member's board as firmware 0.2.0 wrote it, with and without key trees: "Earlier setup" at once, damaged in STATUS with its key and owner, every request refused, an erase on the board and then a setup as an admin device; three counted PIN tries erase it at the next start
  - power cut at every flash write and erase, then a restart from what was left: an admin setup (74 operations), unlock and an admin operation (8 operations, 8 torn patterns each), the third wrong PIN (11, 8 each), an erase (13, 8 each), an adoption with the owner's next two numbers (12, 8 each): 426 cuts. At every cut the admin key never signs two operations under one number, no signature leaves before its number's record is durable or for another owner than the one the flash says the log is for (checked as each leaves, by opening a copy of the flash as it is then), an adopted board unlocks as before, holds no number without its adoption, refuses its setup owner, and completes the adoption when the same request comes again, and the board comes back as it was, or blank with nothing of the earlier log left in the flash; never half set up, with fewer wrong PINs, or damaged.
  - a write that doesn't stick (a bit left set, no power cut), at the number's record's header and at its body (`a_write_that_does_not_stick_signs_nothing`): the read-back catches it and nothing is signed
  - a write that fails with the power on, ignored or torn (13 patterns), at the number's record's header and at its body (`a_write_that_fails_stops_the_log_until_a_restart`): the board writes nothing more until it restarts, since the next start's scan may end the log at the header the failure left; after the restart it signs again, every number recorded since is found at the next start, and another operation under one of them is refused (`formal/keylog/Keylog/Flash.lean` proves the rule)
  - a full log still unlocks and erases
  - frames through bootloader text and damage, the Python client's frames and payloads, the debouncer, layouts
- **QEMU** (Espressif's QEMU 9.2.2, the test image):
  - `qemu_flows.py`: a setup with 12 words; a restart, an operation refused while locked, ADMIN_INFO without the PIN, the unlock; an operation signed, another under its number refused; QEMU killed after the number's record's header (the torn record is skipped and the number free) and after the whole record (it survives: another operation under it is refused, the recorded one signs); three wrong PINs erase the board (the admin key is no longer in the flash image); a recovery gives the same key and owner, and the same operation the same bytes. The release image boots, refuses a simulated button, and sends nothing but frames.
  - `qemu_admin.py`: the key, owner, ADMIN_INFO and responses of the core's vectors, byte for byte, across a restart. Then ADMIN_NEW_KEY: refused by the board that signed for its own owner; erased and set up anew, the board signs the update of the vectors' owner's admin key to its own, as the new key (its 4 pages); after a restart it unlocks as before, reports the adoption, refuses its setup owner, signs the adopted owner's number 2, and refuses the adoption again; `app/test/board-new-key.test.ts` sends both answers to AdminOwner on anvil (2026-12-09: taken). Then the move to new words (level 6, 2026-12-11): new words under a used number refused; under the adopted owner's number 3, the pages, 12 new words shown and three checked, both halves signed (the answer holds the old and the new key); STATUS reports the pending move; after a restart another operation is refused, the same request gives the same bytes, a finish to another key is refused; the finish confirmed on the board answers STATUS with the new key, which signs number 4; after another restart the board unlocks with the same PIN into the new key and gives number 4's bytes again. The answers go to `move.json`; no app test sends them to a chain yet.
  - `qemu_update.py`: from 0.2.0, an admin device and a member's board ("Updating the firmware").
- **Memory in QEMU:** heap peak 54,576 of 180,224 bytes; first core's stack 16,672 of 73,060; second core's 2,140 of 32,768.

The member's signer was verified the same way up to 0.2.0, and on a local chain (`anvil_e2e.py`); this file at the tag `board-v0.2.0` says how.

## The app's side

The app talks to the board over Web Serial, or, in development builds only, to the virtual board: this crate in WebAssembly in a worker, without the test hooks, its flash in the browser's IndexedDB (app/README.md, "With a board"). Verified:

- **The link's bytes:** the TypeScript client and this crate both match `board_client.py`'s frames, CRCs, request payloads and noisy stream (`tools/frame_vectors.py`; `app/test/board-frames.test.ts`, `logic/tests/frames.rs`).
- **The virtual board under Node** (`app/test/board.test.ts`), through the app's client: setup with 12 words, the admin key read, an operation confirmed and signed, another under its number and another owner's refused, a restart (locked; ADMIN_INFO still answers), the same operation again with the same bytes, a rejection, a cancel, a busy board, a member's requests unknown, an erase and a recovery. Every answer is read and checked by the admin crate, as the app checks a phone's; a board started from the stored flash knows every number that signed.
- **An update as the new key** (`app/test/board-new-key.test.ts`): the virtual board's half through the client's `adminNewKey`, its pages, STATUS's adoption across a restart, its setup owner refused; joined with the browser's half by core-wasm's `admin_join_update` and the admin tool's `joinUpdate`, and on anvil AdminOwner takes the update and then the board's next operation.
- **In Chromium** (`app/e2e/admin-board.spec.ts` and the extension's specs): the AdminOwner screens with the virtual board.

## On the first wired board (2026-11-15)

[`runs/2026-11-15/REPORT.md`](runs/2026-11-15/REPORT.md): an ESP32-D0WDQ6 of revision v1.0 with a CP2102, on Ubuntu, with firmware 0.1.0 as a member's signer.

- **Works:** the OLED (at 0x3C), both push buttons (each press counted once), the serial link both ways, setup through the app in Brave 1.99 (the words, the check, the PIN), and an enrolment on Sepolia (`deployAndEnroll`, 606,041 gas).
- **Signed on the board, executed on its signature alone:** two versions of one nonce with that nonce's two keys (a transfer, then a rejection proposed in Safe's web app and confirmed in the app), and a plain ETH transfer. The owner contract accepted each WOTS signature, and the Safe executed the rejection and the transfer with the board's signature as the only one.
- **The entropy source:** the bring-up image's register dump shows esp-hal 1.2.2's `TrngSource::new` turning on I2C0's clock and leaving I2S0's off, and the signer's fix turning I2S0's on and setting it up (`I2S0 CONF2` from 0x20 to 0x39).
- **Reset on connect:** most opens of the port restart the board (Linux raises DTR and RTS as the port opens, before the program sets them low). The app's client asks again after BOOTED; `board_client.py` now does too.
- **Found and fixed since:** the first confirmed transfer sent ETH to the board's own owner contract, which can't receive it, so it could never execute (the app now refuses ETH and tokens to any Winterlock owner contract, and the board to its own); the Key tree panel, refreshed from a node one block behind, offered to enrol again after an enrolment, and the second tree started one nonce past the Safe's (the app now reads no older state than its own transactions, and refuses an enrolment while the board holds an unused tree for the Safe); the test build's first start-up lines were cut off (taking UART0 empties its FIFO: the test build now waits for it first); the browsers that work are named.

## Not verified on the board yet

- the admin device on the chip at all: setup with 12 words, its operations, unlocking after a restart, three wrong PINs, recovery
- a firmware update on the chip (in QEMU it keeps the storage: "Updating the firmware"), and a member's board from 0.2.0 updated on the chip
- flash writes, erases and power cuts on the real chip (QEMU's flash model and the simulated NOR flash are what was tested)
- the times on the chip: QEMU's say nothing about them. The admin key is a leanSphincs-f key, as 0.1.5's member key was: 186.6 s on one core in `esp32-stateless-bench` (2026-12-07), about 1.5 min on both, unmeasured; a signature about 37K permutations, 3.9 s on average on one core, spread over both cores by the board, unmeasured
- the touch-button build, the release image (no diagnostics), the BOOT button in the bring-up image
- Web Serial on Windows and macOS, and in Chrome and Edge

## Files

| Path | What it is |
|---|---|
| `logic/src/board.rs` | The flows: modes, screens, buttons, requests |
| `logic/src/store/` | The record log (`log.rs`) and what the records mean (`mod.rs`): the setup, PIN tries, admin operations; a member's board read as far as its identity |
| `logic/src/proto.rs` | Frames, requests, answers |
| `logic/src/keys.rs` | The admin key derived from the seed: ERC-8499 through the core's `derive::erc8499`, as the app (decisions.md, D15) |
| `logic/src/ui.rs`, `input.rs` | Screens and the frame buffer; the buttons |
| `logic/src/sim.rs` | A NOR flash in memory that can lose power at any write |
| `wasm/src/lib.rs` | The virtual board's bindings: bytes, buttons, the screen, the flash's changed sectors |
| `logic/tests/` | Flows, the admin device, power cuts, the Python client's frames |
| `logic/examples/screens.rs` | Every screen as a PNG |
| `firmware/src/main.rs`, `hw.rs`, `dual.rs` | Start-up and the main loop; the partition, OLED, RNG and platform; the second core (from the core check) |
| `firmware/src/bringup.rs` | The bring-up image for a wired board: OLED, buttons, BOOT, serial both ways, the entropy source's registers |
| `firmware/partitions.csv`, `build.rs`, `check-release.sh` | The partition table and its check; the release check |
