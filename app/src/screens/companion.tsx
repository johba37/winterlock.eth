import { useEffect, useRef, useState } from 'preact/hooks'
import { exchanges } from '../lib/companion'
import { Refused } from '../lib/keylog'
import { Qr } from '../ui'
import type { CompanionAnswer } from '../wasm/admin'
import { CodeReader } from './reader'

interface Scan {
  action: 'enroll' | 'sign'
  answer: CompanionAnswer
  finish(data?: Uint8Array): void
}

// Mounted within VaultGate. Changing routes, locking, or dismissing the modal cancels the exchange.
export function Companion(props: { db: IDBDatabase }) {
  const [scan, setScan] = useState<Scan | null>(null)
  useEffect(() => {
    let pending: Scan | null = null
    exchanges.set(props.db, (answer, action) => new Promise((resolve, reject) => {
      if (pending) throw new Refused('Finish the open phone request first.')
      pending = {
        action, answer,
        finish(data) {
          if (pending?.answer !== answer) return
          pending = null
          setScan(null)
          if (data) resolve(data)
          else reject(new Refused('Phone request cancelled. Nothing submitted.'))
        },
      }
      setScan(pending)
    }))
    return () => {
      exchanges.delete(props.db)
      pending?.finish()
    }
  }, [props.db])
  return scan && <PhoneScan scan={scan} />
}

function PhoneScan({ scan }: { scan: Scan }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [progress, setProgress] = useState('')
  useEffect(() => { dialog.current?.showModal() }, [])
  function take(text: string) {
    const { have, of, done } = JSON.parse(scan.answer.take(text))
    setProgress(`${have} of ${of} parts`)
    if (done) scan.finish(scan.answer.result())
    return done
  }
  const qr = scan.answer.qr()
  return (
    <dialog ref={dialog} onCancel={() => scan.finish()} class="companion-dialog" aria-label="Offline phone">
      <h2>{scan.action === 'enroll' ? 'Set up signing on the phone' : 'Sign on the phone'}</h2>
      <p>Scan this code with the offline test phone. Check the request there, then scan its reply here.</p>
      <div data-testid="companion-request" data-action={scan.action} data-value={qr}>
        <Qr text={qr} size={300} />
      </div>
      <CodeReader what="the phone’s reply" onText={take} progress={progress} testid="companion-reader" />
      <button type="button" class="secondary" data-testid="companion-cancel" onClick={() => scan.finish()}>Cancel</button>
    </dialog>
  )
}
