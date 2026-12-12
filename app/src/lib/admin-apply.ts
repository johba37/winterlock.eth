// An owner's admin operations sent at once through the relayer (relayer/src/apply-ops.ts, #39).
// Without it an operation reaches a chain only with the owner's next setup there; an emptied or
// replaced slot stops its key only once each chain has applied the operation. The relayer pays the
// gas, and the owner's next transaction through it, in any of its Safes, pays it back.

import { type Address, getAddress } from 'viem'
import { ownerOf } from './admin'
import { type Outcome, type OwnerState, basisBelow, outcome, readOwner, unchangedText, walkFrom, withRelayerOps } from './admin-chain'
import { ctxFor, ownerCodeOf, short } from './chain'
import { type ChainConfig, enabledChains } from './chains'
import { type Basis, type Hex, type KeyRef, type OpRecord, dropAnswer, markCarried, ops, putOp } from './db'
import type { Core } from './keylog'
import { RelayerError, type SetupView, askApply, handInOps, relayerOps, relayerUrl, setupStatus } from './relayer'

interface Env {
  db: IDBDatabase
  core: Core
}

/** Where one chain stands with the operations up to a number. */
export type ApplyState =
  /** the owner isn't on this chain: its first setup there applies every operation */
  | { kind: 'not-created' }
  /** the chain has applied them */
  | { kind: 'applied'; state: OwnerState }
  /** the chain has applied them, and the caller's operation, a slot's, changed nothing there: its
   * slot held something else than it expects (`outcome`) */
  | { kind: 'unchanged'; state: OwnerState; reason: string }
  /** the relayer is sending them */
  | { kind: 'sending'; setup: SetupView }
  /** another setup of the owner is on its way there, or the relayer has had too many requests:
   * asked again after `pauseMs` */
  | { kind: 'busy'; reason: string; pauseMs: number }
  | { kind: 'refused'; reason: string }
  /** another operation took the number on this chain, or at the relayer: this one is never used.
   * `unsure`: the chain alone shows only that the number is used up and this one didn't do this */
  | { kind: 'other'; reason: string; unsure?: true }
  /** this browser's operation `number` can't apply as it was planned (`Stopped`): nothing past it
   * is sent */
  | { kind: 'stopped'; number: number; carried: boolean; reason: string }
  | { kind: 'error'; reason: string }

const PAUSE_MS = 3000
/** before asking again while another setup of the owner is on its way, and after a 429 */
const BUSY_MS = 10_000
const OVER_MS = 30_000

/** Asks the relayer once, on one chain, for the owner's operations up to `upTo`. */
export async function askOn(env: Env, chain: ChainConfig, owner: Address, upTo: number): Promise<ApplyState> {
  try {
    const st = await readOwner(await ctxFor(env.db, chain.id), env.core, owner)
    if (!st.exists) return { kind: 'not-created' }
    if (st.counter >= upTo) return { kind: 'applied', state: st }
    return { kind: 'sending', setup: await askApply(await relayerUrl(env.db), { chainId: chain.id, owner }) }
  } catch (e) {
    if (e instanceof RelayerError && (e.status === 409 || e.status === 429)) return { kind: 'busy', reason: short(e), pauseMs: e.status === 409 ? BUSY_MS : OVER_MS }
    return { kind: e instanceof RelayerError ? 'refused' : 'error', reason: short(e) }
  }
}

/** At most this many operations in one hand-in (the relayer's MAX_OPS_PER_REQUEST). */
const OPS_PER_HAND_IN = 8

/** A hand-in stopped at or below the caller's operation: this browser's operation `number` can't
 * apply as it was planned, since the walk below it no longer gives the owner it was planned on
 * (`walkFrom`). Never carried: its answer is dropped (`dropAnswer`), and it is planned again.
 * Carried: it stays, and this browser hands in nothing past it. */
export class Stopped extends Error {
  constructor(
    readonly number: number,
    readonly carried: boolean,
  ) {
    super(
      carried
        ? `This browser handed operation ${number} to the relayer before, and it can no longer apply: your Winterlock signer below it isn’t the one it was planned on any more. This browser hands in nothing past it until another device of yours uses number ${number}. Or set Winterlock up in another browser profile, where it starts afresh.`
        : `Your Winterlock signer below operation ${number} changed after this browser planned it, so its answer is never used.`,
    )
  }
}

/** The caller's slot operation, by `chain` alone (the relayer's list unread): its number is used up
 * there, and it didn't do this, whether another operation took the number or this one changed
 * nothing (`outcome`, 'other' and `unsure`). Said as the relayer says another operation: a 409. */
export class UsedUp extends RelayerError {
  constructor(number: number, chain: string) {
    super(`Number ${number} of your Winterlock signer is used up on ${chain}, and operation ${number} didn’t do this there.`, 409)
  }
}

