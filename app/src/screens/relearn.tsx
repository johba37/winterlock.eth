// The relearn step (lib/relearn.ts): a board or a phone set up again from words that had become
// your owner's admin key serves the owner its words make, and refuses every operation for yours. It
// signs again the update that made its key your admin key, under the number and with the reset a
// chain applied it with, and serves your owner again. On the board it is offered by itself (STATUS
// names the owner it serves); the phone's refusal shows only on the phone, so the member says so.
// The device's answer is read and checked as that update's half signed by its key, and not kept:
// the applied update holds that signature already.

import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress, isAddress, isAddressEqual } from 'viem'
import { useApp } from '../app'
import { adoptRefused } from '../board/client'
import { link } from '../board/link'
import { AnswerReader, asNewKeyRequest, newKeyHalf, ownerOf, requestCbor } from '../lib/admin'
import { firstAdminOf } from '../lib/admin-apply'
import { shortKey } from '../lib/admin-chain'
import { short } from '../lib/chain'
import type { KeyRef } from '../lib/db'
import { type OwnerSafes, ownerSafes } from '../lib/find-safes'
import { type Finding, type Keeper, findAdoption } from '../lib/relearn'
import { ErrorLine, Panel, Progress, Qr, useAction } from '../ui'
import { CodeReader } from './reader'
import { OwnerAddress } from './setup'

type Device = 'board' | 'phone'

/** The chains that applied the update, as the texts name them. */
const appliedOn = (f: Extract<Finding, { kind: 'found' }>) =>
  f.chains
    .filter((c) => c.kind === 'found' || c.kind === 'signed')
    .map((c) => c.chain)
    .join(' and ')

/** Who keeps a signed update, as the texts name them. */
const keepers = (from: Keeper[]) => from.map((k) => (k === 'browser' ? 'this browser' : 'the relayer')).join(' and ')

/** A finding with a chain whose number comes from a signed update rather than its logs. */
const fromSigned = (f: Finding) => f.chains.some((c) => c.kind === 'signed')

/** The chains, one line each, for a finding that isn't one number. */
function ChainLines(props: { finding: Finding }) {
  return (
    <ul class="t-small" data-testid="relearn-chains">
      {props.finding.chains.map((c) => (
        <li key={c.chain} data-testid="relearn-chain" data-chain={c.chain} data-kind={c.kind} data-number={c.kind === 'found' || c.kind === 'signed' ? c.number : undefined}>
          {c.chain}:{' '}
          {c.kind === 'found'
            ? `your admin key became this key with operation ${c.number}.`
            : c.kind === 'signed'
              ? `its records of your Winterlock signer’s admin key don’t reach back that far; the signed update ${c.number} to this key comes from ${keepers(c.from)}, and both its signatures hold.`
              : c.kind === 'disagree'
                ? `its records of your Winterlock signer’s admin key don’t reach back that far, and signed updates to this key whose signatures hold name different operations: ${c.updates.map((u) => `${u.number}${u.reset ? ' (emptying every slot)' : ''} from ${keepers(u.from)}`).join('; ')}.`
                : c.kind === 'other'
                  ? 'your Winterlock signer isn’t there, or its admin key there is another one.'
                  : c.kind === 'more'
                    ? `no update of your Winterlock signer’s admin key in blocks ${c.from} to ${c.block}.`
                    : c.why}
        </li>
      ))}
    </ul>
  )
}

