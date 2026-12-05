// What the app does, step by step, following the Python signer (cli.py, cli_devices.py) where it
// has a counterpart. Screens call these; they report progress through `step`.

import { type Address, BaseError, encodeFunctionData, getAddress, hexToBytes, isAddress, keccak256, padHex, toHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { CHAINS, chainById, enabledChains } from './chains'
import {
  afterTx,
  type Ctx,
  FACTORY_ABI,
  OWNER_ABI,
  type SafeState,
  factoryAddress,
  GasError,
  executionResult,
  isOwnerContract,
  isValidSignature,
  ownerDeployed,
  readDevice,
  readFresh,
  readTree,
  safeState,
  sendFromGas,
  short,
  usableCtx,
} from './chain'
import {
  type CertRecord,
  type DappTxRecord,
  type DeviceRecord,
  type HeldRecord,
  type Hex,
  type StandardKey,
  type StatelessRecord,
  type TreeRecord,
  KEYS,
  certs,
  get,
  hasMember,
  putSafe,
  putTree,
  treeId,
  treesFor,
  writeStrict,
} from './db'
import { type Core, Refused, recordThenSign } from './keylog'
import { approvedHashSignature, envelopes, splitApprove } from './nested'
import {
  type Decoded,
  ERC20_ABI,
  MULTISEND,
  SAFE_ABI,
  type SafeTx,
  batchCalls,
  cancelTx,
  contractSignature,
  decode,
  encodeForCore,
  execCalldata,
  fromService,
  pack,
  parseSignature,
  safeTx,
  signatureDevice,
  stripMetadata,
} from './safe'
import { Service, ServiceError, type ServiceTx, writerFor } from './service'
import { sources, staleLogCheck } from './stale'

export interface Env {
  db: IDBDatabase
  core: Core
}

export type Step = (label: string, progress?: { done: number; total: number }) => void

export const TREE_HEIGHT = 10
export const MAX_DEVICE = 3

/** A member session's calls (client.ts's memberSession, or the tests' stand-in). */
export interface Session {
  call<T>(op: string, args?: unknown, progress?: (done: number, total: number) => void): Promise<T>
  end(): void
}

const hex = (b: Uint8Array) => toHex(b)

async function recordStateless(db: IDBDatabase, rec: Omit<StatelessRecord, 'at'>) {
  await writeStrict(db, 'stateless', [{ ...rec, at: Date.now() }])
}

export function service(chainId: number): Service {
  return new Service(chainById(chainId).service)
}

// --- create and pair ---

interface Derived {
  memberKey: Hex
  owner: Address
  gasKey: Hex
}

async function derive(session: Session, step: Step): Promise<Derived> {
  step('Making your member key from the phrase')
  const d = await session.call<{ memberKey: Uint8Array; owner: Uint8Array; gasKey: Uint8Array }>('derive', {}, (done, total) =>
    step('Making your member key from the phrase', { done, total }),
  )
  const out = { memberKey: hex(d.memberKey), owner: getAddress(hex(d.owner)), gasKey: hex(d.gasKey) }
  d.gasKey.fill(0)
  return out
}

async function newDeviceKey(env: Env, step: Step) {
  step('Making this device’s key')
  const seed = crypto.getRandomValues(new Uint8Array(32))
  const k = await env.core.call<{ publicKey: Uint8Array; keptLeaves: Uint8Array }>('newDeviceKey', { seed }, (done, total) =>
    step('Making this device’s key', { done, total }),
  )
  const out = { seed: hex(seed), publicKey: hex(k.publicKey), keptLeaves: hex(k.keptLeaves) }
  seed.fill(0)
  return out
}

async function certifyWithMemberKey(env: Env, session: Session, chain: number, device: number, generation: number, publicKey: Hex): Promise<CertRecord> {
  await recordStateless(env.db, { kind: 'device-cert', signer: 'member', chain, detail: `device ${device}, generation ${generation}, key ${publicKey}` })
  const sig = await session.call<Uint8Array>('certifyDevice', { chain, device, generation, deviceKey: hexToBytes(publicKey) })
  return { chain, device, generation, key: publicKey, signature: hex(sig), status: 'pending', at: Date.now() }
}

/**
 * Create, after the backup check: the member key, owner address and gas account from the phrase;
 * device key 1 from a fresh seed, certified by the member key on each enabled chain. Then the
 * session ends, which forgets the phrase and the member key. The certificates are sent once the
 * gas account holds ETH (submitCertificates).
 */
export async function createDevice(env: Env, session: Session, step: Step): Promise<DeviceRecord> {
  try {
    if (await hasMember(env.db)) throw new Error('This browser already holds a device or a board.')
    const [d, k] = await Promise.all([derive(session, step), newDeviceKey(env, step)])
    const out: CertRecord[] = []
    for (const c of enabledChains()) {
      step(`Your member key certifies this device on ${c.name}`)
      out.push(await certifyWithMemberKey(env, session, c.id, 1, 1, k.publicKey))
    }
    session.end()
    const rec: DeviceRecord = {
      id: 'this',
      keys: KEYS,
      owner: d.owner,
      memberKey: d.memberKey,
      gasKey: d.gasKey,
      gasAddress: getAddress(gasAddressOf(d.gasKey)),
      device: 1,
      ...k,
      how: 'create',
      createdAt: Date.now(),
    }
    await writeStrict(env.db, 'device', [rec])
    await writeStrict(env.db, 'certs', out)
    return rec
  } finally {
    session.end()
  }
}

function gasAddressOf(gasKey: Hex): Address {
  return privateKeyToAccount(gasKey).address
}

/** What pairing found, shown to the member before the member key certifies this device. */
export interface PairQuestion {
  /** the owner that the phrase's member key gives: the same address on every chain */
  owner: Address
  /** the enabled chains where that owner exists; none when no Winterlock account uses the phrase */
  chains: string[]
  /** the device number this device would get */
  device: number
}

/**
 * Pair this device from the phrase: a device key for the next free device number, certified by
 * the member key on each enabled chain, then sent from the gas account. The session ends once the
 * member key has signed.
 *
 * Before the member key certifies anything, `confirm` is shown the owner the phrase gives and the
 * chains where it exists, and nothing is paired unless it answers true. A phrase that no owner uses
 * may be another wallet's (ERC-8499 asks wallets to warn before deriving from it); a phrase that
 * finds an owner may still be another member's, typed by mistake, and the member compares the
 * full address before this device joins it.
 */
export async function pairDevice(
  env: Env,
  session: Session,
  step: Step,
  confirm: (q: PairQuestion) => Promise<boolean>,
): Promise<{ device: DeviceRecord; report: string[] }> {
  let rec: DeviceRecord
  try {
    if (await hasMember(env.db)) throw new Error('This browser already holds a device or a board.')
    const d = await derive(session, step)
    // the device number: the lowest one that isn't active on any enabled chain
    const gens = new Map<number, number[]>()
    const found: string[] = []
    for (const c of enabledChains()) {
      step(`Reading your devices on ${c.name}`)
      const ctx = await usableCtx(env.db, env.core, c.id)
      const deployed = await ownerDeployed(ctx, env.core, d.owner, d.memberKey)
      if (deployed) found.push(c.name)
      const states = []
      for (let n = 1; n <= MAX_DEVICE; n++) states.push(deployed ? await readDevice(ctx, d.owner, n) : { key: '0x' as Hex, generation: 0, active: false })
      gens.set(c.id, states.map((s) => (s.active ? -1 : s.generation)))
    }
    let device = 0
    for (let n = 1; n <= MAX_DEVICE && !device; n++) {
      if ([...gens.values()].every((g) => g[n - 1] >= 0)) device = n
    }
    if (!device) throw new Error('All three device numbers are in use. Revoke a device you no longer use (Devices), then pair this one.')
    if (!(await confirm({ owner: d.owner, chains: found, device }))) {
      throw new Error(found.length ? 'Nothing was paired.' : 'Nothing was paired: no Winterlock account uses this phrase.')
    }
    const k = await newDeviceKey(env, step)
    const out: CertRecord[] = []
    for (const c of enabledChains()) {
      step(`Your member key certifies this device on ${c.name}`)
      out.push(await certifyWithMemberKey(env, session, c.id, device, gens.get(c.id)![device - 1] + 1, k.publicKey))
    }
    // a standard owner that the phrase's leanSphincs-f key already has somewhere: this device keeps its key too
    const sk = await standardKeyOf(session, step)
    let standard: StandardKey | undefined
    for (const c of enabledChains()) {
      step(`Looking for your standard owner on ${c.name}`)
      if (await standardDeployed(await usableCtx(env.db, env.core, c.id), sk.address)) standard = sk
    }
    session.end()
    rec = {
      id: 'this',
      keys: KEYS,
      owner: d.owner,
      memberKey: d.memberKey,
      gasKey: d.gasKey,
      gasAddress: gasAddressOf(d.gasKey),
      device,
      ...k,
      how: 'pair',
      createdAt: Date.now(),
      ...(standard ? { standard } : {}),
    }
    await writeStrict(env.db, 'device', [rec])
    await writeStrict(env.db, 'certs', out)
  } finally {
    session.end()
  }
  const report = await submitCertificates(env, rec, step)
  return { device: rec, report }
}

/**
 * Sends this device's pending certificates: creates the member's owner first where it doesn't
 * exist (the factory's deploy, as `device certify` does), then certifyDevice. Per chain, a line
 * of what happened.
 */
export async function submitCertificates(env: Env, dev: DeviceRecord, step: Step): Promise<string[]> {
  const report: string[] = []
  for (const cert of await certs(env.db)) {
    const c = chainById(cert.chain)
    if (!c.enabled || cert.status === 'submitted') continue
    try {
      const ctx = await usableCtx(env.db, env.core, c.id)
      let created: { blockNumber: bigint } | undefined
      if (!(await ownerDeployed(ctx, env.core, dev.owner, dev.memberKey))) {
        step(`Creating your owner contract on ${c.name}`)
        const factory = await factoryAddress(env.core)
        const data = encodeFunctionData({ abi: FACTORY_ABI, functionName: 'deploy', args: [dev.memberKey] })
        const { result } = await ctx.client.simulateContract({ account: gasAddressOf(dev.gasKey), address: factory, abi: FACTORY_ABI, functionName: 'deploy', args: [dev.memberKey] })
        if (getAddress(result) !== dev.owner) throw new Error('The factory would create another owner: refusing.')
        const sent = await sendFromGas(ctx, dev.gasKey, factory, data, { onSent: (h) => step(`Creating your owner contract on ${c.name} (${h.slice(0, 10)}…)`) })
        if (!(await afterTx(sent.receipt, (b) => ownerDeployed(ctx, env.core, dev.owner, dev.memberKey, b)))) throw new Error(`The factory's deploy was mined (${sent.hash}), but there is no owner at ${dev.owner}.`)
        report.push(`${c.name}: owner created (${sent.receipt.gasUsed.toLocaleString()} gas, ${sent.hash})`)
        created = sent.receipt
      }
      const now = created ? await afterTx(created, (b) => readDevice(ctx, dev.owner, dev.device, b)) : await readDevice(ctx, dev.owner, dev.device)
      if (now.active && now.key.toLowerCase() === dev.publicKey.toLowerCase()) {
        await writeStrict(env.db, 'certs', [{ ...cert, status: 'submitted' }])
        report.push(`${c.name}: device ${dev.device} is already certified (generation ${now.generation})`)
        continue
      }
      if (now.generation + 1 !== cert.generation) {
        throw new Error(
          `Device ${dev.device} on ${c.name} is at generation ${now.generation}${now.active ? ' with another key' : ''}, so this device's certificate (generation ${cert.generation}) no longer fits. Forget this device and pair it again with your phrase.`,
        )
      }
      step(`Certifying this device on ${c.name}`)
      const data = encodeFunctionData({ abi: OWNER_ABI, functionName: 'certifyDevice', args: [dev.device, cert.generation, dev.publicKey, cert.signature] })
      await ctx.client.call({ account: gasAddressOf(dev.gasKey), to: dev.owner, data }).catch((e) => {
        throw new Error(`certifyDevice would revert: ${short(e)}`)
      })
      const sent = await sendFromGas(ctx, dev.gasKey, dev.owner, data, { onSent: (h) => step(`Certifying this device on ${c.name} (${h.slice(0, 10)}…)`) })
      const after = await afterTx(sent.receipt, (b) => readDevice(ctx, dev.owner, dev.device, b))
      if (!after.active || after.key.toLowerCase() !== dev.publicKey.toLowerCase() || after.generation !== cert.generation) {
        throw new Error(`certifyDevice was mined (${sent.hash}), but device ${dev.device} doesn't read as certified.`)
      }
      await writeStrict(env.db, 'certs', [{ ...cert, status: 'submitted', tx: sent.hash }])
      report.push(`${c.name}: device ${dev.device} certified at generation ${cert.generation} (${sent.receipt.gasUsed.toLocaleString()} gas, ${sent.hash})`)
    } catch (e) {
      report.push(`${c.name}: not yet: ${short(e)}`)
      throw Object.assign(new Error(short(e)), { report })
    }
  }
  return report
}

// --- this device's state on a chain ---

export type DeviceStateKind = 'active' | 'pending' | 'revoked' | 'replaced' | 'no-owner'

export interface DeviceOnChain {
  kind: DeviceStateKind
  generation: number
  text: string
}

/** Whether this device signs on a chain, in words (cli.py's device_state). */
export async function deviceState(env: Env, dev: DeviceRecord, ctx: Ctx): Promise<DeviceOnChain> {
  const cert = await get<CertRecord>(env.db, 'certs', ctx.chain.id)
  if (!(await ownerDeployed(ctx, env.core, dev.owner, dev.memberKey))) {
    return { kind: cert?.status === 'pending' ? 'pending' : 'no-owner', generation: 0, text: `Your owner contract doesn't exist on ${ctx.chain.name} yet.` }
  }
  const s = await readDevice(ctx, dev.owner, dev.device)
  const mine = s.key.toLowerCase() === dev.publicKey.toLowerCase()
  if (mine && s.active) return { kind: 'active', generation: s.generation, text: `Device ${dev.device}, active at generation ${s.generation}.` }
  if (mine) return { kind: 'revoked', generation: s.generation, text: `This device was REVOKED on ${ctx.chain.name}: it signs nothing there. To use it again, forget it here and pair it again with your phrase.` }
  if (cert?.status === 'pending' && s.generation + 1 === cert.generation) {
    return { kind: 'pending', generation: s.generation, text: `This device's certificate hasn't been sent on ${ctx.chain.name} yet.` }
  }
  return { kind: 'replaced', generation: s.generation, text: `Device ${dev.device} on ${ctx.chain.name} now holds another key: this device was replaced and signs nothing there. Forget it here and pair it again with your phrase.` }
}

export async function requireActive(env: Env, dev: DeviceRecord, ctx: Ctx): Promise<number> {
  const s = await deviceState(env, dev, ctx)
  if (s.kind !== 'active') throw new Refused(s.text)
  return s.generation
}

/** The member's devices on a chain, from the owner contract. */
export async function devicesOn(env: Env, dev: DeviceRecord, ctx: Ctx) {
  if (!(await ownerDeployed(ctx, env.core, dev.owner, dev.memberKey))) return null
  const out = []
  for (let n = 1; n <= MAX_DEVICE; n++) out.push({ device: n, ...(await readDevice(ctx, dev.owner, n)) })
  return out
}

// --- Safes ---

export function parseAddress(s: string): Address {
  const t = s.trim().replace(/^[a-z0-9]+:/i, '')
  if (!isAddress(t, { strict: false })) throw new Error('That isn’t an address: 0x and 40 hex digits.')
  const digits = t.slice(2)
  if (/[a-f]/.test(digits) && /[A-F]/.test(digits) && getAddress(t) !== t) throw new Error('The address’s checksum doesn’t match: check for a typo.')
  return getAddress(t)
}

export async function addSafe(env: Env, chainId: number, safe: Address) {
  const ctx = await usableCtx(env.db, env.core, chainId)
  const st = await safeState(ctx, safe)
  await putSafe(env.db, { chain: chainId, safe, addedAt: Date.now() })
  return st
}

export interface SafeView {
  ctx: Ctx
  state: SafeState
  isOwner: boolean
  /** the member's owner that signs here, and whether the Safe has both of the member's owners */
  as: SignAs | null
  both: boolean
  /** with the standard owner: whether it is deployed on this chain */
  standardDeployed?: boolean
  device: DeviceOnChain
  tree: TreeRecord | null
  treeProblem?: string
  left?: number
  capacity?: number
}

/** Where this member stands with a Safe: owner or not, the device, the key tree and its nonces. */
export async function safeView(env: Env, dev: DeviceRecord, chainId: number, safe: Address): Promise<SafeView> {
  const ctx = await usableCtx(env.db, env.core, chainId)
  const device = await deviceState(env, dev, ctx)
  // the Safe and the tree at one block, never before a transaction this app saw mined (readFresh)
  const { state, tree, treeProblem } = await readFresh(ctx, async (b) => {
    const state = await safeState(ctx, safe, b)
    let tree: TreeRecord | null = null
    let treeProblem: string | undefined
    if (device.kind === 'active') {
      try {
        tree = await signingTree(env, dev, ctx, safe, device.generation, b)
      } catch (e) {
        // the endpoint's errors: asked again, or shown as the view's (not as a missing tree)
        if (e instanceof BaseError) throw e
        treeProblem = (e as Error).message
      }
    }
    return { state, tree, treeProblem }
  })
  const { as, both } = signAs(dev, state.owners)
  const view: SafeView = { ctx, state, isOwner: as !== null, as, both, device, tree, treeProblem }
  if (as?.kind === 'standard') view.standardDeployed = await standardDeployed(ctx, as.owner)
  if (tree) {
    view.capacity = 2 ** (tree.height - 1)
    view.left = tree.start + view.capacity - Math.max(state.nonce, tree.start)
  }
  return view
}

/** The key log's tree enrolled on-chain for this device and Safe (cli.py's signing_tree). */
export async function signingTree(env: Env, dev: DeviceRecord, ctx: Ctx, safe: Address, generation: number, blockNumber?: bigint): Promise<TreeRecord> {
  const onchain = await readTree(ctx, dev.owner, safe, dev.device, blockNumber)
  const mine = (await treesFor(env.db, ctx.chain.id, safe)).filter((t) => t.device === dev.device)
  if (!onchain.root) throw new Refused('No key tree is enrolled for this device on this Safe yet: enrol one.')
  if (onchain.generation !== generation) throw new Refused('The key tree enrolled for this device is from before it was certified again: enrol a fresh one.')
  const rec = mine.find((t) => t.root.toLowerCase() === onchain.root!.toLowerCase())
  if (!rec) {
    if (mine.some((t) => t.start > onchain.start && t.generation === generation)) throw new Refused('Your newest key tree isn’t enrolled yet: enrol to send its certificate.')
    throw new Refused(
      `The key tree enrolled for device ${dev.device} (from nonce ${onchain.start}) isn't in this browser's key log: another copy of this device made it. Revoke this device and pair it again.`,
    )
  }
  if (rec.start !== onchain.start || rec.height !== onchain.height || rec.generation !== onchain.generation) {
    throw new Refused('The enrolled key tree differs from the key log: refusing.')
  }
  return rec
}

/**
 * Enrol: a fresh key tree of height 10 (512 nonces) for the Safe, recorded first, certified by
 * this device's key and sent from the gas account (cli.py's enroll).
 */
export async function enrol(env: Env, dev: DeviceRecord, chainId: number, safe: Address, step: Step, height = TREE_HEIGHT): Promise<{ tree: TreeRecord; hash: Hex; gasUsed: bigint }> {
  const ctx = await usableCtx(env.db, env.core, chainId)
  const gen = await requireActive(env, dev, ctx)
  const { state, onchain } = await readFresh(ctx, async (b) => ({ state: await safeState(ctx, safe, b), onchain: await readTree(ctx, dev.owner, safe, dev.device, b) }))
  const sameGen = onchain.root !== null && onchain.generation === gen
  const mine = (await treesFor(env.db, chainId, safe)).filter((t) => t.device === dev.device && t.generation === gen)
  if (sameGen && !mine.some((t) => t.root.toLowerCase() === onchain.root!.toLowerCase())) {
    throw new Refused(
      `The Safe holds a key tree for device ${dev.device} that this browser didn't make: another copy of this device's key is in use. Revoke this device and pair it again.`,
    )
  }
  let tree = mine.filter((t) => !sameGen || t.start > onchain.start).at(-1)
  if (!tree) {
    // the owner contract takes a new tree only from a later start: while the enrolled one is
    // unused, another would leave nonces this device can't sign (needlessEnrolment)
    if (sameGen && onchain.start >= state.nonce) {
      throw new Refused(`This device’s key tree for this Safe is enrolled (nonces ${onchain.start} to ${onchain.start + 2 ** (onchain.height - 1) - 1}), and none of its nonces is used yet: there’s nothing to enrol.`)
    }
    const start = Math.max(state.nonce, sameGen ? onchain.start + 1 : 0, ...mine.map((t) => t.start + 1))
    const salt = crypto.getRandomValues(new Uint8Array(32))
    step('Making a key tree for this Safe')
    const built = await env.core.call<{ cache: Uint8Array; root: Uint8Array }>(
      'buildTree',
      { seed: hexToBytes(dev.seed), chain: chainId, owner: hexToBytes(dev.owner), safe: hexToBytes(safe), device: dev.device, generation: gen, start, salt, height },
      (done, total) => step('Making a key tree for this Safe', { done, total }),
    )
    tree = {
      id: treeId(chainId, safe, hex(built.root)),
      chain: chainId,
      safe,
      owner: dev.owner,
      device: dev.device,
      generation: gen,
      start,
      height,
      salt: hex(salt),
      root: hex(built.root),
      cache: hex(built.cache),
      createdAt: Date.now(),
    }
    salt.fill(0)
    await putTree(env.db, tree)
  }
  step('This device’s key certifies the key tree')
  await recordStateless(env.db, { kind: 'tree-cert', signer: 'device', chain: chainId, detail: `${safe} root ${tree.root} start ${tree.start} height ${tree.height}` })
  const sig = await env.core.call<Uint8Array>('certifyTree', {
    seed: hexToBytes(dev.seed),
    keptLeaves: hexToBytes(dev.keptLeaves),
    publicKey: hexToBytes(dev.publicKey),
    chain: chainId,
    owner: hexToBytes(dev.owner),
    safe: hexToBytes(safe),
    device: dev.device,
    generation: gen,
    root: hexToBytes(tree.root),
    height: tree.height,
    start: tree.start,
  })
  const data = encodeFunctionData({ abi: OWNER_ABI, functionName: 'enroll', args: [safe, dev.device, padHex(tree.root, { size: 32, dir: 'right' }), tree.height, BigInt(tree.start), hex(sig)] })
  await ctx.client.call({ account: dev.gasAddress, to: dev.owner, data }).catch((e) => {
    throw new Error(`enroll would revert: ${short(e)}`)
  })
  step('Sending the key tree’s certificate')
  const sent = await sendFromGas(ctx, dev.gasKey, dev.owner, data, { onSent: (h) => step(`Sending the key tree’s certificate (${h.slice(0, 10)}…)`) })
  const after = await afterTx(sent.receipt, (b) => readTree(ctx, dev.owner, safe, dev.device, b))
  if (after.root?.toLowerCase() !== tree.root.toLowerCase() || after.start !== tree.start || after.generation !== gen) {
    throw new Error(`enroll was mined (${sent.hash}), but the Safe's tree for this device differs.`)
  }
  tree = { ...tree, enrolTx: sent.hash }
  await putTree(env.db, tree)
  return { tree, hash: sent.hash, gasUsed: sent.receipt.gasUsed }
}

// --- transactions ---

export interface QueueItem {
  tx: SafeTx
  hash: Hex
  hashOk: boolean
  service: ServiceTx
  decoding: ReturnType<typeof decode>
  confirmations: number
  mine: boolean
}

export async function safeTxHash(core: Core, chainId: number, safe: Address, tx: SafeTx): Promise<Hex> {
  return hex(await core.call<Uint8Array>('safeTxHash', { chain: chainId, safe: hexToBytes(safe), tx: encodeForCore(tx) }))
}

/** The Safe's pending transactions from Safe's service, each decoded and its hash checked here. */
export async function queue(env: Env, dev: { owner: Hex; standard?: StandardKey }, chainId: number, safe: Address, fromNonce: number): Promise<QueueItem[]> {
  const items = await service(chainId).pending(safe, fromNonce)
  const out: QueueItem[] = []
  for (const s of items) {
    let tx: SafeTx
    try {
      tx = fromService(s)
    } catch {
      continue
    }
    const hash = await safeTxHash(env.core, chainId, safe, tx)
    out.push({
      tx,
      hash,
      hashOk: hash.toLowerCase() === s.safeTxHash.toLowerCase(),
      service: s,
      decoding: decode(tx, safe),
      confirmations: (s.confirmations ?? []).length,
      mine: (s.confirmations ?? []).some((c) => isMemberOwner(dev, c.owner)),
    })
  }
  return out
}

interface Prepared {
  ctx: Ctx
  state: SafeState
  hash: Hex
  /** the member's owner that signs */
  as: SignAs
  /** with the Winterlock owner: the device's key tree for the Safe */
  tree?: TreeRecord
}

/** A batch delegatecalls MultiSendCallOnly: its code on this chain must be Safe v1.4.1's
 * (safelibs.py). The decoder trusts the canonical address; this checks what is there. */
export async function checkMultiSend(ctx: Ctx): Promise<void> {
  const code = await ctx.client.getCode({ address: MULTISEND.address })
  if (!code || code === '0x') throw new Refused(`There is no MultiSendCallOnly at ${MULTISEND.address} on ${ctx.chain.name}: the app won’t sign a batch here.`)
  if (keccak256(code) !== MULTISEND.codeHash && keccak256(stripMetadata(hexToBytes(code))) !== MULTISEND.codeWithoutMetadataHash) {
    throw new Refused(`The code at ${MULTISEND.address} isn’t Safe’s MultiSendCallOnly v1.4.1: the app won’t sign a delegatecall to it.`)
  }
}

/** Where a decoded transaction sends ETH (or makes an empty call) and tokens. */
export function payees(d: Decoded): { to: Address; what: 'eth' | 'token' }[] {
  switch (d.kind) {
    case 'eth':
      return [{ to: d.to, what: 'eth' }]
    case 'erc20':
      return [{ to: d.to, what: 'token' }]
    case 'raw':
      return d.value > 0n ? [{ to: d.to, what: 'eth' }] : []
    case 'batch':
      return d.calls.flatMap((c) => payees(c.decoding.decoded))
    case 'exec':
      return payees(d.inner.decoded)
    default:
      return []
  }
}

/**
 * Refuses a transaction that sends ETH or tokens to a Winterlock owner contract, the member's own
 * or another member's (a Safe's owners are often both). It has no receive, fallback or payable
 * function, so ETH sent to it reverts the Safe's whole transaction, which then can never execute;
 * and it can't move tokens, which would stay there for good. The first wired board signed 0.01 ETH
 * to its own owner contract (2026-11-15): a valid signature on a transaction that could never run,
 * and one of the nonce's two keys spent on it.
 */
export async function refusePaymentToOwner(env: Env, ctx: Ctx, safe: Address, tx: SafeTx, own: Address): Promise<void> {
  for (const p of payees(decode(tx, safe).decoded)) {
    const mine = p.to.toLowerCase() === own.toLowerCase()
    if (!mine && !(await isOwnerContract(ctx, env.core, p.to))) continue
    const whose = mine ? 'your owner contract' : 'another member’s Winterlock owner contract'
    throw new Refused(
      p.what === 'eth'
        ? `This sends ETH to ${p.to}, ${whose}. It can’t receive ETH, so the transaction could never execute. To send ETH to yourself, use an ordinary account of yours, not your owner address.`
        : `This sends tokens to ${p.to}, ${whose}. It can’t move them, so they would stay there for good. To send tokens to yourself, use an ordinary account of yours, not your owner address.`,
    )
  }
}

/** The checks before a one-time signature (cli.py's prepare), then the stale-log check. With the standard owner, the
 * same checks of the transaction; it has no key tree, and it is deployed first where it isn't yet. */
async function prepare(env: Env, dev: DeviceRecord, chainId: number, safe: Address, tx: SafeTx, step: Step, expect?: Hex): Promise<Prepared> {
  const ctx = await usableCtx(env.db, env.core, chainId)
  step('Checking the Safe and this device')
  const state = await safeState(ctx, safe)
  const { as } = signAs(dev, state.owners)
  if (!as) throw new Refused(dev.standard ? `Neither of your owners (${memberOwners(dev).join(', ')}) is an owner of this Safe.` : `Your owner ${dev.owner} isn't an owner of this Safe.`)
  if (tx.nonce < BigInt(state.nonce)) throw new Refused(`Nonce ${tx.nonce} is used already (the Safe is at nonce ${state.nonce}).`)
  const hash = await safeTxHash(env.core, chainId, safe, tx)
  if (expect && hash.toLowerCase() !== expect.toLowerCase()) throw new Refused(`The fields hash to ${hash}, not ${expect}: refusing.`)
  const onchain = await ctx.client.readContract({
    address: safe,
    abi: SAFE_ABI,
    functionName: 'getTransactionHash',
    args: [tx.to, tx.value, tx.data, tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, tx.nonce],
  })
  if (onchain.toLowerCase() !== hash.toLowerCase()) throw new Refused(`The Safe computes ${onchain} for these fields, not ${hash}: refusing.`)
  for (const o of memberOwners(dev)) await refusePaymentToOwner(env, ctx, safe, tx, o)
  // a batch, from a dapp or from the queue, shows as its calls: the code it delegatecalls must be
  // the MultiSendCallOnly those calls were decoded for
  if (batchCalls(tx)) {
    step('Checking MultiSendCallOnly’s code')
    await checkMultiSend(ctx)
  }
  if (as.kind === 'standard') {
    if (!(await standardDeployed(ctx, as.owner))) await deployStandard(env, dev, ctx, step)
    return { ctx, state, hash, as }
  }
  const gen = await requireActive(env, dev, ctx)
  const tree = await signingTree(env, dev, ctx, safe, gen)
  const cap = 2 ** (tree.height - 1)
  if (tx.nonce < BigInt(tree.start) || tx.nonce >= BigInt(tree.start + cap)) {
    throw new Refused(`Nonce ${tx.nonce} is outside this device's key tree (nonces ${tree.start} to ${tree.start + cap - 1}): enrol a fresh one.`)
  }
  step('Checking for signatures this browser doesn’t know (the stale-log check)')
  await staleLogCheck(env.db, env.core, tree, sources(ctx, service(chainId), safe, tree.start, tree.start + cap))
  return { ctx, state, hash, as, tree }
}

/** Signs a prepared transaction: a one-time key of the device's tree for the Winterlock owner, or the standard owner's
 * key (slot -1), recorded first like every stateless signature. */
async function sign(env: Env, dev: DeviceRecord, p: Prepared, tx: SafeTx, step: Step): Promise<{ data: Uint8Array; slot: number; signature: Hex }> {
  if (p.as.kind === 'standard') {
    const sk = dev.standard!
    step('Your standard owner’s key signs')
    await recordStateless(env.db, { kind: 'standard-sig', signer: 'standard', chain: p.ctx.chain.id, detail: `${p.as.owner} SafeTx ${p.hash} nonce ${tx.nonce}` })
    const data = await env.core.call<Uint8Array>('standardSign', { seed: hexToBytes(sk.seed), keptLeaves: hexToBytes(sk.keptLeaves), publicKey: hexToBytes(sk.publicKey), hash: hexToBytes(p.hash) })
    step('Your standard owner checks the signature')
    if (!(await isValidSignature(p.ctx, p.as.owner, p.hash, data))) throw new Error('Your standard owner refuses the signature (isValidSignature): not sending it.')
    return { data, slot: -1, signature: contractSignature(p.as.owner, data) }
  }
  step('Recording the one-time key’s use, then signing')
  const s = await recordThenSign(env.db, env.core, dev, p.tree!, encodeForCore(tx), Number(tx.nonce), p.hash)
  step('Your owner contract checks the signature')
  if (!(await isValidSignature(p.ctx, dev.owner, p.hash, s.data))) throw new Error('Your owner contract refuses the signature (isValidSignature): not sending it.')
  return { ...s, signature: contractSignature(dev.owner, s.data) }
}

/** The next free nonce: after the Safe's, the queue's, and any in `also` (proposals made here that
 * the service may not list yet). */
export async function nextNonce(chainId: number, safe: Address, safeNonce: number, also: number[] = []): Promise<number> {
  const pending = await service(chainId).pending(safe, safeNonce)
  return Math.max(safeNonce, ...pending.map((p) => Number(p.nonce) + 1), ...also.filter((n) => n >= safeNonce).map((n) => n + 1))
}

/** Whether Safe's service holds a transaction with this SafeTx hash. */
export async function serviceHas(chainId: number, hash: Hex): Promise<boolean> {
  try {
    await service(chainId).transaction(hash)
    return true
  } catch (e) {
    if (e instanceof ServiceError && e.status === 404) return false
    throw e
  }
}

/** What a reject did: the cancel's SafeTx hash, and whether it was proposed here or confirmed. */
export interface Rejected extends Proposed {
  confirmed: boolean
}

/**
 * Rejects the transactions at `nonce` (Safe's app's Reject): a cancel there (cancelTx), proposed
 * to Safe's service, or confirmed if the service has it already (the same fields give the same
 * hash). The key log gives the nonce's key: the second if this device signed another version at
 * that nonce. Executed, the cancel uses up the nonce. The app proposes only at the next free nonce
 * otherwise, so without this a member needed Safe's app to replace a transaction (the first wired
 * board's nonce 4, 2026-11-15).
 */
export async function reject(env: Env, dev: DeviceRecord, chainId: number, safe: Address, nonce: number, step: Step): Promise<Rejected> {
  const tx = cancelTx(safe, BigInt(nonce))
  const hash = await safeTxHash(env.core, chainId, safe, tx)
  if (await serviceHas(chainId, hash)) {
    const r = await confirm(env, dev, chainId, safe, hash, step)
    return { hash, nonce, slot: r.slot ?? -1, note: r.note, confirmed: true }
  }
  return { ...(await proposeTx(env, dev, chainId, safe, tx, step)), confirmed: false }
}

export interface Transfer {
  to: Address
  amount: bigint
  token?: Address
}

export interface Proposed {
  hash: Hex
  nonce: number
  slot: number
  /** what the kept check found, if the service didn't keep this signature as is */
  note?: string
}

/** Propose a Safe transaction, signed by this device, to Safe's service: the checks, the stale-log
 * check, record then sign, the owner contract's check, the proposal, the kept check. */
export async function proposeTx(env: Env, dev: DeviceRecord, chainId: number, safe: Address, tx: SafeTx, step: Step): Promise<Proposed> {
  const p = await prepare(env, dev, chainId, safe, tx, step)
  const s = await sign(env, dev, p, tx, step)
  step('Proposing it at Safe’s service')
  await writerFor(chainById(chainId).service).propose(safe, tx, p.hash, p.as.owner, s.signature)
  const note = await keptCheck(env, p.as, chainId, safe, p.hash, s.signature)
  return { hash: p.hash, nonce: Number(tx.nonce), slot: s.slot, note }
}

/** Propose an ETH or ERC-20 transfer, signed by this device, to Safe's service. */
export async function propose(env: Env, dev: DeviceRecord, chainId: number, safe: Address, t: Transfer, step: Step): Promise<Proposed> {
  const ctx = await usableCtx(env.db, env.core, chainId)
  const st = await safeState(ctx, safe)
  const nonce = await nextNonce(chainId, safe, st.nonce)
  const tx = t.token
    ? safeTx({ to: t.token, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [t.to, t.amount] }), nonce: BigInt(nonce) })
    : safeTx({ to: t.to, value: t.amount, nonce: BigInt(nonce) })
  return proposeTx(env, dev, chainId, safe, tx, step)
}

