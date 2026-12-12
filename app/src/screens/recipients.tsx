// The recipient checks in the Send screen (lib/recipients.ts), the address book's place in it and
// in Settings, and HoldGate: a hold button in place of an action while a warning stands.

import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { useApp } from '../app'
import { short } from '../lib/chain'
import { parseAddress } from '../lib/flows'
import { type BookEntry, LOOK_ALIKE_ENDS, NAME_MAX, type RecipientCheck, addressBook, bookLookAlikes, putBookEntry, removeBookEntry } from '../lib/recipients'
import { ErrorLine, HoldButton, Panel } from '../ui'

/** The sentences this file adds (#70), in one place for the wording read. */
const TEXTS = {
  /** data-testid="recipient-pending": next to a first transfer's notice, the pending transactions
   * with an owner's valid signature that pay the same address */
  pendingTo: (nonces: number[], wallet: boolean) => {
    const at = [...new Set(nonces)]
    const where = at.length === 1 ? `nonce ${at[0]}` : `nonces ${at.slice(0, -1).join(', ')} and ${at[at.length - 1]}`
    const owner = wallet ? 'your owner' : 'an owner'
    return nonces.length === 1 ? `The transaction pending at ${where}, signed by ${owner}, also pays this address.` : `${nonces.length} transactions pending at ${where}, each signed by ${owner}, also pay this address.`
  },
}

/** `children` (an action's button), or while `need`, a hold button that does the same. */
export function HoldGate(props: { need: boolean; label: string; onDone: () => void; testid?: string; children: ComponentChildren }) {
  if (!props.need) return <>{props.children}</>
  return <HoldButton label={props.label} onDone={props.onDone} testid={props.testid} tone="danger" />
}

/** `x` with the characters where it differs from `y` (case aside) marked. */
function marked(x: string, y: string) {
  return [...x].map((ch, i) => (i >= 2 && ch.toLowerCase() !== y[i]?.toLowerCase() ? <mark key={i}>{ch}</mark> : ch))
}

/** Two addresses one under the other, their differences marked. */
function Compare(props: { a: string; aLabel: string; b: string; bLabel: string }) {
  return (
    <div class="small" data-testid="look-alike-compare">
      <div>
        {props.aLabel}: <code>{marked(props.a, props.b)}</code>
      </div>
      <div>
        {props.bLabel}: <code>{marked(props.b, props.a)}</code>
      </div>
    </div>
  )
}

/** How a look-alike matches: its ends, or a few characters. */
function howAlike(k: { lead: number; trail: number; differ: number }): string {
  return k.lead >= LOOK_ALIKE_ENDS && k.trail >= LOOK_ALIKE_ENDS
    ? `the first ${k.lead} characters after 0x and the last ${k.trail} are the same, but it is another address.`
    : `only ${k.differ} of their 40 characters after 0x ${k.differ === 1 ? 'differs' : 'differ'}.`
}

/** What the checks found about a transfer's recipient, on the review before signing; `away`: why
 * they couldn't run; `ethTaken`: an ETH transfer whose Safe's call went through when it was run
 * before the review; `wallet`: from the member's own Safe, "your wallet" in the lines; `pending`:
 * the nonces of pending transactions with an owner's valid signature that pay it too. */
