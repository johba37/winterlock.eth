// Approvals on the transaction screens (lib/approvals.ts): what a call or a permit lets someone
// take from the Safe, an unlimited amount said in words; the amount of a dapp's approval changed
// before signing; a site's permit shown as the approval it is, with its two dates labelled. The
// member's own Safe is "your wallet" (#80).

import { useEffect, useState } from 'preact/hooks'
import { type Address, isAddressEqual } from 'viem'
import { useApp } from '../app'
import { type Approval, PERMIT2, type Permit, approvalOf, approvalWarnings, editable, isUnlimited, maxAmount, permitTokens, permitUnlimited, permitWarnings, when, withAmount } from '../lib/approvals'
import { ctxFor } from '../lib/chain'
import { tokenInfo } from '../lib/flows'
import { type Call, fmtOut, parseUnits } from '../lib/safe'
import { ShortAddr } from '../ui'

type Tokens = Record<string, { symbol: string; decimals: number }>

/** The sentences #80 and #81 changed or added here, in one place (wl-market reads them). `it`:
 * "your wallet" or "the Safe". */
export const TEXTS = {
  /** an approval's or a permit's "from …" (data-testid="tx-summary", "permit") */
  from: (it: string) => `from ${it}`,
  /** setApprovalForAll's line (data-testid="tx-summary" data-approval="all") */
  holds: (it: string) => `that ${it} holds`,
  /** the permits' two dates, labelled (data-testid="permit-dates"): "{label}: {value}" */
  allowanceEnds: 'The allowance ends',
  signatureUntil: (who: string) => `The ${who} can use the signature`,
  /** the signature's value where it has a deadline (data-testid="permit-signature-until") */
  until: (date: string) => `until ${date}`,
  /** an EIP-2612 or DAI allowance has no end of its own (data-testid="permit-allowance-ends") */
  noEnd: 'never on its own (it stays until it is changed)',
  /** Permit2's expiration 0 (data-testid="permit-allowance-ends") */
  sameBlock: 'in the block that sets it (expiration 0)',
  /** DAI's expiry 0 (data-testid="permit-signature-until") */
  anyTime: 'at any time (expiry 0: it has no end)',
  /** a Permit2 transfer permit's allowance (data-testid="permit-allowance-ends") */
  oneTransfer: 'after one transfer',
  /** Permit2 batches with more than one end: after each token (data-testid="permit-detail") */
  detailEnds: (date: string) => `, until ${date}`,
  /** an unlimited permit (data-testid="permit-no-change"); `who`: "site" or "dapp" */
  noChange: (who: string) => `The ${who} uses the signature with the amount it asked for, so the amount can’t be changed here. If you don’t want to allow an unlimited amount, reject it.`,
  /** the button that puts the site's amount back, link-style (data-testid="approval-reset") */
  reset: 'Use the requested amount',
}

/** A spender or operator: its address, and Permit2's name where it is Permit2. */
function Who(props: { a: Address }) {
  return (
    <>
      <code>{props.a}</code>
      {isAddressEqual(props.a, PERMIT2) && ' (Permit2)'}
    </>
  )
}

/** An amount of a token: unlimited in words, else in the token's units where known. */
function amountText(amount: bigint, token: Address, tokens: Tokens): string {
  const t = tokens[token.toLowerCase()]
  if (isUnlimited(amount)) return `an unlimited amount of ${t ? t.symbol : 'the token'}`
  // what the spender can take at most: rounded up (lib/amounts.ts)
  return t ? `${fmtOut(amount, t.decimals)} ${t.symbol}` : `${amount} units of the token`
}

/** The token's address after its symbol, short, the whole of it on hover (#76, #81). */
function TokenNote(props: { token: Address }) {
  return (
    <span class="t-muted t-small">
      {' '}
      (token <ShortAddr value={props.token} />)
    </span>
  )
}

/** What an approval call lets its spender do, for the decoder's 'allowance' and 'approval' kinds.
 * `wallet`: the Safe is the member's own, "your wallet". */