/** Confirm a proposal from Safe's service with this device's next one-time key. */
export async function confirm(env: Env, dev: DeviceRecord, chainId: number, safe: Address, hash: Hex, step: Step): Promise<{ note?: string; slot?: number }> {
  const ctx = await usableCtx(env.db, env.core, chainId)
  step('Fetching the proposal')
  const rec = await service(chainId).transaction(hash)
  if (getAddress(rec.safe) !== getAddress(safe)) throw new Refused('That proposal is for another Safe.')
  const tx = fromService(rec)
  const { as } = signAs(dev, (await safeState(ctx, safe)).owners)
  // the Safe counts an owner once: another device's valid confirmation is enough
  for (const c of rec.confirmations ?? []) {
    if (!as || c.owner?.toLowerCase() !== as.owner.toLowerCase() || !c.signature) continue
    const p = parseSignature(c.signature)
    if (p.contract && (await isValidSignature(ctx, as.owner, hash, p.data))) {
      if (as.kind === 'standard') return { note: 'Your standard owner already confirmed it: the Safe counts each owner once.' }
      const d = signatureDevice(p.data)
      return { note: d === dev.device ? 'You already confirmed it from this device.' : `Your owner already confirmed it from device ${d}: the Safe counts each owner once.` }
    }
  }
  const p = await prepare(env, dev, chainId, safe, tx, step, hash)
  const s = await sign(env, dev, p, tx, step)
  step('Sending the confirmation to Safe’s service')
  await writerFor(chainById(chainId).service).confirm(hash, s.signature)
  const note = await keptCheck(env, p.as, chainId, safe, hash, s.signature)
  return { note, slot: s.slot }
}

