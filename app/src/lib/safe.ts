// Safe transactions (safe.py): the fields, the core's encoding of them, the contract-signature
// form the Transaction Service takes, Safe's signature blob, and a decoder that shows what a
// transaction does. The SafeTx hash itself is always the core's.

import { type Address, decodeFunctionData, encodeFunctionData, getAddress, hexToBytes, isAddress, numberToHex, padHex, parseAbi, size, toFunctionSelector, toHex, zeroAddress } from 'viem'
import { exactUnits, feeUnits, outUnits, roundUnits } from './amounts'
import { type Approval, TEXTS as APPROVAL_TEXTS, type SupplyOf, approvalOf, approvalWarnings, unlimitedBy } from './approvals'
import type { Hex } from './db'
import { type OwnerChange, decodeOwnerChange } from './owner-calls'
import { handlerRelease } from './safe-settings'

export interface SafeTx {
  to: Address
  value: bigint
  data: Hex
  operation: 0 | 1
  safeTxGas: bigint
  baseGas: bigint
  gasPrice: bigint
  gasToken: Address
  refundReceiver: Address
  nonce: bigint
}

export function safeTx(fields: Partial<SafeTx> & { to: Address; nonce: bigint }): SafeTx {
  return {
    value: 0n,
    data: '0x',
    operation: 0,
    safeTxGas: 0n,
    baseGas: 0n,
    gasPrice: 0n,
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    ...fields,
    to: getAddress(fields.to),
  }
}

/** The most a SafeTx's refund pays, in its gas token's smallest unit (ETH: wei), without the
 * few thousand gas around the call that Safe counts too. */
export const mostPaid = (t: SafeTx): bigint => (t.safeTxGas + t.baseGas) * t.gasPrice

/** As Safe's Transaction Service returns it. */
export function fromService(x: any): SafeTx {
  const op = Number(x.operation ?? 0)
  if (op !== 0 && op !== 1) throw new Error('operation must be 0 or 1')
  return {
    to: getAddress(x.to),
    value: BigInt(x.value ?? 0),
    data: (x.data ?? '0x') as Hex,
    operation: op,
    safeTxGas: BigInt(x.safeTxGas ?? 0),
    baseGas: BigInt(x.baseGas ?? 0),
    gasPrice: BigInt(x.gasPrice ?? 0),
    gasToken: getAddress(x.gasToken ?? zeroAddress),
    refundReceiver: getAddress(x.refundReceiver ?? zeroAddress),
    nonce: BigInt(x.nonce),
  }
}

/** As the Transaction Service takes it. */
export function toService(t: SafeTx) {
  return {
    to: t.to,
    value: t.value.toString(),
    data: t.data,
    operation: t.operation,
    safeTxGas: t.safeTxGas.toString(),
    baseGas: t.baseGas.toString(),
    gasPrice: t.gasPrice.toString(),
    gasToken: t.gasToken,
    refundReceiver: t.refundReceiver,
    nonce: Number(t.nonce),
  }
}

const word = (v: bigint) => hexToBytes(padHex(numberToHex(v), { size: 32 }))

/** The core's encoding: to ‖ value ‖ operation ‖ safeTxGas ‖ baseGas ‖ gasPrice ‖ gasToken ‖
 * refundReceiver ‖ nonce ‖ data (core-wasm, decode_tx). */
export function encodeForCore(t: SafeTx): Uint8Array {
  const data = hexToBytes(t.data)
  const out = new Uint8Array(221 + data.length)
  out.set(hexToBytes(t.to), 0)
  out.set(word(t.value), 20)
  out[52] = t.operation
  out.set(word(t.safeTxGas), 53)
  out.set(word(t.baseGas), 85)
  out.set(word(t.gasPrice), 117)
  out.set(hexToBytes(t.gasToken), 149)
  out.set(hexToBytes(t.refundReceiver), 169)
  out.set(word(t.nonce), 189)
  out.set(data, 221)
  return out
}

// --- signatures ---

/** One owner's standalone contract signature (v = 0): r = owner, s = 65, v = 0, then the data's
 * length and the data. The form the Transaction Service takes. */
export function contractSignature(owner: Address, data: Uint8Array): Hex {
  const out = new Uint8Array(97 + data.length)
  out.set(hexToBytes(padHex(owner, { size: 32 })), 0)
  out.set(word(65n), 32)
  out[64] = 0
  out.set(word(BigInt(data.length)), 65)
  out.set(data, 97)
  return toHex(out)
}

