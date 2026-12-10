// POST /quote: the refund fields for a Safe transaction, the hash its owners sign, and the total.
//
// Gas can't be measured before the signatures exist, and asking an owner to sign twice is out of
// the question (a nonce has two one-time keys), so the quote estimates: the inner call by Safe's
// SimulateTxAccessor at the latest block, the rest from the app's gas table (refund-gas.ts) with
// stand-ins of the signatures of the right size. A Safe that owes the relayer for a setup (setup.ts)
// pays it with this refund too: the debt is added to the total, and to what the refund pays at least.

import { type Address, decodeFunctionData, isAddressEqual, zeroAddress } from 'viem'
import { GAS, baseGasFor } from '../../app/src/lib/refund-gas.ts'
import { ERC20_ABI, type SafeTx, batchCalls, formatUnits } from '../../app/src/lib/safe.ts'
import { type SafeState, ethUsd, gasPrice, localSafeTxHash, nodeFailed, pinned, safeAt, simulateInner, tokenBalance } from './chain.ts'

/** A balance that doesn't answer reads as 0, unless the node failed: then the request does too. */
const zeroUnlessNode = (e: unknown): bigint => {
  if (nodeFailed(e)) throw e
  return 0n
}
import type { GasRules } from './config.ts'
import { Refused } from './errors.ts'
import * as p from './parse.ts'
import { type Relayer, chainOf } from './relayer.ts'
import { type Currency, ETH_DECIMALS, USD_DECIMALS, fieldsFor, mostPaid, totalFor, weiToUsd } from './terms.ts'

/**
 * The gas a transaction will use: the gas table's count besides the inner call (baseGasFor, which
 * counts a refund in USDC and a fee account that starts at zero), the inner call, and the chain's
 * own prices for new state where they differ from the table's (Prague): the Safe's first nonce, the
 * fee account's first USDC or ETH.
 */
export function gasEstimate(
  tableGas: bigint,
  callGas: bigint,
  o: { token: boolean; firstNonce: boolean; receiverEmpty: boolean; rules: GasRules },
): bigint {
  let gas = tableGas + callGas
  if (o.firstNonce) gas += o.rules.newSlot - GAS.firstNonce
  if (o.receiverEmpty) gas += o.token ? o.rules.newSlot - GAS.newReceiverToken : o.rules.newAccount - GAS.newReceiverEth
  return (gas * o.rules.percent + 99n) / 100n
}

/** safeTxGas: what the inner call gets, with room for a chain that changed since the quote. */
export const safeTxGasFor = (inner: bigint) => inner + inner / 2n + 10_000n

export interface Quote {
  chainId: number
  safe: Address
  safeTx: ReturnType<typeof p.safeTxJson>
  safeTxHash: string
  currency: Currency
  /** the token the Safe pays in, or null for ETH */
  token: Address | null
  decimals: number
  /** the most the Safe pays, in the currency's smallest unit */
  total: string
  /** the same in words, e.g. "0.62 USDC" */
  totalText: string
  /** the fee within it */
  fee: string
  /** the Safe's debt for its setup within it, in the same unit ("0" if none) */
  debt: string
  signers: Address[]
  estimate: { gas: string; callGas: string; gasPrice: string; ethUsd: string }
}

/** The owners whose signatures the quote counts: those named, or the threshold's costliest. */
export function signersFor(s: SafeState, named?: Address[]) {
  if (!named) {
    const order = { admin: 0, contract: 1, eoa: 2 } as const
    return [...s.owners].sort((a, b) => order[a.kind] - order[b.kind]).slice(0, s.threshold)
  }
  const seen = new Set<string>()
  const out = named.map((a) => {
    const o = s.owners.find((x) => isAddressEqual(x.address, a))
    if (!o) throw new Refused(`${a} is not an owner of the Safe`)
    if (seen.has(o.address.toLowerCase())) throw new Refused(`${a} is named twice`)
    seen.add(o.address.toLowerCase())
    return o
  })
  if (out.length < s.threshold) throw new Refused(`the Safe needs ${s.threshold} signatures; ${out.length} signers named`)
  return out
}

/** What the transaction itself sends out of the Safe: ETH, and USDC by transfer(), batches included. */
export function outflows(t: Pick<SafeTx, 'to' | 'value' | 'data' | 'operation'> & Partial<SafeTx>, usdc: Address): { eth: bigint; usdc: bigint } {
  const calls = batchCalls({ ...t, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: 0n }) ?? [t]
  let eth = 0n
  let tokens = 0n
  for (const c of calls) {
    eth += c.value
    if (!isAddressEqual(c.to, usdc)) continue
    try {
      const d = decodeFunctionData({ abi: ERC20_ABI, data: c.data })
      if (d.functionName === 'transfer') tokens += d.args[1] as bigint
    } catch {
      /* not a transfer */
    }
  }
  return { eth, usdc: tokens }
}

