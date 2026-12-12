// Receive: a Safe's address, to copy or to scan, and the one network it is on. `move`: the last
// step of a setup that came from the welcome's "I have a wallet": the new Winterlock Wallet's
// address, for the funds of the member's other wallet, whose key stays as it is.

import { type Address, getAddress } from 'viem'
import { useApp } from '../app'
import { chainById } from '../lib/chains'
import { isSoloSafe } from '../lib/solo'
import { Addr, Qr, Screen, Term, go, lean, rich } from '../ui'
import { setupRoute } from './setup'

export function Receive(props: { chain: number; safe: Address; move?: boolean }) {
  const app = useApp()
  const c = chainById(props.chain)
  const dev = app.adminDevice
  const wallet = !!dev && isSoloSafe(props.safe, getAddress(dev.owner))
  const name = wallet ? 'Your Winterlock Wallet' : 'Safe'
  const home = `/safe/${props.chain}/${props.safe}`
  const move = !!props.move && wallet
  const code = (
    <>
      <Qr text={props.safe} label={`${name}’s address as a QR code`} />
      <Addr label={lean() ? undefined : `${name} on ${c.name}`} value={props.safe} testid="receive-address" full />
    </>
  )
  return (
    <Screen
      title={move ? 'Move your funds in' : 'Receive'}
      back={home}
      testid="receive"
      route={move ? setupRoute('last', { intent: 'wallet', newWords: dev?.adminDevice === 'browser' && !dev.wordsMovedIn }) : null}
    >
      {move && (
        <p data-testid="receive-move">
          <strong>
            Send your funds from your other wallet to{' '}
            <Term tip={`Your Winterlock Wallet’s address is fixed already, so it can receive them on ${c.name} now, before it exists.`}>this address</Term>.
          </strong>
        </p>
      )}
      {/* rich: the code and the address on sky (src/looks.css) */}
      {rich() ? <div class="receive-band stratum stratum--sky stratum--panel stratum--flush stratum--grain">{code}</div> : code}
      <div class="note note--pending">
        <p data-testid="receive-network">{lean() ? `Send only on ${c.name}.` : <>Send only assets on {c.name} to this address.</>}</p>
      </div>
      {move && (
        <div class="actions">
          <button class="btn btn--primary" type="button" data-testid="receive-done" onClick={() => go(home)}>
            Go to your wallet
          </button>
        </div>
      )}
    </Screen>
  )
}
