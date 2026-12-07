import WotsD6.Cert

/-! The lifted program of `WotsVerifierD6`'s runtime, apart from its kernel check, so that walks over its trees do
not import the certificate decisions. -/

namespace Blanc.Lift.WotsVerifierD6

/-- The lifted program. -/
abbrev prog : List SFunc := Cert.prog cert

end Blanc.Lift.WotsVerifierD6
