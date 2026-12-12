// A recipient with code, judged by whether it can handle what is sent (lib/recipient-wallets.ts,
// through lib/recipients.ts's checkRecipient): ETH it doesn't take is refused; tokens or ETH to a
// contract the app doesn't recognise as a wallet get a warning. Recognised: a Safe, an ERC-4337
// account, an account with an EIP-7702 delegation, the member's own Safes. The chain is stand-in
// answers.

import { type Address, HttpRequestError, getAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { addSafe } from '../src/lib/admin-join'
import type { Ctx } from '../src/lib/chain'
import { chainById } from '../src/lib/chains'
import { Refused } from '../src/lib/keylog'
import { TEXTS as CHAIN_TEXTS, chainErrorReason } from '../src/lib/chain-errors'
import { TEXTS, TokenRefused, answersAsErc4337, answersAsSafe, recogniseWallet, refuseEthNotTaken, suggestToken, tokenAt } from '../src/lib/recipient-wallets'
import { checkRecipient } from '../src/lib/recipients'
import { directCore, freshDb, randAddress } from './helpers'

const SEPOLIA = 11155111
const CONTRACT = '0x6080604052'

/** An account on the stand-in chain: its code, and its answers by function name (a function of the
 * call's args, or a value); a function it doesn't answer reverts. */
interface Account {
  code?: string
  answers?: Record<string, unknown>
}

/** A chain of `accounts` and `balances`, which counts the calls read from it. */
function chain(accounts: Record<string, Account>, balances: Record<string, bigint> = {}) {
  const reads: string[] = []
  const at = (a: Address) => accounts[a.toLowerCase()]
  const ctx: Ctx = {
    chain: chainById(SEPOLIA),
    rpcUrl: 'http://127.0.0.1:9',
    client: {
      getCode: async ({ address }: { address: Address }) => at(address)?.code,
      readContract: async ({ address, functionName, args }: { address: Address; functionName: string; args?: unknown[] }) => {
        reads.push(`${functionName}@${address.toLowerCase()}`)
        // the Safe's own nonce, for the recipient checks' history: none here
        if (functionName === 'nonce') return 0n
        const a = at(address)?.answers?.[functionName]
        if (a === undefined) throw new Error('execution reverted')
        return typeof a === 'function' ? a(args) : a
      },
      getBalance: async ({ address }: { address: Address }) => {
        reads.push(`balance@${address.toLowerCase()}`)
        return balances[address.toLowerCase()] ?? 0n
      },
      call: async () => {
        throw new Error('no second call of the transfer')
      },
    } as any,
  }
  return { ctx, reads }
}

const lower = (a: Address) => a.toLowerCase()

describe('recognising an account that can send tokens on', () => {
  it('a Safe, by getThreshold() and getOwners(): at least one signer, a threshold from 1 to their number', async () => {
    const [safe, two, singleton, empty, over] = [randAddress(), randAddress(), randAddress(), randAddress(), randAddress()]
    const owners = [randAddress(), randAddress()]
    const { ctx } = chain({
      [lower(safe)]: { code: CONTRACT, answers: { getThreshold: 1n, getOwners: [owners[0]] } },
      [lower(two)]: { code: CONTRACT, answers: { getThreshold: 2n, getOwners: owners } },
      // Safe's singleton: threshold 1, and getOwners() reverts (no owners)
      [lower(singleton)]: { code: CONTRACT, answers: { getThreshold: 1n } },
      // a proxy nobody has set up: no owners, threshold 0
      [lower(empty)]: { code: CONTRACT, answers: { getThreshold: 0n, getOwners: [] } },
      [lower(over)]: { code: CONTRACT, answers: { getThreshold: 3n, getOwners: owners } },
    })
    expect(await answersAsSafe(ctx, safe)).toBe(true)
    expect(await answersAsSafe(ctx, two)).toBe(true)
    expect(await answersAsSafe(ctx, singleton)).toBe(false)
    expect(await answersAsSafe(ctx, empty)).toBe(false)
    expect(await answersAsSafe(ctx, over)).toBe(false)
    expect(await recogniseWallet(ctx, two, CONTRACT)).toBe('safe')
  })

  it('an ERC-4337 account, by entryPoint() and the EntryPoint’s getNonce(account, 0)', async () => {
    const [account, ep, noEp, zero, self, plain] = [randAddress(), randAddress(), randAddress(), randAddress(), randAddress(), randAddress()]
    const asked: unknown[] = []
    const { ctx } = chain({
      [lower(account)]: { code: CONTRACT, answers: { entryPoint: ep } },
      [lower(ep)]: {
        code: CONTRACT,
        answers: {
          getNonce: (args: unknown[]) => {
            asked.push(args)
            return 7n
          },
        },
      },
      // names an address with nothing there: getNonce reverts
      [lower(noEp)]: { code: CONTRACT, answers: { entryPoint: randAddress() } },
      [lower(zero)]: { code: CONTRACT, answers: { entryPoint: '0x0000000000000000000000000000000000000000' } },
      [lower(self)]: { code: CONTRACT, answers: { entryPoint: self, getNonce: 0n } },
      [lower(plain)]: { code: CONTRACT, answers: { entryPoint: 'not an address' } },
    })
    expect(await answersAsErc4337(ctx, account)).toBe(true)
    expect(asked).toEqual([[account, 0n]])
    for (const a of [noEp, zero, self, plain]) expect(await answersAsErc4337(ctx, a)).toBe(false)
    expect(await recogniseWallet(ctx, account, CONTRACT)).toBe('erc4337')
  })

  it('an account with an EIP-7702 delegation, by its code alone', async () => {
    const delegated = randAddress()
    const { ctx, reads } = chain({})
    expect(await recogniseWallet(ctx, delegated, `0xef0100${randAddress().slice(2)}`)).toBe('eip7702')
    expect(reads).toEqual([])
  })

  it('a contract that answers neither way: not recognised', async () => {
    const plain = randAddress()
    const { ctx } = chain({ [lower(plain)]: { code: CONTRACT } })
    expect(await recogniseWallet(ctx, plain, CONTRACT)).toBeNull()
  })
})

describe('the recipient checks with a recipient that has code', () => {
  const owner = randAddress()
  const from = randAddress()
  const token = randAddress()

  async function check(ctx: Ctx, to: Address, sent: 'eth' | 'token', db?: IDBDatabase, tokens?: Address[]) {
    const env = { db: db ?? (await freshDb()).db, core: directCore() }
    return checkRecipient(env, ctx, { chain: SEPOLIA, safe: from, owner, to, ...(sent === 'token' ? { token } : {}), ...(tokens ? { tokens } : {}) })
  }

  it('tokens to a Safe, an ERC-4337 account, an EIP-7702 account: no warning; to a plain contract: the warning', async () => {
    const [safe, account, ep, delegated, plain, eoa] = [randAddress(), randAddress(), randAddress(), randAddress(), randAddress(), randAddress()]
    const { ctx } = chain({
      [lower(safe)]: { code: CONTRACT, answers: { getThreshold: 1n, getOwners: [randAddress()] } },
      [lower(account)]: { code: CONTRACT, answers: { entryPoint: ep } },
      [lower(ep)]: { code: CONTRACT, answers: { getNonce: 0n } },
      [lower(delegated)]: { code: `0xef0100${randAddress().slice(2)}` },
      [lower(plain)]: { code: CONTRACT },
    })
    expect(await check(ctx, safe, 'token')).toMatchObject({ code: true, contract: true, wallet: 'safe', unrecognised: false })
    expect(await check(ctx, account, 'token')).toMatchObject({ code: true, contract: true, wallet: 'erc4337', unrecognised: false })
    expect(await check(ctx, delegated, 'token')).toMatchObject({ code: true, contract: false, wallet: 'eip7702', unrecognised: false })
    const c = await check(ctx, plain, 'token')
    expect(c).toMatchObject({ code: true, contract: true, unrecognised: true })
    expect(c.wallet).toBeUndefined()
    // an account without code: nothing to recognise, no warning
    expect(await check(ctx, eoa, 'token')).toMatchObject({ code: false, contract: false, unrecognised: false })
  })

  it('tokens to one of the member’s Safes: known, nothing asked of it', async () => {
    const { db } = await freshDb()
    const team = randAddress()
    await addSafe(db, SEPOLIA, team)
    const { ctx, reads } = chain({ [lower(team)]: { code: CONTRACT } })
    expect(await check(ctx, team, 'token', db)).toMatchObject({ wallet: 'own', unrecognised: false, known: { kind: 'own' } })
    expect(reads.filter((r) => r.endsWith(`@${lower(team)}`))).toEqual([])
  })

  it('ETH to Safe’s singleton, a contract that takes ETH but answers neither as a Safe nor as an ERC-4337 account: the warning', async () => {
    const singleton = randAddress()
    // threshold 1, and getOwners() reverts (no owners), as Safe's singleton answers
    const { ctx, reads } = chain({ [lower(singleton)]: { code: CONTRACT, answers: { getThreshold: 1n } } })
    const c = await check(ctx, singleton, 'eth')
    expect(c).toMatchObject({ code: true, contract: true, unrecognised: true })
    expect(c.wallet).toBeUndefined()
    // asked, as for tokens
    expect(reads).toEqual(expect.arrayContaining([`getThreshold@${lower(singleton)}`, `getOwners@${lower(singleton)}`, `entryPoint@${lower(singleton)}`]))
  })

  it('ETH to a Safe, an ERC-4337 account, an EIP-7702 account, one of the member’s Safes: no warning', async () => {
    const { db } = await freshDb()
    const [safe, account, ep, delegated, team, eoa] = [randAddress(), randAddress(), randAddress(), randAddress(), randAddress(), randAddress()]
    await addSafe(db, SEPOLIA, team)
    const { ctx, reads } = chain({
      [lower(safe)]: { code: CONTRACT, answers: { getThreshold: 1n, getOwners: [randAddress()] } },
      [lower(account)]: { code: CONTRACT, answers: { entryPoint: ep } },
      [lower(ep)]: { code: CONTRACT, answers: { getNonce: 0n } },
      [lower(delegated)]: { code: `0xef0100${randAddress().slice(2)}` },
      [lower(team)]: { code: CONTRACT },
    })
    expect(await check(ctx, safe, 'eth', db)).toMatchObject({ code: true, contract: true, wallet: 'safe', unrecognised: false })
    expect(await check(ctx, account, 'eth', db)).toMatchObject({ code: true, contract: true, wallet: 'erc4337', unrecognised: false })
    expect(await check(ctx, delegated, 'eth', db)).toMatchObject({ code: true, contract: false, wallet: 'eip7702', unrecognised: false })
    expect(await check(ctx, team, 'eth', db)).toMatchObject({ wallet: 'own', unrecognised: false })
    expect(reads.filter((r) => r.endsWith(`@${lower(team)}`) || r.endsWith(`@${lower(delegated)}`))).toEqual([])
    // an account without code: nothing to recognise, no warning
    expect(await check(ctx, eoa, 'eth', db)).toMatchObject({ code: false, contract: false, unrecognised: false })
  })

  it('ETH to a contract that refuses it: still refused before the review, whatever it is recognised as', async () => {
    const plain = randAddress()
    const amount = 10n ** 15n
    const { ctx } = chain({ [lower(plain)]: { code: CONTRACT } }, { [lower(from)]: amount })
    const checking = check(ctx, plain, 'eth')
    await expect(refuseEthNotTaken(ctx, from, amount, 'Execution reverted for an unknown reason.', checking)).rejects.toThrow(
      /^The recipient is a contract that doesn’t take this ETH: sent now, the transfer would fail/,
    )
    expect(await checking).toMatchObject({ code: true, contract: true, unrecognised: true })
    expect((await checking).token).toBeUndefined()
  })

  it('a token’s contract as the recipient: named as one, by its symbol only if the app knows its address; the member is pointed to “What” for a token the wallet holds or the app knows', async () => {
    const [held, other, usdc, safe] = [randAddress(), randAddress(), randAddress(), randAddress()]
    const erc20 = (balance: bigint, symbol: unknown = 'TST') => ({
      code: CONTRACT,
      answers: { decimals: 6, symbol, balanceOf: ([who]: [Address]) => (lower(who) === lower(from) ? balance : 0n) },
    })
    const { ctx } = chain({
      [lower(held)]: erc20(100_000_000n),
      [lower(other)]: erc20(0n, 'Claim at evil.example\n'),
      [lower(usdc)]: erc20(0n, 'USDC'),
      [lower(safe)]: { code: CONTRACT, answers: { getThreshold: 1n, getOwners: [randAddress()], decimals: 6, balanceOf: 1n } },
    })
    // a token the wallet holds but the app doesn't know: its symbol is its own word, not vouched for
    const c = await check(ctx, held, 'eth')
    expect(c).toMatchObject({ unrecognised: true, token: { address: getAddress(held), symbol: 'TST', decimals: 6, held: 100_000_000n, appKnows: false } })
    expect(suggestToken(c.token!)).toBe(true)
    expect(`${TEXTS.tokenContract(c.token!)} ${TEXTS.chooseToken(c.token!)}`).toBe(
      'This address is the contract of a token that calls itself TST, not a wallet. To send that token, choose “An ERC-20 token” under “What” and give this address, and put the recipient’s address under “To”.',
    )
    // tokens to it: the same
    expect(await check(ctx, held, 'token')).toMatchObject({ unrecognised: true, token: { held: 100_000_000n, appKnows: false } })
    // a token neither held nor known: named, its symbol shown only if it is plain, nothing suggested
    const o = await check(ctx, other, 'eth')
    expect(o.token).toEqual({ address: getAddress(other), decimals: 6, held: 0n, appKnows: false })
    expect(suggestToken(o.token!)).toBe(false)
    expect(TEXTS.tokenContract(o.token!)).toBe('This address is the contract of a token, not a wallet.')
    // the relayer's USDC, by its address: named by its symbol, suggested without a balance
    const u = await check(ctx, usdc, 'eth', undefined, [usdc])
    expect(u).toMatchObject({ token: { symbol: 'USDC', appKnows: true } })
    expect(suggestToken(u.token!)).toBe(true)
    expect(`${TEXTS.tokenContract(u.token!)} ${TEXTS.chooseToken(u.token!)}`).toBe(
      'This address is the contract of the USDC token, not a wallet. To send USDC, choose it under “What” (if it isn’t there, choose “An ERC-20 token” and give this address), and put the recipient’s address under “To”.',
    )
    // another token that calls itself USDC: not vouched for
    const fake = await check(ctx, usdc, 'eth')
    expect(fake).toMatchObject({ token: { symbol: 'USDC', appKnows: false } })
    expect(TEXTS.tokenContract(fake.token!)).toBe('This address is the contract of a token that calls itself USDC, not a wallet.')
    // a wallet is a wallet, whatever else it answers
    expect((await check(ctx, safe, 'eth')).token).toBeUndefined()
    expect(await tokenAt(ctx, randAddress(), from)).toBeNull()
  })
})

describe('ETH that the recipient doesn’t take', () => {
  const safe = randAddress()
  const amount = 10n ** 15n
  const contract = { code: true, contract: true }
  const reverted = 'Execution reverted for an unknown reason.'

  it('a recipient with code whose call failed while the Safe holds the amount: refused, without the call’s own words', async () => {
    const { ctx, reads } = chain({}, { [lower(safe)]: amount })
    const e = await refuseEthNotTaken(ctx, safe, amount, reverted, Promise.resolve(contract)).catch((x) => x)
    expect(e).toBeInstanceOf(Refused)
    expect(e.message).toBe('The recipient is a contract that doesn’t take this ETH: sent now, the transfer would fail. Check the address you meant to send to.')
    expect(e.message).not.toContain('reverted')
    // the Safe's balance read, and no second call of the transfer
    expect(reads).toEqual([`balance@${lower(safe)}`])
    await expect(refuseEthNotTaken(ctx, safe, amount, reverted, Promise.resolve({ code: true, contract: false }))).rejects.toThrow(/^The recipient’s delegated code doesn’t take this ETH/)
  })

  it('a token’s contract: said so, and for a token the wallet holds or the app knows, a button that sends it instead; never the node’s words', async () => {
    const { ctx } = chain({}, { [lower(safe)]: amount })
    const tst = { address: randAddress(), symbol: 'TST', decimals: 6, held: 100n, appKnows: false }
    const e = await refuseEthNotTaken(ctx, safe, amount, reverted, Promise.resolve({ ...contract, token: tst })).catch((x) => x)
    expect(e).toBeInstanceOf(TokenRefused)
    expect(e.token).toBe(tst)
    expect(e.message).toBe(
      'That address is the contract of a token that calls itself TST, not a wallet, and it doesn’t take ETH. The button below puts that token under “What”. The amount stays as typed, now in that token: check it. Then put the recipient’s address under “To”.',
    )
    expect(e.message).not.toMatch(/reverted|\.\)/)
    // the button names the token by its symbol only if the app knows its address
    expect(TEXTS.sendInstead(tst)).toBe('Send that token instead')
    // the app's own USDC, by its address
    const usdc = { address: randAddress(), symbol: 'USDC', decimals: 6, held: 0n, appKnows: true }
    const u = await refuseEthNotTaken(ctx, safe, amount, reverted, Promise.resolve({ ...contract, token: usdc })).catch((x) => x)
    expect(u).toBeInstanceOf(TokenRefused)
    expect(u.message).toBe(`That address is the contract of the USDC token, not a wallet, and it doesn’t take ETH. ${TEXTS.tokenInstead}`)
    expect(TEXTS.sendInstead(usdc)).toBe('Send USDC instead')
    // a token the wallet doesn't hold and the app doesn't know: no suggestion, no button
    const unknown = { address: randAddress(), decimals: 18, held: 0n, appKnows: false }
    const n = await refuseEthNotTaken(ctx, safe, amount, reverted, Promise.resolve({ ...contract, token: unknown })).catch((x) => x)
    expect(n).toBeInstanceOf(Refused)
    expect(n).not.toBeInstanceOf(TokenRefused)
    expect(n.message).toBe('That address is the contract of a token, not a wallet, and it doesn’t take ETH. Check the address you meant to send to.')
    // the endpoint or the balance, not the recipient: still refused, said as it is
    await expect(refuseEthNotTaken(ctx, safe, amount, 'HTTP request failed. Status: 429', Promise.resolve({ ...contract, token: tst }))).rejects.toThrow(TEXTS.ethRunFailed.endpoint)
    await expect(refuseEthNotTaken(ctx, safe, amount, 'insufficient funds for gas * price + value', Promise.resolve(contract))).rejects.toThrow(
      'A test run of this transfer failed: the balance isn’t enough for it.',
    )
  })

  it('goes on when the failure may be the Safe’s balance, the recipient has no code, the call didn’t fail, or the recipient check failed', async () => {
    const { ctx } = chain({}, { [lower(safe)]: amount - 1n })
    await refuseEthNotTaken(ctx, safe, amount, reverted, Promise.resolve(contract))
    const held = chain({}, { [lower(safe)]: amount }).ctx
    await refuseEthNotTaken(held, safe, amount, reverted, Promise.resolve({ code: false, contract: false }))
    await refuseEthNotTaken(held, safe, amount, null, Promise.resolve(contract))
    await refuseEthNotTaken(held, safe, amount, reverted, Promise.reject(new Error('the endpoint is away')))
    // the balance can't be read: nothing refused
    const away = chain({}).ctx
    away.client.getBalance = (async () => {
      throw new Error('away')
    }) as any
    await refuseEthNotTaken(away, safe, amount, reverted, Promise.resolve(contract))
  })
})

