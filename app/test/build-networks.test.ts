import { describe, expect, it } from 'vitest'
import production from '../../contracts/production.json'
import { buildNetworks } from '../scripts/build-networks'
import { chainById, chainOn } from '../src/lib/chains'
import { networksLine } from '../src/lib/l2'

const release = { MAINNETS_ON: '1,10,42161', RELAYER_URL: 'https://relay.example' }

// A local fixture only. No changes to the deployment manifest or calls to public RPCs.
function approved() {
  const m = structuredClone(production)
  m.erc8499Sha256 = '0x' + '1'.repeat(64)
  m.leanSphincsSha256 = '0x' + '2'.repeat(64)
  for (const c of Object.values(m.chains)) c.deploy = c.verified = true
  return m
}

describe('extension network selection', () => {
  it('keeps testnet builds isolated from mainnets', async () => {
    expect((await buildNetworks({}, 'build', 'production')).ids).toEqual([11155111])
    expect((await buildNetworks({ CHAINS_ON: '421614,11155420' }, 'serve', 'development')).ids).toEqual([11155111, 421614, 11155420])
    for (const id of [1, 10, 42161]) {
      expect(chainOn({ ...chainById(id), enabled: true })).toBe(false)
      await expect(buildNetworks({ CHAINS_ON: String(id) }, 'build', 'production')).rejects.toThrow('testnet')
    }
    await expect(buildNetworks({ ...release, MAINNETS_ON: '11155111' }, 'build', 'production')).rejects.toThrow('MAINNETS_ON')
    await expect(buildNetworks({ ...release, CHAINS_ON: '421614' }, 'build', 'production')).rejects.toThrow('mix')
    await expect(buildNetworks({ ...release, COMPANION_PHONE: '1' }, 'build', 'production')).rejects.toThrow('testnet only')
    await expect(buildNetworks({ ...release, VIRTUAL_BOARD: '1' }, 'build', 'production')).rejects.toThrow('virtual board')
    await expect(buildNetworks(release, 'serve', 'production')).rejects.toThrow('production build')
    await expect(buildNetworks({ ...release, RELAYER_URL: 'http://localhost' }, 'build', 'production')).rejects.toThrow('HTTPS')
  })

  it('requires all signoffs and per-chain approvals', async () => {
    for (const key of ['erc8499Sha256', 'leanSphincsSha256'] as const) {
      const m = approved()
      m[key] = '0x' + '0'.repeat(64)
      await expect(buildNetworks(release, 'build', 'production', m)).rejects.toThrow(key)
    }
    const m = approved()
    m.chains[10].verified = false
    await expect(buildNetworks(release, 'build', 'production', m)).rejects.toThrow('Chain 10')
    m.chains[10].verified = true
    m.chains[42161].deploy = false
    await expect(buildNetworks(release, 'build', 'production', m)).rejects.toThrow('Chain 42161')
  })

  it('checks the compiled core and proof bytes even after approval', async () => {
    const m = approved()
    const { ids } = await buildNetworks(release, 'build', 'production', m)
    expect(ids).toEqual([1, 10, 42161])
    expect(networksLine(ids.map(chainById))).toBe('Networks: Ethereum, OP Mainnet and Arbitrum One.')
    expect((await buildNetworks({ ...release, MAINNETS_ON: '42161' }, 'build', 'production', m)).ids).toEqual([42161])
    m.contracts.AdminOwner.address = '0x' + '0'.repeat(40)
    await expect(buildNetworks(release, 'build', 'production', m)).rejects.toThrow('core addresses')
    m.contracts.WotsVerifierD6.address = '0x' + '0'.repeat(40)
    await expect(buildNetworks(release, 'build', 'production', m)).rejects.toThrow('WotsVerifierD6 address')
    m.contracts.AdminOwner.runtimeKeccak256 = '0x' + '0'.repeat(64)
    await expect(buildNetworks(release, 'build', 'production', m)).rejects.toThrow('proof bytes')
  })
})
