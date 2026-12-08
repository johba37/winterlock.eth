# The combined owner: design note (2026-12-06)

**Status:** contracts, tests and measurements on the branch `combined-owner` (decisions.md, "2026-12-06: the combined owner"). Ran on Sepolia on 2026-12-06 (`contracts/bench/combined/trial.py`). Not in the app or on the board yet. Testnet only, unaudited.

## What it is

One Safe owner per member that combines the two owners on `main`:
- **from `ProtocolKeyOwner`:** a key that can be replaced at the same address. Both the old and the new key sign the replacement, and after the fork it can name the protocol's checker;
- **from `WinterlockOwner` v2:** devices, and per Safe and device a tree of one-time keys bound to the Safe's nonce.

In the words a member would see: the **main key (from your words)** and the **one-time keys (on your device)**. One-time keys sign everyday transactions. The main key can follow the protocol's parameters through an update. The owner's address, its place in the Safe, the devices and the trees all stay. The third kind, the device key, still needs a name for members; "device key (made on the device)" is a candidate.

| | Main key | Device key (devices 1 to 3) | One-time keys |
|---|---|---|---|
| Comes from | the recovery phrase | the device's own seed | the main key's or a device's tree |
| Checked by | its verifier (replaceable) | the verifier its certificate names | the implementation's WOTS verifier, WotsVerifierD6 |
| Signs | updates; device certificates and revocations; its own trees' certificates; messages | its device's tree certificates; messages | Safe transactions |
| Can be a claim after the fork | yes, except for updates | no | no |

`contracts/src/safe/CombinedOwner.sol`, `ICombinedOwner.sol`, `CombinedOwnerFactory.sol`, `contracts/src/LeanSphincsFVerifier.sol`, `contracts/src/protocol/StatelessVerifierAdapter.sol`.

## Every key is called one way

Every key, main or device, is a key with its verifier. The owner calls each verifier the way EIP-8141's proof frames call a contract verifier: `key | digest | proof`, which must succeed and return the word 1 (`ProofCheck`, as `ProtocolKeyOwner` does). The protocol's leanSPHINCS verifier (`LeanSphincsProtocolVerifier`) is called that way already.

SPHINCs-' verifiers, such as the leanSphincs-f one the app and the board use, have another interface. `StatelessVerifierAdapter` (371 bytes, no state, no owner) turns one into the other. It adds no cost: as a transaction, a leanSphincs-f verification through the adapter used 209,180 gas against 210,510 directly, because the raw encoding saves more calldata than the extra call costs. The adapter makes a call, so it can't run inside a proof frame. That doesn't matter here: claims are only for the main key, once it is of the protocol's type.

Since 2026-12-08 the app's keys name `LeanSphincsFVerifier` (1,284 bytes) instead: a leanSphincs-f verifier that takes `key | digest | proof` itself and agrees with the adapter in front of `LeanSphincsFAsm` on every signature its tests try (`contracts/test/LeanSphincsFVerifier.t.sol`). It was written so that its bytecode could be proved to match a Lean specification of the scheme; it costs about 48,500 gas more per signature (docs/decisions.md, "2026-12-08: LeanSphincsFVerifier, the key verifier under the combined owner"). The adapter stays for the first build's owners and for other SPHINCs- verifiers.

A key's signature, wherever a function or a Safe signature takes one, is `[0x01][proof]`. The main key's can instead be a claim, `[0x02]`.

## The five design questions

**1. What survives an update.** There is one `update`, with a `reset` flag inside the digest that both keys sign:

| `reset` | For | What stays | What ends |
|---|---|---|---|
| false | new parameters of the scheme, a key from the same words, naming a checker | the devices, their trees, the main key's trees, and confirmations they gave for transactions not executed yet | messages the old main key signed (they are checked against the current key) |
| true | a leaked main key | nothing the old key certified | the main key's trees and messages (its generation grows by one); every device and its trees and messages (each device is revoked and comes back with a certificate at its next generation); device certificates and revocations the old key signed and nobody sent yet |

One flag rather than two functions: the checks are the same either way, and the board can show the flag as part of what it signs.

A reset revokes the devices by writing their state (up to three storage words). It does not use a counter that every transaction would read, so device transactions cost what they cost in v2.

Device certificates and revocations bind the main key's generation as well as the device's. Without it, a reset that keeps the key would leave a certificate the key signed earlier, and nobody sent, valid after the reset: a member tricked into certifying an attacker's key, who resets on noticing, would still lose the device slot when the attacker sends the certificate afterwards. (Found in review; a reset to a new key ended such certificates already, since they are checked against the current key.) Tree certificates and messages bind the generation of the key that signs them, which a reset changes too.

**2. The verifier of device keys.** Each device has its own. The device's certificate names the verifier (`deviceDigest(mainGeneration, device, generation, verifier, key)`), and the owner stores it with the device's state. An update of the main key leaves the devices on their verifiers. A device moves to a new key type with a new certificate at its next generation.

