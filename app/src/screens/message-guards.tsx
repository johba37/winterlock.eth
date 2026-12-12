// The message screen's guards (lib/message-guards.ts, lib/no-1271.ts), on screens/dapp-ask.tsx: a
// refused message with its reason, a warning on 32 bytes, a dapp on Winterlock's list of those that
// don't take a Safe's signature, and the buttons each leaves the member.

import { type Ask, reject } from '../lib/dapp-ext'
import { closeRefused } from '../lib/message-guards'
import { no1271For } from '../lib/no-1271'
import { HoldButton } from '../ui'

type MessageWant = Extract<Ask['want'], { kind: 'message' }>

/** What the checks found, above the buttons. */
export function MessageNotes(props: { a: Ask }) {
  const w = props.a.want as MessageWant
  const who = props.a.via ? 'dapp' : 'site'
  const listed = no1271For(props.a.origin)
  if (w.check?.refused)
    return (
      <p class="error" data-testid="dapp-refused">
        Winterlock doesn’t sign this. {w.check.refused}
      </p>
    )
  return (
    <>
      {w.check?.hashLike && (
        <p class="error small" data-testid="dapp-hash-like">
          This message is 32 bytes long, the length of a hash. A {who} can have you sign the hash of something it doesn’t show you, such as an order or a transaction, and the signature may
          approve it. Sign it only if you know what it is the hash of.
        </p>
      )}
      {listed && (
        <p class="error small" data-testid="dapp-no-1271" data-name={listed.name} data-checked={listed.lastChecked}>
          {listed.name} is on Winterlock’s list of dapps that don’t take a Safe’s signature (EIP-1271): {listed.note} (last checked {listed.lastChecked},{' '}
          <a href={listed.source} target="_blank" rel="noreferrer noopener">
            source
          </a>
          ). This signature likely won’t work there.
        </p>
      )}
    </>
  )
}

/** The buttons: only Close for a refused message; hold to sign on 32 bytes; otherwise Sign. */
export function MessageButtons(props: { a: Ask; onSign: () => void }) {
  const w = props.a.want as MessageWant
  const refused = w.check?.refused
  if (refused)
    return (
      <div class="actions row">
        <button type="button" class="secondary" data-testid="dapp-close" onClick={() => (w.check?.privately ? reject(props.a) : closeRefused(props.a, refused))}>
          Close
        </button>
      </div>
    )
  return (
    <div class="actions row">
      {w.check?.hashLike ? (
        <HoldButton label="Hold to sign anyway" testid="dapp-sign-hold" onDone={props.onSign} />
      ) : (
        <button type="button" data-testid="dapp-sign" onClick={props.onSign}>
          Sign
        </button>
      )}
      <button type="button" class="secondary" data-testid="dapp-reject" onClick={() => reject(props.a)}>
        Reject
      </button>
    </div>
  )
}
