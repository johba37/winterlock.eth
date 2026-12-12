// The gas part of Safe's refund (refund.ts): the gas table, the calldata, and baseGas, with no
// chain access, so that Node can use it without the app's browser side (the relayer's quote).
//
// baseGas pays for everything in a Safe transaction besides its inner call: intrinsic gas, the
// calldata of execTransaction, counted exactly with stand-ins of the signatures of the right size,
// and the execution from the gas table below, with a margin. The table is measured in
// contracts/test/integration/SafeRefundGas.t.sol, which also checks that baseGasFor's estimate
// covers each measured transaction, by at most 15% more.

import { type Address, decodeAbiParameters, encodeAbiParameters, encodePacked, hexToBytes, keccak256, size } from 'viem'
import type { Hex } from './db'
import { batchCalls, execCalldata, pack, type SafeTx } from './safe'

/**
 * Gas of a Safe transaction besides its inner call, without intrinsic gas and calldata, measured
 * with Safe v1.4.1 (v1.5.0 uses a little less) on the Prague schedule (SafeRefundGas.t.sol;
 * 2026-12-08, AdminOwner's signers 2026-12-09). A refund in ETH to the account that sends the
 * transaction.
 */
export const GAS = {
  /** the Safe's own work: the nonce, the hash, the events, the refund; and the first AdminOwner
   * signer's contracts, cold */
  safe: 31_500n,
  /** one AdminOwner signature from a tree of height 4, and per level more or less (measured at
   * heights 2 to 6) */
  admin: 69_250n,
  adminPerLevel: 340n,
  /** an owner's ECDSA signature */
  eoa: 6_100n,
  /** the Safe's first transaction: its nonce goes from zero to one */
  firstNonce: 17_100n,
  /** a refund receiver that isn't the transaction's sender, cold */
  coldReceiver: 2_600n,
  /** a refund in a token rather than in ETH, to a receiver that isn't the sender and holds the
   * token: USDC's FiatToken v2.2 behind its proxy, cold (+17,391 on a fork of Sepolia on Osaka,
   * relayer/test/fork.test.ts); a plain ERC-20 costs less (SafeRefundGas.t.sol) */
  tokenRefund: 17_400n,
  /** a refund receiver that starts at zero: its token balance a new storage value, or, in ETH, an
   * empty account (EIP-161) that the refund creates. Prague's and Osaka's prices: Sepolia's
   * Glamsterdam charges several times more for new state (relayer/src/config.ts, SEPOLIA_RULES) */
  newReceiverToken: 17_100n,
  newReceiverEth: 25_000n,
  /** SafeL2's SafeMultiSigTransaction event: a fixed part, and 10.5 per byte of calldata */
  l2: 2_400n,
  l2PerTwoBytes: 21n,
}

/** The margin on the execution part of baseGas, in percent: for a chain that prices gas otherwise
 * (Sepolia's Glamsterdam) and for signers the table doesn't know. */
export const MARGIN_PERCENT = 10n

/** The tree height assumed for another member's signature: the app's (flows.ts, TREE_HEIGHT). */
export const ASSUMED_HEIGHT = 10

/** The bytes of an AdminOwner transaction signature at height h, in words: [which key: 0 or 1]
 * [slot][safe][the SafeTx: 10 words][one-time signature: 1,176 bytes][path: 24 bytes per level]
 * (core/src/admin_owner.rs, tx_signature). */
export const adminSignatureLength = (h: number) => 3 * 32 + 10 * 32 + 1_176 + 24 * h

export interface RefundFields {
  safeTxGas: bigint
  baseGas: bigint
  gasPrice: bigint
  gasToken: Address
  refundReceiver: Address
}

export type SignerKind = 'admin' | 'eoa' | 'contract'

/** simulateAndRevert's revert: [delegatecall success][length][SimulateTxAccessor's return]. */
export function decodeSimulation(raw: Hex): { estimate: bigint; success: boolean } | null {
  const b = hexToBytes(raw)
  if (b.length < 64 + 96 || BigInt(bytesHex(b.slice(0, 32))) !== 1n) return null
  const n = Number(BigInt(bytesHex(b.slice(32, 64))))
  if (b.length < 64 + n) return null
  try {
    const [estimate, success] = decodeAbiParameters([{ type: 'uint256' }, { type: 'bool' }, { type: 'bytes' }], bytesHex(b.slice(64, 64 + n)))
    return { estimate, success }
  } catch {
    return null
  }
}

const bytesHex = (b: Uint8Array): Hex => `0x${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}` as Hex

/** Standard calldata gas (4 per zero byte, 16 per other) and EIP-7623's floor tokens. */
export function calldataGas(data: Hex): { standard: bigint; tokens: bigint } {
  const b = hexToBytes(data)
  let zeros = 0n
  for (const x of b) if (x === 0) zeros++
  const others = BigInt(b.length) - zeros
  return { standard: 4n * zeros + 16n * others, tokens: zeros + 4n * others }
}

/** The signatures for `signers`, each of its real size and with the zero bytes the real one has: an
 * AdminOwner's with its header words and the transaction's words in it as the real one has (the
 * costlier key and a slot, one byte each), `fill`'s bytes for the rest. */
