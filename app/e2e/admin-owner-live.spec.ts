// AdminOwner live on Sepolia, driven by the app's own WebAssembly: the extension's half of the
// device side, checked against the deployed owner (code 0xE84a…1eA8, the proved bytes of the second version), with the
// phone played by android/testtool's `phone` example on a throwaway admin seed.
//
//   setup     the phone's setup code read back: the admin key, and the owner it gives
//   create    the owner, through the deterministic deployment proxy; its first admin key read back
//   device    the device key (leanSphincs-f) of a throwaway device seed
//   slot      a request that slot 1 holds the device key, the phone's animated answer collected,
//             checked, and its setSlot call sent; the slot read back
//   safe      a 1-of-1 Safe v1.4.1 of the owner, funded with a few wei
//   enrol     the device's tree for the Safe (4 high: 8 nonces), enrolled with the device key's
//             signature; the tree's word read back
//   transfer  nonces 0 and 1, each a wei back to the funder, by the tree's one-time keys
//   refused   a signature for another transaction, and a damaged one, refused (eth_call)
//   message   an app's message through the Safe's fallback handler, signed by the device key
//
// Each step runs once; a finished step is skipped on a re-run (state in E2E_DIR/admin-owner.json,
// mode 600: it holds the throwaway seeds). Needs E2E_DIR, WINTERLOCK_ENV_FILE (the funder and the
// RPC key, as live.spec.ts), the app's wasm (npm run wasm) and the phone:
//   cargo build --release -p winterlock-admin-tool --example phone

import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Address, type Hex, bytesToHex, concat, getAddress, hexToBytes, keccak256, parseAbi, toBytes } from 'viem'
import { contractSignature, encodeForCore, execCalldata, safeTx } from '../src/lib/safe'
import * as admin from '../src/wasm/admin.js'
import * as core from '../src/wasm/core.js'
import * as chain from './chain'
import { log, secrets } from './env'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const CHAIN = 11155111
const CHAIN_ID = BigInt(CHAIN)
const DEPLOYMENT_PROXY = '0x4e59b44847b379578588920cA78FbF26c0B4956C' as Address
const SLOT = 1
const HEIGHT = 4
const START = 0n
const SAFE_FUNDING = 1000n
/** Spending stops past this, from the funder */
const MAX_SPEND = 5n * 10n ** 15n
const MAGIC = '0x1626ba7e'

interface Tx {
  step: string
  hash: Hex
  gasUsed: string
}

interface State {
  done: string[]
  adminSeed: Hex
  deviceSeed: Hex
  salt: Hex
  safeSalt: string
  startBalance?: string
  adminKey?: { verifier: Hex; key: Hex }
  owner?: Address
  deviceKey?: Hex
  kept?: Hex
  setting?: number
  safe?: Address
  cache?: Hex
  root?: Hex
  uses: Hex
  signed?: { nonce: number; data: Hex }[]
  txs: Tx[]
}

const file = () => join(process.env.E2E_DIR!, 'admin-owner.json')
const rand = (n: number) => bytesToHex(crypto.getRandomValues(new Uint8Array(n)))

function load(): State {
  if (existsSync(file())) return JSON.parse(readFileSync(file(), 'utf8'))
  return { done: [], adminSeed: rand(16), deviceSeed: rand(32), salt: rand(32), safeSalt: BigInt(rand(8)).toString(), uses: '0x', txs: [] }
}

function save(s: State) {
  writeFileSync(file(), JSON.stringify(s, null, 1), { mode: 0o600 })
}

const b = (h: Hex) => hexToBytes(h)

/** The phone: `phone setup`, or `phone sign` with a request on stdin. ADMIN_SEED goes in the environment, not the arguments. */
function phone(s: State, what: 'setup' | 'sign', input = ''): string[] {
  const bin = join(root, 'target', 'release', 'examples', 'phone')
  if (!existsSync(bin)) throw new Error('build the phone first: cargo build --release -p winterlock-admin-tool --example phone')
  const out = execFileSync(bin, [what], { env: { PATH: process.env.PATH, ADMIN_SEED: s.adminSeed.slice(2) }, input })
  return out.toString().trim().split('\n')
}