/**
 * After a proposal or confirmation: whether the service holds this signature. It keeps an
 * owner's first confirmation (get_or_create), so after a revoke or a fresh tree it may keep one
 * that no longer counts. Then this device keeps the new signature and uses it when it executes.
 */
export async function keptCheck(env: Env, dev: { owner: Hex }, chainId: number, safe: Address, hash: Hex, sig: Hex): Promise<string | undefined> {
  const ctx = await usableCtx(env.db, env.core, chainId)
  for (let i = 0; i < 3; i++) {
    const rec = await service(chainId).transaction(hash).catch(() => null)
    const held = rec?.confirmations?.find((c) => c.owner?.toLowerCase() === dev.owner.toLowerCase())?.signature
    if (held && held.toLowerCase() === sig.toLowerCase()) return undefined
    if (held) {
      const p = parseSignature(held)
      if (p.contract && (await isValidSignature(ctx, dev.owner, hash, p.data))) return 'The service holds another confirmation of your owner that counts.'
      const rec2: HeldRecord = { safeTxHash: hash.toLowerCase() as Hex, chain: chainId, safe, signature: sig, at: Date.now() }
      await writeStrict(env.db, 'held', [rec2])
      return 'Safe’s service kept your owner’s earlier confirmation, which no longer counts. Your new signature is kept on this device: execute it from here.'
    }
    await new Promise((r) => setTimeout(r, 1500))
  }
  return 'The service doesn’t show your confirmation yet.'
}

