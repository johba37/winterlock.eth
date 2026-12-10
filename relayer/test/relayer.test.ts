// The relayer end to end on a local chain: quote, signatures by the app's core, hand-in, sending,
// status; and the cases of the design page: someone else sends first, the call fails, the Safe
// can't pay, a changed refund field, gas too dear, a later nonce, a Safe without our owner.

import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { type Address, type Hex, encodeFunctionData, getAddress, parseEther, zeroAddress } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ERC20_ABI, type SafeTx } from '../../app/src/lib/safe.ts'
import { type Config, DEFAULT_LIMITS, DEFAULT_SETUP, MAINNET_RULES } from '../src/config.ts'
import { handIn } from '../src/handin.ts'
import * as p from '../src/parse.ts'
import { type Quote, quote } from '../src/quote.ts'
import { type Relayer, relayer } from '../src/relayer.ts'
import { Sender } from '../src/sender.ts'
import { server } from '../src/server.ts'
import { mostPaid } from '../src/terms.ts'
import { ANVIL_KEYS, LocalChain, AdminMember, signatures } from './local.ts'

const RECIPIENT = getAddress('0x000000000000000000000000000000000000bEEF')
const ETH_USD = 1_443_00000000n
const USDC = (dollars: number) => BigInt(Math.round(dollars * 1e6))

let chain: LocalChain
let r: Relayer
let sender: Sender
let chainId: number
let member: AdminMember
let feeAccount: Address
let other: AdminMember

const txOf = (q: Quote): SafeTx => p.safeTx(q.safeTx)
const transfer = (to: Address, amount: bigint) => encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [to, amount] })

/** A 1-of-1 Safe of `m` with a tree enrolled, holding `usdc` of the test token and `eth`. */
async function safeOf(m: AdminMember, usdc: bigint, eth: bigint): Promise<Address> {
  const safe = await chain.safe([m.owner], 1)
  await m.enrol(chain, safe)
  if (usdc) await chain.tokens(safe, usdc)
  if (eth) await chain.send(chain.deployer, safe, '0x', eth)
  return safe
}

/** Runs the sender until `id` leaves `status`, at most `n` passes. */
async function until(id: Hex, status: string, n = 5) {
  for (let i = 0; i < n && r.store.get(id)?.status === status; i++) await sender.tick()
  return r.store.get(id)!
}

beforeAll(async () => {
  chain = await LocalChain.start()
  chainId = await chain.client.getChainId()
  feeAccount = privateKeyToAccount(ANVIL_KEYS[2]).address
  const config: Config = {
    host: '127.0.0.1',
    port: 0,
    db: ':memory:',
    // anvil's second account sends: a funded ordinary account
    senderKey: ANVIL_KEYS[1],
    feeAccount,
    pricing: { feeUsd: 500_000n, gasFactorPercent: 200n },
    keepUsd: 500_000n,
    maxWaitSeconds: 3600,
    trustProxy: false,
    limits: { ...DEFAULT_LIMITS, quotesPerSafe: 1000, quotesPerIp: 1000, handInsPerIp: 1000, handInsPerSafe: 1000 },
    setup: DEFAULT_SETUP,
    chains: new Map([
      [chainId, { id: chainId, name: 'local', rpcUrl: chain.url, usdc: chain.contracts.token, ethUsd: { fixed: ETH_USD }, simulator: chain.contracts.simulator, gasRules: MAINNET_RULES, pollMs: 50, safes: chain.safes }],
    ]),
  }
  r = relayer(config)
  sender = new Sender(r, r.chains.get(chainId)!, { log: () => {} })
  member = new AdminMember('browser')
  other = new AdminMember('browser')
}, 600_000)

afterAll(() => {
  r?.store.close()
  chain?.stop()
})

