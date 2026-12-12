// Joining a Safe with this browser's key under an AdminOwner: once the Safe lists the owner, the
// browser makes a key tree for the Safe and enrols it with its slot's key. On a chain where the
// owner doesn't exist yet, or hasn't applied every admin operation the app holds, the relayer pays
// for the whole setup in one transaction (relayer/src/setup.ts) and adds it to the Safe's next
// transaction through it.
//
// The tree and the enroll call are recorded before the relayer sees them and are sent again as
// they are: a tree made again (with a new salt) after its enrolment went out would never be the
// enrolled one.
//
// The member's own Safe (lib/solo.ts) may not exist yet: then the setup creates it first, and the
// tree starts at its nonce 0.

import { type Address, bytesToHex, getAddress, hexToBytes, isAddressEqual } from 'viem'
import { readAdminTree, readOwner, sameKey } from './admin-chain'
import { carryFor } from './admin-apply'
import { type Ctx, ownerCodeOf, safeState } from './chain'
import { chainEnabled, enabledChains } from './chains'
import { type AdminDeviceRecord, type Hex, type TreeRecord, all, putSetting, putTree, setting, treeId, treesFor, txDeviceOf } from './db'
import { phoneTree, requireCompanion } from './companion'
import { TREE_HEIGHT, type Step } from './flows'
import { type Core, recordStatelessThen } from './keylog'
import { type SetupView, askSetup, setupStatus } from './relayer'
import { factoryProblem, isSoloSafe, soloCreation, soloSafe } from './solo'

interface Env {
  db: IDBDatabase
  core: Core
}

/** Where a Safe stands for this browser on one chain. */
export type JoinState =
  | { kind: 'not-listed' }
  | { kind: 'removed' }
  | { kind: 'joined'; tree: TreeRecord }
  | { kind: 'setup'; setup: SetupView }
  | { kind: 'ready' }

/** The Safes this browser has joined or is joining. */
export interface JoinedSafe {
  chain: number
  safe: Address
  at: number
  /** the member's own 1-of-1 Safe (lib/solo.ts) */
  solo?: boolean
}

// Keep records for disabled networks intact when this build joins another Safe.
async function savedSafes(db: IDBDatabase): Promise<JoinedSafe[]> {
  return (await setting<JoinedSafe[] | null>(db, 'adminSafes')) ?? []
}

export async function joinedSafes(db: IDBDatabase): Promise<JoinedSafe[]> {
  return (await savedSafes(db)).filter((s) => chainEnabled(s.chain))
}

/** The chains this browser uses: those of its Safes and its wallet (joinedSafes), and of its key
 * trees. Settings tests their endpoints as it opens; another chain's only when asked. */
export async function chainsInUse(db: IDBDatabase): Promise<Set<number>> {
  const [safes, trees] = await Promise.all([joinedSafes(db), all<TreeRecord>(db, 'trees')])
  return new Set([...safes.map((s) => s.chain), ...trees.map((t) => t.chain)])
}

export async function addSafe(db: IDBDatabase, chain: number, safe: Address, solo = false) {
  if (!chainEnabled(chain)) throw new Error(`This app doesn’t use chain ${chain}.`)
  const list = await savedSafes(db)
  if (!list.some((s) => s.chain === chain && isAddressEqual(s.safe, safe))) await putSetting(db, 'adminSafes', [...list, { chain, safe: getAddress(safe), at: Date.now(), ...(solo ? { solo: true } : {}) }])
}

/** The member's own Safe (lib/solo.ts) in their list, on `chain` (the first chain this app serves
 * unless the member picked another): its address is known before it exists, the same on every
 * chain, and its screen is where it is created. */
export async function addOwnSafe(db: IDBDatabase, owner: Address, chain: number = enabledChains()[0].id): Promise<{ chain: number; safe: Address }> {
  const safe = soloSafe(owner)
  await addSafe(db, chain, safe, true)
  return { chain, safe }
}

/** Whether the Safe is deployed on the chain. */
export async function deployed(ctx: Ctx, safe: Address): Promise<boolean> {
  const code = await ctx.client.getCode({ address: safe })
  return !!code && code !== '0x'
}

const pendingKey = (chain: number, safe: Address) => `adminSetup:${chain}:${safe.toLowerCase()}`

/** This device's trees for the Safe, under its slot and setting; the newest last. */
async function myTrees(db: IDBDatabase, dev: AdminDeviceRecord, chain: number, safe: Address): Promise<TreeRecord[]> {
  return (await treesFor(db, chain, safe)).filter((t) => t.device === dev.slot && t.generation === dev.setting && isAddressEqual(t.owner, dev.owner))
}

