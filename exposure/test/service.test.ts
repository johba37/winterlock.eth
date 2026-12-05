// What the check reads out of the service's transaction list beyond the signatures: which
// owners a transaction removes, and the Safe's signing history.

import { type Address, encodeFunctionData, parseAbi } from 'viem'
import { describe, expect, it } from 'vitest'
import { SafeService, removedOwners } from '../src/lib/service'
import { FakeService, MULTISEND_CALL_ONLY, SERVICE_URL, addOwner, addr, executed, multiSend, payAndReplace, removeOwner, swapOwner } from './fake'

const SAFE = addr('safe')
const OTHER = addr('another safe')
const [A, B, C, A2, B2] = ['a', 'b', 'c', 'a2', 'b2'].map(addr)
const low = (...a: Address[]) => a.map((x) => x.toLowerCase())

describe('the owners a transaction removes', () => {
  it('swapOwner and removeOwner called on the Safe itself', () => {
    expect(removedOwners(SAFE, { to: SAFE, data: swapOwner(A, A2), operation: 0 })).toEqual(low(A))
    expect(removedOwners(SAFE, { to: SAFE, data: removeOwner(B, 1), operation: 0 })).toEqual(low(B))
  })

  it('the address is compared whatever its case', () => {
    expect(removedOwners(SAFE, { to: SAFE.toLowerCase(), data: swapOwner(A, A2), operation: 0 })).toEqual(low(A))
  })

  it('a payment and two swaps in one multiSend', () => {
    const tx = multiSend([{ to: addr('payee'), value: 5n }, { to: SAFE, data: swapOwner(A, A2) }, { to: SAFE, data: swapOwner(B, B2, A2) }])
    expect(removedOwners(SAFE, tx)).toEqual(low(A, B))
  })

  it('adding an owner removes nobody', () => {
    expect(removedOwners(SAFE, { to: SAFE, data: addOwner(C, 2), operation: 0 })).toEqual([])
    expect(removedOwners(SAFE, multiSend([{ to: SAFE, data: addOwner(C, 2) }]))).toEqual([])
  })

  it("a call to another Safe's swapOwner isn't this Safe's", () => {
    expect(removedOwners(SAFE, { to: OTHER, data: swapOwner(A, A2), operation: 0 })).toEqual([])
    expect(removedOwners(SAFE, multiSend([{ to: OTHER, data: swapOwner(A, A2) }]))).toEqual([])
  })

  it("a delegatecall inside the batch isn't a call to the Safe", () => {
    expect(removedOwners(SAFE, multiSend([{ to: SAFE, data: swapOwner(A, A2), operation: 1 }]))).toEqual([])
  })

  it('multiSend reached by a plain call runs as the MultiSend contract, not as the Safe', () => {
    const tx = multiSend([{ to: SAFE, data: swapOwner(A, A2) }])
    expect(removedOwners(SAFE, { ...tx, operation: 0 })).toEqual([])
  })

  it('a payment, no data, other calls, and data that is cut short', () => {
    expect(removedOwners(SAFE, { to: addr('payee'), data: null, operation: 0 })).toEqual([])
    expect(removedOwners(SAFE, { to: SAFE, data: '0x', operation: 0 })).toEqual([])
    expect(removedOwners(SAFE, { to: SAFE, data: '0xe318b52b', operation: 0 })).toEqual([])
    expect(removedOwners(SAFE, { to: SAFE, data: 'not hex', operation: 0 })).toEqual([])
    expect(removedOwners(SAFE, {})).toEqual([])
    const tx = multiSend([{ to: SAFE, data: swapOwner(A, A2) }, { to: SAFE, data: swapOwner(B, B2) }])
    // the second entry's data runs past the end: the first still counts
    expect(removedOwners(SAFE, { ...tx, data: encodeFunctionData({ abi: parseAbi(['function multiSend(bytes transactions)']), functionName: 'multiSend', args: [`0x${decodePacked(tx.data).slice(2, -20)}`] }) })).toEqual(low(A))
    expect(removedOwners(SAFE, { to: MULTISEND_CALL_ONLY, data: '0x8d80ff0a', operation: 1 })).toEqual([])
  })
})

