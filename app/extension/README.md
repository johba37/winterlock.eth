# The app as a browser extension

A spike (December 2026): the signer app, unchanged, as a Chromium extension (Manifest V3) whose
side panel holds it. The side panel stays open while the member moves between tabs, so the board's
serial port, opened there, stays open with it. Sites reach it as their wallet through an EIP-6963
provider and a content script ("Dapps" below).

- `manifest.json`: the extension. Its `side_panel` is the app's `index.html`, and its Content
  Security Policy is the web app's (`script-src 'self' 'wasm-unsafe-eval'`). Its permissions are
  `sidePanel`, `storage` (only `storage.session`: the key the password unlocks, in memory until the
  auto-lock or until the browser closes, `src/lib/vault.ts`), `alarms` (with the side panel closed, an
  alarm wakes background.js when the auto-lock is due, and it drops that key) and `unlimitedStorage`: the keys are in the extension's IndexedDB, which Chrome
  counts as best-effort storage it may evict under storage pressure (`navigator.storage.persist()`
  answers no in an extension's page), and the permission exempts it. Chrome names no warning for
  it at install. Its content scripts run on https sites and on localhost, top frames only, so Chrome
  says on installing that it can read and change data on those sites. Its `key` fixes the extension's ID while it is loaded unpacked:
  `ejblmljcmhepodkhfkhjnahbdipehhib`, wherever the folder is, so its storage stays. The store's
  copy has the store's own ID: its upload leaves the `key` field out.
- `background.js`: the service worker. The toolbar button opens the side panel, and a page's request
  opens it when it is closed.
- `inpage.js`, `content.js`: the provider in the page and the script that carries its requests
  ("Dapps" below). The build puts the icon into `inpage.js`.
- `icons/`: rendered from the brand mark by `scripts/make-icons.mjs extension`.
- `../scripts/build-extension.mjs`: puts these next to a production build of the app.
- `store/`: the Chrome Web Store listing (texts, privacy answers, reviewer steps) and its pictures,
  taken by `../e2e/store-shots.spec.ts` and framed by `../scripts/store-images.mjs`; and
  `store/FIREFOX.md`, the same for addons.mozilla.org.
- Firefox: the same files with a manifest of Firefox's, which `../scripts/manifests.mjs` writes
  from this one (a sidebar for the side panel, a background script for the service worker, the
  add-on's ID and data declaration). `background.js` and `content.js` serve both browsers.

## Build and load

```sh
cd app
npm run extension                 # WebAssembly, type check, vite build into dist-extension/, this folder's files
```

`VIRTUAL_BOARD=1` adds the virtual board, for tests. `VITE_WALLETCONNECT_PROJECT_ID=<the ID>`
gives the build WalletConnect (below, "Dapps through WalletConnect"); without it the home offers
none. The ID isn't in the repository; a published build contains it, as every dapp's does.

In Chrome, Edge or Brave: open `chrome://extensions`, turn on Developer mode, click "Load
unpacked" and choose `dist-extension/`. Pin Winterlock in the toolbar; its button opens the side
panel. After a new build, click the extension's reload arrow on `chrome://extensions`.

### A release

First bring the bundled warning list up to date (`src/lib/warnlist-bundled.ts`), and commit what
the script writes:

```sh
git ls-remote https://github.com/phishdestroy/destroylist refs/heads/main   # their latest commit
node scripts/update-warnlist.mjs <that commit>   # downloads, checks and writes src/data/phishdestroy.*
```

If it says that meta.json was built from another commit, their `dist` branch hasn't caught up with
`main` yet: run it with the commit it names. The build reads only the committed copy, offline.

```sh
VITE_WALLETCONNECT_PROJECT_ID=… RELAYER_URL=https://… npm run extension:zip   # the same, then release-extension/: the zip and SHA256SUMS
```

`scripts/pack-extension.mjs` packs `dist-extension/` into `winterlock-extension-<version>.zip`,
one folder inside, to unpack and load as above. From the same build it writes
`winterlock-extension-<version>-store.zip`, the Chrome Web Store's upload: the files at the zip's
root and the manifest without `key` (`store/README.md` has the listing); and
`winterlock-extension-<version>-firefox.zip`, addons.mozilla.org's (`store/FIREFOX.md`). The same build gives the same zip on any machine:
the files sorted, stored without compression, one fixed date. It refuses a build with uncommitted
changes, whose commit wouldn't say what is in it. `RELAYER_URL` is the build's default relayer
(`src/lib/relayer.ts`) and the project ID is WalletConnect's; both are part of the build, so a
rebuild needs the same ones. The site's page
`extension/` (at the repository's root) names the release and its SHA-256.

The extension is a new origin with its own storage: a browser is set up again there, with a new
device key paired by the admin key.

## The board in the side panel

Chrome shows no port chooser for a side panel. There, `navigator.serial.requestPort()` fails at
once with `NotFoundError` ("No port selected by the user"), on a real click too. That was Chrome
for Testing 159, 2026-12-07, with a real mouse event sent to the panel. In a tab of the extension
the same call shows the chooser. So in the panel, "Connect the board" (the board as the admin
device, in the setup) opens a small window of
the extension's (`#/choose-port`, `src/screens/choose-port.tsx`):

1. The member clicks "Choose the board's port" there; the browser's chooser opens over the window.
2. The window tells the panel which port (its USB IDs), over `chrome.runtime` messages, and closes.
3. Web Serial's permissions belong to the origin, which the panel shares with the window. So the
   panel finds the port among those the extension may use (`getPorts()`) and opens it itself.

Once a port is allowed, the panel connects to it without the window (`connectGranted`). The window
is a normal one: a popup-type window got no chooser either, at least on a virtual display without a
window manager. The code is in `src/lib/extension.ts` and `src/board/serial.ts` (`choosePort`); in
the web app nothing changes.

## Dapps

Under an AdminOwner, a site uses the extension as its wallet; the code is
`src/lib/dapp-ext.ts` (the side panel's answers) and `src/screens/dapp-ask.tsx` (what the member
approves).

1. `inpage.js` runs in the page's own world and announces an EIP-1193 provider through EIP-6963:
   name Winterlock, rdns `eth.winterlock`, the extension's icon. It doesn't take `window.ethereum`.
2. Its requests go by `window.postMessage` to `content.js`, which sends them to the extension
   (`chrome.runtime.sendMessage`). The side panel answers its own window's tabs; the site is the
   browser's word for the sender's origin.
3. With no panel open in the window, `content.js` answers `eth_chainId` (the last chain it saw, initially the build default) and
   `eth_accounts` (none) itself. For anything else it asks `background.js` to open the panel
   (`chrome.sidePanel.open`), waits until the panel says it is there, and asks again; if the panel
   doesn't open, the page gets 4900 and is told to open it from the toolbar. Chromium for Testing
   opened it even for a request the page made at load, with no click (2026-12-09); Chrome may want
   the member's gesture.

What a site gets:

- `eth_requestAccounts`: the member connects the site once, to one of their Safes on the default network (the
  Winterlock Wallet is offered even before it exists). Connected sites are listed on the home,
  each with Disconnect; the site then hears `accountsChanged([])`.
- `eth_sendTransaction`: reviewed in the panel as the transfer screen shows a transaction, and
  quoted by the relayer. A 1-of-1 Safe's is signed and handed to the relayer, and the site gets the
  transaction's hash once it is sent; a Winterlock Wallet not on the chain yet is created first.
  With more owners it is proposed at Safe's service, and the site gets the SafeTx hash. The member
  may put it in the Safe's batch instead, and the site gets the same answer once the batch is out.
- `wallet_sendCalls` (EIP-5792): the calls, shown together, go in the Safe's batch whole. The site
  gets `{id}` once the batch is out: its own id if it gave one, else the SafeTx hash.
  `wallet_getCallsStatus` follows it through the relayer, the queues and the chain (100, 200, 400,
  500); `wallet_getCapabilities` says atomic batches are supported for the site's Safe on its network.
  Refusals: 5700 for a capability not marked optional, 5710 for another chain, 5720 for an id the
  site used before, 5740 for more than 10 calls or 32,768 bytes of data.
- `personal_sign`, `eth_signTypedData_v4`: shown as text or as typed data's fields, then a
  SafeMessage signed by this browser's key (AdminOwner's message type) for a 1-of-1 Safe on the
  chain. The Safe must accept the signature (`isValidSignature`, EIP-1271) before the site gets it.
  A Safe that isn't on the chain yet can't sign messages (ERC-6492 may come later).
- `wallet_switchEthereumChain` for a connected site asks the member to approve a Safe on the
  requested network. Disabled networks are refused (4902). Reads go to the member's RPC. `eth_sign`, the older typed-data
  methods and raw transactions are refused (4200).

A Safe's batch (`src/lib/batch.ts`, `src/screens/batch.tsx`) holds the calls the member put in it,
for one Safe on one chain, kept in the app's storage until the member signs or discards it; the
sites waiting for their answers live only as long as the panel. A bar on every screen says how
many calls it holds. Its screen shows each call with the site that asked for it; a site's request
is removed whole, and its site gets a rejection (4001). A batch holds one site's calls: another
site's call joins only after a warning, when the member holds a button, since the calls then stand
or fall together and the sites' transactions share one hash. Signed, it is one SafeTx: one call as it is, more as a delegatecall to Safe's
MultiSendCallOnly v1.4.1, checked by its code hash, through the relayer's quote like any
transaction. At most 10 calls and 32,768 bytes of data, half of what the relayer's queue takes.

A site that floods the member is held back (`src/lib/quiet.ts`): at most 4 of its requests wait at
once, and another is refused at once (-32005). Once the member has rejected 3 of its requests
within two minutes, its requests are refused (4001) without showing for five minutes; a bar says
so, and the member can allow them again sooner.

A connected site's request for a transaction or a signature that is refused before it can wait
(a call to the Safe itself, `eth_sign`, a malformed one) still shows: a bar on every screen names
the site and what it asked, with why in a fold, until the member dismisses it or the panel closes
(`src/screens/dapp-refused.tsx`). The site's answer is the same, and nothing is signed.

A request opens automatically unless the member is filling in a form or an action is running.
In that case a bar names the site and what it wants. The member can open the request from the bar.
When a request opens automatically, buttons such as Connect and Sign ignore clicks for the first
second and presses that began on the previous screen. Reject and Close work immediately.

The panel shows the result of an answer. If another request is waiting, the result folds into
one line above it. Closing a refusal goes straight to the next request or back to the previous
screen. A page that closes or navigates drops its requests the member hasn't approved.

## Dapps through WalletConnect

A dapp in another browser or on a phone connects through WalletConnect (#10):
`src/lib/walletconnect.ts` runs Reown's WalletKit, bundled and loaded only when used. On the home,
"Connect a dapp in another browser or on a phone" takes the dapp's QR code (the camera, a photo or
a video) or its pasted `wc:` link. The dapp's session is a site for `src/lib/dapp-ext.ts`: the
same requests get the same answers as above, and wait in the same queue and on the same screens.
Connecting is one of them: the member picks the Safe the dapp sees. The connected dapps are listed
on the home, each with Disconnect.

- **The dapp's name and URL are its own word.** The screens say so. Verify, WalletConnect's check
  of a dapp's domain, is switched off with the rest of what the SDK would reach besides the relay.
- **Offered:** `eth_sendTransaction`, `personal_sign`, `eth_signTypedData_v4`,
  `wallet_switchEthereumChain`, and the reads the dapp lists. Methods the panel refuses to these
  dapps (`wallet_sendCalls` and the other batch methods) aren't offered. A dapp that requires them still
  gets the session, and those requests get 4200. The dapp must offer an enabled network. The panel
  prefers required networks over optional ones and uses the build's network order within each.
  Only the chain approved at connection time can serve requests in that session.
- **One page at a time.** WalletKit keeps its keys and sessions in the extension's IndexedDB, and
  two pages running it would both get a dapp's requests. A Web Lock gives it to the first page that
  starts it, the side panel or an extension tab. Another page says WalletConnect runs elsewhere,
  and takes over once that page closes.
- **Only while a page is open.** The service worker holds nothing. With no Winterlock page open,
  the relay keeps a dapp's requests until one opens; the dapp stops waiting at the request's expiry
  (sign-client's default is 15 minutes). A request that expires before the member approves it is
  dropped.
- **Approved once.** A request the member approved is kept (setting `wc:started`) until the dapp
  has its answer. If the page closes in between, the request isn't shown again when a page opens,
  where approving it again would sign with the nonce's other one-time key, or send twice. The dapp
  gets the kept answer, or an error that says the request was being signed.
- **Network:** the relay, `wss://relay.walletconnect.org`, the one origin the Content Security
  Policy adds. Telemetry, Verify, push registration and the payments client are switched off, and
  a guard refuses any fetch to WalletConnect's or Reown's servers (docs/notes/walletconnect.md).

## Tests

- `test/extension.test.ts`: the panel's side of the window, with a fake `chrome` and Web Serial.
- `test/dapp-ext.test.ts`: the panel's answers to pages: messages and their hashes, connecting,
  the queue, reads with their errors, and the window and frame a request must come from.
- `test/walletconnect.test.ts`: WalletConnect against a stand-in WalletKit: connecting, requests
  in the queue, the one-page lock, and approved requests never shown again.
- `e2e/extension-dapp.spec.ts`: a test page using the extension as its wallet, on a fork of Sepolia
  with the relayer's build (app/README.md, "A site and the extension, locally").
- `e2e/extension-walletconnect.spec.ts`: a dapp on Reown's own SDK in the test process, through the
  live relay, with the extension as its wallet on the same fork (app/README.md, "A dapp through
  WalletConnect, locally"). Its package needs `VITE_WALLETCONNECT_PROJECT_ID`.
- `e2e/extension.spec.ts`: Chromium with the package loaded (a build with `VIRTUAL_BOARD=1`). It checks:
  - the ID and the side panel's behaviour;
  - the app in an extension page, with Web Serial present;
  - a click that opens the side panel with the app in it;
  - "Connect the board" in the panel's setup: the window, the browser's chooser over it, "no port
    chosen" when the window closes, and the window's message reaching the panel;
  - the virtual board's setup as the admin device in an extension tab (the board's WebAssembly, a
    worker), up to the owner its admin key gives;
  - the panel staying the same document across a tab switch;
  - after a reload, the panel starting the virtual board from the flash the tab saved in the
    extension's storage (set up, so locked);
  - no page errors and nothing refused by the Content Security Policy.

  With a display, ffmpeg takes pictures of the whole window, the side panel and the chooser
  included:

  ```sh
  VIRTUAL_BOARD=1 RELAYER_URL=http://127.0.0.1:9 npx --no-install vite build --outDir /tmp/wl-ext --emptyOutDir
  node scripts/build-extension.mjs /tmp/wl-ext
  EXTENSION_DIR=/tmp/wl-ext xvfb-run -a -s "-screen 0 1400x880x24" \
    npx --no-install playwright test -c playwright.extension.config.ts
  ```

  `RELAYER_URL=http://127.0.0.1:9` gives the package a default relayer that nothing answers, so a
  test reaches only the relayer it names in Settings, never one running on this machine (the app's
  `playwright.config.ts` does the same for its builds).

  Playwright doesn't attach to a side panel's page, so the test drives the panel over the
  DevTools protocol (a debugging port and a WebSocket). Google Chrome ignores `--load-extension`;
  Playwright's Chromium (Chrome for Testing) loads it.
- Not tested here: choosing a real port. That needs the board: the member's test below.

## The member's test with the board

1. Load the package unpacked (above), open the side panel, choose "Set up this browser with your
   admin key", then the board.
2. Click "Connect the board". In the window that opens, click "Choose the board's port", pick
   the board's port (CP2102 on the usual boards), and click Connect. The window closes, and the
   panel shows the board connected.
3. Switch tabs, open a dapp, come back: the board stays connected, and the side panel keeps
   showing its state.
4. Unplug and plug the board back in: the panel opens the allowed port again by itself.

A board needs firmware 0.2.0 or newer to be an admin device; the setup says so for an older one.
A board set up as a member's board (24 words) is shown as such: erased from its menu, it is set up
again as the admin device.

## Not yet

- WalletConnect's requests with no Winterlock page open: the service worker would have to hold the
  relay's connection and open the panel, which needs the member's gesture.
- Firefox: a second manifest (an add-on ID, a data-collection declaration, `sidebar_action`, an
  event page instead of a service worker). Web Serial in a Firefox extension's sidebar is untested.
- A store listing.