describe('a Safe whose only owner is a Winterlock owner', () => {
  let safe: Address

  beforeAll(async () => {
    safe = await safeOf(member, USDC(100), 0n)
  })

  it('pays one total in USDC for a token transfer, and the relayer sends it', async () => {
    const q = await quote(r, { chainId, safe, to: chain.contracts.token, data: transfer(RECIPIENT, USDC(1)) })
    expect(q.currency).toBe('USDC')
    expect(q.token).toBe(chain.contracts.token)
    expect(q.safeTx.refundReceiver).toBe(feeAccount)
    expect(q.safeTx.gasPrice).toBe('1')
    expect(q.safeTx.nonce).toBe('0')
    expect(BigInt(q.total)).toBe(mostPaid(txOf(q)))
    expect(BigInt(q.total)).toBeGreaterThan(500_000n)
    expect(q.totalText).toMatch(/^\d+\.\d+ USDC$/)

    const tx = txOf(q)
    const rec = await handIn(r, { chainId, safe, safeTx: q.safeTx, signatures: signatures(chainId, safe, tx, [member]) })
    expect(rec.id).toBe(q.safeTxHash.toLowerCase())
    expect(rec.status).toBe('waiting')

    const before = await chain.tokenBalance(feeAccount)
    const sent = await until(rec.id, 'waiting')
    expect(sent.status).toBe('sent')
    const done = await until(rec.id, 'sent')
    expect(done.status).toBe('included')
    expect(done.callSuccess).toBe(true)
    expect(done.elsewhere).toBe(false)
    expect(await chain.nonce(safe)).toBe(1n)
    expect(await chain.tokenBalance(RECIPIENT)).toBe(USDC(1))

    // the Safe paid at most the total and at least baseGas; and more than the gas cost and the fee
    const paid = (await chain.tokenBalance(feeAccount)) - before
    expect(paid).toBe(done.payment)
    expect(paid).toBeLessThanOrEqual(BigInt(q.total))
    expect(paid).toBeGreaterThanOrEqual(tx.baseGas)
    const costUsd = (done.gasCost! * ETH_USD) / 10n ** 20n
    expect(paid).toBeGreaterThan(costUsd + 500_000n)
    const receipt = await chain.client.getTransactionReceipt({ hash: done.txHash! })
    console.log(`USDC refund: gas ${q.estimate.gas} quoted, ${receipt.gasUsed} used at ${receipt.effectiveGasPrice} wei; cost ${costUsd} millionths; paid ${paid} of ${q.total}`)
  })

  it('takes a transaction handed in twice once', async () => {
    const q = await quote(r, { chainId, safe, to: RECIPIENT, value: '0', data: '0x' })
    const sigs = signatures(chainId, safe, txOf(q), [member])
    const a = await handIn(r, { chainId, safe, safeTx: q.safeTx, signatures: sigs })
    const b = await handIn(r, { chainId, safe, safeTx: q.safeTx, signatures: sigs })
    expect(b.id).toBe(a.id)
    expect(b.createdAt).toBe(a.createdAt)
    expect((await until(a.id, 'waiting')).status).toBe('sent')
    expect((await until(a.id, 'sent')).status).toBe('included')
  })

  it('refuses a changed refund field: the signatures no longer hold', async () => {
    const q = await quote(r, { chainId, safe, to: chain.contracts.token, data: transfer(RECIPIENT, 1n) })
    const sigs = signatures(chainId, safe, txOf(q), [member])
    const raised = { ...q.safeTx, baseGas: (BigInt(q.safeTx.baseGas) + 1n).toString() }
    // AdminOwner reverts without data on a signature that doesn't count, so Safe's GS024 never shows
    await expect(handIn(r, { chainId, safe, safeTx: raised, signatures: sigs })).rejects.toThrow(/it would fail/)
  })

  it('refuses terms that aren’t its own', async () => {
    const q = await quote(r, { chainId, safe, to: RECIPIENT, data: '0x' })
    const elsewhere = { ...q.safeTx, refundReceiver: RECIPIENT }
    await expect(handIn(r, { chainId, safe, safeTx: elsewhere, signatures: '0x' + '00'.repeat(65) })).rejects.toThrow(/not to this relayer/)
    const cheap = { ...q.safeTx, baseGas: '1000', safeTxGas: '0' }
    await expect(handIn(r, { chainId, safe, safeTx: cheap, signatures: '0x' + '00'.repeat(65) })).rejects.toThrow(/fee/)
  })

  it('records an execution by someone else, who sent it first', async () => {
    const q = await quote(r, { chainId, safe, to: RECIPIENT, data: '0x' })
    const tx = txOf(q)
    const sigs = signatures(chainId, safe, tx, [member])
    const rec = await handIn(r, { chainId, safe, safeTx: q.safeTx, signatures: sigs })
    const before = await chain.tokenBalance(feeAccount)
    await chain.execute(chain.wallets[0], safe, tx, sigs)
    // the relayer is still paid: the receiver is named
    expect((await chain.tokenBalance(feeAccount)) - before).toBeGreaterThanOrEqual(tx.baseGas)
    const done = await until(rec.id, 'waiting')
    expect(done.status).toBe('included')
    expect(done.elsewhere).toBe(true)
    expect(done.reason).toMatch(/not sent by this relayer/)
  })

  it('refuses to quote a call that fails, and a Safe that can’t pay', async () => {
    await expect(quote(r, { chainId, safe, to: chain.contracts.token, data: transfer(RECIPIENT, USDC(1_000_000)) })).rejects.toThrow(/call fails/)
    await expect(quote(r, { chainId, safe, to: RECIPIENT, data: '0x', currency: 'ETH' })).rejects.toThrow(/too little ETH/)
  })

  it('waits while gas costs more than the refund covers, and sends when it doesn’t', async () => {
    const q = await quote(r, { chainId, safe, to: RECIPIENT, data: '0x' })
    const rec = await handIn(r, { chainId, safe, safeTx: q.safeTx, signatures: signatures(chainId, safe, txOf(q), [member]) })
    await chain.baseFee(BigInt(q.estimate.gasPrice) * 20n)
    await sender.tick()
    const waiting = r.store.get(rec.id)!
    expect(waiting.status).toBe('waiting')
    expect(waiting.reason).toMatch(/gas costs more/)
    await chain.baseFee(BigInt(q.estimate.gasPrice) / 2n)
    expect((await until(rec.id, 'waiting')).status).toBe('sent')
    expect((await until(rec.id, 'sent')).status).toBe('included')
  })

  it('keeps its fee where gas costs next to nothing in dollars: the total is then the fee and safeTxGas’s units', async () => {
    // ETH at a cent, so gas costs next to nothing in USDC, as on Sepolia: safeTxGas's units at 1 unit
    // per gas outweigh the gas part, and the total less safeTxGas would fall below the fee
    const chainConfig = { ...r.chains.get(chainId)!.config, ethUsd: { fixed: 1_000_000n } }
    const cheap = relayer({ ...r.config, db: ':memory:', chains: new Map([[chainId, chainConfig]]) }, new Map([[chainId, chain.client]]))
    const s = new Sender(cheap, cheap.chains.get(chainId)!, { log: () => {} })
    const q = await quote(cheap, { chainId, safe, to: RECIPIENT, data: '0x' })
    const tx = txOf(q)
    expect(q.currency).toBe('USDC')
    expect(tx.baseGas).toBeGreaterThanOrEqual(500_000n)
    expect(BigInt(q.total)).toBe(tx.baseGas + tx.safeTxGas)
    const rec = await handIn(cheap, { chainId, safe, safeTx: q.safeTx, signatures: signatures(chainId, safe, tx, [member]) })
    for (let i = 0; i < 6 && cheap.store.get(rec.id)!.status !== 'included'; i++) await s.tick()
    const done = cheap.store.get(rec.id)!
    cheap.store.close()
    expect(done.status, done.reason).toBe('included')
    expect(done.payment!).toBeGreaterThanOrEqual(500_000n)
    expect(done.payment!).toBeLessThanOrEqual(BigInt(q.total))
  })

  it('holds a later nonce until its turn', async () => {
    const n = await chain.nonce(safe)
    const q1 = await quote(r, { chainId, safe, to: RECIPIENT, data: '0x', nonce: (n + 1n).toString() })
    const later = await handIn(r, { chainId, safe, safeTx: q1.safeTx, signatures: signatures(chainId, safe, txOf(q1), [member]) })
    expect(later.status).toBe('waiting')
    expect(later.reason).toMatch(/nonce/)
    await sender.tick()
    expect(r.store.get(later.id)!.status).toBe('waiting')
    const q0 = await quote(r, { chainId, safe, to: RECIPIENT, data: '0x', nonce: n.toString() })
    const first = await handIn(r, { chainId, safe, safeTx: q0.safeTx, signatures: signatures(chainId, safe, txOf(q0), [member]) })
    expect((await until(first.id, 'waiting')).status).toBe('sent')
    expect((await until(first.id, 'sent')).status).toBe('included')
    expect((await until(later.id, 'waiting')).status).toBe('sent')
    expect((await until(later.id, 'sent')).status).toBe('included')
    expect(await chain.nonce(safe)).toBe(n + 2n)
  })
})

