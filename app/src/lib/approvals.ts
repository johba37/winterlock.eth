// Approvals: what a call or a signed permit lets someone else take from the Safe, read here from
// the call's data or the typed data, never from a service.
//
//   a call       ERC-20 approve, increaseAllowance and decreaseAllowance; setApprovalForAll of an
//                ERC-721 or ERC-1155 collection; Permit2's own approve, at Permit2's address
//   a permit     typed data a site asks the Safe to sign (EIP-712): EIP-2612's Permit, DAI's
//                Permit, and Permit2's PermitSingle, PermitBatch and transfer permits. Shown as the
//                approvals they are, none refused
//
// An amount of 2^256 - 1 or 2^160 - 1 (Permit2's largest) shows as unlimited; so does one larger than
// the token's totalSupply(), where it was read: more than exists, unlimited in practice (#89,
// unlimitedBy). An amount larger than what the Safe holds now gets a line, and no more (moreThanHeld).
// The member may change the amount of an approve, an increaseAllowance or a Permit2 approve before
// signing: the call's data is encoded again here, with the new amount and nothing else changed.

import { type Address, type Hex, decodeFunctionData, encodeFunctionData, getAddress, isAddress, isAddressEqual, parseAbi } from 'viem'

export const MAX_UINT160 = 2n ** 160n - 1n
const MAX_UINT256 = 2n ** 256n - 1n
const MAX_UINT48 = 2n ** 48n - 1n

/** Permit2, at the address it has on every chain (contracts/test/integration/SafeAdminOwnerMessages.t.sol). */
export const PERMIT2 = getAddress('0x000000000022D473030F116dDEE9F6B43aC78BA3')

const TOKEN_ABI = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function increaseAllowance(address spender, uint256 addedValue) returns (bool)',
  'function decreaseAllowance(address spender, uint256 subtractedValue) returns (bool)',
  'function setApprovalForAll(address operator, bool approved)',
])
const PERMIT2_ABI = parseAbi(['function approve(address token, address spender, uint160 amount, uint48 expiration)'])

/** What an approval call lets the spender do. */
export type Approval =
  | { kind: 'erc20'; how: 'approve' | 'increase' | 'decrease'; token: Address; spender: Address; amount: bigint }
  | { kind: 'all'; collection: Address; operator: Address; approved: boolean }
  | { kind: 'permit2'; token: Address; spender: Address; amount: bigint; expiration: bigint }

/** An approval's amount kind (unlimitedBy). */
export const amountKind = (a: Extract<Approval, { kind: 'erc20' | 'permit2' }>): AmountKind => (a.kind === 'permit2' ? 'permit2' : a.how === 'decrease' ? 'decrease' : 'token')

/** Whether an approval call's amount is unlimited, and how (unlimitedBy); a collection's has none. */
export const approvalUnlimited = (a: Approval, supplyOf?: SupplyOf): 'max' | 'supply' | undefined =>
  a.kind === 'all' ? undefined : unlimitedBy(a.amount, amountKind(a), supplyOf?.(a.token))

/** What an amount is: an ERC-20 allowance, an EIP-2612 permit's value or a Permit2 transfer's
 * amount ('token', a uint256); a Permit2 allowance ('permit2', a uint160); a decreaseAllowance
 * ('decrease'), which only lowers one. */
export type AmountKind = 'token' | 'permit2' | 'decrease'

/** A token's totalSupply() by its address, where it was read; undefined where it wasn't, or the read
 * failed or returned nothing. */
export type SupplyOf = (token: Address) => bigint | undefined

/** The supplies a screen's token record holds, by address in lower case. */
export const suppliesIn =
  (tokens: Record<string, { supply?: bigint } | undefined>): SupplyOf =>
  (token) =>
    tokens[token.toLowerCase()]?.supply

/**
 * Whether an allowance's amount is unlimited, and how (#80, #89). Every screen decides it here: the
 * warnings, a permit's hold, the transaction screens and the balance box's list.
 *   'max'     the largest number its kind carries: 2^256 - 1, or 2^160 - 1 (Permit2's, which sites
 *             use for ERC-20 allowances too)
 *   'supply'  more than the token's totalSupply(): more than all of it that exists, so unlimited in
 *             practice. No honest request asks for more than exists
 *   undefined limited; or a decreaseAllowance, which only lowers one
 * `supply`: undefined where it wasn't read or the read failed: then the exact test alone.
 */
export function unlimitedBy(amount: bigint, kind: AmountKind, supply?: bigint): 'max' | 'supply' | undefined {
  if (kind === 'decrease') return undefined
  if (amount === MAX_UINT160 || (kind === 'token' && amount === MAX_UINT256)) return 'max'
  if (supply !== undefined && amount > supply) return 'supply'
  return undefined
}

