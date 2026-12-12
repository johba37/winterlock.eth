// What a Safe's home (safe-home.tsx) and its transaction screen (transaction.tsx) share, and other
// screens use too: a chain's tokens, the relayer's offer on a chain, what a transaction does, and the
// lines about the queues.

import { Fragment } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import type { Address } from 'viem'
import { useApp } from '../app'
import { type ChainOffer, chainOffer } from '../lib/relayer'
import { ctxFor } from '../lib/chain'
import { chainById } from '../lib/chains'
import { tokenInfo } from '../lib/flows'
import { type Away, RELAYER_QUEUE } from '../lib/queues'
import { type SignatureView, countingOnlyAtRelayer } from '../lib/queue-view'
import type { Decoded } from '../lib/safe'
import { SAFE_SERVICE, type Source } from '../lib/service'
import { shortAddress } from '../lib/wallet-view'
import { ApprovalLine } from './approvals'
import { exactUnits } from '../lib/safe'
import type { Held } from '../lib/held-tokens'
import { Amount, ShortAddr } from '../ui'
import { type CallName, callKey } from '../lib/readable'
import { OwnerAddress } from './setup'
import { SelfCall } from './safe-undo'

/** The sentences this file adds or changes (#69, #76), in one place for the wording read. */
export const TEXTS = {
  /** valid signatures only the relayer's queue holds: null for the member's own owner's, else the
   * short address of the owner */
  onlyAtRelayer: (who: (string | null)[]) =>
    who.length === 1
      ? `${who[0] === null ? 'Your owner’s signature' : `Another owner’s signature (${who[0]})`} is only in the relayer’s queue: Safe’s app doesn’t show it, so co-owners who use Safe’s app see one valid signature fewer.`
      : `${who.length} valid signatures (${who.map((w) => w ?? 'your owner’s').join(', ')}) are only in the relayer’s queue: Safe’s app doesn’t show them, so co-owners who use Safe’s app see ${who.length} fewer.`,
  /** a queue lists other fields under the hash: `names` the queues */
  fieldsDiffer: (names: string[]) => `${names.join(' and ')} ${names.length === 1 ? 'lists' : 'list'} other fields under this SafeTx hash. Shown here are the fields that match it.`,
  /** a raw call the ERC-7730 registry describes (data-named="described") */
  described: 'What it is meant to do is in its ERC-7730 description below.',
  /** a raw call whose function a list names, as a guess (data-named="guess") */
  guessed: (signatures: string[]) => `Its selector fits ${signatures.join(', ')}: a guess at the function’s name, below.`,
  /** a token's title in what a Safe holds (data-testid="held-token") */
  heldTitle: (exact: string, symbol: string, token: string) => `${exact} ${symbol}: the token at ${token}, by its own symbol`,
}

export function useTokens(chain: number) {
  const app = useApp()
  const [tokens, setTokens] = useState<Record<string, { symbol: string; decimals: number }>>({})
  async function want(token: Address) {
    const k = token.toLowerCase()
    if (tokens[k]) return
    try {
      const info = await tokenInfo(await ctxFor(app.env.db, chain), token)
      setTokens((t) => ({ ...t, [k]: info }))
    } catch {
      /* shown raw */
    }
  }
  return { tokens, want }
}

/** The relayer's offer on a chain (lib/relayer.ts): undefined while it is read, null if it isn't.
 * Where its setups are free, a Winterlock Wallet can be created now; elsewhere its first transfer
 * creates it, and the screens say which. */
export function useChainOffer(chain: number): ChainOffer | null | undefined {
  const app = useApp()
  const [offer, setOffer] = useState<ChainOffer | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    chainOffer(app.env.db, chain).then(
      (o) => live && setOffer(o),
      () => live && setOffer(null),
    )
    return () => {
      live = false
    }
  }, [chain])
  return offer
}

/** Whether Safe's service serves the chain, as the screens tell it: not where the chain has none,
 * nor where the relayer's terms say its queue is the only one there (onlyQueue). Undefined while
 * the terms are read; a chain with a service counts as served if they can't be read. */
export function useSafeService(chain: number): boolean | undefined {
  const offer = useChainOffer(chain)
  if (!chainById(chain).service) return false
  if (offer === undefined) return undefined
  return !offer?.onlyQueue
}

/** What a transaction does, as decode reads it. `names`: what the block under it says of its raw
 * calls (screens/readable.tsx, onNames): a call it describes or names by a guess isn't called
 * unreadable here (#76, #78). `wallet`: the Safe is the member's own, which an approval's line calls
 * "your wallet" (#80). */
