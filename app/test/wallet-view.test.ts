// What the Winterlock Wallet's screens show first (lib/wallet-view.ts): the asset a new transfer
// starts on, the wallet's short layout, and when "Waiting for signatures" shows in it.

import { describe, expect, it } from 'vitest'
import { defaultAsset, keysLow, plainWallet, showWaiting } from '../src/lib/wallet-view'

describe('the asset a new transfer starts on', () => {
  it('is ETH when the Safe holds ETH, whatever else it holds', () => {
    expect(defaultAsset(1n, 0n)).toBe('eth')
    expect(defaultAsset(1n, 2_000_000n)).toBe('eth')
    expect(defaultAsset(1n, null)).toBe('eth')
  })

  it('is USDC when the Safe holds no ETH and some USDC: the grant’s first balance', () => {
    expect(defaultAsset(0n, 2_000_000n)).toBe('usdc')
    expect(defaultAsset(null, 2_000_000n)).toBe('usdc')
  })

  it('is ETH when the Safe holds neither, or nothing was read', () => {
    expect(defaultAsset(0n, 0n)).toBe('eth')
    expect(defaultAsset(0n, null)).toBe('eth')
    expect(defaultAsset(null, null)).toBe('eth')
  })
})

describe('the Winterlock Wallet’s short layout', () => {
  it('is the member’s own Safe with a threshold of 1; a team Safe keeps the full one', () => {
    expect(plainWallet(true, 1)).toBe(true)
    expect(plainWallet(true, 2)).toBe(false)
    expect(plainWallet(true, undefined)).toBe(false)
    expect(plainWallet(false, 1)).toBe(false)
  })

  it('shows the row of what waits only while something is pending or a queue is away', () => {
    expect(showWaiting(0, false)).toBe(false)
    expect(showWaiting(1, false)).toBe(true)
    expect(showWaiting(0, true)).toBe(true)
  })

  it('shows the key tree once a tenth of its nonces are left, or 16', () => {
    expect(keysLow(512, 512)).toBe(false)
    expect(keysLow(52, 512)).toBe(false)
    expect(keysLow(51, 512)).toBe(true)
    expect(keysLow(16, 64)).toBe(true)
    expect(keysLow(17, 64)).toBe(false)
    expect(keysLow(0, 512)).toBe(true)
  })
})
