# Board signer

Winterlock's board: an ESP32-WROOM-32 with a 128×64 OLED and two buttons that holds a member's seed and signs every enrolment and confirmation after showing it (docs/notes/signer-app.md, "The board", decision 7). Since 0.2.0 it can be set up as AdminOwner's admin device instead: 12 words, and admin operations only. This is its first version, built and tested before the hardware is wired: natively, as screen images, in QEMU, and as a virtual board in the app. **It hasn't run on a board yet.**

| Path | What it is |
|---|---|
| `logic/` | `winterlock-board`: the signer without hardware, `no_std` with `alloc`, on `winterlock-core`. Button events and USB requests in, screens and answers out. Builds natively and for `xtensa-esp32-none-elf`. |
| `firmware/` | The ESP32 firmware around it: OLED, buttons, flash partition, serial link, both cores, the random number generator. |
| `wasm/` | The virtual board: `logic/` in WebAssembly for the app (`app/src/board/`), its flash in memory, its randomness from `crypto.getRandomValues`. Bindings only, as `core-wasm/` is for the core. |
| `tools/` | `board_client.py` (the protocol in Python, stdlib and pyserial), `board_vectors.py` (the Python signer's and `lsfk`'s known answers), `lsfk.py` (`lsfk`, the upstream leanSphincs-f signer, for the member key in these tools), `frame_vectors.py` (the link's known answers from `board_client.py`, for the app's client and `logic/tests/frames.rs`), `qemu_flows.py` (the firmware in QEMU), `qemu_admin.py` (the admin device in QEMU, against `logic/tests/vectors/admin.json`), `qemu_update.py` (a firmware update in QEMU: the storage is kept), `anvil_e2e.py` (end to end on a local chain). |
| `screens/` | `contact-sheet.png`: every screen of every flow; a few screens on their own. |
| `PROTOCOL.md` | The USB link's frames and messages. |

## What it does

