# Companion only on testnets

The browser can manage a Safe while a separate device holds both the admin key and the transaction key. The current stand-in is the Rust [phone example](../android/testtool/examples/phone.rs) in the Android project. It reuses the phone's QR pairing and admin signing. The ESP32 would also need a new USB protocol for the current transaction keys and firmware changes.

**Use throwaway test data only.** The example automatically approves requests and stores test state on disk. It runs in a separate process on the test machine. This proves the exchange between the browser and the signer. It does not provide physical isolation. The Android APK and ESP32 firmware do not implement this transaction protocol yet.

## Run the journey

Use the [trusted regression setup](../app/README.md#browser-regression-checks-on-a-trusted-second-host) with a prebuilt relayer. From `app/`, run `scripts/regression.sh full`. To repeat just the web journey on a prepared machine, run `npx playwright test --project=local companion.spec.ts`. For the installed extension tests, run `scripts/regression.sh extension`.

The dev server offers **Companion only** during setup. To build an unpacked test extension, use `COMPANION_PHONE=1 npm run extension`. Ordinary builds hide the option. Production builds reject the flag. The example uses QR text over standard input and output. The [test driver](../app/e2e/companion.ts) provides disposable state and passes the QR strings directly, without using a camera.

1. Select **Companion only**. The phone's `cold-setup` creates an independent transaction key and returns the two public identities. The browser requests admin pairing. The phone's existing `sign` command answers it.
2. On the first transfer, `cold-sign` enrolls a tree bound to the chain, Safe, owner, slot, generation and starting nonce. The browser stores a public certificate. The phone retains its transaction seed, salts and key-use log.
3. For each signature the browser sends the complete transaction. The phone derives the hash and records the one-time key use before releasing a reply. The browser checks the reply against its request, tree, nonce and reviewed hash before submission. A cancelled request submits nothing. Losing the phone state cannot be repaired by restoring browser storage.
4. The tests restart the phone process between requests. They check that the browser stores no signing keys, reject a replayed enrollment, cancel, reload, repeat a signing request and verify a single transfer by the recipient's balance change.

Version 1 accepts a single outgoing QR with at most 800 bytes of request data. It refuses oversized transactions and blind message signing. Moving the admin key is disabled in this profile. See the [request format](../android/testtool/src/companion.rs) and [test signer](../android/testtool/examples/phone/companion.rs).

Before enabling a real device, implement independent transaction review and explicit approval on the device, protected key storage, rollback-resistant signing history and a tested recovery procedure. Exercise actual camera scanning in both directions, including interrupted requests and large replies.
