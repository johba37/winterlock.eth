// What the app says about the L2s and about chains that Safe's app and Transaction Service don't
// serve (#64). The wording was decided on 2026-12-11; these texts show only where an L2 is offered or
// used, so a build with Sepolia alone shows none of them.

import { type ChainConfig, enabledChains } from './chains'

/** On a chain without Safe's app and Transaction Service: the relayer's queue is the only queue
 * (queues.ts). */
export const noSafeAppLine = (chain: string) => `Safe’s app doesn’t serve ${chain}: a team’s Safe here is used through Winterlock only, and its transactions wait in the relayer’s queue.`

/** Whose Safe a text is about: the member's own Winterlock Wallet, or a team's Safe. */
export type Whose = 'wallet' | 'safe'

/** The short line, in a chain picker with the L2 entries and in the to-create panel on an L2. */
export const l2Short = (chain: string, whose: Whose) => `${chain} is an L2: ${whose === 'wallet' ? 'your wallet' : 'a Safe'} there is only as safe as that L2.`

/** The long text, under the wallet's Details and on a team Safe's screen on an L2. */
export const l2Long = (chain: string, whose: Whose) =>
  `${chain} is an L2. Winterlock protects who signs for ${whose === 'wallet' ? 'your wallet' : 'this Safe'}. It doesn’t protect the L2 itself: whoever holds the L2’s upgrade keys or its bridge’s keys can change its rules or take the funds in its bridge, whatever keys your Winterlock signer uses.`

/** "A, B and C" */
const and = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)

/** The welcome screen's line on the networks: Sepolia's as before while it is the only one. */
export function networksLine(chains: ChainConfig[] = enabledChains()): string {
  return `${prototypeLine(chains)} Audit under way, not audited yet: use test funds only.`
}

/** Its first sentence, where the prototype runs: the lean look's tip (screens/onboarding.tsx). */
export function prototypeLine(chains: ChainConfig[] = enabledChains()): string {
  const where = chains.length === 1 ? `on the ${chains[0].name} test network` : `on test networks: ${and(chains.map((c) => c.name))}`
  return `Research prototype ${where}.`
}
