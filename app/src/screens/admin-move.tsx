// The admin key moved to new words (#14). From this browser to an offline device: the board, or the
// phone's admin app, with 12 new words of its own (a key that has been in this browser stays as
// exposed as the browser was); then this browser deletes its admin key's words. From the phone or
// the board that holds it: to new words, the step recommended after the phone's data was cleared or
// a board was set up again from its words (from a browser, this move is that step): on the same phone
// or board, which makes the words and signs with both keys (one request, Ask::UpdateToNewWords), or
// on another device. A board that made new words itself signs with its old key until the app finishes
// the move on it (ADMIN_FINISH), once a chain has applied it; or abandons it (ADMIN_ABANDON), once a
// chain used the number for another operation. Until then it signs nothing else. It is AdminOwner's `update`, keeping the slots. With the new key on another
// device, that device signs first, as the new key (#12, #13), and only then does the current admin
// key sign it, so that key never signs an operation number the move doesn't use. The two halves
// joined are one operation: kept here, handed to the relayer, and sent on every chain where the
// owner exists.

import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { type Address, bytesToHex, getAddress, hexToBytes } from 'viem'
import { useApp } from '../app'
import { MOVE_LEVEL, SLOT_EXPECT_LEVEL } from '../board/client'
import { link, useLink } from '../board/link'
import { memberSession } from '../core/client'
import { AnswerReader, type AnswerCall, answers, asNewKeyRequest, joinHalves, newKeyHalf, readAdminKey, requestCbor, requestText } from '../lib/admin'
import { type ApplyState, type Other, Stopped, applyOn, handInUnsent, keepEarlier, ownerNow, whoseNumber } from '../lib/admin-apply'
import { type OwnerState, moveUnderWay, opOfCall, planNewWords, planUpdate, sameKey, sameOp, shortKey, verdict } from '../lib/admin-chain'
import { short } from '../lib/chain'
import { enabledChains } from '../lib/chains'
import { type AdminDeviceRecord, type Basis, type KeyRef, type OpRecord, getAdminDevice, ops, putOp, writeStrict } from '../lib/db'
import { RelayerError } from '../lib/relayer'
import { type Finding, findAdoption } from '../lib/relearn'
import { ErrorLine, Panel, Progress, Qr, Screen, type StepSpec, Term, useAction } from '../ui'
import { useAdminDevice } from './admin'
import { SignOperation } from './admin-sign'
import { CodeReader } from './reader'
import { BoardRelearn } from './relearn'
import { BoardKey, type BoardRead, OwnerAddress } from './setup'
import { ApplyRow } from './slots'

type Device = 'board' | 'phone'
/** where the admin key is now */
type Source = 'browser' | Device

const deviceName = (d: Device) => (d === 'board' ? 'board' : 'phone')
const whereNow = (s: Source) => (s === 'browser' ? 'in this browser' : `on your ${deviceName(s)}`)
const UPDATE = (key: KeyRef): OpRecord['op'] => ({ kind: 'update', key, reset: false })
const NEW_WORDS: OpRecord['op'] = { kind: 'new-words', reset: false }

type Stage =
  | { kind: 'reading' }
  /** `note`: what the member reads after giving a move up */
  | { kind: 'choose'; note?: string }
  | { kind: 'key'; device: Device }
  /** the device signs the update as the new key: its half */
  | { kind: 'sign'; device: Device; key: KeyRef; number: number; signer: KeyRef; basis: Basis; request: string }
  /** the new key's half is in and the update kept, unanswered: the phone or the board that holds
   * the admin key now signs its half */
  | { kind: 'current'; device: Device; half: Uint8Array; rec: OpRecord; signer: KeyRef; ready: boolean }
  /** the phone or the board that holds the admin key makes new words and signs the update with both
   * keys */
  | { kind: 'words'; rec: OpRecord; signer: KeyRef }
  /** the board that holds the admin key, connected to make new words (level 6): a move it signed
   * before and waits to finish or abandon comes first */
  | { kind: 'board-words' }
  /** that board serves another owner, set up again from words that had become your admin key: it
   * relearns your owner first (screens/relearn.tsx), then goes on to new words */
  | { kind: 'board-relearn'; read: BoardRead; finding: Finding }
  /** the board's pending move to new words under `number`, as the chains decide it: a chain applied
   * it (finish), or another operation under its number (abandon); or no chain has that number yet,
   * and this browser can't go on with the move (open) */
  | { kind: 'board-pending'; number: number; key: KeyRef; decide: 'finish' | 'abandon' | 'open'; where: string[]; others: string[] }
  /** the phone's answer to the move to new words, in memory only: kept (and so handed in with
   * anything) once the member says the new words are written down. Until then the list holds the
   * unanswered request, and the phone's list the answer */
  | { kind: 'written'; rec: OpRecord & { device: Device } }
  /** signed and joined: handed to the relayer and sent */
  | { kind: 'send'; device: Device; rec: OpRecord }
  /** under the move's number the admin device had signed another operation, now kept and handed
   * on: the move starts again, under the next number */
  | { kind: 'again'; text: string }

/** The move's step bar: to another device, its key read, both keys sign, then sent; or new words on
 * the device that holds the admin key, then sent (and finished on a board that made them). None
 * while this browser reads where the move stands. */
