// Approvals on the transaction screens (lib/approvals.ts): what a call or a permit lets someone
// take from the Safe, an unlimited amount said in words (the largest numbers, or more than the
// token's total supply: unlimitedBy, #89); the amount of a dapp's approval changed before signing;
// a site's permit shown as the approval it is, with its two dates labelled, and a line where it
// allows more than the Safe holds now. The member's own Safe is "your wallet" (#80). The spender
// is named as a transfer's recipient is (#92 point 1, #87 point 1): the recipient checks
// (lib/recipients.ts, checkRecipient: the member's address book and Safes, look-alikes of them, and
// whether it has code), its name in the registry, its ENS name, and the warning lists.

import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress, isAddressEqual } from 'viem'
import { useApp } from '../app'
import {
  type AmountKind,
  type Approval,
  TEXTS as APPROVAL_TEXTS,
  PERMIT2,
  type Permit,
  amountKind,
  approvalOf,
  approvalUnlimited,
  approvalWarnings,
  editable,
  maxAmount,
  moreThanHeld,
  permitAmounts,
  permitTokens,
  permitUnlimited,
  permitWarnings,
  suppliesIn,
  unlimitedBy,
  when,
  withAmount,
} from '../lib/approvals'
import { balanceBefore } from '../lib/balance-changes'
import { ctxFor, short } from '../lib/chain'
import { ENS_RESOLVER, ensName } from '../lib/ens'
import { registry, registryName, registryOwner } from '../lib/erc7730'
import { tokenInfo } from '../lib/flows'
import { type RecipientCheck, addressBook, checkRecipient, howAlike } from '../lib/recipients'
import { type Call, fmtOut, parseUnits } from '../lib/safe'
import { ShortAddr, summaryClass } from '../ui'
import { TEXTS as READABLE_TEXTS } from './readable'
import { Compare } from './recipients'
import { useListHits } from './warning-lists'

/** Tokens' symbols and decimals by address in lower case, and their totalSupply() where it was read. */
export type Tokens = Record<string, { symbol: string; decimals: number; supply?: bigint }>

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
  /** a permit's one line before the buttons (#92 point 3): a limited permit's (data-testid="permit-line"),
   * the rest in the signature's fold (PermitFacts) */
  permitIs: 'A permit is a signature, not a transaction: once signed, it can be used until its deadline without asking you again.',
  /** in the signature's fold (data-testid="permit-facts"), after permitIs where the line in view is noChange */
  noQueue: 'No queue shows it, since it isn’t a transaction.',
  ownerKey: 'Many tokens take a permit only from an ordinary account’s key and refuse a Safe’s signature.',
  /** an unlimited permit's one line before the buttons, in place of permitIs (data-testid="permit-no-change");
   * `who`: "site" or "dapp" */
  noChange: (who: string) => `The ${who} uses the signature with the amount it asked for, so the amount can’t be changed here. If you don’t want to allow an unlimited amount, reject it.`,
  /** under "Change the amount" (data-testid="approval-edit-note", #92 point 4); `who`: "site" or "dapp" */
  editNote: (who: string) =>
    `A new amount replaces only the amount the ${who} asked for, here in this browser. With a lower amount the ${who}’s next step may fail, or it asks again. The relayer then quotes the transaction again before you sign.`,
  /** the button that puts the site's amount back, link-style (data-testid="approval-reset") */
  reset: 'Use the requested amount',
  /** an amount above the token's totalSupply() (#89; data-testid="approval-amount", "permit",
   * "permit-detail", data-unlimited-by="supply") */
  practically: (symbol: string) => `a practically unlimited amount of ${symbol} (more than all of this token that exists)`,
  /** the line under an approval's or a permit's summary (#92 point 1, #87 point 1;
   * data-testid="spender", data-source): the spender's name and where it comes from. `role`:
   * "spender", or "operator" for setApprovalForAll. Its name, where it has one, is also in the
   * summary, before its short address (data-testid="spender-name"). */
  known: (role: Role, label: string) => `The ${role} is ${label}.`,
  inRegistry: (role: Role, name: string, owner?: string) => `The ${role} is ${name}${READABLE_TEXTS.inRegistry(owner)}.`,
  ens: (role: Role, name: string, also: boolean) => `${also ? 'Its' : `The ${role}’s`} ENS name is ${name}, which whoever controls the address chooses.`,
  permit2: (role: Role) => `The ${role} is Permit2: Winterlock knows its address.`,
  noName: (role: Role, ens: boolean) =>
    `Winterlock knows no name for the ${role}: it isn’t in your address book or the registry${ens ? ', and it has no ENS name' : ''}.`,
  /** after the name, what the address is (data-code) */
  account: 'It has no code: an ordinary account, so whoever holds its key can use the allowance.',
  contract: 'It is a contract: its code decides what it does with the allowance.',
  wallet: { safe: 'It is a Safe.', erc4337: 'It is an ERC-4337 account.', eip7702: 'It is an ordinary account with delegated code (EIP-7702).' },
  codeAway: (why: string) => `Whether it is a contract couldn’t be read (${why}).`,
  /** the checks didn't run (data-testid="spender-away") */
  away: (role: Role, why: string) => `The checks on the ${role} couldn’t run (${why}). Compare its address yourself.`,
  /** an address the member knows that the spender only looks like (data-testid="spender-look-alike");
   * `how` from lib/recipients.ts, howAlike */
  lookAlike: (role: Role, label: string, how: string) =>
    `The ${role} only looks like ${label}: ${how} An address can be made to look like one you know. Compare every character before you sign.`,
  /** a warning list names it (data-testid="spender-listed"); the list's own warning is above */
  listed: (role: Role, list: string, date: string) => `The ${role} is on the ${list} warning list (this copy of the list is from ${date}).`,
}

