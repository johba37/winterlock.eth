// Copies once from Sepolia what the browser specs use there and the repository doesn't build, into
// sepolia-copy.json, for the specs' local chain (sepolia-state.ts): each contract's runtime code and
// the storage it needs, at one block. Copied, not built: the app and the relayer check Safe's code by
// its hash, and Safes' addresses follow from the factory's code, so only Safe's canonical bytes do;
// the others are what Sepolia runs. It also notes the code hashes of Winterlock's own contracts
// there, which sepolia-state.ts compares with what it builds.
//
// Run it again when Sepolia changes what the specs need (a new Safe release, another token):
//   node e2e/sepolia-copy.ts https://ethereum-sepolia-rpc.publicnode.com
// Reads only.

import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Address, type Hex, createPublicClient, getAddress, http, keccak256, numberToHex, pad, sliceHex } from 'viem'

const here = dirname(fileURLToPath(import.meta.url))
const rpc = process.argv[2]
if (!rpc) throw new Error('usage: node e2e/sepolia-copy.ts RPC_URL')

/** EIP-1967's implementation and admin slots, which Circle's FiatTokenProxy uses */
const IMPLEMENTATION_SLOT: Hex = '0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3'
const ADMIN_SLOT: Hex = '0x10d6a54a4754c8869d6886b5f5d7fbfa5b4522237ea5c60d11bc4e7a1ff9390b'
const slots = (from: number, to: number): Hex[] => Array.from({ length: to - from + 1 }, (_, i) => pad(numberToHex(from + i), { size: 32 }))

interface Want {
  name: string
  address: Address
  /** storage slots to copy */
  slots?: Hex[]
  /** the code hash the app pins, checked */
  codeHash?: Hex
}

const WANT: Want[] = [
  // Safe v1.4.1's canonical deployments (safe-deployments); the singleton's constructor sets its
  // threshold (slot 4) to 1, so that nobody can set it up
  { name: 'SafeL2 1.4.1', address: '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762', slots: slots(4, 4) },
  { name: 'SafeProxyFactory 1.4.1', address: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67' },
  // src/lib/safe-undo.ts DEFAULT_HANDLER
  { name: 'CompatibilityFallbackHandler 1.4.1', address: '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99', codeHash: '0x7c6007a5d711cea8dfd5d91f5940ec29c7f200fe511eb1fc1397b367af3c42f9' },
  // src/lib/safe.ts MULTISEND
  { name: 'MultiSendCallOnly 1.4.1', address: '0x9641d764fc13c8B624c04430C7356C1C7C8102e2', codeHash: '0xecd5bd14a08c5d2122379900b2f272bdf107a7e92423c10dd5fe3254386c9939' },
  // the relayer's first setups (one aggregate3)
  { name: 'Multicall3', address: '0xcA11bde05977b3631167028862bE2a173976CA11' },
  // Uniswap's Permit2 (src/lib/approvals.ts): its domain is in its code (immutables)
  { name: 'Permit2', address: '0x000000000022D473030F116dDEE9F6B43aC78BA3' },
  // WETH9: name, symbol and decimals are storage (slots 0 to 2)
  { name: 'WETH9', address: '0xfff9976782d46cc05630d1f6ebab18b2324d6b14', slots: slots(0, 2) },
  // Circle's USDC: the proxy's admin and implementation, and FiatTokenV2_2's own state up to its
  // initialized version (slots 0 to 18: owner, pauser, blacklister, name, symbol, decimals,
  // currency, master minter, total supply, rescuer, ...); no holder's balance
  { name: 'USDC (FiatTokenProxy)', address: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', slots: [...slots(0, 18), IMPLEMENTATION_SLOT, ADMIN_SLOT] },
  // the library USDC's implementation is linked to (SignatureChecker: its EIP-1271 checks), which
  // it calls with a delegatecall
  { name: 'USDC SignatureChecker', address: '0x36939d5a1ca73901058f3fa2ba0b7546e7144d7a' },
]

/** Winterlock's contracts, which sepolia-state.ts builds: their code hashes here, for a comparison */
const BUILT: { name: string; address: Address }[] = [
  { name: 'AdminOwner', address: '0xE84aFA7209adE375D34b3BC64c03158Cf3e71eA8' },
  { name: 'LeanSphincsFVerifier', address: '0x065259C4799A415065184B1e4d622517859A2adf' },
  { name: 'WotsVerifierD6', address: '0xE26788f72565bFf28a5Cc7a34a82585203E8e6d2' },
]

const client = createPublicClient({ transport: http(rpc, { retryCount: 5 }) })
const block = await client.getBlock({ blockTag: 'latest' })
const blockNumber = block.number
const code = async (address: Address) => {
  const c = await client.getCode({ address, blockNumber })
  if (!c || c === '0x') throw new Error(`no code at ${address} on Sepolia`)
  return c
}

const contracts = []
for (const w of WANT) {
  const c = await code(w.address)
  const codeHash = keccak256(c)
  if (w.codeHash && codeHash !== w.codeHash) throw new Error(`${w.name}: its code on Sepolia isn’t the one the app pins`)
  const storage: Record<Hex, Hex> = {}
  for (const s of w.slots ?? []) {
    const v = (await client.getStorageAt({ address: w.address, slot: s, blockNumber })) ?? '0x'
    if (BigInt(v) !== 0n) storage[s] = v
  }
  contracts.push({ name: w.name, address: getAddress(w.address), codeHash, code: c, storage })
  // a proxy's implementation, which keeps no state of its own
  const impl = storage[IMPLEMENTATION_SLOT]
  if (impl) {
    const address = getAddress(sliceHex(impl, 12))
    const ic = await code(address)
    contracts.push({ name: `${w.name.replace(/ \(.*\)$/, '')} implementation`, address, codeHash: keccak256(ic), code: ic, storage: {} })
  }
}
const linked = contracts.find((c) => c.name === 'USDC implementation')!
if (!linked.code.toLowerCase().includes('36939d5a1ca73901058f3fa2ba0b7546e7144d7a')) throw new Error('USDC’s implementation links another SignatureChecker: copy that one')
const built = []
for (const b of BUILT) built.push({ ...b, codeHash: keccak256(await code(b.address)) })

const out = {
  _comment: `Copied from Sepolia at block ${blockNumber} by sepolia-copy.ts, for the browser specs' local chain (sepolia-state.ts). Do not edit.`,
  block: { number: Number(blockNumber), baseFee: numberToHex(block.baseFeePerGas ?? 0n), gasLimit: numberToHex(block.gasLimit) },
  contracts,
  built,
}
writeFileSync(join(here, 'sepolia-copy.json'), `${JSON.stringify(out, null, 1)}\n`)
console.log(`copied ${contracts.length} contracts at block ${blockNumber}`)
