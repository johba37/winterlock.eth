// The transactions of a browser whose key is in a slot of an AdminOwner (AdminOwner.sol), as
// flows.ts does them for a combined owner's device: the same checks before a one-time signature,
// the key log first, the owner contract's check, the queues for proposals and confirmations (the
// relayer's first, then Safe's Transaction Service: queues.ts). What differs:
//   - the key tree is the slot's for the Safe, under the slot's setting (TreeRecord's device and
//     generation), and the signature is AdminOwner's form;
//   - this browser has no gas account. A transaction's refund goes to the relayer (relayer.ts),
//     whose quote fixes it before anyone signs; once enough owners have, the relayer sends it.
//   - it signs nothing on a chain that hasn't applied every admin operation this browser knows of,
//     or where its slot no longer holds this browser's key;
//   - a 1-of-1 Safe's transaction goes to the relayer at once (adminSendTx), with no proposal at
//     Safe's service; the member's own Safe (lib/solo.ts) may not exist yet, and its first setup
//     creates it (createSolo);
//   - a 1-of-1 Safe's message (a dapp's, lib/dapp-ext.ts) is signed by the slot's key and checked
//     with the Safe itself (EIP-1271) before it is given out (adminSignMessage).

import { type Address, encodeFunctionData, getAddress, hexToBytes, isAddressEqual, parseAbi, zeroAddress } from 'viem'
import { readAdminTree, readOwner } from './admin-chain'
import { type Ctx, type SafeState, ctxFor, isValidSignature, safeState } from './chain'
import { type AdminDeviceRecord, type Hex, type TreeRecord, ops, putSetting, setting, treesFor, txDeviceOf } from './db'
import {
  type Env,
  type Proposed,
  type Rejected,
  type Step,
  type Transfer,
  checkMultiSend,
  collect,
  isOwnerOf,
  keptCheck,
  listingHash,
  nextNonce,
  queuedCancel,
  refusePaymentToOwner,
  safeTxHash,
} from './flows'
import { phoneSign, requireCompanion } from './companion'
import { Refused, recordStatelessThen, recordThenSign } from './keylog'
import { type Quote, type RelayedView, type RelayerTerms, type SafeTxJson, askQuote, chainOffer, handIn, relayedStatus, relayerTerms, relayerUrl } from './relayer'
import { amountAttrs } from './amounts'
import { ERC20_ABI, SAFE_ABI, type SafeTx, batchCalls, contractSignature, encodeForCore, fmtFee, fromService, mostPaid, pack, parseSignature, signatureDevice } from './safe'
import { postConfirmation, postProposal, type Queues, queuesFor, roomAt, transaction, withData } from './queues'
import { chainById } from './chains'
import { askToJoin, setupUnderWay, untilJoined } from './admin-join'
import { factoryProblem, isSoloSafe } from './solo'
import { sources, staleLogCheck } from './stale'
import { refuseTakeover } from './takeover'

/** The sentences this file changes (#69, #81), in one place for the wording read. */
const TEXTS = {
  notRelayable:
    'This transaction pays the relayer nothing (its refund goes elsewhere, or there is none), so the relayer won’t send it. It can be executed from any account that holds ETH.',
  /** a message's signature, checked before it is given out (data-testid="progress"); `it`: "Your
   * wallet" for the member's own Safe, else "This Safe" */
  checksSignature: (it: string) => `${it} checks the signature (EIP-1271)`,
  /** it doesn't accept it (data-testid="error") */
  refusesSignature: (it: string) => `${it} doesn’t accept the signature (isValidSignature): not giving it out.`,
}

// --- this browser's key on a chain ---

/** Why this browser signs nothing on the chain now, or null. Read at `block` if given. */
export async function chainProblem(env: Env, dev: AdminDeviceRecord, ctx: Ctx, block?: bigint): Promise<string | null> {
  return (await chainCheck(env, dev, ctx, block)).problem
}

