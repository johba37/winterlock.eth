# Relayer

A Safe whose owners are hash-based (Winterlock's owner, AdminOwner) has no ordinary key to send its own transactions with. The relayer sends them, and the Safe pays it, out of its own USDC or ETH, through Safe's gas refund: no ERC-4337, no change to the Safe or the owner.

A Safe transaction carries five refund fields that its owners sign with the rest: `safeTxGas`, `baseGas`, `gasPrice`, `gasToken` and `refundReceiver`. When it is executed, the Safe pays (the gas its inner call used + `baseGas`) × `gasPrice` in `gasToken` to `refundReceiver` (Safe.sol, `handlePayment`). The relayer quotes those fields for one total; the owners sign; anyone hands the signed transaction in; the relayer checks it, simulates it, sends it and reports its status.

Testnet only for now (Sepolia).

## The total

One amount: the gas, estimated at twice today's gas price, plus a flat fee (`RELAYER_FEE_USD`, 50 cents). It is written into the fields as a price of 1 smallest unit per gas (a millionth of a USDC, or 1 wei) and `baseGas` = the total − `safeTxGas`, so the most the Safe pays is the total, whatever gas costs on the day it is sent. Its inner call can use less than `safeTxGas`; then it pays less. Two limits:

- The call's own overhead (the CALL opcode: a cold account, a value transfer) comes on top of `safeTxGas`: a few thousand smallest units, a fraction of a cent.
- `baseGas` never falls below the fee and the gas besides the inner call: what the relayer is owed even if the call uses no gas. Where a smallest unit is worth more than a unit of gas costs, the total less `safeTxGas` would fall below it. That happens in USDC where gas is cheap: on Sepolia gas costs about a thousandth of a millionth of a dollar, so `safeTxGas`'s 40,000 or so units ($0.04) outweigh the whole gas part. Then `baseGas` is that floor, and the total is the floor plus `safeTxGas`'s units: about 54 cents for a transfer on Sepolia, of which the Safe pays the part its call uses. The same goes for an inner call that needs more gas than the total has units (in USDC, a million gas is a dollar at this rate).

In ETH the total is the same sum, the fee converted at the ETH price of the quote (Chainlink's ETH/USD). A Safe that holds enough USDC pays in USDC; one that doesn't, in ETH.

## The API

No accounts and no keys: the relayer knows its transactions by the refund receiver, and the owners' signatures fix the terms. CORS is open. Numbers are decimal strings.

`GET /`: the chains served, the fee account, the fee. On a test network a chain may say `freeSetups: true` and `grant: { usdc, perDay }` (below).

`POST /quote`

```json
{ "chainId": 11155111, "safe": "0x…", "to": "0x…", "value": "0", "data": "0x…", "operation": 0,
  "nonce": "7", "signers": ["0x…"], "currency": "USDC" }
```

`value`, `data`, `operation`, `nonce` (default: the Safe's next), `signers` (default: the threshold's costliest owners) and `currency` (default: USDC if the Safe holds enough, else ETH) may be left out. The answer:

```json
{ "chainId": 11155111, "safe": "0x…", "safeTx": { "to": "0x…", "value": "0", "data": "0x…", "operation": 0,
  "safeTxGas": "…", "baseGas": "…", "gasPrice": "1", "gasToken": "0x…", "refundReceiver": "0x…", "nonce": "7" },
  "safeTxHash": "0x…", "currency": "USDC", "token": "0x…", "decimals": 6,
  "total": "620000", "totalText": "0.62 USDC", "fee": "500000", "signers": ["0x…"],
  "estimate": { "gas": "…", "callGas": "…", "gasPrice": "…", "ethUsd": "…" } }
```

The owners sign `safeTxHash`. A quote has no expiry: the signed transaction is checked again when it is handed in and when it is sent.

`POST /transactions`

```json
{ "chainId": 11155111, "safe": "0x…", "safeTx": { … }, "signatures": "0x…" }
```

`signatures` is the blob `execTransaction` takes. The answer is the transaction's record (below); its `id` is the SafeTx hash. Handing the same transaction in again returns the same record.

`GET /transactions/{id}`: `status` is `waiting`, `sent`, `included` or `refused`, with a `reason`; once sent, `txHash`; once included, `callSuccess` and `payment` (what the Safe paid), and `sentByOthers` if someone else executed it first.

`POST /setup`: a member's owner (AdminOwner) set up for a Safe at the relayer's cost (`src/setup.ts`).

```json
{ "chainId": 11155111, "safe": "0x…", "firstAdmin": { "verifier": "0x…", "key": "0x…" },
  "operations": ["0x…"], "enroll": "0x…",
  "safeCreation": { "singleton": "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762", "owners": ["0x…"], "threshold": 1,
    "fallbackHandler": "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99", "saltNonce": "…" } }
```

One transaction to Multicall3 does it all or nothing:

1. The Safe's creation, if it isn't deployed yet: `safeCreation` gives its parameters (a Safe that exists ignores them).
2. The owner's creation, if it doesn't exist yet.
3. The admin operations the chain hasn't applied, signed by the admin key.
4. The enrolment of the device's key tree for the Safe.

Its gas is the Safe's debt, and the Safe's next transaction through the relayer pays it back with its refund. `GET /setup/{id}` gives its status.

On a test network the relayer may run with free setups (`RELAYER_FREE_SETUPS_<chain>=1`): their gas is never the Safe's debt, and the Safe needs no ETH. It may also give a Safe a first balance in USDC with its first setup (`RELAYER_GRANT_USDC_<chain>`, at most `RELAYER_GRANTS_PER_DAY_<chain>` a day). That balance is USDC's `transferWithAuthorization` (EIP-3009), signed by the sending account, as the transaction's last call, which alone may fail. It goes once for a Safe and once for an owner, and only while the sending account holds that USDC and a plain account's key signs it. `GET /setup/{id}` then shows `free` and `grant: { usdc, given }` (`src/grant.ts`). A transaction handed in pays the debts there were at its hand-in, and only once: a second transaction handed in while the first is on its way doesn't pay them again.

A Safe to create is a SafeL2 v1.4.1 through Safe's proxy factory (`0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67`), with Safe's own fallback handler, 1 to 10 owners, and no modules or payment at creation: the relayer writes its `setup` call itself (`src/safe-create.ts`). The relayer checks:

- the parameters give the address `safe`;
- the owners include the member's owner;
- the address already holds at least `RELAYER_SETUP_MIN_SAFE_WEI` (0.001 ETH by default);
- no other setup is creating that Safe.

The other terms are as for any setup: a number a day, fewer for one Safe, and one at a time for an owner and a Safe.

`POST /admin-operations`: an owner's admin operations, as the admin key signed them, kept so that the owner's browsers share one list (`src/admin-ops.ts`). The admin key signs at most one operation per number, and the phone and the admin key in a browser keep no list of their own. So a browser hands each answer in here as soon as it has it, and reads the list before it picks a number for the next one.

```json
{ "chainId": 11155111, "firstAdmin": { "verifier": "0x…", "key": "0x…" },
  "operations": [{ "number": 1, "call": "0x…" }] }
```

- **Only signed operations are kept.** An operation is kept once it would apply on that chain. The owner's creation (unless it exists) and every operation from the chain's counter up to the new ones are simulated in one call to Multicall3, as a setup's are. Operations the chain has applied are not kept: the chain holds them.
- **One operation per number.** Under a number the list holds, another operation (another slot or key, whatever its signature) is refused with 409. The request that came first keeps it. A setup whose operations clash with the list is refused the same way, and a setup's own operations join the list.
- **Limits:** at most 8 operations a request, and 16 past the chain's counter.

`GET /admin-operations/{owner}`: the list, `{ owner, firstAdmin?, operations: [{ number, call, chainId, createdAt }] }`. `firstAdmin` is the owner's first admin key, once a setup or a hand-in has named it: the owner's address follows from it, and a device that has become the owner's admin key needs it for the owner's setups (#14).

`POST /admin-operations/apply`: the owner's operations sent at once, at the relayer's cost (`src/apply-ops.ts`). Otherwise an operation reaches a chain only with the owner's next setup there, which may never come. An emptied slot stops its key only once each chain has applied the operation, so the app asks for this on every chain where the owner exists.

```json
{ "chainId": 11155111, "owner": "0x…" }
```

- **What it sends:** one transaction to Multicall3 with the list's operations, numbered on from the chain's counter, in order, at most 4. Each is signed by the admin key, as in a setup.
- **Who pays:** its gas is the owner's debt. The next transaction through the relayer of any Safe the owner is in pays it back with its refund, together with that Safe's own setups.
- **Terms:** the owner exists on the chain, and the relayer has set it up in a Safe there (a Safe that can pay it back). One at a time for an owner, whether a setup or this. It counts against the setups' daily limit, and an owner gets as many a day as one Safe gets setups. It must execute at the latest block.
- **The answer:** a setup without a Safe (`safe` is the zero address). `GET /setup/{id}` gives its status.

This narrows the window for one number signed twice to two browsers that pair at nearly the same moment. Only an admin device that keeps its own list, as the board does, closes it.

### The queue

A queue of proposals and confirmations per chain and Safe, in the shapes of Safe's Transaction Service (`src/queue.ts`). The app's client for Safe's service (`app/src/lib/service.ts`) can point at it: its base for a chain is `/queue/{chainId}/api` (`GET /` names it for each chain). It serves the part of Safe's API that the client uses:

| Request | What |
|---|---|
| `POST /v2/safes/{safe}/multisig-transactions/` | A proposal: the transaction's fields, `contractTransactionHash`, `sender` and the sender's `signature`. 201. |
| `POST /v1/multisig-transactions/{safeTxHash}/confirmations/` | A confirmation: `{ "signature": "0x…" }`. 201. |
| `GET /v2/multisig-transactions/{safeTxHash}/` | One transaction, with every signature kept. |
| `GET /v2/safes/{safe}/multisig-transactions/` | The Safe's list. Filters: `executed`, `nonce`, `nonce__gte`, `nonce__lt`, `ordering` (`nonce` or `-nonce`, the default), `limit` (at most 100) and `offset`. Pages link to each other through `next` and `previous`. |

The app's stale-log check relies on this list holding every signature of a key tree that isn't executed (issue #47). So:

- **A signature is taken only when it counts.** The relayer computes the hash from the fields as the Safe does (EIP-712, for a Safe of Safe's own code), and it must give `contractTransactionHash`. Then the one signature is checked as at execution:
  - its signer is an owner now;
  - an ordinary key is recovered by the relayer, also in the `eth_sign` form (v 31 or 32), as the Safe recovers it;
  - an owner contract's signature goes to the Safe's own `checkNSignatures`, where the owner answers `isValidSignature` in the form the Safe's version uses, with at most 2,000,000 gas;
  - an approved hash (v 1) goes there too, and must be approved on chain.

  A proposal's signature must be its sender's. A signature is standalone: 65 bytes, or a contract signature with its data at offset 65. A Winterlock owner's signature must be in its one form (nothing above the Safe's address in its third word, which the owner doesn't read), and an ordinary key has one signature of each form per transaction: anyone can turn one into another that recovers to the same key, so a second is taken as a repeat.
- **Every signature is kept.** An owner may have several for one transaction: each device of a Winterlock owner signs with keys of its own, and the list shows them all (`confirmations`, in the order they came, the same owner perhaps more than once). Safe's service keeps an owner's first only.
- **A write is answered only once it is on disk:** one SQLite transaction with `synchronous = FULL`. The same signature again is taken without an error. Signatures are never dropped. A transaction's data is let go `queueKeepDataDays` (30) after its nonce was used, if this relayer didn't see it executed: the list then shows `data: null` and `dataDropped: true`, with its hash and every signature as before (the app's stale-key check reads the signatures). Reads come from the database, with no cache. Each chain's queue has a database file of its own next to the relayer's (`relayer.sqlite` → `relayer-queue-11155111.sqlite`), of at most `RELAYER_QUEUE_MAX_BYTES` (512 MB unless set): a full one answers 507 and takes nothing new, and the relayer's own records and the other chains' queues keep their room. The relayer logs a line starting `ALERT:` when a file passes half, 80% and 95%, and when Safes not yet served fill 80% of their share.
- **Hand-ins are in the list too.** A transaction handed in (`POST /transactions`) puts each of its signatures that counts into the queue as soon as the Safe and the nonce check out, before anything else about it is checked. So even a hand-in refused for its refund leaves its signatures in the list. Its `proposer` is null. A hand-in with an owner's signature the queue can't keep (the owner's or the Safe's room is full) is refused, 409: the list must hold every signature on its way to the chain.
- **Executed** means this relayer saw it included: sent by itself, or by someone else while it waited. Then `transactionHash` and `isSuccessful` are set, and `signatures` is the blob it was sent with, when this relayer sent it. The queue doesn't watch the chain beyond that: an execution it didn't wait for shows as not executed, and the app's own scan of the chain finds it.
- **The Safes it serves:** one of Safe's official proxies, of any version (its runtime code), whose singleton is one of Safe's official ones of v1.3.0 to v1.5.0 on that chain (`exposure/src/lib/known.ts`), with at most 32 owners and a Winterlock owner. An old Safe moved to a newer singleton keeps its old proxy, which only passes calls on. The same holds for quotes, hand-ins and setups. Both are read and compared before anything else is read, so a contract that only answers like a Safe is refused at once. A local test chain names its own release instead (`RELAYER_SAFES_<chain id>`).
- **Nonces:** not used yet, and at most `queueAhead` past the Safe's. A hand-in further ahead is refused too.
- **At one nonce:** at most 5 transactions, of them at most 2 proposed by one owner. A cancel (to the Safe itself, nothing sent, no data, a call) doesn't count toward them, at most one per owner and nonce, so a nonce full of one owner's proposals can still be rejected; another owner proposing the same cancel confirms it. Each refusal (409) names its limit. `GET /` gives these limits as `queueLimits`, for a client to check before it signs.
- **The count** in the list goes up to 10,001: past it, it says only "more".
- **Public data only,** readable by anyone, as at Safe's service.

Hand-ins from before the queue are added to it once, when the relayer starts (`backfill`).

Every room is checked twice: before a signature is asked of the chain, and again right before the write, with nothing awaited in between, so that requests that came together can't all pass it. Limits come before work: an owner's and the Safe's room are checked before a signature is asked of the chain, the Safe's state is read once per block, and a hand-in's signatures are split into no more parts than the Safe has owners, of at most 8,192 bytes each. The list is read from the database a page at a time; a page carries at most 2 MB of data and signatures, and `next` goes on from where it ends.

Its limits, for the user to decide (`DEFAULT_LIMITS` in `src/config.ts`):

| Limit | Proposed | Why |
|---|---|---|
| Transactions at one nonce of a Safe | 5, 2 of one owner | Cancels apart: one per owner. A hand-in isn't held to them. |
| Nonces past the Safe's | 16 | With 5 a nonce and the cancels apart, at most 17 × (5 + owners) pending; a client reads them page by page. |
| A signature's size | 8,192 bytes | A Winterlock owner's transaction signature is about 1.9 KB standalone. Safe's service takes at most 5,000 bytes. |
| Signatures of one owner for one transaction | 4 | A Winterlock owner has 3 slots, each a device that signs apart. |
| A transaction's data | 65,536 bytes | |
| Writes per minute, per client address and per Safe | 30 and 30 | Each is checked on chain. A Safe's count only takes writes that are taken, so that nobody else can use it up. |
| A Safe's pending transactions | 1 MB | Data and signatures from the Safe's nonce on, and each row's cost besides (1 KB a transaction, 512 bytes a signature: what SQLite keeps beyond the bytes). 409 over it. |
| What the queue stores for a Safe in a day (UTC) | 4 MB | At any nonce, history too: a Safe that moves its nonce and fills its room again. 409 over it. `RELAYER_QUEUE_BYTES_PER_SAFE_PER_DAY` sets it. |
| Data of transactions not executed here | 30 days after their nonce was used | Then it is let go; signatures stay. Once an hour, up to 200 Safes a chain, those checked longest ago first. `RELAYER_QUEUE_KEEP_DATA_DAYS` sets the days. |
| The same, for a Safe the relayer hasn't served yet | 64 KB | A Safe is served once a setup or a transaction of it is included. A Safe's first steps go through a setup (`POST /setup`), which gives it the larger room. |
| What Safes not yet served may store in all | 25% of a chain's file | Nothing is dropped, so the rest stays for the Safes the relayer serves. 507 over it. |
| Requests per minute for Safes not yet served | 300 | Quotes, hand-ins and queue writes, all clients together. Each is read from the chain; Safes the relayer has served don't count. Over it: 503, with Retry-After. Anyone can use it up with requests that name made-up Safes, so a Safe should be set up through the relayer before it relies on the queue. |
| Node calls that requests cause | 2,000 a minute, none a day | Counted where they happen, all requests together (a request that never reaches the chain costs nothing); `RELAYER_CALLS_PER_MINUTE` and `RELAYER_CALLS_PER_DAY` set them for the node's plan, 0 for none. Past them: 503, with Retry-After; so is a node that fails, wherever the relayer reads it. The senders have a client of their own, outside this budget. |

A ceiling that answers 503 logs an `ALERT:` line, at most once per five minutes each. One SQLite connection takes at most 10 attached files: the relayer serves up to 9 chains' queues.

Requests are limited per client address and per Safe; over the limit the answer is 429, with Retry-After. A quote's Safe limit is per client too, since a quote asks nothing of the owners. A Safe's limits for queue writes and hand-ins count only what is stored new: a refused request, or a repeat of a signature or hand-in already kept (they are public), counts for the client alone. A queue that holds as many transactions at a nonce, signatures of an owner for a transaction, or bytes of a Safe's pending transactions, as it keeps answers 409: asking again doesn't help. When the relayer's node fails, the answer is 503 with Retry-After. A chain can have a second RPC URL for the senders alone (`RELAYER_SEND_RPC_<chain id>`), so that requests can't use up the senders' node.

## What it checks

At the quote: the Safe has at least one Winterlock owner, an AdminOwner (`src/admin-owner.ts`: the proxy to AdminOwner's code); the inner call succeeds at the latest block (Safe's SimulateTxAccessor, which measures it as the Safe does); the Safe holds enough to pay the total and what the call sends.

At the hand-in: the refund pays this relayer (receiver, gas price 1, USDC or ETH); at least the fee is sure (`baseGas`); `execTransaction` succeeds and its inner call too, simulated at the latest block from the sending account at today's gas price. A later nonce than the Safe's: its signatures are checked with Safe's `checkSignatures`, and it waits for its turn.

Before sending: it is the Safe's next nonce, it still executes, and the least it pays covers today's gas and what the relayer keeps (`RELAYER_KEEP_USD`). Otherwise it waits; the relayer never asks anyone to sign again, since a nonce has only two one-time keys. After `RELAYER_MAX_WAIT_SECONDS` (7 days) the relayer stops trying and marks it refused. That cancels nothing: a signed Safe transaction has no end date, and anyone can still send it. Only another transaction at the same nonce takes it back.

## What can go wrong

| Case | What happens |
|---|---|
| Someone else sends the signed transaction first | The relayer is still paid (the receiver is named); the record says `sentByOthers`. If its own try was in flight, that try fails and costs its gas. |
| The inner call fails | The quote and the hand-in refuse it. If it starts failing later, the transaction waits. Sent and failing anyway, the Safe still pays and the nonce is used. |
| The Safe can't pay | The quote and the hand-in refuse it; later, it waits. |
| Gas rises after signing | It waits until the refund covers the gas and the fee again. |
| The relayer is gone | Nobody is locked in: any account can send a signed Safe transaction. |
| The sending key is stolen | It holds a little ETH for gas and has no power over any Safe; fees go to the fee account, whose key the relayer doesn't hold. |

A Safe v1.4.1 pays an ETH refund with `send` (2,300 gas), so the fee account must be an ordinary account; a Safe there would make every ETH-paid transaction fail (GS011).

## Running it

```sh
npm install
npm run keys                # a new sending key and fee account (.env, fee-account.env)
# add RELAYER_RPC_11155111 to .env (relayer.env.example names the other settings)
npm run build && npm start  # listens on 127.0.0.1:8547
```

It runs as one file, `dist/relayer.js`, on Node 24 (`node:sqlite`). The sending account needs a little Sepolia ETH.

Send the fee account 1 wei and 1 unit of USDC once, before its first refund (the relayer warns at start while either is zero). Otherwise the first refund in each currency creates state inside the Safe's payment: the account itself, or its token balance. The quote counts that, but on Sepolia it costs about 184,000 and 98,000 gas, more than a usual transaction, and the first Safe pays it.

## Code

It shares code with the app rather than copying it: the Safe transaction and its encoding (`app/src/lib/safe.ts`) and the gas table and the `baseGas` estimate (`app/src/lib/refund-gas.ts`).

- `src/terms.ts`: the total and the refund fields.
- `src/quote.ts`, `src/handin.ts`: the two POST calls.
- `src/sender.ts`: waits, sends, follows, sends again with higher fees if a transaction sits.
- `src/chain.ts`: reads (the Safe, its owners, the simulations, gas and ETH prices).
- `src/setup.ts`, `src/admin-ops.ts`, `src/apply-ops.ts`: an owner's setup, its list of admin operations, and its operations sent alone.
- `src/store.ts`: the transactions, setups and admin operations, in SQLite.
- `src/server.ts`, `src/limits.ts`, `src/main.ts`.

## Tests

`npm test`: unit tests of the totals, and end to end on a local anvil: the key verifiers at their pinned addresses and a Safe v1.4.1 release (`app/e2e/local_chain.py`), AdminOwner's code at its address (the proved runtime bytes, `formal/owner-evm/AdminOwner.runtime.hex`), a 6-decimal test token in USDC's place, members whose AdminOwners sign with the app's own core (its WebAssembly: `npm run wasm` in `app/` first). They cover a quote in USDC and in ETH, the hand-in and the sending, and the cases above. On a fork of Sepolia (`RELAYER_FORK_URL`, with the phone example), `test/setup.test.ts` and `test/admin-ops.test.ts` cover setups and the lists of admin operations: kept once they would apply, another operation under a kept number refused (also in a setup), and the list over HTTP. They also cover operations sent alone: a slot set, then emptied, applied at once, and the owner's next transaction paying back its setup and those operations. They need Foundry's anvil, Safe v1.4.1's build (`contracts/setup.sh`, or `SAFE_141_BUILD`) and the signer's virtualenv (`WINTERLOCK_PYTHON`).

`test/sepolia.test.ts` is the trial on Sepolia itself, through a running relayer's HTTP API: it builds Safes with AdminOwners (admin keys held in the test as the app's in the browser, key trees of height 10, as the app's) from a funded throwaway account, and compares each transaction's gas and payment with its quote. It runs only with `RELAYER_LIVE_URL` and `RELAYER_TRIAL_ENV` (a file holding `RELAYER_TRIAL_KEY`), and spends test ETH and about 4 test USDC.