export function RecipientNotes(props: { check: RecipientCheck | null; away?: string | null; what: 'ETH' | 'tokens'; ethTaken?: boolean; wallet?: boolean; pending?: number[] }) {
  const app = useApp()
  const c = props.check
  const [name, setName] = useState('')
  const [added, setAdded] = useState<BookEntry | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!c)
    return props.away ? (
      <p class="error small" data-testid="recipient-checks-away">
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

  return (
    <div data-testid="recipient-checks">
      {c.lookAlikes.map((k) => (
        <div key={k.address} class="error small" data-testid="look-alike" data-address={k.address}>
          <p>
            This address only looks like {k.label}: {howAlike(k)} It may be a typing error, or an address someone made so that you copy it by mistake. Compare every character before you send.
          </p>
          <Compare a={c.to} aLabel="Recipient" b={k.address} bLabel="Known" />
        </div>
      ))}
      {c.known && c.known.kind !== 'sent' && (
        <p class="small" data-testid="recipient-known">
          This address is {c.known.label}.
        </p>
      )}
      {c.unrecognised && (
        <p class="error small" data-testid="recipient-contract" data-what={props.what}>
          The recipient is a contract that Winterlock couldn’t recognise as a wallet (a Safe, an ERC-4337 account or an account with an EIP-7702 delegation).{' '}
          {props.what === 'tokens'
            ? 'A contract can’t refuse tokens: if it has no code to send them on, they stay there for good.'
            : props.ethTaken
              ? 'It took the ETH in a test run of the transfer, but if it has no code to send it on, the ETH stays there for good.'
              : 'If it takes the ETH but has no code to send it on, the ETH stays there for good.'}
        </p>
      )}
      {c.codeAway && (
        <p class="error small" data-testid="recipient-code-away">
          Whether the recipient is a contract couldn’t be read: {c.codeAway}.
        </p>
      )}
      {c.historyAway && (
        <p class="error small" data-testid="recipient-history-away">
          {props.wallet ? 'Your wallet’s' : 'This Safe’s'} executed transfers in the relayer’s queue weren’t read ({c.historyAway}), so the look-alike check compared fewer addresses.
        </p>
      )}
      {c.firstTime &&
        (added ? (
          <p class="small" data-testid="book-added">
            Added to your address book{added.name ? ` as “${added.name}”` : ''}.
          </p>
        ) : (
          <div data-testid="first-time">
            <p class="small">
              A first transfer to this address, as far as this browser knows: it isn’t in your address book, this browser signed no transfer to it
              {c.historyAway ? '.' : `, and ${props.wallet ? 'your wallet’s' : 'this Safe’s'} executed transfers at the relayer show none.`}
            </p>
            {!!props.pending?.length && (
              <p class="small" data-testid="recipient-pending" data-n={props.pending.length} data-nonces={[...new Set(props.pending)].join(' ')}>
                {TEXTS.pendingTo(props.pending, !!props.wallet)}
              </p>
            )}
            {c.lookAlikes.length === 0 && (
            <div class="actions row">
              <input data-testid="book-name" autocomplete="off" maxLength={NAME_MAX} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder="Name (optional)" />
              <button type="button" class="secondary" data-testid="book-add" onClick={add}>
                Add to address book
              </button>
            </div>
            )}
            <ErrorLine error={error} />
          </div>
        ))}
    </div>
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
      <p class="small">Addresses you send to, with names you give them. The New transfer screen suggests them, and warns when a recipient only looks like one of them. They stay in this browser.</p>
      {book?.length === 0 && <p class="muted small">None yet.</p>}
      {book?.map((e) => (
        <p key={e.address} class="small row" data-testid="book-entry" data-address={e.address}>
          <span>
            {e.name && <strong>{e.name}</strong>} <code>{e.address}</code>
          </span>{' '}
          <button
            type="button"
            class="secondary"
            data-testid="book-remove"
            onClick={async () => {
              await removeBookEntry(app.env.db, e.address)
              setK(k + 1)
            }}
          >
            Remove
          </button>
        </p>
      ))}
      <form class="actions" onSubmit={add}>
        <input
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
        <input data-testid="book-name-input" autocomplete="off" maxLength={NAME_MAX} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder="Name (optional)" />
        {alike ? (
          <HoldButton label="Hold to add it anyway" tone="danger" testid="book-save-anyway" onDone={() => put(true)} />
        ) : (
          <button type="submit" class="secondary" data-testid="book-save">
            Add to address book
          </button>
        )}
      </form>
      {alike?.found.map((k) => (
        <div key={k.address} class="error small" data-testid="book-look-alike" data-address={k.address}>
          <p>
            This address only looks like {k.label}: {howAlike(k)} It may be a typing error, or an address someone made so that you copy it by mistake. Compare every character before you add
            it: an address in the book is never compared again.
          </p>
          <Compare a={alike.to} aLabel="New" b={k.address} bLabel="Known" />
        </div>
      ))}
      <ErrorLine error={error} />
    </Panel>
  )
}