export interface ParsedSignature {
  owner?: Address
  data: Uint8Array
  contract: boolean
}

/** A standalone signature as the service returns it (safe.py's parse_signature). */
export function parseSignature(sig: Hex): ParsedSignature {
  const b = hexToBytes(sig)
  if (b.length >= 97 && b[64] === 0 && BigInt(toHex(b.slice(32, 64))) === 65n) {
    const n = Number(BigInt(toHex(b.slice(65, 97))))
    if (b.length !== 97 + n) throw new Error('contract signature length mismatch')
    return { owner: getAddress(toHex(b.slice(12, 32))), data: b.slice(97), contract: true }
  }
  if (b.length === 65) return { data: b, contract: false }
  throw new Error('unknown signature form')
}

/** A 32-byte word whose bytes are all zero but the last: that byte, else undefined. */
const smallWord = (w: Uint8Array): number | undefined => (w.length === 32 && w.subarray(0, 31).every((b) => b === 0) ? w[31] : undefined)

/** The slot in an AdminOwner's transaction or message signature data, if it is one. In words of 32
 * bytes (AdminOwner.sol): a transaction [which: 0 or 1][slot][safe]…, a message [2][slot][safe]…,
 * an approved message [3][any][safe]…, which names no slot. */
export function signatureDevice(data: Uint8Array): number | undefined {
  if (data.length < 64) return undefined
  const which = smallWord(data.subarray(0, 32))
  if (which === undefined || which > 2) return undefined
  const slot = smallWord(data.subarray(32, 64))
  return slot !== undefined && slot >= 1 && slot <= 3 ? slot : undefined
}

/** Safe's signatures blob, owners in increasing order (safe.py's pack). */
export function pack(sigs: { owner: Address; data: Uint8Array; contract: boolean }[]): Hex {
  const sorted = [...sigs].sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1))
  const seen = new Set<string>()
  const parts: Uint8Array[] = []
  const dynamic: Uint8Array[] = []
  let dynLen = 0
  for (const s of sorted) {
    const o = s.owner.toLowerCase()
    if (seen.has(o)) throw new Error('a signer signs twice')
    seen.add(o)
    if (s.contract) {
      const head = new Uint8Array(65)
      head.set(hexToBytes(padHex(s.owner, { size: 32 })), 0)
      head.set(word(BigInt(65 * sorted.length + dynLen)), 32)
      parts.push(head)
      const d = new Uint8Array(32 + s.data.length)
      d.set(word(BigInt(s.data.length)), 0)
      d.set(s.data, 32)
      dynamic.push(d)
      dynLen += d.length
    } else {
      parts.push(s.data)
    }
  }
  const all = [...parts, ...dynamic]
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0))
  let i = 0
  for (const p of all) {
    out.set(p, i)
    i += p.length
  }
  return toHex(out)
}

// --- ABI ---

export const SAFE_ABI = parseAbi([
  'function nonce() view returns (uint256)',
  'function getThreshold() view returns (uint256)',
  'function getOwners() view returns (address[])',
  'function VERSION() view returns (string)',
  'function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)',
  'event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)',
  'event ExecutionFailure(bytes32 indexed txHash, uint256 payment)',
])

export const ERC20_ABI = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function balanceOf(address) view returns (uint256)',
])

export function execCalldata(t: SafeTx, signatures: Hex): Hex {
  return encodeFunctionData({
    abi: SAFE_ABI,
    functionName: 'execTransaction',
    args: [t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas, t.gasPrice, t.gasToken, t.refundReceiver, signatures],
  })
}

/** execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes) */
export const EXEC_TRANSACTION = '0x6a761202'

/** The transaction an execTransaction call runs and the signatures it passes, with the call in the
 * encoding Solidity's own encoder gives (`plain`) and whatever follows it (`rest`). Null if `data`
 * isn't that call or doesn't start with that encoding. The transaction's nonce isn't in the call:
 * it is the called Safe's own when the call runs, and 0 here. */