/** The problem, and whether it is only that the chain lacks admin operations this browser holds
 * signed (a setup through the relayer sends them: joining a Safe there resolves it). */
async function chainCheck(env: Env, dev: AdminDeviceRecord, ctx: Ctx, block?: bigint): Promise<{ problem: string | null; behind: boolean }> {
  const st = await readOwner(ctx, env.core, getAddress(dev.owner), block)
  const name = ctx.chain.name
  if (!st.exists) return { problem: `Your owner isn’t on ${name} yet: join a Safe there first.`, behind: true }
  const known = Math.max(dev.setting, ...(await ops(env.db, dev.owner)).filter((o) => o.call).map((o) => o.number))
  if (st.counter < known)
    return {
      problem: `${name} has applied ${st.counter} of the ${known} admin operations this browser knows. It signs nothing on ${name} until the chain has applied all of them: one of them may take a key out.`,
      behind: true,
    }
  const slot = st.slots[dev.slot]
  if (!slot || slot.setting !== dev.setting || slot.key.key.toLowerCase() !== dev.publicKey.toLowerCase())
    return { problem: `Slot ${dev.slot} of your owner no longer holds this browser’s key on ${name}: an admin operation took it out. This browser signs nothing more there.`, behind: false }
  return { problem: null, behind: false }
}

/** The key log's tree that the owner holds for this browser's slot and the Safe, if it counts. */
export async function adminTree(env: Env, dev: AdminDeviceRecord, ctx: Ctx, safe: Address, block?: bigint): Promise<TreeRecord | null> {
  const onchain = await readAdminTree(ctx, env.core, getAddress(dev.owner), safe, dev.slot, block)
  if (!onchain || onchain.setting !== dev.setting) return null
  const mine = (await treesFor(env.db, ctx.chain.id, safe)).filter((t) => t.device === dev.slot && t.generation === dev.setting && isAddressEqual(t.owner, dev.owner))
  return mine.find((t) => t.start === onchain.start && t.root.toLowerCase().startsWith(onchain.root.toLowerCase())) ?? null
}

export interface AdminSafeView {
  state: SafeState
  isOwner: boolean
  /** why this browser can't sign on this chain, if it can't */
  problem: string | null
  /** the problem is only admin operations the chain hasn't applied: joining the Safe sends them */
  behind?: boolean
  tree: TreeRecord | null
  /** the nonces the tree has left from the Safe's nonce on, and how many it covers */
  left: number
  capacity: number
  /** the member's own Safe, not deployed on this chain yet: its first transfer creates it */
  toCreate?: boolean
  /** the Safe's ETH, in wei */
  balance: bigint
}

/** Where this browser stands with a Safe, read at one block. */
export async function adminSafeView(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address): Promise<AdminSafeView> {
  const ctx = await ctxFor(env.db, chainId)
  const block = await ctx.client.getBlockNumber({ cacheTime: 0 })
  const balance = await ctx.client.getBalance({ address: safe, blockNumber: block })
  const code = await ctx.client.getCode({ address: safe, blockNumber: block })
  if ((!code || code === '0x') && isSoloSafe(safe, getAddress(dev.owner))) {
    // its parameters are known: one owner, this member's, threshold 1
    const state = { nonce: 0, threshold: 1, owners: [getAddress(dev.owner)], version: '1.4.1' }
    return { state, isOwner: true, problem: await factoryProblem(ctx), tree: null, left: 0, capacity: 0, toCreate: true, balance }
  }
  const state = await safeState(ctx, safe, block)
  const isOwner = isOwnerOf(state.owners, dev.owner)
  const { problem, behind } = isOwner ? await chainCheck(env, dev, ctx, block) : { problem: null, behind: false }
  const tree = isOwner && !problem ? await adminTree(env, dev, ctx, safe, block) : null
  const capacity = tree ? 2 ** (tree.height - 1) : 0
  const left = tree ? Math.max(0, Math.min(capacity, tree.start + capacity - state.nonce)) : 0
  return { state, isOwner, problem, behind, tree, left, capacity, balance }
}

