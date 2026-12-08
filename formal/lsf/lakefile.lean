import Lake
open Lake DSL

/-! The specification of leanSphincs-f verification (core Lean only, so that a proof about a verifier's bytecode can
import it), and a differential test against the Rust core. -/

package «lsf» where
  leanOptions := #[⟨`autoImplicit, false⟩]

@[default_target]
lean_lib «LeanSphincsF» where

/-- An executable keccak256 and the test driver; no proof uses them. -/
lean_lib «LsfTest» where

lean_exe «lsf-test» where
  root := `LsfTest.Main
