// Approvals on the transaction screens (lib/approvals.ts): what a call or a permit lets someone
// take from the Safe, an unlimited amount said in words; the amount of a dapp's approval changed
// before signing; a site's permit shown as the approval it is.

import { useEffect, useState } from 'preact/hooks'
import { type Address, isAddressEqual } from 'viem'
import { useApp } from '../app'
import { type Approval, PERMIT2, type Permit, approvalOf, editable, isUnlimited, maxAmount, permitTokens, permitWarnings, when, withAmount } from '../lib/approvals'
import { ctxFor } from '../lib/chain'
import { tokenInfo } from '../lib/flows'
import { type Call, formatUnits, parseUnits } from '../lib/safe'

type Tokens = Record<string, { symbol: string; decimals: number }>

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
  return t ? `${formatUnits(amount, t.decimals)} ${t.symbol}` : `${amount} units of the token`
}

function TokenNote(props: { token: Address }) {
  return (
    <span class="muted small">
      {' '}
      (token <code>{props.token}</code>)
    </span>
  )
}

/** What an approval call lets its spender do, for the decoder's 'allowance' and 'approval' kinds. */
export function ApprovalLine(props: { approval: Approval; tokens: Tokens }) {
  const a = props.approval
  if (a.kind === 'all')
    return (
      <p data-testid="tx-summary" data-approval="all" data-unlimited={a.approved ? 'yes' : 'no'}>
        {a.approved ? (
          <>
            Allow <Who a={a.operator} /> to transfer every item of the collection <code>{a.collection}</code> that the Safe holds (setApprovalForAll)
          </>
        ) : (
          <>
            Withdraw the approval of <Who a={a.operator} /> for every item of the collection <code>{a.collection}</code> (setApprovalForAll)
          </>
        )}
      </p>
    )
  const amount = (
    <strong data-testid="approval-amount" data-amount={String(a.amount)} data-symbol={props.tokens[a.token.toLowerCase()]?.symbol}>
      {amountText(a.amount, a.token, props.tokens)}
    </strong>
  )
  const unlimited = isUnlimited(a.amount) ? 'yes' : 'no'
  if (a.kind === 'permit2')
    return (
      <p data-testid="tx-summary" data-approval="permit2" data-unlimited={unlimited} data-spender={a.spender}>
        Allow <Who a={a.spender} /> to take {amount} from the Safe through Permit2, {a.expiration === 0n ? 'only within the block that sets it (expiration 0)' : `until ${when(a.expiration)}`} (Permit2’s approve)
        <TokenNote token={a.token} />
      </p>
    )
  return (
    <p data-testid="tx-summary" data-approval={a.how} data-unlimited={a.how === 'decrease' ? 'no' : unlimited} data-spender={a.spender}>
      {a.how === 'approve' && (a.amount === 0n ? <>Set the allowance of <Who a={a.spender} /> to 0: it may take none of the token</> : <>Allow <Who a={a.spender} /> to take {amount} from the Safe</>)}
      {a.how === 'increase' && (
        <>
          Allow <Who a={a.spender} /> to take {amount} more from the Safe (increaseAllowance)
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
        <p class="small" data-testid="approval-changed" data-asked={isUnlimited(asked.amount) ? 'unlimited' : String(asked.amount)}>
          You changed the amount. The {isUnlimited(asked.amount) ? 'request asked for an unlimited amount' : `request asked for ${amountText(asked.amount, asked.token, props.tokens)}`}.
        </p>
      )}
      {open ? (
        <form class="actions" onSubmit={apply}>
          <label>
            The amount {t ? `in ${t.symbol}` : 'in the token’s smallest units'}
            <input data-testid="approval-amount-input" inputMode="decimal" autocomplete="off" value={draft} onInput={(e) => setDraft((e.target as HTMLInputElement).value)} placeholder="0" />
          </label>
          {error && (
            <p class="error small" data-testid="approval-edit-error">
              {error}
            </p>
          )}
          <div class="actions row">
            <button type="submit" data-testid="approval-apply" disabled={props.disabled}>
              Use this amount
            </button>
            <button type="button" class="secondary" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div class="actions row">
          <button type="button" class="secondary" data-testid="approval-change" disabled={props.disabled} onClick={() => setOpen(true)}>
            Change the amount
          </button>
          {changed && (
            <button type="button" class="secondary" data-testid="approval-reset" disabled={props.disabled} onClick={() => props.onEdit(props.original)}>
              Use the requested amount
            </button>
          )}
        </div>
      )}
      <p class="muted small">A new amount changes only the call’s amount, here in this browser. With a lower amount the site’s next step may fail, or it asks again. The relayer then quotes the transaction again before you sign.</p>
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

/** A site's typed data that is a permit: the approval it gives, once its signature is used. */
export function PermitView(props: { permit: Permit; chain: number; safe: Address }) {
  const p = props.permit
  const tokens = usePermitTokens(props.chain, p)
  const warnings = permitWarnings(p, props.safe)
  const unlimited = warnings.some((w) => w.startsWith('Unlimited')) ? 'yes' : 'no'
  return (
    <div data-testid="permit" data-kind={p.kind} data-unlimited={unlimited} data-spender={p.spender}>
      {p.kind === 'eip2612' && (
        <p>
          <strong>A permit (EIP-2612).</strong> It allows <Who a={p.spender} /> to take{' '}
          <strong data-testid="permit-amount" data-amount={String(p.value)} data-symbol={tokens[p.token.toLowerCase()]?.symbol}>
            {amountText(p.value, p.token, tokens)}
          </strong>{' '}
          from the Safe. The signature can be used until <span data-testid="permit-deadline" data-value={String(p.deadline)}>{when(p.deadline)}</span>; the allowance it sets stays until it is changed.
          <TokenNote token={p.token} />
        </p>
      )}
      {p.kind === 'dai' && (
        <p>
          <strong>A permit (DAI’s).</strong>{' '}
          {p.allowed ? (
            <>
              It allows <Who a={p.spender} /> to take <strong>{amountText(2n ** 256n - 1n, p.token, tokens)}</strong> from the Safe
            </>
          ) : (
            <>
              It withdraws the allowance of <Who a={p.spender} />
            </>
          )}
          . The signature can be used {p.expiry === 0n ? 'at any time (expiry 0)' : `until ${when(p.expiry)}`}
          {p.allowed ? '; the allowance it sets stays until it is changed.' : '.'}
          <TokenNote token={p.token} />
        </p>
      )}
      {p.kind === 'permit2' && (
        <div>
          <p>
            <strong>A permit for Permit2.</strong> It allows <Who a={p.spender} /> to take from the Safe through Permit2:
          </p>
          <ul class="small">
            {p.details.map((d, i) => (
              <li key={i}>
                <strong data-testid="permit-amount" data-amount={String(d.amount)} data-symbol={tokens[d.token.toLowerCase()]?.symbol}>
                  {amountText(d.amount, d.token, tokens)}
                </strong>
                , {d.expiration === 0n ? 'only within the block that sets it (expiration 0)' : `until ${when(d.expiration)}`}
                <TokenNote token={d.token} />
              </li>
            ))}
          </ul>
          <p class="small">The signature can be used until {when(p.sigDeadline)}.</p>
        </div>
      )}
      {p.kind === 'permit2-transfer' && (
        <div>
          <p>
            <strong>A transfer permit for Permit2.</strong> It allows <Who a={p.spender} /> to take from the Safe once, until {when(p.deadline)}:
          </p>
          <ul class="small">
            {p.permitted.map((x, i) => (
              <li key={i}>
                up to <strong>{amountText(x.amount, x.token, tokens)}</strong>
                <TokenNote token={x.token} />
              </li>
            ))}
          </ul>
          {p.witness && <p class="small">With more data ({p.witness}), which the spender’s contract checks: it is in the typed data below.</p>}
        </div>
      )}
      {warnings.map((w) => (
        <p key={w} class="error small" data-testid="permit-warning">
          {w}
        </p>
      ))}
      <p class="muted small">
        A permit is a signature, not a transaction: once signed, it can be used until its deadline without asking you again, and no queue shows it.
        {(p.kind === 'eip2612' || p.kind === 'dai') && ' Many tokens take a permit only from an ordinary account’s key and refuse a Safe’s signature.'}
      </p>
    </div>
  )
}
