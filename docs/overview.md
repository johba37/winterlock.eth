# Winterlock in one page

**Winterlock gives a Safe owners whose signatures rest on hash functions alone, with the Safe, Safe's app and dapps working as before.** Hash-based signatures are the kind a quantum computer can't forge.

Every Ethereum account today rests on ECDSA, which a large quantum computer would break. The protocol can replace its own signatures in a hard fork, and may first turn ECDSA off (a freeze), but it can't swap anyone's keys for them: each Safe has to change its owners itself, and that takes time. Hash-based signatures rest only on the security of a hash function, the most conservative assumption on offer.

## How it works

```mermaid
flowchart LR
    words["12 words"] --> admin["Admin key<br/>(leanSphincs-f)"]
    admin -- "sets or empties<br/>slots 1 to 3" --> device["Device key, one per browser<br/>(leanSphincs-f)"]
    device -- "enrols, per Safe and chain" --> tree["Key tree<br/>one-time keys (WOTS),<br/>two per Safe nonce"]
    tree -- "signs" --> tx["Safe transaction"]
    device -- "signs" --> msg["Message or sign-in"]
    tx --> owner["Owner<br/>one per person"]
    msg --> owner
    owner -- "valid / invalid" --> safe["Safe<br/>counts k of n, unchanged"]
```

- **Each person has an owner contract,** listed in the Safe as that person's owner. When the Safe checks a signature, it asks the owner, which verifies the hash-based signature (EIP-1271).
  - The owner is a 45-byte proxy in front of one shared contract, **AdminOwner** (`contracts/src/safe/AdminOwner.sol`).
  - Its address follows from the person's first admin key, so it is the same on every chain.
- **The admin key** comes from the person's 12 words (ERC-8499). It signs nothing for a Safe; it only manages the owner's keys:
  - it sets each of three device slots to a device's key, or empties it;
  - it can replace itself, with the new key signing too, and if asked empty every slot at the same time.
  - Its operations are numbered and name no chain, so one signature applies on every chain where the owner exists.
  - It lives on an old Android phone kept offline (QR codes), on the board (USB), or, to try Winterlock, in the browser.
- **A device key** is what a browser signs with. Each browser makes its own from a random seed, and the admin key puts it in a slot. It signs two things:
  - for each Safe and chain, a tree of one-time keys, which then sign that Safe's transactions;
  - the Safe's messages for dapps: sign-in, Permit2 and other typed data.
  - Emptying or refilling a slot ends everything its earlier key signed, at once, on every Safe: trees and messages alike.
- **One-time keys sign transactions.** The extension's trees have height 10: 1,024 keys for 512 Safe nonces, two per nonce. A key signs for one nonce only, and once that nonce has executed, its key is useless. The extension records each key in its key log before the signature leaves it.
- **Safe's contracts, Transaction Service and app are unchanged.** People propose and confirm through Safe's service; anyone can execute.
- **The relayer** sends the transactions, since a Safe whose owners are all hash-based has no ordinary key to pay gas with. The Safe pays it back through Safe's own gas refund, in USDC or ETH.

## Numbers

Safe v1.4.1, Foundry under Prague pricing, each call its own transaction (`contracts/test/integration/SafeAdminOwner.t.sol`, `test_gas`; Safe v1.5.0 within about 1,300 gas):

| | Gas | Calldata |
|---|---|---|
| ETH transfer from a 1-of-1 Safe, tree height 4 | 149,394 | 2,180 B |
| One owner's transaction signature, at the extension's height 10 | about 71,000; an ECDSA owner's: about 6,000 | 1,832 B; ECDSA: 65 B |
| Each tree level more | about 340 | 24 B |
| A person's owner (the proxy), once per chain | 108,747 | 160 B |
| A device key into a slot (`setSlot`) | 254,862; a slot set again: 218,558 | 4,900 B |
| A device's first tree for a Safe (`enroll`) | 230,430; a later tree: 213,402 | 4,900 B |
| Another admin key (`update`, two signatures) | 396,860 | 9,572 B |
| AdminOwner's code, once per chain for everyone | 675,219 | 2,937 B |

- **A signature's cost in a transaction** comes from the refund's gas table (`app/src/lib/refund-gas.ts`), measured in `contracts/test/integration/SafeRefundGas.t.sol`.
- **Messages** (`contracts/test/integration/SafeAdminOwnerMessages.t.sol`): a device key's signature makes a 4,885-byte entry in Safe's Transaction Service, under its 5,000-byte cap. A dapp's check of it, an `eth_call`, costs 154k gas on Safe v1.5.0 and 174k on v1.4.1. Sign-in with Ethereum and Permit2 accept it; tokens whose permit accepts only ECDSA can't. Details in [notes/safe-messages.md](notes/safe-messages.md).

## Live on Sepolia

