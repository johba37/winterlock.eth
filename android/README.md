# Winterlock admin (Android)

An app for an old Android phone kept offline: the one place where the owner's 12 words are used.
It signs the admin key's operations only: setting device slot 1 to 3 to a key (or to empty), and
replacing the admin key (keeping the devices, or emptying their slots).

**Testnet only.** The admin messages and the owner's address follow AdminOwner
(`contracts/src/safe/AdminOwner.sol`, and `formal/owner/README.md`, "The contract"). It is on
Sepolia for tests, `formal/owner-evm` proves its bytes against the model (on Prague to BPO2, not
Amsterdam), and it is not audited. Its address, and with it every owner's, moves with any change
to its bytes.

## What it does

- **New words.** 12 words from the phone's `SecureRandom`, written down on paper, then three of
  them typed back as a check. The app then shows the admin key's QR code
  (`ur:winterlock-admin-key`: the key and the owner's address) and the owner's address, with its
  first 8 and last 8 characters set apart.
- **My words.** Typed on the app's own keys, never the system keyboard, which can learn what is
  typed. Four letters are always enough. Once the letters fit one word, it shows in full and
  takes the rest of its letters too, so typing a whole word never runs into the next one. They
  can also come from a SeedQR, the standard kind (digits) or the compact one (21 by 21).
- **Sign.** Scan a request (`ur:winterlock-admin-request`). The phone shows it in plain words: the
  slot and the device key with its five-word check code, or the update. It also shows whether the
  owner is the one these words made, and the number. The answer is an animated QR code
  (`ur:winterlock-admin-signature`, fountain-coded parts of 200 bytes). It holds the operation with
  any key filled in, the admin key and its 4,660-byte leanSphincs-f signature. It also holds the
  new key's signature when this phone made the new words.
- **One operation per number, by the board's rules.** The phone keeps a list of what it signed as
  the board keeps its log: one run of the admin device's rules (`device/src/admin.rs`;
  `formal/device` proves of that code that a key signs one digest per number and that all its
  signatures are for one owner. That the phone runs these rules, through `SignedLog`, and
  `verdict`, `log_records` and `recorded` in `rust/src/lib.rs`, is tested, not proved), replayed
  line by line each time the list is read. It serves one admin key, the first words
  that sign here, and the new words it moves to; other words sign nothing until the list is
  emptied. The key signs for one owner: the one its words make, or the one it became the admin key
  of. A request under a number the key signed another operation for is refused before it is shown
  to sign: the phone says what it signed there and shows that answer again, and the computer hands
  it in. The same request again is signed again. Each answer goes in the list, the storage has it,
  and the list read back holds it, before the answer is shown: the whole new list is written to a
  file of its own, synced, renamed over the list, and the folder synced, so a cut leaves the list
  as it was. A leftover file of that kind is deleted, unread, when the rename fails and at the
  next start, so outside the app's memory a signature exists only in the list. "What this phone signed" lists the
  session key's operations, newest first, and shows any answer again.
- **A move to new words.** The phone makes the new words, both keys sign the update, and the list
  takes one line for it. Until the move ends the old words sign nothing else, and the same request
  shows that answer again. It ends when the new words are typed on the phone and the member says
  the move was handed in (from then on they are the list's admin key, and the old words sign
  nothing here), or when the member abandons it because its number went to another operation.
  The phone reads no chain: it takes the member's word that the move was handed in, or that its
  number went to another operation. On a chain that hasn't applied the move the old words still
  count, and new words of an abandoned move still become the admin key on a chain where that move
  is handed in: both papers are kept.
- **After the list is emptied** the words start again at the owner they make. Words that became
  another owner's admin key learn it again as they did first: the phone signs, as the new key, the
  update that made them the admin key (the same operation, the same answer).
- **A damaged list signs nothing.** Every line carries a check (keccak-256 of the rest), and the
  list ends with a line that counts the records and hashes them all, so a byte changed, a line
  taken out or the file cut short is found. The list reads only as it was written. If it doesn't,
  the phone can't tell which numbers it signed for, so it signs nothing for any words and says how
  to empty the list: clearing the app's data, which sets the phone up again. Like a new phone, it
  then no longer knows what it signed: under a number it signed for before, it could sign another
  operation. Clear it only once the computer has handed in every answer the phone gave.
- **After clearing, the recommended next step** is that the first thing the phone signs is the
  move of the admin key to new words: a signer that lost its list signs one thing, its own
  replacement, and the new key's list is complete from its first number. Words that became another
  owner's admin key sign one thing before it: the update that made them so, again. It gives the
  same answer as before and tells the phone its owner. Signing the move first limits the exposure
  to the move's own number; it doesn't close it, since an earlier operation under that number may
  have been recorded and never handed in. The extension's move screen asks for it ("Move your admin
  key to new words"): the phone makes the new words and signs with both keys, or the new words go
  on a board, which signs as the new key before the phone signs as the current one. A board
  recovered from its words takes the same step first: from firmware level 6 it makes the new words
  for its own move, or the phone or a second board holds them.
- **What the list can't see.** An older whole list put back (a backup restored, which the app
  doesn't make: `allowBackup` is off) reads as written. The phone's storage is trusted to keep what
  was synced, and the rename to be atomic.