// --- before a one-time signature ---

interface Prepared {
  ctx: Ctx
  state: SafeState
  hash: Hex
  tree: TreeRecord
  queues: Queues
}

/** The checks before a one-time signature (flows.ts's prepare), with this browser's key and tree on
 * the chain in place of a device's, then the stale-log check. */
async function adminPrepare(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, tx: SafeTx, step: Step, expect?: Hex): Promise<Prepared> {
  const where = txDeviceOf(dev)
  if (where !== 'browser') requireCompanion(dev)
  const ctx = await ctxFor(env.db, chainId)
  step('Checking the Safe and this browser’s key')
  const block = await ctx.client.getBlockNumber({ cacheTime: 0 })
  const state = await safeState(ctx, safe, block)
  if (!isOwnerOf(state.owners, dev.owner)) throw new Refused(`Your owner ${dev.owner} isn’t an owner of this Safe.`)
  if (tx.nonce < BigInt(state.nonce)) throw new Refused(`Nonce ${tx.nonce} is used already (the Safe is at nonce ${state.nonce}).`)
  const hash = await safeTxHash(env.core, chainId, safe, tx)
  if (expect && hash.toLowerCase() !== expect.toLowerCase()) throw new Refused(`The fields hash to ${hash}, not ${expect}: refusing.`)
  const onchain = await ctx.client.readContract({
    address: safe,
    abi: SAFE_ABI,
    functionName: 'getTransactionHash',
    args: [tx.to, tx.value, tx.data, tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, tx.nonce],
    blockNumber: block,
  })
  if (onchain.toLowerCase() !== hash.toLowerCase()) throw new Refused(`The Safe computes ${onchain} for these fields, not ${hash}: refusing.`)
  await refusePaymentToOwner(env, ctx, safe, tx, getAddress(dev.owner))
  if (batchCalls(tx)) {
    step('Checking MultiSendCallOnly’s code')
    await checkMultiSend(ctx)
  }
  const problem = await chainProblem(env, dev, ctx, block)
  if (problem) throw new Refused(problem)
  const tree = await adminTree(env, dev, ctx, safe, block)
  if (!tree) throw new Refused('This browser has no key tree for this Safe on this chain: join the Safe first.')
  const cap = 2 ** (tree.height - 1)
  if (tx.nonce < BigInt(tree.start) || tx.nonce >= BigInt(tree.start + cap)) {
    throw new Refused(`Nonce ${tx.nonce} is outside this browser’s key tree for the Safe (nonces ${tree.start} to ${tree.start + cap - 1}).`)
  }
  step('Checking for signatures this browser doesn’t know (the stale-log check)')
  const queues = await queuesFor(env.db, chainId)
  await staleLogCheck(env.db, env.core, tree, sources(ctx, env.db, queues, tree, safe, block, state.nonce))
  return { ctx, state, hash, tree, queues }
}

/** Signs a prepared transaction with a one-time key of the tree, recorded first. */
async function adminSign(env: Env, dev: AdminDeviceRecord, p: Prepared, tx: SafeTx, step: Step): Promise<{ data: Uint8Array; slot: number; signature: Hex }> {
  const phone = txDeviceOf(dev) !== 'browser'
  step(phone ? 'Waiting for the offline phone’s signature' : 'Recording the one-time key’s use, then signing')
  const s = phone
    ? await phoneSign(env, dev, p.tree, encodeForCore(tx), Number(tx.nonce), p.hash)
    : await recordThenSign(env.db, env.core, dev, p.tree, encodeForCore(tx), Number(tx.nonce), p.hash)
  step('Your owner contract checks the signature')
  if (!(await isValidSignature(p.ctx, getAddress(dev.owner), p.hash, s.data))) throw new Error('Your owner contract refuses the signature (isValidSignature): not sending it.')
  return { ...s, signature: contractSignature(getAddress(dev.owner), s.data) }
}

// --- the relayer's refund ---