/** A record changed in another tab between reading the list and marking it carried. */
class Changed extends Error {}

/** What a request to the relayer for `chain` carries (a hand-in, or a setup's operations): the walk
 * from the chain's counter over the merged list (`walkFrom`, up to `upTo`, or `mine`'s number). Under
 * a number the relayer holds its operation is the one in the list, and this browser's other one there
 * is never sent. One of this browser's goes only while the walk below it gives the owner it was
 * planned on; at the first that doesn't the walk stops, and that record loses its answer unless it
 * was carried (`dropAnswer`). This browser's operations the request carries (`todo`) are marked
 * carried before it leaves (`markCarried`). It plans and signs nothing.
 * `mine`: the caller's operation. If another one took its number (`verdict`: at the relayer, or on
 * this chain once it has passed the number, whatever its counter says), it is never used: a
 * RelayerError 409, as the relayer says it. A stop at or below it: `Stopped`, thrown. A record another
 * tab changed meanwhile: the lists read again, once. */
export async function carryFor(env: Env, owner: Address, firstAdmin: KeyRef, chain: ChainConfig, opts: { upTo?: number; mine?: OpRecord } = {}): Promise<{ st: OwnerState; url: string; ops: OpRecord[]; todo: OpRecord[]; stopped?: Stopped }> {
  const url = await relayerUrl(env.db)
  const once = async () => {
    const st = await readOwner(await ctxFor(env.db, chain.id), env.core, owner)
    const local = await ops(env.db, owner)
    const remote = await relayerOps(url, owner).then(
      (r) => r.operations,
      () => null,
    )
    const list = remote ? withRelayerOps(local, owner, remote) : local
    const held = new Set((remote ?? []).map((r) => r.number))
    const mine = opts.mine
    const upTo = opts.upTo ?? mine?.number
    const v = mine ? outcome(remote, st, mine, firstAdmin) : undefined
    if (mine && v?.kind === 'other' && v.unsure) throw new UsedUp(mine.number, chain.name)
    if (mine && v?.kind === 'other') throw new RelayerError(`Operation ${mine.number} of your Winterlock signer is another operation ${held.has(mine.number) ? 'at the relayer' : `on ${chain.name}`}.`, 409)
    const w = walkFrom(st, firstAdmin, list, held, upTo)
    let stopped: Stopped | undefined
    if (w.stopped) {
      const what = await dropAnswer(env.db, w.stopped)
      if (what === 'changed') throw new Changed()
      stopped = new Stopped(w.stopped.number, what === 'carried')
      if (mine && v?.kind === 'open' && w.stopped.number <= mine.number) throw stopped
    }
    if (mine && v?.kind === 'open' && !w.ops.some((o) => o.number === mine.number))
      throw new Error(`Operation ${mine.number} can’t be sent: an operation below it is in neither this browser’s list nor the relayer’s.`)
    const todo = w.ops.filter((o) => !held.has(o.number))
    if (!(await markCarried(env.db, todo))) throw new Changed()
    return { st, url, ops: w.ops, todo, ...(stopped ? { stopped } : {}) }
  }
  try {
    return await once()
  } catch (e) {
    if (!(e instanceof Changed)) throw e
    return await once()
  }
}

/** Hands the relayer what `chain` lacks of the owner's walk (`carryFor`), in order, at most
 * OPS_PER_HAND_IN at a time. A 409 from the relayer (a list read before another browser's hand-in,
 * or one that couldn't be read): the lists read again, and one more try; what is still refused is
 * thrown. `stopped`: the walk stopped above the caller's operation, or with none. */
export async function handInUnsent(env: Env, owner: Address, firstAdmin: KeyRef, chain: ChainConfig, opts: { upTo?: number; mine?: OpRecord } = {}): Promise<{ stopped?: Stopped }> {
  const once = async () => {
    const c = await carryFor(env, owner, firstAdmin, chain, opts)
    for (let i = 0; i < c.todo.length; i += OPS_PER_HAND_IN)
      await handInOps(c.url, { chainId: chain.id, firstAdmin, ownerCode: await ownerCodeOf(env.core), operations: c.todo.slice(i, i + OPS_PER_HAND_IN).map((o) => ({ number: o.number, call: o.call! })) })
    return c.stopped ? { stopped: c.stopped } : {}
  }
  try {
    return await once()
  } catch (e) {
    if (!(e instanceof RelayerError && e.status === 409)) throw e
    return await once()
  }
}

