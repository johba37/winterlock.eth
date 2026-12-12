// A site's message, signed for a 1-of-1 Safe (lib/admin-flows.ts, adminSignMessage): the Safe itself
// must accept the signature (EIP-1271's isValidSignature, which its fallback handler answers) before
// the site gets it. The chain is played here: the Safe's and the owner's reads, and the Safe's
// answer to isValidSignature; the key, its budget record and the signature are the real ones.

import { type Address, type Hex, getAddress, keccak256, toHex } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminSignMessage } from '../src/lib/admin-flows'
import { readOwner } from '../src/lib/admin-chain'
import { ctxFor, safeState } from '../src/lib/chain'
import { chainById } from '../src/lib/chains'
import { signaturesOf } from '../src/lib/db'
import type { Env } from '../src/lib/flows'
import { pack, parseSignature } from '../src/lib/safe'
import { deviceWithTree, freshDb } from './helpers'

vi.mock('../src/lib/chain', async (orig) => ({ ...(await orig<typeof import('../src/lib/chain')>()), ctxFor: vi.fn(), safeState: vi.fn() }))
vi.mock('../src/lib/admin-chain', async (orig) => ({ ...(await orig<typeof import('../src/lib/admin-chain')>()), readOwner: vi.fn() }))

const MAGIC = '0x1626ba7e'
const CHAIN = 11155111

/** The Safe's answers to isValidSignature, in the order asked; and what it was asked. */
let answers: (() => Promise<Hex>)[] = []
let asked: { address: Address; functionName: string; args: readonly unknown[] }[] = []

async function setup() {
  const { db } = await freshDb()
  const { core, device, tree } = await deviceWithTree(db)
  const safe = getAddress(tree.safe)
  const client = {
    getBlockNumber: async () => 100n,
    getCode: async () => '0x6080' as Hex,
    readContract: async (q: { address: Address; functionName: string; args: readonly unknown[] }) => {
      asked.push(q)
      const next = answers.shift()
      if (!next) throw new Error('no answer')
      return next()
    },
  }
  vi.mocked(ctxFor).mockResolvedValue({ chain: chainById(CHAIN), rpcUrl: 'http://127.0.0.1:9', client } as any)
  vi.mocked(safeState).mockResolvedValue({ nonce: 5, threshold: 1, owners: [getAddress(device.owner)], version: '1.4.1' })
  vi.mocked(readOwner).mockResolvedValue({
    exists: true,
    admin: { verifier: toHex(new Uint8Array(20)), key: toHex(new Uint8Array(32)) },
    counter: device.setting,
    slots: [null, null, { key: { verifier: toHex(new Uint8Array(20)), key: device.publicKey }, setting: device.setting }, null],
  } as any)
  const env = { db, core } as unknown as Env
  return { env, device, safe }
}

beforeEach(() => {
  answers = []
  asked = []
})

describe('a message’s signature, checked with the Safe before it is given out', () => {
  it('the Safe accepts it: the site gets exactly what the Safe was asked about', async () => {
    const { env, device, safe } = await setup()
    const hash = keccak256(toHex('a site’s message'))
    answers = [async () => MAGIC]
    const steps: string[] = []
    const sig = await adminSignMessage(env, device, CHAIN, safe, hash, 'https://app.example personal_sign', (s) => steps.push(s))
    // a team's Safe here: "This Safe"; the member's own, "Your wallet"
    expect(steps.at(-1)).toBe('This Safe checks the signature (EIP-1271)')
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ address: safe, functionName: 'isValidSignature', args: [hash, sig] })
    // the owner's contract signature, as Safe reads one: the owner, then its data
    const p = parseSignature(sig)
    expect(p).toMatchObject({ contract: true, owner: getAddress(device.owner) })
    expect(sig).toBe(pack([{ owner: getAddress(device.owner), data: p.data, contract: true }]))
    expect(await signaturesOf(env.db, device.publicKey)).toHaveLength(1)
  })

  it('the Safe answers anything else, or reverts: the site gets nothing', async () => {
    const { env, device, safe } = await setup()
    const hash = keccak256(toHex('another message'))
    // a fallback handler that answers another word (changed, say), then one that reverts
    answers = [async () => '0xffffffff']
    await expect(adminSignMessage(env, device, CHAIN, safe, hash, 'test', () => {})).rejects.toThrow('This Safe doesn’t accept the signature (isValidSignature): not giving it out.')
    answers = [
      async () => {
        throw new Error('execution reverted')
      },
    ]
    await expect(adminSignMessage(env, device, CHAIN, safe, hash, 'test', () => {})).rejects.toThrow(/doesn’t accept the signature/)
    expect(asked.map((q) => q.functionName)).toEqual(['isValidSignature', 'isValidSignature'])
    // the key signed (its budget counts it, once: the same digest again is the same signature), but
    // nothing went out
    expect(await signaturesOf(env.db, device.publicKey)).toHaveLength(1)
  })
})