function signatureStandIns(tx: SafeTx, safe: Address, signers: { owner: Address; kind: SignerKind }[], fill: (n: number, seed: number) => Uint8Array): Hex {
  const words = hexToBytes(
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }, { type: 'bytes32' }, { type: 'uint8' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }],
      [tx.to, tx.value, keccak256(tx.data), tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, tx.nonce],
    ),
  )
  const header = hexToBytes(encodeAbiParameters([{ type: 'uint8' }, { type: 'uint8' }, { type: 'address' }], [1, 1, safe]))
  return pack(
    signers.map((s, i) => {
      if (s.kind === 'eoa') return { owner: s.owner, data: fill(65, i), contract: false }
      const data = fill(adminSignatureLength(ASSUMED_HEIGHT), i)
      data.set(header, 0)
      data.set(words, 96)
      return { owner: s.owner, data, contract: true }
    }),
  )
}

/** A stand-in for each signer's signature, for calldata gas: of its size and its zero bytes, with
 * pseudo-random bytes that are never zero for the rest. Its bytes repeat, so it compresses far
 * better than a real signature: never price an L2's data fee with it (l1StandIns). */
export function standIns(tx: SafeTx, safe: Address, signers: { owner: Address; kind: SignerKind }[]): Hex {
  const filler = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => ((i * 131 + seed * 17) % 255) + 1)
  return signatureStandIns(tx, safe, signers, filler)
}

/** n bytes of keccak256 in counter mode, under `seed`: as incompressible as a one-time signature's
 * hashes, and the same on every run. */
export function incompressible(n: number, seed: number): Uint8Array {
  const out = new Uint8Array(n)
  for (let k = 0; 32 * k < n; k++) {
    const block = keccak256(encodePacked(['string', 'uint32', 'uint32'], ['Winterlock.l1-stand-in', seed, k]), 'bytes')
    out.set(block.subarray(0, Math.min(32, n - 32 * k)), 32 * k)
  }
  return out
}

/**
 * Stand-ins for pricing an L2's L1 data fee: of the same size and with the same header words as
 * standIns, and incompressible bytes where the real signature has its one-time signature and path
 * (an owner's ECDSA signature: r and s, then v). An L2 prices its L1 data after compression
 * (Arbitrum: brotli; the OP Stack since Fjord: FastLZ), and the periodic filler of standIns is priced
 * at 34–40% of the real calldata's fee (Arbitrum One, OP Mainnet and Base, 2026-12-11). For calldata gas keep standIns: these have the
 * zero bytes of random data, about one in 256.
 */
export function l1StandIns(tx: SafeTx, safe: Address, signers: { owner: Address; kind: SignerKind }[]): Hex {
  const fill = (n: number, seed: number) => {
    const b = incompressible(n, seed)
    if (n === 65) b[64] = 27
    return b
  }
  return signatureStandIns(tx, safe, signers, fill)
}

/** execTransaction's calldata for `tx` with l1StandIns: what to price an L2's L1 data fee on (Arbitrum's
 * NodeInterface.gasEstimateL1Component, the OP Stack's GasPriceOracle.getL1Fee). */
export function l1Calldata(tx: SafeTx, safe: Address, signers: { owner: Address; kind: SignerKind }[]): Hex {
  return execCalldata(tx, l1StandIns(tx, safe, signers))
}

/** The gas of one signer's check (execution only). An owner contract that isn't Winterlock's is
 * counted as an AdminOwner's. */
export function signerGas(kind: SignerKind, height = ASSUMED_HEIGHT): bigint {
  return kind === 'eoa' ? GAS.eoa : GAS.admin + GAS.adminPerLevel * BigInt(height - 4)
}

/**
 * baseGas for `tx` with these signers: intrinsic gas and the calldata of execTransaction with
 * stand-ins of the signatures, and the execution from the gas table with the margin; at least
 * EIP-7623's floor less the inner call. `tx` carries the other refund fields already.
 */
export function baseGasFor(
  tx: SafeTx,
  safe: Address,
  signers: { owner: Address; kind: SignerKind }[],
  opts: { l2: boolean; firstNonce: boolean; receiverSends: boolean; inner: bigint; receiverEmpty?: boolean },
): bigint {
  const cd = execCalldata(tx, standIns(tx, safe, signers))
  const { standard, tokens } = calldataGas(cd)
  let exec = GAS.safe + signers.reduce((a, s) => a + signerGas(s.kind), 0n)
  if (opts.firstNonce) exec += GAS.firstNonce
  if (!opts.receiverSends) exec += GAS.coldReceiver
  const token = BigInt(tx.gasToken) !== 0n
  if (token) exec += GAS.tokenRefund
  if (opts.receiverEmpty) exec += token ? GAS.newReceiverToken : GAS.newReceiverEth
  if (opts.l2) exec += GAS.l2 + (GAS.l2PerTwoBytes * BigInt(size(cd))) / 2n
  exec += (exec * MARGIN_PERCENT) / 100n
  const charged = 21_000n + standard + exec
  const floor = 21_000n + 10n * tokens - opts.inner
  return charged > floor ? charged : floor
}

/** The ETH a transaction sends out of the Safe: its value, or a batch's calls' values. */
export function ethOut(tx: SafeTx): bigint {
  return batchCalls(tx)?.reduce((a, c) => a + c.value, 0n) ?? tx.value
}
