// The recipient checks in the Send screen (lib/recipients.ts), the address book's place in it and
// in Settings, and HoldGate: a hold button in place of an action while a warning stands.

import { type ComponentChildren, Fragment } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { getAddress } from 'viem'
import { useApp } from '../app'
import { short } from '../lib/chain'
import { parseAddress } from '../lib/flows'
import { type TokenAt, TEXTS as WALLET_TEXTS, suggestToken } from '../lib/recipient-wallets'
import { type BookEntry, NAME_MAX, type RecipientCheck, TEXTS as CHECK_TEXTS, addressBook, addressGroups, bookLookAlikes, howAlike, putBookEntry, removeBookEntry } from '../lib/recipients'
import { ErrorLine, HoldButton, Panel } from '../ui'

export const TEXTS = {
  /** a first transfer, when no red warning is shown */
  firstTime: 'A first transfer to this address, as far as Winterlock knows.',
  /** a contract that isn't recognised as a wallet: the warning, and the kinds it knows in a fold */
  contract: 'The recipient is a contract that Winterlock doesn’t recognise as a wallet.',
  contractEthTaken: 'It took the ETH in a test run, but if it can’t send ETH on, the ETH stays there forever.',
  contractEth: 'If it takes the ETH but can’t send it on, the ETH stays there forever.',
  contractTokens: 'A contract can’t refuse tokens: if it can’t send them on, they stay there forever.',
  kindsSummary: 'Which wallets Winterlock recognises',
  kinds: 'A Safe, an ERC-4337 account and an EIP-7702 account (an ordinary account with delegated code). This contract answers as none of them. It may still be a wallet of another kind, or a contract made to pass funds on: Winterlock can’t tell.',
  /** above a look-alike's comparison, which shows both addresses in lower case: where the case
   * changes from the address under the field */
  caseNote: 'Shown in lower case: upper and lower case don’t change an address.',
  /** the address-book offer, folded: for an address, and for such a contract under its warning */
  bookSummary: 'Add this address to your address book',
  bookContractSummary: 'Add this contract to your address book',
  bookContract: 'A name in your address book doesn’t make it a wallet: Winterlock still warns that it is a contract.',
  /** data-testid="recipient-pending": next to a first transfer's notice, the pending transactions
   * with an owner's valid signature that pay the same address */
  pendingTo: (nonces: number[], wallet: boolean) => {
    const at = [...new Set(nonces)]
    const where = at.length === 1 ? `nonce ${at[0]}` : `nonces ${at.slice(0, -1).join(', ')} and ${at[at.length - 1]}`
    const owner = wallet ? 'your Winterlock signer' : 'a signer'
    return nonces.length === 1 ? `The transaction pending at ${where}, signed by ${owner}, also pays this address.` : `${nonces.length} transactions pending at ${where}, each signed by ${owner}, also pay this address.`
  },
}

/** `children` (an action's button), or while `need`, a hold button that does the same. */
export function HoldGate(props: { need: boolean; label: string; onDone: () => void; testid?: string; children: ComponentChildren }) {
  if (!props.need) return <>{props.children}</>
  return <HoldButton label={props.label} onDone={props.onDone} testid={props.testid} tone="danger" />
}

/** An address in groups of 4 hex digits, the first and last 8 in bold (lib/recipients.ts,
 * addressGroups); a line breaks only between groups. With `other`, it is compared with that address:
 * in lower case, as the check compares them (the checksum's capitals would look like differences),
 * the characters where they differ marked, and the middle isn't dimmed. */
export function GroupedAddress(props: { address: string; other?: string }) {
  const o = props.other ? getAddress(props.other).slice(2).toLowerCase() : null
  return (
    <code class="grouped" data-case={o ? 'lower' : 'checksum'}>
      {addressGroups(props.address).map((g, n) => {
        const chars = [...(o ? g.text.toLowerCase() : g.text)].map((ch, i) => (o && ch !== o[g.at + i] ? <mark key={i}>{ch}</mark> : ch))
        return (
          <Fragment key={g.at}>
            {n > 0 && ' '}
            <span class="group">
              {n === 0 && <span class="dim">0x</span>}
              {g.bold ? <strong>{chars}</strong> : o ? chars : <span class="dim">{chars}</span>}
            </span>
          </Fragment>
        )
      })}
    </code>
  )
}

/** A transfer's recipient under the address field: grouped as the look-alike warning speaks of it. */
export function RecipientAddress(props: { address: string; testid?: string }) {
  return (
    <p class="owner-address" data-testid={props.testid} data-value={getAddress(props.address)}>
      <GroupedAddress address={props.address} />
    </p>
  )
}

/** Two addresses one under the other, grouped, in lower case, their differences marked. */
function Compare(props: { a: string; aLabel: string; b: string; bLabel: string }) {
  return (
    <div class="t-small" data-testid="look-alike-compare">
      {/* where the case changes from the address under the field: said first (#98) */}
      <div class="t-muted" data-testid="case-note">
        {TEXTS.caseNote}
      </div>
      <div>
        {props.aLabel}: <GroupedAddress address={props.a} other={props.b} />
      </div>
      <div>
        {props.bLabel}: <GroupedAddress address={props.b} other={props.a} />
      </div>
    </div>
  )
}

