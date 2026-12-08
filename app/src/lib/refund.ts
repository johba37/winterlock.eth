// Safe's gas refund: the SafeTx fields safeTxGas, baseGas, gasPrice, gasToken and refundReceiver.
// With a gas price set, the Safe pays (the gas of its inner call + baseGas) × the lower of the
// signed gas price and the transaction's own to the refund receiver, out of its own ETH. The
// signatures cover the fields, so nobody can change where the refund goes or how big it is.
//
// The fields come from one place, refundFor: the receiver is the account that will send the
// transaction (today the member's own gas account). The app names it rather than leaving it zero
// (whoever sends it): with zero, anyone who sees the signed transaction at Safe's service could
// send it first and take the refund.
//
// What the fields have to cover:
// - safeTxGas: with a gas price set, the Safe gives its inner call exactly safeTxGas gas, and a call
//   that fails doesn't fail the transaction: the nonce is used and the refund paid. So safeTxGas is
//   the inner call's gas as Safe's SimulateTxAccessor measures it at the latest block, with room.
// - baseGas: everything else the sender pays for. The Safe measures only its inner call, and with a
//   hash-based owner the signature check is most of the cost. It is set before anyone signs, so it
//   is estimated (refund-gas.ts, baseGasFor).
// - gasPrice: the most the Safe pays per gas, the gas account's own fee cap now (chain.ts, fees).
//   Executed when gas costs more than that, the Safe pays at the signed price and the sender the rest.

import { type Address, BaseError, encodeFunctionData, getAddress, keccak256, parseAbi, toBytes, zeroAddress } from 'viem'
import { type Ctx, fees, fmtEth, isOwnerContract, type SafeState } from './chain'
import type { Hex } from './db'
import type { Core } from './keylog'
import { type RefundFields, type SignerKind, baseGasFor, decodeSimulation, ethOut, signerGas } from './refund-gas'
import type { SafeTx } from './safe'

export * from './refund-gas'

/** Safe v1.4.1's SimulateTxAccessor at its canonical address, and its code hash (safe-deployments,
 * src/assets/v1.4.1/simulate_tx_accessor.json; the same on Sepolia and Ethereum, read 2026-12-08). */
export const SIMULATOR = {
  address: getAddress('0x3d4BA2E0884aa488718476ca2FB8Efc291A46199'),
  codeHash: '0x91f82615581fc73b190b83d72e883608b25e392f72322035df1b13d51766cf8d' as Hex,
}

const SIMULATE_ABI = parseAbi(['function simulate(address to, uint256 value, bytes data, uint8 operation) returns (uint256 estimate, bool success, bytes returnData)'])
const ACCESSIBLE_ABI = parseAbi(['function simulateAndRevert(address targetContract, bytes calldataPayload)'])

/** SafeL2's event with the whole transaction and its signatures (the same in v1.3.0 to v1.5.0): its
 * topic is in the singleton's code. */
const L2_TOPIC = keccak256(toBytes('SafeMultiSigTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes,bytes)')).slice(2)

export type Refund =
  | {
      fields: RefundFields
      /** the most the Safe can pay: (safeTxGas + baseGas) × gasPrice */
      most: bigint
      /** the inner call's gas at the latest block */
      inner: bigint
    }
  | { none: string }

/** The inner call's gas as the Safe measures it, by Safe's SimulateTxAccessor through the Safe's
 * simulateAndRevert at the latest block, and whether it succeeds. Null if the simulation itself
 * doesn't run. */
export async function simulate(ctx: Ctx, safe: Address, tx: SafeTx): Promise<{ estimate: bigint; success: boolean } | null> {
  const payload = encodeFunctionData({ abi: SIMULATE_ABI, functionName: 'simulate', args: [tx.to, tx.value, tx.data, tx.operation] })
  const data = encodeFunctionData({ abi: ACCESSIBLE_ABI, functionName: 'simulateAndRevert', args: [SIMULATOR.address, payload] })
  let raw: Hex | undefined
  try {
    await ctx.client.call({ to: safe, data })
    return null
  } catch (e) {
    raw = revertData(e)
  }
  return raw ? decodeSimulation(raw) : null
}

/** The revert data in an eth_call's error, if the node sent it. */
function revertData(e: unknown): Hex | undefined {
  if (!(e instanceof BaseError)) return undefined
  const found = e.walk((x) => typeof (x as { data?: unknown }).data === 'string' && /^0x[0-9a-fA-F]*$/.test((x as { data: string }).data))
  const d = (found as { data?: string } | null)?.data
  return d && d.length > 2 ? (d as Hex) : undefined
}

/** The signers counted: the threshold's most costly owners. */
export async function costliestSigners(ctx: Ctx, core: Core, state: SafeState): Promise<{ owner: Address; kind: SignerKind }[]> {
  const kinds = await Promise.all(
    state.owners.map(async (owner) => {
      const code = await ctx.client.getCode({ address: owner })
      if (!code || code === '0x') return { owner, kind: 'eoa' as SignerKind }
      return { owner, kind: ((await isOwnerContract(ctx, core, owner)) ? 'combined' : 'contract') as SignerKind }
    }),
  )
  return kinds.sort((a, b) => Number(signerGas(b.kind) - signerGas(a.kind))).slice(0, state.threshold)
}

