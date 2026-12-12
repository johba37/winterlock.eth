// The checks of a site's message request (lib/message-guards.ts) and Winterlock's list of dapps that
// don't take a Safe's signature (lib/no-1271.ts), in Node: typed data that is a Safe's own type or
// names the member's own accounts is refused, and so are personal_sign bytes that are a hash this
// browser signed or have the owner contract's form; 32 bytes are held to sign. Through the panel's
// queue (lib/dapp-ext.ts), a refused request can only be closed, and the site hears why.

import { type Address, getAddress, hashTypedData, keccak256, toBytes, toHex, zeroAddress } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CODE, RpcFail } from '../src/lib/dapp'
import { answer, asks, connectSite, dismissRefused, lastAnswer, refusedAsks, rpcError } from '../src/lib/dapp-ext'
import type { AdminDeviceRecord } from '../src/lib/db'
import { putSetting, writeStrict } from '../src/lib/db'
import type { Env } from '../src/lib/flows'
import { OWNER_DOMAINS, bytesRefusal, closeRefused, messageCheck, personalBytes, typedRefusal } from '../src/lib/message-guards'
import { NO_1271, type No1271, no1271For } from '../src/lib/no-1271'
import { soloSafe } from '../src/lib/solo'
import { freshDb, rand, randAddress } from './helpers'

// a team's Safe the site is connected to (the owner's own Safe is soloSafe(OWNER))
const SAFE = getAddress('0x9d1c6f3e5ba2e4c1a0ba8f67d2e5c3a41b7e9f20')
const OTHER = '0x1FD721fE2C564fFcf6Ef60ac7514fca1FeA056A2' as Address
const OWNER = '0x4896d2dA92365388A0f9FA553c23dD50361d986a' as Address
const SITE = 'https://app.example'
const CHAIN = 11155111
const site = { origin: SITE, chain: CHAIN, safe: SAFE, at: 0 }
const DEV = { id: 'this', kind: 'admin', owner: OWNER } as unknown as AdminDeviceRecord

/** A Safe transaction as typed data, under `vc`'s domain. */
const safeTx = (vc: Address) => ({
  types: {
    EIP712Domain: [
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' },
    ],
    SafeTx: [
      { name: 'to', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'data', type: 'bytes' },
      { name: 'operation', type: 'uint8' },
      { name: 'safeTxGas', type: 'uint256' },
      { name: 'baseGas', type: 'uint256' },
      { name: 'gasPrice', type: 'uint256' },
      { name: 'gasToken', type: 'address' },
      { name: 'refundReceiver', type: 'address' },
      { name: 'nonce', type: 'uint256' },
    ],
  },
  primaryType: 'SafeTx',
  domain: { chainId: CHAIN, verifyingContract: vc },
  message: { to: OTHER, value: '1000000000000000000', data: '0x', operation: 0, safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: '3' },
})

