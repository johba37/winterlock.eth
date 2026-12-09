# Winterlock signer app

The signer without a terminal: a browser app for members of a Safe whose owners are Winterlock owner contracts: since 2026-12-06 the combined owner (`contracts/src/safe/CombinedOwner.sol`), whose main key is the phrase's leanSphincs-f key (the member key) and whose devices hold device keys, with one-time keys for transactions. It runs on desktop browsers and on phones, and signs with the Rust core (`core/`) compiled to WebAssembly. Design: [docs/notes/signer-app.md](../docs/notes/signer-app.md). First build: decisions.md, "2026-11-07: the signer app, first build".

**Research prototype, Sepolia only.** The contracts are not audited.

## What it does

- **Create:** makes the recovery phrase in the browser, shows the 24 words once and asks for three of them back (no skip). The member key then certifies this browser as device 1, and the app forgets the phrase and the member key.
- **Pair this device:** the member types the phrase on another browser or phone. The app makes a key for the next free device number, certifies it with the member key, sends the certificate and forgets the phrase.
- **Join a Safe:** shows the owner address and the steps for the Safe's owners in Safe's app. The app doesn't create Safes.
- **Enrol:** a key tree per Safe and chain, height 10 (512 one-time keys, two per nonce).
- **Transactions:** the Safe's queue from Safe's Transaction Service, decoded (ETH, ERC-20 transfers, anything else marked raw); confirm; propose an ETH or ERC-20 transfer; reject a pending one (a cancel at its nonce, 0 ETH from the Safe to itself, as Safe's app makes it; confirmed instead if it exists already), signed with the nonce's other one-time key; execute once confirmed. ETH or tokens to a Winterlock owner contract are refused before anything is signed: it can't receive ETH or move tokens.
- **Dapps over WalletConnect** (transactions): paste a dapp's `wc:` link on a Safe's dapps screen, and the dapp sees the Safe as its account. Each transaction or batch it asks for shows decoded; on a confirm the app proposes it with this device's confirmation, and the dapp gets the SafeTx hash, then the execution's receipt and status. With threshold 1 the app executes it at once, and a transaction's answer is the execution's hash. Message requests are refused.
- **Dapps in the extension** (under an AdminOwner): a site finds Winterlock in its list of wallets (EIP-6963) and asks the side panel. The member connects it to one of their Safes once; each transaction it asks for is reviewed and sent through the relayer, and its `personal_sign` and `eth_signTypedData_v4` messages are signed for a 1-of-1 Safe and checked with the Safe (EIP-1271) first. Sepolia only. See extension/README.md, "Dapps".
- **Revoke a device,** with the phrase.
- **Settings:** the RPC URL per chain, the gas account with its balance and a QR code.

One gas account per member, derived from the phrase, pays for everything on-chain: the owner contract, certificates, key trees and executions. A transaction proposed from a browser device asks the Safe to repay the gas of executing it to the proposer's gas account (Safe's refund fields, `src/lib/refund.ts`; docs/decisions.md, "2026-12-08: Safe's gas refund in the app's transactions"); one the board signs doesn't, until the firmware shows a refund as understood.

