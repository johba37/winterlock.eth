<h1><img src="docs/brand/plate.svg" alt="winterlock.eth" width="340"></h1>

**Winterlock gives a Safe owners whose signatures rest on hash functions alone,** signatures a quantum computer can't forge. The Safe keeps its address, and Safe's app and Transaction Service keep working: only the owners change. It's a **research prototype: unaudited, on Sepolia only.** To report a vulnerability, see [SECURITY.md](SECURITY.md).

- **Try it:** [winterlock.eth](https://winterlock.eth.limo) has the browser extension, the board's firmware, and a check of how a wallet or a Safe would stand against an attacker who can derive private keys from public keys.
- **What is proved and what is tested,** claim by claim, with what each claim assumes: [docs/claims.md](docs/claims.md). The proofs, piece by piece: [winterlock.eth/proof](https://winterlock.eth.limo/proof/).
- **Every decision, measurement and open question:** [docs/decisions.md](docs/decisions.md). What building it showed, with the numbers: [docs/findings.md](docs/findings.md).

## How it works

Each person's owner is a small proxy in front of **AdminOwner** (`contracts/src/safe/AdminOwner.sol`). The Safe counts it like any other owner, and Safe does the k-of-n.

- **The admin key** (leanSphincs-f, from the person's 12 words) only manages the owner's keys: it sets each of three device slots to a key or empties it, and it can replace itself. It lives on an old Android phone kept offline (`android/`), on the board (`hardware/board-signer/`, over USB), or, to try Winterlock, in the browser; moving it from the browser to a device later is being built ([#14](https://github.com/winterlock-eth/winterlock/issues/14)).
- **Device slots 1 to 3** each hold one device's key (leanSphincs-f, made in that browser, not from the 12 words). A device key signs two things: for each Safe, a tree of one-time keys (WOTS), which then sign the Safe's transactions, two keys per nonce; and the Safe's messages for dapps. Emptying or refilling a slot ends everything its earlier key signed. The browser extension keeps its device key and trees in the browser.
- **The extension** (`app/`, Chromium) proposes and confirms through Safe's Transaction Service. It can set up a 1-of-1 Safe for one person (the "Winterlock Wallet"), and sites use it as their wallet through EIP-6963.
- **The relayer** (in a repository of its own, private for now) sends the transactions, since a Safe with only hash-based owners has no ordinary key to pay gas with. The Safe pays it back through Safe's own gas refund, in USDC or ETH.

An owner's transaction signature is about 1.8 KB, and checking it costs about 71,000 gas, against about 6,000 for an ECDSA owner's (at the extension's tree height of 10: `app/src/lib/refund-gas.ts`, measured in `contracts/test/integration/SafeRefundGas.t.sol`). One contract checks every one-time key, and one every admin key and device key; on Sepolia, Arbitrum Sepolia and OP Sepolia, at the same addresses:

| Contract | What it does | Address |
|---|---|---|
| AdminOwner | the owner's code, behind each person's proxy | `0xE84aFA7209adE375D34b3BC64c03158Cf3e71eA8` |
| WotsVerifierD6 | checks one-time keys' signatures | `0xE26788f72565bFf28a5Cc7a34a82585203E8e6d2` |
| LeanSphincsFVerifier | checks admin keys' and device keys' signatures | `0x065259C4799A415065184B1e4d622517859A2adf` |

Their addresses depend only on their code, through CREATE2 and the deterministic deployment proxy, so they are the same on every chain. A person's proxy is deployed the same way, so its address follows from the first admin key (`contracts/script/DeployAdminOwner.s.sol`).

### The earlier owners

Before AdminOwner came owner v2 (`WinterlockOwner`) and the combined owner (`CombinedOwner`), each with its factory. They stay deployed on Sepolia, but nothing here signs for them any more, and the exposure check reads them as contracts it doesn't recognise. Their sources and tests, the command-line signer for them, and what went before them (the Kernel validator, the protocol key owner, the EIP-8141 frame accounts and the benchmarks) are at the tag [`pre-cleanup-2026-12`](https://github.com/winterlock-eth/winterlock/tree/pre-cleanup-2026-12).

## Files

| Path | What it is |
|---|---|
| `contracts/` | The contracts (Foundry): AdminOwner and its two verifiers, the verifiers they grew from, the SPHINCS- project's standard owner and verifiers (vendored), their tests and deployment helpers |
| `app/` | The browser extension (Chromium, Manifest V3) on the core in WebAssembly; `app/README.md`, `app/extension/README.md` |
| `android/` | The admin app for an offline Android phone (Kotlin, the core over UniFFI); `android/README.md` |
| `hardware/board-signer/` | The board: ESP32 firmware, its logic as a library, and a virtual board in WebAssembly; its README |
| `core/`, `core-wasm/` | The keys' cryptography and rules in `no_std` Rust, for the browser, the board and the phone, and its WebAssembly bindings |
| `formal/` | Machine-checked proofs in Lean, one project each: `wots` and `wots-evm` (the one-time keys' verifier), `lsf` and `lsf-evm` (the admin keys' verifier), `owner` and `owner-evm` (AdminOwner), `keylog` (key logs), `joint` (the proofs joined), `device` (the devices' rules, from their Rust code); and `system`, a model of the whole system searched up to a bound, not proved |
| `exposure/` | The exposure check: a TypeScript library on viem and the page at winterlock.eth/check; `exposure/README.md` |
| `signer/` | The Python reference and the tools that write the shared test vectors; `signer/README.md` |
| `docs/` | `claims.md`, `decisions.md`, `findings.md`, `overview.md` (one page), `notes/` (longer design notes), `brand/` (mark, lockups, colours) and `gas/` (our gas measurement for the comparison: the method, its scripts and the raw data) |
| `index.html`, `fonts/`, `design/`, `wallet/`, `security/`, `compare/`, `how-it-works/`, `docs-site/`, `freeze/`, `freeze-or-fork/`, `proof/`, `board/`, `extension/` | The site at winterlock.eth: the home page, its fonts, the design system's copy the pages load, the wallet, security and comparison pages, how it works, the docs overview and glossary (served at `/docs/`), the freeze scenario, freeze or fork, the proofs, the board's flash page and the extension's page |
| `build-site.sh` | Assembles the site to publish |
| `Cargo.toml` | The Rust workspace: `core/`, `core-wasm/`, the board's `logic/` and `wasm/`, and `android/`'s crates, with one `Cargo.lock` and `target/` |

## Build and test

```sh
(cd contracts && ./setup.sh && forge test)        # setup once: submodules, and Safe v1.4.1 and v1.5.0 built with their release settings
cargo test -p winterlock-core                     # the core; core/check.sh builds it for all three targets
(cd app && npm ci && npm run wasm && npm test)    # the extension; npm run extension:zip packs it
(cd relayer && npm install && npm test)
(cd exposure && npm install && npm test && npm run build)
(cd hardware/board-signer/logic && cargo test)    # the board's flows; firmware/build-release.sh builds the release images
(cd android && ./gradlew assembleDebug testDebugUnitTest)
(cd formal/owner-evm && lake exe cache get && lake build)   # the projects on Mathlib (wots, wots-evm, lsf-evm, owner-evm); the others need only lake build
./check-proofs.py                                 # every proof and its axioms, the proved bytes, and the code on Sepolia; CI runs it when a push to main changes what it checks
python3 docs/check-claims.py                      # every file, theorem and test docs/claims.md cites exists; CI runs it and every line here but android's and formal/'s (.github/workflows/tests.yml)
(cd signer && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && .venv/bin/python -m unittest discover -s tests -t .)
```

Each folder's README has the rest: end-to-end tests, live runs on Sepolia, and what each needs installed.

On chains with Glamsterdam's pricing of new state (Sepolia since October 2026), deploy with `--skip-simulation --slow --gas-estimate-multiplier 120`: Forge's own simulation still prices the old way and would set gas limits too low.

## The site

`build-site.sh` assembles the site in an empty folder, so nothing else in the repository is published: the home page with its fonts, `design/`, `wallet/`, `security/`, `compare/`, `how-it-works/`, `docs-site/` (as `docs/`), `freeze/`, `freeze-or-fork/`, `proof/`, `board/` with the firmware images that `board/release.json` names (from `BOARD_IMAGES`, or else from the GitHub release, checked against their SHA-256), `extension/`, and the exposure check, built, in `check/`. The extension's zip stays on its GitHub release, because eth.limo serves no `.zip` files; the build checks it there.

```sh
./build-site.sh && (cd site-dist && python3 -m http.server 8000)   # then open http://localhost:8000
```

The pages make no requests to other servers, so the site works from any IPFS gateway, or from `ipfs://` in Brave. The check reads a wallet or Safe from an RPC endpoint and Safe's Transaction Service, and from nowhere else.

**Publishing to winterlock.eth:**
1. Pin the built folder to IPFS, with a pinning service or a local node (`ipfs add -r --cid-version 1 site-dist`), and note its CID (`bafy…`). Two pinning services keep it up if one drops it.
2. Set the name's content hash to `ipfs://<CID>` with the manager wallet, on [app.ens.domains](https://app.ens.domains) or with the resolver's `setContenthash`. This needs a little mainnet ETH for gas.
3. Check it at <https://winterlock.eth.limo>.

Every change gives a new CID, so each update repeats steps 1 and 2.

## Licenses

Winterlock's own code and documentation: MIT, see [`LICENSE`](LICENSE). The contracts also carry SPDX headers. Vendored code keeps its own licence files (`contracts/src/vendor/`, `contracts/test/vendor/`).

Fonts, each licensed under the SIL Open Font License 1.1 (see `fonts/OFL-*.txt`): Atkinson Hyperlegible Next and Atkinson Hyperlegible Mono, © The Atkinson Hyperlegible Next Project Authors; Bricolage Grotesque, © 2022 The Bricolage Grotesque Project Authors; DM Mono, © 2020 The DM Mono Project Authors.