- **Setup** (the app sends SETUP with 32 random bytes): the seed is keccak256(abi.encode("winterlock.board.seed.v1", the board's 32 random bytes, the app's)). The board shows the 24 words, four a page, then asks for three of them at random positions, each picked from four words. A wrong pick shows the words again and asks three new ones. Then a PIN of 4 to 8 digits, twice. The keys follow ERC-8499, as the app's do (decisions.md, D15): the 24 words' BIP-39 seed (PBKDF2, no passphrase) gives the root, and the root the member key, the key trees' secrets and the gas key (`logic/src/keys.rs`). The member key is a leanSphincs-f key (since 0.1.5), the main key of the member's combined owner, device 0 (docs/notes/combined-owner.md). It is made on both cores and its 1,024 nodes of level 3 are kept in flash, so this happens once. The app gets the member key and the owner address; the board shows the address in full.
- **Unlock:** the PIN at every start. Each try is written to flash before it is checked; a right PIN resets the count; the third wrong PIN in a row erases the seed and the key log. A start that finds three tries counted erases too. A right PIN makes the root from the seed (PBKDF2's 2,048 rounds; its time on the chip is still to be measured) and keeps it until the board restarts or is erased; the seed itself stays in flash.
- **Enrol** (ENROL: chain, Safe, start): the board shows the chain, the Safe and the first nonce. On confirmation it makes a height-10 tree (1,024 keys, 512 nonces) from a fresh 32-byte salt, writes the tree (salt, root, leaves) and the certificate's record, then the member key signs the certificate on both cores and the app gets it. A new tree must start after the board's last one for that Safe.
- **Confirm a transaction** (SIGN: the fields, never a hash). Decoded on the board:
  - an ETH transfer; an ERC-20 `transfer` of a listed token (amount and symbol)
  - `approveHash` on a parent Safe with the parent's fields: the board hashes them, checks the argument, and shows the parent's transfer ("Approve", then "Nested: ...")
  - `execTransaction` on a parent Safe: the parent's transaction is in the call, and the board shows it ("Execute", then "Nested: ..."). It reads the call only in the encoding Solidity's encoder gives, with nothing after it; any other encoding is "NOT DECODED". The parent's nonce isn't in the call, so the board shows none
  - names: the code and these notes call the Safe whose transaction is approved or executed the parent Safe. The screens call it the nested Safe ("Nested: Send", "Nested Safe"), as Safe's app does, where a Safe owned by another is nested in it and the owning Safe, here the member's, is the parent
  - a cancel (an empty call from the Safe to itself)
  - anything else: target, value, function selector, "NOT DECODED", and a second confirmation
  - refund fields set (gas price, base gas, safeTxGas, gas token, receiver): shown, and a second confirmation
  - a delegate call, or a parent's: refused

  Then the key log record is written and read back, and only then is the one-time signature made and sent.
- **The gas key** to the app once unlocked. **Recovery:** the 24 words letter by letter, the checksum checked, a PIN; a recovered board has no key trees and enrols new ones before it signs. **Erase:** from the menu, with a confirmation.
- **The admin device** (since 0.2.0; SETUP or RECOVER with the role byte 1): the board holds the 12 words of AdminOwner's admin key instead (contracts/src/safe/AdminOwner.sol; formal/owner). Setup, the check of three words, the PIN and recovery are the same, with 12 words on three pages. The 16-byte seed's ERC-8499 root gives the admin key, a leanSphincs-f key made as the member key is (the core's `admin::admin_key`), and its owner is AdminOwner's address for it (`admin::owner_address`). ADMIN_INFO gives what the phone's setup code carries; ADMIN_SIGN takes the phone's request bytes and answers with the phone's response bytes (PROTOCOL.md, "The admin device"). The board shows the owner (first and last 8 hex digits), the operation's number and what it does, with the check code for a slot's new key; once confirmed it records the number and digest in flash, reads them back, and signs on both cores. It signs the same operation again and refuses another under a number it has used, so the admin key signs one operation per number (formal/owner's assumption `Sound`), as far as this board's record goes: a recovered board, or another device with the same words, starts without it. It has no key trees and no gas key, refuses the member's requests, and doesn't make new words for an update.

**The token list** has only addresses checked against the issuer's or the chain's own documentation (2026-11-10, Ethereum and Base on 2026-11-11), with symbol and decimals read on-chain: USDC on Ethereum, Arbitrum One, Base, Ethereum Sepolia and Arbitrum Sepolia (Circle's "USDC contract addresses"), WETH on Ethereum (ethereum.org's "Wrapped Ether"), Arbitrum One (Arbitrum's "Contract addresses") and Base (Base's "Base Contracts"). USDT and ARB are left out: their first-party pages didn't list the addresses.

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

Write the newer image the way the first one was written, at 0x0: `espflash write-bin 0x0 <image>.bin`. The image holds the bootloader, the partition table and the app, and ends far below the `signer` partition (0x110000), so the seed, the PIN's check value, the key trees and the key log stay as they are. The board starts locked and asks for its PIN. The app's Board screen shows the firmware's version.

- **Checked in QEMU** (`tools/qemu_update.py`, 2026-11-16, from 0.1.0 to 0.1.1 and to 0.1.2): a board set up, enrolled and used with the older image, then the newer one written below 0x110000. It started locked, took the same PIN, reported the new version, and held the same owner, tree and count of used keys; the transfer it had signed got the same key and signature again, and a new one the next key.
- **Not checked on the chip.** A board that ever came up blank after an update is recovered with its 24 words and enrols new key trees, as after any recovery.
- **0.1.1** (2026-11-16) reads `execTransaction` on a parent Safe ("What it does"). Nothing else changed.
- **0.1.2** (2026-11-16) says "Nested" on its screens where 0.1.1 said "Parent", and "nested Safe" in its refusals.
- **0.1.3** (2026-11-27) makes its keys under key types that start with `winterlock.eth/`, as ERC-8499 now requires (decisions.md, D15), so the same seed gives another member key, owner and key trees; the gas key stays. **An update from 0.1.2 or older keeps the storage but not the keys:** once the PIN is in, the board shows "Older firmware" ("Made by firmware before 0.1.3, with other keys. It signs nothing."), and the app sees damaged storage. Hold both buttons to erase it; in the app, forget the board, then add it again and recover it from its 24 words, which gives it the new owner, or set it up anew. Safes that the earlier owner joined need the new one added. Left on 0.1.2, a board keeps signing with its earlier keys.
- **0.1.4** (2026-12-05) computes its owner with the owner implementation of 2026-12-05 (decisions.md, "2026-12-05: firmware 0.1.4"), so the same member key has a new owner. **An update from 0.1.3 keeps the storage but not the owner:** once the PIN is in, the board shows "Older firmware" ("Made by firmware before 0.1.4, for another owner. It signs nothing."), as it does over 0.1.2 or older. Hold both buttons to erase it; in the app, forget the board, then add it again and recover it from its 24 words, which gives it the new owner. Safes that the earlier owner joined need the new one added.
- **0.1.5** (2026-12-06) makes the member key of leanSphincs-f (key type `winterlock.eth/leanSPHINCS-f-keccak/b13`) and computes the combined owner for it, with that key as its first main key (decisions.md, "2026-12-06: the combined owner in the app and the board"). The same seed gives another member key, owner and key trees; the gas key stays. Its certificates are 4,661 bytes: 0x01, then the 4,660-byte signature. **An update from 0.1.4 or older keeps the storage but not the keys:** once the PIN is in, the board shows "Older firmware" ("Made by firmware before 0.1.5, for another owner. It signs nothing."). Hold both buttons to erase it; in the app, forget the board, then add it again and recover it from its 24 words, which gives it the new member key and owner. Safes that the earlier owner joined need the new one added. The key takes 8 times the hashes to make (8,192 leaves instead of 1,024: 186.6 s on one core of the chip, so about 1.5 min on both), and a signature about 37K permutations (3.9 s on average on one core). Measured on 2026-12-07 with `hardware/esp32-stateless-bench`; 0.1.5's own times aren't.
- **0.1.6** (2026-12-07; ran only in tests, never released) computes the combined owner of the implementation that checks one-time signatures with WotsVerifierD6, the verifier written so that its bytecode could be proved to match a Lean specification of the scheme (decisions.md, "2026-12-07: the combined owner on WotsVerifierD6"). The same seed gives 0.1.5's member key, with another owner and so other key trees; the gas key stays. **An update from 0.1.5 or older keeps the storage but not the owner:** once the PIN is in, the board shows "Older firmware" ("Made by firmware before 0.1.6, for another owner. It signs nothing."). Hold both buttons to erase it; in the app, forget the board, then add it again and recover it from its 24 words, which gives it the new owner. Safes that the earlier owner joined need the new one added.
- **0.1.7** (2026-12-07; ran only in tests, never released) computes the combined owner on WotsVerifierD6 v3, the version of the verifier whose bytes have a machine-checked proof against its specification (`formal/wots-evm`; decisions.md, "2026-12-07: WotsVerifierD6 v3 under the combined owner"). The same seed gives the member key of 0.1.5 and 0.1.6, with another owner and so other key trees; the gas key stays. **An update from 0.1.6 or older keeps the storage but not the owner:** once the PIN is in, the board shows "Older firmware" ("Made by firmware before 0.1.7, for another owner. It signs nothing."). Hold both buttons to erase it; in the app, forget the board, then add it again and recover it from its 24 words, which gives it the new owner. Safes that the earlier owner joined need the new one added.
- **0.1.8** (2026-12-08) names LeanSphincsFVerifier as the member key's verifier, in its owner and in its certificates, instead of StatelessVerifierAdapter in front of LeanSphincsFAsm: the key verifier whose bytes have a machine-checked proof against its specification (`formal/lsf-evm`; decisions.md, "2026-12-08: LeanSphincsFVerifier, the key verifier under the combined owner"). It agrees with the earlier verifier on every signature the tests try. The owner's code holds its first main key's verifier, so the same seed gives the member key of 0.1.5 to 0.1.7, with another owner and so other key trees; the gas key stays. **An update from 0.1.7 or older keeps the storage but not the owner:** once the PIN is in, the board shows "Older firmware" ("Made by firmware before 0.1.8, for another owner. It signs nothing."). Hold both buttons to erase it; in the app, forget the board, then add it again and recover it from its 24 words, which gives it the new owner. Safes that the earlier owner joined need the new one added.

- **0.2.0** (2026-12-08) adds the admin device of AdminOwner ("What it does"): SETUP's and RECOVER's role byte, ADMIN_INFO, ADMIN_SIGN, the ADMIN record, and level 2 in STATUS (PROTOCOL.md). A member's board works as in 0.1.8, with the same keys and owner and the same frames: **an update from 0.1.8 keeps the storage and the owner.** The setup and erase screens say "your words" where they said "your 24 words". AdminOwner isn't final (core `admin::OWNER_CODE`): when its bytes move, an admin device's owner moves too, and the board shows "Older firmware" ("Set up for an earlier AdminOwner: another owner. It signs nothing."); erased and recovered from its 12 words it gets the new owner.

## Storage

The partition table (`firmware/partitions.csv`, checked by `build.rs` against the 4 MB flash):

| Partition | Offset | Size |
|---|---|---|
| bootloader, partition table | 0x1000, 0x8000 | |
| factory app | 0x10000 | 1 MB (the release app is 286,816 bytes, 27%) |
| `signer` (data, subtype undefined) | 0x110000 | 3,080,192 bytes, to the end of the 4 MB flash |

The firmware reads the table it booted with and refuses to start if `signer` isn't where the build expects.

**The partition is an append-only log of records** (`logic/src/store/`): the seed, the member key with its kept nodes, the PIN's salt and check value, READY; then PIN tries, key trees, certificate records and key uses; on an admin device, the admin key in the member key's place and admin operations instead of trees. Records are never changed in place, so a power cut can only damage the one being written. Each record's 8-byte header holds a value and its complement, written on its own before the rest: programming NOR flash only clears bits, so a torn header can't come out valid, and a valid header gives the exact length to skip a torn body. A CRC-32 covers each record. The whole partition is erased only to wipe the board, starting with the sector that holds the seed, after a WIPE record. At start, anything but a complete setup (FORMAT, SEED, MEMBER, PIN, READY, one after the other) means a setup or an erase that didn't finish, and the board erases itself.

| Record | Bytes |
|---|---|
| a complete setup | 16,608 (an admin device's: 16,592) |
| a key tree (salt, root, 1,024 leaves) | 24,684 |
| a key use | 124 |
| a certificate record | 96 |
| an admin operation (number, digest) | 52 |
| a PIN try, a right PIN | 12 each |

So the partition holds, for example, 40 trees with 12,000 signatures. When it is full the board says so and makes no new tree or signature. The last 8 KB are kept for PIN tries (341 unlocks) and the WIPE record, so a full board still unlocks and erases; erasing and recovering starts it afresh (and costs new trees).

**Why a log of its own, not `sequential-storage`:** the board's records are appended and never updated, so it needs no map or garbage collection; `sequential-storage` is async-only today and would need an executor; and with its own format, the rules a power cut must not break fit in one file and are tested at every write.

**Why the tree's leaves are kept on the board:** a signature needs the tree's 10 path nodes. Keeping the leaves (24 KB a tree) costs about 0.1 s to rebuild the nodes before a signature, instead of 42 s to make the leaves again; the nodes are public, but keeping them on the board means the app holds nothing the board needs, and a wrong set can't be slipped in. The 1,023 inner nodes aren't kept: they come from the leaves in 1,023 hashes.

## Randomness

The seed, the tree salts and the PIN's salt come from the ESP32's random number generator with the SAR ADC as its entropy source, as ESP-IDF's bootloader does (`bootloader_random_enable`), with the radio off. The note asked for the radio on; the ADC source is the other source Espressif names as making the generator truly random, and it needs no radio stack. esp-hal 1.2.2's ESP32 version of that setup enables the I2C0 clock (DPORT bit 7) where ESP-IDF enables I2S0's (bit 4), and I2S0 is what carries the ADC readings, so the firmware enables I2S0 and repeats its setup (`firmware/src/hw.rs`). Every random byte goes through a keccak pool fed with generator words and the cycle counter. The seed is also hashed with the app's 32 random bytes.

**Not verifiable before the board:** QEMU's generator isn't the chip's, and it doesn't keep DPORT's clock bit (the test build reports "I2S0 clock OFF" in QEMU). On the board, the start-up line should read "on".

## Building and testing

```sh
# the logic, natively
cd hardware/board-signer/logic
cargo test                                   # flows, power cuts, the Python vectors, units
cargo test --features test-hooks             # the same with the test hooks
cargo run --release --example screens        # every screen as a PNG, in ../screens/all

# the firmware (espup's Xtensa toolchain: . ~/export-esp.sh)
cd ../firmware
./check-release.sh                           # builds both images and proves the release one has no test hooks
./build-release.sh [commit] [out]            # the images to publish, reproducibly (below)
cargo build --release --features test-hooks  # the QEMU build

# QEMU and the Python client (the signer's virtualenv for the checks; LSFK=<lsfk>, which
# signer/tools/lsfk_vectors.py says how to build, for the leanSphincs-f member key)
python -I ../tools/qemu_flows.py target/images/winterlock-board-test-qemu.bin target/images/winterlock-board-qemu.bin
python -I ../tools/qemu_admin.py target/images/winterlock-board-test-qemu.bin                      # the admin device (no lsfk needed)
python -I ../tools/qemu_update.py <an earlier test image> target/images/winterlock-board-test-qemu.bin   # an update keeps the storage
python -I ../tools/anvil_e2e.py target/images/winterlock-board-test-qemu.bin   # needs anvil and Safe v1.4.1's build
```

The vectors: `signer/.venv/bin/python -I hardware/board-signer/tools/board_vectors.py` writes `logic/tests/vectors/board_flows.json`; `python3 -I hardware/board-signer/tools/frame_vectors.py` writes `logic/tests/vectors/frames.json` (its `admin` part: the role byte and the admin requests); `UPDATE_VECTORS=1 cargo test --release --test admin` writes `logic/tests/vectors/admin.json` from the core's admin module (the admin device's key, owner and responses for fixed 12 words), which moves whenever AdminOwner's bytes do.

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

## What was verified, and how (2026-11-10)

- **Native** (`cargo test`): 30 tests, 29 with the test hooks (one checks their absence):
  - 9 flows through the buttons and the messages; the outputs checked with the core's verifiers as the contracts do
  - the Python signer's outputs byte for byte (since 0.1.5 with `lsfk`, which makes the leanSphincs-f member key and its signatures): words, member key, owner, gas key, the PIN's check value, a tree's root and its certificate, four transaction signatures
  - power cut at every flash write and erase, then a restart from what was left: setup (74 operations), unlock and a signature (6 operations, 32 torn patterns each), an enrolment (104), the third wrong PIN (17, 8 patterns each), an erase (19, 8 each): 658 cuts. At every cut no one-time key ever signs two hashes, no signature or certificate leaves before its record is durable (checked as each leaves, by opening a copy of the flash as it is then), and the board comes back as it was or blank with the seed gone; never half set up, with fewer wrong PINs, or damaged.
  - a write that doesn't stick (a bit left set, no power cut): the read-back catches it and nothing is signed
  - a write that fails with the power on, ignored or torn (13 patterns), at a key use's header and at its body (since 2026-12-09): the board writes nothing more until it restarts, since the next start's scan may end the log at the header the failure left; after the restart it signs again, and every key use is found at the next start (`formal/keylog/Keylog/Flash.lean` proves the rule)
  - a full log refuses trees and key uses but still takes 300 unlocks, and erases
  - frames through bootloader text and damage, the debouncer, amounts, layouts
- **QEMU** (`qemu_flows.py`, Espressif's QEMU 9.2.2, the test image): setup; a restart and unlock; enrolment; an ETH transfer, an approveHash with the parent's fields, an execTransaction on a parent Safe (and the same call with bytes after it, not decoded), a call that isn't decoded, a refused delegate call; QEMU killed after the key use record's header (the torn record is skipped, the key unused) and after the whole record (it survives, the same transaction gets the same key and another gets the other); three wrong PINs erase the board (the seed is no longer in the flash image); a recovery gives the same owner, refuses to sign until it enrols, then signs. Every output is checked with the Python signer. The release image boots, refuses a simulated button, and sends nothing but frames.
- **On a local chain** (`anvil_e2e.py`): the board's owner deployed by the factory at the address the board computed; its certificate accepted by `enroll` from the board's gas account; a Safe whose only owner is the board executes an ETH transfer with the board's signature; a parent Safe executes a transfer on the board-confirmed approveHash.
- **Memory in QEMU:** heap peak 109,624 of 180,224 bytes; first core's stack 18,864 of 72,868; second core's 2,204 of 32,768.

## The app's side (2026-11-11)

The app talks to the board over Web Serial, or, in development builds only, to the virtual board: this crate in WebAssembly in a worker, without the test hooks, its flash in the browser's IndexedDB (app/README.md, "With a board"). Verified:

- **The link's bytes:** the TypeScript client and this crate both match `board_client.py`'s frames, CRCs, request payloads and noisy stream (`tools/frame_vectors.py`; `app/test/board-frames.test.ts`, `logic/tests/frames.rs`).
- **The virtual board under Node** (`app/test/board.test.ts`), through the app's client: setup, a restart and unlock, the gas key, enrolment, an ETH transfer, the same transfer again (the same key and signature), an approveHash with the parent's fields and a parent that doesn't match, an undecoded call with its second confirmation, a refused delegate call, a rejection, a cancel, a busy board, both keys of a nonce and a third transaction refused, an erase and a recovery. Every certificate and signature is checked with the core; a board started from the stored flash knows every key that signed.
- **In Chromium** (`app/e2e/board.spec.ts`): the app's screens and the virtual board's drawn screen and buttons, on anvil with a stand-in for Safe's service.
- **The app's Web Serial code against this firmware in QEMU** (`app/e2e/serial.spec.ts`): a stand-in for `navigator.serial` in the page bridges its port to QEMU's TCP serial port, bootloader text and all; the test presses the buttons through the test image's hooks on the same port. Setup through the app, the reset button (BOOTED on the open port, locked, the PIN), an unplug and a replug (the app opens the port again by itself), then on anvil an enrolment (`deployAndEnroll`) and a transfer signed by the firmware and executed.

## On the first wired board (2026-11-15)

[`runs/2026-11-15/REPORT.md`](runs/2026-11-15/REPORT.md): an ESP32-D0WDQ6 of revision v1.0 with a CP2102, on Ubuntu.

- **Works:** the OLED (at 0x3C), both push buttons (each press counted once), the serial link both ways, setup through the app in Brave 1.99 (the words, the check, the PIN), and an enrolment on Sepolia (`deployAndEnroll`, 606,041 gas).
- **Signed on the board, executed on its signature alone:** two versions of one nonce with that nonce's two keys (a transfer, then a rejection proposed in Safe's web app and confirmed in the app), and a plain ETH transfer. The owner contract accepted each WOTS signature, and the Safe executed the rejection and the transfer with the board's signature as the only one.
- **The entropy source:** the bring-up image's register dump shows esp-hal 1.2.2's `TrngSource::new` turning on I2C0's clock and leaving I2S0's off, and the signer's fix turning I2S0's on and setting it up (`I2S0 CONF2` from 0x20 to 0x39).
- **Reset on connect:** most opens of the port restart the board (Linux raises DTR and RTS as the port opens, before the program sets them low). The app's client asks again after BOOTED; `board_client.py` now does too.
- **Found and fixed since:** the first confirmed transfer sent ETH to the board's own owner contract, which can't receive it, so it could never execute (the app now refuses ETH and tokens to any Winterlock owner contract, and the board to its own); the Key tree panel, refreshed from a node one block behind, offered to enrol again after an enrolment, and the second tree started one nonce past the Safe's (the app now reads no older state than its own transactions, and refuses an enrolment while the board holds an unused tree for the Safe); the test build's first start-up lines were cut off (taking UART0 empties its FIFO: the test build now waits for it first); the browsers that work are named.

## Not verified on the board yet

- other transactions on the board: a token transfer, approveHash with the parent's fields, execTransaction on a parent Safe, an undecoded call, a refused delegate call, and a third version at one nonce (the key log refuses it)
- a firmware update on the chip (in QEMU it keeps the storage: "Updating the firmware")
- unlocking after a restart, three wrong PINs (the board erases itself), and recovery from the words
- flash writes, erases and power cuts on the real chip (QEMU's flash model and the simulated NOR flash are what was tested)
- the times on the chip: QEMU's say nothing about them. The core check measured 11.7 s for the member key and 42 s for a tree on both cores, and 15 s on average (32 s at most) for a stateless signature on one core; the board spreads a signature's grind and FORS trees over both cores, which should shorten it, unmeasured. 0.1.5's leanSphincs-f member key took 186.6 s on one core in `esp32-stateless-bench` (2026-12-07); 0.1.5's own time on both cores is unmeasured, about 1.5 min
- the touch-button build, the release image (no diagnostics), the BOOT button in the bring-up image
- Web Serial on Windows and macOS, and in Chrome and Edge

## Files

| Path | What it is |
|---|---|
| `logic/src/board.rs` | The flows: modes, screens, buttons, requests |
| `logic/src/store/` | The record log (`log.rs`) and what the records mean (`mod.rs`), the key log's storage |
| `logic/src/proto.rs` | Frames, requests, answers |
| `logic/src/decode.rs` | What a transaction does; the token list |
| `logic/src/keys.rs` | Every key derived from the seed, in one place: ERC-8499 through the core's `derive::erc8499`, as the app (decisions.md, D15) |
| `logic/src/ui.rs`, `input.rs` | Screens and the frame buffer; the buttons |
| `logic/src/sim.rs` | A NOR flash in memory that can lose power at any write |
| `wasm/src/lib.rs` | The virtual board's bindings: bytes, buttons, the screen, the flash's changed sectors |
| `logic/tests/` | Flows, power cuts, the Python vectors |
| `logic/examples/screens.rs` | Every screen as a PNG |
| `firmware/src/main.rs`, `hw.rs`, `dual.rs` | Start-up and the main loop; the partition, OLED, RNG and platform; the second core (from the core check) |
| `firmware/src/bringup.rs` | The bring-up image for a wired board: OLED, buttons, BOOT, serial both ways, the entropy source's registers |
| `firmware/partitions.csv`, `build.rs`, `check-release.sh` | The partition table and its check; the release check |
