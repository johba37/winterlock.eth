// The admin key moved from this browser to an offline device (#14): the board, or the phone's admin
// app, with 12 new words of its own (a key that has been in this browser stays as exposed as the
// browser was). It is AdminOwner's `update` to the device's key, keeping the slots: the device
// signs it first, as the new key (#12, #13), and only then does this browser's admin key sign it,
// so that key never signs an operation number the move doesn't use. The two halves joined are one
// operation: handed to the relayer, and sent on every chain where the owner exists. Then this
// browser deletes its admin key's words.

import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress, hexToBytes } from 'viem'
import { useApp } from '../app'
import { NEW_KEY_LEVEL } from '../board/client'
import { link } from '../board/link'
import { memberSession } from '../core/client'
import { AnswerReader, answers, asNewKeyRequest, joinHalves, newKeyHalf, readAdminKey, requestCbor, requestText } from '../lib/admin'
import { type ApplyState, Stopped, applyOn, handInUnsent, ownerNow, whoseNumber } from '../lib/admin-apply'
import { type OwnerState, moveUnderWay, planUpdate, sameKey } from '../lib/admin-chain'
import { short } from '../lib/chain'
import { enabledChains } from '../lib/chains'
import { type AdminDeviceRecord, type Basis, type KeyRef, type OpRecord, getAdminDevice, ops, putOp, writeStrict } from '../lib/db'
import { RelayerError } from '../lib/relayer'
import { ErrorLine, Panel, Progress, Qr, Screen, useAction } from '../ui'
import { useAdminDevice } from './admin'
import { CodeReader } from './reader'
import { BoardKey, type BoardRead, OwnerAddress } from './setup'
import { ApplyRow } from './slots'

type Device = 'board' | 'phone'

const deviceName = (d: Device) => (d === 'board' ? 'board' : 'phone')
const UPDATE = (key: KeyRef): OpRecord['op'] => ({ kind: 'update', key, reset: false })

type Stage =
  | { kind: 'reading' }
  | { kind: 'elsewhere' }
  | { kind: 'choose' }
  | { kind: 'key'; device: Device }
  /** the device signs the update as the new key: its half */
  | { kind: 'sign'; device: Device; key: KeyRef; number: number; signer: KeyRef; basis: Basis; request: string }
  /** signed and joined: handed to the relayer and sent */
  | { kind: 'send'; device: Device; rec: OpRecord }

