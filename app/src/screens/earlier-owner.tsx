// A browser set up with Winterlock 0.2 holds an owner of AdminOwner's first version: its address
// doesn't follow from its first admin key under the code this version knows (the core's OWNER_CODE).
// This version can't manage that owner; it says so on the home screen and in place of the admin
// screens' forms, so that nothing is signed that the relayer then refuses.

import { Panel, Screen } from '../ui'

export function EarlierOwnerNotice() {
  return (
    <Panel tone="warn" title="A signer from an earlier version" testid="first-version-owner">
      <p>
        This browser was set up with Winterlock 0.2 for a signer of AdminOwner’s first version. Winterlock 0.3 works with the second version, which is another contract at another address, and doesn’t handle that signer: it can’t add or remove its
        devices, move its admin key, or join a Safe with it.
      </p>
      <p>To use this version, set Winterlock up again with new words in a new browser profile. That makes a new signer and a new Winterlock Wallet.</p>
      <p>The Safes of the earlier signer keep it as their signer, on Sepolia. This version doesn’t change them.</p>
    </Panel>
  )
}

/** In place of an admin screen's form. */
export function EarlierOwnerScreen(props: { title: string }) {
  return (
    <Screen title={props.title} back="/" testid="first-version-owner-screen">
      <EarlierOwnerNotice />
    </Screen>
  )
}
