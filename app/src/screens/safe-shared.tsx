// What a Safe's home (safe-home.tsx) and its transaction screen (transaction.tsx) share, and other
// screens use too: a chain's tokens, the relayer's offer on a chain, what a transaction does, and the
// lines about the queues.

import { type ComponentChildren, Fragment } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress } from 'viem'
import { useApp } from '../app'
import { type ChainOffer, chainOffer } from '../lib/relayer'
import { ctxFor } from '../lib/chain'
import { chainById } from '../lib/chains'
import { tokenInfo } from '../lib/flows'
import type { Away } from '../lib/queues'
import { type SignatureView, countingOnlyAtRelayer } from '../lib/queue-view'
import { type Decoded, type Decoding, NOT_DECODED } from '../lib/safe'
import type { Source } from '../lib/service'
import { shortAddress } from '../lib/wallet-view'
import { ApprovalLine, type Tokens } from './approvals'
import { exactUnits } from '../lib/safe'
import type { Held } from '../lib/held-tokens'
import { AddrBlocks, Amount, Panel, ShortAddr, Term, summaryClass } from '../ui'
import { callKey, undescribed } from '../lib/readable'
import { isSoloSafe } from '../lib/solo'
import { CallReading, type Reads } from './readable'
import { OwnerAddress } from './setup'
import { SelfCall } from './safe-undo'

/** How a batch's calls are made, after their count. */
const IN_ORDER = 'made in this order: all of them or none.'

/** The sentences this file adds or changes (#69, #76), in one place for the wording read. */
export const TEXTS = {
  /** valid signatures only the relayer's queue holds: null for the member's own owner's, else the
   * short address of the owner */
  onlyAtRelayer: (who: (string | null)[]) =>
    who.length === 1
      ? `${who[0] === null ? 'Your signature' : `Another signer’s signature (${who[0]})`} is only in the relayer’s queue: Safe’s app doesn’t show it, so co-signers who use Safe’s app see one valid signature fewer.`
      : `${who.length} valid signatures (${who.map((w) => w ?? 'yours').join(', ')}) are only in the relayer’s queue: Safe’s app doesn’t show them, so co-signers who use Safe’s app see ${who.length} fewer.`,
  /** #88: a queue lists other fields under the hash than those that give it (data-testid="fields-differ",
   * data-source): the queues by name, never who runs them */
  queueName: { relayer: 'the relayer’s queue', service: 'Safe’s service' },
  /** the warning's heading: on the transaction's screen (a box, data-testid="fields-wrong"), or on
   * the queue's entry (`entry`, a red line) */
  fieldsWrongTitle: (names: string[], entry: boolean) => {
    const who = names.join(' and ')
    return `${who[0].toUpperCase()}${who.slice(1)} ${names.length === 1 ? 'lists' : 'list'} wrong details for ${entry ? 'it' : 'this transaction'}`
  },
  fieldsWrong: (n: number) =>
    `${n === 1 ? 'It lists' : 'They list'} other fields under its SafeTx hash, fields that don’t give that hash. They aren’t shown here, and nothing signed here uses them: what is shown are the fields that match the hash. A queue that does this is broken, or not to be trusted.`,
  fieldsWrongEntry: 'They aren’t shown, and nothing signed here uses them.',
  /** a raw call nothing describes or names (no data-named) */
  cantSay: 'The app can’t say what it does.',
  /** the fold under a described call: its address, ETH, selector and data (data-testid="raw-call") */
  rawCall: 'The call as it is',
  /** the fold under a raw call: its data */
  rawData: (bytes: number) => `Raw data (${bytes} bytes)`,
  /** in the fold under a described call, before its data (data-testid="raw-call-data") */
  callData: (bytes: number) => `Data (${bytes} bytes):`,
  /** a batch's calls (data-testid="batch-kind"), here, on a site's request and on the batch's screen */
  allOrNone: (n: number) => `${n} calls, ${IN_ORDER}`,
  /** the same after a count of its own (the batch's screen, data-testid="batch-summary") */
  inOrder: IN_ORDER,
  /** behind a fold under it (data-testid="batch-how"): `it` is "your wallet" or "the Safe" */
  batchHowTitle: 'How',
  /** under a quote's cost (data-testid="tx-details"): what the member can't act on (#79) */
  details: 'Details',
  nonce: 'Nonce',
  batchHow: (it: string) => `One transaction of ${it}: a delegatecall to Safe’s MultiSendCallOnly contract, which can only make calls.`,
  /** a token's title in what a Safe holds (data-testid="held-token") */
  heldTitle: (exact: string, symbol: string, token: string) => `${exact} ${symbol}: the token at ${token}, by its own symbol`,
  /** the tip of a recipient's ENS name */
  ens: 'Its ENS name, chosen by whoever controls the address. The address is what counts.',
}

