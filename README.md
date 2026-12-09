<h1><img src="docs/brand/plate.svg" alt="winterlock.eth" width="340"></h1>

**Winterlock lets a team's Safe be controlled by hash-based signatures instead of ECDSA.** These are signatures a quantum computer can't break, and the Safe, Safe's app and dapps keep working. It's a **research prototype: unaudited, testnet only.** To report a vulnerability, see [SECURITY.md](SECURITY.md).

**Start here:** the [one-page overview](docs/overview.md) covers how it works, the numbers and what's live.

**What is proved and what is tested,** claim by claim, with what each claim assumes: [docs/claims.md](docs/claims.md).
`./check-proofs.py` rebuilds every proof, prints each main theorem's axioms, and checks that the contracts and the
code on Sepolia are the bytes the proofs are about.

- **Teams:** each member's owner contract is an owner of a [Safe](https://safe.global). Safe does the k-of-n, and teams keep Safe's app and Transaction Service.
  - **One-time keys** (WOTS) sign transactions.
  - **A stateless key** (leanSphincs-keccak) signs messages, certifies new key trees and brings a member back after a lost device. In owner v2 this is **the member key**, from the recovery phrase; it can also certify **device keys** for a member's other devices, which sign without holding the phrase and can be revoked on-chain.
  - **An existing Safe can switch in place,** swapping its owners one at a time without moving funds.
- **Individuals:** an ERC-7579 validator on ZeroDev Kernel (ERC-4337), with built-in k-of-n.

**Live on Sepolia:**
- Safes with Winterlock owners, through Safe's Transaction Service and app.
- Dapps over WalletConnect: transactions, sign-in, typed data, Permit2.
- Recovery and moves between devices.
- Owner v2 (this branch): a member signing from a device key without the phrase, that device revoked while a transaction it confirmed was pending, and permits that dapps verify with viem.

All decisions, measurements and open questions are in [docs/decisions.md](docs/decisions.md).

