import { readFileSync } from 'node:fs'
import { IDBFactory } from 'fake-indexeddb'
import { type Address, getAddress, toHex } from 'viem'
import * as wasm from '../src/wasm/core.js'
import { deviceOps } from '../src/core/ops'
import { ADMIN_KEYS, type AdminDeviceRecord, type Hex, type TreeRecord, openDb, putTree, treeId } from '../src/lib/db'
import type { Core } from '../src/lib/keylog'
import { createVault } from '../src/lib/vault'

wasm.initSync({ module: readFileSync(new URL('../src/wasm/core_bg.wasm', import.meta.url)) })

export { wasm }

/** The device worker's operations, called directly. */
export function directCore(): Core {
  const ops = deviceOps(wasm)
  return { call: async (op, args, progress) => ops[op](args, progress ?? (() => {})) as any }
}

export const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n))
export const randAddress = (): Address => getAddress(toHex(rand(20)))

/** The password of the helpers' browsers. */
export const TEST_PASSWORD = 'a test password'

/** A fresh browser's storage, its password set and unlocked: its keys are sealed as the app's are
 * (lib/vault.ts). One PBKDF2 round instead of the app's 600,000, to keep the tests quick. */
export async function freshDb(factory = new IDBFactory()) {
  const db = await openDb(factory)
  await createVault(db, TEST_PASSWORD, 1)
  return { factory, db }
}

export interface Setup {
  core: Core
  device: AdminDeviceRecord & { seed: Hex; keptLeaves: Hex }
  tree: TreeRecord & { salt: Hex; cache: Hex }
}

/** A device key's seed and what newDeviceKey gives for it (about a second to make). */
export interface DeviceKey {
  seed: Uint8Array
  publicKey: Uint8Array
  keptLeaves: Uint8Array
}

export async function newDeviceKey(core = directCore()): Promise<DeviceKey> {
  const seed = rand(32)
  return { seed, ...(await core.call<{ publicKey: Uint8Array; keptLeaves: Uint8Array }>('newDeviceKey', { seed })) }
}

/** A browser's device key in slot 2 of an AdminOwner (set by operation 3), with a key tree for a Safe
 * (height 4: nonces start to start + 7). The owner, the Safe and the device key are new unless
 * `place` gives them. */
export async function deviceWithTree(db: IDBDatabase, core = directCore(), start = 5, height = 4, place: { owner?: Address; safe?: Address; key?: DeviceKey } = {}): Promise<Setup> {
  const owner = place.owner ?? randAddress()
  const safe = place.safe ?? randAddress()
  const k = place.key ?? (await newDeviceKey(core))
  const seed = k.seed
  const device: Setup['device'] = {
    id: 'this',
    kind: 'admin',
    keys: ADMIN_KEYS,
    owner,
    firstAdmin: { verifier: randAddress(), key: toHex(rand(32)) },
    adminDevice: 'phone',
    seed: toHex(seed),
    publicKey: toHex(k.publicKey),
    keptLeaves: toHex(k.keptLeaves),
    slot: 2,
    setting: 3,
    createdAt: 0,
  }
  const salt = rand(32)
  const built = await core.call<{ cache: Uint8Array; root: Uint8Array }>('adminBuildTree', {
    seed,
    chain: 11155111,
    owner: hexBytes(owner),
    safe: hexBytes(safe),
    slot: 2,
    setting: 3,
    start,
    salt,
    height,
  })
  // under an AdminOwner a tree's device is its slot, its generation the setting
  const tree: Setup['tree'] = {
    id: treeId(11155111, safe, toHex(built.root)),
    chain: 11155111,
    safe,
    owner,
    device: 2,
    generation: 3,
    start,
    height,
    salt: toHex(salt),
    root: toHex(built.root),
    cache: toHex(built.cache),
    createdAt: 0,
  }
  await putTree(db, tree)
  return { core, device, tree }
}

export function hexBytes(h: string): Uint8Array {
  return Uint8Array.from(Buffer.from(h.slice(2), 'hex'))
}

export type { Hex }
