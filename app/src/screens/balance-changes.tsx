// "Balance changes" (estimated on the chain as it is now, its tip says) on each screen that shows a SafeTx before it is
// signed or confirmed: a dapp's request, a new transfer, a transaction waiting for signatures. The
// transaction runs once per quote (per set of its fields) at the chain's configured RPC, and nothing
// else is asked (lib/balance-changes.ts). It only warns: nothing here stops the member from signing.
// The changes and warnings come first, the relayer's fee among the changes; what is listed is one
// click away, and how it was estimated two. Where the RPC can't run it, the box says so and links to Settings'
// Networks, which says whether an endpoint can, and the screen's signing button says it signs
// without an estimate (onState).

import { useEffect, useState } from 'preact/hooks'
import type { Address } from 'viem'
import { useApp } from '../app'
import { type Asset, type EstimateState, type Estimate, type TokenInfo, approvalsIn, assetKey, estimate, hostOf, refundOf, tokensMoved, txKey, withoutEstimate } from '../lib/balance-changes'
import { type Approval, TEXTS as APPROVAL_TEXTS, amountKind, approvalUnlimited, moreThanHeld, suppliesIn, when } from '../lib/approvals'
import { ctxFor, short } from '../lib/chain'
import { chainById } from '../lib/chains'
import { noteTokens } from '../lib/held-tokens'
import { type SafeTx, formatUnits } from '../lib/safe'
import { Amount, ShortAddr, Term, lean } from '../ui'

export const BALANCE_CHANGES_TITLE = 'Balance changes'

/** The panel's sentences that #76 changed, in one place (wl-market reads them). `it`: "your
 * wallet" or "the Safe". */
export const TEXTS = {
  noEstimate: 'no estimate',
  /** neither method answered (data-state="checked", or "not-run" with data-endpoint) */
  endpoint: (chain: string, host: string) => `The RPC endpoint this app uses for ${chain} (${host}) can’t run a transaction ahead of time, so what this one would move isn’t known. Some endpoints can.`,
  /** the words before the link to Settings, beside "no estimate" */
  endpointShort: 'Your RPC endpoint can’t run it ahead of time',
  chooseAnother: ': choose another under ',
  /** the tip of the panel's title */
  titleTip: 'Estimated on the chain as it is now: the chain can change before the transaction executes.',
  /** the estimate threw (data-state="error") */
  endpointDown: (chain: string, host: string) => `The RPC endpoint this app uses for ${chain} (${host}) didn’t answer, so what this would move isn’t known. Try again, or choose another endpoint under `,
  settings: 'Settings → Networks',
  checkedOk: (it: string) => `It could only check that ${it}’s call doesn’t fail now.`,
  checkedFails: (it: string, reason?: string) => `It could only check whether ${it}’s call fails now: it does${reason ? ` (${reason})` : ''}.`,
  behindChecked: ' The transactions queued before it were not run first.',
  answered: 'What the endpoint answered',
  /** the fee's line in the list (data-testid="balance-change-fee") */
  feeToRelayer: 'at most, to the relayer as its fee',
  feeToRefund: 'at most, as the gas refund to',
  token: 'token',
  how: 'How this was estimated',
  /** the fold's first lines, what is listed and what isn't (data-testid="balance-changes-listed", #96) */
  howListed:
    'Listed: ETH and token transfers, the allowances the transaction’s own calls set, and the most the transaction pays for its sending. Not listed: signer changes, and tokens that change balances without a Transfer event (wrapping and unwrapping WETH are listed).',
  howBehind: ' The transactions queued before it are not run first.',
  /** the rest, in a fold of its own (data-testid="balance-changes-run", #96) */
  howMore: 'More on the estimate',
  howChain: 'An estimate on the chain’s current state: the chain can change before the transaction executes.',
  howAllowances: ' The allowances are read from the calls, not from the run, so one that a contract sets further in isn’t listed.',
  /** an allowance the transaction's calls set (data-testid="balance-change-allowance", #80): each
   * pair is the words before and after the spender's short address, then the amount, e.g.
   * "Allows 0x1FD721…A056A2 to take: unlimited USDC" */
  allows: ['Allows', 'to take:'],
  allowsMore: ['Allows', 'to take, on top of its allowance:'],
  allowsPermit2: ['Allows', 'to take through Permit2:'],
  lowers: ['Lowers what', 'may take by:'],
  revokes: ['Sets to 0 what', 'may take of'],
  allowsAll: ['Allows', 'to transfer: every item of the collection'],
  withdrawsAll: ['Withdraws the approval of', 'for every item of the collection'],
  unlimited: (symbol: string) => `unlimited ${symbol}`,
  /** more than the token's totalSupply() (#89; data-unlimited-by="supply") */
  practically: (symbol: string) => `practically unlimited ${symbol} (more than all of this token that exists)`,
  until: (date: string) => `, until ${date}`,
  howNames: ' Token names are the tokens’ own: check the address of one you don’t know.',
  /** after a signing button's label where there is no estimate (signLabel): "Sign and send without an estimate" */
  withoutEstimate: ' without an estimate',
  howRun: (it: string, method: string, host: string) =>
    ` How: ${it}’s own execTransaction, run with ${method} at ${host} as if the transaction were signed (for this run only, the threshold is 1 and the nonce is this transaction’s).`,
  /** the Safe's call fails on the chain's current state (data-state="fails"). `fee`: the transaction
   * pays one (its line in the list): executed, the Safe still pays it and the nonce is used */
  fails: (reason: string | undefined, fee: boolean) =>
    fee
      ? `This transaction’s call would fail now${reason ? ` (${reason})` : ''}. Executed like this, it would move nothing but the fee.`
      : `This transaction’s call would fail now${reason ? ` (${reason})` : ''}, so it would move no ETH or tokens.`,
  /** it runs and moves nothing; `fee`: but the fee, its line in the list */
  none: (fee: boolean) => (fee ? 'No other ETH or tokens move.' : 'This moves no ETH or tokens.'),
}

