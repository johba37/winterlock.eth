// The recipient checks in the Send screen (lib/recipients.ts), the address book's place in it and
// in Settings, and HoldGate: a hold button in place of an action while a warning stands.

import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { useApp } from '../app'
import { short } from '../lib/chain'
import { parseAddress } from '../lib/flows'
import { type BookEntry, LOOK_ALIKE_ENDS, NAME_MAX, type RecipientCheck, addressBook, putBookEntry, removeBookEntry } from '../lib/recipients'
import { ErrorLine, HoldButton, Panel } from '../ui'

/** `children` (an action's button), or while `need`, a hold button that does the same. */
export function HoldGate(props: { need: boolean; label: string; onDone: () => void; testid?: string; children: ComponentChildren }) {
  if (!props.need) return <>{props.children}</>
  return <HoldButton label={props.label} onDone={props.onDone} testid={props.testid} tone="danger" />
}

/** What the checks found about a transfer's recipient, on the review before signing. */
export function RecipientNotes(props: { check: RecipientCheck | null; what: 'ETH' | 'tokens' }) {
  const app = useApp()
  const c = props.check
  const [name, setName] = useState('')
  const [added, setAdded] = useState<BookEntry | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!c) return null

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
        <p key={k.address} class="error small" data-testid="look-alike" data-address={k.address}>
          This address only looks like {k.label}, <code>{k.address}</code>:{' '}
          {k.lead >= LOOK_ALIKE_ENDS && k.trail >= LOOK_ALIKE_ENDS ? `the first ${k.lead} characters after 0x and the last ${k.trail} are the same, but it is another address.` : `only ${k.differ} of their 40 characters after 0x differ.`} Look-alike
          addresses are made to be copied by mistake: compare every character before you send.
        </p>
      ))}
      {c.known && c.known.kind !== 'sent' && (
        <p class="small" data-testid="recipient-known">
          It is {c.known.label}.
        </p>
      )}
      {c.contract && (
        <p class="error small" data-testid="recipient-contract">
          The recipient is a contract, not an ordinary account. If it isn’t made to take {props.what}, what you send may stay there for good.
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
              A first transfer to this address: it isn’t in your address book, and this browser knows of no earlier transfer from your Safes to it.
              {c.historyAway ? ` The Safe’s earlier transfers in the relayer’s queue weren’t checked: ${c.historyAway}` : ''}
            </p>
            <div class="actions row">
              <input data-testid="book-name" autocomplete="off" maxLength={NAME_MAX} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder="Name (optional)" />
              <button type="button" class="secondary" data-testid="book-add" onClick={add}>
                Add to address book
              </button>
            </div>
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
  useEffect(() => {
    addressBook(app.env.db).then(setBook)
  }, [k])

  async function add(e: Event) {
    e.preventDefault()
    try {
      await putBookEntry(app.env.db, parseAddress(address), name)
      setAddress('')
      setName('')
      setError(null)
      setK(k + 1)
    } catch (err) {
      setError(short(err))
    }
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
        <input data-testid="book-address-input" autocomplete="off" spellcheck={false} value={address} onInput={(e) => setAddress((e.target as HTMLInputElement).value)} placeholder="0x…" />
        <input data-testid="book-name-input" autocomplete="off" maxLength={NAME_MAX} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder="Name (optional)" />
        <button type="submit" class="secondary" data-testid="book-save">
          Add to address book
        </button>
      </form>
      <ErrorLine error={error} />
    </Panel>
  )
}