export function splitExec(data: Hex): { tx: SafeTx; signatures: Hex; plain: Hex; rest: Hex } | null {
  if (size(data) < 4 || data.slice(0, 10).toLowerCase() !== EXEC_TRANSACTION) return null
  try {
    const d = decodeFunctionData({ abi: SAFE_ABI, data })
    if (d.functionName !== 'execTransaction') return null
    const [to, value, inner, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, signatures] = d.args
    if (operation !== 0 && operation !== 1) return null
    const tx: SafeTx = { to: getAddress(to), value, data: inner.toLowerCase() as Hex, operation, safeTxGas, baseGas, gasPrice, gasToken: getAddress(gasToken), refundReceiver: getAddress(refundReceiver), nonce: 0n }
    const plain = execCalldata(tx, signatures).toLowerCase() as Hex
    const all = data.toLowerCase()
    if (!all.startsWith(plain)) return null
    return { tx, signatures, plain, rest: all.length > plain.length ? (`0x${all.slice(plain.length)}` as Hex) : '0x' }
  } catch {
    return null
  }
}

/** The signatures blob of an execTransaction call, if `input` is one. */
export function execSignatures(input: Hex): Hex | undefined {
  try {
    const d = decodeFunctionData({ abi: SAFE_ABI, data: input })
    return d.functionName === 'execTransaction' ? (d.args[9] as Hex) : undefined
  } catch {
    return undefined
  }
}

/** An owner's contract signature data inside Safe's signatures blob, if it signed. */
export function blobSignatureOf(blob: Hex, owner: Address, threshold?: number): Uint8Array | undefined {
  const b = hexToBytes(blob)
  const k = threshold ?? Math.floor(b.length / 65)
  for (let i = 0; i < k && 65 * i + 65 <= b.length; i++) {
    const s = b.slice(65 * i, 65 * i + 65)
    if (s[64] !== 0) continue
    const who = toHex(s.slice(12, 32))
    if (!isAddress(who) || who.toLowerCase() !== owner.toLowerCase()) continue
    const off = Number(BigInt(toHex(s.slice(32, 64))))
    if (off + 32 > b.length) return undefined
    const n = Number(BigInt(toHex(b.slice(off, off + 32))))
    if (off + 32 + n > b.length) return undefined
    return b.slice(off + 32, off + 32 + n)
  }
  return undefined
}

// --- batches: Safe's MultiSendCallOnly ---

/** Safe v1.4.1's MultiSendCallOnly at its canonical address, and its release build's code hashes,
 * with and without the trailing CBOR metadata (signer/winterlock_signer/safe_libs.json). A batch is
 * a delegatecall to it; the app builds and decodes no other. */
export const MULTISEND = {
  address: getAddress('0x9641d764fc13c8B624c04430C7356C1C7C8102e2'),
  codeHash: '0xecd5bd14a08c5d2122379900b2f272bdf107a7e92423c10dd5fe3254386c9939' as Hex,
  codeWithoutMetadataHash: '0x020e0dff866e014dea0b8ad5e465ff39eb98d31aa3c7168371bbafa9fd01b68d' as Hex,
}

const MULTISEND_ABI = parseAbi(['function multiSend(bytes transactions) payable'])

export interface Call {
  to: Address
  value: bigint
  data: Hex
}

/** Runtime code without Solidity's CBOR metadata, whose length is in the last two bytes
 * (safelibs.py's strip_metadata). */
export function stripMetadata(code: Uint8Array): Uint8Array {
  if (code.length < 2) return code
  const n = ((code[code.length - 2] << 8) | code[code.length - 1]) + 2
  return n > code.length || n > 128 ? code : code.slice(0, code.length - n)
}

/** The calldata of multiSend(bytes) for calls: per call, operation 0 ‖ to ‖ value ‖ length ‖ data. */
export function multiSendData(calls: Call[]): Hex {
  const parts = calls.map((c) => {
    const data = hexToBytes(c.data)
    const out = new Uint8Array(85 + data.length)
    out[0] = 0
    out.set(hexToBytes(c.to), 1)
    out.set(word(c.value), 21)
    out.set(word(BigInt(data.length)), 53)
    out.set(data, 85)
    return out
  })
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let i = 0
  for (const p of parts) {
    all.set(p, i)
    i += p.length
  }
  return encodeFunctionData({ abi: MULTISEND_ABI, functionName: 'multiSend', args: [toHex(all)] })
}