type Role = 'spender' | 'operator'

/** What Winterlock knows of a spender or operator (#92 point 1, #87 point 1). `check`: the recipient
 * checks (lib/recipients.ts); `book`: its name in the address book; `ens`: its ENS name, `ensHere`
 * whether the chain has ENS; `reg`: its name in the registry. */
interface Spender {
  check?: RecipientCheck
  away?: string
  book?: string
  ens: string | null
  ensHere: boolean
  reg?: { name: string; owner?: string }
}

/** A spender's checks and names, over the chain's RPC; null until read, and where no chain or Safe
 * is given (a list of transactions) or no owner is set up. */
function useSpender(chain: number | undefined, safe: Address | undefined, spender: Address): Spender | null {
  const app = useApp()
  const owner = app.adminDevice?.owner
  const [found, setFound] = useState<Spender | null>(null)
  useEffect(() => {
    setFound(null)
    if (chain === undefined || !safe || !owner) return
    let live = true
    ;(async () => {
      const reg = await registry().catch(() => null)
      const name = reg ? registryName(reg, chain, spender) : undefined
      const out: Spender = { ens: null, ensHere: !!ENS_RESOLVER[chain], ...(name ? { reg: { name, owner: registryOwner(reg!, chain, spender) } } : {}) }
      try {
        const ctx = await ctxFor(app.env.db, chain)
        const [check, ens, book] = await Promise.all([
          checkRecipient(app.env, ctx, { chain, safe, owner: getAddress(owner), to: spender }),
          ensName(ctx, spender).catch(() => null),
          addressBook(app.env.db).then(
            (b) => b.find((e) => isAddressEqual(e.address, spender))?.name || undefined,
            () => undefined,
          ),
        ])
        Object.assign(out, { check, ens, book })
      } catch (e) {
        out.away = short(e)
      }
      if (live) setFound(out)
    })()
    return () => {
      live = false
    }
  }, [chain, safe, owner, spender])
  return found
}

/** The spender's name in the summary, from the member's own records first, then the registry, ENS,
 * and Permit2's address; undefined when none is known. */
function nameOf(a: Address, s: Spender | null): string | undefined {
  const k = s?.check?.known
  if (k?.kind === 'own') return k.label
  if (k?.kind === 'book' && s?.book) return `“${s.book}”`
  return s?.reg?.name ?? s?.ens ?? (isAddressEqual(a, PERMIT2) ? 'Permit2' : undefined)
}

