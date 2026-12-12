// Replace and cancel at a Safe nonce (lib/replace.ts): this browser's one-time keys left at a
// pending transaction's nonce, the Replace button on its screen, the notice before a replacement
// or cancel is signed, and the choice of nonce for a new transfer.

import { useEffect, useState } from 'preact/hooks'
import type { Address } from 'viem'
import { useApp } from '../app'
import { short } from '../lib/chain'
import { type NonceChoices, type NonceOption, nonceChoices, refusal } from '../lib/replace'
import { go } from '../ui'

type Loaded<T> = { state: 'loading' } | { state: 'error'; error: string } | ({ state: 'ready' } & T)

/** The nonces a new transaction of this browser can take on the Safe (nonceChoices), read while
 * `on`, and again when `refresh` changes. */
function useChoices(chain: number, safe: Address, on: boolean, refresh: number): Loaded<{ choices: NonceChoices }> {
  const app = useApp()
  const [got, setGot] = useState<Loaded<{ choices: NonceChoices }>>({ state: 'loading' })
  useEffect(() => {
    if (!on || !app.adminDevice) return
    let live = true
    nonceChoices(app.env, app.adminDevice, chain, safe).then(
      (choices) => live && setGot({ state: 'ready', choices }),
      (e) => live && setGot({ state: 'error', error: short(e) }),
    )
    return () => {
      live = false
    }
  }, [on, refresh])
  return got
}

export type NonceKeys = Loaded<{ choices: NonceChoices; option: NonceOption | null }>

/** This browser's keys at `nonce` on the Safe, read again when `refresh` changes; nothing is read
 * while `nonce` is null. `option` is null for a nonce that is neither open nor the next free one. */
export function useNonceKeys(chain: number, safe: Address, nonce: number | null, refresh = 0): NonceKeys {
  const got = useChoices(chain, safe, nonce !== null, refresh)
  if (got.state !== 'ready') return got
  return { ...got, option: got.choices.options.find((o) => o.nonce === nonce) ?? null }
}

/** The keys left at the nonce, once they are known; null otherwise. */
export const leftAt = (k: NonceKeys): number | null => (k.state === 'ready' && k.option ? k.option.left : null)

/** Whether a cancel can go at the nonce: transactions that count are pending there (queue-trust.ts),
 * and this browser has a key left there. */
export const canCancel = (k: NonceKeys): boolean => k.state === 'ready' && !!k.option && !k.option.next && !!k.option.left

const keysWord = (n: number) => (n <= 0 ? 'no one-time keys' : `${n} one-time key${n === 1 ? '' : 's'}`)

/** On a pending transaction's screen: this browser's keys left at its nonce. `wallet`: the
 * member's own Safe, "your wallet" in the line. */
export function KeysLine(props: { keys: NonceKeys; nonce: number; wallet?: boolean }) {
  const n = props.nonce
  if (props.keys.state === 'error')
    return (
      <p class="t-small t-muted" data-testid="nonce-keys-error">
        This browser’s keys for nonce {n} can’t be read now, so it offers no replacement or cancel: {props.keys.error}
      </p>
    )
  if (props.keys.state !== 'ready' || !props.keys.option) return null
  const left = props.keys.option.left
  if (left === null)
    return (
      <p class="t-small t-muted" data-testid="nonce-keys" data-left="">
        Nonce {n} is outside this browser’s key tree for {props.wallet ? 'your wallet' : 'the Safe'}: it can’t sign there.
      </p>
    )
  return (
    <p class="t-small" data-testid="nonce-keys" data-left={left}>
      This browser has {keysWord(left)} left for nonce {n}
      {left >= 2 && '. Each new transaction it signs at this nonce (a confirmation, a replacement or a cancel) uses one.'}
      {left === 1 && ': it can sign one more transaction there, and no other after that.'}
      {left <= 0 && ': it can sign no other transaction there.'}
    </p>
  )
}

/** Before a replacement or cancel is signed: the keys left at its nonce, and whether this is the
 * last change. */
export function KeysNotice(props: { nonce: number; left: number }) {
  const n = props.nonce
  return (
    <p class={props.left >= 2 ? 't-small' : undefined} data-testid="keys-notice" data-left={props.left}>
      {props.left === 1 && (
        <>
          <span class="state-mark state-mark--chip state-mark--pending">last change</span>{' '}
        </>
      )}
      This browser has {keysWord(props.left)} left for nonce {n}
      {props.left >= 2 && '. Signing this uses one and leaves one.'}
      {props.left === 1 && `, and signing this uses it. After this, this browser can sign no other transaction at nonce ${n}.`}
      {props.left <= 0 && ': it can’t sign this.'}
    </p>
  )
}

/** On a pending transaction's screen: Replace, which opens a new transfer at its nonce, while
 * this browser has a key left there and the relayer's queue has room for another proposal. */
export function ReplaceAction(props: { chain: number; safe: Address; nonce: number; keys: NonceKeys }) {
  const k = props.keys
  if (k.state !== 'ready' || !k.option || !k.option.left) return null
  if (k.option.room)
    return (
      <p class="t-muted t-small" data-testid="replace-room">
        No replacement from here. {k.option.room}
      </p>
    )
  return (
    <button type="button" class="btn btn--secondary" data-testid="replace" onClick={() => go(`/safe/${props.chain}/${props.safe}/send/${props.nonce}`)}>
      Replace…
    </button>
  )
}

/** A new transfer's nonce: the next free one, or an open one, to replace what is pending there.
 * Shown where something is pending, or where a nonce was asked for. `value` null: the next free one. */
export function NonceChoice(props: { chain: number; safe: Address; value: number | null; onChange: (n: number | null) => void }) {
  const got = useChoices(props.chain, props.safe, true, 0)
  if (got.state === 'error' && props.value !== null)
    return (
      <p class="error" data-testid="nonce-choice-error">
        {got.error}
      </p>
    )
  if (got.state !== 'ready') return null
  const c = got.choices
  if (c.options.length < 2 && props.value === null) return null
  const chosen = props.value ?? c.next
  const why = props.value !== null ? refusal(c, props.value, 'replace') : null
  const label = (o: NonceOption) => {
    if (o.next) return `${o.nonce}, the next free one`
    if (o.left === null) return `${o.nonce}: outside this browser’s key tree`
    if (o.left === 0) return `${o.nonce}: no keys left in this browser`
    if (o.room) return `${o.nonce}: no room for yours in the relayer’s queue`
    return `${o.nonce}, in place of ${o.pending === 1 ? 'the transaction' : `the ${o.pending} transactions`} pending there (${keysWord(o.left)} left)`
  }
  return (
    <>
      <label>
        Nonce
        <select class="input"
          data-testid="nonce-choice"
          value={String(chosen)}
          onChange={(e) => {
            const n = Number((e.target as HTMLSelectElement).value)
            props.onChange(n === c.next ? null : n)
          }}
        >
          {c.options.map((o) => (
            <option key={o.nonce} value={String(o.nonce)} disabled={!o.next && (!o.left || !!o.room)}>
              {label(o)}
            </option>
          ))}
          {!c.options.some((o) => o.nonce === chosen) && (
            <option value={String(chosen)} disabled>
              {chosen}
            </option>
          )}
        </select>
      </label>
      {why ? (
        <p class="error" data-testid="nonce-choice-error">
          {why}
        </p>
      ) : (
        props.value !== null &&
        props.value !== c.next && (
          <p class="t-small t-muted" data-testid="nonce-replaces">
            Whichever transaction at nonce {props.value} is executed first uses it up, and the others there can’t execute any more.
          </p>
        )
      )}
    </>
  )
}
