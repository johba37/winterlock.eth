// Safe's gas refund's table (refund-gas.ts, which the relayer quotes from): reading Safe's
// simulation from its revert, the calldata gas, the stand-ins for the signatures, baseGas from the
// gas table, and the ETH a transaction sends.
// contracts/test/integration/SafeRefundGas.t.sol checks the gas table against measured transactions.

import { readFileSync } from 'node:fs'
import { brotliCompressSync, constants, deflateRawSync } from 'node:zlib'
import { type Hex, concat, encodeAbiParameters, getAddress, hexToBytes, keccak256, padHex, size } from 'viem'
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
  incompressible,
  l1Calldata,
  l1StandIns,
  standIns,
} from '../src/lib/refund-gas'
import { batchTx, contractSignature, execCalldata, pack, safeTx, splitExec } from '../src/lib/safe'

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

describe('the stand-ins for an L2’s data fee', () => {
  const brotli = (b: Uint8Array) => brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length
  const zlib = (b: Uint8Array) => deflateRawSync(b, { level: 9 }).length
  const signers = [{ owner: OWNER, kind: 'admin' as const }, { owner: OTHER, kind: 'eoa' as const }]

  it('fill the one-time signature and the path with bytes that don’t compress', () => {
    const raw = incompressible(adminSignatureLength(ASSUMED_HEIGHT) - 416, 0)
    expect(brotli(raw)).toBeGreaterThanOrEqual(0.95 * raw.length)
    expect(zlib(raw)).toBeGreaterThanOrEqual(0.95 * raw.length)
    // the calldata stand-ins' filler does compress: that is why these exist
    const periodic = hexToBytes(standIns(refundTx(), SAFE, [{ owner: OWNER, kind: 'admin' }])).slice(97 + 416)
    expect(brotli(periodic)).toBeLessThan(0.5 * periodic.length)
  })

  it('are of the same size as the calldata stand-ins, with the same header and SafeTx words', () => {
    const tx = refundTx()
    const a = standIns(tx, SAFE, signers)
    const b = l1StandIns(tx, SAFE, signers)
    expect(size(b)).toBe(size(a))
    // the static parts (an owner sorts first here), the length word, AdminOwner's 416 bytes of words
    const head = 2 + 2 * (65 + 65 + 32 + 416)
    expect(b.slice(0, 2 + 2 * 65)).not.toBe(a.slice(0, 2 + 2 * 65))
    expect(b.slice(2 + 2 * 65, head)).toBe(a.slice(2 + 2 * 65, head))
    expect(b.slice(head)).not.toBe(a.slice(head))
    // an owner's ECDSA stand-in ends in v = 27, as an eth_sign-free signature does
    const eoa = BigInt(OTHER) < BigInt(OWNER) ? b.slice(2, 2 + 2 * 65) : b.slice(2 + 2 * 65, 2 + 2 * 130)
    expect(eoa.slice(-2)).toBe('1b')
  })

  it('are the same on every run, and differ per signer', () => {
    const tx = refundTx()
    expect(l1StandIns(tx, SAFE, signers)).toBe(l1StandIns(tx, SAFE, signers))
    expect(incompressible(100, 0)).toEqual(incompressible(100, 0))
    expect(incompressible(100, 0)).not.toEqual(incompressible(100, 1))
    expect(incompressible(33, 0)).toEqual(incompressible(100, 0).slice(0, 33))
  })

  it('compress like a real execTransaction on Sepolia, where the calldata stand-ins compress to far less', () => {
    // 0x3cb420c5…7d11 on Sepolia: a 1-of-1 Safe's first transaction, one AdminOwner confirmation
    // at height 10, a USDC refund
    const real = readFileSync(new URL('./fixtures/sepolia-exec-0x3cb420c5.hex', import.meta.url), 'utf8').trim() as Hex
    const exec = splitExec(real)!
    expect(exec.rest).toBe('0x')
    const sig = hexToBytes(exec.signatures)
    expect(sig.length).toBe(65 + 32 + adminSignatureLength(ASSUMED_HEIGHT))
    const owner = getAddress(`0x${Buffer.from(sig.slice(12, 32)).toString('hex')}`)
    const data = sig.slice(97)
    const safe = getAddress(`0x${Buffer.from(data.slice(76, 96)).toString('hex')}`)
    const nonce = BigInt(`0x${Buffer.from(data.slice(96 + 9 * 32, 96 + 10 * 32)).toString('hex')}`)
    const tx = { ...exec.tx, nonce }
    const mine = hexToBytes(l1Calldata(tx, safe, [{ owner, kind: 'admin' }]))
    const filler = hexToBytes(execCalldata(tx, standIns(tx, safe, [{ owner, kind: 'admin' }])))
    const raw = hexToBytes(real)
    expect(mine.length).toBe(raw.length)
    for (const size of [brotli, zlib]) {
      expect(size(mine)).toBeGreaterThanOrEqual(0.95 * size(raw))
      expect(size(mine)).toBeLessThanOrEqual(1.05 * size(raw))
      expect(size(filler)).toBeLessThan(0.75 * size(raw))
    }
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