/** `verdict` read afresh: the relayer's list, if it can be read, and `chain`'s state. */
export async function whoseNumber(env: Env, chain: ChainConfig, owner: Address, rec: OpRecord, firstAdmin: KeyRef): Promise<Outcome> {
  const remote = await relayerOps(await relayerUrl(env.db), owner).then(
    (r) => r.operations,
    () => null,
  )
  return outcome(remote, await readOwner(await ctxFor(env.db, chain.id), env.core, owner), rec, firstAdmin)
}

/** How an answer under a number this browser's own operation wanted came: the board or the phone
 * signed again one this browser asked for before and replaced (`earlierOps`), or the phone's answer
 * to a request this browser never made was read here and confirmed by the member (`effectOn`). */
export type Other = 'board' | 'phone' | 'scanned'

/** An answer under its number other than the one this browser's operation wanted (admin-sign.tsx):
 * kept answered, then handed to the relayer as any record (`carryFor`); one that empties a slot is
 * also sent on every chain where the owner is, as the member meant when they signed it. Another
 * operation the relayer holds under that number: this one is never used.
 *
 * One asked for before keeps the owner it was planned on (`earlierOps`), so asking the admin device
 * again doesn't pass the hand-in's check: if that owner is gone, it isn't handed in, and the device
 * signs no other operation under that number. A scanned one is kept with the owner the member
 * confirmed it on (`ownerBelow`), so a change below it since stops it the same way. */
export async function keepEarlier(env: Env, firstAdmin: KeyRef, rec: OpRecord, how: Other = 'board'): Promise<void> {
  await putOp(env.db, rec)
  const device = how === 'board' ? 'board' : 'phone'
  try {
    await handInUnsent(env, getAddress(rec.owner), firstAdmin, enabledChains()[0], { mine: rec })
  } catch (e) {
    if (e instanceof UsedUp) throw new Error(`${e.message} Start again.`)
    if (e instanceof RelayerError && e.status === 409) throw new Error(`Another browser of yours handed in another operation ${rec.number} first: the one the ${device} signed is never used. Start again.`)
    if (e instanceof Stopped)
      throw new Error(
        how === 'scanned'
          ? `Your Winterlock signer below number ${rec.number} changed after you confirmed what the phone’s answer does: it isn’t handed in. Read the answer again to see what it does to your Winterlock signer now.`
          : `The ${device} signed operation ${rec.number} when it was planned on your Winterlock signer as it was then, and your Winterlock signer below number ${rec.number} has changed since: it can’t apply, so it isn’t handed in. The ${device} signs no other operation under number ${rec.number}.`,
      )
    throw e
  }
  if (rec.op.kind === 'empty') await applyEverywhere(env, getAddress(rec.owner), rec.number).catch(() => {})
}

/** The owner below number `n` as it is now (`basisBelow`): what an answer this browser never asked
 * for is confirmed against, and kept with. Null: the walk doesn't reach n, or a chain has passed it. */
export async function ownerBelow(env: Env, owner: Address, firstAdmin: KeyRef, n: number): Promise<Basis | null> {
  const { states, list } = await ownerNow(env, owner)
  return basisBelow(states, firstAdmin, list, n)
}

/** Asks on every chain where the owner is, without following the transactions: a key replaced
 * while pairing. While another setup of the owner is on its way to a chain, it asks again there,
 * a few times, for about two minutes. */
export async function applyEverywhere(env: Env, owner: Address, upTo: number, signal?: AbortSignal): Promise<ApplyState[]> {
  return Promise.all(
    enabledChains().map(async (c) => {
      let s = await askOn(env, c, owner, upTo)
      for (let i = 0; i < 8 && s.kind === 'busy' && !signal?.aborted; i++) {
        await new Promise((ok) => setTimeout(ok, s.kind === 'busy' ? s.pauseMs : PAUSE_MS))
        s = await askOn(env, c, owner, upTo)
      }
      return s
    }),
  )
}

/** Asks on one chain and follows until the chain has applied the operations up to `upTo`, the
 * relayer refuses, or about five minutes pass. The relayer sends at most a few operations at a
 * time: a chain further behind is asked again; so is one where another setup of the owner was on
 * its way (a join just made, say). `onState` sees every state on the way. */
