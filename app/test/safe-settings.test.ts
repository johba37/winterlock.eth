// A Safe's modules, guard, module guard and fallback handler (lib/safe-settings.ts), read from the
// chain: the default (none, none, none, Safe's CompatibilityFallbackHandler) and each that isn't.

import { type Address, type Hex, createPublicClient, custom, decodeFunctionData, encodeAbiParameters, getAddress, pad, parseAbi } from 'viem'
import { describe, expect, it } from 'vitest'
import type { Ctx } from '../src/lib/chain'
import { CHAINS } from '../src/lib/chains'
import { MODULES_PAGE, SLOTS, allDefault, defaultHandler, readSafeSettings } from '../src/lib/safe-settings'

const SAFE = '0x7e3ad4Cd7d0f546c22aA19635066cfA859fD12c1' as Address
const HANDLER_141 = '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99' as Address
const MODULE = getAddress('0x75cf11467937ce3f2f357ce24ffc3dbf8fd5c226')
const OTHER = '0x5555555555555555555555555555555555555555' as Address
const SENTINEL = '0x0000000000000000000000000000000000000001' as Address
const ABI = parseAbi(['function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)'])

/** A chain where the Safe has these settings. */
function ctxWith(s: { code?: Hex; guard?: Address; moduleGuard?: Address; handler?: Address; modules?: Address[]; next?: Address }): Ctx {
  const word = (a?: Address) => (a ? pad(a, { size: 32 }) : pad('0x0', { size: 32 }))
  const client = createPublicClient({
    transport: custom(
      {
        async request({ method, params }) {
          const p = params as any[]
          if (method === 'eth_getCode') return s.code ?? '0x6080'
          if (method === 'eth_getStorageAt') {
            expect(p[0].toLowerCase()).toBe(SAFE.toLowerCase())
            const slot = (p[1] as string).toLowerCase()
            if (slot === SLOTS.guard) return word(s.guard)
            if (slot === SLOTS.moduleGuard) return word(s.moduleGuard)
            if (slot === SLOTS.fallbackHandler) return word(s.handler)
            throw new Error(`unexpected slot ${slot}`)
          }
          if (method === 'eth_call') {
            const d = decodeFunctionData({ abi: ABI, data: p[0].data })
            expect(d.args).toEqual([SENTINEL, BigInt(MODULES_PAGE)])
            return encodeAbiParameters([{ type: 'address[]' }, { type: 'address' }], [s.modules ?? [], s.next ?? SENTINEL])
          }
          throw new Error(`unexpected ${method}`)
        },
      },
      { retryCount: 0 },
    ),
  })
  return { chain: CHAINS[0], rpcUrl: 'test', client: client as unknown as Ctx['client'] }
}

describe('a Safe’s settings', () => {
  it('the default: no module, no guard, Safe’s CompatibilityFallbackHandler', async () => {
    const s = await readSafeSettings(ctxWith({ handler: HANDLER_141 }), SAFE)
    expect(s).toEqual({ modules: [], moreModules: false, guard: null, moduleGuard: null, fallbackHandler: HANDLER_141 })
    expect(allDefault(s!)).toBe(true)
    expect(defaultHandler(HANDLER_141)).toBe('1.4.1')
  })

  it('each that isn’t the default', async () => {
    const m = await readSafeSettings(ctxWith({ handler: HANDLER_141, modules: [MODULE] }), SAFE)
    expect(m?.modules).toEqual([MODULE])
    expect(allDefault(m!)).toBe(false)
    const more = await readSafeSettings(ctxWith({ handler: HANDLER_141, modules: [MODULE], next: OTHER }), SAFE)
    expect(more?.moreModules).toBe(true)
    const g = await readSafeSettings(ctxWith({ handler: HANDLER_141, guard: OTHER }), SAFE)
    expect(g?.guard).toBe(OTHER)
    expect(allDefault(g!)).toBe(false)
    const mg = await readSafeSettings(ctxWith({ handler: HANDLER_141, moduleGuard: OTHER }), SAFE)
    expect(mg?.moduleGuard).toBe(OTHER)
    expect(allDefault(mg!)).toBe(false)
    const h = await readSafeSettings(ctxWith({ handler: OTHER }), SAFE)
    expect(defaultHandler(h!.fallbackHandler)).toBeUndefined()
    expect(allDefault(h!)).toBe(false)
    const none = await readSafeSettings(ctxWith({}), SAFE)
    expect(none?.fallbackHandler).toBeNull()
    expect(allDefault(none!)).toBe(false)
  })

  it('a Safe that isn’t on the chain yet has none to read', async () => {
    expect(await readSafeSettings(ctxWith({ code: '0x' }), SAFE)).toBeNull()
  })
})
