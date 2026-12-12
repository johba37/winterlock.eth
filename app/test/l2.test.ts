// The L2 test networks in the app (#64): their chain entries, off until the relayer serves them; on a
// chain without Safe's Transaction Service the queues are the relayer's alone, the flows don't ask
// Safe's service, and Find your Safes asks it only where it runs; the chain search's limits per
// chain; and the texts as decided on 2026-12-11. A site that asks for an L2: site-chains.test.ts.
// The RPC and the relayer are stand-ins behind fetch. No network.

import { toHex } from 'viem'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ctxFor, forgetContexts } from '../src/lib/chain'
import { CHAINS, chainById, chainOn, enabledChains } from '../src/lib/chains'
import { putSetting } from '../src/lib/db'
import { SAFE_SERVICE_ID, setServiceOn } from '../src/lib/services'
import { SEARCH, findByService, ownerSafes, searchBack, searchLimits, serviceChains, serviceList } from '../src/lib/find-safes'
import { service } from '../src/lib/flows'
import { l2Long, l2Short, networksLine, noSafeAppLine } from '../src/lib/l2'
import { type Queues, atNonce, pending, postConfirmation, postProposal, queuesAt, queuesFor } from '../src/lib/queues'
import { safeTx } from '../src/lib/safe'
import { freshDb, randAddress } from './helpers'

const SEP = 11155111
const ARB = 421614
const OP = 11155420

/** Switches chains on for one test, as CHAINS_ON does for a build. */
function switchOn(...ids: number[]) {
  for (const id of ids) chainById(id).enabled = true
}
const defaults = new Map(CHAINS.map((c) => [c.id, c.enabled]))

beforeEach(() => forgetContexts())
afterEach(() => {
  for (const c of CHAINS) c.enabled = defaults.get(c.id)!
  vi.unstubAllGlobals()
})

describe('the chain entries', () => {
  it('has Arbitrum Sepolia and OP Sepolia, off, with their official endpoints and explorers, and neither Safe’s service nor its app', () => {
    expect(chainById(ARB)).toEqual({
      id: ARB,
      name: 'Arbitrum Sepolia',
      enabled: false,
      defaultRpc: 'https://sepolia-rollup.arbitrum.io/rpc',
      service: null,
      safeApp: null,
      explorer: 'https://sepolia.arbiscan.io',
      shortName: 'arb-sep',
      l2: true,
    })
    expect(chainById(OP)).toEqual({
      id: OP,
      name: 'OP Sepolia',
      enabled: false,
      defaultRpc: 'https://sepolia.optimism.io',
      service: null,
      safeApp: null,
      explorer: 'https://sepolia-optimism.etherscan.io',
      shortName: 'opsep',
      l2: true,
    })
    expect(chainById(SEP).l2).toBeUndefined()
  })

  it('uses Sepolia alone unless a chain is switched on (CHAINS_ON for a build)', () => {
    expect(enabledChains().map((c) => c.id)).toEqual([SEP])
    switchOn(OP, ARB)
    expect(enabledChains().map((c) => c.id)).toEqual([SEP, ARB, OP])
    expect(chainOn(chainById(ARB))).toBe(true)
  })

  it('drops the refund flag: the relayer’s quote decides the refund, on L2s too (their L1 fee in it)', () => {
    for (const c of CHAINS) expect('refund' in c).toBe(false)
  })
})

describe('the texts', () => {
  it('Safe’s app on a chain it doesn’t serve', () => {
    expect(noSafeAppLine('Arbitrum Sepolia')).toBe('Safe’s app doesn’t serve Arbitrum Sepolia: a team’s Safe here is used through Winterlock only, and its transactions wait in the relayer’s queue.')
  })

  it('the short line and the long text, for the wallet and for a Safe', () => {
    expect(l2Short('OP Sepolia', 'wallet')).toBe('OP Sepolia is an L2: your wallet there is only as safe as that L2.')
    expect(l2Short('OP Sepolia', 'safe')).toBe('OP Sepolia is an L2: a Safe there is only as safe as that L2.')
    expect(l2Long('Arbitrum Sepolia', 'wallet')).toBe(
      'Arbitrum Sepolia is an L2. Winterlock protects who signs for your wallet. It doesn’t protect the L2 itself: whoever holds the L2’s upgrade keys or its bridge’s keys can change its rules or take the funds in its bridge, whatever keys your Winterlock signer uses.',
    )
    expect(l2Long('Arbitrum Sepolia', 'safe')).toBe(
      'Arbitrum Sepolia is an L2. Winterlock protects who signs for this Safe. It doesn’t protect the L2 itself: whoever holds the L2’s upgrade keys or its bridge’s keys can change its rules or take the funds in its bridge, whatever keys your Winterlock signer uses.',
    )
  })

  it('the welcome screen’s line: as before on Sepolia alone, all three once the L2s are on', () => {
    expect(networksLine()).toBe('Research prototype on the Sepolia test network. Audit under way, not audited yet: use test funds only.')
    switchOn(ARB, OP)
    expect(networksLine()).toBe('Research prototype on test networks: Sepolia, Arbitrum Sepolia and OP Sepolia. Audit under way, not audited yet: use test funds only.')
  })
})