export async function applyOn(env: Env, chain: ChainConfig, owner: Address, firstAdmin: KeyRef, upTo: number, onState: (s: ApplyState) => void, signal?: AbortSignal, mine?: OpRecord): Promise<ApplyState> {
  const url = await relayerUrl(env.db)
  // what the relayer doesn't hold yet first: it sends only operations it holds
  let stopped: Stopped | undefined
  try {
    ;({ stopped } = await handInUnsent(env, owner, firstAdmin, chain, { upTo, mine }))
  } catch (e) {
    const s: ApplyState =
      e instanceof Stopped
        ? { kind: 'stopped', number: e.number, carried: e.carried, reason: e.message }
        : e instanceof UsedUp
          ? { kind: 'other', unsure: true, reason: e.message }
          : e instanceof RelayerError && e.status === 409
          ? { kind: 'other', reason: short(e) }
          : { kind: e instanceof RelayerError ? 'refused' : 'error', reason: short(e) }
    onState(s)
    return s
  }
  // the walk stopped at one of this browser's operations: what lies below it is sent, then the stop
  // is said
  const stop = (s: ApplyState): ApplyState => (stopped && s.kind !== 'error' && s.kind !== 'refused' ? { kind: 'stopped', number: stopped.number, carried: stopped.carried, reason: stopped.message } : s)
  if (stopped) upTo = stopped.number - 1
  let s = await askOn(env, chain, owner, upTo)
  for (let i = 0; i < 100 && (s.kind === 'sending' || s.kind === 'busy') && !signal?.aborted; i++) {
    onState(s)
    await new Promise((ok) => setTimeout(ok, s.kind === 'busy' ? s.pauseMs : PAUSE_MS))
    if (s.kind === 'busy') {
      s = await askOn(env, chain, owner, upTo)
      continue
    }
    try {
      const setup = await setupStatus(url, s.setup.id)
      if (setup.status === 'refused') s = { kind: 'refused', reason: setup.reason ?? 'no reason given' }
      else if (setup.status !== 'included') s = { kind: 'sending', setup }
      else {
        const st = await readOwner(await ctxFor(env.db, chain.id), env.core, owner)
        // the chain's node may not have the block yet; past it, a chain further behind is asked again
        s = st.counter >= upTo ? { kind: 'applied', state: st } : i % 5 === 4 ? await askOn(env, chain, owner, upTo) : { kind: 'sending', setup }
      }
    } catch (e) {
      s = { kind: 'error', reason: short(e) }
    }
  }
  // applied is this operation only if it is the one under its number: not on the counter alone
  if (s.kind === 'applied' && mine) {
    const remote = await relayerOps(url, owner).then(
      (r) => r.operations,
      () => null,
    )
    const o = outcome(remote, s.state, mine, firstAdmin)
    if (o.kind === 'other')
      s = o.unsure
        ? { kind: 'other', unsure: true, reason: `Number ${mine.number} of your Winterlock signer is used up on ${chain.name}, and operation ${mine.number} didn’t do this there.` }
        : { kind: 'other', reason: `Operation ${mine.number} of your Winterlock signer is another operation on ${chain.name}.` }
    else if (o.kind === 'unchanged') s = { kind: 'unchanged', state: s.state, reason: unchangedText(mine.number, mine.op, o.held) }
  }
  s = stop(s)
  onState(s)
  return s
}

/** The owner's list: this browser's, with the operations its other browsers handed to the relayer
 * (#28). A relayer that doesn't answer leaves this browser's list, and `unread` says why. */
export async function ownerList(env: Env, owner: Address): Promise<{ list: OpRecord[]; remote: RemoteOps | null; unread?: string }> {
  const local = await ops(env.db, owner)
  try {
    const remote = (await relayerOps(await relayerUrl(env.db), owner)).operations
    return { list: withRelayerOps(local, owner, remote), remote }
  } catch (e) {
    return { list: local, remote: null, unread: short(e) }
  }
}

/** The relayer's list of an owner's operations, as it gives it. */
type RemoteOps = Awaited<ReturnType<typeof relayerOps>>['operations']

/** The first admin key of `owner`, which its address follows from, as the relayer keeps it from
 * the owner's setups and hand-ins (#14): for a device that became the owner's admin key, in a
 * browser that never held the first one. Checked: the owner's address must follow from it. */
export async function firstAdminOf(db: IDBDatabase, owner: Address): Promise<KeyRef> {
  const fa = (await relayerOps(await relayerUrl(db), owner)).firstAdmin
  if (!fa) throw new Error(`The relayer doesn’t know the first admin key of ${owner}, which its address follows from. The browser that moved the admin key hands it in with the move: open the app there once more.`)
  const first = { verifier: getAddress(fa.verifier) as Hex, key: fa.key.toLowerCase() as Hex }
  if ((await ownerOf(first)).toLowerCase() !== owner.toLowerCase()) throw new Error('The relayer named a first admin key that doesn’t give your Winterlock signer’s address: don’t go on with this relayer.')
  return first
}

/** The owner on each enabled chain (in `enabledChains()` order), and its list. */
export async function ownerNow(env: Env, owner: Address): Promise<{ states: OwnerState[]; list: OpRecord[]; remote: RemoteOps | null; unread?: string }> {
  const [states, l] = await Promise.all([Promise.all(enabledChains().map(async (c) => readOwner(await ctxFor(env.db, c.id), env.core, owner))), ownerList(env, owner)])
  return { states, ...l }
}