export interface Collected {
  sigs: { owner: Address; data: Uint8Array; contract: boolean }[]
  refused: Address[]
  /** Each signature's data (hex, lower case) and whether it counts now: per signature, since an
   * owner may have one that counts and an older one that doesn't. */
  verdicts: Map<string, boolean>
  /** This owner's signature that the service didn't keep, held on this device. */
  held?: Hex
  threshold: number
  nonce: number
}

/** The signatures that count for a proposal: each owner once, checked by its owner contract. */
export async function collect(env: Env, chainId: number, safe: Address, hash: Hex, rec?: ServiceTx): Promise<Collected> {
  const ctx = await usableCtx(env.db, env.core, chainId)
  const st = await safeState(ctx, safe)
  rec ??= await service(chainId).transaction(hash)
  const owners = new Set(st.owners.map((o) => o.toLowerCase()))
  const held = await get<HeldRecord>(env.db, 'held', hash.toLowerCase())
  const found = [...(held ? [{ owner: undefined as Address | undefined, signature: held.signature }] : []), ...(rec.confirmations ?? [])]
  const sigs: Collected['sigs'] = []
  const refused: Address[] = []
  const verdicts = new Map<string, boolean>()
  const counted = new Set<string>()
  for (const c of found) {
    if (!c.signature) continue
    let p
    try {
      p = parseSignature(c.signature)
    } catch {
      continue
    }
    const o = getAddress(p.owner ?? c.owner!)
    if (!owners.has(o.toLowerCase())) continue
    const ok = !p.contract || (await isValidSignature(ctx, o, hash, p.data))
    verdicts.set(toHex(p.data).toLowerCase(), ok)
    if (!ok) {
      refused.push(o)
      continue
    }
    if (counted.has(o.toLowerCase())) continue
    counted.add(o.toLowerCase())
    sigs.push({ owner: o, data: p.data, contract: p.contract })
  }
  return { sigs, refused, verdicts, held: held?.signature, threshold: st.threshold, nonce: st.nonce }
}

