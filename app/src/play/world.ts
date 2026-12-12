// The play page's sample data: one owner whose admin key is on a phone, this browser's key in slot 1
// and another browser's in slot 2, a team Safe (2 of 3) holding ETH, USDC and WETH with two transfers
// waiting (ETH to bob.eth, USDC to carol.eth), and the member's own Winterlock Wallet, funded, not
// created yet. Bob and Carol have ENS names and are in the address book. The chain, the relayer and
// Safe's service are the unit tests' stand-ins (#62), in this page's memory, with USDC, WETH and
// ENS's resolver as contracts on the chain; every other address on the network is refused.
// Everything is fixed, so each visit to a state looks the same.

import { type Address, type Hex, concat, decodeFunctionData, encodeFunctionData, encodeFunctionResult, getAddress, hexToBigInt, keccak256, padHex, parseAbi, parseEther, parseUnits, size, slice, toBytes, toEventSelector } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { type CallHandler, ChainStandIn, type Endpoint, revert, safeTxHashOf, stubNetwork } from '../../test/chain-stand-in'
import { QueueStandIn, RelayerStandIn } from '../../test/queue-stand-in'
import { addSafe } from '../lib/admin-join'
import { ETH_LOG_SIMULATE, WETH as WETHS } from '../lib/balance-changes'
import { ENS_RESOLVER } from '../lib/ens'
import { putBookEntry } from '../lib/recipients'
import { chainById } from '../lib/chains'
import { chooseSafe } from '../lib/current'
import { ADMIN_KEYS, type AdminDeviceRecord, type KeyRef, putOp, putSetting, putTree, treeId, writeStrict } from '../lib/db'
import { type SafeTx, safeTx, toService } from '../lib/safe'
import { soloSafe } from '../lib/solo'
import { createVault } from '../lib/vault'
import { VERIFIER_F, ownerOf, standInCore } from './core'

/** The password of the play page's browser. */
export const PASSWORD = 'play password'
export const CHAIN = 11155111

const fixed = (label: string): Hex => keccak256(toBytes(`winterlock play: ${label}`))
const address = (label: string): Address => getAddress(slice(fixed(label), 12))

export const FIRST_ADMIN: KeyRef = { verifier: VERIFIER_F, key: fixed('admin key') }
export const OWNER = ownerOf(FIRST_ADMIN.verifier, FIRST_ADMIN.key)
/** This browser's key (slot 1) and another browser's (slot 2). */
const KEY = fixed('this browser’s key')
const OTHER_KEY = fixed('another browser’s key')
/** The Safe's other two owners: ordinary accounts. The first proposed the waiting transfer. */
export const PROPOSER = privateKeyToAccount(fixed('proposer'))
export const THIRD_OWNER = address('third owner')
export const SAFE = address('team safe')
export const WALLET = soloSafe(OWNER)
/** The people the sample data pays, each with an ENS name, and in the address book. */
export const BOB = address('bob')
export const CAROL = address('carol')
const NAMES: Record<string, string> = { [BOB.toLowerCase()]: 'bob.eth', [CAROL.toLowerCase()]: 'carol.eth' }
/** Sepolia's USDC (Circle's) and WETH. */
export const USDC: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'
export const WETH = WETHS[CHAIN]
/** Who a site's transaction pays. */
export const PAYEE: Address = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
/** The sample site: `site` connects it to the team Safe. */
export const SITE = 'https://app.example.org'
const ROOT = fixed('key tree root')

const ERC20 = parseAbi([
  'function balanceOf(address owner) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function name() view returns (string)',
  'function totalSupply() view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'function approve(address spender, uint256 amount) returns (bool)',
])

/** The transfers waiting in the team Safe's queue, at its next two nonces: 0.25 ETH to Bob, then
 * 500 USDC to Carol. */
export const WAITING: SafeTx = safeTx({ to: BOB, value: parseEther('0.25'), nonce: 3n })
export const WAITING_HASH = safeTxHashOf(CHAIN, SAFE, WAITING)
export const WAITING_USDC: SafeTx = safeTx({ to: USDC, value: 0n, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [CAROL, parseUnits('500', 6)] }), nonce: 4n })
export const WAITING_USDC_HASH = safeTxHashOf(CHAIN, SAFE, WAITING_USDC)

