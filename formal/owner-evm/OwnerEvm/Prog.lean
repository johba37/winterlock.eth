import OwnerV.Cert

/-! The lifted program of `AdminOwner`'s runtime, apart from its kernel check, so that walks over its trees do not
import the certificate decisions. -/

namespace Blanc.Lift.AdminOwner

/-- The lifted program. -/
abbrev prog : List SFunc := Cert.prog cert

end Blanc.Lift.AdminOwner