async function sent(s: State, step: string, r: { hash: Hex; gasUsed: bigint }) {
  s.txs.push({ step, hash: r.hash, gasUsed: r.gasUsed.toString() })
  save(s)
  log(`${step}: ${r.hash} (${r.gasUsed} gas)`)
  const spent = BigInt(s.startBalance!) - (await chain.balance(chain.funder().address))
  if (spent > MAX_SPEND) throw new Error(`spent ${spent} wei, past the trial's limit`)
}

async function word(at: Address, key: Uint8Array | bigint): Promise<Uint8Array> {
  const slot = typeof key === 'bigint' ? key : BigInt(bytesToHex(key))
  return b((await chain.client().getStorageAt({ address: at, slot: `0x${slot.toString(16)}` as Hex })) ?? `0x${'00'.repeat(32)}`)
}

function deviceKey(s: State): core.StatelessKey {
  return core.StatelessKey.device_from_cache(b(s.deviceSeed), b(s.kept!), b(s.deviceKey!))
}

const SAFE_MESSAGES = parseAbi(['function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)'])

async function safeAccepts(safe: Address, hash: Hex, sig: Hex): Promise<string> {
  try {
    return await chain.client().readContract({ address: safe, abi: SAFE_MESSAGES, functionName: 'isValidSignature', args: [hash, sig] })
  } catch (e) {
    return `reverted: ${(e as Error).message.split('\n')[0]}`
  }
}

