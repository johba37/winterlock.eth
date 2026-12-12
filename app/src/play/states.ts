// The named states of the play page, and the screens to jump to. A state starts from an empty
// browser: `seed` writes its storage (the password, records, settings) and the stand-ins' data
// before the app opens at `route`; `then` runs once the app shows, for what only a click or a site
// reaches. To add one, add an entry: world.ts has the sample data and the seeds.

import { encodeFunctionData, maxUint256, parseAbi, parseEther, toHex } from 'viem'
import { putSetting } from '../lib/db'
import { lock } from '../lib/vault'
import { siteAsks } from './chrome'
import { BOB, CAROL, CHAIN, PAYEE, SAFE, SITE, USDC, WAITING_HASH, WALLET, type World, book, paired, password, safes, settings, site, waiting } from './world'

export interface State {
  id: string
  label: string
  route: string
  seed?: (db: IDBDatabase, w: World) => Promise<void>
  then?: (w: World) => Promise<void>
}

/** Typed data a site asks to sign: EIP-712's own example, on the sample chain. */
const MAIL = {
  types: {
    EIP712Domain: [
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' },
    ],
    Person: [
      { name: 'name', type: 'string' },
      { name: 'wallet', type: 'address' },
    ],
    Mail: [
      { name: 'from', type: 'Person' },
      { name: 'to', type: 'Person' },
      { name: 'contents', type: 'string' },
    ],
  },
  primaryType: 'Mail',
  domain: { name: 'Ether Mail', version: '1', chainId: CHAIN, verifyingContract: '0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC' },
  message: {
    from: { name: 'Cow', wallet: '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826' },
    to: { name: 'Bob', wallet: '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB' },
    contents: 'Hello, Bob!',
  },
}

/** An EIP-2612 permit a site asks to sign: 5,000 USDC for the payee, more than the team Safe holds. */
const PERMIT = {
  types: {
    EIP712Domain: [
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' },
    ],
    Permit: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
    ],
  },
  primaryType: 'Permit',
  domain: { name: 'USDC', version: '2', chainId: CHAIN, verifyingContract: USDC },
  message: { owner: SAFE, spender: PAYEE, value: '5000000000', nonce: '0', deadline: '1893456000' },
}
/** A site's calls asked for together (EIP-5792): 0.001 ETH to Bob and 0.002 ETH to Carol. */
export const PAY_BOB_AND_CAROL = {
  version: '2.0.0',
  chainId: toHex(CHAIN),
  from: SAFE,
  atomicRequired: true,
  calls: [
    { to: BOB, value: toHex(parseEther('0.001')) },
    { to: CAROL, value: toHex(parseEther('0.002')) },
  ],
}

/** A site the phishing list (src/data/phishdestroy.txt) names. */
const LISTED = 'https://aave-claim.io'

/** Waits for `selector` in the page, then clicks it. */
async function click(selector: string) {
  ;(await shown(selector)).click()
}

/** The first element `selector` finds, once there is one. */
async function shown(selector: string): Promise<HTMLElement> {
  for (let i = 0; i < 300; i++) {
    const el = document.querySelector<HTMLElement>(selector)
    if (el) return el
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`play: ${selector} never showed`)
}

