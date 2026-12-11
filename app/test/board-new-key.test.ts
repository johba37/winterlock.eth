// An AdminOwner's admin key moved to another key, in two halves (issue #12): the current admin key in
// this browser signs the update, the holder of the new key signs the same update as the new key, and
// the core joins the halves into AdminOwner's update call (core admin::join_update). The new key's
// holder is the virtual board (ADMIN_NEW_KEY), a second admin key in this browser (new 12 words
// here), the phone (android/testtool's stand-in, issue #13: its animated answer read back as the app
// reads the phone's), or, with QEMU_NEW_KEY=<the new-key.json qemu_admin.py writes>, the firmware in
// QEMU. The phone's case needs the stand-in built (it is skipped without):
//   cargo build --release -p winterlock-admin-tool --example phone
//
// With anvil (Foundry's; ~/.foundry/bin or the PATH), every case then goes to a local chain with
// AdminOwner's code and the leanSphincs-f key verifier at their pinned addresses: the owner made from
// the browser's key takes the update, its admin key is then the new one, the new key's next operation
// (a slot's key) is taken too, and the browser's key no longer is. Without anvil that part is skipped.
//
//   npx --no-install vitest run test/board-new-key.test.ts
//   QEMU_NEW_KEY=<OUT_DIR>/new-key.json npx --no-install vitest run test/board-new-key.test.ts

import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Address, type Hex, concat, createPublicClient, createWalletClient, getAddress, http, keccak256, pad, toBytes, toHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BoardClient, CODE } from '../src/board/client'
import { MemorySectors } from '../src/board/runner'
import { readAdminKey, requestCbor, requestText } from '../src/lib/admin'
import type { OpRecord } from '../src/lib/db'
import * as adminWasm from '../src/wasm/admin.js'
import { DirectBoard, confirmOnBoard, setupOnBoard, unlockOnBoard } from './board-helpers'
import { hexBytes, wasm } from './helpers'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

beforeAll(() => {
  adminWasm.initSync({ module: readFileSync(new URL('../src/wasm/admin_bg.wasm', import.meta.url)) })
})

const VERIFIER_F = () => getAddress(adminWasm.verifierF())

/** A browser's admin key: the core's, from a 12-word phrase's 16-byte seed. */
async function browserKey(seedByte: number) {
  const k = wasm.AdminKey.from_seed(new Uint8Array(16).fill(seedByte))
  const info = await readAdminKey(k.info())
  return { k, key: info.key.toLowerCase() as Hex, owner: getAddress(info.owner) }
}

const cbor = async (owner: Hex, number: number, op: OpRecord['op']) => requestCbor(await requestText(owner, number, op))
const setOp = (slot: number, key: Hex): OpRecord['op'] => ({ kind: 'set', slot, was: null, key: { verifier: VERIFIER_F(), key } })
const updateTo = (key: Hex, reset: boolean): OpRecord['op'] => ({ kind: 'update', key: { verifier: VERIFIER_F(), key }, reset })
const NEXT_KEY = `0x${'44'.repeat(32)}` as Hex

/** One move of an owner's admin key, ready for a chain: the browser's key (the owner's first admin
 * key), the joined update's call, and the new key's next operation's call (slot 1 gets NEXT_KEY). */
interface Move {
  name: string
  browser: Awaited<ReturnType<typeof browserKey>>
  newKey: Hex
  reset: boolean
  update: Hex
  next: Hex
}

/** The current admin key's half for the update to `newKey`, joined with the new key's: the core's
 * join in core-wasm (what the app keeps and sends), checked against the admin tool's. */
async function join(browser: Move['browser'], newKey: Hex, reset: boolean, half: Uint8Array) {
  const current = browser.k.sign(await cbor(browser.owner, 1, updateTo(newKey, reset)))
  const u = wasm.admin_join_update(current, half)
  expect([getAddress(toHex(u.owner)), u.number, toHex(u.key), u.reset, toHex(u.signer.slice(20))]).toEqual([browser.owner, 1, newKey, reset, browser.key])
  const j = JSON.parse(adminWasm.joinUpdate(current, half))
  expect([j.number, j.call, j.answer]).toEqual(['1', toHex(u.call), toHex(u.answer)])
  // the joined answer reads as an update with both signatures
  const read = JSON.parse(adminWasm.describeAnswer(u.answer))
  expect([read.signature.valid, read.newKeySignature.valid, read.signerIsNewKey]).toEqual([true, true, false])
  // the halves the other way round, or the board's alone, don't join
  expect(() => wasm.admin_join_update(half, current)).toThrow()
  expect(JSON.parse(adminWasm.describeAnswer(half)).signerIsNewKey).toBe(true)
  return toHex(u.call)
}

