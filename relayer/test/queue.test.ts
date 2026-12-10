// The queue (src/queue.ts) on a local chain, through the app's own client for Safe's Transaction
// Service (app/src/lib/service.ts): proposals and confirmations by Winterlock owners and an
// ordinary key, what it refuses, its pages and filters, hand-ins in its list (a refused one too),
// its database on disk, and the backfill of hand-ins from before it.

/// <reference types="vite/client" />

import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Address, type Hex, type PublicClient, createPublicClient, encodeFunctionData, getAddress, http as httpTransport, padHex, toHex, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ERC20_ABI, type SafeTx, contractSignature, pack, safeTx } from '../../app/src/lib/safe.ts'
import { DirectWriter, Service, ServiceError } from '../../app/src/lib/service.ts'
import { CallBudget, MAX_OWNERS, clientFor, localSafeTxHash, officialSafes, safeTxHash } from '../src/chain.ts'
import { type Config, DEFAULT_LIMITS, DEFAULT_SETUP, MAINNET_RULES } from '../src/config.ts'
import { Refused } from '../src/errors.ts'
import { handIn } from '../src/handin.ts'
import * as p from '../src/parse.ts'
import { backfill, isCancel, prune, splitBlob } from '../src/queue.ts'
import { quote } from '../src/quote.ts'
import { type Relayer, relayer } from '../src/relayer.ts'
import { Sender } from '../src/sender.ts'
import { server } from '../src/server.ts'
import { QUEUE_SIG_ROW, QUEUE_TX_ROW, Store } from '../src/store.ts'
import { ANVIL_KEYS, AdminMember, LocalChain, signatures } from './local.ts'

const RECIPIENT = getAddress('0x000000000000000000000000000000000000bEEF')
const USDC = (dollars: number) => BigInt(Math.round(dollars * 1e6))

let chain: LocalChain
let r: Relayer
let sender: Sender
let chainId: number
let http: Server
let base: string
let service: Service
let writer: DirectWriter
let a: AdminMember
let b: AdminMember
const eoa = privateKeyToAccount(generatePrivateKey())
const stranger = privateKeyToAccount(generatePrivateKey())

/** An owner contract's standalone signature of `tx`. */
const signed = (m: AdminMember, safe: Address, tx: SafeTx): Hex => contractSignature(m.owner, m.sign(chainId, safe, tx))
/** An ordinary key's signature of the hash; in the eth_sign form, of the hash as a message, v + 4. */
const plain = async (hash: Hex) => eoa.sign({ hash })
async function ethSign(hash: Hex): Promise<Hex> {
  const s = await eoa.signMessage({ message: { raw: hash } })
  return `${s.slice(0, 130)}${(Number.parseInt(s.slice(130), 16) + 4).toString(16)}` as Hex
}
const status = (e: unknown) => (e instanceof ServiceError ? e.status : e)

async function until(id: Hex, from: string, n = 5) {
  for (let i = 0; i < n && r.store.get(id)?.status === from; i++) await sender.tick()
  return r.store.get(id)!
}