/** A signing button's label: it says so when it signs without an estimate (withoutEstimate). */
export function signLabel(label: string, s: EstimateState): string {
  return withoutEstimate(s) ? `${label}${TEXTS.withoutEstimate}` : label
}

const shortAddress = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`

/** An amount as the list shows it, rounded for reading (lib/amounts.ts), exact in its title and
 * data-value: ETH and ERC-20 tokens whose decimals are known; the rest as amountText says. */
function AmountOf(props: { a: Asset; amount: bigint; tokens: Record<string, TokenInfo>; round: 'up' | 'down' | 'fee' }) {
  const { a, amount } = props
  if (a.kind === 'eth') return <Amount value={amount} decimals={18} unit="ETH" round={props.round} />
  const t = props.tokens[a.token.toLowerCase()] ?? {}
  if (a.kind === 'erc20' && t.decimals !== undefined) return <Amount value={amount} decimals={t.decimals} unit={t.symbol ?? 'tokens'} round={props.round} />
  return <>{amountText(a, amount, props.tokens)}</>
}

/** An amount of an asset as the list shows it: "1.5 USDC", "PUNK #42". */
export function amountText(a: Asset, amount: bigint, tokens: Record<string, TokenInfo>): string {
  if (a.kind === 'eth') return `${formatUnits(amount, 18)} ETH`
  const t = tokens[a.token.toLowerCase()] ?? {}
  if (a.kind === 'erc20') return t.decimals !== undefined ? `${formatUnits(amount, t.decimals)} ${t.symbol ?? 'tokens'}` : `${amount} units of the token`
  if (a.kind === 'erc721') return `${t.symbol ?? 'NFT'} #${a.id}`
  return `${amount} of token #${a.id}`
}

/** An allowance the transaction's own calls set, as a line of the list (#80): who may take what;
 * unlimited at the largest numbers or above the token's total supply, and a line where it is more
 * than the Safe holds now (`held`, #89). `it`: "your wallet" or "the Safe". */