/** What this browser has on the Safe now: one read of the chain and of the relayer. */
export async function joinState(env: Env, dev: AdminDeviceRecord, ctx: Ctx, safe: Address): Promise<JoinState> {
  const chain = ctx.chain.id
  if (!(await deployed(ctx, safe))) {
    if (!isSoloSafe(safe, getAddress(dev.owner))) throw new Error(`There is no Safe at ${safe} on ${ctx.chain.name}.`)
    return (await pendingSetup(env, chain, safe)) ?? { kind: 'ready' }
  }
  const s = await safeState(ctx, safe)
  if (!s.owners.some((o) => isAddressEqual(o, dev.owner))) return { kind: 'not-listed' }
  const st = await readOwner(ctx, env.core, dev.owner)
  if (st.exists && st.counter >= dev.setting) {
    const slot = st.slots[dev.slot]
    if (!slot || slot.setting !== dev.setting || !sameKey(slot.key, { verifier: slot.key.verifier, key: dev.publicKey })) return { kind: 'removed' }
    const onchain = await readAdminTree(ctx, env.core, dev.owner, safe, dev.slot)
    if (onchain && onchain.setting === dev.setting) {
      const tree = (await myTrees(env.db, dev, chain, safe)).find((t) => t.root.toLowerCase().startsWith(onchain.root.toLowerCase()))
      if (tree) return { kind: 'joined', tree }
    }
  }
  return (await pendingSetup(env, chain, safe)) ?? { kind: 'ready' }
}

/** A setup asked for: its state, refused ones included (they may be asked for again). */
async function pendingSetup(env: Env, chain: number, safe: Address): Promise<JoinState | null> {
  const pending = await setting<{ id: Hex; relayer: string } | null>(env.db, pendingKey(chain, safe))
  return pending ? { kind: 'setup', setup: await setupStatus(pending.relayer, pending.id) } : null
}

/** The relayer's setup for this browser on the Safe while it is still under way (waiting or sent),
 * if one is: until the relayer counts it as included, it doesn't count its gas as the Safe's debt
 * either, and a quote then would leave it out. */
export async function setupUnderWay(env: Env, chain: number, safe: Address): Promise<SetupView | null> {
  const st = await pendingSetup(env, chain, safe)
  return st?.kind === 'setup' && (st.setup.status === 'waiting' || st.setup.status === 'sent') ? st.setup : null
}

/** Follows a setup until this browser's tree is on the chain and the relayer counts the setup as
 * included, until the relayer refuses it, or for five minutes. */
export async function untilJoined(env: Env, dev: AdminDeviceRecord, ctx: Ctx, safe: Address, step: Step, signal?: AbortSignal): Promise<JoinState> {
  let st = await joinState(env, dev, ctx, safe)
  for (let i = 0; i < 100; i++) {
    const going = st.kind === 'setup' && st.setup.status !== 'refused' ? st.setup : st.kind === 'joined' ? await setupUnderWay(env, ctx.chain.id, safe) : null
    if (!going || signal?.aborted) break
    step(going.status === 'included' ? 'Set up: reading the chain' : going.status === 'sent' ? 'The relayer sent the setup: waiting for a block' : 'The relayer sends the setup shortly')
    await new Promise((ok) => setTimeout(ok, 3000))
    st = await joinState(env, dev, ctx, safe)
  }
  return st
}

/**
 * Asks the relayer to set this browser up on the Safe: the tree (made and recorded first, or the
 * one recorded), its enroll call (recorded), and the admin operations the chain is missing.
 */