beforeAll(async () => {
  chain = await LocalChain.start()
  chainId = await chain.client.getChainId()
  const config: Config = {
    host: '127.0.0.1',
    port: 0,
    db: ':memory:',
    senderKey: ANVIL_KEYS[1],
    feeAccount: privateKeyToAccount(ANVIL_KEYS[2]).address,
    pricing: { feeUsd: 500_000n, gasFactorPercent: 200n },
    keepUsd: 500_000n,
    maxWaitSeconds: 3600,
    trustProxy: false,
    limits: { ...DEFAULT_LIMITS, quotesPerIp: 1000, quotesPerSafe: 1000, handInsPerIp: 1000, handInsPerSafe: 1000, queueWritesPerIp: 1000, queueWritesPerSafe: 1000, readsPerIp: 1000 },
    setup: DEFAULT_SETUP,
    chains: new Map([
      [chainId, { id: chainId, name: 'local', rpcUrl: chain.url, usdc: chain.contracts.token, ethUsd: { fixed: 1_443_00000000n }, simulator: chain.contracts.simulator, gasRules: MAINNET_RULES, pollMs: 50, safes: chain.safes }],
    ]),
  }
  r = relayer(config)
  sender = new Sender(r, r.chains.get(chainId)!, { log: () => {} })
  http = server(r, () => {})
  await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}/queue/${chainId}/api`
  service = new Service(base)
  writer = new DirectWriter(base)
  a = new AdminMember('browser')
  b = new AdminMember('browser')
}, 600_000)

afterAll(() => {
  http?.close()
  r?.store.close()
  chain?.stop()
})

describe('a 2-of-3 Safe: two Winterlock owners and an ordinary key', () => {
  let safe: Address
  let tx: SafeTx
  let hash: Hex

  beforeAll(async () => {
    safe = await chain.safe([a.owner, b.owner, eoa.address], 2)
    await a.enrol(chain, safe)
    await b.enrol(chain, safe)
    tx = safeTx({ to: RECIPIENT, nonce: 0n })
    hash = (await safeTxHash(chain.client, safe, tx)).toLowerCase() as Hex
  })

  it('takes a proposal and confirmations, and the app’s client reads them back', async () => {
    const sig = signed(a, safe, tx)
    await writer.propose(safe, tx, hash, a.owner, sig)
    await writer.propose(safe, tx, hash, a.owner, sig) // the same again: no error, no second one
    let rec = await service.transaction(hash)
    expect(rec.safeTxHash).toBe(hash)
    expect(rec.safe).toBe(safe)
    expect(rec.proposer).toBe(a.owner)
    expect(rec.data).toBe(null)
    expect(rec.isExecuted).toBe(false)
    expect(rec.confirmationsRequired).toBe(2)
    expect(rec.confirmations).toHaveLength(1)
    expect(rec.confirmations![0]).toMatchObject({ owner: a.owner, signature: sig.toLowerCase(), signatureType: 'CONTRACT_SIGNATURE' })

    // the ordinary key, plain and in the eth_sign form: both are kept, as its two signatures
    await writer.confirm(hash, await plain(hash))
    await writer.confirm(hash, await ethSign(hash))
    await writer.confirm(hash, await plain(hash))
    await writer.confirm(hash, signed(b, safe, tx))
    rec = await service.transaction(hash)
    expect(rec.confirmations!.map((c) => [c.owner, c.signatureType])).toEqual([
      [a.owner, 'CONTRACT_SIGNATURE'],
      [eoa.address, 'EOA'],
      [eoa.address, 'ETH_SIGN'],
      [b.owner, 'CONTRACT_SIGNATURE'],
    ])

    const pending = await service.pending(safe, 0)
    expect(pending.map((t) => t.safeTxHash)).toEqual([hash])
    expect((await service.atNonce(safe, 0)).map((t) => t.safeTxHash)).toEqual([hash])
    expect(await service.atNonce(safe, 1)).toEqual([])

    // what the queue holds executes: the two owners' signatures, as the app packs them
    const blob = pack(
      [a, b].map((m) => {
        const c = rec.confirmations!.find((x) => x.owner === m.owner)!
        return { owner: m.owner, data: Uint8Array.from(Buffer.from(c.signature!.slice(2 + 2 * 97), 'hex')), contract: true }
      }),
    )
    await chain.execute(chain.deployer, safe, tx, blob)
    expect(await chain.nonce(safe)).toBe(1n)
    // a confirmation at a used nonce is refused; the ones kept stay
    expect(await writer.confirm(hash, contractSignature(a.owner, new Uint8Array(10))).catch(status)).toBe(422)
    expect((await service.transaction(hash)).confirmations).toHaveLength(4)
  })

  it('refuses what doesn’t count', async () => {
    const t1 = safeTx({ to: RECIPIENT, nonce: 1n })
    const h1 = (await safeTxHash(chain.client, safe, t1)).toLowerCase() as Hex
    const good = signed(a, safe, t1)
    // another hash than the fields give, a signature of someone else than the sender
    expect(await writer.propose(safe, t1, `0x${'11'.repeat(32)}`, a.owner, good).catch(status)).toBe(422)
    expect(await writer.propose(safe, t1, h1, b.owner, good).catch(status)).toBe(422)
    // a damaged one: the owner contract refuses it
    const bad = (good.slice(0, -2) + (good.endsWith('00') ? '01' : '00')) as Hex
    const res = await fetch(`${base}/v2/safes/${safe}/multisig-transactions/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: t1.to, value: '0', data: null, operation: 0, safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: 1, contractTransactionHash: h1, sender: a.owner, signature: bad }),
    })
    expect(res.status).toBe(422)
    expect((await res.json()).error).toMatch(/doesn’t count/)
    expect(await service.atNonce(safe, 1)).toEqual([])

    await writer.propose(safe, t1, h1, a.owner, good)
    // not an owner; no such transaction; too large; an unknown form
    expect(await writer.confirm(h1, await stranger.sign({ hash: h1 })).catch(status)).toBe(422)
    expect(await writer.confirm(`0x${'22'.repeat(32)}`, await plain(h1)).catch(status)).toBe(404)
    expect(await writer.confirm(h1, contractSignature(b.owner, new Uint8Array(9_000))).catch(status)).toBe(413)
    expect(await writer.confirm(h1, `0x${'00'.repeat(64)}05`).catch(status)).toBe(422)
    expect((await service.transaction(h1)).confirmations).toHaveLength(1)

    // nonces: used, and more than queueAhead past the Safe's
    const used = safeTx({ to: RECIPIENT, nonce: 0n, value: 1n })
    const hu = (await safeTxHash(chain.client, safe, used)) as Hex
    expect(await writer.propose(safe, used, hu, a.owner, signed(a, safe, used)).catch(status)).toBe(422)
    const far = safeTx({ to: RECIPIENT, nonce: 1n + BigInt(DEFAULT_LIMITS.queueAhead) + 1n })
    const hf = (await safeTxHash(chain.client, safe, far)) as Hex
    expect(await writer.propose(safe, far, hf, eoa.address, await eoa.sign({ hash: hf })).catch(status)).toBe(422)

    // at one nonce: at most queuePerNonce transactions, queuePerOwnerPerNonce of one owner; a
    // cancel apart, one of an owner
    const by = async (who: 'a' | 'b' | 'eoa', t: SafeTx) => {
      const h = localSafeTxHash(chainId, safe, t)
      const sig = who === 'eoa' ? await eoa.sign({ hash: h }) : signed(who === 'a' ? a : b, safe, t)
      const owner = who === 'eoa' ? eoa.address : (who === 'a' ? a : b).owner
      return writer.propose(safe, t, h, owner, sig).then(() => 201, (e) => [status(e), (e as Error).message])
    }
    const at1 = (v: bigint) => safeTx({ to: RECIPIENT, nonce: 1n, value: v })
    expect(DEFAULT_LIMITS.queuePerNonce).toBe(5)
    expect(DEFAULT_LIMITS.queuePerOwnerPerNonce).toBe(2)
    // a's t1 is there already (a Winterlock member signs two versions at a nonce at most: t1 and a cancel)
    expect(await by('eoa', at1(1n))).toBe(201)
    expect(await by('eoa', at1(2n))).toBe(201)
    expect(await by('eoa', at1(3n))).toEqual([409, expect.stringMatching(/queuePerOwnerPerNonce/)])
    expect(await by('b', at1(4n))).toBe(201)
    expect(await by('b', at1(5n))).toBe(201)
    expect(await by('eoa', at1(6n))).toEqual([409, expect.stringMatching(/queuePerNonce\b/)])
    // the nonce is full of proposals, and still takes a cancel, one an owner
    const cancel = safeTx({ to: safe, nonce: 1n })
    expect(isCancel(safe, cancel)).toBe(true)
    expect(await by('a', cancel)).toBe(201)
    expect(await by('eoa', safeTx({ to: safe, nonce: 1n, baseGas: 1n }))).toBe(201)
    expect(await by('eoa', safeTx({ to: safe, nonce: 1n, baseGas: 2n }))).toEqual([409, expect.stringMatching(/queueCancelsPerOwnerPerNonce/)])
    // the same cancel from another owner is a confirmation of it
    expect(await by('eoa', cancel)).toBe(201)
    const limits = (await (await fetch(base.replace(/\/queue\/.*$/, '/'))).json()).queueLimits
    expect(limits).toMatchObject({ perNonce: 5, perOwnerPerNonce: 2, cancelsApart: true, cancelsPerOwnerPerNonce: 1 })
  })

  it('answers 429 with Retry-After over the rate limit', async () => {
    const limited = relayer({ ...r.config, limits: { ...r.config.limits, queueWritesPerIp: 1 } }, new Map([[chainId, chain.client]]))
    const h = server(limited, () => {})
    await new Promise<void>((ok) => h.listen(0, '127.0.0.1', ok))
    const url = `http://127.0.0.1:${(h.address() as AddressInfo).port}/queue/${chainId}/api/v1/multisig-transactions/0x${'33'.repeat(32)}/confirmations/`
    const first = await fetch(url, { method: 'POST', body: JSON.stringify({ signature: '0x' }) })
    const second = await fetch(url, { method: 'POST', body: JSON.stringify({ signature: '0x' }) })
    h.close()
    limited.store.close()
    expect(first.status).toBe(404)
    expect(second.status).toBe(429)
    expect(second.headers.get('retry-after')).toBe('60')
  })

  it('pages and filters as Safe’s service does', async () => {
    const all = await service.inRange(safe, 0, 10)
    expect(all.map((t) => Number(t.nonce))).toEqual([0, 1, 1, 1, 1, 1, 1, 1])
    expect(all[0].isExecuted).toBe(false) // executed by someone else than this relayer: the app's chain scan finds it
    const first = await (await fetch(`${base}/v2/safes/${safe}/multisig-transactions/?nonce__gte=0&ordering=nonce&limit=2`)).json()
    expect(first.count).toBe(8)
    expect(first.results).toHaveLength(2)
    expect(first.previous).toBe(null)
    const next = new URL(first.next)
    expect(next.searchParams.get('offset')).toBe('2')
    expect(next.pathname.replace(/^.*\/api/, '')).toBe(`/v2/safes/${safe}/multisig-transactions/`)
    const last = await (await fetch(`${base}/v2/safes/${safe}/multisig-transactions/?nonce__gte=0&ordering=nonce&limit=2&offset=6`)).json()
    expect(last.next).toBe(null)
    const newest = await (await fetch(`${base}/v2/safes/${safe}/multisig-transactions/`)).json()
    expect(Number(newest.results[0].nonce)).toBe(1)
    expect((await fetch(`${base}/v2/safes/${safe}/multisig-transactions/?executed=maybe`)).status).toBe(400)
    expect((await fetch(`${base}/v2/safes/${safe}/elsewhere/`)).status).toBe(404)
    expect((await fetch(`${base.replace(`/queue/${chainId}/`, '/queue/1/')}/v2/safes/${safe}/multisig-transactions/`)).status).toBe(400)
  })
})

