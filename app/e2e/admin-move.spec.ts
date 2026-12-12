// The admin key moved from the browser to an offline device (#14), on a local fork of Sepolia with
// the relayer's build running against it, and the virtual board (the board's own code in the page):
//   - a member starts with the admin key in the browser (12 new words), and joins a 1-of-1 Safe
//   - the admin key moves to the board, set up with 12 new words: the board signs the update as the
//     new key, the browser's admin key signs it as the current one, the relayer sends it, and the
//     browser deletes its words; its own key stays in its slot and still signs
//   - the same board (its flash carried to a second browser) sets up that browser for the moved
//     owner: the owner's first admin key comes from the relayer; the board signs the pairing, and
//     the second browser joins the Safe and sends from it
//   - the old words' signature on the next operation is refused on chain
//   - from the browser to the phone (its stand-in), then on from the phone to new words the phone
//     makes: one request, the phone (keeping its log) signs with both keys
//   - from the board to the phone: the phone signs as the new key, then the board, read and
//     checked as the one that holds the admin key, signs as the current one
//   - from the phone to a board: the board signs as the new key; a reload goes on from its half,
//     kept with the move; then the phone signs as the current one
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL, anvil, the relayer's build and the development build (the virtual
// board).

import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as joinPath } from 'node:path'
import { type Browser, type Page, expect, test } from '@playwright/test'
import { type Address, type Hex, getAddress, hexToBytes, parseEther, toHex } from 'viem'
import * as admin from '../src/wasm/admin.js'
import * as core from '../src/wasm/core.js'
import { deviceRecord, havePhone, newAdminSeed, newWords, pairHere, paste, phone, phoneWithLog, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, shot, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'
import { VBoard } from './vboard'

const FORK = process.env.E2E_FORK_URL
const SEPOLIA = 11155111
/** A key in a `data-key`, whatever its case. */
const sameKey = (k: string) => new RegExp(`^${k}$`, 'i')
const snap = async (p: Page, name: string) => {
  if (process.env.E2E_DIR) await shot(p, `${process.env.E2E_DIR}/shots`, `move-${name}`)
}

test.describe('AdminOwner: the admin key moved to the board', () => {
  const chain = new LocalChain()
  const relayer = new TestRelayer()

  test.beforeAll(async () => {
    test.skip(!FORK || !haveRelayerBuild() || !!process.env.E2E_PREVIEW, 'needs E2E_FORK_URL, the relayer’s build and the development build')
    await chain.fork(FORK!)
    // more setups than the relayer pays for in a day by default (20): one or two in each test
    await relayer.start(chain, { RELAYER_SETUPS_PER_DAY: '100' })
    core.initSync({ module: readFileSync(new URL('../src/wasm/core_bg.wasm', import.meta.url)) })
    admin.initSync({ module: readFileSync(new URL('../src/wasm/admin_bg.wasm', import.meta.url)) })
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  async function browserFor(browser: Browser, baseURL: string, svc: FakeService): Promise<Page> {
    const p = await (await browser.newContext()).newPage()
    await svc.install(p)
    await useLocalRpc(p, baseURL, chain.url)
    await useRelayer(p, baseURL, relayer.url)
    return p
  }

  /** Joins `safe`, and waits until the relayer counts the setup as included. */
  async function join(p: Page, baseURL: string, safe: Address) {
    await p.goto(`${baseURL}/#/join/${safe}`)
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(p, 'join-ask').click()
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    const id = await p.evaluate(
      (k) =>
        new Promise<string>((res) => {
          const r = indexedDB.open('winterlock')
          r.onsuccess = () => {
            const g = r.result.transaction('settings', 'readonly').objectStore('settings').get(k)
            g.onsuccess = () => res(g.result.value.id)
          }
        }),
      `adminSetup:${SEPOLIA}:${safe.toLowerCase()}`,
    )
    await expect.poll(async () => (await relayer.get(`/setup/${id}`)).status, { timeout: 60_000 }).toBe('included')
  }

  /** The owner's admin key and counter, from its storage words (word 0: verifier and counter, word 1: key). */
  async function adminOf(owner: Address): Promise<{ key: Hex; counter: number }> {
    const w = async (n: number) => (await chain.client().getStorageAt({ address: owner, slot: toHex(n, { size: 32 }) }))!
    return { key: (await w(1)).toLowerCase() as Hex, counter: Number(BigInt(await w(0)) & 0xffffffn) }
  }

  /** The virtual board's flash, as one browser profile keeps it (board/flash-store.ts). */
  const readFlash = (p: Page) =>
    p.evaluate(
      () =>
        new Promise<[number, number[]][]>((res) => {
          const r = indexedDB.open('winterlock-board', 1)
          r.onupgradeneeded = () => r.result.createObjectStore('sectors')
          r.onsuccess = () => {
            const s = r.result.transaction('sectors', 'readonly').objectStore('sectors')
            const keys = s.getAllKeys()
            const values = s.getAll()
            values.onsuccess = () => res(keys.result.map((k, i) => [Number(k), Array.from(new Uint8Array(values.result[i] as ArrayBuffer))]))
          }
        }),
    )
  const writeFlash = (p: Page, sectors: [number, number[]][]) =>
    p.evaluate(
      (sectors) =>
        new Promise<void>((res) => {
          const r = indexedDB.open('winterlock-board', 1)
          r.onupgradeneeded = () => r.result.createObjectStore('sectors')
          r.onsuccess = () => {
            const t = r.result.transaction('sectors', 'readwrite')
            for (const [k, v] of sectors) t.objectStore('sectors').put(new Uint8Array(v).buffer, k)
            t.oncomplete = () => res()
          }
        }),
      sectors,
    )

  /** The virtual board's flash emptied, as an erased board's (before the board starts in the page). */
  const clearFlash = (p: Page) =>
    p.evaluate(
      () =>
        new Promise<void>((res) => {
          const r = indexedDB.open('winterlock-board', 1)
          r.onupgradeneeded = () => r.result.createObjectStore('sectors')
          r.onsuccess = () => {
            const t = r.result.transaction('sectors', 'readwrite')
            t.objectStore('sectors').clear()
            t.oncomplete = () => res()
          }
        }),
    )

  /** From the browser's admin key to the virtual board, set up with 12 new words, under operation
   * 2: the board's words. */
  async function moveToBoard(a: Page, baseURL: string, vb: VBoard): Promise<string[]> {
    await a.goto(`${baseURL}/#/owner`)
    await tid(a, 'go-move-admin').click()
    await expect(tid(a, 'move-why')).toBeVisible({ timeout: 60_000 })
    await tid(a, 'move-board').click()
    await tid(a, 'connect-virtual').click()
    await tid(a, 'board-setup').click()
    const words = await vb.setup()
    await vb.until('Owner address')
    await vb.press('R')
    await vb.until('Ready')
    await vb.press('R')
    await vb.until('Winterlock')
    await expect(tid(a, 'move-number')).toHaveAttribute('data-value', '2', { timeout: 60_000 })
    await tid(a, 'move-board-sign').click()
    await vb.confirm('New admin key')
    await vb.dismiss('Signed')
    await expect(tid(a, 'move-done')).toHaveAttribute('data-done', 'yes', { timeout: 300_000 })
    return words
  }

  test('browser to board; the board pairs a second browser; the old words are refused on chain', async ({ browser, baseURL }) => {
    test.setTimeout(900_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())

    // the member with the admin key in the browser, in a 1-of-1 Safe
    const a = await browserFor(browser, baseURL!, svc)
    const { owner } = await newWords(a, baseURL!)
    await pairHere(a, 1)
    const oldSeed = (await deviceRecord(a)).adminSeed as Hex
    const oldKey = (await deviceRecord(a)).firstAdmin.key.toLowerCase() as Hex
    const safe = await chain.createSafe([owner], 41n)
    await join(a, baseURL!, safe)
    expect(await adminOf(owner)).toEqual({ key: oldKey, counter: 1 })

    // the move: to the board, set up with 12 new words
    await a.goto(`${baseURL}/#/owner`)
    await tid(a, 'go-move-admin').click()
    await expect(tid(a, 'move-why')).toBeVisible({ timeout: 60_000 })
    await snap(a, '1-why')
    await tid(a, 'move-board').click()
    await tid(a, 'connect-virtual').click()
    await expect(tid(a, 'board-recover')).toHaveCount(0)
    await tid(a, 'board-setup').click()
    const vb = new VBoard(a)
    const boardWords = await vb.setup()
    expect(boardWords).toHaveLength(12)
    await vb.until('Owner address')
    await vb.press('R')
    await vb.until('Ready')
    await vb.press('R')
    await vb.until('Winterlock')
    await expect(tid(a, 'move-number')).toHaveAttribute('data-value', '2', { timeout: 60_000 })
    await snap(a, '2-sign')
    await tid(a, 'move-board-sign').click()
    const pages = await vb.confirm('New admin key')
    expect(pages).toEqual(['New admin key [1/4]', 'This board [2/4]', 'Slots stay [3/4]', 'Sign it? [4/4]'])
    await vb.dismiss('Signed')
    await expect(tid(a, 'move-done')).toHaveAttribute('data-done', 'yes', { timeout: 300_000 })
    // the admin key left a browser, not a board: nothing to erase
    await expect(tid(a, 'move-erase-board')).toHaveCount(0)
    await expect(tid(a, `apply-${SEPOLIA}`)).toHaveAttribute('data-status', 'applied')
    await snap(a, '3-done')

    // on chain: the board's key is the admin key; this browser's words are gone, its slot stays
    const now = await adminOf(owner)
    expect(now.counter).toBe(2)
    expect(now.key).not.toBe(oldKey)
    const rec = await deviceRecord(a)
    expect(rec).toMatchObject({ adminDevice: 'board', slot: 1, setting: 1 })
    expect(rec.adminSeed).toBeUndefined()
    await a.goto(`${baseURL}/#/owner`)
    await expect(tid(a, 'admin-in-browser')).toHaveCount(0)
    await expect(tid(a, 'home-slot')).toHaveAttribute('data-admin', 'board')
    await expect(tid(a, `chain-${SEPOLIA}-status`)).toHaveAttribute('data-status', 'active', { timeout: 60_000 })

    // the same board in a second browser: set up for the moved owner, the pairing signed on it
    const flash = await readFlash(a)
    await a.close()
    const b = await browserFor(browser, baseURL!, svc)
    await b.goto(`${baseURL}/#/`)
    await writeFlash(b, flash)
    await tid(b, 'go-setup').click()
    await tid(b, 'admin-board').click()
    await tid(b, 'connect-virtual').click()
    const vb2 = new VBoard(b)
    await vb2.unlock()
    await expect(tid(b, 'owner-read')).toBeVisible({ timeout: 60_000 })
    expect(getAddress((await tid(b, 'owner-address').getAttribute('data-value'))!)).toBe(owner)
    await expect(tid(b, 'owner-moved')).toHaveAttribute('data-number', '2')
    await snap(b, '4-second-browser')
    await tid(b, 'key-next').click()
    await expect(tid(b, 'board-sign')).toBeVisible({ timeout: 120_000 })
    await tid(b, 'board-sign').click()
    await vb2.confirm()
    await expect(tid(b, 'admin-home')).toBeVisible({ timeout: 60_000 })
    await vb2.dismiss('Signed')
    await expect(tid(b, 'home-slot')).toHaveAttribute('data-slot', '2')
    await expect(tid(b, 'home-slot')).toHaveAttribute('data-setting', '3')

    // it joins the Safe, and sends from it
    await join(b, baseURL!, safe)
    expect((await adminOf(owner)).counter).toBe(3)
    const before = await chain.client().getBalance({ address: BOB })
    await b.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await tid(b, 'new-transfer').click()
    await tid(b, 'to-input').fill(BOB)
    await tid(b, 'amount-input').fill('0.01')
    await tid(b, 'review').click()
    await tid(b, 'sign-send').click()
    await expect(tid(b, 'done')).toHaveAttribute('data-state', 'executed', { timeout: 300_000 })
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.01'))

    // the old words sign the next operation: AdminOwner refuses it
    const request = admin.makeRequest(owner, '4', 'set', 3, admin.verifierF(), toHex(new Uint8Array(32).fill(0x44)), false, '', '')
    const answer = core.AdminKey.from_seed(hexToBytes(oldSeed)).sign(admin.requestCbor(request))
    const { call } = JSON.parse(admin.answerCall(answer)) as { call: Hex }
    const refused = await chain
      .client()
      .call({ to: owner, data: call })
      .then(
        () => null,
        (e: Error) => e.message,
      )
    expect(refused, 'the old admin key’s operation applied').not.toBeNull()
    expect((await adminOf(owner)).counter).toBe(3)
  })

  test('browser to the phone’s admin app (its stand-in): QR codes both ways; then on to new words the phone makes', async ({ browser, baseURL }) => {
    test.skip(!havePhone(), 'needs the phone stand-in (cargo build --release -p winterlock-admin-tool --example phone)')
    test.setTimeout(600_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const a = await browserFor(browser, baseURL!, svc)
    const { owner } = await newWords(a, baseURL!)
    await pairHere(a, 1)
    const safe = await chain.createSafe([owner], 42n)
    await join(a, baseURL!, safe)

    // the phone's new words: its setup code, then its half as the new key
    const seed = newAdminSeed()
    const setupCode = phone(seed, 'setup')[0]
    const phoneKey = (JSON.parse(admin.readAdminKey(setupCode)).key as string).toLowerCase()
    await a.goto(`${baseURL}/#/admin-key/move`)
    await tid(a, 'move-phone').click()
    await paste(a, 'move-key-reader', setupCode)
    await expect(tid(a, 'move-request-qr')).toBeVisible({ timeout: 60_000 })
    const request = (await tid(a, 'move-request-qr').getAttribute('data-value'))!
    // the hand-in doesn't reach the relayer; a reload then goes on from the kept answer alone
    let refused = 0
    const handIn = `${relayer.url}/admin-operations`
    await a.route(handIn, (r) => (refused++, r.abort()))
    await paste(a, 'move-answer-reader', phone(seed, 'sign', request).join('\n'))
    await expect.poll(() => refused, { timeout: 120_000 }).toBeGreaterThan(0)
    await expect(tid(a, 'move-retry')).toBeVisible({ timeout: 60_000 })
    expect(await deviceRecord(a)).toMatchObject({ adminDevice: 'browser' })
    await a.unroute(handIn)
    await a.reload()
    await expect(tid(a, 'move-done')).toHaveAttribute('data-done', 'yes', { timeout: 300_000 })
    expect(await adminOf(owner)).toEqual({ key: phoneKey, counter: 2 })
    expect(await deviceRecord(a)).toMatchObject({ adminDevice: 'phone' })
    expect((await deviceRecord(a)).adminSeed).toBeUndefined()

    // a second move from here, the step recommended after the phone's data was cleared: new words
    // the phone makes, one request, both keys sign; the phone keeps its log
    await a.goto(`${baseURL}/#/owner`)
    await tid(a, 'go-move-admin').click({ timeout: 60_000 })
    await expect(tid(a, 'move-why')).toHaveAttribute('data-source', 'phone', { timeout: 60_000 })
    await tid(a, 'move-phone-words').click()
    await expect(tid(a, 'move-words')).toBeVisible({ timeout: 60_000 })
    const wordsRequest = (await tid(a, 'request-qr').getAttribute('data-value'))!
    const log = joinPath(mkdtempSync(joinPath(tmpdir(), 'phone-log-')), 'log')
    const newSeed = newAdminSeed()
    const newKey = (JSON.parse(admin.readAdminKey(phone(newSeed, 'setup')[0])).key as string).toLowerCase()
    // the phone signs for one owner: with its list emptied, the words' own, and it refuses the move
    expect(phoneWithLog(seed, log, ['sign'], wordsRequest, newSeed)).toMatchObject({ refused: expect.stringContaining('sign for one owner') })
    // so it relearns this owner, offered first on this path: the update that made its key the admin
    // key, under the number and with the reset the chain applied it with: the same request as then
    await expect(tid(a, 'relearn-first')).toBeVisible()
    await tid(a, 'relearn-phone').click()
    await expect(tid(a, 'relearn-phone-why')).toHaveAttribute('data-number', '2', { timeout: 60_000 })
    await expect(tid(a, 'relearn-phone-why')).toHaveAttribute('data-reset', 'no')
    const relearn = (await tid(a, 'relearn-request-qr').getAttribute('data-value'))!
    expect(relearn).toBe(request)
    // an answer to another request isn't taken
    await paste(a, 'relearn-answer-reader', phone(newAdminSeed(), 'sign', relearn).join('\n'))
    await expect(tid(a, 'error')).toBeVisible({ timeout: 60_000 })
    await expect(tid(a, 'relearn-done')).toHaveCount(0)
    const readopted = phoneWithLog(seed, log, ['sign'], relearn)
    if (!('parts' in readopted)) throw new Error(`the phone refused its own update again: ${readopted.refused}`)
    await paste(a, 'relearn-answer-reader', readopted.parts.join('\n'))
    // checked, and back to the operation: the same request
    await expect(tid(a, 'relearn-done')).toBeVisible({ timeout: 60_000 })
    await expect(tid(a, 'relearn-first')).toHaveCount(0)
    expect((await tid(a, 'request-qr').getAttribute('data-value'))!).toBe(wordsRequest)
    const r = phoneWithLog(seed, log, ['sign'], wordsRequest, newSeed)
    if (!('parts' in r)) throw new Error(`the phone refused: ${r.refused}`)
    await paste(a, 'answer-reader', r.parts.join('\n'))
    // not kept until the member says the new words are written down: after a reload the list holds
    // only the request, and the phone, asked again, shows the answer it gave (it forgot the words)
    await expect(tid(a, 'move-written-key')).toHaveAttribute('data-key', sameKey(newKey), { timeout: 60_000 })
    await a.reload()
    await expect(tid(a, 'move-phone-words')).toBeVisible({ timeout: 60_000 })
    await tid(a, 'move-phone-words').click()
    await expect(tid(a, 'move-words')).toBeVisible({ timeout: 60_000 })
    expect((await tid(a, 'request-qr').getAttribute('data-value'))!).toBe(wordsRequest)
    const twice = phoneWithLog(seed, log, ['sign'], wordsRequest, newAdminSeed())
    expect(twice).toEqual(r)
    const shown = phoneWithLog(seed, log, ['again', '3', owner])
    if (!('parts' in shown)) throw new Error(`the phone shows nothing under 3: ${shown.refused}`)
    await paste(a, 'answer-reader', shown.parts.join('\n'))
    await expect(tid(a, 'move-written-key')).toHaveAttribute('data-key', sameKey(newKey), { timeout: 60_000 })
    await expect(tid(a, 'move-hand-in')).toBeDisabled()
    expect(await adminOf(owner)).toEqual({ key: phoneKey, counter: 2 })
    const listed = await a.evaluate(
      () =>
        new Promise<any[]>((res) => {
          const r = indexedDB.open('winterlock')
          r.onsuccess = () => {
            const g = r.result.transaction('ops', 'readonly').objectStore('ops').getAll()
            g.onsuccess = () => res(g.result)
          }
        }),
    )
    expect(listed.find((o) => o.number === 3)).toMatchObject({ op: { kind: 'new-words' } })
    expect(listed.find((o) => o.number === 3)?.call).toBeUndefined()
    await tid(a, 'move-words-written').check()
    await tid(a, 'move-hand-in').click()
    await expect(tid(a, 'move-done')).toHaveAttribute('data-done', 'yes', { timeout: 300_000 })
    await expect(tid(a, 'move-new-key')).toHaveAttribute('data-key', sameKey(newKey))
    expect(await adminOf(owner)).toEqual({ key: newKey, counter: 3 })
    expect(await deviceRecord(a)).toMatchObject({ adminDevice: 'phone' })
    // the phone's log holds the move under number 3, one line for both keys: until the new words are
    // opened on it (or the move abandoned) the old words sign nothing else
    const logged = phoneWithLog(seed, log, ['signed'])
    expect('parts' in logged && logged.parts.filter((l) => l.split(' ')[1] === '3').length).toBe(1)
    expect(phoneWithLog(seed, log, ['sign'], request)).toMatchObject({ refused: expect.stringContaining('Until that move is finished') })
    phoneWithLog(newSeed, log, ['finish'])
    expect(phoneWithLog(seed, log, ['sign'], request)).toMatchObject({ refused: expect.stringContaining('moved to new words on this phone') })
  })
  test('the admin key on the board, to the phone (its stand-in): the phone as the new key, then the board as the admin key', async ({ browser, baseURL }) => {
    test.skip(!havePhone(), 'needs the phone stand-in (cargo build --release -p winterlock-admin-tool --example phone)')
    test.setTimeout(600_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const a = await browserFor(browser, baseURL!, svc)
    const vb = new VBoard(a)

    // set up with the board as the admin device, paired as slot 1, in a 1-of-1 Safe
    await a.goto(`${baseURL}/#/`)
    await tid(a, 'go-setup').click()
    await tid(a, 'admin-board').click()
    await tid(a, 'connect-virtual').click()
    await expect(tid(a, 'board-admin-state')).toHaveAttribute('data-state', 'blank')
    await tid(a, 'board-setup').click()
    await vb.setup()
    await expect(tid(a, 'owner-read')).toBeVisible({ timeout: 60_000 })
    const owner = getAddress((await tid(a, 'owner-address').getAttribute('data-value'))!)
    await vb.until('Owner address')
    await vb.press('R')
    await vb.until('Ready')
    await vb.press('R')
    await vb.until('Winterlock')
    await tid(a, 'key-next').click()
    await expect(tid(a, 'board-sign')).toBeVisible({ timeout: 120_000 })
    await tid(a, 'board-sign').click()
    await vb.confirm()
    await expect(tid(a, 'admin-home')).toBeVisible({ timeout: 60_000 })
    await vb.dismiss('Signed')
    const boardKey = ((await deviceRecord(a)).firstAdmin.key as string).toLowerCase()
    const safe = await chain.createSafe([owner], 43n)
    await join(a, baseURL!, safe)
    expect(await adminOf(owner)).toEqual({ key: boardKey, counter: 1 })

    // the move: the board can't make new words for itself, so the phone holds them
    await a.goto(`${baseURL}/#/owner`)
    await tid(a, 'go-move-admin').click({ timeout: 60_000 })
    await expect(tid(a, 'move-why')).toHaveAttribute('data-source', 'board', { timeout: 60_000 })
    await tid(a, 'move-phone').click()
    const seed = newAdminSeed()
    const setupCode = phone(seed, 'setup')[0]
    const phoneKey = (JSON.parse(admin.readAdminKey(setupCode)).key as string).toLowerCase()
    await paste(a, 'move-key-reader', setupCode)
    await expect(tid(a, 'move-request-qr')).toBeVisible({ timeout: 60_000 })
    const request = (await tid(a, 'move-request-qr').getAttribute('data-value'))!
    await paste(a, 'move-answer-reader', phone(seed, 'sign', request).join('\n'))
    // the board still connected is the one that holds the admin key: read, checked, then it signs
    await expect(tid(a, 'move-current')).toHaveAttribute('data-source', 'board', { timeout: 60_000 })
    await expect(tid(a, 'move-current')).toHaveAttribute('data-number', '2')
    await expect(tid(a, 'board-sign')).toBeVisible({ timeout: 60_000 })
    await tid(a, 'board-sign').click()
    const pages = await vb.confirm()
    expect(pages.some((t) => t.startsWith('New admin key'))).toBe(true)
    await expect(tid(a, 'move-done')).toHaveAttribute('data-done', 'yes', { timeout: 300_000 })
    await expect(tid(a, 'move-new-key')).toHaveAttribute('data-key', sameKey(phoneKey))
    expect(await adminOf(owner)).toEqual({ key: phoneKey, counter: 2 })
    // applied: the board that held the admin key is told to erase it
    // exact words: the old board still holds the old admin key until it is erased
    await expect(tid(a, 'move-erase-board')).toContainText('Your board still holds the old words’ key. Erase it from its menu')
    expect(await deviceRecord(a)).toMatchObject({ adminDevice: 'phone' })
  })

  test('the admin key on the board, to new words the board makes: the move applies, a reload, then the board finishes it', async ({ browser, baseURL }) => {
    test.setTimeout(900_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const a = await browserFor(browser, baseURL!, svc)
    const vb = new VBoard(a)

    // set up with the board as the admin device, paired as slot 1, in a 1-of-1 Safe
    await a.goto(`${baseURL}/#/`)
    await tid(a, 'go-setup').click()
    await tid(a, 'admin-board').click()
    await tid(a, 'connect-virtual').click()
    await expect(tid(a, 'board-admin-state')).toHaveAttribute('data-state', 'blank')
    await tid(a, 'board-setup').click()
    const oldWords = await vb.setup()
    await expect(tid(a, 'owner-read')).toBeVisible({ timeout: 60_000 })
    const owner = getAddress((await tid(a, 'owner-address').getAttribute('data-value'))!)
    await vb.until('Owner address')
    await vb.press('R')
    await vb.until('Ready')
    await vb.press('R')
    await vb.until('Winterlock')
    await tid(a, 'key-next').click()
    await expect(tid(a, 'board-sign')).toBeVisible({ timeout: 120_000 })
    await tid(a, 'board-sign').click()
    await vb.confirm()
    await expect(tid(a, 'admin-home')).toBeVisible({ timeout: 60_000 })
    await vb.dismiss('Signed')
    const boardKey = ((await deviceRecord(a)).firstAdmin.key as string).toLowerCase()
    const safe = await chain.createSafe([owner], 44n)
    await join(a, baseURL!, safe)
    expect(await adminOf(owner)).toEqual({ key: boardKey, counter: 1 })

    // the move: new words on the same board, which signs with both keys
    await a.goto(`${baseURL}/#/owner`)
    await tid(a, 'go-move-admin').click({ timeout: 60_000 })
    await expect(tid(a, 'move-why')).toHaveAttribute('data-source', 'board', { timeout: 60_000 })
    await snap(a, 'board-words-1-why')
    await tid(a, 'move-board-words').click()
    await expect(tid(a, 'move-words-board')).toBeVisible({ timeout: 60_000 })
    await expect(tid(a, 'board-sign')).toBeVisible()
    await snap(a, 'board-words-2-sign')
    await tid(a, 'board-sign').click()
    const newWords = await vb.newWords()
    expect(newWords).not.toEqual(oldWords)
    // the new words are the new key's backup
    const newKey = (JSON.parse(admin.readAdminKeyCbor(core.AdminKey.from_seed(core.phrase_12_to_seed(newWords.join(' '))).info())).key as string).toLowerCase()
    await expect(tid(a, 'move-done')).toHaveAttribute('data-done', 'yes', { timeout: 300_000 })
    await expect(tid(a, 'move-new-key')).toHaveAttribute('data-key', sameKey(newKey))
    expect(await adminOf(owner)).toEqual({ key: newKey, counter: 2 })
    // the board made the new words itself: nothing to erase; it finishes the move once a chain has it
    await expect(tid(a, 'move-erase-board')).toHaveCount(0)
    await expect(tid(a, 'move-finish')).toHaveAttribute('data-number', '2')
    await expect(tid(a, 'move-board-finish')).toBeVisible()
    await snap(a, 'board-words-3-finish')
    // pending on the board: home says so
    await vb.until(/Signed|Winterlock/)
    if ((await vb.title()) === 'Signed') await vb.press('R')
    expect((await vb.lines()).some((l) => /see app/.test(l))).toBe(true)

    // a reload before the finish: the board restarts locked, still moving; the move screen finds
    // the pending move on it, and the chain says finish
    await a.reload()
    await a.goto(`${baseURL}/#/owner`)
    await tid(a, 'go-move-admin').click({ timeout: 60_000 })
    await expect(tid(a, 'move-why')).toBeVisible({ timeout: 60_000 })
    await tid(a, 'move-board-words').click()
    await tid(a, 'connect-virtual').click()
    await vb.unlock()
    await expect(tid(a, 'move-finish')).toHaveAttribute('data-number', '2', { timeout: 60_000 })
    await tid(a, 'move-board-finish').click()
    expect(await vb.yes('Finish the move')).toEqual(['Finish the move [1/2]', 'Old words stop [2/2]'])
    await expect(tid(a, 'move-finished')).toHaveAttribute('data-key', sameKey(newKey), { timeout: 60_000 })
    await vb.dismiss('Moved')
    expect((await vb.lines()).some((l) => /see app/.test(l))).toBe(false)
    await snap(a, 'board-words-4-finished')
    expect(await deviceRecord(a)).toMatchObject({ adminDevice: 'board' })
  })

  test('the admin key on the phone (its stand-in), to a board: the board as the new key, a reload, then the phone as the admin key', async ({ browser, baseURL }) => {
    test.skip(!havePhone(), 'needs the phone stand-in (cargo build --release -p winterlock-admin-tool --example phone)')
    test.setTimeout(600_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const a = await browserFor(browser, baseURL!, svc)
    const { owner } = await newWords(a, baseURL!)
    await pairHere(a, 1)
    const safe = await chain.createSafe([owner], 44n)
    await join(a, baseURL!, safe)

    // first the admin key to the phone, from the browser
    const seed = newAdminSeed()
    const setupCode = phone(seed, 'setup')[0]
    const phoneKey = (JSON.parse(admin.readAdminKey(setupCode)).key as string).toLowerCase()
    await a.goto(`${baseURL}/#/admin-key/move`)
    await tid(a, 'move-phone').click()
    await paste(a, 'move-key-reader', setupCode)
    await expect(tid(a, 'move-request-qr')).toBeVisible({ timeout: 60_000 })
    const request = (await tid(a, 'move-request-qr').getAttribute('data-value'))!
    await paste(a, 'move-answer-reader', phone(seed, 'sign', request).join('\n'))
    await expect(tid(a, 'move-done')).toHaveAttribute('data-done', 'yes', { timeout: 300_000 })
    expect(await adminOf(owner)).toEqual({ key: phoneKey, counter: 2 })

    // then from the phone to a board set up with 12 new words: it signs as the new key first
    await a.goto(`${baseURL}/#/owner`)
    await tid(a, 'go-move-admin').click({ timeout: 60_000 })
    await expect(tid(a, 'move-why')).toHaveAttribute('data-source', 'phone', { timeout: 60_000 })
    await tid(a, 'move-board').click()
    await tid(a, 'connect-virtual').click()
    await tid(a, 'board-setup').click()
    const vb = new VBoard(a)
    await vb.setup()
    await vb.until('Owner address')
    await vb.press('R')
    await vb.until('Ready')
    await vb.press('R')
    await vb.until('Winterlock')
    await expect(tid(a, 'move-number')).toHaveAttribute('data-value', '3', { timeout: 60_000 })
    await tid(a, 'move-board-sign').click()
    await vb.confirm('New admin key')
    await vb.dismiss('Signed')
    await expect(tid(a, 'move-current')).toHaveAttribute('data-source', 'phone', { timeout: 60_000 })
    await expect(tid(a, 'move-current')).toHaveAttribute('data-number', '3')

    // a reload: the board's half is kept with the move, and the phone's turn comes back
    await a.reload()
    await expect(tid(a, 'move-current')).toHaveAttribute('data-source', 'phone', { timeout: 60_000 })
    await expect(tid(a, 'move-current')).toHaveAttribute('data-number', '3')
    const current = (await tid(a, 'request-qr').getAttribute('data-value', { timeout: 60_000 }))!
    await paste(a, 'answer-reader', phone(seed, 'sign', current).join('\n'))
    await expect(tid(a, 'move-done')).toHaveAttribute('data-done', 'yes', { timeout: 300_000 })
    const now = await adminOf(owner)
    expect(now.counter).toBe(3)
    expect(now.key).not.toBe(phoneKey)
    await expect(tid(a, 'move-new-key')).toHaveAttribute('data-key', sameKey(now.key))
    expect(await deviceRecord(a)).toMatchObject({ adminDevice: 'board' })
    // the record keeps no half once the move is answered
    const kept = await a.evaluate(
      () =>
        new Promise<any[]>((res) => {
          const r = indexedDB.open('winterlock')
          r.onsuccess = () => {
            const g = r.result.transaction('ops', 'readonly').objectStore('ops').getAll()
            g.onsuccess = () => res(g.result)
          }
        }),
    )
    expect(kept.find((o) => o.number === 3)).toMatchObject({ device: 'board' })
    expect(kept.find((o) => o.number === 3)?.half).toBeUndefined()
  })

  test('the admin key on the phone (its stand-in), to a board that is then gone: the move given up drops the board’s half, and a reload starts afresh', async ({ browser, baseURL }) => {
    test.skip(!havePhone(), 'needs the phone stand-in (cargo build --release -p winterlock-admin-tool --example phone)')
    test.setTimeout(600_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const a = await browserFor(browser, baseURL!, svc)
    const { owner } = await newWords(a, baseURL!)
    await pairHere(a, 1)
    const safe = await chain.createSafe([owner], 45n)
    await join(a, baseURL!, safe)
    const seed = newAdminSeed()
    const setupCode = phone(seed, 'setup')[0]
    await a.goto(`${baseURL}/#/admin-key/move`)
    await tid(a, 'move-phone').click()
    await paste(a, 'move-key-reader', setupCode)
    await expect(tid(a, 'move-request-qr')).toBeVisible({ timeout: 60_000 })
    const request = (await tid(a, 'move-request-qr').getAttribute('data-value'))!
    await paste(a, 'move-answer-reader', phone(seed, 'sign', request).join('\n'))
    await expect(tid(a, 'move-done')).toHaveAttribute('data-done', 'yes', { timeout: 300_000 })

    // the board signs as the new key; before the phone signs, the member is told when to go on
    await a.goto(`${baseURL}/#/owner`)
    await tid(a, 'go-move-admin').click({ timeout: 60_000 })
    await tid(a, 'move-board').click()
    await tid(a, 'connect-virtual').click()
    await tid(a, 'board-setup').click()
    const vb = new VBoard(a)
    await vb.setup()
    await vb.until('Owner address')
    await vb.press('R')
    await vb.until('Ready')
    await vb.press('R')
    await vb.until('Winterlock')
    await expect(tid(a, 'move-number')).toHaveAttribute('data-value', '3', { timeout: 60_000 })
    await tid(a, 'move-board-sign').click()
    await vb.confirm('New admin key')
    await vb.dismiss('Signed')
    // exact words: the warning before the current admin key signs the move
    await expect(tid(a, 'move-current-only-if')).toContainText('Go on only if the board still holds key', { timeout: 60_000 })

    // the board is gone: given up, the board's half leaves the record, which stays a request
    await tid(a, 'move-give-up').click()
    // exact words: what not to hand in after a move given up, and the phone's way out with its risk
    await expect(tid(a, 'move-given-up')).toContainText('This browser gave the move to key', { timeout: 60_000 })
    await expect(tid(a, 'move-given-up')).toContainText('to clear the admin app’s data and enter your admin words again')
    await expect(tid(a, 'move-current')).toHaveCount(0)
    const kept = await a.evaluate(
      () =>
        new Promise<any[]>((res) => {
          const r = indexedDB.open('winterlock')
          r.onsuccess = () => {
            const g = r.result.transaction('ops', 'readonly').objectStore('ops').getAll()
            g.onsuccess = () => res(g.result)
          }
        }),
    )
    const three = kept.find((o) => o.number === 3)
    expect(three).toMatchObject({ op: { kind: 'update' } })
    expect([three?.half, three?.device, three?.call]).toEqual([undefined, undefined, undefined])
    // a reload doesn't come back to the phone's turn: the devices to choose from
    await a.reload()
    await expect(tid(a, 'move-board')).toBeVisible({ timeout: 60_000 })
    await expect(tid(a, 'move-current')).toHaveCount(0)
    expect((await adminOf(owner)).counter).toBe(2)
  })
  test('the board erased and recovered from its words: it serves the owner its words make, relearns this owner, then signs as its admin key', async ({ browser, baseURL }) => {
    test.skip(!havePhone(), 'needs the phone stand-in (cargo build --release -p winterlock-admin-tool --example phone)')
    test.setTimeout(900_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const a = await browserFor(browser, baseURL!, svc)
    const vb = new VBoard(a)
    const { owner } = await newWords(a, baseURL!)
    await pairHere(a, 1)
    const safe = await chain.createSafe([owner], 46n)
    await join(a, baseURL!, safe)
    const words = await moveToBoard(a, baseURL!, vb)
    const boardKey = (await adminOf(owner)).key
    expect((await adminOf(owner)).counter).toBe(2)

    // erased from its menu, the page loaded anew (the board unplugged), then recovered from the
    // same words while the move to the phone asks for it
    await vb.erase()
    await a.reload()
    await a.goto(`${baseURL}/#/owner`)
    await tid(a, 'go-move-admin').click({ timeout: 60_000 })
    await expect(tid(a, 'move-why')).toHaveAttribute('data-source', 'board', { timeout: 60_000 })
    await tid(a, 'move-phone').click()
    const seed = newAdminSeed()
    const setupCode = phone(seed, 'setup')[0]
    const phoneKey = (JSON.parse(admin.readAdminKey(setupCode)).key as string).toLowerCase()
    await paste(a, 'move-key-reader', setupCode)
    await expect(tid(a, 'move-request-qr')).toBeVisible({ timeout: 60_000 })
    await paste(a, 'move-answer-reader', phone(seed, 'sign', (await tid(a, 'move-request-qr').getAttribute('data-value'))!).join('\n'))
    await expect(tid(a, 'move-current-board')).toBeVisible({ timeout: 60_000 })
    await tid(a, 'connect-virtual').click()
    await tid(a, 'board-recover').click()
    await vb.recover(words)

    // its key is the admin key, but it serves the owner its words make: asked to sign, it relearns
    // this owner first, under the number the chain applied the move with
    await expect(tid(a, 'board-sign')).toBeVisible({ timeout: 60_000 })
    await snap(a, 'relearn-1-sign')
    await tid(a, 'board-sign').click()
    await expect(tid(a, 'relearn-board-why')).toHaveAttribute('data-number', '2', { timeout: 120_000 })
    await expect(tid(a, 'relearn-board-why')).toHaveAttribute('data-reset', 'no')
    expect(getAddress((await tid(a, 'relearn-owner').getAttribute('data-value'))!)).toBe(owner)
    await snap(a, 'relearn-2-offered')
    await tid(a, 'relearn-board-go').click()
    expect(await vb.confirm('New admin key')).toEqual(['New admin key [1/4]', 'This board [2/4]', 'Slots stay [3/4]', 'Sign it? [4/4]'])
    await vb.dismiss('Signed')
    await expect(tid(a, 'relearn-done')).toBeVisible({ timeout: 60_000 })
    await snap(a, 'relearn-3-done')
    // nothing went to a chain
    expect(await adminOf(owner)).toEqual({ key: boardKey, counter: 2 })

    // then it signs for this owner: its half of the move to the phone
    await tid(a, 'board-sign').click()
    const pages = await vb.confirm()
    expect(pages.some((t) => t.startsWith('New admin key'))).toBe(true)
    await expect(tid(a, 'move-done')).toHaveAttribute('data-done', 'yes', { timeout: 300_000 })
    expect(await adminOf(owner)).toEqual({ key: phoneKey, counter: 3 })
  })

  test('a board recovered from its words that signed for the owner they make: offered the relearn, it refuses, and the screen says why', async ({ browser, baseURL }) => {
    test.setTimeout(900_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const a = await browserFor(browser, baseURL!, svc)
    const vb = new VBoard(a)
    const { owner } = await newWords(a, baseURL!)
    await pairHere(a, 1)
    const safe = await chain.createSafe([owner], 47n)
    await join(a, baseURL!, safe)
    const words = await moveToBoard(a, baseURL!, vb)

    // the same words recovered on a board in a second browser, and set up there: asked first whether
    // the admin key moved to its words, the member says no; the setup reads the owner its words make,
    // and the board signs that owner's pairing
    const b = await browserFor(browser, baseURL!, svc)
    const vb2 = new VBoard(b)
    await b.goto(`${baseURL}/#/`)
    await tid(b, 'go-setup').click()
    await tid(b, 'admin-board').click()
    await tid(b, 'connect-virtual').click()
    await tid(b, 'board-recover').click()
    await vb2.recover(words)
    await expect(tid(b, 'moved-offer')).toBeVisible({ timeout: 60_000 })
    await expect(tid(b, 'owner-read')).toHaveCount(0)
    await expect(tid(b, 'key-next')).toHaveCount(0)
    await tid(b, 'moved-no').click()
    await expect(tid(b, 'owner-read')).toBeVisible({ timeout: 60_000 })
    const own = getAddress((await tid(b, 'owner-address').getAttribute('data-value'))!)
    expect(own).not.toBe(owner)
    await expect(tid(b, 'owner-moved')).toHaveCount(0)
    await tid(b, 'key-next').click()
    await expect(tid(b, 'board-sign')).toBeVisible({ timeout: 120_000 })
    // the pairing's board is the setup's own owner's: no relearn there
    await tid(b, 'board-sign').click()
    await vb2.confirm()
    await expect(tid(b, 'admin-home')).toBeVisible({ timeout: 60_000 })
    await vb2.dismiss('Signed')
    const flash = await readFlash(b)
    await b.close()

    // that board in the first browser, for the move to new words: offered the relearn, it refuses
    await a.reload()
    await clearFlash(a)
    await writeFlash(a, flash)
    await a.goto(`${baseURL}/#/owner`)
    await tid(a, 'go-move-admin').click({ timeout: 60_000 })
    await expect(tid(a, 'move-why')).toHaveAttribute('data-source', 'board', { timeout: 60_000 })
    await tid(a, 'move-board-words').click()
    await tid(a, 'connect-virtual').click()
    await vb.unlock()
    await expect(tid(a, 'relearn-board-why')).toHaveAttribute('data-number', '2', { timeout: 120_000 })
    await tid(a, 'relearn-board-go').click()
    await expect(tid(a, 'relearn-refused-why')).toHaveAttribute('data-why', 'signed-for-own', { timeout: 60_000 })
    await snap(a, 'relearn-refused')
    await vb.dismiss('Refused')
    await expect(tid(a, 'relearn-board-go')).toHaveCount(0)
    expect((await adminOf(owner)).counter).toBe(2)

    // the advice to erase the board waits for the Safes that list the owner its words make, asked on
    // a click: Safe's service down, it says so, and gives the erase steps under their condition
    await expect(tid(a, 'refused-own-owner')).toHaveAttribute('data-value', own)
    await expect(tid(a, 'refused-erase')).toHaveCount(0)
    let listing: Address[] | null = null
    await a.route('https://api.safe.global/tx-service/sep/api/v2/owners/**', (r) =>
      r.fulfill({
        status: listing ? 200 : 500,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(listing ? { count: listing.length, next: null, previous: null, results: listing.map((address) => ({ address })) } : { error: 'down' }),
      }),
    )
    await tid(a, 'refused-check').click()
    await expect(tid(a, 'refused-safes')).toHaveAttribute('data-outcome', 'failed', { timeout: 60_000 })
    await expect(tid(a, 'refused-safes-why')).toBeVisible()
    await expect(tid(a, 'refused-erase')).toBeVisible()
    await snap(a, 'relearn-refused-2-failed')
    // a Safe that lists that owner: named, and no erase steps
    const ownSafe = await chain.createSafe([own], 51n)
    listing = [ownSafe]
    await tid(a, 'refused-check').click()
    await expect(tid(a, 'refused-safes')).toHaveAttribute('data-outcome', 'listed', { timeout: 60_000 })
    await expect(tid(a, 'refused-safe')).toHaveAttribute('data-safe', ownSafe)
    await expect(tid(a, 'refused-help')).toBeVisible()
    await expect(tid(a, 'refused-erase')).toHaveCount(0)
    await snap(a, 'relearn-refused-3-listed')
  })

  test('setup with a board recovered from words the admin key had moved to: asked first, it relearns the owner, and the browser pairs for that owner', async ({ browser, baseURL }) => {
    test.setTimeout(900_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const a = await browserFor(browser, baseURL!, svc)
    const vb = new VBoard(a)
    const { owner } = await newWords(a, baseURL!)
    await pairHere(a, 1)
    const safe = await chain.createSafe([owner], 48n)
    await join(a, baseURL!, safe)
    const words = await moveToBoard(a, baseURL!, vb)
    const boardKey = (await adminOf(owner)).key

    // a second browser, the board recovered from the same words during its setup: offered first
    const b = await browserFor(browser, baseURL!, svc)
    const vb2 = new VBoard(b)
    await b.goto(`${baseURL}/#/`)
    await tid(b, 'go-setup').click()
    await tid(b, 'admin-board').click()
    await tid(b, 'connect-virtual').click()
    await tid(b, 'board-recover').click()
    await vb2.recover(words)
    await expect(tid(b, 'moved-offer')).toBeVisible({ timeout: 60_000 })
    const own = getAddress((await tid(b, 'moved-own-owner').getAttribute('data-value'))!)
    expect(own).not.toBe(owner)
    await expect(tid(b, 'key-next')).toHaveCount(0)
    await snap(b, 'setup-moved-1-offer')
    await tid(b, 'moved-yes').click()
    // the owner these words make, or an owner the relayer doesn't know: nothing is signed
    await tid(b, 'moved-owner-input').fill(own)
    await tid(b, 'moved-owner-submit').click()
    await expect(tid(b, 'error')).toBeVisible()
    await tid(b, 'moved-owner-input').fill(getAddress(`0x${'5'.repeat(40)}`))
    await tid(b, 'moved-owner-submit').click()
    await expect(tid(b, 'error')).toBeVisible({ timeout: 60_000 })
    await expect(tid(b, 'relearn-board')).toHaveCount(0)
    // the owner the admin key moved from, read through an endpoint that keeps no logs as old as the
    // move (as Sepolia's publicnode.com): operation 2 comes from the relayer's signed update, both its
    // signatures checked by their verifiers on the chain, and the board relearns it
    const origin = new URL(chain.url).origin
    const atRpc = (u: URL) => u.origin === origin
    await b.route(atRpc, async (r) => {
      const body = r.request().method() === 'POST' ? r.request().postDataJSON() : null
      // AdminOwner's Updated topic (lib/relearn.ts, UPDATED)
      if (!body || Array.isArray(body) || body.method !== 'eth_getLogs' || body.params?.[0]?.topics?.[0] !== '0x1a8a478ecd77da4ea05157bbce807308bdcef52507bae5d7af9403d7a876619a') return r.fallback()
      await r.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: 'pruned history unavailable' } }),
      })
    })
    await tid(b, 'moved-owner-input').fill(owner)
    await tid(b, 'moved-owner-submit').click()
    await expect(tid(b, 'relearn-board-why')).toHaveAttribute('data-number', '2', { timeout: 120_000 })
    await expect(tid(b, 'relearn-chain')).toHaveAttribute('data-kind', 'signed')
    await expect(tid(b, 'relearn-chain')).toHaveAttribute('data-number', '2')
    await snap(b, 'setup-moved-2-relearn')
    await tid(b, 'relearn-board-go').click()
    expect(await vb2.confirm('New admin key')).toEqual(['New admin key [1/4]', 'This board [2/4]', 'Slots stay [3/4]', 'Sign it? [4/4]'])
    await vb2.dismiss('Signed')

    // then the setup goes on for that owner, as for a board that adopted it: the pairing, signed on it
    await expect(tid(b, 'owner-moved')).toBeVisible({ timeout: 60_000 })
    await b.unroute(atRpc)
    expect(getAddress((await tid(b, 'owner-address').getAttribute('data-value'))!)).toBe(owner)
    await expect(tid(b, 'moved-yes')).toHaveCount(0)
    await snap(b, 'setup-moved-3-owner')
    await tid(b, 'key-next').click()
    await expect(tid(b, 'board-sign')).toBeVisible({ timeout: 120_000 })
    await tid(b, 'board-sign').click()
    await vb2.confirm()
    await expect(tid(b, 'admin-home')).toBeVisible({ timeout: 60_000 })
    await vb2.dismiss('Signed')
    const rec = await deviceRecord(b)
    expect(getAddress(rec.owner)).toBe(owner)
    expect(rec).toMatchObject({ adminDevice: 'board', slot: 2, setting: 3 })
    await expect.poll(async () => (await adminOf(owner)).key).toBe(boardKey)
  })

  test('setup with the phone (its stand-in) whose data was cleared: words that never were the admin key find nothing; the moved words relearn the owner, and the browser pairs for it', async ({ browser, baseURL }) => {
    test.skip(!havePhone(), 'needs the phone stand-in (cargo build --release -p winterlock-admin-tool --example phone)')
    test.setTimeout(600_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const a = await browserFor(browser, baseURL!, svc)
    const { owner } = await newWords(a, baseURL!)
    await pairHere(a, 1)
    const safe = await chain.createSafe([owner], 49n)
    await join(a, baseURL!, safe)
    // the admin key to the phone, under operation 2
    const seed = newAdminSeed()
    await a.goto(`${baseURL}/#/admin-key/move`)
    await tid(a, 'move-phone').click()
    await paste(a, 'move-key-reader', phone(seed, 'setup')[0])
    await expect(tid(a, 'move-request-qr')).toBeVisible({ timeout: 60_000 })
    const request = (await tid(a, 'move-request-qr').getAttribute('data-value'))!
    await paste(a, 'move-answer-reader', phone(seed, 'sign', request).join('\n'))
    await expect(tid(a, 'move-done')).toHaveAttribute('data-done', 'yes', { timeout: 300_000 })
    const phoneKey = (await adminOf(owner)).key

    // a second browser's setup: other words say the admin key moved to them, and no chain agrees
    const b = await browserFor(browser, baseURL!, svc)
    await b.goto(`${baseURL}/#/`)
    await tid(b, 'go-setup').click()
    await tid(b, 'admin-phone').click()
    await paste(b, 'key-reader', phone(newAdminSeed(), 'setup')[0])
    await expect(tid(b, 'owner-read')).toBeVisible({ timeout: 60_000 })
    await tid(b, 'moved-yes').click()
    await tid(b, 'moved-owner-input').fill(owner)
    await tid(b, 'moved-owner-submit').click()
    await expect(tid(b, 'relearn-not-admin')).toBeVisible({ timeout: 120_000 })
    await expect(tid(b, 'relearn-request-qr')).toHaveCount(0)
    await tid(b, 'relearn-back').click()
    await tid(b, 'key-read-again').click()

    // the phone's words, its data cleared (an empty log): it relearns the owner from the same request
    // as the move's, and signs the pairing for it
    const log = joinPath(mkdtempSync(joinPath(tmpdir(), 'phone-log-')), 'log')
    await paste(b, 'key-reader', phone(seed, 'setup')[0])
    await expect(tid(b, 'owner-read')).toBeVisible({ timeout: 60_000 })
    expect(getAddress((await tid(b, 'owner-address').getAttribute('data-value'))!)).not.toBe(owner)
    await tid(b, 'moved-yes').click()
    await tid(b, 'moved-owner-input').fill(owner)
    await tid(b, 'moved-owner-submit').click()
    await expect(tid(b, 'relearn-phone-why')).toHaveAttribute('data-number', '2', { timeout: 120_000 })
    await expect(tid(b, 'relearn-phone-owner')).toHaveAttribute('data-value', owner)
    const relearn = (await tid(b, 'relearn-request-qr').getAttribute('data-value'))!
    expect(relearn).toBe(request)
    const readopted = phoneWithLog(seed, log, ['sign'], relearn)
    if (!('parts' in readopted)) throw new Error(`the phone refused its own update again: ${readopted.refused}`)
    await paste(b, 'relearn-answer-reader', readopted.parts.join('\n'))
    await expect(tid(b, 'owner-moved')).toBeVisible({ timeout: 60_000 })
    expect(getAddress((await tid(b, 'owner-address').getAttribute('data-value'))!)).toBe(owner)
    await tid(b, 'key-next').click()
    await expect(tid(b, 'request-qr')).toBeVisible({ timeout: 120_000 })
    // no relearn on the pairing: the phone serves this owner
    await expect(tid(b, 'relearn-phone')).toHaveCount(0)
    const pairing = phoneWithLog(seed, log, ['sign'], (await tid(b, 'request-qr').getAttribute('data-value'))!)
    if (!('parts' in pairing)) throw new Error(`the phone refused the pairing: ${pairing.refused}`)
    await paste(b, 'answer-reader', pairing.parts.join('\n'))
    await expect(tid(b, 'admin-home')).toBeVisible({ timeout: 120_000 })
    const rec = await deviceRecord(b)
    expect(getAddress(rec.owner)).toBe(owner)
    expect(rec).toMatchObject({ adminDevice: 'phone', slot: 2, setting: 3 })
    expect((await adminOf(owner)).key).toBe(phoneKey)
  })
})