- **A missing list.** At its first start, before any signature, the phone writes the empty list
  and then a marker file, each synced. The marker without the list can only mean the list went
  missing, and reads as damaged: an empty list is the one state in which the phone signs anything.
  Neither (a fresh app, or one whose data was cleared, which removes both) is an empty list; the
  list without the marker (a stop between the two) reads as the list, and the marker follows. This
  catches a list that went missing on its own, not someone who removes both.
- **What the list holds.** Requests and answers: public keys, owners, operations and signatures,
  nothing secret. But the answers are signed operations: someone with the unlocked phone can show
  them again, including one the member signed and then didn't use, and a computer can hand that in.
  Clearing the app's data, installing it again, or a second phone with the same words starts with
  an empty list, as a second board does.
  - Updating to new words made here: both keys sign.
  - Updating to a key held elsewhere: this phone gives its half only, and says so.
  - Becoming the admin key (an update as the new key, issue #13): another owner's admin key
    becomes these words' key. The phone signs the update to its own key with that key alone; the
    current admin key (in a browser, on a board) signs the same request, and the computer joins
    both halves into the owner's `update` call. The screen shows the owner to compare with the
    computer, the number, and what reset means. It refuses the request for the owner these words
    already are the admin key of.

An owner whose admin key became these words' key isn't the one the words made at first. The phone
doesn't keep which owners that happened for: it signs their later requests as any other, shows
the owner in full with "not the owner these words made at first", and asks to compare the first and
last 8 characters with what was written next to the words when it became the admin key.

The app never keeps the words. The one file it writes is its list of what it signed, in its own
storage, and it has no backup (`allowBackup` is off). Screenshots are blocked, and the
recent-apps screen shows no picture. Leaving the app, "Forget the words", or the end of an update
to new words ends the process, and with it everything it held. A key's seed is zeroed when the key
is dropped.

No network: the manifest removes `INTERNET` and the network-state permissions. The build fails if
the merged manifest asks for any permission beyond the camera (task `check<Variant>Permissions`).
No Google services.

## Layout

- `rust/`: crate `winterlock-admin`, what the app calls through UniFFI. The messages themselves are
  in `core/src/admin.rs` and nowhere else.
- `build-rust.sh`: builds `rust/` for arm64-v8a, armeabi-v7a and x86_64 with the NDK, plus this
  computer's library for the unit tests, and generates the Kotlin bindings into `app/build/rust`.
  Gradle runs it before each build.
- `app/`: the Kotlin app (Views, CameraX, ZXing, JNA). Its minimum is Android 6 (API 23).
- `rust/fixtures/`: a request (its text, and its QR modules as the test tool draws them), written
  by the Rust tests and read by the Kotlin ones.
- `testtool/`: the computer's side, for testing. A web page over a wasm crate that:
  - makes requests as QR codes;
  - reads the phone's setup code and animated answer: through the camera; from a photo or a
    video made with another device, which the browser decodes; or as pasted text;
  - checks the answer's signatures, and whether it answers the request shown.

  QR codes are made and read in Rust (`qrcode`, `rqrr`), so the page has no JavaScript
  dependencies. Firefox for Android (and Fennec) play a video but give the page blank frames of
  it, through a 2D canvas and through WebGL alike; Chrome on Android reads them.

## Build

You need JDK 17, the Android SDK (platform 35, build-tools 35.0.0), the NDK (27), and Rust with
the targets `aarch64-linux-android`, `armv7-linux-androideabi` and `x86_64-linux-android`.

```sh
cd android
echo "sdk.dir=$HOME/Android/Sdk" > local.properties
./gradlew assembleDebug          # app/build/outputs/apk/debug/app-debug.apk
./gradlew testDebugUnitTest      # the bindings on this computer's JVM
./gradlew lintDebug
cargo test -p winterlock-core -p winterlock-admin   # from the repository's root
```

The test tool:

```sh
android/testtool/build.sh       # www/pkg; needs wasm-bindgen-cli 0.2.130
python3 -m http.server --bind 127.0.0.1 8548 --directory android/testtool/www
```

A camera needs a secure context. localhost is one, and an SSH tunnel to it counts as one too. To
try the page without a phone, run
`DEMO_DIR=dir cargo test -p winterlock-admin-tool demo -- --ignored`. It writes what a phone would
show: its setup code, a request, the answer's parts, and the animated answer as a Y4M video, which
Chromium can use as a fake camera (`--use-file-for-fake-video-capture`).

Install on a phone with USB debugging: `adb install app/build/outputs/apk/debug/app-debug.apk`.
Then turn the phone's network off for good.

**Release builds** are signed with Winterlock's release key. Android installs an update over the
app only if it carries the same key. Check a downloaded APK before installing it:

```sh
$ANDROID_HOME/build-tools/35.0.0/apksigner verify --print-certs winterlock-admin-<version>.apk
# Signer #1 certificate DN: CN=Winterlock
# Signer #1 certificate SHA-256 digest: c07ef398868293f9ae523225dc2e4d508ac839952a4a01cb46874ec7f0de4a03
```

`./sign-release.sh` builds the release APK and signs it (v1, v2 and v3 schemes, for Android 6
and later). The key and its password are files outside the repository
(`WINTERLOCK_ANDROID_KEYSTORE`, `WINTERLOCK_ANDROID_PASS_FILE`); `apksigner` reads the password
from its file. If the key were ever replaced, installing a build signed with the new one would
mean uninstalling the old app first, which empties its list of what it signed: the phone then
signs as a new one would.
