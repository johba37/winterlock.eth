// An owner's admin operations sent at once through the relayer (relayer/src/apply-ops.ts, #39).
// Without it an operation reaches a chain only with the owner's next setup there; an emptied or
// replaced slot stops its key only once each chain has applied the operation. The relayer pays the
// gas, and the owner's next transaction through it, in any of its Safes, pays it back.

import { type Address, getAddress } from 'viem'
import { ownerOf } from './admin'
import { type OwnerState, readOwner, unsent, verdict, withRelayerOps } from './admin-chain'
import { ctxFor, short } from './chain'
import { type ChainConfig, enabledChains } from './chains'
import { type Hex, type KeyRef, type OpRecord, ops, putOp } from './db'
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
  /** the relayer is sending them */
  | { kind: 'sending'; setup: SetupView }
  /** another setup of the owner is on its way there, or the relayer has had too many requests:
   * asked again after `pauseMs` */
  | { kind: 'busy'; reason: string; pauseMs: number }
  | { kind: 'refused'; reason: string }
  /** another operation took the number on this chain, or at the relayer: this one is never used */
  | { kind: 'other'; reason: string }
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

/** Hands the relayer what `chain` lacks of the owner's walk (`unsent`, up to `upTo`, or `mine`'s
 * number): the merged list's answered operations, so under a number the relayer holds its operation
 * is the one in the list, and this browser's other one there is never sent. The relayer's own are
 * left out; the rest go in order. It plans and signs nothing: it hands on only answers putOp kept.
 * `mine`: the operation the caller hands in. If another one took its number (`verdict`: at the
 * relayer, or on this chain once it has passed the number, whatever its counter says), it is never
 * used: a RelayerError 409, as the relayer says it. A 409 from the relayer (a list read before
 * another browser's hand-in, or one that couldn't be read): the lists read again and merged, and one
 * more try; what is still refused is thrown. */
export async function handInUnsent(env: Env, owner: Address, firstAdmin: KeyRef, chain: ChainConfig, opts: { upTo?: number; mine?: OpRecord } = {}): Promise<void> {
  const url = await relayerUrl(env.db)
  const st = await readOwner(await ctxFor(env.db, chain.id), env.core, owner)
  const once = async () => {
    const local = await ops(env.db, owner)
    const remote = await relayerOps(url, owner).then(
      (r) => r.operations,
      () => null,
    )
    const list = remote ? withRelayerOps(local, owner, remote) : local
    const mine = opts.mine
    const upTo = opts.upTo ?? mine?.number
    if (mine) {
      const v = verdict(remote, st, mine)
      if (v === 'other') throw new RelayerError(`Operation ${mine.number} of your owner is another operation ${remote?.some((r) => r.number === mine.number) ? 'at the relayer' : `on ${chain.name}`}.`, 409)
      if (v === 'open' && !unsent(list, st.counter, upTo).some((o) => o.number === mine.number))
        throw new Error(`Operation ${mine.number} can’t be sent: an operation below it is in neither this browser’s list nor the relayer’s.`)
    }
    const held = new Set((remote ?? []).map((r) => r.number))
    const todo = unsent(list, st.counter, upTo).filter((o) => !held.has(o.number))
    for (let i = 0; i < todo.length; i += OPS_PER_HAND_IN) await handInOps(url, { chainId: chain.id, firstAdmin, operations: todo.slice(i, i + OPS_PER_HAND_IN) })
  }
  try {
    await once()
  } catch (e) {
    if (!(e instanceof RelayerError && e.status === 409)) throw e
    await once()
  }
}

/** `verdict` read afresh: the relayer's list, if it can be read, and `chain`'s state. */
export async function whoseNumber(env: Env, chain: ChainConfig, owner: Address, rec: OpRecord): Promise<'mine' | 'other' | 'open'> {
  const remote = await relayerOps(await relayerUrl(env.db), owner).then(
    (r) => r.operations,
    () => null,
  )
  return verdict(remote, await readOwner(await ctxFor(env.db, chain.id), env.core, owner), rec)
}

/** An operation the board signed again under its number, one this browser asked for before and
 * replaced (admin-sign.tsx): kept answered, then handed to the relayer; one that empties a slot is
 * also sent on every chain where the owner is, as the member meant when they signed it. Another
 * operation the relayer holds under that number: this one is never used. */
export async function keepEarlier(env: Env, firstAdmin: KeyRef, rec: OpRecord): Promise<void> {
  await putOp(env.db, rec)
  try {
    await handInUnsent(env, getAddress(rec.owner), firstAdmin, enabledChains()[0], { mine: rec })
  } catch (e) {
    if (e instanceof RelayerError && e.status === 409) throw new Error(`Another browser of yours handed in operation ${rec.number} first: the one the board signed again is never used. Start again.`)
    throw e
  }
  if (rec.op.kind === 'empty') await applyEverywhere(env, getAddress(rec.owner), rec.number).catch(() => {})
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
  try {
    await handInUnsent(env, owner, firstAdmin, chain, { upTo, mine })
  } catch (e) {
    const s: ApplyState =
      e instanceof RelayerError && e.status === 409 ? { kind: 'other', reason: short(e) } : { kind: e instanceof RelayerError ? 'refused' : 'error', reason: short(e) }
    onState(s)
    return s
  }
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
    if (verdict(remote, s.state, mine) === 'other') s = { kind: 'other', reason: `Operation ${mine.number} of your owner is another operation on ${chain.name}.` }
  }
  onState(s)
  return s
}

/** The owner's list: this browser's, with the operations its other browsers handed to the relayer
 * (#28). A relayer that doesn't answer leaves this browser's list, and `unread` says why. */
export async function ownerList(env: Env, owner: Address): Promise<{ list: OpRecord[]; unread?: string }> {
  const local = await ops(env.db, owner)
  try {
    return { list: withRelayerOps(local, owner, (await relayerOps(await relayerUrl(env.db), owner)).operations) }
  } catch (e) {
    return { list: local, unread: short(e) }
  }
}

/** The first admin key of `owner`, which its address follows from, as the relayer keeps it from
 * the owner's setups and hand-ins (#14): for a device that became the owner's admin key, in a
 * browser that never held the first one. Checked: the owner's address must follow from it. */
export async function firstAdminOf(db: IDBDatabase, owner: Address): Promise<KeyRef> {
  const fa = (await relayerOps(await relayerUrl(db), owner)).firstAdmin
  if (!fa) throw new Error(`The relayer doesn’t know the first admin key of ${owner}, which its address follows from. The browser that moved the admin key hands it in with the move: open the app there once more.`)
  const first = { verifier: getAddress(fa.verifier) as Hex, key: fa.key.toLowerCase() as Hex }
  if ((await ownerOf(first)).toLowerCase() !== owner.toLowerCase()) throw new Error('The relayer named a first admin key that doesn’t give your owner’s address: don’t go on with this relayer.')
  return first
}

/** The owner on each enabled chain (in `enabledChains()` order), and its list. */
export async function ownerNow(env: Env, owner: Address): Promise<{ states: OwnerState[]; list: OpRecord[]; unread?: string }> {
  const [states, l] = await Promise.all([Promise.all(enabledChains().map(async (c) => readOwner(await ctxFor(env.db, c.id), env.core, owner))), ownerList(env, owner)])
  return { states, ...l }
}
