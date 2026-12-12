// The L2 texts on the screens (lib/l2.ts), the line for a chain Safe's app doesn't serve, and the
// chain picker. Each shows only where an L2 is offered or used: on Sepolia alone, none of them.

import type { ChainConfig } from '../lib/chains'
import { type Whose, l2Long, l2Short, noSafeAppLine } from '../lib/l2'

/** The short line: in the chain picker and the to-create panel on an L2. */
export function L2Short(props: { chain: ChainConfig; whose: Whose }) {
  if (!props.chain.l2) return null
  return (
    <p class="t-small t-muted" data-testid="l2-short" data-chain={props.chain.id}>
      {l2Short(props.chain.name, props.whose)}
    </p>
  )
}

/** The long text: under the wallet's Details and on a team Safe's screen on an L2. */
export function L2Long(props: { chain: ChainConfig; whose: Whose }) {
  if (!props.chain.l2) return null
  return (
    <p class="t-small" data-testid="l2-long" data-chain={props.chain.id}>
      {l2Long(props.chain.name, props.whose)}
    </p>
  )
}

/** On a chain Safe's app doesn't serve: a team's Safe there has the relayer's queue only. */
export function NoSafeApp(props: { chain: ChainConfig }) {
  if (props.chain.safeApp) return null
  return (
    <p class="t-small t-muted" data-testid="no-safe-app" data-chain={props.chain.id}>
      {noSafeAppLine(props.chain.name)}
    </p>
  )
}

/** A choice of chain, only when there is more than one: the chains, then once with the L2 entries
 * the short line for each. */
export function ChainPicker(props: { chains: ChainConfig[]; value: number; onChange: (id: number) => void; whose: Whose }) {
  if (props.chains.length < 2) return null
  return (
    <div data-testid="chain-pick">
      {props.chains.map((c) => (
        <label key={c.id} class="row-label">
          <input type="radio" name="chain-pick" data-testid="chain-pick-option" data-chain={c.id} checked={props.value === c.id} onChange={() => props.onChange(c.id)} /> <span>{c.name}</span>
        </label>
      ))}
      {props.chains.map((c) => (
        <L2Short key={c.id} chain={c} whose={props.whose} />
      ))}
    </div>
  )
}
