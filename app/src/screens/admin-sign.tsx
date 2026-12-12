// An admin operation signed on the admin device, as pairing and emptying a slot both ask for it:
// over USB on the board, in a member session with the admin key in this browser, or by QR codes
// with the phone. Every answer is read and checked the same way: for this owner, number and
// operation, its signature holding, and signed by the owner's admin key.

import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { getAddress, hexToBytes } from 'viem'
import { useApp } from '../app'
import { MOVE_LEVEL, SLOT_EXPECT_LEVEL, numberUsed } from '../board/client'
import { link } from '../board/link'
import { memberSession } from '../core/client'
import { type AnswerCall, type AnswerRead, AnswerReader, answers, boardAnswer, earlierOps, opWords, readAdminKey, readAnswer, requestCbor, requestText } from '../lib/admin'
import { type Other, ownerBelow } from '../lib/admin-apply'
import { effectOn, opOfCall, sameKey, unfinishedMove } from '../lib/admin-chain'
import { short } from '../lib/chain'
import type { AdminDevice, Hex, KeyRef, OpRecord } from '../lib/db'
import { type Finding, findAdoption } from '../lib/relearn'
import { ErrorLine, Panel, Progress, Qr, useAction } from '../ui'
import { CodeReader } from './reader'
import { BoardRelearn, PhoneRelearn } from './relearn'

export interface SignOperationProps {
  owner: Hex
  /** the operation, with its request (`requestText`), kept in the list before it is shown */
  op: OpRecord
  /** the admin key that must sign it */
  signer: KeyRef
  /** the owner's first admin key, which its address follows from */
  firstAdmin: KeyRef
  adminDevice: AdminDevice
  /** with the admin key in this browser: its 12 words' seed */
  adminSeed?: Hex
  title: string
  /** what the operation does, in the words of the panel for this browser's admin key */
  what: ComponentChildren
  /** the words the board and the phone show for a key that goes into a slot, to compare */
  code?: string | null
  /** whose key those words are for */
  codeFor?: string
  /** what to check on the board before holding both buttons */
  boardCheck: string
  /** the checked answer's call; `step` shows what comes next */
  onSigned?: (call: AnswerCall, step: (what: string) => void) => Promise<void>
  /** in place of `onSigned`, for an update whose new key signed elsewhere (admin-move.tsx): the
   * current admin key's half, checked as this operation's and signed by `signer`, as the answer's
   * bytes, which the caller joins with the new key's (`joinHalves`) */
  onHalf?: (half: Uint8Array, step: (what: string) => void) => Promise<void>
  /** under this one's number the admin device signed another operation, which is kept and handed
   * on (`keepEarlier`), and the screen plans this one again, under the next number: the board or
   * the phone signed again one this one replaced (`earlierOps`), or the member confirmed the phone's
   * answer to a request this browser never made (`how` 'scanned', with the owner it was confirmed
   * on as its basis) */
  onEarlier: (rec: OpRecord, step: (what: string) => void, how: Other) => Promise<void>
  /** the phone or the board may serve another owner than `owner`, set up again from words that had
   * become its admin key: it relearns `owner` (screens/relearn.tsx). False during setup, whose owner
   * is the one the device serves. `first`: the phone's way to it comes before the request (the move
   * to new words, the step recommended after the phone's data was cleared) */
  relearn?: false | 'first'
  /** with the admin key in this browser: signed at once, once, as its button signs it (the trial
   * path's pairing); the button shows only if that didn't go through */
  auto?: boolean
}

/** What a key taken out of its slot, or replaced, no longer does (#39). */
export function StopsSigning() {
  return (
    <p data-testid="stops-signing">
      <strong>That key stops signing for every Safe your owner is in, on every chain,</strong> once each chain has applied the operation: the relayer sends it right away. Transactions it signed that nobody has sent yet stop counting too, so the
      other owners sign those again.
    </p>
  )
}