test.describe.serial('AdminOwner on Sepolia', () => {
  let s: State

  test.beforeAll(() => {
    test.skip(!process.env.E2E_DIR || !process.env.WINTERLOCK_ENV_FILE, 'needs E2E_DIR and WINTERLOCK_ENV_FILE')
    core.initSync({ module: readFileSync(join(here, '..', 'src', 'wasm', 'core_bg.wasm')) })
    admin.initSync({ module: readFileSync(join(here, '..', 'src', 'wasm', 'admin_bg.wasm')) })
    s = load()
    save(s)
  })

  async function step(name: string, body: () => Promise<void>) {
    if (s.done.includes(name)) {
      log(`${name}: done before`)
      return
    }
    await body()
    s.done.push(name)
    save(s)
  }

  test('setup', async () => {
    s.startBalance ??= (await chain.balance(chain.funder().address)).toString()
    await step('setup', async () => {
      const read = JSON.parse(admin.readAdminKey(phone(s, 'setup')[0]))
      expect(read.ownerMatches).toBe(true)
      const [code, verifierF] = [core.admin_contracts().slice(0, 20), core.admin_contracts().slice(20)]
      expect(getAddress(bytesToHex(code))).toBe('0xE84aFA7209adE375D34b3BC64c03158Cf3e71eA8')
      expect(read.verifier.toLowerCase()).toBe(bytesToHex(verifierF))
      // the app computes the same owner from the key alone
      expect(getAddress(bytesToHex(core.admin_owner_address(b(read.verifier), b(read.key))))).toBe(getAddress(read.owner))
      s.adminKey = { verifier: read.verifier, key: read.key }
      s.owner = getAddress(read.owner)
      log(`signer ${s.owner}`)
    })
  })

  test('create', async () => {
    await step('create', async () => {
      const c = chain.client()
      if (!(await c.getCode({ address: s.owner! }))) {
        const data = core.admin_create_owner_data(b(s.adminKey!.verifier), b(s.adminKey!.key))
        await sent(s, 'create', await chain.send(secrets().fund, DEPLOYMENT_PROXY, bytesToHex(data)))
      }
      expect((await c.getCode({ address: s.owner! }))?.length).toBeGreaterThan(2)
      const st = core.admin_state(await word(s.owner!, 0n), await word(s.owner!, 1n))!
      expect(bytesToHex(st.slice(0, 20))).toBe(s.adminKey!.verifier.toLowerCase())
      expect(bytesToHex(st.slice(20, 52))).toBe(s.adminKey!.key.toLowerCase())
      expect(new DataView(st.buffer, st.byteOffset + 52, 4).getUint32(0)).toBe(0)
    })
  })

  test('device', async () => {
    await step('device', async () => {
      const kb = core.KeyBuilder.device(b(s.deviceSeed))
      const t0 = Date.now()
      while (kb.done() < kb.total()) kb.step(64)
      const k = kb.finish()
      s.deviceKey = bytesToHex(k.public_key())
      s.kept = bytesToHex(k.kept_leaves())
      log(`device key ${s.deviceKey.slice(0, 18)}… in ${Date.now() - t0} ms`)
    })
  })

  test('slot', async () => {
    await step('slot', async () => {
      const verifierF = core.admin_contracts().slice(20)
      const before = core.admin_state(await word(s.owner!, 0n), await word(s.owner!, 1n))!
      const counter = new DataView(before.buffer, before.byteOffset + 52, 4).getUint32(0)
      const request = admin.makeRequest(s.owner!, String(counter + 1), 'set', SLOT, bytesToHex(verifierF), s.deviceKey!, false, '', '')
      const parts = phone(s, 'sign', request)
      const answer = new admin.Answer()
      let progress: { done: boolean } = { done: false }
      for (const p of parts) {
        progress = JSON.parse(answer.take(p))
        if (progress.done) break
      }
      expect(progress.done).toBe(true)
      const read = JSON.parse(answer.result())
      expect(read.signature.valid).toBe(true)
      expect(read.op).toMatchObject({ kind: 'set', slot: SLOT, key: s.deviceKey!.toLowerCase() })
      const call = JSON.parse(answer.call())
      // sent only where it applies: the owner's next number, signed by its admin key
      expect(call.number).toBe(String(counter + 1))
      expect(call.signer.key).toBe(s.adminKey!.key.toLowerCase())
      log(`answer in ${parts.length} parts; check code ${core.admin_check_code(b(s.owner!), SLOT, b(s.deviceKey!))}`)
      await sent(s, 'setSlot', await chain.send(secrets().fund, s.owner!, call.call))
      const slot = core.admin_slot_state(await word(s.owner!, BigInt(2 * SLOT)), await word(s.owner!, BigInt(2 * SLOT + 1)))!
      expect(bytesToHex(slot.slice(20, 52))).toBe(s.deviceKey!.toLowerCase())
      s.setting = new DataView(slot.buffer, slot.byteOffset + 52, 4).getUint32(0)
      expect(s.setting).toBe(counter + 1)
    })
  })

  test('safe', async () => {
    await step('safe', async () => {
      const r = await chain.createSafe(s.owner!, BigInt(s.safeSalt))
      s.safe = r.safe
      await sent(s, 'safe', r)
      await sent(s, 'fund', await chain.send(secrets().fund, r.safe, '0x', SAFE_FUNDING))
      expect(await chain.owners(r.safe)).toMatchObject({ owners: [s.owner], threshold: 1, nonce: 0 })
    })
  })

  test('enrol', async () => {
    await step('enrol', async () => {
      const tb = core.TreeBuilder.admin(b(s.deviceSeed), CHAIN_ID, b(s.owner!), b(s.safe!), SLOT, s.setting!, START, b(s.salt), HEIGHT)
      tb.step(tb.total())
      const cache = tb.finish()
      s.cache = bytesToHex(cache)
      s.root = bytesToHex(core.tree_root(cache))
      // the key's record of its signatures holds this one: the budget machine signs it
      const digest = core.admin_enroll_digest(CHAIN_ID, b(s.owner!), b(s.safe!), SLOT, s.setting!, b(s.root), HEIGHT, START)
      const call = deviceKey(s).admin_enroll_call(CHAIN_ID, b(s.owner!), b(s.safe!), SLOT, s.setting!, b(s.root), HEIGHT, START, digest)
      await sent(s, 'enroll', await chain.send(secrets().fund, s.owner!, bytesToHex(call)))
      const t = core.admin_tree_word(await word(s.owner!, core.admin_tree_storage_key(b(s.safe!), SLOT)))!
      const v = new DataView(t.buffer, t.byteOffset)
      expect(bytesToHex(t.slice(0, 24))).toBe(s.root)
      expect([v.getUint32(24), v.getBigUint64(28), v.getUint32(36)]).toEqual([s.setting, START, HEIGHT])
    })
  })

  test('transfer', async () => {
    for (const nonce of [0, 1]) {
      await step(`transfer ${nonce}`, async () => {
        const t = safeTx({ to: chain.funder().address, value: 1n, nonce: BigInt(nonce) })
        const enc = encodeForCore(t)
        const hash = core.safe_tx_hash(CHAIN_ID, b(s.safe!), enc)
        const pick = core.pick_use(CHAIN_ID, b(s.safe!), b(s.root!), START, HEIGHT, BigInt(nonce), hash, b(s.uses))
        // the durable log first: key index ‖ hash
        s.uses = concat([s.uses, bytesToHex(pick.slice(2, 10)), bytesToHex(hash)])
        save(s)
        const data = core.admin_sign_transaction(b(s.deviceSeed), CHAIN_ID, b(s.owner!), b(s.safe!), SLOT, s.setting!, START, b(s.salt), b(s.cache!), b(s.uses), enc)
        const use = core.admin_tree_signature_use(data, CHAIN_ID, b(s.owner!), b(s.safe!), SLOT, s.setting!, START, HEIGHT, b(s.root!))!
        expect(bytesToHex(use.slice(17))).toBe(bytesToHex(hash))
        s.signed = [...(s.signed ?? []), { nonce, data: bytesToHex(data) }]
        save(s)
        expect(await chain.ownerAccepts(s.owner!, bytesToHex(hash), bytesToHex(data))).toBe(MAGIC)
        await sent(s, `transfer ${nonce}`, await chain.send(secrets().fund, s.safe!, execCalldata(t, contractSignature(s.owner!, data))))
        expect((await chain.owners(s.safe!)).nonce).toBe(nonce + 1)
      })
    }
  })

  test('refused', async () => {
    const first = s.signed!.find((x) => x.nonce === 0)!
    // nonce 0's signature for a transaction at nonce 2
    const other = core.safe_tx_hash(CHAIN_ID, b(s.safe!), encodeForCore(safeTx({ to: chain.funder().address, value: 1n, nonce: 2n })))
    expect(await chain.ownerAccepts(s.owner!, bytesToHex(other), first.data)).toMatch(/^reverted/)
    // nonce 0's own hash, one byte of the one-time signature changed
    const t0 = safeTx({ to: chain.funder().address, value: 1n, nonce: 0n })
    const h0 = bytesToHex(core.safe_tx_hash(CHAIN_ID, b(s.safe!), encodeForCore(t0)))
    expect(await chain.ownerAccepts(s.owner!, h0, first.data)).toBe(MAGIC)
    const bad = b(first.data)
    bad[13 * 32 + 5] ^= 1
    expect(await chain.ownerAccepts(s.owner!, h0, bytesToHex(bad))).toMatch(/^reverted/)
  })

  test('message', async () => {
    const m = keccak256(toBytes('AdminOwner on Sepolia: an app message'))
    const digest = core.admin_message_digest(CHAIN_ID, b(s.owner!), b(s.safe!), SLOT, s.setting!, b(m))
    const data = deviceKey(s).admin_sign_message(CHAIN_ID, b(s.owner!), b(s.safe!), SLOT, s.setting!, b(m), digest)
    expect(await safeAccepts(s.safe!, m, contractSignature(s.owner!, data))).toBe(MAGIC)
    // the same signature under another slot, and for another message
    const moved = data.slice()
    moved[63] = 2
    expect(await safeAccepts(s.safe!, m, contractSignature(s.owner!, moved))).toMatch(/^reverted/)
    expect(await safeAccepts(s.safe!, keccak256(toBytes('another')), contractSignature(s.owner!, data))).toMatch(/^reverted/)
    const spent = BigInt(s.startBalance!) - (await chain.balance(chain.funder().address))
    log(`gas: ${s.txs.map((t) => `${t.step} ${t.gasUsed}`).join(', ')}; spent ${spent} wei`)
  })
})