/** A batch's SafeTx: a delegatecall to MultiSendCallOnly. */
/** A cancel at `nonce`: 0 ETH from the Safe to itself, no data, as Safe's app's Reject makes it.
 * Executed, it uses up the nonce, so no other transaction at that nonce can execute. */
export function cancelTx(safe: Address, nonce: bigint): SafeTx {
  return safeTx({ to: safe, nonce })
}

export function batchTx(calls: Call[], nonce: bigint): SafeTx {
  return safeTx({ to: MULTISEND.address, data: multiSendData(calls), operation: 1, nonce })
}

/** The calls of a batch, if `t` is a delegatecall to MultiSendCallOnly v1.4.1 at its canonical
 * address whose payload parses exactly, with calls only; otherwise undefined. */
export function batchCalls(t: SafeTx): Call[] | undefined {
  if (t.operation !== 1 || t.value !== 0n || t.to.toLowerCase() !== MULTISEND.address.toLowerCase()) return undefined
  let payload: Uint8Array
  try {
    const d = decodeFunctionData({ abi: MULTISEND_ABI, data: t.data })
    if (encodeFunctionData({ abi: MULTISEND_ABI, functionName: 'multiSend', args: d.args as [Hex] }) !== t.data.toLowerCase()) return undefined
    payload = hexToBytes(d.args[0] as Hex)
  } catch {
    return undefined
  }
  const calls: Call[] = []
  for (let i = 0; i < payload.length; ) {
    if (payload.length - i < 85 || payload[i] !== 0) return undefined
    const to = getAddress(toHex(payload.slice(i + 1, i + 21)))
    const value = BigInt(toHex(payload.slice(i + 21, i + 53)))
    const n = BigInt(toHex(payload.slice(i + 53, i + 85)))
    if (n > BigInt(payload.length - i - 85)) return undefined
    calls.push({ to, value, data: toHex(payload.slice(i + 85, i + 85 + Number(n))) })
    i += 85 + Number(n)
  }
  return calls.length ? calls : undefined
}

// --- what a transaction does ---

export type Decoded =
  | { kind: 'cancel' }
  | { kind: 'eth'; to: Address; value: bigint }
  | { kind: 'erc20'; token: Address; to: Address; amount: bigint }
  | { kind: 'allowance'; token: Address; spender: Address; amount: bigint }
  /** another approval: increase or decrease an allowance, a collection's operator, Permit2's (approvals.ts) */
  | { kind: 'approval'; approval: Approval }
  | { kind: 'batch'; calls: { call: Call; decoding: Decoding }[] }
  | { kind: 'self'; what: string; to: Address; value: bigint; data: Hex }
  /** a change of the Safe's owners or threshold (lib/owner-calls.ts) */
  | { kind: 'owners'; change: OwnerChange }
  | { kind: 'approve'; to: Address; hash: Hex }
  | { kind: 'exec'; to: Address; inner: Decoding; signatures: number }
  | { kind: 'raw'; to: Address; value: bigint; data: Hex; selector: Hex }

export const MAX_UINT256 = 2n ** 256n - 1n

/** The tokens a decoded transaction names, for their symbols and decimals. */
export function tokensOf(d: Decoded): Address[] {
  if (d.kind === 'erc20' || d.kind === 'allowance') return [d.token]
  if (d.kind === 'approval') return d.approval.kind === 'all' ? [] : [d.approval.token]
  if (d.kind === 'batch') return d.calls.flatMap((c) => tokensOf(c.decoding.decoded))
  if (d.kind === 'exec') return tokensOf(d.inner.decoded)
  return []
}

const SAFE_SELF = parseAbi([
  'function addOwnerWithThreshold(address owner, uint256 threshold)',
  'function removeOwner(address prevOwner, address owner, uint256 threshold)',
  'function swapOwner(address prevOwner, address oldOwner, address newOwner)',
  'function changeThreshold(uint256 threshold)',
  'function enableModule(address module)',
  'function disableModule(address prevModule, address module)',
  'function setGuard(address guard)',
  'function setFallbackHandler(address handler)',
  'function setModuleGuard(address moduleGuard)',
])

/** Whether a call from the Safe changes who or what controls it: a call to itself with one of
 * these selectors (safe.py's DANGEROUS, and disableModule and Safe v1.5.0's setModuleGuard). */