async function relayerOf(env: Env): Promise<{ url: string; terms: RelayerTerms }> {
  const url = await relayerUrl(env.db)
  return { url, terms: await relayerTerms(url) }
}

export const toJson = (t: SafeTx): SafeTxJson => ({
  to: t.to,
  value: t.value.toString(),
  data: t.data,
  operation: t.operation,
  safeTxGas: t.safeTxGas.toString(),
  baseGas: t.baseGas.toString(),
  gasPrice: t.gasPrice.toString(),
  gasToken: t.gasToken,
  refundReceiver: t.refundReceiver,
  nonce: t.nonce.toString(),
})

/** The most a SafeTx's refund pays (lib/safe.ts). */
export { mostPaid }

/** Whether a SafeTx pays the relayer at `feeAccount`. */
export const paysRelayer = (t: SafeTx, feeAccount: Address): boolean => t.gasPrice > 0n && isAddressEqual(t.refundReceiver, feeAccount)

export interface Quoted {
  tx: SafeTx
  quote: Quote
  /** the most the Safe pays the relayer, as text: "0.62 USDC", three significant digits, rounded up */
  most: string
  /** the same, exactly, for the element that shows `most`: its title and data-value (lib/amounts.ts) */
  mostAttrs: { title: string; 'data-value': string }
  /** the part of it that pays back this Safe's setups, as text, if any */
  debt?: string
}

/**
 * The relayer's refund fields for a call at `nonce`, checked here: the quote must keep the call as
 * asked, pay the relayer's own fee account, and hash as its fields do; what it can cost is computed
 * here from the fields, not taken from the quote's text.
 */
export async function adminQuote(env: Env, chainId: number, safe: Address, call: { to: Address; value: bigint; data: Hex; operation: 0 | 1 }, nonce: number): Promise<Quoted> {
  const { url, terms } = await relayerOf(env)
  if (!terms.chains.some((c) => c.chainId === chainId)) throw new Refused(`The relayer at ${url} doesn’t serve ${chainById(chainId).name}.`)
  // a quote now would leave out the setup's gas, and the relayer would refuse the signed transaction
  if (await setupUnderWay(env, chainId, safe)) throw new Refused('The relayer is still setting up your owner on this Safe. Ask again once its setup is included: the quote then counts it.')
  const quote = await askQuote(url, { chainId, safe, to: call.to, value: call.value.toString(), data: call.data, operation: call.operation, nonce: String(nonce) })
  const tx = fromService(quote.safeTx)
  if (!isAddressEqual(tx.to, call.to) || tx.value !== call.value || tx.data.toLowerCase() !== call.data.toLowerCase() || tx.operation !== call.operation || tx.nonce !== BigInt(nonce))
    throw new Refused('The relayer’s quote changes the transaction itself: refusing it.')
  if (!paysRelayer(tx, terms.feeAccount)) throw new Refused('The relayer’s quote pays its refund elsewhere than to its fee account: refusing it.')
  const token = quote.currency === 'ETH' ? zeroAddress : quote.token
  if (!token || !isAddressEqual(tx.gasToken, token)) throw new Refused(`The relayer’s quote pays in another token than ${quote.currency}: refusing it.`)
  const hash = await safeTxHash(env.core, chainId, safe, tx)
  if (hash.toLowerCase() !== quote.safeTxHash.toLowerCase()) throw new Refused('The relayer’s SafeTx hash isn’t the one its fields give: refusing it.')
  // at most: rounded up (lib/amounts.ts)
  const most = `${fmtFee(mostPaid(tx), quote.decimals)} ${quote.currency}`
  const debt = BigInt(quote.debt) > 0n ? `${fmtFee(BigInt(quote.debt), 18)} ETH of gas` : undefined
  return { tx, quote, most, mostAttrs: amountAttrs(mostPaid(tx), quote.decimals, quote.currency), debt }
}