export function useTokens(chain: number) {
  const app = useApp()
  const [tokens, setTokens] = useState<Tokens>({})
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

/** Under a quote's cost, folded: what the member can't act on, its nonce first (#79). `summary`:
 * the fold's name where another "Details" is on the same screen (#91). */
export function TxDetails(props: { nonce: bigint; summary?: string; children?: ComponentChildren }) {
  return (
    <details class="t-small" data-testid="tx-details">
      <summary class="t-muted">{props.summary ?? TEXTS.details}</summary>
      <dl class="kv">
        <dt>{TEXTS.nonce}</dt>
        <dd>
          <code data-testid="tx-nonce">{String(props.nonce)}</code>
        </dd>
        {props.children}
      </dl>
    </details>
  )
}

/** The jargon of a batch, behind a fold (#79): how its calls go out. */
export function BatchHow(props: { wallet: boolean }) {
  return (
    <details class="t-small" data-testid="batch-how">
      <summary class="t-muted">{TEXTS.batchHowTitle}</summary>
      <p class="t-muted">{TEXTS.batchHow(props.wallet ? 'your wallet' : 'the Safe')}</p>
    </details>
  )
}

/** A call's warnings from the decoder, under the call (data-testid="decode-warning"): its "Not
 * decoded" gone where the screen's reading describes it (lib/readable.ts, undescribed; #78). */
export function DecodeWarnings(props: { d: Decoding; reads?: Reads | null; keep?: (w: string) => boolean }) {
  const keep = props.keep ?? (() => true)
  return (
    <>
      {undescribed(props.d, props.reads?.names ?? new Map())
        .filter(keep)
        .map((w) => (
          <p key={w} class="error t-small" data-testid="decode-warning" data-not-decoded={w.endsWith(NOT_DECODED) ? 'yes' : undefined}>
            {w}
          </p>
        ))}
    </>
  )
}

/** What a transaction does, as decode reads it. `reads`: what the screen read of its raw calls
 * (screens/readable.tsx, useReadable): each call's description or guess goes with the call, and a
 * call it describes or names by a guess isn't called unreadable here (#76, #78). `wallet`: the Safe
 * is the member's own, "your wallet" (#76, #80); where it isn't given, it is worked out here.
 * `warnings`: a batch's calls each say their own warnings under them, as a site's batch does; the
 * screen lists the rest (lib/readable.ts, notOfCalls; #87). `lead`: the summary at the top of a
 * signing screen, on dusk (summaryClass); what it nests stays plain. */
export function Describe(props: { d: Decoded; tokens: Tokens; safe: Address; reads?: Reads | null; wallet?: boolean; warnings?: boolean; lead?: boolean }) {
  const app = useApp()
  const d = props.d
  // the member's own Safe is "your wallet" (#76)
  const wallet = props.wallet ?? (!!app.adminDevice && isSoloSafe(props.safe, getAddress(app.adminDevice.owner)))
  const cls = summaryClass(props.lead)
  if (d.kind === 'cancel') return <p>Cancel: an empty transaction that only uses up this nonce.</p>
  if (d.kind === 'eth')
    return (
      <SendTo to={d.to} reads={props.reads} lead={props.lead}>
        Send{' '}
        <strong class="tx-summary__amount">
          <Amount value={d.value} decimals={18} unit="ETH" round="up" />
        </strong>{' '}
        to
      </SendTo>
    )
  if (d.kind === 'erc20') {
    const t = props.tokens[d.token.toLowerCase()]
    return (
      <SendTo to={d.to} reads={props.reads} lead={props.lead}>
        Send <strong class="tx-summary__amount">{t ? <Amount value={d.amount} decimals={t.decimals} unit={t.symbol} round="up" /> : `${d.amount} units of token ${d.token}`}</strong>
        {t && (
          <span class="t-muted t-small">
            {' '}
            (token <ShortAddr value={d.token} />)
          </span>
        )}{' '}
        to
      </SendTo>
    )
  }
  if (d.kind === 'approve')
    return (
      <div class={cls} data-testid="tx-summary">
        <p>
          <span class="state-mark state-mark--chip state-mark--pending">approval</span> Approves transaction <code>{d.hash.slice(0, 10)}…</code> of the Safe at <code>{d.to}</code> (approveHash): the board shows that
          transaction before it signs.
        </p>
      </div>
    )
  // the spender checked and named where the screen read the transaction (#92, #87)
  if (d.kind === 'allowance')
    return <ApprovalLine approval={{ kind: 'erc20', how: 'approve', token: d.token, spender: d.spender, amount: d.amount }} tokens={props.tokens} wallet={wallet} chain={props.reads?.ctx.chain} safe={props.safe} lead={props.lead} />
  if (d.kind === 'approval') return <ApprovalLine approval={d.approval} tokens={props.tokens} wallet={wallet} chain={props.reads?.ctx.chain} safe={props.safe} lead={props.lead} />
  if (d.kind === 'batch')
    return (
      <div class={cls} data-testid="tx-summary">
        <p data-testid="batch-kind">
          <span class="state-mark state-mark--chip">batch</span> {TEXTS.allOrNone(d.calls.length)}
        </p>
        <BatchHow wallet={wallet} />
        <ol class="calls">
          {d.calls.map((c, i) => (
            <li key={i} data-testid="batch-call">
              <Describe d={c.decoding.decoded} tokens={props.tokens} safe={props.safe} reads={props.reads} wallet={wallet} />
              {props.warnings && <DecodeWarnings d={c.decoding} reads={props.reads} />}
            </li>
          ))}
        </ol>
      </div>
    )
  if (d.kind === 'exec')
    return (
      <div class={cls} data-testid="tx-summary">
        <p>
          <span class="state-mark state-mark--chip state-mark--pending">execution</span> Executes a transaction of the Safe at <code>{d.to}</code> (execTransaction, with {d.signatures} bytes of signatures), at that
          Safe’s nonce when it runs:
        </p>
        <div data-testid="tx-executed">
          <Describe d={d.inner.decoded} tokens={props.tokens} safe={d.to} reads={props.reads} />
        </div>
      </div>
    )
  if (d.kind === 'owners') {
    const ch = d.change
    return (
      <div class={cls} data-testid="tx-summary" data-change={ch.kind}>
        <p>
          <span class="state-mark state-mark--chip state-mark--danger">signers</span> {ch.kind === 'add' && <>Adds a signer, and sets the threshold to <strong class="tx-summary__amount">{ch.threshold}</strong>:</>}
          {ch.kind === 'remove' && <>Removes a signer, and sets the threshold to <strong class="tx-summary__amount">{ch.threshold}</strong>:</>}
          {ch.kind === 'swap' && <>Replaces a signer with another:</>}
          {ch.kind === 'threshold' && (
            <>
              Sets the threshold to <strong class="tx-summary__amount">{ch.threshold}</strong>: that many signers must sign each transaction.
            </>
          )}
        </p>
        {(ch.kind === 'add' || ch.kind === 'remove') && <OwnerAddress address={ch.owner} testid="change-owner" />}
        {ch.kind === 'swap' && (
          <>
            <p class="t-small">Out:</p>
            <OwnerAddress address={ch.oldOwner} testid="change-old-owner" />
            <p class="t-small">In:</p>
            <OwnerAddress address={ch.newOwner} testid="change-owner" />
          </>
        )}
      </div>
    )
  }
  if (d.kind === 'self') return <SelfCall d={d} lead={props.lead} />
  const k = callKey(d.to, d.value, d.data)
  const name = props.reads?.names.get(k)
  const call = (
    <>
      Calls <code>{d.to}</code>
      {d.value > 0n && (
        <>
          {' '}
          with <Amount value={d.value} decimals={18} unit="ETH" round="up" />
        </>
      )}
      , function <code>{d.selector}</code>.
    </>
  )
  // a description leads, and the raw call goes in a fold under it (#78, #83); else the raw call,
  // with why there is none and any guess at its function's name under it
  return (
    <div class={cls} data-testid="tx-summary" data-named={name?.described ? 'described' : name?.guesses.length ? 'guess' : undefined}>
      {name?.described ? (
        <>
          <CallReading reads={props.reads} k={k} />
          <details data-testid="raw-call">
            <summary class="t-small">{TEXTS.rawCall}</summary>
            <p class="t-small t-muted">{call}</p>
            {/* its data where it is more than the function's selector, said above (#87) */}
            {d.data.length > d.selector.length && (
              <p class="t-small" data-testid="raw-call-data">
                <span class="t-muted">{TEXTS.callData((d.data.length - 2) / 2)}</span> <code>{d.data}</code>
              </p>
            )}
          </details>
        </>
      ) : (
        <>
          <p>
            <span class="state-mark state-mark--chip state-mark--danger">raw call</span> {call}
            {name?.guesses.length ? '' : ` ${TEXTS.cantSay}`}
          </p>
          <CallReading reads={props.reads} k={k} />
          <details data-testid="raw-call">
            <summary class="t-small">{TEXTS.rawData((d.data.length - 2) / 2)}</summary>
            <code class="t-small">{d.data}</code>
          </details>
        </>
      )}
    </div>
  )
}

/** The queues that didn't answer, and what the list then is. `shared`: a Safe with more than one
 * owner, whose co-signers may read Safe's service. */
export function QueuesAway(props: { away: Away[]; shared: boolean }) {
  const relayer = props.away.find((a) => a.source === 'relayer')
  const service = props.away.find((a) => a.source === 'service')
  return (
    <>
      {relayer && (
        <p class="t-small error" data-testid="queue-away" data-source="relayer">
          {relayer.error} This list is Safe’s service’s. This browser signs once the relayer’s queue answers: it records each signature there first.
        </p>
      )}
      {service && props.shared && (
        <p class="t-small t-muted" data-testid="queue-away" data-source="service">
          Safe’s Transaction Service doesn’t answer: this list is the relayer’s queue.
        </p>
      )}
    </>
  )
}

/** For a Safe with more than one owner: what Safe's service doesn't hold, which co-signers who
 * use Safe's app don't see. Of the signatures, only those that count matter there
 * (queue-view.ts's countingOnlyAtRelayer): each is named. */
export function NotAtService(props: { held: string[]; signatures: SignatureView[]; service: boolean | undefined }) {
  // nothing to say where Safe's app doesn't serve the chain (useSafeService), or while that is read
  if (!props.service) return null
  if (!props.held.includes('relayer')) return null
  if (!props.held.includes('service'))
    return (
      <span class="t-small t-muted" data-testid="not-at-service" data-what="transaction">
        Only in the relayer’s queue.
      </span>
    )
  const only = countingOnlyAtRelayer(props.signatures)
  if (!only.length) return null
  return (
    <span class="t-small t-muted" data-testid="not-at-service" data-what="signatures" data-n={only.length} data-signers={only.map((v) => v.shown).join(' ')}>
      {TEXTS.onlyAtRelayer(only.map((v) => (v.role === 'you' ? null : shortAddress(v.shown))))}
    </span>
  )
}

/** Where a queue lists other fields under the transaction's SafeTx hash than the ones shown, which
 * hash to it (queues.ts's mergeChecked): a warning, as the other refusals are (#88). `panel`: the
 * transaction's screen, a box of its own; else, on the queue's entry, a red line and a small one. */
export function FieldsDiffer(props: { other?: Source[]; panel?: boolean }) {
  if (!props.other?.length) return null
  const names = props.other.map((x) => TEXTS.queueName[x === 'relayer' ? 'relayer' : 'service'])
  if (props.panel)
    return (
      <Panel title={TEXTS.fieldsWrongTitle(names, false)} tone="danger" testid="fields-wrong">
        <p class="t-small" data-testid="fields-differ" data-source={props.other.join(' ')}>
          {TEXTS.fieldsWrong(names.length)}
        </p>
      </Panel>
    )
  return (
    <>
      <span class="error" data-testid="fields-differ" data-source={props.other.join(' ')}>
        {TEXTS.fieldsWrongTitle(names, true)}
      </span>
      <span class="t-small t-muted">{TEXTS.fieldsWrongEntry}</span>
    </>
  )
}

/** A transfer's line and its recipient: on a screen that signs (one that reads the calls, `reads`),
 * the recipient whole in blocks with its ENS name over it; in a list, cut short, its name before
 * it. `lead`: Describe's. */
function SendTo(props: { to: Address; reads?: Reads | null; children: ComponentChildren; lead?: boolean }) {
  const ens = props.reads?.ctx.names[props.to.toLowerCase()]
  if (!props.reads)
    return (
      <div class={summaryClass(props.lead)} data-testid="tx-summary">
        <p>
          {props.children} {ens && <strong>{ens}</strong>} <ShortAddr value={props.to} />
        </p>
      </div>
    )
  return (
    <div class={summaryClass(props.lead)} data-testid="tx-summary">
      <p>{props.children}</p>
      <div data-testid="tx-to" data-address={props.to}>
        {ens && (
          <p class="named__name">
            <Term tip={TEXTS.ens}>{ens}</Term>
          </p>
        )}
        <AddrBlocks value={props.to} />
      </div>
    </div>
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

/** What a Safe holds, a row for each asset as a wallet lists them (design/components.css, "Wallet
 * home"): ETH, the relayer's USDC where it holds some, then the other tokens it is known to hold,
 * each token with its contract's address cut short under its symbol, as a token's symbol is its
 * own to choose. No value: the app has no price source. */
export function TokenList(props: { eth: bigint; usdc: bigint | null; usdcToken: Address | null; held: Held[] }) {
  return (
    <ul class="list" aria-label="Tokens" data-testid="safe-balance" data-wei={props.eth.toString()} data-usdc={props.usdc?.toString()}>
      <TokenRow symbol="ETH">
        <Amount value={props.eth} decimals={18} unit="ETH" round="down" testid="held-eth" />
      </TokenRow>
      {!!props.usdc && props.usdcToken && (
        <TokenRow symbol="USDC" meta={<ShortAddr value={props.usdcToken} />}>
          <Amount value={props.usdc} decimals={6} unit="USDC" round="down" testid="held-usdc" />
        </TokenRow>
      )}
      {props.held.map((h) => (
        <TokenRow key={h.token} symbol={h.symbol} meta={<ShortAddr value={h.token} />} testid="held-token" token={h.token}>
          <Amount value={h.balance} decimals={h.decimals} unit={h.symbol} round="down" title={TEXTS.heldTitle(exactUnits(h.balance, h.decimals), h.symbol, h.token)} />
        </TokenRow>
      ))}
    </ul>
  )
}

/** A token's row: its letter on a disc filled with a stratum, its symbol, its amount. `meta`: where
 * a token's symbol comes from, its contract's address, in the symbol's tip; ETH has none. */
function TokenRow(props: { symbol: string; meta?: ComponentChildren; children: ComponentChildren; testid?: string; token?: Address }) {
  return (
    <li class="list-row token-row" data-testid={props.testid} data-token={props.token}>
      <span class="token-row__mark token-row__mark--filled" aria-hidden="true">
        {[...props.symbol][0] ?? '?'}
      </span>
      <span class="list-row__main">
        <span class="list-row__title">{props.meta ? <Term tip={<>The token at {props.meta}, by its own symbol.</>}>{props.symbol}</Term> : props.symbol}</span>
      </span>
      <span class="token-row__side">
        <span class="token-row__amount">{props.children}</span>
      </span>
    </li>
  )
}