/** Whether an amount is more than the Safe holds of the token now (`held`, where it was read), and
 * not unlimited already: one line says the spender may also take what it receives later (#89). No
 * hold. */
export function moreThanHeld(amount: bigint, kind: AmountKind, held?: bigint, supply?: bigint): boolean {
  return held !== undefined && kind !== 'decrease' && !unlimitedBy(amount, kind, supply) && amount > held
}

/** The approval a call makes, if it is one: one of the calls above in Solidity's own encoding,
 * nothing after it, and no ETH sent with it. Permit2's approve only at Permit2's address. */
export function approvalOf(c: { to: Address; value: bigint; data: Hex }): Approval | undefined {
  if (c.value !== 0n) return undefined
  const data = c.data.toLowerCase() as Hex
  try {
    if (isAddressEqual(c.to, PERMIT2)) {
      const d = decodeFunctionData({ abi: PERMIT2_ABI, data })
      if (encodeFunctionData({ abi: PERMIT2_ABI, functionName: 'approve', args: d.args }) !== data) return undefined
      const [token, spender, amount, expiration] = d.args
      return { kind: 'permit2', token: getAddress(token), spender: getAddress(spender), amount, expiration: BigInt(expiration) }
    }
    const d = decodeFunctionData({ abi: TOKEN_ABI, data })
    if ((encodeFunctionData({ abi: TOKEN_ABI, functionName: d.functionName, args: d.args } as never) as Hex) !== data) return undefined
    if (d.functionName === 'setApprovalForAll') return { kind: 'all', collection: getAddress(c.to), operator: getAddress(d.args[0]), approved: d.args[1] }
    const how = d.functionName === 'approve' ? 'approve' : d.functionName === 'increaseAllowance' ? 'increase' : 'decrease'
    return { kind: 'erc20', how, token: getAddress(c.to), spender: getAddress(d.args[0]), amount: d.args[1] }
  } catch {
    return undefined
  }
}

/** The warnings of approvals and permits, in one place (wl-market reads them). `it`: the Safe as
 * the screen names it, "the Safe", or "your wallet" on the member's own (#80). On the screens in
 * data-testid="approval-warning" (a site's approval call), "permit-warning" (a permit) and
 * "decode-warning" (elsewhere, for "the Safe"). */
export const TEXTS = {
  unlimited: (it: string) => `Unlimited allowance: the spender may take all of this token ${it} holds now or receives later, until the allowance is changed`,
  unlimitedPermit2: (it: string) => `Unlimited allowance through Permit2: the spender may take all of this token ${it} lets Permit2 move, until the approval expires`,
  collection: (it: string) => `The operator may transfer every item of this collection ${it} holds now or receives later, until the approval is withdrawn`,
  unlimitedTransfer: (it: string) => `Unlimited amount: the spender may take, in one transfer, all of this token ${it} lets Permit2 move`,
  /** `holder`: the address the permit names; `self`: "this Safe" or "your wallet" */
  holder: (holder: string, self: string) => `It names ${holder} as the holder of the tokens, not ${self}`,
  /** an amount above what the Safe holds now (#89; data-testid="permit-above-held",
   * "balance-change-above-held") */
  aboveHeld: (it: string) => `More than ${it} holds now: the spender may also take what it receives later, up to this amount.`,
}

/** The warnings an approval gets: an unlimited amount (unlimitedBy, with the token's supply where
 * `supplyOf` knows it), or a whole collection. `it`: the Safe as the screen names it (TEXTS); decode
 * (safe.ts) words them for "the Safe". */
export function approvalWarnings(a: Approval, it = 'the Safe', supplyOf?: SupplyOf): string[] {
  if (a.kind === 'all') return a.approved ? [TEXTS.collection(it)] : []
  if (!approvalUnlimited(a, supplyOf)) return []
  return [a.kind === 'permit2' ? TEXTS.unlimitedPermit2(it) : TEXTS.unlimited(it)]
}

/** Whether the member may change the amount: approve, increaseAllowance and Permit2's approve. */
export const editable = (a: Approval | undefined): a is Extract<Approval, { kind: 'erc20' | 'permit2' }> =>
  !!a && (a.kind === 'permit2' || (a.kind === 'erc20' && a.how !== 'decrease'))

/** The largest amount the call takes. */
export const maxAmount = (a: Extract<Approval, { kind: 'erc20' | 'permit2' }>): bigint => (a.kind === 'permit2' ? MAX_UINT160 : MAX_UINT256)

/** The same call with another amount: only the amount changes in its data. Throws for a call that
 * isn't an approval the member may change, or an amount it can't carry. */
