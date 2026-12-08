// Safe's gas refund (refund.ts): reading Safe's simulation from its revert, the calldata gas, the
// stand-ins for the signatures, baseGas from the gas table, and the sentence the member reads.
// contracts/test/integration/SafeRefundGas.t.sol checks the gas table against measured transactions.

import { type Hex, concat, createPublicClient, custom, encodeAbiParameters, getAddress, padHex, size, zeroAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { CHAINS } from '../src/lib/chains'
import type { Ctx } from '../src/lib/chain'
import {
  ASSUMED_HEIGHT,
  GAS,
  MARGIN_PERCENT,
  baseGasFor,
  calldataGas,
  combinedSignatureLength,
  decodeSimulation,
  describeRefund,
  ethOut,
  refundFor,
  simulate,
  standIns,
} from '../src/lib/refund'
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

  it('finds the revert data in the node’s error', async () => {
    const calls: unknown[] = []
    const client = createPublicClient({
      transport: custom({
        async request({ method, params }) {
          calls.push(params)
          if (method === 'eth_call') throw { code: 3, message: 'execution reverted', data: reverted(1n, 12_345n, true) }
          throw new Error(`unexpected ${method}`)
        },
      }),
    })
    const ctx = { chain: CHAINS[0], client } as unknown as Ctx
    expect(await simulate(ctx, SAFE, safeTx({ to: TO, value: 1n, nonce: 0n }))).toEqual({ estimate: 12_345n, success: true })
    expect(((calls[0] as [{ to: string }])[0].to as string).toLowerCase()).toBe(SAFE.toLowerCase())
  })
})

describe('the refund’s receiver', () => {
  /** A node that knows only the receiver's code, ETH and nonce, and no simulator. */
  const node = (eth: bigint, nonce: number) => {
    const asked: string[] = []
    const client = createPublicClient({
      transport: custom({
        async request({ method }) {
          asked.push(method)
          if (method === 'eth_getCode') return '0x'
          if (method === 'eth_getBalance') return `0x${eth.toString(16)}`
          if (method === 'eth_getTransactionCount') return `0x${nonce.toString(16)}`
          throw new Error(`unexpected ${method}`)
        },
      }),
    })
    return { ctx: { chain: CHAINS[0], client } as unknown as Ctx, asked }
  }
  const ask = (ctx: Ctx) => refundFor(ctx, undefined as never, SAFE, undefined as never, safeTx({ to: TO, value: 1n, nonce: 3n }), GAS_ACCOUNT)

  it('refuses one that doesn’t exist yet: the refund would create it', async () => {
    const r = await ask(node(0n, 0).ctx)
    expect('none' in r && r.none).toMatch(/never held ETH/)
  })

  it('takes one with ETH or a nonce', async () => {
    for (const [eth, nonce] of [[1n, 0], [0n, 1]] as const) {
      const r = await ask(node(eth, nonce).ctx)
      // past the receiver: this node has no simulator
      expect('none' in r && r.none).toMatch(/SimulateTxAccessor isn’t/)
    }
  })
})

describe('the calldata', () => {
  it('counts zero and other bytes as the chain charges them', () => {
    expect(calldataGas('0x0001ff')).toEqual({ standard: 36n, tokens: 9n })
  })

  it('stands in for a CombinedOwner signature with one of the same size', () => {
    const tx = refundTx()
    const real = contractSignature(OWNER, new Uint8Array(combinedSignatureLength(ASSUMED_HEIGHT)).fill(7))
    const parsed = { owner: OWNER, data: new Uint8Array(combinedSignatureLength(ASSUMED_HEIGHT)).fill(7), contract: true }
    expect(size(real)).toBe(97 + 1734)
    expect(size(standIns(tx, SAFE, [{ owner: OWNER, kind: 'combined' }]))).toBe(size(pack([parsed])))
    expect(size(standIns(tx, SAFE, [{ owner: OWNER, kind: 'combined' }, { owner: OTHER, kind: 'eoa' }]))).toBe(size(pack([parsed])) + 65)
  })
})

describe('baseGas', () => {
  const one = [{ owner: OWNER, kind: 'combined' as const }]
  const plain = { l2: false, firstNonce: false, receiverSends: true, inner: 9_694n }
  const withMargin = (x: bigint) => x + (x * MARGIN_PERCENT) / 100n

  it('is intrinsic gas, the calldata, and the table’s execution with the margin', () => {
    const tx = refundTx()
    const { standard } = calldataGas(execCalldata(tx, standIns(tx, SAFE, one)))
    const signer = GAS.combined + GAS.combinedPerLevel * BigInt(ASSUMED_HEIGHT - 4)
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
    const two = baseGasFor(tx, SAFE, [...one, { owner: OTHER, kind: 'combined' }], plain)
    expect(two - baseGasFor(tx, SAFE, one, plain)).toBeGreaterThan(withMargin(GAS.combined))
    const eoa = baseGasFor(tx, SAFE, [...one, { owner: OTHER, kind: 'eoa' }], plain)
    expect(eoa - baseGasFor(tx, SAFE, one, plain)).toBeLessThan(15_000n)
  })

  it('pays at least EIP-7623’s floor for calldata that costs more than the execution', () => {
    const tx = refundTx({ data: `0x${'ff'.repeat(60_000)}` as Hex, value: 0n })
    const { tokens } = calldataGas(execCalldata(tx, standIns(tx, SAFE, one)))
    expect(baseGasFor(tx, SAFE, one, plain)).toBe(21_000n + 10n * tokens - plain.inner)
  })
})

describe('what the Safe sends and the sentence', () => {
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

  it('names the member’s gas account, the cap and the gas price', () => {
    const tx = refundTx()
    expect(describeRefund(tx, GAS_ACCOUNT.toLowerCase())).toBe(
      `Gas refund: the Safe repays your gas account (${GAS_ACCOUNT}) the gas of executing it, up to 0.001023 ETH (at most 3 gwei per gas).`,
    )
    expect(describeRefund(tx)).toContain(`repays ${GAS_ACCOUNT} the gas`)
    expect(describeRefund(refundTx({ refundReceiver: zeroAddress }))).toContain('repays whoever executes it')
    expect(describeRefund(refundTx({ gasPrice: 0n }))).toBeUndefined()
  })
})