/** A transfer's call. */
export function transferCall(t: Transfer): { to: Address; value: bigint; data: Hex; operation: 0 } {
  return t.token
    ? { to: t.token, value: 0n, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [t.to, t.amount] }), operation: 0 }
    : { to: t.to, value: t.amount, data: '0x', operation: 0 }
}

/** A call (a dapp's, say) at the Safe's next free nonce, with the relayer's refund. */
export async function quoteCall(env: Env, chainId: number, safe: Address, call: { to: Address; value: bigint; data: Hex }): Promise<Quoted> {
  const ctx = await ctxFor(env.db, chainId)
  const st = await safeState(ctx, safe)
  return adminQuote(env, chainId, safe, { ...call, operation: 0 }, await nextNonce(env, chainId, safe, st.nonce))
}

/** A transfer at the Safe's next free nonce, with the relayer's refund. */
export function quoteTransfer(env: Env, chainId: number, safe: Address, t: Transfer): Promise<Quoted> {
  return quoteCall(env, chainId, safe, transferCall(t))
}

/** The member's own Safe, not on the chain yet: the relayer creates it with the setup that puts
 * this browser's key tree on it, followed until that setup is included and counted. */
export async function createSolo(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, step: Step, signal?: AbortSignal): Promise<void> {
  const ctx = await ctxFor(env.db, chainId)
  await askToJoin(env, dev, ctx, safe, step)
  const st = await untilJoined(env, dev, ctx, safe, step, signal)
  if (st.kind === 'setup' && st.setup.status === 'refused') throw new Error(`The relayer didn’t create it: ${st.setup.reason ?? 'no reason given'}.`)
  if (st.kind !== 'joined') throw new Error('The relayer’s setup isn’t on the chain yet. Try again in a minute: it is asked for once.')
}

// --- propose, confirm, reject ---

/** Propose a quoted transaction, signed by this browser: recorded in the relayer's queue, then
 * proposed at Safe's service too. */
export async function adminProposeTx(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, tx: SafeTx, step: Step): Promise<Proposed> {
  const p = await adminPrepare(env, dev, chainId, safe, tx, step)
  // a proposal the relayer's queue can't take would use the nonce's key for nothing
  await roomAt(p.queues, safe, tx, p.hash, getAddress(dev.owner))
  const s = await adminSign(env, dev, p, tx, step)
  const { mirror } = await postProposal(p.queues, safe, tx, p.hash, getAddress(dev.owner), s.signature, step)
  const note = mirror ?? (await keptCheck(env, dev, chainId, safe, p.hash, s.signature))
  return { hash: p.hash, nonce: Number(tx.nonce), slot: s.slot, note }
}

/** Confirm a proposal from either queue with this browser's next one-time key for its nonce:
 * recorded in the relayer's queue, then sent to Safe's service too. */
export async function adminConfirm(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, hash: Hex, step: Step): Promise<{ note?: string; slot?: number }> {
  const ctx = await ctxFor(env.db, chainId)
  step('Fetching the proposal')
  const rec = withData((await transaction(await queuesFor(env.db, chainId), hash, listingHash(env.core, chainId, safe))).value)
  if (getAddress(rec.safe) !== getAddress(safe)) throw new Refused('That proposal is for another Safe.')
  const tx = fromService(rec)
  const owner = getAddress(dev.owner)
  // the Safe counts an owner once: a confirmation of this owner that counts is enough. The owner
  // is the one the signature names, not the queue's label: a label could make this browser skip
  // a confirmation the Safe wouldn't count as this owner's
  for (const c of rec.confirmations ?? []) {
    if (!c.signature) continue
    let p
    try {
      p = parseSignature(c.signature)
    } catch {
      continue
    }
    if (p.contract && p.owner && isAddressEqual(p.owner, owner) && (await isValidSignature(ctx, owner, hash, p.data))) {
      const d = signatureDevice(p.data)
      return { note: d === dev.slot ? 'You already confirmed it from this browser.' : `Your owner already confirmed it with the key in slot ${d}: the Safe counts each owner once.` }
    }
  }
  // a transaction from the queue may be built elsewhere: what could take the Safe over is refused
  step('Checking what the transaction can change in the Safe')
  await refuseTakeover(ctx, safe, tx, 'queue', async () => (await relayerOf(env)).terms)
  const p = await adminPrepare(env, dev, chainId, safe, tx, step, hash)
  // a transaction the relayer's queue doesn't hold (proposed at Safe's service only) becomes a
  // proposal there in this owner's name (postConfirmation): one the queue couldn't take would leave
  // the key used for nothing. A transaction it holds passes: a confirmation always has room.
  await roomAt(p.queues, safe, tx, hash, owner)
  const s = await adminSign(env, dev, p, tx, step)
  const { mirror } = await postConfirmation(p.queues, safe, tx, hash, owner, s.signature, step)
  const note = mirror ?? (await keptCheck(env, dev, chainId, safe, hash, s.signature))
  return { note, slot: s.slot }
}

