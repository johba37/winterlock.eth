# Public-key exposure check

How the keys that can sign for a wallet or a Safe would stand against an attacker able to derive a private key from its public key. A small TypeScript library on viem, and a static lookup page built on it. It only reads: no wallet, no signature, no server of its own.

Such an attacker could have a quantum computer, or a better classical attack on elliptic curves. The check doesn't say whether one exists; it says which keys would be open to one. An ECDSA key is open to such an attack only once its public key is known, and its public key becomes known when it signs. The check says, for each owner of a Safe, whether that has happened as far as it can see, and what that means for the Safe's threshold. Any other address is read as one signer. There is no score and no date: it says what it checked, what it found and what it couldn't check.

## The model

**Each owner** gets one of four classes:

| Class | Owner | Evidence |
|---|---|---|
| **Exposed** (elliptic-curve key) | A key (no code) that has sent a transaction on this network | its transaction count |
| | A key with a signature that shows its public key on any of this Safe's transactions (executed or queued) or messages at Safe's Transaction Service | the service's `signatureType`: `EOA`, `ETH_SIGN` or `SECP256R1` |
| | A key with an EIP-7702 delegation | signing the delegation showed its public key; the key still signs on its own |
| | A key whose private key is published: the default accounts of Hardhat and Anvil, Ganache (`-d`) and Truffle Develop, the BIP-39 test phrase "abandon … about", the keys 1 to 10 (`src/lib/devkeys.ts`, each address derived again in `test/devkeys.test.ts`) | the list it is on; the result names it "Private key known" with the red signal, whether or not it has signed |
| | Safe's passkey signer (`SafeWebAuthnSignerProxy` of factory v0.2.0 or v0.2.1) | its P-256 public key is in its code |
| | Safe's shared passkey signer (v0.2.1), set up for this Safe | its P-256 public key is in the Safe's storage |
| **Not known to be exposed** (elliptic-curve key) | A key with no such evidence | none found. It may have signed on another network, for another Safe or off-chain: absence of evidence isn't safety |
| **Hash-based** | A Winterlock owner, v3 (for leanSphincs or leanSphincs-f keys) or the earlier v2 and v1: a 77-byte clone of its version's pinned implementation at the address its version's pinned factory gives its member key | `winterlockOwnerOf`, a port of `member_key_of` in `core/src/owner.rs`, tested against the core's vectors (v3), `contracts/test/fixtures/owner-f-core.json` (v3, leanSphincs-f), `test/vectors/owner-v2.json` (frozen from commit 3aaf162) and the creation code the signer pinned for v1 (`test/vectors/owner-v1.json`, from commit 357c25f) |
| | A standard owner (`SphincsOwnerAccount` of the SPHINCS- project) of a known build, whose verifier has the code of a known leanSphincs verifier and which has no frame module | `standardOwnerOf` and `statelessVerifierOf` in `standard.ts`, tested against `test/vectors/standard-owner.json` (each build's code and its Sepolia deployments) |
| | A combined owner (the app's owner since 2026-12-07): a 97-byte clone of a pinned implementation, then its first main key's verifier and key, at the address that implementation's pinned factory gives them; its main key now (`mainKey()`) and every active device key (`devices(1..3)`) name a known verifier (the leanSphincs-f key verifier LeanSphincsFVerifier, or before it the adapter of the leanSphincs-f verifier), and it names no checker | `combinedOwnerOf`, a port of `first_main_key_of` in `core/src/combined.rs`, and `combinedVerifierOf` in `combined.ts`, tested against `contracts/test/fixtures/combined-core.json` and the verifiers' pinned creation code |
| | An AdminOwner (the browser extension's owner since release 0.1.0): the 45-byte ERC-1167 proxy to AdminOwner's pinned code; its admin key now and every filled device slot, read from its storage (it has no view functions: words 0 and 1, then 2s and 2s + 1 for slot s), name a known verifier (LeanSphincsFVerifier, or the adapter the combined owner's keys may name). Its trees' one-time keys go to WotsVerifierD6, which its code pins | `isAdminOwner` and `adminFactsOf` in `admin.ts`, tested in `test/admin.test.ts` against the core's pins and address vector (`core/src/admin.rs`) |
| **Can't tell** | Any other contract; a standard owner whose verifier isn't a known one, or which has a frame module; a combined owner with a key whose verifier isn't a known one, or which names a checker (its answer counts as the main key's signature); an AdminOwner whose admin key or a filled slot names a verifier that isn't a known one; the shared passkey signer not set up for this Safe; a Safe in a cycle, deeper than the depth limit or past the cap on Safes read; an owner the RPC endpoint didn't answer for | |

**A Safe among the owners** is read in turn, and counts by its own verdict: Exposed as exposed, Exposed as owners sign as not known to be exposed, Protected as hash-based, Can't tell as can't tell.

**The verdict**, for a Safe with threshold t, where V is the owners that sign with elliptic-curve keys (exposed or not) and U the ones the check can't classify, in this order:

1. **Can't tell** if the proxy or the singleton isn't one of Safe's official contracts on this network (the owners and threshold may then mean nothing), or the threshold is 0.
2. **Exposed** if at least t owners are exposed: an attacker able to derive private keys could sign for them and move the funds without anyone signing. It stands whether or not modules are enabled.
3. **Exposed as owners sign** if |V| >= t: each signature exposes a key. This too stands with modules.
4. **Protected by hash-based owners** if |V| + |U| < t and no module is enabled: every set of signatures that reaches the threshold includes a hash-based owner.
5. **Can't tell** otherwise: |V| < t <= |V| + |U|, or a module is enabled. Modules are listed, not analysed.

The guard, the module guard (Safe 1.5.0) and the fallback handler are reported as information.

**What would change the verdict** comes with it: how many of the elliptic-curve or unclassified owners would have to be hash-based for the threshold to be out of their reach ("with 2 of these 3 owners hash-based, the threshold could no longer be reached without a hash-based owner"), the threshold that would do the same with the owners as they are, the modules, and, for a protected Safe, what would undo it.

**An address that isn't a Safe** is read as one signer and gets the class it would have as an owner, without a threshold or a rotation state: a key by its transaction count on this network, a key with an EIP-7702 delegation, a Winterlock, combined or standard owner, a passkey signer, or a contract the check doesn't recognise ("Can't tell"). An address with no code and no transaction reads as "Not known to be exposed", with the note that a Safe or another smart account at that address isn't deployed on this network. For an exposed key the answer names what would change it, an address whose key has never signed, and says that the check doesn't judge whether that is needed today. For a key, delegated or not, the report also lists the Safes Safe's Transaction Service has with it as an owner (`signsFor`, the service's word): the finding "Same key elsewhere".

**Key rotation** is reported next to the verdict. With owners that are plain keys, the best verdict is "Exposed as owners sign", and it is the same for a Safe that keeps its signers and for one that removes them as they sign. The rotation state tells the two apart, from the Safe's executed transactions at Safe's Transaction Service. For each one with a key signature (`EOA`, `ETH_SIGN` or `SECP256R1`) the check takes the owners that signed and the owners the transaction removes: a `removeOwner` or `swapOwner` call to the Safe, alone or inside a `multiSend` the Safe runs by delegatecall, decoded from the transaction's `to`, `data` and `operation`. A transaction that failed inside the Safe removes nobody. The streak is how many of the latest of these transactions, in a row, removed every owner that signed them. In this order:

1. **Can't tell** if the Safe isn't made of Safe's official contracts.
2. **Reuses its keys** if an owner of any kind is exposed: a key that has shown its public key is still an owner.
3. **No plain keys to rotate** if no owner is a key.
4. **Can't tell** if the service couldn't be read.
5. **No key has signed yet** if no executed transaction with a key signature was found.
6. **Rotates its keys** if the streak is 2 or more, or covers every such transaction read.
7. **Keys replaced, not rotated** otherwise: only the latest transaction removed its signers (a one-time replacement), or the signers were removed in a way the history doesn't show.

The present decides before the history does: "Rotates its keys" always means that no owner is known to be exposed, whatever was decoded. It is not a protection: from the moment an owner signs until the transaction is included, its public key is known while it can still sign. A rotation done by a module (a key held in the module and replaced with each operation) isn't seen: such a Safe is "Can't tell" by its module.

## What it reads, and its limits

- **The chain**, through one RPC endpoint, all at one block (two behind the latest, so that every node behind a load balancer has it): the Safe's code and singleton (storage slot 0), owners, threshold, nonce, the first 10 modules, guard, module guard and fallback handler slots; each owner's code and transaction count; the passkey signer's configuration and its factory's `getSigner`; the Safe's native balance and its balances of the tokens in `src/lib/chains.ts`. JSON-RPC batches keep this to a few requests.
- **Safe's Transaction Service**, for a key looked up on its own: `GET /api/v2/owners/{address}/safes/`, one page of 200. For a Safe, only when it has a key owner that hasn't sent a transaction (the chain settles every other owner): `GET /api/v1/safes/{address}/` (404 for a Safe it doesn't know; the lists below would answer an empty page), then `GET /api/v2/safes/{address}/multisig-transactions/` and `GET /api/v1/safes/{address}/messages/`, at most 5 pages of 200 each, latest first (so the rotation state of a Safe with more than 1,000 transactions covers its latest 1,000), one request every 600 ms.
- **Nesting:** Safes owning the Safe are followed 3 levels deep, 10 Safes in all; a cycle stops at the Safe already on the path.
- **CCIP-Read is off** (EIP-3668): the check makes its own viem client on the caller's endpoint, so a contract it reads can't make it fetch a URL of the contract's choosing.
- **Every limit hit is in the report** (`limits`): pages not read, the service unreachable, rate-limited or without a record of the Safe, Safes not read, modules beyond the first page.
- **Never covered:** what modules, a guard or the fallback handler can do; token approvals; signatures on other networks, for other Safes or off-chain (a key has the same address on every network); whether the signatures the service lists are genuine (it is taken at its word).
- **Not recognised:** the full-contract Winterlock owners from before the proxies (commit fdf67c8, 7,114 bytes each, on the Sepolia Safe `0x5B81...86B2`), whose creation code no file in the repository pins: they count as "can't tell". Safe4337Module counts as a module like any other.

## The facts it relies on

Checked on 2026-11-16; `test/live.test.ts` re-checks the derived ones.

- **Safe's Transaction Service** (6.14.0 on all six networks): paths, the 200-per-page cap and the `signatureType` values from its source (`safe-global/safe-transaction-service`, `safe-global/safe-eth-py`'s `SafeSignatureType`) and live answers. Reads need no API key and are allowed from any origin; without a key the service allows 2 requests per second (Safe's documentation) and 5,000 per window (its `X-RateLimit-Limit` header). A transaction is returned only if trusted, which every transaction with an owner's signature is.
- **The transaction list, for the rotation state** (live Sepolia service, 2026-12-05): each transaction in the v2 list carries `nonce`, `isExecuted`, `isSuccessful`, `to`, `data` and `operation`, and the list comes latest nonce first. A transaction executed without the service still appears with its signers: the service reads them from the chain.
- **Official Safes:** singleton addresses per network from `safe-global/safe-deployments` (1.0.0 to 1.5.0; 1.0.0 to 1.2.0 only on Ethereum and Gnosis). Proxy code: each official factory's proxy, deployed in an `eth_call` (`proxyCreationCode()` plus the singleton) on Ethereum; for 1.0.0 to 1.3.0 this matches the factory's `proxyRuntimeCode()`, and the factories' code hashes match safe-deployments'.
- **Winterlock owner v1:** its implementation `0xC4Aa38F766020e66136cd6cb1c547CeCAd175f2e` and factory `0x13D4cB5F9A9D076dB123CE8Eb5f404e2FA01fEa5` derive from the creation code the Python signer pinned for v1 (`git show d2dda10:signer/winterlock_signer/contracts.json`), as `docs/decisions.md` records them. The v1 contract has hash-based paths only: one-time WOTS keys and the stateless verifier, no admin and no upgrade.
- **The combined owner:** two builds. The current one, the implementation `0xCD9685C872d2a9BBB66d45177504f0e7F4dA1106` and the factory `0xAac3ef1FA8e9F5bCd2Ec9B781A40688dbE2eC9c9`, checks one-time keys with WotsVerifierD6 v3 (`0xE26788f72565bFf28a5Cc7a34a82585203E8e6d2`); these and the key verifier LeanSphincsFVerifier `0x065259C4799A415065184B1e4d622517859A2adf` (since 2026-12-08) are the core's pins (`core/src/combined.rs`), which `test/combined.test.ts` compares with the contracts' fixture. Before it, the app's keys named the adapter `0xDba932c1D13f052770414C47D6d6c35a2348529f` (in front of LeanSphincsFAsm), as the first build's owners still do; the check knows both; `test/live.test.ts` reads the app's live-run owners on it: `0x84B09d93781EB6400d705278be0eaD9b0B937BB3`, with LeanSphincsFVerifier, in the Sepolia Safe `0x6852...6c0B` (2026-12-08), and `0xd2Fa132B6506914Fa75DE683920f96359E662692`, with the adapter, in `0x9392...6f9c` (2026-12-07). A build on WotsVerifierD6's first version (implementation `0x60F7...89aC`) served only test runs and isn't known. The first build, the implementation `0x85c416d75C20258Eb33450417AA54c81E86C74cC` and the factory `0x5625B9e35a443A6c4D9c39c42E8b7A3105128d53` (2026-12-06, with the shared WOTS verifier), made the owners of the app published from 2826e6a; `test/live.test.ts` reads its live-run owner `0x503322a270a3f146aae1544Fa4C8e98426cDae26` in the Sepolia Safe `0xa6bC...90C2`. The evidence names an owner's build and the WOTS verifier its implementation pins. A key moved to another verifier, such as the protocol trial's leanSPHINCS verifier (`0xae98...8BB6`, the contracts' trial Safe `0x2C32...52a1`), counts as unknown until the check lists it.
- **AdminOwner:** its code at `0xa07154557F38ccbd43aB113aEb7A84E355328B11` (`core/src/admin.rs` `OWNER_CODE`, the address the proof page names for the proved bytes); each member's owner is a proxy to it, deployed through the deterministic deployment proxy with the salt keccak256("Winterlock.owner.v1") and creation code that stores the first admin key, so the owner's address follows from that key (`adminOwnerAddress`, the core's vector `0x9d43...1866`). The check doesn't need the address to judge the owner: the proxy runs AdminOwner's code on its own storage, and the check reads that storage. Storage layout from the contract's header (`contracts/src/safe/AdminOwner.sol`).
- **Passkey signers:** factories, singletons and the shared signer from `safe-global/safe-modules-deployments` (`safe-passkey-module` v0.2.0, v0.2.1), the factories' `SINGLETON()` on Ethereum and Sepolia, and the contracts in `@safe-global/safe-passkey`.
- **Networks:** Ethereum (`eth`), Sepolia (`sep`), Base (`base`), Arbitrum One (`arb1`), OP Mainnet (`oeth`) and Gnosis (`gno`). Each service URL answered; each default RPC endpoint answered the right chain ID and JSON-RPC batches, with CORS for any site.
- **Tokens:** USDC and WETH addresses from the board's list (`hardware/board-signer/logic/src/decode.rs`), plus USDC on OP Mainnet from Circle's "USDC contract addresses" page. Gnosis has none: only xDAI is shown.

## The library

`src/lib/`: no DOM and no framework (it type-checks against Node's types alone). The pure part (`model.ts`: classes, verdict, rotation, what would change; `winterlock.ts`; `combined.ts`; `input.ts`; `explain.ts`: the sentences) is separate from the reading (`read.ts`, `service.ts`), and both readers are injectable.

```ts
import { createPublicClient, http } from 'viem'
import { chainByShortName, checkAddress, checkSafe, explain } from './src/lib'

const chain = chainByShortName('sep')!
const options = {
  client: createPublicClient({ transport: http(chain.rpc, { batch: true }) }),
  chainId: chain.id,
  service: { url: chain.service },   // or null; `fetch` can be injected
  tokens: chain.tokens,
}
const report = await checkSafe('0xA5dA2Ab05Cb7EE8D3FBbB486Dee542dcCb5197E6', options)
report.verdict.kind                  // 'protected'
report.rotation.kind                 // 'no-keys'
explain.verdictText(report)          // the verdict in sentences

// any address: a Safe gets the report above, another address is read as one signer
const found = await checkAddress('0x8db6B632D743aef641146DC943acb64957155388', options)
if (found.kind === 'account') {
  found.report.class                 // 'exposed'
  found.report.signsFor              // the Safes the service lists with it as an owner
  explain.accountText(found.report)  // the answer in sentences
}
```

`checkSafe` throws a `CheckError` (`not-a-safe`, `no-contract`) for an address that isn't a Safe; `checkAddress` answers for it instead.

## The page

What the page shows, and how, follows DESIGN.md: the public/private line, the signals, one contract at a time, the findings and their pages.

`index.html` and `src/page/`: the form, the route `#/eth:0x...` (shareable: it loads a result directly), and the result. It takes any address with its network, an EIP-3770 address (`eth:0x...`) or a link from Safe's app. Each signer in a result opens in place, one contract at a time, at any depth: `#/eth:0xSafe/0xOwner/...`, from the report already read, with the path back at the top. When a check starts, the result is scrolled into view if it would start below the visible part of the page, as it does on a small screen. The RPC endpoint is set per network and kept in the browser only.

It talks to two servers only, the RPC endpoint and, for a Safe or a key, Safe's Transaction Service, and says so next to the form: both see which address was looked up. Its Content Security Policy (`vite.config.ts`) allows scripts, styles and fonts from the page itself only, with no inline script or style; `connect-src` is open to `https:` (and localhost) because the RPC endpoint is the reader's choice. It has the landing page's colours and fonts (`../fonts`, with their licences in `dist/fonts/`), light and dark.

The page is built to sit in a `check/` folder of the landing site (the repository's `index.html`): its links to Winterlock and to the contact section are relative (`../`, `../#contact`), and the landing page's check box opens `check/#/eth:0x...`.

```sh
npm install
npm run dev              # http://localhost:5173
npm run build            # type checks, then dist/ (relative paths, for IPFS)
npm test                 # offline: a fake chain and a fake service
npm run test:live        # read-only calls to public endpoints (EXPOSURE_LIVE=1)
npx playwright test      # the built page in headless Chromium; EXPOSURE_LIVE=1 adds live Sepolia lookups
```

`findings/`: one page per finding, plus what the check can't see. They are plain HTML, built as pages of their own (`vite.config.ts`, `rollupOptions.input`), with the same stylesheet and one small script, `src/page/finding.ts`: a result's finding links carry its route after the `#`, and the script turns that into the link back. `test/pages.test.ts` holds them to the result's wording rules.

The build is about 490 KB: 337 KB of script (105 KB compressed), 52 KB of fonts, 21 KB of style, 73 KB of pages.
