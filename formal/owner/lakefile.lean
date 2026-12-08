import Lake
open Lake DSL

/-! A model of the owner contract's state machine (core Lean only): one admin key, three device slots, one counter
for every admin operation. No contract is built from it yet. -/

package «owner» where
  leanOptions := #[⟨`autoImplicit, false⟩]

@[default_target]
lean_lib «Owner» where
