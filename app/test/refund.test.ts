// Safe's gas refund's table (refund-gas.ts, which the relayer quotes from): reading Safe's
// simulation from its revert, the calldata gas, the stand-ins for the signatures, baseGas from the
// gas table, and the ETH a transaction sends.
// contracts/test/integration/SafeRefundGas.t.sol checks the gas table against measured transactions.

import { type Hex, concat, encodeAbiParameters, getAddress, keccak256, padHex, size } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  ASSUMED_HEIGHT,
  GAS,
  MARGIN_PERCENT,
  baseGasFor,
  calldataGas,
  adminSignatureLength,
  decodeSimulation,
  ethOut,
  standIns,
} from '../src/lib/refund-gas'
import { batchTx, contractSignature, execCalldata, pack, safeTx } from '../src/lib/safe'

const SAFE = getAddress('0x68521c87Cb9B4F5F59316568a0A8b6B14fF46c0B')
const OWNER = getAddress('0x84B09d93781EB6400d705278be0eaD9b0B937BB3')
const OTHER = getAddress('0x71Cbe81f65D5A2c5439aD55e6c053182cc3fdFCa')
const GAS_ACCOUNT = getAddress('0x1FD721fE2C564fFcf6Ef60ac7514fca1FeA056A2')
const TO = getAddress('0x00000000000000000000000000000000000000b0')

/** simulateAndRevert's revert data: [delegatecall success][length][simulate's return] */
const reverted = (ok: bigint, estimate: bigint, success: boolean): Hex => {
  const ret = encodeAbiParameters([{ type: 'uint256' }, { type: 'bool' }, { type: 'bytes' }], [estimate, success, '0x'])
  return concat([padHex(`0x${ok.toString(16)}`, { size: 32 }), padHex(`0x${size(ret).toString(16)}`, { size: 32 }), ret])
}

const refundTx = (fields: Partial<Parameters<typeof safeTx>[0]> = {}) =>
  safeTx({ to: TO, value: 10n ** 15n, nonce: 7n, safeTxGas: 41_000n, baseGas: 300_000n, gasPrice: 3_000_000_000n, refundReceiver: GAS_ACCOUNT, ...fields })

describe('reading Safe’s simulation', () => {
  it('takes the estimate and the call’s success from the revert', () => {
    expect(decodeSimulation(reverted(1n, 31_337n, true))).toEqual({ estimate: 31_337n, success: true })
    expect(decodeSimulation(reverted(1n, 9_694n, false))).toEqual({ estimate: 9_694n, success: false })
  })

  it('refuses a delegatecall that failed, or data too short', () => {
    expect(decodeSimulation(reverted(0n, 31_337n, true))).toBeNull()
    expect(decodeSimulation('0x00')).toBeNull()
  })
})

describe('the calldata', () => {
  it('counts zero and other bytes as the chain charges them', () => {
    expect(calldataGas('0x0001ff')).toEqual({ standard: 36n, tokens: 9n })
  })

  it('stands in for an AdminOwner signature with one of the same size', () => {
    const tx = refundTx()
    const real = contractSignature(OWNER, new Uint8Array(adminSignatureLength(ASSUMED_HEIGHT)).fill(7))
    const parsed = { owner: OWNER, data: new Uint8Array(adminSignatureLength(ASSUMED_HEIGHT)).fill(7), contract: true }
    expect(size(real)).toBe(97 + 1_832)
    expect(size(standIns(tx, SAFE, [{ owner: OWNER, kind: 'admin' }]))).toBe(size(pack([parsed])))
    expect(size(standIns(tx, SAFE, [{ owner: OWNER, kind: 'admin' }, { owner: OTHER, kind: 'eoa' }]))).toBe(size(pack([parsed])) + 65)
  })

  it('has the zero bytes where AdminOwner’s signature has them: its header words and the SafeTx’s', () => {
    const tx = refundTx()
    // one signer: 65 bytes of static part, the length word, then the signature
    const data = standIns(tx, SAFE, [{ owner: OWNER, kind: 'admin' }]).slice(2 + 2 * 97)
    const header = encodeAbiParameters([{ type: 'uint8' }, { type: 'uint8' }, { type: 'address' }], [1, 1, SAFE])
    const words = encodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }, { type: 'bytes32' }, { type: 'uint8' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }],
      [tx.to, tx.value, keccak256(tx.data), tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, tx.nonce],
    )
    expect(`0x${data.slice(0, 2 * 416)}`).toBe(concat([header, words]))
    expect(data.slice(2 * 416).match(/../g)!.includes('00')).toBe(false)
  })
})