describe('hand-ins', () => {
  let safe: Address
  let m: AdminMember

  beforeAll(async () => {
    m = new AdminMember('browser')
    safe = await chain.safe([m.owner], 1)
    await m.enrol(chain, safe)
    await chain.tokens(safe, USDC(50))
  })

  it('a transaction handed in is in the list, and executed once included', async () => {
    const q = await quote(r, { chainId, safe, to: chain.contracts.token, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [RECIPIENT, USDC(1)] }) })
    const tx = p.safeTx(q.safeTx)
    const blob = signatures(chainId, safe, tx, [m])
    const rec = await handIn(r, { chainId, safe, safeTx: q.safeTx, signatures: blob })
    let t = await service.transaction(rec.id)
    expect(t.proposer).toBe(null)
    expect(t.confirmations!.map((c) => c.owner)).toEqual([m.owner])
    expect(t.isExecuted).toBe(false)
    expect(splitBlob(blob)).toEqual([t.confirmations![0].signature])

    await until(rec.id, 'waiting')
    const done = await until(rec.id, 'sent')
    expect(done.status).toBe('included')
    t = await service.transaction(rec.id)
    expect(t.isExecuted).toBe(true)
    expect(t.isSuccessful).toBe(true)
    expect(t.transactionHash).toBe(done.txHash)
    expect((t as unknown as { signatures: Hex }).signatures).toBe(blob)
    expect(await service.pending(safe, Number(await chain.nonce(safe)))).toEqual([])
  })

  it('keeps the signatures of a hand-in that is refused after them', async () => {
    const n = await chain.nonce(safe)
    // a refund that doesn't pay this relayer: refused, but its signature was given out
    const tx = safeTx({ to: RECIPIENT, nonce: n })
    const id = (await safeTxHash(chain.client, safe, tx)).toLowerCase() as Hex
    const blob = signatures(chainId, safe, tx, [m])
    await expect(handIn(r, { chainId, safe, safeTx: p.safeTxJson(tx), signatures: blob })).rejects.toBeInstanceOf(Refused)
    expect(r.store.get(id)).toBeUndefined()
    const t = await service.transaction(id)
    expect(t.confirmations!.map((c) => c.owner)).toEqual([m.owner])
    // one that doesn't count is not kept
    const other = safeTx({ to: RECIPIENT, nonce: n, value: 7n })
    const oid = (await safeTxHash(chain.client, safe, other)).toLowerCase() as Hex
    await expect(handIn(r, { chainId, safe, safeTx: p.safeTxJson(other), signatures: blob })).rejects.toBeInstanceOf(Refused)
    expect(await service.transaction(oid).catch(status)).toBe(404)
  })

  it('backfills hand-ins from before the queue', async () => {
    const n = await chain.nonce(safe)
    const tx = safeTx({ to: RECIPIENT, nonce: n + 1n })
    const id = (await safeTxHash(chain.client, safe, tx)).toLowerCase() as Hex
    const blob = signatures(chainId, safe, tx, [m])
    r.store.put({ id, chain: chainId, safe, tx, signatures: blob, currency: 'USDC', status: 'waiting', reason: '', fromBlock: 0n, debt: 0n, debtSetups: [] })
    expect(r.store.queueTx(chainId, id)).toBeUndefined()
    expect(await backfill(r)).toBe(1)
    expect(await backfill(r)).toBe(0)
    expect(r.store.queueSigs(chainId, id).map((s) => [s.owner, s.type])).toEqual([[m.owner, 'CONTRACT_SIGNATURE']])
  })
})