/** Whether the Safe's singleton is SafeL2, whose execTransaction logs the whole transaction. */
export async function isL2(ctx: Ctx, safe: Address): Promise<boolean> {
  const slot0 = await ctx.client.getStorageAt({ address: safe, slot: '0x0' })
  if (!slot0) return false
  const code = await ctx.client.getCode({ address: getAddress(`0x${slot0.slice(-40)}`) })
  return !!code && code.toLowerCase().includes(L2_TOPIC)
}

/**
 * The refund fields for `tx` (whose own refund fields are zero), paid in ETH to `receiver`, the
 * account that will send it; or why there is none. None on a chain without refunds, without the
 * simulator, for a call that fails at the latest block, or for a Safe whose ETH doesn't cover what
 * it sends plus the most the refund can be.
 */
export async function refundFor(ctx: Ctx, core: Core, safe: Address, state: SafeState, tx: SafeTx, receiver: Address): Promise<Refund> {
  if (!ctx.chain.refund) return { none: `the app doesn’t ask for gas refunds on ${ctx.chain.name}` }
  // Safe v1.4.1 pays a refund in ETH with send, 2,300 gas: enough for an ordinary account only
  const receiverCode = await ctx.client.getCode({ address: receiver })
  if (receiverCode && receiverCode !== '0x') return { none: `the refund’s receiver ${receiver} is a contract, and Safe v1.4.1 pays a refund in ETH with 2,300 gas` }
  // a receiver with no ETH and no nonce doesn't exist yet: the refund would create it, which costs
  // the sender far more than the refund counts (25,000 gas on mainnet, about 184,000 on Sepolia)
  const [receiverEth, receiverNonce] = await Promise.all([ctx.client.getBalance({ address: receiver }), ctx.client.getTransactionCount({ address: receiver })])
  if (receiverEth === 0n && receiverNonce === 0) return { none: `your gas account ${receiver} has never held ETH on ${ctx.chain.name}, and a refund that creates it costs more than it repays (fund it from Settings)` }
  const code = await ctx.client.getCode({ address: SIMULATOR.address })
  if (!code || keccak256(code) !== SIMULATOR.codeHash) return { none: `Safe’s SimulateTxAccessor isn’t at ${SIMULATOR.address} on ${ctx.chain.name}, so the app can’t measure the call` }
  const sim = await simulate(ctx, safe, tx)
  if (!sim) return { none: 'the node didn’t run Safe’s simulation of the call' }
  if (!sim.success) return { none: 'the Safe’s call fails at the latest block, and with a refund a failing call would still use up the nonce' }
  const safeTxGas = sim.estimate + sim.estimate / 2n + 10_000n
  const { maxFee } = await fees(ctx)
  const [signers, l2, balance] = await Promise.all([costliestSigners(ctx, core, state), isL2(ctx, safe), ctx.client.getBalance({ address: safe })])
  const fields: RefundFields = { safeTxGas, baseGas: 0n, gasPrice: maxFee, gasToken: zeroAddress, refundReceiver: getAddress(receiver) }
  // the placeholder baseGas has as many bytes as the result will
  fields.baseGas = baseGasFor({ ...tx, ...fields, baseGas: 300_000n }, safe, signers, { l2, firstNonce: tx.nonce === 0n, receiverSends: true, inner: sim.estimate })
  const most = (fields.safeTxGas + fields.baseGas) * fields.gasPrice
  if (balance < ethOut(tx) + most) return { none: 'the Safe holds too little ETH for what it sends plus the most the refund can be' }
  return { fields, most, inner: sim.estimate }
}

/** A sentence on the refund a SafeTx carries, for the member: who gets it and the most it can be.
 * `own` is the member's gas account. None without a gas price. */
export function describeRefund(tx: SafeTx, own?: string): string | undefined {
  if (!tx.gasPrice) return undefined
  const most = (tx.safeTxGas + tx.baseGas) * tx.gasPrice
  const named = BigInt(tx.refundReceiver) !== 0n
  const to = !named ? 'whoever executes it' : own && own.toLowerCase() === tx.refundReceiver.toLowerCase() ? `your gas account (${tx.refundReceiver})` : tx.refundReceiver
  if (BigInt(tx.gasToken)) return `Gas refund: the Safe pays ${to} in the token ${tx.gasToken}, up to ${most} of its smallest unit.`
  return `Gas refund: the Safe repays ${to} the gas of executing it, up to ${fmtEth(most)} ETH (at most ${fmtGwei(tx.gasPrice)} gwei per gas).`
}

const fmtGwei = (wei: bigint) => fmtEth(wei * 10n ** 9n)
