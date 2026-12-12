// A button that signs a SafeTx with one of this browser's one-time keys, as the key log stands at
// its nonce (lib/last-key.ts): the button as it is while a key is to spare there; a hold in its
// place for the last key there; the line that no key is left there in its place otherwise. Each
// screen that signs on the member's click wraps its button in LastKeyGate.

import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import type { Address } from 'viem'
import { useApp } from '../app'
import { type KeysAt, readKeysAt, signStep } from '../lib/last-key'
import { HoldButton } from '../ui'
import { KeysNotice } from './replace-cancel'

/**
 * `children` (a button that signs at `nonce` on the member's click), as this browser's keys there
 * allow: as they are, a hold that does the same (`label`, `onDone`), or nothing. Nothing is shown
 * until the keys are read; if they can't be read, `children` as they are (the signing flow reads
 * the same and refuses what it must). `noted`: the screen shows this browser's keys at the nonce
 * already (KeysLine, KeysNotice), so the gate adds no line of its own.
 */
export function LastKeyGate(props: {
  chain: number
  safe: Address
  /** the nonce it signs at; null while it isn't known (`children` as they are) */
  nonce: number | null
  /** the SafeTx hash it signs, when known: this browser's key there that signed it signs it again */
  hash?: string
  label: string
  onDone: () => void
  noted?: boolean
  /** the keys are read again when this changes */
  refresh?: unknown
  children: ComponentChildren
}) {
  const app = useApp()
  const dev = app.adminDevice
  // what was read, and for which chain, Safe, nonce and refresh: a reading for another is no reading
  const at = `${props.chain}:${props.safe}:${props.nonce}:${String(props.refresh)}`
  const [got, setGot] = useState<{ at: string; keys: KeysAt | null } | { at: string; error: true } | null>(null)
  useEffect(() => {
    if (props.nonce === null || !dev) return
    let live = true
    readKeysAt(app.env, dev, props.chain, props.safe, props.nonce).then(
      (keys) => live && setGot({ at, keys }),
      () => live && setGot({ at, error: true }),
    )
    return () => {
      live = false
    }
  }, [at])
  if (props.nonce === null || !dev || (got?.at === at && 'error' in got)) return <>{props.children}</>
  if (!got || got.at !== at || 'error' in got) return null
  const step = signStep(got.keys, props.hash)
  if (step === 'none') return props.noted ? null : <KeysNotice nonce={props.nonce} left={0} />
  if (step !== 'hold') return <>{props.children}</>
  return (
    <div class="actions" data-testid="last-key" data-nonce={props.nonce}>
      {!props.noted && <KeysNotice nonce={props.nonce} left={1} />}
      <HoldButton label={props.label} onDone={props.onDone} testid="last-key-hold" />
    </div>
  )
}

/** This browser's keys at `nonce` on the Safe and the SafeTx hashes they signed (lib/last-key.ts's
 * readKeysAt), read again when `refresh` changes. Null while `nonce` is null or they are being
 * read, without a tree, or if they can't be read: then nothing is said of them. */
export function useKeysAt(chain: number, safe: Address, nonce: number | null, refresh?: unknown): KeysAt | null {
  const app = useApp()
  const dev = app.adminDevice
  const at = `${chain}:${safe}:${nonce}:${String(refresh)}`
  const [got, setGot] = useState<{ at: string; keys: KeysAt | null } | null>(null)
  useEffect(() => {
    if (nonce === null || !dev) return
    let live = true
    readKeysAt(app.env, dev, chain, safe, nonce).then(
      (keys) => live && setGot({ at, keys }),
      () => live && setGot({ at, keys: null }),
    )
    return () => {
      live = false
    }
  }, [at])
  return got?.at === at ? got.keys : null
}
