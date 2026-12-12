// Who controls a Safe (#40): what each owner is, and what a change of owners or threshold means,
// checked against the chain. The same checks show for a change made in this app and for one
// proposed elsewhere (Safe's app, say) that this browser is asked to confirm. A dapp's call that
// changes owners stays refused (dapp.ts).

import { type Address, bytesToHex, isAddressEqual } from 'viem'
import { type Ctx, adminOwnerProxy } from './chain'
import type { Core } from './keylog'
import { type OwnerChange, afterChange } from './owner-calls'

/** What an owner is, as the chain shows it: this member's owner, another Winterlock owner (an
 * AdminOwner), an address without code (an ordinary account, or a Winterlock owner not created
 * on this chain yet: it is created when its member joins a Safe here), or another contract. */
export type OwnerKind = 'you' | 'winterlock' | 'no-code' | 'contract'

export async function ownerKinds(ctx: Ctx, core: Core, addresses: Address[], me: Address): Promise<Map<string, OwnerKind>> {
  const { code } = await core.call<{ code: Uint8Array }>('adminContracts')
  const proxy = adminOwnerProxy(bytesToHex(code))
  const out = new Map<string, OwnerKind>()
  await Promise.all(
    addresses.map(async (a) => {
      const c = await ctx.client.getCode({ address: a })
      const kind: OwnerKind = isAddressEqual(a, me) ? 'you' : !c || c === '0x' ? 'no-code' : c.toLowerCase() === proxy ? 'winterlock' : 'contract'
      out.set(a.toLowerCase(), kind)
    }),
  )
  return out
}

export const kindText: Record<OwnerKind, string> = {
  you: 'your Winterlock signer',
  winterlock: 'a Winterlock signer',
  'no-code': 'no code on this chain: an ordinary account, or a Winterlock signer not created here yet',
  contract: 'a contract that isn’t a Winterlock signer',
}

/** A change explained: the owners and threshold after it, what each owner is, and what to look
 * out for. `fails`: the Safe would refuse it as things stand. */
export interface OwnerChangeView {
  change: OwnerChange
  before: { owners: Address[]; threshold: number }
  after?: { owners: Address[]; threshold: number }
  fails?: string
  kinds: Map<string, OwnerKind>
  warnings: string[]
}

export async function explainOwnerChange(ctx: Ctx, core: Core, safe: Address, before: { owners: Address[]; threshold: number }, change: OwnerChange, me: Address): Promise<OwnerChangeView> {
  const res = afterChange(safe, before.owners, before.threshold, change)
  const named = change.kind === 'add' ? [change.owner] : change.kind === 'swap' ? [change.newOwner] : []
  const kinds = await ownerKinds(ctx, core, [...before.owners, ...named], me)
  const warnings: string[] = []
  const chain = ctx.chain.name
  for (const a of named) {
    const k = kinds.get(a.toLowerCase())
    if (k === 'no-code')
      warnings.push(
        `${a} has no code on ${chain}. A Winterlock signer is created on a chain when its member joins a Safe there, so this may be one. Compare its first and last 8 characters with what its member’s setup showed them: a wrong address can’t sign.`,
      )
    if (k === 'contract') warnings.push(`${a} is a contract, but not a Winterlock signer: it signs only as its own code allows.`)
  }
  const leaving = change.kind === 'remove' ? change.owner : change.kind === 'swap' ? change.oldOwner : null
  if (leaving && isAddressEqual(leaving, me)) warnings.push('Your own signer leaves this Safe: this browser signs nothing more for it.')
  if ('fails' in res) return { change, before, fails: res.fails, kinds, warnings }
  const after = res
  if (after.owners.length > 1 && after.threshold === after.owners.length) warnings.push(`Every signer must sign from now on (${after.threshold} of ${after.owners.length}): if one of them loses their keys, the Safe is stuck.`)
  if (after.owners.length > 1 && after.threshold === 1) warnings.push('Any one signer alone can move everything the Safe holds from now on.')
  const count = (ks: OwnerKind[]) => after.owners.filter((o) => ks.includes(kinds.get(o.toLowerCase())!)).length
  if (count(['you', 'winterlock', 'no-code']) === 0) warnings.push('No Winterlock signer is left: the relayer won’t send this Safe’s transactions, and this browser can’t sign for it.')
  return { change, before, after, kinds, warnings }
}