/** Keyed by the operation's number: a new operation starts it afresh. */
export function SignOperation(props: SignOperationProps) {
  const { op, adminDevice } = props
  const { env } = useApp()
  const [reader, setReader] = useState<AnswerReader | null>(null)
  /** a new reader for each answer read to its end: one that was refused, or put aside */
  const [readerKey, setReaderKey] = useState(0)
  const [progress, setProgress] = useState<string | undefined>()
  const [answerError, setAnswerError] = useState<string | null>(null)
  /** the board refused this operation: under its number it signed `rec`, which this browser asked
   * for before; `left`, the older ones to try after it */
  const [earlier, setEarlier] = useState<{ rec: OpRecord; left: OpRecord[] } | null>(null)
  /** the member says the phone refused this request: it signed another operation under its number */
  const [refused, setRefused] = useState(false)
  /** the phone's answer under this number to a request this browser never made, with what it does
   * to the owner as it is now, for the member to confirm */
  const [scanned, setScanned] = useState<{ rec: OpRecord; effect: string; newWords: boolean } | null>(null)
  /** the board serves another owner, and a chain says its key is this owner's admin key: it relearns
   * the owner first (`finding`: the chains as read) */
  const [boardRelearn, setBoardRelearn] = useState<{ key: KeyRef; finding: Finding } | null>(null)
  /** the member says the admin app answers that its words sign for one owner: it relearns the owner */
  const [phoneRelearn, setPhoneRelearn] = useState(false)
  /** the device relearned the owner */
  const [relearned, setRelearned] = useState(false)

  function readAgain() {
    setProgress(undefined)
    AnswerReader.start().then((r) => {
      setReader(r)
      setReaderKey((k) => k + 1)
    })
  }

  /** an automatic signature (`auto`) not tried yet: no button meanwhile */
  const [autoPending, setAutoPending] = useState(!!props.auto && adminDevice === 'browser')
  useEffect(() => {
    if (adminDevice === 'phone') readAgain()
    if (autoPending) void signHere().finally(() => setAutoPending(false))
  }, [])

  async function finish(got: { read: AnswerRead; bytes: Uint8Array; call(): AnswerCall }, step: (what: string) => void = () => {}) {
    setAnswerError(null)
    const r = got.read
    const wrong = answers(got.read, props.owner, op.number, op.op)
    // wrong for this operation, and the admin device's half of a move of the admin key to a key held
    // elsewhere, under this number: that move was never finished, and the device signs nothing else
    // under it
    const half = r.op.kind === 'update' && r.op.verifier && r.op.key ? { verifier: r.op.verifier, key: r.op.key } : null
    if (
      wrong &&
      half &&
      adminDevice !== 'browser' &&
      r.owner.toLowerCase() === props.owner.toLowerCase() &&
      r.number === String(op.number) &&
      r.signature.valid &&
      !r.signerIsNewKey &&
      !sameKey(r.signer, half) &&
      !(r.newKeySignature && r.newKeySignature !== 'missing' && r.newKeySignature.valid)
    )
      throw new Error(unfinishedMove(op.number, adminDevice, half))
    // the phone's answer for another operation under this number (it refused this one)
    const otherOp = adminDevice === 'phone' && got.read.owner.toLowerCase() === props.owner.toLowerCase() && got.read.number === String(op.number) && got.read.signature.valid
    if (wrong && !otherOp) throw new Error(wrong)
    if (!wrong && props.onHalf) {
      if (!sameKey(got.read.signer, props.signer)) throw new Error('This answer is signed by another admin key than your owner’s: other words?')
      return props.onHalf(got.bytes, step)
    }
    const call = got.call()
    if (!sameKey(call.signer, props.signer)) throw new Error('This answer is signed by another admin key than your owner’s: other words?')
    if (wrong) return otherAnswer({ read: got.read, call }, step)
    await props.onSigned!(call, step)
  }

  /** The phone's answer under this number for another operation: one this browser asked for before
   * and replaced, kept as the board's is; or one it never asked for, which the member confirms on
   * the owner as it is now before anything is kept. */
  async function otherAnswer(got: { read: AnswerRead; call: AnswerCall }, step: (what: string) => void) {
    const before = earlierOps(op).find((r) => !answers(got.read, props.owner, r.number, r.op))
    if (before) return props.onEarlier({ ...before, signer: got.call.signer, call: got.call.call, at: Date.now() }, step, 'phone')
    const other = opOfCall(got.call.call)
    if (!other) throw new Error('This answer’s operation doesn’t read.')
    step('Reading your owner as it is now')
    const basis = await ownerBelow(env, getAddress(props.owner), props.firstAdmin, op.number)
    if (!basis)
      throw new Error(
        `Your owner below number ${op.number} can’t be read here as it is now, or a chain has passed number ${op.number}: this answer can’t be confirmed, so it isn’t kept. The phone keeps it: read it again later.`,
      )
    setScanned({
      rec: { owner: props.owner, number: op.number, op: other, request: await requestText(props.owner as Hex, op.number, other), basis, signer: got.call.signer, call: got.call.call, at: Date.now() },
      effect: effectOn(basis, other),
      // an update the phone signed with the new key too: new words it made
      newWords: other.kind === 'update' && !got.read.signerIsNewKey && !!got.read.newKeySignature && got.read.newKeySignature !== 'missing' && got.read.newKeySignature.valid,
    })
  }

  function onText(text: string): boolean {
    if (!/^ur:winterlock-admin-signature\//i.test(text.trim())) throw new Error('That isn’t the admin app’s answer: it shows an animated code after you sign.')
    const r = reader!.take(text)
    setProgress(r.done ? 'All parts are in.' : `${r.have} of ${r.of || '?'} parts`)
    if (!r.done) return false
    const r2 = reader!
    finish({ read: r2.read(), bytes: r2.bytes(), call: () => r2.call() }, setProgress).catch((e) => {
      setAnswerError(short(e))
      readAgain()
    })
    return true
  }

  const keep = useAction()
  async function keepScanned() {
    const sc = scanned!
    await keep.run(async (step) => {
      step('Handing it to the relayer')
      await props.onEarlier(sc.rec, step, 'scanned')
    })
  }

  const here = useAction()
  /** The admin key in this browser signs the request, in a member session that ends at once; its
   * answer is read and checked as the board's is. */
  async function signHere() {
    await here.run(async (step) => {
      if (!props.adminSeed) throw new Error('This browser holds no admin key.')
      step('Signing with your admin key')
      const s = memberSession()
      let cbor: Uint8Array
      try {
        await s.call('fromAdminSeed', { seed: hexToBytes(props.adminSeed) })
        cbor = await s.call<Uint8Array>('adminSign', { request: await requestCbor(op.request) })
      } finally {
        s.end()
      }
      await finish(await readAnswer(cbor), step)
    })
  }

  /** The board, read before it signs for the owner: one that serves another owner, has adopted none
   * and whose key a chain holds as this owner's admin key relearns the owner first. True: the
   * relearn is offered, and nothing is signed now. Any other board goes on, and refuses what it
   * refuses as before. */
  async function boardRelearnFirst(step: (what: string) => void): Promise<boolean> {
    if (props.relearn === false) return false
    const c = link.need()
    const st = await c.status()
    if (st.state !== 'unlocked' || !st.owner || st.adopted || st.owner.toLowerCase() === props.owner.toLowerCase()) return false
    const k = await readAdminKey(await c.adminInfo())
    const key = { verifier: k.verifier, key: k.key }
    step('The board serves another owner. Reading your owner on each chain, and the update that made the board’s key its admin key')
    const finding = await findAdoption(env, getAddress(props.owner), key)
    if (finding.kind === 'not-admin') return false
    setBoardRelearn({ key, finding })
    return true
  }

  const board = useAction()
  async function signOnBoard() {
    await board.run(async (step, signal) => {
      if (await boardRelearnFirst(step)) return
      step(props.boardCheck)
      // a slot's operation of this version: a board below level 5 can't read its request
      if (op.op.kind === 'set' || op.op.kind === 'empty') {
        const st = await link.need().status()
        if (st.protocol < SLOT_EXPECT_LEVEL)
          throw new Error(`This board runs firmware ${st.version}, which can’t sign the slot operations this version asks for. Update it to firmware 0.4.0 or later at winterlock.eth.limo/board/, then connect it again.`)
      }
      // a move to new words the board makes itself (level 6): the request and the app's randomness;
      // the member writes the new words down and checks them on the board before it signs. A board
      // already moving under this number signs the same move again, with no new words
      if (op.op.kind === 'new-words') {
        const st = await link.need().status()
        if (st.protocol < MOVE_LEVEL)
          throw new Error(`This board runs firmware ${st.version}, which can’t make new words for your admin key. Update it to firmware 0.5.0 or later at winterlock.eth.limo/board/, then connect it again.`)
        if (st.moving && st.moving.number !== op.number)
          throw new Error(`This board is moving your admin key to new words under number ${st.moving.number}: finish or abandon that move first. Start “Move your admin key” again.`)
      }
      // the board's refusals come as it says them (BoardError)
      let cbor: Uint8Array
      try {
        cbor =
          op.op.kind === 'new-words'
            ? await link.need().adminNewWords(await requestCbor(op.request), crypto.getRandomValues(new Uint8Array(32)), { signal })
            : await link.need().adminSign(await requestCbor(op.request), { signal })
      } catch (e) {
        if (numberUsed(e)) return toEarlier(earlierOps(op))
        throw e
      }
      await finish(await readAnswer(cbor), step)
    })
  }

  /** The board holds another operation under this number: the latest of `left` this browser
   * asked for before, or none this browser holds. */
  function toEarlier(left: OpRecord[]) {
    setEarlier(null)
    if (!left.length)
      throw new Error(
        `The board signed another operation under number ${op.number}, one this browser doesn’t hold: another browser of yours may have asked for it. Come back once it has handed it to the relayer. If it is the board’s half of a move of your admin key that was never finished, finish the move first: open “Move your admin key” and choose the same device.`,
      )
    setEarlier({ rec: left[0], left: left.slice(1) })
  }

  /** The earlier operation, signed again on the board (the same bytes), checked as any answer, and
   * kept by the screen. */
  async function signEarlierOnBoard() {
    const e = earlier!
    await board.run(async (step, signal) => {
      if (await boardRelearnFirst(step)) return
      step(`Check on the board: operation ${e.rec.number}, ${opWords(e.rec.op)}. Then hold both buttons`)
      let cbor: Uint8Array
      try {
        cbor = await link.need().adminSign(await requestCbor(e.rec.request), { signal })
      } catch (x) {
        if (numberUsed(x)) return toEarlier(e.left)
        throw x
      }
      const got = await boardAnswer(cbor)
      const wrong = answers(got.read, props.owner, e.rec.number, e.rec.op)
      if (wrong) throw new Error(wrong)
      if (!sameKey(got.call.signer, props.signer)) throw new Error('This answer is signed by another admin key than your owner’s: other words?')
      await props.onEarlier({ ...e.rec, signer: got.call.signer, call: got.call.call, at: Date.now() }, step, 'board')
    })
  }

  /** the operation on its panels, for the tests: number, kind and slot */
  const opData = { 'data-number': op.number, 'data-op': op.op.kind, 'data-slot': 'slot' in op.op ? op.op.slot : undefined }

  const code = props.code && (
    <p class="check-code" data-testid="check-code">
      {props.code}
    </p>
  )

  const relearnedLine = relearned && (
    <p class="okline" data-testid="relearn-done">
      The {adminDevice === 'board' ? 'board' : 'admin app'} serves your owner again.
    </p>
  )

  if (adminDevice === 'board' && boardRelearn)
    return (
      <BoardRelearn
        owner={getAddress(props.owner)}
        boardKey={boardRelearn.key}
        finding={boardRelearn.finding}
        onDone={() => {
          setBoardRelearn(null)
          setRelearned(true)
        }}
      />
    )

  if (adminDevice === 'board' && earlier)
    return (
      <Panel title={`Operation ${op.number}: the board signed another one`} tone="warn" testid="board-earlier" data={opData}>
        <p data-testid="board-earlier-why" data-op={earlier.rec.op.kind} data-slot={'slot' in earlier.rec.op ? earlier.rec.op.slot : undefined}>
          Under number {op.number} the board signed another operation that this browser asked for before ({opWords(earlier.rec.op)}), and it signs no other under that number. Sign that one again on the board; then this one gets the next number.
        </p>
        {relearnedLine}
        <ErrorLine error={board.error} />
        {board.busy ? (
          <Progress step={board.step} started={board.started} onCancel={board.cancel} />
        ) : (
          <button type="button" data-testid="board-sign-earlier" onClick={signEarlierOnBoard}>
            Sign it on the board
          </button>
        )}
      </Panel>
    )

  if (adminDevice === 'board')
    return (
      <Panel title={props.title} testid="board-sign-panel" data={opData}>
        {code ? (
          <>
            <p>
              The board shows the operation and these words for {props.codeFor ?? 'the key'}. <strong>Check that they are the same:</strong>
            </p>
            {code}
          </>
        ) : (
          <p>The board shows the operation. Check it before you hold both buttons.</p>
        )}
        {relearnedLine}
        <ErrorLine error={board.error} />
        {board.busy ? (
          <Progress step={board.step} started={board.started} onCancel={board.cancel} />
        ) : (
          <button type="button" data-testid="board-sign" onClick={signOnBoard}>
            Sign it on the board
          </button>
        )}
      </Panel>
    )

  if (adminDevice === 'browser')
    return (
      <Panel title={props.title} testid="browser-sign-panel" data={opData}>
        {props.what}
        <ErrorLine error={here.error} />
        {here.busy || autoPending ? (
          <Progress step={here.step} started={here.started} />
        ) : (
          <button type="button" data-testid="browser-sign" onClick={signHere}>
            Sign it with my admin key
          </button>
        )}
      </Panel>
    )

  if (scanned)
    return (
      <Panel title={`Operation ${op.number}: an answer this browser didn’t ask for`} tone="warn" testid="phone-other" data={opData}>
        <p data-testid="phone-other-what">
          Under number {op.number} your admin key signed an operation that this browser didn’t ask for: another browser of yours may have. On your owner as it is now, it <strong>{scanned.effect}</strong>.
        </p>
        <p>Hand it in only if you meant it. Then this browser’s own operation gets the next number.</p>
        {scanned.newWords && (
          <p data-testid="phone-other-words">After this step only the 12 words your phone showed when it signed this move sign for your admin key. Hand it in only if you have them written down.</p>
        )}
        <ErrorLine error={keep.error} />
        {keep.busy ? (
          <Progress step={keep.step} started={keep.started} />
        ) : (
          <>
            <button type="button" data-testid="phone-other-keep" onClick={keepScanned}>
              Hand it in
            </button>{' '}
            <button
              type="button"
              class="secondary"
              data-testid="phone-other-cancel"
              onClick={() => {
                setScanned(null)
                readAgain()
              }}
            >
              Not this one
            </button>
          </>
        )}
        {!keep.busy && <p class="muted small">Not this one: the phone signs no other operation under number {op.number}, so this browser goes on only once your owner has an operation {op.number}.</p>}
      </Panel>
    )

  if (phoneRelearn)
    return (
      <PhoneRelearn
        owner={getAddress(props.owner)}
        signer={props.signer}
        back={`Back to operation ${op.number}`}
        onDone={() => {
          setPhoneRelearn(false)
          setRelearned(true)
          readAgain()
        }}
        onBack={() => {
          setPhoneRelearn(false)
          readAgain()
        }}
      />
    )

  const asked = earlierOps(op)
  const toRelearn = props.relearn !== false && (
    <button type="button" class="secondary" data-testid="relearn-phone" onClick={() => setPhoneRelearn(true)}>
      My admin app says this request is for another owner
    </button>
  )
  return (
    <>
      {props.relearn === 'first' && !relearned && (
        <Panel testid="relearn-first">
          <p>Was the admin app’s data cleared, or the app set up again from the same 12 words? Then it serves the owner its words make, and refuses this request until it has relearned your owner.</p>
          {toRelearn}
        </Panel>
      )}
      <Panel title={props.title} testid="phone-sign-panel" data={opData}>
        {relearnedLine}
        <p>Open “Sign a request” in the admin app and scan this code.</p>
        <div class="qr-box" data-testid="request-qr" data-value={op.request}>
          <Qr text={op.request} size={260} />
        </div>
        {code && (
          <>
            <p>
              The phone shows these words for {props.codeFor ?? 'the key'}. <strong>Check that they are the same:</strong>
            </p>
            {code}
          </>
        )}
        <p class="muted small">Then sign on the phone. It shows an animated code: read it here.</p>
        {!refused && (
          <div class="actions">
            <button type="button" class="secondary" data-testid="phone-refused" onClick={() => setRefused(true)}>
              The phone refused it
            </button>
            {props.relearn !== 'first' && toRelearn}
          </div>
        )}
      </Panel>
      {refused && (
        <Panel title={`Operation ${op.number}: the phone signed another one`} tone="warn" testid="phone-earlier" data={opData}>
          <p data-testid="phone-earlier-why" data-asked={asked.length}>
            Under number {op.number} the phone signed another operation, and it signs no other under that number.{' '}
            {asked.length ? `This browser asked for ${asked.map((r) => opWords(r.op)).join(', or ')} under it before. ` : 'This browser didn’t ask for it: another browser of yours may have. '}
            In the admin app, open “What this phone signed”, pick operation {op.number} and show its answer again: read it here. Then this one gets the next number.
          </p>
        </Panel>
      )}
      {reader && <CodeReader key={readerKey} what="its animated answer" onText={onText} progress={progress} testid="answer-reader" />}
      <ErrorLine error={answerError} />
    </>
  )
}