/** An ERC-20 token's reads, with fixed balances; a transfer or an approval answers true and changes nothing. */
function token(symbol: string, name: string, decimals: number, balances: [Address, bigint][]): CallHandler {
  const held = new Map(balances.map(([a, b]) => [a.toLowerCase(), b]))
  return (data) => {
    let d
    try {
      d = decodeFunctionData({ abi: ERC20, data })
    } catch {
      throw revert()
    }
    const result = (
      {
        balanceOf: () => held.get(String(d.args?.[0]).toLowerCase()) ?? 0n,
        decimals: () => decimals,
        symbol: () => symbol,
        name: () => name,
        totalSupply: () => 10n ** 15n,
        allowance: () => 0n,
        transfer: () => true,
        approve: () => true,
      } as Record<string, () => unknown>
    )[d.functionName]()
    return encodeFunctionResult({ abi: ERC20, functionName: d.functionName, result } as never)
  }
}

const REVERSE = parseAbi(['function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)'])

/** ENS's Universal Resolver: the primary names of Bob and Carol; any other address has none. */
const ens: CallHandler = (data) => {
  let d
  try {
    d = decodeFunctionData({ abi: REVERSE, data })
  } catch {
    throw revert()
  }
  const name = NAMES[String(d.args[0]).toLowerCase()]
  if (!name) throw revert()
  const resolver = getAddress(ENS_RESOLVER[CHAIN])
  return encodeFunctionResult({ abi: REVERSE, functionName: 'reverse', result: [name, resolver, resolver] })
}

const EXEC = parseAbi(['function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)'])
const MULTI_SEND = parseAbi(['function multiSend(bytes transactions) payable'])
const TRANSFER_EVENT = toEventSelector('Transfer(address,address,uint256)')

/** MultiSend's packed calls: operation, to, value, the data's length, the data. */
function multiSendCalls(data: Hex): { to: Address; value: bigint; data: Hex }[] {
  const packed = decodeFunctionData({ abi: MULTI_SEND, data }).args[0]
  const out: { to: Address; value: bigint; data: Hex }[] = []
  for (let at = 0; at < size(packed); ) {
    const to = getAddress(slice(packed, at + 1, at + 21))
    const value = hexToBigInt(slice(packed, at + 21, at + 53))
    const length = Number(hexToBigInt(slice(packed, at + 53, at + 85)))
    out.push({ to, value, data: length ? slice(packed, at + 85, at + 85 + length) : '0x' })
    at += 85 + length
  }
  return out
}

const transferLog = (address: string, from: Address, to: Address, amount: bigint) => ({
  address,
  topics: [TRANSFER_EVENT, padHex(from, { size: 32 }), padHex(to, { size: 32 })],
  data: padHex(`0x${amount.toString(16)}`, { size: 32 }),
})

/** eth_simulateV1 as Sepolia's public endpoint answers the app's run of a SafeTx (lib/balance-
 * changes.ts): execTransaction succeeds; each ETH transfer is logged at 0xEeee…EEeE, and a token's
 * transfer by the token. The Safe's call is one call, or MultiSendCallOnly's calls. */
function simulateV1(method: string, params: any[]): unknown {
  if (method !== 'eth_simulateV1') return undefined
  const call = params[0].blockStateCalls[0].calls[0] as { to: Address; data: Hex }
  const safe = getAddress(call.to)
  const [to, value, data, operation] = decodeFunctionData({ abi: EXEC, data: call.data }).args
  const calls = operation === 1 ? multiSendCalls(data) : [{ to, value, data }]
  const logs = calls.flatMap((c) => [
    ...(c.value > 0n ? [transferLog(ETH_LOG_SIMULATE, safe, c.to, c.value)] : []),
    ...(c.data.startsWith('0xa9059cbb') ? (([r, amount]) => [transferLog(c.to.toLowerCase(), safe, r, amount)])(decodeFunctionData({ abi: ERC20, data: c.data }).args as [Address, bigint]) : []),
  ])
  return [{ calls: [{ status: '0x1', returnData: padHex('0x1', { size: 32 }), gasUsed: '0x186a0', logs }] }]
}

export type World = ReturnType<typeof standIns>

/** The chain, the relayer and Safe's service, as the sample data has them. */
export function standIns() {
  const core = standInCore()
  const chain = new ChainStandIn({ core })
  const relayer = new RelayerStandIn({ chain, currencies: { ETH: null, USDC } })
  const service = new QueueStandIn({ kind: 'service', base: chainById(CHAIN).service!, chain })
  chain.addSafe({ address: SAFE, owners: [OWNER, PROPOSER.address, THIRD_OWNER], threshold: 2, nonce: 3, balance: parseEther('1.42') })
  chain.setBalance(WALLET, parseEther('0.3'))
  chain.setContract(USDC, token('USDC', 'USDC', 6, [[SAFE, parseUnits('2480', 6)], [WALLET, parseUnits('120', 6)]]))
  chain.setContract(WETH, token('WETH', 'Wrapped Ether', 18, [[SAFE, parseEther('0.75')], [WALLET, parseEther('0.05')]]))
  chain.setContract(ENS_RESOLVER[CHAIN], ens)
  chain.intercept(simulateV1)
  chain.addAdminOwner({
    address: OWNER,
    admin: FIRST_ADMIN,
    counter: 2,
    slots: { 1: { verifier: VERIFIER_F, key: KEY, setting: 1 }, 2: { verifier: VERIFIER_F, key: OTHER_KEY, setting: 2 } },
    trees: [{ safe: SAFE, slot: 1, root: ROOT, setting: 1, start: 0, height: 10 }],
  })
  return { core, chain, relayer, service }
}

