import Lake
open Lake DSL

-- mathlib pinned to the version Nethermind's EVMYulLean uses, so the specification can be imported
-- into a proof about the bytecode on EVMYulLean's semantics without a port
require mathlib from git
  "https://github.com/leanprover-community/mathlib4.git"@"v4.22.0"

package «wots» where
  leanOptions := #[⟨`autoImplicit, false⟩]

@[default_target]
lean_lib «Wots» where

/-- Executable implementations of the hash functions, for the differential test only -/
lean_lib «WotsTest» where

lean_exe «wots-test» where
  root := `WotsTest.Main