export function controlsSafe(c: { to: Address; data: Hex }, safe: Address): boolean {
  if (c.to.toLowerCase() !== safe.toLowerCase() || size(c.data) < 4) return false
  const sel = c.data.slice(0, 10).toLowerCase()
  return SAFE_SELF.some((f) => toFunctionSelector(f) === sel)
}

/** Whether a call of the Safe to itself only puts a setting back (#75): a module removed, a guard
 * or module guard set to zero, or a fallback handler set to Safe's own default handler at its
 * canonical address (safe-settings.ts, DEFAULT_HANDLER), in its exact encoding: the shape the
 * takeover rule passes (safe-undo.ts, undoOf). That takes a way in away rather than adding one, so
 * it isn't flagged as a change of control. The rule's reads of the chain (the Safe's version, the
 * handler's code) are checkUndos', and this doesn't make them: a call of that shape the rule then
 * refuses, such as another release's default handler (1.3.0's on a v1.4.1 Safe) or setModuleGuard(0)
 * on a Safe before v1.5.0, is still plain here. The refusal shows on the transaction's screen. */
export function putsBack(c: { to: Address; value: bigint; data: Hex; operation?: number }, safe: Address): boolean {
  if (c.to.toLowerCase() !== safe.toLowerCase() || c.value !== 0n || (c.operation ?? 0) !== 0) return false
  let d
  try {
    d = decodeFunctionData({ abi: SAFE_SELF, data: c.data })
  } catch {
    return false
  }
  if ((encodeFunctionData({ abi: SAFE_SELF, functionName: d.functionName, args: d.args } as never) as Hex).toLowerCase() !== c.data.toLowerCase()) return false
  const a = d.args?.[0] as Address
  switch (d.functionName) {
    case 'disableModule':
      return true
    case 'setGuard':
    case 'setModuleGuard':
      return BigInt(a) === 0n
    case 'setFallbackHandler':
      return !!handlerRelease(a)
    default:
      return false
  }
}

export interface Decoding {
  decoded: Decoded
  warnings: string[]
}

/** decode's warning for a call it leaves raw: a screen that shows the call's ERC-7730 description
 * drops it (lib/readable.ts, undescribed). */
export const NOT_DECODED = 'Not decoded: check the raw call before signing'

/** What a transaction does, decoded here rather than taken from a service (safe.py's decode).
 * `executed` is for the transaction another Safe's execTransaction runs: its own approveHash or
 * execTransaction isn't read, one level as on the board. `supplyOf`: the tokens' totalSupply()
 * where the screen has read it, for an allowance unlimited in practice (#89, unlimitedBy). */
