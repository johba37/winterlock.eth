import Lake
open Lake DSL

/-! The three bytecode proofs joined: the owner's (`../owner-evm`), the one-time verifier's (`../wots-evm`) and the
key verifier's (`../lsf-evm`), each built in its own folder. Same pins as those three. -/
package «joint»

require «owner-evm» from "../owner-evm"
require «wots-evm» from "../wots-evm"
require «lsf-evm» from "../lsf-evm"

@[default_target]
lean_lib «Joint» where
  leanOptions := #[⟨`autoImplicit, false⟩]