/** The packed bytes inside a multiSend call. */
function decodePacked(data: `0x${string}`): `0x${string}` {
  const length = Number(BigInt(`0x${data.slice(10 + 64, 10 + 128)}`))
  return `0x${data.slice(10 + 128, 10 + 128 + length * 2)}`
}

describe('the signing history', () => {
  const read = (service: FakeService, o: { maxPages?: number; pageSize?: number } = {}) => new SafeService({ url: SERVICE_URL, fetch: service.fetch, interval: 0, ...o }).signatures(SAFE)

  it('lists executed transactions with key signatures, their signers and the owners they remove', async () => {
    const service = new FakeService()
    service.add(SAFE, {
      transactions: [
        payAndReplace(SAFE, 2, [[A2, addr('a3')], [B, B2]]),
        executed(1, [A, B], multiSend([{ to: SAFE, data: swapOwner(A, A2) }])),
        executed(0, [A, B], { to: addr('payee') }),
      ],
    })
    const r = await read(service)
    expect(r.history).toEqual({
      complete: true,
      transactions: [
        { nonce: 2, successful: true, signers: low(A2, B), removed: low(A2, B) },
        { nonce: 1, successful: true, signers: low(A, B), removed: low(A) },
        { nonce: 0, successful: true, signers: low(A, B), removed: [] },
      ],
    })
  })

  it('leaves out queued transactions and those without a key signature', async () => {
    const service = new FakeService()
    service.add(SAFE, {
      transactions: [
        { nonce: 3, isExecuted: false, confirmations: [{ owner: A, signatureType: 'EOA' }] },
        { nonce: 2, isExecuted: true, isSuccessful: true, to: SAFE, data: swapOwner(C, A2), operation: 0, confirmations: [{ owner: C, signatureType: 'CONTRACT_SIGNATURE' }] },
        { nonce: 1, isExecuted: true, isSuccessful: true, to: SAFE, data: null, operation: 0, confirmations: [{ owner: B, signatureType: 'APPROVED_HASH' }] },
        { nonce: 0, isExecuted: true, isSuccessful: true, to: SAFE, data: null, operation: 0, confirmations: [{ owner: C, signatureType: 'CONTRACT_SIGNATURE' }, { owner: A, signatureType: 'ETH_SIGN' }] },
      ],
    })
    const r = await read(service)
    expect(r.history.transactions).toEqual([{ nonce: 0, successful: true, signers: low(A), removed: [] }])
    // the queued one still exposes its signer
    expect(r.bySigner.get(A.toLowerCase())?.byType).toEqual({ EOA: 1, ETH_SIGN: 1 })
  })

  it('a transaction that failed inside the Safe is marked: its swaps did not happen', async () => {
    const service = new FakeService()
    service.add(SAFE, { transactions: [{ ...payAndReplace(SAFE, 0, [[A, A2]]), isSuccessful: false }] })
    const r = await read(service)
    expect(r.history.transactions).toEqual([{ nonce: 0, successful: false, signers: low(A), removed: low(A) }])
  })

  it('is incomplete when the list is longer than what was read, or the service stops answering', async () => {
    const service = new FakeService()
    service.add(SAFE, { transactions: [2, 1, 0].map((n) => executed(n, [A], { to: addr('payee') })) })
    expect((await read(service, { maxPages: 1, pageSize: 2 })).history).toMatchObject({ complete: false, transactions: [{ nonce: 2 }, { nonce: 1 }] })
    expect((await read(service, { pageSize: 2 })).history.complete).toBe(true)
    service.urls = []
    service.rateLimitFrom = 2
    expect((await read(service, { pageSize: 2 })).history).toMatchObject({ complete: false, transactions: [{ nonce: 2 }, { nonce: 1 }] })
  })

  it('is complete when only the messages could not all be read', async () => {
    const service = new FakeService()
    service.add(SAFE, { transactions: [executed(0, [A], { to: addr('payee') })], messages: [{ confirmations: [] }, { confirmations: [] }] })
    const r = await read(service, { maxPages: 1, pageSize: 1 })
    expect(r.capped).toEqual([{ list: 'messages', read: 1, total: 2 }])
    expect(r.history.complete).toBe(true)
  })
})