export function ApprovalLine(props: { approval: Approval; tokens: Tokens; wallet?: boolean }) {
  const a = props.approval
  const it = props.wallet ? 'your wallet' : 'the Safe'
  if (a.kind === 'all')
    return (
      <p data-testid="tx-summary" data-approval="all" data-unlimited={a.approved ? 'yes' : 'no'}>
        {a.approved ? (
          <>
            Allow <Who a={a.operator} /> to transfer every item of the collection <code>{a.collection}</code> {TEXTS.holds(it)} (setApprovalForAll)
          </>
        ) : (
          <>
            Withdraw the approval of <Who a={a.operator} /> for every item of the collection <code>{a.collection}</code> (setApprovalForAll)
          </>
        )}
      </p>
    )
  const amount = <strong data-testid="approval-amount">{amountText(a.amount, a.token, props.tokens)}</strong>
  const unlimited = isUnlimited(a.amount) ? 'yes' : 'no'
  if (a.kind === 'permit2')
    return (
      <p data-testid="tx-summary" data-approval="permit2" data-unlimited={unlimited}>
        Allow <Who a={a.spender} /> to take {amount} {TEXTS.from(it)} through Permit2, {a.expiration === 0n ? 'only within the block that sets it (expiration 0)' : `until ${when(a.expiration)}`} (Permit2’s approve)
        <TokenNote token={a.token} />
      </p>
    )
  return (
    <p data-testid="tx-summary" data-approval={a.how} data-unlimited={a.how === 'decrease' ? 'no' : unlimited}>
      {a.how === 'approve' &&
        (a.amount === 0n ? (
          <>
            Set the allowance of <Who a={a.spender} /> to 0: it may take none of the token
          </>
        ) : (
          <>
            Allow <Who a={a.spender} /> to take {amount} {TEXTS.from(it)}
          </>
        ))}
      {a.how === 'increase' && (
        <>
          Allow <Who a={a.spender} /> to take {amount} more {TEXTS.from(it)} (increaseAllowance)
        </>
      )}
      {a.how === 'decrease' && (
        <>
          Lower the allowance of <Who a={a.spender} /> by {amount} (decreaseAllowance)
        </>
      )}
      <TokenNote token={a.token} />
    </p>
  )
}

/** The red warning of an approval call (an unlimited amount, a whole collection), first, before
 * the button that changes the amount (#80). Its words for "the Safe" (approvalWarnings without `it`)
 * are what decode gives: the screen leaves those out of its other warnings (notApproval). */
export function ApprovalWarnings(props: { call: Call; wallet?: boolean }) {
  const a = approvalOf(props.call)
  if (!a) return null
  return (
    <>
      {approvalWarnings(a, props.wallet ? 'your wallet' : 'the Safe').map((w) => (
        <p key={w} class="error t-small" data-testid="approval-warning">
          {w}
        </p>
      ))}
    </>
  )
}

/** Whether a warning of decode's isn't the approval's own, which ApprovalWarnings shows. */
export const notApproval = (call: Call) => {
  const a = approvalOf(call)
  const own = a ? approvalWarnings(a) : []
  return (w: string) => !own.includes(w)
}

/**
 * A dapp's approve, increaseAllowance or Permit2 approve: the member may change its amount before
 * anything is signed. The call's data is encoded again in this browser with the new amount; the
 * dapp learns of it from the transaction it gets back. `original`: the call as the dapp asked.
 */