describe('chains without Safe’s service: the relayer’s queue alone', () => {
  let n = 0
  /** a relayer whose terms name a queue on each chain in `chains` */
  function relayerOn(chains: number[]) {
    const url = `https://relayer-${++n}.test`
    const fetched: string[] = []
    vi.stubGlobal('fetch', async (input: string) => {
      fetched.push(String(input))
      if (String(input) !== `${url}/`) return new Response('{}', { status: 404 })
      return new Response(JSON.stringify({ chains: chains.map((chainId) => ({ chainId, name: String(chainId), currencies: {}, queue: `/queue/${chainId}/api` })), feeAccount: randAddress(), feeUsd: '0', usdDecimals: 6 }), { status: 200 })
    })
    return { url, fetched }
  }

  it('takes no Safe’s service on an L2 test network, even while Safe’s service is switched on; Sepolia keeps both', async () => {
    const r = relayerOn([SEP, ARB, OP])
    for (const chain of [ARB, OP]) {
      const q = await queuesAt(r.url, chain, true)
      expect(q.relayer?.read.base).toBe(`${r.url}/queue/${chain}/api`)
      expect(q.service).toBeNull()
    }
    const sep = await queuesAt(r.url, SEP, true)
    expect(sep.relayer?.read.base).toBe(`${r.url}/queue/${SEP}/api`)
    expect(sep.service?.read.base).toBe(chainById(SEP).service)
    expect((await queuesAt(r.url, SEP, false)).service).toBeNull()
  })

  it('the flows’ queues per chain (queuesFor, as adminPrepare and the Safe screen take them): reads go to the chain’s relayer queue, and to Safe’s service only where it runs and is on', async () => {
    const r = relayerOn([SEP, ARB, OP])
    const { db } = await freshDb()
    await putSetting(db, 'relayer', r.url)
    const safe = randAddress()
    const empty = () => new Response(JSON.stringify({ count: 0, next: null, previous: null, results: [] }), { status: 200 })
    const terms = globalThis.fetch as unknown as (u: string) => Promise<Response>
    vi.stubGlobal('fetch', async (input: string) => (String(input) === `${r.url}/` ? terms(input) : (r.fetched.push(String(input)), empty())))
    /** the bases the reads went to: the relayer's queue on any chain, Safe's service on Sepolia */
    const asked = async (chain: number) => {
      r.fetched.length = 0
      const q = await queuesFor(db, chain)
      expect(q.chainId).toBe(chain)
      expect((await atNonce(q, safe, 3)).away).toEqual([])
      expect((await pending(q, safe, 0)).value).toEqual([])
      const bases = [SEP, ARB, OP].map((c) => `${r.url}/queue/${c}/api`).concat(chainById(SEP).service!)
      const reads = r.fetched.filter((u) => u !== `${r.url}/`)
      expect(reads.every((u) => bases.some((b) => u.startsWith(`${b}/`)))).toBe(true)
      return bases.filter((b) => reads.some((u) => u.startsWith(`${b}/`)))
    }
    expect(await asked(ARB)).toEqual([`${r.url}/queue/${ARB}/api`])
    expect(await asked(OP)).toEqual([`${r.url}/queue/${OP}/api`])
    expect(await asked(SEP)).toEqual([`${r.url}/queue/${SEP}/api`, chainById(SEP).service])
    await setServiceOn(db, SAFE_SERVICE_ID, false)
    expect(await asked(SEP)).toEqual([`${r.url}/queue/${SEP}/api`])
  })

  it('a proposal and a confirmation go to the relayer’s queue alone, and the note says Safe’s app doesn’t serve the chain', async () => {
    const calls: string[] = []
    const q: Queues = {
      chainId: OP,
      relayerUrl: 'https://relayer.example',
      relayer: { read: null as any, write: { propose: async () => void calls.push('propose'), confirm: async () => void calls.push('confirm') } },
      service: null,
    }
    const steps: string[] = []
    const tx = safeTx({ to: randAddress(), nonce: 1n })
    const hash = toHex(new Uint8Array(32).fill(1))
    expect((await postProposal(q, randAddress(), tx, hash, randAddress(), '0x01', (s) => steps.push(s))).mirror).toBe(noSafeAppLine('OP Sepolia'))
    expect((await postConfirmation(q, randAddress(), tx, hash, randAddress(), '0x01', (s) => steps.push(s))).mirror).toBe(noSafeAppLine('OP Sepolia'))
    expect(calls).toEqual(['propose', 'confirm'])
    expect(steps.some((s) => s.includes('Safe’s Transaction Service'))).toBe(false)
    // switched off on a chain it serves: the note says that instead
    expect((await postProposal({ ...q, chainId: SEP }, randAddress(), tx, hash, randAddress(), '0x01', () => {})).mirror).toMatch(/switched off in Settings/)
  })

  it('the flows’ Safe’s service alone refuses such a chain, and so does its owners list', () => {
    expect(() => service(ARB)).toThrow('Safe’s Transaction Service doesn’t serve Arbitrum Sepolia.')
    expect(service(SEP).base).toBe(chainById(SEP).service)
    expect(() => serviceList(chainById(OP))).toThrow('Safe’s Transaction Service doesn’t serve OP Sepolia.')
  })

  it('Find your Safes asks Safe’s service on the chains it serves only; the owners check then can’t say that none lists the owner', async () => {
    switchOn(ARB, OP)
    expect(serviceChains().map((c) => c.id)).toEqual([SEP])
    const { db } = await freshDb()
    const owner = randAddress()
    const relayer = `https://relayer-${++n}.test`
    await putSetting(db, 'relayer', relayer)
    for (const c of [SEP, ARB, OP]) await putSetting(db, `rpc:${c}`, `http://rpc-${c}.test`)
    const fetched: string[] = []
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = String(input)
      fetched.push(url)
      const rpc = /^http:\/\/rpc-(\d+)\.test/.exec(url)
      if (rpc) {
        const { id, method } = JSON.parse(String(init!.body))
        return new Response(JSON.stringify({ jsonrpc: '2.0', id, ...(method === 'eth_chainId' ? { result: toHex(Number(rpc[1])) } : { error: { code: -32601, message: method } }) }), { status: 200 })
      }
      if (url === `${relayer}/`)
        return new Response(JSON.stringify({ chains: [SEP, ARB, OP].map((chainId) => ({ chainId, name: String(chainId), currencies: {}, queue: `/queue/${chainId}/api` })), feeAccount: randAddress(), feeUsd: '0', usdDecimals: 6 }), { status: 200 })
      return new Response(JSON.stringify({ count: 0, next: null, previous: null, results: [] }), { status: 200 })
    })
    const byService = await findByService({ db }, owner, () => {})
    expect(byService.map((r) => r.chain.id)).toEqual([SEP])
    expect(fetched.filter((u) => u.startsWith('https://api.safe.global/'))).toEqual([`${chainById(SEP).service}/v2/owners/${owner}/safes/?limit=100`])
    expect(await ownerSafes({ db }, owner)).toEqual({
      kind: 'failed',
      why: ['Arbitrum Sepolia: Safe’s Transaction Service doesn’t serve it, so only the relayer’s list was asked there.', 'OP Sepolia: Safe’s Transaction Service doesn’t serve it, so only the relayer’s list was asked there.'],
    })
    // the relayer's list was asked on all three
    for (const c of [SEP, ARB, OP]) expect(fetched).toContain(`${relayer}/queue/${c}/api/v2/owners/${owner}/safes/?limit=100`)
  })
})