**Try it as a member of a test Safe** (details under [Signer](#signer)):

```sh
python3 -m venv signer/.venv && signer/.venv/bin/pip install -r signer/requirements.txt
signer/winterlock-signer init                                   # your recovery phrase, a three-word check, a passphrase
signer/winterlock-signer address                                # your owner address: list it when creating the Safe
signer/winterlock-signer enroll  --chain sepolia --safe 0x...   # creates your owner contract and certifies a key tree
signer/winterlock-signer connect --chain sepolia --safe 0x...   # use the Safe in a dapp over WalletConnect
# owner v2 (this branch, live on Sepolia): a second device without the phrase
signer/winterlock-signer --home ~/.winterlock-laptop device new --owner 0x... --device 1   # on the new device: key and check code
signer/winterlock-signer device certify --device 1 --key 0x... --chain sepolia             # on the phrase's home: compare the code
```

This repository also holds the site published at winterlock.eth: a static `index.html` with two self-hosted fonts and three images, a static scenario page in `freeze/`, a static page in `proof/` that shows which parts of the core have a proof in Lean, and the exposure check (`exposure/`, built) in its `check/` folder. The landing page and the static pages make no requests to other servers, so it works from any IPFS gateway or from `ipfs://` in Brave. Its check box opens the exposure check, which reads a wallet or Safe from an RPC endpoint and Safe's Transaction Service and from nowhere else.

## Files

| Path | What it is |
|---|---|
| `index.html` | The landing page: markup, styles and the check box's script |
| `img/` | The landing page's images: the board's screen, the app and Safe's app |
| `freeze/` | The freeze, a scenario page: what would happen to six kinds of account if private keys could be computed from public keys, step by step, with its sources |
| `proof/` | Proofs, piece by piece: which parts of the on-chain core have a machine-checked proof (`formal/`), and what each states |
| `build-site.sh` | Assembles the published site: `index.html`, `fonts/`, `img/`, `freeze/`, `proof/` and the built exposure check in `check/` |
| `fonts/` | Atkinson Hyperlegible Next and Mono (variable, Latin subset) with their SIL Open Font License texts |
| `docs/brand/` | The look: mark, lockups, colours, and the stencil lettering generator |
| `docs/overview.md` | Winterlock in one page: how it works, numbers, what's live, terms |
| `docs/findings.md` | What building it showed, with the numbers: cost, Safe, dapps, one-time keys, native accounts, signing times |
| `SECURITY.md` | How to report a vulnerability privately, and what's in scope |
| `LICENSE` | The MIT licence for Winterlock's own code and documentation |
| `docs/decisions.md` | Design decisions, gas measurements and open questions |
| `docs/notes/` | Longer notes, such as the message-signing options on the Safe route |
| `docs/ux/` | The MVP proposal for teams and a clickable mockup |
| `contracts/` | The contracts: WOTS verifier, Kernel validator, Safe owner (EIP-1271) with its proxy factory, the protocol key type's verifier and owner, tests, gas benchmarks and testnet tooling |
| `signer/` | A minimal command-line signer for Safe members (Python) |
| `core/` | The signer's cryptography and key rules in `no_std` Rust, for the browser and an ESP32 board, tested against the Python signer's vectors |
| `core-wasm/` | The core's WebAssembly bindings for the app |
| `Cargo.toml` | The Rust workspace of `core/`, `core-wasm/` and the board's `logic/` and `wasm/`: one `Cargo.lock` and `target/` at the root, and the app's WebAssembly the same in any folder |
| `app/` | The signer app: a browser app for members who don't use a terminal, on the core in WebAssembly (Sepolia; see `app/README.md`) |
| `exposure/` | A public-key exposure check: who can sign for a Safe, how its owners would stand against an attacker able to derive private keys from public keys, and whether it replaces the owners that sign. Any other address is read as one signer. A TypeScript library on viem and a static lookup page (see `exposure/README.md`) |
| `hardware/` | ESP32 firmware: a keccak256 benchmark, and a check of the Rust core on the board |

## Contracts

```sh
cd contracts
./setup.sh          # submodules, plus ZeroDev Kernel and Safe v1.4.1 / v1.5.0 built with their release settings
forge test          # all contract tests
./bench.sh          # local anvil, real handleOps txs, gas table from receipts
L2_RPC=https://mainnet.base.org ./bench.sh   # also price them on Base (read-only RPC calls)
./bench/bundlers/run.sh   # bundler acceptance: geth + Alto + Rundler in Docker, real ERC-7562 checks
./bench/bundlers/testnet.sh   # hosted bundlers on a testnet; needs bench/bundlers/.env (keys, funded test key)
./bench/bundlers/multichain.sh   # one Kernel account on Ethereum Sepolia and Arbitrum Sepolia, a tree per chain (D10)
```

Deterministic deployments: the addresses depend only on the code, so they are the same on every chain (`foundry.toml` sets `bytecode_hash = "none"`, so builds don't depend on the checkout path).

```sh
# the Kernel validator and its stateless verifier
forge script script/DeployValidator.s.sol --rpc-url $RPC --broadcast
# Safe route, owner v2: the stateless verifier, the shared WOTS verifier, the owner implementation and its factory
# (once per chain), and with WINTERLOCK_KEY a member's owner
WINTERLOCK_KEY=0x... forge script script/DeploySafeOwner.s.sol --rpc-url $RPC --broadcast
```

On chains with Glamsterdam's pricing of new state (Sepolia since October 2026), add `--skip-simulation --slow --gas-estimate-multiplier 120`: Forge's own simulation still prices the old way and would set gas limits too low, and at its default 130% the v2 implementation's limit would pass the transaction gas cap.

**Owner v2** (device keys, and an approved signature kind for dapps that verify with viem; [design](docs/notes/owner-v2.md)) is deployed on Sepolia and ran live there on 2026-11-06, through Safe's Transaction Service and a dapp over WalletConnect ([results](docs/decisions.md), "Owner v2, live on Sepolia"). Its shared contracts on Sepolia:
- WOTS verifier `0x272138c7D3b508bd510bE5166fbE2461561e410D`
- implementation `0x114caAB223BaccD9BcA92C28ABBCf1edC0C3bCdf`
- factory `0x90835a46Fb205B7f038B0EE46e798ead45a6fA7F`
- the stateless verifier `0x6Dc4DFBccDe0fbeC30b0a4078aB6f45496Fec254`, shared with v1

**The contracts here have moved since** (`b039c1e`, D16): WinterlockOwner takes either stateless key type, leanSphincs or leanSphincs-f, so the leanSphincs implementation and factory have new addresses, next to those of leanSphincs-f and the standard owner (docs/decisions.md, "2026-12-04: owners for leanSphincs-f"). They are not deployed yet.

**The protocol key owner** (`src/protocol/`; docs/decisions.md, "2026-12-05: a verifier for the protocol's leanSPHINCS" and "an owner for the protocol's key type") is a Safe owner whose key is leanVM's leanSPHINCS, the key type of EIP-8141's protocol verifier:
- Before the fork, a contract verifier checks the key's signatures.
- After the fork, the key can sign once to name a checker that asks the protocol (`HASCLAIM`), at the same owner address.
- If the parameters change before then, the old key and a new one sign one update that replaces the key, again at the same address.

It ran on Sepolia on 2026-12-06 with a 1-of-1 Safe and a stand-in checker (`bench/protocol/trial.py`; "the protocol key owner, live on Sepolia"). The verifier is at `0xae98E4Dd5d1aDad296F4c8eE77Bd9cd53BD48BB6`, the owner's factory at `0x25BFbD0564A7b687Ac3508F3A4b50cb9536cebD4`. A research prototype: the app and the board don't make this key yet, since its parameters aren't locked.

**The combined owner** (`src/safe/CombinedOwner.sol`; [design](docs/notes/combined-owner.md); docs/decisions.md, "2026-12-06: the combined owner") joins the two: a main key from the words, which an update replaces at the same address as the protocol key owner's does, and under it devices and one-time keys as in owner v2. A reset after a leak ends everything the old key certified. It ran on Sepolia on 2026-12-06 with a 1-of-1 Safe, from a leanSphincs-f main key to two protocol keys (`bench/combined/trial.py`). The implementation is at `0x85c416d75C20258Eb33450417AA54c81E86C74cC`, the factory at `0x5625B9e35a443A6c4D9c39c42E8b7A3105128d53`. Not in the app or on the board yet.

**On this branch the signer is for v2 only.** v1's contracts stay deployed on Sepolia and keep working, and the earlier test Safes still have v1 owners; for them, use the signer at `main`.

## Signer

A minimal signer for members of a Safe whose owners are Winterlock contracts.
- **Keys:** WOTS and leanSphincs-keccak are implemented natively, checked byte for byte against the Solidity signers and the upstream known answers.
- **Safety:** it keeps a key log that is saved before any signature leaves it, refuses to reuse a key, and computes every hash it signs itself.
- **Service:** it posts to Safe's Transaction Service.
- **Backup:** a 24-word recovery phrase (BIP-39) is the only backup. `init` shows it once and checks three of its words. On the device, the seed is encrypted with a passphrase.
- **One copy of each key log:** a key log is bound to its machine. A copied or rolled-back key log signs nothing, and a move locks the old machine for good.
- **Device keys (owner v2):** the home with the phrase holds the member key (device 0). Up to three more devices each get a device home with its own key, certified and revoked on-chain by the member key, per chain. So the phrase can stay offline while laptops and phones sign.

Each member runs their own signer. It lives in `~/.winterlock-signer`; `--home DIR` (or `WINTERLOCK_HOME`) picks another directory, for example to try several members on one machine.

```sh
python3 -m venv signer/.venv && signer/.venv/bin/pip install -r signer/requirements.txt
signer/winterlock-signer init            # a new signer: write down the phrase, confirm three words, set a passphrase
signer/winterlock-signer address         # your owner address, the same on every chain: give it to whoever creates the Safe
export WINTERLOCK_RPC=https://...        # the chain's JSON-RPC URL
export WINTERLOCK_GAS_KEY=0x...          # the private key of any funded account: it pays for enroll and execute, and isn't an owner
export SAFE_API_KEY=...                  # Safe's Transaction Service API key, from developer.safe.global
```

**The Safe.** Its owners are the members' owner addresses. They don't have to exist on-chain yet: each member's first `enroll` creates theirs. Any way of creating a Safe works, Safe's web app included. With `cast`, from Safe's canonical v1.4.1 deployments (the same addresses on every chain; about 1.5M gas on Sepolia for three owners):

```sh
FACTORY=0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67 SAFE_L2=0x29fcB43b46531BcA003ddC8FCB67FFE91900C762 SALT=$RANDOM
HANDLER=0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99 ZERO=0x0000000000000000000000000000000000000000
SETUP=$(cast calldata "setup(address[],uint256,address,bytes,address,address,uint256,address)" \
  "[0xOWNER1,0xOWNER2,0xOWNER3]" 2 $ZERO 0x $HANDLER $ZERO 0 $ZERO)   # the owner addresses, then the threshold
cast call $FACTORY "createProxyWithNonce(address,bytes,uint256)(address)" $SAFE_L2 $SETUP $SALT --rpc-url $WINTERLOCK_RPC   # its address
cast send $FACTORY "createProxyWithNonce(address,bytes,uint256)" $SAFE_L2 $SETUP $SALT --rpc-url $WINTERLOCK_RPC --private-key $WINTERLOCK_GAS_KEY
```

Then each member enrolls, and the team signs through Safe's Transaction Service:

```sh
signer/winterlock-signer enroll  --chain sepolia --safe 0x...   # once per Safe: certify a key tree; creates your owner if needed
signer/winterlock-signer propose --chain sepolia --safe 0x... --to 0x... --value 0.01   # the value in ETH
signer/winterlock-signer queue   --chain sepolia --safe 0x...   # pending transactions, decoded, with their SafeTx hashes
signer/winterlock-signer confirm --chain sepolia --safe-tx-hash 0x...
signer/winterlock-signer execute --chain sepolia --safe-tx-hash 0x...   # anyone, once enough members have signed
(cd signer && .venv/bin/python -m unittest discover -s tests -t .)   # tests; the on-chain ones skip without anvil and contracts/setup.sh
```

v1's and v2's owner contracts are both deployed on Sepolia. On a chain without them, `enroll` says so, and `enroll --deploy` deploys them once for that chain (four shared contracts in v2: the two verifiers, the implementation and the factory).

**Backup, recovery and new devices.** `status` shows the device state (active, locked or moved) and when the phrase was last checked. It also warns if the key log looks like a copy or a restored backup.

```sh
signer/winterlock-signer backup --check      # check the phrase now and then (status reminds you after 90 days)
signer/winterlock-signer passphrase          # change the seed file's passphrase (--forgot: set a new one from the phrase)

# A new device, and the old one still works: a move keeps the same key trees, with no fee
signer/winterlock-signer move start                                # new device: type the phrase; it shows a move code
signer/winterlock-signer move export --code CODE --out move.json --chain sepolia   # old device: checks its log, locks itself for good, writes the bundle
signer/winterlock-signer move import move.json --chain sepolia     # new device: checks the bundle against the chain and the service

# The old device is lost: restore with fresh trees, one enroll per Safe and chain (about 0.25M gas each; 0.39M on Sepolia)
signer/winterlock-signer init --restore --lost --chain sepolia     # lists the approvals that stop counting
signer/winterlock-signer enroll --chain sepolia --safe 0x...
```

- **The old device turns up again:** it sees it was replaced and refuses to sign or enroll for that Safe, so it can't undo the restore. `enroll --take-over` overrides that, only if the other device is gone for good.
- **Phrase or device compromised:** if someone else may have your phrase or your device, restoring doesn't help. The team replaces your owner in the Safe; `init --restore` explains how.
- **Changing owners** is an ordinary Safe transaction, which the signer decodes and flags: `propose --safe SAFE --to SAFE --data $(cast calldata "swapOwner(address,address,address)" PREV OLD NEW)`, where PREV is the owner listed just before OLD in the Safe's `getOwners()`, or `0x0000000000000000000000000000000000000001` if OLD is first.
- **Copied or rolled-back key log:** it signs nothing. `device fresh-trees` retires its trees, and `enroll` then certifies fresh ones.
- **More:** design, threat model and limits are in `docs/notes/signer-recovery.md`.

### Device keys (owner v2)

A member's other devices sign without the recovery phrase. Each has a **device home** with its own device key; the **member key's home** (the one with the phrase) certifies it on each chain, and revokes it if the device is lost.

```sh
# 1. On the new device: a device home for your owner (`address` on the phrase's home shows it) and a device number 1-3
signer/winterlock-signer --home ~/.winterlock-laptop device new --owner 0x... --device 1
#    it shows the device key and a check code of five words

# 2. On the member key's home: certify that key, on each chain (several --chain, each with its --rpc in order)
signer/winterlock-signer device certify --device 1 --key 0x... --chain sepolia
#    it shows the check code for what it certifies: sign only if the new device shows the same five words

# 3. On the new device: one key tree per Safe and chain, then it signs as you do today
signer/winterlock-signer --home ~/.winterlock-laptop enroll  --chain sepolia --safe 0x...
signer/winterlock-signer --home ~/.winterlock-laptop confirm --chain sepolia 0x...
signer/winterlock-signer --home ~/.winterlock-laptop status  --chain sepolia   # ACTIVE, REVOKED or REPLACED, in words

# A device is lost: revoke it on every chain where it was certified (the report says where it was, and wasn't)
signer/winterlock-signer device revoke --device 1 --chain sepolia --rpc $SEPOLIA_RPC --chain base-sepolia --rpc $BASE_RPC
signer/winterlock-signer device list --chain sepolia             # the member's devices, from the contract
```

- **Revocations are per chain,** like certificates: a device revoked on one chain still signs on the others. `revoke` covers every chain the key log certified the device on and fails while any of them lacks an RPC.
- **What a revoke stops:** everything the device signed on that chain, its confirmations of pending transactions included. Confirm those again from another home.
- **Confirming again:** Safe's Transaction Service keeps an owner's first confirmation and doesn't replace it, so it keeps the revoked device's. `confirm` notices and writes a proposal file with your new signature; whoever executes runs `execute --file FILE`, which adds the service's other confirmations. Safe's app can't execute that transaction. The same happens after a restore or `enroll --rotate`.
- **A device home has no phrase:** no `backup`, no `move` and no restore. A lost device, or a forgotten passphrase on one, means revoke and pair a new one.
- **Costs:** a certificate or a revocation is one transaction per chain, about 0.25M gas (0.39M on Sepolia), paid by any gas account; the device then enrolls a key tree per Safe and chain, as members do.

### Connect to a dapp

`connect` pairs the signer with a dapp over WalletConnect v2. The dapp sees the team's Safe as its account. Each request is decoded and shown, and is signed only after you agree.
- **Transactions** (`eth_sendTransaction`, `wallet_sendCalls`): you sign one as a member, and it is proposed to Safe's Transaction Service like `propose`. The dapp gets the SafeTx hash. The other members confirm and execute as usual.
- **Sign-in and other off-chain messages:** your stateless key signs, and a message file is written. The other members sign it with `message` and send it back, or post their signatures to a collection endpoint. Once enough members have signed, the dapp gets the Safe's combined signature.
- **Permits and other messages checked on-chain:** a Safe transaction approves the message through Safe's SignMessageLib. After it executes, the dapp gets the owners' approved signatures (owner v2: 150 bytes each, which viem accepts), or `0x` if the Safe has too few v2 owners.
- **Refused:** requests the signer can't decode or that look like an attack (a bare hash, `eth_sign`, another site's sign-in, the Safe's own typed data).

```sh
export WALLETCONNECT_PROJECT_ID=...      # from cloud.reown.com; Reown's relay requires one
signer/winterlock-signer connect --chain sepolia --safe 0x...   # paste the dapp's wc: URI when asked (it isn't shown)
signer/winterlock-signer message --chain sepolia --file safe-message-....json   # another member signs a message
(cd signer && .venv/bin/python -m winterlock_signer.collect --rpc $WINTERLOCK_RPC)   # optional collection endpoint
```

This works live on Sepolia through Reown's relay, with a dapp built on the official SDK: sign-in, transfers and Permit2 (`signer/tools/live_walletconnect.py`). With owner v2, viem's `verifyTypedData` accepts the permit's approved signatures there too. The design, its limits and the live results are described in [docs/notes/walletconnect.md](docs/notes/walletconnect.md).

## Preview locally

```sh
./build-site.sh && (cd site-dist && python3 -m http.server 8000)
# then open http://localhost:8000
```

Served from the repository's root, the landing page shows too, but its check box needs the built check in `check/`.

## Publish to winterlock.eth

1. **Pin the site to IPFS.** `build-site.sh` assembles it in an empty folder, so nothing else in the repository (the contracts, the signer, local tool folders) is published: `index.html`, `fonts/`, `img/`, the freeze scenario in `freeze/`, the proofs page in `proof/` and the exposure check, built, in `check/`. Upload that folder to a pinning service such as Fleek, Pinata, Filebase or 4EVERLAND, or add it with a local node:
   ```sh
   ./build-site.sh && ipfs add -r --cid-version 1 site-dist
   ```
   Note the CID of the folder (it starts with `bafy…`). Pinning with two services keeps the page up if one of them drops it.
2. **Point the name at it.** On [app.ens.domains](https://app.ens.domains), open `winterlock.eth` → Profile → Edit profile → Other → Content Hash, enter `ipfs://<CID>` and sign with the Manager wallet. This needs a little mainnet ETH for gas.
3. **Check it** at <https://winterlock.eth.limo> (or `winterlock.eth.link`). Brave and Opera also open `winterlock.eth` directly.

Every change produces a new CID, so repeat steps 1 and 2 for each update.

## Licenses

Winterlock's own code and documentation: MIT, see [`LICENSE`](LICENSE). The contracts also carry SPDX headers. Vendored code keeps its own licence files (`contracts/src/vendor/`, `contracts/test/vendor/`).

Fonts: Atkinson Hyperlegible Next and Atkinson Hyperlegible Mono, © The Atkinson Hyperlegible Next Project Authors, licensed under the SIL Open Font License 1.1 (see `fonts/OFL-*.txt`).