function AllowanceLine(props: { a: Approval; tokens: Record<string, TokenInfo>; held: Record<string, bigint>; it: string }) {
  const { a } = props
  if (a.kind === 'all') {
    const [before, after] = a.approved ? TEXTS.allowsAll : TEXTS.withdrawsAll
    return (
      <li data-testid="balance-change-allowance" data-spender={a.operator} data-unlimited={a.approved ? 'yes' : 'no'}>
        {before} <ShortAddr value={a.operator} /> {after} <ShortAddr value={a.collection} />
      </li>
    )
  }
  const t = props.tokens[a.token.toLowerCase()] ?? {}
  const symbol = t.symbol ?? 'tokens'
  const by = approvalUnlimited(a, suppliesIn(props.tokens))
  const unlimited = !!by
  const above = moreThanHeld(a.amount, amountKind(a), props.held[a.token.toLowerCase()], t.supply)
  const amount = by === 'max' ? (
    TEXTS.unlimited(symbol)
  ) : by === 'supply' ? (
    TEXTS.practically(symbol)
  ) : t.decimals !== undefined ? (
    <Amount value={a.amount} decimals={t.decimals} unit={symbol} round="up" />
  ) : (
    `${a.amount} units of the token`
  )
  const [before, after] =
    a.kind === 'permit2' ? TEXTS.allowsPermit2 : a.how === 'decrease' ? TEXTS.lowers : a.how === 'increase' ? TEXTS.allowsMore : a.amount === 0n ? TEXTS.revokes : TEXTS.allows
  return (
    <li data-testid="balance-change-allowance" data-spender={a.spender} data-token={a.token} data-amount={a.amount.toString()} data-unlimited={unlimited ? 'yes' : 'no'} data-unlimited-by={by}>
      {before} <ShortAddr value={a.spender} /> {after} <strong>{a.kind !== 'permit2' && a.how === 'approve' && a.amount === 0n ? symbol : amount}</strong>
      {a.kind === 'permit2' && TEXTS.until(a.expiration === 0n ? 'the end of the block that sets it' : when(a.expiration))}{' '}
      <span class="t-muted">
        ({TEXTS.token} <ShortAddr value={a.token} />)
      </span>
      {above && (
        <span style={{ display: 'block' }} data-testid="balance-change-above-held">
          {APPROVAL_TEXTS.aboveHeld(props.it)}
        </span>
      )}
    </li>
  )
}

/** What a holding is called in the warning: "ETH", "USDC", "PUNK NFTs", "token #3 of 0x…". */
export function holdingName(a: Asset, tokens: Record<string, TokenInfo>): string {
  if (a.kind === 'eth') return 'ETH'
  const t = tokens[a.token.toLowerCase()] ?? {}
  if (a.kind === 'erc20') return t.symbol ?? `token ${shortAddress(a.token)}`
  if (a.kind === 'erc721') return `${t.symbol ?? shortAddress(a.token)} NFTs`
  return `token #${a.id} of ${t.symbol ?? shortAddress(a.token)}`
}

/** `relayer`: the transaction's gas refund pays the relayer (its fee), which the list and the
 * warning name so. `wallet`: the member's own Safe, their Winterlock Wallet, which the lines call
 * "your wallet". `onState`: where the estimate stands, for the screen's signing button
 * (withoutEstimate). */