/** Execute a fully confirmed transaction, paid by the gas account (cli.py's execute). `onSent` gets
 * the transaction's hash once it is sent, before it is mined. */
export async function execute(
  env: Env,
  dev: { gasKey: Hex; gasAddress: Hex },
  chainId: number,
  safe: Address,
  hash: Hex,
  step: Step,
  onSent?: (tx: Hex) => void,
): Promise<{ tx: Hex; gasUsed: bigint; note?: string }> {
  const ctx = await usableCtx(env.db, env.core, chainId)
  step('Fetching the proposal and its confirmations')
  const rec = await service(chainId).transaction(hash)
  const tx = fromService(rec)
  if ((await safeTxHash(env.core, chainId, safe, tx)).toLowerCase() !== hash.toLowerCase()) throw new Refused('The proposal’s fields don’t hash to its SafeTx hash: refusing.')
  step('Checking each signature with its owner contract')
  const c = await collect(env, chainId, safe, hash, rec)
  if (Number(tx.nonce) !== c.nonce) throw new Error(`The Safe is at nonce ${c.nonce}; this transaction has nonce ${tx.nonce}.`)
  if (c.sigs.length < c.threshold) throw new Error(`${c.sigs.length} valid signature${c.sigs.length === 1 ? '' : 's'} of ${c.threshold} needed.`)
  const blob = pack(c.sigs.sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1)).slice(0, c.threshold))
  const data = execCalldata(tx, blob)
  step('Checking that it executes (a dry run)')
  await ctx.client.call({ account: dev.gasAddress, to: safe, data }).catch((e) => {
    throw new Error(`execTransaction would revert: ${short(e)}`)
  })
  step('Executing, paid by your gas account')
  const sent = await sendFromGas(ctx, dev.gasKey, safe, data, {
    onSent: (h) => {
      step(`Executing (${h.slice(0, 10)}…)`)
      onSent?.(h)
    },
  })
  const r = executionResult(sent.receipt, safe, hash)
  if (r === 'failure') throw new Error(`Executed, but the Safe's call failed (ExecutionFailure): ${sent.hash}`)
  if (r !== 'success') throw new Error(`No ExecutionSuccess event in ${sent.hash}`)
  return { tx: sent.hash, gasUsed: sent.receipt.gasUsed, note: await listApproved(env, chainId, safe, hash, tx, step) }
}