/** Types `value` into the field `selector` finds, as a person does. */
async function type(selector: string, value: string) {
  const el = (await shown(selector)) as HTMLInputElement
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

/** The member's Safes listed, with the team Safe's two transfers waiting; Bob and Carol in the
 * address book. */
async function home(db: IDBDatabase, w: World) {
  await password(db)
  await settings(db, w)
  await paired(db)
  await safes(db)
  await waiting(w)
  await book(db)
}

/** The same, with the sample site connected to the team Safe. */
async function withSite(db: IDBDatabase, w: World) {
  await home(db, w)
  await site(db)
}

/** The new transfer's form filled in: 0.001 ETH to Bob. */
async function sendToBob() {
  await type('[data-testid="to-input"]', BOB)
  await type('[data-testid="amount-input"]', '0.001')
}

/** The same, with the member's own Winterlock Wallet chosen: funded, not created yet. */
async function wallet(db: IDBDatabase, w: World) {
  await home(db, w)
  await safes(db, WALLET)
}

/** A setup under way from the welcome's "Create a new wallet": the words are made at once. */
async function newWords(db: IDBDatabase) {
  await password(db)
  await putSetting(db, 'adminSetup', { adminDevice: 'browser', intent: 'create' })
}

/** One of the welcome's More options chosen: the phone holds the admin key. */
async function withPhone(db: IDBDatabase) {
  await password(db)
  await putSetting(db, 'adminSetup', { adminDevice: 'phone' })
}

/** A site asks once the home shows (the panel listens for sites by then); its answer is logged. */
const ask = (origin: string, method: string, params: unknown[] = []) => async () => {
  await shown('[data-testid="safe"]')
  siteAsks(origin, method, params).then(
    (a) => console.info(`play: ${origin} got`, a),
    (e) => console.error('play:', e),
  )
}

export const STATES: State[] = [
  { id: 'first-open', label: 'Welcome: three choices, nothing set up', route: '/' },
  { id: 'welcome-more', label: 'Welcome: More options open in place, the admin key’s three places', route: '/', then: () => click('[data-testid="go-setup"]') },
  { id: 'password', label: 'Setup, step 1: choose a password', route: '/setup/start/create' },
  { id: 'words', label: 'The 12 words, to write down', route: '/setup/key', seed: newWords },
  { id: 'words-check', label: 'The backup check: each word from four', route: '/setup/key', seed: newWords, then: () => click('[data-testid="admin-words-written"]') },
  { id: 'more-options', label: 'More options: a phone, the board, this browser', route: '/setup', seed: password },
  { id: 'read-key', label: 'Setup with the phone: read its setup code', route: '/setup/key', seed: withPhone },
  { id: 'slots', label: 'Your signer and its three slots', route: '/owner', seed: home },
  { id: 'home', label: 'Home: a team Safe, ETH, USDC and WETH, 2 waiting', route: '/', seed: home },
  { id: 'waiting', label: 'Waiting: the team Safe’s two transfers to sign', route: `/safe/${CHAIN}/${SAFE}/waiting`, seed: home },
  { id: 'sign', label: 'Team signing: 0.25 ETH to bob.eth, Confirm pinned', route: `/safe/${CHAIN}/${SAFE}/tx/${WAITING_HASH}`, seed: home },
  { id: 'send', label: 'Send: 0.001 ETH to Bob, filled in', route: `/safe/${CHAIN}/${SAFE}/send`, seed: home, then: sendToBob },
  {
    id: 'send-review',
    label: 'Send: checked before signing, Bob’s address in full',
    route: `/safe/${CHAIN}/${SAFE}/send`,
    seed: home,
    then: async () => {
      await sendToBob()
      await click('[data-testid="review"]')
    },
  },
  { id: 'wallet', label: 'Home: Winterlock Wallet, not created yet', route: '/', seed: wallet },
  { id: 'receive', label: 'Receive: the Winterlock Wallet’s address', route: `/safe/${CHAIN}/${WALLET}/receive`, seed: wallet },
  { id: 'move-in', label: 'I have a wallet: move your funds in', route: `/safe/${CHAIN}/${WALLET}/receive/move`, seed: wallet },
  { id: 'owners', label: 'Signers and threshold: the team Safe’s three', route: `/safe/${CHAIN}/${SAFE}/owners`, seed: home },
  { id: 'join-first', label: 'I have a Safe: the setup’s last step, join it', route: '/join/first', seed: home },
  { id: 'join-wallet', label: 'Keys for your wallet: this browser joins the Winterlock Wallet', route: `/join/${WALLET}/${CHAIN}`, seed: wallet },
  { id: 'move-admin', label: 'Move your admin key: from the phone to new words', route: '/admin-key/move', seed: home },
  {
    id: 'locked',
    label: 'Locked: the password asked again',
    route: '/',
    seed: async (db, w) => {
      await home(db, w)
      await lock(db)
    },
  },
  { id: 'settings', label: 'Settings: networks, the relayer, outside services', route: '/settings', seed: home },
  { id: 'site-connect', label: 'A site asks to connect', route: '/', seed: home, then: ask(SITE, 'eth_requestAccounts') },
  { id: 'phishing', label: 'Phishing warning: a listed site', route: '/', seed: home, then: ask(LISTED, 'eth_requestAccounts') },
  {
    id: 'check',
    label: 'Check before signing: a site’s transaction, pinned',
    route: '/',
    seed: withSite,
    then: ask(SITE, 'eth_sendTransaction', [{ from: SAFE, to: PAYEE, value: toHex(parseEther('0.05')) }]),
  },
  {
    id: 'batch',
    label: 'A site pays Bob and Carol together (wallet_sendCalls)',
    route: '/',
    seed: withSite,
    then: ask(SITE, 'wallet_sendCalls', [PAY_BOB_AND_CAROL]),
  },
  {
    id: 'batch-sign',
    label: 'The batch’s own screen: Bob and Carol paid in one transaction',
    route: '/',
    seed: withSite,
    then: async () => {
      await ask(SITE, 'wallet_sendCalls', [PAY_BOB_AND_CAROL])()
      // a request that opened by itself takes a press only after a moment (dapp-ask.tsx, AskGuard)
      await shown('[data-testid="dapp-guard"][data-guard="off"]')
      await click('[data-testid="batch-add"]')
      await click('[data-testid="dapp-open-batch"]')
    },
  },
  {
    id: 'typed',
    label: 'A site asks to sign typed data (EIP-712)',
    route: '/',
    seed: withSite,
    then: ask(SITE, 'eth_signTypedData_v4', [SAFE, JSON.stringify(MAIL)]),
  },
  {
    id: 'approve',
    label: 'A site asks to approve unlimited USDC',
    route: '/',
    seed: withSite,
    then: ask(SITE, 'eth_sendTransaction', [{ from: SAFE, to: USDC, data: encodeFunctionData({ abi: parseAbi(['function approve(address spender, uint256 amount) returns (bool)']), functionName: 'approve', args: [PAYEE, maxUint256] }) }]),
  },
  {
    id: 'permit',
    label: 'A site asks to sign a permit: 5,000 USDC, more than the Safe holds',
    route: '/',
    seed: withSite,
    then: ask(SITE, 'eth_signTypedData_v4', [SAFE, JSON.stringify(PERMIT)]),
  },
  {
    id: 'refused',
    label: 'A site’s request refused: a call to the Safe itself',
    route: '/',
    seed: withSite,
    then: ask(SITE, 'eth_sendTransaction', [{ from: SAFE, to: SAFE, data: encodeFunctionData({ abi: parseAbi(['function enableModule(address module)']), functionName: 'enableModule', args: [PAYEE] }) }]),
  },
]

const safe = `/safe/${CHAIN}/${SAFE}`

/** The app's routes (app.tsx), with the sample data's Safe and transfer. */
export const SCREENS: [string, string][] = [
  ['Home', '/'],
  ['Your signer and keys', '/owner'],
  ['Slot 2: take its key out', '/slot/2'],
  ['Team Safe', safe],
  ['Waiting for signatures', `${safe}/waiting`],
  ['The waiting transfer', `${safe}/tx/${WAITING_HASH}`],
  ['New transfer', `${safe}/send`],
  ['Receive', `${safe}/receive`],
  ['Signers and threshold', `${safe}/owners`],
  ['Batch', `${safe}/batch`],
  ['Winterlock Wallet', `/safe/${CHAIN}/${WALLET}`],
  ['Join a Safe', '/join'],
  ['Requests from sites', '/dapp'],
  ['Move the admin key', '/admin-key/move'],
  ['Settings', '/settings'],
  ['Setup: more options', '/setup'],
  ['Install (iOS)', '/install'],
]