/** A finding that isn't one number: what the chains say, and what the member can do. */
function NotFound(props: { finding: Finding; device: Device; deviceKey: KeyRef; busy: boolean; onFurther(): void; onAgain(): void }) {
  const f = props.finding
  if (f.kind === 'found') return null
  if (f.kind === 'not-admin')
    return (
      <Panel tone="warn" testid="relearn-not-admin">
        <p>
          On no chain is your Winterlock signer’s admin key the {props.device === 'board' ? 'board’s' : 'phone’s'} key, {shortKey(props.deviceKey)}: there is nothing for it to relearn. Once a chain has applied the move of your admin key to it, try again.
        </p>
        <ChainLines finding={f} />
        <button type="button" class="btn btn--secondary" data-testid="relearn-again" disabled={props.busy} onClick={props.onAgain}>
          Read the chains again
        </button>
      </Panel>
    )
  if (f.kind === 'disagree')
    return (
      <Panel tone="warn" testid="relearn-disagree">
        <p>
          Your chains, or the signed updates this browser and the relayer keep, don’t agree on the operation that made the {props.device === 'board' ? 'board’s' : 'phone’s'} key your admin key. A {props.device} relearns your Winterlock signer under one
          number only, and Winterlock doesn’t pick one for it.
        </p>
        <ChainLines finding={f} />
        <p>Winterlock can’t bring the chains back in step yet.</p>
      </Panel>
    )
  if (f.kind === 'more')
    return (
      <Panel tone="warn" testid="relearn-more">
        <p>The search hasn’t found the update that made this key your admin key yet. Winterlock doesn’t guess its number: look further back.</p>
        <ChainLines finding={f} />
        <button class="btn btn--primary" type="button" data-testid="relearn-further" disabled={props.busy} onClick={props.onFurther}>
          Look further back
        </button>
      </Panel>
    )
  return (
    <Panel tone="warn" testid="relearn-unsure">
      <p>A chain can’t say under which number your admin key became this key, so Winterlock doesn’t ask the {props.device} yet.</p>
      <ChainLines finding={f} />
      <button class="btn btn--primary" type="button" data-testid="relearn-again" disabled={props.busy} onClick={props.onAgain}>
        Read the chains again
      </button>
    </Panel>
  )
}

/** The chains read for the device's key: from `initial` if the caller read them, else at once. */
function useFinding(owner: Address, key: KeyRef, initial?: Finding) {
  const { env } = useApp()
  const [finding, setFinding] = useState<Finding | null>(initial ?? null)
  const act = useAction()
  function look(earlier?: Finding) {
    return act.run(async (step) => {
      step(earlier ? 'Searching further back on each chain' : 'Reading your Winterlock signer on each chain, and the update that made this key its admin key')
      setFinding(await findAdoption(env, owner, key, earlier))
    })
  }
  useEffect(() => {
    if (!initial) void look()
  }, [])
  return { finding, act, further: () => look(finding ?? undefined), again: () => look() }
}

/** After a refusal because the device signed for the owner its own words make: the advice to erase
 * it and set it up from the same words again, which empties its log, so that it can relearn
 * (device/src/admin.rs: a device adopts another owner only while its log is empty, and once). That
 * loses only what it signed for the owner its words make: a signature for that owner never counts
 * for yours (the digest names the owner), and until it adopts yours it signs nothing for yours (it
 * refuses: another owner). What it signed guards something only if that owner is an owner of a
 * Safe, so the lists by owner are asked first (find-safes.ts, ownerSafes), on the member's click,
 * as Find your Safes asks them. A Safe that lists it: no erase steps, help instead. */