export function MoveAdminKey() {
  const { env, reload } = useApp()
  const dev = useAdminDevice()
  const owner = getAddress(dev.owner)
  const [stage, setStage] = useState<Stage>({ kind: 'reading' })
  const [now, setNow] = useState<{ list: OpRecord[]; states: OwnerState[] } | null>(null)
  const act = useAction()

  useEffect(() => {
    act.run(async (step) => {
      step('Reading your owner on each chain, and its operations at the relayer')
      const n = await ownerNow(env, owner)
      setNow(n)
      // a move signed and kept here that hasn't ended (its answered update, the words still here):
      // go on with it from the hand-in
      const rec = dev.adminDevice === 'browser' && dev.adminSeed ? moveUnderWay(n.list, await ops(env.db, owner), dev.firstAdmin, n.states) : null
      if (rec) return setStage({ kind: 'send', device: rec.device, rec })
      setStage(dev.adminDevice === 'browser' && dev.adminSeed ? { kind: 'choose' } : { kind: 'elsewhere' })
    })
  }, [])

  /** The device's key read: the move's number, and the admin key that signs it, which must be this
   * browser's. */
  async function withKey(device: Device, key: KeyRef, adopted: BoardRead['adopted'] = null) {
    await act.run(async () => {
      const plan = planUpdate(now!.list, key, dev.firstAdmin, now!.states)
      if ('answered' in plan) return setStage({ kind: 'send', device, rec: plan.answered })
      if (adopted && (adopted.owner.toLowerCase() !== owner.toLowerCase() || adopted.number !== plan.number))
        throw new Error(
          `This board already became the admin key of ${adopted.owner.toLowerCase() === owner.toLowerCase() ? 'your owner' : 'another owner'} with operation ${adopted.number}, and a board does that once. Erase it from its menu (hold both buttons), then set it up again here.`,
        )
      if (!sameKey(plan.signer, await browserKey())) throw new Error('Your owner’s admin key isn’t the one in this browser any more: another device holds it.')
      setStage({ kind: 'sign', device, key, number: plan.number, signer: plan.signer, basis: plan.basis, request: await asNewKeyRequest(owner, plan.number, false) })
    })
  }

  /** This browser's admin key, from its words, in a member session that ends at once. */
  async function browserKey(): Promise<KeyRef> {
    const s = memberSession()
    try {
      await s.call('fromAdminSeed', { seed: hexToBytes(dev.adminSeed!) })
      const k = await readAdminKey(await s.call<Uint8Array>('adminInfo'))
      return { verifier: k.verifier, key: k.key }
    } finally {
      s.end()
    }
  }

  /** The device's half is in: this browser's admin key signs the same update, the halves are
   * joined and checked, and the operation is kept. */
  async function withHalf(half: Uint8Array) {
    const st = stage as Extract<Stage, { kind: 'sign' }>
    await act.run(async (step) => {
      await newKeyHalf(half, owner, st.number, st.key, false)
      step('Signing the move with your admin key in this browser')
      const op = UPDATE(st.key)
      const rec: OpRecord = { owner: owner.toLowerCase(), number: st.number, op, request: await requestText(owner, st.number, op), basis: st.basis, at: Date.now() }
      // into the list before the admin key signs: this number is this operation's from now on
      await putOp(env.db, rec).catch((e) => {
        throw /already another operation/.test(String(e)) ? new Error(`Another tab took operation ${st.number}. Start the move again.`) : e
      })
      const s = memberSession()
      let current: Uint8Array
      try {
        await s.call('fromAdminSeed', { seed: hexToBytes(dev.adminSeed!) })
        current = await s.call<Uint8Array>('adminSign', { request: await requestCbor(rec.request) })
      } finally {
        s.end()
      }
      const got = await joinHalves(current, half)
      const wrong = answers(got.read, owner, st.number, op)
      if (wrong) throw new Error(wrong)
      if (!sameKey(got.call.signer, st.signer)) throw new Error('The update is signed by another admin key than your owner’s.')
      // one write: the answer and the device that holds the new key, which a reload resumes from
      // (moveUnderWay); another tab's answer kept first under this number refuses it, and this one
      // leaves the browser nowhere
      const done: OpRecord = { ...rec, signer: got.call.signer, call: got.call.call, at: Date.now(), device: st.device }
      await putOp(env.db, done).catch((e) => {
        throw /already another operation/.test(String(e))
          ? new Error(
              `Another tab of yours kept another operation under number ${st.number} first: this move is never used, and your admin key stays in this browser. A board that signed it becomes no other owner’s admin key: erase it from its menu, set it up again, and start the move again.`,
            )
          : e
      })
      setStage({ kind: 'send', device: st.device, rec: done })
    })
  }

  return (
    <Screen title="Move your admin key" back="/" testid="move-admin">
      <Progress step={act.step} started={act.started} />
      <ErrorLine error={act.error} />
      {stage.kind === 'elsewhere' && (
        <Panel testid="move-elsewhere">
          <p>Your admin key isn’t in this browser: it is on your {dev.adminDevice === 'phone' ? 'phone' : 'board'}.</p>
        </Panel>
      )}
      {stage.kind === 'choose' && <Choose onChoose={(device) => setStage({ kind: 'key', device })} />}
      {stage.kind === 'key' && stage.device === 'board' && <BoardForMove onRead={(r) => withKey('board', r.firstAdmin, r.adopted)} />}
      {stage.kind === 'key' && stage.device === 'phone' && <PhoneForMove onRead={(k) => withKey('phone', k)} />}
      {stage.kind === 'key' && (
        <p>
          <button type="button" class="secondary" onClick={() => setStage({ kind: 'choose' })}>
            Another device
          </button>
        </p>
      )}
      {stage.kind === 'sign' && <DeviceSigns stage={stage} owner={owner} busy={act.busy} onHalf={withHalf} />}
      {stage.kind === 'send' && <SendMove rec={stage.rec} device={stage.device} owner={owner} dev={dev} onMoved={reload} />}
    </Screen>
  )
}

function Choose(props: { onChoose(d: Device): void }) {
  return (
    <>
      <Panel tone="warn" testid="move-why">
        <p>Your admin key is in this browser now: anything that takes over this browser controls your owner. Move it to an offline device, and this browser keeps only its own key, in its slot.</p>
        <p>
          The device makes <strong>12 new words</strong>, and the key they give becomes your admin key on every chain. The words this browser holds then control nothing, and this browser deletes them. The slots stay as they are: this browser and your other
          devices go on signing.
        </p>
      </Panel>
      <div class="actions">
        <button type="button" data-testid="move-board" onClick={() => props.onChoose('board')}>
          To the board
        </button>
        <button type="button" class="secondary" data-testid="move-phone" onClick={() => props.onChoose('phone')}>
          To the admin app on an offline phone
        </button>
      </div>
      <p class="muted small">Not with the 12 words this browser holds: a key that has been in this browser stays as exposed as the browser was.</p>
    </>
  )
}

