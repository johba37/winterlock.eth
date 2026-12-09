// Live, read-only checks against public endpoints: run with EXPOSURE_LIVE=1 (npm run test:live).
// Skipped otherwise, so that npm test stays offline. A handful of RPC batches and service
// requests per Safe.

import { appendFileSync, readFileSync } from 'node:fs'
import { createPublicClient, http, keccak256, concat, encodeAbiParameters, getAddress, parseAbi, zeroAddress, type Address } from 'viem'
import { describe, expect, it } from 'vitest'
import { chainByShortName } from '../src/lib/chains'
import { PASSKEY_FACTORIES, PROXY_CODE_HASHES, PROXY_FACTORIES } from '../src/lib/known'
import { allLimits } from '../src/lib/model'
import { checkSafe } from '../src/lib/read'
import { standardOwnerOf, statelessVerifierOf } from '../src/lib/standard'
import type { SafeReport } from '../src/lib/types'

const LIVE = process.env.EXPOSURE_LIVE === '1'
// EXPOSURE_LIVE_LOG=FILE appends each Safe's summary to FILE
const log = (text: string) => process.env.EXPOSURE_LIVE_LOG && appendFileSync(process.env.EXPOSURE_LIVE_LOG, `${text}\n`)

function client(shortName: string) {
  const chain = chainByShortName(shortName)!
  return { chain, client: createPublicClient({ transport: http(chain.rpc, { batch: { batchSize: 40 }, retryCount: 2 }) }) }
}

async function check(shortName: string, address: Address): Promise<SafeReport> {
  const { chain, client: c } = client(shortName)
  return checkSafe(address, { client: c, chainId: chain.id, service: { url: chain.service }, tokens: chain.tokens })
}

function summary(r: SafeReport): string {
  const owners = r.owners.map((o) => `  ${o.address} ${o.facts.kind} ${o.class}${o.facts.kind === 'key' ? ` nonce=${o.facts.nonce}` : ''}`).join('\n')
  return `${r.address} v${r.version} ${r.threshold}/${r.owners.length} -> ${r.verdict.kind} [${r.verdict.reasons}] modules=${r.modules.length} service=${JSON.stringify(r.service)}\n${owners}\n  limits: ${JSON.stringify(allLimits(r))}`
}

describe.skipIf(!LIVE)('live, Sepolia', () => {
  it("0xA5dA...97E6: 2 of 2, both Winterlock owners: protected", async () => {
    const r = await check('sep', '0xA5dA2Ab05Cb7EE8D3FBbB486Dee542dcCb5197E6')
    log(summary(r))
    expect(r.official).toEqual({ proxy: true, singleton: true })
    expect(r.owners.map((o) => o.facts.kind)).toEqual(['winterlock', 'winterlock'])
    expect(r.verdict.kind).toBe('protected')
  })

  it("0xA8B1...1Cc5: 2 of 3, an ECDSA key and two Winterlock owners: protected", async () => {
    const r = await check('sep', '0xA8B1581F7DDF0DE335828Ba68aEBb4C0D53A1Cc5')
    log(summary(r))
    expect(r.owners.filter((o) => o.facts.kind === 'winterlock')).toHaveLength(2)
    // the ECDSA key never sent a transaction on Sepolia: its signatures at Safe's service expose it
    const key = r.owners.find((o) => o.facts.kind === 'key')!
    expect(key.class).toBe('exposed')
    expect(key.facts).toMatchObject({ nonce: 0, signatures: { byType: { EOA: expect.any(Number) } } })
    expect(r.verdict.kind).toBe('protected')
  })

  it("0xb0ad...1075: threshold 1 with an ECDSA owner that has sent transactions: exposed", async () => {
    // on 2026-11-16: Safe 1.5.0, three owners (two Winterlock owners and the ECDSA key)
    const r = await check('sep', '0xb0ad7064b7fa1FFF27611DC800CF85D70C861075')
    log(summary(r))
    expect(r.threshold).toBe(1)
    expect(r.owners.find((o) => o.address === '0x8db6B632D743aef641146DC943acb64957155388')).toMatchObject({ class: 'exposed', facts: { kind: 'key' } })
    expect(r.verdict.kind).toBe('exposed')
  })

  it('a Safe with a passkey signer owner', async () => {
    const r = await check('sep', '0xfAE87C85C189593f18bd71ffda9b8C19fA3ceEA6')
    log(summary(r))
    expect(r.owners.some((o) => o.facts.kind === 'passkey' && o.class === 'exposed')).toBe(true)
  })
})