/** A spender or operator in a summary: its name where one is known (nameOf), and its short address,
 * the whole of it on hover. */
function Who(props: { a: Address; s: Spender | null }) {
  const name = nameOf(props.a, props.s)
  return name ? (
    <>
      <strong data-testid="spender-name">{name}</strong> (<ShortAddr value={props.a} />)
    </>
  ) : (
    <ShortAddr value={props.a} />
  )
}

/** Under a summary: the spender's name and where it comes from, or that none is known, and what the
 * address is; a look-alike of an address the member knows, and a listing, in red. The recipient
 * checks' (lib/recipients.ts) and the warning lists' findings, said of a spender. */
function SpenderNotes(props: { a: Address; s: Spender | null; role: Role }) {
  const { hits } = useListHits(null, [props.a])
  const s = props.s
  if (!s) return null
  const { role } = props
  if (s.away)
    return (
      <p class="error t-small" data-testid="spender-away">
        {TEXTS.away(role, s.away)}
      </p>
    )
  const c = s.check!
  const k = c.known?.kind === 'sent' ? undefined : c.known
  const source = k ? k.kind : s.reg ? 'registry' : s.ens ? 'ens' : isAddressEqual(props.a, PERMIT2) ? 'permit2' : 'none'
  const name = k
    ? TEXTS.known(role, k.label)
    : s.reg
      ? `${TEXTS.inRegistry(role, s.reg.name, s.reg.owner)}${s.ens ? ` ${TEXTS.ens(role, s.ens, true)}` : ''}`
      : s.ens
        ? TEXTS.ens(role, s.ens, false)
        : source === 'permit2'
          ? TEXTS.permit2(role)
          : TEXTS.noName(role, s.ensHere)
  // what the address is: the member's own accounts need no word
  const code = k?.kind === 'own' ? 'own' : c.codeAway ? 'away' : !c.code ? 'account' : (c.wallet ?? 'contract')
  const words: Record<string, string> = { own: '', away: TEXTS.codeAway(c.codeAway ?? ''), account: TEXTS.account, contract: TEXTS.contract, ...TEXTS.wallet }
  const what = words[code] ?? TEXTS.contract
  const label = role === 'spender' ? 'Spender' : 'Operator'
  return (
    <div class="t-small" data-testid="spender" data-address={props.a} data-source={source} data-code={code}>
      {c.lookAlikes.map((x) => (
        <div key={x.address} class="error" data-testid="spender-look-alike" data-address={x.address}>
          <p>{TEXTS.lookAlike(role, x.label, howAlike(x))}</p>
          <Compare a={props.a} aLabel={label} b={x.address} bLabel="Known" />
        </div>
      ))}
      {(hits ?? []).map((h) => (
        <p key={`${h.list.name}${h.entry}`} class="error" data-testid="spender-listed">
          {TEXTS.listed(role, h.list.name, h.list.date)}
        </p>
      ))}
      <p>
        {name}
        {what && ` ${what}`}
      </p>
    </div>
  )
}

/** An amount of a token: unlimited in words (unlimitedBy, with the token's supply where it was
 * read), else in the token's units where known. */
