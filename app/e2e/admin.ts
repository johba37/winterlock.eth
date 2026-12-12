// The AdminOwner screens' shared steps: the phone, played by android/testtool's `phone` example
// (cargo build --release -p winterlock-admin-tool --example phone) with a throwaway admin seed, and
// this browser set up under the phone's admin key (screens/setup.tsx).

import { type Locator, type Page, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Address, getAddress } from 'viem'

const here = dirname(fileURLToPath(import.meta.url))
export const PHONE = join(here, '..', '..', 'target', 'release', 'examples', 'phone')
export const havePhone = () => existsSync(PHONE)

export const newAdminSeed = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')

/** The phone with `seed`: `setup` gives its setup code; `sign` reads a request and gives the answer's parts. */
export function phone(seed: string, what: 'setup' | 'sign', input = ''): string[] {
  return execFileSync(PHONE, [what], { env: { PATH: process.env.PATH, ADMIN_SEED: seed }, input }).toString().trim().split('\n')
}

/** The phone with `seed`, keeping its log in the file `log` (PHONE_LOG): `sign` reads a request and
 * gives the answer's parts, or `refused` with what it signed under that number before; `again n`
 * shows the answer it gave under number n again. */
export function phoneWithLog(seed: string, log: string, args: string[], input = '', newSeed?: string): { parts: string[] } | { refused: string } {
  try {
    const env = { PATH: process.env.PATH, ADMIN_SEED: seed, PHONE_LOG: log, ...(newSeed ? { NEW_SEED: newSeed } : {}) }
    return { parts: execFileSync(PHONE, args, { env, input, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim().split('\n') }
  } catch (e) {
    const x = e as { status?: number; stderr?: Buffer }
    if (x.status === 3) return { refused: String(x.stderr) }
    throw e
  }
}

/** The password the e2e browsers set (screens/lock.tsx). */
export const PASSWORD = 'an e2e password'

const handled = new WeakSet<Page>()
/** the password's screens each page's handler fills in (unlockWhenAsked), for stopUnlocking */
const screens = new WeakMap<Page, Locator>()

/** Fills in the password's screens whenever they show on `p`: the first password before a setup,
 * and the locked screen after a reload (the web app keeps the unlocked key in page memory only,
 * lib/vault.ts). Playwright runs the handler before an action or an assertion that waits. A read
 * such as getAttribute doesn't run it, so a reload, or a `goto` that loads the page anew, unlocks
 * at once when this browser has a password. `tid` calls this, so every page a spec reaches through
 * `tid` has it. */
export async function unlockWhenAsked(p: Page) {
  if (handled.has(p)) return
  handled.add(p)
  screens.set(p, p.getByTestId('vault-create').or(p.getByTestId('vault-unlock')))
  await p.addLocatorHandler(screens.get(p)!, async () => {
    if (await p.getByTestId('vault-create').isVisible()) {
      await p.getByTestId('password-new').fill(PASSWORD)
      await p.getByTestId('password-again').fill(PASSWORD)
      await p.getByTestId('password-set').click()
    } else {
      await p.getByTestId('password').fill(PASSWORD)
      await p.getByTestId('unlock').click()
    }
  })
  const reload = p.reload.bind(p)
  const goto = p.goto.bind(p)
  p.reload = async (...args) => {
    const r = await reload(...args)
    await unlockAfterLoad(p)
    return r
  }
  p.goto = async (...args) => {
    await p.evaluate(() => ((window as any).__e2eSameDocument = true)).catch(() => {})
    const r = await goto(...args)
    if (!(await p.evaluate(() => !!(window as any).__e2eSameDocument).catch(() => false))) await unlockAfterLoad(p)
    return r
  }
}

/** No more filling in of the password's screens on `p` as they show (unlockWhenAsked), for a test
 * of those screens. A reload, or a `goto` that loads the page anew, still unlocks. */
export async function stopUnlocking(p: Page) {
  const l = screens.get(p)
  if (l) await p.removeLocatorHandler(l)
}

/** A page loaded anew in a browser with a password shows the locked screen: unlocked here. */
async function unlockAfterLoad(p: Page) {
  const hasPassword = await p
    .evaluate(
      () =>
        new Promise<boolean>((res) => {
          // the first profile's database (lib/profiles.ts), never made here: no database, no password
          const r = indexedDB.open('winterlock')
          r.onupgradeneeded = () => r.transaction?.abort()
          r.onerror = () => res(false)
          r.onsuccess = () => {
            const db = r.result
            if (!db.objectStoreNames.contains('settings')) return db.close(), res(false)
            const g = db.transaction('settings', 'readonly').objectStore('settings').get('vault')
            g.onsuccess = () => (db.close(), res(!!g.result))
            g.onerror = () => (db.close(), res(false))
          }
        }),
    )
    .catch(() => false)
  if (!hasPassword) return
  // in the page, not through locators: a locator's wait would run the handler above at the same time
  await p.waitForFunction(() => !!document.querySelector('[data-testid="vault-unlock"] [data-testid="password"]'), undefined, { timeout: 60_000 })
  await p.evaluate((password) => {
    const e = document.querySelector('[data-testid="password"]') as HTMLInputElement
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(e, password)
    e.dispatchEvent(new Event('input', { bubbles: true }))
  }, PASSWORD)
  await p.waitForFunction(() => (document.querySelector('[data-testid="unlock"]') as HTMLButtonElement | null)?.disabled === false)
  await p.evaluate(() => (document.querySelector('[data-testid="unlock"]') as HTMLButtonElement).click())
  await p.waitForFunction(() => !document.querySelector('[data-testid="vault-unlock"]'), undefined, { timeout: 60_000 })
}

export const tid = (p: Page, id: string) => {
  unlockWhenAsked(p).catch(() => {})
  return p.getByTestId(id)
}

/** Pastes `text` into a code reader's paste box. */
export async function paste(p: Page, reader: string, text: string) {
  await tid(p, reader).locator('summary').click()
  await tid(p, 'reader-paste').fill(text)
  await tid(p, 'reader-paste-read').click()
}

/** The welcome screen to the status screen: the phone's admin key read, this browser paired in slot 1. */
export async function setUpBrowser(p: Page, baseURL: string, seed: string): Promise<Address> {
  await unlockWhenAsked(p)
  await p.goto(`${baseURL}/#/`)
  await tid(p, 'go-setup').click()
  await tid(p, 'admin-phone').click()
  await paste(p, 'key-reader', phone(seed, 'setup')[0])
  await expect(tid(p, 'owner-read')).toBeVisible()
  const owner = getAddress((await tid(p, 'owner-address').getAttribute('data-value'))!)
  await tid(p, 'key-next').click()
  await expect(tid(p, 'request-qr')).toBeVisible({ timeout: 120_000 })
  const request = (await tid(p, 'request-qr').getAttribute('data-value'))!
  await paste(p, 'answer-reader', phone(seed, 'sign', request).join('\n'))
  await expect(tid(p, 'admin-home')).toBeVisible({ timeout: 30_000 })
  return owner
}

// --- the admin key in this browser (screens/setup.tsx, BrowserKey) ---

type Snap = (p: Page, name: string) => Promise<void>
const noSnap: Snap = async () => {}

/** The device record this browser keeps (IndexedDB, store 'device'), its sealed seeds opened with
 * PASSWORD as lib/vault.ts and lib/sealed.ts open them. */
export function deviceRecord(p: Page) {
  return p.evaluate(async (password) => {
    const db = await new Promise<IDBDatabase>((res) => {
      const r = indexedDB.open('winterlock')
      r.onsuccess = () => res(r.result)
    })
    const read = (store: string, key: string) =>
      new Promise<any>((res) => {
        const g = db.transaction(store, 'readonly').objectStore(store).get(key)
        g.onsuccess = () => res(g.result)
      })
    const rec = await read('device', 'this')
    const vault = (await read('settings', 'vault'))?.value
    db.close()
    if (!rec?.sealed || !vault) return rec
    const enc = new TextEncoder()
    const bytes = (h: string) => new Uint8Array((h.slice(2).match(/../g) ?? []).map((x) => parseInt(x, 16)))
    const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits'])
    // as lib/vault.ts derives it: PBKDF2 to 32 bytes, then HKDF-SHA-256 for the wrapping key
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(vault.salt), iterations: vault.iterations }, base, 256))
    const prk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveBits'])
    const wrapping = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode('winterlock/vault/wrap/v1') }, prk, 256)
    const kek = await crypto.subtle.importKey('raw', wrapping, 'AES-GCM', false, ['decrypt'])
    const main = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(vault.iv), additionalData: enc.encode('winterlock/vault/main-key/v1') }, kek, bytes(vault.wrapped))
    const key = await crypto.subtle.importKey('raw', main, 'AES-GCM', false, ['decrypt'])
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(rec.sealed.iv), additionalData: enc.encode('winterlock/sealed/v1/device/this') }, key, bytes(rec.sealed.ct))
    const { sealed: _, ...rest } = rec
    return { ...rest, ...JSON.parse(new TextDecoder().decode(pt)) }
  }, PASSWORD)
}

