# The signer answers dapps over WalletConnect (2026-11-05)

**Owner v2 (2026-11-06):** a device home connects like the member key's home, signing with its device key. On-chain approvals now answer with the owners' approved signatures, which viem accepts (below, "Approved answers"). Sizes below are v2's unless marked v1.

**The app (2026-11-13):** the signer app (`app/`) answers dapps too, for transactions so far. It follows this note's answers on Reown's own SDK; see "The app" below.

**The extension under AdminOwner (2026-12-09, #10):** the earlier setup's app and its dapps screen are gone (#18). The extension answers a dapp through WalletConnect as it answers a site in the browser (#9); see "The extension under AdminOwner" below.

D14 needs the signer to answer apps itself, because Safe's app doesn't reliably pass message results back. `winterlock-signer connect` does this. A member pairs the signer with a dapp over WalletConnect v2, and the dapp sees the team's Safe as its account, as with Safe's own WalletConnect support. Each request is decoded and shown, and is signed only after the member agrees.

Code: `signer/winterlock_signer/` `walletconnect.py` and `ws.py` (protocol), `bridge.py` (requests, the `connect` and `message` commands), `messages.py` and `eip712.py` (D14's decision), `safelibs.py` (delegatecall targets), `collect.py` (collection endpoint).

## The protocol is implemented here, not taken from a library

No suitable Python library exists (checked 2026-11-05):
- **pyWalletConnect** is GPL-3.0. Its last release, 1.6.2, is from November 2023, before the relay's 2025 methods.
- **ApeWorX's `walletconnect`** is Apache-2.0, but it is version 0.1.0 of 2026-11-03, pre-alpha, and implements only the dapp side.
- **Reown** ships no Python SDK.

The needed subset is small, so it is implemented natively, as the rest of the signer is:
- about 550 lines of protocol and a 200-line WebSocket client
- X25519 written in Python (RFC 7748); Ed25519, ChaCha20-Poly1305 and HKDF from pycryptodome, which the signer already uses
- no new dependency

**What it implements:**
- the pairing URI
- keys: X25519, then HKDF-SHA256 to a symKey; a topic is the sha256 of its symKey
- type-0 envelopes
- the relay's JSON-RPC: `irn_subscribe`, `irn_publish`, `irn_unsubscribe`, and acknowledgements of `irn_subscription`
- the relay's EdDSA JWT, with a did:key issuer
- the Sign protocol: a proposal is answered with `wc_sessionSettle` first, then the answer to the proposal, in the order sign-client uses. Then requests, pings and deletion.

**What it doesn't implement:** one-click auth, link mode, the Verify API, session updates and extensions, and persistence. Session keys live in memory only, so a restart pairs again.

**How it was checked:**
- **Crypto and the JWT, byte for byte:**
  - against WalletConnect's own test values (`walletconnect-monorepo` and `walletconnect-utils`)
  - against `@walletconnect/utils` and `relay-auth` as shipped with sign-client 2.21.0
- **The protocol:**
  - against a scripted dapp
  - optionally (`WINTERLOCK_WC_JS`), against dapps built on the official `@walletconnect/sign-client` 2.21.0 and 2.26.0. Since 2.21.6, the dapp proposes through the relay method `wc_proposeSession`.
  - all of these through a stand-in relay
- **Live, against Reown's relay,** on Sepolia on 2026-11-06, with owner v1 and then owner v2 (see "Live test").

## What the dapp gets

| Request | What the signer does | What the dapp gets, and when |
|---|---|---|
| `eth_sendTransaction` | Builds a SafeTx (a call) and signs it with the member's WOTS key under the key log's slot rules. Proposes it to the Transaction Service, or writes a proposal file when offline. | The SafeTx hash, right after the proposal. With `--wait-for-execution`: the transaction hash if the Safe executes it before the request expires, otherwise the SafeTx hash. |
| `wallet_sendCalls` (EIP-5792) | One call, or a batch as a delegatecall to MultiSendCallOnly | `{id: SafeTx hash}`. `wallet_getCallsStatus` reports 100 (pending), 200 (executed, with the receipt), 400 (replaced at its nonce) or 500 (reverted). |
| `eth_getTransactionReceipt`, `eth_getTransactionByHash` for a SafeTx hash the signer gave out | Maps it to the execution | Before execution: `null`, or a pending placeholder transaction. After: the real receipt and transaction. |
| Message, off-chain path | Signs the SafeMessage with this home's stateless key (the member key, or a device key) and gathers the others' signatures (below). Combines k of them and checks them with the Safe's `isValidSignature` (eth_call). | The combined signature, 11,670 bytes for 2 of 3 (v1: 11,668), once k members have signed. If the request expires first, the dapp gets an error; asking again later is answered at once from the collected signatures. |
| Message, on-chain path | Proposes a SafeTx that delegatecalls `SignMessageLib.signMessage(abi.encode(h))`. Watches the Safe's `signedMessages` for it. | Once the approval has executed, if that happens before the request expires: k approved signatures of v2 owners, 150 bytes each, checked with the Safe's `isValidSignature`. With fewer than k v2 owners, `0x` and a warning. Otherwise an error naming the SafeTx; asking again after execution is answered at once. |
| Refused | Nothing is signed | Error 4001 with the reason. 4200 for an unsupported method, 5100 for another chain. |

**Why the SafeTx hash.** Safe's app does the same, read from `safe-wallet-monorepo` (`apps/web/src/services/safe-wallet-provider`):
- It answers `eth_sendTransaction` with the safeTxHash once the first owner has signed and proposed. It answers with the transaction hash only if the transaction was executed in the same flow.
- It maps a safeTxHash in `eth_getTransactionByHash` and `eth_getTransactionReceipt` to the executed transaction.

Waiting for execution instead rarely works. A team needs k members, and sign-client's default request expiry is 5 minutes. Dapps that poll their own RPC for a receipt of the SafeTx hash never find one. That is the same as with Safe's app. EIP-5792 dapps get a proper status.

**Where it differs from Safe's app:**
- **On-chain message signing:** when Safe's app signs a message on-chain (`SignMessageOnChainFlow`), no code path answers the dapp over WalletConnect. This is read from its source, not tested. The bridge waits for the approval and answers with the approved signatures (v1: `0x`).
- **Off-chain message signing:** Safe's app goes through the Transaction Service's message API, which refuses Winterlock's 5,835-byte owner signatures (v1: 5,834). The bridge gathers them itself.

## Which path a message takes

Every member decides again from the dapp's original request, which the message file carries. The app's hash (EIP-191 or EIP-712, checked against ethers) and the SafeMessage hash are recomputed, never taken from the file.

**`personal_sign`:**
- **Text:** off-chain.
- **A sign-in (EIP-4361):** off-chain, but refused unless:
  - the address is the Safe
  - the Chain ID is the session's chain
  - the version is 1
  - it hasn't expired
  - its domain is the dapp's claimed URL or a subdomain of it (a dapp that names no URL is refused)
- **Refused:**
  - a bare 32-byte hash
  - binary data
  - text with invisible or control characters, such as bidi overrides or zero-width characters

**`eth_sign`:** always refused.

**`eth_signTypedData_v4`** (v3 and the unversioned method are treated the same):
- **Refused:**
  - typed data for another chain
  - a bare domain
  - Safe's own types (SafeTx, SafeMessage, SafeOp, Delegate)
  - anything addressed to the Safe or one of its owners
  - a validator's enable data (Kernel's `Enable`, the Kernel and Winterlock domains)
  - DAI-style permits, which only check `ecrecover`
- **On-chain:**
  - EIP-2612 `Permit`. Its owner must be the Safe. The member is warned that tokens built on OpenZeppelin's `ERC20Permit` accept only ECDSA.
  - Permit2
  - any typed data that names a `verifyingContract`
- **Off-chain:** typed data that names no verifying contract.

Unlimited allowances and deadlines in the past are flagged.

**Why `verifyingContract` decides.** In the common cases, the contract named in the domain is what checks the signature: permits, Permit2, and orders a settlement contract checks. Typed data without one is checked by a server: logins, votes, API keys.

A wrong guess fails safe:
- **An off-chain signature also verifies on-chain.** Permit2 accepts it, at about 380k gas per use (`safe-messages.md`, option C).
- **An on-chain approval answers with approved signatures** (v2), which a server that verifies with viem accepts. v1 answered `0x`, which viem refuses.

**Delegatecall targets.** The signer delegatecalls only Safe v1.4.1's SignMessageLib and MultiSendCallOnly. It checks their code before each use:
- The runtime code must match the release build with its CBOR metadata removed. The pin is in `safe_libs.json`, made by `tools/pin_safe_libs.py`.
- The canonical deployments match it: Sourcify's runtime code, whose hash is the codeHash that safe-deployments lists.
- `setup.sh` now also builds SignMessageLib with the release settings.

**Transactions a dapp may not ask for.** A Safe call to itself that changes its owners, threshold, modules, guard or fallback handler is refused over WalletConnect. The team uses `propose` for those. This applies inside batches too.

## Gathering the members' message signatures

**A message file** (`safe-message-<hash>.json`) holds:
- the dapp's request
- the dapp's claimed name and URL
- the app's hash and the SafeMessage hash
- the signatures so far

The flow:
1. The connected member signs and writes the file.
2. Each other member runs `message --file`, then sends the file back into the connected member's exchange directory, under any name.
3. The bridge merges every message file there for the same message.
4. It checks each signature with the owner contract's `isValidSignature` (eth_call).
5. Once it has k, it combines them in owner order, checks the Safe's `isValidSignature`, and answers.

**A collection endpoint** (`collect.py`) serves the same documents over HTTP: PUT, POST a signature, and GET.
- **Checks before it stores anything:**
  - the request decodes to the document's hashes
  - the message takes the off-chain path
  - the Safe is on its chain
  - each signature is from an owner and is accepted by that owner's contract (eth_call)
- **What it can do:** it holds public data only, so it can withhold signatures but not forge them. It keeps them in memory.
- **How to use it:** `connect --collect URL`, and `message --collect URL --hash H` for the other members.
- **Hosting:** nothing is hosted. D8's collection service could adopt this API.

**Stateless signatures count against the key's budget.** Each message signature is recorded in the key log as a `msg` record, and `status` counts it against the stateless key's budget.

## Limits and open issues

**Approved answers (owner v2): viem refused `0x`.** This affected the on-chain path for apps that verify off-chain with viem. The fix, described here first, is built in owner v2 and the signer, checked with viem on a local chain (below), and live on Sepolia since 2026-11-06, where viem accepts it (see "Live test").
- **A new WinterlockOwner signature kind**, `0x03`, that defers to the Safe's own approval: `[0x03][safe: 20][keccak256(message): 32]`.
- **The owner's check:**
  - It recomputes the SafeMessage hash for that Safe on this chain, as kind `0x02` does.
  - It requires that this is the hash being checked.
  - It answers valid only if `ISafe(safe).signedMessages(hash) != 0`. That is a view call into the Safe, so it is allowed under STATICCALL.
- **The wallet's answer:** k of these owner signatures, 150 bytes each (65 + 32 + 53). For 2 of 3 that is 300 bytes.
  - viem's ERC-6492 path accepts them, because they are at least 32 bytes long.
  - The Safe's own `checkSignatures` passes, through the owners.
  - Security is that of the empty signature: the approval itself was a quorum-signed Safe transaction.
- **Costs:**
  - **New owner addresses:** any change to WinterlockOwner's code changes the implementation's address, and with it the factory's and every owner's. Teams would swap each member's owner, as in the upgrade in place.
  - **ECDSA owners can't defer:** in a Safe that still has ECDSA owners, those owners have no such kind, so it doesn't help there.
- **What the bridge does** (`messages.approved_answer`):
  - It takes the Safe's owners whose code is a v2 owner of the pinned implementation (the factory's 77-byte proxy, checked offline), lowest address first, and builds k approved signatures in Safe's encoding: r = owner, s = offset, v = 0, then the length and the 53 bytes.
  - It checks them with the Safe's `isValidSignature` before releasing them, as it does for every answer.
  - With fewer than k v2 owners (v1 or ECDSA owners), or if the Safe refused them, it answers `0x` and warns the member that viem refuses it.
  - Any member's bridge can build them: no key signs them, so a member who has already approved can answer later without signing anything.
