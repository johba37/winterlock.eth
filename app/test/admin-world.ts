// A browser with its key in a slot of an AdminOwner, joined to a Safe, on stand-ins for the chain,
// the relayer and Safe's service (chain-stand-in.ts, queue-stand-in.ts): what admin-flows.ts reads
// before it signs, set up in one call. The browser's admin key path: the 12 words' admin key and
// the transaction key both in this browser, the owner the one the first admin key gives. The flows
// run as in the app: their own Ctx through ctxFor (the RPC URL in Settings), the relayer named in
// Settings, the core's WebAssembly, the key log in fake-indexeddb.
//
//   const w = await adminWorld({ others: 1, threshold: 2 })
//   const h = await w.propose(w.others[0], safeTx({ to, value, nonce: 5n }))
//   await adminConfirm(w.env, w.dev, w.chain.id, w.safe.address, h, w.step)
//
// The other owners are ordinary accounts (viem's, with keys made here). The test's afterEach undoes
// the network: vi.unstubAllGlobals().

import { readFileSync } from 'node:fs'
import { type Address, type Hex, getAddress, toHex } from 'viem'
import { type PrivateKeyAccount, generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { memberOps } from '../src/core/ops'
import { readAdminKey } from '../src/lib/admin'
import { chainById } from '../src/lib/chains'
import { type AdminDeviceRecord, type KeyRef, all, putSetting, putTree } from '../src/lib/db'
import type { Env } from '../src/lib/flows'
import type { QueueLimits } from '../src/lib/relayer'
import { type SafeTx, toService } from '../src/lib/safe'
import { SAFE_SERVICE_ID, setServiceOn } from '../src/lib/services'
import * as adminWasm from '../src/wasm/admin.js'
import { ChainStandIn, safeTxHashOf, stubNetwork } from './chain-stand-in'
import { type DeviceKey, deviceWithTree, directCore, freshDb, newDeviceKey, randAddress, wasm } from './helpers'
import { QueueStandIn, RelayerStandIn } from './queue-stand-in'

export interface WorldOptions {
  /** the Safe's other owners, ordinary accounts (1 by default) */
  others?: number
  /** the Safe's threshold (2 by default, or 1 with no other owner) */
  threshold?: number
  /** the Safe's nonce (5 by default) */
  nonce?: number
  /** the key tree's first nonce (the Safe's nonce by default) and height (4: eight nonces) */
  start?: number
  height?: number
  version?: string
  /** the relayer's queue limits; null: its terms name none */
  limits?: QueueLimits | null
  /** Safe's service switched on (true by default) */
  safeService?: boolean
}

export type World = Awaited<ReturnType<typeof adminWorld>>

let adminLoaded = false
let sharedAdmin: ReturnType<typeof browserAdminKey> | undefined
let sharedKey: Promise<DeviceKey> | undefined

/** An admin key of 12 new words in this browser, as setup.tsx's BrowserKey makes it: the member
 * session's words, the first admin key and the owner it gives (read and checked by the admin
 * crate's WebAssembly), and the 16-byte seed the record keeps. */
export async function browserAdminKey(): Promise<{ firstAdmin: KeyRef; owner: Address; adminSeed: Hex }> {
  if (!adminLoaded) {
    adminWasm.initSync({ module: readFileSync(new URL('../src/wasm/admin_bg.wasm', import.meta.url)) })
    adminLoaded = true
  }
  const ops = memberOps(wasm)
  const call = <T>(op: string) => ops[op]({}, () => {}) as T
  call('newAdminPhrase')
  const k = await readAdminKey(call<Uint8Array>('adminInfo'))
  if (!k.ownerMatches) throw new Error('the signer doesn’t follow from the admin key')
  const adminSeed = toHex(call<Uint8Array>('adminSeed'))
  call('forget')
  return { firstAdmin: { verifier: getAddress(k.verifier), key: k.key }, owner: getAddress(k.owner), adminSeed }
}

export async function adminWorld(o: WorldOptions = {}) {
  const { db } = await freshDb()
  const core = directCore()
  const nonce = o.nonce ?? 5
  // one admin key and one device key for the module's worlds (each takes a second to make); each
  // world has its own Safe, key tree, key log, chain and queues
  const admin = await (sharedAdmin ??= browserAdminKey())
  const key = await (sharedKey ??= newDeviceKey(core))
  const made = await deviceWithTree(db, core, o.start ?? nonce, o.height ?? 4, { owner: admin.owner, key })
  // the admin key and the transaction key both in this browser (setup.tsx's record for that path)
  const dev: AdminDeviceRecord = { ...made.device, firstAdmin: admin.firstAdmin, adminDevice: 'browser', txDevice: 'browser', adminSeed: admin.adminSeed }
  // a tree made now goes out only through the relayer's queue first (admin-join.ts)
  const tree = { ...made.tree, relayerFirst: true }
  await putTree(db, tree)
  const others: PrivateKeyAccount[] = Array.from({ length: o.others ?? 1 }, () => privateKeyToAccount(generatePrivateKey()))

  const chain = new ChainStandIn({ core })
  const safe = chain.addSafe({
    address: getAddress(tree.safe),
    owners: [getAddress(dev.owner), ...others.map((a) => a.address)],
    threshold: o.threshold ?? Math.min(2, 1 + others.length),
    nonce,
    ...(o.version ? { version: o.version } : {}),
  })
  const owner = chain.addAdminOwner({
    address: getAddress(dev.owner),
    admin: dev.firstAdmin,
    counter: dev.setting,
    slots: { [dev.slot]: { verifier: randAddress(), key: dev.publicKey, setting: dev.setting } },
    trees: [{ safe: safe.address, slot: dev.slot, root: tree.root, setting: dev.setting, start: tree.start, height: tree.height }],
  })
  const relayer = new RelayerStandIn({ chain, limits: o.limits })
  const service = new QueueStandIn({ kind: 'service', base: chainById(chain.id).service!, chain })

  await putSetting(db, `rpc:${chain.id}`, chain.rpcUrl)
  await putSetting(db, 'relayer', relayer.url)
  if (o.safeService === false) await setServiceOn(db, SAFE_SERVICE_ID, false)
  const net = stubNetwork(chain, relayer, service)

  const steps: string[] = []
  const env: Env = { db, core }
  const hash = (tx: SafeTx) => safeTxHashOf(chain.id, safe.address, tx)

  /** `who`'s proposal of `tx` at `queue` (the relayer's by default), signed by it as the queue
   * takes it; refused as the queue refuses it. Returns the SafeTx hash. */
  async function propose(who: PrivateKeyAccount, tx: SafeTx, queue: QueueStandIn = relayer.queue): Promise<Hex> {
    const h = hash(tx)
    const a = await queue.propose(safe.address, { ...toService(tx), contractTransactionHash: h, sender: who.address, signature: await who.sign({ hash: h }) })
    if (a.status >= 300) throw new Error(`the queue refused the proposal: ${JSON.stringify(a.body)}`)
    return h
  }

  /** `who`'s confirmation of `h` at `queue` (the relayer's by default). */
  async function confirm(who: PrivateKeyAccount, h: Hex, queue: QueueStandIn = relayer.queue): Promise<void> {
    const a = await queue.confirm(h, { signature: await who.sign({ hash: h }) })
    if (a.status >= 300) throw new Error(`the queue refused the confirmation: ${JSON.stringify(a.body)}`)
  }

  return {
    env,
    db,
    core,
    dev,
    tree,
    chain,
    /** the Safe, live: change its fields to change it on the chain */
    safe,
    /** the browser's AdminOwner, live */
    owner,
    relayer,
    service,
    others,
    net,
    /** the flows' steps, in order */
    steps,
    step: (label: string) => void steps.push(label),
    hash,
    propose,
    confirm,
    /** the key log's uses */
    uses: () => all<{ keyIndex: number; nonce: number; hash: Hex }>(db, 'uses'),
    address: safe.address as Address,
  }
}