/** Whether this browser would sign a queued cancel as it is listed, its refund included
 * (takeover.ts's rule for the queue): the relayer's terms read once, and only for a cancel that pays
 * a refund. A cancel it would refuse is left in the queue; adminReject then proposes the member's
 * own, rather than stopping at that refusal. */
export function cancelSignable(ctx: Ctx, safe: Address, terms: () => Promise<RelayerTerms>): (tx: SafeTx) => Promise<boolean> {
  let got: Promise<RelayerTerms> | undefined
  const once = () => (got ??= terms())
  return async (tx) => {
    try {
      await refuseTakeover(ctx, safe, tx, 'queue', once)
      return true
    } catch (e) {
      if (e instanceof Refused) return false
      throw e
    }
  }
}

/**
 * Rejects the transactions at `nonce` with a cancel there (as flows.ts's reject does): another
 * owner's cancel that a queue holds is confirmed, if this browser would sign its refund; otherwise
 * a cancel that pays the relayer is proposed.
 */
export async function adminReject(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, nonce: number, step: Step): Promise<Rejected> {
  const ctx = await ctxFor(env.db, chainId)
  const existing = await queuedCancel(env, chainId, safe, nonce, cancelSignable(ctx, safe, async () => (await relayerOf(env)).terms))
  if (existing) {
    const r = await adminConfirm(env, dev, chainId, safe, existing, step)
    return { hash: existing, nonce, slot: r.slot ?? 0, note: r.note, confirmed: true }
  }
  step('Asking the relayer for its refund of the cancel')
  const q = await adminQuote(env, chainId, safe, { to: getAddress(safe), value: 0n, data: '0x', operation: 0 }, nonce)
  const p = await adminProposeTx(env, dev, chainId, safe, q.tx, step)
  return { ...p, refund: `It pays the relayer at most ${q.most} if it is executed.`, confirmed: false }
}

// --- through the relayer ---

/** The relayer's view of a transaction it was handed, if it was. */
export async function relayed(env: Env, hash: Hex): Promise<RelayedView | null> {
  try {
    return await relayedStatus(await relayerUrl(env.db), hash)
  } catch {
    return null
  }
}

/**
 * Hands a confirmed transaction to the relayer: the signatures that count, each owner once, then
 * follows it until it is included or refused, or waits for an earlier nonce.
 */
export async function adminRelay(env: Env, chainId: number, safe: Address, hash: Hex, step: Step, signal?: AbortSignal): Promise<RelayedView> {
  step('Fetching the proposal and its confirmations')
  const rec = withData((await transaction(await queuesFor(env.db, chainId), hash, listingHash(env.core, chainId, safe))).value)
  const tx = fromService(rec)
  if ((await safeTxHash(env.core, chainId, safe, tx)).toLowerCase() !== hash.toLowerCase()) throw new Refused('The proposal’s fields don’t hash to its SafeTx hash: refusing.')
  const { url, terms } = await relayerOf(env)
  if (!paysRelayer(tx, terms.feeAccount))
    throw new Refused(TEXTS.notRelayable)
  step('Checking each signature with its owner contract')
  const c = await collect(env, chainId, safe, hash, rec)
  if (c.sigs.length < c.threshold) throw new Error(`${c.sigs.length} valid signature${c.sigs.length === 1 ? '' : 's'} of ${c.threshold} needed.`)
  const blob = pack(c.sigs.sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1)).slice(0, c.threshold))
  step('Handing it to the relayer')
  return follow(url, await handIn(url, { chainId, safe: getAddress(safe), safeTx: toJson(tx), signatures: blob }), c.nonce, step, signal)
}