/** A setting the app keeps (IndexedDB, store 'settings'). */
export function settingOf(p: Page, key: string) {
  return p.evaluate(
    (k) =>
      new Promise<any>((res) => {
        const r = indexedDB.open('winterlock')
        r.onsuccess = () => {
          const g = r.result.transaction('settings', 'readonly').objectStore('settings').get(k)
          g.onsuccess = () => res(g.result?.value)
        }
      }),
    key,
  )
}

/** Setup with the admin key in this browser, from 12 new words (a wrong word tried first): the
 * words and the owner. */
export async function newWords(p: Page, baseURL: string, snap: Snap = noSnap): Promise<{ words: string[]; owner: Address }> {
  await unlockWhenAsked(p)
  await p.goto(`${baseURL}/#/`)
  await tid(p, 'go-setup').click()
  await expect(tid(p, 'admin-browser-note')).toBeVisible()
  await snap(p, '1-choose')
  await tid(p, 'admin-browser').click()
  await snap(p, '2-words-or-new')
  await tid(p, 'browser-new').click()
  await expect(tid(p, 'admin-words')).toBeVisible()
  await snap(p, '3-words')
  const words = (await tid(p, 'admin-words').getAttribute('data-value'))!.split(' ')
  expect(words).toHaveLength(12)
  await tid(p, 'admin-words-written').click()
  // a wrong pick first: the check says so, and the words show again, then three new questions
  const first = Number(await tid(p, 'check-word-0').getAttribute('data-position'))
  await pickWord(p, 0, words, true)
  for (let i = 1; i < 3; i++) await pickWord(p, i, words)
  await tid(p, 'check-submit').click()
  await expect(p.getByText(`That isn’t word #${first}.`)).toBeVisible()
  await snap(p, '4-check-wrong')
  await tid(p, 'check-show-again').click()
  await tid(p, 'admin-words-written').click()
  for (let i = 0; i < 3; i++) await pickWord(p, i, words)
  await tid(p, 'check-submit').click()
  await expect(tid(p, 'owner-read')).toBeVisible({ timeout: 60_000 })
  await snap(p, '5-owner')
  return { words, owner: getAddress((await tid(p, 'owner-address').getAttribute('data-value'))!) }
}