/** After this Safe's approveHash on another Safe is executed: see that Safe's service holds the
 * approved transaction. Safe's app, when it sends a transaction's fields along with the approveHash
 * (nested.ts), doesn't propose a new transaction itself and leaves that to the wallet. The fields
 * are the ones kept with the dapp's record when the app took them off the call, or they still
 * follow the call. If the service lacks the transaction, the app proposes it with this Safe's
 * on-chain approval as the signature. Returns what it did, for the member, or nothing. */
export async function listApproved(env: Env, chainId: number, safe: Address, hash: Hex, tx: SafeTx, step: Step): Promise<string | undefined> {
  const split = tx.operation === 0 && tx.value === 0n ? splitApprove(tx.data) : null
  if (!split) return undefined
  // the execution stands whatever happens here: a failure is told, not thrown
  try {
    let approved: SafeTx | undefined
    if (split.rest === '0x') {
      const kept = (await get<DappTxRecord>(env.db, 'dapp', hash.toLowerCase()))?.approved
      if (kept && kept.hash === split.hash && kept.safe.toLowerCase() === tx.to.toLowerCase()) approved = fromService(kept.tx)
    } else {
      approved = envelopes(split.rest)?.[0]?.tx
    }
    if (!approved) return undefined
    if ((await safeTxHash(env.core, chainId, tx.to, approved)).toLowerCase() !== split.hash) return undefined
    if (await serviceHas(chainId, split.hash)) return undefined
    step('Proposing the approved transaction to Safe’s service')
    const writer = writerFor(chainById(chainId).service)
    for (let attempt = 0; ; attempt++) {
      try {
        await writer.propose(tx.to, approved, split.hash, safe, approvedHashSignature(safe))
        break
      } catch (e) {
        // the service reads approvedHashes on its own node, which may be a block behind
        if (attempt >= 3 || !(e instanceof ServiceError) || e.status === undefined || e.status >= 500) throw e
        await new Promise((r) => setTimeout(r, 3000))
      }
    }
    return `Safe’s service didn’t have the approved transaction: the app proposed it there with this Safe’s approval, so the other owners of ${tx.to} see it.`
  } catch (e) {
    return `The approval is on-chain, but Safe’s service didn’t take the approved transaction (${short(e)}): the other owners of ${tx.to} won’t see it in their queue until it is proposed there.`
  }
}

