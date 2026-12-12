# The page's design

These are the definitions the lookup page follows: what it shows, the few things it draws, and the words it uses. They were settled over three rounds of mockups in December 2026. The library's model (README.md, "The model") decides the answers; this file decides how the page shows them.

## Scope: one question

The page answers one question about one account: **who can sign for it, and which of those signers' public keys are already known?**

- The balance is shown because it is what those signers control.
- History is shown only for that question: when a public key became known, and whether a Safe keeps the keys that have signed.
- Not on the page: transaction lists, holdings token by token, NFTs, contract code, gas, prices over time. For those the page links out to the network's explorer, and to Safe's app for a Safe.
- Anything that would need an index of the whole chain waits until there is one. That covers the first signature on every network, "signs for" beyond Safes, and totals across accounts.

## Two places and a line

Every signing picture is drawn on two levels, with one line between them: public above, private below.

- **Public (above the line).** Anyone can read it, and it is kept for good.
  - **The chain** is most of it: accounts and what they hold, contracts, the rule, and every transaction.
  - **Public, not on the chain** is a narrow band beside it. It holds signatures published elsewhere: confirmations at Safe's Transaction Service, sign-in messages, token permits.
- **Private (below the line).** Keys, recovery phrases and the devices that hold them.

What moves:

- **Funds** move only between accounts, on the chain. They never cross the line.
- **Signatures** are the only thing that crosses, and always upward. A key signs below the line; the signature lands on the chain or in the public band.
- **A public key** goes above the line in one of two ways:
  - in a signature: from an elliptic-curve signature anyone can compute the signer's public key;
  - by being written into a contract, as a passkey's or a hash-based signer's is.

The check comes down to one rule: **a signer's public key is known when it is above the line.**

- For an elliptic-curve key, that is what exposes it.
- For a hash-based key, it gives nothing that breaking elliptic curves could use.

## Five things

Each thing has one picture, the same everywhere.

1. **Account:** an address that holds funds, and the thing the visitor looked up. There are two kinds:
   - A *key account* has no code. Its address is a fingerprint of one key's public key, and that key alone signs for it.
   - A *contract account* is code on the chain that decides who may sign, such as a Safe or a smart wallet.

   Picture: blockie, short address, and what it holds. A contract account is drawn as a box, at the top and as a signer alike; a key is not.

2. **Signer:** what an account accepts signatures from. That is a key, or another contract: a Winterlock owner (AdminOwner), a standard owner, a nested Safe.
   - Safe calls its signers owners, so the page says "owner" for a Safe.
   - A key account is its own single signer.

   Picture: blockie and short address on a rail, ending in a signal.

3. **Rule:** how many signers must sign. For a Safe it is the threshold, Safe's own word, as in "2 of 3".

   Picture: the junction box.

4. **Key:** the secret that makes signatures. It is in a phone, a hardware wallet, a browser extension or a passkey, or behind a recovery phrase. It is never on the chain.

   Picture: a key glyph below the line, one per key, joined to its signer by the signature arrow. The glyph tells the two kinds apart without text: an elliptic-curve key has an oval bow, and a hash-based key's bow is a hash sign.

5. **Signature:** what a key sends up when it signs.

   Picture: an arrow up through the line.

## Signals: position lights

Each signer, and each account's answer, has one signal: a round head in which three lamps in a row are lit. Their angle carries the state, and their colour repeats it.

This is the order of a railway position-light signal: horizontal for stop, diagonal for caution, vertical for clear.

| Signal | Colour | State | From the model |
|---|---|---|---|
| horizontal | red | public key known | an owner's class `exposed`; a Safe's verdict `exposed` |
| horizontal | solid red | private key known | a key on a list of published keys (`src/lib/devkeys.ts`) |
| diagonal | violet | not known, or another way in | the classes `not-known` and `unknown`; the verdicts `exposed-as-owners-sign` and `cannot-tell` |
| vertical | amber | hash-based | the class `hash-based`; the verdict `protected` |

