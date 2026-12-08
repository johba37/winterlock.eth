import Wots

/-! Run with `lake env lean test/axioms.lean`: every theorem below must depend on no axiom beyond Lean's three
standard ones (propext, Classical.choice, Quot.sound): no `sorry`, no `native_decide`, no added axiom. -/

open Wots

#print axioms no_domination
#print axioms trunc_eq_of_codeword_eq
#print axioms steps_constant
#print axioms tweak_injective
#print axioms fields_fit
#print axioms Params.chains_le
