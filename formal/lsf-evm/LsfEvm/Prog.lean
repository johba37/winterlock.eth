import LsfV.Cert

/-! The lifted program of `LeanSphincsFVerifier`'s runtime, apart from its kernel check, so that walks over its trees
do not import the certificate decisions. -/

namespace Blanc.Lift.LeanSphincsFVerifier

/-- The lifted program. -/
abbrev prog : List SFunc := Cert.prog cert

end Blanc.Lift.LeanSphincsFVerifier