- **Checked with viem** (`tests/test_e2e_walletconnect.py`, `tests/viem_verify.js`, viem 2.57.16): a 2-of-3 Safe v1.4.1 of v2 owners on anvil approves a Permit2 PermitSingle through SignMessageLib, driven over WalletConnect. `verifyTypedData` accepts the 300-byte answer and refuses `0x`, and refuses the same answer for a permit the Safe hasn't approved. The test runs when `WINTERLOCK_NODE_MODULES` or `NODE_PATH` names a `node_modules` with viem.

**Other limits:**
- **Dapp metadata is unverified** (no Verify API). A phishing site can claim another site's URL. The sign-in domain check only compares the message with the dapp's claim.
- **The 5-minute expiry:** dapps give up after sign-client's default of 5 minutes. Gathering signatures or executing an approval usually takes longer. The second request is then answered at once.
- **Receipts for the SafeTx hash:** a dapp that neither uses EIP-5792 nor routes receipt lookups through the wallet waits forever for a receipt of the SafeTx hash.
- **Finding the execution:** the bridge reads the Safe's `ExecutionSuccess` and `ExecutionFailure` logs, once the Safe's nonce has passed the transaction's. Nodes cap the block range of a log query: Alchemy's free tier allows 10 blocks, and refused the bridge's earlier single query on every poll in the owner v2 live run, so the dapp never got its receipt. The bridge now scans forward in windows, narrowed to 10 blocks (then fewer) when a node refuses, resumes where it stopped, and scans the last 4 blocks again for nodes that lag. `wallet_getCallsStatus` reports a replacement (400) only once that scan has settled past the block where the nonce was first seen passed.
- **Libraries:** only Safe v1.4.1's SignMessageLib and MultiSendCallOnly are recognised, at their canonical addresses by default. They work with Safes from v1.3.0 on, whose storage layout matches.
- **Mixed Safes:** in a Safe with ECDSA and Winterlock owners, the ECDSA owners can't sign message files. The threshold has to come from Winterlock owners.
- **One session at a time:** one dapp per `connect`, and sessions live in memory. The key log stays locked while connected, so the member's other commands wait.
- **The approval flow on Reown's relay:** the wallet approves with `irn_publish`, as sign-client did up to 2.21.5. Wallets on sign-client 2.21.6 and later use the relay method `wc_approveSession`. Reown's relay accepts the older flow, also from a dapp on SDK 2.26.0 (live test). It could be retired some day, so moving to `wc_approveSession` stays on the list.
- **X25519 timing:** this X25519 is not constant-time, because it uses Python integers. It is used only for ephemeral session keys.
- **`--yes` on `connect`** signs everything the rules allow without asking. It is meant for tests and scripts.
- **Not covered:** ERC-7739 (nested typed data), and EIP-2612 tokens that accept only ECDSA, which no Safe can sign.

