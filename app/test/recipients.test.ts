// The recipient checks before a transfer (lib/recipients.ts): look-alike addresses, the address
// book, the recipients of transfers signed here and in the relayer's queue, a token sent to its
// own contract (refused), and contracts (more in recipient-wallets.test.ts).

import { type Address, type Hex, encodeFunctionData, getAddress, keccak256, toHex } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addSafe } from '../src/lib/admin-join'
import type { Ctx } from '../src/lib/chain'
import { Refused } from '../src/lib/keylog'
import {
  ADDRESS_BOLD,
  LOOK_ALIKE_DIFFER,
  LOOK_ALIKE_ENDS,
  TEXTS,
  addressBook,
  addressGroups,
  bookLookAlikes,
  bookName,
  checkRecipient,
  howAlike,
  lookAlike,
  needsHold,
  putBookEntry,
  recordRecipient,
  refuseTokenToItself,
  removeBookEntry,
  sentTo,
} from '../src/lib/recipients'
import { putRelayerUrl } from '../src/lib/relayer'
import { ERC20_ABI } from '../src/lib/safe'
import { soloSafe } from '../src/lib/solo'
import { ChainStandIn } from './chain-stand-in'
import { directCore, freshDb, randAddress } from './helpers'

const SEPOLIA = 11155111

/** `a` with the hex digits at `positions` changed. */
function change(a: Address, positions: number[]): Address {
  const d = a.slice(2).toLowerCase().split('')
  for (const i of positions) d[i] = d[i] === '0' ? '1' : '0'
  return getAddress(`0x${d.join('')}`)
}
const middle = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i)

describe('look-alike addresses', () => {
  const a = getAddress('0x1234567890abcdef1234567890abcdef12345678')

  it('the same first 3 and last 3 hex digits, another address: alike', () => {
    const b = change(a, middle(3, 37))
    expect(lookAlike(a, b)).toEqual({ lead: 3, trail: 3, differ: 34 })
    // letter case doesn't matter
    expect(lookAlike(a.toLowerCase(), b.toUpperCase().replace('0X', '0x'))).toEqual({ lead: 3, trail: 3, differ: 34 })
  })

  it('2 at one end isn’t enough, however many at the other', () => {
    expect(lookAlike(a, change(a, [2, ...middle(5, 37)]))).toBeNull()
    expect(lookAlike(a, change(a, [...middle(3, 30), 37]))).toBeNull()
    expect(LOOK_ALIKE_ENDS).toBe(3)
  })

  it('at most 4 digits different anywhere: alike; 5: not', () => {
    expect(lookAlike(a, change(a, [0, 10, 20, 39]))).toEqual({ lead: 0, trail: 0, differ: 4 })
    expect(lookAlike(a, change(a, [0, 10, 20, 30, 39]))).toBeNull()
    expect(LOOK_ALIKE_DIFFER).toBe(4)
  })

  it('the same address isn’t a look-alike of itself', () => {
    expect(lookAlike(a, a.toLowerCase())).toBeNull()
  })

  it('unrelated addresses almost never look alike: none among 300 × 300 fixed ones', () => {
    const xs = Array.from({ length: 300 }, (_, i) => keccak256(toHex(`x${i}`)).slice(0, 42))
    const ys = Array.from({ length: 300 }, (_, i) => keccak256(toHex(`y${i}`)).slice(0, 42))
    let hits = 0
    for (const x of xs) for (const y of ys) if (lookAlike(x, y)) hits++
    expect(hits).toBe(0)
  })
})