describe('limits before work (the denial-of-service review)', () => {
  let safe: Address
  /** A server on `r`'s store and chain with other limits, and the queue's base URL there. */
  async function serve(limits: Partial<Config['limits']>, client?: PublicClient, log: (m: string) => void = () => {}): Promise<{ url: string; close: () => void }> {
    const other: Relayer = { ...r, config: { ...r.config, limits: { ...r.config.limits, ...limits } }, chains: client ? new Map([[chainId, { ...r.chains.get(chainId)!, client }]]) : r.chains }
    const h = server(other, log)
    await new Promise<void>((ok) => h.listen(0, '127.0.0.1', ok))
    return { url: `http://127.0.0.1:${(h.address() as AddressInfo).port}/queue/${chainId}/api`, close: () => h.close() }
  }
  /** A proposal of `tx` for `at`, signed by the ordinary key, as the app's client sends it. */
  const body = async (at: Address, tx: SafeTx, hash = localSafeTxHash(chainId, at, tx)) =>
    JSON.stringify({ ...p.safeTxJson(tx), data: tx.data === '0x' ? null : tx.data, nonce: Number(tx.nonce), contractTransactionHash: hash, sender: eoa.address, signature: await eoa.sign({ hash }) })
  const post = (url: string, at: Address, b: string) => fetch(`${url}/v2/safes/${at}/multisig-transactions/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: b })

  beforeAll(async () => {
    safe = await chain.safe([a.owner, eoa.address], 1)
    await a.enrol(chain, safe)
  })

  it('serves only Safe’s own proxy and singleton', async () => {
    const tx = safeTx({ to: RECIPIENT, nonce: 0n })
    // the singleton's code at an address of its own: it answers as a Safe, but isn't a proxy
    const look = getAddress(`0x${'5a'.repeat(20)}`)
    const code = await chain.client.getCode({ address: chain.contracts.singleton })
    await chain.client.request({ method: 'anvil_setCode' as never, params: [look, code] as never })
    expect((await post(base, look, await body(look, tx))).status).toBe(404)
    // a real proxy whose singleton is something else
    const moved = await chain.safe([a.owner, eoa.address], 1)
    await chain.client.request({ method: 'anvil_setStorageAt' as never, params: [moved, '0x0', padHex(chain.contracts.token, { size: 32 })] as never })
    expect((await post(base, moved, await body(moved, tx))).status).toBe(404)
    // more owners than the relayer reads
    const many = Array.from({ length: MAX_OWNERS }, (_, i) => getAddress(padHex(toHex(i + 0x100), { size: 20 })))
    const crowd = await chain.safe([a.owner, ...many], 1)
    const res = await post(base, crowd, await body(crowd, tx))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toMatch(/at most 32 owners/)
    // and the hash is checked before the chain is asked
    expect((await post(base, safe, await body(safe, tx, `0x${'44'.repeat(32)}`))).status).toBe(422)
  })

  it('splits a hand-in no further than the Safe has owners, and caps its size', async () => {
    const part = `${'11'.repeat(64)}1b`
    expect(splitBlob(`0x${part.repeat(2_000)}`, 2)).toHaveLength(2)
    const tx = safeTx({ to: RECIPIENT, nonce: 0n })
    const huge = `0x${part.repeat(Math.ceil((2 * DEFAULT_LIMITS.queueSignatureBytes) / 65) + 1)}`
    const e = await handIn(r, { chainId, safe, safeTx: p.safeTxJson(tx), signatures: huge }).catch((x) => x)
    expect(e).toBeInstanceOf(Refused)
    expect(e.status).toBe(413)
  })

  it('counts a Safe’s write limit only for writes it takes', async () => {
    const s = await serve({ queueWritesPerSafe: 1 })
    try {
      // anyone's refused writes naming the Safe don't use it up
      for (let i = 0; i < 3; i++) expect((await post(s.url, safe, await body(safe, safeTx({ to: RECIPIENT, nonce: 0n }), `0x${'55'.repeat(32)}`))).status).toBe(422)
      expect((await post(s.url, safe, await body(safe, safeTx({ to: RECIPIENT, nonce: 0n, value: 1n })))).status).toBe(201)
      expect((await post(s.url, safe, await body(safe, safeTx({ to: RECIPIENT, nonce: 0n, value: 2n })))).status).toBe(429)
    } finally {
      s.close()
    }
  })

  it('keeps a Safe’s pending transactions under its room: a smaller one while the relayer hasn’t served it', async () => {
    // each row costs QUEUE_TX_ROW or QUEUE_SIG_ROW besides its bytes
    const s = await serve({ queueBytesPerNewSafe: r.store.queueBytesFrom(chainId, safe, 0n) + 1_800 })
    try {
      const res = await post(s.url, safe, await body(safe, safeTx({ to: RECIPIENT, nonce: 1n, data: `0x${'ab'.repeat(300)}` })))
      expect(res.status).toBe(409)
      expect((await post(s.url, safe, await body(safe, safeTx({ to: RECIPIENT, nonce: 1n, data: `0x${'ab'.repeat(100)}` })))).status).toBe(201)
    } finally {
      s.close()
    }
  })

  it('counts a repeat of what it keeps for the client alone, not for the Safe', async () => {
    const t = safeTx({ to: RECIPIENT, nonce: 2n, value: 9n })
    const again = await body(safe, t)
    expect((await post(base, safe, again)).status).toBe(201)
    const s = await serve({ queueWritesPerSafe: 1, handInsPerSafe: 1 })
    try {
      // kept signatures are public: posting one again stores nothing and uses up nothing
      for (let i = 0; i < 3; i++) expect((await post(s.url, safe, again)).status).toBe(201)
      expect((await post(s.url, safe, await body(safe, safeTx({ to: RECIPIENT, nonce: 3n, value: 10n })))).status).toBe(201)
      expect((await post(s.url, safe, await body(safe, safeTx({ to: RECIPIENT, nonce: 4n, value: 11n })))).status).toBe(429)
      // a hand-in already known, whose fields are public, again and again
      const h = safeTx({ to: RECIPIENT, nonce: 0n, value: 12n })
      const id = localSafeTxHash(chainId, safe, h).toLowerCase() as Hex
      r.store.put({ id, chain: chainId, safe, tx: h, signatures: await eoa.sign({ hash: id }), currency: 'USDC', status: 'waiting', reason: '', fromBlock: 0n, debt: 0n, debtSetups: [] })
      const handInUrl = s.url.replace(/\/queue\/.*$/, '/transactions')
      const known = JSON.stringify({ chainId, safe, safeTx: p.safeTxJson(h), signatures: await eoa.sign({ hash: id }) })
      for (let i = 0; i < 3; i++) expect((await fetch(handInUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: known })).status).toBe(200)
    } finally {
      s.close()
    }
  })

  it('takes no copies of a kept signature that anyone could make', async () => {
    const t = safeTx({ to: RECIPIENT, nonce: 5n, value: 15n })
    const h = localSafeTxHash(chainId, safe, t)
    await writer.propose(safe, t, h, eoa.address, await plain(h))
    // an ordinary key's twin: (r, n - s, the other v) recovers to the same owner
    const sig = await plain(h)
    const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
    const twin = `${sig.slice(0, 66)}${(n - BigInt(`0x${sig.slice(66, 130)}`)).toString(16).padStart(64, '0')}${sig.endsWith('1b') ? '1c' : '1b'}` as Hex
    await writer.confirm(h, twin) // taken as a repeat: 201, nothing stored
    expect((await service.transaction(h)).confirmations).toHaveLength(1)
    // a Winterlock owner's signature with bytes above the Safe's address in its third word
    const ok = a.sign(chainId, safe, t)
    const bad = Uint8Array.from(ok)
    bad[64] = 1
    expect(await writer.confirm(h, contractSignature(a.owner, bad)).catch(status)).toBe(422)
    await writer.confirm(h, contractSignature(a.owner, ok))
    expect((await service.transaction(h)).confirmations).toHaveLength(2)
  })

  it('keeps a Safe to a budget of bytes a day, history too', async () => {
    const s = await serve({ queueBytesPerSafePerDay: r.store.queueBytesToday(chainId, safe) + 1_000 })
    try {
      const res = await post(s.url, safe, await body(safe, safeTx({ to: RECIPIENT, nonce: 6n, value: 16n })))
      expect(res.status).toBe(409)
      expect((await res.json()).error).toMatch(/a day/)
    } finally {
      s.close()
    }
  })

  it('answers 503 with an ALERT line once requests used their node calls', async () => {
    const lines: string[] = []
    // a budget of one call a minute, used already
    const budget = new CallBudget(1, 0)
    budget.take()
    const s = await serve({}, clientFor({ ...r.chains.get(chainId)!.config, rpcUrl: chain.url }, budget), (m) => lines.push(m))
    try {
      for (let i = 0; i < 2; i++) {
        const res = await post(s.url, safe, await body(safe, safeTx({ to: RECIPIENT, nonce: 12n, value: 17n })))
        expect(res.status).toBe(503)
        expect(res.headers.get('retry-after')).toBe('60')
      }
      expect(lines.filter((x) => x.startsWith('ALERT: requests used the node calls'))).toHaveLength(1) // once per five minutes
    } finally {
      s.close()
    }
  })

  it('refuses a hand-in whose signature it can’t list', async () => {
    const t = safeTx({ to: RECIPIENT, nonce: 7n, value: 13n })
    const h = localSafeTxHash(chainId, safe, t)
    await writer.propose(safe, t, h, eoa.address, await plain(h))
    // the same key again, in the eth_sign form: past one signature an owner, the queue can't keep it
    const tight: Relayer = { ...r, config: { ...r.config, limits: { ...r.config.limits, queueSigsPerOwner: 1 } } }
    const e = await handIn(tight, { chainId, safe, safeTx: p.safeTxJson(t), signatures: await ethSign(h) }).catch((x) => x)
    expect(e).toBeInstanceOf(Refused)
    expect(e.status).toBe(409)
  })

  it('refuses a hand-in with a Winterlock owner’s signature not in its one form', async () => {
    const t = safeTx({ to: RECIPIENT, nonce: 4n, value: 22n })
    const bad = a.sign(chainId, safe, t)
    bad[64] = 1
    const e = await handIn(r, { chainId, safe, safeTx: p.safeTxJson(t), signatures: contractSignature(a.owner, bad) }).catch((x) => x)
    expect(e).toBeInstanceOf(Refused)
    expect(e.status).toBe(422)
  })

  it('checks its rooms again right before it stores: requests that came together don’t pass them all', async () => {
    // a Winterlock owner's signature is asked of the chain, so both requests are past the first
    // check before either is stored
    const s = await serve({ queuePerOwnerPerNonce: 1 })
    try {
      const ofA = (t: SafeTx) => {
        const h = localSafeTxHash(chainId, safe, t)
        return JSON.stringify({ ...p.safeTxJson(t), data: null, nonce: Number(t.nonce), contractTransactionHash: h, sender: a.owner, signature: signed(a, safe, t) })
      }
      // a member signs nonces 0 to 7, two versions of each at most
      const bodies = [ofA(safeTx({ to: RECIPIENT, nonce: 6n, value: 20n })), ofA(safeTx({ to: RECIPIENT, nonce: 6n, value: 21n }))]
      const codes = await Promise.all(bodies.map((b) => post(s.url, safe, b).then((x) => x.status)))
      expect(codes.sort()).toEqual([201, 409])
      expect(r.store.queueAtNonce(chainId, safe, 6n).filter((x) => x.proposer === a.owner)).toHaveLength(1)
    } finally {
      s.close()
    }
  })

  it('gives Safes it hasn’t served a share of the queue’s file, no more', async () => {
    const s = await serve({ queueNewSafesPercent: 0 })
    try {
      const res = await post(s.url, safe, await body(safe, safeTx({ to: RECIPIENT, nonce: 8n, value: 14n })))
      expect(res.status).toBe(507)
      expect(r.store.queueUsage(chainId).unserved).toBeGreaterThan(0)
    } finally {
      s.close()
    }
  })

  it('takes every official proxy, the old ones too, and the singletons of v1.3.0 to v1.5.0', () => {
    const sepolia = officialSafes(11155111)
    expect(Object.values(sepolia.proxies).sort()).toEqual(['1.0.0', '1.1.1', '1.3.0', '1.4.1', '1.5.0'])
    expect(new Set(sepolia.singletons.map((x) => x.version))).toEqual(new Set(['1.3.0', '1.4.1', '1.5.0']))
    expect(sepolia.singletons.map((x) => x.address)).toContain(getAddress('0x29fcB43b46531BcA003ddC8FCB67FFE91900C762'))
  })

  it('puts a ceiling on Safes it hasn’t served, and lets served ones pass', async () => {
    const s = await serve({ unknownSafesPerMinute: 1 })
    const tx = safeTx({ to: RECIPIENT, nonce: 0n })
    try {
      const one = getAddress(`0x${'61'.repeat(20)}`)
      const two = getAddress(`0x${'62'.repeat(20)}`)
      expect((await post(s.url, one, await body(one, tx))).status).toBe(404)
      const busy = await post(s.url, two, await body(two, tx))
      expect(busy.status).toBe(503)
      expect(busy.headers.get('retry-after')).toBe('60')
      // a Safe whose transaction this relayer sent
      const id = `0x${'66'.repeat(32)}` as Hex
      r.store.put({ id, chain: chainId, safe, tx, signatures: '0x', currency: 'USDC', status: 'included', reason: '', fromBlock: 0n, debt: 0n, debtSetups: [] })
      expect(r.store.knowsSafe(chainId, safe)).toBe(true)
      expect((await post(s.url, safe, await body(safe, safeTx({ to: RECIPIENT, nonce: 9n })))).status).toBe(201)
    } finally {
      s.close()
    }
  })

  it('lets go of the data of transactions at a used nonce after queueKeepDataDays, and keeps their signatures', async () => {
    // a proposal with data at the Safe's nonce; then another transaction executes that nonce
    const n = await chain.nonce(safe)
    const lost = safeTx({ to: RECIPIENT, nonce: n, data: `0x${'ef'.repeat(40)}` })
    const hLost = localSafeTxHash(chainId, safe, lost)
    expect((await post(base, safe, await body(safe, lost))).status).toBe(201)
    const other = safeTx({ to: RECIPIENT, nonce: n, value: 0n })
    await chain.execute(chain.wallets[0], safe, other, await eoa.sign({ hash: localSafeTxHash(chainId, safe, other) }))
    expect(await chain.nonce(safe)).toBe(n + 1n)
    const t0 = Date.now()
    expect(await prune(r, () => {}, t0)).toBe(0) // the nonce is marked used now, its data kept
    expect((await service.transaction(hLost)).data).toBe(`0x${'ef'.repeat(40)}`)
    expect(await prune(r, () => {}, t0 + (DEFAULT_LIMITS.queueKeepDataDays + 1) * 86_400_000)).toBeGreaterThan(0)
    const t = (await service.transaction(hLost)) as unknown as { data: Hex | null; dataDropped?: boolean; confirmations: unknown[] }
    expect(t.data).toBe(null)
    expect(t.dataDropped).toBe(true)
    expect(t.confirmations).toHaveLength(1)
  })

  it('takes its turn checking a Safe that doesn’t answer nonce(), and leaves the others theirs', async () => {
    // a row for an address without code: nonce() doesn't answer there, and the node is fine
    const mute = getAddress(`0x${'5a'.repeat(20)}`)
    r.store.queuePut({ hash: `0x${'5a'.repeat(32)}`, chain: chainId, safe: mute, tx: safeTx({ to: RECIPIENT, nonce: 0n, data: '0x01' }), threshold: 1 }, [])
    // and an open row with data of the Safe, checked in the test before
    r.store.queuePut({ hash: `0x${'5b'.repeat(32)}`, chain: chainId, safe, tx: safeTx({ to: RECIPIENT, nonce: 15n, data: '0x02' }), threshold: 1 }, [])
    expect(r.store.queueToCheck(chainId, 2)).toEqual([mute, safe])
    // one Safe a run: the mute one, checked now, so the other comes first at the next
    await prune(r, () => {}, Date.now() + 400 * 86_400_000, 1)
    expect(r.store.queueToCheck(chainId, 2)).toEqual([safe, mute])
  })

  it('answers 503 with Retry-After when its node fails', async () => {
    const dead = createPublicClient({ transport: httpTransport('http://127.0.0.1:9', { retryCount: 0, timeout: 2_000 }) }) as PublicClient
    const s = await serve({}, dead)
    try {
      const res = await post(s.url, safe, await body(safe, safeTx({ to: RECIPIENT, nonce: 3n })))
      expect(res.status).toBe(503)
      expect(res.headers.get('retry-after')).toBe('30')
    } finally {
      s.close()
    }
  })
})

describe('the database', () => {
  it('is on disk when a write is answered, and keeps what it took', () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-'))
    try {
      const path = join(dir, 'relayer.sqlite')
      const s1 = new Store(path)
      expect((s1.db.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous).toBe(2)
      const tx = safeTx({ to: RECIPIENT, nonce: 3n })
      const hash = `0x${'ab'.repeat(32)}` as Hex
      const safe = getAddress(`0x${'12'.repeat(20)}`)
      // a new transaction (no data: it counts as one byte) and its signature
      expect(s1.queuePut({ hash, chain: 1, safe, tx, proposer: eoa.address, threshold: 2 }, [{ owner: eoa.address, signature: `0x${'01'.repeat(65)}`, type: 'EOA' }], { unserved: true })).toBe(QUEUE_TX_ROW + 65 + QUEUE_SIG_ROW)
      // each chain's queue in a file of its own, on disk at once
      expect((s1.db.prepare('PRAGMA q1.synchronous').get() as { synchronous: number }).synchronous).toBe(2)
      expect(existsSync(join(dir, 'relayer-queue-1.sqlite'))).toBe(true)
      // again, with another threshold and a second signature: the transaction stays as it was
      expect(s1.queuePut({ hash, chain: 1, safe, tx, threshold: 5 }, [{ owner: eoa.address, signature: `0x${'01'.repeat(65)}`, type: 'EOA' }, { owner: eoa.address, signature: `0x${'02'.repeat(65)}`, type: 'ETH_SIGN' }])).toBe(65 + QUEUE_SIG_ROW)
      // a repeat stores nothing
      expect(s1.queuePut({ hash, chain: 1, safe, tx, threshold: 2 }, [{ owner: eoa.address, signature: `0x${'01'.repeat(65)}`, type: 'EOA' }], { unserved: true })).toBe(0)
      expect(s1.queueUsage(1).unserved).toBe(QUEUE_TX_ROW + 65 + QUEUE_SIG_ROW)
      expect(s1.queueBytesToday(1, safe)).toBe(QUEUE_TX_ROW + 2 * (65 + QUEUE_SIG_ROW))
      s1.close()
      const s2 = new Store(path)
      expect(s2.queueTx(1, hash)).toMatchObject({ threshold: 2, proposer: eoa.address, safe })
      expect(s2.queueTx(11155111, hash)).toBeUndefined()
      expect(s2.queueSigs(1, hash).map((s) => s.type)).toEqual(['EOA', 'ETH_SIGN'])
      expect(s2.queuePage(1, safe, { from: 0, to: 100, desc: false, limit: 10, offset: 0, maxBytes: 1_000 }).rows.map((x) => toHex(x.tx.tx.nonce))).toEqual(['0x3'])
      expect(s2.queueBytesFrom(1, safe, 3n)).toBe(QUEUE_TX_ROW + 2 * (65 + QUEUE_SIG_ROW))
      expect(s2.queueBytesFrom(1, safe, 4n)).toBe(0)
      s2.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('chooses a page’s rows by their size before it loads them', () => {
    const s = new Store(':memory:')
    const safe = getAddress(`0x${'12'.repeat(20)}`)
    for (let i = 0; i < 5; i++) s.queuePut({ hash: toHex(i + 1, { size: 32 }), chain: 1, safe, tx: safeTx({ to: RECIPIENT, nonce: BigInt(i), data: `0x${'cd'.repeat(1_000)}` }), threshold: 1 }, [])
    const o = { from: 0, to: 100, desc: false, limit: 10, offset: 0 }
    expect(s.queuePage(1, safe, { ...o, maxBytes: 2_500 }).rows).toHaveLength(2)
    expect(s.queuePage(1, safe, { ...o, maxBytes: 10 }).rows).toHaveLength(1) // one at least
    expect(s.queuePage(1, safe, { ...o, maxBytes: 2_500 }).count).toBe(5)
    s.close()
  })

  it('refuses writes once the queue’s file is full, and keeps the relayer’s own records apart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-'))
    try {
      const s = new Store(join(dir, 'relayer.sqlite'), 128 * 1024)
      const safe = getAddress(`0x${'12'.repeat(20)}`)
      let refused: unknown
      for (let i = 0; i < 100 && !refused; i++) {
        const tx = safeTx({ to: RECIPIENT, nonce: BigInt(i), data: `0x${'cd'.repeat(8_000)}` })
        try {
          s.queuePut({ hash: toHex(i + 1, { size: 32 }), chain: 1, safe, tx, threshold: 1 }, [])
        } catch (e) {
          refused = e
        }
      }
      expect(refused).toBeInstanceOf(Refused)
      expect((refused as Refused).status).toBe(507)
      // the relayer's own tables are in the other file, with room
      s.put({ id: `0x${'77'.repeat(32)}`, chain: 1, safe, tx: safeTx({ to: RECIPIENT, nonce: 0n }), signatures: '0x', currency: 'USDC', status: 'waiting', reason: '', fromBlock: 0n, debt: 0n, debtSetups: [] })
      s.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
