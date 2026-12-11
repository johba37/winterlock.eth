import Keylog

/-! The axioms each main theorem rests on: `lake env lean test/axioms.lean`. Expected: Lean's standard ones
(`propext`, `Quot.sound`, `Classical.choice`) or none; never `sorryAx`, never `Lean.ofReduceBool`. -/

open Keylog

-- the rules
#print axioms Built.oneHash
#print axioms Built.twoVersions
#print axioms recordSign_ok
#print axioms recordSign_reused
#print axioms record_thirdVersion
#print axioms record_again
#print axioms Vectors.vectors_pass

-- requests that overlap, and crashes
#print axioms safe_of_readBack
#print axioms safe_of_storage_ifAbsent
#print axioms safe_of_refuses
#print axioms safe_of_exclusive
#print axioms unsafe_overlapping
#print axioms unsafe_memory_firstWins
#print axioms board_safe
#print axioms pythonCommand_safe
#print axioms pythonSession_safe
#print axioms pythonSessionBefore_unsafe
#print axioms pythonSessionBefore_refuses_safe
#print axioms pythonSessionBefore_failStops_safe
#print axioms app_safe

-- the board's flash log
#print axioms Flash.restart_finds
#print axioms Flash.goes_on_loses
#print axioms Flash.Part.Path.det
#print axioms Flash.Part.Path.append

-- admin operation numbers
#print axioms board_admin
#print axioms carried_one
#print axioms kept_one
#print axioms opsBefore_unsafe
#print axioms two_unsafe

-- the phone's admin log
#print axioms phone_safe
#print axioms File.reads
#print axioms File.marked_has_log
#print axioms File.deleted
#print axioms File.damaged_stays
#print axioms File.exact
#print axioms File.truncated
#print axioms File.removed
#print axioms File.flip
