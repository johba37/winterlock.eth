// The AdminOwner screens' shared steps: the phone, played by android/testtool's `phone` example
// (cargo build --release -p winterlock-admin-tool --example phone) with a throwaway admin seed, and
// this browser set up under the phone's admin key (screens/setup.tsx).

import { type Page, expect } from '@playwright/test'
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

export const tid = (p: Page, id: string) => p.getByTestId(id)

/** Pastes `text` into a code reader's paste box. */
export async function paste(p: Page, reader: string, text: string) {
  await tid(p, reader).locator('summary').click()
  await tid(p, 'reader-paste').fill(text)
  await tid(p, 'reader-paste-read').click()
}

/** The welcome screen to the status screen: the phone's admin key read, this browser paired in slot 1. */
export async function setUpBrowser(p: Page, baseURL: string, seed: string): Promise<Address> {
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

/** The device record this browser keeps (IndexedDB, store 'device'). */
export function deviceRecord(p: Page) {
  return p.evaluate(
    () =>
      new Promise<any>((res) => {
        const r = indexedDB.open('winterlock')
        r.onsuccess = () => {
          const g = r.result.transaction('device', 'readonly').objectStore('device').get('this')
          g.onsuccess = () => res(g.result)
        }
      }),
  )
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
  const first = Number(await tid(p, 'check-word-0').getAttribute('data-position'))
  await tid(p, 'check-word-0').fill(words[first - 1] === 'zoo' ? 'abandon' : 'zoo')
  for (let i = 1; i < 3; i++) await tid(p, `check-word-${i}`).fill(words[Number(await tid(p, `check-word-${i}`).getAttribute('data-position')) - 1])
  await tid(p, 'check-submit').click()
  await expect(p.getByText(`Word ${first} doesn’t match your words.`)).toBeVisible()
  await snap(p, '4-check-wrong')
  await tid(p, 'check-word-0').fill(words[first - 1])
  await tid(p, 'check-submit').click()
  await expect(tid(p, 'owner-read')).toBeVisible({ timeout: 60_000 })
  await snap(p, '5-owner')
  return { words, owner: getAddress((await tid(p, 'owner-address').getAttribute('data-value'))!) }
}

/** Setup with the admin key in this browser, from 12 words the member has: the owner. */
export async function haveWords(p: Page, baseURL: string, words: string[]): Promise<Address> {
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

/** The pairing, signed by the admin key in this browser. */
export async function pairHere(p: Page, slot: number, snap: Snap = noSnap) {
  await tid(p, 'key-next').click()
  await expect(tid(p, 'browser-sign-panel')).toBeVisible({ timeout: 120_000 })
  await expect(tid(p, 'browser-sign-panel')).toContainText(`slot ${slot} holds this browser’s key`)
  await snap(p, `6-sign-slot-${slot}`)
  await tid(p, 'browser-sign').click()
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
  await p.goto(`${baseURL}/#/settings`)
  await tid(p, 'relayer-edit').click()
  await tid(p, 'relayer-input').fill(url)
  await tid(p, 'relayer-save').click()
  await expect(tid(p, 'relayer-url')).toHaveText(url)
}
