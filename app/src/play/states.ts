// The named states of the play page, and the screens to jump to. A state starts from an empty
// browser: `seed` writes its storage (the password, records, settings) and the stand-ins' data
// before the app opens at `route`; `then` runs once the app shows, for what only a click or a site
// reaches. To add one, add an entry: world.ts has the sample data and the seeds.

import { encodeFunctionData, parseAbi, parseEther, toHex } from 'viem'
import { putSetting } from '../lib/db'
import { siteAsks } from './chrome'
import { CHAIN, PAYEE, SAFE, SITE, WAITING_HASH, WALLET, type World, paired, password, safes, settings, site, waiting } from './world'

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

/** The member's Safes listed, with the team Safe's transfer waiting. */
async function home(db: IDBDatabase, w: World) {
  await password(db)
  await settings(db, w)
  await paired(db)
  await safes(db)
  await waiting(w)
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
  { id: 'words', label: 'The 12 words, to write down', route: '/setup/key', seed: newWords },
  { id: 'words-check', label: 'The backup check: each word from four', route: '/setup/key', seed: newWords, then: () => click('[data-testid="admin-words-written"]') },
  { id: 'more-options', label: 'More options: a phone, the board, this browser', route: '/setup', seed: password },
  { id: 'slots', label: 'Your signer and its three slots', route: '/owner', seed: home },
  { id: 'home', label: 'Home: a team Safe, 1 waiting', route: '/', seed: home },
  { id: 'waiting', label: 'Waiting: the team Safe’s transfer to sign', route: `/safe/${CHAIN}/${SAFE}/waiting`, seed: home },
  { id: 'sign', label: 'Team signing: the transfer, Confirm pinned', route: `/safe/${CHAIN}/${SAFE}/tx/${WAITING_HASH}`, seed: home },
  { id: 'wallet', label: 'Home: Winterlock Wallet, not created yet', route: '/', seed: wallet },
  { id: 'receive', label: 'Receive: the Winterlock Wallet’s address', route: `/safe/${CHAIN}/${WALLET}/receive`, seed: wallet },
  { id: 'move-in', label: 'I have a wallet: move your funds in', route: `/safe/${CHAIN}/${WALLET}/receive/move`, seed: wallet },
  { id: 'site-connect', label: 'A site asks to connect', route: '/', seed: home, then: ask(SITE, 'eth_requestAccounts') },
  { id: 'phishing', label: 'Phishing warning: a listed site', route: '/', seed: home, then: ask(LISTED, 'eth_requestAccounts') },
  {
    id: 'check',
    label: 'Check before signing: a site’s transaction, pinned',
    route: '/',
    seed: async (db, w) => {
      await home(db, w)
      await site(db)
    },
    then: ask(SITE, 'eth_sendTransaction', [{ from: SAFE, to: PAYEE, value: toHex(parseEther('0.05')) }]),
  },
  {
    id: 'typed',
    label: 'A site asks to sign typed data (EIP-712)',
    route: '/',
    seed: async (db, w) => {
      await home(db, w)
      await site(db)
    },
    then: ask(SITE, 'eth_signTypedData_v4', [SAFE, JSON.stringify(MAIL)]),
  },
  {
    id: 'refused',
    label: 'A site’s request refused: a call to the Safe itself',
    route: '/',
    seed: async (db, w) => {
      await home(db, w)
      await site(db)
    },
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
