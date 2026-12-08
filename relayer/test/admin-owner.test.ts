// The relayer's copy of AdminOwner's addresses and calls against the core (core/src/admin.rs).

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { concat, getAddress, keccak256, pad, size, toBytes } from 'viem'
import { describe, expect, it } from 'vitest'
import { OWNER_CODE, OWNER_SALT, SELECTOR, createOwnerData, enrollSafe, enrollSlot, isAdminOwnerCode, ownerAddress, ownerInitCode, proxyRuntime } from '../src/admin-owner.ts'

const core = readFileSync(resolve(import.meta.dirname, '../../core/src/admin.rs'), 'utf8')
const coreOwner = readFileSync(resolve(import.meta.dirname, '../../core/src/admin_owner.rs'), 'utf8')
const KEY_VERIFIER = getAddress('0x065259C4799A415065184B1e4d622517859A2adf')

describe('AdminOwner', () => {
  it('has the core’s code, salt and selectors', () => {
    expect(core).toContain(`OWNER_CODE: [u8; 20] = crate::hex::h20("${OWNER_CODE.slice(2)}")`)
    expect(core).toContain(`OWNER_SALT: [u8; 32] = h32("${OWNER_SALT.slice(2)}")`)
    expect(OWNER_SALT).toBe(keccak256(toBytes('Winterlock.owner.v1')))
    const bytes = (sel: string) => (sel.slice(2).match(/../g) ?? []).map((b) => `0x${b}`).join(', ')
    expect(coreOwner).toContain(`SET_SLOT: [u8; 4] = [${bytes(SELECTOR.setSlot)}]`)
    expect(coreOwner).toContain(`UPDATE: [u8; 4] = [${bytes(SELECTOR.update)}]`)
    expect(coreOwner).toContain(`ENROLL: [u8; 4] = [${bytes(SELECTOR.enroll)}]`)
  })

  it('finds the owner’s address as the core does (admin.rs, its test vector)', () => {
    const first = { verifier: KEY_VERIFIER, key: `0x${'ab'.repeat(32)}` as const }
    expect(size(ownerInitCode(first))).toBe(128)
    expect(ownerAddress(first)).toBe('0x9d43dD3A6D95051Ef60A487238E16609de191866')
    expect(createOwnerData(first)).toBe(concat([OWNER_SALT, ownerInitCode(first)]))
    expect(isAdminOwnerCode(proxyRuntime(OWNER_CODE))).toBe(true)
    expect(isAdminOwnerCode(proxyRuntime(KEY_VERIFIER))).toBe(false)
  })

  it('reads an enroll call’s Safe and slot', () => {
    const safe = getAddress('0x2222222222222222222222222222222222222222')
    const data = concat([SELECTOR.enroll, pad(safe), pad('0x02'), `0x${'01'.repeat(24)}${'00'.repeat(8)}`, pad('0x0a'), pad('0x00'), pad('0xc0'), pad('0x00')])
    expect(enrollSafe(data)).toBe(safe)
    expect(enrollSlot(data)).toBe(2)
    expect(enrollSafe(concat([SELECTOR.setSlot, data.slice(10) as `0x${string}`]))).toBeNull()
  })
})