export function ApprovalEdit(props: { call: Call; original: Call; tokens: Tokens; disabled: boolean; onEdit: (c: Call) => void }) {
  const a = approvalOf(props.call)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  if (!editable(a)) return null
  const most = maxAmount(a)
  const t = props.tokens[a.token.toLowerCase()]
  const changed = props.call.data.toLowerCase() !== props.original.data.toLowerCase()
  const asked = approvalOf(props.original)

  function apply(e: Event) {
    e.preventDefault()
    try {
      const amount = parseUnits(draft, t ? t.decimals : 0)
      if (amount > most) throw new Error('That amount is larger than the call can carry.')
      props.onEdit(withAmount(props.call, amount))
      setOpen(false)
      setError(null)
    } catch (x) {
      setError(x instanceof Error ? x.message : String(x))
    }
  }

  return (
    <div data-testid="approval-edit" data-changed={changed ? 'yes' : 'no'}>
      {changed && editable(asked) && (
        <p class="t-small" data-testid="approval-changed">
          You changed the amount. The {isUnlimited(asked.amount) ? 'request asked for an unlimited amount' : `request asked for ${amountText(asked.amount, asked.token, props.tokens)}`}.
        </p>
      )}
      {open ? (
        <form class="actions" onSubmit={apply}>
          <label>
            The amount {t ? `in ${t.symbol}` : 'in the token’s smallest units'}
            <input class="input" data-testid="approval-amount-input" inputMode="decimal" autocomplete="off" value={draft} onInput={(e) => setDraft((e.target as HTMLInputElement).value)} placeholder="0" />
          </label>
          {error && (
            <p class="error t-small" data-testid="approval-edit-error">
              {error}
            </p>
          )}
          <div class="actions row">
            <button class="btn btn--primary" type="submit" data-testid="approval-apply" disabled={props.disabled}>
              Use this amount
            </button>
            <button type="button" class="btn btn--secondary" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div class="actions row">
          <button type="button" class="btn btn--secondary" data-testid="approval-change" disabled={props.disabled} onClick={() => setOpen(true)}>
            Change the amount
          </button>
          {changed && (
            <button type="button" class="btn btn--quiet" data-testid="approval-reset" disabled={props.disabled} onClick={() => props.onEdit(props.original)}>
              {TEXTS.reset}
            </button>
          )}
        </div>
      )}
      <p class="t-muted t-small">A new amount changes only the call’s amount, here in this browser. With a lower amount the site’s next step may fail, or it asks again. The relayer then quotes the transaction again before you sign.</p>
    </div>
  )
}

/** Token symbols and decimals for a permit, read from the chain. */
function usePermitTokens(chain: number, p: Permit): Tokens {
  const app = useApp()
  const [tokens, setTokens] = useState<Tokens>({})
  useEffect(() => {
    let live = true
    ;(async () => {
      const ctx = await ctxFor(app.env.db, chain)
      for (const t of permitTokens(p)) {
        try {
          const info = await tokenInfo(ctx, t)
          if (live) setTokens((x) => ({ ...x, [t.toLowerCase()]: info }))
        } catch {
          /* shown raw */
        }
      }
    })().catch(() => {})
    return () => {
      live = false
    }
  }, [])
  return tokens
}

/** A permit's dates, labelled (#80): when the allowance it sets ends, and until when the site can
 * use the signature (its deadline; 'any' for DAI's expiry 0). `allowance` is undefined where each
 * token has its own end (a Permit2 batch). */
function PermitDates(props: { allowance?: string; signature: bigint | 'any'; who: string }) {
  const any = props.signature === 'any'
  return (
    <div class="t-small" data-testid="permit-dates">
      {props.allowance !== undefined && (
        <p>
          <span class="t-muted">{TEXTS.allowanceEnds}:</span> <strong data-testid="permit-allowance-ends">{props.allowance}</strong>
        </p>
      )}
      <p>
        <span class="t-muted">{TEXTS.signatureUntil(props.who)}:</span>{' '}
        <strong data-testid="permit-signature-until" style={any ? undefined : { whiteSpace: 'nowrap' }}>
          {props.signature === 'any' ? TEXTS.anyTime : TEXTS.until(when(props.signature))}
        </strong>
      </p>
    </div>
  )
}

/** A site's typed data that is a permit: the approval it gives, once its signature is used. One
 * summary, its two dates labelled (#80); the typed data itself is in the fold under it
 * (screens/typed-message.tsx). `wallet`: the site's Safe is the member's own, "your wallet". */
