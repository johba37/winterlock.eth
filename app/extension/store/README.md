# The Chrome Web Store listing

What the Chrome Web Store's developer dashboard asks for, field by field, to paste in. The upload
is `winterlock-extension-<version>-store.zip` from `npm run extension:zip` (`../README.md`, "A
release"): the same build as the download, with the files at the zip's root and the manifest
without its `key`. The store gives the item an ID of its own, so a browser that ran the download
sets up again in the store's copy, with a new browser key paired by the admin key.

## Package

- **Upload:** `release-extension/winterlock-extension-<version>-store.zip`.
- **Name and summary** come from the manifest: "Winterlock", and its `description` (at most 132
  characters).

## Store listing

**Description**

> Winterlock is a wallet for Safe accounts whose owner signs with hash-based keys, a kind of signature designed to resist quantum computers. It lives in Chrome's side panel, next to the page you're on.
>
> What it does:
> • Makes a Safe of your own, or joins a team's Safe as one more owner.
> • Shows balances, and sends ETH and tokens. You check each transaction and the relayer's fee before you sign.
> • Signs each transaction with a one-time key; the relayer sends it to the chain and is paid from the Safe.
> • Works as the wallet for the sites you connect, in the same browser (EIP-6963) or over WalletConnect. Every transaction and signature a site asks for waits for you in the side panel.
> • Keeps several Safes under one owner, with a switcher at the top.
>
> Your keys: your owner is a contract in your Safe. It checks the signatures of this browser's key, and an admin key made from 12 words adds and removes browser keys. The admin key can stay in the browser to start, and move later to an offline device: an Android phone or the Winterlock board. Removing the extension deletes this browser's keys; your 12 words bring your owner back.
>
> For now Winterlock runs on the Sepolia test network only. The owner contract and the extension have not been audited. Use test funds only.
>
> No accounts, no analytics, no ads. The source is public: https://github.com/winterlock-eth/winterlock

- **Category:** the dashboard's list; "Tools" fits best if it is there.
- **Language:** English.
- **Graphic assets** (`images/`, from `../../scripts/store-images.mjs`):
  - Store icon: the package's `icons/icon-128.png`.
  - Screenshots, 1280×800, in this order: `screenshot-1-home.png`, `screenshot-2-quote.png`,
    `screenshot-3-switcher.png`, `screenshot-4-owner.png`, `screenshot-5-welcome.png`.
  - Small promo tile, 440×280: `promo-small-440x280.png`.
  - Marquee (1400×560): optional, none.
- **Official URL / homepage:** https://winterlock.eth.limo/extension/
- **Support URL:** https://github.com/winterlock-eth/winterlock/issues

## Privacy practices

**Single purpose**

> Winterlock is a wallet for Safe accounts: it holds this browser's keys for the user's Winterlock owner, signs and sends the Safe's transactions, and is the wallet for the websites the user connects.

**Permission justifications**

- `sidePanel`:
  > The wallet's screens live in Chrome's side panel, so they stay open while the user moves between tabs. The toolbar button opens the panel, and a website's request opens it when it is closed.
- Host permissions (content scripts on `https://*/*`, `http://localhost/*`, `http://127.0.0.1/*`):
  > Websites find a wallet through an EIP-6963 announcement and talk to it through an EIP-1193 provider. Two content scripts, in the top frame only, put that provider in the page and carry the site's requests to the side panel. They don't read the page's content. Nothing happens for a site until the user connects it in the side panel, and every transaction or signature it asks for waits for the user's approval there. localhost and 127.0.0.1 are for developers testing their own sites.

- `storage`:
  > The wallet's keys are encrypted with the user's password. Once the user unlocks them, the decryption key is kept in storage.session (held in memory, not written to disk by the browser, not available to content scripts) until the wallet locks itself after a time without use or the browser closes, so the side panel can be closed and opened again without the password. Besides it, only the time of the user's last input is kept there.
- `alarms`:
  > The wallet locks itself after a time without use. While the side panel is closed no page of the extension runs, so an alarm wakes the extension's background script when the lock is due, and it removes the decryption key from storage.session. The alarm is used for nothing else.
- `unlimitedStorage`:
  > The wallet's keys are kept in the extension's IndexedDB. Without this permission Chrome may evict that storage under storage pressure, which would delete the user's keys.

**Remote code:** No.

> All code, including the WebAssembly, is in the package. The content security policy's 'wasm-unsafe-eval' lets that bundled WebAssembly run; nothing is fetched and run.

**Data usage**

What the extension sends, and to whom, is on the privacy page. The keys never leave the browser.

- **Financial and payment information:** yes. The Safe transactions the user approves, with their signatures, go to the relayer, which sends them, and for a Safe with more than one owner to Safe's Transaction Service.
- **Website content, web history, user activity:** no. The list of connected sites stays in the browser.
- **Authentication information:** no. Keys stay in the browser; signatures of transactions are the payment data above.
- **Personally identifiable information:** your choice. Nothing the extension sends is a name, email or postal address. The services it calls see the user's IP address, and Safe and owner addresses are pseudonymous.
- The three certifications all hold: no selling or transfer to third parties outside the approved uses, no use or transfer unrelated to the single purpose, no use for creditworthiness or lending.

**Privacy policy URL:** https://winterlock.eth.limo/extension/privacy/ (the page is `extension/privacy/index.html` at the repository's root; it is live once the site is published with it).

## Test instructions (for the reviewer)

> Winterlock runs on the Sepolia test network. It needs no account and no funds: on Sepolia the relayer creates a Safe for free and gives it a few test USDC.
>
> 1. Click Winterlock's toolbar button: the side panel opens.
> 2. "Set up this browser with your admin key" → "In this browser, to try Winterlock" → "Make my 12 words".
> 3. Note the 12 words, click "I wrote them down: hide them", type the three words it asks for, and click "Check".
> 4. The owner's address appears: click "I wrote them down", then "Sign it with my admin key". This browser's key goes into the owner.
> 5. "Make my Winterlock Wallet", then "Create it now". The relayer creates the Safe on Sepolia (about a minute) and gives it test USDC.
> 6. "New transfer": send 0.5 USDC to any address, check the quote, and click "Sign and send".
> 7. Optional, a website: open a site that lists installed wallets (EIP-6963) and works on Sepolia, choose "Winterlock" in its wallet list, and approve the connection in the side panel. Its transactions and signature requests wait in the side panel for approval.

## Before submitting

- The privacy page is published on the site (`build-site.sh` copies it).
- The publisher details in the developer account are the account holder's choice: the account
  asks whether you trade under EU law, and a trader's contact details are shown on the listing.
- Visibility: Public, Unlisted (anyone with the link) or Private (named testers). Every update
  goes through review again.