export async function askToJoin(env: Env, dev: AdminDeviceRecord, ctx: Ctx, safe: Address, step: Step): Promise<SetupView> {
  const chain = ctx.chain.id
  safe = getAddress(safe)
  // the member's own Safe, not deployed yet: the relayer creates it with the setup
  const create = !(await deployed(ctx, safe))
  if (create && !isSoloSafe(safe, getAddress(dev.owner))) throw new Error(`There is no Safe at ${safe} on ${ctx.chain.name}.`)
  if (create) {
    const problem = await factoryProblem(ctx)
    if (problem) throw new Error(problem)
  }
  const s = create ? { nonce: 0, owners: [getAddress(dev.owner)] } : await safeState(ctx, safe)
  if (!s.owners.some((o) => isAddressEqual(o, dev.owner))) throw new Error('The Safe doesn’t list your owner yet.')
  let tree = (await myTrees(env.db, dev, chain, safe)).at(-1)
  const phone = txDeviceOf(dev) !== 'browser'
  if (phone) {
    requireCompanion(dev)
    if (!tree) {
      step('Scan the offline phone’s key tree')
      tree = await phoneTree(env.db, dev, chain, safe, s.nonce)
      await putTree(env.db, tree)
    }
    if (!tree.phoneEnroll) throw new Error('The offline tree certificate is missing. Pair the phone again.')
  }
  if (!tree) {
    if (!dev.seed) throw new Error('This browser has no signing key.')
    const start = s.nonce
    const salt = crypto.getRandomValues(new Uint8Array(32))
    const built = await env.core.call<{ cache: Uint8Array; root: Uint8Array }>(
      'adminBuildTree',
      { seed: hexToBytes(dev.seed), chain, owner: hexToBytes(dev.owner), safe: hexToBytes(safe), slot: dev.slot, setting: dev.setting, start, salt, height: TREE_HEIGHT },
      (done, total) => step('Making a key tree for this Safe', { done, total }),
    )
    tree = {
      id: treeId(chain, safe, bytesToHex(built.root)),
      chain,
      safe,
      owner: dev.owner,
      device: dev.slot,
      generation: dev.setting,
      start,
      height: TREE_HEIGHT,
      salt: bytesToHex(salt),
      root: bytesToHex(built.root),
      cache: bytesToHex(built.cache),
      createdAt: Date.now(),
      relayerFirst: true,
    }
    salt.fill(0)
    await putTree(env.db, tree)
  }
  // the member's own Safe is listed as theirs whether this setup creates it or it exists already
  // (Find your Safes opens this flow for it)
  await addSafe(env.db, chain, safe, isSoloSafe(safe, getAddress(dev.owner)))

  const key = `enroll:${tree.id}`
  let enroll = phone ? tree.phoneEnroll : await setting<Hex | null>(env.db, key)
  if (!enroll) {
    const { seed, keptLeaves } = dev
    if (phone || !seed || !keptLeaves) throw new Error('This browser cannot sign a tree for this profile.')
    step('This browser’s key signs the key tree')
    const at = { chain, owner: hexToBytes(dev.owner), safe: hexToBytes(safe), slot: dev.slot, setting: dev.setting, root: hexToBytes(tree.root), height: tree.height, start: tree.start }
    const digest = await env.core.call<Uint8Array>('adminEnrollDigest', at)
    enroll = bytesToHex(
      await recordStatelessThen(
        env.db,
        env.core,
        dev,
        digest,
        { kind: 'tree-cert', chain, detail: `${safe} slot ${dev.slot} setting ${dev.setting} root ${tree.root} start ${tree.start} height ${tree.height}` },
        (records) => env.core.call<Uint8Array>('adminEnrollCall', { seed: hexToBytes(seed), keptLeaves: hexToBytes(keptLeaves), publicKey: hexToBytes(dev.publicKey), ...at, records }),
      ),
    ) as Hex
    await putSetting(env.db, key, enroll)
  }

  step('Reading your owner on this chain')
  // this browser's operations, with those its owner's other browsers handed to the relayer (#28):
  // one paired before this one may not be on this chain yet. The setup carries them as a hand-in
  // does (carryFor): this browser's only while the owner below each is the one it was planned on,
  // marked carried before the request leaves.
  const c = await carryFor(env, getAddress(dev.owner), dev.firstAdmin, ctx.chain, {})
  const url = c.url
  const operations = c.ops.map((o) => o.call!)
  if (c.stopped && c.stopped.number <= dev.setting) throw c.stopped
  if (c.st.counter + operations.length < dev.setting) throw new Error(`This browser lacks the signed admin operations ${c.st.counter + operations.length + 1} to ${dev.setting}, which this chain hasn’t applied yet.`)

  step(create ? 'Asking the relayer to create your Winterlock Wallet and set up your owner on it' : 'Asking the relayer to set up your owner on this Safe')
  const setup = await askSetup(url, { chainId: chain, safe, firstAdmin: dev.firstAdmin, ownerCode: await ownerCodeOf(env.core), operations, enroll, ...(create ? { safeCreation: soloCreation(getAddress(dev.owner)) } : {}) })
  await putSetting(env.db, pendingKey(chain, safe), { id: setup.id, relayer: url })
  return setup
}