export function decode(t: SafeTx, safe: Address, executed = false, supplyOf?: SupplyOf): Decoding {
  const warnings: string[] = []
  const calls = batchCalls(t)
  if (t.operation === 1 && !calls) warnings.push('DELEGATECALL: the called code runs as the Safe itself and can change anything in it')
  // a refund in ETH to a named account is shown as such (refund.ts, describeRefund)
  if (t.gasPrice && !BigInt(t.refundReceiver)) warnings.push('Refund fields are set: the Safe pays whoever executes it')
  if (t.gasPrice && BigInt(t.gasToken)) warnings.push(`The Safe pays its gas refund in the token ${t.gasToken}`)
  if (calls) {
    // each call decoded as the Safe making it; their warnings are the batch's
    const inner = calls.map((call) => ({ call, decoding: decode(safeTx({ ...call, nonce: t.nonce }), safe, false, supplyOf) }))
    inner.forEach((c, i) => warnings.push(...c.decoding.warnings.map((w) => `Call ${i + 1}: ${w}`)))
    return { decoded: { kind: 'batch', calls: inner }, warnings }
  }
  const self = t.to.toLowerCase() === safe.toLowerCase()
  if (self && t.value === 0n && t.data === '0x' && t.operation === 0) return { decoded: { kind: 'cancel' }, warnings }
  if (t.data === '0x' || size(t.data) === 0) return { decoded: { kind: 'eth', to: t.to, value: t.value }, warnings }
  if (t.operation === 0 && t.value === 0n) {
    try {
      const d = decodeFunctionData({ abi: ERC20_ABI, data: t.data })
      const exact = (name: 'transfer' | 'approve') =>
        d.functionName === name && encodeFunctionData({ abi: ERC20_ABI, functionName: name, args: d.args as [Address, bigint] }) === t.data.toLowerCase()
      if (exact('transfer')) {
        return { decoded: { kind: 'erc20', token: t.to, to: getAddress(d.args[0] as Address), amount: d.args[1] as bigint }, warnings }
      }
      if (exact('approve')) {
        const amount = d.args[1] as bigint
        if (unlimitedBy(amount, 'token', supplyOf?.(t.to))) warnings.push(APPROVAL_TEXTS.unlimited('the Safe'))
        return { decoded: { kind: 'allowance', token: t.to, spender: getAddress(d.args[0] as Address), amount }, warnings }
      }
    } catch {
      /* not a transfer or an allowance */
    }
    const approval = approvalOf(t)
    if (approval) return { decoded: { kind: 'approval', approval }, warnings: [...warnings, ...approvalWarnings(approval, 'the Safe', supplyOf)] }
  }
  // execTransaction on another Safe, in Solidity's own encoding and nothing after it: this Safe
  // executes one of that Safe's transactions, which is in the call
  const exec = !self && !executed && t.operation === 0 && t.value === 0n ? splitExec(t.data) : null
  if (exec && exec.rest === '0x') {
    const inner = decode(exec.tx, t.to, true, supplyOf)
    warnings.push('This executes a transaction of another Safe: check that one too', ...inner.warnings.map((w) => `The executed transaction: ${w}`))
    return { decoded: { kind: 'exec', to: t.to, inner, signatures: size(exec.signatures) }, warnings }
  }
  if (!self && !executed && t.operation === 0 && t.value === 0n && size(t.data) === 36 && t.data.slice(0, 10).toLowerCase() === '0xd4d9bdcd') {
    // approveHash(bytes32) on another Safe: this Safe approves one of that Safe's transactions
    warnings.push('This approves a transaction of another Safe: check that one too')
    return { decoded: { kind: 'approve', to: t.to, hash: `0x${t.data.slice(10)}` as Hex }, warnings }
  }
  if (self) {
    const change = t.operation === 0 && t.value === 0n ? decodeOwnerChange(t.data) : null
    if (change) {
      warnings.push('This changes who controls the Safe')
      return { decoded: { kind: 'owners', change }, warnings }
    }
    try {
      const d = decodeFunctionData({ abi: SAFE_SELF, data: t.data })
      if (!putsBack(t, safe)) warnings.push('This changes who or what controls the Safe')
      return { decoded: { kind: 'self', what: d.functionName, to: t.to, value: t.value, data: t.data }, warnings }
    } catch {
      /* raw below */
    }
  }
  warnings.push(NOT_DECODED)
  return { decoded: { kind: 'raw', to: t.to, value: t.value, data: t.data, selector: t.data.slice(0, 10) as Hex }, warnings }
}

/** An amount for reading (lib/amounts.ts): about six significant digits, to the nearest. The
 * exact amount is exactUnits'; a fee, what leaves and a balance have their own rounding (fmtFee,
 * fmtOut, fmtBalance). */
export function formatUnits(v: bigint, decimals: number): string {
  return roundUnits(v, decimals, 'near')
}

/** A fee, or the most a transaction pays for its sending, for reading: three significant digits,
 * rounded up (never less than it can be), and "less than 0.000001" below that (lib/amounts.ts,
 * feeUnits). */
export const fmtFee = (v: bigint, decimals: number): string => feeUnits(v, decimals)

/** Any other amount that leaves, for reading (an allowance, a transfer out): six significant
 * digits, rounded up, and "less than 0.000001" below that (lib/amounts.ts, outUnits). */
export const fmtOut = (v: bigint, decimals: number): string => outUnits(v, decimals)

/** A balance for reading, rounded down: never more than there is. */
export const fmtBalance = (v: bigint, decimals: number): string => roundUnits(v, decimals, 'down')

export { exactUnits }

/** "0.01" in units of `decimals` as an integer; refuses more decimals than the token has. */
export function parseUnits(s: string, decimals: number): bigint {
  const t = s.trim().replace(/,/g, '')
  if (!/^\d*(\.\d*)?$/.test(t) || t === '' || t === '.') throw new Error('Enter an amount such as 0.01')
  const [w, f = ''] = t.split('.')
  if (f.length > decimals) throw new Error(`At most ${decimals} decimals`)
  return BigInt(w || '0') * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0')
}
