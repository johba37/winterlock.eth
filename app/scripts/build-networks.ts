// Build-time checks only. Testnet builds do not need a release manifest approval or a built core.
import { readFileSync } from 'node:fs'
import { bytesToHex, keccak256 } from 'viem'
import production from '../../contracts/production.json'
import { CHAINS } from '../src/lib/chains'

function selected(value: string | undefined, mainnet: boolean): number[] {
  if (!value?.trim()) return []
  const ids = value.split(',').map((x) => {
    const id = Number(x)
    if (!/^\s*\d+\s*$/.test(x) || !CHAINS.some((c) => c.id === id && !!c.mainnet === mainnet)) {
      throw new Error(mainnet ? 'MAINNETS_ON accepts only 1, 10 and 42161' : 'CHAINS_ON accepts only known testnet IDs')
    }
    return id
  })
  // Registry order is also the extension's initial network order.
  return CHAINS.filter((c) => ids.includes(c.id)).map((c) => c.id)
}

async function checkContracts(pins: typeof production.contracts) {
  const paths = {
    AdminOwner: 'owner-evm/AdminOwner.runtime.hex',
    LeanSphincsFVerifier: 'lsf/LeanSphincsFVerifier.runtime.hex',
    WotsVerifierD6: 'wots/test/WotsVerifierD6.runtime.hex',
  }
  for (const name of Object.keys(paths) as (keyof typeof paths)[]) {
    const bytes = readFileSync(new URL(`../../formal/${paths[name]}`, import.meta.url), 'utf8').trim()
    if (!/^(?:[a-f0-9]{2})+$/i.test(bytes) || keccak256(`0x${bytes}`) !== pins[name].runtimeKeccak256) throw new Error(`${name} proof bytes differ from production.json`)
    if (name === 'AdminOwner') {
      const wots = pins.WotsVerifierD6.address
      if (!/^0x[a-f0-9]{40}$/i.test(wots) || !bytes.toLowerCase().includes('73' + wots.slice(2).toLowerCase())) throw new Error('AdminOwner does not pin the production WotsVerifierD6 address')
    }
  }
  const url = new URL('../src/wasm/core.js', import.meta.url)
  const core: typeof import('../src/wasm/core') = await import(url.href)
  core.initSync({ module: readFileSync(new URL('core_bg.wasm', url)) })
  const raw = core.admin_contracts()
  if (bytesToHex(raw.slice(0, 20)) !== pins.AdminOwner.address.toLowerCase() || bytesToHex(raw.slice(20, 40)) !== pins.LeanSphincsFVerifier.address.toLowerCase()) {
    throw new Error('The app core addresses differ from production.json')
  }
}

export async function buildNetworks(env: NodeJS.ProcessEnv, command: string, mode: string, manifest = production) {
  const testnets = selected(env.CHAINS_ON, false)
  const mainnets = selected(env.MAINNETS_ON, true)
  if (mainnets.length) {
    if (env.COMPANION_PHONE === '1') throw new Error('The experimental phone companion is testnet only')
    if (testnets.length) throw new Error('Do not mix MAINNETS_ON with CHAINS_ON')
    if (command !== 'build' || mode !== 'production' || env.VIRTUAL_BOARD === '1') throw new Error('MAINNETS_ON requires a production build without a virtual board')
    if (!env.RELAYER_URL || new URL(env.RELAYER_URL).protocol !== 'https:') throw new Error('MAINNETS_ON requires an HTTPS RELAYER_URL')
    for (const key of ['erc8499Sha256', 'leanSphincsSha256'] as const) {
      if (!/^0x[0-9a-f]{64}$/i.test(manifest[key]) || /^0x0+$/.test(manifest[key])) throw new Error(`Missing production.json signoff: ${key}`)
    }
    for (const id of mainnets) {
      const entry = manifest.chains[String(id) as keyof typeof manifest.chains]
      if (entry?.deploy !== true || entry.verified !== true || entry.name !== CHAINS.find((c) => c.id === id)?.name) throw new Error(`Chain ${id} is not approved and verified in production.json`)
    }
    await checkContracts(manifest.contracts)
  }
  const ids = mainnets.length ? mainnets : CHAINS.filter((c) => !c.mainnet && (c.enabled || testnets.includes(c.id))).map((c) => c.id)
  return { testnets, mainnets, ids }
}