/** fetch from now on: this page's own files as they are, the stand-ins, and nothing else. */
export function network(w: World) {
  const own = globalThis.fetch?.bind(globalThis)
  const here: Endpoint = {
    handles: (url) => typeof location !== 'undefined' && new URL(url, location.href).origin === location.origin,
    handle: (url, init) => own(url, init),
  }
  const refused: Endpoint = {
    handles: () => true,
    handle: async (url) => {
      console.warn(`play: refused ${url}`)
      throw new TypeError(`The play page reaches nothing on the network: ${url}`)
    },
  }
  stubNetwork(here, w.chain, w.relayer, w.service, refused)
}

// --- seeds: what a state writes into this browser's storage ---

/** The password set, and unlocked. One PBKDF2 round instead of the app's 600,000. */
export const password = (db: IDBDatabase) => createVault(db, PASSWORD, 1)

/** The RPC and the relayer: the stand-ins. */
export async function settings(db: IDBDatabase, w: World) {
  await putSetting(db, `rpc:${CHAIN}`, w.chain.rpcUrl)
  await putSetting(db, 'relayer', w.relayer.url)
}

const word = (n: number | Hex) => padHex(typeof n === 'number' ? `0x${n.toString(16)}` : n, { size: 32 })
/** setSlot's call as the owner takes it (admin-chain.ts, opOfCall). */
const setSlotCall = (slot: number, key: Hex) => concat(['0x8acdb3b6', word(slot), word(0), word(0), word(VERIFIER_F), key, word(0)])

/** This browser paired: its key in slot 1 by operation 1, another browser's in slot 2 by operation
 * 2, both signed on the phone; its key tree for the team Safe. */
export async function paired(db: IDBDatabase) {
  const at = Date.now()
  const dev: AdminDeviceRecord = {
    id: 'this',
    kind: 'admin',
    keys: ADMIN_KEYS,
    owner: OWNER,
    firstAdmin: FIRST_ADMIN,
    adminDevice: 'phone',
    txDevice: 'browser',
    seed: fixed('device seed'),
    publicKey: KEY,
    keptLeaves: fixed('kept leaves'),
    slot: 1,
    setting: 1,
    createdAt: at,
  }
  await writeStrict(db, 'device', [dev])
  for (const [number, key] of [KEY, OTHER_KEY].entries())
    await putOp(db, { owner: OWNER, number: number + 1, op: { kind: 'set', slot: number + 1, was: null, key: { verifier: VERIFIER_F, key } }, request: '', signer: FIRST_ADMIN, call: setSlotCall(number + 1, key), at })
  await putTree(db, { id: treeId(CHAIN, SAFE, ROOT), chain: CHAIN, safe: SAFE, owner: OWNER, device: 1, generation: 1, start: 0, height: 10, salt: fixed('tree salt'), root: ROOT, cache: '0x', createdAt: at, relayerFirst: true })
}

/** The team Safe and the Winterlock Wallet in the member's list; `first` shows at the start. */
export async function safes(db: IDBDatabase, first: Address = SAFE) {
  await addSafe(db, CHAIN, SAFE)
  await addSafe(db, CHAIN, WALLET, true)
  await chooseSafe(db, CHAIN, first)
}

/** The two transfers proposed at the relayer, each with the proposer's signature: one of the two
 * each needs. */
export async function waiting(w: World) {
  for (const [tx, hash] of [[WAITING, WAITING_HASH], [WAITING_USDC, WAITING_USDC_HASH]] as const) {
    const a = await w.relayer.queue.propose(SAFE, { ...toService(tx), contractTransactionHash: hash, sender: PROPOSER.address, signature: await PROPOSER.sign({ hash }) })
    if (a.status >= 300) throw new Error(`the relayer’s stand-in refused the proposal: ${JSON.stringify(a.body)}`)
  }
}

/** Bob and Carol in the address book. */
export async function book(db: IDBDatabase) {
  await putBookEntry(db, BOB, 'Bob')
  await putBookEntry(db, CAROL, 'Carol')
}

/** `origin` connected to the team Safe. */
export const site = (db: IDBDatabase, origin = SITE) => putSetting(db, 'dappSites', [{ origin, chain: CHAIN, safe: SAFE, at: Date.now() }])