/** In the check of the 12 words, picks question `i`'s word among its four choices; `wrong`: another
 * of them. */
export async function pickWord(p: Page, i: number, words: string[], wrong = false) {
  const q = tid(p, `check-word-${i}`)
  const right = words[Number(await q.getAttribute('data-position')) - 1]
  const choices = await q.locator('[data-testid="check-choice"]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))
  const word = wrong ? choices.find((c) => c !== right)! : right
  await q.locator(`[data-testid="check-choice"][value="${word}"]`).check()
}

/** Setup with the admin key in this browser, from 12 words the member has: the owner. */
export async function haveWords(p: Page, baseURL: string, words: string[]): Promise<Address> {
  await unlockWhenAsked(p)
  await p.goto(`${baseURL}/#/`)
  await tid(p, 'go-setup').click()
  await tid(p, 'admin-browser').click()
  await tid(p, 'browser-have').click()
  await tid(p, 'admin-phrase-input').fill(words.join(' '))
  await tid(p, 'admin-words-nowhere-else').check()
  await tid(p, 'admin-phrase-submit').click()
  await expect(tid(p, 'owner-read')).toBeVisible({ timeout: 60_000 })
  return getAddress((await tid(p, 'owner-address').getAttribute('data-value'))!)
}

/** The pairing, signed by the admin key in this browser: at once with 12 words made here (the trial
 * path, the first time), with its button with words moved here. */
export async function pairHere(p: Page, slot: number, snap: Snap = noSnap) {
  await tid(p, 'key-next').click()
  // the button never shows while the automatic signature is under way: one of the two decides
  const auto = tid(p, 'pair-auto')
  const button = tid(p, 'browser-sign')
  await expect(auto.or(button).or(tid(p, 'admin-home')).first()).toBeVisible({ timeout: 120_000 })
  if (await button.isVisible()) {
    await expect(tid(p, 'browser-sign-panel')).toContainText(`slot ${slot} holds this browser’s key`)
    await snap(p, `6-sign-slot-${slot}`)
    await button.click()
  }
  await expect(tid(p, 'admin-home')).toBeVisible({ timeout: 120_000 })
  await expect(tid(p, 'admin-in-browser')).toBeVisible()
  await snap(p, `7-home-slot-${slot}`)
}

/** A stand-in for the relayer's list of admin operations, for a run without a relayer: a browser is
 * paired once the relayer holds its operation. A hand-in keeps the operations it doesn't hold yet
 * (another one under a number it holds: 409, as the relayer answers), and the list gives them. It
 * answers at the run's relayer address only (playwright.config.ts), so a relayer set in the settings
 * is the one asked. Returns the hand-ins, in order. */
export async function relayerList(p: Page, url = 'http://127.0.0.1:9') {
  const kept = new Map<number, string>()
  const handedIn: { number: number; call: string }[][] = []
  const list = () => [...kept].sort(([a], [b]) => a - b).map(([number, call]) => ({ number, call, chainId: 11155111, createdAt: new Date(0).toISOString() }))
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
  await p.route(`${url}/admin-operations`, async (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    const ops = JSON.parse(r.request().postData()!).operations as { number: number; call: string }[]
    handedIn.push(ops)
    const clash = ops.find((o) => kept.has(o.number) && kept.get(o.number) !== o.call)
    if (clash) return r.fulfill(json({ error: `operation ${clash.number} is already another operation` }, 409))
    for (const o of ops) kept.set(o.number, o.call)
    await r.fulfill(json({ owner: '0x', operations: list() }))
  })
  await p.route(`${url}/admin-operations/0x*`, (r) => r.fulfill(json({ owner: r.request().url().split('/').pop(), operations: list() })))
  return handedIn
}

/** The relayer this browser uses. */
export async function useRelayer(p: Page, baseURL: string, url: string) {
  await unlockWhenAsked(p)
  await p.goto(`${baseURL}/#/settings`)
  await tid(p, 'relayer-edit').click()
  await tid(p, 'relayer-input').fill(url)
  await tid(p, 'relayer-save').click()
  await expect(tid(p, 'relayer-url')).toHaveText(url)
}