// --- the standard owner ---

/** The phrase's leanSphincs-f key in a member session, as stored. */
async function standardKeyOf(session: Session, step: Step): Promise<StandardKey> {
  step('Making your standard owner’s key from the phrase')
  const k = await session.call<{ seed: Uint8Array; keptLeaves: Uint8Array; publicKey: Uint8Array; address: Uint8Array }>('standardKey', {}, (done, total) =>
    step('Making your standard owner’s key from the phrase', { done, total }),
  )
  const out = { seed: hex(k.seed), keptLeaves: hex(k.keptLeaves), publicKey: hex(k.publicKey), address: getAddress(hex(k.address)), createdAt: Date.now() }
  k.seed.fill(0)
  return out
}

/** Whether the standard owner at `address` is deployed. Its address commits to its init code through CREATE2 (the
 * deterministic deployment proxy, the pinned salt, the pinned creation code with the key), so any code there is that
 * owner's. */
export async function standardDeployed(ctx: Ctx, address: Address, blockNumber?: bigint): Promise<boolean> {
  const code = await ctx.client.getCode({ address, blockNumber })
  return !!code && code !== '0x'
}

/** Deploys this device's standard owner on a chain, paid by the gas account. */
export async function deployStandard(env: Env, dev: DeviceRecord, ctx: Ctx, step: Step): Promise<{ hash: Hex; gasUsed: bigint }> {
  const sk = dev.standard
  if (!sk) throw new Refused('This device doesn’t hold a standard owner’s key.')
  const d = await env.core.call<{ data: Uint8Array; proxy: Uint8Array; address: Uint8Array }>('standardDeployment', { publicKey: hexToBytes(sk.publicKey) })
  const address = getAddress(hex(d.address))
  const proxy = getAddress(hex(d.proxy))
  if (address !== getAddress(sk.address)) throw new Error(`The core computes ${address} for this key, not ${sk.address}: refusing.`)
  const proxyCode = await ctx.client.getCode({ address: proxy })
  if (!proxyCode || proxyCode === '0x') throw new Error(`The deterministic deployment proxy ${proxy} isn’t on ${ctx.chain.name}: the standard owner can’t be deployed there.`)
  const data = hex(d.data)
  await ctx.client.call({ account: dev.gasAddress, to: proxy, data }).catch((e) => {
    throw new Error(`Deploying the standard owner would revert: ${short(e)}`)
  })
  step(`Deploying your standard owner on ${ctx.chain.name}`)
  const sent = await sendFromGas(ctx, dev.gasKey, proxy, data, { onSent: (h) => step(`Deploying your standard owner on ${ctx.chain.name} (${h.slice(0, 10)}…)`) })
  if (!(await afterTx(sent.receipt, (b) => standardDeployed(ctx, address, b)))) throw new Error(`The deployment was mined (${sent.hash}), but ${address} holds no code.`)
  return { hash: sent.hash, gasUsed: sent.receipt.gasUsed }
}

