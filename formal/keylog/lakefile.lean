import Lake
open Lake DSL

/-! A model of the signers' key log (core Lean only): the rules that let a one-time key sign one hash, and the
ways the three signers keep those rules when requests overlap and the power fails. -/

package «keylog» where
  leanOptions := #[⟨`autoImplicit, false⟩]

@[default_target]
lean_lib «Keylog» where