/** Follows a transaction the relayer has for up to five minutes; one at a later nonce than `nonce`
 * waits for the earlier ones. */
async function follow(url: string, v: RelayedView, nonce: number, step: Step, signal?: AbortSignal): Promise<RelayedView> {
  for (let i = 0; i < 100 && (v.status === 'sent' || (v.status === 'waiting' && Number(v.nonce) <= nonce)); i++) {
    if (signal?.aborted) break
    step(v.status === 'sent' ? `The relayer sent it${v.txHash ? ` (${v.txHash.slice(0, 10)}…)` : ''}: waiting for a block` : 'The relayer is sending it')
    await new Promise((ok) => setTimeout(ok, 3000))
    v = await relayedStatus(url, v.id)
  }
  return v
}

// --- a 1-of-1 Safe: signed and handed to the relayer at once ---

/** A transaction this browser signed for a 1-of-1 Safe, kept before the relayer sees it: if the
 * hand-in fails, it is handed in again as it is, never signed again. */
interface Direct {
  chainId: number
  safe: Address
  safeTx: SafeTxJson
  signatures: Hex
}
const directKey = (hash: Hex) => `direct:${hash.toLowerCase()}`

export interface Sent {
  hash: Hex
  nonce: number
  slot: number
  /** the relayer's view, or why the hand-in failed: the signed transaction is kept either way */
  relay: RelayedView | null
  handInError?: string
}

/** Signs a quoted transaction of a 1-of-1 Safe and hands it to the relayer, then follows it. */
export async function adminSendTx(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, tx: SafeTx, step: Step, signal?: AbortSignal): Promise<Sent> {
  const p = await adminPrepare(env, dev, chainId, safe, tx, step)
  if (p.state.threshold !== 1) throw new Refused(`This Safe needs ${p.state.threshold} owners’ signatures: propose it, and the other owners confirm it.`)
  const { terms } = await relayerOf(env)
  if (!paysRelayer(tx, terms.feeAccount)) throw new Refused('This transaction pays the relayer nothing: it wouldn’t send it.')
  const s = await adminSign(env, dev, p, tx, step)
  const d: Direct = { chainId, safe: getAddress(safe), safeTx: toJson(tx), signatures: pack([{ owner: getAddress(dev.owner), data: s.data, contract: true }]) }
  await putSetting(env.db, directKey(p.hash), d)
  const sent = { hash: p.hash, nonce: Number(tx.nonce), slot: s.slot }
  try {
    return { ...sent, relay: await handInDirect(env, p.hash, step, signal) }
  } catch (e) {
    return { ...sent, relay: null, handInError: e instanceof Error ? e.message : String(e) }
  }
}

/** Hands a kept 1-of-1 transaction to the relayer (again), then follows it. */
export async function handInDirect(env: Env, hash: Hex, step: Step, signal?: AbortSignal): Promise<RelayedView> {
  const d = await setting<Direct | null>(env.db, directKey(hash))
  if (!d) throw new Error('This browser keeps no such signed transaction.')
  step('Handing it to the relayer')
  const url = await relayerUrl(env.db)
  return follow(url, await handIn(url, d), Number(d.safeTx.nonce), step, signal)
}

// --- a 1-of-1 Safe's message ---

const SAFE_1271 = parseAbi(['function isValidSignature(bytes32 _dataHash, bytes _signature) view returns (bytes4)'])
const MAGIC_1271 = '0x1626ba7e'