/** What the checks found about a transfer's recipient, on the review before signing; `away`: why
 * they couldn't run; `ethTaken`: an ETH transfer whose Safe's call went through when it was run
 * before the review; `wallet`: from the member's own Safe, "your wallet" in the lines; `listed`: a
 * warning list names the recipient or the token (its warning comes first, above these notes);
 * `pending`: the nonces of pending transactions with an owner's valid signature that pay it too. */
export function RecipientNotes(props: { check: RecipientCheck | null; away?: string | null; what: 'ETH' | 'tokens'; ethTaken?: boolean; wallet?: boolean; listed?: boolean; pending?: number[] }) {
  const app = useApp()
  const c = props.check
  const [name, setName] = useState('')
  const [added, setAdded] = useState<BookEntry | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!c)
    return props.away ? (
      <p class="error t-small" data-testid="recipient-checks-away">
        The recipient checks couldn’t run: {props.away}. Compare the address yourself.
      </p>
    ) : null

  async function add() {
    try {
      setAdded(await putBookEntry(app.env.db, c!.to, name))
      setError(null)
    } catch (e) {
      setError(short(e))
    }
  }

  // a red warning (a look-alike, a listing, a contract) says enough: no first-time note; a
  // look-alike or a listed address isn't offered for the address book while its warning stands,
  // nor is a token's contract
  const red = c.lookAlikes.length > 0 || !!props.listed || c.unrecognised
  const offerBook = c.lookAlikes.length === 0 && !props.listed && !c.token
  const contractCase = props.what === 'tokens' ? 'tokens' : props.ethTaken ? 'eth-taken' : 'eth'
  const bookOffer = (
    <div class="actions row" data-testid="book-offer">
      <input class="input" data-testid="book-name" autocomplete="off" maxLength={NAME_MAX} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder="Name (optional)" />
      <button type="button" class="btn btn--secondary" data-testid="book-add" onClick={add}>
        Add to address book
      </button>
    </div>
  )

  return (
    <div data-testid="recipient-checks">
      {c.lookAlikes.map((k) => (
        <div key={k.address} class="error t-small" data-testid="look-alike" data-address={k.address} data-lead={k.lead} data-trail={k.trail} data-differ={k.differ}>
          <p>{CHECK_TEXTS.lookAlike(k.label, howAlike(k))}</p>
          <Compare a={c.to} aLabel="Recipient" b={k.address} bLabel="Known" />
        </div>
      ))}
      {c.known && c.known.kind !== 'sent' && (
        <p class="t-small" data-testid="recipient-known" data-kind={c.known.kind}>
          This address is {c.known.label}.
        </p>
      )}
      {c.unrecognised && (
        <div data-testid="recipient-contract" data-what={props.what} data-case={contractCase}>
          <p class="error t-small">
            {TEXTS.contract} {contractCase === 'tokens' ? TEXTS.contractTokens : contractCase === 'eth-taken' ? TEXTS.contractEthTaken : TEXTS.contractEth}
          </p>
          {/* a token's contract (lib/recipient-wallets.ts, tokenAt): the member may have meant to send the token */}
          {c.token && (
            <p class="t-small" data-testid="recipient-token" data-symbol={c.token.symbol ?? ''} data-app-knows={String(c.token.appKnows)} data-held={String(c.token.held > 0n)}>
              {WALLET_TEXTS.tokenContract(c.token)}
              {suggestToken(c.token) && ` ${WALLET_TEXTS.chooseToken(c.token)}`}
            </p>
          )}
          <details class="t-small" data-testid="recipient-contract-kinds">
            <summary>{TEXTS.kindsSummary}</summary>
            <p>{TEXTS.kinds}</p>
          </details>
        </div>
      )}
      {c.codeAway && (
        <p class="error t-small" data-testid="recipient-code-away">
          Whether the recipient is a contract couldn’t be read: {c.codeAway}.
        </p>
      )}
      {c.historyAway && (
        <p class="error t-small" data-testid="recipient-history-away">
          {props.wallet ? 'Your wallet’s' : 'This Safe’s'} executed transfers in the relayer’s queue weren’t read ({c.historyAway}), so the look-alike check compared fewer addresses.
        </p>
      )}
      {c.firstTime &&
        (added ? (
          <p class="t-small" data-testid="book-added" data-name={added.name}>
            Added to your address book{added.name ? ` as “${added.name}”` : ''}.
          </p>
        ) : (
          <>
            {/* a pending transaction an owner signed pays it already: that note says enough (#93) */}
            {!red && !props.pending?.length && (
              <p class="t-small" data-testid="first-time">
                {TEXTS.firstTime}
              </p>
            )}
            {!!props.pending?.length && (
              <p class="t-small" data-testid="recipient-pending" data-n={props.pending.length} data-nonces={[...new Set(props.pending)].join(' ')}>
                {TEXTS.pendingTo(props.pending, !!props.wallet)}
              </p>
            )}
            {/* folded, so that the button stays within reach (#93); a contract's says what a name
                doesn't do, so the offer doesn't read as vouching for it under its warning */}
            {offerBook && (
              <details data-testid="book-offer-fold" data-what={c.unrecognised ? 'contract' : 'address'}>
                <summary class="t-small">{c.unrecognised ? TEXTS.bookContractSummary : TEXTS.bookSummary}</summary>
                <div class="spaced">
                  {c.unrecognised && <p class="t-small">{TEXTS.bookContract}</p>}
                  {bookOffer}
                </div>
              </details>
            )}
            <ErrorLine error={error} />
          </>
        ))}
    </div>
  )
}