function SignedForOwn(props: { device: Device; deviceKey: KeyRef }) {
  const { env } = useApp()
  const [own, setOwn] = useState<Address | null>(null)
  const [safes, setSafes] = useState<OwnerSafes | null>(null)
  const act = useAction()
  useEffect(() => {
    ownerOf(props.deviceKey).then(
      (o) => setOwn(getAddress(o)),
      (e) => act.setError(short(e)),
    )
  }, [])

  async function check() {
    setSafes(null)
    await act.run(async (step) => {
      try {
        setSafes(await ownerSafes(env, own!, step))
      } catch (e) {
        setSafes({ kind: 'failed', why: [short(e)] })
      }
    })
  }

  const board = props.device === 'board'
  const erase = (
    <p data-testid="refused-erase">
      {board ? 'Erase the board, recover it from the same 12 words, and relearn.' : 'Clear the admin app’s data, enter the same 12 words there again, and relearn.'} It forgets what it signed for the signer its words make. That signer guards
      nothing unless you made it a signer of a Safe; if you did, don’t do this, and ask for help instead.
    </p>
  )
  const checkButton = (label: string) =>
    act.busy ? (
      <Progress step={act.step} started={act.started} />
    ) : (
      <button type="button" class="btn btn--secondary" data-testid="refused-check" onClick={check}>
        {label}
      </button>
    )
  if (!own) return <ErrorLine error={act.error} />
  return (
    <>
      <p data-testid="refused-own-owner-says">The signer its words make:</p>
      <OwnerAddress address={own} testid="refused-own-owner" />
      {!safes && (
        <>
          <p class="t-small" data-testid="refused-check-says">
            Before anything is erased, check that no Safe lists this signer. The relayer, then Safe’s Transaction Service, get this address, with your IP address, and list the Safes they know with it. Each Safe they list is then checked on the
            chain through your RPC endpoint.
          </p>
          {checkButton('Check its Safes')}
        </>
      )}
      {safes?.kind === 'listed' && (
        <div data-testid="refused-safes" data-outcome="listed">
          <p>{safes.safes.length === 1 ? 'A Safe lists this signer:' : 'These Safes list this signer:'}</p>
          <ul>
            {safes.safes.map((x) => (
              <li key={`${x.chain.id}:${x.safe}`} data-testid="refused-safe" data-chain={x.chain.id} data-safe={x.safe}>
                {x.chain.name}: <code>{x.safe}</code>
              </li>
            ))}
          </ul>
          <p data-testid="refused-help">
            <strong>{board ? 'Don’t erase the board' : 'Don’t clear the admin app’s data'}</strong>: what it signed for this signer guards {safes.safes.length === 1 ? 'that Safe' : 'those Safes'}. Ask for help instead.
          </p>
        </div>
      )}
      {safes?.kind === 'none' && (
        <>
          <p data-testid="refused-safes" data-outcome="none">
            Neither the relayer nor Safe’s service knows a Safe that lists this signer.
          </p>
          {erase}
        </>
      )}
      {safes?.kind === 'failed' && (
        <>
          <div data-testid="refused-safes" data-outcome="failed">
            <p>Winterlock couldn’t check every Safe of this signer:</p>
            <ul class="t-small" data-testid="refused-safes-why">
              {safes.why.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
            {checkButton('Check again')}
          </div>
          {erase}
        </>
      )}
    </>
  )
}

/** The device refused to relearn: why, as the board says it (`why`) or as the phone may show it. */
export function RelearnRefused(props: { device: Device; deviceKey: KeyRef; why?: 'signed-for-own' | 'adopted-once' }) {
  const newWords = <p data-testid="refused-new-words">Make new words for your Winterlock signer with “Move your admin key”, from a device that serves your Winterlock signer.</p>
  return (
    <Panel title="It can’t relearn your Winterlock signer" tone="warn" testid="relearn-refused">
      <p data-testid="relearn-refused-why" data-why={props.why ?? 'said'}>
        {props.why === 'signed-for-own'
          ? 'The board refused: since it was set up again, it has signed for the signer its words make, and so it can’t serve your Winterlock signer.'
          : props.why === 'adopted-once'
            ? 'The board refused: it became another signer’s admin key already, and serves that signer only.'
            : 'If the admin app says these words have signed for the signer they make, or became another signer’s admin key already, this phone can’t serve your Winterlock signer.'}
      </p>
      {props.why === 'adopted-once' && newWords}
      {props.why === 'signed-for-own' && <SignedForOwn device={props.device} deviceKey={props.deviceKey} />}
      {!props.why && (
        <>
          <p data-testid="refused-if-adopted">
            <strong>It says they became another signer’s admin key:</strong>
          </p>
          {newWords}
          <p data-testid="refused-if-signed">
            <strong>It says they have signed for the signer they make:</strong>
          </p>
          <SignedForOwn device={props.device} deviceKey={props.deviceKey} />
        </>
      )}
    </Panel>
  )
}

/** The board relearns `owner`: the update to its key `boardKey` under the number a chain applied it
 * with, signed again on the board (ADMIN_NEW_KEY), checked, and STATUS read again: it serves `owner`
 * now. `onDone` gets the adoption the board reports. */
export function BoardRelearn(props: { owner: Address; boardKey: KeyRef; finding?: Finding; onDone(adopted: { owner: Address; number: number }): void }) {
  const { finding, act, further, again } = useFinding(props.owner, props.boardKey, props.finding)
  const sign = useAction()
  const [refused, setRefused] = useState<'signed-for-own' | 'adopted-once' | null>(null)

  async function relearn() {
    const f = finding as Extract<Finding, { kind: 'found' }>
    const adopted = await sign.run(async (step, signal) => {
      step(`Check on the board: new admin key, operation ${f.number}, for the signer below. Then hold both buttons`)
      const c = link.need()
      let half: Uint8Array
      try {
        half = await c.adminNewKey(await requestCbor(await asNewKeyRequest(props.owner, f.number, f.reset)), { signal })
      } catch (e) {
        const why = adoptRefused(e)
        if (why) {
          setRefused(why)
          return undefined
        }
        throw e
      }
      await newKeyHalf(half, props.owner, f.number, props.boardKey, f.reset)
      const st = await c.status()
      await link.refresh()
      if (!st.adopted || getAddress(st.adopted.owner) !== getAddress(props.owner) || st.adopted.number !== f.number) throw new Error('The board signed, but doesn’t say it serves your Winterlock signer now. Connect it again, and try again.')
      return st.adopted
    })
    if (adopted) props.onDone(adopted)
  }

  if (refused) return <RelearnRefused device="board" deviceKey={props.boardKey} why={refused} />
  return (
    <>
      <Progress step={act.step} started={act.started} />
      <ErrorLine error={act.error} />
      {finding && finding.kind !== 'found' && <NotFound finding={finding} device="board" deviceKey={props.boardKey} busy={act.busy} onFurther={further} onAgain={again} />}
      {finding?.kind === 'found' && (
        <Panel title="The board relearns your Winterlock signer" testid="relearn-board" >
          <p data-testid="relearn-board-why" data-number={finding.number} data-reset={finding.reset ? 'yes' : 'no'}>
            The board’s key is your Winterlock signer’s admin key, but the board serves the signer its 12 words make: a board set up again from its words starts so. It serves your Winterlock signer again once it has signed again operation {finding.number}, the move of
            your admin key to its key, which {appliedOn(finding)} applied. That signs nothing new.
          </p>
          {fromSigned(finding) && <ChainLines finding={finding} />}
          <p>Check that the board shows operation {finding.number} and this signer:</p>
          <OwnerAddress address={props.owner} testid="relearn-owner" />
          <ErrorLine error={sign.error} />
          {sign.busy ? (
            <Progress step={sign.step} started={sign.started} onCancel={sign.cancel} />
          ) : (
            <button class="btn btn--primary" type="button" data-testid="relearn-board-go" onClick={relearn}>
              Relearn it on the board
            </button>
          )}
        </Panel>
      )}
    </>
  )
}

/** The phone relearns `owner`: the update to its key, `signer` (the admin key that signs for the
 * owner), under the number a chain applied it with, as a QR code; the phone's answer read and
 * checked; `onDone` gets that number. `onBack`: the member goes back (the button's words: `back`),
 * done or not. */
export function PhoneRelearn(props: { owner: Address; signer: KeyRef; back: string; onDone(number: number): void; onBack(): void }) {
  const { finding, act, further, again } = useFinding(props.owner, props.signer)
  const [request, setRequest] = useState<string | null>(null)
  const [reader, setReader] = useState<AnswerReader | null>(null)
  const [readerKey, setReaderKey] = useState(0)
  const [progress, setProgress] = useState<string | undefined>()
  const [error, setError] = useState<string | null>(null)
  const [refused, setRefused] = useState(false)

  function readAgain() {
    setProgress(undefined)
    AnswerReader.start().then((r) => {
      setReader(r)
      setReaderKey((k) => k + 1)
    })
  }

  useEffect(() => {
    if (finding?.kind !== 'found') return setRequest(null)
    asNewKeyRequest(props.owner, finding.number, finding.reset).then(setRequest)
    readAgain()
  }, [finding])

  function onText(text: string): boolean {
    if (!/^ur:winterlock-admin-signature\//i.test(text.trim())) throw new Error('That isn’t the admin app’s answer: it shows an animated code after you sign.')
    const r = reader!.take(text)
    setProgress(r.done ? 'All parts are in.' : `${r.have} of ${r.of || '?'} parts`)
    if (!r.done) return false
    const f = finding as Extract<Finding, { kind: 'found' }>
    setError(null)
    newKeyHalf(reader!.bytes(), props.owner, f.number, props.signer, f.reset)
      .then(() => props.onDone(f.number))
      .catch((e) => {
        setError(short(e))
        readAgain()
      })
    return true
  }

  const back = (
    <p>
      <button type="button" class="btn btn--secondary" data-testid="relearn-back" onClick={props.onBack}>
        {props.back}
      </button>
    </p>
  )
  if (refused)
    return (
      <>
        <RelearnRefused device="phone" deviceKey={props.signer} />
        {back}
      </>
    )
  return (
    <>
      <Progress step={act.step} started={act.started} />
      <ErrorLine error={act.error} />
      {finding && finding.kind !== 'found' && <NotFound finding={finding} device="phone" deviceKey={props.signer} busy={act.busy} onFurther={further} onAgain={again} />}
      {finding?.kind === 'found' && request && (
        <>
          <Panel title={`Operation ${finding.number} again: the admin app relearns your Winterlock signer`} testid="relearn-phone-panel">
            <p data-testid="relearn-phone-why" data-number={finding.number} data-reset={finding.reset ? 'yes' : 'no'}>
              The admin app serves the signer its 12 words make: its data was cleared, or it was set up again from your words. It serves your Winterlock signer again once it has signed again operation {finding.number}, the move of your admin key to its
              key, which {appliedOn(finding)} applied. That signs nothing new.
            </p>
            {fromSigned(finding) && <ChainLines finding={finding} />}
            <p>Open “Sign a request” in the admin app and scan this code. Check that it shows operation {finding.number} and your Winterlock signer.</p>
            <div class="qr-box" data-testid="relearn-request-qr" data-value={request}>
              <Qr text={request} />
            </div>
            <p class="t-muted t-small">Then sign on the phone. It shows an animated code: read it here.</p>
            <button type="button" class="btn btn--secondary" data-testid="relearn-phone-refused" onClick={() => setRefused(true)}>
              The admin app refused it
            </button>
          </Panel>
          {reader && <CodeReader key={readerKey} what="its animated answer" onText={onText} progress={progress} testid="relearn-answer-reader" />}
          <ErrorLine error={error} />
        </>
      )}
      {back}
    </>
  )
}

/** Setup with a board or a phone whose words had become another owner's admin key (the member says
 * so): the member gives that owner's address; its first admin key comes from the relayer, checked
 * (`firstAdminOf`); the device relearns it as above, and setup goes on for that owner as for a board
 * that adopted it (`moved`: the update's number). Until the device has relearned it, nothing is
 * signed. */
export function MovedHere(props: { device: Device; deviceKey: KeyRef; ownOwner: Address; onDone(r: { owner: Address; firstAdmin: KeyRef; moved: number }): void; onBack(): void }) {
  const { env } = useApp()
  const [text, setText] = useState('')
  const [owner, setOwner] = useState<{ owner: Address; firstAdmin: KeyRef } | null>(null)
  const act = useAction()

  async function find(e: Event) {
    e.preventDefault()
    await act.run(async (step) => {
      const t = text.trim()
      if (!isAddress(t, { strict: false })) throw new Error('That isn’t an address: 0x and 40 hex characters.')
      const o = getAddress(t)
      if (isAddressEqual(o, props.ownOwner)) throw new Error('That is the signer these words make: their admin key didn’t move to them. Go back and set up that signer.')
      step('Asking the relayer for that signer’s first admin key')
      setOwner({ owner: o, firstAdmin: await firstAdminOf(env.db, o) })
    })
  }

  const back = (
    <p>
      <button type="button" class="btn btn--secondary" data-testid="moved-back" onClick={props.onBack}>
        Back
      </button>
    </p>
  )
  if (owner && props.device === 'phone')
    return <PhoneRelearn owner={owner.owner} signer={props.deviceKey} back="Back" onDone={(moved) => props.onDone({ ...owner, moved })} onBack={props.onBack} />
  if (owner)
    return (
      <>
        <BoardRelearn owner={owner.owner} boardKey={props.deviceKey} onDone={(a) => props.onDone({ ...owner, moved: a.number })} />
        {back}
      </>
    )
  return (
    <>
      <form class="panel" onSubmit={find} data-testid="moved-form">
        <p data-testid="moved-form-says">
          Give your Winterlock signer’s address: the one your Safes list as a signer. Winterlock reads on its chains when your admin key moved to these words, and the {props.device === 'board' ? 'board' : 'admin app'} learns that signer again. Nothing is signed
          for the signer these words make.
        </p>
        <label>
          Your Winterlock signer’s address
          <input class="input" data-testid="moved-owner-input" autocomplete="off" autocapitalize="none" spellcheck={false} placeholder="0x…" value={text} onInput={(e) => setText((e.target as HTMLInputElement).value)} />
        </label>
        <ErrorLine error={act.error} />
        {act.busy ? (
          <Progress step={act.step} started={act.started} />
        ) : (
          <div class="actions row">
            <button class="btn btn--primary" type="submit" data-testid="moved-owner-submit" disabled={!text.trim()}>
              Find the move
            </button>
          </div>
        )}
      </form>
      {back}
    </>
  )
}
