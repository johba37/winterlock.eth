// Two queues that disagree (src/lib/queues.ts's mergeChecked): of two listings under one SafeTx
// hash, the fields that hash to it. No network.

import { type Address, getAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { CHAINS } from '../src/lib/chains'
import type { Hex } from '../src/lib/db'
import { listingHash, safeTxHash } from '../src/lib/flows'
import { type Queues, merge, mergeChecked, pending, transaction } from '../src/lib/queues'
import { type SafeTx, safeTx, toService } from '../src/lib/safe'
import type { ServiceTx, Source } from '../src/lib/service'
import { directCore } from './helpers'

const core = directCore()
const CHAIN = CHAINS[0].id
const SAFE = getAddress('0x00000000000000000000000000000000000005af')
const TO = getAddress('0x00000000000000000000000000000000000000b0')
const alice = privateKeyToAccount(generatePrivateKey())
const bob = privateKeyToAccount(generatePrivateKey())
const hashOf = listingHash(core, CHAIN, SAFE)

const hash = (t: SafeTx) => safeTxHash(core, CHAIN, SAFE, t)
type Conf = { owner: Address; signature: Hex }
/** A queue's row: `t`'s fields listed under `h` (by default their own hash). */
const row = async (t: SafeTx, confirmations: Conf[] = [], h?: Hex): Promise<ServiceTx> =>
  ({ safe: SAFE, ...toService(t), safeTxHash: h ?? (await hash(t)), isExecuted: false, confirmations: confirmations.map((c) => ({ ...c, signatureType: 'EOA' })) }) as unknown as ServiceTx
const signed = async (who: typeof alice, h: Hex, label: Address = who.address): Promise<Conf> => ({ owner: label, signature: await who.sign({ hash: h }) })

const HONEST = safeTx({ to: TO, value: 10n ** 16n, nonce: 4n })
/** the same hash's fields as a queue that lies tells them: another amount, another recipient */
const LIE_VALUE = { ...HONEST, value: 10n ** 18n }
const LIE_TO = { ...HONEST, to: getAddress('0x00000000000000000000000000000000000000b1') }

describe('two queues that list different fields under one SafeTx hash', () => {
  const lists = (relayer: ServiceTx, service: ServiceTx): { source: Source; txs: ServiceTx[] }[] => [
    { source: 'relayer', txs: [relayer] },
    { source: 'service', txs: [service] },
  ]

  it('honest and lying, in either order: the fields that hash to the hash, with both queues’ confirmations', async () => {
    const h = await hash(HONEST)
    const a = await signed(alice, h)
    const b = await signed(bob, h)
    for (const [first, second] of [
      [await row(HONEST, [a], h), await row(LIE_VALUE, [b], h)],
      [await row(LIE_VALUE, [a], h), await row(HONEST, [b], h)],
    ]) {
      const [t] = await mergeChecked(lists(first, second), hashOf)
      expect(BigInt(t.value)).toBe(HONEST.value)
      expect(await hashOf(t)).toBe(h)
      expect(t.held).toEqual(['relayer', 'service'])
      expect(t.confirmations!.map((c) => c.signature)).toEqual([a.signature, b.signature])
    }
    // the first queue's fields, as before, when no core's hash is asked for
    const [plain] = merge(lists(await row(LIE_VALUE, [], h), await row(HONEST, [], h)))
    expect(BigInt(plain.value)).toBe(LIE_VALUE.value)
  })

  it('both lying: the first queue’s fields stay, and they don’t hash to it', async () => {
    const h = await hash(HONEST)
    const [t] = await mergeChecked(lists(await row(LIE_VALUE, [], h), await row(LIE_TO, [], h)), hashOf)
    expect(BigInt(t.value)).toBe(LIE_VALUE.value)
    expect(await hashOf(t)).not.toBe(h)
  })

  it('both honest: the same fields, nothing to choose', async () => {
    const h = await hash(HONEST)
    const asked: ServiceTx[] = []
    const [t] = await mergeChecked(lists(await row(HONEST, [], h), await row(HONEST, [], h)), async (x) => (asked.push(x), hashOf(x)))
    expect(await hashOf(t)).toBe(h)
    expect(asked).toEqual([])
  })

  it('a listing whose data the relayer’s queue let go isn’t chosen; the other’s fields are', async () => {
    const h = await hash(HONEST)
    const dropped = { ...(await row(LIE_VALUE, [], h)), data: null, dataDropped: true } as ServiceTx
    const [t] = await mergeChecked(lists(dropped, await row(HONEST, [], h)), hashOf)
    expect(t.dataDropped).toBeUndefined()
    expect(BigInt(t.value)).toBe(HONEST.value)
  })

  it('the reads: the pending list and one transaction by hash keep the fields that hash, in nonce order', async () => {
    const h = await hash(HONEST)
    const later = await row(safeTx({ to: TO, value: 1n, nonce: 3n }))
    const relayer = [await row(LIE_VALUE, [], h)]
    const service = [await row(HONEST, [], h), later]
    const q: Queues = {
      chainId: CHAIN,
      relayerUrl: 'https://relayer.example',
      relayer: { read: { pending: async () => relayer, transaction: async () => relayer[0] } as any, write: null as any },
      service: { read: { pending: async () => service, transaction: async () => service[0] } as any, write: null as any },
    }
    const list = (await pending(q, SAFE, 3, hashOf)).value
    expect(list.map((t) => [Number(t.nonce), BigInt(t.value)])).toEqual([
      [3, 1n],
      [4, HONEST.value],
    ])
    expect(BigInt((await transaction(q, h, hashOf)).value.value)).toBe(HONEST.value)
    expect(BigInt((await transaction(q, h)).value.value)).toBe(LIE_VALUE.value)
  })
})