describe('an address as the screens show it, and the look-alike warning in the same terms', () => {
  const bob = getAddress('0xf466e050aea1e66ec79b82c2f3e109340287c1ea')
  // the recording's look-alike: the same first 4 and last 4 hex digits
  const fake = getAddress('0xf46601010000000000000000000010001000c1ea')

  it('checksummed, in 10 groups of 4 hex digits, the first 8 and the last 8 in bold', () => {
    const g = addressGroups(bob.toLowerCase())
    expect(g.map((x) => x.text).join('')).toBe(bob.slice(2))
    expect(g.map((x) => x.text)).toEqual(['F466', 'E050', 'aEa1', 'e66E', 'c79b', '82C2', 'F3E1', '0934', '0287', 'c1eA'])
    expect(g.map((x) => x.at)).toEqual([0, 4, 8, 12, 16, 20, 24, 28, 32, 36])
    expect(g.filter((x) => x.bold).map((x) => x.text)).toEqual(['F466', 'E050', '0287', 'c1eA'])
    expect(ADDRESS_BOLD).toBe(8)
  })

  it('the warning counts the characters a look-alike shares at each end (the check fires from 3), or says all the bold ones are the same', () => {
    const k = lookAlike(fake, bob)!
    expect(k).toMatchObject({ lead: 4, trail: 4 })
    expect(howAlike(k)).toBe(TEXTS.sameEnds(4, 4))
    expect(howAlike(k)).toBe('it starts with the same 4 characters after 0x and ends with the same 4, but it is another address: the marked characters differ.')
    // the fewest the check fires on
    expect(howAlike({ lead: LOOK_ALIKE_ENDS, trail: LOOK_ALIKE_ENDS, differ: 34 })).toBe(TEXTS.sameEnds(3, 3))
    // as many as they are; all the bold ones at both ends
    expect(howAlike({ lead: 12, trail: 5, differ: 20 })).toBe(TEXTS.sameEnds(12, 5))
    expect(howAlike({ lead: 9, trail: 10, differ: 20 })).toBe(TEXTS.sameBold)
    expect(TEXTS.sameBold).toBe('all the bold characters at both ends are the same, but it is another address: the marked characters differ.')
    // a few characters different, wherever they are
    expect(howAlike({ lead: 0, trail: 0, differ: 1 })).toBe('only 1 of their 40 characters after 0x differs.')
    expect(howAlike({ lead: 1, trail: 2, differ: 4 })).toBe(TEXTS.fewDiffer(4))
    expect(TEXTS.lookAlike('“Bob” in your address book', howAlike(k))).toContain('only looks like “Bob” in your address book: it starts with the same 4 characters')
    expect(TEXTS.bookLookAlike('“Bob” in your address book', howAlike(k))).toContain('once it is in your address book, Winterlock no longer warns that it looks like another address.')
  })
})

describe('which warnings need a hold to send anyway', () => {
  it('a look-alike, a contract not recognised as a wallet, a listing; nothing else', () => {
    const none = { lookAlikes: [], unrecognised: false }
    expect(needsHold(none, false)).toBe(false)
    expect(needsHold(null, false)).toBe(false)
    expect(needsHold(none, true)).toBe(true)
    expect(needsHold(null, true)).toBe(true)
    expect(needsHold({ ...none, unrecognised: true }, false)).toBe(true)
    expect(needsHold({ lookAlikes: [{ address: randAddress(), kind: 'book', label: 'x', lead: 4, trail: 4, differ: 32 }], unrecognised: false }, false)).toBe(true)
  })
})

describe('the address book and the recipients of transfers signed here', () => {
  it('adds, renames, lists by name and removes; per database', async () => {
    const { db } = await freshDb()
    const bob = randAddress()
    const ann = randAddress()
    await putBookEntry(db, bob.toLowerCase(), 'Bob')
    await putBookEntry(db, ann, '  Ann\n‮evil  ')
    expect((await addressBook(db)).map((e) => [e.name, e.address])).toEqual([
      ['Ann evil', ann],
      ['Bob', bob],
    ])
    await putBookEntry(db, bob, 'Robert')
    expect((await addressBook(db)).map((e) => e.name)).toEqual(['Ann evil', 'Robert'])
    await removeBookEntry(db, ann)
    expect((await addressBook(db)).map((e) => e.address)).toEqual([bob])
    // another profile's database knows nothing of it
    expect(await addressBook((await freshDb()).db)).toEqual([])
    expect(bookName('x'.repeat(100))).toHaveLength(60)
  })

  it('keeps one record per recipient, the latest', async () => {
    const { db } = await freshDb()
    const to = randAddress()
    await recordRecipient(db, SEPOLIA, randAddress(), to)
    await recordRecipient(db, SEPOLIA, randAddress(), to.toLowerCase() as Address)
    expect((await sentTo(db)).map((r) => r.address)).toEqual([to])
  })
})

describe('a token to its own contract', () => {
  it('is refused, letter case aside; ETH and other recipients go on', () => {
    const token = randAddress()
    expect(() => refuseTokenToItself(token, token)).toThrow(Refused)
    expect(() => refuseTokenToItself(token.toLowerCase() as Address, token)).toThrow(/token’s own contract/)
    refuseTokenToItself(randAddress(), token)
    refuseTokenToItself(token)
  })
})

/** A chain whose only code is `codes` (and the canonical contracts'); there is no Safe at all,
 * unless `safe` names one, with no owners and threshold 1. */
function fakeCtx(codes: Record<string, string>, safe?: { address: Address; nonce: number }): Ctx {
  const chain = new ChainStandIn({ chainId: SEPOLIA })
  for (const [a, c] of Object.entries(codes)) chain.setCode(a as Address, c as Hex)
  if (safe) chain.addSafe({ address: safe.address, owners: [], nonce: safe.nonce })
  return chain.ctx()
}