/**
 * Set up the standard owner on this device, with the phrase typed again: the phrase must give this device's member
 * key. The phrase's leanSphincs-f key is made and kept here (its own seed, not the phrase's), then the gas account
 * deploys the standard owner on each enabled chain where it can pay; elsewhere it does so before the owner's first
 * signature there. Per chain, a line of what happened.
 */
export async function setupStandard(env: Env, dev: DeviceRecord, session: Session, step: Step): Promise<{ device: DeviceRecord; report: string[] }> {
  let rec: DeviceRecord
  try {
    if (dev.standard) throw new Refused('This device holds your standard owner’s key already.')
    const d = await derive(session, step)
    if (d.memberKey.toLowerCase() !== dev.memberKey.toLowerCase()) {
      throw new Refused(`That phrase gives another member (owner ${d.owner}), not yours (${getAddress(dev.owner)}): nothing was set up.`)
    }
    const standard = await standardKeyOf(session, step)
    session.end()
    rec = { ...dev, standard }
    await writeStrict(env.db, 'device', [rec])
  } finally {
    session.end()
  }
  const report: string[] = []
  for (const c of enabledChains()) {
    try {
      const ctx = await usableCtx(env.db, env.core, c.id)
      if (await standardDeployed(ctx, rec.standard!.address)) {
        report.push(`${c.name}: your standard owner is deployed already.`)
        continue
      }
      const r = await deployStandard(env, rec, ctx, step)
      report.push(`${c.name}: deployed your standard owner (${r.hash}, ${r.gasUsed.toLocaleString()} gas).`)
    } catch (e) {
      report.push(
        e instanceof GasError
          ? `${c.name}: not deployed yet, the gas account holds too little ETH. The app deploys it before its first signature there.`
          : `${c.name}: not deployed (${short(e)}). The app tries again before its first signature there.`,
      )
    }
  }
  return { device: rec, report }
}

/** Which of a member's owners signs for it in a Safe. */
export interface SignAs {
  kind: 'winterlock' | 'standard'
  owner: Address
}

/** The member's owners: its WinterlockOwner, and its standard owner where this device holds that key. */
export function memberOwners(m: { owner: Hex; standard?: StandardKey }): Address[] {
  return m.standard ? [getAddress(m.owner), getAddress(m.standard.address)] : [getAddress(m.owner)]
}

/** Whether `a` is one of the member's owners. */
export function isMemberOwner(m: { owner: Hex; standard?: StandardKey }, a: string | null | undefined): boolean {
  return !!a && memberOwners(m).some((o) => o.toLowerCase() === a.toLowerCase())
}

/** Which of the member's owners signs in a Safe with `owners`: the WinterlockOwner if it is one, else the standard
 * owner. `both` when the Safe has both, which count twice toward its threshold though one member holds them. */
export function signAs(m: { owner: Hex; standard?: StandardKey }, owners: readonly string[]): { as: SignAs | null; both: boolean } {
  const has = (a: string) => owners.some((o) => o.toLowerCase() === a.toLowerCase())
  const w = has(m.owner)
  const st = !!m.standard && has(m.standard.address)
  const as: SignAs | null = w ? { kind: 'winterlock', owner: getAddress(m.owner) } : st ? { kind: 'standard', owner: getAddress(m.standard!.address) } : null
  return { as, both: w && st }
}

/** What the Safe screen says when a member's two owners are both in a Safe. */
export const BOTH_OWNERS =
  'Both your Winterlock owner and your standard owner are owners of this Safe, so you count twice toward its threshold. The app signs with your Winterlock owner only. Ask your team to remove one of them.'

// --- revoking ---

/** Revoke device `target` on every enabled chain where it is active, with the member key from the
 * phrase (cli_devices.py's revoke). */
export async function revokeDevice(env: Env, dev: DeviceRecord, session: Session, target: number, step: Step): Promise<string[]> {
  const report: string[] = []
  try {
    const d = await derive(session, step)
    if (d.owner.toLowerCase() !== dev.owner.toLowerCase()) throw new Refused('That phrase belongs to another member: its owner address isn’t this one.')
    for (const c of enabledChains()) {
      const ctx = await usableCtx(env.db, env.core, c.id)
      if (!(await ownerDeployed(ctx, env.core, dev.owner, dev.memberKey))) {
        report.push(`${c.name}: no owner there, so no device`)
        continue
      }
      const s = await readDevice(ctx, dev.owner, target)
      if (s.generation === 0) {
        report.push(`${c.name}: device ${target} was never certified`)
        continue
      }
      if (!s.active) {
        report.push(`${c.name}: device ${target} is revoked already`)
        continue
      }
      step(`Your member key signs the revocation on ${c.name}`)
      await recordStateless(env.db, { kind: 'revocation', signer: 'member', chain: c.id, detail: `device ${target}, generation ${s.generation}` })
      const sig = await session.call<Uint8Array>('revokeDevice', { chain: c.id, device: target, generation: s.generation })
      const data = encodeFunctionData({ abi: OWNER_ABI, functionName: 'revokeDevice', args: [target, s.generation, hex(sig)] })
      await ctx.client.call({ account: dev.gasAddress, to: dev.owner, data }).catch((e) => {
        throw new Error(`revokeDevice would revert: ${short(e)}`)
      })
      step(`Sending the revocation on ${c.name}`)
      const sent = await sendFromGas(ctx, dev.gasKey, dev.owner, data, { onSent: (h) => step(`Sending the revocation on ${c.name} (${h.slice(0, 10)}…)`) })
      if ((await afterTx(sent.receipt, (b) => readDevice(ctx, dev.owner, target, b))).active) throw new Error(`revokeDevice was mined (${sent.hash}), but device ${target} still reads as active.`)
      report.push(`${c.name}: device ${target} REVOKED at generation ${s.generation} (${sent.hash})`)
    }
  } finally {
    session.end()
  }
  return report
}

// --- small reads ---

export async function tokenInfo(ctx: Ctx, token: Address): Promise<{ symbol: string; decimals: number }> {
  const [symbol, decimals] = await Promise.all([
    ctx.client.readContract({ address: token, abi: ERC20_ABI, functionName: 'symbol' }).catch(() => 'tokens'),
    ctx.client.readContract({ address: token, abi: ERC20_ABI, functionName: 'decimals' }),
  ])
  return { symbol, decimals: Number(decimals) }
}

export const allChains = CHAINS