**3. Only the main key updates.** `update` checks the main key alone, and by signature, never by claim. Device keys sign only in their own domains: a device key's signature of an update digest counts for nothing (tested). The update digest has its own domain, so the board and the app can recognise an update and show it as one: keep or reset, the new verifier by name, the new key, the checker. A device certificate needs the same care: the device, its key and its verifier by name. A verifier that accepts everything would give that device's trees and messages away, as a wrong checker would give the main key's. That display is still to build.

**4. The first main key may be the app's leanSphincs-f key.** The factory deploys the owner with the leanSphincs-f key verifier (`LeanSphincsFVerifier` since 2026-12-08, the adapter before) and the phrase's leanSphincs-f key as its first main key. The tests move it to the protocol key type (leanVM's leanSPHINCS) both with and without a reset, on Safe v1.4.1 and v1.5.0.

**5. WotsVerifier stays unchanged.** The owner calls the shared WOTS verifier exactly as v2 does, with the same encoding, the same parameter set and the same tree layout. Since 2026-12-07 it calls WotsVerifierD6 instead (docs/decisions.md, "2026-12-07: the combined owner on WotsVerifierD6"), in its third version, v3, since the same day ("2026-12-07: WotsVerifierD6 v3 under the combined owner"). WotsVerifierD6 has the same interface and gives the same root for parameter set D6, the only set the implementation takes. It was written so that its bytecode could be proved to match a Lean specification of the scheme. For v3's bytes, `formal/wots-evm` proves that every successful call returns the specification's root, and that, from Shanghai on, every call that passes the input checks and has at least 49,843 gas plus 261 per path level succeeds and uses exactly that. The verifier computes the root; the owner compares it, and the proof doesn't cover the owner.

## Other choices

- **Claims.** Once an update names a checker, a claim stands in for the main key's signature in everything except updates: messages, device certificates and revocations, and certificates of its own trees. Device keys' claims never count.
  - The risk is a checker that answers wrongly, for instance because the opcode or the protocol verifier's address changed after it was named. While it is named, it can approve whatever the Safe asks of this owner.
  - What it certified outlasts it. A device or a tree of the main key's certified through a wrong claim stays after the checker is replaced with `reset = false`, unlike in `ProtocolKeyOwner`, where replacing the checker ends it. **After a checker has answered wrongly, the remedy is an update with `reset = true`,** which ends both.
  - It can't take the owner: updates need signatures.
  - Claims could be refused for device certificates alone. Not done: a tree certificate by claim outlasts the checker just as long, what the Safe approved meanwhile (a new owner, say) outlasts it longer, and the reset is the remedy in each case.
- **Code size.** `CombinedOwner.sol` is compiled with 200 optimizer runs, the rest of the project with 1,000,000 (`foundry.toml`).
  - At 1,000,000 runs the implementation was 10,302 bytes, and on Sepolia its deployment used 16,152,631 gas of the 16,777,216 a transaction may use (EIP-7825), nearly all of it for its new state at 1,530 gas a byte (EIP-8037).
  - At 200 runs it is 8,747 bytes, and a transfer costs about 185 gas more (0.1%).
  - A contract that can't be deployed in one transaction on some chain can't be used there at all, and the bytecode fixes every member's address. So the margin counts for more than the gas.
  - solc compiles a file together with everything it imports, so the factory and the tests import `ICombinedOwner` rather than the contract, and the tests deploy it from its artifact. They test the bytecode that gets deployed.
- **The address** follows from the first main key and its verifier: `[verifier: 20][key: 32]` in the proxy's code, created with CREATE2. A member's combined owner is therefore a new owner, different from its v2 owner and from its standard owner.
- **The main key's generation** has 16 bits (65,535 resets), the same width a tree stores for a device's generation.
- **Signatures:**

  | Kind | Layout |
  |---|---|
  | Transaction, slot 0 or 1 | `[slot][device][safe: 20][SafeTx: 320][WOTS signature][path]`, as in v2 |
  | SafeMessage, by a key | `[0x02][device][safe: 20][keccak256(message): 32][0x01][proof]`, or `[0x02]` in place of `[0x01][proof]` for the main key's claim |
  | SafeMessage, approved | `[0x03][safe: 20][keccak256(message): 32]`, as in v2 |

- **Storage:**
  - one word with the main key's verifier, the number of updates and the main key's generation;
  - one word each for the checker and the key;
  - two words per device: its key, and its verifier, active flag and generation;
  - one word per Safe and device for its tree, as in v2.
- **What an audit would cover:** this owner and its factory, `WotsVerifierD6` v3 (whose bytecode the proof in `formal/wots-evm` is about), and the leanSphincs-f key verifier `LeanSphincsFVerifier` (whose bytecode the proof in `formal/lsf-evm` is about). The proofs cover the two verifiers' bytes, not the owner. The protocol's verifier joins when a main key moves to it.

## Limits

- **A leaked main key is a race.** Whoever updates first holds the owner. A member who loses the race needs the Safe's other owners to swap the owner out.
- **A broken scheme can't be fixed by its own key,** only by the Safe's other owners. An update helps when the parameters change, not when the scheme itself falls.
- **Updates are per chain,** like everything this owner checks. A leaked key has to be replaced on every chain. Where the owner isn't deployed yet, anyone can deploy it with its first main key, so it has to be deployed and reset there too.
  - Each reset to a new protocol key is one transaction with two signatures: 642,370 gas and 15,748 bytes of calldata under today's mainnet rules (Forge), 1,022,872 gas on Sepolia under Glamsterdam's.
  - One digest for every chain would let anyone send one signed reset everywhere, but it would also widen what one wrong signature does. v2 chose per chain for device certificates, and this owner keeps it.
- **The one-time keys' parameters belong to the implementation.** Their parameter set and the WOTS verifier are immutables of the implementation, and the address follows from the implementation. New WOTS parameters mean a new implementation, a new owner address, and a `swapOwner` in each Safe. "The address stays when the parameters change" holds for the main key's and the device keys' types, not for the one-time keys'.
- **Messages and Safe's Transaction Service:** a device's message signature is 4,715 bytes, so 4,812 as a confirmation, under the service's 5,000-byte cap. A main key of the protocol type signs 7,740-byte proofs, which don't fit. Messages then come from device keys or are approved on-chain.
  - A member whose only key is the main key (a board without a device key, say) loses messages through the service once the main key is of the protocol type. Such a member needs a device key of a smaller type, which may live on the same board.

## Costs

Two measurements. Each call is a transaction of its own, with intrinsic gas and the calldata floor.
- **Forge** (`test/integration/SafeCombinedOwner.t.sol`, `test_gas`), under today's mainnet rules (Prague and Osaka give the same figures): Safe v1.4.1, leanSphincs-f keys through the adapter, trees of height 4.
- **Sepolia** (`bench/combined/trial.py`, 2026-12-06), under Glamsterdam's rules: SafeL2 v1.4.1, whose events repeat the signatures; trees of height 10 (16 more calldata bytes per level); transfers to an address that exists.

| Transaction | Forge gas | Sepolia gas | Calldata (bytes, Forge / Sepolia) |
|---|---:|---:|---:|
| Enrol the main key's tree (leanSphincs-f) | 210,760 | 328,600 | 4,900 |
| Certify a device | 210,650 | 374,482 | 4,868 |
| Enrol a device's tree | 210,790 | 328,600 | 4,900 |
| Transfer, one-time key of the main key | 155,018 | 187,993 | 2,116 / 2,244 |
| Transfer, one-time key of a device | 155,110 | 188,063 | 2,116 / 2,244 |
| Transfer, WinterlockOwner v2 (member key's tree), for comparison | 152,729 | | 2,116 |
| Update, leanSphincs-f to the protocol key, keep (two signatures) | 519,940 | 826,264 | 12,676 |
| Enrol the main key's tree (protocol key) | 333,430 | 525,208 | 7,972 |
| Update, naming a checker (one signature) | 334,800 | | 8,004 |
| Update, reset with the same key (one signature) | 334,440 | 527,256 | 8,004 |
| Update, reset to another protocol key (two signatures) | 642,370 | 1,022,872 | 15,748 |

- **Transactions:** about 2,300 gas more than v2's member-key transfer: one cold storage read (2,100), and the build for size (about 185).
  - For the main key's trees, that read is the main key's generation, the price of being able to end those trees.
  - For a device's trees, it is the device's state, which v2's device trees read too.
  - Safe v1.5.0 is about 1,400 gas cheaper (153,602 for the main key's tree).
- **Under Glamsterdam,** updates, certificates and enrolments cost about 1.6 times as much as in Forge, and transfers about 1.2 times (with longer paths). A certificate costs more than an enrolment of the same size; it writes two new storage words where an enrolment writes one. The Safe's first transfer cost 285,917; the table has later ones.
- **Code:** 8,747 bytes for the implementation (v2: 8,182); 97 bytes per member's proxy.
- **Deployment on Sepolia:** the implementation 13,757,348 gas (at 1,000,000 runs: 16,152,631), the factory 2,865,256, a member's owner 369,233, the adapter 790,323.

## Open questions

- **The device key's name** for members (see "What it is").
- **Safe's 4337 module:** a Safe run through it can't use this owner, as with v2: the module's operation hash is none of the owner's signature kinds.

## Next

1. The app: the main key, enrolment and updates.
2. The board: device keys, a device key for members with only a board (for messages), and showing updates and device certificates as what they are.
3. The exposure check recognises the owner.