describe.skipIf(!LIVE)('live, Sepolia: rotation', () => {
  it('0x6e2B...B2c9: 2 of 3 keys, each of the latest three transactions replaced its signers: rotating', async () => {
    // the rotation rehearsal of 2026-12-04: a payment signed by A and B, then three transactions
    // that each replaced both of their signers (the last one executed without Safe's service)
    const r = await check('sep', '0x6e2B7cB71259E3Fc7CF87636E75bf85D9ba6B2c9')
    log(`${summary(r)}\n  rotation: ${JSON.stringify(r.rotation)}`)
    expect(r.owners.map((o) => [o.facts.kind, o.class])).toEqual(Array(3).fill(['key', 'not-known']))
    expect(r.verdict.kind).toBe('exposed-as-owners-sign')
    expect(r.rotation).toEqual({ kind: 'rotating', keyOwners: 3, exposedOwners: 0, signed: 4, streak: 3, complete: true })
  })

  it('0xA8B1...1Cc5: its ECDSA key signed and stayed: reusing', async () => {
    const r = await check('sep', '0xA8B1581F7DDF0DE335828Ba68aEBb4C0D53A1Cc5')
    log(`${summary(r)}\n  rotation: ${JSON.stringify(r.rotation)}`)
    expect(r.rotation).toMatchObject({ kind: 'reusing', keyOwners: 1, exposedOwners: 1, streak: 0 })
  })

  it('0xA5dA...97E6: Winterlock owners only: no keys to rotate', async () => {
    const r = await check('sep', '0xA5dA2Ab05Cb7EE8D3FBbB486Dee542dcCb5197E6')
    expect(r.rotation).toMatchObject({ kind: 'no-keys', keyOwners: 0 })
  })
})

describe.skipIf(!LIVE)("live, Sepolia: the landing page's Safes, with owner v1", () => {
  // owner v1 proxies (docs/decisions.md, 2026-11-05: proxy owners): protected
  for (const [address, owners] of [
    ['0x68f64486FC720D1dB14507bC7Fa64896bE6Bef07', 2],
    ['0x1726e1f9Ad2a6580E6a3BeaeF040a2cCE4708767', 3],
  ] as const) {
    it(`${address}: ${owners} Winterlock owners v1, protected`, async () => {
      const r = await check('sep', address)
      log(summary(r))
      expect(r.official).toEqual({ proxy: true, singleton: true })
      expect(r.owners.map((o) => (o.facts.kind === 'winterlock' ? o.facts.version : o.facts.kind))).toEqual(Array(owners).fill(1))
      expect(r.verdict.kind).toBe('protected')
    })
  }

  // the earlier full-contract owners (docs/decisions.md, 2026-11-05: Safe owner, live on Sepolia;
  // commit fdf67c8): 7,114 bytes each, whose creation code no file in the repository pins, so the
  // check doesn't recognise them
  it("0x5B81D3ce1Ca48be48F154D8AD060Cf9f883E86B2: full-contract owners, can't tell", async () => {
    const r = await check('sep', '0x5B81D3ce1Ca48be48F154D8AD060Cf9f883E86B2')
    log(summary(r))
    expect(r.owners.map((o) => (o.facts.kind === 'contract' ? o.facts.size : o.facts.kind))).toEqual([7114, 7114, 7114])
    expect(r.verdict).toMatchObject({ kind: 'cannot-tell', reasons: ['unknown-owners'] })
  })
})

