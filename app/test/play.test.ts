// The play page's states (src/play/states.ts), in Node: each seeds, and the app's reads give what its
// screen is for. The stand-in core (src/play/core.ts) answers in place of the WebAssembly.

import { IDBFactory } from 'fake-indexeddb'
import { readFileSync } from 'node:fs'
import { bytesToHex, hexToBytes, parseEther, toHex } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { joinedSafes } from '../src/lib/admin-join'
import { readOwner } from '../src/lib/admin-chain'
import { adminSafeView, quoteCall } from '../src/lib/admin-flows'
import { ctxFor } from '../src/lib/chain'
import { currentSafe } from '../src/lib/current'
import { answer, asks, reject } from '../src/lib/dapp-ext'
import { getAdminDevice, openDb, setting } from '../src/lib/db'
import { collect, queue } from '../src/lib/flows'
import { wordCheck } from '../src/lib/word-check'
import { sortedHosts } from '../src/lib/warnlist-bundled'
import { standInOps } from '../src/play/core'
import { STATES } from '../src/play/states'
import { CHAIN, PAYEE, SAFE, SITE, WAITING_HASH, WALLET, network, standIns } from '../src/play/world'
import { slotStatus } from '../src/screens/admin'

afterEach(() => vi.unstubAllGlobals())

async function seeded(id: string) {
  const w = standIns()
  network(w)
  const db = await openDb(new IDBFactory())
  await STATES.find((s) => s.id === id)!.seed?.(db, w)
  const env = { db, core: w.core }
  return { w, db, env, dev: (await getAdminDevice(db))! }
}

describe('play states', () => {
  it('every state has its own id', () => {
    expect(new Set(STATES.map((s) => s.id)).size).toBe(STATES.length)
  })

  it('home: the team Safe signs here, with the transfer waiting', async () => {
    const { env, dev } = await seeded('home')
    // the app's check that the owner follows from its first admin key (app.tsx)
    const owner = await env.core.call<Uint8Array>('adminOwnerAddress', { verifier: hexToBytes(dev.firstAdmin.verifier), key: hexToBytes(dev.firstAdmin.key) })
    expect(bytesToHex(owner).toLowerCase()).toBe(dev.owner.toLowerCase())
    const v = await adminSafeView(env, dev, CHAIN, SAFE)
    expect({ owner: v.isOwner, problem: v.problem, tree: !!v.tree, nonce: v.state.nonce }).toEqual({ owner: true, problem: null, tree: true, nonce: 3 })
    const q = await queue(env, dev, CHAIN, SAFE, v.state.nonce)
    expect(q.items.map((i) => [i.hash, i.confirmations, i.hashOk])).toEqual([[WAITING_HASH, 1, true]])
  })

  it('slots: this browser’s key active in slot 1, another in slot 2', async () => {
    const { env, dev } = await seeded('slots')
    const st = await readOwner(await ctxFor(env.db, CHAIN), env.core, dev.owner)
    expect(slotStatus(dev, st)).toBe('active')
    expect(st.slots.map((s) => s?.setting ?? null)).toEqual([null, 1, 2, null])
  })

  it('wallet: the Winterlock Wallet, funded, to be created', async () => {
    const { env, dev } = await seeded('wallet')
    const v = await adminSafeView(env, dev, CHAIN, WALLET)
    expect({ toCreate: v.toCreate, balance: v.balance }).toEqual({ toCreate: true, balance: parseEther('0.3') })
  })

  it('waiting and receive: the screens of Safes the member has, the first chosen as the home’s', async () => {
    for (const [id, safe] of [['waiting', SAFE], ['receive', WALLET]] as const) {
      const { env } = await seeded(id)
      const route = STATES.find((s) => s.id === id)!.route
      expect(route.startsWith(`/safe/${CHAIN}/${safe}/`)).toBe(true)
      const chosen = await currentSafe(env.db, await joinedSafes(env.db))
      expect(chosen?.safe.toLowerCase()).toBe(safe.toLowerCase())
    }
  })

  it('words: the member session’s 12 words, and their check', async () => {
    const ops = standInOps('member')
    const words = ops.newAdminPhrase({}, () => {}) as string[]
    expect(words).toHaveLength(12)
    expect(ops.checkWord({ position: 3, answer: words[2] }, () => {})).toBe(true)
    expect(ops.checkWord({ position: 3, answer: words[3] }, () => {})).toBe(false)
  })

  it('words and words-check: a setup from the welcome’s first choice, its words checked from four each', async () => {
    for (const id of ['words', 'words-check']) {
      const { db } = await seeded(id)
      expect(STATES.find((s) => s.id === id)!.route).toBe('/setup/key')
      expect(await setting(db, 'adminSetup')).toEqual({ adminDevice: 'browser', intent: 'create' })
    }
    const ops = standInOps('member')
    const words = ops.newAdminPhrase({}, () => {}) as string[]
    for (const q of wordCheck(words)) {
      expect(ops.checkWord({ position: q.position, answer: q.answer }, () => {})).toBe(true)
      for (const c of q.choices.filter((c) => c !== q.answer)) expect(ops.checkWord({ position: q.position, answer: c }, () => {})).toBe(false)
    }
  })

  it('sign: the team Safe’s transfer has one of its two signatures, not this browser’s', async () => {
    const { env, dev } = await seeded('sign')
    expect(STATES.find((s) => s.id === 'sign')!.route).toBe(`/safe/${CHAIN}/${SAFE}/tx/${WAITING_HASH}`)
    const c = await collect(env, CHAIN, SAFE, WAITING_HASH)
    expect({ sigs: c.sigs.length, threshold: c.threshold, mine: c.sigs.some((x) => x.owner.toLowerCase() === dev.owner.toLowerCase()) }).toEqual({ sigs: 1, threshold: 2, mine: false })
  })

  it('move-in: the Winterlock Wallet’s address, the wallet chosen', async () => {
    const { env } = await seeded('move-in')
    expect(STATES.find((s) => s.id === 'move-in')!.route).toBe(`/safe/${CHAIN}/${WALLET}/receive/move`)
    expect((await currentSafe(env.db, await joinedSafes(env.db)))?.safe.toLowerCase()).toBe(WALLET.toLowerCase())
  })

  it('check: the connected site’s transaction waits for the member, and is quoted', async () => {
    const { env, dev } = await seeded('check')
    const call = { to: PAYEE, value: parseEther('0.05'), data: '0x' } as const
    answer(env, dev, SITE, 7, 'eth_sendTransaction', [{ from: SAFE, to: PAYEE, value: toHex(call.value) }]).catch(() => {})
    await vi.waitFor(() => expect(asks().map((a) => a.want.kind)).toEqual(['tx']))
    reject(asks()[0])
    // the next nonce after the transfer waiting at 3
    expect((await quoteCall(env, CHAIN, SAFE, call)).tx.nonce).toBe(4n)
  })

  it('phishing: the bundled list names the site', () => {
    const hosts = sortedHosts(readFileSync(new URL('../src/data/phishdestroy.txt', import.meta.url), 'utf8'))
    expect(hosts.has('aave-claim.io')).toBe(true)
  })
})