function amountText(amount: bigint, token: Address, tokens: Tokens, kind: AmountKind): string {
  const t = tokens[token.toLowerCase()]
  const by = unlimitedBy(amount, kind, t?.supply)
  if (by === 'max') return `an unlimited amount of ${t ? t.symbol : 'the token'}`
  if (by === 'supply') return TEXTS.practically(t ? t.symbol : 'the token')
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
 * `wallet`: the Safe is the member's own, "your wallet". With `chain` and `safe`, the spender is
 * checked and named under the summary (SpenderNotes). `lead`: Describe's. */
export function ApprovalLine(props: { approval: Approval; tokens: Tokens; wallet?: boolean; chain?: number; safe?: Address; lead?: boolean }) {
  const a = props.approval
  const it = props.wallet ? 'your wallet' : 'the Safe'
  const spender = a.kind === 'all' ? a.operator : a.spender
  const s = useSpender(props.chain, props.safe, spender)
  const notes = props.chain !== undefined && <SpenderNotes a={spender} s={s} role={a.kind === 'all' ? 'operator' : 'spender'} />
  const cls = summaryClass(props.lead)
  if (a.kind === 'all')
    return (
      <>
        <div class={cls} data-testid="tx-summary" data-approval="all" data-unlimited={a.approved ? 'yes' : 'no'}>
          <p>
            {a.approved ? (
              <>
                Allow <Who a={a.operator} s={s} /> to transfer every item of the collection <code>{a.collection}</code> {TEXTS.holds(it)} (setApprovalForAll)
              </>
            ) : (
              <>
                Withdraw the approval of <Who a={a.operator} s={s} /> for every item of the collection <code>{a.collection}</code> (setApprovalForAll)
              </>
            )}
          </p>
        </div>
        {notes}
      </>
    )
  // a decrease's amount in words too ("by an unlimited amount"), though it only lowers the allowance
  const amount = <strong data-testid="approval-amount">{amountText(a.amount, a.token, props.tokens, a.kind === 'permit2' ? 'permit2' : 'token')}</strong>
  const by = approvalUnlimited(a, suppliesIn(props.tokens))
  const unlimited = by ? 'yes' : 'no'
  const who = <Who a={a.spender} s={s} />
  if (a.kind === 'permit2')
    return (
      <>
        <div class={cls} data-testid="tx-summary" data-approval="permit2" data-unlimited={unlimited} data-unlimited-by={by}>
          <p>
            Allow {who} to take {amount} {TEXTS.from(it)} through Permit2, {a.expiration === 0n ? 'only within the block that sets it (expiration 0)' : `until ${when(a.expiration)}`} (Permit2’s approve)
            <TokenNote token={a.token} />
          </p>
        </div>
        {notes}
      </>
    )
  return (
    <>
      <div class={cls} data-testid="tx-summary" data-approval={a.how} data-unlimited={unlimited} data-unlimited-by={by}>
        <p>
          {a.how === 'approve' &&
            (a.amount === 0n ? (
              <>Set the allowance of {who} to 0: it may take none of the token</>
            ) : (
              <>
                Allow {who} to take {amount} {TEXTS.from(it)}
              </>
            ))}
          {a.how === 'increase' && (
            <>
              Allow {who} to take {amount} more {TEXTS.from(it)} (increaseAllowance)
            </>
          )}
          {a.how === 'decrease' && (
            <>
              Lower the allowance of {who} by {amount} (decreaseAllowance)
            </>
          )}
          <TokenNote token={a.token} />
        </p>
      </div>
      {notes}
    </>
  )
}

/** The red warning of an approval call (an unlimited amount, a whole collection), first, before
 * the button that changes the amount (#80). Its words for "the Safe" (approvalWarnings without `it`)
 * are what decode gives with the same supplies: the screen leaves those out of its other warnings
 * (notApproval). */
export function ApprovalWarnings(props: { call: Call; tokens: Tokens; wallet?: boolean }) {
  const a = approvalOf(props.call)
  if (!a) return null
  return (
    <>
      {approvalWarnings(a, props.wallet ? 'your wallet' : 'the Safe', suppliesIn(props.tokens)).map((w) => (
        <p key={w} class="error t-small" data-testid="approval-warning">
          {w}
        </p>
      ))}
    </>
  )
}

/** Whether a warning of decode's isn't the approval's own, which ApprovalWarnings shows: decode is
 * given the same supplies (`tokens`). */
export const notApproval = (call: Call, tokens: Tokens) => {
  const a = approvalOf(call)
  const own = a ? approvalWarnings(a, 'the Safe', suppliesIn(tokens)) : []
  return (w: string) => !own.includes(w)
}

/**
 * A dapp's approve, increaseAllowance or Permit2 approve: the member may change its amount before
 * anything is signed. The call's data is encoded again in this browser with the new amount; the
 * dapp learns of it from the transaction it gets back. `original`: the call as the dapp asked;
 * `who`: "site" or "dapp", as the screen calls it.
 */
export function ApprovalEdit(props: { call: Call; original: Call; tokens: Tokens; disabled: boolean; who?: 'site' | 'dapp'; onEdit: (c: Call) => void }) {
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
          You changed the amount. The{' '}
          {approvalUnlimited(asked, suppliesIn(props.tokens)) === 'max' ? 'request asked for an unlimited amount' : `request asked for ${amountText(asked.amount, asked.token, props.tokens, amountKind(asked))}`}.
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
      <p class="t-muted t-small" data-testid="approval-edit-note">
        {TEXTS.editNote(props.who ?? 'site')}
      </p>
    </div>
  )
}