describe('Find your Safes: the chain search per chain', () => {
  it('starts where each default endpoint takes a range, with a request budget per chain', () => {
    expect(searchLimits(SEP)).toEqual({ span: 50_000n, requests: 40 })
    expect(searchLimits(ARB)).toEqual({ span: 30_000n, requests: 80 })
    expect(searchLimits(OP)).toEqual({ span: 10_000n, requests: 40 })
    expect(searchLimits(1)).toEqual({ span: 50_000n, requests: 40 })
    for (const c of CHAINS) expect(SEARCH[c.id]).toBeDefined()
  })

  it.each([
    [OP, 10_000n, false, 'any search'],
    [ARB, 30_000n, true, 'a search without an address'],
  ])('on chain %i: no refused request on an endpoint that takes %i blocks for %s', async (chain, max, addressFree, _what) => {
    const head = 50_000_000n
    const { db } = await freshDb()
    await putSetting(db, `rpc:${chain}`, 'http://rpc.test')
    const ranges: bigint[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      const { id, method, params } = JSON.parse(String(init!.body))
      const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { status: 200 })
      if (method === 'eth_chainId') return ok(toHex(chain))
      if (method === 'eth_getLogs') {
        const span = BigInt(params[0].toBlock) - BigInt(params[0].fromBlock) + 1n
        ranges.push(span)
        if (span > max && (!addressFree || !params[0].address)) return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'range too large' } }), { status: 200 })
        return ok([])
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: method } }), { status: 200 })
    })
    const ctx = await ctxFor(db, chain)
    const { searched } = await searchBack(ctx, { topics: [toHex(new Uint8Array(32))] }, head)
    const { span, requests } = searchLimits(chain)
    expect(ranges.every((r) => r === span)).toBe(true)
    expect(ranges).toHaveLength(requests)
    expect(searched).toMatchObject({ to: head, from: head - span * BigInt(requests) + 1n, complete: false, capped: true, stopped: `${requests} requests` })
  })
})
