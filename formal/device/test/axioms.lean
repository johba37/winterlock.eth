import Device.Code
import Device.Run
import Device.CodeTx
import Device.KeylogRule
import Device.AdminChains
import Device.TxCounts

/-! The main theorems and what they rest on: Lean's standard axioms only. -/

#print axioms Device.decide_spec
#print axioms Device.read_spec
#print axioms Device.new_spec
#print axioms Device.safe
#print axioms Device.pending_fresh
#print axioms Device.write_reads
#print axioms Device.writes_end
#print axioms Device.OneTime.decide_spec
#print axioms Device.OneTime.read_spec
#print axioms Device.OneTime.new_spec
#print axioms Device.OneTime.safe
#print axioms Device.OneTime.two_per_nonce
#print axioms Device.OneTime.decide_two
#print axioms Device.OneTime.write_reads
#print axioms Device.OneTime.write_then_sign
#print axioms Device.Stateless.decide_spec
#print axioms Device.Stateless.read_spec
#print axioms Device.Stateless.new_spec
#print axioms Device.Stateless.safe
#print axioms Device.Stateless.write_then_sign
#print axioms Device.KeylogRule.readAll_new
#print axioms Device.KeylogRule.used_pairsOf
#print axioms Device.KeylogRule.pickSlot_eq
#print axioms Device.KeylogRule.write_free
#print axioms Device.KeylogRule.sign_holds
#print axioms Device.KeylogRule.extension
#print axioms Owner.run_ops
#print axioms Device.AdminChains.agree_prefix
#print axioms Device.AdminChains.agree
#print axioms Device.AdminChains.devices_onePer
#print axioms Device.AdminChains.devices_agree
#print axioms Device.TxCounts.counted_signed
#print axioms Device.TxCounts.one_per_key
#print axioms Device.TxCounts.two_per_nonce
