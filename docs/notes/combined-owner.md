# The combined owner: design note (2026-12-06)

**Status:** contracts, tests and measurements built on the branch `combined-owner` (decisions.md, "2026-12-06: the combined owner"). Not yet tried on Sepolia; not in the app or on the board. Testnet only, unaudited.

## What it is

One Safe owner per member that combines the two owners on `main`:
- **from `ProtocolKeyOwner`:** a key that can be replaced at the same address. Both the old and the new key sign the replacement, and after the fork it can name the protocol's checker;
- **from `WinterlockOwner` v2:** devices, and per Safe and device a tree of one-time keys bound to the Safe's nonce.

In the words a member would see: the **main key (from your words)** and the **one-time keys (on your device)**. One-time keys sign everyday transactions. The main key can follow the protocol's parameters through an update. The owner's address, its place in the Safe, the devices and the trees all stay.

| | Main key | Device key (devices 1 to 3) | One-time keys |
|---|---|---|---|
| Comes from | the recovery phrase | the device's own seed | the main key's or a device's tree |
| Checked by | its verifier (replaceable) | the verifier its certificate names | the shared WOTS verifier |
| Signs | updates; device certificates and revocations; its own trees' certificates; messages | its device's tree certificates; messages | Safe transactions |
| Can be a claim after the fork | yes, except for updates | no | no |

`contracts/src/safe/CombinedOwner.sol`, `CombinedOwnerFactory.sol`, `contracts/src/protocol/StatelessVerifierAdapter.sol`.

## Every key is called one way

Every key, main or device, is a key with its verifier. The owner calls each verifier the way EIP-8141's proof frames call a contract verifier: `key | digest | proof`, which must succeed and return the word 1 (`ProofCheck`, as `ProtocolKeyOwner` does). The protocol's leanSPHINCS verifier (`LeanSphincsProtocolVerifier`) is called that way already.

SPHINCs-' verifiers, such as the leanSphincs-f one the app and the board use, have another interface. `StatelessVerifierAdapter` (371 bytes, no state, no owner) turns one into the other. It adds no cost: as a transaction, a leanSphincs-f verification through the adapter used 209,180 gas against 210,510 directly, because the raw encoding saves more calldata than the extra call costs. The adapter makes a call, so it can't run inside a proof frame. That doesn't matter here: claims are only for the main key, once it is of the protocol's type.

A key's signature, wherever a function or a Safe signature takes one, is `[0x01][proof]`. The main key's can instead be a claim, `[0x02]`.

## The five design questions

**1. What survives an update.** There is one `update`, with a `reset` flag inside the digest that both keys sign:

| `reset` | For | What stays | What ends |
|---|---|---|---|
| false | new parameters of the scheme, a key from the same words, naming a checker | the devices, their trees, the main key's trees, and confirmations they gave for transactions not executed yet | messages the old main key signed (they are checked against the current key) |
| true | a leaked main key | nothing the old key certified | the main key's trees and messages (its generation grows by one); every device and its trees and messages (each device is revoked and comes back with a certificate at its next generation) |

One flag rather than two functions: the checks are the same either way, and the board can show the flag as part of what it signs.

A reset revokes the devices by writing their state (up to three storage words). It does not use a counter that every transaction would read, so device transactions cost what they cost in v2.

**2. The verifier of device keys.** Each device has its own. The device's certificate names the verifier (`deviceDigest(device, generation, verifier, key)`), and the owner stores it with the device's state. An update of the main key leaves the devices on their verifiers. A device moves to a new key type with a new certificate at its next generation.

**3. Only the main key updates.** `update` checks the main key alone, and by signature, never by claim. Device keys sign only in their own domains: a device key's signature of an update digest counts for nothing (tested). The update digest has its own domain, so the board and the app can recognise an update and show it as one: keep or reset, the new verifier by name, the new key, the checker. That display is still to build.

**4. The first main key may be the app's leanSphincs-f key.** The factory deploys the owner with the adapter and the phrase's leanSphincs-f key as its first main key. The tests move it to the protocol key type (leanVM's leanSPHINCS) both with and without a reset, on Safe v1.4.1 and v1.5.0.

**5. WotsVerifier stays unchanged.** The owner calls the shared WOTS verifier exactly as v2 does, with the same encoding, the same parameter set and the same tree layout.

## Other choices

- **Claims.** Once an update names a checker, a claim stands in for the main key's signature in everything except updates: messages, device certificates and revocations, and certificates of its own trees. Device keys' claims never count.
  - The risk is a checker that answers wrongly. It could then certify a device, which is no more than it can already do by approving what the Safe is asked.
  - It still can't take the owner: updates need signatures, and the main key can revoke the device and replace the checker.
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
- **What an audit would cover:** this owner and its factory, `WotsVerifier` (behind `SharedWotsVerifier`), and one stateless verifier with the adapter (leanSphincs-f). The protocol's verifier joins when a main key moves to it.

## Limits

- **A leaked main key is a race.** Whoever updates first holds the owner. A member who loses the race needs the Safe's other owners to swap the owner out.
- **A broken scheme can't be fixed by its own key,** only by the Safe's other owners. An update helps when the parameters change, not when the scheme itself falls.
- **Updates are per chain,** like everything this owner checks. A leaked key has to be replaced on every chain. Where the owner isn't deployed yet, anyone can deploy it with its first main key, so it has to be deployed and reset there too.
- **Messages and Safe's Transaction Service:** a device's message signature is 4,715 bytes, so 4,812 as a confirmation, under the service's 5,000-byte cap. A main key of the protocol type signs 7,740-byte proofs, which don't fit. Messages then come from device keys or are approved on-chain.

## Costs

Measured in Forge (`test/integration/SafeCombinedOwner.t.sol`, `test_gas`): each call is a transaction of its own, with intrinsic gas and the calldata floor. Prague and Osaka rules give the same figures. 1-of-1 Safe v1.4.1; leanSphincs-f keys through the adapter; trees of height 4.

| Transaction | Gas | Calldata (bytes) |
|---|---:|---:|
| Enrol the main key's tree (leanSphincs-f) | 210,760 | 4,900 |
| Certify a device | 210,440 | 4,868 |
| Enrol a device's tree | 210,790 | 4,900 |
| Transfer, one-time key of the main key | 154,831 | 2,116 |
| Transfer, one-time key of a device | 154,929 | 2,116 |
| Transfer, WinterlockOwner v2 (member key's tree), for comparison | 152,729 | 2,116 |
| Update, leanSphincs-f to the protocol key, keep (two signatures) | 519,940 | 12,676 |
| Enrol the main key's tree (protocol key) | 333,430 | 7,972 |
| Update, naming a checker (one signature) | 334,800 | 8,004 |
| Update, reset with the same key (one signature) | 334,440 | 8,004 |

- **Transactions:** about 2,100 gas more than v2's member-key transfer, which is one cold storage read.
  - For the main key's trees, that read is the main key's generation, the price of being able to end those trees.
  - For a device's trees, it is the device's state, which v2's device trees read too.
  - Safe v1.5.0 is about 1,400 gas cheaper throughout.
- **Code:** 10,302 bytes for the implementation (v2: 8,182); 97 bytes per member's proxy.
- **Under Glamsterdam** (Sepolia): to be measured in the Sepolia trial. Its calldata floor of 64 gas per byte will dominate the updates and enrolments.

## Next

1. A Sepolia trial: an owner with a leanSphincs-f main key in a test Safe; a device; transfers; an update to the protocol key with keep; transfers; a reset.
2. The app: the main key, enrolment and updates; the board: device keys, and showing an update as one.
3. The exposure check recognises the owner.
