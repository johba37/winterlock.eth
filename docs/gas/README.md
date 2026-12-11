# Gas of two everyday transactions, measured the same way for every account

Each account sends 0.01 ETH and swaps 100 USDC for WETH on Uniswap v3, on a fork of Ethereum mainnet pinned to one
block. The figure is the gasUsed of the whole transaction, from its receipt. Every account has one signer (1-of-1).

`./run.sh` reruns everything: sources at their commits, builds, the fork, setups, measurements and `results.md`. It
takes about 4 minutes from an empty work folder, and about 2 minutes 15 seconds once the sources are in place.

## Results

Ethereum mainnet fork at block 26,609,324 (2026-12-11 20:19:35 UTC), Osaka rules. Median of three runs; all three in
brackets when they differ. `results.md` has the same table, generated, with details per transaction.

| Account | Send 0.01 ETH | Swap 100 USDC for WETH | Notes |
|---|---:|---:|---|
| EOA (reference) | 21,000 | 124,201 (124,195 / 124,201 / 124,201) | An ordinary account's own transaction; ECDSA, 65 B, in the transaction itself. |
| Safe, one ECDSA owner (reference) | 66,312 (66,324 / 66,312 / 66,312) | 165,113 (165,107 / 165,113 / 165,125) | SafeL2 v1.4.1, 1-of-1, the same release and setup as Winterlock's; ECDSA, 65 B, checked with ecrecover. The owner sends execTransaction itself, no refund. |
| Winterlock, bare | 180,739 (180,739 / 180,751 / 180,715) | 279,443 (279,437 / 279,491 / 279,443) | SafeL2 v1.4.1, 1-of-1, owner AdminOwner (second version). Hash-based one-time signature (WOTS, keccak) from a key tree of height 10: 1,832 B. A relayer sends execTransaction, no refund. |
| Winterlock, as the extension sends it | 191,278 (191,278 / 191,254 / 191,278) | 289,996 (290,026 / 289,996 / 289,996) | The same Safe and signature, with the refund fields the relayer quotes: the Safe repays the relayer's fee account in ETH. |
| safu | 336,080 (336,080 / 336,110 / 336,050) | 376,642 (376,642 / 376,636 / 376,812) | Safu 2.0.5 (Safe v1.5.0 with safu's changes), 1-of-1, one SafuOwner; its mainnet deployment. leanSPHINCS (leanVM b813e67), hash-based: 7,740 B. An account with no role sends execTransaction, no refund. |
| Ethlabs SimpleSphincsAccount | 339,850 (339,850 / 340,060 / 339,730) | 414,343 (414,273 / 414,363 / 414,343) | ERC-4337 account (EntryPoint v0.8), not a Safe. leanSPHINCS (EthLib f0e41b61), hash-based: 7,740 B plus a type byte. A bundler sends handleOps with one operation. |
| ZKNox hybrid account | 1,432,607 (1,434,757 / 1,432,607 / 1,428,002) | 1,525,524 (1,524,254 / 1,525,524 / 1,527,894) | ERC-4337 clone of ZKNOX_PQAccount7702 (EntryPoint v0.8), not a Safe. ECDSA and ML-DSA-44 (lattice) both sign: 2,420 B ML-DSA signature, carried with the 21,216 B expanded key; 24,032 B in all. A bundler sends handleOps with one operation. |
| PQ1 PQSmartWallet | 334,816 (334,816 / 334,852 / 334,768) | 432,009 (431,979 / 432,009 / 432,057) | ERC-4337 account (EntryPoint v0.6), not a Safe; its mainnet deployment. SPHINCS+ C10 (SHA-256), hash-based: 4,008 B (4,128 B wrapped). A bundler sends handleOps with one operation. |
| Safe + Ethereum Foundation leanSPHINCS signer adapter | not released | not released | No public code to measure. |
| Ambire Ice | not released | not released | No public code to measure. |
| Ledger | not released | not released | No public code to measure. |

Every provider whose code is public was measured. None was left out.

## The method

**Chain.** A local fork of Ethereum mainnet (anvil, Foundry 1.10.1) at block 26,609,324, mined 2026-12-11 20:19:35
UTC, hash `0xbe9fccb878c967db7ab0ca86d180aa193dcd03de54e0ded8c56e3f4bdb8ffd95`.

- **Rules: Osaka (Fusaka).** On mainnet at that block the CLZ opcode, which Osaka added, runs, and blocks carry no
  block-access-list hash, which Amsterdam (Glamsterdam) adds. The fork runs with `--hardfork osaka` (anvil's default is
  a later fork) and `--enable-tx-gas-limit` (EIP-7825's cap of 16,777,216 gas per transaction).
- **Gas pricing**, therefore: calldata at 4 gas per zero byte and 16 per other byte, with EIP-7623's floor of 10 and 40
  (Prague); cold and warm access (EIP-2929); no Glamsterdam repricing.

**Accounts.** One signer each. Before anything is measured, each account is deployed and funded, and has approved the
router. None of this is counted.

- **Funds:** 1 ETH, 1,000 USDC and 0.01 WETH. The token balances are written into the tokens' storage. The WETH is
  there so the swap adds to a balance that exists, as every swap after the first does.
- **Approval:** `USDC.approve(SwapRouter02, max)`, sent through the account itself as its first transaction. Every
  measured transaction is therefore at least the account's second: no first-use costs such as a nonce going from 0 to
  1.

**The two transactions.** The same call for every account, byte for byte. `run.sh` encodes each call once and hands it
to every account's script.

- **Send:** 0.01 ETH to an EOA that already holds 1 ETH, so no new account is created.
- **Swap:** `SwapRouter02.exactInputSingle` (0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45):
  - USDC in, WETH out, pool fee 500 (the USDC/WETH 0.05% pool);
  - recipient `address(1)`, which the router reads as "the caller", so the calldata is the same for every account;
  - amountIn 100 USDC;
  - amountOutMinimum 0.069217542048961167 WETH: QuoterV2's quote at the fork block (0.069565368893428309 WETH) less
    0.5%;
  - no price limit.
  - The calldata is in `raw/fork.txt`.

**The figure** is `gasUsed` from the receipt of the transaction that does it:

- **EOA:** its own transaction.
- **Safe (reference, Winterlock, safu):** the `execTransaction` transaction, from whoever sends it. For the ECDSA Safe,
  that is its owner. For Winterlock and safu, whose owner is a contract with no EOA, it is a relayer: an EOA with no role
  in the Safe.
- **ERC-4337 account (Ethlabs, ZKNox, PQ1):** the bundler's `handleOps` transaction carrying the one user operation. The
  bundler is an EOA and is also the beneficiary. There is no paymaster: the account pays its own prefund.

**Runs.**

- All setups run first. One snapshot is taken after them.
- Each account starts each kind of transaction from that snapshot, so every account meets the same chain state, the
  Uniswap pool included.
- From there it runs the transaction three times in a row (three nonces). The table gives the median.
- **Why runs differ:**
  - Each run signs a different hash, and a signature's zero bytes are cheaper as calldata (4 gas against 16).
  - ZKNox's ML-DSA verifier also does more or less work depending on the signature.
  - Each swap moves the pool a little, which changes the next swap's gas by a few units.
- The work is deterministic. Each account deploys from a key of its own, so its addresses, hashes and signatures are
  the same whichever accounts run with it. A run of three accounts reproduced the full run's 18 figures exactly.

**Checks.** After each measured transaction, `run.sh` checks the receipt's status. For the send, the recipient must
have received exactly 0.01 ETH. For the swap, the account's USDC must have fallen by exactly 100 and its WETH risen by at
least the minimum. All 48 measured transactions passed.

**What doesn't change the figure.**

- **Gas limit:** each measured transaction has a limit of 10,000,000.
- **User operation gas fields:** the same for every 4337 account: callGasLimit 300,000, preVerificationGas 400,000,
  maxFeePerGas 1 gwei, maxPriorityFeePerGas 0.1 gwei. The verificationGasLimit is set to what each account needs:
  - Ethlabs: 500,000;
  - PQ1: 600,000, and 1,800,000 for the operation that deploys it;
  - ZKNox: 3,000,000, as its own tests use.

  These fields set the prefund and what the bundler is paid, not the gas the transaction uses.

## Accounts, code and signatures

Keys are test keys made from fixed labels (`keccak256("gas comparison: …")`), the same on every run.

### Winterlock

- **Code:** winterlock-eth/winterlock at `3eb1185488e570a8b564f289068a490c6f176263` (origin/main, 2026-12-11).
  - `run.sh` takes `contracts/` and `core/` with `git archive`, and the submodules at the commits that tree pins:
    forge-std v1.9.7, OpenZeppelin v5.0.2, Safe v1.4.1 and v1.5.0.
  - This comparison's Solidity (`sol/`) is copied into that Foundry project and built with its settings, so AdminOwner
    and its verifiers compile to the bytes the repository deploys.
- **Owner: AdminOwner, second version.**
  - Its code goes through the deterministic deployment proxy to 0xE84aFA7209adE375D34b3BC64c03158Cf3e71eA8, the address
    it has on Sepolia; the script stops if it would land anywhere else.
  - The runtime code is 2,877 bytes, with keccak `0x11df38f0…416bb458`, identical to Sepolia's.
  - It calls WotsVerifierD6 at 0xE26788f7…e6d2, deployed the same way.
- **Setup, as the extension and the admin key make it:**
  - the member's owner, an ERC-1167 proxy, holding a leanSphincs-f admin key;
  - admin operation 1 puts a device's leanSphincs-f key in slot 1;
  - the Safe as `app/src/lib/solo.ts` makes a member's own Safe: SafeL2 v1.4.1 through Safe's v1.4.1 proxy factory on
    mainnet, one owner, threshold 1, Safe's fallback handler, salt nonce `keccak256("winterlock.solo-safe.v1")`;
  - the device enrolls a one-time key tree of height 10 for the Safe (the extension's `TREE_HEIGHT`).
- **Signature: 1,832 B**, in the extension's layout (`core/src/admin_owner.rs`, `tx_signature`;
  `app/src/lib/refund-gas.ts`): which key, slot, Safe (3 words) ‖ the SafeTx (10 words) ‖ the one-time signature (1,176
  B) ‖ the path (240 B). The key is the nonce's first, index 2 × nonce.
  - It is made by the repository's Solidity test signer (`test/utils/WotsSigner.sol`, `AdminOwnerHarness._txSig`).
  - That signer builds the tree as the repository's own gas tests do: 16 real one-time keys, with stand-in siblings for
    the six upper levels (`WotsTree.create`, k = 4). The owner checks the full 10-level path, so the gas is that of
    any height-10 tree.
  - AdminOwner accepted every signature on chain.

### Reference Safe

The same release and setup as Winterlock's: SafeL2 v1.4.1, 1-of-1, the same factory, fallback handler and salt nonce.

- **Owner:** an EOA. Its 65-byte ECDSA signature over the SafeTx hash is checked with ecrecover. A Safe also accepts an
  "approved by the sender" signature from an owner who sends the transaction, which skips ecrecover; it was not used
  here.
- **Who sends it:** the owner, with no refund fields.

### safu

- **Code:** BermudaBay/safu at `c6723efbafa430d38fa9f52101b059f23d432e34` (2026-12-08).
- **Contracts:** Safu 2.0.5 as deployed on Ethereum mainnet. All 11 addresses in `contracts/deployments.json` have, at
  the fork block, the codehash that file records; `run.sh` checks this before it uses them. safu's Solidity is not
  compiled here.
- **Setup:** a 1-of-1 Safu, made as safu's SDK makes one (`sdk/src/create.ts`):
  - Safe v1.5.0's proxy factory, with the Safu singleton;
  - the owner is the key's SafuOwner, which `SafuMigration.deployOwners` deploys during setup.
- **Signature: 7,740 B**, from safu's own signer: its SDK's wasm (`sdk/src/lean-sphincs.ts`, leanVM's signer at
  b813e67), called by `providers/safu-sign.mjs`.
  - The key signs `keccak256(abi.encode(owner, safeTxHash))`.
  - The signature is packed as a contract signature, as `sdk/src/safe.ts` packs it.
  - The wrapper checks each signature with the SDK's own verifier before it is used.
- **Who sends it:** an EOA with no role in the Safe, with no refund fields. This is how safu's own gas tests submit.
  safu's relayer also uses Safe's refund fields; that form was not measured.

### Ethlabs

- **Code:** ethlabs-org/PQAI-Accounts at `d4d93bcfccb1dc2e85bbdd462ac960af2152e344` (2026-12-06), built with forge
  under its own `foundry.toml` (solc 0.8.33, via-IR). Its submodules are at the commits the tree pins
  (account-abstraction v0.8.0 + 4 commits).
- **Account:** `SimpleSphincsAccount`, the account the README describes for one user: a leanSPHINCS key for everything,
  plus an ECDSA recovery key kept for one emergency exit.
  - Deployed from its artifacts: the FrameOps helper, LeanSphincsProofVerifier, EcdsaProofVerifier, and
    SimpleSphincsAccountFactory on mainnet's EntryPoint v0.8 (0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108).
  - The account itself is deployed by its first operation's initCode, which also makes the approval.
- **Signature: 7,741 B:** type byte 0x00 ‖ the leanSPHINCS signature of the userOpHash.
  - It comes from the repository's reference signer (`signers/leansphincs-ethlib/leansphincs.py`, a port of EthLib
    f0e41b61), run with `python3 -I`, as its own gas report uses it.
  - The signer needs pycryptodome; it runs in a venv with the 3.23.0 wheel.

### ZKNox

- **Code:** ZKNoxHQ/pq-wallet at `fe74304d9e9b732b65acd041ec3b57902c5fae6b` (2026-10-28).
  - Its submodules are at the commits the tree pins: ETHDILITHIUM `ccdc874`, InterfaceVerifier `e655a5f`,
    account-abstraction v0.8.0.
  - Built with forge under `contracts/foundry.toml` (solc 0.8.30, via-IR, 1,000,000 optimizer runs), only the
    contracts used here.
- **Account:** the ERC-4337 clone of `ZKNOX_PQAccount7702`, which the README calls the vault, with one ECDSA key and one
  ML-DSA-44 key.
  - Deployed: the Keccak-f[1600] helper (from `ETHDILITHIUM/test/f1600_170.hex`, as the tests deploy it), ECDSAk1Verifier,
    `ZKNOX_dilithium`, and `ZKNOX_PQFactory7702` on mainnet's EntryPoint v0.8.
  - The setup calls `factory.createAccount(ecdsa address, ML-DSA key, 0)`.
- **Signature: 24,032 B:** `abi.encode(preQKey, preQSig, postQKey, postQSig)`, both keys signing the userOpHash.
  - ML-DSA signature: 2,420 B. ZKNOX_dilithium keeps no key, so every signature carries the 21,216-byte expanded key.
  - ML-DSA: the repository's Python reference (ETHDILITHIUM `pythonref/dilithium_py`, NIST mode, deterministic), driven
    by `providers/zknox-sign.py`. Its steps are those of the repository's `sig_sol.py` and
    `prepare_pk_for_deployment.py … flat`, without their eth_abi output encoding. Each signature is checked with the
    same library's verify.
  - The NTT that dilithium_py imports (`polyntt`) is read from source: ZKNoxHQ/NTT at `3ac5f5dc` (its main at the
    time). The requirements file installs it from git main with its setup script; that install was not run.
  - ECDSA: signed by forge, as the tests sign it.
- This is ZKNox's single-user setup. ZKNox's own figure of 4.95M (pq-wallet's `safe/README.md`) is for a different
  arrangement: a Safe with two ML-DSA-65 owners.

### PQ1

- **Code:** EthereumPhone/PQ1 at `f2a6081414377f8056480b7e6f0abb0edee62504` (2026-11-17).
- **Contracts:** PQSmartWallet as deployed on Ethereum mainnet on 2026-10-21 (the audit-freeze set): SPHINCsC10Asm,
  the implementation, and the factory 0xE3dbA404dCeC30093DE26764965a51689C1607BD, on EntryPoint v0.6. All three have,
  at the fork block, the runtime codehashes `contracts/smart-wallet/deployments/eth-mainnet.json` records; `run.sh`
  checks this. PQ1's Solidity is not compiled here.
- **Keys:** a wallet has a bootstrap key (owner 0), which signs only owner changes, and a slot key (owner 1), which
  signs everything else.
  - The first operation deploys the wallet through the factory. The bootstrap key's signature installs the slot key.
    The same operation makes the approval.
  - Everyday operations call `executeWithOffchainCount(1, 0, target, value, data)`.
- **Signature: 4,128 B:** `abi.encode(uint256 1, bytes sig)` around a 4,008-byte SPHINCS+ C10 signature of the wallet's
  own SHA-256 digest of the operation (`sphincsDigest`).
  - It comes from the repository's Python C10 signer (`contracts/verification/scripts/independent_c10_signer.py`), run
    with `python3 -I` through `providers/pq1-sign.py`, which also checks each signature with that file's verifier.
- PQ1's own figure, 229,399, is `validateUserOp` alone, not a transaction.

## Winterlock: bare, and as the extension sends it

**Bare:** no refund. safeTxGas, baseGas and gasPrice are 0, gasToken and refundReceiver are zero.

**As the extension sends it:** the refund fields the relayer's quote sets (`relayer/src/quote.ts` and `terms.ts`
in winterlock-eth/winterlock at `e4eb82f^`, the last commit that has `relayer/`):

- safeTxGas = inner + inner / 2 + 10,000, where inner is the call's gas from Safe's SimulateTxAccessor;
- gasPrice = 1 (wei per unit) and gasToken ETH;
- baseGas = the quoted total less safeTxGas, in wei. Here it is 0.0002 ETH, the size of a quote at mainnet's prices.
  Its value changes the gas only through its calldata bytes.
- refundReceiver = the relayer's fee account, an EOA that holds ETH and is not the sender.

**The difference** is 10,539 gas on the send (191,278 against 180,739, same nonce) and 10,553 on the swap. A trace of
the send splits it exactly:

- **+672, calldata.** The four refund fields are not zero, both in execTransaction's arguments and in the signature's
  copy of the SafeTx: 56 fewer zero bytes, 12 gas each.
- **+9,867, execution in the Safe.** Almost all of it is the refund: an ETH transfer to the fee account, a cold
  account (2,600 to access it, 9,000 for a call with value, the unused 2,300 stipend returned), plus Safe's gas
  accounting around it.
- **The owner's check is the same in both:** 64,002 gas for the Safe's call to AdminOwner, of which 52,453 in
  WotsVerifierD6.

The refund itself is money, not gas. The Safe paid the fee account (gas of the inner call + baseGas) × 1 wei; the
figures are in `results.md`.

## What the figures include, and what they leave out

**They include everything the transaction costs:**

- the 21,000 base;
- calldata, or EIP-7623's floor when that is higher;
- execution, including the account's own check of its signature;
- events, and refunds for cleared storage.
- **Safe rows:** the proxy, the singleton and the owner's check. Winterlock and the reference Safe are SafeL2, as the
  extension's Safe is. SafeL2 logs the whole transaction, signatures included: in Winterlock's send that event carries
  2,496 bytes of data, at least 19,968 gas at 8 per byte. The reference Safe's event carries 640 bytes. Safu 2.0.5
  emits no such event.
- **4337 rows:** the EntryPoint's work: the nonce, the account's prefund paid into its deposit, the events, and the
  payment to the beneficiary.

**They leave out:**

- deployment and the approval;
- fees: the relayer's or bundler's margin is money, not gas;
- key upkeep, which each design needs at different times and which is measured nowhere here:
  - Winterlock enrolls a new one-time key tree every 512 nonces at height 10, a separate transaction;
  - PQ1 caps each slot key at 65,536 uses and then adds a slot;
  - the leanSPHINCS accounts have per-key signature budgets.
- **Later gas rules.** These are Osaka prices. Glamsterdam's calldata floor of 64 gas per byte (EIP-7976), on Sepolia
  since October 2026, would raise every figure that carries a large signature, and the largest the most. It was not
  measured.

**Which figures are bound by the calldata floor.** safu's and Ethlabs' sends pay EIP-7623's floor: their execution,
signature check included, costs less than the floor charges for 7.7 KB of signature. So their swap adds only 40,000 to
75,000 gas to the send, where the others add about 100,000. The details table in `results.md` shows the floor of every
transaction.

## Against each project's own figure

Each project measured its own figure differently. Where theirs is for the same shape of transaction, ours lands within
0.3% of it:

| Project | Their figure | How they measured it | Ours, send |
|---|---:|---|---:|
| safu | 335,510 | 1-of-1 native transfer of 1 wei, mainnet fork, accounts cold | 336,080 |
| Ethlabs | 339,130 | SimpleSphincsAccount transfer, anvil, its own EntryPoint | 339,850 |
| ZKNox | 1,434,121 | 4337 clone, ML-DSA-44, one `execute` user operation, forge test | 1,432,607 |
| PQ1 | 229,399 | `validateUserOp` alone, not a transaction | 334,816 |
| Winterlock | 257,760 | 2-of-3 Safe transfer with the earlier owner, Prague, forge | 180,739 (1-of-1, AdminOwner) |

## Dollars on the Compare page

The Compare page can show these figures in dollars. A dollar figure is the gas above times a gas price times ETH's
price, and it is gas only: a relayer's fee comes on top when a relayer sends the transaction, and a bundler's margin
for the ERC-4337 accounts.

**The prices are a snapshot**, `compare/price.json`, made by `./price.sh` and committed with the page. Run it by hand
before publishing. It reads Ethereum mainnet at one block through a public RPC (`PRICE_RPC`; default
`https://ethereum-rpc.publicnode.com`, the node the check page uses), with Foundry's `cast`:

- **ETH's price:** `latestRoundData()` of Chainlink's ETH / USD feed, 0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419
  (8 decimals), at that block. The round ID is kept, so anyone can check it with `getRoundData`.
- **The gas price:** `eth_feeHistory` over the 1,024 blocks up to it (about 3.4 hours): for each block, its base fee
  plus its median priority fee; the snapshot keeps the median of those, with the first and last block.

The page reads only that file: a reader's browser asks no other server for a price.

## Rerunning

```
./run.sh                 # everything; writes raw/ and results.md
./run.sh winterlock_bare safu   # only some accounts, with the same figures as a full run; raw/ and
                                # results.md then hold only these
```

**Accounts:** `eoa`, `safe_ecdsa`, `winterlock_bare`, `winterlock_ext`, `safu`, `ethlabs`, `zknox`, `pq1`.

**Needs:**

- Foundry 1.10.1 in `~/.foundry/bin`: the linux_amd64 release tarball, sha256
  `577ba5548f74748c7e75bd324a98084b8812b1a34001b5c9527c832975ad06bc`, as published with the release;
- git, Node 22.6 or later (24 was used), and Python 3.12 with venv;
- a clone of winterlock-eth/winterlock that has the pinned commit (`WINTERLOCK_REPO`, default: the clone this folder
  is in); `run.sh` only reads it, with `git archive`.

**Network:** reads only.

- An Ethereum mainnet RPC that serves state at old blocks (`GAS_FORK_RPC`; default Tenderly's public gateway). The
  publicnode endpoint refuses blocks more than about 128 behind its head.
- GitHub (clones), solc binaries (forge), the npm registry (safu's SDK dependencies) and PyPI (the pycryptodome
  wheel).

**Settings:** `GAS_WORK` sets where sources and builds go (default `$TMPDIR/winterlock-gas-work`, outside any
repository); `GAS_PORT` sets the fork's port (default 18545).

**Time:** 3 min 47 s and 4 min 3 s from an empty work folder (two runs), 2 min 15 s with the sources in place. This was measured with forge's
compilers and anvil's cache of the fork's state already on disk; a machine without them first downloads both.

## How other people's code was handled

- **Clones.** Each repository is cloned into its own new folder under `$GAS_WORK/repos/`, at the commit above, with
  its submodules at the commits its tree pins. This folder's own scripts live here, apart from them.
- **Solidity.** Ethlabs and ZKNox are compiled with forge under their own `foundry.toml`. safu and PQ1 are used as
  deployed on mainnet, after their codehashes are checked against their repositories' records. No project's install or
  build script runs, and no project's tests run.
- **JavaScript.** safu's SDK dependencies only: `npm ci --ignore-scripts -w sdk`.
- **Python.** Run with `python3 -I`. Their signers are loaded by path from their clones. Nothing of theirs is
  installed: pycryptodome is a pinned wheel, and ZKNox's NTT is read in place rather than installed from git.
- **Keys.** No project gets a key or token. The keys are test keys made from labels, and the signers run with forge's
  `--ffi` from this folder's scripts.

## Files

- `run.sh`: everything; `providers/*.sh`: the part for each provider.
- `sol/`: the Foundry scripts:
  - `Calls.sol`: the two calls;
  - `Aa.sol`: user operations and EntryPoints;
  - one `*Gas.s.sol` per account kind: setup, and building each signed transaction.
- `providers/safu-sign.mjs`, `pq1-sign.py`, `zknox-sign.py`: thin wrappers around each project's own signer.
- `summarize.py`: `results.md` from `raw/`.
- `price.sh`: the dollar snapshot for the Compare page, `compare/price.json` (see "Dollars on the Compare page").
- `raw/fork.txt`: the block, rules, addresses and the exact calldata of the calls.
- `raw/measurements.tsv`, one line per measured transaction: account, transaction, run, gasUsed, status, check passed,
  calldata bytes, signature bytes, refund paid, transaction hash, zero bytes, floor.
- `raw/receipts/`: each receipt as the fork returned it.
- `raw/calldata/`: each transaction's calldata.