export function withAmount<C extends { to: Address; value: bigint; data: Hex }>(c: C, amount: bigint): C {
  const a = approvalOf(c)
  if (!editable(a)) throw new Error('This call’s amount can’t be changed here.')
  if (amount < 0n || amount > maxAmount(a)) throw new Error('That amount doesn’t fit the call.')
  const data =
    a.kind === 'permit2'
      ? encodeFunctionData({ abi: PERMIT2_ABI, functionName: 'approve', args: [a.token, a.spender, amount, Number(a.expiration)] })
      : encodeFunctionData({ abi: TOKEN_ABI, functionName: a.how === 'approve' ? 'approve' : 'increaseAllowance', args: [a.spender, amount] })
  return { ...c, data }
}

/** A time in seconds since 1970, as the approvals show it: UTC to the minute. */
export function when(seconds: bigint): string {
  if (seconds > 253_402_300_799n) return 'after the year 9999'
  return `${new Date(Number(seconds) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

// --- permits: typed data ---

/** What a permit lets the spender take, once its signature is used. */
export type Permit =
  /** EIP-2612: the token is the typed data's verifyingContract */
  | { kind: 'eip2612'; token: Address; owner: Address; spender: Address; value: bigint; nonce: bigint; deadline: bigint }
  /** DAI's permit: all or nothing; expiry 0 has no end */
  | { kind: 'dai'; token: Address; holder: Address; spender: Address; allowed: boolean; nonce: bigint; expiry: bigint }
  /** Permit2's allowance (PermitSingle, PermitBatch): each token up to an amount until its expiration */
  | { kind: 'permit2'; spender: Address; details: { token: Address; amount: bigint; expiration: bigint }[]; sigDeadline: bigint }
  /** Permit2's transfer (PermitTransferFrom and its batch and witness forms): each amount once */
  | { kind: 'permit2-transfer'; spender: Address; permitted: { token: Address; amount: bigint }[]; nonce: bigint; deadline: bigint; witness?: string }

export interface TypedData {
  domain: Record<string, unknown>
  types: Record<string, unknown>
  primaryType: string
  message: unknown
}

/** A type's fields as one string, "address owner,address spender", or undefined. */
function fieldsOf(types: Record<string, unknown>, name: string): string | undefined {
  const t = types[name]
  if (!Array.isArray(t)) return undefined
  const out: string[] = []
  for (const f of t) {
    if (!f || typeof f !== 'object' || typeof (f as any).type !== 'string' || typeof (f as any).name !== 'string') return undefined
    out.push(`${(f as any).type} ${(f as any).name}`)
  }
  return out.join(',')
}

const addr = (v: unknown): Address => {
  if (typeof v !== 'string' || !isAddress(v, { strict: false })) throw new Error('not an address')
  return getAddress(v)
}
const uint = (v: unknown, max = MAX_UINT256): bigint => {
  if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'bigint') throw new Error('not a number')
  const n = BigInt(v)
  if (n < 0n || n > max) throw new Error('out of range')
  return n
}
const bool = (v: unknown): boolean => {
  if (typeof v !== 'boolean') throw new Error('not a bool')
  return v
}
const obj = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object')
  return v as Record<string, unknown>
}
const list = (v: unknown): unknown[] => {
  if (!Array.isArray(v)) throw new Error('not a list')
  return v
}

const DETAILS = 'address token,uint160 amount,uint48 expiration,uint48 nonce'
const PERMISSIONS = 'address token,uint256 amount'
const TRANSFER = 'address spender,uint256 nonce,uint256 deadline'

/** The permit a site's typed data is, if it has one of the shapes above; otherwise undefined. */
export function permitOf(td: TypedData): Permit | undefined {
  try {
    const m = obj(td.message)
    const own = fieldsOf(td.types, td.primaryType)
    if (td.primaryType === 'Permit' && own === 'address owner,address spender,uint256 value,uint256 nonce,uint256 deadline') {
      return { kind: 'eip2612', token: addr(td.domain.verifyingContract), owner: addr(m.owner), spender: addr(m.spender), value: uint(m.value), nonce: uint(m.nonce), deadline: uint(m.deadline) }
    }
    if (td.primaryType === 'Permit' && own === 'address holder,address spender,uint256 nonce,uint256 expiry,bool allowed') {
      return { kind: 'dai', token: addr(td.domain.verifyingContract), holder: addr(m.holder), spender: addr(m.spender), allowed: bool(m.allowed), nonce: uint(m.nonce), expiry: uint(m.expiry) }
    }
    if (td.domain.name !== 'Permit2' || !isAddressEqual(addr(td.domain.verifyingContract), PERMIT2)) return undefined
    const details = (v: unknown) => {
      const d = obj(v)
      return { token: addr(d.token), amount: uint(d.amount, MAX_UINT160), expiration: uint(d.expiration, MAX_UINT48) }
    }
    const permitted = (v: unknown) => {
      const p = obj(v)
      return { token: addr(p.token), amount: uint(p.amount) }
    }
    if (fieldsOf(td.types, 'PermitDetails') === DETAILS) {
      if (td.primaryType === 'PermitSingle' && own === 'PermitDetails details,address spender,uint256 sigDeadline')
        return { kind: 'permit2', spender: addr(m.spender), details: [details(m.details)], sigDeadline: uint(m.sigDeadline) }
      if (td.primaryType === 'PermitBatch' && own === 'PermitDetails[] details,address spender,uint256 sigDeadline')
        return { kind: 'permit2', spender: addr(m.spender), details: list(m.details).map(details), sigDeadline: uint(m.sigDeadline) }
    }
    if (fieldsOf(td.types, 'TokenPermissions') === PERMISSIONS && own) {
      const transfer = (first: string, many: boolean): Permit | undefined => {
        if (!own.startsWith(`${first},${TRANSFER}`)) return undefined
        const rest = own.slice(`${first},${TRANSFER}`.length)
        const witness = rest === '' ? undefined : rest.match(/^,([A-Za-z_$][\w$]*) witness$/)?.[1]
        if (rest !== '' && !witness) return undefined
        return {
          kind: 'permit2-transfer',
          spender: addr(m.spender),
          permitted: many ? list(m.permitted).map(permitted) : [permitted(m.permitted)],
          nonce: uint(m.nonce),
          deadline: uint(m.deadline),
          ...(witness ? { witness } : {}),
        }
      }
      if (td.primaryType === 'PermitTransferFrom' || td.primaryType === 'PermitWitnessTransferFrom') return transfer('TokenPermissions permitted', false)
      if (td.primaryType === 'PermitBatchTransferFrom' || td.primaryType === 'PermitBatchWitnessTransferFrom') return transfer('TokenPermissions[] permitted', true)
    }
    return undefined
  } catch {
    return undefined
  }
}

/** The tokens a permit names, for their symbols and decimals. */
export function permitTokens(p: Permit): Address[] {
  if (p.kind === 'eip2612' || p.kind === 'dai') return [p.token]
  if (p.kind === 'permit2') return p.details.map((d) => d.token)
  return p.permitted.map((x) => x.token)
}

/** A permit's amounts, each with its token and kind (unlimitedBy); DAI's has none: it allows all or
 * nothing. */
export function permitAmounts(p: Permit): { token: Address; amount: bigint; kind: AmountKind }[] {
  if (p.kind === 'eip2612') return [{ token: p.token, amount: p.value, kind: 'token' }]
  if (p.kind === 'dai') return []
  if (p.kind === 'permit2') return p.details.map((d) => ({ token: d.token, amount: d.amount, kind: 'permit2' as const }))
  return p.permitted.map((x) => ({ token: x.token, amount: x.amount, kind: 'token' as const }))
}

/** The warnings a permit gets: an unlimited amount (unlimitedBy, with the tokens' supplies where
 * `supplyOf` knows them), and a holder that isn't this Safe. `wallet`: the site's Safe is the
 * member's own, "your wallet" (#80). */
export function permitWarnings(p: Permit, safe: Address, wallet = false, supplyOf?: SupplyOf): string[] {
  const out: string[] = []
  const it = wallet ? 'your wallet' : 'the Safe'
  const holder = p.kind === 'eip2612' ? p.owner : p.kind === 'dai' ? p.holder : undefined
  if (holder && !isAddressEqual(holder, safe)) out.push(TEXTS.holder(holder, wallet ? 'your wallet' : 'this Safe'))
  if (!permitUnlimited(p, supplyOf)) return out
  out.push(p.kind === 'permit2' ? TEXTS.unlimitedPermit2(it) : p.kind === 'permit2-transfer' ? TEXTS.unlimitedTransfer(it) : TEXTS.unlimited(it))
  return out
}

/** Whether a permit allows an unlimited amount (unlimitedBy, with the tokens' supplies where
 * `supplyOf` knows them), or is DAI's all-or-nothing allowance: signing it is held, and Sign is not
 * the screen's first button (#80, #81, #89). The site submits the values it asked for, so the
 * amount can't be changed here as an approval's can. */
export function permitUnlimited(p: Permit, supplyOf?: SupplyOf): boolean {
  if (p.kind === 'dai') return p.allowed
  return permitAmounts(p).some((x) => !!unlimitedBy(x.amount, x.kind, supplyOf?.(x.token)))
}
