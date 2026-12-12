// An AdminOwner's admin key moved to another key, in two halves (issue #12): the current admin key in
// this browser signs the update, the holder of the new key signs the same update as the new key, and
// the core joins the halves into AdminOwner's update call (core admin::join_update). The new key's
// holder is the virtual board (ADMIN_NEW_KEY), a second admin key in this browser (new 12 words
// here), the phone (android/testtool's stand-in, issue #13: its animated answer read back as the app
// reads the phone's), or, with QEMU_NEW_KEY=<the new-key.json qemu_admin.py writes>, the firmware in
// QEMU. The board also moves the admin key to new words it makes itself (ADMIN_NEW_WORDS, level 6):
// both keys sign one update, and the board signs with its old key until the app finishes the move
// (ADMIN_FINISH) or abandons it (ADMIN_ABANDON); QEMU_MOVE=<the move.json qemu_admin.py writes>
// checks the firmware's answers too. The phone's case needs the stand-in built (it is skipped without):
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
import { type Address, type Hex, bytesToHex, concat, createPublicClient, createWalletClient, getAddress, http, keccak256, pad, toBytes, toHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BoardClient, CODE, boardMoving } from '../src/board/client'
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

/** ADMIN_NEW_WORDS on the board's screens: the operation's pages, the 12 new words (four a page),
 * three of them picked back, then "Sign it?" held once the key is made. Returns the pages' titles and
 * the words. */
async function newWordsOnBoard(t: DirectBoard): Promise<{ pages: string[]; words: string[] }> {
  await t.until('New admin words')
  const pages = [t.lines()[0]]
  while (!t.lines()[1].trim().startsWith('1.')) {
    await t.press('R')
    pages.push(t.lines()[0])
  }
  // the first page of the words
  pages.pop()
  const words: string[] = []
  while (t.title() === 'New words') {
    for (const l of t.lines().slice(1, 5)) words.push(l.trim().split(/\s+/)[1])
    await t.press('R')
  }
  expect([t.title(), words.length]).toEqual(['All written?', 12])
  await t.press('B')
  for (let i = 0; i < 3; i++) {
    const pos = Number(t.title().match(/^Word (\d+)\?/)![1])
    const at = t.lines().slice(1, 5).map((l) => l.slice(2)).indexOf(words[pos - 1])
    expect(at, `word ${pos} among the choices`).toBeGreaterThanOrEqual(0)
    await t.press('R'.repeat(at) + 'B')
  }
  await t.until('Sign it?', 60_000)
  pages.push(t.lines()[0])
  await t.press('B')
  return { pages, words }
}

/** Steps through a finish's or an abandonment's pages and holds both on the last. Returns their titles. */
async function yesOnBoard(t: DirectBoard, first: string): Promise<string[]> {
  await t.until(first)
  const seen = [t.lines()[0]]
  while (!/hold both: yes$/.test(t.lines().at(-1)!)) {
    await t.press('R')
    seen.push(t.lines()[0])
  }
  await t.press('B')
  return seen
}