export function BalanceChanges(props: { chain: number; safe: Address; tx: SafeTx; relayer?: boolean; wallet?: boolean; onState?: (s: EstimateState) => void }) {
  const app = useApp()
  const key = txKey(props.chain, props.safe, props.tx)
  const [est, setEst] = useState<Estimate | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [host, setHost] = useState<string | null>(null)

  // once per quote: the key changes only with the transaction's fields
  useEffect(() => {
    let live = true
    setEst(null)
    setError(null)
    ;(async () => {
      try {
        const ctx = await ctxFor(app.env.db, props.chain)
        if (live) setHost(hostOf(ctx.rpcUrl))
        const e = await estimate(ctx, props.safe, props.tx)
        if (live) setEst(e)
        // the tokens it moves are tokens the Safe deals with: its screens show what it holds of them
        noteTokens(app.env.db, props.chain, props.safe, tokensMoved(e)).catch(() => {})
      } catch (e) {
        if (live) setError(short(e))
      }
    })()
    return () => {
      live = false
    }
  }, [key])

  const s = est?.simulation
  const it = props.wallet ? 'your wallet' : 'the Safe'
  const fee = props.relayer ? 'the relayer’s fee' : 'the gas refund'
  const amber = !!error || s?.kind === 'not-run' || s?.kind === 'checked' || (s?.kind === 'ran' && !s.success)
  const state = error ? 'error' : !s ? 'running' : s.kind === 'ran' ? (s.success ? 'ran' : 'fails') : s.kind
  const tried = s?.kind === 'not-run' || s?.kind === 'checked' ? (s.tried ?? []) : []
  useEffect(() => props.onState?.(state), [state])
  // what the endpoint answered, in the fold: the methods tried, or its error
  const answered = tried.length > 0 ? tried : error ? [error] : []
  // the endpoint can't run it, or didn't answer: another one can (Settings, Networks, which says
  // whether the endpoint in use can)
  const endpoint = s?.kind === 'checked' || (s?.kind === 'not-run' && !!s.endpoint)
  const chainName = chainById(props.chain).name
  const toSettings = (
    <a href="#/settings/networks" data-testid="balance-changes-settings">
      {TEXTS.settings}
    </a>
  )
  // the most the transaction pays for its sending: a line of the list (refundOf)
  const most = refundOf(props.tx)
  const refund = most && most.amount > 0n ? most : null
  // who the fee's line pays, for the lines that say what moves apart from it
  const feeTo = refund ? (props.relayer ? 'relayer' : 'refund') : undefined
  // the allowances its calls set, read from the calls: listed unless the call fails (#80)
  const allowances = est && !(s?.kind === 'ran' && !s.success) ? approvalsIn(props.tx) : []
  return (
    <div
      data-testid="balance-changes"
      data-state={state}
      data-method={s?.kind === 'ran' ? s.method : undefined}
      class={`note${amber ? ' note--pending' : ''}`}
    >
      <p>
        <strong>
          <Term tip={TEXTS.titleTip}>{BALANCE_CHANGES_TITLE}</Term>
        </strong>
      </p>
      {state === 'running' && <p class="t-muted t-small">Running it on the chain’s current state…</p>}
      {error && (
        <p class="t-small" data-testid="balance-changes-not-run" data-endpoint="down">
          <span class="state-mark state-mark--chip state-mark--pending">{TEXTS.noEstimate}</span> {TEXTS.endpointDown(chainName, host ?? 'the RPC')}
          {toSettings}.
        </p>
      )}
      {s?.kind === 'used' && <p class="t-muted t-small">Not simulated: nonce {String(s.nonce)} is used already.</p>}
      {s?.kind === 'not-run' && !s.endpoint && (
        <p class="t-small" data-testid="balance-changes-not-run">
          <span class="state-mark state-mark--chip state-mark--pending">{TEXTS.noEstimate}</span> At {est!.host}: {s.reason}. What it would move isn’t known.
        </p>
      )}
      {endpoint && (
        <p class="t-small" data-testid="balance-changes-not-run" data-endpoint="no-methods" data-checked={s.kind === 'checked' ? (s.success ? 'passes' : 'fails') : undefined}>
          <span class="state-mark state-mark--chip state-mark--pending">{TEXTS.noEstimate}</span>{' '}
          <Term tip={TEXTS.endpoint(chainName, est!.host)}>{TEXTS.endpointShort}</Term>
          {TEXTS.chooseAnother}
          {toSettings}.
          {s.kind === 'checked' && (
            <>
              {' '}
              {s.success ? (
                TEXTS.checkedOk(it)
              ) : (
                <strong class="cautionline" data-testid="balance-changes-fails">
                  {TEXTS.checkedFails(it, s.reason)}
                </strong>
              )}
              {s.behind ? TEXTS.behindChecked : ''}
            </>
          )}
        </p>
      )}
      {answered.length > 0 && !lean() && (
        <details data-testid="balance-changes-answered">
          <summary class="t-small t-muted">{TEXTS.answered}</summary>
          <ul class="t-small t-muted">
            {answered.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </details>
      )}
      {s?.kind === 'ran' && !s.success && (
        <p class="t-small cautionline" data-testid="balance-changes-fails" data-fee={feeTo}>
          {TEXTS.fails(s.reason, !!refund)}
        </p>
      )}
      {s?.kind === 'ran' && (s.success ? s.moves.length > 0 || !!refund : !!refund) && (
        <ul class="t-small moves" data-testid="balance-changes-list">
          {/* a call that fails moves nothing: only the fee's line */}
          {(s.success ? s.moves : []).flatMap((m) =>
            (
              [
                ['out', m.out],
                ['in', m.in],
              ] as const
            )
              .filter(([, v]) => v > 0n)
              .map(([dir, v]) => (
                <li key={`${assetKey(m.asset)} ${dir}`} data-testid="balance-change" data-dir={dir} data-asset={assetKey(m.asset)} data-amount={v.toString()}>
                  <strong class="mono">
                    {dir === 'out' ? '−' : '+'}
                    <AmountOf a={m.asset} amount={v} tokens={est!.tokens} round={dir === 'out' ? 'up' : 'down'} />
                  </strong>{' '}
                  {dir === 'out' ? `leaves ${it}` : `enters ${it}`}
                  {m.asset.kind !== 'eth' && (
                    <span class="t-muted">
                      {' '}
                      ({TEXTS.token} <ShortAddr value={m.asset.token} />)
                    </span>
                  )}
                </li>
              )),
          )}
          {refund && (
            <li data-testid="balance-change-fee" data-dir="out" data-asset={assetKey(refund.asset)} data-amount={refund.amount.toString()} data-to={props.relayer ? 'relayer' : 'refund'}>
              <strong class="mono">
                −<AmountOf a={refund.asset} amount={refund.amount} tokens={est!.tokens} round="fee" />
              </strong>{' '}
              {props.relayer ? (
                TEXTS.feeToRelayer
              ) : (
                <>
                  {TEXTS.feeToRefund} <ShortAddr value={props.tx.refundReceiver} />
                </>
              )}
            </li>
          )}
        </ul>
      )}
      {s?.kind === 'ran' && s.success && s.moves.length === 0 && (
        <p class="t-small" data-testid="balance-changes-none" data-fee={feeTo}>
          {TEXTS.none(!!refund)}
        </p>
      )}
      {allowances.length > 0 && (
        <ul class="t-small moves" data-testid="balance-changes-allowances">
          {allowances.map((a, i) => (
            <AllowanceLine key={i} a={a} tokens={est!.tokens} held={est!.held} it={it} />
          ))}
        </ul>
      )}
      {est?.outflows
        .filter((o) => o.share?.large)
        .map((o) => (
          <p
            key={o.key}
            class="error t-small"
            data-testid="large-outflow"
            data-asset={o.key}
            data-percent={o.share!.percent}
            data-refund={o.refund?.toString()}
            data-fee-only={o.feeOnly ? 'yes' : undefined}
          >
            {o.feeOnly
              ? props.relayer
                ? o.share!.percent === 100
                  ? `Large fee: the relayer’s fee can take all of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`
                  : `Large fee: the relayer’s fee is up to ${o.share!.percent}% of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`
                : o.share!.percent === 100
                  ? `Large gas refund: it can take all of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`
                  : `Large gas refund: it is up to ${o.share!.percent}% of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`
              : o.refund
                ? o.share!.percent === 100
                  ? `Large outflow: with ${fee}, it can send out all of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`
                  : `Large outflow: with ${fee}, it sends out up to ${o.share!.percent}% of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`
                : `Large outflow: it sends out ${o.share!.percent === 100 ? 'all' : `${o.share!.percent}%`} of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`}
          </p>
        ))}
      {s?.kind === 'ran' && !lean() && (
        <details data-testid="balance-changes-how">
          <summary class="t-small t-muted">{TEXTS.how}</summary>
          {/* what is listed and what isn't; the rest one more click away (#96) */}
          <p class="t-muted t-small" data-testid="balance-changes-listed">
            {TEXTS.howListed}
            {s.behind ? TEXTS.howBehind : ''}
          </p>
          <details data-testid="balance-changes-run">
            <summary class="t-small t-muted">{TEXTS.howMore}</summary>
            <p class="t-muted t-small">
              {TEXTS.howChain}
              {TEXTS.howAllowances}
              {TEXTS.howNames}
              {TEXTS.howRun(it, s.method, est!.host)}
            </p>
          </details>
        </details>
      )}
    </div>
  )
}
