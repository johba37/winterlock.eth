// The play page's sample data: one owner whose admin key is on a phone, this browser's key in slot 1
// and another browser's in slot 2, a team Safe (2 of 3) with a transfer waiting, and the member's
// own Winterlock Wallet, not created yet. The chain, the relayer and Safe's service are the unit
// tests' stand-ins (#62), in this page's memory; every other address on the network is refused.
// Everything is fixed, so each visit to a state looks the same.

import { type Address, type Hex, concat, getAddress, keccak256, padHex, parseEther, slice, toBytes } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { ChainStandIn, type Endpoint, safeTxHashOf, stubNetwork } from '../../test/chain-stand-in'
import { QueueStandIn, RelayerStandIn } from '../../test/queue-stand-in'
import { addSafe } from '../lib/admin-join'
import { chainById } from '../lib/chains'
import { chooseSafe } from '../lib/current'
import { ADMIN_KEYS, type AdminDeviceRecord, type KeyRef, putOp, putSetting, putTree, treeId, writeStrict } from '../lib/db'
import { type SafeTx, safeTx, toService } from '../lib/safe'
import { soloSafe } from '../lib/solo'
import { createVault } from '../lib/vault'
import { VERIFIER_F, ownerOf, standInCore } from './core'

/** The password of the play page's browser. */
export const PASSWORD = 'play password'
export const CHAIN = 11155111

const fixed = (label: string): Hex => keccak256(toBytes(`winterlock play: ${label}`))
const address = (label: string): Address => getAddress(slice(fixed(label), 12))

export const FIRST_ADMIN: KeyRef = { verifier: VERIFIER_F, key: fixed('admin key') }
export const OWNER = ownerOf(FIRST_ADMIN.verifier, FIRST_ADMIN.key)
/** This browser's key (slot 1) and another browser's (slot 2). */
const KEY = fixed('this browser’s key')
const OTHER_KEY = fixed('another browser’s key')
/** The Safe's other two owners: ordinary accounts. The first proposed the waiting transfer. */
export const PROPOSER = privateKeyToAccount(fixed('proposer'))
export const THIRD_OWNER = address('third owner')
export const SAFE = address('team safe')
export const WALLET = soloSafe(OWNER)
export const RECIPIENT = address('recipient')
/** Who a site's transaction pays. */
export const PAYEE: Address = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
/** The sample site: `site` connects it to the team Safe. */
export const SITE = 'https://app.example.org'
const ROOT = fixed('key tree root')

/** The transfer waiting in the team Safe's queue, at its next nonce. */
export const WAITING: SafeTx = safeTx({ to: RECIPIENT, value: parseEther('0.25'), nonce: 3n })
export const WAITING_HASH = safeTxHashOf(CHAIN, SAFE, WAITING)

export type World = ReturnType<typeof standIns>

/** The chain, the relayer and Safe's service, as the sample data has them. */
export function standIns() {
  const core = standInCore()
  const chain = new ChainStandIn({ core })
  const relayer = new RelayerStandIn({ chain })
  const service = new QueueStandIn({ kind: 'service', base: chainById(CHAIN).service!, chain })
  chain.addSafe({ address: SAFE, owners: [OWNER, PROPOSER.address, THIRD_OWNER], threshold: 2, nonce: 3, balance: parseEther('1.42') })
  chain.setBalance(WALLET, parseEther('0.3'))
  chain.addAdminOwner({
    address: OWNER,
    admin: FIRST_ADMIN,
    counter: 2,
    slots: { 1: { verifier: VERIFIER_F, key: KEY, setting: 1 }, 2: { verifier: VERIFIER_F, key: OTHER_KEY, setting: 2 } },
    trees: [{ safe: SAFE, slot: 1, root: ROOT, setting: 1, start: 0, height: 10 }],
  })
  return { core, chain, relayer, service }
}