/** What the screen reads of a permit's tokens: symbols, decimals and totalSupply() (`tokens`), and
 * what the Safe holds of each now (`held`), by address in lower case, each where it answered.
 * `settled`: every read has answered or failed. Until then a permit isn't offered to sign, since
 * whether it is unlimited in practice isn't known yet (#89). */
export interface PermitReads {
  tokens: Tokens
  held: Record<string, bigint>
  settled: boolean
}

/** A permit's reads (PermitReads), from the chain's RPC; none for a message that isn't a permit. */
export function usePermitReads(chain: number, safe: Address, p: Permit | undefined): PermitReads {
  const app = useApp()
  const [reads, setReads] = useState<PermitReads>({ tokens: {}, held: {}, settled: !p })
  const key = p ? permitTokens(p).join() : ''
  useEffect(() => {
    if (!p) return
    let live = true
    ;(async () => {
      const tokens: Tokens = {}
      const held: Record<string, bigint> = {}
      try {
        const ctx = await ctxFor(app.env.db, chain)
        const each = [...new Set(permitTokens(p).map((t) => t.toLowerCase()))]
        await Promise.all(
          each.map(async (k) => {
            const token = getAddress(k)
            const [info, h] = await Promise.all([tokenInfo(ctx, token).catch(() => null), balanceBefore(ctx, safe, { kind: 'erc20', token })])
            if (info) tokens[k] = info
            if (h !== null) held[k] = h
          }),
        )
      } catch {
        /* shown raw, and unlimited only at the largest numbers */
      }
      if (live) setReads({ tokens, held, settled: true })
    })()
    return () => {
      live = false
    }
  }, [chain, safe, key])
  return reads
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
export function PermitView(props: { permit: Permit; chain: number; safe: Address; reads: PermitReads; wallet?: boolean; who?: 'site' | 'dapp' }) {
  const p = props.permit
  const { tokens, held } = props.reads
  const supplyOf = suppliesIn(tokens)
  const s = useSpender(props.chain, props.safe, p.spender)
  const who = <Who a={p.spender} s={s} />
  const notes = <SpenderNotes a={p.spender} s={s} role="spender" />
  const it = props.wallet ? 'your wallet' : 'the Safe'
  const warnings = permitWarnings(p, props.safe, props.wallet, supplyOf)
  const unlimited = permitUnlimited(p, supplyOf)
  // how: the largest numbers, or more than exists (#89); DAI's all-or-nothing counts as the largest
  const bys = permitAmounts(p).map((x) => unlimitedBy(x.amount, x.kind, supplyOf(x.token)))
  const by = p.kind === 'dai' ? (p.allowed ? 'max' : undefined) : bys.includes('max') ? 'max' : bys.includes('supply') ? 'supply' : undefined
  // more than the Safe holds now, where that was read: one line, no hold (#89)
  const aboveHeld = (amount: bigint, token: Address, kind: AmountKind) =>
    moreThanHeld(amount, kind, held[token.toLowerCase()], supplyOf(token)) && (
      <span class="t-small" style={{ display: 'block' }} data-testid="permit-above-held" data-token={token}>
        {APPROVAL_TEXTS.aboveHeld(it)}
      </span>
    )
  const ends = (e: bigint) => (e === 0n ? TEXTS.sameBlock : when(e))
  // a Permit2 allowance: one end for all its tokens, or one after each
  const oneEnd = p.kind === 'permit2' && new Set(p.details.map((d) => d.expiration)).size === 1
  return (
    <div data-testid="permit" data-kind={p.kind} data-unlimited={unlimited ? 'yes' : 'no'} data-unlimited-by={by} style={{ display: 'grid', gap: '0.5rem' }}>
      {p.kind === 'eip2612' && (
        <>
          <p>
            <strong>A permit (EIP-2612).</strong> It allows {who} to take <strong>{amountText(p.value, p.token, tokens, 'token')}</strong>
            <TokenNote token={p.token} /> {TEXTS.from(it)}.{aboveHeld(p.value, p.token, 'token')}
          </p>
          {notes}
          <PermitDates allowance={TEXTS.noEnd} signature={p.deadline} who={props.who ?? 'site'} />
        </>
      )}
      {p.kind === 'dai' && (
        <>
          <p>
            <strong>A permit (DAI’s).</strong>{' '}
            {p.allowed ? (
              <>
                It allows {who} to take <strong>{amountText(2n ** 256n - 1n, p.token, tokens, 'token')}</strong>
                <TokenNote token={p.token} /> {TEXTS.from(it)}.
              </>
            ) : (
              <>
                It withdraws the allowance of {who}
                <TokenNote token={p.token} />.
              </>
            )}
          </p>
          {notes}
          <PermitDates allowance={p.allowed ? TEXTS.noEnd : undefined} signature={p.expiry === 0n ? 'any' : p.expiry} who={props.who ?? 'site'} />
        </>
      )}
      {p.kind === 'permit2' && (
        <>
          <p>
            <strong>A permit for Permit2.</strong> It allows {who} to take {TEXTS.from(it)} through Permit2:
          </p>
          <ul class="t-small">
            {p.details.map((d, i) => (
              <li key={i} data-testid="permit-detail">
                <strong>{amountText(d.amount, d.token, tokens, 'permit2')}</strong>
                <TokenNote token={d.token} />
                {!oneEnd && TEXTS.detailEnds(ends(d.expiration))}
                {aboveHeld(d.amount, d.token, 'permit2')}
              </li>
            ))}
          </ul>
          {notes}
          <PermitDates allowance={oneEnd ? ends(p.details[0].expiration) : undefined} signature={p.sigDeadline} who={props.who ?? 'site'} />
        </>
      )}
      {p.kind === 'permit2-transfer' && (
        <>
          <p>
            <strong>A transfer permit for Permit2.</strong> It allows {who} to take {TEXTS.from(it)} once:
          </p>
          <ul class="t-small">
            {p.permitted.map((x, i) => (
              <li key={i} data-testid="permit-detail">
                up to <strong>{amountText(x.amount, x.token, tokens, 'token')}</strong>
                <TokenNote token={x.token} />
                {aboveHeld(x.amount, x.token, 'token')}
              </li>
            ))}
          </ul>
          {notes}
          <PermitDates allowance={TEXTS.oneTransfer} signature={p.deadline} who={props.who ?? 'site'} />
          {p.witness && <p class="t-small">With more data ({p.witness}), which the spender’s contract checks: it is in the typed data below.</p>}
        </>
      )}
      {warnings.map((w) => (
        <p key={w} class="error t-small" data-testid="permit-warning">
          {w}
        </p>
      ))}
      {/* one line before the buttons, the rest in the signature's fold (PermitFacts, #92 point 3) */}
      {unlimited ? (
        <p class="t-small" data-testid="permit-no-change">
          {TEXTS.noChange(props.who ?? 'site')}
        </p>
      ) : (
        <p class="t-muted t-small" data-testid="permit-line">
          {TEXTS.permitIs}
        </p>
      )}
    </div>
  )
}

/** What a permit is, past PermitView's one line, in the signature's fold (screens/dapp-ask.tsx):
 * the whole of it where that line is the unlimited permit's. */
export function PermitFacts(props: { permit: Permit; reads: PermitReads }) {
  const p = props.permit
  const unlimited = permitUnlimited(p, suppliesIn(props.reads.tokens))
  return (
    <p data-testid="permit-facts">
      {unlimited && `${TEXTS.permitIs} `}
      {TEXTS.noQueue}
      {(p.kind === 'eip2612' || p.kind === 'dai') && ` ${TEXTS.ownerKey}`}
    </p>
  )
}
