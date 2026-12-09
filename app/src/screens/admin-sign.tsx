// An admin operation signed on the admin device, as pairing and emptying a slot both ask for it:
// over USB on the board, in a member session with the admin key in this browser, or by QR codes
// with the phone. Every answer is read and checked the same way: for this owner, number and
// operation, its signature holding, and signed by the owner's admin key.

import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { hexToBytes } from 'viem'
import { link } from '../board/link'
import { memberSession } from '../core/client'
import { type AnswerCall, type AnswerRead, AnswerReader, answers, boardAnswer, requestCbor } from '../lib/admin'
import { sameKey } from '../lib/admin-chain'
import { short } from '../lib/chain'
import type { AdminDevice, Hex, KeyRef, OpRecord } from '../lib/db'
import { ErrorLine, Panel, Progress, Qr, useAction } from '../ui'
import { CodeReader } from './reader'

export interface SignOperationProps {
  owner: Hex
  /** the operation, with its request (`requestText`), kept in the list before it is shown */
  op: OpRecord
  /** the admin key that must sign it */
  signer: KeyRef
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
  onSigned: (call: AnswerCall, step: (what: string) => void) => Promise<void>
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
  const [reader, setReader] = useState<AnswerReader | null>(null)
  const [progress, setProgress] = useState<string | undefined>()
  const [answerError, setAnswerError] = useState<string | null>(null)

  useEffect(() => {
    if (adminDevice === 'phone') AnswerReader.start().then(setReader)
  }, [])

  async function finish(got: { read: AnswerRead; call: AnswerCall }, step: (what: string) => void = () => {}) {
    setAnswerError(null)
    const wrong = answers(got.read, props.owner, op.number, op.op)
    if (wrong) throw new Error(wrong)
    if (!sameKey(got.call.signer, props.signer)) throw new Error('This answer is signed by another admin key than your owner’s: other words?')
    await props.onSigned(got.call, step)
  }

  function onText(text: string): boolean {
    if (!/^ur:winterlock-admin-signature\//i.test(text.trim())) throw new Error('That isn’t the admin app’s answer: it shows an animated code after you sign.')
    const r = reader!.take(text)
    setProgress(r.done ? 'All parts are in.' : `${r.have} of ${r.of || '?'} parts`)
    if (!r.done) return false
    finish({ read: reader!.read(), call: reader!.call() }).catch((e) => setAnswerError(short(e)))
    return true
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
      await finish(await boardAnswer(cbor), step)
    })
  }

  const board = useAction()
  async function signOnBoard() {
    await board.run(async (step, signal) => {
      step(props.boardCheck)
      // the board's refusals come as it says them (BoardError)
      const cbor = await link.need().adminSign(await requestCbor(op.request), { signal })
      await finish(await boardAnswer(cbor), step)
    })
  }

  const code = props.code && (
    <p class="check-code" data-testid="check-code">
      {props.code}
    </p>
  )

  if (adminDevice === 'board')
    return (
      <Panel title={props.title} testid="board-sign-panel">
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
      <Panel title={props.title} testid="browser-sign-panel">
        {props.what}
        <ErrorLine error={here.error} />
        {here.busy ? (
          <Progress step={here.step} started={here.started} />
        ) : (
          <button type="button" data-testid="browser-sign" onClick={signHere}>
            Sign it with my admin key
          </button>
        )}
      </Panel>
    )

  return (
    <>
      <Panel title={props.title}>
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
      </Panel>
      {reader && <CodeReader what="its animated answer" onText={onText} progress={progress} testid="answer-reader" />}
      <ErrorLine error={answerError} />
    </>
  )
}
