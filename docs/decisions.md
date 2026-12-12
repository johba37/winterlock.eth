# Winterlock design decisions

Decisions are numbered and dated. Open questions are listed at the end. When one is settled, it moves up as a decision.

## Goal

Give individuals and teams who are serious about security an alternative to ECDSA that is almost as convenient, and only slightly more expensive in gas.

## Decisions

**D1. A shared verifier with thin platform adapters** (2026-11-04)
WOTS and Merkle verification live in one standalone library (`contracts/src/WotsVerifier.sol`). Each platform gets a thin adapter around it. The first adapter is an ERC-7579 validator module, which installs on modular 4337 accounts, including Safe through its 7579 adapter. A Safe-owner (EIP-1271) adapter for teams may follow.

**D2. One-time keys are bound to the account nonce on-chain** (2026-11-04)
The validator works out the key index from the UserOperation nonce. A signature from key *k* is only valid for the nonce that *k* belongs to. Once that nonce is used, its keys are useless, even to someone who holds several signatures from them.

**D3. Fee policy: generous caps, rebroadcast instead of "speed up"** (2026-11-04)
Wallets sign UserOperations with fee caps well above the current base fee. EIP-1559 charges only the actual base fee plus the signed priority fee, so a high cap costs nothing extra. A stuck operation is rebroadcast unchanged. Resending the identical signed operation is always safe. Wallets don't offer "speed up", and operations carry no expiry.

**D4. Two keys per nonce** (2026-11-04)
Slot 0 signs the operation. Slot 1 is kept for a genuine replacement or cancellation at the same nonce. The signer remembers which slots it used for pending nonces. A restored signer refuses to sign at a nonce that is still pending.

**D5. A rescue bundler** (2026-11-04)
Winterlock runs a bundler that includes Winterlock operations even when the base fee rises above the signed `maxFeePerGas`, and covers the shortfall itself. The EntryPoint charges `min(maxFeePerGas, maxPriorityFeePerGas + basefee)` and doesn't require the cap to cover the base fee (checked in EntryPoint v0.7.0 and v0.8.0). Operations stay ordinary and portable: any bundler can include them while fees are within the caps, and users can always submit `handleOps` themselves. The relayer never holds user funds.

**D6. Default parameter set: 24-byte hashes with target sum 431** (2026-11-04)
`WinterlockValidator(24, 431)`: keccak truncated to 24 bytes (category 3, by analogy to SLH-DSA-192), 48 message chains whose digits must add up to 431, no checksum chains. That is 1.85× an ECDSA transfer, a 1,176-byte signature, and the same gas for every signature. The signer needs about 945 digest tries per signature. It's chosen over 16-byte hashes (1.53×, category 1) for security margin, since this audience picks hash-based signatures for safety. The other parameter sets stay in the code and the benchmark for comparison.

**D7. Threshold mode in the validator** (2026-11-04)
Each account configures 1 to 16 members and a threshold. Every member has their own key tree. A private wallet is simply the 1-of-1 case.
- **Signature format.** One entry per signing member: `[member index][slot][WOTS signature][path]`. Entries come in strictly increasing member order, which proves the signers are distinct. The signature is valid when at least `threshold` entries verify and no bytes are left over.
- **Slots per member.** Each member picks their own slot, so D4 applies per person.
- **Storage.** Members are stored in a fixed-size array inside the account's mapping entry, so validation only reads storage associated with the account (ERC-7562). A dynamic array would fall outside it, and bundlers would reject the operations.
- **No duplicate trees.** Installing the same tree twice is refused, so one tree can't vote twice.

**D8. Signature collection: an optional service, with peer-to-peer always possible** (2026-11-04)
Threshold accounts collect members' signature entries through a collection service, as Safe does with its transaction service.
- **What it does.** It stores proposed UserOperations and members' entries. It checks each entry off-chain against the member's root before accepting it, shows status, and passes complete operations to any bundler.
- **What it can't do.** It only holds public data, so it can withhold or delay an operation, but not forge one.
- **Slot warnings.** It warns a member who already signed a different proposal at the same nonce. The signer's own record of used slots still has the final say (D4).
- **Optional by design.** The signature format is the same without the service, so members can always exchange operations and entries peer to peer.
- **Hosting.** Winterlock may run the service next to the rescue bundler (D5).
- **Not planned:** on-chain approvals like Safe's `approveHash`, unless teams ask for zero off-chain infrastructure.

**D9. Keep `w` = 16 and keccak within D6** (2026-11-04)
The measurements under "`w`, hash function, EIP-7976, and Base" settle it:
- `w` = 16 beats 4 and 256 on L1 today, under EIP-7976, and on Base, even if L1 data fees rose a hundredfold.
- keccak saves about 50k gas per signature compared with SHA-256.

SHA-256 support stays in the verifier, so the question can be reopened if hardware signers turn out to need it.

**D10. One address on every chain: a master tree certifies per-chain trees** (2026-11-05)
- **Install data:** each member installs a master tree of one-time keys (default height 6, so 64 certificates). The install data holds only master roots, so it is identical on every chain and so is the account's address. The validator itself is deployed at the same address on every chain.
- **Certificates:** a master key signs a certificate for one operation tree on one chain. The certificate binds the chain id, the validator, the account, the member, the tree's root and height, and the first sequence number it signs for. The tree's public seed is derived from the same bindings and the master index (since the packed storage, below).
- **Enrolment:** the first operation a member signs on a chain carries the certificate. The validator checks it and stores the tree in the account's storage on that chain. Later operations are verified against the stored tree and cost the same as before.
- **Rotation:** the same mechanism replaces an exhausted tree. Each certificate on a chain must use a higher master index than the one before, so old certificates can't be replayed to roll a tree back.
- **What the signer must guarantee:** a master key certifies at most one tree, across all chains and accounts. Certificates are rare and recorded on-chain, so the log is small and can be rebuilt.
- **The same structure as LMS/HSS and XMSS^MT** (NIST SP 800-208).

It replaces the single key tree of D2, keeps D2's binding of keys to nonces, and resolves the open questions about one address per chain and about tree exhaustion. Per-chain trees can be small and are generated when a chain is first used, which also eases key generation on devices.

**Since D12, the stateless key signs every certificate and the master tree is gone.** The rest of D10 stands: one address on every chain, a certified operation tree per chain, enrolment by the first operation, rotation. Certificates on a chain are ordered by their start sequence alone, and there is no log of used master keys to keep.

**D11. Two signing paths: WOTS for speed, a stateless hash-based key as fallback** (2026-11-05)
- **The fast path** stays WOTS one-time keys (D6, D10) for everyday operations. It has the smallest signatures (1.2–1.7 KB) and the cheapest verification.
- **The fallback:** each member also holds a stateless hash-based key from the SPHINCS+/SLH-DSA family. It is used for:
  - **off-chain messages (ERC-1271):** a stateless key needs no record of its use, so it fits a read-only `isValidSignature` check
  - **recovery when the signer loses its state:** re-certify fresh trees instead of risking key reuse
  - **a fallback** whenever the fast path is unavailable
- **Use an existing verifier rather than write one.** The leading candidate is Nicolas Consigny's MIT-licensed SPHINCS- (keccak-based SLH-DSA variants, about 3.7 KB and 260–290k gas, unaudited).
- **The same pattern as Blockstream's SHRINCS and Consigny's JARDÍN.** It answers the main gaps in the competitor analysis of 2026-11-05: message signing, recovery after state loss, and the cost of losing state with pure WOTS.

Open:
- How ERC-1271 messages are bound to the chain and account: built as an EIP-712 wrap that names the chain, the validator and the account. Open: full ERC-7739 (nested typed data), so that wallets can show the app's typed data instead of a hash.
- Whether high-value permits should use on-chain pre-approval instead.

**D12. The stateless key is the only certificate signer; leanSphincs-keccak; category 3 later** (2026-11-05)
- **Drop the master tree.** Every certificate is signed by the member's stateless key. It removes the log of used master keys, the most dangerous state in the system. Keeping the master tree next to the stateless key would add no security, since an attacker can use the weaker path. It costs about 4.4 KB more calldata per certificate, once per chain and per rotation. Done on 2026-11-05 (measured below: 4.3 KB).
- **The parameter set is leanSphincs** (5.7 KB, 52.8k gas, a proved signature budget that covers hardware signers), not leanSphincs-s.
- **Naming (2026-11-06).** The key is the keccak version of leanSPHINCS: Tom Wambsgans' leanSphincs crate on its `keccak` branch, which SPHINCs- implements as `leanSphincs-keccak`. Nicolas Consigny files keccak versions under SPHINCS- and keeps the name leanSPHINCS for the version with a hash that's cheap to prove in zero knowledge; EIP-8288's check covers only that one. So outside this log we say **leanSphincs-keccak**. Inside it, leanSphincs and leanSphincs-s mean the keccak versions.
  - **Update (2026-11-08):** leanVM's leanSPHINCS, the one EIP-8288 checks, now runs on keccak too, with other parameters and, so far, a placeholder hash (open questions, "A stateless key for EIP-8288"). Our key is still not that one. leanSphincs-keccak keeps meaning the SPHINCs- version.
- **The security level stays category 1 for now.** The stateless key uses 16-byte hashes and can certify trees and sign messages, so it sets the account's security level. D6's 24-byte WOTS stays. On the backburner: a stateless scheme at category 3 (24-byte hashes) that would bring the whole account to D6's level.

**D13. Teams use Winterlock as Safe owners; individuals keep the Kernel validator** (2026-11-05)
- **Teams:** the primary path is a Safe whose owners are WinterlockOwner contracts (EIP-1271), one per member. Safe does the k-of-n.
  - Teams keep Safe's contracts, its Transaction Service and its app for the queue, history and confirmations.
  - An existing Safe can upgrade in place by swapping its ECDSA owners one at a time, keeping its address and funds.
- **Individuals:** they keep the ERC-7579 validator on Kernel (ERC-4337).
- **Both share the core (D1):** the WOTS verifier, the stateless key, certificates and nonce binding.
- **Why:** the live test on Sepolia ("Safe owner, live on Sepolia" under Measurements) showed transactions working end to end, with no change to Safe's contracts, service or app. Winterlock's own pieces for teams shrink to the owner contracts and a signer that posts to Safe's service.
- **Open for this path:**
  - **Built:** a cheap owner deployment (proxy owners, about 0.34M gas per member under Glamsterdam) and a minimal signer (see Measurements, 2026-11-05).
  - **Decided:** messages follow D14 (on-chain approval for on-chain checks, collection outside Safe's service for off-chain checks).
  - **To build:** the signer's port to proxy owners, and its WalletConnect support.
  - **Checked (2026-11-06):** Safe's app lets an account that isn't an owner execute a transaction that Winterlock owners have confirmed (see "Who executes" under Measurements).

**D14. Safe messages: on-chain approval for on-chain checks, collection outside Safe's service for off-chain checks** (2026-11-05)
- **Keep leanSphincs as the stateless key** (D12 stands). leanSphincs-s would fit Safe's 5,000-byte cap, but its signature budget is only estimated, and switching means new keys, owners and validators for everyone.
- **Messages that apps check on-chain** (permits, Permit2): the team approves the message in an ordinary WOTS-signed Safe transaction through SignMessageLib. The app then checks it with an empty signature.
- **Messages that apps check off-chain** (sign-in with Ethereum): members sign with their stateless keys; Winterlock's collection service (D8) gathers and serves the signatures. They verify on-chain through the Safe's `isValidSignature`.
- **Both need the signer to answer apps itself, over WalletConnect,** because Safe's app doesn't reliably pass message results back.
- **Built:** the WalletConnect bridge in the signer, and SignMessageLib built with Safe's release settings (see "WalletConnect bridge" under Measurements). Both paths work live on Sepolia through Reown's relay (see "WalletConnect, live on Sepolia").
- **To build:**
  - an owner signature kind that defers to the Safe's own approval, because viem refuses empty signatures, confirmed live (designed in docs/notes/walletconnect.md; it changes the owner's code, so every owner address). **Built in owner v2 (2026-11-06) and live on Sepolia the same day,** accepted by viem; see Measurements, "Owner v2, live on Sepolia".
  - a revocation library, if the team wants to withdraw approvals
- **Not covered:** EIP-2612 permits that accept only ECDSA, which no smart account can sign.

**D15. The signer app's keys follow ERC-8499** (2026-11-14)
The app derives its keys by [ERC-8499](https://github.com/ethereum/ERCs/pull/2172) (Hash-Based Key Derivation from BIP-39, a draft): the BIP-39 seed of the phrase's 24 words (no passphrase), then HKDF-SHA512, never an elliptic-curve step. Code: `core/src/derive.rs` (module `erc8499`), with `signer/winterlock_signer/erc8499.py` as its reference.
- **Member key and device keys:** stateless, key type `winterlock.eth/leanSPHINCS-keccak/b10`, 32-byte seed, account 0. Its signature limit is about 210,000 signatures (leanSphincs' proved budget for the Light tier, D12); the member key only certifies. A device key comes from the device's random root, made from the 32 random bytes the app already keeps; a device holds no phrase.
- **Key trees:** stateful, key type `winterlock.eth/wots-d6-keccak/tree-h<height>`, from the root of the device that holds the tree. Its signature limit is one signature per one-time key, which the key log keeps.
- **The key types start with `winterlock.eth/`** since 2026-11-27, as the ERC now requires of a key type it doesn't define (decided by the user; "2026-11-27: Winterlock's key types name their definer" under Measurements). Before, they were `leanSphincs-keccak/wambsgans-keccak/b10`, then the ERC's own example string, and `winterlock-wots-d6-keccak/tree-h<height>`. The context is keccak256(abi.encode(TREE_SEED_DOMAIN, chain, owner, safe, device, generation, start)), whose first 16 bytes are the tree's public seed; the instance is the tree's salt, 32 random bytes made with the tree and kept with it.
- **Gas key:** the application secret `winterlock.eth/gas`, refused unless it is a secp256k1 private key.
- **One phrase, one member:** account 0 throughout.
- **Decided by the user (2026-11-14):**
  - **A clean break.** The same words give another member key and owner than before, and this build doesn't make or use the earlier keys. A device that an earlier build set up is told so, shown its earlier owner and gas account, linked to the last earlier build (`494703c`, IPFS `bafybeieyirqeaqtufndkvf2a7rcz2lxfhjbj7py6icoy22jfwt6smexuja`, through a service-worker gateway), and can only be forgotten here.
  - **The app makes the phrase,** 24 words as before. Pairing warns when no owner uses the typed phrase (another wallet's words, or a phrase from before), and goes on only when the member says so.
  - **Pairing shows the owner it found,** in full, with the device number this device would get, and the member key certifies nothing until the member confirms it. Another member's valid phrase, typed by mistake, would otherwise pair the device to that owner before its address was shown (first 8 hex digits after pairing).
  - **These names,** as above.
  - **The board follows in the same step.**
- **The command-line signer keeps the earlier derivation** (the phrase's entropy under Keccak labels, member.py) for the homes it has; its vectors stay in `keys.json`.

**D16. leanSphincs-f, a second stateless key type** (2026-12-04)
The core has a second stateless key type next to leanSphincs: leanSphincs-f over keccak256, key type `winterlock.eth/leanSPHINCS-f-keccak/b13` (decided by the user, 2026-12-04). leanSphincs stays the key of members and devices (D12, D15). Which type new keys get waited for a measurement on the board. **Since 2026-12-07, leanSphincs-f:** with the combined owner, new members' and devices' keys are leanSphincs-f (proposed on 2026-12-06, "2026-12-06: the combined owner in the app and the board" under Measurements). The user asked to publish the app with it on 2026-12-07, after the chip's run: a key in 3.1 minutes on one core, a signature in 3.9 s on average ("2026-12-07: both stateless key types on the chip").
- **What it is:** leanSphincs with a smaller FORS (20 trees of 512 leaves in place of 24 of 1,024), target sum 122 and one digest call: the leanSphincs-f of SPHINCs- (`docs/leanSphincs-f-keccak.md` there, commit `61b63f1`). Its signature is 4,660 bytes, leanSphincs' 5,684.
- **Why:**
  - **It fits Safe's Transaction Service.** A contract signature entry with it is 4,757 bytes (65 + 32 + 4,660), under the service's 5,000-byte limit. leanSphincs' entry for a message is 5,835 bytes and is refused (D14). (Corrected: this line first gave 5,834, owner v1's size.)
  - **It signs with less work:** about 37K Keccak-f permutations per signature against about 127K. It also verifies for less: 44k gas against 53k.
- **What it costs:**
  - **Its signature limit is an estimate.** Upstream estimates 31,500 signatures for a key that keeps 2^13 leaves, and rates it at 20,000: sphincs.art's method, not a proof. leanSphincs' 210,000 at 2^10 leaves are proved in Lean (D12). D14 kept leanSphincs for that reason when leanSphincs-s was the alternative.
  - **A key takes eight times the work to make:** 2^13 leaves in place of 2^10.
- **One seed, one scheme.** The two schemes make the same one-time keys from the same seed and sign different encodings with them, so a seed must never serve both. Under ERC-8499 each key type has its own seed: a root's two keys share nothing.
- **Owners (decided by the user, 2026-12-04):** the app and the board sign with this key for the standard owner, SPHINCs-' `SphincsOwnerAccount`, and WinterlockOwner takes it too. One WinterlockOwner source serves both key types, so every leanSphincs owner address moves once. In the app without a board, the standard owner's key is the phrase's leanSphincs-f key. The work goes contracts and WebAssembly first, then the app, then the board.
- **Built:** the signer in the core with its key type, and the vendored verifier with its tests ("2026-12-04: leanSphincs-f, a second stateless key type" under Measurements). Both owners, with the core's and the WebAssembly's side of them ("2026-12-04: owners for leanSphincs-f"). The app's standard owner, opt-in ("2026-12-05: the standard owner in the app"), which the user dropped on 2026-12-06 for the combined owner.
- **Not built:** the Python signer's leanSphincs-f (the board's tools use `lsfk`). The contracts are deployed on Sepolia (2026-12-05). The board firmware, 0.1.5, is on branch `combined-app`.

## Constraints that every design must respect

- **One key tree per chain and per account.** Nonces repeat across chains and accounts. If two of them share a tree, the same one-time key ends up signing two different messages. In a threshold account this applies per member: each member needs a separate tree for every account they sign for. One master seed can derive them all. Under D12 the stateless key is shared by all chains and accounts; it signs their certificates and messages, up to its proved signature budget (D11).
- **One nonce lane per validator.** EntryPoint nonces are a 192-bit key plus a 64-bit sequence. The validator only accepts its configured key. If it accepted more than one, sequence numbers would repeat across lanes.
- **No ECDSA path left over.** An account is only as strong as its weakest way in: other validators, executors, fallback handlers, hooks, owners.

## Measurements

**2026-11-04: first gas benchmark** (`contracts/bench.sh`)

Real `handleOps` transactions on anvil (Prague rules), EntryPoint v0.7, one ETH transfer per transaction. Each figure is the average of 8 steady-state operations (nonce ≥ 1), taken from transaction receipts.

| Account | tx gas | vs ECDSA | Calldata |
|---|---|---|---|
| SimpleAccount (ECDSA, reference) | 96.4k | +0.9k | 804 B |
| Minimal account + ECDSA validator (baseline) | 95.5k | 0 | 804 B |
| Minimal account + Winterlock, height 10 (512 nonces) | 212.4k | +117k (2.22×) | 3,204 B |
| Minimal account + Winterlock, height 16 (32k nonces) | 218.7k | +123k (2.29×) | 3,396 B |
| Minimal account + Winterlock, height 20 (524k nonces) | 221.0k | +125k (2.31×) | 3,524 B |

- Where the extra goes: about 40–43k is calldata (a 2.1 KB signature plus a 32-byte path per level) and about 80k is execution. The verifier library alone costs about 75–78k; the rest is storage reads and copying the signature into the validator call.
- Each additional tree level costs about 260 gas of execution and 32 bytes (about 0.5k gas) of calldata, so tree height hardly matters.
- The cost varies by ±5k per operation, because the number of hash steps depends on the message digits.
- The EIP-7623 calldata floor doesn't apply: execution gas is high enough.
- Caveats: the minimal account isn't a production 7579 account. Kernel, Nexus and Safe7579 add the same dispatch overhead to both the ECDSA and the Winterlock rows. The verifier has had one round of tuning.

**2026-11-04: hash size × encoding** (same setup, tree height 20, average of 5 steady-state operations)

The verifier now takes the hash size `n` and the encoding as parameters (`WinterlockValidator(n, targetSum)`). Every set uses a randomizer R of n bytes, chosen by the signer and mixed into the digest. The target sum T is the highest sum at which the signer needs at most about 1,000 tries on average, computed from the exact digit-sum distribution.

| Parameter set | Security (by analogy to SLH-DSA) | Signature | tx gas | vs ECDSA | Verifier alone |
|---|---|---|---|---|---|
| ECDSA baseline | — | 65 B | 95.5k | 1.00× | — |
| n=32, checksum | category 5 | 2,176 B | 224.2k | 2.35× | 82.9k (78–90k) |
| n=32, target sum 560 | category 5 | 2,080 B | 211.6k | 2.22× | 71.4k (fixed) |
| n=24, checksum | category 3 | 1,248 B | 187.0k | 1.96× | 67.3k (65–72k) |
| n=24, target sum 431 | category 3 | 1,176 B | 176.7k | 1.85× | 54.0k (fixed) |
| n=16, checksum | category 1 | 576 B | 156.3k | 1.64× | 48.0k (43–55k) |
| n=16, target sum 300 | category 1 | 528 B | 146.3k | 1.53× | 36.9k (fixed) |

The signature column excludes the 1-byte slot and the Merkle path (20 × n bytes).

- **Hash size matters most.** Going from 32 to 16 bytes halves the number of chains (67 → 35) and halves each value, which saves about 78k gas.
- **The target sum saves another 10–13k** and makes gas the same for every signature: the target-sum rows vary by about 50 gas, against about ±8k for checksum. That helps with wallet and bundler gas estimates. The cost is signing time: about 1,000 digest hashes per signature, off-chain.
- **Target sums don't cost forgery resistance in this construction.** Every other digit pattern with the same sum has some digit lower than the revealed one, so a forger has to hit the exact same digest, just as with checksum chains. Security would only drop if digests were mapped directly onto the smaller set of valid patterns instead of retrying.
- **The general code costs a little.** n=32 checksum is about 3k more than the first benchmark, because of R and the generic masking.
- **Calldata is now a small share at n=16:** about 12k of the 51k premium. Execution, mostly the hash chains, dominates on L1. On rollups, where calldata is the expensive part, smaller hashes help even more.

Not yet tried: a different `w`, further assembly tuning, and measuring on an L2.

**2026-11-04: on a production 7579 account (ZeroDev Kernel v3.3)**

Kernel is deployed from its own production build (profile `deploy`: via-IR, 200 runs). It needs via-IR to fit under the 24 KB size limit. The ECDSA baseline is Kernel's ECDSA validator, signed the way the ZeroDev SDK signs (personal_sign of the userOpHash).

| Account | tx gas | vs Kernel + ECDSA |
|---|---|---|
| Kernel + ECDSA validator | 135.3k | 1.00× |
| Kernel + Winterlock, 24-byte target sum 431 (D6) | 213.9k | +78.6k, **1.58×** |
| Kernel + Winterlock, 16-byte target sum 300 | 183.2k | +47.9k, 1.35× |

Kernel itself costs about 40k more per operation than the minimal test account; for one thing, it writes an execution-hook slot on every operation. The absolute premium is about the same on both accounts, so the relative premium for smart-account users is smaller than the minimal-account figures suggest.

**2026-11-04: threshold mode** (parameter set D6, average of 5 steady-state transfers)

Two members sign every operation. The ECDSA baseline is a k-of-n validator of the same shape: signatures sorted by signer, owners stored per account.

| Account | Winterlock | ECDSA | Ratio |
|---|---|---|---|
| Minimal account, 1-of-1 | 178.0k | 95.5k | 1.86× |
| Minimal account, 2-of-3 | 265.1k | 106.5k | 2.49× |
| Kernel v3.3, 1-of-1 | 215.2k | 135.3k | 1.59× |
| Kernel v3.3, 2-of-3 | 303.1k | 143.2k | 2.12× |

- **Each extra WOTS signature costs about 87k gas:** about 26k for its 1.66 KB of calldata, about 54k to verify it, and about 4k to read the member's settings. An extra ECDSA signature costs 8–11k, so the multisig premium grows faster than the single-signer one.
- **Threshold support costs a 1-of-1 account about 1.3k** compared with the earlier single-key validator: one more byte and the member loop.

**2026-11-04: `w`, hash function, EIP-7976, and Base** (minimal account, single signer, 24-byte target sum unless noted)

The verifier now takes `w` (4, 16, 256) and the hash function (keccak, SHA-256) as parameters too. That generality costs about 2.5k gas per signature compared with the specialised code; D6 is now 180.5k on the minimal account and 217.7k on Kernel. EIP-7976 (Last Call, deadline 2026-11-01) raises the calldata floor to 64 gas per byte. Its column below is max(gas used, 21,000 + 64 × calldata bytes). The Base columns price the same transactions with Base's `GasPriceOracle.getL1Fee` and its gas price on 2026-11-04 (0.006 gwei).

| Parameter set | Signature | L1 today | L1 with EIP-7976 | Base today | Base, L1 fees ×100 |
|---|---|---|---|---|---|
| w=16, target 431 (D6) | 1,176 B | 1.89× | 1.89× | 1.90× | 2.77× |
| w=4, target 173 | 2,328 B | 2.04× | 2.58× | 2.06× | 3.70× |
| w=256, target 3216 | 600 B | 4.83× | 4.83× | 4.83× | 4.45× |
| w=16, target 431, SHA-256 | 1,176 B | 2.42× | 2.42× | 2.43× | 3.14× |
| 16-byte, w=16, target 300 | 528 B | 1.57× | 1.57× | 1.58× | 1.97× |
| 32-byte, w=16, target 560 | 2,080 B | 2.26× | 2.54× | 2.28× | 3.79× |
| Kernel + D6 (against Kernel + ECDSA) | 1,176 B | 1.61× | 1.61× | 1.62× | 2.38× |
| 2-of-3, D6 (against ECDSA 2-of-3) | 2 × 1,176 B | 2.54× | 2.62× | 2.56× | 4.12× |

- **`w` = 16 wins in every scenario.**
  - `w` = 4 executes slightly less but doubles the signature, so it loses on L1 and loses badly once calldata gets dearer.
  - `w` = 256 halves the signature but needs about 2,900 hash steps, so it is the worst choice even when L1 data costs 100 times today's price.
- **SHA-256 costs about 50k more gas per signature than keccak** on L1, and proportionally on L2. It's only worth it if hardware signers need it.
- **EIP-7976 leaves D6 unaffected,** because enough execution gas sits on top of the calldata. It hits the calldata-heavy sets: 32-byte hashes, `w` = 4, and threshold accounts with more signatures on lean accounts.
- **On Base, L1 data is about 1% of the cost today,** so the ratios match L1. Kernel + D6 costs about 1,300 gwei (0.0000013 ETH) per transfer, against about 800 for Kernel + ECDSA. If L1 data fees rose a hundredfold, smaller signatures would start to matter, which favours 16-byte hashes.

**2026-11-04: bundler acceptance, stage 1 (local)** (`contracts/bench/bundlers/run.sh`)

**Setup.**
- **Chain:** geth v1.16.9 in dev mode, with the same fork rules as mainnet (Osaka).
- **Contracts:** the canonical EntryPoint v0.7 and EntryPointSimulations, deployed through the deterministic deployer. Kernel v3.3 from its production build, with a FactoryStaker staked in the EntryPoint (1 ETH, one-day unstake delay).
- **Bundlers:** Rundler v0.11.0 and Alto (latest image), both in Docker.
- **Operations:** each Kernel account is deployed by an ordinary transaction, then sends two WOTS-signed transfers. Two extra probes deploy through initCode.

| Parameter set | Rundler, full ERC-7562 checks | Alto, safe mode off |
|---|---|---|
| ECDSA (control) | accepted, included | accepted, included |
| D6 (24-byte, target sum 431) | accepted, included | accepted, included |
| D6 2-of-3 | accepted, included | accepted, included |
| 16-byte, target sum 300 | accepted, included | accepted, included |
| 32-byte, checksum | accepted, included | accepted, included |
| D6 with SHA-256 | accepted, included | accepted, included |
| w = 256 | tracer timeout on some operations | accepted, included |
| Counterfactual deploy (ECDSA and D6) | rejected: CREATE2 rule | accepted, included |

- **WOTS signatures pass a real ERC-7562 bundler.** Rundler traced validation and accepted every set we would use. It checks banned opcodes, associated storage only, stake and gas. Signature size is no problem: the largest operation is 3.5 KB, against Rundler's 128 KB limit.
- **`w` = 256 is too slow to trace.** Its roughly 2,900 hash steps per signature run into Rundler's tracer timeout. That's one more reason to keep `w` = 16 (D9).
- **Counterfactual deployment through Kernel's FactoryStaker fails Rundler's CREATE2 rule, for ECDSA and Winterlock alike.** Rundler requires the staked factory entity to run CREATE2 itself, but FactoryStaker delegates to KernelFactory. That's a factory question, not a signature question. Fixes: a staked factory that deploys directly, or deploying the account in a separate transaction.
- **Gas estimation underestimated WOTS validation; fixed since.** Wallets estimate with a dummy signature. In the first run, a dummy made target-sum validation stop early, so Rundler's estimate missed the hash chains (about 57k per D6 signer). A threshold signature also stopped at its first invalid entry. The fix is below ("validation gas independent of the signature").
- **Alto's ERC-7562 checks couldn't be tested locally.** In safe mode, Alto fails on a simulation-decoding error for every operation, ECDSA control included. Its estimation also returned zero verification gas for every Kernel account, ECDSA included. Both look like local-environment issues, not Winterlock ones; stage 2 with hosted Pimlico should settle them. With safe mode off and fixed gas limits, Alto accepted and included everything.
- **Side finding:** geth 1.17's dev mode runs future forks (Amsterdam, Bogota) from genesis, and charges about 3× for writing a new storage slot. Kernel writes a new slot on every operation, so its costs need re-measuring once Glamsterdam pricing is final.

**2026-11-05: validation gas independent of the signature**

Bundlers estimate verification gas by running validation with the wallet's dummy signature, so the dummy has to cost at least as much as the real signature. Two changes:
- **The verifier hashes every chain even when the digits miss the target sum.** It replaces the digits with a fixed vector that has the target sum (w − 1 as often as it fits, then the remainder, then zeros), hashes the same number of chain steps as a valid signature, climbs the tree, and returns 0.
- **The validator verifies every entry of a threshold signature,** even after one fails. Malformed entries still stop validation at once (wrong length, slot out of range, exhausted tree), but those depend only on the signature's shape, which the dummy gets right.

| Measurement (h = 20 for the verifier) | Valid signature | Dummy |
|---|---|---|
| Verifier, D6 | 56,545 | 59,530 |
| Verifier, 16-byte target sum | 39,134 | 41,167 |
| Validator, D6 2-of-3 (h = 4) | 124,621 | 126,109 |

- **A valid signature costs nothing extra.** Only an invalid one runs the digit replacement, about 60 gas per message digit. Inside the validator the surplus is smaller: 0.7k per invalid entry.
- **The surplus is free.** EntryPoint v0.7 charges for the verification gas actually used, and its 10% penalty applies only to unused execution gas. The surplus only raises the prefund a little.
- **Checksum encoding can't be estimated exactly,** since its chain steps vary by about ±8k per signature. That's one more argument for the target sum (D6).
- **Standard estimation now works.** We re-ran stage 1 on Rundler, with the driver submitting the bundler's estimates unchanged, as a wallet SDK would. Every set Rundler accepted before was accepted and included again, 2-of-3 included. The w = 256 timeout and the CREATE2 rejections are unchanged. Rundler's verification-gas estimates for the second transfer, ECDSA versus Winterlock:

  | Parameter set | Estimate |
  |---|---|
  | ECDSA (control) | 112k |
  | 16-byte | 151k |
  | D6 | 179k |
  | D6 SHA-256 | 251k |
  | D6 2-of-3 | 269k |

**2026-11-05: bundler acceptance, stage 2 (hosted bundlers, Arbitrum Sepolia)** (`contracts/bench/bundlers/testnet.sh`)

**Setup.**
- **Contracts:** the canonical EntryPoint v0.7 and ZeroDev's production Kernel v3.3 (implementation, factory, ECDSA validator), with its meta factory staked at 0.1 ETH. Only the five Winterlock validators are ours.
- **Bundlers:** Pimlico (Alto), Candide (its own bundler, public endpoint) and Alchemy (Rundler).
- **Operations:** the same as in stage 1. Every operation uses the bundler's own gas estimates and gas prices, unchanged.
- **Signing:** on a local anvil node, so the test signer, whose keys come from public labels, stays off the public chain.

| Parameter set | Pimlico | Candide | Alchemy |
|---|---|---|---|
| ECDSA (control) | included | included | included |
| D6 | included | included | included |
| D6 2-of-3 | included | included | included |
| 16-byte | included | included | included |
| 32-byte, checksum | included | included | included |
| D6 with SHA-256 | included | included | included |
| w = 256 | included | included | included |
| Counterfactual deploy (ECDSA and D6) | included | included | rejected: CREATE2 rule |

Gas used per transfer on an already deployed account (second transfer), as each bundler charged it:

| Parameter set | Pimlico | Candide | Alchemy | vs ECDSA |
|---|---|---|---|---|
| ECDSA (control) | 136,327 | 133,083 | 133,492 | 1.00× |
| 16-byte | 189,327 | 184,904 | 185,325 | 1.39× |
| D6 | 221,563 | 215,951 | 216,384 | 1.62× |
| D6 SHA-256 | 271,973 | 266,361 | 266,794 | 2.00× |
| 32-byte, checksum | 273,395 | 269,485 | 269,918 | 2.02× |
| D6 2-of-3 | 314,885 | 306,801 | 307,258 | 2.31× |
| w = 256 | 501,633 | 496,858 | 497,303 | 3.71× |

- **The three most-used bundler implementations all accept WOTS-signed operations from a production Kernel.** That holds for every parameter set, threshold signatures included, and with each bundler's own estimates. The ratios match the local benchmark: D6 costs 1.62× an ECDSA transfer on Kernel, 2-of-3 about 2.3×. At testnet prices, a D6 transfer cost about 4,400 gwei of ETH against about 2,700 for ECDSA.
- **The signature's bytes are about a third of D6's extra cost on Arbitrum.** Preverification gas rose by about 28k for 1.6 KB, roughly the calldata price. Validation adds the other ~57k.
- **Counterfactual deployment through Kernel's meta factory works on Pimlico and Candide, but not on Alchemy, for ECDSA as well.** ERC-7562 rule OP-031 only says that CREATE2 may run once during deployment and must create the sender. Rundler also demands that the staked factory run it itself, which Kernel's meta factory doesn't. So a ZeroDev account's first operation can't go through Alchemy. That's a Kernel/Rundler question, not a Winterlock one. A wallet can deploy the account in an ordinary transaction, or route the first operation to another bundler.
- **The hosted bundlers accept w = 256,** unlike the local Rundler, which timed out tracing it. The local timeout was a matter of local resources, but w = 256 costs 3.7× ECDSA, so D9 stands.
- **Practical notes:**
  - Pimlico and Arbitrum's public RPC refuse Python's default User-Agent (HTTP 403), so the driver sends its own.
  - Alchemy needs each network enabled per app.
  - Test cost: about 0.09 ETH of the 0.25 bridged, almost all of it parked as 0.003 ETH balances in 29 test accounts. Gas itself came to about 0.0002 ETH.
- **Deployed validators (Arbitrum Sepolia):**
  - D6: `0xC6b12d267b4b04f2c0aCC9dae64ed912832d69cf`
  - 16-byte: `0xAC907c93E8f7591A300a033B2ff0ED6Ebb34B43d`
  - 32-byte checksum: `0xC3C2D49CB6a207A68858114FF852fe3a4C50ceC1`
  - SHA-256: `0x18565b26FFb7BFa10f8c2f54889e71c928Fd6c08`
  - w = 256: `0xDC9f57B3caa9847F0A838ffb1e034B5d2a0Ab6Ef`

**2026-11-05: D10 certificates, validator (step 1)** (`contracts/test/WinterlockCertificates.t.sol`, `bench/bundlers/run.sh`)

The validator now installs master trees and stores per-chain operation trees certified by them. The tests cover:
- enrolment on the first operation
- rejection when there is no tree, a certificate from another chain or for another account, or a foreign master tree
- the start and master-index bounds
- rotation, and rollback to an old tree
- a direct call storing only valid certificates

| D6, height-3 operation tree, master height 6 | Validation gas |
|---|---|
| Steady state (tree enrolled) | 66,623 |
| With certificate (first operation on a chain) | 167,202 |
| Dummy carrying the real certificate | 169,978 |

- **A certificate is 1,379 bytes** and adds about 100k validation gas: one master verification (~57k) and two new storage slots (~44k).
- **Measured end to end on Kernel with Rundler (local),** the first D6 operation on a chain costs about 130k gas more than later ones, after subtracting what any first operation costs. That's validation plus about 55k preverification gas, because Rundler prices the 1.4 KB at the EIP-7623 floor. A 2-of-3 team pays it once per signing member: about 290k for two members.
- **The steady state is unchanged:** 210.8k gas per D6 transfer on Kernel, against 210.2k before D10.
- **Rundler accepts the storage write in validation** under full ERC-7562 checks: certificate operations were accepted and included, single and 2-of-3, with Rundler's own estimates.
- **Validation writes storage only for a valid certificate.** An account can call the validator outside the EntryPoint, from a batch or an executor. If an invalid certificate were stored, such a call could install an attacker's tree. So wallets put the real certificate into the dummy signature for gas estimation; the certificate doesn't depend on the operation.

**2026-11-05: D10 across chains (steps 2–4)** (`script/DeployValidator.s.sol`, `test/integration/KernelMultichain.t.sol`, `bench/bundlers/multichain.sh`)

- **Deterministic validator.** `DeployValidator.s.sol` deploys through the deterministic deployment proxy with a fixed salt, so the address depends only on the bytecode and the parameter set. D6 sits at `0xd2B64A501c37957EF154A5971BbEBE417726b535`, now deployed on Ethereum Sepolia and Arbitrum Sepolia with identical code. A change to the source or the compiler settings changes the address, so a release pins both.
- **Two chains in Foundry.** The Kernel tests run one deployment as two chains, from a state snapshot with different chain ids. They show:
  - the same account address on both chains, deployed on each by its first WOTS-signed operation
  - a separate operation tree on each chain, under master keys 0 and 1
  - one chain's certificate refused on the other
  - the other chain's tree refused, with or without its certificate
- **Live.** One account, `0x88edb7859e1986515e721ed42D954E1c7A181a65`, on Ethereum Sepolia and Arbitrum Sepolia, deployed on each chain by its first operation through Pimlico. Each first operation carried that chain's certificate, and each chain has its own tree.

| Live, Pimlico | Ethereum Sepolia | Arbitrum Sepolia |
|---|---|---|
| Deploy + certificate + transfer | 1,734,026 gas | 578,776 gas |
| Next transfer | 431,536 gas | 213,417 gas |
| Operation tree | master key 0 | master key 1 |

**Glamsterdam on Sepolia.** Sepolia has run Glamsterdam since 2026-10-06; `eth_config` lists the ePBS builder contracts. This is the first measurement of Winterlock under its repricing, which makes new state much more expensive (EIP-8037, part of EIP-8007):
- **Deploying the validator** took 14.8M gas on Sepolia, against 2.1M on Arbitrum Sepolia. That is close to the 16.7M transaction gas cap. Forge's local simulation still prices the old way and set too low a limit (the transaction ran out of gas), so I deployed with `cast send` to the proxy and an explicit gas limit.
- **Same chain, ECDSA against D6 on Kernel,** with each bundler's own estimates:

  | Sepolia (Glamsterdam) | Candide | Alchemy | vs ECDSA |
  |---|---|---|---|
  | ECDSA transfer | 241,703 | 238,581 | 1.00× |
  | D6 transfer | 325,160 | 322,063 | 1.35× |
  | D6 first transfer with certificate, over steady state | +299k | +300k | once per chain and member |
  | Counterfactual deploy, D6 against ECDSA | 1,510,003 vs 909,197 | rejected (CREATE2 rule) | +601k once |

- **D6 costs only 1.35× ECDSA under Glamsterdam,** against 1.62× on Arbitrum. State access got dearer for every account, and WOTS hashing did not.
- **New state is where Winterlock now pays:**
  - A certificate stores two new slots, about 300k gas once per chain.
  - The account's install data takes three slots (configuration and the master tree) against one for ECDSA.
  - Together, the first operation on a chain costs about 600k gas more than ECDSA's. A possible saving: pack the operation tree into one slot. For D6 that's root, start, master index and height in 32 bytes, with the tree's public seed derived from the master seed and index.
- **Preverification gas differs by bundler.** For D6's extra 1.6 KB, Pimlico charged about 110k on Sepolia, Candide and Alchemy about 26k (16 gas per byte).
- **Funding matters with Pimlico.** Pimlico simulates at its own gas price (about 1.2 gwei on Sepolia, where the base fee is about 1,000 wei). Test accounts funded with 0.001 ETH failed its estimation with AA21 (prefund). That was the cause of three Pimlico failures in this run; the 0.01 ETH-funded live run went through.

**2026-11-05: packed storage for D10** (`src/WinterlockValidator.sol`, `test/WinterlockCertificates.t.sol`)

Glamsterdam makes new storage slots the most expensive thing Winterlock does, so the validator now stores less:
- **Master tree: one slot** holding a commitment to its root, seed and height. The certificate carries the master seed and height (17 bytes), and the validator checks them against the commitment.
- **Operation tree: one slot** for hash sizes up to 24 bytes: root in the high bytes, then start (40 bits), master index (16 bits) and height (8 bits).
  - The tree's public seed is no longer stored. It is derived as `treeSeed(chain, validator, account, member, master index)`, which is unique per tree because a master key certifies only one tree.
  - 32-byte hashes keep a second slot.
- **New checks:** the certificate's root must be high-aligned and its start must fit in 40 bits. A mutation test confirms that without the alignment check a properly signed certificate would corrupt the packed fields.
- **New address:** the D6 validator moved to `0x05326803001b3FD4875005aACe351f3E3Ecc685E` (both testnets, identical code; deploying took 15.0M gas on Sepolia).

**Saving, measured on Sepolia (Glamsterdam) with the bundlers' own estimates, against the run before packing:**

| D6 on Kernel | Candide | Alchemy |
|---|---|---|
| First transfer with certificate | 722,405 → 610,991 (−111k) | 817,504 → 706,102 (−111k) |
| Later transfers | 325,160 → 323,660 (−1.5k) | 322,063 → 320,587 (−1.5k) |
| Counterfactual deploy + certificate | 1,510,003 → 1,290,634 (−219k) | rejected (CREATE2 rule) |

**Against ECDSA, same chain and run:**
- **Later transfers:** 1.34× with Candide and Alchemy, 1.63× with Pimlico, whose preverification gas charges more per signature byte.
- **A chain's first certificate:** about 189k gas over the steady state, against about 300k before packing.
- **First operation on a new chain:** +381k gas over ECDSA (Candide), against +601k before.
- **What's left of that first-operation surcharge:**
  - the certificate's master verification and calldata
  - two new slots: the master commitment and the tree
  - ECDSA's own install writes one new slot

In Foundry (old pricing), validation drops from 66.6k to 65.1k gas per operation, and from 167.2k to 143.7k with a certificate.

All three bundlers accepted every operation, Alchemy's Rundler included (full ERC-7562 checks), apart from the known CREATE2 rejection of counterfactual deploys at Alchemy.

**2026-11-05: D11, stateless key (steps 1–5)** (`src/vendor/sphincs-minus/`, `test/StatelessVerifier.t.sol`, `test/WinterlockStateless.t.sol`, `test/WinterlockMessages.t.sol`, `test/integration/`)

Each member now has a stateless leanSphincs key next to its master tree. It certifies operation trees, signs ERC-1271 messages, and recovers a signer that lost its state.

**The verifier.** leanSphincs over keccak256 (leanSphincs-keccak, see D12's naming note) is the `keccak` branch of Tom Wambsgans' leanSPHINCS proposal, in the implementation of Nicolas Consigny's SPHINCs- (`src/keccak/LeanSphincsAsm.sol`, commit `4c76aaf`, MIT). It is vendored unchanged, with its licence and a provenance header, in `src/vendor/sphincs-minus/`, and the upstream known answers sit in `test/fixtures/`. The parameters: one XMSS layer of height 26, FORS with 24 trees of 1,024 leaves, WOTS+C with 64 chains (w = 4, target sum 120), 16-byte hashes.

| Candidate (SPHINCs- figures, verify gas measured here for leanSphincs) | Signature | Verify gas | Signatures per key at 128 bits | Signing work per signature |
|---|---|---|---|---|
| **leanSphincs** | 5,684 B | 52.8k | 210k / 22M / 1.15B (Light / Standard / Full signer), proved in Lean | 70–92k hashes: 13 s at the rate of Ledger's SPHINCS+ benchmark, but about 1.5–2.5 min with keccak on a Ledger Nano S+ (see Open questions); under 1 ms on a CPU |
| leanSphincs-s | 4,164 B | ~39k | 20k / 2.1M / 67M, estimated | 155–178k hashes |
| C7 (WOTS+C, FORS+C) | 3,704 B | ~96k | 2^20 | 4.3M hashes: 12 min at the same benchmark rate |
| C13 | 3,688 B | ~105k | 2^20 | ~10M hashes |
| C12, JARDÍN's SPX | 6,512–6,592 B | 204–276k | 2^14; 109 bits at 2^18, 95 at 2^20 | ~37k hashes |
| SLH-DSA-SHA2-128-24 (FIPS 205) | 3,856 B | ~142k | 2^24 | ~1B hashes |

- **Why leanSphincs:**
  - It covers the 2^14–2^20 signatures one key needs across all chains and messages, in every signer tier. That includes the 16 KiB Light tier for hardware wallets; leanSphincs-s's Light tier stops at 20k signatures.
  - Its signature budget is proved, not estimated.
  - It verifies for less gas than one D6 WOTS signature (57k). C7 and C13 cost twice as much, the SPX family four to five times.
  - What it costs against leanSphincs-s: 1.5 KB more calldata and 14k more gas per verification.
- **Licences:** SPHINCs- has an MIT licence file. JARDÍN has none, although its sources carry MIT headers. Its registration verifier is the same code as SPHINCs-' C12, so nothing needs vendoring from JARDÍN.
- **Compiler:** the vendored file compiles with via-IR (`foundry.toml`, `compilation_restrictions`), as upstream measures it: 52,750–52,896 gas in its own frame over the known answers, and 57.1k when called from a contract (the 5.7 KB copied into the call). Our default legacy pipeline would cost 58.0k.
  - Nothing imports the source: the validator and the tests use `IStatelessVerifier` and deploy from the artifact, so it is compiled once.
  - After changing compiler restrictions, run `forge clean`: Forge kept a stale artifact.
- **Test signer:** `test/utils/StatelessSigner.sol`, plain Solidity written from the upstream spec. It reproduces byte for byte the two b = 10 vectors of the upstream fixture and the known answer of the upstream crate, so signer and verifier cross-check each other.
  - No FFI.
  - Test keys keep a subtree of height 10: keygen takes about 0.1 s in Forge, a signature about 0.2 s.
  - WOTS-only tests get a placeholder stateless public key that nobody can sign for, so they skip the keygen.

**Install data and storage.**
- **Install data:** each member gains `statelessKey`, the 32-byte leanSphincs public key (root ‖ public parameter). The install data still has no chain-specific field.
- **Storage:** still one slot per member, now `memberCommitment(masterCommitment(root, seed, height), statelessKey)`.
- **What each certificate carries:** a master certificate carries the stateless key (32 more bytes, one more hash); a stateless certificate carries the master commitment.
- **New install checks:** both halves of a stateless key must be nonzero, and no two members may share one.

**Stateless certificates.** Flag bit 6 marks one, carried as `[root][height][start][master commitment][stateless key][signature]`, 5,789 bytes.
- **Bindings:** the digest has its own domain and binds the chain, the validator, the account, the member, the root, the height and the start. A certificate for another chain, validator, account or member is refused (tested one by one).
- **Tree seed:** the tree's public seed is derived from its start: `statelessTreeSeed`.
- **Packed tree:** the root, then start (40 bits), next master index (17), a stateless flag (1) and height (6).
- **Rotation:** start sequences only grow. Every certificate on a chain, of either kind, must start after the stored tree. Master certificates keep D10's master-index rule as well, and a stateless certificate keeps the master floor, so spent master keys stay spent.
  - This tightens D10. Before, a master certificate only needed a higher master index. Under the old rule, a stateless certificate replaced by a master certificate with an earlier start could have been replayed.
- **Storage writes:** only valid certificates are stored, also on direct calls.
- **Gas estimation:** a wallet's dummy signature must carry the real certificate. The verifier stops early on an inadmissible WOTS+C counter (about 100 fewer hashes), so a garbage stateless signature in the dummy would underestimate.

| D6, height-3 operation tree, validator and verifier cold (Foundry, old pricing) | Validation gas | Certificate |
|---|---|---|
| Steady state | 65,335 (was 65.1k) | — |
| With master certificate | 144,434 (was 143.7k) | 1,412 B |
| With stateless certificate | 147,758 | 5,789 B |
| Dummy carrying the real stateless certificate | 150,534 | |

- **Validation costs about the same for both kinds:** one leanSphincs verification (52.8k plus 4k to pass 5.7 KB) against one WOTS master verification (57k), and one new slot either way.
- **The difference is calldata:** 4.4 KB more, about 70k gas at 16 gas per byte, up to 175k where a bundler prices preverification at the EIP-7623 floor.

**ERC-1271.** `isValidSignatureWithSender` was hard-coded to refuse. It now checks members' stateless signatures of an EIP-712 wrap: domain "Winterlock", version 1, the chain id and the validator, message `WinterlockMessage(address account, bytes32 hash)`.
- **Signature format:** one entry per signing member, in increasing member order: `[member index][master commitment][stateless key][signature]`, 5,749 bytes. Teams need `threshold` entries, and one invalid entry fails the whole signature.
- **Bindings:** a signature counts for one account, on one chain, under one validator (tested). It doesn't rely on the account's own wrap, so it also holds on accounts that pass the raw hash.
- **Messages and certificates can't stand in for each other:** a message signature is over the wrap, never over a raw hash, and the two digests have different preimage formats (tested both ways).
- **Kernel v3.3:** Kernel hands its root validator its own EIP-712 wrap, `Kernel(bytes32 hash)` over the account's domain, and the member signs Winterlock's wrap of that. In Kernel's replayable mode, Kernel's wrap drops the chain id, but Winterlock's keeps it, so the signature still counts on one chain only (tested).

| ERC-1271 check, validator and verifier cold | Gas | Signature |
|---|---|---|
| Validator, 1-of-1 | 69,052 | 5,749 B |
| Validator, 2-of-3 | 127,900 | 11,498 B |
| `Kernel.isValidSignature`, 1-of-1 (Kernel's frame) | 81,642 | 5,750 B |

**Recovery** (`test_recoveryAfterStateLoss`, on Kernel).
- **The scenario:** an account runs on master key 0's tree for nonces 0–2, then the signer loses its state. From its seeds and the chain alone, it certifies a fresh tree with the stateless key from the current nonce, 3. Operations continue without certificates.
- **The old tree is revoked:** it is refused with and without its certificate, although it still had unused keys for that nonce. Master key 0 stays spent.
- **No direct stateless-signed UserOperation path is needed.** A stateless certificate plus a WOTS signature from a freshly generated small tree costs about 148k validation gas once, then 65k per operation. A direct path would cost 5.7 KB and about 60k gas on every operation, and add a second signature shape for gas estimation. A signer that can sign leanSphincs can also generate a WOTS tree of height 3–10.
- **Caveats:**
  - A signer that loses its state again before its recovery operation lands, and derives tree secrets from the chain, account and start alone, would rebuild the same tree. It must follow D4's rule for pending nonces, or mix fresh randomness into the tree secrets.
  - Uninstalling and reinstalling the module resets the rotation state, as it does for master certificates.

**Deployment.**
- **Constructor:** the validator takes the verifier's address.
- **Deterministic deployment:** `ValidatorDeployment` now deploys the verifier first, at its own deterministic address, shared by every parameter set.
- **New addresses:** the bytecode changed, so the validator's address changed too. Nothing was redeployed: the addresses above, and `bench/bundlers/multichain.py`, still name the old validator.

**2026-11-05: D12, the stateless key signs every certificate; Kernel's enable mode locked** (`src/WinterlockValidator.sol`, `test/WinterlockCertificates.t.sol`, `test/WinterlockMessages.t.sol`, `test/integration/`)

The master tree is gone. A member is its stateless leanSphincs key and nothing else.

**What changed.**
- **Install data:** `abi.encode(nonceKey, threshold, bytes32[] keys)`, each member's 32-byte stateless public key (root ‖ P). Both halves must be nonzero, and no two members may share a key. Still nothing chain-specific, so the address is the same on every chain.
- **Storage:** a member's slot holds the key itself, no commitment. An operation tree is still one slot (D6): the root, then start (40 bits) and height (8 bits).
- **Certificate:** flag bit 7 marks one; any flag bit other than the slot and bit 7 makes the entry malformed. It carries `[root][height][start][stateless signature]`, 5,725 bytes; the validator takes the key from storage. That is 64 bytes less than D11's stateless certificate and 4.3 KB more than a master certificate (1,412 bytes).
- **ERC-1271 entries:** `[member index][stateless signature]`, 5,685 bytes.
- **Removed:** master trees, master commitments, master indices and their bits in the packed tree, the master certificate's domain and tree seed, the master height limit, the stateless flag bit.

**Tests.** `WinterlockStateless.t.sol` is merged into `WinterlockCertificates.t.sol`. Tests that only made sense for master trees are gone (master index bounds and order, master seed and commitment checks, mixed kinds). The properties they protected are kept on the stateless certificate:
- binding to the chain, the validator, the account and the member, one by one; another key's signature is refused
- start sequences strictly increase on a chain: no rollback, no skipped start used later, no second tree for one start
- the start isn't in the future and fits in 40 bits (the largest start that fits is accepted)
- the root is high-aligned
- only valid certificates are stored, also on direct calls to `validateUserOp`
- a dummy carrying the real certificate costs at least as much gas as the real signature
- the tree seed is derived from the chain, the validator, the account, the member and the start (checked against the formula)

Every member now needs a real stateless key, so tests keep it in storage after one keygen (about 0.25 s in Forge).

**Gas and size** (D6, height-3 operation tree, validator and verifier cold, Foundry, old pricing). "Before" is the previous commit, measured again with the same Foundry; it is 10–20 gas above the D11 tables.

| Measurement | Before (D11) | After (D12) |
|---|---|---|
| Validation, steady state | 65,335 | 65,170 |
| Validation, first operation with certificate | 147,768 | 146,701 |
| Its dummy, carrying the real certificate | 150,544 | 149,477 |
| Certificate | 5,789 B | 5,725 B |
| ERC-1271 at the validator, 1-of-1 | 69,062 (5,749 B) | 68,137 (5,685 B) |
| ERC-1271 at the validator, 2-of-3 | 127,920 (11,498 B) | 126,038 (11,370 B) |
| `Kernel.isValidSignature`, 1-of-1 (Kernel's frame) | 81,652 (5,750 B) | 80,699 (5,686 B) |
| `Kernel.isValidSignature`, 2-of-3 (Kernel's frame) | not measured | 139,787 (11,371 B) |
| Validator runtime code | 12,577 B | 9,933 B |

- **Slightly cheaper everywhere.** The key comes from storage, so the validator no longer hashes a commitment or copies 64 more bytes per entry. The simpler tree slot saves 165 gas per operation.
- **Against the master certificate it replaces:** 2.3k more validation gas (146.7k against 144.4k) and 4.3 KB more calldata. That's about 69k gas at 16 gas per byte, or up to 173k where a bundler prices preverification at the EIP-7623 floor. It's paid once per chain, per rotation and per signing member.
- **The validator is a fifth smaller,** so it also costs less to deploy.

**Kernel's enable mode is refused by design.**
- **The risk:** Kernel v3.3's enable mode installs a validator inside a UserOperation once the root validator approves Kernel's EIP-712 "Enable" digest through `isValidSignatureWithSender`. Kernel asks with the account itself as the sender (`ValidationManager._verifyEnableSig`). The new validator then validates the rest of the operation. Members' message signatures involve no WOTS key, so a quorum of them could install a module and act through it: a phished "sign this message" would become a takeover.
- **The lock:** `isValidSignatureWithSender` fails when `sender == msg.sender`, that is, when the account asks on its own behalf. Apps are unaffected, since `Kernel.isValidSignature` names the app that asks.
- **Test** (`test_enableModeRefused`, on Kernel v3.3): a 2-of-3 team account and a real enable-mode operation. The nonce is in Kernel's enable mode and names Kernel's ECDSA validator, to be installed with an attacker's key and the `execute` selector. Two members sign Kernel's enable digest through Winterlock's message wrap, and the ECDSA key signs the rest: a 5 ETH transfer. The validator accepts the same quorum signature when an app asks. The operation is refused (AA23, `EnableNotApproved`), nothing is installed and no funds move.
- **Mutation check:** with the lock removed, the same test fails. Kernel installs the ECDSA validator with the attacker's key, it validates the operation, and the 5 ETH leave the account. With the lock restored, the test passes.
- **Message signing for apps still works:** through `Kernel.isValidSignature`, 1-of-1 and 2-of-3 (tested). A unit test refuses the account as the sender for both.

**Bundlers** (`bench/bundlers/run.sh`, local Rundler v0.11.0 with full ERC-7562 checks, the bundler's own estimates).
- **Rundler accepts stateless certificates.** Every first operation, which carries the certificates, was accepted and included, single and 2-of-3, for all five parameter sets. The call to the verifier and the storage write pass its tracing.
- **Counterfactual deploys:** rejected by the CREATE2 rule, for ECDSA too (unchanged, see stage 1).
- **w = 256** passed this time; it hit the tracer timeout in stage 1, which depends on local resources.
- **Signing:** the test signer needs about 50M gas for a stateless keygen and 55M per signature. So geth now runs without an eth_call time limit, and the driver calls the signer helper with a 2-billion gas limit.

| Rundler (local), gas used | First transfer, with certificate | Second transfer | Difference |
|---|---|---|---|
| ECDSA (control) | 192,925 | 124,690 | 68k: what any first operation costs |
| D6 | 566,712 (7,383 B signature) | 209,356 (1,658 B) | 357k |
| D6 2-of-3 | 1,009,285 (14,766 B) | 339,017 (3,316 B) | 670k |

- **A chain's first D6 operation costs about 289k gas more than the next,** after subtracting the 68k any first operation costs. With master certificates it was about 130k (D10, step 1). Most of the difference is calldata: Rundler prices preverification at the EIP-7623 floor, 40 gas per byte, so the 5.7 KB certificate costs about 229k of preverification gas. A 2-of-3 team pays it per signing member: about 600k for two.
- **The steady state is as before:** 209.4k gas per D6 transfer, with Rundler's verification estimate at 180k (271k for 2-of-3).

**Deployment.**
- **New addresses:** the bytecode changed, and builds are now reproducible (next point). The deterministic D6 validator moves to `0xE8bE004Eae7A744a0e626b4bdeDD8b506547ACE0`, and the stateless verifier to `0x6Dc4DFBccDe0fbeC30b0a4078aB6f45496Fec254`. Neither is deployed anywhere yet. `bench/bundlers/multichain.py` names the validator, so the live multichain run needs a deployment first.
- **Fixed: the address depended on the checkout's path.**
  - Forge passes the compiler remappings for nested libraries with absolute paths. They ended up in the contract metadata, whose hash was part of the bytecode, so building the same commit from another directory gave other addresses, for the verifier too.
  - `foundry.toml` now sets `bytecode_hash = "none"`.
  - Checked: a copy of the repository built at another path predicts the same two addresses.

**2026-11-05: Safe owner spike** (`src/safe/WinterlockOwner.sol`, `script/DeploySafeOwner.s.sol`, `test/WinterlockOwner.t.sol`, `test/integration/SafeWinterlockOwner.t.sol`)

The question: can Winterlock be a Safe owner, an EIP-1271 contract owner checked by Safe's ordinary multisig path, so that teams keep their Safe, Safe's app and the Transaction Service? For transactions, yes, at about 90k gas per owner signature. Messages work on-chain but don't fit the Transaction Service.

**Setup.**
- **Safe's contracts** are submodules at tags v1.4.1 (`bf943f8`) and v1.5.0 (`dc437e8`). `setup.sh` builds them with their release settings (solc 0.7.6, optimizer off, EVM istanbul, as each release's CHANGELOG states), and the tests deploy them from those artifacts and run against both releases.
  - The bytecode is not byte-identical to the canonical deployments: the code hashes listed in safe-deployments differ. Not investigated; the metadata is the likely cause.
  - Remappings `safe-v1.4.1/` and `safe-v1.5.0/`; the tests drive both releases through v1.5.0's `ISafe`, since the calls they make have the same ABI in both.
- **Safe's app deploys v1.4.1 by default:** `LATEST_SAFE_VERSION` defaults to `'1.4.1'` in the wallet's `packages/utils/src/config/constants.ts`. The hosted app can override it through its environment.
- **The Transaction Service's behaviour** below is read from its source and from safe-eth-py, the library it checks signatures with (both as of 2026-11-05).

**Question 1: what Safe passes to a contract owner (v = 0).**
- **v1.4.1** calls the legacy `isValidSignature(bytes data, bytes signature)` and wants `0x20c13b0b` (`Safe.sol:315`, `ISignatureValidator.sol:6`).
  - `data` is the EIP-712 preimage of the hash, `0x1901 ‖ domainSeparator ‖ SafeTx struct hash`, 66 bytes (`encodeTransactionData`, `Safe.sol:410`).
  - Safe first checks `keccak256(data) == dataHash` (GS027, `Safe.sol:287`).
- **v1.5.0** calls `isValidSignature(bytes32 dataHash, bytes signature)` and wants `0x1626ba7e` (`checkContractSignature`, `Safe.sol:270`; `ISignatureValidator.sol:7`). The legacy `checkSignatures(bytes32, bytes, bytes)` and `checkNSignatures` overloads remain but ignore `data` (`Safe.sol:355`, `:372`).
- **Where the data sits:** each signer has a 65-byte static part, in increasing owner order: r = the owner contract's address, s = the offset of its data in the signatures blob, v = 0. The data follows all static parts, as `[length: 32][bytes]`. Safe checks:
  - s ≥ threshold × 65 (GS021)
  - s + 32 ≤ blob length (GS022)
  - s + 32 + data length ≤ blob length (GS023)
  - (v1.4.1 `Safe.sol:295–306`; v1.5.0 `Safe.sol:316`, `:248`, `:258`)
- **Size limits:** none on-chain apart from gas. The Transaction Service caps a confirmation and a message signature at 5,000 bytes (`SIGNATURE_LENGTH`, `utils/constants.py`), counting the whole entry: 65 + 32 + the data. The proposer's signature in a new transaction proposal has no cap in its serializer.

**Question 2: the Safe's nonce, before and during execution.**
- **Safe increments its nonce before it checks signatures,** in both releases: v1.4.1 runs `nonce++` (`Safe.sol:170`) and then `checkSignatures` (`:172`); v1.5.0 passes `nonce++` to `getTransactionHash` (`:145`) and then calls `checkSignatures` (`:147`). During execution an owner that reads the Safe's nonce sees the signed nonce + 1, with the Safe as msg.sender (tested with a probe owner on both releases).
- **The Transaction Service checks each confirmation with an eth_call straight to the owner contract** (safe-eth-py, `SafeSignatureContract.is_valid`):
  - first `isValidSignature(bytes32 safeTxHash, data)`
  - then, because the service passes no Safe version, the legacy entry point with the preimage
  - msg.sender is not the Safe, and the Safe's nonce is the signed nonce (the next transaction) or lower (a queued one).
- **So an owner can rely on neither the Safe's nonce nor msg.sender. The binding:**
  - A transaction signature carries the Safe's address and the ten SafeTx words. The owner recomputes Safe's EIP-712 hash from them (domain: this chain's id and the Safe) and refuses the signature unless it is the hash being checked.
  - The key index then comes from the SafeTx's own nonce: keyIndex = (nonce − start) × 2 + slot.
  - The answer doesn't depend on who asks or when. Tested: an eth_call from address 0 before execution, a queued transaction, both entry points, then execution.
- **Each WOTS key verifies only for a SafeTx of one Safe, on one chain, at one nonce.** The signer keeps D4's rule: slot 0 signs, slot 1 replaces or cancels.

**Question 3: messages.**
- **Apps ask the Safe `isValidSignature(bytes32 h, sig)`.** The Safe has no such function, so its fallback handler answers. CompatibilityFallbackHandler wraps h in `SafeMessage(bytes message)` with message = `abi.encode(h)`, in the Safe's EIP-712 domain, and has the Safe check its owners:
  - **v1.4.1:** the handler (`:77–81`) calls the Safe's legacy `isValidSignature(abi.encode(h), sig)`, which comes back through the fallback to `:28–39`. That builds the 66-byte preimage of the SafeMessage hash (`:31`, `:56–59`) and calls `checkSignatures(messageHash, messageData, sig)` (`:36`). The owner gets `isValidSignature(messageData, data)`.
  - **v1.5.0:** the handler (`:73–86`) builds the same message and calls `checkSignatures(address(0), messageHash, sig)` (`:83`). The owner gets `isValidSignature(messageHash, data)`. The legacy entry point is gone from the handler.
- **An owner can't tell a message from a transaction by the hash alone:** both are an EIP-712 hash in the Safe's domain. WinterlockOwner's message signature carries keccak256(message). The owner recomputes the SafeMessage hash for the named Safe on this chain, then checks the stateless key's signature of `messageDigest(safe, hash)`.
- **A message signature can't approve a transaction.** If a member is phished into signing a SafeTx hash as a "message", the owner refuses the result, because that hash is not a SafeMessage hash (tested, with a mutation check).
- **Nested Safes:** if a team's Safe owns another Safe, the parent's transactions reach the team's Safe as SafeMessages. Members approve them with their stateless keys, so they get no WOTS nonce binding.

**Design: `WinterlockOwner`, one contract per member.**
- **Keys:** the member's leanSphincs key is its only long-term key (`KEY`, immutable). The contract reuses WotsVerifier and the stateless verifier (D1).
- **Signatures:**
  - transaction: `[slot][safe: 20][SafeTx: 10 × 32][WOTS signature][path]`
  - message: `[0x02][safe: 20][keccak256(message): 32][stateless signature: 5,684]`
  - Both EIP-1271 entry points answer: bytes32 with `0x1626ba7e`, legacy with `0x20c13b0b`. Malformed input gets `0xffffffff` and never reverts.
- **Enrolment:** `enroll(safe, root, height, start, signature)` is permissionless. The owner check is a view call (STATICCALL), so it can't store a certificate the way validateUserOp does; a certificate (5.7 KB) wouldn't fit a confirmation anyway. D12's properties hold:
  - the certificate binds the chain, the owner contract, the Safe, the root, the height and the start
  - start nonces only grow
  - only valid certificates are stored
  - one slot per Safe (root, start in 40 bits, height in 8 bits); the tree seed is derived from the chain, the owner, the Safe and the start
  - Anyone may send it: a relayer, the member, or the Safe itself in a MultiSend next to `swapOwner` (tested in the upgrade below).
- **Address:** CREATE2 through the deterministic deployment proxy, with KEY as the salt; the init code holds the code, the parameter set, the verifier's address and KEY. The owner's address is the same on every chain, and so is a Safe that Safe's factory creates with those owners (tested under two chain ids).
- **No outbound calls** other than to the verifier: an owner contract can't call `approveHash` or anything else.

**Tests.** 8 unit tests, and 15 integration tests run on each release. The full suite passes: 330 tests; the 12 skipped are in WotsVerifier's checksum suites.
- a 2-of-3 Safe of three owners: enrolment, an ETH and an ERC-20 transfer; one signature short; the same owner twice
- the Safe's nonce during execution (probe), and the same answer before and during execution
- a replacement at the same nonce with slot 1 (a cancellation, as Safe's app builds it), after which the original is refused
- a key used for another nonce is refused, including SafeTx fields that lie to match the key
- a signature or a certificate for another Safe or another chain is refused
- messages through the fallback handler; refused for another Safe, message or chain, and across kinds; a phished SafeTx hash is refused
- **upgrade in place:** a 2-of-3 ECDSA Safe swaps one owner per transaction, each swap in a MultiSend with the new owner's `enroll`. The swaps are signed by two ECDSA owners, then by a WinterlockOwner and an ECDSA owner, then by two WinterlockOwners. The Safe keeps its address, and at the end the ECDSA keys are refused (GS026).
- the same owner and Safe addresses under another chain id
- enrolment rules: bindings, start order, field bounds; malformed signatures; the deterministic address
- **Mutation checks:** a test fails without each of the SafeTx hash check, the SafeMessage check, the start rule, the root alignment, and the chain or the Safe in the certificate digest.

**Gas and sizes** (D6, operation trees of height 10: 512 nonces × 2 slots). Transaction gas as Forge measures it (below), Prague pricing, steady state: nonce ≥ 1, recipient balances nonzero.

| `execTransaction` | v1.4.1 | v1.5.0 |
|---|---|---|
| ETH transfer, 2-of-3 ECDSA owners | 65,794 | 65,302 |
| ETH transfer, 2-of-3 WinterlockOwners | 247,250 (3.76×) | 244,861 (3.75×) |
| ERC-20 transfer, 2-of-3 ECDSA owners | 72,586 | 72,067 |
| ERC-20 transfer, 2-of-3 WinterlockOwners | 253,933 (3.50×) | 251,604 (3.49×) |

- **About 90k gas per WinterlockOwner signature.** Calldata is about 24k of it: the ERC-20 transaction carries 4,196 bytes against 644, which costs 53.7k gas against 4.8k at 4 and 16 gas per byte. Execution is the other ~65k: about 55k for the WOTS verification, and about 10k for calling the owner (a cold account and slot, 1.8 KB copied into the call) and recomputing the SafeTx hash.
- **Compared with Kernel 2-of-3** (+160k over Kernel with ECDSA, 2.12×): the absolute premium is similar, +180k. The ratio is higher because an ECDSA Safe transaction is cheap, with no 4337 overhead.
- **Sizes:**

  | Per owner | Data | As a confirmation (65 + 32 + data) | Transaction Service cap |
  |---|---|---|---|
  | Transaction, height 10 | 1,757 B | 1,854 B | fits (5,000 B) |
  | Transaction, height 20 | 1,997 B | 2,094 B | fits |
  | Message (stateless) | 5,737 B | 5,834 B | **too large** |

- **Messages on-chain:** the 2-of-3 signature an app receives is 11,668 bytes. Checking it costs 190.9k gas for the call on v1.5.0 and 233.5k on v1.4.1, whose handler goes through the Safe twice; the app's calldata comes on top.
- **One-time costs per member and chain:** deploying the owner takes 1.60M gas (7,114 bytes of runtime code); `enroll` takes 251k gas (5,892 bytes of calldata, one new slot), and the same again for each rotation.
- **How the gas was measured.** This Forge (1.8.3) runs with `isolate = true` by default: every call a test makes at the top level is its own transaction, with intrinsic gas, the EIP-7623 floor, fresh access lists and committed storage. `vm.lastCallGas()` reports that transaction's gas. For a plain storage write it matched an anvil receipt exactly (26,413). Refunds are not subtracted; none of the transactions above earns one. The figures move by a few dozen gas whenever the owner's code changes, since its address, and with it the signatures' bytes, change too.

**Problems and risks.**
- **Messages don't fit the Transaction Service:** 5,834 bytes against its 5,000-byte cap, on both its message endpoints. Options:
  - leanSphincs-s for the stateless key: its 4,164-byte signature makes a 4,314-byte entry. D12 chose leanSphincs for its Light-tier signature budget.
  - approving messages on-chain, with SignMessageLib in a WOTS-signed transaction; the handler then accepts an empty signature
  - collecting message signatures outside the service
  - Even then, apps receive 11.7 KB for 2-of-3 and pay 190–230k gas per check. Some off-chain consumers may cap signature sizes.
- **Enrolment comes first.** Each member needs an `enroll` transaction per Safe and chain (251k gas, 5.9 KB) before the Transaction Service accepts that member's confirmations, because it checks them against chain state. A rotation invalidates confirmations already collected under the old tree.
- **Deployment is costly:** 1.6M gas per member per chain for a full contract. Under Glamsterdam's state pricing, which made the validator's deployment cost seven times more on Sepolia than on Arbitrum Sepolia, that could reach about 11M on L1. An ERC-1167 clone carrying KEY as an immutable argument would cost under 0.1M gas (estimate) and up to about 3k more per transaction (a delegatecall to the shared implementation, warm after the first owner). Not built.
- **Who executes:** a WinterlockOwner has no EOA. Once a transaction has its signatures, anyone with gas can execute it: a relayer, or any member's wallet. **Checked live on 2026-11-06:** Safe's app shows the Winterlock owners' confirmations. An ordinary MetaMask account that isn't an owner executed a transaction there that the two proxy owners had confirmed through the signer (2-of-2 test Safe on Sepolia, nonce 6, 293,777 gas, the same as executing from the signer). So a team can sign with the signer and execute from Safe's familiar UI with any funded wallet.
- **No delegates:** the Transaction Service registers a proposer (delegate) with an owner's EIP-1271 signature over an EIP-712 `Delegate` hash, which WinterlockOwner refuses by design. A proposal must therefore carry a WinterlockOwner's own signature, with that owner as sender.
- **Typed data of modules gets no answer:** WinterlockOwner signs only SafeTx and SafeMessage. A module that asks the Safe to check its own typed data, such as Safe's 4337 module with its SafeOp, needs its type added, with its own nonce binding.
- **The lock-down is more than the owners:** the constraint "no ECDSA path left over" applies to modules, the guard and the fallback handler too. The upgrade test checks the owners only.
- **Safes before v1.3.0** use an EIP-712 domain without a chain id. Not supported.
- **Forge's incremental build is stale for the owner:** after an edit to `WinterlockOwner.sol`, Forge recompiled that file alone ("Compiling 1 files"), and the tests, which embed its creation code through `SafeOwnerDeployment`, kept the old bytecode. A mutant then passed every test, while the same mutant, recompiled together with the tests, failed its test. A first mutation run was fooled this way. After changing the owner, run `forge build --force`.

**2026-11-05: Safe owner, live on Sepolia** (`bench/safe/live.py`, `bench/safe/SafeSignerHelper.sol`; results in the git-ignored `bench/safe/results-sepolia.json`)

The question: does the spike's design work with a real Safe and Safe's hosted Transaction Service (version 6.14.0)? For transactions, yes, unchanged: the service accepts proposals and confirmations from WinterlockOwners, shows them as contract signatures, and indexes their execution. Messages and delegates are refused, as the spike predicted.

**Setup.**
- **Safe v1.4.1 with the SafeL2 singleton** (`0x29fcB43b46531BcA003ddC8FCB67FFE91900C762`), created through the canonical factory (`0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67`), threshold 2, CompatibilityFallbackHandler `0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99`. Why SafeL2:
  - Where the app's multi-chain creation feature is on, it creates a v1.4.1 Safe with the L1 singleton plus `SafeToL2Setup.setupToL2`, which switches the Safe to SafeL2 on every chain but mainnet (`createNewUndeployedSafeWithoutSalt` in the wallet's create logic). Elsewhere it takes SafeL2 when the chain is marked L2. Sepolia's flags come from Safe's config service and weren't checked.
  - Starting from SafeL2 gives the same singleton without the setup call, and SafeL2's events let the service index it whether it traces calls or reads events. It reports the Safe as `1.4.1+L2`.
- **Members:** parameter set D6; operation trees of height 10 whose first 16 keys are real, built like the integration tests' trees; leanSphincs stateless keys.
  - The keys derive from a new secret seed in `bench/bundlers/.env`.
  - Signing runs in Solidity on a local anvil that the driver starts and stops.
  - The driver records each (member, nonce, slot) it signs with and refuses to sign a second SafeTx with the same key (D4).
- **Rehearsal first:** the whole run went through on a local anvil fork of Sepolia without service calls. Its gas figures, under pre-Glamsterdam rules, are the second column below.
- **Addresses** (all deterministic):
  - Safe `0x5B81D3ce1Ca48be48F154D8AD060Cf9f883E86B2`
  - owners `0x7141F0c30ABcF3Dc35d9409FFc3383009235c47d` (member 1), `0x2D3C9197237D1F1e1165b1EEE748BC9e1c3f1123` (member 2), `0xfaF53A0b16E45252a2F142B1C10Eecab4fE1Fa14` (member 3, not enrolled)
  - stateless verifier `0x6Dc4DFBccDe0fbeC30b0a4078aB6f45496Fec254`, now deployed on Sepolia at its predicted address

**On-chain steps** (gas used from receipts; all sent by the throwaway deployer, which is not an owner):

| Step | Sepolia (Glamsterdam) | Pre-Glamsterdam (fork rehearsal) |
|---|---|---|
| Deploy the stateless verifier | 6,513,514 | 928,746 (7.0×) |
| Deploy an owner (each of the three) | 11,225,240 | 1,604,182 (7.0×) |
| Create the Safe | 1,483,393 | 305,847 (4.9×) |
| Fund it with 0.001 ETH | 27,729 | 27,329 |
| Enrol a member (members 1 and 2) | 392,088 | 251,460 |
| `execTransaction`, 1 wei to the deployer, nonce 0 | 392,632 | 306,900 |
| `execTransaction`, the replacement at nonce 1 | 287,593 | 284,909 |

- **Transactions:**
  - verifier `0x9847c894d13a911a51134c182377f152a2adadc7549e3b82546dddaa46190215`
  - owners `0x842a4128d239a85fbf083fb9f9b0ea39322611c034e785a553071d73e0531e66`, `0xf08482c82dd5bd14fbfb164be2f8c5369586ffd4c177c2499fcc9f5c3ad67267`, `0xd5b36e4b6286df9688f858483cf1a0aab1218da9c7822078b72cf4fc5661c1eb`
  - Safe `0x61139a01295c242e2df0f2e81f62153e4c47237a413e6f8b8e0588fd8b263c66`, funding `0xf6b4063e462c0df37d68e91823a14527e52c7dc768aa68b1fd174325dc7a7ca0`
  - enrolments `0xff85dd254175fef440c5f68cbe543cf818a70144e22af633eca2cfd7cd418a4b`, `0xd149a39aba40ee7f6e7417c296df4b543b6068d171442539d530326bbd01333e`
  - executions `0x7b70e656f865340c101f26cec8fd7558eb9ec68a02c7d044c891c4cfff1bbc4d` (nonce 0), `0x33b36753f78881530dfe8d08056ead5f8e2a396d5060b8baeec89d2f5fd63c2f` (nonce 1)
- **Glamsterdam's surcharge falls on new state:**
  - deployments cost seven times more, as predicted (about 11M per owner)
  - the Safe's creation costs five times more; that applies to any Safe
  - enrolment costs 141k more, and the first execution 86k more; each writes a new storage slot (the owner's tree, the Safe's nonce)
  - the later execution costs only 2.7k more
- **SafeL2 logs the signatures.** Its `SafeMultiSigTransaction` event carries all of `execTransaction`'s parameters: 4,256 bytes here, 3,708 of them the two owners' signatures. That's about 35k gas per execution, about 15k per WinterlockOwner signature, which the spike's 247k (L1 singleton, Forge) doesn't include. A 2-of-3 execution on this SafeL2 at a nonce above 0 cost 288k gas (a call without value), and 285k under the old rules.
- **Spent:** 0.00142 ETH, including the 0.001 ETH in the Safe. Of the 0.00042 ETH of fees, 0.00029 is the last execution: `cast` picked a 1 gwei priority fee there, against 24 wei to 5 Mwei per gas for the rest.

**Transaction Service calls**, in order (one call per step, except where noted):

| Step | Call | Status | What the service returned |
|---|---|---|---|
| a | `GET /v1/safes/{safe}/` | 200 | already indexed at the first poll, 42 s after the creation block: three owners, threshold 2, nonce 0, master copy SafeL2, `1.4.1+L2` |
| b | `POST /v2/safes/{safe}/multisig-transactions/` | 201 | proposal from member 1's owner as `sender`, with its 1,854-byte contract signature (slot 0) |
| c | `POST /v1/multisig-transactions/{safeTxHash}/confirmations/` | 201 | member 2's 1,854-byte contract signature, echoed back |
| d | `GET /v2/multisig-transactions/{safeTxHash}/` | 200 | two confirmations, both `CONTRACT_SIGNATURE`, `confirmationsRequired` 2, proposer member 1's owner, `trusted` true |
| e | `GET` the same, about 75 s after execution | 200 | `isExecuted` and `isSuccessful` true; executor is the deployer; transaction hash, block, `gasUsed` 392,632 and fee filled in; the 3,708-byte signatures blob |
| f | 2 proposals, 2 confirmations, 2 × `GET …/multisig-transactions/?nonce=1` | 201 × 4, 200 × 2 | both versions at nonce 1, each with two confirmations; after the replacement executed, it is `isExecuted` true and the original stays `isExecuted` false |
| g | `POST /v1/safes/{safe}/messages/` | 400 | `{"signature": ["Ensure this field has no more than 5000 hexadecimal chars (not counting 0x)."]}` |
| h | `POST /v2/delegates/` | 400 | `{"nonFieldErrors": ["No valid signature found for signer=0x7141F0c30ABcF3Dc35d9409FFc3383009235c47d"]}` |

- **Transactions work unchanged.** The service checked each signature with an eth_call to the owner contract and stored it. The execution was built from the signatures as the service returned them; they matched the driver's own byte for byte.
- **The replacement (D4) works.** The original sends 2 wei to the deployer, signed with slot 0. The replacement is an on-chain rejection as Safe's app builds one (a call to the Safe itself, no value, no data), signed with slot 1 by the same two members. The service accepts two proposals at one nonce and lists both. It knows nothing of slots, so it can't warn about a slot used twice; D8 puts that warning in Winterlock's own service.
- **Messages:** refused by the field check, before any signature check. The 5,834-byte entry is over the cap.
  - The error text says hexadecimal characters, but the field counts bytes (safe-eth-py `HexadecimalField` measures the decoded bytes, as its `min_length` of 65 shows), so the cap is 5,000 bytes as the spike assumed.
  - On-chain the same message works: an eth_call of the Safe's `isValidSignature(EIP-191 hash, 2-of-3 signature)` returns `0x1626ba7e` for the 11,668-byte signature, through the fallback handler.
- **Delegates are refused by the owner.** Member 1's owner can't approve the service's `Delegate` hash. The service checks a contract signature with an eth_call of the owner's `isValidSignature`; the same eth_call from the driver returned `0xffffffff`.
  - The request carried a contract signature whose data names the hash without a stateless signature: no data the owner accepts exists, and a full stateless signature would exceed the cap.
  - Proposals therefore have to come from a member's own owner contract, as in b and f.
- **Member 3 isn't enrolled.** By design its owner refuses every transaction signature, so the service would too, until it enrols.
- **Safe's app (app.safe.global), checked by hand after the run:** the Safe opens read-only with no changes on Safe's side.
  - **History:** nonce 0 shows as sent, and nonce 1 as rejected, because the app recognises the slot-1 replacement as its own on-chain rejection. The unexecuted original at nonce 1 isn't shown, and the queue is empty.
  - **Each entry:** two confirmations, from member 1's and member 2's owner contracts. The proposer is member 1's owner; the executor is the deployer, a plain account that isn't an owner.
  - **Owners:** shown as plain addresses, like any owner without a name. Adding the Safe offers to put each signer in the address book, so a team can name its Winterlock owners there.
- **So for transactions, the Safe route needs no change to Safe's contracts, its Transaction Service or its app.** Winterlock's own pieces are the owner contracts and a signer that posts proposals and confirmations through the service API. Not checked yet: whether the app lets a connected account that isn't an owner press "Execute". A Winterlock relayer or signer can always execute directly, as here.

**2026-11-05: proxy owners for the Safe route** (`src/safe/WinterlockOwner.sol`, `src/safe/WinterlockOwnerFactory.sol`, `script/DeploySafeOwner.s.sol`)

- **The design:** a member's owner is a 77-byte proxy, Solady's ERC-1167 clone with immutable arguments, that carries the member's stateless key.
  - It delegates to one WinterlockOwner implementation per chain and parameter set, made by a factory with CREATE2 and the key as the salt.
  - The proxy reads the key from its own code, never from calldata.
  - Digests, tree seeds and trees stay bound to the proxy's address and storage.
  - The implementation, factory and stateless verifier come from the deterministic deployment proxy with fixed salts, so an owner's address depends only on their code and the key: the same on every chain (tested, and a mutant that puts the chain id into the salt is caught).
- **The bare implementation is harmless:** its key reads as zero, so no certificate or message verifies there, no tree can be stored, and every transaction signature is refused. Proxies with a zero key or none are refused the same way.
- **Factory:** `deployAndEnroll` creates an owner and enrols its first tree in one transaction; the certificate is signed for the predicted address.
- **Gas, old pricing:** a member's owner costs 74k to deploy (was 1.6M), or 255k together with its first tree. Each owner check costs about 3k more the first time in a transaction (a cold account), 0.5k after. A 2-of-3 `execTransaction` costs about 3.5k more.
- **Gas under Glamsterdam pricing:** estimated with EIP-8037's state charges, calibrated against the Sepolia receipts to within 6k and cross-checked with read-only `eth_estimateGas` on Sepolia.
  - A member's owner: about 0.34M (was 11.2M).
  - Owner plus first tree: about 0.61M.
  - Once per chain for all teams: about 11.6M for the implementation and 2.7M for the factory.
- **Deploying on Glamsterdam chains:** use `--broadcast --skip-simulation --slow`. Otherwise Forge sets gas limits from its own old-price simulation, and the transactions run out of gas.
- **Tests:** 7 mutants caught. One survives by design: removing the zero-key check in signature verification, which the verifier already refuses.
- **A test bug fixed:** in `test_constructorChecks`, Forge 1.8.3 turns `new` in test files into its `deployCode` cheatcode, and an expected revert from that cheatcode ended the test as passed. So only its first check had ever run. It now deploys with plain CREATE, and a mutation run confirms every check executes.
- **Out of date:** `bench/safe/live.py` still builds owners with the old full-contract constructor; the signer (below) replaces it.

**2026-11-05: Safe messages within the Transaction Service's cap** (`docs/notes/safe-messages.md`, `test/integration/SafeMessages.t.sol`, `test/StatelessVerifierS.t.sol`)

Three options, measured. The full comparison is in the note.
- **A. leanSphincs-s as the stateless key:**
  - Fits the cap: 4,314 bytes per owner. Verifies for 38.9k gas (42.6k without via-IR), against 52.8k.
  - Its signature budget is estimated, not proved: 20k / 2.1M / 67M per signer tier, against leanSphincs' proved 210k / 22M / 1.15B. Hardware signing takes twice as long.
  - Switching needs new seeds, owners, verifier and Kernel validator for every member.
  - A later 24-byte version would no longer fit the cap.
- **B. On-chain approval through Safe's SignMessageLib:**
  - The members' WOTS keys approve the message in a Safe transaction: 265–267k gas, against 85–86k with ECDSA owners. An app's check then costs 19–22k, with an empty signature.
  - Works with Permit2 and the `siwe` library. Doesn't work with viem: its ERC-6492 validator reverts on signatures under 32 bytes, and an ERC-6492 wrap then fails Permit2.
  - Safe's Transaction Service ignores these approvals, and nothing in Safe can revoke one; a custom delegatecall library can (tested).
  - One member alone can't approve, and a phished stateless signature of the approval's hash is refused.
- **C. Stateless signatures collected outside Safe's service:** the 2-of-3 signature (11.7 KB) already verifies on-chain through the Safe. Winterlock's collection service (D8) would store and serve it.
- **Every option:** EIP-2612 permits with OpenZeppelin's `ERC20Permit` accept only ECDSA, so no smart account works with them.
- **Safe's app:** its "always use on-chain signatures" setting answers apps too early or not at all (read from its source). So both B and C need a Winterlock signer that answers apps itself, over WalletConnect.
- **Decided as D14:** keep leanSphincs (D12 stands). Use B for messages that apps check on-chain, such as permits, and C for messages checked off-chain, such as sign-in.
- **Proposed, not built:**
  - a WinterlockOwner signature kind that defers to the Safe's own approval, so a wallet can return a short signature viem accepts
  - building SignMessageLib with the release settings in `setup.sh`

**2026-11-05: minimal signer** (`signer/`)

A Python command-line signer for the Safe route.
- **Crypto:** WOTS (D6) and leanSphincs implemented natively (C-backed keccak).
- **Checked against the Solidity signers byte for byte:** leaves, signatures, trees, keys and the owner formats. All upstream leanSphincs known answers match.
- **Checked against the real contracts on a local chain:** both owner entry points, the verifier, `enroll`, and a Safe v1.4.1 SafeL2 execution.
- **Safety rails:**
  - One seed file. Operation trees mix in randomness kept only in the key log, so a signer that lost its log can't rebuild an old tree, and a restore always certifies a fresh one.
  - An append-only, checksummed key log, written and fsynced before a signature leaves the signer.
  - One hash per key. Slot 0 first, slot 1 for a replacement, a third version refused.
  - It builds the SafeTx itself and compares the hash with the Safe's.
  - It checks the owner, the nonce and the enrolled tree before signing, and verifies each signature with the owner contract before posting.
  - It refuses to sign if the service shows a signature from its current tree that its log doesn't know.
- **Commands:** init (and restore), address, enroll (deploy, rotate), propose (and cancel), confirm, queue, execute, status, plus an offline file mode for peer-to-peer use.
- **Tests:** 43, including an end-to-end run of a 2-of-3 Safe against a mock Transaction Service.
- **Speed, on 12 cores:**
  - a WOTS signature in 4 ms
  - a leanSphincs signature in 0.24 s and its key in 0.13 s
  - a height-10 tree in 0.3 s, height 12 in 1.2 s
- **Live on Sepolia:** a 2-of-2 Safe `0x60361563278E85da267C1198f8fBdc2cf43e38ED` with new seeds. The owners were full contracts, from before the proxy change.
  - Proposal and confirmation through the hosted service: 201 and 201.
  - Execution: `0x88de9dfee61300fa0ffe4b441cc52ee130a02992f6e7652b1ed032708e9f5313`, 384,803 gas.
  - The service shows both confirmations as contract signatures.
- **Gaps before real use:** a hardware signer, a hard stop at the stateless key's budget, and an audit. Since built: a recovery phrase, an encrypted seed, moves between devices, and WalletConnect with message signing (below).

**2026-11-05: proxy owners, live on Sepolia** (`signer/`, `signer/tools/live_check.py`)

The question: do proxy owners work end to end with a real Safe and Safe's hosted Transaction Service, driven by the signer alone? Yes, as the full-contract owners did, for 0.60M gas per member instead of 11.6M.

- **Setup:** two new signers with new seeds; a new 2-of-2 Safe v1.4.1 on the SafeL2 singleton through Safe's canonical factory, owned by the members' predicted proxy owners and funded with 0.00001 ETH. Rehearsed first on a local anvil fork of Sepolia with a mock service.
- **Order:** the Safe first, since its owners need not exist yet. Then member 1's `enroll --deploy`: the implementation, the factory, and member 1's owner with its first tree in one `deployAndEnroll`. Then member 2's plain `enroll`, which made its owner the same way.
- **Addresses**, all as the signer predicted offline:
  - implementation `0xC4Aa38F766020e66136cd6cb1c547CeCAd175f2e`, factory `0x13D4cB5F9A9D076dB123CE8Eb5f404e2FA01fEa5`; the verifier `0x6Dc4DFBccDe0fbeC30b0a4078aB6f45496Fec254` was already there
  - owners `0x9Ba62FC5AfeF50566446c6b91C32A9C9451aEA24` (member 1) and `0xe331785F6E7690FC9f9e6C109b7a89D6aca9d3aE` (member 2): 77 bytes of code each, the proxy and the key
  - Safe `0x68f64486FC720D1dB14507bC7Fa64896bE6Bef07`

| Step (Sepolia, Glamsterdam) | Gas used | Node's estimate | Expected (proxy owners, above) |
|---|---|---|---|
| Implementation, once per chain | 11,412,369 | 11,595,854 | about 11.6M |
| Factory, once per chain | 2,618,037 | 2,661,929 | about 2.7M |
| `deployAndEnroll`, member 1 | 604,507 | 610,472 | about 0.61M |
| `deployAndEnroll`, member 2 | 604,477 | 610,442 | about 0.61M |
| Create the Safe | 1,371,909 | 1,396,021 | |
| `execTransaction`, 1e11 wei to the deployer, nonce 0 | 388,733 | 397,239 | |

- **Gas limits:** the node's estimate times 1.2. The largest, the implementation's, was 13.9M, under the 16.7M cap.
- **Against the full-contract owners** (the minimal signer's live run, same chain):
  - a member's owner and first tree: 0.60M instead of 11.6M (11.2M to deploy, 0.39M to enrol)
  - the execution: 3.9k more (388,733 against 384,803), the two owners' DELEGATECALLs; 3.5k more in the old-pricing rehearsal (302,577 against 299,035)
- **Transaction Service:**

  | Call | Status | What it returned |
  |---|---|---|
  | `GET /v1/safes/{safe}/` | 200 | indexed at the first poll: both owners, threshold 2, `1.4.1+L2` |
  | `POST /v2/safes/{safe}/multisig-transactions/` | 201 | member 1's proposal, slot 0 |
  | `POST /v1/multisig-transactions/{safeTxHash}/confirmations/` | 201 | member 2's confirmation, slot 0 |
  | `GET /v2/multisig-transactions/{safeTxHash}/`, 90 s after execution | 200 | `isExecuted` and `isSuccessful` true, both confirmations `CONTRACT_SIGNATURE` (1,758 bytes each), the deployer as executor |

- **Transactions:**
  - implementation `0x8ff033b3bff27042cc16298607c3eb70f479de83313614daeb5f86399883c50c`, factory `0x788e7a89129ef12fb9f07167afc7ce745141e20bfc72b8a5353f33be6c987bdd`
  - Safe `0x72551f94187d12c6e15b5ab8588e2579f00c65fd42f21ca1d51162e9f1938bc9`, funding `0x3a7e8c64530d9688db236dd35da3c112142402a9b23af84dc860360b13a6b2bb`
  - `deployAndEnroll` `0xd2b7d2fd1b7b28084f9a169b8eb03fdaebe1b34f5af0f460bcf8da0f0fa8a26e` (member 1), `0x685bd141792dbb426c9389b0153f2279915d03f145ac8e8244465b7d6c38117d` (member 2)
  - execution `0x0f0040b8ba88605ad5591847244b8e19c95e21c33623871dc272875c2ed6ff46` (SafeTx `0xc9d8851cfb3fbb0fb97d8ed551bbc74e9e1bee06faff88f4cf0a7aa1bb8c1be2`)
- **Spent:** 0.0000099 ETH, nearly all of it left in the Safe; fees were 3.9e-10 ETH at 23 wei per gas.
- **Nothing differed from the local run** apart from the gas pricing.

**2026-11-05: signer recovery and device moves** (`signer/`, `docs/notes/signer-recovery.md`)

- **Recovery phrase:** 24 BIP-39 words that encode the signer's 32-byte seed directly. Existing seeds get a phrase without their owner address changing, and there is no second secret.
  - `init` shows the phrase once and asks for three random words before saving anything. `backup --check` repeats that later, and `status` reminds after 90 days.
- **Seed at rest:** encrypted with scrypt and ChaCha20-Poly1305. Only commands that sign, certify or export ask for the passphrase.
- **Moving to a new device** (the old one still works): the new device shows a one-time move code, the old device exports an encrypted bundle (the key log, no secret keys), then locks itself and deletes its seed. The new device checks the bundle against the chain and Safe's service, and keeps the same trees, with no fee.
  - Tested failure modes: the same bundle on two devices, exporting twice, a changed or truncated bundle, an interrupted move, a stale bundle.
- **Lost device:** restoring from the phrase certifies fresh trees, one `enroll` per Safe and network. The signer lists which pending approvals stop counting.
- **Copied or rolled-back key logs** are detected offline (device identity, the log's file identity, a record counter) and sign nothing until their trees are retired or the copy is adopted.
- **Not protected:**
  - a whole-machine rollback (a VM snapshot from before a move)
  - anyone holding the phrase
  - malware on an unlocked device
  - deliberate tampering with the tracking files
- **Tests:** 38 new signer tests.

**2026-11-05: WalletConnect bridge** (`signer/`, `docs/notes/walletconnect.md`)

The signer answers dapps over WalletConnect v2 as the team's Safe. It implements the needed part of the protocol itself: no suitable Python library exists (GPL or unmaintained), and Reown has no Python SDK. The crypto and relay login match WalletConnect's own test values, and dapps built on the official JS SDK work with it through a stand-in relay.

| Request | What happens | What the dapp gets |
|---|---|---|
| Transactions, batches | Decoded, signed by this member, proposed through Safe's service | The SafeTx hash, as Safe's own app answers |
| Sign-in and other messages checked off-chain | Stateless signatures from k members, collected peer to peer or by a small endpoint, checked through the Safe | The combined signature (11.7 KB for 2 of 3) |
| Permits and other messages checked on-chain | Approved in a Safe transaction through SignMessageLib | `0x` after execution |
| Bare hashes, `eth_sign`, another site's sign-in, the Safe's own typed data, Kernel's Enable data, risky self-calls | Refused with the reason | An error |

- **Locked devices refuse dapps too:** message signing goes through the same check as transactions, so a moved or locked device signs nothing.
- **Open:**
  - viem refuses `0x`, so on-chain approvals need the owner signature kind in D14's to-do list
  - one dapp session at a time
  - the dapp's name and URL aren't verified, so the sign-in check compares only what the dapp claims
- **Tests:** 42 new signer tests; together with the recovery work, 126 pass.

**2026-11-06: WalletConnect, live on Sepolia** (`signer/tools/live_walletconnect.py`, `live_dapp.js`)

A scripted dapp on the official SDK (`@walletconnect/sign-client` 2.26.0) paired through Reown's relay with member 1's `connect`, for the 2-of-2 test Safe of proxy owners (`0x68f6…ef07`). The script played member 2 and the gas account, and the dapp checked every answer against Sepolia with viem 2.57.16. Two runs; numbers from the second.

| Step | What the dapp got | Checked by the dapp |
|---|---|---|
| Pairing | a session in 1.0 s, with the Safe as its account | — |
| Sign-in (`personal_sign`) | the Safe's combined signature, 11,668 bytes, 7.2 s after asking (both members sign in about 1 s each) | viem's `verifyMessage`: valid; for a changed message: invalid. The Safe's `isValidSignature`: the magic value |
| Transfer (`eth_sendTransaction`) | the SafeTx hash at once; after member 2 confirmed and the gas account executed (290,889 gas), the receipt of the SafeTx hash from the wallet | the receipt matches the chain's |
| Permit2 (`eth_signTypedData_v4`) | `0x` once the SignMessageLib approval executed (400,441 gas), 26 s after asking | `isValidSignature(hash, 0x)`: the magic value. viem's `verifyTypedData`: invalid, as expected |

- **Reown's relay accepts the wallet's approval through `irn_publish`,** although SDK 2.26.0 dapps propose through `wc_proposeSession`. This was the open question in the bridge's notes.
- **The relay carries the 11.7 KB answer** without trouble.
- **The SDK refuses a dapp's own `eth_chainId` request** because it isn't a session method. Dapps read the chain and account from the session, so the wallet needs no change.
- **Cost:** about 11.8M wei in fees for the two executions, at Sepolia's base fee of about 30 wei.

**2026-11-06: a real dapp, and Safe's app**

A member ran the signer on their own computer, from a small kit: the signer and both members of the 2-of-2 test Safe (`0x68f6…ef07`), taken over with `device adopt`. The dapp was Reown's AppKit lab (lab.reown.com, the wagmi demo), reached over WalletConnect, on a public Sepolia RPC endpoint.

| Request | Path | Result |
|---|---|---|
| Send transaction | Proposed to Safe's service (nonce 5); member 2 confirmed and executed it with the signer | Executed, 293,681 gas |
| Send transaction, executed in Safe's app | Proposed and confirmed by the two members (nonce 6); executed in Safe's app by a MetaMask account that isn't an owner | Executed, 293,777 gas |
| Sign message (`personal_sign`) | Off-chain: both members' stateless signatures, combined into the Safe's | The lab got the Safe's signature |
| Sign typed data (the lab's example names a verifying contract) | On-chain: a SignMessageLib approval (nonce 7) | Executed, 400,565 gas; the lab got `0x` |

- **Safe's app works as the team's dashboard:** it shows the Winterlock owners' confirmations, and anyone can execute from it once they're in.
- **Found and fixed:** `--wait-for-execution` failed on the public endpoint. It balances across nodes, and one a block behind refused the log query's range. The bridge now looks back 64 blocks and treats a refused query as "not executed yet".
- **The lab doesn't verify signatures:** it only shows that the wallet answered, so `0x` passes there. Dapps that verify with viem would refuse it (D14's to-do).
- **Usability snags:**
  - finding the WalletConnect link in AppKit's dialog (Connect Wallet → WalletConnect → copy link)
  - `confirm` wanting `--safe-tx-hash` instead of taking the hash as a plain argument

**2026-11-06: Owner v2, contracts** (`src/safe/WinterlockOwner.sol`, `src/safe/WinterlockOwnerFactory.sol`, `src/SharedWotsVerifier.sol`, `script/DeploySafeOwner.s.sol`, `test/WinterlockOwner.t.sol`, `test/integration/SafeWinterlockOwner.t.sol`, `test/integration/SafeMessages.t.sol`)

Phase 1 of [notes/owner-v2.md](https://github.com/winterlock-eth/winterlock/blob/pre-cleanup-2026-12/docs/notes/owner-v2.md): the contracts, their tests and the deployment script. **Built, not deployed** (deployed on Sepolia later the same day: "Owner v2, live on Sepolia"). `WinterlockOwner.sol` is now v2; v1 stays in git history, and its Sepolia deployment keeps working. The signer still builds v1 owners from its pinned bytecode until its own phase.

**What's built**, as the note proposes:
- **Devices:** device 0 is the member key in the proxy's code. Devices 1–3 hold leanSphincs-keccak device keys, checked by the same stateless verifier. Per device, two words: the key, and the generation with an active flag.
  - `certifyDevice(device, generation, key, signature)`: the member key signs; the generation must be the stored one plus one; devices 1–3 only; both halves of the key set. It replaces an active device's key.
  - `revokeDevice(device, generation, signature)`: the member key signs; the device must be active at that generation; it turns inactive and keeps its generation.
  - Anyone may send either. Events `DeviceCertified` and `DeviceRevoked`.
- **Trees per Safe and device:** `enroll(safe, device, root, height, start, signature)`, signed by the device's key (the member key for device 0) while the device is active. One word: root ‖ generation (16 bits) ‖ start (40) ‖ height (8). Within a generation, start nonces only grow per Safe and device; a tree of an earlier generation sets no bound. A tree verifies only while its device is active at the tree's generation.
- **Signatures** (one byte more than v1 for transactions and messages):

  | Kind | Layout | Size per owner |
  |---|---|---|
  | Transaction, slot 0 or 1 | `[slot][device][safe: 20][SafeTx: 320][WOTS: 1,176][path: 24 × height]` | 1,758 B at height 10; 1,855 B as a confirmation |
  | Message | `[0x02][device][safe: 20][keccak(message): 32][stateless: 5,684]` | 5,738 B; 5,835 B as a confirmation (over the service's cap, as in v1) |
  | Approved | `[0x03][safe: 20][keccak(message): 32]` | 53 B; 150 B in Safe's encoding |

  - The approved kind is valid when the hash is that Safe's SafeMessage hash and a staticcall to `signedMessages(hash)` answers nonzero. An account without code, a revert, and an answer shorter than a word count as not approved. The hash is checked first, so a Safe is only asked about its own SafeMessages.
- **Digests,** with `v2` domains, all naming the chain and the owner: device certificate (device, generation, key), revocation (device, generation), tree certificate (Safe, device, generation, root, height, start), message (Safe, device, generation, SafeMessage hash), tree seed (Safe, device, generation, start). Public views: `deviceDigest`, `revocationDigest`, `certificateDigest`, `messageDigest`, `treeSeed`, `devices(device)` and `tree(safe, device)`.
- **Factory:** the same model; `deployAndEnroll` enrols device 0. The salts name v2 (`Winterlock.safe-owner.implementation.v2`, `….factory.v2`).

**One change from the note: WOTS verification moved into a shared contract,** as the note's fallback foresaw.
- **v2 with WOTS inline came to 10,301 bytes,** against the budget of about 8,500. Removing one feature at a time showed where the 3 KB went: certify and revoke 1.05 KB, the device and digest views 0.68 KB, the approved kind 0.54 KB (its call written in Solidity), the public constants 0.40 KB. Even without the optional parts it stayed near 9.5 KB.
- **`SharedWotsVerifier`** (2,484 bytes) is WotsVerifier behind one external function, for every parameter set. It has no state and no constructor arguments, and goes through the deterministic deployment proxy (salt `Winterlock.wots-verifier.v1`), like the stateless verifier. The implementation takes its address as a third constructor argument.
- **The approved kind's call** is written in assembly like the verifier calls, which took the implementation from 8,472 to 8,144 bytes.

**Sizes and deployment.** Forge, Prague pricing.

| Contract | Runtime bytes | Deploy gas (Prague) | Glamsterdam (Sepolia) |
|---|---|---|---|
| Implementation v1 | 7,236 | 1,629,027 | 11,412,369 (measured) |
| **Implementation v2** | **8,144** | 1,829,675 | about 13.0M (estimate) |
| **SharedWotsVerifier** (new) | 2,484 | 589,027 | about 4.1M (estimate) |
| Factory v2 (v1: 1,551) | 1,563 | 399,428 | about 2.7M |
| A member's owner (proxy) | 77 | 74,228 | about 0.33M |

- **The estimate:** EIP-8037's state gas, (120 + runtime bytes) × 1,530, plus the 0.36M that v1's node estimate had on top of its state gas. For the implementation that is 12.64M + 0.36M.
- **Within the cap at 120%:** 13.0M × 1.2 is about 15.6M, under 16,777,216. At Forge's default of 130% it would be about 16.9M, over the cap. So the script's instructions now pass `--gas-estimate-multiplier 120`.
- **Once per chain on Sepolia,** about 4.1M for the WOTS verifier, 13.0M for the implementation and 2.7M for the factory; the stateless verifier is already there.

**Gas.** Forge, Prague pricing, as in the spike: each call its own transaction, steady state, D6 trees of height 10. v1 was re-measured today with the same Forge.

| `execTransaction`, 2-of-3 | v1.4.1 | v1.5.0 |
|---|---|---|
| ETH transfer, v1 owners | 250,864 | 248,365 |
| ETH transfer, v2, signed by device 0 | 257,760 (+6,896) | 255,415 (+7,050) |
| ETH transfer, v2, signed by device keys | 262,128 (+11,264) | 259,783 (+11,418) |
| ERC-20 transfer, v1 owners | 257,475 | 255,072 |
| ERC-20 transfer, v2, device 0 | 264,491 (+7,016) | 262,062 (+6,990) |
| ERC-20 transfer, v2, device keys | 4,312 more than device 0 | 4,372 more |

- **The shared WOTS verifier costs about 4.4k for the first signature in a transaction and 1.7k for each one after** (`test_gas_sharedWotsVerifier`). WOTS verification linked in costs 53,876 gas; through the verifier, 58,227 cold and 55,562 warm. Cold includes the verifier's account (2.6k); warm is the call and copying the signature into it. End to end, one owner's check of a SafeTx went from 66,242 to 71,005 (first in a transaction) and from 63,554 to 65,817 (second). The rest of the difference is v2's longer seed and the device checks.
- **Device keys add a storage read each,** the device's state: about 2.2k per signature, 4.3–4.4k for two.
- **Messages:** an app's 2-of-3 stateless check costs 197,908 gas on v1.5.0 and 240,564 on v1.4.1 (v1: 196,424 and 238,887).

| Device keys and trees | Gas | Calldata |
|---|---|---|
| `certifyDevice` | 250,570 | 5,860 B |
| `revokeDevice` | 249,350 | 5,828 B |
| `enroll`, a first tree, device 0 | 251,390–251,630 | 5,924 B |
| `enroll`, a first tree, a device key | 251,630–251,780 | 5,924 B |

- **All four sit exactly at EIP-7623's calldata floor** (21,000 + 10 gas per calldata token; the test logs both). The 5.7 KB stateless signature puts the floor above their execution, so under Prague neither the device key's two storage reads in `enroll` nor `certifyDevice`'s two new storage slots show in the totals. v1's 251k enrolment was floor-bound too.
- **Under Glamsterdam,** new storage costs more and execution may rise above the floor. Not measured: the note's estimate of about 0.5M for `certifyDevice` on Sepolia (two new slots) stays an estimate.

| The approved kind, each call cold | v1.4.1 | v1.5.0 |
|---|---|---|
| An app's check, the empty signature | 21,811 | 18,828 |
| An app's check, 2 approved signatures (300 B) | 51,164 | 44,370 |
| One owner's check on its own | 17,929 | 17,920 |

- **About 13–15k per owner through the Safe,** against the note's 3k. Each owner's check calls the owner's proxy, the implementation (cold for the first owner), recomputes the SafeMessage hash and calls back into the Safe for `signedMessages`. The app's check with two approved signatures still costs less than a quarter of the stateless 2-of-3 check (198k on v1.5.0, 241k on v1.4.1).

**Tests.** 87 in the owner's suites, all passing: 21 unit tests (`test/WinterlockOwner.t.sol`, 10 of them new) and, on each Safe release, 20 in `SafeWinterlockOwner.t.sol` (4 new) and 13 in `SafeMessages.t.sol` (4 new). The full suite: 385 pass, 12 skipped (WotsVerifier's checksum suites, as before), none fail.
- **Devices:** certify, revoke and certify again across generations. Old certificates and revocations can't be replayed. Refused: the wrong signer (the device key itself, another key), another chain, owner, device, generation or key, a key with a zero half, device 0, and devices above 3.
- **Trees per device:** a device key enrols only its own device's trees, and only while active. Two devices of one member sign at the same nonce with different one-time keys; neither signature passes under the other's device number, and the Safe counts the member once.
- **Start rules:** start nonces grow within a generation; a new generation may start below the old tree; a generation-1 certificate signed before a revoke can't be used after it.
- **Revoked or replaced devices:** their trees and messages stop verifying, including a confirmation collected before the revoke (GS024 on execution). The member key and other devices keep signing, and a new device key signs once it has enrolled.
- **The approved kind:** refused before a SignMessageLib approval and accepted after, through the fallback handlers of v1.4.1 and v1.5.0, from any two owners, and by Permit2. Refused again once the approval is withdrawn.
  - It can't approve a SafeTx, even with `signedMessages` set for the SafeTx hash itself by a test library.
  - Stand-in Safes: a reverting one, one with a short answer, an account without code and a precompile are all refused.
- **Every kind** is refused for a mismatching Safe or hash: a twin Safe with the same owners, with trees and the approval there too.
- **Unchanged and passing on v2:** transactions, the replacement with slot 1, nonce binding, the bindings to Safe and chain, messages through the fallback handler, the upgrade in place (`swapOwner` in a MultiSend with `enroll`), deterministic addresses, and option A's leanSphincs-s comparison. Option A's test-only owner is a copy of v1 and keeps v1's formats.
- **Mutation checks:** 12 mutants of the owner, each built with `forge test --force`, all caught by the unit tests: dropping the device-state check on transactions, or its generation; signing with an inactive device's key; bounding starts across generations; accepting any later generation in `certifyDevice`; dropping `revokeDevice`'s state check; dropping the approved kind's SafeMessage check or its code check; leaving the generation out of the message or device digest, or the device out of the tree certificate; dropping the device range check.

**Open issues and risks.**
- **The signer's pinned bytecode is v1.** `signer/tests/test_safe.py`'s check that the pinned code matches `contracts/out` now fails, as it should, until the signer phase re-pins. The signer still computes v1 addresses and formats.
- **Deploying v2 needs the 120% multiplier,** or a lower one. The signer's `enroll --deploy` must deploy the WOTS verifier as a fourth shared contract.
- **Revocations are per chain,** like device certificates (decision 3). A device certified on two chains and revoked on one still signs on the other, so the signer must revoke on every chain where it certified.
- **A revoked device's trees stay in storage.** `tree(safe, device)` still returns them; whether a tree verifies depends on `devices(device)`. The signer must check both.
- **Anyone can build an approved signature,** as designed. The owner answers it for any contract that reports its own SafeMessage approved, the implementation included. Only someone who trusts that contract is affected.
- **Generations are 16 bits,** so a device can be certified at most 65,535 times.
- **The views revert for a device above 3** (an out-of-range index), while signatures naming one are simply invalid.

**2026-11-06: Owner v2, signer** (`signer/`, `docs/notes/signer-recovery.md`, `docs/notes/walletconnect.md`)

Phase 2 of [notes/owner-v2.md](https://github.com/winterlock-eth/winterlock/blob/pre-cleanup-2026-12/docs/notes/owner-v2.md): the signer for v2. **Built and tested on local chains, not deployed;** phase 3 deploys v2 on Sepolia and swaps the test Safes' owners (deployed and run live later the same day, with a new test Safe instead of the swap: "Owner v2, live on Sepolia"). The signer on this branch is for v2 only: v1 owners keep v1's signer (main, `a7a175f`), and a v1 signer home opened here says so and how to restore its phrase into a v2 home.

**What's built:**
- **Formats** (`owner.py`): re-pinned from the phase 1 build, now with SharedWotsVerifier as the fourth shared contract and the implementation's third constructor argument. v2's digests, tree seeds and signature kinds (the device byte; the approved kind `0x03`); the views `devices(d)` and `tree(safe, d)`. A tree counts as usable only while its device is active at the tree's generation.
  - **Checked against the compiled contract** on anvil (`tests/test_owner_v2.py`): every digest and tree seed against the owner's own views, for devices 0–3 and generations up to 65,535; the domains, constants and addresses; and every encoding by acceptance and refusal (another device byte, a revoked device, an earlier generation, an unapproved message).
- **Two kinds of signer home** (`member.py`). The member key's home is device 0, as before. A device home (`device new`) holds a random device seed, encrypted like the phrase's, the member's owner address, its device number and its own key log, and no recovery phrase. Both sign the same way: `enroll`, `propose`, `confirm`, `execute`, `queue`, `status`, `connect` and `message` read the home's device from the contract on each chain and refuse, saying why, if it is revoked, replaced or not certified there.
- **Pairing** (`cli_devices.py`): `device new` shows the device key and a **check code**, five BIP-39 words from keccak(owner ‖ device ‖ key). `device certify` on the member key's home shows the code for what it is about to sign and certifies only once the member confirms it (or gives it with `--check-code`); on one or more chains, creating the owner first where it doesn't exist yet. `device revoke` revokes on every chain the key log certified the device on, plus any named, and reports per chain; a chain without an RPC is reported as NOT REVOKED and the command fails. `device list` shows the table per chain.
- **One owner counts once:** `confirm` on another of the member's homes sees the valid signature of device N at the service and doesn't spend a one-time key on it.
- **Approved answers for permits** (`bridge.py`, `messages.py`): once a SignMessageLib approval has executed, the dapp gets k approved signatures of v2 owners (150 bytes each, 300 for 2 of 3), checked with the Safe's `isValidSignature` first. With fewer than k v2 owners, it gets `0x` and the member a warning.
- **Moves and restores:** unchanged for the member key's home, the enroll guard included. A device home doesn't move (its key never leaves it): pair a new device and revoke the old one. A lost device home is revoked.

| Local measurements (anvil, Prague pricing) | Gas |
|---|---|
| `certifyDevice`, first certificate of a device | 250,690–250,840 |
| `revokeDevice` | 249,260–249,350 |
| `enroll`, a device key's first tree (height 6) | 251,600 |
| creating an owner through the factory (`device certify` on a new chain) | 74,228 |

- **Sizes:** a v2 message signature is one byte longer, 5,835 bytes as a Safe confirmation, so a 2-of-3 combined signature is 11,670 bytes (v1: 11,668). A transaction signature at height 10 is 1,758 bytes (1,855 as a confirmation).
- **The viem check** (`tests/test_e2e_walletconnect.py`, `tests/viem_verify.js`): a 2-of-3 Safe v1.4.1 of v2 owners on anvil approves a Permit2 PermitSingle through SignMessageLib, driven over WalletConnect. **viem 2.57.16's `verifyTypedData` accepts the 300-byte approved answer and refuses `0x`,** and refuses the approved answer for a permit the Safe hasn't approved. The test runs when `WINTERLOCK_NODE_MODULES` or `NODE_PATH` names a `node_modules` with viem, and skips otherwise.
- **Tests:** 152, none failing. With both optional `node_modules` given (viem, and the JS SDK dapp's `WINTERLOCK_WC_JS`), all 152 pass; with neither, 150 pass and those 2 skip. Before: 131, 1 skipped, with the pinned-bytecode check failing as phase 1 expected; it now covers all four pinned contracts and passes. New: 21.
  - `test_owner_v2.py` (6): the cross-check above.
  - `test_e2e_devices.py` (7), on two anvils (chains 31337 and 31338): pairing with a wrong and a right check code, certified on both chains; a device home enrols and proposes, a member key's home confirms, a third member executes (2 of 3); the member's other home doesn't sign again; a device message signature; a revoke with one RPC reports one chain revoked and the other not (the device still active there), the device's pending confirmation and message stop counting and its commands refuse; both chains revoked; the same key certified again (generation 2), its old tree void until `enroll`; a new device home replaces device 1 and the old one says REPLACED; a device home has no phrase, doesn't move and certifies nothing.
  - `test_device.py` (5 new): device homes offline: derivation, records, refusals, the check code, `device new` with a passphrase, and a v1 home's message.
  - `test_bridge.py` (1 new): the approved answer, its fallback to `0x`, and both checked before release.
  - `test_e2e_walletconnect.py` (1 new): the viem check; the permit step now expects the approved answer.
  - `test_safe.py` (1 new): amounts shown exactly (below).
  - Updated to v2: the anvil end-to-end tests (enrolment deploys four shared contracts), the vectors (deployment addresses from Forge's prediction of the v2 script; v1's helper still signs the WOTS part, which v2 extends by its device byte).
- **Fixed on the way:** the signer showed 0.1 ETH as `0.100000000000000006 ETH` (a float in `safe.fmt_eth`); amounts are now exact.

**Deviations from the note:**
- **The `device` command keeps `adopt` and `fresh-trees`** next to `new`, `certify`, `revoke` and `list`, with the help text saying which home runs which. Binding states moved from "device ACTIVE" to "key log ACTIVE on this machine", so "device" means a device number everywhere.
- **`device certify` can create the owner** on a chain where it doesn't exist yet (the factory's `deploy`), so a device can be paired before the member key's home has enrolled there.
- **Re-certifying a revoked key** is allowed with a warning, since the contract allows it; a lost or stolen device should be replaced by a new one instead.

**Open issues and risks:**
- **Revocation needs an RPC per chain,** and covers only chains the key log knows of. A member key's home restored from the phrase has an empty log: the member names the chains (`--chain`). Nothing on-chain lists the chains a device was certified on.
- **v1 homes don't open here.** Phase 3's owner swap is signed with v1's signer; afterwards each member restores the phrase into a v2 home (fresh trees, one `enroll` per Safe and chain).
- **The hosted Transaction Service with two devices of one member** is not checked: the stand-in replaces an owner's confirmation with the later one. The signer avoids a second confirmation when one already counts, but after a revoke the member's other home confirms again, and whether the hosted service accepts that replacement is unverified.
  - **Checked live on 2026-11-06: it doesn't.** It answers 201 and keeps the first confirmation; the signer now writes a proposal file for `execute --file` (see "Owner v2, live on Sepolia").
- **Deploying v2's implementation** through `enroll --deploy` uses the node's estimate × 1.2, within the cap by the phase 1 estimate (about 15.6M), not measured on Sepolia.
  - **Deployed on Sepolia on 2026-11-06** (separately, not through `enroll --deploy`): 12,821,325 gas, with a gas limit of 15,632,608.

**2026-11-06: Owner v2, live on Sepolia** (`signer/tools/live_devices.py`, `live_walletconnect.py`, `live_dapp.js`; results in the run directory's `results.json` and `walletconnect-*.json`, not in the repository)

The question: does owner v2 work end to end on Sepolia, with a member signing through a paired device key, a device revoked while a transaction is pending, Safe's hosted Transaction Service, and a dapp that verifies with viem? Yes. Two things needed fixing in the signer, both now fixed with tests: Safe's service keeps an owner's first confirmation, so confirming again after a revoke needed a way around it; and the bridge's receipt lookup failed on Alchemy's free tier.

**Deployment** (done before the run, separately; the addresses match the signer's pinned ones):

| Contract | Address | Gas used | Gas limit |
|---|---|---|---|
| SharedWotsVerifier | `0x272138c7D3b508bd510bE5166fbE2461561e410D` | 4,050,815 | 4,940,940 |
| WinterlockOwner v2 implementation | `0x114caAB223BaccD9BcA92C28ABBCf1edC0C3bCdf` | 12,821,325 | 15,632,608 |
| WinterlockOwnerFactory v2 | `0x90835a46Fb205B7f038B0EE46e798ead45a6fA7F` | 2,636,612 | 3,216,958 |
| stateless verifier (shared with v1) | `0x6Dc4DFBccDe0fbeC30b0a4078aB6f45496Fec254` | already there | |

- **Transactions:** `0x1328a995911af90a2d95a3090ce4cd238002733402fc17150b0455b84f14afab`, `0x3f0b3755e6e6b9396403fd8c0b8aa46019aa8b1ae08b6659e3230763ec1567f3`, `0xbe5eb9ce09bcffbe3e77f0f1fba3a3d76765265ebfc6ab7b894cea7f74ce850b`.
- **Against the estimates** (Owner v2, contracts): the implementation 12.82M against about 13.0M, the WOTS verifier 4.05M against 4.1M, the factory 2.64M against 2.7M. The implementation's gas limit, 15,632,608, stayed under the 16,777,216 cap with 1.1M to spare.
- **Fees:** 0.00325 ETH. The base fee was 18 wei, but these transactions paid a priority fee of about 0.17 gwei. The run's own transactions tip at most 1 Mwei.

**Setup.**
- **Three signer homes,** new seeds, throwaway testnet keys: member 1's home with the member key (device 0), member 1's device home (device 1, no phrase), member 2's home.
- **The Safe:** v1.4.1 on the SafeL2 singleton through the canonical factory with the CompatibilityFallbackHandler, as in the earlier live runs; 2 of 2, funded with 0.001 ETH.
- **Key trees** of height 6 (32 nonces).
- **Addresses:**
  - member 1's owner `0x6162296cE4026c40eDe20C8867f4a6041c969800`, also the owner of device 1's key (`0xc9714bd8…30a6`, check code "among cheese scale climb bright")
  - member 2's owner `0x5b15B68d65a4dEbFd0B130D3e8a8B432e60B93cd`
  - Safe `0x6c315c5c9aDbFE50217B976a70BA54Cd11EC04EA`
- **The gas account** is the throwaway deployer `0x2B3e…3eAe`, not an owner. It sent every transaction and received the transfers.

**On-chain steps** (Sepolia, Glamsterdam pricing, gas used from receipts):

| Step | Gas used | Transaction |
|---|---|---|
| 1. Member 1's owner, created by `device certify` through the factory's `deploy` | 334,756 | `0x09b1fb11f1f4167103aa21dfdfb5dea7e4d7418c519794c9acca3af1632ebe79` |
| 1. `certifyDevice`, device 1, generation 1 | 391,760 | `0xdcf67e32be783231edac5ac7478a26d3a90af4f2368cd91c0ffc4c0785dfb067` |
| 2. Create the Safe | 1,371,897 | `0x081c13c4b7d5a3c1e8867070f455ff2ffafb2754e878f3a27b6997979860f6f1` |
| 2. Fund it with 0.001 ETH | 27,729 | `0x9399a47db001fce74b8fcecd8f007a8946c45e1b631daf79350f232e726db237` |
| 3. `enroll`, member 1's device 1 | 394,136 | `0x71b7fe8d7326b013addbf77e4827fca73186d70f22c315da72b62d7cf3f8710f` |
| 3. `enroll`, member 1's device 0 | 394,136 | `0xc831638b180bd1f92f0a0ba5c475b789ef7a57909718d33e9fb3195a91811963` |
| 3. `deployAndEnroll`, member 2 | 606,065 | `0x41075e50e4dcf6dd056e4c5406618f7b98291528cfb720ff7d9110fbca156d07` |
| 4. `execTransaction`, nonce 0, 1e11 wei to the gas account: device 1 and member 2 | 398,111 | `0x77b6a173246be34c9325c10a29846272c80c622997aef5a131df30d11ae2f5cc` |
| 5. `revokeDevice`, device 1, while nonce 1 was pending | 387,992 | `0x76f251a0a618a32c1c67c512108f89ec303fa926047702b46de53abfd6d9a118` |
| 5. `execTransaction`, nonce 1, 2e11 wei: device 0 (from the proposal file) and member 2 | 298,093 | `0xb2bed2af01872c1030bca9b0945b6ee972a9bbdd6b24a53db146584118f9834e` |
| 6. `execTransaction`, nonce 2, the dapp's transfer (1e11 wei), first dapp run: member 1's member key and member 2 | 298,081 | `0x17789fabfdf2d2559095120e357115ceb23acbe34b2203debeafed7728199b12` |
| 6. `execTransaction`, nonce 3, the Permit2 approval through SignMessageLib, first run | 407,769 | `0xdfa088d02f22920aee6ab8051a5a98060f8735acd25a28f7694f57fef15bf4fb` |
| 6. `execTransaction`, nonce 4, the transfer, second run | 298,093 | `0x8e4c98bde3c519e79f1c425a123d9d5097171b0e883aba694d0dd9010cd665fb` |
| 6. `execTransaction`, nonce 5, the Permit2 approval, second run | 407,769 | `0xa203202cdf3041e1b38af92ed66bd9f6eae7697d0fa2ba699ac296dd68dd2ac6` |
| 7. `certifyDevice`, device 1 with the same key, generation 2 | 390,040 | `0x2da0c6ad40ee9a5be1601e579d78467db65c7074a224c8ea15955c872e9efe49` |
| 7. `enroll`, device 1, generation 2 (nonces 6–37) | 394,136 | `0xe1419ae5c870386015bad6b487d302c5537508ebcabb41fd08a4c130333ca8a3` |
| 7. `execTransaction`, nonce 6, 3e11 wei: device 1 and member 2 | 300,247 | `0x00d26f2654272b53e2406be4d160b6c0627f34564020480c5a4db417c4ef19ae` |

- **Against the estimates and v1:**
  - `certifyDevice` 391,760 and `revokeDevice` 387,992, against 250,570 and 249,350 under Prague and the note's guess of about 0.5M on Sepolia: about 0.14M more than under Prague, as for enrolments, and less than the guess.
  - `enroll` 394,136 for a device key and for the member key alike, against v1's 392,088 on Sepolia; `deployAndEnroll` 606,065 against v1's 604,477–604,507; an owner alone 334,756 (estimate about 0.33M).
  - The first execution, 398,111, against v1's 388,733 at nonce 0 (proxy owners): 9.4k more, with a device key's signature among the two.
  - Later transfers with two member keys: 298,081–298,093 (nonces 1, 2 and 4), against v1's 290,889–293,777 on the kit Safe: about 7k more, as Forge measured for device 0 (+6.9k). With device 1's key at nonce 6: 300,247, another 2,154, the device record's storage read (about 2.2k under Prague).
  - The Permit2 approval through SignMessageLib: 407,769, against v1's 400,441 (+7.3k).
  - Enrolments cost 394,136 each, whether the device's tree slot was new (device 0, device 1's first tree) or held an earlier generation's tree (device 1 at generation 2); the certificates 391,760 (new device words) and 390,040 (generation 2). So Sepolia's extra 0.14M over Prague for these 5.8–5.9 KB transactions isn't new storage, as the 2026-11-05 live section read it. Not investigated further.
- **Sizes:** a transaction signature at height 6 is 1,662 bytes of owner data, 1,759 bytes as a confirmation (v1: 1,758); two of them make a 3,518-byte signatures blob.

**Step 1, pairing.** `device new` on the device home showed the key and its check code; `device certify --check-code` on member 1's home showed the same five words and certified. Member 1's owner didn't exist yet, so `device certify` created it first.

**Steps 3 and 4: the device signs.** The device home enrolled its own tree (generation 1) and proposed the transfer; member 2 confirmed. The service listed both confirmations as `CONTRACT_SIGNATURE`, 1,759 bytes each, member 1's with device byte 1, and indexed the execution within 20 s.

**Step 5: revoking while a transaction is pending.** The device home proposed a second transfer (nonce 1) and member 2 confirmed it. Then member 1's home revoked device 1.
- **The device's confirmation stopped counting at once:** the owner's `isValidSignature(SafeTx hash, its data)` answers `0xffffffff` (it answered the magic value before). `devices(1)` reads the same key at generation 1, inactive.
- **The device home refuses, in words:** `confirm` and `propose` answer "REFUSED: this device (device 1) was REVOKED on Sepolia (chain 11155111) at generation 1: it signs nothing there…"; `status` shows device 1 revoked ("<- this home") and its tree VOID.
- **`execute`** (any home) skips the device's signature as refused by its owner contract and stops: 1 valid of 2.
- **Member 1's home confirmed the same transaction through the hosted service.** What the service did:

| Call (in order) | Status | What the service holds afterwards |
|---|---|---|
| `GET /v2/multisig-transactions/{hash}/` after the revoke | 200 | both confirmations, unchanged: nothing marks device 1's as void, `confirmationsRequired` 2 |
| `POST /v1/multisig-transactions/{hash}/confirmations/`, member 1's device 0 signature (1,759 bytes) | 201 | |
| `GET` the same | 200 | unchanged: member 1's confirmation is still device 1's, with its original submission date |
| `POST /v2/safes/{safe}/multisig-transactions/`, the same transaction proposed again from member 1's home (same SafeTx hash, same key, so the same signature) | 201 | |
| `GET` the same | 200 | unchanged |
| `GET` after the execution (below) | 200 | executed; member 1's confirmation now holds device 0's signature, the one that executed, still with device 1's submission date |

- **Why** (the service's source, `history/serializers.py` and `indexers/tx_processor.py`, as of 2026-11-05):
  - Both endpoints store confirmations with `get_or_create` keyed by SafeTx hash and owner. A second confirmation by the same owner validates, is answered 201, and is dropped.
  - Deleting needs the proposer's signature over a `DeleteRequest`, and the service accepts only EOA signatures for it ("Only EOA and ETH_SIGN signatures are supported"), so no WinterlockOwner can delete a transaction there. No endpoint removes one confirmation.
  - When it indexes an execution, the service overwrites each owner's confirmation with the signature that executed. So history ends up right; only the pending queue is wrong.
- **So any re-confirmation of a pending transaction through the hosted service is silently lost:** after a device's revoke, after a restore from the phrase, and after `enroll --rotate`. The stand-in service in the tests replaced the confirmation instead, so the tests didn't see it, and the signer printed "Confirmed". Safe's app would show the transaction as fully confirmed and build its execution from the void signature (not checked in the app).
- **The way through, chosen:** the confirming home keeps its signature in a proposal file, and the executor combines the file with the service. Nothing is deleted, no extra one-time key is spent, and the service's other confirmations still count. Fixed in the signer (below) and used here: member 1's home confirmed again (the same key, so the same signature), the service again kept device 1's, and `confirm` wrote the file with member 2's confirmation and its own. The gas account ran `execute --file`, which counted each owner once and executed nonce 1.
- **The alternatives:**
  - a replacement at the same nonce (a cancel, signed with each member's second key) and the transfer proposed again at the next nonce, which works with the service and Safe's app but costs two executions and the second keys;
  - deleting the transaction at the service, which no WinterlockOwner can do.

**Signer fixed** (`cli.py`, with tests):
- **`confirm` and `propose` check what the service holds** after posting. If it kept another confirmation of this owner that no longer counts, they say so and write a proposal file (`--out`, or `safetx-HASH.json`) with the new signature and the other members' confirmations that count, and print how to execute with it. `confirm` warns before signing when it sees such a confirmation.
- **`execute --file`** adds the service's confirmations for the same hash to the file's, and counts each owner once, from its first signature that counts. When it lacks signatures and one was refused, it points to the proposal file.
- **`queue`** marks each confirmation that no longer counts, and tells the member when theirs is one.
- **The advice after `init --restore --lost` and `enroll --rotate`** mentions the proposal file.
- **Tests:** the stand-in service now keeps an owner's first confirmation, as the hosted one does. With that change and the old signer, the revoke and restore end-to-end tests failed at execution, as the live run would have. They now confirm again, get the proposal file, see `execute` without it fail and with it succeed, and check `queue` and a repeated `propose`.

**Step 6: a dapp over WalletConnect** (`live_walletconnect.py` and `live_dapp.js`; sign-client 2.26.0, viem 2.57.16, Reown's relay). The dapp paired with `connect` on member 1's member-key home; the script played member 2 and the gas account. Two runs: the first found a bridge bug (below), the second ran after the fix.

| Step | What the dapp got (second run; the first in brackets) | Checked by the dapp |
|---|---|---|
| Pairing | a session in 0.95 s (1.1 s), with the Safe as its account | — |
| Sign-in (`personal_sign`) | the Safe's combined signature, 11,670 bytes, 7.0 s after asking (4.8 s) | viem's `verifyMessage`: valid; for a changed message: invalid. The Safe's `isValidSignature`: the magic value |
| Transfer (`eth_sendTransaction`) | the SafeTx hash at once; after member 2 confirmed and the gas account executed, the execution's receipt for the SafeTx hash on its second poll, 15.9 s after the proposal (first run: none in 10 minutes, below) | the receipt matches the chain's (298,093 gas) |
| Permit2 (`eth_signTypedData_v4`) | the owners' approved signatures, 300 bytes, 26.3 s after asking (11.0 s), once the SignMessageLib approval had executed | **viem's `verifyTypedData`: valid** (both runs); with `0x`: invalid. The Safe's `isValidSignature`: the magic value for both |

- **viem accepts the on-chain path now.** The v1 run got `0x`, which viem refused (D14). The answer is two of Safe's contract signatures (r = owner, v = 0), lower owner first, each carrying the 53-byte approved kind `[0x03][safe][keccak(message)]`; no key signed them.
- **Against the v1 run:** sign-in 7.0 s (v1: 7.2 s), Permit2 26 s (v1: 26 s).

**Signer fixed, second: receipts for dapps on Alchemy** (`bridge.py`, with tests).
- **The bug:** in the first run the transfer executed at nonce 2, but the bridge answered `null` to each of the dapp's `eth_getTransactionReceipt` polls for 10 minutes, and the dapp gave up. Alchemy refused every `eth_getLogs` with HTTP 400: "Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range". The bridge asked from the proposal's block minus 64 to the latest. The 64-block look-back was added after the real-dapp run (2026-11-06, "a real dapp"), so the v1 live run, which asked from the proposal's block, didn't meet it.
- **The fix:** no log query until the Safe's nonce has passed the transaction's. Then the scan goes forward in windows, narrowed to 10 blocks (and then fewer) when a node refuses, and resumes where it stopped. It scans the last 4 blocks again, for nodes of a load-balanced endpoint that lag. `wallet_getCallsStatus` reports a replacement (400) only once that scan has settled past the block where the nonce was first seen passed.
- **Tests** (`test_bridge.py`, 3 new, failing on the old bridge): a node that refuses ranges over 10 blocks with Alchemy's message, where the execution is found in 10-block windows and remembered; nothing asked before the nonce passes, and a later lookup resuming where the last stopped; a replacement reported only once the logs are settled. The lagging-node test is updated for the nonce gate. 155 tests pass.

**Step 7: the same device again, generation 2.** Member 1's home certified device 1's key once more, after warning that the key had been revoked. The device home's `status` then read "ACTIVE at generation 2" and called its old tree VOID ("from generation 1; the device is at 2 now: `enroll`"). `enroll` certified a fresh tree from nonce 6 (the old one, from generation 1, set no bound), and the device proposed a transfer that member 2 confirmed and the gas account executed. The service listed the device's confirmation with device byte 1.

**Spent:** 0.000999200133 ETH from the gas account, of which 0.0009992 ETH is still in the test Safe (the 0.001 ETH funding less the 8e11 wei of transfers back). Fees were 133,223,611 wei (1.3e-10 ETH) for 17 transactions and 7.10M gas, about 19 wei per gas. Before the run, the deployment above cost 0.00325 ETH. The gas account holds 0.0379 ETH.

**Not checked:** Safe's app with this Safe (it would list the void confirmation as one of two), and a third-party dapp that verifies with viem (the scripted dapp verifies with viem itself).

**2026-11-07: Rust core** (`core/`, `signer/tools/core_vectors.py`, `hardware/esp32-core-check/`)

Step 2 of [notes/signer-app.md](notes/signer-app.md), "Order". The question: does a `no_std` Rust port of the Python signer's cryptography and key rules give the same bytes as Python, natively, in WebAssembly and on the ESP32? Yes natively, under Node, in Espressif's QEMU and, on 2026-11-10, on the chip itself: all 54 board checks pass on an ESP32 v1.0.

**What's built:**
- **`winterlock-core`** (`core/`), `no_std` with `alloc`, no floating point, no randomness inside (seeds, salts and phrase entropy are parameters):
  - keccak256: the crate's own sponge over the Keccak-f of `tiny-keccak` (default) or RustCrypto (`sha3` feature: the `keccak` crate under `sha3`). With both features the backend is picked at run time, so one image can time both.
  - the phrase (24 words ↔ seed, the forgiving parser with Python's Unicode sets, named errors) and the pairing check code
  - leanSphincs-keccak: pruned keys, leaves over any range (for two cores), a key from cached leaves, sign, verify
  - WOTS D6: leaves over any range, trees, paths, the Python cache format, `verify_root`
  - derivations: member key, device key, tree secret seed
  - owner v2: key indices, all five digests, the three layouts with parsers, owner addresses from the pinned v2 contracts, signing a transaction, message, device certificate or revocation (each checked before it is returned)
  - SafeTx (fields in: 320-byte words, EIP-712 hash), SafeMessage, EIP-191; amounts shown exactly
  - **the key log's rules** (`pick_slot`, `record_sign`) over a two-method storage trait the platform implements: find a key's use, append a use durably. A WOTS key signs only from the `Recorded` value that the append returns, so a signature can't exist without its record.
- **Fewer permutations than Python, same outputs:** a WOTS randomizer's first block and the leanSphincs WOTS+C prefix are absorbed once per signature, not per try (2 permutations per WOTS try instead of 3; 1 per WOTS+C try instead of 6). Key and tree counts equal Python's: 238,624 for a key (b = 10), 848,895 for a height-10 tree.
- **Size:** 2,640 lines of Rust in the crate, plus 340 lines of generated tables (the word list, Python's whitespace and digit sets); 980 lines of tests and the timing example.

**Vectors** (`core/tests/vectors/`, 380 KB of JSON from `core_vectors.py`; only that script is new on the Python side):
- phrase: the word list and Unicode sets, 5 round trips, 13 typed variants (case, numbering, commas, abbreviations, Unicode spaces, Arabic-Indic numbering, hex), 10 errors, 20 single words, 6 backup-check answers, 9 check codes
- keys: 4 seeds' member and device keys (b = 10) with their leaves' hash, owner addresses, 4 tree secret seeds
- leanSphincs: 4 signatures whose grinds took 243 to 251,953 tries, and a b = 6 key
- WOTS: trees of height 6 and 10 (roots, leaves, cache), 8 signatures with paths for both slots and the last key, the signer and test PRFs, a partial test tree
- owner v2: 15 sets of all five digests (devices 0–3, generations 0, 1, 65,535, starts up to 2^40 − 1), 11 key indices with errors, 5 addresses with their init code and runtime, the three layouts with real signatures, the domains, the pinned addresses
- Safe: 5 SafeTx (empty, a value, ERC-20 data, a delegatecall with 768 bytes of data, every field set with a nonce above 2^64) on 4 chains, 3 SafeMessages, 4 EIP-191 messages, 8 amounts, 10 checksummed addresses
- key log: 4 scenarios (first, second, third version; explicit slots and reuse; nonces outside the tree; separate trees, Safes and chains) with the records left
- also checked: the 6 upstream leanSphincs-keccak known answers and the upstream crate's, and the 4 pinned addresses derived from `contracts.json`'s creation code

**Three targets** (`core/check.sh`):

| Target | Result |
|---|---|
| native (x86-64) | 29 tests pass with tiny-keccak, with RustCrypto, and with both switched at run time |
| WebAssembly (`wasm32-unknown-unknown`) | the same 29 pass under Node 24 (wasm-bindgen-test 0.3.80) |
| ESP32 (`xtensa-esp32-none-elf`, `no_std`) | builds with each backend and with both |

**Native timings,** the inputs of `signer/tools/bench.py`, one process or thread, Ryzen 5 2600. The machine was busy (load average 8 to 10 on 12 threads), so these are the best of three runs and only the ratios are worth much:

| Operation | Python (C keccak) | Rust | Ratio |
|---|---|---|---|
| stateless key, b = 10 | 0.38 s | 0.10 s | 3.7× |
| stateless signature, median of 10 | 0.18 s | 60 ms | 3× |
| stateless verification | 1.2 ms | 0.14 ms | 8× |
| WOTS tree, height 10 | 1.04 s | 0.37 s | 2.8× |
| WOTS signature with its check against the tree, median of 20 | 3.8 ms | 0.9 ms | 4× |

Two threads saved less than half (a height-10 tree in 0.29–0.33 s) on the busy machine.

**The board's firmware** (`hardware/esp32-core-check/`, image `winterlock-esp32-core-check.bin`, 395,072 bytes, SHA-256 `c3558a0b03955655516ce34f3bd3070f33fb97275fcd3d9e0d61c92861a62cab`):
- **Checks** a compact subset of the vectors built into the image (phrase to seed, member key, owner address, check code, device certificate digest, two SafeTx hashes, a key log scenario, stateless and WOTS verification, both backends' keccak), then **times** the member key (one core, both), four stateless signatures, WOTS trees of height 6 and 10 (one core, both) and eight WOTS signatures through the key log, with each backend, checking every result byte for byte: 54 checks.
- **In QEMU** (v0.0 and v3.0 chips): all 54 pass; heap peak 82,144 of 180,224 bytes; the first core's stack peaked at 9,868 of 73,992 bytes, the second's at 1,644 of 32,768 over 6 jobs. With `scripted-boot`, BOOT starts the run and turns the summary pages. QEMU's times say nothing about the chip.

**On the board (2026-11-10):** an ESP32-D0WDQ6, silicon revision v1.0, 240 MHz (239 measured), CP2102 USB bridge, no display. The image was built from this commit with Xtensa Rust 1.97.0.0, espup 0.19.0 and espflash 4.7.0; it is 395,072 bytes like the one above but not byte-identical (SHA-256 `20ff56ff…7ed7e6`). The run started by itself after 10 s and took 666 s. Full serial output: `hardware/esp32-core-check/runs/2026-11-10-esp32-v1.0.log`.
- **All 54 checks pass on silicon:** the chip computes the same bytes as Python, both backends.
- **Memory as in QEMU:** heap peak 82,144 of 180,224 bytes (the bootloader's reclaimed 96 KB works); stacks 9,868 of 73,992 and 1,644 of 32,768 bytes. The second core started and parked for all 6 jobs.
- **A v1.0 chip runs it,** with esp-hal's revision check relaxed.
- **`tiny-keccak` is faster on the chip,** by 1.7 to 1.9× in every operation, so it stays the default and the board's firmware builds with it.

| Operation (ms) | tiny-keccak | sha3 |
|---|---|---|
| keccak256 of 64 bytes, per second | 9,464 | 5,120 |
| member key (b = 10), one core / both | 23,330 / 11,719 | 44,435 / 22,318 |
| stateless signature, mean / max of 4 | 15,322 / 32,350 | 26,600 / 58,992 |
| stateless verification | 40 | 68 |
| WOTS tree height 6, one core / both | 5,313 / 2,661 | 9,933 / 4,973 |
| WOTS tree height 10, one core / both | 83,836 / 41,971 | 158,917 / 79,556 |
| WOTS signature, mean / max of 8 | 311 / 526 | 579 / 978 |

The chip is about 8× slower than QEMU suggested (9,464 hashes per second against 74,988) and about 230× slower than one Ryzen thread natively (a member key in 23.3 s on one core against 0.10 s). Both cores halve every key and tree.

**Still unverified:** the OLED and the BOOT button (this board had no display, and the run started by itself).

**Python, read while porting** (matched in Rust, not changed):
- `phrase.matches(words, 0, answer)` compares with the last word (`words[position - 1]`); position 25 raises IndexError. Callers only pass 1 to 24.
- `owner.key_index` takes any height, including heights above 40 that no certificate allows; height 0 fails with Python's "negative shift count".
- `owner.tx_signature_data` doesn't check the slot: slot 2 gives data the contract refuses.
- `wots.tweak` doesn't range-check its fields, so `verify_root` with a path of more than 255 levels would spill the level into the chain byte (Rust keeps one byte). Paths are 40 levels at most in practice.
- `phrase.to_seed` takes a hex seed with `0x` but not `0X`, while `abi.h2b` takes both.
- `wots.Tree` allows real leaves up to height 40; the signer refuses above 20 (`member.new_tree`). The core refuses above 20 in `Tree` itself: a tree of 2^40 leaves can't be held in memory.

**2026-11-07: the signer app, first build** (`app/`, `core-wasm/`, `core/src/derive.rs`; the live run's state and screenshots in its scratch directory, not in the repository)

Step 3 of [notes/signer-app.md](notes/signer-app.md), "Order", without the board and without dapps. The question: can a member who never uses a terminal create a membership, pair a second device, join an existing Safe, enrol, propose, confirm, execute and revoke, from a browser, on the Rust core? Yes, live on Sepolia, through Safe's hosted Transaction Service with no API key in the app, next to the Python signer as the Safe's other member.

**Safe's Transaction Service without a key (checked 2026-11-07, Sepolia):** reads, proposals and confirmations all work from a browser origin. The service answers any origin (`Access-Control-Allow-Origin: *`, preflights allowed), and a POST without a key reaches validation (HTTP 400/422 for a bad body, 201 for a good one). Live, the app proposed (nonce 2, 5) and confirmed (nonce 3, 4) without a key. Without a key the service allows 5,000 requests per window (its reset header said about 23 days); with our key, 50,000. Whether the keyless limit is per address or shared isn't documented. The dev server's proxy for a key (`VITE_SERVICE_PROXY`) exists but wasn't needed.

**What's built:**
- **`core-wasm/`:** wasm-bindgen 0.2.130 bindings of the core, a separate crate so `core/` stays `no_std` and wasm-bindgen-free. 184 KB of WebAssembly. Keys and trees are built a few leaves at a time, so a worker reports progress between steps.
- **The gas key** (`core/src/derive.rs`): keccak256(abi.encode("winterlock.app.gas.v1", seed)), the encoding of member.py's other labels, refused if zero or not below secp256k1's n. `core_vectors.py` writes it and its address for four seeds, with the signer's own helpers; only `keys.json` changed, and `core/check.sh` passes on all three targets.
- **The app** (`app/`): TypeScript, Vite, Preact and viem, a static build of 381 KB of script (120 KB compressed) plus the WebAssembly and the two fonts. Screens for create, pair, join, enrol, the queue, a transaction, a new transfer, devices, revoke and settings; mobile first.
- **Create:** the phrase from `crypto.getRandomValues` inside a worker; the words leave it once, to be shown. Three words back from the written copy, no skip; a wrong word is named and the phrase can be shown again. Then the member key, owner address and gas account; device key 1 from a fresh seed; the member key certifies it on each enabled chain; the worker that held the seed and the member key is terminated, which discards its memory. The certificate is sent once the gas account holds ETH (the owner contract is created first, through the factory's `deploy`, as `device certify` does).
- **Pair:** the phrase typed on the new device. The device number is the lowest one active on no enabled chain, so a revoked number is reused at the next generation. The certificate is sent at once.
- **Revoke:** the phrase typed again; the member key signs the revocation on every enabled chain where the device is active.
- **Storage** (decision 3): IndexedDB, unencrypted. The device's seed and key, the gas key, key trees with their salts, the key log, and the stateless signatures this device's keys made. The app asks for persistent storage.
- **iOS:** no device key unless the app runs installed (standalone); the welcome screen says why and links to the install steps. A web app manifest and icons rendered from the brand mark.
- **No third-party code at run time:** everything is bundled; the production page's Content Security Policy allows scripts only from the app. No analytics. `connect-src` allows any https endpoint because the RPC URL is the member's choice.

**Record, then sign, across the WebAssembly boundary.** The core's `KeyLogStore` is synchronous and IndexedDB isn't, so the core's rules run on both sides of the write, under a Web Lock per device:
1. the core picks the slot from the uses the log holds, and says which use to record
2. the app writes it in an IndexedDB transaction with `durability: "strict"` and waits for it to complete; the store's key (chain, Safe, root, key index) refuses a second use of a key
3. the app reads the uses back, and the core runs `keylog::record` over a store whose `append_use` always fails. It finds the use already recorded, returns the `Recorded`, and only that signs. A use missing from the durable log means no signature.

The owner contract then checks the signature by `eth_call` before anything is sent, as in the Python signer.

**The stale-log check** (`app/src/lib/stale.ts`), before every one-time signature, over the tree's whole range of nonces:
- **Safe's service:** every transaction it holds for the Safe at those nonces, executed or pending, and each one's confirmations by this member's owner; for executed ones, also the signatures it indexed from the execution.
- **The chain:** for each execution the service lists, the `execTransaction` calldata of its transaction hash, and this owner's signature inside it. A checked execution is remembered.
- A signature counts as this tree's when it names this device and the core's WOTS verification against the tree's seed gives the tree's root. If the log doesn't record that key with that hash, the app refuses and says to revoke and pair again.
- **What it can't see:** signatures passed between members as files or links and never posted; executions the service hasn't indexed (finding those on-chain would need log scans, which free RPC tiers limit); a copy that signs after this check passed; a service that withholds data. It also costs a few service requests per signature, against the shared rate limit.
- The Python signer checks only the nonce it signs, and only at the service.

**Live on Sepolia** (2026-11-07, Glamsterdam pricing, gas used from receipts). Safe `0xA8B1581F7DDF0DE335828Ba68aEBb4C0D53A1Cc5`, v1.4.1 (SafeL2, canonical factory), made by script with an ECDSA test key as its only owner; the key then added the app member's owner and the Python member's owner with `addOwnerWithThreshold`, threshold 2 of 3, as Safe's app would. Three Chromium profiles played the devices: a1 (member A's first device), a2 (A's second, paired from the phrase) and a1's profile copied (a restored or synced browser). Member P is the Python signer (its own key tree of height 6).

| Step | Gas used | Transaction |
|---|---|---|
| a1: A's owner, created by the factory's `deploy` | 334,756 | `0xafb2feebfe360d118d3cc7e54a0f163b65a339098ec1c0e87941f9ff5bc4691e` |
| a1: `certifyDevice`, device 1, generation 1 (signed at create, sent once funded) | 392,069 | `0xcea606df0d4a75a0a5c78f15aef3df340517d49700763c682bbcf3b815dafaa9` |
| a2: `certifyDevice`, device 2, generation 1 (paired from the phrase) | 391,711 | `0xd5cb59b18e7568b7006481280eb816527c61fa1c56ff7dd1894b8d6ac6091f9c` |
| script: create the Safe, ECDSA owner, 1 of 1 | 1,260,437 | `0x34e361a2f55c34e74ebfb0f57ffcb9d4f2325f07b09f19d7d66a8aeb4d0d85c7` |
| script: `addOwnerWithThreshold(A, 1)` | 295,574 | `0x4b60951d2ae34298c0654d359b46e33500a64479fc7c03d15d1726a34fb643ec` |
| script: `addOwnerWithThreshold(P, 2)` | 209,185 | `0x07d1b4c49d9eddde21012075fa77f5e732258b0fc40366b2fab82a6071f27340` |
| a1: `enroll`, height 10, nonces 2–513 | 394,136 | `0xd992da1630de09c62d7b08f369d2a1274b65d9f97e1bf41f23de67405c8a5e18` |
| P (Python): `deployAndEnroll`, height 6 | 605,984 | `0xdf9a01b168f26b81e7e822c03e2c89071a6cf93ab002234ee6a6ed872ee8e6ec` |
| a2: `enroll`, height 10 | 394,136 | `0xe588dffa1f3799a58c56c6d6b10255fb2a3d972f69c7cf920c92f931bfd820db` |
| nonce 2: a1 proposed 1e13 wei, P confirmed, a1 executed | 307,174 | `0xc7ec5044cd01330b32f06ab208b8bba4a28045eb32379de967c2cce89af316c6` |
| nonce 3: P proposed, a2 confirmed and executed | 307,110 | `0x57aeea8ffa3284d50aadc7145c27cdcf5708df039726816692e8aedbe89f55da` |
| a1: `revokeDevice`, device 2, with the phrase, while a2's confirmation of nonce 4 was pending | 387,992 | `0xc9525c3b69591d539feadbcc7257e16b42c5c9113dd3af138cc7cc63f58ea98c` |
| nonce 4: P proposed, a2 confirmed (revoked), a1 confirmed again and executed | 307,170 | `0x030fd087b33c23f5544ca62833f8f9d640bc94c16fd91502105687c6fc75588c` |
| nonce 5: a1 proposed after its profile was copied, P confirmed, a1 executed | 307,214 | `0x91f66de54e0cf8f95550f6c642e9a6a6693089f4191be1102ef33877294daf60` |
| a2: forgot its key and paired again: `certifyDevice`, device 2, generation 2 | 390,040 | `0x3f58cf8e264d81f21b11ab1a8cb9243a5a9385bc46a6691d7f692b75794b3aa5` |

- **Revoked:** a2's confirmation of nonce 4 verified before the revocation (`isValidSignature` by `eth_call`: `0x1626ba7e`) and not after (`0xffffffff`). The app on a2 showed the device as revoked and refused to confirm ("This device was REVOKED on Sepolia: it signs nothing there").
- **Safe's service kept the stale confirmation,** as on 2026-11-06: a1's new confirmation was answered 201 and dropped. The app kept a1's signature in its own storage, said so, and a1 executed with it and P's.
- **The copied browser:** a1's profile was copied after a1 had signed; a1 then proposed nonce 5. The copy, asked to propose a transfer, refused before signing: "This browser's key log is out of date … (Found: one-time key 6, nonce 5 … in a confirmation at Safe's service)". The original carried on.
- **Matches the Python signer:** `enroll` 394,136 gas, as the Python signer's on 2026-11-06; `certifyDevice` 390,040 to 392,069 (391,760 then); `revokeDevice` 387,992 (the same). An execution costs about 307k, against 298k to 300k on 2026-11-06 with height-6 trees only: the app's height-10 trees add 96 bytes of path and four hashes to its signature.
- **Spent:** 0.00246 ETH left the funding account. 0.002 of it is still in member A's gas account and 0.00046 in the test Safe; the four transfers of 1e13 wei went back to the funding account. The fees came to about 1.3e-10 ETH: the base fee was about 20 wei.

**Timings in Chromium** (headless Chromium 158, Ryzen 5 2600 under load; the app's own device worker, `e2e/bench.spec.ts`; three runs):

| Operation | WebAssembly, tiny-keccak | WebAssembly, RustCrypto (`sha3`) | Native, tiny-keccak |
|---|---|---|---|
| member key, b = 10 | 116–163 ms | 289–306 ms | 110 ms |
| key tree, height 10 | 422–485 ms | 1,037–1,229 ms | 358 ms |
| stateless signature, median of 5 | 41–87 ms | 104–154 ms | 55 ms |
| one-time signature through the key log, median of 5 | 1.3–3.8 ms | 5.4–6.3 ms | 0.8 ms |

Tiny-keccak stays the default. In Chromium the core takes about 1.1 to 1.4 times its native time; RustCrypto's Keccak-f is about 2.3 times slower in WebAssembly. Phones weren't measured.

**Tests:**
- **Unit** (`npm test`, vitest, 22): the Python vectors through the app's encodings (gas key and address, SafeTx hashes from the fields, owner address, phrase, a tree's signature recognised); the key log store over fake-indexeddb (strict durability asked, the same hash again, slot 1, a third version refused, a nonce outside the tree, no signature without a durable record, the store's unique key); two and three tabs racing for one key under Node's Web Locks, and two without the lock; the stale-log check against a copied database, through the service's confirmations and through an execution's calldata.
- **Live** (`e2e/live.spec.ts`): the 15 steps above, resumable.
- **Screenshots** of every screen at 390 × 844 and 1280 × 860, in the run's scratch directory.

**Not tested:**
- Safari, Firefox, and any phone. iOS is only emulated (Chromium with an iPhone user agent: create and pair are off in a tab); the standalone check was never run installed.
- Two tabs racing in a real browser: the race tests run in Node, with Node's Web Locks and fake-indexeddb.
- The default public RPC for signing: the run set an Alchemy URL in Settings on each device; the public endpoint only served the first screens.
- ERC-20 transfers live: proposing and decoding are built and unit-tested, not sent.
- A key tree running low (the prompt shows under a fifth left) and a fresh tree's enrolment over an enrolled one.
- Arbitrum One: configured and off; the contract check would refuse it today.
- After the live run, two display fixes: the signatures of a transaction are now judged one by one (the screen marked a2's revoked confirmation as counting, since a1's held signature counted for the same owner), and long messages are no longer cut at 300 characters. Checked by type and unit tests and one screenshot, not by another live run.
- A copy that signs *before* the original: the original then refuses, by the same check, but the run didn't do it.

**Deviations from the note:**
- **The certificate at create is sent later.** A new member's gas account is empty, so create stores the member key's certificate and the home screen sends it once the account holds ETH. If another device pairs first and takes device 1, that certificate no longer fits; the app says to forget the device and pair it again.
- **Pairing creates the owner contract** when it doesn't exist yet, paid by the gas account, rather than requiring the first device to have sent its certificate.
- **The service's kept confirmation:** the Python signer writes a proposal file for `execute --file`; the app keeps the signature in IndexedDB and uses it when this device executes. Another member's device can't see it, and Safe's app can't execute that transaction.
- **The member key's signatures** (certificates, revocations) are recorded on the device that typed the phrase. No device sees them all, so the member key's signature budget (about 210,000 at b = 10) isn't counted across devices.
- **The gas account signs with viem** (secp256k1 from `@noble/curves`), not with the core, which has no secp256k1. Its key comes from the core.
- **"Forget this device"** (Devices) deletes everything the browser holds; the note doesn't name it, but pairing again needs it.
- **Dapps over WalletConnect** wait for the next milestone, as do the board, Arbitrum One, publishing (IPFS, ENS) and several chains at once.

**Open:**
- **Keyless writes and their limit:** the app relies on the service taking writes without a key, and the stale-log check reads the service before every signature. If the keyless limit turns out to be shared, or writes start needing a key, the options in the note stand (a key per user, a proxy holding ours, or signatures passed between members as links or QR codes).
- **Signatures the service won't keep:** held on the device that made them for now. Links or QR codes between members would let any member execute.
- **The member key's budget across devices:** not counted, since the member key exists only while the phrase is typed. At about 210,000 signatures it is far away for certificates and revocations.

**2026-11-07: the app published at app.winterlock.eth** (decision 4 of [notes/signer-app.md](notes/signer-app.md))

The Sepolia build is live at `https://app.winterlock.eth.limo`.

**A record, not a subname.** winterlock.eth is an ENSv2 name, and a subname needs a registry of its own under it.
- **No registry possible yet:** on 2026-11-07, ENS Explorer accepts none of ENS's UserRegistry implementations on mainnet. It marks two as untrusted, and of the other two it says "This registry has to be upgraded before a name can use it". Its own button for deploying one says "temporarily disabled". ENS's contracts repository had just merged its post-audit changes.
- **A registry deployed earlier that day isn't used:** it was built on `0xFAA2…8d72`, then the listed implementation, and Explorer marks it untrusted.
- **How it resolves instead:** ENS's PermissionedResolver is an extended resolver (ENSIP-10) and keys its records by the full name's namehash. When no registry exists for `app`, the Universal Resolver falls back to winterlock.eth's resolver. So a content hash set for `app.winterlock.eth` on that resolver resolves.
- **Tested** on a mainnet fork first, then live: `setContenthash(bytes name, bytes hash)` with the DNS-encoded name, 137,283 gas (`0xabc021036e6e557aa7429a55821e1e2de8c37493ec9e33ae09deeff49f52b0ec`). winterlock.eth's own content hash is unchanged, and other names under it resolve to nothing.
- **Later:** once ENS ships an implementation Explorer accepts, a real subname that uses the same resolver keeps the same record. The origin then stays the same, and so does every device's storage.
- **No ENS app can edit the record:** the ENS App and ENS Explorer both say the name doesn't exist, and Etherscan has no ABI for the resolver. The transaction was sent with abi.ninja and a one-function ABI.
- **Who can change the app:** the content-hash role on that resolver is root-wide. Whoever can change the app's content hash can change the landing page's too. Today one account holds it, the name's owner.

**The build:** main at `a20d51c`, Sepolia only. IPFS hash `bafybeiga42jsit5a4tzyp6cd75lwhbgoe5et6inocbaqxlzypfcjgs6gsi`, 19 files, 2.7 MB.
- **Reproducing the hash:** `ipfs add -r --cid-version=1 app/dist` (kubo 0.43.1) gives it, and a second build on the same machine gave the same hash. Built with rustc 1.98.1, wasm-bindgen 0.2.130 and Node 24.14.0. A build on another machine hasn't been compared.
- **No keys in it:** the build contains none of the keys in the bench `.env` (searched for each).
- **Pinning:** on Pinata only, uploaded as a folder with CID version 1, so Pinata's CID is the local one. Pinata's free plan refuses CAR uploads. Pinata announces the CID to the network indexer (cid.contact), not the DHT: a fresh kubo node found no providers. The README's advice of two pinning services stands.
- **Gateways:** ipfs.io and dweb.link now answer 429 and point to a service-worker gateway, and Pinata's free gateway refuses HTML. eth.limo is the only way in that was checked.

**Checked on eth.limo:**
- all 19 files are identical to the build
- the WebAssembly comes as `application/wasm`
- from a local gateway, the page, both workers and the WebAssembly ran in Chromium with no Content Security Policy errors
- an IndexedDB entry survived reloads

**eth.limo clears cookies.** Every response carries `Clear-Site-Data: "cookies"`. The app keeps nothing in cookies. If eth.limo ever sent `"storage"` or `"*"`, the browser would erase every device key and key log at that origin, and members would have to revoke their devices and pair them again. This is another case of "whoever serves the code holds the keys" (notes/signer-app.md, "Risks a browser adds").

**2026-11-08: a member key guards a native frame-transaction account on Daisugi** (`contracts/frame/WinterlockFrameAccount.yul`, `contracts/bench/daisugi/`)

Daisugi (`https://daisugi.fyi`, chain 1337) is a public test network for post-quantum accounts. It runs Nethermind's EIP-8141 prototype (branch `daisugi/devnet-handoff`, `ff0d878`) with a simple version of EIP-8288. Its public RPC accepts frame transactions (type 0x06) only, so even the deployments below were frame transactions, from an ordinary key through EIP-8141's default code.

**The account (v0):** a 109-byte clone, EIP-1167's 45 bytes pointing at a 206-byte implementation, then the member's leanSphincs-keccak key (64 bytes). The implementation is Yul, since solc has no names for the frame opcodes. `contracts/frame/build.sh` builds it with solc 0.8.28 and pins its creation code in `accounts.json`; forge can't build it, because its Yul mode takes one file per run. In a VERIFY frame it requires:
- that the transaction's sender is this account, and that the current frame is VERIFY
- exactly one signature: scheme ARBITRARY, empty msg (so it signs the transaction's signature hash), 5,684 bytes

It reads the signature with `SIGDATACOPY`, has the vendored stateless verifier check it against the key and `TXPARAM_SIG_HASH`, and calls `APPROVE(execution and payment)`. Any other call is a plain value transfer or reverts. The shape follows Daisugi's own account.

**Deployed, CREATE2 through the deterministic deployment proxy:**
- the stateless verifier, at its Sepolia address, `0x6Dc4…c254`
- the implementation, `0x55Bd8b3a9d61e5652EB566d7ae7844db224F276c` (salt `keccak256("Winterlock.frame-account.v0")`)

**Live, a throwaway member (phrase in the session's scratch directory):** account `0xcb8e2480805ba3d6ee1e9ad1c7eedc6c6b04f5a5`, funded by the faucet before it had code.

| Transaction | Frames | Gas used | VERIFY | Bytes |
| --- | --- | --- | --- | --- |
| first, deploys the account (`0xfc5c115d…2f54ffe`) | DEFAULT (CREATE2 of the clone) 56,580; VERIFY 59,875; SENDER 2,600 | 244,165 | 59,875 | 6,002 |
| later (`0xf883fbd9…86812461`) | VERIFY 59,909; SENDER 2,600 | 239,570 | 59,909 | 5,814 |
| Daisugi's own SPHINCS account, later (`0x4576e4d3…1a06ddf`) | VERIFY 353,919; SENDER 2,600 | 468,001 | 353,919 | 6,176-byte signature |
| the same account, first (`0xffa4e8c4…92741473`) | factory 60,547; VERIFY 344,349; SENDER 2,600 | 520,333 | 344,349 | |

- **Why VERIFY costs a sixth:** both verifiers, traced on a local fork of Daisugi with the transactions above: ours runs 342 keccak hashes in 12,344 EVM steps, Daisugi's 1,477 in 86,873. leanSphincs has one tree layer, short WOTS+C chains whose digits the signer grinds to a fixed sum (72 chain steps), and a hand-written assembly verifier. The signer pays for it: 70–92k hashes per signature, 0.2 s in the signer's Python here.
- **Where the gas goes:** of the 239,570, VERIFY takes 60k and the transfer 2.6k. Most of the remaining 177k is the 5.7 KB signature's calldata. That's the part the WOTS fast path would shrink.
- **The public mempool's cap:** EIP-8141 lets a node refuse a transaction whose frames up to and including VERIFY reserve more than 100,000 execution gas, counting the signatures' intrinsic cost (100 for ARBITRARY). Ours reserves 75,100. Daisugi's own account reserves 450,000, and Daisugi accepts it all the same. A transaction that also deploys the account reserves at least 135,100 (60,000 for the deployment frame), so it is over the cap too.
- **Refused before inclusion:** a signature of another message, a signature with one bit flipped, and a transaction whose value changed after signing. Daisugi answers "validation-prefix simulation failed" for each, and the nonce doesn't move.

**The encoding, checked twice before sending:** our encoder reproduces the hashes of Daisugi transactions from their fields. For the signature hash, Daisugi's own verifier accepts one of its accounts' signatures over the hash we compute, and ecrecover over our hash gives a key-signed transaction's sender. Both transactions are in `bench/daisugi/vectors.json`.
- **Payload:** `[chain_id, nonce, sender, frames, signatures, [max_priority_fee_per_gas, max_fee_per_gas, max_fee_per_blob_gas], blob_versioned_hashes]`. The EIP now has a single `max_fee`; the prototype keeps per-gas fees.
- **Frame:** `[mode, flags, target, [execution, state], value, data]`.
- **Signature entry:** `[scheme, signer, msg, signature]`.
- **The signature hash** replaces the signature bytes of empty-msg entries with empty bytes. The EIP commits to their length instead.
- **SECP256K1 signatures** are `v ‖ r ‖ s`, with v as 0 or 1.

**What this shows:** the same member key that guards a Safe owner or a Kernel validator guards a native EIP-8141 account, with the signer's own key derivation and leanSphincs code. Nothing changed in the key, the verifier or the derivation.

**Not done yet:**
- **Device keys,** as in owner v2.
- **EIP-8288 dependencies:** our key isn't leanVM's leanSPHINCS (open questions, "A stateless key for EIP-8288").

**2026-11-08, later: one-time keys in the frame account (v1)** (`contracts/frame/WinterlockFrameAccountV1.yul`)

v1 keeps v0's clone and member-key path. It adds a tree of one-time WOTS keys (D6: 24-byte hashes, 1,176-byte signatures, the Safe owner's parameter set), bound to the protocol's nonce. The implementation is 749 bytes at `0x408b5fef4a0f5e76738aae2e0b226343048f8da5`. The shared WOTS verifier is at its Sepolia address, `0x2721…410D`.

**How it works:**
- **VERIFY** takes one ARBITRARY signature over the signature hash, in one of two forms:
  - 5,684 bytes: the member key, as in v0
  - `[slot][WOTS signature][path]`, 1 + 1,176 + 24·height bytes: key `(nonce − start)·2 + slot`, slot 0 or 1. The shared WOTS verifier computes the root, and the account compares it with the one it stores.
- **Each key signs at most one included transaction:** the protocol includes each nonce once. The second slot is for replacing a pending transaction: a new fee is a new message, so it needs a new key.
- **The tree:** a SENDER frame from the account to itself calls `enroll(root, height, start)`. It is refused unless the transaction's one signature is the member key's. Slot 0 packs root ‖ start ‖ height as the Safe owner does, and every write emits `Enrolled`.
  - **Tree seed:** the first 16 bytes of `keccak256(abi.encode(keccak256("Winterlock.frame-account.tree-seed.v1"), chainid, account, start))`.
  - **Starts only grow,** so seeds don't repeat.
- **In VERIFY the account reads only its own storage and calls only the two verifiers,** as EIP-8141's public-mempool rules allow.
- **The signer side** (`bench/daisugi/daisugi.py`) uses the signer's `wots` module and keeps a key log: each key is recorded, and synced to disk, before it signs. A third version at one nonce is refused before signing.

**Live, the same throwaway member,** account `0x78077d00ba98fe6e0d94eca5c5f0d194a0082ba6`:

| Transaction | Gas used | VERIFY | Signature | Transaction bytes |
| --- | --- | --- | --- | --- |
| enrolment, which also deploys the account (`0x797647af…f413c8f9`): DEFAULT 56,580, VERIFY with the member key 60,024, enroll 24,336 | 247,673 | 60,024 | 5,684 | 6,096 |
| one-time key, tree of height 10 (`0x9b1f4119…5907d779f1`) | 101,984 | 63,746 | 1,417 | 1,547 |
| one-time key, tree of height 2 | 96,599 | 61,373 | 1,225 | |
| member key, after the height-2 tree ran out | 239,630 | 59,873 | 5,684 | |
| for comparison: member key only (v0) | 239,570 | 59,909 | 5,684 | 5,814 |
| for comparison: Daisugi's own SPHINCS account | 468,001 | 353,919 | 6,176 | |

**Where the one-time key's gas goes:**
- **The transaction's 101,984:** VERIFY 63,746, the transfer 2,600, the frame transaction's intrinsic cost 12,950, and about 22.7k to carry its 1,547 bytes.
- **Inside VERIFY,** traced on a local fork: the shared WOTS verifier takes 54,982 (301 keccak hashes), and the account's own part about 8.8k (the cold storage read, the tree seed, `SIGDATACOPY`, the call). It returns the stored root.
- **So a one-time key costs as much to check as the member key** (D6 needs 289 chain steps against leanSphincs's 72, but has no FORS). The saving is the signature's size: 2.3× cheaper than the member key per transaction, 4.6× cheaper than Daisugi's account.
- **The estimate before building was about 80k;** it is 102k.
- **The one-time keys are stronger than the account:** they use 24-byte hashes (category 3) while the member key uses 16-byte hashes (category 1, D12), and the member key sets the account's level. WOTS with 16-byte hashes would be smaller and cheaper; not measured.

**Tested live, all as expected:**
- **Refused by the node before inclusion** ("validation-prefix simulation failed"):
  - the next nonce's key on this nonce
  - slot byte 2
  - one bit of the path flipped
  - 5,684 zero bytes as a member-key signature
  - the replaced tree's key, after the height-2 tree was enrolled
- **A valid one-time signature for a spent nonce:** refused with "nonce too low". Re-sending an included transaction got "already known" from the node's cache, which doesn't test the nonce, hence this case.
- **A one-time-key transaction that calls `enroll` for its own root:** included, because its VERIFY is valid, but the enroll frame reverts and the stored tree stays as it was.
- **Replacement:** a first version of nonce 5 was signed with key 6 (slot 0) and held back. Its replacement went out with key 7 (slot 1) and was included, and the key log refused a third version.
- **Exhaustion:** the height-2 tree's two nonces went through with one-time keys. The tool then signed nonce 9 with the member key.

**Daisugi's public RPC has no `eth_getStorageAt` and no state overrides.** The tool reads the stored tree from the latest `Enrolled` event instead, within `eth_getLogs`'s 10,000-block window.

**Not done yet:**
- **Device keys,** as in owner v2: each device a tree of its own, certified by the member key.
- **Smaller one-time keys:** a 16-byte WOTS, at the member key's security level.
- **EIP-8288 dependencies:** not possible with our key (open questions, "A stateless key for EIP-8288").

**2026-11-08, later still: device keys in the frame account (v2)** (`contracts/frame/WinterlockFrameAccountV2.yul`, `contracts/bench/daisugi/devices.py`)

v2 brings owner v2's device model ([notes/owner-v2.md](https://github.com/winterlock-eth/winterlock/blob/pre-cleanup-2026-12/docs/notes/owner-v2.md)) to the native account. The implementation is 1,256 bytes at `0x8506f29d294a2d0e6e6d6d47352ce02f92ec4492`.

**Devices:**
- **Device 0 is the member key,** from the phrase, in the clone's code.
- **Devices 1–3 hold device keys:** leanSphincs-keccak keys made from each device's own random seed, without the phrase.
- **Only the member key adds and revokes devices,** and each add starts a new generation of that device.
- **Each device enrols its own tree** of one-time keys, with its own key. A tree verifies only while its device is active at the tree's generation.

**Signatures** (one ARBITRARY entry over the signature hash):
- `[2][device][leanSphincs: 5,684]`: the device's key (device 0: the member key)
- `[slot][device][WOTS: 1,176][path: 24 × height]`: a one-time key of the device's tree, bound to the nonce as in v1

Two devices never share a one-time key, even at the same nonce, because each signs from its own tree.

**Management:** `addDevice`, `revokeDevice` and `enroll` are SENDER frames from the account to itself.
- **What authorises them** is the transaction's own signature, which covers the frames and the nonce. Owner v2 needs separate certificates because anyone may submit them to it; here none are needed, and none can be replayed.
- **Who may call what:** `addDevice` and `revokeDevice` take the member key, and `enroll` the device's own key. A one-time key can't manage anything.

**Storage:**
- the tree of device d at slot d, packed as in owner v2: root ‖ generation ‖ start ‖ height
- the key of device d at `0x10 + d`
- the generation and active flag at `0x20 + d`

`read(slot)` returns a slot, because Daisugi's public RPC has no `eth_getStorageAt`. The tree seed adds the device and its generation to v1's.

**Live:** account `0xeba35563e11d705d4a2068cf24b6ff5dd452e236`, the same throwaway member. Devices 1 and 2 are throwaway device homes in the session's scratch directory. 17 transactions, every check as expected:

| Step | Gas used | Notes |
| --- | --- | --- |
| the member key adds devices 1 and 2 (the transaction also deploys the account) | 317,502 | each `addDevice` 46,513 (two new storage words) |
| a device enrols its own tree, with its key | 242,170 | VERIFY 64,341; `enroll` 25,230 |
| a device signs a transfer with a one-time key | 104,372 | VERIFY 66,082 |
| a device signs with its key | 240,130 | VERIFY 64,399 |
| the member key signs a transfer | 240,070 | VERIFY 60,004 |
| the member key revokes a device | 240,250 | `revokeDevice` 7,010 |
| the member key adds a device again, with a new key | 241,470 | `addDevice` 12,313 |

- **What devices cost:** a device's key costs about 4.3k more in VERIFY than the member key, for two cold storage reads: its state and its key. A device's one-time key costs 2.3k more than v1's, for the state read.
- **The same nonce from two devices:** devices 1 and 2 each signed a different transfer at nonce 6. The node took device 1's and refused device 2's as "replacement transaction underpriced". Nonce 6 on chain is device 1's (`0x224b9e32…`). Device 2's signature used its own key for nonce 6, which can never be included now.
- **Device 2, signing with its own key, tried to revoke device 1, add device 3, and enrol a tree for device 1.** Each transaction was included, since its VERIFY is valid, and each management frame reverted. Device 2 also tried to enrol its own tree in a transaction signed by one of its one-time keys: reverted.
- **After the member key revoked device 1:** its one-time keys and its device key were refused before inclusion, and device 2 kept working.
- **After the member key added device 1 again with a new key (generation 2):**
  - the generation-1 tree, still in device 1's slot, was refused, and so was the old device key
  - the new device 1 enrolled a tree and signed with it
- **The demo script's own bugs,** fixed on the way: a check for the step at nonce 6 read the pending nonce, and a fresh device home was written to before it existed. Neither touched the chain.

**Not done yet:**
- **Smaller one-time keys:** a 16-byte WOTS.
- **Device keys from hardware:** a device key is a leanSphincs-keccak key, which a Ledger-class device signs in 1.5–2.5 min (open questions). That's fine for a phrase kept on a hardware wallet, which only adds and revokes devices.
- **EIP-8288 dependencies:** not possible with our keys yet.

**2026-11-09: SLH-DSA-SHA2-128s on the EVM, measured** (`contracts/bench/slh-dsa/`; details in its README)

The question: what would an owner version cost whose every signature is SLH-DSA (FIPS 205), for team treasuries that must follow NIST? A paper estimate said about 2,100 SHA-256 calls and 0.7–0.9M gas per signature. Measured: about 2,125 calls, 623k gas for the verification, 629k for an owner's ERC-1271 check.

| Per signature, Prague | SLH-DSA-SHA2-128s | SLH-DSA-SHA2-128-24 (DRAFT) | leanSphincs-keccak | WOTS (D6) | ECDSA |
|---|---|---|---|---|---|
| Signature | 7,856 B | 3,856 B | 5,684 B | 1,176 B + path | 65 B |
| The owner's or validator's check, cold | **629k** (596k–667k) | 111k | 69,052 (validator, 1-of-1) | 71,005 (owner v2, a SafeTx) | about 6k |
| With its calldata at 16 gas per byte | **about 755k** | about 173k | about 161k | about 99k | about 7k |
| A transaction calling the verifier alone | 766k: 21,000 + 127k calldata + 618k | 187k; 285k under EIP-7976's floor | | | |
| Signing: native, WebAssembly | 0.22 s, 1.3 s | minutes; no library has the set | | | |

**How it was measured:**
- **The verifier is the benchmark's own,** Yul from one template for both sets (4.4 KB of code for 128s), every hash a call to the SHA-256 precompile. Skale's slhdsa-solidity (MIT, FIPS 205) is the only other usable one and costs 1.83M on the same signatures (2.0M claimed); ZKNox has none.
- **Checked against independent sources:** 56 NIST ACVP cases (sigVer's verdicts and sigGen's signatures, pure with contexts and internal), 19 from noble post-quantum 0.7.1 and RustCrypto slh-dsa 0.2.0-rc.5 (fresh keys, contexts, hedged and deterministic). Every verdict agrees, and 2,145 mutations of the 42 valid signatures (R, every FORS tree, every hypertree layer, message, context, key) are all refused.
- **Gas:** from a calling contract with the verifier cold, over 18 signatures; whole transactions on anvil; a Forge trace confirms the call count. Osaka gives the same figures.
- **The cost model:** 97k + 246 gas per SHA-256 call. F and H cost 208 each in the precompile and the STATICCALL; the verifier's own work adds about 38. The number of calls follows the WOTS digits, so gas varies by about ±40k (p1–p99).
- **No midstate trick:** the precompile rehashes PK.seed's block on every call, but one SHA-256 compression in EVM code costs about 50k gas.

**What it means for an all-SLH-DSA owner:**
- **About 9× leanSphincs-keccak per check, 4.7× with calldata, and about 100× ECDSA.** A Safe 2-of-3 transfer with SLH-DSA-SHA2-128s owners would cost about 1.5–1.6M gas, against 257,760 with owner v2's WOTS (estimate, not measured end to end).
- **Gas estimation needs the real signature,** since signatures of one key differ by up to about 90k (p1 to p99).
- **Signing does 2.2M hash calls,** 15× the Keccak-f permutations of a leanSphincs-keccak signature: 0.2 s natively, 1.1–1.3 s in WebAssembly as the app would run it, and about 10 s or more on the ESP32's SHA accelerator (an estimate from Oryx Embedded's throughput figures; the board hasn't run it).
- **Glamsterdam:** verification writes no state, so only calldata repricing touches it. Under this log's EIP-7976 model (64 gas per calldata byte) 128s stays above the floor, 541k against 766k. Deploying the verifier, once per chain, would cost about 7.0M gas under EIP-8037 (estimate, the model of "Owner v2, contracts"). Not modelled: any repricing of the precompile or of STATICCALL.
- **SLH-DSA-SHA2-128-24 is a DRAFT set** (NIST SP 800-230, initial public draft). It costs about as much as leanSphincs-keccak per signature (173k against 161k), but a key and its first signature take about 1.45 billion hashes and each further one 0.3 billion: no browser or board can sign it. Its known answers come from our own Python reference and from SPHINCs-' signers, which the reference reproduces byte for byte; no independent standard source exists. Our verifier costs 106k, SPHINCs-' 142k (the "~142k" in D11's table, where the set is labelled FIPS 205).
- **For the open question on EIP-8288's hash:** a SHA-256 precompile call costs about 246 gas here, against about 147 per Keccak-f permutation in leanSphincs-keccak (52.8k for about 360). "About twice as much" holds, at about 1.7×.

**Decided by the user (2026-11-10): no all-SLH-DSA owner.** The cost is too high, and the teams it would serve haven't been counted. The verifier stays a benchmark.

**2026-11-10: the board signer, before the hardware** (`hardware/board-signer/`, `core/src/leansphincs.rs`)

Step 4 of [notes/signer-app.md](notes/signer-app.md), "Order": the parts of "Before the hardware is ready" but the app's board backend. Decided the same day (decision 7): in the round, the board is each member's only device. The firmware runs in QEMU and has not run on a board.

**What's built:**
- **`winterlock-board`** (`logic/`, `no_std` with `alloc`, on `winterlock-core`; 4,059 lines with its unit tests): button events and USB requests in, 128×64 screens and answers out. Setup, unlock, recovery, enrolment, confirming transactions, the gas key and erase, as the note describes them. Its storage is a NOR flash partition; its randomness, display, link and second core come from a platform trait.
- **The firmware** (`firmware/`, esp-hal 1.2.2; 624 lines): the OLED on GPIO21/22, buttons on GPIO32/33, the `signer` partition through esp-storage, UART0 at 115200 baud, both cores. Release app 286,816 bytes (27% of a 1 MB app partition).
- **The USB link** ([PROTOCOL.md](../hardware/board-signer/PROTOCOL.md)): framed messages with a magic, version, type, id, length, a CRC-16 over the header and a CRC-32 over the frame, so a reader finds frames among the bootloader's text. A Python client (`tools/board_client.py`, stdlib and pyserial).
- **Screens:** every screen of every flow as a PNG (87, `logic/examples/screens.rs`); the contact sheet is in `hardware/board-signer/screens/`.
- **In the core:** a stateless signature in parts (`Key::grind_range`, `fors_part`, `finish`), so the board spreads the randomizer search and the 24 FORS trees over both cores. `Key::sign` is unchanged. A new test splits Python's four signatures as two cores would and matches them byte for byte; `core/check.sh` passes on all three targets.

**What was verified, and how:**
- **Native,** 30 tests (29 with the test hooks):
  - 9 flows through the buttons and the messages, checked with the core's verifiers as the contracts check
  - the Python signer's outputs byte for byte (`tools/board_vectors.py`): words, member key, owner, gas key, the PIN's check value, a tree's root and certificate, and four transaction signatures (ETH, a second version at the same nonce, an approveHash with the parent's fields, an undecoded call)
  - **power cuts at every flash write and erase:** setup (74 operations), unlock and a signature (6, with 32 torn patterns each), an enrolment (104), the third wrong PIN (17, 8 each) and an erase (19, 8 each), 658 cuts in all. After each, the board starts again from the bytes left. No one-time key signs two hashes; no signature or certificate leaves before its record is durable (checked as each one leaves, by opening a copy of the flash as it is then); the board comes back as it was, or blank with the seed gone from the flash.
  - a write that stores a bit wrong without a power cut: the read-back refuses it, and nothing is signed
  - a full log: no new tree or key use, but the last 8 KB stay for PIN tries (341 unlocks) and the erase
- **QEMU** (Espressif's 9.2.2, `tools/qemu_flows.py`), every output checked with the Python signer: setup, a restart and unlock, enrolment, an ETH transfer, an approveHash, an undecoded call with its second confirmation, a refused delegate call. QEMU killed after a key use record's header: the record is skipped and the key is unused. Killed after the whole record: the record survives, the same transaction gets the same key, another gets the second. Three wrong PINs erase the board (the seed is no longer in the flash image); a recovery gives the same owner, refuses to sign before it enrols, then signs. The release image boots, answers a simulated button with "unknown type", and sends nothing but frames after the bootloader.
- **A local chain** (`tools/anvil_e2e.py`, the firmware in QEMU): the factory deploys the board's owner at the address the board computed; `enroll` takes the board's certificate, sent from the board's gas account (251,600 to 251,630 gas over three runs); a Safe whose only owner is the board executes an ETH transfer with the board's signature (225,108 to 225,132 gas); a parent Safe executes a transfer on the approveHash the board confirmed.
- **The release image** (`firmware/check-release.sh`): the test build's marker string is in its ELF and not in the release ELF or images; esp-println and esp-backtrace aren't in the release build; a release build with the test hooks fails.
- **Memory in QEMU:** heap peak 109,624 of 180,224 bytes; stacks 18,864 of 72,868 (first core) and 2,204 of 32,768 (second).

**Choices beyond the note:**
- **Storage: an append-only log of its own,** not `sequential-storage`. Records are only appended, so there is nothing to garbage-collect; `sequential-storage` is async-only and would need an executor. A record's header is a value and its complement, written before the rest: a torn write leaves extra 1 bits, so a torn header never reads valid, and a valid one gives the exact length to skip a torn body. A complete setup is 16,608 bytes, a tree 24,684, a key use 124; the 3,080,192-byte partition holds, say, 40 trees and 12,000 signatures. Its last 8 KB are kept for PIN tries and the erase, so a full board still unlocks.
- **A tree's leaves stay on the board** (24 KB a tree), settling the note's "on the board or in the app": a signature rebuilds the 1,023 inner nodes from them (about 0.1 s on the chip) instead of making the leaves again (42 s), and the app holds nothing the board needs.
- **Randomness: the SAR ADC entropy source, not the radio.** Espressif names both as making the generator truly random; the ADC needs no radio stack. esp-hal 1.2.2's ESP32 setup enables I2C0's clock where ESP-IDF's enables I2S0's, so the firmware enables I2S0 and repeats its setup. Bytes go through a keccak pool with the cycle counter.
- **Labels:** the seed is keccak256(abi.encode("winterlock.board.seed.v1", board randomness, app randomness)); the PIN's check value is keccak256(abi.encode("winterlock.board.pin.v1", a 32-byte salt, a word of its digit count and digits)). Without flash encryption the check value guards nothing the flash doesn't already give away; it keeps the PIN itself out of the flash.
- **A try is counted until a right PIN is recorded:** a cut between the try and that record counts it as wrong, and a start that finds three counted erases. The safe side, at the cost of a rare erase.
- **Two confirmations also for refund fields** (gas price, base gas, safeTxGas, gas token, receiver): they can pay whoever executes. A cancel (an empty call from the Safe to itself) is decoded.
- **One level of parents:** a parent's own approveHash shows as not decoded; parent fields with any other call are refused.
- **Which tree:** the request names a root, or zeros for the newest tree of the Safe; a new tree must start after the board's last one for that Safe, as in the Python signer. Certificates are recorded before they are signed, as the Python signer records them.
- **Buttons:** single presses count when released; both held 1 s; nothing counts until both were seen released (a button held at start, or QEMU's pins). The PIN pad steps through 0–9, delete and done. The word wheel offers only letters that continue some word.
- **The gas key** is sent on request once unlocked, without a confirmation, as the note says.
- **The token list** has eight entries checked against first-party pages and read on-chain: USDC on Ethereum, Arbitrum One, Base, Ethereum Sepolia and Arbitrum Sepolia; WETH on Ethereum, Arbitrum One and Base. USDT and ARB are left out: their first-party pages didn't list them.
- **The release image prints nothing:** no logs and no panic text (it halts). Test builds print each screen and diagnostics between the frames.
- **The partition table:** a 1 MB app at 0x10000 and `signer` (data, subtype undefined) at 0x110000 to the end of 4 MB, checked by `build.rs` and at start. espflash 4.7.0 needs `--partition-table-offset 0x8000` with a custom table, or it leaves the table out of a merged image.

**Not verified until the board runs it:** the OLED, the buttons and how the screens read at 0.96 inch; Web Serial through the CP2102 from Chrome or Edge; the generator with the ADC source on the chip (QEMU neither has it nor keeps DPORT's clock bit); real flash under real power cuts (the tests used QEMU's flash and a simulated NOR flash); the times on the chip, where the two-core stateless signature should beat the core check's 15 s average; a v1.0 chip (QEMU emulates v0.0).

**Not done:** the app's board backend (a virtual board in WebAssembly), messages (ERC-1271), BLE.

**2026-11-11: the app with a board** (`app/src/board/`, `app/src/lib/board-flows.ts`, `hardware/board-signer/wasm/`)

The last part of "Before the hardware is ready" in [notes/signer-app.md](notes/signer-app.md): the app's board backend, with a virtual board, so the app's flows run end to end without hardware. No change to the board's protocol or logic.

**What's built:**
- **One transport interface, two implementations.** Web Serial (`serial.ts`): the chooser filters for the CP2102 (`10c4:ea60`), CH340 (`1a86:7523`), CH9102 (`1a86:55d4`) and FTDI (`0403:6001`), or shows every port; 115200 baud, 8N1; DTR and RTS low once open, as the Python client does; an unplugged port closes the link, and when the same port comes back the app opens it again. The virtual board (`virtual.ts`): the board's logic crate in WebAssembly in a worker.
- **The virtual board** (`hardware/board-signer/wasm/`, bindings only; 269,755 bytes of WebAssembly, 107 KB gzipped): bytes in, frames out, button events, the 128x64 screen. Its 3 MB partition lives in memory and in IndexedDB (a database of its own), sector by sector; its randomness comes from `crypto.getRandomValues`; it runs without the test hooks. The page draws its screen as a two-colour OLED and its buttons, with keys (left, right, down for both), labelled as a development board whose keys live in this browser.
- **The client** (`client.ts`): every request with its own id; ERROR as a code and the board's text; BOOTED drops what was in progress; no timeout on SETUP, RECOVER, ENROL and SIGN, which wait for the member; STATUS, GAS_KEY, TREES and CANCEL retried after 4 s, since the board doesn't read the port while it computes, and after a BOOTED that dropped them: many ESP32 boards reset when their port opens, so the first STATUS can meet the board starting (`app/test/board-restart.test.ts`). An AbortSignal sends CANCEL until the request is answered.
- **The app with a board** (decision 7): onboarding (set up on the board, with 32 random bytes from the browser, or recover on it); a locked board (the app says to enter the PIN and reads the status every 1.5 s); the owner and member key from the board, the gas key from GAS_KEY; joining; enrolment (TREES, ENROL, the certificate checked with the core, sent from the gas account; the first enrolment on a chain creates the owner with `deployAndEnroll`); confirming and proposing (SIGN with the fields and the root enrolled on-chain, and for approveHash the parent's fields from Safe's service); executing as before; cancel. No device pairing or revoking, no messages, no dapps. The app without a board is unchanged.
- **In core-wasm:** `certificate_digest` and `stateless_verify`, so the app and the tests check a board's certificates.

**What was verified, and how:**
- **The link's bytes:** the TypeScript client and the board's crate both match the Python client's CRCs, 13 frames, 5 request payloads, the answers it parses, and a noisy stream in pieces (`tools/frame_vectors.py`; 7 vitest tests, `logic/tests/frames.rs`).
- **The virtual board under Node** (`app/test/board.test.ts`, 1.6 s): setup through its screens, a restart (locked: GAS_KEY and TREES refused), the gas key, an enrolment, an ETH transfer and the same transfer again (the same key, the same signature), an approveHash with the parent's fields and with a parent that doesn't match, an undecoded call with its second confirmation, a delegate call refused, a rejection, a cancel, a busy board, both keys of a nonce then a third transaction refused, an erase from the menu and a recovery from the words (same owner, no trees, signing refused). The certificate verifies with the member key and every signature leads to the enrolled root (core-wasm); a board started from the stored flash finds all 4 key uses.
- **In Chromium, on anvil** (`app/e2e/board.spec.ts`, 29 to 33 s in three runs): anvil with Sepolia's chain id, the contracts at their pinned addresses, Safe v1.4.1 and a stand-in for Safe's service. Through the app's screens and the virtual board's drawn screen and buttons (clicks and keys): setup, a restart and the PIN, joining a Safe owned by the board's owner alone, enrolment (`deployAndEnroll`), a transfer proposed and executed, an approveHash of a parent Safe's transfer (the board showed the parent's pages; the parent then executed on the approval), a delegate call refused, a cancel from the app, a reload. The same run without a board (`device-local.spec.ts`, 11 s) passes too.
- **The app's Web Serial code against the firmware in QEMU** (`app/e2e/serial.spec.ts`, 60 and 66 s in two runs; on review the replug failed twice, when the board's BOOTED reached the app while its first STATUS waited, until the client retried after a restart; then 36.7 and 33.7 s): a stand-in for `navigator.serial` in the page bridges its port to QEMU's TCP serial port, bootloader text included; the test presses the board's buttons with the test image's hooks on the same port. The chooser's four filters, 115200 baud, DTR and RTS low; setup through the app (8.1 and 9.1 s in QEMU from SETUP to the app's done screen), the core agreeing on the member key, owner and gas key from the words; the reset button (QEMU restarted with the port open: BOOTED, locked, the PIN); an unplug and a replug (the app opened the port again by itself); then on anvil an enrolment signed by the firmware (35.6 and 19.4 s in QEMU, tree and certificate included) and a transfer (1.4 and 1.2 s) executed. QEMU's times say nothing about the chip's.
- **Live on Sepolia** (`app/e2e/live-board.spec.ts`, 2.9 min, Safe's hosted service, no API key in the app): set up on the virtual board; a fresh Safe whose ECDSA owner adds the board's owner with threshold 2; `deployAndEnroll` from the gas account (605,917 gas, tx `0x439eb58a…`); the board proposed and the ECDSA owner confirmed, then the other way round, each executed by the gas account (196,247 and 196,257 gas); a delegate call proposed at the service, refused by the board. Safe `0x3167E0998d9f12A86C3C06f4C8b709367883df81`. The funding account spent 0.00108 ETH, nearly all of it the gas account's and the Safe's funding: the base fee was 16 wei.
- **A production build with the virtual board** (`VIRTUAL_BOARD=1`) runs it under the Content Security Policy (scripts only from the app, its WebAssembly included) with no errors in the console. The published build leaves it out (below).

**Decided by the user (2026-11-11):**
- **The virtual board is for development only.** Its seed lives unencrypted in the browser's storage, and the design keeps the phrase out of browsers (decision 2 in the note). The dev server and the tests have it. `npm run build` leaves it out, its WebAssembly and worker included (a build-time constant, `__VIRTUAL_BOARD__`, in `vite.config.ts`). A build with `VIRTUAL_BOARD=1` keeps it, to check it under the production CSP. Checked: the default build has no board WebAssembly, no worker and no button for it; the `VIRTUAL_BOARD=1` build has all three.
- **The app keeps the gas key** the board gives, as it does without a board: the gas account holds a few dollars.
- **A request left over from a reloaded page is cancelled** when a link opens: a cancel signs nothing.

**Gas on Sepolia and on anvil:** Sepolia has run Glamsterdam since 2026-10-06 ([announcement](https://blog.ethereum.org/2026/09/17/glamsterdam-testnet-announcement)), which prices new state higher (EIP-8037). Ethereum, Base and Arbitrum One haven't adopted it, and anvil 1.8.3 (its default fork) doesn't price state that way either. Estimates on 2026-11-11 for an ETH transfer:

| Network | To a new address | To an existing address |
|---|---|---|
| Sepolia | 207,391 | 15,000 |
| Ethereum, Base | 21,000 | 21,000 |
| Arbitrum One | 21,288 | 21,288 |

So `deployAndEnroll` (a new owner contract and its storage) took 605,917 gas on Sepolia and 256,441 on anvil, and the board's transfer 196,247 on Sepolia and 225,096 on anvil. For mainnet, Base and Arbitrum One today, the anvil figures are the closer ones (Arbitrum One adds its own charge for L1 data). The repository starts after 2026-10-06, so every Sepolia gas figure in this file was measured under Glamsterdam's prices.

**Choices beyond the note:**
- **Nothing the virtual board sends leaves before its flash is stored:** after each request or button press, the changed sectors are written in a strict-durability IndexedDB transaction, and only then are its frames passed on, as the board writes and reads back a key use before it signs.
- **One virtual board per browser profile:** its worker holds a Web Lock while it runs. Two boards started from the same stored flash would each keep a key log in memory and could use a one-time key twice.
- **Restart is the reset button:** the link stays open, the board sends BOOTED and asks for its PIN. Reloading the page restarts the virtual board too.
- **The app keeps the gas key** the board gave (as it does without a board), so it can execute with the board away, and keeps a certificate the board signed until the gas account has sent it.
- **The root, not the newest tree:** SIGN names the tree enrolled on-chain, so a newer tree that isn't sent yet never signs.
- **Checks before anything leaves the app:** the certificate against the member key (core-wasm), the board's signature with the owner contract (`isValidSignature`), the SafeTx hash here and by the Safe, and the approved hash against the parent's fields.
- **A request left over from a reloaded page** is cancelled when a link opens: a serial port belongs to one tab at a time.
- **The decoder names approveHash** (with and without a board), and the Safe and transaction screens start afresh when the route changes (a bug: going from one transaction to another kept the first).

**Not verified until the board runs it:** Web Serial with the CP2102 from Chrome and Edge on macOS, Windows and Linux; what each driver does with DTR and RTS on open (a reset at every connect?); whether a replugged board comes back as the same port; the app's waits against the chip's times (12 s, 42 s, up to 32 s) and requests lost while the board computes.

**Not done:** messages (ERC-1271) and dapps with a board; Bluetooth.

**Published (decided by the user, 2026-11-15),** the first build with a board, after a board had signed and the Safe executed on Sepolia ([hardware/board-signer/README.md](../hardware/board-signer/README.md), "On the first wired board"). Built from `d33a6ce` (main with board-signer, board-app and the first run's fixes merged) in a clean checkout: IPFS hash `bafybeih7lsvgq4iiurfnantpers4heu3vdfvucf7vqlhzkw62mrh4vmfwe`, 21 files, 5.0 MB; the app's 88 unit tests pass in it. A clean rebuild in the same folder gave the same hash, and a build in another folder a different one: the core's WebAssembly holds the paths of six of its source files, and cargo's hashes of path dependencies depend on where they are. Pinned on Pinata as a folder, which reported the same hash; its gateway answered that it didn't have it for about 2 minutes, then all 43 blocks fetched back from it matched their hashes and gave the same files. The user's `setContenthash` on winterlock.eth's resolver points app.winterlock.eth at it (transaction `0xfaa50dba969a98b3e6f513b90e0d12677817b01789f0f533924c24f27d9352f5`, block 26,422,681, 55,641 gas). On 2026-11-15 `app.winterlock.eth.limo` served that hash, its 21 files equal to the build, and its welcome screen offered "Use a board" in headless Chromium. The virtual board isn't in it, and the project ID is the only value from the git-ignored `.env` in the build.

**Afterwards: builds that don't depend on the folder** (`app/scripts/build-wasm.sh`). rustc maps the checkout's root to `/winterlock` and cargo's home to `/cargo` (`--remap-path-prefix`, through `CARGO_ENCODED_RUSTFLAGS`), so the core's six source paths read `/winterlock/core/src/…`. That alone left the core's WebAssembly different in one section, the debug `name` section: cargo hashes the absolute location of a path dependency outside the workspace (the core, for core-wasm) into its symbols. wasm-bindgen now drops the core's (`--remove-name-section`), which takes it from 223,982 to 202,916 bytes; a browser's stack trace shows function numbers instead of names. Two clean builds in different folders then gave the same `dist/`, the same hash and no path of either folder; the app's 88 unit tests pass, and the production build made a phrase in Chromium with no console messages. The virtual board, which kept its names, still differed between the two folders in its code and data: its functions were ordered and its data placed differently. **Then a Cargo workspace at the repository's root** (`Cargo.toml`: `core/`, `core-wasm/`, the board's `logic/` and `wasm/`; the ESP32 crates and the SLH-DSA benchmark tool stay outside, each with its own lock file), so cargo hashes the members' paths from the root and rustc reads them from there (`core/src/…`; no `/winterlock` is left in either file). Two clean builds in different folders gave the same `dist/` and hash, and both WebAssembly files the same in every section, their `name` sections included: the core keeps its names again (223,882 bytes), and a publish no longer needs a second folder. One lock file replaces the members' four, and a workspace takes one version of each crate: core and core-wasm moved from syn 3.0.9 to 3.0.10 and the core's tests from itoa 1.0.18 to 1.0.19, the board's versions. With syn 3.0.9 both files differed only in their `name` sections, whose symbol hashes include the dependencies' versions. The members' profiles, which were the same, moved to the root.

**2026-11-13: dapps over WalletConnect in the app** (`app/src/lib/dapp.ts`, `walletconnect.ts`, `wc-state.ts`, `screens/dapps.tsx`; [notes/walletconnect.md](notes/walletconnect.md), "The app")

Item 6 of [notes/signer-app.md](notes/signer-app.md), transactions first. The question: can a dapp on a member's laptop connect to the team's Safe through the app, with no ECDSA owner, as it would through Safe's own app? Yes, on a local chain through Reown's relay, and live on Sepolia with Safe's hosted service and the Python signer as the other member.

**The flow:**
1. In the dapp, the member chooses WalletConnect and copies the link.
2. They paste it on the Safe's dapps screen. The proposal shows the dapp's name and URL, marked as not verified, and the Safe and chain it would get. Only enabled chains, Sepolia today.
3. A transaction the dapp asks for shows decoded. On a confirm, the app proposes it to Safe's service with this device's confirmation, through the same checks as any proposal: record then sign, the stale-log check, the owner contract's check. The dapp gets the SafeTx hash.
4. Other members confirm in their apps, Safe's app or the Python signer. The app offers to execute from the gas account once the threshold is met.
5. The dapp asks for the receipt of the SafeTx hash, or for `wallet_getCallsStatus`, and gets the execution's.

**Decided while building:**
- **Reown's WalletKit, bundled, and nothing else from Reown's servers but the relay.** `@reown/walletkit` 1.6.0 with `@walletconnect/core` 2.25.0, exact versions. Telemetry, the Verify API and push registration are switched off, the payments client is replaced at build time, and a guard refuses fetches to WalletConnect's and Reown's servers. The Content Security Policy adds `wss://relay.walletconnect.org` to `connect-src` and nothing else.
- **No Verify:** a dapp's name and URL are what it claims, as with the Python bridge. Verify would need an iframe from verify.walletconnect.org, which the app's CSP refuses, and a key fetched from there.
- **The SDK loads only when needed:** a separate chunk of 425 KB (127 KB compressed), when a member opens a Safe's dapps or has a session. The main script grew from 381 KB to 411 KB.
- **The answers are the bridge's.** `eth_sendTransaction` gets the SafeTx hash after the proposal. `wallet_sendCalls` gets `{id}`, with `wallet_getCallsStatus` (100, 200, 400, 500). A receipt or transaction lookup for a SafeTx hash the app gave out maps to the execution. Refusals are 4001 with a reason, 4200 for an unsupported method, 5100 for another chain.
- **Messages are refused for now** (4001, "messages aren't supported yet"), sign-ins included.
- **Expiry:** sign-client 2.25 and 2.26 give a request 15 minutes by default, not the 5 minutes of 2.21.0. The app shows when the dapp stops waiting; after that the member can only dismiss the request.
- **Batches:** a delegatecall to MultiSendCallOnly v1.4.1 at its canonical address only, its code checked against the pinned hashes before signing (Sepolia's matches the release build). Each call is decoded and shown, and their warnings are the batch's. The queue and transaction screens decode such batches too, so the code check is part of the checks before any one-time signature: a batch another member proposed gets it as well (`flows.ts`, `checkMultiSend`).
- **The decoder shows ERC-20 allowances,** and flags an unlimited one: a dapp's swap usually starts with one.
- **No log scans for executions:** what this app executed, then the Safe's nonce and Safe's service. A status stays 100 until the service has indexed the execution.
- **Sessions persist** in the SDK's IndexedDB in this origin, unencrypted like the device key. "Forget this device" disconnects them and deletes that database.
- **The SafeTx hashes given to dapps** are in a new store of the app's database (version 2), with what the app learned of their execution.

**Tests:**
- **Unit** (26 new; the suite runs 51): see the note's "Tests". The batch encoding and its SafeTx hash match the Python signer's.
- **End to end on anvil** (`e2e/walletconnect.spec.ts`, 11 steps, all pass, against the dev server and against the production build under its CSP): the dapp on `@walletconnect/sign-client` 2.26.0 in the test process, through Reown's live relay. Over six passing runs, three against each build: pairing in 0.7 to 3.8 s from the pasted link to the dapp's session; a request on the screen 0.01 to 0.2 s after the dapp asked; the dapp's answer 0.5 to 1.0 s after the member's confirm; a pending request back on the screen 0.5 to 2.9 s after a reload. A batch of three calls (an ETH transfer, an ERC-20 transfer, an unlimited allowance) executed for 237,352 to 237,448 gas. Two earlier runs failed in the test itself (an answer that came before the test awaited it), fixed. The page reached only the relay, the local RPC and Safe's service (stand-in), and the guard refused nothing: the SDK, as set up, tried no other host.

**Live on Sepolia** (2026-11-13, `e2e/live-walletconnect.spec.ts`): a fresh 2-of-2 Safe `0xA5dA2Ab05Cb7EE8D3FBbB486Dee542dcCb5197E6`, v1.4.1 (SafeL2), owners A (the app, device 1, height-10 tree) and P (the Python signer, height-6 tree), made by script; Safe's hosted service without a key in the app; the dapp in the test process; base fee about 17 wei. All four steps passed on the first run.

| Step | Gas used | Transaction |
|---|---|---|
| A's owner, created by the factory's `deploy` | 334,756 | `0xfa57be3afbadf84f67b625fbc8074c9b6c8fcb6a5ad92caca0e2f5b917defa94` |
| A: `certifyDevice`, device 1 | 391,743 | `0xd5684e204e84a63ed2b6a7109256139ae166909872cb150a25b46edae8f8c8f2` |
| script: the Safe, owners A and P, 2 of 2 | 1,371,933 | `0xeb481189818d46131f18d94f2baa1a081babec65720bbc898049ab6fa7af737e` |
| P (Python): `deployAndEnroll`, height 6 | 605,789 | `0x06ca3412d690d24c0d03557eee11f333658166b57646ebeb982ad52d1435018e` |
| A: `enroll`, height 10 | 394,136 | `0x6dc13b49b732b7d071cb3c7ba513896ec105eac36e5fab73dc2bf370e0b77448` |
| the dapp's transfer: A proposed in the app, P confirmed, A executed in the app | 405,070 | `0xc20754681c28da82b7fa5ad64bc9636dc388af4659fb3a4462543035abccfd8e` |
| the dapp's batch of two transfers: A proposed in the app, P confirmed and executed | 321,721 | `0xfb1ff79c9c76b93e5ebaf674563f5b496c0a2fa5c506e8350acce3132c33c368` |

- **Pairing** took 3.2 s; the request showed 0.1 s after the dapp asked.
- **The dapp's answer** came 1.9 s after A's confirm: the stale-log check at the service and on-chain, signing, the owner contract's check and the proposal.
- **The receipt:** after A executed, the dapp's `eth_getTransactionReceipt` for the SafeTx hash returned the execution's.
- **The batch's status:** P executed it outside the app, and `wallet_getCallsStatus` said 200, with the receipt, 6.0 s after the execution was mined: the time Safe's service took to index it.
- **Sepolia's MultiSendCallOnly** matches the pinned code hash of the release build.
- **Spent:** 0.00106 ETH left the funding account: 0.001 is in A's gas account and 0.00006 in the Safe. The fees came to about 5e10 wei.

**With a real dapp** (2026-11-13): Reown's AppKit lab (lab.reown.com, its wagmi example), in a second tab of the browser that held member A's app, with the live run's Safe; P confirmed and executed with the Python signer. Driven by a script, which isn't in the repository.

| What the lab did | What happened |
|---|---|
| WalletConnect, its link pasted into the app | The lab showed the Safe on Sepolia as its account, and the wallet as Winterlock. |
| Fetch Capabilities | It showed `{"0xaa36a7": {"atomic": {"status": "supported"}}}`. |
| Send Transaction to Vitalik (1e6 wei to vitalik.eth) | Decoded in the app; the lab got the SafeTx hash and said "Transaction Success" without waiting for a receipt. P executed it: 307,158 gas, `0x060d5f18656b462a440a8a4b2ece54765aac3c20fe6d65927a34c31417f91d56`. |
| Send Batch Calls to Vitalik (1e5 wei, and a call with selector `0xdeadbeef`, which the app marked as not decoded) | The lab got the id. Its Get Calls Status showed "pending" (100) before the execution and "success" with the receipt after P executed it: 315,653 gas, `0xf089ff972338be74560b4af02b3634387e74a00a9769ea1c0f7a2f0d25717edf`. |
| Sign Message, Sign Typed Data | Refused with 4001; the lab said "Failed to sign message". |
| Disconnect | The session ended in the app too. |

- **wagmi reads the app's EIP-5792 answers:** it turned status 100 into "pending" and 200 into "success".
- **The lab's session outlived the page:** a second script run found it connected, and the app answered it.
- **The lab doesn't verify anything:** it shows that the app's answers parse, not that a dapp acts on them.

**With a board** (branch `board-app-walletconnect`: `board-app` with this merged):
- **A dapp's transaction goes to the board's SIGN,** through `boardProposeTx`, the general form of `boardPropose`: the same checks of the Safe, the hash and the enrolled tree, then the board shows what the transaction does and signs on its own confirm, and the app proposes it.
- **A batch is refused before anything reaches the board,** which refuses delegate calls by design. The dapp gets 4001: "batches aren't supported: this member signs on a board, which refuses delegate calls; send one call at a time". The session's properties and `wallet_getCapabilities` say atomic batches are unsupported, so a dapp that reads them sends one call at a time. `wallet_sendCalls` with one call works.
- **Tested with the virtual board** (`e2e/walletconnect-board.spec.ts`, 5 steps, all pass; on the local chain through Reown's relay):
  - pairing by link; the session's properties and the capabilities say atomic batches are unsupported
  - a dapp's ETH transfer: the board showed "Send, To, From Safe, Sign?" and signed it; executed in the app; its receipt through the SafeTx hash
  - a batch, refused with the reason before the board saw it; then one ERC-20 call through `wallet_sendCalls`, which the board showed as not decoded (the test token isn't in its list) and signed after the second confirm; status 100, then 200 once executed
  - a message refused; the member disconnects
- **board-app's own runs pass on the merge:** `npm test` (62 tests), the type check, `e2e/board.spec.ts` and `e2e/device-local.spec.ts`. The device's WalletConnect run (`e2e/walletconnect.spec.ts`) passes on the merge too, in the same worker as the board's.

**Found on the way:**
- **WalletKit's pending proposals are a list,** though its types say a record by id. The first run's approval failed on it.
- **A request handed over twice:** after a reload, the SDK once delivered a read twice, and the dapp's SDK logged the second answer as unknown. The app now answers each request once.
- **sign-client 2.26 folds a dapp's required chains into its optional ones,** so a session holds only the Safe's chain, and a request for another chain is refused by the dapp's own SDK before it reaches the app. The app's 5100 is for a transaction or batch that names another chain.
- **WalletKit posts an INIT event to its telemetry server even with telemetry off;** the app switches that off itself.
- **Reown's relay accepted this project's ID from any origin,** a made-up one included, so its allowed-origins list isn't enforced there, or is empty.

**Not done:**
- **Messages:** sign-ins, off-chain messages and permits, with the rules of notes/walletconnect.md, "Which path a message takes". The app needs those rules in TypeScript, the device key's message signature, a way to gather the other members' signatures (the bridge's message files or collection endpoint; between browsers, neither exists yet), and the on-chain path through SignMessageLib with the owners' approved answers.
- **Scanning a QR code:** `BarcodeDetector` exists in Chrome on Android and macOS but not on iOS, Firefox or Chrome on Windows and Linux, so pasting stays the way in.
- **The request's expiry** wasn't run to its end: the dapp's SDK allows no expiry under 5 minutes. The screen and the late answer are checked by types and reading, not by a test.
- **Safari and phones,** as for the rest of the app.
- **Waiting for execution** before answering `eth_sendTransaction` (the bridge's `--wait-for-execution`), apart from threshold 1 (below).

**Decided by the user (2026-11-13):**
- **Publish** the app with WalletConnect: the published build contains the project ID. Built from `494703c` (main with this work merged) in a clean checkout: IPFS hash `bafybeieyirqeaqtufndkvf2a7rcz2lxfhjbj7py6icoy22jfwt6smexuja`, 21 files, 4.6 MB, the same hash from a second build. Pinned on Pinata as a folder, which reported the same hash. The name's content hash is set by the user's `setContenthash` on winterlock.eth's resolver, as before (56,445 gas estimated for the update). The project ID is the only value from the git-ignored `.env` in the build.
- **Threshold 1 executes at once.** When the member's confirmation meets the threshold and the Safe is at the transaction's nonce, the gas account executes it as part of the confirm, and `eth_sendTransaction` is answered with the execution's transaction hash once it is sent. A dapp that follows the hash on its own node then sees the transaction; a SafeTx hash it would never find there. `wallet_sendCalls` gets its id first. If executing fails, the dapp gets the SafeTx hash, the card says why, and the member can execute later. The request card says so before the confirm ("Sign and execute"). End to end on anvil (`e2e/walletconnect.spec.ts`): the transfer executed at once for 227,274 to 227,286 gas (anvil's pricing), and the dapp's answer came 2.3 s after the confirm; with an empty gas account the dapp got the SafeTx hash, and Execute worked once the account was funded.
- **Pasting the link only,** no QR scanning.
- **Messages wait** until Safe's Transaction Service takes longer message signatures. It caps one at 5,000 hex characters; a Winterlock entry is 5,834 bytes ("2026-11-05: Safe owner spike", size limits, and "2026-11-05: Safe owner, live on Sepolia", request g). Until then dapps get 4001 for sign-ins, messages and permits.

**2026-11-14: the app's keys follow ERC-8499** (D15; `core/src/derive.rs`, module `erc8499`; `signer/winterlock_signer/erc8499.py`; `core-wasm/`; `app/src/screens/onboarding.tsx`)
- **Reference and core agree.** `core_vectors.py` writes `erc8499.json`: for four phrase seeds the root, member key, owner, gas key and address, and for the same bytes as a device's random input its root and device key; four trees (heights 1, 10, 40, 20) with key type, context and secret seed; one tree of height 4 down to its root. The core reproduces all of it natively and in WebAssembly. Every other vector file is unchanged, byte for byte.
- **The ERC's own values.** The all-zero seed is the ERC's first test phrase ("abandon" 23 times, then "art"), so its member key's seed is the ERC's stateless seed of account 0, `fe1de503…6879`: checked in Python and in the core.
- **Cost on the ESP32** (the board's chip, 240 MHz, one core; `hardware/esp32-core-check` 0.2.1, 2026-11-15): a phrase's root takes 484 ms, of which PBKDF2 481 ms; each HKDF step (member key seed, gas key, device root, tree secret seed) 0.8 to 1.1 ms. SHA-512 in software, through sha2's compact code: its default unrolls the 80 rounds into 48.5 KB, more than the chip's 32 KB flash cache, and then the root took 25.2 s (0.2.0). The core picks the compact code on Xtensa.
- **Cost in the browser.** Under Node, the phrase root (PBKDF2 with 2,048 rounds, then HKDF) takes 3.0 ms in WebAssembly (median of 20). The WebAssembly module grows from 184,418 to 222,040 bytes: core-wasm now enables the `hbkd` feature, which adds `hmac` 0.12.1 and `subtle` 2.6.1 to its lock file.
- **End to end on anvil** (`e2e/keys.spec.ts`, dev server and production build): pairing the ERC's test phrase, which no owner uses, asks first; Stop pairs nothing; Pair anyway creates the owner the Python reference names for that phrase, from the gas account it names. A second browser is then shown that owner's full address and device number 2; Stop pairs nothing, and confirming pairs it as device 2. A device record without the new marker gets the earlier-keys screen on every route, with no dapp bar, and Start again leaves the welcome screen. `walletconnect.spec.ts` passes unchanged (14/14, dev and production).
- **Checks:** `core/check.sh` on all three targets; the Python signer's 196 tests; the app's 58 unit tests.
- **The earlier build's link** (`https://<CID>.ipfs.inbrowser.link/`, IPFS's service-worker gateway; dweb.link now redirects there) opened build `494703c`, and its core answered a short phrase with its error, in headless Chromium. Its own origin per CID keeps its storage apart from other builds.
- **The board** (`hardware/board-signer/logic/src/keys.rs`): the same derivation on the board, which is device 0, so its key trees come from the phrase's root with the tree's salt as instance. The board makes the root at setup, recovery and unlock and keeps it for the session in place of the seed; the seed stays in flash, as before.
  - **Natively:** the board's flows, the 658 power cuts and the Python vectors (`board_vectors.py`, now through erc8499.py) pass, and clippy is clean. The firmware's release checks pass (a 415,328-byte image).
  - **In QEMU** (`qemu_flows.py`, the test image, checked against erc8499.py): every flow passed in four runs, in 39 to 62 s, the first enrolment after an unlock taking 7.6 to 11.0 s. One earlier run, while the host was busy with other builds, got no answer to that enrolment within 600 s, and the board printed nothing. Not explained; QEMU's two cores are emulated, so it is one to watch on the chip.
  - **On the chip:** a phrase's root takes 484 ms with sha2's compact code, which the core picks on Xtensa ("Cost on the ESP32" above; 25.2 s with the unrolled code). The board makes one at each unlock; the firmware's unlock itself hasn't been timed on the chip.
- **The app with a board** (board-app): the virtual board, the board's own logic in WebAssembly, follows by itself and grows from 269,755 to 306,130 bytes. The app's 69 unit tests pass, and on anvil `board.spec.ts`, `device-local.spec.ts`, `keys.spec.ts`, `walletconnect-board.spec.ts` and `walletconnect.spec.ts` pass together (23 tests); in one earlier run on the busy host `walletconnect.spec.ts`'s first test timed out on its way to Settings, and it passed alone and in the full rerun. A board record carries no derivation marker: no board has been set up, and a virtual board's stored seed from before gives another member key, which the board reports as damaged storage.
- **Published (decided by the user, 2026-11-14).** Built from `17118b8` (main with this work merged) in a clean checkout: IPFS hash `bafybeidntcolypa5x65b6kogxrsv5jqqain7ggrhmeb3apnk2v77x5ddi4`, 21 files, 4.8 MB, the same hash from a second build. Pinned on Pinata as a folder, which reported the same hash; all 42 blocks fetched back from Pinata's gateway matched their hashes and gave the same files. The user's `setContenthash` on winterlock.eth's resolver points app.winterlock.eth at it (56,445 gas estimated). On 2026-11-15 `app.winterlock.eth.limo` served that hash, its 21 files equal to the build, and its core answered in headless Chromium. The project ID is the only value from the git-ignored `.env` in the build.

**2026-11-16: an approveHash from Safe's app carries the approved transaction** (`app/src/lib/nested.ts`, `dapp.ts`, `walletconnect.ts`, `flows.ts`; [notes/walletconnect.md](notes/walletconnect.md), "The app")

- **What Safe's app sends.** When the account connected to it is itself a Safe and confirms a transaction of a Safe it owns, the `approveHash` call is followed by `fb4e87b0` (the first four bytes of keccak256("SafeNestedChildTxV1")) and the ABI encoding of a list of transactions: chain id, Safe, nonce, to, value, data, operation and the five refund fields. The first is the transaction whose hash is approved. `approveHash` ignores the bytes after its argument, so the call does the same on-chain. A transfer's call is 552 bytes instead of 36. In Safe's app since 2026-10-09 (safe-wallet-monorepo, pull request 8980; `apps/web/src/services/tx/nestedTxEnvelope.ts`); seen with Safe{Wallet} v1.105.0 on Sepolia on 2026-11-16.
- **Before,** the app and the board took only the 36-byte call for an approval, so this one showed as a call that isn't decoded: on the board "NOT DECODED", four pages and the second hold.
- **The app checks the fields when the request arrives:** the first transaction's SafeTx hash, computed by the core for the Safe called and the session's chain, must be the approved hash. Fields for another chain or Safe, or with another hash, refuse the request (-32602), as Safe's own wallet does. Other bytes after the argument leave the call as sent, not decoded.
- **Signed without the fields,** as Safe's own wallet does. The Safe's transaction is the plain `approveHash`; the board gets the fields as the parent's, as it does for an approval from the queue, checks them again and shows the approved transaction. The firmware doesn't change. The request's card shows the approved transaction too.
- **Safe's app doesn't propose a new transaction itself** when it sends the fields: it leaves that to the wallet. So after the approval is executed, the app proposes the approved transaction to Safe's service if the service lacks it, with the Safe's on-chain approval as the signature (r = the Safe, s = 0, v = 1), and says so. If the service refuses, the app says that instead; the approval stands.
- **The fields stay in the call** when dropping them could lose them: Safe's service doesn't hold the transaction and the confirmation doesn't execute at once (a threshold above 1, or an earlier transaction in the queue). The board shows that call as not decoded, and the card says why. Whoever executes it with the app proposes the approved transaction then.
- **Checked on Sepolia** (2026-11-16; two throwaway Safes, `0xe2071DEA15208E4C317Be33a51B70810313D8CA3` as the only owner of `0x897ab976921Cf8C689e1770Bb9c4A17b882Aebd0`): Safe's service refused the proposal before the approval was mined (422, "Signature ... is not valid") and took it right after (201). It then listed the transaction as trusted, proposed by the approving Safe, with one confirmation of type APPROVED_HASH.
- **Tests:** unit (`app/test/nested.test.ts`, 12) with the call Safe's app sent; end to end with the virtual board on anvil (`app/e2e/walletconnect-board.spec.ts`): the board's pages are "Approve", "Parent: Send", "To", "Parent Safe", "From Safe" and "Sign?", the plain call is executed, the approved transaction is proposed, and the other Safe executes on the approval.
- **With Safe's app** (2026-11-16, Sepolia, Safe{Wallet} v1.105.0 paired over WalletConnect, the virtual board): the Safe `0xa126CAC6471DF8c36DeD457071B3866719c56CDa` (threshold 1) confirmed a transfer of 0.0001 ETH of the Safe `0x590F45fc1F05f832De93425d789a95fdd8EfFE3E`, which it owns with an ECDSA test key (nonce 1, SafeTx `0x0465042a...05c9be`, proposed by that key through Safe's service).
  - The card showed the approval and the transfer. The board showed six pages and asked for one hold: "Approve", "Parent: Send" (Sepolia, 0.0001 ETH, the recipient), "To", "Parent Safe", "From Safe" and "Sign?".
  - Executed in `0x20be7bf59c476a1b3541c72963f21ddcf8723a091dfc60c39a222f788f9d5d67` (297,427 gas): the Safe's call is the plain 36-byte `approveHash`. Safe's service lists the confirmation as APPROVED_HASH, and Safe's app showed 2 of 2 within about a minute.
- **The Execute step** (decided by the user, 2026-11-16; firmware 0.1.1). When the connected Safe executes the other Safe's transaction, Safe's app sends `execTransaction` on that Safe, with the same fields after it. The transaction is in the call itself, so nothing has to come along or be fetched.
  - **The board** (`hardware/board-signer/logic/src/decode.rs`) reads the call when it is in exactly the encoding Solidity's encoder gives: ten head words, then the data and the signatures, each with its length and zero padding, and nothing after. It shows "Execute" (the parent Safe and how many signature bytes go along), the parent's action as for an approval ("Parent: Send", "To"), "Parent Safe" and the parent's refund fields if set. The parent's nonce isn't in the call, so none is shown. The parent's delegate call is refused, its own `approveHash` or `execTransaction` isn't read, and a call it can't read or with refund fields takes the second hold. Any other encoding, a value sent along or the Safe calling itself: not decoded, as before.
  - **The app** checks Safe's fields against the call (the Safe called, the chain, every field but the nonce), refuses the request if they differ (-32602), and takes them off: with them the call isn't in that encoding, and the board would show it as not decoded. The card shows the executed transaction too. No proposal is needed afterwards: Safe's service lists an executed transaction from the chain.
  - **Tests:** the decoder's units (every shorter call, bytes after the end, each field's bad form, any one byte changed); the board's flows natively; QEMU (`qemu_flows.py`: pages "Execute", "Parent: Send", "To", "Parent Safe", "From Safe", "Sign?", 484 bytes of call data, the signature checked with the Python signer; all flows in 47 s); the app's units (`nested.test.ts`, 17 in all); end to end with the virtual board on anvil, where the other Safe's transfer runs on the connected Safe's call.
  - **Firmware 0.1.1**: the release checks pass (366,272 bytes), and an update from 0.1.0 keeps the storage in QEMU ([hardware/board-signer/README.md](../hardware/board-signer/README.md), "Updating the firmware"). The board, the virtual board and the logic crate report 0.1.1.
  - **With Safe's app** (2026-11-16, Sepolia, Safe{Wallet} v1.105.0, the virtual board at 0.1.1): the same two Safes as for the approval. Execute in Safe's app, as the Safe `0xa126...6CDa`, on the other Safe's transfer at nonce 1, which had both confirmations. The card showed the execution and "Send 0.0001 ETH". The board showed six pages and asked for one hold: "Execute" (the parent Safe, 130 signature bytes), "Parent: Send" (Sepolia, 0.0001 ETH, the recipient), "To", "Parent Safe", "From Safe" and "Sign?". Executed in `0x4578ce53f67d7a669b548cd79c09f6cf0c57bcb2929906cc3105431ca71b75ae` (241,346 gas): the Safe's call is the 548-byte `execTransaction` without Safe's fields, and the other Safe is at nonce 2. The virtual board's storage from the earlier build opened under 0.1.1 as it was.
- **"Nested", not "Parent", on the board** (decided by the user, 2026-11-16; firmware 0.1.2). Safe's app calls the owning Safe, here the member's, the parent Safe, and a Safe it owns a nested Safe. The board said "Parent" for the owned one, so the two screens contradicted each other. The board's pages now read "Approves a nested Safe's transaction", "Nested: Send", "Nested Safe", "Nested: refund", "Approve nested tx:" and "Execute nested tx:", and its refusals say "the nested Safe's ...". Both words have six letters, so no page's layout changed. The code, the protocol's field and these notes keep "parent" for that Safe (`decode.rs` says so). The runs above were made before the change and name the pages as they were.
  - **Firmware 0.1.2:** the board logic's tests and the release checks pass (366,272 bytes), an update from 0.1.0 keeps the storage in QEMU, and the app's end-to-end runs with the virtual board show "Approve" or "Execute", then "Nested: Send", "To", "Nested Safe", "From Safe" and "Sign?".
  - **QEMU:** all flows passed in two runs (94 and 100 s, the host busy). In a run before them, started while the app's end-to-end tests ran on the host, the recovery's last step (the PIN confirmed, the keys to make on both cores) got no answer in 600 s and the board printed nothing. That is the second such case; the first was an enrolment on 2026-11-14, also on a busy host ("the app's keys follow ERC-8499", above). Still not explained, and still one to watch on the chip.
    - **It isn't this firmware's:** the same day, the app's serial test (`serial.spec.ts`) stalled once at setup's key making with 0.1.2 and passed on the next run (25 s). Then setup and an enrolment, four times each on 0.1.0 and on 0.1.2, in turn, with the host's load at 12 to 15: 0.1.0 stalled once (after the PIN was confirmed, as above) and 0.1.2 never. Each stalled step is one that starts the second core (`dual.rs`).
    - **A stalled run leaves its QEMU running** at full load: `qemu_flows.py` stops on its timeout without ending it. Two were found and ended, one of them from 2026-11-14.
- **All three steps with Safe's app, on main `4cd616f`** (2026-11-16, Sepolia, Safe{Wallet} v1.105.0, the virtual board at 0.1.2, the same two Safes), each with one hold on the board:
  - **Confirm** of a transfer the ECDSA key had proposed (0.00005 ETH, the other Safe's nonce 2): "Approve", "Nested: Send", "To", "Nested Safe", "From Safe", "Sign?" with "Approve nested tx:". Transaction `0x2e6e2623b5f5289ba37cc0750ee10d28f50c77eb82f351ef3446fc623030cbb4` (297,401 gas), the call 36 bytes.
  - **Execute** of it: "Execute", then the same pages, "Sign?" with "Execute nested tx:". Transaction `0xa451fef1ed317ec2403fde1e52ecde001ad63406aae94458fd0ca9f630f4039b` (241,312 gas), the call 548 bytes; the other Safe went to nonce 3.
  - **A new transaction made in Safe's app as the connected Safe** (0.00002 ETH, the other Safe's nonce 3), which Safe's app doesn't propose itself. The card showed the transfer from the fields sent along, the board as for Confirm. Approval in `0xe583356fd532ce2e62cc08ec09ff0a589c45a0f3dadada379c6d25d01f15cdde` (297,415 gas), then the app proposed the transaction: Safe's service lists `0xc3b85596bd65e4bddfb99d924d3de5e5fa2587bfec54087c833c0236e5e87266` as trusted, proposed by the connected Safe, with one confirmation of type APPROVED_HASH, and Safe's app shows it in the other Safe's queue with 1 of 2. Seen and not looked into: with the approving Safe connected, Safe's app still offers "Confirm" on that entry.
- **Published (decided by the user, 2026-11-16),** with the Execute step and firmware 0.1.2. Built from `4cd616f` (main with nested-envelope and board-exec merged) in two clean checkouts in different folders: the same `dist/`, 21 files, 5.0 MB, IPFS hash `bafybeidtidafeilfclkwq2lihow7aip57hk267e3umyktwei66sccc6vpq`. The app's 105 unit tests pass in it; the project ID is the only value from the git-ignored `.env` in the build; served locally in headless Chromium, it showed its welcome screen with no console message. Pinned on Pinata as a folder, which reported the same hash; its gateway answered that it didn't have it for about a minute, then all 43 blocks fetched back from it matched their hashes and gave the same files. The user's `setContenthash` on winterlock.eth's resolver points app.winterlock.eth at it (transaction `0x9e8dd3dc3818a1de61900e654ad3f8f7e6e45aeb728278628d16218749c72a96`, block 26,440,904, 55,641 gas). On 2026-11-18 `app.winterlock.eth.limo` served that hash, its 21 files equal to the build, and in headless Chromium it loaded the new build's script and offered "Use a board", with no console message. A build of `805e434` (the approval only) was pinned too and never published.
- **Firmware 0.1.2 on the user's board:** flashed by the user on 2026-11-18 (`winterlock-board-push-0.1.2.bin`: the push-button build with diagnostics, as before; sha256 `0de6a8cbff0fda6bd8c339afd71ecb2d2af6c631a123c3f8418554d90bcf64e8`). The board shows no version on its own screens; the app's Board screen reads it from the board's status.
- **Not done:**
  - Neither step has run on the chip yet.
  - Fields beyond the first (an approval of an approval) are ignored.

**2026-11-17: each key's scope checked in VERIFY (frame account v3)** (`contracts/frame/WinterlockFrameAccountV3.yul`, `contracts/bench/daisugi/devices.py --account v3`)

The question: can the account refuse a transaction whose frames go beyond what the signing key may do, before it is included? Yes. v2 checks who signed in its management code, after VERIFY, so a device that sent a call it may not make got a valid transaction: it was included, paid about 240k gas and spent the nonce, and only the management frame reverted. v3 reads the transaction's frames in VERIFY and doesn't approve. The draft of ERC-8403 makes the same move for its `SLOTS16` scheme with one bit, `NO_MANAGE` (ethereum/ERCs pull request 1979, commit `f6a76de9`); v3 is that bit plus one narrower scope.

**What changed from v2:**
- **A scope per key,** for SENDER frames whose resolved target is the account itself. Frames to other targets, such as transfers, are not limited.
  - the member key: every frame
  - a device key added with `OWN_TREE`: `enroll` for its own device, and nothing else
  - a device key added without it: nothing, which is ERC-8403's `NO_MANAGE`
  - every one-time key: nothing
- **Where the scope is stored:** bit 17 of the device's state word (generation | ACTIVE | OWN_TREE), set by `addDevice(uint8 device, bytes32 key, uint8 scope)`. A revoke clears it.
- **VERIFY walks the frames** (`TXPARAM_FRAME_COUNT`, `FRAMEPARAM` for mode, resolved target and data length, `FRAMEDATALOAD` for the selector and the first argument) and reverts on a SENDER frame to the account outside the key's scope. The member key skips the walk.
- **A selector check is sound here** because the clone's code can't change. ERC-8403's bit checks only the target, since an account whose code can change could bring back an earlier state.
- **The member key may enrol any device's tree,** which a device without `OWN_TREE` needs. The management code keeps v2's checks of who signed.
- The implementation is 1,454 bytes at `0xf332e67f7c4785cfe3d73dd32202779330e3bf13` (salt `keccak256("Winterlock.frame-account.v3")`), deployed in `0x5ad9910a1b4b55d6e511d887eb226f3b9aa1d88b422f97aa00e53a4880218ae4`.

**Live:** account `0x82de7be5ed9457132f6b8beebefd582992c83adc`, a throwaway member, device 1 with `OWN_TREE` and device 2 without. 30 checks, all as expected (`devices.py demo --account v3`):
- **In scope, included:** device 1 enrolled its own tree with its key; the member key enrolled device 2's; both devices sent transfers with one-time keys and with their keys; device 1 enrolled a new tree and sent a transfer in one transaction.
- **Out of scope, refused before inclusion,** each with "validation-prefix simulation failed, validation prefix frame reverted" and an unchanged nonce:
  - device 2 enrols its own tree; device 2 revokes device 1
  - device 1 revokes device 2; adds device 3; enrols a tree for device 2
  - device 1 sends a transfer and a revoke in one transaction
  - device 1 enrols its own tree with a one-time key
  - device 1 sends the account 1 wei
- **After the member key revoked device 1,** its one-time keys and its key were refused, and device 2 kept working.

**Gas, VERIFY frame,** against v2 run again the same day on a fresh account (`0x105812dc389a9184727d61291ac572fe70733fe8`, 19 of 19 checks):

| Transaction (VERIFY, then one SENDER frame) | v2 | v3 | Difference |
| --- | --- | --- | --- |
| the member key (4 and 8 samples) | 60,121–60,199 | 60,175–60,365 | about +90 |
| a device's key enrols its own tree | 64,254–64,361 | 64,692 | about +390 |
| a device's key sends a transfer | 64,399 (2026-11-08) | 64,679–64,708 | about +300 |
| a device's one-time key sends a transfer | 66,072–66,082 | 66,387–66,407 | +305 to +325 |

- **The walk costs about 114 gas for each further SENDER frame,** as solc compiles the Yul loop: two `FRAMEPARAM` at 2 gas each, the rest is the loop. Transfers with 1, 8, 32 and 62 SENDER frames (`devices.py frames --account v3`): 66,387, 67,195, 69,931 and 73,361 with a one-time key; 64,703, 65,476, 68,242 and 71,540 with a device key; flat at about 60,200 with the member key.
- **So the check costs about 0.3k gas on an ordinary transaction and about 7k at the frame limit.** A one-time key with 62 SENDER frames still fits the 75,000 the VERIFY frame reserves.
- **What it saves:** v2's out-of-scope attempts cost the account 240,070, 241,590 and 242,200 gas with a device key and 103,066 with a one-time key in the same day's run. In v3 they cost nothing and use no nonce or one-time key.
- **Transactions as a whole** cost what they did: 104.6k with a one-time key, about 240k with a 5.7 KB stateless signature.

**Not done:** a hand-written loop, which would cut the 114 gas per frame; scopes on transfers (targets, amounts); v3 in the findings page.

**2026-11-24: leanVM's leanSPHINCS on the ESP32, for two signature budgets** (`hardware/esp32-leansphincs-bench/`; details in its README)

The question: what does a larger signature budget cost a hardware signer? leanVM's parameter set allows 2^30 signatures; [sphincs.art](https://sphincs.art/) also shows a set for 2^24. Both ran on the chip of the core check (ESP32-D0WDQ6, v1.0, 240 MHz, one core) with leanVM's own signer at commit `a0fa68a`, signing from the top tree's 1,024 kept leaves (16 KiB). Our own stateless key is neither set: it has one layer of height 26, of which a device keeps 2^10 leaves.

| | 2^24 | 2^30 |
|---|---|---|
| Hypertree; FORS | heights 7 + 7 + 10; k = 19, a = 9 | heights 8 + 8 + 10; k = 24, a = 10 |
| Signature | 6,524 B | 7,740 B |
| Permutations per signature, mean of 1,000 messages (on a PC) | 142,041 | 256,024 |
| Eight signatures on the chip, mean / slowest | 15.2 s / 18.1 s | 28.5 s / 32.2 s |
| The mean of the 1,000, at the chip's rate while signing | 16.9 s | 29.7 s |
| Key generation, 271,363 permutations | 28.0 s | 32.6 s |
| Verification, 437 and 515 permutations | 47 ms | 57 ms |

- **The chip computes the PC's bytes:** both keys, all sixteen signatures and every permutation count match, and for the 2^30 set the key and the first signature are leanVM's known answer.
- **The larger budget costs 1.75 times the signing time,** about 13 s more per signature.
- **Signing runs at 8,400 to 8,630 permutations per second,** 13 to 16% below the bare hash rate of 9,949: the signer also builds addresses, copies and allocates. Counting permutations and dividing by the hash rate had given 14 s and 26 s.
- **leanVM's `sign` rebuilds the top tree for every signature,** 271K permutations more, about 30 s on this chip. A signer keeps the leaves; the signature is the same.
- **About 43K permutations of each signature are the three searches for a WOTS+C counter** (target sum 128), at either budget: about 5 s here, and the reason signing times vary.
- **Our own stateless key costs a little less than the 2^24 set:** about 127K permutations on average, and 15.3 s as the mean of four signatures (2026-11-10). Its spread is much wider, since its search for a kept leaf takes 65,536 tries on average. (Corrected 2026-12-04: this line first gave 142K, which is the 2^24 set's count. The core's counter gives 126,477 as the mean of 1,000 messages.)
- **tiny-keccak's Keccak-f is 1.23 times as fast as leanVM's** on the chip (9,949 against 8,099 per second).
- **The same key generation took 28.0 s in one copy of the code and 32.6 s in the other.** The cause isn't established; where each copy lies in the flash cache is the likely one (as with SHA-512 on 2026-11-15).
- **Memory, as leanVM's code is written:** heap peak 103,312 bytes, stack peak 45,996. It keeps whole trees in memory; a device with less would build them in a stream.
- **Both sets give the same public key from one seed,** because their top trees are the same. One seed must not serve both; under ERC-8499 each parameter set is its own key type, with its own seed.

**Not done:** both cores (tree building would split, as it does for our keys); a secure element; the pruned and WOTS-forest variants that sphincs.art also shows.

**2026-11-27: Winterlock's key types name their definer (ERC-8499)** (D15; `core/src/hbkd.rs`, `core/src/derive.rs`; `signer/winterlock_signer/hbkd.py`, `erc8499.py`; `hardware/board-signer/logic/src/keys.rs`, `board.rs`; `app/src/lib/db.ts`)
- **What changed in the ERC** (ethereum/ERCs master `e4f5340e`, 2026-11-27; the ERC is a Draft there now): a key type without `/` is the ERC's own, so only an SLH-DSA name. Any other starts with its definer's name and `/`: `eip-N`, `erc-N`, or a domain name the definer controls. A key type also states its signature limit, and a wallet signs with a phrase's key only in a use that can't reach it. The example key types are now `example.org/stateless/v1` and `example.org/one-time/v1`, so eleven test values and the `info` example (now 32 bytes) changed.
- **HBKD in the core and the Python signer** refuse a key type without a definer, as the ERC's reference code does (`key_type in SLH_DSA_N or key_type.find("/") > 0`), and both test suites take the new values from the ERC's text. The Python code agrees with the reference code, run from the ERC's text, on 40,090 key types and lengths, accepted or refused, and on every value it accepts. `hbkd.json` is regenerated: the shortest key type is now `a/`, and `xmss`, `/x` and `example.org/a b` are among the refused ones.
- **Winterlock's key types (decided by the user, 2026-11-27):** `winterlock.eth/leanSPHINCS-keccak/b10` for member and device keys, `winterlock.eth/wots-d6-keccak/tree-h<height>` for key trees. The gas key's label `winterlock.eth/gas` stays, so the gas key and its address stay too. `winterlock.eth` is an ENS name rather than a DNS name. The signature limits are about 210,000 for the member key type (D12) and one per one-time key for a tree's; the member key only certifies.
- **A clean break again:** the same words give another member key, owner, device keys and key trees. Only test Safes use the earlier ones, which are left behind ("focus forward").
  - **The app** marks its device records `erc-8499/winterlock.eth`. A device that an earlier build set up (`erc-8499`, from the builds up to `4cd616f`, or no marker, from before ERC-8499) gets the "Keys of an earlier version" screen, which now links to `4cd616f`. That build links on to `494703c` for devices from before ERC-8499.
  - **The board, firmware 0.1.3:** a board set up before keeps its seed and PIN, but at unlock its stored member key isn't the one this firmware makes. It then shows "Older firmware" ("Made by firmware before 0.1.3, with other keys. It signs nothing."), reports damaged storage, refuses requests with that reason, and erases when both buttons are held. The same 24 words then recover it with the new keys. In the app, the board is forgotten and added again, since its member key changed. The storage format stays 1: the firmware erases a board at start whose format number it doesn't know, which would have cost the seed without a word.
  - **A board left on 0.1.2** keeps signing with its earlier keys; the app takes the member key the board reports.
- **anvil 1.9.0** (on this host since 2026-11-17) runs a chain with Sepolia's chain id under Amsterdam, where deploying Safe's SafeL2 1.4.1 doesn't fit the 2^24 gas cap of a transaction (5.3M gas under Osaka). Every local e2e suite failed in its setup. The local chains now start with `--hardfork osaka`.
- **Checks:**
  - **The core:** `core/check.sh` on all three targets (native with both keccak backends, WebAssembly under Node, the ESP32's no_std builds). The Python signer's 196 tests pass. `erc8499.json` and the board's `board_flows.json` are regenerated; every other vector file is unchanged.
  - **The board:** the native flows, the power cuts and the Python vectors pass, with and without the test hooks, and clippy is clean. A new flow test writes a board's storage as 0.1.2 left it and goes through "Older firmware", the refusals, the erase and the recovery. The firmware's release checks pass (a 366,672-byte image).
  - **In QEMU:** `qemu_flows.py` passes on 0.1.3 in 45 s. `qemu_update.py --other-keys` starts from 0.1.2's test image (set up, a tree enrolled, a transfer signed), then writes 0.1.3 over it. The board took the same PIN and showed "Older firmware", and the app's status said damaged. It erased when asked, and the same 24 words recovered it with the member key and owner that erc8499.py gives the seed. It then enrolled a tree and signed a transfer that verifies.
  - **The ESP32 core check** (in QEMU): 90 of 90, among them the ERC's printed seed for its first phrase under `example.org/stateless/v1`, computed on the chip.
  - **The app:** 105 unit tests, and on anvil the five local suites (`keys`, `device-local`, `board`, `walletconnect-board`, `walletconnect`; 25 tests) with anvil 1.9.0 and with 1.8.3. Among them: pairing the ERC's test phrase creates the owner erc8499.py names under the new key types, and a device record marked `erc-8499` or unmarked gets the earlier-keys screen with the link to `4cd616f`.
  - **The screens:** 88, the new one `88-older-firmware.png` (`hardware/board-signer/screens/`).
  - **Not run:** the live runs on Sepolia, and the real board.
- **Published (decided by the user, 2026-11-28),** with firmware 0.1.3. Merged into main as `102d703`, built from it in two clean checkouts in different folders: the same `dist/`, 21 files, 5.1 MB, IPFS hash `bafybeig64qtfsk425yfqmaxogls2bmwfzhpukdehlareacx6spufnaiyla`. The app's 105 unit tests pass in it; the project ID is the only value from the git-ignored `.env` in the build. Pinned on Pinata as a folder, which reported the same hash; its gateway answered after a few tries, then all 43 blocks fetched back from it matched their hashes and gave the same files. The user's `setContenthash` on winterlock.eth's resolver points app.winterlock.eth at it (transaction `0xa76c6ba6cd4957c6300a1edb6bb8f95cb36ab30866626faa592d6adf25f9849c`, block 26,512,088, 55,641 gas). Right after it, `app.winterlock.eth.limo` served that hash, its 21 files equal to the build, and in headless Chromium it loaded the new build's script and offered "Use a board". Its one console error isn't the app's: eth.limo now sends `Clear-Site-Data: "cookies"` with every response (the landing page's too), and Chromium refuses that header on the manifest's request. It clears cookies only; the app keeps its keys in IndexedDB.
- **Firmware 0.1.3 for the user's board:** `winterlock-board-push-0.1.3.bin`, the push-button build with diagnostics on the serial port, as before (410,368 bytes, sha256 `8a9e3ec5709d21565935fe08b546177f92b22ce6473b6bdbc5f5f85f917bb25e`). In QEMU it boots and reports 0.1.3, not set up, without test hooks. Not on the chip yet.

**2026-12-04: leanSphincs-f, a second stateless key type** (D16; `core/src/leansphincs_f.rs`, `core/src/derive.rs`, `core/tests/lsfk_vectors.rs`, `core/examples/f_counts.rs`, `f_fixture.rs`; `signer/tools/lsfk_vectors.py`; `contracts/src/vendor/sphincs-minus/LeanSphincs-FAsm.sol`, `contracts/test/StatelessVerifierF.t.sol`)

The scheme is the leanSphincs-f of SPHINCs- (spec `docs/leanSphincs-f-keccak.md` over `docs/leanSphincs-S-keccak.md`, commit `61b63f1`): 16-byte hashes, one XMSS layer of height 26, FORS with 20 trees of 512 leaves, WOTS+C with 64 chains (w = 4, target sum 122). Against leanSphincs it changes the FORS shape, the target sum and the digest: one call, with seven 9-bit FORS indices in each of its first three 64-bit words and the leaf index in the fourth. P, the one-time keys, the tree, the surrogates, the pruning and the randomizer search are the same, so the core's module uses leanSphincs' leaf and node code.

| | leanSphincs, the first key type | leanSphincs-f, the second |
|---|---|---|
| Key type | `winterlock.eth/leanSPHINCS-keccak/b10` | `winterlock.eth/leanSPHINCS-f-keccak/b13` |
| Signature | 5,684 B | 4,660 B |
| The signature as a contract signature entry for Safe (65 + 32 + signature) | 5,781 B | 4,757 B |
| Kept leaves; what a signer stores | 2^10; the leaves, 16 KiB | 2^13; the 1,024 nodes of level 3, 16 KiB |
| Key generation, permutations | 238,624 | 1,908,762 |
| A signature, mean of 1,000 messages, permutations | 126,477 | 37,269 |
| The least and the most of the 1,000 | 61,675 and 446,030 | 27,649 and 92,512 |
| Of which the randomizer search, expected | 65,536 | 8,192 |
| Verification, permutations | 355 | 290 |
| Verification gas, the verifier's own frame | 52,750–52,896 | 43,929–44,125 |
| Signatures per key | about 210,000, proved | about 31,500, estimated; rated 20,000 upstream |

- **The counts are the core's own** (`cargo run --release --example f_counts --features count 1000`): one key of each type from one seed, the same 1,000 messages.
- **The reference is `lsfk`,** the Rust signer of SPHINCs- (`signers/leansphincs-f-keccak`), not the Python signer, which has no leanSphincs-f. `signer/tools/lsfk_vectors.py` runs it and writes `core/tests/vectors/leansphincs_f.json`:
  - two keys at b = 13 with three signatures each, and three small keys (b = 5, 6, 10);
  - the member and device keys of two phrase seeds under the key type, whose ERC-8499 seeds come from the Python signer's `hbkd`: 13 signatures in all;
  - a check that `lsfk`'s key file (`keygen --tier light`, then `sign-key`) gives the key and the signature of its plain `kat` at b = 13.
- **The core gives `lsfk`'s bytes:** every public key and every signature of that file, and upstream's six known answers (b = 6, 10, 12; `contracts/test/fixtures/leansphincs-f-keccak-kat.json`, copied unchanged). The same holds for a signature made in parts (the randomizer candidates in chunks, the FORS trees in two halves, then `finish`), for a key joined from two ranges of kept nodes, and for every stored level tried (0, 1, 3, b − 1, b).
- **What a signer stores.** The 2^13 leaves would be 128 KiB, so the key stores one level of its kept subtree: level 3, 1,024 nodes, the 16 KiB that the first key type stores as leaves. A signature computes the 8 leaves under the kept node above its own leaf anew (1,863 permutations) and refuses to sign if they don't hash to that node. In memory the key holds levels 3 to 13 (2,047 nodes, 32 KiB), as the first key type holds its whole kept subtree. The other choices, each computed from the measured mean with the expected search:

  | b; stored level | Stored | In memory | Key generation | A signature, expected |
  |---|---|---|---|---|
  | **13; level 3** | 16 KiB | 32 KiB | 1,908,762 | 37,335 |
  | 13; level 0 (the leaves) | 128 KiB | 256 KiB | 1,908,762 | 35,472 |
  | 13; level 4 | 8 KiB | 16 KiB | 1,908,762 | 39,199 |
  | 13; level 3, and only that level in memory (as `lsfk`'s Light tier) | 16 KiB | 16 KiB | 1,908,762 | 38,358 |
  | 10; level 0 (the first key type's shape) | 16 KiB | 32 KiB | 238,624 | 92,816 |

  The level a signer stores changes neither the key nor a signature; b changes the key, so it is in the key type. Upstream gives no signature limit for 2^10 kept leaves.
- **The key type** `winterlock.eth/leanSPHINCS-f-keccak/b13` follows D15's naming. `derive::erc8499::stateless_f_key_seed` and `stateless_f_key` derive it from a phrase root or a device root; the seed differs from the same root's leanSphincs seed. The existing key types and every existing vector are unchanged.
- **WinterlockOwner's message entry** would be 4,811 bytes with this key (its layout adds 54 bytes to the signature; 5,835 today). (Corrected: this line first gave 4,810, 53 and 5,834, from owner v1's layout, which has no device byte.) Measured since: "2026-12-04: owners for leanSphincs-f".
- **The verifier** is SPHINCs-' `src/keccak/LeanSphincs-FAsm.sol` at `61b63f1`, vendored unchanged with a provenance header next to the first one and compiled the same way (via-IR, this repository's solc 0.8.28 and 1,000,000 runs; 3,890 bytes of runtime code). `StatelessVerifierF.t.sol`, 6 tests:
  - upstream's six known answers and four signatures that the core made for inputs outside `lsfk`'s vectors (three keys at b = 13, one of them the key of ERC-8499's first test phrase) verify;
  - another message, another key and one changed bit at each of 30 places of a signature don't;
  - another length and a key word with low bits set revert;
  - the two key types' verifiers refuse each other's signatures.
  - From a calling contract with the verifier warm, a verification costs up to 48,160 gas (leanSphincs: 57,145). Upstream measures 43,479–44,546 in the verifier's own frame with solc 0.8.33 and 200 runs.
- **On Sepolia,** upstream's deployed verifier (`0xd75974064757B7C3C7988AbD38B3D722E0d8011B`) accepts the same four core-made signatures and refuses each with one bit changed (`eth_call`, block 12,270,060).
- **Estimates for the ESP32, made before the chip's run** (measured on 2026-12-07: "2026-12-07: both stateless key types on the chip"). At the rates of the earlier runs (9,464 hashes per second bare; 8,400 to 8,630 permutations per second while signing; 10,241 while making the member key's leaves):
  - a signature takes about 4 to 4.5 s on one core on average, about 3 s at the least and 11 s at the most of the 1,000;
  - a key takes about 3.1 to 3.4 minutes on one core, and about half of that on both;
  - a key from its stored nodes takes 1,050 permutations, about 0.1 s.
  - The first key type on the chip: 15.3 s as the mean of four signatures, 23.3 s for a key on one core.
  - A firmware to measure both key types in one run is in `hardware/esp32-stateless-bench`: key generation, the key from its stored nodes, eight signatures and a verification for each, every result checked against a PC's. It passes in QEMU (2026-12-04) and on the chip (2026-12-07).
- **The first key type's count is 126K, not 142K.** By the same counter its mean over the 1,000 messages is 126,477, and 127,926 with the expected search. The entry of 2026-11-24 gave 142K for it, which is the 2^24 set's count; that line is corrected there.
- **Upstream's document and code agree** wherever a run here could check them: key generation (1,851,418 keccak256 calls, which are 1,908,762 permutations), 290 permutations per verification, 1,050 to load a key from its stored nodes, the signature's offsets, and the mean signing work (38.4K there, with the levels above the stored one hashed again for every signature; 38,358 here counted that way).
- **Checks:** `core/check.sh` on all three targets (native with both keccak backends, WebAssembly under Node, the ESP32's no_std builds), with the new test file's 8 tests on the first two; clippy is clean and the workspace builds. The contracts build and 308 Forge tests pass, the three verifier suites (17 tests) among them. The six integration suites that load Kernel's and Safe's separately built artifacts (`setup.sh`) were not run: the checkout used here had no such build.
- **Not done:** an owner contract, the app, the WebAssembly bindings, the board firmware, the Python signer; a run on the chip; the lifetime estimates, which are upstream's and were not derived again here.

**2026-12-04: owners for leanSphincs-f** (D16; `contracts/src/safe/WinterlockOwner.sol`, `contracts/src/vendor/sphincs-minus/SphincsOwnerAccount.sol`, `contracts/script/DeploySafeOwner.s.sol`; `core/src/stateless.rs`, `core/src/owner.rs`, `core-wasm/src/lib.rs`; tests `contracts/test/WinterlockOwner.t.sol`, `integration/SafeWinterlockOwner.t.sol`, `integration/SafeStandardOwner.t.sol`, `StatelessSignerF.t.sol`, `OwnerFCore.t.sol`, `core/tests/owner_f.rs`, `app/test/f-keys.test.ts`)
- **Decided by the user (2026-12-04):**
  - the order: contracts and WebAssembly first, then the app, then the board firmware;
  - in the app without a board, the standard owner's key is the phrase's leanSphincs-f key. Every device paired from the phrase holds it, recovery from the words gives the same owner, and a lost device means replacing that owner in the Safe;
  - WinterlockOwner takes leanSphincs-f keys too, from one source for both key types, so every leanSphincs owner address moves once. The alternatives put to the user were a second copy of the contract, which would have kept the leanSphincs addresses, and leanSphincs-f with the standard owner only.
- **WinterlockOwner:** the stateless signature's length is a constructor argument next to the stateless verifier (more than 1,024 bytes, less than 2^16). Each key type has its own implementation and factory, under the same salts. Its member key, device keys and trees are all of that key type. The digests, domains (v2) and layouts stay. Its message signature is 4,714 bytes with leanSphincs-f, so 4,811 as a Safe confirmation, under the Transaction Service's 5,000-byte cap; with leanSphincs it stays 5,738 and 5,835.
- **The standard owner:** SPHINCs-' `src/SphincsOwnerAccount.sol` at `61b63f1`, vendored unchanged with a provenance header (MIT; the licence file is the verifier's).
  - `StandardOwnerDeployment` deploys one per leanSphincs-f key through the deterministic deployment proxy. The salt is keccak256("Winterlock.standard-owner.v1"), and the init code is its creation code ‖ abi.encode(P ‖ 0^16, root ‖ 0^16, the leanSphincs-f verifier, 0), so its address depends on the key alone and is the same on every chain.
  - With the frame module zero it only co-signs. Its key signs the hash it is asked about as is: the Safe's transaction hash, or the SafeMessage hash of a message. A Safe confirmation with it is 4,757 bytes.
  - 1,704 bytes of runtime code with this repository's compiler settings; upstream's build of it has 1,462 (solc 0.8.33, via-IR, 200 runs). Vendored code is no longer linted (`[lint] ignore` in foundry.toml), so that it keeps upstream's form.
- **Addresses,** each through the deterministic deployment proxy, the same on every chain, pinned at `b039c1e`:

  | | leanSphincs | leanSphincs-f |
  |---|---|---|
  | Stateless verifier | `0x6Dc4DFBccDe0fbeC30b0a4078aB6f45496Fec254` (unchanged) | `0x12237e669217D01ab3257C641c86DadF5A273102` |
  | Implementation | `0x2761Cc821AB7B69FCe4B19097976577E78D80514` (was `0x114caAB2…3bCdf`) | `0xdD73D630Ec2c943d5A8B4bF4a3EDc939DE793F66` |
  | Factory | `0xb146298CaD008c528d000BC13cF363797058e623` (was `0x90835a46…fA7F`) | `0x4685EDe7A4F5778c58223619fb0A5d52dc302e9a` |

  The shared WOTS verifier stays at `0x272138c7D3b508bd510bE5166fbE2461561e410D`. All five new contracts are deployed on Sepolia (2026-12-05, `DeploySafeOwner.s.sol` with `WINTERLOCK_KEY_TYPE` 0 and 1), with runtime code of 8,182 bytes per implementation, 1,563 per factory and 3,890 for the verifier, and `STATELESS_SIG_LEN` 5,684 and 4,660. Both key types together cost the deployer about 0.00002 Sepolia ETH at 0.0005 gwei. Standard owners are deployed per key, by their first use.
- **What the move means:**
  - Owners made with the earlier implementation keep working on-chain, but the app built from 102d703 and firmware 0.1.3 compute them, and a build from here computes the new ones. So a member's owner from here on is a new owner to add to its Safes.
  - The board's firmware computes its member's owner address itself, so it needs a release with the new addresses. The board's vectors here already have them. Firmware 0.1.4 became that release ("2026-12-05: firmware 0.1.4"), ahead of the leanSphincs-f firmware.
  - The exposure check pins WinterlockOwner's implementation and factory per version. It needs a new pinned version for these owners, for leanSphincs-f owners and for standard owners, and the published checker a new build, which is the user's to approve.
- **The core and its WebAssembly:**
  - `stateless` puts the two key types behind one `Signer`, so the owner's signing (device certificates, revocations, tree certificates, messages) takes a key of either type.
  - `owner` has owner addresses per key type, the standard owner's init code and address, and its creation code. That code is pinned in `core/src/standard_owner_creation.hex`, which `signer/tools/pin_contracts.py` writes with the other pins.
  - `core-wasm` makes leanSphincs-f member and device keys in steps, a node being 8 leaves. It restores them from their 1,024 cached nodes and gives the phrase's leanSphincs-f key seed, the secret an app keeps for a standard owner without keeping the phrase. It also gives raw signatures for the standard owner, message signatures, both owners' addresses, the standard owner's deployment calldata and the leanSphincs-f contracts.
  - The Python signer stays with leanSphincs: its implementation's init code gains the length. The pins and the Solidity vectors now name the last commit that changed what they come from, not HEAD.
- **Gas** (Forge, Prague pricing, Safe v1.5.0, transaction gas; leanSphincs, then leanSphincs-f):
  - a 2-of-3 message check through the fallback handler: 197,602 and 171,483;
  - enrolling a first tree: 251,810 and 210,490; certifyDevice 250,720 and 209,850; revokeDevice 249,440 and 208,510 (each at its EIP-7623 calldata floor);
  - transfers don't change (255,463 and 255,511 for an ETH transfer, 2-of-3), since one-time keys sign them;
  - deploying the implementation costs the same, 1,839,523 (8,182 bytes); the leanSphincs-f verifier 888,240 (3,890 bytes) against 928,746 (4,080).
- **Checks:**
  - Forge: 474 tests pass (391 before), 12 skipped. Every test of `WinterlockOwner.t.sol` and of `SafeWinterlockOwner.t.sol` (on Safe v1.4.1 and v1.5.0) runs again with leanSphincs-f keys.
  - The test signer `test/utils/StatelessSignerF.sol` reproduces upstream's known answers at b = 10 and 12 and a signature the core made at b = 13, byte for byte.
  - The standard owner's 9 tests pass on both releases: transfers, the signatures blob with two contract signatures (static parts first), messages through the fallback handler, a Safe with a leanSphincs-f WinterlockOwner next to it, and its code scanned for CALL, CREATE, SSTORE, LOG and SELFDESTRUCT before its metadata.
  - `OwnerFCore.t.sol` takes the core's addresses and signatures (`core/examples/owner_f_fixture.rs`): the pinned leanSphincs-f contracts and both owners' addresses are the deployment scripts' own, and the owners accept the core's message signature, device certificate and standard-owner signature. The app's bindings reproduce the same bytes (`app/test/f-keys.test.ts`).
  - Also: `core/check.sh` on all three targets, the Python signer's 196 tests, the board's logic tests with its regenerated vectors, and the app's 109 unit tests with its type check.
- **Not done:** the board firmware; the exposure check's new version. The app's flows: "2026-12-05: the standard owner in the app".

**2026-12-05: the standard owner in the app** (D16; `app/src/lib/flows.ts`, `app/src/core/ops.ts`, `app/src/lib/db.ts`, `app/src/screens/member.tsx`, `app/src/screens/safe.tsx`; tests `app/e2e/standard-local.spec.ts`, `app/e2e/standard-live.spec.ts`)

- **Decided by the user:** the standard owner is opt-in, and the member types the phrase again to set it up. Only that device keeps the key. A device paired later from the phrase keeps it too if the standard owner is deployed on an enabled chain. The alternatives were the key on every device from setup on, and an owner kind chosen at setup.
- **What the app does:**
  - The home screen offers "Set up a standard owner". The phrase must give this device's member key; then the app makes the phrase's leanSphincs-f key (about a second in a desktop browser) and keeps its own seed and its 1,024 nodes, not the phrase.
  - The gas account deploys the standard owner through the deterministic deployment proxy, on each enabled chain it can pay for, and otherwise before the owner's first signature there. Any code at its address is that owner's, since the address commits to its init code.
  - In a Safe whose owner is the standard owner, the app proposes, confirms and rejects with that key: a contract signature of 65 + 32 + 4,660 bytes, recorded before it is made, with no device certificate or key tree. The WinterlockOwner stays the default.
  - A Safe with both of a member's owners gets a warning, since the member counts twice toward its threshold; the app signs there with the WinterlockOwner.
  - Dapps' messages stay refused, so the app doesn't yet pack combined message signatures (safe-transaction-service#3154).
- **The owner move in the app:** a device's record is marked `erc-8499/winterlock.eth/owners-2`. A device set up by the build of 102d703 shows the earlier-version screen, which now links to that build (IPFS `bafybeig64qtfsk425yfqmaxogls2bmwfzhpukdehlareacx6spufnaiyla`). A board whose firmware computes the earlier owners is told to update its firmware.
- **Checks:**
  - Local chain (`standard-local.spec.ts`): another member's phrase sets up nothing; the member's own phrase makes the key, and the gas account deploys the owner; a 1-of-1 Safe of the standard owner gets a transfer signed and executed; a Safe with both owners shows the warning; a second browser paired from the phrase keeps the same key. The local chain now deploys the leanSphincs-f verifier, and the fake service refuses a signature over 5,000 bytes, as the real one does.
  - The rest of the local suite passes (`device-local`, `keys`, `board`, `serial`, `walletconnect`, `walletconnect-board`: 25 pass, 1 skipped), as do the app's 109 unit tests and its type check.
  - Live on Sepolia (`standard-live.spec.ts`, throwaway keys, 2026-12-05): the gas account deployed the standard owner `0xD01C858031677e8A2441646F1403985de48e72C9` (2,852,042 gas under Sepolia's Glamsterdam pricing; 1,704 bytes of code). In a 2-of-2 Safe with an ECDSA test key, `0x4C242C29c0052717266bd647836472221819c714`, Safe's service took the standard owner's 4,757-byte entry without an API key. The app executed a transfer it proposed and the ECDSA key confirmed (362,766 gas), then one the ECDSA key proposed and it confirmed (349,080 gas).
- **Not done:** the board (step 3, with its firmware); the exposure check's new version.

**2026-12-05: firmware 0.1.4, the board with the owners of 2026-12-05** (`hardware/board-signer/logic/src/board.rs`; `app/src/lib/board-flows.ts`, `app/src/screens/board.tsx`; tests `hardware/board-signer/logic/tests/flows.rs`, `hardware/board-signer/tools/qemu_update.py --other-owner`, `app/test/board-mismatch.test.ts`)

- **Decided by the user:** the board gets firmware with the new owner addresses before the app built from here is published. The other options were to wait for the leanSphincs-f firmware, which waits for the chip's timings, or to add an app guard that sends such boards to the earlier build.
- **What changed:**
  - The firmware takes its owner address from the core's pins, which 07fd892 moved. A board set up with 0.1.4 gets the owner of the implementation of 2026-12-05 (`0x2761…0514`).
  - A board that 0.1.3 set up has the same member key, but its storage holds the earlier owner, which also seeds its key trees. At unlock, 0.1.4 compares the stored owner with the one it computes, as it already compared the member key. If either differs, the board shows "Older firmware" ("Made by firmware before 0.1.4, for another owner. It signs nothing."), reports damaged storage and refuses requests. It erases when both buttons are held, and the same 24 words then recover it with the new owner. The storage format stays 1.
  - The app also checks that the board's owner matches the one its record holds. If not, it says to forget the board and add it again. That is what a board recovered after "Older firmware" needs, since its member key stays the same. The app's texts name 0.1.4.
- **Checks:**
  - **The board's logic:**
    - A new flow test covers a board that 0.1.3 set up (the same member key, an earlier owner): "Older firmware", the refusal, the erase, and the recovery with the new owner.
    - The other flows, the power cuts and the vectors pass, with and without the test hooks, and clippy is clean.
    - `88-older-firmware.png` and the contact sheet are drawn again.
  - **In QEMU:**
    - `qemu_flows.py` passes on 0.1.4 in 40 s. The release image boots as 0.1.4, without test hooks.
    - `qemu_update.py --other-owner` starts from a 0.1.3 test image (set up, a tree enrolled, a transfer signed; owner `0x160eabA8aadBE8Ccbef6f53aD963eeA547d5a9B2`) and writes 0.1.4 over it. The board took the same PIN and showed "Older firmware". It erased when asked, and the same words recovered the same member key with owner `0x5eD7c78dC50bd79B261DCA0B6a0289954A7e67a5`, the one `erc8499.py` gives the seed. It then enrolled a new tree and signed a transfer that verifies.
    - The firmware's release checks pass (a 366,064-byte image).
  - **The app:**
    - 113 unit tests (4 of them new, for the board's mismatches) and the type check pass.
    - On anvil, the `board`, `device-local`, `keys`, `standard-local`, `walletconnect` and `walletconnect-board` suites pass (26 tests).
    - `serial.spec.ts` passes against the 0.1.4 test image in QEMU.
- **For the user's board:** `winterlock-board-push-0.1.4.bin`, the push-button build with diagnostics on the serial port, as before (409,664 bytes, sha256 `260e4dd03ca412bcb6bb659570f42645f7119b7d1a809aba491ec9437195614e`). In QEMU it boots and reports 0.1.4, blank, without test hooks. Not on the chip yet.
- **The app published (decided by the user, 2026-12-05),** before the chip run, since the chip is at hand only on 7 December:
  - Merged into main as `ace7d84`. Two clean builds in different folders gave the same `dist/` (21 files, 5.1 MB), and the app's 113 unit tests pass in it.
  - Pinned on Pinata as a folder, IPFS hash `bafybeie67kooykw4jwab6fkqpldzkemidkfk52gy47ggyv6fivdxvx6kei`. All 45 blocks fetched back from Pinata matched their hashes and gave the same files.
  - The user's `setContenthash` on winterlock.eth's resolver points app.winterlock.eth at it (transaction `0xa367467101275e2ce89c7394c57292ebf6633ac423a6b775157a4d20862917bd`, block 26,566,184, 55,641 gas). Right after it, `app.winterlock.eth.limo` served that hash, its 21 files equal to the build, and it loaded in headless Chromium.
  - Until the board runs 0.1.4, the app refuses it and says to update its firmware. The build of `102d703` stays reachable as the earlier version.

**2026-12-05: a verifier for the protocol's leanSPHINCS** (`contracts/src/protocol/LeanSphincsProtocolVerifier.sol`, `ProofCheck.sol`; `contracts/tools/leansphincs-protocol/`; test `contracts/test/LeanSphincsProtocolVerifier.t.sol`, fixtures `leansphincs-protocol-verify.json`, `leansphincs-protocol-diff.json`)

- **Why:**
  - EIP-8141's update of 2026-12-05 (EIPs#12714) adds proof frames and a protocol verifier for leanSPHINCS, `LEANSPHINCS_VERIFIER` (address `0x81a3`, provisional), which the `HASCLAIM` opcode asks. A proof frame's data is key (32 bytes) | message (32 bytes) | signature.
  - Its key type is leanVM's leanSPHINCS, which is neither of this repository's two stateless key types.
  - A contract that accepts exactly the same signatures lets an owner use that key type now, before any fork. After the fork, the owner can ask the protocol instead.
- **Decided by the user:** this verifier first, then a Safe owner for this key type (its own entry, later). Testnet only.
- **The scheme** is leanVM's at `f26be5b` (`crates/lean_sphincs`):
  - Keccak-256 truncated to 16 bytes, with SLH-DSA's addresses.
  - WOTS+C with 64 chains of 4 positions, target sum 128 and a 4-byte counter.
  - Three layers of heights 8, 8 and 10.
  - FORS with 24 trees of height 10.
  - A key is PK.seed | PK.root (32 bytes), a signature 7,740 bytes.
  - The parameters are not locked. Another set means another contract.
- **The contract** takes a proof frame's data as raw calldata (7,804 bytes, no selector). It returns the word 1 for a valid signature and reverts on anything else: a signature that doesn't verify and an input of another length alike.
  - So it is also an EIP-8141 contract verifier, for which a claim holds if and only if the call succeeds, whatever it returns. A first version returned 0 for a signature that doesn't verify, which a proof frame would have taken as a valid claim.
  - Its code reads only its calldata, as a proof frame's pure context requires. A test scans the runtime code (1,650 bytes) for the instructions that halt there.
  - A zero message is the zero message here. The protocol reads it as the transaction's signature hash; what a message stands for is the caller's business.
  - `ProofCheck.check(verifier, key, message, proof)` calls any such contract verifier as a proof frame does, and is true only when the call succeeds and returns the word 1 (an address without code succeeds on any input). The library is in its own file, so a contract that uses it isn't compiled via-IR with the verifier.
  - The code is new, not vendored. Its memory layout follows sphincs.art's generated verifiers (`evm/gen.py` at `60e1821`, MIT or Apache-2.0): hash values are words whose first 16 bytes count, and a sibling is copied from calldata to the side the index bit names.
- **Checks:**
  - **leanVM's 26 verify vectors** (`ethlib/verify`, converted by `vectors.py`, each case with its file's sha256 from leanVM's `SHA256SUMS`). Three verify, 19 don't (a bit flipped in each field, a zeroed FORS secret or top sibling, another key, message, PK.seed or PK.root), and four of another length are rejected. The contract returns 1 for the three and reverts on the 23.
  - **Against leanVM's code.** `signer/` signs with leanVM's `sign` and records leanVM's `verify` on each signature and on copies with one bit of the input flipped. The committed set is 2 keys × 4 messages × 8 flips (72 cases).
    - A larger run, not committed: 4 keys × 64 messages × 8 flips (256 signatures, 2,304 cases); each key's first two messages are the zero message and all ones.
    - leanVM verified the 256 signatures and refused the 2,048 flipped copies. The contract agreed on every case.
  - Both fixtures come out byte for byte the same when made again.
  - The whole Forge suite: 482 tests pass, 12 are skipped (the live-network ones), none fail.
- **Gas.** From a calling contract with the verifier warm, a verification's execution costs 95,467 to 95,587 gas for the three valid vectors. Calldata is not included (7,804 bytes).
  - Without via-IR it costs 100.7K. With the FORS levels and the path step as Yul functions it cost 108K, since the optimizer didn't inline them; with loops throughout, 126K.
  - sphincs.art's verifier for the same parameters (`SignerU30`, every chain written out) measures 75,793. Its digest hashes the key, the message and R in another order, so it doesn't check these signatures. This contract keeps the chains in a loop.
- **Not done:** a deployment; a comparison with any client's implementation of `LEANSPHINCS_VERIFIER`. The owner: the next entry.

**2026-12-05: an owner for the protocol's key type, which can switch to the protocol's check** (`contracts/src/protocol/ProtocolKeyOwner.sol`, `ProtocolKeyOwnerFactory.sol`, `IClaimChecker.sol`, `ProofCheck.sol`; `contracts/tools/leansphincs-protocol/owner-fixture.sh`; tests `contracts/test/ProtocolKeyOwner.t.sol`, `integration/SafeProtocolKeyOwner.t.sol`, fixture `leansphincs-protocol-owner.json`)

- **Why:** one key and one address, before EIP-8141's fork and after it.
  - Before the fork, a contract verifier checks the key's signature. After it, the protocol checks the same signature in a proof frame, and the owner only asks whether it did.
  - The owners so far can't take the second step. SphincsOwnerAccount fixes its verifier and frame module at deployment, and WinterlockOwner fixes its key type.
- **Decided by the user (2026-12-05):**
  - **The key names a checker later.** The owner holds neither `HASCLAIM` nor the protocol verifier's address, since both are provisional. A checker deployed after the fork asks `HASCLAIM`, and the key signs once to name it. The contract verifier stays for checks outside a transaction (a login, an order a website checks), which no claim answers.
  - **The key is replaceable.** One update signed by the old key sets a new key, from the same words, at the same address. The promise is "never new words, never a new address", not "never a new key".
- **The owner:**
  - **The signer** is a verifier and a key, as a proof frame's claim names them, plus an optional checker.
    - The first verifier and key are in the proxy's code (factory, CREATE2, the key as the salt), so the address follows from them alone.
    - After the first update, the signer is in the proxy's storage.
  - **`update(verifier, key, checker, signature, newSignature)`** names a checker, replaces the key, or both.
    - The verifier changes with the key, since another parameter set needs another verifier.
    - The current key signs `updateDigest`, which binds the owner, the chain and the number of updates so far, so a signed update counts once. Anyone may send it.
    - Updates take signatures only, never claims. A checker that answers wrongly (if the opcode or the protocol verifier's address changed, say) could approve what the Safe is asked, but not take the owner: the key can still name another checker, or none. A checker should be named only once both are final on that network.
    - A new key or verifier signs the same digest in the same transaction. A pair that can't sign would otherwise leave the owner without a signer, and the Safe without this seat for good.
    - Updates are per chain. A key replaced on one chain still signs on the others, and where the owner isn't deployed yet anyone can deploy it with its first signer. A key replaced because it leaked has to be replaced on every chain, after deploying the owner where it isn't.
  - **EIP-1271, in both forms.** The key signs `messageDigest(hash)`, bound to the owner and the chain. Its domain differs from the update's, so neither signature passes as the other. It signs any hash, as an ECDSA owner does; unlike WinterlockOwner, it doesn't parse what a hash stands for.
  - **Two signature kinds:**
    - `[0x01][proof]` goes through the contract verifier. `ProofCheck` calls it as a proof frame does, on key | digest | proof, and requires success and the word 1.
    - `[0x02]` is a claim: the checker must answer true for exactly (key, digest). Without a checker, no claim counts.
    - The checker gets 50,000 gas. A checker that halts, as `HASCLAIM` might outside a frame transaction, can't take the rest of the transaction's gas.
  - **After the fork,** a Safe transaction would carry a proof frame (`LEANSPHINCS_VERIFIER`, key, `messageDigest(safeTxHash)`, signature) and give the owner the one-byte claim in the Safe's signatures.
- **Checks:**
  - **Eight unit tests:**
    - Deployment: the address, and the factory's checks.
    - Both EIP-1271 forms accept the key's signature. Refused: another hash, a flipped bit, a byte more or less, other kinds, a signature of the bare hash, another owner with the same signer, another chain, and the implementation.
    - A claim without a checker is refused.
    - Naming a checker: claims count for exactly the key and digest the checker vouches for. The update can't be sent twice, and the signature path stays. A claim doesn't authorize an update, even one the checker vouches for. A halting checker costs 63,422 gas in the owner's frame.
    - Replacing the key: refused without the new key's signature, and with a verifier the new key can't sign through. After it, the old key neither signs nor updates, the new one signs, and the address stays.
    - What an update must carry.
  - **Eight Safe tests,** on v1.4.1 and v1.5.0, with a 1-of-1 Safe of the owner:
    - A transfer signed through the contract verifier, which is refused at the next nonce.
    - The same transfer as a claim, after the key named a mock checker; without the claim it is refused.
    - The same with the Sepolia trial's checker (next entry): the claim counts once the same call has proved the signature, and a proof one bit off is refused.
    - An app's message through the fallback handler.
  - **Signatures** come from leanVM's signer: 14 of them, by 2 keys, written by `owner-fixture.sh`.
  - **The whole Forge suite:** 497 tests pass, 12 are skipped (the live-network ones), none fail. Lint is clean on the new files.
- **Gas:**
  - `isValidSignature` with a signature: 107,391 in the owner's frame, the verifier's 95.5K among it.
  - A Safe transfer signed that way, as a transaction: 351,273 (v1.5.0) and 352,776 (v1.4.1), with base gas and the 7.9 KB of calldata included.
  - The same transfer with a claim: 116,621 and 118,065. That leaves out the proof frame, which after the fork adds the signature's 7,740 bytes and the protocol verifier's 13,200 gas.
- **A review** by a separate agent of the verifier, `ProofCheck`, the owner and the factory found no bug.
  - It traced every hash of the verifier against leanVM, and against EthLib `f0e41b6`, which EIP-8141 pins: the two agree, and EthLib's 26 verify vectors are byte for byte leanVM's.
  - The updates' two rules above come from its design points.
  - Two more design points, for after the fork:
    - The contract verifier in a proof frame costs about 95.5K plus 2,600 for the cold access. With a VERIFY frame next to it, that is above the public mempool's `MAX_VERIFY_GAS` (100K).
    - The owner always reads its storage. A Safe that checked its owners in a VERIFY frame would break the public mempool's storage rule; `execTransaction` in a SENDER frame doesn't.
- **Not tried:** the protocol half.
  - No network runs EIP-8141's proof frames yet; Daisugi runs the older format.
  - What `HASCLAIM` does outside a frame transaction is unspecified.
  - The tests' checker is a mock.
- **Not done:**
  - The app and the board: the key from the words, which waits for locked parameters.
  - The owner as an EIP-8141 sender.
  - The deployment on Sepolia: the next entry.

**2026-12-06: the protocol key owner, live on Sepolia** (`contracts/bench/protocol/trial.py`, `TransientClaimChecker.sol`; signer `tagged` mode)

- **What ran:** a 1-of-1 Safe v1.4.1 (SafeL2) whose owner is a `ProtocolKeyOwner`, with two leanVM leanSPHINCS keys. Every step passed:
  - A transfer signed by key 0 through the contract verifier executed. Its signatures were refused at the next nonce (GS024).
  - The Safe accepted an app's message through its fallback handler (`0x1626ba7e`) and refused another message, both by `eth_call`.
  - Key 0 named the trial's checker.
  - A transfer with the one-byte claim was refused on its own. It executed when the checker proved key 0's signature first, in the same transaction.
  - Keys 0 and 1 signed one update, and key 1 replaced key 0. The owner kept its address and its place in the Safe.
  - After that, key 0's signature was refused and key 1's transfer executed. The Safe is at nonce 3.
- **The trial's checker,** `TransientClaimChecker`, stands in for the one a key names after the fork.
  - `prove` checks the key's signature through the contract verifier. The claim then holds for the rest of the transaction, in transient storage, as a proof frame's claim holds until the transaction ends.
  - `proveAndCall` proves and then calls the Safe, in place of the frames that follow the proof frame.
  - Unlike the tests' mock, nobody can set its answers, so naming it on a public network is safe.
- **Keys:** owner key i comes from the secret `PROTOCOL_KEY_TAG` in `bench/bundlers/.env` (git-ignored), through leanVM's signer in `tagged` mode. The fixture's keys come from public labels, so anyone could sign with them.
- **Addresses** (Sepolia; the shared contracts by CREATE2 through the deterministic deployment proxy, salts `Winterlock.protocol-trial.<name>.v1`):
  - Contract verifier `0xae98E4Dd5d1aDad296F4c8eE77Bd9cd53BD48BB6`
  - Owner implementation `0xB7902e67b13A1E359DB79D1B61E3C228EeBB15dC`, factory `0x25BFbD0564A7b687Ac3508F3A4b50cb9536cebD4`
  - Trial checker `0xfA43036671a071652AE5a26A1BF246Ef763b05f9`
  - Owner `0xef7771e890617ccf50Ff7FF8E01F69666Be4439E`, Safe `0xE47655A6F06bDF1E9D3ab09e7ec39329078ac529`
- **Gas on Sepolia,** which runs Glamsterdam:

  | Transaction | Gas | Calldata |
  |---|---:|---:|
  | Verifier, deployed (1,661 bytes of code) | 2,774,553 | |
  | Implementation (3,556 bytes) | 5,707,316 | |
  | Factory | 1,945,212 | |
  | Trial checker | 1,917,326 | |
  | The owner (a clone) | 369,198 | |
  | The Safe | 1,260,461 | |
  | Transfer, signed by key 0 (`0x5099…8241`) | 541,592 | 8,228 bytes |
  | Naming the checker (`0x16a2…a601`) | 580,789 | 7,972 bytes |
  | Transfer with the claim, through `proveAndCall` (`0xbbba…9ba3`) | 560,024 | 8,516 bytes |
  | Replacing the key, two signatures (`0xc9b3…ad80`) | 1,020,824 | 15,716 bytes |
  | Transfer, signed by key 1 (`0xa53f…dc7a`) | 541,592 | 8,228 bytes |

  - The three transfers and the replacement each paid exactly 15,000 plus 64 per calldata byte. That is Glamsterdam's calldata floor (EIP-7976), so their execution doesn't show. Under today's mainnet rules Forge measures the signed transfer at 352,776.
  - Naming the checker is above its floor (525,208) because it writes the owner's first storage, which Glamsterdam's state pricing charges more for.
  - The trial paid 0.0000174 ETH in gas, at about 0.001 gwei. The deployer has 0.0361 ETH left.
- **Not tried:**
  - A real checker and proof frames: no network runs them yet.
  - Safe's Transaction Service and app: the trial sends `execTransaction` itself. The Safe can be viewed read-only in app.safe.global.
  - The app and the board.

**2026-12-06: Safe and Kernel after a freeze, and a page about it** (`contracts/test/integration/SafeWinterlockOwner.t.sol` and `KernelWinterlock.t.sol`, sections "the freeze"; `freeze/index.html`)

- **The question:** what happens to Safes if a hard fork refuses secp256k1 signatures and removes `ecRecover`, as the draft EIP-8425 (27 September 2026) proposes. After the fork, a call to address 1 succeeds and returns no data. The tests mock exactly that (`vm.mockCall(address(1), "", "")`) on Safe v1.4.1 and v1.5.0, with both of Winterlock's key types.
- **What the Safe tests show:**
  - A 2-of-3 Safe with key owners executes before the freeze and reverts with GS026 after it, whichever two owners sign. One approved hash plus an ECDSA signature is still refused. Two approved hashes (`approveHash` from the owners' addresses, which need no `ecRecover`) execute: the Safe comes back once enough owners have recovered their own addresses.
  - A 2-of-3 Safe with Winterlock owners executes after the freeze as before.
  - A 2-of-3 Safe with two key owners and one Winterlock owner is refused with the Winterlock owner plus an ECDSA signature, and executes with the Winterlock owner plus one approved hash. It is locked until one key owner recovers, unless the hash-based owners alone meet the threshold.
- **What the Kernel tests show** (Kernel v3.3, EntryPoint v0.7):
  - An account whose root validator is Kernel's ECDSA validator executes an operation before the freeze. After it, Solady's `recover` reverts on the empty answer and the EntryPoint refuses the next operation ("AA23 reverted", `InvalidSignature`).
  - The same validator is also the account's root hook, which lets the owner's own address call `execute` directly. That call executes after the freeze, so the account comes back once its owner recovers that address. A stranger's call is refused.
  - An account with Winterlock as its root validator executes after the freeze as before.
- **Passkey accounts, from their code and the draft:** Coinbase Smart Wallet stores a passkey owner's public key, and Safe's passkey signer is created with it, so the key is known from setup. EIP-8425 keeps the P-256 precompile, and Coinbase's WebAuthn library falls back to checking P-256 in contract code, which removing a precompile doesn't touch. Seed recovery doesn't apply to passkeys. Not tested here.
- **Not tried:** who sends the transaction after the freeze. Only accounts on a new kind of key can, and the tests send from a plain address (and bundle from one). Modules, which can move an account's funds without its owners, are left out.
- **The page:** `freeze/` on winterlock.eth walks six kinds of account (two key accounts, a passkey account, three kinds of Safe or smart account) through four steps: the first thefts, the chain running on, the freeze, the queue of recovery proofs. It is a scenario, not a plan. It cites Vitalik Buterin's 2024 post on a quantum-emergency hard fork, EIP-8425 as of 6 December 2026, the DAO fork, these tests, and its own arithmetic: at 60 million gas a block and EIP-8425's floor of 14,269,590 gas for a recovery transaction, four recoveries fit a block, about 28,800 a day. Its marks are the exposure check's signal lights, and its wording follows the check's rules (`exposure/DESIGN.md`).

**2026-12-06: the combined owner** (`contracts/src/safe/CombinedOwner.sol`, `ICombinedOwner.sol`, `CombinedOwnerFactory.sol`, `contracts/src/protocol/StatelessVerifierAdapter.sol`; design `docs/notes/combined-owner.md`; tests `contracts/test/CombinedOwner.t.sol`, `integration/SafeCombinedOwner.t.sol`, `utils/CombinedOwnerHarness.sol`; trial `contracts/bench/combined/`)

- **Why:** a member's owner should keep its address and its place in the Safe when the key type's parameters change, with the phrase offline and everyday signing on devices.
  - `ProtocolKeyOwner` can replace its key at the same address, but it has no devices and no one-time keys.
  - `WinterlockOwner` v2 has both, but its key type is fixed in its implementation and its key in its address.
- **Decided by the user (2026-12-06):** build one owner with a replaceable main key and one-time device keys under it. Contracts first, then a Sepolia trial; the app, the board and the exposure check after that.
- **The owner** (details and the reasons in the design note):
  - **The main key** is a verifier and a key, plus an optional checker, as in `ProtocolKeyOwner`. It is device 0.
    - The first main key is in the proxy's code, so the address follows from it and its verifier.
    - `update(verifier, key, checker, reset, signature, newSignature)`: the current main key signs, and a new key or verifier signs the same digest.
    - With `reset` false (new parameters, or naming a checker), the devices and all trees stay. With `reset` true (a leak), the main key's generation grows by one and every device is revoked, so everything the old key certified ends.
  - **Devices** as in v2, except that each device's certificate names its verifier, which the owner stores with the device. Certificates and revocations also bind the main key's generation, so a reset ends those signed and not yet sent, even when it keeps the key (a gap found in review).
  - **One-time keys:** v2's code unchanged (trees per Safe and device, the nonce binding, the shared WOTS verifier). `WotsVerifier` is unchanged.
  - **Every key is called the way EIP-8141 calls a contract verifier** (`ProofCheck`). A verifier with SPHINCs-' interface, such as leanSphincs-f's, is reached through `StatelessVerifierAdapter`.
  - **Claims:** once a checker is named, a claim stands in for the main key's signature everywhere except updates. Device keys' claims never count. What a wrong checker certified outlasts it; the remedy is a reset.
- **Code size:** `CombinedOwner.sol` alone is compiled with 200 optimizer runs (8,747 bytes; a transfer costs about 185 gas more).
  - At 1,000,000 runs it was 10,302 bytes, and its deployment on Sepolia used 16,152,631 gas of the 16,777,216 cap (EIP-7825), nearly all for its new state (EIP-8037).
  - The factory and the tests import `ICombinedOwner`, and the tests deploy the owner from its artifact, so the 200-run setting stays with the one file and the tests run the deployed bytecode.
  - The bytecode fixes every member's address; to be confirmed by the user before the app adopts the owner. Confirmed by the user on 2026-12-06.
- **Tests:**
  - 10 unit tests, among them the adapter, devices with their verifiers, keep and reset (with a certificate and a revocation signed before a same-key reset and refused after it), the update's signatures (a device key can't update, the digest binds `reset` and the count), and claims.
  - 6 Safe tests each on v1.4.1 and v1.5.0: one-time keys of the main key and of a device; the move from leanSphincs-f to the protocol key type with keep and with reset; an app's message; transfers after the freeze.
  - The protocol key's signatures come from the same fixture as `ProtocolKeyOwner`'s; `owner-fixture.sh` now also runs these tests. The whole suite passes (535 tests).
- **Gas** (each call a transaction of its own): Forge under today's mainnet rules (Prague and Osaka give the same; 1-of-1 Safe v1.4.1, trees of height 4), and Sepolia under Glamsterdam's (trial below; trees of height 10, transfers to an existing address):

  | Transaction | Forge gas | Sepolia gas | Calldata (bytes, Forge / Sepolia) |
  |---|---:|---:|---:|
  | Transfer, one-time key of the main key | 155,018 | 187,993 | 2,116 / 2,244 |
  | Transfer, one-time key of a device | 155,110 | 188,063 | 2,116 / 2,244 |
  | Transfer, v2 member key's tree, for comparison | 152,729 | | 2,116 |
  | Enrol the main key's tree, leanSphincs-f | 210,760 | 328,600 | 4,900 |
  | Certify a device, leanSphincs-f | 210,650 | 374,482 | 4,868 |
  | Update, leanSphincs-f to the protocol key, keep (two signatures) | 519,940 | 826,264 | 12,676 |
  | Enrol the main key's tree, protocol key | 333,430 | 525,208 | 7,972 |
  | Update, reset with the same key (one signature) | 334,440 | 527,256 | 8,004 |
  | Update, reset to another protocol key (two signatures) | 642,370 | 1,022,872 | 15,748 |

  - A transfer costs about 2,300 gas more than v2's member-key transfer: one cold storage read (the main key's generation, or the device's state) and the build for size.
  - The adapter costs nothing measurable: a leanSphincs-f verification sent as a transaction used 209,180 gas through it and 210,510 directly, since the raw encoding saves more calldata than the extra call costs.

- **On Sepolia (2026-12-06):** a 1-of-1 SafeL2 v1.4.1, `0x2C329ABA3982b5F717e99b29990cbB30304d52a1`, whose owner `0xF0d7eDA301c266c7AC3BCd570305D3B39104EB0e` started with a leanSphincs-f main key. Every step passed:
  - transfers by the main key's tree and by a device's (the board's), a replayed signature refused, and an app's message signed by the device key (`isValidSignature` through the Safe);
  - the main key moved to leanVM's leanSPHINCS (protocol key 0) with keep; both trees made before it then signed transfers;
  - a reset with the same key: both trees refused, and a device certificate the key signed before the reset refused after it; a new tree of the new generation signed;
  - the leak case, a reset to protocol key 1 that both keys signed: the previous tree refused, a tree of key 1 signed.
  - Contracts: the implementation `0x85c416d75C20258Eb33450417AA54c81E86C74cC` (13,757,348 gas to deploy), the factory `0x5625B9e35a443A6c4D9c39c42E8b7A3105128d53`, the adapter for the leanSphincs-f verifier `0xDba932c1D13f052770414C47D6d6c35a2348529f`, and the protocol trial's verifier `0xae98E4Dd5d1aDad296F4c8eE77Bd9cd53BD48BB6`.
  - An earlier run the same day, before the review, used the 1,000,000-run build (implementation `0x587f9276EF104801d2C8c33f7229C264195D626c`, Safe `0x914Ac626F16255165949E4B386116B06B9d3ED8B`); its owner certifies devices with the old digest and is superseded.
  - Gas paid for the run: 0.0000014 ETH, at Sepolia's gas prices that day.
- **Trial tooling:** `bench/combined/rawtx.py` signs the trial's transactions in-process and sends them raw. `bench/safe/live.py` passes the deployer's key and the RPC URL to `cast` as arguments, which other users of the host can read in the process list.

**2026-12-06: the combined owner in the app and the board** (`core/src/combined.rs`, `core/src/derive.rs`, `core-wasm/src/lib.rs`; `app/src/lib/flows.ts`, `board-flows.ts`, `chain.ts`, `db.ts`, `app/src/core/ops.ts`, `app/src/board/client.ts`; `hardware/board-signer/logic/src/keys.rs`, `board.rs`; `signer/winterlock_signer/combined.py`, `hardware/board-signer/tools/lsfk.py`; tests `core/tests/combined.rs`, `contracts/test/CombinedCore.t.sol`, `app/test/combined.test.ts`, `signer/tests/test_combined.py`, `hardware/board-signer/logic/tests/flows.rs`, `vectors.rs`; branch `combined-app`)

- **Decided by the user (2026-12-06):**
  - the app and the board move from WinterlockOwner v2 to the combined owner, inside v2's flow: the phrase's key is the main key (device 0, the "member key" on screen), devices 1 to 3 hold device keys, one-time keys as before;
  - no screens of the main key's own; the update's screens wait until the protocol's parameters are fixed, or for a leak;
  - the opt-in standard owner (`SphincsOwnerAccount`) leaves the core, the WebAssembly and the app; its vendored contract stays in `contracts/`;
  - the 200-run build of `CombinedOwner.sol`, whose bytecode fixes the members' addresses.
- **The key type** (the user asked to publish the app with it on 2026-12-07): the phrase's key and the device keys are leanSphincs-f, not leanSphincs (D16 left this open until a measurement on the board). My reasons:
  - the Sepolia trial ran on it, and its adapter is deployed;
  - it verifies for less (D16: 44k gas against 53k);
  - an app's message fits Safe's Transaction Service: the entry is 4,812 bytes (65 + 32 + 4,715), under its 5,000-byte limit.
  - What it costs: its signature limit is an estimate (20,000 per key, against leanSphincs' proved 210,000; D16), and the board makes its key from eight times the leaves (186.6 s on one core, measured on 2026-12-07; about half of that on the board's two cores, at setup and at recovery).
  - Keeping leanSphincs instead needs an adapter for its verifier, and its message entry stays over the service's limit (D14).
- **What changed:**
  - **The core:** `combined.rs` has the owner's pinned addresses (the adapter, the implementation, the factory), the proxy's code and address, the digests, the signature layouts and the signing, and `key_signature_valid`. `erc8499::tree_secret_seed_in` takes the tree place's digest under the combined owner's domain as the tree's context.
  - **The WebAssembly:** keys are leanSphincs-f; the owner, certificates, revocations, trees and messages are the combined owner's. v2's and the standard owner's functions are gone from it.
  - **The app:** the gas account deploys the owner through the factory with the adapter and the phrase's key. Device certificates and revocations name the main key's generation, which the app reads from the owner first. A device's record is marked `erc-8499/winterlock.eth/owners-3`; a device of the build before (`ace7d84`) shows the earlier-version screen, which links to that build. The app refuses a board whose recorded owner isn't the combined owner of its member key.
  - **The board, firmware 0.1.5:** the member key is leanSphincs-f, made on both cores; its 1,024 nodes of level 3 are kept in flash (16 KiB, as the leaves were, so the storage format stays 1). The owner address, tree seeds and the certificate's digest are the combined owner's, and a certificate is 0x01 ‖ the signature (4,661 bytes). A board set up by 0.1.4 or older shows "Older firmware" ("Made by firmware before 0.1.5, for another owner. It signs nothing.") and recovers from its words with the new key and owner.
  - **The Python side:** `combined.py` (the pinned addresses, the owner, a tree's place and seed, the certificate digest), an implementation of its own for the board's tools. The Python signer has no leanSphincs-f, so the tools use `lsfk`, the reference the core's leanSphincs-f is checked against (`hardware/board-signer/tools/lsfk.py`). The command-line signer stays on owner v2.
  - `frame_vectors.py` ran no more since 5cd594e (its stand-in didn't answer `trees()`' new retry); fixed.
- **Checks:**
  - **The core:** 6 tests against the Sepolia trial's vectors. Its fixture (a device certificate and revocation, a device's tree certificate, a transfer by one of its keys, an app's message) is accepted by the contracts at the pinned addresses (`CombinedCore.t.sol`).
  - **Python:** the addresses, an owner and a tree seed agree with the core's (`test_combined.py`); the signer's 200 tests.
  - **The board's logic:** flows, power cuts and units, with and without the test hooks; the board's outputs byte for byte against the Python signer and `lsfk` (`board_flows.json`); clippy.
  - **The firmware:** the release checks (the release image is 367,008 bytes). In QEMU: `qemu_flows.py` (60 s; heap peak 109,684 of 180,224 bytes), `qemu_update.py --other-keys` from a 0.1.4 test image built from main (43 s), and `anvil_e2e.py`: the factory deploys the owner at the address the board computed, the board's certificate enrols (210,700 gas), and a transfer and a nested approval execute.
  - **The app:** 110 unit tests and the type check. On anvil: `device-local`, `keys`, `bench`, `board`, `walletconnect` and `walletconnect-board` (25), and `serial.spec.ts` against the 0.1.5 test image in QEMU.
- **Live on Sepolia** (`live.spec.ts`, 15 steps, throwaway keys, 2026-12-06): member A's combined owner `0x503322a270a3f146aae1544Fa4C8e98426cDae26`, created by the factory's `deploy` from the app's gas account (369,233 gas), in a 2-of-3 SafeL2 v1.4.1 `0xa6bC1F791b63ca41E91A382ca5389B5bc6Dd90C2` with an owner v2 member (the Python signer) and an ECDSA test key.
  - Device certificates (374,482 gas), enrolments (328,600), transfers proposed and confirmed through Safe's service and executed (about 310,300 gas each).
  - A revocation while the revoked device's confirmation was pending (322,456 gas): its confirmation stopped counting (`isValidSignature` 0x1626ba7e before, 0xffffffff after), and the other device confirmed again and executed.
  - The copied browser refused once the original had signed again; the revoked device was paired again at generation 2 (326,552 gas).
  - The run spent 0.0025 ETH, the value it moved included.
- **The app published (decided by the user, 2026-12-07),** after the chip's run of both key types and with firmware 0.1.5 on the user's board:
  - Merged into main as `2826e6a`. Two clean builds in different folders gave the same `dist/` (21 files), and the app's 110 unit tests pass in it.
  - Pinned on Pinata as a folder, IPFS hash `bafybeietxefhe4a6sjejped3se7fg5ig7huace3sjgtkyyz4ibfp2b4c5q`. All 43 blocks fetched back from Pinata matched their hashes and gave the same files.
  - The user's `setContenthash` on winterlock.eth's resolver points app.winterlock.eth at it (transaction `0x2d642f52158f0d257d3ce808c401ce03a86b8a4af57e3bd3eccc7840990a752f`, block 26,577,827, 55,641 gas). Right after it, `app.winterlock.eth.limo` served that hash, its 21 files equal to the build, and it loaded in headless Chromium.
  - Devices that the build of `ace7d84` set up show the earlier-version screen with a link to that build. A board on 0.1.4 or older shows "Older firmware" and recovers from its words on 0.1.5.
- **Not done:**
  - the chip: 0.1.5's own times on both cores (the bench measured one core on 2026-12-07);
  - v2's and the standard owner's code in the core, which the command-line signer's vectors and `esp32-core-check` still use;
  - the exposure check: it knows the combined owner since 2026-12-07 (`exposure/src/lib/combined.ts`): hash-based when its main key and every active device key name the leanSphincs-f adapter and it names no checker, "can't tell" otherwise;
  - the update's screens (above).

**2026-12-07: both stateless key types on the chip** (`hardware/esp32-stateless-bench`, `runs/2026-12-07-esp32-v1.0.log`)

- **The run:** the user's ESP32-D0WDQ6, silicon revision v1.0, 240 MHz measured, one core, tiny-keccak's Keccak-f. Every check passes: the chip gives the PC's keys, signatures and permutation counts for both key types. The run took 326 s.

  | | leanSphincs-f, b = 13 | leanSphincs, b = 10 |
  |---|---|---|
  | Key generation | 186.6 s | 23.3 s |
  | The key from what is stored | 104 ms | 105 ms |
  | Eight signatures: mean | 3.9 s | 10.2 s |
  | slowest | 5.2 s | 15.9 s |
  | At the signing rate, the mean count of 1,000 messages | 3.7 s | 12.4 s |
  | Verification | 29 ms | 36 ms |

- **The estimates of 2026-12-04 held for leanSphincs-f:** 3.1 minutes for a key (estimated 3.1 to 3.4) and 3.7 s for a signature at the mean count (estimated 4 to 4.5 s).
- **The core's signer runs at 10,138 to 10,160 permutations per second,** faster than the rates the estimates used (8,400 to 8,630, leanVM's signer on 2026-11-24). leanSphincs' key took 23.3 s, as in the core check.
- **Firmware 0.1.5** makes its leanSphincs-f key on both cores: about half of 186.6 s, as its progress note says (about 1.5 min). Not timed here.
- **Not measured:** 0.1.5's own times on both cores; a second chip.

**2026-12-07: the combined owner on WotsVerifierD6** (`contracts/src/WotsVerifierD6.sol`, `contracts/src/safe/CombinedOwner.sol`, `contracts/script/DeployCombinedOwner.s.sol`; `core/src/combined.rs`, `core-wasm/src/lib.rs`; `signer/winterlock_signer/combined.py`; `app/src/lib/db.ts`, `board-flows.ts`, `app/src/screens/onboarding.tsx`; `hardware/board-signer/logic/src/board.rs`, `keys.rs`; `exposure/src/lib/combined.ts`; tests `contracts/test/WotsVerifierD6.t.sol`, `CombinedOwner.t.sol`, `CombinedCore.t.sol`, `core/tests/combined.rs`, `hardware/board-signer/logic/tests/flows.rs`, `exposure/test/combined.test.ts`; branch `combined-d6`)

- **Decided by the user (2026-12-07):** the combined owner checks its one-time keys with WotsVerifierD6, a verifier for parameter set D6 only, written so that its bytecode could be proved to match a Lean specification of the scheme (branch `formal-wots`, `formal/wots`). The owner's other code doesn't change.
- **WotsVerifierD6** (from `formal-wots` at `fe13aa8`, unchanged; 1,010 bytes of runtime code, sha256 `337db526f43616a0a2dd50a1dade18abb7c26f94270e88aec08cb0c27489280c` with the repository's compiler settings):
  - It answers `computeRoot(params, seed, keyIndex, message, signature ‖ path)` as SharedWotsVerifier does, from its fallback, for D6 (`0x1af00000418`: n = 24 bytes, w = 16, keccak256, target sum 431). It reverts for any other set, and doesn't read bits 24 to 31 of `params`.
  - It has no calls and four loops. It is a plain contract, deployed once per chain through the deterministic deployment proxy with the salt `keccak256("Winterlock.wots-verifier-d6.v1")`.
- **The owner:** the implementation takes D6 only (`PARAMS_D6`; another set would make every one-time signature invalid) and is built with WotsVerifierD6. Its creation code changed, so the implementation, the factory and every member's owner address moved. The adapter and the leanSphincs-f verifier stay.
- **Tests:**
  - `WotsVerifierD6.t.sol` (11 tests, fuzzed): both verifiers on the same calls, either both reverting or both returning the same root. It covers real D6 signatures with paths up to 40 levels, every key of a full tree of height 4, tampered signatures and paths, a target-sum miss, malformed lengths, set bits 24 to 31, other parameter sets, other calldata and a call with value.
  - The implementation refuses other sets: 32-byte hashes, SHA-256, a checksum, and D6 with bit 24 set.
  - The whole forge suite passes.
- **Gas:** WotsVerifierD6 costs about 870 gas less than SharedWotsVerifier at path 3, and about 1,600 less at path 40 (each warm, real signature). A random dummy signature costs about 2,000 more than a real one, so an estimate made with one covers the real signature.

  | Path length | WotsVerifierD6 | SharedWotsVerifier | A dummy, WotsVerifierD6 |
  |---:|---:|---:|---:|
  | 3 | 55,215 | 56,083 | 57,231 |
  | 20 | 59,999 | 61,189 | 62,015 |
  | 40 | 65,630 | 67,201 | 67,647 |

- **In a Safe** (Forge, a 1-of-1 Safe v1.4.1, as in "2026-12-06: the combined owner"): a transfer by a one-time key of the main key costs 154,132 gas (155,018 before), by a device's 154,224 (155,110). That is 1,403 gas over v2's member-key transfer (152,729), where it was 2,289. Enrolments, certificates and updates don't call the WOTS verifier, and cost the same.
- **On Sepolia (2026-12-07):** WotsVerifierD6 `0x23D0171DBC4384F61Ac31e66D53c107D494580D5` (its code there has the build's sha256), the implementation `0x60F7EB18d4472D51A4B2B5849c57c98868E689aC` (13,752,582 gas), the factory `0xa0c4090e3e9aC466F3BFE57C74173691C67c9EEc` (2,865,256), and the owner of the trial's main key `0x660a98F4aCC6000f02d3F4B225EbB7aDf2bC0198` (369,233). The core's tests take their digests, the tree seed and the proxy's code from that owner.
- **Live on Sepolia** (`live.spec.ts`, 15 steps, throwaway keys): member A's owner `0xd2EEEd9b8BBBBe948d0164FEE17044232002Bea9`, on the D6 implementation. It sits in a 2-of-3 SafeL2 v1.4.1, `0x94aB28B59fb9A1f9b3Bdc4E78D834f212BEc955B`, with an owner v2 member (the Python signer) and an ECDSA test key.
  - Every step passed, at the gas of 2026-12-06: the owner 369,233, device certificates about 374,350, enrolments 328,600. A revocation cost 322,456, and a2's confirmation read 0x1626ba7e before it and 0xffffffff after. Pairing again at generation 2 cost 326,552.
  - Transfers cost 312,197 to 312,253 gas, about 1,900 more than on 2026-12-06 (about 310,300). Most likely this is because the Safe's other signer is an owner v2, whose one-time keys the shared WOTS verifier checks: each execution now calls two verifier contracts cold, where before it called one twice. In a Safe whose hash-based members are all combined owners, the saving above applies.
  - The run spent 0.0025 ETH, the value it moved included. The funding account first got 0.005 Sepolia ETH from the deployer (`0xc0893c1d2fabc596cc626d0dd5bf5c5bdb77811e08be2bd58aac939e046e1e04`).
  - **A first run** (Safe `0xCaa10f6967b8937bC3a422bFdA80F1aE3560b2fD`, owner `0x6F296c8920f84Dd75cF3a09c2d2397Cc8e1671c7`) passed 14 of the 15 steps. In the last one, a2 was certified again at generation 2 and then read from a node a block behind, which still had the revoked key. So the screen said "replaced" and told the member to forget the device and pair again, which would have spent another generation. The chain had the device active, and a2's profile showed "active" when it was opened again.
  - **Fixed:** the device's state is now read with `readFresh`, as the Safe and tree views are, so it never comes from a block older than one that mined this app's transaction. The second run's step 3 failed once at first, with "Transaction creation failed." 0.8 s after the script funded the gas account (most likely the same lag, for the balance). Resumed, it passed.
- **What moved with it:**
  - the core's pins (`combined::WOTS_VERIFIER_D6`, `IMPLEMENTATION`, `FACTORY`), the forge fixture, the Python signer, the WebAssembly's pinned contracts and the app's local chain;
  - **the app:** its key store is marked `owners-4`. A device that the build of 2826e6a set up shows the earlier-version screen, with a link to that build; the phrase gives it the same member key with a new owner. The app needs firmware 0.1.6.
  - **firmware 0.1.6:** the same member key, with the new owner. A board set up by 0.1.5 shows "Older firmware" once its PIN is in, and gets the new owner when it is erased and recovered from its 24 words. Safes that the earlier owner joined need the new one added.
  - **the exposure check** knows both builds: an owner of either is judged the same way, and the evidence names its build.
- **Checks:**
  - **Contracts:** the whole forge suite passes.
  - **Core, Python and vectors:** the core's tests (the Sepolia owner's answers above); the Python signer's pins against the fixture; the core's vectors (only their pinned commit moved); the board's known answers regenerated with `lsfk` at 61b63f1.
  - **The board's logic:** flows (the earlier-owner test now uses 0.1.5's real owner), power cuts, vectors.
  - **In QEMU** (Espressif 9.2.2): `qemu_flows.py` on the 0.1.6 images (47 s), and `qemu_update.py --other-owner`, new, from a 0.1.5 test image built from `c5bd48b` (38 s): "Older firmware", erased, recovered with the same member key and the new owner, then a new tree and a transfer. Also `anvil_e2e.py`: the factory deploys the owner at the address the board computed, the board's certificate enrols (210,760 gas), and a transfer and a nested approval execute.
  - **The app:** 110 unit tests and the type check; 27 e2e tests on anvil, `serial.spec.ts` against the 0.1.6 test image among them.
  - **The exposure check:** 212 offline tests, and its live test reads one owner of each build: `0x5033…ae26` (first build) and `0xd2EE…Bea9` (D6), both hash-based, both Safes protected.
- **Not done:**
  - the merge, and publishing the app and the check;
  - the user's board, set up on 0.1.5: it needs 0.1.6, then an erase and a recovery from its words, and its Safes need the new owner added;
  - the app's first transaction right after its gas account is funded can meet the same lag. The message it shows, viem's "Transaction creation failed.", doesn't say so;
  - the proof covers WotsVerifierD6's bytecode, not the owner.

**2026-12-07: WotsVerifierD6 v3 under the combined owner** (`contracts/src/WotsVerifierD6.sol`, `contracts/script/DeployCombinedOwner.s.sol`; `core/src/combined.rs`; `signer/winterlock_signer/combined.py`, `contracts.json`; `app/src/lib/board-flows.ts`, `db.ts`; `hardware/board-signer/logic/src/board.rs`, `keys.rs`; `exposure/src/lib/combined.ts`; tests `contracts/test/WotsVerifierD6.t.sol`, `core/tests/combined.rs`, `hardware/board-signer/logic/tests/flows.rs`, `exposure/test/combined.test.ts`, `live.test.ts`; branch `combined-d6v3`)

- **Decided by the user (2026-12-07):** new bytes, a new deployment and new owner addresses are fine if they make the proof of the verifier's gas easier. The verifier's third version (v3, from `formal-wots` at `cb91d06`) changes WotsVerifierD6 so that every loop iteration costs the same gas:
  - memory is expanded to its final size before the loops (`mstore(0x680, 0)`);
  - a digest that misses the target sum takes its digits from one word chosen by arithmetic, without a branch. They add up to 431 too, so a miss costs what a hit costs;
  - the climb stores the node and its sibling at addresses computed from the index bit, without a branch.
- **The bytes:** 1,013 bytes of runtime code, sha256 `98a8acfc1e71d80a20ffbbc9560c8f60ae357317f8cce05b7461f764e1d6ae14`, with the repository's compiler settings. The selector, the calldata and the results are unchanged. `formal/wots-evm` proves on these bytes that every successful call returns the specification's root (`WotsEvm.returns`), and that every call that passes the input checks succeeds and uses exactly 49,843 + 261 gas per path level (`WotsEvm.succeeds`). The proof covers the verifier, not the owner: the verifier computes a root, and the owner compares it.
- **On Sepolia (2026-12-07),** through the deterministic deployment proxy with the salt `keccak256("Winterlock.wots-verifier-d6.v3")`:
  - WotsVerifierD6 v3 `0xE26788f72565bFf28a5Cc7a34a82585203E8e6d2` (1,776,766 gas). The wl-lean session checked that its code equals the proved runtime and recomputed the address;
  - the implementation `0xCD9685C872d2a9BBB66d45177504f0e7F4dA1106` (13,752,582 gas; `PARAMS` D6, `WOTS_VERIFIER` v3), the factory `0xAac3ef1FA8e9F5bCd2Ec9B781A40688dbE2eC9c9` (2,865,256) and the owner of the trial's main key `0xCdC9AAd9bA5997e979e97C9fef6C8dC1F7E87d0D` (369,233). The core's tests take their digests, the tree seed and the proxy's code from that owner.
  - The build on the first version (`0x23D0…80D5`, implementation `0x60F7…89aC`) was only used by the live runs' Safes. Nothing refers to it any more.
- **Gas** (Forge, warm, a real signature, with the call): 53,760 / 58,340 / 63,731 at path lengths 3 / 20 / 40, against v1's 55,215 / 59,999 / 65,630 and SharedWotsVerifier's 56,083 / 61,189 / 67,201. Inside the verifier, a real and a dummy signature cost the same: 50,626 at path 3 and 55,063 at path 20, as the proof says. An estimate made with a dummy therefore covers the real signature exactly.
- **What moved with it:**
  - the core's pins, the forge fixture, the Python signer's pins (at `743c925`) and the app's local chain;
  - **firmware 0.1.7:** the member key of 0.1.5 and 0.1.6, with the new owner. A board set up by 0.1.5 or 0.1.6 shows "Older firmware" ("Made by firmware before 0.1.7, for another owner.") once its PIN is in, and gets the new owner when it is erased and recovered from its 24 words. 0.1.6 ran only in tests and was never released;
  - **the app** needs firmware 0.1.7. Its key store keeps the name `owners-4`: only unpublished builds from `c6b07f2` wrote it, on the first version. The published build (`2826e6a`, `owners-3`) stays the earlier build that the app links to;
  - **the exposure check** knows the v3 build in place of the first-version one, and the first build (2026-12-06) as before.
- **Checks:**
  - **Contracts:** the whole forge suite passes (546 tests). `WotsVerifierD6.t.sol` now requires a dummy and a real signature to cost the same, within 2 gas measured from the test.
  - **Core, Python and vectors:** the core's tests, `CombinedCore.t.sol`, the Python signer (200), the board's known answers regenerated with `lsfk` at 61b63f1.
  - **The board:** its logic tests; in QEMU, `qemu_flows.py` on the 0.1.7 images (46 s), and `qemu_update.py --other-owner` from a 0.1.5 test image (35 s) and from a 0.1.6 one (36 s); `anvil_e2e.py`: enrol 210,670 gas, a transfer 224,916, a nested approval.
  - **The app:** 110 unit tests and the type check; 26 e2e tests on anvil, `serial.spec.ts` against the 0.1.7 test image among them.
  - **Live on Sepolia** (`live.spec.ts`, 15 steps, throwaway keys): member A's owner `0xd2Fa132B6506914Fa75DE683920f96359E662692`, on the v3 implementation, in a 2-of-3 SafeL2 v1.4.1, `0x939253504030faaA5ccDf1545b0F63195A806f9c`, with an owner v2 member (the Python signer) and an ECDSA test key. Every step passed. Transfers cost 310,588 to 310,646 gas, about 1,600 less than on the first version (312,197 to 312,253). The owner, the certificates, the enrolments, the revocation and pairing again cost what they did. The run spent 0.0025 ETH, the value it moved included. The funding account first got 0.005 Sepolia ETH from the deployer (`0x91eafb75c931eb9c1bb1b85fbe7a1c5c18c66035566243bfb3cdad9769de8813`).
  - **The exposure check:** type checks, 212 offline tests, the live test (it finds `0xd2Fa…2692` hash-based and its Safe protected, and the first build's owner as before) and 12 e2e tests.
- **Not done:**
  - the merges of `combined-d6v3` and `formal-wots`, and publishing the app and the check;
  - the user's board, set up on 0.1.5: it needs 0.1.7, then an erase and a recovery from its words, and its Safes need the new owner added.

**2026-12-07: freeze or fork, a page for users** (`freeze-or-fork/index.html`; branch `freeze-or-fork`)

- **Why:** a page to share with worried users that answers "what happens to my ETH, and where should it wait?" in one screen.
- **Decided by the user (2026-12-07):**
  - **A tree:** Ethereum at the top, two branches, the freeze and the fork, each opening for more, and both ending at the same place: a Safe with hash-based owners.
  - **The fork is the planned protocol fork** (EIP-8141, scheduled for Hegotá), as the owners use the word ("before the fork, after the fork"). It is not a chain split: nobody in EIP-8425's discussion raises one.
  - **The ending is a destination, not an order:** the owners are on test networks and unaudited, so the page says where both lines end and what to do before either, and repeats "Don't move funds to them yet."
  - **A sign-up call to action** for release news.
- **The page:**
  - The short answer first: ethereum.org's own ("For now, there is nothing you need to do"), then which way comes first, then where both end.
  - The tree is drawn as track, two rails as in the mark, splitting at "Which comes first?" and joining at the destination. The branches are `<details>`, so they open without script. On narrow screens the track becomes one line and the branches stack, with "or" between them.
  - The destination says what was tested: the freeze on Safe v1.4.1 and v1.5.0 with hash-based owners, and the combined owner's move to the protocol's key type on Sepolia, with a stand-in for the protocol's check.
  - "Before either happens": the check, the recovery phrase (the freeze's only way back), and the sign-up.
  - "What's being discussed", as of 7 December 2026, each item from a primary source: the Foundation's goal of 2 December, frame transactions in Hegotá, EIP-8425 and its discussion, EIP-8298, dormant accounts.
  - The check's words apply: no "safe" or "secure", no urgency, no dates for a break. "Freeze or fork" takes "The freeze"'s place in the masthead; the freeze page stays linked from this page and from the check box.
- **The sign-up channel: a Telegram announcement channel.** It is a link, so the site still loads nothing from other servers and keeps no list of addresses. Email needs a form service and consent handling; Discord suits conversation more than announcements, and its direct messages are where impersonators work.
- **The channel** (2026-12-08): "Winterlock.eth", a private channel; the button points to its invite link, `https://t.me/+GKAAp6racJ85ZDIy`. Open: a public name, which would let people check they are in the real channel. Suggested for the admins: two-step verification, no discussion group, messages unsigned.
- **Not done:** the page has not been looked at in a browser yet.

**2026-12-08: LeanSphincsFVerifier, the key verifier under the combined owner** (`contracts/script/DeployCombinedOwner.s.sol`; `core/src/combined.rs`; `core-wasm/src/lib.rs`; `signer/winterlock_signer/combined.py`, `contracts.json`; `app/src/lib/chain.ts`, `flows.ts`, `board-flows.ts`, `db.ts`; `hardware/board-signer/logic/src/board.rs`, `keys.rs`; `exposure/src/lib/combined.ts`; tests `contracts/test/CombinedCore.t.sol`, `core/tests/combined.rs`, `hardware/board-signer/logic/tests/flows.rs`, `exposure/test/combined.test.ts`, `live.test.ts`; branch `combined-lsfv`)

- **Decided by the user (2026-12-08),** in the wl-lean session: "this verifier should replace the deployed verifier". The app's leanSphincs-f keys, the phrase's main key and the device keys, are now checked by `LeanSphincsFVerifier` (`contracts/src/LeanSphincsFVerifier.sol`, merged from `formal-fasm` as `817fd37`) instead of `StatelessVerifierAdapter` in front of `LeanSphincsFAsm`.
- **The bytes:** 1,284 bytes of runtime code, sha256 `aaca057ba0a17214f8faea340d36091346f2ab53c902ab5b66ddd767d47e3011`, with the repository's compiler settings. It takes the owner's calldata, `key | digest | proof` (4,724 bytes), and returns the word 1, as the adapter did; a call with ETH reverts, and the owner's `ProofCheck` makes a `staticcall`. `formal/lsf-evm` proves on these bytes that no call succeeds unless our Lean specification of leanSphincs-f accepts it, and that every successful call returns 1 (`LsfEvm.returns`); and that, on a fork with PUSH0 and the shifts (Shanghai on), every call the specification accepts, with no ETH and at least 96,703 gas, succeeds and uses exactly 96,703 gas in its own frame (`LsfEvm.succeeds`). Nothing is proved about calls with less gas, or about how rejected calls fail. Its tests compare it with the adapter in front of `LeanSphincsFAsm` on the KAT and core vectors, on altered signatures and on 2,304 cases from the Rust core, and both agree on every one. The proof covers the verifier, not the owner.
- **What didn't move:** the key verifier is no constructor argument of the implementation, only the verifier a main key or a device certificate names. So the implementation `0xCD9685C872d2a9BBB66d45177504f0e7F4dA1106` (8,747 bytes) and the factory `0xAac3ef1FA8e9F5bCd2Ec9B781A40688dbE2eC9c9` (1,711 bytes) stay. Every owner address moves, because the proxy's code holds its first main key's verifier.
- **On Sepolia (2026-12-08),** through the deterministic deployment proxy with the salt `keccak256("Winterlock.leansphincs-f-verifier.v1")`:
  - LeanSphincsFVerifier `0x065259C4799A415065184B1e4d622517859A2adf` (2,194,730 gas, tx `0x6b05823d081d4b7e03bf61c228fd46cf91d84673877212fa2dce36ee1a5dfcc4`). The wl-lean session checked that its code equals the runtime the proof lifts (`formal/lsf/LeanSphincsFVerifier.runtime.hex`), and that a core vector verifies and a flipped byte reverts;
  - the owner of the trial's main key `0x78988c3CdA4BC73a3BcdB9Bf80Cd3F4C025Dd41A` (369,233 gas). The core's tests take their digests, the tree seed and the proxy's code from it.
- **Gas:** about 48,500 more per key signature. In Forge, a call from a contract costs 100,718 to 103,899 on the ten vectors, against 52,068 to 55,407 through the adapter. Only certificates, enrolments, updates and message signatures carry a key signature: transfers are signed by one-time keys, so they cost what they did. Under Prague's calldata floor (EIP-7623) a transaction with a 4.7 KB signature already pays about 211,000 gas, so part of the extra execution doesn't show: the board's enrolment on anvil costs 230,915 gas, against 210,670 with 0.1.7.
- **What moved with it:**
  - the core's pins (`combined::KEY_VERIFIER_F` in place of `ADAPTER_F`), the forge fixture, the Python signer's pins (`LeanSphincsFVerifier` added; the adapter stays pinned, since the exposure check derives its address), the WebAssembly's pinned contracts (four now: `LeanSphincsFAsm` left the app's list) and the app's local chain;
  - comments only in the verifiers' sources (`WotsVerifierD6` and `LeanSphincsFVerifier` say where they are deployed; `LeanSphincs-FAsm.sol` that the first build used it through the adapter): the creation code of each is unchanged;
  - **firmware 0.1.8:** the member key of 0.1.5 to 0.1.7, with the new owner. A board set up by 0.1.7 or older shows "Older firmware" ("Made by firmware before 0.1.8, for another owner.") once its PIN is in, and gets the new owner when it is erased and recovered from its 24 words. 0.1.7 ran only in tests and was never released;
  - **the app** needs firmware 0.1.8. Its key store keeps the name `owners-4`: only unpublished builds wrote it (from `c6b07f2` and `0d3ae65`). The published build (`2826e6a`, `owners-3`) stays the earlier build that the app links to;
  - **the exposure check** knows LeanSphincsFVerifier as a key verifier, and the adapter as before: an owner whose keys name either is hash-based.
  - The owner's own tests (`CombinedOwner.t.sol`, `SafeCombinedOwner.t.sol`) still use the adapter as their leanSphincs-f verifier: their protocol-key fixture signs digests bound to the owner's address, which another verifier would move.
- **Checks:**
  - **Contracts:** the whole forge suite passes (559 tests); `CombinedCore.t.sol` deploys the key verifier as `CombinedOwnerDeployment` does and checks the core's certificate, revocation, enrolment, transfer and message through it.
  - **Core, Python and vectors:** the core's tests (the Sepolia owner's answers above), the Python signer (200), the core's vectors (only their pinned commit moved), the board's known answers regenerated with `lsfk` at 61b63f1.
  - **The board:** its logic tests; in QEMU, `qemu_flows.py` on the 0.1.8 images (51 s), and `qemu_update.py --other-owner` from a 0.1.7 test image (37 s) and from a 0.1.5 one (37 s); `anvil_e2e.py`: enrol 230,915 gas, a transfer 224,904, a nested approval.
  - **The app:** 110 unit tests and the type check; 26 e2e tests on anvil, `serial.spec.ts` against the 0.1.8 test image among them.
  - **Live on Sepolia** (`live.spec.ts`, 15 steps, throwaway keys): member A's owner `0x84B09d93781EB6400d705278be0eaD9b0B937BB3`, whose keys name LeanSphincsFVerifier, in a 2-of-3 SafeL2 v1.4.1, `0x68521c87Cb9B4F5F59316568a0A8b6B14fF46c0B`, with an owner v2 member (the Python signer) and an ECDSA test key. Every step passed. A device's first certificate costs 422,866 gas, against 374,439 on 2026-12-07 (+48,427). The other steps with a key signature cost what they did: enrolments 328,600, the revocation 322,456, the second certificate 326,552. Sepolia charges their calldata more than their execution. Transfers cost 310,598 to 310,708 gas, as before. The run spent 0.0025 ETH, the value it moved included.
  - **The exposure check:** type checks, 232 tests with the live ones (it finds `0x84B0…7BB3` hash-based, its keys checked by LeanSphincsFVerifier, and its Safe protected; the owners with the adapter as before) and 12 e2e tests.
- **Not done:**
  - the merge, and publishing the app and the check;
  - the user's board, set up on 0.1.5: it needs 0.1.8, then an erase and a recovery from its words, and its Safes need the new owner added;
  - the owner and the factory have no proof; the proofs cover the two verifiers' bytes.

**2026-12-08: Safe's gas refund in the app's transactions** (`app/src/lib/refund.ts`, `refund-gas.ts`, `flows.ts`, `board-flows.ts`, `chain.ts`, `chains.ts`, `safe.ts`, `walletconnect.ts`, `app/src/screens/safe.tsx`, `dapps.tsx`; tests `app/test/refund.test.ts`, `contracts/test/integration/SafeRefundGas.t.sol`, `SafeCombinedOwnerRefund.t.sol`; `app/e2e/local_chain.py`, `simulate_tx_accessor.json`)

- **Decided by the user (2026-12-08):** every transaction the app proposes from a browser device asks the Safe to repay its gas, to the proposing member's own gas account, the account the app executes from. The same fields are where a relayer's terms go later. Transactions the board signs carry no refund for now: firmware 0.1.8 counts any refund field as something it can't show, and would add a "Not decoded" page and a second hold to every transaction.
- **How Safe's refund works** (`SafeCombinedOwnerRefund.t.sol`, Safe v1.4.1 and v1.5.0):
  - with a gas price in the SafeTx, the Safe pays (the gas of its inner call + baseGas) × the lower of the signed gas price and the transaction's own, in ETH, to the refund receiver, or to whoever sends the transaction if none is named. The signatures cover the five fields;
  - the Safe measures only the inner call. The signature check, most of the cost with a hash-based owner, is paid through baseGas, which is set before anyone signs;
  - with a gas price (or a safeTxGas) set, a failing inner call doesn't fail the transaction: the Safe returns false, uses up the nonce and pays the refund;
  - a Safe that can't pay fails the whole transaction (GS011), and the same signatures work once it has the ETH;
  - Safe v1.4.1 pays a refund in ETH with `send`, 2,300 gas, so the receiver has to be an ordinary account.
- **The fields the app sets** (`refund.ts`, `refundFor`; only for a transaction whose own refund fields are zero):
  - `refundReceiver`: the member's gas account, named. With zero, anyone who sees the signed transaction at Safe's service could send it first and take the refund;
  - `safeTxGas`: with a gas price, the Safe gives its inner call exactly this much gas. The app measures the call with Safe's SimulateTxAccessor (v1.4.1, `0x3d4BA2E0884aa488718476ca2FB8Efc291A46199`, its code hash pinned as safe-deployments lists it) through the Safe's `simulateAndRevert` at the latest block, and takes 1.5 times that plus 10,000;
  - `baseGas` (`refund-gas.ts`, `baseGasFor`, which needs no chain access): intrinsic gas and the calldata of `execTransaction`, counted exactly with stand-ins of the threshold's costliest signers' signatures, and the execution from a gas table with 10% on top; EIP-7623's floor less the inner call when the calldata costs more;
  - `gasPrice`: the gas account's own fee cap at that moment, twice the base fee plus the tip (`chain.ts`, `fees`). Executed when gas costs more, the Safe pays at the signed price and the gas account the rest;
  - `gasToken`: zero, ETH.
- **The gas table** (execution only, Safe v1.4.1; v1.5.0 uses a little less):
  - the Safe's own work 31,500, with the first combined signer's contracts cold;
  - a CombinedOwner signature 72,750 at tree height 4, and 330 per level more. Another member's tree is counted at the app's height, 10;
  - an ECDSA owner 6,100;
  - the Safe's first transaction 17,100 more;
  - SafeL2's event 2,400, and 10.5 per calldata byte;
  - an owner contract that isn't Winterlock's combined owner counts as one.
- **No refund, and the member is told why:**
  - on a chain where a transaction costs more than its gas: an L2's L1 data fee isn't in the refund (`chains.ts`, `refund`, off for Arbitrum One);
  - with a receiver that has code, or without the simulator;
  - to a gas account that has never held ETH on the chain: the refund would create it, which costs 25,000 gas on mainnet and about 184,000 on Sepolia, inside the Safe's payment, where neither the Safe nor baseGas counts it;
  - for a call that fails at the latest block;
  - for a Safe whose ETH doesn't cover what it sends plus the most the refund can be, (safeTxGas + baseGas) × gasPrice.
- **What else changed:**
  - **executing:** the dry run now also requires `execTransaction` to return true, since with a refund a failing call no longer reverts it. After it, the app says what the Safe repaid and what the execution cost;
  - **sending:** the gas account's transactions are estimated at the fees they are sent with (`chain.ts`, `sendFromGas`). Without a gas price the node runs the estimate at price 0, where a Safe's refund is 0 wei, so the estimate misses the refund's transfer: 6,700 gas to an existing account, and the account's creation to a new one, where the estimate's 20% margin ran out on Sepolia. A Safe that can't pay the refund (GS011) now shows in the estimate, since the dry run, at price 0, pays none;
  - **rejecting:** two members' cancels differ now (each names its proposer's gas account). A reject therefore confirms a cancel the service holds at that nonce, with or without refund fields, before proposing one;
  - **the review screens** show the refund (who gets it, the most it can be, the gas price) instead of the warning. The warning stays for a refund to whoever executes it and for one in a token;
  - **in a Safe with several members,** the member whose confirmation completes the threshold executes, as before, and the refund goes to the proposer's gas account. A board that confirms a browser member's proposal shows the refund, and "Not decoded" with the second hold.
- **Measured** (`SafeRefundGas.t.sol`, Safe v1.4.1 and v1.5.0, each as Safe and as SafeL2, forge's Prague schedule): one and two CombinedOwner signers at heights 2 to 6, a CombinedOwner with an ECDSA owner, and a Safe's first transaction. The table's baseGas covers each of the 28 transactions, at 6 to 9% over; the test fails beyond 15%.
- **On Sepolia** (Glamsterdam, SafeL2 v1.4.1), the refund against what the gas account paid:
  - a combined owner with an ECDSA owner: 104.3%;
  - a combined owner with an owner v2 member (the Python signer): 103.6%;
  - the same two at the Safe's first transaction: 84.6%. On anvil with Amsterdam's rules, close to Sepolia's, a storage value from zero costs about 98,000 gas, not 20,000, so a Safe's first nonce costs about 80,000 more than the table counts. The table follows mainnet's rules; a Safe with a Winterlock owner added has its first transaction behind it.
- **Checks:**
  - **Contracts:** the whole forge suite passes (603 tests), with `SafeRefundGas.t.sol` and the refund cases of `SafeCombinedOwnerRefund.t.sol` (20, on both Safe versions).
  - **The app:** the type check and 121 unit tests (11 new in `refund.test.ts`: reading the simulation from the node's error, the calldata, the stand-ins' size, baseGas and its terms, EIP-7623's floor, the sentence). 26 e2e tests on anvil, with SimulateTxAccessor's canonical code put at its address, and `serial.spec.ts` against the 0.1.8 test image in QEMU (its first try stalled, the second passed in 27 s). The specs hash the app's proposals with the refund fields the service holds, which must name the member's gas account; the board's carry none.
  - **Live on Sepolia** (`live.spec.ts`, 15 steps, throwaway keys): a 2-of-3 SafeL2 v1.4.1, `0xc14374B5C5fc9Be5B3ca44A16Ca2D8CFD486Ff0f`, with member A's combined owner, an owner v2 member (the Python signer) and an ECDSA test key. A's two proposals carried the refund, and it repaid 104.5% (`0x4b16c58c4e976e5881bb529513ef9262e0c9537caf747f85dc19ea0053dd31c2`, 321,332 gas) and 104.4% (`0x17cb844aeb0caec199a12e34b7d7e93c0a6cfba990e56e2743ba41d9fda66933`, 321,424 gas) of what A's gas account paid. The Python signer's proposals carry none.
  - **An outside check on Sepolia**, from chain data alone and with separate signing tools: the five refunds above read the same from the chain. A 1-of-1 SafeL2 with a combined owner at height 10, with fields computed by hand from the table: 104.1% at nonce 1, 104.0% to a receiver other than the sender, 102.1% for a transfer that creates its recipient (the Safe counts the creation in the inner call), and 75.8% at nonce 0 (the first nonce cost 97,908 gas more than the second). A refund to an account that didn't exist yet failed with the node's estimate × 1.2, went through with more gas, and repaid 54.1%: the two changes above (the receiver check and the estimate at the real fees) come from it. Changed fields fail with GS024, a refund in ETH to a Safe with GS011.
- **Not done:**
  - the relayer;
  - refunds on an L2, and in a token;
  - a firmware that shows a refund as understood (the board's transactions carry none until then);
  - the Python signer sets no refund fields of its own.

**2026-12-08: the board as AdminOwner's admin device (firmware 0.2.0)** (`hardware/board-signer/logic/src/board.rs`, `keys.rs`, `proto.rs`, `store/mod.rs`; `PROTOCOL.md`; tests `logic/tests/admin.rs`, `power_cut.rs`, `frames.rs`, vectors `logic/tests/vectors/admin.json`; `tools/qemu_admin.py`)

- **Decided by the user (2026-12-08):** for the next test round the board is the admin device only: it holds the 12 words of AdminOwner's admin key and signs admin operations, and a browser device holds the device key in a slot. The phone app is the other admin device; the extension carries the request to whichever one the member uses, so the board takes the phone's bytes.
- **Two kinds of board, not one replaced by the other.** SETUP and RECOVER take a role as a last byte (1, the admin device); without it a board is a member's for the combined owner, as in 0.1.8, with the same keys, owner and frames. So the app's board flows and its virtual board keep working, and an update from 0.1.8 keeps the storage and the owner. The frames stay at version 1; STATUS's first byte, the level, is 2 from 0.2.0, and its flags say which kind a board is (bit 2). Each kind refuses the other's requests.
- **The admin key** is the 16-byte seed's ERC-8499 root's leanSphincs-f key, made on both cores and kept as the member key is (the same key type and kept level), so the core's `admin::admin_key` gives the same key; the owner is `admin::owner_address`. ADMIN_INFO answers with `admin::AdminKeyInfo`'s CBOR, without the PIN (STATUS shows the same key and owner); ADMIN_SIGN takes `admin::Request`'s CBOR and answers with `admin::Response`'s. The signature is deterministic, so the board's answer is the phone's byte for byte.
- **What the member sees before the hold:** the owner's first and last 8 hex digits, the operation's number, and the operation: a slot's new key with the pairing check code (`phrase::check_code_text(owner, slot, key)`, the words the extension shows), an emptied slot, an update to another admin key (its first and last 8 hex digits) or to the same one, and whether the slots stay. A key whose verifier isn't LeanSphincsFVerifier gets a page with the verifier's address.
- **One operation per number,** the proof's one assumption (`Sound`, formal/owner): before the signature leaves, the board writes the number and the operation's digest to flash (an ADMIN record) and reads them back. The same operation is signed again; a different one under a used number is refused, as is a request for another owner. The record is this board's alone: a board recovered from the 12 words starts without it (its recovery page says so), and so does any other device with the same words. The extension keeps its own list of the operations it asked for and never asks for a number twice with different operations; the phone app keeps nothing between sessions.
- **Not in 0.2.0:** an update to new words made on the board (refused: a request for it says so); the board as admin and device at once.
- **Checks:**
  - **native:** the board logic's 43 tests pass (42 with the test hooks), 9 of them new: setup, ADMIN_INFO and STATUS against the core; the pages of each operation; one operation per number across a restart; the refusals; recovery from the 12 words; a member's board refusing admin requests; an admin key of an earlier AdminOwner refused ("Older firmware"); the vectors. A power cut at each of the 74 flash operations of an admin setup, and at each of the 8 of an unlock and two operations (8 torn patterns each): no number ever signed two operations, and no signature left before its number's record was durable (16 cuts kept number 1, 48 left it free);
  - **QEMU** (`qemu_admin.py`, the 0.2.0 test image): a setup with 12 words; a request for another owner refused; an erase; a recovery from the vectors' words giving the core's key, owner and ADMIN_INFO; an operation confirmed in 3 pages whose response is the core's byte for byte; QEMU killed and started again: another operation under number 1 refused, the same one signed again with the same bytes, number 2 signed as the core does. Heap peak 54,540 of 180,224 bytes;
  - the release image builds, and `check-release.sh` passes.
- **Not done:** the extension's transport for the board (written against these frames), a run on a real board, and an end-to-end run against AdminOwner on a chain with the board's answers.

**2026-12-08: the board's images, reproducible and written from winterlock.eth** (`hardware/board-signer/firmware/build-release.sh`; `board/` and `build-site.sh`)

- **Decided by the user (2026-12-08):** the board's firmware goes out as a GitHub release (the record: tag `board-v<version>`, the images, SHA256SUMS, how to build them) and as a page on winterlock.eth that writes it from the browser.
- **Reproducible first, so the hashes mean something.** Before, two folders gave two images. Four things differed, each fixed in `build-release.sh`: cargo hashes the absolute path of path dependencies outside the building workspace (`logic/`, `core/`) into symbols that LTO's code order follows, so the commit is built from a `git archive` in one fixed folder; debug info names the cargo and rustup homes and that folder, so they are remapped; rustc's remapping missed directories in `.debug_line` that the image's descriptor still hashed (the ELF's SHA-256), so the image is made from the ELF without its debug sections; and esp-bootloader-esp-idf writes the build time into the descriptor, so `SOURCE_DATE_EPOCH` is the commit's time. For 0.2.0 (8200c0a): two checkouts, and the cargo and rustup homes copied elsewhere, gave the same bytes, `a999871e...` (push buttons) and `066b3456...` (touch modules). The code is `check-release.sh`'s; only the descriptor and the image's hash differ. Both release images boot in QEMU as 0.2.0, answer a simulated button with "unknown type" and send nothing but frames.
- **Both button builds are published,** since a board is wired with push buttons or touch modules. The wrong one doesn't work, or works the wrong way round, so the page asks and says to write the other one before using the board.
- **The page** (`board/`) writes with esptool-js 0.7.1 (Espressif's flasher; an npm dependency in `board/package-lock.json`, its bundle served next to the page, nothing from other servers). Before asking for a port, it checks the image's size and SHA-256 against `board/release.json`; then it refuses a chip other than the ESP32 or flash under 4 MB, writes at 0x0 with the flash settings kept, and has esptool-js compare the flash's MD5 with the image's. Each image ends below the signer partition (0x110000), so an update keeps the storage, as `qemu_update.py` shows. `build-site.sh` takes the images from `BOARD_IMAGES` or the release and refuses one whose SHA-256 isn't release.json's.
- **Not done:** a write from the page to a real board (checked in a browser up to the port's choice, and a tampered image refused before it); the release and the page aren't published.

**2026-12-09: the extension replaces the testnet app on winterlock.eth, and the check knows AdminOwner** (`index.html`, `proof/index.html`, the menus of `board/`, `extension/`, `freeze/`; `exposure/src/lib/admin.ts`, `read.ts`, `model.ts`, `findings.ts`, `explain.ts`, `types.ts`; tests `exposure/test/admin.test.ts`, `live.test.ts`)

- **Decided by the user (2026-12-09):** app.winterlock.eth is no longer relevant: the browser extension replaces it. The site no longer links to it: the landing page's "Try it on Sepolia" shows the extension's first screen, the board's screen for a browser key going into slot 1, and Safe's audit log; the menu's "Testnet app" is "Extension"; the check's finding pages lead to `extension/`. The proof page says the extension sets up AdminOwner (its `OWNER_CODE` is the address the page names for the proved bytes). The figures under the section are AdminOwner's, from wl-frontend: a signature of 1,592 + 24 x height bytes (1,832 at the extension's height 10), and about 95,000 gas more than an ECDSA owner for a 1-of-1 Safe transfer (forge, Prague schedule, Safe 1.4.1 and 1.5.0). app.winterlock.eth itself still serves its last build.
- **Decided by the user:** the check learns AdminOwner before the site goes out, so that a Safe set up with the extension reads as it should. A member's owner is the 45-byte ERC-1167 proxy to AdminOwner's code; with no view functions, the check reads the admin key and the three slots from storage (the contract's header gives the words). Hash-based when the admin key and every filled slot name a known verifier; the admin key counts because it fills the slots. Live on Sepolia: `0x6FB63f45566e8154Ae94a0b442474f01109A36F1`, 1 of 1, owner `0x4896d2dA92365388A0f9FA553c23dD50361d986a` set up the extension's way with a transaction through the relayer (whose signature, 1,929 bytes, Safe's Transaction Service took as CONTRACT_SIGNATURE), reads protected; `0xA79F7C582ec86F5B2D02BeE44E9Cd8c764d743b0`, the same owner with two ECDSA keys at 2 of 3, doesn't.
- **Not done:** the check doesn't compare the owner's address with its first admin key (it doesn't need to: the proxy runs AdminOwner's code on its own storage, which the check reads), and doesn't read trees.

**2026-12-09: the refund's gas table for AdminOwner** (`app/src/lib/refund-gas.ts`; `relayer/src/chain.ts`, `quote.ts`; tests `app/test/refund.test.ts`, `contracts/test/integration/SafeRefundGas.t.sol`)

- **Why:** the table was measured with the earlier CombinedOwner signers (2026-12-08, "Safe's gas refund in the app's transactions"), and an AdminOwner signature was counted as one. With the earlier owners gone, `SafeRefundGas.t.sol` measures AdminOwner signers.
- **Measured** (`SafeRefundGas.t.sol`, Safe v1.4.1 and v1.5.0, each as Safe and as SafeL2, forge's Prague schedule, 44 cases): an AdminOwner signature costs about 3,000 to 3,560 gas less than a CombinedOwner's. Its signature is 98 bytes longer: 1,592 + 24 bytes a level (three header words, the ten SafeTx words, a one-time signature of 1,176 bytes, the path).
- **The table:** one AdminOwner signature at height 4 is 69,250 gas (CombinedOwner's was 72,750), and 340 a level (was 330: measured from heights 2 to 6, about 312 to 365 a level). The signer kind is `admin` (was `combined`); an owner contract that isn't Winterlock's still counts as one. The stand-in signature has AdminOwner's size and its zero bytes: its header words and the SafeTx words as a real one has them.
- **Checked:** before the margin, the table covers every measured case, by at least 85 gas; with the margin, baseGas is 106.9% to 108.5% of what an ETH refund uses, and 115.1% to 117.4% for a token refund (`SafeRefundGas.t.sol`'s bounds: 115% and 125%). The relayer's fork test (`relayer/test/fork.test.ts`, Sepolia's USDC and Safe release, on Osaka with mainnet's rules and on Amsterdam with Sepolia's) and the app's end-to-end transfers through the relayer pass.

**2026-12-09: taking a key out of its slot, sent by the relayer at once** (#39; `relayer/src/apply-ops.ts`, `store.ts`, `quote.ts`, `handin.ts`, `sender.ts`; `app/src/screens/slots.tsx`, `admin-sign.tsx`, `setup.tsx`, `admin.tsx`; `app/src/lib/admin-apply.ts`, `admin-chain.ts`; tests `relayer/test/admin-ops.test.ts`, `app/test/admin-ops.test.ts`, `app/e2e/admin-ops.spec.ts`)

- **Why:** a lost or stolen browser's key signs for every Safe its owner is in until its slot is emptied on each chain. Until now an admin operation reached a chain only with the owner's next setup there, which may never come.
- **Decided by the user (2026-12-09):** the relayer sends it now. `POST /admin-operations/apply` sends the owner's handed-in operations from the chain's counter on, at most 4, in one Multicall3 transaction. It is kept as a setup without a Safe, and its gas is the owner's debt: the next transaction through the relayer of any Safe the owner is in pays it back with its refund. Terms: the owner exists on the chain and the relayer has set it up in a Safe there; one at a time for an owner; the setups' daily limit, and per owner as many a day as per Safe.
- **Debt by setup:** a transaction records which setups its refund pays (`debt_setups`) and settles exactly those. Debt already claimed by a transaction on its way isn't asked again. A transaction from before this keeps the earlier rule (every unpaid setup of its Safe).
- **The extension:** the home screen lists the three slots (this browser's, another browser's, empty; the operation that set each; whether every chain shows it). "Take this key out" signs an `empty` operation on the admin device as pairing does (the signing panels are one component now), hands it in, and has the relayer send it on every chain where the owner is. Before signing it says what that means, and that a lost browser which also held the admin key can put a key back (replacing the admin key is #14). When all three slots hold keys, pairing offers to replace one: a `set` over its slot, sent at once the same way. A chain that lacks operations offers "Send them now".

**2026-12-09: a Safe's owners and threshold in the extension** (#40; `app/src/lib/owner-calls.ts`, `owners.ts`, `safe.ts`; `app/src/screens/owners.tsx`, `safe.tsx`; tests `app/test/owners.test.ts`, `app/e2e/admin-owners.spec.ts`)

- **Why:** a team Safe whose owners all use Winterlock can sign and send, but no one could add an owner or change the threshold: Safe's app can't use an AdminOwner as a signer, and the extension had no screen for it.
- **Decided by the user (2026-12-09):** in the extension, in two steps, rather than through WalletConnect. A dapp's call that changes owners, the threshold, modules or the guard stays refused (`dapp.ts`, `controlsSafe`): that rule keeps a dapp from slipping such a change into an ordinary request, and no dapp is made for it.
- **Step 1, the confirm side:** a Safe transaction to the Safe itself that adds, removes or swaps an owner, or changes the threshold, decodes as such (`decode`, kind `owners`). It is shown in plain words, with each new owner's address split as the setup shows it. The checks read the chain: the owners and threshold after it, what each owner is (this member's owner, a Winterlock owner, no code, another contract), and whether the Safe would refuse it (OwnerManager's checks). Its warnings: a new owner without code (it may be a Winterlock owner not created on this chain yet: compare its first and last 8 characters), a contract that isn't a Winterlock owner, one's own owner leaving, every owner needed, any one owner enough, no Winterlock owner left. The same checks show for a proposal from Safe's app before this browser confirms it.
- **Step 2, the Owners screen** (`#/safe/<chain>/<safe>/owners`, from the Safe screen): the owners and what each is; add an owner with the threshold (the member ticks that the new owner read them the first and last 8 characters), remove one, change the threshold. The previous owner in Safe's list is worked out here. It is a transaction of the Safe like a transfer: quoted by the relayer, signed with a one-time key, sent at once in a 1-of-1 Safe, proposed otherwise.
- **Checked:** e2e on a fork of Sepolia with the relayer: a 1-of-1 Safe becomes 2-of-2 with a second member's owner (no code yet; created when that member joins); the two sign a transfer; one proposes the threshold back to 1, which the other sees in plain words with its checks, confirms, and the relayer sends.

**2026-12-09: the admin key moved from the browser to an offline device** (#14; `app/src/screens/admin-move.tsx`, `setup.tsx`; `app/src/lib/admin.ts`, `admin-chain.ts`, `admin-apply.ts`; `relayer/src/admin-ops.ts`, `store.ts`, `setup.ts`; tests `app/test/admin-ops.test.ts`, `app/e2e/admin-move.spec.ts`, `relayer/test/admin-ops.test.ts`)

- **Why:** a member who starts with the admin key in the browser (#6) needs a way to move it apart from the browser without changing the owner or its Safes.
- **The move:** AdminOwner's `update` to the device's key, keeping the slots (reset false). The device (the board, or the phone's admin app) makes 12 new words of its own: a key that has been in the browser stays as exposed as the browser was. The device signs first, as the new key (#12, #13); only then does the browser's admin key sign the same operation, so that key never signs a number the move doesn't use. The halves are joined and checked in the app (both signatures, this owner, number and key), kept in the list, and handed to the relayer, which sends the update on every chain where the owner exists (#39's apply). Once the relayer has kept it, the browser's record says where the admin key is and deletes the words. A move signed but not yet handed in is taken up again when the member opens the move screen again; until then the browser keeps its words.
- **After the move:** the next operation's signer is the key of an answered update past the chains' counter, not only the chains' admin key (`adminKeyNow`), so the device can pair or empty slots before every chain has applied the move.
- **A second browser from the board:** the board reports the owner it became the admin key of (STATUS `adopted`), and the browser sets up for that owner. The relayer derives an owner's address from its first admin key, which only the first browser knew, so the relayer now keeps each owner's first admin key from its setups and hand-ins and serves it with the owner's list (`GET /admin-operations/{owner}`, `firstAdmin`). The app accepts it only if the owner's address follows from it.
- **Not covered:** the phone's admin app keeps no record of an adopted owner, so a second browser can't yet be set up from a phone that holds a moved admin key; it can sign the owner's operations for a browser already set up.
- **Checked:** e2e on a fork of Sepolia with the relayer and the virtual board: browser to board; the board's flash carried to a second browser, which sets up for the moved owner, is paired by the board, joins the Safe and sends from it; the old words' signature on the next operation is refused on chain. A second e2e moves the key to the phone's stand-in by QR codes.

## Integration notes: Kernel v3.3

These come from `contracts/test/integration/KernelWinterlock.t.sol`, which has 13 tests.

- **Root validator, including counterfactual deployment.** The first operation deploys the account through the factory and is signed with WOTS. There's no ECDSA step anywhere.
- **Nonce lanes.** Kernel's nonce key is mode (1 byte), type (1), validator (20) and a parallel key (2). Kernel accepts any parallel key for the root validator. Winterlock accepts only its configured lane, so sequence numbers can't repeat across lanes (tested).
- **Replayable signatures.** If a signature starts with Kernel's magic value, Kernel hands the validator a hash without the chain ID, so one signature is valid on every chain. That conflicts with keeping key trees separate per chain. For ERC-1271 it no longer matters: Winterlock's own wrap binds the chain id (D11, tested).
- **ERC-1271 works with the stateless keys (D11), for apps.** `Kernel.isValidSignature` names the app that asks as the sender; 1-of-1 and 2-of-3 are tested.
- **Kernel's "enable mode" is refused by design.** It installs a validator inside a UserOperation once the root validator approves an "Enable" digest through ERC-1271, and Kernel asks with the account itself as the sender. Winterlock refuses that sender, so members' message signatures can't install a module and act through it. Modules are installed only by a WOTS-signed `installModule` (tested, with a mutation check: see 2026-11-05, D12).
- **Each installed module is a second way in.** A Winterlock-signed operation can install an ECDSA validator, and from then on that ECDSA key can move funds on its own nonce lane (tested). The signer and the wallet have to show module installs clearly and require explicit confirmation.
- **Threshold accounts work on Kernel.** A 2-of-3 team account is deployed by its first operation, signed by two members. One member alone is refused (tested).
- **Kernel's EIP-7702 mode.** Validation type 0x00 falls back to ECDSA over the account's own address. That is only reachable for EIP-7702-delegated EOAs, not for accounts deployed as contracts.

## Open questions

**2026-12-09: free setups and a first balance on Sepolia** (`relayer/src/grant.ts`, `config.ts`, `setup.ts`, `apply-ops.ts`, `store.ts`, `sender.ts`, `server.ts`; `app/src/lib/relayer.ts`, `app/src/screens/safe.tsx`, `admin-join.tsx`; tests `relayer/test/setup.test.ts`, `app/e2e/admin-solo.spec.ts`)

- **Why:** people trying Winterlock on Sepolia shouldn't need a faucet before their first transaction.
- **Decided by the user (2026-12-09):** on Sepolia, setups are free and a member's Safe gets 2 test USDC from the relayer, at most 20 a day. The relayer's fee of 50 cents on each transaction stays, so a trial shows what using Winterlock costs.
- **Free setups:** a chain's setting (`RELAYER_FREE_SETUPS_<chain>`), refused on a chain that isn't a test network. Such a setup, and an owner's operations sent alone, never become a Safe's debt, and the Safe needs no ETH for one.
- **The first balance:** USDC's `transferWithAuthorization` (EIP-3009), signed by the relayer's sending account, as the setup transaction's last call, which alone may fail. The authorization's nonce follows from the Safe, so USDC takes at most one per Safe; the relayer gives one per owner too, and only while its sending account holds it and those on their way. A sending account with code (an EIP-7702 delegation) gives none: USDC would check its signature as a contract's. A first balance that would take a setup past the relayer's gas limit for one (3,000,000) is left out, and the setup goes without it.
- **In the app:** where setups are free, the member's own Safe can be created at once, with nothing in it ("Create it now"). The Safe screen shows its USDC, and a transfer offers USDC by name.
- **Not covered:** someone who makes many owners can take a day's first balances. They are test USDC, and the sending account refills from Circle's faucet.
- **Checked:** relayer tests on a fork of Sepolia (free, given once per Safe and owner, the balance and daily limits, a failed call that leaves the setup in, left out past the gas limit); e2e on a fork of Sepolia: a Winterlock Wallet created with nothing in it, given USDC, sends 0.5 USDC and pays the relayer in USDC, with nothing owed. Live on Sepolia (2026-12-09, the relayer at main 168e036): a throwaway member's empty Winterlock Wallet created for free and given 2 USDC in one transaction of 2,726,551 gas, close to the relayer's limit for a setup; its first transfer sent 1 USDC and paid the relayer 0.54 USDC.

**2026-12-10: the relayer first, a second queue for proposals and confirmations (#47)** (`relayer/src/queue.ts`; `app/src/lib/queues.ts`, `scan.ts`, `stale.ts`, `flows.ts`, `admin-flows.ts`, `admin-join.ts`, `service.ts`; `app/src/screens/safe.tsx`, `settings.tsx`, `owners.tsx`; tests `app/test/queues.test.ts`, `app/e2e/admin-queues.spec.ts`)

- **Why:** the extension stopped when Safe's Transaction Service didn't answer. Every one-time signature's stale-log check read it, a quote took the next nonce from its pending list, and a Safe with more than one owner proposed and confirmed only there. Its writes can fail on their own too: its limit on a signature's size, its rate limit for callers without a key, a chain it doesn't serve.
- **Decided by the user (2026-12-10): the relayer first.** The app gives a one-time signature out only once the relayer's queue has recorded it; Safe's service gets a copy, best effort, for co-owners who use Safe's app. Not chosen: posting to both and going on when either took it. Then neither list is complete, and a check run while one queue is away can miss a pending signature that only the other holds.
- **The relayer's queue:** the part of Safe's service's API the app uses, under `/queue/{chainId}/api`, named in the relayer's terms. It takes a signature only when it counts, keeps every one (several per owner too), answers a write once it is on disk, and lists the signatures of transactions handed in for sending.
- **In the app:** reads ask both queues and merge them by SafeTx hash, with the union of the confirmations. A proposal or confirmation goes to the relayer's queue, then to Safe's service; a queue that doesn't hold the transaction yet gets it as a proposal with this signature. A refusal by the relayer's queue stops the flow before the signature goes anywhere. A rate limit (429) or a busy relayer (503 with Retry-After) is asked again after the time it names. A proposal is refused before signing when the relayer's queue would refuse it, with the limits its terms name (`queueLimits`: 5 transactions at a nonce, at most 2 proposed by one owner, a cancel apart and one per owner), so no key is used for nothing. A transaction whose data the relayer's queue let go (30 days after its nonce was used, if it didn't see it executed) takes the data from Safe's service when it has it; otherwise the screen says so, and confirming or sending it is refused. The Safe and transaction screens say what only the relayer's queue holds, and which queue doesn't answer. Settings names both.
- **The stale-log check** needs the relayer's queue and the chain, not Safe's service:
  - The queue holds every pending signature of a tree made under the rule (`relayerFirst` on the tree's record).
  - A scan of the Safe's logs finds every execution, whoever sent it: `ExecutionSuccess` and `ExecutionFailure`, one per nonce, and SafeL2's `SafeMultiSigTransaction` with the signatures. It starts from a cursor kept per tree in the browser's database, so a restored copy scans from its own older cursor.
  - A key of an executed nonce isn't used again: the owner ties each one-time key to one nonce, and the app signs no nonce below the Safe's. So an execution whose signatures the scan can't read (a plain Safe's, inside another contract's call) doesn't stop the check, and neither does a scan that doesn't finish; the next check scans again.
  - A tree made before the rule still needs Safe's service: its signatures from before may be pending only there.
  - If the relayer's queue doesn't answer, the check refuses.
- **Still open:** a copy of a tree's older signatures from Safe's service to the relayer's queue is not built. On mainnet every tree will be made under the rule. On Sepolia a tree from before keeps needing Safe's service, as it did.
- **Not covered:** an execTransaction that reverted and never reached the relayer (it leaves no log); a copy that signs after the check passed; co-owners who sign in Safe's own app still need Safe's service; the relayer away (#11).

**2026-12-10: profiles prepared, and where the transaction key lives** (`app/src/lib/profiles.ts`, `db.ts`, `walletconnect.ts`, `admin-flows.ts`; tests `app/test/profiles.test.ts`)

- **Why:** someone may want owners and Safes that nothing links: separate owner contracts and Safes, talking to another relayer. Several owners in one extension come in a later update. The storage is laid out for them now, so that update moves nothing.
- **Decided by the user (2026-12-10):** keys are kept by profile from now on. The extension's setups are named by where the two keys live: hot/hot (the admin key and the transaction key in the browser), hot/cold (the admin key on a board or phone) and, later, cold/cold (the transaction key on a board or phone too, with the extension as a companion that holds no key).
- **A profile is a database of its own:** its owner, the browser's key and key log, its Safes, its settings (the relayer and RPC it talks to) and its connected sites. No record carries a profile field, and one profile can't read another's. A small registry names the profiles and the active one. The first profile is the database the app always used, so an update moves nothing. Switching profiles will reload the app, so nothing of the other stays in memory.
- **WalletConnect per profile:** a profile other than the first keeps WalletConnect's storage under its own prefix, so it has its own client key and its own ID at the relay.
- **The transaction key's place:** `txDevice` on the device record, next to `adminDevice`; a record from before means the browser. The extension signs only when it is the browser; a board or phone there is refused until cold/cold is built.
- **Not covered:** every profile shares the browser's network address; separate addresses need separate network paths, which the extension doesn't set. There is no screen for profiles yet.

**Cryptography**
- Hash function on hardware signers: D9 keeps keccak. If a hardware signer can't hash keccak fast enough for key generation and target-sum retries, weigh SHA-256 (+50k gas per signature) against it.
- **Hardware signing time, measured elsewhere (noted 2026-11-06).** JARDÍN's README reports keccak on a Ledger Nano S+ (ST33K1M5) at about 1.5 ms per hash: 31.5k hashes in 47.3 s. That is about eight times slower than the rate behind the "13 s" above, which came from Ledger's SPHINCS+ benchmark. At 1.5 ms per hash (my estimates, not measured on a device):
  - **A leanSphincs signature** (70–92k hashes): about 1.5–2.5 minutes. Acceptable for certificates and recovery, slow for messages.
  - **A D6 transaction signature:** about 945 digest tries plus 431 chain steps, so about 2 seconds, if the device keeps the tree's leaves (64 × 24 bytes at height 6) instead of recomputing them.
  - **Generating a D6 tree:** about 720 hashes per key, so about 70 seconds at height 6 (64 keys) and about 18 minutes at height 10 (1,024 keys).
  - **So, on hardware:** small trees (height 6 or less, rotated more often), leaves kept on the device, and SHA-256 weighed again where the secure element accelerates it.
  - **Next:** measure on a real device before promising hardware support.
- Key generation on a device: tree height is nearly free on-chain, but whoever computes the root must generate every key. 2^20 keys with D6 is roughly 750 million hashes, which is minutes on a laptop and likely too slow for a hardware wallet. D10 makes small operation trees with rotation possible: a height-14 tree is about 12 million hashes. Open: the tree size the signer should default to, and when it should rotate.
- An independent reference implementation and test vectors, in Python or Rust. So far the tests only cross-check against a Solidity signer.
- **A stateless key for EIP-8288 (noted 2026-11-06, updated 2026-11-08).** EIP-8288 (draft, Buterin and Coratger, 2026-06-03) would let EIP-8141 frame transactions declare a leanSPHINCS signature as a dependency that mempool nodes aggregate into one recursive STARK. The signature stays off-chain. Each one costs about 33,000 gas: 3,000 for the dependency frame (`LEANSPHINCS_VERIFICATION_GAS`) and 30,000 for its share of the block's STARK (`LEANSTARK_VERIFICATION_GAS`, charged per dependency). Ours costs about 53k to verify, plus 5.7 KB of calldata. EIP-8288 names the Lean Ethereum verifier: leanVM's leanSPHINCS.
  - **leanVM's leanSPHINCS** (leanEthereum/leanVM, `doc/lean_sphincs` and `crates/signatures`, main at `8577d1e`, 2026-11-08):
    - It runs on Keccak-256 truncated to 16 bytes, as ours does.
    - Its parameters differ: three layers of 8 + 8 + 10 instead of one of 26, FIPS 205's 32-byte addresses, and a WOTS+C target sum of 128 instead of 120. Its 64 chains with w = 4 and its FORS of 24 trees of height 10 match ours.
    - A signature is 7,740 bytes, against our 5,684. A verification takes 515 Keccak-f permutations, against about 360 for ours.
    - Its Lean proof gives 127 bits of classical security up to 1.18 billion signatures.
    - So the same seed gives another public key, and our keys can't be EIP-8288 dependencies.
  - **Key layout:** EIP-8288 still lays the public key out as root ‖ public parameter, like ours. leanVM's crate writes PK.seed ‖ PK.root, FIPS 205's order. The two don't agree yet.
  - **The hash is a placeholder.** leanVM's README says "Keccak-256 is a placeholder: SHA2, BLAKE2s and BLAKE3 are actively considered." Which one wins decides the cost:
    - **Keccak:** the second key can also be verified on today's EVM, at somewhat more gas than ours (515 permutations against about 360, and 2 KB more calldata). It could take over from the current key in a new owner version.
    - **SHA2:** EVM verification costs about twice as much, since each hash is a call to the SHA-256 precompile, not an opcode (estimated, not measured).
    - **BLAKE2s or BLAKE3:** the EVM has neither (precompile 0x09 is BLAKE2b's compression function). Only EIP-8288 makes the key cheap, and members keep two keys: the keccak key stays the path on chains without EIP-8288.
  - **Our key in the meantime:** a signer could wrap a leanSphincs-keccak signature in a STARK (Consigny, ethresear.ch topic 25165). That rides as EIP-8288's other dependency kind, a STARK (scheme `0x11`, still reserved), at about 60,000 gas (30,000 for the frame, 30,000 for its share). For scale, ERC-8403's author proved a small key-set program on leanVM: a 162–235 KiB proof in 0.1–0.3 s on 12 cores (topic 26147).
  - **The idea:** when leanVM fixes its hash and parameters, derive a second stateless key in that version from the same recovery phrase, under its own label next to `winterlock.signer.stateless.v1` (member.py), and certify it with the leanSphincs-keccak key. Members keep their phrase, and the certificate shows that the new key is theirs, so moving to an EIP-8288 account needs no new backup and no new trust.
  - **What it needs:** a native signer for that version, and an owner or account that accepts the second key.
  - **When:** nothing to build until leanVM fixes its hash and parameters, and a fork or an L2 schedules EIP-8288. Any phrase made today can derive the key later.
  - **With device keys (notes/owner-v2.md):** in an EIP-8141 account, the EIP-8288 key needn't come from the phrase. It becomes a device key certified by the member key, and daily signatures then cost about 33,000 gas with no key trees.

**Accounts and chains**
- One address on every chain, and tree rotation: decided in D10, built and shown live on two testnets (above). D12 removed the log of used master keys. Still open: deploying on chains without Cancun opcodes, or with a different deterministic deployer; and bytecode that doesn't depend on the build directory (see 2026-11-05, D12, "Deployment").
- **Several devices per member (noted 2026-11-06, after JARDÍN, where each device registers its own key slot).** Today an owner holds one active tree per Safe, so a member signs from one device at a time, and a backup is either a cold copy of the phrase (promoted by a restore) or a separate owner.
  - **The idea:** the owner holds a few trees per Safe (2–4), one per device, each tagged with a device number and certified by the stateless key. The tree's keys derive from the device number too, so two active devices never share a key, even at the same nonce.
  - **What it adds:** an explicit revoke for a lost device's tree, signed by the stateless key or by the quorum. JARDÍN's slots can't be revoked.
  - **Costs:** a storage slot and a certificate (about 190k gas) per device, Safe and chain. The signer changes, and the enroll guard against an old device undoing a restore becomes "revoke the lost device" instead.
  - **When:** it changes WinterlockOwner's code, and so every owner's address, as does the deferring signature kind for viem (D14). Doing both in one new owner version pays that cost once.
- **The next owner version, built once (noted 2026-11-06).** Three changes each move every owner's address, so they belong in one version:
  - **The signature kind for viem (D14).**
  - **Several devices per member, as a root over authority leaves,** in the shape of ERC-8403 (Daniil Ankushin, Nethermind; ethresear.ch topic 26147): the owner stores one root per Safe over leaves of the form `keccak(id ‖ predicate)`, one per device tree, and a signature carries a membership proof next to its WOTS signature. Adding, rotating and revoking a device is one root write, signed by the stateless key or the quorum. The revoke reads the current root, ERC-8403's tier 2, so it works from the next block. Rules to keep: a fixed, small number of devices per member; only the stateless key or the quorum adds a device, never another device; a revoke removes a device whatever state its tree is in. The leaves also suit a future EIP-8141 account, which ERC-8403 targets.
  - **Alignment with a LeanSPHINCS standard.** A draft ERC, "LeanSPHINCS" (Antonio Sanso, with Matteo Vicari and Alessandro Baiocchi of RivaLabs in a fork; created 2026-07-28, not yet a pull request to ethereum/ERCs), sets out to fix one parameter set, the public-key and signature encodings, message domains and verification rules, and adds FORS+C as an optional stateful mode. It fixes none of them yet. The owner's address follows from the stateless key, so if the ERC settles an encoding or domain that differs from leanSphincs-keccak's, the owner version that follows it should adopt it. Until then, follow the draft and compare before freezing the next owner.
  - **Then:** reprice the version with the device proof (about 32 bytes per level) and the root write, and keep certified WOTS trees under the leaves; benchmarking FORS+C against them is a separate question.
  - **Design note (proposal, 2026-11-06):** [notes/owner-v2.md](https://github.com/winterlock-eth/winterlock/blob/pre-cleanup-2026-12/docs/notes/owner-v2.md). Working it through, it proposes device keys that don't hold the recovery phrase (otherwise revoking a device is pointless), a small table of devices instead of an ERC-8403 root, and the approved signature kind for viem. Decisions 1–3, 5 and 6 approved on 2026-11-06; the verifier per device dropped. **Phase 1 built on 2026-11-06** (the contracts and their tests, not deployed): see Measurements, "2026-11-06: Owner v2, contracts". **Phase 2, the signer, built the same day** (local chains only, with the viem check): "2026-11-06: Owner v2, signer". **Deployed on Sepolia and run live the same day:** "2026-11-06: Owner v2, live on Sepolia".
- **A signer without a terminal (noted 2026-11-06).** The Python signer needs a terminal; the first users outside the project sign on laptops and phones. Design note (proposal): [notes/signer-app.md](notes/signer-app.md). One Rust core (`no_std`) for the browser and an ESP32 board, a TypeScript app around it, Arbitrum One with play money. Python stays the reference, and its test vectors become the normative spec's.
- A recovery key: D11's stateless key is the recovery path, built and tested (above). Open: social or time-delayed recovery on top, as a separate module.
- Managing threshold accounts: changing members or the threshold currently means uninstalling and reinstalling the module. Open: a rotation function signed by the current quorum.
- Validator upgrades: the validator is immutable. Moving to a fixed version means installing the new module through an operation signed with the old one, then uninstalling the old one.
- Off-chain messages (ERC-1271 through `isValidSignatureWithSender`): built with the stateless key and an EIP-712 wrap (D11, above). Open: full ERC-7739 nested typed data, and on-chain pre-approval for high-value permits.
- 7579 details: Kernel v3.3 is done (see the integration notes). Still to do: Nexus and Safe7579, including whether they have an enable path like Kernel's and whether it asks with the account as the sender, so the same lock covers it; whether to refuse or support Kernel's replayable signatures for UserOperations; and the signer's confirmation flow for installing modules (Kernel's enable mode is refused by design). On Safe7579, an operation whose nonce doesn't name an installed validator falls back to the Safe's owners, so lock-down must replace the owners too.
- Classic Safes: a Safe-owner (EIP-1271) adapter from D1 is prototyped and tested on Safe v1.4.1 and v1.5.0 (see 2026-11-05, Safe owner spike), and works live on Sepolia with Safe's Transaction Service for transactions (see 2026-11-05, Safe owner, live on Sepolia). Safe's app shows such a Safe with no change (checked by hand). Members' owners are now cheap proxies (above). Messages follow D14, and the signer answers dapps over WalletConnect, live on Sepolia (2026-11-06). The owner signature kind for viem (D14) is built in owner v2 and the signer answers with it; viem accepts it live on Sepolia (2026-11-06, "Owner v2, live on Sepolia").

**Infrastructure**
- Bundler acceptance: answered for the hosted bundlers. Pimlico, Candide and Alchemy accept and include WOTS operations from a production Kernel on Arbitrum Sepolia (stage 2, above). Still open:
  - the shared (P2P) mempool
  - mainnet configurations, which may differ from testnet ones
  - Kernel's first operation on Alchemy (the CREATE2 rule): report it to ZeroDev or Alchemy, or deploy the account by an ordinary transaction
- The collection service (D8): its API, who may post proposals (spam), how private pending proposals are, and whether to reuse code from Safe's transaction service.
- Limits and abuse policy for the rescue bundler, how to fund it, and a legal check on sanctions screening (EU/Germany).
- The signer: software first, key derivation from a seed, tracking used slots. Hardware comes later.
- Calldata repricing: EIP-7976 is analysed above. Glamsterdam is live on Sepolia (measured above). Re-run `bench.sh` against its final pricing once Foundry's EVM supports it, since local benchmarks still use the old prices.

**Before real funds**
- An independent cryptographic review of the construction (tweaks, randomizer, target sum, nonce binding) and a security audit of the validator.