describe('a Safe that holds ETH and no USDC', () => {
  it('pays the same way in ETH', async () => {
    const safe = await safeOf(other, 0n, parseEther('0.05'))
    const q = await quote(r, { chainId, safe, to: RECIPIENT, value: parseEther('0.001').toString(), data: '0x' })
    expect(q.currency).toBe('ETH')
    expect(q.token).toBeNull()
    expect(q.safeTx.gasToken).toBe(zeroAddress)
    const tx = txOf(q)
    const rec = await handIn(r, { chainId, safe, safeTx: q.safeTx, signatures: signatures(chainId, safe, tx, [other]) })
    const before = await chain.client.getBalance({ address: feeAccount })
    expect((await until(rec.id, 'waiting')).status).toBe('sent')
    const done = await until(rec.id, 'sent')
    expect(done.status).toBe('included')
    const paid = (await chain.client.getBalance({ address: feeAccount })) - before
    expect(paid).toBe(done.payment)
    expect(paid).toBeLessThanOrEqual(BigInt(q.total))
    expect(paid).toBeGreaterThan(done.gasCost!)
    const receipt = await chain.client.getTransactionReceipt({ hash: done.txHash! })
    console.log(`ETH refund: gas ${q.estimate.gas} quoted, ${receipt.gasUsed} used at ${receipt.effectiveGasPrice} wei; paid ${paid} of ${q.total}`)
  })
})