export function PermitView(props: { permit: Permit; chain: number; safe: Address; wallet?: boolean; who?: 'site' | 'dapp' }) {
  const p = props.permit
  const tokens = usePermitTokens(props.chain, p)
  const it = props.wallet ? 'your wallet' : 'the Safe'
  const warnings = permitWarnings(p, props.safe, props.wallet)
  const unlimited = permitUnlimited(p)
  const ends = (e: bigint) => (e === 0n ? TEXTS.sameBlock : when(e))
  // a Permit2 allowance: one end for all its tokens, or one after each
  const oneEnd = p.kind === 'permit2' && new Set(p.details.map((d) => d.expiration)).size === 1
  return (
    <div data-testid="permit" data-kind={p.kind} data-unlimited={unlimited ? 'yes' : 'no'} style={{ display: 'grid', gap: '0.5rem' }}>
      {p.kind === 'eip2612' && (
        <>
          <p>
            <strong>A permit (EIP-2612).</strong> It allows <Who a={p.spender} /> to take <strong>{amountText(p.value, p.token, tokens)}</strong>
            <TokenNote token={p.token} /> {TEXTS.from(it)}.
          </p>
          <PermitDates allowance={TEXTS.noEnd} signature={p.deadline} who={props.who ?? 'site'} />
        </>
      )}
      {p.kind === 'dai' && (
        <>
          <p>
            <strong>A permit (DAI’s).</strong>{' '}
            {p.allowed ? (
              <>
                It allows <Who a={p.spender} /> to take <strong>{amountText(2n ** 256n - 1n, p.token, tokens)}</strong>
                <TokenNote token={p.token} /> {TEXTS.from(it)}.
              </>
            ) : (
              <>
                It withdraws the allowance of <Who a={p.spender} />
                <TokenNote token={p.token} />.
              </>
            )}
          </p>
          <PermitDates allowance={p.allowed ? TEXTS.noEnd : undefined} signature={p.expiry === 0n ? 'any' : p.expiry} who={props.who ?? 'site'} />
        </>
      )}
      {p.kind === 'permit2' && (
        <>
          <p>
            <strong>A permit for Permit2.</strong> It allows <Who a={p.spender} /> to take {TEXTS.from(it)} through Permit2:
          </p>
          <ul class="t-small">
            {p.details.map((d, i) => (
              <li key={i} data-testid="permit-detail">
                <strong>{amountText(d.amount, d.token, tokens)}</strong>
                <TokenNote token={d.token} />
                {!oneEnd && TEXTS.detailEnds(ends(d.expiration))}
              </li>
            ))}
          </ul>
          <PermitDates allowance={oneEnd ? ends(p.details[0].expiration) : undefined} signature={p.sigDeadline} who={props.who ?? 'site'} />
        </>
      )}
      {p.kind === 'permit2-transfer' && (
        <>
          <p>
            <strong>A transfer permit for Permit2.</strong> It allows <Who a={p.spender} /> to take {TEXTS.from(it)} once:
          </p>
          <ul class="t-small">
            {p.permitted.map((x, i) => (
              <li key={i} data-testid="permit-detail">
                up to <strong>{amountText(x.amount, x.token, tokens)}</strong>
                <TokenNote token={x.token} />
              </li>
            ))}
          </ul>
          <PermitDates allowance={TEXTS.oneTransfer} signature={p.deadline} who={props.who ?? 'site'} />
          {p.witness && <p class="t-small">With more data ({p.witness}), which the spender’s contract checks: it is in the typed data below.</p>}
        </>
      )}
      {warnings.map((w) => (
        <p key={w} class="error t-small" data-testid="permit-warning">
          {w}
        </p>
      ))}
      {unlimited && (
        <p class="t-small" data-testid="permit-no-change">
          {TEXTS.noChange(props.who ?? 'site')}
        </p>
      )}
      <p class="t-muted t-small">
        A permit is a signature, not a transaction: once signed, it can be used until its deadline without asking you again, and no queue shows it.
        {(p.kind === 'eip2612' || p.kind === 'dai') && ' Many tokens take a permit only from an ordinary account’s key and refuse a Safe’s signature.'}
      </p>
    </div>
  )
}
