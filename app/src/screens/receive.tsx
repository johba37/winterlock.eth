// Receive: a Safe's address, to copy or to scan, and the one network it is on.

import { type Address, getAddress } from 'viem'
import { useApp } from '../app'
import { chainById } from '../lib/chains'
import { isSoloSafe } from '../lib/solo'
import { Addr, Qr, Screen } from '../ui'

export function Receive(props: { chain: number; safe: Address }) {
  const app = useApp()
  const c = chainById(props.chain)
  const wallet = !!app.adminDevice && isSoloSafe(props.safe, getAddress(app.adminDevice.owner))
  const name = wallet ? 'Your Winterlock Wallet' : 'Safe'
  return (
    <Screen title="Receive" back={`/safe/${props.chain}/${props.safe}`} testid="receive">
      <Qr text={props.safe} label={`${name}’s address as a QR code`} />
      <Addr label={`${name} on ${c.name}`} value={props.safe} testid="receive-address" full />
      <div class="note note--pending">
        <p data-testid="receive-network">Send only assets on {c.name} to this address.</p>
      </div>
    </Screen>
  )
}
