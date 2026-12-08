# Winterlock admin (Android)

An app for an old Android phone kept offline: the one place where the owner's 12 words are used.
It signs the admin key's operations only: setting device slot 1 to 3 to a key (or to empty), and
replacing the admin key (keeping the devices, or emptying their slots).

**Provisional.** The admin messages follow `formal/owner/README.md` ("The admin messages as bytes
(provisional)"), and no contract checks them yet. The owner's address is computed with today's
combined-owner factory as a stand-in. Use it on test networks only.

## What it does

- **New words.** 12 words from the phone's `SecureRandom`, written down on paper, then three of
  them typed back as a check. The app then shows the admin key's QR code
  (`ur:winterlock-admin-key`: the key and the owner's address) and the owner's address, with its
  first 8 and last 8 characters set apart.
- **My words.** Typed on the app's own keys, never the system keyboard, which can learn what is
  typed. Four letters are always enough. They can also come from a SeedQR, the standard kind
  (digits) or the compact one (21 by 21).
- **Sign.** Scan a request (`ur:winterlock-admin-request`). The phone shows it in plain words: the
  slot and the device key with its five-word check code, or the update. It also shows whether the
  owner is the one these words made, and the number. The answer is an animated QR code
  (`ur:winterlock-admin-signature`, fountain-coded parts of 200 bytes). It holds the operation with
  any key filled in, the admin key and its 4,660-byte leanSphincs-f signature. It also holds the
  new key's signature when this phone made the new words.
  - Updating to new words made here: both keys sign.
  - Updating to a key held elsewhere: this phone gives its half only, and says so.

The app keeps nothing. It writes no files and has no backup. Screenshots are blocked, and the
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
- `rust/fixtures/`: a request written by the Rust tests and read by the Kotlin ones.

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

Install on a phone with USB debugging: `adb install app/build/outputs/apk/debug/app-debug.apk`.
Then turn the phone's network off for good.