describe('baseGas', () => {
  const one = [{ owner: OWNER, kind: 'admin' as const }]
  const plain = { l2: false, firstNonce: false, receiverSends: true, inner: 9_694n }
  const withMargin = (x: bigint) => x + (x * MARGIN_PERCENT) / 100n

  it('is intrinsic gas, the calldata, and the table’s execution with the margin', () => {
    const tx = refundTx()
    const { standard } = calldataGas(execCalldata(tx, standIns(tx, SAFE, one)))
    const signer = GAS.admin + GAS.adminPerLevel * BigInt(ASSUMED_HEIGHT - 4)
    expect(baseGasFor(tx, SAFE, one, plain)).toBe(21_000n + standard + withMargin(GAS.safe + signer))
  })

  it('adds SafeL2’s event, the first nonce, and a receiver that doesn’t send it', () => {
    const tx = refundTx()
    const base = baseGasFor(tx, SAFE, one, plain)
    const cd = size(execCalldata(tx, standIns(tx, SAFE, one)))
    expect(baseGasFor(tx, SAFE, one, { ...plain, l2: true }) - base).toBeGreaterThanOrEqual(GAS.l2 + (GAS.l2PerTwoBytes * BigInt(cd)) / 2n)
    expect(baseGasFor(tx, SAFE, one, { ...plain, firstNonce: true }) - base).toBeGreaterThanOrEqual(GAS.firstNonce)
    expect(baseGasFor(tx, SAFE, one, { ...plain, receiverSends: false }) - base).toBeGreaterThanOrEqual(GAS.coldReceiver)
  })

  it('adds a refund in a token, and a receiver that starts at zero (the relayer’s; the app refunds in ETH)', () => {
    const tx = refundTx()
    const inToken = { ...tx, gasToken: OTHER }
    const base = baseGasFor(tx, SAFE, one, plain)
    const token = baseGasFor(inToken, SAFE, one, plain)
    expect(token - base).toBeGreaterThanOrEqual(GAS.tokenRefund)
    expect(baseGasFor(tx, SAFE, one, { ...plain, receiverEmpty: true }) - base).toBeGreaterThanOrEqual(GAS.newReceiverEth)
    expect(baseGasFor(inToken, SAFE, one, { ...plain, receiverEmpty: true }) - token).toBeGreaterThanOrEqual(GAS.newReceiverToken)
  })

  it('counts each signer', () => {
    const tx = refundTx()
    const two = baseGasFor(tx, SAFE, [...one, { owner: OTHER, kind: 'admin' }], plain)
    expect(two - baseGasFor(tx, SAFE, one, plain)).toBeGreaterThan(withMargin(GAS.admin))
    const eoa = baseGasFor(tx, SAFE, [...one, { owner: OTHER, kind: 'eoa' }], plain)
    expect(eoa - baseGasFor(tx, SAFE, one, plain)).toBeLessThan(15_000n)
  })

  it('pays at least EIP-7623’s floor for calldata that costs more than the execution', () => {
    const tx = refundTx({ data: `0x${'ff'.repeat(60_000)}` as Hex, value: 0n })
    const { tokens } = calldataGas(execCalldata(tx, standIns(tx, SAFE, one)))
    expect(baseGasFor(tx, SAFE, one, plain)).toBe(21_000n + 10n * tokens - plain.inner)
  })
})

describe('what the Safe sends', () => {
  it('counts a batch’s calls’ ETH', () => {
    expect(ethOut(refundTx())).toBe(10n ** 15n)
    const batch = batchTx(
      [
        { to: TO, value: 5n, data: '0x' },
        { to: OTHER, value: 7n, data: '0x' },
      ],
      1n,
    )
    expect(ethOut(batch)).toBe(12n)
  })
})
