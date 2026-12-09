// Two browsers with the same 12 words (#28), on a local fork of Sepolia with the relayer's build
// running against it. The admin key signs at most one operation per number, and the admin key in a
// browser keeps no list of its own: each browser hands its answer to the relayer at once, and reads
// the relayer's list before it picks a number.
// - A second browser paired after the first, before the first has joined a Safe, asks for
//   operation 2 (slot 2), and joins a Safe with the first one's operation 1 from the relayer.
// - Two browsers at the same moment both ask for operation 1; the second to hand its answer in is
//   told so, pairs again as operation 2, and both join one Safe.
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com) and the relayer's
// build.

import { type Browser, type Page, expect, test } from '@playwright/test'
import { type Address, getAddress } from 'viem'
import { deviceRecord, haveWords, newWords, tid, useRelayer } from './admin'
import { LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL

test.describe('AdminOwner: two browsers, one admin key', () => {
  const chain = new LocalChain()
  const relayer = new TestRelayer()

  test.beforeAll(async () => {
    test.skip(!FORK || !haveRelayerBuild(), 'needs E2E_FORK_URL and the relayer’s build')
    await chain.fork(FORK!)
    await relayer.start(chain)
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  /** A browser with the fork's RPC and this run's relayer, before any setup. */
  async function fresh(browser: Browser, baseURL: string): Promise<Page> {
    const p = await (await browser.newContext()).newPage()
    await useLocalRpc(p, baseURL, chain.url)
    await useRelayer(p, baseURL, relayer.url)
    return p
  }

  /** On to the pairing: the operation it asks for. */
  async function toPairing(p: Page, number: number, slot: number) {
    await tid(p, 'key-next').click()
    await expect(tid(p, 'browser-sign-panel')).toBeVisible({ timeout: 120_000 })
    await expect(tid(p, 'browser-sign-panel')).toContainText(`Operation ${number}: slot ${slot} holds this browser’s key`)
    await expect(tid(p, 'pair-one-at-a-time')).toBeVisible()
    await expect(tid(p, 'relayer-unread')).toHaveCount(0)
  }

  async function signHere(p: Page) {
    await tid(p, 'browser-sign').click()
    await expect(tid(p, 'admin-home')).toBeVisible({ timeout: 120_000 })
  }

  /** Joins `safe`. The relayer sets up one owner and Safe at a time: while the other browser's
   * setup isn't yet included as far as it has seen (it looks every few seconds), the member asks again. */
  async function join(p: Page, baseURL: string, safe: Address) {
    await p.goto(`${baseURL}/#/join/${safe}`)
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await expect
      .poll(
        async () => {
          if ((await tid(p, 'join-state').getAttribute('data-state')) === 'ready') await tid(p, 'join-ask').click()
          await p.waitForTimeout(3_000)
          return tid(p, 'join-state').getAttribute('data-state')
        },
        { timeout: 300_000, intervals: [0] },
      )
      .toBe('joined')
  }

  /** The owner's list at the relayer: numbers. */
  const listed = async (owner: Address) => ((await relayer.get(`/admin-operations/${owner}`)).operations as { number: number }[]).map((o) => o.number)

  test('a second browser before the first has joined a Safe: operation 2, and it joins', async ({ browser, baseURL }) => {
    const p1 = await fresh(browser, baseURL!)
    const { words, owner } = await newWords(p1, baseURL!)
    await toPairing(p1, 1, 1)
    await signHere(p1)
    expect(await listed(owner)).toEqual([1])

    const p2 = await fresh(browser, baseURL!)
    expect(await haveWords(p2, baseURL!, words)).toBe(owner)
    await toPairing(p2, 2, 2)
    await signHere(p2)
    expect(await listed(owner)).toEqual([1, 2])
    const d2 = await deviceRecord(p2)
    expect([d2.slot, d2.setting]).toEqual([2, 2])

    // the second joins first: operation 1 comes from the relayer's list
    const safe = await chain.createSafe([owner], 28n)
    await join(p2, baseURL!, safe)
    await join(p1, baseURL!, safe)
  })

  test('two browsers at the same moment: the second is told, pairs again as 2, and both join', async ({ browser, baseURL }) => {
    const p1 = await fresh(browser, baseURL!)
    const { words, owner } = await newWords(p1, baseURL!)
    const p2 = await fresh(browser, baseURL!)
    expect(await haveWords(p2, baseURL!, words)).toBe(owner)
    // both read an empty list: both ask for operation 1
    await toPairing(p1, 1, 1)
    await toPairing(p2, 1, 1)
    await signHere(p1)
    await tid(p2, 'browser-sign').click()
    await expect(tid(p2, 'pair-clash')).toContainText('Another browser of yours was paired as operation 1 just before this one')
    expect(await listed(owner)).toEqual([1])
    await tid(p2, 'pair-again').click()
    await expect(tid(p2, 'browser-sign-panel')).toContainText('Operation 2: slot 2 holds this browser’s key', { timeout: 120_000 })
    await signHere(p2)
    expect(await listed(owner)).toEqual([1, 2])
    const [d1, d2] = [await deviceRecord(p1), await deviceRecord(p2)]
    expect([d1.slot, d1.setting, d2.slot, d2.setting]).toEqual([1, 1, 2, 2])
    expect(getAddress(d2.owner)).toBe(owner)

    const safe = await chain.createSafe([owner], 29n)
    await join(p2, baseURL!, safe)
    await join(p1, baseURL!, safe)
  })
})
