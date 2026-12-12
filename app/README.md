# Winterlock signer app

The signer without a terminal: a browser app, and a Chromium extension, for members of a Safe whose owner is an AdminOwner (`contracts/src/safe/AdminOwner.sol`). An admin key of 12 words manages the owner: it puts device keys into the owner's three slots and takes them out again. This browser holds one device key, with one-time keys for transactions. The app runs on desktop browsers and on phones, and signs with the Rust core (`core/`) compiled to WebAssembly. Design: [docs/notes/signer-app.md](../docs/notes/signer-app.md). First build: decisions.md, "2026-11-07: the signer app, first build".

**Research prototype, Sepolia by default.** The contracts are not audited.

## What it does

- **Set up this browser:** choose where the admin key lives: an offline phone (the Android admin app), the board, or this browser itself (12 new words, three of them checked). The app reads the admin key and shows the owner it gives, makes this browser's device key, and asks the admin key to put it into a slot (an admin operation, signed on the admin device). Browsers that share an admin key share its list of admin operations through the relayer, which keeps one operation per number (#28).
- **Join a Safe:** shows the owner address and the steps for the Safe's owners in Safe's app; once the owner is among the Safe's owners, the relayer sets the owner up on that chain and enrols this browser's key tree for the Safe (height 10: 1,024 one-time keys, two per nonce, for 512 transactions), in one transaction.
- **The Winterlock Wallet:** each owner's own 1-of-1 Safe, at an address known before it exists (`src/lib/solo.ts`). It can be funded there first; the first transfer has the relayer create it.
- **Transactions:** the Safe's queue from Safe's Transaction Service, decoded (ETH, ERC-20 transfers, anything else marked raw); confirm; propose an ETH or ERC-20 transfer; reject a pending one (a cancel at its nonce, 0 ETH from the Safe to itself, as Safe's app makes it; confirmed instead if it exists already), signed with the nonce's other one-time key. Once confirmed, the relayer sends it, and the Safe pays it back through Safe's refund fields, at a price quoted before anyone signs. ETH or tokens to a Winterlock owner contract are refused before anything is signed: it can't receive ETH or move tokens.
- **Dapps in the extension:** a site finds Winterlock in its list of wallets (EIP-6963) and asks the side panel. The member connects it to one of their Safes once; each transaction it asks for is reviewed and sent through the relayer, and its `personal_sign` and `eth_signTypedData_v4` messages are signed for a 1-of-1 Safe and checked with the Safe (EIP-1271) first. Changing networks requires a new approval. See extension/README.md, "Dapps".
- **Settings:** the RPC URL per chain, the relayer, and whether this browser's storage is persistent.

**Keys follow [ERC-8499](https://eips.ethereum.org/EIPS/eip-8499)** (Hash-Based Key Derivation from BIP-39, a draft): the admin key comes from its 12 words, a device's key and key trees from its own random root (decisions.md, D15).

**The earlier setup** (before AdminOwner: a member's device key from a 24-word recovery phrase, or a board as the member key, under the combined owner) is no longer supported (#18). A browser that holds one shows "The earlier setup" on every route, with its owner and a link to the last release that signs for it (extension 0.1.0), and can only start again: that deletes the earlier records from this browser, after a second click. The owner contracts stay on-chain and keep working.

## With a board

The board can be the admin device (firmware 0.2.0 and newer): it makes or recovers the 12 words, shows the owner its admin key gives, and shows and signs each admin operation after the member confirms on it. The app talks to it over USB during setup and whenever it asks for an admin operation.

**The link** (`src/board/`): one transport interface with two implementations. **Web Serial** (`serial.ts`, Chrome, Edge and Brave on a computer, up to date: Brave 1.80 lost the port as it opened, 1.99 works): the chooser lists the usual USB serial chips (CP2102 `10c4:ea60`, CH340 `1a86:7523`, CH9102 `1a86:55d4`, FTDI `0403:6001`), or every port on request; 115200 baud; DTR and RTS low; an unplugged port's link closes, and when the same port comes back the app opens it again. **The virtual board** (`virtual.ts`): the board's own logic (`hardware/board-signer/logic`) in WebAssembly (`hardware/board-signer/wasm`) in a worker, its flash in IndexedDB, its randomness from `crypto.getRandomValues`. The client (`client.ts`) speaks PROTOCOL.md: frames found among the bootloader's text by the magic and both CRCs, an id per request, BOOTED (the board restarted: what it was doing is dropped), no timeout on the requests that wait for the member, retries on the short ones. It still speaks the member role's requests too (`GAS_KEY`, `TREES`, `ENROL`, `SIGN`), which the app no longer sends, until the firmware drops that role.

**The virtual board** is a development board whose keys live in the browser, and the page labels it so. Only the dev server, the tests and a build with `VIRTUAL_BOARD=1` have it: `npm run build` leaves it out, its WebAssembly and worker included (decided 2026-11-11). The page draws its 128×64 screen and its buttons (keys: ← and →, ↓ or B for both held) and can restart it. Its flash is saved sector by sector in a strict-durability IndexedDB transaction after each request or button press, and only then does what the board sent reach the app, so a signature never leaves before its key log record is stored. One virtual board runs per browser profile: its worker holds a Web Lock, and a second tab's board doesn't start. It runs without the test hooks.

## Run

```sh
cd app
npm ci
npm run wasm        # builds core-wasm/ and the virtual board into src/wasm/ (needs the wasm32 target and wasm-bindgen-cli 0.2.130)
npm run dev         # http://localhost:5173
```

The core's bindings are in `core-wasm/`, a separate crate, so `core/` stays `no_std` and free of wasm-bindgen. The virtual board's are in `hardware/board-signer/wasm/` for the same reason.

## Test

```sh
npm test            # unit tests: vitest, fake-indexeddb, the WebAssembly in Node
npm run typecheck
```

The unit tests cover the Python vectors through the app's encodings, the key log store (record, then sign), two and three tabs racing for one key, the stale-log check against a copied browser, the admin key in this browser and the owner's list of admin operations, what the app answers dapps (`test/dapp.test.ts`), what the extension's side panel answers pages (`test/dapp-ext.test.ts`), and dapps through WalletConnect against a stand-in WalletKit (`test/walletconnect.test.ts`). With a board: the link's frames, CRCs and payloads against the Python client's (`hardware/board-signer/tools/frame_vectors.py`), the board as an admin device against the firmware's vectors, and the virtual board through the board client (`test/board.test.ts`, the member role's flow until the firmware drops it).

**The earlier setup** (no chain; spends nothing): `npx playwright test e2e/earlier-setup.spec.ts`. A browser holding a record of the earlier setup, with a recovery phrase or with a board, is told on every route that it is no longer supported, and starts again only after a second click.

**AdminOwner, locally** (spends nothing; the join, signing and browser tests run on a local copy of Sepolia in anvil (below) and run the relayer's build against it, with a stand-in for Safe's service; build the relayer in its own repository (private for now) and set `RELAYER_BUILD` to its `dist/relayer.js` (`e2e/relayer.ts`), and the phone example with `cargo build --release -p winterlock-admin-tool --example phone`):

```sh
E2E_PORT=5291 \
npx playwright test e2e/admin-setup.spec.ts e2e/admin-board.spec.ts e2e/admin-join.spec.ts e2e/admin-ops.spec.ts e2e/admin-sign.spec.ts e2e/admin-browser.spec.ts e2e/admin-solo.spec.ts e2e/admin-batch.spec.ts
```

- `admin-setup`, `admin-board`: the setup with the phone example, and with the virtual board, as the admin device.
- `admin-join`, `admin-sign`: a Safe joined through the relayer; transfers proposed, confirmed and sent through it.
- `admin-ops`: two browsers with the same 12 words. A second browser paired after the first, before the first has joined a Safe, asks for operation 2 into slot 2 (the first one's answer is at the relayer), and joins a Safe with the first one's operation from there. Two browsers that pair at the same moment both ask for operation 1; the second to hand its answer to the relayer is told so, pairs again as 2, and both join one Safe (#28).
- `admin-join` also goes back from the pairing screen twice, with other words first, and is asked for operation 1 each time; the phone's answer to an earlier try is taken, and the Safe is joined (#27).
- `admin-browser`: the admin key in this browser. 12 new words, three of them checked; the pairing signed here; a 1-of-1 Safe joined and a transfer sent through the relayer; then the words, moved to a fresh browser once the first is gone, give the same owner, that browser pairs as slot 2, and its home recommends moving the admin key to a phone or board. With `E2E_DIR`, screenshots of its screens at the side panel's size.
- `admin-solo`: a member's own Safe, shown as their Winterlock Wallet (`src/lib/solo.ts`). The 1-of-1 Safe's address is known before it exists and checked against Safe's factory. It is funded at that address. The first transfer has the relayer create the Safe with the setup, quotes the transfer with that debt, and hands the signed transfer to the relayer at once, with no proposal at Safe's service. Then a second transfer, and the words, moved to a fresh browser once the first is gone, joining the same Safe as slot 2.
- `admin-batch`: a Safe's batch of dapp calls (`src/lib/batch.ts`). Sites' requests reach the panel's queue through `src/lib/dapp-ext.ts`, called in the page (the dev server serves the module). One site's two transactions and its `wallet_sendCalls` go in the batch; another site's transaction joins only past the warning; a site rejected three times is refused without asking until the member allows it again. On the batch's screen one call is removed and its site told no; the member's own Safe is created, and the batch is quoted, signed once and sent as one delegatecall to MultiSendCallOnly. Each site gets its answer, and `wallet_getCallsStatus` says 200. A call in the batch is still there after a reload. A Permit2 allowance above the token supply carries the same warning in the request and in the saved batch.

**A site and the extension, locally** (spends nothing): `e2e/extension-dapp.spec.ts`, in Chromium with an extension package (`EXTENSION_DIR`, as extension/README.md builds it), on the same fork and relayer build. A test page finds Winterlock through EIP-6963. With no side panel open it gets Sepolia and no accounts; asking to connect opens the panel, where the member connects the site to the Winterlock Wallet. The page's transaction has the relayer create the wallet, then is quoted, signed and sent, and the page gets its hash. Its `personal_sign` and `eth_signTypedData_v4` signatures are checked by the page with the Safe's `isValidSignature`, through the provider. One request opens automatically and the member rejects it. Another arrives while the member fills in a transfer, waits in the bar and returns the member to the form after rejection. When the member disconnects the site, the page hears `accountsChanged`.

```sh
EXTENSION_DIR=... E2E_FORK_URL=https://ethereum-sepolia-rpc.publicnode.com SAFE_141_BUILD=... WINTERLOCK_PYTHON=../signer/.venv/bin/python \
  xvfb-run -a npx --no-install playwright test -c playwright.extension.config.ts extension-dapp
```

**A dapp through WalletConnect, locally** (spends nothing on Sepolia): `e2e/extension-walletconnect.spec.ts`, on the same fork and relayer build, with a package built with `VITE_WALLETCONNECT_PROJECT_ID` and a dapp on Reown's own SDK (`@walletconnect/sign-client`) in the test process, through the live relay. The dapp's link is pasted on the home of an extension tab, and the member connects it to the Winterlock Wallet. Its session has that address on Sepolia, without the batch methods. Its transaction has the relayer create the wallet, then is quoted, signed and sent, and the dapp gets its hash. Its `personal_sign` and `eth_signTypedData_v4` signatures are checked with the Safe's `isValidSignature`. A request waiting while the page reloads shows again and is signed once; one is rejected; the member disconnects, and the dapp hears `session_delete`. The page reaches no WalletConnect or Reown server but the relay.

```sh
EXTENSION_DIR=... E2E_FORK_URL=https://sepolia.gateway.tenderly.co WINTERLOCK_ENV_FILE=... \
  xvfb-run -a npx --no-install playwright test -c playwright.extension.config.ts extension-walletconnect
```

**Sepolia, without the network** (#57): the specs that need Sepolia start anvil from a saved state (`e2e/sepolia-state.ts`), with Sepolia's chain id and, at Sepolia's addresses, Winterlock's verifiers deployed from their pinned creation code, AdminOwner's code, Safe's v1.4.1 release, Multicall3, Permit2, WETH and USDC, and a stand-in for Chainlink's ETH/USD feed (a fixed price at the block's time). Safe's contracts and the tokens are copied from Sepolia, byte for byte (`e2e/sepolia-copy.json`, written by `node e2e/sepolia-copy.ts <Sepolia RPC>`): the app and the relayer check Safe's code by its hash. Playwright's global setup builds the state into `e2e/.state/` when it is missing or one of its inputs changed; `npm run e2e:state` builds it by hand. ENS names don't resolve there (`readable-calls` answers its one name in the page). `E2E_FORK_URL` unset or `state` runs on it; an RPC URL there has anvil fork Sepolia at its latest block instead, to check the specs against Sepolia itself. A public RPC can fail a fork: `ethereum-sepolia-rpc.publicnode.com` sometimes answers "block not found" for its own latest block, and anvil then doesn't start. A fork pinned to a block lasts minutes: some of that endpoint's nodes serve state only for the last 128 blocks or so (December 2026), and the relayer refuses a price older than 3 hours.

**Workers** (#58). Playwright defaults to four workers. Most files run their tests together, sharing a local chain and relayer. In the full regression run, Playwright can split the independent cases in `admin-move` and `admin-ops` across workers. Each group starts its own chain and relayer on free ports. The virtual board and phone state are per test. Use `--workers=1` for serial execution. The live runs (`*-live.spec.ts`) are a project of their own with one worker: they pay from one funding key and share `E2E_DIR`. The specs import `test` from `e2e/fixtures.ts`, which closes every browser context a test opened when it ends, so that no page keeps reading a chain or relayer its spec has stopped.

See [Companion only](../docs/companion.md) for the offline phone test profile and its limits.

### Browser regression checks on a trusted second host

Keep a separate checkout on a trusted Linux machine. Run only a reviewed commit there.
Use a prebuilt relayer outside the public checkout. The machine needs neither access to the private
repository nor a funded account. Keep this machine separate from public pull request runners.

Use Node 24, Rust 1.98.1 with the wasm32-unknown-unknown target, wasm-bindgen-cli 0.2.130
and Foundry 1.9.0. On Linux with the required browser libraries already installed, use the
headless option below. In `app/`, install the browsers matching the lockfile.

```sh
npm ci
npx --no-install playwright install chromium firefox
export RELAYER_BUILD=/absolute/path/to/dist/relayer.js
E2E_HEADLESS=1 E2E_WORKERS=7 scripts/regression.sh full
```

The script rebuilds dependencies, the WebAssembly and the phone example. It prints the checked-out
commit and relayer build hash. It uses the saved Sepolia state and temporary virtual-board packages,
leaving the unpacked extension untouched. The example runs seven web workers alongside one worker
for the Chromium and Firefox packages. The web worker default is three. Headless runs keep all
test cases and omit whole-desktop captures. For those captures, leave `E2E_HEADLESS` unset
on a host with Xvfb, xauth and ffmpeg. Use `E2E_PORT` to select a free
dev server port. Concurrent runs on one host need separate worktrees and ports. After a UI-only edit
on a prepared host, `REGRESSION_PREPARED=1 scripts/regression.sh smoke` reuses the installed modules,
Wasm and phone example. Use `scripts/regression.sh extension` to run the packages alone.

To trigger a reviewed commit from another machine, provision a clean, dedicated clone on the
host's main branch with the tools above. Adjust the SSH alias and paths to match that host.
The remote command fetches only main, checks that the requested revision is on it, requires a
fast-forward and takes a lock for the entire run. It exits with the suite's result.

```sh
revision=$(git rev-parse HEAD)
ssh runner "cd winterlock && RELAYER_BUILD=\$HOME/relayer/relayer.js app/scripts/regression-main.sh $revision"
```

| Run | Coverage |
|---|---|
| Branches and pull requests, `node e2e/ci.ts public` | Partial smoke subset with no private dependencies. The job summary lists omitted paths. |
| App changes on main, `scripts/regression.sh smoke` | Trusted smoke tests with the private relayer, plus packaged Chromium and Firefox. |
| Nightly and manual full runs on main, `scripts/regression.sh full` | All local browser tests with the relayer, plus the same packaged tests. |

Trusted GitHub jobs in this public repository require the read-only relayer deploy key in `RELAYER_REPO_KEY`. A missing
dependency, missing result, skipped test or flaky result fails the selected browser checks.
See `playwright-report/<tier>/index.html` and `test-results/ci-<tier>.json` for each suite,
including the separate `extension` report. The live WalletConnect relay, live Sepolia, physical
devices and store screenshots are outside these gates. Run the separate type and unit checks
with `npm run typecheck` and `npm test`.

**Live, on Sepolia** (spends test ETH; each step runs once and is skipped on a re-run):

```sh
E2E_DIR=/some/scratch/dir \
WINTERLOCK_ENV_FILE=../contracts/bench/bundlers/.env \
WINTERLOCK_PYTHON=../signer/.venv/bin/python \
RELAYER_URL=https://… \
npx playwright test e2e/admin-extension-live.spec.ts
```

- `WINTERLOCK_ENV_FILE` needs `ALCHEMY_API_KEY` and `FRESH_EYES_GAS_KEY` (a funded Sepolia account).
- `E2E_DIR` gets the run's state, the browser profiles, throwaway words and test keys. Keep it out of the repository.
- `e2e/admin-extension-live.spec.ts` runs the AdminOwner path live, with the phone example as the admin device and `RELAYER_URL` naming the live relayer. The browser joins a fresh 1-of-1 Safe through the relayer, then signs a transfer and hands it to the relayer. It also makes a 2-of-3 Safe of the same owner and two ECDSA keys. It stops past 0.02 ETH.
- `e2e/admin-solo-live.spec.ts`: a fresh browser from setup to a sent transfer with no screen of Safe's app, through `RELAYER_URL`. The admin key is in the browser, and the member's own Safe (their Winterlock Wallet) is funded at its address before it exists, then created by the first transfer's setup. It stops past 0.01 ETH.
- The Python signer plays the Safe's other member. It reads `SAFE_API_KEY` from the same file; the app uses no key.

## Build

```sh
npm run build       # WebAssembly, type check, then dist/
npm run extension   # the same, as a Chromium extension in dist-extension/ (extension/README.md)
```

`RELAYER_URL=https://… npm run extension` (or `build`) makes that relayer the build's default, which a member can still change in Settings; without it the default is a relayer on this machine (`http://127.0.0.1:8547`). The address is a build setting, not written into the repository.

`CHAINS_ON=421614,11155420` switches on chains that `src/lib/chains.ts` keeps off, for a local build, the dev server or a test run: Arbitrum Sepolia and OP Sepolia stay off by default until the relayer serves them (#64). Safe's app and Transaction Service serve neither, so there the relayer's queue is the only queue. `CHAINS_ON` accepts testnets only.

The [production release checklist](../docs/production.md) covers Ethereum (1), OP Mainnet (10) and Arbitrum One (42161). `MAINNETS_ON=1,10,42161` selects those networks for a production build, or list a subset. The build excludes testnets and requires an HTTPS `RELAYER_URL`, digests for both settled standards, verified deployment entries in `contracts/production.json`, and matching core addresses and proof bytes. The digests record human signoff. The build does not query deployed bytecode.

The testnet and mainnet ERC-7730 clear-signing registries come from the [same pinned upstream commit](https://github.com/ethereum/clear-signing-erc7730-registry/tree/39ec54235d61581ada2ce7db92a2b50703e729a4). Each build loads only the appropriate registry. Without a matching descriptor the app falls back to its other decoders or raw calldata. To refresh them together from a reviewed checkout, run these commands from `app/`.

```sh
node scripts/erc7730-extract.mjs "$REGISTRY_CHECKOUT" "$REGISTRY_COMMIT"
node scripts/erc7730-extract.mjs "$REGISTRY_CHECKOUT" "$REGISTRY_COMMIT" 1,10,42161
npm test -- test/erc7730.test.ts
```

`LIVE_CODE=1 npx vitest run test/live-code.test.ts` checks Safe v1.4.1 contracts on all configured chains and Winterlock contracts on testnets. Also set `LIVE_MAINNET_CODE=1` after deployment to check Winterlock contracts on all three mainnets.

`dist/` is a static site. Its Content Security Policy allows scripts only from the app itself; nothing loads from another server at run time, and there is no analytics. RPC endpoints, Safe's service and the relayer are the network peers, and WalletConnect's relay (`wss://relay.walletconnect.org`) for dapps in another browser or on a phone. A build has WalletConnect only with `VITE_WALLETCONNECT_PROJECT_ID`; the ID isn't in the repository (extension/README.md, "Dapps through WalletConnect").

## Published until 2026-12-09

**`app.winterlock.eth`** served the build of commit `2826e6a` (the combined owner, with leanSphincs-f keys; for a board, firmware 0.1.5) until 2026-12-09, when its content hash was cleared: the extension replaces it (extension/README.md), and the name now resolves to nothing. The build stays on IPFS under its hash, `bafybeietxefhe4a6sjejped3se7fg5ig7huace3sjgtkyyz4ibfp2b4c5q`, for as long as a node keeps it.

To check that the hash comes from this code, build that commit in any folder and hash `dist/` with [kubo](https://docs.ipfs.tech/install/command-line/). The build holds WalletConnect's project ID, which isn't in the repository: it is the 32-character hex string in the published `assets/index-*.js` (`const …="<the ID>"`, just before WalletConnect's state).

```sh
git worktree add <a folder> 102d703 && cd <a folder>/app && npm ci
VITE_WALLETCONNECT_PROJECT_ID=<the ID> npm run build
ipfs add -r -n -Q --cid-version=1 dist
```

Two clean builds in different folders gave the same `dist/` and hash; a build on another machine hasn't been compared yet. The build used rustc 1.98.1, wasm-bindgen 0.2.130, Node 24.14.0 and kubo 0.43.1. The build of `d33a6ce` only gives its hash in the folder it was made in: the core's WebAssembly there holds the paths of six of its source files (`strings` on its `assets/core_bg-*.wasm` names the folder, before `/core/src/`).

**Since `4cd616f`,** the folder doesn't matter. The Rust crates the app builds (`core/`, `core-wasm/`, the board's `logic/` and `wasm/`) are one Cargo workspace rooted at the repository's root (`Cargo.toml`), so cargo hashes their paths from the root, not the folder, into the symbols' names and the order of the code, and their source paths read `core/src/…`; `scripts/build-wasm.sh` maps the checkout's root to `/winterlock` and cargo's home to `/cargo` for any other path. Two clean builds in different folders gave the same `dist/` and hash, and both WebAssembly files, the core's with its function names and the virtual board's, the same in every section.

The site's storage belonged to its origin. A browser that used it keeps its device keys under `app.winterlock.eth.limo`, but no page there reads them any more; the build served from another address starts empty.

## Rules it keeps (docs/notes/signer-app.md, "Risks a browser adds")

- **Storage:** the device key and its key log (and, with the admin key in this browser, its 12 words' seed) live in IndexedDB. The keys are encrypted with the member's password (decision 3: `src/lib/vault.ts`, `src/lib/sealed.ts`, `src/screens/lock.tsx`): the device key's seed, each tree's salt, the admin key's seed and a setup under way. A record of the earlier setup (a device key from before AdminOwner) is not sealed; nothing uses it. The key log, the admin operations and the rest are stored as they are: they hold no key, and must never be lost or rolled back. The app locks after an hour without input, and nothing signs while it is locked. The extension keeps the unlocked key in `storage.session` (memory only) until then (with the side panel closed too: an alarm wakes the extension's background script, which drops the key); the web app keeps it in page memory only, so a reload locks. The app asks for persistent storage.
- **iOS:** no device key unless the app runs installed (standalone). The install steps are in the app.
- **Record before signing:** every one-time signature is recorded in a strict-durability IndexedDB transaction, completed, under a Web Lock for the device key, before the core signs. The core signs only from a store that already holds the use (`core-wasm/src/lib.rs`, `src/lib/keylog.ts`).
- **Stale-log check:** before every one-time signature, the app compares the signatures of this device's key tree in the relayer's queue, at Safe's service when it answers, and in the Safe's executions on-chain (a scan of its logs) with its key log, and refuses if any is missing (`src/lib/stale.ts`).
- **The relayer first** (#47): a proposal or confirmation is recorded in the relayer's queue before it goes anywhere else, then copied to Safe's service for co-owners who use Safe's app. Reads ask both queues and merge them. So the app keeps quoting, signing, proposing and confirming when Safe's service doesn't answer; it stops when the relayer's queue doesn't (`src/lib/queues.ts`).
- **Sites ask, the member decides** (the extension): a site is connected, and each of its transactions and messages signed, only once the member approves it in the side panel. Its origin is the browser's word for the page's top frame, never what the page says; frames inside a page get nothing. A message signature is recorded against the stateless key's budget before it is made, and the Safe must accept it (EIP-1271) before the site gets it.
- **One admin operation per number:** a browser keeps its owner's list of admin operations (`putOp`, one IndexedDB transaction) and shows a request only once the list holds it. Going back and pairing again is the same operation under the same number. Its other browsers share the list through the relayer: each answer is handed in at once, and the relayer's list is read before a number is picked; an answer the relayer refuses because another browser's operation holds the number first is never used (formal/keylog/README.md).
- **Heavy work in workers:** keys, trees and signatures run in Web Workers, with progress. An admin key kept in this browser is loaded only into a short-lived worker, terminated once it has signed.

## Development notes

- **RPC keys:** an RPC URL may carry an API key. The app shows only its host. For your own testing, set the URL in Settings; nothing in the build reads a key.
- **Safe's service through a key** (only if keyless writes stop working): `SAFE_API_KEY=... VITE_SERVICE_PROXY=/safe-service npm run dev` routes the app's writes through the dev server, which adds the key. It's development only and never bundled.
- **Icons:** `npm run icons` renders the PNG icons from `docs/brand/mark.svg`.