## Live test

`signer/tools/live_walletconnect.py` runs it (with the Python signer, at the [tag pre-cleanup-2026-12](https://github.com/winterlock-eth/winterlock/tree/pre-cleanup-2026-12/signer/tools)). A dapp on the official SDK (`tools/live_dapp.js`) pairs with member 1's `connect` through Reown's relay and sees the team's Safe. The script plays member 2 and the gas account: it signs message files and confirms and executes only the two transactions the run expects. The dapp checks each answer against the chain with viem.

**Needs:**
- a directory with two signer homes, `m1` and `m2`, whose owners are enrolled on the Safe (as `tools/live_check.py` leaves them)
- `WALLETCONNECT_PROJECT_ID` (cloud.reown.com, free), `SAFE_API_KEY`, `ALCHEMY_API_KEY`, and a gas account's key in `DEPLOYER_PRIVATE_KEY`
- Node, and a `node_modules` holding `@walletconnect/sign-client` and `viem` (`--node-modules`), not part of this repository

```sh
set -a; . contracts/bench/bundlers/.env; set +a
signer/.venv/bin/python signer/tools/live_walletconnect.py --dir DIR --safe SAFE --node-modules PATH/node_modules
```

**Results** (2026-11-06, Sepolia, owner v1, 2-of-2 Safe `0x68f64486FC720D1dB14507bC7Fa64896bE6Bef07`; sign-client 2.26.0, viem 2.57.16):
- **Pairing:** the session was up in about 1 s. Reown's relay accepts the approval through `irn_publish`.
- **Sign-in:** the dapp got the 11,668-byte combined signature through the relay 7 s after asking. viem's `verifyMessage` accepts it, and refuses it for a changed message.
- **Transfer:** the dapp got the SafeTx hash at once. After member 2 confirmed and the gas account executed it (290,889 gas), the dapp's `eth_getTransactionReceipt` for the SafeTx hash returned the execution's receipt, which matches the chain's.
- **Permit2:** the dapp got `0x` 26 s after asking, once the approval had executed (400,441 gas). The Safe's `isValidSignature(hash, 0x)` returns the magic value; viem's `verifyTypedData` returns false. This confirms the viem limit above.
- **The SDK refuses a dapp's own `eth_chainId` request** because it isn't a session method. Dapps read the chain and account from the session, so the wallet needs no change.

**Results with owner v2** (2026-11-06, Sepolia, a new 2-of-2 Safe `0x6c315c5c9aDbFE50217B976a70BA54Cd11EC04EA` of v2 owners, `connect` on member 1's member-key home; decisions.md, "Owner v2, live on Sepolia"). Two runs; numbers from the second.
- **Pairing:** about 1 s, as before.
- **Sign-in:** the 11,670-byte combined signature 7.0 s after asking. viem's `verifyMessage` accepts it and refuses it for a changed message.
- **Transfer:** the SafeTx hash at once; the execution's receipt for the SafeTx hash on the dapp's second poll, 15.9 s after the proposal, matching the chain's (298,093 gas).
  - **Found in the first run:** the receipt never came. Alchemy's free tier refuses `eth_getLogs` over more than 10 blocks, and the bridge's query, from 64 blocks before the proposal to the latest, was refused on every poll for 10 minutes. Fixed (see "Finding the execution" above); the second run used the fix.
- **Permit2:** the owners' approved signatures, 300 bytes, 26 s after asking (11 s in the first run), once the approval had executed (407,769 gas). **viem's `verifyTypedData` accepts them,** and refuses `0x` for the same permit. The Safe's `isValidSignature` returns the magic value for both, since the approval is on-chain.

**With a real dapp** (2026-11-06): Reown's AppKit lab (lab.reown.com, the wagmi demo), with the signer on a member's own computer and a public Sepolia endpoint.
- **What worked:** send transaction, sign message (off-chain, combined signature) and sign typed data (on-chain approval; the lab got `0x`).
- **Executing in Safe's app:** one of the transactions was executed there, from a MetaMask account that isn't an owner.
- **The lab doesn't verify the signatures it gets,** so this shows compatibility, not acceptance by a verifying dapp.
- **Details:** decisions.md, "2026-11-06: a real dapp, and Safe's app".

## The app (2026-11-13)

The signer app is a wallet a dapp connects to, for transactions. Messages wait until Safe's Transaction Service takes longer message signatures (decided by the user, 2026-11-13; decisions.md). Code: `app/src/lib/dapp.ts` (what each request gets, without the SDK), `walletconnect.ts` (the SDK), `screens/dapps.tsx` (a Safe's dapps screen). Decisions: decisions.md, "2026-11-13: dapps over WalletConnect in the app".

**The answers are the bridge's** ("What the dapp gets"):
- `eth_sendTransaction` gets the SafeTx hash once the member has confirmed and the app has proposed it. When the member's confirmation is enough (threshold 1) and no earlier transaction waits in the queue, the app executes it at once and the dapp gets the execution's transaction hash instead, as Safe's app does with threshold 1.
- `wallet_sendCalls` gets `{id}`, and `wallet_getCallsStatus` reports 100, 200, 400 or 500.
- `eth_getTransactionReceipt` and `eth_getTransactionByHash` for a SafeTx hash the app gave out map to the execution.
- Reads go to the member's RPC. Refusals are 4001 with a reason, 4200 for an unsupported method, 5100 for another chain, and 4902 for `wallet_switchEthereumChain` to another chain.
- Messages (`personal_sign`, `eth_sign`, `eth_signTypedData*`) are refused: 4001, "messages aren't supported yet". A sign-in arrives as `personal_sign`, so it is refused too.
- Batches are a delegatecall to MultiSendCallOnly v1.4.1 at its canonical address. The app checks its code against the pinned hashes before signing, and decodes and shows each call.
- A call that changes the Safe's owners, threshold, modules, guard or fallback handler is refused, alone or in a batch. The app adds `disableModule` to the bridge's list.

**Where it differs from the bridge:**
- **Reown's WalletKit,** not its own protocol code: `@reown/walletkit` 1.6.0 with `@walletconnect/core` 2.25.0, bundled. It approves sessions with the relay method `wc_approveSession`, which the bridge still lists as open.
- **Several sessions, kept across reloads,** in the SDK's IndexedDB. A session belongs to the Safe whose dapps screen took the link. A request shows on that screen, and a bar on every other screen says a dapp is waiting.
- **Requests in parallel:** the SDK's request queue is off, so reads and status polls are answered while a transaction waits for the member.
- **The nonce** is the next one after the Safe's, the service's queue, and the app's own proposals for dapps. The gas fields are zero.
- **No log scans.** An execution is found from what this app executed itself, then from the Safe's nonce and Safe's service: the SafeTx's own record, or another transaction executed at its nonce (400). While the service hasn't indexed an execution, the status stays 100.
- **Threshold 1 executes at once** (decided by the user, 2026-11-13). If the member's confirmation meets the threshold and the Safe is at the transaction's nonce, the gas account executes it as part of the confirm. `eth_sendTransaction` is answered with the execution's hash as soon as it is sent, which a dapp can follow on its own node; `wallet_sendCalls` gets its id first, as always. If executing fails (an empty gas account, a revert), the dapp gets the SafeTx hash, the member sees why, and the Execute button stays. With a higher threshold the dapp gets the SafeTx hash, and an execution from the app's card or the transaction's screen is kept for the dapp's receipt. The bridge waits for execution only with `--wait-for-execution`.
- **Expiry:** sign-client 2.25 and 2.26 give a request 15 minutes by default (2.21.0, which this note measured, gave 5). The request shows when the dapp stops waiting. After that, the member can only dismiss it. A confirmation that finishes late still stands at Safe's service, and the app says the dapp didn't get the answer.
- **One-click auth:** the app doesn't take `wc_sessionAuthenticate`, so the dapp's SDK falls back to the session proposal.
- **Safe's app as the dapp** (2026-11-16): when the connected Safe confirms a transaction of a Safe it owns, Safe's app sends `approveHash` followed by that transaction's fields (`app/src/lib/nested.ts`). The app checks them against the approved hash, shows the transaction, and signs the plain `approveHash`; a board shows the approved transaction. After the approval is executed, the app proposes the approved transaction to Safe's service if it isn't there, because Safe's app leaves that to the wallet. When the connected Safe executes the other Safe's transaction, Safe's app sends `execTransaction` with the same fields after it: the app checks them against the call, takes them off, and shows the transaction the call executes, as the board does from firmware 0.1.1 on. Details: decisions.md, "2026-11-16: an approveHash from Safe's app carries the approved transaction".
- **With a board** (branch `board-app-walletconnect`): a dapp's transaction goes to the board, which shows it and signs on its own confirm. A batch is refused with 4001 and the reason, since the board refuses delegate calls, and the capabilities say atomic batches are unsupported.

**What the SDK reaches.** Read from the SDK's code and checked in the end-to-end run (below):
- **The relay,** `wss://relay.walletconnect.org`, a WebSocket. The Content Security Policy adds this one origin to `connect-src`. Chromium's `https:` source doesn't cover `wss:`.
- **Switched off in the app:**
  - telemetry to `pulse.walletconnect.org`: WalletKit posts an INIT event even with telemetry off
  - the Verify API: a key and attestations from `verify.walletconnect.org`, and for dapps an iframe, which the CSP's `default-src 'self'` blocks anyway
  - push registration at `echo.walletconnect.com`
- **Left out of the build:** WalletKit's payments client (`@walletconnect/pay`, which calls `api.pay.walletconnect.com` and carries its own WebAssembly), replaced by a stub.
- **A guard** refuses any fetch to WalletConnect's or Reown's servers, in case a later SDK version adds one. The `https:` in `connect-src`, kept for the member's RPC, would let such a fetch through.
- **Never called:** `rpc.walletconnect.org`, which the SDK uses only to check one-click auth signatures.
- **The project ID** is read at build time (`VITE_WALLETCONNECT_PROJECT_ID`). A published build contains it, as every dapp's does. On 2026-11-13, Reown's relay accepted this project's ID from any origin, a made-up one included.

**Size:** the SDK is a separate chunk of 425 KB (127 KB compressed), loaded only when a member opens a Safe's dapps or has a session.

**Tests:**
- **Unit** (`app/test/nested.test.ts`, 17): the fields after an `approveHash`, with the call Safe's app sent on 2026-11-16: decoded, checked against the approved hash, refused when they are for another chain or Safe or hash to something else, and proposed to Safe's service after the execution; and the fields after an `execTransaction`: checked against the call, taken off, and the executed transaction decoded one level deep.
- **Unit** (`app/test/dapp.test.ts`, 26): the session's namespaces, each request's plan and refusals, a batch encoded as the Python signer encodes it and hashed as it hashes it, batch decoding and what isn't a batch, executions found or not, the 5792 status, the database's upgrade.
- **End to end** (`app/e2e/walletconnect.spec.ts`, 14): the app on anvil with Sepolia's chain id and a stand-in for Safe's service, a dapp on `@walletconnect/sign-client` 2.26.0 in the test process, Reown's live relay. Pairing by a pasted link; with threshold 1, an ETH transfer executed at once and answered with its transaction hash, a one-call `wallet_sendCalls` executed at once, and an empty gas account (the SafeTx hash, then Execute); then a second owner and threshold 2: an ETH transfer answered with the SafeTx hash and its receipt after an execution elsewhere, a batch of three calls with its status through an execution elsewhere, refused messages, requests for another chain, a reload with a live session and a pending request, a disconnect from each side, and no host reached but the relay, the RPC and Safe's service. All pass against the dev server and against the production build under its CSP: pairing in 0.7 to 3.8 s, and the dapp's answer 0.5 to 1.0 s after the member's confirm (about 2.3 s when the app executes at once: the dry run and sending come first).
- **Live** (`app/e2e/live-walletconnect.spec.ts`): 2026-11-13, Sepolia, a fresh 2-of-2 Safe (`0xA5dA2Ab05Cb7EE8D3FBbB486Dee542dcCb5197E6`) of member A's owner, in the app, and member P's, the Python signer, with Safe's hosted service and Reown's relay.
  - **Pairing:** 3.2 s from the pasted link to the dapp's session.
  - **A transfer:** the dapp got the SafeTx hash 1.9 s after A's confirm, which covers the stale-log check, signing and the proposal. P confirmed, A executed in the app (405,070 gas, the Safe's first execution), and the dapp's receipt lookup for the SafeTx hash returned the execution's.
  - **A batch of two transfers:** A proposed it in the app, P confirmed and executed it with the Python signer (321,721 gas). `wallet_getCallsStatus` said 200 6.0 s after the execution was mined, through Safe's service. Sepolia's MultiSendCallOnly matches the pinned code hash.
  - **A sign-in request** was refused with 4001.
  - **Spent:** 0.00106 ETH, nearly all of it into A's gas account and the Safe.
- **With a real dapp:** Reown's AppKit lab (its wagmi example) paired by link, with the live run's Safe. Its transaction got the SafeTx hash; its batch got an id, and its Get Calls Status showed "pending", then "success" with the receipt once the Python signer had executed it. Its message and typed-data requests were refused. Details: decisions.md, "2026-11-13: dapps over WalletConnect in the app".

## The extension under AdminOwner (2026-12-09)

Issue #10. The same WalletKit and the same switched-off parts as "The app" above, with what the extension answers a site (#9; `app/extension/README.md`, "Dapps"). Code: `app/src/lib/walletconnect.ts` (the SDK), `wc-state.ts` (its state, without the SDK), `dapp-ext.ts` (the answers and the queue, shared with the sites in the browser), `screens/walletconnect.tsx` (on the home) and `screens/dapp-ask.tsx` (what the member approves).

**What differs from the earlier app:**
- **A session belongs to the Safe the member picks** when the dapp asks to connect. The request to connect waits in the queue with the sites' requests; it isn't tied to a Safe's screen.
- **The answers are the extension's.** A 1-of-1 Safe's `eth_sendTransaction` is signed and handed to the relayer, and the dapp gets the transaction's hash; with more owners it is proposed at Safe's service, and the dapp gets the SafeTx hash. `personal_sign` and `eth_signTypedData_v4` are answered with a SafeMessage signature that the Safe accepts (EIP-1271). Batches, `wallet_sendCalls` and its status are not in this version: those methods aren't offered, and are refused (4200) if a dapp asks anyway. A receipt lookup goes to the member's RPC as it is, so a SafeTx hash finds nothing there.
- **One page at a time**, by a Web Lock: two pages of the extension running WalletKit on the same storage would both get a dapp's requests.
- **Approved once.** A request the member approved is kept until the dapp has its answer, so a page that closed in between never shows it again: the dapp gets the kept answer, or an error.
- **Requests only while a page is open.** The service worker holds nothing; the relay keeps a request until a page opens or the request expires.

**Size:** the SDK is a separate chunk of 421 KB (127 KB compressed), loaded once a member pairs with a dapp, or at the start while a session lasts.

**Tests:**
- **Unit** (`app/test/walletconnect.test.ts`, 9): a stand-in WalletKit. A dapp without Sepolia refused at once; connecting through the member's pick, without the batch methods; a rejection; the chain, the accounts, another chain (5100) and `wallet_sendCalls` (4200); a message through the queue to the dapp; requests dropped when they expire unless the member has approved them; kept answers and errors after a closed page; a session's requests dropped when the dapp disconnects; a second page waiting for the lock and taking over.
- **End to end** (`app/e2e/extension-walletconnect.spec.ts`): the extension package (built with the project ID) on a fork of Sepolia with the relayer's build, a dapp on `@walletconnect/sign-client` 2.26.0 in the test process, Reown's live relay. 2026-12-09: passed in 35 s. Pairing took 1.5 s, from the pasted link through the member's Connect to the dapp's session. A transfer from a Winterlock Wallet not yet on the chain went through the relayer, messages were checked with the Safe's `isValidSignature`, and a request waiting while the page reloaded was signed once. The only WalletConnect host the page reached was the relay, and the guard refused nothing.

## Tests

**Owner v2 (2026-11-06):** `test_bridge.py` adds the approved answer and its fallback to `0x`; `test_e2e_walletconnect.py` expects the approved answer for the permit and adds the viem check (skipped without viem). After the live run, `test_bridge.py` adds three tests of finding the execution: under Alchemy's 10-block limit, waiting for the nonce and resuming, and reporting a replacement only once the logs are settled.

**2026-11-05:** 42 new tests; the suite runs 88, and skips one unless Node and the SDK are available.
- `test_walletconnect.py` (15):
  - known answers
  - WebSocket frames
  - the URI
  - session namespaces
  - the protocol against the scripted dapp: requests, rejection, `wc_proposeSession`, a dropped relay connection, forged messages, the project ID
  - the optional JS SDK dapp
- `test_messages.py` (14):
  - EIP-712 and EIP-191 against ethers
  - the decision rules
  - a dapp's strings escaped before they are shown (terminal escapes, bidi overrides)
  - message files
  - the pinned libraries, against the canonical code and the build
- `test_bridge.py` (5): request handling and refusals, without a chain.
- `test_e2e_walletconnect.py` (8): on anvil, a 2-of-3 Safe v1.4.1 (SafeL2) of proxy owners. The connected signer runs as its own process.
  - a transaction proposed, confirmed and executed, and its receipt looked up through the SafeTx hash
  - a two-call batch
  - a sign-in collected through a message file
  - a text message collected through the endpoint
  - a Permit2 approval executed, then `isValidSignature(h, 0x)`
  - refusals
  - disconnection