const nextCall = (answer: Uint8Array): Hex => JSON.parse(adminWasm.answerCall(answer)).call

// The phone: android/testtool's `phone` example, with a throwaway seed in its environment (as e2e/admin.ts)
const PHONE = resolve(repo, 'target/release/examples/phone')
const phone = (seed: string, what: 'setup' | 'sign', input = '') =>
  execFileSync(PHONE, [what], { env: { PATH: process.env.PATH, ADMIN_SEED: seed }, input, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim().split('\n')
/** The phone's animated answer, read back whole from its codes, as the app reads a phone's (AnswerReader). */
function phoneAnswer(parts: string[]): adminWasm.Answer {
  const a = new adminWasm.Answer()
  expect(parts.some((p) => JSON.parse(a.take(p)).done)).toBe(true)
  return a
}

const moves: Move[] = []

describe('an admin key moved to another key: two halves joined', () => {
  it('the virtual board becomes the owner’s admin key (ADMIN_NEW_KEY), and serves that owner only', async () => {
    const store = new MemorySectors()
    const t = new DirectBoard(store)
    const c = new BoardClient(t)
    await c.connect()
    const pending = c.setup(crypto.getRandomValues(new Uint8Array(32)))
    await setupOnBoard(t)
    const id = await pending
    await t.until('Owner address')
    await t.press('RR')
    const browser = await browserKey(0x31)

    // the board's half: the pages, then the update signed by its key alone
    const request = wasm.admin_request_as_new_key(hexBytes(browser.owner), 1, false)
    const p = c.adminNewKey(request)
    await t.until('New admin key')
    const seen = [t.lines()[0]]
    while (!/hold both: sign$/.test(t.lines().at(-1)!)) {
      await t.press('R')
      seen.push(t.lines()[0])
    }
    expect(seen).toEqual(['New admin key [1/4]', 'This board [2/4]', 'Slots stay [3/4]', 'Sign it? [4/4]'])
    await t.press('B')
    const half = await p
    await t.until('Signed')
    await t.press('R')
    // through ADMIN_SIGN the same ask doesn't parse (error 2, bad payload)
    await expect(c.adminSign(request)).rejects.toMatchObject({ code: 2 })

    // STATUS: the adoption, with its number; the owner field stays the key's
    const st = await c.status()
    expect([st.protocol, st.adopted, st.owner]).toEqual([5, { owner: browser.owner, number: 1 }, id.owner])

    // the owner's next number, signed by the board's key as that owner's admin key
    const pn = c.adminSign(await cbor(browser.owner, 2, setOp(1, NEXT_KEY)))
    await confirmOnBoard(t)
    const next = await pn
    await t.until('Signed')
    await t.press('R')

    // a restart: it unlocks as before, still serves that owner, refuses the one its key makes
    await t.restart()
    expect((await c.status()).adopted).toEqual({ owner: browser.owner, number: 1 })
    await unlockOnBoard(t)
    await expect(c.adminSign(await cbor(id.owner, 1, setOp(1, NEXT_KEY)))).rejects.toMatchObject({ code: CODE.REFUSED, text: 'this request is for another owner' })
    await t.until('Refused')
    await t.press('R')
    await c.close()

    const update = await join(browser, id.key.toLowerCase() as Hex, false, half)
    moves.push({ name: 'virtual board', browser, newKey: id.key.toLowerCase() as Hex, reset: false, update, next: nextCall(next) })
  }, 300_000)

  it('a second admin key in this browser (new 12 words) answers as the new key through the same core function', async () => {
    const browser = await browserKey(0x32)
    const fresh = await browserKey(0x33)
    // the core refuses it for the owner the key already is the admin key of
    expect(() => browser.k.sign(wasm.admin_request_as_new_key(hexBytes(browser.owner), 1, true))).toThrow(/already is this owner's admin key/)
    const half = fresh.k.sign(wasm.admin_request_as_new_key(hexBytes(browser.owner), 1, true))
    const next = fresh.k.sign(await cbor(browser.owner, 2, setOp(1, NEXT_KEY)))
    const update = await join(browser, fresh.key, true, half)
    // the device rules, as a phone or board applies them: an empty log, then one owner
    const own = hexBytes(fresh.key)
    const req = wasm.admin_request_as_new_key(hexBytes(browser.owner), 1, true)
    expect(() => wasm.admin_device_serves(own, new Uint8Array(), 0, new Uint8Array(), req)).not.toThrow()
    expect(() => wasm.admin_device_serves(own, new Uint8Array(), 0, new Uint8Array(40), req)).toThrow(/signed for its own owner/)
    const forItsOwn = await cbor(fresh.owner, 1, setOp(1, NEXT_KEY))
    expect(() => wasm.admin_device_serves(own, hexBytes(browser.owner), 1, new Uint8Array(), forItsOwn)).toThrow(/another owner/)
    moves.push({ name: 'second browser key', browser, newKey: fresh.key, reset: true, update, next: nextCall(next) })
  }, 120_000)

  it.skipIf(!existsSync(PHONE))('the phone (android/testtool’s stand-in) answers as the new key through its animated code, then signs as the owner’s admin key', async () => {
    const browser = await browserKey(0x34)
    const seed = '35'.repeat(16)
    const me = JSON.parse(adminWasm.readAdminKey(phone(seed, 'setup')[0]))
    expect(me.ownerMatches).toBe(true)
    const key = me.key.toLowerCase() as Hex

    // the phone's half: the update to its own key, signed by it alone
    const request = adminWasm.makeRequest(browser.owner, '1', 'as-new-key', 0, '', '', true, '', '')
    const parts = phone(seed, 'sign', request)
    expect(parts.length).toBeGreaterThan(1)
    const answer = phoneAnswer(parts)
    const read = JSON.parse(answer.result())
    expect([getAddress(read.owner), read.number, read.op.kind, read.op.key, read.op.reset]).toEqual([browser.owner, '1', 'update', key, true])
    expect([read.signer.key, read.signer.isFirstAdminKey, read.signature.valid, read.signerIsNewKey]).toEqual([key, false, true, true])
    const half = answer.bytes()

    // for the owner its words make, it refuses: they already are its admin key
    const own = adminWasm.makeRequest(me.owner, '1', 'as-new-key', 0, '', '', false, '', '')
    expect(() => phone(seed, 'sign', own)).toThrow(/already is this owner's admin key/)

    // the owner's next number: a slot's key, signed by the phone's words, read back as before
    const next = phoneAnswer(phone(seed, 'sign', await requestText(browser.owner, 2, setOp(1, NEXT_KEY))))
    const nr = JSON.parse(next.result())
    expect([getAddress(nr.owner), nr.number, nr.signer.key, nr.signature.valid]).toEqual([browser.owner, '2', key, true])

    const update = await join(browser, key, true, half)
    moves.push({ name: 'phone', browser, newKey: key, reset: true, update, next: JSON.parse(next.call()).call })
  }, 120_000)

  it.skipIf(!process.env.QEMU_NEW_KEY)('the firmware in QEMU as the new key (QEMU_NEW_KEY)', async () => {
    const q = JSON.parse(readFileSync(process.env.QEMU_NEW_KEY!, 'utf8'))
    // qemu_admin.py's current admin key is the vectors' words' (admin.json): entropy 0x7f x 16
    const browser = await browserKey(0x7f)
    expect(browser.owner.toLowerCase()).toBe(`0x${q.owner}`)
    const update = await join(browser, `0x${q.boardKey}`, false, hexBytes(`0x${q.half}`))
    expect(q.nextKey).toBe(NEXT_KEY.slice(2))
    moves.push({ name: 'QEMU', browser, newKey: `0x${q.boardKey}`, reset: false, update, next: nextCall(hexBytes(`0x${q.next}`)) })
  }, 120_000)
})

// --- AdminOwner on a local chain ---

function anvilPath(): string | null {
  const p = resolve(homedir(), '.foundry/bin/anvil')
  const bin = existsSync(p) ? p : 'anvil'
  return spawnSync(bin, ['--version'], { encoding: 'utf8' }).status === 0 ? bin : null
}
const ANVIL = anvilPath()
// anvil's first default account: a public test key, local chains only
const ANVIL_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const DEPLOYER: Address = '0x4e59b44847b379578588920cA78FbF26c0B4956C'

function freePort(): Promise<number> {
  return new Promise((ok) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as any).port
      s.close(() => ok(port))
    })
  })
}