/** Whether the Safe takes `signature` for `hash`, as an app asks it (EIP-1271's isValidSignature,
 * answered by the Safe's fallback handler). */
export async function safeAccepts(ctx: Ctx, safe: Address, hash: Hex, signature: Hex): Promise<boolean> {
  try {
    const r = await ctx.client.readContract({ address: safe, abi: SAFE_1271, functionName: 'isValidSignature', args: [hash, signature] })
    return r.toLowerCase() === MAGIC_1271
  } catch {
    return false
  }
}

/**
 * The Safe's signature of `hash`, an app's bytes32 for EIP-1271 (a message's EIP-191 hash, or typed
 * data's EIP-712 hash): a SafeMessage signed by this browser's key in its slot (AdminOwner's message
 * type). Only for a 1-of-1 Safe on the chain, whose owner has applied this browser's slot. The
 * stateless key's signature counts against its budget, so it is recorded first (`what`: what it
 * was for, in the record); the Safe itself must accept it before it is given out.
 */
export async function adminSignMessage(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, hash: Hex, what: string, step: Step): Promise<Hex> {
  const { seed, keptLeaves } = dev
  if (txDeviceOf(dev) !== 'browser') throw new Refused('The offline companion does not sign site messages.')
  if (!seed || !keptLeaves) throw new Refused('This browser has no signing key.')
  const ctx = await ctxFor(env.db, chainId)
  const name = chainById(chainId).name
  step('Checking the Safe and this browser’s key')
  const block = await ctx.client.getBlockNumber({ cacheTime: 0 })
  const code = await ctx.client.getCode({ address: safe, blockNumber: block })
  if (!code || code === '0x') {
    if (!isSoloSafe(safe, getAddress(dev.owner))) throw new Refused(`There is no Safe at ${safe} on ${name}.`)
    // where the relayer's setups are free, the wallet's screen creates it now; elsewhere a first transaction does
    const free = await chainOffer(env.db, chainId).then(
      (o) => o.freeSetups,
      () => false,
    )
    throw new Refused(
      `Your Winterlock Wallet isn’t on ${name} yet, and a message signature needs its code there (EIP-1271). ${free ? 'Create it first on its screen, for free.' : 'Send a first transaction: it creates it.'}`,
    )
  }
  const state = await safeState(ctx, safe, block)
  if (!isOwnerOf(state.owners, dev.owner)) throw new Refused(`Your owner ${dev.owner} isn’t an owner of this Safe.`)
  if (state.threshold !== 1) throw new Refused(`This Safe needs ${state.threshold} owners’ signatures for a message: Winterlock signs messages for 1-of-1 Safes only, for now.`)
  const problem = await chainProblem(env, dev, ctx, block)
  if (problem) throw new Refused(problem)
  step('Recording the signature, then signing')
  const at = { chain: chainId, owner: hexToBytes(dev.owner), safe: hexToBytes(safe), slot: dev.slot, setting: dev.setting, message: hexToBytes(hash) }
  const digest = await env.core.call<Uint8Array>('adminMessageDigest', at)
  const data = await recordStatelessThen(
    env.db,
    env.core,
    dev,
    digest,
    { kind: 'message', chain: chainId, detail: `${getAddress(safe)} slot ${dev.slot} setting ${dev.setting} ${what} ${hash}` },
    (records) => env.core.call<Uint8Array>('adminSignMessage', { seed: hexToBytes(seed), keptLeaves: hexToBytes(keptLeaves), publicKey: hexToBytes(dev.publicKey), ...at, records }),
  )
  const signature = pack([{ owner: getAddress(dev.owner), data, contract: true }])
  const it = isSoloSafe(safe, getAddress(dev.owner)) ? 'Your wallet' : 'This Safe'
  step(TEXTS.checksSignature(it))
  if (!(await safeAccepts(ctx, safe, hash, signature))) throw new Error(TEXTS.refusesSignature(it))
  return signature
}