describe('a Safe without a Winterlock owner', () => {
  it('is not served', async () => {
    const safe = await chain.safe([chain.deployer.account!.address], 1)
    await chain.tokens(safe, USDC(10))
    await expect(quote(r, { chainId, safe, to: RECIPIENT, data: '0x' })).rejects.toThrow(/Winterlock owner/)
  })
})

describe('the HTTP API', () => {
  let http: Server
  let base: string

  beforeAll(async () => {
    http = server(r, () => {})
    await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok))
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  })

  afterAll(() => http?.close())

  it('quotes, takes the signed transaction and reports its status', async () => {
    const safe = await safeOf(new AdminMember('browser'), USDC(5), 0n)
    const info = await (await fetch(`${base}/`)).json()
    expect(info.feeAccount).toBe(feeAccount)
    expect(info.chains[0].chainId).toBe(chainId)

    const res = await fetch(`${base}/quote`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chainId, safe, to: RECIPIENT, data: '0x' }) })
    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    const q = (await res.json()) as Quote
    expect(q.currency).toBe('USDC')

    const bad = await fetch(`${base}/quote`, { method: 'POST', body: JSON.stringify({ chainId: 1, safe, to: RECIPIENT }) })
    expect(bad.status).toBe(400)
    expect((await bad.json()).error).toMatch(/doesn't serve chain 1/)
    expect((await fetch(`${base}/quote`, { method: 'POST', body: 'nope' })).status).toBe(400)
    expect((await fetch(`${base}/transactions/0x${'00'.repeat(32)}`)).status).toBe(404)
    expect((await fetch(`${base}/nothing`)).status).toBe(404)
    const pre = await fetch(`${base}/quote`, { method: 'OPTIONS' })
    expect(pre.status).toBe(204)
    expect(pre.headers.get('access-control-allow-methods')).toContain('POST')
    expect((await fetch(`${base}/quote`, { method: 'POST', body: 'x'.repeat(300_000) }).catch(() => ({ status: 413 }))).status).toBe(413)
  })

  it('limits requests per Safe', async () => {
    const safe = getAddress('0x00000000000000000000000000000000000000aa')
    const limited = relayer({ ...r.config, db: ':memory:', limits: { ...r.config.limits, quotesPerSafe: 2 } }, new Map([[chainId, chain.client]]))
    const h = server(limited, () => {})
    await new Promise<void>((ok) => h.listen(0, '127.0.0.1', ok))
    const url = `http://127.0.0.1:${(h.address() as AddressInfo).port}/quote`
    const codes: number[] = []
    for (let i = 0; i < 3; i++) codes.push((await fetch(url, { method: 'POST', body: JSON.stringify({ chainId, safe, to: RECIPIENT }) })).status)
    h.close()
    limited.store.close()
    expect(codes).toEqual([400, 400, 429])
  })
})