export function Describe(props: { d: Decoded; tokens: Record<string, { symbol: string; decimals: number }>; safe: Address; names?: Map<string, CallName>; wallet?: boolean }) {
  const d = props.d
  if (d.kind === 'cancel') return <p>Cancel: an empty transaction that only uses up this nonce.</p>
  if (d.kind === 'eth')
    return (
      <p data-testid="tx-summary">
        Send{' '}
        <strong>
          <Amount value={d.value} decimals={18} unit="ETH" round="up" />
        </strong>{' '}
        to <code>{d.to}</code>
      </p>
    )
  if (d.kind === 'erc20') {
    const t = props.tokens[d.token.toLowerCase()]
    return (
      <p data-testid="tx-summary">
        Send <strong>{t ? <Amount value={d.amount} decimals={t.decimals} unit={t.symbol} round="up" /> : `${d.amount} units of token ${d.token}`}</strong> to <code>{d.to}</code>
        {t && (
          <span class="muted small">
            {' '}
            (token <ShortAddr value={d.token} />)
          </span>
        )}
      </p>
    )
  }
  if (d.kind === 'approve')
    return (
      <p data-testid="tx-summary">
        <span class="tag amber">approval</span> Approves transaction <code>{d.hash.slice(0, 10)}…</code> of the Safe at <code>{d.to}</code> (approveHash): the board shows that
        transaction before it signs.
      </p>
    )
  if (d.kind === 'allowance') return <ApprovalLine approval={{ kind: 'erc20', how: 'approve', token: d.token, spender: d.spender, amount: d.amount }} tokens={props.tokens} wallet={props.wallet} />
  if (d.kind === 'approval') return <ApprovalLine approval={d.approval} tokens={props.tokens} wallet={props.wallet} />
  if (d.kind === 'batch')
    return (
      <div data-testid="tx-summary">
        <p>
          <span class="tag">batch</span> {d.calls.length} calls, made in this order, all or none (a delegatecall to Safe’s MultiSendCallOnly, which can only make calls):
        </p>
        <ol class="calls">
          {d.calls.map((c, i) => (
            <li key={i} data-testid="batch-call">
              <Describe d={c.decoding.decoded} tokens={props.tokens} safe={props.safe} names={props.names} wallet={props.wallet} />
            </li>
          ))}
        </ol>
      </div>
    )
  if (d.kind === 'exec')
    return (
      <div data-testid="tx-summary">
        <p>
          <span class="tag amber">execution</span> Executes a transaction of the Safe at <code>{d.to}</code> (execTransaction, with {d.signatures} bytes of signatures), at that
          Safe’s nonce when it runs:
        </p>
        <div data-testid="tx-executed">
          <Describe d={d.inner.decoded} tokens={props.tokens} safe={d.to} names={props.names} />
        </div>
      </div>
    )
  if (d.kind === 'owners') {
    const ch = d.change
    return (
      <div data-testid="tx-summary" data-change={ch.kind}>
        <p>
          <span class="tag red">owners</span> {ch.kind === 'add' && <>Adds an owner, and sets the threshold to <strong>{ch.threshold}</strong>:</>}
          {ch.kind === 'remove' && <>Removes an owner, and sets the threshold to <strong>{ch.threshold}</strong>:</>}
          {ch.kind === 'swap' && <>Replaces an owner with another:</>}
          {ch.kind === 'threshold' && (
            <>
              Sets the threshold to <strong>{ch.threshold}</strong>: that many owners must sign each transaction.
            </>
          )}
        </p>
        {(ch.kind === 'add' || ch.kind === 'remove') && <OwnerAddress address={ch.owner} testid="change-owner" />}
        {ch.kind === 'swap' && (
          <>
            <p class="small">Out:</p>
            <OwnerAddress address={ch.oldOwner} testid="change-old-owner" />
            <p class="small">In:</p>
            <OwnerAddress address={ch.newOwner} testid="change-owner" />
          </>
        )}
      </div>
    )
  }
  if (d.kind === 'self') return <SelfCall d={d} />
  const name = props.names?.get(callKey(d.to, d.value, d.data))
  return (
    <div data-testid="tx-summary" data-named={name?.described ? 'described' : name?.guesses.length ? 'guess' : undefined}>
      {name?.described ? (
        <p>
          Calls <code>{d.to}</code>
          {d.value > 0n && (
            <>
              {' '}
              with <Amount value={d.value} decimals={18} unit="ETH" round="up" />
            </>
          )}, function <code>{d.selector}</code>. {TEXTS.described}
        </p>
      ) : (
        <p>
          <span class="tag red">raw call</span> Calls <code>{d.to}</code>
          {d.value > 0n && (
            <>
              {' '}
              with <Amount value={d.value} decimals={18} unit="ETH" round="up" />
            </>
          )}, function <code>{d.selector}</code>.{' '}
          {name?.guesses.length ? TEXTS.guessed(name.guesses) : 'The app can’t say what it does.'}
        </p>
      )}
      <details>
        <summary class="small">Raw data ({(d.data.length - 2) / 2} bytes)</summary>
        <code class="small">{d.data}</code>
      </details>
    </div>
  )
}