/** Typed data of a dapp's own type, `vc` its verifying contract. */
const mail = (vc?: Address) => ({
  types: {
    EIP712Domain: [
      { name: 'name', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      ...(vc ? [{ name: 'verifyingContract', type: 'address' }] : []),
    ],
    Mail: [{ name: 'contents', type: 'string' }],
  },
  primaryType: 'Mail',
  domain: { name: 'A dapp', chainId: CHAIN, ...(vc ? { verifyingContract: vc } : {}) },
  message: { contents: 'hello' },
})

/** A browser set up under OWNER, that joined OTHER. */
async function member() {
  const { db } = await freshDb()
  await writeStrict(db, 'device', [DEV])
  await putSetting(db, 'adminSafes', [{ chain: CHAIN, safe: OTHER, at: 0 }])
  return db
}

async function failure(p: Promise<unknown>) {
  try {
    await p
  } catch (e) {
    return rpcError(e)
  }
  throw new Error('it was answered')
}

afterEach(() => {
  for (const a of [...asks()]) a.fail(new RpcFail(4900, 'test over'))
  for (const r of [...refusedAsks()]) dismissRefused(r.id)
})

describe('typed data', () => {
  it('a Safe’s own types are refused, whatever contract they name', async () => {
    const db = await member()
    for (const vc of [SAFE, randAddress()]) expect(await typedRefusal(db, SAFE, safeTx(vc))).toMatch(/^It is a Safe transaction in the form of a message \(SafeTx\)/)
    expect(await typedRefusal(db, SAFE, { ...mail(), primaryType: 'SafeMessage' })).toMatch(/SafeMessage/)
    expect(await typedRefusal(db, SAFE, { ...mail(), primaryType: 'SafeOp' })).toMatch(/Safe’s 4337 module in the form of a message \(SafeOp\)/)
    // in plain words, the site's Safe as the member knows it: a team's "this Safe", their own "your wallet" (#94)
    expect(await typedRefusal(db, SAFE, safeTx(randAddress()))).toBe(
      'It is a Safe transaction in the form of a message (SafeTx). If this Safe is a signer of another Safe, this signature could approve a transaction of that Safe. Winterlock signs transactions only as transactions.',
    )
    expect(await typedRefusal(db, soloSafe(OWNER), safeTx(randAddress()))).toBe(
      'It is a Safe transaction in the form of a message (SafeTx). If your wallet is a signer of another Safe, this signature could approve a transaction of that Safe. Winterlock signs transactions only as transactions.',
    )
    expect(await typedRefusal(db, soloSafe(OWNER), { ...mail(), primaryType: 'SafeMessage' })).toBe(
      'It is a Safe’s own kind of message (SafeMessage). If your wallet is a signer of another Safe, this signature could count as that Safe’s signature of a message.',
    )
    expect(await typedRefusal(db, soloSafe(OWNER), { ...mail(), primaryType: 'SafeOp' })).toBe(
      'It is an operation of Safe’s 4337 module in the form of a message (SafeOp). If your wallet is a signer of another Safe, this signature could approve an operation of that Safe.',
    )
    // only the exact type names; a dapp's own type passes
    expect(await typedRefusal(db, SAFE, mail(randAddress()))).toBeNull()
    expect(await typedRefusal(db, SAFE, { ...mail(), primaryType: 'toString' })).toBeNull()
  })

  it('naming one of the member’s own accounts as the verifying contract is refused', async () => {
    const db = await member()
    // the site's Safe, a team's here: in plain words, and with no address, which the site knows (#81)
    expect(await typedRefusal(db, SAFE, mail(SAFE.toLowerCase() as Address))).toBe(
      'It names this Safe as the contract that checks it (its verifyingContract). A signature on it could be used as this Safe’s own approval, of a transaction for example. Winterlock gives such a signature only on its own screens, never to a site.',
    )
    // the member's own wallet as the site's Safe: "your wallet"
    expect(await typedRefusal(db, soloSafe(OWNER), mail(soloSafe(OWNER)))).toBe(
      'It names your wallet as the contract that checks it (its verifyingContract). A signature on it could be used as your wallet’s own approval, of a transaction for example. Winterlock gives such a signature only on its own screens, never to a site.',
    )
    // the member's other accounts, with their addresses
    expect(await typedRefusal(db, SAFE, mail(OWNER))).toBe(
      `It names your Winterlock signer contract (${OWNER}) as the contract that checks it (its verifyingContract). A signature on it could be used as your Winterlock signer contract’s own approval, of a transaction for example. Winterlock gives such a signature only on its own screens, never to a site.`,
    )
    expect(await typedRefusal(db, SAFE, mail(soloSafe(OWNER)))).toMatch(/^It names your Winterlock Wallet \(0x/)
    expect(await typedRefusal(db, SAFE, mail(OTHER))).toMatch(/^It names one of your Safes \(0x.*that Safe’s own approval/)
    // a browser not set up knows only the site's Safe
    const { db: bare } = await freshDb()
    expect(await typedRefusal(bare, SAFE, mail(OWNER))).toBeNull()
    expect(await typedRefusal(bare, SAFE, mail(SAFE))).toMatch(/^It names this Safe as/)
  })

  it('a refusal that rests on what this browser knows is private: the site would hear only a rejection', async () => {
    const db = await member()
    // which addresses are the member's: private
    expect(await messageCheck(db, site, 'eth_signTypedData_v4', [SAFE, JSON.stringify(mail(OTHER))])).toMatchObject({ privately: true })
    expect(await messageCheck(db, site, 'eth_signTypedData_v4', [SAFE, JSON.stringify(mail(OWNER))])).toMatchObject({ privately: true })
    // a Safe's own type: the request alone says it, so the site may hear why
    expect((await messageCheck(db, site, 'eth_signTypedData_v4', [SAFE, JSON.stringify(safeTx(randAddress()))])).privately).toBeUndefined()
    // the site's own Safe, the account it is connected to: it knows that one, and hears why (#81)
    const own = await messageCheck(db, site, 'eth_signTypedData_v4', [SAFE, JSON.stringify(mail(SAFE))])
    expect(own.refused).toMatch(/^It names this Safe as/)
    expect(own.privately).toBeUndefined()
    expect(own.told).toBe('The typed data names the connected account as its verifyingContract. Winterlock doesn’t sign such data for a site.')
    const wallet = { ...site, safe: soloSafe(OWNER) }
    const mine = await messageCheck(db, wallet, 'eth_signTypedData_v4', [wallet.safe, JSON.stringify(mail(wallet.safe))])
    expect(mine.refused).toMatch(/^It names your wallet as/)
    expect(mine.privately).toBeUndefined()
  })
})

describe('personal_sign', () => {
  it('reads the bytes as personalMessage does: hex is bytes, else UTF-8, in either order', () => {
    expect(personalBytes(['0x0102', SAFE], SAFE)).toEqual(new Uint8Array([1, 2]))
    expect(personalBytes([SAFE, '0x0102'], SAFE)).toEqual(new Uint8Array([1, 2]))
    expect(personalBytes(['héllo', SAFE], SAFE)).toEqual(new TextEncoder().encode('héllo'))
    expect(personalBytes(['0xabc', SAFE], SAFE)).toEqual(new TextEncoder().encode('0xabc'))
  })

  it('32 bytes are a hash’s length: held to sign, text or not', async () => {
    const db = await member()
    expect(await messageCheck(db, site, 'personal_sign', [toHex(rand(32)), SAFE])).toEqual({ hashLike: true })
    expect(await messageCheck(db, site, 'personal_sign', ['abcdefghijklmnopqrstuvwxyz012345', SAFE])).toEqual({ hashLike: true })
    expect(await messageCheck(db, site, 'personal_sign', [toHex(rand(31)), SAFE])).toEqual({})
    expect(await messageCheck(db, site, 'personal_sign', [toHex(rand(33)), SAFE])).toEqual({})
    expect(await messageCheck(db, site, 'personal_sign', ['Sign in to app.example', SAFE])).toEqual({})
  })

  it('a hash this browser signed or keeps for the member’s Safes is refused', async () => {
    const db = await member()
    const used = toHex(rand(32))
    const held = toHex(rand(32))
    const dapp = toHex(rand(32))
    const direct = toHex(rand(32))
    const digest = toHex(rand(32))
    await writeStrict(db, 'uses', [{ chain: CHAIN, safe: SAFE.toLowerCase(), root: toHex(rand(24)), keyIndex: 0, nonce: 0, slot: 0, start: 0, hash: used, at: 0 }])
    await writeStrict(db, 'held', [{ safeTxHash: held, chain: CHAIN, safe: SAFE, signature: '0x', at: 0 }])
    await writeStrict(db, 'dapp', [{ safeTxHash: dapp, chain: CHAIN, safe: SAFE, nonce: 0 }])
    await putSetting(db, `direct:${direct}`, { chainId: CHAIN })
    await writeStrict(db, 'stateless', [{ kind: 'message', signer: 'device', chain: CHAIN, detail: '', at: 0, key: toHex(rand(32)), digest }])
    const tx = /^These 32 bytes are the hash of a transaction this browser signed/
    expect(await bytesRefusal(db, toBytes(used))).toMatch(tx)
    expect(await bytesRefusal(db, toBytes(held))).toMatch(tx)
    expect(await bytesRefusal(db, toBytes(dapp))).toMatch(tx)
    expect(await bytesRefusal(db, toBytes(direct))).toMatch(tx)
    expect(await bytesRefusal(db, toBytes(digest))).toMatch(/a hash this browser’s key signed for your Winterlock signer contract/)
    // upper-case hex from a site is the same bytes
    expect(await messageCheck(db, site, 'personal_sign', [`0x${used.slice(2).toUpperCase()}`, SAFE])).toEqual({ refused: expect.stringMatching(tx), privately: true, hashLike: true })
    expect(await bytesRefusal(db, rand(32))).toBeNull()
  })

  it('bytes that start like the signer contract’s own messages are refused', async () => {
    const db = await member()
    for (const d of OWNER_DOMAINS) {
      const words = new Uint8Array([...toBytes(d), ...rand(32 * 6)])
      expect(await bytesRefusal(db, words)).toMatch(/form of your Winterlock signer contract’s own messages/)
      expect(await bytesRefusal(db, toBytes(d))).toMatch(/form of your Winterlock signer contract’s own messages/)
    }
    expect(await bytesRefusal(db, new Uint8Array([0, ...toBytes(OWNER_DOMAINS[0])]))).toBeNull()
  })

  it('the signer’s domain words are the core’s', () => {
    // core/src/admin.rs and core/src/admin_owner.rs pin the same words
    expect(OWNER_DOMAINS).toEqual(['Winterlock.owner.slot.v2', 'Winterlock.owner.update.v1', 'Winterlock.owner.tree.v1', 'Winterlock.owner.message.v1'].map((s) => keccak256(toBytes(s))))
  })
})

describe('through the panel’s queue', () => {
  async function connected() {
    const db = await member()
    const e = { db } as unknown as Env
    const c = answer(e, DEV, SITE, 1, 'eth_requestAccounts', [])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    await connectSite(db, asks()[0], SAFE)
    await c
    return e
  }

  it('a SafeTx as typed data waits with its reason; closed, the site hears it', async () => {
    const e = await connected()
    const td = safeTx(SAFE)
    const p = answer(e, DEV, SITE, 1, 'eth_signTypedData_v4', [SAFE, JSON.stringify(td)])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    const a = asks()[0]
    expect(a.want).toMatchObject({ kind: 'message', hash: hashTypedData(td as any), check: { refused: expect.stringMatching(/^It is a Safe transaction/) } })
    closeRefused(a, (a.want as any).check)
    const f = await failure(p)
    expect(f.code).toBe(CODE.params)
    expect(f.message).toMatch(/^Winterlock doesn’t sign this: It is a Safe transaction in the form of a message \(SafeTx\)/)
    expect(asks()).toHaveLength(0)
  })

  it('typed data addressed to the site’s own Safe: closed, the site hears why, as for a SafeTx (#81)', async () => {
    const e = await connected()
    const td = mail(SAFE)
    const p = answer(e, DEV, SITE, 1, 'eth_signTypedData_v4', [SAFE, JSON.stringify(td)])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    const a = asks()[0]
    expect((a.want as any).check).toEqual({ refused: expect.stringMatching(/^It names this Safe as/), told: expect.any(String) })
    closeRefused(a, (a.want as any).check)
    const f = await failure(p)
    expect(f.code).toBe(CODE.params)
    // in a sentence of its own, for the site's developers
    expect(f.message).toBe('The typed data names the connected account as its verifyingContract. Winterlock doesn’t sign such data for a site.')
    expect(asks()).toHaveLength(0)
  })

  it('an own-account refusal waits in the panel, not in the bar of requests refused before it', async () => {
    const e = await connected()
    // the site's own Safe: the panel opens it as a refusal; closed, the site hears why
    const own = answer(e, DEV, SITE, 1, 'eth_signTypedData_v4', [SAFE, JSON.stringify(mail(SAFE))])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    expect(refusedAsks()).toEqual([])
    closeRefused(asks()[0], (asks()[0].want as any).check)
    expect(await failure(own)).toMatchObject({ code: CODE.params })
    // another of the member's accounts: refused privately; closed, the site hears a rejection, and
    // the panel goes straight on: no answer's screen after a refusal
    const other = answer(e, DEV, SITE, 1, 'eth_signTypedData_v4', [SAFE, JSON.stringify(mail(OTHER))])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    expect((asks()[0].want as any).check).toMatchObject({ privately: true })
    closeRefused(asks()[0], (asks()[0].want as any).check)
    expect(await failure(other)).toEqual({ code: CODE.rejected, message: 'The user rejected the request.' })
    expect(lastAnswer()).toBeNull()
    // neither was refused before the panel: the bar stays empty
    expect(refusedAsks()).toEqual([])
    // typed data refused before the panel (for another chain) goes to the bar, with what the site was told
    const elsewhere = { ...mail(SAFE), domain: { ...mail(SAFE).domain, chainId: 1 } }
    expect(await failure(answer(e, DEV, SITE, 1, 'eth_signTypedData_v4', [SAFE, JSON.stringify(elsewhere)]))).toMatchObject({ code: CODE.params })
    expect(refusedAsks()).toMatchObject([{ origin: SITE, method: 'eth_signTypedData_v4', code: CODE.params, message: expect.stringMatching(/for chain 1, not 11155111/) }])
    expect(asks()).toHaveLength(0)
  })

  it('a dapp’s typed data and a text message carry no check; 32 bytes are marked', async () => {
    const e = await connected()
    const t = answer(e, DEV, SITE, 1, 'eth_signTypedData_v4', [SAFE, mail(randAddress())])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    expect((asks()[0].want as any).check).toEqual({})
    asks()[0].done('0xsig')
    expect(await t).toBe('0xsig')
    const h = answer(e, DEV, SITE, 1, 'personal_sign', [SAFE, toHex(rand(32))])
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    expect((asks()[0].want as any).check).toEqual({ hashLike: true })
    asks()[0].done('0xsig')
    await h
    // parameters that don't read are refused before any check, as before
    expect(await failure(answer(e, DEV, SITE, 1, 'eth_signTypedData_v4', [SAFE, '{']))).toMatchObject({ code: CODE.params })
  })
})

describe('dapps that don’t take a Safe’s signature', () => {
  const entry: No1271 = { name: 'A dapp', hosts: ['dapp.example'], note: 'its docs say so', source: 'https://docs.dapp.example/wallets', lastChecked: '2026-12-11' }

  it('matches a site by its host and subdomains, nothing else', () => {
    expect(no1271For('https://dapp.example', [entry])).toBe(entry)
    expect(no1271For('https://app.dapp.example/swap?x=1', [entry])).toBe(entry)
    expect(no1271For('https://DAPP.example', [entry])).toBe(entry)
    expect(no1271For('https://evildapp.example', [entry])).toBeNull()
    expect(no1271For('https://dapp.example.evil.test', [entry])).toBeNull()
    expect(no1271For('A dapp', [entry])).toBeNull()
  })

  it('each entry of Winterlock’s list is dated and cites its source', () => {
    for (const e of NO_1271) {
      expect(e.lastChecked).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(new URL(e.source).protocol).toBe('https:')
      expect(e.hosts.length).toBeGreaterThan(0)
      for (const h of e.hosts) expect(h).toBe(h.toLowerCase())
    }
  })
})
