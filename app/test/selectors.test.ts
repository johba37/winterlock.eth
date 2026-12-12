// Names for function selectors (lib/selectors.ts): the bundled list and Winterlock's own ABIs, kept
// only where the call decodes exactly; and 4byte.directory, off until the member switches it on,
// asked with two bytes of the selector only, its answer kept for 30 days.

import { type Hex, encodeFunctionData, erc20Abi, getAddress, parseAbi, toFunctionSelector } from 'viem'
import { describe, expect, it } from 'vitest'
import { PREFIX_DAYS, SELECTOR_SERVICE, bundledGuesses, bundledSelectors, guesses, lookUpNames } from '../src/lib/selectors'
import { SELECTOR_SERVICE_ID, ServiceOff, serviceById, serviceOn, setServiceOn } from '../src/lib/services'
import { freshDb } from './helpers'

const TO = getAddress('0x1111111111111111111111111111111111111111')
const transfer = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [TO, 5n] })

describe('the bundled list', () => {
  it('holds the registry’s selectors and Winterlock’s own functions', async () => {
    const list = await bundledSelectors()
    expect(list.a9059cbb).toContain('transfer(address,uint256)')
    // Safe's approveHash and execTransaction, from the app's own ABIs
    expect(list.d4d9bdcd).toContain('approveHash(bytes32)')
    expect(list['6a761202']).toContain('execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)')
    expect(Object.keys(list).every((k) => /^[0-9a-f]{8}$/.test(k))).toBe(true)
  })

  it('names a call only when it decodes as that function exactly', async () => {
    const list = await bundledSelectors()
    expect(bundledGuesses(list, transfer)).toEqual([{ signature: 'transfer(address,uint256)', args: [{ type: 'address', value: TO }, { type: 'uint256', value: '5' }] }])
    // cut short, or with bytes after it: no name
    expect(bundledGuesses(list, transfer.slice(0, 40) as Hex)).toEqual([])
    expect(bundledGuesses(list, `${transfer}00` as Hex)).toEqual([])
    expect(bundledGuesses(list, '0xdeadbeef')).toEqual([])
    expect(bundledGuesses(list, '0x12')).toEqual([])
    // a name whose selector differs from the call's is never used, whatever the list says
    expect(guesses(['approve(address,uint256)'], transfer)).toEqual([])
    // two names that fit the same bytes are both given
    const both = guesses(['transfer(address,uint256)', 'workMyDirefulOwner(uint256,uint256)'], transfer)
    expect(both.map((g) => g.signature)).toEqual(['transfer(address,uint256)', 'workMyDirefulOwner(uint256,uint256)'])
  })
})

// a stand-in for 4byte.directory: names whose selector contains the asked digits anywhere
const SPAM = 'workMyDirefulOwner(uint256,uint256)'
function fourByte(pages: Record<string, { results: unknown[]; next?: string | null }>) {
  const asked: string[] = []
  const fetcher = (async (url: string) => {
    asked.push(url)
    const page = pages[url]
    if (!page) return new Response('no', { status: 404 })
    return new Response(JSON.stringify({ count: page.results.length, next: page.next ?? null, results: page.results }), { status: 200 })
  }) as unknown as typeof fetch
  return { asked, fetcher }
}
const row = (id: number, text: string, hex = toFunctionSelector(`function ${text}`)) => ({ id, text_signature: text, hex_signature: hex })

describe('4byte.directory', () => {
  it('is off until the member switches it on, and its entry says so', async () => {
    const { db } = await freshDb()
    const s = serviceById(SELECTOR_SERVICE_ID)
    expect(s).toMatchObject({ switchable: true, defaultOn: false })
    // exact words: what 4byte.directory gets: nothing until switched on
    expect(s.when).toMatch(/^Off until you switch it on\./)
    expect(await serviceOn(db, SELECTOR_SERVICE_ID)).toBe(false)
    const { asked, fetcher } = fourByte({})
    await expect(lookUpNames(db, transfer, fetcher)).rejects.toBeInstanceOf(ServiceOff)
    expect(asked).toEqual([])
  })

  it('is asked with the selector’s first two bytes only; the call’s own names are picked here and kept for 30 days', async () => {
    const { db } = await freshDb()
    await setServiceOn(db, SELECTOR_SERVICE_ID, true)
    const page1 = `${SELECTOR_SERVICE}?hex_signature=0xa905`
    const page2 = `${SELECTOR_SERVICE}?hex_signature=0xa905&page=2`
    const { asked, fetcher } = fourByte({
      [page1]: {
        results: [
          row(30, SPAM),
          row(10, 'transfer(address,uint256)'),
          row(50, '_exemptions(address,bool)'),
          // contains a905 but doesn't start with it: dropped
          row(5, 'pendingFeeRateTimestamp()'),
          // claims the selector but hashes to another: dropped
          row(2, 'notTransfer(uint256)', '0xa9059cbb'),
        ],
        // its next page on its own host is followed (as https), another host's isn't
        next: 'http://www.4byte.directory/api/v1/signatures/?hex_signature=0xa905&page=2',
      },
      [page2]: { results: [row(40, 'many_msg_babbage(bytes1)')], next: 'https://elsewhere.example/?page=3' },
    })
    const names = await lookUpNames(db, transfer, fetcher)
    expect(asked).toEqual([page1, page2])
    expect(asked.every((u) => !u.includes('a9059cbb'))).toBe(true)
    // the selector's own names, oldest first: names made to collide with it are among them, and
    // only the call's bytes rule one out (bytes1 doesn't decode these 64 bytes exactly)
    expect(names).toEqual(['transfer(address,uint256)', SPAM, 'many_msg_babbage(bytes1)'])
    expect(guesses(names, transfer).map((g) => g.signature)).toEqual(['transfer(address,uint256)', SPAM])
    // another selector with the same two bytes: from what this browser kept, nothing asked
    const other = encodeFunctionData({ abi: parseAbi(['function _exemptions(address,bool)']), functionName: '_exemptions', args: [TO, true] })
    expect(other.slice(0, 6)).toBe('0xa905')
    expect(await lookUpNames(db, other, fetcher)).toEqual(['_exemptions(address,bool)'])
    await lookUpNames(db, transfer, fetcher)
    expect(asked).toHaveLength(2)
    // after 30 days it asks again (its two pages)
    await lookUpNames(db, transfer, fetcher, Date.now() + (PREFIX_DAYS + 1) * 86_400_000)
    expect(asked).toEqual([page1, page2, page1, page2])
  })

  it('a refusal or no answer is an error, and nothing is kept', async () => {
    const { db } = await freshDb()
    await setServiceOn(db, SELECTOR_SERVICE_ID, true)
    const { asked, fetcher } = fourByte({})
    await expect(lookUpNames(db, transfer, fetcher)).rejects.toThrow(/HTTP 404/)
    await expect(lookUpNames(db, transfer, (async () => Promise.reject(new Error('offline'))) as unknown as typeof fetch)).rejects.toThrow(/didn’t answer \(offline\)/)
    await expect(lookUpNames(db, transfer, fetcher)).rejects.toThrow(/HTTP 404/)
    expect(asked).toHaveLength(2)
    // no selector, nothing asked
    expect(await lookUpNames(db, '0x', fetcher)).toEqual([])
    expect(asked).toHaveLength(2)
  })
})