- **The contracts:** AdminOwner and its two verifiers, at the addresses in the [README](../README.md#how-it-works). The verifiers' addresses depend only on their code, so they will be the same on every chain.
- **The browser extension** (release `extension-v0.1.0`, Chromium): setup with the admin key on an offline phone or on the board, joining a team's Safe, and proposing, confirming and sending through the relayer.
- **The board** (firmware `board-v0.2.0`, an ESP32 with a small screen and two buttons) as the admin device over USB, flashed from the site's board page.
- **The Android admin app** for an offline phone. Tested on an old phone; not released yet.
- **The relayer,** paid back by the Safe's own refund; a full trial on Sepolia passed.
- **The exposure check** at [winterlock.eth/check](https://winterlock.eth.limo/check/): how a wallet or a Safe stands against an attacker who can derive private keys from public keys.
- **On main, not released yet:**
  - the admin key in the browser, to try Winterlock without a device;
  - a 1-of-1 Safe for one person, created by the relayer (the "Winterlock Wallet");
  - dapps through EIP-6963 and WalletConnect, with messages for 1-of-1 Safes;
  - a Safe's owners and threshold: adding, removing or swapping an owner and changing the threshold from the extension, sent at once in a 1-of-1 Safe and proposed otherwise, and such a proposal from Safe's app shown in plain words before this browser confirms it;
  - the board and the phone signing as a new admin key;
  - taking a lost browser's key out of its slot.

## Proofs and tests

- **Machine-checked proofs in Lean** are about the bytecode of both verifiers and of AdminOwner, and about a model of the signers' key logs. AdminOwner's proof takes its verifiers' answers as an assumption (joining the proofs is [#22](https://github.com/winterlock-eth/winterlock/issues/22)) and covers Prague to BPO2, not yet Amsterdam. What each proves, and what it assumes, is in [claims.md](claims.md).
- **Tests** run on Safe v1.4.1 and v1.5.0, including after a freeze that turns off `ecrecover`: transfers, admin operations and messages keep working, since none of the owner's checks calls it.

## Security, briefly

- **Hash functions only** (keccak). No ECDSA key controls an owner.
- **One-time keys can't be silently reused.** Keys are tied to Safe nonces, and the extension records each key in its key log before the signature leaves it. The board records each admin operation's number the same way.
- **A device key has a budget:** the extension stops a device key at 20,000 enrolments and Safe messages, the number leanSphincs-f is rated for (about 31,500, estimated).
- **Whoever controls a browser controls its device key,** and with the admin key in that browser, the owner. A lost browser's key is taken out with the admin key.
- **Strength:** NIST category 1 overall, set by leanSphincs-f's 16-byte hashes. The one-time keys use 24-byte hashes.
- **Not audited.** Testnet only.
- **Found a vulnerability?** Report it privately: see [SECURITY.md](../SECURITY.md).

## Not yet

- **Moving the admin key** from the browser to the phone or the board ([#14](https://github.com/winterlock-eth/winterlock/issues/14)).
- **Messages for team Safes** from the extension: it signs messages for 1-of-1 Safes only.
- **A new tree before the old one runs out** ([#16](https://github.com/winterlock-eth/winterlock/issues/16)), and, for a device key's budget, **showing the count, a warning before the stop, and a new device key in good time** ([#42](https://github.com/winterlock-eth/winterlock/issues/42)).
- **Sending without the relayer** ([#11](https://github.com/winterlock-eth/winterlock/issues/11)), and **a post-quantum account for the relayer,** whose own key is ECDSA and would stop working after a freeze ([#38](https://github.com/winterlock-eth/winterlock/issues/38)).
- **AdminOwner's proof on Amsterdam,** an audit, and mainnet.

The earlier owners (owner v2, the combined owner), the Kernel validator, the protocol key owner and the EIP-8141 frame accounts are at the tag [`pre-cleanup-2026-12`](https://github.com/winterlock-eth/winterlock/tree/pre-cleanup-2026-12); [findings.md](findings.md) has their numbers.

## Terms

- **Owner:** a person's proxy in front of AdminOwner, the address listed in the Safe.
- **Admin key:** the leanSphincs-f key from the person's 12 words. It manages the device slots and can replace itself.
- **Admin device:** where the admin key lives: an offline Android phone, the board, or the browser.
- **Device key** (also slot key): a leanSphincs-f key a browser makes from its own random seed, in one of the owner's three slots. It enrols key trees and signs messages.
- **Setting:** the number of the admin operation that filled a slot. Trees and messages count only while their slot keeps that setting.
- **Key tree:** one-time keys for a range of one Safe's nonces on one chain, enrolled by a device key.
- **Key log:** a signer's record of the keys it has used, written before a signature leaves it.
- **leanSphincs-f:** the stateless, many-time hash-based signature the admin and device keys use: a keccak version of leanSPHINCS from the SPHINCs- project, with 4,660-byte signatures.

## Where next

- [README](../README.md): the files, how to build and test, and the contracts on Sepolia.
- [claims.md](claims.md): what is proved and what is tested, claim by claim.
- [decisions.md](decisions.md): every decision and measurement, in order.
- [findings.md](findings.md): what building the earlier prototypes showed, with the numbers.
- Notes on [messages](notes/safe-messages.md) and [WalletConnect](notes/walletconnect.md).