/** Under the form's refusal of ETH to a token's contract (lib/recipient-wallets.ts, TokenRefused):
 * a button that switches the form to that token. */
export function TokenInstead(props: { token: TokenAt; onSwitch: () => void }) {
  return (
    <button type="button" class="btn btn--secondary" data-testid="send-token-instead" data-token={props.token.address} data-app-knows={String(props.token.appKnows)} onClick={props.onSwitch}>
      {WALLET_TEXTS.sendInstead(props.token)}
    </button>
  )
}

/** Suggestions from the address book for an address field: give the field `list={id}`. */
export function AddressBookOptions(props: { id: string }) {
  const app = useApp()
  const [book, setBook] = useState<BookEntry[]>([])
  useEffect(() => {
    addressBook(app.env.db)
      .then(setBook)
      .catch(() => setBook([]))
  }, [])
  return (
    <datalist id={props.id}>
      {book.map((e) => (
        <option key={e.address} value={e.address} label={e.name || undefined} />
      ))}
    </datalist>
  )
}

/** The address book in Settings: its entries, one to add, one to remove. */
export function AddressBookSetting() {
  const app = useApp()
  const [book, setBook] = useState<BookEntry[] | null>(null)
  const [k, setK] = useState(0)
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  // look-alikes of the address being added, shown until the member holds to add it anyway
  const [alike, setAlike] = useState<{ to: string; found: Awaited<ReturnType<typeof bookLookAlikes>> } | null>(null)
  useEffect(() => {
    addressBook(app.env.db).then(setBook)
  }, [k])

  async function put(anyway: boolean) {
    try {
      const a = parseAddress(address)
      if (!anyway) {
        const found = await bookLookAlikes(app.env.db, a)
        if (found.length) return setAlike({ to: a, found })
      }
      await putBookEntry(app.env.db, a, name)
      setAddress('')
      setName('')
      setAlike(null)
      setError(null)
      setK(k + 1)
    } catch (err) {
      setError(short(err))
    }
  }

  async function add(e: Event) {
    e.preventDefault()
    await put(false)
  }

  return (
    <Panel title="Address book" testid="address-book">
      <p class="t-small">Addresses you send to, with names you give them. The New transfer screen suggests them, and warns when a recipient only looks like one of them. They stay in this browser.</p>
      {book?.length === 0 && <p class="t-muted t-small">None yet.</p>}
      {book?.map((e) => (
        <div key={e.address} class="t-small book-entry" data-testid="book-entry" data-address={e.address}>
          <p>
            {e.name && (
              <>
                <strong>{e.name}</strong>
                <br />
              </>
            )}
            <code>{e.address}</code>
          </p>
          <button
            type="button"
            class="btn btn--secondary"
            data-testid="book-remove"
            onClick={async () => {
              await removeBookEntry(app.env.db, e.address)
              setK(k + 1)
            }}
          >
            Remove
          </button>
        </div>
      ))}
      <form class="actions" onSubmit={add}>
        <input class="input"
          data-testid="book-address-input"
          autocomplete="off"
          spellcheck={false}
          value={address}
          onInput={(e) => {
            setAddress((e.target as HTMLInputElement).value)
            setAlike(null)
          }}
          placeholder="0x…"
        />
        <input class="input" data-testid="book-name-input" autocomplete="off" maxLength={NAME_MAX} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder="Name (optional)" />
        {/* the warning above the hold that answers it */}
        {alike?.found.map((k) => (
          <div key={k.address} class="error t-small" data-testid="book-look-alike" data-address={k.address} data-lead={k.lead} data-trail={k.trail} data-differ={k.differ}>
            <p>{CHECK_TEXTS.bookLookAlike(k.label, howAlike(k))}</p>
            <Compare a={alike.to} aLabel="New" b={k.address} bLabel="Known" />
          </div>
        ))}
        {alike ? (
          <HoldButton label="Hold to add it anyway" tone="danger" testid="book-save-anyway" onDone={() => put(true)} />
        ) : (
          <button type="submit" class="btn btn--secondary" data-testid="book-save">
            Add to address book
          </button>
        )}
      </form>
      <ErrorLine error={error} />
    </Panel>
  )
}