function moveSteps(stage: Stage): StepSpec | null {
  const label = 'Moving your admin key'
  const toDevice = ['Where it goes', 'The new device', 'Sign the move', 'Send it']
  const newWords = ['Where it goes', 'New words', 'Send it']
  switch (stage.kind) {
    case 'reading':
      return null
    case 'choose':
    case 'again':
      return { label, steps: toDevice, at: 0 }
    case 'key':
      return { label, steps: toDevice, at: 1 }
    case 'sign':
    case 'current':
      return { label, steps: toDevice, at: 2 }
    case 'board-pending':
      return { label, steps: newWords, at: stage.decide === 'finish' ? 2 : 1 }
    case 'words':
    case 'board-words':
    case 'board-relearn':
    case 'written':
      return { label, steps: newWords, at: 1 }
    case 'send':
      return stage.rec.ownWords ? { label, steps: newWords, at: 2 } : { label, steps: toDevice, at: 3 }
  }
}

export function MoveAdminKey() {
  const { env, reload } = useApp()
  const dev = useAdminDevice()
  const owner = getAddress(dev.owner)
  const source: Source = dev.adminDevice
  const [stage, setStage] = useState<Stage>({ kind: 'reading' })
  const [now, setNow] = useState<{ list: OpRecord[]; states: OwnerState[] } | null>(null)
  const act = useAction()

  function read(note?: string) {
    setStage({ kind: 'reading' })
    return act.run(async (step) => {
      step('Reading your Winterlock signer on each chain, and its operations at the relayer')
      const n = await ownerNow(env, owner)
      setNow(n)
      const local = await ops(env.db, owner)
      const open = (rec: OpRecord) => {
        const v = n.states.map((st) => verdict(n.remote, st, rec, dev.firstAdmin))
        return v.includes('open') && !v.includes('other')
      }
      // a move signed and kept here that hasn't ended: go on with it from the hand-in. From this
      // browser it ends when the words here are deleted; from a device, once the relayer or a chain
      // has it (and this browser's record names the device that holds the admin key now)
      const rec = moveUnderWay(n.list, local, dev.firstAdmin, n.states)
      if (rec && (source === 'browser' ? !!dev.adminSeed : open(rec) || rec.device !== source)) return setStage({ kind: 'send', device: rec.device, rec })
      // the new key's half is kept, and the admin key's isn't in: the device that holds it signs now
      if (source !== 'browser') {
        const halfRec = [...local].reverse().find((o) => !o.call && o.half && o.device && o.op.kind === 'update')
        const plan = halfRec && open(halfRec) && planUpdate(n.list, (halfRec.op as { key: KeyRef }).key, dev.firstAdmin, n.states)
        if (halfRec && plan && !('answered' in plan) && plan.number === halfRec.number)
          return setStage({ kind: 'current', device: halfRec.device!, half: hexToBytes(halfRec.half!), rec: halfRec, signer: plan.signer, ready: source === 'phone' })
      }
      setStage({ kind: 'choose', note })
    })
  }
  useEffect(() => {
    void read()
  }, [])

  /** The device's key read: the move's number, and the admin key that signs it, which must be this
   * browser's. */
  async function withKey(device: Device, key: KeyRef, adopted: BoardRead['adopted'] = null) {
    await act.run(async () => {
      const plan = planUpdate(now!.list, key, dev.firstAdmin, now!.states)
      if ('answered' in plan) return setStage({ kind: 'send', device, rec: plan.answered })
      if (adopted && (adopted.owner.toLowerCase() !== owner.toLowerCase() || adopted.number !== plan.number))
        throw new Error(
          `This board already became the admin key of ${adopted.owner.toLowerCase() === owner.toLowerCase() ? 'your Winterlock signer' : 'another signer'} with operation ${adopted.number}, and a board does that once. Erase it from its menu (hold both buttons), then set it up again here.`,
        )
      if (source === 'browser' && !sameKey(plan.signer, await browserKey())) throw new Error('Your Winterlock signer’s admin key isn’t the one in this browser any more: another device holds it.')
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

  /** The device's half is in: the current admin key signs the same update, here with this
   * browser's words, or on the phone or the board that holds it (stage `current`). */
  async function withHalf(half: Uint8Array) {
    const st = stage as Extract<Stage, { kind: 'sign' }>
    await act.run(async (step) => {
      await newKeyHalf(half, owner, st.number, st.key, false)
      const op = UPDATE(st.key)
      const rec: OpRecord = { owner: owner.toLowerCase(), number: st.number, op, request: await requestText(owner, st.number, op), basis: st.basis, at: Date.now(), device: st.device, from: source }
      // the new key's half with it, from a device: a reload goes on from there
      if (source !== 'browser') rec.half = bytesToHex(half)
      // into the list before the admin key signs: this number is this operation's from now on
      await putOp(env.db, rec).catch((e) => {
        throw /already another operation/.test(String(e)) ? new Error(`Another tab took operation ${st.number}. Start the move again.`) : e
      })
      // the board that holds the admin key is connected first, in place of a new board
      if (source !== 'browser') return setStage({ kind: 'current', device: st.device, half, rec, signer: st.signer, ready: source === 'phone' })
      step('Signing the move with your admin key in this browser')
      const s = memberSession()
      let current: Uint8Array
      try {
        await s.call('fromAdminSeed', { seed: hexToBytes(dev.adminSeed!) })
        current = await s.call<Uint8Array>('adminSign', { request: await requestCbor(rec.request) })
      } finally {
        s.end()
      }
      await keepJoined(rec, current, half, st.signer, st.device)
    })
  }

  /** The current admin key's half and the new key's, joined and checked as the update, kept in one
   * write with the device that holds the new key, which a reload resumes from (moveUnderWay). */
  async function keepJoined(rec: OpRecord, current: Uint8Array, half: Uint8Array, signer: KeyRef, device: Device) {
    const got = await joinHalves(current, half)
    const wrong = answers(got.read, owner, rec.number, rec.op)
    if (wrong) throw new Error(wrong)
    if (!sameKey(got.call.signer, signer)) throw new Error('The update is signed by another admin key than your Winterlock signer’s.')
    const { half: _half, ...answered } = rec
    await keepAnswered({ ...answered, signer: got.call.signer, call: got.call.call, at: Date.now(), device })
  }

  /** The answered move, kept in place of its request; another tab's answer kept first under this
   * number refuses it, and this one leaves nothing behind. */
  async function keepAnswered(done: OpRecord & { device: Device }, next: Stage = { kind: 'send', device: done.device, rec: done }) {
    await putOp(env.db, done).catch((e) => {
      throw /already another operation/.test(String(e))
        ? new Error(
            `Another tab of yours kept another operation under number ${done.number} first: this move is never used, and your admin key stays ${whereNow(source)}. A board that signed it becomes no other signer’s admin key: erase it from its menu, set it up again, and start the move again.`,
          )
        : e
    })
    setStage(next)
  }

  /** The current admin device's half, from the phone or the board that holds the admin key. */
  async function withCurrent(current: Uint8Array) {
    const st = stage as Extract<Stage, { kind: 'current' }>
    await keepJoined(st.rec, current, st.half, st.signer, st.device)
  }

  /** The phone or the board that holds the admin key makes new words: the request, kept first as
   * the move to new words under the walk's number. */
  async function newWords(number?: number) {
    const plan = planNewWords(now!.list, dev.firstAdmin, now!.states)
    if (number !== undefined && plan.number !== number) throw new Error(`Operation ${number} isn’t the next one of your Winterlock signer any more. Start the move again.`)
    const rec: OpRecord = { owner: owner.toLowerCase(), number: plan.number, op: NEW_WORDS, request: await requestText(owner, plan.number, NEW_WORDS), basis: plan.basis, at: Date.now(), from: source }
    await putOp(env.db, rec).catch((e) => {
      throw /already another operation/.test(String(e)) ? new Error(`Another tab took operation ${plan.number}. Start the move again.`) : e
    })
    setStage({ kind: 'words', rec, signer: plan.signer })
  }
  const startNewWords = () => act.run(() => newWords())

  /** The board that holds the admin key, connected and read: a move to new words it signed before
   * comes first (`boardPending`); else its new words, planned as the phone's are. */
  async function boardForWords(r: BoardRead) {
    await act.run(async (step) => {
      const st = await link.need().status()
      if (st.protocol < MOVE_LEVEL)
        throw new Error(`This board runs firmware ${st.version}, which can’t make new words for your admin key. Update it to firmware 0.5.0 or later at winterlock.eth.limo/board/, then connect it again.`)
      if ((r.adopted?.owner ?? r.owner).toLowerCase() !== owner.toLowerCase()) {
        // set up again from words that had become your admin key: it relearns your owner first, if a
        // chain holds its key as your owner's admin key
        if (!r.adopted) {
          step('The board serves another signer. Reading your Winterlock signer on each chain, and the update that made the board’s key its admin key')
          const finding = await findAdoption(env, owner, r.firstAdmin)
          if (finding.kind !== 'not-admin') return setStage({ kind: 'board-relearn', read: r, finding })
        }
        throw new Error('This board serves another signer: connect the one that holds your Winterlock signer’s admin key.')
      }
      if (st.moving) return boardPending({ number: st.moving.number, key: { verifier: r.firstAdmin.verifier, key: st.moving.key }, reset: st.moving.reset }, r.firstAdmin, step)
      if (!sameKey(planNewWords(now!.list, dev.firstAdmin, now!.states).signer, r.firstAdmin)) throw new Error('This board doesn’t hold your Winterlock signer’s admin key: connect the one that does.')
      await newWords()
    })
  }

  /** The board signed a move to new words under `m.number` and signs nothing else until the app
   * finishes or abandons it. A chain that has applied that number decides: the move (finish) or
   * another operation (abandon). The board takes the app's word for it, so only a chain's state
   * counts here, not the relayer's list alone. Before any chain has the number, this browser goes on
   * with the move: from its answer, kept here; else the board signs the same request again (the same
   * bytes, no new words), if the number is still the walk's next one. */
  async function boardPending(m: { number: number; key: KeyRef; reset: boolean }, boardKey: KeyRef, step: (what: string) => void) {
    step('Reading your Winterlock signer on each chain, and its operations at the relayer')
    const n = await ownerNow(env, owner)
    setNow(n)
    const move: OpRecord = { owner: owner.toLowerCase(), number: m.number, op: { kind: 'update', key: m.key, reset: m.reset }, request: '', at: Date.now() }
    const chains = enabledChains()
    const said = n.states.flatMap((st, i) => (st.exists && st.counter >= m.number ? [{ name: chains[i].name, kind: verdict(n.remote, st, move, dev.firstAdmin) }] : []))
    // a chain that applied the move finishes it; another that applied another operation under the
    // number is named on the finish panel: the old words' key stays the admin key there
    const mine = said.filter((x) => x.kind === 'mine').map((x) => x.name)
    const other = said.filter((x) => x.kind === 'other').map((x) => x.name)
    if (mine.length) return setStage({ kind: 'board-pending', number: m.number, key: m.key, decide: 'finish', where: mine, others: other })
    if (other.length) return setStage({ kind: 'board-pending', number: m.number, key: m.key, decide: 'abandon', where: other, others: [] })
    const local = (await ops(env.db, owner)).find((o) => o.number === m.number)
    if (local?.call && local.op.kind === 'update' && sameKey(local.op.key, m.key)) return setStage({ kind: 'send', device: 'board', rec: local })
    const plan = planNewWords(n.list, dev.firstAdmin, n.states)
    const op: OpRecord['op'] = { kind: 'new-words', reset: m.reset }
    if (plan.number === m.number && sameKey(plan.signer, boardKey)) {
      if (local && !local.call && sameOp(local.op, op)) return setStage({ kind: 'words', rec: local, signer: plan.signer })
      const rec: OpRecord = { owner: owner.toLowerCase(), number: m.number, op, request: await requestText(owner, m.number, op), basis: plan.basis, at: Date.now(), from: 'board' }
      await putOp(env.db, rec)
      return setStage({ kind: 'words', rec, signer: plan.signer })
    }
    setStage({ kind: 'board-pending', number: m.number, key: m.key, decide: 'open', where: [], others: [] })
  }

  /** The answer to the move to new words, from the phone or the board: the update it names, kept as
   * the move. The phone's is kept once the member says the new words are written down; the board
   * asked three of them back before it signed. */
  async function withWords(call: AnswerCall) {
    const st = stage as Extract<Stage, { kind: 'words' }>
    const op = opOfCall(call.call)
    const device = source as Device
    if (op?.kind !== 'update' || op.reset !== (st.rec.op as { reset: boolean }).reset) throw new Error(`The ${deviceName(device)}’s answer isn’t the move of your admin key to new words.`)
    const rec = { ...st.rec, op, signer: call.signer, call: call.call, at: Date.now(), device, ownWords: true as const }
    if (device === 'board') return keepAnswered(rec)
    // not kept yet: kept, it would go with any hand-in of this browser's
    setStage({ kind: 'written', rec })
  }

  /** The new device is gone: this browser gives the move up. The new key's half leaves the record,
   * so this browser can never finish the move onto a key nobody holds; the record stays a request
   * under its number, which the next plan may replace. */
  async function giveUp() {
    const st = stage as Extract<Stage, { kind: 'current' }>
    await act.run(async () => {
      const { half: _half, device: _device, ...request } = st.rec
      await putOp(env.db, request)
      const k = shortKey((st.rec.op as { key: KeyRef }).key)
      const admin = deviceName(source as Device)
      const out = source === 'phone' ? 'to clear the admin app’s data and enter your admin words again' : 'to erase it from its menu and set it up again from its words'
      setStage({
        kind: 'choose',
        note: `This browser gave the move to key ${k} up and can no longer finish it. Start the move again with another device. If your ${admin} had already signed its half, it refuses anything else under number ${st.rec.number} and shows that half: don’t hand that half in anywhere. Its way out is then ${out}: it then no longer knows what it signed, with the risk named there, and the move takes number ${st.rec.number} again.`,
      })
    })
  }

  /** Under the move's number the admin device had signed another operation: kept and handed on
   * (`keepEarlier`), and the move starts again, under the next number. */
  async function earlier(rec: OpRecord, _step: (what: string) => void, how: Other) {
    await keepEarlier(env, dev.firstAdmin, rec, how)
    const newBoard = stage.kind === 'current' && stage.device === 'board'
    setStage({
      kind: 'again',
      text: `Under number ${rec.number} your ${source === 'browser' ? 'admin key' : deviceName(source)} had signed another operation: it is kept now, and the relayer has it. The move takes the next number.${newBoard ? ` The new board signed as the new key under number ${rec.number}, and a board does that once: erase it from its menu, then set it up again for the move.` : ''}`,
    })
  }

  return (
    <Screen title="Move your admin key" back="/" testid="move-admin" steps={moveSteps(stage)}>
      <Progress step={act.step} started={act.started} />
      <ErrorLine error={act.error} />
      {stage.kind === 'choose' && stage.note && (
        <Panel tone="warn" testid="move-given-up">
          <p>{stage.note}</p>
        </Panel>
      )}
      {stage.kind === 'choose' && source === 'browser' && <Choose onChoose={(device) => setStage({ kind: 'key', device })} />}
      {stage.kind === 'choose' && source !== 'browser' && (
        <ChooseFromDevice source={source} busy={act.busy} onChoose={(device) => setStage({ kind: 'key', device })} onNewWords={source === 'board' ? () => setStage({ kind: 'board-words' }) : startNewWords} />
      )}
      {stage.kind === 'board-words' && (
        <>
          <Panel testid="move-board-words-connect">
            <p>Connect the board that holds your admin key, and unlock it.</p>
          </Panel>
          {!act.busy && !act.error && <BoardKey onRead={boardForWords} />}
          {act.error && (
            <p>
              <button type="button" class="btn btn--secondary" data-testid="move-board-words-again" onClick={() => {
                act.setError(null)
                void link.disconnect()
              }}>
                Connect the board again
              </button>
            </p>
          )}
          <p>
            <button type="button" class="btn btn--secondary" onClick={() => setStage({ kind: 'choose' })}>
              Another device
            </button>
          </p>
        </>
      )}
      {stage.kind === 'board-relearn' && (
        <>
          <BoardRelearn owner={owner} boardKey={stage.read.firstAdmin} finding={stage.finding} onDone={(adopted) => boardForWords({ ...stage.read, adopted })} />
          <p>
            <button type="button" class="btn btn--secondary" onClick={() => setStage({ kind: 'choose' })}>
              Another device
            </button>
          </p>
        </>
      )}
      {stage.kind === 'board-pending' && stage.decide === 'finish' && <BoardFinish number={stage.number} newKey={stage.key} where={stage.where} others={stage.others} />}
      {stage.kind === 'board-pending' && stage.decide === 'abandon' && (
        <BoardAbandon number={stage.number} where={stage.where} onAbandoned={() => read(`The board abandoned its move to new words under number ${stage.number} and keeps its key. The new words it showed sign nothing on the board. Keep their paper as safe as your admin key’s words: the signed move still exists, and on a chain that applied it under number ${stage.number} the new words’ key would be your admin key. Start the move again if you want to.`)} />
      )}
      {stage.kind === 'board-pending' && stage.decide === 'open' && (
        <Panel tone="warn" testid="move-board-open">
          <p>
            Your board signed a move of your admin key to new words, key {shortKey(stage.key)}, under number {stage.number}. No chain has applied operation {stage.number} yet, and this browser can’t go on with that move: another browser of yours may have
            started it. Go on there: its “Move your admin key” hands the move in. Once a chain has applied operation {stage.number}, come back here: you then finish or abandon the move on the board.
          </p>
        </Panel>
      )}
      {stage.kind === 'key' && stage.device === 'board' && <BoardForMove onRead={(r) => withKey('board', r.firstAdmin, r.adopted)} />}
      {stage.kind === 'key' && stage.device === 'phone' && <PhoneForMove onRead={(k) => withKey('phone', k)} />}
      {stage.kind === 'key' && (
        <p>
          <button type="button" class="btn btn--secondary" onClick={() => setStage({ kind: 'choose' })}>
            Another device
          </button>
        </p>
      )}
      {stage.kind === 'sign' && <DeviceSigns stage={stage} source={source} owner={owner} busy={act.busy} onHalf={withHalf} />}
      {stage.kind === 'current' && source !== 'browser' && (
        <>
          <Panel testid="move-current">
            <p>
              The {deviceName(stage.device)} signed. Now your {deviceName(source)} signs operation {stage.rec.number} with your admin key: it moves your admin key to the {deviceName(stage.device)}’s key, {shortKey((stage.rec.op as { key: KeyRef }).key)}. The slots stay as they are.
            </p>
            <p data-testid="move-current-only-if">
              Go on only if the {deviceName(stage.device)} still holds key {shortKey((stage.rec.op as { key: KeyRef }).key)}, or you have its 12 words written down. Once your {deviceName(source)} has signed, number {stage.rec.number} belongs to this move, and after the move only those words sign for your admin key.
            </p>
          </Panel>
          {!stage.ready && <CurrentBoard signer={stage.signer} onReady={() => setStage({ ...stage, ready: true })} />}
          {stage.ready && (
          <SignOperation
            key={stage.rec.number}
            owner={owner}
            op={stage.rec}
            signer={stage.signer}
            firstAdmin={dev.firstAdmin}
            adminDevice={source}
            title={`Operation ${stage.rec.number}: your admin key to the ${deviceName(stage.device)}`}
            what={null}
            boardCheck={`Check on the board: operation ${stage.rec.number}, a new admin key for the signer below; the slots stay. Then hold both buttons`}
            onHalf={withCurrent}
            onEarlier={earlier}
          />
          )}
          <p>
            <button type="button" class="btn btn--secondary" data-testid="move-give-up" disabled={act.busy} onClick={giveUp}>
              The {deviceName(stage.device)} with key {shortKey((stage.rec.op as { key: KeyRef }).key)} is gone: give this move up
            </button>
          </p>
        </>
      )}
      {stage.kind === 'words' && (
        <>
          <Panel testid="move-words">
            <p>
              Operation {stage.rec.number}: your {deviceName(source as Device)} makes <strong>12 new words</strong>, and the key they give becomes your admin key on every chain where your Winterlock signer is, once that chain has applied the move. Write the new words down
              and check them on the {deviceName(source as Device)} before it signs: from then on they are your admin key’s backup. Keep the paper with the words it holds now as well: until a chain has applied the move, they are still its admin key’s words. The
              slots stay as they are: your devices go on signing.
            </p>
            {source === 'board' && (
              <p data-testid="move-words-board">
                The board makes the new words’ key after you have checked them (about a minute and a half), then asks “Sign it?”. Once a chain has applied the move, you finish it on the board here, and from then on it signs with the new words. Until then it signs
                nothing else.
              </p>
            )}
          </Panel>
          <SignOperation
            key={stage.rec.number}
            owner={owner}
            op={stage.rec}
            signer={stage.signer}
            firstAdmin={dev.firstAdmin}
            adminDevice={source as Device}
            title={`Operation ${stage.rec.number}: new words for your admin key`}
            what={null}
            boardCheck={`Follow the board: check operation ${stage.rec.number} and your Winterlock signer, write down the 12 new words it shows and pick the three it asks for. It then makes their key, and asks “Sign it?”: hold both buttons. (A board that signed this move before shows no words: it signs the same move again, to the words it showed then.)`}
            onSigned={withWords}
            onEarlier={earlier}
            relearn={source === 'phone' ? 'first' : undefined}
          />
        </>
      )}
      {stage.kind === 'again' && (
        <Panel tone="warn" testid="move-again">
          <p>{stage.text}</p>
          <button class="btn btn--primary" type="button" data-testid="move-start-again" onClick={() => read()}>
            Start the move again
          </button>
        </Panel>
      )}
      {stage.kind === 'written' && <WordsWritten rec={stage.rec} busy={act.busy} onGo={() => act.run(() => keepAnswered(stage.rec))} />}
      {stage.kind === 'send' && <SendMove rec={stage.rec} device={stage.device} source={source} owner={owner} dev={dev} onMoved={reload} />}
    </Screen>
  )
}

function Choose(props: { onChoose(d: Device): void }) {
  return (
    <>
      <Panel tone="warn" testid="move-why">
        <p>Your admin key is in this browser now: anything that takes over this browser controls your Winterlock signer.</p>
        <p>
          Move it to an offline device, which makes{' '}
          <Term tip="Their key becomes your admin key on every chain where your Winterlock signer is. There the words this browser holds then control nothing, and this browser deletes them: a key that has been in this browser stays as exposed as the browser was. The slots stay as they are: this browser and your other devices go on signing.">
            12 new words
          </Term>
          .
        </p>
      </Panel>
      <div class="actions">
        <button class="btn btn--primary" type="button" data-testid="move-board" onClick={() => props.onChoose('board')}>
          To the board
        </button>
        <button type="button" class="btn btn--secondary" data-testid="move-phone" onClick={() => props.onChoose('phone')}>
          To the admin app on an offline phone
        </button>
      </div>
    </>
  )
}

/** The admin key on the phone or the board, to new words: when it is recommended, and where the new
 * words go. A board makes no new words for its own move: another device holds them. */
function ChooseFromDevice(props: { source: Device; busy: boolean; onChoose(d: Device): void; onNewWords(): void }) {
  return (
    <>
      <Panel testid="move-why">
        <p>
          Your admin key is on your {deviceName(props.source)}. Moving it to{' '}
          <Term
            tip={`Their key becomes your admin key on every chain where your Winterlock signer is; there the words your ${deviceName(props.source)} holds now then control nothing. The slots stay as they are: your devices go on signing.`}
          >
            12 new words
          </Term>{' '}
          is{' '}
          <Term tip="A device that no longer knows what its words signed could sign another operation under a number they signed for before. New words start with a complete list.">recommended</Term> after the
          phone’s app data was cleared, or a board was set up again from its words.
        </p>
      </Panel>
      <div class="actions">
        {props.source === 'phone' ? (
          <>
            <button class="btn btn--primary" type="button" data-testid="move-phone-words" disabled={props.busy} onClick={props.onNewWords}>
              New words on this phone
            </button>
            <button type="button" class="btn btn--secondary" data-testid="move-board" onClick={() => props.onChoose('board')}>
              To a board
            </button>
          </>
        ) : (
          <>
            <button class="btn btn--primary" type="button" data-testid="move-board-words" disabled={props.busy} onClick={props.onNewWords}>
              New words on this board
            </button>
            <button type="button" class="btn btn--secondary" data-testid="move-phone" onClick={() => props.onChoose('phone')}>
              To the admin app on an offline phone
            </button>
            <button type="button" class="btn btn--secondary" data-testid="move-board" onClick={() => props.onChoose('board')}>
              To another board
            </button>
          </>
        )}
      </div>
    </>
  )
}

/** Before the phone's move to new words leaves this browser: an older answer of the phone's can come
 * back under the number (one whose words were thrown away after a try that seemed to fail), and once
 * it is handed in, only the words the phone showed then sign for the admin key. */
function WordsWritten(props: { rec: OpRecord & { device: Device }; busy: boolean; onGo(): void }) {
  const [ticked, setTicked] = useState(false)
  const key = (props.rec.op as { key: KeyRef }).key
  return (
    <Panel tone="warn" testid="move-written">
      <p data-testid="move-written-key">
        Operation {props.rec.number} moves your admin key to key <strong>{shortKey(key)}</strong>. After this step only the 12 words your phone showed when it signed this move sign for your admin key. Hand it in only if you have them written down.
      </p>
      <label>
        <input type="checkbox" data-testid="move-words-written" checked={ticked} onChange={(e) => setTicked((e.target as HTMLInputElement).checked)} /> I have these 12 words written down
      </label>
      <div class="actions">
        <button class="btn btn--primary" type="button" data-testid="move-hand-in" disabled={!ticked || props.busy} onClick={() => ticked && props.onGo()}>
          Hand it in
        </button>
      </div>
      <p class="t-muted t-small">
        Without them, don’t hand it in: the move is not kept in this browser, and your admin key stays on your phone. But your phone signs nothing else under number {props.rec.number} while its list holds this move. Its way out is to clear the admin
        app’s data and enter your current 12 admin words again: it then no longer knows what it signed, with the risk the app names when you clear it, and its first signature should be a move to new words again.
      </p>
    </Panel>
  )
}

/** The board that holds the admin key now, connected and unlocked to sign the move: its key must be
 * the one that signs it (a new board still connected is not). */
function CurrentBoard(props: { signer: KeyRef; onReady(): void }) {
  const [wrong, setWrong] = useState<string | null>(null)
  return (
    <>
      <Panel testid="move-current-board">
        <p>Connect the board that holds your admin key now, and unlock it. If the new board is still connected, connect the other one in its place.</p>
      </Panel>
      <BoardKey onRead={(r) => (sameKey(r.firstAdmin, props.signer) ? props.onReady() : setWrong('This board doesn’t hold your Winterlock signer’s admin key: connect the one that does.'))} />
      {wrong && (
        <>
          <ErrorLine error={wrong} />
          <button
            type="button"
            class="btn btn--secondary"
            data-testid="move-other-board"
            onClick={() => {
              setWrong(null)
              void link.disconnect()
            }}
          >
            Connect another board
          </button>
        </>
      )}
    </>
  )
}

/** The board, set up with new words: its key, and whether it already became an owner's admin key. */
function BoardForMove(props: { onRead(r: BoardRead): void }) {
  const [old, setOld] = useState<string | null>(null)
  async function read(r: BoardRead) {
    const st = await link.need().status()
    // below level 5 it could take the admin key over and then not sign this version's slot operations
    if (st.protocol < SLOT_EXPECT_LEVEL)
      return setOld(`This board runs firmware ${st.version}, which can’t become your Winterlock signer’s admin key. Update it to firmware 0.4.0 or later at winterlock.eth.limo/board/, then connect it again.`)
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
        if (!r.ownerMatches) throw new Error('The signer in this setup code doesn’t follow from its admin key: don’t use it.')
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

/** The board that holds the admin key, connected and unlocked, for a finish or an abandonment. */
function BoardReady(props: { children: ComponentChildren }) {
  const s = useLink()
  if (s.phase === 'connected' && s.status?.state === 'unlocked') return <>{props.children}</>
  return <BoardKey onRead={() => {}} />
}

/** The board's own move to new words, applied on a chain: the board finishes it (ADMIN_FINISH) and
 * signs with the new words from then on. It takes the app's word that a chain holds the new key under
 * that number, so this is shown only once a chain does. */
function BoardFinish(props: { number: number; newKey: KeyRef; where: string[]; others?: string[] }) {
  const others = props.others ?? []
  const act = useAction()
  const [finished, setFinished] = useState(false)
  async function finish() {
    await act.run(async (step, signal) => {
      step(`Check on the board: “Finish the move” under no. ${props.number}, then “Old words stop”. Then hold both buttons`)
      const st = await link.need().adminFinish(props.number, props.newKey.key, { signal })
      if (st.moving || st.key?.toLowerCase() !== props.newKey.key.toLowerCase()) throw new Error('The board still signs with another key: the move isn’t finished on it.')
      setFinished(true)
    })
  }
  if (finished)
    return (
      <Panel testid="move-finished">
        <p>
          The board signs with the new words now: key {shortKey(props.newKey)}. The words it signed with before sign nothing on it any more. On a chain that hasn’t applied operation {props.number}, they still count: keep their paper as safe as the new
          one.
        </p>
        <p>
          <a href="#/" data-testid="move-back">
            Back
          </a>
        </p>
      </Panel>
    )
  return (
    <Panel title="Finish the move on the board" testid="move-finish">
      <p>
        {props.where.join(' and ')} {props.where.length === 1 ? 'has' : 'have'} applied operation {props.number}: your admin key there is key {shortKey(props.newKey)}, the new words’ key. The board is still on the old words’ key, and signs nothing until
        you finish the move on it.
      </p>
      {others.length > 0 && (
        <p data-testid="move-finish-others">
          On {others.join(' and ')} operation {props.number} is another operation, so the move doesn’t apply there: your Winterlock signer is no longer the same on {others.join(' and ')} as on {props.where.join(' and ')}. Once the move is finished, an operation
          the board signs applies only where the new words’ key is your admin key, as on {props.where.join(' and ')}. If the old words’ key is still your admin key on {others.join(' and ')}, only the paper with the old words signs for it: keep it.
          Winterlock can’t make the chains agree again yet.
        </p>
      )}
      <BoardReady>
        <ErrorLine error={act.error} />
        {act.busy ? (
          <Progress step={act.step} started={act.started} onCancel={act.cancel} />
        ) : (
          <button class="btn btn--primary" type="button" data-testid="move-board-finish" onClick={finish}>
            Finish the move on the board
          </button>
        )}
      </BoardReady>
    </Panel>
  )
}

/** The board's own move to new words under a number a chain used for another operation: the board
 * abandons it (ADMIN_ABANDON) and keeps its key. */
function BoardAbandon(props: { number: number; where: string[]; onAbandoned(): void }) {
  const act = useAction()
  async function abandon() {
    await act.run(async (step, signal) => {
      step(`Check on the board: “Abandon the move”, no. ${props.number}. Then hold both buttons`)
      const st = await link.need().adminAbandon(props.number, { signal })
      if (st.moving) throw new Error('The board still waits to finish or abandon its move.')
      props.onAbandoned()
    })
  }
  return (
    <Panel title="Abandon the board’s move" tone="warn" testid="move-abandon">
      <p>
        Your board signed a move of your admin key to new words under number {props.number}, but on {props.where.join(' and ')} your Winterlock signer’s operation {props.number} is another operation: the move can’t apply there. Abandon it on the board: the board
        keeps its key and signs again.
      </p>
      <BoardReady>
        <ErrorLine error={act.error} />
        {act.busy ? (
          <Progress step={act.step} started={act.started} onCancel={act.cancel} />
        ) : (
          <button class="btn btn--primary" type="button" data-testid="move-board-abandon" onClick={abandon}>
            Abandon it on the board
          </button>
        )}
      </BoardReady>
    </Panel>
  )
}

/** The device signs the update to its own key, as the new key. */
function DeviceSigns(props: { stage: Extract<Stage, { kind: 'sign' }>; source: Source; owner: Address; busy: boolean; onHalf(half: Uint8Array): void }) {
  const { stage: st } = props
  const board = useAction()
  const [reader, setReader] = useState<AnswerReader | null>(null)
  const [progress, setProgress] = useState<string | undefined>()
  useEffect(() => {
    if (st.device === 'phone') AnswerReader.start().then(setReader)
  }, [])

  async function onBoard() {
    const half = await board.run(async (step, signal) => {
      step(`Check on the board: new admin key, operation ${st.number}, for the signer below; this board becomes its admin key; the slots stay. Then hold both buttons`)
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
        makes the {deviceName(st.device)}’s key your Winterlock signer’s admin key. Check that the {deviceName(st.device)} shows operation {st.number} and this signer:
      </p>
      <OwnerAddress address={props.owner} testid="move-owner" />
      <p class="t-muted t-small">
        Then {props.source === 'browser' ? 'this browser’s admin key' : `your ${deviceName(props.source)}, with your admin key,`} signs the same operation, and the two signatures together are the move.
      </p>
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
            <button class="btn btn--primary" type="button" data-testid="move-board-sign" onClick={onBoard}>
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
          <Qr text={st.request} />
        </div>
        <p class="t-muted t-small">Then sign on the phone. It shows an animated code: read it here.</p>
      </Panel>
      {reader && <CodeReader what="its animated answer" onText={onText} progress={progress} testid="move-answer-reader" />}
    </>
  )
}

/** The joined update: to the relayer's list, then this browser's record says where the admin key
 * is and forgets its words, then the relayer sends it on every chain where the owner exists. */
function SendMove(props: { rec: OpRecord; device: Device; source: Source; owner: Address; dev: AdminDeviceRecord; onMoved(): Promise<void> }) {
  const { env } = useApp()
  const { rec, device } = props
  const send = useAction()
  const [rows, setRows] = useState<{ [chain: number]: ApplyState }>({})
  const [clash, setClash] = useState<string | null>(null)
  const [moved, setMoved] = useState(false)
  /** the board made the new words itself: it finishes the move once a chain has applied it */
  const own = !!rec.ownWords && device === 'board'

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
          setClash(e.carried ? `${e.message} Your admin key stays ${whereNow(props.source)}.` : `${e.message} Your admin key stays ${whereNow(props.source)}. Start the move again: it is planned on your Winterlock signer as it is now.`)
          return
        }
        if (e instanceof RelayerError && e.status === 409) {
          // never used: the relayer's operation under this number comes first in the list, so the
          // walk's admin key isn't this move's, and the next visit starts a new move
          setClash(
            `Another browser of yours handed in operation ${rec.number} just before this one: this move is never used, and your admin key stays ${whereNow(props.source)}. A board that signed it becomes no other signer’s admin key: erase it from its menu, set it up again, and start the move again.`,
          )
          return
        }
        throw e
      }
      // this browser's words go only once the move is the operation under its number: the relayer
      // ignores one under a number a chain has passed, which its list read before couldn't show
      const whose = (await whoseNumber(env, enabledChains()[0], getAddress(props.owner), rec, props.dev.firstAdmin)).kind
      if (whose === 'other') {
        setClash(`Operation ${rec.number} of your Winterlock signer is another operation: this move is never used, and your admin key stays ${whereNow(props.source)}. A board that signed it becomes no other signer’s admin key: erase it from its menu, set it up again, and start the move again.`)
        return
      }
      if (whose === 'open') throw new Error('The relayer doesn’t list the move yet. Try again.')
      // the move is kept where every browser of the owner reads it: this browser's words go, and
      // its record says where the admin key is
      const d = await getAdminDevice(env.db)
      if (d && d.adminDevice !== device) {
        const { adminSeed: _gone, wordsMovedIn: _moved, ...rest } = d
        await writeStrict(env.db, 'device', [{ ...rest, adminDevice: device }])
      }
      setMoved(true)
      await props.onMoved()
      step('The relayer sends it on each chain where your Winterlock signer is')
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
        <button type="button" class="btn btn--secondary" data-testid="move-retry" onClick={handInAndApply}>
          Ask the relayer again
        </button>
      )}
      {moved && (
        <div data-testid="move-done" data-done={done ? 'yes' : 'no'}>
          <p>
            <strong>Your admin key is on your {deviceName(device)} now</strong>, with new words: key <span data-testid="move-new-key">{rec.op.kind === 'update' ? shortKey(rec.op.key) : ''}</span>. Its 12 words are your backup: keep them apart from this browser.
            {props.source === 'browser' ? ' This browser deleted the words it held.' : ''}
          </p>
          <p>
            <strong>The old 12 words control nothing</strong> on {created.length === chains.length ? 'any chain' : 'a chain'} once it has applied operation {rec.number}
            {done && created.length > 0 ? `, as ${created.map((c) => c.name).join(' and ')} ${created.length === 1 ? 'has' : 'have'}` : ''}. On a chain where your Winterlock signer isn’t yet, a setup from here applies the move first. Until then the old words still count there: whoever
            holds them could set your Winterlock signer up on that chain with another operation. Keep the paper with the old words as safe as the new one, or destroy it.
          </p>
          {/* the old board holds the old words' key until erased; not before the move has applied: until then it holds the only device copy of the admin key. Not for the board's own new words: it holds the new key too */}
          {done && created.length > 0 && rec.from === 'board' && !own && (
            <p data-testid="move-erase-board">
              {device === 'board' ? 'The board that held your admin key before still holds the old words’ key.' : 'Your board still holds the old words’ key.'} Erase it from its menu (hold both buttons).
            </p>
          )}
          {own && done && created.length > 0 && rec.op.kind === 'update' && <BoardFinish number={rec.number} newKey={rec.op.key} where={created.map((c) => c.name)} />}
          {own && done && created.length === 0 && (
            <p data-testid="move-finish-later">Your Winterlock signer isn’t on any chain yet. Once a setup has applied operation {rec.number} on a chain, come back to “Move your admin key” and choose “New words on this board”: you finish the move on the board then.</p>
          )}
          {done && !(own && created.length > 0) && (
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