/** The board, set up with new words: its key, and whether it already became an owner's admin key. */
function BoardForMove(props: { onRead(r: BoardRead): void }) {
  const [old, setOld] = useState<string | null>(null)
  async function read(r: BoardRead) {
    const st = await link.need().status()
    if (st.protocol < NEW_KEY_LEVEL) return setOld(`This board runs firmware ${st.version}, which can’t become your owner’s admin key. Update its firmware, then connect it again.`)
    props.onRead(r)
  }
  return (
    <>
      <Panel>
        <p>Set the board up with 12 new words, or connect one set up for this. Write the words down: they are your admin key’s backup from now on.</p>
      </Panel>
      <BoardKey fresh onRead={read} />
      <ErrorLine error={old} />
    </>
  )
}

/** The phone's admin app with new words: its setup code, read. */
function PhoneForMove(props: { onRead(k: KeyRef): void }) {
  const [error, setError] = useState<string | null>(null)
  function onText(text: string): boolean {
    if (!/^ur:winterlock-admin-key\//i.test(text.trim())) throw new Error('That isn’t the admin app’s setup code.')
    setError(null)
    readAdminKey(text)
      .then((r) => {
        if (!r.ownerMatches) throw new Error('The owner in this setup code doesn’t follow from its admin key: don’t use it.')
        props.onRead({ verifier: r.verifier, key: r.key })
      })
      .catch((e) => setError(short(e)))
    return true
  }
  return (
    <>
      <Panel>
        <p>
          On the offline phone, open the Winterlock admin app and make <strong>12 new words</strong> there. Write them down: they are your admin key’s backup from now on. Then it shows a setup code.
        </p>
      </Panel>
      <CodeReader what="its setup code" onText={onText} testid="move-key-reader" />
      <ErrorLine error={error} />
    </>
  )
}

/** The device signs the update to its own key, as the new key. */
function DeviceSigns(props: { stage: Extract<Stage, { kind: 'sign' }>; owner: Address; busy: boolean; onHalf(half: Uint8Array): void }) {
  const { stage: st } = props
  const board = useAction()
  const [reader, setReader] = useState<AnswerReader | null>(null)
  const [progress, setProgress] = useState<string | undefined>()
  useEffect(() => {
    if (st.device === 'phone') AnswerReader.start().then(setReader)
  }, [])

  async function onBoard() {
    const half = await board.run(async (step, signal) => {
      step(`Check on the board: new admin key, operation ${st.number}, for the owner below; this board becomes its admin key; the slots stay. Then hold both buttons`)
      return link.need().adminNewKey(await requestCbor(st.request), { signal })
    })
    if (half) props.onHalf(half)
  }

  function onText(text: string): boolean {
    if (!/^ur:winterlock-admin-signature\//i.test(text.trim())) throw new Error('That isn’t the admin app’s answer: it shows an animated code after you sign.')
    const r = reader!.take(text)
    setProgress(r.done ? 'All parts are in.' : `${r.have} of ${r.of || '?'} parts`)
    if (!r.done) return false
    props.onHalf(reader!.bytes())
    return true
  }

  const what = (
    <>
      <p>
        <span data-testid="move-number" data-value={st.number}>
          Operation {st.number}
        </span>{' '}
        makes the {deviceName(st.device)}’s key your owner’s admin key. Check that the {deviceName(st.device)} shows operation {st.number} and this owner:
      </p>
      <OwnerAddress address={props.owner} testid="move-owner" />
      <p class="muted small">Then this browser’s admin key signs the same operation, and the two signatures together are the move.</p>
    </>
  )
  if (st.device === 'board')
    return (
      <Panel title={`Operation ${st.number}: your admin key to the board`} testid="move-sign-board">
        {what}
        <ErrorLine error={board.error} />
        {board.busy ? (
          <Progress step={board.step} started={board.started} onCancel={board.cancel} />
        ) : (
          !props.busy && (
            <button type="button" data-testid="move-board-sign" onClick={onBoard}>
              Sign it on the board
            </button>
          )
        )}
      </Panel>
    )
  return (
    <>
      <Panel title={`Operation ${st.number}: your admin key to the phone`} testid="move-sign-phone">
        {what}
        <p>Open “Sign a request” in the admin app and scan this code.</p>
        <div class="qr-box" data-testid="move-request-qr" data-value={st.request}>
          <Qr text={st.request} size={260} />
        </div>
        <p class="muted small">Then sign on the phone. It shows an animated code: read it here.</p>
      </Panel>
      {reader && <CodeReader what="its animated answer" onText={onText} progress={progress} testid="move-answer-reader" />}
    </>
  )
}

/** The joined update: to the relayer's list, then this browser's record says where the admin key
 * is and forgets its words, then the relayer sends it on every chain where the owner exists. */
function SendMove(props: { rec: OpRecord; device: Device; owner: Address; dev: AdminDeviceRecord; onMoved(): Promise<void> }) {
  const { env } = useApp()
  const { rec, device } = props
  const send = useAction()
  const [rows, setRows] = useState<{ [chain: number]: ApplyState }>({})
  const [clash, setClash] = useState<string | null>(null)
  const [moved, setMoved] = useState(false)

  useEffect(() => {
    void handInAndApply()
  }, [])

  function handInAndApply() {
    setRows({})
    return send.run(async (step) => {
      step('Handing the move to the relayer')
      try {
        // with what the relayer lacks below it, which it needs first
        await handInUnsent(env, getAddress(props.owner), props.dev.firstAdmin, enabledChains()[0], { mine: rec })
      } catch (e) {
        if (e instanceof Stopped) {
          setClash(e.carried ? `${e.message} Your admin key stays in this browser.` : `${e.message} Your admin key stays in this browser. Start the move again: it is planned on your owner as it is now.`)
          return
        }
        if (e instanceof RelayerError && e.status === 409) {
          // never used: the relayer's operation under this number comes first in the list, so the
          // walk's admin key isn't this move's, and the next visit starts a new move
          setClash(
            `Another browser of yours handed in operation ${rec.number} just before this one: this move is never used, and your admin key stays in this browser. A board that signed it becomes no other owner’s admin key: erase it from its menu, set it up again, and start the move again.`,
          )
          return
        }
        throw e
      }
      // this browser's words go only once the move is the operation under its number: the relayer
      // ignores one under a number a chain has passed, which its list read before couldn't show
      const whose = await whoseNumber(env, enabledChains()[0], getAddress(props.owner), rec)
      if (whose === 'other') {
        setClash(`Operation ${rec.number} of your owner is another operation: this move is never used, and your admin key stays in this browser. A board that signed it becomes no other owner’s admin key: erase it from its menu, set it up again, and start the move again.`)
        return
      }
      if (whose === 'open') throw new Error('The relayer doesn’t list the move yet. Try again.')
      // the move is kept where every browser of the owner reads it: this browser's words go
      const d = await getAdminDevice(env.db)
      if (d && d.adminDevice === 'browser') {
        const { adminSeed: _gone, ...rest } = d
        await writeStrict(env.db, 'device', [{ ...rest, adminDevice: device }])
      }
      setMoved(true)
      await props.onMoved()
      step('The relayer sends it on each chain where your owner is')
      await Promise.all(enabledChains().map((c) => applyOn(env, c, props.owner, props.dev.firstAdmin, rec.number, (s) => setRows((r) => ({ ...r, [c.id]: s })), undefined, rec)))
    })
  }

  const chains = enabledChains()
  const done = chains.every((c) => rows[c.id]?.kind === 'applied' || rows[c.id]?.kind === 'not-created')
  const created = chains.filter((c) => rows[c.id]?.kind === 'applied')
  if (clash)
    return (
      <Panel tone="warn" testid="move-clash">
        <p>{clash}</p>
      </Panel>
    )
  return (
    <Panel title={`Operation ${rec.number}: your admin key to the ${deviceName(device)}`} testid="move-chains">
      {chains.map((c) => (
        <ApplyRow key={c.id} chain={c} state={rows[c.id]} />
      ))}
      <Progress step={send.step} started={send.started} />
      <ErrorLine error={send.error} />
      {!send.busy && !done && (
        <button type="button" class="secondary" data-testid="move-retry" onClick={handInAndApply}>
          Ask the relayer again
        </button>
      )}
      {moved && (
        <div data-testid="move-done" data-done={done ? 'yes' : 'no'}>
          <p>
            <strong>Your admin key is on your {deviceName(device)} now.</strong> Its 12 words are your backup: keep them apart from this browser. This browser deleted the words it held.
          </p>
          <p>
            <strong>The old 12 words control nothing</strong> on {created.length === chains.length ? 'any chain' : 'a chain'} once it has applied operation {rec.number}
            {done && created.length > 0 ? `, as ${created.map((c) => c.name).join(' and ')} ${created.length === 1 ? 'has' : 'have'}` : ''}. On a chain where your owner isn’t yet, its first setup there applies the move first.
          </p>
          {done && (
            <p>
              <a href="#/" data-testid="move-back">
                Back
              </a>
            </p>
          )}
        </div>
      )}
    </Panel>
  )
}