/** The queues that didn't answer, and what the list then is. `shared`: a Safe with more than one
 * owner, whose co-owners may read Safe's service. */
export function QueuesAway(props: { away: Away[]; shared: boolean }) {
  const relayer = props.away.find((a) => a.source === 'relayer')
  const service = props.away.find((a) => a.source === 'service')
  return (
    <>
      {relayer && (
        <p class="small error" data-testid="queue-away" data-source="relayer">
          {relayer.error} This list is Safe’s service’s. This browser signs once the relayer’s queue answers: it records each signature there first.
        </p>
      )}
      {service && props.shared && (
        <p class="small muted" data-testid="queue-away" data-source="service">
          Safe’s Transaction Service doesn’t answer: this list is the relayer’s queue.
        </p>
      )}
    </>
  )
}

/** For a Safe with more than one owner: what Safe's service doesn't hold, which co-owners who
 * use Safe's app don't see. Of the signatures, only those that count matter there
 * (queue-view.ts's countingOnlyAtRelayer): each is named. */
export function NotAtService(props: { held: string[]; signatures: SignatureView[]; service: boolean | undefined }) {
  // nothing to say where Safe's app doesn't serve the chain (useSafeService), or while that is read
  if (!props.service) return null
  if (!props.held.includes('relayer')) return null
  if (!props.held.includes('service'))
    return (
      <span class="small muted" data-testid="not-at-service" data-what="transaction">
        Only in the relayer’s queue: co-owners who use Safe’s app don’t see it.
      </span>
    )
  const only = countingOnlyAtRelayer(props.signatures)
  if (!only.length) return null
  return (
    <span class="small muted" data-testid="not-at-service" data-what="signatures" data-n={only.length} data-signers={only.map((v) => v.shown).join(' ')}>
      {TEXTS.onlyAtRelayer(only.map((v) => (v.role === 'you' ? null : shortAddress(v.shown))))}
    </span>
  )
}

/** Where a queue lists other fields under the transaction's SafeTx hash than the ones shown, which
 * hash to it (queues.ts's mergeChecked): one line. */
export function FieldsDiffer(props: { other?: Source[] }) {
  if (!props.other?.length) return null
  return (
    <span class="small muted" data-testid="fields-differ" data-source={props.other.join(' ')}>
      {TEXTS.fieldsDiffer(props.other.map((x) => (x === 'relayer' ? RELAYER_QUEUE : SAFE_SERVICE)))}
    </span>
  )
}

/** What a Safe holds, for reading: its ETH, always, the relayer's USDC where there is one and it
 * holds some, and the other tokens it is known to hold (lib/held-tokens.ts), each rounded down and
 * exact in its title. A token it holds none of isn't named (#83). */
export function Holdings(props: { eth: bigint; usdc: bigint | null; held: Held[] }) {
  const items = [
    <Amount key="eth" value={props.eth} decimals={18} unit="ETH" round="down" testid="held-eth" />,
    ...(props.usdc ? [<Amount key="usdc" value={props.usdc} decimals={6} unit="USDC" round="down" testid="held-usdc" />] : []),
    ...props.held.map((h) => (
      <span key={h.token} data-testid="held-token" data-token={h.token}>
        <Amount value={h.balance} decimals={h.decimals} unit={h.symbol} round="down" title={TEXTS.heldTitle(exactUnits(h.balance, h.decimals), h.symbol, h.token)} />
      </span>
    )),
  ]
  return (
    <>
      {items.map((x, i) => (
        <Fragment key={i}>
          {i === 0 ? '' : i === items.length - 1 ? ' and ' : ', '}
          <strong>{x}</strong>
        </Fragment>
      ))}
    </>
  )
}