/** A board set up through the client, its 12 words and its key as a core admin key. */
async function boardWithKey() {
  const t = new DirectBoard(new MemorySectors())
  const c = new BoardClient(t)
  await c.connect()
  const pending = c.setup(crypto.getRandomValues(new Uint8Array(32)))
  const words = await setupOnBoard(t)
  const id = await pending
  await t.until('Owner address')
  await t.press('RR')
  const k = wasm.AdminKey.from_seed(wasm.phrase_12_to_seed(words.join(' ')))
  const info = await readAdminKey(k.info())
  expect(info.key.toLowerCase()).toBe(id.key.toLowerCase())
  return { t, c, id, key: { k, key: info.key.toLowerCase() as Hex, owner: getAddress(info.owner) } }
}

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
    expect([st.protocol, st.adopted, st.owner]).toEqual([6, { owner: browser.owner, number: 1 }, id.owner])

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
    // exact words: the refusal to make the admin key its own replacement
    expect(() => browser.k.sign(wasm.admin_request_as_new_key(hexBytes(browser.owner), 1, true))).toThrow(/already is this owner's admin key/)
    const half = fresh.k.sign(wasm.admin_request_as_new_key(hexBytes(browser.owner), 1, true))
    const next = fresh.k.sign(await cbor(browser.owner, 2, setOp(1, NEXT_KEY)))
    const update = await join(browser, fresh.key, true, half)
    // the device rules, as a phone or board applies them: an empty log, then one owner
    const own = hexBytes(fresh.key)
    const req = wasm.admin_request_as_new_key(hexBytes(browser.owner), 1, true)
    expect(() => wasm.admin_device_serves(own, new Uint8Array(), 0, new Uint8Array(), req)).not.toThrow()
    // exact words: the refusal of a request for another owner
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
    // exact words: the refusal to make the admin key its own replacement
    expect(() => phone(seed, 'sign', own)).toThrow(/already is this owner's admin key/)

    // the owner's next number: a slot's key, signed by the phone's words, read back as before
    const next = phoneAnswer(phone(seed, 'sign', await requestText(browser.owner, 2, setOp(1, NEXT_KEY))))
    const nr = JSON.parse(next.result())
    expect([getAddress(nr.owner), nr.number, nr.signer.key, nr.signature.valid]).toEqual([browser.owner, '2', key, true])

    const update = await join(browser, key, true, half)
    moves.push({ name: 'phone', browser, newKey: key, reset: true, update, next: JSON.parse(next.call()).call })
  }, 120_000)

  it('the virtual board moves the admin key to new words it makes (ADMIN_NEW_WORDS), and finishes the move once told', async () => {
    const { t, c, id, key: old } = await boardWithKey()
    const owner = id.owner as Hex
    const request = await cbor(owner, 1, { kind: 'new-words', reset: false })

    // declined on its first page: nothing pending, number 1 stays free
    const declined = c.adminNewWords(request, crypto.getRandomValues(new Uint8Array(32)))
    await t.until('New admin words')
    await t.press('L')
    await expect(declined).rejects.toMatchObject({ code: CODE.REJECTED })
    await t.press('R')
    expect((await c.status()).moving).toBeNull()

    // the move: the update to the new words' key, signed by the board's key and by the new words
    const p = c.adminNewWords(request, crypto.getRandomValues(new Uint8Array(32)))
    const { pages, words } = await newWordsOnBoard(t)
    expect(pages).toEqual(['New admin words [1/3]', 'Slots stay [2/3]', 'New words [3/3]', 'Sign it?'])
    const moved = await p
    const read = JSON.parse(adminWasm.describeAnswer(moved))
    expect([read.owner.toLowerCase(), read.number, read.op.kind, read.op.reset, read.signature.valid, read.newKeySignature.valid, read.signerIsNewKey]).toEqual([owner.toLowerCase(), '1', 'update', false, true, true, false])
    expect(read.signer.key.toLowerCase()).toBe(old.key)
    const newKey = read.op.key.toLowerCase() as Hex
    // the words the board showed are the new key's
    const fresh = await readAdminKey(wasm.AdminKey.from_seed(wasm.phrase_12_to_seed(words.join(' '))).info())
    expect(fresh.key.toLowerCase()).toBe(newKey)
    await t.until(/Signed|Winterlock/)
    if (t.title() === 'Signed') await t.press('R')

    // pending: STATUS says so; every other request is refused with the app's hint
    expect((await c.status()).moving).toEqual({ number: 1, key: newKey, reset: false })
    const refused = await c.adminSign(await cbor(owner, 2, setOp(1, NEXT_KEY))).catch((e) => e)
    expect(boardMoving(refused)).toBe(true)
    // exact words: the board's refusal while a move is pending
    expect(String(refused.message)).toMatch(/Move your admin key/)
    await t.until('Refused')
    await t.press('R')

    // the same request again: the same bytes, no new words
    const again = c.adminNewWords(request, crypto.getRandomValues(new Uint8Array(32)))
    await t.until('New admin words')
    while (!/hold both: sign$/.test(t.lines().at(-1)!)) {
      expect(t.title()).not.toBe('New words')
      await t.press('R')
    }
    await t.press('B')
    expect(bytesToHex(await again)).toBe(bytesToHex(moved))
    await t.until(/Signed|Winterlock/)
    if (t.title() === 'Signed') await t.press('R')

    // a finish to another key isn't this move's
    await expect(c.adminFinish(1, old.key)).rejects.toMatchObject({ code: CODE.REFUSED, text: 'this device has no such move to new words' })
    await t.until('Refused')
    await t.press('R')

    // a restart while pending: still pending, unlocks with the same PIN into the old key
    await t.restart()
    expect((await c.status()).moving).toEqual({ number: 1, key: newKey, reset: false })
    await unlockOnBoard(t)

    // the finish: STATUS then names the new key, the move is no longer pending
    const f = c.adminFinish(1, newKey)
    expect(await yesOnBoard(t, 'Finish the move')).toEqual(['Finish the move [1/2]', 'Old words stop [2/2]'])
    const st = await f
    expect([st.moving, st.key?.toLowerCase(), st.adopted]).toEqual([null, newKey, { owner: getAddress(owner), number: 1 }])
    await t.until('Moved')
    await t.press('R')
    // done: at once again, with STATUS
    expect((await c.adminFinish(1, newKey)).key?.toLowerCase()).toBe(newKey)

    // the owner's next number, signed by the new words' key
    const pn = c.adminSign(await cbor(owner, 2, setOp(1, NEXT_KEY)))
    await confirmOnBoard(t)
    const next = await pn
    expect(JSON.parse(adminWasm.describeAnswer(next)).signer.key.toLowerCase()).toBe(newKey)
    await t.until('Signed')
    await t.press('R')
    await c.close()

    moves.push({ name: 'virtual board, its own new words', browser: old, newKey, reset: false, update: nextCall(moved), next: nextCall(next) })
  }, 300_000)

  it('the virtual board abandons its move to new words once told: it keeps its key, and the number stays used', async () => {
    const { t, c, id, key: old } = await boardWithKey()
    const owner = id.owner as Hex
    const p = c.adminNewWords(await cbor(owner, 1, { kind: 'new-words', reset: false }), crypto.getRandomValues(new Uint8Array(32)))
    await newWordsOnBoard(t)
    await p
    await t.until(/Signed|Winterlock/)
    if (t.title() === 'Signed') await t.press('R')
    expect((await c.status()).moving?.number).toBe(1)
    // an abandonment of another number isn't this move's
    await expect(c.adminAbandon(2)).rejects.toMatchObject({ code: CODE.REFUSED, text: 'this device has no such move to new words' })
    await t.until('Refused')
    await t.press('R')
    const a = c.adminAbandon(1)
    expect(await yesOnBoard(t, 'Abandon the move')).toEqual(['Abandon the move [1/1]'])
    const st = await a
    expect([st.moving, st.key?.toLowerCase()]).toEqual([null, old.key])
    await t.until('Abandoned')
    await t.press('R')
    // number 1 stays used; number 2 is signed by the old key
    await expect(c.adminSign(await cbor(owner, 1, setOp(1, NEXT_KEY)))).rejects.toMatchObject({ code: CODE.REFUSED })
    await t.until('Refused')
    await t.press('R')
    const pn = c.adminSign(await cbor(owner, 2, setOp(1, NEXT_KEY)))
    await confirmOnBoard(t)
    expect(JSON.parse(adminWasm.describeAnswer(await pn)).signer.key.toLowerCase()).toBe(old.key)
    await c.close()
  }, 300_000)

  it.skipIf(!process.env.QEMU_MOVE)('the firmware in QEMU moved to new words it made (QEMU_MOVE)', async () => {
    const q = JSON.parse(readFileSync(process.env.QEMU_MOVE!, 'utf8'))
    const read = JSON.parse(adminWasm.describeAnswer(hexBytes(`0x${q.move}`)))
    expect([read.owner.toLowerCase(), read.op.kind, read.op.key.toLowerCase(), read.signer.key.toLowerCase(), read.signature.valid, read.newKeySignature.valid]).toEqual([`0x${q.owner}`, 'update', `0x${q.newKey}`, `0x${q.oldKey}`, true, true])
    const fresh = await readAdminKey(wasm.AdminKey.from_seed(wasm.phrase_12_to_seed(q.words)).info())
    expect(fresh.key.toLowerCase()).toBe(`0x${q.newKey}`)
    expect(JSON.parse(adminWasm.describeAnswer(hexBytes(`0x${q.next}`))).signer.key.toLowerCase()).toBe(`0x${q.newKey}`)
  })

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