describe('why a call failed, as the screens say it (chainErrorReason)', () => {
  it('a revert, a balance, the endpoint, anything else; from an error or its text', () => {
    expect(chainErrorReason('Execution reverted for an unknown reason.')).toBe('reverted')
    expect(chainErrorReason('Execution reverted with reason: ERC20: transfer amount exceeds balance.')).toBe('reverted')
    expect(chainErrorReason(new Error('The contract function "transfer" reverted.'))).toBe('reverted')
    expect(chainErrorReason('The total cost (gas * gas fee + value) of executing this transaction exceeds the balance of the account.')).toBe('funds')
    expect(chainErrorReason('insufficient funds for gas * price + value')).toBe('funds')
    expect(chainErrorReason('HTTP request failed.')).toBe('endpoint')
    expect(chainErrorReason({ shortMessage: 'Request failed', cause: { name: 'TimeoutError', message: 'took too long' } })).toBe('endpoint')
    // the endpoint's refusals, as rpc-errors.ts reads them
    expect(chainErrorReason('Please specify an address in your request or, to remove restrictions, order a dedicated full node here: https://www.allnodes.com')).toBe('endpoint')
    expect(chainErrorReason('HTTP request failed. Status: 429')).toBe('endpoint')
    expect(chainErrorReason('HTTP request failed. Status: 503')).toBe('endpoint')
    expect(chainErrorReason(new HttpRequestError({ url: 'https://rpc.example', status: 502 }))).toBe('endpoint')
    // a revert reason is the contract's words, even when they read like an endpoint's
    expect(chainErrorReason('Execution reverted with reason: too many requests.')).toBe('reverted')
    expect(chainErrorReason('Something odd happened.')).toBe('other')
    for (const r of ['reverted', 'funds', 'endpoint', 'other'] as const) expect(CHAIN_TEXTS[r]).not.toMatch(/https?:/)
  })
})