**Keys follow [ERC-8499](https://eips.ethereum.org/EIPS/eip-8499)** (Hash-Based Key Derivation from BIP-39, a draft) since 14 November 2026: the member key and the gas key come from the phrase's BIP-39 seed, a device's key and key trees from its own random root (decisions.md, D15). Since 27 November 2026 the key types start with `winterlock.eth/`, as the ERC now requires. Each change gave the same 24 words another member key and owner than in the builds before, which the app no longer uses: a device that one of them set up is told so and linked to the last of them, build `4cd616f` (which links on to `494703c` for devices from before ERC-8499). Pairing shows the owner the phrase gives, in full, and goes on only when the member confirms it; when no owner uses the phrase, it warns instead. A board derives its keys the same way, on the board.

## With a board

In the round, the board is each member's only device (docs/notes/signer-app.md, decision 7): it holds the member key (device 0), its key trees and their key log, and signs every enrolment and confirmation after showing it. The app talks to it over USB and holds no key but the gas account's, which the board gives it after an unlock. The app without a board stays the development path and the fallback.

- **Use a board** (on the welcome screen): connect it by USB, or start the virtual board (development builds only). A blank board is set up on the board (the app adds 32 random bytes to its seed) or recovered on it from the 24 words; a board that is set up is taken as it is. The app checks the owner address against the member key and keeps the gas key the board gives (`GAS_KEY`).
- **A locked board:** the app says to enter the PIN on the board, and reads its status every 1.5 s until it is unlocked.
- **Enrol:** the board makes a key tree for the Safe and signs its certificate once the member confirms on it; the app checks the certificate with the core and sends it from the gas account. The first enrolment on a chain creates the owner contract with it (`deployAndEnroll`). A certificate the board signed is kept until it is sent.
- **Confirm and propose:** the app checks the Safe, the hash (here and by the Safe) and the tree enrolled on-chain, then sends the fields to the board, never a hash. For an `approveHash` on a parent Safe, it fetches the parent's transaction from Safe's service and sends its fields along; the board checks them. A dapp's `approveHash` that carries those fields itself, as Safe's app sends it, needs no fetch (`src/lib/nested.ts`). An `execTransaction` on a parent Safe holds the parent's transaction in the call: the app shows it, and so does the board from firmware 0.1.1 on (an older one shows the call as not decoded). The app checks the board's signature with the owner contract before it posts it. Long requests show what to do on the board and can be cancelled; once the member has confirmed on the board, the board finishes.
- **Reject** as without a board: the board shows the cancel ("Cancel", the nonce it uses up) and signs it with the nonce's other key.
- **Execute** as without a board, paid by the gas account.
- **Dapps** over WalletConnect: a dapp's transaction goes to the board, which shows it and signs on confirm, as for a transfer. A dapp's batch is refused with the reason: the board refuses delegate calls.
- **Not with a board:** device pairing and revoking, the stale-log check (the key log is the board's own), and messages.

**The link** (`src/board/`): one transport interface with two implementations. **Web Serial** (`serial.ts`, Chrome, Edge and Brave on a computer, up to date: Brave 1.80 lost the port as it opened, 1.99 works): the chooser lists the usual USB serial chips (CP2102 `10c4:ea60`, CH340 `1a86:7523`, CH9102 `1a86:55d4`, FTDI `0403:6001`), or every port on request; 115200 baud; DTR and RTS low; an unplugged port's link closes, and when the same port comes back the app opens it again. **The virtual board** (`virtual.ts`): the board's own logic (`hardware/board-signer/logic`) in WebAssembly (`hardware/board-signer/wasm`) in a worker, its flash in IndexedDB, its randomness from `crypto.getRandomValues`. The client (`client.ts`) speaks PROTOCOL.md: frames found among the bootloader's text by the magic and both CRCs, an id per request, BOOTED (the board restarted: what it was doing is dropped), no timeout on the requests that wait for the member, retries on the short ones.

**The virtual board** is a development board whose keys live in the browser, and the page labels it so. Only the dev server, the tests and a build with `VIRTUAL_BOARD=1` have it: `npm run build` leaves it out, its WebAssembly and worker included (decided 2026-11-11). The page draws its 128×64 screen and its buttons (keys: ← and →, ↓ or B for both held) and can restart it. Its flash is saved sector by sector in a strict-durability IndexedDB transaction after each request or button press, and only then does what the board sent reach the app, so a signature never leaves before its key log record is stored. One virtual board runs per browser profile: its worker holds a Web Lock, and a second tab's board doesn't start. It runs without the test hooks.

## Run

```sh
cd app
npm ci
npm run wasm        # builds core-wasm/ and the virtual board into src/wasm/ (needs the wasm32 target and wasm-bindgen-cli 0.2.130)
npm run dev         # http://localhost:5173
```

The core's bindings are in `core-wasm/`, a separate crate, so `core/` stays `no_std` and free of wasm-bindgen. The virtual board's are in `hardware/board-signer/wasm/` for the same reason.

Dapps need a WalletConnect project ID (cloud.reown.com, free) at build time: `VITE_WALLETCONNECT_PROJECT_ID=... npm run dev`, or the same before `npm run build`. Without one, the dapps screen says so. A published build contains the ID, as every dapp's does.

## Test

```sh
npm test            # unit tests: vitest, fake-indexeddb, the WebAssembly in Node
npm run typecheck
npx playwright test e2e/bench.spec.ts    # the core's timings in Chromium's worker
```

The unit tests cover the Python vectors through the app's encodings, the key log store (record, then sign), two and three tabs racing for one key, the stale-log check against a copied browser, what the app answers dapps (`test/dapp.test.ts`), and what the extension's side panel answers pages (`test/dapp-ext.test.ts`). With a board: the link's frames, CRCs and payloads against the Python client's (`hardware/board-signer/tools/frame_vectors.py`), and the virtual board through the board client in whole flows, every output checked with the core (`test/board.test.ts`).

**With a board, on a local chain** (anvil with Sepolia's chain id, the contracts at their pinned addresses, a stand-in for Safe's service; spends nothing):

```sh
WINTERLOCK_PYTHON=../signer/.venv/bin/python E2E_PORT=5291 npx playwright test e2e/board.spec.ts
QEMU=.../qemu-system-xtensa BOARD_TEST_IMAGE=.../winterlock-board-test-qemu.bin \
WINTERLOCK_PYTHON=../signer/.venv/bin/python E2E_PORT=5291 npx playwright test e2e/serial.spec.ts
```

- `board.spec.ts`: the virtual board in Chromium, through the app's screens and the board's drawn screen and buttons.
- `serial.spec.ts`: the app's Web Serial code against the firmware's test image in QEMU. A stand-in for `navigator.serial` in the page (`e2e/fake-serial.js`) bridges its port to QEMU's TCP serial port; the test presses the board's buttons with the test image's hooks on the same port.
- `device-local.spec.ts`: the app without a board, on the same local chain.
- `walletconnect-board.spec.ts`: a dapp with the virtual board: its transaction signed on the board, its batch refused, and an `approveHash` and an `execTransaction` on another Safe with that Safe's transaction's fields after them, as Safe's app sends them. Needs `WINTERLOCK_ENV_FILE` with `WALLETCONNECT_PROJECT_ID`, as below.

**AdminOwner, locally** (spends nothing; the join, signing and browser tests fork Sepolia with anvil and run the relayer's build against the fork, with a stand-in for Safe's service; build the relayer in `../relayer`, and the phone example with `cargo build --release -p winterlock-admin-tool --example phone`):

```sh
E2E_FORK_URL=https://ethereum-sepolia-rpc.publicnode.com E2E_PORT=5291 \
npx playwright test e2e/admin-setup.spec.ts e2e/admin-board.spec.ts e2e/admin-join.spec.ts e2e/admin-sign.spec.ts e2e/admin-browser.spec.ts e2e/admin-solo.spec.ts
```

- `admin-setup`, `admin-board`: the setup with the phone example, and with the virtual board, as the admin device.
- `admin-join`, `admin-sign`: a Safe joined through the relayer; transfers proposed, confirmed and sent through it.
- `admin-ops`: two browsers with the same 12 words. A second browser paired after the first, before the first has joined a Safe, asks for operation 2 into slot 2 (the first one's answer is at the relayer), and joins a Safe with the first one's operation from there. Two browsers that pair at the same moment both ask for operation 1; the second to hand its answer to the relayer is told so, pairs again as 2, and both join one Safe (#28).
- `admin-join` also goes back from the pairing screen twice, with other words first, and is asked for operation 1 each time; the phone's answer to an earlier try is taken, and the Safe is joined (#27).
- `admin-browser`: the admin key in this browser. 12 new words, three of them checked; the pairing signed here; a 1-of-1 Safe joined and a transfer sent through the relayer; then the same words in a fresh browser give the same owner, and that browser pairs as slot 2. With `E2E_DIR`, screenshots of its screens at the side panel's size.
- `admin-solo`: a member's own Safe, shown as their Winterlock Wallet (`src/lib/solo.ts`). The 1-of-1 Safe's address is known before it exists and checked against Safe's factory. It is funded at that address. The first transfer has the relayer create the Safe with the setup, quotes the transfer with that debt, and hands the signed transfer to the relayer at once, with no proposal at Safe's service. Then a second transfer, and the same words in a fresh browser joining the same Safe as slot 2.

**A site and the extension, locally** (spends nothing): `e2e/extension-dapp.spec.ts`, in Chromium with an extension package (`EXTENSION_DIR`, as extension/README.md builds it), on the same fork and relayer build. A test page finds Winterlock through EIP-6963. With no side panel open it gets Sepolia and no accounts; asking to connect opens the panel, where the member connects the site to the Winterlock Wallet. The page's transaction has the relayer create the wallet, then is quoted, signed and sent, and the page gets its hash. Its `personal_sign` and `eth_signTypedData_v4` signatures are checked by the page with the Safe's `isValidSignature`, through the provider. A request that arrives on another screen shows the bar; one is rejected; the member disconnects the site, and the page hears `accountsChanged`.

```sh
EXTENSION_DIR=... E2E_FORK_URL=https://ethereum-sepolia-rpc.publicnode.com SAFE_141_BUILD=... WINTERLOCK_PYTHON=../signer/.venv/bin/python \
  xvfb-run -a npx --no-install playwright test -c playwright.extension.config.ts extension-dapp
```

**With the virtual board, live on Sepolia** (as the live run above, from the same `.env`; stops past 0.03 ETH): `E2E_DIR=... WINTERLOCK_ENV_FILE=... npx playwright test e2e/live-board.spec.ts`. A Safe made by script whose ECDSA test owner adds the board's owner with threshold 2; the board and that owner each propose a transfer the other confirms.

**WalletConnect on a local chain** (spends nothing; needs anvil, the Python signer's virtualenv and Reown's live relay):

```sh
WINTERLOCK_ENV_FILE=../contracts/bench/bundlers/.env \
WINTERLOCK_PYTHON=../signer/.venv/bin/python \
npx playwright test e2e/walletconnect.spec.ts
```

- `WINTERLOCK_ENV_FILE` needs `WALLETCONNECT_PROJECT_ID`; the config passes it to the dev server, and nothing prints it.
- A dapp on `@walletconnect/sign-client` runs in the test process. The app runs on anvil with Sepolia's chain id and a stand-in for Safe's service (`e2e/local.ts`, `e2e/fake-service.ts`).
- `E2E_PREVIEW=1` runs it against the production build instead, under its Content Security Policy.
- `e2e/live-walletconnect.spec.ts` does it live on Sepolia, with a fresh 2-of-2 Safe and the Python signer as the other member. It needs `E2E_DIR` too, as below, and stops past 0.01 ETH.

**Live, on Sepolia** (spends test ETH; each step runs once and is skipped on a re-run):

```sh
E2E_DIR=/some/scratch/dir \
WINTERLOCK_ENV_FILE=../contracts/bench/bundlers/.env \
WINTERLOCK_PYTHON=../signer/.venv/bin/python \
npx playwright test e2e/live.spec.ts
```

- `WINTERLOCK_ENV_FILE` needs `ALCHEMY_API_KEY` and `FRESH_EYES_GAS_KEY` (a funded Sepolia account). The run stops past 0.025 ETH.
- `E2E_DIR` gets the run's state, the browser profiles, a throwaway phrase and test keys, and screenshots at phone and desktop sizes. Keep it out of the repository.
- `e2e/admin-extension-live.spec.ts` runs the AdminOwner path live the same way, with the phone example as the admin device and `RELAYER_URL` naming the live relayer. The browser joins a fresh 1-of-1 Safe through the relayer, then signs a transfer and hands it to the relayer. It also makes a 2-of-3 Safe of the same owner and two ECDSA keys. It stops past 0.02 ETH.
- `e2e/admin-solo-live.spec.ts`: a fresh browser from setup to a sent transfer with no screen of Safe's app, through `RELAYER_URL`. The admin key is in the browser, and the member's own Safe (their Winterlock Wallet) is funded at its address before it exists, then created by the first transfer's setup. It stops past 0.01 ETH.
- The Python signer plays the Safe's other member. It reads `SAFE_API_KEY` from the same file; the app uses no key.

## Build

```sh
npm run build       # WebAssembly, type check, then dist/
npm run extension   # the same, as a Chromium extension in dist-extension/ (extension/README.md)
```

`RELAYER_URL=https://… npm run extension` (or `build`) makes that relayer the build's default, which a member can still change in Settings; without it the default is a relayer on this machine (`http://127.0.0.1:8547`). The address is a build setting, not written into the repository.

`dist/` is a static site. Its Content Security Policy allows scripts only from the app itself; nothing loads from another server at run time, and there is no analytics. RPC endpoints, Safe's service and, for dapps, Reown's WalletConnect relay are the only network peers.

**WalletConnect** (Reown's WalletKit, bundled) is a separate chunk, loaded only for a Safe's dapps or a live session. It reaches only the relay, `wss://relay.walletconnect.org`, the one origin it adds to `connect-src`. The SDK's telemetry, the Verify API and push registration are off, its payments client is left out of the build, and a guard refuses fetches to WalletConnect's and Reown's servers (`src/lib/walletconnect.ts`; docs/notes/walletconnect.md, "The app").

## Published

**`https://app.winterlock.eth.limo`** serves the build of commit `2826e6a` (the combined owner, with leanSphincs-f keys; for a board, firmware 0.1.5), IPFS hash `bafybeietxefhe4a6sjejped3se7fg5ig7huace3sjgtkyyz4ibfp2b4c5q`. The name resolves through a record on winterlock.eth's resolver, not through a subname. The reason is in docs/decisions.md, "2026-11-07: the app published at app.winterlock.eth". The builds before it: `ace7d84` (the owners of 2026-12-05 and the opt-in standard owner; for a board, firmware 0.1.4), `bafybeie67kooykw4jwab6fkqpldzkemidkfk52gy47ggyv6fivdxvx6kei`, which the app links to for devices it set up; `102d703` (key types under `winterlock.eth/`, ERC-8499's naming rule; for a board, firmware 0.1.3), `bafybeig64qtfsk425yfqmaxogls2bmwfzhpukdehlareacx6spufnaiyla`, which the app links to for devices it set up; `4cd616f` (Safe's app as the dapp: the nested Safe's transaction shown for Confirm, Execute and a new transaction; for the board's Execute step, firmware 0.1.2), `bafybeidtidafeilfclkwq2lihow7aip57hk267e3umyktwei66sccc6vpq`, which `102d703` links to for devices it set up; `d33a6ce` (the first with a board), `bafybeih7lsvgq4iiurfnantpers4heu3vdfvucf7vqlhzkw62mrh4vmfwe`; `17118b8` (keys by ERC-8499, no board), `bafybeidntcolypa5x65b6kogxrsv5jqqain7ggrhmeb3apnk2v77x5ddi4`; `494703c` (WalletConnect, keys from before ERC-8499), `bafybeieyirqeaqtufndkvf2a7rcz2lxfhjbj7py6icoy22jfwt6smexuja`, which the app links to for devices it set up; `a20d51c` (no WalletConnect), `bafybeiga42jsit5a4tzyp6cd75lwhbgoe5et6inocbaqxlzypfcjgs6gsi`.

To check that the hash comes from this code, build that commit in any folder and hash `dist/` with [kubo](https://docs.ipfs.tech/install/command-line/). The build holds WalletConnect's project ID, which isn't in the repository: it is the 32-character hex string in the published `assets/index-*.js` (`const …="<the ID>"`, just before WalletConnect's state).

```sh
git worktree add <a folder> 102d703 && cd <a folder>/app && npm ci
VITE_WALLETCONNECT_PROJECT_ID=<the ID> npm run build
ipfs add -r -n -Q --cid-version=1 dist
```

Two clean builds in different folders gave the same `dist/` and hash; a build on another machine hasn't been compared yet. The build used rustc 1.98.1, wasm-bindgen 0.2.130, Node 24.14.0 and kubo 0.43.1. The build of `d33a6ce` only gives its hash in the folder it was made in: the core's WebAssembly there holds the paths of six of its source files (`strings` on its `assets/core_bg-*.wasm` names the folder, before `/core/src/`).

**Since `4cd616f`,** the folder doesn't matter. The Rust crates the app builds (`core/`, `core-wasm/`, the board's `logic/` and `wasm/`) are one Cargo workspace rooted at the repository's root (`Cargo.toml`), so cargo hashes their paths from the root, not the folder, into the symbols' names and the order of the code, and their source paths read `core/src/…`; `scripts/build-wasm.sh` maps the checkout's root to `/winterlock` and cargo's home to `/cargo` for any other path. Two clean builds in different folders gave the same `dist/` and hash, and both WebAssembly files, the core's with its function names and the virtual board's, the same in every section.

The site's storage belongs to its origin. Serving the app from another address gives an empty app, without the device keys stored at `app.winterlock.eth.limo`.

**Updating from the build of `4cd616f`:** the database stays at version 2. A device that build (or any earlier one) set up shows the "Keys of an earlier version" screen on every route, with a link to `4cd616f`, and can only be forgotten here: its records say `erc-8499`, and this build's keys are `erc-8499/winterlock.eth` (D15). A board on firmware 0.1.2 or older keeps working with this build, since it makes its own keys, under the earlier key types. Updated to 0.1.3, it shows "Older firmware" after its PIN and the app sees damaged storage: erase it on the board, forget it in the app, then add it as a new board and recover it from its 24 words, which gives it a new owner (hardware/board-signer/README.md, "Updating the firmware"). **From `d33a6ce`:** the database stays at version 2 and keeps everything in it. A board on firmware 0.1.0 still signs everything it signed before; an `execTransaction` from Safe's app shows on it as not decoded until it runs 0.1.2. **From `17118b8`:** the database stays at version 2 and keeps everything in it. **From `494703c`:** the database stays at version 2 too. A device that build set up shows the "Keys of an earlier version" screen on every route, with a link to `494703c`, and can only be forgotten here (D15). **From `a20d51c`:** the database goes from version 1 to 2 (a store for dapps' transactions), keeping everything in it. A tab still open on the older build blocks that: the new one says to close it and reload.

## Rules it keeps (docs/notes/signer-app.md, "Risks a browser adds")

- **Storage:** the device key, its key log and the gas key live in IndexedDB, unencrypted in this round. The app asks for persistent storage.
- **iOS:** no device key unless the app runs installed (standalone). The install steps are in the app.
- **Record before signing:** every one-time signature is recorded in a strict-durability IndexedDB transaction, completed, under a Web Lock for the device, before the core signs. The core signs only from a store that already holds the use (`core-wasm/src/lib.rs`, `src/lib/keylog.ts`).
- **Stale-log check:** before every one-time signature, the app compares the signatures of this device's key tree at Safe's service and in executions on-chain with its key log, and refuses if any is missing (`src/lib/stale.ts`).
- **Dapps sign nothing by themselves:** every transaction a dapp asks for is decoded, shown and confirmed by the member, and goes through the same checks and key log as any proposal. The app picks the nonce, the gas fields are zero, and a batch goes only through Safe's MultiSendCallOnly v1.4.1, whose code is checked first. A dapp's name and URL are shown as unverified.
- **Sites ask, the member decides** (the extension): a site is connected, and each of its transactions and messages signed, only once the member approves it in the side panel. Its origin is the browser's word for the page's top frame, never what the page says; frames inside a page get nothing. A message signature is recorded against the stateless key's budget before it is made, and the Safe must accept it (EIP-1271) before the site gets it.
- **One admin operation per number:** a browser keeps its owner's list of admin operations (`putOp`, one IndexedDB transaction) and shows a request only once the list holds it. Going back and pairing again is the same operation under the same number. Its other browsers share the list through the relayer: each answer is handed in at once, and the relayer's list is read before a number is picked; an answer the relayer refuses because another browser's operation holds the number first is never used (formal/keylog/README.md).
- **Heavy work in workers:** keys, trees and signatures run in Web Workers, with progress. The member key lives only in a worker that is terminated after it signs.

## Development notes

- **RPC keys:** an RPC URL may carry an API key. The app shows only its host. For your own testing, set the URL in Settings; nothing in the build reads a key.
- **Safe's service through a key** (only if keyless writes stop working): `SAFE_API_KEY=... VITE_SERVICE_PROXY=/safe-service npm run dev` routes the app's writes through the dev server, which adds the key. It's development only and never bundled.
- **Icons:** `npm run icons` renders the PNG icons from `docs/brand/mark.svg`.