export async function quote(r: Relayer, body: unknown): Promise<Quote> {
  const b = p.obj(body)
  const chain = chainOf(r, p.chainId(b.chainId))
  const { config: c } = chain
  const safe = p.address(b.safe, 'safe')
  // every read of the quote sees one block
  const { view: client, block } = await pinned(chain.client)
  const inner = { to: p.address(b.to, 'to'), value: p.uint(b.value, 'value', 0n), data: p.hex(b.data, 'data', '0x'), operation: p.operation(b.operation) }
  const wanted = p.currency(b.currency)
  let named: Address[] | undefined
  if (b.signers !== undefined) {
    if (!Array.isArray(b.signers)) throw new Refused('signers must be a list of owner addresses')
    named = b.signers.map((x, i) => p.address(x, `signers[${i}]`))
  }

  const s = await safeAt(c.id, client, safe, block, chain.config.safes)
  if (!s) throw new Refused(`${safe} is not a Safe on ${c.name}`)
  if (!s.owners.some((o) => o.ours)) throw new Refused('none of the Safe’s owners is a Winterlock owner: this relayer serves only Safes with one')
  const nonce = p.uint(b.nonce, 'nonce', s.nonce)
  if (nonce < s.nonce) throw new Refused(`nonce ${nonce} is used: the Safe is at ${s.nonce}`)
  const signers = signersFor(s, named)

  const sim = await simulateInner(client, c.simulator, safe, inner)
  if (!sim) throw new Refused('the node didn’t run Safe’s simulation of the call')
  if (!sim.success) throw new Refused('the call fails at the latest block; with a refund it would still use up the nonce and pay')
  const safeTxGas = safeTxGasFor(sim.estimate)

  const [price, usd, balances] = await Promise.all([
    gasPrice(client),
    ethUsd(client, c),
    Promise.all([
      tokenBalance(client, c.usdc, safe).catch(zeroUnlessNode),
      client.getBalance({ address: safe }),
      tokenBalance(client, c.usdc, r.config.feeAccount).catch(zeroUnlessNode),
      client.getBalance({ address: r.config.feeAccount }),
    ]),
  ])
  const out = outflows(inner, c.usdc)
  const debtWei = r.store.debtFor(
    c.id,
    s.address,
    s.owners.filter((o) => o.ours).map((o) => o.address),
  ).wei

  const terms = (currency: Currency) => {
    const token = currency === 'USDC' ? c.usdc : zeroAddress
    // a baseGas of about the size it will have, for the calldata's cost
    const draft: SafeTx = { ...inner, safeTxGas, baseGas: currency === 'USDC' ? 0xfffffn : 0xffffffffffffn, gasPrice: 1n, gasToken: token, refundReceiver: r.config.feeAccount, nonce }
    const firstNonce = nonce === 0n
    const receiverEmpty = currency === 'USDC' ? balances[2] === 0n : balances[3] === 0n
    const outside = baseGasFor(draft, safe, signers.map((o) => ({ owner: o.address, kind: o.kind })), { l2: s.l2, firstNonce, receiverSends: false, inner: sim.estimate, receiverEmpty })
    const gas = gasEstimate(outside, sim.estimate, { token: currency === 'USDC', firstNonce, receiverEmpty, rules: c.gasRules })
    const t = totalFor(gas, price.price, usd, currency, r.config.pricing)
    const debt = currency === 'USDC' ? weiToUsd(debtWei, usd) : debtWei
    // what baseGas holds even if the call uses no gas: the fee, the gas besides the call, the debt
    const outer = gasEstimate(outside, 0n, { token: currency === 'USDC', firstNonce, receiverEmpty, rules: c.gasRules })
    const least = totalFor(outer, price.price, usd, currency, r.config.pricing).total + debt
    const tx: SafeTx = { ...inner, ...fieldsFor(t.total + debt, safeTxGas, token, r.config.feeAccount, least), nonce }
    const most = mostPaid(tx)
    const enough = currency === 'USDC' ? balances[0] >= out.usdc + most : balances[1] >= out.eth + most
    return { currency, token, gas, fee: t.fee, debt, tx, most, enough }
  }

  const usdcTerms = terms('USDC')
  const ethTerms = terms('ETH')
  const chosen = wanted === 'ETH' ? ethTerms : wanted === 'USDC' ? usdcTerms : usdcTerms.enough ? usdcTerms : ethTerms
  if (!chosen.enough) {
    const what = wanted ?? 'USDC or ETH'
    throw new Refused(`the Safe holds too little ${what} to pay for this transaction and what it sends`)
  }
  const decimals = chosen.currency === 'USDC' ? USD_DECIMALS : ETH_DECIMALS
  return {
    chainId: c.id,
    safe: s.address,
    safeTx: p.safeTxJson(chosen.tx),
    safeTxHash: localSafeTxHash(c.id, s.address, chosen.tx),
    currency: chosen.currency,
    token: chosen.currency === 'USDC' ? c.usdc : null,
    decimals,
    total: chosen.most.toString(),
    totalText: `${formatUnits(chosen.most, decimals)} ${chosen.currency}`,
    fee: chosen.fee.toString(),
    debt: chosen.debt.toString(),
    signers: signers.map((o) => o.address),
    estimate: { gas: chosen.gas.toString(), callGas: sim.estimate.toString(), gasPrice: price.price.toString(), ethUsd: usd.toString() },
  }
}
