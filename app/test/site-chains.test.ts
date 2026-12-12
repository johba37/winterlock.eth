// Sites switch to enabled L2s with explicit approval. Refusals appear in the panel. No network.

import { type Address, toHex } from 'viem'
import { afterEach, describe, expect, it } from 'vitest'
import { addSafe, joinedSafes } from '../src/lib/admin-join'
import { sendCallsWant } from '../src/lib/batch'
import { CHAINS, chainById } from '../src/lib/chains'
import { CODE, type RpcFail } from '../src/lib/dapp'
import { answer, asks, connectSite, connectionChain, reject } from '../src/lib/dapp-ext'
import { type AdminDeviceRecord, putSetting } from '../src/lib/db'
import type { Env } from '../src/lib/flows'
import { chainRefusals, dismissChainRefusal, siteL2Refusal, siteL2Why } from '../src/lib/site-chains'
import { freshDb, randAddress } from './helpers'

const SEP = 11155111
const ARB = 421614
const OP = 11155420
const SITE = 'https://app.example'
const DEV = { owner: '0x4896d2dA92365388A0f9FA553c23dD50361d986a' } as unknown as AdminDeviceRecord

/** Switches chains on for one test, as CHAINS_ON does for a build. */
function switchOn(...ids: number[]) {
  for (const id of ids) chainById(id).enabled = true
}
const defaults = new Map(CHAINS.map((c) => [c.id, c.enabled]))

afterEach(() => {
  for (const c of CHAINS) c.enabled = defaults.get(c.id)!
  for (const r of chainRefusals()) dismissChainRefusal(r)
})

async function failure(p: Promise<unknown> | (() => unknown)): Promise<RpcFail> {
  try {
    await (typeof p === 'function' ? p() : p)
  } catch (e) {
    return e as RpcFail
  }
  throw new Error('it didn’t fail')
}

describe('a site that asks for an L2', () => {
  async function env(): Promise<Env> {
    return { db: (await freshDb()).db } as unknown as Env
  }
  const why = (id: number) => siteL2Why(chainById(id))

  it('wallet_switchEthereumChain and wallet_addEthereumChain to an L2: 4902 with why, and the side panel says so once per site and chain', async () => {
    const e = await env()
    expect(await failure(answer(e, DEV, SITE, 1, 'wallet_switchEthereumChain', [{ chainId: toHex(ARB) }]))).toMatchObject({ code: CODE.unknownChain, message: why(ARB) })
    expect(await failure(answer(e, DEV, SITE, 1, 'wallet_addEthereumChain', [{ chainId: toHex(ARB), chainName: 'Arbitrum Sepolia' }]))).toMatchObject({ code: CODE.unknownChain, message: why(ARB) })
    expect(await failure(answer(e, null, 'https://other.example', 1, 'wallet_switchEthereumChain', [{ chainId: toHex(OP) }]))).toMatchObject({ code: CODE.unknownChain, message: why(OP) })
    expect(chainRefusals().map((r) => [r.origin, r.chain, r.why])).toEqual([
      [SITE, 'Arbitrum Sepolia', why(ARB)],
      ['https://other.example', 'OP Sepolia', why(OP)],
    ])
    dismissChainRefusal(chainRefusals()[0])
    expect(chainRefusals().map((r) => r.origin)).toEqual(['https://other.example'])
    // Sepolia itself is fine; any other chain is refused as before, and the panel isn't told
    expect(await answer(e, DEV, SITE, 1, 'wallet_switchEthereumChain', [{ chainId: toHex(SEP) }])).toBeNull()
    expect(await failure(answer(e, DEV, SITE, 1, 'wallet_switchEthereumChain', [{ chainId: '0x1' }]))).toMatchObject({ code: CODE.unknownChain, message: expect.stringContaining('only while its owner contract is unaudited') })
    expect(chainRefusals()).toHaveLength(1)
  })

  it('distinguishes an enabled L2 from one this build does not serve', () => {
    expect(why(ARB)).toBe('Winterlock connects sites on Sepolia only: it doesn’t serve Arbitrum Sepolia yet.')
    switchOn(ARB)
    expect(why(ARB)).toBe('This connection is on another network. Connect a Safe on Arbitrum Sepolia first.')
    expect(why(42161)).toBe('Winterlock connects sites on Sepolia, Arbitrum Sepolia only: it doesn’t serve Arbitrum One yet.')
  })

  it('hides saved Safes on disabled networks without erasing them', async () => {
    const { db } = await env()
    const old = randAddress()
    await putSetting(db, 'adminSafes', [{ chain: OP, safe: old, at: 1 }])
    expect(await joinedSafes(db)).toEqual([])
    await expect(addSafe(db, OP, randAddress())).rejects.toThrow('doesn’t use chain')
    await addSafe(db, SEP, randAddress())
    expect((await joinedSafes(db)).map((s) => s.chain)).toEqual([SEP])
    switchOn(OP)
    expect(await joinedSafes(db)).toContainEqual({ chain: OP, safe: old, at: 1 })
  })

  it('requires approval for a site to switch networks, and ignores it once that network is disabled', async () => {
    const e = await env()
    switchOn(OP)
    const old = randAddress()
    const next = randAddress()
    await putSetting(e.db, 'dappSites', [{ origin: SITE, chain: SEP, safe: old, at: 1 }])
    const request = () => answer(e, DEV, SITE, 1, 'wallet_switchEthereumChain', [{ chainId: toHex(OP) }])
    const wait = async () => {
      for (let i = 0; i < 100 && !asks().length; i++) await new Promise((r) => setTimeout(r, 5))
      expect(connectionChain(asks()[0])).toBe(OP)
    }
    const refused = failure(request())
    await wait()
    reject(asks()[0])
    expect((await refused).code).toBe(4001)
    expect(await answer(e, DEV, SITE, 1, 'eth_accounts', [])).toEqual([old])
    const approved = request()
    await wait()
    await connectSite(e.db, asks()[0], next)
    expect(await approved).toBeNull()
    expect(await answer(e, DEV, SITE, 1, 'eth_chainId', [])).toBe(toHex(OP))
    expect(await answer(e, DEV, SITE, 1, 'eth_accounts', [])).toEqual([next])
    chainById(OP).enabled = false
    expect(await answer(e, DEV, SITE, 1, 'eth_accounts', [])).toEqual([])
    expect(await answer(e, DEV, SITE, 1, 'eth_chainId', [])).toBe(toHex(SEP))
  })

  it('EIP-5792’s wallet_sendCalls for an L2: 5710 with why, the panel told; another chain as before', async () => {
    const { db } = await env()
    const S = { chain: SEP, safe: randAddress() as Address }
    const calls = [{ to: randAddress(), value: '0x1' }]
    expect(await failure(sendCallsWant(db, SITE, S, [{ version: '2.0.0', chainId: toHex(OP), atomicRequired: true, calls }]))).toMatchObject({ code: 5710, message: why(OP) })
    expect(chainRefusals().map((r) => r.chain)).toEqual(['OP Sepolia'])
    expect(await failure(sendCallsWant(db, SITE, S, [{ version: '2.0.0', chainId: '0x1', atomicRequired: true, calls }]))).toMatchObject({ code: 5710, message: expect.stringContaining('this site’s Safe is on 11155111') })
    expect(siteL2Refusal(SITE, 1n)).toBeNull()
    expect(siteL2Refusal(SITE, BigInt(SEP))).toBeNull()
  })
})