/** fetch from now on: this page's own files as they are, the stand-ins, and nothing else. */
export function network(w: World) {
  const own = globalThis.fetch?.bind(globalThis)
  const here: Endpoint = {
    handles: (url) => typeof location !== 'undefined' && new URL(url, location.href).origin === location.origin,
    handle: (url, init) => own(url, init),
  }
  const refused: Endpoint = {
    handles: () => true,
    handle: async (url) => {
      console.warn(`play: refused ${url}`)
      throw new TypeError(`The play page reaches nothing on the network: ${url}`)
    },
  }
  stubNetwork(here, w.chain, w.relayer, w.service, refused)
}

// --- seeds: what a state writes into this browser's storage ---

/** The password set, and unlocked. One PBKDF2 round instead of the app's 600,000. */
export const password = (db: IDBDatabase) => createVault(db, PASSWORD, 1)

/** The RPC and the relayer: the stand-ins. */
export async function settings(db: IDBDatabase, w: World) {
  await putSetting(db, `rpc:${CHAIN}`, w.chain.rpcUrl)
  await putSetting(db, 'relayer', w.relayer.url)
}

const word = (n: number | Hex) => padHex(typeof n === 'number' ? `0x${n.toString(16)}` : n, { size: 32 })
/** setSlot's call as the owner takes it (admin-chain.ts, opOfCall). */
const setSlotCall = (slot: number, key: Hex) => concat(['0x8acdb3b6', word(slot), word(0), word(0), word(VERIFIER_F), key, word(0)])

/** This browser paired: its key in slot 1 by operation 1, another browser's in slot 2 by operation
 * 2, both signed on the phone; its key tree for the team Safe. */
export async function paired(db: IDBDatabase) {
  const at = Date.now()
  const dev: AdminDeviceRecord = {
    id: 'this',
    kind: 'admin',
    keys: ADMIN_KEYS,
    owner: OWNER,
    firstAdmin: FIRST_ADMIN,
    adminDevice: 'phone',
    txDevice: 'browser',
    seed: fixed('device seed'),
    publicKey: KEY,
    keptLeaves: fixed('kept leaves'),
    slot: 1,
    setting: 1,
    createdAt: at,
  }
  await writeStrict(db, 'device', [dev])
  for (const [number, key] of [KEY, OTHER_KEY].entries())
    await putOp(db, { owner: OWNER, number: number + 1, op: { kind: 'set', slot: number + 1, was: null, key: { verifier: VERIFIER_F, key } }, request: '', signer: FIRST_ADMIN, call: setSlotCall(number + 1, key), at })
  await putTree(db, { id: treeId(CHAIN, SAFE, ROOT), chain: CHAIN, safe: SAFE, owner: OWNER, device: 1, generation: 1, start: 0, height: 10, salt: fixed('tree salt'), root: ROOT, cache: '0x', createdAt: at, relayerFirst: true })
}

/** The team Safe and the Winterlock Wallet in the member's list; `first` shows at the start. */
export async function safes(db: IDBDatabase, first: Address = SAFE) {
  await addSafe(db, CHAIN, SAFE)
  await addSafe(db, CHAIN, WALLET, true)
  await chooseSafe(db, CHAIN, first)
}

/** The transfer proposed at the relayer, with the proposer's signature: one of the two it needs. */
export async function waiting(w: World) {
  const a = await w.relayer.queue.propose(SAFE, { ...toService(WAITING), contractTransactionHash: WAITING_HASH, sender: PROPOSER.address, signature: await PROPOSER.sign({ hash: WAITING_HASH }) })
  if (a.status >= 300) throw new Error(`the relayer’s stand-in refused the proposal: ${JSON.stringify(a.body)}`)
}

/** `origin` connected to the team Safe. */
export const site = (db: IDBDatabase, origin = SITE) => putSetting(db, 'dappSites', [{ origin, chain: CHAIN, safe: SAFE, at: Date.now() }])