describe.skipIf(!LIVE)('live, Sepolia: the standard owner', () => {
  const V = JSON.parse(readFileSync(new URL('vectors/standard-owner.json', import.meta.url), 'utf8'))

  it('the recorded deployments of both builds, and the verifiers they name', async () => {
    const { client: c } = client('sep')
    for (const [build, o] of Object.entries(V.owners) as [string, { deployed: { address: Address; verifier: Address }[] }][]) {
      for (const d of o.deployed) {
        const s = standardOwnerOf((await c.getCode({ address: d.address }))!)
        expect(s).toMatchObject({ build, verifier: getAddress(d.verifier), frameModule: zeroAddress })
        expect(statelessVerifierOf((await c.getCode({ address: s!.verifier }))!)).toMatchObject({ build, name: 'LeanSphincsFAsm' })
      }
    }
    for (const v of V.verifiers as { name: string; build: string; deployed: { address: Address }[] }[]) {
      for (const d of v.deployed) expect(statelessVerifierOf((await c.getCode({ address: d.address }))!)).toMatchObject({ name: v.name, build: v.build })
    }
  })

  it("0x4C24...c714: 2 of 2, an ECDSA key and a standard owner (the app's live run, 2026-12-05): protected", async () => {
    const r = await check('sep', '0x4C242C29c0052717266bd647836472221819c714')
    log(summary(r))
    expect(r.owners.map((o) => [o.facts.kind, o.class])).toEqual([
      ['key', 'exposed'],
      ['standard', 'hash-based'],
    ])
    expect(r.owners[1].facts).toMatchObject({ build: 'winterlock', verifierKind: { name: 'LeanSphincsFAsm' } })
    expect(r.verdict.kind).toBe('protected')
  })

  it("0xa6bC...90C2: 2 of 3, a combined owner, an owner v2 and an ECDSA key (the app's live run, 2026-12-06): protected", async () => {
    const r = await check('sep', '0xa6bC1F791b63ca41E91A382ca5389B5bc6Dd90C2')
    log(summary(r))
    const combined = r.owners.find((o) => o.address === '0x503322a270a3f146aae1544Fa4C8e98426cDae26')
    expect(combined).toMatchObject({ class: 'hash-based', facts: { kind: 'combined', implementation: '0x85c416d75C20258Eb33450417AA54c81E86C74cC', wotsVerifier: 'SharedWotsVerifier', main: { verifierKind: { scheme: 'leanSphincs-f' }, updates: 0 } } })
    if (combined?.facts.kind !== 'combined') throw new Error('not a combined owner')
    // the live run paired a device, revoked it and paired it again at generation 2
    expect(combined.facts.devices.length).toBeGreaterThan(0)
    for (const d of combined.facts.devices) expect(d.verifierKind?.scheme).toBe('leanSphincs-f')
    expect(r.owners.map((o) => o.facts.kind).sort()).toEqual(['combined', 'key', 'winterlock'])
    expect(r.verdict.kind).toBe('protected')
  })

  it("0x9392...6f9c: 2 of 3, a combined owner, an owner v2 and an ECDSA key (the app's live run on the v3 build with the adapter, 2026-12-07): protected", async () => {
    const r = await check('sep', '0x939253504030faaA5ccDf1545b0F63195A806f9c')
    log(summary(r))
    const combined = r.owners.find((o) => o.address === '0xd2Fa132B6506914Fa75DE683920f96359E662692')
    expect(combined).toMatchObject({ class: 'hash-based', facts: { kind: 'combined', implementation: '0xCD9685C872d2a9BBB66d45177504f0e7F4dA1106', wotsVerifier: 'WotsVerifierD6', main: { verifierKind: { name: 'StatelessVerifierAdapter for LeanSphincsFAsm', scheme: 'leanSphincs-f' }, updates: 0 } } })
    if (combined?.facts.kind !== 'combined') throw new Error('not a combined owner')
    // the live run paired a device, revoked it and paired it again at generation 2
    expect(combined.facts.devices.length).toBeGreaterThan(0)
    for (const d of combined.facts.devices) expect(d.verifierKind?.scheme).toBe('leanSphincs-f')
    expect(r.owners.map((o) => o.facts.kind).sort()).toEqual(['combined', 'key', 'winterlock'])
    expect(r.verdict.kind).toBe('protected')
  })

  it("0x6852...6c0B: 2 of 3, a combined owner, an owner v2 and an ECDSA key (the app's live run with LeanSphincsFVerifier, 2026-12-08): protected", async () => {
    const r = await check('sep', '0x68521c87Cb9B4F5F59316568a0A8b6B14fF46c0B')
    log(summary(r))
    const combined = r.owners.find((o) => o.address === '0x84B09d93781EB6400d705278be0eaD9b0B937BB3')
    expect(combined).toMatchObject({ class: 'hash-based', facts: { kind: 'combined', implementation: '0xCD9685C872d2a9BBB66d45177504f0e7F4dA1106', wotsVerifier: 'WotsVerifierD6', main: { verifier: '0x065259C4799A415065184B1e4d622517859A2adf', verifierKind: { name: 'LeanSphincsFVerifier', scheme: 'leanSphincs-f' }, updates: 0 } } })
    if (combined?.facts.kind !== 'combined') throw new Error('not a combined owner')
    // the live run paired a device, revoked it and paired it again at generation 2
    expect(combined.facts.devices.length).toBeGreaterThan(0)
    for (const d of combined.facts.devices) expect(d.verifierKind?.name).toBe('LeanSphincsFVerifier')
    expect(r.owners.map((o) => o.facts.kind).sort()).toEqual(['combined', 'key', 'winterlock'])
    expect(r.verdict.kind).toBe('protected')
  })

  it("0x6FB6...36F1: 1 of 1, an AdminOwner made the extension's way, a transaction through the relayer (2026-12-09): protected", async () => {
    const r = await check('sep', '0x6FB63f45566e8154Ae94a0b442474f01109A36F1')
    log(summary(r))
    expect(r.owners.map((o) => [o.address, o.facts.kind, o.class])).toEqual([['0x4896d2dA92365388A0f9FA553c23dD50361d986a', 'admin', 'hash-based']])
    expect(r.owners[0].facts).toMatchObject({
      kind: 'admin',
      code: '0xa07154557F38ccbd43aB113aEb7A84E355328B11',
      wotsVerifier: 'WotsVerifierD6',
      admin: { verifier: '0x065259C4799A415065184B1e4d622517859A2adf', verifierKind: { name: 'LeanSphincsFVerifier' } },
      slots: [{ slot: 1, verifier: '0x065259C4799A415065184B1e4d622517859A2adf', verifierKind: { name: 'LeanSphincsFVerifier' }, setting: 1 }],
    })
    expect(r.verdict.kind).toBe('protected')
  })

  it("0xA79F...43b0: 2 of 3, the same AdminOwner and two ECDSA keys (2026-12-09): the keys reach the threshold alone", async () => {
    const r = await check('sep', '0xA79F7C582ec86F5B2D02BeE44E9Cd8c764d743b0')
    log(summary(r))
    expect(r.owners.find((o) => o.address === '0x4896d2dA92365388A0f9FA553c23dD50361d986a')).toMatchObject({ class: 'hash-based', facts: { kind: 'admin' } })
    expect(r.owners.map((o) => o.facts.kind).sort()).toEqual(['admin', 'key', 'key'])
    expect(r.verdict.kind).not.toBe('protected')
  })
})