- The text says which state it is; the signal never stands alone.
- Amber is the signal's colour only. The words stay "Hash-based" and "Protected by hash-based owners", never "secure": the owners are research-stage and not audited, and an account can have other ways in.
- The verdict's title takes the signal's colour.

## Alpenglow surfaces

- **Exposure slab (V-09):** Safe results pair the answer with a graded exposure slab in a frosted resin case (`.slab`), showing the Safe's state mark and one cast layer per owner (`red` exposed, `violet` not-known, `amber` hash-based, neutral unknown) alongside each owner's short address, kind and state label.
- **Loading bands (V-36):** While a check runs, five slanted signer bands (`.bands--loading`) sweep a band of amber light on a 6 s loop above the live status line, with a compact row inside the Check button.
- **Failed bands (V-38):** When a check fails, the five slanted bands collapse smoothly over 700 ms into one flat red bar (`.bands--failed`) with no shake above the error message.

## One contract at a time

- A signer can itself be a contract with signers, to any depth: a Safe whose owner is a Safe whose owner is a smart account.
- The page always shows one contract: its signers, its rule, its findings.
- A signer that is a contract opens in its place on click, and the address bar keeps the path, so a step can be shared and the back button works.
- A path at the top shows the way down from the account looked up. Each step carries its signal, and the looked-up account's answer stays in view.
- The other direction works too: "Signs for" lists the Safes an address is an owner of, as Safe's Transaction Service knows them, and each opens on click.
- A loop (A signs for B signs for A) is shown as a loop, not followed.

## Findings and their pages

A result states each finding in one short line, and links to the finding's page. The page carries:

- the explanation;
- how the check sees it;
- what changes it: the steps, and a call to action.

The result itself states facts. Steps and calls to action live on the finding pages, with no urgency, no countdown and no "now".

The findings:

| Finding | What it is | Signal |
|---|---|---|
| `signed-on-chain` | An elliptic-curve key sent a transaction, an EIP-7702 delegation among them, so its public key can be computed from it. | red |
| `signed-in-public` | Signatures published off the chain, such as confirmations at Safe's Transaction Service, sign-ins and permits. | red |
| `written-in` | A passkey whose public key the account stores. | red |
| `same-key` | One key signs for several accounts, so one exposure reaches all of them. | red |
| `another-way-in` | Modules, a contract that isn't Safe's official one, an EIP-7702 delegate's code, a frame module, code the check doesn't know. The check can't tell what they allow. | violet |
| `private-key-known` | The key itself is public. Detected: development tools' default accounts, the BIP-39 test phrase's accounts, the keys 1 to 10 (`src/lib/devkeys.ts`). Not yet: enumerated weak generators (Profanity, Milk Sad, the 2022 Trust Wallet extension, brain wallets), reused signature nonces. | solid red |

- Each finding page gives examples for a key account, a smart account and a Safe, not only Safes.
- One more page, **what the check can't see**, is linked once from every result.

## Addresses: blockies

- Every address is shown as its blockie plus `0x1234…abcd`. The full address is one tap away, with a copy button.
- The blockie is ethereum-blockies, seeded with the lowercase address: the picture Etherscan and Safe's app show. A visitor who knows their Safe's picture finds it here.
- A blockie only says which address it is. Its colours mean nothing, it keeps its true colours, and it is round, never where a signal sits.

## Sources

Each fact carries where it came from: **Chain** (read at one block) or **Safe service** (Safe's Transaction Service).

## Words

Visitor text uses these words:

- account
- signer ("owner" for a Safe)
- threshold (a Safe's rule)
- key
- signature
- public key
- on the chain / off the chain

It avoids "EOA", "smart contract wallet" and "multisig". "ECDSA" and "P-256" appear only inside the evidence.

The standing rules, tested in test/explain.test.ts:

- Say "elliptic-curve key".
- Never say "quantum-vulnerable".
- Never call anything safe, secure, quantum-proof or quantum-safe, except to say that not knowing "doesn't make it safe".
- No score, no percentage, no years, no countdown.
- Don't say whether an attacker exists.
- The result states facts.