describe.skipIf(!ANVIL)('AdminOwner on a local chain takes each joined update (anvil)', () => {
  let proc: ChildProcess | undefined
  let url = ''
  const client = () => createPublicClient({ transport: http(url) })
  const wallet = () =>
    createWalletClient({
      account: privateKeyToAccount(ANVIL_KEY),
      transport: http(url),
      chain: { id: 31337, name: 'anvil', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [url] } } },
    })
  /** Sends `data` to `to`; whether it was included without a revert. */
  const send = async (to: Address, data: Hex) => {
    try {
      const hash = await wallet().sendTransaction({ to, data, gas: 3_000_000n })
      return (await client().waitForTransactionReceipt({ hash })).status === 'success'
    } catch {
      return false
    }
  }
  const words = async (owner: Address, from: number, n: number) =>
    Promise.all(Array.from({ length: n }, async (_, i) => hexBytes((await client().getStorageAt({ address: owner, slot: toHex(from + i, { size: 32 }) })) ?? pad('0x00'))))

  beforeAll(async () => {
    const port = await freePort()
    url = `http://127.0.0.1:${port}`
    // Osaka, mainnet's rules, as the app's local runs (e2e/local.ts)
    proc = spawn(ANVIL!, ['--port', String(port), '--hardfork', 'osaka', '--silent'], { stdio: 'ignore' })
    for (let i = 0; ; i++) {
      try {
        await client().getChainId()
        break
      } catch {
        if (i > 100) throw new Error('anvil didn’t start')
        await new Promise((r) => setTimeout(r, 100))
      }
    }
    // the leanSphincs-f key verifier at its pinned address, from its pinned creation code, through the
    // deterministic deployment proxy; AdminOwner's runtime bytes (the proof's) at its address
    const pinned = JSON.parse(readFileSync(resolve(repo, 'signer/winterlock_signer/contracts.json'), 'utf8'))
    const salt = keccak256(toBytes('Winterlock.leansphincs-f-verifier.v1'))
    expect(await send(DEPLOYER, concat([salt, pinned.LeanSphincsFVerifier.creation_code as Hex]))).toBe(true)
    expect(await client().getCode({ address: VERIFIER_F() })).toMatch(/^0x6/)
    const contracts = wasm.admin_contracts()
    const ownerCode = getAddress(toHex(contracts.slice(0, 20)))
    expect(getAddress(toHex(contracts.slice(20)))).toBe(VERIFIER_F())
    const runtime = `0x${readFileSync(resolve(repo, 'formal/owner-evm/AdminOwner.runtime.hex'), 'utf8').trim()}` as Hex
    await client().request({ method: 'anvil_setCode' as any, params: [ownerCode, runtime] as any })
  }, 120_000)

  afterAll(() => proc?.kill())

  it('creates each owner from the browser’s key, applies the update, then the new key’s next operation', async () => {
    expect(moves.length).toBeGreaterThanOrEqual(2)
    for (const m of moves) {
      const vf = hexBytes(VERIFIER_F())
      const owner = getAddress(toHex(wasm.admin_owner_address(vf, hexBytes(m.browser.key))))
      expect(owner, m.name).toBe(m.browser.owner)
      expect(await send(DEPLOYER, toHex(wasm.admin_create_owner_data(vf, hexBytes(m.browser.key)))), m.name).toBe(true)
      const state = async () => {
        const [w0, w1] = await words(owner, 0, 2)
        const s = wasm.admin_state(w0, w1)!
        return { key: toHex(s.slice(20, 52)), count: new DataView(s.slice(52).buffer).getUint32(0) }
      }
      expect(await state(), m.name).toEqual({ key: m.browser.key, count: 0 })
      // the joined update: the admin key is now the new key's
      expect(await send(owner, m.update), `${m.name}: update`).toBe(true)
      expect(await state(), m.name).toEqual({ key: m.newKey, count: 1 })
      // the same call again: its number is used
      expect(await send(owner, m.update), `${m.name}: update again`).toBe(false)
      // the new key's next operation as the admin key: slot 1 gets a key
      expect(await send(owner, m.next), `${m.name}: setSlot`).toBe(true)
      expect(await state(), m.name).toEqual({ key: m.newKey, count: 2 })
      const [s1, k1] = await words(owner, 2, 2)
      expect(toHex(wasm.admin_slot_state(s1, k1)!.slice(20, 52)), m.name).toBe(NEXT_KEY)
      // the browser's key no longer is the admin key: its operation 3 fails
      const old = m.browser.k.sign(await cbor(owner, 3, setOp(2, NEXT_KEY)))
      expect(await send(owner, nextCall(old)), `${m.name}: the old key`).toBe(false)
      console.log(`${m.name}: owner ${owner}: update by the browser's key and the new key's, then setSlot by the new key: applied; the old key refused`)
    }
  }, 300_000)
})
