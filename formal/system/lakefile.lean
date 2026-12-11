import Lake
open Lake DSL

/-! A model of the whole system (core Lean only): the owner on several chains (`../owner`), the devices with their
key logs (`../keylog`), one pool of messages and an attacker; and a search of its runs at small sizes. -/

package «system» where
  leanOptions := #[⟨`autoImplicit, false⟩]

require owner from "../owner"
require keylog from "../keylog"

/-- The admin device's rules and their run model, compiled from `../device`'s own source files (core Lean only):
the phone and the board here decide with `Device.decide` and keep `Device.St`. -/
lean_lib «DeviceRules» where
  srcDir := "../device"
  roots := #[`Device.Spec, `Device.Run, `Device.OneTime]

@[default_target]
lean_lib «SysModel» where

/-- The search over every run at small sizes. -/
lean_exe «search» where
  root := `SysModel.Main