describe('the checks on a recipient', () => {
  afterEach(() => vi.unstubAllGlobals())
  const owner = randAddress()
  const safe = randAddress()

  it('a first transfer to an unknown account: a notice, nothing else', async () => {
    const { db } = await freshDb()
    const to = randAddress()
    const c = await checkRecipient({ db, core: directCore() }, fakeCtx({}), { chain: SEPOLIA, safe, owner, to })
    expect(c).toMatchObject({ to, firstTime: true, code: false, contract: false, unrecognised: false, lookAlikes: [] })
    expect(c.known).toBeUndefined()
  })

  it('a look-alike of an address book entry, of a Safe of the member’s, of an earlier recipient', async () => {
    const { db } = await freshDb()
    const env = { db, core: directCore() }
    const bob = randAddress()
    await putBookEntry(db, bob, 'Bob')
    const fake = change(bob, middle(4, 36))
    const c = await checkRecipient(env, fakeCtx({}), { chain: SEPOLIA, safe, owner, to: fake })
    expect(c.firstTime).toBe(true)
    expect(c.lookAlikes).toEqual([{ address: bob, kind: 'book', label: '“Bob” in your address book', lead: 4, trail: 4, differ: 32 }])

    const team = randAddress()
    await addSafe(db, SEPOLIA, team)
    const c2 = await checkRecipient(env, fakeCtx({}), { chain: SEPOLIA, safe, owner, to: change(team, [5]) })
    expect(c2.lookAlikes.map((k) => [k.label, k.differ])).toEqual([['one of your Safes', 1]])
    // the member's own Winterlock Wallet and owner contract, even before they're joined
    const c3 = await checkRecipient(env, fakeCtx({}), { chain: SEPOLIA, safe, owner, to: change(soloSafe(owner), middle(3, 37)) })
    expect(c3.lookAlikes.map((k) => k.label)).toEqual(['your Winterlock Wallet'])
    const c4 = await checkRecipient(env, fakeCtx({}), { chain: SEPOLIA, safe, owner, to: change(owner, [20]) })
    expect(c4.lookAlikes.map((k) => k.label)).toEqual(['your Winterlock signer contract'])

    const paid = randAddress()
    await recordRecipient(db, SEPOLIA, safe, paid)
    const c5 = await checkRecipient(env, fakeCtx({}), { chain: SEPOLIA, safe, owner, to: change(paid, middle(3, 37)) })
    expect(c5.lookAlikes.map((k) => k.label)).toEqual(['an earlier recipient'])
  })

  it('an address the member chose (address book, own Safe) has no look-alike warning; one known only from history may itself be one', async () => {
    const { db } = await freshDb()
    const env = { db, core: directCore() }
    const bob = randAddress()
    const fake = change(bob, middle(3, 37))
    await putBookEntry(db, bob, 'Bob')
    await putBookEntry(db, fake, 'Bob too')
    const c = await checkRecipient(env, fakeCtx({}), { chain: SEPOLIA, safe, owner, to: fake })
    expect(c).toMatchObject({ firstTime: false, lookAlikes: [], known: { kind: 'book', label: '“Bob too” in your address book' } })

    await removeBookEntry(db, fake)
    await recordRecipient(db, SEPOLIA, safe, fake)
    const c2 = await checkRecipient(env, fakeCtx({}), { chain: SEPOLIA, safe, owner, to: fake })
    expect(c2.firstTime).toBe(false)
    expect(c2.known?.kind).toBe('sent')
    expect(c2.lookAlikes.map((k) => k.address)).toEqual([bob])
  })

  it('tokens or ETH to a contract that isn’t recognised as a wallet get a warning; to one of the member’s Safes and an EIP-7702 account they don’t', async () => {
    const { db } = await freshDb()
    const env = { db, core: directCore() }
    const contract = randAddress()
    const delegated = randAddress()
    const team = randAddress()
    const token = randAddress()
    await addSafe(db, SEPOLIA, team)
    const ctx = fakeCtx({ [contract.toLowerCase()]: '0x6080604052', [delegated.toLowerCase()]: `0xef0100${randAddress().slice(2)}`, [team.toLowerCase()]: '0x6080' })
    expect(await checkRecipient(env, ctx, { chain: SEPOLIA, safe, owner, to: contract, token })).toMatchObject({ contract: true, unrecognised: true })
    expect(await checkRecipient(env, ctx, { chain: SEPOLIA, safe, owner, to: contract })).toMatchObject({ contract: true, unrecognised: true })
    expect(await checkRecipient(env, ctx, { chain: SEPOLIA, safe, owner, to: delegated })).toMatchObject({ contract: false, wallet: 'eip7702', unrecognised: false })
    expect(await checkRecipient(env, ctx, { chain: SEPOLIA, safe, owner, to: delegated, token })).toMatchObject({ contract: false, wallet: 'eip7702', unrecognised: false })
    const own = await checkRecipient(env, ctx, { chain: SEPOLIA, safe, owner, to: team, token })
    expect(own).toMatchObject({ wallet: 'own', unrecognised: false, firstTime: false, known: { kind: 'own', label: 'one of your Safes' } })
  })

  it('a recipient whose code can’t be read says so, rather than saying nothing about a contract', async () => {
    const { db } = await freshDb()
    const ctx = fakeCtx({})
    ctx.client.getCode = (async () => {
      throw new Error('the endpoint is away\nmore detail')
    }) as any
    const c = await checkRecipient({ db, core: directCore() }, ctx, { chain: SEPOLIA, safe, owner, to: randAddress() })
    expect(c).toMatchObject({ code: false, contract: false, unrecognised: false, codeAway: 'the endpoint is away' })
  })

  it('a new address-book entry is compared with the book, the Safes and earlier recipients; an entry already there isn’t', async () => {
    const { db } = await freshDb()
    const bob = getAddress(`0x1234${'5'.repeat(32)}abcd`)
    await putBookEntry(db, bob, 'Bob')
    const fake = getAddress(`0x1234${'6'.repeat(32)}abcd`)
    expect((await bookLookAlikes(db, fake)).map((k) => [k.address, k.kind])).toEqual([[bob, 'book']])
    expect(await bookLookAlikes(db, bob)).toEqual([])
    expect(await bookLookAlikes(db, randAddress())).toEqual([])
    // sent to before: still compared, as the transfer's check does
    await recordRecipient(db, SEPOLIA, safe, fake)
    expect((await bookLookAlikes(db, fake)).map((k) => [k.address, k.kind])).toEqual([[bob, 'book']])
    // an entry that is also an earlier recipient: one warning, naming the book's entry
    await recordRecipient(db, SEPOLIA, safe, bob)
    expect((await bookLookAlikes(db, fake)).map((k) => [k.address, k.kind])).toEqual([[bob, 'book']])
  })

  it('refuses a token sent to its own contract before reading anything', async () => {
    const { db } = await freshDb()
    const token = randAddress()
    const ctx = fakeCtx({})
    ctx.client.getCode = (() => {
      throw new Error('read')
    }) as any
    await expect(checkRecipient({ db, core: directCore() }, ctx, { chain: SEPOLIA, safe, owner, to: token, token })).rejects.toBeInstanceOf(Refused)
  })

  it('reads the Safe’s executed transfers in the relayer’s queue: ETH, tokens and a batch’s calls; not pending, failed or dropped ones', async () => {
    const { db } = await freshDb()
    await putRelayerUrl(db, 'https://relayer.example')
    const [eth, tokenTo, pending, failed, dropped] = [randAddress(), randAddress(), randAddress(), randAddress(), randAddress()]
    const token = randAddress()
    const row = (to: Address, value: string, data: string | null, more: object = {}) => ({ safe, to, value, data, operation: 0, nonce: 0, safeTxHash: '0x', isExecuted: true, isSuccessful: true, ...more })
    const rows = [
      row(eth, '1000', null),
      row(token, '0', encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [tokenTo, 5n] })),
      row(pending, '1', null, { isExecuted: false }),
      row(failed, '1', null, { isSuccessful: false }),
      row(dropped, '1', null, { dataDropped: true }),
    ]
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url)
      if (url.includes('/multisig-transactions/')) return new Response(JSON.stringify({ count: rows.length, next: null, previous: null, results: rows }), { status: 200 })
      return new Response('{}', { status: 404 })
    })
    const env = { db, core: directCore() }
    const ctx = fakeCtx({}, { address: safe, nonce: 5 })
    for (const [to, sent] of [
      [eth, true],
      [tokenTo, true],
      [pending, false],
      [failed, false],
      [dropped, false],
    ] as const) {
      const c = await checkRecipient(env, ctx, { chain: SEPOLIA, safe, owner, to })
      expect([to, c.firstTime, c.historyAway]).toEqual([to, !sent, undefined])
    }
    expect(asked.some((u) => u.startsWith(`https://relayer.example/queue/${SEPOLIA}/api/v2/safes/${safe}/multisig-transactions/?nonce__gte=0&nonce__lt=5`))).toBe(true)
    // the token's own contract isn't a recipient
    expect((await checkRecipient(env, ctx, { chain: SEPOLIA, safe, owner, to: token })).firstTime).toBe(true)
  })

  it('a relayer that doesn’t answer: the check goes on, and says the history wasn’t read', async () => {
    const { db } = await freshDb()
    await putRelayerUrl(db, 'https://relayer.example')
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed')
    })
    const c = await checkRecipient({ db, core: directCore() }, fakeCtx({}, { address: safe, nonce: 3 }), { chain: SEPOLIA, safe, owner, to: randAddress() })
    expect(c.firstTime).toBe(true)
    expect(c.historyAway).toMatch(/didn’t answer/)
  })
})
