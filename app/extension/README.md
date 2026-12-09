# The app as a browser extension

A spike (December 2026): the signer app, unchanged, as a Chromium extension (Manifest V3) whose
side panel holds it. The side panel stays open while the member moves between tabs, so the board's
serial port, opened there, stays open with it. Sites reach it as their wallet through an EIP-6963
provider and a content script ("Dapps" below).

- `manifest.json`: the extension. Its `side_panel` is the app's `index.html`, and its Content
  Security Policy is the web app's (`script-src 'self' 'wasm-unsafe-eval'`). Its only permission is
  `sidePanel`; its content scripts run on https sites and on localhost, top frames only, so Chrome
  says on installing that it can read and change data on those sites. Its `key` fixes the extension's ID while it is loaded unpacked:
  `ejblmljcmhepodkhfkhjnahbdipehhib`, wherever the folder is, so its storage stays. A store listing
  gets the store's own ID, and the store doesn't take the `key` field.
- `background.js`: the service worker. The toolbar button opens the side panel, and a page's request
  opens it when it is closed.
- `inpage.js`, `content.js`: the provider in the page and the script that carries its requests
  ("Dapps" below). The build puts the icon into `inpage.js`.
- `icons/`: rendered from the brand mark by `scripts/make-icons.mjs extension`.
- `../scripts/build-extension.mjs`: puts these next to a production build of the app.

## Build and load

```sh
cd app
npm run extension                 # WebAssembly, type check, vite build into dist-extension/, this folder's files
```

`VITE_WALLETCONNECT_PROJECT_ID` in the environment gives the build WalletConnect, as for the web
app. `VIRTUAL_BOARD=1` adds the virtual board, for tests.

In Chrome, Edge or Brave: open `chrome://extensions`, turn on Developer mode, click "Load
unpacked" and choose `dist-extension/`. Pin Winterlock in the toolbar; its button opens the side
panel. After a new build, click the extension's reload arrow on `chrome://extensions`.

### A release

```sh
RELAYER_URL=https://… npm run extension:zip   # the same, then release-extension/: the zip and SHA256SUMS
```

`scripts/pack-extension.mjs` packs `dist-extension/` into `winterlock-extension-<version>.zip`,
one folder inside, to unpack and load as above. The same build gives the same zip on any machine:
the files sorted, stored without compression, one fixed date. It refuses a build with uncommitted
changes, whose commit wouldn't say what is in it. `RELAYER_URL` is the build's default relayer
(`src/lib/relayer.ts`); it is part of the build, so a rebuild needs the same one. The site's page
`extension/` (at the repository's root) names the release and its SHA-256.

The extension is a new origin with its own storage: a board is added again there (the app adopts
a board that's already set up: its PIN on the board, no transaction), and a device key is paired
again.

## The board in the side panel

Chrome shows no port chooser for a side panel. There, `navigator.serial.requestPort()` fails at
once with `NotFoundError` ("No port selected by the user"), on a real click too. That was Chrome
for Testing 159, 2026-12-07, with a real mouse event sent to the panel. In a tab of the extension
the same call shows the chooser. So in the panel, "Connect a board by USB" opens a small window of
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
3. With no panel open in the window, `content.js` answers `eth_chainId` (Sepolia) and
   `eth_accounts` (none) itself. For anything else it asks `background.js` to open the panel
   (`chrome.sidePanel.open`), waits until the panel says it is there, and asks again; if the panel
   doesn't open, the page gets 4900 and is told to open it from the toolbar. Chromium for Testing
   opened it even for a request the page made at load, with no click (2026-12-09); Chrome may want
   the member's gesture.

What a site gets:

- `eth_requestAccounts`: the member connects the site once, to one of their Safes on Sepolia (the
  Winterlock Wallet is offered even before it exists). Connected sites are listed on the home,
  each with Disconnect; the site then hears `accountsChanged([])`.
- `eth_sendTransaction`: reviewed in the panel as the transfer screen shows a transaction, and
  quoted by the relayer. A 1-of-1 Safe's is signed and handed to the relayer, and the site gets the
  transaction's hash once it is sent; a Winterlock Wallet not on the chain yet is created first.
  With more owners it is proposed at Safe's service, and the site gets the SafeTx hash.
- `personal_sign`, `eth_signTypedData_v4`: shown as text or as typed data's fields, then a
  SafeMessage signed by this browser's key (AdminOwner's message type) for a 1-of-1 Safe on the
  chain. The Safe must accept the signature (`isValidSignature`, EIP-1271) before the site gets it.
  A Safe that isn't on the chain yet can't sign messages (ERC-6492 may come later).
- `wallet_switchEthereumChain` to Sepolia; any other chain is refused (4902) while the owner
  contract is unaudited. Reads go to the member's RPC as they are. `eth_sign`, the older typed-data
  methods, `wallet_sendCalls` and raw transactions are refused (4200).

A request arriving while the panel shows the home goes straight to its screen; on any other screen
a bar says a site is waiting, so nothing the member is doing is cut off. A page that closes or
navigates drops its requests the member hasn't approved.

## Tests

- `test/extension.test.ts`: the panel's side of the window, with a fake `chrome` and Web Serial.
- `test/dapp-ext.test.ts`: the panel's answers to pages: messages and their hashes, connecting,
  the queue, reads with their errors, and the window and frame a request must come from.
- `e2e/extension-dapp.spec.ts`: a test page using the extension as its wallet, on a fork of Sepolia
  with the relayer's build (app/README.md, "A site and the extension, locally").
- `e2e/extension.spec.ts`: Chromium with the package loaded (a build with `VIRTUAL_BOARD=1`). It checks:
  - the ID and the side panel's behaviour;
  - the app in an extension page, with Web Serial present;
  - a click that opens the side panel with the app in it;
  - "Connect a board by USB" in the panel: the window, the browser's chooser over it, "no port
    chosen" when the window closes, and the window's message reaching the panel;
  - the virtual board's setup in an extension tab (the core's and the board's WebAssembly, a worker);
  - the panel staying the same document across a tab switch;
  - after a reload, the panel reading the board's record from the extension's storage and starting
    the virtual board from its saved flash;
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

1. Load the package unpacked (above), open the side panel, choose "Use a board".
2. Click "Connect a board by USB". In the window that opens, click "Choose the board's port", pick
   the board's port (CP2102 on the usual boards), and click Connect. The window closes, and the
   panel shows the board connected.
3. Switch tabs, open a dapp, come back: the board stays connected, and the side panel keeps
   showing its state.
4. Unplug and plug the board back in: the panel opens the allowed port again by itself.

A board with firmware 0.1.5 connects and reports its state (locked, then unlocked after its PIN).
This version of the app then refuses to adopt it until it runs 0.1.6 and has been erased and
recovered, since 0.1.5 computes the earlier owners.

## Not yet

- The dapp side: a content script that announces Winterlock (EIP-6963) and passes requests to the
  side panel. `sidePanel.open()` needs the member's gesture, so a dapp's request can't open a
  closed panel by itself.
- Firefox: a second manifest (an add-on ID, a data-collection declaration, `sidebar_action`, an
  event page instead of a service worker). Web Serial in a Firefox extension's sidebar is untested.
- A store listing.