describe.skipIf(!LIVE)('live, Ethereum', () => {
  for (const [name, address] of [
    ['ychad.eth (Yearn)', '0xFEB4acf3df3cDEA7399794D0869ef76A6EfAff52'],
    ['GnosisDAO', '0x849D52316331967b6fF1198e5E32A0eB168D039d'],
  ] as const) {
    it(name, async () => {
      const r = await check('eth', address)
      log(`${name}: ${summary(r)}`)
      expect(r.official).toEqual({ proxy: true, singleton: true })
      expect(r.verdict.kind).not.toBe('protected')
    })
  }

  it('the proxy code hashes and passkey singletons are what the factories give', async () => {
    const { client: c } = client('eth')
    for (const f of PROXY_FACTORIES) {
      const [creation] = await c
        .call({ to: f.address, data: '0x53e5d935' })
        .then((r) => [r.data!])
        .then(([d]) => [`0x${d.slice(2 + 128)}`.slice(0, 2 + 2 * Number(BigInt(`0x${d.slice(66, 130)}`)))] as const)
      const runtime = await c.call({ data: concat([creation as `0x${string}`, encodeAbiParameters([{ type: 'address' }], [f.singleton])]) })
      expect(PROXY_CODE_HASHES[keccak256(runtime.data!)]).toBe(f.version)
    }
    for (const f of PASSKEY_FACTORIES) {
      const s = await c.readContract({ address: f.address, abi: parseAbi(['function SINGLETON() view returns (address)']), functionName: 'SINGLETON' })
      expect(s).toBe(f.singleton)
    }
  })
})
